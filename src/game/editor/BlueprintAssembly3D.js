/**
 * M19 蓝图部件 3D 装配渲染器（决策 111）。
 *
 * 定位：把 `bakeBlueprintGeometry` 产出的 BakedPart（扁平顶点、逐顶点色、
 * opacity、smooth、visible、geometryKey）实时挂到编辑器 3D 预览的 renderer 上，
 * 让玩家在编辑器里添加 / 移动 / 旋转 / 缩放 / 改色 / 显隐部件时，中栏 3D 能
 * 直接看到对应变化，而不是只能看整机涂装。
 *
 * 与飞行渲染的关系：
 * - 复用 PlaneGeometry.createPart 生成 albedoLinear / 法线 / out / shaded 缓冲，
 *   复用 PlaneLighting.shadePart 做同一套 CPU 光照（半球 + Blinn-Phong + Fresnel），
 *   因此蓝图件与官方整机的质感一致；
 * - 烘焙顶点已经按 S→Rz→Rx→Ry→T 变换到蓝图坐标系，编辑器又是恒等 model，
 *   所以这里不再做每帧顶点变换，out 直接等于 base，只在相机移动时重算光照色；
 * - 尾焰（geometryKey=flame）与飞行中一致：不做光照、保留烘焙的固定暖色，
 *   仅在颜色 / 透明度变化时推送。
 *
 * 整机参考与接管（替换语义）：
 * - 蓝图中出现过的 geometryKey（含 visible=false 的隐藏件）会进入 suppressed
 *   集合；EditorPreview3D 据此把官方整机的同名 part 淡出，避免蓝图件与整机
 *   重合产生 z-fighting。蓝图未覆盖的 key（如尚未注册的起落架、座舱框）继续显示
 *   整机参考，因此空蓝图也能看到完整飞机。
 * - 隐藏部件（visible=false）不创建 mesh，但仍占用 suppressed，使整机同名件
 *   保持隐藏（用户显式隐藏后不会又冒出整机）。
 *
 * 生命周期：sync() 按「uid + geometryKey」做增量 diff（复合模板如起落架会把
 * 一个 uid 展开成多个 geometryKey 子几何，必须各自独立，不能只用 uid 作键，
 * 否则同 uid 的子件会互相覆盖、误 remove 已在场景中的图元）；顶点数 /
 * geometryKey / smooth 变化才重建 GPU 缓冲，仅颜色 / 透明度变化走 update；
 * update(env) 每帧重算光照；dispose() 移除全部图元。renderer 由
 * EditorPreview3D 持有，本模块不负责创建。
 */
import { createPart } from "../PlaneGeometry.js"
import { albedoToLinear, computeFaceNormals, shadePart } from "../PlaneLighting.js"

const DEFAULT_ENV = {
    eye: [0, 8, 12],
    lightDir: [0.55, 0.36, -0.55],
    lightColor: [1.0, 0.84, 0.68],
    sky: [0.32, 0.42, 0.6],
    ground: [0.16, 0.13, 0.11],
    exposure: 1.02
}

/** 扁平 [x,y,z,...] 转 renderer / createPart 需要的嵌套三元组。 */
export function flatToTriples(flat) {
    const count = Math.floor(flat.length / 3)
    const out = new Array(count)
    for (let i = 0, j = 0; i < flat.length; i += 3, j++) {
        out[j] = [flat[i], flat[i + 1], flat[i + 2]]
    }
    return out
}

/**
 * 部件渲染签名：顶点数 / geometryKey / smooth / 透明度 / 颜色任一变化都需要同步。
 * 颜色按顶点拼接（烘焙颜色数量等于顶点数），避免高频改色时漏更新。
 */
function signature(b) {
    return [
        b.geometryKey || b.templateId || "",
        b.vertices.length,
        b.opacity == null ? 1 : b.opacity,
        b.smooth === true ? 1 : 0,
        b.visible === false ? 0 : 1,
        Array.isArray(b.colors) ? b.colors.join(",") : ""
    ].join("|")
}

function isFlameKey(key) {
    return key === "flame"
}

/**
 * 创建蓝图装配渲染器。
 *
 * @param {object} renderer Renderer3D 实例（需有 addMesh/update/remove/lastPrimitive）
 * @param {object} [options]
 * @param {object} [options.env] 初始光照环境（每帧 update 可覆盖）
 * @returns {{sync:(parts:Array)=>Set<string>, update:(env?:object)=>void, dispose:()=>void, size:number}|null}
 */
export function createBlueprintAssembly(renderer, options = {}) {
    if (!renderer || typeof renderer.addMesh !== "function") return null

    /** @type {Map<string, {uid:string,key:string,part:object,primitive:object,signature:string,vertexCount:number}>} */
    const entries = new Map()
    let env = { ...DEFAULT_ENV, ...(options.env || {}) }

    function ensureStaticBuffers(part) {
        // 烘焙顶点已是最终蓝图坐标：恒等变换下 out 直接拷贝 base。
        if (
            !part.out ||
            part.out.length !== part.base.length ||
            part.out[0] === undefined
        ) {
            part.out = part.base.map((v) => [v[0], v[1], v[2]])
        }
        if (
            part.smooth &&
            part.localNormals &&
            (!part.normalsOut ||
                part.normalsOut.length !== part.localNormals.length)
        ) {
            part.normalsOut = part.localNormals.map((n) => [n[0], n[1], n[2]])
        }
    }

    function addEntry(b) {
        const key = b.geometryKey || b.templateId || "part"
        const triples = flatToTriples(b.vertices)
        const opacity = b.opacity == null ? 1 : b.opacity
        const smooth = b.smooth === true

        // name 用 geometryKey，使 PlaneLighting.getMaterial 命中机身 / 座舱 / 尾焰材质。
        const part = createPart(key, { vertices: triples, colors: b.colors }, opacity, smooth)
        ensureStaticBuffers(part)

        renderer.addMesh({
            vertices: part.base,
            colors: part.colors,
            normals: part.localNormals || undefined,
            opacity: part.opacity,
            unlit: true
        })
        const primitive = renderer.lastPrimitive

        return {
            uid: b.uid,
            key,
            part,
            primitive,
            signature: signature(b),
            vertexCount: triples.length
        }
    }

    function removeEntry(e) {
        if (!e || !e.primitive) return
        try {
            renderer.remove(e.primitive)
        } catch {
            /* 图元可能已被外部移除，忽略 */
        }
    }

    /** 仅颜色 / 透明度变化（顶点数与几何类型不变）：不重建 GPU 缓冲。 */
    function refreshColors(e, b) {
        const part = e.part
        const vertexCount = part.base.length
        if (Array.isArray(b.colors) && b.colors.length === vertexCount) {
            part.colors = b.colors.slice()
            part.albedoLinear = b.colors.map((c) => albedoToLinear(c))
        }
        if (b.opacity != null) part.opacity = b.opacity

        if (isFlameKey(e.key)) {
            // 尾焰不做 CPU 光照，直接推送烘焙暖色与透明度。
            renderer.update(e.primitive, {
                colors: part.colors,
                opacity: part.opacity
            })
            return
        }

        const normals =
            part.smooth && part.localNormals
                ? part.localNormals
                : computeFaceNormals(part.out)
        const shaded = shadePart(part, normals, env)
        renderer.update(e.primitive, { colors: shaded, opacity: part.opacity })
    }

    /**
     * 用最新烘焙结果做增量同步。
     * @param {Array} bakedParts bakeBlueprintGeometry().parts（含 visible=false）
     * @returns {Set<string>} 蓝图中出现过的 geometryKey（含隐藏件），用于抑制整机同名件
     */
    function sync(bakedParts) {
        const next = new Map()
        const suppressed = new Set()
        const list = Array.isArray(bakedParts) ? bakedParts : []
        // 同一 uid 下若出现重复 geometryKey（极端复合件），用序号区分，保证键稳定唯一。
        const keyCounts = new Map()

        for (const b of list) {
            if (!b || !Array.isArray(b.vertices) || b.vertices.length < 9) continue
            const key = b.geometryKey || b.templateId || null
            if (key) suppressed.add(key)

            // 隐藏件不创建 / 保留 mesh，但 key 已加入 suppressed 以抑制整机。
            if (b.visible === false) continue

            const uid =
                b.uid || `${key || "p"}_${next.size}_${b.vertices.length}`
            // 复合模板（起落架等）一个 uid 对应多个 geometryKey 子几何，
            // 必须把 geometryKey 纳入 entry 键，否则后一个子件会覆盖前一个。
            const baseEntryKey = `${uid}::${key || b.templateId || "part"}`
            const seen = keyCounts.get(baseEntryKey) || 0
            keyCounts.set(baseEntryKey, seen + 1)
            const entryKey = seen === 0 ? baseEntryKey : `${baseEntryKey}#${seen + 1}`

            const sig = signature(b)
            const old = entries.get(entryKey)
            const vertexCount = b.vertices.length / 3
            const smooth = b.smooth === true

            const geometryUnchanged =
                old &&
                old.vertexCount === vertexCount &&
                old.key === key &&
                old.part.smooth === smooth

            if (old && geometryUnchanged && old.signature === sig) {
                next.set(entryKey, old)
                continue
            }

            if (old && geometryUnchanged) {
                // 顶点 / 法线类型没变，只更新颜色与透明度。
                refreshColors(old, b)
                old.signature = sig
                next.set(entryKey, old)
                continue
            }

            if (old) removeEntry(old)
            const entry = addEntry(b)
            next.set(entryKey, entry)
        }

        // 删除蓝图中已不存在（或变为隐藏）的部件。
        for (const [entryKey, e] of entries) {
            if (!next.has(entryKey)) removeEntry(e)
        }

        entries.clear()
        for (const [entryKey, e] of next) entries.set(entryKey, e)

        return suppressed
    }

    /** 每帧重算非尾焰部件的光照色（相机移动产生高光变化）。 */
    function update(nextEnv) {
        if (nextEnv && typeof nextEnv === "object") {
            env = { ...env, ...nextEnv }
        }
        for (const e of entries.values()) {
            if (isFlameKey(e.key)) continue
            const part = e.part
            const normals =
                part.smooth && part.localNormals
                    ? part.localNormals
                    : computeFaceNormals(part.out)
            const shaded = shadePart(part, normals, env)
            renderer.update(e.primitive, { colors: shaded })
        }
    }

    function dispose() {
        for (const e of entries.values()) removeEntry(e)
        entries.clear()
    }

    return {
        sync,
        update,
        dispose,
        get size() {
            return entries.size
        }
    }
}
