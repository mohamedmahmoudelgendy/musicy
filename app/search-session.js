import { searchCatalog } from './catalog.js';
import { loadLocalCatalog } from './local-catalog.js';
import { recordingVersion } from './recording-match.js';
import { compactSearchKey, searchKey, spellingKey, versionedQuery } from './search-keys.js';

const FOUND_MS = 300_000;
const MISS_MS = 30_000;
const blank = () => ({ artists: [], albums: [], tracks: [], bestArtist: null, bestTrack: null });

export function createSearchSession(onResults, countSavedPlaylists) {
  const cache = new Map();
  const inFlight = new Map();
  let catalog;
  let active;
  const ready = loadLocalCatalog().then((value) => { catalog = value; }).catch(() => {});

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

  function remember(query, key, raw) {
    const { phrase, variant } = versionedQuery(query);
    const relevant = (item) => {
      const name = searchKey(item.title.replace(/^[اأإ]غان[يى]\s+/u, ''));
      return name.includes(phrase) || compactSearchKey(name).includes(compactSearchKey(phrase));
    };
    const intent = catalog?.intent(query);
    const tracks = raw.songs.tracks.filter((track) => recordingVersion(track) === variant
      && ((intent?.title && searchKey(track.title).includes(intent.title) && [intent.artist.title,...(intent.artist.aliases || [])].some(n=>searchKey(n)===searchKey(track.artist))) || versionedQuery(track.title).phrase.includes(phrase) || searchKey(track.artist).includes(phrase) || phrase.split(" ").every(t=>searchKey(track.artist+" "+track.title).includes(t))));
    const filtered = {
      ...raw, songs: { tracks }, artists: variant ? [] : raw.artists.filter(a=>relevant(a) || a.aliases?.some(name=>compactSearchKey(name)===compactSearchKey(phrase))),
      albums: variant ? [] : raw.albums.filter(relevant)
    };
    const result = catalog?.merge(filtered) || filtered;
    const ttl = result.songs.tracks.length || result.artists.length || result.albums.length ? FOUND_MS : MISS_MS;
    const now = Date.now();
    for (const [entry, value] of cache) if (value.expires <= now) cache.delete(entry);
    cache.delete(key);
    if (cache.size >= 64) cache.delete(cache.keys().next().value);
    cache.set(key, { result, expires: Date.now() + ttl });
    return result;
  }

  function request(query, key) {
    if (!inFlight.has(key)) {
      const pending = searchCatalog(query, AbortSignal.timeout(14_000), catalog?.intent(query))
        .then((data) => remember(query, key, data)).finally(() => inFlight.delete(key));
      inFlight.set(key, pending);
    }
    return inFlight.get(key);
  }

  function show(requestState, hits, remote, status, pending = false) {
    if (active !== requestState) return;
    const candidates = mergeRows(hits.artists, remote?.artists, 'artistId');
    const exact = candidates.filter(artist => [artist.title,...(artist.aliases || [])]
      .some(name => compactSearchKey(name) === compactSearchKey(requestState.query)));
    const result = project({
      ...hits,
      bestTrack: hits.bestTrack || (catalog?.intent(requestState.query)?.title ? remote?.songs.tracks[0] : null),
      bestArtist: hits.bestArtist || (exact.length === 1 ? exact[0] : null),
      tracks: mergeRows(hits.tracks, remote?.songs.tracks, 'recordingId'),
      artists: mergeRows(hits.artists, remote?.artists, 'artistId'),
      albums: mergeRows(hits.albums, remote?.albums, 'id')
    }, requestState.category);
    const visibleRemote = remote && project({
      ...blank(), ...remote, tracks: remote.songs.tracks
    }, requestState.category);
    onResults({
      ...result, status, pending, submitted: requestState.submit,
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
    const key = spellingKey(query);
    const cached = cache.get(key);
    if (cached?.expires > Date.now()) return show(state, hits, cached.result);
    if (!key || !navigator.onLine || (!submit && key.length < 3)) return show(state, hits);
    show(state, hits, undefined, undefined, true);
    if (!submit) {
      await new Promise(resolve => setTimeout(resolve, 350));
      if (active !== state) return;
    }
    try {
      const remote = await request(query, key);
      show(state, local(query, category), remote);
      if (active===state && !hits.bestArtist && !hits.bestTrack && !remote.artists.length &&
          !remote.songs.tracks.length && ['all','artist'].includes(category)) {
        const response=await fetch('/api/artist-aliases?'+new URLSearchParams({q:query}),{signal:AbortSignal.timeout(6000)});
        if (response.ok && active===state) {
          const enriched=remember(query,key,{...remote,artists:await response.json()});
          show(state,local(query,category),enriched);
        }
      }
    } catch (error) {
      show(state, hits, undefined, error.status === 429 ? 'limited' : 'unavailable');
    }
  }

  return {
    start(query, category, submit) {
      active = query ? { query, category, submit } : undefined;
      if (active) update(active);
    },
    stop() { active = undefined; },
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
    const id = row[identity] || row.id;
    if (!rows.has(id)) rows.set(id, row);
  }
  return [...rows.values()];
}
