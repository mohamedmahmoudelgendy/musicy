import { makeId } from './ids.js';

const QUEUE_HISTORY_LIMIT = 5;
let queueSequence = 0;

export function makeQueueEntry(track) {
  return {
    uid: makeId('q') + '-' + (++queueSequence).toString(36),
    id: track.id,
    recordingId: track.recordingId,
    artistId: track.artistId,
    title: track.title,
    artist: track.artist,
    album: track.album || '',
    duration: Number(track.duration) || 0,
    format: track.format || '',
    variant: track.variant,
    sourceType: track.sourceType,
    chartOrigin: typeof track.chartOrigin?.id === 'string' && Number.isSafeInteger(track.chartOrigin.index)
      ? { id: track.chartOrigin.id, index: track.chartOrigin.index } : undefined,
    playlistOrigin: typeof track.playlistOrigin?.id === 'string' && typeof track.playlistOrigin.occurrenceId === 'string'
      ? { id: track.playlistOrigin.id, occurrenceId: track.playlistOrigin.occurrenceId } : undefined,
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


// Original shuffle order records queue occurrences, never recording IDs.
// Preserve known order; prune removed/trimmed entries and append missing legacy entries.
export function reconcileShuffleOrder(queue, original) {
  const remaining = new Set(queue.map(track => track.uid));
  const order = original.filter(uid => remaining.delete(uid));
  for (const track of queue) if (remaining.delete(track.uid)) order.push(track.uid);
  return order;
}

export function ensureQueueUids(queue) {
  const seen = new Set();
  for (const track of queue) {
    if (typeof track.uid !== 'string' || !track.uid || seen.has(track.uid)) {
      let uid = makeId('q') + '-' + (++queueSequence).toString(36);
      while (seen.has(uid)) uid += '-' + seen.size;
      track.uid = uid;
    }
    seen.add(track.uid);
  }
}

export function randomizedOrder(items, random = Math.random) {
  const shuffled = [...items];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  return shuffled;
}

// A manual move is a deliberate edit of order even during shuffle. Place
// the occurrence next to its destination anchor in the original order.
export function moveShuffleOccurrence(original, queue, uid, direction) {
  const order = reconcileShuffleOrder(queue, original).filter(item => item !== uid);
  const index = queue.findIndex(track => track.uid === uid);
  if (index < 0) return order;
  const anchor = queue[direction > 0 ? index - 1 : index + 1]?.uid;
  const at = order.indexOf(anchor);
  if (at >= 0) order.splice(at + (direction > 0 ? 1 : 0), 0, uid);
  else if (direction > 0) order.push(uid);
  else order.unshift(uid);
  return order;
}

export function collectionEntries(id, tracks) {
  return tracks.map(({ chartOrigin, ...track }, index) => ({
    ...track, playlistOrigin: { id, occurrenceId: track.occurrenceId || JSON.stringify([track.id, index]) }
  }));
}

export function matchesPlaylistOccurrence(track, { id, occurrenceId }) {
  return track?.playlistOrigin?.id === id && track.playlistOrigin.occurrenceId === occurrenceId;
}

export function toggleCollectionPlayback(player, origin, id, start) {
  const snapshot = player.snapshot;
  if (snapshot[origin]?.id === id) {
    if (!snapshot.loading) player.togglePlayPause();
  } else start();
}

export function sameTrackList(queue, tracks) {
  if (queue.length !== tracks.length) return false;
  const key = track => JSON.stringify([track.id, track.chartOrigin?.id, track.chartOrigin?.index,
    track.playlistOrigin?.id, track.playlistOrigin?.occurrenceId]);
  const counts = new Map();
  for (const track of tracks) {
    const identity = key(track);
    counts.set(identity, (counts.get(identity) || 0) + 1);
  }
  for (const track of queue) {
    const identity = key(track);
    const count = counts.get(identity) || 0;
    if (!count) return false;
    counts.set(identity, count - 1);
  }
  return true;
}
