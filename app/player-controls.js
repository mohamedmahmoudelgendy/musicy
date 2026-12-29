import { els } from './app-dom.js';
import { persist, state } from './app-state.js';
import { saveResumePosition } from './storage.js';
import { bindSystemPlayback } from './system-playback.js';
import { formatTime, updateRangeFill } from './ui-elements.js';
import { bindWindowsTransport } from './windows-transport.js';
import { mobilePlayerQuery } from './mobile-player.js';
import { showAlbumatyPlaybackError, updatePlayPauseUI, updateRepeatUI } from './player-view.js';
import { icon } from './vendor-ui.js';

export function updateVolumeUI() {
  els.volumeSlider.value = String(state.volume);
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
  let isSeeking = false;
  let lastSavedPos = 0;
  window.addEventListener('pagehide', () => { if (els.audioEl.src) saveResumePosition(state.queue[state.currentIndex], els.audioEl.currentTime); });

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
  bindFullscreen(els.fullscreenBtn);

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
    state.repeatMode = order[(order.indexOf(state.repeatMode) + 1) % order.length];
    updateRepeatUI(player);
    persist();
  });

  els.seekSlider.addEventListener('input', () => {
    isSeeking = true;
    updateRangeFill(els.seekSlider);
    els.currentTimeLabel.textContent = formatTime(Number(els.seekSlider.value));
  });
  els.seekSlider.addEventListener('change', () => {
    const t = Number(els.seekSlider.value);
    if (Number.isFinite(t)) {
      els.audioEl.currentTime = t;
      persist(t);
    }
    isSeeking = false;
  });

  els.volumeSlider.addEventListener('input', () => {
    state.volume = Number(els.volumeSlider.value);
    state.muted = state.volume === 0;
    els.audioEl.volume = state.volume;
    els.audioEl.muted = state.muted;
    updateVolumeUI();
    persist();
  });
  els.muteBtn.addEventListener('click', () => {
    state.muted = !state.muted;
    els.audioEl.muted = state.muted;
    updateVolumeUI();
    persist();
  });

  // Audio Events
  els.audioEl.addEventListener('play', () => updatePlayPauseUI(true));
  els.audioEl.addEventListener('pause', () => {
    updatePlayPauseUI(false);
    persist();
  });
  els.audioEl.addEventListener('ended', () => player.playNext(true));
  els.audioEl.addEventListener('error', () => {
    const track = state.queue[state.currentIndex];
    if (!player.isLoading && !player.recoverPlayback() && track) showAlbumatyPlaybackError(track);
  });
  els.audioEl.addEventListener('loadedmetadata', () => {
    const dur = els.audioEl.duration;
    if (Number.isFinite(dur) && dur > 0) {
      els.seekSlider.max = String(dur);
      els.durationLabel.textContent = formatTime(dur);
      updateRangeFill(els.seekSlider);
    }
  });
  els.audioEl.addEventListener('timeupdate', () => {
    if (isSeeking) return;
    const cur = els.audioEl.currentTime || 0;
    const dur = els.audioEl.duration;
    if (Number.isFinite(dur) && dur > 0) {
      els.seekSlider.max = String(dur);
      els.durationLabel.textContent = formatTime(dur);
    }
    els.seekSlider.value = String(cur);
    updateRangeFill(els.seekSlider);
    els.currentTimeLabel.textContent = formatTime(cur);
    if (Date.now() - lastSavedPos > 10000) {
      lastSavedPos = Date.now();
      saveResumePosition(state.queue[state.currentIndex], cur);
    }
  });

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
