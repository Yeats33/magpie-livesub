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
  overlayShow: $("overlay-show"),
  overlayHide: $("overlay-hide"),
  overlayClose: $("overlay-close"),
  overlayHelp: $("overlay-help"),
  sourceLanguage: $("source-language"),
  targetLanguage: $("target-language"),
  transcriptionModel: $("transcription-model"),
  translationModel: $("translation-model"),
  modelHelp: $("model-help"),
  statusPill: $("status-pill"),
  statusText: $("status-text"),
  audioIndicator: $("audio-indicator"),
  audioText: $("audio-text"),
  errorBox: $("error-box"),
  errorText: $("error-text"),
  localLink: $("local-link"),
  copyLocalLink: $("copy-local-link"),
  openLocalLink: $("open-local-link"),
  localLinkHelp: $("local-link-help"),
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
  overlayBusy: false,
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
  elements.overlayShow.disabled = state.overlayBusy;
  elements.overlayHide.disabled = state.overlayBusy;
  elements.overlayClose.disabled = state.overlayBusy;
}

function clearMonitor() {
  state.source = "";
  state.translation = "";
  state.error = "";
  state.audio = false;
  elements.errorBox.hidden = true;
  elements.errorText.textContent = "";
  updateAudio(false);
  setStatus("idle", "未运行", "Idle");
}

function jsonHeaders() {
  return { Accept: "application/json", "Content-Type": "application/json" };
}

async function requestJson(path, options = {}) {
  const { timeoutMs = 12000, ...requestOptions } = options;
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  const requestUrl = new URL(path, window.location.href).href;
  try {
    const response = await fetch(requestUrl, {
      cache: "no-store",
      credentials: "same-origin",
      ...requestOptions,
      signal: controller.signal,
      headers: { Accept: "application/json", ...(requestOptions.body ? { "Content-Type": "application/json" } : {}), ...(requestOptions.headers || {}) },
    });
    const contentType = response.headers.get("content-type") || "";
    let body;
    try {
      body = contentType.includes("json") ? await response.json() : await response.text();
    } catch (error) {
      throw new Error(`本地服务响应解析失败（HTTP ${response.status} ${response.statusText || ""}，${requestUrl}）：${error.message}`);
    }
    if (!response.ok) {
      const message = body && typeof body === "object" ? (body.error || body.message) : body;
      throw new Error(message || `本地服务请求失败（HTTP ${response.status}，${requestUrl}）`);
    }
    return body;
  } catch (error) {
    if (error?.name === "AbortError") throw new Error(`本地服务请求超时（${timeoutMs} ms） · Local service request timed out after ${timeoutMs} ms`);
    if (error instanceof TypeError) throw new Error(`无法连接本地服务 · Unable to connect to the local service: ${error.message}`);
    throw error;
  } finally {
    window.clearTimeout(timer);
  }
}

function localServiceUrl() {
  const url = new URL("/", window.location.href);
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error("本地服务地址无效 · Invalid local service URL");
  return url.href;
}

async function copyText(text) {
  try {
    if (typeof magpie !== "undefined" && typeof magpie.copy === "function") {
      await magpie.copy(text);
      return true;
    }
  } catch {}
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {}
  return false;
}

function refreshLocalLink() {
  try {
    const url = localServiceUrl();
    elements.localLink.textContent = url;
    elements.localLink.title = url;
    return url;
  } catch (error) {
    elements.localLink.textContent = error.message;
    return "";
  }
}

async function copyLocalLink() {
  const url = refreshLocalLink();
  if (!url) return;
  const copied = await copyText(url);
  elements.localLinkHelp.textContent = copied
    ? "本地链接已复制。 · Local link copied."
    : "无法访问剪贴板，请手动复制上面的链接。 · Clipboard unavailable, copy the link above manually.";
}

function openLocalLink() {
  const url = refreshLocalLink();
  if (!url) return;
  let opened = null;
  try { opened = window.open(url, "livesub-local", "noopener,noreferrer"); } catch {}
  elements.localLinkHelp.textContent = opened
    ? "已在浏览器打开本地字幕页面。 · Opened the local caption page in your browser."
    : "浏览器阻止了弹窗，请复制链接后手动打开。 · The browser blocked the popup, so copy the link and open it manually.";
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

function modelCandidates(payload, keys) {
  let candidates = payload;
  if (payload && typeof payload === "object" && !Array.isArray(payload)) {
    candidates = keys.map((key) => payload[key]).find((value) => Array.isArray(value)) ?? [];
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
  return values;
}

function modelIdentity(item) {
  if (!item || typeof item !== "object") return modelName(item).toLowerCase();
  return [
    modelName(item),
    item.kind,
    item.type,
    item.category,
    item.family,
    item.task,
    item.modality,
    item.capabilities,
  ].filter(Boolean).join(" ").toLowerCase();
}

function flattenModelGroup(payload, keys, predicate) {
  const values = modelCandidates(payload, keys);
  const seen = new Set();
  return values.flatMap(({ item, fallbackLabel }) => {
    if (!predicate(item, modelIdentity(item))) return [];
    const id = modelName(item);
    if (!id || seen.has(id)) return [];
    seen.add(id);
    return [{ id, label: typeof item === "object" && item.label ? String(item.label) : (fallbackLabel ? `${fallbackLabel} / ${id}` : id), ready: modelReady(item) }];
  });
}

function flattenTranscriptionModels(payload) {
  return flattenModelGroup(payload, ["transcription", "audio", "asr", "models", "data"], (item, identity) => {
    if (item && typeof item === "object" && item.kind === "chat/text") return false;
    if (item && typeof item === "object" && (item.supportsRealtime === true || item.supportsAudioTranscription === true)) return true;
    if (item && typeof item === "object" && Array.isArray(item.endpointTypes) && item.endpointTypes.length) return false;
    return /transcrib|realtime|whisper|audio|speech|asr/.test(identity);
  });
}

function flattenTranslationModels(payload) {
  return flattenModelGroup(payload, ["translation", "chat", "text", "chatText", "models", "data"], (item, identity) => {
    if (item && typeof item === "object" && item.kind === "transcription") return false;
    return !/transcrib|realtime|whisper|audio|speech|asr/.test(identity);
  });
}

function setModelOptions(select, models, emptyLabel) {
  select.replaceChildren();
  if (!models.length) {
    select.add(new Option(emptyLabel, ""));
    return "";
  }
  let firstReady = "";
  for (const model of models) {
    const option = new Option(model.ready ? model.label : `${model.label} · 未就绪`, model.id);
    option.disabled = !model.ready;
    option.dataset.ready = String(model.ready);
    select.add(option);
    if (model.ready && !firstReady) firstReady = model.id;
  }
  if (firstReady) select.value = firstReady;
  return firstReady;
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
    const transcriptionModels = flattenTranscriptionModels(payload);
    const translationModels = flattenTranslationModels(payload);
    const firstTranscription = setModelOptions(elements.transcriptionModel, transcriptionModels, "暂无转写模型 · No transcription models");
    const firstTranslation = setModelOptions(elements.translationModel, translationModels, "暂无翻译模型 · No translation models");
    if (!firstTranscription || !firstTranslation) {
      elements.modelHelp.textContent = `本地模型目录缺少${firstTranscription ? "" : "转写"}${!firstTranscription && !firstTranslation ? "和" : ""}${firstTranslation ? "" : "翻译"}模型。 · The local model directory is missing ${firstTranscription ? "" : "transcription"}${!firstTranscription && !firstTranslation ? " and " : ""}${firstTranslation ? "" : "translation"} models.`;
      elements.modelHelp.classList.add("error");
      updateControls();
      return;
    }
    state.modelsLoaded = true;
    const realtimeModels = Array.isArray(payload?.realtime) ? payload.realtime : transcriptionModels.filter((model) => model.supportsRealtime);
    elements.modelHelp.textContent = realtimeModels.length
      ? `${realtimeModels.length} 个 realtime WebSocket 模型，${translationModels.filter((model) => model.ready).length} 个可用翻译模型 · ${realtimeModels.length} realtime WebSocket, ${translationModels.length} translation models listed locally`
      : "当前网关没有 realtime WebSocket 模型，不能开始实时采集 · The current gateway has no realtime WebSocket model, so capture cannot start.";
    elements.modelHelp.classList.toggle("error", !realtimeModels.length);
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
    return;
  }
  if (["source", "transcript", "transcription", "transcript_delta", "source_delta", "input"].includes(type)) {
    const replace = event.replace === true || event.final === true || type === "transcript" || type === "transcription";
    state.source = replace ? String(message) : state.source + String(message);
    return;
  }
  // Some services send a single object with source/translation fields.
  const source = event.source ?? event.sourceText ?? event.transcript;
  const translation = event.translation ?? event.translationText ?? event.target;
  if (source !== undefined) {
    state.source = String(source);
  }
  if (translation !== undefined) {
    state.translation = String(translation);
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
    const result = await requestJson(ENDPOINTS.start, { method: "POST", headers: jsonHeaders(), body: payload() });
    state.running = true;
    setStatus("running", "运行中", "Running");
    if (result?.error) showError(result.error);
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

async function overlayAction(action) {
  if (state.overlayBusy) return;
  state.overlayBusy = true;
  updateControls();
  try {
    await requestJson(`/overlay/${action}`, { method: "POST", headers: jsonHeaders(), body: "{}" });
    elements.overlayHelp.textContent = action === "show"
      ? "悬浮窗已显示。 · Overlay shown."
      : action === "hide"
        ? "悬浮窗已隐藏。 · Overlay hidden."
        : "悬浮窗已关闭，可再次点击 Pop up。 · Overlay closed. You can click Pop up again.";
  } catch (error) {
    showError(error.message);
    elements.overlayHelp.textContent = `悬浮窗操作失败 · Overlay action failed: ${error.message}`;
  } finally {
    state.overlayBusy = false;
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
elements.overlayShow.addEventListener("click", () => { void overlayAction("show"); });
elements.overlayHide.addEventListener("click", () => { void overlayAction("hide"); });
elements.overlayClose.addEventListener("click", () => { void overlayAction("close"); });
elements.refresh.addEventListener("click", () => { void refreshModels(); });
elements.copyLocalLink.addEventListener("click", () => { void copyLocalLink(); });
elements.openLocalLink.addEventListener("click", openLocalLink);
window.addEventListener("beforeunload", closeEvents);

clearMonitor();
refreshLocalLink();
void loadModels();
