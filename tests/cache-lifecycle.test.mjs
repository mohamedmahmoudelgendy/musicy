import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cachePlan } from '../app/catalog-store.js';
import { cachedListeningAudio, listeningAudio, listeningCacheItems, removeListeningCache } from '../app/listening-cache.js';

const now = 1_800_000_000_000;
const MB = 1024 * 1024;
const row = (store, id, time, size) => ({
  store, entry: store === 'directories' ? { id, cachedBytes: size, directory: { fetchedAt: time } }
    : { id, cachedAt: time, size }
});

test('disk cache keeps the most recent rows, expires temporary content, and never evicts imported tracks', () => {
  const oldest = now - 8 * 86400_000;
  const result = cachePlan([
    row('directories', 'device-local', oldest, 200 * MB),
    row('directories', 'expired', oldest, 1 * MB),
    row('directories', 'future', now + 1, 1 * MB),
    row('directories', 'recent-catalog', now - 100, 75 * MB),
    row('temporaryAudio', 'recent-cache', now - 200, 75 * MB),
    row('temporaryAudio', 'least-recent-cache', now - 300, 5 * MB)
  ], now);
  assert.deepEqual(result.kept.map(({entry}) => entry.id), ['device-local', 'recent-catalog', 'recent-cache']);
  assert.deepEqual(result.removed.map(({entry}) => entry.id), ['expired', 'future', 'least-recent-cache']);
  const capped = cachePlan(Array.from({ length: 31 }, (_, index) => row('temporaryAudio', 'track-' + index, now - index, 1)), now);
  assert.equal(capped.kept.length, 30);
  assert.equal(capped.removed[0].entry.id, 'track-30');
});

test('session cache tracks entry sizes, refreshes read order, and exposes metadata only', async () => {
  const original = globalThis.fetch;
  const previousNow = Date.now;
  let time = now;
  Date.now = () => time;
  globalThis.fetch = async () => ({
    ok: true, headers: new Headers({ 'Content-Type': 'audio/wav' }),
    blob: async () => new Blob([new Uint8Array(64)])
  });
  try {
    for (let i = 0; i < 24; i++) await listeningAudio('fixture-' + i, undefined, { title: 'Sample' });
    assert.equal(cachedListeningAudio('fixture-0').size, 64);
    await listeningAudio('fixture-24');
    assert.equal(cachedListeningAudio('fixture-1'), undefined);
    assert.equal(cachedListeningAudio('fixture-0').size, 64);
    assert.equal(listeningCacheItems().length, 24);
    assert.ok(listeningCacheItems().every(entry => entry.size === 64 && !('blob' in entry)));
    removeListeningCache('fixture-0');
    assert.equal(cachedListeningAudio('fixture-0'), undefined);
    time += 30 * 60_000;
    assert.deepEqual(listeningCacheItems(), []);
  } finally {
    Date.now = previousNow;
    globalThis.fetch = original;
  }
});


test('explicit saves do not promote temporary copies or fetch stream-only sources', async t => {
  const { catalogStore } = await import('../app/catalog-store.js');
  const { downloadRecording } = await import('../app/device.js');
  const track = { id: 'yt-Fixture0001', title: 'Fixture', artist: 'Tester', duration: 30, sourceType: 'ytmusic' };
  const requests = [];
  t.mock.method(catalogStore, 'savedFile', async () => undefined);
  t.mock.method(catalogStore, 'file', async () => ({ temporary: true, blob: new Blob(['fixture']) }));
  t.mock.method(catalogStore, 'saveFile', async () => assert.fail('A temporary copy may not be promoted'));
  t.mock.method(globalThis, 'fetch', async path => {
    requests.push(path);
    return Response.json([
      { ...track, label: 'Jamendo', downloadable: true, url: 'https://cdn.jamendo.com/a' },
      { ...track, label: 'Jamendo', downloadable: false, downloadUrl: 'https://cdn.jamendo.com/a' },
      { ...track, label: 'Jamendo', downloadable: 'true', downloadUrl: 'https://cdn.jamendo.com/a' },
      { ...track, label: 'Jamendo', downloadable: true, downloadUrl: 'https://cdn.jamendo.com.invalid/a' },
      { ...track, label: 'Jamendo', downloadable: true, downloadUrl: 'https://cdn.jamendo.com/a',
        url: 'https://cdn.jamendo.com/a' }
    ]);
  });
  assert.equal(await downloadRecording(track), 'unavailable');
  assert.equal(requests.length, 1);
  assert.match(requests[0], /^\/api\/candidates\?/);
});

test('an approved download is transferred and committed exactly once', async t => {
  const { catalogStore } = await import('../app/catalog-store.js');
  const { downloadRecording } = await import('../app/device.js');
  const track = { id: 'yt-Fixture0001', title: 'Fixture', artist: 'Tester', duration: 30, sourceType: 'ytmusic' };
  const requests = [];
  const sizes = [];
  t.mock.method(catalogStore, 'savedFile', async () => undefined);
  const saved = t.mock.method(catalogStore, 'saveFile', async () => {});
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    requests.push(path);
    if (path.startsWith('/api/candidates?')) return Response.json([
      { ...track, label: 'Jamendo', downloadable: true, downloadBytes: 7, downloadUrl: 'https://cdn.jamendo.com/fixture' }
    ]);
    assert.match(path, /^\/api\/authorized-download\?/);
    assert.equal(options.redirect, 'error');
    return new Response('fixture', { headers: { 'Content-Type': 'audio/wav', 'Content-Length': '7' } });
  });
  assert.equal(await downloadRecording(track, { onSize: bytes => sizes.push(bytes) }), 'saved');
  assert.equal(requests.length, 2);
  assert.deepEqual(sizes, [7, 7]);
  assert.equal(saved.mock.callCount(), 1);
  const [id, file] = saved.mock.calls[0].arguments;
  assert.equal(id, 'recording:yt:Fixture0001');
  assert.equal(file.provenance, 'provider-download');
  assert.equal(await file.blob.text(), 'fixture');
});


test('a known download over the remaining quota is rejected before requesting audio', async t => {
  const { catalogStore } = await import('../app/catalog-store.js');
  const { downloadRecording } = await import('../app/device.js');
  const track = { id: 'yt-Fixture0002', title: 'Fixture two', artist: 'Tester', sourceType: 'ytmusic' };
  t.mock.method(catalogStore, 'savedFile', async () => undefined);
  const storage = { estimate: async () => ({ usage: 95, quota: 100 }) };
  Object.defineProperty(navigator, 'storage', { configurable: true, value: storage });
  t.after(() => { delete navigator.storage; });
  const fetch = t.mock.method(globalThis, 'fetch', async path => {
    assert.match(path, /^\/api\/candidates\?/);
    return Response.json([{ ...track, label: 'Jamendo', downloadable: true,
      downloadBytes: 7, downloadUrl: 'https://cdn.jamendo.com/fixture' }]);
  });
  await assert.rejects(downloadRecording(track), { name: 'QuotaExceededError' });
  assert.equal(fetch.mock.callCount(), 1);
});

test('cancelling an approved download closes the pending response body and does not save it', async t => {
  const { catalogStore } = await import('../app/catalog-store.js');
  const { downloadRecording } = await import('../app/device.js');
  const track = { id: 'yt-Fixture0003', title: 'Fixture three', artist: 'Tester', sourceType: 'ytmusic' };
  const controller = new AbortController();
  let cancelled = false;
  let notifyPull;
  const didPull = new Promise(resolve => { notifyPull = resolve; });
  t.mock.method(catalogStore, 'savedFile', async () => undefined);
  const saved = t.mock.method(catalogStore, 'saveFile', async () => {});
  t.mock.method(globalThis, 'fetch', async path => {
    if (path.startsWith('/api/candidates?')) return Response.json([{ ...track, label: 'Jamendo', downloadable: true,
      downloadUrl: 'https://cdn.jamendo.com/fixture' }]);
    const stream = new ReadableStream({
      pull() { notifyPull(); },
      cancel() { cancelled = true; }
    }, { highWaterMark: 0 });
    return new Response(stream, { headers: { 'Content-Type': 'audio/wav' } });
  });
  const download = downloadRecording(track, { signal: controller.signal });
  await didPull;
  controller.abort();
  await assert.rejects(download, { name: 'AbortError' });
  assert.equal(cancelled, true);
  assert.equal(saved.mock.callCount(), 0);
});
