import { collectionThumbnail, playlistArtwork } from './collection-artwork.js';
import { searchKey, spellingKey } from './search-keys.js';
import { el, sourceBadge } from './ui-elements.js';

function collectionRow(item, { kind, label }, open) {
  const button = el('button', 'btn btn-secondary search-collection');
  button.type = 'button';
  button.addEventListener('click', open);
  const name = el('span', 'search-collection-name', item.name || item.title);
  name.dir = 'auto';
  const artworkUrl = kind === 'playlist'
    ? playlistArtwork(item, false)
    : item.artworkUrl;
  const badge = sourceBadge(label);
  badge.setAttribute('aria-hidden', 'true');
  button.setAttribute('aria-label', `${name.textContent} ${label}`);
  if (item.artistId) button.dataset.artistId = item.artistId;
  button.append(
    collectionThumbnail(artworkUrl, kind === 'artist' ? 'artist-thumbnail' : ''),
    name,
    badge,
    ...[item.sourceLabel || (item.externalIds?.youtube ? "YouTube Music" : item.externalIds?.albumaty ? "Albumaty" : "")].filter(Boolean).map(sourceBadge)
  );
  return button;
}

export function renderResultGroups({ container, category, searchTerm, matches, playlists, openPlaylist, openCollection, buildTrackRow }) {
  const all = category === 'all';
  const artistOptions = { kind: 'artist', label: 'Artist' };
  const albumOptions = { kind: 'album', label: 'Album' };
  const heading = (title) => container.append(el('h2', 'search-result-heading', title));
  const put = (title, items, options, open) => {
    if (!items.length) return;
    if (all) heading(title);
    for (const item of (all ? items.slice(0, 3) : items)) {
      container.append(collectionRow(item, options, () => open(item)));
    }
  };

  if (all && matches?.bestArtist) {
    heading('Top result');
    const top = collectionRow(matches.bestArtist, artistOptions, () => openCollection('artist', matches.bestArtist));
    top.classList.add('top-artist');
    container.append(top);
    const alternatives = matches.artists.filter((item) => item.artistId !== matches.bestArtist.artistId);
    put('Artists', alternatives, artistOptions, (item) => openCollection('artist', item));
    if (matches.tracks.length) heading(`Songs by ${matches.bestArtist.title}`);
    return;
  }
  if (all && matches?.bestTrack) {
    heading('Top result');
    container.append(buildTrackRow(matches.bestTrack));
  }
  const query = searchKey(searchTerm);
  if (query && (all || category === 'playlist')) {
    const spelling = spellingKey(searchTerm);
    const saved = playlists.filter((item) => searchKey(item.name).includes(query))
      .sort((left, right) => Number(spellingKey(right.name).includes(spelling)) - Number(spellingKey(left.name).includes(spelling)));
    put('Playlists', saved, { kind: 'playlist', label: 'Saved Playlist' }, (item) => openPlaylist(item.id));
  }
  if (!matches) return;
  put('Artists', matches.artists, artistOptions, (item) => openCollection('artist', item));
  put('Albums', matches.albums, albumOptions, (item) => openCollection('album', item));
  if (all && matches.tracks.length) heading('Songs');
}

export function resultStatus(matches, pending) {
  const count = matches.savedCount + matches.tracks.length + matches.artists.length + matches.albums.length
    + Number(Boolean(matches.bestTrack));
  if (pending) return count ? `${count} local results. Searching online…` : 'Searching online…';
  if (matches.status === 'limited') return 'Online search limit reached. Try again shortly.';
  if (matches.status === 'unavailable') return count ? `${count} local results. Online search is unavailable.` : 'Online search is temporarily unavailable.';
  if (!navigator.onLine && !count) return 'No matching recordings in the offline catalog.';
  if (matches.submitted && !matches.verified) return count ? 'No verified match. Showing local suggestions.' : 'No match found in Alpha Music.';
  return count ? `${count} ${count === 1 ? 'result' : 'results'}` : 'Type a song or artist name.';
}
