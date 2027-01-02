// Controlled response-size comparison against the local committed baseline.
// No provider requests are made. Counts are HTTP API calls, not upstream calls.
import { execFileSync } from 'node:child_process';
import { writeFile, unlink } from 'node:fs/promises';
import { searchCatalog } from '../app/catalog.js';
import { createSearchSession } from '../app/search-session.js';

const temporary = new URL('../app/.metadata-baseline-qa.mjs', import.meta.url);
const originalFetch = globalThis.fetch;
const artist = { id: 'yt-UC' + 'a'.repeat(22), title: 'Ramy Sabry', aliases: ['رامي صبري'] };
const track = { id: 'yt-abcdefghijk', title: 'Fixture song', artist: artist.title };
let calls = [];
let created = false;
globalThis.fetch = async url => {
  const path = String(url);
  const data = path.includes('/albumaty/')
    ? { collections: { artists: [], albums: [] }, tracks: [] }
    : { artists: [artist], albums: [], songs: { tracks: [track] } };
  calls.push({ path: path.split('?')[0], bytes: Buffer.byteLength(JSON.stringify(data)) });
  return { ok: true, json: async () => data };
};
try {
  const baseline = execFileSync('git', ['show', 'ab2ffa6:app/catalog.js'], { encoding: 'utf8' });
  await writeFile(temporary, baseline, { flag: 'wx' });
  created = true;
  const old = await import(temporary.href);
  const signal = new AbortController().signal;
  for (const query of ['رامي صبري', 'Fixture song']) {
    calls = [];
    await old.searchCatalog(query, signal, undefined, () => {});
    const before = calls;
    calls = [];
    await searchCatalog(query, signal);
    const online = calls;
    calls = [];
    let finish;
    const done = new Promise(resolve => { finish = resolve; });
    const session = createSearchSession(() => finish(), () => 0, {
      loadCatalog: async () => ({
        find: () => ({ artists: query === 'رامي صبري' ? [artist] : [],
          tracks: query === 'Fixture song' ? [track] : [], bestArtist: query === 'رامي صبري' ? artist : null,
          bestTrack: query === 'Fixture song' ? track : null, matchedArtist: query === 'رامي صبري',
          matchedTrack: query === 'Fixture song' }),
        albumsMatching: () => [], intent: () => undefined, merge: x => x
      }),
      mode: () => 'normal', online: () => true
    });
    session.start(query, 'all', true);
    await done;
    session.stop();
    const summarize = rows => ({ requests: rows.length, responseBytes: rows.reduce((n, row) => n + row.bytes, 0) });
    console.log(JSON.stringify({ query, baseline: summarize(before), newOnline: summarize(online), localHit: summarize(calls) }));
  }
} finally {
  globalThis.fetch = originalFetch;
  if (created) await unlink(temporary).catch(() => {});
}
