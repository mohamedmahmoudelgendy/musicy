import { albumatyArtworkUrl } from './catalog.js';
import { allowArtwork } from './network-policy.js';

export function bindSystemPlayback({ audio, player, getTrack }) {
  const commands = {
    play: () => { if (audio.paused) player.togglePlayPause(); },
    pause: () => player.pausePlayback(),
    previous: () => player.playPrev(),
    next: () => player.playNext(false),
    seek: position => {
      if (Number.isFinite(audio.duration) && Number.isFinite(position)) {
        audio.currentTime = Math.min(audio.duration, Math.max(0, position / 1000));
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
  function update(event) {
    const now = performance.now();
    if (event?.type === 'timeupdate' && now - lastUpdate < 1500) return;
    lastUpdate = now;
    const track = getTrack();
    const image = track?.artworkUrl || (track && albumatyArtworkUrl(track.id));
    const playing = !audio.paused && !audio.ended && !audio.error;
    const buffering = player.isLoading || (playing && audio.readyState < HTMLMediaElement.HAVE_FUTURE_DATA);
    const seekable = Number.isFinite(audio.duration) && audio.duration > 0;
    native.update(JSON.stringify(track ? {
      title: track.title, artist: track.artist,
      artwork: allowArtwork(image) ? new URL(image, location.href).href : '',
      playing, buffering, seekable,
      position: Math.round((audio.currentTime || 0) * 1000),
      duration: Math.round((seekable ? audio.duration : track.duration || 0) * 1000),
      next: player.nextTrackIndex() !== -1
    } : {}));
  }
  for (const event of ['play', 'playing', 'pause', 'ended', 'seeking', 'seeked', 'loadedmetadata',
    'timeupdate', 'emptied', 'waiting', 'stalled', 'canplay', 'error']) {
    audio.addEventListener(event, update);
  }
  document.addEventListener('musicy-transport', update);
  document.addEventListener('musicy-network-policy', update);
  document.addEventListener('musicy-artwork-policy', update);
}
