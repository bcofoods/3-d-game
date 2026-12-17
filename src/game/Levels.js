// M18 闯关模式：关卡定义 + 解锁/星级/最佳成绩持久化
// M34 关卡目标：
//   rings  穿环（默认，限时内穿越指定数量光环）
//   clear  歼敌（肃清全部敌机波次，不要求穿环）
//   mixed  混合（穿满光环且肃清全部波次）
// 敌机波次为干扰/主要目标，可限制最大波数。
const PROGRESS_KEY = "sky-route-levels-v1"

// 目标类型元数据：short 用于任务条/卡片，verb 用于横幅与结算
export const OBJECTIVES = {
    rings: { label: "穿环", short: "光环", verb: "穿越全部光环" },
    clear: { label: "歼敌", short: "敌机", verb: "肃清全部敌机波次" },
    mixed: { label: "混合", short: "环·敌", verb: "穿环并肃清敌机" }
}

export function objectiveOf(level) {
    return (level && level.objective) || "rings"
}

export function objectiveMeta(level) {
    return OBJECTIVES[objectiveOf(level)] || OBJECTIVES.rings
}

/** 关卡卡片上的目标摘要，如「光环 4」「肃清 4 波」「光环 5 · 5 波」 */
export function objectiveSummary(level) {
    const obj = objectiveOf(level)
    const waves = level.maxWave === Infinity ? "∞" : level.maxWave
    if (obj === "clear") return `肃清 ${waves} 波`
    if (obj === "mixed") return `光环 ${level.rings} · ${waves} 波`
    return `光环 ${level.rings}`
}

// 自由飞行（旧版无尽体验），不参与解锁/星级
export const FREE_LEVEL = {
    id: "free",
    name: "自由飞行",
    en: "FREE FLIGHT",
    desc: "无时限、5 个光环、敌机持续增援，适合熟悉操作与涂装。",
    objective: "rings",
    rings: 5,
    timeLimit: 0,
    maxWave: Infinity,
    waveSizeBase: 4,
    enemy: { hp: 1, speed: 1, fire: 1 },
    par: 0,
    star3Hp: 0,
    accent: "#22d3ee",
    free: true
}

export const LEVELS = [
    {
        id: "l1",
        name: "初航训练",
        en: "FIRST FLIGHT",
        desc: "穿越 3 个光环，少量敌机骚扰。熟悉起飞、转向与机炮。",
        objective: "rings",
        rings: 3,
        timeLimit: 120,
        maxWave: 2,
        waveSizeBase: 3,
        enemy: { hp: 0.8, speed: 0.9, fire: 0.85 },
        par: 70,
        star3Hp: 0.6,
        accent: "#34d399"
    },
    {
        id: "l2",
        name: "环岛巡航",
        en: "ISLAND PATROL",
        desc: "4 个光环串联海岛航线，敌机编队开始出现。",
        objective: "rings",
        rings: 4,
        timeLimit: 150,
        maxWave: 3,
        waveSizeBase: 4,
        enemy: { hp: 1, speed: 1, fire: 1 },
        par: 95,
        star3Hp: 0.55,
        accent: "#38bdf8"
    },
    {
        id: "l3",
        name: "高速突防",
        en: "LOW ALTITUDE DASH",
        desc: "5 个光环、限时收紧，敌机速度与开火频率提升。",
        objective: "rings",
        rings: 5,
        timeLimit: 140,
        maxWave: 3,
        waveSizeBase: 4,
        enemy: { hp: 1, speed: 1.12, fire: 1.1 },
        par: 90,
        star3Hp: 0.5,
        accent: "#a78bfa"
    },
    {
        id: "l4",
        name: "拦截作战",
        en: "INTERCEPTION",
        desc: "歼敌型任务：肃清 4 波重装敌机，导弹与机炮配合使用。无需穿环，专注空战。",
        objective: "clear",
        rings: 4,
        timeLimit: 180,
        maxWave: 4,
        waveSizeBase: 5,
        enemy: { hp: 1.35, speed: 1.05, fire: 1.15 },
        par: 110,
        star3Hp: 0.5,
        accent: "#fbbf24"
    },
    {
        id: "l5",
        name: "风暴边缘",
        en: "EDGE OF STORM",
        desc: "混合任务：穿越 5 个光环并肃清 5 波敌机，节奏紧凑，注意护盾与补给。",
        objective: "mixed",
        rings: 5,
        timeLimit: 210,
        maxWave: 5,
        waveSizeBase: 5,
        enemy: { hp: 1.25, speed: 1.15, fire: 1.2 },
        par: 135,
        star3Hp: 0.45,
        accent: "#fb923c"
    },
    {
        id: "l6",
        name: "王牌空战",
        en: "ACE OF ACES",
        desc: "最终试炼：5 个光环、6 波精锐敌机与严格时限。",
        objective: "rings",
        rings: 5,
        timeLimit: 190,
        maxWave: 6,
        waveSizeBase: 6,
        enemy: { hp: 1.5, speed: 1.22, fire: 1.3 },
        par: 130,
        star3Hp: 0.4,
        accent: "#f87171"
    },
    {
        id: "l7",
        name: "城市峡谷",
        en: "URBAN CANYON",
        desc: "低空突入摩天楼群，沿街道穿越 6 个光环。撞楼即坠毁，注意高度、转向与敌机。",
        objective: "rings",
        rings: 6,
        timeLimit: 120,
        maxWave: 2,
        waveSizeBase: 3,
        enemy: { hp: 0.85, speed: 0.95, fire: 0.85 },
        par: 85,
        star3Hp: 0.55,
        accent: "#f472b6",
        course: "city",
        startAir: true,
        startPos: [-13, 8.2, -120],
        startYaw: 0
    }
]

export function getAllLevels() {
    return [FREE_LEVEL, ...LEVELS]
}

export function getLevel(id) {
    if (id === FREE_LEVEL.id) return FREE_LEVEL
    return LEVELS.find((l) => l.id === id) || FREE_LEVEL
}

/** 依据通关表现计算星级：1 星通关；2 星达到 par；3 星再满足剩余血量 */
export function calcStars(level, { time, hpRatio }) {
    let stars = 1
    if (level.par > 0 && time <= level.par) stars = 2
    if (
        stars === 2 &&
        level.star3Hp > 0 &&
        hpRatio >= level.star3Hp
    ) {
        stars = 3
    }
    return stars
}

export function loadLevelProgress() {
    try {
        const raw = localStorage.getItem(PROGRESS_KEY)
        if (raw) {
            const p = JSON.parse(raw)
            return {
                unlocked: Math.max(1, p.unlocked || 1),
                stars: p.stars || {},
                best: p.best || {}
            }
        }
    } catch (e) {
        /* 忽略损坏存档 */
    }
    return { unlocked: 1, stars: {}, best: {} }
}

export function saveLevelProgress(p) {
    try {
        localStorage.setItem(PROGRESS_KEY, JSON.stringify(p))
    } catch (e) {
        /* 忽略写入失败 */
    }
}

/**
 * 记录一次通关。
 * @returns {{stars:number,best:number|null,isBest:boolean,unlockedNext:boolean}}
 */
export function recordLevelResult(level, { time, stars }) {
    const p = loadLevelProgress()
    const idx = LEVELS.findIndex((l) => l.id === level.id)

    const prevStars = p.stars[level.id] || 0
    p.stars[level.id] = Math.max(prevStars, stars)

    const prevBest = p.best[level.id]
    const isBest = prevBest == null || time < prevBest
    if (isBest) p.best[level.id] = time

    let unlockedNext = false
    if (idx >= 0) {
        const nextUnlock = idx + 2 // 第 idx 关通关后解锁 idx+1（0 基）
        if (nextUnlock > p.unlocked) {
            p.unlocked = Math.min(LEVELS.length, nextUnlock)
            unlockedNext = true
        }
    }

    saveLevelProgress(p)
    return {
        stars: p.stars[level.id],
        best: p.best[level.id],
        isBest,
        unlockedNext
    }
}

export function isLevelUnlocked(level, progress) {
    if (level.free) return true
    const idx = LEVELS.findIndex((l) => l.id === level.id)
    return idx >= 0 && idx < progress.unlocked
}
