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
