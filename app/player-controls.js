import { showOfflineSave } from './offline-audio.js';
import { els } from './app-dom.js';
import { persist, state } from './app-state.js';
import { saveResumePosition } from './storage.js';
import { bindSystemPlayback } from './system-playback.js';
import { formatTime, updateRangeFill } from './ui-elements.js';
import { bindWindowsTransport } from './windows-transport.js';
import { mobilePlayerQuery } from './mobile-player.js';
import { updatePlayPauseUI, updateRepeatUI } from './player-view.js';
import { icon } from './vendor-ui.js';
import { translate as t } from './interface-preferences.js';
import { networkMode } from './network-policy.js';
import { isCatalogTrack } from './catalog.js';

// WeakMap avoids keeping buttons alive after a virtualized/search list rerenders.
const listShuffleButtons = new WeakMap();

function updateListShuffleButton(button) {
  const entry = listShuffleButtons.get(button);
  if (!entry) return;
  const { player, getTracks, isLoading } = entry;
  const active = player.shuffleActive;
  const tracks = getTracks() || [];
  const offline = networkMode() === 'offline';
  const local = tracks.filter(track => (offline || track?.sourceType === 'device')
    && isCatalogTrack(track) && track.playable !== false);
  button.disabled = isLoading?.() || (!active && local.length < 2);
  button.setAttribute('aria-pressed', String(active));
  const description = t(active ? 'Restore upcoming order' : offline ? 'Shuffle tracks' : 'Shuffle local tracks');
  button.title = description;
  button.setAttribute('aria-label', description);
}

export function refreshListShuffleButtons() {
  document.querySelectorAll('[data-list-shuffle]').forEach(updateListShuffleButton);
}

export function createListShuffleButton(player, getTracks, { isLoading } = {}) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'icon-btn icon-action collection-tool';
  button.dataset.listShuffle = '';
  button.append(icon('shuffle'));
  listShuffleButtons.set(button, { player, getTracks, isLoading });
  button.addEventListener('click', () => {
    if (!isLoading?.()) player.toggleListShuffle(getTracks());
    refreshListShuffleButtons();
  });
  updateListShuffleButton(button);
  return button;
}

export function updateVolumeUI() {
  const level = state.muted ? 0 : state.volume;
  els.volumeSlider.value = String(level);
  els.volumeSlider.setAttribute('aria-valuetext', Math.round(level * 100) + '%');
  document.getElementById('volumeDownBtn').disabled = level === 0;
  document.getElementById('volumeUpBtn').disabled = level === 1;
  updateRangeFill(els.volumeSlider);
  els.volIconHigh.hidden = state.muted || state.volume === 0;
  els.volIconMute.hidden = !els.volIconHigh.hidden;
  els.muteBtn.setAttribute('aria-pressed', String(state.muted));
}

function bindFullscreen(button) {
  if (!document.fullscreenEnabled) return;
  button.hidden = false;
  button.addEventListener('click', async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch {
      // The browser can disallow full screen after the control was rendered.
    }
  });
  document.addEventListener('fullscreenchange', () => {
    const fullscreen = Boolean(document.fullscreenElement);
    const label = fullscreen ? 'Exit full screen' : 'Enter full screen';
    button.replaceChildren(icon(fullscreen ? 'minimize' : 'maximize'));
    button.title = label;
    button.setAttribute('aria-label', label);
  });
}

export function bindPlayerControls(player, { toggleLike, openPlaylistPicker }) {
  document.addEventListener('musicy-playback-preference', event => {
    if (event.detail === 'smoothTransitions') player.transitionPreferenceChanged();
  });
  for (const event of ['musicy-private-history', 'musicy-audio-quality']) {
    document.addEventListener(event, () => player.transitionSettingsChanged());
  }
  document.addEventListener('visibilitychange', () => { if (document.hidden) player.cancelTransition(); });
  const transitionNetworkChanged = () => player.transitionNetworkChanged();
  document.addEventListener('musicy-network-policy', transitionNetworkChanged);
  document.addEventListener('musicy-network-transport', transitionNetworkChanged);
  window.addEventListener('offline', transitionNetworkChanged);
  navigator.connection?.addEventListener?.('change', transitionNetworkChanged);
  let isSeeking = false;
  let lastSavedPos = 0;
  window.addEventListener('pagehide', () => {
    player.cancelTransition();
    if (els.audioEl.src) saveResumePosition(state.queue[state.currentIndex], els.audioEl.currentTime);
  });

  els.playPauseBtn.addEventListener('click', () => player.togglePlayPause());
  els.nextBtn.addEventListener('click', () => player.playNext(false));
  const compactPlayer = matchMedia(mobilePlayerQuery);
  els.prevBtn.addEventListener('click', () => {
    const inMiniPlayer = compactPlayer.matches && els.prevBtn.closest('.player-bar');
    player.playPrev({ restartCurrent: !inMiniPlayer });
  });
  bindWindowsTransport(els.prevBtn, els.playPauseBtn, els.nextBtn);
  bindSystemPlayback({ audio: els.audioEl, player, getTrack: () => state.queue[state.currentIndex] });
  els.playerShuffleBtn.addEventListener('click', () => player.shuffleQueue());
  function updateShuffleControls() {
    const active = player.shuffleActive;
    els.playerShuffleBtn.disabled = !active && !player.canShuffleUpcoming;
    els.playerShuffleBtn.setAttribute('aria-pressed', String(active));
    const label = t(active ? 'Restore upcoming order' : 'Shuffle upcoming queue');
    els.playerShuffleBtn.setAttribute('aria-label', label);
    els.playerShuffleBtn.title = label;
    refreshListShuffleButtons();
  }
  for (const event of ['musicy-transport', 'musicy-shuffle-change', 'musicy-language']) {
    document.addEventListener(event, updateShuffleControls);
  }
  updateShuffleControls();
  bindFullscreen(els.fullscreenBtn);

  const saveOffline = document.getElementById('deckSaveOfflineBtn');
  saveOffline.onclick = () => {
    const track = state.queue[state.currentIndex];
    if (track) void showOfflineSave([{ ...track }]);
  };
  document.addEventListener('musicy-playback-state', ({ detail }) => {
    saveOffline.disabled = !detail.id;
  });
  els.deckLikeBtn.addEventListener('click', () => {
    const cur = state.queue[state.currentIndex];
    if (cur) toggleLike(cur);
  });
  els.deckAddPlaylistBtn.addEventListener('click', () => {
    const cur = state.queue[state.currentIndex];
    if (cur) openPlaylistPicker(cur);
  });

  els.repeatBtn.addEventListener('click', () => {
    const order = ['off', 'all', 'one'];
    player.cancelTransition();
    state.repeatMode = order[(order.indexOf(state.repeatMode) + 1) % order.length];
    updateRepeatUI(player);
    persist();
  });

  els.seekSlider.addEventListener('input', () => {
    player.beginSeek();
    isSeeking = true;
    updateRangeFill(els.seekSlider);
    els.currentTimeLabel.textContent = formatTime(Number(els.seekSlider.value));
  });
  els.seekSlider.addEventListener('change', () => {
    const t = Number(els.seekSlider.value);
    if (Number.isFinite(t) && player.snapshot.seekable) {
      els.audioEl.currentTime = t;
      persist(t);
    }
    isSeeking = false;
    player.notifyPlaybackState('seek');
  });

  function changeVolume(value) {
    const level = Math.min(1, Math.max(0, Math.round(value * 100) / 100));
    // Keep the last nonzero level so unmuting from zero restores audible sound.
    if (level > 0) state.volume = level;
    state.muted = level === 0;
    player.updatePlaybackVolume();
    updateVolumeUI();
  }
  // Saving the queue and library on each pointer move can stall a drag.
  els.volumeSlider.addEventListener('input', () => changeVolume(Number(els.volumeSlider.value)));
  els.volumeSlider.addEventListener('change', () => persist());
  for (const [id, step] of [['volumeDownBtn', -0.05], ['volumeUpBtn', 0.05]]) {
    document.getElementById(id).addEventListener('click', () => {
      changeVolume((state.muted ? 0 : state.volume) + step);
      persist();
    });
  }
  els.muteBtn.addEventListener('click', () => {
    changeVolume(state.muted || state.volume === 0 ? state.volume || 0.85 : 0);
    persist();
  });

  let selection;
  let playing;
  document.addEventListener('musicy-playback-state', ({ detail: snapshot }) => {
    const { uid, position, duration } = snapshot;
    if (selection !== uid || snapshot.loading) isSeeking = false;
    if (playing !== snapshot.playing || selection !== uid) {
      playing = snapshot.playing;
      updatePlayPauseUI(playing);
    }
    selection = uid;
    if (isSeeking) return;
    els.seekSlider.disabled = !snapshot.seekable;
    els.seekSlider.max = String(duration || 100);
    els.seekSlider.value = String(position);
    els.currentTimeLabel.textContent = formatTime(position);
    els.durationLabel.textContent = formatTime(duration);
    updateRangeFill(els.seekSlider);
    if (snapshot.reason === 'timeupdate' && els.audioEl.src && !snapshot.loading
        && Date.now() - lastSavedPos > 10000) {
      lastSavedPos = Date.now();
      saveResumePosition(state.queue[state.currentIndex], position);
    }
  });
  for (const event of ['play', 'playing', 'pause', 'seeking', 'seeked', 'loadedmetadata',
    'durationchange', 'timeupdate', 'emptied', 'waiting', 'stalled', 'canplay']) {
    els.audioEl.addEventListener(event, () => {
      player.notifyPlaybackState(event);
      if (event === 'pause' && !player.isLoading) persist();
    });
  }
  els.audioEl.addEventListener('ended', () => player.handleAudioEnded());
  els.audioEl.addEventListener('error', () => player.handleAudioError());

  document.addEventListener('keydown', (e) => {
    const control = e.target instanceof Element
      && e.target.closest('button, wa-button, a[href], input, textarea, select, [contenteditable]');
    if (e.defaultPrevented || control) return;
    if (e.code === 'Space') {
      e.preventDefault();
      player.togglePlayPause();
    }
  });
}
