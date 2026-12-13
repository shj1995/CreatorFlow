# CreatorFlow (创流) Local REST、WebSocket、托管媒体库与 MCP API 参考文档

CreatorFlow 桌面端内置了一个轻量级、低内存的 Rust Axum + SQLite 本地服务（默认监听 `http://127.0.0.1:28650`，也可通过 `creatorflow-server` 无头模式独立运行），并原生提供 **Streamable HTTP (`POST /mcp`)** 与 **Stdio (`creatorflow-mcp`)** 双传输 MCP Server。

- **Base URL**: `http://127.0.0.1:28650`（可通过设置 `apiPort` 或环境变量 `CREATORFLOW_PORT` 修改）
- **OpenAPI 3.0 实时文档**: `GET /api/v1/docs`
- **WebSocket 实时推送**: `ws://127.0.0.1:28650/ws`
- **MCP Streamable HTTP 端点**: `POST /mcp`
- **字段命名规范**: 全量接口统一采用 **camelCase**，与 `@creatorflow/shared` 中的 TypeScript 类型及 Rust `#[serde(rename_all = "camelCase")]` 结构体 1:1 严格对齐。

---

## 1. 认证与安全 (Authentication & CORS)

- 当 `settings.apiKey` 为空时，本地接口默认免鉴权（仅绑定 `127.0.0.1`，不对外网暴露）。
- 当 `settings.apiKey` 配置为非空密钥时，除 `GET /api/v1/health` 和 `GET /api/v1/docs` 外，所有 REST 与 `POST /mcp` 请求均需携带：
  ```http
  Authorization: Bearer <your-api-key>
  ```
  WebSocket 连接可通过查询参数传递：`ws://127.0.0.1:28650/ws?token=<your-api-key>`。
- CORS 默认放行：`chrome-extension://*`、`http://localhost:*`、`http://127.0.0.1:*`、`tauri://localhost`、`http://tauri.localhost`、`https://tauri.localhost`。
- 带 `Origin` 请求头且来源不在上述列表中的请求（包括 `Origin: null`）一律返回 `403 Forbidden`，在鉴权和业务处理之前拒绝，`/ws` 握手同样适用。不带 `Origin` 的命令行、脚本和 MCP 客户端不受影响。
- 请求必须以 `localhost` 或 IP 地址访问本机服务：`Host` 请求头（以及绝对形式的请求目标）只能是 `localhost`、`127.0.0.1`、`[::1]` 或其他 IP 地址（如监听 `0.0.0.0` 时的局域网地址），端口不限，否则一律返回 `403 Forbidden`，用于防御 DNS 重绑定。不带 `Host` 的请求（HTTP/1.0）放行。通过其他域名（如 `host.docker.internal`、`mymac.local`）访问会被拒绝，请改用 IP 地址。
- `POST /mcp` 必须携带 `Content-Type: application/json`（可带 `charset` 等参数），否则返回 `415 Unsupported Media Type`。

---

## 2. 核心数据模型 (Canonical Schema)

### PlatformId
```ts
type PlatformId = "bilibili" | "douyin" | "xiaohongshu" | "channels" | "kuaishou";
```

### Work
```json
{
  "id": "uuid-v4",
  "externalId": null,
  "status": "draft | ready | partial | published",
  "common": {
    "title": "2026年独立开发者如何用Rust打造低内存多平台发布工具",
    "shortTitle": "Rust多平台发布神器",
    "description": "视频完整简介内容...",
    "tags": ["Rust", "效率工具", "自媒体"],
    "isOriginal": true,
    "video": {
      "localPath": "/Users/creator/Movies/CreatorFlow/works/2026-11/a1b2c3d4_Rust多平台发布/video.mp4",
      "fileName": "ep01.mp4",
      "durationSecs": 620,
      "width": 1920,
      "height": 1080,
      "fps": 60,
      "sizeBytes": 104857600,
      "codec": "h264",
      "aspectRatio": "16:9"
    },
    "covers": {
      "landscapePath": "/Users/creator/Movies/CreatorFlow/works/2026-11/a1b2c3d4_Rust多平台发布/cover_landscape.jpg",
      "portraitPath": "/Users/creator/Movies/CreatorFlow/works/2026-11/a1b2c3d4_Rust多平台发布/cover_portrait.jpg",
      "landscapeUrl": "",
      "portraitUrl": ""
    },
    "chapters": [
      { "time": "00:00", "title": "开场与痛点分析" },
      { "time": "02:30", "title": "架构设计" }
    ],
    "scheduledAt": "2026-12-01T10:00:00.000Z",
    "location": "上海"
  },
  "platforms": {
    "bilibili": {
      "titleOverride": "",
      "descriptionOverride": "",
      "tagsOverride": [],
      "copyright": "original",
      "creationStatement": null,
      "reprintSource": "",
      "category": ["科技", "软件应用"],
      "dynamicText": "新视频上线啦，欢迎三连！",
      "collection": "效率工具合集",
      "allowReprint": false,
      "allowRemix": false,
      "noWatermark": true,
      "openSubtitle": false,
      "enableChapters": true,
      "activityTag": "",
      "scheduledAt": null
    },
    "douyin": {
      "titleOverride": "",
      "descriptionOverride": "",
      "tagsOverride": [],
      "isOriginal": true,
      "collection": "",
      "location": "",
      "allowDownload": true,
      "visibility": "public",
      "enableChapters": true,
      "scheduledAt": null
    },
    "xiaohongshu": {
      "titleOverride": "Rust多平台发布神器太省内存了",
      "descriptionOverride": "",
      "tagsOverride": [],
      "isOriginal": true,
      "collection": "",
      "location": "",
      "visibility": "public",
      "enableChapters": true,
      "scheduledAt": null
    },
    "channels": {
      "shortTitleOverride": "Rust多平台发布神器",
      "descriptionOverride": "",
      "tagsOverride": [],
      "isOriginal": true,
      "originalCategory": "科技数码",
      "collection": "",
      "location": "",
      "extLink": "",
      "scheduledAt": null
    },
    "kuaishou": {
      "descriptionOverride": "",
      "tagsOverride": [],
      "isOriginal": true,
      "category": ["科技数码", "软件教程"],
      "collection": "",
      "location": "",
      "visibility": "public",
      "allowDownload": true,
      "allowDuet": true,
      "scheduledAt": null
    }
  },
  "publishStates": {
    "bilibili": { "status": "pending", "publishedUrl": null, "publishedAt": null, "lastFilledAt": null, "lastError": null },
    "douyin": { "status": "pending" },
    "xiaohongshu": { "status": "pending" },
    "channels": { "status": "pending" },
    "kuaishou": { "status": "pending" }
  },
  "notes": "内部备忘",
  "createdAt": "2026-11-28T01:00:00.000Z",
  "updatedAt": "2026-11-28T01:00:00.000Z"
}
```

### AppSettings (V2 设置中心完整结构)
```json
{
  "apiPort": 28650,
  "apiKey": "",
  "mediaDir": "/Users/creator/Movies/CreatorFlow",
  "autoOpenTray": true,
  "theme": "system",
  "minimizeToTrayOnClose": true,
  "mediaLibrary": {
    "rootDir": "/Users/creator/Movies/CreatorFlow",
    "storageMode": "copy",
    "folderStructure": "by_month_work",
    "cleanupOnDelete": false,
    "autoProbeVideo": true,
    "saveMetadataSidecar": true
  },
  "publishingDefaults": {
    "tagPlacement": "append_newline",
    "defaultIsOriginal": true,
    "autoOpenPendingInBackground": false
  },
  "mcp": {
    "httpEnabled": true
  },
  "externalApi": { "...": "..." },
  "customSelectors": {}
}
```

关键枚举值：
- `theme`: `"system" | "light" | "dark"`
- `mediaLibrary.storageMode`: `"copy"`（APFS CoW 克隆/复制，默认） | `"move"`（移动入库） | `"reference"`（仅引用原路径）
- `mediaLibrary.folderStructure`: `"by_month_work"`（默认 `works/YYYY-MM/<id>_<标题>/`） | `"by_work"`（`works/<id>_<标题>/`） | `"flat"`（`files/`）
- `publishingDefaults.tagPlacement`: `"append_newline"`（正文末尾另起一行追加，默认） | `"append_inline"`（正文末尾空格紧跟追加）。所有行内话题平台（抖音、小红书、视频号、快手）均保证 `#话题` 严格追加在正文末尾，永不前置。

---

## 3. REST API 端点一览

### 3.1 健康检查与 OpenAPI 文档

| Method | Path | 说明 |
| :--- | :--- | :--- |
| `GET` | `/api/v1/health` | 返回服务状态、版本、运行秒数、`ffmpegAvailable`、`ffprobeAvailable`、`worksCount`、`wsClients` |
| `GET` | `/api/v1/docs` | 返回完整 OpenAPI 3.0 JSON 描述 |

### 3.2 作品管理 (`/api/v1/works`)

| Method | Path | 说明 |
| :--- | :--- | :--- |
| `GET` | `/api/v1/works` | 列表查询。支持 Query：`q`（关键词）、`status`（`draft`/`ready`/`partial`/`published`）、`platform`、`limit`、`offset`。返回 `{ items: Work[], total: number }` |
| `POST` | `/api/v1/works` | 创建新作品，返回 `201 Created` 与完整 `Work`。若 `storageMode != "reference"` 且传入的本地视频/封面文件在磁盘存在且位于媒体库之外，将自动按托管策略入库并写入 `work.meta.json` |
| `GET` | `/api/v1/works/:id` | 获取单个作品详情 |
| `PATCH` | `/api/v1/works/:id` | 增量更新作品字段（同样支持托管媒体自动入库、重算顶层 `status` 并广播 `work.updated` WS 事件） |
| `DELETE` | `/api/v1/works/:id` | 删除作品，返回 `{ deleted: true, id }`。支持可选 Query `?cleanupMedia=true\|false`（默认取 `settings.mediaLibrary.cleanupOnDelete`）；启用清理时仅安全删除位于 `mediaLibrary.rootDir` 内的作品专属目录 |
| `POST` | `/api/v1/works/:id/duplicate` | 复制作品（重置 5 平台发布状态为 `pending`），返回 `201 Created` |
| `PATCH` | `/api/v1/works/:id/publish/:platform` | 更新指定平台的发布状态（`status`、`publishedUrl`、`publishedAt`、`lastFilledAt`、`lastError`），可选附带 `fillReport` 自动写入日志表 |

### 3.3 媒体资产流式读取与托管入库 (`/api/v1/works/:id/asset/:kind`)

`kind` 取值：`video` | `cover_landscape` | `cover_portrait`

| Method | Path | 说明 |
| :--- | :--- | :--- |
| `GET` | `/api/v1/works/:id/asset/:kind` | 零拷贝异步文件流读取，支持标准 HTTP `Range: bytes=start-end`（返回 `206 Partial Content`、`Accept-Ranges: bytes`、`Content-Range`），流式传输数 GB 4K 视频无需将整文件载入内存。同时支持托管媒体目录及 `reference` 模式下的外部路径，禁止任意目录穿越。 |
| `POST` | `/api/v1/works/:id/upload-asset/:kind` | 支持 `multipart/form-data`（字段名 `file`，写入结构化托管目录）或 `application/json`（`{ "localPath": "/path/to/file", "storageMode"?: "copy" \| "move" \| "reference" }`）。按托管策略入库（macOS 同卷 `copy` 优先 APFS `cp -c` Copy-on-Write 零额外空间克隆），若 `kind === "video"` 且开启 `autoProbeVideo` 自动调用 `ffprobe` 写入视频元数据，返回包含更新后 `work`、`storedPath`、`storageMode`、`clonedCow`、`sizeBytes` 等字段的 JSON 响应。 |

### 3.4 模板预设 (`/api/v1/templates`)

| Method | Path | 说明 |
| :--- | :--- | :--- |
| `GET` | `/api/v1/templates` | 获取所有模板预设列表 (`TemplatePreset[]`) |
| `POST` | `/api/v1/templates` | 新建模板（标签组、简介固定尾巴、5 平台默认配置含 `xiaohongshu.enableChapters`） |
| `PATCH` | `/api/v1/templates/:id` | 更新模板 |
| `DELETE` | `/api/v1/templates/:id` | 删除模板 |

### 3.5 自动填充执行日志 (`/api/v1/logs`)

| Method | Path | 说明 |
| :--- | :--- | :--- |
| `GET` | `/api/v1/logs` | 查询填充执行报告 (`FillReport[]`)，支持 Query：`workId`、`platform`、`limit` |
| `POST` | `/api/v1/logs` | 写入一条 `FillReport` 并广播 `log.created` WS 事件 |

### 3.6 全局设置 (`/api/v1/settings`)

| Method | Path | 说明 |
| :--- | :--- | :--- |
| `GET` | `/api/v1/settings` | 读取完整 V2 `AppSettings`（含 `theme`、`minimizeToTrayOnClose`、`mediaLibrary`、`publishingDefaults`、`mcp`、`externalApi`、`customSelectors`） |
| `PATCH` | `/api/v1/settings` | 增量更新 `AppSettings`（并自动保持 `mediaDir` 与 `mediaLibrary.rootDir` 同步） |

### 3.7 系统工具、托管媒体库管理与备份 (`/api/v1/system/*`)

| Method | Path | 请求体 | 响应 / 说明 |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/system/media-stats` | — | 返回 `MediaLibraryStats`：`{ rootDir, exists, totalBytes, videoCount, coverCount, workFolderCount, dbBytes, dbPath, mcpBinaryPath, mcpHttpUrl }` |
| `POST` | `/api/v1/system/open-dir` | `{ "path"?: "/abs/dir" }` | 若目录不存在则自动创建，并在 macOS Finder 中打开（省略 `path` 时默认打开当前托管媒体库根目录），返回 `{ ok, path }` |
| `POST` | `/api/v1/system/pick-dir` | `{ "defaultPath"?: "/abs/dir" }` | 呼起 macOS 原生目录选择对话框，返回 `{ cancelled, path }` |
| `POST` | `/api/v1/system/migrate-media` | `{ "targetDir"?: "...", "storageMode"?: "copy" \| "move" \| "reference" }` | 更新媒体库目录（如提供）并批量将现有作品的本地视频与封面整理归档至托管目录，返回 `{ migratedWorks, migratedFiles, skipped, errors }` |
| `GET` | `/api/v1/system/backup` | — | 导出全量 JSON 备份包 `BackupBundle`：`{ version, exportedAt, works, templates, settings }` |
| `POST` | `/api/v1/system/backup` | `Partial<BackupBundle>` | 导入备份包，返回 `{ worksImported, templatesImported, settingsUpdated }` |
| `POST` | `/api/v1/system/reveal` | `{ "path": "/abs/path/video.mp4" }` | 在 macOS Finder 中选中并高亮该本地文件 (`open -R`) |
| `POST` | `/api/v1/system/probe-video` | `{ "path": "/abs/path/video.mp4" }` | 调用 `ffprobe` 解析时长、分辨率、帧率、大小、编码与宽高比 |
| `POST` | `/api/v1/system/extract-frame` | `{ "videoPath": "...", "timestampSecs": 12.5, "orientation": "landscape" \| "portrait" }` | 调用 `ffmpeg` 按时间点截取高清 JPG 封面（自动裁切 16:9 或 3:4）并保存到托管媒体库 |
| `POST` | `/api/v1/system/sync-external` | `{}` | 拉取外部 Web API 作品并通过 `externalId` 幂等 Upsert 到本地 SQLite，返回 `{ synced, created, updated, errors }` |

---

## 4. MCP Server 协议参考 (Streamable HTTP & Stdio)

CreatorFlow 完整实现了 **Model Context Protocol (JSON-RPC 2.0)**，兼容协议版本 `2025-03-26` 与 `2024-11-05`。

### 4.1 双传输模式

1. **Streamable HTTP (`POST /mcp`)**
   - 由 `settings.mcp.httpEnabled` 控制开关（默认 `true`）。
   - 请求返回 `200 OK` JSON-RPC 响应；通知（如 `notifications/initialized`）返回 `202 Accepted`。
   - 所有写入操作同步广播 WebSocket 事件（`work.created` / `work.updated` / `work.deleted` / `publish.updated`），打开的桌面端实时刷新。
2. **原生 Stdio 二进制 (`creatorflow-mcp`)**
   - 严格使用 stdout 传输换行分隔的 JSON-RPC 2.0 报文，日志仅输出至 stderr，绝不污染协议流。
   - 请求默认优先转发到本机 HTTP MCP 服务（`CREATORFLOW_API_URL`，默认 `http://127.0.0.1:28650`）。服务未运行时，stdio 可直接读写本地 SQLite 作品库。此时没有连接扩展的 WebSocket，B 站查询工具会返回 `browser` 错误。

### 4.2 支持的 JSON-RPC 方法

`initialize`, `notifications/initialized`, `ping`, `tools/list`, `tools/call`, `resources/list`, `resources/templates/list`, `resources/read`, `prompts/list`, `prompts/get`

### 4.3 MCP 工具清单 (Tools)

| 分类 | 工具名 | 说明 |
| :--- | :--- | :--- |
| **系统与状态** | `get_health` | 获取服务健康状态、版本、`ffmpeg`/`ffprobe` 可用性、作品数与 WS 客户端数 |
| **B 站创作中心** | `bilibili_search_topics` | 按关键词查询投稿话题和活动信息 |
| | `bilibili_recommend_tags` | 按标题、简介或两者推荐普通标签，可指定子分区 |
| **作品 CRUD** | `list_works` | 按关键词 `q`、`status`、`platform`、`limit`、`offset` 搜索筛选作品 |
| | `get_work` | 按 `id` 获取完整作品详情（可选附带 5 平台合规体检报告） |
| | `create_work` | 创建多平台作品（含 `common`、`platforms` 含小红书章节开关、`notes` 与自动媒体入库） |
| | `update_work` | 增量修改作品任意元数据、平台覆盖、章节、标签或备注 |
| | `delete_work` | 删除作品（支持可选 `cleanupMedia`） |
| | `duplicate_work` | 克隆作品并重置 5 平台发布状态 |
| **媒体与资产** | `import_work_asset` | 将本地 `video` / `cover_landscape` / `cover_portrait` 按托管策略导入作品并可选 `ffprobe` |
| | `probe_video` | 调用 `ffprobe` 读取本地视频技术参数 |
| | `extract_cover_frame` | 按秒数截取 16:9 / 3:4 封面，支持 `bindToWorkId` 直接绑定到作品 |
| | `reveal_file_in_finder` | 在 macOS Finder 中定位并高亮本地文件 |
| **校验与发布** | `validate_work` | 对单平台或全部 5 平台执行合规校验（标题/短标题字数、标签、封面、章节含小红书、原创、定时） |
| | `update_publish_status` | 更新某平台发布状态（`pending`/`filled`/`published`/`failed`）、`publishedUrl` 与 `lastError` |
| | `list_accounts`, `enqueue_publish_jobs`, `list_publish_jobs` | 查看绑定账号、将作品加入发布队列、查询任务和填表报告 |
| **模板与日志** | `list_templates`, `create_template`, `apply_template_to_work`, `delete_template` | 管理预设模板并将模板一键套用到指定作品 |
| | `list_fill_logs` | 查询 Chrome 扩展自动填充历史报告 |
| **设置与同步** | `get_settings`, `update_settings`, `get_media_stats`, `sync_external_works` | 读写全局设置、查询媒体库存储统计、触发外部 API 同步 |

#### B 站投稿话题与推荐标签

两个只读工具按需将查询参数发往 `member.bilibili.com`。查询不会写入作品、参加活动或启动上传。

**自动使用已配对的浏览器**

1. 启动本机桌面端或独立服务，保持 HTTP MCP 和扩展的后台队列连接开启。将 Chrome 配置与创流账号配对，确认该账号已启用 B 站。
2. 在此 Chrome 配置中登录 [B 站创作中心](https://member.bilibili.com/)。配对并连接后即可查询，重启或重连时自动恢复。无需单独启用查询或配置 Cookie 文件。
3. 正常查询只需要 Chrome 和本机服务运行，侧栏、投稿页均可关闭。实际查询返回登录失效或访问受限时，B 站侧栏提供创作中心链接。请在官网处理后重新发起查询。

配对、启动、心跳和重连不会向 B 站发送测试请求。只有实际调用时，Chrome 才会携带当前网站登录信息向 B 站发起查询。扩展只向本机回传筛选后的结果或错误。可访问本机 MCP 的客户端均可使用此功能，请限制服务访问并配置 API Key。

两个工具都可传 `accountId`（创流账号 ID，可通过 `list_accounts` 获取）。只有一个符合条件的连接时可省略。多个账号同时连接时请明确指定，同一账号只连接一个 Chrome 配置。`GET /api/v1/extensions/sessions` 中的 `bilibiliQuery` 表示扩展支持浏览器查询，实际登录状态以站点响应为准。

**查询与回读**

以下为 `tools/call` 的 `params` 示例，读取 `result.structuredContent`。写入前请替换作品 ID，按实际结果选择话题和标签。

```jsonl
{"name":"bilibili_search_topics","arguments":{"keyword":"自然观察","pageSize":5}}
{"name":"bilibili_recommend_tags","arguments":{"title":"怎样用相机记录春天的鸟类","description":"观察公园鸟类的习性和鸣叫。"}}
{"name":"update_work","arguments":{"id":"<作品 ID>","platforms":{"bilibili":{"activityTag":"<话题完整名称>","tagsOverride":["摄影","鸟类"]}}}}
{"name":"get_work","arguments":{"id":"<作品 ID>"}}
```

- `bilibili_search_topics` 要求 `keyword` 为 1–100 个字符。`pageSize` 为 1–50，默认 10。`offset` 是跳过的条目数，默认 0。返回 `topics[]`、`tips` 和 `pageInfo.{offset,hasMore}`。核对活动规则后将 `topics[].name` 写入 `activityTag`。
- `bilibili_recommend_tags` 至少需要一个非空字段，`title` 最多 80 个字符，`description` 最多 2000 个字符。可传已知的子分区 ID `subtypeId`（正整数）。返回按原顺序去重的 `tags[]`。选了话题时另选至多 9 个普通标签。
- 这两个工具只对创作中心的 `/x/vupre/web/topic/search` 和 `/x/vupre/web/tag/recommend` 发送 GET 请求，当前接口无需 WBI 签名或 CSRF 参数。接口参考[话题搜索](https://github.com/BACNext/bilibili-API-collect-backup/blob/cfc5fddcc8a94b74d91970bb5b4eaeb349addc47/docs/creativecenter/upload.md#L301-L417)和[标签推荐](https://github.com/BACNext/bilibili-API-collect-backup/blob/cfc5fddcc8a94b74d91970bb5b4eaeb349addc47/docs/creativecenter/upload.md#L807-L902)。
- 失败时 `result.isError=true`。`structuredContent.kind` 区分 `invalidArguments`、`browser`（未配对、连接中断或账号冲突等）、`network`、`response` 和 `bilibili`。站点错误保留 `httpStatus`、`code`、过滤后的 `message` 和可用的 `requestId`。扩展请求超时 12 秒，服务端等待上限 16 秒。不重试、不跟随重定向。遇到风控请停止调用，在站内处理。

**预填与人工终审**

- `platforms.bilibili.creationStatement` 可选 `ai_generated`（含 AI 生成内容）或 `none`（内容无需标注）。更新时省略保留原值，传 `null` 清空。
- `allowReprint: false` 会在自制稿件上勾选「内容为自制：未经作者允许，禁止转载」，可与任一创作声明同时生效。转载稿件不会勾选。页面无法确认时，`reprintRights` 步骤报警告，全自动发布会暂停。
- `allowRemix` 控制「允许二创」，与转载权限互不影响。旧作品没有这个字段时沿用 `allowReprint`。
- 扩展已配对、队列已开启且已登录 B 站时，可调用 `enqueue_publish_jobs`，传入 `{"workIds":["<作品 ID>"],"platforms":["bilibili"],"mode":"review"}`。**这会打开新标签页并真实上传视频**。已有上传时请在原页面使用「仅填充资料」。
- 侧栏一键上传与 `review` 队列会在上传期间尝试预填标题、简介和普通标签，完成后复核。话题仅选唯一同名结果，保留手动选择。封面保存结果不明时请核对页面，避免重复上传。
- 用 `list_publish_jobs` 按 `workId` 查询并核对任务 ID。`ready_to_publish` 表示等待人工终审，投稿前请检查 `fillReport.steps` 中的警告和错误。B 站自动发布模式遇到标签、话题或版权步骤的警告也会暂停。

### 4.4 MCP Resources 与 Prompts

- **Resources**:
  - `creatorflow://health`
  - `creatorflow://works`
  - `creatorflow://works/{id}`
  - `creatorflow://templates`
  - `creatorflow://settings`
  - `creatorflow://media-stats`
- **Prompts**:
  - `prepare_multi_platform_work` — 引导 AI Agent 基于一条母版视频生成适配 B站 / 抖音 / 小红书 / 视频号 / 快手 5 平台的标题、短标题（小红书 ≤20 字、视频号 6–16 字）、简介、话题标签与章节时间轴。

### 4.5 快速测试 Streamable HTTP MCP

```bash
# 1. 初始化握手
curl -s -X POST http://127.0.0.1:28650/mcp \
  -H "Content-Type: application/json" \
  -d '{
    "jsonrpc": "2.0",
    "id": 1,
    "method": "initialize",
    "params": {
      "protocolVersion": "2025-03-26",
      "capabilities": {},
      "clientInfo": { "name": "curl-test", "version": "1.0.0" }
    }
  }'

# 2. 列出全部可用工具
curl -s -X POST http://127.0.0.1:28650/mcp \
  -H "Content-Type: application/json" \
  -d '{ "jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {} }'
```

---

## 5. WebSocket 实时事件协议 (`GET /ws`)

扩展在 `extension.hello` 和 `extension.heartbeat` 中声明 `bilibiliQuery`。服务仅向选定的连接发送 `bilibili.query`，按原连接、账号和请求 ID 接收 `bilibili.result`。查询参数和结果不会广播到其他连接。

服务端向所有已连接客户端（桌面端 UI & Chrome 扩展）实时广播 JSON 事件：

```json
{
  "type": "publish.updated",
  "timestamp": "2026-11-28T02:00:00.000Z",
  "payload": {
    "workId": "work-1",
    "platform": "bilibili",
    "state": {
      "status": "filled",
      "lastFilledAt": "2026-11-28T02:00:00.000Z"
    },
    "workStatus": "partial"
  }
}
```

支持的事件类型：
- `work.created` — `{ work }`
- `work.updated` — `{ work }`
- `work.deleted` — `{ id }`
- `publish.updated` — `{ workId, platform, state, workStatus }`
- `log.created` — `{ report }`
- `extension.heartbeat` — `{ clientId?, platform?, url?, wsClients? }`

---

## 6. 接入自定义外部作品 API (External Web API)

无论你使用飞书多维表格 Webhook、Notion 中转服务、AirTable 还是自建 CMS，CreatorFlow 桌面端与 Chrome 扩展均支持零代码对接外部 HTTP JSON API。

### 配置示例 (`ExternalApiConfig`)
```json
{
  "enabled": true,
  "baseUrl": "https://cms.your-studio.com/api",
  "listEndpoint": "/pending-videos",
  "method": "GET",
  "authHeaderName": "Authorization",
  "authHeaderValue": "Bearer your-external-token",
  "mapping": {
    "listPath": "data.items",
    "idField": "videoId",
    "titleField": "meta.title",
    "shortTitleField": "meta.shortTitle",
    "descriptionField": "meta.summary",
    "tagsField": "meta.tags",
    "isOriginalField": "meta.isOriginal",
    "videoPathField": "assets.localVideoPath",
    "coverLandscapeField": "assets.cover16x9Url",
    "coverPortraitField": "assets.cover3x4Url",
    "chaptersField": "meta.timelineText",
    "scheduledAtField": "publishAt",
    "locationField": "city",
    "bilibiliCategoryField": "platformHints.bilibiliCategory",
    "collectionField": "seriesName"
  }
}
```

### 字段映射智能兼容能力（由 `@creatorflow/shared` `mapExternalItemToWorkInput` 提供）
- **路径语法**：支持点号路径 (`data.items`)、数组下标 (`covers[0].url` 或 `covers.0.url`) 及 JSONPath 前缀 (`$.data.items`)。
- **标签兼容**：支持字符串数组 (`["科技", "教程"]`)、逗号/空格分隔字符串 (`"科技, #教程"`)、对象数组 (`[{ "name": "科技" }]`)。
- **封面自动识别**：以 `http://` 或 `https://` 开头的值自动归入 `landscapeUrl` / `portraitUrl`；本地路径自动归入 `landscapePath` / `portraitPath`。
- **章节兼容**：支持结构化数组 `[{ "time": "00:00", "title": "开场" }]` 或多行时间轴纯文本 (`"00:00 开场\n01:30 正文"`)。
- **自定义选择器覆盖 (`customSelectors`)**：若某平台页面改版，可在桌面端设置中心（`选择器热修复`）或 Chrome 扩展选项页中为以下 17 个标准字段键配置自定义 CSS 选择器热修复：
  `title`, `shortTitle`, `description`, `tags`, `coverInput`, `coverTrigger`, `original`, `chapters`, `category`, `collection`, `location`, `schedule`, `visibility`, `dynamic`, `reprintSource`, `extLink`, `videoInput`。
