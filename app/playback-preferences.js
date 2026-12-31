const overlapKey = 'musicy-smooth-seconds';
const fadeKey = 'musicy-fade-seconds';
export const overlapOptions = Object.freeze(Array.from({ length: 30 }, (_, i) => i + 1));

function seconds(key, fallback, storage) {
  try {
    const value = Number(storage?.getItem(key));
    if (overlapOptions.includes(value)) return value;
  } catch {}
  return fallback;
}

function saveSeconds(key, value, storage) {
  if (!overlapOptions.includes(value)) return false;
  try { storage.setItem(key, String(value)); }
  catch { return false; }
  globalThis.document?.dispatchEvent(new CustomEvent('musicy-playback-preference', { detail: 'smoothTransitions' }));
  return true;
}

export function overlapSeconds(storage = globalThis.localStorage) {
  return seconds(overlapKey, 10, storage);
}

export function setOverlapSeconds(value, storage = globalThis.localStorage) {
  return saveSeconds(overlapKey, value, storage);
}

export function fadeSeconds(storage = globalThis.localStorage) {
  // Temporarily shortening the window preserves the preferred fade for later.
  return Math.min(seconds(fadeKey, 2, storage), overlapSeconds(storage));
}

export function setFadeSeconds(value, storage = globalThis.localStorage) {
  return value <= overlapSeconds(storage) && saveSeconds(fadeKey, value, storage);
}

const keys = Object.freeze({
  smartOffline: 'musicy-smart-offline',
  smoothTransitions: 'musicy-smooth-transitions'
});

export function playbackPreference(name, storage = globalThis.localStorage) {
  if (!Object.hasOwn(keys, name)) return false;
  try { return storage?.getItem(keys[name]) === '1'; }
  catch { return false; }
}

export function setPlaybackPreference(name, enabled, storage = globalThis.localStorage) {
  if (!Object.hasOwn(keys, name)) return false;
  try { storage.setItem(keys[name], enabled ? '1' : '0'); }
  catch { return false; }
  globalThis.document?.dispatchEvent(new CustomEvent('musicy-playback-preference', { detail: name }));
  return true;
}
