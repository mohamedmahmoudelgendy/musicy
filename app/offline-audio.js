import { withTimeout } from './abort.js';
import { catalogStore } from './catalog-store.js';
import { isAlbumatyTrack } from './catalog.js';
import { getLoadedLocalCatalog, loadLocalCatalog } from './local-catalog.js';
import { networkMode } from './network-policy.js';
import { selectPlaybackSource } from './playback-source.js';
import { recordingVersion } from './recording-match.js';
import { recordingMatchKey } from './search-keys.js';
import { el } from './ui-elements.js';

const supported = 'audio/*,.mp3,.m4a,.aac,.ogg,.opus,.flac,.wav';
const maxBytes = 60 * 1024 * 1024;
let notice;

function show(message) {
  if (!notice) {
    notice = el('p', 'account-sync-notice');
    notice.setAttribute('role', 'status');
    document.body.append(notice);
  }
  notice.textContent = message;
}

export function chooseOfflineAudio(track) {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = supported;
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    if (!file) return;
    try {
      await saveOfflineAudio(track, file);
      show(`Saved “${track.title}” on this device.`);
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
  if (!format.codec) throw Error('Unsupported audio format');
  const bytes = await file.arrayBuffer();
  const id = recording.recordingId || `recording:${track.id}`;
  await catalogStore.saveFile(id, { title: track.title, artist: track.artist,
    local: true, blob: new Blob([bytes], { type: file.type }) });
}

export async function resolveRecording(track, signal, options) {
  return selectPlaybackSource(track, signal, {
    mode: networkMode(), readLibrary: () => catalogStore.deviceLibrary(),
    readFile: id => catalogStore.file(id), readCatalog: loadLocalCatalog, getLoadedCatalog: getLoadedLocalCatalog,
    candidates: (track, indexed, artist, signal) => candidates(track, indexed, artist, signal, options?.diagnostics),
    online: () => networkMode() !== 'offline'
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
