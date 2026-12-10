import { libraryHistory, removeCollection } from './collection-history.js';
import { els } from './app-dom.js';
import { state } from './app-state.js';
import { collectionThumbnail, playlistArtwork } from './collection-artwork.js';
import { appendArtwork, el, iconButton, sourceBadge } from './ui-elements.js';
import { icon } from './vendor-ui.js';

function setLibraryTab(tab) {
  state.activeLibraryTab = tab;
  els.pillTabs.forEach((button) => {
    const active = button.dataset.libtab === tab;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  });
  els.libPanelPlaylists.hidden = tab !== 'playlists';
  els.libPanelLiked.hidden = tab !== 'liked';
}

export function createLibraryView({ player, buildTrackRow, setView, onCollectionsChanged, openCollection, getCatalog }) {
  const saved = document.getElementById('mobileSavedTracks');
  const groups = document.getElementById('mobileLibraryGroups');
  const sort = document.getElementById('mobileLibrarySort');
  const mobile = matchMedia('(max-width: 819px)');
  let alphabetical = false;

  function renderMobileRows() {
    const savedArt = el('span', 'mobile-saved-art', icon('heart', { filled: true }));
    const savedInfo = el('span', 'mobile-row-info');
    savedInfo.append(el('strong', '', 'Saved tracks'), el('small', '', state.likedTracks.length + ' songs'));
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
    if (tab !== 'artists') {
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
    groups.hidden = tab === 'liked';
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
          player.playTrackList(pl.tracks, true);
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
    els.libLikedSummary.textContent = `${state.likedTracks.length} liked song(s)`;
    els.libraryLikedList.innerHTML = '';
    if (state.likedTracks.length === 0) {
      els.libraryLikedList.appendChild(el('div', 'empty-box', 'Tap the heart icon on any track to save it to Liked Songs.'));
    } else {
      state.likedTracks.forEach((t) => els.libraryLikedList.appendChild(buildTrackRow(t)));
    }

  }

  function renderLikedView() {
    els.likedViewSummary.textContent = `${state.likedTracks.length} song(s) • ${state.accountName ? 'Saved to account' : 'Saved locally'}`;
    els.likedSongsList.innerHTML = '';
    if (state.likedTracks.length === 0) {
      els.likedSongsList.appendChild(el('div', 'empty-box', 'Tap the heart icon on any track to save it to Liked Songs.'));
      return;
    }
    state.likedTracks.forEach((t) => els.likedSongsList.appendChild(buildTrackRow(t)));
  }

  function renderPlaylistDetail() {
    const pl = state.playlists.find((p) => p.id === state.activePlaylistId);
    if (!pl) {
      setView('library');
      return;
    }
    els.playlistViewTitle.textContent = pl.name;
    els.playlistViewArt.replaceChildren(icon('music'));
    appendArtwork(els.playlistViewArt, playlistArtwork(pl));
    els.playlistViewSummary.textContent = `${pl.tracks.length} song(s) • ${state.accountName ? 'Saved to account' : 'Saved locally'}`;
    els.playlistTracksList.innerHTML = '';

    if (pl.tracks.length === 0) {
      els.playlistTracksList.appendChild(
        el('div', 'empty-box', 'This playlist is empty. Use the Add to playlist button on a song to add it here.')
      );
      return;
    }

    pl.tracks.forEach((t, idx) => {
      els.playlistTracksList.appendChild(
        buildTrackRow(t, {
          onRemoveFromContext: () => {
            pl.tracks.splice(idx, 1);
            onCollectionsChanged();
          }
        })
      );
    });
  }

  els.pillTabs.forEach(tab => tab.addEventListener('click', () => {
    setLibraryTab(tab.dataset.libtab);
    renderMobileRows();
  }));

  return { renderSidebarPlaylists, updateSidebarSelection, renderLibraryView, renderLikedView, renderPlaylistDetail };
}
