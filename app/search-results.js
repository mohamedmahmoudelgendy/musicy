import { metadataSources } from './search-metadata.js';
import { collectionThumbnail, playlistArtwork } from './collection-artwork.js';
import { searchKey, spellingKey } from './search-keys.js';
import { el, sourceBadge } from './ui-elements.js';
import { translate as t } from './interface-preferences.js';
import { artistArtwork } from './artist-identity.js';

function collectionRow(item, { kind, label }, open) {
  const button = el('button', 'btn btn-secondary search-collection');
  button.type = 'button';
  button.addEventListener('click', open);
  const name = el('span', 'search-collection-name', item.name || item.title);
  name.dir = 'auto';
  const artworkUrl = kind === 'playlist'
    ? playlistArtwork(item, false)
    : kind === 'artist' ? artistArtwork(item).map(candidate => candidate.url) : item.artworkUrl;
  const badge = sourceBadge(t(label));
  badge.setAttribute('aria-hidden', 'true');
  button.setAttribute('aria-label', `${name.textContent} ${t(label)}`);
  if (item.artistId) button.dataset.artistId = item.artistId;
  button.append(
    collectionThumbnail(artworkUrl, kind === 'artist' ? 'artist-thumbnail' : ''),
    name,
    badge,
    ...(kind === 'artist' ? [] : metadataSources(item).map(sourceBadge))
  );
  return button;
}

export function renderResultGroups({ container, category, searchTerm, matches, playlists, openPlaylist, openCollection, buildTrackRow }) {
  const all = category === 'all';
  const artistOptions = { kind: 'artist', label: 'Artist' };
  const albumOptions = { kind: 'album', label: 'Album' };
  const heading = (title) => container.append(el('h2', 'search-result-heading', t(title)));
  const put = (title, items, options, open) => {
    if (!items.length) return;
    if (all) heading(title);
    const pageSize = all ? 3 : 24;
    let count = 0;
    const section = el('div', 'search-collection-page');
    section.style.display = 'contents';
    const more = el('button', 'btn btn-secondary', t('Show more {group}', { group: t(title).toLowerCase() }));
    more.type = 'button';
    function appendPage() {
      for (const item of items.slice(count, count + pageSize)) {
        section.insertBefore(collectionRow(item, options, () => open(item)), more);
      }
      count += pageSize;
      more.hidden = count >= items.length;
    }
    more.onclick = appendPage;
    section.append(more);
    container.append(section);
    appendPage();
  };

  if (all && matches?.bestArtist) {
    heading('Top result');
    const top = collectionRow(matches.bestArtist, artistOptions, () => openCollection('artist', matches.bestArtist));
    top.classList.add('top-artist');
    container.append(top);
    const alternatives = matches.artists.filter((item) => (item.artistId || item.id) !== (matches.bestArtist.artistId || matches.bestArtist.id));
    put('Artists', alternatives, artistOptions, (item) => openCollection('artist', item));
    put('Albums', matches.albums, albumOptions, (item) => openCollection('album', item));
    if (matches.tracks.length) heading(t('Songs by {artist}', { artist: matches.bestArtist.title }));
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
    put('Playlists', saved, { kind: 'playlist', label: 'Saved Playlist' }, openPlaylist);
  }
  if (!matches) return;
  put('Artists', matches.artists, artistOptions, (item) => openCollection('artist', item));
  put('Albums', matches.albums, albumOptions, (item) => openCollection('album', item));
  if (all && matches.tracks.length) heading('Songs');
}

export function resultStatus(matches, pending) {
  const count = matches.savedCount + matches.tracks.length + matches.artists.length + matches.albums.length
    + Number(Boolean(matches.bestTrack));
  const failed = Object.entries(matches.sourceStates || {}).flatMap(([source, state]) => {
    if (state === 'partial') {
      const unavailable = Object.entries(matches.categoryStates?.[source] || {}).filter(([, value]) => value !== 'ready');
      if (unavailable.length) return unavailable.map(([name]) => `${source} ${t(name[0].toUpperCase() + name.slice(1)).toLowerCase()}`);
    }
    return ['partial', 'unavailable', 'limited'].includes(state) ? [source] : [];
  });
  const results = t(count === 1 ? '{count} result' : '{count} results', { count });
  if (!pending && failed.length) return t('{results}. Unavailable from {sources}.', { results, sources: failed.join(', ') });
  if (pending) return count ? t('{results} so far. Searching online…', { results }) : t('Searching online…');
  if (matches.status === 'limited') return t('Online search limit reached. Try again shortly.');
  if (matches.status === 'unavailable') return count
    ? t('{count} local results. Online search is unavailable.', { count }) : t('Online search is temporarily unavailable.');
  if (!navigator.onLine && !count) return t('No matching recordings in the offline catalog.');
  if (matches.submitted && !matches.verified) return t(count ? 'No verified match. Showing local suggestions.' : 'No match found in Musicy.');
  return count ? results : t('Type a song or artist name.');
}
