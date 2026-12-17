/**
 * M63b 部件库 + 不可变操作原子单测（Node 原生 assert，无第三方依赖）。
 *
 * 运行：node tests/editor-logic.test.mjs
 * 加载方式同 blueprint.test.mjs：package.json 无 type:module，
 * 读取 ESM 源码、移除相对 import 后拼成 data URL。
 */
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"
import assert from "node:assert/strict"

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, "..")

function readSrc(rel) {
    return readFileSync(join(root, rel), "utf8")
}

const typesSrc = readSrc("src/game/editor/BlueprintTypes.js")
let libSrc = readSrc("src/game/editor/PartLibrary.js")
libSrc = libSrc.replace(
    /^import[\s\S]*?from\s*"\.\/BlueprintTypes\.js"\s*;?/m,
    ""
)
let opsSrc = readSrc("src/game/editor/EditorOps.js")
opsSrc = opsSrc.replace(
    /^import[\s\S]*?from\s*"\.\/BlueprintTypes\.js"\s*;?/m,
    ""
)
const controllerSrc = readSrc("src/game/editor/EditorController.js")
// Controller 会 import Types / PartLibrary / EditorOps；拼接成同一模块时全部移除，
// 这些符号都由上面的源码在同一作用域提供。
const controllerClean = controllerSrc.replace(
    /^import[\s\S]*?from\s*"\.\/[^"]+\.js"\s*;?/gm,
    ""
)

const bundle = [typesSrc, libSrc, opsSrc, controllerClean].join("\n")
const dataUrl = `data:text/javascript;base64,${Buffer.from(bundle).toString(
    "base64"
)}`
const mod = await import(dataUrl)
const {
    COLOR_KEYS,
    listPartTemplates,
    getPartTemplate,
    listTemplateIds,
    listCategories,
    listRequiredGroups,
    createPartInstance,
    validatePartParams,
    findMissingRequired,
    findPartIndex,
    insertPartAt,
    removePartAt,
    duplicatePartAt,
    movePart,
    movePartTo,
    patchPart,
    selectAfterRemoval,
    createInitialEditorState
} = mod

let passed = 0
function ok(name, cond) {
    assert.ok(cond, name)
    passed++
    console.log(`  ✓ ${name}`)
}

const TEMPLATE_ID_RE = /^[a-z][a-z0-9.]{1,40}$/
const VALID_CATEGORIES = new Set([
    "fuselage",
    "wing",
    "tail",
    "engine",
    "gear",
    "cockpit",
    "store",
    "other"
])

console.log("PartLibrary")

const templates = listPartTemplates()
ok("模板非空且 id 唯一",
    templates.length >= 10 &&
    new Set(templates.map((t) => t.id)).size === templates.length)

ok("所有模板 id 合法、分类合法、默认变换三轴合法",
    templates.every((t) => {
        if (!TEMPLATE_ID_RE.test(t.id)) return false
        if (!VALID_CATEGORIES.has(t.category)) return false
        const tr = t.defaultTransform
        const vecOk = (v) =>
            Array.isArray(v) &&
            v.length === 3 &&
            v.every((n) => typeof n === "number" && Number.isFinite(n))
        return vecOk(tr.position) && vecOk(tr.rotation) && vecOk(tr.scale)
    }))

ok("builtin 模板至少声明 builder 或 geometryKey(s)",
    templates.every((t) => {
        if (t.source.kind !== "builtin") return false
        return Boolean(
            t.source.builder ||
                t.source.geometryKey ||
                (Array.isArray(t.source.geometryKeys) &&
                    t.source.geometryKeys.length)
        )
    }))

ok("colorSlot 若声明必须在 Livery 颜色键内",
    templates.every(
        (t) => !t.colorSlot || COLOR_KEYS.includes(t.colorSlot)
    ))

ok("分类与必需组导出正确",
    listCategories().length === 8 &&
    listRequiredGroups().map((g) => g.id).join(",") ===
        "fuselage,wing,engine,gear,cockpit")

ok("listTemplateIds 与 getPartTemplate 一致且返回副本",
    listTemplateIds().includes("fuselage.std") &&
    getPartTemplate("fuselage.std").name === "标准机身" &&
    getPartTemplate("not.exist") === undefined)

const tpl = getPartTemplate("fuselage.std")
tpl.defaultTransform.position[0] = 999
ok("getPartTemplate 返回深拷贝，不污染注册表",
    getPartTemplate("fuselage.std").defaultTransform.position[0] === 0)

ok("未知模板创建实例失败",
    createPartInstance("nope.x").ok === false)

const inst = createPartInstance("fuselage.std", {
    uidFactory: () => "part_fixed"
})
ok("合法实例含 uid/变换/空参数/可见",
    inst.ok &&
        inst.part.uid === "part_fixed" &&
        inst.part.templateId === "fuselage.std" &&
        Array.isArray(inst.part.transform.position) &&
        inst.part.params &&
        inst.part.visible === true)

const inst2 = createPartInstance("fuselage.std")
inst2.part.transform.position[0] = 5
ok("实例变换与模板默认值隔离",
    getPartTemplate("fuselage.std").defaultTransform.position[0] === 0)

console.log("PartLibrary 参数校验")

const fakeTemplate = {
    id: "test.param",
    params: [
        { key: "span", type: "number", min: 1, max: 10, default: 3 },
        {
            key: "mode",
            type: "select",
            options: [
                { value: "a", label: "A" },
                { value: "b", label: "B" }
            ],
            default: "a"
        },
        { key: "on", type: "boolean", default: false }
    ]
}

const numClamp = validatePartParams(fakeTemplate, { span: 99 })
ok("数字参数越界钳制到 max",
    numClamp.ok && numClamp.value.span === 10)
const numLow = validatePartParams(fakeTemplate, { span: -5 })
ok("数字参数低于 min 钳制", numLow.value.span === 1)
const numBad = validatePartParams(fakeTemplate, { span: "x" })
ok("非数字参数报错", numBad.ok === false && numBad.errors.length > 0)

const selOk = validatePartParams(fakeTemplate, { mode: "b" })
ok("select 合法值通过", selOk.ok && selOk.value.mode === "b")
const selBad = validatePartParams(fakeTemplate, { mode: "c" })
ok("select 非法值报错", selBad.ok === false)

const boolTrue = validatePartParams(fakeTemplate, { on: "true" })
const boolFalse = validatePartParams(fakeTemplate, { on: "false" })
ok("boolean 字符串严格转换",
    boolTrue.value.on === true && boolFalse.value.on === false)

const unknownParam = validatePartParams(fakeTemplate, { hack: 1 })
ok("模板未定义的参数报错",
    unknownParam.ok === false && /hack/.test(unknownParam.errors[0]))

const emptyParams = validatePartParams(getPartTemplate("fuselage.std"), {
    span: 1
})
ok("当前无参数模板拒绝任何参数", emptyParams.ok === false)

console.log("PartLibrary 必需件检查")

ok("空蓝图缺失全部必需组",
    findMissingRequired({ parts: [] }).length === 5)

const fus = createPartInstance("fuselage.std").part
const missingAfterFus = findMissingRequired({ parts: [fus] }).map(
    (g) => g.id
)
ok("加入机身後缺其余四组",
    missingAfterFus.join(",") === "wing,engine,gear,cockpit")

const hiddenFus = { ...fus, visible: false }
ok("隐藏的必需件不计入满足",
    findMissingRequired({ parts: [hiddenFus] }).length === 5)

const gear = createPartInstance("gear.main").part
const withGear = findMissingRequired({ parts: [fus, gear] }).map((g) => g.id)
ok("起落架组只要有一个可见实例即满足",
    !withGear.includes("gear") && withGear.includes("wing"))

console.log("EditorOps 数组原子")

let parts = []
parts = insertPartAt(parts, { uid: "a" })
ok("insertPartAt 默认追加", parts.length === 1 && parts[0].uid === "a")
parts = insertPartAt(parts, { uid: "b" }, 0)
ok("insertPartAt 指定下标插入",
    parts.map((p) => p.uid).join(",") === "b,a")
const beforeLen = parts.length
insertPartAt(parts, { uid: "c" }, 99)
ok("越界下标钳制到末尾且不改原数组",
    parts.length === beforeLen)

const removed = removePartAt([{ uid: "a" }, { uid: "b" }], 0)
ok("removePartAt 返回被删项与剩余数组",
    removed.removed.uid === "a" &&
        removed.parts.map((p) => p.uid).join(",") === "b")
ok("removePartAt 越界安全",
    removePartAt([], 0).removed === null)

const srcForDup = [
    { uid: "a", transform: { position: [1, 0, 0] }, params: { x: 1 } }
]
const dup = duplicatePartAt(srcForDup, 0, "b")
ok("duplicatePartAt 深拷贝、新 uid、插到其后",
    dup.copy.uid === "b" &&
        dup.index === 1 &&
        dup.parts.map((p) => p.uid).join(",") === "a,b")
dup.copy.transform.position[0] = 9
ok("复制体与原对象隔离", srcForDup[0].transform.position[0] === 1)

const arr = [{ uid: "a" }, { uid: "b" }, { uid: "c" }]
ok("movePart 上移/下移",
    movePart(arr, "a", 1).map((p) => p.uid).join(",") === "b,a,c" &&
        movePart(arr, "c", -1).map((p) => p.uid).join(",") === "a,c,b")
ok("movePart 越界或未找到返回原引用",
    movePart(arr, "a", -1) === arr && movePart(arr, "zzz", 1) === arr)

ok("movePartTo 移动到最终下标",
    movePartTo(arr, "a", 2).map((p) => p.uid).join(",") === "b,c,a" &&
        movePartTo(arr, "c", 0).map((p) => p.uid).join(",") === "c,a,b")
ok("movePartTo 原位返回原引用", movePartTo(arr, "b", 1) === arr)

const patchSrc = [
    {
        uid: "a",
        transform: {
            position: [0, 0, 0],
            rotation: [0, 0, 0],
            scale: [1, 1, 1]
        },
        params: { x: 1 },
        visible: true
    }
]
const patched = patchPart(patchSrc, "a", {
    transform: { position: [5] },
    params: { y: 2 },
    visible: false
})
ok("patchPart 变换按分量合并、参数深合并、显隐覆盖",
    patched[0].transform.position[0] === 5 &&
        patched[0].transform.position[1] === 0 &&
        patched[0].params.x === 1 &&
        patched[0].params.y === 2 &&
        patched[0].visible === false)
ok("patchPart 不修改原数组",
    patchSrc[0].transform.position[0] === 0 &&
        patchSrc[0].visible === true)

const withColor = [{ uid: "a", colorOverride: "#ff0000" }]
const cleared = patchPart(withColor, "a", { colorOverride: null })
ok("colorOverride 传 null 清除覆盖",
    !Object.prototype.hasOwnProperty.call(cleared[0], "colorOverride"))
ok("patchPart 未命中返回原引用",
    patchPart(patchSrc, "nope", { visible: false }) === patchSrc)

ok("selectAfterRemoval 删除选中后选下一个",
    selectAfterRemoval([{ uid: "b" }, { uid: "c" }], 0, "a", "a") === "b")
ok("selectAfterRemoval 删末尾选前一个",
    selectAfterRemoval([{ uid: "b" }], 1, "c", "c") === "b")
ok("selectAfterRemoval 删非选中保持",
    selectAfterRemoval([{ uid: "b" }], 0, "a", "z") === "z")
ok("selectAfterRemoval 空列表返回 null",
    selectAfterRemoval([], 0, "a", "a") === null)

console.log("EditorController 初始状态")

const bp = { id: "bp_x", parts: [] }
const st = createInitialEditorState(bp)
ok("初始状态字段正确",
    st.blueprint === bp &&
        st.selectedUid === null &&
        st.dirty === false &&
        Array.isArray(st.past) &&
        st.past.length === 0 &&
        Array.isArray(st.future) &&
        st.future.length === 0)

console.log(`\n全部通过：${passed} 项`)
