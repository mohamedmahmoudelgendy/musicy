import { collectionThumbnail, playlistArtwork } from './collection-artwork.js';
import { translate as t } from './interface-preferences.js';
import { el } from './ui-elements.js';
import { icon } from './vendor-ui.js';

function tile(label, subtitle, artwork, action) {
  const button = el('button', 'mobile-home-tile');
  button.type = 'button';
  const info = el('span', 'mobile-row-info');
  const name = el('span', 'mobile-tile-title', label);
  name.dir = 'auto';
  const detail = el('small', '', subtitle);
  detail.dir = 'auto';
  info.append(name, detail);
  button.append(artwork, info);
  button.addEventListener('click', action);
  return button;
}

export function renderMobileHome(container, state, openView, play, trackContextMenu) {
  const { playlists, recentTracks, likedTracks } = state;
  const shortcuts = [
    ...playlists.slice(0, 4).map(playlist => tile(playlist.name, t('Playlist · {count} songs', { count: playlist.tracks.length }),
      collectionThumbnail(playlistArtwork(playlist), 'mobile-tile-art'), () => openView('playlist', playlist.id))),
    ...recentTracks.slice(0, 4).map(track => {
      const button = tile(track.title, track.artist, collectionThumbnail(track.artworkUrl, 'mobile-tile-art'), () => play(track));
      if (!trackContextMenu) return button;
      const wrapper = el('div', 'mobile-home-track-tile');
      const menuOptions = { play: item => play(item) };
      trackContextMenu.attach(wrapper, () => track, menuOptions);
      wrapper.append(button, trackContextMenu.moreButton(track, menuOptions));
      return wrapper;
    }),
    tile(t('Favorites'), t('{count} songs', { count: likedTracks.length }),
      el('span', 'mobile-tile-art mobile-tile-liked', icon('heart', { filled: true })), () => openView('liked')),
    tile(t('Library'), t('Your collection'), el('span', 'mobile-tile-art', icon('library')), () => openView('library'))
  ];
  container.replaceChildren(...shortcuts.slice(0, 8));
}
