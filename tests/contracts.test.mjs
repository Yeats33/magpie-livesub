import assert from "node:assert/strict";
import { test } from "node:test";

import { createService, resolveGuiAsset } from "../backend/service.mjs";
import {
  gatewayBaseUrl,
  gatewayHttpUrl,
  gatewayRealtimeUrl,
  mergeConfig,
} from "../backend/config.mjs";
import { listModels } from "../backend/gateway.mjs";

function helperNdjson(message) {
  if (!message || typeof message !== "object" || Array.isArray(message)) {
    throw new TypeError("helper message must be an object");
  }
  if (typeof message.command !== "string" && typeof message.type !== "string") {
    throw new Error("helper message needs command or type");
  }
  for (const field of ["source", "translation", "message", "code", "pcm16"]) {
    if (message[field] !== undefined && typeof message[field] !== "string") {
      throw new Error(`${field} must be a string`);
    }
    if (typeof message[field] === "string" && /[\r\n]/.test(message[field])) {
      throw new Error(`${field} cannot contain a line break`);
    }
  }
  return `${JSON.stringify(message)}\n`;
}

function parseHelperNdjson(line) {
  if (typeof line !== "string" || !line || /[\r\n]/.test(line)) {
    throw new Error("one NDJSON record is required");
  }
  const value = JSON.parse(line);
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("NDJSON record must be an object");
  }
  return value;
}

test("classifies gateway models into transcription and chat translation", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    assert.match(String(input), /\/v1\/models\?kind=all$/);
    assert.equal(new Headers(init.headers).get("Authorization"), "Bearer magpie-magpie-livesub");
    return new Response(JSON.stringify({ data: [
      { id: "acme/audio-live", native_endpoints: ["/v1/realtime"], supported_endpoint_types: ["websocket"] },
      { id: "vendor/chat-translate", kind: "chat", native_endpoints: ["/v1/chat/completions"] },
      { id: "vendor/audio-upload", native_endpoints: ["/v1/audio/transcriptions"] },
      { id: "text-embedding-3-small", kind: "embedding" },
      { id: "image-generation-model", type: "image" },
      { id: "bge-reranker-v2", category: "rerank" },
      { id: "vendor/multimodal-chat", kind: "chat", capabilities: ["text", "image"] },
      "vendor/plain-chat-model",
    ] }), { headers: { "content-type": "application/json" } });
  };
  try {
    const result = await listModels(mergeConfig({ gatewayUrl: "http://gateway.test" }));
    assert.deepEqual(Object.keys(result).sort(), ["audioTranscription", "chat", "chatText", "models", "realtime", "text", "transcription", "translation"]);
    assert.deepEqual(result.models.map((model) => model.id), [
      "acme/audio-live",
      "vendor/chat-translate",
      "vendor/audio-upload",
      "vendor/multimodal-chat",
      "vendor/plain-chat-model",
    ]);
    for (const excluded of ["text-embedding-3-small", "image-generation-model", "bge-reranker-v2"]) {
      assert.equal(result.models.some((model) => model.id === excluded), false);
      assert.equal(result.translation.some((model) => model.id === excluded), false);
    }
    assert.deepEqual(result.transcription.map((model) => model.id), ["acme/audio-live", "vendor/audio-upload"]);
    assert.deepEqual(result.realtime.map((model) => model.id), ["acme/audio-live"]);
    assert.deepEqual(result.audioTranscription.map((model) => model.id), ["vendor/audio-upload"]);
    assert.deepEqual(result.translation.map((model) => model.id), ["vendor/chat-translate", "vendor/multimodal-chat", "vendor/plain-chat-model"]);
    assert.deepEqual(result.chat.map((model) => model.id), ["vendor/chat-translate", "vendor/multimodal-chat", "vendor/plain-chat-model"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("validates local loopback configuration and gateway URL", () => {
  const config = mergeConfig({
    host: "127.0.0.1",
    port: 39001,
    gatewayUrl: "https://gateway.test/base",
    translationModel: "vendor/chat-translate",
  });
  assert.equal(config.host, "127.0.0.1");
  assert.equal(config.port, 39001);
  assert.equal(gatewayBaseUrl(config), "https://gateway.test/base");
  assert.equal(gatewayHttpUrl(config, "/v1/models"), "https://gateway.test/v1/models");
  assert.match(gatewayRealtimeUrl(config, "vendor/acme-live"), /^wss:\/\/gateway\.test\/v1\/realtime\?model=vendor%2Facme-live$/);
  assert.throws(() => mergeConfig({ host: "0.0.0.0" }), /loopback/);
  assert.throws(() => mergeConfig({ gatewayUrl: "https://user:secret@gateway.test" }), /credentials/);
  assert.throws(() => mergeConfig({ gatewayUrl: "file:///tmp/gateway" }), /http\(s\)/);
  assert.throws(() => mergeConfig({ port: 0 }), /port/);
});

test("keeps the realtime transport model independent from the ASR model", () => {
  const config = mergeConfig({ transcriptionModel: "vendor/audio-live" });
  assert.equal(config.transcriptionModel, "vendor/audio-live");
  assert.equal(config.realtimeModel, "");
});

test("preserves helper NDJSON fields and rejects line-boundary violations", () => {
  const encoded = helperNdjson({
    type: "audio",
    sampleRate: 24000,
    channels: 1,
    pcm16: "AAECAw==",
  });
  assert.equal(encoded.endsWith("\n"), true);
  assert.deepEqual(parseHelperNdjson(encoded.trimEnd()), {
    type: "audio",
    sampleRate: 24000,
    channels: 1,
    pcm16: "AAECAw==",
  });
  assert.deepEqual(parseHelperNdjson(helperNdjson({ command: "subtitle", source: "Hello", translation: "你好" }).trim()), {
    command: "subtitle",
    source: "Hello",
    translation: "你好",
  });
  assert.throws(() => helperNdjson({ command: "stop", message: "bad\nline" }), /line break/);
  assert.throws(() => helperNdjson({ pcm16: "missing command" }), /command or type/);
  assert.throws(() => parseHelperNdjson('{"type":"status"}\n{"type":"stopped"}'), /one NDJSON/);
  assert.throws(() => parseHelperNdjson("[]"), /object/);
});

test("stopSession is idempotent without starting a helper or network socket", async () => {
  const service = createService({ gatewayUrl: "http://127.0.0.1:9" });
  await service.stopSession();
  await service.stopSession();
  assert.equal(service.running, false);
  await service.close();
  await service.close();
  assert.equal(service.running, false);
});

test("service URL helpers only construct URLs and do not fetch", () => {
  const config = mergeConfig({ gatewayUrl: "http://127.0.0.1:3425" });
  assert.equal(gatewayHttpUrl(config, "/v1/chat/completions"), "http://127.0.0.1:3425/v1/chat/completions");
  assert.equal(gatewayRealtimeUrl(config, "vendor/acme-live"), "ws://127.0.0.1:3425/v1/realtime?model=vendor%2Facme-live");
});

test("resolves the Magpie bootstrap target and service GUI assets", () => {
  assert.equal(resolveGuiAsset('/').filename, 'app.html');
  assert.equal(resolveGuiAsset('/ui').filename, 'app.html');
  assert.equal(resolveGuiAsset('/entry.html').filename, 'app.html');
  assert.equal(resolveGuiAsset('/gui/entry.html').filename, 'app.html');
  assert.equal(resolveGuiAsset('/app.js').contentType, 'text/javascript; charset=utf-8');
  assert.equal(resolveGuiAsset('/gui/style.css').filename, 'style.css');
  assert.equal(resolveGuiAsset('/missing.js'), null);
});

function contractModels({ realtime = true } = {}) {
  const transcription = realtime
    ? [{ id: "other-provider/live-caption", native_endpoints: ["/v1/realtime"], supported_endpoint_types: ["websocket"] }]
    : [{ id: "other-provider/batch-caption", native_endpoints: ["/v1/audio/transcriptions"], supported_endpoint_types: ["audio_transcription"] }];
  return {
    models: [
      ...transcription,
      { id: "other-provider/translate-chat", kind: "chat", native_endpoints: ["/v1/chat/completions"] }
    ].map((model) => ({
      ...model,
      kind: model.native_endpoints?.some((endpoint) => endpoint.includes("audio") || endpoint.includes("realtime")) ? "transcription" : "chat/text",
      endpointTypes: model.native_endpoints || [],
      supportsRealtime: model.native_endpoints?.some((endpoint) => endpoint.includes("realtime")) || false,
      supportsAudioTranscription: model.native_endpoints?.some((endpoint) => endpoint.includes("audio/transcriptions")) || false,
      supportsChatTranslation: model.id.endsWith("translate-chat")
    })),
    transcription,
    realtime: realtime ? [{ id: "other-provider/live-caption", supportsRealtime: true }] : [],
    audioTranscription: realtime ? [] : [{ id: "other-provider/batch-caption", supportsAudioTranscription: true }],
    translation: [{ id: "other-provider/translate-chat", kind: "chat/text", endpointTypes: ["/v1/chat/completions"], supportsChatTranslation: true }],
    chat: [{ id: "other-provider/translate-chat" }],
    text: [{ id: "other-provider/translate-chat" }],
    chatText: [{ id: "other-provider/translate-chat" }]
  };
}

function fakeHelper() {
  const commands = [];
  return {
    commands,
    async send(command) { commands.push(command); return true; },
    async stop() { commands.push({ command: "stop" }); }
  };
}

class FailingWebSocket {
  static instances = [];

  constructor() {
    this.readyState = 0;
    this.listeners = new Map();
    FailingWebSocket.instances.push(this);
    queueMicrotask(() => this.emit("error"));
  }

  addEventListener(type, listener) {
    const listeners = this.listeners.get(type) || [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  }

  emit(type, value = {}) {
    for (const listener of this.listeners.get(type) || []) listener(value);
  }

  close() { this.readyState = 3; }
}

test("overlay actions stay usable without a realtime model and are idempotent", async () => {
  const helper = fakeHelper();
  const service = createService({}, {
    startHelper: () => helper,
    listModels: async () => contractModels({ realtime: false })
  });
  await service.overlayAction("show");
  await service.overlayAction("show");
  await service.overlayAction("hide");
  await service.overlayAction("hide");
  await service.overlayAction("close");
  await service.overlayAction("close");
  await service.overlayAction("show");
  assert.deepEqual(helper.commands.map((command) => command.command), ["show", "show", "hide", "hide", "close", "close", "show"]);
  await assert.rejects(() => service.startSession({ translationModel: "other-provider/translate-chat" }), /no realtime WebSocket model/);
  await assert.rejects(() => service.startSession({
    transcriptionModel: "other-provider/batch-caption",
    translationModel: "other-provider/translate-chat"
  }), /only supports audio transcription/);
  await service.close();
});

test("realtime connection failure keeps capture and overlay alive, then stop remains idempotent", async () => {
  const helper = fakeHelper();
  const service = createService({ requestTimeoutMs: 1000 }, {
    startHelper: () => helper,
    listModels: async () => contractModels(),
    WebSocket: FailingWebSocket
  });
  const result = await service.startSession({
    transcriptionModel: "other-provider/live-caption",
    translationModel: "other-provider/translate-chat"
  });
  assert.equal(result.realtimeConnected, false);
  assert.match(result.error, /realtime connection failed/);
  assert.equal(service.running, true);
  assert.deepEqual(helper.commands.map((command) => command.command), ["start"]);
  await service.overlayAction("show");
  await service.overlayAction("hide");
  await service.overlayAction("close");
  await service.stopSession();
  await service.stopSession();
  assert.equal(service.running, false);
  assert.deepEqual(helper.commands.map((command) => command.command), ["start", "show", "hide", "close", "stop"]);
  await service.close();
});
