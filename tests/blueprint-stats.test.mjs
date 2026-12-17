/**
 * D5-A 蓝图属性条派生（决策 133）。
 *
 * 纯函数测试，不依赖 DOM / WebGL：
 * - 默认构型（参数全 default、每件 1 个）锚定参考机型 stats；
 * - 几何参数的增减方向与温和幅度；
 * - 挂架左右 / 额外冗余件的数量修正；
 * - 隐藏件、非法参数、非法输入、上下限 clamp、输入不被原地修改。
 *
 * 运行：node tests/blueprint-stats.test.mjs
 */
import assert from "node:assert/strict"
import {
    deriveBlueprintStats,
    STAT_MIN,
    STAT_MAX
} from "../src/game/editor/BlueprintStats.js"
import { getPartTemplate, listPartTemplates } from "../src/game/editor/PartLibrary.js"

let passed = 0
function test(name, fn) {
    try {
        fn()
        passed++
        console.log(`  ✓ ${name}`)
    } catch (e) {
        console.error(`  ✗ ${name}`)
        console.error(e)
        process.exitCode = 1
    }
}

const BASE = {
    stats: { speed: 62, agility: 62, firepower: 60, armor: 60 }
}

function defaultParams(id) {
    const tpl = getPartTemplate(id)
    const params = {}
    for (const def of tpl.params || []) params[def.key] = def.default
    return params
}

function part(id, extra = {}) {
    return {
        templateId: id,
        visible: true,
        params: defaultParams(id),
        ...extra
    }
}

function bp(parts) {
    return { schemaVersion: 1, name: "测试蓝图", parts }
}

test("空蓝图 / 无 parts：原样回退参考机型四项", () => {
    assert.deepEqual(deriveBlueprintStats(bp([]), BASE), BASE.stats)
    assert.deepEqual(deriveBlueprintStats(null, BASE), BASE.stats)
    assert.deepEqual(deriveBlueprintStats({ parts: "x" }, BASE), BASE.stats)
})

test("标准构型（全部模板各一件、参数默认）：锚定 base，不产生增量", () => {
    const parts = listPartTemplates().map((t) => part(t.id))
    const r = deriveBlueprintStats(bp(parts), BASE)
    assert.deepEqual(r, BASE.stats)
})

test("翼展增大：速度略降、机动略升；减小则反向", () => {
    const wide = deriveBlueprintStats(
        bp([part("wing.main", { params: { ...defaultParams("wing.main"), span: 1.3 } })]),
        BASE
    )
    assert.ok(wide.speed < BASE.stats.speed, "大翼展应降低速度条")
    assert.ok(wide.agility > BASE.stats.agility, "大翼展应提升机动条")

    const narrow = deriveBlueprintStats(
        bp([part("wing.main", { params: { ...defaultParams("wing.main"), span: 0.7 } })]),
        BASE
    )
    assert.ok(narrow.speed > BASE.stats.speed)
    assert.ok(narrow.agility < BASE.stats.agility)
})

test("后掠增大：高速性升、低速机动降", () => {
    const swept = deriveBlueprintStats(
        bp([part("wing.main", { params: { ...defaultParams("wing.main"), sweep: 20 } })]),
        BASE
    )
    assert.ok(swept.speed > BASE.stats.speed)
    assert.ok(swept.agility < BASE.stats.agility)
})

test("厚度 / 小翼：厚翼增阻降速，小翼小幅增升减阻", () => {
    const thick = deriveBlueprintStats(
        bp([part("wing.main", { params: { ...defaultParams("wing.main"), thickness: 1.4 } })]),
        BASE
    )
    assert.ok(thick.speed < BASE.stats.speed)

    const winglet = deriveBlueprintStats(
        bp([part("wing.main", { params: { ...defaultParams("wing.main"), winglet: 1.6 } })]),
        BASE
    )
    assert.ok(winglet.speed > BASE.stats.speed)
    assert.ok(winglet.agility > BASE.stats.agility)
})

test("平尾 / 垂尾参数方向", () => {
    const hTail = deriveBlueprintStats(
        bp([part("tail.horizontal", { params: { ...defaultParams("tail.horizontal"), span: 1.4 } })]),
        BASE
    )
    assert.ok(hTail.agility > BASE.stats.agility)
    assert.ok(hTail.speed < BASE.stats.speed)

    const vTail = deriveBlueprintStats(
        bp([part("tail.vertical", { params: { ...defaultParams("tail.vertical"), height: 1.4, chord: 1.2 } })]),
        BASE
    )
    assert.ok(vTail.agility > BASE.stats.agility)
    assert.ok(vTail.speed < BASE.stats.speed)
})

test("进气道：截面增大提速，长度增大增阻降速", () => {
    const big = deriveBlueprintStats(
        bp([part("engine.intake", { params: { ...defaultParams("engine.intake"), size: 1.4 } })]),
        BASE
    )
    assert.ok(big.speed > BASE.stats.speed)

    const long = deriveBlueprintStats(
        bp([part("engine.intake", { params: { ...defaultParams("engine.intake"), length: 1.4 } })]),
        BASE
    )
    assert.ok(long.speed < BASE.stats.speed)
})

test("挂架：成对默认无变化，单侧火力下降；额外挂架提升火力", () => {
    const both = deriveBlueprintStats(
        bp([part("store.hardpoint")]),
        BASE
    )
    assert.equal(both.firepower, BASE.stats.firepower)

    const left = deriveBlueprintStats(
        bp([part("store.hardpoint", { params: { ...defaultParams("store.hardpoint"), side: "left" } })]),
        BASE
    )
    assert.equal(left.firepower, BASE.stats.firepower - 4)

    const two = deriveBlueprintStats(
        bp([part("store.hardpoint"), part("store.hardpoint")]),
        BASE
    )
    assert.equal(two.firepower, BASE.stats.firepower + 6)
})

test("额外结构件增重增阻，额外喷口给推力；装甲当前恒继承 base", () => {
    const extraFuselage = deriveBlueprintStats(
        bp([part("fuselage.std"), part("fuselage.std")]),
        BASE
    )
    assert.ok(extraFuselage.speed < BASE.stats.speed)
    assert.ok(extraFuselage.agility < BASE.stats.agility)

    const extraFlame = deriveBlueprintStats(
        bp([part("engine.flame"), part("engine.flame")]),
        BASE
    )
    assert.ok(extraFlame.speed > BASE.stats.speed)

    const withStores = deriveBlueprintStats(
        bp([part("fuselage.std"), part("store.hardpoint")]),
        BASE
    )
    assert.equal(withStores.armor, BASE.stats.armor)
})

test("隐藏部件默认不计入；includeHidden 时计入", () => {
    const hidden = part("wing.main", {
        visible: false,
        params: { ...defaultParams("wing.main"), span: 1.6 }
    })
    const byDefault = deriveBlueprintStats(bp([hidden]), BASE)
    assert.deepEqual(byDefault, BASE.stats)

    const included = deriveBlueprintStats(bp([hidden]), BASE, { includeHidden: true })
    assert.ok(included.speed < BASE.stats.speed)
})

test("非法参数：非数 / 越界 / 非法 select 均安全归一化，不抛错", () => {
    const bad = deriveBlueprintStats(
        bp([
            part("wing.main", {
                params: { span: "abc", sweep: 999, thickness: -5, side: "top" }
            })
        ]),
        BASE
    )
    // span 非法→1（无速度变化）；sweep 被 clamp 到 25（提速）；thickness clamp 到 .5（提速）。
    assert.ok(Number.isInteger(bad.speed))
    assert.ok(bad.speed >= STAT_MIN && bad.speed <= STAT_MAX)

    const clamped = deriveBlueprintStats(
        bp([part("wing.main", { params: { ...defaultParams("wing.main"), span: 999 } })]),
        BASE
    )
    // 999 被夹到 1.6，结果应与直接给 1.6 一致。
    const atMax = deriveBlueprintStats(
        bp([part("wing.main", { params: { ...defaultParams("wing.main"), span: 1.6 } })]),
        BASE
    )
    assert.deepEqual(clamped, atMax)
})

test("非法 base / stats 损坏：回退中性值且不抛错", () => {
    assert.doesNotThrow(() => deriveBlueprintStats(bp([part("wing.main")]), null))
    const r = deriveBlueprintStats(bp([part("wing.main")]), { stats: { speed: "x" } })
    assert.equal(r.speed, 50)
})

test("极端拼装被 clamp 在 [5,99]", () => {
    const many = Array.from({ length: 100 }, () => part("fuselage.std"))
    const r = deriveBlueprintStats(bp(many), BASE)
    assert.equal(r.speed, STAT_MIN)
    assert.equal(r.agility, STAT_MIN)
    assert.ok(r.firepower >= STAT_MIN && r.firepower <= STAT_MAX)
})

test("纯函数：不原地改写蓝图参数", () => {
    const input = bp([
        part("wing.main", { params: { ...defaultParams("wing.main"), span: 999 } })
    ])
    const snapshot = JSON.parse(JSON.stringify(input))
    deriveBlueprintStats(input, BASE)
    assert.deepEqual(input, snapshot)
})

console.log(`\n蓝图属性派生：${passed} 项通过`)
