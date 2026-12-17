/**
 * M63b EditorController 行为规格测试（TDD 脚手架）。
 *
 * 运行：node tests/editor-controller.test.mjs
 *
 * 说明：EditorController 的编排方法当前是「未实现」占位（抛出含“尚未实现”的错误）。
 * 本文件把约定的行为写成断言：
 * - 方法未实现时记为 ⊘ skip，进程仍以 0 退出；
 * - 作者实现某个方法后，对应用例自动转为严格断言；
 * - 一旦断言失败（而非“未实现”），进程非零退出，提示实现与规格不符。
 *
 * 规格来源：src/game/editor/EditorController.js 顶部 JSDoc 与编辑器行为约定。
 */
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"
import assert from "node:assert/strict"

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, "..")
const readSrc = (rel) => readFileSync(join(root, rel), "utf8")

// 拼接成单个 data: URL 模块时，剥离所有同目录相对 import（这些符号都在同一作用域）。
const stripRelativeImports = (src) =>
    src.replace(
        /^import[\s\S]*?from\s*"\.\/[^"]+\.js"\s*;?/gm,
        ""
    )

const bundle = [
    stripRelativeImports(readSrc("src/game/editor/BlueprintTypes.js")),
    stripRelativeImports(readSrc("src/game/editor/BlueprintStore.js")),
    stripRelativeImports(readSrc("src/game/editor/PartLibrary.js")),
    stripRelativeImports(readSrc("src/game/editor/EditorOps.js")),
    stripRelativeImports(readSrc("src/game/editor/EditorController.js"))
].join("\n")

const mod = await import(
    `data:text/javascript;base64,${Buffer.from(bundle).toString("base64")}`
)
const {
    createBlankBlueprint,
    createBlueprintStore,
    createEditorController,
    EDITOR_HISTORY_LIMIT
} = mod

let clock = Date.now()
let seq = 0
const now = () => (clock += 10)
const uid = (p) => `${p}_${++seq}`

function memStorage() {
    const m = new Map()
    return {
        getItem: (k) => (m.has(k) ? m.get(k) : null),
        setItem: (k, v) => m.set(k, String(v)),
        removeItem: (k) => m.delete(k),
        clear: () => m.clear()
    }
}

function fresh(options = {}) {
    const store =
        options.store ||
        createBlueprintStore({ storage: memStorage(), now, uid })
    const blueprint = options.blueprint || createBlankBlueprint("falcon")
    const changes = []
    const ctl = createEditorController({
        blueprint,
        store,
        now,
        uidFactory: uid,
        onChange: (state, meta) => changes.push(meta || {}),
        ...options
    })
    return { ctl, store, blueprint, changes }
}

let passed = 0
let skipped = 0

async function case_(name, fn) {
    try {
        await fn()
        passed++
        console.log(`  ✓ ${name}`)
    } catch (e) {
        if (e && /尚未实现/.test(e.message)) {
            skipped++
            console.log(`  ⊘ ${name}（方法未实现，跳过）`)
        } else {
            console.error(`  ✗ ${name}`)
            throw e
        }
    }
}

console.log("EditorController 状态与选中")

await case_("初始状态：蓝图/选中/脏标记/历史为空", () => {
    const { ctl, blueprint } = fresh()
    const s = ctl.getState()
    assert.equal(s.blueprint, blueprint)
    assert.equal(s.selectedUid, null)
    assert.equal(s.dirty, false)
    assert.deepEqual(s.past, [])
    assert.deepEqual(s.future, [])
})

await case_("select 只改选中，不置脏、不进历史", () => {
    const { ctl } = fresh()
    ctl.select("p1")
    const s = ctl.getState()
    assert.equal(s.selectedUid, "p1")
    assert.equal(s.dirty, false)
    assert.equal(s.past.length, 0)
})

console.log("EditorController 部件增删复制移动")

await case_("addPart 插入、选中新件、置脏并可撤销", () => {
    const { ctl } = fresh()
    const r = ctl.addPart("fuselage.std")
    assert.equal(r.ok, true)
    const s = ctl.getState()
    assert.equal(s.blueprint.parts.length, 1)
    assert.equal(s.selectedUid, r.part.uid)
    assert.equal(s.dirty, true)
    assert.equal(s.past.length, 1)
    ctl.undo()
    assert.equal(ctl.getState().blueprint.parts.length, 0)
})

await case_("addPart 未知模板拒绝且不改状态", () => {
    const { ctl } = fresh()
    const r = ctl.addPart("not.exist")
    assert.equal(r.ok, false)
    assert.equal(ctl.getState().blueprint.parts.length, 0)
})

await case_("removePart 删除当前选中后回退到下一个", () => {
    const { ctl } = fresh()
    const a = ctl.addPart("fuselage.std").part
    const b = ctl.addPart("wing.main").part
    ctl.select(a.uid)
    const r = ctl.removePart(a.uid)
    assert.equal(r.ok, true)
    const s = ctl.getState()
    assert.equal(s.blueprint.parts.length, 1)
    assert.equal(s.selectedUid, b.uid)
})

await case_("duplicatePart 深拷贝并生成新 uid", () => {
    const { ctl } = fresh()
    const a = ctl.addPart("fuselage.std").part
    const r = ctl.duplicatePart(a.uid)
    assert.equal(r.ok, true)
    const parts = ctl.getState().blueprint.parts
    assert.equal(parts.length, 2)
    assert.notEqual(parts[1].uid, a.uid)
    assert.equal(parts[1].templateId, a.templateId)
})

await case_("movePart 相邻移动改变顺序", () => {
    const { ctl } = fresh()
    const a = ctl.addPart("fuselage.std").part
    const b = ctl.addPart("wing.main").part
    const c = ctl.addPart("tail.vertical").part
    ctl.movePart(a.uid, 1)
    assert.deepEqual(
        ctl.getState().blueprint.parts.map((p) => p.uid),
        [b.uid, a.uid, c.uid]
    )
})

console.log("EditorController 属性编辑")

await case_("updateTransform 分量合并并钳制越界值", () => {
    const { ctl } = fresh()
    const a = ctl.addPart("fuselage.std").part
    ctl.updateTransform(a.uid, { position: [999] })
    const p = ctl.getState().blueprint.parts[0]
    assert.equal(p.transform.position[0], 100)
    assert.equal(p.transform.position[1], 0)
})

await case_("setPartVisible 切换显隐", () => {
    const { ctl } = fresh()
    const a = ctl.addPart("fuselage.std").part
    ctl.setPartVisible(a.uid, false)
    assert.equal(ctl.getState().blueprint.parts[0].visible, false)
})

await case_("setPartColor 合法色写入、非法色拒绝", () => {
    const { ctl } = fresh()
    const a = ctl.addPart("fuselage.std").part
    const ok = ctl.setPartColor(a.uid, "#aabbcc")
    assert.equal(ok.ok, true)
    assert.equal(
        ctl.getState().blueprint.parts[0].colorOverride,
        "#aabbcc"
    )
    const bad = ctl.setPartColor(a.uid, "red")
    assert.equal(bad.ok, false)
})

await case_("setPartParam 对无参数模板拒绝未知键", () => {
    const { ctl } = fresh()
    const a = ctl.addPart("fuselage.std").part
    const r = ctl.setPartParam(a.uid, "span", 3)
    assert.equal(r.ok, false)
})

await case_("setBlueprintName 清洗并截断到 12 字", () => {
    const { ctl } = fresh()
    ctl.setBlueprintName("  测试名称  ")
    assert.equal(ctl.getState().blueprint.name, "测试名称")
    ctl.setBlueprintName("一二三四五六七八九十一二三四五六")
    assert.equal(
        Array.from(ctl.getState().blueprint.name).length,
        12
    )
})

await case_("setBaseColor 拒绝非 Livery 颜色键", () => {
    const { ctl } = fresh()
    const ok = ctl.setBaseColor("side", "#112233")
    assert.equal(ok.ok, true)
    const bad = ctl.setBaseColor("fuselage", "#000000")
    assert.equal(bad.ok, false)
})

console.log("EditorController 历史 / 批处理")

await case_("undo/redo 与新操作清空 future", () => {
    const { ctl } = fresh()
    ctl.addPart("fuselage.std")
    ctl.addPart("wing.main")
    assert.equal(ctl.getState().blueprint.parts.length, 2)
    ctl.undo()
    assert.equal(ctl.getState().blueprint.parts.length, 1)
    assert.equal(ctl.canRedo(), true)
    ctl.addPart("tail.vertical")
    assert.equal(ctl.canRedo(), false)
})

await case_("beginBatch/endBatch 合并连续变换为一条历史", () => {
    const { ctl } = fresh()
    const a = ctl.addPart("fuselage.std").part
    ctl.beginBatch()
    ctl.updateTransform(a.uid, { position: [1] })
    ctl.updateTransform(a.uid, { position: [2] })
    ctl.updateTransform(a.uid, { position: [3] })
    ctl.endBatch()
    assert.equal(
        ctl.getState().blueprint.parts[0].transform.position[0],
        3
    )
    ctl.undo()
    assert.equal(
        ctl.getState().blueprint.parts[0].transform.position[0],
        0
    )
})

console.log("EditorController 持久化 / 载入 / 检查")

await case_("save 成功后清 dirty 并写入 Store", () => {
    const { ctl, store, blueprint } = fresh()
    ctl.addPart("fuselage.std")
    assert.equal(ctl.getState().dirty, true)
    const r = ctl.save()
    assert.equal(r.ok, true)
    assert.equal(ctl.getState().dirty, false)
    const saved = store.getBlueprint(blueprint.id)
    assert.ok(saved)
    assert.equal(saved.parts.length, 1)
})

await case_("flushDraft 立即写入草稿，clearDraft 只清当前蓝图", () => {
    const { ctl, store, blueprint } = fresh()
    ctl.setBlueprintName("草稿名")
    const r = ctl.flushDraft()
    assert.equal(r.ok, true)
    const draft = store.loadDraft()
    assert.ok(draft)
    assert.equal(draft.name, "草稿名")

    // 另一蓝图的草稿不应被当前蓝图的 clearDraft 误删
    const other = createBlankBlueprint("swift")
    store.saveDraft({ ...other, name: "另一份" })
    ctl.clearDraft()
    assert.equal(store.loadDraft(blueprint.id), null)
    assert.ok(store.loadDraft(other.id))
})

await case_("切换蓝图后旧草稿按 id 保留，新蓝图不继承", () => {
    const { ctl, store, blueprint } = fresh()
    ctl.setBlueprintName("A")
    ctl.flushDraft()
    const other = createBlankBlueprint("swift")
    ctl.replaceBlueprint(other)
    assert.ok(store.loadDraft(blueprint.id))
    assert.equal(store.loadDraft(other.id), null)
})

await case_("replaceBlueprint 重置历史与脏标记", () => {
    const { ctl } = fresh()
    ctl.addPart("fuselage.std")
    const other = createBlankBlueprint("swift")
    ctl.replaceBlueprint(other)
    const s = ctl.getState()
    assert.equal(s.blueprint.id, other.id)
    assert.equal(s.dirty, false)
    assert.equal(s.past.length, 0)
    assert.equal(s.future.length, 0)
})

await case_("replaceBlueprint selectFirst 自动选中首个部件", () => {
    const { ctl } = fresh()
    const a = ctl.addPart("fuselage.std").part
    ctl.addPart("wing.main")
    const withParts = ctl.getState().blueprint

    // 缺省与显式 false 都保持“不选中”的旧契约。
    ctl.replaceBlueprint(withParts)
    assert.equal(ctl.getState().selectedUid, null)
    ctl.replaceBlueprint(withParts, { selectFirst: false })
    assert.equal(ctl.getState().selectedUid, null)

    // selectFirst:true 选中第一个部件（选中是 UI 状态，不进历史 / 不置脏）。
    ctl.replaceBlueprint(withParts, { selectFirst: true })
    assert.equal(ctl.getState().selectedUid, a.uid)
    assert.equal(ctl.getState().dirty, false)
    assert.equal(ctl.getState().past.length, 0)

    // 空白蓝图即使要求选中也只能为 null。
    ctl.replaceBlueprint(createBlankBlueprint("falcon"), {
        selectFirst: true
    })
    assert.equal(ctl.getState().selectedUid, null)
})

await case_("missingRequired 委托部件库返回缺失组", () => {
    const { ctl } = fresh()
    assert.equal(ctl.missingRequired().length, 5)
})

await case_("成功变更触发 onChange", () => {
    const { ctl, changes } = fresh()
    ctl.addPart("fuselage.std")
    assert.ok(changes.length >= 1)
})

console.log("EditorController 补充契约（决策 86）")

await case_("历史栈超过 EDITOR_HISTORY_LIMIT 时截断到上限", () => {
    const { ctl } = fresh()
    for (let i = 0; i < EDITOR_HISTORY_LIMIT + 5; i++) {
        const r = ctl.addPart("fuselage.std")
        assert.equal(r.ok, true)
    }
    assert.equal(ctl.getState().past.length, EDITOR_HISTORY_LIMIT)
})

await case_("setPartColor 传 null 或空串清除部件色覆盖", () => {
    const { ctl } = fresh()
    const a = ctl.addPart("fuselage.std").part
    assert.equal(ctl.setPartColor(a.uid, "#aabbcc").ok, true)
    assert.equal(
        ctl.getState().blueprint.parts[0].colorOverride,
        "#aabbcc"
    )

    const cleared = ctl.setPartColor(a.uid, null)
    assert.equal(cleared.ok, true)
    assert.equal(
        Object.prototype.hasOwnProperty.call(
            ctl.getState().blueprint.parts[0],
            "colorOverride"
        ),
        false
    )

    ctl.setPartColor(a.uid, "#112233")
    ctl.setPartColor(a.uid, "")
    assert.equal(
        Object.prototype.hasOwnProperty.call(
            ctl.getState().blueprint.parts[0],
            "colorOverride"
        ),
        false
    )
})

await case_("removePart 删除非选中部件时保持当前选中", () => {
    const { ctl } = fresh()
    const a = ctl.addPart("fuselage.std").part
    const b = ctl.addPart("wing.main").part
    ctl.select(a.uid)
    const r = ctl.removePart(b.uid)
    assert.equal(r.ok, true)
    assert.equal(ctl.getState().selectedUid, a.uid)
})

await case_("movePartTo 移动到指定最终下标", () => {
    const { ctl } = fresh()
    const a = ctl.addPart("fuselage.std").part
    const b = ctl.addPart("wing.main").part
    const c = ctl.addPart("tail.vertical").part
    ctl.movePartTo(a.uid, 2)
    assert.deepEqual(
        ctl.getState().blueprint.parts.map((p) => p.uid),
        [b.uid, c.uid, a.uid]
    )
})

await case_("markSaved 清除脏标记", () => {
    const { ctl } = fresh()
    ctl.addPart("fuselage.std")
    assert.equal(ctl.getState().dirty, true)
    ctl.markSaved()
    assert.equal(ctl.getState().dirty, false)
})

console.log("EditorController 部件参数（决策 119）")

await case_("engine.flame 新建即带默认参数，setPartParam 浅合并并可撤销", () => {
    const { ctl } = fresh()
    const part = ctl.addPart("engine.flame").part
    assert.deepEqual(part.params, { length: 1, radius: 1 })

    const r = ctl.setPartParam(part.uid, "length", 2)
    assert.equal(r.ok, true)
    const updated = ctl
        .getState()
        .blueprint.parts.find((p) => p.uid === part.uid)
    assert.equal(updated.params.length, 2)
    // 浅合并：未改的 radius 保留。
    assert.equal(updated.params.radius, 1)
    assert.equal(ctl.getState().dirty, true)

    ctl.undo()
    const restored = ctl
        .getState()
        .blueprint.parts.find((p) => p.uid === part.uid)
    assert.equal(restored.params.length, 1)
})

await case_("setPartParam 越界钳制、非数字与未知键拒绝且不改状态", () => {
    const { ctl } = fresh()
    const part = ctl.addPart("engine.flame").part

    const high = ctl.setPartParam(part.uid, "length", 999)
    assert.equal(high.ok, true)
    assert.equal(
        ctl.getState().blueprint.parts[0].params.length,
        2.5
    )

    const low = ctl.setPartParam(part.uid, "radius", 0.01)
    assert.equal(low.ok, true)
    assert.equal(
        ctl.getState().blueprint.parts[0].params.radius,
        0.4
    )

    const before = JSON.stringify(ctl.getState().blueprint.parts[0].params)
    const badNum = ctl.setPartParam(part.uid, "length", "abc")
    assert.equal(badNum.ok, false)
    const unknown = ctl.setPartParam(part.uid, "hack", 1)
    assert.equal(unknown.ok, false)
    const missing = ctl.setPartParam("no-such-uid", "length", 2)
    assert.equal(missing.ok, false)
    assert.equal(
        JSON.stringify(ctl.getState().blueprint.parts[0].params),
        before
    )
})

await case_("wing.main 新建带 side 默认值，select 合法值写入、非法值拒绝且保留其它参数", () => {
    const { ctl } = fresh()
    const part = ctl.addPart("wing.main").part
    assert.equal(part.params.side, "both")
    assert.equal(part.params.span, 1)

    const ok = ctl.setPartParam(part.uid, "side", "left")
    assert.equal(ok.ok, true)
    const updated = ctl
        .getState()
        .blueprint.parts.find((p) => p.uid === part.uid)
    assert.equal(updated.params.side, "left")
    // 浅合并：未改的 span 等默认参数保留。
    assert.equal(updated.params.span, 1)
    assert.equal(updated.params.thickness, 1)

    const bad = ctl.setPartParam(part.uid, "side", "top")
    assert.equal(bad.ok, false)
    const after = ctl
        .getState()
        .blueprint.parts.find((p) => p.uid === part.uid)
    assert.equal(after.params.side, "left")
})

await case_("resetPartParams 恢复全部默认且只占一次撤销历史", () => {
    const { ctl, changes } = fresh()
    const part = ctl.addPart("engine.flame").part
    ctl.setPartParam(part.uid, "length", 2)
    ctl.setPartParam(part.uid, "radius", 1.5)

    const r = ctl.resetPartParams(part.uid)
    assert.equal(r.ok, true)
    assert.equal(r.changed, true)
    const reset = ctl
        .getState()
        .blueprint.parts.find((p) => p.uid === part.uid)
    assert.deepEqual(reset.params, { length: 1, radius: 1 })

    // reset 是单次 commit：撤销一次回到两次修改后的状态。
    ctl.undo()
    const undone = ctl
        .getState()
        .blueprint.parts.find((p) => p.uid === part.uid)
    assert.equal(undone.params.length, 2)
    assert.equal(undone.params.radius, 1.5)

    // 重做后再次重置：已全默认，changed=false 且不产生新的变更通知。
    ctl.redo()
    const beforeChanges = changes.length
    const noop = ctl.resetPartParams(part.uid)
    assert.equal(noop.ok, true)
    assert.equal(noop.changed, false)
    assert.equal(changes.length, beforeChanges)
})

await case_("resetPartParams 无参数模板 no-op、未知 uid 失败", () => {
    const { ctl } = fresh()
    const fus = ctl.addPart("fuselage.std").part
    const r = ctl.resetPartParams(fus.uid)
    assert.equal(r.ok, true)
    assert.equal(r.changed, false)

    const missing = ctl.resetPartParams("no-such-uid")
    assert.equal(missing.ok, false)
})

await case_("resetTransform 恢复模板默认位姿且只占一次撤销历史", () => {
    const { ctl, changes } = fresh()
    const part = ctl.addPart("wing.main").part
    const initial = JSON.parse(JSON.stringify(part.transform))
    ctl.setTransformAxis(part.uid, "position", 0, 2)
    ctl.setTransformAxis(part.uid, "rotation", 1, 15)
    ctl.setTransformAxis(part.uid, "scale", 0, 1.5)

    const r = ctl.resetTransform(part.uid)
    assert.equal(r.ok, true)
    assert.equal(r.changed, true)
    const reset = ctl
        .getState()
        .blueprint.parts.find((p) => p.uid === part.uid)
    assert.deepEqual(reset.transform, initial)

    // reset 是单次 commit：撤销一次回到重置前的累积改动。
    ctl.undo()
    const undone = ctl
        .getState()
        .blueprint.parts.find((p) => p.uid === part.uid)
    assert.equal(undone.transform.position[0], 2)
    assert.equal(undone.transform.rotation[1], 15)
    assert.equal(undone.transform.scale[0], 1.5)

    // 重做后再次重置：已在默认位姿，changed=false 且不产生新的变更通知。
    ctl.redo()
    const beforeChanges = changes.length
    const noop = ctl.resetTransform(part.uid)
    assert.equal(noop.ok, true)
    assert.equal(noop.changed, false)
    assert.equal(changes.length, beforeChanges)
})

await case_("resetTransform 已默认 no-op、未知 uid 失败", () => {
    const { ctl } = fresh()
    const fus = ctl.addPart("fuselage.std").part
    const r = ctl.resetTransform(fus.uid)
    assert.equal(r.ok, true)
    assert.equal(r.changed, false)

    const missing = ctl.resetTransform("no-such-uid")
    assert.equal(missing.ok, false)
})

console.log(`\n通过 ${passed} 项，待实现跳过 ${skipped} 项`)
if (passed + skipped === 0) {
    console.error("没有任何用例被执行")
    process.exit(1)
}
