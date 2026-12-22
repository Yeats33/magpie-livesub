# magpie-livesub

English | [简体中文](README.zh-CN.md)

Real-time bilingual captions for a **local macOS Magpie installation running Bun**. This repository packages the livesub runtime for an all-in-one Magpie plugin boundary. System audio capture, remote real-time transcription, remote text translation, the native floating caption window, and the Magpie configuration page belong to one local plugin package.

![livesub showing English speech with Chinese captions](docs/screenshot.png)

> **Independent refactor and attribution**
>
> This is an independent refactor derived from [`nexustar/livesub` v0.7.0](https://github.com/nexustar/livesub/tree/v0.7.0). GitHub does not create a fork-network relationship for this repository. The upstream link, derived-from statement, `nexustar` attribution, and MIT license are retained. The original livesub features remain attributed to the upstream project. This repository is not endorsed by, sponsored by, or maintained by the upstream author.

## Deployment target

Install this plugin on **Mac Magpie running on the same machine as Bun**. Do not install it in Netcup production Magpie, copy it into a production gateway directory, or expose it through a production reverse proxy. The plugin reads the local Magpie gateway directory and keeps its service on the local loopback interface.

The complete local plugin path contains the following parts.

- System audio capture
- Remote real-time speech recognition
- Remote chat-based text translation
- Native floating caption window
- Magpie configuration page

The default path does not download local ASR or translation models. It does not require an upstream API key to be entered into this repository. Remote credentials come from the existing local Magpie gateway configuration. A service still needs usable credentials wherever that gateway requires them.

The first release uses **real-time ASR plus chat translation**. The current gateway real-time translation endpoint is not assumed to be available, so an endpoint that emits both streams is not a startup prerequisite. The selected local gateway must still expose a compatible WebSocket realtime transport model, currently `openai/gpt-realtime`. A batch `/v1/audio/transcriptions` endpoint cannot replace that WebSocket session.

See [the Magpie plugin guide](docs/magpie-plugin.md) for the install procedure, Swift helper build, macOS permissions, privacy details, and known limitations.

## Install on local Magpie

Install the independently hosted GitHub package directly through Magpie. The repository is derived from the upstream project, while its GitHub repository is intentionally not in the upstream fork network.

```bash
magpie plugin add github:Yeats33/magpie-livesub
```

To pin the tested release, use the repository/tag form.

```bash
magpie plugin add github:Yeats33/magpie-livesub#livesub-v4.2-20261222
```

Set the gateway directory explicitly when the plugin host needs an environment override, so it cannot accidentally read a different checkout or a production path.

```bash
cd /path/to/local/Magpie/gateway
export MAGPIE_GATEWAY_DIR="$PWD"
export LIVESUB_CONFIG_DIR="$MAGPIE_GATEWAY_DIR"

cd /path/to/installed/magpie-livesub
bun install
./native/build.sh
```

Magpie loads the package `index.mjs` entry and starts the Bun service on `127.0.0.1:37841`. Its page entry is a small bootstrap that navigates to the service's `/ui` page, which serves the complete UI and static assets. The service page is frame-safe for Magpie's page host and exposes the same page at `/`, `/ui`, `/entry.html`, and `/gui/entry.html`. Open the LiveSub page that Magpie provides, then select the source language, target language, remote ASR model, and chat translation model. The page includes **Copy local link** and **Open in browser** actions for the local service page. The default gateway is `http://127.0.0.1:3425`. Keep both services on loopback. Do not use `--host 0.0.0.0` for this plugin.

`bun install` installs JavaScript dependencies. It does not download ASR or translation models. The GitHub package contains the Swift helper source and build script, but does not contain a precompiled macOS helper. Build `native/magpie-livesub-helper` on the Mac that will run Magpie. `bun.lock` is ignored for this independent local install because the repository keeps its upstream `package-lock.json` unchanged.

## Swift helper

The native system-audio and floating-window boundary is provided by `native/magpie-livesub-helper.swift`. It targets macOS 13 or newer and uses ScreenCaptureKit for system audio. Build it on the Mac that will run Magpie.

```bash
./native/build.sh
./native/magpie-livesub-helper
```

Run the helper's local self-check or `--help` command once after building. The offline tests under `tests/` do not start this process and do not access a real audio device.

## macOS permissions

- **Screen Recording** is required when the helper uses ScreenCaptureKit for system audio. Grant it under **System Settings → Privacy & Security → Screen Recording**.
- The helper does not capture microphone input and does not require **Microphone** permission.
- **Accessibility** is needed only if a helper build uses Accessibility APIs to control another window. The basic caption window should not require it.
- **Camera** is not required by the caption plugin.

After changing a denied permission, fully restart Magpie and the helper. Grant permissions to the process that actually starts the helper, such as Magpie or Terminal.

## Start and stop

1. Start local Magpie.
2. Set `MAGPIE_GATEWAY_DIR` and `LIVESUB_CONFIG_DIR` to the local gateway directory.
3. Enable the package through the Magpie plugin loader.
4. Open the Magpie LiveSub configuration page and choose the source language, target language, ASR model, and translation model.
5. Press **Start** in the page. The plugin starts the native helper and remote realtime ASR session, then places the floating caption window over the video.
6. Press **Stop** in the page. The plugin stops the helper and remote session before Magpie unloads the plugin.

Before pressing **Start**, confirm that the local gateway's model list contains a compatible realtime transport model. If the gateway returns `404` for `openai/gpt-realtime`, enable a compatible local provider or choose the transport model supported by that gateway. Do not treat a successful `/v1/audio/transcriptions` request as proof that the realtime WebSocket path is available.

The model directory is filtered before it reaches the page. The transcription selector receives only models classified as transcription, audio, speech, ASR, realtime, or Whisper models. The translation selector receives chat/text models. Embedding, image, reranking, moderation, and other non-caption models are removed by the local service, so the page does not load the complete raw `/v1/models?kind=all` response into the browser.

Stop is idempotent. Repeating the stop action must not terminate an already closed helper a second time or create another remote session. A disconnected configuration page must also stop further audio forwarding.

## Model selection

The first-release model path is remote real-time ASR plus remote chat translation.

- Choose a remote ASR backend available through the local Magpie gateway.
- Choose a chat model available through the same gateway for translation.
- Do not select local ASR or local translation as part of the plugin installation.
- Do not press a model-download action unless you deliberately want the upstream standalone livesub mode.
- `gemini-translate` requires a working gateway integration. Its presence in a model list does not prove that the current gateway endpoint is available.

The upstream runtime still includes Qwen, Cohere, OpenAI Realtime, Gemini, DeepSeek, Claude, local translation, and transcript-only choices. Their feature ownership and licensing remain with the upstream project. The Magpie plugin's default contract uses the remote combination above.

## Upstream runtime capabilities

The original livesub runtime provides real-time bilingual captions for livestreams, videos, and calls. It can capture a browser tab or microphone, use cloud or local speech recognition, translate with cloud models or Firefox's local translation models, and show captions in a browser page or a desktop floating window.

Standalone upstream-compatible mode remains available for development and comparison. It uses Node.js 22.15 or newer and may download local models or use API keys.

```bash
npm install
npm run build
npm start
```

The standalone server listens on `127.0.0.1:1222` by default. Configuration is read from `.env` and `livesub.toml` in the working directory, or from `LIVESUB_CONFIG_DIR`. Models are stored in the platform data directory, or `LIVESUB_DATA_DIR` when set. These settings describe the upstream runtime and are separate from the local Magpie plugin's default path.

## Privacy

System audio is sent from the Mac to the selected remote ASR service. The resulting text is sent to the selected remote chat translation service. Check each provider's retention, training, and regional-processing policies before sending sensitive audio or text.

The plugin does not upload audio to this repository and does not send API keys to the browser page. Keep the service on loopback and never commit gateway credentials. When `LIVESUB_TRACE` is enabled, the trace also contains caption events and PCM audio. Disable it and delete trace files after debugging.

## Known limitations

- The Swift helper is included in `native/`, but it must be compiled on macOS 13 or newer. Linux CI cannot link AppKit or ScreenCaptureKit.
- The GitHub package does not ship a compiled helper because the helper links macOS frameworks. Run `./native/build.sh` on the target Mac before starting a real capture session.
- The current gateway real-time translation endpoint is not assumed to work. The first release uses real-time ASR plus chat translation.
- The realtime start path requires the local gateway to expose the configured WebSocket transport model. A gateway that only exposes `/v1/audio/transcriptions` cannot run this streaming implementation without an additional adapter.
- Remote service latency, rate limits, costs, and regional availability come from the local gateway configuration.
- ScreenCaptureKit capture depends on the macOS version and granted permissions.
- A provider outage can leave the transcript visible while translation updates stop.
- The standalone upstream mode retains its original Node.js, model-download, and API-key workflows. Those workflows are not the default local Magpie installation path.

## Update and rollback

Update from the GitHub source after reviewing the new tag or commit.

```bash
magpie plugin add github:Yeats33/magpie-livesub#livesub-v4.2-20261222
```

To roll back, stop the plugin and install the previous known-good tag or commit with the `github:owner/repo#tag-or-commit` form, then reload Magpie.

```bash
magpie plugin rm github:Yeats33/magpie-livesub
magpie plugin add github:Yeats33/magpie-livesub#<previous-tag-or-commit>
```

## Offline tests

Tests are dependency-free contract tests. They do not connect to a network, load a provider SDK, or start a Swift helper. They cover model classification, local deployment configuration, NDJSON field boundaries, idempotent stop, and service URL validation.

```bash
node --test tests/*.test.mjs
# or
bun test tests/contracts.test.mjs
```

## License and attribution

MIT. The upstream project is [`nexustar/livesub`](https://github.com/nexustar/livesub), version 0.7.0. The upstream author's name and the original project attribution are retained here. This independent repository does not claim upstream approval.
