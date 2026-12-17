/**
 * M63a 蓝图数据层单测（Node 原生 assert，无第三方依赖）。
 *
 * 项目 package.json 未设 type:module（服务端为 CJS），而 src 下是 ESM 语法，
 * 因此读取源码、去掉 Store 的相对 import 后拼成 data URL 加载。
 * 运行：node tests/blueprint.test.mjs
 */
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"
import assert from "node:assert/strict"

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, "..")

const typesSrc = readFileSync(
    join(root, "src/game/editor/BlueprintTypes.js"),
    "utf8"
)
let storeSrc = readFileSync(
    join(root, "src/game/editor/BlueprintStore.js"),
    "utf8"
)
// Types 已在同一模块，移除 Store 的相对 import
storeSrc = storeSrc.replace(
    /^import[\s\S]*?from\s*"\.\/BlueprintTypes\.js"\s*;?/m,
    ""
)

const bundle = `${typesSrc}\n${storeSrc}`
const dataUrl = `data:text/javascript;base64,${Buffer.from(bundle).toString(
    "base64"
)}`
const mod = await import(dataUrl)
const {
    validateBlueprint,
    createBlankBlueprint,
    migrateBlueprint,
    createBlueprintStore,
    collectDraftBadgeIds,
    COLOR_KEYS,
    isValidHexColor,
    normalizeHexColor
} = mod

let passed = 0
function ok(name, cond) {
    assert.ok(cond, name)
    passed++
    console.log(`  ✓ ${name}`)
}

function memStorage() {
    const m = new Map()
    return {
        getItem: (k) => (m.has(k) ? m.get(k) : null),
        setItem: (k, v) => m.set(k, String(v)),
        removeItem: (k) => m.delete(k),
        _keys: () => [...m.keys()]
    }
}

let seq = 0
const uid = (p) => `${p}_${++seq}`
let clock = Date.now()
const now = () => (clock += 10)

console.log("BlueprintTypes")

const blank = createBlankBlueprint("falcon")
ok("空白蓝图结构正确",
    blank.schemaVersion === 1 &&
    Array.isArray(blank.parts) &&
    blank.parts.length === 0 &&
    blank.baseAircraftId === "falcon" &&
    /^bp_/.test(blank.id))

const valid = validateBlueprint(blank)
ok("空白蓝图校验通过", valid.ok === true)

const dirtyName = validateBlueprint({
    ...blank,
    name: "a\x00b" + "x".repeat(20)
})
ok("昵称式名称去控制字符并截断到 12",
    dirtyName.ok && dirtyName.value.name === "ab" + "x".repeat(10))

const badTransform = validateBlueprint({
    ...blank,
    parts: [{
        uid: "part_1",
        templateId: "wing.main",
        transform: {
            position: [999, -999, 0],
            rotation: [0, 0, 0],
            scale: [0, 99, 1]
        }
    }]
})
ok("越界变换被钳制且产生 warning",
    badTransform.ok &&
    badTransform.value.parts[0].transform.position[0] === 100 &&
    badTransform.value.parts[0].transform.position[1] === -100 &&
    badTransform.value.parts[0].transform.scale[0] === 0.1 &&
    badTransform.value.parts[0].transform.scale[1] === 5 &&
    badTransform.warnings.length > 0)

const nonNum = validateBlueprint({
    ...blank,
    parts: [{
        uid: "part_1",
        templateId: "wing.main",
        transform: { position: ["x", 0, 0] }
    }]
})
ok("非数字变换报错", nonNum.ok === false && nonNum.errors.length > 0)

const badColor = validateBlueprint({
    ...blank,
    colors: { side: "red", back: "#000000", bogus: "#fff" }
})
ok("非法颜色剔除、合法颜色保留",
    badColor.ok &&
    badColor.value.colors.side === undefined &&
    badColor.value.colors.back === "#000000" &&
    badColor.value.colors.bogus === undefined &&
    badColor.warnings.length >= 2)

const unknownTpl = validateBlueprint(
    {
        ...blank,
        parts: [{ uid: "part_1", templateId: "evil.tpl" }]
    },
    { knownTemplateIds: ["wing.main"] }
)
ok("未知模板在白名单模式下报错",
    unknownTpl.ok === false && /templateId/.test(unknownTpl.errors[0]))

const knownTpl = validateBlueprint(
    {
        ...blank,
        parts: [{ uid: "part_1", templateId: "wing.main" }]
    },
    { knownTemplateIds: ["wing.main"] }
)
ok("白名单内模板通过", knownTpl.ok === true)

const tooMany = validateBlueprint({
    ...blank,
    parts: Array.from({ length: 65 }, (_, i) => ({
        uid: `part_${i}`,
        templateId: "wing.main"
    }))
})
ok("部件超过 64 报错", tooMany.ok === false)

const protoPayload = JSON.parse(
    '{"__proto__":{"polluted":1},"parts":[],"name":"x"}'
)
const protoResult = validateBlueprint(protoPayload)
ok("原型污染不进入重建对象",
    protoResult.ok &&
    Object.prototype.polluted === undefined &&
    !Object.prototype.hasOwnProperty.call(protoResult.value, "__proto__"))

const missingUid = validateBlueprint({
    ...blank,
    parts: [{ templateId: "wing.main" }]
})
ok("缺失 uid 自动补全并告警",
    missingUid.ok &&
    /^part_/.test(missingUid.value.parts[0].uid) &&
    missingUid.warnings.length > 0)

ok("颜色键与 Livery 对齐",
    COLOR_KEYS.join(",") ===
        "side,back,belly,stripe,wingRoot,wingTip")

console.log("migrateBlueprint")
ok("字符串 JSON 可迁移",
    migrateBlueprint(JSON.stringify({ name: "x" })).schemaVersion === 1)
ok("v1 原样返回", migrateBlueprint({ schemaVersion: 1 }).schemaVersion === 1)
assert.throws(() => migrateBlueprint({ schemaVersion: 99 }), /不支持/)
assert.throws(() => migrateBlueprint("not json"), SyntaxError)
passed += 4

console.log("BlueprintStore")

const store = createBlueprintStore({
    storage: memStorage(),
    now,
    uid
})

ok("空列表", store.listBlueprints().length === 0)

const saved = store.saveBlueprint(createBlankBlueprint("falcon"))
ok("保存成功", saved.ok && saved.blueprint.id)
const id = saved.blueprint.id
ok("可按 id 读取", store.getBlueprint(id)?.name === "未命名蓝图")

const firstUpdated = saved.blueprint.updatedAt
clock += 100000
const updated = store.saveBlueprint({
    ...saved.blueprint,
    name: "改个名"
})
ok("更新保留 createdAt 并刷新 updatedAt",
    updated.ok &&
    updated.blueprint.createdAt === saved.blueprint.createdAt &&
    updated.blueprint.updatedAt > firstUpdated &&
    updated.blueprint.name === "改个名")

const limitStore = createBlueprintStore({
    storage: memStorage(),
    now,
    uid,
    maxBlueprints: 2
})
ok("上限内第一份可存", limitStore.saveBlueprint(createBlankBlueprint("falcon")).ok)
ok("上限内第二份可存", limitStore.saveBlueprint(createBlankBlueprint("swift")).ok)
const third = limitStore.saveBlueprint(createBlankBlueprint("bulwark"))
ok("超过上限拒绝", third.ok === false && /limit/.test(third.error))

const corruptStorage = memStorage()
corruptStorage.setItem("sky-route-blueprints-v1", "{not json")
const corruptStore = createBlueprintStore({ storage: corruptStorage, now, uid })
ok("损坏 JSON 返回空列表且备份",
    corruptStore.listBlueprints().length === 0 &&
    corruptStorage._keys().some((k) => k.includes("corrupt-")))

const dup = store.duplicateBlueprint(id)
ok("复制生成新 id、部件 uid 刷新、名称带副本",
    dup.ok &&
    dup.blueprint.id !== id &&
    dup.blueprint.name.endsWith("副本") &&
    dup.blueprint.name.length <= 12)

const exported = store.exportBlueprint(id)
ok("导出为包含 blueprint 的 JSON",
    exported.ok &&
    JSON.parse(exported.json).kind === "blueprint")

const importStore = createBlueprintStore({ storage: memStorage(), now, uid })
const imported = importStore.importBlueprint(exported.json)
ok("导入往返成功",
    imported.ok &&
    imported.blueprint.name === "改个名" &&
    imported.blueprint.baseAircraftId === "falcon")

const conflict = importStore.importBlueprint(exported.json)
ok("同 id 重复导入自动换 id",
    conflict.ok && conflict.blueprint.id !== id)

ok("非法 JSON 导入报错",
    importStore.importBlueprint("xxx").ok === false)

const draft = store.saveDraft(createBlankBlueprint("phantom"))
ok("草稿保存", draft.ok)
ok("草稿读取", store.loadDraft()?.baseAircraftId === "phantom")
store.clearDraft()
ok("草稿清除", store.loadDraft() === null)

// ---- M63s 草稿按蓝图 id 隔离 ----
const dStore = createBlueprintStore({ storage: memStorage(), now, uid })
const da = dStore.saveDraft(createBlankBlueprint("falcon"))
const db = dStore.saveDraft(createBlankBlueprint("swift"))
ok("两份草稿分别保存", da.ok && db.ok && da.blueprint.id !== db.blueprint.id)
ok("按 id 读取 A", dStore.loadDraft(da.blueprint.id)?.baseAircraftId === "falcon")
ok("按 id 读取 B", dStore.loadDraft(db.blueprint.id)?.baseAircraftId === "swift")
ok("无参兼容返回最近一份(B)", dStore.loadDraft()?.id === db.blueprint.id)

dStore.saveDraft({ ...da.blueprint, name: "A2" })
ok("更新 A 后无参返回最近的 A", dStore.loadDraft()?.name === "A2")

dStore.clearDraft(da.blueprint.id)
ok("按 id 清除 A 不影响 B",
    dStore.loadDraft(da.blueprint.id) === null &&
    !!dStore.loadDraft(db.blueprint.id))

const draftList = dStore.listDrafts()
ok("listDrafts 仅 B 且含元数据",
    draftList.length === 1 &&
    draftList[0].id === db.blueprint.id &&
    typeof draftList[0].partCount === "number" &&
    typeof draftList[0].savedAt === "number")

dStore.clearDraft()
ok("无参清空全部草稿",
    dStore.listDrafts().length === 0 && dStore.loadDraft() === null)

// 删除蓝图连带清除其草稿
const delStore = createBlueprintStore({ storage: memStorage(), now, uid })
const savedBp = delStore.saveBlueprint(createBlankBlueprint("falcon"))
const delId = savedBp.blueprint.id
delStore.saveDraft({ ...savedBp.blueprint, name: "未保存改动" })
ok("删除前存在草稿", !!delStore.loadDraft(delId))
delStore.deleteBlueprint(delId)
ok("删除蓝图连带清除草稿", delStore.loadDraft(delId) === null)

// 旧版单草稿键一次性迁移
const migStorage = memStorage()
const legacyBp = createBlankBlueprint("phantom")
migStorage.setItem(
    "sky-route-blueprint-draft-v1",
    JSON.stringify(legacyBp)
)
const migStore = createBlueprintStore({ storage: migStorage, now, uid })
const migrated = migStore.loadDraft(legacyBp.id)
ok("旧单草稿迁移到按 id map",
    !!migrated && migrated.baseAircraftId === "phantom")
ok("迁移后旧键被移除",
    migStorage.getItem("sky-route-blueprint-draft-v1") === null)
ok("迁移后可按 id 读取", migStore.loadDraft(legacyBp.id)?.id === legacyBp.id)
const migStore2 = createBlueprintStore({ storage: migStorage, now, uid })
ok("迁移幂等（重复创建不报错、不丢草稿）",
    !!migStore2.loadDraft(legacyBp.id))

// 损坏旧键：备份后移除，不抛错
const badStorage = memStorage()
badStorage.setItem("sky-route-blueprint-draft-v1", "{not-json")
const badStore = createBlueprintStore({ storage: badStorage, now, uid })
ok("损坏旧草稿读取返回 null 且不抛错",
    badStore.loadDraft("any-id") === null)
ok("损坏旧键已备份",
    badStorage._keys().some((k) =>
        k.startsWith("sky-route-blueprint-draft-v1-corrupt-")
    ))

// 列表“草稿”角标 id 合并：已落盘草稿 ∪ dirty 当前蓝图
ok("角标：仅已落盘草稿",
    JSON.stringify(
        collectDraftBadgeIds([{ id: "a" }, { id: "b" }], null, false)
    ) === JSON.stringify(["a", "b"]))
ok("角标：dirty 当前蓝图乐观加入",
    JSON.stringify(collectDraftBadgeIds([{ id: "a" }], "c", true)) ===
        JSON.stringify(["a", "c"]))
ok("角标：非 dirty 不加入当前蓝图",
    collectDraftBadgeIds([{ id: "a" }], "c", false).length === 1)
ok("角标：当前 id 已在草稿中不重复",
    collectDraftBadgeIds([{ id: "a" }], "a", true).length === 1)
ok("角标：空/非法输入安全兜底",
    collectDraftBadgeIds(undefined, null, false).length === 0 &&
        collectDraftBadgeIds(null, "x", true).length === 1)

store.setSelectedId(id)
ok("选中 id 存取", store.getSelectedId() === id)
store.clearSelected()
ok("选中清除", store.getSelectedId() === null)

const deleted = store.deleteBlueprint(id)
ok("删除成功", deleted.ok && store.getBlueprint(id) === null)
ok("删除不存在返回错误", store.deleteBlueprint(id).ok === false)

// ---- 颜色校验原子（决策85：供 Controller setPartColor/setBaseColor 写入前预检）----
ok("isValidHexColor 接受 #rrggbb（大写与首尾空白）",
    isValidHexColor("#aabbcc") &&
        isValidHexColor("#AABBCC") &&
        isValidHexColor("  #112233 "))
ok("isValidHexColor 拒绝简写/命名色/非十六进制/空值/非字符串",
    !isValidHexColor("#abc") &&
        !isValidHexColor("red") &&
        !isValidHexColor("#gggggg") &&
        !isValidHexColor("") &&
        !isValidHexColor(null) &&
        !isValidHexColor(123))
ok("normalizeHexColor trim 并转小写，非法返回 null",
    normalizeHexColor("  #AABBCC ") === "#aabbcc" &&
        normalizeHexColor("red") === null &&
        normalizeHexColor("") === null)

const colorBp = createBlankBlueprint("falcon")
colorBp.colors = { side: "  #AABBCC ", unknown: "#123456" }
const colorRes = validateBlueprint(colorBp)
ok("validateBlueprint 规范化合法基色并忽略未知键（重构后行为不变）",
    colorRes.ok &&
        colorRes.value.colors.side === "#aabbcc" &&
        !Object.prototype.hasOwnProperty.call(colorRes.value.colors, "unknown"))

// ---- BlueprintFile 文件名清洗（决策83：机库卡片导出共用）----
const fileSrc = readFileSync(
    join(root, "src/game/editor/BlueprintFile.js"),
    "utf8"
)
const fileMod = await import(
    `data:text/javascript;base64,${Buffer.from(fileSrc).toString("base64")}`
)
const { safeBlueprintFileName } = fileMod

ok("文件名清洗：非法字符全部替换为下划线",
    !/[\\/:*?"<>|]/.test(safeBlueprintFileName('a/b\\c:d*?<>|')) &&
        safeBlueprintFileName('a/b\\c:d*?<>|').startsWith("a_b_c_d"))
ok("文件名清洗：折叠连续空白并去除首尾空白",
    safeBlueprintFileName("  未命名   蓝图 ") === "未命名 蓝图")
ok("文件名清洗：换行/制表符等控制字符替换为下划线",
    safeBlueprintFileName("a\nb\tc") === "a_b_c")
ok("文件名清洗：超长截断到 60 字符",
    safeBlueprintFileName("a".repeat(100)).length === 60)
ok("文件名清洗：空名或纯空白回退 blueprint",
    safeBlueprintFileName("") === "blueprint" &&
        safeBlueprintFileName("   ") === "blueprint")
ok("文件名清洗：仅控制字符时保留为下划线占位",
    safeBlueprintFileName("\n\t") === "__")
ok("文件名清洗：保留中文、连字符与下划线",
    safeBlueprintFileName("猎鹰-01_副本") === "猎鹰-01_副本")

console.log(`\n全部通过：${passed} 项`)
