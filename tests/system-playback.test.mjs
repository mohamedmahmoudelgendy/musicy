import assert from 'node:assert/strict';
import { bindSystemPlayback } from '../app/system-playback.js';

const registered = new Map();
Object.defineProperty(navigator, 'mediaSession', {
  value: { setActionHandler: (command, handler) => registered.set(command, handler) }
});
globalThis.HTMLMediaElement = { HAVE_FUTURE_DATA: 3 };
globalThis.document = new EventTarget();
const payloads = [];
globalThis.window = { MusicyPlayback: { update: json => payloads.push(JSON.parse(json)) } };

const calls = [];
const player = {
  isLoading: false,
  get snapshot() {
    const playing = !audio.paused && !audio.ended && !audio.error;
    const seekable = !this.isLoading && Number.isFinite(audio.duration) && audio.duration > 0;
    return { playing, seekable, buffering: this.isLoading || playing && audio.readyState < 3,
      duration: this.isLoading ? 0 : seekable ? audio.duration : track?.duration || 0,
      position: this.isLoading ? 0 : audio.currentTime };
  },
  togglePlayPause: () => calls.push('play'),
  pausePlayback: () => calls.push('pause'),
  playPrev: () => calls.push('previous'),
  playNext: () => calls.push('next'),
  nextTrackIndex: () => -1
};
const audio = Object.assign(new EventTarget(), { paused: true, ended: false, currentTime: 0, readyState: 0, duration: NaN });
let track = { title: 'Fixture recording', artist: 'Fixture artist', id: 'device-fixture', duration: 10 };
const publish = reason => document.dispatchEvent(new CustomEvent('musicy-playback-state', {
  detail: { ...player.snapshot, reason }
}));
bindSystemPlayback({ audio, player, getTrack: () => track });
assert.equal(registered.size, 0);
document.dispatchEvent(new Event('musicy-transport'));
assert.equal(payloads.at(-1).playing, false);
assert.equal(payloads.at(-1).seekable, false);
assert.equal(payloads.at(-1).duration, 10000);

player.isLoading = true;
document.dispatchEvent(new Event('musicy-transport'));
assert.equal(payloads.at(-1).buffering, true);
window.musicyMediaCommand('pause');
assert.deepEqual(calls, ['pause']);
player.isLoading = false;

Object.assign(audio, { paused: false, readyState: 2, duration: 10 });
publish('waiting');
assert.equal(payloads.at(-1).buffering, true);
audio.readyState = 3;
publish('canplay');
assert.equal(payloads.at(-1).buffering, false);
assert.equal(payloads.at(-1).playing, true);
assert.equal(payloads.at(-1).seekable, true);
window.musicyMediaCommand('seek', 11000);
assert.equal(audio.currentTime, 10);
audio.error = {};
publish('error');
assert.equal(payloads.at(-1).playing, false);
track = undefined;
document.dispatchEvent(new Event('musicy-transport'));
assert.deepEqual(payloads.at(-1), {});

delete window.MusicyPlayback;
audio.paused = true;
bindSystemPlayback({ audio, player, getTrack: () => track });
registered.get('play')();
registered.get('pause')();
registered.get('seekto')({ seekTime: 4 });
assert.deepEqual(calls, ['pause', 'play', 'pause']);
assert.equal(audio.currentTime, 4);
