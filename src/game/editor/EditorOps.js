/**
 * M63b 蓝图部件数组的不可变操作原子（纯函数，不做校验、不碰 localStorage / DOM）。
 *
 * 这些函数只负责「数组 / 对象怎么改」，数值与模板合法性由
 * BlueprintTypes.validateBlueprint 与 PartLibrary 负责；
 * 撤销重做、选中、脏标记、防抖保存等编排由作者在 EditorController 中组合。
 *
 * 约定：所有函数都不修改入参，返回新数组 / 新对象；
 * 当操作不会改变结果时（如越界移动），返回原数组引用，便于调用方跳过历史记录。
 */

import { isPlainObject } from "./BlueprintTypes.js"

/** 查找部件下标；不存在返回 -1 */
export function findPartIndex(parts, uid) {
    if (!Array.isArray(parts)) return -1
    return parts.findIndex((p) => p && p.uid === uid)
}

/**
 * 在指定下标插入部件；index 越界时钳制到 [0, length]，缺省追加到末尾。
 * @returns {object[]} 新数组
 */
export function insertPartAt(parts, part, index) {
    const next = Array.isArray(parts) ? parts.slice() : []
    let i = Number.isInteger(index) ? index : next.length
    i = Math.max(0, Math.min(i, next.length))
    next.splice(i, 0, part)
    return next
}

/**
 * 删除指定下标部件。
 * @returns {{parts:object[], removed:object|null, index:number}}
 */
export function removePartAt(parts, index) {
    if (!Array.isArray(parts) || index < 0 || index >= parts.length) {
        return { parts: Array.isArray(parts) ? parts : [], removed: null, index: -1 }
    }
    const next = parts.slice()
    const [removed] = next.splice(index, 1)
    return { parts: next, removed, index }
}

/**
 * 复制指定下标部件（深拷贝），生成新 uid 后插入到原部件之后。
 * @returns {{parts:object[], copy:object|null, index:number}}
 */
export function duplicatePartAt(parts, index, newUid) {
    if (!Array.isArray(parts) || index < 0 || index >= parts.length) {
        return { parts: Array.isArray(parts) ? parts : [], copy: null, index: -1 }
    }
    const copy = JSON.parse(JSON.stringify(parts[index]))
    copy.uid = newUid
    const next = parts.slice()
    next.splice(index + 1, 0, copy)
    return { parts: next, copy, index: index + 1 }
}

/**
 * 相邻交换移动。dir=-1 上移，dir=1 下移；越界或未找到时返回原数组引用。
 */
export function movePart(parts, uid, dir) {
    const from = findPartIndex(parts, uid)
    if (from < 0) return parts
    const to = from + (dir < 0 ? -1 : 1)
    if (to < 0 || to >= parts.length) return parts
    const next = parts.slice()
    const [item] = next.splice(from, 1)
    next.splice(to, 0, item)
    return next
}

/**
 * 移动到「最终下标」targetIndex（0 起，越界钳制）。
 * 与 movePart 的区别：targetIndex 是移动完成后的位置，而非相对偏移。
 * 位置未变化时返回原数组引用。
 */
export function movePartTo(parts, uid, targetIndex) {
    const from = findPartIndex(parts, uid)
    if (from < 0 || !Array.isArray(parts)) return parts
    const target = Math.max(0, Math.min(targetIndex, parts.length - 1))
    if (target === from) return parts

    const next = parts.slice()
    const [item] = next.splice(from, 1)
    next.splice(target, 0, item)
    return next
}

function mergeVec3(base, patch) {
    const out = Array.isArray(base) ? base.slice() : [0, 0, 0]
    if (Array.isArray(patch)) {
        for (let i = 0; i < 3; i++) {
            if (typeof patch[i] === "number" && Number.isFinite(patch[i])) {
                out[i] = patch[i]
            }
        }
    }
    return out
}

/**
 * 局部更新一个部件。支持：
 * - transform：三轴按分量合并（只传需要改的轴 / 分量）；
 * - params：按 key 浅合并；
 * - visible：布尔覆盖；
 * - colorOverride：传入 null / "" 表示清除部件级颜色覆盖。
 * 未命中 uid 时返回原数组引用。
 */
export function patchPart(parts, uid, patch) {
    if (!Array.isArray(parts) || !isPlainObject(patch)) return parts
    const index = findPartIndex(parts, uid)
    if (index < 0) return parts

    const current = parts[index]
    const nextPart = { ...current }

    if (patch.transform && isPlainObject(patch.transform)) {
        nextPart.transform = {
            position: mergeVec3(
                current.transform && current.transform.position,
                patch.transform.position
            ),
            rotation: mergeVec3(
                current.transform && current.transform.rotation,
                patch.transform.rotation
            ),
            scale: mergeVec3(
                current.transform && current.transform.scale,
                patch.transform.scale
            )
        }
    }

    if (patch.params && isPlainObject(patch.params)) {
        nextPart.params = { ...(current.params || {}), ...patch.params }
    }

    if (Object.prototype.hasOwnProperty.call(patch, "visible")) {
        nextPart.visible = patch.visible !== false
    }

    if (Object.prototype.hasOwnProperty.call(patch, "colorOverride")) {
        if (patch.colorOverride == null || patch.colorOverride === "") {
            delete nextPart.colorOverride
        } else {
            nextPart.colorOverride = patch.colorOverride
        }
    }

    const next = parts.slice()
    next[index] = nextPart
    return next
}

/**
 * 删除部件后计算新的选中项：
 * - 删的不是当前选中：保持原选中；
 * - 删的是当前选中：优先选删除位置的下一个（删除后该下标即原下一个），
 *   若删的是末尾则选前一个；列表为空返回 null。
 *
 * @param {object[]} remaining 删除后的数组
 * @param {number} removedIndex 被删下标
 * @param {string} removedUid 被删 uid
 * @param {string|null} currentSelected 删除前的选中 uid
 */
export function selectAfterRemoval(
    remaining,
    removedIndex,
    removedUid,
    currentSelected
) {
    if (currentSelected !== removedUid) return currentSelected
    if (
        removedIndex >= 0 &&
        removedIndex < remaining.length &&
        remaining[removedIndex]
    ) {
        return remaining[removedIndex].uid
    }
    if (remaining.length) {
        return remaining[remaining.length - 1].uid
    }
    return null
}
