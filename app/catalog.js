import { phoneticKey, searchKey } from './search-keys.js';
export const apiOrigin = ['http://127.0.0.1:41731', 'http://localhost:41731'].includes(location.origin)
  ? location.origin.replace(/:41731$/, ':8787')
  : '';

const ALBUMATY_TRACK_ID = /^albumaty-(\d{1,10})$/;

export function isAlbumatyTrack(track) {
  return track?.sourceType === 'albumaty' && ALBUMATY_TRACK_ID.test(track.id);
}

export function isCatalogTrack(track) {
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

export async function searchCatalog(query, signal, intent) {
  const term = intent ? [intent.title,intent.artist.title].filter(Boolean).join(' ') : query;
  const globalSearch = async () => {
    const response = await fetch('/api/global/search?' + new URLSearchParams({q:term}), {signal});
    if (!response.ok) throw new Error('Global catalog unavailable');
    return response.json();
  };
  if (!/\p{Script=Arabic}/u.test(term)) return globalSearch();
  const params = new URLSearchParams({q:intent?.title || term,include:'collections'});
  const [local,global] = await Promise.allSettled([requestAlbumaty('search?'+params,signal),globalSearch()]);
  if (local.status==='rejected' && global.status==='rejected') throw global.reason;
  const a = local.value || {};
  const g = global.value || {};
  return {artists:[...(a.collections?.artists || []),...(g.artists || [])],
    albums:[...(a.collections?.albums || []),...(g.albums || [])],
    songs:{tracks:[...(a.tracks || []).map(albumatyTrack),...(g.songs?.tracks || [])]}};
}

export async function loadAlbumatyCollection(kind,item,signal) {
  if (kind !== 'artist') {
    let lastError;
    for (const id of new Set([item.id,...(item.sourceIds || [])])) {
      signal.throwIfAborted();
      try {
        const page=await single(kind,{...item,id},signal);
        if (page.tracks.length) return page;
      } catch (error) {lastError=error;}
    }
    if (lastError) throw lastError;
    return {albums:[],tracks:[]};
  }
  const ids = item.externalIds ||= {};
  const resource = ids.spotify ? 'https://open.spotify.com/artist/'+ids.spotify :
    ids.youtube ? 'https://www.youtube.com/channel/'+ids.youtube : '';
  const identity = resource ? fetch('/api/identity?'+new URLSearchParams({resource}),{signal})
    .then(r=>r.ok?r.json():{}).catch(()=>({})) : Promise.resolve({});
  if (!ids.youtube && (ids.albumaty || ids.musicbrainz)) {
    const names = [item.title,...(item.aliases || [])].map(searchKey);
    const query = item.aliases?.[0] || item.title;
    const data = await fetch('/api/global/search?'+new URLSearchParams({q:query}),{signal})
      .then(r=>r.json()).catch(()=>({}));
    const hits = (data.artists || []).filter(a=>names.includes(searchKey(a.title)));
    if (hits.length===1) ids.youtube=hits[0].externalIds.youtube;
  }
  const mb = await identity;
  signal.throwIfAborted();
  if (mb.mbid) {
    ids.musicbrainz=mb.mbid;
    item.aliases=[...new Set([...(item.aliases || []),...mb.aliases])];
    if (mb.youtube) ids.youtube=mb.youtube;
  }
  const keys=[...new Set([item.id,ids.albumaty,ids.youtube && 'yt-'+ids.youtube,ids.musicbrainz && 'mb-'+ids.musicbrainz].filter(Boolean))];
  const responses=await Promise.allSettled([...keys.map(id=>single(kind,{...item,id},signal)),single('artist',{id:'au-'+(item.aliases?.find(n=>/^[a-z]/i.test(n)) || item.title)},signal)]);
  const dirs=responses.filter(r=>r.status==='fulfilled').map(r=>r.value).filter(d=>d.albums?.length || d.tracks?.length);
  if (!dirs.length) throw Error('Artist unavailable');
  const releases=new Map();
  const signature = title => phoneticKey(searchKey(title).replace(/غ/g,'gh')).replace(/ /g,'');
  const isArabic = title => /\p{Script=Arabic}/u.test(title);
  const signatures=new Map();
  for (const dir of dirs) for (const album of dir.albums) {
    const signatureKey=signature(album.title)+'|'+album.year;
    const group=signatures.get(signatureKey) || new Set();
    group.add(searchKey(album.title));
    signatures.set(signatureKey,group);
  }
  for (const dir of dirs) for (const album of dir.albums) {
    const signatureKey=signature(album.title)+'|'+album.year;
    const names=signatures.get(signatureKey);
    const translated=album.year && names?.size===2 && new Set([...names].map(isArabic)).size===2;
    const key=(translated ? signatureKey : searchKey(album.title)+'|'+(album.year || ''))+'|'+(album.edition || '');
    const prior=releases.get(key);
    if (prior) prior.sourceIds.push(album.id);
    else releases.set(key,{...album,sourceIds:[album.id],artist:item.title,artistId:item.artistId});
  }
  return {tracks:[...new Map(dirs.flatMap(d=>d.tracks).map(t=>[t.id,t])).values()],
    albums:[...releases.values()],artworkUrl:dirs.find(d=>d.artworkUrl)?.artworkUrl};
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
    if (!r.ok) throw new Error('Collection unavailable');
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

