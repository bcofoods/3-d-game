// 必须在 zipaper 渲染前安装：修复内联 SVG 被创建为 HTML 未知元素导致图标空白
import "./utils/svgNamespace.js"
import { createApp } from "zipaper"

import App from "./pages/App/index.js"
import router from "./router.config.js"
import { installErrorGuard, markAppHealthy } from "./errorGuard.js"

// M58 发版后旧 chunk 失效时自动恢复，避免白屏
installErrorGuard()

let app = createApp(App)
    .use(router) // 路由
    .mount(document.getElementById("root")) // 挂载到页面

// 路由分包异步加载，延迟确认首屏稳定后再重置刷新计数
setTimeout(markAppHealthy, 3000)

console.log(app)