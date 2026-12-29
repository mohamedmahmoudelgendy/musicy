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
