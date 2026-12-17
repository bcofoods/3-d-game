/**
 * WebAudio 合成音效（零素材）
 * - 穿环：随连击升高的短促音
 * - 撞地：滤波噪声
 * - 完成：上行琶音
 * - 起飞：两音提示
 * - 引擎：持续锯齿/方波 + 低通，频率随油门变化
 *
 * AudioContext 必须在用户手势后创建，ensure() 会在按键/点击时调用。
 */
export default class AudioManager {
    constructor() {
        this.ctx = null
        this.masterGain = null
        this.masterVolume = 1
        this.engineGain = null
        this.engineFilter = null
        this._osc1 = null
        this._osc2 = null
    }

    /** 设置主音量 0~1（设置中心） */
    setVolume(v) {
        this.masterVolume = Math.max(0, Math.min(1, v))
        if (this.ctx && this.masterGain) {
            this.masterGain.gain.setTargetAtTime(
                this.masterVolume,
                this.ctx.currentTime,
                0.03
            )
        }
    }

    ensure() {
        if (!this.ctx) {
            const AC = window.AudioContext || window.webkitAudioContext
            if (!AC) return false
            try {
                this.ctx = new AC()
                this.masterGain = this.ctx.createGain()
                this.masterGain.gain.value = this.masterVolume
                this.masterGain.connect(this.ctx.destination)
                this._startEngine()
            } catch (e) {
                this.ctx = null
                return false
            }
        }
        if (this.ctx.state === "suspended") {
            this.ctx.resume().catch(() => {})
        }
        return true
    }

    _startEngine() {
        const ctx = this.ctx
        this.engineGain = ctx.createGain()
        this.engineGain.gain.value = 0

        this.engineFilter = ctx.createBiquadFilter()
        this.engineFilter.type = "lowpass"
        this.engineFilter.frequency.value = 360

        this._osc1 = ctx.createOscillator()
        this._osc1.type = "sawtooth"
        this._osc1.frequency.value = 55

        this._osc2 = ctx.createOscillator()
        this._osc2.type = "square"
        this._osc2.frequency.value = 82

        const subGain = ctx.createGain()
        subGain.gain.value = 0.35

        this._osc1.connect(this.engineFilter)
        this._osc2.connect(subGain)
        subGain.connect(this.engineFilter)
        this.engineFilter.connect(this.engineGain)
        this.engineGain.connect(this.masterGain)

        this._osc1.start()
        this._osc2.start()
    }

    /**
     * @param {number} throttle 0~1
     * @param {number} speed m/s
     * @param {boolean} running 是否在比赛中
     */
    setEngine(throttle, speed, running) {
        if (!this.ctx || !this.engineGain) return
        const t = this.ctx.currentTime
        this.engineGain.gain.setTargetAtTime(
            running ? 0.03 : 0,
            t,
            0.15
        )
        const freq = 42 + throttle * 52 + speed * 0.25
        this._osc1.frequency.setTargetAtTime(freq, t, 0.1)
        this._osc2.frequency.setTargetAtTime(freq * 1.5, t, 0.1)
        this.engineFilter.frequency.setTargetAtTime(
            280 + throttle * 650,
            t,
            0.1
        )
    }

    tone(freq, duration, type = "sine", volume = 0.15, slideTo = null, delay = 0) {
        if (!this.ctx) return
        const ctx = this.ctx
        const t = ctx.currentTime + delay
        const osc = ctx.createOscillator()
        const gain = ctx.createGain()

        osc.type = type
        osc.frequency.setValueAtTime(freq, t)
        if (slideTo) {
            osc.frequency.exponentialRampToValueAtTime(slideTo, t + duration)
        }

        gain.gain.setValueAtTime(0.0001, t)
        gain.gain.exponentialRampToValueAtTime(volume, t + 0.012)
        gain.gain.exponentialRampToValueAtTime(0.0001, t + duration)

        osc.connect(gain)
        gain.connect(this.masterGain || ctx.destination)
        osc.start(t)
        osc.stop(t + duration + 0.03)
    }

    ring(combo) {
        const base = 620 + Math.min(combo, 8) * 70
        this.tone(base, 0.12, "triangle", 0.18, base * 1.5)
        this.tone(base * 1.5, 0.2, "sine", 0.1, base * 2, 0.05)
    }

    crash() {
        if (!this.ctx) return
        const ctx = this.ctx
        const duration = 0.5
        const buffer = ctx.createBuffer(
            1,
            Math.floor(ctx.sampleRate * duration),
            ctx.sampleRate
        )
        const data = buffer.getChannelData(0)
        for (let i = 0; i < data.length; i++) {
            data[i] = (Math.random() * 2 - 1) * (1 - i / data.length)
        }
        const source = ctx.createBufferSource()
        source.buffer = buffer

        const filter = ctx.createBiquadFilter()
        filter.type = "lowpass"
        filter.frequency.value = 750

        const gain = ctx.createGain()
        gain.gain.value = 0.22

        source.connect(filter)
        filter.connect(gain)
        gain.connect(this.masterGain || ctx.destination)
        source.start()
    }

    /** 机炮：短促方波下滑 */
    shoot() {
        this.tone(920, 0.07, "square", 0.05, 240)
    }

    /** 命中敌机：金属短音 */
    hit() {
        this.tone(320, 0.06, "sawtooth", 0.07, 140)
    }

    /** 敌机开火：低沉短促 */
    enemyShoot() {
        this.tone(200, 0.12, "square", 0.045, 90)
    }

    /** 玩家被击中：闷响 */
    playerHit() {
        this.tone(150, 0.2, "square", 0.1, 55)
    }

    /** 导弹发射：上升呼啸 */
    missile() {
        this.tone(260, 0.42, "sawtooth", 0.07, 920)
    }

    /** 新一波开始：两声上行号角 */
    waveStart() {
        this.tone(523, 0.12, "triangle", 0.09)
        this.tone(784, 0.2, "triangle", 0.09, null, 0.12)
    }

    /** 波次肃清：上行琶音 */
    waveClear() {
        ;[523, 659, 784, 1046].forEach((f, i) => {
            this.tone(f, 0.16, "triangle", 0.08, null, i * 0.09)
        })
    }

    /** 拾取补给：明亮双音 */
    pickup() {
        this.tone(660, 0.1, "triangle", 0.1)
        this.tone(990, 0.18, "triangle", 0.09, null, 0.08)
    }

    /** 爆炸：滤波噪声，比撞地更响更长 */
    explosion(volume = 0.28) {
        if (!this.ctx) return
        const ctx = this.ctx
        const duration = 0.65
        const buffer = ctx.createBuffer(
            1,
            Math.floor(ctx.sampleRate * duration),
            ctx.sampleRate
        )
        const data = buffer.getChannelData(0)
        for (let i = 0; i < data.length; i++) {
            data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / data.length, 1.6)
        }
        const source = ctx.createBufferSource()
        source.buffer = buffer

        const filter = ctx.createBiquadFilter()
        filter.type = "lowpass"
        filter.frequency.setValueAtTime(1400, ctx.currentTime)
        filter.frequency.exponentialRampToValueAtTime(180, ctx.currentTime + duration)

        const gain = ctx.createGain()
        gain.gain.value = volume

        source.connect(filter)
        filter.connect(gain)
        gain.connect(this.masterGain || ctx.destination)
        source.start()
    }

    finish() {
        const notes = [523.25, 659.25, 783.99, 1046.5]
        notes.forEach((f, i) => {
            this.tone(f, 0.28, "triangle", 0.16, null, i * 0.12)
        })
    }

    start() {
        this.tone(440, 0.1, "triangle", 0.14, 660)
    }

    /** 主轮接地：低频闷响 */
    land() {
        this.tone(110, 0.28, "sine", 0.22, 52)
        this.tone(180, 0.12, "triangle", 0.08, 90, 0.02)
    }
}
