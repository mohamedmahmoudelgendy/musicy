import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import {
  browserResponseCategory, browserTransferBytes, budgetReached, categoryDelta, nativeDirectionDelta, nativeTrafficDelta, osTransportMessage, osTransportReading,
  parseBudgetMb, summarizeNetworkDays
} from '../app/network-usage.js';
import { allowArtwork, networkMode, setNetworkMode, setOnlineArtworkEnabled } from '../app/network-policy.js';

test('usage periods preserve missing days and count observed zero-byte days', () => {
  const now = new Date(2026, 11, 29);
  assert.deepEqual(summarizeNetworkDays({}, now), { today: null, week: null, month: null, calendarMonth: null });
  assert.deepEqual(summarizeNetworkDays({
    '2026-12-29': 0, '2026-12-24': 300, '2026-12-1': 700, '2026-11-29': 99, '2026-12-28': '200'
  }, now), { today: 0, week: 300, month: 1000, calendarMonth: 1000 });
});

test('browser transfer counts exclude loopback, opaque sizes and non-network resources', () => {
  for (const name of ['http://localhost/a', 'http://127.0.1.2/a', 'http://[::1]/a', 'data:image/png,x', 'invalid']) {
    assert.equal(browserTransferBytes({ name, transferSize: 400 }), 0);
  }
  assert.equal(browserTransferBytes({ name: 'https://example.org/opaque', transferSize: 0 }), 0);
  assert.equal(browserTransferBytes({ name: 'https://example.org/image', transferSize: 1234 }), 1234);
});

test('the Android counter adds incremental samples and rejects unavailable measurements', () => {
  const previous = { session: 'activity-1', bytes: 500 };
  assert.equal(nativeTrafficDelta(previous, { session: 'activity-1', bytes: 750 }), 250);
  assert.equal(nativeTrafficDelta(previous, { session: 'activity-1', bytes: 300 }), 0);
  assert.equal(nativeTrafficDelta(previous, { session: 'activity-2', bytes: 100 }), 100);
  assert.equal(nativeTrafficDelta(previous, { session: 'activity-2', bytes: 0 }), 0);
  assert.equal(nativeTrafficDelta(previous, { session: 'activity-2', bytes: -1 }), null);
});

test('network usage alerts honor the configured MB threshold', () => {
  for (const value of ['', 0, -3, 'no', 1.2, Number.MAX_SAFE_INTEGER]) {
    assert.equal(parseBudgetMb(value), null);
  }
  const budget = parseBudgetMb('2');
  assert.equal(budgetReached(null, budget), false);
  assert.equal(budgetReached(2_500_000, null), false);
  assert.equal(budgetReached(1_999_999, budget), false);
  assert.equal(budgetReached(2_000_000, budget), true);
  assert.equal(budgetReached(2_500_000, budget), true);
});

test('online artwork can be disabled independently and local artwork stays visible', () => {
  const original = networkMode();
  const base = 'http://127.0.0.1:41735/';
  const online = 'https://example.org/cover.webp';
  setNetworkMode('normal');
  try {
    assert.equal(allowArtwork(online, base), true);
    setOnlineArtworkEnabled(false);
    assert.equal(networkMode(), 'normal');
    assert.equal(allowArtwork(online, base), false);
    assert.equal(allowArtwork('/api/cover', base), false);
    assert.equal(allowArtwork('/sonora-hero.webp', base), true);
    assert.equal(allowArtwork('data:image/png;base64,AA==', base), true);
    setOnlineArtworkEnabled(true);
    assert.equal(allowArtwork(online, base), true);
    setNetworkMode('saver');
    assert.equal(allowArtwork(online, base), false);
    setNetworkMode('offline');
    assert.equal(allowArtwork(online, base), false);
    assert.equal(allowArtwork('/sonora-hero.webp', base), true);
  } finally {
    setOnlineArtworkEnabled(true);
    setNetworkMode(original);
  }
});

test('calendar month can include a day beyond the rolling 30-day window', () => {
  const now = new Date(2026, 11, 31);
  assert.deepEqual(summarizeNetworkDays({
    '2026-12-1': { total: 300 }, '2026-12-2': { total: 100 }, '2026-12-31': 0
  }, now), { today: 0, week: 0, month: 100, calendarMonth: 400 });
});

test('receive and send deltas stay unknown on inconsistent or decreasing counters', () => {
  const before = { session: 'a', bytes: 500, rx: 350, tx: 150 };
  assert.deepEqual(nativeDirectionDelta(before, { session: 'a', bytes: 700, rx: 450, tx: 250 }),
    { rx: 100, tx: 100 });
  assert.equal(nativeDirectionDelta(before, { session: 'a', bytes: 700, rx: 300, tx: 400 }), null);
  assert.equal(nativeDirectionDelta(before, { session: 'a', bytes: 700, rx: 350, tx: 351 }), null);
  assert.deepEqual(nativeDirectionDelta(before, { session: 'b', bytes: 200, rx: 100, tx: 100 }),
    { rx: 100, tx: 100 });
});

test('transport reads identify the actual local calendar window and sampled-through time', () => {
  const now = new Date(2026, 11, 29).getTime();
  const from = new Date(2026, 11, 1).getTime();
  const reading = { rx: 130, tx: 40, sampledThrough: now - 10_000 };
  const sample = { from, to: now, wifi: reading, mobile: null };
  assert.deepEqual(osTransportReading(sample, 'wifi', now), reading);
  assert.equal(osTransportReading(sample, 'mobile', now), null);
  assert.equal(osTransportReading({ ...sample, from: from + 1 }, 'wifi', now), null);
  assert.equal(osTransportReading({ ...sample, wifi: { ...reading, sampledThrough: now + 2 } }, 'wifi', now), null);
});

test('OS network splits expose full reported intervals and preserve unavailable values', () => {
  const now = new Date(2026, 11, 29).getTime();
  const from = new Date(2026, 11, 1).getTime();
  const wifi = { rx: 1_500_000, tx: 500_000, sampledFrom: from + 5_000,
    sampledThrough: now - 10_000, bucketCount: 3 };
  const sample = { from, to: now, wifi, availability: { mobile: 'no-buckets', vpn: 'unsupported' } };
  assert.deepEqual(osTransportReading(sample, 'wifi', now), wifi);
  assert.match(osTransportMessage(sample, 'wifi', now), /Measured 1.50 MB received, 0.50 MB sent/);
  assert.match(osTransportMessage(sample, 'mobile', now), /no completed time intervals/);
  assert.match(osTransportMessage(sample, 'vpn', now), /does not provide/);
  assert.equal(osTransportReading({ ...sample, wifi: { ...wifi, sampledFrom: from - 1 } }, 'wifi', now), null);
  assert.equal(osTransportReading({ ...sample, wifi: { ...wifi, bucketCount: 0 } }, 'wifi', now), null);
});

test('only observable external encoded bodies enter distinct response categories', () => {
  const body = { transferSize: 940, encodedBodySize: 640 };
  assert.deepEqual(browserResponseCategory({ ...body, initiatorType: 'img', name: 'https://example.org/cover.jpg' }),
    { kind: 'artwork', bytes: 640 });
  assert.deepEqual(browserResponseCategory({ ...body, initiatorType: 'audio', name: 'https://example.org/fixture.wav' }),
    { kind: 'audio', bytes: 640 });
  assert.deepEqual(browserResponseCategory({ ...body, initiatorType: 'fetch',
    name: 'https://api.github.com/repos/mohamedmahmoudelgendy/musicy-releases/releases/latest' }),
    { kind: 'update', bytes: 640 });
  assert.deepEqual(browserResponseCategory({ ...body, initiatorType: 'fetch', name: 'https://example.org/unknown' }),
    { kind: 'other', bytes: 640 });
  assert.equal(browserResponseCategory({ ...body, name: 'http://localhost/api/catalog' }), null);
  assert.equal(browserResponseCategory({ ...body, name: 'https://example.org/opaque', transferSize: 0 }), null);
  assert.equal(browserResponseCategory({ transferSize: 940, name: 'https://example.org/unknown-body' }), null);
});

test('category observations need a matching baseline and never infer a restarted counter', () => {
  const initial = { session: 'one', bytes: { metadata: 100 } };
  assert.equal(categoryDelta(initial, { session: 'one', bytes: { metadata: 250 } }, 'metadata'), 150);
  assert.equal(categoryDelta(initial, { session: 'one', bytes: { audio: 400 } }, 'audio'), 400);
  assert.equal(categoryDelta(initial, { session: 'one', bytes: {} }, 'audio'), null);
  assert.equal(categoryDelta(initial, { session: 'two', bytes: { metadata: 400 } }, 'metadata'), null);
  assert.equal(categoryDelta(initial, { session: 'one', bytes: { metadata: 99 } }, 'metadata'), null);
});
