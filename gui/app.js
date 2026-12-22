/* Magpie plugin UI. All requests stay on the local service origin. */
const ENDPOINTS = Object.freeze({
  models: "/models",
  config: "/config",
  start: "/start",
  stop: "/stop",
  events: "/events",
  websocket: "/ws",
});

const $ = (id) => document.getElementById(id);
const elements = {
  form: $("settings-form"),
  refresh: $("refresh-models"),
  start: $("start-button"),
  stop: $("stop-button"),
  sourceLanguage: $("source-language"),
  targetLanguage: $("target-language"),
  transcriptionModel: $("transcription-model"),
  translationModel: $("translation-model"),
  modelHelp: $("model-help"),
  statusPill: $("status-pill"),
  statusText: $("status-text"),
  audioIndicator: $("audio-indicator"),
  audioText: $("audio-text"),
  sourceText: $("source-text"),
  translationText: $("translation-text"),
  errorBox: $("error-box"),
  errorText: $("error-text"),
};

const state = {
  running: false,
  busy: false,
  modelsLoaded: false,
  eventConnection: null,
  eventConnectionType: "",
  reconnectTimer: 0,
  source: "",
  translation: "",
  error: "",
  audio: false,
  lastEventAt: 0,
};

function setText(element, text, empty = false) {
  element.textContent = text;
  element.classList.toggle("empty", empty);
}

function setStatus(kind, zh, en) {
  elements.statusPill.className = `status-pill ${kind}`;
  elements.statusText.textContent = `${zh} · ${en}`;
}

function showError(message) {
  state.error = message ? String(message) : "";
  elements.errorBox.hidden = !state.error;
  elements.errorText.textContent = state.error;
  if (state.error) setStatus("error", "发生错误", "Error");
}

function updateAudio(hasAudio, label) {
  state.audio = Boolean(hasAudio);
  elements.audioIndicator.classList.toggle("available", state.audio);
  elements.audioIndicator.classList.toggle("unavailable", !state.audio);
  elements.audioText.textContent = state.audio
    ? (label || "有音频输入 · Audio input detected")
    : (label || "无音频输入 · No audio input");
}

function updateControls() {
  const locked = state.running || state.busy;
  elements.start.disabled = state.busy || state.running || !state.modelsLoaded;
  elements.stop.disabled = state.busy || !state.running;
  elements.refresh.disabled = state.busy;
  elements.sourceLanguage.disabled = locked;
  elements.targetLanguage.disabled = locked;
  elements.transcriptionModel.disabled = locked;
  elements.translationModel.disabled = locked || !state.modelsLoaded;
}

function clearMonitor() {
  state.source = "";
  state.translation = "";
  state.error = "";
  state.audio = false;
  setText(elements.sourceText, "等待开始… · Waiting to start…", true);
  setText(elements.translationText, "等待翻译… · Waiting for translation…", true);
  elements.errorBox.hidden = true;
  elements.errorText.textContent = "";
  updateAudio(false);
  setStatus("idle", "未运行", "Idle");
}

function jsonHeaders() {
  return { Accept: "application/json", "Content-Type": "application/json" };
}

async function requestJson(path, options = {}) {
  const response = await fetch(path, {
    cache: "no-store",
    credentials: "same-origin",
    ...options,
    headers: { Accept: "application/json", ...(options.body ? { "Content-Type": "application/json" } : {}), ...(options.headers || {}) },
  });
  const contentType = response.headers.get("content-type") || "";
  const body = contentType.includes("json") ? await response.json() : await response.text();
  if (!response.ok) {
    const message = body && typeof body === "object" ? (body.error || body.message) : body;
    throw new Error(message || `Request failed (${response.status})`);
  }
  return body;
}

function modelName(model) {
  if (typeof model === "string") return model;
  if (!model || typeof model !== "object") return "";
  return String(model.id ?? model.name ?? model.model ?? model.value ?? "").trim();
}

function modelReady(model) {
  if (!model || typeof model !== "object") return true;
  if (model.ready === false || model.available === false) return false;
  if (typeof model.state === "string") return ["ready", "available", "installed", "loaded"].includes(model.state.toLowerCase());
  return true;
}

function flattenTranslationModels(payload) {
  let candidates = payload;
  if (payload && typeof payload === "object" && !Array.isArray(payload)) {
    candidates = payload.translation ?? payload.translations ?? payload.translate ?? payload.models ?? payload.data ?? [];
  }
  if (!Array.isArray(candidates)) candidates = [];
  const values = [];
  for (const candidate of candidates) {
    if (candidate && typeof candidate === "object" && Array.isArray(candidate.models)) {
      values.push(...candidate.models.map((item) => ({ item, fallbackLabel: candidate.label || candidate.id })));
    } else {
      values.push({ item: candidate, fallbackLabel: "" });
    }
  }
  const seen = new Set();
  return values.flatMap(({ item, fallbackLabel }) => {
    if (item && typeof item === "object") {
      const family = String(item.type ?? item.kind ?? item.category ?? "").toLowerCase();
      if (["asr", "transcription", "speech-to-text", "speech_to_text"].includes(family)) return [];
    }
    const id = modelName(item);
    if (["gpt-live-transcribe", "gpt-realtime-whisper"].includes(id)) return [];
    if (!id || seen.has(id)) return [];
    seen.add(id);
    return [{ id, label: typeof item === "object" && item.label ? String(item.label) : (fallbackLabel ? `${fallbackLabel} / ${id}` : id), ready: modelReady(item) }];
  });
}

function chooseOption(select, value) {
  if (!value) return;
  const option = [...select.options].find((item) => item.value === value);
  if (option) select.value = value;
}

function applyConfig(config) {
  if (!config || typeof config !== "object") return;
  if (config.config && typeof config.config === "object") config = config.config;
  const source = config.sourceLanguage ?? config.source_lang ?? config.source;
  const target = config.targetLanguage ?? config.target_lang ?? config.target;
  const transcription = config.transcriptionModel ?? config.transcription_model ?? config.asr_model ?? config.asr;
  const translation = config.translationModel ?? config.translation_model ?? config.translate_model ?? config.translate;
  chooseOption(elements.sourceLanguage, String(source || ""));
  chooseOption(elements.targetLanguage, String(target || ""));
  chooseOption(elements.transcriptionModel, String(transcription || ""));
  chooseOption(elements.translationModel, String(translation || ""));
}

async function loadModels() {
  state.modelsLoaded = false;
  updateControls();
  elements.modelHelp.classList.remove("error");
  elements.modelHelp.textContent = "正在读取本地模型目录… · Reading the local model directory…";
  try {
    const payload = await requestJson(ENDPOINTS.models);
    const models = flattenTranslationModels(payload);
    elements.translationModel.replaceChildren();
    if (!models.length) {
      const option = new Option("暂无翻译模型 · No translation models", "");
      elements.translationModel.add(option);
      elements.modelHelp.textContent = "本地服务没有可用翻译模型。 · No translation model is available from the local service.";
      elements.modelHelp.classList.add("error");
      updateControls();
      return;
    }
    let firstReady = "";
    for (const model of models) {
      const option = new Option(model.ready ? model.label : `${model.label} · 未就绪`, model.id);
      option.disabled = !model.ready;
      option.dataset.ready = String(model.ready);
      elements.translationModel.add(option);
      if (model.ready && !firstReady) firstReady = model.id;
    }
    if (firstReady) elements.translationModel.value = firstReady;
    state.modelsLoaded = Boolean(firstReady);
    elements.modelHelp.textContent = `${models.filter((model) => model.ready).length} 个可用翻译模型 · ${models.length} models listed locally`;
    try {
      applyConfig(await requestJson(ENDPOINTS.config));
    } catch {
      // A missing config endpoint should not prevent a model-only local service from working.
    }
  } catch (error) {
    elements.translationModel.replaceChildren(new Option("模型目录不可用 · Model directory unavailable", ""));
    elements.modelHelp.textContent = `无法读取本地模型目录 · ${error.message}`;
    elements.modelHelp.classList.add("error");
    showError(error.message);
  } finally {
    updateControls();
  }
}

function eventUrl(path) {
  return new URL(path, document.baseURI).toString();
}

function websocketUrl(path) {
  const url = new URL(path, document.baseURI);
  url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
  return url.toString();
}

function closeEvents() {
  if (state.reconnectTimer) {
    clearTimeout(state.reconnectTimer);
    state.reconnectTimer = 0;
  }
  if (state.eventConnection) {
    try { state.eventConnection.close(); } catch { /* ignore */ }
    state.eventConnection = null;
  }
  state.eventConnectionType = "";
}

function textFromEvent(event) {
  return event.text ?? event.value ?? event.content ?? event.message ?? "";
}

function handleEvent(raw) {
  if (raw == null) return;
  let event = raw;
  if (typeof raw === "string") {
    try { event = JSON.parse(raw); } catch { event = { type: "source", text: raw }; }
  }
  if (!event || typeof event !== "object") return;
  state.lastEventAt = Date.now();
  const type = String(event.type ?? event.event ?? event.kind ?? "").toLowerCase().replace(/[- ]/g, "_");
  const message = textFromEvent(event);
  if (["error", "failed", "failure", "translate_error"].includes(type)) {
    showError(message || event.error || "Local service reported an error");
    return;
  }
  if (["audio", "audio_input", "audio_stats", "input_audio", "level"].includes(type)) {
    const active = event.active ?? event.hasAudio ?? event.has_audio ?? event.detected ?? Number(event.peak ?? event.level ?? 0) > 0;
    updateAudio(active, active ? "有音频输入 · Audio input detected" : "无音频输入 · No audio input");
    return;
  }
  if (["status", "state", "ready", "started", "listening", "stopped"].includes(type)) {
    const statusMessage = String(event.message ?? event.status ?? event.state ?? type).trim();
    const status = statusMessage.toLowerCase();
    if (["stopped", "idle", "closed"].some((value) => status === value || status.includes(value))) {
      state.running = false;
      closeEvents();
      updateControls();
      setStatus("idle", "未运行", "Idle");
    } else if (state.running) {
      setStatus("running", statusMessage || "运行中", "Status");
      if (/(running|started|granted|audio|capture)/.test(status)) updateAudio(true);
    }
    return;
  }
  if (type === "translation" && event.text === "" && event.delta === "") return;
  if (["translation", "translated", "translation_delta", "target", "output"].includes(type)) {
    const replace = event.replace === true || type === "translated" || type === "target";
    state.translation = replace ? String(message) : state.translation + String(message);
    setText(elements.translationText, state.translation || "等待翻译… · Waiting for translation…", !state.translation);
    return;
  }
  if (["source", "transcript", "transcription", "transcript_delta", "source_delta", "input"].includes(type)) {
    const replace = event.replace === true || event.final === true || type === "transcript" || type === "transcription";
    state.source = replace ? String(message) : state.source + String(message);
    setText(elements.sourceText, state.source || "等待开始… · Waiting to start…", !state.source);
    return;
  }
  // Some services send a single object with source/translation fields.
  const source = event.source ?? event.sourceText ?? event.transcript;
  const translation = event.translation ?? event.translationText ?? event.target;
  if (source !== undefined) {
    state.source = String(source);
    setText(elements.sourceText, state.source, !state.source);
  }
  if (translation !== undefined) {
    state.translation = String(translation);
    setText(elements.translationText, state.translation, !state.translation);
  }
  if (event.audio !== undefined || event.audioInput !== undefined || event.hasAudio !== undefined) {
    updateAudio(event.audio ?? event.audioInput ?? event.hasAudio);
  }
}

function connectSse() {
  return new Promise((resolve, reject) => {
    if (!window.EventSource) {
      reject(new Error("SSE is unavailable"));
      return;
    }
    const source = new EventSource(eventUrl(ENDPOINTS.events), { withCredentials: true });
    let opened = false;
    source.onopen = () => { opened = true; resolve(source); };
    source.onmessage = (event) => handleEvent(event.data);
    source.onerror = () => {
      if (!opened) reject(new Error("SSE connection failed"));
      else if (state.running) scheduleReconnect();
    };
  });
}

function connectWebSocket() {
  return new Promise((resolve, reject) => {
    if (!window.WebSocket) {
      reject(new Error("WebSocket is unavailable"));
      return;
    }
    const socket = new WebSocket(websocketUrl(ENDPOINTS.websocket));
    let opened = false;
    socket.onopen = () => { opened = true; resolve(socket); };
    socket.onmessage = (event) => handleEvent(event.data);
    socket.onerror = () => { if (!opened) reject(new Error("WebSocket connection failed")); };
    socket.onclose = () => {
      if (state.eventConnection === socket) state.eventConnection = null;
      if (state.running) scheduleReconnect();
    };
  });
}

function scheduleReconnect() {
  if (state.reconnectTimer || !state.running) return;
  state.reconnectTimer = window.setTimeout(() => {
    state.reconnectTimer = 0;
    connectEvents();
  }, 1200);
}

async function connectEvents() {
  if (!state.running || state.eventConnection) return;
  try {
    const socket = await connectWebSocket();
    if (!state.running) { socket.close(); return; }
    state.eventConnection = socket;
    state.eventConnectionType = "websocket";
    return;
  } catch {
    // The local service may expose SSE only. Keep the fallback local as well.
  }
  try {
    const source = await connectSse();
    if (!state.running) { source.close(); return; }
    state.eventConnection = source;
    state.eventConnectionType = "sse";
  } catch (error) {
    if (state.running) {
      showError(`无法连接实时事件流 · ${error.message}`);
      scheduleReconnect();
    }
  }
}

function payload() {
  return JSON.stringify({
    sourceLanguage: elements.sourceLanguage.value,
    targetLanguage: elements.targetLanguage.value,
    transcriptionModel: elements.transcriptionModel.value,
    translationModel: elements.translationModel.value,
  });
}

async function startSession() {
  if (state.busy || state.running || !state.modelsLoaded) return;
  state.busy = true;
  showError("");
  clearMonitor();
  setStatus("starting", "正在启动", "Starting");
  updateControls();
  try {
    await requestJson(ENDPOINTS.start, { method: "POST", headers: jsonHeaders(), body: payload() });
    state.running = true;
    setStatus("running", "运行中", "Running");
    updateControls();
    connectEvents();
  } catch (error) {
    state.running = false;
    showError(error.message);
    updateControls();
  } finally {
    state.busy = false;
    updateControls();
  }
}

async function stopSession() {
  if (state.busy || !state.running) return;
  state.busy = true;
  setStatus("starting", "正在停止", "Stopping");
  updateControls();
  closeEvents();
  try {
    await requestJson(ENDPOINTS.stop, { method: "POST", headers: jsonHeaders(), body: "{}" });
  } catch (error) {
    // The UI still clears the stopped session, while preserving the failure for visibility.
    showError(error.message);
  } finally {
    state.running = false;
    state.busy = false;
    clearMonitor();
    updateControls();
  }
}

let refreshLock = false;
async function refreshModels() {
  if (refreshLock || state.busy) return;
  refreshLock = true;
  elements.refresh.disabled = true;
  try { await loadModels(); } finally { refreshLock = false; updateControls(); }
}

elements.form.addEventListener("submit", (event) => { event.preventDefault(); void startSession(); });
elements.stop.addEventListener("click", () => { void stopSession(); });
elements.refresh.addEventListener("click", () => { void refreshModels(); });
window.addEventListener("beforeunload", closeEvents);

clearMonitor();
void loadModels();
