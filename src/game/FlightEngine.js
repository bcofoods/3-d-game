// M65：使用本地 vendor 补丁版渲染器（支持 unlit 直通与数组顶点色），
// 原版 @vislite/renderer3d@0.1.0 仅支持全局 Lambert。补丁点见 src/vendor/renderer3d.js。
import { Renderer3D } from "../vendor/renderer3d.js"
import Input from "./Input"
import MouseControl from "./MouseControl"
import FlightModel, { GEAR_HEIGHT, AIRSPACE_LIMIT } from "./FlightModel"
import PlaneGeometry from "./PlaneGeometry"
import World from "./World"
import Hud from "./Hud"
import RaceManager from "./RaceManager"
import AudioManager from "./AudioManager"
import CombatManager from "./CombatManager"
import AllyManager, { ALLY_RESPAWN } from "./AllyManager"
import GeometryBuilder from "./GeometryBuilder"
import {
    LIVERIES,
    EDITABLE_FIELDS,
    loadLivery,
    saveLivery,
    normalizeLivery
} from "./Livery"
import {
    AIRCRAFT,
    getAircraft,
    getSelectedAircraftId,
    setSelectedAircraftId
} from "./Aircraft"
import { createEditorUI } from "./editor/EditorUI"
import { createBlueprintStore } from "./editor/BlueprintStore"
import {
    listTemplateIds,
    listRequiredGroups,
    findMissingRequired
} from "./editor/PartLibrary"
import {
    safeBlueprintFileName,
    downloadBlueprintJson
} from "./editor/BlueprintFile"
import {
    isBlueprintPerfEnabled,
    resolveBlueprintTestPerf,
    restoreOfficialPerf
} from "./editor/BlueprintPerf"
import {
    loadSettings,
    saveSettings,
    clearAllSaves,
    QUALITY_DPR
} from "./Settings"
import {
    FREE_LEVEL,
    LEVELS,
    getAllLevels,
    getLevel,
    loadLevelProgress,
    recordLevelResult,
    calcStars,
    isLevelUnlocked,
    objectiveOf
} from "./Levels"
import {
    loadBattleConfig,
    saveBattleConfig,
    resolveBattle,
    calcVersusTarget,
    calcVersusRemaining,
    isVersusTimeUp,
    isVersusEliminated,
    VERSUS_CRASH_PENALTY,
    VERSUS_LIVES
} from "./BattleConfig"
import { api } from "./ApiClient"
import { recordVersusResult } from "./VersusRecord"
import {
    StartGate,
    canFlyInState,
    canUseMouseFlight
} from "./LobbyGate"

/** M40 倒计时最后多少秒进入警示态 */
const VERSUS_CLOCK_URGENT = 10
/** M46 被击坠耗尽生命后，延迟多少秒弹出结算（保留坠毁爆炸反馈） */
const VERSUS_ELIMINATE_DELAY = 0.9

// C 键循环切换的视角：追尾 / 近距 / 座舱 / 远景
const VIEW_MODES = [
    { id: "chase", name: "追尾视角", distance: 19, alpha: 18, fov: 62, lookX: 7, lookY: 2.2, lookF: 2.5 },
    { id: "near", name: "近距视角", distance: 11.5, alpha: 13, fov: 66, lookX: 4.2, lookY: 1.5, lookF: 1.6 },
    { id: "cockpit", name: "座舱视角", fov: 72 },
    { id: "far", name: "远景视角", distance: 31, alpha: 27, fov: 60, lookX: 9.5, lookY: 3.4, lookF: 3.4 }
]

/**
 * 飞行游戏引擎（M2 视觉版）
 *
 * 状态机：ready（跑道待飞）-> racing（计时穿环）-> finished（结算）。
 * 负责 Renderer3D 生命周期、dt 主循环、追尾相机、黄昏光照、太阳投影、
 * 加力 FOV/暗角、比赛与音效装配。
 */

// 太阳方向（世界坐标，低角度暖光）
const SUN_DIR = (() => {
    const v = [-0.45, 0.32, -0.84]
    const l = Math.hypot(v[0], v[1], v[2])
    return [v[0] / l, v[1] / l, v[2] / l]
})()

export default class FlightEngine {
    /**
     * @param {HTMLElement} container 画布挂载容器（需有明确宽高）
     * @param {Hud} hud
     */
    constructor(container, hud) {
        this.container = container
        this.hud = hud
        this.settings = loadSettings()
        this.battleConfig = loadBattleConfig()
        this.battle = null

        // M18 闯关进度与当前选中关卡
        this.levelProgress = loadLevelProgress()
        this.selectedLevelId = FREE_LEVEL.id
        this.level = FREE_LEVEL
        this._timeLimit = 0
        this._levelFinished = false

        const width = container.clientWidth || window.innerWidth
        const height = container.clientHeight || window.innerHeight

        this.renderer = new Renderer3D(container, {
            width,
            height,
            dpr: Math.min(
                window.devicePixelRatio || 1,
                QUALITY_DPR[this.settings.quality] || 2
            ),
            camera: {
                projection: "perspective",
                fov: 62,
                near: 0.1,
                far: 1200,
                alpha: 18,
                beta: 0,
                distance: 19,
                center: [0, 4, -6]
            },
            light: {
                // 黄昏：低角度暖色主光 + 偏冷环境光（M20 略提环境光，避免暗部死黑）
                ambient: 0.6,
                intensity: 0.98,
                direction: [0.55, 0.36, -0.55],
                color: [1.0, 0.84, 0.68]
            }
        })

        this.world = new World()
        this.world.build(this.renderer)

        this.liveryState = loadLivery()
        this.aircraft = getAircraft(getSelectedAircraftId())
        this.plane = new PlaneGeometry(this.liveryState.colors)
        this.plane.addTo(this.renderer)

        // 飞机地面假阴影（blob shadow）：贴地圆盘，随高度变淡
        const shadowBuilder = new GeometryBuilder()
        shadowBuilder.addCylinder(0, 0, 0, 3.6, 3.6, 0.02, 22, "#0b1220")
        const shadowData = shadowBuilder.build()
        this._shadowBase = shadowData.vertices
        this._shadowOut = shadowData.vertices.map(() => [0, 0, 0])
        this.renderer.addMesh({
            vertices: shadowData.vertices,
            colors: shadowData.colors,
            normals: shadowData.normals,
            opacity: this.settings.shadows ? 0.26 : 0
        })
        this.shadowPrimitive = this.renderer.lastPrimitive

        this.combat = new CombatManager(this.world, this.aircraft.combat)
        this.combat.fxEnabled = this.settings.particles
        this.combat.addTo(this.renderer)

        // M23.2 合作模式 AI 僚机（默认 0 架，开局按作战配置部署）
        this.allies = new AllyManager(this.world)
        this.allies.addTo(this.renderer)

        this.model = new FlightModel(this.aircraft.perf)
        // 待飞状态：停在跑道上（起落架放下）
        this.model.placeOnGround((x, z) => this.world.heightAt(x, z))

        this.input = new Input()

        // M31 鼠标摇杆 / 右键环视（canvas 由 Renderer3D 挂到 container）
        const mouseCanvas = container.querySelector("canvas")
        if (mouseCanvas) {
            this.mouse = new MouseControl(mouseCanvas, this.input)
            this.mouse.setEnabled(this.settings.mouseFlight)
        }

        this.race = new RaceManager()
        this.race.bindWorld(this.world)

        this.audio = new AudioManager()
        this.audio.setVolume(this.settings.volume)

        this.state = "ready"
        // M64 大厅开始等待门控（点击开始后短暂准备再进入任务）
        this.startGate = new StartGate()
        this._lobbyPanelOpen = false
        this._wasCrashed = false
        this._elapsed = 0
        this._boost = 0
        this.shake = 0
        this._damageSource = null
        this._damageSourceTime = -99

        // 决策 116：蓝图试飞会话（null = 官方机库 / 任务流程）。
        // _officialPlane 缓存被蓝图几何替换前的官方整机，退出试飞时恢复。
        this._testFlight = null
        this._officialPlane = null
        this._testFlightBar = null

        this.viewMode = 0
        this._cockpitEye = [0, 0, 0]

        if (hud.startBtn) {
            // M64 大厅抽屉内的开始按钮走“准备等待”门控
            hud.startBtn.addEventListener("click", () => this.requestStart())
        }
        if (hud.againBtn) {
            hud.againBtn.addEventListener("click", () => this.beginRace())
        }
        // M52 暂停菜单：继续 / 重开 / 返回大厅
        if (hud.pauseResumeBtn) {
            hud.pauseResumeBtn.addEventListener("click", () =>
                this.resumeRace()
            )
        }
        if (hud.pauseRestartBtn) {
            hud.pauseRestartBtn.addEventListener("click", () => {
                hud.hidePause?.()
                this.beginRace()
            })
        }
        if (hud.pauseExitBtn) {
            hud.pauseExitBtn.addEventListener("click", () => this.exitToMenu())
        }

        // M15 机库涂装面板（预设 + 自定义颜色，实时预览并持久化）
        hud.initLiveryPanel({
            presets: LIVERIES,
            fields: EDITABLE_FIELDS,
            current: this.liveryState,
            onChange: (presetId, colors) => this.setLivery(presetId, colors)
        })

        // 开始遮罩 Tab 切换（任务/机库/涂装/排行/设置）
        hud.initMenuTabs()

        // M64 吃鸡式大厅：四周 rail / 底部开始 CTA / 开始等待
        hud.initLobby({
            onStart: () => this.requestStart(),
            onCancel: () => this.cancelStart(),
            onPanelChange: (open) => {
                this._lobbyPanelOpen = open
            }
        })
        hud.setLobbyAircraft(this.aircraft.name)
        this._syncLobbyLevel()
        hud.setLobbyMode(true)

        // M18 关卡选择（解锁/星级/最佳成绩）
        hud.initLevelSelect({
            levels: getAllLevels(),
            progress: this.levelProgress,
            selectedId: this.selectedLevelId,
            onSelect: (id) => this.selectLevel(id)
        })
        if (hud.nextBtn) {
            hud.nextBtn.addEventListener("click", () => this.nextLevel())
        }
        // M53 结算页返回大厅（成功/失败结算均可用）
        if (hud.resultMenuBtn) {
            hud.resultMenuBtn.addEventListener("click", () => this.exitToMenu())
        }

        // M16 机库选机（多机型飞行/战斗属性，持久化）
        hud.initHangar({
            aircraft: AIRCRAFT,
            selectedId: this.aircraft.id,
            onSelect: (id) => this.selectAircraft(id)
        })

        // M63c 蓝图编辑器：三栏静态骨架 + 蓝图级 CRUD（部件编辑/烘焙仍待 Controller）
        this.blueprintStore = createBlueprintStore({
            knownTemplateIds: listTemplateIds()
        })
        // 机库卡片直接导出（不进入编辑器）
        this.exportBlueprintFile = (id) => {
            if (!this.blueprintStore) return
            const bp = this.blueprintStore.getBlueprint(id)
            const r = this.blueprintStore.exportBlueprint(id)
            if (!r.ok) {
                console.warn("[blueprint] 导出失败：", r.error)
                return
            }
            downloadBlueprintJson(
                `${safeBlueprintFileName(bp ? bp.name : "blueprint")}.skyroute.json`,
                r.json
            )
        }
        // 机库蓝图卡片数据：把缺失必需组数量等视图字段映射给 Hud
        this.refreshHangarBlueprints = () => {
            if (!this.blueprintStore || !this.hud) return
            const requiredTotal = listRequiredGroups().length
            const items = this.blueprintStore
                .listBlueprints()
                .map((bp) => ({
                    id: bp.id,
                    name: bp.name,
                    parts: (bp.parts || []).length,
                    updatedAt: bp.updatedAt,
                    missingCount: findMissingRequired(bp).length,
                    requiredTotal
                }))
                // 机库固定“最近更新优先”，与编辑器下拉默认排序一致；
                // 时间戳相同（含缺失）时保持存储顺序（Array.sort 稳定）
                .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
            this.hud.renderHangarBlueprints(items, {
                onOpen: (id) => this.editorUI.open(id),
                onExport: (id) => this.exportBlueprintFile(id)
            })
        }
        this.editorUI = createEditorUI({
            root: this.container,
            store: this.blueprintStore,
            onClose: () => this.refreshHangarBlueprints(),
            onTestFlight: (payload) => this.startBlueprintTestFlight(payload)
        })
        hud.initEditorEntry({ onOpen: () => this.editorUI.open() })
        this.refreshHangarBlueprints()

        // M17 设置中心（音量/画质/阴影/粒子/重置存档）
        hud.initSettings({
            settings: this.settings,
            onChange: (patch) => this.updateSettings(patch),
            onReset: () => this.resetAllSaves()
        })

        // M23 作战模式 / 难度 / 数量（持久化，开局时应用）
        hud.initBattleConfig({
            config: this.battleConfig,
            onChange: (cfg) => this.updateBattleConfig(cfg)
        })

        // M24 排行榜 / 留言板
        hud.initRankPanel?.()

        // M30 首次昵称引导 + 注册身份（失败静默，离线可单机）
        api.ensurePlayer()
        api.register().catch(() => {})
        hud.initNameGate?.()
        hud.maybeShowNameGate?.()

        this._onResize = () => {
            this.renderer.resize(
                this.container.clientWidth,
                this.container.clientHeight
            )
        }
        window.addEventListener("resize", this._onResize)

        // M53 切标签/最小化或窗口失焦时自动暂停，避免后台挂机被击落
        this._onVisibility = () => {
            if (document.hidden && this.state === "racing") {
                this.pauseRace()
            }
        }
        this._onWindowBlur = () => {
            if (this.state === "racing") this.pauseRace()
        }
        document.addEventListener("visibilitychange", this._onVisibility)
        window.addEventListener("blur", this._onWindowBlur)

        this._lastTime = performance.now()
        this._rafId = 0
        this._loop = this._loop.bind(this)
        this._rafId = requestAnimationFrame(this._loop)
    }

    /** 切换涂装：实时重建顶点色并写入 localStorage */
    setLivery(presetId, colors) {
        const normalized = normalizeLivery(colors)
        this.liveryState = { presetId, colors: normalized }
        this.plane.applyLivery(normalized)
        saveLivery(presetId, normalized)
    }

    /** 机库选择机型：更新性能/战斗属性；待飞状态重置到跑道并回满 */
    selectAircraft(id) {
        const ac = getAircraft(id)
        if (!ac || ac.id === this.aircraft.id) return
        this.aircraft = ac
        setSelectedAircraftId(id)
        this.model.setPerf(ac.perf)
        this.combat.applyAircraft(ac.combat)

        if (this.state === "ready") {
            this.model.placeOnGround((x, z) => this.world.heightAt(x, z))
            this.combat.hp = this.combat.maxHp
            this.combat.missileAmmo = this.combat.missileStart
        }
        this.hud.showToast?.(`已切换：${ac.name}`)
        this.hud.setLobbyAircraft?.(ac.name)
    }

    /** 更新设置并持久化；音量/阴影/粒子实时生效，画质需刷新 */
    updateSettings(patch) {
        this.settings = { ...this.settings, ...patch }
        saveSettings(this.settings)

        if (patch.volume !== undefined) {
            this.audio.setVolume(patch.volume)
        }
        if (patch.shadows !== undefined && this.shadowPrimitive) {
            try {
                this.renderer.update(this.shadowPrimitive, {
                    opacity: patch.shadows ? 0.26 : 0
                })
            } catch (e) {
                /* 渲染器不支持运行时改透明度时忽略 */
            }
        }
        if (patch.particles !== undefined && this.combat) {
            this.combat.fxEnabled = patch.particles
        }
        if (patch.mouseFlight !== undefined) {
            this.mouse?.setEnabled(patch.mouseFlight)
        }
        return this.settings
    }

    /** M23 更新作战配置并持久化（下一局开局生效） */
    updateBattleConfig(cfg) {
        this.battleConfig = cfg
        saveBattleConfig(cfg)
    }

    /** 清空全部本地存档并刷新 */
    resetAllSaves() {
        clearAllSaves()
        window.location.reload()
    }

    /** 选择关卡（开始界面）；待飞状态重置到跑道 */
    selectLevel(id) {
        const level = getLevel(id)
        if (!level) return
        if (!level.free && !isLevelUnlocked(level, this.levelProgress)) {
            this.hud.showToast?.("该关卡尚未解锁")
            return
        }
        this.selectedLevelId = id
        this.level = level
        this.world.setCourse(level.course || "air")
        this.world.setFreeRoam(!!level.free)
        this.model.airspaceLimit = level.free ? Infinity : AIRSPACE_LIMIT
        if (this.state === "ready") {
            this.model.placeOnGround((x, z) => this.world.heightAt(x, z))
            this.combat.hp = this.combat.maxHp
            this.combat.missileAmmo = this.combat.missileStart
        }
        this.hud.setStartLabel?.(
            level.free ? "开始自由飞行" : `开始任务 · ${level.name}`
        )
        this._syncLobbyLevel()
    }

    /** M64 同步底部大厅 CTA 的关卡名 / 副文案。 */
    _syncLobbyLevel() {
        const lv = this.level || FREE_LEVEL
        this.hud.setLobbyLevel?.(
            lv.free ? "自由飞行" : lv.name,
            lv.free ? "无敌人 · 自由驾驶" : "点击开始任务"
        )
    }

    /**
     * M64 大厅点击“开始任务”：先进入短暂的准备/匹配等待，
     * 等待结束由主循环调用 beginRace；等待期间可取消。
     */
    requestStart() {
        if (this.state !== "ready") return
        // 决策 117：蓝图试飞中不允许直接进入任务；先提示退出，避免蓝图几何、
        // 成绩短路与比赛部署流程混用（正常 UI 已隐藏开始按钮，此处为程序化/未来入口兜底）。
        if (this._testFlight) {
            this.hud.flashTip?.("请先退出蓝图试飞，再开始任务")
            return
        }
        this.audio.ensure()
        if (
            document.activeElement &&
            typeof document.activeElement.blur === "function"
        ) {
            document.activeElement.blur()
        }
        const level = this.level || FREE_LEVEL
        this.hud.setLobbyPanelOpen?.(false)
        this.hud.showMatchmaking?.(
            level.free ? "自由飞行" : level.name
        )
        this.startGate.start(performance.now())
    }

    /** 取消开始等待，回到可自由飞行的大厅。 */
    cancelStart() {
        if (!this.startGate.active) return
        this.startGate.cancel()
        this.hud.hideMatchmaking?.()
    }

    /**
     * M64 飞行物理更新（大厅自由飞与任务共用）：
     * R 重置、G 起落架、模型积分、接地/离地提示。
     * 不含战斗 / 计时 / 楼宇坠毁，那些仅在 racing 主流程处理。
     */
    _updateFlightModel(dt, options = {}) {
        // 大厅自由飞不自动推油门（takeoffRoll 是任务起飞滑跑的自动油门）；
        // 任务中 autoTakeoff=true，保留原有“自动加速 + W 抬轮”节奏。
        if (!options.autoTakeoff) this.model.takeoffRoll = false
        if (this.input.consume("KeyR")) {
            const groundY = this.world.heightAt(
                this.model.position[0],
                this.model.position[2]
            )
            this.model.reset(groundY + 5)
            this.combat.resetHp(this.model)
        }

        // G：收放起落架（地面强制放下）
        if (this.input.consume("KeyG")) {
            this.model.toggleGear()
        }

        this.model.update(
            dt,
            this.input,
            (x, z) => this.world.heightAt(x, z)
        )

        // 接地 / 离地事件
        if (this.model.justLanded) {
            this.model.justLanded = false
            this.audio.land()
            this.hud.flashTip("已接地 · 按 S 刹车减速")
        }
        if (this.model.justLifted) {
            this.model.justLifted = false
            this.hud.flashTip("已离地 · 按 G 收起起落架")
        }
    }

    /** 通关后进入下一关 */
    nextLevel() {
        const idx = LEVELS.findIndex((l) => l.id === this.selectedLevelId)
        const next = LEVELS[idx + 1]
        if (!next) return
        this.selectLevel(next.id)
        this.beginRace()
    }

    /** 起飞 / 重新开始 */
    beginRace() {
        // 决策 117：双保险，试飞态不进入正式比赛（正常路径已由 requestStart 拦截）。
        if (this._testFlight) {
            this.hud.flashTip?.("请先退出蓝图试飞，再开始任务")
            return
        }
        this.audio.ensure()
        // M64 若由大厅等待门控触发，先清理等待态
        this.startGate.cancel()
        this.hud.hideMatchmaking?.()
        // 开始飞行前让昵称/留言输入框失焦，避免按键被输入框吞掉
        if (
            document.activeElement &&
            typeof document.activeElement.blur === "function"
        ) {
            document.activeElement.blur()
        }
        const level = this.level || FREE_LEVEL

        this.world.setCourse(level.course || "air")
        this.world.setFreeRoam(!!level.free)
        this.model.airspaceLimit = level.free ? Infinity : AIRSPACE_LIMIT
        this.race.bindWorld(this.world)
        this.world.resetRings()
        const objective = objectiveOf(level)
        this.objective = objective
        // 歼敌型不显示/不要求光环；穿环与混合型按关卡环数激活
        const activeRings = objective === "clear" ? 0 : level.rings
        this.world.setActiveRingCount(activeRings)
        this.race.setObjective(objective)
        if (objective !== "clear") {
            this.race.setTargetCount(level.rings)
        }

        if (level.startAir && level.startPos) {
            // 城市峡谷等关卡：直接空中进入航线
            this.model.reset(level.startPos[1], false)
            this.model.position = [
                level.startPos[0],
                level.startPos[1],
                level.startPos[2]
            ]
            this.model.yaw = level.startYaw || 0
            this.model._updateTrig?.()
            this.model.gearDown = false
            this.model.gearAnim = 0
            this._buildingCrash = false
        } else {
            // 从跑道地面滑跑开始
            const startGround = this.world.heightAt(
                this.model.position[0],
                this.model.position[2]
            )
            this.model.reset(startGround + GEAR_HEIGHT, true)
        }

        // 关卡波次与敌机强度（M23：叠加玩家选择的难度 / 数量 / 模式）
        const battle = resolveBattle(level, this.battleConfig)
        // 自由飞行是探索模式，顶部标签不显示“单人任务”
        if (level.free) battle.modeName = "自由飞行"
        this.battle = battle
        this.combat.setLevelConfig({
            maxWave: level.maxWave,
            waveSizeBase: battle.waveSizeBase,
            enemyHpScale: battle.enemyHpScale,
            enemySpeedScale: battle.enemySpeedScale,
            enemyFireScale: battle.enemyFireScale,
            versus: battle.mode === "versus"
        })
        this.combat.reset(this.model)
        // M48 敌机索敌/子弹命中需要访问僚机状态
        this.combat.allyManager = this.allies

        // M23.2 合作模式：按作战配置部署 AI 僚机；单人/对战暂为 0 架
        this.allies.setCount(battle.allyCount || 0)
        this.allies.reset(this.model)
        this.hud.setAllies?.(battle.allyCount || 0)

        this.hud.setBattleTag(battle)

        // M39 限时空战：目标击落数 + 隐藏关卡任务条（改用顶部进度胶囊）
        this._versusTarget =
            battle.mode === "versus" ? calcVersusTarget(this.battleConfig) : 0
        if (battle.mode === "versus") {
            this.hud.hideMission?.()
            this.hud.setRingsVisible?.(false)
            this.hud.setVersusGoal?.(0, this._versusTarget)
            // M44 红蓝比分与助攻初始化为 0
            this.hud.setVersusScore?.(0, 0, 0)
            // M46 战机生命（被击坠消耗，撞楼不耗）
            this.hud.setVersusLives?.(
                battle.lives || VERSUS_LIVES,
                battle.lives || VERSUS_LIVES
            )
        } else {
            this.hud.setRingsVisible?.(true)
            this.hud.setVersusGoal?.(0, 0)
            this.hud.setVersusLives?.(0, 0)
        }

        // 模式/难度由顶部常驻胶囊展示，数量由「剩余」实时显示；
        // 横幅只保留简短动作提示，避免长副标题与前方光环/导航标重叠。
        if (battle.mode === "versus") {
            this.hud.showWaveBanner(
                "限时击落",
                `目标 ${this._versusTarget} 架 · 时间到结算`
            )
        } else {
            this.hud.showWaveBanner("第 1 波", "消灭全部敌机")
        }
        this.race.start()
        this.state = "racing"
        this._wasCrashed = false
        this._timeLimit = battle.timeLimit || level.timeLimit || 0
        // M40 限时赛：累计坠机扣时与坠机次数（每局重置）
        this._timePenalty = 0
        this._versusDeaths = 0
        // M46 战机生命与出局延迟（每局重置）
        this._versusLives =
            battle.mode === "versus"
                ? battle.lives || VERSUS_LIVES
                : 0
        this._eliminatePending = false
        this._eliminateDelay = 0
        this._lastTeamResult = ""
        this._levelFinished = false
        this.hud.hideReady()
        this.hud.hideResult()
        this.hud.hidePause?.()
        // M39 限时赛用顶部目标胶囊，不显示关卡光环/歼敌任务条
        if (battle.mode !== "versus") this.hud.showMission?.(level)
        this.audio.start()
    }

    /** M52 暂停：冻结模拟、释放鼠标与开火、弹出暂停菜单 */
    pauseRace() {
        if (this.state !== "racing") return
        this.state = "paused"
        this.mouse?.setActive(false)
        this.input.clearVirtual()
        this.audio.setEngine?.(0, 0, false)
        this.hud.showPause?.()
    }

    /** M52 继续：恢复 racing，鼠标摇杆由下一帧 setActive(true) 自动接管 */
    resumeRace() {
        if (this.state !== "paused") return
        this.state = "racing"
        this.hud.hidePause?.()
    }

    /** M52 放弃当前对局，回到任务大厅（不写成绩、不结算） */
    exitToMenu() {
        // 决策 117：试飞本就停在 ready 大厅，退出时恢复官方整机即可，不走比赛退出流程。
        if (this._testFlight) {
            this.exitBlueprintTestFlight()
            return
        }
        if (
            this.state !== "racing" &&
            this.state !== "paused" &&
            this.state !== "finished"
        ) {
            return
        }
        this.hud.hidePause?.()
        this.hud.hideResult?.()
        this.hud.hideMission?.()
        // 把飞机放回当前位置的跑道地面，避免大厅背景停在半空/残骸姿态
        const groundY = this.world.heightAt(
            this.model.position[0],
            this.model.position[2]
        )
        this.model.reset(groundY + GEAR_HEIGHT, true)
        this.combat.reset(this.model)
        this.allies?.reset(this.model)
        this._levelFinished = false
        this._eliminatePending = false
        this.startGate.cancel()
        this.state = "ready"
        this.mouse?.setActive(false)
        this.input.clearVirtual()
        this.audio.setEngine?.(0, 0, false)
        this.hud.showReady()
    }

    /**
     * 决策 116：从蓝图编辑器进入本地试飞。
     *
     * 与正式任务的区别：停在 ready 大厅自由飞分支（无敌人 / 光环 / 计时 / 结算），
     * 不调用 _submitResult、不写最佳成绩与排行榜；几何用蓝图烘焙件替换官方整机，
     * 性能默认沿用当前选中官方机型，仅在实验开关开启时按蓝图参数派生（决策 136）。
     */
    startBlueprintTestFlight(payload) {
        if (!payload || !Array.isArray(payload.parts) || !payload.parts.length) {
            return
        }
        // 重复进入（理论上编辑器关闭后才能再次触发）：先恢复上一架蓝图机。
        if (this._testFlight) this._restoreOfficialPlane()

        // 清掉开始等待 / 结算 / 暂停 / 任务条，回到可自由飞行的 ready 态。
        this.startGate?.cancel?.()
        this.hud.hideMatchmaking?.()
        this.hud.hideResult?.()
        this.hud.hidePause?.()
        this.hud.hideMission?.()
        this.hud.setRingsVisible?.(false)

        // 缓存并移除官方整机图元，再挂蓝图烘焙飞机。
        if (!this._officialPlane) this._officialPlane = this.plane
        this._officialPlane.dispose(this.renderer)

        const bpPlane = PlaneGeometry.fromBakedParts(payload.parts, {
            liveryColors: payload.liveryColors
        })
        bpPlane.addTo(this.renderer)
        this.plane = bpPlane

        // D5-B（决策 136）：实验性蓝图 perf 派生，默认关闭。
        // 开启方式：URL ?bpPerf=1，或 localStorage[sky-route-bp-perf-v1]=1。
        // 关闭时完全沿用当前官方机型 perf，历史试飞手感不变。
        const bpPerfEnabled = isBlueprintPerfEnabled({
            search:
                typeof window !== "undefined" && window.location
                    ? window.location.search
                    : "",
            storage:
                typeof window !== "undefined" && window.localStorage
                    ? window.localStorage
                    : null
        })
        let bpPerfFactors = null
        if (this.aircraft && this.model.setPerf) {
            const resolved = resolveBlueprintTestPerf(
                payload.blueprint,
                this.aircraft,
                bpPerfEnabled
            )
            this.model.setPerf(resolved.perf)
            bpPerfFactors = resolved.factors
            if (bpPerfEnabled && bpPerfFactors) {
                console.info("[bp-perf] 蓝图试飞性能派生已启用", bpPerfFactors)
            }
        }

        // 跑道地面姿态、起落架放下，避免从空中/残骸姿态开始。
        const groundY = this.world.heightAt(
            this.model.position[0],
            this.model.position[2]
        )
        this.model.reset(groundY + GEAR_HEIGHT, true)
        this.model.gearDown = true
        this.model.gearAnim = 1
        this.combat?.reset?.(this.model)
        this.allies?.reset?.(this.model)

        this.state = "ready"
        this._levelFinished = false
        this._wasCrashed = false
        this._eliminatePending = false
        this._timeLimit = 0
        this.audio.ensure?.()

        // 隐藏大厅抽屉 / 底部开始 CTA，显示飞行 HUD；顶部机型名换成蓝图名。
        this.hud.hideReady?.()
        const bpName =
            payload.blueprint && payload.blueprint.name
                ? String(payload.blueprint.name)
                : "未命名蓝图"
        this.hud.setLobbyAircraft?.(`蓝图 · ${bpName}`)

        this._testFlight = {
            blueprintId:
                (payload.blueprint && payload.blueprint.id) || null,
            name: bpName,
            startedAt: performance.now(),
            perfFactors: bpPerfFactors
        }
        this._showTestFlightBar(bpName)
        this.hud.flashTip?.(
            "蓝图试飞：W 加速、鼠标 / 方向键操控、G 起落架、C 座舱；本地自由飞行，不记录成绩",
            3.4
        )
    }

    /** 退出蓝图试飞：移除蓝图机、恢复官方整机与机库大厅。 */
    exitBlueprintTestFlight() {
        if (!this._testFlight) return
        this._hideTestFlightBar()
        this._restoreOfficialPlane()
        this._testFlight = null

        const groundY = this.world.heightAt(
            this.model.position[0],
            this.model.position[2]
        )
        this.model.reset(groundY + GEAR_HEIGHT, true)
        this.combat?.reset?.(this.model)
        this.allies?.reset?.(this.model)

        this.state = "ready"
        this._levelFinished = false
        this._wasCrashed = false
        this._eliminatePending = false
        this.startGate?.cancel?.()
        this.hud.hideResult?.()
        this.hud.hidePause?.()
        this.hud.hideMission?.()
        this.hud.showReady?.()
        this.hud.setLobbyAircraft?.(this.aircraft.name)
    }

    /** 把当前蓝图机从场景移除，并把缓存的官方整机重新挂回 renderer。 */
    _restoreOfficialPlane() {
        if (this.plane && this.plane !== this._officialPlane) {
            this.plane.dispose(this.renderer)
        }
        if (this._officialPlane) {
            // 进入试飞时已 dispose 其图元；parts/base 仍在，重新 addTo 生成新 primitive。
            this._officialPlane.addTo(this.renderer)
            this.plane = this._officialPlane
        }
        // 决策 138：同步恢复官方机型 perf。否则实验开关开启时，派生系数会残留在
        // FlightModel 上，退出试飞后不切机型直接开始正式任务也会沿用蓝图手感。
        if (this.model && this.model.setPerf) {
            this.model.setPerf(restoreOfficialPerf(this.aircraft))
        }
    }

    _showTestFlightBar(name) {
        this._hideTestFlightBar()
        const bar = document.createElement("div")
        bar.className = "testflight-bar"

        const dot = document.createElement("span")
        dot.className = "testflight-dot"
        const title = document.createElement("span")
        title.className = "testflight-title"
        title.textContent = `蓝图试飞 · ${name}`
        const sub = document.createElement("span")
        sub.className = "testflight-sub"
        sub.textContent = "本地自由飞行 · 不记录成绩"
        const exit = document.createElement("button")
        exit.type = "button"
        exit.className = "testflight-exit"
        exit.textContent = "退出试飞"
        exit.addEventListener("click", () => this.exitBlueprintTestFlight())

        bar.append(dot, title, sub, exit)
        this.container.appendChild(bar)
        this._testFlightBar = bar
    }

    _hideTestFlightBar() {
        if (this._testFlightBar && this._testFlightBar.parentNode) {
            this._testFlightBar.parentNode.removeChild(this._testFlightBar)
        }
        this._testFlightBar = null
    }

    /** 穿完目标环数：自由模式走原结算，关卡模式计算星级与进度 */
    _onRaceFinish(event) {
        if (this._levelFinished) return
        this._levelFinished = true
        this.state = "finished"
        this.audio.finish()

        const level = this.level
        if (!level || level.free) {
            this.hud.hideMission?.()
            this.hud.showResult(event)
            this._submitResult(event, 0)
            return
        }

        const hpRatio =
            this.combat.maxHp > 0
                ? this.combat.hp / this.combat.maxHp
                : 1
        const stars = calcStars(level, {
            time: event.time,
            hpRatio
        })
        const record = recordLevelResult(level, {
            time: event.time,
            stars
        })
        this.levelProgress = loadLevelProgress()

        const idx = LEVELS.findIndex((l) => l.id === level.id)
        const hasNext = idx >= 0 && idx + 1 < LEVELS.length

        this.hud.showLevelResult({
            success: true,
            level,
            time: event.time,
            best: record.best,
            isBest: record.isBest,
            maxCombo: event.maxCombo,
            kills: this.combat.kills,
            stars: record.stars,
            unlockedNext: record.unlockedNext,
            hasNext
        })
        this._submitResult(event, record.stars)
    }

    /** M34 歼敌型：最终波肃清后立即结算；混合型需同时满足光环 */
    _onAllWavesCleared() {
        if (this.state !== "racing" || this._levelFinished) return
        const objective = this.objective || "rings"
        if (objective === "clear") {
            const ev = this.race.finishNow()
            if (ev) this._onRaceFinish(ev)
            return
        }
        if (objective === "mixed") {
            if (this.race.ringsComplete) {
                const ev = this.race.finishNow()
                if (ev) this._onRaceFinish(ev)
            } else {
                this.hud.showWaveBanner?.("敌机已肃清", "继续穿越剩余光环")
            }
        }
    }

    /** M34 混合型：光环穿满后，若敌机也已肃清则立即结算 */
    _onRingsComplete() {
        if (this.state !== "racing" || this._levelFinished) return
        if (this.objective !== "mixed") return
        if (this.combat && this.combat.allWavesCleared) {
            const ev = this.race.finishNow()
            if (ev) this._onRaceFinish(ev)
        } else {
            this.hud.showWaveBanner?.("光环已完成", "肃清剩余敌机即可通关")
        }
    }

    /** M24 通关后把成绩上报到服务器；失败/离线均静默，不影响结算 */
    _submitResult(event, stars) {
        // 决策 116：蓝图试飞为本地自由飞行，绝不写成绩 / 排行榜 / 最佳纪录。
        if (this._testFlight) return
        try {
            const level = this.level
            const battle = this.battle || {}
            api.submitScore({
                levelId: level ? level.id : "free",
                score: Math.round(this.combat?.score || 0),
                time: Math.round(event?.time || 0),
                stars: stars || 0,
                kills: this.combat?.kills || 0,
                deaths: this._versusDeaths || 0,
                assists: this.combat?.assists || 0,
                // M46 阵营战绩与被击落/队伍胜负（非 versus 时为 0/空）
                redKills: this.combat?.teamKills?.[1] || 0,
                blueKills: this.combat?.teamKills?.[2] || 0,
                shotdowns: this.combat?.shotdowns || 0,
                teamResult: this._lastTeamResult || "",
                mode: battle.mode || "solo",
                difficulty: battle.difficulty || "normal"
            }).catch(() => {})
        } catch (e) {
            /* 上报失败不阻断流程 */
        }
    }

    /** M39 限时空战结束：时间到按击落目标判定；M46 被击坠耗尽生命则出局 */
    _finishVersus(reason = "time") {
        if (this._levelFinished) return
        this._levelFinished = true
        this.state = "finished"
        this.audio.finish()

        const kills = this.combat?.kills || 0
        const target = this._versusTarget || 0
        const eliminated = reason === "shotdown"
        // M46 出局即个人失败；时间到仍按击落目标判定
        const win = !eliminated && kills >= target
        // M44 队伍比分与助攻（玩家固定红队）
        const teamScore = this.combat?.getVersusScore
            ? this.combat.getVersusScore()
            : { red: 0, blue: 0, assists: 0, shotdowns: 0 }
        // M46 队伍胜负：出局强制蓝胜；时间到按红蓝击杀比分
        const teamOutcome = eliminated
            ? "blue"
            : teamScore.red > teamScore.blue
                ? "red"
                : teamScore.red < teamScore.blue
                    ? "blue"
                    : "draw"
        this._lastTeamResult = teamOutcome
        // M41 按难度+时长记录本地最佳击落
        const versusRecord = recordVersusResult({
            difficulty: this.battle?.difficulty,
            timeLimit: this._timeLimit,
            kills,
            score: this.combat?.score || 0,
            time: this.race.time
        })
        this.hud.showVersusResult({
            win,
            finishReason: reason,
            kills,
            target,
            time: this.race.time,
            // M40 限时赛不穿环，最大连击取击杀连击峰值
            maxCombo: this.combat?.maxCombo || 0,
            deaths: this._versusDeaths || 0,
            // M46 被敌机击落次数与剩余战机
            shotdowns: teamScore.shotdowns || 0,
            lives: this._versusLives || VERSUS_LIVES,
            bestKills: versusRecord.best?.kills || 0,
            isNewBest: versusRecord.isNewBest,
            redKills: teamScore.red,
            blueKills: teamScore.blue,
            assists: teamScore.assists,
            teamOutcome
        })
        this._submitResult({ time: this.race.time }, win ? 3 : 0)
    }

    /** 超时失败 */
    _failLevel(reason) {
        if (this._levelFinished) return
        this._levelFinished = true
        this.state = "finished"
        this.audio.crash()
        this.hud.showLevelResult({
            success: false,
            reason,
            level: this.level,
            time: this.race.time,
            maxCombo: this.race.maxCombo,
            kills: this.combat.kills,
            stars: 0,
            hasNext: false
        })
    }

    /** 假阴影贴地并随飞行高度衰减；坠毁时隐藏 */
    _updateShadow() {
        if (!this.shadowPrimitive) return
        const m = this.model
        if (m.crashed) {
            this.renderer.update(this.shadowPrimitive, { opacity: 0 })
            return
        }
        const ground = this.world.heightAt(m.position[0], m.position[2])
        const y = Math.max(ground, 0.08) + 0.05
        const hAbove = Math.max(0, m.position[1] - ground)
        const opacity = Math.max(0.05, 0.3 - hAbove * 0.006)
        const base = this._shadowBase
        const out = this._shadowOut
        for (let i = 0; i < base.length; i++) {
            out[i][0] = base[i][0] + m.position[0]
            out[i][1] = base[i][1] + y
            out[i][2] = base[i][2] + m.position[2]
        }
        this.renderer.update(this.shadowPrimitive, {
            vertices: out,
            opacity
        })
    }

    /** C 键循环切换视角，并同步座舱内饰 / HUD 姿态仪 */
    _cycleView() {
        this.viewMode = (this.viewMode + 1) % VIEW_MODES.length
        this._camDist = null
        const view = VIEW_MODES[this.viewMode]
        const cockpit = view.id === "cockpit"
        this.plane.setCockpitVisible(this.renderer, cockpit)
        this.hud.setView(view.name)
        this.hud.setAttitude(this.model, cockpit)
    }

    /** M31 切换鼠标摇杆飞行（设置持久化） */
    _toggleMouseFlight() {
        const next = !this.settings.mouseFlight
        this.updateSettings({ mouseFlight: next })
        this.hud.showToast?.(
            next
                ? "鼠标飞行已开启：移动鼠标操纵，左键开火，右键拖拽环视"
                : "鼠标飞行已关闭，可继续使用键盘"
        )
    }

    /** 按当前视角模式更新相机；座舱模式相机位于座舱内并沿机头方向 */
    _updateCamera(dt) {
        const m = this.model
        const p = m.position
        const f = m.forward
        const camera = this.renderer.camera
        const view = VIEW_MODES[this.viewMode]

        if (view.id === "cockpit") {
            // 眼睛位于座舱中后部（座椅位置），仪表板在前方约 1m
            m.transform(0, 0.6, 0.05, this._cockpitEye)
            const eye = this._cockpitEye
            const dist = 30
            camera.distance = dist
            // 视线 = -球面偏移方向，故 alpha=-pitch、beta=yaw
            camera.alpha = (-m.pitch * 180) / Math.PI
            camera.beta = (m.yaw * 180) / Math.PI
            camera.center = [
                eye[0] + f[0] * dist,
                eye[1] + f[1] * dist,
                eye[2] + f[2] * dist
            ]
        } else {
            const horizontalLen = Math.hypot(f[0], f[2]) || 1
            const hx = f[0] / horizontalLen
            const hz = f[2] / horizontalLen
            camera.distance = view.distance
            camera.alpha = view.alpha + (this.mouse?.orbitPitch || 0)
            camera.center = [
                p[0] + hx * view.lookX,
                p[1] + view.lookY + f[1] * view.lookF,
                p[2] + hz * view.lookX
            ]
            camera.beta =
                (m.yaw * 180) / Math.PI + (this.mouse?.orbitYaw || 0)

            // 相机碰撞：飞机→眼位被地形/楼宇挡住时逐级拉近，并做平滑
            let targetDist = view.distance
            for (let i = 0; i < 10; i++) {
                camera.distance = targetDist
                const eye = camera.eye()
                if (
                    this.world.cameraSegmentClear(
                        p[0],
                        p[1],
                        p[2],
                        eye[0],
                        eye[1],
                        eye[2]
                    )
                ) {
                    break
                }
                targetDist = Math.max(3.2, targetDist - 1.7)
            }
            this._camDist =
                this._camDist == null
                    ? targetDist
                    : this._camDist +
                      (targetDist - this._camDist) * Math.min(1, dt * 10)
            camera.distance = this._camDist
        }

        // 受击 / 爆炸相机震动（随机偏移并快速衰减）
        if (this.shake > 0.001) {
            camera.center[0] += (Math.random() - 0.5) * this.shake * 1.5
            camera.center[1] += (Math.random() - 0.5) * this.shake * 1.1
            this.shake = Math.max(0, this.shake - dt * 2.4)
        }

        // 加力时 FOV 轻微扩张，营造速度感
        const targetFov = view.fov + this._boost * 8
        camera.fov += (targetFov - camera.fov) * Math.min(1, dt * 3)
    }

    /** 计算下一环的屏幕导航数据（render 之后调用） */
    _computeNav() {
        if (this.state !== "racing") return null
        // 歼敌型没有导航光环
        if (this.objective === "clear") return null
        const target = this.race.targetRing
        if (!target) return null

        const camera = this.renderer.camera
        const eye = camera.eye()
        const center = camera.center

        const fx = center[0] - eye[0]
        const fy = center[1] - eye[1]
        const fz = center[2] - eye[2]
        const fl = Math.hypot(fx, fy, fz) || 1

        const tx = target.x - eye[0]
        const ty = target.y - eye[1]
        const tz = target.z - eye[2]
        const front = (tx * fx + ty * fy + tz * fz) / fl > 0

        const [sx, sy] = this.renderer.project(target.x, target.y, target.z)

        const p = this.model.position
        const dist = Math.hypot(
            target.x - p[0],
            target.y - p[1],
            target.z - p[2]
        )

        return { sx, sy, front, dist }
    }

    /** 太阳投影到屏幕（相机后方时隐藏） */
    _updateSun() {
        const camera = this.renderer.camera
        const eye = camera.eye()
        const center = camera.center

        const fx = center[0] - eye[0]
        const fy = center[1] - eye[1]
        const fz = center[2] - eye[2]
        const fl = Math.hypot(fx, fy, fz) || 1
        const front =
            (SUN_DIR[0] * fx + SUN_DIR[1] * fy + SUN_DIR[2] * fz) / fl > 0

        if (!front) {
            this.hud.setSun(null)
            return
        }

        const wx = eye[0] + SUN_DIR[0] * 700
        const wy = eye[1] + SUN_DIR[1] * 700
        const wz = eye[2] + SUN_DIR[2] * 700
        const [sx, sy] = this.renderer.project(wx, wy, wz)
        this.hud.setSun(sx, sy)
    }

    _recordDamageSource(from) {
        if (!from) return
        this._damageSource = from
        this._damageSourceTime = this._elapsed
    }

    /** 把最近一次伤害来源投影到屏幕边缘，指示攻击方向 */
    _updateDamageDirection() {
        if (
            this.state !== "racing" ||
            !this._damageSource ||
            this._elapsed - this._damageSourceTime > 0.8
        ) {
            this.hud.setDamageDirection(null)
            return
        }
        const camera = this.renderer.camera
        const eye = camera.eye()
        const center = camera.center
        const fx = center[0] - eye[0]
        const fy = center[1] - eye[1]
        const fz = center[2] - eye[2]
        const fl = Math.hypot(fx, fy, fz) || 1
        const tx = this._damageSource[0] - eye[0]
        const ty = this._damageSource[1] - eye[1]
        const tz = this._damageSource[2] - eye[2]
        const front = (tx * fx + ty * fy + tz * fz) / fl > 0
        const [sx, sy] = this.renderer.project(
            this._damageSource[0],
            this._damageSource[1],
            this._damageSource[2]
        )
        this.hud.setDamageDirection({ sx, sy, front })
    }

    _loop(now) {
        const dt = Math.min(0.05, (now - this._lastTime) / 1000)
        this._lastTime = now
        this._elapsed += dt

        // M31 鼠标控制：比赛与大厅自由飞注入摇杆；抽屉/等待遮罩打开时关闭
        const inFlight = canUseMouseFlight(
            this.state,
            this._lobbyPanelOpen || this.startGate.active
        )
        this.mouse?.setActive(inFlight)
        this.mouse?.update(dt)
        if (inFlight && this.mouse) {
            this.input.setAxis("pitch", this.mouse.stickY)
            this.input.setAxis("roll", this.mouse.stickX)
            this.input.setAxis("yaw", this.mouse.stickX)
        } else {
            this.input.clearVirtual()
        }

        // M52 暂停：Esc/P 切换；暂停时冻结全部模拟，仅保持画面与恢复按键
        if (
            this.state === "racing" &&
            (this.input.consume("Escape") || this.input.consume("KeyP"))
        ) {
            this.pauseRace()
        }
        if (this.state === "paused") {
            if (
                this.input.consume("Escape") ||
                this.input.consume("KeyP")
            ) {
                this.resumeRace()
            }
            this.renderer.render()
            this.input.endFrame()
            this._rafId = requestAnimationFrame(this._loop)
            return
        }

        if (this.state === "ready") {
            // M64 大厅：开始等待倒计时，或直接自由飞行（无敌人/计时/任务）
            if (this.startGate.active) {
                const done = this.startGate.update(dt, performance.now())
                this.hud.setMatchProgress?.(this.startGate.progress)
                if (done) this.beginRace()
            } else {
                this._updateFlightModel(dt)
                // 决策 117：无敌人自由飞（大厅自由驾驶 / 蓝图试飞）开放机炮。
                // 只推进玩家子弹与开火反馈，不跑波次、敌机、导弹、补给与结算。
                if (!this.model.crashed) {
                    const freeWeaponEvents =
                        this.combat.updateFreeFlightWeapons(
                            dt,
                            this.model,
                            this.input
                        )
                    for (const ce of freeWeaponEvents) {
                        if (ce.type === "shoot") {
                            this.audio.shoot()
                            this.hud.flashCrosshair()
                        }
                    }
                }
            }
        } else {
            this._updateFlightModel(dt, { autoTakeoff: true })

            // M22 楼宇碰撞：撞楼即坠毁；坠毁动画期间把残骸移到城市入口，避免原地反复撞楼
            if (
                !this.model.crashed &&
                this.state === "racing" &&
                this.world.buildings.length
            ) {
                const pp = this.model.position
                if (this.world.collideBuilding(pp[0], pp[1], pp[2], 1.0)) {
                    this.model.crash("撞击楼宇")
                    this._buildingCrash = true
                    this.shake = Math.max(this.shake, 0.8)
                }
            }
            if (this._buildingCrash && this.model.crashed) {
                // M33 城市北移后，残骸移到新城南入口（与 l7 startPos 一致）
                this.model.position[0] = -13
                this.model.position[2] = -120
            }

            const event = this.race.update(dt, this.model)
            if (event && event.type === "ring") {
                this.audio.ring(event.combo)
                this.hud.flashRing(event.combo)
            } else if (event && event.type === "ringsComplete") {
                this._onRingsComplete()
            } else if (event && event.type === "finish") {
                this._onRaceFinish(event)
            }

            // 关卡限时失败（M40：限时赛把坠机扣时计入有效用时）
            if (
                this.state === "racing" &&
                isVersusTimeUp(
                    this._timeLimit,
                    this.race.time,
                    this._timePenalty || 0
                )
            ) {
                // M39 限时空战：时间到按击落目标结算，而非关卡失败
                if (this.battle?.mode === "versus") {
                    this._finishVersus()
                } else {
                    this._failLevel("任务超时")
                }
            }

            // M46 被击坠耗尽生命：保留短暂坠毁反馈后以"出局"结算；时间到优先
            if (
                this.state === "racing" &&
                this._eliminatePending
            ) {
                this._eliminateDelay -= dt
                if (this._eliminateDelay <= 0) {
                    this._eliminatePending = false
                    this._finishVersus("shotdown")
                }
            }

            if (this.state === "racing") {
                const combatEvents = this.combat.update(
                    dt,
                    this.model,
                    true,
                    this.input
                )
                // M23.2 僚机在敌机更新后行动，命中/击杀事件并入同一套反馈
                const allyEvents = this.allies.update(
                    dt,
                    this.model,
                    this.combat,
                    !this.model.crashed
                )
                const allEvents = combatEvents.concat(allyEvents)
                // M44 同步红蓝比分/助攻到顶部 HUD（Hud 内部按值 diff）
                this.hud.setVersusScore?.(
                    this.combat.teamKills?.[1] || 0,
                    this.combat.teamKills?.[2] || 0,
                    this.combat.assists || 0
                )
                let killedThisFrame = false
                for (const ce of allEvents) {
                    if (ce.type === "shoot") {
                        this.audio.shoot()
                        this.hud.flashCrosshair()
                    } else if (ce.type === "hit") {
                        this.audio.hit()
                        this.hud.flashHit(false)
                    } else if (ce.type === "kill") {
                        killedThisFrame = true
                        this.audio.explosion()
                        this.hud.flashKill(ce.combo, ce.score)
                        this.hud.flashHit(true)
                    } else if (ce.type === "damage") {
                        this.audio.explosion()
                        this.hud.flashDamage()
                        if (ce.shieldAbsorbed > 0) this.hud.flashShield()
                        this.shake = Math.max(this.shake, 0.55)
                        this._recordDamageSource(ce.from)
                    } else if (ce.type === "enemyHit") {
                        this.audio.playerHit()
                        this.hud.flashDamage()
                        if (ce.shieldAbsorbed > 0) this.hud.flashShield()
                        this.shake = Math.max(this.shake, 0.3)
                        this._recordDamageSource(ce.from)
                    } else if (ce.type === "enemyShoot") {
                        this.audio.enemyShoot()
                    } else if (ce.type === "missile") {
                        this.audio.missile()
                    } else if (ce.type === "missileHit") {
                        // 同帧已有击杀爆炸时不重复播放
                        if (!killedThisFrame) {
                            this.audio.explosion(0.18)
                            this.shake = Math.max(this.shake, 0.25)
                        }
                    } else if (ce.type === "waveClear") {
                        this.audio.waveClear()
                        if (ce.final) {
                            this.hud.showWaveBanner("全部波次肃清", "正在结算…")
                            this._onAllWavesCleared()
                        } else {
                            this.hud.showWaveBanner(
                                "波次肃清",
                                `血量 +${ce.heal} · 导弹补给 · 下一波 ${ce.delay}s`
                            )
                        }
                    } else if (ce.type === "waveStart") {
                        this.audio.waveStart()
                        this.hud.showWaveBanner(
                            `第 ${ce.wave} 波`,
                            `敌机 ${ce.count} 架`
                        )
                    } else if (ce.type === "pickup") {
                        this.audio.pickup()
                        const pickupMap = {
                            ammo: [`导弹补给 +${ce.amount}`, "#67e8f9"],
                            shield: [`护盾 +${ce.amount}`, "#93c5fd"],
                            health: [`机体修复 +${ce.amount}`, "#86efac"]
                        }
                        const [text, color] =
                            pickupMap[ce.kind] ||
                            [`补给 +${ce.amount}`, "#e2e8f0"]
                        this.hud.showPickup(text, color)
                    } else if (ce.type === "allyDown") {
                        this.audio.explosion()
                        this.combat?._explode?.(ce.pos, 26, true)
                        this.shake = Math.max(this.shake, 0.4)
                        this.hud.showToast?.(
                            `僚机被击坠 · ${ALLY_RESPAWN}s 后重生`
                        )
                    } else if (ce.type === "allyRespawn") {
                        this.audio.pickup()
                        this.hud.showToast?.("僚机已归队")
                    }
                }
                // M48 同步僚机血量/重生状态到顶部 HUD（Hud 内部按值 diff）
                this.hud.setAllies?.(this.allies.getHudStates())
            }

            if (this.model.crashed && !this._wasCrashed)  {
                this.audio.crash()
                this.hud.flashCrash()
                // M40 限时赛：坠机清连击、累计扣时；重生由 FlightModel.crashTimer 自动完成
                if (this.battle?.mode === "versus") {
                    this._versusDeaths = (this._versusDeaths || 0) + 1
                    this._timePenalty =
                        (this._timePenalty || 0) + VERSUS_CRASH_PENALTY
                    if (this.combat) {
                        this.combat.combo = 0
                        this.combat.comboTimer = 0
                    }
                    // M46 仅"被敌机击落"消耗战机并计入蓝队击杀；撞楼/硬着陆只扣时
                    const shotDown =
                        this.model.crashReason === "被敌机击落"
                    if (shotDown && this.combat) {
                        const { shotdowns } =
                            this.combat.recordPlayerShotDown()
                        const totalLives =
                            this._versusLives || VERSUS_LIVES
                        const livesLeft = Math.max(0, totalLives - shotdowns)
                        this.hud.setVersusLives?.(livesLeft, totalLives)
                        this.hud.setVersusScore?.(
                            this.combat.teamKills?.[1] || 0,
                            this.combat.teamKills?.[2] || 0,
                            this.combat.assists || 0
                        )
                        this.hud.setCrashPenalty?.(
                            VERSUS_CRASH_PENALTY,
                            { shotDown: true, livesLeft }
                        )
                        if (isVersusEliminated(shotdowns, totalLives)) {
                            this._eliminatePending = true
                            this._eliminateDelay =
                                VERSUS_ELIMINATE_DELAY
                        }
                    } else {
                        this.hud.setCrashPenalty?.(
                            VERSUS_CRASH_PENALTY,
                            { shotDown: false }
                        )
                    }
                }
            }
            if (this._wasCrashed && !this.model.crashed) {
                // 坠毁重生后恢复血量
                this.combat.resetHp(this.model)
                this._buildingCrash = false
            }
            this._wasCrashed = this.model.crashed
        }

        // 加力平滑
        const boosting = this.model.throttle > 0.95
        this._boost += ((boosting ? 1 : 0) - this._boost) * Math.min(1, dt * 3)

        // M65：先处理视角切换并更新相机矩阵，飞机 CPU 光照才能使用本帧相机位置
        if (this.input.consume("KeyC")) this._cycleView()
        if (this.input.consume("KeyM")) this._toggleMouseFlight()
        this._updateCamera(dt)
        this.renderer.camera.update()
        const eye = this.renderer.camera.eye()

        this.plane.update(this.model, this.renderer, {
            throttle: this.model.throttle,
            boost: boosting,
            time: this._elapsed,
            eye,
            lightDir: this.renderer.light.direction,
            lightColor: this.renderer.light.color,
            // 黄昏冷天空 / 暖地面的半球环境（线性）
            sky: [0.32, 0.42, 0.6],
            ground: [0.16, 0.13, 0.11]
        })
        this._updateShadow()

        const _wp = this.model.position
        const _wf = this.model.forward
        this.world.update(
            dt,
            _wp[0],
            _wp[2],
            _wf ? _wf[0] : 0,
            _wf ? _wf[2] : -1
        )

        this.renderer.render()

        const nav = this._computeNav()
        this.hud.update(
            this.model,
            this.race,
            this.state,
            nav,
            this.combat
        )
        if (this.state === "racing") {
            if (this.battle?.mode === "versus") {
                this.hud.setVersusGoal?.(
                    this.combat.kills,
                    this._versusTarget
                )
                // M40 顶部大时钟显示剩余时间（含坠机扣时），最后 10 秒警示
                const remaining = calcVersusRemaining(
                    this._timeLimit,
                    this.race.time,
                    this._timePenalty || 0
                )
                this.hud.setVersusClock?.(
                    remaining,
                    VERSUS_CLOCK_URGENT
                )
            } else if (this.level && !this.level.free) {
                this.hud.updateMission(this.race, this._timeLimit, this.combat)
            }
        }
        this.hud.updateViewToast(dt)
        this.hud.setAttitude(
            this.model,
            VIEW_MODES[this.viewMode].id === "cockpit"
        )
        this._updateSun()
        this.hud.setBoost(this._boost)

        // 导弹锁定框（仅比赛中显示）
        if (this.state === "racing") {
            this.hud.setLock(this.combat.getLockInfo(this.renderer))
        } else {
            this.hud.setLock(null)
        }

        this.hud.updateFloaters(this.combat.getFloaters(), this.renderer)
        this._updateDamageDirection()

        this.audio.setEngine(
            this.model.throttle,
            this.model.speed,
            canFlyInState(this.state) && !this.startGate.active
        )

        this.input.endFrame()
        this._rafId = requestAnimationFrame(this._loop)
    }

    dispose() {
        cancelAnimationFrame(this._rafId)
        window.removeEventListener("resize", this._onResize)
        document.removeEventListener("visibilitychange", this._onVisibility)
        window.removeEventListener("blur", this._onWindowBlur)
        this.mouse?.dispose()
        this.input.dispose()
        this._hideTestFlightBar()
        this.editorUI?.destroy()
        this.renderer.dispose()
        if (this.audio.ctx) {
            this.audio.ctx.close().catch(() => {})
        }
    }
}
