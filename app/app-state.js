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
  shuffleOrder: null,
  likedTracks: [],
  playlists: [],
  recentTracks: []
};

let lastUid = null;
let lastPosition = 0;
export function persist(posOverride, changes = {}) {
  const pending = { ...state, ...changes };
  const track = pending.queue[pending.currentIndex];
  const uid = track?.uid || track?.id || null;
  const pos = typeof posOverride === 'number' ? posOverride : uid && els.audioEl.src ? (els.audioEl.currentTime || 0) : uid && uid === lastUid ? lastPosition : 0;
  const saved = saveAppState({
    queue: pending.queue,
    currentIndex: pending.currentIndex,
    volume: pending.volume,
    muted: pending.muted,
    repeatMode: pending.repeatMode,
    shuffleOrder: pending.shuffleOrder,
    lastPosition: pos,
    likedTracks: pending.likedTracks,
    playlists: pending.playlists,
    recentTracks: pending.recentTracks
  });
  if (saved) {
    lastUid = uid;
    lastPosition = pos;
    Object.assign(state, changes);
  } else {
    const status = document.getElementById('musicySaveStatus');
    if (status) status.textContent = 'Changes could not be saved. Export a library backup before closing.';
  }
  return saved;
}

export function isLiked(trackId) {
  return state.likedTracks.some((t) => t.id === trackId);
}

