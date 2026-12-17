/**
 * 层级列表选中项滚动跟随的策略判定（决策 146）。
 *
 * 不依赖 DOM：实际的 scrollIntoView 在 EditorUI 中执行，这里只决定
 * “本次状态变化是否需要把选中行滚动到可视区”，便于 Node 单测。
 */

/**
 * 是否需要把当前选中部件在层级列表中滚动到可见位置。
 *
 * 触发：
 * - 蓝图整体替换（新建 / 打开 / 恢复草稿 / 导入 / 切换机型，source === "replace"）：
 *   列表整体重建、滚动位置可能复位，即使选中 uid 与之前相同也要重新定位；
 * - 选中 uid 发生变化（添加 / 复制 / 删除 / 撤销重做 / 点击或键盘选择）。
 *
 * 不触发：
 * - 没有选中部件（空蓝图、删除最后一个部件）；
 * - 仅改参数、显隐、配色等不改变选中的更新，避免打断用户手动滚动左栏。
 *
 * @param {{selectedUid?:string|null, previousUid?:string|null, source?:string|null}} state
 * @returns {boolean}
 */
export function shouldRevealSelectedLayer(state) {
    if (!state || typeof state !== "object") return false
    const { selectedUid, previousUid, source } = state
    if (!selectedUid) return false
    if (source === "replace") return true
    return selectedUid !== previousUid
}
