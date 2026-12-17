/**
 * M63b 编辑器状态机（编排层）。
 *
 * 职责：
 * - 持有「当前蓝图 + 选中部件 + 脏标记 + 撤销/重做栈」的内存状态；
 * - 所有编辑动作走「不可变更新 → validateBlueprint 校验 → 压历史 → 通知订阅者」；
 * - 连续输入（滑块拖动、颜色拖动）通过 beginBatch/endBatch 合并为一条历史；
 * - 正式保存走 BlueprintStore（localStorage），草稿防抖写入独立草稿键；
 * - 不直接操作 DOM，也不直接发请求；UI 只负责渲染与转发事件。
 *
 * 已复用的底层能力：
 * - 数据校验 / 迁移 / 蓝图工厂：BlueprintTypes.js
 * - 持久化 / 草稿 / 导入导出：BlueprintStore.js
 * - 部件模板 / 参数清洗 / 必需件检查：PartLibrary.js
 * - 不可变数组操作（增删复制移动 / 局部更新 / 删除后选中）：EditorOps.js
 *
 * 约定：
 * 1. 成功的编辑操作：不可变更新 blueprint → validateBlueprint（注入
 *    library.listTemplateIds() 与 now/uid）→ 刷新 dirty → 压撤销栈 → onChange；
 *    校验失败时不修改蓝图 / 历史 / dirty，仅记录 errors 并返回 { ok:false, errors }。
 * 2. 撤销栈存 { blueprint, selectedUid } 快照，上限 EDITOR_HISTORY_LIMIT；
 *    连续滑块 / 输入用 beginBatch()/endBatch() 合并为一条历史。
 * 3. 编辑过程不直接写 localStorage；草稿由 UI 调 scheduleDraft() 防抖保存，
 *    正式保存调 save()（内部走 store.saveBlueprint，由 Store 刷新 updatedAt）。
 * 4. 选中项 selectedUid 是 UI 状态，不进蓝图数据、不置 dirty、不进撤销栈。
 * 5. 所有对外返回统一为 { ok:boolean, errors?:string[], warnings?:string[] }，
 *    便于 UI 直接展示；onChange(state, meta) 的 meta 可带 { source, ok }。
 */

import {
    BLUEPRINT_LIMITS,
    COLOR_KEYS,
    createBlankBlueprint,
    createUid,
    sanitizeText,
    validateBlueprint,
    normalizeHexColor
} from "./BlueprintTypes.js"
import {
    createPartInstance,
    findMissingRequired,
    getPartTemplate,
    listTemplateIds,
    validatePartParams
} from "./PartLibrary.js"
import {
    findPartIndex,
    insertPartAt,
    movePart,
    movePartTo,
    patchPart,
    removePartAt,
    duplicatePartAt,
    selectAfterRemoval
} from "./EditorOps.js"

/** 撤销/重做栈上限（超出后丢弃最旧快照） */
export const EDITOR_HISTORY_LIMIT = 50

/** 整机数值派生项（与 BlueprintTypes 内部 STAT_KEYS 保持一致；改名避免拼接作用域冲突） */
const STAT_OVERRIDE_KEYS = ["speed", "agility", "firepower", "armor"]

/**
 * @typedef {Object} EditorState
 * @property {object} blueprint      当前蓝图（已通过 validateBlueprint）
 * @property {string|null} selectedUid  当前选中部件 uid
 * @property {boolean} dirty        相对上次 save / 载入是否有未保存修改
 * @property {Array<{blueprint:object, selectedUid:string|null}>} past
 * @property {Array<{blueprint:object, selectedUid:string|null}>} future
 * @property {string[]} errors      最近一次操作的校验错误（UI 提示用）
 * @property {string[]} warnings     最近一次操作的可修复警告
 */

/**
 * 创建初始编辑器状态。
 * @param {object} [blueprint] 已校验蓝图；缺省创建空白蓝图
 * @param {string|null} [selectedUid]
 * @returns {EditorState}
 */
export function createInitialEditorState(blueprint, selectedUid = null) {
    return {
        blueprint: blueprint || createBlankBlueprint(),
        selectedUid,
        dirty: false,
        past: [],
        future: [],
        errors: [],
        warnings: []
    }
}

/**
 * 创建编辑器控制器。
 *
 * @param {object} [options]
 * @param {object} [options.blueprint] 初始蓝图（通常来自 store.getBlueprint / loadDraft）
 * @param {object} [options.store] BlueprintStore 实例（save / 草稿 / 导入导出）
 * @param {object} [options.library] PartLibrary 模块（默认内置；测试可注入）
 * @param {() => number} [options.now]
 * @param {(prefix?:string)=>string} [options.uidFactory]
 * @param {(state:EditorState, meta?:object)=>void} [options.onChange]
 * @param {number} [options.draftDebounceMs=800] 草稿自动保存防抖毫秒
 * @returns {object} 控制器
 */
export function createEditorController(options = {}) {
    const {
        blueprint: initialBlueprint,
        store,
        now = Date.now,
        uidFactory = createUid,
        onChange,
        draftDebounceMs = 800
    } = options

    const library = options.library || {
        getPartTemplate,
        createPartInstance,
        validatePartParams,
        findMissingRequired,
        listTemplateIds
    }

    const state = createInitialEditorState(initialBlueprint)
    const listeners = new Set()
    if (typeof onChange === "function") listeners.add(onChange)

    // 批处理：beginBatch 记录批前快照，endBatch 合并为一条历史
    let batchDepth = 0
    let batchBase = null
    let batchChanged = false

    // 草稿防抖计时器
    let draftTimer = null

    /** 订阅状态变化；返回取消订阅函数 */
    function subscribe(fn) {
        if (typeof fn === "function") listeners.add(fn)
        return () => listeners.delete(fn)
    }

    /** 取当前状态（约定只读，不要原地修改；需要变更请走操作方法） */
    function getState() {
        return state
    }

    /** 内部：通知订阅者 */
    function emit(meta) {
        for (const fn of listeners) {
            try {
                fn(state, meta)
            } catch (e) {
                console.error("[EditorController] onChange 回调异常", e)
            }
        }
    }

    /** 校验候选蓝图（注入模板白名单 / 时钟 / uid，口径与 Store 一致） */
    function validateCandidate(next) {
        return validateBlueprint(next, {
            knownTemplateIds: library.listTemplateIds(),
            now,
            uidFactory
        })
    }

    function snapshot() {
        return { blueprint: state.blueprint, selectedUid: state.selectedUid }
    }

    function pushHistory(before) {
        state.past.push(before)
        if (state.past.length > EDITOR_HISTORY_LIMIT) state.past.shift()
        state.future = []
    }

    /**
     * 提交一个已构造的候选蓝图：校验 → 压历史（批处理时合并）→ 更新状态 → 通知。
     * 校验失败时不修改蓝图 / 历史 / dirty，仅记录 errors 并通知。
     *
     * @returns {object|null} 校验通过后的规范化蓝图；失败返回 null
     */
    function commit(nextBlueprint, meta = {}) {
        const r = validateCandidate(nextBlueprint)
        if (!r.ok) {
            state.errors = r.errors
            state.warnings = r.warnings || []
            emit({ source: meta.source || "invalid", ok: false, errors: r.errors })
            return null
        }

        const before = snapshot()
        if (batchDepth > 0) {
            if (!batchChanged) {
                batchBase = before
                batchChanged = true
            }
        } else {
            pushHistory(before)
        }

        state.blueprint = r.value
        if (meta.selectedUid !== undefined) {
            state.selectedUid = meta.selectedUid
        }
        state.dirty = true
        state.errors = []
        state.warnings = r.warnings || []
        emit({ source: meta.source || "edit", ok: true, ...(meta.extra || {}) })
        return r.value
    }

    function fail(errors, source) {
        state.errors = Array.isArray(errors) ? errors : [errors]
        emit({ source: source || "invalid", ok: false, errors: state.errors })
        return { ok: false, errors: state.errors, warnings: state.warnings }
    }

    // ---- 选中（纯 UI 状态，不进历史、不置 dirty） ----
    /** @param {string|null} uid */
    function select(uid) {
        state.selectedUid = uid == null ? null : uid
        emit({ source: "select", ok: true })
        return { ok: true }
    }

    // ---- 部件增删复制 / 排序（进历史、置 dirty） ----

    /**
     * @param {string} templateId
     * @param {number} [index] 插入位置；缺省插到当前选中部件之后或末尾
     * @returns {{ok:boolean, part?:object, blueprint?:object, errors?:string[]}}
     */
    function addPart(templateId, index) {
        const tpl = library.getPartTemplate(templateId)
        if (!tpl) {
            return fail([`未知部件模板：${templateId}`], "addPart")
        }

        const created = library.createPartInstance(templateId, { uidFactory })
        if (!created.ok) {
            return fail(
                created.errors || [created.error || "部件创建失败"],
                "addPart"
            )
        }
        const part = created.part

        let at = index
        if (!Number.isInteger(at)) {
            const sel = findPartIndex(state.blueprint.parts, state.selectedUid)
            at = sel >= 0 ? sel + 1 : state.blueprint.parts.length
        }

        const parts = insertPartAt(state.blueprint.parts, part, at)
        const value = commit(
            { ...state.blueprint, parts },
            { source: "addPart", selectedUid: part.uid, extra: { part } }
        )
        if (!value) return { ok: false, errors: state.errors }

        const savedPart =
            value.parts.find((p) => p.uid === part.uid) || part
        return { ok: true, part: savedPart, blueprint: value }
    }

    /** @param {string} uid */
    function removePart(uid) {
        const idx = findPartIndex(state.blueprint.parts, uid)
        if (idx < 0) return fail(["部件不存在"], "removePart")

        const { parts } = removePartAt(state.blueprint.parts, idx)
        const selectedUid = selectAfterRemoval(
            parts,
            idx,
            uid,
            state.selectedUid
        )
        const value = commit(
            { ...state.blueprint, parts },
            { source: "removePart", selectedUid }
        )
        if (!value) return { ok: false, errors: state.errors }
        return { ok: true, blueprint: value }
    }

    /** @param {string} uid */
    function duplicatePart(uid) {
        const idx = findPartIndex(state.blueprint.parts, uid)
        if (idx < 0) return fail(["部件不存在"], "duplicatePart")

        const newUid = uidFactory("part")
        const { parts, copy } = duplicatePartAt(
            state.blueprint.parts,
            idx,
            newUid
        )
        const value = commit(
            { ...state.blueprint, parts },
            {
                source: "duplicatePart",
                selectedUid: copy.uid,
                extra: { part: copy }
            }
        )
        if (!value) return { ok: false, errors: state.errors }
        return { ok: true, part: copy, blueprint: value }
    }

    /** @param {string} uid @param {-1|1} dir */
    function movePartImpl(uid, dir) {
        const idx = findPartIndex(state.blueprint.parts, uid)
        if (idx < 0) return fail(["部件不存在"], "movePart")

        const parts = movePart(state.blueprint.parts, uid, dir)
        if (parts === state.blueprint.parts) {
            return { ok: true, changed: false }
        }
        const value = commit(
            { ...state.blueprint, parts },
            { source: "movePart" }
        )
        if (!value) return { ok: false, errors: state.errors }
        return { ok: true, changed: true, blueprint: value }
    }

    /** @param {string} uid @param {number} targetIndex 最终下标 */
    function movePartToImpl(uid, targetIndex) {
        const idx = findPartIndex(state.blueprint.parts, uid)
        if (idx < 0) return fail(["部件不存在"], "movePartTo")

        const parts = movePartTo(state.blueprint.parts, uid, targetIndex)
        if (parts === state.blueprint.parts) {
            return { ok: true, changed: false }
        }
        const value = commit(
            { ...state.blueprint, parts },
            { source: "movePartTo" }
        )
        if (!value) return { ok: false, errors: state.errors }
        return { ok: true, changed: true, blueprint: value }
    }

    // ---- 属性编辑（连续输入建议包在 beginBatch/endBatch 内） ----

    /**
     * 整体或局部更新 transform；越界值由 validateBlueprint 钳制。
     * @param {string} uid
     * @param {{position?:number[], rotation?:number[], scale?:number[]}} patch
     */
    function updateTransform(uid, patch) {
        if (findPartIndex(state.blueprint.parts, uid) < 0) {
            return fail(["部件不存在"], "updateTransform")
        }
        if (!patch || typeof patch !== "object") {
            return fail(["变换参数非法"], "updateTransform")
        }

        const parts = patchPart(state.blueprint.parts, uid, { transform: patch })
        const value = commit(
            { ...state.blueprint, parts },
            { source: "updateTransform" }
        )
        if (!value) return { ok: false, errors: state.errors }
        return { ok: true, blueprint: value }
    }

    /**
     * 只改一个轴的一个分量，如 setTransformAxis(uid,"position",0,1.5)。
     * @param {"position"|"rotation"|"scale"} key
     * @param {0|1|2} axis
     * @param {number} value
     */
    function setTransformAxis(uid, key, axis, value) {
        const part = state.blueprint.parts.find((p) => p.uid === uid)
        if (!part) return fail(["部件不存在"], "setTransformAxis")
        if (!["position", "rotation", "scale"].includes(key)) {
            return fail([`未知变换项：${key}`], "setTransformAxis")
        }
        if (!Number.isInteger(axis) || axis < 0 || axis > 2) {
            return fail(["轴向非法"], "setTransformAxis")
        }

        const current =
            Array.isArray(part.transform && part.transform[key])
                ? part.transform[key]
                : [0, 0, 0]
        const vec = [current[0], current[1], current[2]]
        vec[axis] = value
        return updateTransform(uid, { [key]: vec })
    }

    /**
     * 把部件的位置 / 旋转 / 缩放恢复为模板默认变换（单次历史，可整体撤销）。
     * 已处于默认值时不产生提交；无模板时回退标准 0/0/1。
     * @param {string} uid
     */
    function resetTransform(uid) {
        const part = state.blueprint.parts.find((p) => p.uid === uid)
        if (!part) return fail(["部件不存在"], "resetTransform")

        const tpl = library.getPartTemplate(part.templateId)
        const fallback = {
            position: [0, 0, 0],
            rotation: [0, 0, 0],
            scale: [1, 1, 1]
        }
        const base =
            tpl && tpl.defaultTransform ? tpl.defaultTransform : fallback
        const target = {
            position: Array.isArray(base.position)
                ? [...base.position]
                : [0, 0, 0],
            rotation: Array.isArray(base.rotation)
                ? [...base.rotation]
                : [0, 0, 0],
            scale: Array.isArray(base.scale)
                ? [...base.scale]
                : [1, 1, 1]
        }

        const cur = part.transform || {}
        let changed = false
        for (const key of ["position", "rotation", "scale"]) {
            const a = Array.isArray(cur[key]) ? cur[key] : []
            const b = target[key]
            for (let i = 0; i < 3; i++) {
                if (Number(a[i]) !== Number(b[i])) {
                    changed = true
                    break
                }
            }
            if (changed) break
        }
        if (!changed) return { ok: true, changed: false }

        const parts = patchPart(state.blueprint.parts, uid, {
            transform: target
        })
        const committed = commit(
            { ...state.blueprint, parts },
            { source: "resetTransform" }
        )
        if (!committed) return { ok: false, errors: state.errors }
        return { ok: true, changed: true, blueprint: committed }
    }

    /** @param {string} uid @param {boolean} visible */
    function setPartVisible(uid, visible) {
        if (findPartIndex(state.blueprint.parts, uid) < 0) {
            return fail(["部件不存在"], "setPartVisible")
        }
        const parts = patchPart(state.blueprint.parts, uid, {
            visible: visible !== false
        })
        const value = commit(
            { ...state.blueprint, parts },
            { source: "setPartVisible" }
        )
        if (!value) return { ok: false, errors: state.errors }
        return { ok: true, blueprint: value }
    }

    /** 部件级颜色覆盖；传 null/"" 清除覆盖；非法色在写入前拒绝 */
    function setPartColor(uid, hex) {
        if (findPartIndex(state.blueprint.parts, uid) < 0) {
            return fail(["部件不存在"], "setPartColor")
        }

        let colorOverride
        if (hex === null || hex === "") {
            colorOverride = null
        } else {
            const normalized = normalizeHexColor(hex)
            if (!normalized) {
                return fail(
                    ["颜色格式非法，应为 #rrggbb（如 #aabbcc）"],
                    "setPartColor"
                )
            }
            colorOverride = normalized
        }

        const parts = patchPart(state.blueprint.parts, uid, { colorOverride })
        const value = commit(
            { ...state.blueprint, parts },
            { source: "setPartColor" }
        )
        if (!value) return { ok: false, errors: state.errors }
        return { ok: true, blueprint: value }
    }

    /**
     * 按模板 params 定义更新参数；未知键 / 非法值返回 ok:false。
     * @param {string} uid
     * @param {string} key
     * @param {number|string|boolean} value
     */
    function setPartParam(uid, key, value) {
        const part = state.blueprint.parts.find((p) => p.uid === uid)
        if (!part) return fail(["部件不存在"], "setPartParam")

        const tpl = library.getPartTemplate(part.templateId)
        const r = library.validatePartParams(tpl, { [key]: value })
        if (!r.ok) {
            return fail(r.errors, "setPartParam")
        }

        const parts = patchPart(state.blueprint.parts, uid, { params: r.value })
        const committed = commit(
            { ...state.blueprint, parts },
            { source: "setPartParam" }
        )
        if (!committed) return { ok: false, errors: state.errors }
        return { ok: true, blueprint: committed }
    }

    /**
     * 把指定部件的全部参数恢复为模板默认值（一次历史记录，可整体撤销）。
     * 无参数模板、或当前参数已全部等于默认时不产生提交。
     * @param {string} uid
     */
    function resetPartParams(uid) {
        const part = state.blueprint.parts.find((p) => p.uid === uid)
        if (!part) return fail(["部件不存在"], "resetPartParams")

        const tpl = library.getPartTemplate(part.templateId)
        const defs =
            tpl && Array.isArray(tpl.params) ? tpl.params : []
        if (defs.length === 0) return { ok: true, changed: false }

        const defaults = {}
        let changed = false
        const current = part.params || {}
        for (const def of defs) {
            defaults[def.key] = def.default
            // 旧数据缺键（undefined）视为偏离默认，重置时一并补齐。
            const effective =
                current[def.key] === undefined
                    ? def.default
                    : current[def.key]
            if (effective !== def.default) changed = true
        }
        if (!changed) return { ok: true, changed: false }

        const parts = patchPart(state.blueprint.parts, uid, {
            params: defaults
        })
        const committed = commit(
            { ...state.blueprint, parts },
            { source: "resetPartParams" }
        )
        if (!committed) return { ok: false, errors: state.errors }
        return { ok: true, changed: true, blueprint: committed }
    }

    // ---- 蓝图级字段 ----

    /** @param {string} name 1–12 字，内部 sanitize */
    function setBlueprintName(name) {
        const cleaned = sanitizeText(name, BLUEPRINT_LIMITS.maxName)
        if (!cleaned) {
            return fail(["蓝图名称不能为空"], "setBlueprintName")
        }
        const value = commit(
            { ...state.blueprint, name: cleaned },
            { source: "setBlueprintName" }
        )
        if (!value) return { ok: false, errors: state.errors }
        return { ok: true, blueprint: value }
    }

    /** @param {string} key COLOR_KEYS 之一 @param {string} hex */
    function setBaseColor(key, hex) {
        if (!COLOR_KEYS.includes(key)) {
            return fail([`未知整机颜色项：${key}`], "setBaseColor")
        }
        const normalized = normalizeHexColor(hex)
        if (!normalized) {
            return fail(
                ["颜色格式非法，应为 #rrggbb（如 #aabbcc）"],
                "setBaseColor"
            )
        }

        const colors = { ...(state.blueprint.colors || {}), [key]: normalized }
        const value = commit(
            { ...state.blueprint, colors },
            { source: "setBaseColor" }
        )
        if (!value) return { ok: false, errors: state.errors }
        return { ok: true, blueprint: value }
    }

    /** @param {"speed"|"agility"|"firepower"|"armor"} key @param {number} value 0–100 */
    function setStatsOverride(key, value) {
        if (!STAT_OVERRIDE_KEYS.includes(key)) {
            return fail([`未知性能项：${key}`], "setStatsOverride")
        }
        const num = Number(value)
        if (!Number.isFinite(num)) {
            return fail(["性能值必须是数字"], "setStatsOverride")
        }
        const clamped = Math.round(Math.min(100, Math.max(0, num)))
        const statsOverride = {
            ...(state.blueprint.statsOverride || {}),
            [key]: clamped
        }
        const value2 = commit(
            { ...state.blueprint, statsOverride },
            { source: "setStatsOverride" }
        )
        if (!value2) return { ok: false, errors: state.errors }
        return { ok: true, blueprint: value2 }
    }

    // ---- 历史 / 批处理 ----

    function beginBatch() {
        if (batchDepth === 0) {
            batchBase = snapshot()
            batchChanged = false
        }
        batchDepth += 1
        return { ok: true }
    }

    function endBatch() {
        if (batchDepth > 0) batchDepth -= 1
        if (batchDepth === 0) {
            if (batchChanged && batchBase) {
                pushHistory(batchBase)
            }
            batchBase = null
            batchChanged = false
            emit({ source: "batch-end", ok: true })
        }
        return { ok: true }
    }

    function undo() {
        if (state.past.length === 0) {
            return { ok: false, errors: ["没有可撤销的操作"] }
        }
        const current = snapshot()
        const prev = state.past.pop()
        state.future.push(current)
        if (state.future.length > EDITOR_HISTORY_LIMIT) state.future.shift()

        state.blueprint = prev.blueprint
        state.selectedUid = prev.selectedUid
        state.dirty = true
        state.errors = []
        emit({ source: "undo", ok: true })
        return { ok: true }
    }

    function redo() {
        if (state.future.length === 0) {
            return { ok: false, errors: ["没有可重做的操作"] }
        }
        const current = snapshot()
        const next = state.future.pop()
        state.past.push(current)
        if (state.past.length > EDITOR_HISTORY_LIMIT) state.past.shift()

        state.blueprint = next.blueprint
        state.selectedUid = next.selectedUid
        state.dirty = true
        state.errors = []
        emit({ source: "redo", ok: true })
        return { ok: true }
    }

    function canUndo() {
        return state.past.length > 0
    }

    function canRedo() {
        return state.future.length > 0
    }

    // ---- 持久化 / 草稿 ----

    /** 标记已保存（store.saveBlueprint 成功后调用），清 dirty */
    function markSaved() {
        state.dirty = false
        emit({ source: "markSaved", ok: true })
        return { ok: true }
    }

    /** 正式保存：validate + store.saveBlueprint，成功后清 dirty */
    function save() {
        const r = validateCandidate(state.blueprint)
        if (!r.ok) {
            state.errors = r.errors
            state.warnings = r.warnings || []
            return { ok: false, errors: r.errors, warnings: r.warnings }
        }
        if (!store || typeof store.saveBlueprint !== "function") {
            return { ok: false, errors: ["存储不可用"] }
        }

        const saved = store.saveBlueprint(r.value)
        if (!saved.ok) {
            return {
                ok: false,
                errors: saved.errors || [saved.error || "保存失败"],
                warnings: saved.warnings || []
            }
        }

        state.blueprint = saved.blueprint || r.value
        state.dirty = false
        state.errors = []
        state.warnings = saved.warnings || []
        emit({ source: "save", ok: true, blueprint: state.blueprint })
        return saved
    }

    /** 防抖保存草稿（UI 输入时调用）；返回 true 表示已调度 */
    function scheduleDraft() {
        if (draftTimer) clearTimeout(draftTimer)
        draftTimer = setTimeout(() => {
            draftTimer = null
            flushDraft()
        }, draftDebounceMs)
        return true
    }

    /** 立即写草稿 */
    function flushDraft() {
        if (draftTimer) {
            clearTimeout(draftTimer)
            draftTimer = null
        }
        const r = validateCandidate(state.blueprint)
        if (!r.ok) {
            return { ok: false, errors: r.errors, warnings: r.warnings }
        }
        if (!store || typeof store.saveDraft !== "function") {
            return { ok: false, errors: ["草稿存储不可用"] }
        }

        const saved = store.saveDraft(r.value)
        if (!saved.ok) {
            return {
                ok: false,
                errors: saved.errors || [saved.error || "草稿保存失败"]
            }
        }
        state.blueprint = saved.blueprint || r.value
        emit({ source: "draft", ok: true })
        return { ok: true, blueprint: state.blueprint }
    }

    /**
     * 清除草稿。
     * @param {string} [id] 显式指定蓝图 id；不传则清当前蓝图。
     *   恢复条可能对应一份“游离新建”草稿（其 id 与当前空白页不同），
     *   丢弃时需显式传入该草稿 id。
     */
    function clearDraft(id) {
        if (draftTimer) {
            clearTimeout(draftTimer)
            draftTimer = null
        }
        const targetId =
            typeof id === "string" && id ? id : state.blueprint.id
        if (store && typeof store.clearDraft === "function") {
            store.clearDraft(targetId)
        }
        return { ok: true }
    }

    // ---- 载入 / 检查 ----

    /**
     * 切换到另一份蓝图（打开 / 导入 / 恢复草稿）。
     * @param {object} nextBlueprint
     * @param {{resetHistory?:boolean}} [options]
     */
    function replaceBlueprint(nextBlueprint, options = {}) {
        const r = validateCandidate(nextBlueprint)
        const value = r.ok ? r.value : nextBlueprint

        state.blueprint = value
        // selectFirst：载入含部件的蓝图时自动选中第一个（恢复草稿 / 打开已存蓝图）。
        // 默认 null，保持新建 / 导入 / 切换机型等路径的既有行为。
        const firstUid =
            options.selectFirst === true &&
            value &&
            Array.isArray(value.parts) &&
            value.parts.length > 0
                ? value.parts[0].uid
                : null
        state.selectedUid = firstUid
        state.dirty = false
        state.errors = r.ok ? [] : r.errors
        state.warnings = r.warnings || []

        // 默认清空撤销/重做；resetHistory:false 用于「同一份蓝图内切换参考机型」等场景
        if (options.resetHistory !== false) {
            state.past = []
            state.future = []
        }
        batchDepth = 0
        batchBase = null
        batchChanged = false

        emit({
            source: "replace",
            ok: r.ok,
            errors: r.errors,
            warnings: r.warnings
        })
        return {
            ok: r.ok,
            blueprint: value,
            errors: r.errors,
            warnings: r.warnings
        }
    }

    /** 返回缺失的必需部件组（PartLibrary.findMissingRequired） */
    function missingRequired() {
        return library.findMissingRequired(state.blueprint)
    }

    return {
        getState,
        subscribe,
        _emit: emit,

        select,
        addPart,
        removePart,
        duplicatePart,
        movePart: movePartImpl,
        movePartTo: movePartToImpl,

        updateTransform,
        setTransformAxis,
        resetTransform,
        setPartVisible,
        setPartColor,
        setPartParam,
        resetPartParams,

        setBlueprintName,
        setBaseColor,
        setStatsOverride,

        beginBatch,
        endBatch,
        undo,
        redo,
        canUndo,
        canRedo,

        markSaved,
        save,
        scheduleDraft,
        flushDraft,
        clearDraft,
        replaceBlueprint,

        missingRequired
    }
}
