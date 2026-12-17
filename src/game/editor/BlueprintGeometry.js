/**
 * M19 蓝图烘焙前解析层（纯逻辑，不依赖 DOM / renderer3d / PlaneGeometry）。
 *
 * 定位：
 * - 真正的「顶点变换 + 合并 + 法线 / 颜色缓冲生成」属于几何烘焙算法，
 *   由项目作者按烘焙约定手写（后续可在此文件追加 bakeBlueprintGeometry 顶点层）。
 * - 本模块只负责把「蓝图实例 + 当前涂装」解析成稳定的**烘焙描述符**：
 *   最终颜色、世界变换（度→弧度）、几何键、透明度、锚点、显隐等，
 *   供未来的顶点烘焙、编辑器 3D 预览、试飞工厂共同消费，避免三处各写一套口径。
 *
 * 颜色优先级约定：
 *   部件 colorOverride > 蓝图整机色 colors[template.colorSlot] >
 *   当前 Livery 同槽色 > 模板类别兜底色。
 * 蓝图只持久化 6 个主色槽；未设置的槽位在每次解析时继承当前 Livery，
 * 不把继承色固化进蓝图（玩家之后换涂装，未自定义的槽位会跟随）。
 *
 * 坐标约定与 PlaneGeometry / FlightModel 一致：Y 向上、机头 -Z；
 * 欧拉角为度、顺序 XYZ（设计 §3.3），本模块只做度→弧度，不做旋转矩阵。
 */

/** 与 BlueprintTypes.COLOR_KEYS / Livery.EDITABLE_FIELDS 对齐的 6 个主色槽 */
export const BAKE_COLOR_KEYS = [
    "side",
    "back",
    "belly",
    "stripe",
    "wingRoot",
    "wingTip"
]

/** 无 colorSlot 或涂装缺色时的类别兜底（与 EditorPreview2D.CATEGORY_FALLBACK 同值） */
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

const DEFAULT_FALLBACK = "#2a3546"
const HEX_RE = /^#[0-9a-fA-F]{6}$/
const DEG = Math.PI / 180

/** 合法 #rrggbb（允许首尾空白、大小写），返回小写；非法 / 空返回 null。 */
function normalizeHex(value) {
    if (typeof value !== "string") return null
    const trimmed = value.trim()
    return HEX_RE.test(trimmed) ? trimmed.toLowerCase() : null
}

function finiteNumber(value, fallback) {
    return typeof value === "number" && Number.isFinite(value)
        ? value
        : fallback
}

/**
 * 合并蓝图整机色与当前 Livery：蓝图 6 槽覆盖 Livery 同名字段，
 * Livery 的其余派生角色（radome/canopy/...）原样保留。
 * 不修改入参。
 *
 * @param {object} [blueprintColors] 蓝图 colors（仅 6 主色）
 * @param {object} [baseLiveryColors] 当前涂装完整 colors
 * @returns {Record<string,string>} 合并后的颜色表（仅合法 hex）
 */
export function resolveBlueprintLivery(blueprintColors, baseLiveryColors) {
    const out = {}
    const base =
        baseLiveryColors && typeof baseLiveryColors === "object"
            ? baseLiveryColors
            : {}

    for (const key of Object.keys(base)) {
        const c = normalizeHex(base[key])
        if (c) out[key] = c
    }

    const bp =
        blueprintColors && typeof blueprintColors === "object"
            ? blueprintColors
            : {}
    for (const key of BAKE_COLOR_KEYS) {
        const c = normalizeHex(bp[key])
        if (c) out[key] = c
    }

    return out
}

/**
 * 解析单个部件的最终烘焙颜色。
 *
 * @param {object} part 蓝图部件实例
 * @param {object|undefined} template PartLibrary 模板（getPartTemplate 返回）
 * @param {Record<string,string>} livery resolveBlueprintLivery 的结果
 * @returns {string} #rrggbb
 */
export function resolvePartBakeColor(part, template, livery) {
    const override = normalizeHex(part && part.colorOverride)
    if (override) return override

    const slot = template && template.colorSlot
    if (slot) {
        const inherited = normalizeHex(livery && livery[slot])
        if (inherited) return inherited
    }

    const category = template && template.category
    return (category && CATEGORY_FALLBACK[category]) || DEFAULT_FALLBACK
}

/**
 * 把部件 transform 规范化为烘焙所需结构。
 * 校验层（validateBlueprint）已钳制范围，这里只做防御性 NaN 兜底与单位换算，
 * 不重复钳制，避免与数据层口径分叉。
 *
 * @param {object} [transform]
 * @returns {{position:number[], rotationDeg:number[], rotationRad:number[], scale:number[]}}
 */
export function resolvePartTransform(transform) {
    const src =
        transform && typeof transform === "object" ? transform : {}
    const pos = Array.isArray(src.position) ? src.position : []
    const rot = Array.isArray(src.rotation) ? src.rotation : []
    const scl = Array.isArray(src.scale) ? src.scale : []

    const position = [
        finiteNumber(pos[0], 0),
        finiteNumber(pos[1], 0),
        finiteNumber(pos[2], 0)
    ]
    const rotationDeg = [
        finiteNumber(rot[0], 0),
        finiteNumber(rot[1], 0),
        finiteNumber(rot[2], 0)
    ]
    const scale = [
        finiteNumber(scl[0], 1),
        finiteNumber(scl[1], 1),
        finiteNumber(scl[2], 1)
    ]

    return {
        position,
        rotationDeg,
        rotationRad: rotationDeg.map((d) => d * DEG),
        scale
    }
}

function cloneJson(value) {
    if (value === undefined || value === null) return null
    try {
        return JSON.parse(JSON.stringify(value))
    } catch {
        return null
    }
}

/**
 * 按部件 side 参数过滤成对挂点锚（anchors.hardpoints，当前为翼下挂架）。
 * x=0 的中线锚保留；其它锚类型（如 flame）不受影响。side 非 left/right 时
 * 仅做深拷贝、不过滤。返回新对象，不污染模板。
 */
function filterHardpointsBySide(anchors, side) {
    const cloned = cloneJson(anchors)
    if (!cloned || !Array.isArray(cloned.hardpoints)) return cloned
    if (side !== "left" && side !== "right") return cloned
    const wantSign = side === "left" ? -1 : 1
    cloned.hardpoints = cloned.hardpoints.filter(
        (p) =>
            !Array.isArray(p) ||
            p[0] === 0 ||
            Math.sign(p[0]) === wantSign
    )
    return cloned
}

/**
 * 把蓝图解析为烘焙描述符列表（不生成顶点）。
 *
 * @param {object} blueprint 已校验蓝图（防御性读取，未校验也不抛错）
 * @param {object} [options]
 * @param {(templateId:string)=>object|undefined} [options.getTemplate]
 *        PartLibrary.getPartTemplate；缺省视为无模板（全部跳过并告警）
 * @param {object} [options.liveryColors] 当前涂装完整 colors
 * @param {boolean} [options.includeHidden=false] 是否保留 visible=false 的部件
 *        （默认跳过；描述符自身仍带 visible 字段，顶点层可据此决定是否生成）
 * @param {number} [options.maxParts=64] 部件数上限（安全清单：防止超大蓝图卡死）
 * @returns {{
 *   descriptors:Array, livery:Record<string,string>,
 *   visibleCount:number, hiddenCount:number, skippedCount:number,
 *   warnings:string[], total:number
 * }}
 */
export function buildBakeDescriptors(blueprint, options = {}) {
    const getTemplate =
        typeof options.getTemplate === "function"
            ? options.getTemplate
            : () => undefined
    const livery = resolveBlueprintLivery(
        blueprint && blueprint.colors,
        options.liveryColors
    )
    const bpColors =
        blueprint && typeof blueprint.colors === "object" && blueprint.colors
            ? blueprint.colors
            : {}

    const maxParts =
        Number.isInteger(options.maxParts) && options.maxParts > 0
            ? options.maxParts
            : 64
    const includeHidden = options.includeHidden === true

    const rawParts =
        blueprint && Array.isArray(blueprint.parts) ? blueprint.parts : []

    const descriptors = []
    const warnings = []
    let visibleCount = 0
    let hiddenCount = 0
    let skippedCount = 0

    const limited = rawParts.slice(0, maxParts)
    if (rawParts.length > maxParts) {
        warnings.push(
            `部件数量超过烘焙上限 ${maxParts}，仅解析前 ${maxParts} 个`
        )
    }

    for (const raw of limited) {
        if (!raw || typeof raw !== "object") {
            skippedCount++
            warnings.push("存在非对象部件，已跳过")
            continue
        }
        if (typeof raw.uid !== "string" || !raw.uid) {
            skippedCount++
            warnings.push("存在缺少 uid 的部件，已跳过")
            continue
        }

        const isVisible = raw.visible !== false
        if (!isVisible) {
            hiddenCount++
            if (!includeHidden) continue
        } else {
            visibleCount++
        }

        const template = getTemplate(raw.templateId)
        if (!template) {
            skippedCount++
            warnings.push(
                `部件 ${raw.uid} 使用了未知模板 ${String(raw.templateId)}，已跳过`
            )
            continue
        }

        const source =
            template.source && typeof template.source === "object"
                ? template.source
                : {}

        // 颜色是否由用户显式指定（部件覆盖，或蓝图整机色设置了该槽）。
        // 未显式指定时，烘焙默认保留 builder 自带的逐顶点渐变（翼根/翼尖等），
        // 只有显式改色才用单色覆盖。
        const explicitOverride = normalizeHex(raw.colorOverride)
        const explicitSlot =
            template.colorSlot && normalizeHex(bpColors[template.colorSlot])
        const colorExplicit = !!(explicitOverride || explicitSlot)

        descriptors.push({
            uid: raw.uid,
            templateId: raw.templateId,
            name: template.name || raw.templateId,
            category: template.category || "other",
            geometryKey: source.geometryKey || null,
            geometryKeys: Array.isArray(source.geometryKeys)
                ? source.geometryKeys.slice()
                : null,
            builder: source.builder || null,
            color: resolvePartBakeColor(raw, template, livery),
            colorExplicit,
            colorSlot: template.colorSlot || null,
            opacity:
                template.render &&
                typeof template.render.opacity === "number"
                    ? template.render.opacity
                    : 1,
            visible: isVisible,
            transform: resolvePartTransform(raw.transform),
            params:
                raw.params && typeof raw.params === "object"
                    ? { ...raw.params }
                    : {},
            anchors: filterHardpointsBySide(
                template.anchors,
                raw.params && raw.params.side
            ),
            requiredGroup: template.requiredGroup || null
        })
    }

    return {
        descriptors,
        livery,
        visibleCount,
        hiddenCount,
        skippedCount,
        warnings,
        total: descriptors.length
    }
}

/**
 * 按几何键聚合描述符数量，供后续顶点合并 / draw call 预算使用。
 * 不估算顶点数（本层没有几何数据）。
 *
 * @param {Array} descriptors buildBakeDescriptors().descriptors
 * @returns {Record<string, number>}
 */
export function countByGeometryKey(descriptors) {
    const out = {}
    for (const d of descriptors || []) {
        const keys = d.geometryKeys || (d.geometryKey ? [d.geometryKey] : [])
        for (const key of keys) {
            if (!key) continue
            out[key] = (out[key] || 0) + 1
        }
    }
    return out
}

/**
 * 把一个部件的局部顶点按其 transform 变换到蓝图世界坐标。
 *
 * 变换顺序与 FlightModel.transform 完全一致（列向量约定）：
 *   先缩放 S，再 Rz(roll) → Rx(pitch) → Ry(yaw)，最后平移 position。
 * 蓝图 rotation=[rx,ry,rz]（度，XYZ 欧拉）在此映射为
 * rx=pitch、ry=yaw、rz=roll；若后续改用 three.js 风格的 XYZ 内旋
 * （R=Rx·Ry·Rz），只需调整本函数的旋转段，调用方无需改动。
 *
 * 注意：本函数只变换位置顶点；法线由渲染器 / GeometryBuilder 在合并后
 * 重算（与现有 PlaneGeometry 不传 normals 的做法一致），不做法线矩阵。
 *
 * 顶点形态：同时接受两种非索引形态——
 *   扁平 number[]（[x,y,z, ...]，决策 104 单测口径）与
 *   嵌套 number[][]（[[x,y,z], ...]，PlaneGeometry.buildFuselage 等真实
 *   放样函数的输出形态）。无论输入哪种，本函数统一返回**扁平 number[]**，
 *   作为烘焙层内部唯一口径；未来渲染适配时再按需 chunk 回三元组。
 *
 * @param {Array<number>|Array<number[]>} vertices 局部顶点（扁平或嵌套）
 * @param {{position:number[],rotationRad:number[],scale:number[]}} transform
 *        resolvePartTransform() 的返回
 * @returns {number[]|null} 新的扁平数组（不修改输入）；长度非法 / 含非有限数时返回 null
 */
export function transformVertices(vertices, transform) {
    if (!Array.isArray(vertices)) return null

    // 空数组合法（没有顶点），直接返回空扁平数组。
    if (vertices.length === 0) return []

    const nested = Array.isArray(vertices[0])
    // 嵌套时 length 是顶点数；扁平时 length 是坐标数。两者都必须是 3 的倍数。
    if (vertices.length % 3 !== 0) return null
    const vertexCount = nested ? vertices.length : vertices.length / 3

    const t = transform || {}
    const pos = Array.isArray(t.position) ? t.position : [0, 0, 0]
    const rot = Array.isArray(t.rotationRad) ? t.rotationRad : [0, 0, 0]
    const scl = Array.isArray(t.scale) ? t.scale : [1, 1, 1]

    const px = pos[0] || 0
    const py = pos[1] || 0
    const pz = pos[2] || 0
    const rx = rot[0] || 0
    const ry = rot[1] || 0
    const rz = rot[2] || 0
    const sx = scl[0] === undefined ? 1 : scl[0]
    const sy = scl[1] === undefined ? 1 : scl[1]
    const sz = scl[2] === undefined ? 1 : scl[2]

    const cp = Math.cos(rx)
    const sp = Math.sin(rx)
    const cy = Math.cos(ry)
    const sy_ = Math.sin(ry)
    const cr = Math.cos(rz)
    const sr = Math.sin(rz)

    const out = new Array(vertexCount * 3)
    for (let i = 0; i < vertexCount; i++) {
        let x
        let y
        let z
        if (nested) {
            const v = vertices[i]
            if (!Array.isArray(v) || v.length < 3) return null
            x = v[0]
            y = v[1]
            z = v[2]
        } else {
            x = vertices[i * 3]
            y = vertices[i * 3 + 1]
            z = vertices[i * 3 + 2]
        }
        if (
            !Number.isFinite(x) ||
            !Number.isFinite(y) ||
            !Number.isFinite(z)
        ) {
            return null
        }

        // 1) 缩放（先于旋转；非均匀缩放时顺序不可交换）
        const xs = x * sx
        const ys = y * sy
        const zs = z * sz

        // 2) Rz(roll)
        const x1 = xs * cr - ys * sr
        const y1 = xs * sr + ys * cr

        // 3) Rx(pitch)
        const y2 = y1 * cp - zs * sp
        const z2 = y1 * sp + zs * cp

        // 4) Ry(yaw) + 平移
        out[i * 3] = x1 * cy + z2 * sy_ + px
        out[i * 3 + 1] = y2 + py
        out[i * 3 + 2] = -x1 * sy_ + z2 * cy + pz
    }
    return out
}

/**
 * 试飞按钮的就绪状态（只做展示决策，不真正起飞）。
 *
 * 判定优先级：
 *   1. 缺少必需组（机身 / 主翼 / 发动机喷口 / 起落架 / 座舱）→ 阻断并列出名称；
 *   2. 必需组齐套但几何烘焙 / 试飞工厂尚未接通 → 仍禁用并说明；
 *   3. 两者都满足 → canFly=true（未来接通点击行为后启用）。
 *
 * 必需组的 id/label 解析属于 PartLibrary，本函数保持零相对依赖，
 * 由调用方把 `findMissingRequired(bp).map(g => g.label)` 传入。
 *
 * @param {object} [input]
 * @param {string[]} [input.missingLabels] 缺失必需组的中文名
 * @param {boolean} [input.geometryReady=false] 几何烘焙 / 试飞闭环是否已接通
 * @returns {{canFly:boolean, reason:string, title:string, missingLabels:string[]}}
 */
export function describeFlightReadiness(input = {}) {
    const raw = Array.isArray(input.missingLabels) ? input.missingLabels : []
    const missingLabels = raw
        .map((x) => (typeof x === "string" ? x.trim() : ""))
        .filter(Boolean)
    const geometryReady = input.geometryReady === true

    if (missingLabels.length) {
        return {
            canFly: false,
            reason: "missing-required",
            title: `试飞前需补齐必需部件：${missingLabels.join("、")}`,
            missingLabels
        }
    }

    if (!geometryReady) {
        return {
            canFly: false,
            reason: "geometry-not-ready",
            title: "必需部件已齐，但几何烘焙与试飞尚未接入",
            missingLabels: []
        }
    }

    return {
        canFly: true,
        reason: "ready",
        title: "开始试飞",
        missingLabels: []
    }
}

/**
 * 单次烘焙允许的最大顶点数（非索引，与 PlaneGeometry 一致）。
 * 超过即截断后续部件并告警，防止超大蓝图卡死主线程（设计 §8）。
 */
export const DEFAULT_MAX_BAKE_VERTICES = 300000

/**
 * 生成 / 校验一个部件的每顶点颜色（hex 字符串数组，长度 = 顶点数）。
 *
 * @param {number} vertexCount 顶点数（vertices.length / 3）
 * @param {string} fallbackColor 蓝图 / 涂装解析出的最终单色
 * @param {string[]} [builderColors] builder 自带的每顶点颜色（如翼根 / 翼尖渐变）
 * @param {"override"|"preserve"} [mode="override"]
 *   - override：忽略 builderColors，全部用 fallbackColor（用户配色优先，默认、可预测）；
 *   - preserve：builderColors 长度匹配时保留，否则回退单色。
 * @returns {{colors:string[], usedBuilderColors:boolean, fallback:boolean}}
 */
export function bakeVertexColors(
    vertexCount,
    fallbackColor,
    builderColors,
    mode = "override"
) {
    const count = Math.max(0, vertexCount | 0)
    const fallback =
        typeof fallbackColor === "string" && fallbackColor
            ? fallbackColor
            : "#ffffff"

    if (
        mode === "preserve" &&
        Array.isArray(builderColors) &&
        builderColors.length === count &&
        builderColors.every((c) => typeof c === "string" && c)
    ) {
        return {
            colors: builderColors.slice(),
            usedBuilderColors: true,
            fallback: false
        }
    }

    return {
        colors: new Array(count).fill(fallback),
        usedBuilderColors: false,
        fallback: true
    }
}

/**
 * 把蓝图烘焙成「已变换的局部顶点 + 每顶点颜色」的原始部件列表。
 *
 * 这是设计 §4.1 `bakeBlueprintGeometry` 的**编排骨架**：
 * - 复用 buildBakeDescriptors 的颜色 / 变换 / 显隐 / 几何键解析；
 * - 几何放样（buildFuselage / buildWing / ...）由作者通过 options.geometryBuilders 注入，
 *   本函数不内置任何机型顶点，也不做机翼左右镜像 / 参数化；
 * - 每个 builder 接收 `{ descriptor, params, color, livery, anchors, geometryKey }`，
 *   返回 `{ vertices, colors?, smooth? }`；一个复合模板（如起落架同时含
 *   gearMetal / gearWheel）可返回 `{ parts: [{ geometryKey, vertices, colors, smooth }] }`
 *   由本函数展开为多个烘焙部件；
 * - 顶点经 transformVertices 变换到蓝图世界坐标；颜色按 colorMode 处理；
 * - 单个 builder 抛错 / 顶点非法 / 缺 builder 都被隔离为 warning + 计数，不中断整体；
 * - 顶点总量超过 maxVertices 时截断后续部件。
 *
 * 输出的 BakedPart 是**纯数据**（vertices/colors/opacity/smooth/...），
 * 不含 PlaneGeometry 的 albedoLinear/shaded/out/localNormals/primitive 等运行时缓冲；
 * 未来接入渲染时，由适配层用 PlaneGeometry.createPart 同款逻辑包装
 * （base=vertices、out 初始零缓冲、primitive=null），或新建 BlueprintGeometry 类。
 *
 * @param {object} blueprint 已校验蓝图（防御性读取）
 * @param {object} [liveryColors] 当前涂装完整 colors
 * @param {object} [options]
 * @param {(templateId:string)=>object|undefined} [options.getTemplate]
 * @param {Record<string,(ctx:object)=>object>} [options.geometryBuilders]
 *        键查找顺序：descriptor.geometryKey → descriptor.builder → templateId。
 * @param {"auto"|"override"|"preserve"} [options.colorMode="auto"]
 *        auto：部件/整机显式改色时单色覆盖，否则保留 builder 逐顶点色；
 *        override：始终用解析单色；preserve：始终优先 builder 颜色。
 * @param {number} [options.maxVertices=300000]
 * @param {boolean} [options.includeHidden=false]
 * @param {number} [options.maxParts=64]
 * @returns {{
 *   ok:boolean, complete:boolean, error?:string,
 *   parts:Array, warnings:string[], missingKeys:string[], truncated:boolean,
 *   stats:{requested:number,baked:number,geometries:number,skipped:number,failed:number,vertices:number,maxVertices:number},
 *   livery:object
 * }}
 */
export function bakeBlueprintGeometry(blueprint, liveryColors, options = {}) {
    const emptyStats = (maxVertices) => ({
        requested: 0,
        baked: 0,
        geometries: 0,
        skipped: 0,
        failed: 0,
        vertices: 0,
        maxVertices
    })

    const maxVertices =
        Number.isInteger(options.maxVertices) && options.maxVertices > 0
            ? options.maxVertices
            : DEFAULT_MAX_BAKE_VERTICES

    const builders = options.geometryBuilders
    if (!builders || typeof builders !== "object") {
        return {
            ok: false,
            complete: false,
            error: "geometry-builders-required",
            parts: [],
            warnings: ["未提供 geometryBuilders，无法烘焙顶点"],
            missingKeys: [],
            truncated: false,
            stats: emptyStats(maxVertices),
            livery: {}
        }
    }

    const parsed = buildBakeDescriptors(blueprint, {
        getTemplate: options.getTemplate,
        liveryColors,
        includeHidden: options.includeHidden,
        maxParts: options.maxParts
    })

    // auto（默认）：部件/整机显式改色 → override 单色；否则 preserve builder 渐变。
    // 也可强制 override / preserve（测试或未来“整机单色”开关使用）。
    const requestedColorMode =
        options.colorMode === "preserve" || options.colorMode === "override"
            ? options.colorMode
            : "auto"
    const parts = []
    const warnings = parsed.warnings.slice()
    const missingKeys = []
    const stats = {
        requested: parsed.descriptors.length,
        baked: 0,
        geometries: 0,
        skipped: parsed.skippedCount || 0,
        failed: 0,
        vertices: 0,
        maxVertices
    }
    let truncated = false

    const findBuilder = (d) => {
        const candidates = [d.geometryKey, d.builder, d.templateId]
        for (const key of candidates) {
            if (key && typeof builders[key] === "function") {
                return { key, fn: builders[key] }
            }
        }
        return null
    }

    const pushMissing = (key) => {
        if (key && !missingKeys.includes(key)) missingKeys.push(key)
    }

    for (const d of parsed.descriptors) {
        if (truncated) break

        const found = findBuilder(d)
        if (!found) {
            stats.skipped++
            pushMissing(d.geometryKey || d.builder || d.templateId)
            warnings.push(
                `部件 ${d.uid}（${d.name}）缺少几何构建器：${
                    d.geometryKey || d.builder || d.templateId
                }`
            )
            continue
        }

        let result
        try {
            result = found.fn({
                descriptor: d,
                params: d.params,
                color: d.color,
                livery: parsed.livery,
                anchors: d.anchors,
                geometryKey: found.key
            })
        } catch (err) {
            stats.failed++
            warnings.push(
                `部件 ${d.uid}（${d.name}）几何构建抛错：${
                    err && err.message ? err.message : String(err)
                }`
            )
            continue
        }

        // 一个描述符可展开为多个子几何（复合件，如起落架金属 + 轮子）。
        const subs =
            result && Array.isArray(result.parts) && result.parts.length
                ? result.parts
                : [result]

        // baked 按“部件实例（描述符）”计；geometries 按展开后的子几何计。
        const effectiveColorMode =
            requestedColorMode === "auto"
                ? d.colorExplicit
                    ? "override"
                    : "preserve"
                : requestedColorMode
        let produced = 0
        for (const sub of subs) {
            if (truncated) break
            if (!sub || !Array.isArray(sub.vertices)) {
                warnings.push(
                    `部件 ${d.uid}（${d.name}）构建结果缺少 vertices，已跳过`
                )
                continue
            }

            const transformed = transformVertices(sub.vertices, d.transform)
            if (!transformed) {
                warnings.push(
                    `部件 ${d.uid}（${d.name}）顶点非法（长度非 3 倍数或含 NaN），已跳过`
                )
                continue
            }

            const vertexCount = transformed.length / 3
            if (stats.vertices + vertexCount > maxVertices) {
                truncated = true
                warnings.push(
                    `顶点总量超过上限 ${maxVertices}，已截断后续部件`
                )
                break
            }

            const bakedColors = bakeVertexColors(
                vertexCount,
                d.color,
                sub.colors,
                effectiveColorMode
            )
            // 仅当 builder 明确给了颜色数组但长度不符时告警；
            // 未提供 colors（如盒体几何）属于正常回退，不刷警告。
            if (
                effectiveColorMode === "preserve" &&
                Array.isArray(sub.colors) &&
                sub.colors.length !== vertexCount
            ) {
                warnings.push(
                    `部件 ${d.uid}（${d.name}）builder 颜色长度不匹配，已回退单色`
                )
            }

            parts.push({
                uid: d.uid,
                templateId: d.templateId,
                name: d.name,
                category: d.category,
                geometryKey: sub.geometryKey || found.key,
                vertices: transformed,
                colors: bakedColors.colors,
                opacity: d.opacity,
                smooth: sub.smooth === true,
                visible: d.visible,
                anchors: d.anchors,
                requiredGroup: d.requiredGroup,
                colorSlot: d.colorSlot,
                params: d.params
            })
            stats.vertices += vertexCount
            stats.geometries++
            produced++
        }

        if (produced > 0) {
            stats.baked++
        } else {
            stats.failed++
            if (subs.length === 0) {
                warnings.push(
                    `部件 ${d.uid}（${d.name}）构建器未返回任何几何`
                )
            }
        }
    }

    const complete =
        !truncated &&
        stats.failed === 0 &&
        missingKeys.length === 0 &&
        stats.baked === stats.requested

    return {
        ok: true,
        complete,
        parts,
        warnings,
        missingKeys,
        truncated,
        stats,
        livery: parsed.livery
    }
}
