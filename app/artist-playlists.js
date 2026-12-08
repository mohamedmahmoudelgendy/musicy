import { appendArtwork, el } from './ui-elements.js';

function playlistCard({ title, artworkUrl }, subtitle, open) {
  const button = el('button', 'media-card artist-playlist');
  button.type = 'button';
  const art = el('span', 'card-art artist-playlist-art');
  appendArtwork(art, artworkUrl);
  const name = el('span', 'card-title', title);
  name.dir = 'auto';
  button.append(art, name, el('span', 'card-sub', subtitle));
  button.addEventListener('click', open);
  return button;
}

export function renderArtistPlaylists(directory, { openAlbum, openSongs }) {
  const section = el('section', 'artist-playlists');
  const title = el('h3', '', 'Playlists');
  title.id = 'artist-playlists-title';
  section.setAttribute('aria-labelledby', title.id);
  const grid = el('div', 'card-grid artist-playlist-grid');
  if (directory.tracks.length) {
    const collection = { title: 'All songs', artworkUrl: directory.artworkUrl };
    grid.append(playlistCard(collection, directory.item?.externalIds?.youtube ? "Browse recordings" : `${directory.tracks.length} tracks`, openSongs));
  }
  for (const album of directory.albums) {
    const label = album.year ? `Album Â· ${album.year}` : 'Album';
    grid.append(playlistCard(album, label, () => openAlbum(album)));
  }
  section.append(title, grid);
  return section;
}
