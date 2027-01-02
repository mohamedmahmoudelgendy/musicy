import { isAlbumatyTrack, loadAlbumatyTrack } from './catalog.js';
import { metadataSources } from './search-metadata.js';
import { appendArtwork, appendSourceBadge, el } from './ui-elements.js';

export function trackArtist(track, catalog) {
  const known = catalog?.artist(track.artistId);
  if (known) return known;
  const albumaty = /^artist:albumaty:(\d{1,10})$/.exec(track.artistId)?.[1];
  const youtube = /^artist:yt:([\w-]+)$/.exec(track.artistId)?.[1];
  if (albumaty) return {id:albumaty,title:track.artist,externalIds:{albumaty},sourceLabel:'Albumaty'};
  if (youtube) return {id:'yt-'+youtube,title:track.artist,externalIds:{youtube},sourceLabel:'YouTube Music'};
}

const albumatyId = /^\d{1,10}$/;

function credit(text, kind, item, openCollection) {
  const label = kind === 'album' ? `Album · ${text}` : text;
  if (!item) return el('span', '', label);
  const button = el('button', 'track-credit-link', label);
  button.type = 'button';
  button.setAttribute('aria-label', `Open ${kind} ${text}`);
  button.addEventListener('click', () => openCollection(kind, item));
  return button;
}

export function createSearchTrackRow({ buildTrackRow, openCollection, getCatalog, onChoose }) {
  const details = new Map();

  function renderCredits(sub, artwork, track, loaded) {
    const artist = trackArtist(track, getCatalog());
    const artistName = track.artist || artist?.title;
    const albumName = track.album?.replace(/^(?:[اأإ]لبوم|Album)\s+/iu, '');
    const album = albumName && (albumatyId.test(track.albumId || '') || /^yt-[\w-]+$/.test(track.albumId || ''))
      ? { id: track.albumId, title: albumName, artworkUrl: track.artworkUrl }
      : undefined;
    sub.replaceChildren();
    if (artistName) {
      const name = credit(artistName, 'artist', artist, openCollection);
      if (sub.classList.contains('queue-sub')) name.classList.add('queue-artist');
      sub.append(name);
    }
    if (albumName) sub.append(credit(albumName, 'album', album, openCollection));
    for (const source of metadataSources(track)) appendSourceBadge(sub, source);
    if (loaded || !isAlbumatyTrack(track) || (artist && (album || track.creditsChecked))) return;

    const load = el('button', 'track-credit-link', 'Track details');
    load.type = 'button';
    load.setAttribute('aria-label', `Track details for ${track.title}`);
    load.addEventListener('click', async () => {
      load.disabled = true;
      load.textContent = 'Loading details…';
      try {
        const info = await loadAlbumatyTrack(track.id, AbortSignal.timeout(8000), track);
        const updated = {
          ...track,
          artist: info.artist || track.artist,
          artistId: info.artistId || track.artistId,
          album: info.album || track.album,
          albumId: info.albumId || track.albumId,
          artworkUrl: info.artworkUrl || track.artworkUrl
        };
        if (details.size >= 128) details.delete(details.keys().next().value);
        details.set(track.id, updated);
        if (!sub.isConnected) return;
        artwork.querySelector('img')?.remove();
        appendArtwork(artwork, updated.artworkUrl);
        renderCredits(sub, artwork, updated, true);
      } catch {
        load.textContent = 'Retry track details';
        load.setAttribute('aria-label', `Retry track details for ${track.title}`);
        load.disabled = false;
      }
    });
    sub.append(load);
  }

  return (track, playFromList) => {
    const known = details.get(track.id);
    const result = known ? { ...track, ...known, metadataSources: metadataSources(track) } : track;
    return buildTrackRow(result, {
      artworkFallback: false,
      playlistOrigin: track.playlistOrigin,
      playFromList: typeof playFromList === 'function' ? playFromList : undefined,
      onChoose,
      renderCredits: (sub, artwork) => renderCredits(sub, artwork, result, Boolean(known))
    });
  };
}
