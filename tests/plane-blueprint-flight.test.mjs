/**
 * M19 蓝图试飞：烘焙部件 → 可飞行 PlaneGeometry 工厂测试（决策 116）。
 *
 * 不依赖 WebGL：mock renderer 记录 addMesh/update/remove/addPoint，验证：
 * - 仅装配 visible、顶点合法且有 geometryKey 的件；
 * - 扁平顶点转嵌套、颜色 / 透明度 / smooth 正确；
 * - dispose 移除 mesh 与航行灯且可重复调用；
 * - 蓝图颜色不被 applyLivery 的官方渐变重建覆盖；
 * - update 对蓝图顶点施加整机 model 变换并输出光照色。
 *
 * 加载方式同 blueprint-assembly：合并 Livery/PlaneLighting/PlaneGeometry 并删除 ESM import。
 *
 * 运行：node tests/plane-blueprint-flight.test.mjs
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
    "src/game/PlaneGeometry.js"
])
const PlaneGeometry = mod.default

function createMockRenderer() {
    const added = []
    const updated = []
    const removed = []
    let last = null
    return {
        added,
        updated,
        removed,
        addMesh(options) {
            const primitive = { kind: "mesh", ...options }
            added.push(primitive)
            last = primitive
            return this
        },
        addPoint(options) {
            const primitive = { kind: "point", ...options }
            added.push(primitive)
            last = primitive
            return this
        },
        get lastPrimitive() {
            return last
        },
        update(primitive, patch) {
            updated.push({ primitive, patch })
            Object.assign(primitive, patch)
            return this
        },
        remove(primitive) {
            removed.push(primitive)
            return this
        }
    }
}

/** 一个三角形（3 顶点，扁平 9 数）。 */
function baked(overrides = {}) {
    return {
        uid: "u1",
        templateId: "fuselage.std",
        geometryKey: "fuselage",
        name: "机身",
        vertices: [0, 0, 0, 1, 0, 0, 0, 1, 0],
        colors: ["#ff0000", "#ff0000", "#ff0000"],
        opacity: 1,
        smooth: false,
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

test("fromBakedParts：过滤隐藏 / 非法顶点 / 缺 key，正确转换顶点与属性", () => {
    const plane = PlaneGeometry.fromBakedParts([
        baked(),
        baked({ uid: "u2", geometryKey: "canopy", visible: false }),
        baked({ uid: "u3", vertices: [0, 0, 0] }),
        baked({ uid: "u4", geometryKey: null, templateId: null }),
        baked({
            uid: "u5",
            geometryKey: "mainWings",
            smooth: true,
            opacity: 0.8,
            colors: ["#0000ff", "#0000ff", "#0000ff"]
        })
    ])

    assert.equal(plane.parts.length, 2)
    assert.equal(plane.parts[0].name, "fuselage")
    assert.deepEqual(plane.parts[0].base[1], [1, 0, 0])
    assert.equal(plane.parts[0].opacity, 1)
    assert.equal(plane.parts[0].smooth, false)
    assert.equal(plane.parts[0].colors[0], "#ff0000")

    assert.equal(plane.parts[1].name, "mainWings")
    assert.equal(plane.parts[1].opacity, 0.8)
    assert.equal(plane.parts[1].smooth, true)
    assert.equal(plane.parts[1].colors[2], "#0000ff")
})

test("fromBakedParts：空数组 / null 安全返回空飞机", () => {
    assert.equal(PlaneGeometry.fromBakedParts([]).parts.length, 0)
    assert.equal(PlaneGeometry.fromBakedParts(null).parts.length, 0)
})

test("dispose：移除 mesh 与航行灯、清空 primitive，重复调用不报错", () => {
    const r = createMockRenderer()
    const plane = PlaneGeometry.fromBakedParts([baked()])
    plane.addTo(r)

    const meshPrimitive = plane.parts[0].primitive
    assert.ok(meshPrimitive)
    assert.equal(plane.lights.length, 2)

    plane.dispose(r)
    assert.ok(r.removed.includes(meshPrimitive))
    assert.equal(plane.parts[0].primitive, null)
    assert.equal(plane.lights.length, 0)

    // 第二次 dispose：primitive 已为空，不应重复 remove。
    const removedAfterFirst = r.removed.length
    plane.dispose(r)
    assert.equal(r.removed.length, removedAfterFirst)
})

test("applyLivery：蓝图飞机无官方 recolor 表，不改写烘焙颜色", () => {
    const r = createMockRenderer()
    const plane = PlaneGeometry.fromBakedParts([
        baked({ colors: ["#123456", "#123456", "#123456"] })
    ])
    plane.addTo(r)
    r.updated.length = 0

    plane.applyLivery({
        radome: "#ffffff",
        back: "#000000",
        belly: "#111111",
        side: "#222222",
        wingRoot: "#333333",
        wingTip: "#444444"
    })

    assert.equal(plane.parts[0].colors[0], "#123456")
    assert.equal(r.updated.length, 0)
})

test("update：蓝图顶点经整机 model 变换并输出光照色", () => {
    const r = createMockRenderer()
    const plane = PlaneGeometry.fromBakedParts([baked()])
    plane.addTo(r)

    // 简单平移 +10 的 model（FlightModel.transform 的最小替身）。
    const model = {
        gearAnim: 1,
        transform(x, y, z, out) {
            out[0] = x + 10
            out[1] = y
            out[2] = z
        },
        transformDirection(x, y, z, out) {
            out[0] = x
            out[1] = y
            out[2] = z
        }
    }

    plane.update(model, r, {
        throttle: 0.5,
        time: 1,
        eye: [0, 0, 10],
        lightDir: [0.55, 0.36, -0.55],
        lightColor: [1, 0.84, 0.68],
        sky: [0.32, 0.42, 0.6],
        ground: [0.16, 0.13, 0.11]
    })

    const meshUpdate = r.updated.find(
        (u) => u.primitive === plane.parts[0].primitive
    )
    assert.ok(meshUpdate, "应推送机身顶点更新")
    assert.deepEqual(meshUpdate.patch.vertices[1], [11, 0, 0])
    assert.ok(Array.isArray(meshUpdate.patch.colors))
    assert.equal(meshUpdate.patch.colors.length, 3)
})

test("flame 锚点：蓝图尾焰平移后以自身包围盒为缩放中心，喷口端不漂移", () => {
    // 喷口环两点 z=-3、x=4.76/5.24，尖端 z=-1.9（整体平移到 (5,-1,-3)）。
    const flat = [
        4.76, -1, -3,
        5.24, -1, -3,
        5, -1, -1.9
    ]
    const plane = PlaneGeometry.fromBakedParts([
        baked({ geometryKey: "flame", vertices: flat })
    ])
    const r = createMockRenderer()
    plane.addTo(r)

    const identityModel = {
        gearAnim: 1,
        transform(x, y, z, out) {
            out[0] = x
            out[1] = y
            out[2] = z
        },
        transformDirection(x, y, z, out) {
            out[0] = x
            out[1] = y
            out[2] = z
        }
    }
    plane.update(identityModel, r, {
        throttle: 1,
        time: 0,
        eye: [0, 0, 10],
        lightDir: [0.55, 0.36, -0.55],
        lightColor: [1, 0.84, 0.68],
        sky: [0.32, 0.42, 0.6],
        ground: [0.16, 0.13, 0.11]
    })

    const flame = plane.parts[0]
    assert.equal(flame.name, "flame")
    assert.deepEqual(flame.flameAnchor, { cx: 5, cy: -1, z: -3 })
    // 喷口左顶点：径向以 x=5 为中心放大（0.24*1.25=0.3），z 锚定 -3。
    assert.ok(Math.abs(flame.out[0][0] - 4.7) < 1e-9)
    assert.ok(Math.abs(flame.out[0][1] + 1) < 1e-9)
    assert.ok(Math.abs(flame.out[0][2] + 3) < 1e-9)
    // 尖端沿 +z 拉伸：-3 + 1.1*1.5 = -1.35。
    assert.ok(Math.abs(flame.out[2][2] + 1.35) < 1e-9)
})

test("flame 锚点：官方整机仍使用默认 (0,0,2.5)，行为不回归", () => {
    const plane = new PlaneGeometry()
    const r = createMockRenderer()
    plane.addTo(r)
    const identityModel = {
        gearAnim: 1,
        transform(x, y, z, out) {
            out[0] = x
            out[1] = y
            out[2] = z
        },
        transformDirection(x, y, z, out) {
            out[0] = x
            out[1] = y
            out[2] = z
        }
    }
    plane.update(identityModel, r, {
        throttle: 1,
        time: 0,
        eye: [0, 0, 10],
        lightDir: [0.55, 0.36, -0.55],
        lightColor: [1, 0.84, 0.68],
        sky: [0.32, 0.42, 0.6],
        ground: [0.16, 0.13, 0.11]
    })

    const flame = plane.parts.find((p) => p.name === "flame")
    assert.ok(flame)
    assert.equal(flame.flameAnchor, undefined)
    // 喷口环 z=2.5 在长度缩放后保持不变。
    assert.ok(
        flame.out.some((v) => Math.abs(v[2] - 2.5) < 1e-6),
        "官方尾焰喷口应锚定在 z=2.5"
    )
})

console.log(`\n蓝图试飞飞行几何：${passed} 项通过`)
