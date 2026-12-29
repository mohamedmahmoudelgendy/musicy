import { isCatalogTrack } from './catalog.js';

const APP_STATE_KEY = 'sonora_music_state_v2';
const RESUME_KEY = 'musicy_resume_v1';
const PRIVATE_HISTORY_KEY = 'musicy-private-history';
export const HISTORY_AGE = 30 * 24 * 60 * 60 * 1000;
let historyRevision = 0;
export const privateHistoryRevision = () => historyRevision;

export function privateHistoryEnabled(storage) {
  try { return (storage ?? localStorage).getItem(PRIVATE_HISTORY_KEY) === '1'; }
  catch { return true; }
}

export function setPrivateHistory(enabled, storage) {
  try {
    (storage ?? localStorage).setItem(PRIVATE_HISTORY_KEY, enabled ? '1' : '0');
    historyRevision++;
    return true;
  } catch { return false; }
}

function shuffleOrder(queue, original) {
  if (!Array.isArray(original)) return null;
  const ids = new Set(queue.map(track => track.uid).filter(uid => typeof uid === 'string'));
  return original.filter(uid => ids.delete(uid));
}

function resumePosition(track, fallback) {
  try {
    const entry = JSON.parse(localStorage.getItem(RESUME_KEY));
    if (entry && track && entry.uid === (track.uid || track.id) && Number.isFinite(entry.position)) return Math.max(0, entry.position);
  } catch {}
  return fallback;
}

export function saveResumePosition(track, position) {
  if (!track || !Number.isFinite(position)) return false;
  try { localStorage.setItem(RESUME_KEY, JSON.stringify({uid: track.uid || track.id, position: Math.max(0, position)})); return true; }
  catch { return false; }
}

function albumatyTracks(items) {
  return Array.isArray(items) ? items.filter(isCatalogTrack) : [];
}

function cleanQueue(items, selectedIndex) {
  const queue = Array.isArray(items) ? items.filter(isCatalogTrack) : [];
  return { queue, currentIndex: queue.indexOf(items?.[selectedIndex]) };
}

function cleanPlaylists(items) {
  if (!Array.isArray(items)) return [];
  return items.flatMap((playlist) => {
    if (typeof playlist?.id !== 'string' || typeof playlist.name !== 'string') return [];
    const { id, name, coverUrl, kind, collectionId, artist } = playlist;
    const tracks = albumatyTracks(playlist.tracks);
    if (id === 'pl-starter' && name === 'Chill Demo Mix') {
      return tracks.length ? [{ id, name: 'Chill Mix', coverUrl, tracks }] : [];
    }
    return [{ id, name, coverUrl, tracks, ...(kind === 'album' ? { kind, collectionId, artist } : {}) }];
  });
}

export function loadSavedAppState() {
  try {
    const parsed = JSON.parse(localStorage.getItem(APP_STATE_KEY));
    if (!parsed || typeof parsed !== 'object') return null;

    const { queue, currentIndex } = cleanQueue(parsed.queue, parsed.currentIndex);
    return {
      queue,
      currentIndex,
      volume: typeof parsed.volume === 'number' ? Math.min(1, Math.max(0, parsed.volume)) : 0.85,
      muted: Boolean(parsed.muted),
      repeatMode: parsed.repeatMode === 'one' || parsed.repeatMode === 'all' ? parsed.repeatMode : 'off',
      shuffleOrder: shuffleOrder(queue, parsed.shuffleOrder),
      lastPosition: currentIndex >= 0 ? resumePosition(queue[currentIndex], typeof parsed.lastPosition === 'number' ? Math.max(0, parsed.lastPosition) : 0) : 0,
      likedTracks: albumatyTracks(parsed.likedTracks),
      playlists: cleanPlaylists(parsed.playlists),
      recentTracks: albumatyTracks(parsed.recentTracks)
    };
  } catch {
    return null;
  }
}

export function saveAppState(state) {
  const forStorage = tracks => tracks.map(track => {
    if (track.sourceType !== 'device' || !track.artworkUrl?.startsWith('data:image/')) return track;
    const { artworkUrl, ...metadata } = track;
    return metadata;
  });
  try {
    const { queue, currentIndex } = cleanQueue(state.queue, state.currentIndex);
    localStorage.setItem(APP_STATE_KEY, JSON.stringify({
      queue: forStorage(queue),
      currentIndex,
      volume: state.volume ?? 0.85,
      muted: Boolean(state.muted),
      repeatMode: state.repeatMode || 'off',
      shuffleOrder: shuffleOrder(queue, state.shuffleOrder),
      lastPosition: currentIndex >= 0 ? state.lastPosition || 0 : 0,
      likedTracks: forStorage(albumatyTracks(state.likedTracks)),
      playlists: cleanPlaylists(state.playlists).map(playlist => ({ ...playlist, tracks: forStorage(playlist.tracks) })),
      recentTracks: forStorage(albumatyTracks(state.recentTracks).slice(0, 12))
    }));
  } catch {
    return false;
  }
  // The full saved state is already committed. Resume storage is best effort.
  try {
    if (state.currentIndex >= 0) saveResumePosition(state.queue[state.currentIndex], state.lastPosition || 0);
    else localStorage.removeItem(RESUME_KEY);
  } catch {}
  return true;
}

export function reconcileDeviceTracks(library, tracks, deletedIds) {
  const deleted = new Set(deletedIds);
  const latest = new Map(tracks.map(track => [track.id, track]));
  function reconcile(entries) {
    return entries.filter(track => {
      if (track.sourceType !== 'device') return true;
      if (deleted.has(track.id)) return false;
      const found = latest.get(track.id);
      if (found) {
        const { title, artist, album, artworkUrl } = found;
        Object.assign(track, { title, artist, album, artworkUrl });
      }
      return true;
    });
  }
  const selected = library.queue[library.currentIndex];
  const queue = reconcile(library.queue);
  const currentIndex = queue.indexOf(selected);
  const playlists = library.playlists.map(playlist => {
    const tracks = reconcile(playlist.tracks);
    return tracks.length === playlist.tracks.length ? playlist : { ...playlist, tracks };
  });
  return {
    queue, currentIndex, playlists,
    likedTracks: reconcile(library.likedTracks),
    recentTracks: reconcile(library.recentTracks)
  };
}
