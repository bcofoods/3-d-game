/**
 * D5-B 蓝图试飞性能派生（决策 134 草案，决策 136 经默认关闭的实验开关接入）。
 *
 * 与 D5-A（BlueprintStats，只给编辑器 0–100 展示条）不同，本模块尝试把部件与几何参数
 * 映射到 FlightModel 实际消费的 9 个运动学系数（perf）。
 *
 * 重要前提：
 * - FlightModel 是「速度逼近 + 角速度」的简化运动学模型，没有力 / 质量 / 升力方程，
 *   因此这里不做真实气动仿真，只做**相对标准构型的乘性修正**；
 * - 基准 = 与当前蓝图**相同的部件集合与数量**、但所有参数取 default。因此参数全默认时
 *   mass/drag/lift/thrust 因子均为 1，派生 perf 与参考机型 base.perf 逐字段一致，
 *   无论玩家装了哪些件、装了几个（数量在分子分母同时出现而抵消）；
 * - 本层只表达「几何参数偏离默认」的相对修正；部件数量 / 缺件的绝对性能影响
 *   （多一台发动机、缺主翼等）需要官方机部件质量标定，留待后续；试飞前的
 *   requiredGroup 警告仍负责拦截缺必需件的蓝图；
 * - 所有弹性系数（PARAM_ELASTICITY）与 perf 映射区间都是**待真机平衡的占位值**，
 *   不代表最终手感。默认关闭（见 isBlueprintPerfEnabled），仅在 URL `?bpPerf=1`
 *   或本地存储开启时由 FlightEngine.startBlueprintTestFlight 应用；普通试飞不受影响。
 *
 * 纯函数、不依赖 DOM / renderer，可直接被 node 单测引用。
 */

import { getPartTemplate } from "./PartLibrary.js"
import { normalizePartParams } from "./BlueprintStats.js"
import { DEFAULT_PERF } from "../FlightModel.js"

export const PERF_FIELDS = [
    "cruise",
    "maxSpeed",
    "accel",
    "pitchRate",
    "rollRate",
    "yawRate",
    "rotateSpeed",
    "brake",
    "groundAccel"
]

const PHYS_DIMS = ["mass", "drag", "lift", "thrust"]

/**
 * 连续参数对该部件四个物理量的弹性 e：参数相对 default 变化 Δ 时，
 * 该物理量乘 (1 + e·Δ)；同一参数对多维度、多个参数对同一维度均连乘。
 * 倍率参数 default=1；sweep 为角度（default=0），e 表示「每度」的变化率。
 * 未列出的参数（如尾焰 length/radius 视觉参数、各类 side）不影响飞行物理量。
 */
const PARAM_ELASTICITY = {
    "wing.main": {
        span: { mass: 0.8, drag: 0.8, lift: 1.0 },
        thickness: { mass: 0.6, drag: 1.0, lift: 0.5 },
        sweep: { drag: -0.004, lift: -0.003 },
        winglet: { drag: -0.06, lift: 0.03 }
    },
    "tail.horizontal": {
        span: { mass: 0.8, drag: 0.8, lift: 1.0 },
        thickness: { mass: 0.6, drag: 1.0 }
    },
    "tail.vertical": {
        height: { mass: 0.8, drag: 0.8 },
        chord: { mass: 0.8, drag: 0.8 },
        thickness: { mass: 0.6, drag: 1.0 }
    },
    "engine.intake": {
        // size 增大进气量 → 推力；length 增大进气道阻力与结构重量。
        size: { mass: 0.8, drag: 0.8, thrust: 1.0 },
        length: { mass: 0.5, drag: 1.0 }
    }
}

/** 乘性因子的安全区间，防止极端拼装 / 缺件把 perf 压到 0 或放大到失控。 */
const FACTOR_LIMITS = {
    speed: [0.7, 1.3],
    accel: [0.7, 1.4],
    agility: [0.7, 1.3],
    rotate: [0.9, 1.25]
}

function clamp(v, min, max) {
    if (!Number.isFinite(v)) return 1
    return Math.max(min, Math.min(max, v))
}

function defaultParamsOf(template) {
    const params = {}
    for (const def of template.params || []) params[def.key] = def.default
    return params
}

/** 单个部件在给定参数下的质量 / 阻力 / 升力 / 推力（contribution 基准 × 参数弹性）。 */
function physicsOf(template, params) {
    const contribution = template.contribution || {}
    const physics = {
        mass: contribution.mass || 0,
        drag: contribution.drag || 0,
        lift: contribution.lift || 0,
        thrust: contribution.thrust || 0
    }

    const elasticity = PARAM_ELASTICITY[template.id]
    if (!elasticity) return physics

    for (const key of Object.keys(elasticity)) {
        const def = (template.params || []).find((p) => p.key === key)
        if (!def || def.type !== "number") continue
        const defaultValue =
            typeof def.default === "number" ? def.default : 0
        const change = params[key] - defaultValue
        const effects = elasticity[key]
        for (const dim of PHYS_DIMS) {
            // 基准为 0 的维度（如机翼无 thrust）不做乘法，避免无意义的 0 缩放。
            if (typeof effects[dim] === "number" && physics[dim] !== 0) {
                physics[dim] *= 1 + effects[dim] * change
            }
        }
    }
    return physics
}

function addPhysics(target, source) {
    for (const dim of PHYS_DIMS) target[dim] += source[dim]
}

/**
 * 由蓝图派生试飞 perf（草案）。
 *
 * @param {{parts?:Array}} blueprint 蓝图（只读）
 * @param {{perf?:object}} [baseAircraft] 参考机型（通常为 getAircraft(baseAircraftId)）
 * @param {{includeHidden?:boolean}} [options]
 * @returns {{
 *   perf: Record<string,number>,
 *   factors: {mass:number,drag:number,lift:number,thrust:number,speed:number,accel:number,agility:number,rotate:number},
 *   physics: Record<string,number>,
 *   baseline: Record<string,number>
 * }}
 */
export function deriveBlueprintPerf(blueprint, baseAircraft, options = {}) {
    const includeHidden = options.includeHidden === true
    // 逐字段清洗：参考机型 perf 缺字段 / 非法值时回退默认，避免 NaN 传播到飞行模型。
    const basePerf = {}
    const rawPerf = (baseAircraft && baseAircraft.perf) || {}
    for (const field of PERF_FIELDS) {
        const value = rawPerf[field]
        basePerf[field] = Number.isFinite(value)
            ? value
            : DEFAULT_PERF[field]
    }

    // current：实际参数；baseline：相同部件与数量、参数全 default。
    const current = { mass: 0, drag: 0, lift: 0, thrust: 0 }
    const baseline = { mass: 0, drag: 0, lift: 0, thrust: 0 }

    const parts =
        blueprint && Array.isArray(blueprint.parts) ? blueprint.parts : []
    for (const part of parts) {
        if (!part || typeof part !== "object") continue
        if (!includeHidden && part.visible === false) continue
        const template = getPartTemplate(part.templateId)
        if (!template) continue
        const params = normalizePartParams(template, part.params)
        addPhysics(current, physicsOf(template, params))
        addPhysics(baseline, physicsOf(template, defaultParamsOf(template)))
    }

    const rawFactor = {}
    for (const dim of PHYS_DIMS) {
        rawFactor[dim] = baseline[dim] > 0 ? current[dim] / baseline[dim] : 1
    }

    // 推重比 / 升阻比等派生乘性因子。
    const speedFactor = clamp(
        rawFactor.thrust / rawFactor.drag,
        FACTOR_LIMITS.speed[0],
        FACTOR_LIMITS.speed[1]
    )
    const accelFactor = clamp(
        rawFactor.thrust / rawFactor.mass,
        FACTOR_LIMITS.accel[0],
        FACTOR_LIMITS.accel[1]
    )
    const agilityFactor = clamp(
        rawFactor.lift / rawFactor.mass,
        FACTOR_LIMITS.agility[0],
        FACTOR_LIMITS.agility[1]
    )
    const rotateFactor = clamp(
        rawFactor.mass / rawFactor.lift,
        FACTOR_LIMITS.rotate[0],
        FACTOR_LIMITS.rotate[1]
    )

    // 地面滑跑 / 刹车不随空中气动因子变化，保持参考机型原值。
    const perf = {
        cruise: basePerf.cruise * speedFactor,
        maxSpeed: basePerf.maxSpeed * speedFactor,
        accel: basePerf.accel * accelFactor,
        pitchRate: basePerf.pitchRate * agilityFactor,
        rollRate: basePerf.rollRate * agilityFactor,
        yawRate: basePerf.yawRate * agilityFactor,
        rotateSpeed: basePerf.rotateSpeed * rotateFactor,
        brake: basePerf.brake,
        groundAccel: basePerf.groundAccel
    }

    return {
        perf,
        factors: {
            ...rawFactor,
            speed: speedFactor,
            accel: accelFactor,
            agility: agilityFactor,
            rotate: rotateFactor
        },
        physics: current,
        baseline
    }
}

/** 实验开关的本地存储键（值为 "1" 时持久开启）。 */
export const BP_PERF_STORAGE_KEY = "sky-route-bp-perf-v1"

/**
 * D5-B 实验开关：**默认关闭**。
 * URL `?bpPerf=1|on|true|yes` 开启、`0|off|false|no` 关闭（URL 优先于本地存储）；
 * 无 URL 参数时读 localStorage[BP_PERF_STORAGE_KEY] === "1"。
 * search / storage 由调用方注入，便于 node 单测；任何异常都按关闭处理。
 */
export function isBlueprintPerfEnabled({ search = "", storage = null } = {}) {
    try {
        const params = new URLSearchParams(search)
        const q = params.get("bpPerf")
        if (q !== null) {
            const v = String(q).toLowerCase()
            if (v === "1" || v === "on" || v === "true" || v === "yes") return true
            if (v === "0" || v === "off" || v === "false" || v === "no") return false
        }
    } catch {
        /* 非法 search 时继续看本地存储 */
    }
    try {
        if (storage && typeof storage.getItem === "function") {
            return storage.getItem(BP_PERF_STORAGE_KEY) === "1"
        }
    } catch {
        /* 隐私模式 / 存储被禁用时按关闭处理 */
    }
    return false
}

/**
 * 由编辑器开关生成新的 URL query：开启时写入 bpPerf=1，关闭时移除该参数；
 * 保留其它 query（如缓存版本 v）。返回以 "?" 开头的字符串，无参数时返回 ""。
 */
export function buildPerfSearch(search, enabled) {
    const params = new URLSearchParams(search || "")
    if (enabled) params.set("bpPerf", "1")
    else params.delete("bpPerf")
    const qs = params.toString()
    return qs ? `?${qs}` : ""
}

/**
 * 蓝图试飞实际应用的 perf。
 * - enabled=false：原样返回参考机型 perf（保持历史行为，不拷贝、不派生），factors=null；
 * - enabled=true：返回由蓝图参数派生的 perf（默认构型与参考值一致）及因子。
 */
export function resolveBlueprintTestPerf(blueprint, aircraft, enabled) {
    if (!enabled) {
        return {
            perf:
                aircraft && aircraft.perf
                    ? aircraft.perf
                    : { ...DEFAULT_PERF },
            factors: null
        }
    }
    const derived = deriveBlueprintPerf(blueprint, aircraft)
    return { perf: derived.perf, factors: derived.factors }
}

/**
 * 退出蓝图试飞、恢复官方整机时应用的 perf。
 * 有官方 perf 时原样返回（保持引用，字段补全由 FlightModel.setPerf 负责）；
 * 缺失时回退 DEFAULT_PERF 副本，避免把 undefined 传给 setPerf。
 */
export function restoreOfficialPerf(aircraft) {
    if (aircraft && aircraft.perf) return aircraft.perf
    return { ...DEFAULT_PERF }
}
