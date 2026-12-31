import assert from 'node:assert/strict';
import { test } from 'node:test';
import { catalogStore, smartCachePlan } from '../app/catalog-store.js';
import { decideRequest, installNetworkPolicy, setNetworkMode, smartDownloadAllowed } from '../app/network-policy.js';
import { prepareRecordingCandidate, resolveTransitionStream } from '../app/offline-audio.js';
import { isPlaybackRoute } from '../app/recording-audio.js';
import { Playback } from '../app/playback.js';
import { fadeSeconds, overlapSeconds, playbackPreference, setFadeSeconds, setOverlapSeconds, setPlaybackPreference } from '../app/playback-preferences.js';
import { selectPlaybackSource } from '../app/playback-source.js';
import { SMART_AGE, SMART_PERMISSION } from '../app/smart-cache.js';
import { advanceListening, bindSmartOffline, recordQualifiedListen } from '../app/smart-offline.js';
import { adaptiveOverlap, androidAdaptivePlayback, createPlaybackOutput, createSmoothPlayback, outroRepetition,
  hasFadedOutro, pcmSilenceEdges, rmsWindows } from '../app/smooth-playback.js';

const track = { id: 'fixture', title: 'Fixture', artist: 'Synthetic', duration: 100 };
const sample = new Blob([new Uint8Array(50)], { type: 'audio/wav' });
const ready = () => new Promise(resolve => setImmediate(resolve));

function storage() {
  const entries = new Map();
  return { getItem: key => entries.get(key) ?? null, setItem: (key, value) => entries.set(key, value) };
}

function smartRow(id = 'recording:fixture', cachedAt = Date.now() - 100, blob = sample) {
  return { ...track, id, cachedAt, blob, expiresAt: cachedAt + SMART_AGE, temporary: true, size: blob.size,
    variant: '', matchKey: JSON.stringify(['fixture', 'synthetic', '']), sourceLabel: 'Jamendo',
    provenance: 'smart-provider-download', providerId: '100', permission: SMART_PERMISSION };
}

test('playback switches persist independently and default to off', () => {
  const disk = storage();
  for (const smart of [false, true]) {
    for (const transition of [false, true]) {
      setPlaybackPreference('smartOffline', smart, disk);
      setPlaybackPreference('smoothTransitions', transition, disk);
      assert.equal(playbackPreference('smartOffline', disk), smart);
      assert.equal(playbackPreference('smoothTransitions', disk), transition);
    }
  }
  assert.equal(playbackPreference('smartOffline', storage()), false);
  assert.equal(playbackPreference('smoothTransitions', storage()), false);
});

test('overlap duration persists independently, with a bounded default for missing or invalid data', () => {
  const disk = storage();
  assert.equal(overlapSeconds(disk), 10);
  for (const value of [1, 3, 7, 10, 15, 30]) {
    assert.equal(setOverlapSeconds(value, disk), true);
    assert.equal(overlapSeconds(disk), value);
    assert.equal(playbackPreference('smoothTransitions', disk), false);
  }
  for (const value of [0, 31, 7.5, NaN, '15']) assert.equal(setOverlapSeconds(value, disk), false);
  assert.equal(overlapSeconds(disk), 30);
  disk.setItem('musicy-smooth-seconds', 'invalid');
  assert.equal(overlapSeconds(disk), 10);
});

test('fade duration persists separately and is limited by the current window', () => {
  const disk = storage();
  assert.equal(fadeSeconds(disk), 2);
  assert.ok(setOverlapSeconds(15, disk));
  assert.ok(setFadeSeconds(3, disk));
  assert.equal(overlapSeconds(disk), 15);
  assert.equal(fadeSeconds(disk), 3);
  for (const value of [0, 16, 7.5, NaN, '3']) assert.equal(setFadeSeconds(value, disk), false);
  assert.ok(setOverlapSeconds(1, disk));
  assert.equal(fadeSeconds(disk), 1);
  assert.ok(setOverlapSeconds(10, disk));
  assert.equal(fadeSeconds(disk), 3);
  disk.setItem('musicy-fade-seconds', 'invalid');
  assert.equal(fadeSeconds(disk), 2);
});

test('idle work is deferred and smart saving requires confirmed visible unmetered Wi-Fi playback', () => {
  assert.equal(decideRequest({ kind: 'metadata', trigger: 'background', mode: 'normal' }).reason, 'idle');
  assert.equal(decideRequest({ kind: 'metadata', trigger: 'startup', mode: 'normal' }).decision, 'allow');
  assert.equal(decideRequest({ kind: 'metadata', mode: 'normal' }).decision, 'allow');
  const approved = { requestMode: 'normal', transport: 'wifi', metered: false, visible: true, playing: true, saveData: false };
  assert.equal(smartDownloadAllowed(approved), true);
  for (const options of [
    { metered: true }, { metered: null }, { transport: 'unknown' }, { transport: 'mobile' },
    { requestMode: 'saver' }, { requestMode: 'offline' }, { saveData: true }, { saveData: null }, { visible: false }, { playing: false }
  ]) assert.equal(smartDownloadAllowed({ ...approved, ...options }), false);
});

test('listens need twice within the rolling window and private mode leaves history untouched', () => {
  const disk = storage();
  const now = SMART_AGE * 3;
  assert.equal(recordQualifiedListen('fixture', { now, storage: disk }), false);
  disk.setItem('musicy-private-history', '1');
  assert.equal(recordQualifiedListen('fixture', { now: now + 100, storage: disk }), false);
  disk.setItem('musicy-private-history', '0');
  assert.equal(recordQualifiedListen('fixture', { now: now + SMART_AGE + 100, storage: disk }), false);
  assert.equal(recordQualifiedListen('fixture', { now: now + SMART_AGE + 200, storage: disk }), true);
  assert.equal(advanceListening({ playing: true, position: 1 }, { playing: true, position: 1.25 }, .25), .25);
  assert.equal(advanceListening({ playing: true, position: 1 }, { playing: true, position: 51 }, .25), 0);
  assert.equal(advanceListening({ playing: true, position: 1 }, { playing: true, position: 1.25, seeking: true }, .25), 0);
});

test('a change to metered Wi-Fi cancels a smart body after headers', async t => {
  const appWindow = new EventTarget();
  const appDocument = new EventTarget();
  const originalFetch = globalThis.fetch;
  globalThis.window = appWindow;
  globalThis.document = appDocument;
  globalThis.localStorage = storage();
  globalThis.location = new URL('http://127.0.0.1:41735/');
  Object.defineProperty(navigator, 'storage', { configurable: true,
    value: { estimate: async () => ({ quota: 200 * 1024 ** 2, usage: 0 }) } });
  t.after(() => {
    setNetworkMode('normal');
    delete globalThis.window;
    delete globalThis.document;
    delete globalThis.localStorage;
    delete globalThis.location;
    delete navigator.storage;
    globalThis.fetch = originalFetch;
  });
  t.mock.method(catalogStore, 'savedFile', async () => null);
  t.mock.method(catalogStore, 'temporaryFile', async () => null);
  const cached = t.mock.method(catalogStore, 'cacheFile', async () => true);
  let pulled;
  const transfer = new Promise(resolve => { pulled = resolve; });
  let cancelled;
  const cancelledBody = new Promise(resolve => { cancelled = resolve; });
  const requests = [];
  globalThis.fetch = async path => {
    requests.push(path);
    if (path.startsWith('/api/candidates?')) return Response.json([
      { ...track, label: 'Jamendo', downloadable: true, downloadUrl: 'https://fixture.jamendo.com/audio',
        permission: SMART_PERMISSION, providerId: '100' }
    ]);
    return new Response(new ReadableStream({ pull: pulled, cancel: cancelled }, { highWaterMark: 0 }),
      { headers: { 'Content-Type': 'audio/wav', 'Content-Length': '100' } });
  };
  setNetworkMode('normal');
  installNetworkPolicy();
  const transport = metered => appWindow.dispatchEvent(new CustomEvent('musicy-native-network',
    { detail: { transport: 'wifi', metered, saveData: false } }));
  transport(false);
  setPlaybackPreference('smartOffline', true);
  recordQualifiedListen('recording:fixture');
  bindSmartOffline(() => track);
  const listenId = Symbol();
  const emit = position => appDocument.dispatchEvent(new CustomEvent('musicy-playback-state', {
    detail: { id: 'fixture', listenId, playing: true, reason: 'timeupdate', duration: 0.2, position }
  }));
  emit(0);
  await new Promise(resolve => setTimeout(resolve, 160));
  emit(0.12);
  await Promise.race([transfer, new Promise((_, reject) => {
    const timer = setTimeout(() => reject(Error('Synthetic transfer did not start.')), 1000);
    timer.unref();
  })]);
  transport(true);
  await cancelledBody;
  assert.equal(requests.length, 2);
  assert.equal(cached.mock.callCount(), 0);
});

test('smart admission evicts only the least recently used smart copy and rejects a partial file', () => {
  const now = Date.now();
  const blob = new Blob([new Uint8Array(20 * 1024 ** 2)], { type: 'audio/wav' });
  const temporary = entry => ({ store: 'temporaryAudio', entry });
  const older = temporary({ ...smartRow('older', now - 200, blob), lastUsed: now - 10 });
  const leastUsed = temporary(smartRow('least-used', now - 100, blob));
  const recent = temporary(smartRow('recent', now - 20, blob));
  const newest = temporary(smartRow('newest', now - 15, blob));
  const directory = { store: 'directories', entry: { id: 'cache-fixture',
    directory: { fetchedAt: now }, cachedBytes: 60 * 1024 ** 2 } };
  const incoming = temporary(smartRow('incoming', now, blob));
  const rows = [directory, older, leastUsed, recent, newest];
  const result = smartCachePlan(rows, incoming, now);
  assert.deepEqual(result.removed.map(row => row.entry.id), ['least-used']);
  assert.equal(result.kept.some(row => row.pending && row.entry.id === 'incoming'), true);
  assert.equal(result.kept.includes(directory), true);
  assert.equal(smartCachePlan(rows, temporary({ ...incoming.entry, size: 100 }), now).kept, rows);
});

test('offline playback accepts matching smart files and removes invalid smart data without remote I/O', async () => {
  const signal = new AbortController().signal;
  let file = smartRow();
  const removed = [];
  const forbidden = () => assert.fail('unexpected remote work');
  const dependencies = { mode: 'offline', readFile: async () => null, readSaved: async () => null,
    readTemporary: async () => file, removeTemporary: async id => removed.push(id),
    candidates: forbidden, readCatalog: forbidden };
  assert.equal((await selectPlaybackSource(track, signal, dependencies, { playback: true })).blob, sample);
  file = { ...file, permission: undefined };
  await assert.rejects(selectPlaybackSource(track, signal, dependencies, { playback: true }), /unavailable offline/);
  assert.deepEqual(removed, ['recording:fixture']);
});

function fixtureWav() {
  const rate = 8000;
  const frames = rate * 5;
  const bytes = new ArrayBuffer(44 + frames * 2);
  const data = new DataView(bytes);
  for (const [i, text] of [[0, 'RIFF'], [8, 'WAVE'], [12, 'fmt '], [36, 'data']]) {
    for (let j = 0; j < text.length; ++j) data.setUint8(i + j, text.charCodeAt(j));
  }
  data.setUint32(4, bytes.byteLength - 8, true);
  data.setUint32(16, 16, true);
  data.setUint16(20, 1, true);
  data.setUint16(22, 1, true);
  data.setUint32(24, rate, true);
  data.setUint32(28, rate * 2, true);
  data.setUint16(32, 2, true);
  data.setUint16(34, 16, true);
  data.setUint32(40, frames * 2, true);
  for (let i = rate; i < 4 * rate; i++) {
    if (i < rate * 1.4 || i > rate * 3.5) data.setInt16(44 + i * 2, i % 2 ? 800 : -800, true);
  }
  return new Blob([bytes], { type: 'audio/wav' });
}

test('silence detection trims only validated PCM edge silence and retains a quiet interior', async () => {
  assert.deepEqual(await pcmSilenceEdges(fixtureWav()), { lead: 0.85, tail: 0.85 });
  assert.deepEqual(await pcmSilenceEdges(sample), { lead: 0, tail: 0 });
});

class AudioFixture extends EventTarget {
  src = '';
  currentTime = 0;
  duration = 5;
  volume = 1;
  readyState = 4;
  paused = false;
  ended = false;
  play() { this.paused = false; return Promise.resolve(); }
  pause() { this.paused = true; }
  removeAttribute() { this.src = ''; }
  load() {}
}

test('local overlap hands off once and pause cancels the staged decoder', async () => {
  const main = new AudioFixture();
  const alternate = new AudioFixture();
  const audio = createPlaybackOutput(main, () => alternate);
  const blob = fixtureWav();
  let next = { id: 'next' };
  const moved = [];
  const settings = () => ({ volume: 0.8, muted: false });
  const smooth = createSmoothPlayback({ audio, settings, getNext: () => next,
    loadLocal: async track => { assert.equal(track, next); return { blob }; },
    onHandoff: (track, _file, url) => { moved.push(track); next = undefined; URL.revokeObjectURL(url); } });
  audio.currentTime = 1.5;
  smooth.tick(blob);
  await ready();
  audio.currentTime = 2.5;
  smooth.tick(blob);
  await ready();
  audio.currentTime = 3.1;
  smooth.tick(blob);
  assert.ok(alternate.volume > 0 && alternate.volume < 0.8);
  smooth.cancel();
  assert.equal(alternate.paused, true);
  assert.equal(alternate.src, '');
  assert.equal(main.volume, 0.8);
  assert.deepEqual(moved, []);
  smooth.tick(blob);
  await ready();
  smooth.tick(blob);
  await ready();
  audio.currentTime = 4.2;
  smooth.tick(blob);
  assert.equal(audio.src, alternate.src);
  assert.equal(main.paused, true);
  assert.equal(smooth.ended(), false);
  assert.deepEqual(moved, [{ id: 'next' }]);
});

const transitionSource = {
  label: 'Jamendo', downloadable: true, permission: SMART_PERMISSION, providerId: '42', duration: 12,
  url: 'https://mp3d.jamendo.com/?trackid=42', downloadUrl: 'https://mp3d.jamendo.com/download/42'
};

test('online transition lookup uses only authorized metadata and requires one matching recording', async t => {
  const appWindow = new EventTarget();
  const previousFetch = globalThis.fetch;
  globalThis.window = appWindow;
  globalThis.location = new URL('http://127.0.0.1:41735/');
  const requests = [];
  const candidate = { ...transitionSource, title: track.title, artist: track.artist, duration: track.duration };
  let rows = [candidate];
  globalThis.fetch = async path => { requests.push(path); return Response.json(rows); };
  t.after(() => {
    setNetworkMode('normal');
    delete globalThis.window;
    delete globalThis.location;
    globalThis.fetch = previousFetch;
  });
  installNetworkPolicy();
  appWindow.dispatchEvent(new CustomEvent('musicy-native-network', {
    detail: { transport: 'wifi', metered: false, saveData: false }
  }));
  const signal = new AbortController().signal;
  assert.deepEqual(await resolveTransitionStream(track, signal), candidate);
  assert.equal(new URL(requests[0], location).pathname, '/api/candidates');
  assert.match(requests[0], /provider=jamendo&purpose=download&.*automatic=1/);
  rows = [{ ...candidate, title: 'Another title' }];
  assert.equal(await resolveTransitionStream(track, signal), undefined);
  rows = [candidate, { ...candidate, providerId: '43', url: 'https://mp3d.jamendo.com/?trackid=43',
    downloadUrl: 'https://mp3d.jamendo.com/download/43' }];
  assert.equal(await resolveTransitionStream(track, signal), undefined);
  setNetworkMode('saver');
  assert.equal(await resolveTransitionStream(track, signal), undefined);
  setNetworkMode('offline');
  assert.equal(await resolveTransitionStream(track, signal), undefined);
  assert.equal(requests.length, 3);
});

function onlineOverlapFixture(options = {}) {
  const main = new AudioFixture();
  main.duration = 30;
  main.volume = 0.8;
  const alternate = new AudioFixture();
  alternate.duration = 12;
  alternate.paused = true;
  alternate.buffered = { length: 1, start: () => 0, end: () => 8 };
  alternate.seekable = alternate.buffered;
  const audio = createPlaybackOutput(main, () => alternate);
  const next = { id: 'next' };
  const moved = [];
  const smooth = createSmoothPlayback({ audio, settings: () => ({ volume: 0.8, muted: false }),
    adaptiveOnline: true, getNext: () => next, loadLocal: async () => undefined, onlineAllowed: () => true,
    loadOnline: async () => transitionSource, onHandoff: (...args) => moved.push(args), ...options });
  return { main, alternate, audio, next, moved, smooth };
}

async function preparedNextFixture(t, { adaptiveAndroid = true, startStandby, loadTransition, localTrack,
  loadRecordingCandidate, chart = false } = {}) {
  const appWindow = new EventTarget();
  const storageDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage() });
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('Unexpected request'); });
  globalThis.window = appWindow;
  t.after(() => {
    delete globalThis.window;
    if (storageDescriptor) Object.defineProperty(globalThis, 'localStorage', storageDescriptor);
    else delete globalThis.localStorage;
  });
  installNetworkPolicy();
  const network = (metered = false, transport = 'wifi', saveData = false) => appWindow.dispatchEvent(new CustomEvent('musicy-native-network', {
    detail: { transport, metered, saveData }
  }));
  network();
  const main = new AudioFixture();
  const alternate = new AudioFixture();
  const ranges = seconds => ({ length: 1, start: () => 0, end: () => seconds });
  main.duration = 30;
  main.buffered = ranges(30);
  alternate.duration = 12;
  alternate.paused = true;
  alternate.buffered = ranges(12);
  const audio = createPlaybackOutput(main, () => alternate);
  const loads = [], requests = [], listened = [], deck = [];
  let sleep, clicks = 0;
  const state = { queue: [], currentIndex: -1, volume: 0.8, muted: false, repeatMode: 'off' };
  alternate.play = () => {
    clicks++;
    if (startStandby) return startStandby(alternate);
    alternate.paused = false;
    return Promise.resolve();
  };
  const player = new Playback({ state, audio, adaptiveAndroid, loadRecordingCandidate,
    sleepSetting: () => sleep, beforeTrackEnd: () => sleep?.option === 'track',
    view: new Proxy({ updateDeckUI: track => deck.push(track?.uid) }, { get: (target, prop) => target[prop] || (() => {}) }),
    persist() {}, onQueueChanged() {}, onPlayed: track => listened.push(track.uid),
    loadTrack(track, signal, { localOnly }) {
      loads.push({ uid: track.uid, localOnly: Boolean(localOnly) });
      if (localOnly) return localTrack ? { blob: fixtureWav() } : undefined;
      return { url: 'fixture:' + track.id };
    },
    loadTransitionStream(track, signal) {
      requests.push({ uid: track.uid, signal });
      return loadTransition ? loadTransition(track, signal) : transitionSource;
    }
  });
  t.after(() => player.clearQueue());
  player.queueTrackList(['a', 'b', 'c'].map((letter, index) => ({ id: 'yt-' + letter.repeat(11), title: letter,
    ...(chart && { chartOrigin: { id: 'fixture', index } }),
    artist: 'Synthetic', sourceType: 'ytmusic', duration: letter === 'a' ? 30 : 12 })), { startIndex: 0 });
  await ready();
  const progress = seconds => {
    main.currentTime = seconds;
    player.notifyPlaybackState('timeupdate');
  };
  async function warm() { progress(0); progress(2.1); await ready(); }
  return { player, state, main, alternate, audio, loads, requests, listened, deck, progress, warm, network, ranges,
    clicks: () => clicks, sleepAt: value => { sleep = value; } };
}

test('Android Next promotes a ready muted standby in the click with mixing disabled and commits once', async t => {
  let accept;
  const fixture = await preparedNextFixture(t, { startStandby: alternate => new Promise(resolve => {
    accept = () => { alternate.paused = false; resolve(); };
  }) });
  const { player, main, alternate, state, progress, requests, listened, loads, deck } = fixture;
  main.buffered = fixture.ranges(4);
  progress(0);
  progress(2.1);
  await ready();
  assert.equal(requests.length, 0);
  main.buffered = fixture.ranges(30);
  progress(3);
  await ready();
  assert.equal(requests.length, 1);
  assert.equal(alternate.src, transitionSource.url);
  assert.equal(alternate.paused, true);
  assert.equal(alternate.volume, 0);
  assert.equal(main.volume, 0.8);
  player.playNext();
  assert.equal(fixture.clicks(), 1);
  player.playNext();
  main.ended = true;
  player.handleAudioEnded();
  accept();
  await ready();
  player.handleAudioEnded();
  assert.equal(state.currentIndex, 1);
  assert.equal(fixture.clicks(), 1);
  assert.deepEqual(listened, state.queue.slice(0, 2).map(track => track.uid));
  assert.deepEqual(deck.filter(uid => uid === state.queue[1].uid), [state.queue[1].uid]);
  assert.deepEqual(loads.filter(load => !load.localOnly).map(load => load.uid), [state.queue[0].uid]);
  assert.equal(alternate.volume, 0.8);
});

test('Android Next does not wait for a cold or insufficient standby', async t => {
  const fixture = await preparedNextFixture(t, { loadTransition: () => new Promise(() => {}) });
  await fixture.warm();
  fixture.player.playNext();
  await ready();
  assert.equal(fixture.requests[0].signal.aborted, true);
  assert.equal(fixture.clicks(), 0);
  assert.equal(fixture.state.currentIndex, 1);
  assert.equal(fixture.player.snapshot.playing, true);
});

test('standby denial stays paused and a network failure uses the normal foreground source', async t => {
  for (const kind of ['NotAllowedError', 'NetworkError']) {
    await t.test(kind, async scoped => {
      scoped.mock.timers.enable({ apis: ['setTimeout'] });
      const fixture = await preparedNextFixture(scoped, { startStandby: () => Promise.reject(new DOMException('Fixture', kind)) });
      await fixture.warm();
      fixture.player.playNext();
      await ready();
      scoped.mock.timers.tick(300);
      await ready();
      assert.equal(fixture.state.currentIndex, 1);
      assert.equal(fixture.player.snapshot.playing, kind === 'NetworkError');
      assert.equal(fixture.loads.filter(load => !load.localOnly).length, kind === 'NetworkError' ? 2 : 1);
    });
  }
});

test('queue, metering, seek and sleep discard Android standby, and desktop does not prebuffer', async t => {
  for (const cause of ['queue', 'metering', 'seek', 'sleep', 'repeat', 'local', 'desktop']) {
    await t.test(cause, async scoped => {
      const fixture = await preparedNextFixture(scoped, { adaptiveAndroid: cause !== 'desktop', localTrack: cause === 'local' });
      const { player, state, alternate, requests, progress, main } = fixture;
      if (cause === 'repeat') state.repeatMode = 'one';
      await fixture.warm();
      if (['repeat', 'local', 'desktop'].includes(cause)) assert.equal(requests.length, 0);
      else {
        assert.equal(requests.length, 1);
        if (cause === 'queue') player.moveQueueItem(2, 1);
        else if (cause === 'metering') { fixture.network(true); player.transitionNetworkChanged(); }
        else if (cause === 'seek') player.notifyPlaybackState('seeking');
        else {
          fixture.sleepAt({ deadline: Date.now() + 2000 });
          progress(2.2);
        }
        assert.equal(requests[0].signal.aborted, true);
      }
      if (cause === 'local') assert.match(alternate.src, /^blob:/);
      else assert.equal(alternate.src, '');
      assert.equal(main.volume, 0.8);
    });
  }
});

test('only exact playback endpoints qualify for automatic same-origin buffering', () => {
  for (const url of [
    '/api/youtube-audio/Synthetic01?quality=high',
    '/api/audio-file?' + new URLSearchParams({ id: '1234', url: 'https://synthetic.invalid/media?id=1&test=2' })
  ]) assert.equal(isPlaybackRoute({ url }), true);
  for (const url of [
    '//other.test/api/youtube-audio/Synthetic01?quality=normal',
    '/api/youtube-audio/Synthetic01?quality=normal&download=1',
    '/api/youtube-audio/short?quality=low',
    '/api/audio-file?id=123&url=javascript%3A',
    '/api/candidates?purpose=download'
  ]) assert.equal(isPlaybackRoute({ url }), false);
});

test('Android promotes the actual queued proxy or local file for Next and natural end without a second load', async t => {
  for (const kind of ['direct', 'chart', 'unknown-duration', 'local']) {
    for (const ended of [false, true]) await t.test(kind + (ended ? ' end' : ' skip'), async scoped => {
      const fixture = await preparedNextFixture(scoped, { loadRecordingCandidate: prepareRecordingCandidate,
        chart: kind === 'chart', localTrack: kind === 'local' });
      const { player, main, alternate, state, requests, listened, loads } = fixture;
      if (kind === 'unknown-duration') state.queue[1].duration = 0;
      if (kind === 'local') {
        state.queue[1].sourceType = 'device';
        state.queue[1].id = 'device-fixture';
        fixture.network(true);
      }
      await fixture.warm();
      assert.equal(requests.length, 0);
      if (kind === 'local') assert.match(alternate.src, /^blob:/);
      else assert.equal(alternate.src, '/api/youtube-audio/bbbbbbbbbbb?quality=normal');
      assert.equal(alternate.volume, 0);
      if (ended) {
        main.ended = main.paused = true;
        player.notifyPlaybackState('pause');
        player.handleAudioEnded();
      } else player.playNext();
      await ready();
      assert.equal(fixture.clicks(), 1);
      assert.equal(state.currentIndex, 1);
      assert.equal(player.snapshot.playing, true);
      assert.deepEqual(listened, state.queue.slice(0, 2).map(track => track.uid));
      assert.equal(loads.filter(load => !load.localOnly).length, 1);
    });
  }
});

test('scrubbing preserves a paused same-origin standby but still drops it on a queue change', async t => {
  const fixture = await preparedNextFixture(t, { loadRecordingCandidate: prepareRecordingCandidate });
  const { player, alternate, main } = fixture;
  await fixture.warm();
  const url = alternate.src;
  assert.match(url, /^\/api\/youtube-audio\//);
  player.beginSeek();
  main.seeking = true;
  player.notifyPlaybackState('seeking');
  player.notifyPlaybackState('waiting');
  player.notifyPlaybackState('timeupdate');
  assert.equal(alternate.src, url);
  main.seeking = false;
  player.notifyPlaybackState('seeked');
  player.moveQueueItem(2, 1);
  assert.equal(alternate.src, '');
});

test('a long overlap requires sustained falling levels and rejects an unreadable or loud ending', () => {
  const fade = fixtureEnergy(9, time => time < 5 ? .15 : .004);
  assert.equal(hasFadedOutro(fade, []), true);
  assert.equal(hasFadedOutro(fade, [.1]), false);
  assert.equal(hasFadedOutro([], []), false);
  assert.equal(hasFadedOutro(fixtureEnergy(9, () => .004), []), false);
  assert.equal(hasFadedOutro(fixtureEnergy(9, time => time < 8 ? .15 : .004), []), false);
  assert.equal(hasFadedOutro(fixtureEnergy(9, time => time < 5 ? .15 : 0), []), false);
});

test('Android re-arms the same occurrence after interruption and retries a promoted stream without relogging', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const fixture = await preparedNextFixture(t, { loadRecordingCandidate: prepareRecordingCandidate });
  const { player, alternate, state, progress, listened } = fixture;
  await fixture.warm();
  const url = alternate.src;
  assert.match(url, /^\/api\/youtube-audio\//);
  player.notifyPlaybackState('waiting');
  assert.equal(alternate.src, '');
  progress(4);
  progress(6.1);
  await ready();
  assert.equal(alternate.src, url);
  player.playNext();
  await ready();
  alternate.currentTime = 3;
  alternate.error = { code: 2 };
  player.handleAudioError();
  alternate.error = null;
  await ready();
  t.mock.timers.tick(300);
  await ready();
  assert.equal(player.snapshot.playing, true);
  assert.equal(player.snapshot.position, 3);
  assert.equal(state.currentIndex, 1);
  assert.deepEqual(listened, state.queue.slice(0, 2).map(track => track.uid));
});

test('normal cellular warms a known decoder only, then requests audio on Next or near natural end', async t => {
  for (const ended of [false, true]) await t.test(ended ? 'end' : 'skip', async scoped => {
    const fixture = await preparedNextFixture(scoped, { loadRecordingCandidate: prepareRecordingCandidate,
      startStandby(element) {
        element.dispatchEvent(new Event('waiting'));
        element.readyState = 4;
        element.paused = false;
        return Promise.resolve();
      } });
    const { alternate, main, player, loads, requests } = fixture;
    fixture.network(true, 'mobile');
    alternate.readyState = 1;
    alternate.buffered = fixture.ranges(0);
    await fixture.warm();
    assert.equal(requests.length, 0);
    assert.equal(alternate.src, '/api/youtube-audio/bbbbbbbbbbb?quality=normal');
    assert.equal(alternate.preload, 'metadata');
    if (ended) {
      fixture.progress(23);
      assert.equal(alternate.preload, 'auto');
      alternate.buffered = fixture.ranges(3);
      alternate.readyState = 4;
      alternate.dispatchEvent(new Event('canplay'));
      assert.equal(alternate.preload, 'metadata');
      main.ended = main.paused = true;
      player.handleAudioEnded();
    } else player.playNext();
    await ready();
    assert.equal(alternate.preload, 'auto');
    assert.equal(player.snapshot.playing, true);
    assert.equal(fixture.state.currentIndex, 1);
    assert.equal(loads.filter(load => !load.localOnly).length, 1);
  });
});

test('fixed fades follow the selected media clock and master volume before, during and after promotion', async t => {
  for (const [seconds, fade] of [[10, 2], [15, 3]]) await t.test(String(seconds), async scoped => {
    const fixture = await preparedNextFixture(scoped, { loadRecordingCandidate: prepareRecordingCandidate });
    const { player, state, main, alternate, progress, ranges, clicks } = fixture;
    const nativeLevels = [];
    window.MusicyLocalPlayback = { setVolume: value => nativeLevels.push(value) };
    setPlaybackPreference('smoothTransitions', true);
    setOverlapSeconds(seconds);
    setFadeSeconds(fade);
    alternate.duration = state.queue[1].duration = 32;
    // A streaming decoder may have just a few seconds buffered at a time.
    alternate.buffered = ranges(3);
    await fixture.warm();
    state.volume = 0.6;
    player.updatePlaybackVolume();
    assert.equal(main.volume, 0.6);
    assert.equal(alternate.volume, 0);
    progress(30 - seconds - 0.01);
    assert.equal(clicks(), 0);
    progress(30 - seconds);
    await ready();
    assert.equal(clicks(), 1);
    assert.equal(main.volume, 0.6);
    alternate.currentTime = 0.01;
    progress(30 - seconds + 0.01);
    alternate.currentTime = fade / 2 + 0.01;
    progress(30 - seconds + fade / 2 + 0.01);
    assert.ok(Math.abs(main.volume - 0.3) < 0.002);
    assert.ok(Math.abs(alternate.volume - 0.3) < 0.002);
    state.muted = true;
    player.updatePlaybackVolume();
    assert.ok(main.muted && alternate.muted);
    state.muted = false;
    state.volume = 0.2;
    player.updatePlaybackVolume();
    assert.ok(!main.muted && !alternate.muted);
    assert.ok(Math.abs(main.volume + alternate.volume - 0.2) < 1e-8);
    assert.deepEqual(nativeLevels, [0.6, 0, 0.2]);
    assert.equal(state.currentIndex, 0);
    alternate.currentTime = fade + 0.02;
    progress(30 - seconds + fade + 0.02);
    assert.equal(state.currentIndex, 1);
    assert.equal(main.paused, true);
    assert.equal(alternate.volume, 0.2);
    assert.equal(player.snapshot.position, fade + 0.02);
    assert.equal(clicks(), 1);
  });
});

test('automatic overlap promotes a suspended proxy once, even with late metadata and a timestamp offset', async t => {
  const fixture = await preparedNextFixture(t, { loadRecordingCandidate: prepareRecordingCandidate });
  const { player, state, alternate, main, progress, loads, listened } = fixture;
  setPlaybackPreference('smoothTransitions', true);
  alternate.readyState = 1;
  alternate.duration = Infinity;
  alternate.buffered = fixture.ranges(0);
  await fixture.warm();
  player.notifyPlaybackState('stalled');
  assert.equal(alternate.preload, 'metadata');
  alternate.duration = 12;
  alternate.dispatchEvent(new Event('durationchange'));
  progress(23);
  assert.equal(alternate.preload, 'auto');
  progress(28.6);
  await ready();
  assert.equal(fixture.clicks(), 1);
  assert.equal(main.volume, 0.8);
  alternate.buffered = { length: 1, start: () => 0.012, end: () => 5 };
  alternate.readyState = 4;
  alternate.currentTime = 0.01;
  progress(28.7);
  alternate.currentTime = 0.7;
  progress(29.4);
  assert.ok(main.volume > 0 && main.volume < 0.8);
  assert.ok(alternate.volume > 0 && alternate.volume < 0.8);
  main.ended = main.paused = true;
  player.handleAudioEnded();
  assert.equal(state.currentIndex, 1);
  assert.equal(player.snapshot.playing, true);
  assert.deepEqual(listened, state.queue.slice(0, 2).map(track => track.uid));
  assert.equal(loads.filter(load => !load.localOnly).length, 1);
});

test('mobile standby respects saver, privacy, visibility, network changes and unknown sources', async t => {
  for (const cause of ['saver', 'offline', 'private', 'hidden', 'system-saver', 'unknown', 'lookup', 'cancel']) {
    await t.test(cause, async scoped => {
      const fixture = await preparedNextFixture(scoped, { loadRecordingCandidate: prepareRecordingCandidate });
      const { alternate, player, requests, state } = fixture;
      scoped.after(() => setNetworkMode('normal'));
      fixture.network(true, 'mobile', cause === 'system-saver' ? true : cause === 'unknown' ? null : false);
      if (cause === 'saver' || cause === 'offline') setNetworkMode(cause);
      if (cause === 'private') localStorage.setItem('musicy-private-history', '1');
      if (cause === 'hidden') {
        globalThis.document = Object.assign(new EventTarget(), { hidden: true });
        scoped.after(() => { delete globalThis.document; });
      }
      if (cause === 'lookup') state.queue[1].id = 'musicbrainz-00000000-0000-0000-0000-000000000001';
      await fixture.warm();
      if (cause === 'cancel') {
        assert.ok(alternate.src);
        fixture.network(true, 'mobile', true);
        player.transitionNetworkChanged();
      }
      assert.equal(requests.length, 0);
      assert.equal(alternate.src, '');
    });
  }
});

test('the Android browser marker selects adaptive streaming and desktop keeps the original preloader', async t => {
  const agent = t.mock.getter(Object.getPrototypeOf(navigator), 'userAgent', () => 'Fixture Desktop');
  assert.equal(androidAdaptivePlayback(), false);
  const { main, alternate, smooth } = onlineOverlapFixture({ adaptiveOnline: undefined });
  main.currentTime = 22;
  smooth.tick();
  await ready();
  smooth.tick();
  assert.equal(alternate.src, '');
  main.currentTime = 24;
  smooth.tick();
  await ready();
  assert.equal(alternate.preload, 'metadata');
  assert.equal(alternate.src, transitionSource.url);
  alternate.readyState = 1;
  alternate.buffered = { length: 0 };
  main.currentTime = 28;
  smooth.tick();
  await ready();
  assert.equal(alternate.paused, false);
  smooth.cancel();
  agent.mock.mockImplementation(() => 'Fixture Mobile MusicyAndroid');
  assert.equal(androidAdaptivePlayback(), true);
});

test('authorized online overlap stages early and only fades after the next clock moves', async () => {
  let requests = 0;
  const { main, alternate, audio, next, moved, smooth } = onlineOverlapFixture({
    loadOnline: async () => { requests++; return transitionSource; }
  });
  main.currentTime = 20;
  smooth.tick();
  await ready();
  assert.equal(requests, 0);
  main.currentTime = 21;
  smooth.tick();
  await ready();
  smooth.tick();
  await ready();
  assert.equal(requests, 1);
  assert.equal(alternate.preload, 'auto');
  assert.equal(alternate.src, transitionSource.url);
  assert.equal(alternate.volume, 0);
  assert.equal(alternate.paused, true);
  main.currentTime = 29.5;
  smooth.tick();
  await ready();
  main.currentTime = 29.6;
  smooth.tick();
  assert.equal(main.volume, 0.8);
  assert.equal(alternate.volume, 0);
  alternate.currentTime = 0.1;
  smooth.tick();
  main.currentTime = 29.8;
  alternate.currentTime = 0.3;
  smooth.tick();
  assert.ok(Math.abs(main.volume - 0.4) < 1e-10);
  assert.ok(Math.abs(alternate.volume - 0.4) < 1e-10);
  main.currentTime = 30;
  assert.equal(smooth.ended(), true);
  assert.equal(audio.src, transitionSource.url);
  assert.equal(main.src, '');
  assert.deepEqual(moved, [[next, undefined, undefined, transitionSource]]);
  assert.equal(smooth.ended(), false);
});

test('metadata without contiguous overlap buffer leaves the outgoing level intact', async () => {
  const { main, alternate, moved, smooth } = onlineOverlapFixture();
  main.currentTime = 22;
  alternate.readyState = 1;
  alternate.buffered = {
    length: 2, start: index => index ? 0.6 : 0, end: index => index ? 5 : 0.4
  };
  smooth.tick();
  await ready();
  smooth.tick();
  await ready();
  alternate.readyState = 3;
  alternate.dispatchEvent(new Event('canplay'));
  main.currentTime = 29.6;
  smooth.tick();
  assert.equal(alternate.paused, true);
  assert.equal(main.volume, 0.8);
  main.currentTime = 29.75;
  alternate.buffered = { length: 1, start: () => 0, end: () => 0.8 };
  alternate.dispatchEvent(new Event('progress'));
  smooth.tick();
  await ready();
  assert.equal(alternate.paused, false);
  assert.equal(main.volume, 0.8);
  alternate.currentTime = 0.05;
  main.currentTime = 29.8;
  smooth.tick();
  assert.equal(smooth.ended(), true);
  assert.equal(moved.length, 1);
});

function fixtureEnergy(seconds, amplitude) {
  const rate = 8000;
  const samples = Float32Array.from({ length: rate * seconds }, (_, i) =>
    amplitude(i / rate) * Math.sin(i * Math.PI / 10));
  return rmsWindows([samples], rate);
}

test('online planner measures a longer overlap for a quiet tail and quiet start', async () => {
  const quiet = fixtureEnergy(4, () => 0.001);
  const falling = fixtureEnergy(6, seconds => seconds < 1 ? 0.3 : 0);
  const loud = fixtureEnergy(6, () => 0.3);
  assert.equal(quiet.length, 80);
  assert.ok(quiet[0] < 0.001);
  assert.equal(adaptiveOverlap(falling, quiet), 4);
  assert.equal(adaptiveOverlap(loud, loud), 0.5);
  assert.equal(adaptiveOverlap([], quiet), 0.5);
  assert.equal(adaptiveOverlap(falling, []), 1);
  assert.equal(adaptiveOverlap(loud, []), 0.5);
  for (const [outro, intro, shouldStart] of [[falling, quiet, true], [loud, loud, false]]) {
    const outgoing = { ...transitionSource, transitionAnalysis: { outro } };
    const { main, alternate, smooth } = onlineOverlapFixture({
      getCurrentSource: () => outgoing,
      loadOnline: async () => ({ ...transitionSource, transitionAnalysis: { intro: intro.slice(0, 80) } })
    });
    main.currentTime = 22;
    smooth.tick();
    await ready();
    smooth.tick();
    await ready();
    main.currentTime = 27.2;
    smooth.tick();
    await ready();
    assert.equal(!alternate.paused, shouldStart);
    assert.equal(alternate.currentTime, 0);
    assert.equal(main.volume, 0.8);
    smooth.cancel();
  }
});

test('spectral comparison distinguishes the same fading phrase from unrelated tones with identical RMS', () => {
  const phrase = (same, fading, noisy = false) => Array.from({ length: 80 }, (_, slot) => {
    const bands = new Float32Array(24);
    const theme = Math.floor((slot % 40) / 5);
    bands[noisy ? 0 : theme + (slot < 40 || same ? 0 : 8)] = 1;
    return { slot, rms: slot < 40 || !fading ? 0.12 : 0.025, bands };
  });
  assert.equal(outroRepetition(phrase(true, true)), 4);
  assert.equal(outroRepetition(phrase(false, true)), undefined);
  assert.equal(outroRepetition(phrase(true, false)), undefined);
  assert.equal(outroRepetition(phrase(true, true, true)), undefined);
  assert.equal(outroRepetition(phrase(true, true).filter(frame => frame.slot < 20 || frame.slot > 60)), undefined);
  const quiet = fixtureEnergy(4, () => 0.015);
  const tapering = fixtureEnergy(8, time => time < 4 ? 0.12 : 0.025);
  assert.equal(adaptiveOverlap(tapering, quiet, 4), 4);
  assert.ok(adaptiveOverlap(tapering, quiet) < 4);
  assert.equal(adaptiveOverlap(fixtureEnergy(8, () => 0.25), quiet, 4), 0.5);
  assert.equal(adaptiveOverlap([], quiet, 4), 0.5);
});

function mockAudioCapture(t) {
  const captures = [];
  function capture(element, amplitude) {
    const track = { muted: false, readyState: 'live', stop() { this.readyState = 'ended'; } };
    captures.push(track);
    element.captureStream = () => ({
      getTracks: () => [track], getAudioTracks: () => [track], amplitude: () => amplitude(element.currentTime)
    });
  }
  class AudioContextFixture {
    state = 'running';
    sampleRate = 8000;
    createMediaStreamSource(stream) {
      return { connect: analyser => { analyser.stream = stream; } };
    }
    createAnalyser() {
      return { getFloatTimeDomainData(samples) {
        const amplitude = this.stream.amplitude();
        for (let i = 0; i < samples.length; i++) samples[i] = amplitude * Math.sin(i * Math.PI / 10);
      } };
    }
    close() { return Promise.resolve(); }
  }
  const original = globalThis.AudioContext;
  globalThis.AudioContext = AudioContextFixture;
  t.after(() => {
    if (original) globalThis.AudioContext = original;
    else delete globalThis.AudioContext;
  });
  return { capture, captures };
}

test('readable captures drive live adaptive overlap and the intro probe restarts at zero', async t => {
  const { capture, captures } = mockAudioCapture(t);
  const loggedPlays = [];
  const diagnostics = [];
  const { main, alternate, smooth } = onlineOverlapFixture({
    getCurrentSource: () => transitionSource,
    diagnostics: () => ({ record: (stage, fields) => diagnostics.push([stage, fields]) })
  });
  capture(main, time => time <= 24.4 ? 0.3 : 0);
  capture(alternate, () => 0.001);
  alternate.play = function() {
    loggedPlays.push({ time: this.currentTime, volume: this.volume, outgoing: main.currentTime });
    return AudioFixture.prototype.play.call(this);
  };
  main.currentTime = 21;
  smooth.tick();
  await ready();
  smooth.tick();
  await ready();
  smooth.tick();
  await ready();
  assert.deepEqual(loggedPlays, [{ time: 0, volume: 0, outgoing: 21 }]);
  for (let index = 1; index <= 190 && loggedPlays.length < 2; index++) {
    const step = index % 2 ? 0.047 : 0.041;
    main.currentTime += step;
    if (!alternate.paused) alternate.currentTime += step;
    smooth.tick();
    await ready();
    assert.equal(main.volume, 0.8);
  }
  assert.equal(loggedPlays.length, 2);
  assert.equal(loggedPlays[1].time, 0);
  assert.equal(loggedPlays[1].volume, 0);
  assert.ok(loggedPlays[1].outgoing < 28);
  alternate.currentTime += 0.05;
  main.currentTime += 0.05;
  smooth.tick();
  assert.deepEqual(diagnostics.find(([stage]) => stage === 'transition-probe')[1],
    { probeOutcome: 'ready', probeSampleCount: 12 });
  const planned = diagnostics.find(([stage]) => stage === 'transition-start')[1];
  assert.equal(planned.probeOutcome, 'ready');
  assert.equal(planned.probeSampleCount, 12);
  assert.equal(planned.introSampleCount, 12);
  assert.ok(planned.outroSampleCount >= 12);
  assert.ok(planned.targetSeconds >= 2);
  smooth.cancel();
  assert.ok(captures.every(track => track.readyState === 'ended'));
  assert.equal(main.volume, 0.8);
  assert.equal(alternate.src, '');
});

test('stalled, opaque, zero and sparsely sampled probes fall back with standby paused at zero', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { capture } = mockAudioCapture(t);
  for (const outcome of ['wall-timeout', 'capture-opaque', 'all-zero', 'media-timeout']) {
    const diagnostics = [];
    const { main, alternate, smooth } = onlineOverlapFixture({
      getCurrentSource: () => transitionSource,
      diagnostics: () => ({ record: (stage, fields) => diagnostics.push([stage, fields]) })
    });
    capture(main, () => 0.3);
    if (outcome === 'capture-opaque') {
      alternate.captureStream = () => { throw new DOMException('Opaque stream', 'SecurityError'); };
    } else capture(alternate, () => outcome === 'all-zero' ? 0 : 0.001);
    main.currentTime = 21;
    smooth.tick();
    await ready();
    smooth.tick();
    await ready();
    smooth.tick();
    await ready();
    assert.equal(alternate.paused, outcome === 'capture-opaque');
    if (outcome === 'all-zero' || outcome === 'media-timeout') {
      const step = outcome === 'all-zero' ? 0.051 : 0.26;
      while (!alternate.paused && alternate.currentTime < 1.1) {
        main.currentTime += step;
        alternate.currentTime += step;
        smooth.tick();
        await ready();
      }
    }
    t.mock.timers.tick(1500);
    assert.equal(alternate.paused, true);
    const probe = diagnostics.find(([stage]) => stage === 'transition-probe')[1];
    assert.equal(probe.probeOutcome, outcome);
    assert.equal(probe.probeSampleCount, outcome === 'all-zero' ? 12 : outcome === 'media-timeout' ? 3 : 0);
    assert.equal(alternate.currentTime, 0);
    assert.equal(alternate.src, transitionSource.url);
    assert.equal(main.volume, 0.8);
    main.currentTime = 29.5;
    smooth.tick();
    await ready();
    assert.equal(alternate.paused, false);
    assert.equal(alternate.volume, 0);
    smooth.cancel();
  }
});

test('an approved source with no CORS support retries normal streaming in the same standby element', async t => {
  const original = globalThis.AudioContext;
  globalThis.AudioContext = class {};
  t.after(() => {
    if (original) globalThis.AudioContext = original;
    else delete globalThis.AudioContext;
  });
  const { main, alternate, smooth } = onlineOverlapFixture();
  alternate.captureStream = () => { throw new DOMException('Opaque origin', 'SecurityError'); };
  const requests = [];
  alternate.load = function() {
    if (!this.src) return;
    requests.push([this.src, this.crossOrigin]);
    this.error = this.crossOrigin ? { code: 4 } : null;
    this.readyState = this.error ? 0 : 4;
  };
  main.currentTime = 21;
  smooth.tick();
  await ready();
  smooth.tick();
  await ready();
  assert.deepEqual(requests, [[transitionSource.url, 'anonymous'], [transitionSource.url, null]]);
  assert.equal(alternate.src, transitionSource.url);
  assert.equal(alternate.paused, true);
  assert.equal(main.volume, 0.8);
  smooth.cancel();
});

test('sleep eligibility uses the overlap length and rejected standby play does not fade', async () => {
  const checked = [];
  const diagnostics = [];
  let sleepsIn = 0.2;
  const { main, alternate, smooth, moved } = onlineOverlapFixture({
    diagnostics: () => ({ record: (stage, fields) => diagnostics.push([stage, fields]) }),
    canOverlap: seconds => { checked.push(seconds); return seconds < sleepsIn; }
  });
  alternate.play = () => Promise.reject(new DOMException('Fixture denied', 'NotAllowedError'));
  main.currentTime = 22;
  smooth.tick();
  await ready();
  smooth.tick();
  await ready();
  main.currentTime = 29.5;
  smooth.tick();
  assert.equal(alternate.paused, true);
  sleepsIn = 1;
  main.currentTime = 29.6;
  smooth.tick();
  await ready();
  assert.equal(alternate.src, '');
  assert.equal(main.volume, 0.8);
  assert.equal(smooth.ended(), false);
  assert.deepEqual(moved, []);
  assert.equal(checked[0], 0.5);
  assert.ok(diagnostics.some(([stage, { reason }]) => stage === 'transition-cancelled' && reason === 'play-rejected'));
});

test('online overlap rejects unverified streams and cancels when media duration differs', async () => {
  for (const change of [
    { permission: undefined }, { downloadable: false }, { providerId: '43' }, { label: 'Audius' },
    { downloadUrl: transitionSource.url }, { url: 'https://jamendo.com.example.test/42' },
    { url: 'https://login@mp3d.jamendo.com/42' }, { url: 'http://mp3d.jamendo.com/42' }, { duration: 30 }
  ]) {
    const { main, alternate, moved, smooth } = onlineOverlapFixture({
      loadOnline: async () => ({ ...transitionSource, ...change })
    });
    main.currentTime = 24;
    smooth.tick();
    await ready();
    smooth.tick();
    await ready();
    if (!('duration' in change)) assert.equal(alternate.src, '');
    main.currentTime = 28;
    smooth.tick();
    assert.equal(alternate.src, '');
    assert.equal(smooth.ended(), false);
    assert.deepEqual(moved, []);
  }
});

test('losing network eligibility aborts staging without retrying or promoting the stream', async () => {
  let allowed = false;
  let resolve;
  let activeSignal;
  let requests = 0;
  const { main, alternate, moved, smooth } = onlineOverlapFixture({ onlineAllowed: () => allowed,
    loadOnline: (_entry, signal) => {
      activeSignal = signal;
      requests++;
      return new Promise(done => { resolve = done; });
    }
  });
  main.currentTime = 24;
  smooth.tick();
  await ready();
  smooth.tick();
  assert.equal(requests, 0);
  allowed = true;
  smooth.tick();
  assert.equal(requests, 1);
  allowed = false;
  smooth.networkChanged();
  assert.equal(activeSignal.aborted, true);
  resolve(transitionSource);
  await ready();
  allowed = true;
  smooth.tick();
  await ready();
  smooth.tick();
  assert.equal(requests, 1);
  assert.equal(alternate.src, '');
  assert.equal(smooth.ended(), false);
  assert.deepEqual(moved, []);
});
