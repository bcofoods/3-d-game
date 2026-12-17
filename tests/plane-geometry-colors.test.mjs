/**
 * M65 飞机几何颜色缓冲一致性回归测试。
 *
 * 背景：buildMainWings 追加翼尖小翼时，boxVerts 返回的是“顶点对象数组”，
 * 旧代码误用 bv.length/3 作为颜色数量，导致 mainWings 的 colors 比 vertices
 * 少 2/3；createPart 判定长度不匹配后把整个机翼回退成白色，涂装重建时还会
 * 越界取色。这里锁定“每个部件颜色/线性底色/着色缓冲都与顶点数等长”，并
 * 保证翼根蓝等涂装色真实存在（而非整体白模）。
 *
 * 运行：node tests/plane-geometry-colors.test.mjs
 */
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"
import assert from "node:assert/strict"

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, "..")
const read = (p) => readFileSync(join(root, p), "utf8")

// 合并 Livery / PlaneLighting / PlaneGeometry 到同一模块，绕开无扩展名相对导入。
let merged =
    read("src/game/Livery.js") +
    "\n" +
    read("src/game/PlaneLighting.js") +
    "\n" +
    read("src/game/PlaneGeometry.js")
merged = merged.replace(
    /^import[\s\S]*?from\s*"\.\/Livery(?:\.js)?"\s*;?/m,
    ""
)
merged = merged.replace(
    /^import[\s\S]*?from\s*"\.\/PlaneLighting(?:\.js)?"\s*;?/m,
    ""
)
const url =
    "data:text/javascript;base64," + Buffer.from(merged, "utf8").toString("base64")
const { default: PlaneGeometry, normalizeLivery } = await import(url)

const DEFAULT_COLORS = {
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

let passed = 0
function test(name, fn) {
    fn()
    passed++
    console.log(`  ✓ ${name}`)
}

const plane = new PlaneGeometry(normalizeLivery(DEFAULT_COLORS))

test("每个部件 colors/albedoLinear 与 vertices 等长（翼尖小翼不再少色）", () => {
    for (const part of plane.parts) {
        assert.equal(
            part.colors.length,
            part.base.length,
            `${part.name}: colors ${part.colors.length} != vertices ${part.base.length}`
        )
        assert.equal(
            part.albedoLinear.length,
            part.base.length,
            `${part.name}: albedoLinear 长度不匹配`
        )
    }
})

test("主翼 mainWings 保留翼根蓝与翼尖橙，平尾/垂尾独立成件", () => {
    const mainWings = plane.parts.find((p) => p.name === "mainWings")
    assert.ok(mainWings, "缺少 mainWings 部件")
    for (const name of ["horizontalTail", "verticalTail"]) {
        assert.ok(plane.parts.find((p) => p.name === name), `缺少 ${name} 部件`)
    }
    let blue = 0
    let orange = 0
    for (const [r, g, b] of mainWings.albedoLinear) {
        // 线性空间：翼根蓝 #3b5bdb 的蓝通道显著高于红/绿
        if (b > r * 1.4 && b > g * 1.15) blue++
        // 翼尖橙 #f97316：红高、蓝低
        if (r > b * 2.2 && r > g * 1.15) orange++
    }
    assert.ok(blue > 10, `翼根蓝顶点过少：${blue}`)
    assert.ok(orange > 10, `翼尖橙顶点过少：${orange}`)
})

test("applyLivery 重建后颜色长度仍与顶点一致", () => {
    // applyLivery 在没有 renderer 时直接返回；注入最小 mock 让其走重建分支。
    plane.renderer = { update() {} }
    const another = normalizeLivery({
        ...DEFAULT_COLORS,
        wingRoot: "#1d4ed8",
        wingTip: "#ef4444",
        canopy: "#111827"
    })
    plane.applyLivery(another)
    for (const part of plane.parts) {
        assert.equal(
            part.colors.length,
            part.base.length,
            `${part.name}: applyLivery 后颜色长度不匹配`
        )
        assert.equal(part.albedoLinear.length, part.base.length)
    }
})

test("update 后 shaded 缓冲等长、为有限 0-255 整数且无 NaN", () => {
    const model = {
        gearAnim: 1,
        transform: (x, y, z, o) => {
            o[0] = x
            o[1] = y
            o[2] = z
            return o
        },
        transformDirection: (x, y, z, o) => {
            o[0] = x
            o[1] = y
            o[2] = z
            return o
        }
    }
    const renderer = {
        lastPrimitive: null,
        addMesh() {
            this.lastPrimitive = {}
        },
        addPoint() {},
        update() {}
    }
    plane.addTo(renderer)
    plane.update(model, renderer, {
        throttle: 0,
        time: 0,
        eye: [0, 2, 7],
        lightDir: [0.55, 0.36, -0.55],
        lightColor: [1, 0.84, 0.68],
        sky: [0.32, 0.42, 0.6],
        ground: [0.16, 0.13, 0.11]
    })
    for (const part of plane.parts) {
        if (part.name === "flame") continue
        assert.equal(part.shaded.length, part.base.length, `${part.name} shaded 长度`)
        for (const rgb of part.shaded) {
            assert.equal(rgb.length, 3)
            for (const v of rgb) {
                assert.ok(Number.isFinite(v), `${part.name} 出现非有限颜色`)
                assert.ok(v >= 0 && v <= 255, `${part.name} 颜色越界：${v}`)
            }
        }
    }
})

console.log(`\nplane-geometry-colors: ${passed} 项通过`)
