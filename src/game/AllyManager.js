// M23.2 AI 僚机（合作作战）
// 友方编队：跟随长机（玩家）侧后锚点，自动搜索前方敌机并开火，
// 命中/击杀复用 CombatManager 的伤害、计分、连击、波次与补给逻辑。
//
// 第一版边界（刻意收敛，保证可上线稳定）：
// - 僚机不会被敌机攻击：敌机火力仍只锁定玩家，避免敌弹阵营判定与击坠重生的复杂度；
// - 僚机不做独立血量/弹药，始终在线，HUD 只展示编队数量；
// - 仅合作模式（coop）启用；对战分队互射（versus）留待后续。
import GeometryBuilder from "./GeometryBuilder"

const MAX_ALLIES = 3
const BULLET_POOL = 24
const BULLET_SPEED = 245
const FIRE_CD = 0.28
const FIRE_CD_JITTER = 0.35
const RANGE = 175
const HIT_DIST = 7
const DAMAGE = 0.8
const FORM_BACK = 13
const FORM_SIDE = 9
const FORM_UP = 2.6
const TURN_RATE = 2.4
const GROUND_CLEAR = 6
// M48 僚机生存状态：血量、击坠后重生延时、重生无敌帧
const ALLY_HP = 60
export const ALLY_RESPAWN = 8
const ALLY_INVULN = 2.5

function clamp(v, min, max) {
    return Math.min(max, Math.max(min, v))
}

function rand(min, max) {
    return min + Math.random() * (max - min)
}

function normalize3(v) {
    const len = Math.hypot(v[0], v[1], v[2]) || 1
    return [v[0] / len, v[1] / len, v[2] / len]
}

function angleDiff(a, b) {
    let d = b - a
    while (d > Math.PI) d -= Math.PI * 2
    while (d < -Math.PI) d += Math.PI * 2
    return d
}

/** 友军低模：与敌机同形，但用青蓝涂装 + 翼尖航行灯区分阵营 */
function buildAllyGeometry() {
    const b = new GeometryBuilder()

    b.addLoft(
        [
            { z: -2.6, rx: 0.02, ry: 0.02, cy: 0.05 },
            { z: -2.0, rx: 0.24, ry: 0.22, cy: 0.05 },
            { z: -1.0, rx: 0.34, ry: 0.3, cy: 0.03 },
            { z: 0.4, rx: 0.32, ry: 0.28, cy: 0 },
            { z: 1.5, rx: 0.2, ry: 0.2, cy: 0.02 },
            { z: 2.1, rx: 0.1, ry: 0.12, cy: 0.03 }
        ],
        12,
        (a) => {
            const up = Math.sin(a)
            if (up > 0.3) return "#0e7490"
            if (up < -0.3) return "#164e63"
            return "#0891b2"
        }
    )

    b.addBox(0, -0.05, 0.25, 5.4, 0.12, 1.15, "#155e75")
    b.addBox(0, 0.05, 1.7, 2.4, 0.1, 0.7, "#0e7490")
    b.addBox(0, 0.55, 1.75, 0.12, 0.9, 0.7, "#155e75")
    b.addBox(0, 0.34, -0.55, 0.34, 0.26, 0.8, "#0c4a6e")
    // 翼尖航行灯（友军青色）
    b.addBox(-2.72, 0.02, 0.25, 0.16, 0.16, 0.16, "#a5f3fc")
    b.addBox(2.72, 0.02, 0.25, 0.16, 0.16, 0.16, "#a5f3fc")

    const data = b.build()
    return { vertices: data.vertices, colors: data.colors }
}

/** 绕 Y 旋转并平移几何到世界坐标（与 CombatManager 一致） */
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

export default class AllyManager {
    constructor(world) {
        this.world = world
        this.renderer = null
        this.allies = []
        this.bullets = []
        this.count = 0
        this._time = 0
    }

    addTo(renderer) {
        this.renderer = renderer
        const geo = buildAllyGeometry()

        for (let i = 0; i < MAX_ALLIES; i++) {
            renderer.addMesh({
                vertices: geo.vertices,
                colors: geo.colors,
                opacity: 0
            })
            this.allies.push({
                primitive: renderer.lastPrimitive,
                base: geo.vertices,
                out: geo.vertices.map(() => [0, 0, 0]),
                pos: [0, -999, 0],
                yaw: 0,
                alive: false,
                hp: ALLY_HP,
                maxHp: ALLY_HP,
                down: false,
                respawn: 0,
                invuln: 0,
                fireCd: 0,
                target: null
            })
        }

        for (let i = 0; i < BULLET_POOL; i++) {
            renderer.addPoint({
                x: 0,
                y: -9999,
                z: 0,
                color: "#67e8f9",
                size: 5,
                opacity: 0
            })
            this.bullets.push({
                primitive: renderer.lastPrimitive,
                active: false,
                pos: [0, 0, 0],
                vel: [0, 0, 0],
                life: 0
            })
        }
    }

    /** 设置本场僚机数量（0 = 隐藏全部） */
    setCount(n) {
        this.count = clamp(Math.round(Number(n) || 0), 0, MAX_ALLIES)
        for (let i = 0; i < this.allies.length; i++) {
            const a = this.allies[i]
            const on = i < this.count
            a.alive = on
            a.down = false
            a.respawn = 0
            a.invuln = 0
            a.hp = ALLY_HP
            a.target = null
            if (!on) {
                a.pos = [0, -999, 0]
                this.renderer?.update(a.primitive, { opacity: 0 })
            }
        }
    }

    /** 比赛开始：把僚机摆到玩家侧后编队位 */
    reset(model) {
        if (!model) return
        for (let i = 0; i < this.count; i++) {
            const a = this.allies[i]
            const anchor = this._anchor(i, model)
            a.pos = anchor
            a.yaw = model.yaw
            a.hp = ALLY_HP
            a.down = false
            a.respawn = 0
            a.invuln = ALLY_INVULN
            a.alive = true
            a.fireCd = rand(0.4, 1.3)
            a.target = null
            this.renderer?.update(a.primitive, {
                vertices: transformGeometry(a.base, a.out, a.pos, a.yaw),
                opacity: 1
            })
        }
        for (const b of this.bullets) this._deactivateBullet(b)
    }

    /** 僚机编队锚点：左右侧后，第三架更靠后、略高 */
    _anchor(index, model) {
        const f = model.forward
        const yaw = model.yaw
        // right = (cos yaw, 0, -sin yaw)，与敌机编队一致
        const rx = Math.cos(yaw)
        const rz = -Math.sin(yaw)
        const side = index === 0 ? -1 : index === 1 ? 1 : 0
        const back = index === 2 ? FORM_BACK + 5 : FORM_BACK
        const up = index === 2 ? FORM_UP + 1.2 : FORM_UP
        return [
            model.position[0] - f[0] * back + rx * side * FORM_SIDE,
            model.position[1] - f[1] * back + up,
            model.position[2] - f[2] * back + rz * side * FORM_SIDE
        ]
    }

    /**
     * 每帧更新编队、索敌、开火与子弹。
     * @param {boolean} active 是否允许开火（比赛进行且玩家未坠毁）
     * @returns {Array} 命中/击杀事件，供引擎播放音效与飘字
     */
    update(dt, model, combat, active) {
        this._time += dt
        const events = []
        if (!this.renderer || this.count === 0 || !model) return events

        for (let i = 0; i < this.count; i++) {
            const a = this.allies[i]
            const anchor = this._anchor(i, model)

            // M48 被击坠：隐藏并倒计时，到点在长机侧后重生（满血 + 短暂无敌）
            if (a.down) {
                a.respawn -= dt
                if (a.respawn <= 0) {
                    const g =
                        this.world.heightAt(anchor[0], anchor[2]) + GROUND_CLEAR
                    a.pos = [
                        anchor[0],
                        Math.max(g, anchor[1]),
                        anchor[2]
                    ]
                    a.yaw = model.yaw
                    a.hp = ALLY_HP
                    a.down = false
                    a.alive = true
                    a.invuln = ALLY_INVULN
                    a.fireCd = rand(0.4, 1.2)
                    a.target = null
                    this.renderer?.update(a.primitive, {
                        vertices: transformGeometry(
                            a.base,
                            a.out,
                            a.pos,
                            a.yaw
                        ),
                        opacity: 1
                    })
                    events.push({
                        type: "allyRespawn",
                        index: i,
                        pos: [a.pos[0], a.pos[1], a.pos[2]]
                    })
                }
                continue
            }
            if (a.invuln > 0) a.invuln = Math.max(0, a.invuln - dt)

            // 地面保护：不钻入地形
            const ground = this.world.heightAt(anchor[0], anchor[2]) + GROUND_CLEAR
            const targetY = Math.max(ground, anchor[1])

            // 指数平滑跟随（帧率无关）
            const k = 1 - Math.exp(-3.4 * dt)
            const dx = anchor[0] - a.pos[0]
            const dy = targetY - a.pos[1]
            const dz = anchor[2] - a.pos[2]
            a.pos[0] += dx * k
            a.pos[1] += dy * k
            a.pos[2] += dz * k

            // 航向：有水平位移时朝移动方向，否则平滑回正到长机航向
            const horiz = Math.hypot(dx, dz)
            let targetYaw = model.yaw
            if (horiz > 0.4) targetYaw = Math.atan2(-dx, -dz)
            const diff = angleDiff(a.yaw, targetYaw)
            a.yaw += clamp(diff, -TURN_RATE * dt, TURN_RATE * dt)

            // 索敌：前方水平锥角内最近的存活敌机
            a.target = null
            if (active && !model.crashed && combat) {
                const afx = -Math.sin(a.yaw)
                const afz = -Math.cos(a.yaw)
                let best = null
                let bestDist = RANGE
                for (const e of combat.enemies) {
                    if (!e.alive) continue
                    // M44 限时赛僚机与玩家同属红队，不锁定友军
                    if (combat.versusTeams && e.team === 1) continue
                    const ex = e.pos[0] - a.pos[0]
                    const ey = e.pos[1] - a.pos[1]
                    const ez = e.pos[2] - a.pos[2]
                    const dist = Math.hypot(ex, ey, ez)
                    if (dist > RANGE || dist < 1) continue
                    const horizLen = Math.hypot(ex, ez) || 1
                    const dotH = (ex * afx + ez * afz) / horizLen
                    if (dotH < 0.1) continue
                    if (dist < bestDist) {
                        bestDist = dist
                        best = e
                    }
                }
                a.target = best

                a.fireCd -= dt
                if (best && a.fireCd <= 0) {
                    this._fire(a, best)
                    a.fireCd = FIRE_CD * (1 + rand(-FIRE_CD_JITTER, FIRE_CD_JITTER))
                }
            } else if (a.fireCd > 0) {
                a.fireCd = Math.max(0, a.fireCd - dt)
            }

            this.renderer.update(a.primitive, {
                vertices: transformGeometry(a.base, a.out, a.pos, a.yaw),
                opacity: 1
            })
        }

        // 友军子弹
        for (const b of this.bullets) {
            if (!b.active) continue
            b.pos[0] += b.vel[0] * dt
            b.pos[1] += b.vel[1] * dt
            b.pos[2] += b.vel[2] * dt
            b.life -= dt

            const ground = this.world.heightAt(b.pos[0], b.pos[2])
            if (b.life <= 0 || b.pos[1] < ground + 0.3) {
                this._deactivateBullet(b)
                continue
            }

            let hit = false
            if (combat) {
                for (const e of combat.enemies) {
                    if (!e.alive) continue
                    // M44 僚机子弹穿透红队友军
                    if (combat.versusTeams && e.team === 1) continue
                    const d = Math.hypot(
                        b.pos[0] - e.pos[0],
                        b.pos[1] - e.pos[1],
                        b.pos[2] - e.pos[2]
                    )
                    if (d < HIT_DIST) {
                        this._deactivateBullet(b)
                        hit = true
                        // 复用玩家伤害/击杀结算（含连击、计分、波次、补给）
                        combat.damageEnemy(e, DAMAGE, events)
                        break
                    }
                }
            }

            if (!hit && b.active) {
                this.renderer.update(b.primitive, {
                    x: b.pos[0],
                    y: b.pos[1],
                    z: b.pos[2]
                })
            }
        }

        return events
    }

    /** M48 僚机受伤；血量归零则击坠、隐藏并进入重生倒计时。返回是否实际扣血 */
    damage(index, amount, events = []) {
        const a = this.allies[index]
        if (!a || a.down || a.invuln > 0 || !a.alive) return false
        a.hp = Math.max(0, a.hp - amount)
        if (a.hp <= 0) {
            a.down = true
            a.alive = false
            a.respawn = ALLY_RESPAWN
            this.renderer?.update(a.primitive, { opacity: 0 })
            events.push({
                type: "allyDown",
                index,
                pos: [a.pos[0], a.pos[1], a.pos[2]]
            })
        }
        return true
    }

    /** 敌机子弹命中检测：返回命中的僚机下标；无敌/已击坠/未命中返回 -1 */
    tryHitAt(pos, radius, amount, events = []) {
        for (let i = 0; i < this.count; i++) {
            const a = this.allies[i]
            if (!a.alive || a.down || a.invuln > 0) continue
            const d = Math.hypot(
                pos[0] - a.pos[0],
                pos[1] - a.pos[1],
                pos[2] - a.pos[2]
            )
            if (d <= radius && this.damage(i, amount, events)) return i
        }
        return -1
    }

    /** 供 HUD 渲染每架僚机的血量 / 重生倒计时 / 无敌状态 */
    getHudStates() {
        const out = []
        for (let i = 0; i < this.count; i++) {
            const a = this.allies[i]
            out.push({
                index: i,
                hp: Math.max(0, Math.round(a.hp)),
                maxHp: ALLY_HP,
                down: !!a.down,
                respawn: Math.max(0, a.respawn),
                invuln: a.invuln > 0
            })
        }
        return out
    }

    _fire(a, target) {
        const b = this.bullets.find((x) => !x.active)
        if (!b || !target) return

        // 朝锁定目标当前位置瞄准，加少量散布（与敌机开火一致）
        const dir = normalize3([
            target.pos[0] - a.pos[0],
            target.pos[1] - a.pos[1],
            target.pos[2] - a.pos[2]
        ])
        const spread = 0.03
        dir[0] += rand(-spread, spread)
        dir[1] += rand(-spread, spread)
        dir[2] += rand(-spread, spread)
        const n = normalize3(dir)

        b.active = true
        b.life = 1.1
        b.pos = [
            a.pos[0] + n[0] * 3.2,
            a.pos[1] + n[1] * 3.2,
            a.pos[2] + n[2] * 3.2
        ]
        b.vel = [
            n[0] * BULLET_SPEED,
            n[1] * BULLET_SPEED,
            n[2] * BULLET_SPEED
        ]
        this.renderer.update(b.primitive, {
            x: b.pos[0],
            y: b.pos[1],
            z: b.pos[2],
            opacity: 1
        })
    }

    _deactivateBullet(b) {
        b.active = false
        b.life = 0
        this.renderer?.update(b.primitive, { opacity: 0 })
    }
}
