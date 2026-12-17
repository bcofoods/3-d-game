/**
 * M63b 部件模板库（纯数据 / 纯逻辑，不依赖 DOM、renderer3d 或 PlaneGeometry）。
 *
 * 设计约定：
 * - 模板是静态注册表，描述「一种可放置的零件」，不含玩家实例的位置；
 * - source.geometryKey 对应 PlaneGeometry 构造出的 part.name，供后续烘焙层映射；
 * - params 已支持 number / boolean / select 三类定义与校验；决策 119 起
 *   engine.flame 的 length/radius 真正透传到 buildFlame。其余模板仍为空，
 *   翼展 / 后掠 / 厚度等参数化需同步改造对应 buildXxx 与烘焙层；
 * - contribution 仅为 D5「性能派生」预留元数据，当前不参与任何数值计算；
 * - requiredGroup 只做「试飞前警告」的组级检查（如起落架前/主至少有一个），
 *   更严格的「前主起落架都要、导弹挂点数量」等阻断规则留到 M63c。
 */

import { createUid, isPlainObject } from "./BlueprintTypes.js"

export const PART_CATEGORIES = [
    { id: "fuselage", label: "机身" },
    { id: "wing", label: "机翼" },
    { id: "tail", label: "尾翼" },
    { id: "engine", label: "动力" },
    { id: "gear", label: "起落架" },
    { id: "cockpit", label: "座舱" },
    { id: "store", label: "挂架" },
    { id: "other", label: "其他" }
]

/** 试飞前必须至少存在一个可见实例的部件组（§5.3） */
export const REQUIRED_GROUPS = [
    { id: "fuselage", label: "机身" },
    { id: "wing", label: "主翼" },
    { id: "engine", label: "发动机 / 喷口" },
    { id: "gear", label: "起落架" },
    { id: "cockpit", label: "座舱" }
]

const DEFAULT_TRANSFORM = () => ({
    position: [0, 0, 0],
    rotation: [0, 0, 0],
    scale: [1, 1, 1]
})

/**
 * 内置模板。id 必须匹配 BlueprintTypes 的 TEMPLATE_ID_RE（小写字母开头，可含点）。
 * geometryKey 与 src/game/PlaneGeometry.js 中 createPart 的 name 对齐：
 * fuselage / mainWings / horizontalTail / verticalTail / canopy / intakes /
 * stores / noseGearMetal / mainGearMetal / noseWheel / mainWheels /
 * cockpitFrame / cockpitScreens / flame。
 */
const PART_TEMPLATES = [
    {
        id: "fuselage.std",
        name: "标准机身",
        category: "fuselage",
        source: { kind: "builtin", builder: "buildFuselage", geometryKey: "fuselage" },
        defaultTransform: DEFAULT_TRANSFORM(),
        requiredGroup: "fuselage",
        colorSlot: "side",
        params: [],
        contribution: { mass: 120, drag: 0.4 }
    },
    {
        id: "wing.main",
        name: "主翼",
        category: "wing",
        // 左右主翼 + 翼尖小翼（成对）；决策 120 起支持翼展 span，决策 121 起支持
        // 后掠增量 sweep，决策 122 起支持厚度倍率 thickness，决策 123 起支持左右
        // 选择 side（select），决策 126 起支持小翼高度 winglet。
        source: { kind: "builtin", builder: "buildMainWings", geometryKey: "mainWings" },
        defaultTransform: DEFAULT_TRANSFORM(),
        requiredGroup: "wing",
        colorSlot: "wingRoot",
        // 决策 120：翼展倍率（翼根 / 弦长固定，翼尖外移、反角保持）。
        // 决策 121：后掠增量（度），0 为官方约 20.4° 前缘后掠；正=更后掠，负=前掠。
        params: [
            {
                key: "span",
                label: "翼展",
                type: "number",
                default: 1,
                min: 0.6,
                max: 1.6,
                step: 0.05,
                unit: "×"
            },
            {
                key: "sweep",
                label: "后掠增量",
                type: "number",
                default: 0,
                min: -25,
                max: 25,
                step: 1,
                unit: "°"
            },
            {
                key: "thickness",
                label: "厚度",
                type: "number",
                default: 1,
                min: 0.5,
                max: 2,
                step: 0.05,
                unit: "×"
            },
            {
                key: "side",
                label: "左右",
                type: "select",
                default: "both",
                options: [
                    { value: "both", label: "左右成对" },
                    { value: "right", label: "仅右翼" },
                    { value: "left", label: "仅左翼" }
                ]
            },
            {
                key: "winglet",
                label: "小翼高度",
                type: "number",
                default: 1,
                min: 0.5,
                max: 1.8,
                step: 0.05,
                unit: "×"
            }
        ],
        contribution: { mass: 60, lift: 1.0, drag: 0.35 }
    },
    {
        id: "tail.horizontal",
        name: "水平尾翼",
        category: "tail",
        source: { kind: "builtin", builder: "buildHorizontalTail", geometryKey: "horizontalTail" },
        defaultTransform: DEFAULT_TRANSFORM(),
        // 决策 127：平尾翼展 / 厚度 / 左右；后掠因后缘平直、尖弦随动暂不参数化。
        params: [
            {
                key: "span",
                label: "翼展",
                type: "number",
                default: 1,
                min: 0.6,
                max: 1.6,
                step: 0.05,
                unit: "×"
            },
            {
                key: "thickness",
                label: "厚度",
                type: "number",
                default: 1,
                min: 0.5,
                max: 2,
                step: 0.05,
                unit: "×"
            },
            {
                key: "side",
                label: "左右",
                type: "select",
                default: "both",
                options: [
                    { value: "both", label: "左右成对" },
                    { value: "right", label: "仅右翼" },
                    { value: "left", label: "仅左翼" }
                ]
            }
        ],
        contribution: { mass: 18, lift: 0.25, drag: 0.12 }
    },
    {
        id: "tail.vertical",
        name: "垂直尾翼",
        category: "tail",
        source: { kind: "builtin", builder: "buildVerticalTail", geometryKey: "verticalTail" },
        defaultTransform: DEFAULT_TRANSFORM(),
        // 决策 128：垂尾高度 / 厚度；中线单垂尾无左右，弦长 / 后掠暂不参数化。
        params: [
            {
                key: "height",
                label: "高度",
                type: "number",
                default: 1,
                min: 0.6,
                max: 1.6,
                step: 0.05,
                unit: "×"
            },
            {
                key: "thickness",
                label: "厚度",
                type: "number",
                default: 1,
                min: 0.5,
                max: 2,
                step: 0.05,
                unit: "×"
            },
            {
                key: "chord",
                label: "弦长",
                type: "number",
                default: 1,
                min: 0.7,
                max: 1.3,
                step: 0.05,
                unit: "×"
            }
        ],
        contribution: { mass: 16, drag: 0.1 }
    },
    {
        id: "cockpit.canopy",
        name: "座舱盖",
        category: "cockpit",
        source: { kind: "builtin", builder: "buildCanopy", geometryKey: "canopy" },
        defaultTransform: DEFAULT_TRANSFORM(),
        requiredGroup: "cockpit",
        params: [],
        render: { opacity: 0.72 },
        contribution: { mass: 8, drag: 0.08 }
    },
    {
        id: "engine.intake",
        name: "进气道",
        category: "engine",
        // 左右进气道盒体，已抽为 buildIntakes（固定深色）
        source: { kind: "builtin", geometryKey: "intakes" },
        defaultTransform: DEFAULT_TRANSFORM(),
        // 决策 130：长度（z）与截面（x/y）倍率；左右成对，side 选择暂未做。
        // D5-B（决策 134）：thrust 为进气效率占位权重（相对尾焰 flame.thrust=1），
        // 仅用于蓝图试飞 perf 派生草案，当前不参与实际飞行；数值待真机平衡。
        params: [
            {
                key: "length",
                label: "长度",
                type: "number",
                default: 1,
                min: 0.6,
                max: 1.6,
                step: 0.05,
                unit: "×"
            },
            {
                key: "size",
                label: "截面",
                type: "number",
                default: 1,
                min: 0.6,
                max: 1.6,
                step: 0.05,
                unit: "×"
            },
            {
                key: "side",
                label: "左右",
                type: "select",
                default: "both",
                options: [
                    { value: "both", label: "左右成对" },
                    { value: "right", label: "仅右翼" },
                    { value: "left", label: "仅左翼" }
                ]
            }
        ],
        contribution: { mass: 14, drag: 0.1, thrust: 0.5 }
    },
    {
        id: "engine.flame",
        name: "尾焰 / 喷口",
        category: "engine",
        source: { kind: "builtin", builder: "buildFlame", geometryKey: "flame" },
        defaultTransform: DEFAULT_TRANSFORM(),
        requiredGroup: "engine",
        // 决策 119：首个真正生效的部件参数。length/radius 为相对官方默认
        // 锥体的倍率，烘焙时透传给 buildFlame；飞行中尾焰动画仍以该锥体为
        // 基础做油门缩放（见 PlaneGeometry.update 的 flame 分支）。
        params: [
            {
                key: "length",
                label: "火焰长度",
                type: "number",
                default: 1,
                min: 0.4,
                max: 2.5,
                step: 0.05,
                unit: "×"
            },
            {
                key: "radius",
                label: "火焰粗细",
                type: "number",
                default: 1,
                min: 0.4,
                max: 2,
                step: 0.05,
                unit: "×"
            }
        ],
        render: { opacity: 0.5 },
        // 占位锚点，烘焙 / 飞行接入时以实际喷口坐标校准
        anchors: { flame: [0, 0, -1.4] },
        contribution: { thrust: 1.0 }
    },
    {
        id: "gear.nose",
        name: "前起落架",
        category: "gear",
        // 复合件：前支柱 + 前轮，由 templateId builder 展开为两个烘焙子几何
        source: { kind: "builtin", geometryKeys: ["noseGearMetal", "noseWheel"] },
        defaultTransform: DEFAULT_TRANSFORM(),
        requiredGroup: "gear",
        params: [],
        contribution: { mass: 10 }
    },
    {
        id: "gear.main",
        name: "主起落架",
        category: "gear",
        // 复合件：左右主支柱 + 四个主轮
        source: { kind: "builtin", geometryKeys: ["mainGearMetal", "mainWheels"] },
        defaultTransform: DEFAULT_TRANSFORM(),
        requiredGroup: "gear",
        params: [],
        contribution: { mass: 24 }
    },
    {
        id: "store.hardpoint",
        name: "翼下挂点 / 导弹",
        category: "store",
        source: { kind: "builtin", geometryKey: "stores" },
        defaultTransform: DEFAULT_TRANSFORM(),
        // 决策 132：左右挂点选择；单侧时解析层同步过滤 hardpoints 锚点。
        params: [
            {
                key: "side",
                label: "左右",
                type: "select",
                default: "both",
                options: [
                    { value: "both", label: "左右成对" },
                    { value: "right", label: "仅右翼" },
                    { value: "left", label: "仅左翼" }
                ]
            }
        ],
        // 没有挂点时导弹数量应为 0 或仅机炮（§5.3）
        anchors: {
            hardpoints: [
                [2.15, -0.55, 0.12],
                [-2.15, -0.55, 0.12]
            ]
        },
        contribution: { firepower: 1, missile: 1 }
    },
    {
        id: "cockpit.frame",
        name: "座舱框架",
        category: "cockpit",
        source: { kind: "builtin", geometryKey: "cockpitFrame" },
        defaultTransform: DEFAULT_TRANSFORM(),
        params: [],
        // 仅座舱视角显示，外部视角透明
        render: { opacity: 0 }
    },
    {
        id: "cockpit.screens",
        name: "仪表屏幕",
        category: "cockpit",
        source: { kind: "builtin", geometryKey: "cockpitScreens" },
        defaultTransform: DEFAULT_TRANSFORM(),
        params: [],
        render: { opacity: 0 }
    }
]

function deepFreeze(obj) {
    if (obj && typeof obj === "object" && !Object.isFrozen(obj)) {
        Object.freeze(obj)
        for (const key of Object.keys(obj)) deepFreeze(obj[key])
    }
    return obj
}

deepFreeze(PART_TEMPLATES)

const TEMPLATE_MAP = new Map(PART_TEMPLATES.map((t) => [t.id, t]))
const CATEGORY_IDS = new Set(PART_CATEGORIES.map((c) => c.id))

function cloneTemplate(t) {
    return JSON.parse(JSON.stringify(t))
}

/** 全部模板（深拷贝，调用方修改不影响注册表） */
export function listPartTemplates() {
    return PART_TEMPLATES.map(cloneTemplate)
}

/** 按 id 取模板（深拷贝）；未知 id 返回 undefined */
export function getPartTemplate(id) {
    const t = TEMPLATE_MAP.get(id)
    return t ? cloneTemplate(t) : undefined
}

/** 供 BlueprintTypes.validateBlueprint 的 knownTemplateIds 使用 */
export function listTemplateIds() {
    return PART_TEMPLATES.map((t) => t.id)
}

export function listCategories() {
    return PART_CATEGORIES.map((c) => ({ ...c }))
}

export function listRequiredGroups() {
    return REQUIRED_GROUPS.map((g) => ({ ...g }))
}

/**
 * 按模板参数定义清洗一次参数值。
 * 当前所有模板 params 为空：传入任何键都会作为未知参数报错（设计 §3.6-7）。
 *
 * @param {object} template 模板（getPartTemplate 的返回或注册表对象）
 * @param {any} input 待清洗参数
 * @returns {{ok:boolean, value:object, errors:string[], warnings:string[]}}
 */
export function validatePartParams(template, input) {
    const errors = []
    const warnings = []
    const defs =
        template && Array.isArray(template.params) ? template.params : []
    const defMap = new Map(defs.map((d) => [d.key, d]))
    const src = isPlainObject(input) ? input : {}
    const value = {}

    for (const key of Object.keys(src)) {
        const def = defMap.get(key)
        if (!def) {
            errors.push(`参数 ${key} 不在模板 ${template?.id || "?"} 的定义内`)
            continue
        }

        let v = src[key]
        if (def.type === "number") {
            if (typeof v !== "number" || !Number.isFinite(v)) {
                errors.push(`参数 ${key} 必须是数字`)
                continue
            }
            if (typeof def.min === "number") v = Math.max(def.min, v)
            if (typeof def.max === "number") v = Math.min(def.max, v)
            value[key] = v
        } else if (def.type === "boolean") {
            value[key] = v === true || v === 1 || v === "true"
        } else if (def.type === "select") {
            const allowed = (def.options || []).map((o) => o.value)
            if (!allowed.includes(v)) {
                errors.push(`参数 ${key} 取值非法`)
                continue
            }
            value[key] = v
        } else {
            errors.push(`参数 ${key} 的类型 ${def.type} 暂不支持`)
        }
    }

    return { ok: errors.length === 0, value, errors, warnings }
}

/**
 * 基于模板创建一个部件实例（不写入蓝图，由 EditorOps / Controller 插入）。
 *
 * @param {string} templateId
 * @param {{uidFactory?:()=>string, params?:object}} [options]
 * @returns {{ok:boolean, part?:object, error?:string, errors?:string[], warnings:string[]}}
 */
export function createPartInstance(templateId, options = {}) {
    const t = TEMPLATE_MAP.get(templateId)
    if (!t) {
        return {
            ok: false,
            part: null,
            error: `未知部件模板：${templateId}`,
            errors: [`未知部件模板：${templateId}`],
            warnings: []
        }
    }

    const uidFactory =
        typeof options.uidFactory === "function" ? options.uidFactory : createUid

    // 深拷贝默认变换，避免实例共享注册表中的数组引用
    const transform = JSON.parse(JSON.stringify(t.defaultTransform))

    let params = {}
    if (options.params !== undefined) {
        const r = validatePartParams(t, options.params)
        if (!r.ok) {
            return {
                ok: false,
                part: null,
                error: r.errors[0] || "参数非法",
                errors: r.errors,
                warnings: r.warnings
            }
        }
        params = r.value
    } else {
        for (const def of t.params) {
            params[def.key] = def.default
        }
    }

    return {
        ok: true,
        part: {
            uid: uidFactory("part"),
            templateId,
            transform,
            params,
            visible: true
        },
        warnings: []
    }
}

/**
 * 检查蓝图缺少哪些必需部件组（仅统计 visible !== false 的实例）。
 * 隐藏的必需件视为「不参与烘焙」，因此仍算缺失。
 *
 * @param {object} blueprint 已校验或原始蓝图均可（做防御性读取）
 * @returns {{id:string,label:string}[]} 缺失的组，按 REQUIRED_GROUPS 顺序
 */
export function findMissingRequired(blueprint) {
    const parts =
        blueprint && Array.isArray(blueprint.parts) ? blueprint.parts : []
    const present = new Set()

    for (const p of parts) {
        if (!p || p.visible === false) continue
        const t = TEMPLATE_MAP.get(p.templateId)
        if (t && t.requiredGroup) present.add(t.requiredGroup)
    }

    return REQUIRED_GROUPS.filter((g) => !present.has(g.id)).map((g) => ({
        ...g
    }))
}

/** 供 UI 校验分类合法性（一般不需要） */
export function isKnownCategory(category) {
    return CATEGORY_IDS.has(category)
}
