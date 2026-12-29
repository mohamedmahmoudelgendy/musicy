import { persist, state } from './app-state.js';
import { catalogStore } from './catalog-store.js';
import { createLibraryBackup, MAX_BACKUP_BYTES, planLibraryRestore, readLibraryBackup } from './library-backup.js';
import { el } from './ui-elements.js';
import { setInterfaceMessage, translate } from './interface-preferences.js';
import { privateHistoryEnabled, setPrivateHistory } from './storage.js';

function button(text, action) {
  const node = el('button', 'btn btn-secondary');
  setInterfaceMessage(node, text);
  node.type = 'button';
  node.addEventListener('click', action);
  return node;
}

function describe({ likes, playlists, existingPlaylists, playlistTracks, missingFiles, duplicates, conflicts }) {
  return [
    `${likes} new favorites`,
    `${playlists} new playlists`,
    `${existingPlaylists} matching playlists keep their names and order`,
    `${playlistTracks} playlist entries to add`,
    `${missingFiles} local files to skip`,
    `${duplicates} existing or duplicate entries to skip`,
    `${conflicts} playlist name conflicts use their current names`
  ].join(' · ');
}

function revisionOfLibrary() {
  return JSON.stringify([state.likedTracks.map(track => track.id), state.playlists.map(playlist => [
    playlist.id, playlist.name, playlist.tracks.map(track => track.id)
  ]), state.volume, state.muted, state.repeatMode]);
}

function bindBackup(card) {
  const details = el('details', 'cache-settings');
  const status = el('p');
  status.id = 'musicySaveStatus';
  status.setAttribute('role', 'status');
  const hint = el('p');
  setInterfaceMessage(hint, 'Back up favorites, playlists, and player settings. Reimport any local audio separately before restoring its playlist or favorite entries.');
  const file = el('input');
  file.type = 'file';
  file.accept = '.json,application/json';
  file.dataset.label = 'Choose a Musicy library backup';
  file.setAttribute('aria-label', translate(file.dataset.label));
  const paste = el('textarea');
  paste.rows = 4;
  paste.dataset.placeholder = paste.dataset.label = 'Paste backup JSON';
  paste.placeholder = translate(paste.dataset.placeholder);
  paste.setAttribute('aria-label', translate(paste.dataset.label));
  paste.style.width = '100%';
  paste.hidden = true;

  const exportFile = el('a', 'btn btn-secondary');
  setInterfaceMessage(exportFile, 'Export backup file');
  exportFile.href = './musicy-native/export-library';
  let pendingExport;
  window.musicyTakeLibraryBackup = () => {
    const json = pendingExport;
    pendingExport = undefined;
    return json;
  };
  window.addEventListener('musicy-backup-status', event => {
    if (typeof event.detail === 'string') setInterfaceMessage(status, event.detail);
  });
  exportFile.addEventListener('click', event => {
    try {
      const json = createLibraryBackup(state);
      if (window.musicyNativeBackupAvailable) {
        pendingExport = json;
        return;
      }
      event.preventDefault();
      const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
      const link = el('a');
      link.href = url;
      link.download = 'Musicy-library.json';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 3000);
      status.textContent = 'Musicy-library.json is ready to save.';
    } catch (error) {
      event.preventDefault();
      status.textContent = error.message || 'Could not export the backup.';
    }
  });

  const settings = el('input');
  settings.type = 'checkbox';
  const settingsLabel = el('label');
  const settingsText = el('span');
  setInterfaceMessage(settingsText, 'Restore saved volume, mute, and repeat mode');
  settingsLabel.append(settings, settingsText);
  settingsLabel.hidden = true;

  let preview;
  let revision = 0;
  const apply = button('Merge backup', async () => {
    if (!preview || apply.disabled) return;
    const active = preview;
    apply.disabled = settings.disabled = true;
    try {
      // The device files and library can change while the preview is open.
      const { tracks } = await catalogStore.deviceLibrary();
      if (preview !== active) return;
      const result = planLibraryRestore(state, active.backup, tracks, settings.checked);
      const libraryRevision = revisionOfLibrary();
      if (describe(result.summary) !== active.description || libraryRevision !== active.libraryRevision) {
        preview = { backup: active.backup, description: describe(result.summary), libraryRevision };
        status.textContent = 'Library changed. Review the updated preview. ' + preview.description + '.';
        return;
      }
      if (!persist(undefined, result.changes)) throw Error('Could not save the merged library. Your current library was kept.');
      clearPreview();
      document.dispatchEvent(new CustomEvent('musicy-library-imported', { detail: { settingsRestored: settings.checked } }));
      status.textContent = 'Backup merged. ' + describe(result.summary) + '.';
    } catch (error) {
      if (preview === active) status.textContent = error.message || 'Could not merge the backup.';
    } finally {
      if (preview) apply.disabled = settings.disabled = false;
    }
  });
  apply.hidden = true;

  function clearPreview() {
    revision++;
    preview = undefined;
    apply.hidden = settingsLabel.hidden = true;
  }

  async function previewBackup(read) {
    clearPreview();
    const current = revision;
    status.textContent = 'Reading backup…';
    try {
      const backup = readLibraryBackup(await read());
      const { tracks } = await catalogStore.deviceLibrary();
      if (revision !== current) return;
      preview = { backup, description: describe(planLibraryRestore(state, backup, tracks).summary), libraryRevision: revisionOfLibrary() };
      settings.checked = false;
      settingsLabel.hidden = !backup.settings;
      apply.disabled = settings.disabled = false;
      apply.hidden = false;
      status.textContent = 'Restore preview. ' + preview.description + '.';
    } catch (error) {
      if (revision === current) status.textContent = error.message || 'Could not read the backup.';
    }
  }

  file.addEventListener('change', () => {
    const selected = file.files?.[0];
    file.value = '';
    if (!selected) return;
    previewBackup(() => {
      if (selected.size > MAX_BACKUP_BYTES) throw Error('Choose a library backup up to 5 MB.');
      return selected.text();
    });
  });
  paste.addEventListener('input', () => {
    clearPreview();
    status.textContent = '';
  });
  const previewPaste = button('Preview pasted JSON', () => {
    if (!paste.hidden) previewBackup(() => paste.value);
    else {
      paste.hidden = false;
      paste.focus();
    }
  });
  const summary = el('summary');
  setInterfaceMessage(summary, 'Library backup');
  details.append(summary, hint, exportFile, file, previewPaste, paste, settingsLabel, apply, status);
  card.append(details);
}

export function bindLibraryTools(audio, sleepTimer) {
  const card = document.querySelector('#settingsDialog .modal-card');
  if (!card) return;
  bindBackup(card);
  const details = el('details', 'cache-settings');
  const timer = el('select');
  timer.dataset.label = 'Sleep timer';
  timer.setAttribute('aria-label', translate(timer.dataset.label));
  for (const minutes of [0, 15, 30, 45, 60, 90]) {
    const option = el('option');
    setInterfaceMessage(option, minutes ? '{count} minutes' : 'Off', { count: minutes });
    option.value = minutes;
    timer.append(option);
  }
  const endOfTrack = el('option', '', translate('End of current track'));
  endOfTrack.dataset.message = 'End of current track';
  endOfTrack.value = 'track';
  timer.append(endOfTrack);
  const timerStatus = el('p');
  timerStatus.setAttribute('role', 'status');
  const countdown = el('p');
  let job, active;
  function progress() {
    const seconds = Math.max(0, Math.ceil(((active?.deadline || 0) - Date.now()) / 1000));
    countdown.textContent = seconds ? translate('Time remaining {time}', {
      time: `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
    }) : '';
  }
  function announce(message) {
    timerStatus.dataset.message = message;
    timerStatus.textContent = translate(message);
  }
  sleepTimer.subscribe((setting, outcome) => {
    if (active !== setting) {
      clearInterval(job);
      active = setting;
      if (setting) job = setInterval(() => sleepTimer.poll(), 1000);
    }
    if (outcome === 'pause') announce('Sleep timer ended. Playback paused.');
    else if (outcome === 'cancel') announce('Sleep timer cancelled because the track changed.');
    if (!setting) timer.value = '0';
    progress();
  });
  timer.addEventListener('change', () => {
    const value = timer.value;
    const armed = sleepTimer.set(value);
    if (!armed) timer.value = '0';
    announce(armed ? (value === 'track' ? 'Playback will pause when this track ends.' : 'Sleep timer on.') :
      (value === 'track' ? 'Select a track before setting this timer.' : 'Sleep timer off.'));
  });
  audio.addEventListener('timeupdate', () => sleepTimer.poll());
  document.addEventListener('visibilitychange', () => sleepTimer.poll());
  document.addEventListener('musicy-language', progress);
  const timerLabel = el('label');
  const timerText = el('span');
  setInterfaceMessage(timerText, 'Pause playback after');
  timerLabel.append(timerText, timer);

  const privacy = el('input');
  privacy.type = 'checkbox';
  privacy.checked = privateHistoryEnabled();
  privacy.addEventListener('change', () => {
    if (!setPrivateHistory(privacy.checked)) {
      privacy.checked = privateHistoryEnabled();
      announce('Could not save the private history setting.');
      return;
    }
    document.dispatchEvent(new CustomEvent('musicy-private-history', { detail: privacy.checked }));
  });
  const privacyLabel = el('label');
  const privacyText = el('span');
  setInterfaceMessage(privacyText, 'Pause recording of new search and listening history');
  privacyLabel.append(privacy, privacyText);
  const summary = el('summary');
  setInterfaceMessage(summary, 'Sleep timer and private history');
  details.append(summary, timerLabel, timerStatus, countdown, privacyLabel);
  card.append(details);
}
