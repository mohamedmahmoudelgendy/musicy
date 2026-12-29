import test from 'node:test';
import assert from 'node:assert/strict';
import { createLibraryBackup, planLibraryRestore, readLibraryBackup } from '../app/library-backup.js';
import { loadSavedAppState, reconcileDeviceTracks, saveAppState } from '../app/storage.js';

const track = (id, properties = {}) => ({
  id: 'albumaty-' + id, sourceType: 'albumaty', title: 'Track ' + id, ...properties
});
const local = (title = 'Local original', properties = {}) => ({
  id: 'device-local-fixture', sourceType: 'device', recordingId: 'recording:device-local-fixture',
  title, artist: 'Test artist', album: 'Fixture album', ...properties
});
const library = (properties = {}) => ({
  likedTracks: [], playlists: [], queue: [], recentTracks: [], currentIndex: -1,
  volume: 0.5, muted: false, repeatMode: 'off', ...properties
});
const playlist = (id, tracks, name = id) => ({ id, name, tracks });

test('metadata v2 round trip omits blobs and playback URLs and requires settings opt-in', () => {
  const sample = track(1, {
    sourceUrl: 'https://example.test/audio', artworkUrl: 'data:image/jpeg;base64,unused',
    blob: new Blob(['test']), metadataSources: ['Albumaty'], playable: false
  });
  const json = createLibraryBackup(library({ likedTracks: [sample], volume: 0.3, muted: true, repeatMode: 'all' }));
  assert.match(json, /musicy-library-v2/);
  assert.doesNotMatch(json, /sourceUrl|artworkUrl|blob|example.test/);
  const backup = readLibraryBackup(json);
  assert.equal(backup.likes[0].playable, false);
  assert.deepEqual(backup.likes[0].metadataSources, ['Albumaty']);
  assert.equal(planLibraryRestore(library(), backup, []).changes.volume, undefined);
  assert.equal(planLibraryRestore(library(), backup, [], true).changes.volume, 0.3);
});

test('v1 metadata remains restorable and uses the actual local copy', () => {
  const legacy = local('Untrusted local title', { recordingId: 'recording:albumaty-2' });
  const backup = readLibraryBackup(JSON.stringify({
    format: 'musicy-library-v1', likes: [legacy], playlists: [playlist('p', [legacy])]
  }));
  assert.equal(backup.settings, undefined);
  assert.equal(backup.likes[0].recordingId, undefined);
  const skipped = planLibraryRestore(library({ likedTracks: [legacy] }), backup, []);
  assert.equal(skipped.summary.missingFiles, 1);
  assert.deepEqual(skipped.changes.playlists[0].tracks, []);
  const restored = planLibraryRestore(library(), backup, [local('Current local title')]);
  assert.equal(restored.changes.likedTracks[0].title, 'Current local title');
  assert.equal(restored.changes.playlists[0].tracks[0].recordingId, 'recording:device-local-fixture');
});

test('preview is read-only and repeated restores preserve both existing order and saved repeats', () => {
  const one = track(1), two = track(2), three = track(3);
  const original = library({ likedTracks: [three, one], playlists: [playlist('p', [three, one], 'Current name')] });
  const imported = library({ likedTracks: [one, two, two], playlists: [
    playlist('p', [one, two, one], 'Backup name'), playlist('new', [two, one, two])
  ] });
  const backup = readLibraryBackup(createLibraryBackup(imported));
  const plan = planLibraryRestore(original, backup, []);
  assert.deepEqual(plan.summary, { likes: 1, playlists: 1, existingPlaylists: 1, playlistTracks: 5, missingFiles: 0, duplicates: 3, conflicts: 1 });
  assert.deepEqual(original.playlists[0].tracks, [three, one]);
  assert.deepEqual(original.likedTracks, [three, one]);
  assert.equal(plan.changes.playlists[0].name, 'Current name');
  assert.deepEqual(plan.changes.playlists[0].tracks, [three, one, two, one]);
  assert.deepEqual(plan.changes.playlists[1].tracks, [two, one, two]);
  const second = planLibraryRestore({ ...original, ...plan.changes }, backup, []);
  assert.equal(second.summary.likes + second.summary.playlists + second.summary.playlistTracks, 0);
  assert.deepEqual(second.changes, plan.changes);
});

test('a supported version with a bad nested record is rejected in full', () => {
  for (const data of [
    { format: 'musicy-library-v8', likes: [], playlists: [] },
    { format: 'musicy-library-v1', likes: [track(1)], playlists: [playlist('p', [{ id: 9 }])] },
    { format: 'musicy-library-v1', likes: [], playlists: [playlist('p', []), playlist('p', [])] },
    { format: 'musicy-library-v2', likes: [], playlists: [], settings: { volume: 7 } }
  ]) {
    assert.throws(() => readLibraryBackup(JSON.stringify(data)), /Musicy library|invalid library data/);
  }
  assert.throws(() => readLibraryBackup('{'), /valid JSON/);
  assert.throws(() => readLibraryBackup('é'.repeat(3 * 1024 * 1024)), /5 MB/);
});

test('device reconciliation updates present references and removes every deleted occurrence', () => {
  const one = track(1);
  const active = local('Before', { uid: 'queue-local' });
  const old = library({
    queue: [local(), one, active], currentIndex: 2, likedTracks: [local(), one],
    playlists: [playlist('p', [local(), one, local()])], recentTracks: [local(), one]
  });
  const edited = reconcileDeviceTracks(old, [local('After', { artworkUrl: 'data:image/jpeg;base64,test' })], []);
  assert.equal(edited.queue[2], active);
  assert.equal(edited.queue[2].uid, 'queue-local');
  assert.equal(edited.likedTracks[0].title, 'After');
  assert.equal(edited.playlists[0].tracks[2].title, 'After');
  assert.equal(edited.recentTracks[0].artworkUrl, 'data:image/jpeg;base64,test');
  const removed = reconcileDeviceTracks(old, [], [active.id]);
  assert.deepEqual(removed.queue, [one]);
  assert.equal(removed.currentIndex, -1);
  assert.deepEqual(removed.likedTracks, [one]);
  assert.deepEqual(removed.playlists[0].tracks, [one]);
  assert.deepEqual(removed.recentTracks, [one]);
  assert.equal(reconcileDeviceTracks({ ...old, currentIndex: 1 }, [], [active.id]).currentIndex, 0);
});

test('large artwork is excluded from saved state, and a failed main write keeps the previous state', () => {
  const contents = new Map();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  let full = false;
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: key => contents.get(key) || null,
    setItem(key, value) {
      if (full) throw new DOMException('Quota exceeded', 'QuotaExceededError');
      contents.set(key, value);
    },
    removeItem(key) { contents.delete(key); }
  } });
  try {
    const file = local('Saved', { artworkUrl: 'data:image/jpeg;base64,test', uid: 'queue-local' });
    assert.equal(saveAppState(library({ queue: [file], currentIndex: 0, lastPosition: 8, likedTracks: [file] })), true);
    assert.equal(loadSavedAppState().lastPosition, 8);
    assert.equal(loadSavedAppState().queue[0].artworkUrl, undefined);
    assert.equal(loadSavedAppState().likedTracks[0].title, 'Saved');
    full = true;
    assert.equal(saveAppState(library({ likedTracks: [track(1)] })), false);
    assert.equal(loadSavedAppState().likedTracks[0].title, 'Saved');
  } finally {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else delete globalThis.localStorage;
  }
});
