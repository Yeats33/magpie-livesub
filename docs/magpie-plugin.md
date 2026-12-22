# Magpie 本机插件说明

这份说明定义本仓库在 Magpie 中的部署边界和首版运行契约。部署目标是 **macOS 本机上的 Magpie + Bun**。请不要把插件复制、安装或启动到 Netcup 生产 Magpie，也不要让本机插件指向 Netcup 的生产网关目录。

## 仓库来源

本仓库是基于 [`nexustar/livesub` v0.7.0](https://github.com/nexustar/livesub/tree/v0.7.0) 的独立重构仓库。GitHub 上不建立 fork network 关系，但保留 derived-from 说明、上游链接、`nexustar` 归属和 MIT 许可。原项目的实时双语字幕、ASR 后端、翻译后端、浏览器字幕页、桌面悬浮窗和模型管理功能归属于原项目，本仓库没有得到上游作者认可或背书。

## 一体化边界

插件包把以下部件放在一个本机安装单元中，并从本机 Magpie 网关目录读取配置。

- 系统音频采集
- 远程实时语音转写
- 远程文字翻译
- 原生悬浮字幕窗
- Magpie 配置页

默认路径不下载本地 ASR 或翻译模型，也不要求在本仓库填写上游 API key。远程服务所需的凭据应由本机 Magpie 网关的既有配置提供。插件只读取网关目录，不写入 Netcup 生产目录。

插件使用 **实时 ASR + chat translation**。本机网关必须在模型元数据的 `native_endpoints` 或 `supported_endpoint_types` 中声明 realtime WebSocket endpoint。只有 `/v1/audio/transcriptions` 的模型会显示为分段音频能力，绝不会交给 WebSocket transport。页面和服务端都保留网关返回的完整 provider/model ID。

## 安装

通过 Magpie 直接安装独立 GitHub 仓库。仓库是基于上游 `nexustar/livesub` 的派生实现，GitHub 上不加入上游 fork network。

```bash
magpie plugin add github:Yeats33/magpie-livesub
```

固定已验收版本时使用仓库/tag 格式。

```bash
magpie plugin add github:Yeats33/magpie-livesub#livesub-v4.2-20261222
```

插件宿主需要环境变量覆盖时，再确认运行位置是本机 Magpie 的插件目录，并把网关目录显式传给进程，避免从错误的工作目录读取配置。

```bash
cd /path/to/local/Magpie/gateway
export MAGPIE_GATEWAY_DIR="$PWD"
export LIVESUB_CONFIG_DIR="$MAGPIE_GATEWAY_DIR"

cd /path/to/installed/magpie-livesub
bun install
./native/build.sh
```

`MAGPIE_GATEWAY_DIR` 必须是本机路径。安装前请检查它没有指向 SSH 挂载、Netcup 主机或生产环境共享目录。`bun install` 只安装本地开发所需依赖，不会下载 ASR 或翻译模型。GitHub 包不会携带预编译的 Swift helper。因为 helper 链接 ScreenCaptureKit 和 AppKit，必须在目标 Mac 上执行 `./native/build.sh`。

Magpie 读取 `index.mjs` 的 `server` 入口，并在 `127.0.0.1:37841` 启动 Bun 服务。`gui/entry.html` 是 Magpie bootstrap，负责跳转到服务的 `/ui`。服务同时提供 `/`、`/ui`、`/entry.html`、`/gui/entry.html` 以及对应的静态资源，页面响应允许 Magpie iframe 宿主加载，并使用同一回环 origin 访问 API 和 WebSocket。配置页还提供复制本地链接和在浏览器打开按钮。插件默认访问 `http://127.0.0.1:3425` 的本机 Magpie 网关。打开 Magpie 配置页后选择音频来源、源语言、目标语言、远程 ASR 和 chat translation 模型。不要使用 `--host 0.0.0.0`，也不要从生产网关反向代理到这个本机服务。

## 构建 Swift helper

系统音频采集和原生悬浮窗需要随插件包提供的 Swift helper。当前仓库的 `native/magpie-livesub-helper.swift` 已提供该 helper 源文件。它只支持 macOS 13 或更新版本，并使用 ScreenCaptureKit 采集系统音频。

```bash
./native/build.sh
./native/magpie-livesub-helper
```

构建也可以直接运行 `./native/build.sh`。构建后在本机运行一次 helper 的 `start`/`stop` 协议自检，确认它能启动并退出。测试阶段禁止连接真实音频设备，使用 `tests/` 中的离线 contract tests 验证边界。

## macOS 权限

- **Screen Recording**。helper 使用 ScreenCaptureKit 采集系统声音时需要此权限。macOS 的系统设置路径是 **System Settings → Privacy & Security → Screen Recording**。
- helper 不采集麦克风，也不需要 **麦克风** 权限。
- **Accessibility**。只有 helper 明确使用辅助功能 API 控制其他窗口时才需要。基础字幕窗不应以此权限为默认前提。
- **Camera**。字幕插件不需要摄像头权限。

首次拒绝权限后，需要在系统设置中手动打开，再完全退出并重启 Magpie 及 helper。权限授予给实际启动进程的应用或终端，不要只授予源码编辑器。

## 启动和停止

1. 启动本机 Magpie。
2. 在本机插件目录设置 `MAGPIE_GATEWAY_DIR` 和 `LIVESUB_CONFIG_DIR`。
3. 通过 Magpie 插件加载器启用这个包。
4. 在 Magpie 配置页确认源语言、目标语言、远程 ASR 和 chat translation 的选择。
5. 点击 **显示悬浮窗 / Pop up**。这个操作会在需要时启动 helper，可以早于模型发现或 realtime 连接执行。
6. 点击 **开始 / Start**。插件会启动音频采集并尝试所选 realtime WebSocket。连接失败时 helper 悬浮窗仍然保留，页面会保留错误状态。
7. 使用 **隐藏悬浮窗 / Hide** 或 **关闭悬浮窗 / Close** 管理窗口。两个操作都支持重复执行，Close 后仍可再次 Pop up。
8. 点击 **停止 / Stop**。插件会停止音频采集、realtime 转发和 helper 进程，页面服务继续可用。

点击 **开始** 前必须确认本机网关动态发现了 WebSocket realtime 传输模型。服务端从 `/v1/models?kind=all` 读取完整模型 ID，并依据 `native_endpoints` 或 `supported_endpoint_types` 区分 realtime WebSocket、audio transcription 和 chat translation。没有 realtime WebSocket 模型时，页面会明确提示，Start 返回清晰错误。仅有 `/v1/audio/transcriptions` 分段上传接口时，不能直接替代当前实时 WebSocket 实现。

Stop、Pop up、Hide 和 Close 都可以重复执行。重复操作必须保持成功返回，不得再次结束已经关闭的 helper，也不得创建新的远程会话。浏览器或配置页断开时，服务应停止继续推送音频。

## 模型选择

首版的默认组合是远程实时 ASR 加远程 chat translation。模型选择遵循以下规则。

- ASR 选择一个本机网关可访问的远程实时转写服务。
- 翻译选择一个本机网关可访问的聊天模型。
- 不选择 `local` ASR 或本地翻译模型作为安装步骤。
- 不点击上游模型下载按钮，除非你明确要运行上游 livesub 的独立本地模式。
- `gemini-translate` 需要真实的网关支持和可用凭据，不能因为下拉框存在就假定 endpoint 一定可用。

上游 runtime 仍保留 Qwen、Cohere、OpenAI Realtime、Gemini、DeepSeek、Claude、本地翻译和无翻译选项。它们的归属和许可沿用上游项目，Magpie 插件首版只规定上述远程组合。

服务端会先把网关模型目录分成两组再返回给页面。转写组只保留 transcription、audio、speech、ASR、realtime 或 Whisper 特征的模型。翻译组只保留 chat/text 模型。embedding、image、rerank、moderation 等模型不会进入页面下拉框。这避免把完整的 `/v1/models?kind=all` 响应直接交给浏览器，也让没有可用 ASR 或 chat 模型时页面明确显示缺失组。

## 隐私

系统音频会离开本机并发送给你选择的远程 ASR 服务。ASR 文本随后会发送给选择的远程 chat translation 服务。请按这些服务各自的保留、训练和区域策略评估内容是否适合使用。插件默认不把音频上传到本仓库，也不把 API key 发送给浏览器页面。

默认只接受本机回环连接。不要打开公网监听，也不要把含有 key 的配置文件提交到 Git。开启 `LIVESUB_TRACE` 会额外记录字幕事件和 PCM 音频，调试完成后应立即关闭并删除 trace 文件。

## 已知限制

- Swift helper 已包含在 `native/`，但只能在 macOS 13 或更新版本编译，Linux CI 无法链接 AppKit 或 ScreenCaptureKit。
- GitHub 包不附带预编译 helper，因为 helper 依赖 macOS 系统框架。要在目标 Mac 上先执行 `./native/build.sh`，再进行真实采集。
- 当前网关实时翻译 endpoint 未假定可用，首版路线是实时 ASR 加 chat translation。
- 实时启动依赖本机网关动态发现的兼容 WebSocket realtime 模型。分段上传接口不能直接接替流式音频会话，但原生悬浮窗仍可用 Pop up、Hide、Close 管理。
- 远程 ASR 和翻译的延迟、可用区域、限流和费用由网关配置的服务决定。
- ScreenCaptureKit 的系统音频采集受 macOS 版本和系统权限影响。
- 翻译服务不可用时，字幕可以保留原文，但不能保证实时译文继续更新。
- 上游 livesub 的独立命令行和桌面模式仍可使用其原有 Node.js、模型下载和 API key 配置。那条路径不属于本机 Magpie 插件的默认安装流程。

## 更新和回滚

更新时固定到已审阅的 tag 或 commit。

```bash
magpie plugin add github:Yeats33/magpie-livesub#livesub-v4.2-20261222
```

回滚时停止插件，移除当前 GitHub 安装，再使用 `github:owner/repo#tag-or-commit` 安装上一个已知可用的 tag 或 commit，最后重载 Magpie。

```bash
magpie plugin rm github:Yeats33/magpie-livesub
magpie plugin add github:Yeats33/magpie-livesub#<previous-tag-or-commit>
```

## 离线测试

测试不连接网络，不启动真实 Swift helper，也不加载远程 SDK。测试文件在 `tests/`，覆盖 endpoint 能力分类、配置校验、NDJSON 字段边界、realtime 失败时悬浮窗生命周期、Start/Stop 与悬浮窗操作幂等和服务 URL。

```bash
node --test tests/*.test.mjs
# 或
bun test tests/contracts.test.mjs
```
