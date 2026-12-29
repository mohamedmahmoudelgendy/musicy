import assert from 'node:assert/strict';
import { searchCatalog } from '../app/catalog.js';

const original = globalThis.fetch;
const signal = new AbortController().signal;
try {
  let resolveGlobal;
  globalThis.fetch = async url => {
    if (String(url).startsWith('/api/global/')) return new Promise(resolve => { resolveGlobal = resolve; });
    return { ok: true, json: async () => ({ collections: { artists: [{title:'فنان'}] }, tracks: [] }) };
  };
  const partial = [];
  const pending = searchCatalog('فنان', signal, undefined, data => partial.push(data));
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(partial[0].artists[0].title, 'فنان');
  assert.equal(partial[0].sourceStates['YouTube Music'], 'loading');
  resolveGlobal({ok:false,status:503});
  const result = await pending;
  assert.equal(result.sourceStates['YouTube Music'], 'unavailable');
  assert.equal(result.sourceStates.Albumaty, 'ready');

  const urls = [];
  globalThis.fetch = async url => {
    urls.push(String(url));
    return {ok:true,json:async()=>String(url).startsWith('/api/global/')
      ? {artists:[{title:'Artist'}],albums:[],songs:{tracks:[]}} : {collections:{}, tracks:[]}};
  };
  const english = await searchCatalog('Artist', signal);
  assert.equal(english.artists.length,1);
  assert.equal(urls.length,2);
  assert.ok(urls[1].startsWith('/api/albumaty/search'));
  urls.length = 0;
  await searchCatalog('Artist', signal, undefined, undefined, { submit: false });
  assert.equal(urls.length, 1, 'speculative Latin typing does not query a second provider');
  assert.ok(urls[0].startsWith('/api/global/search'));

  let resolveAlbumaty;
  const originalQuery = 'Fixture Lantern في المساء';
  const calls = [];
  globalThis.fetch = async url => {
    calls.push(String(url));
    if (String(url).startsWith('/api/albumaty/')) return new Promise(resolve => { resolveAlbumaty = resolve; });
    return {ok:true,json:async()=>({artists:[],albums:[],songs:{tracks:[{id:'yt-fixture',title:'Fixture Lantern'}]},
      categoryStates:{songs:'ready',artists:'unavailable',albums:'ready'}})};
  };
  const progress = [];
  const mixed = searchCatalog(originalQuery, signal, {title:'Fixture Lantern',artist:{title:'في المساء'}}, data => progress.push(data));
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(new URL(calls[0], 'http://local').searchParams.get('q'), originalQuery);
  assert.equal(progress[0].songs.tracks[0].id, 'yt-fixture');
  assert.equal(progress[0].sourceStates.Albumaty, 'loading');
  resolveAlbumaty({ok:true,json:async()=>({collections:{artists:[],albums:[]},tracks:[{id:'1',title:'عنوان تجريبي'}]})});
  const mixedResult = await mixed;
  assert.deepEqual(mixedResult.songs.tracks.map(track => track.id), ['yt-fixture','albumaty-1']);
  assert.equal(mixedResult.sourceStates['YouTube Music'], 'partial');
  assert.equal(mixedResult.categoryStates['YouTube Music'].artists, 'unavailable');
  console.log('Independent source delivery in both orders, category failures, English routing, and unchanged mixed queries passed.');
} finally { globalThis.fetch = original; }
