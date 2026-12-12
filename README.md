<div align="center">

# CreatorFlow 创流

**本地优先的多平台视频发布工作台**<br>
在桌面端把作品资料整理一次，到 B站、抖音、小红书、视频号、快手的发布页一键填好。

[![最新版本](https://img.shields.io/github/v/release/shj1995/CreatorFlow)](https://github.com/shj1995/CreatorFlow/releases/latest)
[![构建状态](https://github.com/shj1995/CreatorFlow/actions/workflows/build-release.yml/badge.svg)](https://github.com/shj1995/CreatorFlow/actions/workflows/build-release.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS-lightgrey)

简体中文 · [English](README.en.md)

</div>

<p align="center"><img src="docs/images/editor.png" alt="CreatorFlow 作品编辑：一份资料按五个平台的规则实时检查" width="900"></p>

<table>
  <tr>
    <td align="center"><img src="docs/images/works.png" alt="作品库" width="290"><br>作品库</td>
    <td align="center"><img src="docs/images/queue.png" alt="发布队列" width="290"><br>发布队列</td>
    <td align="center"><img src="docs/images/accounts.png" alt="账号矩阵" width="290"><br>账号矩阵</td>
  </tr>
</table>

<sub>截图使用内置演示数据。</sub>

CreatorFlow 由两部分组成：**桌面端**（Windows / macOS）负责管理作品、视频和封面；**Chrome 插件**在各平台的发布页里读取桌面端的作品并自动填表。两者在你的电脑上运行，通过本地 API 交换作品数据。

## 它能做什么

- **一份资料，五个平台**：标题、短标题、简介、标签、横/竖封面、章节、合集、原创声明、定时发布等只填一次，按各平台的规则自动适配，并实时检查字数、标签数、章节数是否超限。
- 在发布页的插件侧边栏选中作品，即可**一键上传并填充**。B 站上传期间还可预填标题、简介和普通标签。
- **多账号**：每个账号有自己的作品库、模板和日志，并对应一个独立的 Chrome 用户目录（也可以用你已有的 Chrome Profile），各账号的登录状态互不干扰。
- **发布队列**：把一个作品一次排给多个平台，自动打开对应账号的 Chrome，跨平台并发执行，或按设定间隔错峰执行。
- **默认由你点「发布」**：默认填完就停在发布页，由你检查后自己点发布。只有在队列里手动选了「全自动点击发布」，才会在零报错、没有验证码或登录拦截时替你点。
- **本地媒体库**：视频和封面归档在本机，可以选复制、移动或只引用原文件；装了 ffmpeg 还能读取视频信息、按时间点截封面。
- **可接入 AI 工具（MCP）**：内置 MCP Server，Claude、Cursor 等工具可以直接创建和修改作品、导入素材、做平台规则校验。
- **占用小**：桌面端基于 Tauri + Rust，使用系统自带的 WebView，不打包 Chromium；插件是 Manifest V3，空闲时不常驻后台。

## 支持的平台

| 平台 | 封面 | 标题规则 | 可自动填写的内容 |
| :--- | :--- | :--- | :--- |
| **哔哩哔哩** | 16:9 横版 + 4:3 | 标题 ≤ 80 字 | 自制/转载与来源、创作声明、一二级分区、标签（含话题共 ≤10）、分段章节（≤10）、粉丝动态、合集、去水印 / 禁止转载、定时发布 |
| **抖音** | 4:3 横版 + 3:4 竖版 | 标题 ≤ 30 字 | 正文 + 末尾 `#话题`（≤5）、原创声明、章节（≤20）、合集、地点、可见范围、允许下载、定时发布 |
| **小红书** | 3:4 竖版 | 标题 ≤ 20 字 | 正文 + 末尾 `#话题`（≤10）、视频章节（≤15）、原创声明、合集、地点、公开/私密、定时发布 |
| **微信视频号** | 3:4 竖版 + 4:3 横版 | 短标题 6–16 字 | 双封面、原创声明与分类、正文 + 末尾 `#话题`（≤10）、合集、位置、公众号链接、定时发布 |
| **快手** | 3:4 竖版或 4:3 | 无单独标题（描述 ≤ 500 字） | 正文 + 末尾 `#话题`（≤4）、章节（≤10）、领域分类、原创保护、合集、位置、可见权限、允许下载/合拍、定时发布 |

各平台的完整规则（简介字数、章节名长度、定时发布可选范围等）定义在 [`packages/shared/src/platform-rules.ts`](packages/shared/src/platform-rules.ts)。

## 下载与安装

**系统要求**：Windows 10 / 11（64 位）或 macOS 10.15 及以上，以及 Google Chrome。桌面端和插件**两个都要装**。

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

### 第 3 步：安装 Chrome 插件

1. 把 `CreatorFlow-extension-v<版本>.zip` **解压**到一个固定的文件夹（之后不要删除或移动它，Chrome 每次启动都从这里加载）。
2. Chrome 地址栏打开 `chrome://extensions`。
3. 打开右上角 **「开发者模式」**。
4. 点 **「加载已解压的扩展程序」**，选择刚才解压出来的文件夹（里面直接能看到 `manifest.json` 的那一层）。
5. 点工具栏的拼图图标，把 **CreatorFlow** 固定到工具栏。

> 升级插件：下载新版 zip，解压**覆盖**原来的文件夹，然后在 `chrome://extensions` 里点 CreatorFlow 卡片上的刷新按钮 ↻。

插件默认连接本机 `http://127.0.0.1:28650`，桌面端开着就能直接用。如果你在桌面端「设置 → 本地 API 与外部源」里设置了 API Key 或改了端口，要在插件的「设置」页填上同样的 Key 和地址。

## 快速上手

### 在发布页一键填充

1. 打开 CreatorFlow 桌面端，在「作品库」里新建作品：填标题、简介、标签，导入视频和封面（16:9、4:3、3:4）。
2. 在 Chrome 里登录各平台创作中心，打开发布页（B站投稿、抖音创作者中心、小红书创作服务平台、视频号助手、快手创作者服务平台）。
3. 点工具栏的 CreatorFlow 图标打开侧边栏，选中作品，点 **「一键上传并智能填充」**。插件会上传视频并填写标题、简介、话题、封面、章节等资料。视频已经上传时，直接填资料即可。
4. **检查无误后由你自己点平台的「发布」按钮**。侧边栏的一键填充不会替你点发布。

### 多账号与发布队列

1. 在「账号矩阵」里新建账号，选择使用独立的 Chrome 用户目录（默认），或者本机已有的某个 Chrome Profile。
2. 点 **「启动 Chrome」** 打开这个账号专属的 Chrome。独立用户目录相当于一个全新的 Chrome，第一次需要在里面再加载一次插件（方法同第 3 步，选择你之前解压插件的那个文件夹），然后刷新配对页完成绑定，再登录各平台。以后会一直记住。
3. 在作品卡片或编辑页点 **「加入队列」**：勾选目标平台，选执行模式（默认的「半自动终审」或「全自动点击发布」）和调度方式（并发或错峰）。
4. 在「发布队列」里看进度。半自动模式下，每个平台都会停在发布页等你检查后点发布。

更多用法（媒体库、设置中心、外部作品 API、快捷键）见 **[使用指南](docs/user-guide.md)**。

### 接入 AI 工具（MCP）

桌面端「设置 → AI / MCP 集成」里可以一键复制 Claude、Cursor 等客户端的配置。CreatorFlow 支持两种接法：

**HTTP（桌面端开着时使用，改动会实时同步到界面）**

```json
{
  "mcpServers": {
    "creatorflow": { "url": "http://127.0.0.1:28650/mcp" }
  }
}
```

Claude Code 可以直接运行：

```bash
claude mcp add --transport http creatorflow http://127.0.0.1:28650/mcp
```

> 设置了 API Key 的话，客户端要带上请求头 `Authorization: Bearer <你的 API Key>`。

**stdio（可离线管理本地作品）**

安装版已经带了 `creatorflow-mcp` 程序，完整路径在「设置 → AI / MCP 集成」里可以直接复制：

```json
{
  "mcpServers": {
    "creatorflow": { "command": "<creatorflow-mcp 的完整路径>" }
  }
}
```

本地服务未运行时，stdio 仍可直接读写作品库。[B 站话题搜索和标签推荐](docs/API.md#b-站投稿话题与推荐标签)需要本机 HTTP MCP 服务和已登录 B 站的配对 Chrome，投稿页和侧边栏都可以关闭。

完整的工具清单和调用示例见 [docs/API.md](docs/API.md)。

## 平台改版了怎么办

平台更新页面后，某个字段可能填不上或出现告警。不用等新版本，可以先自己修：

1. 在插件侧边栏底部展开 **「DOM 诊断探针」**，扫描当前页面的输入框、富文本框和文件上传控件。
2. 到桌面端「设置 → 选择器热修复」或插件的设置页，给对应平台和字段填上新的 CSS 选择器，保存后下次填充就生效。

也欢迎用 [「平台改版 / 填充失败」模板](https://github.com/shj1995/CreatorFlow/issues/new?template=platform_breakage.yml) 提 issue，附上探针输出，方便尽快修进新版本。

## 常见问题

<details>
<summary><b>插件提示「无法连接到作品数据源」</b></summary>

先确认桌面端正在运行。如果在桌面端改过端口或设置了 API Key，插件的「设置」页里「本地 API 地址」和 Key 要改成一样的。
</details>

<details>
<summary><b>端口 28650 被其他程序占用了</b></summary>

在桌面端「设置 → 本地 API 与外部源」修改「本地监听端口」，重启 CreatorFlow 后生效。然后把插件「设置」页的「本地 API 地址」改成新端口。
</details>

<details>
<summary><b>某个字段没填上或者填错了</b></summary>

多半是平台改了页面，按上面「[平台改版了怎么办](#平台改版了怎么办)」处理。
</details>

<details>
<summary><b>视频超过 512 MB，插件没有自动上传</b></summary>

超过 512 MB 的视频插件不能直接传。点侧边栏里的「Finder 定位视频」按钮（Windows 上是「资源管理器定位视频」）找到文件，手动拖进平台的上传区域，再点「一键上传并智能填充」，插件会等视频传完再填资料。发布队列遇到这种情况会暂停并提醒你拖入，拖完点「继续执行」即可。
</details>

<details>
<summary><b>账号专属的 Chrome 里看不到插件</b></summary>

独立用户目录是一个全新的 Chrome，需要在里面单独加载一次插件。在这个 Chrome 里打开 `chrome://extensions`，同样用「加载已解压的扩展程序」选择你解压插件的文件夹，然后在「账号矩阵」点「配对扩展」，看到「绑定成功」即可。
</details>

## 隐私与权限

- **数据只在本机**：作品数据库和媒体文件都存在你的电脑上（位置见[使用指南](docs/user-guide.md#数据存放位置)）。代码里没有任何统计或遥测。
- **本地服务只对本机开放**：桌面端的 API 默认只监听 `127.0.0.1:28650`，局域网里的其他设备访问不到。可以在设置里加 API Key。
- **可选联网功能**包括自定义外部作品 API 和 [B 站投稿查询](docs/API.md#b-站投稿话题与推荐标签)。已配对的 Chrome 扩展连接本机队列后，可自动为 MCP 提供查询。仅在调用时，浏览器使用当前 B 站登录状态向 `member.bilibili.com` 查询话题或推荐标签。查询会发送关键词、标题、简介或子分区 ID，无需手动复制 Cookie。
- **插件权限说明**：插件只会在五个平台的创作中心页面（以及本机的账号配对页）里操作页面。安装时 Chrome 会提示它可以「读取和更改所有网站上的数据」，这是因为插件支持「自定义外部 Web API」数据源，需要能访问你填写的任意 HTTPS 地址；B 站投稿查询只使用创作中心已有的站点权限。

## 免责声明

CreatorFlow 是独立的开源项目，与哔哩哔哩、抖音、小红书、微信视频号、快手等平台均无关联。它只是帮你填写发布表单，发布内容和账号由你自己负责。请遵守各平台的用户协议和社区规范；自动化操作（尤其是「全自动点击发布」和多账号批量发布）可能触发平台风控，由此产生的风险需要你自行承担。

## 参与开发

需要 Node.js 20+、pnpm 9+ 和 Rust 1.90+（Windows 需 1.92+）：

```bash
pnpm install
pnpm build:shared
pnpm dev:tauri
```

- [开发文档](docs/development.md)：环境搭建、目录结构、环境变量、测试和发版流程
- [贡献指南](CONTRIBUTING.md)：如何提 issue、修平台适配器、提交 PR
- [API 文档](docs/API.md)：本地 REST、WebSocket 和 MCP 接口
- [更新日志](CHANGELOG.md)

## 社区致谢

感谢 [LINUX DO](https://linux.do/) 对开源社区的支持。

## 许可证

[MIT](LICENSE)
