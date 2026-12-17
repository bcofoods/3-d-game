/**
 * 战斗系统（M4）
 *
 * - 敌机：红色低模，追击玩家；进入射程且位于前方时发射红色曳光弹
 * - 机炮：Space / J 按住连发
 * - 导弹：F 发射，自动锁定前方最近敌机，追踪并范围爆炸（弹药有限，击落补给）
 * - 连击：短时间内连续击落，得分倍率递增；每击落 4 架提升一波，敌机更快/更准/更耐打
 * - 爆炸粒子、玩家血量、受击红屏；血量归零由 FlightModel 触发坠毁
 *
 * 敌机、子弹、敌弹、导弹、粒子全部使用固定对象池，运行时不增删图元。
 */

import GeometryBuilder from "./GeometryBuilder"

const ENEMY_COUNT = 18
const BULLET_POOL = 24
const ENEMY_BULLET_POOL = 64
const MISSILE_POOL = 8
const PARTICLE_POOL = 120

const FIRE_INTERVAL = 0.13
const BULLET_SPEED = 135

const ENEMY_SPEED_BASE = 23
const ENEMY_TURN = 0.8
const ENEMY_HP_BASE = 2
const RAM_DAMAGE = 20
const RAM_DIST = 8
const HIT_DIST = 6.5

const ENEMY_FIRE_RANGE = 135
// M26.3：玩家高速飞离后，超过该距离的敌机重新部署到前方（保留当前血量），
// 避免远处敌机空转、波次无法清空以及自由飞行时战场被甩在身后。
const ENEMY_REDEPLOY_DIST = 320
const ENEMY_BULLET_SPEED = 88
const ENEMY_BULLET_LIFE = 2.2
const ENEMY_BULLET_HIT = 4.6
const ENEMY_BULLET_DAMAGE = 8

// M43 限时赛分队混战：AI 互射伤害、优先攻击敌队的概率与射程
const AI_TEAM_DAMAGE = 1
const AI_FIRE_CHANCE = 0.55
const AI_TARGET_RANGE = 150
// M48 合作模式敌机分摊火力：开火时改打僚机的概率与单发伤害
const ALLY_FIRE_CHANCE = 0.32
const ALLY_BULLET_DAMAGE = 9
// M44 限时赛玩家固定归入红队（1），蓝队（2）为敌方
const PLAYER_TEAM = 1

const MISSILE_SPEED_START = 70
const MISSILE_SPEED_MAX = 175
const MISSILE_ACCEL = 260
const MISSILE_TURN = 3.4
const MISSILE_LIFE = 3.2
const MISSILE_BLAST_RADIUS = 14
const MISSILE_DAMAGE = 2
const MISSILE_CD = 0.55
const MISSILE_AMMO_START = 6
const MISSILE_AMMO_MAX = 8

const COMBO_WINDOW = 3.0
const WAVE_SIZE_BASE = 4
const WAVE_CLEAR_DELAY = 3.0
const WAVE_HEAL = 25
const PLAYER_MAX_HP = 100

// M7 补给掉落与护盾
const SHIELD_MAX = 50
const SHIELD_PICKUP = 30
const HEALTH_PICKUP = 25
const AMMO_PICKUP = 2
const PICKUP_PER_TYPE = 4
const PICKUP_LIFE = 14
const PICKUP_RADIUS = 11
const PICKUP_DROP_CHANCE = 0.24

// M8 双机编队与规避
const FORMATION_WING_DIST = 16
const FORMATION_WING_BACK = 10
const FORMATION_WING_UP = 3
const EVADE_DURATION = 0.85
const EVADE_COOLDOWN = 2.6
const EVADE_TURN_MULT = 1.9
const EVADE_SIDE_ANGLE = 1.15
const EVADE_CLIMB = 7
const GUN_THREAT_DIST = 26
const MISSILE_THREAT_DIST = 60

function angleDiff(a, b) {
    let d = (b - a) % (Math.PI * 2)
    if (d > Math.PI) d -= Math.PI * 2
    if (d < -Math.PI) d += Math.PI * 2
    return d
}

function rand(min, max) {
    return min + Math.random() * (max - min)
}

function normalize3(v) {
    const l = Math.hypot(v[0], v[1], v[2]) || 1
    return [v[0] / l, v[1] / l, v[2] / l]
}

/**
 * M45 敌机阵营调色板：0=普通/非对战（原红色系），1=红队（玩家方），2=蓝队（敌方）。
 * 仅替换机身/翼/尾颜色，座舱保持深色。
 */
const ENEMY_PALETTES = {
    0: {
        bodyTop: "#991b1b",
        bodyBottom: "#450a0a",
        bodySide: "#b91c1c",
        wing: "#7f1d1d",
        tail: "#991b1b",
        vtail: "#7f1d1d",
        canopy: "#1f2937"
    },
    1: {
        bodyTop: "#b91c1c",
        bodyBottom: "#7f1d1d",
        bodySide: "#dc2626",
        wing: "#991b1b",
        tail: "#b91c1c",
        vtail: "#991b1b",
        canopy: "#1f2937"
    },
    2: {
        bodyTop: "#1e3a8a",
        bodyBottom: "#172554",
        bodySide: "#2563eb",
        wing: "#1e40af",
        tail: "#1d4ed8",
        vtail: "#1e40af",
        canopy: "#0f172a"
    }
}

const _enemyColorCache = {}
function getEnemyColors(team) {
    const key = team === 1 || team === 2 ? team : 0
    if (!_enemyColorCache[key]) {
        _enemyColorCache[key] = buildEnemyGeometry(
            ENEMY_PALETTES[key]
        ).colors
    }
    return _enemyColorCache[key]
}

/** 敌机低模（机头 -Z），返回 {vertices, colors} */
function buildEnemyGeometry(palette = ENEMY_PALETTES[0]) {
    const b = new GeometryBuilder()

    b.addLoft([
        { z: -2.6, rx: 0.02, ry: 0.02, cy: 0.05 },
        { z: -2.0, rx: 0.24, ry: 0.22, cy: 0.05 },
        { z: -1.0, rx: 0.34, ry: 0.3, cy: 0.03 },
        { z: 0.4, rx: 0.32, ry: 0.28, cy: 0 },
        { z: 1.5, rx: 0.2, ry: 0.2, cy: 0.02 },
        { z: 2.1, rx: 0.1, ry: 0.12, cy: 0.03 }
    ], 12, (a) => {
        const up = Math.sin(a)
        if (up > 0.3) return palette.bodyTop
        if (up < -0.3) return palette.bodyBottom
        return palette.bodySide
    })

    b.addBox(0, -0.05, 0.25, 5.4, 0.12, 1.15, palette.wing)
    b.addBox(0, 0.05, 1.7, 2.4, 0.1, 0.7, palette.tail)
    b.addBox(0, 0.55, 1.75, 0.12, 0.9, 0.7, palette.vtail)
    b.addBox(0, 0.34, -0.55, 0.34, 0.26, 0.8, palette.canopy)

    const data = b.build()
    return { vertices: data.vertices, colors: data.colors }
}

/** 补给箱低模：ammo 青 / shield 蓝 / health 绿（正面十字） */
function buildPickupGeometry(kind) {
    const b = new GeometryBuilder()
    const main =
        kind === "ammo" ? "#0e7490" : kind === "shield" ? "#1d4ed8" : "#15803d"
    const light =
        kind === "ammo" ? "#67e8f9" : kind === "shield" ? "#93c5fd" : "#86efac"

    b.addBox(0, 0, 0, 1.35, 1.35, 1.35, main)
    b.addBox(0, 0.78, 0, 0.7, 0.22, 0.7, light)
    if (kind === "health") {
        b.addBox(0, 0, 0.7, 0.78, 0.22, 0.08, "#f0fdf4")
        b.addBox(0, 0, 0.7, 0.22, 0.78, 0.08, "#f0fdf4")
    } else if (kind === "ammo") {
        b.addBox(0, 0, 0.7, 0.9, 0.18, 0.08, light)
    } else {
        b.addBox(0, 0, 0.7, 0.5, 0.5, 0.08, light)
    }

    const data = b.build()
    return { vertices: data.vertices, colors: data.colors }
}

/** 绕 Y 旋转并平移几何到世界坐标 */
function transformGeometry(base, out, pos, yaw) {
    const cy = Math.cos(yaw)
    const sy = Math.sin(yaw)
    for (let i = 0; i < base.length; i++) {
        const v = base[i]
        const x1 = v[0] * cy + v[2] * sy
        const z2 = -v[0] * sy + v[2] * cy
        out[i][0] = x1 + pos[0]
        out[i][1] = v[1] + pos[1]
        out[i][2] = z2 + pos[2]
    }
    return out
}

export default class CombatManager {
    constructor(world, perf = {}) {
        this.world = world
        this.renderer = null

        // 机型战斗属性（缺省 = 原平衡值）
        this.maxHp = perf.hp ?? PLAYER_MAX_HP
        this.gunDamage = perf.gunDamage ?? 1
        // 决策 117：机炮连发间隔（此前开火后误赋未初始化的 this.gunInterval，
        // 冷却变 NaN 导致只能打一发）；机型 perf 可覆盖。
        this.gunInterval = perf.gunInterval ?? FIRE_INTERVAL
        this.damageMult = perf.damageMult ?? 1
        this.missileCdTime = perf.missileCd ?? MISSILE_CD
        this.missileStart = perf.missileAmmo ?? MISSILE_AMMO_START
        this.missileMax = perf.missileMax ?? MISSILE_AMMO_MAX
        this.fxEnabled = true

        // M18 关卡波次配置（默认无限波、原强度）
        this.maxWave = Infinity
        this.waveSizeBase = WAVE_SIZE_BASE
        this.enemyHpScale = 1
        this.enemySpeedScale = 1
        this.enemyFireScale = 1
        this.wavesCleared = 0
        this.allWavesCleared = false
        this.allWavesCleared = false

        this.enemies = []
        // M43 限时赛两队 AI 互射；solo/coop 保持单阵营（team=0，不互射）
        this.versusTeams = false
        // M48 合作僚机管理器（由 FlightEngine 注入）；为空时敌机不攻击僚机
        this.allyManager = null
        this.aiKills = 0
        this.teamKills = { 1: 0, 2: 0 }
        this.assists = 0
        // M46 玩家被敌机击落次数（撞楼不计）；用于战机生命与出局判定
        this.shotdowns = 0
        this.bullets = []
        this.enemyBullets = []
        this.missiles = []
        this.particles = []

        this.score = 0
        this.kills = 0
        this.hp = this.maxHp
        this.shield = 0
        this.shieldMax = SHIELD_MAX
        this.combo = 0
        this.comboTimer = 0
        this.maxCombo = 0
        this.wave = 1
        this.waveState = "active"
        this.waveTimer = 0
        this.enemiesRemaining = this.waveSizeBase
        this.missileAmmo = this.missileStart
        this.missileCd = 0
        this.fireCooldown = 0
        this.lockTarget = null
        this._time = 0
        this._lastPlayer = [0, 6, 0]
        this.floaters = []
        this.pickups = []
        this.pickupPools = { ammo: [], shield: [], health: [] }
    }

    /** M18 关卡配置：最大波数、每波基数、敌机血量/速度/火力倍率 */
    setLevelConfig(cfg = {}) {
        this.maxWave = cfg.maxWave ?? Infinity
        this.waveSizeBase = cfg.waveSizeBase ?? WAVE_SIZE_BASE
        this.enemyHpScale = cfg.enemyHpScale ?? 1
        this.enemySpeedScale = cfg.enemySpeedScale ?? 1
        this.enemyFireScale = cfg.enemyFireScale ?? 1
        this.versusTeams = !!cfg.versus
        this.wavesCleared = 0
        this.allWavesCleared = false
        this.allWavesCleared = false
    }

    /** 机库切换机型：更新战斗属性并把当前血量/弹药夹到新上限 */
    applyAircraft(perf) {
        if (!perf) return
        this.maxHp = perf.hp ?? this.maxHp
        this.gunDamage = perf.gunDamage ?? this.gunDamage
        this.gunInterval = perf.gunInterval ?? this.gunInterval
        this.damageMult = perf.damageMult ?? this.damageMult
        this.missileCdTime = perf.missileCd ?? this.missileCdTime
        this.missileStart = perf.missileAmmo ?? this.missileStart
        this.missileMax = perf.missileMax ?? this.missileMax
        this.hp = Math.min(this.hp, this.maxHp)
        this.missileAmmo = Math.min(this.missileAmmo, this.missileMax)
    }

    addTo(renderer) {
        this.renderer = renderer
        const geo = buildEnemyGeometry()

        for (let i = 0; i < ENEMY_COUNT; i++) {
            renderer.addMesh({
                vertices: geo.vertices,
                colors: geo.colors,
                opacity: 1
            })
            const primitive = renderer.lastPrimitive
            this.enemies.push({
                primitive,
                base: geo.vertices,
                out: geo.vertices.map(() => [0, 0, 0]),
                pos: [0, -999, 0],
                yaw: 0,
                hp: ENEMY_HP_BASE,
                alive: false,
                respawn: 0,
                fireCd: rand(1, 2.5),
                // M8 编队
                leader: null,
                formId: -1,
                formSide: 0,
                formBack: 0,
                formUp: 0,
                // M8 规避
                evadeTimer: 0,
                evadeCd: 0,
                evadeDir: 1
            })
        }

        for (let i = 0; i < BULLET_POOL; i++) {
            renderer.addPoint({
                x: 0, y: -9999, z: 0,
                color: "#fde047", size: 6, opacity: 0
            })
            this.bullets.push({
                primitive: renderer.lastPrimitive,
                active: false,
                pos: [0, 0, 0],
                vel: [0, 0, 0],
                life: 0
            })
        }

        for (let i = 0; i < ENEMY_BULLET_POOL; i++) {
            renderer.addPoint({
                x: 0, y: -9999, z: 0,
                color: "#f87171", size: 5, opacity: 0
            })
            this.enemyBullets.push({
                primitive: renderer.lastPrimitive,
                active: false,
                pos: [0, 0, 0],
                vel: [0, 0, 0],
                life: 0,
                team: 0
            })
        }

        for (let i = 0; i < MISSILE_POOL; i++) {
            renderer.addPoint({
                x: 0, y: -9999, z: 0,
                color: "#fef3c7", size: 9, opacity: 0
            })
            this.missiles.push({
                primitive: renderer.lastPrimitive,
                active: false,
                pos: [0, 0, 0],
                vel: [0, 0, 0],
                target: null,
                life: 0,
                speed: 0
            })
        }

        for (let i = 0; i < PARTICLE_POOL; i++) {
            renderer.addPoint({
                x: 0, y: -9999, z: 0,
                color: "#fb923c", size: 6, opacity: 0
            })
            this.particles.push({
                primitive: renderer.lastPrimitive,
                active: false,
                pos: [0, 0, 0],
                vel: [0, 0, 0],
                life: 0,
                maxLife: 1,
                size: 6
            })
        }

        // 补给箱：三种类型各 PICKUP_PER_TYPE 个，共 12 个图元
        const pickupGeos = {
            ammo: buildPickupGeometry("ammo"),
            shield: buildPickupGeometry("shield"),
            health: buildPickupGeometry("health")
        }
        for (const kind of ["ammo", "shield", "health"]) {
            const geo = pickupGeos[kind]
            for (let i = 0; i < PICKUP_PER_TYPE; i++) {
                renderer.addMesh({
                    vertices: geo.vertices,
                    colors: geo.colors,
                    opacity: 0
                })
                const p = {
                    primitive: renderer.lastPrimitive,
                    base: geo.vertices,
                    out: geo.vertices.map(() => [0, 0, 0]),
                    active: false,
                    kind,
                    pos: [0, -999, 0],
                    baseY: 0,
                    life: 0,
                    spin: 0,
                    phase: 0
                }
                this.pickupPools[kind].push(p)
                this.pickups.push(p)
            }
        }
    }

    /** 比赛开始：重置分数/血量/弹药/波次，并在玩家前方布置敌机 */
    reset(model) {
        this.score = 0
        this.kills = 0
        this.hp = this.maxHp
        this.shield = 0
        this.shieldMax = SHIELD_MAX
        this.combo = 0
        this.comboTimer = 0
        this.maxCombo = 0
        this.wave = 1
        this.waveState = "active"
        this.waveTimer = 0
        this.enemiesRemaining = this.waveSizeBase
        this.wavesCleared = 0
        this.allWavesCleared = false
        this.allWavesCleared = false
        this.missileAmmo = this.missileStart
        this.missileCd = 0
        this.fireCooldown = 0
        this.lockTarget = null
        this.aiKills = 0
        this.teamKills = { 1: 0, 2: 0 }
        this.assists = 0
        // M46 玩家被敌机击落次数（撞楼不计）；用于战机生命与出局判定
        this.shotdowns = 0

        for (const b of this.bullets) this._deactivateBullet(b)
        for (const b of this.enemyBullets) this._deactivateEnemyBullet(b)
        for (const m of this.missiles) this._deactivateMissile(m)
        for (const p of this.particles) this._deactivateParticle(p)
        for (const p of this.pickups) this._deactivatePickup(p)
        this.floaters.length = 0

        this._startWave(model, 1)
    }

    /** 每波敌机数量：基数起步，每两波 +1，上限 ENEMY_COUNT */
    _waveEnemyCount() {
        return Math.min(
            this.waveSizeBase + Math.floor((this.wave - 1) / 2),
            ENEMY_COUNT
        )
    }

    /** 生成指定波次：激活前 count 架，其余隐藏 */
    _startWave(model, wave) {
        this.wave = wave
        this.waveState = "active"
        this.waveTimer = 0
        const count = this._waveEnemyCount()
        this.enemiesRemaining = count

        let group = 0
        for (let i = 0; i < this.enemies.length; i++) {
            const e = this.enemies[i]
            if (i < count) {
                e.counted = false
                e.evadeTimer = 0
                e.evadeCd = 0
                e.leader = null
                // M43 按编队组分为红蓝两队（同组的长机/僚机同队）
                e.team = this.versusTeams
                    ? group % 2 === 0
                        ? 1
                        : 2
                    : 0
                // M44 每波重置助攻资格（玩家方曾打伤该敌机）
                e.assistByPlayer = false
                e.formId = group
                e.formSide = 0
                e.formBack = 0
                e.formUp = 0

                if (i % 2 === 0) {
                    // 长机
                    this._spawnEnemy(e, model, true)
                } else {
                    // 僚机：在长机侧后方编队生成
                    const leader = this.enemies[i - 1]
                    e.leader = leader
                    e.formSide = group % 2 === 0 ? 1 : -1
                    e.formBack = FORMATION_WING_BACK
                    e.formUp = FORMATION_WING_UP
                    this._spawnEnemy(e, model, true, leader)
                    group++
                }
            } else {
                e.alive = false
                e.waveActive = false
                e.leader = null
                this.renderer.update(e.primitive, { opacity: 0 })
            }
        }
    }

    /** 僚机编队锚点（存活长机的侧后方）；无长机返回 null */
    _formationPoint(e) {
        const leader = e.leader
        if (!leader || !leader.alive) return null
        const fx = -Math.sin(leader.yaw)
        const fz = -Math.cos(leader.yaw)
        const rx = -fz
        const rz = fx
        return [
            leader.pos[0] +
                rx * e.formSide * FORMATION_WING_DIST -
                fx * e.formBack,
            leader.pos[1] + e.formUp,
            leader.pos[2] +
                rz * e.formSide * FORMATION_WING_DIST -
                fz * e.formBack
        ]
    }

    /** 敌机是否正受到导弹锁定或机炮逼近威胁 */
    _isUnderThreat(e) {
        // 导弹：被锁定且有在飞的追踪弹
        if (this.lockTarget === e) {
            for (const m of this.missiles) {
                if (m.active && m.target === e) return true
            }
        }
        // 机炮：有子弹在近距离且朝本机飞行
        for (const b of this.bullets) {
            if (!b.active) continue
            const dx = e.pos[0] - b.pos[0]
            const dy = e.pos[1] - b.pos[1]
            const dz = e.pos[2] - b.pos[2]
            const d = Math.hypot(dx, dy, dz)
            if (d < GUN_THREAT_DIST) {
                const bl =
                    Math.hypot(b.vel[0], b.vel[1], b.vel[2]) || 1
                const toward =
                    (b.vel[0] * dx + b.vel[1] * dy + b.vel[2] * dz) / bl
                if (toward > 0.3) return true
            }
        }
        return false
    }

    /** 一架敌机被清除（击落或撞击）；本波全灭时进入休整补给 */
    _onEnemyCleared(e, events) {
        if (e.counted) return
        e.counted = true
        this.enemiesRemaining = Math.max(0, this.enemiesRemaining - 1)

        if (this.enemiesRemaining === 0 && this.waveState === "active") {
            this.waveState = "cleared"
            this.waveTimer = WAVE_CLEAR_DELAY
            this.wavesCleared += 1
            const isFinal = this.wave >= this.maxWave
            if (isFinal) this.allWavesCleared = true
            this.hp = Math.min(this.maxHp, this.hp + WAVE_HEAL)
            this.missileAmmo = Math.max(
                this.missileAmmo,
                this.missileStart
            )
            events.push({
                type: "waveClear",
                wave: this.wave,
                heal: WAVE_HEAL,
                delay: WAVE_CLEAR_DELAY,
                final: isFinal
            })
        }
    }

    /** 玩家受伤：护盾优先吸收，返回吸收量与实际扣血量 */
    _damagePlayer(amount) {
        let absorbed = 0
        if (this.shield > 0) {
            absorbed = Math.min(this.shield, amount)
            this.shield -= absorbed
            amount -= absorbed
        }
        if (amount > 0) this.hp = Math.max(0, this.hp - amount)
        return { absorbed, hpLost: amount }
    }

    _deactivatePickup(p) {
        p.active = false
        p.life = 0
        this.renderer.update(p.primitive, { opacity: 0 })
    }

    _spawnPickup(kind, pos) {
        const p = this.pickupPools[kind].find((x) => !x.active)
        if (!p) return null
        p.active = true
        p.life = PICKUP_LIFE
        p.spin = rand(0, Math.PI * 2)
        p.phase = rand(0, Math.PI * 2)
        p.baseY = pos[1] + 1.4
        p.pos = [pos[0], p.baseY, pos[2]]
        this.renderer.update(p.primitive, {
            vertices: transformGeometry(p.base, p.out, p.pos, p.spin),
            opacity: 1
        })
        return p
    }

    /** 击落/撞击后按概率掉落；只在对应资源有缺口时生成 */
    _maybeDrop(pos) {
        if (Math.random() > PICKUP_DROP_CHANCE) return
        const candidates = []
        if (this.missileAmmo < this.missileMax) candidates.push("ammo")
        if (this.shield < SHIELD_MAX) candidates.push("shield")
        if (this.hp < this.maxHp) candidates.push("health")
        if (!candidates.length) return

        const weights = { ammo: 0.45, shield: 0.35, health: 0.2 }
        const total = candidates.reduce((s, k) => s + weights[k], 0)
        let r = Math.random() * total
        let kind = candidates[0]
        for (const k of candidates) {
            r -= weights[k]
            if (r <= 0) {
                kind = k
                break
            }
        }
        this._spawnPickup(kind, pos)
    }

    _collectPickup(p, events) {
        let amount = 0
        if (p.kind === "ammo") {
            const before = this.missileAmmo
            this.missileAmmo = Math.min(
                this.missileMax,
                before + AMMO_PICKUP
            )
            amount = this.missileAmmo - before
        } else if (p.kind === "shield") {
            const before = this.shield
            this.shield = Math.min(SHIELD_MAX, before + SHIELD_PICKUP)
            amount = this.shield - before
        } else {
            const before = this.hp
            this.hp = Math.min(this.maxHp, before + HEALTH_PICKUP)
            amount = this.hp - before
        }

        this._explode(p.pos, 10, false)
        if (amount > 0) {
            events.push({
                type: "pickup",
                kind: p.kind,
                amount,
                pos: [p.pos[0], p.pos[1], p.pos[2]]
            })
        }
        this._deactivatePickup(p)
    }

    /**
     * 飞机重置（手动 R 或坠毁重生）：恢复血量、重新部署敌机；
     * 得分/连击/波次/弹药保留。
     */
    resetHp(model) {
        this.hp = this.maxHp
        this.shield = 0
        if (model) {
            // 只把仍存活的敌机拉到前方；已击落的不复活，保留清场进度
            for (const e of this.enemies) {
                if (!e.alive) continue
                const anchor =
                    e.leader && e.leader.alive ? e.leader : null
                this._spawnEnemy(e, model, false, anchor)
            }
        }
    }

    _waveParams() {
        return {
            speed:
                Math.min(ENEMY_SPEED_BASE + (this.wave - 1) * 1.6, 34) *
                this.enemySpeedScale,
            fireInterval:
                Math.max(1.7 - (this.wave - 1) * 0.18, 0.85) /
                this.enemyFireScale,
            hp: Math.round(
                (this.wave >= 4 ? 3 : ENEMY_HP_BASE) * this.enemyHpScale
            )
        }
    }

    _spawnEnemy(e, model, initial = false, anchor = null) {
        const p = model.position
        const f = model.forward
        const fl = Math.hypot(f[0], f[2]) || 1
        const fx = f[0] / fl
        const fz = f[2] / fl
        const rx = -fz
        const rz = fx

        let x, y, z
        if (anchor && anchor.alive) {
            // 僚机在长机侧后方就位
            const afx = -Math.sin(anchor.yaw)
            const afz = -Math.cos(anchor.yaw)
            const arx = -afz
            const arz = afx
            const side = e.formSide || 1
            x =
                anchor.pos[0] +
                arx * side * FORMATION_WING_DIST -
                afx * e.formBack
            z =
                anchor.pos[2] +
                arz * side * FORMATION_WING_DIST -
                afz * e.formBack
            y = anchor.pos[1] + e.formUp
        } else {
            const dist = initial ? rand(160, 230) : rand(170, 240)
            const lateral = rand(-55, 55)
            x = p[0] + fx * dist + rx * lateral
            z = p[2] + fz * dist + rz * lateral
            y = p[1] + rand(-4, 10)
        }

        const ground = this.world.heightAt(x, z)
        y = Math.max(ground + 9, y)

        e.pos = [x, y, z]
        e.yaw =
            anchor && anchor.alive
                ? anchor.yaw
                : Math.atan2(-(p[0] - x), -(p[2] - z))
        e.hp = this._waveParams().hp
        e.alive = true
        e.waveActive = true
        e.fireCd = rand(1.2, 2.8)
        e.evadeTimer = 0
        e.evadeCd = 0

        // M45 按阵营切换机身顶点色；仅在阵营变化时上传颜色缓冲
        const colorTeam = this.versusTeams
            ? e.team === 2
                ? 2
                : 1
            : 0
        const patch = {
            vertices: this._transform(e, e.pos, e.yaw),
            opacity: 1
        }
        if (e._colorTeam !== colorTeam) {
            patch.colors = getEnemyColors(colorTeam)
            e._colorTeam = colorTeam
        }
        this.renderer.update(e.primitive, patch)
    }

    _transform(e, pos, yaw) {
        const cy = Math.cos(yaw)
        const sy = Math.sin(yaw)
        const out = e.out
        for (let i = 0; i < e.base.length; i++) {
            const v = e.base[i]
            const x1 = v[0] * cy + v[2] * sy
            const z2 = -v[0] * sy + v[2] * cy
            out[i][0] = x1 + pos[0]
            out[i][1] = v[1] + pos[1]
            out[i][2] = z2 + pos[2]
        }
        return out
    }

    _fire(model) {
        const b = this.bullets.find((x) => !x.active)
        if (!b) return
        const f = model.forward
        const p = model.position
        b.active = true
        b.life = 1.1
        b.pos = [
            p[0] + f[0] * 3.2,
            p[1] + f[1] * 3.2,
            p[2] + f[2] * 3.2
        ]
        b.vel = [
            f[0] * BULLET_SPEED + f[0] * model.speed,
            f[1] * BULLET_SPEED + f[1] * model.speed,
            f[2] * BULLET_SPEED + f[2] * model.speed
        ]
        this.renderer.update(b.primitive, {
            x: b.pos[0], y: b.pos[1], z: b.pos[2], opacity: 1
        })
    }

    _deactivateBullet(b) {
        b.active = false
        b.life = 0
        this.renderer.update(b.primitive, { opacity: 0 })
    }

    /**
     * 玩家机炮连发冷却与开火（战斗与无敌人自由飞共用）。
     * 调用方负责判断比赛激活 / 未坠毁；本方法只处理冷却、按键与子弹生成。
     */
    _fireGun(dt, model, input, events) {
        this.fireCooldown -= dt
        if (
            this.fireCooldown <= 0 &&
            (input.down("Space") || input.down("KeyJ"))
        ) {
            this._fire(model)
            this.fireCooldown = this.gunInterval
            events.push({ type: "shoot" })
        }
    }

    /**
     * 推进玩家机炮子弹：位移、寿命、落地回收、敌机命中与画面同步。
     * 无敌人时 enemies 为空，仅做飞行与回收；战斗主循环与自由飞共用。
     */
    _updatePlayerBullets(dt, events) {
        for (const b of this.bullets) {
            if (!b.active) continue
            b.pos[0] += b.vel[0] * dt
            b.pos[1] += b.vel[1] * dt
            b.pos[2] += b.vel[2] * dt
            b.life -= dt

            const ground = this.world.heightAt(b.pos[0], b.pos[2])
            let hit = false

            if (b.life <= 0 || b.pos[1] < ground + 0.3) {
                this._deactivateBullet(b)
                continue
            }

            for (const e of this.enemies) {
                if (!e.alive) continue
                // M44 机炮穿透红队友军，不消耗子弹
                if (this.versusTeams && e.team === PLAYER_TEAM) continue
                const d = Math.hypot(
                    b.pos[0] - e.pos[0],
                    b.pos[1] - e.pos[1],
                    b.pos[2] - e.pos[2]
                )
                if (d < HIT_DIST) {
                    this._deactivateBullet(b)
                    hit = true
                    this._damageEnemy(e, this.gunDamage, events)
                    break
                }
            }

            if (!hit && b.active) {
                this.renderer.update(b.primitive, {
                    x: b.pos[0], y: b.pos[1], z: b.pos[2]
                })
            }
        }
    }

    /**
     * 无敌人自由飞行（大厅自由驾驶 / 蓝图试飞）的玩家武器更新。
     * 仅机炮冷却、开火与子弹推进回收；不跑波次、敌机 AI、导弹、补给与结算。
     * @returns {Array<{type:string}>} 目前仅可能含 { type: "shoot" }
     */
    updateFreeFlightWeapons(dt, model, input) {
        const events = []
        if (!model.crashed) {
            this._fireGun(dt, model, input, events)
        }
        this._updatePlayerBullets(dt, events)
        return events
    }

    _fireEnemyBullet(e, model) {
        const b = this.enemyBullets.find((x) => !x.active)
        if (!b) return
        const p = model.position
        // 瞄准玩家当前位置，加少量散布
        const dir = normalize3([
            p[0] - e.pos[0],
            p[1] - e.pos[1],
            p[2] - e.pos[2]
        ])
        const spread = 0.045
        dir[0] += rand(-spread, spread)
        dir[1] += rand(-spread, spread)
        dir[2] += rand(-spread, spread)
        const n = normalize3(dir)

        b.active = true
        b.life = ENEMY_BULLET_LIFE
        b.team = e.team || 0
        b.pos = [e.pos[0], e.pos[1], e.pos[2]]
        b.vel = [
            n[0] * ENEMY_BULLET_SPEED,
            n[1] * ENEMY_BULLET_SPEED,
            n[2] * ENEMY_BULLET_SPEED
        ]
        this.renderer.update(b.primitive, {
            x: b.pos[0], y: b.pos[1], z: b.pos[2], opacity: 1
        })
    }

    /** M43 敌机朝指定敌队目标开火（AI 互射），子弹带发射方阵营 */
    _fireEnemyBulletAt(e, target) {
        const b = this.enemyBullets.find((x) => !x.active)
        if (!b || !target || !target.alive) return
        const dir = normalize3([
            target.pos[0] - e.pos[0],
            target.pos[1] - e.pos[1],
            target.pos[2] - e.pos[2]
        ])
        const spread = 0.03
        dir[0] += rand(-spread, spread)
        dir[1] += rand(-spread, spread)
        dir[2] += rand(-spread, spread)
        const n = normalize3(dir)

        b.active = true
        b.life = ENEMY_BULLET_LIFE
        b.team = e.team || 0
        b.pos = [e.pos[0], e.pos[1], e.pos[2]]
        b.vel = [
            n[0] * ENEMY_BULLET_SPEED,
            n[1] * ENEMY_BULLET_SPEED,
            n[2] * ENEMY_BULLET_SPEED
        ]
        this.renderer.update(b.primitive, {
            x: b.pos[0],
            y: b.pos[1],
            z: b.pos[2],
            opacity: 1
        })
    }

    /** M43 找最近的敌对阵营存活敌机（仅分队模式） */
    _findAiTarget(e) {
        if (!this.versusTeams || !e.team) return null
        let best = null
        let bestD = AI_TARGET_RANGE
        for (const o of this.enemies) {
            if (!o.alive || o === e || !o.team || o.team === e.team) {
                continue
            }
            const d = Math.hypot(
                o.pos[0] - e.pos[0],
                o.pos[1] - e.pos[1],
                o.pos[2] - e.pos[2]
            )
            if (d < bestD) {
                bestD = d
                best = o
            }
        }
        return best
    }

    /** M48 合作模式：敌机在前方射程内寻找可攻击的存活僚机（versus 无僚机） */
    _findAllyTarget(e) {
        const am = this.allyManager
        if (!am || this.versusTeams) return null
        const fx = -Math.sin(e.yaw)
        const fz = -Math.cos(e.yaw)
        let best = null
        let bestD = ENEMY_FIRE_RANGE
        for (const a of am.allies) {
            if (!a.alive || a.down || a.invuln > 0) continue
            const dx = a.pos[0] - e.pos[0]
            const dy = a.pos[1] - e.pos[1]
            const dz = a.pos[2] - e.pos[2]
            const d = Math.hypot(dx, dy, dz)
            if (d > ENEMY_FIRE_RANGE || d < 1) continue
            const hl = Math.hypot(dx, dz) || 1
            if ((dx / hl) * fx + (dz / hl) * fz < 0.2) continue
            if (d < bestD) {
                bestD = d
                best = a
            }
        }
        return best
    }

    _deactivateEnemyBullet(b) {
        b.active = false
        b.life = 0
        this.renderer.update(b.primitive, { opacity: 0 })
    }

    _fireMissile(model) {
        const m = this.missiles.find((x) => !x.active)
        if (!m || !this.lockTarget) return
        const f = model.forward
        const p = model.position
        m.active = true
        m.life = MISSILE_LIFE
        m.speed = MISSILE_SPEED_START
        m.target = this.lockTarget
        m.pos = [
            p[0] + f[0] * 3,
            p[1] + f[1] * 3,
            p[2] + f[2] * 3
        ]
        m.vel = [f[0] * m.speed, f[1] * m.speed, f[2] * m.speed]
        this.renderer.update(m.primitive, {
            x: m.pos[0], y: m.pos[1], z: m.pos[2], opacity: 1
        })
    }

    _deactivateMissile(m) {
        m.active = false
        m.target = null
        m.life = 0
        this.renderer.update(m.primitive, { opacity: 0 })
    }

    _explode(pos, count = 18, big = true) {
        if (!this.fxEnabled) return
        const colors = ["#fff7ed", "#fdba74", "#fb923c", "#f97316", "#ef4444"]
        let spawned = 0
        for (const p of this.particles) {
            if (p.active) continue
            p.active = true
            p.pos = [pos[0], pos[1], pos[2]]
            const speed = big ? rand(6, 18) : rand(3, 9)
            const theta = Math.random() * Math.PI * 2
            const phi = Math.acos(rand(-1, 1))
            p.vel = [
                Math.sin(phi) * Math.cos(theta) * speed,
                Math.cos(phi) * speed + 4,
                Math.sin(phi) * Math.sin(theta) * speed
            ]
            p.maxLife = rand(0.45, big ? 0.95 : 0.6)
            p.life = p.maxLife
            p.size = big ? rand(5, 9) : rand(3, 5)
            const color = colors[Math.floor(Math.random() * colors.length)]
            this.renderer.update(p.primitive, {
                x: pos[0], y: pos[1], z: pos[2],
                color, size: p.size, opacity: 1
            })
            if (++spawned >= count) break
        }
    }

    _deactivateParticle(p) {
        p.active = false
        p.life = 0
        this.renderer.update(p.primitive, { opacity: 0 })
    }

    /** 统一处理敌机受伤；死亡时计分、连击、波次、弹药补给 */
    _damageEnemy(e, dmg, events) {
        if (!e.alive) return
        // M44 玩家与僚机同属红队，不伤害友军（子弹在命中检测处也会穿透）
        if (this.versusTeams && e.team === PLAYER_TEAM) return
        e.hp -= dmg
        if (e.hp > 0) {
            // M44 玩家方打残蓝机：记录助攻资格，最终由 AI 补刀时结算
            if (this.versusTeams && e.team === 2) {
                e.assistByPlayer = true
            }
            this._explode(e.pos, 6, false)
            events.push({ type: "hit" })
            return
        }

        this._explode(e.pos, 26, true)
        e.alive = false
        this.renderer.update(e.primitive, { opacity: 0 })

        this.kills += 1
        // M44 玩家/僚机击杀计入红队比分（僚机击杀本就归属玩家）
        if (this.versusTeams && e.team === 2) {
            this.teamKills[PLAYER_TEAM] =
                (this.teamKills[PLAYER_TEAM] || 0) + 1
        }
        this.combo = this.comboTimer > 0 ? this.combo + 1 : 1
        this.comboTimer = COMBO_WINDOW
        this.maxCombo = Math.max(this.maxCombo || 0, this.combo)
        const gained = 100 * this.combo
        this.score += gained
        this.missileAmmo = Math.min(this.missileMax, this.missileAmmo + 1)

        const color =
            this.combo >= 4 ? "#f87171" : this.combo >= 2 ? "#fb923c" : "#fde68a"
        this.floaters.push({
            pos: [e.pos[0], e.pos[1] + 1.6, e.pos[2]],
            text:
                this.combo >= 2
                    ? `x${this.combo} +${gained}`
                    : `+${gained}`,
            life: 1.1,
            maxLife: 1.1,
            color
        })
        if (this.floaters.length > 12) this.floaters.shift()

        events.push({
            type: "kill",
            score: gained,
            combo: this.combo,
            wave: this.wave
        })
        this._maybeDrop(e.pos)
        this._onEnemyCleared(e, events)
    }

    /**
     * M23.2 友军（AI 僚机）伤害入口：复用同一套命中/击杀/波次结算。
     * events 由调用方（AllyManager）提供，引擎统一播放音效与飘字。
     */
    damageEnemy(e, dmg, events = []) {
        this._damageEnemy(e, dmg, events)
    }

    /** M43 敌弹命中敌对阵营敌机；返回是否已命中并处理 */
    _enemyBulletHitEnemy(b, events) {
        if (!b.team) return false
        for (const e of this.enemies) {
            if (!e.alive || !e.team || e.team === b.team) continue
            const d = Math.hypot(
                b.pos[0] - e.pos[0],
                b.pos[1] - e.pos[1],
                b.pos[2] - e.pos[2]
            )
            if (d < HIT_DIST) {
                this._deactivateEnemyBullet(b)
                this._damageEnemyByAi(
                    e,
                    AI_TEAM_DAMAGE,
                    events,
                    b.team
                )
                return true
            }
        }
        return false
    }

    /**
     * M43 AI 互射击杀：爆炸/移除/推进波次，但不计玩家分数、连击、导弹与掉落。
     * 玩家与僚机击杀仍走 _damageEnemy（玩家归属）。
     */
    _damageEnemyByAi(e, dmg, events, shooterTeam) {
        if (!e.alive) return
        e.hp -= dmg
        if (e.hp > 0) {
            this._explode(e.pos, 6, false)
            return
        }

        this._explode(e.pos, 26, true)
        e.alive = false
        this.renderer.update(e.primitive, { opacity: 0 })

        this.aiKills += 1
        if (shooterTeam === 1 || shooterTeam === 2) {
            this.teamKills[shooterTeam] =
                (this.teamKills[shooterTeam] || 0) + 1
        }
        // M44 玩家方曾打残这架蓝机、最终由 AI 补刀：记一次助攻
        let assisted = false
        if (e.assistByPlayer && e.team === 2) {
            this.assists += 1
            assisted = true
            // M45 世界空间助攻飘字（与击杀飘字共用 DOM 池）
            this.floaters.push({
                pos: [e.pos[0], e.pos[1] + 1.8, e.pos[2]],
                text: "助攻",
                life: 1.1,
                maxLife: 1.1,
                color: "#67e8f9"
            })
            if (this.floaters.length > 12) this.floaters.shift()
        }
        events.push({
            type: "aiKill",
            team: shooterTeam,
            targetTeam: e.team,
            assist: assisted,
            wave: this.wave
        })
        // 波次清场/回血/补给仍按全局推进（玩家可坐收战场收益）
        this._onEnemyCleared(e, events)
    }

    /** M44 限时赛队伍比分与助攻（玩家固定红队） */
    getVersusScore() {
        return {
            red: this.teamKills[1] || 0,
            blue: this.teamKills[2] || 0,
            assists: this.assists || 0,
            shotdowns: this.shotdowns || 0,
            playerTeam: PLAYER_TEAM
        }
    }

    /**
     * M46 玩家被敌机击坠：蓝队击杀 +1（玩家是红队主力），并累计被击落次数。
     * 撞楼/硬着陆等非战斗坠毁不调用本方法。
     */
    recordPlayerShotDown() {
        this.shotdowns += 1
        this.teamKills[2] = (this.teamKills[2] || 0) + 1
        return {
            blue: this.teamKills[2],
            shotdowns: this.shotdowns
        }
    }

    getFloaters() {
        return this.floaters
    }

    /** 选择前方最近、角度最小的敌机作为锁定目标 */
    _updateLock(model) {
        if (this.missileAmmo <= 0 || model.crashed) {
            this.lockTarget = null
            return
        }
        const f = model.forward
        const p = model.position
        let best = null
        let bestScore = Infinity

        for (const e of this.enemies) {
            if (!e.alive) continue
            // M45 限时赛不锁定红队友军
            if (this.versusTeams && e.team === PLAYER_TEAM) continue
            const dx = e.pos[0] - p[0]
            const dy = e.pos[1] - p[1]
            const dz = e.pos[2] - p[2]
            const dist = Math.hypot(dx, dy, dz)
            if (dist > 240 || dist < 1) continue
            const nx = dx / dist
            const ny = dy / dist
            const nz = dz / dist
            const dot = nx * f[0] + ny * f[1] + nz * f[2]
            if (dot < 0.35) continue
            // 角度权重高，距离权重低
            const score = (1 - dot) * 100 + dist * 0.05
            if (score < bestScore) {
                bestScore = score
                best = e
            }
        }
        this.lockTarget = best
    }

    /** 供引擎在 render 后投影锁定框到屏幕 */
    getLockInfo(renderer) {
        const e = this.lockTarget
        if (!e || !e.alive) return null
        const [sx, sy] = renderer.project(e.pos[0], e.pos[1], e.pos[2])
        const dist = Math.hypot(
            e.pos[0] - this._lastPlayer[0],
            e.pos[1] - this._lastPlayer[1],
            e.pos[2] - this._lastPlayer[2]
        )
        return { sx, sy, dist }
    }

    /**
     * @param {number} dt
     * @param {FlightModel} model
     * @param {boolean} active 比赛进行中
     * @param {Input} input
     * @returns {Array<{type:string}>}
     */
    update(dt, model, active, input) {
        this._time += dt
        this._lastPlayer = model.position
        const events = []
        const params = this._waveParams()

        if (active) {
            if (this.comboTimer > 0) {
                this.comboTimer -= dt
                if (this.comboTimer <= 0) this.combo = 0
            }
            this.missileCd = Math.max(0, this.missileCd - dt)

            // 波次肃清后的休整倒计时，结束进入下一波（达到关卡最大波数则不再增援）
            if (this.waveState === "cleared") {
                if (this.wave >= this.maxWave) {
                    this.waveTimer = 0
                } else {
                    this.waveTimer -= dt
                    if (this.waveTimer <= 0) {
                        this._startWave(model, this.wave + 1)
                        events.push({
                            type: "waveStart",
                            wave: this.wave,
                            count: this._waveEnemyCount()
                        })
                    }
                }
            }
        }

        // 机炮连发
        if (active && !model.crashed) {
            this._fireGun(dt, model, input, events)

            // 导弹（边沿触发）
            if (input.consume("KeyF")) {
                if (
                    this.missileCd <= 0 &&
                    this.missileAmmo > 0 &&
                    this.lockTarget
                ) {
                    this._fireMissile(model)
                    this.missileAmmo -= 1
                    this.missileCd = this.missileCdTime
                    events.push({ type: "missile" })
                }
            }
        }

        this._updateLock(model)

        // 敌机（被击毁后不重生，由波次系统统一补充）
        for (const e of this.enemies) {
            if (!e.alive) continue

            const dx = model.position[0] - e.pos[0]
            const dy = model.position[1] - e.pos[1]
            const dz = model.position[2] - e.pos[2]
            const dist = Math.hypot(dx, dy, dz)

            // 飞离战场的敌机重新部署到玩家前方（不重置击杀计数与当前血量）
            if (active && !model.crashed && dist > ENEMY_REDEPLOY_DIST) {
                const hp = e.hp
                this._spawnEnemy(e, model, false)
                e.hp = hp
                continue
            }

            // 规避计时：导弹锁定或机炮逼近时触发侧向急转 + 爬升
            if (active && !model.crashed) {
                e.evadeCd = Math.max(0, e.evadeCd - dt)
                if (e.evadeTimer > 0) {
                    e.evadeTimer -= dt
                } else if (e.evadeCd <= 0 && this._isUnderThreat(e)) {
                    e.evadeTimer = EVADE_DURATION
                    e.evadeCd = EVADE_COOLDOWN
                    e.evadeDir = Math.random() < 0.5 ? -1 : 1
                }
            }
            const evading = e.evadeTimer > 0

            // 僚机跟随长机编队锚点；长机/无僚机则追击玩家
            const formation = this._formationPoint(e)
            const aimX = formation ? formation[0] : model.position[0]
            const aimY = formation ? formation[1] : model.position[1]
            const aimZ = formation ? formation[2] : model.position[2]
            const mx = aimX - e.pos[0]
            const mz = aimZ - e.pos[2]

            let targetYaw = Math.atan2(-mx, -mz)
            if (evading) targetYaw += e.evadeDir * EVADE_SIDE_ANGLE
            const diff = angleDiff(e.yaw, targetYaw)
            const turnRate = ENEMY_TURN * (evading ? EVADE_TURN_MULT : 1)
            e.yaw += Math.max(
                -turnRate * dt,
                Math.min(turnRate * dt, diff)
            )

            const fx = -Math.sin(e.yaw)
            const fz = -Math.cos(e.yaw)
            e.pos[0] += fx * params.speed * dt
            e.pos[2] += fz * params.speed * dt

            const ground = this.world.heightAt(e.pos[0], e.pos[2]) + 7
            let targetY = formation
                ? Math.max(ground, aimY)
                : Math.max(ground, model.position[1] + 1.5)
            if (evading) targetY += EVADE_CLIMB
            e.pos[1] += (targetY - e.pos[1]) * Math.min(1, dt * 1.2)

            this.renderer.update(e.primitive, {
                vertices: this._transform(e, e.pos, e.yaw)
            })

            // 敌机开火：M43 分队混战优先攻击敌队；否则在射程/前方/高度差内打玩家
            if (active && !model.crashed && !evading) {
                const hLen = Math.hypot(dx, dz) || 1
                const dot = (dx / hLen) * fx + (dz / hLen) * fz
                // M44 分队模式下只有蓝队攻击玩家；红队为友军
                const canShootPlayer =
                    (!this.versusTeams || e.team === 2) &&
                    dist < ENEMY_FIRE_RANGE &&
                    dot > 0.3 &&
                    Math.abs(dy) < 45
                const aiTarget = this._findAiTarget(e)
                if (aiTarget && Math.random() < AI_FIRE_CHANCE) {
                    e.fireCd -= dt
                    if (e.fireCd <= 0) {
                        this._fireEnemyBulletAt(e, aiTarget)
                        e.fireCd =
                            params.fireInterval * rand(0.8, 1.4)
                    }
                } else if (canShootPlayer) {
                    e.fireCd -= dt
                    if (e.fireCd <= 0) {
                        // M48 合作模式：一定概率把火力分给僚机，僚机可被击坠/重生
                        const allyTarget =
                            Math.random() < ALLY_FIRE_CHANCE
                                ? this._findAllyTarget(e)
                                : null
                        if (allyTarget) {
                            this._fireEnemyBulletAt(e, allyTarget)
                        } else {
                            this._fireEnemyBullet(e, model)
                        }
                        e.fireCd =
                            params.fireInterval * rand(0.75, 1.3)
                        events.push({ type: "enemyShoot" })
                    }
                } else {
                    e.fireCd = Math.max(e.fireCd, 0.6)
                }
            }

            // 撞击玩家
            if (active && !model.crashed && dist < RAM_DIST) {
                const hit = this._damagePlayer(RAM_DAMAGE)
                this._explode(e.pos, 22, true)
                e.alive = false
                this.renderer.update(e.primitive, { opacity: 0 })
                events.push({
                    type: "damage",
                    amount: RAM_DAMAGE,
                    shieldAbsorbed: hit.absorbed,
                    from: [e.pos[0], e.pos[1], e.pos[2]]
                })
                this._maybeDrop(e.pos)
                this._onEnemyCleared(e, events)
                if (this.hp <= 0) model.crash("被敌机击落")
            }
        }

        // 玩家机炮子弹
        this._updatePlayerBullets(dt, events)

        // 敌机子弹
        for (const b of this.enemyBullets) {
            if (!b.active) continue
            b.pos[0] += b.vel[0] * dt
            b.pos[1] += b.vel[1] * dt
            b.pos[2] += b.vel[2] * dt
            b.life -= dt

            const ground = this.world.heightAt(b.pos[0], b.pos[2])
            if (b.life <= 0 || b.pos[1] < ground + 0.3) {
                this._deactivateEnemyBullet(b)
                continue
            }

            if (
                active &&
                !model.crashed &&
                Math.hypot(
                    b.pos[0] - model.position[0],
                    b.pos[1] - model.position[1],
                    b.pos[2] - model.position[2]
                ) < ENEMY_BULLET_HIT
            ) {
                this._deactivateEnemyBullet(b)
                const hit = this._damagePlayer(ENEMY_BULLET_DAMAGE)
                this._explode(b.pos, 6, false)
                events.push({
                    type: "enemyHit",
                    amount: ENEMY_BULLET_DAMAGE,
                    shieldAbsorbed: hit.absorbed,
                    from: [b.pos[0], b.pos[1], b.pos[2]]
                })
                if (this.hp <= 0) model.crash("被敌机击落")
                continue
            }

            // M48 敌弹命中友方僚机（仅合作模式；无敌/已击坠时子弹穿透）
            if (this.allyManager) {
                const hitAlly = this.allyManager.tryHitAt(
                    b.pos,
                    HIT_DIST,
                    ALLY_BULLET_DAMAGE,
                    events
                )
                if (hitAlly >= 0) {
                    this._deactivateEnemyBullet(b)
                    this._explode(b.pos, 6, false)
                    continue
                }
            }

            // M43 敌弹命中敌对阵营敌机（AI 互射）
            if (this._enemyBulletHitEnemy(b, events)) continue

            this.renderer.update(b.primitive, {
                x: b.pos[0], y: b.pos[1], z: b.pos[2]
            })
        }

        // 玩家导弹
        for (const m of this.missiles) {
            if (!m.active) continue
            m.life -= dt

            // 追踪目标
            if (m.target && m.target.alive) {
                const desired = normalize3([
                    m.target.pos[0] - m.pos[0],
                    m.target.pos[1] - m.pos[1],
                    m.target.pos[2] - m.pos[2]
                ])
                const cur = normalize3(m.vel)
                const turn = MISSILE_TURN * dt
                const blended = normalize3([
                    cur[0] + (desired[0] - cur[0]) * Math.min(1, turn),
                    cur[1] + (desired[1] - cur[1]) * Math.min(1, turn),
                    cur[2] + (desired[2] - cur[2]) * Math.min(1, turn)
                ])
                m.vel = [
                    blended[0] * m.speed,
                    blended[1] * m.speed,
                    blended[2] * m.speed
                ]
            }

            m.speed = Math.min(MISSILE_SPEED_MAX, m.speed + MISSILE_ACCEL * dt)
            m.pos[0] += m.vel[0] * dt
            m.pos[1] += m.vel[1] * dt
            m.pos[2] += m.vel[2] * dt

            const ground = this.world.heightAt(m.pos[0], m.pos[2])
            let detonated = m.life <= 0 || m.pos[1] < ground + 0.5

            // 命中任意敌机
            if (!detonated) {
                for (const e of this.enemies) {
                    if (!e.alive) continue
                    const d = Math.hypot(
                        m.pos[0] - e.pos[0],
                        m.pos[1] - e.pos[1],
                        m.pos[2] - e.pos[2]
                    )
                    if (d < 7) {
                        detonated = true
                        break
                    }
                }
            }

            if (detonated) {
                this._explode(m.pos, 30, true)
                // 范围伤害
                for (const e of this.enemies) {
                    if (!e.alive) continue
                    const d = Math.hypot(
                        m.pos[0] - e.pos[0],
                        m.pos[1] - e.pos[1],
                        m.pos[2] - e.pos[2]
                    )
                    if (d < MISSILE_BLAST_RADIUS) {
                        this._damageEnemy(
                            e,
                            MISSILE_DAMAGE * this.damageMult,
                            events
                        )
                    }
                }
                this._deactivateMissile(m)
                events.push({ type: "missileHit" })
                continue
            }

            const flicker = 8 + Math.sin(this._time * 40) * 2
            this.renderer.update(m.primitive, {
                x: m.pos[0], y: m.pos[1], z: m.pos[2],
                size: flicker, opacity: 1
            })
        }

        // 补给箱：旋转浮动、临期闪烁、靠近自动拾取
        for (const pk of this.pickups) {
            if (!pk.active) continue
            pk.life -= dt
            if (pk.life <= 0) {
                this._deactivatePickup(pk)
                continue
            }
            pk.spin += dt * 1.6
            pk.pos[1] =
                pk.baseY + Math.sin(this._time * 2.2 + pk.phase) * 0.45
            const blink =
                pk.life < 3
                    ? 0.35 + 0.65 * Math.abs(Math.sin(this._time * 9))
                    : 1
            this.renderer.update(pk.primitive, {
                vertices: transformGeometry(pk.base, pk.out, pk.pos, pk.spin),
                opacity: blink
            })

            if (active && !model.crashed) {
                const d = Math.hypot(
                    pk.pos[0] - model.position[0],
                    pk.pos[1] - model.position[1],
                    pk.pos[2] - model.position[2]
                )
                if (d < PICKUP_RADIUS) {
                    this._collectPickup(pk, events)
                }
            }
        }

        // 粒子
        for (const p of this.particles) {
            if (!p.active) continue
            p.life -= dt
            if (p.life <= 0) {
                this._deactivateParticle(p)
                continue
            }
            p.vel[1] -= 9 * dt
            p.pos[0] += p.vel[0] * dt
            p.pos[1] += p.vel[1] * dt
            p.pos[2] += p.vel[2] * dt
            const k = p.life / p.maxLife
            this.renderer.update(p.primitive, {
                x: p.pos[0], y: p.pos[1], z: p.pos[2],
                opacity: k
            })
        }

        // 击杀飘字生命周期
        for (let i = this.floaters.length - 1; i >= 0; i--) {
            const f = this.floaters[i]
            f.life -= dt
            if (f.life <= 0) this.floaters.splice(i, 1)
        }

        return events
    }
}
