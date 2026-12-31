import { collectionThumbnail } from './collection-artwork.js';
import { els } from './app-dom.js';
import { isLiked, state } from './app-state.js';
import { albumatyArtworkUrl } from './catalog.js';
import { appendArtwork, el, formatTime, updateRangeFill, visibleSourceLabel } from './ui-elements.js';
import { icon } from './vendor-ui.js';
import { allowArtwork } from './network-policy.js';
import { translate as t } from './interface-preferences.js';

export function showTrackLoading() {
  showPlaybackSource('Loading recording…');
}

export function showPlaybackSource(label) {
  const visible = visibleSourceLabel(label);
  els.deckSourceBadge.textContent = visible;
  els.deckSourceBadge.hidden = !visible;
  const sidebar = document.getElementById('nowPlayingSource');
  sidebar.textContent = visible;
  sidebar.hidden = !visible;
}

export function showAlbumatyPlaybackError(item, message) {
  showPlaybackSource(t(message));
  updatePlayPauseUI(false);
}

export function updateDeckUI(item) {
  els.nowPlayingArt.replaceChildren();
  els.nowPlayingTitle.textContent = item?.title || 'Nothing playing';
  els.nowPlayingArtist.textContent = item?.artist || '';
  els.nowPlayingArtist.hidden = !item?.artist;
  if (item) appendArtwork(els.nowPlayingArt, item.artworkUrl || albumatyArtworkUrl(item.id));
  if (!item) {
    els.deckTitle.textContent = 'Choose a track to play';
    els.deckArtist.textContent = 'Search for music';
    showPlaybackSource('Idle');
    els.deckArt.style.backgroundImage = '';
    els.deckEq.style.display = 'flex';
    els.currentTimeLabel.textContent = '0:00';
    els.durationLabel.textContent = '0:00';
    els.seekSlider.value = 0;
    els.seekSlider.max = 100;
    updateRangeFill(els.seekSlider);
    updateDeckLikeButton();
    return;
  }

  els.deckTitle.textContent = item.title;
  const artist = el('button','track-credit-link',item.artist || 'Unknown artist');
  artist.type='button';
  artist.onclick=()=>document.dispatchEvent(new CustomEvent('alpha-artist',{detail:item}));
  els.deckArtist.replaceChildren(artist);
  const sidebarArtist = artist.cloneNode(true);
  sidebarArtist.onclick = artist.onclick;
  els.nowPlayingArtist.replaceChildren(sidebarArtist);
  showPlaybackSource(item.sourceLabel && 'Catalog · '+item.sourceLabel);
  els.durationLabel.textContent = item.duration ? formatTime(item.duration) : '0:00';

  updateDeckArtwork(item);

  updateDeckLikeButton();

  if ('mediaSession' in navigator && !window.MusicyPlayback) {
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: item.title,
        artist: item.artist,
        album: item.album || ''
      });
    } catch {
      // Ignore MediaSession errors
    }
  }
}

export function updateDeckArtwork(item) {
  const artworkUrl = item && (item.artworkUrl || albumatyArtworkUrl(item.id));
  const allowed = allowArtwork(artworkUrl);
  els.deckArt.style.backgroundImage = allowed ? `url("${artworkUrl}")` : '';
  els.deckEq.style.display = allowed ? 'none' : 'flex';
}

export function showRestoredPosition(position, item) {
  if (!item) return;
  const duration = Number(item.duration) || 0;
  const time = Math.max(0, Math.min(Number(position) || 0, duration || Number(position) || 0));
  els.currentTimeLabel.textContent = formatTime(time);
  els.seekSlider.max = String(duration || Math.max(100, time));
  els.seekSlider.value = String(time);
  updateRangeFill(els.seekSlider);
}

export function updateDeckLikeButton() {
  const cur = state.queue[state.currentIndex];
  const liked = cur ? isLiked(cur.id) : false;
  els.deckLikeBtn.disabled = els.deckAddPlaylistBtn.disabled = !cur || cur.sourceType === 'official';
  els.deckLikeBtn.replaceChildren(icon(liked ? 'check-circle' : 'heart'));
  els.deckLikeBtn.setAttribute('aria-pressed', String(liked));
  els.deckLikeBtn.classList.toggle('liked', liked);
}

export function updatePlayPauseUI(isPlaying) {
  els.playIcon.hidden = isPlaying;
  els.pauseIcon.hidden = !isPlaying;
  const message = isPlaying ? 'Pause' : 'Play';
  const label = t(message);
  els.playPauseBtn.dataset.label = els.playPauseBtn.dataset.tooltip = message;
  els.playPauseBtn.title = label;
  els.playPauseBtn.setAttribute('aria-label', label);
  els.deckEq.classList.toggle('playing', isPlaying);
  renderTrackListsPlayingState(isPlaying);
}

export function updateTrackPlayButton(button, isPlaying) {
  const label = t(isPlaying ? 'Pause {title}' : 'Play {title}', { title: button.dataset.trackTitle });
  if (button.title === label) return;
  button.title = label;
  button.setAttribute('aria-label', label);
  button.replaceChildren(icon(isPlaying ? 'pause' : 'play', { filled: true }));
}

export function updateTransportAvailability(player) {
  const hasTracks = state.queue.length > 0;
  els.playerShuffleBtn.disabled = state.queue.length < 2;
  els.prevBtn.disabled = !hasTracks;
  els.playPauseBtn.disabled = !hasTracks || player.isLoading;
  const next = state.queue[player.nextTrackIndex()];
  document.dispatchEvent(new Event('musicy-transport'));
  els.nextBtn.disabled = !next;
  const preview = document.getElementById('mobileUpNextTrack');
  preview.replaceChildren();
  if (next) {
    const details = el('span', 'mobile-row-info');
    const title = el('strong', '', next.title);
    title.dir = 'auto';
    const artist = el('small', '', next.artist);
    artist.dir = 'auto';
    details.append(title, artist);
    preview.append(collectionThumbnail(next.artworkUrl), details, el('span', 'mobile-row-tail', '›'));
  } else {
    preview.append(el('small', '', t('Queue is empty')));
  }
}

export function updateRepeatUI(player) {
  const modes = { off: 'Off', all: 'All tracks', one: 'Current track' };
  const label = `Repeat: ${modes[state.repeatMode]}`;
  els.repeatBtn.replaceChildren(icon(state.repeatMode === 'one' ? 'repeat-one' : 'repeat'));
  els.repeatBtn.title = label;
  els.repeatBtn.setAttribute('aria-label', label);
  els.repeatBtn.classList.toggle('active', state.repeatMode !== 'off');
  updateTransportAvailability(player);
}

function renderTrackListsPlayingState(isPlaying) {
  const current = state.queue[state.currentIndex];
  document.querySelectorAll(':is(.track-row,.playlist-item)[data-track-id]:not([data-playlist-origin],[data-chart-index])').forEach((row) => {
    row.classList.toggle('playing', isPlaying && row.dataset.trackId === current?.id);
  });
  document.querySelectorAll('[data-track-play]').forEach((button) => {
    updateTrackPlayButton(button, isPlaying && button.dataset.trackPlay === current?.id);
  });
  document.querySelectorAll('[data-queue-play]').forEach((button) => {
    updateTrackPlayButton(button, isPlaying && button.dataset.queuePlay === current?.uid);
  });
}
