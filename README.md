<div align="center">

# 苍穹航线 · SKY ROUTE

**基于 VISLite 与 @vislite/renderer3d 的 Low-Poly 街机飞行游戏**

山顶机场起飞，掠过缓坡与滨海大都市，穿越摩天楼峡谷；
在无限流式地图上空战、刷榜、留言，和其他飞行员一较高下。

![version](https://img.shields.io/badge/version-0.1.0-5fb6d6)
![license](https://img.shields.io/badge/license-MIT-5fb6d6)
![node](https://img.shields.io/badge/node-18%2B-5fb6d6)
![stack](https://img.shields.io/badge/vislite-2.0-5fb6d6)

<br/>

<img src="docs/screenshots/lobby.png" width="560" alt="苍穹航线 · 自由飞行大厅：跑道、滨海城市与左侧功能导航" />

</div>

---

## ✨ 玩法亮点

- **山顶机场 → 滨海城市航线**：跑道位于海拔 14m 的山顶台地，起飞后沿缓坡下降，穿过城郊绿地进入约 108×108m 的滨海城区——159 栋建筑、窗灯、车流与中心地标。
- **无限流式大地图**：以玩家为中心按 240m 区块加载 / 卸载，视野外的区块真正移出场景；外围有蜿蜒河流、小镇、村庄、树林与雪山。
- **7 个关卡 + 自由飞行**：穿环计时、星级评价、解锁进度；自由模式无空域限制，可随意探索。
- **进入即飞的大厅**：飞机停在跑道中央，可直接推油起飞自由驾驶；任务、机库、涂装、排行、设置以右侧玻璃抽屉展开，打开时不遮挡中央飞机。
- **完整空战循环**：敌机波次、机炮连发、追踪导弹、护盾 / 弹药 / 回血补给、编队与规避机动、连击计分，支持单人、合作僚机与限时空战等模式。
- **4 架战机 + 自定义涂装**：速度 / 机动 / 火力 / 装甲各有侧重；6 套预设涂装与机身、机背、机腹、饰条、翼根、翼尖六色自定义，改色即时反映到 3D 机身。
- **蓝图拼装编辑器（Beta）**：机库内新建 / 复制 / 导入导出蓝图，支持部件层级、位置旋转缩放、整机与部件配色、显隐、撤销重做、草稿自动保存；2D 装配示意与 3D 实时预览联动，齐套后可一键进入本地自由试飞（不写入成绩与排行榜）。部分部件参数化与逐件 3D 装配仍在持续完善。
- **多视角与鼠标操控**：追尾 / 近距 / 座舱 / 远景四种视角，座舱含姿态仪、指针仪表、MFD 与雷达；支持鼠标摇杆飞行与右键拖拽环视。
- **在线排行榜与留言**：首次进入填写昵称，成绩自动上报；总榜 / 分关 / 模式筛选，全局留言板，数据由服务端 JSON 持久化。
- **零数据库部署**：`npm run pack` 生成精简发布包，服务器 `npm i && npm start` 即可运行。

## 📸 游戏截图

<table>
  <tr>
    <td align="center" width="50%">
      <img src="docs/screenshots/missions.png" width="460" alt="任务选择与作战配置" />
      <br/><sub>关卡选择、作战模式、难度与波次配置</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/screenshots/hangar.png" width="460" alt="机库与机型属性" />
      <br/><sub>4 架战机的属性条与蓝图编辑器入口</sub>
    </td>
  </tr>
  <tr>
    <td align="center">
      <img src="docs/screenshots/livery.png" width="460" alt="涂装自定义" />
      <br/><sub>预设涂装与六色实时自定义</sub>
    </td>
    <td align="center">
      <img src="docs/screenshots/editor.png" width="460" alt="蓝图拼装编辑器 3D 预览" />
      <br/><sub>蓝图部件层级、属性面板与 3D 装配预览</sub>
    </td>
  </tr>
</table>

## 🚀 快速开始

要求 Node.js 18 及以上。

```bash
npm install
npm run dev
```

打开 <http://localhost:8081/> 即可游玩。开发模式产物输出到 `config/dist`，支持热更新。

### 生产构建与启动

```bash
npm run build   # 产物输出到 dist/
npm start       # 自动检测 dist，缺失时先构建；默认 8081 端口
```

端口可用环境变量覆盖：

```bash
PORT=9000 npm start
```

### 打包发布

```bash
npm run pack
```

生成 `release/sky-route-v<版本>.tar.gz`，包内只含运行时必需文件（`dist/`、`server/`、`oipage.config.js`、`package.json`、`package-lock.json`、`DEPLOY.txt`），不含 `node_modules` 与 `server-data/`。

上传服务器后：

```bash
tar -xzf sky-route-v<版本>.tar.gz
cd sky-route-v<版本>
npm i --omit=dev
npm start
```

## 🎮 操作说明

| 按键 | 功能 |
| --- | --- |
| `W` / `S` | 俯仰（起飞时速度达到 33m/s 后按住 `W` 拉杆抬轮） |
| `A` / `D` | 横滚 / 地面方向舵 |
| `Q` / `E` | 偏航 |
| `Shift` | 加力 |
| `Space` / `J` | 机炮连发 |
| `F` | 发射追踪导弹 |
| `G` | 收放起落架 |
| `C` | 切换视角（追尾 / 近距 / 座舱 / 远景） |
| `R` | 重置 / 重新开始 |
| `M` | 开关鼠标摇杆飞行 |
| 鼠标右键拖拽 | 环视（松开回正） |

## 🔌 服务端 API

所有接口同源 `/api`，返回 JSON，允许跨域。身份使用本地随机设备 ID，昵称首次进入时引导填写。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/api/health` | 健康检查 |
| `POST` | `/api/player` | 注册 / 更新昵称（deviceId + name） |
| `GET` | `/api/leaderboard` | 排行榜，支持 `level`、`mode`、`limit` 参数 |
| `POST` | `/api/score` | 上报成绩（服务端校验、限流，返回排名与最佳纪录） |
| `GET` | `/api/messages` | 留言列表 |
| `POST` | `/api/messages` | 发送留言（长度 / 频率限制） |

数据文件为 `server-data/db.json`，首次写入时自动创建；更新版本时保留该目录即可延续线上数据。

## 📁 目录结构

```
config/                 Webpack 配置（base / dev / prod）
public/                 HTML 模板与静态资源
server/
  skyApi.js             零依赖 API（oipage intercept 挂载）
src/
  main.js               应用入口
  router.config.js      路由（/ → /game）
  pages/
    game/               游戏页面：index.html / index.scss / index.js
    welcome/            欢迎页
    App/                根布局
  game/                 游戏核心逻辑
    World.js            地形、机场、城市、航线、建筑与碰撞
    ChunkStream.js      流式区块加载 / 卸载
    OuterBiome.js       外围河流 / 聚落 / 雪山确定性规划
    FlightEngine.js     主循环、战斗、关卡、相机与结算
    FlightModel.js      飞行物理与起飞 / 着陆状态机
    CombatManager.js    敌机、武器、补给、波次
    Levels.js           关卡与航线配置
    ApiClient.js        排行榜 / 留言 / 成绩上报
    Aircraft.js / Livery.js / Settings.js / BattleConfig.js
    editor/             蓝图数据层与编辑器 UI（BlueprintStore / Types / PartLibrary / EditorOps / EditorUI 等）
scripts/
  ensure-dist.js        启动前确保 dist 存在
  pack.js               生成发布压缩包
docs/screenshots/       README 精选真机截图
server-data/            运行时数据库（不入库、不打包）
```

## 🧪 开发与测试

<details>
<summary>测试、本地存档与提交约定</summary>

- 单元测试：`npm test` 依次运行 19 个测试文件、共 381 项断言，覆盖蓝图数据 / 烘焙 / 几何一致性、编辑器逻辑与快捷键、飞行物理与方向、大厅状态门控、CPU 光照、自由飞行武器等。
- 本地存档键统一以 `sky-route-` 开头（昵称、涂装、机型、设置、关卡进度、作战配置、蓝图与草稿等），可在设置中心一键清空。
- 提交代码前请自行检查与测试；本项目不自动执行 git commit / tag / push。

</details>

## 🙏 致谢

- [VISLite](https://github.com/vislite/vislite) 与 [@vislite/renderer3d](https://github.com/vislite/renderer3d)：轻量 3D 渲染与场景能力。
- [Zipaper](https://github.com/oi-contrib/zipaper)：页面与路由框架（项目由其官方模板起步）。
- [oipage-cli](https://github.com/oi-contrib/oipage)：静态服务与接口拦截能力。
