// Chart queue entries are metadata-only references. The local audio is resolved
// solely when the chosen occurrence is played.
import { recordingMatchKey } from './search-keys.js';
import { durationMatches, recordingVersion } from './recording-match.js';
import { chartRecordingMetadata } from './recording-metadata.js';

const key = value => typeof value === 'string' ? recordingMatchKey(value) : '';
export function matchesChartOccurrence(current, chartId, index, trackId) {
  if (!current) return false;
  if (current.chartOrigin) return current.chartOrigin.id === chartId && current.chartOrigin.index === index;
  return Boolean(!current.playlistOrigin && trackId && current.id === trackId);
}
export function chartLocalCandidates(row, tracks) {
  const title = key(row?.title), artist = key(row?.artist);
  if (!title || !artist || artist === 'unknown artist') return [];
  const version = recordingVersion(row);
  const byId = new Map();
  for (const track of tracks || []) {
    if (track?.sourceType !== 'device' || !/^device-[\w-]+$/.test(track.id) ||
        track.recordingId !== 'recording:' + track.id || track.playable === false) continue;
    if (key(track.title) !== title || key(track.artist) !== artist ||
        recordingVersion(track) !== version) continue;
    if (row.duration > 0 && !durationMatches(row.duration, track.duration)) continue;
    if (row.album && track.album && key(row.album) !== key(track.album)) continue;
    byId.set(track.id, track);
  }
  return [...byId.values()];
}

// No audio, network requests, background prefetch, or persistent match cache.
// The library is read once per explicit action; repeated chart occurrences stay separate.
export async function resolveChartRows(rows, readLibrary, { signal, onProgress = () => {} } = {}) {
  const ensureActive = () => { if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError'); };
  ensureActive();
  const library = await readLibrary();
  ensureActive();
  const result = [];
  for (const [index, row] of rows.entries()) {
    ensureActive();
    const candidates = chartLocalCandidates(row, library.tracks);
    result.push({ index, row, candidates, track: candidates.length === 1 ? candidates[0] : null });
    onProgress(index + 1, rows.length);
  }
  ensureActive();
  return result;
}

export function chartPlayableSelection(results, selectedIndex, selectedTrack) {
  const playable = results.map(result => result.index === selectedIndex && selectedTrack
    ? { ...result, track: selectedTrack } : result).filter(result => result.track);
  return { tracks: playable.map(result => result.track),
    startIndex: playable.findIndex(result => result.index === selectedIndex),
    skipped: results.length - playable.length };
}

export function isChartReference(track) {
  return track?.sourceType === 'chart-local' && /^chart-local-[a-f0-9]{16}$/.test(track.id || '') &&
    typeof track.title === 'string' && Boolean(track.title.trim()) && typeof track.artist === 'string';
}
function stableKey(text) {
  let a=2166136261, b=2246822519;
  for (const ch of text) {
    const n=ch.codePointAt(0);
    a=Math.imul(a^n,16777619); b=Math.imul(b^n,3266489917);
  }
  return (a>>>0).toString(16).padStart(8,'0')+(b>>>0).toString(16).padStart(8,'0');
}
export function chartQueueEntries(chart) {
  return (chart?.tracks || []).map((row,index) => {
    const chartOrigin = { id: String(chart.id), index };
    // The chart API returns the same yt-<videoId> identity as catalog search.
    // Preserve it so the normal player can resolve the selected recording.
    // Cached metadata from older versions may lack a usable recording ID.
    const metadata = chartRecordingMetadata(row);
    if (metadata.videoId) return { ...metadata, chartOrigin, sourceType: 'ytmusic', sourceLabel: 'YouTube Music' };
    return {
      ...metadata,
      id: 'chart-local-' + stableKey(JSON.stringify([chart.id, index, row.title, row.artist, row.album, row.duration])),
      sourceType: 'chart-local', chartOrigin, sourceLabel: metadata.sourceLabel || 'Chart metadata'
    };
  });
}
// Explicitly local only, with zero network calls and no audio for any other row.
// Strict matching happens when playback selects this reference (including Next).
export async function loadChartLocalReference(ref, readLibrary, readFile, signal) {
  const active=()=>{ if(signal?.aborted) throw new DOMException('Cancelled','AbortError'); };
  active();
  if (!isChartReference(ref) && !ref.chartOrigin) throw new Error('Invalid chart recording.');
  const library=await readLibrary();
  active();
  const candidates=chartLocalCandidates(ref,library.tracks);
  if(candidates.length!==1) throw new DOMException('Recording unavailable in Musicy.', 'RecordingUnavailableError');
  const track=candidates[0];
  const file=await readFile(track.recordingId);
  active();
  if(!file?.blob || !file.local || file.temporary) throw new DOMException('Recording unavailable in Musicy.', 'RecordingUnavailableError');
  return { blob: file.blob, local: true, matchedTrack: track, sourceLabel: 'On device' };
}
