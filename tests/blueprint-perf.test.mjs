/**
 * D5-B 蓝图试飞 perf 派生系数层（决策 134）。
 *
 * 注意：该模块当前未接入 FlightEngine，本测试只锁定纯函数契约：
 * - 基准为「相同部件集合、参数全 default」，因此任意默认构型（含缺件 / 多件）
 *   都锚定参考机型 perf，数量在分子分母抵消；
 * - 几何参数偏离默认时，mass/drag/lift/thrust 与派生 perf 的方向；
 * - 隐藏件、非法参数、非法 base、安全区间、输入不可变。
 *
 * 运行：node tests/blueprint-perf.test.mjs
 */
import assert from "node:assert/strict"
import {
    deriveBlueprintPerf,
    isBlueprintPerfEnabled,
    resolveBlueprintTestPerf,
    restoreOfficialPerf,
    buildPerfSearch,
    BP_PERF_STORAGE_KEY,
    PERF_FIELDS
} from "../src/game/editor/BlueprintPerf.js"
import { getPartTemplate, listPartTemplates } from "../src/game/editor/PartLibrary.js"
import { DEFAULT_PERF } from "../src/game/FlightModel.js"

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

const approx = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps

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
    return { schemaVersion: 1, name: "测试", parts }
}

const BASE = { perf: { ...DEFAULT_PERF } }

/** 全模板各一件的标准构型。 */
function standardParts(mutate) {
    return listPartTemplates().map((t) => {
        const p = part(t.id)
        if (mutate) mutate(p, t.id)
        return p
    })
}

test("标准构型：四个物理因子与派生速度/加速/机动/抬轮因子均为 1，perf 逐字段等于 base", () => {
    const r = deriveBlueprintPerf(bp(standardParts()), BASE)
    for (const dim of ["mass", "drag", "lift", "thrust"]) {
        assert.ok(approx(r.factors[dim], 1), `${dim} 因子应为 1，实际 ${r.factors[dim]}`)
    }
    for (const key of ["speed", "accel", "agility", "rotate"]) {
        assert.ok(approx(r.factors[key], 1), `${key} 因子应为 1`)
    }
    for (const field of PERF_FIELDS) {
        assert.ok(
            approx(r.perf[field], DEFAULT_PERF[field]),
            `${field} 应保持默认 ${DEFAULT_PERF[field]}，实际 ${r.perf[field]}`
        )
    }
})

test("任意默认构型（含缺件 / 仅部分部件）都锚定参考机型，不随部件数量漂移", () => {
    const subsets = [
        [part("fuselage.std")],
        [part("fuselage.std"), part("wing.main"), part("engine.flame")],
        [
            part("wing.main"),
            part("engine.intake"),
            part("engine.flame"),
            part("gear.nose")
        ]
    ]
    for (const parts of subsets) {
        const r = deriveBlueprintPerf(bp(parts), BASE)
        for (const field of PERF_FIELDS) {
            assert.ok(
                approx(r.perf[field], DEFAULT_PERF[field]),
                `缺件构型 ${field} 应等于默认，实际 ${r.perf[field]}`
            )
        }
    }
})

test("默认参数下多装同型件：数量在分子分母抵消，因子仍为 1", () => {
    const one = deriveBlueprintPerf(bp([part("fuselage.std")]), BASE)
    const two = deriveBlueprintPerf(
        bp([part("fuselage.std"), part("fuselage.std")]),
        BASE
    )
    assert.ok(approx(two.physics.mass, 2 * one.physics.mass))
    for (const key of [
        "mass",
        "drag",
        "lift",
        "thrust",
        "speed",
        "accel",
        "agility",
        "rotate"
    ]) {
        assert.ok(approx(two.factors[key], 1), `${key} 应抵消为 1，实际 ${two.factors[key]}`)
    }
    assert.ok(approx(two.perf.maxSpeed, DEFAULT_PERF.maxSpeed))
})

test("翼展增大：升力/质量/阻力上升，极速下降、俯仰率上升", () => {
    const base = deriveBlueprintPerf(bp(standardParts()), BASE)
    const wide = deriveBlueprintPerf(
        bp(
            standardParts((p, id) => {
                if (id === "wing.main") p.params.span = 1.3
            })
        ),
        BASE
    )
    assert.ok(wide.physics.lift > base.physics.lift)
    assert.ok(wide.physics.mass > base.physics.mass)
    assert.ok(wide.physics.drag > base.physics.drag)
    assert.ok(wide.factors.speed < 1)
    assert.ok(wide.factors.agility > 1)
    assert.ok(wide.perf.maxSpeed < DEFAULT_PERF.maxSpeed)
    assert.ok(wide.perf.pitchRate > DEFAULT_PERF.pitchRate)
})

test("进气道截面增大：推力因子上升，极速与加速改善", () => {
    const base = deriveBlueprintPerf(bp(standardParts()), BASE)
    const big = deriveBlueprintPerf(
        bp(
            standardParts((p, id) => {
                if (id === "engine.intake") p.params.size = 1.4
            })
        ),
        BASE
    )
    assert.ok(big.physics.thrust > base.physics.thrust)
    assert.ok(big.factors.speed > 1)
    assert.ok(big.factors.accel > 1)
    assert.ok(big.perf.maxSpeed > DEFAULT_PERF.maxSpeed)
})

test("尾焰长度/粗细是视觉参数，不改变推力因子", () => {
    const base = deriveBlueprintPerf(bp(standardParts()), BASE)
    const longFlame = deriveBlueprintPerf(
        bp(
            standardParts((p, id) => {
                if (id === "engine.flame") {
                    p.params.length = 2.2
                    p.params.radius = 1.8
                }
            })
        ),
        BASE
    )
    assert.ok(approx(longFlame.physics.thrust, base.physics.thrust))
    assert.ok(approx(longFlame.factors.thrust, 1))
})

test("挂架左右（side）不影响飞行物理量", () => {
    const both = deriveBlueprintPerf(
        bp([...standardParts(), part("store.hardpoint")]),
        BASE
    )
    const left = deriveBlueprintPerf(
        bp([
            ...standardParts(),
            part("store.hardpoint", {
                params: { ...defaultParams("store.hardpoint"), side: "left" }
            })
        ]),
        BASE
    )
    assert.ok(approx(left.physics.mass, both.physics.mass))
    assert.ok(approx(left.physics.drag, both.physics.drag))
    assert.ok(approx(left.perf.maxSpeed, both.perf.maxSpeed))
})

test("隐藏部件默认不计入；includeHidden 时计入绝对物理量", () => {
    const hiddenWing = part("wing.main", {
        visible: false,
        params: { ...defaultParams("wing.main"), span: 1.6 }
    })
    const byDefault = deriveBlueprintPerf(bp([hiddenWing]), BASE)
    const included = deriveBlueprintPerf(bp([hiddenWing]), BASE, {
        includeHidden: true
    })
    assert.ok(included.physics.lift > byDefault.physics.lift)
})

test("非法参数被归一化，不抛错；越界值与 clamp 后一致", () => {
    const bad = deriveBlueprintPerf(
        bp([
            part("wing.main", {
                params: { span: "abc", sweep: 999, thickness: -5 }
            })
        ]),
        BASE
    )
    for (const field of PERF_FIELDS) {
        assert.ok(Number.isFinite(bad.perf[field]), `${field} 应为有限数`)
    }

    const clamped = deriveBlueprintPerf(
        bp([part("wing.main", { params: { span: 999 } })]),
        BASE
    )
    const atMax = deriveBlueprintPerf(
        bp([part("wing.main", { params: { span: 1.6 } })]),
        BASE
    )
    assert.ok(approx(clamped.physics.lift, atMax.physics.lift))
})

test("非法 base / 空蓝图：回退默认 perf 且不抛错（空集因子为 1）", () => {
    assert.doesNotThrow(() => deriveBlueprintPerf(bp([]), null))
    const r = deriveBlueprintPerf(bp([]), { perf: { maxSpeed: "x" } })
    assert.ok(Number.isFinite(r.perf.maxSpeed))
    assert.equal(r.perf.cruise, DEFAULT_PERF.cruise)
    assert.ok(approx(r.factors.speed, 1))
})

test("合法参数拉到极值：派生因子有限且落在安全 clamp 区间", () => {
    const parts = standardParts((p, id) => {
        if (id === "wing.main") {
            p.params.span = 1.6
            p.params.thickness = 2
            p.params.sweep = 25
            p.params.winglet = 1.8
        } else if (id === "tail.horizontal") {
            p.params.span = 1.6
            p.params.thickness = 2
        } else if (id === "tail.vertical") {
            p.params.height = 1.6
            p.params.chord = 1.3
            p.params.thickness = 2
        } else if (id === "engine.intake") {
            p.params.size = 1.6
            p.params.length = 1.6
        }
    })
    const r = deriveBlueprintPerf(bp(parts), BASE)
    assert.ok(r.factors.speed >= 0.7 && r.factors.speed <= 1.3)
    assert.ok(r.factors.accel >= 0.7 && r.factors.accel <= 1.4)
    assert.ok(r.factors.agility >= 0.7 && r.factors.agility <= 1.3)
    assert.ok(r.factors.rotate >= 0.9 && r.factors.rotate <= 1.25)
    for (const field of PERF_FIELDS) {
        assert.ok(Number.isFinite(r.perf[field]))
    }
})

test("纯函数：不原地改写蓝图参数", () => {
    const input = bp([
        part("wing.main", { params: { ...defaultParams("wing.main"), span: 999 } })
    ])
    const snapshot = JSON.parse(JSON.stringify(input))
    deriveBlueprintPerf(input, BASE)
    assert.deepEqual(input, snapshot)
})

function memStorage(initial = {}) {
    const m = new Map(Object.entries(initial))
    return {
        getItem: (k) => (m.has(k) ? m.get(k) : null),
        setItem: (k, v) => m.set(k, String(v)),
        removeItem: (k) => m.delete(k)
    }
}

test("实验开关：默认关闭，URL 开 / 关值识别", () => {
    assert.equal(isBlueprintPerfEnabled({}), false)
    assert.equal(isBlueprintPerfEnabled({ search: "" }), false)
    for (const v of ["1", "on", "true", "yes"]) {
        assert.equal(
            isBlueprintPerfEnabled({ search: `?bpPerf=${v}` }),
            true,
            `应开启：${v}`
        )
    }
    for (const v of ["0", "off", "false", "no"]) {
        assert.equal(
            isBlueprintPerfEnabled({ search: `?bpPerf=${v}` }),
            false,
            `应关闭：${v}`
        )
    }
})

test("实验开关：localStorage 持久开启，URL 显式关闭优先；存储异常不抛", () => {
    assert.equal(
        isBlueprintPerfEnabled({
            storage: memStorage({ [BP_PERF_STORAGE_KEY]: "1" })
        }),
        true
    )
    assert.equal(
        isBlueprintPerfEnabled({
            storage: memStorage({ [BP_PERF_STORAGE_KEY]: "0" })
        }),
        false
    )
    // URL 显式 0 覆盖本地持久开启。
    assert.equal(
        isBlueprintPerfEnabled({
            search: "?bpPerf=0",
            storage: memStorage({ [BP_PERF_STORAGE_KEY]: "1" })
        }),
        false
    )
    const throwing = {
        getItem() {
            throw new Error("blocked")
        }
    }
    assert.equal(isBlueprintPerfEnabled({ storage: throwing }), false)
})

test("resolve：关闭时原样返回机型 perf 引用、factors=null", () => {
    const aircraft = { perf: { ...DEFAULT_PERF } }
    const r = resolveBlueprintTestPerf(bp([]), aircraft, false)
    assert.equal(r.perf, aircraft.perf)
    assert.equal(r.factors, null)
})

test("resolve：开启时默认构型与机型一致；翼展增大使极速下降", () => {
    const aircraft = { perf: { ...DEFAULT_PERF } }
    const r0 = resolveBlueprintTestPerf(bp(standardParts()), aircraft, true)
    for (const f of PERF_FIELDS) {
        assert.ok(approx(r0.perf[f], DEFAULT_PERF[f]))
    }
    assert.ok(r0.factors)

    const wide = bp(
        standardParts((p, id) => {
            if (id === "wing.main") p.params.span = 1.3
        })
    )
    const r1 = resolveBlueprintTestPerf(wide, aircraft, true)
    assert.ok(r1.perf.maxSpeed < DEFAULT_PERF.maxSpeed)
})

test("buildPerfSearch：保留其它 query，开启写入、关闭移除、覆盖旧值", () => {
    assert.equal(buildPerfSearch("", true), "?bpPerf=1")
    assert.equal(buildPerfSearch("?v=m137", true), "?v=m137&bpPerf=1")
    assert.equal(buildPerfSearch("?v=m137&bpPerf=1", false), "?v=m137")
    assert.equal(
        buildPerfSearch("?bpPerf=0&v=m137", true),
        "?bpPerf=1&v=m137"
    )
    assert.equal(buildPerfSearch("?bpPerf=1", false), "")
    assert.equal(buildPerfSearch("?v=m137&bpPerf=0", false), "?v=m137")
})

test("restoreOfficialPerf：有官方 perf 返回原引用；缺失时回退独立默认副本", () => {
    const aircraft = { perf: { ...DEFAULT_PERF, maxSpeed: 42 } }
    assert.equal(restoreOfficialPerf(aircraft), aircraft.perf)

    const fallback = restoreOfficialPerf(null)
    assert.deepEqual(fallback, DEFAULT_PERF)
    assert.notEqual(fallback, DEFAULT_PERF)
    fallback.maxSpeed = 1
    assert.notEqual(DEFAULT_PERF.maxSpeed, 1)
})

console.log(`\n蓝图试飞 perf 派生系数：${passed} 项通过`)
