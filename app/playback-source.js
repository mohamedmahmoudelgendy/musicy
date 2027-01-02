import { matchesSmartAudio } from './smart-cache.js';
import { isChartReference, loadChartLocalReference } from './chart-actions.js';
import { durationMatches, recordingFileKey, recordingFileMatchKey, recordingVersion } from './recording-match.js';
import { recordingMatchKey } from './search-keys.js';

export async function findSavedRecording(track, signal, { readSaved, matchingSavedFiles }) {
  const keys = new Set([recordingFileKey(track), 'recording:' + track.id]);
  for (const id of keys) {
    const stored = await readSaved(id).catch(() => null);
    signal.throwIfAborted();
    if (stored?.blob?.size && !stored.temporary
        && (stored.variant === undefined || stored.variant === recordingVersion(track))) return stored;
  }
  // References with no video ID can only be linked by an unambiguous local match.
  if (!isChartReference(track) || !matchingSavedFiles) return;
  const matches = (await matchingSavedFiles(recordingFileMatchKey(track)).catch(() => []))
    .filter(file => file?.blob?.size && !file.temporary && track.duration > 0
      && file.variant === recordingVersion(track) && durationMatches(track.duration, file.duration)
      && (!track.album || !file.album || recordingMatchKey(file.album) === recordingMatchKey(track.album)));
  signal.throwIfAborted();
  if (matches.length === 1) return matches[0];
}

export async function selectPlaybackSource(track, signal,
  { mode, readLibrary, readFile, readSaved = readFile, matchingSavedFiles, readCatalog, getLoadedCatalog,
    candidates, readTemporary, removeTemporary, touchTemporary, online = () => mode !== 'offline' },
  { playback = false, candidateSignal = signal, networkSignal, localOnly = false, retryBudget } = {}) {
  signal.throwIfAborted();
  const offline = mode === 'offline';
  const chartReference = isChartReference(track);
  if (track.sourceType === 'chart-local' && !chartReference) throw new Error('Invalid chart recording.');
  const readLocal = item => findSavedRecording(item, signal, { readSaved, matchingSavedFiles });
  let stored = await readLocal(track);
  if (stored) return stored;
  if (chartReference || track.chartOrigin) {
    try {
      return await loadChartLocalReference(track, readLibrary, readFile, signal);
    } catch (error) {
      signal.throwIfAborted();
      if (error.name !== 'RecordingUnavailableError') throw error;
    }
  }
  if (track.sourceType === 'device') throw new Error('This local audio copy is unavailable.');
  const id = recordingFileKey(track);
  const temporary = await readTemporary?.(id).catch(() => null);
  signal.throwIfAborted();
  let smart;
  if (['smart-import', 'smart-provider-download'].includes(temporary?.provenance)) {
    if (matchesSmartAudio(temporary, track)) {
      smart = temporary;
      if (playback) void touchTemporary?.(id).catch(() => {});
    } else void removeTemporary?.(id).catch(() => {});
  }
  const catalog = getLoadedCatalog?.() || (!smart && !offline && !localOnly && !chartReference
    ? await readCatalog().catch(() => null) : null);
  signal.throwIfAborted();
  const indexed = catalog?.recording(track.id);
  if (indexed && recordingVersion(indexed) === recordingVersion(track)
      && recordingFileKey(indexed) !== recordingFileKey(track)) {
    stored = await readLocal(indexed);
    if (stored) return stored;
  }
  const remote = () => ({ sources: candidates(track, indexed, catalog?.artist(track.artistId),
    networkSignal?.() || candidateSignal, retryBudget) });
  if (smart) {
    const invalidateTemporary = () => { void removeTemporary?.(id).catch(() => {}); };
    return playback ? { ...smart, invalidateTemporary, recoverTemporary: () => {
      invalidateTemporary();
      return online() ? remote() : undefined;
    } } : smart;
  }
  if (offline || localOnly) {
    throw Object.assign(new Error('Recording unavailable offline.'), { name: 'OfflineRecordingError' });
  }
  for (const key of new Set([recordingFileKey(track), indexed?.recordingId, 'recording:' + track.id].filter(Boolean))) {
    const temporary = await readFile(key).catch(() => null);
    signal.throwIfAborted();
    if (temporary?.temporary && !['smart-import', 'smart-provider-download'].includes(temporary.provenance) && temporary.blob?.size) return playback
      ? { ...temporary, recoverTemporary: () => online() ? remote() : undefined }
      : temporary;
  }
  return remote();
}
