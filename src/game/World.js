/**
 * 程序化世界（M2 视觉重做）
 *
 * - 岛屿地形：噪声起伏 + 起飞区/航线走廊/机场平台压平 + 边缘入海
 * - 逐顶点分层着色：海床/沙滩/草地/林地/岩石/雪线，叠加坡度、噪声与距离雾
 * - 海面、跑道系统（沥青/中线/边线/斑马线/滑行道/停机坪）
 * - 机场建筑（塔台/机库/航站楼/风向袋/跑道灯）、树木岩石、漂移云层
 * - 航线环（线框 + 半透明环面），通过后变绿
 */

import GeometryBuilder, { mixColor, shadeColor } from "./GeometryBuilder"
import ChunkStream from "./ChunkStream"
import {
    CHUNK as OUTER_CHUNK,
    planChunk,
    riverDistance,
    mountainMask,
    RIVER_HALF_WIDTH,
    RIVER_VALLEY_WIDTH
} from "./OuterBiome"

const HALF_SIZE = 250
// M26 核心地形方形半宽；与流式区块 CHUNK(240) 对齐，避免共面/裂缝
const TERRAIN_HALF = 240
const SEGMENTS = 88
const RING_RADIUS = 6.5
const RING_SEGMENTS = 40
// M26.3 建筑碰撞空间哈希格子边长（m）：collideBuilding 只查邻近格
const BUILDING_CELL = 32
const RING_COLOR = "#22d3ee"
const RING_PASSED_COLOR = "#34d399"
const FOG_COLOR = "#c08a78"

// 山顶机场平台高度：跑道/停机坪/塔台等都落在该高度，北侧缓坡下降到平原
const AIRPORT_Y = 14

// 城市地块（机场正北、主航线正前方）：heightAt 压平，_terrainColor 染成城市地面。
// M33 由原 60×68m 扩大到约 108×108m；北移到 cz=-190，使跑道端到城南约 74m，
// 起飞后先沿缓坡下降、掠过城郊绿地再进入市中心，避免楼群紧贴跑道。
const CITY = { cx: 0, cz: -190, hx: 54, hz: 54 }

// 航线控制点：从山顶机场沿 -Z 下降，穿过城市中心，间距约 46m，横向摆动克制
const COURSE = [
    { x: 0, z: -40 },
    { x: 10, z: -86 },
    { x: -8, z: -132 },
    { x: 8, z: -178 },
    { x: -4, z: -224 }
]

// M22 城市峡谷航线：沿新城道路网格（中心两侧 x=±13 纵路）蛇形穿行，
// 环半径更小、高度更低；首点在城市南缘外作为进入引导。
const CITY_COURSE = [
    { x: -13, z: -128, y: 8.2 },
    { x: -13, z: -150, y: 6.6 },
    { x: -13, z: -172, y: 6.6 },
    { x: -13, z: -194, y: 6.6 },
    { x: 13, z: -194, y: 6.6 },
    { x: 13, z: -172, y: 6.6 },
    { x: 13, z: -150, y: 6.6 }
]
const CITY_RING_RADIUS = 2.6
const CITY_RING_COLOR = "#fbbf24"

function hash2(x, z) {
    const n = Math.sin(x * 127.1 + z * 311.7) * 43758.5453123
    return n - Math.floor(n)
}

function smooth(t) {
    return t * t * (3 - 2 * t)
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

function clamp(v, min, max) {
    return Math.min(max, Math.max(min, v))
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

export default class World {
    constructor() {
        this.rings = []
        this.activeRingCount = Infinity
        this.renderer = null
        this._cloudBase = null
        this._cloudPrimitive = null
        this._cloudOffset = 0
        // M21.1 城市车流（运行时更新顶点）
        this._trafficBase = null
        this._trafficOut = null
        this._trafficPrimitive = null
        this._trafficCars = null
        // M22 楼宇碰撞体与多套航线
        this.buildings = []
        // M26.3 建筑空间哈希：cellKey -> Set<building>，随 chunk 加载/卸载增删
        this._buildingGrid = new Map()
        this._airRings = []
        this._cityRings = []
        this._course = "air"
        // M26 流式大地图
        this.chunks = null
        this._freeRoam = false
        this._boundaryPrim = null
        // M32 外围聚落选址缓存（chunkKey -> 有效规划或 null）
        this._settleCache = new Map()
    }

    /**
     * 原始地形高度（不含外围聚落压平）：
     * - 起飞区、航线走廊、机场平台压平；
     * - 距中心 150m 外逐渐下沉入海，形成海岛；
     * - 走廊与机场区域不参与下沉；
     * - r>240 抬升为丘陵，远处叠加雪山与蜿蜒河谷（M32）。
     */
    _rawHeight(x, z) {
        const r = Math.hypot(x, z)

        // 自然起伏（起飞区外的原始噪声）
        let h0 = valueNoise(x * 0.012, z * 0.012) * 22 - 6
        h0 += valueNoise(x * 0.03 + 100, z * 0.03 - 50) * 6

        // 起飞区：山顶机场，r<18 完全压到 AIRPORT_Y，向外 40m 过渡到自然地形
        const flatten = smooth(clamp((r - 18) / 40, 0, 1))
        let h = AIRPORT_Y * (1 - flatten) + h0 * flatten

        // 航线走廊（|x|<24 完全压平，24~50 过渡；z<-18 进入）。
        // 起飞后向北缓降：z=-56 仍在山顶高度 14，z=-136 降到平原 0，衔接城市南缘。
        const corridorX = 1 - smooth(clamp((Math.abs(x) - 24) / 26, 0, 1))
        const corridorZ = smooth(clamp((12 - z) / 30, 0, 1))
        const corridor = corridorX * corridorZ
        const descend = 1 - smooth(clamp((-z - 56) / 80, 0, 1))
        const corridorTarget = AIRPORT_Y * descend
        h = h * (1 - corridor) + corridorTarget * corridor

        // 机场台地（跑道 + 滑行道 + 停机坪 + 塔台/机库/航站楼），
        // 边缘 10m 平滑，保证跑道与建筑水平；范围覆盖原停机坪与跑道。
        const plateauX =
            smooth(clamp((x + 16) / 16, 0, 1)) *
            (1 - smooth(clamp((x - 56) / 16, 0, 1)))
        // 北缘用 24m 宽过渡并与走廊下降曲线对齐，避免台地边缘与下坡叠加出陡坎
        const plateauZ =
            smooth(clamp((z + 80) / 24, 0, 1)) *
            (1 - smooth(clamp((z - 40) / 10, 0, 1)))
        const airport = plateauX * plateauZ
        h = h * (1 - airport) + AIRPORT_Y * airport

        // 城市地块（机场正北、航线正前方），人工压平到 0，避免楼体悬空/半埋。
        // 注意：内部 |dx|<hx 时权重应为 1，故用 1 - smooth(边界外扩)。
        const cityX =
            1 - smooth(clamp((Math.abs(x - CITY.cx) - CITY.hx) / 28, 0, 1))
        const cityZ =
            1 - smooth(clamp((Math.abs(z - CITY.cz) - CITY.hz) / 28, 0, 1))
        const city = cityX * cityZ
        h = h * (1 - city)

        // 岛屿边缘下沉（走廊/机场/城市内不下沉）
        const sea =
            smooth(clamp((r - 150) / 90, 0, 1)) *
            (1 - corridor) *
            (1 - airport) *
            (1 - city)
        h = h * (1 - sea) + -5.5 * sea

        // M26 外围大陆：r>240 从核心岛海床快速抬升为丘陵，供流式区块无限延伸。
        // outer 在 240→360 由 0 到 1：r=240 处仍为 -5.5（与核心海岸无缝），
        // 约 r310 越过海面、r360 完全成为陆地，避免旧版 300m 宽环海把
        // 无限大陆隔成孤岛。
        const outer = smooth(clamp((r - 240) / 120, 0, 1))
        if (outer > 0) {
            // 低缓绿色丘陵为主；基底抬高、负幅收敛，保证 r360 后稳定在
            // 海面以上，避免低洼盆地被全局海面淹成大片内海（水域只留河谷）。
            const hills =
                valueNoise(x * 0.005 + 31, z * 0.005 - 17) * 12 - 1.5 +
                valueNoise(x * 0.018 + 7, z * 0.018 - 3) * 3
            const land = 5.0 + hills
            h = h * (1 - outer) + land * outer
        }

        // M32 远山：r>430 的低频山脊抬升到雪线以上，地形色自动染雪
        const mtn = mountainMask(x, z)
        if (mtn > 0) {
            h += mtn * (18 + valueNoise(x * 0.004 + 9, z * 0.004 - 4) * 12)
        }

        // M32 蜿蜒河谷：r>360 稳定陆地后出现，雪线以上高山不切。
        // 河床 -1.2，从河床到 RIVER_VALLEY_WIDTH 做宽缓过渡，避免陡坎；
        // ChunkStream 会在低洼段铺独立水面。
        const riverLand =
            smooth(clamp((r - 360) / 80, 0, 1)) *
            (1 - smooth(clamp((h - 24) / 8, 0, 1)))
        if (riverLand > 0) {
            const rd = riverDistance(x, z)
            if (rd < RIVER_VALLEY_WIDTH) {
                const valley =
                    1 -
                    smooth(
                        clamp(
                            (rd - RIVER_HALF_WIDTH) /
                                (RIVER_VALLEY_WIDTH - RIVER_HALF_WIDTH),
                            0,
                            1
                        )
                    )
                const carve = valley * riverLand
                h = h * (1 - carve) + -1.2 * carve
            }
        }

        return h
    }

    /**
     * 对外高度：在原始地貌上，对有效聚落中心做局部压平。
     * 聚落规划来自确定性的 planChunk，地形网格与建筑共用同一中心，
     * 因此楼体不会悬空/半埋；压平范围不跨 chunk 边界。
     */
    heightAt(x, z) {
        const h0 = this._rawHeight(x, z)
        const cx = Math.floor(x / OUTER_CHUNK)
        const cz = Math.floor(z / OUTER_CHUNK)
        const s = this.getSettlement(cx, cz)
        if (!s) return h0

        const d = Math.hypot(x - s.centerX, z - s.centerZ)
        const inner = s.radius * 0.66
        const outer = s.radius
        const flat = 1 - smooth(clamp((d - inner) / (outer - inner), 0, 1))
        if (flat <= 0) return h0

        const base = this._rawHeight(s.centerX, s.centerZ)
        return h0 * (1 - flat) + base * flat
    }

    /**
     * 某 chunk 的有效聚落（小镇/村庄）。选址要求：
     * 陆地高度适中、远离河道、周边平缓；不满足则返回 null，
     * 地形不压平、ChunkStream 也不放置建筑。结果按 chunk 缓存。
     */
    getSettlement(cx, cz) {
        const key = cx + "," + cz
        if (this._settleCache.has(key)) return this._settleCache.get(key)

        const plan = planChunk(cx, cz)
        let valid = null
        if (plan && (plan.kind === "town" || plan.kind === "village")) {
            if (this._validSettlement(plan)) valid = plan
        }
        this._settleCache.set(key, valid)
        return valid
    }

    _validSettlement(p) {
        const x = p.centerX
        const z = p.centerZ
        const h = this._rawHeight(x, z)
        if (h < 1.2 || h > 15) return false
        if (riverDistance(x, z) < RIVER_VALLEY_WIDTH + 6) return false

        let min = h
        let max = h
        for (let a = 0; a < 8; a++) {
            const ang = (a / 8) * Math.PI * 2
            const hh = this._rawHeight(
                x + Math.cos(ang) * 12,
                z + Math.sin(ang) * 12
            )
            if (hh < min) min = hh
            if (hh > max) max = hh
        }
        if (max - min > 3.2) return false
        return true
    }

    /** 坡度（0 平地 ~ 1 陡峭），用邻点差分 */
    _slopeAt(x, z) {
        const e = 3
        const hx = this.heightAt(x + e, z) - this.heightAt(x - e, z)
        const hz = this.heightAt(x, z + e) - this.heightAt(x, z - e)
        return clamp(Math.hypot(hx, hz) / (2 * e), 0, 1)
    }

    /** 地形逐顶点颜色 */
    _terrainColor(x, y, z) {
        const slope = this._slopeAt(x, z)
        const n = valueNoise(x * 0.08 + 7, z * 0.08 - 3)

        let base
        if (y < -1.6) {
            base = mixColor("#122c47", "#1d4263", clamp((y + 5.5) / 4, 0, 1))
        } else if (y < -0.55) {
            base = mixColor("#2a5a78", "#3d7191", n) // 浅水/海床
        } else if (y < 0.35) {
            base = mixColor("#c2ab7c", "#ddc99a", n) // 潮间沙滩
        } else if (y < 5.5) {
            base = mixColor("#557a38", "#6a8f46", n) // 草地
        } else if (y < 11) {
            base = mixColor("#43612f", "#55743a", n) // 林地
        } else if (y < 16) {
            base = mixColor("#6f6a5e", "#8a8478", n) // 岩石
        } else {
            base = mixColor("#dfe7ef", "#f4f8fc", n) // 雪线
        }

        // 陡坡强制岩石
        if (slope > 0.42 && y > 0.4) {
            base = mixColor("#6f6a5e", "#948d80", clamp((slope - 0.42) / 0.4, 0, 1))
        }

        // 起飞走廊 + 机场平台：修剪草坪，优先于沙滩/自然草地
        const manicured =
            (Math.abs(x) < 27 && z < 32 && z > -248) ||
            (x > -14 && x < 58 && z > -74 && z < 40)
        if (manicured && y < AIRPORT_Y + 2) {
            base = mixColor("#5d823c", "#74984b", n)
        }

        // 城市地块：灰褐硬化地面（道路与楼体在其上叠加）
        const inCity =
            Math.abs(x - CITY.cx) < CITY.hx + 26 &&
            Math.abs(z - CITY.cz) < CITY.hz + 26
        if (inCity && y < 8) {
            base = mixColor("#5d6672", "#717b89", n)
        }

        // 距离雾（向黄昏地平线色混合，推远避免走廊中段发灰）
        const d = Math.hypot(x, z)
        const fog = smooth(clamp((d - 185) / 130, 0, 1))
        if (fog > 0) base = mixColor(base, FOG_COLOR, fog * 0.7)

        return base
    }

    build(renderer) {
        this.renderer = renderer
        this._buildTerrain(renderer)
        this._buildSea(renderer)
        this._buildRunway(renderer)
        this._buildAirport(renderer)
        this._buildCity(renderer)
        this._buildNature(renderer)
        this._buildMountainVillages(renderer)
        this._buildClouds(renderer)
        this._buildBoundary(renderer)
        this._airRings = this._buildRingSet(renderer, COURSE, {
            radius: RING_RADIUS,
            color: RING_COLOR
        })
        this._cityRings = this._buildRingSet(renderer, CITY_COURSE, {
            radius: CITY_RING_RADIUS,
            color: CITY_RING_COLOR,
            hide: true
        })
        this.rings = this._airRings

        // M26 流式区块（默认关闭，自由飞行时由 setFreeRoam 开启）
        this.chunks = new ChunkStream(this)
        this.chunks.attach(renderer)
        this.chunks.setEnabled(this._freeRoam)
    }

    /** 自由飞行：隐藏核心边界、启用外围流式区块；闯关模式反之 */
    setFreeRoam(on) {
        this._freeRoam = !!on
        if (this._boundaryPrim && this.renderer) {
            this.renderer.update(this._boundaryPrim, { opacity: on ? 0 : 0.7 })
        }
        if (this.chunks) this.chunks.setEnabled(on)
    }

    _buildTerrain(renderer) {
        const x = []
        const z = []
        for (let i = 0; i <= SEGMENTS; i++) {
            const v = -TERRAIN_HALF + (2 * TERRAIN_HALF * i) / SEGMENTS
            x.push(v)
            z.push(v)
        }

        const values = []
        const colors = []
        for (let zi = 0; zi <= SEGMENTS; zi++) {
            const row = []
            const crow = []
            for (let xi = 0; xi <= SEGMENTS; xi++) {
                const h = this.heightAt(x[xi], z[zi])
                row.push(h)
                crow.push(this._terrainColor(x[xi], h, z[zi]))
            }
            values.push(row)
            colors.push(crow)
        }

        renderer.addSurface({ x, z, values, colors })
    }

    _buildSea(renderer) {
        const b = new GeometryBuilder()
        // M26 海面扩大到半宽 1300，覆盖外围大陆架与雾距，避免飞远看到虚空
        const size = 2600
        b.addPlane(0, -0.55, 0, size, size, (px, py, pz) => {
            const r = Math.hypot(px, pz)
            const n = valueNoise(px * 0.05, pz * 0.05)
            // 近岸浅滩青碧 -> 中蓝 -> 远海深蓝
            if (r < 192) {
                return mixColor("#6fe0d6", "#3fb0cc", n)
            }
            if (r < 252) {
                return mixColor("#2f74ad", "#275c92", n)
            }
            return mixColor("#1b4168", "#13304f", n)
        }, { segX: 40, segZ: 40 })
        const data = b.build()
        renderer.addMesh({
            vertices: data.vertices,
            colors: data.colors,
            normals: data.normals,
            opacity: 0.9
        })
    }

    _buildRunway(renderer) {
        const b = new GeometryBuilder()
        const Y = AIRPORT_Y
        const y = Y + 0.08

        // 碎石道肩（M20：细分 + 颗粒噪声）
        b.addPlane(0, Y + 0.045, -18, 22, 88, (px, py, pz) => {
            const n = valueNoise(px * 1.4 + 11, pz * 1.4 - 7)
            return mixColor("#7d776b", "#968f80", n)
        }, { segX: 6, segZ: 44 })
        // 沥青跑道（M20：更细颗粒 + 大尺度斑驳，避免纯色塑料感）
        b.addPlane(0, y, -18, 14, 84, (px, py, pz) => {
            const fine = valueNoise(px * 1.1 + 3, pz * 1.1)
            const blotch = valueNoise(px * 0.18 - 4, pz * 0.18 + 9)
            const t = clamp(fine * 0.7 + blotch * 0.3, 0, 1)
            return mixColor("#282d34", "#3d434d", t)
        }, { segX: 10, segZ: 72 })

        // 轮胎磨损印（M20）：左右主轮迹，两端渐隐、沿纵向有深浅变化
        for (const wx of [-2.35, 2.35]) {
            b.addPlane(wx, y + 0.008, -18, 1.2, 76, (px, py, pz) => {
                const fade =
                    Math.min(
                        clamp((pz + 56) / 10, 0, 1),
                        clamp((20 - pz) / 10, 0, 1)
                    )
                const wear = 0.5 + 0.5 * valueNoise(px * 2.4, pz * 0.45)
                return mixColor("#343941", "#1f2329", fade * wear * 0.85)
            }, { segX: 2, segZ: 48 })
        }

        // 中线虚线
        for (let z = -55; z < 18; z += 8) {
            b.addPlane(0, y + 0.02, z + 2, 0.35, 4, "#e8edf2")
        }
        // 两侧边线
        b.addPlane(-6.55, y + 0.02, -18, 0.28, 80, "#e8edf2")
        b.addPlane(6.55, y + 0.02, -18, 0.28, 80, "#e8edf2")

        // 两端入口斑马线（沿 z 的短条）
        for (const zEnd of [-56, 20]) {
            for (let i = -4; i <= 4; i++) {
                b.addPlane(i * 1.35, y + 0.02, zEnd, 0.7, 3.2, "#e8edf2")
            }
        }

        // 滑行道（跑道东侧 -> 停机坪）
        b.addPlane(13.5, Y + 0.06, -10, 13, 6, "#3a4049", { segX: 4, segZ: 2 })
        // 停机坪
        b.addPlane(33, Y + 0.055, -10, 26, 46, (px, py, pz) => {
            const n = valueNoise(px * 0.4, pz * 0.4)
            return mixColor("#666b73", "#747982", n)
        }, { segX: 6, segZ: 10 })

        // 停机坪黄色引导线
        b.addPlane(20.5, Y + 0.09, -10, 0.3, 40, "#eab308")
        b.addPlane(33, Y + 0.09, -30, 24, 0.3, "#eab308")

        const data = b.build()
        renderer.addMesh({
            vertices: data.vertices,
            colors: data.colors,
            normals: data.normals
        })

        // 跑道灯（独立小图元，亮黄色）
        for (let z = -58; z <= 22; z += 10) {
            for (const x of [-8.6, 8.6]) {
                renderer.addBox({
                    x, y: Y + 0.28, z,
                    width: 0.32, height: 0.32, depth: 0.32,
                    color: "#fde68a"
                })
            }
        }
    }

    _buildAirport(renderer) {
        const opaque = new GeometryBuilder()
        const glass = new GeometryBuilder()
        const Y = AIRPORT_Y

        // ---- 塔台 ----
        const tx = 30
        const tz = -48
        opaque.addBox(tx, Y + 3.5, tz, 5, 7, 5, "#b8bcc4")
        opaque.addCylinder(tx, Y + 11.5, tz, 1.3, 1.8, 9, 10, "#d4d7dd")
        glass.addBox(tx, Y + 17.1, tz, 4.4, 2.2, 4.4, "#7dd3fc")
        opaque.addBox(tx, Y + 18.45, tz, 4.8, 0.4, 4.8, "#e5e7eb")
        opaque.addCylinder(tx, Y + 20.2, tz, 0.06, 0.06, 3, 6, "#9ca3af")

        // ---- 机库 ----
        const hx = 33
        const hz = 15
        opaque.addBox(hx, Y + 3, hz, 18, 6, 13, "#c7ccd4")
        opaque.addBox(hx, Y + 6.25, hz, 19, 0.5, 14, "#9aa3af")
        // 朝跑道一侧的大门
        opaque.addBox(hx - 9.05, Y + 2.3, hz, 0.25, 4.6, 8.5, "#374151")
        // 门楣
        opaque.addBox(hx - 9.1, Y + 4.8, hz, 0.3, 0.5, 9, "#e5e7eb")

        // ---- 航站楼 ----
        const ax = 25
        const az = -61
        opaque.addBox(ax, Y + 2.25, az, 22, 4.5, 7, "#d8dbe2")
        glass.addBox(ax, Y + 2.7, az, 22.2, 2.1, 7.2, "#60a5fa")
        opaque.addBox(ax, Y + 4.7, az, 23, 0.4, 8, "#9aa3af")

        // ---- 风向袋（跑道西侧） ----
        opaque.addCylinder(-11.5, Y + 2, -50, 0.07, 0.07, 4, 6, "#9ca3af")
        opaque.addBox(-10.9, Y + 3.7, -50, 1.3, 0.42, 0.42, "#f97316")

        // ---- 停机坪上的静态小飞机（简化） ----
        this._addParkedPlane(opaque, 38, -18, -0.5, Y)
        this._addParkedPlane(opaque, 40, 4, 0.3, Y)

        const o = opaque.build()
        renderer.addMesh({ vertices: o.vertices, colors: o.colors, normals: o.normals })

        const g = glass.build()
        renderer.addMesh({
            vertices: g.vertices,
            colors: g.colors,
            normals: g.normals,
            opacity: 0.5
        })
    }

    /** 停机坪上的简化静态飞机（朝向 -Z，rotY 为朝向；baseY 为平台高度） */
    _addParkedPlane(b, x, z, rotY, baseY = 0) {
        const y = baseY + 0.9
        b.addCylinder(x, y, z, 0.32, 0.32, 3.4, 8, "#e2e8f0", { rotY })
        b.addCylinder(x, y, z - 1.9, 0.02, 0.32, 0.8, 8, "#e2e8f0", { rotY })
        b.addBox(x, y - 0.05, z + 0.2, 3.4, 0.12, 0.9, "#3b5bdb", rotY)
        b.addBox(x, y + 0.45, z + 1.3, 0.12, 0.9, 0.7, "#f97316", rotY)
        b.addBox(x, y + 0.1, z + 1.3, 1.3, 0.1, 0.5, "#3b5bdb", rotY)
    }

    _buildNature(renderer) {
        const b = new GeometryBuilder()
        const rnd = mulberry32(20261215)

        const inCorridor = (x, z) =>
            Math.abs(x) < 32 && z > -248 && z < 34
        const inAirport = (x, z) =>
            x > -16 && x < 60 && z > -76 && z < 42
        const inCity = (x, z) =>
            Math.abs(x - CITY.cx) < CITY.hx + 26 &&
            Math.abs(z - CITY.cz) < CITY.hz + 26

        // 树木
        let trees = 0
        let guard = 0
        while (trees < 150 && guard < 1200) {
            guard++
            const x = (rnd() * 2 - 1) * 235
            const z = (rnd() * 2 - 1) * 235 - 20
            if (inCorridor(x, z) || inAirport(x, z) || inCity(x, z)) continue
            const y = this.heightAt(x, z)
            if (y < 0.8 || y > 15) continue
            const s = 0.8 + rnd() * 0.9
            const trunkH = 1.3 * s
            b.addCylinder(x, y + trunkH / 2, z, 0.14 * s, 0.22 * s, trunkH, 5, "#6b4a2f")
            b.addCone(x, y + trunkH + 1.1 * s, z, 0, 1.35 * s, 2.3 * s, 7,
                mixColor("#35602a", "#4a7a36", rnd()))
            b.addCone(x, y + trunkH + 2.2 * s, z, 0, 0.95 * s, 1.8 * s, 7,
                mixColor("#3f6b2f", "#56853f", rnd()))
            trees++
        }

        // 岩石
        let rocks = 0
        guard = 0
        while (rocks < 46 && guard < 600) {
            guard++
            const x = (rnd() * 2 - 1) * 235
            const z = (rnd() * 2 - 1) * 235 - 20
            if (inCorridor(x, z) || inAirport(x, z) || inCity(x, z)) continue
            const y = this.heightAt(x, z)
            if (y < 0.4) continue
            const r = 0.5 + rnd() * 1.3
            b.addSphere(x, y + r * 0.35, z, r, 6, 4,
                mixColor("#777166", "#948d80", rnd()), { scaleY: 0.7 })
            rocks++
        }

        // 村庄聚落：程序化搜索平坦可建址，每村 5~8 栋坡顶房屋
        const vrnd = mulberry32(20261216)
        const villageSites = []
        for (let attempt = 0; attempt < 500 && villageSites.length < 4; attempt++) {
            const x = (vrnd() * 2 - 1) * 118
            const z = (vrnd() * 2 - 1) * 118
            if (inCorridor(x, z) || inAirport(x, z) || inCity(x, z)) continue
            const h = this.heightAt(x, z)
            if (h < 1.4 || h > 7) continue
            let minH = h
            let maxH = h
            for (let a = 0; a < 8; a++) {
                const hh = this.heightAt(
                    x + Math.cos((a / 8) * Math.PI * 2) * 10,
                    z + Math.sin((a / 8) * Math.PI * 2) * 10
                )
                if (hh < minH) minH = hh
                if (hh > maxH) maxH = hh
            }
            if (maxH - minH > 2.2) continue
            if (villageSites.some(s => Math.hypot(s.x - x, s.z - z) < 36)) continue
            villageSites.push({ x, z })
        }
        this._villageSites = villageSites

        const walls = ["#d8cfc0", "#c9b8a3", "#e3ddd0", "#c2b29c"]
        const roofs = ["#8a4b3a", "#6f4a3a", "#7a6a55", "#94563f"]
        for (const v of villageSites) {
            const count = 5 + Math.floor(vrnd() * 4)
            for (let i = 0; i < count; i++) {
                const ang = vrnd() * Math.PI * 2
                const rad = 4 + vrnd() * 13
                const hx = v.x + Math.cos(ang) * rad
                const hz = v.z + Math.sin(ang) * rad
                if (inCorridor(hx, hz) || inAirport(hx, hz)) continue
                const hy = this.heightAt(hx, hz)
                if (hy < 1.0 || hy > 9) continue
                // 房屋四角小范围平坦度，避免悬空或半埋
                let hmin = hy
                let hmax = hy
                for (let a = 0; a < 4; a++) {
                    const hh = this.heightAt(
                        hx + Math.cos((a / 4) * Math.PI * 2) * 1.7,
                        hz + Math.sin((a / 4) * Math.PI * 2) * 1.7
                    )
                    if (hh < hmin) hmin = hh
                    if (hh > hmax) hmax = hh
                }
                if (hmax - hmin > 1.4) continue

                const w = 3.2 + vrnd() * 1.8
                const d = 3.0 + vrnd() * 1.6
                const h = 2.2 + vrnd() * 0.9
                const rot = vrnd() * Math.PI
                const wall = walls[Math.floor(vrnd() * walls.length)]
                const roof = roofs[Math.floor(vrnd() * roofs.length)]

                b.addBox(hx, hy + h / 2, hz, w, h, d, wall, rot)
                // 四坡屋顶（四棱锥旋转 45° 对齐墙）
                b.addCone(
                    hx, hy + h + 0.72, hz,
                    0, Math.max(w, d) * 0.78, 1.5, 4, roof,
                    { rotY: rot + Math.PI / 4 }
                )
            }
        }

        const data = b.build()
        renderer.addMesh({
            vertices: data.vertices,
            colors: data.colors,
            normals: data.normals
        })
    }

    /** 城市：压平地块上的道路网格 + 街区楼群 + 中心地标塔楼 */
    _buildCity(renderer) {
        const b = new GeometryBuilder()
        const rnd = mulberry32(20261217)
        const { cx, cz, hx, hz } = CITY
        const block = 13
        const roadW = 4.5
        // 道路/建筑只放在完全压平区内（压平过渡带 h 可能 >0.06 会盖住路面）
        const x0 = cx - hx + 2
        const x1 = cx + hx - 2
        const z0 = cz - hz + 2
        const z1 = cz + hz - 2
        const roadY = 0.06

        // 道路网格（横路沿 X、纵路沿 Z），主干道带中央虚线
        for (let z = z0; z <= z1 + 0.1; z += block) {
            b.addPlane(cx, roadY, z, x1 - x0 + 10, roadW, "#383d45", {
                segX: 10,
                segZ: 1
            })
            for (let x = x0; x < x1; x += 6) {
                b.addPlane(x + 2, roadY + 0.012, z, 2.6, 0.2, "#c9b458")
            }
        }
        for (let x = x0; x <= x1 + 0.1; x += block) {
            b.addPlane(x, roadY, cz, roadW, z1 - z0 + 10, "#383d45", {
                segX: 1,
                segZ: 10
            })
            for (let z = z0; z < z1; z += 6) {
                b.addPlane(x, roadY + 0.012, z + 2, 0.2, 2.6, "#c9b458")
            }
        }

        const glass = ["#6f8aa3", "#7e97ad", "#5f7a93", "#8ba3b8"]
        const concrete = ["#9aa3ad", "#b3b9c2", "#8b949e", "#a7a29a"]
        const roof = ["#4b5563", "#57606b", "#3f4750"]
        const slots = [
            [-2.4, -2.4],
            [2.4, -2.4],
            [-2.4, 2.4],
            [2.4, 2.4]
        ]

        // 街区楼群：距市中心越近越高，边缘为低矮厂房/居民楼
        for (let gx = x0; gx < x1 - block + 0.1; gx += block) {
            for (let gz = z0; gz < z1 - block + 0.1; gz += block) {
                const n = 2 + Math.floor(rnd() * 2)
                const picks = slots.slice()
                for (let i = picks.length - 1; i > 0; i--) {
                    const j = Math.floor(rnd() * (i + 1))
                    const tmp = picks[i]
                    picks[i] = picks[j]
                    picks[j] = tmp
                }
                for (let i = 0; i < n; i++) {
                    const bx = gx + block / 2 + picks[i][0]
                    const bz = gz + block / 2 + picks[i][1]
                    // 中心广场留白
                    if (Math.hypot(bx - cx, bz - cz) < 12) continue
                    const dc = Math.hypot(bx - cx, bz - cz)
                    // 高楼核心范围随城市半径放大，避免扩大后只有中心一小圈高层
                    const coreR = Math.max(hx, hz) * 0.95
                    const core = clamp(1 - dc / coreR, 0, 1)
                    const h = 7 + rnd() * 7 + core * rnd() * 24
                    const w = 4.2 + rnd() * 1.2
                    const d = 4.2 + rnd() * 1.2
                    const rot = rnd() < 0.5 ? 0 : Math.PI / 2
                    const palette = rnd() < 0.55 ? glass : concrete
                    const wall = palette[Math.floor(rnd() * palette.length)]
                    b.addBox(bx, h / 2, bz, w, h, d, wall, rot)
                    this.addBuilding({ x: bx, z: bz, w, d, h, rot })
                    this._addWindows(b, bx, bz, w, d, h, rot, rnd)
                    b.addBox(
                        bx,
                        h + 0.3,
                        bz,
                        w * 0.5,
                        0.6,
                        d * 0.5,
                        roof[Math.floor(rnd() * roof.length)],
                        rot
                    )
                    if (h > 18 && rnd() < 0.6) {
                        b.addCylinder(bx, h + 1.7, bz, 0.08, 0.08, 2.6, 5, "#d1d5db")
                    }
                }
            }
        }

        // 中心广场 + 地标摩天楼 + 四角裙楼
        b.addPlane(cx, 0.05, cz, 22, 22, "#7a828d", { segX: 2, segZ: 2 })
        b.addBox(cx, 19, cz, 8.5, 38, 8.5, "#7e97ad")
        this.addBuilding({ x: cx, z: cz, w: 8.5, d: 8.5, h: 38, rot: 0 })
        b.addBox(cx, 38.6, cz, 6.4, 1.4, 6.4, "#5b6b7a")
        b.addCylinder(cx, 41.6, cz, 0.12, 0.12, 5, 5, "#e5e7eb")
        for (const [sx, sz] of [
            [-9, -9],
            [9, -9],
            [-9, 9],
            [9, 9]
        ]) {
            b.addBox(cx + sx, 3, cz + sz, 5, 6, 5, "#9aa3ad")
            this.addBuilding({
                x: cx + sx,
                z: cz + sz,
                w: 5,
                d: 5,
                h: 6,
                rot: 0
            })
        }

        const data = b.build()
        renderer.addMesh({
            vertices: data.vertices,
            colors: data.colors,
            normals: data.normals
        })

        // 主干道车流：独立 mesh，每帧按顶点区间平移（见 _updateTraffic）
        const roadXs = []
        const roadZs = []
        for (let x = x0; x <= x1 + 0.1; x += block) roadXs.push(x)
        for (let z = z0; z <= z1 + 0.1; z += block) roadZs.push(z)
        const traffic = new GeometryBuilder()
        const cars = []
        const carColors = [
            "#e5e7eb",
            "#ef4444",
            "#3b82f6",
            "#f59e0b",
            "#1f2937",
            "#22c55e",
            "#eab308"
        ]
        for (let i = 0; i < 18; i++) {
            const vertical = rnd() < 0.5
            const axis = vertical ? "z" : "x"
            const fixed = vertical
                ? roadXs[1 + Math.floor(rnd() * (roadXs.length - 2))]
                : roadZs[1 + Math.floor(rnd() * (roadZs.length - 2))]
            const min = vertical ? z0 + 3 : x0 + 3
            const max = vertical ? z1 - 3 : x1 - 3
            const pos = min + rnd() * (max - min)
            const dir = rnd() < 0.5 ? 1 : -1
            const speed = 5 + rnd() * 4
            const rot = vertical ? 0 : Math.PI / 2
            const color = carColors[Math.floor(rnd() * carColors.length)]
            const start = traffic.vertices.length
            // 车身 + 深色座舱（车头朝局部 -Z，行驶方向由 dir 决定）
            traffic.addBox(0, 0.32, 0, 1.0, 0.5, 2.2, color, rot)
            traffic.addBox(0, 0.68, -0.12, 0.84, 0.38, 1.05, "#1f2937", rot)
            // 前灯（两个小亮块）
            traffic.addBox(-0.32, 0.34, -1.12, 0.18, 0.14, 0.06, "#fff3c4", rot)
            traffic.addBox(0.32, 0.34, -1.12, 0.18, 0.14, 0.06, "#fff3c4", rot)
            const count = traffic.vertices.length - start
            cars.push({ axis, fixed, min, max, pos, dir, speed, start, count })
        }
        const td = traffic.build()
        this._trafficBase = td.vertices.map((v) => v.slice())
        this._trafficOut = td.vertices.map((v) => v.slice())
        this._trafficCars = cars
        renderer.addMesh({
            vertices: td.vertices,
            colors: td.colors,
            normals: td.normals
        })
        this._trafficPrimitive = renderer.lastPrimitive
    }

    /** 楼宇随机亮窗（暖黄/冷白），随楼体旋转贴合四个立面 */
    _addWindows(b, bx, bz, w, d, h, rot, rnd, baseY = 0) {
        if (h < 6) return
        const floors = Math.max(1, Math.floor((h - 1.4) / 1.8))
        const winW = 0.52
        const winH = 0.5
        const cos = Math.cos(rot)
        const sin = Math.sin(rot)
        const faces = [
            { axis: "z", sign: 1, span: w },
            { axis: "z", sign: -1, span: w },
            { axis: "x", sign: 1, span: d },
            { axis: "x", sign: -1, span: d }
        ]
        for (const f of faces) {
            const cols = Math.max(1, Math.floor(f.span / 1.15))
            for (let fl = 0; fl < floors; fl++) {
                const wy = baseY + 1.4 + fl * 1.8
                for (let c = 0; c < cols; c++) {
                    if (rnd() > 0.3) continue
                    const color = rnd() < 0.72 ? "#ffd98a" : "#d7e9ff"
                    const along = -f.span / 2 + (c + 0.5) * (f.span / cols)
                    let lx
                    let lz
                    let ww
                    let wd
                    if (f.axis === "z") {
                        lx = along
                        lz = f.sign * (d / 2 + 0.03)
                        ww = winW
                        wd = 0.06
                    } else {
                        lx = f.sign * (w / 2 + 0.03)
                        lz = along
                        ww = 0.06
                        wd = winW
                    }
                    // 局部偏移绕 Y 旋转到世界（与 GeometryBuilder._rotY 一致）
                    const ox = lx * cos + lz * sin
                    const oz = -lx * sin + lz * cos
                    b.addBox(bx + ox, wy, bz + oz, ww, winH, wd, color, rot)
                }
            }
        }
    }

    /** 山村：山坡石墙灰瓦聚落，地势更高、房屋更小、密度更低 */
    _buildMountainVillages(renderer) {
        const b = new GeometryBuilder()
        const rnd = mulberry32(20261218)
        const inCorridor = (x, z) => Math.abs(x) < 32 && z > -248 && z < 34
        const inAirport = (x, z) =>
            x > -16 && x < 60 && z > -76 && z < 42
        const inCity = (x, z) =>
            Math.abs(x - CITY.cx) < CITY.hx + 26 &&
            Math.abs(z - CITY.cz) < CITY.hz + 26

        const sites = []
        for (let attempt = 0; attempt < 700 && sites.length < 3; attempt++) {
            const x = (rnd() * 2 - 1) * 150
            const z = (rnd() * 2 - 1) * 150 - 10
            if (inCorridor(x, z) || inAirport(x, z) || inCity(x, z)) continue
            const h = this.heightAt(x, z)
            if (h < 5 || h > 12) continue
            let minH = h
            let maxH = h
            for (let a = 0; a < 8; a++) {
                const hh = this.heightAt(
                    x + Math.cos((a / 8) * Math.PI * 2) * 9,
                    z + Math.sin((a / 8) * Math.PI * 2) * 9
                )
                if (hh < minH) minH = hh
                if (hh > maxH) maxH = hh
            }
            if (maxH - minH > 3.2) continue
            if ((this._villageSites || []).some((s) => Math.hypot(s.x - x, s.z - z) < 42))
                continue
            if (sites.some((s) => Math.hypot(s.x - x, s.z - z) < 48)) continue
            sites.push({ x, z })
        }
        this._mountainSites = sites

        const walls = ["#8d8578", "#9a9184", "#847c70"]
        const roofs = ["#565d66", "#4a515a", "#616872"]
        for (const v of sites) {
            const count = 4 + Math.floor(rnd() * 3)
            for (let i = 0; i < count; i++) {
                const ang = rnd() * Math.PI * 2
                const rad = 3 + rnd() * 10
                const hx = v.x + Math.cos(ang) * rad
                const hz = v.z + Math.sin(ang) * rad
                if (inCorridor(hx, hz) || inAirport(hx, hz) || inCity(hx, hz)) continue
                const hy = this.heightAt(hx, hz)
                if (hy < 4 || hy > 13) continue
                let hmin = hy
                let hmax = hy
                for (let a = 0; a < 4; a++) {
                    const hh = this.heightAt(
                        hx + Math.cos((a / 4) * Math.PI * 2) * 1.6,
                        hz + Math.sin((a / 4) * Math.PI * 2) * 1.6
                    )
                    if (hh < hmin) hmin = hh
                    if (hh > hmax) hmax = hh
                }
                if (hmax - hmin > 1.6) continue

                const w = 3 + rnd() * 1.4
                const d = 2.8 + rnd() * 1.3
                const h = 2 + rnd() * 0.8
                const rot = rnd() * Math.PI
                b.addBox(
                    hx,
                    hy + h / 2,
                    hz,
                    w,
                    h,
                    d,
                    walls[Math.floor(rnd() * walls.length)],
                    rot
                )
                b.addCone(
                    hx,
                    hy + h + 0.6,
                    hz,
                    0,
                    Math.max(w, d) * 0.78,
                    1.3,
                    4,
                    roofs[Math.floor(rnd() * roofs.length)],
                    { rotY: rot + Math.PI / 4 }
                )
            }
        }

        const data = b.build()
        renderer.addMesh({
            vertices: data.vertices,
            colors: data.colors,
            normals: data.normals
        })
    }

    _buildClouds(renderer) {
        const b = new GeometryBuilder()
        const rnd = mulberry32(777)
        for (let i = 0; i < 11; i++) {
            const cx = (rnd() * 2 - 1) * 190
            const cz = -260 + rnd() * 320
            const cy = 46 + rnd() * 30
            const puffs = 4 + Math.floor(rnd() * 3)
            for (let p = 0; p < puffs; p++) {
                const r = 4 + rnd() * 5
                b.addSphere(
                    cx + (rnd() * 2 - 1) * 9,
                    cy + (rnd() * 2 - 1) * 2,
                    cz + (rnd() * 2 - 1) * 6,
                    r, 7, 5, "#ffffff", { scaleY: 0.55 }
                )
            }
        }
        const data = b.build()
        this._cloudBase = data.vertices.map((v) => v.slice())
        renderer.addMesh({
            vertices: data.vertices,
            colors: data.colors,
            normals: data.normals,
            opacity: 0.5
        })
        this._cloudPrimitive = renderer.lastPrimitive
    }

    _buildBoundary(renderer) {
        const h = 0.4
        const s = HALF_SIZE - 2
        renderer.addLine({
            points: [
                [-s, h, -s],
                [s, h, -s],
                [s, h, s],
                [-s, h, s],
                [-s, h, -s]
            ],
            color: "#f59e0b",
            opacity: 0.7
        })
        this._boundaryPrim = renderer.lastPrimitive
    }

    _buildRingSet(renderer, course, opts = {}) {
        const radius = opts.radius || RING_RADIUS
        const color = opts.color || RING_COLOR
        const rings = []
        for (let i = 0; i < course.length; i++) {
            const c = course[i]
            const prev = course[Math.max(0, i - 1)]
            const next = course[Math.min(course.length - 1, i + 1)]

            let tx = next.x - prev.x
            let tz = next.z - prev.z
            const tl = Math.hypot(tx, tz) || 1
            tx /= tl
            tz /= tl

            // 环平面右向量
            const rx = -tz
            const rz = tx

            const y = c.y != null ? c.y : this.heightAt(c.x, c.z) + 8
            const points = []
            for (let k = 0; k <= RING_SEGMENTS; k++) {
                const a = (k / RING_SEGMENTS) * Math.PI * 2
                const ca = Math.cos(a)
                const sa = Math.sin(a)
                points.push([
                    c.x + ca * radius * rx,
                    y + sa * radius,
                    c.z + ca * radius * rz
                ])
            }

            renderer.addLine({
                points,
                color,
                opacity: opts.hide ? 0 : 0.95
            })
            const linePrimitive = renderer.lastPrimitive

            // 半透明环面（三角扇）
            const diskVerts = []
            const diskColors = []
            const center = [c.x, y, c.z]
            for (let k = 0; k < RING_SEGMENTS; k++) {
                const a0 = (k / RING_SEGMENTS) * Math.PI * 2
                const a1 = ((k + 1) / RING_SEGMENTS) * Math.PI * 2
                const p0 = [
                    c.x + Math.cos(a0) * radius * 0.92 * rx,
                    y + Math.sin(a0) * radius * 0.92,
                    c.z + Math.cos(a0) * radius * 0.92 * rz
                ]
                const p1 = [
                    c.x + Math.cos(a1) * radius * 0.92 * rx,
                    y + Math.sin(a1) * radius * 0.92,
                    c.z + Math.cos(a1) * radius * 0.92 * rz
                ]
                diskVerts.push(center, p0, p1)
                diskColors.push(color, color, color)
            }
            renderer.addMesh({
                vertices: diskVerts,
                colors: diskColors,
                opacity: opts.hide ? 0 : 0.04
            })
            const diskPrimitive = renderer.lastPrimitive

            rings.push({
                x: c.x,
                y,
                z: c.z,
                tx,
                tz,
                rx,
                rz,
                radius,
                color,
                primitive: linePrimitive,
                disk: diskPrimitive,
                passed: false
            })
        }
        return rings
    }

    /** 切换航线集合（机场 / 城市峡谷），隐藏另一套并重置通过状态 */
    setCourse(name) {
        if (name === this._course && this.rings.length) return
        this._course = name
        const next = name === "city" ? this._cityRings : this._airRings
        this.rings = next
        for (const r of this._airRings) this._setRingVisual(r, false, 0)
        for (const r of this._cityRings) this._setRingVisual(r, false, 0)
        this.activeRingCount = 0
        this._applyRingVisibility()
    }

    /**
     * 注册一栋楼并写入空间哈希。核心城市与流式 chunk 共用；
     * 同一栋楼若尺寸较大跨多个格子，会在覆盖到的每个格子里登记。
     */
    addBuilding(b) {
        this.buildings.push(b)
        const cell = BUILDING_CELL
        const reach = Math.max(b.w, b.d) / 2 + 2
        const x0 = Math.floor((b.x - reach) / cell)
        const x1 = Math.floor((b.x + reach) / cell)
        const z0 = Math.floor((b.z - reach) / cell)
        const z1 = Math.floor((b.z + reach) / cell)
        b._cells = []
        for (let cx = x0; cx <= x1; cx++) {
            for (let cz = z0; cz <= z1; cz++) {
                const key = cx + "," + cz
                let set = this._buildingGrid.get(key)
                if (!set) {
                    set = new Set()
                    this._buildingGrid.set(key, set)
                }
                set.add(b)
                b._cells.push(key)
            }
        }
        return b
    }

    /** 移除一栋楼（chunk 卸载时调用），同步从空间哈希删除 */
    removeBuilding(b) {
        const i = this.buildings.indexOf(b)
        if (i >= 0) this.buildings.splice(i, 1)
        if (b._cells) {
            for (const key of b._cells) {
                const set = this._buildingGrid.get(key)
                if (!set) continue
                set.delete(b)
                if (set.size === 0) this._buildingGrid.delete(key)
            }
            b._cells = null
        }
    }

    /** 楼宇 OBB 碰撞：只查玩家所在及相邻网格，把飞机点变换到楼局部坐标判断 */
    collideBuilding(x, y, z, radius = 1.8) {
        if (!this.buildings.length) return null
        const cell = BUILDING_CELL
        const cx = Math.floor(x / cell)
        const cz = Math.floor(z / cell)
        const reach = Math.ceil((radius + 2) / cell)
        for (let dx = -reach; dx <= reach; dx++) {
            for (let dz = -reach; dz <= reach; dz++) {
                const set = this._buildingGrid.get(
                    cx + dx + "," + (cz + dz)
                )
                if (!set) continue
                for (const b of set) {
                    if (y > b.h + 0.5) continue
                    const ddx = x - b.x
                    const ddz = z - b.z
                    const c = Math.cos(-b.rot)
                    const s = Math.sin(-b.rot)
                    const lx = ddx * c - ddz * s
                    const lz = ddx * s + ddz * c
                    if (
                        Math.abs(lx) < b.w / 2 + radius &&
                        Math.abs(lz) < b.d / 2 + radius
                    ) {
                        return b
                    }
                }
            }
        }
        return null
    }

    /**
     * 相机线段遮挡检测：从飞机到期望眼位采样，
     * 被地形或楼宇挡住时返回 false（相机应拉近）。
     */
    cameraSegmentClear(ax, ay, az, bx, by, bz) {
        const dx = bx - ax
        const dy = by - ay
        const dz = bz - az
        const len = Math.hypot(dx, dy, dz)
        if (len < 0.01) return true
        // M26.3：相机遮挡采样间距 1.4→2.0m（最小楼宽 4m 级，仍可稳定命中），
        // 配合建筑空间哈希，避免相机逐级拉近时每帧大量全量遍历。
        const steps = Math.max(4, Math.ceil(len / 2.0))
        for (let i = 1; i <= steps; i++) {
            const t = i / steps
            const x = ax + dx * t
            const y = ay + dy * t
            const z = az + dz * t
            if (y < this.heightAt(x, z) + 0.5) return false
            if (this.collideBuilding(x, y, z, 0.35)) return false
        }
        return true
    }

    /** 主干道车辆沿道路往返移动 */
    _updateTraffic(dt) {
        if (!this._trafficPrimitive || !this._trafficCars) return
        for (const c of this._trafficCars) {
            c.pos += c.dir * c.speed * dt
            if (c.pos >= c.max) {
                c.pos = c.max
                c.dir = -1
            } else if (c.pos <= c.min) {
                c.pos = c.min
                c.dir = 1
            }
            const ox = c.axis === "z" ? c.fixed : c.pos
            const oz = c.axis === "z" ? c.pos : c.fixed
            for (let i = c.start; i < c.start + c.count; i++) {
                const bv = this._trafficBase[i]
                const ov = this._trafficOut[i]
                ov[0] = bv[0] + ox
                ov[1] = bv[1]
                ov[2] = bv[2] + oz
            }
        }
        this.renderer.update(this._trafficPrimitive, {
            vertices: this._trafficOut
        })
    }

    /** 云缓慢漂移并循环；M26 同时驱动流式区块 */
    update(dt, px, pz, fx, fz) {
        this._updateTraffic(dt)
        if (this.chunks) this.chunks.update(dt, px, pz, fx, fz)
        if (!this._cloudPrimitive || !this._cloudBase) return
        this._cloudOffset = (this._cloudOffset + dt * 1.6) % 400
        const out = this._cloudBase.map((v) => {
            let x = v[0] + this._cloudOffset
            if (x > 220) x -= 440
            return [x, v[1], v[2]]
        })
        this.renderer.update(this._cloudPrimitive, { vertices: out })
    }

    _setRingVisual(ring, passed, lineOpacity) {
        if (!ring.primitive || !this.renderer) return
        const baseColor = ring.color || RING_COLOR
        this.renderer.update(ring.primitive, {
            color: passed ? RING_PASSED_COLOR : baseColor,
            opacity: lineOpacity
        })
        if (ring.disk) {
            this.renderer.update(ring.disk, {
                color: passed ? RING_PASSED_COLOR : baseColor,
                opacity: passed ? 0 : lineOpacity * 0.042
            })
        }
    }

    setRingPassed(ring, passed) {
        ring.passed = passed
        this._setRingVisual(ring, passed, passed ? 0.55 : 0.95)
    }

    /** 关卡模式：只激活前 n 个光环，其余隐藏 */
    setActiveRingCount(n) {
        this.activeRingCount = n
        this._applyRingVisibility()
    }

    _applyRingVisibility() {
        if (!this.rings.length) return
        this.rings.forEach((ring, i) => {
            const active = i < this.activeRingCount
            if (ring.primitive && this.renderer) {
                this.renderer.update(ring.primitive, {
                    opacity: active ? (ring.passed ? 0.55 : 0.95) : 0
                })
            }
            if (ring.disk && this.renderer) {
                this.renderer.update(ring.disk, {
                    opacity: active ? (ring.passed ? 0 : 0.04) : 0
                })
            }
        })
    }

    resetRings() {
        for (const ring of this.rings) {
            this.setRingPassed(ring, false)
        }
        this._applyRingVisibility()
    }
}
