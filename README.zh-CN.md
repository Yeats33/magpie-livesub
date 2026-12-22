# magpie-livesub

[English](README.md) | 简体中文

面向 **在本机运行 Bun 的 macOS Magpie** 的实时双语字幕插件。这个仓库把 livesub 运行时放进一个 Magpie 插件边界中。系统音频采集、远程实时转写、远程文字翻译、原生悬浮字幕窗和 Magpie 配置页都属于同一个本机插件包。

![livesub 为英语语音显示中文字幕](docs/screenshot.png)

> **独立重构和归属说明**
>
> 本仓库是基于 [`nexustar/livesub` v0.7.0](https://github.com/nexustar/livesub/tree/v0.7.0) 的独立重构仓库。GitHub 不为本仓库建立 fork 网络关系，但保留上游链接、derived from 说明、`nexustar` 归属和 MIT 许可。原项目功能仍归属于上游项目。本仓库不声称得到上游作者认可、赞助或维护。

## 安装目标

请把这个插件安装到 **与 Bun 在同一台 Mac 上运行的本机 Magpie**。不要安装到 Netcup 生产 Magpie，不要复制到生产网关目录，也不要通过生产反向代理暴露它。插件读取本机 Magpie 网关目录，并把服务保持在本机回环地址。

本机一体化插件路径包含以下部件。

- 系统音频采集
- 远程实时语音转写
- 远程聊天模型文字翻译
- 原生悬浮字幕窗
- Magpie 配置页

默认路径不会下载本地 ASR 或翻译模型，也不要求在本仓库填写上游 API key。远程凭据由本机 Magpie 网关现有配置提供。网关实际调用某个服务时，仍然需要该服务所需的可用凭据。

插件使用 **实时 ASR + chat translation**。本机网关必须在 `/v1/models?kind=all` 的模型元数据中声明至少一个 realtime WebSocket endpoint。只有 `/v1/audio/transcriptions` 的模型会显示为分段音频能力，绝不会被发送到 WebSocket transport。页面保留网关返回的完整 provider/model ID。

安装步骤、Swift helper 构建、macOS 权限、隐私和已知限制见 [Magpie 插件说明](docs/magpie-plugin.md)。

## 安装到本机 Magpie

通过 Magpie 直接安装独立 GitHub 仓库。仓库保留基于上游项目的派生说明，但 GitHub 组织形式上不加入上游 fork network。

```bash
magpie plugin add github:Yeats33/magpie-livesub
```

需要固定已验收版本时，使用仓库/tag 格式。

```bash
magpie plugin add github:Yeats33/magpie-livesub#livesub-v4.2-20261222
```

当插件宿主需要环境变量覆盖时，再显式设置网关目录，避免插件误读其他 checkout 或生产路径。

```bash
cd /path/to/local/Magpie/gateway
export MAGPIE_GATEWAY_DIR="$PWD"
export LIVESUB_CONFIG_DIR="$MAGPIE_GATEWAY_DIR"

cd /path/to/installed/magpie-livesub
bun install
./native/build.sh
```

Magpie 会加载包的 `index.mjs` 入口，并让 Bun 服务监听 `127.0.0.1:37841`。插件页入口只负责跳转到服务的 `/ui`，完整页面和静态资源由服务提供。服务页允许被 Magpie 页面宿主加载，并同时提供 `/`、`/ui`、`/entry.html` 和 `/gui/entry.html`。打开 Magpie 提供的 LiveSub 页面，选择源语言、目标语言、远程 ASR 模型和 chat translation 模型。页面还提供 **复制本地链接** 和 **在浏览器打开**，用于打开本机服务页面。默认网关是 `http://127.0.0.1:3425`。两个服务都保持在回环地址。本插件不要使用 `--host 0.0.0.0`。

`bun install` 只安装 JavaScript 依赖，不会下载 ASR 或翻译模型。GitHub 包包含 Swift helper 源码和构建脚本，但不包含预编译的 macOS helper。请在运行 Magpie 的 Mac 上构建 `native/magpie-livesub-helper`。独立本机安装产生的 `bun.lock` 已加入忽略列表，仓库中的上游 `package-lock.json` 保持不变。

## 构建 Swift helper

`native/magpie-livesub-helper.swift` 提供原生系统音频和悬浮窗边界，目标是 macOS 13 或更新版本，并使用 ScreenCaptureKit 采集系统声音。请在运行 Magpie 的 Mac 上构建。

```bash
./native/build.sh
./native/magpie-livesub-helper
```

构建后在本机运行 helper 的自检命令或 `--help`。`tests/` 中的离线测试不会启动这个进程，也不会访问真实音频设备。

## macOS 权限

- helper 使用 ScreenCaptureKit 采集系统声音时需要 **屏幕录制** 权限。路径是 **系统设置 → 隐私与安全性 → 屏幕录制**。
- helper 不采集麦克风，也不需要 **麦克风** 权限。
- 只有某个 helper 构建使用辅助功能 API 控制其他窗口时才需要 **辅助功能** 权限。基础字幕窗不应默认依赖它。
- 字幕插件不需要 **摄像头** 权限。

拒绝权限后再修改设置，需要完全退出并重启 Magpie 和 helper。权限应授予真正启动 helper 的进程，例如 Magpie 或 Terminal。

## 启动和停止

1. 启动本机 Magpie。
2. 把 `MAGPIE_GATEWAY_DIR` 和 `LIVESUB_CONFIG_DIR` 设置为本机网关目录。
3. 打开 Magpie LiveSub 配置页，选择源语言、目标语言、ASR 模型和翻译模型。
4. 需要显示原生字幕窗时点击 **显示悬浮窗 / Pop up**。这个操作会在需要时启动 helper，可以早于模型发现或 realtime 连接执行。
5. 点击 **开始 / Start**。插件会启动音频采集并尝试所选 realtime WebSocket。连接失败时 helper 悬浮窗仍然保留，页面会保留错误状态。
6. 使用 **隐藏悬浮窗 / Hide** 隐藏窗口，使用 **关闭悬浮窗 / Close** 关闭窗口。两个操作都支持重复执行，之后仍可再次 Pop up。
7. 点击 **停止 / Stop**。插件会停止音频采集、realtime 转发和 helper 进程，页面服务继续可用。

点击 **开始** 前，先确认本机网关的模型列表包含可用的 realtime WebSocket 传输模型。插件从 `native_endpoints` 或 `supported_endpoint_types` 动态区分 realtime WebSocket、audio transcription 和 chat translation，并使用网关返回的完整模型 ID。如果当前网关没有 realtime WebSocket 模型，页面会明确提示，Start 也会返回清晰错误。`/v1/audio/transcriptions` 请求成功，不能证明 realtime WebSocket 链路可用。

模型目录会先在本地服务端过滤，再交给页面。转写下拉框只显示声明 realtime 或 audio transcription endpoint 的模型。翻译下拉框只显示 chat/text 模型。embedding、image、rerank、moderation 等与字幕无关的模型会被排除，页面显示的 ID 保留 provider 前缀。

停止操作以及 Pop up、Hide、Close 都必须幂等。重复点击不能再次结束已经关闭的 helper，也不能创建新的远程会话。配置页断开后，服务也应停止继续转发音频。

## 模型选择

首版模型路径是远程实时 ASR 加远程 chat translation。

- 选择本机 Magpie 网关可访问的远程 ASR 后端。
- 选择同一网关可访问的聊天模型作为翻译模型。
- 插件安装流程不选择本地 ASR 或本地翻译模型。
- 除非你明确要运行上游 livesub 独立模式，否则不要点击模型下载操作。
- `gemini-translate` 需要网关真实支持。下拉列表中出现它，不代表当前网关 endpoint 一定可用。

上游运行时仍保留 Qwen、Cohere、OpenAI Realtime、Gemini、DeepSeek、Claude、本地翻译和仅显示原文等选项。它们的功能归属和许可证沿用上游项目。Magpie 插件首版约定使用上面的远程组合。

## 上游运行时功能

原始 livesub 运行时可以为直播、视频和通话生成实时双语字幕。它可以采集浏览器标签页或麦克风，使用云端或本地语音识别，用云端模型或 Firefox 本地翻译模型翻译，并在浏览器页面或桌面悬浮窗中显示字幕。

为了开发和对比，上游兼容的独立模式仍可使用。它需要 Node.js 22.15 或更新版本，也可以下载本地模型或使用 API key。

```bash
npm install
npm run build
npm start
```

独立服务默认监听 `127.0.0.1:1222`。配置从工作目录的 `.env` 和 `livesub.toml` 读取，也可以使用 `LIVESUB_CONFIG_DIR`。模型存放在平台数据目录，或使用 `LIVESUB_DATA_DIR` 指定的位置。这些设置描述的是上游运行时，与本机 Magpie 插件的默认路径分开。

## 隐私

系统音频会从 Mac 发送到选择的远程 ASR 服务。ASR 文本随后会发送到选择的远程 chat translation 服务。发送敏感音频或文字前，请查看各服务的保留、训练和区域处理策略。

插件不会把音频上传到本仓库，也不会把 API key 发送给浏览器页面。服务应保持在回环地址，网关凭据不要提交到 Git。开启 `LIVESUB_TRACE` 后，trace 还会包含字幕事件和 PCM 音频。调试完成后请关闭它并删除 trace 文件。

## 已知限制

- Swift helper 已包含在 `native/` 中，但必须在 macOS 13 或更新版本上编译。Linux CI 无法链接 AppKit 或 ScreenCaptureKit。
- GitHub 包不附带预编译 helper，因为 helper 依赖 macOS 系统框架。要在目标 Mac 上先执行 `./native/build.sh`，再进行真实采集。
- 当前网关实时翻译 endpoint 未假定可用，首版路线是实时 ASR 加 chat translation。
- 实时启动路径要求本机网关动态发现 WebSocket realtime 模型。只有 `/v1/audio/transcriptions` 分段上传接口的网关，需要额外适配器才能运行这条流式实现，但原生悬浮窗仍可用 Pop up、Hide、Close 管理。
- 远程服务的延迟、限流、费用和区域可用性由本机网关配置的服务决定。
- ScreenCaptureKit 采集受 macOS 版本和系统权限影响。
- 服务商故障可能导致原文仍然显示，但译文停止更新。
- 上游独立模式保留原有 Node.js、模型下载和 API key 工作流。这些流程不是本机 Magpie 插件的默认安装路径。

## 更新和回滚

确认新 tag 或 commit 后，可以从 GitHub 源更新。

```bash
magpie plugin add github:Yeats33/magpie-livesub#livesub-v4.2-20261222
```

回滚时先停止插件，再使用 `github:owner/repo#tag-or-commit` 格式安装上一个已知可用的 tag 或 commit，然后重载 Magpie。

```bash
magpie plugin rm github:Yeats33/magpie-livesub
magpie plugin add github:Yeats33/magpie-livesub#<previous-tag-or-commit>
```

## 离线测试

测试是无依赖的 contract tests。它们不连接网络，不加载服务商 SDK，也不启动 Swift helper。覆盖 endpoint 能力分类、本机部署配置、NDJSON 字段边界、realtime 失败时悬浮窗生命周期、Start/Stop 与悬浮窗操作幂等和服务 URL 校验。

```bash
node --test tests/*.test.mjs
# 或
bun test tests/contracts.test.mjs
```

## 许可证和归属

MIT。上游项目是 [`nexustar/livesub`](https://github.com/nexustar/livesub)，版本为 0.7.0。本仓库保留上游作者姓名和原项目归属，并明确声明这是独立仓库，不声称得到上游批准。
