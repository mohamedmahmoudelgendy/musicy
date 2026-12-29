import { listeningAudio } from './listening-cache.js';
import { catalogStore } from './catalog-store.js';
import { loadLocalCatalog } from './local-catalog.js';
import { resolveRecording } from './offline-audio.js';
import { chooseRecordingAudio } from './recording-audio.js';

export async function downloadRecording(track, { temporary = false } = {}) {
  const signal=AbortSignal.timeout(180000);
  const details=await resolveRecording(track,signal);
  const catalog = await loadLocalCatalog();
  const id = catalog.recording(track.id)?.recordingId || track.recordingId || 'recording:' + track.id;
  if (details.blob) {
    if (details.temporary && !temporary) {
      await catalogStore.saveFile(id, { title: track.title, artist: track.artist, blob: details.blob, local: true });
      await catalogStore.removeTemporaryAudio(details.id);
    }
    return;
  }
  const probe=new Audio();
  details.forDownload = true;
  try {
    while (!signal.aborted) {
      const source = await chooseRecordingAudio(probe, details, signal);
      try {
        const blob = await listeningAudio(source.downloadUrl || source.url, signal, { ...track, cacheId: id });
        const url = URL.createObjectURL(blob);
        try {
          await chooseRecordingAudio(probe,{sources:[{url}],local:true},signal);
        } finally {
          URL.revokeObjectURL(url);
        }
        const file = { title: track.title, artist: track.artist, sourceLabel: source.label, blob, local: true };
        if (temporary) await catalogStore.cacheFile(id, file);
        else await catalogStore.saveFile(id, file);
        return;
      } catch (error) {
        signal.throwIfAborted();
        if (error.name === 'QuotaExceededError') throw error;
        console.warn('Offline save failed',source.label,error.name);
      } finally {
        if (source.objectUrl) URL.revokeObjectURL(source.objectUrl);
      }
    }
    signal.throwIfAborted();
  } finally {
    probe.removeAttribute('src');
    probe.load();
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

async function validateDecoding(file) {
  const audio = new Audio();
  const url = URL.createObjectURL(file);
  try {
    await new Promise((resolve, reject) => {
      const failure = () => reject(Error('This device could not decode the audio file.'));
      audio.addEventListener('loadedmetadata', resolve, { once: true });
      audio.addEventListener('error', failure, { once: true });
      const timeout = setTimeout(failure, 5000);
      audio.addEventListener('loadedmetadata', () => clearTimeout(timeout), { once: true });
      audio.addEventListener('error', () => clearTimeout(timeout), { once: true });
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
