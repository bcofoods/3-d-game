/**
 * 街机飞行模型（M0）
 *
 * 坐标系：Y 向上，机头默认朝 -Z。
 * 姿态用 yaw（绕 Y）/ pitch（绕 X）/ roll（绕 Z）欧拉角，
 * 旋转顺序 R = Ry(yaw) * Rx(pitch) * Rz(roll)。
 *
 * 这是简化的运动学模型，没有升力/失速/重力，手感后续可在此迭代。
 */

const DEG = Math.PI / 180
const clamp = (v, min, max) => Math.min(max, Math.max(min, v))

// 空域边界（与 World 的边界线一致）；M26 起可按模式放宽（自由飞行无限）
export const AIRSPACE_LIMIT = 245

// 起落架 / 滑跑参数
export const GEAR_HEIGHT = 0.72   // 飞机中心到地面（轮子接地）
export const ROTATE_SPEED = 33    // 抬轮速度 m/s（约 119km/h）
const GROUND_MAX_PITCH = 0.26     // 地面最大抬头角（约 15°）
const LAND_SINK_LIMIT = 16         // 允许着陆的最大下沉率 m/s

// 机型飞行性能默认值（= M13 平衡值，保证旧单测与默认手感不变）
export const DEFAULT_PERF = {
    cruise: 24,        // 巡航速度 m/s
    maxSpeed: 52,      // 加力最大速度 m/s
    accel: 0.8,        // 空中速度逼近系数
    pitchRate: 1.15,   // 俯仰角速度
    rollRate: 2.8,     // 横滚角速度
    yawRate: 0.85,     // 手动偏航系数
    rotateSpeed: ROTATE_SPEED, // 抬轮速度
    brake: 42,         // 地面刹车减速度
    groundAccel: 1.5   // 地面加速逼近系数
}

export default class FlightModel {
    constructor(perf) {
        this.perf = { ...DEFAULT_PERF, ...(perf || {}) }
        this.airspaceLimit = AIRSPACE_LIMIT
        this.reset(6)
    }

    /** 切换机型性能（ready 状态下调用，不重置位置） */
    setPerf(perf) {
        this.perf = { ...this.perf, ...(perf || {}) }
    }

    /**
     * @param {number} startY 初始高度（飞机中心）
     * @param {boolean} onGround 是否从跑道地面滑跑开始
     */
    reset(startY = 6, onGround = false) {
        this.position = [0, startY, 0]
        this.yaw = 0
        this.pitch = 0
        this.roll = 0
        this.speed = onGround ? 0 : 30
        this.throttle = onGround ? 0 : 0.62
        this.crashed = false
        this.crashReason = ""
        this.crashTimer = 0
        this.time = 0

        // 地面滑跑 / 起落架
        this.onGround = onGround
        // 起飞滑跑时自动推油门；着陆滑跑默认收油门（可 W/Shift 复飞）
        this.takeoffRoll = onGround
        this.gearDown = true
        this.gearAnim = 1
        this.justLanded = false
        this.justLifted = false

        this.yawRate = 0
        this._prevYaw = 0

        this._updateTrig()
    }

    /** 把飞机放到当前 x/z 的地面上（初始待飞） */
    placeOnGround(groundAt) {
        const gy = groundAt(this.position[0], this.position[2])
        this.reset(gy + GEAR_HEIGHT, true)
    }

    /** 空中收放起落架；地面强制放下 */
    toggleGear() {
        if (this.onGround) return
        this.gearDown = !this.gearDown
    }

    crash(reason) {
        this.crashed = true
        this.crashReason = reason
        this.crashTimer = 1.1
    }

    _updateTrig() {
        this._trig = {
            cy: Math.cos(this.yaw),
            sy: Math.sin(this.yaw),
            cp: Math.cos(this.pitch),
            sp: Math.sin(this.pitch),
            cr: Math.cos(this.roll),
            sr: Math.sin(this.roll)
        }
    }

    /** 机头朝向（单位向量） */
    get forward() {
        const { cp, sp, sy, cy } = this._trig
        return [-cp * sy, sp, -cp * cy]
    }

    /** 航向角（度，0 = 朝北 -Z，顺时针增加） */
    get headingDeg() {
        return ((-this.yaw / DEG) % 360 + 360) % 360
    }

    /**
     * 把飞机局部坐标变换到世界坐标（含平移），结果写入 out。
     * 供 PlaneGeometry 每帧变换顶点使用。
     */
    transform(x, y, z, out) {
        const { cy, sy, cp, sp, cr, sr } = this._trig

        // Rz(roll)
        const x1 = x * cr - y * sr
        const y1 = x * sr + y * cr

        // Rx(pitch)
        const y2 = y1 * cp - z * sp
        const z2 = y1 * sp + z * cp

        // Ry(yaw)
        out[0] = x1 * cy + z2 * sy + this.position[0]
        out[1] = y2 + this.position[1]
        out[2] = -x1 * sy + z2 * cy + this.position[2]
        return out
    }

    /**
     * 把局部方向向量（如顶点法线）旋转到世界空间，不含平移；结果写入 out。
     * 旋转顺序与 transform 完全一致（Rz(roll)→Rx(pitch)→Ry(yaw)），
     * 供 PlaneGeometry 每帧把平滑法线随姿态一起变换。
     */
    transformDirection(x, y, z, out) {
        const { cy, sy, cp, sp, cr, sr } = this._trig

        const x1 = x * cr - y * sr
        const y1 = x * sr + y * cr

        const y2 = y1 * cp - z * sp
        const z2 = y1 * sp + z * cp

        out[0] = x1 * cy + z2 * sy
        out[1] = y2
        out[2] = -x1 * sy + z2 * cy
        return out
    }

    /**
     * @param {number} dt 帧间隔（秒，已 clamp）
     * @param {Input} input
     * @param {(x:number,z:number)=>number} groundAt 地形高度查询
     */
    update(dt, input, groundAt) {
        this.time += dt

        // 偏航角速度（HUD 的 G 力估算用，滞后一帧无妨）
        this.yawRate = (this.yaw - this._prevYaw) / Math.max(dt, 1e-4)
        this._prevYaw = this.yaw

        // 坠毁倒计时结束后在当前位置上方重生
        if (this.crashed) {
            this.crashTimer -= dt
            if (this.crashTimer <= 0) {
                const groundY = groundAt(this.position[0], this.position[2])
                this.reset(groundY + 5)
            }
            return
        }

        // 起落架收放动画（地面强制放下）
        if (this.onGround) this.gearDown = true
        const gearTarget = this.gearDown ? 1 : 0
        this.gearAnim += (gearTarget - this.gearAnim) * Math.min(1, dt * 3.5)

        // 地面滑跑分支（起飞 / 着陆后）
        if (this.onGround) {
            this._updateGround(dt, input, groundAt)
            return
        }

        // 油门：Shift 加力，松开回到巡航
        const boosting = input.down("ShiftLeft", "ShiftRight")
        const targetThrottle = boosting ? 1 : 0.62
        this.throttle += (targetThrottle - this.throttle) * Math.min(1, dt * 2.2)

        // 速度向目标平滑逼近（巡航 ~ 加力，街机节奏）
        const targetSpeed =
            this.perf.cruise +
            this.throttle * (this.perf.maxSpeed - this.perf.cruise)
        this.speed +=
            (targetSpeed - this.speed) * Math.min(1, dt * this.perf.accel)

        // 俯仰：W / ↑ 拉杆抬头，S / ↓ 推杆低头；M31 叠加鼠标摇杆（上为正）
        const mousePitch = (input.axes && input.axes.pitch) || 0
        const pitchInput = clamp(
            (input.down("KeyW", "ArrowUp") ? 1 : 0) -
                (input.down("KeyS", "ArrowDown") ? 1 : 0) +
                mousePitch,
            -1,
            1
        )
        this.pitch = clamp(
            this.pitch + pitchInput * this.perf.pitchRate * dt,
            -1.05,
            1.05
        )

        // 横滚：A / ← 左滚（正），D / → 右滚（负）；M31 鼠标右为正，需取负叠加
        const mouseRoll = (input.axes && input.axes.roll) || 0
        const rollInput = clamp(
            (input.down("KeyA", "ArrowLeft") ? 1 : 0) -
                (input.down("KeyD", "ArrowRight") ? 1 : 0) -
                mouseRoll,
            -1,
            1
        )
        if (rollInput !== 0) {
            this.roll = clamp(
                this.roll + rollInput * this.perf.rollRate * dt,
                -1.25,
                1.25
            )
        } else {
            const back = 2.4 * dt
            if (Math.abs(this.roll) <= back) {
                this.roll = 0
            } else {
                this.roll -= Math.sign(this.roll) * back
            }
        }

        // 偏航：横滚联动转弯（街机手感）。yaw 增大 = 机头向左（-X），
        // 故左滚 roll>0 时 yaw 增大；Q/E 为手动方向舵，按标准 Q 左、E 右，
        // 右舵输入为正、yaw 减小。
        const rightRudder =
            (input.down("KeyE") ? 1 : 0) - (input.down("KeyQ") ? 1 : 0)
        const turnRate = this.roll * 1.2 - rightRudder * this.perf.yawRate
        this.yaw += turnRate * dt

        // 位置积分
        const f = this.forward
        this.position[0] += f[0] * this.speed * dt
        this.position[1] += f[1] * this.speed * dt
        this.position[2] += f[2] * this.speed * dt

        // 接地判定：起落架放下、下沉率与姿态合格则进入滑跑，否则坠毁
        const groundY = groundAt(this.position[0], this.position[2])
        const floorY = groundY + GEAR_HEIGHT
        if (this.position[1] <= floorY) {
            const sink = this.forward[1] * this.speed
            const badAttitude = this.pitch > 0.4 || Math.abs(this.roll) > 0.5
            if (!this.gearDown) {
                this.crash("未放起落架着陆")
                return
            }
            if (sink < -LAND_SINK_LIMIT) {
                this.crash("硬着陆")
                return
            }
            if (badAttitude) {
                this.crash("着陆姿态错误")
                return
            }
            this.position[1] = floorY
            this.onGround = true
            this.takeoffRoll = false
            this.pitch = 0
            this.roll = 0
            this.throttle = 0
            this.justLanded = true
            this._updateTrig()
            return
        }
        if (this.position[1] < groundY + 0.25) {
            this.crash("撞击地面")
            return
        }

        // 空域边界（自由飞行可放宽到 Infinity）
        const limit = this.airspaceLimit
        if (
            Math.abs(this.position[0]) > limit ||
            Math.abs(this.position[2]) > limit
        ) {
            this.crash("飞出训练空域")
        }

        this._updateTrig()
    }

    /** 地面滑跑：自动加速、方向舵、抬轮离地、刹车 */
    _updateGround(dt, input, groundAt) {
        const boosting = input.down("ShiftLeft", "ShiftRight")
        const braking = input.down("KeyS", "ArrowDown")
        // M31 鼠标上推（摇杆）等效 W：加速并在达到抬轮速度后拉杆
        const mousePitch = (input.axes && input.axes.pitch) || 0
        const pitchInput =
            input.down("KeyW", "ArrowUp") || mousePitch > 0.15 ? 1 : 0

        // 油门：刹车优先；起飞滑跑自动推油门；着陆滑跑默认收油，W/Shift 可复飞
        let targetThrottle
        if (braking) {
            targetThrottle = 0
        } else if (this.takeoffRoll) {
            targetThrottle = boosting ? 1 : 0.72
        } else {
            targetThrottle = boosting || pitchInput > 0 ? (boosting ? 1 : 0.72) : 0
        }
        this.throttle += (targetThrottle - this.throttle) * Math.min(1, dt * 2.2)

        // 油门低时减速（着陆滑跑），否则加速到巡航速度
        const targetSpeed =
            this.throttle > 0.25
                ? this.perf.cruise +
                  this.throttle * (this.perf.maxSpeed - this.perf.cruise)
                : 0
        this.speed +=
            (targetSpeed - this.speed) *
            Math.min(1, dt * this.perf.groundAccel)

        // S / ↓ 刹车：额外强制减速
        if (braking) {
            this.speed = Math.max(0, this.speed - this.perf.brake * dt)
        }

        // 地面方向舵：D/→/E/鼠标右为右舵（yaw 减小，机头向 +X），
        // A/←/Q 为左舵（yaw 增大）；地面不做横滚。
        const mouseYaw = (input.axes && input.axes.yaw) || 0
        const rightRudder = clamp(
            (input.down("KeyD", "ArrowRight") ? 1 : 0) -
                (input.down("KeyA", "ArrowLeft") ? 1 : 0) +
                (input.down("KeyE") ? 1 : 0) -
                (input.down("KeyQ") ? 1 : 0) +
                mouseYaw,
            -1,
            1
        )
        this.yaw -= rightRudder * 0.55 * dt
        this.roll = 0

        // 达到抬轮速度后，按住 W 拉杆抬头
        const canRotate = this.speed >= this.perf.rotateSpeed
        if (canRotate && pitchInput > 0) {
            this.pitch = clamp(
                this.pitch + this.perf.pitchRate * dt,
                0,
                GROUND_MAX_PITCH
            )
        } else {
            this.pitch = Math.max(0, this.pitch - 1.6 * dt)
        }

        const f = this.forward
        this.position[0] += f[0] * this.speed * dt
        this.position[2] += f[2] * this.speed * dt

        // 轮子贴地
        const gy = groundAt(this.position[0], this.position[2])
        this.position[1] = gy + GEAR_HEIGHT

        // 抬头且速度足够 → 离地
        if (this.pitch > 0.14 && this.speed >= this.perf.rotateSpeed) {
            this.onGround = false
            this.takeoffRoll = false
            this.position[1] += 0.12
            this.justLifted = true
        }

        if (
            Math.abs(this.position[0]) > this.airspaceLimit ||
            Math.abs(this.position[2]) > this.airspaceLimit
        ) {
            this.crash("飞出训练空域")
            return
        }

        this._updateTrig()
    }
}
