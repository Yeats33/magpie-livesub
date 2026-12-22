import { gatewayHttpUrl } from './config.mjs';

export const MAGPIE_AUTHORIZATION = 'Bearer magpie-magpie-livesub';

function timeoutSignal(milliseconds) {
  return typeof AbortSignal.timeout === 'function'
    ? AbortSignal.timeout(milliseconds)
    : undefined;
}

async function gatewayFetch(config, path, init = {}) {
  const headers = new Headers(init.headers || {});
  headers.set('Authorization', MAGPIE_AUTHORIZATION);
  if (init.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  const timeout = timeoutSignal(config.requestTimeoutMs);
  const signal = init.signal && timeout && typeof AbortSignal.any === 'function'
    ? AbortSignal.any([init.signal, timeout])
    : init.signal || timeout;
  return fetch(gatewayHttpUrl(config, path), {
    ...init,
    headers,
    signal
  });
}

function modelKind(model) {
  const value = typeof model === 'string' ? model : model?.id;
  const identity = [
    value,
    model?.kind,
    model?.type,
    model?.category,
    model?.family,
    model?.task,
    model?.modality
  ].filter(Boolean).join(' ').toLowerCase();
  const capabilities = JSON.stringify(model?.capabilities || '').toLowerCase();
  if (/embedding|image|moderation|rerank/.test(identity)) return 'other';
  const hasExcludedCapability = /embedding|image|moderation|rerank/.test(capabilities);
  const hasTextCapability = /\btext(?:[-_ ]generation)?\b|chat|completion|language/.test(capabilities);
  if (hasExcludedCapability && !hasTextCapability) return 'other';
  if (/transcrib|realtime|whisper|audio|speech|asr/.test(`${identity} ${capabilities}`)) return 'transcription';
  return 'chat/text';
}

export async function listModels(config) {
  const response = await gatewayFetch(config, config.modelsPath);
  if (!response.ok) throw new Error(`Magpie model request failed (${response.status})`);
  const payload = await response.json();
  const data = Array.isArray(payload) ? payload : Array.isArray(payload?.data) ? payload.data : [];
  const models = data
    .map((model) => {
      const id = typeof model === 'string' ? model : model?.id;
      return typeof id === 'string' && id.trim() ? { ...(typeof model === 'object' ? model : {}), id: id.trim() } : null;
    })
    .filter(Boolean)
    .map((model) => ({ ...model, kind: modelKind(model) }));
  const visibleModels = models.filter((model) => model.kind === 'transcription' || model.kind === 'chat/text');
  return {
    models: visibleModels,
    transcription: visibleModels.filter((model) => model.kind === 'transcription'),
    chat: visibleModels.filter((model) => model.kind === 'chat/text'),
    text: visibleModels.filter((model) => model.kind === 'chat/text'),
    chatText: visibleModels.filter((model) => model.kind === 'chat/text'),
    translation: visibleModels.filter((model) => model.kind === 'chat/text')
  };
}

function extractContent(value) {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map((part) => extractContent(part)).join('');
  if (value && typeof value === 'object') return extractContent(value.text || value.content || value.output_text || '');
  return '';
}

function parseSseLine(line) {
  if (!line.startsWith('data:')) return null;
  const value = line.slice(5).trim();
  if (!value || value === '[DONE]') return { done: true, text: '' };
  try {
    const payload = JSON.parse(value);
    const choice = payload.choices?.[0];
    return { done: false, text: extractContent(choice?.delta?.content ?? choice?.message?.content ?? payload.output_text ?? '') };
  } catch {
    return null;
  }
}

export async function* streamTranslation(config, sourceText, signal) {
  const response = await gatewayFetch(config, config.chatPath, {
    method: 'POST',
    signal,
    body: JSON.stringify({
      model: config.translationModel,
      stream: true,
      temperature: 0,
      messages: [
        {
          role: 'system',
          content: `Translate the user's text into ${config.targetLanguage}. Return only the translated text, without quotes, notes, labels, or explanations.`
        },
        { role: 'user', content: sourceText }
      ]
    })
  });
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 300);
    throw new Error(`Translation request failed (${response.status})${detail ? `: ${detail}` : ''}`);
  }
  if (!response.body) return;
  const contentType = response.headers.get('content-type') || '';
  if (!contentType.includes('text/event-stream')) {
    const payload = await response.json();
    const text = extractContent(payload.choices?.[0]?.message?.content ?? payload.output_text ?? payload);
    if (text) yield text;
    return;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  while (true) {
    const { done, value } = await reader.read();
    buffer += decoder.decode(value || new Uint8Array(), { stream: !done });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() || '';
    for (const line of lines) {
      const parsed = parseSseLine(line);
      if (parsed?.done) return;
      if (parsed?.text) yield parsed.text;
    }
    if (done) break;
  }
  const parsed = parseSseLine(buffer);
  if (parsed?.text) yield parsed.text;
}
