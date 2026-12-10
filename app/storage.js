import { isAlbumatyTrack, isCatalogTrack } from './catalog.js';

const APP_STATE_KEY = 'sonora_music_state_v2';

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
      lastPosition: currentIndex >= 0 && typeof parsed.lastPosition === 'number' ? Math.max(0, parsed.lastPosition) : 0,
      likedTracks: albumatyTracks(parsed.likedTracks),
      playlists: cleanPlaylists(parsed.playlists),
      recentTracks: albumatyTracks(parsed.recentTracks)
    };
  } catch {
    return null;
  }
}

export function saveAppState(state) {
  try {
    const { queue, currentIndex } = cleanQueue(state.queue, state.currentIndex);
    localStorage.setItem(APP_STATE_KEY, JSON.stringify({
      queue,
      currentIndex,
      volume: state.volume ?? 0.85,
      muted: Boolean(state.muted),
      repeatMode: state.repeatMode || 'off',
      lastPosition: currentIndex >= 0 ? state.lastPosition || 0 : 0,
      likedTracks: albumatyTracks(state.likedTracks),
      playlists: cleanPlaylists(state.playlists),
      recentTracks: albumatyTracks(state.recentTracks).slice(0, 12)
    }));
    return true;
  } catch {
    return false;
  }
}
