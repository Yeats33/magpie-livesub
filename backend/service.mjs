import { mergeConfig, publicConfig, gatewayRealtimeUrl } from './config.mjs';
import { listModels, streamTranslation, MAGPIE_AUTHORIZATION } from './gateway.mjs';
import { startHelper } from './helper.mjs';

const JSON_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'Access-Control-Allow-Origin': '*'
};

const GUI_ROUTES = Object.freeze({
  '/': 'app.html',
  '/ui': 'app.html',
  '/ui/': 'app.html',
  '/entry.html': 'app.html',
  '/gui/entry.html': 'app.html',
  '/gui/app.html': 'app.html',
  '/app.js': 'app.js',
  '/style.css': 'style.css',
  '/gui/app.js': 'app.js',
  '/gui/style.css': 'style.css'
});

const GUI_CONTENT_TYPES = Object.freeze({
  'app.html': 'text/html; charset=utf-8',
  'app.js': 'text/javascript; charset=utf-8',
  'style.css': 'text/css; charset=utf-8'
});

export function resolveGuiAsset(pathname) {
  const filename = GUI_ROUTES[pathname];
  if (!filename) return null;
  return {
    filename,
    url: new URL(`../gui/${filename}`, import.meta.url),
    contentType: GUI_CONTENT_TYPES[filename]
  };
}

function guiResponse(pathname, request) {
  const asset = resolveGuiAsset(pathname);
  if (!asset || typeof Bun === 'undefined' || typeof Bun.file !== 'function') return null;
  const serviceOrigin = new URL(request.url).origin;
  const websocketOrigin = serviceOrigin.replace(/^http/, 'ws');
  return new Response(Bun.file(asset.url), {
    headers: {
      'Content-Type': asset.contentType,
      'Cache-Control': 'no-store',
      'Content-Security-Policy': [
        "default-src 'none'",
        `script-src ${serviceOrigin}`,
        `style-src ${serviceOrigin} 'unsafe-inline'`,
        `connect-src ${serviceOrigin} ${websocketOrigin}`,
        `img-src ${serviceOrigin} data:`,
        `font-src ${serviceOrigin}`,
        "base-uri 'none'"
      ].join('; ')
    }
  });
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: JSON_HEADERS });
}

function text(data, status = 200) {
  return new Response(data, { status, headers: { ...JSON_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' } });
}

async function readJson(request) {
  const length = Number(request.headers.get('content-length') || 0);
  if (length > 128 * 1024) throw new Error('request body is too large');
  const body = await request.text();
  if (body.length > 128 * 1024) throw new Error('request body is too large');
  if (!body.trim()) return {};
  const parsed = JSON.parse(body);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('request body must be an object');
  return parsed;
}

function event(type, data = {}) {
  return { type, ...data, timestamp: Date.now() };
}

function decodeWebSocketData(value) {
  if (typeof value === 'string') return value;
  if (value instanceof ArrayBuffer) return new TextDecoder().decode(value);
  if (ArrayBuffer.isView(value)) return new TextDecoder().decode(value);
  return '';
}

export function createService(initialOptions = {}, dependencies = {}) {
  let config = mergeConfig(initialOptions);
  const helperFactory = dependencies.startHelper || startHelper;
  const listModelsFactory = dependencies.listModels || listModels;
  const WebSocketFactory = dependencies.WebSocket || globalThis.WebSocket;
  let server = null;
  let helper = null;
  let realtime = null;
  let active = false;
  let stopping = false;
  let stoppingPromise = null;
  let sessionGeneration = 0;
  let helperGeneration = 0;
  let realtimeUnavailable = false;
  let audioDropReported = false;
  let sequence = 0;
  const websocketClients = new Set();
  const sseClients = new Set();
  const translationTasks = new Set();
  const translationControllers = new Set();

  function publish(message) {
    const payload = JSON.stringify(message);
    for (const client of websocketClients) {
      try { client.send(payload); } catch { websocketClients.delete(client); }
    }
    for (const client of sseClients) {
      try { client.controller.enqueue(`data: ${payload}\n\n`); } catch { sseClients.delete(client); }
    }
  }

  function status(message, level = 'info') {
    publish(event('status', { level, message }));
    if (level === 'error') publish(event('error', { message }));
  }

  function sendRealtime(payload) {
    if (!realtime || realtime.readyState !== WebSocket.OPEN) return false;
    realtime.send(JSON.stringify(payload));
    return true;
  }

  async function discoverModels() {
    return listModelsFactory(config);
  }

  function chooseTransportModel(models, requested) {
    const realtimeModels = (models?.realtime || []).filter((model) => model?.supportsRealtime);
    if (requested) {
      const selected = realtimeModels.find((model) => model.id === requested);
      if (selected) return selected;
      const known = (models?.models || []).find((model) => model.id === requested);
      if (known?.supportsAudioTranscription) {
        throw new Error('selected transcription model only supports audio transcription, not realtime WebSocket');
      }
      throw new Error('selected transcription model is not a realtime WebSocket model');
    }
    if (!realtimeModels.length) throw new Error('current gateway has no realtime WebSocket model');
    return realtimeModels[0];
  }

  async function ensureHelper() {
    if (helper) return helper;
    const generation = ++helperGeneration;
    try {
      const current = helperFactory(config, {
        audio(audio) {
          if (generation !== helperGeneration || !active) return;
          if (!sendRealtime({ type: 'input_audio_buffer.append', audio })) {
            if (!audioDropReported) {
              audioDropReported = true;
              status(realtimeUnavailable
                ? 'audio capture is active, but realtime WebSocket is unavailable'
                : 'audio received before realtime connection was ready', 'error');
            }
          }
        },
        status(message) {
          publish(event('status', { level: 'info', message }));
        },
        error(message) {
          status(message, 'error');
        },
        exit(code) {
          if (generation !== helperGeneration) return;
          helper = null;
          if (active && !stopping) {
            status(`native helper exited (${code ?? 'unknown'})`, 'error');
            void stopSession();
          }
        }
      });
      helper = current;
      return current;
    } catch (error) {
      status(`native helper failed: ${error.message}`, 'error');
      throw error;
    }
  }

  async function overlayAction(action) {
    if (!['show', 'hide', 'close'].includes(action)) throw new Error('unknown overlay action');
    if (action === 'show') {
      const current = await ensureHelper();
      if (!await current.send({ command: 'show' })) throw new Error('native helper did not accept show');
    } else if (helper) {
      if (!await helper.send({ command: action })) throw new Error(`native helper did not accept ${action}`);
    }
    return { ok: true, action, helper: Boolean(helper) };
  }

  async function translate(source) {
    const id = ++sequence;
    let translation = '';
    const controller = new AbortController();
    translationControllers.add(controller);
    publish(event('translation', { id, source, text: '', delta: '', completed: false, replace: true }));
    const task = (async () => {
      try {
        for await (const delta of streamTranslation(config, source, controller.signal)) {
          translation += delta;
          publish(event('translation', { id, source, text: translation, delta, completed: false, replace: true }));
        }
        const finalText = translation || source;
        publish(event('translation', { id, source, text: finalText, delta: '', completed: true, replace: true, fallback: !translation }));
        await helper?.send({ command: 'subtitle', source, translation: finalText });
        if (!translation) status('translation returned no text, source text was kept', 'error');
      } catch (error) {
        if (controller.signal.aborted) return;
        publish(event('translation', { id, source, text: source, delta: '', completed: true, replace: true, fallback: true }));
        await helper?.send({ command: 'subtitle', source, translation: source });
        status(`translation failed: ${error.message}`, 'error');
      }
    })();
    translationTasks.add(task);
    task.finally(() => {
      translationTasks.delete(task);
      translationControllers.delete(controller);
    });
  }

  function onTranscriptDelta(message) {
    const delta = message.delta ?? message.text ?? message.transcript ?? '';
    if (typeof delta === 'string' && delta) publish(event('source', { text: delta, delta, completed: false, replace: false }));
  }

  function onTranscriptCompleted(message) {
    const source = message.transcript ?? message.text ?? message.delta ?? '';
    if (typeof source !== 'string' || !source.trim()) return;
    publish(event('source', { text: source, delta: source, completed: true, replace: true }));
    void translate(source);
  }

  function onRealtimeMessage(raw, generation) {
    if (generation !== sessionGeneration) return;
    let message;
    try { message = JSON.parse(decodeWebSocketData(raw)); } catch {
      status('realtime gateway sent invalid JSON', 'error');
      return;
    }
    const type = String(message.type || message.event || '');
    if (type.endsWith('.delta') && type.includes('transcription')) onTranscriptDelta(message);
    else if (type.endsWith('.completed') && type.includes('transcription')) onTranscriptCompleted(message);
    else if (type === 'error' || type.endsWith('.error')) status(message.error?.message || message.message || 'realtime gateway error', 'error');
    if (type === 'session.created' || type === 'session.updated') status('realtime transcription connected');
  }

  function connectRealtime(generation) {
    return new Promise((resolve, reject) => {
      const url = gatewayRealtimeUrl(config, config.realtimeModel);
      let settled = false;
      let socket;
      try {
        if (typeof WebSocketFactory !== 'function') throw new Error('WebSocket is unavailable');
        socket = new WebSocketFactory(url, {
          headers: {
            Authorization: MAGPIE_AUTHORIZATION,
            'OpenAI-Beta': 'realtime=v1'
          }
        });
      } catch (error) {
        reject(error);
        return;
      }
      realtime = socket;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          try { socket.close(); } catch {}
          reject(new Error('realtime gateway connection timed out'));
        }
      }, config.requestTimeoutMs);
      socket.addEventListener('open', () => {
        if (generation !== sessionGeneration || stopping) {
          try { socket.close(1000, 'stale session'); } catch {}
          return;
        }
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          sendRealtime({
            type: 'session.update',
            session: {
              input_audio_format: 'pcm16',
              input_audio_transcription: { model: config.transcriptionModel },
              turn_detection: null
            }
          });
          resolve();
        }
      });
      socket.addEventListener('message', (message) => onRealtimeMessage(message.data, generation));
      socket.addEventListener('error', () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error('realtime gateway connection failed'));
        } else if (active && generation === sessionGeneration) status('realtime gateway connection failed', 'error');
      });
      socket.addEventListener('close', () => {
        clearTimeout(timer);
        if (!settled) {
          settled = true;
          reject(new Error('realtime gateway closed before connection completed'));
        }
        if (active && !stopping && generation === sessionGeneration) status('realtime gateway disconnected', 'error');
      });
    });
  }

  async function startSession(overrides = {}) {
    if (stoppingPromise) await stoppingPromise;
    if (active) throw new Error('a capture session is already running');
    const sessionOverrides = { ...overrides };
    config = mergeConfig(config, sessionOverrides);
    const models = await discoverModels();
    const requestedTransport = sessionOverrides.transcriptionModel || sessionOverrides.realtimeModel || config.realtimeModel || config.transcriptionModel;
    const transportModel = chooseTransportModel(models, requestedTransport);
    const availableTranslations = models.translation || [];
    const translationModel = sessionOverrides.translationModel || config.translationModel || availableTranslations[0]?.id;
    if (!translationModel) throw new Error('current gateway has no chat translation model');
    const selectedTranslation = availableTranslations.find((model) => model.id === translationModel);
    if (!selectedTranslation) throw new Error('selected translation model is not available for chat translation');
    config = mergeConfig(config, {
      transcriptionModel: transportModel.id,
      realtimeModel: transportModel.id,
      translationModel: translationModel || models.translation?.[0]?.id || ''
    });
    const generation = ++sessionGeneration;
    stopping = false;
    active = true;
    realtimeUnavailable = false;
    audioDropReported = false;
    publish(event('status', { level: 'info', message: 'starting capture' }));
    try {
      const currentHelper = await ensureHelper();
      if (!await currentHelper.send({
        command: 'start',
        sampleRate: 24000,
        channels: 1,
        sourceLanguage: config.sourceLanguage,
        targetLanguage: config.targetLanguage
      })) throw new Error('native helper did not accept start');
    } catch (error) {
      await stopSession();
      throw error;
    }
    try {
      await connectRealtime(generation);
      if (generation !== sessionGeneration || !active) throw new Error('capture session was stopped during startup');
      status('capture started');
      return { realtimeConnected: true };
    } catch (error) {
      realtimeUnavailable = true;
      if (realtime) {
        try { realtime.close(1000, 'connection failed'); } catch {}
        realtime = null;
      }
      const message = `realtime connection failed: ${error.message}`;
      status(message, 'error');
      return { realtimeConnected: false, error: message };
    }
  }

  async function stopSession() {
    if (stoppingPromise) return stoppingPromise;
    if (!active && !helper && !realtime && !translationTasks.size) return;
    stopping = true;
    active = false;
    sessionGeneration += 1;
    helperGeneration += 1;
    realtimeUnavailable = false;
    audioDropReported = false;
    const currentRealtime = realtime;
    const currentHelper = helper;
    realtime = null;
    helper = null;
    const operation = (async () => {
      if (currentRealtime) {
        try { currentRealtime.close(1000, 'stopped'); } catch {}
      }
      if (currentHelper) await currentHelper.stop(config.helperStopTimeoutMs);
      helper = null;
      for (const controller of translationControllers) controller.abort();
      await Promise.allSettled([...translationTasks]);
      publish(event('status', { level: 'info', message: 'capture stopped' }));
    })();
    const wrapped = operation.finally(() => {
      if (stoppingPromise === wrapped) stoppingPromise = null;
      stopping = false;
    });
    stoppingPromise = wrapped;
    return wrapped;
  }

  async function handle(request, requestServer) {
    const url = new URL(request.url);
    const origin = request.headers.get('origin');
    if (origin && origin !== 'null') {
      try {
        const originUrl = new URL(origin);
        if (!['http:', 'https:'].includes(originUrl.protocol) || originUrl.host !== url.host) {
          return text('origin is not allowed', 403);
        }
      } catch {
        return text('origin is not allowed', 403);
      }
    }
    if ((url.pathname === '/events' || url.pathname === '/ws') && request.headers.get('upgrade')?.toLowerCase() === 'websocket') {
      if (requestServer.upgrade(request, { data: {} })) return undefined;
      return text('websocket upgrade failed', 400);
    }
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...JSON_HEADERS, Allow: 'GET, POST, PUT, OPTIONS' } });
    if (request.method === 'GET') {
      const page = guiResponse(url.pathname, request);
      if (page) return page;
    }
    if (url.pathname === '/health' && request.method === 'GET') {
      return json({ ok: true, running: active, service: 'magpie-livesub' });
    }
    if (url.pathname === '/config' && request.method === 'GET') return json(publicConfig(config));
    if (url.pathname === '/config' && (request.method === 'POST' || request.method === 'PUT')) {
      try {
        const next = await readJson(request);
        if (active) return json({ error: 'stop the current session before changing config' }, 409);
        config = mergeConfig(config, next);
        return json(publicConfig(config));
      } catch (error) { return json({ error: error.message }, 400); }
    }
    if (url.pathname === '/models' && request.method === 'GET') {
      try { return json(await discoverModels()); } catch (error) { return json({ error: error.message, models: [], transcription: [], realtime: [], audioTranscription: [], chat: [] }, 502); }
    }
    if (url.pathname.startsWith('/overlay/') && request.method === 'POST') {
      const action = url.pathname.slice('/overlay/'.length);
      try { return json(await overlayAction(action)); } catch (error) { return json({ error: error.message }, 502); }
    }
    if (url.pathname === '/start' && request.method === 'POST') {
      try {
        const body = await readJson(request);
        const result = await startSession(body);
        return json({ ok: true, running: true, ...result, config: publicConfig(config) });
      } catch (error) { return json({ error: error.message, running: active }, active ? 409 : 502); }
    }
    if (url.pathname === '/stop' && request.method === 'POST') {
      await stopSession();
      return json({ ok: true, running: false });
    }
    if ((url.pathname === '/events' || url.pathname === '/ws') && request.method === 'GET') {
      let client;
      const stream = new ReadableStream({
        start(controller) {
          client = { controller };
          sseClients.add(client);
          controller.enqueue(`data: ${JSON.stringify(event('status', { level: 'info', message: 'events connected' }))}\n\n`);
        },
        cancel() { if (client) sseClients.delete(client); }
      });
      return new Response(stream, { headers: { ...JSON_HEADERS, 'Content-Type': 'text/event-stream; charset=utf-8', Connection: 'keep-alive' } });
    }
    return text('not found', 404);
  }

  async function start() {
    if (server) return server;
    if (typeof Bun === 'undefined' || typeof Bun.serve !== 'function') throw new Error('Magpie LiveSub requires Bun');
    server = Bun.serve({
      hostname: config.host,
      port: config.port,
      fetch: handle,
      websocket: {
        open(socket) { websocketClients.add(socket); socket.send(JSON.stringify(event('status', { level: 'info', message: 'events connected' }))); },
        message(socket, message) {
          try {
            const parsed = JSON.parse(decodeWebSocketData(message));
            if (parsed?.type === 'stop') void stopSession();
          } catch { /* Events sockets are output-only. */ }
        },
        close(socket) { websocketClients.delete(socket); }
      }
    });
    status(`service listening on ${config.host}:${config.port}`);
    return server;
  }

  async function close() {
    await stopSession();
    for (const client of websocketClients) { try { client.close(); } catch {} }
    for (const client of sseClients) { try { client.controller.close(); } catch {} }
    websocketClients.clear();
    sseClients.clear();
    server?.stop?.();
    server = null;
  }

  return {
    start,
    close,
    startSession,
    stopSession,
    overlayAction,
    discoverModels,
    get config() { return publicConfig(config); },
    get running() { return active; }
  };
}
