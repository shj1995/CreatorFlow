## 下载哪个文件？

| 你的电脑 | 下载 |
| :--- | :--- |
| Windows 10 / 11（64 位） | `CreatorFlow_x.y.z_x64-setup.exe`（推荐）或 `CreatorFlow_x.y.z_x64_en-US.msi` |
| Mac（M1 / M2 / M3 / M4 等 Apple 芯片） | `CreatorFlow_x.y.z_aarch64.dmg` |
| Mac（Intel 芯片） | `CreatorFlow_x.y.z_x64.dmg` |
| Chrome 浏览器插件（所有系统都需要） | `CreatorFlow-extension-vx.y.z.zip` |

> 不确定 Mac 是哪种芯片：点屏幕左上角的苹果图标 →「关于本机」，「芯片」写着 Apple M… 就是 Apple 芯片，写「处理器 Intel」就是 Intel。

## 安装提示

- **Windows**：安装包未做代码签名，若出现「Windows 已保护你的电脑」，点「更多信息」→「仍要运行」。
- **macOS**：应用未经 Apple 公证。把 CreatorFlow 拖进「应用程序」后，首次打开请**右键 →「打开」**；或在「系统设置 → 隐私与安全性」底部点「仍要打开」。如果提示「已损坏，无法打开」，在终端运行：
  ```bash
  xattr -cr /Applications/CreatorFlow.app
  ```
- **浏览器插件**：解压 zip → Chrome 打开 `chrome://extensions` → 打开右上角「开发者模式」→「加载已解压的扩展程序」→ 选择解压后的文件夹。
- **ffmpeg（可选，用于读取视频信息和截取封面）**：Windows 运行 `winget install ffmpeg`，macOS 运行 `brew install ffmpeg`，装好后重启 CreatorFlow。

完整使用说明见仓库 [README](https://github.com/shj1995/CreatorFlow#下载与安装)，各版本的更新内容见 [CHANGELOG](https://github.com/shj1995/CreatorFlow/blob/main/CHANGELOG.md)。
