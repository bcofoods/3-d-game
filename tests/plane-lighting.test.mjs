/**
 * M65 飞机 CPU 顶点光照单测（Node 原生 assert）。
 * 运行：node tests/plane-lighting.test.mjs
 */
import assert from "node:assert/strict"
import {
    hexToRgb01,
    srgbToLinear,
    linearToSrgb,
    shadeVertex,
    shadePart,
    computeFaceNormals,
    getMaterial,
    PLANE_MATERIALS
} from "../src/game/PlaneLighting.js"

let passed = 0
function test(name, fn) {
    try {
        fn()
        passed++
        console.log("  ✓", name)
    } catch (err) {
        console.error("  ✗", name)
        console.error(err)
        process.exitCode = 1
    }
}

const BASE_CTX = {
    eye: [0, 0, 10],
    lightDir: [0, 1, 0],
    lightColor: [1, 1, 1],
    sky: [0.4, 0.5, 0.7],
    ground: [0.2, 0.15, 0.12],
    exposure: 1
}

function shade(overrides = {}) {
    return shadeVertex({
        albedoLinear: [0.8, 0.8, 0.8],
        normal: [0, 1, 0],
        position: [0, 0, 0],
        ...BASE_CTX,
        ...overrides
    })
}

test("hexToRgb01 支持 #rgb/#rrggbb/rgb 与数组，非法值回退中灰", () => {
    assert.deepEqual(hexToRgb01("#ffffff"), [1, 1, 1])
    assert.deepEqual(hexToRgb01("#000000"), [0, 0, 0])
    assert.deepEqual(hexToRgb01("#f00"), [1, 0, 0])
    const red = hexToRgb01("rgb(255,0,0)")
    assert.ok(Math.abs(red[0] - 1) < 1e-6 && red[1] === 0 && red[2] === 0)
    assert.deepEqual(hexToRgb01([255, 128, 0]), [1, 128 / 255, 0])
    assert.deepEqual(hexToRgb01("not-a-color"), [0.5, 0.5, 0.5])
})

test("sRGB 与线性转换互为逆运算", () => {
    for (const c of [0, 0.1, 0.5, 1]) {
        assert.ok(Math.abs(linearToSrgb(srgbToLinear(c)) - c) < 1e-6)
    }
    assert.ok(srgbToLinear(0.5) < 0.5) // 中间调线性值更暗
})

test("主光正对法线比垂直入射更亮", () => {
    const lit = shade({ normal: [1, 0, 0], lightDir: [1, 0, 0] })
    const grazing = shade({ normal: [1, 0, 0], lightDir: [0, 0, 1] })
    const sum = (c) => c[0] + c[1] + c[2]
    assert.ok(sum(lit) > sum(grazing))
})

test("半球环境：朝上偏天空蓝、朝下偏地面暖红", () => {
    const skyOnly = {
        sky: [0, 0, 1],
        ground: [1, 0, 0],
        lightColor: [0, 0, 0],
        exposure: 1
    }
    const up = shade({ normal: [0, 1, 0], ...skyOnly })
    const down = shade({ normal: [0, -1, 0], ...skyOnly })
    assert.ok(up[2] > up[0]) // 蓝通道 > 红通道
    assert.ok(down[0] > down[2])
})

test("低粗糙度金属在高光方向明显更亮（Blinn-Phong 集中）", () => {
    // 视线与光都沿 +Y，H=N，高光最强
    const eyeUp = [0, 10, 0]
    const lightUp = [0, 1, 0]
    const glossy = shade({
        eye: eyeUp,
        lightDir: lightUp,
        normal: [0, 1, 0],
        albedoLinear: [0.2, 0.2, 0.2],
        mat: { metalness: 0.6, roughness: 0.06, spec: 1.2, fresnel: 0, ambient: 0, sun: 0 }
    })
    const rough = shade({
        eye: eyeUp,
        lightDir: lightUp,
        normal: [0, 1, 0],
        albedoLinear: [0.2, 0.2, 0.2],
        mat: { metalness: 0.6, roughness: 0.9, spec: 1.2, fresnel: 0, ambient: 0, sun: 0 }
    })
    const sum = (c) => c[0] + c[1] + c[2]
    // ACES/gamma 会压缩亮部差异，这里验证低粗糙高光显著强于高粗糙
    assert.ok(sum(glossy) > sum(rough) * 1.2)
})

test("Fresnel 边缘反射：掠射角比正面更强", () => {
    const env = {
        sky: [1, 1, 1],
        ground: [0, 0, 0],
        lightColor: [0, 0, 0],
        exposure: 1
    }
    const edge = shade({
        normal: [1, 0, 0], // 与视线(+Z)垂直 -> 掠射
        ...env,
        mat: { metalness: 1, roughness: 0.3, spec: 0, fresnel: 1, ambient: 0, sun: 0 }
    })
    const face = shade({
        normal: [0, 0, 1], // 正对视线
        ...env,
        mat: { metalness: 1, roughness: 0.3, spec: 0, fresnel: 1, ambient: 0, sun: 0 }
    })
    const sum = (c) => c[0] + c[1] + c[2]
    assert.ok(sum(edge) > sum(face) * 2)
})

test("自发光不受主光方向影响", () => {
    const a = shade({
        normal: [0, 1, 0],
        lightDir: [1, 0, 0],
        mat: { emissive: 1, metalness: 0, roughness: 0.5, spec: 0, fresnel: 0, ambient: 0, sun: 0 }
    })
    const b = shade({
        normal: [0, 1, 0],
        lightDir: [-1, 0, 0],
        mat: { emissive: 1, metalness: 0, roughness: 0.5, spec: 0, fresnel: 0, ambient: 0, sun: 0 }
    })
    assert.deepEqual(a, b)
    assert.ok(a[0] > 0)
})

test("输出为 0-255 整数且不产生 NaN", () => {
    const c = shade({ normal: [0.3, 0.8, -0.5] })
    for (const v of c) {
        assert.ok(Number.isInteger(v) && v >= 0 && v <= 255)
    }
})

test("computeFaceNormals 按绕序计算面法线，退化三角形不产生 NaN", () => {
    const verts = [
        [0, 0, 0], [1, 0, 0], [0, 0, 1],
        [0, 0, 0], [1, 0, 0], [1, 0, 0] // 共线退化
    ]
    const n = computeFaceNormals(verts)
    assert.ok(Math.abs(n[0][1] + 1) < 1e-6) // 叉积朝 -Y
    assert.ok(Number.isFinite(n[3][0]) && Number.isFinite(n[3][1]))
})

test("shadePart 写入预分配缓冲、长度匹配且不修改线性底色", () => {
    const part = {
        name: "fuselage",
        albedoLinear: [[0.8, 0.8, 0.8], [0.2, 0.2, 0.2]],
        out: [[0, 0, 0], [1, 0, 0]],
        shaded: null
    }
    const normals = [[0, 1, 0], [0, 1, 0]]
    const before = part.albedoLinear.map((c) => c.slice())
    const out = shadePart(part, normals, BASE_CTX)
    assert.equal(out.length, 2)
    assert.equal(part.shaded.length, 2)
    assert.deepEqual(part.albedoLinear, before)
    assert.ok(out[0].every((v) => Number.isInteger(v) && v >= 0 && v <= 255))
})

test("材质表覆盖主要部件，未知部件回退默认", () => {
    for (const name of ["fuselage", "mainWings", "horizontalTail", "verticalTail", "canopy", "noseGearMetal", "mainGearMetal", "noseWheel", "mainWheels", "flame"]) {
        assert.ok(PLANE_MATERIALS[name], `缺少材质 ${name}`)
    }
    const m = getMaterial("unknown-part")
    assert.equal(typeof m.metalness, "number")
    assert.equal(getMaterial("fuselage").metalness, PLANE_MATERIALS.fuselage.metalness)
})

console.log(`\nplane-lighting: ${passed} 项全部通过`)
