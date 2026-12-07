# CreatorFlow (创流)

**CreatorFlow (创流)** 是一款面向中国视频创作者的**低内存、本地优先、生产级**多平台作品管理与智能发布工作台，由 **Tauri v2 + Rust (Axum / SQLite / MCP) 桌面端** 与 **Chrome Manifest V3 侧边栏扩展** 组成。

一次整理作品元数据（标题、短标题、简介、标签、横/竖双封面、章节进度、平台专属配置与定时发布），即可在 5 大主流视频平台创作中心**一键智能填充**，同时坚持 **Human-in-the-Loop（人工最终确认发布）** 原则——绝不自动点击平台最终的「发布 / 立即投稿」按钮。

---

## 下载与安装

CreatorFlow 由两部分组成，**两个都要装**：

1. **桌面端**（Windows / macOS）：管理作品、视频和封面，并在本机 `http://127.0.0.1:28650` 提供数据给插件。
2. **Chrome 浏览器插件**：在各平台的发布页里读取桌面端的作品，一键填表。

### 第 1 步：下载

打开 **[Releases 最新版本](https://github.com/shj1995/CreatorFlow/releases/latest)**，在页面底部「Assets」里按电脑选择：

| 你的电脑 | 下载这个文件 |
| :--- | :--- |
| Windows 10 / 11（64 位） | `CreatorFlow_<版本>_x64-setup.exe`（推荐）或 `CreatorFlow_<版本>_x64_en-US.msi` |
| Mac（M1 / M2 / M3 / M4 等 Apple 芯片） | `CreatorFlow_<版本>_aarch64.dmg` |
| Mac（Intel 芯片） | `CreatorFlow_<版本>_x64.dmg` |
| Chrome 浏览器插件（所有系统都需要） | `CreatorFlow-extension-v<版本>.zip` |

> 不确定 Mac 是哪种芯片：点屏幕左上角的苹果图标 →「关于本机」，「芯片」写着 Apple M… 就是 Apple 芯片，写「处理器 Intel」就是 Intel。

### 第 2 步：安装桌面端

**Windows**
1. 双击 `…-setup.exe`，按提示安装。
2. 安装包没有做代码签名，如果弹出「Windows 已保护你的电脑」，点 **「更多信息」→「仍要运行」**。
3. 系统需要 WebView2 运行库（Windows 10/11 一般自带；没有的话安装程序会自动下载）。

**macOS**
1. 双击 `.dmg`，把 **CreatorFlow** 拖进「应用程序」文件夹。
2. 应用没有经过 Apple 公证，首次打开请在「应用程序」里 **右键 CreatorFlow →「打开」→「打开」**；或者打开一次后到「系统设置 → 隐私与安全性」底部点 **「仍要打开」**。
3. 如果提示「已损坏，无法打开」，打开「终端」运行下面这行后再打开：
   ```bash
   xattr -cr /Applications/CreatorFlow.app
   ```

**可选：安装 ffmpeg**（用于读取视频时长/分辨率、从视频里截取封面；不装也能用其他功能）
- Windows：在 PowerShell 运行 `winget install ffmpeg`
- macOS：运行 `brew install ffmpeg`
- 装好后重启 CreatorFlow，在「设置 → 关于与诊断」里能看到 ffmpeg / ffprobe 已检测到。

### 第 3 步：安装 Chrome 浏览器插件

1. 把 `CreatorFlow-extension-v<版本>.zip` **解压**到一个固定的文件夹（之后不要删除或移动它，Chrome 每次启动都从这里加载）。
2. Chrome 地址栏打开 `chrome://extensions`。
3. 打开右上角 **「开发者模式」**。
4. 点 **「加载已解压的扩展程序」**，选择刚才解压出来的文件夹（里面直接能看到 `manifest.json` 的那一层）。
5. 点工具栏的拼图图标，把 **CreatorFlow** 固定到工具栏。

> 升级插件：下载新版 zip，解压**覆盖**原来的文件夹，然后在 `chrome://extensions` 里点 CreatorFlow 卡片上的刷新按钮 ↻。

### 第 4 步：开始使用

1. 打开 CreatorFlow 桌面端，在「作品库」里新建作品：填标题、简介、标签，导入视频和封面（16:9、4:3、3:4）。
2. 在 Chrome 里登录各平台创作中心，打开发布页（B站投稿、抖音创作者中心、小红书创作服务平台、视频号助手、快手创作者服务平台）。
3. 点工具栏的 CreatorFlow 图标打开侧边栏，选中作品，点 **「一键上传并智能填充」**：页面还没有视频时会先上传视频并等待传完，然后自动填好标题、简介、话题、封面、章节、合集、原创声明等。视频已经手动传好的话，它会直接填资料。
4. **检查无误后由你自己点平台的「发布」按钮**——CreatorFlow 永远不会替你点发布。

插件默认连接本机 `http://127.0.0.1:28650`，桌面端开着就能直接用，不需要额外配置。如果你在桌面端「设置 → 本地 API 与外部源」里设置了 API Key，需要在插件的「设置」页填同一个 Key。

**数据存放位置**

| | Windows | macOS |
| :--- | :--- | :--- |
| 数据库 | `%APPDATA%\CreatorFlow\` | `~/Library/Application Support/CreatorFlow/` |
| 默认媒体库 | `我的视频\CreatorFlow`（`%USERPROFILE%\Videos\CreatorFlow`） | `~/Movies/CreatorFlow` |

媒体库目录可以在「设置 → 媒体库与存储」里更换。

---

## 核心特性

- **极致低内存架构**：桌面端基于 Tauri v2 + Rust 原生后端（无 Electron 臃肿运行时），支持 `creatorflow-server` 独立无头模式（常驻内存极低）；Chrome 扩展基于 MV3 事件驱动 Service Worker，空闲内存接近 0。
- **五大平台深度特化支持**：
  | 平台 | 标识 (`PlatformId`) | 推荐封面 | 标题 / 短标题规则 | 专属特性支持 |
  | :--- | :--- | :--- | :--- | :--- |
  | **哔哩哔哩 (B站)** | `bilibili` | 16:9 横版 | 标题 ≤ 80 字 | 自制/转载与来源、一/二级分区级联、独立标签芯片(≤10)、分段看点章节(≤50)、粉丝动态、合集、去水印/禁止转载、定时发布 |
  | **抖音创作者平台** | `douyin` | 3:4 竖版 / 16:9 | 标题 ≤ 30 字 | 正文+末尾`#话题`(≤5)、原创声明、章节看点(≤30)、合集、POI 地点、可见范围、允许下载、定时发布 |
  | **小红书创作平台** | `xiaohongshu` | 3:4 竖版 | 短标题严格 ≤ 20 字 | 正文+末尾`#话题`(≤10)、**视频章节(≤30)**、原创声明（含「去声明」弹窗协议勾选确认）、合集、地点、公开/私密可见性、定时发布 |
  | **微信视频号助手** | `channels` | 3:4 竖版 + 16:9 横版双封面 | 短标题 6–16 字 | 双封面上传、声明原创弹窗自动勾选与原创分类选择、正文+末尾`#话题`(≤10)、合集、位置、公众号扩展链接、定时发布 |
  | **快手创作者平台** | `kuaishou` | 3:4 竖版 | 无独立标题（描述 ≤ 500 字） | 正文+末尾`#话题`(≤4)、领域分类、原创保护、合集、位置、可见权限、允许下载/合拍、定时发布 |
- **托管媒体库 (Managed Media Library)**：
  - 默认归档目录：`~/Movies/CreatorFlow`（可在设置中心自由更换，支持 macOS 原生目录选择器与 Finder 快捷打开）。
  - 三种入库策略：
    - **`copy`（复制到媒体库，默认推荐）**：macOS APFS 同卷优先调用 `cp -c` Copy-on-Write 毫秒级零额外空间克隆，原件安全保留；跨卷自动回退标准拷贝。
    - **`move`（移动到媒体库）**：导入后统一移入媒体库归档，不留重复原件。
    - **`reference`（仅引用原路径）**：不复制不移动，适合 NAS / 外接硬盘超大素材。
  - 三种目录归档结构：`by_month_work`（默认 `works/YYYY-MM/<id>_<标题>/`）、`by_work`（`works/<id>_<标题>/`）、`flat`（`files/`），支持自动写入 `work.meta.json` 伴生元数据备份、导入视频自动 `ffprobe` 解析、安全删除保护（仅清理托管根目录内文件）、一键整理迁移与全量 JSON 备份/导入。
  - 支持 HTTP `Range` (`206 Partial Content`) 零拷贝流式读取本地大视频，内置 `ffmpeg` 按时间点自动截取 16:9 / 3:4 封面及一键「在 Finder 中定位视频」。
- **内置完整 AI / MCP Server（双传输协议）**：
  - **Streamable HTTP (`POST /mcp`)**：内嵌在桌面端 / `creatorflow-server` 中，AI Agent 修改作品后桌面 UI 通过 WebSocket 实时同步刷新。
  - **原生 Stdio 二进制 (`creatorflow-mcp`)**：零 stdout 污染的纯净 JSON-RPC 2.0 进程，**在线时优先转发本地 HTTP 服务（实时同步 UI），桌面端未打开时自动回退直连本地 SQLite 离线操作**。
  - 提供 20+ 完整 MCP 工具（作品 CRUD、视频/封面入库、ffprobe 探测、ffmpeg 截封面、5 平台合规校验、发布状态更新、模板管理、填充日志、设置读写、外部同步）以及 MCP Resources & Prompt。
- **全新 7 大模块设置中心 (`设置`, `Cmd+,`)**：
  - `常规设置`（主题外观、托盘常驻、快捷键速览）
  - `媒体库与存储`（默认目录、入库策略、目录结构预览、存储统计、一键归档迁移、JSON 备份/恢复）
  - `发布与平台默认`（话题标签末尾追加方式 `append_newline` / `append_inline`、默认原创开关、5 平台能力总览）
  - `AI / MCP 集成`（HTTP 端点开关、Stdio 路径、Antigravity/Cursor/Claude 配置一键复制、在线测试 MCP 与工具列表）
  - `本地 API 与外部源`（端口、Bearer API Key、外部作品 API 同步与字段映射、交互式 OpenAPI 3.0 文档）
  - `选择器热修复`（5 平台 × 17 标准字段可视化 CSS 选择器覆盖）
  - `关于与诊断`（版本、服务与扩展在线状态、`ffmpeg`/`ffprobe` 检测、数据库信息）
- **抗改版 DOM 自动化引擎**：支持 Shadow DOM / 同源 iframe 穿透、ProseMirror/TipTap/Draft.js/Quill 富文本光标精准定位（确保 `#话题` **永远追加在正文最末尾**）、真实校验的原创声明控制（兼容隐藏原生 checkbox 与「去声明」确认弹窗）、小红书视频章节自动填充、内置 **DOM 诊断探针** 与 **17 字段选择器热修复**。

---

## Monorepo 目录结构

```text
.
├── package.json                 # Monorepo 根脚本与 workspace 管理
├── pnpm-workspace.yaml          # pnpm workspace 定义 (packages/*, apps/*)
├── tsconfig.base.json           # 公共严格 TypeScript 配置
├── docs/
│   └── API.md                   # Local REST API、WebSocket、托管媒体库与 MCP 完整文档
├── packages/
│   └── shared/                  # @creatorflow/shared 共享核心层（零运行时依赖）
│       └── src/
│           ├── types.ts         # 1:1 匹配 Rust 后端的 camelCase 数据模型 & 设置/MCP/媒体库类型
│           ├── platform-rules.ts# 5 平台规则、字数上限、URL 匹配、章节限制、B站/快手分区表
│           ├── formatter.ts     # 安全字素截断、章节时间轴解析、末尾标签拼接与载荷合并
│           ├── validator.ts     # 5 平台实时合规体检引擎（含小红书章节校验）
│           ├── external-mapper.ts # 外部 Web API 点路径 / JSONPath-lite 映射器
│           └── api-client.ts    # 零依赖 REST + Media Library + MCP 测试客户端
└── apps/
    ├── desktop/                 # @creatorflow/desktop — Tauri v2 + React 18 桌面工作台
    │   ├── src/                 # React + Tailwind 桌面端 UI（作品库/工作室/模板/日志/设置中心）
    │   └── src-tauri/           # Rust 后端（SQLite WAL + Axum HTTP/WS + MediaLibrary + MCP + Tauri）
    └── extension/               # @creatorflow/extension — Chrome MV3 侧边栏与自动填充扩展
        ├── public/              # manifest.json 与扩展图标
        └── src/
            ├── background/      # MV3 Service Worker（CORS-free API 与二进制封面代理）
            ├── sidepanel/       # 侧边栏工作台 UI
            ├── options/         # 数据源配置与自定义 CSS 选择器热修页
            └── content/
                ├── core/        # dom-engine.ts 通用 DOM 自动化引擎（末尾光标定位 & 原创校验）
                └── adapters/    # bilibili / douyin / xiaohongshu / channels / kuaishou 5 平台适配器
```

---

## 环境要求（从源码开发 / 自行构建）

> 只想使用的话不需要这些，直接看上面的「下载与安装」。

- **Node.js** >= 20（推荐 v22+）
- **pnpm** >= 9（推荐 10.x）
- **Rust** >= 1.80（构建桌面端、无头 API 服务与 `creatorflow-mcp` 二进制）
- **ffmpeg / ffprobe**（可选，macOS `brew install ffmpeg`，Windows `winget install ffmpeg`，用于视频信息读取与按帧截封面）

---

## 快速开始

### 1. 安装依赖并构建共享核心

```bash
pnpm install
pnpm build:shared
```

### 2. 启动本地桌面端、无头服务或构建 MCP 二进制

#### 方式 A：开发模式运行完整 Tauri v2 桌面应用
```bash
pnpm dev:tauri
```

#### 方式 B：打包生产版桌面应用 & MCP 二进制
```bash
# 在当前系统上构建安装包（macOS 出 .app/.dmg，Windows 出 .msi/-setup.exe）
pnpm build:tauri

# 构建独立原生 Stdio MCP 二进制 (apps/desktop/src-tauri/target/release/creatorflow-mcp)
pnpm build:mcp

# 构建独立无头 API 服务 (apps/desktop/src-tauri/target/release/creatorflow-server)
pnpm build:server
```

#### 方式 C：仅运行前端开发服务器 + 独立无头 Rust API 服务（超低内存模式）
```bash
# 终端 1：启动 Rust 本地 API & Streamable HTTP MCP 服务（默认 http://127.0.0.1:28650）
cargo run --manifest-path apps/desktop/src-tauri/Cargo.toml --bin creatorflow-server

# 终端 2：启动桌面前端 UI（浏览器访问 http://localhost:1420）
pnpm dev:desktop
```

环境变量覆盖（适用于无头服务、测试隔离与 MCP 客户端）：
- `CREATORFLOW_PORT`：自定义监听端口（默认 `28650`）
- `CREATORFLOW_DB_PATH`：自定义 SQLite 数据库路径（默认 macOS `~/Library/Application Support/CreatorFlow/creatorflow.db`，Windows `%APPDATA%\CreatorFlow\creatorflow.db`）
- `CREATORFLOW_MEDIA_DIR`：自定义托管媒体库根目录（默认 macOS `~/Movies/CreatorFlow`，Windows `%USERPROFILE%\Videos\CreatorFlow`）
- `CREATORFLOW_NO_SEED=1`：禁用首次启动内置中文演示作品初始化
- `CREATORFLOW_API_URL`：`creatorflow-mcp` Stdio 转发目标地址（默认 `http://127.0.0.1:28650`）
- `CREATORFLOW_API_KEY`：当服务端启用了 Bearer API Key 时供 `creatorflow-mcp` 携带鉴权

### 3. 构建并加载 Chrome 扩展 (Manifest V3)

1. 构建自包含的扩展产物目录 `apps/extension/dist`：
   ```bash
   pnpm build:ext
   ```
2. 打开 Chrome 浏览器，访问 `chrome://extensions/`。
3. 打开右上角 **「开发者模式 (Developer mode)」**。
4. 点击 **「加载已解压的扩展程序 (Load unpacked)」**，选择本项目下的 `apps/extension/dist`。
5. 固定 CreatorFlow 扩展图标到工具栏。打开任意支持的创作平台发布页（如 B站、抖音、小红书、视频号、快手），点击扩展图标唤起**侧边栏**，选择作品并点击 **「一键智能填充」** 即可。

---

## AI / MCP 客户端接入指南

CreatorFlow 原生支持 **Model Context Protocol (MCP)**，让 AI Agent（Antigravity、Claude Desktop、Cursor、Claude Code 等）直接创建/编辑多平台作品、导入本地视频与封面、截取封面帧、执行 5 平台合规校验与更新发布状态。

### 方式 1：Streamable HTTP（推荐，适用于 Antigravity / Cursor / 支持远程 HTTP MCP 的客户端）

确保 CreatorFlow 桌面端或 `creatorflow-server` 正在运行，且设置中心 -> `AI / MCP 集成` 已开启「启用 Streamable HTTP MCP」：

```json
{
  "mcpServers": {
    "creatorflow": {
      "url": "http://127.0.0.1:28650/mcp"
    }
  }
}
```

> 若配置了 `apiKey`，请在客户端配置中附加请求头 `Authorization: Bearer <your-api-key>`。

### 方式 2：原生 Stdio 二进制（适用于 Claude Desktop / Antigravity / Cursor / 支持离线操作）

先运行 `pnpm build:mcp` 编译出 `creatorflow-mcp` 二进制（位于 `apps/desktop/src-tauri/target/release/creatorflow-mcp`），然后配置：

```json
{
  "mcpServers": {
    "creatorflow": {
      "command": "/绝对路径/apps/desktop/src-tauri/target/release/creatorflow-mcp",
      "env": {
        "CREATORFLOW_API_URL": "http://127.0.0.1:28650"
      }
    }
  }
}
```

### 方式 3：Claude Code CLI 一键添加

```bash
# Streamable HTTP
claude mcp add --transport http creatorflow http://127.0.0.1:28650/mcp

# 或 Stdio（支持离线直连 SQLite）
claude mcp add creatorflow -- /绝对路径/apps/desktop/src-tauri/target/release/creatorflow-mcp
```

完整 MCP 工具清单、Resources、Prompts 与 JSON-RPC 调用示例请参阅 [docs/API.md](./docs/API.md)。

---

## 接入自定义外部作品 API

如果你已有自己的作品管理系统（飞书多维表格、Notion、自建 CMS 等），无需改造后端即可接入 CreatorFlow：

1. **在桌面端同步**：进入桌面端 **「设置 (`Cmd+,`) -> 本地 API 与外部源」** -> 启用「外部作品 API 集成」-> 填写外部服务 Base URL、Endpoint、鉴权 Header 与点路径字段映射（如 `data.items`、`meta.title`、`files.cover16x9`）-> 点击 **「立即同步」**，系统会通过 `externalId` 幂等同步到本地 SQLite。
2. **在 Chrome 扩展直连**：点击扩展右上角设置图标进入 **Options** 页面 -> 将数据源切换为 **「自定义外部 Web API」** -> 填写相同配置并测试连接，即可绕过桌面端直接拉取外部待发作品。

---

## 平台页面改版应急热修（无需重新编译）

如果某视频平台更新了前端页面结构导致某个字段填充告警：
1. 在 Chrome 扩展侧边栏展开底部的 **「DOM 诊断探针」**，一键扫描当前页面的输入框、富文本区与文件控件属性。
2. 打开桌面端 **「设置 (`Cmd+,`) -> 选择器热修复」** 或扩展 **选项页 (Options)**，为对应平台和字段键（`title`、`description`、`tags`、`original`、`chapters`、`coverInput` 等 17 个标准键）填入新的 CSS 选择器并保存，下次填充立即生效。

---

## 自动构建与发布（GitHub Actions）

`.github/workflows/build-release.yml` 会在 GitHub 上自动构建：

| 触发方式 | 结果 |
| :--- | :--- |
| 推送到 `main` 或在 Actions 页面手动运行 | 构建 Windows 安装包、macOS（Apple 芯片 / Intel）DMG 和 Chrome 插件 zip，在该次运行页面底部「Artifacts」下载（保留 14 天） |
| 推送 `v` 开头的标签 | 全部构建成功后自动发布到 [Releases](https://github.com/shj1995/CreatorFlow/releases)，附带所有安装包和插件 zip |

发布新版本：
1. 同步修改版本号：`apps/desktop/src-tauri/tauri.conf.json`、`apps/desktop/src-tauri/Cargo.toml`、`apps/extension/public/manifest.json`。
2. 提交并推送后打标签：
   ```bash
   git tag v0.3.0
   git push origin v0.3.0
   ```
3. 大约 15 分钟后到 Releases 页面就能看到新版本。发布说明来自 `.github/release-notes.md`。

---

## 运行全部测试

```bash
# 运行全部 JS/TS 测试（@creatorflow/shared + Chrome 扩展 5 平台适配器与 DOM 引擎测试）
pnpm test

# 单独运行共享核心测试
pnpm test:shared

# 单独运行 Chrome 扩展适配器测试
pnpm test:ext

# 运行 Rust 后端、托管媒体库与 MCP 单元/集成测试
pnpm test:rust

# 全仓库 TypeScript 类型检查
pnpm typecheck
```
