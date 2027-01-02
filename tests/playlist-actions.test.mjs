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
