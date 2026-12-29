import { artistRoute, normalizeArtistRef, registerYouTubeArtistAlias, resolveArtist } from './artist-identity.js';
import { withTimeout } from './abort.js';
import { combineArtistDirectories, mergeDirectoryRecordings } from './artist-directory.js';
const apiOrigin = '';

const ALBUMATY_TRACK_ID = /^albumaty-(\d{1,10})$/;

export function isAlbumatyTrack(track) {
  return track?.sourceType === 'albumaty' && ALBUMATY_TRACK_ID.test(track.id);
}

import { isChartReference } from './chart-actions.js';

export function isCatalogTrack(track) {
  if (isChartReference(track)) return true;
  return (track?.sourceType==='audius' && /^au-[a-zA-Z0-9]+$/.test(track.id)) || (track?.sourceType==='mbcatalog' && /^musicbrainz-[a-f0-9-]{36}$/.test(track.id)) || (track?.sourceType === 'device' && /^device-[\w-]+$/.test(track.id)) || (track?.sourceType === "ytmusic" && /^yt-[A-Za-z0-9_-]{11}$/.test(track.id)) || isAlbumatyTrack(track) || (track?.sourceType === 'official' &&
    /^musicbrainz-[a-f0-9-]{36}$/.test(track.id));
}

async function requestAlbumaty(path, signal) {
  const response = await fetch(`${apiOrigin}/api/albumaty/${path}`, { signal, credentials: 'omit' });
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.error || 'Albumaty is temporarily unavailable'),
    { status: response.status });
  return data;
}

function albumatyTrack({ id, title, artist, artistId, album, albumId, duration, sourceUrl, artworkUrl, creditsChecked }) {
  return {
    id: `albumaty-${id}`,
    title,
    artist,
    artistId: artistId ? `artist:albumaty:${artistId}` : undefined,
    album,
    albumId,
    duration,
    sourceUrl,
    artworkUrl,
    creditsChecked,
    sourceType: 'albumaty',
    sourceLabel: 'Albumaty',
    format: 'MP3'
  };
}

let searchRequestId = 0;
export async function searchCatalog(query, signal, intent, onPartial = () => {}, { submit = true } = {}) {
  const requestId = ++searchRequestId;
  const sources = [{ name: 'YouTube Music', load: async () => {
    const response = await fetch('/api/global/search?' + new URLSearchParams({q:query}), {signal});
    if (!response.ok) throw Object.assign(new Error('Global catalog unavailable'), {status: response.status});
    const data = await response.json();
    return data;
  }}];
  const arabic = /\p{Script=Arabic}/u;
  const albumatyQuery = arabic.test(query) ? (arabic.test(intent?.title || '') ? intent.title : query)
    : !intent?.title && arabic.test(intent?.artist?.title || '') ? intent.artist.title : submit ? query : '';
  if (albumatyQuery) {
    const params = new URLSearchParams({q:albumatyQuery,include:'collections'});
    sources.push({ name: 'Albumaty', load: async () => {
      const data = await requestAlbumaty('search?'+params, signal);
      return { artists: (data.collections?.artists || []).map(artist => ({ ...artist, sourceLabel: 'Albumaty' })),
        albums: (data.collections?.albums || []).map(album => ({ ...album, sourceLabel: 'Albumaty' })),
        songs: { tracks: (data.tracks || []).map(albumatyTrack) } };
    }});
  }
  const results = new Map();
  const diagnostics = [];
  const states = Object.fromEntries(sources.map(source => [source.name, 'loading']));
  function combined() {
    const rows = sources.map(source => results.get(source.name)).filter(Boolean);
    return { artists: rows.flatMap(row => row.artists || []),
      albums: rows.flatMap(row => row.albums || []),
      songs: { tracks: rows.flatMap(row => row.songs?.tracks || []) },
      sourceStates: { ...states }, diagnostics: [...diagnostics],
      categoryStates: Object.fromEntries([...results].filter(([, row]) => row.categoryStates)
        .map(([source, row]) => [source, row.categoryStates])) };
  }
  await Promise.all(sources.map(async source => {
    const started = performance.now();
    try {
      const data = await source.load();
      if (signal.aborted) return;
      results.set(source.name, data);
      states[source.name] = Object.values(data.categoryStates || {}).some(value => !['ready','empty'].includes(value))
        ? 'partial' : (data.artists?.length || data.albums?.length || data.songs?.tracks?.length) ? 'ready' : 'empty';
    } catch (error) {
      if (signal.aborted) return;
      states[source.name] = error.status === 429 ? 'limited' : 'unavailable';
    }
    const data = results.get(source.name);
    for (const [category, rows] of Object.entries({ artists: data?.artists, albums: data?.albums, songs: data?.songs?.tracks })) {
      diagnostics.push({ requestId, source: source.name, category, elapsedMs: performance.now() - started,
        queryVariant: source.name === 'Albumaty' && albumatyQuery !== query ? 'verified-alias-or-title' : 'original',
        status: data?.categoryStates?.[category] || states[source.name], returnedCount: rows?.length || 0 });
    }
    if (!signal.aborted && results.size) onPartial(combined());
  }));
  signal.throwIfAborted();
  if (!results.size) throw Object.assign(new Error('All metadata sources unavailable'), {
    status: Object.values(states).includes('limited') ? 429 : 503, sourceStates: { ...states }
  });
  return combined();
}

export async function loadAlbumatyCollection(kind,item,signal) {
  if (kind !== 'artist') {
    const ids = [...new Set([item.id, ...(item.sourceIds || [])].filter(Boolean))];
    const pages = await Promise.allSettled(ids.map(id => single(kind, { ...item, id }, signal)));
    signal.throwIfAborted();
    const available = pages.filter(page => page.status === 'fulfilled').map(page => page.value);
    if (!available.length && pages.length) throw pages[0].reason;
    return { albums: [], tracks: mergeDirectoryRecordings(...available.map(page => page.tracks || [])),
      artworkUrl: available.find(page => page.artworkUrl)?.artworkUrl,
      incomplete: available.length !== pages.length };
  }
  return loadArtistDirectory(item, signal);
}

export async function resolveArtistLinks(item, signal) {
  const artist = resolveArtist(item);
  const ids = Object.fromEntries(artist.refs.map(ref => [ref.provider, ref.rawId]));
  if (ids.musicbrainz && ids.youtube) return artist;
  const resource = ids.spotify ? 'https://open.spotify.com/artist/' + ids.spotify
    : ids.youtube ? 'https://www.youtube.com/channel/' + ids.youtube : '';
  if (!resource) return artist;
  const result = await fetch('/api/identity?' + new URLSearchParams({ resource }), { signal })
    .then(response => response.ok ? response.json() : {}).catch(() => ({}));
  signal.throwIfAborted();
  if (!result?.mbid) return resolveArtist(artist);
  const confirmed = Object.entries({ youtube: result.youtube, musicbrainz: result.mbid, spotify: result.spotify })
    .map(([provider, id]) => normalizeArtistRef(id, provider, 'MusicBrainz relationship')).filter(Boolean);
  const resolved = resolveArtist(artist, confirmed);
  if (resolved.refs.some(ref => ref.provider === 'musicbrainz' && ref.rawId === result.mbid)) {
    resolved.aliases = [...new Set([...resolved.aliases, ...(result.aliases || []).filter(alias => typeof alias === 'string')])];
  }
  return resolved;
}

const routeMatches = (ref, page) => ref.provider === page.provider &&
  normalizeArtistRef(page.rawId, page.provider)?.rawId === ref.rawId;

export function isFreshArtistDirectory(item, directory, now = Date.now()) {
  const refs = resolveArtist(item)?.refs.filter(artistRoute) || [];
  const coverage = directory?.coverage || [];
  if (!refs.length || !refs.every(ref => coverage.some(page => routeMatches(ref, page)))) return false;
  return coverage.every(page => ['ready', 'empty', 'partial'].includes(page.status) &&
    now >= page.asOf && now - page.asOf < 900_000);
}

export async function loadArtistDirectory(item, signal, onPartial = () => {}, previous) {
  let artist = resolveArtist(item);
  const directories = new Map();
  for (const directory of previous?.sourceDirectories || []) {
    const rawId = directory.rawId || previous.coverage?.find(page => page.provider === directory.provider)?.rawId;
    if (artist.refs.some(ref => routeMatches(ref, { provider: directory.provider, rawId }))) {
      directories.set(directory.provider, { ...directory, rawId });
    }
  }
  const statuses = new Map();
  for (const status of previous?.coverage || []) {
    if (!directories.has(status.provider)) continue;
    const list = statuses.get(status.provider) || [];
    list.push(status);
    statuses.set(status.provider, list);
  }
  const requests = new Map();
  let learnedChannel = false;
  const snapshot = () => ({ ...combineArtistDirectories(artist, [...directories.values()], [...statuses.values()].flat()),
    sourceDirectories: [...directories.values()] });
  function start(ref) {
    const id = artistRoute(ref);
    if (id === undefined || requests.has(ref.provider)) return;
    statuses.set(ref.provider, [{ provider: ref.provider, rawId: ref.rawId, section: 'directory', status: 'pending' }]);
    requests.set(ref.provider, (async () => {
      try {
        const providerSignal = withTimeout(signal, 22_000);
        const directory = await single('artist', { ...artist, id }, providerSignal);
        providerSignal.throwIfAborted();
        if (ref.provider === 'youtube' && registerYouTubeArtistAlias(ref.rawId, directory.youtubeChannelId)) {
          learnedChannel = true;
          artist = resolveArtist(artist);
        }
        const sourceLabel = { youtube: 'YouTube Music', musicbrainz: 'MusicBrainz', albumaty: 'Albumaty' }[ref.provider];
        const albums = (directory.albums || []).map(album => ({ ...album, sourceLabel: album.sourceLabel || sourceLabel }));
        const tracks = directory.tracks || [];
        const current = directories.get(ref.provider);
        const validPages = current?.pages || {};
        const ordered = [...(directory.coverage || [
          { section: 'albums', status: albums.length ? 'ready' : 'empty' },
          { section: 'songs', status: tracks.length ? 'ready' : 'empty' }
        ])].map(page => ({ ...page, provider: ref.provider, rawId: ref.rawId, asOf: Date.now() }));
        statuses.set(ref.provider, ordered);
        directories.set(ref.provider, { ...directory, pages: validPages, provider: ref.provider, rawId: ref.rawId,
          albums: [...new Map([...Object.entries(validPages).filter(([section]) => section !== 'songs').flatMap(([, rows]) => rows),
            ...albums].map(row => [row.id, row])).values()],
          tracks: [...new Map([...(validPages.songs || []), ...tracks].map(row => [row.id, row])).values()] });
      } catch (error) {
        if (signal.aborted) return;
        statuses.set(ref.provider, [{ provider: ref.provider, rawId: ref.rawId, section: 'directory',
          status: error.status === 429 ? 'limited' : 'unavailable', asOf: Date.now() }]);
      }
      if (!signal.aborted) onPartial(snapshot());
    })());
  }
  for (const ref of artist.refs) start(ref);
  const enrichSignal = withTimeout(signal, 5_000);
  try {
    const enriched = await resolveArtistLinks(artist, enrichSignal);
    artist = resolveArtist(enriched);
  } catch {
    signal.throwIfAborted();
  }
  for (const ref of artist.refs) start(ref);
  await Promise.all(requests.values());
  signal.throwIfAborted();
  if (learnedChannel && !artist.refs.some(ref => ref.provider === 'musicbrainz')) {
    try {
      artist = await resolveArtistLinks(artist, withTimeout(signal, 5_000));
    } catch {
      signal.throwIfAborted();
    }
    for (const ref of artist.refs) start(ref);
    await Promise.all(requests.values());
  }
  signal.throwIfAborted();
  return snapshot();
}

export async function loadArtistPage(item, directory, coverage, signal) {
  if (coverage.provider !== 'youtube' || !coverage.nextCursor) return directory;
  const url = '/api/global/artist/' + encodeURIComponent(coverage.rawId) + '?' + new URLSearchParams({ cursor: coverage.nextCursor });
  const response = await fetch(url, { signal });
  if (!response.ok) throw Object.assign(new Error('Artist page unavailable'), { status: response.status });
  const page = await response.json();
  signal.throwIfAborted();
  if (page.section !== coverage.section || !Array.isArray(page.items)) throw Error('Invalid artist page');
  const { items } = page;
  const status = ['ready', 'empty', 'partial'].includes(page.status) ? page.status : 'partial';
  const nextCursor = typeof page.nextCursor === 'string' && page.nextCursor !== coverage.nextCursor
    ? page.nextCursor : null;
  const sourceDirectories = directory.sourceDirectories.map(source => {
    if (source.provider !== coverage.provider) return source;
    const pages = source.pages || {};
    const rows = items.map(row => ({ ...row, sourceLabel: 'YouTube Music' }));
    const field = coverage.section === 'songs' ? 'tracks' : 'albums';
    return { ...source, [field]: [...new Map([...(source[field] || []), ...rows].map(row => [row.id, row])).values()],
      pages: { ...pages, [coverage.section]: [...new Map([...(pages[coverage.section] || []), ...rows]
        .map(row => [row.id, row])).values()] } };
  });
  const next = directory.coverage.map(entry => entry.provider === coverage.provider && entry.section === coverage.section
    ? { ...entry, status, nextCursor, asOf: Date.now(), totalKnown: Number.isFinite(page.totalKnown) ? page.totalKnown : null }
    : entry);
  return { ...combineArtistDirectories(item, sourceDirectories, next), sourceDirectories };
}

async function single(kind,item,signal) {
  if (String(item.id).startsWith('au-')) {
    const r=await fetch('/api/audius/'+kind+'?'+new URLSearchParams({q:item.id.slice(3)}),{signal});
    if (!r.ok) throw Error('Audius unavailable');
    const data=await r.json();
    for (const t of data.tracks) {t.album=item.title;t.artistId=item.artistId;}
    return data;
  }
  if (String(item.id).startsWith('mb-')) {
    const r=await fetch('/api/mb/'+kind+'/'+item.id.slice(3),{signal});
    if (!r.ok) throw Error('MusicBrainz unavailable');
    const data=await r.json();
    for (const track of data.tracks) track.artistId=item.artistId;
    return data;
  }
  if (String(item.id).startsWith('yt-')) {
    const r = await fetch('/api/global/'+kind+'/'+encodeURIComponent(item.id.slice(3)),{signal});
    if (!r.ok) throw Object.assign(new Error('Collection unavailable'), { status: r.status });
    return r.json();
  }
  const { tracks, albums = [], artworkUrl } = await requestAlbumaty(
    `collections/${kind}/${encodeURIComponent(item.id)}`, signal
  );
  return {
    tracks: tracks.map((track) => albumatyTrack({
      ...track,
      artist: track.artist || (kind === 'artist' ? item.title : item.artist || ''),
      album: kind === 'album' ? item.title : track.album,
      albumId: kind === 'album' ? item.id : track.albumId,
      artworkUrl: track.artworkUrl || item.artworkUrl
    })),
    albums,
    artworkUrl
  };
}

export function restoreAlbumatyTrack(track) {
  return albumatyTrack({
    ...track,
    sourceUrl: `https://www.albumaty.com/song/${track.id}.html`
  });
}

export function loadAlbumatyTrack(trackId, signal) {
  const id = encodeURIComponent(trackId.slice('albumaty-'.length));
  return requestAlbumaty(`tracks/${id}`, signal);
}

export function albumatyArtworkUrl(trackId) {
  const match = ALBUMATY_TRACK_ID.exec(trackId);
  return match ? `${apiOrigin}/api/albumaty/artwork/${match[1]}` : '';
}

export function albumatyCollectionArtworkUrl(kind, id) {
  if ((kind !== 'artist' && kind !== 'album') || !/^\d{1,10}$/.test(id)) return '';
  return `${apiOrigin}/api/albumaty/artwork/${kind}/${id}`;
}

