/**
 * 苍穹航线 · 本地服务端 API（M24.1）
 *
 * 通过 oipage-cli serve 的 devServer.intercept 挂载，无需额外依赖：
 *   - GET  /api/health                 健康检查
 *   - POST /api/player                 注册 / 更新昵称（deviceId 为稳定身份）
 *   - GET  /api/leaderboard             排行榜（level=all|free|l1..l7，mode=solo|coop|versus）
 *   - POST /api/score                  提交一局成绩（服务端校验 + 限流）
 *   - GET  /api/messages                留言板列表（最新在后）
 *   - POST /api/messages                发布留言（限长 + 频率限制）
 *
 * 数据以单个 JSON 文件原子落盘到 server-data/db.json（不进 git）。
 * 仅用于本地 / 内网演示；生产环境应替换为数据库 + 账号体系。
 */

const fs = require("fs")
const path = require("path")
const crypto = require("crypto")

const DATA_DIR = path.join(__dirname, "..", "server-data")
const DB_FILE = path.join(DATA_DIR, "db.json")

const MAX_NAME = 12
const MAX_MSG = 120
const MAX_SCORES = 20000 // 成绩记录上限（超出丢弃最旧）
const MAX_MESSAGES = 500
const SCORE_RATE_MS = 2000 // 同一设备提交成绩最小间隔
const MSG_RATE_MS = 5000 // 留言最小间隔
const MSG_RATE_WINDOW = 60000
const MSG_RATE_MAX = 5 // 每分钟最多留言数

const LEVEL_IDS = ["free", "l1", "l2", "l3", "l4", "l5", "l6", "l7"]
const MODES = ["solo", "coop", "versus"]
const DIFFICULTIES = ["recruit", "normal", "veteran", "ace"]

let db = { players: {}, scores: [], messages: [] }

function loadDb() {
    try {
        if (!fs.existsSync(DB_FILE)) return
        const raw = fs.readFileSync(DB_FILE, "utf8")
        const parsed = JSON.parse(raw)
        db = {
            players: parsed.players || {},
            scores: Array.isArray(parsed.scores) ? parsed.scores : [],
            messages: Array.isArray(parsed.messages) ? parsed.messages : []
        }
    } catch (e) {
        // 数据损坏时不覆盖原文件，另存一份便于排查
        try {
            if (fs.existsSync(DB_FILE)) {
                fs.copyFileSync(
                    DB_FILE,
                    DB_FILE + ".corrupt-" + Date.now()
                )
            }
        } catch (_) {}
        db = { players: {}, scores: [], messages: [] }
    }
}

function persist() {
    try {
        fs.mkdirSync(DATA_DIR, { recursive: true })
        const tmp = DB_FILE + ".tmp"
        fs.writeFileSync(tmp, JSON.stringify(db))
        fs.renameSync(tmp, DB_FILE)
    } catch (e) {
        // 落盘失败不影响本次响应
        console.error("[skyApi] persist failed:", e.message)
    }
}

loadDb()

/* ---------------- 工具 ---------------- */

function sendJson(res, status, obj) {
    const body = JSON.stringify(obj)
    res.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type"
    })
    res.end(body)
}

function readBody(req) {
    return new Promise((resolve, reject) => {
        let data = ""
        req.on("data", (chunk) => {
            data += chunk
            if (data.length > 65536) {
                reject(new Error("body too large"))
                req.destroy()
            }
        })
        req.on("end", () => {
            if (!data) return resolve({})
            try {
                resolve(JSON.parse(data))
            } catch (e) {
                reject(new Error("invalid json"))
            }
        })
        req.on("error", reject)
    })
}

// 去除控制字符与首尾空白，限制长度
function cleanText(value, max) {
    if (value == null) return ""
    return String(value)
        .replace(/[\u0000-\u001f\u007f]/g, "")
        .trim()
        .slice(0, max)
}

function clampNum(v, min, max, fallback) {
    // 注意：Number(null)===0，必须先把 null/undefined/空串视为“未传”
    if (v === null || v === undefined || v === "") return fallback
    const n = Number(v)
    if (!Number.isFinite(n)) return fallback
    return Math.min(max, Math.max(min, n))
}

function validDeviceId(id) {
    return typeof id === "string" && /^[a-zA-Z0-9_-]{4,64}$/.test(id)
}

function ensurePlayer(deviceId, name) {
    const now = Date.now()
    let p = db.players[deviceId]
    if (!p) {
        p = {
            deviceId,
            name: name || defaultName(),
            createdAt: now,
            updatedAt: now
        }
        db.players[deviceId] = p
    } else if (name) {
        p.name = name
        p.updatedAt = now
    }
    return p
}

function defaultName() {
    const suffix = crypto.randomBytes(2).toString("hex").toUpperCase()
    return `飞行员${suffix}`
}

function publicPlayer(p) {
    return {
        deviceId: p.deviceId,
        name: p.name,
        createdAt: p.createdAt
    }
}

/* ---------------- 排行榜聚合 ---------------- */

function scoreRow(s) {
    return {
        deviceId: s.deviceId,
        name: s.name,
        score: s.score,
        time: s.time,
        stars: s.stars,
        kills: s.kills,
        deaths: s.deaths || 0,
        assists: s.assists || 0,
        // M46 阵营战绩：红蓝击杀、被击落次数、队伍胜负（旧数据兜底）
        redKills: s.redKills || 0,
        blueKills: s.blueKills || 0,
        shotdowns: s.shotdowns || 0,
        teamResult: s.teamResult || "",
        levelId: s.levelId,
        mode: s.mode,
        difficulty: s.difficulty,
        updatedAt: s.createdAt
    }
}

// 单关 / 单模式：每人取最高分（同分取用时短者）
function bestPerLevel(levelId, mode) {
    const map = new Map()
    for (const s of db.scores) {
        if (levelId !== "all" && s.levelId !== levelId) continue
        if (mode && mode !== "all" && s.mode !== mode) continue
        const cur = map.get(s.deviceId)
        if (
            !cur ||
            s.score > cur.score ||
            (s.score === cur.score && s.time < cur.time)
        ) {
            map.set(s.deviceId, s)
        }
    }
    return [...map.values()].sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score
        return a.time - b.time
    })
}

// 总榜：每人在每个关卡的最佳分之和
function totalBoard(mode) {
    const byPlayer = new Map()
    for (const s of db.scores) {
        if (mode && mode !== "all" && s.mode !== mode) continue
        let entry = byPlayer.get(s.deviceId)
        if (!entry) {
            entry = {
                deviceId: s.deviceId,
                name: s.name,
                score: 0,
                time: 0,
                stars: 0,
                kills: 0,
                levelId: "all",
                mode: s.mode,
                difficulty: s.difficulty,
                updatedAt: s.createdAt,
                _perLevel: new Map()
            }
            byPlayer.set(s.deviceId, entry)
        }
        const prev = entry._perLevel.get(s.levelId)
        if (
            !prev ||
            s.score > prev.score ||
            (s.score === prev.score && s.time < prev.time)
        ) {
            entry._perLevel.set(s.levelId, s)
        }
        if (s.createdAt > entry.updatedAt) {
            entry.updatedAt = s.createdAt
            entry.name = s.name
        }
    }
    const rows = []
    for (const e of byPlayer.values()) {
        let total = 0
        let stars = 0
        let kills = 0
        let bestTime = Infinity
        for (const s of e._perLevel.values()) {
            total += s.score
            // 限时赛的 stars 是胜负标记（3/0），不计入关卡总星
            if (s.mode !== "versus") stars += s.stars || 0
            kills += s.kills || 0
            if (s.time > 0 && s.time < bestTime) bestTime = s.time
        }
        rows.push({
            deviceId: e.deviceId,
            name: e.name,
            score: total,
            time: bestTime === Infinity ? 0 : Math.round(bestTime),
            stars,
            kills,
            levelId: "all",
            mode: e.mode,
            difficulty: e.difficulty,
            updatedAt: e.updatedAt
        })
    }
    return rows.sort((a, b) => b.score - a.score || a.time - b.time)
}

/**
 * M47 限时击落（versus）跨局战绩聚合。
 * 玩家固定红队，teamResult 即队伍胜负；旧数据无 teamResult 时只计场次/击杀，
 * 不计入胜/负/平，胜率返回 null（前端显示"—"），避免把未记录局误算成负。
 * level 过滤保留（versus 目前都在 free），limit 截断。
 */
function versusBoard(db, level, limit) {
    const map = new Map()
    for (const s of db.scores) {
        if (s.mode !== "versus") continue
        if (level && level !== "all" && s.levelId !== level) continue
        let e = map.get(s.deviceId)
        if (!e) {
            e = {
                deviceId: s.deviceId,
                name: s.name,
                games: 0,
                wins: 0,
                losses: 0,
                draws: 0,
                kills: 0,
                assists: 0,
                shotdowns: 0,
                difficulty: s.difficulty || "",
                updatedAt: s.createdAt
            }
            map.set(s.deviceId, e)
        }
        e.games += 1
        e.kills += s.kills || 0
        e.assists += s.assists || 0
        e.shotdowns += s.shotdowns || 0
        if (s.teamResult === "red") e.wins += 1
        else if (s.teamResult === "blue") e.losses += 1
        else if (s.teamResult === "draw") e.draws += 1
        if (s.createdAt > e.updatedAt) {
            e.updatedAt = s.createdAt
            e.name = s.name
            e.difficulty = s.difficulty || e.difficulty
        }
    }
    const rows = [...map.values()].map((e) => {
        const decided = e.wins + e.losses + e.draws
        return {
            deviceId: e.deviceId,
            name: e.name,
            games: e.games,
            wins: e.wins,
            losses: e.losses,
            draws: e.draws,
            // 仅在有明确胜负/平局记录时给胜率；否则 null
            winRate: decided
                ? Math.round((e.wins / decided) * 100)
                : null,
            kills: e.kills,
            assists: e.assists,
            shotdowns: e.shotdowns,
            avgKills: e.games
                ? Math.round((e.kills / e.games) * 10) / 10
                : 0,
            difficulty: e.difficulty,
            updatedAt: e.updatedAt
        }
    })
    rows.sort(
        (a, b) =>
            b.wins - a.wins ||
            (b.winRate ?? -1) - (a.winRate ?? -1) ||
            b.kills - a.kills
    )
    return rows.slice(0, limit)
}

/* ---------------- 限流 ---------------- */

const lastScoreAt = new Map()
const msgTimestamps = new Map()

/** M54 按客户端幂等键查找已落库成绩（离线补报重试时去重） */
function findScoreByClientId(clientId) {
    if (!clientId) return null
    for (let i = db.scores.length - 1; i >= 0; i--) {
        if (db.scores[i].clientId === clientId) return db.scores[i]
    }
    return null
}

function scoreRateLimited(deviceId) {
    const now = Date.now()
    const last = lastScoreAt.get(deviceId) || 0
    if (now - last < SCORE_RATE_MS) return true
    lastScoreAt.set(deviceId, now)
    return false
}

function messageRateLimited(deviceId) {
    const now = Date.now()
    const arr = (msgTimestamps.get(deviceId) || []).filter(
        (t) => now - t < MSG_RATE_WINDOW
    )
    if (arr.length >= MSG_RATE_MAX) {
        msgTimestamps.set(deviceId, arr)
        return true
    }
    arr.push(now)
    msgTimestamps.set(deviceId, arr)
    const last = arr[arr.length - 2] || 0
    if (now - last < MSG_RATE_MS) return true
    return false
}

/* ---------------- 路由 ---------------- */

async function handle(req, res) {
    const url = new URL(req.url, "http://localhost")
    const pathname = url.pathname
    const method = req.method || "GET"

    if (method === "OPTIONS") {
        res.writeHead(204, {
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
            "Access-Control-Allow-Headers": "Content-Type"
        })
        return res.end()
    }

    // 每次请求都以磁盘文件为准：oipage 可能多进程/热重载，
    // 仅在启动时加载一次会让部分请求读到过期内存。
    if (method === "GET") loadDb()
    let body = {}
    if (method === "POST") {
        body = await readBody(req)
        loadDb() // 读完请求体后再加载，避免 await 期间被其他写入覆盖
    }

    if (pathname === "/api/health" && method === "GET") {
        return sendJson(res, 200, {
            ok: true,
            time: Date.now(),
            players: Object.keys(db.players).length,
            scores: db.scores.length,
            messages: db.messages.length
        })
    }

    if (pathname === "/api/player" && method === "POST") {
        const deviceId = cleanText(body.deviceId, 64)
        if (!validDeviceId(deviceId)) {
            return sendJson(res, 400, { ok: false, error: "bad deviceId" })
        }
        const name = cleanText(body.name, MAX_NAME)
        const player = ensurePlayer(deviceId, name)
        persist()
        return sendJson(res, 200, { ok: true, player: publicPlayer(player) })
    }

    if (pathname === "/api/leaderboard" && method === "GET") {
        const level = url.searchParams.get("level") || "all"
        const mode = url.searchParams.get("mode") || "all"
        const limit = clampNum(url.searchParams.get("limit"), 1, 50, 20)
        if (level !== "all" && !LEVEL_IDS.includes(level)) {
            return sendJson(res, 400, { ok: false, error: "bad level" })
        }
        if (mode !== "all" && !MODES.includes(mode)) {
            return sendJson(res, 400, { ok: false, error: "bad mode" })
        }
        const rows =
            level === "all"
                ? totalBoard(mode)
                : bestPerLevel(level, mode).map(scoreRow)
        return sendJson(res, 200, {
            ok: true,
            level,
            mode,
            board: rows.slice(0, limit).map((r, i) => ({ rank: i + 1, ...r }))
        })
    }

    // M47 限时击落跨局战绩榜（胜/负/平、胜率、场均击落、助攻）
    if (pathname === "/api/versus-board" && method === "GET") {
        const level = url.searchParams.get("level") || "all"
        const limit = clampNum(url.searchParams.get("limit"), 1, 50, 20)
        if (level !== "all" && !LEVEL_IDS.includes(level)) {
            return sendJson(res, 400, { ok: false, error: "bad level" })
        }
        const board = versusBoard(db, level, limit).map((r, i) => ({
            rank: i + 1,
            ...r
        }))
        return sendJson(res, 200, { ok: true, board })
    }

    if (pathname === "/api/score" && method === "POST") {
        const deviceId = cleanText(body.deviceId, 64)
        if (!validDeviceId(deviceId)) {
            return sendJson(res, 400, { ok: false, error: "bad deviceId" })
        }
        // M54 离线补报幂等：相同 clientId 直接回原记录，不重复计分、不占用限流窗口
        const clientId = cleanText(body.clientId, 64)
        if (clientId) {
            const existing = findScoreByClientId(clientId)
            if (existing) {
                const dupBoard = bestPerLevel(existing.levelId, existing.mode)
                const dupRank = dupBoard.findIndex((s) => s.deviceId === existing.deviceId) + 1
                const dupBest = dupBoard[dupRank - 1] ? scoreRow(dupBoard[dupRank - 1]) : null
                return sendJson(res, 200, {
                    ok: true,
                    duplicate: true,
                    rank: dupRank,
                    best: dupBest,
                    record: existing
                })
            }
        }
        const levelId = cleanText(body.levelId, 16)
        const mode = cleanText(body.mode, 12) || "solo"
        const difficulty = cleanText(body.difficulty, 12) || "normal"
        if (!LEVEL_IDS.includes(levelId)) {
            return sendJson(res, 400, { ok: false, error: "bad levelId" })
        }
        if (!MODES.includes(mode) || !DIFFICULTIES.includes(difficulty)) {
            return sendJson(res, 400, { ok: false, error: "bad mode/difficulty" })
        }
        if (scoreRateLimited(deviceId)) {
            return sendJson(res, 429, { ok: false, error: "too fast" })
        }

        const name = cleanText(body.name, MAX_NAME)
        // M46 队伍胜负只接受白名单值，其余（含旧客户端/非法值）归一为空
        const teamResultRaw = cleanText(body.teamResult, 8)
        const teamResult = ["red", "blue", "draw"].includes(teamResultRaw)
            ? teamResultRaw
            : ""
        const player = ensurePlayer(deviceId, name)
        const record = {
            deviceId,
            name: player.name,
            levelId,
            mode,
            difficulty,
            score: Math.round(clampNum(body.score, 0, MAX_SCORES, 0)),
            time: Math.round(clampNum(body.time, 0, 100000, 0)),
            stars: Math.round(clampNum(body.stars, 0, 3, 0)),
            kills: Math.round(clampNum(body.kills, 0, 10000, 0)),
            deaths: Math.round(clampNum(body.deaths, 0, 1000, 0)),
            assists: Math.round(clampNum(body.assists, 0, 1000, 0)),
            redKills: Math.round(clampNum(body.redKills, 0, 10000, 0)),
            blueKills: Math.round(clampNum(body.blueKills, 0, 10000, 0)),
            shotdowns: Math.round(clampNum(body.shotdowns, 0, 1000, 0)),
            teamResult,
            clientId: clientId || null,
            createdAt: Date.now()
        }
        db.scores.push(record)
        if (db.scores.length > MAX_SCORES) {
            db.scores = db.scores.slice(-MAX_SCORES)
        }
        persist()

        // 该关当前排名（同分按时间）
        const board = bestPerLevel(levelId, mode)
        const rank = board.findIndex((s) => s.deviceId === deviceId) + 1
        const best = board[rank - 1] ? scoreRow(board[rank - 1]) : null
        return sendJson(res, 200, { ok: true, rank, best, record })
    }

    if (pathname === "/api/messages" && method === "GET") {
        const limit = clampNum(url.searchParams.get("limit"), 1, 100, 30)
        const list = db.messages.slice(-limit).map((m) => ({
            id: m.id,
            name: m.name,
            content: m.content,
            ts: m.ts
        }))
        return sendJson(res, 200, { ok: true, messages: list })
    }

    if (pathname === "/api/messages" && method === "POST") {
        const deviceId = cleanText(body.deviceId, 64)
        if (!validDeviceId(deviceId)) {
            return sendJson(res, 400, { ok: false, error: "bad deviceId" })
        }
        const content = cleanText(body.content, MAX_MSG)
        if (!content) {
            return sendJson(res, 400, { ok: false, error: "empty content" })
        }
        if (messageRateLimited(deviceId)) {
            return sendJson(res, 429, { ok: false, error: "too fast" })
        }
        const name = cleanText(body.name, MAX_NAME)
        const player = ensurePlayer(deviceId, name)
        const msg = {
            id: crypto.randomBytes(8).toString("hex"),
            deviceId,
            name: player.name,
            content,
            ts: Date.now()
        }
        db.messages.push(msg)
        if (db.messages.length > MAX_MESSAGES) {
            db.messages = db.messages.slice(-MAX_MESSAGES)
        }
        persist()
        return sendJson(res, 200, { ok: true, message: msg })
    }

    return sendJson(res, 404, { ok: false, error: "not found" })
}

module.exports = {
    versusBoard,
    findScoreByClientId,
    intercepts: [
        {
            test: /^\/api\//,
            handler(req, res) {
                handle(req, res).catch((err) => {
                    console.error("[skyApi] error:", err)
                    if (!res.headersSent) {
                        sendJson(res, 500, { ok: false, error: "server error" })
                    }
                })
            }
        }
    ]
}
