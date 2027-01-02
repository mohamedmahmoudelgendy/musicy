import { SMART_PERMISSION } from './smart-cache.js';
import { withTimeout } from './abort.js';
import { catalogStore } from './catalog-store.js';
import { isAlbumatyTrack } from './catalog.js';
import { getLoadedLocalCatalog, loadLocalCatalog } from './local-catalog.js';
import { mobileStandbyAllowed, networkMode, onlineTransitionAllowed, playbackNetworkAvailable } from './network-policy.js';
import { selectPlaybackSource } from './playback-source.js';
import { durationMatches, recordingFileMatchKey, recordingVersion } from './recording-match.js';
import { recordingMatchKey } from './search-keys.js';
import { authorizedDownload, authorizedTransitionStream, takePlaybackRetry, waitForRecordingRetry } from './recording-audio.js';
import { privateHistoryEnabled, privateHistoryRevision } from './storage.js';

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

async function transitionCandidates(track, signal) {
  if (recordingVersion(track).includes('preview') || !track.artist || !track.title) return [];
  const params = new URLSearchParams({ provider: 'jamendo', purpose: 'transition', title: track.title, artist: track.artist });
  const response = await fetch('/api/candidates?' + params, { signal: withTimeout(signal, 8000) });
  if (!response.ok) throw Error('Could not check transition availability.');
  const rows = await response.json();
  const seen = new Set();
  return (Array.isArray(rows) ? rows : []).filter(row => authorizedDownload(row)
    && ((row.permission === SMART_PERMISSION && /^[1-9][0-9]*$/.test(row.providerId)))
    && recordingFileMatchKey(row) === recordingFileMatchKey(track)
    && (!(track.duration > 0) || durationMatches(track.duration, Number(row.duration)))
    && (!track.album || !row.album || recordingMatchKey(track.album) === recordingMatchKey(row.album))
    && !seen.has(row.downloadUrl) && seen.add(row.downloadUrl));
}

export async function resolveTransitionStream(track, signal) {
  if (!onlineTransitionAllowed() || track.sourceType === 'device' || !(track.duration > 0)) return;
  const sources = await transitionCandidates(track, signal);
  signal.throwIfAborted();
  if (onlineTransitionAllowed() && sources.length === 1 && authorizedTransitionStream(sources[0])) return sources[0];
}
