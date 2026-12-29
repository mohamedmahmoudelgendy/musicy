import test from 'node:test';
import assert from 'node:assert/strict';
import { makeLocalPlaybackQueue, nativePlaybackCheckpoint, prepareLocalPlayback } from '../app/local-playback.js';

const makeTrack = index => ({ id: 'device-' + index, uid: 'q-' + index, title: 'Track ' + index, artist: 'Artist', sourceType: 'device' });
const file = (size = 100) => ({ blob: new Blob([new Uint8Array(size)]), fingerprint: 'a'.repeat(64) });

test('native queue reads a bounded contiguous slice in web queue order and stops at remote items', async () => {
  const remote = { id: 'yt-abcdefghijk', title: 'Remote fixture', sourceType: 'ytmusic' };
  const tracks = [makeTrack(0), makeTrack(1), makeTrack(2), remote, makeTrack(4)];
  const lookedUp = [];
  const queue = await makeLocalPlaybackQueue({ tracks, selected: 1, repeat: 'all', position: 8, volume: 0.5,
    sleep: { option: 'track', uid: 'q-1' } }, id => { lookedUp.push(id); return file(); });
  assert.deepEqual(queue.entries.map(entry => entry.track.id), ['device-0', 'device-1', 'device-2']);
  assert.equal(queue.selected, 1);
  assert.equal(queue.repeat, 'off');
  assert.equal(queue.sleepUid, 'q-1');
  assert.equal(queue.volume, 0.5);
  assert.deepEqual(lookedUp, ['recording:device-1', 'recording:device-2', 'recording:device-0']);
  const allLocal = await makeLocalPlaybackQueue({ tracks: tracks.slice(0, 3), selected: 0, repeat: 'all' }, () => file());
  assert.equal(allLocal.repeat, 'all');
  const long = await makeLocalPlaybackQueue({ tracks: Array.from({ length: 10 }, (_, i) => makeTrack(i)),
    selected: 0, repeat: 'one' }, () => file());
  assert.equal(long.entries.length, 6);
  assert.equal(long.repeat, 'one');
});

test('the bridge receives bounded contiguous chunks and does not play before the user handoff', async () => {
  const events = [];
  const queue = await makeLocalPlaybackQueue({ tracks: [makeTrack(0)], selected: 0,
    repeat: 'one', position: 4.25, sleep: { deadline: 37_000 } }, () => file(200_000));
  const native = {
    clearPending: () => events.push(['clear']),
    begin: size => { events.push(['begin', size]); return 'token'; },
    append: (token, offset, encoded) => { events.push(['append', token, offset, atob(encoded).length]); return true; },
    stage: (...args) => { events.push(['stage', ...args]); return true; },
    play: (...args) => { events.push(['play', ...args]); return true; }
  };
  const prepared = await prepareLocalPlayback(queue, native);
  assert.deepEqual(events, [
    ['clear'], ['begin', 200_000], ['append', 'token', 0, 196608],
    ['append', 'token', 196608, 3392], ['stage', 'token', 'a'.repeat(64), 'Track 0', 'Artist', 'device-0', 'q-0']
  ]);
  prepared.start();
  prepared.cancel();
  assert.deepEqual(events.at(-1).slice(0, 6), ['play', 0, 'one', 4250, 37_000, '']);
});

test('failed delivery discards the staged files and a checkpoint must match the same queue occurrence', async () => {
  let clears = 0;
  const queue = await makeLocalPlaybackQueue({ tracks: [makeTrack(0)], selected: 0 }, () => file());
  await assert.rejects(prepareLocalPlayback(queue, {
    clearPending: () => clears++, begin: () => 'token', append: () => false
  }), /Could not prepare/);
  assert.equal(clears, 2);

  const saved = makeTrack(1);
  const tracks = [makeTrack(0), { ...saved, uid: 'new occurrence' }, saved];
  const native = { takeCheckpoint: () => JSON.stringify({ uid: saved.uid, id: saved.id, position: 2750 }) };
  assert.deepEqual(nativePlaybackCheckpoint(native, tracks), { index: 2, position: 2.75 });
  assert.equal(nativePlaybackCheckpoint(native, tracks.slice(0, 2)), null);
});

test('web waits for the matching native release and times out when it cannot safely play', async () => {
  const { releaseNativePlayback } = await import('../app/local-playback.js');
  const transport = new EventTarget();
  let nonce;
  transport.MusicyLocalPlayback = { stopForWeb(request) { nonce = request; return 2; } };
  let resolved = false;
  const waiting = releaseNativePlayback(transport).then(() => { resolved = true; });
  transport.dispatchEvent(new CustomEvent('musicy-local-playback-yielded', { detail: nonce + 1 }));
  await Promise.resolve();
  assert.equal(resolved, false);
  transport.dispatchEvent(new CustomEvent('musicy-local-playback-yielded', { detail: nonce }));
  await waiting;
  assert.equal(resolved, true);
  await assert.rejects(releaseNativePlayback(transport, 10), /Could not return/);
  transport.MusicyLocalPlayback.stopForWeb = () => 1;
  await releaseNativePlayback(transport, 10);
});
