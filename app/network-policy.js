import { privateHistoryEnabled } from './storage.js';

const KEY = 'musicy-network-mode-v1';
const ARTWORK_KEY = 'musicy-online-artwork-v1';
const OPTIONAL_KEY = 'musicy-optional-network-v1';
const MODES = new Set(['normal', 'saver', 'offline']);
const ARTWORK_POLICIES = new Set(['auto', 'on', 'off']);
const optionalKinds = new Set(['metadata', 'update']);
let mode = 'saver';
let artwork = 'auto';
let optional = {};
let network = { transport: 'unknown', metered: null };
const pending = new Set();
try {
  const saved = localStorage.getItem(KEY);
  if (MODES.has(saved)) mode = saved;
  const savedArtwork = localStorage.getItem(ARTWORK_KEY);
  if (ARTWORK_POLICIES.has(savedArtwork)) artwork = savedArtwork;
  const storedOptional = JSON.parse(localStorage.getItem(OPTIONAL_KEY));
  if (storedOptional && typeof storedOptional === 'object') optional = storedOptional;
} catch {}

export function networkMode() { return mode; }
export function artworkPolicy() { return artwork; }
export function optionalNetworkEnabled(kind) { return optional[kind] !== false; }

export function setOnlineArtworkEnabled(enabled) {
  if (typeof enabled === 'boolean') setArtworkPolicy(enabled ? 'on' : 'off');
}

export function setArtworkPolicy(value) {
  if (!ARTWORK_POLICIES.has(value) || value === artwork) return;
  artwork = value;
  try { localStorage.setItem(ARTWORK_KEY, value); } catch {}
  globalThis.document?.dispatchEvent(new Event('musicy-artwork-policy'));
}

function notifyPolicy() {
  globalThis.document?.dispatchEvent(new CustomEvent('musicy-network-policy', { detail: { mode } }));
}

export function setOptionalNetworkEnabled(kind, enabled) {
  if (!optionalKinds.has(kind) || typeof enabled !== 'boolean' || optionalNetworkEnabled(kind) === enabled) return;
  optional[kind] = enabled;
  try { localStorage.setItem(OPTIONAL_KEY, JSON.stringify(optional)); } catch {}
  notifyPolicy();
}

export function decideRequest({ kind, trigger = 'userAction', mode: requestMode = mode, transport = network.transport,
  metered = network.metered, visible = false, local = false, download = false } = {}) {
  if (local) return { decision: 'allow', reason: 'local' };
  if (requestMode === 'offline') return { decision: 'block', reason: 'offline' };
  if (kind === 'art') {
    if (artwork === 'off') return { decision: 'block', reason: 'art-disabled' };
    if (requestMode === 'saver' && artwork !== 'on') return { decision: 'block', reason: 'art-saver' };
    if (requestMode === 'saver' && !visible) return { decision: 'defer', reason: 'art-not-visible' };
  }
  if (kind === 'update' && download && (transport !== 'wifi' || metered !== false)) {
    return { decision: 'defer', reason: 'unmetered-wifi' };
  }
  if (trigger === 'background') {
    if (requestMode === 'saver') return { decision: 'defer', reason: 'saver-background' };
    if (!optionalNetworkEnabled(kind)) return { decision: 'block', reason: 'optional-disabled' };
  }
  return { decision: 'allow', reason: 'online' };
}

export function setNetworkMode(value) {
  if (!MODES.has(value) || value === mode) return;
  mode = value;
  if (mode === 'offline') {
    for (const controller of pending) controller.abort();
  }
  try { localStorage.setItem(KEY, mode); } catch {}
  notifyPolicy();
}

function localAsset(src, base) {
  try {
    const url = new URL(src, base);
    return ['blob:', 'data:'].includes(url.protocol)
      || (url.origin === new URL(base).origin && !/^\/(?:api|musicy-native)(?:\/|$)/.test(url.pathname));
  } catch { return false; }
}

export function allowArtwork(src, base = globalThis.location?.href, { visible = false } = {}) {
  if (!src) return false;
  if (localAsset(src, base)) return true;
  try {
    const url = new URL(src, base);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return false;
  } catch { return false; }
  return decideRequest({ kind: 'art', visible }).decision === 'allow';
}

export function allowsNetworkRequest(input, base = globalThis.location?.href) {
  if (mode !== 'offline') return true;
  return localAsset(typeof input === 'object' && input?.url ? input.url : input, base);
}

// App realm defence in depth; local packaged resources remain available.
export function installNetworkPolicy() {
  if (!globalThis.fetch || globalThis.fetch.musicyPolicy) return;
  globalThis.window?.addEventListener('musicy-native-network', event => {
    const detail = event.detail;
    const transport = ['wifi', 'mobile', 'vpn', 'other'].includes(detail?.transport) ? detail.transport : 'unknown';
    const metered = typeof detail?.metered === 'boolean' ? detail.metered : null;
    if (network.transport === transport && network.metered === metered) return;
    network = { transport, metered };
    globalThis.document?.dispatchEvent(new Event('musicy-network-transport'));
  });
  const original = globalThis.fetch.bind(globalThis);
  const guarded = function(input, options) {
    if (!allowsNetworkRequest(input)) {
      return Promise.reject(new DOMException('Offline-only mode: online request blocked.', 'AbortError'));
    }
    const target = typeof input === 'object' && input?.url ? input.url : input;
    const base = globalThis.location?.href;
    if (localAsset(target, base)) return original(input, options);
    if (base && privateHistoryEnabled()) {
      try {
        const url = new URL(target, base);
        if (url.origin === new URL(base).origin && url.pathname.startsWith('/api/')) {
          const headers = new Headers(options?.headers ?? input?.headers);
          headers.set('X-Musicy-Private', '1');
          options = { ...options, headers };
        }
      } catch {}
    }
    const controller = new AbortController();
    const upstream = options?.signal ?? input?.signal;
    const onAbort = () => controller.abort(upstream.reason);
    if (upstream?.aborted) onAbort();
    else upstream?.addEventListener('abort', onAbort, { once: true });
    pending.add(controller);
    return Promise.resolve().then(() => original(input, { ...options, signal: controller.signal })).finally(() => {
      pending.delete(controller);
      upstream?.removeEventListener('abort', onAbort);
    });
  };
  guarded.musicyPolicy = true;
  globalThis.fetch = guarded;
}
