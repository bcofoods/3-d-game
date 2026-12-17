/**
 * 编辑器撤销 / 重做快捷键纯判定（决策 143）。
 *
 * 运行：node tests/editor-shortcuts.test.mjs
 */
import assert from "node:assert/strict"
import {
    isEditableTarget,
    resolveHistoryShortcut,
    resolveSaveShortcut,
    resolveDeletePartShortcut,
    resolveDuplicateShortcut,
    resolveSearchFocusShortcut,
    resolveSearchEscape,
    resolveMenuCloseEscape,
    resolveBpDeleteCancelEscape,
    resolveBpDeleteNeighborFocus
} from "../src/game/editor/EditorShortcuts.js"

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
    key: "z",
    ctrlKey: true,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    target: { tagName: "BODY" },
    ...overrides
})

test("Ctrl+Z 撤销、Ctrl+Shift+Z 重做、Ctrl+Y 重做", () => {
    assert.equal(resolveHistoryShortcut(ev()), "undo")
    assert.equal(
        resolveHistoryShortcut(ev({ shiftKey: true })),
        "redo"
    )
    assert.equal(resolveHistoryShortcut(ev({ key: "y" })), "redo")
})

test("Cmd+Z（metaKey）同样撤销，大写 Z 也识别", () => {
    assert.equal(
        resolveHistoryShortcut(ev({ ctrlKey: false, metaKey: true })),
        "undo"
    )
    assert.equal(resolveHistoryShortcut(ev({ key: "Z" })), "undo")
})

test("文本编辑控件内不拦截，保留原生文本撤销", () => {
    for (const tagName of ["INPUT", "TEXTAREA", "SELECT"]) {
        assert.equal(
            resolveHistoryShortcut(ev({ target: { tagName } })),
            null,
            tagName
        )
    }
    assert.equal(
        resolveHistoryShortcut(
            ev({ target: { tagName: "DIV", isContentEditable: true } })
        ),
        null
    )
})

test("非编辑目标的判定", () => {
    assert.equal(isEditableTarget({ tagName: "BODY" }), false)
    assert.equal(isEditableTarget({ tagName: "BUTTON" }), false)
    assert.equal(isEditableTarget(null), false)
    assert.equal(isEditableTarget(undefined), false)
})

test("无修饰键、Alt 组合、其它按键均不触发", () => {
    assert.equal(resolveHistoryShortcut(ev({ ctrlKey: false })), null)
    assert.equal(
        resolveHistoryShortcut(ev({ altKey: true })),
        null
    )
    assert.equal(resolveHistoryShortcut(ev({ key: "a" })), null)
    assert.equal(resolveHistoryShortcut(ev({ key: "" })), null)
})

test("空事件 / 非对象安全返回 null", () => {
    assert.equal(resolveHistoryShortcut(null), null)
    assert.equal(resolveHistoryShortcut(undefined), null)
    assert.equal(resolveHistoryShortcut({}), null)
})

test("Ctrl/Cmd+S 保存，输入框内也生效，Alt 组合不触发", () => {
    assert.equal(resolveSaveShortcut(ev({ key: "s" })), "save")
    assert.equal(resolveSaveShortcut(ev({ key: "S" })), "save")
    assert.equal(
        resolveSaveShortcut(ev({ key: "s", ctrlKey: false, metaKey: true })),
        "save"
    )
    assert.equal(
        resolveSaveShortcut(ev({ key: "s", target: { tagName: "INPUT" } })),
        "save"
    )
    assert.equal(resolveSaveShortcut(ev({ altKey: true })), null)
    assert.equal(resolveSaveShortcut(ev({ key: "a" })), null)
    assert.equal(resolveSaveShortcut(null), null)
})

test("Delete 删除部件：非输入态触发，输入框 / 修饰键 / Backspace 不触发", () => {
    assert.equal(
        resolveDeletePartShortcut({ key: "Delete", target: { tagName: "BODY" } }),
        "delete-part"
    )
    assert.equal(
        resolveDeletePartShortcut({ key: "Delete", target: { tagName: "INPUT" } }),
        null
    )
    assert.equal(
        resolveDeletePartShortcut({
            key: "Delete",
            ctrlKey: true,
            target: { tagName: "BODY" }
        }),
        null
    )
    assert.equal(
        resolveDeletePartShortcut({ key: "Backspace", target: { tagName: "BODY" } }),
        null
    )
    assert.equal(resolveDeletePartShortcut(null), null)
})

test("Ctrl/Cmd+D 复制部件：非输入态触发，输入框 / 无修饰 / Alt 不触发", () => {
    assert.equal(resolveDuplicateShortcut(ev({ key: "d" })), "duplicate-part")
    assert.equal(resolveDuplicateShortcut(ev({ key: "D" })), "duplicate-part")
    assert.equal(
        resolveDuplicateShortcut(ev({ key: "d", ctrlKey: false, metaKey: true })),
        "duplicate-part"
    )
    assert.equal(
        resolveDuplicateShortcut(ev({ key: "d", target: { tagName: "INPUT" } })),
        null
    )
    assert.equal(
        resolveDuplicateShortcut({ key: "d", target: { tagName: "BODY" } }),
        null
    )
    assert.equal(resolveDuplicateShortcut(ev({ key: "d", altKey: true })), null)
    assert.equal(resolveDuplicateShortcut(null), null)
})

test("Ctrl/Cmd+F 聚焦蓝图搜索，输入框内也生效，Alt 组合不触发", () => {
    assert.equal(resolveSearchFocusShortcut(ev({ key: "f" })), "focus-search")
    assert.equal(resolveSearchFocusShortcut(ev({ key: "F" })), "focus-search")
    assert.equal(
        resolveSearchFocusShortcut(ev({ key: "f", ctrlKey: false, metaKey: true })),
        "focus-search"
    )
    assert.equal(
        resolveSearchFocusShortcut(ev({ key: "f", target: { tagName: "INPUT" } })),
        "focus-search"
    )
    assert.equal(resolveSearchFocusShortcut(ev({ key: "f", altKey: true })), null)
    assert.equal(resolveSearchFocusShortcut(ev({ key: "g" })), null)
    assert.equal(resolveSearchFocusShortcut(null), null)
})

test("搜索框 Esc：有词清空，空词 / 修饰键 / 其它键不触发", () => {
    assert.equal(
        resolveSearchEscape({ key: "Escape" }, true),
        "clear-search"
    )
    assert.equal(resolveSearchEscape({ key: "Escape" }, false), null)
    assert.equal(
        resolveSearchEscape({ key: "Escape", ctrlKey: true }, true),
        null
    )
    assert.equal(
        resolveSearchEscape({ key: "Escape", altKey: true }, true),
        null
    )
    assert.equal(resolveSearchEscape({ key: "Enter" }, true), null)
    assert.equal(resolveSearchEscape(null, true), null)
})

test("搜索框无词 Esc 收起菜单：仅菜单展开且无修饰时触发", () => {
    assert.equal(
        resolveMenuCloseEscape({ key: "Escape" }, true),
        "close-menu"
    )
    assert.equal(resolveMenuCloseEscape({ key: "Escape" }, false), null)
    assert.equal(
        resolveMenuCloseEscape({ key: "Escape", ctrlKey: true }, true),
        null
    )
    assert.equal(
        resolveMenuCloseEscape({ key: "Escape", altKey: true }, true),
        null
    )
    assert.equal(resolveMenuCloseEscape({ key: "Enter" }, true), null)
    assert.equal(resolveMenuCloseEscape(null, true), null)
})

test("蓝图删除确认态 Esc 取消：仅确认中且无修饰时触发", () => {
    assert.equal(
        resolveBpDeleteCancelEscape({ key: "Escape" }, true),
        "cancel-delete"
    )
    assert.equal(resolveBpDeleteCancelEscape({ key: "Escape" }, false), null)
    assert.equal(
        resolveBpDeleteCancelEscape({ key: "Escape", ctrlKey: true }, true),
        null
    )
    assert.equal(
        resolveBpDeleteCancelEscape({ key: "Escape", altKey: true }, true),
        null
    )
    assert.equal(resolveBpDeleteCancelEscape({ key: "Enter" }, true), null)
    assert.equal(resolveBpDeleteCancelEscape(null, true), null)
})

test("删除蓝图后相邻焦点：下一项优先，末项回退上一项，唯一/非法返回 null", () => {
    const ids = ["a", "b", "c"]
    assert.deepEqual(
        resolveBpDeleteNeighborFocus({ deletedId: "a", orderedIds: ids }),
        { id: "b", selector: "[data-bp-open]" }
    )
    assert.deepEqual(
        resolveBpDeleteNeighborFocus({ deletedId: "b", orderedIds: ids }),
        { id: "c", selector: "[data-bp-open]" }
    )
    // 删除末项：回退到上一项
    assert.deepEqual(
        resolveBpDeleteNeighborFocus({ deletedId: "c", orderedIds: ids }),
        { id: "b", selector: "[data-bp-open]" }
    )
    // 唯一一项：无相邻，不聚焦
    assert.equal(
        resolveBpDeleteNeighborFocus({ deletedId: "a", orderedIds: ["a"] }),
        null
    )
    // 被删 id 不在可见顺序（如搜索过滤后）：不臆造焦点
    assert.equal(
        resolveBpDeleteNeighborFocus({ deletedId: "x", orderedIds: ids }),
        null
    )
    // 非法入参
    assert.equal(resolveBpDeleteNeighborFocus(null), null)
    assert.equal(resolveBpDeleteNeighborFocus({}), null)
    assert.equal(
        resolveBpDeleteNeighborFocus({ deletedId: "a", orderedIds: null }),
        null
    )
    assert.equal(
        resolveBpDeleteNeighborFocus({ deletedId: "", orderedIds: ids }),
        null
    )
})

console.log(`\n通过 ${passed} 项`)
if (process.exitCode) process.exit(1)
