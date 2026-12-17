/**
 * 生成可直接部署的精简发布包：
 *
 *   release/sky-route-v<version>.tar.gz
 *
 * 包内只保留运行时必需文件：
 *   dist/                 前端构建产物（npm run build 生成）
 *   server/               排行榜 / 留言 / 成绩 API（仅用 Node 内置模块）
 *   scripts/ensure-dist.js npm start 的 prestart 预检（dist 已存在时立即退出）
 *   oipage.config.js      静态服务 + API 拦截配置
 *   package.json
 *   package-lock.json
 *   DEPLOY.txt            服务器部署速查
 *
 * 服务器解压后：
 *   tar -xzf sky-route-v<version>.tar.gz
 *   cd sky-route-v<version>
 *   npm i --omit=dev      # 或直接 npm i
 *   npm start             # 默认 8081，可用 PORT=80 npm start
 */
const fs = require("fs")
const path = require("path")
const { execFileSync } = require("child_process")

const root = path.join(__dirname, "..")
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"))
const version = pkg.version || "0.0.0"

const releaseDir = path.join(root, "release")
const stageName = `sky-route-v${version}`
const stageDir = path.join(releaseDir, stageName)

// 运行时需要的文件 / 目录（相对项目根）
const INCLUDE = [
    "dist",
    "server",
    // npm start 的 prestart 会执行该脚本；dist 已内置，脚本检测到后立即退出。
    // 只打包这一个预检文件，避免把 pack.js 等构建脚本带入生产包。
    "scripts/ensure-dist.js",
    "oipage.config.js",
    "package.json",
    "package-lock.json"
]

function rmrf(target) {
    if (fs.existsSync(target)) {
        fs.rmSync(target, { recursive: true, force: true })
    }
}

function copy(src, dest) {
    const stat = fs.statSync(src)
    if (stat.isDirectory()) {
        fs.mkdirSync(dest, { recursive: true })
        for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
            copy(path.join(src, entry.name), path.join(dest, entry.name))
        }
    } else {
        fs.mkdirSync(path.dirname(dest), { recursive: true })
        fs.copyFileSync(src, dest)
    }
}

if (!fs.existsSync(path.join(root, "dist", "index.html"))) {
    console.error("[pack] 缺少 dist/index.html，请先执行 npm run build（npm run pack 会自动构建）。")
    process.exit(1)
}

// 1. 清理暂存目录并复制运行时文件
rmrf(stageDir)
fs.mkdirSync(stageDir, { recursive: true })

for (const item of INCLUDE) {
    const src = path.join(root, item)
    if (!fs.existsSync(src)) {
        console.warn(`[pack] 跳过不存在的项：${item}`)
        continue
    }
    copy(src, path.join(stageDir, item))
    console.log(`[pack] + ${item}`)
}

// 2. 写入随包部署说明
const deployTxt = `苍穹航线 ${version} · 服务器部署速查
====================================

环境要求：Node.js 18 或以上（自带 npm）。

1. 解压：
   tar -xzf ${stageName}.tar.gz
   cd ${stageName}

2. 安装生产依赖（API 仅用 Node 内置模块，依赖很少）：
   npm i --omit=dev
   （若服务器需要在启动时自动构建前端，则改用完整 npm i）

3. 启动：
   npm start
   默认监听 8081；自定义端口：PORT=80 npm start

4. 验证启动：
   curl http://127.0.0.1:8081/api/health
   返回 {"ok":true,...} 即服务正常；浏览器访问 http://服务器IP:8081/。

5. 数据与版本更新：
   成绩 / 排行榜 / 留言保存在 server-data/db.json，首次写入时自动创建。
   - 更新版本时保留 server-data/ 目录，不要用新包覆盖它。
   - 替换 server/ 或 dist/ 后必须重启 Node 进程才生效：
       pm2 restart sky-route
     （未用 pm2 时，结束旧进程后重新 npm start）。
   - 浏览器若仍是旧界面，强制刷新（Ctrl/Cmd+Shift+R）。
   - 备份：cp server-data/db.json server-data/db.$(date +%Y%m%d-%H%M%S).json

6. 后台常驻（可选）：
   pm2 start npm --name sky-route -- start
   pm2 save && pm2 startup

7. Nginx 反向代理（可选，把 80 端口转到 8081）：
   location / { proxy_pass http://127.0.0.1:8081; proxy_set_header Host $host; proxy_set_header X-Real-IP $remote_addr; }
`
fs.writeFileSync(path.join(stageDir, "DEPLOY.txt"), deployTxt, "utf8")

// 3. 打包 tar.gz（macOS / Linux 自带 tar）
fs.mkdirSync(releaseDir, { recursive: true })
const tarName = `${stageName}.tar.gz`
const tarPath = path.join(releaseDir, tarName)
rmrf(tarPath)

try {
    execFileSync("tar", ["-czf", tarPath, "-C", releaseDir, stageName], {
        stdio: "inherit"
    })
} catch (e) {
    console.error("[pack] 调用 tar 失败，请确认系统已安装 tar（macOS/Linux 默认自带）。")
    process.exit(1)
}

// 打包成功后清理暂存目录，release/ 下只保留 tar.gz
rmrf(stageDir)

const sizeMB = (fs.statSync(tarPath).size / 1024 / 1024).toFixed(2)
console.log("")
console.log(`[pack] 完成：release/${tarName}（${sizeMB} MB）`)
console.log("上传服务器后按包内 DEPLOY.txt 操作即可。")
