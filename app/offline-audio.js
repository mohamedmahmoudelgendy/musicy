import { SMART_PERMISSION } from './smart-cache.js';
import { withTimeout } from './abort.js';
import { catalogStore } from './catalog-store.js';
import { isAlbumatyTrack } from './catalog.js';
import { getLoadedLocalCatalog, loadLocalCatalog } from './local-catalog.js';
import { limitedDownloadNetwork, mobileStandbyAllowed, networkMode, onlineTransitionAllowed, playbackNetworkAvailable } from './network-policy.js';
import { selectPlaybackSource } from './playback-source.js';
import { durationMatches, recordingFileKey, recordingFileMatchKey, recordingVersion } from './recording-match.js';
import { recordingMatchKey } from './search-keys.js';
import { authorizedDownload, authorizedTransitionStream, takePlaybackRetry, waitForRecordingRetry } from './recording-audio.js';
import { setInterfaceMessage, translate } from './interface-preferences.js';
import { privateHistoryEnabled, privateHistoryRevision } from './storage.js';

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
    candidates: (track, indexed, artist, signal, retryBudget) =>
      candidates(track, indexed, artist, signal, { ...options, retryBudget }),
    readTemporary: catalogStore.temporaryFile, removeTemporary: catalogStore.removeTemporaryAudio,
    touchTemporary: catalogStore.touchSmartAudio, online: () => networkMode() !== 'offline'
  }, options);
}

const transientLookupStatuses = new Set([502, 503, 504]);
const NEXT_CANDIDATE_TTL = 60_000;

function nextCandidateKey(track, quality) {
  return JSON.stringify([track.uid, track.chartOrigin?.id, track.chartOrigin?.index, track.id,
    recordingFileMatchKey(track), recordingVersion(track), Number(track.duration), track.album, quality]);
}

function youtubeSource(id, quality) {
  return { url: '/api/youtube-audio/' + id + '?quality=' + quality, label: 'YouTube Music' };
}

export async function prepareRecordingCandidate(track, signal) {
  if (track.sourceType === 'device' || privateHistoryEnabled()) return;
  signal.throwIfAborted();
  const direct = /^yt-[\w-]{11}$/.test(track.id);
  const quality = localStorage.getItem('alpha-quality') || 'normal';
  const history = privateHistoryRevision();
  const key = nextCandidateKey(track, quality);
  if (!onlineTransitionAllowed()) {
    if (!direct || !mobileStandbyAllowed() || recordingVersion(track).includes('preview')) return;
    return { key, history, mobile: true, expiresAt: performance.now() + NEXT_CANDIDATE_TTL,
      source: { ...youtubeSource(track.id.slice(3), quality), duration: Number(track.duration) } };
  }
  const catalog = getLoadedLocalCatalog();
  for await (const source of candidates(track, catalog?.recording(track.id), catalog?.artist(track.artistId),
    signal, { adaptiveAndroid: true, metadataOnly: true, history })) {
    signal.throwIfAborted();
    // Some playlist entries have the exact video ID but no listed duration.
    // Only that direct identity may rely on the decoder's duration alone.
    if ((source?.duration > 0 || direct) && onlineTransitionAllowed() && !privateHistoryEnabled()
        && history === privateHistoryRevision() && key === nextCandidateKey(track, localStorage.getItem('alpha-quality') || 'normal')) {
      return { key, history, expiresAt: performance.now() + NEXT_CANDIDATE_TTL, source };
    }
    return;
  }
}

async function* candidates(track, indexed, artist, signal, { diagnostics, retryBudget, timeoutSignal = withTimeout,
  adaptiveAndroid = false, metadataOnly = false, preparedRecordingCandidate, history }) {
  const seen = new Set();
  const quality = localStorage.getItem('alpha-quality') || 'normal';
  const youtube = id => youtubeSource(id, quality);
  const names = [track.artist,artist?.title,...(artist?.aliases || [])].filter(Boolean);
  const titles = [track.title,...(indexed?.aliases || [])].filter(Boolean);
  const key = value => recordingMatchKey(value || '').replace(/[^\p{L}\p{N}]/gu,'');
  const match = row => titles.some(t=>key(t)===key(row.title)) && names.some(n=>key(n)===key(row.artist))
    && recordingVersion(row)===recordingVersion(track)
    && (!(retryBudget || metadataOnly) || !(track.duration > 0 && Number(row.duration) > 0)
      || durationMatches(Number(track.duration), Number(row.duration)));
  const fresh = source => source.url && !seen.has(source.url) && seen.add(source.url);
  const eligible = (source, row) => {
    if (!fresh(source)) return;
    if (metadataOnly) return { url: source.url, label: source.label,
      duration: match(row) ? Number(row.duration) : NaN };
    return source;
  };
  if (recordingVersion(track).includes('preview')) return;
  if (adaptiveAndroid && preparedRecordingCandidate && onlineTransitionAllowed() && !privateHistoryEnabled()
      && preparedRecordingCandidate.history === privateHistoryRevision()
      && preparedRecordingCandidate.expiresAt > performance.now()
      && preparedRecordingCandidate.key === nextCandidateKey(track, quality)
      && fresh(preparedRecordingCandidate.source)) {
    diagnostics?.record('lookup', { phase: 'prepared-metadata', reason: 'results' });
    yield { ...preparedRecordingCandidate.source, prepared: preparedRecordingCandidate.source.duration > 0 };
  }
  if (/^yt-[\w-]{11}$/.test(track.id)) {
    const primary = eligible(youtube(track.id.slice(3)), track);
    if (primary) yield primary;
  }
  async function legacyJson(path) {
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
  async function json(path, phase, rows) {
    if (!adaptiveAndroid) return legacyJson(path);
    while (playbackNetworkAvailable()) {
      if (metadataOnly && (!onlineTransitionAllowed() || privateHistoryEnabled()
          || history !== privateHistoryRevision() || quality !== (localStorage.getItem('alpha-quality') || 'normal'))) return null;
      const started = performance.now();
      let status;
      let reason;
      let transient = false;
      signal.throwIfAborted();
      const requestSignal = timeoutSignal(signal, 8000);
      try {
        const response = await fetch(path, { signal: requestSignal });
        status = response.status;
        if (response.ok) {
          const value = status === 204 ? null : await response.json();
          requestSignal.throwIfAborted();
          diagnostics?.record('lookup', { phase, status, reason: rows(value) ? 'results' : 'empty',
            durationMs: Math.round(performance.now() - started) });
          return value;
        }
        reason = 'http';
        transient = transientLookupStatuses.has(status);
      } catch (error) {
        signal.throwIfAborted();
        const name = (requestSignal.aborted ? requestSignal.reason : error)?.name;
        reason = name === 'TimeoutError' ? 'timeout'
          : name === 'TypeError' || name === 'NetworkError' ? 'network' : 'invalid-response';
        transient = reason === 'timeout' || reason === 'network';
      }
      diagnostics?.record('lookup-failed', { phase, status, reason,
        durationMs: Math.round(performance.now() - started) });
      const retry = transient && playbackNetworkAvailable() && takePlaybackRetry(retryBudget);
      if (!retry) return null;
      diagnostics?.record('retry', { phase, reason, status });
      await waitForRecordingRetry(signal, typeof retry === 'number' ? retry : 300);
    }
    signal.throwIfAborted();
    return null;
  }
  const query = new URLSearchParams({q:track.artist+' '+track.title});
  const found = await json('/api/global/search?'+query, 'global-search',
    value => value?.songs?.tracks?.length);
  const rows = (found?.songs?.tracks || []).filter(match);
  rows.sort((a,b)=>Number(b.album===track.album)-Number(a.album===track.album));
  for (const row of rows) {
    const source = eligible(youtube(row.videoId), metadataOnly && !/^[\w-]{11}$/.test(row.videoId) ? {} : row);
    if (source) yield source;
  }
  for (const provider of ['audius','regional','soundcloud']) {
    signal.throwIfAborted();
    if (provider==='audius' && track.sourceType==='audius' && track.playable!==false) {
      const source = eligible({url:'https://api.audius.co/v1/tracks/'+track.id.slice(3)+'/stream',label:'Audius',downloadable:false}, track);
      if (source) yield source;
    }
    if (provider==='regional' && (isAlbumatyTrack(track) || /\p{Script=Arabic}/u.test(names.join(' ')))) {
      const ids = isAlbumatyTrack(track) ? [track.id.slice(9)] :
        ((await json('/api/albumaty/search?'+query, 'regional-search', value => value?.tracks?.length))?.tracks || [])
          .filter(row => titles.some(title => key(title) === key(row.title)))
          .slice(0,3).map(row => row.id);
      const regional = [];
      const matched = [];
      for (const id of ids) {
        const data = await json('/api/albumaty/tracks/'+id, 'regional-recording', Boolean);
        if (!data || (!isAlbumatyTrack(track) && !match(data))) continue;
        matched.push(id);
        const primary = data.url ? [{url:data.url,label:data.source || 'Albumaty'}] : [];
        for (const entry of primary) {
          regional.push({ source: {...entry,url:'/api/audio-file?'+new URLSearchParams({id,url:entry.url})}, row: data });
        }
      }
      regional.sort((a,b)=>Number(a.source.label==='Esm3')-Number(b.source.label==='Esm3'));
      for (const { source, row } of regional) {
        const candidate = eligible(source, row);
        if (candidate) yield candidate;
      }
      for (const id of matched) {
        const alternatives = await json('/api/albumaty/sources/'+id, 'regional-sources', value => value?.length);
        for (const entry of alternatives || []) {
          if (entry.label !== 'Esm3') continue;
          const source = eligible({...entry,url:'/api/audio-file?'+new URLSearchParams({id,url:entry.url})}, entry);
          if (source) yield source;
        }
      }
      continue;
    }
    const params = new URLSearchParams({provider:provider==='regional'?'jamendo':provider,title:track.title,artist:track.artist});
    for (const row of await json('/api/candidates?'+params, 'provider-'+provider, value => value?.length) || []) {
      const source = match(row) && eligible(row, row);
      if (source) yield source;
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
