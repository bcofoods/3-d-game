/**
 * 编辑器键盘快捷键的纯判定（决策 143）。
 *
 * 不依赖 DOM 实例，便于 Node 单测；实际的 document keydown 监听在
 * EditorUI 中绑定，编辑器关闭时不响应。
 */

/**
 * 目标是否为文本编辑控件（输入框 / 文本域 / 下拉 / 富文本）。
 * 这些控件内的 Ctrl+Z / Ctrl+Y 交给浏览器原生文本撤销，不触发蓝图历史。
 * @param {any} target
 * @returns {boolean}
 */
export function isEditableTarget(target) {
    if (!target || typeof target !== "object") return false
    const tag = String(target.tagName || "").toLowerCase()
    if (tag === "input" || tag === "textarea" || tag === "select") {
        return true
    }
    return target.isContentEditable === true
}

/**
 * 解析撤销 / 重做快捷键意图。
 *
 * - Ctrl/Cmd+Z：撤销；Ctrl/Cmd+Shift+Z：重做；Ctrl+Y：重做。
 * - 焦点在文本编辑控件内、或带 Alt 等其它修饰键时返回 null（不拦截）。
 * @param {{key?:string, ctrlKey?:boolean, metaKey?:boolean, shiftKey?:boolean, altKey?:boolean, target?:any}} event
 * @returns {"undo"|"redo"|null}
 */
export function resolveHistoryShortcut(event) {
    if (!event || typeof event !== "object") return null

    const mod = event.ctrlKey === true || event.metaKey === true
    if (!mod || event.altKey === true) return null
    if (isEditableTarget(event.target)) return null

    const key = String(event.key || "").toLowerCase()
    if (key === "z") {
        return event.shiftKey === true ? "redo" : "undo"
    }
    if (key === "y") return "redo"
    return null
}

/**
 * Ctrl/Cmd+S 保存当前蓝图。
 * 与撤销不同，保存是全局动作：焦点在输入框内也生效（同时阻止浏览器“保存网页”）。
 * @param {{key?:string, ctrlKey?:boolean, metaKey?:boolean, altKey?:boolean}} event
 * @returns {"save"|null}
 */
export function resolveSaveShortcut(event) {
    if (!event || typeof event !== "object") return null
    const mod = event.ctrlKey === true || event.metaKey === true
    if (!mod || event.altKey === true) return null
    return String(event.key || "").toLowerCase() === "s" ? "save" : null
}

/**
 * Delete 删除当前选中部件（仅在非文本编辑、无 Ctrl/Meta/Alt 修饰时）。
 * 不绑定 Backspace，避免与浏览器后退习惯冲突。
 * @param {{key?:string, ctrlKey?:boolean, metaKey?:boolean, altKey?:boolean, target?:any}} event
 * @returns {"delete-part"|null}
 */
export function resolveDeletePartShortcut(event) {
    if (!event || typeof event !== "object") return null
    if (
        event.ctrlKey === true ||
        event.metaKey === true ||
        event.altKey === true
    ) {
        return null
    }
    if (isEditableTarget(event.target)) return null
    return String(event.key || "") === "Delete" ? "delete-part" : null
}

/**
 * Ctrl/Cmd+D 复制当前选中部件。
 * 与 Delete 一致：焦点在文本编辑控件内时不拦截（此时参数可能仍在批量编辑中，
 * 且保留浏览器/输入框自身的按键行为）；Alt 组合、无修饰键均不触发。
 * @param {{key?:string, ctrlKey?:boolean, metaKey?:boolean, altKey?:boolean, target?:any}} event
 * @returns {"duplicate-part"|null}
 */
export function resolveDuplicateShortcut(event) {
    if (!event || typeof event !== "object") return null
    const mod = event.ctrlKey === true || event.metaKey === true
    if (!mod || event.altKey === true) return null
    if (isEditableTarget(event.target)) return null
    return String(event.key || "").toLowerCase() === "d"
        ? "duplicate-part"
        : null
}

/**
 * Ctrl/Cmd+F 聚焦蓝图搜索框（全局动作，输入框内也生效）。
 * 编辑器打开时拦截浏览器“页面查找”，改为聚焦蓝图名称过滤框。
 * @param {{key?:string, ctrlKey?:boolean, metaKey?:boolean, altKey?:boolean}} event
 * @returns {"focus-search"|null}
 */
export function resolveSearchFocusShortcut(event) {
    if (!event || typeof event !== "object") return null
    const mod = event.ctrlKey === true || event.metaKey === true
    if (!mod || event.altKey === true) return null
    return String(event.key || "").toLowerCase() === "f"
        ? "focus-search"
        : null
}

/**
 * 蓝图搜索框内按 Esc：存在搜索词时清空（返回 clear-search）。
 * 空词、带 Ctrl/Meta/Alt 修饰或非 Esc 键均返回 null，把按键留给其它逻辑。
 * @param {{key?:string, ctrlKey?:boolean, metaKey?:boolean, altKey?:boolean}} event
 * @param {boolean} hasQuery 当前是否有搜索词
 * @returns {"clear-search"|null}
 */
export function resolveSearchEscape(event, hasQuery) {
    if (!event || typeof event !== "object") return null
    if (
        event.ctrlKey === true ||
        event.metaKey === true ||
        event.altKey === true
    ) {
        return null
    }
    if (String(event.key || "") !== "Escape") return null
    return hasQuery ? "clear-search" : null
}

/**
 * 搜索框内无搜索词时按 Esc：若蓝图下拉菜单处于展开状态，返回 close-menu，
 * 由调用方收起菜单并把焦点归还触发按钮。带 Ctrl/Meta/Alt 修饰或菜单已关闭时不触发。
 * @param {{key?:string, ctrlKey?:boolean, metaKey?:boolean, altKey?:boolean}} event
 * @param {boolean} menuOpen 蓝图菜单是否展开
 * @returns {"close-menu"|null}
 */
export function resolveMenuCloseEscape(event, menuOpen) {
    if (!event || typeof event !== "object") return null
    if (menuOpen !== true) return null
    if (
        event.ctrlKey === true ||
        event.metaKey === true ||
        event.altKey === true
    ) {
        return null
    }
    return String(event.key || "") === "Escape" ? "close-menu" : null
}

/**
 * 蓝图列表“删除二次确认”态下按 Esc：取消删除确认（返回 cancel-delete）。
 * 仅在确认态（isConfirming=true）、无 Ctrl/Meta/Alt 修饰时触发；
 * 非确认态或带修饰键返回 null，把 Esc 留给重命名取消等其它逻辑。
 * @param {{key?:string, ctrlKey?:boolean, metaKey?:boolean, altKey?:boolean}} event
 * @param {boolean} isConfirming 当前是否处于删除二次确认态
 * @returns {"cancel-delete"|null}
 */
export function resolveBpDeleteCancelEscape(event, isConfirming) {
    if (!event || typeof event !== "object") return null
    if (
        event.ctrlKey === true ||
        event.metaKey === true ||
        event.altKey === true
    ) {
        return null
    }
    if (String(event.key || "") !== "Escape") return null
    return isConfirming === true ? "cancel-delete" : null
}

/**
 * 删除蓝图后，按“删除前当前可见（已搜索 / 排序）的 id 顺序”计算应把焦点
 * 移到哪个相邻蓝图项的主打开按钮：优先被删项的下一项，没有下一项时回退上一项；
 * 删的是唯一一项、id 不在可见列表或入参非法时返回 null（焦点留给空态 / body）。
 *
 * 仅负责纯计算，是否真正聚焦由 EditorUI 在列表重建后通过 pendingBpFocus 完成。
 * @param {{deletedId?:string, orderedIds?:string[]}} options
 * @returns {{id:string, selector:string}|null}
 */
export function resolveBpDeleteNeighborFocus(options) {
    if (!options || typeof options !== "object") return null
    const { deletedId, orderedIds } = options
    if (!deletedId || !Array.isArray(orderedIds)) return null
    const index = orderedIds.indexOf(deletedId)
    if (index < 0) return null
    const nextId = orderedIds[index + 1]
    if (nextId) {
        return { id: nextId, selector: "[data-bp-open]" }
    }
    const prevId = orderedIds[index - 1]
    if (prevId) {
        return { id: prevId, selector: "[data-bp-open]" }
    }
    return null
}
