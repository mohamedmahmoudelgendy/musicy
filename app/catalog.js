import { searchKey } from './search-keys.js';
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

export async function searchCatalog(query, signal, intent, onPartial = () => {}) {
  const response = await fetch('/api/global/search?' + new URLSearchParams({ q: query }), { signal });
  if (!response.ok) throw Object.assign(new Error('YouTube Music metadata unavailable'), { status: response.status });
  const data = await response.json();
  const categories = data.categoryStates || {};
  data.sourceStates = { 'YouTube Music': Object.values(categories).includes('unavailable') ? 'partial' : 'ready' };
  data.categoryStates = { 'YouTube Music': categories };
  onPartial(data);
  return data;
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

// Metadata identity comes from YouTube Music browse IDs. Legacy references
// remain usable for saved playback and are never queried as metadata sources.
export async function resolveArtistLinks(item, signal) {
  signal?.throwIfAborted();
  return resolveArtist(item);
}

const routeMatches = (ref, page) => ref.provider === page.provider &&
  normalizeArtistRef(page.rawId, page.provider)?.rawId === ref.rawId;

export function isFreshArtistDirectory(item, directory, now = Date.now()) {
  const refs = resolveArtist(item)?.refs.filter(ref => ref.provider === 'youtube') || [];
  const coverage = directory?.coverage || [];
  if (!refs.length || !refs.every(ref => coverage.some(page => routeMatches(ref, page)))) return false;
  return coverage.every(page => ['ready', 'empty', 'partial'].includes(page.status) &&
    now >= page.asOf && now - page.asOf < 86_400_000);
}

export async function loadArtistDirectory(item, signal, onPartial = () => {}, previous) {
  let artist = resolveArtist(item);
  if (!artist.refs.some(ref => ref.provider === 'youtube')) {
    const found = await searchCatalog(item.title, signal);
    const names = [item.title, ...(item.aliases || [])].map(value => value.normalize('NFKC').toLocaleLowerCase());
    const match = found.artists.find(row => names.includes(row.title.normalize('NFKC').toLocaleLowerCase()));
    if (!match) throw Error('No matching YouTube Music artist');
    artist = resolveArtist(match);
  }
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
    if (ref.provider !== 'youtube') return;
    const id = artistRoute(ref);
    if (id === undefined || requests.has(ref.provider)) return;
    statuses.set(ref.provider, [{ provider: ref.provider, rawId: ref.rawId, section: 'directory', status: 'pending' }]);
    requests.set(ref.provider, (async () => {
      try {
        const providerSignal = withTimeout(signal, 22_000);
        const directory = await single('artist', { ...artist, id }, providerSignal);
        providerSignal.throwIfAborted();
        if (ref.provider === 'youtube' && directory.youtubeChannelId) artist.youtubeChannelId = directory.youtubeChannelId;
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

async function single(kind, item, signal) {
  let id = String(item.id || '');
  if (!/^yt-[\w-]+$/.test(id)) {
    const result = await searchCatalog([item.title, item.artist].filter(Boolean).join(' '), signal);
    const rows = kind === 'artist' ? result.artists : result.albums;
    const normalize = value => String(value || '').normalize('NFKC').trim().toLocaleLowerCase();
    const match = rows.find(row => normalize(row.title) === normalize(item.title)
      && (kind === 'artist' || !item.artist || normalize(row.artist) === normalize(item.artist)));
    if (!match) throw Error('No matching YouTube Music collection');
    id = match.id;
  }
  const response = await fetch('/api/global/' + kind + '/' + encodeURIComponent(id.slice(3)), { signal });
  if (!response.ok) throw Object.assign(new Error('Collection unavailable'), { status: response.status });
  return response.json();
}

export function restoreAlbumatyTrack(track) {
  return albumatyTrack({
    ...track,
    sourceUrl: `https://www.albumaty.com/song/${track.id}.html`
  });
}

// Legacy saved tracks retain their playback IDs. Artwork URLs are never
// resolved through a metadata provider for these records.
export async function loadAlbumatyTrack(id, signal, track) {
  if (!track?.title || !track.artist) throw Error('Legacy track metadata is incomplete');
  const data = await searchCatalog(track.artist + ' ' + track.title, signal);
  const match = data.songs.tracks.find(row => searchKey(row.title) === searchKey(track.title)
    && searchKey(row.artist) === searchKey(track.artist));
  if (!match) throw Error('No matching YouTube Music recording');
  return match;
}
export function albumatyArtworkUrl() { return ''; }
export function albumatyCollectionArtworkUrl() { return ''; }
