import assert from 'node:assert/strict';
import test from 'node:test';
import { searchCatalog } from '../app/catalog.js';
import { allowsNetworkRequest, setNetworkMode } from '../app/network-policy.js';

test('Offline mode permits only the same-origin local metadata endpoint', () => {
  setNetworkMode('offline');
  try {
    assert.equal(allowsNetworkRequest('/api/catalog/metadata', 'http://127.0.0.1:41735/'), true);
    assert.equal(allowsNetworkRequest('/api/global/search?q=test', 'http://127.0.0.1:41735/'), false);
    assert.equal(allowsNetworkRequest('https://example.org/api/catalog/metadata', 'http://127.0.0.1:41735/'), false);
  } finally { setNetworkMode('normal'); }
});

test('Metadata search uses only YouTube Music and preserves the query', async () => {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async url => {
    calls.push(String(url));
    return { ok: true, json: async () => ({ artists: [], albums: [], songs: { tracks: [] },
      categoryStates: { artists: 'ready', songs: 'unavailable' } }) };
  };
  try {
    const result = await searchCatalog('رامي صبري Ramy Sabry', new AbortController().signal);
    assert.equal(calls.length, 1);
    const url = new URL(calls[0], 'http://localhost');
    assert.equal(url.pathname, '/api/global/search');
    assert.equal(url.searchParams.get('q'), 'رامي صبري Ramy Sabry');
    assert.equal(result.sourceStates['YouTube Music'], 'partial');
    assert.equal(result.sourceStates.Albumaty, undefined);
  } finally { globalThis.fetch = original; }
});
