import { els } from './app-dom.js';
import { saveAppState } from './storage.js';

export const state = {
  accountName: null,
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

let guestLibrary;

export function useAccountLibrary(username, library) {
  if (username && !state.accountName) {
    guestLibrary = { likedTracks: state.likedTracks, playlists: state.playlists };
  }
  state.accountName = username;
  Object.assign(state, username ? library : guestLibrary);
  if (!username) guestLibrary = undefined;
}

export function persist(posOverride) {
  const pos = typeof posOverride === 'number' ? posOverride : (els.audioEl.currentTime || 0);
  saveAppState({
    queue: state.queue,
    currentIndex: state.currentIndex,
    volume: state.volume,
    muted: state.muted,
    repeatMode: state.repeatMode,
    lastPosition: pos,
    likedTracks: guestLibrary?.likedTracks ?? state.likedTracks,
    playlists: guestLibrary?.playlists ?? state.playlists,
    recentTracks: state.recentTracks
  });
}

export function isLiked(trackId) {
  return state.likedTracks.some((t) => t.id === trackId);
}

