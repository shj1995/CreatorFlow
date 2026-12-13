# 更新日志

本项目的重要变更都记录在这里。格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## [未发布]

## [0.2.1] - 2026-12-13

### 文档

- 重写 README：补充多账号与发布队列、隐私与权限说明、免责声明和常见问题，修正与实际行为不一致的描述。
- README 加入桌面端截图（演示数据）。
- 新增 [使用指南](docs/user-guide.md)、[开发文档](docs/development.md)、[贡献指南](CONTRIBUTING.md)、英文 README 和 issue 模板。
- 以 MIT 许可证开源。

### 修复

- 账号配对页：从 Release 安装的用户不再看到不存在的 `apps/extension/dist` 路径，改为提示选择解压插件 zip 得到的文件夹。
- Windows 上的界面文字把「Finder」改为「资源管理器」（桌面端、插件侧边栏和设置页）。
- 抖音封面：横封面4:3 的位置不再变成视频截帧或 3:4 竖封面。上传后等抖音处理完、「设置竖封面」可以点了再切换；完成后核对横封面卡片，不对就自动重传一次，仍不对会提示手动处理。
- 小红书话题：等下拉框出现同名话题再确认，不再留下纯文本的假标签；日志会列出没转成话题、或被换成相近话题的标签。
- 抖音原创声明：抖音网页发布页没有这个开关，改为记为跳过，不再每次报警告；设置页的平台能力表里抖音显示为不支持原创声明。

### 变更

- README 平台表的封面比例和章节上限改为与 `platform-rules.ts` 一致。
- `Cargo.toml` 的 `rust-version` 改为 1.90，与依赖的实际要求一致。
- 各 `package.json` 的版本号同步为 0.2.0。

## [0.2.0] - 2026-12-07

### 新增

- **多账号**：每个账号有独立的作品库、模板和日志，并对应独立的 Chrome 用户目录或本机已有的 Chrome Profile；插件通过配对页与账号绑定。
- **发布队列**：一次排给多个平台，自动打开账号专属的 Chrome，支持跨平台并发或按间隔错峰执行；执行模式分为「半自动终审」（默认）和「全自动点击发布」。
- 插件先上传视频并等待上传完成，再填写资料。
- 自动化诊断探针。
- **Windows 支持**：原生文件 / 文件夹选择器、`clip.exe` 剪贴板、ffmpeg / ffprobe 的 `.exe` 查找、不再闪出控制台窗口、资源管理器定位修复。
- **GitHub Actions**：自动构建 Windows 安装包、macOS Apple 芯片和 Intel 两个 DMG 以及插件 zip；推送 `v*` 标签时自动发布 Release。

### 修复

- 抖音话题：等搜索结果替换掉旧的热点列表并稳定后，再确认选择。
- 抖音、视频号 3:4 竖封面：上传到正确的区域，并检查竖版卡片确实显示了竖图，否则重传一次。
- 本地 API 提供的封面保留真实扩展名（如 `.png`）。

## [0.1.0] - 2026-11-28

首个版本。

- 桌面端（Tauri v2 + Rust + React 18）：作品库、模板、托管媒体库、设置中心，本地 REST / WebSocket API。
- MCP Server，支持 HTTP 和 stdio 两种接法。
- Chrome MV3 插件：横 / 竖三种封面（4:3、16:9、3:4）、章节标题与简介、分开的「上传视频」和「一键智能填充」，在非创作平台页面自动隐藏侧边栏。
- 在 B站、抖音、小红书、微信视频号、快手的真实发布页上完成适配和验证。

[未发布]: https://github.com/shj1995/CreatorFlow/compare/v0.2.1...HEAD
[0.2.1]: https://github.com/shj1995/CreatorFlow/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/shj1995/CreatorFlow/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/shj1995/CreatorFlow/releases/tag/v0.1.0
