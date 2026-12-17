/**
 * M63o 编辑器 2D 装配示意图（纯逻辑 + SVG 字符串，不依赖 DOM / renderer3d）。
 *
 * 定位：在真实 BlueprintGeometry 烘焙（3D 拾取 / Gizmo / 试飞）完成前，
 * 给玩家一个“改位置 / 旋转 / 缩放 / 颜色 / 显隐时立刻能看到飞机变化”的
 * 只读正交示意。它不是最终模型：轮廓按部件类别用通用多边形近似，
 * 不代表真实翼型 / 截面 / 挂载坐标。
 *
 * 坐标约定与 PlaneGeometry / FlightModel 一致：机头朝 -Z，Y 向上，X 向右。
 * - top（俯视）：屏幕 x = 世界 X，屏幕 y = -世界 Z（机头朝上）；
 *   偏航 ry 绕 Y，旋转公式与 FlightModel.transform 相同。
 * - side（侧视）：屏幕 x = -世界 Z（机头朝左），屏幕 y = -世界 Y；
 *   俯仰 rx 绕 X。横滚 rz 在这两个正交视图中不明显，暂不投影。
 *
 * 数据来源：blueprint.parts（transform / visible / colorOverride）+
 * 注入的 getTemplate（PartLibrary.getPartTemplate）。模块不直接 import
 * PartLibrary，便于 Node 单测以 data URL 加载。
 */

export const PREVIEW_VIEWS = [
    { id: "top", label: "俯视" },
    { id: "side", label: "侧视" }
]

const DEFAULT_COLOR = "#2a3546"

/** 无 colorSlot 的类别在没有整机色时的示意底色 */
const CATEGORY_FALLBACK = {
    fuselage: "#94a3b8",
    wing: "#3b5bdb",
    tail: "#64748b",
    engine: "#334155",
    gear: "#cbd5e1",
    cockpit: "#0b1220",
    store: "#475569",
    other: "#64748b"
}

/**
 * 蓝图未显式设置整机色时的预览缺省色，对齐 Livery 默认涂装
 * （机身灰、翼根蓝、翼尖/饰条橙），让新蓝图打开就有层次。
 * 仅用于示意图，不写入 blueprint.colors，也不影响颜色输入框的“未自定义”语义。
 */
const PREVIEW_DEFAULT_COLORS = {
    side: "#94a3b8",
    back: "#64748b",
    belly: "#cbd5e1",
    stripe: "#f97316",
    wingRoot: "#3b5bdb",
    wingTip: "#f97316"
}

const DEG = Math.PI / 180

/** 轴对齐矩形（输入为 [x1,z1] 与 [x2,z2]，top 用；side 时第一维是 z） */
function rect(a, b, c, d) {
    return [
        [a, b],
        [c, b],
        [c, d],
        [a, d]
    ]
}

/** 以 (cx,cy) 为中心、半径 r 的 n 边近似圆（用于起落架轮子） */
function disc(cx, cy, r, n = 10) {
    const pts = []
    for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2
        pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r])
    }
    return pts
}

/**
 * 各模板的示意轮廓。每个视图是“多个多边形”的数组；
 * top 点为 [x,z]，side 点为 [z,y]。
 */
const TEMPLATE_SHAPES = {
    "fuselage.std": {
        top: [
            [
                [0, -3.6], [0.3, -3.0], [0.44, -2.2], [0.48, -1.2],
                [0.47, -0.2], [0.42, 0.9], [0.34, 1.8], [0.24, 2.5],
                [0.13, 2.95], [0, 3.05],
                [-0.13, 2.95], [-0.24, 2.5], [-0.34, 1.8], [-0.42, 0.9],
                [-0.47, -0.2], [-0.48, -1.2], [-0.44, -2.2], [-0.3, -3.0]
            ]
        ],
        side: [
            [
                [-3.6, 0.02], [-3.0, 0.16], [-2.2, 0.3], [-1.2, 0.4],
                [-0.2, 0.43], [0.9, 0.38], [1.8, 0.3], [2.5, 0.2],
                [2.95, 0.1], [3.05, 0.04],
                [2.95, -0.08], [2.5, -0.16], [1.8, -0.24], [0.9, -0.3],
                [-0.2, -0.34], [-1.2, -0.32], [-2.2, -0.24], [-3.0, -0.12]
            ]
        ]
    },

    "wing.main": {
        // 决策 124：俯视拆成左 / 右两个闭合多边形，便于按 params.side 只画一侧；
        // 翼根之间（x≈±0.35）由机身轮廓覆盖，默认成对时视觉与原整体多边形一致。
        top: [
            [
                [0.35, -0.9], [3.7, 0.35], [3.7, 1.35], [0.35, 1.35]
            ],
            [
                [-0.35, 1.35], [-3.7, 1.35], [-3.7, 0.35], [-0.35, -0.9]
            ]
        ],
        side: [
            [
                [-0.9, 0.06], [0.35, 0.03], [1.35, 0.0], [1.35, -0.06],
                [0.35, -0.09], [-0.9, -0.04]
            ]
        ]
    },

    "tail.horizontal": {
        // 决策 127：俯视拆成左 / 右两个闭合多边形，便于按 params.side 只画一侧；
        // 翼根窄条（x≈±0.25）由机身轮廓覆盖，默认成对时与原整体多边形等价。
        top: [
            [
                [0.25, 1.55], [1.5, 1.85], [1.5, 2.4], [0.25, 2.4]
            ],
            [
                [-0.25, 2.4], [-1.5, 2.4], [-1.5, 1.85], [-0.25, 1.55]
            ]
        ],
        side: [
            [
                [1.55, 0.05], [2.4, 0.04], [2.4, -0.03], [1.55, -0.04]
            ]
        ]
    },

    "tail.vertical": {
        top: [rect(-0.05, 1.35, 0.05, 2.4)],
        side: [
            [
                [1.35, 0.25], [1.75, 1.25], [2.25, 1.25], [2.4, 0.25]
            ]
        ]
    },

    "cockpit.canopy": {
        top: [
            [
                [0, -1.55], [0.24, -1.35], [0.33, -0.9], [0.3, -0.4],
                [0.2, 0.1], [0, 0.35],
                [-0.2, 0.1], [-0.3, -0.4], [-0.33, -0.9], [-0.24, -1.35]
            ]
        ],
        side: [
            [
                [-1.55, 0.42], [-1.2, 0.62], [-0.7, 0.74], [-0.2, 0.72],
                [0.2, 0.58], [0.35, 0.44], [0.2, 0.4], [-0.2, 0.38],
                [-0.7, 0.38], [-1.2, 0.4]
            ]
        ]
    },

    "engine.intake": {
        top: [
            rect(0.36, -0.35, 0.56, 0.55),
            rect(-0.56, -0.35, -0.36, 0.55)
        ],
        side: [rect(-0.35, -0.22, 0.55, 0.08)]
    },

    "engine.flame": {
        top: [[[0, 2.5], [0.22, 3.6], [-0.22, 3.6]]],
        side: [[[2.5, 0.18], [3.6, 0], [2.5, -0.18]]]
    },

    "gear.nose": {
        top: [rect(-0.1, -1.15, 0.1, -0.95)],
        side: [
            rect(-1.08, -0.4, -1.02, 0.12),
            disc(-1.05, -0.61, 0.11)
        ]
    },

    "gear.main": {
        top: [
            rect(0.415, 0.23, 0.585, 0.47),
            rect(-0.585, 0.23, -0.415, 0.47)
        ],
        side: [
            rect(0.32, -0.36, 0.38, 0.02),
            disc(0.35, -0.6, 0.12)
        ]
    },

    "store.hardpoint": {
        top: [
            rect(2.08, 0.12, 2.22, 1.62),
            rect(-2.22, 0.12, -2.08, 1.62)
        ],
        side: [rect(0.12, -0.64, 1.62, -0.46)]
    },

    // 座舱内部件：外部视角默认透明，示意图用虚线低对比轮廓提示位置
    "cockpit.frame": {
        top: [rect(-0.76, -1.15, 0.76, -1.0)],
        side: [rect(-1.1, 0.3, -0.95, 0.55)]
    },
    "cockpit.screens": {
        top: [rect(-0.4, -1.0, 0.4, -0.96)],
        side: [rect(-1.0, 0.34, -0.97, 0.46)]
    }
}

/** 座舱内部件在示意图中以虚线绘制 */
const DASHED_TEMPLATES = new Set(["cockpit.frame", "cockpit.screens"])

function clampNum(v, fallback) {
    return typeof v === "number" && Number.isFinite(v) ? v : fallback
}

/**
 * 解析部件在示意图中的填充色：部件覆盖色 > 模板 colorSlot 对应的整机色 > 类别默认。
 */
export function resolvePartColor(part, template, colors) {
    if (part && typeof part.colorOverride === "string" && part.colorOverride) {
        return part.colorOverride
    }
    const slot = template && template.colorSlot
    if (slot && colors && typeof colors[slot] === "string" && colors[slot]) {
        return colors[slot]
    }
    // 蓝图未设置该整机色时，用游戏默认涂装色板（仅预览）
    if (slot && PREVIEW_DEFAULT_COLORS[slot]) {
        return PREVIEW_DEFAULT_COLORS[slot]
    }
    return (
        (template && CATEGORY_FALLBACK[template.category]) || DEFAULT_COLOR
    )
}

/** 把局部点按 transform 投影到指定视图的屏幕坐标（SVG y 向下）。 */
function projectPoint(point, view, transform) {
    const [a, b] = point
    const pos = transform.position || [0, 0, 0]
    const rot = transform.rotation || [0, 0, 0]
    const scl = transform.scale || [1, 1, 1]

    if (view === "top") {
        let x = a * clampNum(scl[0], 1)
        let z = b * clampNum(scl[2], 1)
        const ry = clampNum(rot[1], 0) * DEG
        const c = Math.cos(ry)
        const s = Math.sin(ry)
        // 与 FlightModel.transform 的 Ry 一致（y=0 时 z2=z）
        const wx = x * c + z * s
        const wz = -x * s + z * c
        // 屏幕 y 向下：机头 -Z 朝上，故直接用 wz（z 负 → y 负）
        return [wx + clampNum(pos[0], 0), wz + clampNum(pos[2], 0)]
    }

    // side：输入 [z, y]
    let z = a * clampNum(scl[2], 1)
    let y = b * clampNum(scl[1], 1)
    const rx = clampNum(rot[0], 0) * DEG
    const c = Math.cos(rx)
    const s = Math.sin(rx)
    // 与 FlightModel.transform 的 Rx 一致
    const wy = y * c - z * s
    const wz = y * s + z * c
    // 屏幕 x 向右：机头 -Z 朝左，故直接用 wz（z 负 → x 负）；
    // 屏幕 y 向下，Y 向上，故 y 取负。
    return [wz + clampNum(pos[2], 0), -(wy + clampNum(pos[1], 0))]
}

/**
 * 把 SVG 用户坐标下的指针增量换算为世界平移增量。
 *
 * 正交视图的屏幕轴与世界轴对应关系（与 projectPoint 互为逆映射）：
 * - top（俯视）：屏幕 x = 世界 X，屏幕 y = 世界 Z（机头 -Z 朝上）；
 * - side（侧视）：屏幕 x = 世界 Z（机头 -Z 朝左），屏幕 y = -世界 Y。
 *
 * 拖拽改变的是部件的世界 position，与部件自身旋转 / 缩放无关：
 * 旋转只作用于局部顶点，position 在投影时直接叠加。
 *
 * @param {"top"|"side"} view
 * @param {number} dxSvg SVG 用户坐标 x 增量（已由屏幕像素经 CTM 换算）
 * @param {number} dySvg SVG 用户坐标 y 增量
 * @returns {{x:number,y:number,z:number}}
 */
export function screenDeltaToWorld(view, dxSvg, dySvg) {
    const dx = Number.isFinite(dxSvg) ? dxSvg : 0
    const dy = Number.isFinite(dySvg) ? dySvg : 0
    if (view === "side") {
        // 侧视：横向拖 Z，纵向拖 Y（屏幕向下对应世界 Y 减小）
        return { x: 0, y: -dy, z: dx }
    }
    // 俯视：横向拖 X，纵向拖 Z（屏幕向下对应世界 Z 增大）
    return { x: dx, y: 0, z: dy }
}

/**
 * 以起始 position 为基准，叠加一次拖拽的世界位移，返回新的 position 数组。
 * 只改当前正交视图允许的两个轴，第三个轴保持不变；不做范围钳制
 * （越界由 validateBlueprint / EditorController 统一钳制并告警）。
 *
 * @param {"top"|"side"} view
 * @param {number[]} startPosition 拖拽开始时的 [x,y,z]
 * @param {number} dxSvg
 * @param {number} dySvg
 * @returns {number[]} 新的 [x,y,z]（不修改入参）
 */
export function positionAfterDrag(view, startPosition, dxSvg, dySvg) {
    const base = Array.isArray(startPosition) ? startPosition : [0, 0, 0]
    const bx = Number.isFinite(base[0]) ? base[0] : 0
    const by = Number.isFinite(base[1]) ? base[1] : 0
    const bz = Number.isFinite(base[2]) ? base[2] : 0
    const d = screenDeltaToWorld(view, dxSvg, dySvg)
    return [bx + d.x, by + d.y, bz + d.z]
}

function pointsToAttr(points) {
    return points
        .map((p) => `${p[0].toFixed(2)},${p[1].toFixed(2)}`)
        .join(" ")
}

/**
 * 决策 125：主翼俯视示意轮廓（局部 [x,z]），按 span / sweep 生成左右两个多边形。
 * 基准值与 PlaneGeometry.computeMainWingLayout 保持一致（θ0=atan2(1.25,3.35)、
 * 翼根 x=.35、根弦 -.9~1.35、尖弦 1.0）。2D 仅为近似装配示意，不追求与 3D
 * 逐点一致；厚度沿 Y，在俯视（x-z）中不可见。坐标保留 3 位小数避免浮点长尾。
 */
const WING_PREVIEW_BASE_SWEEP_RAD = Math.atan2(1.25, 3.35)
const round3 = (v) => Math.round(v * 1000) / 1000
export function computeWingPreviewTop(span, sweepDeltaDeg) {
    const s = Number.isFinite(span) ? span : 1
    const delta = Number.isFinite(sweepDeltaDeg) ? sweepDeltaDeg : 0
    const rootX = 0.35
    const tipX = rootX + (3.7 - rootX) * s
    const zRootLead = -0.9
    const zRootTrail = 1.35
    const tipChord = 1.0
    const zTipLead =
        zRootLead +
        (tipX - rootX) *
            Math.tan(WING_PREVIEW_BASE_SWEEP_RAD + (delta * Math.PI) / 180)
    const zTipTrail = zTipLead + tipChord
    const r = round3
    return [
        // 右翼（x>0）
        [
            [r(rootX), r(zRootLead)],
            [r(tipX), r(zTipLead)],
            [r(tipX), r(zTipTrail)],
            [r(rootX), r(zRootTrail)]
        ],
        // 左翼（x<0，点序与静态轮廓一致）
        [
            [r(-rootX), r(zRootTrail)],
            [r(-tipX), r(zTipTrail)],
            [r(-tipX), r(zTipLead)],
            [r(-rootX), r(zRootLead)]
        ]
    ]
}

/** 侧视翼型（z-y）按厚度倍率以 y=0 为中心缩放；thickness=1 / 非法时原样返回。 */
export function scaleWingPreviewSide(polys, thickness) {
    if (!Number.isFinite(thickness) || thickness === 1) return polys
    return polys.map((poly) =>
        poly.map(([z, y]) => [z, round3(y * thickness)])
    )
}

/**
 * 平尾俯视示意（决策 127）：翼根 x=.25、后缘 z=2.4 平直、前缘根 1.55 / 尖 1.85
 * 固定，仅翼尖 x 随 span 外移。返回 [右翼, 左翼] 两个闭合多边形。
 * 与 3D 同样是近似（不追求逐点一致），坐标保留 3 位小数。
 */
export function computeTailPreviewTop(span) {
    const s = Number.isFinite(span) ? span : 1
    const rootX = 0.25
    const tipX = rootX + (1.5 - rootX) * s
    const r = round3
    return [
        [
            [r(rootX), 1.55],
            [r(tipX), 1.85],
            [r(tipX), 2.4],
            [r(rootX), 2.4]
        ],
        [
            [r(-rootX), 2.4],
            [r(-tipX), 2.4],
            [r(-tipX), 1.85],
            [r(-rootX), 1.55]
        ]
    ]
}

/**
 * 以每个多边形自身包围盒中心为锚，分别缩放两个轴（盒体类部件的 2D 近似）。
 * sx/sy 为 1 或非法时对应轴不变；坐标保留 3 位小数。
 */
export function scalePolysAboutCenter(polys, sx, sy) {
    const ax = Number.isFinite(sx) ? sx : 1
    const ay = Number.isFinite(sy) ? sy : 1
    if (ax === 1 && ay === 1) return polys
    return polys.map((poly) => {
        let minX = Infinity
        let maxX = -Infinity
        let minY = Infinity
        let maxY = -Infinity
        for (const [x, y] of poly) {
            if (x < minX) minX = x
            if (x > maxX) maxX = x
            if (y < minY) minY = y
            if (y > maxY) maxY = y
        }
        const cx = (minX + maxX) / 2
        const cy = (minY + maxY) / 2
        return poly.map(([x, y]) => [
            round3(cx + (x - cx) * ax),
            round3(cy + (y - cy) * ay)
        ])
    })
}

/**
 * 垂尾侧视示意（z-y）：高度以根部 y=.25 为锚，弦长以前缘 z 为锚、后缘伸缩。
 * 与 3D 同为近似（不追求逐点一致），坐标保留 3 位小数。
 */
export function computeVerticalTailPreviewSide(height, chord) {
    const h = Number.isFinite(height) ? height : 1
    const c = Number.isFinite(chord) ? chord : 1
    const y0 = 0.25
    const y1 = y0 + 1.0 * h
    const z0 = 1.35
    const zTop0 = 1.75
    const z1 = z0 + 1.05 * c
    const zTop1 = zTop0 + 0.5 * c
    const r = round3
    // 顺序与静态轮廓一致：根前、尖前、尖后、根后。
    return [
        [
            [r(z0), r(y0)],
            [r(zTop0), r(y1)],
            [r(zTop1), r(y1)],
            [r(z1), r(y0)]
        ]
    ]
}

/**
 * 垂尾俯视示意（x-z）：厚度缩放 x 半宽，弦长以前缘 z=1.35 为锚、后缘伸缩。
 */
export function computeVerticalTailPreviewTop(thickness, chord) {
    const t = Number.isFinite(thickness) ? thickness : 1
    const c = Number.isFinite(chord) ? chord : 1
    const x = 0.05 * t
    const z0 = 1.35
    const z1 = z0 + 1.05 * c
    const r = round3
    return [
        [
            [-r(x), r(z0)],
            [r(x), r(z0)],
            [r(x), r(z1)],
            [-r(x), r(z1)]
        ]
    ]
}

/**
 * 构建预览模型（纯数据，便于单测）。
 *
 * @param {object} blueprint 蓝图（parts / colors）
 * @param {{view?:string, selectedUid?:string|null, getTemplate?:Function}} options
 * @returns {{view:string, viewBox:number[], shapes:Array, visibleCount:number,
 *   hiddenCount:number, empty:boolean, bounds:object|null}}
 */
export function buildPreviewModel(blueprint, options = {}) {
    const view = options.view === "side" ? "side" : "top"
    const selectedUid = options.selectedUid || null
    const getTemplate =
        typeof options.getTemplate === "function"
            ? options.getTemplate
            : () => undefined
    const parts =
        blueprint && Array.isArray(blueprint.parts) ? blueprint.parts : []
    const colors = (blueprint && blueprint.colors) || {}

    const shapes = []
    let visibleCount = 0
    let hiddenCount = 0
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity

    const includeBounds = (pts) => {
        for (const [x, y] of pts) {
            if (x < minX) minX = x
            if (y < minY) minY = y
            if (x > maxX) maxX = x
            if (y > maxY) maxY = y
        }
    }

    // 决策 124：判断一个俯视多边形是否完全位于某一侧（局部 x 符号）。
    // 跨中轴（如机身）或含 x≈0 的多边形返回 null，不做左右过滤。
    const localPolySide = (poly) => {
        let hasPos = false
        let hasNeg = false
        for (const [x] of poly) {
            if (x > 1e-9) hasPos = true
            else if (x < -1e-9) hasNeg = true
        }
        if (hasPos && !hasNeg) return "right"
        if (hasNeg && !hasPos) return "left"
        return null
    }

    for (const part of parts) {
        if (!part || typeof part.uid !== "string") continue
        if (part.visible === false) {
            hiddenCount++
            continue
        }
        visibleCount++

        const template = getTemplate(part.templateId)
        const shapeDef = TEMPLATE_SHAPES[part.templateId]
        let polys = shapeDef && shapeDef[view]
        if (!polys || !polys.length) continue

        // 决策 125：主翼俯视随 span / sweep 重建，侧视随 thickness 缩放；
        // 决策 127：平尾俯视随 span 重建、侧视随 thickness 缩放。
        // 其余模板仍用静态近似轮廓。
        if (part.templateId === "wing.main") {
            if (view === "top") {
                polys = computeWingPreviewTop(
                    part.params && part.params.span,
                    part.params && part.params.sweep
                )
            } else if (view === "side") {
                polys = scaleWingPreviewSide(
                    polys,
                    part.params && part.params.thickness
                )
            }
        } else if (part.templateId === "tail.horizontal") {
            if (view === "top") {
                polys = computeTailPreviewTop(part.params && part.params.span)
            } else if (view === "side") {
                polys = scaleWingPreviewSide(
                    polys,
                    part.params && part.params.thickness
                )
            }
        } else if (part.templateId === "tail.vertical") {
            if (view === "side") {
                polys = computeVerticalTailPreviewSide(
                    part.params && part.params.height,
                    part.params && part.params.chord
                )
            } else if (view === "top") {
                polys = computeVerticalTailPreviewTop(
                    part.params && part.params.thickness,
                    part.params && part.params.chord
                )
            }
        } else if (part.templateId === "engine.intake") {
            // 俯视 [x,z]：x=截面宽 size、z=长度 length；侧视 [z,y]：z=length、y=size。
            if (view === "top") {
                polys = scalePolysAboutCenter(
                    polys,
                    part.params && part.params.size,
                    part.params && part.params.length
                )
            } else if (view === "side") {
                polys = scalePolysAboutCenter(
                    polys,
                    part.params && part.params.length,
                    part.params && part.params.size
                )
            }
        }

        const color = resolvePartColor(part, template, colors)
        const selected = part.uid === selectedUid
        const dashed = DASHED_TEMPLATES.has(part.templateId)
        // 装配示意以清晰为先：座舱盖用半透明玻璃感，座舱内部件用虚线低透明
        // （表达“外部视角默认隐藏”）；不沿用 render.opacity（那是飞行视角透明度）。
        let fillOpacity = 1
        if (dashed) fillOpacity = 0.12
        else if (template && template.category === "cockpit") fillOpacity = 0.82

        // 决策 124：主翼 params.side=left/right 时，俯视只画对应侧多边形。
        // 侧视（z-y 平面）左右投影重合，不做过滤；其它部件无 side 参数，不受影响。
        const sideParam = part.params && part.params.side
        for (const poly of polys) {
            if (
                view === "top" &&
                (sideParam === "left" || sideParam === "right")
            ) {
                const polySide = localPolySide(poly)
                if (polySide && polySide !== sideParam) continue
            }
            const projected = poly.map((p) =>
                projectPoint(p, view, part.transform || {})
            )
            includeBounds(projected)
            shapes.push({
                uid: part.uid,
                templateId: part.templateId,
                name: template ? template.name : part.templateId,
                points: projected,
                fill: color,
                selected,
                dashed,
                opacity: fillOpacity
            })
        }
    }

    let viewBox
    let bounds = null
    if (shapes.length) {
        const pad = 1.4
        // 保证最小可视范围，避免只有一个小部件时视图被放得过大
        const w = Math.max(maxX - minX, 8)
        const h = Math.max(maxY - minY, 5)
        const cx = (minX + maxX) / 2
        const cy = (minY + maxY) / 2
        viewBox = [
            cx - w / 2 - pad,
            cy - h / 2 - pad,
            w + pad * 2,
            h + pad * 2
        ]
        bounds = { minX, minY, maxX, maxY }
    } else {
        // 无可见部件时给一个默认机头朝上的参考框
        viewBox = [-6, -4.5, 12, 9]
    }

    return {
        view,
        viewBox,
        shapes,
        visibleCount,
        hiddenCount,
        empty: shapes.length === 0,
        bounds
    }
}

function escapeXml(value) {
    return String(value)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&apos;")
}

/** 把预览模型渲染成 SVG 字符串（数据均经校验 / 转义）。 */
export function renderPreviewSvg(model) {
    if (!model || !Array.isArray(model.shapes) || !model.shapes.length) {
        return ""
    }
    const [vx, vy, vw, vh] = model.viewBox
    const body = model.shapes
        .map((s) => {
            const stroke = s.selected
                ? "#67e8f9"
                : s.dashed
                  ? "rgba(148,163,184,0.6)"
                  : "rgba(148,163,184,0.42)"
            const sw = s.selected ? 2 : 1
            const cls = ["ed-preview-shape"]
            if (s.selected) cls.push("is-selected")
            if (s.dashed) cls.push("is-dashed")
            const dash = s.dashed ? ' stroke-dasharray="5 4"' : ""
            return (
                `<polygon class="${cls.join(" ")}" data-uid="${escapeXml(
                    s.uid
                )}" ` +
                `points="${pointsToAttr(s.points)}" ` +
                `fill="${escapeXml(s.fill)}" fill-opacity="${s.opacity}" ` +
                `stroke="${stroke}" stroke-width="${sw}" ` +
                `stroke-linejoin="round" vector-effect="non-scaling-stroke"${dash}>` +
                `<title>${escapeXml(s.name)}</title></polygon>`
            )
        })
        .join("")

    return (
        `<svg class="ed-preview-svg" viewBox="${vx.toFixed(2)} ${vy.toFixed(
            2
        )} ${vw.toFixed(2)} ${vh.toFixed(2)}" ` +
        `preserveAspectRatio="xMidYMid meet" role="img" ` +
        `aria-label="蓝图装配示意图">` +
        body +
        `</svg>`
    )
}
