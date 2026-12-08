import { els } from './app-dom.js';
import { state } from './app-state.js';
import { isAlbumatyTrack } from './catalog.js';
import { makeId } from './ids.js';
import { el } from './ui-elements.js';

export function createPlaylistDialogs({ player, setView, onCollectionsChanged }) {
  let pickerTrack = null;
  let createDialogMode = 'create';

  function openPlaylistPicker(track) {
    if (!isAlbumatyTrack(track)) return;
    pickerTrack = { ...track };
    els.pickerTrackLabel.textContent = `${track.title} — ${track.artist}`;
    renderPickerPlaylists();
    els.playlistPickerDialog.showModal();
  }

  function renderPickerPlaylists() {
    els.pickerPlaylistList.innerHTML = '';
    state.playlists.forEach((pl) => {
      const row = el('button', 'picker-row');
      row.type = 'button';
      const hasTrack = pl.tracks.some((t) => t.id === pickerTrack?.id);
      row.append(
        el('span', '', pl.name),
        el('span', 'source-badge', hasTrack ? 'Added ✓' : `${pl.tracks.length} tracks`)
      );
      row.addEventListener('click', () => {
        if (pickerTrack && !hasTrack) {
          pl.tracks.push({ ...pickerTrack });
          onCollectionsChanged();
        }
        els.playlistPickerDialog.close();
      });
      els.pickerPlaylistList.appendChild(row);
    });
  }

  function openCreatePlaylistModal(mode = 'create') {
    createDialogMode = mode;
    if (mode === 'rename') {
      const pl = state.playlists.find((p) => p.id === state.activePlaylistId);
      if (!pl) return;
      els.createPlaylistTitle.textContent = 'Rename Playlist';
      els.createPlaylistSubmitBtn.textContent = 'Save';
      els.createPlaylistNameInput.value = pl.name;
    } else {
      els.createPlaylistTitle.textContent = 'New Playlist';
      els.createPlaylistSubmitBtn.textContent = 'Create';
      els.createPlaylistNameInput.value = '';
    }
    els.createPlaylistDialog.showModal();
    setTimeout(() => els.createPlaylistNameInput.focus(), 40);
  }

  els.sidebarNewPlaylistBtn.addEventListener('click', () => openCreatePlaylistModal('create'));
  els.libNewPlaylistBtn.addEventListener('click', () => openCreatePlaylistModal('create'));

  els.createPlaylistForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const name = els.createPlaylistNameInput.value.trim();
    if (!name) return;
    if (createDialogMode === 'rename') {
      const pl = state.playlists.find((p) => p.id === state.activePlaylistId);
      if (pl) {
        pl.name = name;
        onCollectionsChanged();
      }
    } else {
      const pl = { id: makeId('pl'), name, tracks: [] };
      state.playlists.push(pl);
      onCollectionsChanged();
      setView('playlist', pl.id);
    }
    els.createPlaylistDialog.close();
  });

  els.closeCreatePlaylistBtn.addEventListener('click', () => els.createPlaylistDialog.close());

  els.pickerNewPlaylistForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const name = els.pickerNewNameInput.value.trim();
    if (!name || !pickerTrack) return;
    const pl = { id: makeId('pl'), name, tracks: [{ ...pickerTrack }] };
    state.playlists.push(pl);
    els.pickerNewNameInput.value = '';
    onCollectionsChanged();
    els.playlistPickerDialog.close();
  });

  els.closePlaylistPickerBtn.addEventListener('click', () => els.playlistPickerDialog.close());

  els.playAllLikedBtn.addEventListener('click', () => player.playTrackList(state.likedTracks, true));
  els.playAllLikedLibBtn.addEventListener('click', () => player.playTrackList(state.likedTracks, true));
  els.queueAllLikedBtn.addEventListener('click', () => player.playTrackList(state.likedTracks, false));

  els.playPlaylistBtn.addEventListener('click', () => {
    const pl = state.playlists.find((p) => p.id === state.activePlaylistId);
    if (pl) player.playTrackList(pl.tracks, true);
  });
  els.queuePlaylistBtn.addEventListener('click', () => {
    const pl = state.playlists.find((p) => p.id === state.activePlaylistId);
    if (pl) player.playTrackList(pl.tracks, false);
  });
  els.renamePlaylistBtn.addEventListener('click', () => openCreatePlaylistModal('rename'));
  els.deletePlaylistBtn.addEventListener('click', () => {
    state.playlists = state.playlists.filter((p) => p.id !== state.activePlaylistId);
    setView('library');
    onCollectionsChanged();
  });

  return { openPlaylistPicker };
}
