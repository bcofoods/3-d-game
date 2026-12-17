/**
 * 战机涂装（M15）
 *
 * 颜色角色：
 * - radome 雷达罩 / back 机背 / belly 机腹 / side 机身侧面 / stripe 识别条
 * - wingRoot 翼根 / wingTip 翼尖 / wingLow 翼下
 * - tailRoot 垂尾根 / tailTip 垂尾尖 / canopy 座舱盖
 *
 * 预设完整给出所有角色；自定义只暴露 6 个主色，其余由主色派生。
 * 持久化到 localStorage，键名 sky-route-livery-v1。
 */

export const LIVERY_STORAGE_KEY = "sky-route-livery-v1"

/** UI 可编辑的 6 个主色（label 用于色板标题） */
export const EDITABLE_FIELDS = [
    { key: "side", label: "机身" },
    { key: "back", label: "机背" },
    { key: "belly", label: "机腹" },
    { key: "stripe", label: "饰条" },
    { key: "wingRoot", label: "翼根" },
    { key: "wingTip", label: "翼尖" }
]

const HEX_RE = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i

export function hexToRgb(hex) {
    if (!hex || typeof hex !== "string") return [148, 163, 184]
    let h = hex.trim()
    if (h[0] === "#") h = h.slice(1)
    if (h.length === 3) {
        h = h
            .split("")
            .map((c) => c + c)
            .join("")
    }
    const n = parseInt(h, 16)
    if (Number.isNaN(n) || h.length !== 6) return [148, 163, 184]
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

export function rgbToHex(r, g, b) {
    const to = (v) =>
        Math.max(0, Math.min(255, Math.round(v)))
            .toString(16)
            .padStart(2, "0")
    return `#${to(r)}${to(g)}${to(b)}`
}

export function mixHex(a, b, t) {
    const ca = hexToRgb(a)
    const cb = hexToRgb(b)
    return rgbToHex(
        ca[0] + (cb[0] - ca[0]) * t,
        ca[1] + (cb[1] - ca[1]) * t,
        ca[2] + (cb[2] - ca[2]) * t
    )
}

export const lighten = (hex, t) => mixHex(hex, "#ffffff", t)
export const darken = (hex, t) => mixHex(hex, "#000000", t)

function hslToHex(h, s, l) {
    s /= 100
    l /= 100
    const k = (n) => (n + h / 30) % 12
    const a = s * Math.min(l, 1 - l)
    const f = (n) =>
        l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)))
    return rgbToHex(f(0) * 255, f(8) * 255, f(4) * 255)
}

/** 内置预设（与 M14 前的默认灰蓝涂装保持一致） */
export const LIVERIES = [
    {
        id: "default",
        name: "战隼灰",
        colors: {
            radome: "#e2e8f0",
            back: "#64748b",
            belly: "#cbd5e1",
            side: "#94a3b8",
            stripe: "#f97316",
            wingRoot: "#3b5bdb",
            wingTip: "#f97316",
            wingLow: "#2740a8",
            tailRoot: "#3b5bdb",
            tailTip: "#f97316",
            canopy: "#0b1220"
        }
    },
    {
        id: "airline",
        name: "银白民航",
        colors: {
            radome: "#ffffff",
            back: "#cbd5e1",
            belly: "#f8fafc",
            side: "#e8edf3",
            stripe: "#2563eb",
            wingRoot: "#dbe4ee",
            wingTip: "#94a3b8",
            wingLow: "#94a3b8",
            tailRoot: "#dbe4ee",
            tailTip: "#2563eb",
            canopy: "#1e293b"
        }
    },
    {
        id: "stealth",
        name: "暗夜隐身",
        colors: {
            radome: "#475569",
            back: "#1e293b",
            belly: "#475569",
            side: "#334155",
            stripe: "#38bdf8",
            wingRoot: "#1e293b",
            wingTip: "#334155",
            wingLow: "#0f172a",
            tailRoot: "#1e293b",
            tailTip: "#38bdf8",
            canopy: "#020617"
        }
    },
    {
        id: "crimson",
        name: "赤焰",
        colors: {
            radome: "#fecaca",
            back: "#7f1d1d",
            belly: "#fca5a5",
            side: "#b91c1c",
            stripe: "#fde047",
            wingRoot: "#7f1d1d",
            wingTip: "#f97316",
            wingLow: "#450a0a",
            tailRoot: "#7f1d1d",
            tailTip: "#f97316",
            canopy: "#450a0a"
        }
    },
    {
        id: "gold",
        name: "鎏金",
        colors: {
            radome: "#fef3c7",
            back: "#78350f",
            belly: "#fde68a",
            side: "#b45309",
            stripe: "#fff7ed",
            wingRoot: "#92400e",
            wingTip: "#fbbf24",
            wingLow: "#451a03",
            tailRoot: "#92400e",
            tailTip: "#fbbf24",
            canopy: "#451a03"
        }
    },
    {
        id: "forest",
        name: "丛林",
        colors: {
            radome: "#d6d3a3",
            back: "#365314",
            belly: "#a3a380",
            side: "#4d7c0f",
            stripe: "#a16207",
            wingRoot: "#3f6212",
            wingTip: "#84cc16",
            wingLow: "#1a2e05",
            tailRoot: "#3f6212",
            tailTip: "#a16207",
            canopy: "#1a2e05"
        }
    }
]

export const DEFAULT_LIVERY = LIVERIES[0]

/**
 * 合并并补全涂装：非法值回退默认；未显式给出的派生角色由主色推导。
 * @param {object} input 完整或部分颜色
 */
export function normalizeLivery(input) {
    const src = input && typeof input === "object" ? input : {}
    const base = { ...DEFAULT_LIVERY.colors }
    const merged = { ...base }
    for (const key of Object.keys(base)) {
        const v = src[key]
        if (typeof v === "string" && HEX_RE.test(v.trim())) {
            merged[key] = v.trim()
        }
    }
    // 派生角色（仅当输入未显式提供时）
    if (!src.radome) merged.radome = lighten(merged.side, 0.38)
    if (!src.wingLow) merged.wingLow = darken(merged.wingRoot, 0.32)
    if (!src.tailRoot) merged.tailRoot = merged.wingRoot
    if (!src.tailTip) merged.tailTip = merged.wingTip
    return merged
}

/** 生成一套协调的随机涂装（主色 + 互补饰条） */
export function randomLivery() {
    const hue = Math.floor(Math.random() * 360)
    const side = hslToHex(hue, 42 + Math.random() * 18, 42 + Math.random() * 10)
    const stripe = hslToHex((hue + 170 + Math.random() * 30) % 360, 85, 60)
    const wingRoot = darken(side, 0.12)
    const wingTip = stripe
    return normalizeLivery({
        side,
        back: darken(side, 0.2),
        belly: lighten(side, 0.32),
        stripe,
        wingRoot,
        wingTip
    })
}

/** 读取本地保存的涂装；损坏或无记录时返回默认 */
export function loadLivery() {
    try {
        const raw = localStorage.getItem(LIVERY_STORAGE_KEY)
        if (!raw) return { presetId: DEFAULT_LIVERY.id, colors: { ...DEFAULT_LIVERY.colors } }
        const obj = JSON.parse(raw)
        const colors = normalizeLivery(obj && obj.colors)
        const presetId =
            obj && typeof obj.presetId === "string" ? obj.presetId : "custom"
        return { presetId, colors }
    } catch {
        return { presetId: DEFAULT_LIVERY.id, colors: { ...DEFAULT_LIVERY.colors } }
    }
}

export function saveLivery(presetId, colors) {
    try {
        localStorage.setItem(
            LIVERY_STORAGE_KEY,
            JSON.stringify({ presetId, colors })
        )
    } catch {
        /* 隐私模式等场景下静默失败 */
    }
}
