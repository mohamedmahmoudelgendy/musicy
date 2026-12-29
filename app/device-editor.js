import { setInterfaceMessage } from './interface-preferences.js';
import { catalogStore } from './catalog-store.js';
import { state } from './app-state.js';
import { deleteImportedTrack, editImportedTrack } from './device.js';
import { el } from './ui-elements.js';

async function prepareArtwork(file) {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 10 * 1024 * 1024) {
    throw Error('Choose a JPEG, PNG, or WebP image up to 10 MB.');
  }
  const bitmap = await createImageBitmap(file).catch(() => { throw Error('Could not read the artwork image.'); });
  try {
    const scale = Math.min(1, 320 / Math.max(bitmap.width, bitmap.height));
    const canvas = el('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d', { alpha: false });
    if (!context) throw Error('Artwork editing is unavailable on this device.');
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.82);
  } finally {
    bitmap.close();
  }
}

export function createDeviceEditor() {
  const dialog = el('dialog', 'modal-dialog');
  dialog.setAttribute('aria-labelledby', 'musicyDeviceEditorTitle');
  const form = el('form', 'modal-card');
  const heading = el('h3');
  heading.id = 'musicyDeviceEditorTitle';
  const description = el('p', 'modal-sub');
  const fields = el('div', 'account-form device-editor-fields');
  const inputs = {};
  for (const [key, labelText] of [['title', 'Title'], ['artist', 'Artist'], ['album', 'Album']]) {
    const label = el('label');
    const text = el('span');
    setInterfaceMessage(text, labelText);
    label.append(text);
    const input = el('input');
    input.maxLength = 240;
    input.required = key === 'title';
    inputs[key] = input;
    label.append(input);
    fields.append(label);
  }
  const artwork = el('input');
  artwork.type = 'file';
  artwork.accept = 'image/jpeg,image/png,image/webp';
  const artworkLabel = el('label');
  const artworkText = el('span');
  setInterfaceMessage(artworkText, 'Choose artwork');
  artworkLabel.append(artworkText, artwork);
  const removeArtwork = el('input');
  removeArtwork.type = 'checkbox';
  const removeArtworkLabel = el('label');
  const removeArtworkText = el('span');
  setInterfaceMessage(removeArtworkText, 'Remove current artwork');
  removeArtworkLabel.append(removeArtworkText, removeArtwork);
  fields.append(artworkLabel, removeArtworkLabel);
  const status = el('p', 'modal-sub');
  status.setAttribute('role', 'status');
  const actions = el('div', 'modal-actions playlist-manage-actions');
  const cancel = el('button', 'btn btn-secondary');
  setInterfaceMessage(cancel, 'Cancel');
  cancel.type = 'button';
  cancel.addEventListener('click', () => dialog.close());
  const submit = el('button', 'btn btn-primary');
  submit.type = 'submit';
  actions.append(cancel, submit);
  form.append(heading, description, fields, status, actions);
  dialog.append(form);
  document.body.append(dialog);

  const notice = el('div', 'account-sync-notice');
  notice.setAttribute('role', 'status');
  notice.hidden = true;
  document.body.append(notice);
  let noticeTimeout;
  let selected, deleting, busy = false;
  let opening = false;

  function announce(message) {
    clearTimeout(noticeTimeout);
    setInterfaceMessage(notice, message);
    notice.hidden = false;
    noticeTimeout = setTimeout(() => { notice.hidden = true; }, 5000);
  }

  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!selected || busy) return;
    submit.disabled = cancel.disabled = busy = true;
    setInterfaceMessage(status, deleting ? 'Removing local audio…' : 'Saving local details…');
    try {
      if (deleting) {
        await deleteImportedTrack(selected.id);
        document.dispatchEvent(new CustomEvent('musicy-device-library-changed', { detail: { deleted: [selected.id], tracks: [] } }));
        announce('Removed the imported copy and its library references.');
      } else {
        const cover = artwork.files[0];
        const artworkUrl = cover ? await prepareArtwork(cover) : removeArtwork.checked ? '' : selected.artworkUrl;
        const updated = await editImportedTrack(selected.id, {
          title: inputs.title.value, artist: inputs.artist.value, album: inputs.album.value, artworkUrl
        });
        document.dispatchEvent(new CustomEvent('musicy-device-library-changed', { detail: { deleted: [], tracks: [updated] } }));
        announce('Local track details saved.');
      }
      dialog.close();
    } catch (error) {
      setInterfaceMessage(status, error?.name === 'QuotaExceededError' ? 'There is not enough app storage to save this change.' :
        error?.message || 'Could not save changes to the local file.');
    } finally {
      submit.disabled = cancel.disabled = busy = false;
    }
  });

  async function open(track, remove = false) {
    if (busy || opening || dialog.open) return;
    opening = true;
    try {
      const { tracks } = await catalogStore.deviceLibrary();
      selected = tracks.find(item => item.id === track.id);
      if (!selected) throw Error('The imported audio copy could not be found.');
      deleting = remove;
      form.reset();
      setInterfaceMessage(status, '');
      fields.hidden = remove;
      for (const [key, input] of Object.entries(inputs)) {
        input.disabled = remove;
        input.value = selected[key] || '';
      }
      removeArtworkLabel.hidden = !selected.artworkUrl;
      setInterfaceMessage(heading, remove ? 'Delete imported copy?' : 'Edit local track details');
      const referenceCount = remove ? [state.queue, state.likedTracks, state.recentTracks, ...state.playlists.map(list => list.tracks)]
        .reduce((count, tracks) => count + tracks.filter(item => item.id === selected.id && item.sourceType === 'device').length, 0) : 0;
      setInterfaceMessage(description, remove
        ? '“{track}” and {count} library references will be removed. The original file stays on your device.'
        : 'Changes apply to the Musicy library. The audio file stays as imported.',
      { track: selected.title, count: referenceCount });
      setInterfaceMessage(submit, remove ? 'Delete imported copy' : 'Save details');
      dialog.showModal();
      if (remove) cancel.focus();
    } catch (error) {
      announce(error?.message || 'Could not open this local track.');
    } finally {
      opening = false;
    }
  }

  return { open };
}
