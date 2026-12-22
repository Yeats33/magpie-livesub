# macOS native helper

`magpie-livesub-helper` is a small macOS 13+ Apple Silicon process for system-audio capture and a subtitle overlay. It uses ScreenCaptureKit to capture audio from the current on-screen display. It does not open the microphone and does not download or load speech or translation models.

## Build and run

Build on an Apple Silicon Mac with Xcode or the Xcode Command Line Tools installed.

```sh
./native/build.sh
./native/magpie-livesub-helper
```

The build script rejects non-macOS hosts and requires a macOS 13 or newer SDK. Set `ARCH` to another supported architecture only when producing a separate build, for example `ARCH=x86_64`, although this helper is intended for Apple Silicon.

## Permissions

The first `start` command asks ScreenCaptureKit for the available displays. macOS may show a Screen Recording permission prompt. The user can grant it in System Settings under Privacy & Security, then restart the helper. System audio is provided by the same ScreenCaptureKit permission. The helper reports `permission_check`, `starting`, `running`, and `error` status objects on stdout, including `screenRecording` and `systemAudio` fields when known.

The helper never requests microphone input. It does not require Electron, an API key, or a model download.

## NDJSON protocol

Commands are one JSON object per line on stdin. The command field may be `start`, `subtitle`, `show`, `hide`, or `stop`.

```json
{"command":"start","sampleRate":24000,"channels":1,"targetLanguage":"zh-Hans"}
{"command":"subtitle","source":"Hello","translation":"你好"}
{"command":"hide"}
{"command":"show"}
{"command":"stop"}
```

The capture output is one JSON object per line on stdout.

- `ready` confirms 24,000 Hz, one-channel output.
- `status` reports lifecycle and permission state.
- `audio` contains `sampleRate: 24000`, `channels: 1`, and a base64 `pcm16` field with signed little-endian PCM16 bytes suitable for OpenAI Realtime `input_audio_buffer.append`.
- `error` contains a human-readable `message` and a stable `code` where available.

The overlay is a transparent, always-on-top, draggable window. It shows source text and translation text from `subtitle`, has a hide/minimize button, and closes the helper through its close button. EOF on stdin, SIGINT, SIGTERM, or closing the window stops the ScreenCaptureKit stream and releases the window before exit.

## Mac test limitations

The helper has to be tested on a real macOS 13+ host because Linux cannot link AppKit or ScreenCaptureKit. Display and audio availability follows macOS session state. A headless login, a locked display, revoked Screen Recording permission, or an active display switch can make `SCShareableContent` fail or leave the stream without audio. The code reports those failures as NDJSON errors, but the permission prompt itself is controlled by macOS.

ScreenCaptureKit can deliver device-specific linear PCM layouts. The helper first uses `AVAudioConverter` and keeps a conservative float/int fallback for common layouts. If macOS provides an unsupported compressed or unusual format, it reports `audio_conversion_failed` and continues waiting for later buffers.
