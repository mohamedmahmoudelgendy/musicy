import { albumMetadataMatch, artistNames, fuzzyArtistMatch, mergeMetadataRows, metadataSources, trackMetadataMatch } from './search-metadata.js';
import { resolveArtistLinks, searchCatalog } from './catalog.js';
import { canonicalArtistKey, resolveArtist, rememberArtistIdentity } from './artist-identity.js';
import { interfaceLanguage } from './interface-preferences.js';
import { networkMode } from './network-policy.js';
import { loadLocalCatalog } from './local-catalog.js';
import { recordingVersion } from './recording-match.js';
import { compactSearchKey, searchKey, spellingKey, versionedQuery } from './search-keys.js';

const FOUND_MS = 300_000;
const MISS_MS = 30_000;
const blank = () => ({ artists: [], albums: [], tracks: [], bestArtist: null, bestTrack: null });
const incomplete = result => Object.values(result?.sourceStates || {}).some(state => !['ready','empty'].includes(state));
const searchCacheKey = query => [spellingKey(query), interfaceLanguage(), 'yt-albumaty-v2'].join('|');

// Android's WebView 113 supports timeout(), but not AbortSignal.any().
function joinSignals(first, second) {
  if (AbortSignal.any) return AbortSignal.any([first, second]);
  const controller = new AbortController();
  for (const signal of [first, second]) {
    if (signal.aborted) controller.abort(signal.reason);
    else signal.addEventListener('abort', () => controller.abort(signal.reason), { once: true });
  }
  return controller.signal;
}

export function createSearchSession(onResults, countSavedPlaylists, dependencies = {}) {
  const loadCatalog = dependencies.loadCatalog || loadLocalCatalog;
  const searchOnline = dependencies.search || searchCatalog;
  const getMode = dependencies.mode || networkMode;
  const isOnline = dependencies.online || (() => navigator.onLine);
  const requestMetadata = dependencies.fetch || ((...args) => fetch(...args));
  const debounceMs = dependencies.debounceMs ?? 350;
  const cache = new Map();
  const inFlight = new Map();
  let catalog;
  let active;
  const ready = loadCatalog().then((value) => { catalog = value; }).catch(() => {});

  function local(query, category) {
    const phrase = searchKey(query);
    const hits = catalog?.find(query.replace(/^(?:أغنية|اغنية|اغنيه)\s+/u,'')) || blank();
    const result = project({ ...blank(), ...hits, albums: category !== 'tracks' && category !== 'artist'
      && phrase ? catalog?.albumsMatching(phrase) || [] : [] }, category);
    const artist = result.artists.some((item) => searchKey(item.title).startsWith(phrase));
    const song = result.tracks.some((item) => searchKey(item.title).startsWith(phrase));
    const savedCount = category === 'all' || category === 'playlist' ? countSavedPlaylists(phrase) : 0;
    const coverage = Boolean(savedCount || result.bestArtist || result.bestTrack || result.albums.length
      || (category !== 'tracks' && (hits.matchedArtist && result.artists.length || artist))
      || (category !== 'artist' && result.tracks.length && (hits.matchedTrack || song
        || (category === 'tracks' && hits.matchedArtist))));
    return { ...result, coverage, savedCount };
  }

  function filterOnline(query, raw) {
    const { phrase, variant } = versionedQuery(query);
    const relevant = (item) => {
      const name = searchKey(item.title.replace(/^[اأإ]غان[يى]\s+/u, ''));
      return name.includes(phrase) || compactSearchKey(name).includes(compactSearchKey(phrase));
    };
    const intent = catalog?.intent(query);
    const tracks = raw.songs.tracks.filter((track) => {
      const indexed = catalog?.recording?.(track.id);
      const metadata = indexed ? { ...track, artist: track.artist || indexed.artist,
        album: track.album || indexed.album, aliases: indexed.aliases || track.aliases } : track;
      return recordingVersion(metadata) === variant && (versionedQuery(track.title).phrase.includes(phrase)
        || trackMetadataMatch(phrase, metadata, intent?.artist && artistNames(intent.artist)
          .some(name => searchKey(name) === searchKey(metadata.artist)) ? intent.artist : undefined));
    });
    return {
      ...raw, songs: { tracks }, artists: variant ? [] : raw.artists.filter(a => relevant(a) || fuzzyArtistMatch(phrase, a)),
      albums: variant ? [] : raw.albums.filter(album => relevant(album) || albumMetadataMatch(phrase, album))
    };
  }

  function remember(key, filtered, submitted = false) {
    const complete = !incomplete(filtered);
    const result = complete ? catalog?.merge(filtered) || filtered : filtered;
    const found = result.songs.tracks.length || result.artists.length || result.albums.length;
    const ttl = complete && found ? FOUND_MS : MISS_MS;
    const now = Date.now();
    for (const [entry, value] of cache) if (value.expires <= now) cache.delete(entry);
    cache.delete(key);
    if (cache.size >= 64) cache.delete(cache.keys().next().value);
    cache.set(key, { result, complete, submitted, expires: Date.now() + ttl });
    return result;
  }

  function cancelRequestsExcept(key) {
    for (const [id, task] of inFlight) {
      if (id === key) continue;
      task.controller.abort();
      inFlight.delete(id);
    }
  }

  function request(query, key, submit) {
    if (!inFlight.has(key)) {
      const controller = new AbortController();
      const signal = joinSignals(controller.signal, AbortSignal.timeout(14_000));
      const task = { controller, pending: undefined, submitted: submit };
      task.pending = Promise.resolve().then(() => searchOnline(query, signal, catalog?.intent(query), raw => {
        if (!active || searchCacheKey(active.query) !== key || signal.aborted) return;
        task.partial = filterOnline(query, raw);
        show(active, local(active.query, active.category), task.partial, 'partial', true);
      }, { submit }))
        .then(data => {
          signal.throwIfAborted();
          return remember(key, filterOnline(query, data), submit);
        }).catch(error => {
          if (controller.signal.aborted || !task.partial) throw error;
          const sourceStates = Object.fromEntries(Object.entries(task.partial.sourceStates || {}).map(([name, status]) =>
            [name, status === 'loading' ? 'unavailable' : status]));
          return remember(key, { ...task.partial, sourceStates }, submit);
        }).finally(() => { if (inFlight.get(key) === task) inFlight.delete(key); });
      inFlight.set(key, task);
    }
    return inFlight.get(key).pending;
  }

  function replaceActive(next) {
    active?.alias?.abort();
    const key = next && getMode() !== 'offline' ? searchCacheKey(next.query) : undefined;
    cancelRequestsExcept(key);
    active = next;
    if (active) update(active);
  }

  function show(requestState, hits, remote, status, pending = false) {
    if (active !== requestState) return;
    const candidates = mergeMetadataRows('artist', hits.artists, remote?.artists || []);
    const exact = candidates.filter(artist => artistNames(artist)
      .some(name => compactSearchKey(name) === compactSearchKey(requestState.query)));
    const result = project({
      ...hits,
      bestArtist: exact.length === 1 ? exact[0] : exact.length ? null : hits.bestArtist,
      tracks: mergeRows(hits.tracks, remote?.songs.tracks, 'recordingId'),
      artists: candidates,
      albums: mergeMetadataRows('album', hits.albums, remote?.albums || [])
    }, requestState.category);
    const visibleRemote = remote && project({
      ...blank(), ...remote, tracks: remote.songs.tracks
    }, requestState.category);
    onResults({
      ...result, status, sourceStates: remote?.sourceStates, categoryStates: remote?.categoryStates,
      pending, submitted: requestState.submit,
      verified: hits.coverage || Boolean(visibleRemote && (visibleRemote.tracks.length
        || visibleRemote.artists.length || visibleRemote.albums.length)),
      tracks: (result.bestArtist && !result.tracks.length ? remote?.songs?.tracks?.filter(t=>t.artistId===result.bestArtist.artistId) || [] : result.tracks).filter((track) => !result.bestTrack || track.id !== result.bestTrack.id)
    }, pending);
  }

  async function update(state) {
    if (!catalog) await ready;
    if (active !== state) return;
    const { query, category, submit } = state;
    const hits = local(query, category);
    const key = searchCacheKey(query);
    const entry = cache.get(key);
    const cached = entry?.expires > Date.now() ? entry : undefined;
    const mode = getMode();
    if (mode === 'offline') return show(state, hits);
    if (cached?.complete && (!submit || cached.submitted)) return show(state, hits, cached.result);
    let ongoing = inFlight.get(key);
    // Explicit lookup can cover more providers than speculative typing.
    if (submit && ongoing && !ongoing.submitted) {
      ongoing.controller.abort();
      inFlight.delete(key);
      ongoing = undefined;
    }
    const continuing = Boolean(ongoing);
    if (!spellingKey(query) || !isOnline() || (!submit && !continuing && (mode === 'saver' || spellingKey(query).length < 3 || hits.bestArtist || hits.bestTrack))) {
      return show(state, hits, cached?.result, cached ? 'partial' : undefined);
    }
    show(state, hits, ongoing?.partial || cached?.result, undefined, true);
    if (!submit && !continuing) {
      await new Promise(resolve => setTimeout(resolve, debounceMs));
      if (active !== state) return;
    }
    try {
      const remote = await request(query, key, submit);
      show(state, local(query, category), remote, incomplete(remote) ? 'partial' : undefined);
      const candidates = [...hits.artists, ...remote.artists].filter(artist => artistNames(artist)
        .some(name => compactSearchKey(name) === compactSearchKey(query)));
      const target = candidates.map(artist => resolveArtist(artist)).find(artist => artist.refs.some(ref => ref.provider === 'youtube' || ref.provider === 'spotify') &&
        !artist.refs.some(ref => ref.provider === 'musicbrainz'));
      if (active === state && submit && target) {
        const controller = state.alias = new AbortController();
        try {
          const signal = joinSignals(controller.signal, AbortSignal.timeout(6000));
          const enriched = await resolveArtistLinks(target, signal);
          if (active !== state || signal.aborted) return;
          await rememberArtistIdentity(enriched);
          if (active !== state || signal.aborted) return;
          const artists = remote.artists.map(artist => canonicalArtistKey(artist) === canonicalArtistKey(target) ? enriched : artist);
          if (!artists.includes(enriched)) artists.push(enriched);
          const result = remember(key, { ...remote, artists }, true);
          show(state, local(query, category), result, incomplete(result) ? 'partial' : undefined);
        } catch {} finally { if (state.alias === controller) state.alias = undefined; }
      }
      if (active === state && submit && getMode() === 'normal' && !incomplete(remote) && !hits.coverage && !remote.artists.length &&
          !remote.songs.tracks.length && ['all','artist'].includes(category)) {
        const controller = state.alias = new AbortController();
        const signal = joinSignals(controller.signal, AbortSignal.timeout(6000));
        try {
          const response = await requestMetadata('/api/artist-aliases?' + new URLSearchParams({ q: query }), { signal });
          if (response.ok) {
            const artists = await response.json();
            if (!signal.aborted && active === state) {
              const enriched = remember(key, filterOnline(query, { ...remote, artists }), true);
              show(state, local(query, category), enriched);
            }
          }
        } catch {} // optional metadata enrichment must not override an already displayed result
        finally { if (state.alias === controller) state.alias = undefined; }
      }
    } catch (error) {
      if (error.name === 'AbortError' && active !== state) return;
      const remote = cached || error.sourceStates ? { ...blank(), songs: { tracks: [] },
        ...cached?.result, sourceStates: error.sourceStates || cached?.result.sourceStates } : undefined;
      show(state, hits, remote, error.status === 429 ? 'limited' : 'unavailable');
    }
  }

  (dependencies.events || globalThis.document)?.addEventListener('musicy-network-policy', () => {
    cancelRequestsExcept(undefined);
    if (active) replaceActive({ query: active.query, category: active.category, submit: false });
  });
  return {
    start(query, category, submit) {
      replaceActive(query ? { query, category, submit } : undefined);
    },
    stop() { replaceActive(undefined); },
    catalog: () => catalog
  };
}

function project(result, category) {
  if (category === 'all') return result;
  return {
    ...result, bestArtist: null, bestTrack: null,
    tracks: category === 'tracks' ? result.tracks : [],
    artists: category === 'artist' ? result.artists : [],
    albums: category === 'album' || category === 'playlist' ? result.albums : []
  };
}

function mergeRows(first, second = [], identity) {
  const rows = new Map();
  for (const row of [...first, ...second]) {
    const id = JSON.stringify([row[identity] || row.id, recordingVersion(row)]);
    const existing = rows.get(id);
    if (existing) rows.set(id, { ...existing, metadataSources: [...new Set([...metadataSources(existing), ...metadataSources(row)])] });
    else rows.set(id, row);
  }
  return [...rows.values()];
}
