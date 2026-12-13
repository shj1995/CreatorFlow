<div align="center">

# CreatorFlow

**A local-first publishing workbench for Chinese video platforms**<br>
Prepare a video's metadata once on your desktop, then fill in the upload forms of Bilibili, Douyin, Xiaohongshu, WeChat Channels and Kuaishou in one click.

[![Release](https://img.shields.io/github/v/release/shj1995/CreatorFlow)](https://github.com/shj1995/CreatorFlow/releases/latest)
[![Build](https://github.com/shj1995/CreatorFlow/actions/workflows/build-release.yml/badge.svg)](https://github.com/shj1995/CreatorFlow/actions/workflows/build-release.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS-lightgrey)

[简体中文](README.md) · English

</div>

<p align="center"><img src="docs/images/editor.png" alt="CreatorFlow work editor with live per-platform checks" width="900"></p>

CreatorFlow has two parts: a **desktop app** (Windows / macOS, built with Tauri + Rust) that manages your works, videos and covers, and a **Chrome extension** that reads those works on each platform's upload page and fills in the form. They exchange work data over a local API on your computer.

> The app's interface is in Chinese, as are the supported platforms. This page is a short overview; the [Chinese README](README.md) has the full guide.

## Features

- **One set of metadata, five platforms**: title, short title, description, tags, landscape/portrait covers, chapters, collections, originality declaration and scheduled publishing, adapted to and checked against each platform's limits.
- **One-click fill** uploads the video and fills in the submission form. On Bilibili, the side panel and review queue can fill the title, description and tags during upload and check them again afterward.
- **Multiple accounts**: each account has its own works, templates and logs, and its own Chrome user data directory (or an existing Chrome profile), so logins never mix.
- **Publish queue**: send one work to several platforms at once, concurrently or staggered.
- **You click "Publish" by default**: filling stops on the upload page for your review. Only the opt-in "auto publish" queue mode clicks the button, and only when there are zero errors and no captcha or login prompt.
- **Local media library**: copy, move or reference your files; with ffmpeg installed it reads video info and grabs cover frames.
- **MCP server**: AI tools such as Claude and Cursor can create and edit works, import assets and run platform checks.

## Install

1. Download from [the latest release](https://github.com/shj1995/CreatorFlow/releases/latest):
   - Windows: `CreatorFlow_<version>_x64-setup.exe`
   - macOS (Apple silicon): `CreatorFlow_<version>_aarch64.dmg`
   - macOS (Intel): `CreatorFlow_<version>_x64.dmg`
   - Chrome extension (all systems): `CreatorFlow-extension-v<version>.zip`
2. Install the desktop app. The builds are not code-signed or notarized: on Windows choose "More info → Run anyway"; on macOS right-click the app and choose "Open", or run `xattr -cr /Applications/CreatorFlow.app` if macOS says it is damaged.
3. Unzip the extension to a permanent folder, open `chrome://extensions`, turn on Developer mode, click "Load unpacked" and select that folder.
4. Optional: install ffmpeg (`winget install ffmpeg` or `brew install ffmpeg`) for video probing and cover extraction.

The extension talks to the desktop app at `http://127.0.0.1:28650`.

## MCP

With the desktop app running:

```bash
claude mcp add --transport http creatorflow http://127.0.0.1:28650/mcp
```

Copy the path to the bundled `creatorflow-mcp` binary from Settings → AI / MCP. Stdio can manage local works offline. Bilibili topic search and tag suggestions require the local HTTP MCP service and a paired Chrome profile signed in to Bilibili. See [docs/API.md](docs/API.md) for the tool list.

## Privacy

Your database and media stay on your machine, and the code contains no analytics or telemetry. The local API listens on `127.0.0.1` by default. The optional [Bilibili MCP tools](docs/API.md#b-站投稿话题与推荐标签) automatically use the paired Chrome profile while it is connected to the local queue. When a tool is called, Chrome sends the supplied keyword, title, description or subcategory ID to `member.bilibili.com` using the active Bilibili session. The extension returns filtered results to the local service without copying cookies into a file. The extension asks for access to all sites because it can pull works from a custom external API of your choice. Bilibili queries use the existing creator-center host permission.

## Disclaimer

CreatorFlow is an independent open-source project, not affiliated with Bilibili, Douyin, Xiaohongshu, WeChat Channels or Kuaishou. You are responsible for what you publish and for following each platform's terms. Automation, especially auto publish and multi-account publishing, may trigger platform risk controls; use it at your own risk.

## Development

Requires Node.js 20+, pnpm 9+ and Rust 1.90+ (1.92+ on Windows):

```bash
pnpm install
pnpm build:shared
pnpm dev:tauri
```

See [docs/development.md](docs/development.md) (Chinese) and [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE)
