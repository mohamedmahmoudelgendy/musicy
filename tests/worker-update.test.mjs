import assert from 'node:assert/strict';
import { readFile, access } from 'node:fs/promises';
import { test } from 'node:test';
import vm from 'node:vm';

const base = 'http://localhost:41735/';
const body = await readFile(new URL('../app/sw.js', import.meta.url), 'utf8');
const activeCache = /^const CACHE_NAME = '([^']+)'/m.exec(body)[1];
const previousCaches = ['alpha-music-v19-preview.10', 'alpha-music-v19-preview.11', 'alpha-music-v19-preview.12'];

function setup({ rejectInstall = false } = {}) {
  const handlers = new Map();
  const preload = [];
  const deleted = [];
  const cache = {
    addAll: async requests => {
      if (rejectInstall) throw new Error('Missing shell entry');
      preload.push(...requests);
    },
    match: async request => request.url === base + 'app.js' ? 'active version' : undefined
  };
  let network = 0;
  let skip = 0;
  let claims = 0;
  vm.runInNewContext(body, {
    Request, URL,
    self: {
      location: new URL(base),
      addEventListener: (kind, listener) => handlers.set(kind, listener),
      skipWaiting: () => { skip++; },
      clients: { claim: () => { claims++; } }
    },
    caches: {
      open: async () => cache,
      keys: async () => [...previousCaches, activeCache, 'unrelated'],
      delete: async name => { deleted.push(name); }
    },
    fetch: async () => { network++; return 'network version'; }
  });

  return {
    preload, deleted,
    counters: () => ({ network, skip, claims }),
    lifecycle(kind) {
      let work;
      handlers.get(kind)({ waitUntil: promise => { work = promise; } });
      return work;
    },
    fetch(path, options) {
      let response;
      handlers.get('fetch')({ request: new Request(new URL(path, base), options),
        respondWith: promise => { response = promise; } });
      return response;
    }
  };
}

test('install caches the complete bundle, waits for tabs to close, and keeps shell assets consistent', async () => {
  const sw = setup();
  await sw.lifecycle('install');
  assert.ok(sw.preload.length > 65);
  for (const asset of ['playback-diagnostics.js', 'playback-source.js', 'recording-metadata.js', 'search-history.js']) {
    assert.ok(sw.preload.some(request => request.url === base + asset));
  }
  for (const request of sw.preload) {
    assert.equal(request.cache, 'reload');
    const path = new URL(request.url).pathname;
    await access(new URL('../app' + (path === '/' ? '/index.html' : path), import.meta.url));
  }
  assert.deepEqual(sw.counters(), { network: 0, skip: 0, claims: 0 });
  assert.equal(await sw.fetch('app.js'), 'active version');
  assert.equal(await sw.fetch('styles.css'), 'network version');
  assert.equal(sw.fetch('api/global/explore'), undefined);
  assert.equal(sw.fetch('app.js?token=private'), undefined);
  assert.equal(sw.fetch('app.js', { method: 'POST' }), undefined);
  assert.equal(sw.fetch('sqlite3.wasm', { headers: { Range: 'bytes=0-3' } }), undefined);
  assert.equal(sw.fetch('https://example.org/app.js'), undefined);
  await sw.lifecycle('activate');
  assert.deepEqual(sw.deleted, previousCaches);
});

test('an incomplete shell does not activate or delete the previous version', async () => {
  const sw = setup({ rejectInstall: true });
  await assert.rejects(sw.lifecycle('install'), /Missing shell entry/);
  assert.deepEqual(sw.deleted, []);
  assert.deepEqual(sw.counters(), { network: 0, skip: 0, claims: 0 });
});
