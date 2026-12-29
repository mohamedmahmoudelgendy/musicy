import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {createChartFeedStore,chartEntries,feedMessage} from '../app/chart-feed.js';
import { chartQueueEntries } from '../app/chart-actions.js';
const { catalogTrack, legacyTrack, chartTitles } = JSON.parse(await readFile(new URL('./fixtures/chart_metadata.json', import.meta.url), 'utf8'));
let current=1000, failure=false, calls=0;
const memory=new Map(); const storage={getItem:k=>memory.get(k),setItem:(k,v)=>memory.set(k,v)};
const fixture = [{ ...catalogTrack, streamUrl: 'not-a-real-url' }];
const load=async path=>{calls++; if(failure)throw Error('fixture unavailable'); return path.includes('explore')?{trending:fixture,releases:[]}:{playlists:[{title:chartTitles[path.slice(-2)],tracks:fixture}]};};
const store=createChartFeedStore(load,{now:()=>current,storage});
assert.equal(chartEntries(store).length,3); const first=store.refresh('explore'); assert.equal(first,store.refresh('explore')); await first; await Promise.all([store.refresh('EG'),store.refresh('ZZ')]);
assert.equal(calls,3); assert.ok(chartEntries(store).every(chart=>chart.tracks.length===1)); assert.ok(chartEntries(store).every(chart=>!('streamUrl' in chart.tracks[0])));
const reloaded=createChartFeedStore(load,{now:()=>current,storage}); assert.ok(chartEntries(reloaded).every(chart=>chart.tracks.length===1)); await reloaded.refresh('EG'); assert.equal(calls,3);
failure=true; await reloaded.refresh('EG',{force:true}); assert.equal(reloaded.get('EG').error,true); assert.equal(chartEntries(reloaded)[1].tracks.length,1); assert.match(feedMessage(reloaded.get('EG'),1,false,current),/previous/i);
for (const chart of chartEntries(reloaded)) {
  const [track, duplicate, legacy] = chartQueueEntries({ ...chart, tracks: [chart.tracks[0], catalogTrack, legacyTrack] });
  assert.equal(track.recordingId, catalogTrack.recordingId);
  assert.equal(track.artistId, catalogTrack.artistId);
  assert.equal(track.duration, catalogTrack.duration);
  assert.equal(track.recordingId, duplicate.recordingId);
  assert.notDeepEqual(track.chartOrigin, duplicate.chartOrigin);
  assert.equal(legacy.sourceType, 'chart-local');
  assert.equal(legacy.duration, null);
  assert.equal(legacy.recordingId, undefined);
}
console.log('Chart fixture: named tiles, in-flight deduplication, offline persisted metadata, stale/error fallback, no audio URLs.');
