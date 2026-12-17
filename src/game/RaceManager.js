/**
 * 比赛状态与穿环判定（M1）
 *
 * 状态机：ready -> racing -> finished
 * - 严格按顺序穿越下一个未通过的环；
 * - 高速下用「上一帧位置 -> 当前位置」线段与环平面求交，避免漏判；
 * - 正向穿越（沿环切线方向）且交点在环半径内才算通过；
 * - 穿过平面但偏离环心会中断连击；
 * - 最佳成绩存 localStorage。
 *
 * M34 目标类型（objective）：
 * - rings：穿满 targetCount 个环即 finish（默认）；
 * - clear：不做穿环判定，由外部（CombatManager 波次肃清）调用 finishNow；
 * - mixed：穿满环只标记 ringsComplete，等外部歼敌完成后再 finishNow。
 */

const BEST_KEY = "sky-route-best-v1"
const HIT_RADIUS_FACTOR = 0.82 // 判定半径相对视觉半径的余量

export default class RaceManager {
    constructor() {
        this.world = null
        this.total = 0
        this.targetCount = 0
        this.objective = "rings"
        this.ringsComplete = false
        this.ringEnabled = true
        this.best = this._loadBest()
        this.reset()
    }

    bindWorld(world) {
        this.world = world
        this.total = world.rings.length
        this.targetCount = this.total
    }

    /** 关卡模式：要求穿越的环数（不超过世界总环数） */
    setTargetCount(n) {
        if (!this.total) return
        this.targetCount = Math.max(1, Math.min(n, this.total))
    }

    /** M34 设置目标类型；clear 关闭穿环判定，mixed 环满后等待歼敌 */
    setObjective(objective) {
        this.objective = objective || "rings"
        this.ringEnabled = this.objective !== "clear"
        this.ringsComplete = false
    }

    reset() {
        this.state = "ready"
        this.time = 0
        this.combo = 0
        this.maxCombo = 0
        this.passedCount = 0
        this.ringsComplete = false
        this._prev = null
    }

    start() {
        this.state = "racing"
        this.time = 0
        this.combo = 0
        this.maxCombo = 0
        this.passedCount = 0
        this.ringsComplete = false
        this._prev = null
    }

    get targetRing() {
        if (!this.world) return null
        return this.world.rings[this.passedCount] || null
    }

    _loadBest() {
        try {
            const raw = localStorage.getItem(BEST_KEY)
            const value = raw ? parseFloat(raw) : NaN
            return Number.isFinite(value) ? value : null
        } catch (e) {
            return null
        }
    }

    _saveBest(time) {
        try {
            localStorage.setItem(BEST_KEY, String(time))
        } catch (e) {
            /* 隐私模式等场景忽略 */
        }
    }

    _buildFinish() {
        this.state = "finished"
        const isBest = this.best == null || this.time < this.best
        if (isBest) {
            this.best = this.time
            this._saveBest(this.time)
        }
        return {
            type: "finish",
            time: this.time,
            best: this.best,
            isBest,
            maxCombo: this.maxCombo
        }
    }

    /** 外部目标（歼敌 / 混合）达成时主动结束比赛 */
    finishNow() {
        if (this.state !== "racing") return null
        return this._buildFinish()
    }

    /**
     * 每帧更新。
     * @returns {null|{type:"ring"|"ringsComplete"|"finish",...}}
     */
    update(dt, model) {
        if (this.state !== "racing" || !this.world) return null

        this.time += dt

        // 歼敌型关卡不做穿环判定，只累计时间
        if (!this.ringEnabled) {
            this._prev = [model.position[0], model.position[1], model.position[2]]
            return null
        }

        const ring = this.targetRing
        const pos = model.position

        if (ring && this._prev) {
            // 环平面法向为水平切线 (tx,0,tz)，有向距离
            const dPrev =
                (this._prev[0] - ring.x) * ring.tx +
                (this._prev[2] - ring.z) * ring.tz
            const dCur =
                (pos[0] - ring.x) * ring.tx +
                (pos[2] - ring.z) * ring.tz

            // 正向穿越平面：从负侧到正侧
            if (dPrev < 0 && dCur >= 0) {
                const alpha = dPrev / (dPrev - dCur)
                const ix = this._prev[0] + (pos[0] - this._prev[0]) * alpha
                const iy = this._prev[1] + (pos[1] - this._prev[1]) * alpha
                const iz = this._prev[2] + (pos[2] - this._prev[2]) * alpha
                const dist = Math.hypot(ix - ring.x, iy - ring.y, iz - ring.z)

                if (dist <= ring.radius * HIT_RADIUS_FACTOR) {
                    ring.passed = true
                    this.world.setRingPassed(ring, true)
                    this.passedCount += 1
                    this.combo += 1
                    this.maxCombo = Math.max(this.maxCombo, this.combo)

                    if (
                        this.targetCount > 0 &&
                        this.passedCount >= this.targetCount
                    ) {
                        // 混合目标：环满但还要肃清敌机，不立即结束
                        if (this.objective === "mixed") {
                            this.ringsComplete = true
                            return {
                                type: "ringsComplete",
                                time: this.time,
                                maxCombo: this.maxCombo
                            }
                        }
                        return this._buildFinish()
                    }

                    return {
                        type: "ring",
                        index: this.passedCount,
                        combo: this.combo
                    }
                }

                // 穿过了平面但没进环，连击中断
                this.combo = 0
            }
        }

        this._prev = [pos[0], pos[1], pos[2]]
        return null
    }
}
