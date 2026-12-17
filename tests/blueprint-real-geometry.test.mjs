/**
 * M19 蓝图真实几何烘焙一致性测试（决策 107）。
 *
 * 目的：证明“蓝图机身部件（identity 变换、未改色）→ bakeBlueprintGeometry”
 * 产出的顶点与颜色，和飞行中直接调用 buildFuselage(normalizeLivery(colors))
 * 完全一致（同输入同输出），且显式改色时才单色覆盖。
 *
 * 加载方式：PlaneGeometry / Livery / PartLibrary 等使用无扩展名相对导入，
 * Node 无法直接解析；同时 BlueprintGeometry 与 Livery、BlueprintTypes 存在同名
 * 顶层声明（HEX_RE/normalizeHex），不能合并到同一作用域。因此按依赖边界拆成
 * 三个自包含 data URL 模块：
 *   A. 涂装 + 光照 + 飞机几何 + 蓝图 builder 适配；
 *   B. 烘焙纯解析/编排层（零依赖，单独加载）；
 *   C. 蓝图类型 + 部件库。
 *
 * 运行：node tests/blueprint-real-geometry.test.mjs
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
    // 删除所有 ESM import（依赖已在合并作用域内）。
    src = src.replace(/^import[\s\S]*?from\s*"[^"]+"\s*;?\s*$/gm, "")
    const url =
        "data:text/javascript;base64," + Buffer.from(src, "utf8").toString("base64")
    return import(url)
}

const geometryMod = await loadMerged([
    "src/game/Livery.js",
    "src/game/PlaneLighting.js",
    "src/game/PlaneGeometry.js",
    "src/game/editor/BlueprintGeometryBuilders.js"
])
const bakeMod = await loadMerged([
    "src/game/editor/BlueprintGeometry.js"
])
const libraryMod = await loadMerged([
    "src/game/editor/BlueprintTypes.js",
    "src/game/editor/PartLibrary.js"
])

const {
    normalizeLivery,
    DEFAULT_LIVERY,
    buildFuselage,
    buildMainWings,
    computeMainWingLayout,
    buildHorizontalTail,
    computeHorizontalTailLayout,
    buildVerticalTail,
    computeVerticalTailLayout,
    buildCanopy,
    buildFlame,
    buildIntakes,
    computeIntakeLayout,
    buildStores,
    buildNoseGearMetal,
    buildMainGearMetal,
    buildNoseWheel,
    buildMainWheels,
    createBlueprintGeometryBuilders
} = geometryMod
const { bakeBlueprintGeometry } = bakeMod
const { getPartTemplate } = libraryMod

const IDENTITY = {
    position: [0, 0, 0],
    rotation: [0, 0, 0],
    scale: [1, 1, 1]
}

function fuselageBlueprint(overrides = {}, colors = {}) {
    return {
        id: "bp-real",
        name: "真实几何回归",
        colors,
        parts: [
            {
                uid: "f1",
                templateId: "fuselage.std",
                transform: IDENTITY,
                params: {},
                visible: true,
                ...overrides
            }
        ]
    }
}

/** 单部件模板烘焙快捷方式：overrides 合并到部件，colors 为蓝图整机色。 */
function bakeTemplate(templateId, opts = {}) {
    const { colors = {}, livery = DEFAULT_LIVERY.colors, overrides = {} } = opts
    const bp = {
        id: "bp-tpl",
        name: "模板几何回归",
        colors,
        parts: [
            {
                uid: "p1",
                templateId,
                transform: IDENTITY,
                params: {},
                visible: true,
                ...overrides
            }
        ]
    }
    return bakeBlueprintGeometry(bp, livery, {
        getTemplate: getPartTemplate,
        geometryBuilders: createBlueprintGeometryBuilders(),
        colorMode: "auto"
    })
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

const approx = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps

test("未改色机身：烘焙顶点与 buildFuselage 一致、保留逐顶点颜色", () => {
    const colors = DEFAULT_LIVERY.colors
    const r = bakeBlueprintGeometry(
        fuselageBlueprint(),
        colors,
        {
            getTemplate: getPartTemplate,
            geometryBuilders: createBlueprintGeometryBuilders(),
            colorMode: "auto"
        }
    )

    assert.equal(r.ok, true)
    assert.equal(r.complete, true)
    assert.equal(r.parts.length, 1)

    const direct = buildFuselage(normalizeLivery(colors))
    // PlaneGeometry 真实输出为嵌套三元组，烘焙层统一扁平，比较前展平。
    const directFlat = direct.vertices.flat()
    const baked = r.parts[0]

    assert.equal(baked.vertices.length, directFlat.length)
    for (let i = 0; i < directFlat.length; i++) {
        assert.ok(
            approx(baked.vertices[i], directFlat[i]),
            `顶点 ${i} 不一致：${baked.vertices[i]} vs ${directFlat[i]}`
        )
    }
    assert.deepEqual(baked.colors, direct.colors)
    assert.equal(baked.smooth, true)
    assert.equal(baked.geometryKey, "fuselage")
})

test("部件级显式改色：全部顶点单色覆盖，颜色数与顶点数匹配", () => {
    const colors = DEFAULT_LIVERY.colors
    const r = bakeBlueprintGeometry(
        fuselageBlueprint({ colorOverride: "#ff0000" }),
        colors,
        {
            getTemplate: getPartTemplate,
            geometryBuilders: createBlueprintGeometryBuilders(),
            colorMode: "auto"
        }
    )

    const baked = r.parts[0]
    const vertexCount = baked.vertices.length / 3
    assert.equal(baked.colors.length, vertexCount)
    assert.ok(baked.colors.every((c) => c === "#ff0000"))
})

test("蓝图整机显式 side 色：auto 模式单色覆盖（而非保留默认渐变）", () => {
    const r = bakeBlueprintGeometry(
        fuselageBlueprint({}, { side: "#123456" }),
        DEFAULT_LIVERY.colors,
        {
            getTemplate: getPartTemplate,
            geometryBuilders: createBlueprintGeometryBuilders(),
            colorMode: "auto"
        }
    )

    assert.ok(r.parts[0].colors.every((c) => c === "#123456"))
})

test("主翼：顶点/渐变颜色与 buildMainWings 一致，smooth 且 key=mainWings", () => {
    const livery = DEFAULT_LIVERY.colors
    const r = bakeTemplate("wing.main", { livery })

    assert.equal(r.ok, true)
    assert.equal(r.complete, true)
    const baked = r.parts[0]

    const direct = buildMainWings(normalizeLivery(livery))
    const directFlat = direct.vertices.flat()
    assert.equal(baked.vertices.length, directFlat.length)
    for (let i = 0; i < directFlat.length; i++) {
        assert.ok(
            approx(baked.vertices[i], directFlat[i]),
            `主翼顶点 ${i} 不一致：${baked.vertices[i]} vs ${directFlat[i]}`
        )
    }
    assert.deepEqual(baked.colors, direct.colors)
    assert.equal(baked.smooth, true)
    assert.equal(baked.geometryKey, "mainWings")
    // auto 模式保留翼根→翼尖渐变，而非单色覆盖
    assert.ok(new Set(baked.colors).size > 1)
})

test("水平尾翼：顶点/颜色与 buildHorizontalTail 一致，key=horizontalTail", () => {
    const livery = DEFAULT_LIVERY.colors
    const r = bakeTemplate("tail.horizontal", { livery })

    assert.equal(r.ok, true)
    assert.equal(r.complete, true)
    const baked = r.parts[0]

    const direct = buildHorizontalTail(normalizeLivery(livery))
    assert.equal(baked.vertices.length, direct.vertices.flat().length)
    assert.deepEqual(baked.colors, direct.colors)
    assert.equal(baked.smooth, true)
    assert.equal(baked.geometryKey, "horizontalTail")
})

test("平尾布局：span 外移翼尖、thickness 缩放根厚，z/y 固定，非法回退", () => {
    const d1 = computeHorizontalTailLayout(1, 1)
    assert.ok(approx(d1.tipX, 1.5))
    assert.ok(approx(d1.rootThick, 0.05))
    assert.ok(approx(d1.yRoot, 0.05))
    assert.ok(approx(d1.zTipLead, 1.85))
    assert.ok(approx(d1.zTipTrail, 2.4))

    const wide = computeHorizontalTailLayout(1.5, 2)
    assert.ok(approx(wide.tipX, 0.25 + 1.25 * 1.5))
    assert.ok(approx(wide.rootThick, 0.1))
    // 本轮不做后掠：前缘 / 后缘 z 不随 span 改变。
    assert.ok(approx(wide.zTipLead, 1.85))
    assert.ok(approx(wide.zTipTrail, 2.4))

    const bad = computeHorizontalTailLayout(NaN, "x")
    assert.ok(approx(bad.tipX, 1.5))
    assert.ok(approx(bad.rootThick, 0.05))
})

test("平尾烘焙：span/thickness/side 透传，单侧顶点与直接放样一致", () => {
    const params = { span: 1.4, thickness: 1.5, side: "left" }
    const r = bakeTemplate("tail.horizontal", { overrides: { params } })
    assert.equal(r.ok, true)
    const baked = r.parts[0]

    const direct = buildHorizontalTail(
        normalizeLivery(DEFAULT_LIVERY.colors),
        params
    )
    const directFlat = direct.vertices.flat()
    assert.equal(baked.vertices.length, directFlat.length)
    for (let i = 0; i < directFlat.length; i++) {
        assert.ok(
            approx(baked.vertices[i], directFlat[i]),
            `平尾顶点 ${i} 不一致：${baked.vertices[i]} vs ${directFlat[i]}`
        )
    }
    assert.equal(baked.params.span, 1.4)
    assert.equal(baked.params.thickness, 1.5)
    assert.equal(baked.params.side, "left")

    // 单侧只有一组 buildWing（36 顶点），成对为其两倍。
    const leftOnly = buildHorizontalTail(
        normalizeLivery(DEFAULT_LIVERY.colors),
        { side: "left" }
    ).vertices.flat()
    const both = buildHorizontalTail(
        normalizeLivery(DEFAULT_LIVERY.colors),
        { side: "both" }
    ).vertices.flat()
    assert.equal(leftOnly.length * 2, both.length)
})

test("垂直尾翼：顶点/颜色与 buildVerticalTail 一致，key=verticalTail", () => {
    const livery = DEFAULT_LIVERY.colors
    const r = bakeTemplate("tail.vertical", { livery })

    assert.equal(r.ok, true)
    assert.equal(r.complete, true)
    const baked = r.parts[0]

    const direct = buildVerticalTail(normalizeLivery(livery))
    assert.equal(baked.vertices.length, direct.vertices.flat().length)
    assert.deepEqual(baked.colors, direct.colors)
    assert.equal(baked.smooth, true)
    assert.equal(baked.geometryKey, "verticalTail")
})

test("垂尾布局：height 以根部为锚升降、thickness 缩放，z 固定，非法回退", () => {
    const d1 = computeVerticalTailLayout(1, 1)
    assert.ok(approx(d1.y0, 0.25))
    assert.ok(approx(d1.y1, 1.25))
    assert.ok(approx(d1.th, 0.05))
    assert.ok(approx(d1.zTop0, 1.75))
    assert.ok(approx(d1.zTop1, 2.25))

    const tall = computeVerticalTailLayout(1.5, 2)
    assert.ok(approx(tall.y1, 0.25 + 1.0 * 1.5))
    assert.ok(approx(tall.th, 0.1))
    // 本轮不做后掠：顶部前缘 z 不随高度改变。
    assert.ok(approx(tall.zTop0, 1.75))

    // 弦长：前缘固定，根 / 尖后缘按各自弦长伸缩。
    const chord = computeVerticalTailLayout(1, 1, 1.3)
    assert.ok(approx(chord.z0, 1.35))
    assert.ok(approx(chord.zTop0, 1.75))
    assert.ok(approx(chord.z1, 1.35 + 1.05 * 1.3))
    assert.ok(approx(chord.zTop1, 1.75 + 0.5 * 1.3))

    const bad = computeVerticalTailLayout(NaN, "x", NaN)
    assert.ok(approx(bad.y1, 1.25))
    assert.ok(approx(bad.th, 0.05))
    assert.ok(approx(bad.z1, 2.4))
})

test("垂尾烘焙：height/thickness/chord 透传并与直接放样逐点一致", () => {
    const params = { height: 1.3, thickness: 1.6, chord: 1.2 }
    const r = bakeTemplate("tail.vertical", { overrides: { params } })
    assert.equal(r.ok, true)
    const baked = r.parts[0]

    const direct = buildVerticalTail(
        normalizeLivery(DEFAULT_LIVERY.colors),
        params
    )
    const directFlat = direct.vertices.flat()
    assert.equal(baked.vertices.length, directFlat.length)
    for (let i = 0; i < directFlat.length; i++) {
        assert.ok(
            approx(baked.vertices[i], directFlat[i]),
            `垂尾顶点 ${i} 不一致：${baked.vertices[i]} vs ${directFlat[i]}`
        )
    }
    assert.equal(baked.params.height, 1.3)
    assert.equal(baked.params.thickness, 1.6)
    assert.equal(baked.params.chord, 1.2)
})

test("未注册的座舱框架 cockpitFrame：记 missingKeys、不产出伪几何（模板 opacity=0 不影响烘焙）", () => {
    const r = bakeTemplate("cockpit.frame", { livery: DEFAULT_LIVERY.colors })

    assert.equal(r.complete, false)
    assert.ok(r.missingKeys.includes("cockpitFrame"))
    assert.equal(r.parts.length, 0)
    assert.ok(r.warnings.some((w) => w.includes("cockpitFrame")))
})

test("未改色座舱盖：顶点/颜色与 buildCanopy 一致，smooth 且透明度 0.72", () => {
    const colors = DEFAULT_LIVERY.colors
    const r = bakeTemplate("cockpit.canopy", { livery: colors })

    assert.equal(r.ok, true)
    assert.equal(r.complete, true)
    const baked = r.parts[0]

    const direct = buildCanopy(normalizeLivery(colors))
    const directFlat = direct.vertices.flat()
    assert.equal(baked.vertices.length, directFlat.length)
    for (let i = 0; i < directFlat.length; i++) {
        assert.ok(
            approx(baked.vertices[i], directFlat[i]),
            `座舱顶点 ${i} 不一致：${baked.vertices[i]} vs ${directFlat[i]}`
        )
    }
    assert.deepEqual(baked.colors, direct.colors)
    assert.equal(baked.smooth, true)
    assert.equal(baked.opacity, 0.72)
    assert.equal(baked.geometryKey, "canopy")
})

test("座舱盖部件级显式改色：单色覆盖且模板透明度保留", () => {
    const r = bakeTemplate("cockpit.canopy", {
        overrides: { colorOverride: "#00ff00" }
    })
    const baked = r.parts[0]
    const vertexCount = baked.vertices.length / 3
    assert.equal(baked.colors.length, vertexCount)
    assert.ok(baked.colors.every((c) => c === "#00ff00"))
    assert.equal(baked.opacity, 0.72)
})

test("尾焰：顶点/固定暖色与 buildFlame 一致，硬边 smooth=false、透明度 0.5", () => {
    const r = bakeTemplate("engine.flame", { livery: DEFAULT_LIVERY.colors })

    assert.equal(r.ok, true)
    const baked = r.parts[0]

    const direct = buildFlame()
    const directFlat = direct.vertices.flat()
    assert.equal(baked.vertices.length, directFlat.length)
    for (let i = 0; i < directFlat.length; i++) {
        assert.ok(
            approx(baked.vertices[i], directFlat[i]),
            `尾焰顶点 ${i} 不一致：${baked.vertices[i]} vs ${directFlat[i]}`
        )
    }
    assert.deepEqual(baked.colors, direct.colors)
    assert.equal(baked.smooth, false)
    assert.equal(baked.opacity, 0.5)
    assert.equal(baked.geometryKey, "flame")
})

test("尾焰不随涂装变化：更换 livery 后仍输出固定暖色", () => {
    const changed = {
        ...DEFAULT_LIVERY.colors,
        side: "#112233",
        canopy: "#abcdef",
        wingTip: "#000000"
    }
    const r = bakeTemplate("engine.flame", { livery: changed })
    assert.deepEqual(r.parts[0].colors, buildFlame().colors)
})

test("尾焰参数：length/radius 倍率改变锥体长度与粗细，非法值回退官方尺寸", () => {
    // buildFlame 的 vertices 是嵌套点数组，先 flat 再按分量读取。
    const maxZ = (vertices) => {
        const v = vertices.flat()
        let m = -Infinity
        for (let i = 2; i < v.length; i += 3) m = Math.max(m, v[i])
        return m
    }
    const maxAbsX = (vertices) => {
        const v = vertices.flat()
        let m = 0
        for (let i = 0; i < v.length; i += 3) m = Math.max(m, Math.abs(v[i]))
        return m
    }

    const base = buildFlame()
    // 官方默认：喷口 z=2.5，长度 1.1，尖端 z=3.6；环半径 0.24。
    assert.ok(approx(maxZ(base.vertices), 3.6))
    assert.ok(approx(maxAbsX(base.vertices), 0.24))

    const long = buildFlame({ length: 2 })
    assert.ok(approx(maxZ(long.vertices), 4.7))
    assert.ok(maxZ(long.vertices) > maxZ(base.vertices))

    const thick = buildFlame({ radius: 2 })
    assert.ok(approx(maxAbsX(thick.vertices), 0.48))

    // 非有限 / 非数字回退倍率 1，不产生 NaN 顶点。
    const bad = buildFlame({ length: NaN, radius: "x" })
    assert.ok(approx(maxZ(bad.vertices), 3.6))
    assert.ok(approx(maxAbsX(bad.vertices), 0.24))
})

test("尾焰参数烘焙：部件 params.length/radius 透传到 builder 并改变顶点", () => {
    const r = bakeTemplate("engine.flame", {
        overrides: { params: { length: 2, radius: 1 } }
    })
    assert.equal(r.ok, true)
    const baked = r.parts[0]

    let maxZ = -Infinity
    for (let i = 2; i < baked.vertices.length; i += 3) {
        maxZ = Math.max(maxZ, baked.vertices[i])
    }
    assert.ok(approx(maxZ, 4.7), `期望尖端 z=4.7，实际 ${maxZ}`)
    assert.deepEqual(baked.params, { length: 2, radius: 1 })
})

test("主翼翼展参数：span 倍率外移翼尖与小翼，非法值回退官方尺寸", () => {
    const p = normalizeLivery(DEFAULT_LIVERY.colors)
    const maxAbsX = (vertices) => {
        const v = vertices.flat()
        let m = 0
        for (let i = 0; i < v.length; i += 3) {
            m = Math.max(m, Math.abs(v[i]))
        }
        return m
    }

    // 默认翼尖小翼外角：tipX=3.7，小翼半宽 0.035 → 3.735。
    const base = buildMainWings(p)
    assert.ok(approx(maxAbsX(base.vertices), 3.735))

    // span=1.5：tipX=0.35+3.35*1.5=5.375，小翼外角 5.41。
    const wide = buildMainWings(p, { span: 1.5 })
    assert.ok(approx(maxAbsX(wide.vertices), 5.41))
    assert.ok(maxAbsX(wide.vertices) > maxAbsX(base.vertices))

    // span=0.6：tipX=2.36，小翼外角 2.395。
    const narrow = buildMainWings(p, { span: 0.6 })
    assert.ok(approx(maxAbsX(narrow.vertices), 2.395))

    // 非有限 span 回退 1，不产生 NaN。
    const bad = buildMainWings(p, { span: NaN })
    assert.ok(approx(maxAbsX(bad.vertices), 3.735))
})

test("主翼翼展烘焙：params.span 透传到 builder 并改变顶点", () => {
    const r = bakeTemplate("wing.main", {
        overrides: { params: { span: 1.5 } }
    })
    assert.equal(r.ok, true)
    const baked = r.parts[0]

    let maxX = 0
    for (let i = 0; i < baked.vertices.length; i += 3) {
        maxX = Math.max(maxX, Math.abs(baked.vertices[i]))
    }
    assert.ok(approx(maxX, 5.41), `期望 maxX=5.41，实际 ${maxX}`)
    assert.deepEqual(baked.params, { span: 1.5 })
})

test("主翼后掠增量：默认 0 复现官方前缘，正增量后掠、负增量前掠，非法回退", () => {
    const base = computeMainWingLayout(1, 0)
    // 官方：翼尖前缘 z=0.35、后缘 1.35、小翼 z=0.82。
    assert.ok(approx(base.zTipLead, 0.35), `zTipLead=${base.zTipLead}`)
    assert.ok(approx(base.zTipTrail, 1.35))
    assert.ok(approx(base.wingletZ, 0.82))

    const more = computeMainWingLayout(1, 10)
    assert.ok(more.zTipLead > base.zTipLead, "正增量应让翼尖前缘更靠后")
    assert.ok(more.zTipTrail > base.zTipTrail)
    // 翼尖弦长恒定 1.0，小翼随前缘平移。
    assert.ok(approx(more.zTipTrail - more.zTipLead, 1.0))
    assert.ok(approx(more.wingletZ - more.zTipLead, 0.47))

    const forward = computeMainWingLayout(1, -20)
    assert.ok(forward.zTipLead < base.zTipLead, "负增量应前掠")

    // 非有限增量回退 0，不产生 NaN。
    const bad = computeMainWingLayout(1, NaN)
    assert.ok(approx(bad.zTipLead, 0.35))

    // span 与 sweep 正交：span=1.5、增量 0 时保持官方后掠角，z 随展向比例外移。
    const wide = computeMainWingLayout(1.5, 0)
    const expectedLead =
        -0.9 + (5.375 - 0.35) * Math.tan(Math.atan2(1.25, 3.35))
    assert.ok(approx(wide.tipX, 5.375))
    assert.ok(approx(wide.zTipLead, expectedLead))
})

test("主翼后掠烘焙：params.sweep 透传并与直接放样逐点一致", () => {
    const r = bakeTemplate("wing.main", {
        overrides: { params: { span: 1, sweep: 12 } }
    })
    assert.equal(r.ok, true)
    const baked = r.parts[0]

    const direct = buildMainWings(
        normalizeLivery(DEFAULT_LIVERY.colors),
        { span: 1, sweep: 12 }
    )
    const directFlat = direct.vertices.flat()
    assert.equal(baked.vertices.length, directFlat.length)
    for (let i = 0; i < directFlat.length; i++) {
        assert.ok(
            approx(baked.vertices[i], directFlat[i]),
            `后掠顶点 ${i} 不一致：${baked.vertices[i]} vs ${directFlat[i]}`
        )
    }
    assert.deepEqual(baked.params, { span: 1, sweep: 12 })
})

test("主翼厚度倍率：根厚度随倍率缩放，非法值回退，翼根上下表面随之张开", () => {
    assert.ok(approx(computeMainWingLayout(1, 0, 1).rootThick, 0.09))
    assert.ok(approx(computeMainWingLayout(1, 0, 2).rootThick, 0.18))
    assert.ok(approx(computeMainWingLayout(1, 0, 0.5).rootThick, 0.045))
    assert.ok(approx(computeMainWingLayout(1, 0, NaN).rootThick, 0.09))

    // 端到端：厚度加倍后翼根上表面抬高、下表面降低（翼根 y=-0.02）。
    const p = normalizeLivery(DEFAULT_LIVERY.colors)
    const rootYRange = (vertices) => {
        let hi = -Infinity
        let lo = Infinity
        const v = vertices.flat()
        for (let i = 0; i < v.length; i += 3) {
            if (Math.abs(Math.abs(v[i]) - 0.35) < 1e-6) {
                hi = Math.max(hi, v[i + 1])
                lo = Math.min(lo, v[i + 1])
            }
        }
        return { hi, lo }
    }
    const d1 = rootYRange(buildMainWings(p, { thickness: 1 }).vertices)
    const d2 = rootYRange(buildMainWings(p, { thickness: 2 }).vertices)
    assert.ok(d2.hi > d1.hi, `厚度加倍应抬高翼根上表面：${d2.hi} vs ${d1.hi}`)
    assert.ok(d2.lo < d1.lo, `厚度加倍应降低翼根下表面：${d2.lo} vs ${d1.lo}`)
})

test("主翼厚度烘焙：params.thickness 透传并与直接放样逐点一致", () => {
    const r = bakeTemplate("wing.main", {
        overrides: { params: { span: 1, sweep: 0, thickness: 1.5 } }
    })
    assert.equal(r.ok, true)
    const baked = r.parts[0]

    const direct = buildMainWings(
        normalizeLivery(DEFAULT_LIVERY.colors),
        { span: 1, sweep: 0, thickness: 1.5 }
    )
    const directFlat = direct.vertices.flat()
    assert.equal(baked.vertices.length, directFlat.length)
    for (let i = 0; i < directFlat.length; i++) {
        assert.ok(
            approx(baked.vertices[i], directFlat[i]),
            `厚度顶点 ${i} 不一致：${baked.vertices[i]} vs ${directFlat[i]}`
        )
    }
    assert.deepEqual(baked.params, { span: 1, sweep: 0, thickness: 1.5 })
})

test("主翼左右选择：both 与无参逐点一致，left/right 只保留对应侧，非法值回退成对", () => {
    const p = normalizeLivery(DEFAULT_LIVERY.colors)
    const xRange = (vertices) => {
        const v = vertices.flat()
        let min = Infinity
        let max = -Infinity
        for (let i = 0; i < v.length; i += 3) {
            min = Math.min(min, v[i])
            max = Math.max(max, v[i])
        }
        return { min, max }
    }

    const base = buildMainWings(p).vertices.flat()
    const both = buildMainWings(p, { side: "both" }).vertices.flat()
    assert.equal(both.length, base.length)
    for (let i = 0; i < base.length; i++) {
        assert.ok(approx(both[i], base[i]), `both 顶点 ${i} 不一致`)
    }

    const left = xRange(buildMainWings(p, { side: "left" }).vertices)
    assert.ok(left.max < 0, `左翼顶点应全在 x<0，实际 max=${left.max}`)
    const right = xRange(buildMainWings(p, { side: "right" }).vertices)
    assert.ok(right.min > 0, `右翼顶点应全在 x>0，实际 min=${right.min}`)

    // 非法 side 回退成对，顶点数与默认一致。
    const bad = buildMainWings(p, { side: "top" }).vertices.flat()
    assert.equal(bad.length, base.length)
})

test("主翼左右烘焙：params.side 透传，单侧顶点与直接放样一致", () => {
    const r = bakeTemplate("wing.main", {
        overrides: {
            params: { span: 1, sweep: 0, thickness: 1, side: "left" }
        }
    })
    assert.equal(r.ok, true)
    const baked = r.parts[0]

    const direct = buildMainWings(
        normalizeLivery(DEFAULT_LIVERY.colors),
        { span: 1, sweep: 0, thickness: 1, side: "left" }
    )
    const directFlat = direct.vertices.flat()
    assert.equal(baked.vertices.length, directFlat.length)
    for (let i = 0; i < directFlat.length; i++) {
        assert.ok(
            approx(baked.vertices[i], directFlat[i]),
            `单侧顶点 ${i} 不一致：${baked.vertices[i]} vs ${directFlat[i]}`
        )
    }
    assert.deepEqual(baked.params, {
        span: 1,
        sweep: 0,
        thickness: 1,
        side: "left"
    })
})

test("翼尖小翼高度：倍率缩放中心偏移与盒高，非法值回退", () => {
    const base = computeMainWingLayout(1, 0, 1, 1)
    // span=1 时 yTip=-0.1，小翼中心 = -0.1+0.34=0.24，盒高 0.52。
    assert.ok(approx(base.wingletY, 0.24))
    assert.ok(approx(base.wingletHeight, 0.52))

    const tall = computeMainWingLayout(1, 0, 1, 2)
    assert.ok(approx(tall.wingletY, -0.1 + 0.68))
    assert.ok(approx(tall.wingletHeight, 1.04))

    const bad = computeMainWingLayout(1, 0, 1, NaN)
    assert.ok(approx(bad.wingletHeight, 0.52))
    assert.ok(approx(bad.wingletY, 0.24))
})

test("翼尖小翼烘焙：params.winglet 透传并与直接放样逐点一致", () => {
    const r = bakeTemplate("wing.main", {
        overrides: {
            params: {
                span: 1,
                sweep: 0,
                thickness: 1,
                side: "both",
                winglet: 1.5
            }
        }
    })
    assert.equal(r.ok, true)
    const baked = r.parts[0]

    const direct = buildMainWings(
        normalizeLivery(DEFAULT_LIVERY.colors),
        { span: 1, sweep: 0, thickness: 1, side: "both", winglet: 1.5 }
    )
    const directFlat = direct.vertices.flat()
    assert.equal(baked.vertices.length, directFlat.length)
    for (let i = 0; i < directFlat.length; i++) {
        assert.ok(
            approx(baked.vertices[i], directFlat[i]),
            `小翼顶点 ${i} 不一致：${baked.vertices[i]} vs ${directFlat[i]}`
        )
    }
    assert.equal(baked.params.winglet, 1.5)
})

test("进气道：顶点/固定深色与 buildIntakes 一致，硬边、不透明", () => {
    const r = bakeTemplate("engine.intake", { livery: DEFAULT_LIVERY.colors })

    assert.equal(r.ok, true)
    assert.equal(r.complete, true)
    const baked = r.parts[0]

    const direct = buildIntakes()
    const directFlat = direct.vertices.flat()
    assert.equal(baked.vertices.length, directFlat.length)
    for (let i = 0; i < directFlat.length; i++) {
        assert.ok(
            approx(baked.vertices[i], directFlat[i]),
            `进气道顶点 ${i} 不一致：${baked.vertices[i]} vs ${directFlat[i]}`
        )
    }
    assert.deepEqual(baked.colors, direct.colors)
    assert.equal(baked.smooth, false)
    assert.equal(baked.opacity, 1)
    assert.equal(baked.geometryKey, "intakes")
})

test("进气道布局：length 缩放 z、size 缩放 x/y，中心固定，非法回退", () => {
    const d1 = computeIntakeLayout(1, 1)
    assert.ok(approx(d1.sz, 0.9))
    assert.ok(approx(d1.sx, 0.2))
    assert.ok(approx(d1.sy, 0.28))
    assert.ok(approx(d1.cx, 0.46))
    assert.ok(approx(d1.cz, -0.35))

    const d2 = computeIntakeLayout(1.4, 1.2)
    assert.ok(approx(d2.sz, 1.26))
    assert.ok(approx(d2.sx, 0.24))
    assert.ok(approx(d2.sy, 0.336))
    // 中心不随尺寸移动。
    assert.ok(approx(d2.cx, 0.46))
    assert.ok(approx(d2.cy, -0.08))

    const bad = computeIntakeLayout(NaN, "x")
    assert.ok(approx(bad.sz, 0.9))
    assert.ok(approx(bad.sx, 0.2))
})

test("进气道烘焙：length/size 透传并与直接放样逐点一致", () => {
    const params = { length: 1.3, size: 1.1 }
    const r = bakeTemplate("engine.intake", { overrides: { params } })
    assert.equal(r.ok, true)
    const baked = r.parts[0]

    const direct = buildIntakes(params)
    const directFlat = direct.vertices.flat()
    assert.equal(baked.vertices.length, directFlat.length)
    for (let i = 0; i < directFlat.length; i++) {
        assert.ok(
            approx(baked.vertices[i], directFlat[i]),
            `进气道顶点 ${i} 不一致：${baked.vertices[i]} vs ${directFlat[i]}`
        )
    }
    assert.equal(baked.params.length, 1.3)
    assert.equal(baked.params.size, 1.1)
})

test("进气道 side：单侧顶点为成对一半、x 符号正确，烘焙透传", () => {
    const both = buildIntakes({}).vertices.flat()
    const left = buildIntakes({ side: "left" }).vertices.flat()
    const right = buildIntakes({ side: "right" }).vertices.flat()
    assert.equal(left.length * 2, both.length)
    assert.equal(right.length * 2, both.length)
    for (let i = 0; i < left.length; i += 3) {
        assert.ok(left[i] < 0, "左翼进气道 x 应为负")
    }
    for (let i = 0; i < right.length; i += 3) {
        assert.ok(right[i] > 0, "右翼进气道 x 应为正")
    }

    const params = { length: 1, size: 1, side: "right" }
    const r = bakeTemplate("engine.intake", { overrides: { params } })
    assert.equal(r.ok, true)
    const baked = r.parts[0]
    const direct = buildIntakes(params)
    const df = direct.vertices.flat()
    assert.equal(baked.vertices.length, df.length)
    for (let i = 0; i < df.length; i++) {
        assert.ok(approx(baked.vertices[i], df[i]), `进气道顶点 ${i} 不一致`)
    }
    assert.equal(baked.params.side, "right")

    // 非法 side 回退成对。
    const bad = buildIntakes({ side: "top" }).vertices.flat()
    assert.equal(bad.length, both.length)
})

test("挂架/导弹：顶点/固定灰蓝与 buildStores 一致，硬边、不透明", () => {
    const r = bakeTemplate("store.hardpoint", { livery: DEFAULT_LIVERY.colors })

    assert.equal(r.ok, true)
    assert.equal(r.complete, true)
    const baked = r.parts[0]

    const direct = buildStores()
    const directFlat = direct.vertices.flat()
    assert.equal(baked.vertices.length, directFlat.length)
    for (let i = 0; i < directFlat.length; i++) {
        assert.ok(
            approx(baked.vertices[i], directFlat[i]),
            `挂架顶点 ${i} 不一致：${baked.vertices[i]} vs ${directFlat[i]}`
        )
    }
    assert.deepEqual(baked.colors, direct.colors)
    assert.equal(baked.smooth, false)
    assert.equal(baked.opacity, 1)
    assert.equal(baked.geometryKey, "stores")
})

test("挂架 side：单侧顶点为成对一半、x 符号正确，hardpoints 锚点同步过滤", () => {
    const both = buildStores({}).vertices.flat()
    const left = buildStores({ side: "left" }).vertices.flat()
    const right = buildStores({ side: "right" }).vertices.flat()
    assert.equal(left.length * 2, both.length)
    assert.equal(right.length * 2, both.length)
    for (let i = 0; i < left.length; i += 3) {
        assert.ok(left[i] < 0, "左翼挂架 x 应为负")
    }
    for (let i = 0; i < right.length; i += 3) {
        assert.ok(right[i] > 0, "右翼挂架 x 应为正")
    }

    const r = bakeTemplate("store.hardpoint", {
        overrides: { params: { side: "left" } }
    })
    assert.equal(r.ok, true)
    const baked = r.parts[0]
    const direct = buildStores({ side: "left" })
    const df = direct.vertices.flat()
    assert.equal(baked.vertices.length, df.length)
    for (let i = 0; i < df.length; i++) {
        assert.ok(
            approx(baked.vertices[i], df[i]),
            `挂架顶点 ${i} 不一致：${baked.vertices[i]} vs ${df[i]}`
        )
    }
    assert.equal(baked.params.side, "left")
    // 挂点锚同步只剩左翼（x<0）。
    assert.equal(baked.anchors.hardpoints.length, 1)
    assert.ok(baked.anchors.hardpoints[0][0] < 0)

    const bothBake = bakeTemplate("store.hardpoint", {
        overrides: { params: { side: "both" } }
    })
    assert.equal(bothBake.parts[0].anchors.hardpoints.length, 2)

    // 非法 side 回退成对，锚点仍为两个。
    const bad = bakeTemplate("store.hardpoint", {
        overrides: { params: { side: "top" } }
    })
    assert.equal(bad.parts[0].vertices.length, both.length)
    assert.equal(bad.parts[0].anchors.hardpoints.length, 2)
})

test("前起落架复合件：展开为前支柱 + 前轮两个子几何，顶点/颜色一致、硬边", () => {
    const r = bakeTemplate("gear.nose", { livery: DEFAULT_LIVERY.colors })

    assert.equal(r.ok, true)
    assert.equal(r.complete, true)
    assert.equal(r.parts.length, 2)
    assert.deepEqual(
        r.parts.map((p) => p.geometryKey),
        ["noseGearMetal", "noseWheel"]
    )

    const metal = buildNoseGearMetal()
    const wheel = buildNoseWheel()
    const m = r.parts[0]
    const w = r.parts[1]

    assert.equal(m.vertices.length, metal.vertices.flat().length)
    assert.deepEqual(m.colors, metal.colors)
    assert.equal(m.smooth, false)
    assert.equal(m.opacity, 1)

    assert.equal(w.vertices.length, wheel.vertices.flat().length)
    assert.deepEqual(w.colors, wheel.colors)
    assert.equal(w.smooth, false)
})

test("主起落架复合件：展开为左右主支柱 + 四个主轮，顶点量多于前起落架", () => {
    const r = bakeTemplate("gear.main", { livery: DEFAULT_LIVERY.colors })

    assert.equal(r.ok, true)
    assert.equal(r.complete, true)
    assert.equal(r.parts.length, 2)
    assert.deepEqual(
        r.parts.map((p) => p.geometryKey),
        ["mainGearMetal", "mainWheels"]
    )

    const metal = buildMainGearMetal()
    const wheels = buildMainWheels()
    assert.equal(r.parts[0].vertices.length, metal.vertices.flat().length)
    assert.deepEqual(r.parts[0].colors, metal.colors)
    assert.equal(r.parts[1].vertices.length, wheels.vertices.flat().length)
    assert.deepEqual(r.parts[1].colors, wheels.colors)

    const nose = bakeTemplate("gear.nose", { livery: DEFAULT_LIVERY.colors })
    const noseVerts = nose.parts.reduce((s, p) => s + p.vertices.length, 0)
    const mainVerts = r.parts.reduce((s, p) => s + p.vertices.length, 0)
    assert.ok(mainVerts > noseVerts, "主起落架顶点应多于前起落架")
})

test("机身+座舱+尾焰多部件一次烘焙：全部成功、按序输出、complete", () => {
    const bp = {
        id: "bp-multi",
        name: "多部件",
        colors: {},
        parts: [
            { uid: "f", templateId: "fuselage.std", transform: IDENTITY, params: {}, visible: true },
            { uid: "c", templateId: "cockpit.canopy", transform: IDENTITY, params: {}, visible: true },
            { uid: "e", templateId: "engine.flame", transform: IDENTITY, params: {}, visible: true }
        ]
    }
    const r = bakeBlueprintGeometry(bp, DEFAULT_LIVERY.colors, {
        getTemplate: getPartTemplate,
        geometryBuilders: createBlueprintGeometryBuilders(),
        colorMode: "auto"
    })

    assert.equal(r.ok, true)
    assert.equal(r.complete, true)
    assert.equal(r.parts.length, 3)
    assert.deepEqual(
        r.parts.map((p) => p.geometryKey),
        ["fuselage", "canopy", "flame"]
    )
})

console.log(`\n蓝图真实几何一致性：${passed} 项通过`)
