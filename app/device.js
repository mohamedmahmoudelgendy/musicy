import { combineSignals } from './abort.js';
import { catalogStore } from './catalog-store.js';
import { loadLocalCatalog } from './local-catalog.js';
import { matchesSmartAudio, SMART_FILE_BYTES, SMART_FREE_BYTES } from './smart-cache.js';
import { networkMode } from './network-policy.js';
import { authorizedRecordingDownloads, offlineRecordingEntry, resolveRecording } from './offline-audio.js';
import { durationMatches, recordingFileKey } from './recording-match.js';

function downloadLimit(available, declaredSize, maximum = MAX_IMPORT_BYTES) {
  if (declaredSize > available) throw new DOMException('Not enough app storage.', 'QuotaExceededError');
  if (declaredSize > maximum) throw Error('This recording exceeds the offline-save limit.');
  return Math.min(available, maximum);
}

async function readDownload(response, signal, { available, onSize, maximum }) {
  const type = response.headers.get('Content-Type')?.split(';')[0];
  const reader = response.body?.getReader();
  const abort = () => { void reader?.cancel().catch(() => {}); };
  signal.addEventListener('abort', abort, { once: true });
  try {
    signal.throwIfAborted();
    if (response.status !== 200 || !type?.startsWith('audio/') || !reader) throw Error('Download failed.');
    const size = Number(response.headers.get('Content-Length'));
    if (Number.isSafeInteger(size) && size > 0) onSize(size);
    const limit = downloadLimit(available, size, maximum);
    const chunks = [];
    let received = 0;
    while (true) {
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      received += value.byteLength;
      if (received > limit) downloadLimit(available, received, maximum);
      chunks.push(value);
    }
    if (!received || (size > 0 && received !== size)) throw Error('Download failed.');
    return new Blob(chunks, { type });
  } finally {
    signal.removeEventListener('abort', abort);
    abort();
  }
}

let manualSaves = 0;

export const manualSaveActive = () => manualSaves > 0;

async function smartStorageAvailable() {
  const estimate = await globalThis.navigator?.storage?.estimate?.().catch(() => null);
  return Number.isFinite(estimate?.quota) && Number.isFinite(estimate?.usage)
    ? Math.max(0, estimate.quota - estimate.usage - SMART_FREE_BYTES) : 0;
}

export async function fetchAuthorizedRecording(track, { signal, onSize = () => {},
  automatic = false, check = () => {} } = {}) {
  if (track.sourceType === 'device' || track.playable === false || networkMode() === 'offline') return;
  check();
  const estimate = automatic ? undefined : await globalThis.navigator?.storage?.estimate?.().catch(() => null);
  const available = automatic ? await smartStorageAvailable()
    : Number.isFinite(estimate?.quota) && Number.isFinite(estimate?.usage)
      ? Math.max(0, estimate.quota - estimate.usage) : Infinity;
  if (available === 0) throw new DOMException('Not enough app storage.', 'QuotaExceededError');
  check();
  signal.throwIfAborted();
  const sources = await authorizedRecordingDownloads(track, signal, { automatic });
  if (sources.length !== 1) return;
  const source = sources[0];
  const maximum = automatic ? SMART_FILE_BYTES : MAX_IMPORT_BYTES;
  const declaredSize = Number.isSafeInteger(source.downloadBytes) ? source.downloadBytes : 0;
  if (declaredSize > 0) onSize(declaredSize);
  downloadLimit(available, declaredSize, maximum);
  check();
  signal.throwIfAborted();
  const params = new URLSearchParams({ title: source.title, artist: source.artist });
  if (source.providerId) params.set('id', source.providerId);
  if (source.duration > 0) params.set('duration', source.duration);
  if (source.album) params.set('album', source.album);
  if (automatic) params.set('automatic', '1');
  const response = await fetch('/api/authorized-download?' + params, {
    signal, cache: 'no-store', credentials: 'omit', redirect: 'error'
  });
  const blob = await readDownload(response, signal, { available, onSize, maximum });
  const expectedDuration = Number(source.duration) || track.duration;
  const duration = typeof Audio === 'undefined' ? expectedDuration : await validateDecoding(blob, signal);
  if (!(duration > 0) || (expectedDuration > 0 && !durationMatches(expectedDuration, duration))) {
    throw Error('Download failed.');
  }
  if (automatic && blob.size > await smartStorageAvailable()) {
    throw new DOMException('Not enough app storage.', 'QuotaExceededError');
  }
  check();
  signal.throwIfAborted();
  return { ...offlineRecordingEntry(track), duration, sourceLabel: source.label, blob,
    ...(automatic ? { provenance: 'smart-provider-download', permission: source.permission, providerId: source.providerId }
      : { provenance: 'provider-download' }) };
}

export async function downloadRecording(track, { signal = new AbortController().signal, onSize } = {}) {
  const timeout = combineSignals(signal, AbortSignal.timeout(180000));
  manualSaves++;
  try {
    globalThis.document?.dispatchEvent(new Event('musicy-manual-offline-save'));
    const id = recordingFileKey(track);
    try {
      const local = await resolveRecording(track, timeout, { localOnly: true });
      if (local.blob?.size && !local.temporary) return 'saved';
      if (matchesSmartAudio(local, track) && await catalogStore.promoteSmartAudio(id, timeout)) return 'saved';
    } catch (error) {
      timeout.throwIfAborted();
      if (error.name !== 'OfflineRecordingError' && track.sourceType !== 'device') throw error;
    }
    const recording = await fetchAuthorizedRecording(track, { signal: timeout, onSize });
    if (!recording) return 'unavailable';
    await catalogStore.saveFile(id, recording, timeout);
    return 'saved';
  } finally {
    manualSaves--;
  }
}

export function offlineSaveEntries(tracks) {
  const rows = new Map();
  for (const track of tracks) {
    const id = recordingFileKey(track);
    if (!rows.has(id)) rows.set(id, { track, status: 'pending' });
  }
  return [...rows.values()];
}

export async function runOfflineSave(entries, signal, progress = () => {}, download = downloadRecording) {
  for (const entry of entries) {
    if (entry.status !== 'pending' && entry.status !== 'failed') continue;
    if (signal.aborted) return;
    entry.message = undefined;
    progress(entry);
    try {
      entry.status = await download(entry.track, { signal, onSize: bytes => progress(entry, bytes) });
    } catch (error) {
      if (signal.aborted) return;
      entry.status = 'failed';
      entry.message = error.name === 'QuotaExceededError' ? 'Not enough app storage.'
        : 'Download failed. You can retry.';
    }
    progress(entry);
  }
}

const MAX_IMPORT_BYTES = 60 * 1024 * 1024;

export function checkImportSize(file, available = Infinity) {
  if (!(file instanceof Blob) || !file.size) throw Error('Choose a nonempty local audio file.');
  if (file.size > MAX_IMPORT_BYTES) throw Error('Choose a local audio file up to 60 MB.');
  if (file.size > available) throw new DOMException('Not enough app storage.', 'QuotaExceededError');
}

async function fingerprintFile(file) {
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function validateDecoding(file, signal = new AbortController().signal) {
  const audio = new Audio();
  const url = URL.createObjectURL(file);
  try {
    return await new Promise((resolve, reject) => {
      const loaded = () => Number.isFinite(audio.duration) && audio.duration > 0
        ? finish(resolve, audio.duration) : failure();
      const failure = () => finish(reject, Error('This device could not decode the audio file.'));
      const aborted = () => finish(reject, signal.reason);
      function finish(settle, value) {
        clearTimeout(timer);
        signal.removeEventListener('abort', aborted);
        audio.removeEventListener('loadedmetadata', loaded);
        audio.removeEventListener('error', failure);
        settle(value);
      }
      const timer = setTimeout(failure, 5000);
      signal.addEventListener('abort', aborted, { once: true });
      if (signal.aborted) return aborted();
      audio.addEventListener('loadedmetadata', loaded, { once: true });
      audio.addEventListener('error', failure, { once: true });
      audio.preload = 'metadata';
      audio.src = url;
    });
  } finally {
    audio.removeAttribute('src');
    audio.load();
    URL.revokeObjectURL(url);
  }
}

function cleanTag(value, fallback, limit = 240) {
  const text = typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim() : '';
  return (text || fallback).slice(0, limit);
}

export async function editImportedTrack(id, { title, artist, album, artworkUrl }) {
  title = cleanTag(title, '');
  if (!title) throw Error('Enter a track title.');
  const update = {
    title,
    artist: cleanTag(artist, 'Unknown artist'),
    album: cleanTag(album, ''),
    artworkUrl: artworkUrl || ''
  };
  const result = await catalogStore.updateDeviceFile(id, update);
  await refreshDeviceIndex(id, result.directory);
  return result.track;
}

export async function deleteImportedTrack(id) {
  await catalogStore.removeDeviceFile(id);
  await refreshDeviceIndex(id);
}

async function refreshDeviceIndex(id, directory) {
  try {
    const catalog = await loadLocalCatalog();
    catalog.updateDeviceDirectory(id, directory);
  } catch { /* A subsequent open loads the committed library. */ }
}

export async function importFile(file) {
  const estimate = await globalThis.navigator?.storage?.estimate?.().catch(() => null);
  const available = Number.isFinite(estimate?.quota) && Number.isFinite(estimate?.usage) ? estimate.quota - estimate.usage : Infinity;
  checkImportSize(file, available);
  const { parseBlob } = await import('./catalog-audio-tags.js');
  const { common, format } = await parseBlob(file, { duration: true, skipCovers: true });
  if (!format?.codec || !Number.isFinite(format.duration) || format.duration <= 0) throw Error('Unsupported audio file.');
  if (!globalThis.crypto?.subtle) throw Error('Secure file identification is not available in this browser.');
  if (typeof Audio !== 'undefined') await validateDecoding(file);
  const fingerprint = await fingerprintFile(file);
  const { tracks } = await catalogStore.deviceLibrary();
  for (const legacy of tracks) {
    if (legacy.id.startsWith('device-sha256-')) continue;
    const stored = await catalogStore.file(legacy.recordingId);
    if (stored?.blob?.size === file.size && (stored.fingerprint || await fingerprintFile(stored.blob)) === fingerprint) {
      return { ...legacy, alreadyImported: true };
    }
  }
  const id = 'device-sha256-' + fingerprint;
  const track = {
    id, recordingId: 'recording:' + id,
    title: cleanTag(common?.title, cleanTag(file.name?.replace(/\.[^.]+$/, ''), 'Local audio')),
    artist: cleanTag(common?.artist, 'Unknown artist'),
    album: cleanTag(common?.album, ''), duration: format.duration,
    sourceType: 'device', sourceLabel: 'On device'
  };
  const result = await catalogStore.importDeviceFile(track, file, fingerprint);
  // Both records have committed before updating the in-memory search index.
  await refreshDeviceIndex(id, result.directory);
  return { ...result.track, alreadyImported: result.alreadyImported };
}
