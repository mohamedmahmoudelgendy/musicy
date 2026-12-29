import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chartArtworkUrl, chartCoverSources } from '../app/chart-artwork.js';
import { chartEntries, createChartFeedStore } from '../app/chart-feed.js';

const playlistImage = 'https://i.ytimg.com/vi/fixture/mqdefault.jpg';
const trackImage = 'https://yt3.googleusercontent.com/fixture=w120-h120-l90-rj';
const storageFixture = () => {
  const values = new Map();
  return { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value) };
};

test('chart covers prefer the provider playlist image with a first-track fallback', () => {
  assert.deepEqual(chartCoverSources({ artworkUrl: playlistImage, tracks: [
    { artworkUrl: 'https://bad.test/cover.png' }, { artworkUrl: trackImage }, { artworkUrl: playlistImage }
  ] }), [playlistImage, trackImage]);
  assert.deepEqual(chartCoverSources({ tracks: [{ artworkUrl: trackImage }] }), [trackImage]);
  assert.deepEqual(chartCoverSources({ artworkUrl: trackImage, tracks: [{ artworkUrl: trackImage }] }), [trackImage]);
  assert.deepEqual(chartCoverSources({}), []);
  for (const url of [
    'http://i.ytimg.com/vi/fixture/cover.jpg',
    'https://i.ytimg.com.evil.test/cover.jpg',
    'https://a:b@i.ytimg.com/cover.jpg',
    'https://i.ytimg.com:4430/cover.jpg',
    'https://i.ytimg.com/fake.mp4',
    'https://i.ytimg.com/cover.jpg?token=private',
    'https://i.ytimg.com/cover.jpg#private',
    'data:image/png;base64,AA=='
  ]) assert.equal(chartArtworkUrl(url), '');
});

test('chart storage migrates older metadata without waiting and persists only normalized fields', async () => {
  const storage = storageFixture();
  const now = 3_000;
  const response = {
    playlists: [{
      title: 'Trending 20 Egypt', id: 'fixture-list', artworkUrl: playlistImage, mediaUrl: 'private-audio',
      tracks: [{ title: 'Fixture track', artist: 'Fixture artist', artworkUrl: trackImage,
        sourceLabel: 'YouTube Music', audioUrl: 'private-audio' }]
    }]
  };
  storage.setItem('musicy-chart-metadata-v1', JSON.stringify({
    EG: { updatedAt: now - 1, data: { playlists: [{ title: 'Trending 20 Egypt', tracks: [{ title: 'Legacy track' }] }] } }
  }));
  let calls = 0;
  const load = async () => { calls++; return response; };
  const store = createChartFeedStore(load, { storage, now: () => now });
  assert.equal(chartEntries(store)[1].tracks[0].title, 'Legacy track');
  await store.refresh('EG');
  await store.refresh('EG');
  assert.equal(calls, 1);
  const persisted = storage.getItem('musicy-chart-metadata-v2');
  assert.doesNotMatch(persisted, /private-audio/);
  const reopened = createChartFeedStore(load, { storage, now: () => now });
  const chart = chartEntries(reopened)[1];
  assert.equal(chart.providerId, 'fixture-list');
  assert.deepEqual(chartCoverSources(chart), [playlistImage, trackImage]);
  await reopened.refresh('EG');
  assert.equal(calls, 1);
});

test('optional feed work can be cancelled without cancelling a chart opened by the listener', async () => {
  const signals = [];
  const pending = [];
  const store = createChartFeedStore((path, signal) => new Promise(resolve => {
    signals.push(signal);
    pending.push(() => resolve(path.includes('explore') ? { trending: [], releases: [] } : { playlists: [] }));
  }));
  const optional = store.refresh('explore', { background: true });
  const explicit = store.refresh('EG');
  await Promise.resolve();
  store.cancel({ onlyBackground: true });
  assert.equal(signals[0].aborted, true);
  assert.equal(signals[1].aborted, false);
  pending.forEach(resolve => resolve());
  await Promise.all([optional, explicit]);
  assert.equal(store.get('explore').data, null);
  assert.deepEqual(store.get('EG').data, { playlists: [] });
});
