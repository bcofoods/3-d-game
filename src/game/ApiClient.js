/**
 * M24 服务端 API 客户端
 *
 * 同源请求 /api/*（由 oipage-cli serve 的 intercept 提供）。
 * 设备身份用 localStorage 持久化的随机 ID；昵称可在排行榜面板修改。
 * 任何网络失败都静默降级（online=false），不影响单机游玩。
 */

const PLAYER_KEY = "sky-route-player-v1"
// M54 弱网/服务重启时暂存未上报成绩，恢复后串行补报；服务端按 clientId 幂等去重
const SCORE_QUEUE_KEY = "sky-route-score-queue-v1"
const SCORE_QUEUE_MAX = 20
const SCORE_FLUSH_GAP = 2100 // 服务端同设备成绩限流 2s，补报间隔留余量

function randomDeviceId() {
    if (window.crypto && typeof window.crypto.randomUUID === "function") {
        return window.crypto.randomUUID()
    }
    const hex = () =>
        Array.from({ length: 8 }, () =>
            Math.floor(Math.random() * 16).toString(16)
        ).join("")
    return `${hex()}-${hex()}-${hex()}`
}

function defaultName() {
    const suffix = Math.floor(Math.random() * 0xffff)
        .toString(16)
        .toUpperCase()
        .padStart(4, "0")
    return `飞行员${suffix}`
}

class ApiClient {
    constructor() {
        this.player = this._load()
        this.online = null // null=未知 true/false
        this._healthTimer = 0
        this._scoreQueue = this._loadScoreQueue()
        this._flushingScores = false
        this._scoreFlushTimer = null
        // 启动后若有历史积压，延迟尝试补报（失败则等下次任意成功请求再触发）
        this._scheduleScoreFlush(1500)
    }

    _load() {
        try {
            const raw = localStorage.getItem(PLAYER_KEY)
            if (raw) {
                const p = JSON.parse(raw)
                if (p && p.deviceId) return p
            }
        } catch (e) {
            /* 忽略损坏数据 */
        }
        return null
    }

    _save() {
        try {
            localStorage.setItem(PLAYER_KEY, JSON.stringify(this.player))
        } catch (e) {
            /* 忽略写入失败 */
        }
    }

    /** 确保有设备身份（不强制联网注册，注册在首次请求时顺带完成） */
    ensurePlayer() {
        if (!this.player) {
            this.player = {
                deviceId: randomDeviceId(),
                name: defaultName(),
                nameSet: false,
                onboarded: false
            }
            this._save()
        }
        return this.player
    }

    setName(name) {
        const clean = String(name || "")
            .replace(/[\u0000-\u001f\u007f]/g, "")
            .trim()
            .slice(0, 12)
        if (!clean) return Promise.reject(new Error("昵称不能为空"))
        this.ensurePlayer()
        this.player.name = clean
        this.player.nameSet = true
        this.player.onboarded = true
        this._save()
        return this.register().catch(() => {})
    }

    /** 是否需要首次昵称引导：未完成引导，且没有主动设置过昵称 */
    needsOnboarding() {
        const p = this.player
        if (!p) return true
        if (p.onboarded === true || p.nameSet === true) return false
        // 兼容旧版本：默认随机名（“飞行员”+4 位十六进制）视为尚未设置
        if (/^飞行员[0-9A-F]{4}$/.test(p.name || "")) return true
        return false
    }

    /** 跳过首次引导（保留随机昵称），之后不再自动弹出 */
    skipOnboarding() {
        this.ensurePlayer()
        this.player.onboarded = true
        this._save()
        return this.register().catch(() => {})
    }

    async _request(path, options = {}) {
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), options.timeout || 6000)
        try {
            const res = await fetch(path, {
                method: options.method || "GET",
                headers: { "Content-Type": "application/json" },
                body: options.body ? JSON.stringify(options.body) : undefined,
                signal: controller.signal
            })
            let data = {}
            try {
                data = await res.json()
            } catch (e) {
                /* 非 JSON 响应 */
            }
            if (!res.ok || data.ok === false) {
                const err = new Error(data.error || `HTTP ${res.status}`)
                err.status = res.status
                throw err
            }
            this.online = true
            this._scheduleScoreFlush()
            return data
        } catch (e) {
            this.online = false
            throw e
        } finally {
            clearTimeout(timer)
        }
    }

    health() {
        return this._request("/api/health", { timeout: 3000 })
    }

    register() {
        const p = this.ensurePlayer()
        return this._request("/api/player", {
            method: "POST",
            body: { deviceId: p.deviceId, name: p.name }
        }).then((data) => {
            if (data.player) {
                this.player = { ...this.player, ...data.player }
                this._save()
            }
            return data
        })
    }

    /** 排行榜：level=all|free|l1..l7，mode=all|solo|coop|versus */
    leaderboard(level = "all", mode = "all") {
        const q = `level=${encodeURIComponent(level)}&mode=${encodeURIComponent(
            mode
        )}&limit=30`
        return this._request(`/api/leaderboard?${q}`)
    }

    /** M47 限时击落跨局战绩榜（胜/负/平、胜率、场均击落、助攻） */
    versusBoard(level = "all") {
        const q = `level=${encodeURIComponent(level)}&limit=30`
        return this._request(`/api/versus-board?${q}`)
    }

    /**
     * 提交一局成绩。
     * 网络错误 / 5xx / 429 时持久化到本地队列，稍后自动补报；
     * 4xx（除 429）属于参数错误，重试无意义，直接抛出由调用方静默。
     * 离线入队时 resolve 一个 offline 标记，不阻断结算流程。
     */
    submitScore(payload) {
        const p = this.ensurePlayer()
        const clientId =
            payload.clientId ||
            `${p.deviceId}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
        const body = {
            deviceId: p.deviceId,
            name: p.name,
            ...payload,
            clientId
        }
        return this._request("/api/score", { method: "POST", body })
            .then((data) => {
                this._scheduleScoreFlush()
                return data
            })
            .catch((err) => {
                const status = err && err.status
                if (status >= 400 && status < 500 && status !== 429) {
                    throw err
                }
                this._enqueueScore(body)
                this._scheduleScoreFlush()
                return { ok: true, offline: true, queued: true }
            })
    }

    _loadScoreQueue() {
        try {
            const raw = localStorage.getItem(SCORE_QUEUE_KEY)
            if (!raw) return []
            const arr = JSON.parse(raw)
            if (!Array.isArray(arr)) return []
            return arr
                .filter((it) => it && typeof it === "object" && it.deviceId && it.levelId)
                .slice(-SCORE_QUEUE_MAX)
        } catch (e) {
            return []
        }
    }

    _saveScoreQueue() {
        try {
            localStorage.setItem(SCORE_QUEUE_KEY, JSON.stringify(this._scoreQueue))
        } catch (e) {
            /* 存储不可用时仅保留内存队列 */
        }
    }

    _enqueueScore(payload) {
        const q = this._scoreQueue
        if (payload.clientId && q.some((it) => it.clientId === payload.clientId)) return
        q.push(payload)
        if (q.length > SCORE_QUEUE_MAX) {
            q.splice(0, q.length - SCORE_QUEUE_MAX)
        }
        this._saveScoreQueue()
    }

    _scheduleScoreFlush(delay = 600) {
        if (this._scoreFlushTimer) return
        this._scoreFlushTimer = setTimeout(() => {
            this._scoreFlushTimer = null
            this.flushScoreQueue()
        }, delay)
    }

    /** 串行补报积压成绩；遇到可恢复错误（网络/5xx/429）即停，保留队首下次再试 */
    async flushScoreQueue() {
        if (this._flushingScores) return
        const q = this._scoreQueue
        if (!q.length) return
        this._flushingScores = true
        try {
            while (q.length) {
                const item = q[0]
                try {
                    await this._request("/api/score", { method: "POST", body: item })
                    q.shift()
                    this._saveScoreQueue()
                } catch (err) {
                    const status = err && err.status
                    // 不可恢复的参数错误：丢弃该条，避免阻塞后续成绩
                    if (status >= 400 && status < 500 && status !== 429) {
                        q.shift()
                        this._saveScoreQueue()
                    } else {
                        break
                    }
                }
                if (q.length) {
                    await new Promise((r) => setTimeout(r, SCORE_FLUSH_GAP))
                }
            }
        } finally {
            this._flushingScores = false
            if (q.length) this._scheduleScoreFlush(5000)
        }
    }

    messages() {
        return this._request("/api/messages?limit=40")
    }

    postMessage(content) {
        const p = this.ensurePlayer()
        return this._request("/api/messages", {
            method: "POST",
            body: { deviceId: p.deviceId, name: p.name, content }
        })
    }
}

export const api = new ApiClient()
