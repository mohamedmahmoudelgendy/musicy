import test from 'node:test';
import assert from 'node:assert/strict';
import { chartQueueEntries, matchesChartOccurrence } from '../app/chart-actions.js';
import { Playback } from '../app/playback.js';

const chart = {id:'trending-now', tracks:[
  {id:'yt-abcdefghijk',title:'A',artist:'Fixture'},
  {id:'yt-12345678901',title:'B',artist:'Fixture'},
  {id:'yt-abcdefghijk',title:'A',artist:'Fixture'}
]};
const wait = () => new Promise(resolve => setTimeout(resolve, 15));
Object.defineProperty(globalThis, 'localStorage', { value: { getItem: () => null } });

test('chart occurrence highlighting distinguishes duplicates and other charts', () => {
  const entries = chartQueueEntries(chart);
  assert.equal(matchesChartOccurrence(entries[2],chart.id,0,entries[0].id),false);
  assert.equal(matchesChartOccurrence(entries[2],chart.id,2,entries[2].id),true);
  assert.equal(matchesChartOccurrence(entries[2],'other',2,entries[2].id),false);
  assert.equal(matchesChartOccurrence({id:entries[0].id},chart.id,0,entries[0].id),true);
});

test('chart list skips unavailable occurrences and starts the next playable one', async () => {
  const state={queue:[],currentIndex:-1,repeatMode:'off',shuffleOrder:null,volume:1,muted:false};
  const audio={src:'',paused:true,currentTime:0,duration:180,
    pause(){this.paused=true;},load(){},removeAttribute(){this.src='';},
    async play(){this.paused=false;},addEventListener(){},removeEventListener(){}};
  const loads=[];
  const player=new Playback({state,audio,view:new Proxy({}, {get:()=>()=>{}}),
    persist(){},onQueueChanged(){},onPlayed(){},
    async loadTrack(track){loads.push(track.title); if(track.title==='A') throw Error('Unavailable');
      return {blob:new Blob(['synthetic']),local:true};}});
  player.playTrackList(chartQueueEntries(chart),true,0);
  await wait();
  assert.deepEqual(loads,['A','B']);
  assert.equal(state.queue[state.currentIndex].title,'B');
  assert.equal(audio.paused,false);
});

test('all failed chart occurrences stop even with repeat-all enabled', async () => {
  const state={queue:[],currentIndex:-1,repeatMode:'all',shuffleOrder:null,volume:1,muted:false};
  const audio={src:'',paused:true,pause(){},load(){},removeAttribute(){},addEventListener(){},removeEventListener(){}};
  const loads=[];
  const player=new Playback({state,audio,view:new Proxy({}, {get:()=>()=>{}}),
    persist(){},onQueueChanged(){},onPlayed(){},
    async loadTrack(track){loads.push(track.title); throw Error('Unavailable');}});
  player.playTrackList(chartQueueEntries(chart),true,0);
  await wait();
  assert.deepEqual(loads,['A','B','A']);
});

function playbackHarness({ loadTrack, onPlay, timeoutSignal } = {}) {
  const loads = [];
  const listened = [];
  const state = { queue: [], currentIndex: -1, repeatMode: 'all', shuffleOrder: null, volume: 1, muted: false };
  const audio = Object.assign(new EventTarget(), {
    src: '', paused: true, currentTime: 0, duration: NaN,
    pause() { this.paused = true; },
    removeAttribute() { this.src = ''; },
    load() { this.error = null; },
    play() {
      if (onPlay) return onPlay(this);
      this.paused = false;
      return Promise.resolve();
    }
  });
  const player = new Playback({ state, audio, timeoutSignal, view: new Proxy({}, { get: () => () => {} }),
    persist() {}, onQueueChanged() {}, onPlayed(track) { listened.push(track.uid); },
    loadTrack(track, signal) {
      loads.push(track.uid);
      return loadTrack ? loadTrack(track, signal) : { url: 'fixture:' + track.uid };
    }
  });
  player.queueTrackList(chartQueueEntries(chart), { startIndex: 0 });
  return { player, audio, state, loads, listened };
}

test('element failure and playback rejection share a failure cycle', async () => {
  let rejectPlay;
  const { player, audio, loads, listened, state } = playbackHarness({
    onPlay() { return new Promise((resolve, reject) => { rejectPlay = reject; }); }
  });
  await wait();
  const rejectOld = rejectPlay;
  audio.error = { code: 3 };
  player.handleAudioError();
  player.handleAudioError();
  rejectOld(new DOMException('Bad audio', 'NotSupportedError'));
  await wait();
  assert.deepEqual(loads, state.queue.slice(0, 2).map(track => track.uid));
  assert.equal(player.snapshot.status, 'loading');
  assert.deepEqual(listened, []);
  audio.error = { code: 3 };
  player.handleAudioError();
  await wait();
  audio.error = { code: 3 };
  player.handleAudioError();
  assert.equal(player.snapshot.status, 'failed');
  assert.deepEqual(loads, state.queue.map(track => track.uid));
});

test('Next discards a prior pending play and its delayed events', async () => {
  let rejectOld;
  const { player, audio, loads, listened, state } = playbackHarness({
    onPlay(audio) {
      if (!rejectOld) return new Promise((resolve, reject) => { rejectOld = reject; });
      audio.paused = false;
      return Promise.resolve();
    }
  });
  await wait();
  player.playNext();
  await wait();
  rejectOld(new DOMException('Old audio', 'NotSupportedError'));
  player.handleAudioError();
  assert.deepEqual(loads, state.queue.slice(0, 2).map(track => track.uid));
  assert.deepEqual(listened, [state.queue[1].uid]);
  assert.equal(player.snapshot.uid, state.queue[1].uid);
  assert.equal(audio.paused, false);
});

test('the 35-second timeout cancels a stalled chart source and moves on', async () => {
  const timeouts = [];
  let firstSignal;
  const { player, audio, loads, state } = playbackHarness({
    timeoutSignal(signal, delay) {
      assert.equal(delay, 35000);
      const clock = new AbortController();
      timeouts.push(clock);
      return AbortSignal.any([signal, clock.signal]);
    },
    loadTrack(track, signal) {
      if (track.chartOrigin.index === 0) {
        firstSignal = signal;
        return new Promise(() => {});
      }
      return { url: 'fixture:' + track.uid };
    }
  });
  audio.currentTime = 47;
  audio.duration = 180;
  await wait();
  assert.equal(player.snapshot.position, 0);
  assert.equal(player.snapshot.duration, 0);
  timeouts[0].abort(new DOMException('Timed out', 'TimeoutError'));
  await wait();
  assert.equal(firstSignal.aborted, true);
  assert.deepEqual(loads, state.queue.slice(0, 2).map(track => track.uid));
  assert.equal(player.isLoading, false);
});

test('autoplay denial pauses the selected item and recording starts only after an explicit retry', async () => {
  let allow = false;
  const { player, loads, listened, state } = playbackHarness({
    onPlay(audio) {
      if (!allow) return Promise.reject(new DOMException('User activation required', 'NotAllowedError'));
      audio.paused = false;
      return Promise.resolve();
    }
  });
  await wait();
  assert.equal(player.snapshot.status, 'paused');
  assert.equal(player.isLoading, false);
  assert.deepEqual(listened, []);
  allow = true;
  player.togglePlayPause();
  await wait();
  assert.deepEqual(loads, [state.queue[0].uid]);
  assert.deepEqual(listened, [state.queue[0].uid]);
  assert.equal(player.snapshot.playing, true);
  assert.equal(Object.isFrozen(player.snapshot.chartOrigin), true);
});
