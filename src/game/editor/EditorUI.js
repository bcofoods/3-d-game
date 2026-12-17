/**
 * M63c 蓝图编辑器 UI（三栏骨架 + 蓝图级管理 + 部件编辑接线）。
 *
 * 职责边界（决策 77/78/90）：
 * - 三栏布局、内置部件库浏览（分类筛选为纯本地展示态）；
 * - 蓝图级 CRUD（新建/打开/复制/删除/选中记忆）与 JSON 导入/导出走 BlueprintStore；
 * - 部件增删/复制/移动、变换、整机颜色、显隐、撤销重做、保存由 EditorController 编排；
 * - 层级列表、必需组、脏标记与按钮态由 controller 状态驱动；
 * - 中栏为 2D 装配示意（EditorPreview2D），随变换/颜色/显隐实时刷新，
 *   支持指针拖拽移动（俯视 X/Z、侧视 Y/Z）；
 *   真实 3D 几何预览（BlueprintGeometry）已接通；蓝图试飞（决策 116）把烘焙部件
 *   交给飞行引擎进入无敌人自由飞行，不记录成绩。
 *
 * 焦点策略：transform / color 输入连续触发时只更新状态、不重建输入框；
 * 仅在切换选中部件 / 切换蓝图时重建属性区，失焦时回填被钳制的规范化值。
 *
 * 视觉复用 M25 变量（--m25-*），样式见 src/pages/game/index.scss 的
 * “M63c 蓝图编辑器”段。
 */
import {
    listCategories,
    listPartTemplates,
    listRequiredGroups,
    getPartTemplate,
    findMissingRequired
} from "./PartLibrary.js"
import {
    resolveHistoryShortcut,
    resolveSaveShortcut,
    resolveDeletePartShortcut,
    resolveDuplicateShortcut,
    resolveSearchFocusShortcut,
    resolveSearchEscape,
    resolveMenuCloseEscape,
    resolveBpDeleteCancelEscape,
    resolveBpDeleteNeighborFocus
} from "./EditorShortcuts.js"
import { shouldRevealSelectedLayer } from "./EditorLayerReveal.js"
import {
    resolveLayerArrow,
    nextLayerIndex,
    resolveLayerReorderShortcut,
    resolveMutationFocusUid,
    resolveLayerFocusAfterRender
} from "./EditorLayerNavigation.js"
import { createBlankBlueprint, BLUEPRINT_LIMITS } from "./BlueprintTypes.js"
import { collectDraftBadgeIds } from "./BlueprintStore.js"
import {
    safeBlueprintFileName,
    downloadBlueprintJson
} from "./BlueprintFile.js"
import { createEditorController } from "./EditorController.js"
import {
    buildPreviewModel,
    renderPreviewSvg,
    positionAfterDrag,
    PREVIEW_VIEWS
} from "./EditorPreview2D.js"
import {
    describeFlightReadiness,
    resolveBlueprintLivery,
    bakeBlueprintGeometry
} from "./BlueprintGeometry.js"
import { createBlueprintGeometryBuilders } from "./BlueprintGeometryBuilders.js"
import { createEditorPreview3D } from "./EditorPreview3D.js"
import { loadLivery } from "../Livery.js"
import {
    deriveBlueprintStats,
    normalizePartParams,
    STAT_KEYS
} from "./BlueprintStats.js"
import {
    deriveBlueprintPerf,
    isBlueprintPerfEnabled,
    buildPerfSearch,
    BP_PERF_STORAGE_KEY
} from "./BlueprintPerf.js"
import { getAircraft } from "../Aircraft.js"

const DEV_NOTE = "试飞为本地自由飞行，不记录成绩"

const TRANSFORM_GROUPS = [
    { key: "position", label: "位置", step: "0.1", unit: "" },
    { key: "rotation", label: "旋转", step: "1", unit: "°" },
    { key: "scale", label: "缩放", step: "0.1", unit: "" }
]

const COLOR_SLOTS = [
    { key: "side", label: "侧面" },
    { key: "back", label: "背面" },
    { key: "belly", label: "腹部" },
    { key: "stripe", label: "条纹" },
    { key: "wingRoot", label: "翼根" },
    { key: "wingTip", label: "翼尖" }
]

const COLOR_LABELS = Object.fromEntries(
    COLOR_SLOTS.map((c) => [c.key, c.label])
)

const AXES = ["X", "Y", "Z"]
const DEFAULT_COLOR = "#2a3546"

function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, (c) => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;"
    }[c]))
}

function formatTime(ts) {
    const d = new Date(ts)
    if (Number.isNaN(d.getTime())) return ""
    const p = (n) => String(n).padStart(2, "0")
    return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(
        d.getMinutes()
    )}`
}

function transformGroupHtml(group) {
    const inputs = AXES.map((axis, i) => `
            <label class="ed-xyz-item">
                <span>${axis}</span>
                <input type="number" step="${group.step}"
                       data-ed="tf" data-group="${group.key}" data-axis="${i}"
                       aria-label="${group.label} ${axis}">
            </label>`).join("")
    return `
        <div class="ed-prop-group">
            <div class="ed-prop-label">${group.label}${
        group.unit ? `<em>${group.unit}</em>` : ""
    }</div>
            <div class="ed-xyz">${inputs}</div>
        </div>`
}

// 决策 119：按模板 params 定义渲染单个部件参数控件（number / boolean / select）。
// 值来自部件实例 params，缺省回退定义 default；所有文本经 escapeHtml。
function paramControlHtml(def, rawValue) {
    const key = escapeHtml(def.key)
    const label = escapeHtml(def.label || def.key)
    const unit = def.unit ? `<em>${escapeHtml(def.unit)}</em>` : ""
    const value =
        rawValue === undefined || rawValue === null ? def.default : rawValue

    if (def.type === "boolean") {
        const checked = value === true || value === 1 || value === "true"
        return `
            <label class="ed-param-row ed-param-check">
                <input type="checkbox" data-ed="param" data-key="${key}"${
            checked ? " checked" : ""
        }>
                <span>${label}</span>
            </label>`
    }

    if (def.type === "select") {
        const options = (Array.isArray(def.options) ? def.options : [])
            .map((o) => {
                const ov = o && typeof o === "object" ? o.value : o
                const ol = o && typeof o === "object" ? o.label : o
                const selected = String(ov) === String(value) ? " selected" : ""
                return `<option value="${escapeHtml(
                    String(ov)
                )}"${selected}>${escapeHtml(String(ol))}</option>`
            })
            .join("")
        return `
            <label class="ed-param-row">
                <span class="ed-param-label">${label}</span>
                <select data-ed="param" data-key="${key}">${options}</select>
            </label>`
    }

    // number（默认类型）
    const step =
        def.step !== undefined ? ` step="${escapeHtml(String(def.step))}"` : ""
    const min =
        def.min !== undefined ? ` min="${escapeHtml(String(def.min))}"` : ""
    const max =
        def.max !== undefined ? ` max="${escapeHtml(String(def.max))}"` : ""
    return `
        <label class="ed-param-row">
            <span class="ed-param-label">${label}${unit}</span>
            <input type="number" data-ed="param" data-key="${key}"${step}${min}${max}
                   value="${escapeHtml(String(value))}">
        </label>`
}

function baseColorsHtml() {
    return COLOR_SLOTS.map(
        (c) => `
        <label class="ed-color-item" title="${c.label}">
            <input type="color" value="${DEFAULT_COLOR}"
                   data-ed="base-color" data-key="${c.key}">
            <span>${c.label}</span>
        </label>`
    ).join("")
}

/**
 * 创建编辑器浮层。
 * @param {object} options
 * @param {HTMLElement} options.root 挂载容器（与 HUD 同一 stage）
 * @param {import("./BlueprintStore.js").BlueprintStore} [options.store] 蓝图存储；缺省时蓝图管理禁用
 * @param {Function} [options.onClose] 关闭回调
 * @returns {{open:Function, close:Function, isOpen:Function, render:Function, destroy:Function}}
 */
export function createEditorUI(options = {}) {
    const root = options.root
    if (!root) throw new Error("createEditorUI 需要 root 容器")

    const store = options.store || null
    const onClose =
        typeof options.onClose === "function" ? options.onClose : () => {}
    // 决策 116：齐套蓝图点击“试飞”时，把烘焙好的可见部件回传给飞行引擎。
    const onTestFlight =
        typeof options.onTestFlight === "function"
            ? options.onTestFlight
            : null

    const categories = listCategories()
    const templates = listPartTemplates()
    const requiredGroups = listRequiredGroups()

    let activeCategory = categories[0] ? categories[0].id : "fuselage"
    let current = null
    let persisted = false
    let menuOpen = false
    let stateTimer = 0
    let flashTimer = null
    let confirmDeleteId = null
    let confirmTimer = 0
    // 蓝图列表重建后待归还的焦点（删除确认按钮 / 重命名按钮 / 删除后相邻项）
    let pendingBpFocus = null
    // 最近一次渲染的可见蓝图 id 顺序（已搜索 / 排序），供删除后计算相邻焦点
    let lastVisibleBpIds = []
    let renamingId = null
    let searchQuery = ""
    let sortMode = "updated"
    let lastSelectedUid = null

    const overlay = document.createElement("div")
    overlay.className = "ed-overlay is-hidden"
    overlay.setAttribute("role", "dialog")
    overlay.setAttribute("aria-modal", "true")
    overlay.setAttribute("aria-label", "蓝图拼装编辑器")

    overlay.innerHTML = `
        <div class="ed-shell">
            <header class="ed-topbar">
                <button type="button" class="ed-btn ed-back" data-ed="close">
                    <span class="ed-back-arrow" aria-hidden="true">←</span>返回机库
                </button>
                <div class="ed-title">
                    <button type="button" class="ed-bp-select" data-ed="bp-menu-btn"
                            aria-haspopup="listbox" aria-expanded="false"
                            title="切换 / 新建蓝图">
                        <span class="ed-bp-select-name" data-ed="bp-name">未命名蓝图</span>
                        <span class="ed-bp-caret" aria-hidden="true">▾</span>
                    </button>
                    <span class="ed-save-state" data-ed="save-state">未保存</span>
                    <div class="ed-bp-menu is-hidden" data-ed="bp-menu" role="listbox">
                        <div class="ed-bp-menu-head">
                            <span>我的蓝图</span>
                            <button type="button" class="ed-mini-btn ed-bp-new" data-ed="bp-new">+ 新建</button>
                        </div>
                        <div class="ed-bp-filter">
                            <span class="ed-bp-search-icon" aria-hidden="true">
                                <svg viewBox="0 0 24 24" width="14" height="14" fill="none"
                                     stroke="currentColor" stroke-width="2" stroke-linecap="round">
                                    <circle cx="11" cy="11" r="7"></circle>
                                    <path d="m20 20-3.5-3.5"></path>
                                </svg>
                            </span>
                            <input type="text" class="ed-bp-search" data-ed="bp-search"
                                   placeholder="搜索蓝图名称" maxlength="40"
                                   aria-label="搜索蓝图名称">
                            <select class="ed-bp-sort" data-ed="bp-sort" aria-label="排序方式">
                                <option value="updated">最近更新</option>
                                <option value="name">名称</option>
                                <option value="parts">部件数</option>
                            </select>
                        </div>
                        <div class="ed-bp-list" data-ed="bp-list"></div>
                    </div>
                </div>
                <div class="ed-top-actions">
                    <button type="button" class="ed-btn" data-ed="undo" disabled title="撤销">撤销</button>
                    <button type="button" class="ed-btn" data-ed="redo" disabled title="重做">重做</button>
                    <span class="ed-sep" aria-hidden="true"></span>
                    <button type="button" class="ed-btn" data-ed="import" disabled
                            title="从 JSON 文件导入蓝图">导入</button>
                    <button type="button" class="ed-btn" data-ed="export" disabled
                            title="导出当前蓝图为 JSON 文件">导出</button>
                    <button type="button" class="ed-btn" data-ed="test-flight" disabled
                            title="试飞前需补齐必需部件">试飞</button>
                </div>
                <input type="file" class="ed-import-file" data-ed="import-file"
                       accept="application/json,.json" hidden>
            </header>

            <div class="ed-draft-bar is-hidden" data-ed="draft-bar" role="status">
                <span class="ed-draft-icon" aria-hidden="true">!</span>
                <span class="ed-draft-text" data-ed="draft-text">检测到未保存的草稿</span>
                <span class="ed-draft-actions">
                    <button type="button" class="ed-btn ed-mini-btn ed-draft-restore"
                            data-ed="draft-restore">恢复草稿</button>
                    <button type="button" class="ed-btn ed-mini-btn"
                            data-ed="draft-discard">丢弃</button>
                </span>
            </div>

            <div class="ed-body">
                <aside class="ed-left" aria-label="部件库">
                    <div class="ed-cats" data-ed="cats"></div>
                    <div class="ed-parts" data-ed="parts"></div>
                </aside>

                <main class="ed-viewport" aria-label="装配示意图">
                    <div class="ed-preview-bar">
                        <div class="ed-preview-tabs" role="tablist" aria-label="预览视角">
                            ${PREVIEW_VIEWS.map(
                                (v) => `
                                <button type="button" role="tab"
                                        class="ed-preview-tab${
                                            v.id === "top" ? " is-active" : ""
                                        }"
                                        data-ed="preview-view" data-view="${v.id}"
                                        aria-selected="${v.id === "top"}">${v.label}</button>`
                            ).join("")}
                            <button type="button" role="tab"
                                    class="ed-preview-tab"
                                    data-ed="preview-view" data-view="3d"
                                    aria-selected="false">3D</button>
                        </div>
                        <span class="ed-preview-meta" data-ed="preview-meta"></span>
                    </div>
                    <div class="ed-preview-stage" data-ed="preview-stage">
                        <div class="ed-grid-bg" aria-hidden="true"></div>
                        <div class="ed-preview-canvas" data-ed="preview-canvas"></div>
                        <p class="ed-preview-empty" data-ed="preview-empty" hidden>
                            尚未添加可见部件
                            <span>从左侧部件库添加，或在右侧层级中取消隐藏</span>
                        </p>
                        <span class="ed-preview-axis" aria-hidden="true">机头 ↑</span>
                        <div class="ed-preview-3d" data-ed="preview-3d" hidden>
                            <span class="ed-preview-3d-hint">拖拽旋转 · 滚轮缩放</span>
                            <p class="ed-preview-3d-error" data-ed="preview-3d-error" hidden></p>
                        </div>
                    </div>
                    <p class="ed-preview-note" data-ed="preview-note">
                        2D 装配示意，实时反映位置 / 旋转 / 缩放 / 颜色 / 显隐；
                        点击选中，按住拖动可移动（俯视拖 X/Z、侧视拖 Y/Z）；非最终 3D 模型。
                    </p>
                </main>

                <aside class="ed-right" aria-label="层级与属性">
                    <section class="ed-section">
                        <h4 class="ed-section-title">
                            整机性能
                            <span class="ed-section-hint">参考机型估算</span>
                        </h4>
                        <div class="ed-stats-grid" data-ed="stats"></div>
                        <label class="ed-perf-toggle" data-ed="perf-toggle-row">
                            <input type="checkbox" data-ed="perf-toggle" />
                            <span class="ed-perf-toggle-text">
                                试飞系数派生
                                <em class="ed-perf-tag">实验</em>
                            </span>
                        </label>
                        <div class="ed-perf-factors" data-ed="perf-factors" hidden></div>
                        <p class="ed-stats-note">
                            属性条仅作拼装反馈、不影响战斗数值；勾选实验开关后，蓝图试飞会按翼展 / 进气道等参数修正极速、加速、机动与抬轮，默认关闭，不影响普通试飞与排行榜。
                        </p>
                    </section>

                    <section class="ed-section">
                        <h4 class="ed-section-title">
                            层级
                            <span class="ed-section-hint" data-ed="layer-count">0 个部件</span>
                        </h4>
                        <div class="ed-layers" data-ed="layers"></div>
                    </section>

                    <section class="ed-section">
                        <h4 class="ed-section-title">
                            属性
                            <span class="ed-section-hint" data-ed="prop-hint">未选中部件</span>
                        </h4>
                        <div class="ed-prop-group ed-base-colors">
                            <div class="ed-prop-label">整机颜色</div>
                            <div class="ed-colors" data-ed="base-colors">${baseColorsHtml()}</div>
                        </div>
                        <fieldset class="ed-props" data-ed="part-props" disabled>
                            <div class="ed-prop-group">
                                <div class="ed-prop-label ed-prop-label--actions">
                                    <span>变换</span>
                                    <button type="button" class="ed-btn ed-mini-btn"
                                            data-ed="transform-reset" disabled>重置</button>
                                </div>
                            </div>
                            ${TRANSFORM_GROUPS.map(transformGroupHtml).join("")}
                            <div class="ed-prop-group">
                                <div class="ed-prop-label">
                                    部件颜色<em data-ed="part-color-source"></em>
                                </div>
                                <div class="ed-part-color">
                                    <input type="color" value="${DEFAULT_COLOR}"
                                           data-ed="part-color" aria-label="部件颜色">
                                    <button type="button" class="ed-btn ed-mini-btn"
                                            data-ed="part-color-reset" disabled>恢复继承</button>
                                </div>
                            </div>
                            <div class="ed-prop-group" data-ed="params-group" hidden>
                                <div class="ed-prop-label ed-prop-label--actions">
                                    <span>部件参数</span>
                                    <button type="button" class="ed-btn ed-mini-btn"
                                            data-ed="param-reset" hidden>恢复默认</button>
                                </div>
                                <div class="ed-params" data-ed="params"></div>
                            </div>
                            <label class="ed-visible-row">
                                <input type="checkbox" data-ed="visible">
                                <span>参与渲染（可见）</span>
                            </label>
                            <div class="ed-prop-actions">
                                <button type="button" class="ed-btn" data-ed="dup-part">复制部件</button>
                                <button type="button" class="ed-btn ed-danger" data-ed="del-part">删除部件</button>
                            </div>
                        </fieldset>
                    </section>
                </aside>
            </div>

            <footer class="ed-bottom">
                <div class="ed-required" data-ed="required"></div>
                <div class="ed-bottom-actions">
                    <span class="ed-dev-note">${DEV_NOTE}</span>
                    <button type="button" class="ed-btn" data-ed="save" disabled>保存蓝图</button>
                    <button type="button" class="ed-btn ed-primary" data-ed="save-hangar" disabled>保存并进入机库</button>
                </div>
            </footer>
        </div>`

    root.appendChild(overlay)

    const q = (sel) => overlay.querySelector(sel)
    const catsEl = q('[data-ed="cats"]')
    const partsEl = q('[data-ed="parts"]')
    const requiredEl = q('[data-ed="required"]')
    const layersEl = q('[data-ed="layers"]')
    const layerCountEl = q('[data-ed="layer-count"]')
    const statsEl = q('[data-ed="stats"]')
    const perfToggleEl = q('[data-ed="perf-toggle"]')
    const perfFactorsEl = q('[data-ed="perf-factors"]')
    const bpNameEl = q('[data-ed="bp-name"]')
    const saveStateEl = q('[data-ed="save-state"]')
    const bpMenuBtn = q('[data-ed="bp-menu-btn"]')
    const bpMenu = q('[data-ed="bp-menu"]')
    const bpListEl = q('[data-ed="bp-list"]')
    const bpNewBtn = q('[data-ed="bp-new"]')
    const searchInput = q('[data-ed="bp-search"]')
    const sortSelect = q('[data-ed="bp-sort"]')
    const importBtn = q('[data-ed="import"]')
    const exportBtn = q('[data-ed="export"]')
    const importFile = q('[data-ed="import-file"]')
    const undoBtn = q('[data-ed="undo"]')
    const redoBtn = q('[data-ed="redo"]')
    const saveBtn = q('[data-ed="save"]')
    const saveHangarBtn = q('[data-ed="save-hangar"]')
    const testFlightBtn = q('[data-ed="test-flight"]')
    const propHintEl = q('[data-ed="prop-hint"]')
    const partPropsEl = q('[data-ed="part-props"]')
    const paramResetBtn = q('[data-ed="param-reset"]')
    const transformResetBtn = q('[data-ed="transform-reset"]')
    const visibleInput = q('[data-ed="visible"]')
    const partColorInput = q('[data-ed="part-color"]')
    const partColorReset = q('[data-ed="part-color-reset"]')
    const partColorSource = q('[data-ed="part-color-source"]')
    const paramsGroupEl = q('[data-ed="params-group"]')
    const paramsEl = q('[data-ed="params"]')
    const baseColorInputs = Array.from(
        overlay.querySelectorAll('[data-ed="base-color"]')
    )
    const draftBar = q('[data-ed="draft-bar"]')
    const draftText = q('[data-ed="draft-text"]')
    const draftRestoreBtn = q('[data-ed="draft-restore"]')
    const draftDiscardBtn = q('[data-ed="draft-discard"]')
    const previewCanvas = q('[data-ed="preview-canvas"]')
    const previewEmpty = q('[data-ed="preview-empty"]')
    const previewMeta = q('[data-ed="preview-meta"]')
    const previewStage = q('[data-ed="preview-stage"]')
    const preview3dEl = q('[data-ed="preview-3d"]')
    const preview3dError = q('[data-ed="preview-3d-error"]')
    const previewNote = q('[data-ed="preview-note"]')
    const previewTabs = Array.from(
        overlay.querySelectorAll('[data-ed="preview-view"]')
    )

    // 编辑器编排层：蓝图状态 / 选中 / 历史 / 保存都由它持有。
    const controller = createEditorController({
        blueprint: createBlankBlueprint("falcon"),
        store,
        onChange: handleControllerChange
    })

    if (!store) {
        bpMenuBtn.disabled = true
        bpMenuBtn.title = "蓝图存储未初始化"
    }

    function renderCats() {
        catsEl.innerHTML = categories
            .map(
                (c) => `
                <button type="button" class="ed-cat${
                    c.id === activeCategory ? " is-active" : ""
                }" data-cat="${c.id}">${c.label}</button>`
            )
            .join("")
    }

    function renderParts() {
        const list = templates.filter((t) => t.category === activeCategory)
        if (!list.length) {
            partsEl.innerHTML = `<p class="ed-empty">该分类暂无部件</p>`
            return
        }
        partsEl.innerHTML = list
            .map((t) => {
                const required = t.requiredGroup
                    ? `<span class="ed-part-tag">必需</span>`
                    : ""
                return `
                <button type="button" class="ed-part" data-part-add="${escapeHtml(
                    t.id
                )}" title="添加「${escapeHtml(t.name)}」到蓝图">
                    <span class="ed-part-main">
                        <span class="ed-part-name">${escapeHtml(t.name)}</span>
                        <span class="ed-part-id">${escapeHtml(t.id)}</span>
                    </span>
                    ${required}
                    <span class="ed-part-add">添加</span>
                </button>`
            })
            .join("")
    }

    function layerRowHtml(part, selected, index, total) {
        const t = getPartTemplate(part.templateId)
        const name = t ? t.name : part.templateId
        const hidden = part.visible === false
        const upDisabled = index <= 0 ? "disabled" : ""
        const downDisabled = index >= total - 1 ? "disabled" : ""
        return `
            <div class="ed-layer${selected ? " is-selected" : ""}${
        hidden ? " is-hidden-part" : ""
    }" data-layer-uid="${escapeHtml(part.uid)}" role="button" tabindex="0"
                 title="点击选中部件">
                <span class="ed-layer-dot" aria-hidden="true"></span>
                <span class="ed-layer-name">${escapeHtml(name)}</span>
                <span class="ed-layer-id">${escapeHtml(part.templateId)}</span>
                ${hidden ? '<span class="ed-layer-flag">已隐藏</span>' : ""}
                <span class="ed-layer-ops">
                    <button type="button" class="ed-layer-btn" data-layer-up
                            ${upDisabled} title="上移" aria-label="上移">↑</button>
                    <button type="button" class="ed-layer-btn" data-layer-down
                            ${downDisabled} title="下移" aria-label="下移">↓</button>
                </span>
            </div>`
    }

    function syncBaseColors() {
        const colors = (current && current.colors) || {}
        for (const input of baseColorInputs) {
            // 正在拖动取色器时不要回写，避免打断连续输入
            if (document.activeElement === input) continue
            const v = colors[input.dataset.key]
            input.value =
                typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v)
                    ? v
                    : DEFAULT_COLOR
        }
    }

    // 决策 119：参数表单按选中部件重建；记录当前表单对应的 uid，
    // 同一部件仅同步值、不重建 DOM，避免输入时焦点丢失。
    let paramFormUid = null

    function syncPropsValues() {
        const selectedUid = controller.getState().selectedUid
        const part =
            current && selectedUid
                ? current.parts.find((p) => p.uid === selectedUid)
                : null

        if (!part) {
            partPropsEl.disabled = true
            propHintEl.textContent = "未选中部件"
            partColorSource.textContent = ""
            partColorReset.disabled = true
            partColorInput.value = DEFAULT_COLOR
            paramsGroupEl.hidden = true
            paramsEl.innerHTML = ""
            paramFormUid = null
            return
        }

        partPropsEl.disabled = false
        const t = getPartTemplate(part.templateId)
        propHintEl.textContent = t ? t.name : part.templateId

        const transform = part.transform || {}
        for (const input of partPropsEl.querySelectorAll('[data-ed="tf"]')) {
            if (document.activeElement === input) continue
            const group = transform[input.dataset.group] || [0, 0, 0]
            const raw = group[Number(input.dataset.axis)]
            input.value = Number.isFinite(raw) ? String(raw) : "0"
        }

        // “重置”：位置/旋转/缩放全部等于模板默认时禁用（与参数复位一致）。
        if (transformResetBtn) {
            const base =
                (t && t.defaultTransform) || {
                    position: [0, 0, 0],
                    rotation: [0, 0, 0],
                    scale: [1, 1, 1]
                }
            let atDefault = true
            for (const key of ["position", "rotation", "scale"]) {
                const cur = transform[key] || []
                const def = base[key] || []
                for (let i = 0; i < 3; i++) {
                    if (Number(cur[i]) !== Number(def[i])) {
                        atDefault = false
                        break
                    }
                }
                if (!atDefault) break
            }
            transformResetBtn.disabled = atDefault
        }

        visibleInput.checked = part.visible !== false

        // 部件参数：模板定义为空则隐藏整组；切换部件时重建，同部件仅回填。
        const paramDefs = t && Array.isArray(t.params) ? t.params : []
        if (paramDefs.length === 0) {
            paramsGroupEl.hidden = true
            paramsEl.innerHTML = ""
            paramFormUid = null
            if (paramResetBtn) paramResetBtn.hidden = true
        } else {
            paramsGroupEl.hidden = false
            if (paramFormUid !== part.uid) {
                const values = part.params || {}
                paramsEl.innerHTML = paramDefs
                    .map((def) =>
                        paramControlHtml(def, values[def.key])
                    )
                    .join("")
                paramFormUid = part.uid
            } else {
                for (const control of paramsEl.querySelectorAll(
                    '[data-ed="param"]'
                )) {
                    if (document.activeElement === control) continue
                    const def = paramDefs.find(
                        (d) => d.key === control.dataset.key
                    )
                    if (!def) continue
                    const raw =
                        (part.params || {})[def.key] ?? def.default
                    if (control.type === "checkbox") {
                        control.checked =
                            raw === true || raw === 1 || raw === "true"
                    } else {
                        control.value =
                            raw === undefined || raw === null ? "" : String(raw)
                    }
                }
            }

            // “恢复默认”：全部参数已等于模板默认时禁用；归一化后比较，兼容旧数据 1/"true"。
            if (paramResetBtn) {
                const normalized = normalizePartParams(t, part.params)
                const atDefault = paramDefs.every(
                    (def) => normalized[def.key] === def.default
                )
                paramResetBtn.hidden = false
                paramResetBtn.disabled = atDefault
            }
        }

        // 部件颜色：有 colorOverride 用覆盖色，否则继承模板 colorSlot 对应的整机色
        const slot = t && t.colorSlot
        const inherited =
            (slot && current.colors && current.colors[slot]) || DEFAULT_COLOR
        const effective = part.colorOverride || inherited
        if (document.activeElement !== partColorInput) {
            partColorInput.value = effective
        }
        partColorReset.disabled = !part.colorOverride
        if (part.colorOverride) {
            partColorSource.textContent = "已自定义"
        } else if (slot) {
            partColorSource.textContent = `继承整机·${
                COLOR_LABELS[slot] || slot
            }`
        } else {
            partColorSource.textContent = "默认"
        }
    }

    function renderProps() {
        syncPropsValues()
    }

    function updateSaveState() {
        if (flashTimer) return // 临时提示展示期间不覆盖
        const s = controller.getState()
        saveStateEl.classList.remove("is-error", "is-success", "is-dirty")
        if (!persisted) {
            saveStateEl.textContent = "未保存"
        } else if (s.dirty) {
            saveStateEl.textContent = "有未保存修改"
            saveStateEl.classList.add("is-dirty")
        } else {
            saveStateEl.textContent = "已保存"
            saveStateEl.classList.add("is-success")
        }
    }

    let previewView = "top"

    // 3D 整机涂装预览（决策 108）：懒创建、切走暂停、关闭销毁。
    let preview3D = null
    let preview3DRetry = 0

    const PREVIEW_NOTE_2D =
        "2D 装配示意，实时反映位置 / 旋转 / 缩放 / 颜色 / 显隐；" +
        "点击选中，按住拖动可移动（俯视拖 X/Z、侧视拖 Y/Z）；非最终 3D 模型。"
    const PREVIEW_NOTE_3D =
        "3D 装配预览：拖拽旋转、滚轮缩放；已支持的机身 / 主翼 / 平尾 / 垂尾 / 座舱 / 尾焰 / 进气道 / 挂架 / 前起落架 / 主起落架会按位置、旋转、缩放、配色与显隐实时叠加，" +
        "其余部件仍显示整机参考，座舱框架等逐件装配待后续支持。"

    /** 当前蓝图整机色合并当前涂装（未自定义的槽位继承涂装，不固化）。 */
    function currentPreviewColors() {
        const bp =
            (current && typeof current === "object" && current) ||
            controller.getState().blueprint ||
            {}
        let base = {}
        try {
            const livery = loadLivery()
            base = (livery && livery.colors) || {}
        } catch {
            base = {}
        }
        return resolveBlueprintLivery(bp.colors || {}, base)
    }

    /**
     * 烘焙当前蓝图为可渲染部件（决策 111）。
     * includeHidden:true：隐藏件也产出 visible=false，供 3D 装配层抑制整机同名件；
     * 烘焙失败 / 无 builder 时返回空数组，3D 回退为纯整机参考，不阻断编辑。
     */
    function bakePreviewParts() {
        const state = controller.getState()
        const bp = (state && state.blueprint) || {}
        let liveryColors = {}
        try {
            const livery = loadLivery()
            liveryColors = (livery && livery.colors) || {}
        } catch {
            liveryColors = {}
        }
        try {
            const result = bakeBlueprintGeometry(bp, liveryColors, {
                getTemplate: getPartTemplate,
                geometryBuilders: createBlueprintGeometryBuilders(),
                colorMode: "auto",
                includeHidden: true,
                maxVertices: 300000
            })
            return result && result.ok ? result.parts : []
        } catch (err) {
            console.warn("[editor] 蓝图 3D 烘焙失败：", err)
            return []
        }
    }

    /**
     * 试飞烘焙（决策 116）：只产出可见、顶点合法的部件，供飞行引擎直接装配。
     * 与 3D 预览不同，这里 includeHidden:false——用户显式隐藏的部件不应出现在试飞飞机上。
     * 返回当前编辑态蓝图（含未保存改动）与当前涂装色，避免强制先保存。
     */
    function bakeFlightPayload() {
        const state = controller.getState()
        const bp = (state && state.blueprint) || {}
        let liveryColors = {}
        try {
            const livery = loadLivery()
            liveryColors = (livery && livery.colors) || {}
        } catch {
            liveryColors = {}
        }

        let parts = []
        let ok = false
        try {
            const result = bakeBlueprintGeometry(bp, liveryColors, {
                getTemplate: getPartTemplate,
                geometryBuilders: createBlueprintGeometryBuilders(),
                colorMode: "auto",
                includeHidden: false,
                maxVertices: 300000
            })
            ok = !!(result && result.ok)
            parts = ok && Array.isArray(result.parts) ? result.parts : []
        } catch (err) {
            console.warn("[editor] 蓝图试飞烘焙失败：", err)
        }

        const visibleParts = parts.filter(
            (p) =>
                p &&
                p.visible !== false &&
                Array.isArray(p.vertices) &&
                p.vertices.length >= 9 &&
                (p.geometryKey || p.templateId)
        )

        return { blueprint: bp, parts: visibleParts, liveryColors, ok }
    }

    /** 点击“试飞”：校验烘焙结果 → 关闭编辑器 → 通知飞行引擎进入蓝图试飞。 */
    function startTestFlight() {
        if (!onTestFlight) {
            flashError("试飞通道未初始化")
            return
        }
        const payload = bakeFlightPayload()
        if (!payload.parts.length) {
            flashError(
                "暂无可飞行的几何：请确认已添加机身、主翼、发动机、起落架与座舱等必需部件"
            )
            return
        }
        // 先落草稿并关闭编辑器（close 内部会 flushDraft、停止 3D 预览 rAF），
        // 再把载荷交给引擎；引擎侧负责替换整机几何并进入无敌人自由飞行。
        close()
        try {
            onTestFlight(payload)
        } catch (err) {
            console.error("[editor] 进入试飞失败：", err)
        }
    }

    function ensurePreview3D() {
        if (preview3D) return true
        if (!preview3dEl) return false
        const w = preview3dEl.clientWidth
        const h = preview3dEl.clientHeight
        if (w <= 0 || h <= 0) return false

        preview3D = createEditorPreview3D(preview3dEl, {
            colors: currentPreviewColors()
        })

        if (!preview3D.available) {
            if (preview3dError) {
                preview3dError.hidden = false
                preview3dError.textContent =
                    "当前环境无法初始化 WebGL 3D 预览，可继续使用俯视 / 侧视 2D 示意。"
            }
            return false
        }
        if (preview3dError) preview3dError.hidden = true
        return true
    }

    function syncPreview3D() {
        if (!preview3D || !preview3D.available) return
        preview3D.setColors(currentPreviewColors())
    }

    // 2D 预览指针拖拽状态（MVP：俯视拖 X/Z、侧视拖 Y/Z）。
    // 拖拽期间锁定 viewBox，避免部件移动触发自适应缩放导致“越拖越跳”。
    const DRAG_THRESHOLD_PX = 3
    let previewDrag = null
    let suppressPreviewClick = false

    /** 客户端坐标 → 当前 SVG viewBox 用户坐标（用屏幕 CTM 逆矩阵）。 */
    function clientToSvgPoint(svg, clientX, clientY) {
        if (!svg || typeof svg.getScreenCTM !== "function") return null
        const ctm = svg.getScreenCTM()
        if (!ctm || typeof ctm.inverse !== "function") return null
        const inv = ctm.inverse()
        if (!inv) return null
        return {
            x: inv.a * clientX + inv.c * clientY + inv.e,
            y: inv.b * clientX + inv.d * clientY + inv.f
        }
    }

    /** 结束拖拽；commitBatch=true 时把本次连续移动合并成一条撤销历史。 */
    function endPreviewDrag(e, commitBatch = true) {
        const drag = previewDrag
        if (!drag) return
        if (e && e.pointerId !== undefined && e.pointerId !== drag.pointerId) {
            return
        }
        if (drag.moved && commitBatch) controller.endBatch()
        previewDrag = null
        previewCanvas.classList.remove("is-dragging")
        if (
            e &&
            previewCanvas.hasPointerCapture &&
            previewCanvas.hasPointerCapture(e.pointerId)
        ) {
            try {
                previewCanvas.releasePointerCapture(e.pointerId)
            } catch (_) {
                /* 捕获已释放时忽略 */
            }
        }
    }

    // 中栏预览：2D 装配示意（SVG）或 3D 整机涂装（WebGL）。
    // 随 controller 状态（变换 / 颜色 / 显隐 / 选中）实时刷新。
    function renderPreview() {
        if (!previewCanvas) return

        const is3D = previewView === "3d"
        if (previewStage) previewStage.classList.toggle("is-3d", is3D)
        if (preview3dEl) preview3dEl.hidden = !is3D
        if (previewNote) {
            previewNote.textContent = is3D ? PREVIEW_NOTE_3D : PREVIEW_NOTE_2D
        }

        for (const btn of previewTabs) {
            const active = btn.dataset.view === previewView
            btn.classList.toggle("is-active", active)
            btn.setAttribute("aria-selected", active ? "true" : "false")
        }

        if (is3D) {
            if (previewEmpty) previewEmpty.hidden = true
            if (previewMeta) previewMeta.textContent = ""

            if (ensurePreview3D()) {
                syncPreview3D()
                // 每次状态变化都重新烘焙并增量同步（装配器按 uid/签名 diff）。
                preview3D.setBlueprintParts(bakePreviewParts())
                preview3D.setVisible(true)
            } else if (!preview3D && !preview3DRetry) {
                // 容器刚从隐藏态切出、尚未完成布局时，下一帧重试一次。
                preview3DRetry = requestAnimationFrame(() => {
                    preview3DRetry = 0
                    if (previewView === "3d") renderPreview()
                })
            }
            return
        }

        // 切回 2D：暂停 3D 渲染循环（实例保留，切回时复用）。
        if (preview3D) preview3D.setVisible(false)

        const state = controller.getState()
        const model = buildPreviewModel(state.blueprint || { parts: [] }, {
            view: previewView,
            selectedUid: state.selectedUid,
            getTemplate: getPartTemplate
        })
        // 拖拽中沿用按下时的 viewBox，保证指针位移与世界位移比例稳定
        if (previewDrag && previewDrag.viewBox) {
            model.viewBox = previewDrag.viewBox.slice()
        }
        previewCanvas.innerHTML = renderPreviewSvg(model)
        if (previewEmpty) previewEmpty.hidden = !model.empty
        if (previewMeta) {
            previewMeta.textContent = model.empty
                ? ""
                : `${model.visibleCount} 个可见${
                      model.hiddenCount
                          ? ` · ${model.hiddenCount} 个隐藏`
                          : ""
                  }`
        }
    }

    const STAT_LABELS = {
        speed: "速度",
        agility: "机动",
        firepower: "火力",
        armor: "装甲"
    }
    let statsSkeletonBuilt = false

    // D5-B 实验开关：初始状态由 URL（优先）/ localStorage 决定，默认关闭。
    let perfEnabled = false
    if (perfToggleEl) {
        perfEnabled = isBlueprintPerfEnabled({
            search:
                typeof window !== "undefined" && window.location
                    ? window.location.search
                    : "",
            storage:
                typeof window !== "undefined" && window.localStorage
                    ? window.localStorage
                    : null
        })
        perfToggleEl.checked = perfEnabled
    }

    const PERF_FACTOR_LABELS = {
        speed: "极速",
        accel: "加速",
        agility: "机动",
        rotate: "抬轮"
    }
    let perfSkeletonBuilt = false

    // 开关开启时，把 D5-B 派生的四个运动学因子以百分比展示；关闭时整块隐藏。
    function renderPerfFactors(bp, base) {
        if (!perfFactorsEl) return
        if (!perfEnabled) {
            perfFactorsEl.hidden = true
            return
        }
        perfFactorsEl.hidden = false
        if (!perfSkeletonBuilt) {
            perfFactorsEl.innerHTML = Object.keys(PERF_FACTOR_LABELS)
                .map(
                    (key) => `
                    <span class="ed-perf-factor" data-factor="${key}">
                        <i>${PERF_FACTOR_LABELS[key]}</i>
                        <b>--</b>
                    </span>`
                )
                .join("")
            perfSkeletonBuilt = true
        }
        const derived = deriveBlueprintPerf(bp, base)
        for (const key of Object.keys(PERF_FACTOR_LABELS)) {
            const cell = perfFactorsEl.querySelector(
                `[data-factor="${key}"]`
            )
            if (!cell) continue
            const num = cell.querySelector("b")
            const pct = Math.round((derived.factors[key] || 1) * 100)
            if (num) num.textContent = `${pct}%`
            cell.classList.toggle("is-up", pct > 100)
            cell.classList.toggle("is-down", pct < 100)
        }
    }

    // D5-A：整机属性条。骨架只建一次，之后仅更新宽度 / 数值，避免参数连续输入时重建闪烁。
    function renderStats() {
        if (!statsEl) return
        if (!statsSkeletonBuilt) {
            statsEl.innerHTML = STAT_KEYS.map(
                (key) => `
                <div class="ed-stat" data-stat="${key}">
                    <span class="ed-stat-label">${STAT_LABELS[key]}</span>
                    <span class="ed-stat-track"><i class="ed-stat-fill"></i></span>
                    <span class="ed-stat-value">--</span>
                </div>`
            ).join("")
            statsSkeletonBuilt = true
        }

        const bp = current || {}
        const base = getAircraft(bp.baseAircraftId || "falcon")
        const stats = deriveBlueprintStats(bp, base)

        for (const key of STAT_KEYS) {
            const row = statsEl.querySelector(`[data-stat="${key}"]`)
            if (!row) continue
            const fill = row.querySelector(".ed-stat-fill")
            const value = row.querySelector(".ed-stat-value")
            if (fill) fill.style.width = `${stats[key]}%`
            if (value) value.textContent = String(stats[key])
        }

        renderPerfFactors(bp, base)
    }

    function renderBlueprint(historySource) {
        const bp = current || { name: "未命名蓝图", parts: [] }
        bpNameEl.textContent = bp.name || "未命名蓝图"

        const parts = Array.isArray(bp.parts) ? bp.parts : []
        const selectedUid = controller.getState().selectedUid

        // 重建层级前记录键盘焦点，重建后按策略恢复，避免选中 / 撤销后焦点丢失。
        const focusWithinLayers = layersEl.contains(document.activeElement)
        const previousFocusUid =
            focusWithinLayers &&
            document.activeElement.dataset
                ? document.activeElement.dataset.layerUid
                : null
        const presentUids = new Set(parts.map((p) => p.uid))

        layerCountEl.textContent = `${parts.length} 个部件`
        layersEl.innerHTML = parts.length
            ? parts
                  .map((p, i) =>
                      layerRowHtml(p, p.uid === selectedUid, i, parts.length)
                  )
                  .join("")
            : '<p class="ed-empty">尚未添加部件</p>'

        const focusUid = resolveLayerFocusAfterRender({
            source: historySource,
            focusWithinLayers,
            selectedUid,
            previousFocusUid,
            presentUids
        })
        if (focusUid) {
            const row = layersEl.querySelector(
                `[data-layer-uid="${focusUid}"]`
            )
            if (row) row.focus()
        }

        const missingIds = new Set(
            findMissingRequired(bp).map((g) => g.id)
        )
        requiredEl.innerHTML = requiredGroups
            .map((g) => {
                const missing = missingIds.has(g.id)
                return `
                <span class="ed-req${missing ? " is-missing" : " is-ok"}">
                    <i class="ed-req-dot" aria-hidden="true"></i>
                    ${g.label}·${missing ? "缺失" : "已满足"}
                </span>`
            })
            .join("")

        syncBaseColors()
        updateSaveState()
        updateActionState()
        renderPreview()
        renderStats()
    }

    function revealSelectedLayer() {
        const row = layersEl.querySelector("[data-layer-uid].is-selected")
        if (!row) return
        // nearest：仅在选中行超出左栏可视区时做最小滚动，已可见则不产生位移。
        row.scrollIntoView({ block: "nearest", inline: "nearest" })
    }

    function handleControllerChange(state, meta) {
        current = state.blueprint
        const selectionChanged =
            meta.source === "replace" ||
            state.selectedUid !== lastSelectedUid
        renderBlueprint(meta.source)
        if (selectionChanged) {
            renderProps()
        } else {
            // 撤销 / 显隐等不改变选中的变化，只同步控件值，不重建输入框
            syncPropsValues()
        }
        if (
            shouldRevealSelectedLayer({
                selectedUid: state.selectedUid,
                previousUid: lastSelectedUid,
                source: meta.source
            })
        ) {
            revealSelectedLayer()
        }
        lastSelectedUid = state.selectedUid

        // 有未保存修改时防抖写草稿；draft 自身的 flush 事件不再重复调度，避免死循环
        if (state.dirty && meta.source !== "draft" && store) {
            controller.scheduleDraft()
        }

        // 草稿角标随 dirty / 落盘 / 保存 / 切换即时更新（局部 DOM，不重建列表）
        updateDraftBadges()
    }

    function renderBpList() {
        if (!store) return
        const all = store.listBlueprints()
        if (renamingId && !all.some((b) => b.id === renamingId)) {
            renamingId = null
        }
        if (!all.length) {
            bpListEl.innerHTML =
                '<p class="ed-bp-empty">还没有蓝图，点击“新建”开始</p>'
            pendingBpFocus = null
            lastVisibleBpIds = []
            return
        }

        // 有未保存草稿的蓝图 id；当前蓝图处于 dirty 但防抖尚未落盘时乐观显示
        const draftIds = new Set(
            collectDraftBadgeIds(
                store.listDrafts(),
                current && current.id,
                controller.getState().dirty
            )
        )

        const keyword = searchQuery.trim().toLowerCase()
        const visible = keyword
            ? all.filter((b) =>
                  String(b.name || "").toLowerCase().includes(keyword)
              )
            : all.slice()
        visible.sort((a, b) => {
            if (sortMode === "name") {
                return String(a.name || "").localeCompare(
                    String(b.name || ""),
                    "zh-Hans-CN"
                )
            }
            if (sortMode === "parts") {
                const diff = (b.parts || []).length - (a.parts || []).length
                if (diff !== 0) return diff
            }
            return (b.updatedAt || 0) - (a.updatedAt || 0)
        })

        if (!visible.length) {
            bpListEl.innerHTML = `<p class="ed-bp-empty">没有匹配“${escapeHtml(
                searchQuery.trim()
            )}”的蓝图</p>`
            pendingBpFocus = null
            lastVisibleBpIds = []
            return
        }

        lastVisibleBpIds = visible.map((b) => b.id)
        bpListEl.innerHTML = visible
            .map((b) => {
                const active = current && b.id === current.id
                const editing = renamingId === b.id
                const itemClass = `ed-bp-item${active ? " is-active" : ""}${
                    editing ? " is-renaming" : ""
                }`
                if (editing) {
                    return `
                    <div class="${itemClass}" data-bp-id="${escapeHtml(b.id)}">
                        <div class="ed-bp-rename">
                            <input type="text" class="ed-bp-rename-input"
                                   data-bp-rename-input
                                   maxlength="${BLUEPRINT_LIMITS.maxName}"
                                   value="${escapeHtml(b.name)}"
                                   aria-label="蓝图名称">
                            <button type="button" class="ed-mini-btn ed-mini-ok"
                                    data-bp-rename-ok>确定</button>
                            <button type="button" class="ed-mini-btn"
                                    data-bp-rename-cancel>取消</button>
                        </div>
                    </div>`
                }
                return `
                <div class="${itemClass}" data-bp-id="${escapeHtml(b.id)}">
                    <button type="button" class="ed-bp-open" data-bp-open>
                        <span class="ed-bp-item-name">
                            <span class="ed-bp-item-name-text">${escapeHtml(
                                b.name
                            )}</span>
                            <span class="ed-bp-draft-badge${
                                draftIds.has(b.id) ? " is-visible" : ""
                            }" data-bp-draft="${escapeHtml(b.id)}">草稿</span>
                        </span>
                        <span class="ed-bp-item-meta">${
                            (b.parts || []).length
                        } 部件 · ${formatTime(b.updatedAt)}</span>
                    </button>
                    <span class="ed-bp-item-ops">
                        <button type="button" class="ed-mini-btn" data-bp-rename
                                title="重命名蓝图">改名</button>
                        <button type="button" class="ed-mini-btn" data-bp-dup
                                title="复制蓝图">复制</button>
                        <button type="button"
                                class="ed-mini-btn ed-mini-danger${
                                    confirmDeleteId === b.id ? " is-confirm" : ""
                                }"
                                data-bp-del title="删除蓝图">${
                                    confirmDeleteId === b.id ? "确认删除" : "删除"
                                }</button>
                    </span>
                </div>`
            })
            .join("")

        applyPendingBpFocus()
    }

    // 列表重建后把焦点归还到指定蓝图项内的按钮（删除确认 / 重命名结束）。
    function applyPendingBpFocus() {
        if (!pendingBpFocus) return
        const { id, selector } = pendingBpFocus
        pendingBpFocus = null
        if (!id || !selector) return
        const item = bpListEl.querySelector(`[data-bp-id="${id}"]`)
        const target = item ? item.querySelector(selector) : null
        if (target) target.focus()
    }

    /**
     * 不重建列表 DOM，只切换各蓝图项的“草稿”角标，避免编辑防抖刷新时
     * 整列表 innerHTML 重建导致 hover 闪烁 / 重命名输入失焦。
     * 已落盘草稿以 store.listDrafts() 为准；当前 dirty 蓝图乐观显示。
     */
    function updateDraftBadges() {
        if (!store || !bpListEl) return
        const ids = new Set(
            collectDraftBadgeIds(
                store.listDrafts(),
                current && current.id,
                controller.getState().dirty
            )
        )
        bpListEl.querySelectorAll("[data-bp-id]").forEach((item) => {
            const badge = item.querySelector("[data-bp-draft]")
            if (!badge) return
            badge.classList.toggle("is-visible", ids.has(item.dataset.bpId))
        })
    }

    function flashState(message, type) {
        saveStateEl.textContent = message || "操作失败"
        saveStateEl.classList.remove("is-error", "is-success", "is-dirty")
        saveStateEl.classList.toggle("is-error", type === "error")
        saveStateEl.classList.toggle("is-success", type === "success")
        clearTimeout(stateTimer)
        stateTimer = setTimeout(() => {
            stateTimer = 0
            updateSaveState()
        }, 2600)
    }

    function flashError(message) {
        flashState(message, "error")
    }

    function flashSuccess(message) {
        flashState(message, "success")
    }

    function updateActionState() {
        // createBlankBlueprint 也会生成内存 id，是否已落库必须看 persisted，
        // 否则未保存的空白蓝图会被误判为可导出（Store 中并无该 id）。
        const canImport = !!store
        const canExport = !!store && persisted
        importBtn.disabled = !canImport
        exportBtn.disabled = !canExport
        importBtn.title = canImport
            ? "从 JSON 文件导入蓝图"
            : "蓝图存储未初始化"
        exportBtn.title = canExport
            ? "导出当前蓝图为 JSON 文件"
            : "请先新建或打开一个已保存的蓝图"

        const s = controller.getState()
        undoBtn.disabled = !s.past.length
        redoBtn.disabled = !s.future.length
        undoBtn.title = s.past.length ? "撤销（Ctrl+Z）" : "没有可撤销的操作"
        redoBtn.title = s.future.length ? "重做（Ctrl+Y）" : "没有可重做的操作"

        saveBtn.disabled = !store
        saveHangarBtn.disabled = !store
        saveBtn.title = store ? "保存到本地蓝图库" : "蓝图存储未初始化"
        saveHangarBtn.title = store
            ? "保存并返回机库"
            : "蓝图存储未初始化"

        // 试飞按钮：缺必需组时在 hover 提示里列出具体缺失项；
        // 必需组齐套即允许点击（决策 116 已接通烘焙 + 飞行引擎）。
        // 若实际烘焙不出几何，点击时 startTestFlight 会给出错误提示。
        const missingLabels = current
            ? findMissingRequired(current).map((g) => g.label)
            : []
        const flight = describeFlightReadiness({
            missingLabels,
            geometryReady: true
        })
        testFlightBtn.disabled = !flight.canFly
        testFlightBtn.title = current
            ? flight.title
            : "请先新建或打开蓝图"
    }

    function exportCurrent() {
        if (!store || !current || !current.id) {
            flashError("请先新建或打开蓝图")
            return
        }
        // 有未保存修改时先落库，保证导出的是最新编辑
        if (controller.getState().dirty) {
            const sr = controller.save()
            if (!sr.ok) {
                flashError("有未保存修改且保存失败，无法导出")
                return
            }
            current = sr.blueprint
            persisted = true
        }
        const r = store.exportBlueprint(current.id)
        if (!r.ok) {
            flashError(r.error === "not found" ? "蓝图不存在或已被删除" : "导出失败")
            return
        }
        downloadBlueprintJson(
            `${safeBlueprintFileName(current.name)}.skyroute.json`,
            r.json
        )
        flashSuccess("已导出蓝图文件")
    }

    async function handleImportFile(file) {
        if (!store || !file) return
        try {
            const text = await file.text()
            const r = store.importBlueprint(text)
            if (!r.ok) {
                const detail =
                    r.error ||
                    (Array.isArray(r.errors)
                        ? r.errors
                              .map((e) => (e && e.message) || String(e))
                              .join("；")
                        : "")
                flashError(detail ? `导入失败：${detail}` : "导入失败：文件格式不正确")
                return
            }
            store.setSelectedId(r.blueprint.id)
            loadBlueprint(r.blueprint, true)
            resetListFilter()
            renderBpList()
            closeMenu()
            flashSuccess(`已导入「${r.blueprint.name}」`)
        } catch (err) {
            flashError(
                `导入失败：${err && err.message ? err.message : "未知错误"}`
            )
        }
    }

    function loadBlueprint(bp, isPersisted, options = {}) {
        // 切换蓝图前，把防抖窗口内尚未落盘的旧编辑立即写入草稿，避免被新蓝图覆盖
        if (controller.getState().dirty) controller.flushDraft()
        // 默认载入后选中第一个部件（空白蓝图无部件，仍为 null）；
        // 新建等需要保持无选中的路径可显式传 selectFirst:false。
        const r = controller.replaceBlueprint(bp, {
            selectFirst: options.selectFirst !== false
        })
        current = r.blueprint
        persisted = !!isPersisted
        lastSelectedUid = null
        hideDraftBar()
        renderBlueprint()
        renderProps()
        // 仅用户主动从列表打开（openBlueprint）时检查目标蓝图的旧草稿；
        // 恢复草稿 / 新建 / 复制 / 导入 / 保存等内部载入路径不重复弹条。
        if (options.checkDraft) checkDraftOnOpen()
    }

    function initCurrent() {
        if (store) {
            const selectedId = store.getSelectedId()
            if (selectedId) {
                const bp = store.getBlueprint(selectedId)
                if (bp) {
                    loadBlueprint(bp, true)
                    checkDraftOnOpen()
                    return
                }
            }
        }
        loadBlueprint(createBlankBlueprint("falcon"), false)
        checkDraftOnOpen()
    }

    // 当前恢复条对应的草稿 id；可能与 current.id 不同（刷新后恢复的“游离新建”）
    let pendingDraftId = null

    function hideDraftBar() {
        draftBar.classList.add("is-hidden")
        pendingDraftId = null
    }

    function savedBlueprintIds() {
        if (!store) return new Set()
        return new Set(store.listBlueprints().map((b) => b.id))
    }

    /**
     * 首次进入编辑器时应提示的草稿：
     * 1. 当前蓝图自身的草稿（按 id 精确匹配，已保存 / 未保存都适用）；
     * 2. 当前是未保存空白页且自身无草稿时，若恰好只有一份“游离新建”草稿
     *    （id 不属于任何已保存蓝图），则兜底提示；存在多份游离草稿时不自动猜测，
     *    避免把别的蓝图草稿误恢复到当前空白页（M63s 修复多蓝图串台）。
     */
    function findDraftForOpen() {
        if (!store || !current) return null

        let own = null
        try {
            own = store.loadDraft(current.id)
        } catch {
            own = null
        }
        if (own) return own

        if (persisted) return null

        let orphans = []
        try {
            const savedIds = savedBlueprintIds()
            orphans = (
                typeof store.listDrafts === "function"
                    ? store.listDrafts()
                    : []
            ).filter((d) => !savedIds.has(d.id))
        } catch {
            orphans = []
        }

        if (orphans.length === 1) {
            try {
                return store.loadDraft(orphans[0].id)
            } catch {
                return null
            }
        }
        return null
    }

    function checkDraftOnOpen() {
        const draft = findDraftForOpen()
        if (!draft) {
            hideDraftBar()
            return
        }
        pendingDraftId = draft.id
        draftText.textContent = `检测到「${
            draft.name || "未命名蓝图"
        }」有未保存的草稿`
        draftBar.classList.remove("is-hidden")
    }

    function restoreDraft() {
        if (!store) return
        const draftId = pendingDraftId || (current && current.id)
        let draft = null
        try {
            draft = draftId ? store.loadDraft(draftId) : null
        } catch {
            draft = null
        }
        if (!draft) {
            hideDraftBar()
            return
        }
        const isPersisted = savedBlueprintIds().has(draft.id)
        loadBlueprint(draft, isPersisted)
        hideDraftBar()
        flashSuccess("已恢复未保存草稿")
    }

    function discardDraft() {
        const draftId = pendingDraftId || (current && current.id)
        if (draftId) controller.clearDraft(draftId)
        hideDraftBar()
        updateDraftBadges()
        flashSuccess("已丢弃草稿")
    }

    function openMenu() {
        if (!store) return
        renderBpList()
        bpMenu.classList.remove("is-hidden")
        bpMenuBtn.setAttribute("aria-expanded", "true")
        menuOpen = true
    }

    function closeMenu() {
        bpMenu.classList.add("is-hidden")
        bpMenuBtn.setAttribute("aria-expanded", "false")
        menuOpen = false
        renamingId = null
    }

    function toggleMenu() {
        if (menuOpen) closeMenu()
        else openMenu()
    }

    // 新建 / 复制 / 导入等产生新选中项的动作后，清空搜索与排序，
    // 保证新蓝图在列表中可见且高亮。
    function resetListFilter() {
        searchQuery = ""
        sortMode = "updated"
        if (searchInput) searchInput.value = ""
        if (sortSelect) sortSelect.value = "updated"
    }

    function nextDefaultName(existing) {
        const base = "未命名蓝图"
        const names = new Set((existing || []).map((b) => b.name))
        if (!names.has(base)) return base
        for (let i = 2; i < 100; i++) {
            const candidate = `${base} ${i}`
            if (!names.has(candidate)) return candidate
        }
        return `${base} ${Date.now() % 100000}`.slice(0, 12)
    }

    function createNewBlueprint() {
        const bp = createBlankBlueprint("falcon")
        if (store) {
            bp.name = nextDefaultName(store.listBlueprints())
            const r = store.saveBlueprint(bp)
            if (!r.ok) {
                flashError(r.error || "新建失败")
                return
            }
            store.setSelectedId(r.blueprint.id)
            loadBlueprint(r.blueprint, true)
        } else {
            loadBlueprint(bp, false)
        }
        resetListFilter()
        renderBpList()
        closeMenu()
    }

    function openBlueprint(id) {
        if (!store) return
        const bp = store.getBlueprint(id)
        if (!bp) return
        store.setSelectedId(id)
        // 主动切回该蓝图：若它有未保存草稿，载入已保存版本后提示恢复
        loadBlueprint(bp, true, { checkDraft: true })
        closeMenu()
    }

    function duplicateBlueprint(id) {
        if (!store) return
        const r = store.duplicateBlueprint(id)
        if (!r.ok) {
            flashError(r.error || "复制失败")
            return
        }
        store.setSelectedId(r.blueprint.id)
        loadBlueprint(r.blueprint, true)
        resetListFilter()
        renderBpList()
    }

    function armDelete(id) {
        confirmDeleteId = id
        // 重建后把焦点落到“确认删除”按钮，键盘可直接 Enter 完成二次确认。
        pendingBpFocus = { id, selector: "[data-bp-del].is-confirm" }
        renderBpList()
        clearTimeout(confirmTimer)
        confirmTimer = setTimeout(() => {
            confirmDeleteId = null
            renderBpList()
        }, 3000)
    }

    function cancelDeleteConfirm(id) {
        clearTimeout(confirmTimer)
        confirmDeleteId = null
        // Esc 取消后把焦点还给普通“删除”按钮。
        pendingBpFocus = { id, selector: "[data-bp-del]" }
        renderBpList()
    }

    function deleteBlueprint(id) {
        if (!store) return
        clearTimeout(confirmTimer)
        confirmDeleteId = null
        // 删除前的可见顺序用于把焦点移到相邻蓝图（下一项优先，末项回退上一项）。
        const neighbor = resolveBpDeleteNeighborFocus({
            deletedId: id,
            orderedIds: lastVisibleBpIds
        })
        const r = store.deleteBlueprint(id)
        if (!r.ok) {
            flashError(r.error || "删除失败")
            // 删除未发生：焦点回到该蓝图的普通“删除”按钮，便于重试。
            pendingBpFocus = { id, selector: "[data-bp-del]" }
            renderBpList()
            return
        }
        if (current && current.id === id) {
            loadBlueprint(createBlankBlueprint("falcon"), false)
        }
        if (neighbor) pendingBpFocus = neighbor
        renderBpList()
    }

    function startRename(id) {
        renamingId = id
        renderBpList()
        const input = bpListEl.querySelector("[data-bp-rename-input]")
        if (input) {
            input.focus()
            input.select()
        }
    }

    function cancelRename() {
        const id = renamingId
        renamingId = null
        if (id) pendingBpFocus = { id, selector: "[data-bp-rename]" }
        renderBpList()
    }

    function commitRename(id) {
        if (!store) {
            renamingId = null
            return
        }
        const bp = store.getBlueprint(id)
        const input = bpListEl.querySelector("[data-bp-rename-input]")
        const nextName = (input ? input.value : bp ? bp.name : "").trim()
        renamingId = null
        // 提交（含空名 / 未改动 / 校验失败退出编辑态）后把焦点还给“改名”按钮。
        pendingBpFocus = { id, selector: "[data-bp-rename]" }

        if (!bp) {
            renderBpList()
            return
        }
        // 空名或未改动：直接退出编辑态，不写存储
        if (!nextName || nextName === bp.name) {
            renderBpList()
            return
        }

        // 重命名当前正在编辑的蓝图时，基于 controller 内存态（含未保存修改）
        // 改名并立即保存，避免用旧存储覆盖掉尚未保存的部件编辑。
        if (current && current.id === id) {
            const nr = controller.setBlueprintName(nextName)
            if (!nr.ok) {
                flashError((nr.errors || []).join("；") || "重命名失败")
                renderBpList()
                return
            }
            const sr = controller.save()
            if (!sr.ok) {
                flashError(
                    (sr.errors || []).join("；") || "重命名保存失败"
                )
                renderBpList()
                return
            }
            current = sr.blueprint
            persisted = true
            store.setSelectedId(id)
            renderBpList()
            flashSuccess("已重命名")
            return
        }

        const r = store.saveBlueprint({ ...bp, name: nextName })
        if (!r.ok) {
            const detail =
                r.error ||
                (Array.isArray(r.errors)
                    ? r.errors
                          .map((e) => (e && e.message) || String(e))
                          .join("；")
                    : "")
            flashError(detail ? `重命名失败：${detail}` : "重命名失败")
            renderBpList()
            return
        }
        if (current && current.id === id) {
            loadBlueprint(r.blueprint, true)
        }
        // 若新名称不再匹配当前搜索词，清空过滤，保证刚改名的项仍可见
        const keyword = searchQuery.trim().toLowerCase()
        if (keyword && !nextName.toLowerCase().includes(keyword)) {
            resetListFilter()
        }
        renderBpList()
        flashSuccess("已重命名")
    }

    function saveCurrent({ andClose = false } = {}) {
        if (!store) {
            flashError("蓝图存储未初始化")
            return false
        }
        const r = controller.save()
        if (!r.ok) {
            flashError((r.errors || []).join("；") || "保存失败")
            return false
        }
        current = r.blueprint
        persisted = true
        store.setSelectedId(r.blueprint.id)
        // 正式落库后草稿使命完成，清掉防抖定时器与本地草稿
        controller.clearDraft()
        hideDraftBar()
        renderBpList()
        updateSaveState()
        flashSuccess("已保存蓝图")
        if (andClose) close()
        return true
    }

    function render() {
        renderCats()
        renderParts()
        renderBlueprint()
        renderProps()
    }

    // ---------- 事件绑定 ----------

    catsEl.addEventListener("click", (e) => {
        const btn = e.target.closest("[data-cat]")
        if (!btn) return
        activeCategory = btn.dataset.cat
        renderCats()
        renderParts()
    })

    // 添加部件
    partsEl.addEventListener("click", (e) => {
        const btn = e.target.closest("[data-part-add]")
        if (!btn) return
        const r = controller.addPart(btn.dataset.partAdd)
        if (!r.ok) {
            flashError((r.errors || []).join("；") || "添加失败")
        }
    })

    // 层级选中（鼠标 + 键盘）
    layersEl.addEventListener("click", (e) => {
        const upBtn = e.target.closest("[data-layer-up]")
        const downBtn = e.target.closest("[data-layer-down]")
        if (upBtn || downBtn) {
            const row = e.target.closest("[data-layer-uid]")
            if (!row) return
            const uid = row.dataset.layerUid
            const dir = upBtn ? -1 : 1
            const r = controller.movePart(uid, dir)
            if (!r.ok) {
                flashError((r.errors || []).join("；") || "移动失败")
                return
            }
            // 列表重建后把焦点交还给同方向按钮，便于连续点击 / 键盘操作
            if (r.changed) {
                const sel = upBtn ? "[data-layer-up]" : "[data-layer-down]"
                layersEl
                    .querySelector(`[data-layer-uid="${uid}"] ${sel}`)
                    ?.focus()
            }
            return
        }
        const row = e.target.closest("[data-layer-uid]")
        if (!row) return
        controller.select(row.dataset.layerUid)
    })
    layersEl.addEventListener("keydown", (e) => {
        // 焦点在排序等内部按钮上时交给原生 click，避免与行的选中快捷键冲突
        if (e.target.closest && e.target.closest("button")) return
        const row = e.target.closest("[data-layer-uid]")
        if (!row) return

        // Alt+↑/↓ 上移 / 下移当前部件（与行内排序按钮走同一 controller 动作）。
        const reorder = resolveLayerReorderShortcut(e)
        if (reorder) {
            e.preventDefault()
            const uid = row.dataset.layerUid
            const r = controller.movePart(uid, reorder === "move-up" ? -1 : 1)
            if (!r.ok) {
                flashError((r.errors || []).join("；") || "移动失败")
            }
            // 成功后 renderBlueprint 按 data-layer-uid 把焦点恢复到移动后的同一行；
            // 到达首/末边界 changed=false 时不重建，焦点本就留在该行。
            return
        }

        // ↑/↓ 在部件顺序中移动选中；到达首/末边界时不拦截，保留浏览器滚动。
        const arrow = resolveLayerArrow(e)
        if (arrow) {
            const parts = controller.getState().blueprint.parts || []
            const uid = row.dataset.layerUid
            const currentIndex = parts.findIndex((p) => p.uid === uid)
            const nextIndex = nextLayerIndex(
                currentIndex,
                parts.length,
                arrow
            )
            if (nextIndex == null) return
            e.preventDefault()
            const nextUid = parts[nextIndex].uid
            controller.select(nextUid)
            // renderBlueprint 会把焦点恢复到重建前的旧行，这里改焦到新选中行。
            const nextRow = layersEl.querySelector(
                `[data-layer-uid="${nextUid}"]`
            )
            if (nextRow) nextRow.focus()
            return
        }

        if (e.key !== "Enter" && e.key !== " ") return
        e.preventDefault()
        controller.select(row.dataset.layerUid)
    })

    // 预览视角切换（纯本地展示态，不进历史 / 草稿）
    for (const btn of previewTabs) {
        btn.addEventListener("click", () => {
            const view = btn.dataset.view
            if (!view || view === previewView) return
            endPreviewDrag(null, true)
            previewView = view
            renderPreview()
        })
    }

    // 中栏示意图：按下即选中并可直接拖拽移动（俯视 X/Z、侧视 Y/Z）。
    // 真实 3D 射线拾取 / Gizmo 仍待 BlueprintGeometry + EditorScene 落地。
    previewCanvas.addEventListener("pointerdown", (e) => {
        if (e.button !== undefined && e.button !== 0) return
        const shape = e.target.closest && e.target.closest("[data-uid]")
        if (!shape) return
        const uid = shape.dataset.uid
        if (!uid) return

        // 先选中（select 会同步重建 SVG），再记录拖拽起点
        if (controller.getState().selectedUid !== uid) {
            controller.select(uid)
        }

        const part = (controller.getState().blueprint.parts || []).find(
            (p) => p.uid === uid
        )
        if (!part) return
        const startPos = Array.isArray(part.transform && part.transform.position)
            ? part.transform.position.slice()
            : [0, 0, 0]

        const svg = previewCanvas.querySelector("svg")
        const startSvg = clientToSvgPoint(svg, e.clientX, e.clientY)
        let viewBox = null
        if (svg && svg.viewBox && svg.viewBox.baseVal) {
            const vb = svg.viewBox.baseVal
            viewBox = [vb.x, vb.y, vb.width, vb.height]
        }

        previewDrag = {
            uid,
            pointerId: e.pointerId,
            startClientX: e.clientX,
            startClientY: e.clientY,
            startSvg,
            startPos,
            viewBox,
            moved: false,
            errorShown: false
        }
        try {
            previewCanvas.setPointerCapture(e.pointerId)
        } catch (_) {
            /* 某些环境不支持指针捕获时退化为普通事件 */
        }
    })

    previewCanvas.addEventListener("pointermove", (e) => {
        const drag = previewDrag
        if (!drag || e.pointerId !== drag.pointerId) return

        if (!drag.moved) {
            const dx = e.clientX - drag.startClientX
            const dy = e.clientY - drag.startClientY
            if (Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return
            drag.moved = true
            // 连续移动合并为一条撤销历史
            controller.beginBatch()
            previewCanvas.classList.add("is-dragging")
        }

        const svg = previewCanvas.querySelector("svg")
        const cur = clientToSvgPoint(svg, e.clientX, e.clientY)
        if (!cur || !drag.startSvg) return

        const dxSvg = cur.x - drag.startSvg.x
        const dySvg = cur.y - drag.startSvg.y
        const nextPos = positionAfterDrag(
            previewView,
            drag.startPos,
            dxSvg,
            dySvg
        )
        const r = controller.updateTransform(drag.uid, { position: nextPos })
        if (!r.ok && !drag.errorShown) {
            drag.errorShown = true
            flashError((r.errors || []).join("；") || "位置更新失败")
        }
    })

    previewCanvas.addEventListener("pointerup", (e) => {
        const wasMoved = !!(previewDrag && previewDrag.moved)
        endPreviewDrag(e, true)
        if (wasMoved) {
            // 拖拽结束后浏览器仍会派发 click，吞掉这次重复选中
            suppressPreviewClick = true
            setTimeout(() => {
                suppressPreviewClick = false
            }, 0)
        }
    })

    previewCanvas.addEventListener("pointercancel", (e) => {
        endPreviewDrag(e, true)
    })

    previewCanvas.addEventListener("click", (e) => {
        if (suppressPreviewClick) return
        const shape = e.target.closest && e.target.closest("[data-uid]")
        if (!shape) return
        const uid = shape.dataset.uid
        if (uid && controller.getState().selectedUid !== uid) {
            controller.select(uid)
        }
    })

    // 连续输入合并为一条历史，失焦回填钳制值。
    // 监听挂在浮层根：整机颜色容器在部件 fieldset 之外，也需要覆盖。
    const BATCH_SELECTOR =
        '[data-ed="tf"],[data-ed="base-color"],[data-ed="part-color"],[data-ed="param"]'
    overlay.addEventListener("focusin", (e) => {
        if (e.target.matches(BATCH_SELECTOR)) {
            controller.beginBatch()
        }
    })
    overlay.addEventListener("focusout", (e) => {
        if (e.target.matches(BATCH_SELECTOR)) {
            controller.endBatch()
            if (
                e.target.matches('[data-ed="tf"]') ||
                e.target.matches('[data-ed="part-color"]') ||
                e.target.matches('[data-ed="param"]')
            ) {
                syncPropsValues()
            }
        }
    })

    partPropsEl.addEventListener("input", (e) => {
        const colorInput = e.target.closest('[data-ed="part-color"]')
        if (colorInput) {
            const uid = controller.getState().selectedUid
            if (!uid) return
            const r = controller.setPartColor(uid, colorInput.value)
            if (!r.ok) {
                flashError((r.errors || []).join("；") || "部件颜色更新失败")
            }
            return
        }

        const paramInput = e.target.closest('[data-ed="param"]')
        if (paramInput) {
            const uid = controller.getState().selectedUid
            if (!uid) return
            const key = paramInput.dataset.key
            let value
            if (paramInput.type === "checkbox") {
                value = paramInput.checked
            } else if (paramInput.tagName === "SELECT") {
                value = paramInput.value
            } else {
                value = parseFloat(paramInput.value)
                if (!Number.isFinite(value)) return
            }
            const r = controller.setPartParam(uid, key, value)
            if (!r.ok) {
                flashError((r.errors || []).join("；") || "部件参数更新失败")
                // 越界 / 非法值被拒绝后，失焦或下一次同步时回填合法值。
                syncPropsValues()
            }
            return
        }

        const input = e.target.closest('[data-ed="tf"]')
        if (!input) return
        const uid = controller.getState().selectedUid
        if (!uid) return
        const value = parseFloat(input.value)
        if (!Number.isFinite(value)) return
        const group = input.dataset.group
        const axis = Number(input.dataset.axis)
        const vec = [undefined, undefined, undefined]
        vec[axis] = value
        const r = controller.updateTransform(uid, { [group]: vec })
        if (!r.ok) {
            flashError((r.errors || []).join("；") || "变换更新失败")
        }
    })

    // 整机颜色（蓝图级，不依赖选中部件）
    baseColorInputs.forEach((input) => {
        input.addEventListener("input", () => {
            const r = controller.setBaseColor(
                input.dataset.key,
                input.value
            )
            if (!r.ok) {
                flashError((r.errors || []).join("；") || "颜色更新失败")
            }
        })
    })

    // 显隐
    visibleInput.addEventListener("change", () => {
        const uid = controller.getState().selectedUid
        if (!uid) return
        controller.setPartVisible(uid, visibleInput.checked)
    })

    // 复制 / 删除部件
    partPropsEl.addEventListener("click", (e) => {
        const uid = controller.getState().selectedUid
        if (e.target.closest('[data-ed="part-color-reset"]')) {
            if (!uid) return
            const r = controller.setPartColor(uid, "")
            if (!r.ok) {
                flashError((r.errors || []).join("；") || "清除部件颜色失败")
                return
            }
            syncPropsValues()
            return
        }
        if (e.target.closest('[data-ed="param-reset"]')) {
            if (!uid) return
            const r = controller.resetPartParams(uid)
            if (!r.ok) {
                flashError((r.errors || []).join("；") || "恢复默认参数失败")
                return
            }
            syncPropsValues()
            return
        }
        if (e.target.closest('[data-ed="transform-reset"]')) {
            if (!uid) return
            const r = controller.resetTransform(uid)
            if (!r.ok) {
                flashError((r.errors || []).join("；") || "变换重置失败")
                return
            }
            syncPropsValues()
            return
        }
        if (e.target.closest('[data-ed="dup-part"]')) {
            duplicateSelectedPart()
        }
        if (e.target.closest('[data-ed="del-part"]')) {
            deleteSelectedPart()
        }
    })

    function duplicateSelectedPart({ focusSelected = false } = {}) {
        const uid = controller.getState().selectedUid
        if (!uid) return
        const r = controller.duplicatePart(uid)
        if (!r.ok) {
            flashError((r.errors || []).join("；") || "复制失败")
            return
        }
        // 键盘 Ctrl+D 后选中已跳到副本，焦点同步到副本行，避免“选中与焦点分离”。
        focusLayerRow(
            resolveMutationFocusUid({
                focusRequested: focusSelected,
                ok: true,
                selectedUid: controller.getState().selectedUid
            })
        )
    }

    function deleteSelectedPart({ focusSelected = false } = {}) {
        const uid = controller.getState().selectedUid
        if (!uid) return
        const r = controller.removePart(uid)
        if (!r.ok) {
            flashError((r.errors || []).join("；") || "删除失败")
            return
        }
        // 键盘 Delete 后被删行已消失，焦点落到 Controller 选定的相邻行。
        focusLayerRow(
            resolveMutationFocusUid({
                focusRequested: focusSelected,
                ok: true,
                selectedUid: controller.getState().selectedUid
            })
        )
    }

    function focusLayerRow(uid) {
        if (!uid) return
        const row = layersEl.querySelector(`[data-layer-uid="${uid}"]`)
        if (row) row.focus()
    }

    undoBtn.addEventListener("click", () => controller.undo())
    redoBtn.addEventListener("click", () => controller.redo())

    saveBtn.addEventListener("click", () => saveCurrent())
    saveHangarBtn.addEventListener("click", () => saveCurrent({ andClose: true }))
    testFlightBtn.addEventListener("click", startTestFlight)

    if (perfToggleEl) {
        perfToggleEl.addEventListener("change", () => {
            perfEnabled = !!perfToggleEl.checked
            try {
                if (perfEnabled) {
                    window.localStorage.setItem(BP_PERF_STORAGE_KEY, "1")
                } else {
                    window.localStorage.removeItem(BP_PERF_STORAGE_KEY)
                }
            } catch {
                /* 存储被禁用时仅当前会话生效 */
            }
            try {
                // 同步 URL，使 FlightEngine 试飞时读到的开关与界面一致（保留 v 等参数）。
                const search = buildPerfSearch(
                    window.location.search,
                    perfEnabled
                )
                window.history.replaceState(
                    null,
                    "",
                    window.location.pathname +
                        search +
                        window.location.hash
                )
            } catch {
                /* 受限环境不允许 replaceState 时忽略，localStorage 仍可作为兜底 */
            }
            renderStats()
        })
    }

    bpMenuBtn.addEventListener("click", toggleMenu)
    bpNewBtn.addEventListener("click", createNewBlueprint)

    searchInput.addEventListener("input", () => {
        searchQuery = searchInput.value
        renderBpList()
    })
    searchInput.addEventListener("keydown", (e) => {
        if (resolveSearchEscape(e, !!searchQuery)) {
            e.preventDefault()
            searchInput.value = ""
            searchQuery = ""
            renderBpList()
            return
        }
        // 无搜索词时 Esc 收起蓝图菜单，并把焦点归还菜单触发按钮。
        if (resolveMenuCloseEscape(e, menuOpen)) {
            e.preventDefault()
            closeMenu()
            bpMenuBtn.focus()
        }
    })
    sortSelect.addEventListener("change", () => {
        sortMode = sortSelect.value
        renderBpList()
    })

    importBtn.addEventListener("click", () => {
        if (!store) return
        // 清空 value，使重复选择同一个文件也能再次触发 change
        importFile.value = ""
        importFile.click()
    })
    importFile.addEventListener("change", () => {
        const file = importFile.files && importFile.files[0]
        if (file) handleImportFile(file)
        importFile.value = ""
    })
    exportBtn.addEventListener("click", exportCurrent)

    bpListEl.addEventListener("click", (e) => {
        // 复制/删除会重建列表 DOM，被点节点随即脱离文档；
        // 阻止冒泡，避免 document 的“点击外部关闭”把它误判为外部点击。
        e.stopPropagation()
        const item = e.target.closest("[data-bp-id]")
        if (!item) return
        const id = item.dataset.bpId

        // 重命名编辑态：输入框与确定/取消自行处理，不触发“打开蓝图”
        if (e.target.closest("[data-bp-rename-input]")) return
        if (e.target.closest("[data-bp-rename-cancel]")) {
            cancelRename()
            return
        }
        if (e.target.closest("[data-bp-rename-ok]")) {
            commitRename(id)
            return
        }
        if (e.target.closest("[data-bp-rename]")) {
            startRename(id)
            return
        }

        if (e.target.closest("[data-bp-del]")) {
            if (confirmDeleteId === id) deleteBlueprint(id)
            else armDelete(id)
            return
        }
        if (e.target.closest("[data-bp-dup]")) {
            duplicateBlueprint(id)
            return
        }
        openBlueprint(id)
    })

    bpListEl.addEventListener("keydown", (e) => {
        const input =
            e.target && e.target.closest
                ? e.target.closest("[data-bp-rename-input]")
                : null
        if (input) {
            const item = input.closest("[data-bp-id]")
            const id = item ? item.dataset.bpId : null
            if (e.key === "Enter") {
                e.preventDefault()
                commitRename(id)
            } else if (e.key === "Escape") {
                e.preventDefault()
                cancelRename()
            }
            return
        }
        // 删除二次确认态：Esc 取消并归还焦点（Enter / Space 由原生按钮 click 处理）。
        if (resolveBpDeleteCancelEscape(e, !!confirmDeleteId)) {
            e.preventDefault()
            cancelDeleteConfirm(confirmDeleteId)
        }
    })

    function onDocumentClick(e) {
        if (!menuOpen) return
        if (bpMenu.contains(e.target) || bpMenuBtn.contains(e.target)) return
        closeMenu()
    }
    document.addEventListener("click", onDocumentClick)

    // Ctrl/Cmd+Z 撤销、Ctrl+Shift+Z / Ctrl+Y 重做；输入框内不拦截（保留原生文本撤销）。
    function onDocumentKeydown(e) {
        if (overlay.classList.contains("is-hidden")) return
        const history = resolveHistoryShortcut(e)
        if (history) {
            e.preventDefault()
            if (history === "undo") controller.undo()
            else controller.redo()
            return
        }
        if (resolveSaveShortcut(e)) {
            e.preventDefault()
            saveCurrent()
            return
        }
        if (resolveSearchFocusShortcut(e)) {
            e.preventDefault()
            // 搜索框在蓝图下拉菜单内，先确保菜单展开再聚焦。
            if (!menuOpen) openMenu()
            searchInput.focus()
            searchInput.select()
            return
        }
        // 蓝图列表项内的 Delete / Ctrl+D 交给列表自身（避免与蓝图删除确认态冲突）。
        const inBlueprintList = !!(
            e.target &&
            e.target.closest &&
            e.target.closest("[data-bp-id]")
        )
        if (inBlueprintList) return
        if (resolveDeletePartShortcut(e)) {
            if (controller.getState().selectedUid) {
                e.preventDefault()
                deleteSelectedPart({ focusSelected: true })
            }
            return
        }
        if (resolveDuplicateShortcut(e)) {
            if (controller.getState().selectedUid) {
                e.preventDefault()
                duplicateSelectedPart({ focusSelected: true })
            }
        }
    }
    document.addEventListener("keydown", onDocumentKeydown)

    q('[data-ed="close"]').addEventListener("click", close)
    draftRestoreBtn.addEventListener("click", restoreDraft)
    draftDiscardBtn.addEventListener("click", discardDraft)

    initCurrent()
    render()

    function open(blueprintId) {
        // 从机库蓝图卡片进入时，先选中并加载指定蓝图
        if (blueprintId && store) {
            const bp = store.getBlueprint(blueprintId)
            if (bp) {
                store.setSelectedId(blueprintId)
                loadBlueprint(bp, true)
                renderBpList()
            }
        }
        overlay.classList.remove("is-hidden")
        // close() 会暂停 3D 渲染循环；重开时若停留在 3D 标签，
        // renderPreview 会复用实例、同步配色并恢复 rAF（含 0 尺寸重试）。
        renderPreview()
    }

    function close() {
        // 若拖拽中关闭，先闭合批处理历史，再把防抖窗口内的最后一次编辑落草稿
        endPreviewDrag(null, true)
        if (controller.getState().dirty) controller.flushDraft()
        if (preview3D) preview3D.setVisible(false)
        overlay.classList.add("is-hidden")
        closeMenu()
        onClose()
    }

    function isOpen() {
        return !overlay.classList.contains("is-hidden")
    }

    function destroy() {
        endPreviewDrag(null, true)
        if (controller.getState().dirty) controller.flushDraft()
        clearTimeout(stateTimer)
        clearTimeout(confirmTimer)
        if (preview3DRetry) cancelAnimationFrame(preview3DRetry)
        if (preview3D) preview3D.destroy()
        preview3D = null
        document.removeEventListener("click", onDocumentClick)
        document.removeEventListener("keydown", onDocumentKeydown)
        overlay.remove()
    }

    return { open, close, isOpen, render, destroy }
}
