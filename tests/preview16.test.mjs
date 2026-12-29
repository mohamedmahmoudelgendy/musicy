import assert from 'node:assert/strict';
import { test } from 'node:test';
import { catalogStore, smartCachePlan } from '../app/catalog-store.js';
import { decideRequest, installNetworkPolicy, setNetworkMode, smartDownloadAllowed } from '../app/network-policy.js';
import { resolveTransitionStream } from '../app/offline-audio.js';
import { playbackPreference, setPlaybackPreference } from '../app/playback-preferences.js';
import { selectPlaybackSource } from '../app/playback-source.js';
import { SMART_AGE, SMART_PERMISSION } from '../app/smart-cache.js';
import { advanceListening, bindSmartOffline, recordQualifiedListen } from '../app/smart-offline.js';
import { createPlaybackOutput, createSmoothPlayback, pcmSilenceEdges } from '../app/smooth-playback.js';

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
  const alternate = new AudioFixture();
  alternate.duration = 12;
  alternate.paused = true;
  const audio = createPlaybackOutput(main, () => alternate);
  const next = { id: 'next' };
  const moved = [];
  const smooth = createSmoothPlayback({ audio, settings: () => ({ volume: 0.8, muted: false }),
    getNext: () => next, loadLocal: async () => undefined, onlineAllowed: () => true,
    loadOnline: async () => transitionSource, onHandoff: (...args) => moved.push(args), ...options });
  return { main, alternate, audio, next, moved, smooth };
}

test('authorized online overlap stages once near the end and promotes normal streaming', async () => {
  let requests = 0;
  const { main, alternate, audio, next, moved, smooth } = onlineOverlapFixture({
    loadOnline: async () => { requests++; return transitionSource; }
  });
  main.currentTime = 22;
  smooth.tick();
  await ready();
  smooth.tick();
  assert.equal(requests, 0);
  main.currentTime = 24;
  smooth.tick();
  await ready();
  assert.equal(requests, 1);
  assert.equal(alternate.preload, 'metadata');
  assert.equal(alternate.src, transitionSource.url);
  assert.equal(alternate.volume, 0);
  assert.equal(alternate.paused, true);
  main.currentTime = 28;
  smooth.tick();
  await ready();
  main.currentTime = 29;
  smooth.tick();
  assert.equal(main.volume, 0.4);
  assert.equal(alternate.volume, 0.4);
  main.currentTime = 30;
  assert.equal(smooth.ended(), true);
  assert.equal(audio.src, transitionSource.url);
  assert.equal(main.src, '');
  assert.deepEqual(moved, [[next, undefined, undefined, transitionSource]]);
  assert.equal(smooth.ended(), false);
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
