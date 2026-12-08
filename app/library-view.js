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

export function createLibraryView({ player, buildTrackRow, setView, onCollectionsChanged }) {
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
    // Playlists Grid
    els.libraryPlaylistsGrid.innerHTML = '';
    if (state.playlists.length === 0) {
      els.libraryPlaylistsGrid.appendChild(el('div', 'empty-box', 'No playlists yet. Use the plus button to create one.'));
    } else {
      state.playlists.forEach((pl) => {
        const card = el('div', 'media-card');
        const art = el('div', 'card-art');
        art.style.background = 'linear-gradient(135deg, #38624b, #12271d)';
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

  els.pillTabs.forEach((tab) => tab.addEventListener('click', () => setLibraryTab(tab.dataset.libtab)));

  return { renderSidebarPlaylists, updateSidebarSelection, renderLibraryView, renderLikedView, renderPlaylistDetail };
}
