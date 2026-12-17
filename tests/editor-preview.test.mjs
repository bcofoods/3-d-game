/**
 * M63o 编辑器 2D 装配示意图纯逻辑单测（Node 原生 assert）。
 *
 * 运行：node tests/editor-preview.test.mjs
 * EditorPreview2D.js 不依赖任何相对模块，直接以 data URL 加载 ESM。
 */
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"
import assert from "node:assert/strict"

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, "..")
const src = readFileSync(
    join(root, "src/game/editor/EditorPreview2D.js"),
    "utf8"
)
const dataUrl = `data:text/javascript;base64,${Buffer.from(src).toString(
    "base64"
)}`
const mod = await import(dataUrl)
const {
    buildPreviewModel,
    renderPreviewSvg,
    resolvePartColor,
    positionAfterDrag,
    screenDeltaToWorld,
    computeWingPreviewTop,
    scaleWingPreviewSide,
    computeTailPreviewTop,
    computeVerticalTailPreviewSide,
    computeVerticalTailPreviewTop,
    scalePolysAboutCenter
} = mod

const TEMPLATES = {
    "fuselage.std": {
        name: "标准机身",
        category: "fuselage",
        colorSlot: "side"
    },
    "wing.main": { name: "主翼", category: "wing", colorSlot: "wingRoot" },
    "tail.vertical": { name: "垂直尾翼", category: "tail" },
    "cockpit.canopy": { name: "座舱盖", category: "cockpit" },
    "engine.intake": { name: "进气道", category: "engine" }
}
const getTemplate = (id) => TEMPLATES[id]

function bp(parts, colors = {}) {
    return { name: "t", colors, parts }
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
test("空蓝图：empty、无 shape、给默认 viewBox", () => {
    const m = buildPreviewModel(bp([]), { getTemplate })
    assert.equal(m.empty, true)
    assert.equal(m.shapes.length, 0)
    assert.equal(m.visibleCount, 0)
    assert.deepEqual(m.viewBox, [-6, -4.5, 12, 9])
})

// 2. 隐藏件不绘制但计数
test("visible=false 的部件不生成图形，hiddenCount 累加", () => {
    const m = buildPreviewModel(
        bp([part({ uid: "a" }), part({ uid: "b", visible: false })]),
        { getTemplate }
    )
    assert.equal(m.shapes.length, 1)
    assert.equal(m.visibleCount, 1)
    assert.equal(m.hiddenCount, 1)
    assert.equal(m.shapes[0].uid, "a")
})

// 3. 颜色优先级
test("颜色：部件覆盖 > 整机 slot > 类别默认", () => {
    const t = TEMPLATES["fuselage.std"]
    assert.equal(
        resolvePartColor({ colorOverride: "#ff0000" }, t, { side: "#123456" }),
        "#ff0000"
    )
    assert.equal(
        resolvePartColor({}, t, { side: "#123456" }),
        "#123456"
    )
    // 无 slot 的尾翼回退类别色
    assert.equal(
        resolvePartColor({}, TEMPLATES["tail.vertical"], {}),
        "#64748b"
    )
    // 座舱类别默认近黑（对齐真机 canopy）
    assert.equal(
        resolvePartColor({}, TEMPLATES["cockpit.canopy"], {}),
        "#0b1220"
    )
    // 未知模板不崩，回退通用色
    assert.equal(resolvePartColor({}, undefined, {}), "#2a3546")
})

test("未设置整机色时使用预览默认涂装色板（仅示意，不写入蓝图）", () => {
    assert.equal(
        resolvePartColor({}, TEMPLATES["fuselage.std"], {}),
        "#94a3b8"
    )
    assert.equal(resolvePartColor({}, TEMPLATES["wing.main"], {}), "#3b5bdb")
    // 显式整机色优先于默认色板
    assert.equal(
        resolvePartColor({}, TEMPLATES["wing.main"], { wingRoot: "#112233" }),
        "#112233"
    )
})

test("buildPreviewModel 把整机色与覆盖色落到 shape.fill", () => {
    const m = buildPreviewModel(
        bp([
            part({ uid: "a" }),
            part({ uid: "b", colorOverride: "#00ff00" })
        ], { side: "#123456" }),
        { getTemplate }
    )
    const byUid = Object.fromEntries(m.shapes.map((s) => [s.uid, s]))
    assert.equal(byUid.a.fill, "#123456")
    assert.equal(byUid.b.fill, "#00ff00")
})

// 4. 俯视默认机头朝上（-Z → 屏幕上方，y 更小）
test("俯视：机头（局部 z=-3.6）投影在屏幕上方", () => {
    const m = buildPreviewModel(bp([part()]), {
        view: "top",
        getTemplate
    })
    const ys = m.shapes[0].points.map((p) => p[1])
    assert.ok(Math.min(...ys) < 0, "机头应位于 y<0 的上半区")
    // 机头尖点精确为 y=-3.6
    const nose = m.shapes[0].points.find((p) => Math.abs(p[0]) < 1e-6)
    assert.ok(nose)
    assert.ok(Math.abs(nose[1] + 3.6) < 1e-6)
})

// 5. 位置平移
test("俯视：position 平移叠加到屏幕坐标", () => {
    const m = buildPreviewModel(
        bp([part({ transform: {
            position: [2, 0, 3], rotation: [0, 0, 0], scale: [1, 1, 1]
        } })]),
        { view: "top", getTemplate }
    )
    const nose = m.shapes[0].points.find((p) => Math.abs(p[0] - 2) < 1e-6)
    assert.ok(nose)
    // 机头 z=-3.6 + pz=3 → -0.6
    assert.ok(Math.abs(nose[1] + 0.6) < 1e-6)
})

// 6. 偏航 ry=90
test("俯视：ry=90° 时机头转到屏幕左侧（与 FlightModel Ry 同号）", () => {
    const m = buildPreviewModel(
        bp([part({ transform: {
            position: [0, 0, 0], rotation: [0, 90, 0], scale: [1, 1, 1]
        } })]),
        { view: "top", getTemplate }
    )
    const nose = m.shapes[0].points.find((p) =>
        Math.abs(p[1]) < 1e-6 && p[0] < -3
    )
    assert.ok(nose, "ry=90 后机头应在 x≈-3.6、y≈0")
    assert.ok(Math.abs(nose[0] + 3.6) < 1e-6)
})

// 7. 侧视俯仰 rx
test("侧视：rx=90° 时机头抬到屏幕上方", () => {
    const m = buildPreviewModel(
        bp([part({ transform: {
            position: [0, 0, 0], rotation: [90, 0, 0], scale: [1, 1, 1]
        } })]),
        { view: "side", getTemplate }
    )
    // 侧视机身第一个点即机头 [-3.6,0.02]；rx=90 后 z2=0, y2=3.6
    const nose = m.shapes[0].points[0]
    assert.ok(Math.abs(nose[0]) < 0.05, `x 应≈0，实际 ${nose[0]}`)
    assert.ok(nose[1] < -3, `机头应在上方 y<-3，实际 ${nose[1]}`)
})

// 8. 选中态
test("选中部件的 shape.selected=true，其余 false", () => {
    const m = buildPreviewModel(
        bp([part({ uid: "a" }), part({ uid: "b" })]),
        { selectedUid: "b", getTemplate }
    )
    const byUid = Object.fromEntries(m.shapes.map((s) => [s.uid, s]))
    assert.equal(byUid.a.selected, false)
    assert.equal(byUid.b.selected, true)
})

// 9. 多子轮廓（进气道左右两个多边形）
test("进气道等多子形状：一个部件产出多个 polygon", () => {
    const m = buildPreviewModel(
        bp([part({ templateId: "engine.intake" })]),
        { getTemplate }
    )
    assert.equal(m.shapes.length, 2)
    assert.ok(m.shapes.every((s) => s.uid === "p1"))
})

// 9.1 主翼左右选择（决策 124）
test("主翼俯视默认拆成左右两个多边形；side=left/right 只保留对应侧", () => {
    const mk = (params) =>
        buildPreviewModel(
            bp([part({ templateId: "wing.main", params })]),
            { view: "top", getTemplate }
        )

    const both = mk({ side: "both" })
    assert.equal(both.shapes.length, 2)
    assert.ok(both.shapes.every((s) => s.uid === "p1"))

    // 无 side（旧蓝图）也按成对绘制。
    const none = mk({})
    assert.equal(none.shapes.length, 2)

    const left = mk({ side: "left" })
    assert.equal(left.shapes.length, 1)
    for (const s of left.shapes) {
        assert.ok(
            s.points.every(([x]) => x < 0),
            "左翼俯视点应全在屏幕左侧"
        )
    }

    const right = mk({ side: "right" })
    assert.equal(right.shapes.length, 1)
    for (const s of right.shapes) {
        assert.ok(
            s.points.every(([x]) => x > 0),
            "右翼俯视点应全在屏幕右侧"
        )
    }
})

test("主翼侧视不受 side 过滤（左右在 z-y 平面投影重合）", () => {
    const m = buildPreviewModel(
        bp([part({ templateId: "wing.main", params: { side: "left" } })]),
        { view: "side", getTemplate }
    )
    assert.equal(m.shapes.length, 1)
})

// 9.2 连续参数同步（决策 125）
test("主翼俯视示意随 span/sweep 变化，非法值回退默认", () => {
    const def = computeWingPreviewTop(1, 0)
    const right = def[0]
    assert.equal(right[1][0], 3.7) // 翼尖 x
    assert.equal(right[1][1], 0.35) // 翼尖前缘 z
    assert.equal(right[2][1], 1.35) // 翼尖后缘 z
    assert.equal(def[1][1][0], -3.7) // 左翼镜像

    const wide = computeWingPreviewTop(1.5, 0)
    assert.equal(wide[0][1][0], 5.375)

    const swept = computeWingPreviewTop(1, 10)
    assert.ok(swept[0][1][1] > 0.35, "正后掠增量应让翼尖前缘 z 增大")

    const bad = computeWingPreviewTop(NaN, "x")
    assert.equal(bad[0][1][0], 3.7)
    assert.equal(bad[0][1][1], 0.35)
})

test("span 落到俯视点、thickness 放大侧视 y 跨度", () => {
    const top = buildPreviewModel(
        bp([
            part({
                templateId: "wing.main",
                params: { span: 1.5, sweep: 0 }
            })
        ]),
        { view: "top", getTemplate }
    )
    const xs = top.shapes.flatMap((s) => s.points.map((p) => p[0]))
    assert.ok(Math.max(...xs) > 5.3, "span1.5 俯视应出现约 5.375 的翼尖 x")

    const ySpan = (m) => {
        const ys = m.shapes.flatMap((s) => s.points.map((p) => p[1]))
        return Math.max(...ys) - Math.min(...ys)
    }
    const side1 = buildPreviewModel(
        bp([part({ templateId: "wing.main", params: { thickness: 1 } })]),
        { view: "side", getTemplate }
    )
    const side2 = buildPreviewModel(
        bp([part({ templateId: "wing.main", params: { thickness: 2 } })]),
        { view: "side", getTemplate }
    )
    assert.ok(ySpan(side2) > ySpan(side1), "厚度加倍应增大侧视 y 跨度")

    // 非法厚度不崩、不改变轮廓。
    const sideBad = buildPreviewModel(
        bp([part({ templateId: "wing.main", params: { thickness: NaN } })]),
        { view: "side", getTemplate }
    )
    assert.equal(sideBad.shapes.length, 1)
})

// 9.3 平尾参数同步（决策 127）
test("平尾俯视：默认拆左右、span 外移翼尖，非法值回退", () => {
    const def = computeTailPreviewTop(1)
    assert.equal(def.length, 2)
    assert.equal(def[0][1][0], 1.5) // 右翼尖 x
    assert.equal(def[1][1][0], -1.5) // 左翼镜像
    assert.equal(def[0][1][1], 1.85) // 翼尖前缘 z 固定

    const wide = computeTailPreviewTop(1.5)
    assert.equal(wide[0][1][0], 2.125)

    const bad = computeTailPreviewTop(NaN)
    assert.equal(bad[0][1][0], 1.5)
})

test("平尾俯视随 span、side 过滤；侧视随 thickness 缩放", () => {
    const mk = (params, view = "top") =>
        buildPreviewModel(
            bp([part({ templateId: "tail.horizontal", params })]),
            { view, getTemplate }
        )

    const both = mk({ span: 1.5 })
    assert.equal(both.shapes.length, 2)
    const xs = both.shapes.flatMap((s) => s.points.map((p) => p[0]))
    assert.ok(Math.max(...xs) > 2.1, "span1.5 右翼尖约 2.125")

    const left = mk({ side: "left" })
    assert.equal(left.shapes.length, 1)
    assert.ok(left.shapes[0].points.every(([x]) => x < 0))

    const ySpan = (m) => {
        const ys = m.shapes.flatMap((s) => s.points.map((p) => p[1]))
        return Math.max(...ys) - Math.min(...ys)
    }
    const side1 = mk({ thickness: 1 }, "side")
    const side2 = mk({ thickness: 2 }, "side")
    assert.ok(ySpan(side2) > ySpan(side1), "厚度加倍应增大平尾侧视 y 跨度")
})

// 9.4 垂尾参数同步（决策 128）
test("垂尾侧视随 height 以根部为锚、俯视随 thickness 缩放", () => {
    const mk = (params, view) =>
        buildPreviewModel(
            bp([part({ templateId: "tail.vertical", params })]),
            { view, getTemplate }
        )

    // 侧视屏幕 y = -世界 Y：顶部（高 Y）对应更小（更负）的屏幕 y。
    const screenMinY = (m) => Math.min(...m.shapes.flatMap((s) => s.points.map((p) => p[1])))
    const screenMaxY = (m) => Math.max(...m.shapes.flatMap((s) => s.points.map((p) => p[1])))

    const side1 = mk({ height: 1 }, "side")
    assert.ok(screenMinY(side1) < -1.24, "默认顶部屏幕 y≈-1.25")

    const sideTall = mk({ height: 1.5 }, "side")
    assert.ok(screenMinY(sideTall) < -1.74, "height1.5 顶部应升到世界 1.75（屏幕约 -1.75）")
    assert.ok(screenMaxY(sideTall) <= -0.24, "根部世界 y=.25（屏幕约 -.25）应保持不动")

    const xSpan = (m) => {
        const xs = m.shapes.flatMap((s) => s.points.map((p) => p[0]))
        return Math.max(...xs) - Math.min(...xs)
    }
    const top1 = mk({ thickness: 1 }, "top")
    const top2 = mk({ thickness: 2 }, "top")
    assert.ok(xSpan(top2) > xSpan(top1), "厚度加倍应增大垂尾俯视 x 宽度")
})

test("垂尾弦长：侧视/俯视后缘随 chord 后移、前缘固定，非法回退", () => {
    const side = computeVerticalTailPreviewSide(1, 1)
    assert.equal(side[0][3][0], 2.4) // 根后 z
    assert.equal(side[0][2][0], 2.25) // 尖后 z

    const long = computeVerticalTailPreviewSide(1, 1.3)
    assert.equal(long[0][3][0], 2.715)
    assert.equal(long[0][2][0], 2.4)
    assert.equal(long[0][0][0], 1.35) // 根前缘固定
    assert.equal(long[0][1][0], 1.75) // 尖前缘固定

    const top = computeVerticalTailPreviewTop(1, 1.3)
    assert.equal(top[0][2][1], 2.715) // 后缘 z
    assert.equal(top[0][0][1], 1.35) // 前缘 z

    const bad = computeVerticalTailPreviewSide(NaN, NaN)
    assert.equal(bad[0][3][0], 2.4)
})

test("进气道俯视随 size/length、侧视随 length/size 缩放，仍为左右两块", () => {
    const mk = (params, view) =>
        buildPreviewModel(
            bp([part({ templateId: "engine.intake", params })]),
            { view, getTemplate }
        )
    const spanX = (m) => {
        const xs = m.shapes.flatMap((s) => s.points.map((p) => p[0]))
        return Math.max(...xs) - Math.min(...xs)
    }
    const spanTopZ = (m) => {
        const zs = m.shapes.flatMap((s) => s.points.map((p) => p[1]))
        return Math.max(...zs) - Math.min(...zs)
    }
    const spanSideZ = (m) => {
        const zs = m.shapes.flatMap((s) => s.points.map((p) => p[0]))
        return Math.max(...zs) - Math.min(...zs)
    }
    const spanSideY = (m) => {
        const ys = m.shapes.flatMap((s) => s.points.map((p) => p[1]))
        return Math.max(...ys) - Math.min(...ys)
    }

    const top1 = mk({ length: 1, size: 1 }, "top")
    assert.equal(top1.shapes.length, 2)
    const top2 = mk({ length: 1.4, size: 1.2 }, "top")
    assert.ok(spanTopZ(top2) > spanTopZ(top1), "length 应增大俯视 z 跨度")
    assert.ok(spanX(top2) > spanX(top1), "size 应增大俯视 x 跨度")

    const side1 = mk({ length: 1, size: 1 }, "side")
    const side2 = mk({ length: 1.4, size: 1.2 }, "side")
    assert.ok(spanSideZ(side2) > spanSideZ(side1), "length 应增大侧视 z 跨度")
    assert.ok(spanSideY(side2) > spanSideY(side1), "size 应增大侧视 y 跨度")
})

test("进气道 side：俯视只保留对应侧，侧视左右投影重合不过滤", () => {
    const mk = (params, view = "top") =>
        buildPreviewModel(
            bp([part({ templateId: "engine.intake", params })]),
            { view, getTemplate }
        )

    const left = mk({ side: "left" })
    assert.equal(left.shapes.length, 1)
    assert.ok(left.shapes[0].points.every(([x]) => x < 0))

    const right = mk({ side: "right" })
    assert.equal(right.shapes.length, 1)
    assert.ok(right.shapes[0].points.every(([x]) => x > 0))

    // 无 side（旧蓝图）仍为左右两块。
    const none = mk({})
    assert.equal(none.shapes.length, 2)

    // 侧视左右重合，不做过滤。
    const sideView = mk({ side: "left" }, "side")
    assert.equal(sideView.shapes.length, 1)
})

test("挂架 side：俯视只保留对应侧，侧视不过滤", () => {
    const mk = (params, view = "top") =>
        buildPreviewModel(
            bp([part({ templateId: "store.hardpoint", params })]),
            { view, getTemplate }
        )

    const left = mk({ side: "left" })
    assert.equal(left.shapes.length, 1)
    assert.ok(left.shapes[0].points.every(([x]) => x < 0))

    const right = mk({ side: "right" })
    assert.equal(right.shapes.length, 1)
    assert.ok(right.shapes[0].points.every(([x]) => x > 0))

    // 无 side（旧蓝图）仍为左右两块。
    assert.equal(mk({}).shapes.length, 2)

    // 侧视左右投影重合，不过滤。
    assert.equal(mk({ side: "left" }, "side").shapes.length, 1)
})

// 10. viewBox 包住所有点
test("viewBox 包含全部投影点（含 padding）", () => {
    const m = buildPreviewModel(
        bp([part({ transform: {
            position: [5, 0, -2], rotation: [0, 30, 0], scale: [1.2, 1, 1]
        } })]),
        { view: "top", getTemplate }
    )
    const [vx, vy, vw, vh] = m.viewBox
    for (const s of m.shapes) {
        for (const [x, y] of s.points) {
            assert.ok(x >= vx && x <= vx + vw, `x ${x} 超出 viewBox`)
            assert.ok(y >= vy && y <= vy + vh, `y ${y} 超出 viewBox`)
        }
    }
})

// 11. SVG 转义与选中描边
test("renderPreviewSvg：转义标题、选中加高亮描边", () => {
    const m = buildPreviewModel(
        bp([part({ uid: "a" })], { side: "#123456" }),
        { selectedUid: "a", getTemplate }
    )
    // 注入含特殊字符的模板名
    m.shapes[0].name = "<script>x</script>"
    const svg = renderPreviewSvg(m)
    assert.ok(svg.includes('data-uid="a"'))
    assert.ok(svg.includes('fill="#123456"'))
    assert.ok(svg.includes("#67e8f9"))
    assert.ok(svg.includes("&lt;script&gt;"))
    assert.ok(!svg.includes("<script>"))
})

test("无 shape 时 renderPreviewSvg 返回空串", () => {
    assert.equal(renderPreviewSvg(buildPreviewModel(bp([]), { getTemplate })), "")
})

// 12. 拖拽位移：俯视
test("拖拽：俯视 dx/dy 映射世界 X/Z，Y 保持", () => {
    assert.deepEqual(screenDeltaToWorld("top", 2, -1), { x: 2, y: 0, z: -1 })
    assert.deepEqual(positionAfterDrag("top", [1, 2, 3], 2, -1), [3, 2, 2])
})

// 13. 拖拽位移：侧视
test("拖拽：侧视 dx→Z、dy→-Y，X 保持", () => {
    assert.deepEqual(screenDeltaToWorld("side", 2, -1), { x: 0, y: 1, z: 2 })
    assert.deepEqual(positionAfterDrag("side", [1, 2, 3], 2, -1), [1, 3, 5])
})

// 14. 拖拽不修改起点
test("拖拽：零增量返回等值新数组，不修改起始位置", () => {
    const start = [1, 2, 3]
    const p = positionAfterDrag("top", start, 0, 0)
    assert.deepEqual(p, [1, 2, 3])
    assert.notEqual(p, start)
    assert.deepEqual(start, [1, 2, 3])
})

// 15. 非法输入安全回退
test("拖拽：非法起点 / 增量回退为 0，不抛错", () => {
    assert.deepEqual(positionAfterDrag("top", null, NaN, 2), [0, 0, 2])
    assert.deepEqual(positionAfterDrag("side", undefined, 1, NaN), [0, 0, 1])
})

console.log(`\n编辑器 2D 预览：${passed} 项通过`)
