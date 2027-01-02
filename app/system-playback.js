import { albumatyArtworkUrl } from './catalog.js';
import { allowArtwork } from './network-policy.js';

export function bindSystemPlayback({ audio, player, getTrack }) {
  const commands = {
    play: () => { if (audio.paused) player.togglePlayPause(); },
    pause: () => player.pausePlayback(),
    previous: () => player.playPrev(),
    next: () => player.playNext(false),
    seek: position => {
      const { duration, seekable } = player.snapshot;
      if (seekable && Number.isFinite(position)) {
        player.cancelTransition?.();
        audio.currentTime = Math.min(duration, Math.max(0, position / 1000));
      }
    }
  };
  const native = window.MusicyPlayback;
  if (!native) {
    if ('mediaSession' in navigator) {
      for (const [action, callback] of Object.entries({
        play: commands.play, pause: commands.pause, previoustrack: commands.previous,
        nexttrack: commands.next, seekto: event => commands.seek(event.seekTime * 1000)
      })) {
        try { navigator.mediaSession.setActionHandler(action, callback); } catch {}
      }
    }
    return;
  }

  window.musicyMediaCommand = (action, position) => {
    if (Object.hasOwn(commands, action)) commands[action](position);
  };
  let lastUpdate = -Infinity;
  let sentArtwork = '';
  function shareDisplayedArtwork() {
    const track = getTrack();
    const source = track?.artworkUrl;
    if (!source || !allowArtwork(source, undefined, { visible: true })) return;
    const key = new URL(source, location.href).href;
    if (sentArtwork === key) return;
    const image = [...document.images].find(img => img.complete && img.naturalWidth > 0 && img.currentSrc === key);
    if (!image) return;
    try {
      const canvas = document.createElement('canvas');
      const ratio = Math.min(1, 256 / Math.max(image.naturalWidth, image.naturalHeight));
      canvas.width = Math.max(1, Math.round(image.naturalWidth * ratio));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * ratio));
      canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
      const encoded = canvas.toDataURL('image/jpeg', 0.8).split(',')[1];
      if (encoded && encoded.length <= 160000) {
        native.cacheArtwork(key, encoded);
        sentArtwork = key;
      }
    } catch {} // An opaque image remains a normal UI image; use the system fallback.
  }
  document.addEventListener('load', shareDisplayedArtwork, true);
  function update(event) {
    const snapshot = event?.type === 'musicy-playback-state' ? event.detail : player.snapshot;
    const now = performance.now();
    if (snapshot.reason === 'timeupdate' && now - lastUpdate < 1500) return;
    lastUpdate = now;
    const track = getTrack();
    const image = track?.artworkUrl || (track && albumatyArtworkUrl(track.id));
    native.update(JSON.stringify(track ? {
      title: track.title, artist: track.artist,
      artwork: allowArtwork(image) ? new URL(image, location.href).href : '',
      playing: snapshot.playing, buffering: snapshot.buffering, seekable: snapshot.seekable,
      position: Math.round(snapshot.position * 1000),
      duration: Math.round(snapshot.duration * 1000),
      next: player.nextTrackIndex() !== -1
    } : {}));
    shareDisplayedArtwork();
  }
  document.addEventListener('musicy-playback-state', update);
  document.addEventListener('musicy-transport', update);
  document.addEventListener('musicy-network-policy', update);
  document.addEventListener('musicy-artwork-policy', update);
}
