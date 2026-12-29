import { combineSignals, waitForAbortable, withTimeout } from './abort.js';
import { isCatalogTrack } from './catalog.js';
import { isChartReference } from './chart-actions.js';
import { nativePlaybackCheckpoint, releaseNativePlayback } from './local-playback.js';
import { playbackDiagnostics } from './playback-diagnostics.js';
import { ensureQueueUids, insertPlayNextOrder, makeQueueEntry, moveShuffleOccurrence,
  randomizedOrder, reconcileShuffleOrder, restoreUpcomingOrder, sameTrackList, trimQueueHistory } from './playback-queue.js';
import { chooseRecordingAudio, recoverRecordingSource } from './recording-audio.js';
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
  #pendingRestore = 0;
  get shuffleActive() { return Array.isArray(this.#state.shuffleOrder); }
  get canShuffleUpcoming() { return this.#state.queue.length - Math.max(0, this.#state.currentIndex + 1) >= 2; }

  #queueChanged() {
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
      uid: item?.uid, id: item?.id,
      chartOrigin: item?.chartOrigin && Object.freeze({ ...item.chartOrigin }),
      status, loading, playing, position, duration, seekable,
      buffering: loading || (playing && this.#audio.readyState < 3)
    });
  }

  notifyPlaybackState(reason) {
    globalThis.document?.dispatchEvent(new CustomEvent('musicy-playback-state', {
      detail: Object.freeze({ ...this.snapshot, reason })
    }));
  }

  handleAudioError() {
    const attempt = this.#attempt;
    const run = attempt?.run;
    // The error property belongs to the currently attached resource. Queued
    // events from a discarded resource do not survive audio.load().
    if (run?.source && run.source === this.#audio.src && this.#audio.error) {
      this.#handleFailure(attempt, run, this.#audio.error);
    }
  }

  #skipFailed(item, failed = new Set()) {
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
    globalThis.document?.dispatchEvent(new CustomEvent('musicy-track-skipped', { detail: { title: item.title } }));
    void this.#selectAndPlay(next, 0, failed);
    return true;
  }

  constructor({ state, audio, view, persist, onQueueChanged, onPlayed, loadTrack, beforeTrackEnd, sleepSetting, sleepHandoff, timeoutSignal = withTimeout }) {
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
    this.#attempt?.controller.abort();
    this.#attempt?.run?.controller.abort();
    this.#attempt = undefined;
  }

  #resetAudioSource() {
    this.#audio.pause();
    this.#audio.removeAttribute('src');
    this.#audio.load();
    if (this.#objectUrl) URL.revokeObjectURL(this.#objectUrl);
    this.#objectUrl = undefined;
  }

  playTrackImmediately(track) {
    if (!isCatalogTrack(track) || track.playable === false) return;
    const existingIdx = this.#state.queue.findIndex((q) => q.id === track.id);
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
      .filter(track => (track.sourceType === 'device' || isChartReference(track) || track.chartOrigin) && isCatalogTrack(track) && track.playable !== false);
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
      .filter(track => (track.sourceType === 'device' || isChartReference(track) || track.chartOrigin) && isCatalogTrack(track) && track.playable !== false);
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
    const position = this.#audio.currentTime || this.#pendingRestore;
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
    return this.#selectAndPlay(index, restoreTime);
  }

  async #selectAndPlay(index, restoreTime, failed = new Set()) {
    const item = this.#state.queue[index];
    this.#cancelTrackLoad();
    this.#pendingRestore = 0;
    ensureQueueUids(this.#state.queue);
    this.#state.currentIndex = trimQueueHistory(this.#state.queue, index, this.#state.repeatMode);
    const attempt = {
      item, uid: item.uid, controller: new AbortController(), failed,
      chart: Boolean(item.chartOrigin || isChartReference(item)),
      diagnostics: playbackDiagnostics(),
      privateAtStart: privateHistoryEnabled(), historyRevision: privateHistoryRevision()
    };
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

  async #runAttempt(attempt, restoreTime, previousDetails, resume = false) {
    const { item, controller, diagnostics } = attempt;
    const selected = attempt.run?.selected;
    attempt.run?.controller.abort();
    const run = resume
      ? { source: this.#audio.src, selected }
      : { restoreTime };
    run.controller = new AbortController();
    attempt.run = run;
    if (attempt.chart && (!attempt.deadline || resume)) {
      attempt.deadline = this.#timeoutSignal(controller.signal, 35000);
    }
    const signal = attempt.deadline
      ? combineSignals(run.controller.signal, attempt.deadline) : run.controller.signal;
    try {
      if (!previousDetails && !resume) await waitForAbortable(releaseNativePlayback(), signal);
      const details = previousDetails || (resume ? attempt.details
        : await waitForAbortable(this.#loadTrack(item, controller.signal, { playback: true, diagnostics }), signal));
      attempt.details = details;
      if (!resume) {
        const source = details.sources && await chooseRecordingAudio(this.#audio, details, signal, {
          timeoutSignal: this.#timeoutSignal, metadataTimeout: attempt.chart ? 8000 : undefined, diagnostics
        });
        if (!this.#currentRun(attempt, run)) {
          if (source?.objectUrl) URL.revokeObjectURL(source.objectUrl);
          return;
        }
        run.selected = source;
        this.#objectUrl = source?.objectUrl || (details.blob && URL.createObjectURL(details.blob));
        if (!source) {
          diagnostics?.record('source', { kind: details.temporary ? 'temporary' : details.blob ? 'local' : 'direct' });
          if (diagnostics) this.#audio.addEventListener('loadedmetadata', () => diagnostics.record('metadata'),
            { once: true, signal: run.controller.signal });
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
      const startSignal = attempt.chart && (run.selected || details.recoverTemporary)
        ? this.#timeoutSignal(signal, 8000) : signal;
      await waitForAbortable(this.#audio.play(), startSignal);
      if (!this.#currentRun(attempt, run)) return;
      run.started = true;
      diagnostics?.record('playing');
      this.#status = 'playing';
      attempt.failed.clear();
      if (!attempt.logged && !attempt.privateAtStart && attempt.historyRevision === privateHistoryRevision()
          && !privateHistoryEnabled()) this.#onPlayed(details?.matchedTrack || item);
      attempt.logged = true;
      this.#view.updateTransportAvailability(this);
      this.#queueChanged();
      this.#persist();
    } catch (error) {
      this.#handleFailure(attempt, run, error);
    }
  }

  #handleFailure(attempt, run, error) {
    if (!this.#currentRun(attempt, run)) return;
    run.closed = true;
    run.controller.abort();
    const name = error?.name;
    const denied = name === 'NotAllowedError' && Boolean(run.source);
    attempt.diagnostics?.record('failed', { code: this.#audio.error?.code || 0,
      phase: run.source ? 'playback' : 'selection', denied, timedOut: name === 'TimeoutError' });
    if (denied || name === 'AbortError' || error?.code === 1) {
      this.#status = 'paused';
      if (denied) this.#view.showPlaybackSource(error.message);
    } else {
      if (run.started) attempt.deadline = undefined;
      const fallback = !attempt.deadline?.aborted && run.source
        && recoverRecordingSource(attempt.details, run.selected);
      if (fallback) {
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
      if (attempt.item.chartOrigin || isChartReference(attempt.item)) globalThis.document?.dispatchEvent(
        new CustomEvent('musicy-chart-unavailable', { detail: { id: attempt.item.id, chartOrigin: attempt.item.chartOrigin } }));
      if (this.#skipFailed(attempt.item, attempt.failed)) return;
      this.#status = 'failed';
      attempt.controller.abort();
      this.#resetAudioSource();
      this.#view.showAlbumatyPlaybackError(attempt.item);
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
    if (this.isLoading) this.restoreSelection(this.snapshot.position);
    else {
      this.#audio.pause();
      this.#status = this.#state.queue[this.#state.currentIndex] ? 'paused' : 'idle';
      this.notifyPlaybackState();
    }
  }

  handleAudioEnded() {
    if (this.#audio.ended && !this.isLoading) this.playNext(true);
  }

  playNext(fromEnded = false) {
    if (fromEnded && this.#beforeTrackEnd?.()) {
      this.#status = 'paused';
      this.#view.updatePlayPauseUI(false);
      this.notifyPlaybackState();
      return;
    }
    if (this.#state.queue.length === 0) return;
    if (fromEnded && this.#state.repeatMode === 'one') {
      this.#audio.currentTime = 0;
      const attempt = this.#attempt;
      if (attempt) void this.#runAttempt(attempt, 0, undefined, true);
      return;
    }
    const next = this.nextTrackIndex();
    if (next >= 0) {
      this.loadAndPlayIndex(next, true);
    } else if (fromEnded) {
      this.#status = 'ended';
      this.#view.updatePlayPauseUI(false);
      this.notifyPlaybackState();
    }
  }

  playPrev({ restartCurrent = true } = {}) {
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
