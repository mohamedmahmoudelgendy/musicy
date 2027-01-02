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
