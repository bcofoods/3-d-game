/**
 * 键盘输入：持续按下状态 + 单帧边沿触发。
 * 用法：
 *   input.down('KeyW')            // 是否按住
 *   input.consume('KeyR')         // 本帧是否刚按下（消费一次）
 *   每帧逻辑结束后调用 input.endFrame()
 */
export default class Input {
    constructor(target = window) {
        this.target = target
        this.downKeys = new Set()
        this.pressedKeys = new Set()
        // M31 鼠标模拟轴（-1..1）与虚拟按键（如鼠标左键等效 Space）
        this.axes = { pitch: 0, roll: 0, yaw: 0 }
        this.virtualDown = new Set()

        this._onKeyDown = (event) => {
            // 焦点在文本输入框（昵称/留言）时不拦截，保证可正常输入空格与字母
            const target = event.target
            const tag = target && target.tagName
            if (
                tag === "INPUT" ||
                tag === "TEXTAREA" ||
                tag === "SELECT" ||
                (target && target.isContentEditable)
            ) {
                return
            }
            // 阻止方向键 / 空格滚动页面
            if (Input.BLOCK_CODES.has(event.code)) {
                event.preventDefault()
            }
            if (!event.repeat) {
                this.pressedKeys.add(event.code)
            }
            this.downKeys.add(event.code)
        }

        this._onKeyUp = (event) => {
            this.downKeys.delete(event.code)
        }

        this._onBlur = () => {
            this.downKeys.clear()
            this.pressedKeys.clear()
            this.virtualDown.clear()
            this.axes.pitch = 0
            this.axes.roll = 0
            this.axes.yaw = 0
        }

        target.addEventListener("keydown", this._onKeyDown)
        target.addEventListener("keyup", this._onKeyUp)
        window.addEventListener("blur", this._onBlur)
    }

    /** 任意一个按键处于按住状态即返回 true（含鼠标虚拟按键） */
    down(...codes) {
        return codes.some(
            (code) =>
                this.downKeys.has(code) || this.virtualDown.has(code)
        )
    }

    /** 设置鼠标模拟轴，clamp 到 [-1,1] */
    setAxis(name, value) {
        if (!Object.prototype.hasOwnProperty.call(this.axes, name)) return
        const v = Number(value) || 0
        this.axes[name] = Math.max(-1, Math.min(1, v))
    }

    /** 清空鼠标轴与虚拟按键（菜单/结算或失活时调用） */
    clearVirtual() {
        this.virtualDown.clear()
        this.axes.pitch = 0
        this.axes.roll = 0
        this.axes.yaw = 0
    }

    /** 本帧是否刚按下；读取后从边沿集合移除 */
    consume(code) {
        const hit = this.pressedKeys.has(code)
        if (hit) this.pressedKeys.delete(code)
        return hit
    }

    /** 每帧结束时调用，清空未被消费的边沿事件 */
    endFrame() {
        this.pressedKeys.clear()
    }

    dispose() {
        this.target.removeEventListener("keydown", this._onKeyDown)
        this.target.removeEventListener("keyup", this._onKeyUp)
        window.removeEventListener("blur", this._onBlur)
        this.downKeys.clear()
        this.pressedKeys.clear()
        this.virtualDown.clear()
    }
}

Input.BLOCK_CODES = new Set([
    "Space",
    "ArrowUp",
    "ArrowDown",
    "ArrowLeft",
    "ArrowRight"
])
