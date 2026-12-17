/**
 * M63o 飞机平滑法线 + 模型方向变换单测（Node 原生 assert）。
 *
 * PlaneGeometry 为非索引几何，computeSmoothNormals 按位置焊接共享顶点、
 * 面积加权累加面法线；FlightModel.transformDirection 负责把法线随姿态
 * 旋转（不含平移），且必须与 transform 的旋转部分一致。
 *
 * 运行：node tests/plane-normals.test.mjs
 */
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"
import assert from "node:assert/strict"

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, "..")

function loadEsm(rel, stripPatterns = []) {
    let src = readFileSync(join(root, rel), "utf8")
    for (const re of stripPatterns) src = src.replace(re, "")
    const url =
        "data:text/javascript;base64," +
        Buffer.from(src, "utf8").toString("base64")
    return import(url)
}

const planeSrc = await loadEsm("src/game/PlaneGeometry.js", [
    /^import[\s\S]*?from\s*"\.\/Livery(?:\.js)?"\s*;?/m,
    // M65：PlaneLighting 仅在 class 方法内使用，法线测试不实例化，剥离其相对导入
    /^import[\s\S]*?from\s*"\.\/PlaneLighting(?:\.js)?"\s*;?/m
])
const flightSrc = await loadEsm("src/game/FlightModel.js")
const { computeSmoothNormals } = planeSrc
const FlightModel = flightSrc.default

const approx = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps

let passed = 0
function test(name, fn) {
    fn()
    passed++
    console.log(`  ✓ ${name}`)
}

console.log("computeSmoothNormals 平滑法线")

test("共面两三角形的法线一致且为单位向量", () => {
    const verts = [
        [0, 0, 0], [1, 0, 0], [1, 1, 0],
        [0, 0, 0], [1, 1, 0], [0, 1, 0]
    ]
    const normals = computeSmoothNormals(verts)
    assert.equal(normals.length, verts.length)
    for (const n of normals) {
        assert.ok(approx(Math.hypot(n[0], n[1], n[2]), 1))
        assert.ok(approx(n[0], 0) && approx(n[1], 0))
        assert.ok(Math.abs(n[2]) === 1)
    }
})

test("共享边的折角顶点被两个面法线平均，非共享顶点保持单面法线", () => {
    // A：y=0 平面，法线 -Y；B：z=0 平面，法线 +Z；二者共享 x 轴边
    const verts = [
        [0, 0, 0], [1, 0, 0], [1, 0, 1],
        [0, 0, 0], [1, 0, 0], [1, 1, 0]
    ]
    const normals = computeSmoothNormals(verts)
    // 共享顶点 index 0/1（以及重复的 3/4）应为 (0,-1,1) 归一
    const expected = [0, -Math.SQRT1_2, Math.SQRT1_2]
    for (const idx of [0, 1, 3, 4]) {
        const n = normals[idx]
        assert.ok(approx(n[0], expected[0], 1e-6))
        assert.ok(approx(n[1], expected[1], 1e-6), `idx${idx} y=${n[1]}`)
        assert.ok(approx(n[2], expected[2], 1e-6), `idx${idx} z=${n[2]}`)
    }
    // A 独有顶点 index2 保持 -Y
    assert.ok(approx(normals[2][1], -1, 1e-6))
    assert.ok(approx(normals[2][2], 0, 1e-6))
    // B 独有顶点 index5 保持 +Z
    assert.ok(approx(normals[5][2], 1, 1e-6))
    assert.ok(approx(normals[5][1], 0, 1e-6))
})

test("退化零面积三角形回退为向上法线且不产生 NaN", () => {
    const verts = [
        [0, 0, 0], [1, 0, 0], [2, 0, 0],
        [0, 0, 0], [1, 0, 0], [1, 1, 0]
    ]
    const normals = computeSmoothNormals(verts)
    for (const n of normals) {
        assert.ok(Number.isFinite(n[0]) && Number.isFinite(n[1]) && Number.isFinite(n[2]))
        assert.ok(approx(Math.hypot(n[0], n[1], n[2]), 1))
    }
})

console.log("FlightModel.transformDirection 方向变换")

test("零姿态下方向不变", () => {
    const m = new FlightModel()
    const out = [0, 0, 0]
    m.transformDirection(0, 1, 0, out)
    assert.deepEqual(out, [0, 1, 0])
})

test("横滚 90° 时 +Y 旋转到 -X，且长度保持", () => {
    const m = new FlightModel()
    m.roll = Math.PI / 2
    m._updateTrig()
    const out = [0, 0, 0]
    m.transformDirection(0, 1, 0, out)
    assert.ok(approx(out[0], -1, 1e-9), `x=${out[0]}`)
    assert.ok(approx(out[1], 0, 1e-9))
    assert.ok(approx(out[2], 0, 1e-9))

    const v = [1, 2, 3]
    m.transformDirection(v[0], v[1], v[2], out)
    assert.ok(approx(Math.hypot(out[0], out[1], out[2]), Math.sqrt(14), 1e-9))
})

test("方向变换不含平移，且与 transform 的旋转部分一致", () => {
    const m = new FlightModel()
    m.yaw = 0.7
    m.pitch = 0.25
    m.roll = -0.4
    m._updateTrig()
    m.position = [100, 200, 300]

    const dir = [0, 0, 0]
    m.transformDirection(1.5, -2.2, 0.7, dir)

    const point = [0, 0, 0]
    m.transform(1.5, -2.2, 0.7, point)
    assert.ok(approx(point[0] - m.position[0], dir[0], 1e-9))
    assert.ok(approx(point[1] - m.position[1], dir[1], 1e-9))
    assert.ok(approx(point[2] - m.position[2], dir[2], 1e-9))
})

console.log(`\n通过 ${passed} 项`)
