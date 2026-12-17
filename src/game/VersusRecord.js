/**
 * M41 限时击落赛本地最佳纪录。
 * 按「难度 + 时长」分档（不同时长/难度的目标线不同，分开比较才公平）。
 * 仅记录击落数 > 0 的成绩，避免首局 0 击落被当成"新纪录"。
 */

const STORAGE_KEY = "sky-route-versus-best-v1"

function readAll() {
    try {
        const raw = localStorage.getItem(STORAGE_KEY)
        const obj = raw ? JSON.parse(raw) : {}
        return obj && typeof obj === "object" && !Array.isArray(obj)
            ? obj
            : {}
    } catch (e) {
        return {}
    }
}

function writeAll(map) {
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(map))
    } catch (e) {
        /* 隐私模式 / 配额不足时静默降级为内存态 */
    }
}

function bucketKey(difficulty, timeLimit) {
    return `${difficulty || "normal"}-${Number(timeLimit) || 0}`
}

/** 读取某一档的最佳纪录；无记录返回 null */
export function getVersusBest(difficulty, timeLimit) {
    const rec = readAll()[bucketKey(difficulty, timeLimit)]
    return rec && typeof rec === "object" ? rec : null
}

/**
 * 提交一局限时赛成绩。
 * 比较优先级：击落数 → 总分 → 用时（短者优）。
 * @returns {{isNewBest:boolean, best:object|null, current:object}}
 */
export function recordVersusResult({
    difficulty,
    timeLimit,
    kills,
    score,
    time
}) {
    const current = {
        kills: Math.max(0, Math.round(Number(kills) || 0)),
        score: Math.max(0, Math.round(Number(score) || 0)),
        time: Math.max(0, Math.round(Number(time) || 0)),
        date: Date.now()
    }

    // 0 击落不写入、不判定破纪录
    if (current.kills <= 0) {
        return {
            isNewBest: false,
            best: getVersusBest(difficulty, timeLimit),
            current
        }
    }

    const key = bucketKey(difficulty, timeLimit)
    const map = readAll()
    const prev = map[key] || null

    const better =
        !prev ||
        current.kills > prev.kills ||
        (current.kills === prev.kills && current.score > prev.score) ||
        (current.kills === prev.kills &&
            current.score === prev.score &&
            current.time < prev.time)

    if (better) {
        map[key] = current
        writeAll(map)
        return { isNewBest: true, best: current, current }
    }

    return { isNewBest: false, best: prev, current }
}
