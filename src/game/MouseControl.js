/**
 * 鼠标控制（M31 引入，M35 体验重做）
 *
 * 两种能力：
 * 1. 鼠标摇杆飞行（默认开启，可在设置中关闭，也可按 M 切换）：
 *    光标相对画布中心的位置映射为俯仰/横滚轴（带死区与平滑），
 *    左键按住等效机炮（注入 Input.virtualDown 的 Space）。
 *    激活时隐藏系统光标，改为跟随鼠标的自绘摇杆指示器（外圈 + 舵量圆点），
 *    避免“鼠标一进画面就消失”的困惑。
 * 2. 右键拖拽环视（键盘玩家也可用）：
 *    按住右键拖动临时改变相机环绕角，松开后平滑回正。
 *
 * 仅在游戏进行中（FlightEngine 调 setActive(true)）响应摇杆与开火；
 * 鼠标悬停在按钮/输入框/菜单等可交互元素上时摇杆自动回中并恢复系统指针，
 * 菜单 / 结算 / 失焦时同样回中并松开虚拟按键。
 */

const DEADZONE = 0.12
const STICK_SMOOTH = 9
const ORBIT_SMOOTH = 7
const ORBIT_YAW_LIMIT = 140
const ORBIT_PITCH_MIN = -18
const ORBIT_PITCH_MAX = 42
// 摇杆圆点相对外圈的最大位移（px）
const DOT_TRAVEL = 22

function clamp(v, min, max) {
    return Math.max(min, Math.min(max, v))
}

/** 中心死区：死区内输出 0，死区外线性映射到 0..1 */
function applyDeadzone(v) {
    const a = Math.abs(v)
    if (a <= DEADZONE) return 0
    return Math.sign(v) * ((a - DEADZONE) / (1 - DEADZONE))
}

export default class MouseControl {
    constructor(canvas, input) {
        this.canvas = canvas
        this.input = input

        this.enabled = false // 鼠标飞行开关
        this.active = false // 游戏进行中（racing）

        // 平滑后的摇杆轴：stickY 上为正（抬头），stickX 右为正
        this.stickX = 0
        this.stickY = 0
        this._rawX = 0
        this._rawY = 0

        this.fire = false

        // 右键环视
        this.dragging = false
        this.orbitYaw = 0
        this.orbitPitch = 0
        this._orbitYawTarget = 0
        this._orbitPitchTarget = 0
        this._lastX = 0
        this._lastY = 0

        // 鼠标在视口中的位置（用于自绘指示器）与是否悬停可交互 UI
        this._mouseX = 0
        this._mouseY = 0
        this._uiHover = false

        this._cursor = ""

        // 自绘摇杆指示器（挂到画布父容器，与 HUD 同层但不拦截事件）
        this._indicator = document.createElement("div")
        this._indicator.className = "mouse-stick"
        this._indicator.setAttribute("aria-hidden", "true")
        this._indicator.innerHTML =
            '<span class="ms-ring"></span>' +
            '<span class="ms-center"></span>' +
            '<span class="ms-dot"></span>'
        this._dot = this._indicator.querySelector(".ms-dot")
        const host = canvas.parentElement || document.body
        host.appendChild(this._indicator)

        this._onMove = (e) => {
            this._mouseX = e.clientX
            this._mouseY = e.clientY

            // 右键拖拽：直接累加相机环绕增量（用坐标差，兼容合成事件）
            if (this.dragging) {
                const dx = e.clientX - this._lastX
                const dy = e.clientY - this._lastY
                this._lastX = e.clientX
                this._lastY = e.clientY
                this._orbitYawTarget = clamp(
                    this._orbitYawTarget + dx * 0.28,
                    -ORBIT_YAW_LIMIT,
                    ORBIT_YAW_LIMIT
                )
                this._orbitPitchTarget = clamp(
                    this._orbitPitchTarget + dy * 0.22,
                    ORBIT_PITCH_MIN,
                    ORBIT_PITCH_MAX
                )
                return
            }

            // 悬停在按钮 / 输入 / 菜单遮罩上时不接管摇杆，避免误操纵
            this._uiHover = this._isInteractiveTarget(e.target)
            if (this._uiHover) {
                this._rawX = 0
                this._rawY = 0
                this._updateCursor()
                return
            }

            if (!this.enabled || !this.active) return
            const rect = this.canvas.getBoundingClientRect()
            if (rect.width <= 0 || rect.height <= 0) return
            const cx = rect.left + rect.width / 2
            const cy = rect.top + rect.height / 2
            const nx = (e.clientX - cx) / (rect.width / 2)
            const ny = (e.clientY - cy) / (rect.height / 2)
            this._rawX = clamp(nx, -1, 1)
            this._rawY = clamp(-ny, -1, 1)
        }

        this._onDown = (e) => {
            // 只在点中 3D 画布时接管，避免点 HUD 按钮误开火 / 拖拽
            if (e.target !== this.canvas) return

            if (e.button === 0 && this.enabled && this.active) {
                this.fire = true
                this.input.virtualDown.add("Space")
            } else if (e.button === 2) {
                this.dragging = true
                this._lastX = e.clientX
                this._lastY = e.clientY
                // 环视期间摇杆回中，避免松开后残留舵量
                this._rawX = 0
                this._rawY = 0
                this._updateCursor()
            }
        }

        this._onUp = (e) => {
            if (e.button === 0) {
                this.fire = false
                this.input.virtualDown.delete("Space")
            }
            if (e.button === 2) {
                this.dragging = false
                // 松开后相机平滑回正
                this._orbitYawTarget = 0
                this._orbitPitchTarget = 0
                this._updateCursor()
            }
        }

        this._onLeave = () => {
            this._rawX = 0
            this._rawY = 0
            this.fire = false
            this.input.virtualDown.delete("Space")
            if (this.dragging) {
                this.dragging = false
                this._orbitYawTarget = 0
                this._orbitPitchTarget = 0
            }
            this._updateCursor()
        }

        this._onContextMenu = (e) => {
            if (this.active) e.preventDefault()
        }

        // 用 window 级 pointermove：鼠标移到覆盖在画布上的 HUD 按钮时也能收到，
        // 从而正确判定 UI 悬停并回中（canvas 自身的 mousemove 会被覆盖层挡住）。
        window.addEventListener("pointermove", this._onMove, { passive: true })
        canvas.addEventListener("mousedown", this._onDown)
        window.addEventListener("mouseup", this._onUp)
        canvas.addEventListener("mouseleave", this._onLeave)
        window.addEventListener("blur", this._onLeave)
        canvas.addEventListener("contextmenu", this._onContextMenu)
    }

    _isInteractiveTarget(target) {
        if (!target || !target.closest) return false
        return !!target.closest(
            'button, a, input, select, textarea, label, ' +
                '[role="button"], [data-action], [data-click], ' +
                '.overlay:not(.is-hidden)'
        )
    }

    setEnabled(on) {
        this.enabled = !!on
        if (!this.enabled) this._resetStick()
        this._updateCursor()
        this._updateIndicator()
    }

    setActive(on) {
        const next = !!on
        if (next === this.active) return
        this.active = next
        if (!next) {
            this._resetStick()
            this.fire = false
            this.input.virtualDown.delete("Space")
            this._orbitYawTarget = 0
            this._orbitPitchTarget = 0
            this._uiHover = false
        }
        this._updateCursor()
        this._updateIndicator()
    }

    _resetStick() {
        this._rawX = 0
        this._rawY = 0
        this.stickX = 0
        this.stickY = 0
    }

    _updateCursor() {
        let cursor = ""
        if (this.dragging) {
            cursor = "grabbing"
        } else if (this.enabled && this.active && !this._uiHover) {
            // 系统光标隐藏，由自绘摇杆指示器代替
            cursor = "none"
        }
        if (cursor !== this._cursor) {
            this._cursor = cursor
            this.canvas.style.cursor = cursor
        }
    }

    _updateIndicator() {
        const show =
            this.enabled &&
            this.active &&
            !this.dragging &&
            !this._uiHover
        this._indicator.classList.toggle("is-visible", show)
        this._indicator.classList.toggle("is-dragging", this.dragging)
        if (show) {
            const rect = this.canvas.getBoundingClientRect()
            const x = this._mouseX - rect.left
            const y = this._mouseY - rect.top
            this._indicator.style.transform = `translate3d(${x}px, ${y}px, 0)`
        }
    }

    update(dt) {
        const stickK = Math.min(1, dt * STICK_SMOOTH)
        // 右键拖拽环视时摇杆回中，避免环视与飞行操纵叠加
        const stickActive = this.enabled && this.active && !this.dragging
        const tx = stickActive ? applyDeadzone(this._rawX) : 0
        const ty = stickActive ? applyDeadzone(this._rawY) : 0
        this.stickX += (tx - this.stickX) * stickK
        this.stickY += (ty - this.stickY) * stickK

        const orbitK = Math.min(1, dt * ORBIT_SMOOTH)
        this.orbitYaw +=
            (this._orbitYawTarget - this.orbitYaw) * orbitK
        this.orbitPitch +=
            (this._orbitPitchTarget - this.orbitPitch) * orbitK

        // 圆点随平滑舵量偏移
        if (this._dot) {
            const dx = this.stickX * DOT_TRAVEL
            const dy = -this.stickY * DOT_TRAVEL
            this._dot.style.transform = `translate3d(${dx}px, ${dy}px, 0)`
        }

        this._updateCursor()
        this._updateIndicator()
    }

    dispose() {
        window.removeEventListener("pointermove", this._onMove)
        this.canvas.removeEventListener("mousedown", this._onDown)
        window.removeEventListener("mouseup", this._onUp)
        this.canvas.removeEventListener("mouseleave", this._onLeave)
        window.removeEventListener("blur", this._onLeave)
        this.canvas.removeEventListener("contextmenu", this._onContextMenu)
        this.input.virtualDown.delete("Space")
        if (this._indicator && this._indicator.parentNode) {
            this._indicator.parentNode.removeChild(this._indicator)
        }
    }
}
