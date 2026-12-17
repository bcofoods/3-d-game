/**
 * M64 大厅自由飞行 / 开始等待门控单测（Node 原生 assert）。
 *
 * 运行：node tests/lobby-gate.test.mjs
 * LobbyGate.js 不依赖任何相对模块，直接以 data URL 加载 ESM。
 */
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"
import assert from "node:assert/strict"

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, "..")
const src = readFileSync(
    join(root, "src/game/LobbyGate.js"),
    "utf8"
)
const dataUrl = `data:text/javascript;base64,${Buffer.from(src).toString(
    "base64"
)}`
const mod = await import(dataUrl)
const {
    LOBBY_START_DELAY,
    isLobbyState,
    canFlyInState,
    runsCombat,
    canUseMouseFlight,
    StartGate
} = mod

let passed = 0
function test(name, fn) {
    fn()
    passed++
    console.log(`  ✓ ${name}`)
}

test("大厅状态判定：仅 ready 是自由飞行大厅", () => {
    assert.equal(isLobbyState("ready"), true)
    assert.equal(isLobbyState("racing"), false)
    assert.equal(isLobbyState("paused"), false)
    assert.equal(isLobbyState("finished"), false)
})

test("飞行物理在 ready 与 racing 都更新，暂停/结算不更新", () => {
    assert.equal(canFlyInState("ready"), true)
    assert.equal(canFlyInState("racing"), true)
    assert.equal(canFlyInState("paused"), false)
    assert.equal(canFlyInState("finished"), false)
})

test("战斗/计时只在 racing 运行", () => {
    assert.equal(runsCombat("ready"), false)
    assert.equal(runsCombat("racing"), true)
    assert.equal(runsCombat("paused"), false)
})

test("鼠标摇杆在大厅可飞且 UI 未遮挡时启用", () => {
    assert.equal(canUseMouseFlight("ready", false), true)
    assert.equal(canUseMouseFlight("ready", true), false)
    assert.equal(canUseMouseFlight("racing", false), true)
    assert.equal(canUseMouseFlight("paused", false), false)
})

test("StartGate 初始未激活、进度为 0", () => {
    const g = new StartGate(1000)
    assert.equal(g.active, false)
    assert.equal(g.progress, 0)
    assert.equal(g.update(0.5), false)
})

test("StartGate 到点前不触发，累计达到时长后触发一次并自动失活", () => {
    const g = new StartGate(1000)
    g.start()
    assert.equal(g.active, true)
    assert.equal(g.update(0.4), false)
    assert.ok(g.progress > 0.39 && g.progress < 0.41)
    assert.equal(g.update(0.5), false)
    assert.equal(g.update(0.2), true)
    assert.equal(g.active, false)
    assert.equal(g.progress, 0)
    // 触发后再 update 不会重复开局
    assert.equal(g.update(1), false)
})

test("StartGate.cancel 立即中止并清零", () => {
    const g = new StartGate(1000)
    g.start()
    g.update(0.3)
    g.cancel()
    assert.equal(g.active, false)
    assert.equal(g.progress, 0)
    assert.equal(g.update(1), false)
})

test("StartGate 重复 start 重置计时", () => {
    const g = new StartGate(1000)
    g.start()
    g.update(0.9)
    g.start()
    assert.equal(g.progress, 0)
    assert.equal(g.update(0.5), false)
    assert.equal(g.update(0.6), true)
})

test("StartGate 对负 dt 做保护，不会提前触发", () => {
    const g = new StartGate(1000)
    g.start()
    assert.equal(g.update(-5), false)
    assert.equal(g.progress, 0)
})

test("墙钟模式按真实时间计时，不受 dt 钳制影响", () => {
    const g = new StartGate(1000)
    g.start(10000)
    // 即使本帧 dt 很小，墙钟走过 500ms 也应得到约 50% 进度
    assert.equal(g.update(0.001, 10500), false)
    assert.ok(g.progress > 0.49 && g.progress < 0.51)
    // 到达 1000ms 触发一次
    assert.equal(g.update(0.001, 11000), true)
    assert.equal(g.active, false)
})

test("默认等待时长为正数", () => {
    assert.ok(LOBBY_START_DELAY > 0)
})

console.log(`\nlobby-gate: ${passed} 项全部通过`)
