import test from 'node:test';
import assert from 'node:assert/strict';
import { Playback } from '../app/playback.js';
import { makeQueueEntry, matchesPlaylistOccurrence, toggleCollectionPlayback } from '../app/playback-queue.js';
import { playlistQueueEntries } from '../app/library-order.js';
import { saveAppState, loadSavedAppState } from '../app/storage.js';

const local = title => ({ id: 'device-' + title, sourceType: 'device', title, artist: 'Fixture', duration: 240 });
const remote = { id:'yt-abcdefghijk', sourceType:'ytmusic', title:'Metadata only' };
const wait = () => new Promise(resolve => setImmediate(resolve));

function fixture(queue = [], currentIndex = -1) {
  const state = { queue, currentIndex, shuffleOrder:null, repeatMode:'off', volume:1, muted:false,
    likedTracks:[], playlists:[], recentTracks:[] };
  const audio = {
    src:'', currentTime:0, duration:240, paused:true, readyState:0,
    pause(){ this.paused=true; }, load(){}, removeAttribute(key){ if(key==='src') this.src=''; },
    async play(){ this.paused=false; }, addEventListener(){}, removeEventListener(){}
  };
  const loads = [];
  const view = new Proxy({}, { get:()=>()=>{} });
  const player = new Playback({ state,audio,view,onQueueChanged:()=>{},persist:()=>{},onPlayed:()=>{},
    loadTrack:async track=>{ loads.push(track.id); assert.equal(track.sourceType,'device');
      return {blob:new Blob([new Uint8Array([0])]),local:true}; }
  });
  return {state,audio,player,loads};
}

test('shared shuffle toggles upcoming order without restarting the selected occurrence and respects edits', () => {
  const tracks = ['a','b','c','d','e'].map(local);
  const original = tracks.map(makeQueueEntry);
  const {state,audio,player,loads} = fixture([...original],1);
  audio.currentTime=37; audio.src='mock:current'; audio.paused=false;
  const selected=state.queue[1].uid;
  player.toggleListShuffle(tracks);
  assert.equal(player.shuffleActive,true);
  assert.deepEqual(state.queue.slice(0,2),original.slice(0,2));
  assert.equal(state.queue[state.currentIndex].uid,selected);
  assert.equal(audio.currentTime,37);
  assert.equal(audio.src,'mock:current');
  assert.deepEqual(loads,[]);
  player.enqueueNext(local('next'));
  player.enqueueTrack(local('append'));
  const removed=state.queue.findIndex(track=>track.id==='device-c');
  player.removeQueueItem(removed);
  player.toggleListShuffle(tracks);
  assert.equal(player.shuffleActive,false);
  assert.equal(state.queue[state.currentIndex].uid,selected);
  assert.deepEqual(state.queue.slice(2).map(t=>t.id), ['device-next','device-d','device-e','device-append']);
  assert.equal(audio.currentTime,37);
});

test('starting another local collection creates a shared shuffle; Play all remains ordered and selected index is exact',async()=>{
  const tracks=['x','y','z'].map(local);
  const {state,player,loads}=fixture();
  player.toggleListShuffle([...tracks,remote]);
  await wait();
  assert.equal(player.shuffleActive,true);
  assert.equal(state.queue.length,3);
  assert.equal(loads.length,1);
  assert.deepEqual(new Set(state.queue.map(t=>t.id)),new Set(tracks.map(t=>t.id)));
  player.playTrackList(tracks,true);
  await wait();
  assert.equal(player.shuffleActive,false);
  assert.deepEqual(state.queue.map(t=>t.id),tracks.map(t=>t.id));
  assert.equal(state.currentIndex,0);
  player.playTrackList([remote,...tracks],true,2);
  await wait();
  assert.deepEqual(state.queue.map(t=>t.id),tracks.map(t=>t.id));
  assert.equal(state.currentIndex,1);
  assert.equal(loads.at(-1),'device-y');
  player.playTrackList([remote,...tracks],true,0);
  assert.equal(state.queue[state.currentIndex].id,'device-y');
  player.clearQueue();
});

test('shuffle restore keeps saved order and active state when only one occurrence remains; no remote list playback',()=>{
  const {state,player,loads}=fixture(['a','b','c'].map(local).map(makeQueueEntry),0);
  player.shuffleQueue();
  const savedUid=state.queue[0].uid;
  player.removeQueueItem(1);
  player.removeQueueItem(1);
  assert.equal(player.shuffleActive,true);
  const memory=new Map();
  const prev=globalThis.localStorage;
  globalThis.localStorage={ getItem:k=>memory.get(k)??null,setItem:(k,v)=>memory.set(k,String(v)),removeItem:k=>memory.delete(k) };
  try {
    assert.equal(saveAppState({...state,lastPosition:23}),true);
    const restored=loadSavedAppState();
    assert.equal(restored.lastPosition,23);
    assert.deepEqual(restored.shuffleOrder,[savedUid]);
    const restoredPlayer=fixture(restored.queue,restored.currentIndex);
    restoredPlayer.state.shuffleOrder=restored.shuffleOrder;
    restoredPlayer.player.restoreSelection(restored.lastPosition);
    assert.equal(restoredPlayer.player.shuffleActive,true);
    restoredPlayer.player.shuffleQueue();
    assert.equal(restoredPlayer.player.shuffleActive,false);
    restoredPlayer.player.toggleListShuffle([remote,{...remote,id:'yt-12345678901'}]);
    assert.deepEqual(restoredPlayer.loads,[]);
    assert.equal(restoredPlayer.state.queue[0].uid,savedUid);
  } finally { globalThis.localStorage=prev; }
  assert.deepEqual(loads,[]);
});

test('playlist transport preserves the selected duplicate, position and shuffle until another list starts', async () => {
  const tracks = [local('a'), local('b'), local('a'), local('c'), local('d')];
  const lists = ['first', 'second'].map(id => ({
    id, tracks: playlistQueueEntries({ id, tracks })
  }));
  const { state, audio, player, loads } = fixture();
  const play = ({ id, tracks }) =>
    toggleCollectionPlayback(player, 'playlistOrigin', id, () => player.queueTrackList(tracks));

  play(lists[0]);
  play(lists[0]);
  await wait();
  assert.equal(loads.length, 1);
  assert.equal(player.snapshot.playlistOrigin.id, 'first');
  await player.loadAndPlayIndex(2);
  assert.equal(matchesPlaylistOccurrence(player.snapshot, lists[0].tracks[2].playlistOrigin), true);
  assert.equal(matchesPlaylistOccurrence(player.snapshot, lists[0].tracks[0].playlistOrigin), false);
  player.shuffleQueue();
  assert.equal(player.shuffleActive, true);
  audio.currentTime = 31;
  const uid = player.snapshot.uid;
  const queue = state.queue;
  const shuffleOrder = state.shuffleOrder;
  play(lists[0]);
  assert.equal(player.snapshot.playing, false);
  play(lists[0]);
  await wait();
  assert.equal(player.snapshot.playing, true);
  assert.equal(player.snapshot.position, 31);
  assert.equal(player.snapshot.uid, uid);
  assert.equal(state.queue, queue);
  assert.deepEqual(state.shuffleOrder, shuffleOrder);
  assert.equal(loads.length, 2);

  play(lists[1]);
  await wait();
  assert.equal(player.snapshot.playlistOrigin.id, 'second');
  assert.equal(player.snapshot.playing, true);
  assert.notEqual(player.snapshot.uid, uid);
  assert.equal(loads.length, 3);
  player.clearQueue();
});

test('cannot enable shuffle with fewer than two upcoming occurrences',()=>{
  const tracks=['a','b','c'].map(local);
  for (const index of [1,2]) {
    const {state,audio,player,loads}=fixture(tracks.map(makeQueueEntry),index);
    const before=state.queue.map(t=>t.uid);
    audio.currentTime=17;
    assert.equal(player.canShuffleUpcoming,false);
    player.shuffleQueue();
    player.toggleListShuffle(tracks);
    assert.equal(player.shuffleActive,false);
    assert.deepEqual(state.queue.map(t=>t.uid),before);
    assert.equal(audio.currentTime,17);
    assert.deepEqual(loads,[]);
  }
});


test('Add next inserts a remote chart occurrence after the current track without loading audio', () => {
  const tracks = ['current', 'later'].map(local);
  const { state, audio, player, loads } = fixture(tracks.map(makeQueueEntry), 0);
  audio.src = 'mock:current';
  audio.paused = false;
  const chart = { ...remote, chartOrigin: { id: 'trending-now', index: 3 } };
  player.enqueueNext(chart);
  assert.deepEqual(state.queue.map(track => track.id), [tracks[0].id, chart.id, tracks[1].id]);
  assert.deepEqual(state.queue[1].chartOrigin, chart.chartOrigin);
  assert.equal(state.currentIndex, 0);
  assert.equal(audio.src, 'mock:current');
  assert.deepEqual(loads, []);
});
