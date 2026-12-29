import test from 'node:test';
import assert from 'node:assert/strict';
import { chartLocalCandidates, resolveChartRows, chartPlayableSelection, chartQueueEntries, loadChartLocalReference, isChartReference } from '../app/chart-actions.js';
import { isCatalogTrack } from '../app/catalog.js';
import { makeQueueEntry } from '../app/playback-queue.js';

const row = {id:'yt-AbCdEfGhI01',title:'Example Song',artist:'Example Artist',duration:180,album:'Example Album'};
const make = (id,extra = {}) => ({id:'device-'+id,recordingId:'recording:device-'+id,sourceType:'device',title:row.title,artist:row.artist,duration:180,album:row.album,...extra});
test('only imported local matching recording, not provider IDs, remixes, covers or wrong durations', () => {
  const valid = make('1');
  assert.deepEqual(chartLocalCandidates(row,[valid, make('2',{title:row.title+' remix'}),make('3',{artist:'Different'}),make('4',{duration:115}),make('5',{sourceType:'ytmusic'}),make('6',{album:'Live'}),make('7',{recordingId:'invalid'})]),[valid]);
});
test('resolves in chart order using one local read, retains duplicates and refuses ambiguity', async () => {
  let reads=0;
  const t1=make('1'), t2=make('2',{title:'Another song'}), t3=make('3',{title:'Ambiguous'}), t4=make('4',{title:'Ambiguous'});
  const rows=[row,{...row,title:'missing'},{...row,title:'Another song'},row,{...row,title:'Ambiguous'}];
  const result=await resolveChartRows(rows,async()=>{reads++;return {tracks:[t1,t2,t3,t4]};});
  assert.equal(reads,1);
  assert.equal(result[4].track,null);
  assert.equal(result[4].candidates.length,2);
  assert.deepEqual(chartPlayableSelection(result,2),{tracks:[t1,t2,t1],startIndex:1,skipped:2});
  assert.deepEqual(chartPlayableSelection(result,4,t4),{tracks:[t1,t2,t1,t4],startIndex:3,skipped:1});
});
test('cancellation suppresses stale local resolution', async () => {
  const controller=new AbortController();
  let release;
  const work=resolveChartRows([row],()=>new Promise(resolve=>release=resolve),{signal:controller.signal});
  controller.abort(); release({tracks:[make('1')]});
  await assert.rejects(work,{name:'AbortError'});
});

test('chart queue preserves all metadata occurrences and reads only selected local audio', async () => {
  const localRow={...row,id:''};
  const chart={id:'fixture',tracks:[localRow,{...localRow,title:'Missing'},localRow,{...localRow,title:'Example Song remix'}]};
  const entries=chartQueueEntries(chart);
  assert.equal(entries.length,4);
  assert.equal(new Set(entries.map(e=>e.id)).size,4);
  assert.deepEqual(chartQueueEntries(chart),entries);
  assert.ok(entries.every(isChartReference));
  let reads=0, files=0;
  const valid=make('local');
  const read=async()=>{reads++;return {tracks:[valid]};};
  const load=async id=>{files++;assert.equal(id,valid.recordingId);return {local:true,blob:new Blob(['test fixture'])};};
  assert.equal(reads,0); assert.equal(files,0);
  const a=await loadChartLocalReference(entries[0],read,load,new AbortController().signal);
  assert.equal(a.matchedTrack.id,valid.id); assert.equal(reads,1); assert.equal(files,1);
  await assert.rejects(loadChartLocalReference(entries[1],read,load),{name:'RecordingUnavailableError'});
  await assert.rejects(loadChartLocalReference(entries[3],read,load),{name:'RecordingUnavailableError'});
  assert.equal(files,1);
  const aborted=new AbortController(); aborted.abort();
  await assert.rejects(loadChartLocalReference(entries[2],read,load,aborted.signal),{name:'AbortError'});
  assert.equal(files,1);
});

test('chart video IDs become catalog tracks and survive queue serialization', () => {
  const entries=chartQueueEntries({id:'trending-now',tracks:[row,row,{...row,id:'unavailable-1'}]});
  assert.equal(entries[0].id,'yt-AbCdEfGhI01');
  assert.equal(entries[0].sourceType,'ytmusic');
  assert.equal(entries[0].recordingId,'recording:yt:AbCdEfGhI01');
  assert.ok(entries.every(isCatalogTrack));
  assert.notEqual(makeQueueEntry(entries[0]).uid,makeQueueEntry(entries[1]).uid);
  assert.equal(makeQueueEntry(entries[0]).sourceType,'ytmusic');
  assert.ok(isChartReference(entries[2]));
});
