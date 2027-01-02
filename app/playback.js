import { androidAdaptivePlayback, createSmoothPlayback } from './smooth-playback.js';
import { fadeSeconds, overlapSeconds, playbackPreference } from './playback-preferences.js';
import { combineSignals, waitForAbortable, withTimeout } from './abort.js';
import { isCatalogTrack } from './catalog.js';
import { isChartReference } from './chart-actions.js';
import { mobileStandbyAllowed, networkMode, onlineTransitionAllowed, playbackNetworkAvailable } from './network-policy.js';
import { nativePlaybackCheckpoint, releaseNativePlayback } from './local-playback.js';
import { playbackDiagnostics } from './playback-diagnostics.js';
import { ensureQueueUids, insertPlayNextOrder, makeQueueEntry, matchesPlaylistOccurrence, moveShuffleOccurrence,
  randomizedOrder, reconcileShuffleOrder, restoreUpcomingOrder, sameTrackList, trimQueueHistory } from './playback-queue.js';
import { chooseRecordingAudio, recoverRecordingSource } from './recording-audio.js';
import { recordingFileMatchKey } from './recording-match.js';
import { privateHistoryEnabled, privateHistoryRevision } from './storage.js';

export class Playback {
  #state;
  #audio;
  #view;
  #persist;
  #onQueueChanged;
  #onPlayed;
  #beforeTrackEnd;
  #sleepSetting;
  #sleepHandoff;
  #loadTrack;
  #attempt;
  #status = 'idle';
  #timeoutSignal;
  #objectUrl;
  #smooth;
  #adaptiveAndroid;
  #seekingPath;
  #pendingRestore = 0;
  get shuffleActive() { return Array.isArray(this.#state.shuffleOrder); }
  get canShuffleUpcoming() { return this.#state.queue.length - Math.max(0, this.#state.currentIndex + 1) >= 2; }

  #queueChanged(resetTransition = true) {
    if (resetTransition) this.#smooth?.reset();
    ensureQueueUids(this.#state.queue);
    if (this.shuffleActive) this.#state.shuffleOrder = this.#state.queue.length
      ? reconcileShuffleOrder(this.#state.queue, this.#state.shuffleOrder) : null;
    this.#onQueueChanged();
    this.notifyPlaybackState();
    globalThis.document?.dispatchEvent(new CustomEvent('musicy-shuffle-change',
      { detail: { active: this.shuffleActive } }));
  }

  get snapshot() {
    const item = this.#state.queue[this.#state.currentIndex];
    const loading = this.isLoading;
    const sourced = Boolean(item && !loading && this.#audio.src);
    const seekable = sourced && Number.isFinite(this.#audio.duration) && this.#audio.duration > 0;
    const listedDuration = Number(item?.duration);
    const duration = seekable ? this.#audio.duration : !loading && Number.isFinite(listedDuration)
      ? Math.max(0, listedDuration) : 0;
    const time = sourced ? this.#audio.currentTime : loading ? 0 : this.#pendingRestore;
    const position = Number.isFinite(time) ? Math.max(0, Math.min(time, duration || Infinity)) : 0;
    const playing = sourced && !this.#audio.paused && !this.#audio.ended && !this.#audio.error && this.#status === 'playing';
    const status = playing ? 'playing' : this.#status === 'playing' ? 'paused' : this.#status;
    return Object.freeze({
      uid: item?.uid, id: item?.id, listenId: this.#attempt?.listenId, seeking: Boolean(this.#audio.seeking),
      chartOrigin: item?.chartOrigin && Object.freeze({ ...item.chartOrigin }),
      playlistOrigin: item?.playlistOrigin && Object.freeze({ ...item.playlistOrigin }),
      status, loading, playing, position, duration, seekable,
      buffering: loading || (playing && this.#audio.readyState < 3)
    });
  }

  notifyPlaybackState(reason) {
    if (this.#adaptiveAndroid && (reason === 'seeking' || reason === 'seeked')) {
      this.#updateSeekPriority(reason === 'seeking');
    }
    if (reason === 'timeupdate' && this.#status === 'playing' && !this.#audio.ended) {
      this.#smooth.tick(this.#attempt?.details?.blob);
    } else if (reason === 'seeking' || (reason === 'waiting' && this.#audio.seeking)) {
      this.beginSeek();
    } else if (['pause', 'waiting', 'stalled'].includes(reason) && !this.#audio.ended
        && !(reason === 'stalled' && this.#adaptiveAndroid && this.#audio.readyState >= 3)) this.#smooth.cancel();
    globalThis.document?.dispatchEvent(new CustomEvent('musicy-playback-state', {
      detail: Object.freeze({ ...this.snapshot, reason })
    }));
  }

  beginSeek() { this.#smooth.seeking(); }

  #updateSeekPriority(seeking) {
    // A nearby seek may reuse an already open HTTP range. Ask only the
    // local proxy to wake that stream. The decoder still chooses the offset.
    let path = this.#seekingPath;
    if (seeking) {
      if (!this.#audio.src || !globalThis.location?.origin) return;
      const url = new URL(this.#audio.src, location.href);
      if (url.origin !== location.origin || !(url.pathname.startsWith('/api/youtube-audio/')
          || url.pathname === '/api/audio-file')) return;
      const { buffered, currentTime } = this.#audio;
      for (let i = 0; i < buffered?.length; i++) {
        if (buffered.start(i) <= currentTime && buffered.end(i) >= currentTime + 1) return;
      }
      path = url.pathname + url.search;
    }
    if (!path) return;
    this.#seekingPath = seeking ? path : undefined;
    fetch('/api/local-seek/' + (seeking ? 'start' : 'end'), {
      method: 'POST', headers: { 'X-Musicy-Audio': path }, cache: 'no-store'
    }).catch(() => {});
  }

  handleAudioError() {
    this.#smooth.cancel();
    const attempt = this.#attempt;
    const run = attempt?.run;
    // The error property belongs to the currently attached resource. Queued
    // events from a discarded resource do not survive audio.load().
    if (run?.source && run.source === this.#audio.src && this.#audio.error) {
      this.#handleFailure(attempt, run, this.#audio.error);
    }
  }

  #skipFailed(item, failed, notice) {
    if (this.#state.queue[this.#state.currentIndex] !== item) return false;
    failed.add(item.uid);
    const queue = this.#state.queue;
    const current = this.#state.currentIndex;
    // Each occurrence is attempted at most once, including in repeat-all mode.
    const indices = Array.from({length: queue.length - current - 1}, (_, n) => current + n + 1);
    if (this.#state.repeatMode === 'all') {
      for (let n = 0; n < current; n++) indices.push(n);
    }
    const next = indices.find(index => !failed.has(queue[index].uid));
    if (next === undefined) return false;
    globalThis.document?.dispatchEvent(new CustomEvent('musicy-track-skipped', { detail: { title: item.title, ...notice } }));
    void this.#selectAndPlay(next, 0, failed);
    return true;
  }

  constructor({ state, audio, view, persist, onQueueChanged, onPlayed, loadTrack, loadTransitionStream,
    loadRecordingCandidate, beforeTrackEnd, sleepSetting, sleepHandoff, timeoutSignal = withTimeout,
    adaptiveAndroid = androidAdaptivePlayback() }) {
    this.#state = state;
    this.#audio = audio;
    this.#view = view;
    this.#persist = persist;
    this.#onQueueChanged = onQueueChanged;
    this.#onPlayed = onPlayed;
    this.#beforeTrackEnd = beforeTrackEnd;
    this.#sleepSetting = sleepSetting;
    this.#sleepHandoff = sleepHandoff;
    this.#loadTrack = loadTrack;
    this.#timeoutSignal = timeoutSignal;
    this.#adaptiveAndroid = adaptiveAndroid;
    this.#smooth = createSmoothPlayback({
      audio, settings: () => state, adaptiveOnline: true, earlyOnline: true, overlapSeconds, fadeSeconds,
      getNext: () => {
        if (!this.#canPrepareNext() || (!adaptiveAndroid && !this.#canSmooth())) return;
        const next = state.queue[this.nextTrackIndex()];
        if (next !== state.queue[state.currentIndex]) return next;
      },
      getNextIdentity: () => {
        if (!adaptiveAndroid) return;
        const index = this.nextTrackIndex();
        const next = state.queue[index];
        if (next) return JSON.stringify([index, next.uid, next.id, next.chartOrigin?.id, next.chartOrigin?.index,
          recordingFileMatchKey(next), next.duration, next.album, this.#quality(), privateHistoryRevision()]);
      },
      loadLocal: (track, signal) => loadTrack(track, signal, { localOnly: true }),
      loadOnline: loadTransitionStream,
      loadRecordingCandidate,
      isChart: track => Boolean(track.chartOrigin || isChartReference(track)),
      onlineAllowed: () => this.#preparationPrivacyAllowed() && (onlineTransitionAllowed()
        || (adaptiveAndroid && loadRecordingCandidate && mobileStandbyAllowed()
          && /^yt-[\w-]{11}$/.test(state.queue[this.nextTrackIndex()]?.id))),
      getCurrent: () => adaptiveAndroid ? this.#attempt?.run : undefined,
      getCurrentSource: () => this.#attempt?.run?.selected,
      canMix: () => this.#canSmooth(),
      canPrepare: () => this.#attempt?.run?.started && !this.#isSleepDue(5),
      canOverlap: seconds => !this.#isSleepDue(seconds),
      diagnostics: () => this.#attempt?.diagnostics,
      onHandoff: (track, details, url, source) => this.#finishOverlap(track, details, url, source)
    });
  }

  #canSmooth() {
    return playbackPreference('smoothTransitions') && !globalThis.document?.hidden && this.#state.repeatMode !== 'one';
  }

  #canPrepareNext() {
    return !globalThis.document?.hidden && this.#state.repeatMode !== 'one'
      && !this.#isSleepDue(0);
  }

  #quality() { return globalThis.localStorage?.getItem('alpha-quality') || 'normal'; }

  #preparationPrivacyAllowed() {
    return Boolean(this.#attempt && !this.#attempt.privateAtStart && !privateHistoryEnabled()
      && this.#attempt.historyRevision === privateHistoryRevision());
  }

  #isSleepDue(overlapSeconds) {
    const sleep = this.#sleepSetting?.();
    const rate = this.#audio.playbackRate > 0 ? this.#audio.playbackRate : 1;
    const lookahead = overlapSeconds * 1000 / rate;
    return sleep?.option === 'track' || (sleep?.deadline > 0 && sleep.deadline <= Date.now() + lookahead);
  }

  cancelTransition() { this.#smooth.cancel(); }

  transitionPreferenceChanged() { this.#smooth.preferenceChanged(); }

  transitionSettingsChanged() { this.#smooth.settingsChanged(); }

  transitionNetworkChanged() {
    this.#smooth.networkChanged();
    if (this.#adaptiveAndroid && this.isLoading && !playbackNetworkAvailable()) {
      this.#attempt?.networkController?.abort();
    }
  }

  updatePlaybackVolume() {
    this.#smooth.volumeChanged();
    const { muted, volume } = this.#state;
    globalThis.window?.MusicyLocalPlayback?.setVolume?.(muted ? 0 : volume);
  }

  #finishOverlap(item, localDetails, url, source) {
    const index = this.nextTrackIndex();
    const details = localDetails || { sources: [source] };
    this.#cancelTrackLoad();
    if (this.#objectUrl) URL.revokeObjectURL(this.#objectUrl);
    this.#objectUrl = url;
    this.#pendingRestore = 0;
    this.#state.currentIndex = trimQueueHistory(this.#state.queue, index, this.#state.repeatMode);
    this.#attempt = this.#createAttempt(item, new Set());
    this.#attempt.details = details;
    this.#attempt.run = { started: true, controller: new AbortController(), source: this.#audio.src, selected: source };
    if (this.#adaptiveAndroid && source) {
      this.#attempt.fromStandby = true;
      this.#attempt.firstPlaying = true;
      this.#attempt.diagnostics?.record('playing', { phase: 'standby' });
    }
    this.#view.updateDeckUI(item);
    this.#view.showPlaybackSource('Audio · ' + (source?.label || [details.sourceLabel, 'On device'].filter(Boolean).join(' · ')));
    this.#playbackStarted(this.#attempt, details);
  }

  localPlaybackQueue(track) {
    const tracks = this.#state.queue;
    let selected = tracks.findIndex(item => track.uid && item.uid === track.uid);
    if (selected < 0 && tracks[this.#state.currentIndex]?.id === track.id) selected = this.#state.currentIndex;
    if (selected < 0) selected = tracks.findIndex(item => item.id === track.id);
    return {
      tracks: selected < 0 ? [track] : tracks.slice(),
      selected: Math.max(0, selected),
      repeat: this.#state.repeatMode,
      position: selected === this.#state.currentIndex && selected >= 0
        ? (this.#audio.src ? this.#audio.currentTime : this.#pendingRestore) : 0,
      sleep: this.#sleepSetting?.(),
      volume: this.#state.muted ? 0 : this.#state.volume
    };
  }

  handoffSleepTimer() { this.#sleepHandoff?.(); }

  get isLoading() {
    return this.#status === 'loading';
  }

  #cancelTrackLoad() {
    if (this.#seekingPath) this.#updateSeekPriority(false);
    this.#smooth?.reset();
    this.#attempt?.controller.abort();
    this.#attempt?.run?.controller.abort();
    this.#attempt = undefined;
  }

  #resetAudioSource() {
    this.#audio.pause();
    this.#audio.removeAttribute('src');
    if (this.#adaptiveAndroid) this.#audio.crossOrigin = null;
    this.#audio.load();
    if (this.#objectUrl) URL.revokeObjectURL(this.#objectUrl);
    this.#objectUrl = undefined;
  }

  playTrackImmediately(track) {
    if (!isCatalogTrack(track) || track.playable === false) return;
    const existingIdx = this.#state.queue.findIndex(item => {
      if (item.id !== track.id) return false;
      if (track.playlistOrigin) return matchesPlaylistOccurrence(item, track.playlistOrigin);
      if (track.chartOrigin) return item.chartOrigin?.id === track.chartOrigin.id &&
        item.chartOrigin.index === track.chartOrigin.index;
      return !item.playlistOrigin && !item.chartOrigin;
    });
    if (existingIdx !== -1) {
      this.loadAndPlayIndex(existingIdx, true);
      return;
    }
    const entry = makeQueueEntry(track);
    const insertAt = this.#state.currentIndex >= 0 ? this.#state.currentIndex + 1 : this.#state.queue.length;
    if (this.shuffleActive) insertPlayNextOrder(this.#state.shuffleOrder, this.#state.queue.slice(insertAt), entry);
    this.#state.queue.splice(insertAt, 0, entry);
    this.loadAndPlayIndex(insertAt, true);
  }

  enqueueNext(track) {
    if (!isCatalogTrack(track) || track.playable === false) return;
    const insertAt = this.#state.currentIndex >= 0 ? this.#state.currentIndex + 1 : this.#state.queue.length;
    const entry = makeQueueEntry(track);
    if (this.shuffleActive) insertPlayNextOrder(this.#state.shuffleOrder, this.#state.queue.slice(insertAt), entry);
    this.#state.queue.splice(insertAt, 0, entry);
    this.#queueChanged();
    this.#persist();
  }

  enqueueTrack(track, playIfIdle = false) {
    if (!isCatalogTrack(track) || track.playable === false) return;
    const entry = makeQueueEntry(track);
    this.#state.queue.push(entry);
    if (this.shuffleActive) this.#state.shuffleOrder.push(entry.uid);
    const idx = this.#state.queue.length - 1;
    this.#queueChanged();
    this.#persist();
    if (playIfIdle && (this.#state.currentIndex === -1 || (this.#audio.paused && !this.#audio.src))) {
      this.loadAndPlayIndex(idx, true);
    }
  }

  playTrackList(tracks, replaceQueue = true, startIndex = 0) {
    const explicit = arguments.length >= 3;
    return this.queueTrackList(tracks, { replaceQueue, startIndex: explicit ? startIndex : null,
      localSelection: explicit });
  }

  queueTrackList(tracks, { replaceQueue = true, startIndex = null, localSelection = false } = {}) {
    const input = Array.isArray(tracks) ? tracks : [];
    const valid = input.map((track, index) => ({track, index}))
      .filter(({track}) => isCatalogTrack(track) && track.playable !== false
        && (!localSelection || track.sourceType === 'device' || isChartReference(track) || track.chartOrigin));
    if (!valid.length) return;
    if (replaceQueue) {
      const selected = valid.findIndex(entry => entry.index === startIndex);
      // Default Play all selects the first playable item; an explicit list
      // occurrence must exist before replacing the current queue.
      if (startIndex !== null && selected < 0) return;
      this.#state.shuffleOrder = null;
      this.#state.queue = valid.map(({track}) => makeQueueEntry(track));
      this.loadAndPlayIndex(Math.max(0, selected), true);
    } else {
      const entries = valid.map(({track}) => makeQueueEntry(track));
      this.#state.queue.push(...entries);
      if (this.shuffleActive) this.#state.shuffleOrder.push(...entries.map(track => track.uid));
      this.#queueChanged();
      this.#persist();
    }
  }

  shuffleTrackList(tracks) {
    const valid = (Array.isArray(tracks) ? tracks : [])
      .filter(track => (track.sourceType === 'device' || track.playlistOrigin || isChartReference(track) || track.chartOrigin || networkMode() === 'offline') && isCatalogTrack(track) && track.playable !== false);
    if (valid.length < 2) return;
    const entries = valid.map(makeQueueEntry);
    ensureQueueUids(entries);
    this.#state.shuffleOrder = entries.map(entry => entry.uid);
    this.#state.queue = randomizedOrder(entries);
    this.loadAndPlayIndex(0, true);
  }

  toggleListShuffle(tracks) {
    if (this.shuffleActive) {
      this.shuffleQueue();
      return;
    }
    const valid = (Array.isArray(tracks) ? tracks : [])
      .filter(track => (track.sourceType === 'device' || track.playlistOrigin || isChartReference(track) || track.chartOrigin || networkMode() === 'offline') && isCatalogTrack(track) && track.playable !== false);
    if (valid.length < 2) return;
    // When the collection is already the queue, keep the current occurrence,
    // current time, running decoder, and played history exactly where they are.
    if (sameTrackList(this.#state.queue, valid)) this.shuffleQueue();
    else this.shuffleTrackList(valid);
  }

  restoreSelection(position = 0) {
    this.#cancelTrackLoad();
    this.#status = this.#state.queue[this.#state.currentIndex] ? 'paused' : 'idle';
    this.#resetAudioSource();
    this.#pendingRestore = Math.max(0, Number(position) || 0);
    this.refreshSelectionView();
    this.#view.updatePlayPauseUI(false);
    this.#queueChanged();
    this.#persist(this.#pendingRestore);
  }

  refreshSelectionView() {
    const item = this.#state.queue[this.#state.currentIndex];
    this.#view.updateDeckUI(item || null);
    if (!this.#audio.src) this.#view.showRestoredPosition?.(this.#pendingRestore, item);
    this.#view.updateTransportAvailability(this);
  }

  stopOnlinePlayback() {
    if (!this.isLoading && this.#audio.src.startsWith('blob:')) return;
    const position = this.#audio.currentTime || this.#attempt?.run?.restoreTime || this.#pendingRestore;
    this.restoreSelection(position);
  }

  refreshDeviceLibrary(previousTrack) {
    if (previousTrack && this.#state.currentIndex < 0) {
      this.restoreSelection(0);
      return;
    }
    this.refreshSelectionView();
    this.#queueChanged();
    this.#persist();
  }

  async loadAndPlayIndex(index, autoPlay = true, restoreTime = 0) {
    const item = this.#state.queue[index];
    if (!isCatalogTrack(item) || item.playable === false) return;
    if (!autoPlay) {
      this.#state.currentIndex = trimQueueHistory(this.#state.queue, index, this.#state.repeatMode);
      this.restoreSelection(restoreTime);
      return;
    }
    const metadata = this.#adaptiveAndroid ? this.#smooth.nextCandidate(item) : undefined;
    return this.#selectAndPlay(index, restoreTime, new Set(), false, metadata);
  }

  #createAttempt(item, failed) {
    return {
      item, uid: item.uid, controller: new AbortController(), failed, listenId: Symbol(), selectedAt: performance.now(),
      chart: Boolean(item.chartOrigin || isChartReference(item)),
      diagnostics: playbackDiagnostics(this.#adaptiveAndroid),
      retryBudget: this.#adaptiveAndroid ? { delays: [300, 700] } : { available: true },
      privateAtStart: privateHistoryEnabled(), historyRevision: privateHistoryRevision()
    };
  }

  async #selectAndPlay(index, restoreTime, failed = new Set(), fadeIn = false, preparedRecordingCandidate, preparedFailure) {
    const item = this.#state.queue[index];
    this.#cancelTrackLoad();
    this.#pendingRestore = 0;
    ensureQueueUids(this.#state.queue);
    this.#state.currentIndex = trimQueueHistory(this.#state.queue, index, this.#state.repeatMode);
    const attempt = this.#createAttempt(item, failed);
    attempt.fadeIn = fadeIn;
    attempt.preparedRecordingCandidate = preparedRecordingCandidate;
    if (preparedFailure) {
      attempt.selectedAt = preparedFailure.selectedAt;
      attempt.preparedFailure = preparedFailure;
    }
    this.#attempt = attempt;
    this.#status = 'loading';
    this.#resetAudioSource();
    this.#view.updateDeckUI(item);
    this.#view.showTrackLoading();
    this.#view.updateTransportAvailability(this);
    this.#queueChanged();
    this.#persist(restoreTime);
    await this.#runAttempt(attempt, restoreTime);
  }

  #currentRun(attempt, run) {
    return Boolean(this.#attempt === attempt && attempt.run === run && !run.closed
      && this.#state.queue[this.#state.currentIndex]?.uid === attempt.uid);
  }

  #networkSignal(attempt) {
    if (attempt.deadline) return attempt.deadline;
    const remaining = Math.max(0, Math.ceil(35000 - (performance.now() - attempt.selectedAt)));
    const controller = attempt.networkController = new AbortController();
    if (!playbackNetworkAvailable()) controller.abort();
    const signal = combineSignals(attempt.controller.signal, controller.signal);
    return attempt.deadline = remaining > 0 ? this.#timeoutSignal(signal, remaining)
      : AbortSignal.abort(new DOMException('Recording startup timed out', 'TimeoutError'));
  }

  async #runAttempt(attempt, restoreTime, previousDetails, resume = false, reattach) {
    const { item, controller, diagnostics } = attempt;
    const selected = attempt.run?.selected;
    attempt.run?.controller.abort();
    const run = resume
      ? { source: this.#audio.src, selected }
      : { restoreTime };
    run.controller = new AbortController();
    attempt.run = run;
    if (this.#adaptiveAndroid && (resume || reattach)) {
      attempt.selectedAt = performance.now();
      attempt.deadline = undefined;
      attempt.retryBudget = { delays: [300, 700] };
    } else if (!this.#adaptiveAndroid && attempt.chart && (!attempt.deadline || resume || reattach)) {
      attempt.deadline = this.#timeoutSignal(controller.signal, 35000);
    }
    let signal = !this.#adaptiveAndroid && attempt.deadline
      ? combineSignals(run.controller.signal, attempt.deadline) : run.controller.signal;
    try {
      if (!previousDetails && !resume) await waitForAbortable(releaseNativePlayback(), signal);
      const candidateSignal = attempt.deadline || controller.signal;
      const details = previousDetails || (resume || reattach ? attempt.details
        : await waitForAbortable(this.#loadTrack(item, signal, { playback: true, diagnostics, candidateSignal,
          adaptiveAndroid: this.#adaptiveAndroid,
          retryBudget: this.#adaptiveAndroid ? attempt.retryBudget : undefined,
          networkSignal: this.#adaptiveAndroid ? () => this.#networkSignal(attempt) : undefined,
          preparedRecordingCandidate: attempt.preparedRecordingCandidate,
          timeoutSignal: this.#timeoutSignal }), signal));
      if (!this.#currentRun(attempt, run)) return;
      attempt.details = details;
      run.network = this.#adaptiveAndroid && !details.blob && !details.local && !details.url?.startsWith('blob:');
      if (run.network) {
        signal = combineSignals(run.controller.signal, this.#networkSignal(attempt));
        signal.throwIfAborted();
        if (!details.sources && details.url) details.sources = [{ url: details.url }];
        details.retryBudget = attempt.retryBudget;
        if (attempt.preparedFailure && details.sources) {
          const { source, error } = attempt.preparedFailure;
          (details.tried ??= new Set()).add(source.url);
          recoverRecordingSource(details, source, error);
          attempt.preparedFailure = undefined;
        }
      }
      if (attempt.chart) {
        details.maxSources = 2;
        if (!this.#adaptiveAndroid) details.retryBudget = attempt.retryBudget;
      }
      if (!resume) {
        const source = reattach?.selected || (!reattach && details.sources && await chooseRecordingAudio(this.#audio, details, signal, {
          timeoutSignal: this.#timeoutSignal, metadataTimeout: attempt.chart || run.network ? 8000 : undefined, diagnostics,
          adaptiveAndroid: this.#adaptiveAndroid
        }));
        if (!this.#currentRun(attempt, run)) {
          if (source?.objectUrl) URL.revokeObjectURL(source.objectUrl);
          return;
        }
        run.selected = source;
        this.#objectUrl = source?.objectUrl || (details.blob && URL.createObjectURL(details.blob));
        if (reattach) this.#audio.src = reattach.source;
        else if (!source) {
          diagnostics?.record('source', { kind: details.temporary ? 'temporary' : details.blob ? 'local' : 'direct' });
          if (diagnostics) {
            const started = performance.now();
            this.#audio.addEventListener('loadedmetadata', () => diagnostics.record('metadata',
              this.#adaptiveAndroid ? { durationMs: Math.round(performance.now() - started) } : undefined),
            { once: true, signal: run.controller.signal });
          }
          this.#audio.src = this.#objectUrl || diagnostics?.sourceUrl(details.url || '') || details.url;
        }
        run.source = this.#audio.src;
        this.#audio.volume = this.#state.volume;
        this.#audio.muted = this.#state.muted;
        if (restoreTime > 0) {
          const seek = () => {
            if (this.#currentRun(attempt, run) && Number.isFinite(this.#audio.duration) && restoreTime < this.#audio.duration) {
              this.#audio.currentTime = restoreTime;
            }
          };
          if (this.#audio.readyState >= 1) seek();
          else this.#audio.addEventListener('loadedmetadata', seek, { once: true, signal: run.controller.signal });
        }
        if (item.sourceType !== 'device' && !isChartReference(item)) {
          for (const field of ['title', 'artist', 'album', 'duration', 'artworkUrl']) {
            item[field] = details[field] || item[field];
          }
        }
        this.#view.updateDeckUI(item);
        if (details.local || source) this.#view.showPlaybackSource('Audio · ' +
          (details.local ? [details.sourceLabel, 'On device'].filter(Boolean).join(' · ') : source.label));
      }
      const startSignal = (attempt.chart && !this.#adaptiveAndroid && (run.selected || details.recoverTemporary)) || run.network
        ? this.#timeoutSignal(signal, 8000) : signal;
      if (attempt.fadeIn) this.#smooth.fadeIn();
      if (this.#adaptiveAndroid && diagnostics && !attempt.firstPlaying) this.#audio.addEventListener('playing', () => {
        if (!this.#currentRun(attempt, run) || run.source !== this.#audio.src) return;
        attempt.firstPlaying = true;
        diagnostics.record('playing');
      }, { once: true, signal: run.controller.signal });
      await waitForAbortable(this.#audio.play(), startSignal);
      if (!this.#currentRun(attempt, run)) return;
      run.started = true;
      diagnostics?.record(this.#adaptiveAndroid ? 'play-resolved' : 'playing');
      this.#playbackStarted(attempt, details);
      attempt.fadeIn = false;
    } catch (error) {
      this.#handleFailure(attempt, run, error);
    }
  }

  #playbackStarted(attempt, details) {
    this.#status = 'playing';
    attempt.failed.clear();
    if (!attempt.logged && !attempt.privateAtStart && attempt.historyRevision === privateHistoryRevision()
        && !privateHistoryEnabled()) this.#onPlayed(details?.matchedTrack || attempt.item);
    attempt.logged = true;
    this.#view.updateTransportAvailability(this);
    this.#queueChanged(false);
    this.#persist();
  }

  #handleFailure(attempt, run, error) {
    if (!this.#currentRun(attempt, run)) return;
    this.#smooth.cancel();
    run.closed = true;
    run.controller.abort();
    const name = error?.name;
    const denied = name === 'NotAllowedError';
    attempt.diagnostics?.record('failed', { code: this.#audio.error?.code || 0,
      phase: run.source ? 'playback' : 'selection', denied, timedOut: name === 'TimeoutError' });
    // Startup deadlines expire during long playback. A later network error
    // needs a fresh request for this occurrence, not a skip to the next one.
    if (this.#adaptiveAndroid && run.started && run.network && !attempt.reconnected
        && (error?.code === 2 || name === 'NetworkError') && playbackNetworkAvailable()) {
      const position = this.#audio.currentTime || run.restoreTime || 0;
      attempt.reconnected = true;
      attempt.selectedAt = performance.now();
      attempt.deadline = undefined;
      attempt.preparedRecordingCandidate = undefined;
      attempt.retryBudget = { delays: [300, 700] };
      attempt.networkController?.abort();
      attempt.diagnostics?.record('retry');
      this.#status = 'loading';
      this.#resetAudioSource();
      this.#view.showTrackLoading();
      this.notifyPlaybackState();
      void this.#runAttempt(attempt, position);
      return;
    }
    if (denied || name === 'AbortError' || error?.code === 1) {
      this.#status = 'paused';
      if (denied) {
        this.#detachRemote(attempt, run);
        this.#view.showPlaybackSource(error.message);
      }
    } else {
      if (attempt.deadline?.aborted) attempt.details?.invalidateTemporary?.();
      // A promoted decoder has no live foreground candidate iterator. On
      // failure build it lazily, preserving position, retry budget and listen.
      const resolveAgain = attempt.fromStandby && run.selected && !attempt.deadline?.aborted;
      if (resolveAgain) {
        attempt.fromStandby = false;
        attempt.selectedAt = performance.now();
        attempt.preparedFailure = { source: run.selected, error };
      }
      const fallback = !resolveAgain && !attempt.deadline?.aborted && run.source
        && recoverRecordingSource(attempt.details, run.selected, error);
      if (resolveAgain || fallback) {
        const time = this.#audio.currentTime || run.restoreTime || 0;
        attempt.diagnostics?.record('retry');
        this.#status = 'loading';
        this.#resetAudioSource();
        this.#view.showTrackLoading();
        this.#view.updateTransportAvailability(this);
        this.notifyPlaybackState();
        void this.#runAttempt(attempt, time, fallback);
        return;
      }
      if (this.#adaptiveAndroid) attempt.diagnostics?.record('skip', { reason: name === 'OfflineRecordingError' ? 'offline'
        : name === 'TimeoutError' || attempt.deadline?.aborted ? 'timeout' : 'sources-exhausted' });
      if (attempt.item.chartOrigin || isChartReference(attempt.item)) globalThis.document?.dispatchEvent(
        new CustomEvent('musicy-chart-unavailable', { detail: { id: attempt.item.id, chartOrigin: attempt.item.chartOrigin } }));
      const offline = name === 'OfflineRecordingError';
      const message = offline ? 'Recording unavailable offline.'
        : (name === 'TimeoutError' || attempt.deadline?.aborted) ? 'Recording took too long to load.'
        : 'No playable full recording found';
      const retry = () => this.#state.queue.includes(attempt.item)
        && this.loadAndPlayIndex(this.#state.queue.indexOf(attempt.item), true, run.restoreTime);
      if (this.#skipFailed(attempt.item, attempt.failed, { message, retry: offline ? undefined : retry })) return;
      this.#pendingRestore = this.#audio.currentTime || run.restoreTime || 0;
      this.#persist(this.#pendingRestore);
      this.#status = 'failed';
      attempt.controller.abort();
      this.#resetAudioSource();
      this.#view.showAlbumatyPlaybackError(attempt.item, message);
      globalThis.document?.dispatchEvent(new CustomEvent('musicy-playback-unavailable',
        { detail: { title: attempt.item.title, message, retry: offline ? undefined : retry } }));
    }
    this.#view.updateTransportAvailability(this);
    this.notifyPlaybackState();
  }

  nextTrackIndex() {
    const next = this.#state.currentIndex + 1;
    if (next < this.#state.queue.length) return next;
    return this.#state.queue.length > 0 && this.#state.repeatMode === 'all' ? 0 : -1;
  }

  togglePlayPause() {
    if (this.#state.queue.length === 0 || this.isLoading) return;
    const native = globalThis.window?.MusicyLocalPlayback;
    const checkpoint = this.#audio.paused ? nativePlaybackCheckpoint(native, this.#state.queue) : null;
    if (checkpoint) {
      this.loadAndPlayIndex(checkpoint.index, true, checkpoint.position);
      return;
    }
    if (this.#state.currentIndex === -1) {
      this.loadAndPlayIndex(0, true);
      return;
    }
    if (!this.#audio.src) {
      const attempt = this.#attempt;
      if (attempt?.suspended && networkMode() !== 'offline') {
        const suspended = attempt.suspended;
        attempt.suspended = undefined;
        this.#status = 'loading';
        this.#view.showTrackLoading();
        this.notifyPlaybackState();
        void this.#runAttempt(attempt, this.#pendingRestore, undefined, false, suspended);
        return;
      }
      this.loadAndPlayIndex(this.#state.currentIndex, true, this.#pendingRestore);
      return;
    }
    if (this.#audio.paused) {
      const attempt = this.#attempt;
      const source = this.#audio.src;
      const index = this.#state.currentIndex;
      releaseNativePlayback().then(() => {
        if (this.#attempt !== attempt || this.#audio.src !== source || this.#state.currentIndex !== index) return;
        if (attempt) {
          attempt.failed = new Set();
          void this.#runAttempt(attempt, 0, undefined, true);
        } else void this.loadAndPlayIndex(index, true, this.#audio.currentTime);
      }).catch(() => {});
    } else {
      this.pausePlayback();
    }
  }

  pausePlayback() {
    this.#smooth.cancel();
    if (this.isLoading) {
      this.restoreSelection(this.#attempt?.run?.restoreTime ?? this.#pendingRestore);
      return;
    }
    const attempt = this.#attempt;
    this.#status = this.#state.queue[this.#state.currentIndex] ? 'paused' : 'idle';
    if (!this.#detachRemote(attempt, attempt?.run)) this.#audio.pause();
    this.notifyPlaybackState();
  }

  #detachRemote(attempt, run) {
    const source = this.#audio.src;
    if (!source || source.startsWith('blob:') || run?.source !== source || this.#audio.ended) return false;
    this.#pendingRestore = this.#audio.currentTime || run.restoreTime || 0;
    attempt.suspended = { source, selected: run.selected };
    run.closed = true;
    run.controller.abort();
    this.#resetAudioSource();
    this.#persist(this.#pendingRestore);
    return true;
  }

  handleAudioEnded() {
    if (!this.#audio.ended || this.isLoading) return;
    if (!this.#adaptiveAndroid && this.#canSmooth() && !this.#isSleepDue(0) && this.#smooth.ended()) return;
    this.playNext(true);
  }

  playNext(fromEnded = false) {
    if (!this.#adaptiveAndroid) this.#smooth.cancel();
    if (fromEnded && this.#beforeTrackEnd?.()) {
      if (this.#adaptiveAndroid) this.#smooth.cancel();
      this.#status = 'paused';
      this.#view.updatePlayPauseUI(false);
      this.notifyPlaybackState();
      return;
    }
    if (this.#state.queue.length === 0) return;
    if (fromEnded && this.#state.repeatMode === 'one') {
      if (this.#adaptiveAndroid) this.#smooth.cancel();
      this.#audio.currentTime = 0;
      const attempt = this.#attempt;
      if (attempt) void this.#runAttempt(attempt, 0, undefined, true);
      return;
    }
    const next = this.nextTrackIndex();
    if (next >= 0) {
      const fadeIn = fromEnded && this.#canSmooth() && (!this.#adaptiveAndroid || Boolean(this.#attempt?.details?.blob));
      const item = this.#state.queue[next];
      const metadata = this.#adaptiveAndroid ? this.#smooth.nextCandidate(item) : undefined;
      if (this.#adaptiveAndroid) {
        if (this.#smooth.pendingHandoff()) return;
        if (fromEnded && this.#canSmooth() && !this.#isSleepDue(0) && this.#smooth.ended()) return;
        const selectedAt = performance.now();
        if (this.#smooth.playPrepared(item, (error, source) => {
          if (error?.name === 'NotAllowedError' || error?.name === 'AbortError' || error?.code === 1) {
            this.#state.currentIndex = trimQueueHistory(this.#state.queue, next, this.#state.repeatMode);
            this.restoreSelection();
            if (error?.name === 'NotAllowedError') this.#view.showPlaybackSource(error.message);
          } else void this.#selectAndPlay(next, 0, new Set(), fadeIn, metadata, source && { error, source, selectedAt });
        })) return;
      }
      void this.#selectAndPlay(next, 0, new Set(), fadeIn, metadata);
    } else if (fromEnded) {
      if (this.#adaptiveAndroid) this.#smooth.cancel();
      this.#status = 'ended';
      this.#view.updatePlayPauseUI(false);
      this.notifyPlaybackState();
    }
  }

  playPrev({ restartCurrent = true } = {}) {
    this.#smooth.cancel();
    if (this.#state.queue.length === 0) return;
    if (restartCurrent && !this.isLoading && this.#audio.currentTime > 4) {
      this.#audio.currentTime = 0;
      return;
    }
    const prev = this.#state.currentIndex > 0 ? this.#state.currentIndex - 1 : (this.#state.repeatMode === 'all' ? this.#state.queue.length - 1 : 0);
    this.loadAndPlayIndex(prev, true);
  }

  moveQueueItem(fromIdx, toIdx) {
    if (!Number.isInteger(fromIdx) || !Number.isInteger(toIdx) || fromIdx < 0 ||
        fromIdx >= this.#state.queue.length || toIdx < 0 ||
        toIdx >= this.#state.queue.length || fromIdx === toIdx) return;
    const [moved] = this.#state.queue.splice(fromIdx, 1);
    this.#state.queue.splice(toIdx, 0, moved);
    if (this.shuffleActive) this.#state.shuffleOrder = moveShuffleOccurrence(
      this.#state.shuffleOrder, this.#state.queue, moved.uid, toIdx - fromIdx);
    if (this.#state.currentIndex === fromIdx) {
      this.#state.currentIndex = toIdx;
    } else if (fromIdx < this.#state.currentIndex && toIdx >= this.#state.currentIndex) {
      this.#state.currentIndex--;
    } else if (fromIdx > this.#state.currentIndex && toIdx <= this.#state.currentIndex) {
      this.#state.currentIndex++;
    }
    this.#queueChanged();
    this.#persist();
  }

  removeQueueItem(idx) {
    if (idx < 0 || idx >= this.#state.queue.length) return;
    const wasCur = idx === this.#state.currentIndex;
    this.#state.queue.splice(idx, 1);
    if (this.#state.queue.length === 0) {
      this.#state.shuffleOrder = null;
      this.#state.currentIndex = -1;
      this.#cancelTrackLoad();
      this.#status = 'idle';
      this.#pendingRestore = 0;
      this.#resetAudioSource();
      this.#view.updateDeckUI(null);
      this.#view.updatePlayPauseUI(false);
    } else if (wasCur) {
      this.loadAndPlayIndex(Math.min(idx, this.#state.queue.length - 1), this.isLoading || !this.#audio.paused);
    } else if (idx < this.#state.currentIndex) {
      this.#state.currentIndex--;
    }
    this.#queueChanged();
    this.#persist();
  }

  shuffleQueue() {
    const queue = this.#state.queue;
    ensureQueueUids(queue);
    const start = Math.max(0, this.#state.currentIndex + 1);
    let upcoming = queue.slice(start);
    if (this.shuffleActive) {
      upcoming = restoreUpcomingOrder(upcoming, this.#state.shuffleOrder);
      this.#state.shuffleOrder = null;
    } else {
      if (!this.canShuffleUpcoming) return;
      this.#state.shuffleOrder = queue.map(t => t.uid);
      upcoming = randomizedOrder(upcoming);
    }
    queue.splice(start, upcoming.length, ...upcoming);
    this.#queueChanged();
    this.#persist();
  }

  clearQueue() {
    this.#state.shuffleOrder = null;
    this.#cancelTrackLoad();
    this.#state.queue = [];
    this.#state.currentIndex = -1;
    this.#status = 'idle';
    this.#pendingRestore = 0;
    this.#resetAudioSource();
    void releaseNativePlayback().catch(() => {});
    this.#view.updateDeckUI(null);
    this.#view.updatePlayPauseUI(false);
    this.#queueChanged();
    this.#persist(0);
  }
}
