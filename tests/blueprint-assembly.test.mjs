/**
 * M19 蓝图部件 3D 装配渲染器测试（决策 111）。
 *
 * 不依赖 WebGL：用 mock renderer 记录 addMesh/update/remove，验证：
 * - 首次同步按可见部件 add，顶点由扁平转嵌套、颜色/法线/透明度/unlit 正确；
 * - 相同输入幂等（不重建、不更新）；
 * - 仅颜色/透明度变化走 update，顶点数变化走 remove+add；
 * - 删除 / 隐藏部件移除图元，隐藏件仍进入 suppressed 集合；
 * - 每帧光照 update 输出 0-255 整数色；尾焰不做光照、保留原色；
 * - 复合模板（起落架）同一 uid 展开多个 geometryKey 时各自独立增量同步；
 * - dispose 移除全部图元。
 *
 * 加载方式同 blueprint-real-geometry：合并 Livery/PlaneLighting/PlaneGeometry/
 * BlueprintAssembly3D 并删除 ESM import（无扩展名相对导入无法直接解析）。
 *
 * 运行：node tests/blueprint-assembly.test.mjs
 */
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"
import assert from "node:assert/strict"

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, "..")
const read = (p) => readFileSync(join(root, p), "utf8")

async function loadMerged(files) {
    let src = files.map(read).join("\n")
    src = src.replace(/^import[\s\S]*?from\s*"[^"]+"\s*;?\s*$/gm, "")
    const url =
        "data:text/javascript;base64," + Buffer.from(src, "utf8").toString("base64")
    return import(url)
}

const mod = await loadMerged([
    "src/game/Livery.js",
    "src/game/PlaneLighting.js",
    "src/game/PlaneGeometry.js",
    "src/game/editor/BlueprintAssembly3D.js"
])
const { createBlueprintAssembly, flatToTriples } = mod

function createMockRenderer() {
    const added = []
    const updated = []
    const removed = []
    // 模拟 vendor renderer3d 的 scene.primitives 归属校验：
    // update 一个已 remove 的图元会抛 "primitive is not in the current scene"。
    const scene = []
    let last = null
    return {
        added,
        updated,
        removed,
        addMesh(options) {
            const primitive = { kind: "mesh", ...options }
            scene.push(primitive)
            added.push(primitive)
            last = primitive
            return this
        },
        get lastPrimitive() {
            return last
        },
        update(primitive, patch) {
            if (!scene.includes(primitive)) {
                throw new Error("Renderer3D.update: primitive is not in the current scene.")
            }
            updated.push({ primitive, patch })
            Object.assign(primitive, patch)
            return this
        },
        remove(primitive) {
            const index = scene.indexOf(primitive)
            if (index >= 0) scene.splice(index, 1)
            removed.push(primitive)
            return this
        }
    }
}

/** 一个三角形（3 顶点，扁平 9 数）。 */
function tri(overrides = {}) {
    return {
        uid: "u1",
        templateId: "fuselage.std",
        geometryKey: "fuselage",
        name: "机身",
        vertices: [0, 0, 0, 1, 0, 0, 0, 1, 0],
        colors: ["#ff0000", "#ff0000", "#ff0000"],
        opacity: 1,
        smooth: true,
        visible: true,
        ...overrides
    }
}

let passed = 0
function test(name, fn) {
    try {
        fn()
        passed++
        console.log(`  ✓ ${name}`)
    } catch (e) {
        console.error(`  ✗ ${name}`)
        console.error(e)
        process.exitCode = 1
    }
}

test("flatToTriples：扁平数组转嵌套三元组", () => {
    const out = flatToTriples([0, 0, 0, 1, 2, 3])
    assert.deepEqual(out, [[0, 0, 0], [1, 2, 3]])
})

test("首次同步：可见件 addMesh，顶点嵌套、颜色/法线/透明度/unlit 正确", () => {
    const r = createMockRenderer()
    const asm = createBlueprintAssembly(r)
    const suppressed = asm.sync([tri(), tri({ uid: "u2", geometryKey: "canopy", opacity: 0.72 })])

    assert.equal(r.added.length, 2)
    assert.equal(asm.size, 2)
    const first = r.added[0]
    assert.equal(first.vertices.length, 3)
    assert.deepEqual(first.vertices[0], [0, 0, 0])
    assert.equal(first.colors.length, 3)
    assert.equal(first.opacity, 1)
    assert.equal(first.unlit, true)
    assert.ok(Array.isArray(first.normals) && first.normals.length === 3)
    assert.equal(r.added[1].opacity, 0.72)
    assert.ok(suppressed.has("fuselage"))
    assert.ok(suppressed.has("canopy"))
})

test("相同输入再次同步：幂等，不 add / update / remove", () => {
    const r = createMockRenderer()
    const asm = createBlueprintAssembly(r)
    const parts = [tri()]
    asm.sync(parts)
    const addedAfterFirst = r.added.length
    const updatedAfterFirst = r.updated.length

    asm.sync(parts)
    assert.equal(r.added.length, addedAfterFirst)
    assert.equal(r.updated.length, updatedAfterFirst)
    assert.equal(r.removed.length, 0)
})

test("仅颜色变化：不重建缓冲，走 update 并输出光照色", () => {
    const r = createMockRenderer()
    const asm = createBlueprintAssembly(r)
    asm.sync([tri()])

    asm.sync([tri({ colors: ["#00ff00", "#00ff00", "#00ff00"] })])

    assert.equal(r.added.length, 1)
    assert.equal(r.removed.length, 0)
    assert.equal(r.updated.length, 1)
    const patch = r.updated[0].patch
    assert.ok(Array.isArray(patch.colors))
    assert.equal(patch.colors.length, 3)
    // shadePart 输出 0-255 整数 RGB。
    for (const c of patch.colors) {
        assert.ok(Array.isArray(c) && c.length === 3)
        for (const v of c) {
            assert.ok(Number.isInteger(v) && v >= 0 && v <= 255)
        }
    }
    // 纯绿 albedo 经光照后绿通道应占主导（证明新颜色确实进入了光照计算）。
    assert.ok(patch.colors[0][1] > patch.colors[0][0])
    assert.ok(patch.colors[0][1] > patch.colors[0][2])
})

test("顶点数变化：remove 旧图元并重新 add", () => {
    const r = createMockRenderer()
    const asm = createBlueprintAssembly(r)
    asm.sync([tri()])
    const oldPrimitive = r.added[0]

    const bigger = tri({
        vertices: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 1, 0, 0, 1, 1, 0]
    })
    asm.sync([bigger])

    assert.ok(r.removed.includes(oldPrimitive))
    assert.equal(r.added.length, 2)
    assert.equal(r.added[1].vertices.length, 6)
})

test("删除部件：移除对应图元", () => {
    const r = createMockRenderer()
    const asm = createBlueprintAssembly(r)
    asm.sync([tri(), tri({ uid: "u2" })])
    const u1 = r.added[0]

    asm.sync([tri({ uid: "u2" })])
    assert.ok(r.removed.includes(u1))
    assert.equal(asm.size, 1)
})

test("隐藏部件：移除 mesh，但 geometryKey 仍进入 suppressed", () => {
    const r = createMockRenderer()
    const asm = createBlueprintAssembly(r)
    asm.sync([tri()])
    const oldPrimitive = r.added[0]

    const suppressed = asm.sync([tri({ visible: false })])
    assert.ok(r.removed.includes(oldPrimitive))
    assert.equal(asm.size, 0)
    assert.ok(suppressed.has("fuselage"))
})

test("从未可见的隐藏件：不 add，但仍抑制整机同名 key", () => {
    const r = createMockRenderer()
    const asm = createBlueprintAssembly(r)
    const suppressed = asm.sync([tri({ visible: false })])
    assert.equal(r.added.length, 0)
    assert.ok(suppressed.has("fuselage"))
})

test("每帧 update：对可见件重算光照并推送 colors", () => {
    const r = createMockRenderer()
    const asm = createBlueprintAssembly(r)
    asm.sync([tri()])
    r.updated.length = 0

    asm.update({ eye: [0, 0, 10] })
    assert.equal(r.updated.length, 1)
    assert.equal(r.updated[0].patch.colors.length, 3)
})

test("尾焰：不做光照，改色时直接推送原色与透明度", () => {
    const r = createMockRenderer()
    const asm = createBlueprintAssembly(r)
    asm.sync([
        tri({
            uid: "flame1",
            geometryKey: "flame",
            templateId: "engine.flame",
            smooth: false,
            opacity: 0.5,
            colors: ["#fffbeb", "#fed7aa", "#f97316"]
        })
    ])
    // 首次 add 不触发 update（颜色由 addMesh 直接携带）。
    assert.equal(r.updated.length, 0)

    asm.update() // 尾焰每帧跳过光照
    assert.equal(r.updated.length, 0)

    asm.sync([
        tri({
            uid: "flame1",
            geometryKey: "flame",
            templateId: "engine.flame",
            smooth: false,
            opacity: 0.4,
            colors: ["#ff0000", "#ff0000", "#ff0000"]
        })
    ])
    assert.equal(r.updated.length, 1)
    const patch = r.updated[0].patch
    assert.equal(patch.opacity, 0.4)
    assert.deepEqual(patch.colors, ["#ff0000", "#ff0000", "#ff0000"])
})

test("dispose：移除全部图元并清空", () => {
    const r = createMockRenderer()
    const asm = createBlueprintAssembly(r)
    asm.sync([tri(), tri({ uid: "u2" })])
    asm.dispose()
    assert.equal(r.removed.length, 2)
    assert.equal(asm.size, 0)
})

/** 复合模板（起落架）：同一蓝图 uid 展开出的一个子几何。 */
function gearSub(overrides = {}) {
    return tri({
        uid: "gear1",
        templateId: "gear.nose",
        geometryKey: "noseGearMetal",
        name: "前起落架支柱",
        smooth: false,
        colors: ["#94a3b8", "#94a3b8", "#94a3b8"],
        ...overrides
    })
}

test("复合模板：同一 uid 的多个 geometryKey 各自建 mesh 并进入 suppressed", () => {
    const r = createMockRenderer()
    const asm = createBlueprintAssembly(r)
    const metal = gearSub()
    const wheel = gearSub({
        geometryKey: "noseWheel",
        name: "前轮",
        colors: ["#111827", "#111827", "#111827"]
    })

    const suppressed = asm.sync([metal, wheel])

    assert.equal(r.added.length, 2)
    assert.equal(asm.size, 2)
    assert.ok(suppressed.has("noseGearMetal"))
    assert.ok(suppressed.has("noseWheel"))
})

test("复合模板：重复同步幂等，不 remove/update，也不更新已离场景的图元（回归 uid 覆盖）", () => {
    const r = createMockRenderer()
    const asm = createBlueprintAssembly(r)
    const parts = [
        gearSub(),
        gearSub({ geometryKey: "noseWheel", colors: ["#111827", "#111827", "#111827"] })
    ]
    asm.sync(parts)
    const addedAfterFirst = r.added.length
    const updatedAfterFirst = r.updated.length
    const removedAfterFirst = r.removed.length

    // 修复前：同 uid 第二个子件会覆盖第一个，第二次 sync 误 remove 旧图元，
    // 随后每帧 update 一个已离场景的 primitive 并抛错。
    asm.sync(parts)
    assert.equal(r.added.length, addedAfterFirst)
    assert.equal(r.updated.length, updatedAfterFirst)
    assert.equal(r.removed.length, removedAfterFirst)

    // 每帧光照更新也必须全部命中仍在场景中的图元。
    assert.doesNotThrow(() => asm.update({ eye: [0, 0, 10] }))
})

test("复合模板：仅一个子件改色，只 update 该子件且不重建/移除", () => {
    const r = createMockRenderer()
    const asm = createBlueprintAssembly(r)
    asm.sync([
        gearSub(),
        gearSub({ geometryKey: "noseWheel", colors: ["#111827", "#111827", "#111827"] })
    ])
    r.added.length = 0
    r.updated.length = 0
    r.removed.length = 0

    const wheelChanged = gearSub({
        geometryKey: "noseWheel",
        colors: ["#222222", "#222222", "#222222"]
    })
    asm.sync([gearSub(), wheelChanged])

    assert.equal(r.added.length, 0)
    assert.equal(r.removed.length, 0)
    assert.equal(r.updated.length, 1)
})

test("复合模板：删除整个蓝图部件时，其全部子 mesh 都被移除", () => {
    const r = createMockRenderer()
    const asm = createBlueprintAssembly(r)
    asm.sync([
        gearSub(),
        gearSub({ geometryKey: "noseWheel", colors: ["#111827", "#111827", "#111827"] })
    ])
    const metal = r.added[0]
    const wheel = r.added[1]

    asm.sync([])

    assert.ok(r.removed.includes(metal))
    assert.ok(r.removed.includes(wheel))
    assert.equal(asm.size, 0)
})

test("复合模板：隐藏其中一个子件时移除该 mesh，但仍抑制其 geometryKey", () => {
    const r = createMockRenderer()
    const asm = createBlueprintAssembly(r)
    asm.sync([
        gearSub(),
        gearSub({ geometryKey: "noseWheel", colors: ["#111827", "#111827", "#111827"] })
    ])
    const wheel = r.added[1]

    const suppressed = asm.sync([
        gearSub(),
        gearSub({ geometryKey: "noseWheel", visible: false })
    ])

    assert.ok(r.removed.includes(wheel))
    assert.equal(asm.size, 1)
    assert.ok(suppressed.has("noseGearMetal"))
    assert.ok(suppressed.has("noseWheel"))
})

console.log(`\n蓝图 3D 装配渲染器：${passed} 项通过`)
