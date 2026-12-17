/**
 * @oipage/cli 静态服务器 + API 拦截
 *
 * 用法：
 *   开发：npm run serve   （webpack dev 产物在 config/dist）
 *   生产：npm run build 后 npm start（产物在根 dist）
 *
 * 端口可用环境变量覆盖：PORT=80 npm start
 */
const fs = require("fs")
const path = require("path")
const { intercepts } = require("./server/skyApi")

const rootDist = path.join(__dirname, "dist")
const devDist = path.join(__dirname, "config", "dist")

// 生产构建（根 dist）优先；不存在时回退到开发产物 config/dist
const baseUrl = fs.existsSync(path.join(rootDist, "index.html"))
    ? "./dist"
    : "./config/dist"

module.exports = {
    name: "sky-route",
    devServer: {
        port: Number(process.env.PORT) || 8081,
        baseUrl,
        open: false,
        gzip: true,
        cache: true,
        // 关闭 oipage 自带的网站导航注入，避免污染游戏页面
        website: false,
        intercept: intercepts
    }
}
