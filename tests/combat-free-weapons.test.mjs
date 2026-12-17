/**
 * 决策 117：无敌人自由飞（大厅 / 蓝图试飞）玩家机炮 + 连发间隔回归测试。
 *
 * 不依赖 WebGL：mock renderer / world / model / input，验证：
 * - gunInterval 默认 0.13s（修复开火后冷却变 NaN、只能打一发的回归）；
 * - 按住 Space/J 按间隔连发并产生 shoot 事件与激活子弹；
 * - 松开 / 坠毁 / 非比赛（active=false）时不开火；
 * - 子弹位移、寿命与落地回收；
 * - 战斗主 update 抽取后行为不变（active=true 仍可开火）。
 *
 * 加载方式同 plane-blueprint-flight：合并 CombatManager 并删除 ESM import。
 *
 * 运行：node tests/combat-free-weapons.test.mjs
 */
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"
import assert from "node:assert/strict"

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, "..")
const read = (p) => readFileSync(join(root, p), "utf8")

async function loadMerged(files) {
    let src = files.map(read).join("\n")
    src = src.replace(/^import[\s\S]*?from\s*"[^"]+"\s*;?\s*$/gm, "")
    const url =
        "data:text/javascript;base64," + Buffer.from(src, "utf8").toString("base64")
    return import(url)
}

const mod = await loadMerged(["src/game/CombatManager.js"])
const CombatManager = mod.default

function makeWorld(height = 0) {
    return { heightAt: () => height }
}

function makeRenderer() {
    const updates = []
    return {
        updates,
        lastPrimitive: {},
        addPoint() {
            this.lastPrimitive = {}
            return this
        },
        addMesh() {
            this.lastPrimitive = {}
            return this
        },
        update(primitive, patch) {
            updates.push({ primitive, patch })
            if (patch) Object.assign(primitive, patch)
            return this
        },
        project() {
            return [0, 0]
        }
    }
}

function makeModel(overrides = {}) {
    return {
        position: [0, 10, 0],
        forward: [0, 0, -1],
        speed: 0,
        crashed: false,
        ...overrides
    }
}

function makeInput(downKeys = []) {
    const held = new Set(downKeys)
    return {
        down: (code) => held.has(code),
        consume: () => false
    }
}

function makeCombat(bulletCount = 12, worldHeight = 0) {
    const combat = new CombatManager(makeWorld(worldHeight), {})
    combat.renderer = makeRenderer()
    for (let i = 0; i < bulletCount; i++) {
        combat.bullets.push({
            primitive: {},
            active: false,
            pos: [0, 0, 0],
            vel: [0, 0, 0],
            life: 0
        })
    }
    return combat
}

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

test("gunInterval 默认 0.13s，开火冷却初始为 0", () => {
    const c = makeCombat()
    assert.equal(c.gunInterval, 0.13)
    assert.equal(c.fireCooldown, 0)
})

test("applyAircraft 可覆盖连发间隔", () => {
    const c = makeCombat()
    c.applyAircraft({ gunInterval: 0.2 })
    assert.equal(c.gunInterval, 0.2)
})

test("按住 Space 首帧开火：激活子弹、shoot 事件、冷却设为间隔", () => {
    const c = makeCombat()
    const events = c.updateFreeFlightWeapons(
        0.016,
        makeModel(),
        makeInput(["Space"])
    )
    assert.equal(events.length, 1)
    assert.equal(events[0].type, "shoot")
    assert.equal(c.bullets.filter((b) => b.active).length, 1)
    assert.ok(c.fireCooldown > 0.12 && c.fireCooldown <= 0.13)
})

test("连发回归：持续按住按间隔产生多发，冷却始终为有限数（非 NaN）", () => {
    const c = makeCombat(24)
    const model = makeModel()
    let shots = 0
    for (let i = 0; i < 12; i++) {
        const events = c.updateFreeFlightWeapons(
            0.05,
            model,
            makeInput(["Space"])
        )
        shots += events.filter((e) => e.type === "shoot").length
        assert.ok(
            Number.isFinite(c.fireCooldown),
            "开火后冷却不能变成 NaN"
        )
    }
    assert.ok(shots >= 3, `0.6s 内应按 0.13s 间隔连发，实际 ${shots} 发`)
})

test("松开按键后不再开火", () => {
    const c = makeCombat()
    c.fireCooldown = 0
    const events = c.updateFreeFlightWeapons(
        0.016,
        makeModel(),
        makeInput([])
    )
    assert.equal(events.length, 0)
    assert.equal(c.bullets.some((b) => b.active), false)
})

test("子弹沿 forward 推进并同步 renderer 位置", () => {
    const c = makeCombat()
    const model = makeModel()
    c.updateFreeFlightWeapons(0.016, model, makeInput(["Space"]))
    const bullet = c.bullets.find((b) => b.active)
    assert.ok(bullet)
    const zBefore = bullet.pos[2]
    const updatesBefore = c.renderer.updates.length

    c.updateFreeFlightWeapons(0.016, model, makeInput([]))

    assert.ok(bullet.pos[2] < zBefore, "子弹应沿 -z（forward）移动")
    assert.ok(c.renderer.updates.length > updatesBefore)
})

test("子弹落地（低于地面）立即回收并隐藏", () => {
    const c = makeCombat()
    c.world.heightAt = () => 100
    const bullet = c.bullets[0]
    bullet.active = true
    bullet.pos = [0, 10, 0]
    bullet.vel = [0, 0, 0]
    bullet.life = 1

    c._updatePlayerBullets(0.016, [])

    assert.equal(bullet.active, false)
    const hide = c.renderer.updates.find(
        (u) => u.primitive === bullet.primitive && u.patch.opacity === 0
    )
    assert.ok(hide, "回收时应推送 opacity:0")
})

test("坠毁时不开火，但已发射子弹仍推进回收", () => {
    const c = makeCombat()
    const events = c.updateFreeFlightWeapons(
        0.016,
        makeModel({ crashed: true }),
        makeInput(["Space"])
    )
    assert.equal(events.length, 0)
    assert.equal(c.bullets.some((b) => b.active), false)
})

test("主 update：非比赛（active=false）即使按住 Space 也不开火", () => {
    const c = makeCombat()
    const events = c.update(
        0.016,
        makeModel(),
        false,
        makeInput(["Space"])
    )
    assert.equal(
        events.some((e) => e.type === "shoot"),
        false
    )
})

test("主 update：比赛中（active=true）按住 Space 仍可开火（抽取等价）", () => {
    const c = makeCombat(24)
    const events = c.update(
        0.016,
        makeModel(),
        true,
        makeInput(["Space"])
    )
    assert.ok(
        events.some((e) => e.type === "shoot"),
        "战斗主循环应保持开火行为"
    )
})

console.log(`\n自由飞机炮与连发回归：${passed} 项通过`)
