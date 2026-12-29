import { els } from './app-dom.js';
import { state } from './app-state.js';
import { isCatalogTrack } from './catalog.js';
import { makeId } from './ids.js';
import { nextPlaylistName, playlistOccurrences, playlistQueueEntries } from './library-order.js';
import { toggleCollectionPlayback } from './playback-queue.js';
import { el } from './ui-elements.js';

export function createPlaylistDialogs({ player, setView, onCollectionsChanged }) {
  let pickerTrack = null;
  let createDialogMode = 'create';

  function openPlaylistPicker(track) {
    if (!isCatalogTrack(track)) return;
    const { playlistOrigin, ...reference } = track;
    pickerTrack = reference;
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
          const playlists = state.playlists.map(list => list === pl ? {
            ...list, tracks: playlistOccurrences([...list.tracks, pickerTrack])
          } : list);
          if (!onCollectionsChanged({ playlists }, true)) return;
        }
        els.playlistPickerDialog.close();
      });
      els.pickerPlaylistList.appendChild(row);
    });
  }

  function openCreatePlaylistModal(mode = 'create') {
    createDialogMode = mode;
    if (mode === 'rename' || mode === 'copy') {
      const pl = state.playlists.find((p) => p.id === state.activePlaylistId);
      if (!pl) return;
      els.createPlaylistTitle.textContent = mode === 'copy' ? 'Copy playlist' : 'Rename Playlist';
      els.createPlaylistSubmitBtn.textContent = mode === 'copy' ? 'Create' : 'Save';
      els.createPlaylistNameInput.value = mode === 'copy' ? nextPlaylistName(pl.name, state.playlists) : pl.name;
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
    const pl = state.playlists.find((p) => p.id === state.activePlaylistId);
    const suggested = nextPlaylistName(name, state.playlists, createDialogMode === 'rename' ? pl?.id : undefined);
    if (suggested !== name) {
      els.createPlaylistNameInput.value = suggested;
      els.createPlaylistNameInput.select();
      return;
    }
    if (createDialogMode === 'rename') {
      if (pl) {
        const playlists = state.playlists.map(list => list === pl ? { ...pl, name } : list);
        if (!onCollectionsChanged({ playlists }, true)) return;
      }
    } else {
      const copy = { id: makeId('pl'), name, tracks: [] };
      if (createDialogMode === 'copy' && pl) {
        copy.tracks = playlistOccurrences(pl.tracks.map(({ occurrenceId, ...track }) => track));
        copy.coverUrl = pl.coverUrl;
      }
      if (!onCollectionsChanged({ playlists: [...state.playlists, copy] }, true)) return;
      setView('playlist', copy.id);
    }
    els.createPlaylistDialog.close();
  });

  els.closeCreatePlaylistBtn.addEventListener('click', () => els.createPlaylistDialog.close());

  els.pickerNewPlaylistForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const name = els.pickerNewNameInput.value.trim();
    if (!name || !pickerTrack) return;
    const pl = { id: makeId('pl'), name, tracks: [{ ...pickerTrack }] };
    if (!onCollectionsChanged({ playlists: [...state.playlists, pl] }, true)) return;
    els.pickerNewNameInput.value = '';
    els.playlistPickerDialog.close();
  });

  els.closePlaylistPickerBtn.addEventListener('click', () => els.playlistPickerDialog.close());

  els.playAllLikedBtn.addEventListener('click', () => player.queueTrackList(state.likedTracks));
  els.playAllLikedLibBtn.addEventListener('click', () => player.queueTrackList(state.likedTracks));
  els.queueAllLikedBtn.addEventListener('click', () => player.queueTrackList(state.likedTracks, { replaceQueue: false }));

  els.playPlaylistBtn.addEventListener('click', () => {
    const pl = state.playlists.find((p) => p.id === state.activePlaylistId);
    if (pl) toggleCollectionPlayback(player, 'playlistOrigin', pl.id,
      () => player.queueTrackList(playlistQueueEntries(pl)));
  });
  els.queuePlaylistBtn.addEventListener('click', () => {
    const pl = state.playlists.find((p) => p.id === state.activePlaylistId);
    if (pl) player.queueTrackList(playlistQueueEntries(pl), { replaceQueue: false });
  });
  els.renamePlaylistBtn.addEventListener('click', () => openCreatePlaylistModal('rename'));
  const copy = el('button', 'btn btn-secondary', 'Copy playlist');
  copy.type = 'button';
  copy.dataset.message = 'Copy playlist';
  copy.addEventListener('click', () => openCreatePlaylistModal('copy'));
  els.renamePlaylistBtn.after(copy);
  els.deletePlaylistBtn.addEventListener('click', () => {
    if (!confirm('Delete this playlist?')) return;
    const playlists = state.playlists.filter((p) => p.id !== state.activePlaylistId);
    if (onCollectionsChanged({ playlists }, true)) setView('library');
  });

  return { openPlaylistPicker };
}
