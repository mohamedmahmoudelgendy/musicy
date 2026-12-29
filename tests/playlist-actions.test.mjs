import test from 'node:test';
import assert from 'node:assert/strict';
import { libraryTrackRows, moveLibraryTrack, nextPlaylistName, playlistOccurrences, removeLibraryTracks } from '../app/library-order.js';

test('duplicate recording rows edit independently, including references reused in older playlists', () => {
  const a = { id: 'a', title: 'A', album: 'C' };
  const b = { id: 'b', title: 'B', artist: 'Artist', album: 'First' };
  const original = playlistOccurrences([a,b,a,{ id: 'c', title: 'C', album: 'Last' }]);
  assert.equal(new Set(original.map(track => track.occurrenceId)).size, 4);
  const removed = removeLibraryTracks(original, new Set([original[2].occurrenceId]));
  assert.deepEqual(removed.map(track => track.id), ['a','b','c']);
  assert.deepEqual(libraryTrackRows(original, 'artist first').map(row => row.track.id), ['b']);
  const reordered = [...removed];
  moveLibraryTrack(reordered, 0, 2);
  assert.deepEqual(reordered.map(track => track.id), ['b','c','a']);
  assert.deepEqual(original.map(track => track.id), ['a','b','a','c']);
});

test('copy and rename can propose a new name while allowing the same playlist name', () => {
  const lists = [{ id: 'p', name: 'Queue' }, { id: 'q', name: 'Queue (2)' }];
  assert.equal(nextPlaylistName('queue', lists), 'queue (3)');
  assert.equal(nextPlaylistName('Queue', lists, 'p'), 'Queue');
});


test('offline save skips duplicate recordings, keeps partial success and retries only failed entries', async () => {
  const { offlineSaveEntries, runOfflineSave } = await import('../app/device.js');
  const rows = offlineSaveEntries([
    { id: 'yt-Fixture0001', title: 'One' },
    { id: 'yt-Fixture0001', title: 'One (duplicate occurrence)' },
    { id: 'yt-Fixture0002', title: 'Two' },
    { id: 'yt-Fixture0003', title: 'Three' }
  ]);
  const downloaded = [];
  const signal = new AbortController().signal;
  await runOfflineSave(rows, signal, undefined, async track => {
    downloaded.push(track.title);
    if (track.title === 'Two') throw new DOMException('Fixture quota', 'QuotaExceededError');
    return track.title === 'One' ? 'saved' : 'unavailable';
  });
  assert.deepEqual(downloaded, ['One', 'Two', 'Three']);
  assert.deepEqual(rows.map(entry => entry.status), ['saved', 'failed', 'unavailable']);
  assert.equal(rows[1].message, 'Not enough app storage.');
  await runOfflineSave(rows, signal, undefined, async track => {
    downloaded.push(track.title);
    return 'saved';
  });
  assert.deepEqual(downloaded, ['One', 'Two', 'Three', 'Two']);
  assert.deepEqual(rows.map(entry => entry.status), ['saved', 'saved', 'unavailable']);
});

test('cancelling an offline save preserves completed files and leaves interrupted entries pending', async () => {
  const { offlineSaveEntries, runOfflineSave } = await import('../app/device.js');
  const rows = offlineSaveEntries([1, 2, 3].map(id => ({ id, title: String(id) })));
  const controller = new AbortController();
  const downloaded = [];
  await runOfflineSave(rows, controller.signal, undefined, async (track, {signal}) => {
    downloaded.push(track.id);
    if (track.id === 2) controller.abort();
    signal.throwIfAborted();
    return 'saved';
  });
  assert.deepEqual(downloaded, [1, 2]);
  assert.deepEqual(rows.map(entry => entry.status), ['saved', 'pending', 'pending']);
});
