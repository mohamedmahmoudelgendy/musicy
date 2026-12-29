import { SMART_PERMISSION } from './smart-cache.js';
import { withTimeout } from './abort.js';
import { catalogStore } from './catalog-store.js';
import { isAlbumatyTrack } from './catalog.js';
import { getLoadedLocalCatalog, loadLocalCatalog } from './local-catalog.js';
import { limitedDownloadNetwork, networkMode, onlineTransitionAllowed } from './network-policy.js';
import { selectPlaybackSource } from './playback-source.js';
import { durationMatches, recordingFileKey, recordingFileMatchKey, recordingVersion } from './recording-match.js';
import { recordingMatchKey } from './search-keys.js';
import { authorizedDownload, authorizedTransitionStream } from './recording-audio.js';
import { setInterfaceMessage, translate } from './interface-preferences.js';

const supported = 'audio/*,.mp3,.m4a,.aac,.ogg,.opus,.flac,.wav';
const maxBytes = 60 * 1024 * 1024;
let notice;

function show(message, values) {
  if (!notice) {
    notice = document.createElement('p');
    notice.className = 'account-sync-notice';
    notice.setAttribute('role', 'status');
    document.body.append(notice);
  }
  setInterfaceMessage(notice, message, values);
}

export function chooseOfflineAudio(track, onSaved) {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = supported;
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    if (!file) return;
    try {
      await saveOfflineAudio(track, file);
      onSaved?.();
      show('Saved “{title}” on this device.', { title: track.title });
    } catch (error) {
      show(error.message || 'Could not attach the audio file.');
    }
  }, { once: true });
  input.click();
}

export async function saveOfflineAudio(track, file) {
  if (track.sourceType === 'device') throw new Error('Import this file into your local library.');
  if (!file.size || file.size > maxBytes) throw new Error('Choose an audio file up to 60 MB.');
  const { parseBlob } = await import('./catalog-audio-tags.js');
  const { common, format } = await parseBlob(file, { skipCovers: true, duration: true });
  const catalog = await loadLocalCatalog().catch(() => null);
  const recording = catalog?.recording(track.id) || track;
  const artist = catalog?.artist(recording.artistId);
  if (recordingVersion(recording).includes('preview')) throw new Error('Previews cannot be attached as recordings.');
  const titles = [recording.title, ...(recording.aliases || [])].map(recordingMatchKey);
  const artists = [track.artist, recording.artist, artist?.title, ...(artist?.aliases || [])].map(recordingMatchKey);
  if (!common.title || !common.artist ||
      !titles.includes(recordingMatchKey(common.title)) || !artists.includes(recordingMatchKey(common.artist))) {
    throw new Error('The file tags must match this song and artist.');
  }
  if (!format.codec || !Number.isFinite(format.duration) || format.duration <= 0) throw Error('Unsupported audio format');
  if (recordingVersion({ title: common.title, album: common.album }) !== recordingVersion(recording)
    || (recording.duration > 0 && !durationMatches(recording.duration, format.duration))) {
    throw Error('The file must be the same version of this recording.');
  }
  if (typeof Audio !== 'undefined') {
    const { validateDecoding } = await import('./device.js');
    const duration = await validateDecoding(file);
    if (!durationMatches(format.duration, duration)) throw Error('Unsupported audio format');
  }
  const id = recordingFileKey(track);
  await catalogStore.saveFile(id, { ...offlineRecordingEntry(track), duration: format.duration,
    blob: file, provenance: 'user-attachment' });
}

export async function resolveRecording(track, signal, options) {
  return selectPlaybackSource(track, signal, {
    mode: networkMode(), readLibrary: () => catalogStore.deviceLibrary(),
    readFile: id => catalogStore.file(id), readSaved: catalogStore.savedFile,
    matchingSavedFiles: catalogStore.matchingSavedFiles, readCatalog: loadLocalCatalog, getLoadedCatalog: getLoadedLocalCatalog,
    candidates: (track, indexed, artist, signal) => candidates(track, indexed, artist, signal, options?.diagnostics),
    readTemporary: catalogStore.temporaryFile, removeTemporary: catalogStore.removeTemporaryAudio,
    touchTemporary: catalogStore.touchSmartAudio, online: () => networkMode() !== 'offline'
  }, options);
}

async function* candidates(track, indexed, artist, signal, diagnostics) {
  const seen = new Set();
  const quality = localStorage.getItem('alpha-quality') || 'normal';
  const youtube = id => ({url:'/api/youtube-audio/'+id+'?quality='+quality,label:'YouTube Music'});
  const names = [track.artist,artist?.title,...(artist?.aliases || [])].filter(Boolean);
  const titles = [track.title,...(indexed?.aliases || [])].filter(Boolean);
  const key = value => recordingMatchKey(value || '').replace(/[^\p{L}\p{N}]/gu,'');
  const match = row => titles.some(t=>key(t)===key(row.title)) && names.some(n=>key(n)===key(row.artist))
    && recordingVersion(row)===recordingVersion(track);
  const fresh = source => source.url && !seen.has(source.url) && seen.add(source.url);
  if (recordingVersion(track).includes('preview')) return;
  if (/^yt-[\w-]{11}$/.test(track.id)) {
    const primary = youtube(track.id.slice(3));
    seen.add(primary.url);
    yield primary;
  }
  async function json(path) {
    try {
      const r = await fetch(path,{signal:withTimeout(signal, 8000)});
      diagnostics?.record('lookup', { status: r.status });
      if (!r.ok) return null;
      return await r.json();
    } catch (error) {
      signal.throwIfAborted();
      diagnostics?.record('lookup-failed', { timedOut: error?.name === 'TimeoutError' });
      return null;
    }
  }
  const query = new URLSearchParams({q:track.artist+' '+track.title});
  const found = await json('/api/global/search?'+query);
  const rows = (found?.songs?.tracks || []).filter(match);
  rows.sort((a,b)=>Number(b.album===track.album)-Number(a.album===track.album));
  for (const row of rows) {
    const source = youtube(row.videoId);
    if (fresh(source)) yield source;
  }
  for (const provider of ['audius','regional','soundcloud']) {
    signal.throwIfAborted();
    if (provider==='audius' && track.sourceType==='audius' && track.playable!==false) {
      const source={url:'https://api.audius.co/v1/tracks/'+track.id.slice(3)+'/stream',label:'Audius',downloadable:false};
      if (fresh(source)) yield source;
    }
    if (provider==='regional' && (isAlbumatyTrack(track) || /\p{Script=Arabic}/u.test(names.join(' ')))) {
      const ids = isAlbumatyTrack(track) ? [track.id.slice(9)] :
        ((await json('/api/albumaty/search?'+query))?.tracks || [])
          .filter(row => titles.some(title => key(title) === key(row.title)))
          .slice(0,3).map(row => row.id);
      const regional = [];
      const matched = [];
      for (const id of ids) {
        const data = await json('/api/albumaty/tracks/'+id);
        if (!data || (!isAlbumatyTrack(track) && !match(data))) continue;
        matched.push(id);
        const primary = data.url ? [{url:data.url,label:data.source || 'Albumaty'}] : [];
        for (const entry of primary) {
          regional.push({...entry,url:'/api/audio-file?'+new URLSearchParams({id,url:entry.url})});
        }
      }
      regional.sort((a,b)=>Number(a.label==='Esm3')-Number(b.label==='Esm3'));
      for (const source of regional) if (fresh(source)) yield source;
      for (const id of matched) {
        const alternatives = await json('/api/albumaty/sources/'+id);
        for (const entry of alternatives || []) {
          if (entry.label !== 'Esm3') continue;
          const source = {...entry,url:'/api/audio-file?'+new URLSearchParams({id,url:entry.url})};
          if (fresh(source)) yield source;
        }
      }
      continue;
    }
    const params = new URLSearchParams({provider:provider==='regional'?'jamendo':provider,title:track.title,artist:track.artist});
    for (const row of await json('/api/candidates?'+params) || []) {
      if (match(row) && fresh(row)) yield row;
    }
  }
}

export function offlineRecordingEntry(track) {
  return { title: track.title, artist: track.artist, album: track.album, duration: track.duration,
    variant: recordingVersion(track), matchKey: recordingFileMatchKey(track), local: true };
}

export async function authorizedRecordingDownloads(track, signal, { automatic = false } = {}) {
  if (recordingVersion(track).includes('preview') || !track.artist || !track.title) return [];
  const params = new URLSearchParams({ provider: 'jamendo', purpose: 'download', title: track.title, artist: track.artist });
  if (automatic) params.set('automatic', '1');
  const response = await fetch('/api/candidates?' + params, { signal: withTimeout(signal, 8000) });
  if (!response.ok) throw Error('Could not check download permissions.');
  const rows = await response.json();
  const seen = new Set();
  return (Array.isArray(rows) ? rows : []).filter(row => authorizedDownload(row)
    && (!automatic || (row.permission === SMART_PERMISSION && /^[1-9][0-9]*$/.test(row.providerId)))
    && recordingFileMatchKey(row) === recordingFileMatchKey(track)
    && (!(track.duration > 0) || durationMatches(track.duration, Number(row.duration)))
    && (!track.album || !row.album || recordingMatchKey(track.album) === recordingMatchKey(row.album))
    && !seen.has(row.downloadUrl) && seen.add(row.downloadUrl));
}

export async function resolveTransitionStream(track, signal) {
  if (!onlineTransitionAllowed() || track.sourceType === 'device' || !(track.duration > 0)) return;
  const sources = await authorizedRecordingDownloads(track, signal, { automatic: true });
  signal.throwIfAborted();
  if (onlineTransitionAllowed() && sources.length === 1 && authorizedTransitionStream(sources[0])) return sources[0];
}

export async function showOfflineSave(tracks) {
  const existing = document.getElementById('offlineSaveDialog');
  if (existing || !tracks.length) return;
  const [{offlineSaveEntries, runOfflineSave}, {el}] = await Promise.all([import('./device.js'), import('./ui-elements.js')]);
  if (document.getElementById('offlineSaveDialog')) return;
  const entries = offlineSaveEntries(tracks);
  const dialog = el('dialog', 'modal-dialog offline-save-dialog');
  const card = el('div', 'modal-card');
  dialog.id = 'offlineSaveDialog';
  dialog.setAttribute('aria-labelledby', 'offlineSaveTitle');
  const heading = el('h2', 'modal-title');
  heading.id = 'offlineSaveTitle';
  setInterfaceMessage(heading, 'Save for offline');
  const intro = el('p', 'modal-sub');
  setInterfaceMessage(intro, 'Only provider-approved downloads can be saved. You can also attach a matching audio file.');
  const warning = el('p', 'modal-sub');
  setInterfaceMessage(warning, 'This connection may be limited. Downloads may use mobile data.');
  warning.hidden = networkMode() === 'offline' || !limitedDownloadNetwork();
  const summary = el('p', 'modal-sub');
  summary.setAttribute('role', 'status');
  const detail = el('p', 'modal-sub');
  detail.setAttribute('role', 'status');
  const actions = el('div', 'offline-save-actions');
  const submit = el('button', 'btn btn-primary');
  const close = el('button', 'btn btn-secondary');
  submit.type = close.type = 'button';
  const attach = el('button', 'btn btn-secondary');
  attach.type = 'button';
  setInterfaceMessage(attach, 'Attach offline audio');
  attach.hidden = entries.length !== 1 || entries[0].track.sourceType === 'device';
  attach.onclick = () => chooseOfflineAudio(entries[0].track, () => {
    entries[0].status = 'saved';
    render(entries[0]);
  });
  actions.append(submit, attach, close);
  card.append(heading, intro, warning, summary, detail, actions);
  dialog.append(card);
  document.body.append(dialog);
  let controller;
  const onOffline = () => {
    if (networkMode() === 'offline') controller?.abort();
  };
  document.addEventListener('musicy-network-policy', onOffline);

  function render(entry, bytes) {
    const count = status => entries.filter(item => item.status === status).length;
    setInterfaceMessage(summary, 'Saved {saved} of {total} recordings · {unavailable} unavailable · {failed} failed', {
      saved: count('saved'), total: entries.length, unavailable: count('unavailable'), failed: count('failed')
    });
    if (bytes) setInterfaceMessage(detail, 'Download size · {size} MB', { size: (bytes / 1_000_000).toFixed(2) });
    else if (entry?.message) setInterfaceMessage(detail, entry.message);
    else if (entry?.status === 'pending') setInterfaceMessage(detail, 'Checking recording…');
    else if (entry?.status === 'saved') setInterfaceMessage(detail, 'Saved on this device.');
    else if (entry?.status === 'unavailable' && entries.length === 1 && !attach.hidden) {
      setInterfaceMessage(detail, 'No single authorized download was found. You can attach a matching audio file.');
    }
    else if (entry) setInterfaceMessage(detail, '');
    const pending = count('pending');
    setInterfaceMessage(submit, pending === entries.length ? 'Start saving' : pending ? 'Continue saving' : 'Retry failed downloads');
    setInterfaceMessage(close, controller ? 'Cancel' : 'Close');
    attach.disabled = Boolean(controller);
    submit.disabled = Boolean(controller) || !(pending || count('failed'));
  }

  submit.onclick = async () => {
    if (controller) return;
    if (networkMode() !== 'offline' && limitedDownloadNetwork()
        && entries.some(entry => entry.track.sourceType !== 'device' && ['pending', 'failed'].includes(entry.status))
        && !confirm(translate('Save on this connection? Downloads may use mobile data.'))) return;
    controller = new AbortController();
    render();
    const pending = entries.filter(entry => entry.status === 'pending');
    await runOfflineSave(pending.length ? pending : entries, controller.signal, render);
    if (controller.signal.aborted) setInterfaceMessage(detail, 'Saving cancelled.');
    controller = undefined;
    render();
  };
  const cancel = () => controller ? controller.abort() : dialog.close();
  close.onclick = cancel;
  dialog.addEventListener('cancel', event => { event.preventDefault(); cancel(); });
  dialog.addEventListener('close', () => {
    document.removeEventListener('musicy-network-policy', onOffline);
    dialog.remove();
  }, { once: true });
  render();
  dialog.showModal();
  if (entries.length === 1) {
    const [entry] = entries;
    const signal = AbortSignal.timeout(5000);
    try {
      const local = await resolveRecording(entry.track, signal, { localOnly: true });
      if (dialog.open && !controller && local.blob?.size && !local.temporary) {
        entry.status = 'saved';
        attach.hidden = true;
        render(entry);
      }
    } catch {}
  }
}
