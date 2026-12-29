import { isCatalogTrack } from './catalog.js';
import { nativePlaybackCheckpoint, releaseNativePlayback } from './local-playback.js';
import { insertPlayNextOrder, makeQueueEntry, restoreUpcomingOrder, trimQueueHistory } from './playback-queue.js';
import { chooseRecordingAudio, nextRecordingSources } from './recording-audio.js';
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
  #trackLoad;
  #objectUrl;
  #fallback;
  #pendingRestore = 0;
  get shuffleActive() { return Array.isArray(this.#state.shuffleOrder); }

  constructor({ state, audio, view, persist, onQueueChanged, onPlayed, loadTrack, beforeTrackEnd, sleepSetting, sleepHandoff }) {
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
    return Boolean(this.#trackLoad);
  }

  #cancelTrackLoad() {
    this.#trackLoad?.abort();
    this.#trackLoad = undefined;
  }

  #resetAudioSource() {
    this.#fallback = undefined;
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
    this.#onQueueChanged();
    this.#persist();
  }

  enqueueTrack(track, playIfIdle = false) {
    if (!isCatalogTrack(track) || track.playable === false) return;
    const entry = makeQueueEntry(track);
    this.#state.queue.push(entry);
    if (this.shuffleActive) this.#state.shuffleOrder.push(entry.uid);
    const idx = this.#state.queue.length - 1;
    this.#onQueueChanged();
    this.#persist();
    if (playIfIdle && (this.#state.currentIndex === -1 || (this.#audio.paused && !this.#audio.src))) {
      this.loadAndPlayIndex(idx, true);
    }
  }

  playTrackList(tracks, replaceQueue = true) {
    const valid = (tracks || []).filter(track => isCatalogTrack(track) && track.playable !== false);
    if (valid.length === 0) return;
    if (replaceQueue) {
      this.#state.shuffleOrder = null;
      this.#state.queue = valid.map(makeQueueEntry);
      this.loadAndPlayIndex(0, true);
    } else {
      const entries = valid.map(makeQueueEntry);
      this.#state.queue.push(...entries);
      if (this.shuffleActive) this.#state.shuffleOrder.push(...entries.map(track => track.uid));
      this.#onQueueChanged();
      this.#persist();
    }
  }

  recoverPlayback() {
    if (this.isLoading || !this.#fallback) return false;
    this.loadAndPlayIndex(this.#state.currentIndex, true, this.#audio.currentTime, this.#fallback);
    return true;
  }

  restoreSelection(position = 0) {
    this.#cancelTrackLoad();
    this.#resetAudioSource();
    this.#pendingRestore = Math.max(0, Number(position) || 0);
    this.refreshSelectionView();
    this.#view.updatePlayPauseUI(false);
    this.#onQueueChanged();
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
    this.#onQueueChanged();
    this.#persist();
  }

  async loadAndPlayIndex(index, autoPlay = true, restoreTime = 0, previousDetails) {
    if (index < 0 || index >= this.#state.queue.length) return;
    const item = this.#state.queue[index];
    if (!isCatalogTrack(item) || item.playable === false) return;
    if (!autoPlay) {
      this.#state.currentIndex = trimQueueHistory(this.#state.queue, index, this.#state.repeatMode);
      this.restoreSelection(restoreTime);
      return;
    }
    this.#pendingRestore = 0;
    this.#cancelTrackLoad();
    this.#state.currentIndex = trimQueueHistory(this.#state.queue, index, this.#state.repeatMode);
    const request = new AbortController();
    const privateAtStart = privateHistoryEnabled();
    const historyRevision = privateHistoryRevision();
    this.#trackLoad = request;
    this.#resetAudioSource();
    this.#view.updateDeckUI(item);
    this.#view.showTrackLoading();
    this.#onQueueChanged();
    this.#persist(restoreTime);
    let details;
    let source;
    try {
      await releaseNativePlayback();
      request.signal.throwIfAborted();
      const signal = request.signal;
      details = previousDetails || await this.#loadTrack(item, signal);
      if (details.sources) {
        source = await chooseRecordingAudio(this.#audio, details, request.signal);
      }
      if (this.#trackLoad !== request || this.#state.queue[this.#state.currentIndex] !== item) {
        if (source?.objectUrl) URL.revokeObjectURL(source.objectUrl);
        return;
      }
      if (item.sourceType !== 'device') {
        item.title = details.title || item.title;
        item.artist = details.artist || item.artist;
        item.album = details.album || item.album;
        item.duration = details.duration || item.duration;
        item.artworkUrl = details.artworkUrl || item.artworkUrl;
      }
    } catch (error) {
      if (this.#trackLoad === request && this.#state.queue[this.#state.currentIndex] === item) {
        if (error?.name === 'NotAllowedError') {
          this.#view.showPlaybackSource(error.message);
          this.#view.updatePlayPauseUI(false);
        } else this.#view.showAlbumatyPlaybackError(item);
      }
      return;
    } finally {
      if (this.#trackLoad === request) {
        this.#trackLoad = undefined;
        this.#view.updateTransportAvailability(this);
      }
    }
    this.#fallback = nextRecordingSources(details, source);
    if (source?.objectUrl) this.#objectUrl = source.objectUrl;
    if (details.blob) this.#objectUrl = URL.createObjectURL(details.blob);
    if (!source) this.#audio.src = this.#objectUrl || details.url;
    this.#audio.volume = this.#state.volume;
    this.#audio.muted = this.#state.muted;

    if (restoreTime > 0) {
      const seek = () => {
        if (this.#state.queue[this.#state.currentIndex] === item && Number.isFinite(this.#audio.duration) && restoreTime < this.#audio.duration) {
          this.#audio.currentTime = restoreTime;
        }
      };
      if (this.#audio.readyState >= HTMLMediaElement.HAVE_METADATA) seek();
      else this.#audio.addEventListener('loadedmetadata', seek, { once: true });
    }

    this.#view.updateDeckUI(item);
    if (details.local || source) this.#view.showPlaybackSource('Audio · '+(details.local ? [details.sourceLabel, 'On device'].filter(Boolean).join(' · ') : source.label));
    this.#onQueueChanged();
    if (!privateAtStart && historyRevision === privateHistoryRevision() && !privateHistoryEnabled()) this.#onPlayed(item);
    this.#persist(restoreTime);

    if (autoPlay) {
      try {
        await this.#audio.play();
      } catch (error) {
        if (this.#state.queue[this.#state.currentIndex] === item && !request.signal.aborted) {
          if (error.name==='NotSupportedError' && this.recoverPlayback()) return;
          this.#view.updatePlayPauseUI(false);
        }
      }
    } else {
      this.#view.updatePlayPauseUI(false);
    }
  }

  nextTrackIndex() {
    const next = this.#state.currentIndex + 1;
    if (next < this.#state.queue.length) return next;
    return this.#state.queue.length > 0 && this.#state.repeatMode === 'all' ? 0 : -1;
  }

  togglePlayPause() {
    if (this.#state.queue.length === 0 || this.#trackLoad) return;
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
      const source = this.#audio.src;
      const selected = this.#state.queue[this.#state.currentIndex];
      releaseNativePlayback().then(() => {
        if (!this.isLoading && this.#audio.src === source && this.#state.queue[this.#state.currentIndex] === selected) {
          return this.#audio.play();
        }
      }).catch(() => {});
    } else {
      this.#audio.pause();
    }
  }

  pausePlayback() {
    if (this.#trackLoad) this.restoreSelection(this.#audio.currentTime || 0);
    else this.#audio.pause();
  }

  playNext(fromEnded = false) {
    if (fromEnded && this.#beforeTrackEnd?.()) {
      this.#view.updatePlayPauseUI(false);
      return;
    }
    if (this.#state.queue.length === 0) return;
    if (fromEnded && this.#state.repeatMode === 'one') {
      this.#audio.currentTime = 0;
      this.#audio.play().catch(() => {});
      return;
    }
    const next = this.nextTrackIndex();
    if (next >= 0) {
      this.loadAndPlayIndex(next, true);
    } else if (fromEnded) {
      this.#view.updatePlayPauseUI(false);
    }
  }

  playPrev({ restartCurrent = true } = {}) {
    if (this.#state.queue.length === 0) return;
    if (restartCurrent && this.#audio.currentTime > 4) {
      this.#audio.currentTime = 0;
      return;
    }
    const prev = this.#state.currentIndex > 0 ? this.#state.currentIndex - 1 : (this.#state.repeatMode === 'all' ? this.#state.queue.length - 1 : 0);
    this.loadAndPlayIndex(prev, true);
  }

  moveQueueItem(fromIdx, toIdx) {
    if (toIdx < 0 || toIdx >= this.#state.queue.length || fromIdx === toIdx) return;
    const [moved] = this.#state.queue.splice(fromIdx, 1);
    this.#state.queue.splice(toIdx, 0, moved);
    if (this.#state.currentIndex === fromIdx) {
      this.#state.currentIndex = toIdx;
    } else if (fromIdx < this.#state.currentIndex && toIdx >= this.#state.currentIndex) {
      this.#state.currentIndex--;
    } else if (fromIdx > this.#state.currentIndex && toIdx <= this.#state.currentIndex) {
      this.#state.currentIndex++;
    }
    this.#onQueueChanged();
    this.#persist();
  }

  removeQueueItem(idx) {
    if (idx < 0 || idx >= this.#state.queue.length) return;
    const wasCur = idx === this.#state.currentIndex;
    this.#state.queue.splice(idx, 1);
    if (this.#state.queue.length === 0) {
      this.#state.currentIndex = -1;
      this.#cancelTrackLoad();
      this.#resetAudioSource();
      this.#view.updateDeckUI(null);
      this.#view.updatePlayPauseUI(false);
    } else if (wasCur) {
      this.loadAndPlayIndex(Math.min(idx, this.#state.queue.length - 1), !this.#audio.paused);
    } else if (idx < this.#state.currentIndex) {
      this.#state.currentIndex--;
    }
    this.#onQueueChanged();
    this.#persist();
  }

  shuffleQueue() {
    const queue = this.#state.queue;
    const start = Math.max(0, this.#state.currentIndex + 1);
    let upcoming = queue.slice(start);
    if (this.shuffleActive) {
      upcoming = restoreUpcomingOrder(upcoming, this.#state.shuffleOrder);
      this.#state.shuffleOrder = null;
    } else {
      if (upcoming.length < 2) return;
      this.#state.shuffleOrder = upcoming.map(t => t.uid);
      for (let i = upcoming.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [upcoming[i], upcoming[j]] = [upcoming[j], upcoming[i]];
      }
    }
    queue.splice(start, upcoming.length, ...upcoming);
    this.#onQueueChanged();
    this.#persist();
  }

  clearQueue() {
    this.#state.shuffleOrder = null;
    this.#cancelTrackLoad();
    this.#state.queue = [];
    this.#state.currentIndex = -1;
    this.#resetAudioSource();
    this.#view.updateDeckUI(null);
    this.#view.updatePlayPauseUI(false);
    this.#onQueueChanged();
    this.#persist(0);
  }
}
