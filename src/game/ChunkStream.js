/**
 * M26 流式大地图（自由飞行优先）
 *
 * 设计要点：
 * - 以玩家为中心按 CHUNK 米分块，只加载 LOAD_R 圈内的区块，离开 UNLOAD_R 圈即
 *   renderer.remove 卸载（顶点/绘制都不进入场景），实现“附近才存在、远处不渲染”。
 * - 核心机场 / 跑道 / 城市 / 山村 / 闯关航线都在 [-240,240] 方形内（World 手工构建），
 *   对应 chunk 索引 cx,cz ∈ {-1,0}，本模块跳过这 4 块，避免重复地形与装饰穿插。
 * - 外围地形高度由 World.heightAt 全局连续函数给出（海岸 -> 丘陵），chunk 边界对齐
 *   240m，保证与核心地形在 x/z=±240 处共边。
 * - 雾以“生成时的玩家位置”为中心烘焙进顶点色；chunk 尺寸小、加载半径内移动有限，
 *   误差可接受，卸载/重载时按新位置刷新。
 * - 背面/距离剔除：已加载但明显位于相机身后且较远的 chunk 用 opacity=0 隐藏，
 *   状态变化时才调用 renderer.update，避免每帧上传。
 *
 * 本模块只负责“外围自然地貌 + 树木岩石”，外围城市/村庄/碰撞在后续阶段接入。
 */

import GeometryBuilder, { mixColor } from "./GeometryBuilder"
import {
    CHUNK,
    CORE_INDEX,
    planChunk,
    riverCenterX,
    riverDistance,
    chunkHasRiver,
    RIVER_WATER_WIDTH
} from "./OuterBiome"

const SEG = 20 // 每块 20×20 格，顶点间距 12m
const LOAD_R = 2 // 5×5 加载圈
const UNLOAD_R = 3 // 超过 3 圈卸载（滞回，避免边界抖动）
const FOG_COLOR = "#c08a78"
const FOG_NEAR = 250
const FOG_FAR = 470
const CULL_DIST = 175 // 身后超过该距离才隐藏
const CULL_DOT = -0.18 // 水平朝向点积阈值（约 100° 以外）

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

export default class ChunkStream {
    constructor(world) {
        this.world = world
        this.renderer = null
        this.chunks = new Map()
        this.queue = []
        this.enabled = false
        this._timer = 0
        this._lastCx = null
        this._lastCz = null
        this._px = 0
        this._pz = 0
        this._fx = 0
        this._fz = -1
    }

    attach(renderer) {
        this.renderer = renderer
    }

    setEnabled(on) {
        if (this.enabled === on) return
        this.enabled = on
        if (!on) this.unloadAll()
    }

    key(cx, cz) {
        return cx + "," + cz
    }

    /** 每帧调用；px/pz 为飞机位置，fx/fz 为水平朝向（单位向量） */
    update(dt, px, pz, fx, fz) {
        if (!this.enabled || !this.renderer || px == null) return
        this._px = px
        this._pz = pz
        if (fx != null) {
            this._fx = fx
            this._fz = fz
        }

        const cx = Math.floor(px / CHUNK)
        const cz = Math.floor(pz / CHUNK)
        this._timer -= dt

        if (cx !== this._lastCx || cz !== this._lastCz || this._timer <= 0) {
            this._lastCx = cx
            this._lastCz = cz
            this._timer = 0.25
            this._scan(cx, cz)
        }

        // 每帧最多生成 1 块，避免跨块瞬间卡顿
        if (this.queue.length) {
            const k = this.queue.shift()
            if (!this.chunks.has(k)) this._load(k)
        }

        this._cull()
    }

    _scan(cx, cz) {
        for (let dz = -LOAD_R; dz <= LOAD_R; dz++) {
            for (let dx = -LOAD_R; dx <= LOAD_R; dx++) {
                const x = cx + dx
                const z = cz + dz
                const k = this.key(x, z)
                if (!this.chunks.has(k) && !this.queue.includes(k)) {
                    this.queue.push(k)
                }
            }
        }
        for (const [k, ch] of this.chunks) {
            if (
                Math.abs(ch.cx - cx) > UNLOAD_R ||
                Math.abs(ch.cz - cz) > UNLOAD_R
            ) {
                this._unload(k)
            }
        }
    }

    _isCore(cx, cz) {
        return CORE_INDEX.includes(cx) && CORE_INDEX.includes(cz)
    }

    _load(k) {
        const [cx, cz] = k.split(",").map(Number)
        // 核心方形：World 已手工构建，仅占位不生成
        if (this._isCore(cx, cz)) {
            this.chunks.set(k, { cx, cz, core: true })
            return
        }

        const x0 = cx * CHUNK
        const z0 = cz * CHUNK

        // ---- 地形网格 ----
        const xs = []
        const zs = []
        for (let i = 0; i <= SEG; i++) {
            xs.push(x0 + (CHUNK * i) / SEG)
            zs.push(z0 + (CHUNK * i) / SEG)
        }
        const values = []
        const colors = []
        for (let zi = 0; zi <= SEG; zi++) {
            const row = []
            const crow = []
            for (let xi = 0; xi <= SEG; xi++) {
                const x = xs[xi]
                const z = zs[zi]
                const y = this.world.heightAt(x, z)
                row.push(y)
                crow.push(this._terrainColor(x, y, z))
            }
            values.push(row)
            colors.push(crow)
        }
        this.renderer.addSurface({ x: xs, z: zs, values, colors })
        const terrain = this.renderer.lastPrimitive

        // ---- 河流 / 密林 / 村庄 / 小镇 / 树石 ----
        const features = this._buildFeatures(cx, cz, x0, z0)
        let decorPrim = null
        if (features && features.solid) {
            this.renderer.addMesh(features.solid)
            decorPrim = this.renderer.lastPrimitive
        }

        // M26.3：外围小镇/村庄建筑注册到世界碰撞（此前只存在 chunk 局部数组，
        // 导致可穿楼；卸载时由 removeBuilding 同步移除空间哈希）。
        const buildings = features ? features.buildings : []
        for (const b of buildings) this.world.addBuilding(b)

        this.chunks.set(k, {
            cx,
            cz,
            terrain,
            decor: decorPrim,
            buildings,
            hidden: false
        })
    }

    _unload(k) {
        const ch = this.chunks.get(k)
        if (!ch) return
        if (ch.terrain) this.renderer.remove(ch.terrain)
        if (ch.decor) this.renderer.remove(ch.decor)
        // 同步移除该区块注册的建筑碰撞体（含空间哈希），避免卸载后撞“空气楼”
        if (ch.buildings && ch.buildings.length) {
            for (const b of ch.buildings) this.world.removeBuilding(b)
        }
        this.chunks.delete(k)
    }

    unloadAll() {
        for (const k of Array.from(this.chunks.keys())) this._unload(k)
        this.queue.length = 0
        this._lastCx = null
        this._lastCz = null
    }

    /** 以玩家为中心的距离雾 + 地貌分层配色 */
    _terrainColor(x, y, z) {
        const slope = this.world._slopeAt(x, z)
        const n = valueNoise(x * 0.08 + 7, z * 0.08 - 3)

        let base
        if (y < -1.6) {
            base = mixColor("#122c47", "#1d4263", clamp((y + 5.5) / 4, 0, 1))
        } else if (y < -0.55) {
            base = mixColor("#2a5a78", "#3d7191", n)
        } else if (y < 0.35) {
            base = mixColor("#c2ab7c", "#ddc99a", n)
        } else if (y < 7) {
            base = mixColor("#557a38", "#6f9449", n)
        } else if (y < 14) {
            base = mixColor("#43612f", "#5a7a3c", n)
        } else if (y < 22) {
            base = mixColor("#6f6a5e", "#8a8478", n)
        } else {
            base = mixColor("#dfe7ef", "#f4f8fc", n)
        }
        // 仅在较陡且较高处强制岩石，缓坡保留植被
        if (slope > 0.55 && y > 6) {
            base = mixColor(
                "#5d6b46",
                "#8a8478",
                clamp((slope - 0.55) / 0.35, 0, 1)
            )
        }

        const d = Math.hypot(x - this._px, z - this._pz)
        const fog = smooth((d - FOG_NEAR) / (FOG_FAR - FOG_NEAR))
        if (fog > 0) base = mixColor(base, FOG_COLOR, fog * 0.85)
        return base
    }

    /**
     * 生成一个 chunk 的全部外围装饰（合并为单个 mesh）。
     * 返回 { solid, buildings }；buildings 为需注册碰撞的楼/房。
     */
    _buildFeatures(cx, cz, x0, z0) {
        const plan = planChunk(cx, cz)
        const seed = plan
            ? plan.seed
            : (cx * 73856093) ^ (cz * 19349663)
        const rnd = mulberry32(seed >>> 0)
        const b = new GeometryBuilder()
        const buildings = []
        const settlement = this.world.getSettlement(cx, cz)
        const kind = plan ? plan.kind : "grass"

        const inSettlement = (x, z, pad = 3) =>
            !!settlement &&
            Math.hypot(x - settlement.centerX, z - settlement.centerZ) <
                settlement.radius + pad

        // ---- 蜿蜒河流：沿 z 采样铺水面（仅在已下切的低洼段） ----
        if (chunkHasRiver(cx, cz)) {
            for (let z = z0; z <= z0 + CHUNK; z += 16) {
                const rx = riverCenterX(z, 1.7)
                const rx2 = riverCenterX(z, 4.2)
                for (const rxc of [rx, rx2]) {
                    if (rxc < x0 - 16 || rxc > x0 + CHUNK + 16) continue
                    const rr = Math.hypot(rxc, z)
                    const gy = this.world.heightAt(rxc, z)
                    // 仅在稳定陆地（r>360）的下切河槽铺水；
                    // 排除近海深海床，避免水面悬浮在海面之上。
                    if (rr < 360 || gy > 0.1 || gy < -2.5) continue
                    b.addPlane(rxc, -0.12, z, RIVER_WATER_WIDTH, 19, (px, py, pz) =>
                        mixColor(
                            "#2b6388",
                            "#3a82a8",
                            valueNoise(px * 0.2, pz * 0.2)
                        )
                    )
                }
            }
        }

        // ---- 小镇 / 村庄建筑（先于树木，聚落范围内不种树石） ----
        if (settlement && kind === "town") {
            this._buildTown(b, settlement, rnd, buildings)
        } else if (settlement && kind === "village") {
            this._buildVillage(b, settlement, rnd, buildings)
        }

        // ---- 树木：密林成簇，聚落/河道内避让 ----
        let targetTrees
        if (kind === "forest") targetTrees = 95 + Math.floor(rnd() * 40)
        else if (kind === "town") targetTrees = 10 + Math.floor(rnd() * 8)
        else if (kind === "village") targetTrees = 16 + Math.floor(rnd() * 10)
        else targetTrees = 26 + Math.floor(rnd() * 18)

        const clusters =
            kind === "forest" ? 3 + Math.floor(rnd() * 3) : 0
        const centers = []
        for (let c = 0; c < clusters; c++) {
            centers.push({
                x: x0 + 30 + rnd() * (CHUNK - 60),
                z: z0 + 30 + rnd() * (CHUNK - 60),
                r: 22 + rnd() * 26
            })
        }

        let trees = 0
        let guard = 0
        while (trees < targetTrees && guard < targetTrees * 8) {
            guard++
            let x
            let z
            if (clusters) {
                const c = centers[Math.floor(rnd() * centers.length)]
                const ang = rnd() * Math.PI * 2
                const rad = Math.sqrt(rnd()) * c.r
                x = c.x + Math.cos(ang) * rad
                z = c.z + Math.sin(ang) * rad
            } else {
                x = x0 + rnd() * CHUNK
                z = z0 + rnd() * CHUNK
            }
            if (x < x0 || x > x0 + CHUNK || z < z0 || z > z0 + CHUNK) continue
            if (inSettlement(x, z)) continue
            if (riverDistance(x, z) < 16) continue
            const y = this.world.heightAt(x, z)
            if (y < 1.0 || y > 22) continue
            if (this.world._slopeAt(x, z) > 0.5) continue
            const s = 0.8 + rnd() * 0.9
            this._addTree(b, x, y, z, s, rnd)
            trees++
        }

        // ---- 岩石 ----
        const targetRocks = 8 + Math.floor(rnd() * 8)
        let rocks = 0
        guard = 0
        while (rocks < targetRocks && guard < targetRocks * 6) {
            guard++
            const x = x0 + rnd() * CHUNK
            const z = z0 + rnd() * CHUNK
            if (inSettlement(x, z, 0)) continue
            if (riverDistance(x, z) < 16) continue
            const y = this.world.heightAt(x, z)
            if (y < 0.4) continue
            const r = 0.5 + rnd() * 1.3
            b.addSphere(
                x, y + r * 0.35, z, r, 6, 4,
                mixColor("#777166", "#948d80", rnd()),
                { scaleY: 0.7 }
            )
            rocks++
        }

        if (!b.vertices.length) return { solid: null, buildings }
        return { solid: b.build(), buildings }
    }

    _addTree(b, x, y, z, s, rnd) {
        const trunkH = 1.3 * s
        b.addCylinder(
            x, y + trunkH / 2, z,
            0.14 * s, 0.22 * s, trunkH, 5, "#6b4a2f"
        )
        b.addCone(
            x, y + trunkH + 1.1 * s, z,
            0, 1.35 * s, 2.3 * s, 6,
            mixColor("#35602a", "#4a7a36", rnd())
        )
        b.addCone(
            x, y + trunkH + 2.2 * s, z,
            0, 0.95 * s, 1.8 * s, 6,
            mixColor("#3f6b2f", "#56853f", rnd())
        )
    }

    /** 外围小镇：十字道路 + 网格楼群（低矮为主，少量高楼），注册碰撞 */
    _buildTown(b, s, rnd, buildings) {
        const cx = s.centerX
        const cz = s.centerZ
        const R = s.radius
        const gy = this.world.heightAt(cx, cz)
        const roadLen = R * 1.2

        // 硬化地块（半宽 0.62R，落在完全压平区内，边缘不穿插）
        b.addPlane(cx, gy + 0.045, cz, R * 1.24, R * 1.24, (px, py, pz) => {
            const n = valueNoise(px * 0.3, pz * 0.3)
            return mixColor("#5d6672", "#6d7682", n)
        }, { segX: 6, segZ: 6 })

        // 十字主路
        b.addPlane(cx, gy + 0.07, cz, 5, roadLen, "#383d45", {
            segX: 1,
            segZ: 8
        })
        b.addPlane(cx, gy + 0.07, cz, roadLen, 5, "#383d45", {
            segX: 8,
            segZ: 1
        })
        for (let d = -roadLen / 2 + 4; d < roadLen / 2; d += 8) {
            b.addPlane(cx, gy + 0.085, cz + d, 0.25, 2.4, "#c9b458")
            b.addPlane(cx + d, gy + 0.085, cz, 2.4, 0.25, "#c9b458")
        }

        const glass = ["#6f8aa3", "#7e97ad", "#5f7a93", "#8ba3b8"]
        const concrete = ["#9aa3ad", "#b3b9c2", "#8b949e", "#a7a29a"]
        const roof = ["#4b5563", "#57606b", "#3f4750"]
        const step = 11
        const span = R * 0.62

        for (let gx = -span; gx <= span; gx += step) {
            for (let gz = -span; gz <= span; gz += step) {
                // 避开十字道路走廊
                if (Math.abs(gx) < 6.5 || Math.abs(gz) < 6.5) continue
                if (rnd() > 0.5) continue

                const bx = cx + gx + (rnd() - 0.5) * 1.6
                const bz = cz + gz + (rnd() - 0.5) * 1.6
                const by = this.world.heightAt(bx, bz)
                const dc = Math.hypot(gx, gz)
                const core = clamp(1 - dc / span, 0, 1)
                const h = 5 + rnd() * 7 + core * rnd() * 9
                const w = 4.2 + rnd() * 1.4
                const d = 4.2 + rnd() * 1.4
                const rot = rnd() < 0.5 ? 0 : Math.PI / 2
                const palette = rnd() < 0.5 ? glass : concrete
                const wall = palette[Math.floor(rnd() * palette.length)]

                b.addBox(bx, by + h / 2 - 0.35, bz, w, h, d, wall, rot)
                if (h > 8) {
                    this.world._addWindows(
                        b, bx, bz, w, d, h, rot, rnd, by - 0.35
                    )
                }
                b.addBox(
                    bx, by + h - 0.1, bz,
                    w * 0.5, 0.5, d * 0.5,
                    roof[Math.floor(rnd() * roof.length)], rot
                )
                buildings.push({ x: bx, z: bz, w, d, h, rot })
            }
        }
    }

    /** 外围村庄：一条土路 + 5~9 栋坡顶农舍，注册碰撞（含屋顶高度） */
    _buildVillage(b, s, rnd, buildings) {
        const cx = s.centerX
        const cz = s.centerZ
        const R = s.radius
        const gy = this.world.heightAt(cx, cz)

        // 一条穿过村庄的土路（随机朝向）
        const pathAng = rnd() * Math.PI * 2
        const pathLen = R * 1.15
        b.addPlane(
            cx, gy + 0.06, cz,
            2.4, pathLen, "#8a7a5c",
            { rotY: -pathAng + Math.PI / 2, segX: 1, segZ: 6 }
        )

        const walls = ["#d8cfc0", "#c9b8a3", "#e3ddd0", "#c2b29c"]
        const roofs = ["#8a4b3a", "#6f4a3a", "#7a6a55", "#94563f"]
        const count = 5 + Math.floor(rnd() * 4)

        for (let i = 0; i < count; i++) {
            const ang = rnd() * Math.PI * 2
            const rad = 5 + rnd() * (R - 9)
            const bx = cx + Math.cos(ang) * rad
            const bz = cz + Math.sin(ang) * rad
            const by = this.world.heightAt(bx, bz)
            const w = 3.2 + rnd() * 1.8
            const d = 3.0 + rnd() * 1.6
            const wallH = 2.2 + rnd() * 0.9
            const rot = rnd() * Math.PI
            const wall = walls[Math.floor(rnd() * walls.length)]
            const roof = roofs[Math.floor(rnd() * roofs.length)]

            b.addBox(bx, by + wallH / 2 - 0.3, bz, w, wallH, d, wall, rot)
            b.addCone(
                bx, by + wallH + 0.42, bz,
                0, Math.max(w, d) * 0.78, 1.5, 4, roof,
                { rotY: rot + Math.PI / 4 }
            )
            buildings.push({
                x: bx,
                z: bz,
                w,
                d,
                h: wallH + 1.3,
                rot
            })
        }
    }

    /** 身后远处区块隐藏（状态变化才写 opacity） */
    _cull() {
        if (!this.renderer) return
        for (const ch of this.chunks.values()) {
            if (ch.core || !ch.terrain) continue
            const dx = ch.cx * CHUNK + CHUNK / 2 - this._px
            const dz = ch.cz * CHUNK + CHUNK / 2 - this._pz
            const dist = Math.hypot(dx, dz)
            const behind =
                dist > CULL_DIST &&
                (dx * this._fx + dz * this._fz) / (dist || 1) < CULL_DOT
            if (behind === ch.hidden) continue
            ch.hidden = behind
            const op = behind ? 0 : 1
            this.renderer.update(ch.terrain, { opacity: op })
            if (ch.decor) this.renderer.update(ch.decor, { opacity: op })
        }
    }
}
