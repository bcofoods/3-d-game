/**
 * M19 编辑器 3D 整机涂装预览（决策 108）。
 *
 * 定位：在蓝图编辑器中栏提供一个**只读**的真实 3D 飞机视图，复用飞行中同一套
 * PlaneGeometry + M65 CPU 光照（半球环境 / Blinn-Phong / Fresnel / ACES），
 * 让玩家改整机色 / 蓝图色时立刻看到质感变化。
 *
 * 边界（重要，避免误解）：
 * - 本视图展示的是**官方整机**（含机翼 / 座舱 / 起落架 / 尾焰等全部部件），
 *   用于涂装与整体姿态预览；蓝图里逐个部件的位置 / 旋转 / 缩放 / 显隐 /
 *   部件级改色，在“逐件几何烘焙 + 渲染包装”接通前仍以俯视 / 侧视 2D 为准。
 * - 不做射线拾取、Gizmo、部件拖拽（renderer3d 无 raycast / TransformControls）。
 * - 静态展示：用一个恒等变换的轻量 model 驱动 PlaneGeometry.update，
 *   起落架保持放下（gearAnim=1），不模拟飞行 / 尾焰推力。
 *
 * 生命周期：EditorUI 在首次切到“3D”标签且容器有尺寸时懒创建；切回 2D 时
 * setVisible(false) 暂停 rAF；关闭 / 销毁编辑器时 destroy() 释放 WebGL 资源。
 * WebGL 不可用时工厂不抛错，返回 available=false 的空实现，由 UI 显示提示。
 */
import { Renderer3D } from "../../vendor/renderer3d.js"
import PlaneGeometry from "../PlaneGeometry.js"
import { normalizeLivery } from "../Livery.js"
import { createBlueprintAssembly } from "./BlueprintAssembly3D.js"

const MIN_DISTANCE = 6
const MAX_DISTANCE = 22
const AUTO_ROTATE_DELAY = 2200
const AUTO_ROTATE_SPEED = 10 // 度 / 秒

/**
 * 恒等变换 model：PlaneGeometry.update 只需要 transform / transformDirection
 * 把局部顶点写入 out，以及 gearAnim 控制起落架收放。
 */
function createIdentityModel() {
    return {
        gearAnim: 1,
        transform(x, y, z, out) {
            out[0] = x
            out[1] = y
            out[2] = z
            return out
        },
        transformDirection(x, y, z, out) {
            out[0] = x
            out[1] = y
            out[2] = z
            return out
        }
    }
}

function clamp(v, min, max) {
    return Math.min(max, Math.max(min, v))
}

/**
 * 创建编辑器 3D 预览。
 *
 * @param {HTMLElement} container 挂载容器（必须有非 0 宽高）
 * @param {object} [options]
 * @param {Record<string,string>} [options.colors] 初始涂装（扁平 colors）
 * @param {boolean} [options.autoRotate=true] 无操作时是否缓慢自动旋转
 * @returns {{
 *   available:boolean,
 *   setColors:(colors:object)=>void,
 *   setVisible:(visible:boolean)=>void,
 *   setAutoRotate:(on:boolean)=>void,
 *   destroy:()=>void
 * }}
 */
export function createEditorPreview3D(container, options = {}) {
    const noop = () => {}
    const unavailable = {
        available: false,
        setColors: noop,
        setBlueprintParts: noop,
        setVisible: noop,
        setAutoRotate: noop,
        destroy: noop
    }

    if (!container || typeof container !== "object") return unavailable

    let renderer = null
    let plane = null
    let resizeObserver = null
    let rafId = 0
    let visible = true
    let destroyed = false
    let lastFrame = 0
    let lastColorSig = ""
    let autoRotate = options.autoRotate !== false

    // 蓝图逐件装配（决策 111）：烘焙件叠加层 + 被接管的整机 key。
    let assembly = null
    let suppressedKeys = new Set()
    const hiddenByAssembly = new Set()

    // 轨道交互状态
    let dragging = false
    let lastPointerX = 0
    let lastPointerY = 0
    let lastInteractAt = 0

    const identityModel = createIdentityModel()

    function colorSignature(colors) {
        try {
            return JSON.stringify(normalizeLivery(colors))
        } catch {
            return ""
        }
    }

    function setColors(colors) {
        if (!plane) return
        const sig = colorSignature(colors)
        if (!sig || sig === lastColorSig) return
        lastColorSig = sig
        // applyLivery 内部会重建 fuselage / 机翼 / canopy 的逐顶点色并 update。
        plane.applyLivery(normalizeLivery(colors))
    }

    /**
     * 下发蓝图烘焙结果（含 visible=false）。装配器按 uid 增量同步，
     * 并返回蓝图出现过的 geometryKey；这些 key 的整机同名部件会被淡出，
     * 未覆盖的 key（机翼等）继续显示整机参考。
     */
    function setBlueprintParts(parts) {
        if (!assembly) return
        suppressedKeys = assembly.sync(parts) || new Set()
    }

    /** 每帧把被蓝图接管的整机部件压到透明；接管解除时恢复其原始透明度。 */
    function suppressReferenceParts() {
        if (!plane || !renderer) return
        for (const part of plane.parts) {
            if (!part.primitive) continue
            if (suppressedKeys.has(part.name)) {
                // flame 分支每帧会重写 opacity，因此这里必须每帧压制。
                renderer.update(part.primitive, { opacity: 0 })
                hiddenByAssembly.add(part.name)
            } else if (hiddenByAssembly.has(part.name)) {
                renderer.update(part.primitive, { opacity: part.opacity })
                hiddenByAssembly.delete(part.name)
            }
        }
    }

    function frame(now) {
        if (destroyed) return
        rafId = requestAnimationFrame(frame)
        if (!visible || !renderer || !plane) return

        const dt = lastFrame ? Math.min(0.05, (now - lastFrame) / 1000) : 0
        lastFrame = now

        const camera = renderer.camera
        if (
            autoRotate &&
            !dragging &&
            now - lastInteractAt > AUTO_ROTATE_DELAY
        ) {
            camera.alpha = (camera.alpha || 0) + dt * AUTO_ROTATE_SPEED
        }

        camera.update()
        const eye = camera.eye()

        const env = {
            time: now / 1000,
            eye,
            lightDir: renderer.light.direction,
            lightColor: renderer.light.color,
            // 与 FlightEngine 一致的黄昏冷天空 / 暖地面半球环境
            sky: [0.32, 0.42, 0.6],
            ground: [0.16, 0.13, 0.11],
            throttle: 0
        }

        plane.update(identityModel, renderer, env)
        if (assembly) assembly.update(env)
        suppressReferenceParts()

        renderer.render()
    }

    function startLoop() {
        if (rafId || destroyed) return
        lastFrame = 0
        rafId = requestAnimationFrame(frame)
    }

    function stopLoop() {
        if (rafId) cancelAnimationFrame(rafId)
        rafId = 0
        lastFrame = 0
    }

    function setVisible(next) {
        visible = !!next
        if (visible) {
            // 从 display:none 切回时容器尺寸可能已变化，先同步一次。
            const w = container.clientWidth
            const h = container.clientHeight
            if (w > 0 && h > 0 && renderer) renderer.resize(w, h)
            startLoop()
        } else {
            stopLoop()
        }
    }

    function setAutoRotate(on) {
        autoRotate = !!on
        if (on) lastInteractAt = 0
    }

    function onPointerDown(e) {
        if (e.button !== undefined && e.button !== 0) return
        dragging = true
        lastPointerX = e.clientX
        lastPointerY = e.clientY
        lastInteractAt = performance.now()
        if (container.setPointerCapture && e.pointerId !== undefined) {
            try {
                container.setPointerCapture(e.pointerId)
            } catch {
                /* 忽略捕获失败 */
            }
        }
    }

    function onPointerMove(e) {
        if (!dragging || !renderer) return
        const dx = e.clientX - lastPointerX
        const dy = e.clientY - lastPointerY
        lastPointerX = e.clientX
        lastPointerY = e.clientY
        lastInteractAt = performance.now()

        const camera = renderer.camera
        // 横向拖拽绕 Y 旋转；纵向拖拽改变俯仰（限制在合理范围，避免翻转）。
        camera.alpha = (camera.alpha || 0) - dx * 0.35
        camera.beta = clamp((camera.beta || 0) + dy * 0.25, -18, 78)
    }

    function endPointer(e) {
        if (!dragging) return
        dragging = false
        lastInteractAt = performance.now()
        if (
            e &&
            container.releasePointerCapture &&
            e.pointerId !== undefined
        ) {
            try {
                container.releasePointerCapture(e.pointerId)
            } catch {
                /* 忽略 */
            }
        }
    }

    function onWheel(e) {
        if (!renderer) return
        e.preventDefault()
        const camera = renderer.camera
        const factor = 1 + (e.deltaY || 0) * 0.0012
        camera.distance = clamp(
            (camera.distance || 10) * factor,
            MIN_DISTANCE,
            MAX_DISTANCE
        )
    }

    function destroy() {
        if (destroyed) return
        destroyed = true
        stopLoop()
        if (resizeObserver) {
            resizeObserver.disconnect()
            resizeObserver = null
        }
        container.removeEventListener("pointerdown", onPointerDown)
        container.removeEventListener("pointermove", onPointerMove)
        container.removeEventListener("pointerup", endPointer)
        container.removeEventListener("pointercancel", endPointer)
        container.removeEventListener("wheel", onWheel)

        if (assembly) {
            try {
                assembly.dispose()
            } catch {
                /* 释放失败不影响关闭流程 */
            }
            assembly = null
        }
        suppressedKeys = new Set()
        hiddenByAssembly.clear()

        if (renderer) {
            try {
                renderer.dispose && renderer.dispose()
            } catch {
                /* 释放失败不影响关闭流程 */
            }
            const canvas = renderer.canvas
            if (canvas && canvas.parentNode === container) {
                container.removeChild(canvas)
            }
        }
        renderer = null
        plane = null
    }

    // ---- 初始化（WebGL 失败时降级为不可用，不阻断编辑器）----
    const width = container.clientWidth
    const height = container.clientHeight
    if (width <= 0 || height <= 0) {
        // 容器尚未布局（例如首次切到 3D 但仍在隐藏态）；交由 EditorUI 重试。
        return unavailable
    }

    try {
        renderer = new Renderer3D(container, {
            width,
            height,
            dpr: Math.min(window.devicePixelRatio || 1, 2),
            camera: {
                projection: "perspective",
                fov: 45,
                near: 0.1,
                far: 400,
                alpha: 32,
                beta: 14,
                distance: 10.5,
                center: [0, 0.15, 0]
            },
            light: {
                ambient: 0.6,
                intensity: 0.98,
                direction: [0.55, 0.36, -0.55],
                color: [1.0, 0.84, 0.68]
            }
        })

        const initialColors = normalizeLivery(options.colors)
        lastColorSig = JSON.stringify(initialColors)
        plane = new PlaneGeometry(initialColors)
        plane.addTo(renderer)
        assembly = createBlueprintAssembly(renderer, {
            env: {
                lightDir: renderer.light.direction,
                lightColor: renderer.light.color,
                sky: [0.32, 0.42, 0.6],
                ground: [0.16, 0.13, 0.11]
            }
        })

        container.addEventListener("pointerdown", onPointerDown)
        container.addEventListener("pointermove", onPointerMove)
        container.addEventListener("pointerup", endPointer)
        container.addEventListener("pointercancel", endPointer)
        container.addEventListener("wheel", onWheel, { passive: false })

        if (typeof ResizeObserver !== "undefined") {
            resizeObserver = new ResizeObserver(() => {
                if (!renderer || destroyed) return
                const w = container.clientWidth
                const h = container.clientHeight
                if (w > 0 && h > 0) renderer.resize(w, h)
            })
            resizeObserver.observe(container)
        }

        startLoop()

        return {
            available: true,
            setColors,
            setBlueprintParts,
            setVisible,
            setAutoRotate,
            destroy
        }
    } catch (err) {
        // WebGL 不可用 / 上下文创建失败：清理半成品并返回空实现。
        try {
            if (assembly) assembly.dispose()
        } catch {
            /* ignore */
        }
        assembly = null
        try {
            if (renderer && renderer.canvas && renderer.canvas.parentNode) {
                renderer.canvas.parentNode.removeChild(renderer.canvas)
            }
        } catch {
            /* ignore */
        }
        renderer = null
        plane = null
        return {
            ...unavailable,
            error: err && err.message ? err.message : String(err)
        }
    }
}
