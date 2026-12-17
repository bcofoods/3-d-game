/**
 * M63a 蓝图数据模型与校验（纯逻辑，不依赖 DOM / localStorage / 网络）。
 *
 * 设计原则：
 * - 服务端存原文、前端输出转义的分层同样适用于蓝图：这里只做长度 / 范围 / 白名单清洗，
 *   不做 HTML 转义（渲染层负责）。
 * - 导入 JSON 时按白名单逐字段重建，禁止深合并，避免原型污染。
 * - 可修复问题（缺 uid、缺 transform、非法颜色等）清洗后写入 warnings；
 *   不可修复问题（类型错误、未知模板、部件超限）写入 errors 并令 ok=false。
 */

export const BLUEPRINT_SCHEMA_VERSION = 1

export const BLUEPRINT_LIMITS = {
    maxParts: 64,
    maxName: 12,
    maxBytes: 32 * 1024, // 单份蓝图序列化上限
    maxBlueprints: 20,
    maxParams: 16,
    maxBaseId: 32
}

/** 与 src/game/Livery.js 的 EDITABLE_FIELDS 对齐（机身/机背/机腹/饰条/翼根/翼尖） */
export const COLOR_KEYS = [
    "side",
    "back",
    "belly",
    "stripe",
    "wingRoot",
    "wingTip"
]

export const TRANSFORM_LIMITS = {
    position: 100,
    rotation: 360,
    scaleMin: 0.1,
    scaleMax: 5
}

const HEX_RE = /^#[0-9a-fA-F]{6}$/

/**
 * 是否为合法的 6 位十六进制颜色（#rrggbb；允许首尾空白，大小写不敏感）。
 * 供 EditorController 在写入部件色 / 基色前预检；validateBlueprint 内部同口径复用。
 */
export function isValidHexColor(value) {
    return typeof value === "string" && HEX_RE.test(value.trim())
}

/** 规范化为小写 #rrggbb（去首尾空白）；非法或空值返回 null。 */
export function normalizeHexColor(value) {
    return isValidHexColor(value) ? value.trim().toLowerCase() : null
}

const UID_RE = /^[a-zA-Z0-9_-]{4,64}$/
const BLUEPRINT_ID_RE = /^[a-zA-Z0-9_-]{4,64}$/
const TEMPLATE_ID_RE = /^[a-z][a-z0-9.]{1,40}$/
const PARAM_KEY_RE = /^[a-zA-Z][a-zA-Z0-9_]{0,31}$/
const STAT_KEYS = ["speed", "agility", "firepower", "armor"]

/** 去除 C0/DEL 控制字符、首尾空白并截断（与服务端 cleanText 同口径） */
export function sanitizeText(value, max) {
    if (value == null) return ""
    return String(value)
        .replace(/[\u0000-\u001f\u007f]/g, "")
        .trim()
        .slice(0, max)
}

/** 生成实例 / 蓝图 ID；优先使用 crypto.randomUUID，旧环境回退随机串 */
export function createUid(prefix = "id") {
    const rand =
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
            ? crypto.randomUUID().replace(/-/g, "")
            : `${Date.now().toString(36)}${Math.random()
                  .toString(36)
                  .slice(2, 10)}`
    return `${prefix}_${rand}`.slice(0, 64)
}

function finiteNumber(v) {
    return typeof v === "number" && Number.isFinite(v)
}

function clamp(v, min, max) {
    return Math.min(max, Math.max(min, v))
}

export function isPlainObject(v) {
    return (
        v !== null &&
        typeof v === "object" &&
        !Array.isArray(v) &&
        Object.getPrototypeOf(v) === Object.prototype
    )
}

/**
 * 把任意输入规范化为合法 Transform；非法数值记入 errors，越界钳制并记 warning。
 * 不修改入参。
 */
function normalizeTransform(input, errors, warnings, path) {
    const src = isPlainObject(input) ? input : {}
    const out = {
        position: [0, 0, 0],
        rotation: [0, 0, 0],
        scale: [1, 1, 1]
    }

    const axes = [
        ["position", TRANSFORM_LIMITS.position, 0],
        ["rotation", TRANSFORM_LIMITS.rotation, 0],
        ["scale", null, 1]
    ]

    for (const [key, bound, fallback] of axes) {
        const raw = Array.isArray(src[key]) ? src[key] : []
        for (let i = 0; i < 3; i++) {
            const v = raw[i]
            if (v === undefined || v === null || v === "") {
                out[key][i] = fallback
                continue
            }
            if (!finiteNumber(v)) {
                errors.push(`${path}.${key}[${i}] 必须是数字`)
                out[key][i] = fallback
                continue
            }
            if (key === "scale") {
                const clamped = clamp(v, TRANSFORM_LIMITS.scaleMin, TRANSFORM_LIMITS.scaleMax)
                if (clamped !== v) {
                    warnings.push(`${path}.${key}[${i}] 已钳制到允许范围`)
                }
                out[key][i] = clamped
            } else {
                const clamped = clamp(v, -bound, bound)
                if (clamped !== v) {
                    warnings.push(`${path}.${key}[${i}] 已钳制到允许范围`)
                }
                out[key][i] = clamped
            }
        }
    }
    return out
}

function normalizeColors(input, warnings) {
    const out = {}
    if (!isPlainObject(input)) return out
    for (const key of Object.keys(input)) {
        if (!COLOR_KEYS.includes(key)) {
            warnings.push(`未知颜色字段 ${key}，已忽略`)
            continue
        }
        const v = input[key]
        if (v == null || v === "") continue
        const normalized = normalizeHexColor(v)
        if (normalized) {
            out[key] = normalized
        } else {
            warnings.push(`颜色 ${key} 非法，已忽略`)
        }
    }
    return out
}

function normalizeParams(input, warnings) {
    const out = {}
    if (!isPlainObject(input)) return out
    const keys = Object.keys(input).slice(0, BLUEPRINT_LIMITS.maxParams)
    for (const key of keys) {
        if (!PARAM_KEY_RE.test(key)) {
            warnings.push(`参数键 ${key} 非法，已忽略`)
            continue
        }
        const v = input[key]
        if (
            typeof v === "string" ||
            typeof v === "number" ||
            typeof v === "boolean"
        ) {
            if (typeof v === "number" && !Number.isFinite(v)) {
                warnings.push(`参数 ${key} 非有限数字，已忽略`)
                continue
            }
            out[key] = v
        } else {
            warnings.push(`参数 ${key} 类型不支持，已忽略`)
        }
    }
    return out
}

function normalizeStats(input, warnings) {
    const out = {}
    if (!isPlainObject(input)) return out
    for (const key of STAT_KEYS) {
        const v = input[key]
        if (v === undefined || v === null || v === "") continue
        if (!finiteNumber(v)) {
            warnings.push(`性能项 ${key} 非数字，已忽略`)
            continue
        }
        out[key] = clamp(Math.round(v), 0, 100)
    }
    return out
}

/**
 * 创建空白蓝图。
 * @param {string} [baseAircraftId] 参考机型 id
 */
export function createBlankBlueprint(baseAircraftId = "falcon") {
    const now = Date.now()
    return {
        schemaVersion: BLUEPRINT_SCHEMA_VERSION,
        id: createUid("bp"),
        name: "未命名蓝图",
        baseAircraftId:
            typeof baseAircraftId === "string" &&
            baseAircraftId.length <= BLUEPRINT_LIMITS.maxBaseId
                ? baseAircraftId
                : "falcon",
        parts: [],
        colors: {},
        statsOverride: {},
        createdAt: now,
        updatedAt: now
    }
}

/**
 * 校验并清洗蓝图。
 *
 * @param {any} input 待校验对象（通常来自 JSON.parse 或表单）
 * @param {{knownTemplateIds?: string[], uidFactory?: () => string}} [options]
 *   - knownTemplateIds：部件模板白名单；M63a 阶段 PartLibrary 尚未接入，
 *     不传则只校验 templateId 格式，M63b 接入后传入完整白名单。
 * @returns {{ok:boolean, value:object|null, errors:string[], warnings:string[]}}
 */
export function validateBlueprint(input, options = {}) {
    const errors = []
    const warnings = []

    if (!isPlainObject(input)) {
        return {
            ok: false,
            value: null,
            errors: ["蓝图必须是对象"],
            warnings
        }
    }

    const uidFactory =
        typeof options.uidFactory === "function" ? options.uidFactory : createUid
    const knownIds = Array.isArray(options.knownTemplateIds)
        ? new Set(options.knownTemplateIds)
        : null

    // id：缺失 / 非法时重新生成（可修复）
    let id = typeof input.id === "string" ? input.id : ""
    if (!BLUEPRINT_ID_RE.test(id)) {
        id = uidFactory("bp")
        warnings.push("蓝图 id 缺失或非法，已重新生成")
    }

    const name = sanitizeText(input.name, BLUEPRINT_LIMITS.maxName) || "未命名蓝图"

    let baseAircraftId =
        typeof input.baseAircraftId === "string"
            ? input.baseAircraftId.trim()
            : ""
    if (
        !baseAircraftId ||
        baseAircraftId.length > BLUEPRINT_LIMITS.maxBaseId
    ) {
        baseAircraftId = "falcon"
        warnings.push("参考机型非法，已回退为 falcon")
    }

    // parts
    if (!Array.isArray(input.parts)) {
        errors.push("parts 必须是数组")
    } else if (input.parts.length > BLUEPRINT_LIMITS.maxParts) {
        errors.push(
            `部件数量超过上限 ${BLUEPRINT_LIMITS.maxParts}（当前 ${input.parts.length}）`
        )
    }

    const parts = []
    if (Array.isArray(input.parts)) {
        input.parts.slice(0, BLUEPRINT_LIMITS.maxParts).forEach((raw, i) => {
            const path = `parts[${i}]`
            if (!isPlainObject(raw)) {
                errors.push(`${path} 必须是对象`)
                return
            }

            let uid = typeof raw.uid === "string" ? raw.uid : ""
            if (!UID_RE.test(uid)) {
                uid = uidFactory("part")
                warnings.push(`${path}.uid 缺失或非法，已重新生成`)
            }

            const templateId =
                typeof raw.templateId === "string" ? raw.templateId : ""
            if (!TEMPLATE_ID_RE.test(templateId)) {
                errors.push(`${path}.templateId 非法`)
                return
            }
            if (knownIds && !knownIds.has(templateId)) {
                errors.push(`${path}.templateId 不在部件库中：${templateId}`)
                return
            }

            const part = {
                uid,
                templateId,
                transform: normalizeTransform(
                    raw.transform,
                    errors,
                    warnings,
                    path
                ),
                params: normalizeParams(raw.params, warnings),
                visible: raw.visible !== false
            }

            if (
                typeof raw.colorOverride === "string" &&
                raw.colorOverride.trim()
            ) {
                const normalizedColor = normalizeHexColor(raw.colorOverride)
                if (normalizedColor) {
                    part.colorOverride = normalizedColor
                } else {
                    warnings.push(`${path}.colorOverride 非法，已忽略`)
                }
            }

            parts.push(part)
        })
    }

    const colors = normalizeColors(input.colors, warnings)
    const statsOverride = normalizeStats(input.statsOverride, warnings)

    const nowFn =
        typeof options.now === "function" ? options.now : Date.now
    const now = nowFn()
    const createdAt = finiteNumber(input.createdAt)
        ? input.createdAt
        : now
    const updatedAt = finiteNumber(input.updatedAt)
        ? input.updatedAt
        : now

    if (errors.length) {
        return { ok: false, value: null, errors, warnings }
    }

    const value = {
        schemaVersion: BLUEPRINT_SCHEMA_VERSION,
        id,
        name,
        baseAircraftId,
        parts,
        colors,
        statsOverride,
        createdAt,
        updatedAt
    }
    return { ok: true, value, errors, warnings }
}

/**
 * 解析并迁移蓝图。接受 JSON 字符串或已解析对象。
 * 当前只有 v1；更高版本直接抛错，避免旧代码误读新格式。
 * @returns {object} 迁移后的原始对象（尚未 validate）
 */
export function migrateBlueprint(raw) {
    let data = raw
    if (typeof raw === "string") {
        data = JSON.parse(raw)
    }
    if (!isPlainObject(data)) {
        throw new Error("蓝图必须是对象")
    }
    const version = data.schemaVersion
    if (version === undefined || version === null) {
        // 早期无版本字段，按 v1 处理
        return { ...data, schemaVersion: BLUEPRINT_SCHEMA_VERSION }
    }
    if (version === BLUEPRINT_SCHEMA_VERSION) {
        return data
    }
    if (typeof version === "number" && version > BLUEPRINT_SCHEMA_VERSION) {
        throw new Error(`不支持的蓝图版本：v${version}`)
    }
    throw new Error(`无法识别的蓝图版本：${String(version)}`)
}
