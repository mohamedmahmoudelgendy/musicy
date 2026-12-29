import assert from 'node:assert/strict';
import test from 'node:test';
import { createSearchSession } from '../app/search-session.js';

const tick = () => new Promise(resolve => setTimeout(resolve, 10));
const response = (title, id, sourceStates) => ({ artists: [{ title, id }], albums: [], songs: { tracks: [] }, sourceStates });
const searchHarness = () => {
  const calls = [];
  const results = [];
  const session = createSearchSession(result => results.push(result), () => 0, {
    loadCatalog: async () => undefined, debounceMs: 0, online: () => true, mode: () => 'normal',
    search(query, signal, intent, progress, options) {
      return new Promise(resolve => calls.push({ signal, options, resolve }));
    }
  });
  return { calls, results, session };
};

test('Submitting a Latin query replaces a still-running speculative search', async () => {
  const { calls, results, session } = searchHarness();
  try {
    session.start('Synthetic Performer', 'all', false);
    await tick();
    assert.equal(calls.length, 1);
    assert.equal(calls[0].options.submit, false);
    session.start('Synthetic Performer', 'all', true);
    await tick();
    assert.equal(calls.length, 2);
    assert.equal(calls[0].signal.aborted, true);
    assert.equal(calls[1].options.submit, true);
    calls[1].resolve(response('Synthetic Performer', 'explicit', { 'YouTube Music': 'ready', Albumaty: 'ready' }));
    calls[0].resolve(response('Synthetic Performer', 'obsolete', { 'YouTube Music': 'ready' }));
    await tick();
    assert.equal(results.at(-1).artists[0].id, 'explicit');
    assert.equal(results.at(-1).sourceStates.Albumaty, 'ready');
  } finally { session.stop(); }
});

test('A cached speculative response cannot satisfy its first explicit submit', async () => {
  const { calls, results, session } = searchHarness();
  try {
    session.start('Synthetic Performer', 'all', false);
    await tick();
    calls[0].resolve(response('Synthetic Performer', 'speculative', { 'YouTube Music': 'ready' }));
    await tick();
    assert.equal(results.at(-1).artists[0].id, 'speculative');
    session.start('Synthetic Performer', 'artist', true);
    await tick();
    assert.equal(calls.length, 2);
    assert.equal(results.at(-1).artists[0].id, 'speculative');
    assert.equal(results.at(-1).pending, true);
    calls[1].resolve(response('Synthetic Performer', 'explicit', { 'YouTube Music': 'ready', Albumaty: 'ready' }));
    await tick();
    session.start('Synthetic Performer', 'tracks', true);
    await tick();
    assert.equal(calls.length, 2);
    assert.equal(results.at(-1).sourceStates.Albumaty, 'ready');
  } finally { session.stop(); }
});
