/**
 * 层级选中项滚动跟随策略纯判定（决策 146）。
 *
 * 运行：node tests/editor-layer-reveal.test.mjs
 */
import assert from "node:assert/strict"
import { shouldRevealSelectedLayer } from "../src/game/editor/EditorLayerReveal.js"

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

test("选中 uid 变化（添加 / 复制 / 删除 / 撤销 / 点击选择）时需要滚动", () => {
    assert.equal(
        shouldRevealSelectedLayer({
            selectedUid: "b",
            previousUid: "a",
            source: "addPart"
        }),
        true
    )
    assert.equal(
        shouldRevealSelectedLayer({
            selectedUid: "a",
            previousUid: null,
            source: "select"
        }),
        true
    )
})

test("整体替换（新建 / 打开 / 恢复草稿 / 导入）即使 uid 相同也重新定位", () => {
    assert.equal(
        shouldRevealSelectedLayer({
            selectedUid: "a",
            previousUid: "a",
            source: "replace"
        }),
        true
    )
})

test("无选中时不滚动，包括 replace 空蓝图", () => {
    assert.equal(
        shouldRevealSelectedLayer({
            selectedUid: null,
            previousUid: "a",
            source: "removePart"
        }),
        false
    )
    assert.equal(
        shouldRevealSelectedLayer({
            selectedUid: null,
            previousUid: null,
            source: "replace"
        }),
        false
    )
    assert.equal(
        shouldRevealSelectedLayer({
            selectedUid: "",
            previousUid: "a",
            source: "replace"
        }),
        false
    )
})

test("uid 未变且非 replace（改参数 / 显隐 / 配色）不滚动，避免打断手动滚动", () => {
    assert.equal(
        shouldRevealSelectedLayer({
            selectedUid: "a",
            previousUid: "a",
            source: "patchPart"
        }),
        false
    )
    assert.equal(
        shouldRevealSelectedLayer({
            selectedUid: "a",
            previousUid: "a",
            source: "toggleVisible"
        }),
        false
    )
    assert.equal(
        shouldRevealSelectedLayer({ selectedUid: "a", previousUid: "a" }),
        false
    )
})

test("异常入参安全返回 false", () => {
    assert.equal(shouldRevealSelectedLayer(null), false)
    assert.equal(shouldRevealSelectedLayer(undefined), false)
    assert.equal(shouldRevealSelectedLayer({}), false)
})

console.log(`\n通过 ${passed} 项`)
