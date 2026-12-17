/**
 * 层级列表 ↑/↓ 键盘导航纯判定（决策 147）。
 *
 * 运行：node tests/editor-layer-navigation.test.mjs
 */
import assert from "node:assert/strict"
import {
    resolveLayerArrow,
    nextLayerIndex,
    resolveLayerReorderShortcut,
    resolveMutationFocusUid,
    resolveLayerFocusAfterRender
} from "../src/game/editor/EditorLayerNavigation.js"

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

const ev = (overrides = {}) => ({
    key: "ArrowDown",
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    target: { tagName: "DIV" },
    ...overrides
})

test("ArrowUp / ArrowDown 解析为 up / down", () => {
    assert.equal(resolveLayerArrow(ev({ key: "ArrowUp" })), "up")
    assert.equal(resolveLayerArrow(ev({ key: "ArrowDown" })), "down")
})

test("修饰键组合、文本控件、其它按键与空事件不触发", () => {
    assert.equal(resolveLayerArrow(ev({ ctrlKey: true })), null)
    assert.equal(resolveLayerArrow(ev({ metaKey: true })), null)
    assert.equal(resolveLayerArrow(ev({ altKey: true })), null)
    assert.equal(resolveLayerArrow(ev({ shiftKey: true })), null)
    assert.equal(
        resolveLayerArrow(ev({ target: { tagName: "INPUT" } })),
        null
    )
    assert.equal(resolveLayerArrow(ev({ key: "Enter" })), null)
    assert.equal(resolveLayerArrow(null), null)
})

test("相邻索引：中间移动，到首 / 末边界返回 null（不循环）", () => {
    assert.equal(nextLayerIndex(1, 4, "up"), 0)
    assert.equal(nextLayerIndex(1, 4, "down"), 2)
    assert.equal(nextLayerIndex(0, 4, "up"), null)
    assert.equal(nextLayerIndex(3, 4, "down"), null)
})

test("非法入参安全返回 null", () => {
    assert.equal(nextLayerIndex(-1, 4, "down"), null)
    assert.equal(nextLayerIndex(4, 4, "down"), null)
    assert.equal(nextLayerIndex(0, 0, "down"), null)
    assert.equal(nextLayerIndex(0, 4, "sideways"), null)
    assert.equal(nextLayerIndex("1", 4, "down"), null)
})

test("Alt+↑/↓ 排序：仅 Alt 组合触发，普通方向键 / 其它修饰 / 输入框不触发", () => {
    assert.equal(
        resolveLayerReorderShortcut(ev({ key: "ArrowUp", altKey: true })),
        "move-up"
    )
    assert.equal(
        resolveLayerReorderShortcut(ev({ key: "ArrowDown", altKey: true })),
        "move-down"
    )
    // 普通 ↑/↓（无 Alt）不属于排序
    assert.equal(resolveLayerReorderShortcut(ev({ key: "ArrowUp" })), null)
    assert.equal(
        resolveLayerReorderShortcut(ev({ key: "ArrowUp", ctrlKey: true, altKey: true })),
        null
    )
    assert.equal(
        resolveLayerReorderShortcut(ev({ key: "ArrowDown", shiftKey: true, altKey: true })),
        null
    )
    assert.equal(
        resolveLayerReorderShortcut(
            ev({ key: "ArrowUp", altKey: true, target: { tagName: "INPUT" } })
        ),
        null
    )
    assert.equal(
        resolveLayerReorderShortcut(ev({ key: "Enter", altKey: true })),
        null
    )
    assert.equal(resolveLayerReorderShortcut(null), null)
})

test("删除/复制后焦点跟随：仅键盘触发且成功、仍有选中时返回 uid", () => {
    assert.equal(
        resolveMutationFocusUid({
            focusRequested: true,
            ok: true,
            selectedUid: "p1"
        }),
        "p1"
    )
    // 鼠标点击行内按钮：不主动迁移焦点
    assert.equal(
        resolveMutationFocusUid({
            focusRequested: false,
            ok: true,
            selectedUid: "p1"
        }),
        null
    )
    // 操作失败不聚焦
    assert.equal(
        resolveMutationFocusUid({
            focusRequested: true,
            ok: false,
            selectedUid: "p1"
        }),
        null
    )
    // 删空后无选中项
    assert.equal(
        resolveMutationFocusUid({
            focusRequested: true,
            ok: true,
            selectedUid: null
        }),
        null
    )
    assert.equal(
        resolveMutationFocusUid({
            focusRequested: true,
            ok: true,
            selectedUid: ""
        }),
        null
    )
    assert.equal(resolveMutationFocusUid(null), null)
})

test("重建后焦点恢复：键盘撤销/重做对齐选中，旧行消失兜底，鼠标不抢焦", () => {
    const all = new Set(["a", "b", "c"])
    // 键盘 undo：即使旧焦点行仍在，也优先对齐历史恢复的选中行
    assert.equal(
        resolveLayerFocusAfterRender({
            source: "undo",
            focusWithinLayers: true,
            selectedUid: "b",
            previousFocusUid: "a",
            presentUids: all
        }),
        "b"
    )
    assert.equal(
        resolveLayerFocusAfterRender({
            source: "redo",
            focusWithinLayers: true,
            selectedUid: "c",
            previousFocusUid: "a",
            presentUids: all
        }),
        "c"
    )
    // 鼠标点撤销按钮：焦点不在层级内，不抢夺
    assert.equal(
        resolveLayerFocusAfterRender({
            source: "undo",
            focusWithinLayers: false,
            selectedUid: "b",
            previousFocusUid: null,
            presentUids: all
        }),
        null
    )
    // 普通操作：旧焦点行仍存在则恢复旧行
    assert.equal(
        resolveLayerFocusAfterRender({
            source: "select",
            focusWithinLayers: true,
            selectedUid: "b",
            previousFocusUid: "a",
            presentUids: all
        }),
        "a"
    )
    // 旧焦点行消失（撤销复制 / 删除）：兜底到当前选中行
    assert.equal(
        resolveLayerFocusAfterRender({
            source: "removePart",
            focusWithinLayers: true,
            selectedUid: "a",
            previousFocusUid: "c",
            presentUids: new Set(["a", "b"])
        }),
        "a"
    )
    // 旧行消失且无选中：不聚焦
    assert.equal(
        resolveLayerFocusAfterRender({
            source: "removePart",
            focusWithinLayers: true,
            selectedUid: null,
            previousFocusUid: "c",
            presentUids: new Set(["a", "b"])
        }),
        null
    )
    // 鼠标点击部件库按钮（previousFocusUid 为空）：不抢焦
    assert.equal(
        resolveLayerFocusAfterRender({
            source: "addPart",
            focusWithinLayers: false,
            selectedUid: "a",
            previousFocusUid: null,
            presentUids: all
        }),
        null
    )
    assert.equal(resolveLayerFocusAfterRender(null), null)
})

console.log(`\n通过 ${passed} 项`)
