/**
 * npm start 前确保前端产物 dist/index.html 存在。
 *
 * 两种部署习惯都兼容：
 *  1. 已上传 / 已构建 dist：直接启动，因此 `npm i --omit=dev` 也能跑；
 *  2. 只上传了源码（没有 dist）：自动执行生产构建，
 *     这要求服务器完整 `npm i`（含 webpack 等 devDependencies）。
 */
const fs = require("fs")
const path = require("path")
const { spawnSync } = require("child_process")

const root = path.join(__dirname, "..")
const indexHtml = path.join(root, "dist", "index.html")

if (fs.existsSync(indexHtml)) {
    console.log("[ensure-dist] 检测到 dist/index.html，跳过构建。")
    process.exit(0)
}

console.log("[ensure-dist] 未发现 dist/index.html，开始生产构建（npm run build）...")

const isWin = process.platform === "win32"
const npmCmd = isWin ? "npm.cmd" : "npm"
const result = spawnSync(npmCmd, ["run", "build"], {
    cwd: root,
    stdio: "inherit",
    shell: isWin
})

if (result.status !== 0) {
    console.error("")
    console.error("[ensure-dist] 自动构建失败。")
    console.error(
        "若服务器使用了 `npm i --omit=dev`（未安装 webpack 等开发依赖），" +
        "请先在本地执行 `npm run pack` 并把生成的 dist 一并上传；" +
        "或在服务器完整执行 `npm i` 后再 `npm start`。"
    )
    process.exit(result.status || 1)
}
