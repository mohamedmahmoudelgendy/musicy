import { libraryHistory, removeCollection } from './collection-history.js';
import { els } from './app-dom.js';
import { state } from './app-state.js';
import { collectionThumbnail, playlistArtwork } from './collection-artwork.js';
import { appendArtwork, el, iconButton, sourceBadge } from './ui-elements.js';
import { icon } from './vendor-ui.js';
import { setInterfaceMessage, translate as t } from './interface-preferences.js';
import { paintCollectionPlayButton, paintPlaybackIndicators } from './playback-indicator.js';
import { createListShuffleButton, refreshListShuffleButtons } from './player-controls.js';
import { networkMode } from './network-policy.js';
import { createOfflineSaveButton } from './track-views.js';
import { libraryTrackRows, moveLibraryTrack, playlistOccurrences, playlistQueueEntries, removeLibraryTracks } from './library-order.js';

function setLibraryTab(tab) {
  state.activeLibraryTab = tab;
  els.pillTabs.forEach((button) => {
    const active = button.dataset.libtab === tab;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  });
  els.libPanelPlaylists.hidden = tab !== 'playlists';
  els.libPanelLiked.hidden = tab !== 'liked';
  document.getElementById('libPanelDevice').hidden = tab !== 'device';
}

function libraryButton(label, callback) {
  const button = el('button', 'btn btn-secondary', label);
  button.type = 'button';
  button.onclick = callback;
  return button;
}

// Display controls reorder only the projection; stored playlist order changes
// exclusively through explicit move operations in Manage mode.
function createTrackToolbar(host, label, originalLabel, onChange) {
  const wrapper = el('div', 'library-track-toolbar');
  const search = el('input', 'library-track-filter');
  search.type = 'search';
  search.maxLength = 120;
  search.placeholder = 'Search ' + label.toLowerCase();
  search.setAttribute('aria-label', 'Search ' + label);
  search.dir = 'auto';
  const sort = el('select', 'library-track-sort');
  sort.setAttribute('aria-label', 'Sort ' + label);
  for (const [value, title] of [
    ['original', originalLabel], ['title', 'Title A-Z'], ['artist', 'Artist A-Z'], ['album', 'Album A-Z'],
    ['shortest', 'Shortest first'], ['longest', 'Longest first']
  ]) {
    const option = el('option', '', title);
    option.value = value;
    sort.append(option);
  }
  const status = el('p', 'library-track-status');
  status.setAttribute('role', 'status');
  wrapper.append(search, sort, status);
  host.before(wrapper);
  search.addEventListener('input', onChange);
  sort.addEventListener('change', onChange);
  return { wrapper, search, sort, status,
    rows: tracks => libraryTrackRows(tracks, search.value, sort.value),
    reset() { search.value = ''; sort.value = 'original'; },
    isOriginal: () => !search.value.trim() && sort.value === 'original'
  };
}

export function createLibraryView({ player, buildTrackRow, setView, onCollectionsChanged, openCollection, getCatalog }) {
  const saved = document.getElementById('mobileSavedTracks');
  const groups = document.getElementById('mobileLibraryGroups');
  const sort = document.getElementById('mobileLibrarySort');
  const mobile = matchMedia('(max-width: 819px)');
  let alphabetical = false;
  let deviceTracks = [];
  let deviceReady = false;
  let playlistId = null;
  let editing = false;
  const selected = new Set();
  const deviceHost = document.getElementById('alphaDevice');
  const importLabel = document.querySelector('.library-import-button');
  importLabel?.addEventListener('keydown', event => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      document.getElementById('alphaImport').click();
    }
  });

  const deviceTools = createTrackToolbar(deviceHost, 'On Device', 'Stored order', renderDeviceTracks);
  const likedTools = createTrackToolbar(els.likedSongsList, 'Favorites', 'Recently liked', () => renderFavorites(els.likedSongsList, likedTools));
  const libraryLikedTools = createTrackToolbar(els.libraryLikedList, 'Favorites', 'Recently liked', () => renderFavorites(els.libraryLikedList, libraryLikedTools));
  const playlistTools = createTrackToolbar(els.playlistTracksList, 'playlist', 'Playlist order', renderPlaylistTracks);
  const devicePlayAll = iconButton('play', t('Play all'), () => player.queueTrackList(deviceTools.rows(deviceTracks).map(({track}) => track)), { className: 'btn btn-primary icon-action collection-play', filled: true });
  devicePlayAll.dataset.label = devicePlayAll.dataset.tooltip = 'Play all';
  deviceTools.wrapper.append(devicePlayAll, createListShuffleButton(player, () => deviceTools.rows(deviceTracks).map(({track}) => track)));
  els.playAllLikedBtn.after(createListShuffleButton(player, () => state.likedTracks));
  els.playAllLikedLibBtn.after(createListShuffleButton(player, () => state.likedTracks));
  const saveLikedButtons = [els.playAllLikedBtn, els.playAllLikedLibBtn].map(button => {
    const save = createOfflineSaveButton(() => state.likedTracks, 'Save favorites for offline');
    button.parentElement.append(save);
    return save;
  });
  const savePlaylist = createOfflineSaveButton(() => currentPlaylist()?.tracks || [], 'Save playlist for offline');
  const playlistActions = document.getElementById('playlistActions');
  const playlistCancel = document.getElementById('playlistCancel');
  const playlistShuffle = createListShuffleButton(player, () => playlistQueueEntries(currentPlaylist()), {
    isLoading: () => playlistLoading(player.snapshot)
  });
  els.playPlaylistBtn.after(playlistShuffle);
  playlistActions.append(savePlaylist);

  let playlistHasPlayableTracks = false;
  let wasPlaylistLoading = false;
  function playlistLoading(snapshot) {
    return Boolean(snapshot.loading && snapshot.playlistOrigin?.id === state.activePlaylistId);
  }
  function syncPlaylistControls(snapshot = player.snapshot) {
    const loading = playlistLoading(snapshot);
    const playing = snapshot.playing && snapshot.playlistOrigin?.id === state.activePlaylistId;
    paintCollectionPlayButton(els.playPlaylistBtn, playing, 'Play playlist', 'Pause playlist');
    els.playPlaylistBtn.disabled = !playlistHasPlayableTracks || loading;
    els.queuePlaylistBtn.disabled = !playlistHasPlayableTracks;
    playlistCancel.hidden = !loading;
    playlistActions.setAttribute('aria-busy', String(loading));
    if (wasPlaylistLoading !== loading) {
      wasPlaylistLoading = loading;
      refreshListShuffleButtons();
    }
  }
  document.addEventListener('musicy-network-policy', () => {
    refreshListShuffleButtons();
    if (state.activeView === 'liked') renderFavorites(els.likedSongsList, likedTools);
    if (state.activeView === 'library') renderFavorites(els.libraryLikedList, libraryLikedTools);
  });
  document.addEventListener('musicy-playback-state', event => {
    if (state.activeView === 'playlist') syncPlaylistControls(event.detail);
  });
  document.addEventListener('musicy-language', () => {
    if (state.activeView === 'playlist') renderPlaylistTracks();
  });
  playlistCancel.onclick = () => {
    if (playlistLoading(player.snapshot)) player.pausePlayback();
  };
  const manageBar = el('div', 'playlist-manage-bar');
  const manage = libraryButton('Manage playlist', () => {
    editing = !editing;
    selected.clear();
    renderPlaylistTracks();
  });
  manage.setAttribute('aria-pressed', 'false');
  const selectVisible = libraryButton('Select visible', () => {
    const pl = currentPlaylist();
    if (!pl) return;
    for (const { track } of playlistTools.rows(pl.tracks)) selected.add(track.occurrenceId);
    renderPlaylistTracks();
  });
  const clearSelected = libraryButton('Clear selection', () => {
    selected.clear();
    renderPlaylistTracks();
  });
  const removeSelected = libraryButton('Remove selected', () => {
    const pl = currentPlaylist();
    if (!pl || !selected.size) return;
    if (!confirm('Remove ' + selected.size + ' selected track(s) from this playlist? Local audio files will be kept.')) return;
    savePlaylistTracks(pl, removeLibraryTracks(pl.tracks, selected));
  });
  const destination = el('select');
  destination.setAttribute('aria-label', 'Destination playlist');
  const moveSelected = libraryButton('Move selected', () => transferSelected(true));
  const addSelected = libraryButton('Copy selected', () => transferSelected(false));
  destination.addEventListener('change', () => {
    moveSelected.disabled = addSelected.disabled = !selected.size || !destination.value;
  });
  const manageStatus = el('p', 'library-track-status');
  manageStatus.setAttribute('role', 'status');
  const editorActions = el('div', 'playlist-manage-actions');
  editorActions.append(selectVisible, clearSelected, removeSelected, destination, addSelected, moveSelected, manageStatus);
  editorActions.hidden = true;
  manageBar.append(manage, editorActions);
  els.playlistTracksList.before(manageBar);

  function renderDeviceTracks() {
    const rows = deviceTools.rows(deviceTracks);
    devicePlayAll.disabled = !rows.length;
    refreshListShuffleButtons();
    deviceTools.status.textContent = deviceReady ? rows.length + ' of ' + deviceTracks.length + ' local files' : 'Loading local files...';
    deviceHost.replaceChildren(...rows.map(({ track }, position) => buildTrackRow(track, {
      playFromList: () => player.queueTrackList(rows.map(item => item.track), { startIndex: position, localSelection: true }),
      artworkFallback: false,
      renderCredits: sub => sub.append(el('span', '', track.artist || 'Unknown artist'), el('span', 'source-badge', 'On device'))
    })));
    if (!rows.length) deviceHost.append(el('div', 'empty-box', !deviceReady ? 'Loading local library...' :
      deviceTracks.length ? 'No matching local files.' : 'Import audio to add songs stored on this device.'));
  }

  function setDeviceTracks(tracks) {
    // This is the imported-file directory, not the separate favorites list.
    deviceTracks = Array.isArray(tracks) ? tracks.filter(track => track?.sourceType === 'device') : [];
    deviceReady = true;
    renderDeviceTracks();
  }

  function renderFavorites(host, tools) {
    for (const button of saveLikedButtons) button.disabled = !state.likedTracks.length;
    const rows = tools.rows(state.likedTracks);
    refreshListShuffleButtons();
    tools.status.textContent = rows.length + ' of ' + state.likedTracks.length + ' favorites';
    host.replaceChildren(...rows.map(({ track }, position) => buildTrackRow(track, {
      playFromList: track.sourceType === 'device' || networkMode() === 'offline'
        ? () => player.queueTrackList(rows.map(item => item.track),
          { startIndex: position, localSelection: networkMode() !== 'offline' }) : undefined
    })));
    if (!rows.length) host.append(el('div', 'empty-box', state.likedTracks.length ? 'No matching favorites.' :
      'Tap the heart icon to add favorites. Favorites are not necessarily stored audio files.'));
  }

  function currentPlaylist() {
    return state.playlists.find(pl => pl.id === state.activePlaylistId);
  }

  function savePlaylistTracks(playlist, tracks) {
    return onCollectionsChanged({ playlists: state.playlists.map(list => list === playlist ? { ...list, tracks } : list) }, true);
  }

  function transferSelected(move) {
    const source = currentPlaylist();
    const target = state.playlists.find(playlist => playlist.id === destination.value && playlist !== source);
    if (!source || !target || !selected.size) return;
    const additions = source.tracks.filter(track => selected.has(track.occurrenceId))
      .map(({ occurrenceId, ...track }) => track);
    const playlists = state.playlists.map(playlist => {
      if (playlist === target) return { ...target, tracks: playlistOccurrences([...target.tracks, ...additions]) };
      if (playlist === source && move) return { ...source, tracks: removeLibraryTracks(source.tracks, selected) };
      return playlist;
    });
    if (onCollectionsChanged({ playlists }, true)) {
      selected.clear();
      renderPlaylistTracks();
    }
  }

  function updateManageStatus(rows, pl) {
    manage.setAttribute('aria-pressed', String(editing));
    manage.textContent = editing ? 'Done' : 'Manage playlist';
    editorActions.hidden = !editing;
    selectVisible.disabled = !rows.length;
    clearSelected.disabled = removeSelected.disabled = !selected.size;
    const previousTarget = destination.value;
    const placeholder = el('option', '', 'Choose playlist');
    placeholder.value = '';
    destination.replaceChildren(placeholder, ...state.playlists.filter(list => list !== pl).map(list => {
      const option = el('option', '', list.name);
      option.value = list.id;
      return option;
    }));
    if ([...destination.options].some(option => option.value === previousTarget)) destination.value = previousTarget;
    moveSelected.disabled = addSelected.disabled = !selected.size || !destination.value;
    manageStatus.textContent = selected.size + ' selected. ' +
      (playlistTools.isOriginal() ? 'Use arrows to change saved order.' : 'Clear search and use Playlist order to reorder.');
    playlistTools.status.textContent = rows.length + ' of ' + pl.tracks.length +
      ' tracks. Search and sort change the display only.';
  }

  function renderPlaylistTracks() {
    const pl = currentPlaylist();
    if (!pl) return;
    pl.tracks = playlistOccurrences(pl.tracks);
    const ids = new Set(pl.tracks.map(track => track.occurrenceId));
    for (const id of selected) if (!ids.has(id)) selected.delete(id);
    const rows = playlistTools.rows(pl.tracks);
    refreshListShuffleButtons();
    updateManageStatus(rows, pl);
    setInterfaceMessage(els.playlistViewSummary, '{count} tracks', { count: pl.tracks.length });
    savePlaylist.disabled = !pl.tracks.length;
    playlistHasPlayableTracks = pl.tracks.some(track => track.playable !== false);
    syncPlaylistControls();
    const list = els.playlistTracksList;
    list.replaceChildren();
    if (!rows.length) {
      list.append(el('div', 'empty-box', pl.tracks.length ? 'No matching tracks.' :
        'This playlist is empty. Use Add to playlist on a song to add it here.'));
      return;
    }
    for (const { track, index } of rows) {
      const playlistOrigin = { id: pl.id, occurrenceId: track.occurrenceId };
      const row = buildTrackRow(track, {
        playlistOrigin,
        playFromList: () => {
          if (track.sourceType !== 'device' && networkMode() !== 'offline') {
            player.playTrackImmediately({ ...track, chartOrigin: undefined, playlistOrigin });
            return;
          }
          const actual = pl.tracks.findIndex(item => item.occurrenceId === track.occurrenceId);
          if (actual >= 0) player.queueTrackList(playlistQueueEntries(pl), { startIndex: actual, localSelection: networkMode() !== 'offline' });
        },
        onRemoveFromContext: () => {
          const actual = pl.tracks.findIndex(item => item.occurrenceId === track.occurrenceId);
          if (actual < 0 || !confirm('Remove this track from the playlist? Local audio files will be kept.')) return;
          savePlaylistTracks(pl, pl.tracks.filter(item => item.occurrenceId !== track.occurrenceId));
        }
      });
      const rank = el('span', 'collection-rank', String(index + 1));
      rank.setAttribute('aria-hidden', 'true');
      row.prepend(rank);
      if (!editing) {
        list.append(row);
        continue;
      }
      const wrapper = el('div', 'playlist-edit-row');
      const controls = el('div', 'playlist-edit-controls');
      const checkbox = el('input', 'playlist-select-track');
      checkbox.type = 'checkbox';
      checkbox.checked = selected.has(track.occurrenceId);
      checkbox.setAttribute('aria-label', 'Select ' + (track.title || 'track'));
      checkbox.onchange = () => {
        if (checkbox.checked) selected.add(track.occurrenceId);
        else selected.delete(track.occurrenceId);
        updateManageStatus(rows, pl);
      };
      const move = delta => {
        if (!playlistTools.isOriginal()) return;
        const actual = pl.tracks.findIndex(item => item.occurrenceId === track.occurrenceId);
        const tracks = [...pl.tracks];
        if (moveLibraryTrack(tracks, actual, actual + delta)) savePlaylistTracks(pl, tracks);
      };
      const up = iconButton('arrow-up', 'Move ' + track.title + ' up', () => move(-1));
      const down = iconButton('arrow-down', 'Move ' + track.title + ' down', () => move(1));
      up.disabled = !playlistTools.isOriginal() || index === 0;
      down.disabled = !playlistTools.isOriginal() || index === pl.tracks.length - 1;
      controls.append(checkbox, up, down);
      wrapper.append(row, controls);
      list.append(wrapper);
    }
    paintPlaybackIndicators(player.snapshot);
  }

  renderDeviceTracks();

  function renderMobileRows() {
    const savedArt = el('span', 'mobile-saved-art', icon('heart', { filled: true }));
    const savedInfo = el('span', 'mobile-row-info');
    savedInfo.append(el('strong', '', 'Favorites'), el('small', '', state.likedTracks.length + ' songs'));
    saved.replaceChildren(savedArt, savedInfo, el('span', 'mobile-row-tail', '›'));
    const tab = state.activeLibraryTab;
    const entries = [];
    if (tab === 'artists' || tab === 'albums') {
      const kind = tab === 'artists' ? 'artist' : 'album';
      for (const collection of libraryHistory(kind, state, getCatalog())) {
        entries.push({ name: collection.title, coverUrl: collection.artworkUrl, tracks: collection.tracks,
          label: kind === 'artist' ? 'Artist' : 'Album',
          detail: kind === 'album' ? collection.artist || '' : undefined,
          remove: () => removeCollection(kind, collection),
          open: () => openCollection(kind, collection) });
      }
    }
    if (tab === 'playlists' || tab === 'albums') {
      for (const playlist of state.playlists) {
        const album = playlist.kind === 'album';
        if (tab === 'albums' && !album) continue;
        entries.push({ ...playlist, label: album ? 'Album' : 'Playlist', open: () => tab === 'albums' ? openCollection('album', {
          id: playlist.collectionId, title: playlist.name, artist: playlist.artist || playlist.tracks[0]?.artist,
          artworkUrl: playlist.coverUrl, tracks: playlist.tracks
        }) : setView('playlist', playlist.id) });
      }
    }
    if (alphabetical) entries.sort((a, b) =>
      Number(Boolean(b.remove)) - Number(Boolean(a.remove)) || a.name.localeCompare(b.name));
    groups.replaceChildren();
    if (!entries.length) {
      const label = tab === 'artists' ? 'Artists you open or listen to will appear here.'
        : tab === 'albums' ? 'Albums you open, play or save will appear here.' : 'Create a playlist or save an album to see it here.';
      groups.append(el('p', 'mobile-library-empty', label));
    }
    let lastGroup;
    for (const entry of entries) {
      if (tab === 'albums') {
        const group = entry.remove ? 'Recently opened' : 'Saved albums';
        if (group !== lastGroup) groups.append(el('h2', 'mobile-library-group-title', group));
        lastGroup = group;
      }
      const row = el('button', 'mobile-library-row');
      row.type = 'button';
      const info = el('span', 'mobile-row-info');
      const name = el('strong', '', entry.name);
      name.dir = 'auto';
      const subtitle = entry.detail === undefined
        ? entry.label + (entry.tracks.length ? ' · ' + entry.tracks.length + (entry.tracks.length === 1 ? ' song' : ' songs') : '')
        : [entry.label, entry.detail].filter(Boolean).join(' · ');
      info.append(name, el('small', '', subtitle));
      row.append(collectionThumbnail(playlistArtwork(entry)), info, el('span', 'mobile-row-tail', '›'));
      row.onclick = entry.open;
      if (entry.remove) {
        const line = el('div', 'mobile-library-history-line');
        line.append(row, iconButton('close', 'Remove ' + entry.name + ' from history', entry.remove));
        groups.append(line);
      } else groups.append(row);
    }
    groups.hidden = tab === 'liked' || tab === 'device';
    sort.disabled = tab === 'device' || tab === 'liked';
  }

  document.addEventListener('musicy-history', () => {
    if (state.activeView === 'library') renderMobileRows();
  });
  saved.onclick = () => setView('liked');
  sort.onclick = () => {
    alphabetical = !alphabetical;
    sort.setAttribute('aria-pressed', String(alphabetical));
    sort.setAttribute('aria-label', alphabetical ? 'Show most recent first' : 'Sort by name');
    renderMobileRows();
  };
  mobile.addEventListener('change', () => {
    if (!mobile.matches && ['albums', 'artists'].includes(state.activeLibraryTab)) setLibraryTab('playlists');
    renderMobileRows();
  });

  function updateSidebarSelection() {
    for (const button of els.sidebarPlaylists.children) {
      button.classList.toggle('active', state.activeView === 'playlist'
        && button.dataset.playlistId === state.activePlaylistId);
    }
  }

  function renderSidebarPlaylists() {
    els.sidebarLikedCount.textContent = String(state.likedTracks.length);
    els.sidebarPlaylists.innerHTML = '';
    state.playlists.forEach((pl) => {
      const btn = el('button', 'sidebar-pl-btn');
      btn.type = 'button';
      btn.dataset.playlistId = pl.id;
      btn.append(
        collectionThumbnail(playlistArtwork(pl), 'sidebar-thumbnail'),
        el('span', 'sidebar-pl-name', pl.name),
        el('span', 'count-pill', String(pl.tracks.length))
      );
      btn.addEventListener('click', () => setView('playlist', pl.id));
      els.sidebarPlaylists.appendChild(btn);
    });
    updateSidebarSelection();
  }

  function renderLibraryView() {
    renderMobileRows();
    // Playlists Grid
    els.libraryPlaylistsGrid.innerHTML = '';
    if (state.playlists.length === 0) {
      els.libraryPlaylistsGrid.appendChild(el('div', 'empty-box', 'No playlists yet. Use the plus button to create one.'));
    } else {
      state.playlists.forEach((pl) => {
        const card = el('div', 'media-card');
        const art = el('div', 'card-art');
        art.style.background = 'linear-gradient(135deg, #4688bd, #15243f)';
        const placeholder = el('span', 'playlist-cover-placeholder', icon('music'));
        art.append(placeholder);
        appendArtwork(art, playlistArtwork(pl));
        art.appendChild(sourceBadge(`${pl.tracks.length} track(s)`));
        const playFab = el('button', 'card-play-fab', icon('play', { filled: true }));
        playFab.type = 'button';
        playFab.title = `Play ${pl.name}`;
        playFab.addEventListener('click', (e) => {
          e.stopPropagation();
          player.queueTrackList(pl.tracks);
        });
        art.appendChild(playFab);

        const title = el('div', 'card-title', pl.name);
        const sub = el('div', 'card-sub', pl.tracks.length ? `${pl.tracks.length} playable song(s)` : 'Empty playlist');

        const footer = el('div', 'card-footer');
        const openBtn = iconButton('open', `Open ${pl.name}`, (event) => {
          event.stopPropagation();
          setView('playlist', pl.id);
        });
        footer.appendChild(openBtn);

        card.append(art, title, sub, footer);
        card.addEventListener('click', () => setView('playlist', pl.id));
        els.libraryPlaylistsGrid.appendChild(card);
      });
    }

    // Library Liked Tab
    els.libLikedSummary.textContent = state.likedTracks.length + ' favorites';
    renderFavorites(els.libraryLikedList, libraryLikedTools);
    renderDeviceTracks();

  }

  function renderLikedView() {
    els.likedViewSummary.textContent = state.likedTracks.length + ' favorites · Saved references, not necessarily local audio';
    renderFavorites(els.likedSongsList, likedTools);
  }

  function renderPlaylistDetail() {
    const pl = currentPlaylist();
    if (!pl) {
      setView('library');
      return;
    }
    if (playlistId !== pl.id) {
      playlistId = pl.id;
      playlistTools.reset();
      editing = false;
      selected.clear();
    }
    els.playlistViewTitle.textContent = pl.name;
    els.playlistViewArt.replaceChildren(icon('music'));
    appendArtwork(els.playlistViewArt, playlistArtwork(pl));
    renderPlaylistTracks();
  }

  els.pillTabs.forEach(tab => tab.addEventListener('click', () => {
    setLibraryTab(tab.dataset.libtab);
    renderMobileRows();
  }));

  return { renderSidebarPlaylists, updateSidebarSelection, renderLibraryView, renderLikedView, renderPlaylistDetail, setDeviceTracks };
}
