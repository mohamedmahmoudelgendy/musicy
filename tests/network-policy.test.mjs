import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import {
  allowArtwork, allowsNetworkRequest, decideRequest, installNetworkPolicy, setArtworkPolicy,
  setNetworkMode, setOptionalNetworkEnabled
} from '../app/network-policy.js';
import { chartQueueEntries } from '../app/chart-actions.js';
import { selectPlaybackSource } from '../app/playback-source.js';

const base = 'http://127.0.0.1:41735/';
const image = 'https://i.ytimg.com/vi/fixture/cover.jpg';

test('new installations allow normal artwork while upgrades keep prior choices', async () => {
  const key = 'musicy-network-mode-v1';
  const artwork = 'musicy-online-artwork-v1';
  const marker = 'musicy-collection-history-timed';
  const cases = [
    [[], 'normal', 'auto', true],
    [[[marker, '1']], 'saver', 'auto', false],
    [[[marker, '1'], [key, 'normal'], [artwork, 'off'], ['alpha-quality', 'low']], 'normal', 'off', false],
    [[[key, 'offline'], [artwork, 'on']], 'offline', 'on', false]
  ];
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  try {
    for (const [index, [entries, expectedMode, expectedArt, allowArt]] of cases.entries()) {
      const memory = new Map(entries);
      Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
        getItem: name => memory.get(name) ?? null,
        setItem: (name, value) => memory.set(name, value)
      } });
      const policy = await import('../app/network-policy.js?installation=' + index);
      assert.equal(policy.networkMode(), expectedMode);
      assert.equal(policy.artworkPolicy(), expectedArt);
      assert.equal(policy.allowArtwork(image, base, { visible: true }), allowArt);
      assert.equal(memory.get(key), expectedMode);
      for (const [name, value] of entries) assert.equal(memory.get(name), value);
    }
  } finally {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else delete globalThis.localStorage;
  }
});

test('automatic activity, visible saver art, offline assets, and unmetered Wi-Fi have separate policies', () => {
  setNetworkMode('normal');
  setArtworkPolicy('auto');
  assert.equal(allowArtwork(image, base), true);
  setOptionalNetworkEnabled('metadata', false);
  assert.equal(decideRequest({ kind: 'metadata', trigger: 'background' }).decision, 'block');
  assert.equal(decideRequest({ kind: 'metadata' }).decision, 'allow');
  setNetworkMode('saver');
  assert.equal(decideRequest({ kind: 'metadata' }).decision, 'allow');
  assert.equal(allowArtwork(image, base, { visible: true }), false);
  setArtworkPolicy('on');
  assert.equal(allowArtwork(image, base, { visible: true }), true);
  assert.equal(allowArtwork(image, base), false);
  assert.equal(allowArtwork('javascript:alert(0)', base, { visible: true }), false);
  for (const kind of ['metadata', 'art', 'update', 'authorizedAudio']) {
    assert.equal(decideRequest({ kind, mode: 'offline', visible: true }).decision, 'block');
  }
  assert.equal(allowArtwork('/sonora-hero.webp', base), true);
  assert.equal(decideRequest({ kind: 'update', download: true, transport: 'wifi', metered: false }).decision, 'allow');
  for (const [transport, metered] of [['wifi', true], ['unknown', null], ['mobile', false], ['vpn', false]]) {
    assert.equal(decideRequest({ kind: 'update', download: true, transport, metered }).decision, 'defer');
  }
  setOptionalNetworkEnabled('metadata', true);
});

test('switching offline cancels pending online fetches and blocks external and proxy requests', async () => {
  const nativeFetch = globalThis.fetch;
  const location = globalThis.location;
  let active;
  let calls = 0;
  globalThis.location = new URL(base);
  globalThis.fetch = async (resource, options) => {
    calls++;
    if (resource === '/sonora-hero.webp') return 'bundled asset';
    return new Promise((resolve, reject) => {
      active = options.signal;
      active.addEventListener('abort', () => reject(active.reason), { once: true });
    });
  };
  try {
    setNetworkMode('normal');
    installNetworkPolicy();
    const waiting = fetch('/api/global/explore');
    await Promise.resolve();
    setNetworkMode('offline');
    await assert.rejects(waiting, { name: 'AbortError' });
    assert.equal(active.aborted, true);
    for (const resource of ['/api/global/explore', '/musicy-native/download', 'https://example.org/metadata']) {
      assert.equal(allowsNetworkRequest(resource, base), false);
      await assert.rejects(fetch(resource), { name: 'AbortError' });
    }
    assert.equal(await fetch('/sonora-hero.webp'), 'bundled asset');
    assert.equal(calls, 2);
  } finally {
    globalThis.fetch = nativeFetch;
    if (location === undefined) delete globalThis.location;
    else globalThis.location = location;
    setNetworkMode('saver');
    setArtworkPolicy('auto');
  }
});

test('offline policy stops an HTTP body even after its headers arrived', async () => {
  const nativeFetch = globalThis.fetch;
  const location = globalThis.location;
  let closed;
  const disconnected = new Promise(resolve => { closed = resolve; });
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'Content-Type': 'application/octet-stream' });
    response.write('initial synthetic bytes');
    const timer = setInterval(() => response.write('fixture'), 25);
    response.on('close', () => {
      clearInterval(timer);
      closed();
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  globalThis.location = new URL('http://127.0.0.1:' + server.address().port);
  try {
    setNetworkMode('normal');
    installNetworkPolicy();
    const response = await fetch(new URL('/api/fixture', globalThis.location).href);
    const reader = response.body.getReader();
    assert.equal((await reader.read()).done, false);
    const pending = reader.read();
    setNetworkMode('offline');
    await assert.rejects(pending, { name: 'AbortError' });
    await disconnected;
  } finally {
    setNetworkMode('saver');
    globalThis.fetch = nativeFetch;
    if (location === undefined) delete globalThis.location;
    else globalThis.location = location;
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});

test('chart source selection keeps offline I/O local and rejects ambiguous legacy matches', async () => {
  const [legacy, online] = chartQueueEntries({ id: 'fixture', tracks: [
    { title: 'Fixture track', artist: 'Fixture artist' },
    { id: 'yt-Fixture0001', title: 'Fixture track', artist: 'Fixture artist' }
  ] });
  const device = { ...legacy, id: 'device-fixture', sourceType: 'device', recordingId: 'recording:device-fixture' };
  const blob = new Blob(['local fixture']);
  const calls = [];
  let tracks = [device];
  const dependencies = {
    mode: 'offline',
    readLibrary: async () => { calls.push('library'); return { tracks }; },
    readSaved: async id => { calls.push(id); return id === online.recordingId ? { blob, local: true } : undefined; },
    readFile: async id => { calls.push(id); return id === device.recordingId ? { blob, local: true } : undefined; },
    readCatalog: async () => { calls.push('catalog'); return null; },
    candidates: track => { calls.push(track.id); return []; }
  };
  const signal = new AbortController().signal;
  assert.equal((await selectPlaybackSource(legacy, signal, dependencies)).matchedTrack, device);
  assert.deepEqual(calls.splice(0), ['recording:' + legacy.id, 'library', device.recordingId]);
  assert.equal((await selectPlaybackSource(online, signal, dependencies)).blob, blob);
  assert.deepEqual(calls.splice(0), [online.recordingId]);
  tracks = [device, { ...device, id: 'device-duplicate', recordingId: 'recording:device-duplicate' }];
  await assert.rejects(selectPlaybackSource(legacy, signal, dependencies), /Recording unavailable/);
  assert.deepEqual(calls.splice(0), ['recording:' + legacy.id, 'library']);
  await selectPlaybackSource(legacy, signal, { ...dependencies, mode: 'normal' });
  assert.deepEqual(calls.splice(0), ['recording:' + legacy.id, 'library', 'recording:' + legacy.id, legacy.id]);
});

test('temporary audio recovery bypasses that copy only when online', async () => {
  const track = { id: 'yt-Fixture0001', sourceType: 'ytmusic' };
  let stored = { blob: new Blob([]), temporary: true };
  let online = true;
  let lookups = 0;
  const dependencies = {
    mode: 'normal', readCatalog: async () => null, readFile: async () => stored,
    online: () => online, candidates: () => { lookups++; return []; }
  };
  const resolve = () => selectPlaybackSource(track, new AbortController().signal, dependencies, { playback: true });
  assert.deepEqual((await resolve()).sources, []);
  assert.equal(lookups, 1);
  stored.blob = new Blob(['truncated fixture']);
  const temporary = await resolve();
  assert.equal(temporary.blob, stored.blob);
  online = false;
  assert.equal(temporary.recoverTemporary(), undefined);
  assert.equal(lookups, 1);
  online = true;
  assert.deepEqual(temporary.recoverTemporary().sources, []);
  assert.equal(lookups, 2);
  stored = { blob: new Blob(['saved fixture']), local: true };
  assert.equal(await resolve(), stored);
  assert.equal(lookups, 2);
});
