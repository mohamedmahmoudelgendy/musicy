export const apiOrigin = ['http://127.0.0.1:41731', 'http://localhost:41731'].includes(location.origin)
  ? location.origin.replace(/:41731$/, ':8787')
  : '';

const ALBUMATY_TRACK_ID = /^albumaty-(\d{1,10})$/;

export function isAlbumatyTrack(track) {
  return track?.sourceType === 'albumaty' && ALBUMATY_TRACK_ID.test(track.id);
}

export function isCatalogTrack(track) {
  return (track?.sourceType === 'device' && /^device-[\w-]+$/.test(track.id)) || (track?.sourceType === "ytmusic" && /^yt-[A-Za-z0-9_-]{11}$/.test(track.id)) || isAlbumatyTrack(track) || (track?.sourceType === 'official' &&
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

export async function searchCatalog(query, signal) {
  const globalSearch = async () => {
    const response = await fetch('/api/global/search?' + new URLSearchParams({q:query}), {signal});
    if (!response.ok) throw new Error('Global catalog unavailable');
    return response.json();
  };
  if (!/\p{Script=Arabic}/u.test(query)) return globalSearch();
  const params = new URLSearchParams({ q: query, include: 'collections' });
  const { tracks, total = tracks.length, collections } = await requestAlbumaty(`search?${params}`, signal).catch(() => ({tracks:[],collections:{}}));
  if (!tracks.length && !collections?.artists?.length && !collections?.albums?.length) return globalSearch();
  return { artists: [], albums: [], ...collections, songs: { tracks: tracks.map(albumatyTrack), total } };
}

export async function loadAlbumatyCollection(kind, item, signal) {
  if (String(item.id).startsWith('yt-')) {
    const r = await fetch('/api/global/'+kind+'/'+encodeURIComponent(item.id.slice(3)),{signal});
    if (!r.ok) throw new Error('Collection unavailable');
    return r.json();
  }
  const { tracks, albums = [], artworkUrl } = await requestAlbumaty(
    `collections/${kind}/${encodeURIComponent(item.id)}`, signal
  );
  return {
    tracks: tracks.map((track) => albumatyTrack({
      ...track,
      artist: track.artist || (kind === 'artist' ? item.title : ''),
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

