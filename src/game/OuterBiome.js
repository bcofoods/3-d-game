/**
 * M32 外围地貌规划（纯函数、确定性）
 *
 * 流式区块（ChunkStream）与 World.heightAt 共用同一套规划结果：
 * - 两条沿 Z 蜿蜒的河流（全局连续，跨 chunk 不断裂）；
 * - 远处低频山脉（高度由 World 叠加，雪线由地形色处理）；
 * - 每个外围 chunk 按种子决定 草地 / 密林 / 村庄 / 小镇，
 *   聚落中心内缩在 chunk 内，压平半径不跨块，避免边界台阶。
 *
 * 本模块不依赖渲染器 / World，可被 Node 直接导入做确定性测试。
 */

export const CHUNK = 240
export const CORE_INDEX = [-1, 0]

// 河流：两条不同相位的蜿蜒中心线（x 随 z 变化）
const RIVER_SEEDS = [1.7, 4.2]
export const RIVER_HALF_WIDTH = 6 // 河床半宽（水面核心区）
export const RIVER_VALLEY_WIDTH = 30 // 河谷缓坡外缘（超过则回到原地形）
export const RIVER_WATER_WIDTH = 22 // 水面条带宽度

// 聚落压平 / 选址
export const TOWN_RADIUS = 50
export const VILLAGE_RADIUS = 32
const CENTER_INSET = 62 // 中心距 chunk 边缘的最小距离，保证压平不跨块

function clamp(v, min, max) {
    return Math.min(max, Math.max(min, v))
}

function smooth(t) {
    t = clamp(t, 0, 1)
    return t * t * (3 - 2 * t)
}

function hash2(x, z) {
    const n = Math.sin(x * 127.1 + z * 311.7) * 43758.5453123
    return n - Math.floor(n)
}

function valueNoise(x, z) {
    const xi = Math.floor(x)
    const zi = Math.floor(z)
    const xf = x - xi
    const zf = z - zi
    const a = hash2(xi, zi)
    const b = hash2(xi + 1, zi)
    const c = hash2(xi, zi + 1)
    const d = hash2(xi + 1, zi + 1)
    const u = smooth(xf)
    const v = smooth(zf)
    return (
        a * (1 - u) * (1 - v) +
        b * u * (1 - v) +
        c * (1 - u) * v +
        d * u * v
    )
}

function mulberry32(seed) {
    let a = seed >>> 0
    return function () {
        a |= 0
        a = (a + 0x6d2b79f5) | 0
        let t = Math.imul(a ^ (a >>> 15), 1 | a)
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
}

/** 某条河在 z 处的中心 x */
export function riverCenterX(z, seed) {
    return (
        Math.sin(z * 0.0032 + seed) * 118 +
        Math.sin(z * 0.0011 + seed * 2.3) * 68
    )
}

/** 到最近河流中心线的水平距离（米） */
export function riverDistance(x, z) {
    let d = Infinity
    for (const seed of RIVER_SEEDS) {
        d = Math.min(d, Math.abs(x - riverCenterX(z, seed)))
    }
    return d
}

/** 山脉权重 0..1：r>430 渐入，低频噪声形成连绵山脊 */
export function mountainMask(x, z) {
    const r = Math.hypot(x, z)
    const far = smooth((r - 430) / 260)
    if (far <= 0) return 0
    const n = valueNoise(x * 0.0016 + 31, z * 0.0016 - 17)
    const ridge = smooth((n - 0.58) / 0.22)
    return far * ridge
}

/**
 * 规划一个 chunk 的地貌类型与聚落中心。
 * 返回 null 表示核心 chunk（由 World 手工构建）。
 */
export function planChunk(cx, cz) {
    if (CORE_INDEX.includes(cx) && CORE_INDEX.includes(cz)) return null

    const seed = (cx * 73856093) ^ (cz * 19349663)
    const rnd = mulberry32(seed >>> 0)

    const roll = rnd()
    let kind = "grass"
    if (roll < 0.1) kind = "town"
    else if (roll < 0.27) kind = "village"
    else if (roll < 0.5) kind = "forest"

    const x0 = cx * CHUNK
    const z0 = cz * CHUNK
    const centerX = x0 + CENTER_INSET + rnd() * (CHUNK - CENTER_INSET * 2)
    const centerZ = z0 + CENTER_INSET + rnd() * (CHUNK - CENTER_INSET * 2)

    return {
        cx,
        cz,
        seed: seed >>> 0,
        kind,
        centerX,
        centerZ,
        radius:
            kind === "town"
                ? TOWN_RADIUS
                : kind === "village"
                  ? VILLAGE_RADIUS
                  : 0
    }
}

/** 该 chunk 是否有河流穿过（用于决定是否生成水面条带） */
export function chunkHasRiver(cx, cz) {
    const x0 = cx * CHUNK
    const z0 = cz * CHUNK
    for (let z = z0; z <= z0 + CHUNK; z += 24) {
        for (const seed of RIVER_SEEDS) {
            const rx = riverCenterX(z, seed)
            if (rx > x0 - RIVER_HALF_WIDTH - 6 && rx < x0 + CHUNK + RIVER_HALF_WIDTH + 6) {
                return true
            }
        }
    }
    return false
}

export { valueNoise, smooth, clamp, mulberry32 }
