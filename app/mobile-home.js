import { collectionThumbnail, playlistArtwork } from './collection-artwork.js';
import { el } from './ui-elements.js';
import { icon } from './vendor-ui.js';

function tile(label, artwork, action) {
  const button = el('button', 'mobile-home-tile');
  button.type = 'button';
  const name = el('span', 'mobile-tile-title', label);
  name.dir = 'auto';
  button.append(artwork, name);
  button.addEventListener('click', action);
  return button;
}

export function renderMobileHome(container, playlists, openView) {
  container.replaceChildren(
    tile('Liked Songs', el('span', 'mobile-tile-art mobile-tile-liked', icon('heart', { filled: true })), () => openView('liked')),
    tile('Your Library', el('span', 'mobile-tile-art', icon('library')), () => openView('library')),
    ...playlists.slice(0, 4).map((playlist) => tile(playlist.name,
      collectionThumbnail(playlistArtwork(playlist), 'mobile-tile-art'),
      () => openView('playlist', playlist.id)))
  );
}
