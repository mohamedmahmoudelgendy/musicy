import test from 'node:test';
import assert from 'node:assert/strict';
import { collectionEntries, makeQueueEntry, toggleCollectionPlayback } from '../app/playback-queue.js';
import { createChartFeedStore } from '../app/chart-feed.js';
import { matchesSmartAudio, SMART_AGE } from '../app/smart-cache.js';
import { recordingFileMatchKey } from '../app/recording-match.js';
const track = { id: 'yt-QATestOne01', title: 'QA', artist: 'Test', duration: 20, sourceType: 'ytmusic' };

test('one-track collections keep the same occurrence on pause and resume', () => {
  const [entry] = collectionEntries('library:liked', [track]).map(makeQueueEntry);
  const player = { snapshot: entry, togglePlayPause() { this.paused = !this.paused; } };
  const toggle = () => toggleCollectionPlayback(player, 'playlistOrigin', 'library:liked', () => assert.fail('restart'));
  toggle(); assert.equal(player.paused, true);
  toggle(); assert.equal(player.paused, false);
  assert.notEqual(collectionEntries('other', [track])[0].playlistOrigin.id, entry.playlistOrigin.id);
});

test('manual refresh requests a new origin read even within cache TTL', async () => {
  const calls = [];
  const store = createChartFeedStore(async (path, signal, force) => {
    calls.push(force);
    return { releases: [], trending: [] };
  });
  await store.refresh('explore');
  await store.refresh('explore');
  await store.refresh('explore', { force: true });
  assert.deepEqual(calls, [false, true]);
});

test('smart imports require a matching file and expire after a week', () => {
  const blob = new Blob(['sample'], { type: 'audio/wav' });
  const now = Date.now();
  const file = { id:'recording:yt:QATestOne01', provenance:'smart-import', importedId:'recording:device-test',
    size:blob.size, blob, temporary:true, matchKey:recordingFileMatchKey(track), duration:20, variant:'',
    cachedAt:now, expiresAt:now + SMART_AGE };
  assert.ok(matchesSmartAudio(file, track));
  assert.equal(matchesSmartAudio(file, {...track, artist:'Different'}), false);
  assert.equal(matchesSmartAudio({...file, cachedAt:now - SMART_AGE, expiresAt:now}, track), false);
});
