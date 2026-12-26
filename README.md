# Codex Prism Plus

给 Windows 版 Codex Desktop 用的非官方皮肤。可以从 **Wallpaper Engine 创意工坊**选择已经下载的壁纸，也可以把侧边栏里展开的项目对话一键**收起到 5 条**。

基于 [XiGuaOhh/codex-prism v0.3.9](https://github.com/XiGuaOhh/codex-prism/tree/v0.3.9) 修改，保留了原版的本地图片、视频和内置场景。仓库包含完整源码和[外观预设](./presets/prism-plus.json)。单独复制 JSON 只能改变外观，新增功能需要本仓库的程序。

## 安装

准备好 Windows 上的 Codex Desktop、Node.js 22 或更高版本，以及 Microsoft Edge。把仓库放到准备长期保留的目录，启动器会引用这里的文件。也可[下载 ZIP](https://github.com/pipizyn00-afk/codex-prism-plus/archive/refs/heads/main.zip) 解压，在含有 `package.json` 的文件夹打开 PowerShell，从第三行开始。

```powershell
git clone https://github.com/pipizyn00-afk/codex-prism-plus.git
Set-Location -LiteralPath 'codex-prism-plus'
npm.cmd ci --ignore-scripts --no-audit --no-fund
```

**可选，套用预设。** 预设使用深色模式、柔和圆角、零壁纸模糊。下面的命令只在初次安装且没有配置时写入，已有配置会保留。壁纸初始关闭，稍后在面板里选自己喜欢的素材。

```powershell
$profileDir = Join-Path $HOME '.codex-prism'
$configFile = Join-Path $profileDir 'config.json'
if (-not (Test-Path -LiteralPath $configFile)) {
    [System.IO.Directory]::CreateDirectory($profileDir) | Out-Null
    [System.IO.File]::Copy((Resolve-Path -LiteralPath 'presets/prism-plus.json').Path, $configFile, $false)
}
```

已有图库的用户可以在「壁纸 → 光学调节」里手动设置底色遮罩 14%、景深模糊 0 px、面板浓度 74%、气泡浓度 78%、对话蒙版 55%，保留原有的收藏和索引。

**安装并启动。** 已经装过 Prism 的用户请先备份 `%USERPROFILE%\.codex-prism`。两个版本共用这个目录、快捷方式和后台程序。安装会注册当前用户的登录自启项，启动 Prism，并通过本机调试端口连接 Codex。

```powershell
npm.cmd run install:codex
npm.cmd run status
```

从开始菜单的 **Codex (Prism)** 打开应用，按 **Alt + Shift + P** 打开面板。如果 Codex 此前从官方入口启动且没有挂载皮肤，请先保存工作，完全退出 Codex，再用这个快捷方式启动。

## 使用 Wallpaper Engine

1. 在 Steam 中安装 Wallpaper Engine，订阅壁纸并等它下载完成。Steam 可以装在任意目录，扫描会读取它登记的所有游戏库。
2. 安装 FFmpeg：`winget install --id Gyan.FFmpeg -e`。通过 PATH、Scoop 或 Chocolatey 安装的也能识别，需要同一目录里有 `ffmpeg.exe` 和 `ffprobe.exe`。没有 FFmpeg 时仍可浏览和切换已导入的壁纸，面板会提示安装方法。
3. 打开 **壁纸 → 创意工坊**，按标题或工坊 ID 搜索，点击缩略图应用。导入过程可以取消，导入后可直接收藏。新下载的项目排在最前，点搜索框旁的「重新扫描」即可看到。

| 类型 | 显示方式与限制 |
| --- | --- |
| 视频 | 兼容的小文件直接导入，其他视频尝试静音转码。导入副本上限为 50 MiB。 |
| 场景 | 先启动 Wallpaper Engine。需要支持 `gfxcapture` 的 FFmpeg，从独立场景窗口录制 12 秒循环视频。 |
| 网页 | 使用独立的无头 Edge 离线渲染，输出目标为 3840 × 2160、最高 24 帧/秒。需要本地预览图。项目缺失或渲染失败时可显示静态预览。 |

只打开来源可信的工坊项目。网页需要执行项目脚本，依赖在线资源或特殊插件的壁纸可能无法还原。图库分别容纳 64 个本地导入、512 个工坊媒体和 64 个网页条目。

## 对话与界面

- **收起对话**　展开某个项目的对话列表后，在「展开显示」或「显示更多」旁点「收起」。只调整当前项目的显示条数，保留对话内容。
- **编辑已发送消息**　调整了取消和发送按钮的配色。兼容的编辑框还可按原文「重新发送」。**重发可能替换已有回复并移除后续消息**，操作前请确认。
- **显示与性能**　调整了聊天区背景、输入框和滚动期间的绘制调度。侧栏和重发功能依赖 Codex 的界面结构，客户端升级后可能不再显示。

## 维护与隐私

本分支从 v1.0.0 起单独编号。面板里的「检查更新」只查询本仓库的正式版，上游的界面包无法通过校验。目前还没有发布正式版，更新时请拉取本仓库源码，再运行一次 `npm.cmd run install:codex`。以前装过的上游热更新会在升级到 v1.0.0 后自动停用。改动记录见[更新日志](./CHANGELOG.md)。

| 命令 | 用途 |
| --- | --- |
| `npm.cmd run doctor` | 检查启动与挂载状态 |
| `npm.cmd run uninstall:codex` | 卸载启动入口，保留个人设置和图库 |
| `npm.cmd test` | 运行核心测试 |
| `npm.cmd run test:renderer` | 在独立的无头 Edge 中运行界面测试 |
| `npm.cmd run test:gates` | 检查隐私、素材校验值与许可声明 |

v1.0.0 的界面测试在 Linux 无头 Chromium 中通过 129/130 项，未通过的是高帧率导入视频的限帧测试，改动前在同一环境也未通过。核心测试 69 项中，56 项通过，11 项仅限 Windows 而跳过，2 项隐私检查因测试账号名 `root` 误报，换用其他用户名后检查通过。另在 Windows 上用真实订阅测试了工坊：抽样录制 11 个场景、导入 9 个视频，全部通过。27 个网页壁纸都能渲染，其中 1 个自身按 5760 × 3240 绘制，只有约 3 帧/秒。

示例配置不含个人壁纸、工坊 ID、收藏和最近使用记录。运行后的图库与索引保存在本机。提交问题时，请先检查日志或截图里的用户名、路径和对话内容。

## 来源与许可

本分支于 2026-12-26 整理发布。原作 [Obsidian Prism](https://github.com/RMvdesi/obsidian-prism) 来自 RMvdesi，Codex 移植来自 [XiGuaOhh](https://github.com/XiGuaOhh/codex-prism)。本项目与 OpenAI、原作者及移植作者无官方关联。内置 Prism Spectrum 素材和面板中的赞助入口沿用上游，赞助对象为上游维护者。

[GPL-3.0-only](./LICENSE) · [修改与署名声明](./NOTICE) · [第三方声明](./THIRD_PARTY_NOTICES.md) · [上游中文说明](./README.zh-CN.md) · [Upstream English guide](./README.upstream.md)

**English** · Unofficial Windows fork of Codex Prism v0.3.9. Run `npm.cmd ci --ignore-scripts` and `npm.cmd run install:codex` with Node.js 22+. Launch **Codex (Prism)**, then open **Alt + Shift + P → Gallery → Workshop** for local Wallpaper Engine projects. Workshop import needs FFmpeg and FFprobe from WinGet, PATH, Scoop or Chocolatey. **Show less** returns an expanded project to five chats. The optional preset contains no personal media or library history.
