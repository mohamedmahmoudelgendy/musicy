import assert from 'node:assert/strict';
import test from 'node:test';
import { createSearchSession } from '../app/search-session.js';

const tick = () => new Promise(resolve => setTimeout(resolve, 10));
const empty = () => ({ artists: [], tracks: [], albums: [], bestArtist: null, bestTrack: null });
test('Local exact matches avoid network even on submit; an artist alone does not cover a song query', async () => {
  const calls = [], results = [];
  const catalog = {
    find(query) {
      if (query === 'Ramy Sabry') return { ...empty(), artists: [{title: query}], bestArtist: {title: query}, matchedArtist: true };
      return { ...empty(), artists: [{title:'Ramy Sabry'}], matchedArtist: false, matchedTrack: false };
    },
    albumsMatching: () => [], intent: () => undefined, merge: result => result
  };
  const session = createSearchSession(result => results.push(result), () => 0, {
    loadCatalog: async () => catalog, mode: () => 'normal', online: () => true, debounceMs: 1,
    search: async query => { calls.push(query); return { artists: [], albums: [], songs: { tracks: [] } }; }
  });
  session.start('Ramy Sabry', 'all', true); await tick();
  assert.equal(calls.length, 0);
  session.start('Ramy Sabry missing song', 'tracks', true); await tick();
  assert.deepEqual(calls, ['Ramy Sabry missing song']);
  session.stop();
});
test('Offline mode and cancelled searches never issue or display stale network results', async () => {
  let mode = 'offline', pending;
  const calls = [], results = [];
  const session = createSearchSession(result => results.push(result), () => 0, {
    loadCatalog: async () => ({ find: empty, albumsMatching: () => [], intent: () => null, merge: x => x }),
    mode: () => mode, online: () => true,
    search: (query, signal) => { calls.push(signal); return new Promise(resolve => { pending = resolve; }); }
  });
  session.start('Offline', 'all', true); await tick(); assert.equal(calls.length, 0);
  mode = 'normal'; session.start('Online', 'all', true); await tick();
  assert.equal(calls.length, 1); session.stop(); assert.ok(calls[0].aborted);
  pending({ artists: [{ title: 'Stale' }], albums: [], songs: { tracks: [] } }); await tick();
  assert.ok(!results.some(result => result.artists.some(artist => artist.title === 'Stale')));
});
