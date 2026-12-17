/**
 * M58 发版后旧标签页的懒加载 chunk 失效兜底。
 *
 * contenthash 构建会在发版后清理旧 chunk；长期未刷新的页面再点路由时，
 * 动态 import 可能失败并导致白屏。处理策略：
 *  1. 首次遇到 chunk / 模块加载失败：自动刷新一次，拿到最新 index.html 与 chunk；
 *  2. 刷新后仍失败（多为断网或服务异常）：显示手动重载卡片，避免无限刷新；
 *  3. 应用成功挂载并稳定运行后清除刷新计数。
 *
 * 只识别资源 / 模块加载类错误，普通业务运行时异常不弹窗，避免打扰游戏。
 */

const RELOAD_KEY = "sky-route-chunk-reloads"
const MAX_AUTO_RELOAD = 1

const CHUNK_RE =
    /loading (?:css )?chunk|chunkloaderror|failed to fetch dynamically imported module|error loading dynamically imported module|importing a module script failed|error loading module/i

function readCount() {
    try {
        return Number(sessionStorage.getItem(RELOAD_KEY)) || 0
    } catch (e) {
        return 0
    }
}

function writeCount(n) {
    try {
        sessionStorage.setItem(RELOAD_KEY, String(n))
    } catch (e) {
        /* 隐私模式等场景忽略 */
    }
}

/** 应用正常启动后调用，重置自动刷新计数 */
export function markAppHealthy() {
    try {
        sessionStorage.removeItem(RELOAD_KEY)
    } catch (e) {
        /* 忽略 */
    }
}

function isChunkLoadError(source) {
    if (!source) return false

    // 资源标签（script/link）加载失败：error 事件的 target 是具体元素
    const target = source.target
    if (
        target &&
        (target.tagName === "SCRIPT" || target.tagName === "LINK")
    ) {
        const url = target.src || target.href || ""
        if (/\/bundle\/|\.js(\?|$)|\.css(\?|$)/i.test(url)) return true
    }

    const message =
        source.message ||
        (source.reason && source.reason.message) ||
        ""
    return CHUNK_RE.test(message)
}

let overlayShown = false

function showManualOverlay() {
    if (overlayShown) return
    overlayShown = true

    const el = document.createElement("div")
    el.id = "sky-chunk-error"
    el.style.cssText = [
        "position:fixed",
        "inset:0",
        "z-index:99999",
        "display:flex",
        "align-items:center",
        "justify-content:center",
        "padding:20px",
        "background:rgba(8,12,20,.82)",
        "backdrop-filter:blur(6px)",
        "font-family:system-ui,-apple-system,'PingFang SC','Microsoft YaHei',sans-serif"
    ].join(";")

    el.innerHTML = `
        <div style="width:min(360px,86vw);padding:28px 26px;border-radius:14px;background:#121a28;border:1px solid rgba(96,165,250,.35);box-shadow:0 18px 60px rgba(0,0,0,.5);color:#e6edf7;text-align:center">
            <div style="font-size:17px;font-weight:700;margin-bottom:10px">资源加载失败</div>
            <p style="margin:0 0 20px;font-size:13px;line-height:1.7;color:#9fb0c8">游戏可能已更新，或当前网络不稳定。请重新加载页面；若仍失败，请检查网络后再试。</p>
            <button id="sky-chunk-reload-btn" type="button" style="width:100%;height:40px;border:0;border-radius:9px;background:linear-gradient(135deg,#3b82f6,#2563eb);color:#fff;font-size:14px;font-weight:600;cursor:pointer">重新加载</button>
        </div>`

    document.body.appendChild(el)
    const btn = el.querySelector("#sky-chunk-reload-btn")
    if (btn) {
        btn.addEventListener("click", () => window.location.reload())
    }
}

let lastHandledAt = 0

function handleChunkError(source) {
    if (!isChunkLoadError(source)) return

    // 同一次失败可能同时触发 error 与 unhandledrejection，短时间内去重
    const now = Date.now()
    if (now - lastHandledAt < 1500) return
    lastHandledAt = now

    const count = readCount()
    if (count < MAX_AUTO_RELOAD) {
        writeCount(count + 1)
        // 稍作延迟，确保 sessionStorage 落盘后再刷新
        setTimeout(() => window.location.reload(), 120)
    } else {
        showManualOverlay()
    }
}

export function installErrorGuard() {
    // 捕获阶段才能拿到 script/link 资源加载失败事件
    window.addEventListener("error", (e) => handleChunkError(e), true)
    window.addEventListener("unhandledrejection", (e) =>
        handleChunkError(e)
    )
}
