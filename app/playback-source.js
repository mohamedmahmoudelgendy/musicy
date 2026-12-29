import { isChartReference, loadChartLocalReference } from './chart-actions.js';

export async function selectPlaybackSource(track, signal,
  { mode, readLibrary, readFile, readCatalog, getLoadedCatalog, candidates }) {
  signal.throwIfAborted();
  const offline = mode === 'offline';
  if (track.sourceType === 'chart-local') {
    if (!isChartReference(track)) throw new Error('Invalid chart recording.');
    try {
      return await loadChartLocalReference(track, readLibrary, readFile, signal);
    } catch (error) {
      signal.throwIfAborted();
      if (error.name !== 'NotAllowedError') throw error;
      if (offline) throw new Error(error.message);
      return { sources: candidates(track, null, null, signal) };
    }
  }
  const localOnly = offline || track.sourceType === 'device';
  let catalog;
  if (track.sourceType !== 'device') {
    catalog = offline ? getLoadedCatalog?.() : await readCatalog().catch(() => null);
  }
  signal.throwIfAborted();
  const indexed = catalog?.recording(track.id);
  const ids = new Set([track.recordingId, indexed?.recordingId, 'recording:' + track.id].filter(Boolean));
  for (const id of ids) {
    const stored = await readFile(id).catch(() => null);
    signal.throwIfAborted();
    if (stored?.blob && (!localOnly || !stored.temporary)) return stored;
  }
  if (localOnly) throw new Error(offline ? 'Offline-only mode: attach or import a local audio file first.'
    : 'This local audio copy is unavailable.');
  return { sources: candidates(track, indexed, catalog?.artist(track.artistId), signal) };
}
