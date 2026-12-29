import { combineSignals } from './abort.js';
import { catalogStore } from './catalog-store.js';
import { fetchAuthorizedRecording, manualSaveActive } from './device.js';
import { smartDownloadAllowed } from './network-policy.js';
import { resolveRecording } from './offline-audio.js';
import { playbackPreference } from './playback-preferences.js';
import { recordingFileKey } from './recording-match.js';
import { SMART_AGE } from './smart-cache.js';
import { privateHistoryEnabled, privateHistoryRevision } from './storage.js';

const HISTORY_KEY = 'musicy-smart-listens';
const HISTORY_LIMIT = 200;

export function recordQualifiedListen(key, { now = Date.now(), storage = globalThis.localStorage } = {}) {
  if (!key || privateHistoryEnabled(storage)) return false;
  try {
    const previous = JSON.parse(storage.getItem(HISTORY_KEY) || '[]');
    const history = new Map((Array.isArray(previous) ? previous : []).filter(row =>
      Array.isArray(row) && typeof row[0] === 'string' && Array.isArray(row[1])
    ).map(([key, dates]) => [key, dates.filter(date => Number.isFinite(date) && date <= now && now - date < SMART_AGE)
      .sort((a, b) => b - a).slice(0, 2)]).filter(([, dates]) => dates.length));
    const dates = [now, ...(history.get(key) || [])].slice(0, 2);
    history.set(key, dates);
    storage.setItem(HISTORY_KEY, JSON.stringify([...history].sort((a, b) => b[1][0] - a[1][0]).slice(0, HISTORY_LIMIT)));
    return dates.length === 2;
  } catch { return false; }
}

export function advanceListening(previous, next, elapsed) {
  const delta = next.position - previous.position;
  if (next.playing && previous.playing && !next.buffering && !previous.buffering && !next.seeking
      && delta > 0 && elapsed > 0 && elapsed <= 5 && delta <= elapsed * 1.15 + 0.1) return Math.min(delta, elapsed);
  return 0;
}

export function bindSmartOffline(getTrack) {
  let current;
  let job;
  const eligible = () => playbackPreference('smartOffline') && !privateHistoryEnabled()
    && smartDownloadAllowed() && !manualSaveActive();
  function cancelIfIneligible() {
    if (!eligible()) job?.abort();
  }
  function check() {
    if (!eligible()) throw new DOMException('Smart saving is paused.', 'AbortError');
  }

  async function save(track) {
    if (job || !eligible() || track.sourceType === 'device' || track.playable === false) return;
    const controller = new AbortController();
    job = controller;
    const signal = combineSignals(controller.signal, AbortSignal.timeout(180000));
    try {
      const local = await resolveRecording(track, signal, { localOnly: true }).catch(error => {
        if (error.name !== 'OfflineRecordingError') throw error;
      });
      signal.throwIfAborted();
      if (local?.blob?.size) return;
      const file = await fetchAuthorizedRecording(track, { signal, automatic: true, check });
      check();
      signal.throwIfAborted();
      if (file) await catalogStore.cacheFile(recordingFileKey(track), file, { smart: true, signal });
    } catch {
      // A background save must never interrupt playback.
    } finally {
      if (job === controller) job = undefined;
    }
  }

  document.addEventListener('musicy-playback-state', ({ detail }) => {
    const time = performance.now();
    if (!detail.listenId || !detail.id || detail.loading || !detail.playing) job?.abort();
    if (!detail.listenId) {
      current = undefined;
      return;
    }
    if (current?.id !== detail.listenId) {
      job?.abort();
      current = { id: detail.listenId, elapsed: 0, historyRevision: privateHistoryRevision(),
        private: privateHistoryEnabled(), qualified: false };
    }
    if (!playbackPreference('smartOffline') || privateHistoryEnabled() || current.private
        || current.historyRevision !== privateHistoryRevision()) {
      current.previous = undefined;
      return;
    }
    if (!current.qualified && detail.reason === 'timeupdate' && current.previous) {
      current.elapsed += advanceListening(current.previous, detail, (time - current.time) / 1000);
      if (detail.duration > 0 && current.elapsed >= Math.min(60, detail.duration / 2)) {
        current.qualified = true;
        const track = getTrack();
        if (track && track.sourceType !== 'device' && recordQualifiedListen(recordingFileKey(track))) void save({ ...track });
      }
    }
    current.previous = detail.seeking || !detail.playing || detail.buffering ? undefined : detail;
    current.time = time;
  });
  for (const event of ['visibilitychange', 'musicy-network-policy', 'musicy-network-transport',
    'musicy-playback-preference', 'musicy-private-history', 'musicy-manual-offline-save']) {
    document.addEventListener(event, cancelIfIneligible);
  }
  document.addEventListener('musicy-temporary-audio-cleared', () => job?.abort());
  document.addEventListener('musicy-listening-history-cleared', ({ detail: track }) => {
    job?.abort();
    current = undefined;
    try {
      if (!track) localStorage.removeItem(HISTORY_KEY);
      else {
        const rows = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]');
        localStorage.setItem(HISTORY_KEY, JSON.stringify(rows.filter(([key]) => key !== recordingFileKey(track))));
      }
    } catch {}
  });
  globalThis.navigator?.connection?.addEventListener?.('change', cancelIfIneligible);
}
