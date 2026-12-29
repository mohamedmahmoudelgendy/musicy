import { privateHistoryEnabled } from './storage.js';

// Enable per-tab diagnostics from the console with
// sessionStorage.setItem('musicy-playback-diagnostics', '1'), then reopen the page.
export function playbackDiagnostics() {
  if (privateHistoryEnabled()) return;
  try {
    if (globalThis.sessionStorage?.getItem('musicy-playback-diagnostics') !== '1') return;
  } catch { return; }
  const id = globalThis.crypto.randomUUID();
  const started = performance.now();
  return {
    record(stage, fields = {}) {
      if (privateHistoryEnabled()) return;
      document.dispatchEvent(new CustomEvent('musicy-audio-diagnostic', {
        detail: { id, stage, elapsedMs: Math.round(performance.now() - started), ...fields }
      }));
    },
    sourceUrl(url) {
      if (privateHistoryEnabled() || !/^\/api\/(?:youtube-audio\/|audio-file\?)/.test(url)) return url;
      return url + (url.includes('?') ? '&' : '?') + 'attempt=' + id;
    }
  };
}
