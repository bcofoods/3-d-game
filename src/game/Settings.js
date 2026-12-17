// 游戏设置：音量 / 画质 / 阴影 / 粒子，localStorage 持久化
const SETTINGS_KEY = "sky-route-settings-v1"

export const DEFAULT_SETTINGS = {
    volume: 0.8,
    quality: "high", // low | medium | high
    shadows: true,
    particles: true,
    mouseFlight: true // M35 鼠标摇杆飞行默认开启（可在设置关闭，或按 M 切换）
}

// 画质档对应的渲染像素比上限
export const QUALITY_DPR = {
    low: 0.75,
    medium: 1,
    high: 2
}

// 重置全部本地存档时需要清除的键（M18 关卡进度键已预留）
export const ALL_SAVE_KEYS = [
    "sky-route-settings-v1",
    "sky-route-livery-v1",
    "sky-route-aircraft-v1",
    "sky-route-best-v1",
    "sky-route-levels-v1",
    "sky-route-battle-v1"
]

export function loadSettings() {
    try {
        const raw = localStorage.getItem(SETTINGS_KEY)
        if (!raw) return { ...DEFAULT_SETTINGS }
        const parsed = JSON.parse(raw)
        return { ...DEFAULT_SETTINGS, ...parsed }
    } catch (e) {
        return { ...DEFAULT_SETTINGS }
    }
}

export function saveSettings(settings) {
    try {
        localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings))
    } catch (e) {
        /* 忽略写入失败 */
    }
}

export function clearAllSaves() {
    ALL_SAVE_KEYS.forEach((k) => {
        try {
            localStorage.removeItem(k)
        } catch (e) {
            /* 忽略 */
        }
    })
}
