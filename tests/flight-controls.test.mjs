/**
 * M66 飞行左右方向回归测试（Node 原生 assert）。
 *
 * 几何约定（见 FlightModel.js 头注释）：Y 向上、机头默认 -Z；
 * yaw 增大时机头从 -Z 转向 -X，即追尾视角下的「左转」。
 * 因此标准操纵语义应为：
 *   D / → / E / 鼠标右 = 右转（yaw 减小，forward.x > 0）
 *   A / ← / Q / 鼠标左 = 左转（yaw 增大，forward.x < 0）
 *
 * 运行：node tests/flight-controls.test.mjs
 */
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"
import assert from "node:assert/strict"

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, "..")
const src = readFileSync(join(root, "src/game/FlightModel.js"), "utf8")
const dataUrl = `data:text/javascript;base64,${Buffer.from(src).toString(
    "base64"
)}`
const { default: FlightModel } = await import(dataUrl)

let passed = 0
function test(name, fn) {
    fn()
    passed++
    console.log(`  ✓ ${name}`)
}

const DT = 1 / 60
const GROUND = () => 0

function makeInput(codes = [], axes = {}) {
    const down = new Set(codes)
    return {
        axes: { pitch: 0, roll: 0, yaw: 0, ...axes },
        down(...want) {
            return want.some((c) => down.has(c))
        }
    }
}

function step(model, input, frames, groundAt = GROUND) {
    for (let i = 0; i < frames; i++) {
        model.update(DT, input, groundAt)
    }
}

function groundModel() {
    const m = new FlightModel()
    // 直接放到跑道地面：onGround=true、takeoffRoll=true（大厅/任务初始滑跑）
    m.reset(0, true)
    return m
}

function airModel() {
    const m = new FlightModel()
    // 高空平飞，避免接地/坠毁分支干扰姿态积分
    m.reset(120, false)
    return m
}

test("地面按 D/→ 是右转：yaw 减小、机头 x 分量为正", () => {
    const m = groundModel()
    step(m, makeInput(["KeyD"]), 60)
    assert.ok(m.yaw < -0.05, `D 应使 yaw 减小，实际 ${m.yaw}`)
    assert.ok(m.forward[0] > 0, "右转后机头应指向 +X")
    assert.ok(m.headingDeg > 0, "右转后航向角应顺时针增大")
})

test("地面按 A/← 是左转：yaw 增大、机头 x 分量为负", () => {
    const m = groundModel()
    step(m, makeInput(["KeyA"]), 60)
    assert.ok(m.yaw > 0.05, `A 应使 yaw 增大，实际 ${m.yaw}`)
    assert.ok(m.forward[0] < 0, "左转后机头应指向 -X")
})

test("地面鼠标右（stickX>0）是右转，鼠标左是左转", () => {
    const right = groundModel()
    step(right, makeInput([], { yaw: 0.8 }), 60)
    assert.ok(right.yaw < -0.05, `鼠标右应右转，实际 yaw=${right.yaw}`)
    assert.ok(right.forward[0] > 0)

    const left = groundModel()
    step(left, makeInput([], { yaw: -0.8 }), 60)
    assert.ok(left.yaw > 0.05, `鼠标左应左转，实际 yaw=${left.yaw}`)
    assert.ok(left.forward[0] < 0)
})

test("地面 Q/E 方向舵：E 右、Q 左", () => {
    const e = groundModel()
    step(e, makeInput(["KeyE"]), 60)
    assert.ok(e.yaw < -0.05, `E 应右舵，实际 yaw=${e.yaw}`)

    const q = groundModel()
    step(q, makeInput(["KeyQ"]), 60)
    assert.ok(q.yaw > 0.05, `Q 应左舵，实际 yaw=${q.yaw}`)
})

test("空中按 D 右滚并右转，按 A 左滚并左转", () => {
    const right = airModel()
    step(right, makeInput(["KeyD"]), 40)
    assert.ok(right.roll < -0.1, `D 应右滚（roll<0），实际 ${right.roll}`)
    assert.ok(right.yaw < -0.05, `右滚联动应右转，实际 yaw=${right.yaw}`)
    assert.ok(right.forward[0] > 0)

    const left = airModel()
    step(left, makeInput(["KeyA"]), 40)
    assert.ok(left.roll > 0.1, `A 应左滚（roll>0），实际 ${left.roll}`)
    assert.ok(left.yaw > 0.05, `左滚联动应左转，实际 yaw=${left.yaw}`)
    assert.ok(left.forward[0] < 0)
})

test("空中鼠标右（roll 轴为正）右滚右转，鼠标左相反", () => {
    const right = airModel()
    step(right, makeInput([], { roll: 0.8 }), 40)
    assert.ok(right.roll < -0.1, `鼠标右应右滚，实际 ${right.roll}`)
    assert.ok(right.yaw < -0.05)

    const left = airModel()
    step(left, makeInput([], { roll: -0.8 }), 40)
    assert.ok(left.roll > 0.1, `鼠标左应左滚，实际 ${left.roll}`)
    assert.ok(left.yaw > 0.05)
})

test("空中 Q/E 手动偏航：E 右、Q 左（与地面一致）", () => {
    const e = airModel()
    step(e, makeInput(["KeyE"]), 60)
    assert.ok(e.yaw < -0.05, `空中 E 应右偏航，实际 yaw=${e.yaw}`)

    const q = airModel()
    step(q, makeInput(["KeyQ"]), 60)
    assert.ok(q.yaw > 0.05, `空中 Q 应左偏航，实际 yaw=${q.yaw}`)
})

test("地面与空中 D 的转向一致（跨状态回归，防止再次符号分裂）", () => {
    const ground = groundModel()
    step(ground, makeInput(["KeyD"]), 60)
    const air = airModel()
    step(air, makeInput(["KeyD"]), 40)
    assert.ok(ground.forward[0] > 0, "地面 D 机头 x 应为正")
    assert.ok(air.forward[0] > 0, "空中 D 机头 x 应为正")
    assert.ok(ground.yaw < 0 && air.yaw < 0)
})

console.log(`\nflight-controls: ${passed} 项全部通过`)
