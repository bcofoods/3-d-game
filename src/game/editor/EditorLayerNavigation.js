/**
 * 层级列表内的键盘导航纯判定（决策 147）。
 *
 * 只负责“按键意图”和“相邻索引计算”，不碰 DOM；实际的选中、重建与焦点
 * 迁移在 EditorUI 的 layersEl keydown 中完成。
 */
import { isEditableTarget } from "./EditorShortcuts.js"

/**
 * 解析层级行上的 ↑ / ↓ 导航意图。
 *
 * 仅普通 ArrowUp / ArrowDown：Ctrl / Meta / Alt / Shift 组合、焦点在文本
 * 编辑控件内、其它按键均返回 null（不拦截，保留浏览器默认行为）。
 * @param {{key?:string, ctrlKey?:boolean, metaKey?:boolean, altKey?:boolean, shiftKey?:boolean, target?:any}} event
 * @returns {"up"|"down"|null}
 */
export function resolveLayerArrow(event) {
    if (!event || typeof event !== "object") return null
    if (
        event.ctrlKey === true ||
        event.metaKey === true ||
        event.altKey === true ||
        event.shiftKey === true
    ) {
        return null
    }
    if (isEditableTarget(event.target)) return null
    const key = String(event.key || "")
    if (key === "ArrowUp") return "up"
    if (key === "ArrowDown") return "down"
    return null
}

/**
 * 在有序部件列表中计算相邻选中索引（clamp，不循环）。
 *
 * 到达首 / 末项、或入参非法时返回 null，由调用方决定是否保留浏览器滚动。
 * @param {number} currentIndex 当前选中下标
 * @param {number} count 部件总数
 * @param {"up"|"down"} dir
 * @returns {number|null}
 */
export function nextLayerIndex(currentIndex, count, dir) {
    if (!Number.isInteger(currentIndex) || !Number.isInteger(count)) return null
    if (count <= 0 || currentIndex < 0 || currentIndex >= count) return null
    if (dir !== "up" && dir !== "down") return null
    const next = dir === "up" ? currentIndex - 1 : currentIndex + 1
    if (next < 0 || next >= count) return null
    return next
}

/**
 * 解析 Alt+↑ / Alt+↓ 的部件排序意图（与行内“上移 / 下移”按钮同一动作）。
 *
 * 仅 Alt 组合、无 Ctrl/Meta/Shift、焦点不在文本控件时触发；普通 ↑/↓
 * （移动选中）由 {@link resolveLayerArrow} 处理，二者互斥。
 * @param {{key?:string, ctrlKey?:boolean, metaKey?:boolean, altKey?:boolean, shiftKey?:boolean, target?:any}} event
 * @returns {"move-up"|"move-down"|null}
 */
export function resolveLayerReorderShortcut(event) {
    if (!event || typeof event !== "object") return null
    if (
        event.ctrlKey === true ||
        event.metaKey === true ||
        event.shiftKey === true ||
        event.altKey !== true
    ) {
        return null
    }
    if (isEditableTarget(event.target)) return null
    const key = String(event.key || "")
    if (key === "ArrowUp") return "move-up"
    if (key === "ArrowDown") return "move-down"
    return null
}

/**
 * 删除 / 复制等会重建层级列表的操作后，决定键盘焦点应落到哪一行。
 *
 * 仅当调用方明确以键盘快捷键触发（focusRequested=true）、操作成功且仍有
 * 选中部件时，返回新选中 uid；鼠标点击行内按钮、操作失败或已删空时返回 null，
 * 由调用方保持浏览器默认焦点行为（避免鼠标点击后程序化聚焦出现焦点框）。
 * @param {{focusRequested?:boolean, ok?:boolean, selectedUid?:string|null}} options
 * @returns {string|null}
 */
export function resolveMutationFocusUid(options) {
    if (!options || typeof options !== "object") return null
    const { focusRequested, ok, selectedUid } = options
    if (focusRequested !== true || ok !== true) return null
    return typeof selectedUid === "string" && selectedUid.length > 0
        ? selectedUid
        : null
}

/**
 * 层级列表重建后决定键盘焦点应落在哪一行。
 *
 * - 键盘触发的撤销 / 重做（source 为 undo/redo 且焦点原本在层级内）：
 *   优先对齐历史快照恢复的 selectedUid，避免“选中已回退、焦点停在被移除行”。
 * - 否则若重建前聚焦行仍存在，恢复到该行（普通编辑 / 排序 / 移动）。
 * - 若原聚焦行在重建中消失（如撤销删除 / 复制），回退到当前选中行。
 * - 鼠标点击部件库 / 工具栏按钮等焦点不在层级内的场景返回 null，不抢夺焦点。
 * @param {{source?:string, focusWithinLayers?:boolean, selectedUid?:string|null, previousFocusUid?:string|null, presentUids?:Set<string>|string[]}} options
 * @returns {string|null}
 */
export function resolveLayerFocusAfterRender(options) {
    if (!options || typeof options !== "object") return null
    const {
        source,
        focusWithinLayers,
        selectedUid,
        previousFocusUid,
        presentUids
    } = options
    const present =
        presentUids instanceof Set
            ? presentUids
            : new Set(Array.isArray(presentUids) ? presentUids : [])
    const has = (uid) =>
        typeof uid === "string" && uid.length > 0 && present.has(uid)

    if (
        (source === "undo" || source === "redo") &&
        focusWithinLayers === true &&
        has(selectedUid)
    ) {
        return selectedUid
    }
    if (has(previousFocusUid)) return previousFocusUid
    // 原焦点行已消失（且焦点原本就在层级内）时，兜底到当前选中行。
    if (previousFocusUid && has(selectedUid)) return selectedUid
    return null
}
