// 可选机型：飞行性能 + 战斗属性 + 涂装 + 机库展示用属性条
// perf 字段与 FlightModel.DEFAULT_PERF 对齐；combat 字段与 CombatManager 对齐。
import { DEFAULT_PERF } from "./FlightModel"

const STORAGE_KEY = "sky-route-aircraft-v1"

export const AIRCRAFT = [
    {
        id: "falcon",
        name: "游隼 F-01",
        en: "PEREGRINE",
        desc: "均衡型制空战斗机，速度、机动与火力没有明显短板，适合所有飞行员。",
        accent: "#4aa8ff",
        livery: "default",
        perf: { ...DEFAULT_PERF },
        combat: {
            hp: 100,
            gunDamage: 1,
            damageMult: 1,
            missileCd: 0.55,
            missileAmmo: 6,
            missileMax: 8
        },
        // 机库属性条（0~100，仅用于展示）
        stats: { speed: 62, agility: 62, firepower: 60, armor: 60 }
    },
    {
        id: "swift",
        name: "雨燕 F-02",
        en: "SWIFT",
        desc: "高速截击机，加力极速与加速出色，转弯略钝、装甲薄弱，讲究一击脱离。",
        accent: "#9fd8ff",
        livery: "stealth",
        perf: {
            ...DEFAULT_PERF,
            cruise: 27,
            maxSpeed: 61,
            accel: 0.95,
            pitchRate: 1.2,
            rollRate: 2.9,
            yawRate: 0.9,
            rotateSpeed: 34,
            brake: 40
        },
        combat: {
            hp: 80,
            gunDamage: 1,
            damageMult: 0.9,
            missileCd: 0.5,
            missileAmmo: 5,
            missileMax: 7
        },
        stats: { speed: 92, agility: 58, firepower: 55, armor: 38 }
    },
    {
        id: "bulwark",
        name: "壁垒 A-03",
        en: "BULWARK",
        desc: "重装攻击机，装甲厚重、机炮与导弹威力强，但速度慢、转向迟缓。",
        accent: "#7fd08a",
        livery: "forest",
        perf: {
            ...DEFAULT_PERF,
            cruise: 21,
            maxSpeed: 45,
            accel: 0.7,
            pitchRate: 0.95,
            rollRate: 2.35,
            yawRate: 0.72,
            rotateSpeed: 31,
            brake: 48,
            groundAccel: 1.3
        },
        combat: {
            hp: 140,
            gunDamage: 1.4,
            damageMult: 1.25,
            missileCd: 0.62,
            missileAmmo: 8,
            missileMax: 10
        },
        stats: { speed: 40, agility: 38, firepower: 90, armor: 95 }
    },
    {
        id: "phantom",
        name: "幽灵 F-04",
        en: "PHANTOM",
        desc: "高机动隐身战机，俯仰与滚转极快，适合缠斗与规避，火力中等。",
        accent: "#ff6b8a",
        livery: "crimson",
        perf: {
            ...DEFAULT_PERF,
            cruise: 25,
            maxSpeed: 55,
            accel: 0.85,
            pitchRate: 1.35,
            rollRate: 3.25,
            yawRate: 1.0,
            rotateSpeed: 32,
            brake: 44
        },
        combat: {
            hp: 90,
            gunDamage: 1,
            damageMult: 1.05,
            missileCd: 0.52,
            missileAmmo: 6,
            missileMax: 8
        },
        stats: { speed: 70, agility: 94, firepower: 64, armor: 50 }
    }
]

export function getAircraft(id) {
    return AIRCRAFT.find((a) => a.id === id) || AIRCRAFT[0]
}

export function getSelectedAircraftId() {
    try {
        const id = localStorage.getItem(STORAGE_KEY)
        if (id && AIRCRAFT.some((a) => a.id === id)) return id
    } catch (e) {
        /* 隐私模式等场景忽略 */
    }
    return AIRCRAFT[0].id
}

export function setSelectedAircraftId(id) {
    if (!AIRCRAFT.some((a) => a.id === id)) return
    try {
        localStorage.setItem(STORAGE_KEY, id)
    } catch (e) {
        /* 忽略写入失败 */
    }
}
