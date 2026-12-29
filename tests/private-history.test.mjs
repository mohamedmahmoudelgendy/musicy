import test from 'node:test';
import assert from 'node:assert/strict';
import { privateHistoryEnabled, privateHistoryRevision, setPrivateHistory } from '../app/storage.js';
import { createSearchHistory } from '../app/search-history.js';

test('private mode fails closed when storage is unavailable', () => {
  assert.equal(privateHistoryEnabled({ getItem() { throw Error('Storage restricted'); } }), true);
  assert.equal(setPrivateHistory(false, { setItem() { throw Error('Quota'); } }), false);
});

test('pending history decisions observe a change even after privacy is switched off again', () => {
  const values = new Map();
  const storage = { getItem: key => values.get(key), setItem(key, value) { values.set(key,value); } };
  const previous = privateHistoryRevision();
  assert.equal(privateHistoryEnabled(storage), false);
  assert.equal(setPrivateHistory(true, storage), true);
  assert.equal(privateHistoryEnabled(storage), true);
  assert.equal(setPrivateHistory(false, storage), true);
  assert.equal(privateHistoryEnabled(storage), false);
  assert.notEqual(privateHistoryRevision(), previous);
});

test('private search actions leave existing history available to remove', () => {
  const entries = new Map();
  const storage = { getItem: key => entries.get(key), setItem: (key, value) => entries.set(key, value) };
  let privateMode = false;
  const history = createSearchHistory({ storage, isPrivate: () => privateMode });
  history.confirmQuery('Fixture search');
  const [previous] = history.items();
  privateMode = true;
  history.confirmQuery('Private query');
  history.select('album', { id: 'private-album', title: 'Private album' });
  history.reopen(previous);
  assert.deepEqual(history.items(), [previous]);
  assert.equal(history.remove(previous), true);
  assert.deepEqual(history.items(), []);
});
