# 贡献指南

欢迎提 issue 和 PR。CreatorFlow 最常见的问题是平台改版导致某个字段填不上，这类修复特别欢迎。

## 提 issue

请从 [新建 issue](https://github.com/shj1995/CreatorFlow/issues/new/choose) 页面选择模板：

- **平台改版 / 填充失败**：某个平台的某个字段填不上、填错或报警告。请附上插件侧边栏「DOM 诊断探针」的输出，这是定位问题最快的办法。
- **问题反馈**：其他功能问题、崩溃、安装问题。
- **功能建议**：新功能或改进想法。

提之前请先搜一下有没有相同的 issue。截图或探针输出里如果有账号昵称、作品内容等个人信息，请先打码。

## 开发环境

环境搭建、目录结构和测试命令见 [开发文档](docs/development.md)。

## 修复平台适配器

1. 在对应平台的发布页打开插件侧边栏，用「DOM 诊断探针」确认新的页面结构。
2. 修改 `apps/extension/src/content/adapters/<平台>.ts` 里的选择器或填写逻辑。通用能力（富文本光标定位、原创声明勾选、文件上传等）在 `apps/extension/src/content/core/dom-engine.ts`，优先复用。
3. 在 `apps/extension/tests/fixtures/platform-doms.ts` 里更新或补充该平台的页面 DOM 样本，并在 `apps/extension/tests/adapters/<平台>.test.ts` 里加上能复现问题的测试。
4. 运行 `pnpm test:ext`，再到真实的平台发布页上验证一遍。

## 新增平台

改动会涉及共享类型、平台规则、Rust 后端、插件适配器和 manifest，建议先开 issue 讨论。大致需要修改：

- `packages/shared/src/types.ts` 的 `PLATFORM_IDS`，以及 `packages/shared/src/platform-rules.ts` 的 `PLATFORM_RULES`
- `apps/desktop/src-tauri/src/models.rs` 的 `PlatformId`，以及 `apps/desktop/src-tauri/src/chrome.rs` 里的平台发布页地址
- `apps/extension/src/content/adapters/` 下新增适配器，并在 `registry.ts` 注册
- `apps/extension/public/manifest.json` 的 `host_permissions` 和 `content_scripts.matches`
- 对应的测试

## 提交 PR

- 提交前请运行：
  ```bash
  pnpm typecheck
  pnpm test
  pnpm test:rust
  ```
- 提交信息沿用仓库现有的风格：`feat:`、`fix:`、`docs:`、`ci:`、`refactor:`、`test:` 开头，后面写清楚改了什么。
- 面向用户的改动，请在 [`CHANGELOG.md`](CHANGELOG.md) 的「未发布」下加一行。
- 保持「默认由人工点发布」的原则：除了用户在发布队列里主动选择的「全自动点击发布」模式，任何代码都不能点击平台最终的发布 / 投稿按钮（见 `dom-engine.ts` 里的安全限制）。

## 许可

提交到本仓库的代码将以 [MIT 许可证](LICENSE) 发布。
