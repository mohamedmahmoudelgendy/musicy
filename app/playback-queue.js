import { makeId } from './ids.js';

const QUEUE_HISTORY_LIMIT = 5;

export function makeQueueEntry(track) {
  return {
    uid: makeId('q'),
    id: track.id,
    recordingId: track.recordingId,
    artistId: track.artistId,
    title: track.title,
    artist: track.artist,
    album: track.album || '',
    duration: Number(track.duration) || 0,
    format: track.format || '',
    sourceType: track.sourceType,
    sourceLabel: track.sourceLabel,
    metadataSources: Array.isArray(track.metadataSources) ? [...track.metadataSources] : undefined,
    sourceUrl: track.sourceUrl || '',
    artworkUrl: track.artworkUrl || '',
    accent: track.accent || ''
  };
}

export function trimQueueHistory(queue, index, repeatMode) {
  if (repeatMode === 'all' || index <= QUEUE_HISTORY_LIMIT) return index;
  queue.splice(0, index - QUEUE_HISTORY_LIMIT);
  return QUEUE_HISTORY_LIMIT;
}

export function restoreUpcomingOrder(upcoming, original) {
  const order = new Map(original.map((uid, index) => [uid, index]));
  return [...upcoming].sort((a, b) => (order.get(a.uid) ?? Infinity) - (order.get(b.uid) ?? Infinity));
}

export function insertPlayNextOrder(original, upcoming, entry) {
  const remaining = new Set(upcoming.map(track => track.uid));
  const index = original.findIndex(uid => remaining.has(uid));
  if (index < 0) original.push(entry.uid);
  else original.splice(index, 0, entry.uid);
}
