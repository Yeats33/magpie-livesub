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
      { id: "gpt-live-transcribe", capabilities: ["audio", "transcription"] },
      { id: "gpt-4o-mini", kind: "chat" },
      { id: "text-embedding-3-small", kind: "embedding" },
      { id: "image-generation-model", type: "image" },
      { id: "bge-reranker-v2", category: "rerank" },
      { id: "multimodal-chat", kind: "chat", capabilities: ["text", "image"] },
      "plain-chat-model",
    ] }), { headers: { "content-type": "application/json" } });
  };
  try {
    const result = await listModels(mergeConfig({ gatewayUrl: "http://gateway.test" }));
    assert.deepEqual(Object.keys(result).sort(), ["chat", "chatText", "models", "text", "transcription", "translation"]);
    assert.deepEqual(result.models.map((model) => model.id), [
      "gpt-live-transcribe",
      "gpt-4o-mini",
      "multimodal-chat",
      "plain-chat-model",
    ]);
    for (const excluded of ["text-embedding-3-small", "image-generation-model", "bge-reranker-v2"]) {
      assert.equal(result.models.some((model) => model.id === excluded), false);
      assert.equal(result.translation.some((model) => model.id === excluded), false);
    }
    assert.deepEqual(result.transcription.map((model) => model.id), ["gpt-live-transcribe"]);
    assert.deepEqual(result.translation.map((model) => model.id), ["gpt-4o-mini", "multimodal-chat", "plain-chat-model"]);
    assert.deepEqual(result.chat.map((model) => model.id), ["gpt-4o-mini", "multimodal-chat", "plain-chat-model"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("validates local loopback configuration and gateway URL", () => {
  const config = mergeConfig({
    host: "127.0.0.1",
    port: 39001,
    gatewayUrl: "https://gateway.test/base",
    translationModel: "gpt-4o-mini",
  });
  assert.equal(config.host, "127.0.0.1");
  assert.equal(config.port, 39001);
  assert.equal(gatewayBaseUrl(config), "https://gateway.test/base");
  assert.equal(gatewayHttpUrl(config, "/v1/models"), "https://gateway.test/v1/models");
  assert.match(gatewayRealtimeUrl(config, "gpt-live-transcribe"), /^wss:\/\/gateway\.test\/v1\/realtime\?model=gpt-live-transcribe$/);
  assert.throws(() => mergeConfig({ host: "0.0.0.0" }), /loopback/);
  assert.throws(() => mergeConfig({ gatewayUrl: "https://user:secret@gateway.test" }), /credentials/);
  assert.throws(() => mergeConfig({ gatewayUrl: "file:///tmp/gateway" }), /http\(s\)/);
  assert.throws(() => mergeConfig({ port: 0 }), /port/);
});

test("keeps the realtime transport model independent from the ASR model", () => {
  const config = mergeConfig({ transcriptionModel: "gpt-realtime-whisper" });
  assert.equal(config.transcriptionModel, "gpt-realtime-whisper");
  assert.equal(config.realtimeModel, "openai/gpt-realtime");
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
  assert.equal(gatewayRealtimeUrl(config, "openai/gpt-realtime"), "ws://127.0.0.1:3425/v1/realtime?model=openai%2Fgpt-realtime");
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
