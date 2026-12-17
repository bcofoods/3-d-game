import { normalizeLivery, mixHex } from "./Livery"
import { albedoToLinear, computeFaceNormals, shadePart } from "./PlaneLighting"

/**
 * 程序化战机几何（M2 精细版）
 *
 * 机头朝 -Z，单位约等于米（机长 ~6.9，翼展 ~7.4）。
 * - 机身：多截面椭圆放样，逐顶点色（雷达罩/机背/机腹/橙色侧条）
 * - 主翼/平尾/垂尾：带厚度的后掠翼面，翼尖渐变色
 * - 座舱：半透明深色放样；进气道、喷口
 * - 加力尾焰：随油门/加力缩放与闪烁的透明锥
 * - 翼尖航行灯：左红右绿（point 图元，不受光照）
 *
 * 每帧由 FlightModel.transform 变换顶点后 renderer.update；
 * 不传 normals，渲染器按当前三角形自动重算法线。
 */

function pushTri(verts, colors, a, b, c, ca, cb, cc) {
    verts.push(a, b, c)
    colors.push(ca, cb, cc)
}

/**
 * 按位置焊接共享顶点、面积加权累加面法线，得到平滑顶点法线。
 * 几何为非索引（每三角形 3 个独立顶点），同一坐标在相邻面重复出现；
 * 用量化坐标作为焊接键，把这些重复顶点的面法线累加后归一化，
 * 机身/机翼等连续曲面即可获得圆润的明暗过渡，而不是逐面 flat 着色。
 * 硬边盒体（挂架/起落架/座舱框）不应使用，保持渲染器默认面法线。
 * @param {number[][]} vertices 非索引顶点，每 3 个一组
 * @returns {number[][]} 与 vertices 等长的单位法线
 */
export function computeSmoothNormals(vertices) {
    const count = vertices.length
    const accum = new Map()
    const keyOf = (v) =>
        `${Math.round(v[0] * 1e4)},${Math.round(v[1] * 1e4)},${Math.round(
            v[2] * 1e4
        )}`

    for (let i = 0; i < count; i += 3) {
        const a = vertices[i]
        const b = vertices[i + 1]
        const c = vertices[i + 2]
        const ux = b[0] - a[0]
        const uy = b[1] - a[1]
        const uz = b[2] - a[2]
        const vx = c[0] - a[0]
        const vy = c[1] - a[1]
        const vz = c[2] - a[2]
        // 叉积向量长度正比于三角形面积，直接作为面积权重
        const nx = uy * vz - uz * vy
        const ny = uz * vx - ux * vz
        const nz = ux * vy - uy * vx

        for (let k = 0; k < 3; k++) {
            const key = keyOf(vertices[i + k])
            let e = accum.get(key)
            if (!e) {
                e = [0, 0, 0]
                accum.set(key, e)
            }
            e[0] += nx
            e[1] += ny
            e[2] += nz
        }
    }

    const normals = new Array(count)
    for (let i = 0; i < count; i++) {
        const e = accum.get(keyOf(vertices[i])) || [0, 1, 0]
        const len = Math.hypot(e[0], e[1], e[2])
        if (len < 1e-12) {
            normals[i] = [0, 1, 0]
        } else {
            normals[i] = [e[0] / len, e[1] / len, e[2] / len]
        }
    }
    return normals
}

function wingColor(x, p) {
    // 翼根 -> 翼尖渐变（颜色来自涂装）
    const t = Math.max(0, Math.min(1, (Math.abs(x) - 2.6) / 1.1))
    return mixHex(p.wingRoot, p.wingTip, t)
}

/** 带厚度的后掠翼（side=1 右，-1 左），返回 {vertices,colors} */
function buildWing(side, rootX, tipX, zRootLead, zRootTrail, zTipLead, zTipTrail, yRoot, yTip, thick, p) {
    const verts = []
    const colors = []
    const rx = rootX * side
    const tx = tipX * side
    const yR = yRoot
    const yT = yTip
    const tR = thick
    const tT = thick * 0.5

    const RFu = [rx, yR + tR, zRootLead]
    const RRu = [rx, yR + tR, zRootTrail]
    const TFu = [tx, yT + tT, zTipLead]
    const TRu = [tx, yT + tT, zTipTrail]
    const RFd = [rx, yR - tR, zRootLead]
    const RRd = [rx, yR - tR, zRootTrail]
    const TFd = [tx, yT - tT, zTipLead]
    const TRd = [tx, yT - tT, zTipTrail]

    const cRF = wingColor(rx, p)
    const cRR = wingColor(rx, p)
    const cTF = wingColor(tx, p)
    const cTR = wingColor(tx, p)
    const cLow = p.wingLow

    // 上表面
    pushTri(verts, colors, RFu, RRu, TRu, cRF, cRR, cTR)
    pushTri(verts, colors, RFu, TRu, TFu, cRF, cTR, cTF)
    // 下表面
    pushTri(verts, colors, RFd, TRd, RRd, cLow, cTR, cRR)
    pushTri(verts, colors, RFd, TFd, TRd, cLow, cTF, cTR)
    // 前缘
    pushTri(verts, colors, RFu, TFu, TFd, cRF, cTF, cTF)
    pushTri(verts, colors, RFu, TFd, RFd, cRF, cTF, cLow)
    // 后缘
    pushTri(verts, colors, RRu, RRd, TRd, cRR, cLow, cTR)
    pushTri(verts, colors, RRu, TRd, TRu, cRR, cTR, cTR)
    // 翼尖
    pushTri(verts, colors, TFu, TRu, TRd, cTF, cTR, cTR)
    pushTri(verts, colors, TFu, TRd, TFd, cTF, cTR, cTF)

    return { vertices: verts, colors }
}

/**
 * 垂直尾翼布局（决策 128）。
 * @param {number} heightScale 高度倍率（1=官方；根部 y=.25 固定，顶部随倍率升降）
 * @param {number} thicknessScale 厚度倍率（1=官方；厚度沿 x，单面从 0 到 -th）
 * @param {number} chordScale 弦长倍率（1=官方；前缘 z 固定，后缘随倍率前后移动）
 *
 * 垂尾为中线单垂尾（无左右选择）。高度缩放时顶部前后缘 z 固定，因此前缘后掠角
 * 会随高度自然变化（不保持恒定后掠）；弦长以根部前缘 z0=1.35 / 顶部前缘 zTop0=1.75
 * 为锚，后缘 z1 / zTop1 按各自弦长（根 1.05、尖 0.5）等比伸缩。后掠增量仍未参数化。
 * 缺省 / 非有限值：height=1、thickness=1、chord=1，与历史顶点一致。
 */
const VTAIL_Y0 = 0.25
const VTAIL_Y1 = 1.25
const VTAIL_TH = 0.05
const VTAIL_Z0 = 1.35
const VTAIL_ZTOP0 = 1.75
const VTAIL_ROOT_CHORD = 2.4 - 1.35
const VTAIL_TIP_CHORD = 2.25 - 1.75
export function computeVerticalTailLayout(heightScale, thicknessScale, chordScale) {
    const h = Number.isFinite(heightScale) ? heightScale : 1
    const t = Number.isFinite(thicknessScale) ? thicknessScale : 1
    const c = Number.isFinite(chordScale) ? chordScale : 1
    return {
        z0: VTAIL_Z0,
        z1: VTAIL_Z0 + VTAIL_ROOT_CHORD * c,
        zTop0: VTAIL_ZTOP0,
        zTop1: VTAIL_ZTOP0 + VTAIL_TIP_CHORD * c,
        y0: VTAIL_Y0,
        y1: VTAIL_Y0 + (VTAIL_Y1 - VTAIL_Y0) * h,
        th: VTAIL_TH * t
    }
}

/** 垂直尾翼（带厚度）；决策 128 起支持 height / thickness。 */
export function buildVerticalTail(p, options = {}) {
    const verts = []
    const colors = []
    const L = computeVerticalTailLayout(
        options.height,
        options.thickness,
        options.chord
    )
    const { z0, z1, zTop0, zTop1, y0, y1, th } = L

    const A = [0, y0, z0]
    const B = [0, y0, z1]
    const C = [0, y1, zTop1]
    const D = [0, y1, zTop0]
    const Al = [-th, y0, z0]
    const Bl = [-th, y0, z1]
    const Cl = [-th, y1, zTop1]
    const Dl = [-th, y1, zTop0]

    const blue = p.tailRoot || p.wingRoot
    const orange = p.tailTip || p.wingTip

    // 左右两面
    pushTri(verts, colors, A, B, C, blue, blue, orange)
    pushTri(verts, colors, A, C, D, blue, orange, orange)
    pushTri(verts, colors, Al, Cl, Bl, blue, orange, blue)
    pushTri(verts, colors, Al, Dl, Cl, blue, orange, orange)
    // 前缘/后缘/顶
    pushTri(verts, colors, A, D, Dl, blue, orange, orange)
    pushTri(verts, colors, A, Dl, Al, blue, orange, blue)
    pushTri(verts, colors, B, Bl, Cl, blue, blue, orange)
    pushTri(verts, colors, B, Cl, C, blue, orange, orange)
    pushTri(verts, colors, D, C, Cl, orange, orange, orange)
    pushTri(verts, colors, D, Cl, Dl, orange, orange, orange)

    return { vertices: verts, colors }
}

/** 合并多个 {vertices,colors} 放样为一个（顶点 / 颜色按顺序拼接）。 */
function mergeWingGeometry(...groups) {
    const out = { vertices: [], colors: [] }
    for (const g of groups) {
        out.vertices.push(...g.vertices)
        out.colors.push(...g.colors)
    }
    return out
}

/**
 * 主翼平面布局（决策 120 翼展、决策 121 后掠增量）。
 * @param {number} span 翼展倍率（1=官方尺寸）
 * @param {number} sweepDeltaDeg 相对官方后掠角的增量（度；正=更后掠，负=前掠）
 * @param {number} thicknessScale 厚度倍率（1=官方；翼尖厚度按 buildWing 规则减半）
 * @param {number} wingletHeightScale 翼尖小翼高度倍率（1=官方；上翘偏移与盒高同步缩放）
 *
 * 翼根位置 / 弦长固定；翼尖弦长恒定（tipChord），翼尖截面随前缘后掠整体
 * 沿 z 平移，避免大后掠时前缘越过翼尖后缘；翼尖小翼位于翼尖弦约 47% 处。
 * span 改变时保持当前后掠角（而非固定翼尖前缘 z），因此翼展与后掠正交。
 * 缺省 / 非有限值：span=1、sweepDelta=0、thickness=1、winglet=1，与历史顶点一致。
 */
const MAIN_WING_BASE_SWEEP_RAD = Math.atan2(1.25, 3.35)
const MAIN_WING_ROOT_THICK = 0.09
export function computeMainWingLayout(
    span,
    sweepDeltaDeg,
    thicknessScale,
    wingletHeightScale
) {
    const s = Number.isFinite(span) ? span : 1
    const delta = Number.isFinite(sweepDeltaDeg) ? sweepDeltaDeg : 0
    const thickScale = Number.isFinite(thicknessScale) ? thicknessScale : 1
    const wingletScale = Number.isFinite(wingletHeightScale)
        ? wingletHeightScale
        : 1
    const sweepRad = MAIN_WING_BASE_SWEEP_RAD + (delta * Math.PI) / 180

    const rootX = 0.35
    const tipX = rootX + (3.7 - rootX) * s
    const yRoot = -0.02
    const yTip = yRoot + (-0.1 - yRoot) * s

    const zRootLead = -0.9
    const zRootTrail = 1.35
    const tipChord = 1.0
    // 前缘后掠：翼尖前缘相对翼根沿 +z（机尾方向）偏移。
    const zTipLead = zRootLead + (tipX - rootX) * Math.tan(sweepRad)
    const zTipTrail = zTipLead + tipChord

    // 决策 126：小翼高度倍率同时缩放“中心相对翼尖的上翘偏移”和盒体高度，
    // 使小翼底部相对翼尖的搭接量随倍率等比变化。
    const wingletY = yTip + 0.34 * wingletScale
    const wingletHeight = 0.52 * wingletScale
    // 小翼在翼尖弦上的相对位置沿用官方 0.47（默认时 z≈0.82）。
    const wingletZ = zTipLead + 0.47 * tipChord

    return {
        rootX, tipX, yRoot, yTip,
        zRootLead, zRootTrail, zTipLead, zTipTrail,
        wingletY, wingletZ, wingletHeight, tipChord,
        rootThick: MAIN_WING_ROOT_THICK * thickScale
    }
}

/** 主翼（左右）+ 上翘翼尖小翼；翼根蓝→翼尖橙渐变。 */
export function buildMainWings(p, options = {}) {
    // 决策 120：span 翼展；121：sweep 后掠增量；122：thickness 厚度；
    // 123：side 左右；126：winglet 小翼高度。缺省由 computeMainWingLayout 回退。
    const L = computeMainWingLayout(
        options.span,
        options.sweep,
        options.thickness,
        options.winglet
    )
    // 非法 / 缺省 side 回退左右成对；默认顺序仍为右主翼→左主翼→右小翼→左小翼。
    const sides =
        options.side === "left"
            ? [-1]
            : options.side === "right"
                ? [1]
                : [1, -1]
    const mainGroups = sides.map((side) =>
        buildWing(
            side,
            L.rootX,
            L.tipX,
            L.zRootLead,
            L.zRootTrail,
            L.zTipLead,
            L.zTipTrail,
            L.yRoot,
            L.yTip,
            L.rootThick,
            p
        )
    )
    // 翼尖小翼（上翘，颜色取翼尖）。boxVerts 每顶点一项，颜色数必须与顶点数一致。
    const winglets = { vertices: [], colors: [] }
    for (const side of sides) {
        const bv = boxVerts(side * L.tipX, L.wingletY, L.wingletZ, 0.07, L.wingletHeight, 0.5)
        winglets.vertices.push(...bv)
        for (let i = 0; i < bv.length; i++) winglets.colors.push(p.wingTip)
    }
    return mergeWingGeometry(...mainGroups, winglets)
}

/**
 * 水平尾翼平面布局（决策 127）。
 * @param {number} span 翼展倍率（1=官方；翼根 x=.25 固定，翼尖随倍率外移）
 * @param {number} thicknessScale 厚度倍率（1=官方；翼尖厚度按 buildWing 规则减半）
 *
 * 平尾后缘 z=2.4 平直、翼根 / 翼尖前缘固定（1.55 / 1.85），因此本轮不做后掠
 * 增量：若强制翼尖前缘后移会使尖弦缩短，需另行约定“后缘固定 vs 尖弦恒定”。
 * 平尾无上下反（y 恒为 .05）。缺省 / 非有限值：span=1、thickness=1，与历史一致。
 */
const HTAIL_ROOT_X = 0.25
const HTAIL_TIP_X = 1.5
const HTAIL_Y = 0.05
const HTAIL_THICK = 0.05
export function computeHorizontalTailLayout(span, thicknessScale) {
    const s = Number.isFinite(span) ? span : 1
    const t = Number.isFinite(thicknessScale) ? thicknessScale : 1
    return {
        rootX: HTAIL_ROOT_X,
        tipX: HTAIL_ROOT_X + (HTAIL_TIP_X - HTAIL_ROOT_X) * s,
        yRoot: HTAIL_Y,
        yTip: HTAIL_Y,
        zRootLead: 1.55,
        zRootTrail: 2.4,
        zTipLead: 1.85,
        zTipTrail: 2.4,
        rootThick: HTAIL_THICK * t
    }
}

/** 水平尾翼（左右）；决策 127 起支持 span / thickness / side。 */
export function buildHorizontalTail(p, options = {}) {
    const L = computeHorizontalTailLayout(options.span, options.thickness)
    // 非法 / 缺省 side 回退左右成对；默认顺序仍为右平尾→左平尾。
    const sides =
        options.side === "left"
            ? [-1]
            : options.side === "right"
                ? [1]
                : [1, -1]
    const groups = sides.map((side) =>
        buildWing(
            side,
            L.rootX,
            L.tipX,
            L.zRootLead,
            L.zRootTrail,
            L.zTipLead,
            L.zTipTrail,
            L.yRoot,
            L.yTip,
            L.rootThick,
            p
        )
    )
    return mergeWingGeometry(...groups)
}

/** 机身截面放样 */
export function buildFuselage(p) {
    const sections = [
        { z: -4.3, rx: 0.02, ry: 0.02, cy: 0.1 },
        { z: -3.7, rx: 0.22, ry: 0.2, cy: 0.1 },
        { z: -3.0, rx: 0.38, ry: 0.34, cy: 0.08 },
        { z: -2.1, rx: 0.46, ry: 0.42, cy: 0.05 },
        { z: -1.2, rx: 0.48, ry: 0.45, cy: 0.02 },
        { z: -0.2, rx: 0.46, ry: 0.43, cy: 0 },
        { z: 0.8, rx: 0.42, ry: 0.39, cy: 0 },
        { z: 1.6, rx: 0.34, ry: 0.32, cy: 0.02 },
        { z: 2.2, rx: 0.22, ry: 0.22, cy: 0.04 },
        { z: 2.55, rx: 0.14, ry: 0.15, cy: 0.05 }
    ]
    const seg = 14
    const verts = []
    const colors = []

    const colorAt = (a, z) => {
        const up = Math.sin(a)
        let c
        if (z < -2.9) c = p.radome // 雷达罩
        else if (up > 0.35) c = p.back // 机背
        else if (up < -0.35) c = p.belly // 机腹
        else c = p.side // 侧面
        // 识别条
        if (z > -1.7 && z < 1.5 && Math.abs(up) < 0.3) c = p.stripe
        return c
    }

    const rings = sections.map((s) => {
        const ring = []
        for (let k = 0; k < seg; k++) {
            const a = (k / seg) * Math.PI * 2
            ring.push({
                x: s.rx * Math.cos(a),
                y: s.cy + s.ry * Math.sin(a),
                z: s.z,
                a
            })
        }
        return ring
    })

    for (let i = 0; i < rings.length - 1; i++) {
        for (let k = 0; k < seg; k++) {
            const k2 = (k + 1) % seg
            const p0 = rings[i][k]
            const p1 = rings[i][k2]
            const p2 = rings[i + 1][k2]
            const p3 = rings[i + 1][k]
            const c0 = colorAt(p0.a, p0.z)
            const c1 = colorAt(p1.a, p1.z)
            const c2 = colorAt(p2.a, p2.z)
            const c3 = colorAt(p3.a, p3.z)
            pushTri(verts, colors,
                [p0.x, p0.y, p0.z], [p1.x, p1.y, p1.z], [p2.x, p2.y, p2.z],
                c0, c1, c2)
            pushTri(verts, colors,
                [p0.x, p0.y, p0.z], [p2.x, p2.y, p2.z], [p3.x, p3.y, p3.z],
                c0, c2, c3)
        }
    }

    // 首尾封口
    const first = sections[0]
    const last = sections[sections.length - 1]
    for (let k = 0; k < seg; k++) {
        const k2 = (k + 1) % seg
        const a = rings[0][k]
        const b = rings[0][k2]
        pushTri(verts, colors,
            [0, first.cy, first.z], [b.x, b.y, b.z], [a.x, a.y, a.z],
            p.radome, colorAt(b.a, b.z), colorAt(a.a, a.z))
        const c = rings[rings.length - 1][k]
        const d = rings[rings.length - 1][k2]
        pushTri(verts, colors,
            [0, last.cy, last.z], [c.x, c.y, c.z], [d.x, d.y, d.z],
            "#1f2937", colorAt(c.a, c.z), colorAt(d.a, d.z))
    }

    return { vertices: verts, colors }
}

/** 座舱盖（半透明） */
export function buildCanopy(p) {
    const sections = [
        { z: -1.55, rx: 0.04, ry: 0.04, cy: 0.42 },
        { z: -1.15, rx: 0.28, ry: 0.26, cy: 0.44 },
        { z: -0.55, rx: 0.33, ry: 0.33, cy: 0.47 },
        { z: 0.05, rx: 0.27, ry: 0.25, cy: 0.44 },
        { z: 0.35, rx: 0.04, ry: 0.04, cy: 0.42 }
    ]
    const seg = 12
    const verts = []
    const colors = []
    const rings = sections.map((s) => {
        const ring = []
        for (let k = 0; k < seg; k++) {
            const a = (k / seg) * Math.PI * 2
            ring.push([s.rx * Math.cos(a), s.cy + s.ry * Math.sin(a), s.z])
        }
        return ring
    })
    for (let i = 0; i < rings.length - 1; i++) {
        for (let k = 0; k < seg; k++) {
            const k2 = (k + 1) % seg
            const p0 = rings[i][k]
            const p1 = rings[i][k2]
            const p2 = rings[i + 1][k2]
            const p3 = rings[i + 1][k]
            pushTri(verts, colors, p0, p1, p2, p.canopy, p.canopy, p.canopy)
            pushTri(verts, colors, p0, p2, p3, p.canopy, p.canopy, p.canopy)
        }
    }
    return { vertices: verts, colors }
}

/** 尾焰（单位长度，锚点在喷口 z=2.5） */
export function buildFlame(options = {}) {
    const seg = 10
    const z0 = 2.5
    // 决策 119：蓝图部件参数（长度 / 粗细倍率）。非法或缺省回退 1，
    // 保证官方整机无参调用时顶点与历史完全一致。
    const lengthScale = Number.isFinite(options.length) ? options.length : 1
    const radiusScale = Number.isFinite(options.radius) ? options.radius : 1
    const len = 1.1 * lengthScale
    const r = 0.24 * radiusScale
    const verts = []
    const colors = []
    const ring = []
    for (let k = 0; k < seg; k++) {
        const a = (k / seg) * Math.PI * 2
        ring.push([r * Math.cos(a), r * Math.sin(a), z0])
    }
    const tip = [0, 0, z0 + len]
    for (let k = 0; k < seg; k++) {
        const k2 = (k + 1) % seg
        pushTri(verts, colors, ring[k], ring[k2], tip,
            "#fffbeb", "#fed7aa", "#f97316")
    }
    return { vertices: verts, colors }
}

/**
 * 进气道布局（决策 130）。
 * @param {number} lengthScale 长度倍率（z 向，1=官方 .9）
 * @param {number} sizeScale 截面倍率（x 宽 .2 / y 高 .28 同步缩放）
 *
 * 左右盒体中心固定（x=±.46、y=-.08、z=-.35），仅缩放尺寸；因此放大时盒体
 * 内侧会更贴近机身、外侧外扩。缺省 / 非有限值均回退 1，与历史顶点一致。
 */
const INTAKE_CX = 0.46
const INTAKE_CY = -0.08
const INTAKE_CZ = -0.35
const INTAKE_SX = 0.2
const INTAKE_SY = 0.28
const INTAKE_SZ = 0.9
export function computeIntakeLayout(lengthScale, sizeScale) {
    const l = Number.isFinite(lengthScale) ? lengthScale : 1
    const s = Number.isFinite(sizeScale) ? sizeScale : 1
    return {
        cx: INTAKE_CX,
        cy: INTAKE_CY,
        cz: INTAKE_CZ,
        sx: INTAKE_SX * s,
        sy: INTAKE_SY * s,
        sz: INTAKE_SZ * l
    }
}

/**
 * 进气道（左右两个盒体，固定深色；硬边法线）。
 * 决策 130：length/size；决策 131：side（both/left/right）。
 * 默认顺序仍为右进气道→左进气道。
 */
export function buildIntakes(options = {}) {
    const L = computeIntakeLayout(options.length, options.size)
    const sides =
        options.side === "left"
            ? [-1]
            : options.side === "right"
                ? [1]
                : [1, -1]
    const vertices = []
    for (const side of sides) {
        vertices.push(
            ...boxVerts(side * L.cx, L.cy, L.cz, L.sx, L.sy, L.sz)
        )
    }
    const colors = vertices.map(() => "#1f2937")
    return { vertices, colors }
}

/**
 * 翼下挂架 + 导弹（每侧挂架盒 + 导弹盒，固定灰蓝；硬边法线）。
 * 决策 132：side=both/left/right；both 时严格保持历史顺序
 * 右挂、左挂、右弹、左弹，单侧时为该侧挂架 + 导弹。
 */
export function buildStores(options = {}) {
    const right = [
        boxVerts(2.15, -0.28, 0.25, 0.14, 0.34, 0.55),
        boxVerts(2.15, -0.55, 0.12, 0.18, 0.18, 1.5)
    ]
    const left = [
        boxVerts(-2.15, -0.28, 0.25, 0.14, 0.34, 0.55),
        boxVerts(-2.15, -0.55, 0.12, 0.18, 0.18, 1.5)
    ]
    let groups
    if (options.side === "left") {
        groups = [left[0], left[1]]
    } else if (options.side === "right") {
        groups = [right[0], right[1]]
    } else {
        groups = [right[0], left[0], right[1], left[1]]
    }
    const vertices = groups.flat()
    const colors = vertices.map(() => "#475569")
    return { vertices, colors }
}

/** 前起落架金属支柱（单根，固定金属灰；硬边法线） */
export function buildNoseGearMetal() {
    const vertices = boxVerts(0, -0.4, -1.05, 0.07, 0.24, 0.07)
    return { vertices, colors: vertices.map(() => "#94a3b8") }
}

/** 主起落架金属支柱（左右各一，固定金属灰；硬边法线） */
export function buildMainGearMetal() {
    const vertices = [
        ...boxVerts(0.5, -0.36, 0.35, 0.08, 0.3, 0.08),
        ...boxVerts(-0.5, -0.36, 0.35, 0.08, 0.3, 0.08)
    ]
    return { vertices, colors: vertices.map(() => "#94a3b8") }
}

/** 前起落架轮胎（单轮，固定深色橡胶；硬边法线） */
export function buildNoseWheel() {
    const vertices = boxVerts(0, -0.61, -1.05, 0.1, 0.22, 0.22)
    return { vertices, colors: vertices.map(() => "#111827") }
}

/** 主起落架轮胎（左右各双轮，共 4 个；硬边法线） */
export function buildMainWheels() {
    const vertices = [
        ...boxVerts(0.415, -0.6, 0.35, 0.1, 0.24, 0.24),
        ...boxVerts(0.585, -0.6, 0.35, 0.1, 0.24, 0.24),
        ...boxVerts(-0.415, -0.6, 0.35, 0.1, 0.24, 0.24),
        ...boxVerts(-0.585, -0.6, 0.35, 0.1, 0.24, 0.24)
    ]
    return { vertices, colors: vertices.map(() => "#111827") }
}

/** 参与收放动画的起落架部件名（前 / 主 × 金属支柱 / 轮胎）。 */
const GEAR_PART_NAMES = new Set([
    "noseGearMetal",
    "mainGearMetal",
    "noseWheel",
    "mainWheels"
])

/** 扁平 [x,y,z,...] 转嵌套三元组（蓝图烘焙顶点 → createPart 输入）。 */
function flatVerticesToTriples(flat) {
    const count = Math.floor(flat.length / 3)
    const out = new Array(count)
    for (let i = 0, j = 0; i < flat.length; i += 3, j++) {
        out[j] = [flat[i], flat[i + 1], flat[i + 2]]
    }
    return out
}

/**
 * 决策 118：推断蓝图尾焰的喷口锚点。
 * 官方 buildFlame 的喷口环在 z=2.5、火焰向 +z 延伸；蓝图部件经平移 / 缩放后，
 * 硬编码 (0,0,2.5) 会让径向缩放与轴向拉伸中心漂移。这里用包围盒：
 * xy 中心作为径向缩放中心，minZ（喷口环端）作为轴向固定点。
 * 仅适用于无旋转（或旋转 180° 以内）的常规尾焰；任意轴向旋转需在烘焙前局部空间动画。
 */
function computeFlameAnchor(triples) {
    if (!Array.isArray(triples) || triples.length === 0) return null
    let minX = Infinity
    let maxX = -Infinity
    let minY = Infinity
    let maxY = -Infinity
    let minZ = Infinity
    for (const v of triples) {
        if (v[0] < minX) minX = v[0]
        if (v[0] > maxX) maxX = v[0]
        if (v[1] < minY) minY = v[1]
        if (v[1] > maxY) maxY = v[1]
        if (v[2] < minZ) minZ = v[2]
    }
    if (!Number.isFinite(minZ)) return null
    return {
        cx: (minX + maxX) / 2,
        cy: (minY + maxY) / 2,
        z: minZ
    }
}

/** 官方尾焰默认锚点（与 buildFlame 的 z0=2.5、xy 中心 0 一致）。 */
const FLAME_DEFAULT_ANCHOR = { cx: 0, cy: 0, z: 2.5 }

export function createPart(name, data, opacity = 1, smooth = false) {
    const colors =
        data.colors && data.colors.length === data.vertices.length
            ? data.colors
            : data.vertices.map(() => data.color || "#ffffff")
    return {
        name,
        base: data.vertices,
        colors,
        // M65：线性 albedo（涂装变更时重建）与每帧 CPU 光照后的顶点色缓冲
        albedoLinear: colors.map((c) => albedoToLinear(c)),
        shaded: data.vertices.map(() => [0, 0, 0]),
        out: data.vertices.map(() => [0, 0, 0]),
        // 平滑曲面：局部法线 + 每帧变换后的世界法线缓冲
        smooth,
        localNormals: smooth ? computeSmoothNormals(data.vertices) : null,
        normalsOut: smooth ? data.vertices.map(() => [0, 0, 0]) : null,
        opacity,
        primitive: null
    }
}

export default class PlaneGeometry {
    constructor(livery, options = {}) {
        this.livery = normalizeLivery(livery)

        // empty=true：蓝图试飞等场景由 fromBakedParts 注入部件，跳过官方整机放样
        if (options.empty) {
            this.parts = []
            this._recolorBuilders = {}
            this.lights = []
            this._tmp = [0, 0, 0]
            this.cockpitVisible = false
            return
        }

        const p = this.livery

        this.parts = [
            // 机身/机翼/座舱为连续曲面，使用焊接平滑法线获得明暗过渡；
            // 其余盒体部件（进气道/挂架/起落架/座舱框）保持逐面硬边法线。
            createPart("fuselage", buildFuselage(p), 1, true),
            // 主翼 / 平尾 / 垂尾拆成独立 mesh，便于蓝图逐件接管与抑制（决策 113）
            createPart("mainWings", buildMainWings(p), 1, true),
            createPart("horizontalTail", buildHorizontalTail(p), 1, true),
            createPart("verticalTail", buildVerticalTail(p), 1, true),
            createPart("canopy", buildCanopy(p), 0.72, true),
            // 进气道
            createPart("intakes", buildIntakes()),
            createPart("stores", buildStores()),
            // 起落架按前 / 主拆分，金属支柱与橡胶轮胎分别成 mesh（决策 114）
            createPart("noseGearMetal", buildNoseGearMetal()),
            createPart("mainGearMetal", buildMainGearMetal()),
            createPart("noseWheel", buildNoseWheel()),
            createPart("mainWheels", buildMainWheels()),
            // 座舱内饰（仅座舱视角显示）：宽仪表台/遮光罩/侧台/驾驶杆/A柱/顶梁/顶部仪表罩
            createPart("cockpitFrame", {
                color: "#111827",
                vertices: [
                    // 主仪表板 + 遮光罩（下部由 DOM 仪表台承接，不再做近端挡腿，避免透视成外飘三角）
                    ...boxVerts(0, 0.33, -1.08, 1.52, 0.36, 0.14),
                    ...boxVerts(0, 0.53, -1.02, 1.58, 0.08, 0.28),
                    // 驾驶杆
                    ...boxVerts(0, 0.3, -0.62, 0.045, 0.24, 0.045),
                    // 加粗 A 柱
                    ...boxVerts(0.36, 0.66, -0.66, 0.09, 0.52, 0.09),
                    ...boxVerts(-0.36, 0.66, -0.66, 0.09, 0.52, 0.09),
                    // 顶部横梁（舱盖框）
                    ...boxVerts(0, 0.94, -0.4, 1.06, 0.09, 0.42),
                    // 顶部左右仪表罩
                    ...boxVerts(0.3, 0.82, -0.8, 0.24, 0.2, 0.2),
                    ...boxVerts(-0.3, 0.82, -0.8, 0.24, 0.2, 0.2)
                ]
            }, 0),
            // 仪表屏幕（座舱视角发光）
            createPart("cockpitScreens", {
                color: "#22d3ee",
                vertices: [
                    ...boxVerts(-0.26, 0.37, -0.985, 0.24, 0.14, 0.02),
                    ...boxVerts(0, 0.37, -0.985, 0.24, 0.14, 0.02),
                    ...boxVerts(0.26, 0.37, -0.985, 0.24, 0.14, 0.02)
                ]
            }, 0),
            createPart("flame", buildFlame(), 0.5)
        ]

        // 涂装变更时只重建颜色（顶点坐标不变）
        this._recolorBuilders = {
            fuselage: (np) => buildFuselage(np).colors,
            mainWings: (np) => buildMainWings(np).colors,
            horizontalTail: (np) => buildHorizontalTail(np).colors,
            verticalTail: (np) => buildVerticalTail(np).colors,
            canopy: (np) => buildCanopy(np).colors
        }

        this.lights = []
        this._tmp = [0, 0, 0]
        this.cockpitVisible = false
    }

    /** 运行时更换涂装：重建顶点色并推送到 renderer */
    applyLivery(livery) {
        this.livery = normalizeLivery(livery)
        if (!this.renderer) return
        for (const part of this.parts) {
            const builder = this._recolorBuilders && this._recolorBuilders[part.name]
            if (!builder) continue
            part.colors = builder(this.livery)
            // M65：同步线性底色；下一帧 update 会按新涂装重算 shaded 顶点色
            part.albedoLinear = part.colors.map((c) => albedoToLinear(c))
            if (part.primitive) {
                this.renderer.update(part.primitive, { colors: part.colors })
            }
        }
    }

    addTo(renderer) {
        this.renderer = renderer
        for (const part of this.parts) {
            renderer.addMesh({
                vertices: part.base,
                colors: part.colors,
                // 平滑曲面传局部法线；硬边部件不传，由渲染器按三角面计算
                normals: part.localNormals || undefined,
                opacity: part.opacity,
                // M65：跳过渲染器 Lambert，改由 PlaneLighting 逐顶点计算
                unlit: true
            })
            part.primitive = renderer.lastPrimitive
        }

        // 翼尖航行灯
        renderer.addPoint({ x: 0, y: 0, z: 0, color: "#ff3b30", size: 8, opacity: 0.95 })
        this.lights.push({ primitive: renderer.lastPrimitive, local: [-3.7, -0.08, 0.9] })
        renderer.addPoint({ x: 0, y: 0, z: 0, color: "#34c759", size: 8, opacity: 0.95 })
        this.lights.push({ primitive: renderer.lastPrimitive, local: [3.7, -0.08, 0.9] })
    }

    /**
     * 从 renderer 移除全部 mesh 与航行灯图元。
     * 不销毁 parts / base / colors，之后可再次 addTo 重新挂载（用于蓝图试飞退出后恢复官方机）。
     */
    dispose(renderer) {
        const r = renderer || this.renderer
        if (!r) return
        for (const part of this.parts) {
            if (part.primitive) {
                try {
                    r.remove(part.primitive)
                } catch {
                    /* 图元可能已被外部移除 */
                }
                part.primitive = null
            }
        }
        for (const light of this.lights) {
            if (light.primitive) {
                try {
                    r.remove(light.primitive)
                } catch {
                    /* ignore */
                }
                light.primitive = null
            }
        }
        this.lights = []
    }

    /**
     * 把蓝图烘焙产物 BakedPart[] 装配成可飞行的 PlaneGeometry（决策 116）。
     *
     * 烘焙顶点已包含部件的位置 / 旋转 / 缩放（与官方构造时把变换烘进 base 同构），
     * 因此每帧 update 只需再叠加整机 model 变换与 CPU 光照，无需部件级二次变换。
     * - 仅取 visible !== false、顶点数合法且有 geometryKey/templateId 的件；
     * - 蓝图颜色已在烘焙阶段按涂装 / 部件色解析，故关闭 _recolorBuilders，
     *   applyLivery 不会用官方渐变覆盖蓝图配色；
     * - 尾焰 / 起落架 / 座舱等特殊分支按 geometryKey 名称复用既有 update 逻辑。
     *
     * @param {Array} bakedParts bakeBlueprintGeometry().parts
     * @param {{liveryColors?:object}} [options]
     * @returns {PlaneGeometry}
     */
    static fromBakedParts(bakedParts, options = {}) {
        const plane = new PlaneGeometry(options.liveryColors || {}, {
            empty: true
        })
        const list = Array.isArray(bakedParts) ? bakedParts : []

        for (const b of list) {
            if (!b || b.visible === false) continue
            if (!Array.isArray(b.vertices) || b.vertices.length < 9) continue
            const key = b.geometryKey || b.templateId
            if (!key) continue

            const triples = flatVerticesToTriples(b.vertices)
            const colors =
                Array.isArray(b.colors) && b.colors.length === triples.length
                    ? b.colors
                    : triples.map(() => "#ffffff")
            const opacity = b.opacity == null ? 1 : b.opacity
            const smooth = b.smooth === true

            const part = createPart(key, { vertices: triples, colors }, opacity, smooth)
            // 蓝图尾焰按实际包围盒确定喷口 / 径向中心，避免平移后动画错位。
            if (key === "flame") {
                part.flameAnchor = computeFlameAnchor(triples)
            }
            plane.parts.push(part)
        }

        return plane
    }

    /** 座舱内可见的内饰部件，其余外部机体在座舱视角一律隐藏 */
    static get COCKPIT_INTERIOR() {
        return new Set(["cockpitFrame", "cockpitScreens", "canopy"])
    }

    /** 切换座舱内饰与座舱盖透明度（座舱视角时显示内饰、淡化玻璃） */
    setCockpitVisible(renderer, visible) {
        this.cockpitVisible = visible
        const interior = PlaneGeometry.COCKPIT_INTERIOR
        for (const part of this.parts) {
            if (!part.primitive) continue
            let opacity
            if (part.name === "cockpitFrame") {
                opacity = visible ? 1 : 0
            } else if (part.name === "cockpitScreens") {
                // M14 起数据由 DOM 数字屏/MFD 承担；3D 小屏透视位置偏高、会形成悬浮青色块，始终隐藏
                opacity = 0
            } else if (part.name === "canopy") {
                // 座舱模式完全隐藏玻璃：renderer 透明物体不排序，大面积半透明盖会叠出青色块
                opacity = visible ? 0 : 0.72
            } else if (interior.has(part.name)) {
                opacity = part.opacity
            } else {
                // 机身/机翼/进气道/挂弹/起落架/尾焰：座舱内隐藏，切回恢复初始透明度
                opacity = visible ? 0 : part.opacity
            }
            renderer.update(part.primitive, { opacity })
        }
    }

    /**
     * M65：按世界位置/法线/相机计算某部件的顶点光照，写入 part.shaded。
     * 平滑件用已随姿态变换的 normalsOut；硬边盒体按当前世界顶点重算面法线。
     */
    _shadePart(part, env) {
        if (part.name === "flame") return null
        const normals =
            part.smooth && part.normalsOut
                ? part.normalsOut
                : computeFaceNormals(part.out)
        return shadePart(part, normals, env)
    }

    /**
     * @param {FlightModel} model
     * @param {Renderer3D} renderer
     * @param {{throttle:number, boost:boolean, time:number, eye?:number[], lightDir?:number[], lightColor?:number[], sky?:number[], ground?:number[]}} opts
     */
    update(model, renderer, opts = {}) {
        const throttle = opts.throttle ?? 0.6
        const boost = opts.boost ? 1 : 0
        const time = opts.time || 0
        // M65 光照环境（缺省值仅用于脱离引擎的单测/预览）
        const env = {
            eye: opts.eye || [0, 8, 12],
            lightDir: opts.lightDir || [0.55, 0.36, -0.55],
            lightColor: opts.lightColor || [1, 0.84, 0.68],
            sky: opts.sky || [0.32, 0.42, 0.6],
            ground: opts.ground || [0.16, 0.13, 0.11],
            exposure: opts.exposure ?? 1.02
        }

        for (const part of this.parts) {
            if (part.name === "flame") {
                const flick = 1 + Math.sin(time * 42) * 0.08
                const len = (0.35 + throttle * 1.15 + boost * 0.75) * flick
                const rad = 0.7 + throttle * 0.55
                // 蓝图件用自身包围盒锚点；官方件无 flameAnchor，沿用 (0,0,2.5)。
                const anchor = part.flameAnchor || FLAME_DEFAULT_ANCHOR
                for (let i = 0; i < part.base.length; i++) {
                    const v = part.base[i]
                    const lx = anchor.cx + (v[0] - anchor.cx) * rad
                    const ly = anchor.cy + (v[1] - anchor.cy) * rad
                    const lz = anchor.z + (v[2] - anchor.z) * len
                    model.transform(lx, ly, lz, part.out[i])
                }
                renderer.update(part.primitive, {
                    vertices: part.out,
                    opacity: this.cockpitVisible
                        ? 0
                        : 0.22 + throttle * 0.4 + boost * 0.22
                })
                continue
            }

            // 起落架：收起时向上内收、缩小并淡出（gearAnim 1=放下 0=收起）
            if (GEAR_PART_NAMES.has(part.name)) {
                const fold = 1 - (model.gearAnim ?? 1)
                const lift = fold * 0.5
                const back = fold * 0.12
                const scale = 1 - fold * 0.35
                for (let i = 0; i < part.base.length; i++) {
                    const v = part.base[i]
                    model.transform(
                        v[0] * scale,
                        v[1] * scale + lift,
                        v[2] + back,
                        part.out[i]
                    )
                }
                renderer.update(part.primitive, {
                    vertices: part.out,
                    colors: this._shadePart(part, env),
                    opacity: this.cockpitVisible
                        ? 0
                        : 1 - fold * 0.92
                })
                continue
            }

            const smoothNormals =
                part.smooth && part.localNormals && part.normalsOut
            for (let i = 0; i < part.base.length; i++) {
                const v = part.base[i]
                model.transform(v[0], v[1], v[2], part.out[i])
                if (smoothNormals) {
                    const n = part.localNormals[i]
                    model.transformDirection(
                        n[0],
                        n[1],
                        n[2],
                        part.normalsOut[i]
                    )
                }
            }
            // 座舱模式下每帧强制隐藏所有外部机体（vertices 更新可能覆盖 opacity）
            const hideInCockpit =
                this.cockpitVisible &&
                !PlaneGeometry.COCKPIT_INTERIOR.has(part.name)
            const patch = hideInCockpit
                ? { vertices: part.out, opacity: 0 }
                : { vertices: part.out }
            if (smoothNormals) patch.normals = part.normalsOut
            // M65：座舱外可见时写入 CPU 光照顶点色；座舱内隐藏时无需计算
            if (!hideInCockpit) {
                patch.colors = this._shadePart(part, env)
            }
            renderer.update(part.primitive, patch)
        }

        // 航行灯位置 + 轻微呼吸
        const blink = 0.75 + 0.25 * Math.sin(time * 3)
        for (const light of this.lights) {
            const p = light.local
            model.transform(p[0], p[1], p[2], this._tmp)
            renderer.update(light.primitive, {
                x: this._tmp[0],
                y: this._tmp[1],
                z: this._tmp[2],
                opacity: this.cockpitVisible ? 0 : blink
            })
        }
    }
}

/** 轴对齐盒子的 24 个顶点（6 面 × 2 三角），中心 cx,cy,cz */
function boxVerts(cx, cy, cz, w, h, d) {
    const x = w / 2
    const y = h / 2
    const z = d / 2
    const faces = [
        [[-x, -y, z], [x, -y, z], [x, y, z], [-x, y, z]],
        [[x, -y, -z], [-x, -y, -z], [-x, y, -z], [x, y, -z]],
        [[x, -y, z], [x, -y, -z], [x, y, -z], [x, y, z]],
        [[-x, -y, -z], [-x, -y, z], [-x, y, z], [-x, y, -z]],
        [[-x, y, z], [x, y, z], [x, y, -z], [-x, y, -z]],
        [[-x, -y, -z], [x, -y, -z], [x, -y, z], [-x, -y, z]]
    ]
    const out = []
    for (const f of faces) {
        const pts = f.map((p) => [p[0] + cx, p[1] + cy, p[2] + cz])
        out.push(pts[0], pts[1], pts[2], pts[0], pts[2], pts[3])
    }
    return out
}
