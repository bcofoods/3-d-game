/**
 * M19 BlueprintGeometry 烘焙前解析层单测（Node 原生 assert）。
 *
 * 运行：node tests/blueprint-geometry.test.mjs
 * BlueprintGeometry.js 不依赖任何相对模块，直接以 data URL 加载 ESM。
 */
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"
import assert from "node:assert/strict"

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, "..")
const src = readFileSync(
    join(root, "src/game/editor/BlueprintGeometry.js"),
    "utf8"
)
const dataUrl = `data:text/javascript;base64,${Buffer.from(src).toString(
    "base64"
)}`
const mod = await import(dataUrl)
const {
    resolveBlueprintLivery,
    resolvePartBakeColor,
    resolvePartTransform,
    buildBakeDescriptors,
    countByGeometryKey,
    transformVertices,
    describeFlightReadiness,
    bakeVertexColors,
    bakeBlueprintGeometry,
    DEFAULT_MAX_BAKE_VERTICES
} = mod

const TEMPLATES = {
    "fuselage.std": {
        name: "标准机身",
        category: "fuselage",
        colorSlot: "side",
        requiredGroup: "fuselage",
        source: { builder: "buildFuselage", geometryKey: "fuselage" },
        anchors: { nose: [0, 0, -3.6] }
    },
    "wing.main": {
        name: "主翼",
        category: "wing",
        colorSlot: "wingRoot",
        requiredGroup: "wing",
        source: { builder: "buildWing", geometryKey: "surfaces" }
    },
    "gear.nose": {
        name: "前起落架",
        category: "gear",
        requiredGroup: "gear",
        source: { geometryKeys: ["gearMetal", "gearWheel"] }
    },
    "canopy": {
        name: "座舱盖",
        category: "cockpit",
        colorSlot: "canopy",
        render: { opacity: 0.72 },
        source: { geometryKey: "canopy" }
    }
}
const getTemplate = (id) => TEMPLATES[id]

const BASE_LIVERY = {
    side: "#94a3b8",
    back: "#64748b",
    belly: "#cbd5e1",
    stripe: "#f97316",
    wingRoot: "#3b5bdb",
    wingTip: "#f97316",
    canopy: "#0b1220",
    radome: "#e2e8f0"
}

function bp(parts, colors = {}) {
    return { id: "bp1", name: "t", colors, parts }
}
function part(over = {}) {
    return {
        uid: "p1",
        templateId: "fuselage.std",
        transform: {
            position: [0, 0, 0],
            rotation: [0, 0, 0],
            scale: [1, 1, 1]
        },
        visible: true,
        params: {},
        ...over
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

// 1. 空蓝图
test("空蓝图：descriptors 为空、计数为 0、livery 原样保留", () => {
    const r = buildBakeDescriptors(bp([]), {
        getTemplate,
        liveryColors: BASE_LIVERY
    })
    assert.deepEqual(r.descriptors, [])
    assert.equal(r.total, 0)
    assert.equal(r.visibleCount, 0)
    assert.equal(r.hiddenCount, 0)
    assert.equal(r.skippedCount, 0)
    assert.equal(r.livery.side, "#94a3b8")
    assert.equal(r.livery.radome, "#e2e8f0")
})

// 2. 蓝图整机色覆盖 + 派生角色保留
test("蓝图 6 槽覆盖当前涂装，未设置槽与派生角色继承", () => {
    const merged = resolveBlueprintLivery(
        { side: "#123456", wingRoot: " #abcdef " },
        BASE_LIVERY
    )
    assert.equal(merged.side, "#123456")
    assert.equal(merged.wingRoot, "#abcdef")
    assert.equal(merged.wingTip, "#f97316")
    assert.equal(merged.radome, "#e2e8f0")
    // 非法色不覆盖
    const bad = resolveBlueprintLivery({ side: "red" }, BASE_LIVERY)
    assert.equal(bad.side, "#94a3b8")
})

// 3. 颜色优先级
test("颜色：部件覆盖 > 整机槽 > 当前涂装 > 类别兜底", () => {
    const livery = resolveBlueprintLivery({}, BASE_LIVERY)
    assert.equal(
        resolvePartBakeColor(part({ colorOverride: "#00ff00" }), TEMPLATES["fuselage.std"], livery),
        "#00ff00"
    )
    // 蓝图整机色优先于基础涂装
    const livery2 = resolveBlueprintLivery({ side: "#112233" }, BASE_LIVERY)
    assert.equal(
        resolvePartBakeColor(part(), TEMPLATES["fuselage.std"], livery2),
        "#112233"
    )
    // 无 override、蓝图未设时回退基础涂装
    assert.equal(
        resolvePartBakeColor(part(), TEMPLATES["fuselage.std"], livery),
        "#94a3b8"
    )
    // 无 colorSlot 的模板走类别兜底
    assert.equal(
        resolvePartBakeColor(part({ templateId: "gear.nose" }), TEMPLATES["gear.nose"], livery),
        "#cbd5e1"
    )
    // 非法 override 被忽略，回退槽位色
    assert.equal(
        resolvePartBakeColor(part({ colorOverride: "nope" }), TEMPLATES["fuselage.std"], livery),
        "#94a3b8"
    )
})

// 4. transform 解析
test("transform：度转弧度、缺省/NaN 兜底、scale 默认 1", () => {
    const t = resolvePartTransform({
        position: [1, 2, 3],
        rotation: [90, 180, 0],
        scale: [2, 1, 1]
    })
    assert.deepEqual(t.position, [1, 2, 3])
    assert.deepEqual(t.rotationDeg, [90, 180, 0])
    assert.ok(Math.abs(t.rotationRad[0] - Math.PI / 2) < 1e-9)
    assert.ok(Math.abs(t.rotationRad[1] - Math.PI) < 1e-9)
    assert.deepEqual(t.scale, [2, 1, 1])

    const empty = resolvePartTransform(undefined)
    assert.deepEqual(empty.position, [0, 0, 0])
    assert.deepEqual(empty.rotationRad, [0, 0, 0])
    assert.deepEqual(empty.scale, [1, 1, 1])

    const nan = resolvePartTransform({
        position: [NaN, "x", null],
        rotation: [Infinity],
        scale: [0]
    })
    assert.deepEqual(nan.position, [0, 0, 0])
    assert.deepEqual(nan.rotationDeg, [0, 0, 0])
    // scale 不做业务钳制（validate 负责），仅 NaN 兜底为 1；合法的 0 保留
    assert.deepEqual(nan.scale, [0, 1, 1])
})

// 5. 隐藏部件
test("隐藏部件默认跳过并计数；includeHidden 时保留且 visible=false", () => {
    const blueprint = bp([
        part({ uid: "a" }),
        part({ uid: "b", visible: false })
    ])
    const skipped = buildBakeDescriptors(blueprint, { getTemplate })
    assert.equal(skipped.descriptors.length, 1)
    assert.equal(skipped.visibleCount, 1)
    assert.equal(skipped.hiddenCount, 1)
    assert.equal(skipped.descriptors[0].uid, "a")

    const included = buildBakeDescriptors(blueprint, {
        getTemplate,
        includeHidden: true
    })
    assert.equal(included.descriptors.length, 2)
    assert.equal(included.visibleCount, 1)
    assert.equal(included.hiddenCount, 1)
    const b = included.descriptors.find((d) => d.uid === "b")
    assert.equal(b.visible, false)
})

// 6. 异常部件
test("未知模板 / 缺 uid / 非对象：跳过并给 warning，不抛错", () => {
    const blueprint = bp([
        part({ uid: "ok" }),
        { uid: "bad-tpl", templateId: "unknown.x" },
        { templateId: "fuselage.std" },
        null
    ])
    const r = buildBakeDescriptors(blueprint, { getTemplate })
    assert.equal(r.descriptors.length, 1)
    assert.equal(r.skippedCount, 3)
    assert.ok(r.warnings.length >= 3)
    assert.ok(r.warnings.some((w) => w.includes("未知模板")))
})

// 7. 模板元数据透传
test("geometryKey(s)/builder/opacity/anchors/requiredGroup/params 正确透传", () => {
    const blueprint = bp([
        part({
            uid: "g",
            templateId: "gear.nose",
            params: { x: 1 }
        }),
        part({ uid: "c", templateId: "canopy" })
    ])
    const r = buildBakeDescriptors(blueprint, { getTemplate })
    const gear = r.descriptors.find((d) => d.uid === "g")
    assert.equal(gear.geometryKey, null)
    assert.deepEqual(gear.geometryKeys, ["gearMetal", "gearWheel"])
    assert.equal(gear.builder, null)
    assert.equal(gear.requiredGroup, "gear")
    assert.deepEqual(gear.params, { x: 1 })
    assert.equal(gear.opacity, 1)

    const canopy = r.descriptors.find((d) => d.uid === "c")
    assert.equal(canopy.geometryKey, "canopy")
    assert.equal(canopy.opacity, 0.72)
    assert.deepEqual(canopy.anchors, null) // canopy 无 anchors
})

test("anchors 深拷贝，修改描述符不污染模板", () => {
    const blueprint = bp([part({ templateId: "fuselage.std" })])
    const r1 = buildBakeDescriptors(blueprint, { getTemplate })
    r1.descriptors[0].anchors.nose[0] = 999
    const r2 = buildBakeDescriptors(blueprint, { getTemplate })
    assert.equal(r2.descriptors[0].anchors.nose[0], 0)
})

// 8. 上限
test("maxParts 截断并告警", () => {
    const many = Array.from({ length: 5 }, (_, i) =>
        part({ uid: `p${i}` })
    )
    const r = buildBakeDescriptors(bp(many), {
        getTemplate,
        maxParts: 2
    })
    assert.equal(r.descriptors.length, 2)
    assert.ok(r.warnings.some((w) => w.includes("上限")))
})

// 9. 不可变
test("解析不修改输入蓝图与涂装", () => {
    const blueprint = bp([part()], { side: "#123456" })
    const livery = { ...BASE_LIVERY }
    const bpBefore = JSON.stringify(blueprint)
    const lvBefore = JSON.stringify(livery)
    buildBakeDescriptors(blueprint, { getTemplate, liveryColors: livery })
    assert.equal(JSON.stringify(blueprint), bpBefore)
    assert.equal(JSON.stringify(livery), lvBefore)
})

// 10. 几何键聚合
test("countByGeometryKey：单键与多键分别计数", () => {
    const r = buildBakeDescriptors(
        bp([
            part({ uid: "a", templateId: "fuselage.std" }),
            part({ uid: "b", templateId: "wing.main" }),
            part({ uid: "c", templateId: "gear.nose" })
        ]),
        { getTemplate }
    )
    const counts = countByGeometryKey(r.descriptors)
    assert.equal(counts.fuselage, 1)
    assert.equal(counts.surfaces, 1)
    assert.equal(counts.gearMetal, 1)
    assert.equal(counts.gearWheel, 1)
    assert.deepEqual(countByGeometryKey([]), {})
})

// ---------- transformVertices：与 FlightModel 一致的 S→Rz→Rx→Ry→T ----------
const approx = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps

test('transformVertices 恒等变换保持顶点', () => {
    const out = transformVertices([1, 2, 3, -4, 0, 9], {
        position: [0, 0, 0], rotationRad: [0, 0, 0], scale: [1, 1, 1]
    })
    assert.deepStrictEqual(out, [1, 2, 3, -4, 0, 9])
})

test('transformVertices 仅平移', () => {
    const out = transformVertices([1, 2, 3], {
        position: [10, -2, 0.5], rotationRad: [0, 0, 0], scale: [1, 1, 1]
    })
    assert.ok(approx(out[0], 11) && approx(out[1], 0) && approx(out[2], 3.5))
})

test('transformVertices 均匀缩放', () => {
    const out = transformVertices([1, -2, 3], {
        position: [0, 0, 0], rotationRad: [0, 0, 0], scale: [2, 2, 2]
    })
    assert.deepStrictEqual(out, [2, -4, 6])
})

test('Rz(roll) 90°：+X → +Y', () => {
    const out = transformVertices([1, 0, 0], {
        position: [0, 0, 0], rotationRad: [0, 0, Math.PI / 2], scale: [1, 1, 1]
    })
    assert.ok(approx(out[0], 0) && approx(out[1], 1) && approx(out[2], 0))
})

test('Rx(pitch) 90°：+Y → +Z', () => {
    const out = transformVertices([0, 1, 0], {
        position: [0, 0, 0], rotationRad: [Math.PI / 2, 0, 0], scale: [1, 1, 1]
    })
    assert.ok(approx(out[0], 0) && approx(out[1], 0) && approx(out[2], 1))
})

test('Ry(yaw) 90°：+Z → +X（项目约定，与 M66 方向一致）', () => {
    const out = transformVertices([0, 0, 1], {
        position: [0, 0, 0], rotationRad: [0, Math.PI / 2, 0], scale: [1, 1, 1]
    })
    assert.ok(approx(out[0], 1) && approx(out[1], 0) && approx(out[2], 0))
})

test('非均匀缩放先于旋转：scaleX=2 后 Rz90，(1,0,0)→(0,2,0)', () => {
    const out = transformVertices([1, 0, 0], {
        position: [0, 0, 0], rotationRad: [0, 0, Math.PI / 2], scale: [2, 1, 1]
    })
    assert.ok(approx(out[0], 0) && approx(out[1], 2) && approx(out[2], 0))
})

test('transformVertices 不修改输入数组', () => {
    const input = [1, 2, 3]
    const snapshot = input.slice()
    transformVertices(input, {
        position: [1, 1, 1], rotationRad: [0.3, 0.5, 0.7], scale: [1.2, 1, 0.8]
    })
    assert.deepStrictEqual(input, snapshot)
})

test('transformVertices 非法长度 / 非有限数返回 null', () => {
    assert.strictEqual(transformVertices([1, 2], {}), null)
    assert.strictEqual(transformVertices([1, NaN, 3], {}), null)
    assert.strictEqual(transformVertices('nope', {}), null)
})

test('transformVertices 接受嵌套三元组并统一输出扁平数组', () => {
    // PlaneGeometry.buildFuselage 等真实放样输出 [[x,y,z], ...]，顶点数为 3 的倍数。
    const nested = [[1, 2, 3], [-4, 0, 9], [0, 1, 0]]
    const out = transformVertices(nested, {
        position: [0, 0, 0], rotationRad: [0, 0, 0], scale: [1, 1, 1]
    })
    assert.deepStrictEqual(out, [1, 2, 3, -4, 0, 9, 0, 1, 0])
    assert.ok(Array.isArray(out) && typeof out[0] === 'number')
    // 不修改输入（仍为嵌套）。
    assert.strictEqual(nested[0][0], 1)
})

test('transformVertices 嵌套与扁平在同一变换下结果等价', () => {
    const t = {
        position: [2, -1, 0.5],
        rotationRad: [0.3, 0.5, 0.7],
        scale: [1.2, 1, 0.8]
    }
    const flat = [1, 2, 3, -4, 0, 9, 0, 1, 0]
    const nested = [[1, 2, 3], [-4, 0, 9], [0, 1, 0]]
    const a = transformVertices(flat, t)
    const b = transformVertices(nested, t)
    assert.strictEqual(b.length, a.length)
    for (let i = 0; i < a.length; i++) {
        assert.ok(Math.abs(a[i] - b[i]) < 1e-12, `坐标 ${i} 不一致`)
    }
})

test('transformVertices 嵌套非法元素 / 空数组边界', () => {
    assert.strictEqual(transformVertices([[1, 2, 3]], {}), null) // 顶点数非 3 倍数
    assert.strictEqual(
        transformVertices([[1, 2, 3], [4, 5, 6], [1, 2, NaN]], {}),
        null
    )
    assert.strictEqual(
        transformVertices([[1, 2, 3], [4, 5, 6], 'x'], {}),
        null
    )
    assert.deepStrictEqual(transformVertices([], {}), [])
})

test('端到端：resolvePartTransform 的角度/缩放可直接用于顶点变换', () => {
    const t = resolvePartTransform({
        position: [0, 0, 0], rotation: [0, 0, 90], scale: [1, 1, 1]
    })
    const out = transformVertices([1, 0, 0], t)
    assert.ok(approx(out[0], 0) && approx(out[1], 1))
})

// ---------- describeFlightReadiness：试飞按钮阻断原因 ----------
test('缺必需组：阻断并在 title 列出中文名', () => {
    const r = describeFlightReadiness({
        missingLabels: ["主翼", "发动机 / 喷口"],
        geometryReady: false
    })
    assert.strictEqual(r.canFly, false)
    assert.strictEqual(r.reason, "missing-required")
    assert.deepStrictEqual(r.missingLabels, ["主翼", "发动机 / 喷口"])
    assert.ok(r.title.includes("主翼"))
    assert.ok(r.title.includes("发动机 / 喷口"))
})

test('必需组齐但烘焙未接通：仍禁用并说明待接入', () => {
    const r = describeFlightReadiness({
        missingLabels: [],
        geometryReady: false
    })
    assert.strictEqual(r.canFly, false)
    assert.strictEqual(r.reason, "geometry-not-ready")
    assert.ok(r.title.includes("尚未接入"))
})

test('齐套且烘焙就绪：可试飞', () => {
    const r = describeFlightReadiness({
        missingLabels: [],
        geometryReady: true
    })
    assert.strictEqual(r.canFly, true)
    assert.strictEqual(r.reason, "ready")
    assert.strictEqual(r.title, "开始试飞")
})

test('缺件优先于烘焙就绪：即使 geometryReady=true 也阻断', () => {
    const r = describeFlightReadiness({
        missingLabels: ["起落架"],
        geometryReady: true
    })
    assert.strictEqual(r.canFly, false)
    assert.strictEqual(r.reason, "missing-required")
})

test('非法输入兜底：非数组、空串、非字符串被过滤', () => {
    const r = describeFlightReadiness({
        missingLabels: ["  座舱  ", "", null, 42, "起落架"],
        geometryReady: false
    })
    assert.deepStrictEqual(r.missingLabels, ["座舱", "起落架"])
    assert.strictEqual(r.reason, "missing-required")

    const empty = describeFlightReadiness({ geometryReady: false })
    assert.strictEqual(empty.reason, "geometry-not-ready")
})

// ---------- bakeVertexColors / bakeBlueprintGeometry：烘焙编排骨架 ----------
const TRI_VERTS = [0, 0, 0, 1, 0, 0, 0, 1, 0]
const makeBuilders = (over = {}) => ({
    fuselage: () => ({ vertices: TRI_VERTS, smooth: true }),
    surfaces: () => ({ vertices: TRI_VERTS }),
    canopy: () => ({ vertices: TRI_VERTS, smooth: true }),
    "gear.nose": () => ({
        parts: [
            { geometryKey: "gearMetal", vertices: TRI_VERTS },
            { geometryKey: "gearWheel", vertices: TRI_VERTS }
        ]
    }),
    ...over
})

test("bakeVertexColors：override 单色 / preserve 保留等长色 / 不等长回退", () => {
    const ov = bakeVertexColors(3, "#94a3b8", ["#1", "#2", "#3"], "override")
    assert.deepStrictEqual(ov.colors, ["#94a3b8", "#94a3b8", "#94a3b8"])
    assert.equal(ov.usedBuilderColors, false)

    const keep = bakeVertexColors(3, "#94a3b8", ["#111111", "#222222", "#333333"], "preserve")
    assert.deepStrictEqual(keep.colors, ["#111111", "#222222", "#333333"])
    assert.equal(keep.usedBuilderColors, true)

    const bad = bakeVertexColors(3, "#94a3b8", ["#111111"], "preserve")
    assert.deepStrictEqual(bad.colors, ["#94a3b8", "#94a3b8", "#94a3b8"])
    assert.equal(bad.fallback, true)
})

test("bakeBlueprintGeometry：未提供 geometryBuilders 时致命返回、不抛错", () => {
    const r = bakeBlueprintGeometry(bp([part()]), BASE_LIVERY, { getTemplate })
    assert.equal(r.ok, false)
    assert.equal(r.complete, false)
    assert.equal(r.error, "geometry-builders-required")
    assert.deepStrictEqual(r.parts, [])
})

test("烘焙成功：顶点按 transform 变换、颜色取涂装槽、opacity/smooth/anchors 透传", () => {
    const r = bakeBlueprintGeometry(
        bp([part({ transform: { position: [10, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } })]),
        BASE_LIVERY,
        { getTemplate, geometryBuilders: makeBuilders() }
    )
    assert.equal(r.ok, true)
    assert.equal(r.complete, true)
    assert.equal(r.stats.baked, 1)
    assert.equal(r.stats.vertices, 3)

    const p0 = r.parts[0]
    assert.deepStrictEqual(p0.vertices.slice(0, 3), [10, 0, 0])
    assert.equal(p0.colors.length, 3)
    assert.ok(p0.colors.every((c) => c === "#94a3b8"))
    assert.equal(p0.opacity, 1)
    assert.equal(p0.smooth, true)
    assert.equal(p0.geometryKey, "fuselage")
    assert.deepStrictEqual(p0.anchors.nose, [0, 0, -3.6])
    assert.equal(p0.visible, true)
})

test("部件 colorOverride 优先于涂装槽", () => {
    const r = bakeBlueprintGeometry(
        bp([part({ colorOverride: "#ff0000" })]),
        BASE_LIVERY,
        { getTemplate, geometryBuilders: makeBuilders() }
    )
    assert.ok(r.parts[0].colors.every((c) => c === "#ff0000"))
})

test("缺少几何构建器：跳过、记 missingKeys、complete=false", () => {
    const r = bakeBlueprintGeometry(
        bp([part({ templateId: "wing.main", uid: "w1" })]),
        BASE_LIVERY,
        {
            getTemplate,
            geometryBuilders: { fuselage: () => ({ vertices: TRI_VERTS }) }
        }
    )
    assert.equal(r.ok, true)
    assert.equal(r.complete, false)
    assert.ok(r.missingKeys.includes("surfaces"))
    assert.equal(r.stats.skipped, 1)
    assert.equal(r.parts.length, 0)
})

test("builder 抛错被隔离：不中断整体，failed 计数并带错误信息", () => {
    const r = bakeBlueprintGeometry(
        bp([part()]),
        BASE_LIVERY,
        {
            getTemplate,
            geometryBuilders: {
                fuselage: () => {
                    throw new Error("boom")
                }
            }
        }
    )
    assert.equal(r.ok, true)
    assert.equal(r.complete, false)
    assert.equal(r.stats.failed, 1)
    assert.equal(r.parts.length, 0)
    assert.ok(r.warnings.some((w) => w.includes("boom")))
})

test("顶点预算超限：截断后续部件并告警", () => {
    const r = bakeBlueprintGeometry(
        bp([part()]),
        BASE_LIVERY,
        { getTemplate, geometryBuilders: makeBuilders(), maxVertices: 2 }
    )
    assert.equal(r.truncated, true)
    assert.equal(r.stats.baked, 0)
    assert.ok(r.warnings.some((w) => w.includes("上限")))
})

test("复合模板（起落架）按 templateId 兜底查找并展开为多个子几何", () => {
    const r = bakeBlueprintGeometry(
        bp([part({ templateId: "gear.nose", uid: "g1" })]),
        BASE_LIVERY,
        { getTemplate, geometryBuilders: makeBuilders() }
    )
    assert.equal(r.complete, true)
    assert.equal(r.stats.baked, 1)
    assert.equal(r.stats.geometries, 2)
    assert.equal(r.parts.length, 2)
    assert.deepStrictEqual(
        r.parts.map((p) => p.geometryKey),
        ["gearMetal", "gearWheel"]
    )
    assert.ok(r.parts.every((p) => p.uid === "g1"))
})

test("隐藏部件默认不烘焙；includeHidden 时保留且 visible=false", () => {
    const hidden = bp([part({ visible: false })])

    const skipped = bakeBlueprintGeometry(hidden, BASE_LIVERY, {
        getTemplate,
        geometryBuilders: makeBuilders()
    })
    assert.equal(skipped.stats.requested, 0)
    assert.equal(skipped.stats.baked, 0)
    assert.equal(skipped.complete, true)

    const included = bakeBlueprintGeometry(hidden, BASE_LIVERY, {
        getTemplate,
        geometryBuilders: makeBuilders(),
        includeHidden: true
    })
    assert.equal(included.stats.baked, 1)
    assert.equal(included.parts[0].visible, false)
})

test("空蓝图烘焙层 complete（齐套与否由必需组判定）；多部件顶点累加", () => {
    const empty = bakeBlueprintGeometry(bp([]), BASE_LIVERY, {
        getTemplate,
        geometryBuilders: makeBuilders()
    })
    assert.equal(empty.ok, true)
    assert.equal(empty.complete, true)
    assert.equal(empty.stats.baked, 0)

    const two = bakeBlueprintGeometry(
        bp([part({ uid: "a" }), part({ uid: "b" })]),
        BASE_LIVERY,
        { getTemplate, geometryBuilders: makeBuilders() }
    )
    assert.equal(two.stats.baked, 2)
    assert.equal(two.stats.vertices, 6)
})

console.log(`\n蓝图烘焙解析层：${passed} 项通过`)
