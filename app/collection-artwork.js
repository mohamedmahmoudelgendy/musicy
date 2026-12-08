import { albumatyArtworkUrl } from './catalog.js';
import { appendArtwork, el } from './ui-elements.js';
import { icon } from './vendor-ui.js';

export function playlistArtwork(playlist, fallback = true) {
  if (playlist.coverUrl) return playlist.coverUrl;
  for (const track of playlist.tracks) {
    const artworkUrl = track.artworkUrl || (fallback ? albumatyArtworkUrl(track.id) : '');
    if (artworkUrl) return artworkUrl;
  }
  return '';
}

export function collectionThumbnail(src, shape = '') {
  const thumb = el('span', `collection-thumbnail ${shape}`, icon('music'));
  thumb.setAttribute('aria-hidden', 'true');
  appendArtwork(thumb, src);
  return thumb;
}
