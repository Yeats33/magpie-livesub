import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export const DEFAULT_CONFIG = Object.freeze({
  host: '127.0.0.1',
  port: 37841,
  gatewayHost: '127.0.0.1',
  gatewayPort: 3425,
  gatewayUrl: '',
  realtimePath: '/v1/realtime',
  modelsPath: '/v1/models?kind=all',
  chatPath: '/v1/chat/completions',
  helperPath: join(PACKAGE_ROOT, 'native', 'magpie-livesub-helper'),
  helperArgs: [],
  transcriptionModel: 'gpt-live-transcribe',
  realtimeModel: 'openai/gpt-realtime',
  translationModel: 'gpt-4o-mini',
  sourceLanguage: 'auto',
  targetLanguage: 'zh-CN',
  requestTimeoutMs: 30000,
  helperStopTimeoutMs: 1500
});

const INTEGER_KEYS = new Set([
  'port',
  'gatewayPort',
  'requestTimeoutMs',
  'helperStopTimeoutMs'
]);
const STRING_KEYS = new Set([
  'host',
  'gatewayHost',
  'gatewayUrl',
  'realtimePath',
  'modelsPath',
  'chatPath',
  'helperPath',
  'transcriptionModel',
  'realtimeModel',
  'translationModel',
  'sourceLanguage',
  'targetLanguage'
]);

function loopbackHost(host) {
  return host === '127.0.0.1' || host === 'localhost' || host === '::1';
}

function validPort(value) {
  return Number.isInteger(value) && value >= 1 && value <= 65535;
}

function validPath(value) {
  return typeof value === 'string' && value.startsWith('/') && !value.includes('\\');
}

export function mergeConfig(...sources) {
  const next = { ...DEFAULT_CONFIG };
  for (const source of sources) {
    if (!source || typeof source !== 'object' || Array.isArray(source)) continue;
    for (const [key, value] of Object.entries(source)) {
      if (INTEGER_KEYS.has(key)) {
        if (typeof value === 'number' && Number.isInteger(value)) next[key] = value;
      } else if (STRING_KEYS.has(key)) {
        if (typeof value === 'string' && value.trim()) next[key] = value.trim();
      } else if (key === 'helperArgs' && Array.isArray(value) && value.every((item) => typeof item === 'string')) {
        next.helperArgs = value.slice(0, 16);
      }
    }
  }
  if (!validPort(next.port)) throw new Error('port must be between 1 and 65535');
  if (!validPort(next.gatewayPort)) throw new Error('gatewayPort must be between 1 and 65535');
  if (!Number.isInteger(next.requestTimeoutMs) || next.requestTimeoutMs < 1000 || next.requestTimeoutMs > 300000) {
    throw new Error('requestTimeoutMs is invalid');
  }
  if (!Number.isInteger(next.helperStopTimeoutMs) || next.helperStopTimeoutMs < 100 || next.helperStopTimeoutMs > 300000) {
    throw new Error('helperStopTimeoutMs is invalid');
  }
  if (!loopbackHost(next.host)) throw new Error('host must remain loopback for local plugin service');
  if (!validPath(next.realtimePath) || !validPath(next.modelsPath) || !validPath(next.chatPath)) {
    throw new Error('gateway paths must be relative URL paths');
  }
  if (next.gatewayUrl) {
    const parsed = new URL(next.gatewayUrl);
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) {
      throw new Error('gatewayUrl must be an http(s) URL without credentials or query');
    }
  }
  next.helperPath = resolve(PACKAGE_ROOT, next.helperPath);
  return next;
}

export function publicConfig(config) {
  const { helperPath, helperArgs, ...safe } = config;
  return { ...safe, helperPath: helperPath || '' };
}

export function gatewayBaseUrl(config) {
  return config.gatewayUrl || `http://${config.gatewayHost}:${config.gatewayPort}`;
}

export function gatewayHttpUrl(config, path) {
  return new URL(path, `${gatewayBaseUrl(config).replace(/\/$/, '')}/`).toString();
}

export function gatewayRealtimeUrl(config, model) {
  const base = gatewayBaseUrl(config).replace(/^http/, 'ws').replace(/\/$/, '');
  const url = new URL(config.realtimePath, `${base}/`);
  url.searchParams.set('model', model);
  return url.toString();
}
