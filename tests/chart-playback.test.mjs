import test from 'node:test';
import assert from 'node:assert/strict';
import { chartQueueEntries, matchesChartOccurrence } from '../app/chart-actions.js';
import { Playback } from '../app/playback.js';
import { listeningAudio, cachedListeningAudio } from '../app/listening-cache.js';
import { combineSignals } from '../app/abort.js';
import { catalogStore } from '../app/catalog-store.js';
import { prepareRecordingCandidate, resolveRecording } from '../app/offline-audio.js';
import { installNetworkPolicy } from '../app/network-policy.js';
import { createPlaybackOutput } from '../app/smooth-playback.js';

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

function playbackHarness({ loadTrack, onLoad, onPlay, timeoutSignal, adaptiveAndroid, loadRecordingCandidate,
  entries = chartQueueEntries(chart) } = {}) {
  const loads = [];
  const listened = [];
  const state = { queue: [], currentIndex: -1, repeatMode: 'all', shuffleOrder: null, volume: 1, muted: false };
  const audio = Object.assign(new EventTarget(), {
    src: '', paused: true, currentTime: 0, duration: NaN,
    pause() { this.paused = true; },
    removeAttribute() { this.src = ''; },
    load() {
      this.error = null;
      this.readyState = 0;
      if (this.src) onLoad?.(this);
    },
    play() {
      if (onPlay) return onPlay(this);
      this.paused = false;
      return Promise.resolve();
    }
  });
  const output = loadRecordingCandidate ? createPlaybackOutput(audio, () => assert.fail('Unexpected standby audio')) : audio;
  const player = new Playback({ state, audio: output, timeoutSignal, adaptiveAndroid, loadRecordingCandidate,
    view: new Proxy({}, { get: () => () => {} }),
    persist() {}, onQueueChanged() {}, onPlayed(track) { listened.push(track.uid); },
    loadTrack(track, signal, options) {
      loads.push(track.uid);
      return loadTrack ? loadTrack(track, signal, options) : { url: 'fixture:' + track.uid };
    }
  });
  player.queueTrackList(entries, { startIndex: 0 });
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

test('a stalled chart candidate leaves time for another source on the same occurrence', async () => {
  const clocks = [];
  const { player, audio, loads, listened, state } = playbackHarness({
    loadTrack: () => ({ retryDelayMs: 0, sources: [{ url: 'fixture:slow' }, { url: 'fixture:valid' }] }),
    onLoad(audio) {
      if (audio.src !== 'fixture:valid') return;
      audio.readyState = 1;
      audio.duration = 180;
    },
    timeoutSignal(signal, ms) {
      const clock = new AbortController();
      clocks.push({ clock, ms });
      return combineSignals(signal, clock.signal);
    }
  });
  await wait();
  assert.deepEqual(clocks.map(({ ms }) => ms), [35000, 8000]);
  clocks[1].clock.abort(new DOMException('Fixture timeout', 'TimeoutError'));
  await wait();
  assert.deepEqual(clocks.map(({ ms }) => ms), [35000, 8000, 8000]);
  assert.equal(audio.src, 'fixture:slow');
  clocks[2].clock.abort(new DOMException('Second fixture timeout', 'TimeoutError'));
  await wait();
  assert.deepEqual(clocks.map(({ ms }) => ms), [35000, 8000, 8000, 8000, 8000]);
  assert.deepEqual(loads, [state.queue[0].uid]);
  assert.deepEqual(listened, [state.queue[0].uid]);
  assert.equal(player.snapshot.playing, true);
  assert.equal(audio.src, 'fixture:valid');
});

test('a broken cached stream retries the same source once after metadata succeeded', async () => {
  const url = 'fixture:cached';
  const nativeFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('truncated', { headers: { 'Content-Type': 'audio/wav' } });
  try { await listeningAudio(url, new AbortController().signal); }
  finally { globalThis.fetch = nativeFetch; }
  const starts = [];
  const { player, audio, loads, listened, state } = playbackHarness({
    loadTrack: () => ({ sources: [{ url }] }),
    onLoad(audio) {
      audio.readyState = 1;
      audio.duration = 180;
    },
    onPlay(audio) {
      starts.push(audio.src);
      if (audio.src.startsWith('blob:')) return Promise.reject(new DOMException('Fixture decode error', 'NotSupportedError'));
      audio.paused = false;
      return Promise.resolve();
    }
  });
  await wait();
  assert.equal(starts.length, 2);
  assert.match(starts[0], /^blob:/);
  assert.equal(starts[1], url);
  assert.equal(cachedListeningAudio(url), undefined);
  assert.equal(audio.src, url);
  assert.deepEqual(loads, [state.queue[0].uid]);
  assert.deepEqual(listened, [state.queue[0].uid]);
  assert.equal(player.snapshot.playing, true);
});

test('clearing the queue discards a stalled source and any late result', async () => {
  let sourceSignal;
  let finish;
  const { player, audio, state, listened } = playbackHarness({
    loadTrack(track, signal) {
      sourceSignal = signal;
      return new Promise(resolve => { finish = resolve; });
    }
  });
  await wait();
  player.clearQueue();
  assert.equal(sourceSignal.aborted, true);
  finish({ url: 'fixture:late' });
  await wait();
  assert.deepEqual(state.queue, []);
  assert.equal(state.currentIndex, -1);
  assert.equal(player.snapshot.status, 'idle');
  assert.equal(audio.src, '');
  assert.deepEqual(listened, []);
});


test('chart queueing transfers nothing and a transient start failure retries the same source once', async () => {
  const calls = [];
  const { player, audio, state, loads, listened } = playbackHarness({
    loadTrack: () => ({ retryDelayMs: 0, sources: [{ url: 'fixture:primary' }, { url: 'fixture:other' }] }),
    onLoad(audio) {
      calls.push(audio.src);
      audio.readyState = 1;
      audio.duration = 180;
    },
    onPlay(audio) {
      if (calls.length === 1) return Promise.reject(new DOMException('Synthetic network error', 'NetworkError'));
      audio.paused = false;
      return Promise.resolve();
    }
  });
  player.queueTrackList(chartQueueEntries(chart), { replaceQueue: false });
  await wait();
  assert.deepEqual(loads, [state.queue[0].uid]);
  assert.deepEqual(calls, ['fixture:primary', 'fixture:primary']);
  assert.equal(audio.src, 'fixture:primary');
  assert.deepEqual(listened, [state.queue[0].uid]);
});


const chartFixtureRows = chartQueueEntries({ id: 'fixture-metadata', tracks: [
  { title: 'Fixture A', artist: 'Synthetic', duration: 180 },
  { title: 'Fixture B', artist: 'Synthetic', duration: 180 },
  { title: 'Fixture A', artist: 'Synthetic', duration: 180 }
] });

const flush = () => new Promise(resolve => setImmediate(resolve));

function chartLookupFixture(t, respond, onPlay, adaptiveAndroid = true,
  { entries = chartFixtureRows, prepare = false, timeoutSignal } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(catalogStore, 'deviceLibrary', async () => ({ tracks: [] }));
  t.mock.method(catalogStore, 'savedFile', async () => undefined);
  t.mock.method(catalogStore, 'matchingSavedFiles', async () => []);
  t.mock.method(catalogStore, 'temporaryFile', async () => undefined);
  t.mock.method(catalogStore, 'file', async () => undefined);
  const previousDocument = globalThis.document;
  const previousWindow = globalThis.window;
  const previousFetch = globalThis.fetch;
  globalThis.document = new EventTarget();
  const unavailable = [];
  globalThis.document.addEventListener('musicy-chart-unavailable', event => unavailable.push(event.detail.chartOrigin.index));
  t.after(() => {
    if (previousDocument) globalThis.document = previousDocument;
    else delete globalThis.document;
    if (prepare) {
      if (previousWindow) globalThis.window = previousWindow;
      else delete globalThis.window;
      globalThis.fetch = previousFetch;
    }
  });
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (path, { signal } = {}) => {
    if (path === './catalog-index.json') return new Response('fixture catalog unavailable', { status: 503 });
    signal?.throwIfAborted();
    const url = new URL(path, 'http://localhost');
    const provider = url.searchParams.get('provider');
    const title = url.searchParams.get('title');
    requests.push({ path: url.pathname, provider, title });
    if (url.pathname === '/api/global/search') return Response.json({ songs: { tracks: [] } });
    assert.equal(url.pathname, '/api/candidates');
    assert.ok(provider);
    const call = requests.filter(request => request.provider === provider && request.title === title).length;
    return respond(provider, title, call);
  });
  if (prepare) {
    globalThis.window = new EventTarget();
    installNetworkPolicy();
    globalThis.window.dispatchEvent(new CustomEvent('musicy-native-network', {
      detail: { transport: 'wifi', metered: false, saveData: false }
    }));
  }
  const attached = [];
  const player = playbackHarness({ entries, loadTrack: resolveRecording, onPlay, adaptiveAndroid, timeoutSignal,
    loadRecordingCandidate: prepare ? prepareRecordingCandidate : undefined,
    onLoad(audio) {
      attached.push(audio.src);
      audio.readyState = 4;
      audio.duration = 180;
      audio.buffered = { length: 1, start: () => 0, end: () => 180 };
    }
  });
  return { ...player, unavailable, requests, attached };
}

const fixtureSource = title => Response.json([{
  title, artist: 'Synthetic', duration: 180, url: 'fixture:' + title.replace(' ', '-'), label: 'Fixture'
}]);

const ordinaryRows = chartFixtureRows.map(({ chartOrigin, ...row }, index) => ({ ...row,
  sourceType: 'official', id: 'musicbrainz-00000000-0000-0000-0000-00000000000' + index }));

async function prepareUpcoming(fixture) {
  await flush();
  fixture.audio.currentTime = 0;
  fixture.player.notifyPlaybackState('timeupdate');
  fixture.audio.currentTime = 2.1;
  fixture.player.notifyPlaybackState('timeupdate');
  await flush();
}

test('Android warms metadata for chart, album and ordinary shuffled queue occurrences without attaching audio', async t => {
  for (const kind of ['chart', 'album', 'shuffle']) {
    await t.test(kind, async scoped => {
      const entries = kind === 'chart' ? chartFixtureRows : ordinaryRows.map(row => ({ ...row, album: 'Fixture Album' }));
      const fixture = chartLookupFixture(scoped, (_provider, title) => fixtureSource(title), undefined, true, { entries, prepare: true });
      if (kind === 'shuffle') {
        await flush();
        scoped.mock.method(Math, 'random', () => 0);
        fixture.player.shuffleQueue();
      }
      await prepareUpcoming(fixture);
      const next = fixture.state.queue[1];
      const startCount = fixture.requests.length;
      assert.equal(fixture.attached.length, 1);
      assert.equal(fixture.requests.at(-1).title, next.title);
      fixture.player.playNext();
      await flush();
      assert.equal(fixture.requests.length, startCount);
      assert.equal(fixture.attached.length, 2);
      assert.equal(fixture.player.snapshot.uid, next.uid);
      assert.deepEqual(fixture.unavailable, []);
      fixture.player.clearQueue();
    });
  }
});

test('expired and quality-invalid metadata resolves afresh during Android Next', async t => {
  for (const invalidator of ['expiry', 'quality']) {
    await t.test(invalidator, async scoped => {
      let now = 0, quality = 'normal';
      scoped.mock.method(performance, 'now', () => now);
      scoped.mock.method(localStorage, 'getItem', key => key === 'alpha-quality' ? quality : null);
      const fixture = chartLookupFixture(scoped, (_provider, title) => fixtureSource(title), undefined, true, { prepare: true });
      await prepareUpcoming(fixture);
      assert.equal(fixture.attached.length, 1);
      assert.equal(fixture.requests.filter(request => request.title === 'Fixture B').length, 1);
      if (invalidator === 'expiry') now = 61000;
      else { quality = 'high'; fixture.player.transitionSettingsChanged(); }
      fixture.player.playNext();
      await flush();
      assert.equal(fixture.requests.filter(request => request.title === 'Fixture B').length, 2);
      assert.equal(fixture.player.snapshot.playing, true);
      fixture.player.clearQueue();
    });
  }
});

test('private playback never pre-resolves the next occurrence and can still play it', async t => {
  t.mock.method(localStorage, 'getItem', key => key === 'musicy-private-history' ? '1' : null);
  const fixture = chartLookupFixture(t, (_provider, title) => fixtureSource(title), undefined, true, { prepare: true });
  await prepareUpcoming(fixture);
  assert.equal(fixture.requests.some(request => request.title === 'Fixture B'), false);
  fixture.player.playNext();
  await flush();
  assert.equal(fixture.player.snapshot.playing, true);
  assert.equal(fixture.attached.length, 2);
  fixture.player.clearQueue();
});

test('ordinary Android Next retries two unavailable lookups and stays on the selected occurrence', async t => {
  const fixture = chartLookupFixture(t, (provider, title, call) => title === 'Fixture B' && provider === 'audius' && call < 3
    ? new Response(null, { status: 503 }) : fixtureSource(title), undefined, true, { entries: ordinaryRows });
  await flush();
  fixture.player.playNext();
  await flush();
  assert.equal(fixture.player.snapshot.loading, true);
  t.mock.timers.tick(300);
  await flush();
  assert.equal(fixture.player.snapshot.loading, true);
  t.mock.timers.tick(700);
  await flush();
  assert.equal(fixture.player.snapshot.playing, true);
  assert.equal(fixture.player.snapshot.uid, fixture.state.queue[1].uid);
  assert.deepEqual(fixture.requests.filter(request => request.title === 'Fixture B').map(request => request.provider),
    ['audius', 'audius', 'audius']);
});

test('Android does not retry an audio URL twice and the original deadline survives a source change', async t => {
  const deadline = new AbortController();
  const starts = [];
  let deadlines = 0;
  t.mock.method(performance, 'now', () => 0);
  const fixture = chartLookupFixture(t, (provider, title) => Response.json([{
    title, artist: 'Synthetic', duration: 180, label: 'Fixture', url: 'fixture:' + title + ':' + provider
  }]), audio => {
    starts.push(audio.src);
    if (starts.length < 3) return Promise.reject(new DOMException('Synthetic error', 'NetworkError'));
    if (starts.length === 3) return new Promise(() => {});
    audio.paused = false;
    return Promise.resolve();
  }, true, { timeoutSignal: (signal, ms) => {
    if (ms !== 35000) return signal;
    return ++deadlines === 1 ? combineSignals(signal, deadline.signal) : signal;
  } });
  await flush();
  t.mock.timers.tick(300);
  await flush();
  assert.equal(deadlines, 1);
  assert.deepEqual(starts, ['fixture:Fixture A:audius', 'fixture:Fixture A:audius', 'fixture:Fixture A:jamendo']);
  assert.deepEqual(fixture.unavailable, []);
  deadline.abort(new DOMException('Synthetic selection timeout', 'TimeoutError'));
  await flush();
  assert.deepEqual(fixture.unavailable, [0]);
  assert.equal(fixture.player.snapshot.playing, true);
  assert.equal(fixture.player.snapshot.chartOrigin.index, 1);
});

test('transient candidate lookup recovers on the same chart occurrence without a second selection', async t => {
  const { player, state, loads, listened, unavailable, requests } = chartLookupFixture(t, (provider, title, call) =>
    provider === 'audius' && call === 1 ? new Response(null, { status: 503 }) : fixtureSource(title));
  await flush();
  assert.equal(player.snapshot.status, 'loading');
  assert.deepEqual(unavailable, []);
  assert.deepEqual(loads, [state.queue[0].uid]);
  t.mock.timers.tick(300);
  await flush();
  assert.equal(player.snapshot.playing, true);
  assert.deepEqual(loads, [state.queue[0].uid]);
  assert.deepEqual(listened, [state.queue[0].uid]);
  assert.deepEqual(unavailable, []);
  assert.deepEqual(requests.map(request => request.provider), [null, 'audius', 'audius']);
});

test('a permanent transient lookup exhausts alternatives before skipping exactly that chart occurrence', async t => {
  const { player, state, loads, unavailable, requests } = chartLookupFixture(t, (provider, title) => {
    if (title === 'Fixture B') return fixtureSource(title);
    if (provider === 'audius') throw new TypeError('Synthetic network failure');
    return Response.json([]);
  });
  await flush();
  assert.deepEqual(unavailable, []);
  t.mock.timers.tick(300);
  await flush();
  assert.deepEqual(unavailable, []);
  t.mock.timers.tick(700);
  await flush();
  assert.equal(player.snapshot.playing, true);
  assert.deepEqual(loads, state.queue.slice(0, 2).map(track => track.uid));
  assert.deepEqual(unavailable, [0]);
  assert.deepEqual(requests.filter(request => request.title === 'Fixture A').map(request => request.provider),
    ['audius', 'audius', 'audius', 'jamendo', 'soundcloud']);
});

test('selecting a duplicate chart row aborts the old lookup retry and starts only the new occurrence', async t => {
  const { player, state, loads, listened, unavailable, requests } = chartLookupFixture(t, (_provider, title, call) =>
    call === 1 ? new Response(null, { status: 504 }) : fixtureSource(title));
  await flush();
  await player.loadAndPlayIndex(2, true);
  t.mock.timers.tick(300);
  await flush();
  assert.deepEqual(requests.map(request => request.provider), [null, 'audius', null, 'audius']);
  assert.deepEqual(loads, [state.queue[0].uid, state.queue[2].uid]);
  assert.deepEqual(listened, [state.queue[2].uid]);
  assert.equal(player.snapshot.chartOrigin.index, 2);
  assert.deepEqual(unavailable, []);
});

test('a legitimate empty lookup is not retried and autoplay denial consumes no retry', async t => {
  const { player, requests, listened, unavailable } = chartLookupFixture(t, (provider, title) =>
    provider === 'audius' ? Response.json([]) : fixtureSource(title),
  () => Promise.reject(new DOMException('Synthetic denial', 'NotAllowedError')));
  await flush();
  t.mock.timers.tick(300);
  await flush();
  assert.equal(player.snapshot.status, 'paused');
  assert.deepEqual(requests.map(request => request.provider), [null, 'audius', 'jamendo']);
  assert.deepEqual(unavailable, []);
  assert.deepEqual(listened, []);
});


test('lookup and media startup share two retries under the same chart selection', async t => {
  const starts = [];
  const { player, requests, listened, unavailable } = chartLookupFixture(t, (provider, title, call) => {
    if (provider === 'audius' && call === 1) throw new DOMException('Synthetic lookup timeout', 'TimeoutError');
    return Response.json([{ title, artist: 'Synthetic', duration: 180, label: 'Fixture',
      url: 'fixture:' + provider }]);
  }, audio => {
    starts.push(audio.src);
    if (starts.length <= 2) return Promise.reject(new DOMException('Synthetic stream failure', 'NetworkError'));
    audio.paused = false;
    return Promise.resolve();
  });
  await flush();
  t.mock.timers.tick(300);
  await flush();
  assert.deepEqual(starts, ['fixture:audius']);
  t.mock.timers.tick(699);
  await flush();
  assert.deepEqual(starts, ['fixture:audius']);
  t.mock.timers.tick(1);
  await flush();
  assert.equal(player.snapshot.playing, true);
  assert.deepEqual(requests.map(request => request.provider), [null, 'audius', 'audius', 'jamendo']);
  assert.deepEqual(starts, ['fixture:audius', 'fixture:audius', 'fixture:jamendo']);
  assert.equal(listened.length, 1);
  assert.deepEqual(unavailable, []);
});


test('desktop keeps the original no-retry lookup path after a provider error', async t => {
  const { player, requests, listened } = chartLookupFixture(t, (provider, title) =>
    provider === 'audius' ? new Response(null, { status: 503 }) : fixtureSource(title), undefined, false);
  await flush();
  assert.equal(player.snapshot.playing, true);
  assert.deepEqual(requests.map(request => request.provider), [null, 'audius', 'jamendo']);
  assert.equal(listened.length, 1);
});

test('Android recovers a mid-song network failure at the same queue occurrence', async t => {
  const fixture = chartLookupFixture(t, (_provider, title) => fixtureSource(title), undefined, true);
  await flush();
  const { audio, player, loads, state } = fixture;
  const uid = state.queue[0].uid;
  audio.currentTime = 62;
  audio.error = { code: 2 };
  player.handleAudioError();
  await flush();
  assert.equal(player.snapshot.uid, uid);
  assert.equal(state.currentIndex, 0);
  assert.equal(loads.length, 2);
  assert.equal(audio.currentTime, 62);
  assert.equal(player.snapshot.playing, true);
  player.clearQueue();
});
