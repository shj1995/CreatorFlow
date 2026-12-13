# 开发文档

只想使用 CreatorFlow 的话不需要看这里，直接看 [README 的下载与安装](../README.md#下载与安装)。

- [环境要求](#环境要求)
- [快速开始](#快速开始)
- [Chrome 插件开发](#chrome-插件开发)
- [环境变量](#环境变量)
- [目录结构](#目录结构)
- [测试](#测试)
- [自动构建与发布](#自动构建与发布)

---

## 环境要求

- **Node.js** 20 及以上（CI 使用 22）
- **pnpm** 9 及以上（仓库在 `package.json` 的 `packageManager` 里固定了版本，用 `corepack enable` 会自动切换）
- **Rust** 1.90 及以上；Windows 上构建需要 1.92 及以上（Windows 专用依赖 `rfd` 的要求）。建议直接用最新 stable。
- **Tauri 的系统依赖**：Windows 需要 Microsoft C++ Build Tools 和 WebView2，macOS 需要 Xcode Command Line Tools，详见 [Tauri 官方说明](https://v2.tauri.app/start/prerequisites/)。
- **ffmpeg / ffprobe**（可选）：macOS `brew install ffmpeg`，Windows `winget install ffmpeg`，用于读取视频信息和按帧截封面。

## 快速开始

### 1. 安装依赖并构建共享包

```bash
pnpm install
pnpm build:shared
```

### 2. 运行桌面端

**方式 A：开发模式运行完整的 Tauri 桌面应用**

```bash
pnpm dev:tauri
```

**方式 B：只运行前端 + 独立的 Rust 无头服务**（不启动 Tauri 窗口，编译更快、占用更少）

```bash
# 终端 1：启动本地 API 和 HTTP MCP 服务（默认 http://127.0.0.1:28650）
cargo run --manifest-path apps/desktop/src-tauri/Cargo.toml --bin creatorflow-server

# 终端 2：启动桌面端前端，用浏览器访问 http://localhost:1420
pnpm dev:desktop
```

### 3. 打包

```bash
# 在当前系统上构建安装包（macOS 出 .app / .dmg，Windows 出 .msi / -setup.exe）
pnpm build:tauri

# 单独构建 stdio MCP 程序：apps/desktop/src-tauri/target/release/creatorflow-mcp
pnpm build:mcp

# 单独构建无头 API 服务：apps/desktop/src-tauri/target/release/creatorflow-server
pnpm build:server
```

安装包里已经包含 `creatorflow-server` 和 `creatorflow-mcp`，`build:mcp` / `build:server` 只在你想单独使用这两个程序时需要。

## Chrome 插件开发

```bash
# 监听源码变化，持续构建到 apps/extension/dist
pnpm dev:ext

# 或者只构建一次
pnpm build:ext
```

1. Chrome 打开 `chrome://extensions`，打开右上角「开发者模式」。
2. 点「加载已解压的扩展程序」，选择 `apps/extension/dist`。
3. 每次重新构建后，在扩展卡片上点刷新按钮 ↻，并刷新平台发布页。

平台适配器在 `apps/extension/src/content/adapters/`，通用的 DOM 自动化引擎在 `apps/extension/src/content/core/dom-engine.ts`。修适配器的流程见 [贡献指南](../CONTRIBUTING.md#修复平台适配器)。

## 环境变量

适用于无头服务、测试隔离和 MCP 客户端：

| 变量 | 作用 | 默认值 |
| :--- | :--- | :--- |
| `CREATORFLOW_PORT` | 本地服务监听端口；设置后会覆盖设置中心里的端口 | `28650` |
| `CREATORFLOW_HOST` | 本地服务监听地址。改成 `0.0.0.0` 会让局域网可访问，请同时设置 API Key。只能用 `localhost` 或 IP 地址访问，其他域名会被拒绝（防 DNS 重绑定） | `127.0.0.1` |
| `CREATORFLOW_DB_PATH` | SQLite 数据库路径 | macOS `~/Library/Application Support/CreatorFlow/creatorflow.db`，Windows `%APPDATA%\CreatorFlow\creatorflow.db` |
| `CREATORFLOW_MEDIA_DIR` | 托管媒体库根目录 | macOS `~/Movies/CreatorFlow`，Windows `%USERPROFILE%\Videos\CreatorFlow` |
| `CREATORFLOW_NO_SEED` | 设为 `1` 时，首次启动不写入中文演示作品 | 未设置 |
| `CREATORFLOW_API_URL` | `creatorflow-mcp` 转发请求的目标地址，主机须为 `localhost` 或 IP 地址 | `http://127.0.0.1:<端口>` |
| `CREATORFLOW_API_KEY` | 服务端启用了 API Key 时，`creatorflow-mcp` 用它鉴权 | 从本地数据库读取 |
| `CREATORFLOW_MCP_FORCE_HTTP` | 设为 `1` 时，即使指定了 `CREATORFLOW_DB_PATH`，`creatorflow-mcp` 也转发到本地 HTTP 服务，而不是直接读写该数据库 | 未设置 |
| `CREATORFLOW_EXTENSION_DIST` | 插件构建目录，账号配对页会显示这个路径，供在专属 Chrome 里加载插件 | 自动查找 `apps/extension/dist` |
| `CREATORFLOW_SKIP_BROWSER_LAUNCH` | 设为 `1` 时不真正启动 Chrome（集成测试用） | 未设置 |

`creatorflow-mcp` 默认优先转发给桌面端或 `creatorflow-server` 的 HTTP MCP 服务。直接读写 SQLite 时仍可管理作品，但无法使用 [B 站查询工具](API.md#b-站投稿话题与推荐标签)。这两个工具需要由同一个本机服务接收 MCP 请求并连接配对的 Chrome 扩展。

## 目录结构

```text
.
├── package.json                 # 根脚本与 workspace 管理
├── pnpm-workspace.yaml          # workspace 定义（packages/*、apps/*）
├── tsconfig.base.json           # 公共 TypeScript 配置
├── .github/
│   ├── workflows/build-release.yml  # 构建安装包、插件 zip，打标签时发布 Release
│   ├── release-notes.md         # Release 页面的安装说明
│   └── ISSUE_TEMPLATE/          # issue 模板
├── docs/
│   ├── API.md                   # 本地 REST、WebSocket、媒体库与 MCP 接口文档
│   ├── images/                  # README 截图（演示数据）
│   ├── user-guide.md            # 使用指南
│   └── development.md           # 本文档
├── packages/
│   └── shared/                  # @creatorflow/shared，桌面端和插件共用，无运行时依赖
│       ├── src/
│       │   ├── types.ts         # 与 Rust 后端一一对应的数据模型
│       │   ├── platform-rules.ts# 五个平台的规则：字数上限、URL 匹配、章节限制、分区表
│       │   ├── formatter.ts     # 按字素安全截断、章节时间轴解析、话题拼接
│       │   ├── validator.ts     # 五个平台的合规检查
│       │   ├── external-mapper.ts # 外部 API 字段映射（点路径）
│       │   └── api-client.ts    # REST / 媒体库 / MCP 客户端
│       └── tests/
└── apps/
    ├── desktop/                 # @creatorflow/desktop，Tauri v2 + React 18 桌面端
    │   ├── src/                 # 前端界面（作品库、发布队列、账号矩阵、模板、日志、设置）
    │   └── src-tauri/
    │       ├── src/             # Rust 后端：SQLite、Axum HTTP/WS、媒体库、MCP、发布队列调度、Chrome 启动
    │       ├── src/bin/         # creatorflow-server、creatorflow-mcp 两个独立程序
    │       └── tests/           # Rust 集成测试
    └── extension/               # @creatorflow/extension，Chrome MV3 插件
        ├── public/              # manifest.json 与图标
        ├── src/
        │   ├── background/      # Service Worker：API 代理、队列执行器、上传等待
        │   ├── sidepanel/       # 侧边栏界面
        │   ├── options/         # 设置页：数据源、选择器热修复
        │   └── content/
        │       ├── core/        # DOM 自动化引擎、诊断探针
        │       └── adapters/    # 五个平台的适配器
        └── tests/               # 适配器与引擎测试（含平台页面 DOM 样本）
```

## 测试

```bash
# 全部 JS/TS 测试（共享包 + 插件）
pnpm test

# 只跑共享包测试
pnpm test:shared

# 只跑插件测试
pnpm test:ext

# Rust 后端、媒体库、MCP、多账号队列的单元和集成测试
pnpm test:rust

# 全仓库 TypeScript 类型检查
pnpm typecheck
```

## 自动构建与发布

[`.github/workflows/build-release.yml`](../.github/workflows/build-release.yml) 会在 GitHub 上自动构建：

| 触发方式 | 结果 |
| :--- | :--- |
| 推送到 `main`，或在 Actions 页面手动运行 | 构建 Windows 安装包、macOS（Apple 芯片 / Intel）DMG 和插件 zip，在该次运行页面底部「Artifacts」下载（保留 14 天） |
| 推送 `v` 开头的标签 | 全部构建成功后自动发布到 [Releases](https://github.com/shj1995/CreatorFlow/releases)，附带所有安装包和插件 zip |

发布新版本：

1. 同步修改这些文件里的版本号：
   - `apps/desktop/src-tauri/tauri.conf.json`
   - `apps/desktop/src-tauri/Cargo.toml`（改完运行一次 `cargo check` 更新 `Cargo.lock`）
   - `apps/extension/public/manifest.json`
   - `package.json`、`apps/desktop/package.json`、`apps/extension/package.json`、`packages/shared/package.json`
2. 在 [`CHANGELOG.md`](../CHANGELOG.md) 里把「未发布」下的内容整理到新版本号下。
3. 提交并推送后打标签：
   ```bash
   git tag v0.3.0
   git push origin v0.3.0
   ```
4. 大约 15 分钟后到 Releases 页面就能看到新版本。Release 页面的安装说明来自 [`.github/release-notes.md`](../.github/release-notes.md)。
