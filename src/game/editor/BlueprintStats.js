/**
 * D5-A 蓝图性能属性条派生（决策 133，M19 编辑器子项）。
 *
 * 设计约定（性能派生 D5）：
 * - 本模块**只产出编辑器展示用的 0–100 四项属性条**（speed/agility/firepower/armor），
 *   不接入 FlightModel / CombatManager，不改变蓝图试飞手感与战斗数值；
 * - 采用「参考机型锚定 + 相对增量」：参数取模板 default、每个模板仅 1 件（标准构型）
 *   时增量为 0，结果等于 baseAircraft.stats。这样四架官方机型各自的手工数值都能锚定，
 *   无需把任意单位的 mass/drag 标定到 0–100；
 * - 几何参数（翼展 / 后掠 / 厚度 / 小翼 / 平尾 / 垂尾 / 进气道）按保守线性权重产生
 *   温和反馈；select（挂架左右）按离散值修正；同一模板第 2 件起按「额外冗余件」修正；
 * - armor 当前没有任何部件贡献数据（PartLibrary 未填 contribution.armor），因此直接
 *   继承参考机型；待补装甲权重并完成基准标定后再启用累加；
 * - 系数集中在本文件常量表，均为**待平衡的展示草案**；若后续 D5-B 决定让蓝图试飞
 *   真正派生 perf，应另建物理量 / 乘性系数层，不要直接复用这些展示权重。
 *
 * 纯函数、不依赖 DOM / renderer，可直接被 node 单测引用。
 */

import { getPartTemplate } from "./PartLibrary.js"

export const STAT_KEYS = ["speed", "agility", "firepower", "armor"]

/** 展示条上下限：避免极端拼装把属性压到 0 或顶到 100 造成视觉卡死。 */
export const STAT_MIN = 5
export const STAT_MAX = 99

/** 未提供参考机型 / stats 损坏时的中性回退。 */
const FALLBACK_STATS = { speed: 50, agility: 50, firepower: 50, armor: 50 }

/**
 * 连续参数的线性权重：每偏离 default 1 个单位，对对应属性条的加减分。
 * 倍率参数 default=1（变化量 = value-1）；sweep 为角度、default=0（变化量=value）。
 * 刻意保守：倍率参数调到常见的 ±20% 时约变化 1 点上下，拉到 min/max 也在个位数，
 * 且最终四舍五入到整数条，因此权重需保证常规调节在整数上可见。
 */
const PARAM_EFFECTS = {
    "wing.main": {
        span: { speed: -3.0, agility: 6.0 },
        thickness: { speed: -3.5, agility: 2.0 },
        sweep: { speed: 0.15, agility: -0.15 },
        winglet: { speed: 1.5, agility: 1.0 }
    },
    "tail.horizontal": {
        span: { speed: -1.5, agility: 3.0 },
        thickness: { speed: -1.5 }
    },
    "tail.vertical": {
        height: { speed: -1.0, agility: 1.5 },
        chord: { speed: -1.5, agility: 1.0 },
        thickness: { speed: -1.0 }
    },
    "engine.intake": {
        size: { speed: 4.0 },
        length: { speed: -2.0 }
    }
}

/**
 * select 参数的离散修正（相对该参数 default）。
 * 结构：[templateId][paramKey][optionValue] = { speed?, agility?, firepower?, armor? }
 * 挂架单侧意味着少一半挂点 / 导弹位，火力条小幅下降；both 为基准 0。
 * 机翼 / 尾翼 / 进气道的左右选择仅影响几何对称，不在这里改数值。
 */
const SELECT_EFFECTS = {
    "store.hardpoint": {
        side: {
            both: {},
            left: { firepower: -4 },
            right: { firepower: -4 }
        }
    }
}

/**
 * 同一 templateId 第 2 件及以后（额外冗余实例）每件的固定加减。
 * 标准构型每件 1 个（wing.main 一个实例已含左右两翼），故第 1 件不产生数量修正。
 * 结构件多装主要体现为增重增阻（速度 / 机动小负）；额外喷口给推力；额外挂架给火力。
 */
const EXTRA_COUNT_EFFECTS = {
    "fuselage.std": { speed: -3, agility: -2 },
    "wing.main": { speed: -2, agility: -1 },
    "tail.horizontal": { speed: -1 },
    "tail.vertical": { speed: -1 },
    "engine.intake": { speed: -1 },
    "engine.flame": { speed: 2 },
    "gear.nose": { speed: -1 },
    "gear.main": { speed: -1 },
    "store.hardpoint": { firepower: 6 }
}

function clampStat(value) {
    if (!Number.isFinite(value)) return FALLBACK_STATS.speed
    return Math.max(STAT_MIN, Math.min(STAT_MAX, value))
}

function normalizeNumber(def, raw) {
    let n = typeof raw === "number" ? raw : Number(raw)
    if (!Number.isFinite(n)) n = def.default
    if (typeof def.min === "number") n = Math.max(def.min, n)
    if (typeof def.max === "number") n = Math.min(def.max, n)
    return n
}

function normalizeSelect(def, raw) {
    const allowed = (def.options || []).map((o) => o.value)
    return allowed.includes(raw) ? raw : def.default
}

/** 按模板参数定义把实例 params 归一化：缺省补 default、越界 clamp、非法 select 回退。 */
export function normalizePartParams(template, rawParams) {
    const out = {}
    const source = rawParams && typeof rawParams === "object" ? rawParams : {}
    for (const def of template.params || []) {
        const hasOwn = Object.prototype.hasOwnProperty.call(source, def.key)
        const raw = hasOwn ? source[def.key] : def.default
        if (def.type === "number") {
            out[def.key] = normalizeNumber(def, raw)
        } else if (def.type === "select") {
            out[def.key] = normalizeSelect(def, raw)
        } else if (def.type === "boolean") {
            out[def.key] = typeof raw === "boolean" ? raw : Boolean(def.default)
        } else {
            out[def.key] = def.default
        }
    }
    return out
}

function addDelta(delta, effect) {
    if (!effect) return
    for (const key of STAT_KEYS) {
        if (typeof effect[key] === "number") delta[key] += effect[key]
    }
}

/**
 * 由蓝图部件派生展示属性条。
 *
 * @param {{parts?:Array, statsOverride?:object}} blueprint 蓝图（只读，不修改）
 * @param {{stats?:object}} [baseAircraft] 参考机型（通常为 getAircraft(baseAircraftId)）
 * @param {{includeHidden?:boolean}} [options]
 *        默认不计 visible=false 的部件（与烘焙默认一致）；传 true 则计入。
 * @returns {{speed:number,agility:number,firepower:number,armor:number}}
 *          四项均为 [STAT_MIN, STAT_MAX] 内的整数。
 */
export function deriveBlueprintStats(blueprint, baseAircraft, options = {}) {
    const includeHidden = options.includeHidden === true
    const baseStats =
        baseAircraft && typeof baseAircraft.stats === "object" && baseAircraft.stats
            ? baseAircraft.stats
            : FALLBACK_STATS

    const delta = { speed: 0, agility: 0, firepower: 0, armor: 0 }
    const counts = Object.create(null)

    const parts =
        blueprint && Array.isArray(blueprint.parts) ? blueprint.parts : []

    for (const part of parts) {
        if (!part || typeof part !== "object") continue
        if (!includeHidden && part.visible === false) continue

        const template = getPartTemplate(part.templateId)
        if (!template) continue

        const params = normalizePartParams(template, part.params)

        // 连续参数：(归一化值 - default) × 权重。
        const paramEffects = PARAM_EFFECTS[template.id]
        if (paramEffects) {
            for (const key of Object.keys(paramEffects)) {
                const def = (template.params || []).find((p) => p.key === key)
                if (!def || def.type !== "number") continue
                const defaultValue =
                    typeof def.default === "number" ? def.default : 0
                const change = params[key] - defaultValue
                const weights = paramEffects[key]
                for (const statKey of STAT_KEYS) {
                    if (typeof weights[statKey] === "number") {
                        delta[statKey] += change * weights[statKey]
                    }
                }
            }
        }

        // select 离散修正。
        const selectEffects = SELECT_EFFECTS[template.id]
        if (selectEffects) {
            for (const key of Object.keys(selectEffects)) {
                const valueTable = selectEffects[key]
                const effect = valueTable[params[key]]
                addDelta(delta, effect)
            }
        }

        // 额外冗余实例（第 2 件起）。
        const count = (counts[template.id] || 0) + 1
        counts[template.id] = count
        if (count >= 2) {
            addDelta(delta, EXTRA_COUNT_EFFECTS[template.id])
        }
    }

    const result = {}
    for (const key of STAT_KEYS) {
        const baseValue = Number.isFinite(baseStats[key])
            ? baseStats[key]
            : FALLBACK_STATS[key]
        result[key] = Math.round(clampStat(baseValue + delta[key]))
    }
    return result
}
