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
  togglePlayPause: () => calls.push('play'),
  pausePlayback: () => calls.push('pause'),
  playPrev: () => calls.push('previous'),
  playNext: () => calls.push('next'),
  nextTrackIndex: () => -1
};
const audio = Object.assign(new EventTarget(), { paused: true, ended: false, currentTime: 0, readyState: 0, duration: NaN });
let track = { title: 'Fixture recording', artist: 'Fixture artist', id: 'device-fixture', duration: 10 };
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
audio.dispatchEvent(new Event('waiting'));
assert.equal(payloads.at(-1).buffering, true);
audio.readyState = 3;
audio.dispatchEvent(new Event('canplay'));
assert.equal(payloads.at(-1).buffering, false);
assert.equal(payloads.at(-1).playing, true);
assert.equal(payloads.at(-1).seekable, true);
window.musicyMediaCommand('seek', 11000);
assert.equal(audio.currentTime, 10);
audio.error = {};
audio.dispatchEvent(new Event('error'));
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
