import { isCatalogTrack } from './catalog.js';
import { makeQueueEntry, trimQueueHistory } from './playback-queue.js';
import { chooseRecordingAudio, nextRecordingSources } from './recording-audio.js';

export class Playback {
  #state;
  #audio;
  #view;
  #persist;
  #onQueueChanged;
  #onPlayed;
  #loadTrack;
  #trackLoad;
  #objectUrl;
  #fallback;

  constructor({ state, audio, view, persist, onQueueChanged, onPlayed, loadTrack }) {
    this.#state = state;
    this.#audio = audio;
    this.#view = view;
    this.#persist = persist;
    this.#onQueueChanged = onQueueChanged;
    this.#onPlayed = onPlayed;
    this.#loadTrack = loadTrack;
  }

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
    this.#state.queue.splice(insertAt, 0, entry);
    this.loadAndPlayIndex(insertAt, true);
  }

  enqueueTrack(track, playIfIdle = true) {
    if (!isCatalogTrack(track) || track.playable === false) return;
    const entry = makeQueueEntry(track);
    this.#state.queue.push(entry);
    const idx = this.#state.queue.length - 1;
    this.#onQueueChanged();
    this.#persist();
    if (playIfIdle && (this.#state.currentIndex === -1 || (this.#audio.paused && !this.#audio.src))) {
      this.loadAndPlayIndex(idx, true);
    }
  }

  playTrackList(tracks, replaceQueue = true) {
    const valid = (tracks || []).filter(isCatalogTrack);
    if (valid.length === 0) return;
    if (replaceQueue) {
      this.#state.queue = valid.map(makeQueueEntry);
      this.loadAndPlayIndex(0, true);
    } else {
      const startIdx = this.#state.queue.length;
      valid.forEach((t) => this.#state.queue.push(makeQueueEntry(t)));
      this.#onQueueChanged();
      this.#persist();
      if (this.#state.currentIndex === -1) {
        this.loadAndPlayIndex(startIdx, true);
      }
    }
  }

  recoverPlayback() {
    if (this.isLoading || !this.#fallback) return false;
    this.loadAndPlayIndex(this.#state.currentIndex, true, this.#audio.currentTime, this.#fallback);
    return true;
  }

  async loadAndPlayIndex(index, autoPlay = true, restoreTime = 0, previousDetails) {
    if (index < 0 || index >= this.#state.queue.length) return;
    const item = this.#state.queue[index];
    if (!isCatalogTrack(item)) return;
    this.#cancelTrackLoad();
    this.#state.currentIndex = trimQueueHistory(this.#state.queue, index, this.#state.repeatMode);
    const request = new AbortController();
    this.#trackLoad = request;
    this.#resetAudioSource();
    this.#view.updateDeckUI(item);
    this.#view.showTrackLoading();
    this.#onQueueChanged();
    this.#persist(restoreTime);
    let details;
    let source;
    try {
      const signal = request.signal;
      details = previousDetails || await this.#loadTrack(item, signal);
      if (details.sources) {
        source = await chooseRecordingAudio(this.#audio, details, request.signal);
      }
      if (this.#trackLoad !== request || this.#state.queue[this.#state.currentIndex] !== item) {
        if (source?.objectUrl) URL.revokeObjectURL(source.objectUrl);
        return;
      }
      item.title = details.title || item.title;
      item.artist = details.artist || item.artist;
      item.album = details.album || item.album;
      item.duration = details.duration || item.duration;
      item.artworkUrl = details.artworkUrl || item.artworkUrl;
    } catch {
      if (this.#trackLoad === request && this.#state.queue[this.#state.currentIndex] === item) {
        this.#view.showAlbumatyPlaybackError(item);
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
    this.#onPlayed(item);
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
    if (this.#state.currentIndex === -1) {
      this.loadAndPlayIndex(0, true);
      return;
    }
    if (!this.#audio.src) {
      this.loadAndPlayIndex(this.#state.currentIndex, true);
      return;
    }
    if (this.#audio.paused) {
      this.#audio.play().catch(() => {});
    } else {
      this.#audio.pause();
    }
  }

  playNext(fromEnded = false) {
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
    if (this.#state.queue.length < 2) return;
    const start = this.#state.repeatMode === 'all' ? 0 : this.#state.currentIndex + 1;
    const curUid = this.#state.queue[this.#state.currentIndex]?.uid || null;
    for (let i = this.#state.queue.length - 1; i > start; i--) {
      const j = start + Math.floor(Math.random() * (i - start + 1));
      [this.#state.queue[i], this.#state.queue[j]] = [this.#state.queue[j], this.#state.queue[i]];
    }
    if (curUid) {
      this.#state.currentIndex = this.#state.queue.findIndex((q) => q.uid === curUid);
    }
    this.#onQueueChanged();
    this.#persist();
  }

  clearQueue() {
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
