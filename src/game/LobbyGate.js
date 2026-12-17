/**
 * M64 大厅自由飞行 / 开始等待门控（纯逻辑，无 DOM 依赖，便于单测）。
 *
 * 状态机：
 *  - ready：大厅待机。飞机可自由操控（无敌人 / 计时 / 任务目标），
 *    四周为吃鸡式悬浮大厅 UI（任务 / 机库 / 涂装 / 排行 / 设置）。
 *  - racing：任务进行中（战斗 / 计时 / 穿环）。
 *  - paused / finished：沿用原有流程。
 *
 * 点击“开始任务”后进入短暂的匹配 / 准备等待（StartGate），
 * 等待结束才真正 beginRace；等待期间可取消并回到大厅。
 */

/** 开始等待时长（毫秒）。单机无真实匹配，用准备进度条模拟。 */
export const LOBBY_START_DELAY = 1600

/** 是否为大厅待机状态（可自由飞行、无战斗）。 */
export function isLobbyState(state) {
    return state === "ready"
}

/** 哪些状态下飞行物理与相机应持续更新（大厅 + 任务）。 */
export function canFlyInState(state) {
    return state === "ready" || state === "racing"
}

/** 哪些状态下运行敌机 / 僚机 / 计时 / 任务判定。 */
export function runsCombat(state) {
    return state === "racing"
}

/**
 * 大厅里是否允许注入鼠标摇杆。
 * 抽屉面板或开始等待遮罩打开时，鼠标用于点击 UI，应关闭摇杆注入。
 */
export function canUseMouseFlight(state, uiBlocked) {
    return canFlyInState(state) && !uiBlocked
}

/**
 * 开始任务前的等待门控：start() 后按帧累计，到点 update 返回 true。
 * 取消或重复 start 都会重置计时。
 */
export class StartGate {
    constructor(delay = LOBBY_START_DELAY) {
        this.delay = delay
        this.active = false
        this.elapsed = 0
        this._startedAt = 0
    }

    /**
     * @param {number} [now] 可选墙钟时间戳（performance.now()）。
     * 传入后按真实时间计时，避免低帧率 / dt 钳制导致等待被拉长。
     */
    start(now) {
        this.active = true
        this.elapsed = 0
        this._startedAt = typeof now === "number" ? now : 0
    }

    cancel() {
        this.active = false
        this.elapsed = 0
        this._startedAt = 0
    }

    /**
     * @param {number} dtSeconds 本帧时长（秒）
     * @param {number} [now] 可选墙钟时间戳；与 start(now) 配合使用
     * @returns {boolean} 本帧是否到达等待终点（调用方应据此开局）
     */
    update(dtSeconds, now) {
        if (!this.active) return false
        if (typeof now === "number" && this._startedAt) {
            this.elapsed = Math.max(0, now - this._startedAt)
        } else {
            this.elapsed += Math.max(0, dtSeconds) * 1000
        }
        if (this.elapsed >= this.delay) {
            this.elapsed = this.delay
            this.active = false
            return true
        }
        return false
    }

    /** 0~1 的等待进度，供进度条渲染。 */
    get progress() {
        if (!this.active) return 0
        return Math.min(1, this.elapsed / this.delay)
    }
}
