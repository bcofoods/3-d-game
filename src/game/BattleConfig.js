// M23 作战模式与难度配置
// 三种玩法：单人（AI 敌机）/ 合作（AI 僚机协同）/ 对战（AI 对手分队）。
// 难度、敌人数量、AI 数量、队伍数均持久化；合作/对战的 AI 阵营战斗在 M23.2 接入。

const BATTLE_KEY = "sky-route-battle-v1"

export const GAME_MODES = [
    {
        id: "solo",
        name: "单人任务",
        en: "SOLO",
        desc: "独自驾驶战机，穿越光环并击落敌机。",
        accent: "#34d399",
        allyCount: 0,
        aiCount: 0,
        teams: 1,
        ready: true
    },
    {
        id: "coop",
        name: "合作作战",
        en: "CO-OP",
        desc: "与 AI 僚机编队协同，共同对抗敌机波次。",
        accent: "#38bdf8",
        allyCount: 2,
        aiCount: 0,
        teams: 1,
        ready: true // M23.2 僚机编队跟随 + 协同开火已接入
    },
    {
        id: "versus",
        name: "限时空战",
        en: "TIME ATTACK",
        desc: "在限定时间内击落敌机，达到王牌目标即获胜。",
        accent: "#f472b6",
        allyCount: 0,
        aiCount: 4,
        teams: 2,
        ready: true // M39 限时击落竞赛；AI 分队互射/队伍排名后续接入
    }
]

export const DIFFICULTIES = [
    {
        id: "recruit",
        name: "新兵",
        en: "RECRUIT",
        hp: 0.75,
        speed: 0.85,
        fire: 0.7,
        count: 0.8
    },
    {
        id: "normal",
        name: "标准",
        en: "NORMAL",
        hp: 1,
        speed: 1,
        fire: 1,
        count: 1
    },
    {
        id: "veteran",
        name: "老兵",
        en: "VETERAN",
        hp: 1.2,
        speed: 1.08,
        fire: 1.15,
        count: 1.15
    },
    {
        id: "ace",
        name: "王牌",
        en: "ACE",
        hp: 1.45,
        speed: 1.18,
        fire: 1.3,
        count: 1.3
    }
]

export const TEAM_OPTIONS = [
    { id: 2, name: "2 队" },
    { id: 3, name: "3 队" },
    { id: 4, name: "4 队" },
    { id: 0, name: "自由混战" }
]

// M39 限时空战比赛时长（秒）
export const VERSUS_TIME_OPTIONS = [
    { id: 60, name: "1 分钟" },
    { id: 120, name: "2 分钟" },
    { id: 180, name: "3 分钟" },
    { id: 300, name: "5 分钟" }
]

/**
 * 限时击落赛的"王牌目标"：按难度的每分钟期望击落数 × 时长 × 达标系数。
 * 这是玩家需要达到的击落线，不是 AI 实时模拟击杀（分队互射后续再做）。
 */
export function calcVersusTarget(cfg) {
    const rate =
        { recruit: 7, normal: 9, veteran: 11, ace: 13 }[cfg.difficulty] || 9
    const minutes = (Number(cfg.timeLimit) || 120) / 60
    return Math.max(3, Math.round(rate * minutes * 0.75))
}

/** M40 限时赛坠机自动重生时扣减的比赛秒数 */
export const VERSUS_CRASH_PENALTY = 5

/**
 * M46 限时赛玩家可用战机数：被敌机击坠消耗 1 架，耗尽即红队出局、蓝队获胜。
 * 撞楼/硬着陆等非战斗坠毁只扣时重生，不消耗战机。
 */
export const VERSUS_LIVES = 3

/** M46 被击坠次数是否已耗尽战机（lives 非法时回退默认值） */
export function isVersusEliminated(shotDowns, lives) {
    const total = Math.max(
        1,
        Math.round(Number(lives) || VERSUS_LIVES)
    )
    const used = Math.max(0, Math.round(Number(shotDowns) || 0))
    return used >= total
}

/** M40 限时赛剩余秒数（坠机扣时计入），下限 0 */
export function calcVersusRemaining(timeLimit, elapsed, penalty = 0) {
    return Math.max(
        0,
        (Number(timeLimit) || 0) -
            (Number(elapsed) || 0) -
            (Number(penalty) || 0)
    )
}

/** M40 限时赛是否时间到（坠机扣时计入）；timeLimit<=0 表示不限时 */
export function isVersusTimeUp(timeLimit, elapsed, penalty = 0) {
    const limit = Number(timeLimit) || 0
    if (limit <= 0) return false
    return (
        (Number(elapsed) || 0) + (Number(penalty) || 0) >= limit
    )
}

export const DEFAULT_BATTLE = {
    mode: "solo",
    difficulty: "normal",
    enemyCount: 5, // 每波敌机基数（3-10）
    allyCount: 2, // 合作模式 AI 僚机数（1-3）
    aiCount: 4, // 对战模式 AI 对手数（2-8）
    teams: 2, // 对战队伍数（0=自由混战）
    timeLimit: 180, // 对战/合作计时（秒），0=不限
    lives: VERSUS_LIVES // M46 对战可用战机数（仅 versus 生效，1-9）
}

export function loadBattleConfig() {
    try {
        const raw = localStorage.getItem(BATTLE_KEY)
        if (!raw) return { ...DEFAULT_BATTLE }
        const parsed = JSON.parse(raw)
        return { ...DEFAULT_BATTLE, ...parsed }
    } catch (e) {
        return { ...DEFAULT_BATTLE }
    }
}

export function saveBattleConfig(cfg) {
    try {
        localStorage.setItem(BATTLE_KEY, JSON.stringify(cfg))
    } catch (e) {
        /* 忽略写入失败 */
    }
}

export function getMode(id) {
    return GAME_MODES.find((m) => m.id === id) || GAME_MODES[0]
}

export function getDifficulty(id) {
    return DIFFICULTIES.find((d) => d.id === id) || DIFFICULTIES[1]
}

/**
 * 把玩家的作战配置叠加到关卡定义上，得到实际战斗参数。
 * 关卡自带的 enemy 倍率作为基础，难度倍率在其上相乘；
 * 敌人数量覆盖每波基数（受对象池上限约束）。
 */
export function resolveBattle(level, cfg) {
    const d = getDifficulty(cfg.difficulty)
    const mode = getMode(cfg.mode)
    const base = level || {}
    const enemy = base.enemy || {}
    const isVersus = cfg.mode === "versus"
    // M39 限时空战：AI 对手数量直接决定每波敌机规模；其余模式用每波基数
    const rawCount = isVersus ? cfg.aiCount : cfg.enemyCount
    const count = clampInt(
        rawCount,
        isVersus ? 2 : 3,
        10,
        base.waveSizeBase || 4
    )

    return {
        mode: cfg.mode,
        modeName: mode.name,
        difficulty: d.id,
        difficultyName: d.name,
        waveSizeBase: Math.max(
            2,
            Math.round(count * d.count * (mode.id === "coop" ? 1.1 : 1))
        ),
        enemyHpScale: (enemy.hp ?? 1) * d.hp,
        enemySpeedScale: (enemy.speed ?? 1) * d.speed,
        enemyFireScale: (enemy.fire ?? 1) * d.fire,
        maxWave: base.maxWave ?? Infinity,
        timeLimit: isVersus
            ? cfg.timeLimit || 120
            : cfg.mode === "solo"
                ? base.timeLimit || 0
                : cfg.timeLimit || base.timeLimit || 0,
        allyCount:
            cfg.mode === "coop" && mode.ready ? cfg.allyCount : 0,
        aiCount:
            cfg.mode === "versus" && mode.ready ? cfg.aiCount : 0,
        teams:
            cfg.mode === "versus" && mode.ready ? cfg.teams : 1,
        // M46 仅限时赛启用战机生命；非法/缺省回退 3
        lives:
            isVersus
                ? clampInt(cfg.lives, 1, 9, VERSUS_LIVES)
                : 0
    }
}

function clampInt(v, min, max, fallback) {
    const n = Math.round(Number(v))
    if (!Number.isFinite(n)) return fallback
    return Math.min(max, Math.max(min, n))
}
