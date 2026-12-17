/**
 * M65 飞机 CPU 顶点光照（零依赖、可单测）。
 *
 * 背景：@vislite/renderer3d@0.1.0 的顶点色 shader 只做
 * `vColor * (ambient + (1-ambient)*abs(dot(N,L))*intensity*lightColor)`，
 * 没有高光、半球环境、Fresnel 边缘反射、金属/粗糙度区分与色调映射。
 * 飞机 mesh 在 vendor 补丁中以 `unlit:true` 跳过该 Lambert 直通，
 * 由本模块在每帧把“世界坐标 + 世界法线 + 相机位置”计算成最终顶点色，
 * 再通过 renderer.update({ colors }) 上传。
 *
 * 说明：这是**顶点级**光照（高光随顶点插值），在低模机身上是性价比最高的
 * 增强；逐像素 PBR / 法线贴图 / 环境反射贴图需要改造 shader 与资产，当前尚未实现。
 */

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v)

/** sRGB 0-1 -> 线性 0-1（近似，标准分段） */
export function srgbToLinear(c) {
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
}

/** 线性 0-1 -> sRGB 0-1 */
export function linearToSrgb(c) {
    return c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055
}

/**
 * 解析颜色为 sRGB 0-1 三元组。支持 #rgb/#rrggbb/#rrggbbaa、rgb()/rgba()。
 * 无法解析时回退中灰，避免 NaN 污染整架飞机。
 */
export function hexToRgb01(color) {
    const fallback = [0.5, 0.5, 0.5]
    if (Array.isArray(color)) {
        const norm = (v) => {
            const n = Number(v)
            if (!isFinite(n)) return 0.5
            return n > 1 ? n / 255 : n
        }
        return [norm(color[0]), norm(color[1]), norm(color[2])]
    }
    if (!color) return fallback
    let value = String(color).trim().toLowerCase()
    if (value[0] === "#") {
        const hex = value.slice(1)
        const parse = (s) => {
            const n = parseInt(s, 16)
            return isNaN(n) ? 0 : n / 255
        }
        if (hex.length === 3 || hex.length === 4) {
            return [
                parse(hex[0] + hex[0]),
                parse(hex[1] + hex[1]),
                parse(hex[2] + hex[2])
            ]
        }
        if (hex.length === 6 || hex.length === 8) {
            return [
                parse(hex.slice(0, 2)),
                parse(hex.slice(2, 4)),
                parse(hex.slice(4, 6))
            ]
        }
        return fallback
    }
    const m = value.match(/^rgba?\(([^)]+)\)$/)
    if (m) {
        const parts = m[1].split(",").map((s) => parseFloat(s.trim()))
        if (parts.length >= 3 && parts.every((n) => isFinite(n))) {
            return [
                clamp01(parts[0] / 255),
                clamp01(parts[1] / 255),
                clamp01(parts[2] / 255)
            ]
        }
    }
    return fallback
}

/** 把任意颜色（hex/rgb 数组）转成线性 albedo 三元组 */
export function albedoToLinear(color) {
    const [r, g, b] = hexToRgb01(color)
    return [srgbToLinear(r), srgbToLinear(g), srgbToLinear(b)]
}

/**
 * 部件材质参数（线性光照空间）。
 * metalness 0=电介质（漫反射为主、高光偏白），1=金属（漫反射衰减、高光带底色、环境反射强）；
 * roughness 0=镜面（高光集中），1=粗糙（高光散弱）。
 */
export const PLANE_MATERIALS = {
    // 机身 / 主翼 / 平尾 / 垂尾：金属漆，中等粗糙度，带清晰高光与边缘反射
    // 机身：半金属漆，保留柔和高光与边缘反射
    fuselage: { metalness: 0.45, roughness: 0.46, spec: 0.5, fresnel: 0.4, ambient: 0.95, sun: 1.0 },
    // 主翼 / 平尾 / 垂尾：哑光蒙皮，压低金属与高光，避免稀疏顶点把镜面插值成大片白
    mainWings: { metalness: 0.25, roughness: 0.6, spec: 0.34, fresnel: 0.26, ambient: 0.95, sun: 1.0 },
    horizontalTail: { metalness: 0.25, roughness: 0.6, spec: 0.34, fresnel: 0.26, ambient: 0.95, sun: 1.0 },
    verticalTail: { metalness: 0.25, roughness: 0.6, spec: 0.34, fresnel: 0.26, ambient: 0.95, sun: 1.0 },
    // 座舱盖：深色玻璃，漫反射压暗（减少透色泛红），主要靠边缘冷色菲涅尔反射
    canopy: { metalness: 0.15, roughness: 0.12, spec: 0.9, fresnel: 0.95, ambient: 0.55, sun: 0.45 },
    // 进气道 / 挂架 / 导弹：半金属哑光
    intakes: { metalness: 0.35, roughness: 0.55, spec: 0.45, fresnel: 0.25, ambient: 0.9, sun: 1.0 },
    stores: { metalness: 0.45, roughness: 0.42, spec: 0.6, fresnel: 0.3, ambient: 0.9, sun: 1.0 },
    // 起落架金属支柱（前 / 主）：高金属、较亮高光
    noseGearMetal: { metalness: 0.9, roughness: 0.26, spec: 1.15, fresnel: 0.5, ambient: 0.95, sun: 1.05 },
    mainGearMetal: { metalness: 0.9, roughness: 0.26, spec: 1.15, fresnel: 0.5, ambient: 0.95, sun: 1.05 },
    // 轮胎（前 / 主）：粗糙橡胶，几乎无高光
    noseWheel: { metalness: 0.0, roughness: 0.92, spec: 0.12, fresnel: 0.08, ambient: 0.85, sun: 0.95 },
    mainWheels: { metalness: 0.0, roughness: 0.92, spec: 0.12, fresnel: 0.08, ambient: 0.85, sun: 0.95 },
    // 座舱内饰框：哑光塑料
    cockpitFrame: { metalness: 0.2, roughness: 0.62, spec: 0.3, fresnel: 0.15, ambient: 0.85, sun: 0.9 },
    // 仪表屏：自发光（颜色本身即发光，不依赖主光）
    cockpitScreens: { emissive: 1.15, metalness: 0, roughness: 0.5, spec: 0.2, fresnel: 0.1, ambient: 1, sun: 0 },
    // 尾焰：强自发光
    flame: { emissive: 1.5, metalness: 0, roughness: 0.5, spec: 0, fresnel: 0, ambient: 1, sun: 0 }
}

const DEFAULT_MATERIAL = {
    metalness: 0.1,
    roughness: 0.7,
    spec: 0.3,
    fresnel: 0.15,
    ambient: 0.9,
    sun: 1.0,
    emissive: 0
}

export function getMaterial(name) {
    return PLANE_MATERIALS[name] || DEFAULT_MATERIAL
}

function normalize3(x, y, z) {
    const len = Math.sqrt(x * x + y * y + z * z)
    if (len < 1e-8) return [0, 1, 0]
    return [x / len, y / len, z / len]
}

/**
 * 单个顶点的最终颜色（线性计算后转 sRGB 0-255）。
 *
 * @param {object} p
 * @param {number[]} p.albedoLinear 线性底色 [r,g,b]
 * @param {number[]} p.normal 世界法线（无需预归一化）
 * @param {number[]} p.position 世界坐标
 * @param {number[]} p.eye 相机世界坐标
 * @param {number[]} p.lightDir 主光方向（指向光源，无需归一化）
 * @param {number[]} p.lightColor 主光颜色（线性）
 * @param {number[]} p.sky 半球天空色（线性）
 * @param {number[]} p.ground 半球地面色（线性）
 * @param {object} p.mat 材质参数
 * @param {number} [p.exposure=1.12] 曝光增益
 * @returns {number[]} [r,g,b] 0-255
 */
export function shadeVertex({
    albedoLinear,
    normal,
    position,
    eye,
    lightDir,
    lightColor,
    sky,
    ground,
    mat = {},
    exposure = 1.02
}) {
    const N = normalize3(normal[0], normal[1], normal[2])
    const L = normalize3(lightDir[0], lightDir[1], lightDir[2])
    let vx = eye[0] - position[0]
    let vy = eye[1] - position[1]
    let vz = eye[2] - position[2]
    const V = normalize3(vx, vy, vz)

    const metal = mat.metalness ?? 0
    const rough = mat.roughness ?? 0.6
    const specStrength = mat.spec ?? 0.4
    const fresnelStrength = mat.fresnel ?? 0.2
    const ambientScale = mat.ambient ?? 0.9
    const sunScale = mat.sun ?? 1.0
    const emissive = mat.emissive ?? 0

    const ar = albedoLinear[0]
    const ag = albedoLinear[1]
    const ab = albedoLinear[2]

    // 半球环境光：朝上偏天空、朝下偏地面
    const hemiT = N[1] * 0.5 + 0.5
    const hr = ground[0] + (sky[0] - ground[0]) * hemiT
    const hg = ground[1] + (sky[1] - ground[1]) * hemiT
    const hb = ground[2] + (sky[2] - ground[2]) * hemiT

    // 主光漫反射：双面 abs，避免绕序/背面整面发黑
    const ndl = N[0] * L[0] + N[1] * L[1] + N[2] * L[2]
    const diffuse = Math.abs(ndl)
    const sunFace = Math.max(ndl, 0)

    // 金属会压低漫反射（能量转向镜面/环境反射）
    const diffR = ar * (1 - metal)
    const diffG = ag * (1 - metal)
    const diffB = ab * (1 - metal)

    let r = diffR * hr * ambientScale
    let g = diffG * hg * ambientScale
    let b = diffB * hb * ambientScale

    r += diffR * diffuse * lightColor[0] * sunScale
    g += diffG * diffuse * lightColor[1] * sunScale
    b += diffB * diffuse * lightColor[2] * sunScale

    // Blinn-Phong 高光：roughness 越低，幂次越高、高光越集中
    if (specStrength > 0 && sunFace > 0) {
        const hx = L[0] + V[0]
        const hy = L[1] + V[1]
        const hz = L[2] + V[2]
        const H = normalize3(hx, hy, hz)
        const ndh = Math.max(N[0] * H[0] + N[1] * H[1] + N[2] * H[2], 0)
        const shininess = 140 - rough * 132 // rough 0 -> 140，rough 1 -> 8
        const spec = Math.pow(ndh, shininess) * specStrength * (1 - rough * 0.7)
        // 非金属高光偏白，金属高光带底色
        const sr = 1 + (ar - 1) * metal
        const sg = 1 + (ag - 1) * metal
        const sb = 1 + (ab - 1) * metal
        r += spec * sr * lightColor[0]
        g += spec * sg * lightColor[1]
        b += spec * sb * lightColor[2]
    }

    // Fresnel 边缘环境反射：掠射角（视线与法线接近垂直）时增强
    const ndv = Math.max(N[0] * V[0] + N[1] * V[1] + N[2] * V[2], 0)
    const fres = Math.pow(1 - ndv, 5)
    const envAmount = fres * fresnelStrength * (0.3 + 0.7 * metal)
    r += sky[0] * envAmount
    g += sky[1] * envAmount
    b += sky[2] * envAmount

    // 自发光（仪表屏/尾焰）：直接叠加底色
    if (emissive > 0) {
        r += ar * emissive
        g += ag * emissive
        b += ab * emissive
    }

    // 曝光 + 近似 ACES 色调映射，压制高光过曝、保留电影感
    r *= exposure
    g *= exposure
    b *= exposure
    const aces = (x) => {
        const y = (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14)
        return clamp01(y)
    }
    r = aces(r)
    g = aces(g)
    b = aces(b)

    return [
        Math.round(linearToSrgb(r) * 255),
        Math.round(linearToSrgb(g) * 255),
        Math.round(linearToSrgb(b) * 255)
    ]
}

/**
 * 为非索引三角形网格计算逐顶点面法线（每 3 个顶点一个面，同面共享）。
 * 与渲染器旧的“无显式法线时按绕序叉积”逻辑一致。
 */
export function computeFaceNormals(vertices) {
    const out = new Array(vertices.length)
    for (let i = 0; i < vertices.length; i += 3) {
        const p0 = vertices[i]
        const p1 = vertices[i + 1]
        const p2 = vertices[i + 2]
        if (!p0 || !p1 || !p2) break
        const ax = p1[0] - p0[0]
        const ay = p1[1] - p0[1]
        const az = p1[2] - p0[2]
        const bx = p2[0] - p0[0]
        const by = p2[1] - p0[1]
        const bz = p2[2] - p0[2]
        let nx = ay * bz - az * by
        let ny = az * bx - ax * bz
        let nz = ax * by - ay * bx
        const len = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1
        nx /= len
        ny /= len
        nz /= len
        for (let k = 0; k < 3; k++) out[i + k] = [nx, ny, nz]
    }
    return out
}

/**
 * 批量着色一个部件，结果写入 part.shaded（预分配的 [r,g,b] 0-255 数组）。
 *
 * @param {object} part PlaneGeometry 部件（需 albedoLinear/out/shaded/name）
 * @param {number[][]} normals 世界法线（平滑件用 normalsOut，硬边件用面法线）
 * @param {object} ctx 相机/光/环境
 * @returns {number[][]} part.shaded
 */
export function shadePart(part, normals, ctx) {
    const mat = getMaterial(part.name)
    const count = part.out.length
    if (!part.shaded || part.shaded.length !== count) {
        part.shaded = part.out.map(() => [0, 0, 0])
    }
    for (let i = 0; i < count; i++) {
        const pos = part.out[i]
        const nrm = normals[i] || [0, 1, 0]
        const alb = part.albedoLinear[i] || [0.5, 0.5, 0.5]
        const rgb = shadeVertex({
            albedoLinear: alb,
            normal: nrm,
            position: pos,
            eye: ctx.eye,
            lightDir: ctx.lightDir,
            lightColor: ctx.lightColor,
            sky: ctx.sky,
            ground: ctx.ground,
            mat,
            exposure: ctx.exposure
        })
        const target = part.shaded[i]
        target[0] = rgb[0]
        target[1] = rgb[1]
        target[2] = rgb[2]
    }
    return part.shaded
}
