import { combineSignals } from './abort.js';
import { privateHistoryEnabled } from './storage.js';

const KEY = 'musicy-network-mode-v1';
const ARTWORK_KEY = 'musicy-online-artwork-v1';
const OPTIONAL_KEY = 'musicy-optional-network-v1';
const MODES = new Set(['normal', 'saver', 'offline']);
const ARTWORK_POLICIES = new Set(['auto', 'on', 'off']);
const optionalKinds = new Set(['metadata', 'update']);
let mode = 'normal';
let artwork = 'auto';
let optional = {};
let network = { transport: 'unknown', metered: null, saveData: null };
let onlineScope = new AbortController();
let playbackActive = false;
try {
  const saved = localStorage.getItem(KEY);
  if (MODES.has(saved)) mode = saved;
  else {
    // Existing web installs leave this marker after initialization, even
    // when the user has never opened network settings.
    if (localStorage.getItem('musicy-collection-history-timed') === '1'
        || localStorage.getItem('sonora_music_state_v2')
        || localStorage.getItem('musicy-private-history') !== null) mode = 'saver';
    try { localStorage.setItem(KEY, mode); } catch {}
  }
  const savedArtwork = localStorage.getItem(ARTWORK_KEY);
  if (ARTWORK_POLICIES.has(savedArtwork)) artwork = savedArtwork;
  const storedOptional = JSON.parse(localStorage.getItem(OPTIONAL_KEY));
  if (storedOptional && typeof storedOptional === 'object') optional = storedOptional;
} catch {}

export function networkMode() { return mode; }
export function playbackNetworkAvailable() {
  return mode !== 'offline' && globalThis.navigator?.onLine !== false;
}
export function limitedDownloadNetwork() {
  return mode === 'saver' || network.metered !== false || !['wifi', 'other'].includes(network.transport)
    || network.saveData === true || globalThis.navigator?.connection?.saveData === true;
}

export function onlineTransitionAllowed() {
  return mode === 'normal' && !limitedDownloadNetwork() && !globalThis.document?.hidden
    && globalThis.navigator?.onLine !== false;
}

// Only a known playback ID can use the lighter mobile standby path. Keep
// searches, downloads, unknown connections and metered Wi-Fi out of it.
export function mobileStandbyAllowed() {
  return mode === 'normal' && network.transport === 'mobile' && network.saveData === false
    && globalThis.navigator?.connection?.saveData !== true && !globalThis.document?.hidden
    && globalThis.navigator?.onLine !== false;
}

export function smartDownloadAllowed({ requestMode = mode, transport = network.transport,
  metered = network.metered, saveData = network.saveData === true || globalThis.navigator?.connection?.saveData === true
    ? true : network.saveData ?? globalThis.navigator?.connection?.saveData,
  visible = !globalThis.document?.hidden, playing = playbackActive } = {}) {
  return requestMode === 'normal' && transport === 'wifi' && metered === false
    && saveData === false && visible && playing;
}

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
  if (trigger === 'background' || trigger === 'startup') {
    if (requestMode === 'saver') return { decision: 'defer', reason: 'saver-background' };
    if (!optionalNetworkEnabled(kind)) return { decision: 'block', reason: 'optional-disabled' };
    if (globalThis.document?.hidden || (trigger === 'background' && !playbackActive)) return { decision: 'defer', reason: 'idle' };
  }
  return { decision: 'allow', reason: 'online' };
}

export function setNetworkMode(value) {
  if (!MODES.has(value) || value === mode) return;
  mode = value;
  if (mode === 'offline') {
    onlineScope.abort();
    onlineScope = new AbortController();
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

// This endpoint only reads/writes the device's SQLite metadata database.
function localCatalogRequest(input, base) {
  try {
    const url = new URL(typeof input === 'object' && input?.url ? input.url : input, base);
    return url.origin === new URL(base).origin && url.pathname === '/api/catalog/metadata' && !url.search;
  } catch { return false; }
}

export function allowsNetworkRequest(input, base = globalThis.location?.href) {
  if (mode !== 'offline' || localCatalogRequest(input, base)) return true;
  return localAsset(typeof input === 'object' && input?.url ? input.url : input, base);
}

// App realm defence in depth; local packaged resources remain available.
export function installNetworkPolicy() {
  if (!globalThis.fetch || globalThis.fetch.musicyPolicy) return;
  globalThis.document?.addEventListener('musicy-playback-state', event => {
    const active = Boolean(event.detail?.playing);
    if (active === playbackActive) return;
    playbackActive = active;
    globalThis.document.dispatchEvent(new Event('musicy-network-activity'));
  });
  globalThis.window?.addEventListener('musicy-native-network', event => {
    const detail = event.detail;
    const transport = ['wifi', 'mobile', 'vpn', 'other'].includes(detail?.transport) ? detail.transport : 'unknown';
    const metered = typeof detail?.metered === 'boolean' ? detail.metered : null;
    const saveData = typeof detail?.saveData === 'boolean' ? detail.saveData : null;
    if (network.transport === transport && network.metered === metered && network.saveData === saveData) return;
    network = { transport, metered, saveData };
    globalThis.document?.dispatchEvent(new Event('musicy-network-transport'));
  });
  const original = globalThis.fetch.bind(globalThis);
  const guarded = function(input, options) {
    if (!allowsNetworkRequest(input)) {
      return Promise.reject(new DOMException('Offline-only mode: online request blocked.', 'AbortError'));
    }
    const target = typeof input === 'object' && input?.url ? input.url : input;
    const base = globalThis.location?.href;
    if (localAsset(target, base) || localCatalogRequest(target, base)) return original(input, options);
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
    const upstream = options?.signal ?? input?.signal;
    const signal = upstream ? combineSignals(upstream, onlineScope.signal) : onlineScope.signal;
    return Promise.resolve().then(() => original(input, { ...options, signal }));
  };
  guarded.musicyPolicy = true;
  globalThis.fetch = guarded;
}
