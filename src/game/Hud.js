/**
 * 飞行 HUD（M1）
 *
 * 高频数据（速度/高度/导航）直接写 DOM；
 * 比赛状态（计时/进度/连击）每帧同步文本，变化不大时浏览器会自动优化。
 */

import { ROTATE_SPEED } from "./FlightModel"
import { randomLivery, DEFAULT_LIVERY } from "./Livery"
import {
    isLevelUnlocked,
    getAllLevels,
    objectiveOf,
    objectiveSummary
} from "./Levels"
import {
    GAME_MODES,
    DIFFICULTIES,
    VERSUS_TIME_OPTIONS,
    getMode,
    getDifficulty
} from "./BattleConfig"
import { api } from "./ApiClient"

function escapeHtml(s) {
    return String(s == null ? "" : s)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;")
}

function relativeTime(ts) {
    const diff = Date.now() - ts
    if (diff < 60000) return "刚刚"
    if (diff < 3600000) return `${Math.floor(diff / 60000)} 分钟前`
    if (diff < 86400000) return `${Math.floor(diff / 3600000)} 小时前`
    const d = new Date(ts)
    return `${d.getMonth() + 1}-${d.getDate()}`
}

const pad2 = (n) => String(n).padStart(2, "0")

function formatTime(seconds) {
    const m = Math.floor(seconds / 60)
    const s = Math.floor(seconds % 60)
    const cs = Math.floor((seconds * 100) % 100)
    return `${pad2(m)}:${pad2(s)}.${pad2(cs)}`
}

export default class Hud {
    constructor(root) {
        this.root = root

        // 飞行数据
        this.speed = root.querySelector('[data-hud="speed"]')
        this.altitude = root.querySelector('[data-hud="altitude"]')
        this.heading = root.querySelector('[data-hud="heading"]')
        this.throttle = root.querySelector('[data-hud="throttle"]')
        this.throttleBar = root.querySelector('[data-hud="throttle-bar"]')
        this.toast = root.querySelector('[data-hud="toast"]')

        // 比赛数据
        this.time = root.querySelector('[data-hud="time"]')
        this.progress = root.querySelector('[data-hud="progress"]')
        this.progressWrap = root.querySelector('[data-hud="progress-wrap"]')
        this.combo = root.querySelector('[data-hud="combo"]')
        this.flash = root.querySelector('[data-hud="flash"]')

        // 导航
        this.nav = root.querySelector('[data-hud="nav"]')
        this.navDist = root.querySelector('[data-hud="nav-dist"]')

        // 氛围
        this.sun = root.querySelector('[data-hud="sun"]')
        this.vignette = root.querySelector('[data-hud="vignette"]')

        // 战斗
        this.hp = root.querySelector('[data-hud="hp"]')
        this.hpBar = root.querySelector('[data-hud="hp-bar"]')
        this.shieldBar = root.querySelector('[data-hud="shield-bar"]')
        this.shieldNum = root.querySelector('[data-hud="shield-num"]')
        this.pickupToast = root.querySelector('[data-hud="pickup-toast"]')
        this.score = root.querySelector('[data-hud="score"]')
        this.kills = root.querySelector('[data-hud="kills"]')
        this.wave = root.querySelector('[data-hud="wave"]')
        this.remain = root.querySelector('[data-hud="remain"]')
        this.missiles = root.querySelector('[data-hud="missiles"]')
        this.damage = root.querySelector('[data-hud="damage"]')

        // 波次横幅
        this.waveBanner = root.querySelector('[data-hud="wave-banner"]')
        this.wbTitle = root.querySelector('[data-hud="wb-title"]')
        this.wbSub = root.querySelector('[data-hud="wb-sub"]')

        // 锁定框
        this.lockBox = root.querySelector('[data-hud="lock"]')
        this.lockDist = root.querySelector('[data-hud="lock-dist"]')

        // 飘字 / 命中标记 / 受击方向
        this.floatEls = Array.from(root.querySelectorAll('[data-float]'))
        this.hitmarker = root.querySelector('[data-hud="hitmarker"]')
        this.damageDir = root.querySelector('[data-hud="damage-dir"]')

        // 视角切换提示 + 座舱姿态仪
        this.viewToast = root.querySelector('[data-hud="view-toast"]')
        this.attitude = root.querySelector('[data-hud="attitude"]')
        this.attitudeHorizon = root.querySelector('[data-hud="attitude-horizon"]')
        this._viewTimer = 0

        // 机炮准星 + 雷达（固定节点池：6 敌机 + 12 补给 + 5 光环 = 23）
        this.crosshair = root.querySelector('[data-hud="crosshair"]')
        this.radar = root.querySelector('[data-hud="radar"]')
        this.radarBlipLayer = root.querySelector('[data-hud="radar-blips"]')
        this.radarBlips = []
        if (this.radarBlipLayer) {
            for (let i = 0; i < 32; i++) {
                const dot = document.createElement("span")
                dot.className = "radar-blip"
                this.radarBlipLayer.appendChild(dot)
                this.radarBlips.push(dot)
            }
        }

        // 座舱仪表盘
        this.speedNeedle = root.querySelector('[data-hud="speed-needle"]')
        this.altNeedle = root.querySelector('[data-hud="alt-needle"]')
        this.thrNeedle = root.querySelector('[data-hud="thr-needle"]')
        this.compass = root.querySelector('[data-hud="compass"]')
        this.speedGauge = root.querySelector('[data-hud="speed-gauge"]')
        this.altGauge = root.querySelector('[data-hud="alt-gauge"]')
        this.thrGauge = root.querySelector('[data-hud="thr-gauge"]')
        this.hdgGauge = root.querySelector('[data-hud="hdg-gauge"]')

        // M14 座舱数字屏 / MFD / HUD 环
        this.cdAlt = root.querySelector('[data-hud="cd-alt"]')
        this.cdHdg = root.querySelector('[data-hud="cd-hdg"]')
        this.cdSpd = root.querySelector('[data-hud="cd-spd"]')
        this.cdG = root.querySelector('[data-hud="cd-g"]')
        this.cdAlpha = root.querySelector('[data-hud="cd-alpha"]')
        this.cdPos = root.querySelector('[data-hud="cd-pos"]')
        this.mfdDist = root.querySelector('[data-hud="mfd-dist"]')
        this.mfdSub = root.querySelector('[data-hud="mfd-sub"]')
        this.mfdWave = root.querySelector('[data-hud="mfd-wave"]')
        this.mfdRemain = root.querySelector('[data-hud="mfd-remain"]')
        this.mfdMissile = root.querySelector('[data-hud="mfd-missile"]')
        this.mfdHp = root.querySelector('[data-hud="mfd-hp"]')
        this.hudDist = root.querySelector('[data-hud="hud-dist"]')

        // 起落架状态 / 地面滑跑提示 / 中央轻提示
        this.gearStatus = root.querySelector('[data-hud="gear"]')
        this.groundHint = root.querySelector('[data-hud="ground-hint"]')
        this.centerToast = root.querySelector('[data-hud="center-toast"]')
        this._tipTimeout = 0

        // 遮罩
        this.ready = root.querySelector('[data-hud="ready"]')
        this.result = root.querySelector('[data-hud="result"]')
        this.resultTime = root.querySelector('[data-hud="result-time"]')
        this.resultBest = root.querySelector('[data-hud="result-best"]')
        this.resultBestLabel = root.querySelector(
            '[data-hud="result-best-label"]'
        )
        this.resultCombo = root.querySelector('[data-hud="result-combo"]')
        this.resultNewBest = root.querySelector('[data-hud="result-newbest"]')
        this.resultPilot = root.querySelector('[data-hud="result-pilot"]')

        this.startBtn = root.querySelector('[data-hud="start-btn"]')
        // M64 吃鸡式大厅：四周悬浮 UI + 开始等待
        this.lobbyStartBtn = root.querySelector('[data-hud="lobby-start"]')
        this.lobbyLevel = root.querySelector('[data-hud="lobby-level"]')
        this.lobbyStartSub = root.querySelector('[data-hud="lobby-start-sub"]')
        this.lobbyAircraftName = root.querySelector(
            '[data-hud="lobby-aircraft-name"]'
        )
        this.lobbyCloseBtn = root.querySelector('[data-hud="lobby-close"]')
        this.lobbyScrim = root.querySelector('[data-hud="lobby-scrim"]')
        this.lobbyRailBtns = Array.from(
            root.querySelectorAll(".lobby-rail-btn")
        )
        this.matchmaking = root.querySelector('[data-hud="matchmaking"]')
        this.matchLevel = root.querySelector('[data-hud="match-level"]')
        this.matchProgress = root.querySelector('[data-hud="match-progress"]')
        this.matchTitle = root.querySelector('[data-hud="match-title"]')
        this.matchTip = root.querySelector('[data-hud="match-tip"]')
        this.matchCancelBtn = root.querySelector('[data-hud="match-cancel"]')
        this._lobbyOpen = false
        this._onLobbyPanelChange = null
        this._onLobbyStart = null
        this._onLobbyCancel = null
        this.againBtn = root.querySelector('[data-hud="again-btn"]')
        this.nextBtn = root.querySelector('[data-hud="next-btn"]')
        this.resultMenuBtn = root.querySelector('[data-hud="result-menu-btn"]')
        // M52 暂停菜单
        this.pause = root.querySelector('[data-hud="pause"]')
        this.pauseResumeBtn = root.querySelector('[data-hud="pause-resume"]')
        this.pauseRestartBtn = root.querySelector('[data-hud="pause-restart"]')
        this.pauseExitBtn = root.querySelector('[data-hud="pause-exit"]')
        this.resultTitle = root.querySelector('[data-hud="result-title"]')
        this.resultStars = root.querySelector('[data-hud="result-stars"]')
        this.resultKills = root.querySelector('[data-hud="result-kills"]')
        this.versusBestRow = root.querySelector(
            '[data-hud="versus-best-row"]'
        )
        this.versusBestValue = root.querySelector(
            '[data-hud="result-versus-best"]'
        )
        this.mission = root.querySelector('[data-hud="mission"]')
        this.missionTitle = root.querySelector('[data-hud="mission-title"]')
        this.missionRings = root.querySelector('[data-hud="mission-rings"]')
        this.missionTimer = root.querySelector('[data-hud="mission-timer"]')
        this.modeTag = root.querySelector('[data-hud="mode-tag"]')
        this.progressWrap = root.querySelector('[data-hud="progress-wrap"]')
        this.killsStat = root.querySelector(".race-kills")
        this.alliesEl = root.querySelector('[data-hud="allies"]')
        this.alliesCount = root.querySelector('[data-hud="allies-count"]')
        this.alliesListEl = root.querySelector('[data-hud="allies-list"]')
        this._allyPips = []
        this.versusGoalEl = root.querySelector('[data-hud="versus-goal"]')
        this.versusGoalCount = root.querySelector(
            '[data-hud="versus-goal-count"]'
        )
        // M44 红蓝比分 / 助攻 / 结算阵营块
        this.versusScoreEl = root.querySelector('[data-hud="versus-score"]')
        this.versusScoreRed = root.querySelector(
            '[data-hud="versus-score-red"]'
        )
        this.versusScoreBlue = root.querySelector(
            '[data-hud="versus-score-blue"]'
        )
        this.versusAssistWrap = root.querySelector(
            '[data-hud="versus-assist"]'
        )
        this.versusScoreAssist = root.querySelector(
            '[data-hud="versus-score-assist"]'
        )
        // M46 战机生命点
        this.versusLivesEl = root.querySelector(
            '[data-hud="versus-lives"]'
        )
        this.versusTeamRow = root.querySelector(
            '[data-hud="versus-team-row"]'
        )
        this.versusTeamValue = root.querySelector(
            '[data-hud="versus-team-value"]'
        )
        this._lastScoreRed = -1
        this._lastScoreBlue = -1
        this._lastScoreAssist = -1
        this._lastVersusKills = -1
        this._lastLivesLeft = -1
        this._lastLivesTotal = -1
        this._versusMode = false
        this._crashPenalty = 0
        this._crashShotDown = false
        this._crashLivesLeft = null
        this.battleConfigEl = root.querySelector('[data-hud="battle-config"]')
        this.rankPanel = root.querySelector('[data-hud="rank"]')
        this.nameGate = root.querySelector('[data-hud="name-gate"]')
        this.nameInput = root.querySelector('[data-hud="name-input"]')
        this.nameTip = root.querySelector('[data-hud="name-tip"]')
        this.nameConfirm = root.querySelector('[data-hud="name-confirm"]')
        this.nameSkip = root.querySelector('[data-hud="name-skip"]')
        this._rankLevel = "all"
        this._rankMode = "all"
        this._rankPoll = 0

        this._lastToast = ""
        this._flashTimer = 0
    }

    /** 切换视角时弹出居中提示 */
    setView(name) {
        if (!this.viewToast) return
        this.viewToast.textContent = name
        this.viewToast.classList.remove("is-show")
        // 强制重排以重新触发 CSS 动画
        void this.viewToast.offsetWidth
        this.viewToast.classList.add("is-show")
        this._viewTimer = 1.4
    }

    updateViewToast(dt) {
        if (this._viewTimer > 0) {
            this._viewTimer -= dt
            if (this._viewTimer <= 0 && this.viewToast) {
                this.viewToast.classList.remove("is-show")
            }
        }
    }

    /** 居中轻提示（离地 / 接地等） */
    flashTip(text, duration = 1.8) {
        if (!this.centerToast) return
        this.centerToast.textContent = text
        this.centerToast.classList.remove("is-show")
        // 强制重排以重启动画
        void this.centerToast.offsetWidth
        this.centerToast.classList.add("is-show")
        clearTimeout(this._tipTimeout)
        this._tipTimeout = setTimeout(() => {
            this.centerToast.classList.remove("is-show")
        }, duration * 1000)
    }

    /** 座舱姿态仪：横滚反向旋转地平线，俯仰上下平移 */
    setAttitude(model, visible) {
        this.root.classList.toggle("cockpit-mode", !!visible)
        if (!this.attitude) return
        this.attitude.classList.toggle("is-show", !!visible)
        if (visible && this.attitudeHorizon) {
            const rollDeg = (model.roll * 180) / Math.PI
            const pitchDeg = (model.pitch * 180) / Math.PI
            this.attitudeHorizon.style.transform =
                `rotate(${-rollDeg}deg) translateY(${pitchDeg * 1.7}px)`
        }
    }

    /** 机炮开火时准星扩散一下 */
    flashCrosshair() {
        if (!this.crosshair) return
        this.crosshair.classList.remove("is-firing")
        void this.crosshair.offsetWidth
        this.crosshair.classList.add("is-firing")
    }

    /**
     * 机头朝上的雷达：把目标相对玩家的世界坐标投影到雷达圆。
     * 前方为屏幕上方，超出量程的点压到圆边缘。
     */
    updateRadar(model, race, combat) {
        if (!this.radarBlipLayer) return
        const RANGE = 230
        const R = 50
        const yaw = model.yaw
        // 机头水平前向 / 右向
        const fx = -Math.sin(yaw)
        const fz = -Math.cos(yaw)
        const rx = Math.cos(yaw)
        const rz = -Math.sin(yaw)
        const px = model.position[0]
        const pz = model.position[2]

        const blips = []
        if (combat) {
            for (const e of combat.enemies) {
                if (!e.alive) continue
                const dist = Math.hypot(
                    e.pos[0] - px,
                    e.pos[2] - pz
                )
                // M45 红队为友军：不套用近距/威胁放大；蓝队为敌方
                const isFriendly = !!(
                    combat.versusTeams && e.team === 1
                )
                let cls = "enemy"
                if (!isFriendly) {
                    if (combat.lockTarget === e) {
                        cls = "enemy locked"
                    } else if (dist < 70) {
                        cls = "enemy threat"
                    } else if (dist < 150) {
                        cls = "enemy near"
                    }
                }
                if (combat.versusTeams && e.team === 1) {
                    cls += " team-red"
                } else if (combat.versusTeams && e.team === 2) {
                    cls += " team-blue"
                }
                blips.push({ x: e.pos[0], z: e.pos[2], cls })
            }
            for (const p of combat.pickups) {
                if (p.active) {
                    blips.push({ x: p.pos[0], z: p.pos[2], cls: p.kind })
                }
            }
        }
        const rings = race && race.world ? race.world.rings : null
        if (rings) {
            const nextIndex = race.passedCount
            const activeCount =
                race.world.activeRingCount == null
                    ? rings.length
                    : race.world.activeRingCount
            rings.forEach((ring, i) => {
                // 已通过的环、以及未激活（歼敌关/超出目标数）的环都不显示
                if (ring.passed || i >= activeCount) return
                blips.push({
                    x: ring.x,
                    z: ring.z,
                    cls: i === nextIndex ? "ring-next" : "ring"
                })
            })
        }

        for (let i = 0; i < this.radarBlips.length; i++) {
            const el = this.radarBlips[i]
            const b = blips[i]
            if (!b) {
                el.style.display = "none"
                continue
            }
            el.style.display = "block"
            el.className = `radar-blip ${b.cls}`

            const dx = b.x - px
            const dz = b.z - pz
            const forward = dx * fx + dz * fz
            const right = dx * rx + dz * rz
            let sx = (right / RANGE) * R
            let sy = (-forward / RANGE) * R
            const dist = Math.hypot(sx, sy)
            let edge = false
            if (dist > R) {
                sx = (sx / dist) * R
                sy = (sy / dist) * R
                edge = true
            }
            el.style.transform =
                `translate(-50%, -50%) translate(${sx.toFixed(1)}px, ${sy.toFixed(1)}px)`
            el.classList.toggle("edge", edge)
        }
    }

    /** 座舱底部指针仪表：速度/高度/油门/罗盘 */
    updateGauges(model) {
        const clamp01 = (v) => Math.max(0, Math.min(1, v))
        const speedKmh = model.speed * 3.6
        const speedPct = clamp01(speedKmh / 240)
        if (this.speedNeedle) {
            this.speedNeedle.style.transform =
                `rotate(${-135 + speedPct * 270}deg)`
        }
        if (this.speedGauge) {
            this.speedGauge.textContent = String(Math.round(speedKmh))
        }

        const altitude = model.onGround
            ? 0
            : Math.max(0, model.position[1])
        const altPct = clamp01(altitude / 400)
        if (this.altNeedle) {
            this.altNeedle.style.transform =
                `rotate(${-135 + altPct * 270}deg)`
        }
        if (this.altGauge) {
            this.altGauge.textContent = String(Math.round(altitude))
        }

        const throttlePct = clamp01(model.throttle)
        if (this.thrNeedle) {
            this.thrNeedle.style.transform =
                `rotate(${-135 + throttlePct * 270}deg)`
        }
        if (this.thrGauge) {
            this.thrGauge.textContent = `${Math.round(throttlePct * 100)}%`
        }

        const heading = model.headingDeg
        if (this.compass) {
            this.compass.style.transform = `rotate(${-heading}deg)`
        }
        if (this.hdgGauge) {
            this.hdgGauge.textContent = String(Math.round(heading)).padStart(3, "0")
        }
    }

    /** M14 座舱数字屏 / 绿色 MFD / HUD 环距离 */
    updateCockpitData(model, combat) {
        const speedKmh = model.speed * 3.6
        const altitude = model.onGround
            ? 0
            : Math.max(0, model.position[1])

        if (this.cdAlt) {
            this.cdAlt.textContent =
                String(Math.round(altitude)).padStart(5, "0") + "m"
        }
        if (this.cdHdg) {
            this.cdHdg.textContent = String(
                Math.round(model.headingDeg)
            ).padStart(3, "0")
        }
        if (this.cdSpd) {
            this.cdSpd.textContent =
                String(Math.round(speedKmh)).padStart(3, "0") + "km/h"
        }
        // 近似 G 力：1 + 转弯向心加速度
        const omega = model.yawRate || 0
        const gForce = Math.sqrt(
            1 + Math.pow((model.speed * omega) / 9.8, 2)
        )
        if (this.cdG) this.cdG.textContent = gForce.toFixed(1)
        if (this.cdAlpha) {
            this.cdAlpha.textContent = model.pitch.toFixed(2)
        }
        const fmtPos = (n) =>
            (n >= 0 ? "+" : "-") +
            String(Math.abs(Math.round(n))).padStart(5, "0")
        if (this.cdPos) {
            this.cdPos.textContent =
                `X${fmtPos(model.position[0])} Y${fmtPos(model.position[2])}`
        }

        // 锁定目标距离
        let distText = "--.-km"
        let subText = "NO TARGET"
        let locked = false
        const target = combat && combat.lockTarget
        if (target && target.position) {
            const dx = target.position[0] - model.position[0]
            const dy = target.position[1] - model.position[1]
            const dz = target.position[2] - model.position[2]
            const dist = Math.sqrt(dx * dx + dy * dy + dz * dz)
            distText = (dist / 1000).toFixed(1) + "km"
            subText = "TARGET LOCK"
            locked = true
        }
        if (this.mfdDist) this.mfdDist.textContent = distText
        if (this.mfdSub) {
            this.mfdSub.textContent = subText
            this.mfdSub.classList.toggle("is-lock", locked)
        }
        if (this.hudDist) {
            this.hudDist.textContent = locked ? distText : ""
            this.hudDist.classList.toggle("is-show", locked)
        }

        if (combat) {
            if (this.mfdWave) this.mfdWave.textContent = String(combat.wave ?? 1)
            if (this.mfdRemain) {
                this.mfdRemain.textContent = String(
                    combat.enemiesRemaining ?? 0
                )
            }
            if (this.mfdMissile) {
                this.mfdMissile.textContent = String(combat.missileAmmo ?? 0)
            }
            if (this.mfdHp) {
                this.mfdHp.textContent = String(Math.round(combat.hp ?? 100))
            }
        }
    }

    /**
     * @param {FlightModel} model
     * @param {RaceManager} race
     * @param {string} state ready|racing|finished
     * @param {object|null} nav 导航投影 {sx,sy,front,dist}
     */
    update(model, race, state, nav, combat) {
        if (this.speed) {
            this.speed.textContent = String(Math.round(model.speed * 3.6))
        }
        if (this.altitude) {
            // 地面滑跑时高度表归零（轮子接地）
            const altVal = model.onGround
                ? 0
                : Math.max(0, Math.round(model.position[1]))
            this.altitude.textContent = String(altVal)
        }
        if (this.heading) {
            this.heading.textContent = String(
                Math.round(model.headingDeg)
            ).padStart(3, "0")
        }
        const throttlePct = Math.round(model.throttle * 100)
        if (this.throttle) this.throttle.textContent = throttlePct + "%"
        if (this.throttleBar) {
            this.throttleBar.style.width = throttlePct + "%"
        }

        // 准星与雷达仅在战斗中显示
        const inCombat = state === "racing"
        if (this.crosshair) this.crosshair.classList.toggle("is-show", inCombat)
        if (this.radar) this.radar.classList.toggle("is-show", inCombat)
        if (inCombat) this.updateRadar(model, race, combat)
        this.updateGauges(model)
        this.updateCockpitData(model, combat)

        // 起落架状态胶囊
        if (this.gearStatus) {
            const down = !!model.gearDown
            this.gearStatus.textContent = down ? "起落架 放下" : "起落架 收起"
            this.gearStatus.classList.toggle("is-up", !down)
            // M64 大厅自由飞行也显示起落架状态
            this.gearStatus.classList.toggle(
                "is-show",
                inCombat || state === "ready"
            )
        }

        // 地面滑跑引导
        if (this.groundHint) {
            // M64 大厅自由飞行同样给出滑跑/抬轮引导
            const showGround =
                (inCombat || state === "ready") &&
                model.onGround &&
                !model.crashed
            let hint = ""
            if (showGround) {
                if (model.throttle < 0.3 && model.speed > 20) {
                    hint = "已接地 · 按 S 刹车减速"
                } else if (model.speed >= ROTATE_SPEED) {
                    hint = "速度足够 · 按住 W 拉杆起飞"
                } else {
                    hint = "按住 W 加速，达到抬轮速度后拉杆"
                }
            }
            this.groundHint.textContent = hint
            this.groundHint.classList.toggle("is-show", showGround)
        }

        if (this.time) {
            this.time.textContent = formatTime(race ? race.time : 0)
            // M40 非限时赛显示正向计时，移除倒计时警示态
            if (!this._versusMode) {
                this.time.classList.remove("is-urgent")
            }
        }
        if (this.progressWrap) {
            // 歼敌型 / 限时赛不显示光环进度（歼敌看波次，限时赛看击落目标）
            const hideRings =
                this._versusMode ||
                (race && race.objective === "clear")
            this.progressWrap.style.display = hideRings ? "none" : ""
        }
        if (this.progress && race && race.objective !== "clear") {
            const target = race.targetCount || race.total
            this.progress.textContent = `${race.passedCount}/${target}`
        }
        if (this.combo) {
            // M40 限时赛不穿环，顶部连击改用击杀连击（坠机清零后同步消失）
            const activeCombo = this._versusMode
                ? combat?.combo || 0
                : race?.combo || 0
            if (activeCombo >= 2 && state === "racing") {
                this.combo.textContent = `连击 x${activeCombo}`
                this.combo.classList.add("is-active")
            } else {
                this.combo.textContent = ""
                this.combo.classList.remove("is-active")
            }
        }

        // 坠毁 toast
        if (this.toast) {
            if (model.crashed) {
                const reason = model.crashReason || "坠毁"
                // M40 限时赛坠机提示本次扣时；M46 被击坠追加剩余战机
                let text
                if (this._crashPenalty > 0) {
                    text = `${reason} · 重生扣 ${this._crashPenalty} 秒`
                    if (
                        this._crashShotDown &&
                        this._crashLivesLeft != null
                    ) {
                        text += ` · 剩余战机 ${this._crashLivesLeft}`
                    }
                } else {
                    text = `${reason}，正在重置…`
                }
                if (this._lastToast !== text) {
                    this.toast.textContent = text
                    this._lastToast = text
                }
                this.toast.classList.add("is-visible")
            } else {
                this.toast.classList.remove("is-visible")
                this._lastToast = ""
                this._crashPenalty = 0
                this._crashShotDown = false
                this._crashLivesLeft = null
            }
        }

        this._updateCombat(combat)
        this._updateNav(nav, state)
    }

    _updateCombat(combat) {
        if (!combat) {
            if (this.root) this.root.classList.remove("low-hp")
            return
        }
        // M20：血条按机型 maxHp 计算（M16 后不再固定 100）
        const maxHp = combat.maxHp || 100
        const ratio = Math.max(0, Math.min(1, combat.hp / maxHp))
        if (this.root) {
            this.root.classList.toggle(
                "low-hp",
                combat.hp > 0 && ratio <= 0.3
            )
        }
        if (this.hpBar) {
            this.hpBar.style.width = `${ratio * 100}%`
            this.hpBar.style.background =
                ratio > 0.5
                    ? "linear-gradient(90deg,#16a34a,#4ade80)"
                    : ratio > 0.25
                        ? "linear-gradient(90deg,#d97706,#fbbf24)"
                        : "linear-gradient(90deg,#b91c1c,#ef4444)"
        }
        if (this.hp) this.hp.textContent = String(Math.round(combat.hp))

        // 护盾条
        const shieldMax = combat.shieldMax || 50
        const sr = Math.max(0, Math.min(1, combat.shield / shieldMax))
        if (this.shieldBar) {
            this.shieldBar.style.width = `${sr * 100}%`
        }
        if (this.shieldNum) {
            this.shieldNum.textContent = String(Math.round(combat.shield))
        }

        if (this.score) this.score.textContent = String(combat.score)
        if (this.kills) this.kills.textContent = String(combat.kills)
        if (this.wave) this.wave.textContent = String(combat.wave)
        if (this.remain) {
            this.remain.textContent = String(combat.enemiesRemaining)
        }
        if (this.missiles) this.missiles.textContent = String(combat.missileAmmo)
    }

    /** 拾取补给提示（右下上浮） */
    showPickup(text, color = "#67e8f9") {
        if (!this.pickupToast) return
        this.pickupToast.textContent = text
        this.pickupToast.style.color = color
        this.pickupToast.classList.remove("is-show")
        void this.pickupToast.offsetWidth
        this.pickupToast.classList.add("is-show")
    }

    /** 护盾吸收伤害时的蓝色闪烁 */
    flashShield() {
        if (!this.shieldBar) return
        this.shieldBar.classList.remove("is-hit")
        void this.shieldBar.offsetWidth
        this.shieldBar.classList.add("is-hit")
    }

    /** 波次开始 / 肃清横幅 */
    showWaveBanner(title, sub = "") {
        if (!this.waveBanner) return
        this.wbTitle.textContent = title
        this.wbSub.textContent = sub
        this.waveBanner.classList.remove("is-show")
        void this.waveBanner.offsetWidth
        this.waveBanner.classList.add("is-show")
    }

    /** 击杀飘字：把世界坐标投影到屏幕，上浮淡出 */
    updateFloaters(list, renderer) {
        if (!this.floatEls.length || !renderer) return
        const w = this.root.clientWidth
        const h = this.root.clientHeight
        for (let i = 0; i < this.floatEls.length; i++) {
            const el = this.floatEls[i]
            const f = list[i]
            if (!f) {
                if (el.style.opacity !== "0") el.style.opacity = "0"
                continue
            }
            const [sx, sy] = renderer.project(f.pos[0], f.pos[1], f.pos[2])
            if (sx < -100 || sx > w + 100 || sy < -100 || sy > h + 100) {
                el.style.opacity = "0"
                continue
            }
            const k = Math.max(0, f.life / f.maxLife)
            const rise = (1 - k) * 48
            const scale = 0.85 + 0.35 * k
            el.textContent = f.text
            el.style.color = f.color
            el.style.opacity = String(Math.min(1, k * 1.6))
            el.style.transform =
                `translate(${sx}px, ${sy - rise}px) translate(-50%, -50%) scale(${scale})`
        }
    }

    /** 机炮命中标记；killed 时为金色放大 */
    flashHit(killed = false) {
        if (!this.hitmarker) return
        this.hitmarker.classList.remove("is-hit", "is-kill")
        void this.hitmarker.offsetWidth
        this.hitmarker.classList.add("is-hit")
        if (killed) this.hitmarker.classList.add("is-kill")
    }

    /** 受击方向指示；info 为 null 时隐藏 */
    setDamageDirection(info) {
        if (!this.damageDir) return
        if (!info || !info.front) {
            this.damageDir.classList.remove("is-active")
            return
        }
        const w = this.root.clientWidth
        const h = this.root.clientHeight
        const cx = w / 2
        const cy = h / 2
        const dx = info.sx - cx
        const dy = info.sy - cy
        const ang = Math.atan2(dy, dx)
        const radius = Math.min(w, h) * 0.34
        const x = cx + Math.cos(ang) * radius
        const y = cy + Math.sin(ang) * radius
        this.damageDir.style.transform =
            `translate(${x}px, ${y}px) translate(-50%, -50%) rotate(${ang}rad)`
        this.damageDir.classList.remove("is-active")
        void this.damageDir.offsetWidth
        this.damageDir.classList.add("is-active")
    }

    /** 锁定框投影；lock 为 null 时隐藏 */
    setLock(lock) {
        if (!this.lockBox) return
        if (!lock) {
            this.lockBox.classList.remove("is-visible")
            return
        }
        this.lockBox.classList.add("is-visible")
        this.lockBox.style.transform =
            `translate(${lock.sx}px, ${lock.sy}px) translate(-50%, -50%)`
        if (this.lockDist) {
            this.lockDist.textContent = `${Math.round(lock.dist)}m`
        }
    }

    flashDamage() {
        if (!this.damage) return
        this.damage.classList.remove("is-hit")
        void this.damage.offsetWidth
        this.damage.classList.add("is-hit")
    }

    flashKill(combo = 1, score = 100) {
        if (!this.flash) return
        // 首杀只给动词提示，分数由世界飘字承担；连击时显示倍率
        this.flash.textContent =
            combo >= 2 ? `x${combo} 连击 +${score}` : "击落"
        this.flash.style.color = "#fbbf24"
        this.flash.classList.remove("is-pop")
        void this.flash.offsetWidth
        this.flash.classList.add("is-pop")
    }

    _updateNav(nav, state) {
        if (!this.nav) return
        if (!nav || state !== "racing" || !nav.front) {
            this.nav.classList.remove("is-visible")
            return
        }

        const margin = 72
        const w = this.root.clientWidth
        const h = this.root.clientHeight
        const inside =
            nav.sx > margin &&
            nav.sx < w - margin &&
            nav.sy > margin &&
            nav.sy < h - margin

        this.nav.classList.add("is-visible")
        this.nav.classList.toggle("is-edge", !inside)

        let x = nav.sx
        let y = nav.sy
        if (!inside) {
            x = Math.min(w - margin, Math.max(margin, x))
            y = Math.min(h - margin, Math.max(margin, y))
            const angle =
                (Math.atan2(nav.sy - h / 2, nav.sx - w / 2) * 180) / Math.PI + 90
            this.nav.style.setProperty("--nav-rotate", `${angle}deg`)
        }

        this.nav.style.transform = `translate(${x}px, ${y}px) translate(-50%, -50%)`

        if (this.navDist) {
            this.navDist.textContent = `${Math.round(nav.dist)}m`
        }
    }

    /** 太阳屏幕投影；x/y 为 null 时隐藏 */
    setSun(x, y) {
        if (!this.sun) return
        if (x === null || y === null) {
            this.sun.classList.remove("is-visible")
            return
        }
        this.sun.classList.add("is-visible")
        this.sun.style.transform =
            `translate(${x}px, ${y}px) translate(-50%, -50%)`
    }

    /** 加力暗角强度 0~1 */
    setBoost(v) {
        if (this.vignette) {
            this.vignette.style.opacity = String(Math.max(0, Math.min(1, v)) * 0.9)
        }
    }

    flashRing(combo) {
        if (!this.flash) return
        this.flash.textContent =
            combo >= 2 ? `穿环 x${combo}！` : "穿环！"
        this.flash.style.color = ""
        this.flash.classList.remove("is-pop")
        // 强制重排以重启动画
        void this.flash.offsetWidth
        this.flash.classList.add("is-pop")
    }

    flashCrash() {
        if (!this.flash) return
        this.flash.textContent = "坠毁"
        this.flash.style.color = ""
        this.flash.classList.remove("is-pop")
        void this.flash.offsetWidth
        this.flash.classList.add("is-pop")
    }

    /**
     * M15 机库涂装面板：预设色板 + 6 个自定义颜色 + 随机/恢复。
     * 颜色变化通过 onChange(presetId, colors) 实时推给引擎。
     */
    initLiveryPanel({ presets, fields, current, onChange }) {
        const panel = this.root.querySelector('[data-hud="livery"]')
        if (!panel) return
        this._liveryColors = { ...current.colors }
        this._liveryOnChange = onChange

        const title = document.createElement("div")
        title.className = "lv-title"
        title.innerHTML = "<span>战机涂装</span><em>自动保存</em>"
        panel.appendChild(title)

        const presetRow = document.createElement("div")
        presetRow.className = "lv-presets"
        presets.forEach((p) => {
            const btn = document.createElement("button")
            btn.type = "button"
            btn.className = "lv-preset"
            btn.dataset.id = p.id
            btn.title = p.name
            btn.innerHTML =
                `<span class="lv-dot" style="background:linear-gradient(135deg,${p.colors.side},${p.colors.wingRoot} 55%,${p.colors.wingTip})"></span>` +
                `<span class="lv-name">${p.name}</span>`
            btn.addEventListener("click", () => {
                this._liveryColors = { ...p.colors }
                this._syncLiveryInputs()
                this._syncLiveryActive(p.id)
                this._liveryOnChange(p.id, p.colors)
            })
            presetRow.appendChild(btn)
        })
        panel.appendChild(presetRow)

        const customRow = document.createElement("div")
        customRow.className = "lv-custom"
        fields.forEach((f) => {
            const lab = document.createElement("label")
            lab.className = "lv-field"
            const span = document.createElement("span")
            span.textContent = f.label
            const input = document.createElement("input")
            input.type = "color"
            input.dataset.key = f.key
            input.value = this._liveryColors[f.key]
            input.addEventListener("input", () => {
                this._liveryColors = {
                    ...this._liveryColors,
                    [f.key]: input.value
                }
                this._syncLiveryActive("custom")
                this._liveryOnChange("custom", this._liveryColors)
            })
            lab.appendChild(span)
            lab.appendChild(input)
            customRow.appendChild(lab)
        })
        panel.appendChild(customRow)

        const actions = document.createElement("div")
        actions.className = "lv-actions"

        const randBtn = document.createElement("button")
        randBtn.type = "button"
        randBtn.className = "lv-btn"
        randBtn.textContent = "随机涂装"
        randBtn.addEventListener("click", () => {
            const c = randomLivery()
            this._liveryColors = c
            this._syncLiveryInputs()
            this._syncLiveryActive("custom")
            this._liveryOnChange("custom", c)
        })

        const resetBtn = document.createElement("button")
        resetBtn.type = "button"
        resetBtn.className = "lv-btn lv-btn-ghost"
        resetBtn.textContent = "恢复默认"
        resetBtn.addEventListener("click", () => {
            const c = { ...DEFAULT_LIVERY.colors }
            this._liveryColors = c
            this._syncLiveryInputs()
            this._syncLiveryActive(DEFAULT_LIVERY.id)
            this._liveryOnChange(DEFAULT_LIVERY.id, c)
        })

        actions.appendChild(randBtn)
        actions.appendChild(resetBtn)
        panel.appendChild(actions)

        // M63o：涂装编辑态（遮罩通透 / 隐藏飞行 HUD / 右侧抽屉）改由
        // initMenuTabs 在涂装 Tab 激活时常驻驱动，不再用 mouseenter/focusin
        // 切换。此前鼠标在预设卡片与取色器之间移动时会反复切换
        // backdrop-filter，WebGL 画布随之重合成，表现为整块区域闪烁。

        this._syncLiveryActive(current.presetId)
    }

    _syncLiveryInputs() {
        this.root
            .querySelectorAll('.lv-field input[type="color"]')
            .forEach((input) => {
                const v = this._liveryColors[input.dataset.key]
                if (v) input.value = v
            })
    }

    _syncLiveryActive(id) {
        this.root.querySelectorAll(".lv-preset").forEach((b) => {
            b.classList.toggle("is-active", b.dataset.id === id)
        })
    }

    /** 开始遮罩顶部 Tab：任务 / 机库 / 涂装 / 排行 / 设置 */
    initMenuTabs() {
        this._menuTabs = Array.from(
            this.root.querySelectorAll(".menu-tabs [data-tab]")
        )
        this._menuPanes = Array.from(
            this.root.querySelectorAll(".menu-pane")
        )
        if (!this._menuTabs.length || !this._menuPanes.length) return

        this._menuTabs.forEach((tab) => {
            tab.addEventListener("click", () =>
                this._activateTab(tab.dataset.tab)
            )
        })

        this._syncMenuEditing()
    }

    /** 切换任务/机库/涂装/排行/设置面板（顶部 Tab 与左侧 rail 共用）。 */
    _activateTab(name) {
        if (!this._menuTabs || !this._menuPanes) return
        this._menuTabs.forEach((t) =>
            t.classList.toggle("is-active", t.dataset.tab === name)
        )
        this._menuPanes.forEach((p) =>
            p.classList.toggle("is-active", p.dataset.pane === name)
        )
        if (this.lobbyRailBtns) {
            this.lobbyRailBtns.forEach((b) =>
                b.classList.toggle(
                    "is-active",
                    b.dataset.lobbyTab === name
                )
            )
        }
        this._syncMenuEditing()
    }

    // M63o：涂装 Tab 激活时给开始遮罩加 is-editing（常驻通透 + 右侧
    // 抽屉 + 隐藏飞行 HUD）。由 Tab 状态驱动，避免 hover/focus 反复
    // 切换 backdrop-filter 造成的 WebGL 合成闪烁。
    _syncMenuEditing() {
        const active = this._menuTabs?.find((t) =>
            t.classList.contains("is-active")
        )
        if (this.ready) {
            this.ready.classList.toggle(
                "is-editing",
                !!active && active.dataset.tab === "livery"
            )
        }
    }

    /**
     * M64 大厅交互：左侧 rail 打开右侧抽屉、底部主 CTA 开始任务、
     * 等待遮罩取消。onPanelChange(open) 用于引擎在抽屉打开时关闭鼠标摇杆。
     */
    initLobby({ onStart, onCancel, onPanelChange } = {}) {
        this._onLobbyStart = onStart || null
        this._onLobbyCancel = onCancel || null
        this._onLobbyPanelChange = onPanelChange || null

        this.lobbyRailBtns?.forEach((btn) => {
            btn.addEventListener("click", () => {
                const name = btn.dataset.lobbyTab
                this._activateTab(name)
                this.setLobbyPanelOpen(true)
            })
        })
        this.lobbyCloseBtn?.addEventListener("click", () =>
            this.setLobbyPanelOpen(false)
        )
        this.lobbyScrim?.addEventListener("click", () =>
            this.setLobbyPanelOpen(false)
        )
        this.lobbyStartBtn?.addEventListener("click", () =>
            this._onLobbyStart?.()
        )
        this.matchCancelBtn?.addEventListener("click", () =>
            this._onLobbyCancel?.()
        )
    }

    /** 打开/关闭右侧功能抽屉。 */
    setLobbyPanelOpen(open) {
        this._lobbyOpen = !!open
        if (this.ready) {
            this.ready.classList.toggle("is-drawer-open", this._lobbyOpen)
        }
        this._onLobbyPanelChange?.(this._lobbyOpen)
    }

    /** 大厅模式：隐藏战斗 HUD、显示四周悬浮 UI；关闭抽屉与等待层。 */
    setLobbyMode(on) {
        this.root.classList.toggle("lobby-mode", !!on)
        if (on) {
            this.setLobbyPanelOpen(false)
            this.hideMatchmaking()
        }
    }

    /** 更新底部 CTA 的关卡名与副文案。 */
    setLobbyLevel(name, sub) {
        const label = name || "自由飞行"
        if (this.lobbyLevel) this.lobbyLevel.textContent = label
        if (this.lobbyStartSub) {
            this.lobbyStartSub.textContent = sub || label
        }
    }

    setLobbyAircraft(name) {
        if (this.lobbyAircraftName) {
            this.lobbyAircraftName.textContent = name || "—"
        }
    }

    showMatchmaking(levelName) {
        if (this.matchmaking) {
            this.matchmaking.classList.remove("is-hidden")
        }
        if (this.matchLevel) {
            this.matchLevel.textContent = levelName
                ? `目标 · ${levelName}`
                : "自由飞行"
        }
        this.setMatchProgress(0)
    }

    hideMatchmaking() {
        if (this.matchmaking) this.matchmaking.classList.add("is-hidden")
    }

    setMatchProgress(p) {
        if (this.matchProgress) {
            const v = Math.max(0, Math.min(1, p || 0))
            this.matchProgress.style.width = `${Math.round(v * 100)}%`
        }
    }

    /** M16 机库选机卡片 */
    initHangar({ aircraft, selectedId, onSelect }) {
        const wrap = this.root.querySelector('[data-hud="hangar"]')
        if (!wrap) return
        wrap.innerHTML = ""

        const statDefs = [
            ["speed", "速度"],
            ["agility", "机动"],
            ["firepower", "火力"],
            ["armor", "装甲"]
        ]

        aircraft.forEach((ac) => {
            const card = document.createElement("button")
            card.type = "button"
            card.className = "hangar-card"
            if (ac.id === selectedId) card.classList.add("is-selected")
            card.dataset.id = ac.id

            const bars = statDefs
                .map(
                    ([key, label]) => `
                    <div class="hc-stat">
                        <span class="hc-label">${label}</span>
                        <div class="hc-track">
                            <i style="width:${ac.stats[key]}%;background:${ac.accent}"></i>
                        </div>
                    </div>`
                )
                .join("")

            card.innerHTML = `
                <div class="hc-top">
                    <span class="hc-badge" style="--accent:${ac.accent}">${ac.en}</span>
                    ${
                        ac.id === selectedId
                            ? '<span class="hc-check">已装备</span>'
                            : ""
                    }
                </div>
                <div class="hc-name">${ac.name}</div>
                <p class="hc-desc">${ac.desc}</p>
                <div class="hc-stats">${bars}</div>
                <div class="hc-meta">
                    <span>极速 ${Math.round(ac.perf.maxSpeed * 3.6)} km/h</span>
                    <span>装甲 ${ac.combat.hp}</span>
                    <span>导弹 ${ac.combat.missileAmmo}/${ac.combat.missileMax}</span>
                </div>`

            card.addEventListener("click", () => {
                wrap
                    .querySelectorAll(".hangar-card")
                    .forEach((c) => c.classList.remove("is-selected"))
                card.classList.add("is-selected")
                wrap.querySelectorAll(".hc-check").forEach((e) => e.remove())
                const check = document.createElement("span")
                check.className = "hc-check"
                check.textContent = "已装备"
                card.querySelector(".hc-top").appendChild(check)
                onSelect && onSelect(ac.id)
            })

            wrap.appendChild(card)
        })
    }

    /** M63c 蓝图编辑器入口（静态骨架；打开动作由 FlightEngine 注入） */
    initEditorEntry({ onOpen } = {}) {
        const btn = this.root.querySelector('[data-hud="editor-open"]')
        if (!btn || btn.dataset.bound === "1") return
        btn.dataset.bound = "1"
        btn.addEventListener("click", () => {
            if (typeof onOpen === "function") onOpen()
        })
    }

    /**
     * M63c 机库“我的蓝图”只读卡片。
     * @param {Array<{id:string,name:string,parts:number,updatedAt:number,missingCount:number,requiredTotal:number}>} items
     * @param {{onOpen?:Function}} [options]
     */
    renderHangarBlueprints(items = [], { onOpen, onExport } = {}) {
        const section = this.root.querySelector(
            '[data-hud="hangar-blueprints"]'
        )
        const grid = this.root.querySelector('[data-hud="hangar-bp-grid"]')
        if (!section || !grid) return

        if (!items.length) {
            section.hidden = true
            grid.innerHTML = ""
            return
        }

        const formatBpTime = (ts) => {
            const d = new Date(ts)
            if (Number.isNaN(d.getTime())) return ""
            const p = (n) => String(n).padStart(2, "0")
            return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(
                d.getMinutes()
            )}`
        }

        grid.innerHTML = items
            .map((bp) => {
                const missing = Number.isFinite(bp.missingCount)
                    ? bp.missingCount
                    : 0
                const total = Number.isFinite(bp.requiredTotal)
                    ? bp.requiredTotal
                    : 0
                const reqText = total
                    ? missing > 0
                        ? `必需部件缺 ${missing}/${total}`
                        : `必需部件 ${total}/${total} 已齐`
                    : ""
                const reqClass = missing > 0 ? "is-missing" : "is-ok"
                return `
                <div role="button" tabindex="0" class="hbp-card" data-bp-id="${escapeHtml(
                    bp.id
                )}">
                    <div class="hbp-top">
                        <span class="hbp-name">${escapeHtml(bp.name)}</span>
                        <span class="hbp-ops">
                            <button type="button" class="hbp-icon-btn"
                                    data-bp-export title="导出蓝图 JSON"
                                    aria-label="导出蓝图 JSON">
                                <svg viewBox="0 0 24 24" width="14" height="14"
                                     fill="none" stroke="currentColor" stroke-width="2"
                                     stroke-linecap="round" stroke-linejoin="round">
                                    <path d="M12 3v12"></path>
                                    <path d="m7 11 5 5 5-5"></path>
                                    <path d="M5 21h14"></path>
                                </svg>
                            </button>
                            <span class="hbp-edit">编辑</span>
                        </span>
                    </div>
                    <div class="hbp-meta">
                        <span>${bp.parts || 0} 部件</span>
                        <span>${formatBpTime(bp.updatedAt)}</span>
                    </div>
                    ${
                        reqText
                            ? `<div class="hbp-req ${reqClass}">${reqText}</div>`
                            : ""
                    }
                </div>`
            })
            .join("")

        grid.querySelectorAll(".hbp-card").forEach((card) => {
            const openCard = () => {
                if (typeof onOpen === "function") {
                    onOpen(card.dataset.bpId)
                }
            }
            card.addEventListener("click", (e) => {
                // 导出按钮独立处理，不触发“进入编辑器”
                if (e.target.closest("[data-bp-export]")) {
                    e.stopPropagation()
                    if (typeof onExport === "function") {
                        onExport(card.dataset.bpId)
                    }
                    return
                }
                openCard()
            })
            // 卡片本身可聚焦，支持 Enter / Space 进入；导出按钮的键盘事件不拦截
            card.addEventListener("keydown", (e) => {
                if (e.target.closest("[data-bp-export]")) return
                if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault()
                    openCard()
                }
            })
        })

        section.hidden = false
    }

    /** M17 设置中心 */
    initSettings({ settings, onChange, onReset }) {
        const wrap = this.root.querySelector('[data-hud="settings"]')
        if (!wrap) return
        wrap.innerHTML = ""

        const row = (label, control, hint) => {
            const r = document.createElement("div")
            r.className = "set-row"
            const left = document.createElement("div")
            left.className = "set-label"
            left.innerHTML = `<span>${label}</span>${
                hint ? `<em>${hint}</em>` : ""
            }`
            r.appendChild(left)
            r.appendChild(control)
            return r
        }

        // 飞行员昵称（M30）：排行榜 / 留言 / 成绩中展示
        const nameInput = document.createElement("input")
        nameInput.type = "text"
        nameInput.maxLength = 12
        nameInput.className = "set-text-input"
        nameInput.value = api.ensurePlayer().name || ""
        nameInput.placeholder = "1–12 个字符"
        const nameSave = document.createElement("button")
        nameSave.type = "button"
        nameSave.className = "set-name-save"
        nameSave.textContent = "保存"
        const nameRow = document.createElement("div")
        nameRow.className = "set-name-row"
        nameRow.appendChild(nameInput)
        nameRow.appendChild(nameSave)
        const saveSettingsName = () => {
            const v = nameInput.value.trim()
            if (!v) {
                this.showToast("昵称不能为空")
                nameInput.focus()
                return
            }
            nameSave.disabled = true
            api.setName(v)
                .then(() => {
                    this.showToast("昵称已保存")
                    this._syncRankName(v)
                })
                .catch(() => this.showToast("昵称已在本机保存"))
                .finally(() => {
                    nameSave.disabled = false
                    nameInput.blur()
                })
        }
        nameSave.addEventListener("click", saveSettingsName)
        nameInput.addEventListener("keydown", (e) => {
            if (e.key === "Enter") saveSettingsName()
        })
        wrap.appendChild(row("飞行员昵称", nameRow, "排行榜、留言板与对战成绩中展示"))

        // M35 鼠标操纵飞机（默认开，自绘摇杆光标）
        const mouseSwitch = this._makeSwitch(
            settings.mouseFlight,
            (on) => onChange({ mouseFlight: on })
        )
        wrap.appendChild(
            row(
                "鼠标操纵飞机",
                mouseSwitch,
                "移动鼠标控制俯仰/横滚（屏幕显示摇杆），左键机炮；右键拖拽环视，也可按 M 切换"
            )
        )

        // 音量
        const vol = document.createElement("input")
        vol.type = "range"
        vol.min = "0"
        vol.max = "100"
        vol.value = String(Math.round(settings.volume * 100))
        vol.className = "set-range"
        const volVal = document.createElement("b")
        volVal.className = "set-val"
        volVal.textContent = `${vol.value}%`
        vol.addEventListener("input", () => {
            volVal.textContent = `${vol.value}%`
            onChange({ volume: Number(vol.value) / 100 })
        })
        const volWrap = document.createElement("div")
        volWrap.className = "set-range-wrap"
        volWrap.appendChild(vol)
        volWrap.appendChild(volVal)
        wrap.appendChild(row("主音量", volWrap, "引擎与音效总音量"))

        // 画质
        const quality = document.createElement("select")
        quality.className = "set-select"
        ;[
            ["low", "低（流畅）"],
            ["medium", "中（均衡）"],
            ["high", "高（精细）"]
        ].forEach(([v, t]) => {
            const o = document.createElement("option")
            o.value = v
            o.textContent = t
            if (settings.quality === v) o.selected = true
            quality.appendChild(o)
        })
        quality.addEventListener("change", () => {
            onChange({ quality: quality.value })
            this.showToast("画质将在刷新页面后完全生效")
        })
        wrap.appendChild(row("画质档位", quality, "影响渲染分辨率，刷新后生效"))

        // 阴影
        const shadowSwitch = this._makeSwitch(settings.shadows, (on) =>
            onChange({ shadows: on })
        )
        wrap.appendChild(row("地面阴影", shadowSwitch, "关闭可提升低端设备帧率"))

        // 粒子
        const fxSwitch = this._makeSwitch(settings.particles, (on) =>
            onChange({ particles: on })
        )
        wrap.appendChild(row("爆炸粒子", fxSwitch, "关闭后爆炸仅保留伤害与音效"))

        // 按键说明
        const keys = document.createElement("div")
        keys.className = "set-keys"
        keys.innerHTML = `
            <div><b>W/S</b> 俯仰 / 地面加速刹车</div>
            <div><b>A/D</b> 横滚 / 地面方向舵</div>
            <div><b>Q/E</b> 偏航</div>
            <div><b>Shift</b> 加力</div>
            <div><b>Space/J</b> 机炮</div>
            <div><b>F</b> 导弹</div>
            <div><b>G</b> 起落架</div>
            <div><b>C</b> 切换视角</div>
            <div><b>R</b> 重置飞机</div>
            <div><b>鼠标移动</b> 俯仰 / 横滚（开启鼠标飞行后）</div>
            <div><b>左键</b> 机炮 · <b>右键拖拽</b> 环视视角</div>
            <div><b>M</b> 鼠标飞行开关</div>
        `
        wrap.appendChild(row("操作说明", keys))

        // 重置存档
        const resetBtn = document.createElement("button")
        resetBtn.type = "button"
        resetBtn.className = "set-danger"
        resetBtn.textContent = "清空全部本地存档"
        resetBtn.addEventListener("click", () => {
            if (
                window.confirm(
                    "将清空涂装、选机、最佳成绩与设置，且不可恢复。确定继续？"
                )
            ) {
                onReset && onReset()
            }
        })
        wrap.appendChild(resetBtn)
    }

    _makeSwitch(checked, onChange) {
        const label = document.createElement("label")
        label.className = "set-switch"
        const input = document.createElement("input")
        input.type = "checkbox"
        input.checked = !!checked
        const slider = document.createElement("span")
        slider.className = "set-slider"
        input.addEventListener("change", () => onChange(input.checked))
        label.appendChild(input)
        label.appendChild(slider)
        return label
    }

    /** 屏幕中央轻提示（如切换机型、画质提示） */
    showToast(text) {
        const el = this.centerToast
        if (!el) return
        el.textContent = text
        el.classList.remove("is-show")
        // 强制重排以重启动画
        void el.offsetWidth
        el.classList.add("is-show")
        clearTimeout(this._toastTimer)
        this._toastTimer = setTimeout(() => {
            el.classList.remove("is-show")
        }, 1800)
    }

    showReady() {
        if (this.ready) this.ready.classList.remove("is-hidden")
        if (this.result) this.result.classList.add("is-hidden")
        if (this.pause) this.pause.classList.add("is-hidden")
        // M64 回到大厅：恢复四周悬浮 UI、隐藏战斗 HUD 与等待层
        this.setLobbyMode(true)
    }

    hideReady() {
        if (this.ready) this.ready.classList.add("is-hidden")
        this.setLobbyMode(false)
    }

    showResult(result) {
        if (!this.result) return
        if (this.resultTime) {
            this.resultTime.textContent = formatTime(result.time)
        }
        if (this.resultBest) {
            this.resultBest.textContent = formatTime(result.best)
        }
        if (this.resultBestLabel) {
            this.resultBestLabel.textContent = "最佳成绩"
        }
        if (this.resultCombo) {
            this.resultCombo.textContent = `x${result.maxCombo}`
        }
        if (this.resultNewBest) {
            this.resultNewBest.textContent = result.isBest
                ? "新纪录！"
                : ""
        }
        if (this.resultPilot) {
            const p = api.ensurePlayer()
            this.resultPilot.textContent = p.name ? `飞行员 ${p.name}` : ""
        }
        // M41 最佳击落行仅限时赛显示，普通关卡/自由飞行结算隐藏
        if (this.versusBestRow) this.versusBestRow.hidden = true
        // M44 阵营比分行同样仅限时赛显示
        if (this.versusTeamRow) this.versusTeamRow.hidden = true
        this.result.classList.remove("is-hidden")
    }

    hideResult() {
        if (this.result) this.result.classList.add("is-hidden")
    }

    // M52 暂停菜单显隐
    showPause() {
        if (this.pause) this.pause.classList.remove("is-hidden")
    }

    hidePause() {
        if (this.pause) this.pause.classList.add("is-hidden")
    }

    /** M30 首次进入的昵称引导 */
    initNameGate() {
        if (!this.nameGate || this._nameGateInited) return
        this._nameGateInited = true

        const submit = () => {
            const name = (this.nameInput.value || "").trim()
            if (!name) {
                this._setNameTip("昵称不能为空")
                this.nameInput.focus()
                return
            }
            this.nameConfirm.disabled = true
            api.setName(name)
                .then(() => {
                    this._setNameTip("")
                    this._hideNameGate()
                    this._syncRankName(name)
                    this.showToast("昵称已保存，开始飞行吧")
                })
                .catch(() => {
                    // 离线时 ApiClient 已本地保存，不阻塞进入
                    this._hideNameGate()
                    this._syncRankName(name)
                })
                .finally(() => {
                    this.nameConfirm.disabled = false
                })
        }

        this.nameConfirm.addEventListener("click", submit)
        this.nameInput.addEventListener("keydown", (e) => {
            if (e.key === "Enter") submit()
        })
        this.nameSkip.addEventListener("click", () => {
            api.skipOnboarding?.()
            this._hideNameGate()
        })
    }

    _setNameTip(text) {
        if (this.nameTip) this.nameTip.textContent = text || ""
    }

    _showNameGate() {
        if (!this.nameGate) return
        this.nameGate.classList.remove("is-hidden")
        setTimeout(() => this.nameInput?.focus(), 60)
    }

    _hideNameGate() {
        if (this.nameGate) this.nameGate.classList.add("is-hidden")
    }

    /** 首次启动且未设置昵称时弹出引导 */
    maybeShowNameGate() {
        if (!this.nameGate) return
        if (api.needsOnboarding?.()) {
            api.ensurePlayer()
            // 不预填随机名，引导用户主动输入；占位提示已说明
            if (this.nameInput) this.nameInput.value = ""
            this._setNameTip("")
            this._showNameGate()
        }
    }

    /** 昵称变更后同步排行榜面板的输入框（若已初始化） */
    _syncRankName(name) {
        if (this._rkName && name) this._rkName.value = name
    }

    /** M24 排行榜 + 玩家留言板（服务端持久化，离线降级） */
    initRankPanel() {
        const wrap = this.rankPanel
        if (!wrap || this._rankInited) return
        this._rankInited = true
        const player = api.ensurePlayer()

        wrap.innerHTML = `
            <div class="rk-idbar">
                <span class="rk-conn" data-rk="conn"><i></i><em>连接中</em></span>
                <input class="rk-name" data-rk="name" maxlength="12"
                    value="${escapeHtml(player.name)}" placeholder="你的昵称">
                <button type="button" class="rk-save" data-rk="save">保存</button>
                <span class="rk-savetip" data-rk="savetip"></span>
            </div>
            <div class="rk-filters" data-rk="filters"></div>
            <div class="rk-modes" data-rk="modes"></div>
            <div class="rk-board" data-rk="board">
                <div class="rk-loading">正在加载排行榜…</div>
            </div>
            <div class="rk-chat">
                <div class="rk-chat-title">飞行员留言板<span>所有玩家可见</span></div>
                <div class="rk-msgs" data-rk="msgs"></div>
                <div class="rk-inputrow">
                    <input class="rk-msg-input" data-rk="msg" maxlength="120"
                        placeholder="和其他飞行员说点什么…（回车发送）">
                    <button type="button" class="rk-send" data-rk="send">发送</button>
                </div>
            </div>`

        this._rkName = wrap.querySelector('[data-rk="name"]')
        this._rkSave = wrap.querySelector('[data-rk="save"]')
        this._rkTip = wrap.querySelector('[data-rk="savetip"]')
        this._rkConn = wrap.querySelector('[data-rk="conn"]')
        this._rkFilters = wrap.querySelector('[data-rk="filters"]')
        this._rkModes = wrap.querySelector('[data-rk="modes"]')
        this._rkBoard = wrap.querySelector('[data-rk="board"]')
        this._rkMsgs = wrap.querySelector('[data-rk="msgs"]')
        this._rkMsgInput = wrap.querySelector('[data-rk="msg"]')
        this._rkSend = wrap.querySelector('[data-rk="send"]')

        this._paintRankFilters()
        this._paintRankModes()
        this._bindRankEvents()
        this._setConn(null)

        const rankTab = this.root.querySelector('.mtab[data-tab="rank"]')
        rankTab?.addEventListener("click", () => this._enterRank())
        this.root.querySelectorAll(".mtab").forEach((t) => {
            if (t.dataset.tab !== "rank") {
                t.addEventListener("click", () => this._leaveRank())
            }
        })
    }

    _paintRankFilters() {
        const levels = getAllLevels()
        const chips = [
            { id: "all", name: "总榜" },
            ...levels.map((l) => ({
                id: l.id,
                name: l.free ? "自由飞行" : l.name
            }))
        ]
        this._rkFilters.innerHTML = chips
            .map(
                (c) => `
                <button type="button"
                    class="rk-chip${c.id === this._rankLevel ? " is-active" : ""}"
                    data-level="${escapeHtml(c.id)}">${escapeHtml(c.name)}</button>`
            )
            .join("")
        this._rkFilters.querySelectorAll(".rk-chip").forEach((b) => {
            b.addEventListener("click", () => {
                this._rankLevel = b.dataset.level
                this._rkFilters
                    .querySelectorAll(".rk-chip")
                    .forEach((x) => x.classList.toggle("is-active", x === b))
                this._loadBoard()
            })
        })
    }

    /** M42 模式筛选：全部 / 单人 / 合作 / 限时击落 */
    _paintRankModes() {
        const wrap = this._rkModes
        if (!wrap) return
        const modes = [
            { id: "all", name: "全部模式" },
            { id: "solo", name: "单人任务" },
            { id: "coop", name: "合作僚机" },
            { id: "versus", name: "限时击落" }
        ]
        wrap.innerHTML = modes
            .map(
                (m) => `
                <button type="button"
                    class="rk-chip rk-mode-chip${
                        m.id === this._rankMode ? " is-active" : ""
                    }"
                    data-mode="${escapeHtml(m.id)}">${escapeHtml(m.name)}</button>`
            )
            .join("")
        wrap.querySelectorAll(".rk-mode-chip").forEach((b) => {
            b.addEventListener("click", () => {
                this._rankMode = b.dataset.mode
                wrap.querySelectorAll(".rk-mode-chip").forEach((x) =>
                    x.classList.toggle("is-active", x === b)
                )
                this._loadBoard()
            })
        })
    }

    _bindRankEvents() {
        const saveName = () => {
            const name = this._rkName.value.trim()
            if (!name) {
                this._rkTip.textContent = "昵称不能为空"
                return
            }
            this._rkSave.disabled = true
            api.setName(name)
                .then(() => {
                    this._rkTip.textContent = "已保存"
                    this._setConn(true)
                    setTimeout(() => {
                        if (this._rkTip.textContent === "已保存") {
                            this._rkTip.textContent = ""
                        }
                    }, 2000)
                })
                .catch(() => {
                    this._rkTip.textContent = "昵称已在本机保存"
                })
                .finally(() => {
                    this._rkSave.disabled = false
                    this._rkName.blur()
                })
        }
        this._rkSave.addEventListener("click", saveName)
        this._rkName.addEventListener("keydown", (e) => {
            if (e.key === "Enter") saveName()
        })

        const sendMsg = () => {
            const content = this._rkMsgInput.value.trim()
            if (!content || this._rkSend.disabled) return
            this._rkSend.disabled = true
            api.postMessage(content)
                .then(() => {
                    this._rkMsgInput.value = ""
                    return this._loadMessages()
                })
                .catch(() => {
                    this._rkMsgInput.placeholder = "发送失败，请确认服务器已启动"
                })
                .finally(() => {
                    this._rkSend.disabled = false
                })
        }
        this._rkSend.addEventListener("click", sendMsg)
        this._rkMsgInput.addEventListener("keydown", (e) => {
            if (e.key === "Enter") sendMsg()
        })
    }

    _setConn(online) {
        if (!this._rkConn) return
        this._rkConn.classList.toggle("is-off", online === false)
        const em = this._rkConn.querySelector("em")
        if (em) {
            em.textContent =
                online === true ? "已连接" : online === false ? "离线·仅本机" : "连接中"
        }
    }

    _enterRank() {
        this._loadBoard()
        this._loadMessages()
        this._leaveRank()
        this._rankPoll = setInterval(() => {
            this._loadBoard(true)
            this._loadMessages(true)
        }, 5000)
    }

    _leaveRank() {
        if (this._rankPoll) {
            clearInterval(this._rankPoll)
            this._rankPoll = 0
        }
    }

    _fmtDuration(sec) {
        const s = Math.max(0, Math.round(Number(sec) || 0))
        const m = Math.floor(s / 60)
        const r = s % 60
        return `${m}:${String(r).padStart(2, "0")}`
    }

    _loadBoard(silent) {
        if (!silent) {
            this._rkBoard.innerHTML =
                '<div class="rk-loading">正在加载排行榜…</div>'
        }
        // M47 限时击落：跨局战绩榜（胜/负/平、胜率、场均、助攻）；
        // versus 均在 free 关卡，隐藏关卡筛选避免误选空榜
        if (this._rankMode === "versus") {
            if (this._rkFilters) this._rkFilters.style.display = "none"
            api.versusBoard(this._rankLevel)
                .then((data) => {
                    this._setConn(true)
                    this._renderVersusBoard(data.board || [])
                })
                .catch(() => {
                    this._setConn(false)
                    if (!silent) {
                        this._rkBoard.innerHTML =
                            '<div class="rk-offline">无法连接服务器，战绩暂时无法上传。<br>请确认 oipage-cli serve 正在运行。</div>'
                    }
                })
            return
        }
        if (this._rkFilters) this._rkFilters.style.display = ""
        api.leaderboard(this._rankLevel, this._rankMode)
            .then((data) => {
                this._setConn(true)
                this._renderBoard(data.board || [])
            })
            .catch(() => {
                this._setConn(false)
                if (!silent) {
                    this._rkBoard.innerHTML =
                        '<div class="rk-offline">无法连接服务器，成绩暂时无法上传。<br>请确认 oipage-cli serve 正在运行。</div>'
                }
            })
    }

    /** M47 限时击落跨局战绩榜 */
    _renderVersusBoard(list) {
        if (this._rkBoard) {
            this._rkBoard.classList.remove("is-versus")
            this._rkBoard.classList.add("is-versus-stats")
        }
        if (!list.length) {
            this._rkBoard.innerHTML =
                '<div class="rk-empty">暂无对战记录，完成一局限时击落赛后上榜</div>'
            return
        }
        const rows = list
            .map((b, i) => {
                const medal =
                    i === 0
                        ? "gold"
                        : i === 1
                            ? "silver"
                            : i === 2
                                ? "bronze"
                                : ""
                const winRate =
                    b.winRate == null ? "—" : `${b.winRate}%`
                const wrClass =
                    b.winRate == null
                        ? ""
                        : b.winRate >= 50
                            ? "is-win"
                            : "is-lose"
                return `
                <div class="rk-row${medal ? ` rk-medal-${medal}` : ""}">
                    <span class="rk-pos">${i + 1}</span>
                    <span class="rk-pilot">${escapeHtml(b.name || "飞行员")}
                        <em class="rk-games">${b.games || 0} 场</em>
                    </span>
                    <span class="rk-record">
                        <b class="rk-w">${b.wins || 0}</b><i>·</i><b class="rk-l">${b.losses || 0}</b><i>·</i><b class="rk-d">${b.draws || 0}</b>
                    </span>
                    <span class="rk-winrate ${wrClass}">${winRate}</span>
                    <span class="rk-avg">${Number(b.avgKills || 0).toFixed(1)}</span>
                    <span class="rk-assist">${b.assists || 0}</span>
                </div>`
            })
            .join("")
        this._rkBoard.innerHTML = `
            <div class="rk-head">
                <span>排名</span><span>飞行员</span><span>胜·负·平</span>
                <span>胜率</span><span>场均击落</span><span>助攻</span>
            </div>${rows}`
    }

    _renderBoard(list) {
        // M42 限时赛的 stars 是胜负标记而非关卡星级，该模式下隐藏星级列
        const isVersus = this._rankMode === "versus"
        if (this._rkBoard) {
            this._rkBoard.classList.toggle("is-versus", isVersus)
            // M47 战绩榜使用独立网格，切回单局榜时移除
            this._rkBoard.classList.remove("is-versus-stats")
        }
        if (!list.length) {
            this._rkBoard.innerHTML =
                '<div class="rk-empty">暂无成绩，完成一局后自动上榜</div>'
            return
        }
        const diffName = {
            recruit: "新兵",
            normal: "标准",
            veteran: "老兵",
            ace: "王牌"
        }
        const rows = list
            .map((b, i) => {
                const medal =
                    i === 0 ? "gold" : i === 1 ? "silver" : i === 2 ? "bronze" : ""
                const stars =
                    "★".repeat(b.stars || 0) +
                    "☆".repeat(Math.max(0, 3 - (b.stars || 0)))
                const diff = diffName[b.difficulty] || ""
                return `
                <div class="rk-row${medal ? ` rk-medal-${medal}` : ""}">
                    <span class="rk-pos">${i + 1}</span>
                    <span class="rk-pilot">${escapeHtml(b.name || "飞行员")}
                        ${diff ? `<em class="rk-diff">${diff}</em>` : ""}
                    </span>
                    <span class="rk-score">${Number(b.score || 0).toLocaleString()}</span>
                    <span class="rk-kills">${Number(b.kills || 0)}</span>
                    <span class="rk-time">${this._fmtDuration(b.time)}</span>
                    <span class="rk-stars">${stars}</span>
                </div>`
            })
            .join("")
        this._rkBoard.innerHTML = `
            <div class="rk-head">
                <span>排名</span><span>飞行员</span><span>分数</span>
                <span>击落</span><span>用时</span>
                <span class="rk-stars-head">星级</span>
            </div>${rows}`
    }

    _loadMessages(silent) {
        return api
            .messages()
            .then((data) => {
                this._setConn(true)
                this._renderMessages(data.messages || [])
            })
            .catch(() => {
                this._setConn(false)
                if (!silent && this._rkMsgs) {
                    this._rkMsgs.innerHTML =
                        '<div class="rk-no-msg">留言板暂不可用</div>'
                }
            })
    }

    _renderMessages(list) {
        if (!this._rkMsgs) return
        if (!list.length) {
            this._rkMsgs.innerHTML =
                '<div class="rk-no-msg">还没有留言，来抢沙发～</div>'
            return
        }
        this._rkMsgs.innerHTML = list
            .map(
                (m) => `
            <div class="rk-msg">
                <div class="rk-msg-meta">
                    <b>${escapeHtml(m.name || "飞行员")}</b>
                    <time>${escapeHtml(relativeTime(m.ts))}</time>
                </div>
                <p>${escapeHtml(m.content)}</p>
            </div>`
            )
            .join("")
        this._rkMsgs.scrollTop = this._rkMsgs.scrollHeight
    }

    /** M18 关卡选择卡片（解锁/星级/最佳） */
    /** M23 作战模式 / 难度 / 数量配置（持久化由引擎负责） */
    initBattleConfig({ config, onChange }) {
        this.battleConfig = { ...config }
        this._battleOnChange = onChange
        this._paintBattleConfig()
    }

    _paintBattleConfig() {
        const wrap = this.battleConfigEl
        if (!wrap) return
        const cfg = this.battleConfig
        const mode = getMode(cfg.mode)

        const modesHtml = GAME_MODES.map((m) => {
            const active = m.id === cfg.mode
            const lock = !m.ready
            return `
                <button type="button"
                    class="bc-mode${active ? " is-active" : ""}${
                lock ? " is-locked" : ""}"
                    data-mode="${m.id}"
                    style="--accent:${m.accent}">
                    <span class="bcm-en">${m.en}</span>
                    <span class="bcm-name">${m.name}</span>
                    <span class="bcm-desc">${m.desc}</span>
                    ${lock ? '<span class="bcm-soon">AI 编队接入中</span>' : ""}
                </button>`
        }).join("")

        const diffHtml = DIFFICULTIES.map(
            (d) => `
            <button type="button"
                class="bc-seg-btn${d.id === cfg.difficulty ? " is-active" : ""}"
                data-diff="${d.id}">${d.name}</button>`
        ).join("")

        // 合作 / 对战专属参数（AI 阵营战斗在 M23.2 解锁后显示）
        let extraHtml = ""
        if (mode.ready && cfg.mode === "coop") {
            extraHtml = `
                <div class="bc-field">
                    <label>AI 僚机 <b class="bc-count-val" data-bc="ally-val">${cfg.allyCount}</b> 架</label>
                    <input type="range" min="1" max="3" step="1"
                        value="${cfg.allyCount}" data-bc="ally">
                </div>`
        } else if (mode.ready && cfg.mode === "versus") {
            // M39 限时击落竞赛：AI 敌机规模 + 比赛时长；分队互射后续接入
            const timeHtml = VERSUS_TIME_OPTIONS.map(
                (t) => `
                <button type="button"
                    class="bc-seg-btn${t.id === cfg.timeLimit ? " is-active" : ""}"
                    data-time="${t.id}">${t.name}</button>`
            ).join("")
            extraHtml = `
                <div class="bc-field">
                    <label>AI 敌机 <b class="bc-count-val" data-bc="ai-val">${cfg.aiCount}</b> 架</label>
                    <input type="range" min="2" max="8" step="1"
                        value="${cfg.aiCount}" data-bc="ai">
                </div>
                <div class="bc-field">
                    <label>比赛时长</label>
                    <div class="bc-seg">${timeHtml}</div>
                </div>`
        }

        wrap.innerHTML = `
            <div class="bc-head">
                <span class="bc-title">作战模式</span>
                <span class="bc-hint">难度与敌机数量在开局时生效</span>
            </div>
            <div class="bc-modes">${modesHtml}</div>
            <div class="bc-grid">
                <div class="bc-field">
                    <label>难度</label>
                    <div class="bc-seg">${diffHtml}</div>
                </div>
                <div class="bc-field">
                    <label>每波敌机 <b class="bc-count-val" data-bc="enemy-val">${cfg.enemyCount}</b> 架</label>
                    <input type="range" min="3" max="10" step="1"
                        value="${cfg.enemyCount}" data-bc="enemy">
                </div>
                ${extraHtml}
            </div>
        `

        const emit = (patch) => {
            this.battleConfig = { ...this.battleConfig, ...patch }
            if (this._battleOnChange) this._battleOnChange(this.battleConfig)
        }

        wrap.querySelectorAll(".bc-mode").forEach((btn) => {
            btn.addEventListener("click", () => {
                const id = btn.dataset.mode
                const m = getMode(id)
                if (!m.ready) {
                    this.showToast?.("该模式的 AI 编队正在接入，当前可先体验单人任务")
                    return
                }
                if (id === cfg.mode) return
                emit({ mode: id })
                this._paintBattleConfig()
            })
        })

        wrap.querySelectorAll("[data-diff]").forEach((btn) => {
            btn.addEventListener("click", () => {
                emit({ difficulty: btn.dataset.diff })
                wrap
                    .querySelectorAll("[data-diff]")
                    .forEach((b) =>
                        b.classList.toggle("is-active", b === btn)
                    )
            })
        })

        const bindRange = (key, valKey, min, max) => {
            const range = wrap.querySelector(`[data-bc="${key}"]`)
            const val = wrap.querySelector(`[data-bc="${valKey}"]`)
            if (!range) return
            range.addEventListener("input", () => {
                const v = Number(range.value)
                if (val) val.textContent = v
                emit({ [key === "enemy" ? "enemyCount" : key === "ally" ? "allyCount" : "aiCount"]: v })
            })
        }
        bindRange("enemy", "enemy-val")
        bindRange("ally", "ally-val")
        bindRange("ai", "ai-val")

        wrap.querySelectorAll("[data-team]").forEach((btn) => {
            btn.addEventListener("click", () => {
                emit({ teams: Number(btn.dataset.team) })
                wrap
                    .querySelectorAll("[data-team]")
                    .forEach((b) =>
                        b.classList.toggle("is-active", b === btn)
                    )
            })
        })

        wrap.querySelectorAll("[data-time]").forEach((btn) => {
            btn.addEventListener("click", () => {
                emit({ timeLimit: Number(btn.dataset.time) })
                wrap
                    .querySelectorAll("[data-time]")
                    .forEach((b) =>
                        b.classList.toggle("is-active", b === btn)
                    )
            })
        })
    }

    /** 顶部常驻模式 / 难度标签 */
    setBattleTag(battle) {
        if (!this.modeTag) return
        if (!battle) {
            this.modeTag.textContent = "单人"
            return
        }
        this.modeTag.textContent = `${battle.modeName} · ${battle.difficultyName}`
        this.modeTag.style.setProperty("--accent", getMode(battle.mode).accent)
    }

    /**
     * M23.2 合作模式僚机数量；M48 起可传入每架状态数组：
     * [{hp,maxHp,down,respawn,invuln}]，渲染血条/重生倒计时/无敌态。
     * 兼容旧调用 setAllies(number)。
     */
    setAllies(input) {
        if (!this.alliesEl) return

        if (typeof input === "number") {
            const count = Math.max(0, Math.round(input) || 0)
            if (count > 0) {
                this.alliesEl.hidden = false
                if (this.alliesCount) this.alliesCount.textContent = String(count)
            } else {
                this.alliesEl.hidden = true
            }
            return
        }

        const states = Array.isArray(input) ? input : []
        if (states.length === 0) {
            this.alliesEl.hidden = true
            return
        }

        this.alliesEl.hidden = false
        if (this.alliesCount) {
            this.alliesCount.textContent = String(states.length)
        }
        if (!this.alliesListEl) return

        // 数量变化时重建节点，否则复用并按签名 diff，避免每帧重排
        if (this._allyPips.length !== states.length) {
            this.alliesListEl.innerHTML = ""
            this._allyPips = states.map(() => {
                const pip = document.createElement("span")
                pip.className = "ally-pip"
                pip.innerHTML =
                    '<span class="ally-pip-bar"><i></i></span>' +
                    '<em class="ally-pip-txt"></em>'
                this.alliesListEl.appendChild(pip)
                return {
                    root: pip,
                    bar: pip.querySelector("i"),
                    txt: pip.querySelector(".ally-pip-txt"),
                    sig: ""
                }
            })
        }

        states.forEach((s, i) => {
            const p = this._allyPips[i]
            if (!p) return
            const ratio =
                s.maxHp > 0
                    ? Math.max(0, Math.min(1, s.hp / s.maxHp))
                    : 0
            const respawn = s.down ? Math.ceil(s.respawn) : 0
            const sig = [
                s.down ? 1 : 0,
                s.invuln ? 1 : 0,
                Math.round(ratio * 100),
                respawn,
                s.down ? "" : s.invuln ? "inv" : s.hp
            ].join("|")
            if (p.sig === sig) return
            p.sig = sig

            p.bar.style.width = `${Math.round(ratio * 100)}%`
            p.root.classList.toggle("is-down", !!s.down)
            p.root.classList.toggle("is-invuln", !!s.invuln && !s.down)
            p.root.classList.toggle(
                "is-low",
                !s.down && ratio <= 0.35
            )
            p.root.classList.toggle(
                "is-mid",
                !s.down && ratio > 0.35 && ratio < 0.7
            )
            if (s.down) {
                p.txt.textContent = `${respawn}s`
            } else if (s.invuln) {
                p.txt.textContent = "无敌"
            } else {
                p.txt.textContent = String(s.hp)
            }
        })
    }

    /** M39 限时赛不穿环，隐藏顶部光环进度；其他模式恢复 */
    setRingsVisible(visible) {
        this._versusMode = !visible
        if (this.progressWrap) {
            this.progressWrap.style.display = visible ? "" : "none"
        }
        // 限时赛顶部目标胶囊已含击落数，隐藏统计行重复的"击落"
        if (this.killsStat) {
            this.killsStat.style.display = visible ? "" : "none"
        }
    }

    /** M39 限时空战：实时击落进度（kills/target），target<=0 时隐藏 */
    setVersusGoal(kills, target) {
        if (!this.versusGoalEl) return
        const t = Math.max(0, Math.round(Number(target) || 0))
        if (t <= 0) {
            this.versusGoalEl.hidden = true
            if (this.versusScoreEl) this.versusScoreEl.hidden = true
            this._lastVersusKills = -1
            return
        }
        this.versusGoalEl.hidden = false
        if (this.versusScoreEl) this.versusScoreEl.hidden = false
        const k = Math.max(0, Math.round(Number(kills) || 0))
        if (k !== this._lastVersusKills && this.versusGoalCount) {
            this.versusGoalCount.textContent = `${k}/${t}`
            this._lastVersusKills = k
        }
    }

    /** M44 实时红蓝比分与助攻；按值 diff，避免每帧写 DOM */
    setVersusScore(red, blue, assists) {
        if (!this.versusScoreEl) return
        const r = Math.max(0, Math.round(Number(red) || 0))
        const b = Math.max(0, Math.round(Number(blue) || 0))
        const a = Math.max(0, Math.round(Number(assists) || 0))
        if (r !== this._lastScoreRed && this.versusScoreRed) {
            this.versusScoreRed.textContent = String(r)
            this._lastScoreRed = r
        }
        if (b !== this._lastScoreBlue && this.versusScoreBlue) {
            this.versusScoreBlue.textContent = String(b)
            this._lastScoreBlue = b
        }
        if (a !== this._lastScoreAssist) {
            this._lastScoreAssist = a
            if (this.versusScoreAssist) {
                this.versusScoreAssist.textContent = String(a)
            }
            if (this.versusAssistWrap) {
                this.versusAssistWrap.hidden = a <= 0
            }
        }
    }

    /** M46 剩余战机生命点；total<=0（非对战）时隐藏 */
    setVersusLives(left, total) {
        if (!this.versusLivesEl) return
        const t = Math.max(0, Math.round(Number(total) || 0))
        if (t <= 0) {
            this.versusLivesEl.hidden = true
            this._lastLivesLeft = -1
            this._lastLivesTotal = -1
            return
        }
        const l = Math.max(
            0,
            Math.min(t, Math.round(Number(left) || 0))
        )
        if (l === this._lastLivesLeft && t === this._lastLivesTotal) {
            return
        }
        this._lastLivesLeft = l
        this._lastLivesTotal = t
        this.versusLivesEl.hidden = false
        let html = ""
        for (let i = 0; i < t; i++) {
            html += `<i class="vs-life${i < l ? " is-on" : ""}"></i>`
        }
        this.versusLivesEl.innerHTML = html
    }

    /** M40 限时赛顶部倒计时（剩余秒数），最后 urgentSeconds 秒进入警示态 */
    setVersusClock(remaining, urgentSeconds = 10) {
        if (!this.time) return
        const sec = Math.max(0, Number(remaining) || 0)
        this.time.textContent = formatTime(sec)
        this.time.classList.toggle(
            "is-urgent",
            sec > 0 && sec <= urgentSeconds
        )
    }

    /** M40 本次坠机扣时提示；M46 被击坠时附带剩余战机数；重生后清零 */
    setCrashPenalty(seconds, info = {}) {
        this._crashPenalty = Math.max(
            0,
            Math.round(Number(seconds) || 0)
        )
        this._crashShotDown = !!info.shotDown
        this._crashLivesLeft =
            info.livesLeft == null
                ? null
                : Math.max(0, Math.round(info.livesLeft))
    }

    initLevelSelect({ levels, progress, selectedId, onSelect }) {
        const wrap = this.root.querySelector('[data-hud="levels"]')
        if (!wrap) return
        wrap.innerHTML = ""

        // M37 任务进度概览（自由飞行不计入通关/星级）
        const summary = this.root.querySelector(
            '[data-hud="level-summary"]'
        )
        if (summary) {
            const campaign = levels.filter((lv) => lv.id !== "free")
            const totalStars = campaign.reduce(
                (sum, lv) => sum + (progress.stars[lv.id] || 0),
                0
            )
            const cleared = campaign.filter(
                (lv) => (progress.stars[lv.id] || 0) > 0
            ).length
            const bestCount = campaign.filter(
                (lv) => progress.best[lv.id] != null
            ).length
            summary.innerHTML =
                `<div class="ls-item"><b>${cleared}/${campaign.length}</b><span>已通关</span></div>` +
                `<div class="ls-item"><b>${totalStars}/${campaign.length * 3}</b><span>总星级</span></div>` +
                `<div class="ls-item"><b>${bestCount}/${campaign.length}</b><span>最佳纪录</span></div>`
        }

        levels.forEach((lv) => {
            const unlocked = isLevelUnlocked(lv, progress)
            const stars = progress.stars[lv.id] || 0
            const best = progress.best[lv.id]
            const card = document.createElement("button")
            card.type = "button"
            card.className = "level-card"
            if (lv.id === selectedId) card.classList.add("is-selected")
            if (!unlocked) card.classList.add("is-locked")
            card.dataset.id = lv.id

            const starHtml = [0, 1, 2]
                .map(
                    (i) =>
                        `<span class="${i < stars ? "on" : ""}">★</span>`
                )
                .join("")
            const timeLimit =
                lv.timeLimit > 0
                    ? `${Math.floor(lv.timeLimit / 60)}:${String(
                          lv.timeLimit % 60
                      ).padStart(2, "0")}`
                    : "不限时"
            const bestText =
                best != null ? formatTime(best) : "--:--.--"

            card.innerHTML = `
                <div class="lc-top">
                    <span class="lc-en" style="--accent:${lv.accent}">${lv.en}</span>
                    <span class="lc-stars">${starHtml}</span>
                </div>
                <div class="lc-name">${lv.name}</div>
                <p class="lc-desc">${lv.desc}</p>
                <div class="lc-meta">
                    <span>${objectiveSummary(lv)}</span>
                    <span>限时 ${timeLimit}</span>
                    <span>最佳 ${bestText}</span>
                </div>
                ${unlocked ? "" : '<div class="lc-lock">未解锁</div>'}
            `

            card.addEventListener("click", () => {
                if (!unlocked) {
                    this.showToast("通关前一关后解锁")
                    return
                }
                wrap
                    .querySelectorAll(".level-card")
                    .forEach((c) => c.classList.remove("is-selected"))
                card.classList.add("is-selected")
                onSelect && onSelect(lv.id)
            })

            wrap.appendChild(card)
        })
    }

    setStartLabel(text) {
        if (this.startBtn) this.startBtn.textContent = text
    }

    /** 关卡进行中的顶部任务条 */
    showMission(level) {
        if (!this.mission) return
        if (!level || level.free) {
            this.mission.classList.add("is-hidden")
            return
        }
        this._missionLevel = level
        this.mission.classList.remove("is-hidden")
        if (this.missionTitle) {
            this.missionTitle.textContent = level.name
        }
        if (this.missionRings) {
            this.missionRings.textContent = this._missionProgressText(
                level,
                0,
                0
            )
        }
        if (this.missionTimer) {
            this.missionTimer.textContent =
                level.timeLimit > 0
                    ? this._fmtCountdown(level.timeLimit)
                    : ""
            this.missionTimer.classList.remove("is-danger")
        }
    }

    /** M34 按目标类型生成任务进度文案 */
    _missionProgressText(level, passed, wavesCleared) {
        const obj = objectiveOf(level)
        const maxWaves =
            level.maxWave === Infinity ? "∞" : level.maxWave
        if (obj === "clear") {
            return `敌机 ${wavesCleared}/${maxWaves}`
        }
        if (obj === "mixed") {
            return `光环 ${passed}/${level.rings} · 波次 ${wavesCleared}/${maxWaves}`
        }
        return `光环 ${passed}/${level.rings}`
    }

    updateMission(race, timeLimit, combat) {
        if (
            !this.mission ||
            this.mission.classList.contains("is-hidden")
        ) {
            return
        }
        const level = this._missionLevel
        if (level && this.missionRings) {
            const waves = combat ? combat.wavesCleared || 0 : 0
            this.missionRings.textContent = this._missionProgressText(
                level,
                race.passedCount,
                waves
            )
        }
        if (timeLimit > 0 && this.missionTimer) {
            const left = Math.max(0, timeLimit - race.time)
            this.missionTimer.textContent = this._fmtCountdown(left)
            this.missionTimer.classList.toggle("is-danger", left <= 10)
        }
    }

    hideMission() {
        if (this.mission) this.mission.classList.add("is-hidden")
    }

    _fmtCountdown(sec) {
        const m = Math.floor(sec / 60)
        const s = Math.floor(sec % 60)
        return `${m}:${String(s).padStart(2, "0")}`
    }

    /** 关卡结算：星级 / 击落 / 下一关 / 失败态 */
    showLevelResult(data) {
        this.showResult({
            time: data.time,
            best: data.best,
            isBest: data.isBest,
            maxCombo: data.maxCombo
        })

        if (this.resultTitle) {
            this.resultTitle.textContent = data.success
                ? "任务完成"
                : "任务失败"
            this.resultTitle.classList.toggle("is-fail", !data.success)
        }

        if (this.resultStars) {
            const s = data.stars || 0
            this.resultStars.innerHTML = [0, 1, 2]
                .map(
                    (i) =>
                        `<span class="${i < s ? "on" : ""}">★</span>`
                )
                .join("")
            this.resultStars.style.display = data.success ? "" : "none"
        }

        if (this.resultKills) {
            this.resultKills.textContent = String(data.kills || 0)
        }

        const bestRow = this.resultBest
            ? this.resultBest.closest(".result-row")
            : null
        const comboRow = this.resultCombo
            ? this.resultCombo.closest(".result-row")
            : null
        if (bestRow) bestRow.style.display = data.success ? "" : "none"
        if (comboRow) comboRow.style.display = data.success ? "" : "none"

        if (this.resultNewBest) {
            if (!data.success) {
                this.resultNewBest.textContent = data.reason || ""
            } else {
                this.resultNewBest.textContent = data.isBest
                    ? "新纪录！"
                    : ""
            }
        }

        if (this.againBtn) {
            this.againBtn.textContent = data.success
                ? "再来一次"
                : "重新挑战"
        }

        if (this.nextBtn) {
            this.nextBtn.style.display =
                data.success && data.hasNext ? "" : "none"
            if (data.unlockedNext) {
                this.nextBtn.textContent = "下一关 →"
            } else {
                this.nextBtn.textContent = "下一关"
            }
        }
    }

    /** M39 限时空战结算：复用结果面板，隐藏星级/最佳时间，显示目标达成情况 */
    showVersusResult(data) {
        this.showResult({
            time: data.time,
            best: 0,
            maxCombo: data.maxCombo || 0
        })

        if (this.resultTitle) {
            // M46 被击坠耗尽生命：标题明确为"战机被击坠"
            const shotDown = data.finishReason === "shotdown"
            this.resultTitle.textContent = shotDown
                ? "战机被击坠"
                : data.win
                    ? "竞赛胜利"
                    : "挑战失败"
            this.resultTitle.classList.toggle("is-fail", !data.win)
            this.resultTitle.classList.toggle("is-win", !!data.win)
        }
        if (this.resultStars) this.resultStars.style.display = "none"
        if (this.resultKills) {
            this.resultKills.textContent = String(data.kills || 0)
        }

        // M41 本档（难度+时长）最佳击落，破纪录时高亮；
        // 尚无任何击落纪录时隐藏，避免与"击落敌机 0"重复
        if (this.versusBestRow) {
            this.versusBestRow.hidden = !(data.bestKills > 0)
            this.versusBestRow.classList.toggle(
                "is-new",
                !!data.isNewBest
            )
        }
        if (this.versusBestValue) {
            this.versusBestValue.textContent = String(
                data.bestKills || 0
            )
        }

        const bestRow = this.resultBest
            ? this.resultBest.closest(".result-row")
            : null
        const comboRow = this.resultCombo
            ? this.resultCombo.closest(".result-row")
            : null
        // M40 复用"最佳成绩"行展示被击坠次数；M46 仅统计被敌机击落（不含撞楼）
        if (bestRow) bestRow.style.display = ""
        if (this.resultBestLabel) {
            this.resultBestLabel.textContent = "被击坠"
        }
        if (this.resultBest) {
            const shotDowns =
                data.shotdowns != null
                    ? data.shotdowns
                    : data.deaths || 0
            this.resultBest.textContent = `${shotDowns} 次`
        }
        if (comboRow) comboRow.style.display = ""

        // M44 阵营比分 + 助攻 + 队伍胜负（个人目标胜负仍以 data.win 为准）
        if (this.versusTeamRow && this.versusTeamValue) {
            const red = Math.max(0, Math.round(data.redKills || 0))
            const blue = Math.max(0, Math.round(data.blueKills || 0))
            const assists = Math.max(0, Math.round(data.assists || 0))
            // M46 出局时由引擎显式给出蓝胜；时间到按比分判定
            const outcomeKey =
                data.teamOutcome ||
                (red > blue ? "red" : red < blue ? "blue" : "draw")
            const outcomeText =
                outcomeKey === "red"
                    ? "红队胜"
                    : outcomeKey === "blue"
                        ? "蓝队胜"
                        : "平局"
            const outcomeClass = `is-${outcomeKey}`
            this.versusTeamValue.innerHTML =
                `<span class="vt-num vt-red">${red}</span>` +
                `<span class="vt-colon">:</span>` +
                `<span class="vt-num vt-blue">${blue}</span>` +
                `<em class="vt-outcome ${outcomeClass}">${outcomeText}</em>` +
                `<span class="vt-assist">助攻 ${assists}</span>`
            this.versusTeamRow.hidden = false
        }

        if (this.resultNewBest) {
            let tip
            if (data.finishReason === "shotdown") {
                // M46 战机耗尽出局：提示队伍结果，不再显示击落目标差距
                tip = "战机耗尽 · 蓝队获胜"
            } else if (data.win) {
                tip = `已达成目标 ${data.target} 架`
            } else {
                tip = `目标 ${data.target} 架 · 还差 ${Math.max(
                    0,
                    data.target - (data.kills || 0)
                )} 架`
            }
            if (data.isNewBest) tip += " · 新纪录"
            this.resultNewBest.textContent = tip
        }

        if (this.againBtn) this.againBtn.textContent = "再来一局"
        if (this.nextBtn) this.nextBtn.style.display = "none"
    }
}
