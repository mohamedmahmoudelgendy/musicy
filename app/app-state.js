import { els } from './app-dom.js';
import { saveAppState } from './storage.js';

export const state = {
  activeView: 'home',
  activeLibraryTab: 'playlists',
  activePlaylistId: null,
  queue: [],
  currentIndex: -1,
  volume: 0.85,
  muted: false,
  repeatMode: 'off',
  likedTracks: [],
  playlists: [],
  recentTracks: []
};

export function persist(posOverride) {
  const pos = typeof posOverride === 'number' ? posOverride : (els.audioEl.currentTime || 0);
  saveAppState({
    queue: state.queue,
    currentIndex: state.currentIndex,
    volume: state.volume,
    muted: state.muted,
    repeatMode: state.repeatMode,
    lastPosition: pos,
    likedTracks: state.likedTracks,
    playlists: state.playlists,
    recentTracks: state.recentTracks
  });
}

export function isLiked(trackId) {
  return state.likedTracks.some((t) => t.id === trackId);
}

