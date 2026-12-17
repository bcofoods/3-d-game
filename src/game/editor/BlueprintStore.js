/**
 * M63a 蓝图本地存储（localStorage）。
 *
 * - 列表 / 当前选中 / 编辑草稿三个键；
 * - 所有写入前经 validateBlueprint 清洗，损坏 JSON 不白屏并备份原始串；
 * - 存储实现可注入（测试用内存 storage），浏览器默认使用 globalThis.localStorage。
 */

import {
    BLUEPRINT_LIMITS,
    BLUEPRINT_SCHEMA_VERSION,
    createUid,
    migrateBlueprint,
    sanitizeText,
    validateBlueprint
} from "./BlueprintTypes.js"

export const BLUEPRINT_STORAGE_KEY = "sky-route-blueprints-v1"
export const BLUEPRINT_SELECTED_KEY = "sky-route-blueprint-selected-v1"
/** @deprecated M63s 起改为按蓝图 id 隔离的 BLUEPRINT_DRAFTS_KEY；此键仅用于一次性迁移 */
export const BLUEPRINT_DRAFT_KEY = "sky-route-blueprint-draft-v1"
/** M63s：草稿 map，结构 { [blueprintId]: { blueprint, savedAt } } */
export const BLUEPRINT_DRAFTS_KEY = "sky-route-blueprint-drafts-v1"

function defaultStorage() {
    try {
        return typeof localStorage !== "undefined" ? localStorage : null
    } catch {
        return null
    }
}

/**
 * @param {object} [options]
 * @param {Storage} [options.storage] 可注入的存储（测试）
 * @param {() => number} [options.now]
 * @param {(prefix?:string)=>string} [options.uid]
 * @param {typeof validateBlueprint} [options.validate]
 * @param {string} [options.listKey]
 * @param {string} [options.selectedKey]
 * @param {string} [options.draftKey] 旧版单草稿键（迁移源）
 * @param {string} [options.draftsKey] 新版按 id 隔离的草稿 map 键
 */
export function createBlueprintStore(options = {}) {
    const storage =
        options.storage === undefined ? defaultStorage() : options.storage
    const now = options.now || (() => Date.now())
    const uid = options.uid || createUid
    const validate = options.validate || validateBlueprint
    const listKey = options.listKey || BLUEPRINT_STORAGE_KEY

    // 统一注入时钟 / uid / 模板白名单，便于测试与后续 PartLibrary 接入
    function runValidate(input) {
        return validate(input, {
            now,
            uidFactory: uid,
            knownTemplateIds: options.knownTemplateIds
        })
    }
    const selectedKey = options.selectedKey || BLUEPRINT_SELECTED_KEY
    const draftKey = options.draftKey || BLUEPRINT_DRAFT_KEY
    const draftsKey = options.draftsKey || BLUEPRINT_DRAFTS_KEY
    const maxBlueprints =
        options.maxBlueprints ?? BLUEPRINT_LIMITS.maxBlueprints
    const maxBytes = options.maxBytes ?? BLUEPRINT_LIMITS.maxBytes

    function readRaw(key) {
        if (!storage) return null
        try {
            return storage.getItem(key)
        } catch {
            return null
        }
    }

    function writeRaw(key, value) {
        if (!storage) return false
        try {
            storage.setItem(key, value)
            return true
        } catch {
            return false
        }
    }

    function removeRaw(key) {
        if (!storage) return
        try {
            storage.removeItem(key)
        } catch {
            /* 忽略 */
        }
    }

    function backupCorrupt(key, raw) {
        if (!raw) return
        writeRaw(`${key}-corrupt-${now()}`, raw)
    }

    /** 读取并清洗全部蓝图；损坏条目跳过，不自动回写以免误删 */
    function listBlueprints() {
        const raw = readRaw(listKey)
        if (!raw) return []
        let parsed
        try {
            parsed = JSON.parse(raw)
        } catch {
            backupCorrupt(listKey, raw)
            return []
        }
        if (!Array.isArray(parsed)) {
            backupCorrupt(listKey, raw)
            return []
        }

        const result = []
        for (const item of parsed) {
            const r = runValidate(item)
            if (r.ok) result.push(r.value)
        }
        return result
    }

    function persist(list) {
        const json = JSON.stringify(list)
        if (json.length > maxBytes * maxBlueprints) {
            return { ok: false, error: "storage too large" }
        }
        if (!writeRaw(listKey, json)) {
            return { ok: false, error: "storage write failed" }
        }
        return { ok: true }
    }

    function getBlueprint(id) {
        if (!id) return null
        return listBlueprints().find((b) => b.id === id) || null
    }

    /** 新增或更新；更新时保留 createdAt、刷新 updatedAt */
    function saveBlueprint(input) {
        const r = runValidate(input)
        if (!r.ok) {
            return { ok: false, errors: r.errors, warnings: r.warnings }
        }
        const bp = r.value
        const list = listBlueprints()
        const idx = list.findIndex((b) => b.id === bp.id)

        if (idx >= 0) {
            bp.createdAt = list[idx].createdAt || bp.createdAt
            bp.updatedAt = now()
            list[idx] = bp
        } else {
            if (list.length >= maxBlueprints) {
                return { ok: false, error: "blueprint limit reached" }
            }
            bp.createdAt = bp.createdAt || now()
            bp.updatedAt = now()
            list.push(bp)
        }

        const saved = persist(list)
        if (!saved.ok) return saved
        return { ok: true, blueprint: bp, warnings: r.warnings }
    }

    function deleteBlueprint(id) {
        const list = listBlueprints()
        const next = list.filter((b) => b.id !== id)
        if (next.length === list.length) {
            return { ok: false, error: "not found" }
        }
        const saved = persist(next)
        if (!saved.ok) return saved
        if (getSelectedId() === id) clearSelected()
        // 顺带删除该蓝图的草稿，避免删除后留下孤儿草稿
        removeDraftEntry(id)
        return { ok: true }
    }

    /** 复制蓝图：新 id、部件 uid 全部刷新、名称加“副本” */
    function duplicateBlueprint(id) {
        const src = getBlueprint(id)
        if (!src) return { ok: false, error: "not found" }

        const copy = JSON.parse(JSON.stringify(src))
        copy.id = uid("bp")
        const baseName = sanitizeText(src.name, BLUEPRINT_LIMITS.maxName - 3)
        copy.name = `${baseName} 副本`.slice(0, BLUEPRINT_LIMITS.maxName)
        copy.createdAt = now()
        copy.updatedAt = now()
        copy.parts = (copy.parts || []).map((p) => ({
            ...p,
            uid: uid("part")
        }))
        return saveBlueprint(copy)
    }

    function exportBlueprint(id) {
        const bp = getBlueprint(id)
        if (!bp) return { ok: false, error: "not found" }
        return {
            ok: true,
            json: JSON.stringify(
                {
                    app: "sky-route",
                    kind: "blueprint",
                    schemaVersion: BLUEPRINT_SCHEMA_VERSION,
                    exportedAt: now(),
                    blueprint: bp
                },
                null,
                2
            )
        }
    }

    /**
     * 导入蓝图 JSON。
     * @param {string} text 导出文件内容或裸蓝图 JSON
     * @param {{regenerateId?:boolean}} [options]
     *   默认 id 冲突时重新生成；regenerateId=true 时总是生成新 id。
     */
    function importBlueprint(text, options = {}) {
        let parsed
        try {
            parsed = JSON.parse(text)
        } catch {
            return { ok: false, error: "invalid json" }
        }

        // 兼容导出包格式 { app, kind, blueprint }
        const candidate =
            parsed && parsed.kind === "blueprint" && parsed.blueprint
                ? parsed.blueprint
                : parsed

        let migrated
        try {
            migrated = migrateBlueprint(candidate)
        } catch (e) {
            return { ok: false, error: e.message }
        }

        const r = runValidate(migrated)
        if (!r.ok) return { ok: false, errors: r.errors }

        const bp = r.value
        const existing = listBlueprints()
        const conflict = existing.some((b) => b.id === bp.id)
        if (options.regenerateId || conflict) {
            bp.id = uid("bp")
            bp.parts = (bp.parts || []).map((p) => ({
                ...p,
                uid: uid("part")
            }))
        }
        bp.createdAt = now()
        bp.updatedAt = now()

        return saveBlueprint(bp)
    }

    function getSelectedId() {
        const id = readRaw(selectedKey)
        return id && /^[a-zA-Z0-9_-]{4,64}$/.test(id) ? id : null
    }

    function setSelectedId(id) {
        if (!id) return clearSelected()
        if (!writeRaw(selectedKey, id)) {
            return { ok: false, error: "storage write failed" }
        }
        return { ok: true }
    }

    function clearSelected() {
        removeRaw(selectedKey)
        return { ok: true }
    }

    // ---- 草稿（M63s：按蓝图 id 隔离，避免多蓝图切换互相覆盖） ----

    function readDraftsMap() {
        const raw = readRaw(draftsKey)
        if (!raw) return {}
        try {
            const parsed = JSON.parse(raw)
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
                return parsed
            }
            backupCorrupt(draftsKey, raw)
            return {}
        } catch {
            backupCorrupt(draftsKey, raw)
            return {}
        }
    }

    function writeDraftsMap(map) {
        return writeRaw(draftsKey, JSON.stringify(map))
    }

    /**
     * 一次性迁移旧版单草稿键 sky-route-blueprint-draft-v1。
     * 旧草稿经同一套校验后按其自身 id 归入 map；损坏则备份后移除，
     * 避免每次访问都重复解析。迁移幂等：成功后旧键被删除。
     */
    function migrateLegacyDraft(map) {
        const legacy = readRaw(draftKey)
        if (!legacy) return map

        let migrated = null
        try {
            const r = runValidate(JSON.parse(legacy))
            if (r.ok) migrated = r.value
        } catch {
            migrated = null
        }

        if (migrated && migrated.id) {
            // 新 map 已有同 id 草稿时保留更新的一份，不覆盖
            if (!map[migrated.id]) {
                map[migrated.id] = { blueprint: migrated, savedAt: now() }
            }
        } else {
            backupCorrupt(draftKey, legacy)
        }
        removeRaw(draftKey)
        return map
    }

    /** 读取草稿 map 并惰性完成旧键迁移 */
    function ensureDrafts() {
        const map = readDraftsMap()
        if (readRaw(draftKey)) {
            migrateLegacyDraft(map)
            writeDraftsMap(map)
        }
        return map
    }

    /** 删除指定蓝图的草稿条目；map 空了就移除整个键 */
    function removeDraftEntry(id) {
        if (!id) return
        const map = ensureDrafts()
        if (!map[id]) return
        delete map[id]
        if (Object.keys(map).length === 0) {
            removeRaw(draftsKey)
        } else {
            writeDraftsMap(map)
        }
    }

    /**
     * 保存某份蓝图的草稿（按 blueprint.id 分槽）。
     * @param {object} input 蓝图实例（需含 id）
     */
    function saveDraft(input) {
        const r = runValidate(input)
        if (!r.ok) return { ok: false, errors: r.errors }
        const bp = r.value
        const map = ensureDrafts()
        map[bp.id] = { blueprint: bp, savedAt: now() }
        if (!writeDraftsMap(map)) {
            return { ok: false, error: "storage write failed" }
        }
        return { ok: true, blueprint: bp }
    }

    /**
     * 读取草稿。
     * @param {string} [id] 蓝图 id；传入时只返回该蓝图草稿。
     *   不传时为兼容旧调用，返回最近保存的一份（多蓝图场景请始终传 id）。
     */
    function loadDraft(id) {
        const map = ensureDrafts()
        if (typeof id === "string" && id) {
            const entry = map[id]
            return entry && entry.blueprint ? entry.blueprint : null
        }
        const entries = Object.values(map).filter(
            (e) => e && e.blueprint
        )
        if (entries.length === 0) return null
        entries.sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0))
        return entries[0].blueprint
    }

    /**
     * 清除草稿。
     * @param {string} [id] 传 id 只删该蓝图；不传清空全部草稿（含旧键）。
     */
    function clearDraft(id) {
        if (typeof id === "string" && id) {
            removeDraftEntry(id)
            return { ok: true }
        }
        removeRaw(draftsKey)
        removeRaw(draftKey)
        return { ok: true }
    }

    /**
     * 列出全部草稿元数据（不含完整蓝图），按保存时间倒序。
     * @returns {Array<{id:string,name:string,savedAt:number,partCount:number,updatedAt:number}>}
     */
    function listDrafts() {
        const map = ensureDrafts()
        return Object.keys(map)
            .map((id) => {
                const entry = map[id] || {}
                const bp = entry.blueprint || {}
                return {
                    id,
                    name: bp.name || "未命名蓝图",
                    savedAt: entry.savedAt || 0,
                    partCount: Array.isArray(bp.parts) ? bp.parts.length : 0,
                    updatedAt: bp.updatedAt || 0
                }
            })
            .sort((a, b) => b.savedAt - a.savedAt)
    }

    return {
        listBlueprints,
        getBlueprint,
        saveBlueprint,
        deleteBlueprint,
        duplicateBlueprint,
        exportBlueprint,
        importBlueprint,
        getSelectedId,
        setSelectedId,
        clearSelected,
        saveDraft,
        loadDraft,
        clearDraft,
        listDrafts
    }
}

/**
 * 计算蓝图列表“草稿”角标应显示的 id 集合：
 * 已落盘草稿（listDrafts 元数据）∪ 当前 dirty 但防抖窗口内尚未落盘的蓝图。
 *
 * @param {Array<{id:string}>} draftList listDrafts() 的返回
 * @param {string} [currentId] 当前蓝图 id
 * @param {boolean} [dirty] 当前蓝图是否有未保存修改
 * @returns {string[]}
 */
export function collectDraftBadgeIds(draftList, currentId, dirty) {
    const ids = new Set()
    for (const d of Array.isArray(draftList) ? draftList : []) {
        if (d && typeof d.id === "string" && d.id) ids.add(d.id)
    }
    if (dirty && typeof currentId === "string" && currentId) {
        ids.add(currentId)
    }
    return [...ids]
}
