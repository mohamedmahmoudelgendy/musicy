import { albumatyArtworkUrl } from './catalog.js';
import { els } from './app-dom.js';
import { persist, state } from './app-state.js';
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

function bindSystemPlayback(player) {
  const audio = els.audioEl;
  const commands = {
    play: () => { if (audio.paused) player.togglePlayPause(); },
    pause: () => audio.pause(),
    toggle: () => player.togglePlayPause(),
    previous: () => player.playPrev(),
    next: () => player.playNext(false),
    seek: position => {
      if (Number.isFinite(audio.duration) && Number.isFinite(position)) {
        audio.currentTime = Math.min(audio.duration, Math.max(0, position / 1000));
      }
    }
  };
  window.musicyMediaCommand = (action, position) => {
    if (Object.hasOwn(commands, action)) commands[action](position);
  };

  if ('mediaSession' in navigator && !window.MusicyPlayback) {
    for (const [action, callback] of Object.entries({
      play: commands.play, pause: commands.pause, previoustrack: commands.previous,
      nexttrack: commands.next, seekto: event => commands.seek(event.seekTime * 1000)
    })) {
      try { navigator.mediaSession.setActionHandler(action, callback); } catch {}
    }
  }
  if (!window.MusicyPlayback) return;

  let lastUpdate = 0;
  function update(event) {
    const now = performance.now();
    if (event?.type === 'timeupdate' && now - lastUpdate < 1500) return;
    lastUpdate = now;
    const track = state.queue[state.currentIndex];
    const image = track?.artworkUrl || (track && albumatyArtworkUrl(track.id));
    window.MusicyPlayback.update(JSON.stringify(track ? {
      title: track.title, artist: track.artist,
      artwork: image ? new URL(image, location.href).href : '',
      playing: !audio.paused && !audio.ended,
      position: Math.round((audio.currentTime || 0) * 1000),
      duration: Math.round((Number.isFinite(audio.duration) ? audio.duration : track.duration || 0) * 1000),
      next: player.nextTrackIndex() !== -1
    } : {}));
  }
  for (const event of ['playing', 'pause', 'ended', 'seeked', 'loadedmetadata', 'timeupdate', 'emptied']) {
    audio.addEventListener(event, update);
  }
  document.addEventListener('musicy-transport', update);
}

export function bindPlayerControls(player, { toggleLike, openPlaylistPicker }) {
  let isSeeking = false;
  let lastSavedPos = 0;

  els.playPauseBtn.addEventListener('click', () => player.togglePlayPause());
  els.nextBtn.addEventListener('click', () => player.playNext(false));
  const compactPlayer = matchMedia(mobilePlayerQuery);
  els.prevBtn.addEventListener('click', () => {
    const inMiniPlayer = compactPlayer.matches && els.prevBtn.closest('.player-bar');
    player.playPrev({ restartCurrent: !inMiniPlayer });
  });
  bindWindowsTransport(els.prevBtn, els.playPauseBtn, els.nextBtn);
  bindSystemPlayback(player);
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
    if (Date.now() - lastSavedPos > 1500) {
      lastSavedPos = Date.now();
      persist(cur);
    }
  });

  if ('mediaSession' in navigator) {
    try {
      navigator.mediaSession.setActionHandler('play', () => els.audioEl.play().catch(() => {}));
      navigator.mediaSession.setActionHandler('pause', () => els.audioEl.pause());
      navigator.mediaSession.setActionHandler('previoustrack', () => player.playPrev());
      navigator.mediaSession.setActionHandler('nexttrack', () => player.playNext(false));
    } catch {
      // Ignore unsupported handlers
    }
  }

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
