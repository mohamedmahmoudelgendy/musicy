import { metadataSources } from './search-metadata.js';
import { translate as t } from './interface-preferences.js';
import { appendArtwork, el, sourceBadge } from './ui-elements.js';

function playlistCard(item, subtitle, open) {
  const { title, artworkUrl } = item;
  const button = el('button', 'media-card artist-playlist');
  button.type = 'button';
  const art = el('span', 'card-art artist-playlist-art');
  appendArtwork(art, artworkUrl);
  const name = el('span', 'card-title', title);
  name.dir = 'auto';
  button.append(art, name, el('span', 'card-sub', subtitle), ...metadataSources(item).map(sourceBadge));
  button.addEventListener('click', open);
  return button;
}

export function renderArtistPlaylists(directory, { openAlbum, openSongs, nextPage, visible = 24, onVisible }) {
  const section = el('section', 'artist-playlists');
  const title = el('h3', '', t('Playlists'));
  title.id = 'artist-playlists-title';
  section.setAttribute('aria-labelledby', title.id);
  const grid = el('div', 'card-grid artist-playlist-grid');
  if (directory.tracks.length) {
    const collection = { title: t('All songs'), artworkUrl: directory.art?.map(candidate => candidate.url) || directory.artworkUrl };
    grid.append(playlistCard(collection, directory.item?.externalIds?.youtube ? t('Browse recordings') : t('{count} tracks', { count: directory.tracks.length }), openSongs));
  }
  const more = el('button', 'btn btn-secondary', t('Show more {group}', { group: t('Albums').toLowerCase() }));
  more.type = 'button';
  let shown = 0;
  function renderPage(count) {
    for (const album of directory.albums.slice(shown, count)) {
      const label = [t('Album'), album.year, album.edition].filter(Boolean).join(' · ');
      grid.append(playlistCard(album, label, () => openAlbum(album)));
    }
    shown = Math.min(count, directory.albums.length);
    more.hidden = shown >= directory.albums.length && !nextPage;
  }
  more.onclick = () => {
    onVisible?.(shown + 24);
    if (shown < directory.albums.length) renderPage(shown + 24);
    else nextPage?.(more);
  };
  renderPage(visible);
  section.append(title, grid, more);
  return section;
}
