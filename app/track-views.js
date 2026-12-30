import { els } from './app-dom.js';
import { isLiked, state } from './app-state.js';
import { albumatyArtworkUrl } from './catalog.js';
import { updateTrackPlayButton } from './player-view.js';
import { metadataSources } from './search-metadata.js';
import { appendArtwork, appendSourceBadge, el, formatTime, iconButton } from './ui-elements.js';
import { icon } from './vendor-ui.js';
import { translate } from './interface-preferences.js';
import { showOfflineSave } from './offline-audio.js';
import { matchesPlaylistOccurrence } from './playback-queue.js';

export function createOfflineSaveButton(getTracks, label) {
  const button = iconButton('download', translate(label), () => showOfflineSave(getTracks()),
    { className: 'btn btn-secondary icon-action' });
  button.dataset.label = button.dataset.tooltip = label;
  return button;
}

export function addTrackArtwork(container, track) {
  appendArtwork(container, track.artworkUrl || albumatyArtworkUrl(track.id));
}

export function createTrackViews({ player, toggleLike, openPlaylistPicker, trackContextMenu }) {
  function isTrackPlaying(track) {
    return state.queue[state.currentIndex]?.id === track.id && !els.audioEl.paused && !els.audioEl.ended;
  }

  function bindTrackPlayback(container, track, className, onChoose, playFromList, playlistOrigin) {
    const isCurrent = () => playlistOrigin ? matchesPlaylistOccurrence(player.snapshot, playlistOrigin)
      : state.queue[state.currentIndex]?.id === track.id;
    const activate = () => {
      if (track.playable === false) return;
      onChoose?.(track);
      if (playlistOrigin && player.snapshot.loading && player.snapshot.playlistOrigin?.id === playlistOrigin.id) return;
      if (isCurrent() && (!playFromList || playlistOrigin)) player.togglePlayPause();
      else {
        if (playFromList) playFromList();
        else player.playTrackImmediately(track);
        if (matchMedia('(max-width: 819px)').matches) document.getElementById('mobilePlayerOpenBtn').click();
      }
    };
    const button = iconButton('play', `Play ${track.title}`, activate, { className, filled: true });
    if (track.playable === false) { button.disabled = true; button.title = 'Recording unavailable'; }
    if (playlistOrigin) {
      button.dataset.playlistPlay = '';
      button.dataset.unplayable = String(track.playable === false);
    } else button.dataset.trackPlay = track.id;
    button.dataset.trackTitle = track.title;
    if (track.playable !== false) updateTrackPlayButton(button, playlistOrigin
      ? isCurrent() && player.snapshot.playing : isTrackPlaying(track));
    container.addEventListener('click', (event) => {
      if (event.target instanceof Element && !event.target.closest('button, a')) activate();
    });
    return button;
  }

  function queueButton(track) {
    return iconButton('queue-add', translate('Add {track} to queue', { track: track.title }),
      () => player.enqueueTrack(track, false));
  }

  function paintLike(button) {
    const liked = isLiked(button.dataset.trackLike);
    const pressed = String(liked);
    if (button.getAttribute('aria-pressed') !== pressed) {
      button.setAttribute('aria-pressed', pressed);
      button.classList.toggle('liked', liked);
      button.replaceChildren(icon('heart', { filled: liked }));
    }
    button.title = translate(liked ? 'Remove from Liked Songs' : 'Save to Liked Songs');
    button.setAttribute('aria-label', translate('Like {track}', { track: button.dataset.trackTitle }));
  }

  function refreshLikes() {
    for (const button of document.querySelectorAll('[data-track-like]')) paintLike(button);
  }

  function libraryButtons(track) {
    if (track.sourceType === 'official') return [];
    const like = el('button', 'icon-btn icon-action');
    like.type = 'button';
    like.dataset.trackLike = track.id;
    like.dataset.trackTitle = track.title;
    like.addEventListener('click', () => toggleLike(track));
    paintLike(like);
    const playlist = iconButton('playlist-add', translate('Add {track} to playlist', { track: track.title }),
      () => openPlaylistPicker(track));
    playlist.dataset.trackPlaylist = '';
    return [like, playlist];
  }

  function buildTrackCard(track) {
    const card = el('div', 'media-card');
    const menuOptions = { play: item => player.playTrackImmediately(item) };
    trackContextMenu.attach(card, () => track, menuOptions);
    const art = el('div', 'card-art');
    art.style.background = track.accent || 'linear-gradient(135deg, #0d9488, #1e293b)';
    addTrackArtwork(art, track);
    for (const source of metadataSources(track)) appendSourceBadge(art, source);

    art.appendChild(bindTrackPlayback(card, track, 'card-play-fab'));

    const info = el('div');
    info.append(
      el('div', 'card-title', track.title),
      el('div', 'card-sub', `${track.artist} • ${formatTime(track.duration)}`)
    );

    const footer = el('div', 'card-footer');
    const actions = el('div', 'card-actions');
    actions.append(...libraryButtons(track), queueButton(track), trackContextMenu.moreButton(track, menuOptions));
    footer.append(actions);

    card.append(art, info, footer);
    return card;
  }

  function buildTrackRow(track, { onRemoveFromContext = null, artworkFallback = true, renderCredits, onChoose, playFromList, playlistOrigin } = {}) {
    const row = el('div', 'track-row');
    const queueTrack = playlistOrigin ? { ...track, chartOrigin: undefined, playlistOrigin } : track;
    const playBtn = bindTrackPlayback(row, track, 'row-play-btn', onChoose, playFromList, playlistOrigin);
    const menuOptions = { play: item => {
      if (playlistOrigin) playBtn.click();
      else { onChoose?.(item); if (playFromList) playFromList(); else player.playTrackImmediately(item); }
    },
      ...(onRemoveFromContext ? { remove: onRemoveFromContext, removeLabel: 'Remove from playlist' } : {}) };
    trackContextMenu.attach(row, () => queueTrack, menuOptions);
    row.dataset.trackId = track.id;
    if (track.recordingId) row.dataset.recordingId = track.recordingId;
    if (playlistOrigin) {
      row.dataset.playlistOrigin = playlistOrigin.id;
      row.dataset.playlistOccurrence = playlistOrigin.occurrenceId;
    } else row.classList.toggle('playing', isTrackPlaying(track));

    const art = el('div', 'row-art');
    art.style.background = track.accent || 'linear-gradient(135deg, #1e293b, #0f172a)';
    art.append(icon('music'));
    if (artworkFallback) addTrackArtwork(art, track);
    else appendArtwork(art, track.artworkUrl);

    const meta = el('div', 'row-meta');
    meta.appendChild(el('div', 'row-title', track.title));
    const sub = el('div', 'row-sub');
    if (renderCredits) renderCredits(sub, art);
    else {
      const artist = el('button','track-credit-link',track.artist || 'Unknown artist');
      artist.type='button';
      artist.onclick=()=>document.dispatchEvent(new CustomEvent('alpha-artist',{detail:track}));
      sub.append(artist);
      for (const source of metadataSources(track)) appendSourceBadge(sub, source);
    }
    meta.appendChild(sub);
    if (playlistOrigin) {
      meta.firstElementChild.dir = 'auto';
      meta.append(el('small', 'playback-row-status'));
    }

    const dur = el('span', 'row-duration', track.duration ? formatTime(track.duration) : '');

    const actions = el('div', 'row-actions');
    actions.append(...libraryButtons(track), queueButton(queueTrack), trackContextMenu.moreButton(queueTrack, menuOptions));

    if (onRemoveFromContext) {
      actions.append(iconButton('close', `Remove ${track.title} from playlist`, onRemoveFromContext));
    }

    row.append(playBtn, art, meta, dur, actions);
    return row;
  }

  function renderRecent() {
    if (state.recentTracks.length === 0) {
      els.recentSection.hidden = true;
      return;
    }
    els.recentSection.hidden = false;
    els.homeRecentGrid.innerHTML = '';
    state.recentTracks.slice(0, 4).forEach((t) => els.homeRecentGrid.appendChild(buildTrackCard(t)));
  }

  return { buildTrackRow, renderRecent, libraryButtons, queueButton, refreshLikes };
}
