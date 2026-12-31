import { authorizedTransitionStream, isPlaybackRoute } from './recording-audio.js';
import { durationMatches } from './recording-match.js';

const MAX_SILENCE = 5;
const MIN_SILENCE = 0.8;
const EDGE_MARGIN = 0.15;
const PCM_LIMIT = 10 ** (-50 / 20) * 32768;
const MIX_SECONDS = 2;
const FADE_SECONDS = 0.75;
const LEGACY_ONLINE_PREP_SECONDS = MIX_SECONDS + 4;
const LEGACY_ONLINE_TIMEOUT_MS = 6500;
const ONLINE_SEARCH_TIMEOUT_MS = 8500;
const ONLINE_BUFFER_TIMEOUT_MS = 8000;
const EARLY_STABLE_SECONDS = 2;
const CURRENT_BUFFER_SECONDS = 5;
const NEXT_BUFFER_SECONDS = 2;
const STANDBY_BUFFER_SECONDS = 5;
const SKIP_FADE_SECONDS = 0.22;
const READY_PLAY_TIMEOUT_MS = 2000;
const SHORT_OVERLAP = 0.5;
const ANDROID_OVERLAP = 1.5;
const LONG_OVERLAP = 10;
const TAIL_WINDOW = 20;
// Encoded media timestamps can start a few milliseconds after zero.
const TIMESTAMP_SLOP = 0.05;
const MIN_OVERLAP = 0.15;
const BUFFER_PADDING = 0.5;
const RMS_WINDOW = 0.05;
const SPECTRUM_WINDOW = 0.1;
const SPECTRUM_BANDS = 24;
const QUIET_RMS = 10 ** (-50 / 20);
const INTRO_PROBE_WINDOWS = 12;
const INTRO_PROBE_SECONDS = 1;
const INTRO_PROBE_TIMEOUT_MS = 1500;
const corsRejectedOrigins = new Set();

export function rmsWindows(channels, sampleRate) {
  if (!channels?.length || !(sampleRate >= 20)) return [];
  const size = Math.round(sampleRate * RMS_WINDOW);
  const count = Math.floor(Math.min(...channels.map(channel => channel.length)) / size);
  return Array.from({ length: count }, (_, window) => {
    let energy = 0;
    for (const channel of channels) {
      for (let frame = window * size; frame < (window + 1) * size; frame++) {
        energy += channel[frame] ** 2;
      }
    }
    return Math.sqrt(energy / (channels.length * size));
  });
}

function trustedWindows(samples, max) {
  return Array.isArray(samples) && samples.length <= max &&
    samples.every(rms => Number.isFinite(rms) && rms >= 0 && rms <= 1) ? samples : [];
}

function meanEnergy(samples) {
  return samples.reduce((sum, rms) => sum + rms, 0) / samples.length;
}

export function outroRepetition(spectrum) {
  for (const phraseSeconds of [4, 3.5, 3, 2.5, 2]) {
    const count = Math.round(phraseSeconds / SPECTRUM_WINDOW);
    if (spectrum.length < count * 2) continue;
    const start = spectrum.length - count * 2;
    const meansA = new Float64Array(SPECTRUM_BANDS);
    const meansB = new Float64Array(SPECTRUM_BANDS);
    const pairs = [];
    let rmsA = 0;
    let rmsB = 0;
    for (let i = 0; i < count; i++) {
      const a = spectrum[start + i];
      const b = spectrum[start + i + count];
      if (b.slot - a.slot !== count || !a.bands || !b.bands) continue;
      pairs.push([a.bands, b.bands]);
      rmsA += a.rms;
      rmsB += b.rms;
      for (let band = 0; band < SPECTRUM_BANDS; band++) {
        meansA[band] += a.bands[band];
        meansB[band] += b.bands[band];
      }
    }
    if (pairs.length < count * 0.7 || rmsA <= 0 || rmsB > rmsA * 0.6) continue;
    let dot = 0;
    let normA = 0;
    let normB = 0;
    for (const [a, b] of pairs) {
      for (let band = 0; band < SPECTRUM_BANDS; band++) {
        const centeredA = a[band] - meansA[band] / pairs.length;
        const centeredB = b[band] - meansB[band] / pairs.length;
        dot += centeredA * centeredB;
        normA += centeredA ** 2;
        normB += centeredB ** 2;
      }
    }
    if (Math.min(normA, normB) / pairs.length < 0.001) continue;
    if (dot / Math.sqrt(normA * normB) > 0.8) return phraseSeconds;
  }
}

export function adaptiveOverlap(outro, intro, repeatedPhraseSeconds = 0) {
  const end = outro.slice(-240);
  const start = intro.slice(0, 80);
  if (end.length < INTRO_PROBE_WINDOWS) return SHORT_OVERLAP;
  const earlyEnd = meanEnergy(end.slice(0, 12));
  const lateEnd = meanEnergy(end.slice(-12));
  if (lateEnd > 0.04) return SHORT_OVERLAP;
  let quiet = 0;
  while (quiet < end.length && end[end.length - 1 - quiet] < QUIET_RMS) quiet++;
  const silence = quiet >= INTRO_PROBE_WINDOWS ? quiet * RMS_WINDOW - EDGE_MARGIN : 0;
  if (start.length < INTRO_PROBE_WINDOWS) {
    const decline = 1 - lateEnd / Math.max(earlyEnd, 0.04);
    return earlyEnd > 0.04 && decline >= 0.4 ? SHORT_OVERLAP + decline * 0.5 : SHORT_OVERLAP;
  }
  const earlyStart = meanEnergy(start.slice(0, INTRO_PROBE_WINDOWS));
  if (earlyStart <= 0.04) {
    return Math.min(4, Math.max(repeatedPhraseSeconds, 2 + Math.max(silence, 1 - lateEnd / Math.max(earlyEnd, 0.04))));
  }
  return SHORT_OVERLAP;
}

// Require a sustained fall from a clearly audible passage. A quiet track,
// missing capture, or a single gap between phrases is not enough evidence.
export function hasFadedOutro(tail, intro) {
  if (tail.length < 6 / RMS_WINDOW || (intro.length && meanEnergy(intro) > 0.04)) return false;
  const baseline = meanEnergy(tail.slice(0, 2 / RMS_WINDOW));
  if (baseline < 0.005) return false;
  const quiet = tail.slice(-2.5 / RMS_WINDOW);
  return quiet.some(level => level > 0) && quiet.every(level => level <= Math.min(0.012, baseline / 6));
}

function bufferedThrough(element, start, seconds) {
  if (element.readyState < 3 || !element.buffered || !Number.isFinite(start)) return 0;
  const buffered = element.buffered;
  for (let i = 0; i < buffered.length; i++) {
    if (buffered.start(i) <= start + TIMESTAMP_SLOP && buffered.end(i) > start) {
      return Math.min(seconds, buffered.end(i) - start);
    }
  }
  return 0;
}

function matchesStandbyDuration(staged) {
  const { source, element, next } = staged;
  if (!Number.isFinite(element.duration) || element.duration <= 0) return false;
  if (staged.local) return true;
  if (source.duration > 0) return durationMatches(Number(source.duration), element.duration);
  return isPlaybackRoute(source) && /^yt-[\w-]{11}$/.test(next.id)
    && source.url.startsWith('/api/youtube-audio/' + next.id.slice(3) + '?');
}

// Read an eligible, already playing media stream without routing playback through Web Audio.
function canCapture(audio) {
  return (globalThis.AudioContext || globalThis.webkitAudioContext) && typeof audio.captureStream === 'function';
}

function captureEnergy(audio, unavailable = () => {}, captureSpectrum = false) {
  if (!canCapture(audio)) {
    unavailable('capture-unsupported');
    return;
  }
  const AudioContext = globalThis.AudioContext || globalThis.webkitAudioContext;
  let stream, context;
  const stop = () => {
    for (const track of stream?.getTracks() || []) track.stop();
    if (context) void context.close().catch(() => {});
  };
  try {
    stream = audio.captureStream();
    context = new AudioContext();
    const source = context.createMediaStreamSource(stream);
    const analyser = context.createAnalyser();
    const size = Math.round(context.sampleRate * RMS_WINDOW);
    analyser.fftSize = 2 ** Math.ceil(Math.log2(size));
    const samples = new Float32Array(analyser.fftSize);
    const frequencies = captureSpectrum && typeof analyser.getFloatFrequencyData === 'function'
      ? new Float32Array(analyser.frequencyBinCount) : undefined;
    const firstBin = Math.ceil(100 * analyser.fftSize / context.sampleRate);
    const lastBin = Math.min(frequencies?.length || 0, Math.floor(6400 * analyser.fftSize / context.sampleRate) + 1);
    const bins = frequencies && Int8Array.from({ length: Math.max(0, lastBin - firstBin) }, (_, i) => {
      const hz = (firstBin + i) * context.sampleRate / analyser.fftSize;
      return Math.min(SPECTRUM_BANDS - 1, Math.floor(SPECTRUM_BANDS * Math.log2(hz / 100) / 6));
    });
    if (frequencies) analyser.smoothingTimeConstant = 0;
    source.connect(analyser);
    if (context.state === 'suspended') void context.resume().catch(() => {});
    return {
      readable() {
        const track = stream.getAudioTracks()[0];
        return context.state === 'running' && track && !track.muted && track.readyState === 'live';
      },
      read() {
        if (!this.readable()) return;
        analyser.getFloatTimeDomainData(samples);
        return rmsWindows([samples.subarray(samples.length - size)], context.sampleRate)[0];
      },
      spectrum() {
        if (!frequencies || !this.readable()) return;
        analyser.getFloatFrequencyData(frequencies);
        const bands = new Float32Array(SPECTRUM_BANDS);
        let total = 0;
        for (let i = 0; i < bins.length; i++) {
          const energy = 10 ** (frequencies[firstBin + i] / 10);
          if (!Number.isFinite(energy)) continue;
          bands[bins[i]] += energy;
          total += energy;
        }
        if (!total) return;
        for (let band = 0; band < SPECTRUM_BANDS; band++) bands[band] /= total;
        return bands;
      },
      stop
    };
  } catch (error) {
    unavailable(error?.name === 'SecurityError' ? 'capture-opaque' : 'capture-error');
    stop();
  }
}

export async function pcmSilenceEdges(blob) {
  const header = new DataView(await blob.slice(0, 65536).arrayBuffer());
  const tag = offset => String.fromCharCode(...new Uint8Array(header.buffer, offset, 4));
  const empty = { lead: 0, tail: 0 };
  if (header.byteLength < 44 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE'
      || header.getUint32(4, true) + 8 !== blob.size) return empty;
  let channels, rate, offset, length;
  for (let i = 12; i + 8 <= header.byteLength;) {
    const size = header.getUint32(i + 4, true);
    const body = i + 8;
    if (tag(i) === 'fmt ' && size >= 16 && body + 16 <= header.byteLength) {
      channels = header.getUint16(body + 2, true);
      rate = header.getUint32(body + 4, true);
      if (header.getUint16(body, true) !== 1 || header.getUint16(body + 14, true) !== 16
          || ![1, 2].includes(channels) || rate < 8000 || rate > 48000
          || header.getUint16(body + 12, true) !== channels * 2) return empty;
    }
    if (tag(i) === 'data') {
      offset = body;
      length = size;
      break;
    }
    i = body + size + (size % 2);
  }
  if (!rate || !length || offset + length > blob.size || length % (channels * 2)) return empty;
  const frameBytes = channels * 2;
  const frames = Math.min(Math.floor(length / frameBytes / 2), MAX_SILENCE * rate);
  async function readEdge(start, backwards) {
    const pcm = new DataView(await blob.slice(start, start + frames * frameBytes).arrayBuffer());
    let quiet = 0;
    while (quiet < frames) {
      const frame = (backwards ? frames - quiet - 1 : quiet) * frameBytes;
      if (Math.abs(pcm.getInt16(frame, true)) >= PCM_LIMIT
          || (channels === 2 && Math.abs(pcm.getInt16(frame + 2, true)) >= PCM_LIMIT)) break;
      quiet++;
    }
    const seconds = quiet / rate;
    return seconds >= MIN_SILENCE ? seconds - EDGE_MARGIN : 0;
  }
  const [lead, tail] = await Promise.all([
    readEdge(offset, false), readEdge(offset + length - frames * frameBytes, true)
  ]);
  return { lead, tail };
}

// Keep app controls and transport listeners bound to the currently audible element.
export function createPlaybackOutput(first, createAudio = () => new Audio()) {
  let active = first;
  let standby;
  const events = new EventTarget();
  const listening = new Set();
  function relay(element, type) {
    element.addEventListener(type, event => {
      if (active === element) events.dispatchEvent(new Event(event.type));
    });
  }
  const output = {
    addEventListener(type, listener, options) {
      if (!listening.has(type)) {
        listening.add(type);
        relay(active, type);
        if (standby) relay(standby, type);
      }
      events.addEventListener(type, listener, options);
    },
    removeEventListener: events.removeEventListener.bind(events),
    standby() {
      if (!standby) {
        standby = createAudio();
        for (const type of listening) relay(standby, type);
      }
      return standby;
    },
    promote(element) {
      if (element !== standby) return false;
      [active, standby] = [standby, active];
      standby.pause();
      standby.removeAttribute('src');
      standby.crossOrigin = null;
      standby.load();
      return true;
    }
  };
  return new Proxy(output, {
    get(target, key) {
      if (key in target) return target[key];
      const value = active[key];
      return typeof value === 'function' ? value.bind(active) : value;
    },
    set(_target, key, value) {
      active[key] = value;
      return true;
    }
  });
}

export function androidAdaptivePlayback() {
  return globalThis.navigator?.userAgent?.includes('MusicyAndroid') === true;
}

export function createSmoothPlayback({ audio, settings, getNext, loadLocal, loadOnline,
  adaptiveOnline = androidAdaptivePlayback(), onlineAllowed = () => false, getCurrent = () => undefined, getCurrentSource = () => undefined,
  earlyOnline = false, overlapSeconds, fadeSeconds = overlapSeconds, loadRecordingCandidate, isChart = () => false, getNextIdentity = () => undefined,
  canMix = () => true, canPrepare = () => true, canOverlap = () => true, diagnostics = () => undefined, onHandoff }) {
  let mix;
  let lastReadySeconds = 6;
  let lastOverlapSeconds = SHORT_OVERLAP;
  const prepSeconds = () => overlapSeconds && canMix() ? overlapSeconds() + 8
    : Math.max(earlyOnline && canMix() ? 16 : 8,
    Math.min(18, Math.ceil(lastReadySeconds + lastOverlapSeconds + 2)));
  let fadeStart;
  let fadingOut = false;
  let blockedNext;
  let triedOnline;
  let stableStart;
  let frame;
  function stopFrame() {
    if (frame !== undefined) globalThis.cancelAnimationFrame?.(frame);
    frame = undefined;
  }
  function animate(outgoing) {
    if (frame !== undefined || !globalThis.requestAnimationFrame) return;
    frame = requestAnimationFrame(() => { frame = undefined; tick(outgoing); });
  }
  const levels = () => {
    const { volume, muted } = settings();
    return { volume, muted };
  };
  let primary = 1;
  let secondary = 0;
  function apply(gain, secondaryGain = 0) {
    primary = gain;
    secondary = secondaryGain;
    const { volume, muted } = levels();
    audio.muted = muted;
    audio.volume = Math.min(1, volume * gain);
    if (mix?.element) {
      mix.element.muted = muted;
      mix.element.volume = Math.min(1, volume * secondaryGain);
    }
  }
  function cancel() {
    stopFrame();
    stableStart = undefined;
    if (!mix && fadeStart === undefined && !fadingOut) return;
    const previous = mix;
    mix = undefined;
    fadeStart = undefined;
    fadingOut = false;
    if (previous) {
      // A pause, seek or network change may cancel a healthy reservation.
      // Re-arm once the same occurrence is stable again.
      if (earlyOnline && previous.online) triedOnline = undefined;
      previous.controller.abort();
      previous.metadataController?.abort();
      clearTimeout(previous.metadataTimeout);
      releaseStandby(previous);
      if (previous.url) URL.revokeObjectURL(previous.url);
    }
    apply(1);
  }
  function stopProbe(staged) {
    if (!staged.probe) return;
    clearTimeout(staged.probe.timeout);
    staged.probe.capture.stop();
    staged.probe = undefined;
  }
  function releaseStandby(staged) {
    clearTimeout(staged.timeout);
    staged.mediaController?.abort();
    staged.capture?.stop();
    staged.capture = undefined;
    stopProbe(staged);
    recordTransfer(staged, true);
    staged.source = undefined;
    const { element } = staged;
    staged.element = undefined;
    if (element) {
      element.pause();
      element.removeAttribute('src');
      element.crossOrigin = null;
      element.load();
    }
  }
  function prepare(next, outgoing, speculative) {
    const staged = { next, current: getCurrent(), identity: getNextIdentity(), speculative,
      controller: new AbortController(), lead: 0, tail: 0 };
    mix = staged;
    void (async () => {
      let local;
      try { local = await loadLocal(next, staged.controller.signal); }
      catch (error) { if (error?.name !== 'OfflineRecordingError') return; }
      if (!valid(staged)) return;
      if (!(local?.blob instanceof Blob) || !local.blob.size) {
        staged.missingLocal = true;
        if (speculative && onlineAllowed() && next.sourceType !== 'device') prepareOnline(staged);
        return;
      }
      staged.local = local;
      prepareLocal(staged, outgoing);
    })();
  }
  function prepareLocal(staged, outgoing) {
    void (async () => {
      const { local } = staged;
      const element = audio.standby();
      element.volume = 0;
      if (element.volume !== 0 || !Number.isFinite(audio.volume)) return;
      const [incomingEdges, outgoingEdges] = overlapSeconds ? [{}, {}] : await Promise.all([
        pcmSilenceEdges(local.blob).catch(() => ({})),
        outgoing ? pcmSilenceEdges(outgoing).catch(() => ({})) : {}
      ]);
      if (!valid(staged)) return;
      staged.element = element;
      staged.url = URL.createObjectURL(local.blob);
      staged.lead = incomingEdges.lead || 0;
      staged.tail = outgoingEdges.tail || 0;
      if (earlyOnline) {
        staged.diagnostics = diagnostics();
        if (!overlapSeconds) prepareAnalysis(staged);
      }
      element.muted = levels().muted;
      element.preload = 'auto';
      element.src = staged.url;
      element.load();
    })().catch(() => {});
  }
  function prepareAnalysis(staged) {
    staged.intro = trustedWindows(staged.source?.transitionAnalysis?.intro, 80);
    staged.probeOutcome = staged.intro.length ? 'provided' : 'not-attempted';
    staged.probeSampleCount = 0;
    const currentSource = getCurrentSource();
    staged.outro = authorizedTransitionStream(currentSource)
      ? trustedWindows(currentSource.transitionAnalysis?.outro, earlyOnline ? 240 : 120) : [];
    staged.liveTail = [];
    staged.captureEligible = (earlyOnline || !staged.outro.length) && (authorizedTransitionStream(currentSource)
      || (earlyOnline && (isPlaybackRoute(currentSource) || audio.src?.startsWith('blob:'))));
    staged.liveSpectrum = [];
  }
  function valid(staged) {
    return mix === staged && !staged.controller.signal.aborted && staged.next === getNext()
      && staged.current === getCurrent() && staged.identity === getNextIdentity()
      && (!staged.speculative || canPrepare(staged.next))
      && (!staged.online || onlineAllowed());
  }
  function recordTransfer(staged, wasted = false) {
    if (!staged.source || !staged.diagnostics) return;
    const transfers = globalThis.performance?.getEntriesByName?.(staged.source.url, 'resource') || [];
    const bytes = transfers.filter(entry => entry.startTime >= staged.mediaStarted)
      .reduce((sum, entry) => sum + entry.transferSize, 0);
    staged.diagnostics.record('transition-transfer', bytes > 0 ? { bytes, wasted } : { reason: 'bytes-unavailable', wasted });
  }
  async function prepareMetadata(staged) {
    if (!loadRecordingCandidate) return;
    const controller = new AbortController();
    staged.metadataController = controller;
    const started = performance.now();
    staged.metadataTimeout = setTimeout(() => controller.abort(), ONLINE_SEARCH_TIMEOUT_MS);
    try {
      const candidate = await loadRecordingCandidate(staged.next, controller.signal);
      if (!controller.signal.aborted && valid(staged) && candidate) {
        staged.nextCandidate = candidate;
        staged.diagnostics?.record('transition-metadata-ready', { durationMs: Math.round(performance.now() - started) });
        return candidate.source;
      }
    } catch {
      // The foreground resolver owns retries and availability notices.
    } finally {
      clearTimeout(staged.metadataTimeout);
    }
  }
  function prepareOnline(staged) {
    triedOnline = staged.next;
    staged.online = true;
    staged.diagnostics = adaptiveOnline ? diagnostics() : undefined;
    const controller = new AbortController();
    staged.mediaController = controller;
    const started = performance.now();
    const expire = reason => {
      if (mix !== staged) return;
      staged.diagnostics?.record('transition-cancelled', { reason });
      if (earlyOnline && valid(staged) && !staged.manual) {
        stopFrame();
        releaseStandby(staged);
        apply(1);
      } else cancel();
    };
    staged.timeout = setTimeout(() => expire('lookup-timeout'),
      adaptiveOnline ? ONLINE_SEARCH_TIMEOUT_MS : LEGACY_ONLINE_TIMEOUT_MS);
    void (async () => {
      // Prefer exactly the source foreground playback would use. Chart rows
      // can share a validated same-origin route, never an unrelated lookup.
      const candidate = earlyOnline && loadRecordingCandidate ? await prepareMetadata(staged) : undefined;
      if (controller.signal.aborted || !valid(staged)) return;
      const proxy = isPlaybackRoute(candidate);
      staged.proxy = proxy;
      staged.mobile = proxy && staged.nextCandidate.mobile;
      const source = proxy ? candidate : (!earlyOnline || !isChart(staged.next))
        && loadOnline && await loadOnline(staged.next, controller.signal);
      if (mix !== staged || controller.signal.aborted) return;
      if (!valid(staged)) return expire('selection-or-network');
      if (adaptiveOnline) clearTimeout(staged.timeout);
      if (!proxy && !authorizedTransitionStream(source)) return expire('ineligible-source');
      const element = audio.standby();
      element.volume = 0;
      if (element.volume !== 0 || !Number.isFinite(audio.volume)) return expire('volume-control');
      staged.element = element;
      staged.source = source;
      if (!adaptiveOnline) {
        element.muted = levels().muted;
        element.preload = 'metadata';
        element.src = source.url;
        element.load();
        return;
      }
      if (!overlapSeconds) prepareAnalysis(staged);
      const origin = proxy ? undefined : new URL(source.url).origin;
      let corsPending = !overlapSeconds && !proxy && (!earlyOnline || canMix()) && Boolean(canCapture(element)) && !corsRejectedOrigins.has(origin);
      const plainStream = () => {
        if (!corsPending || !valid(staged)) return false;
        corsPending = false;
        corsRejectedOrigins.add(origin);
        element.removeAttribute('src');
        element.crossOrigin = null;
        element.src = source.url;
        element.load();
        return true;
      };
      const ready = () => {
        if (mix !== staged) return;
        if (!valid(staged)) return expire('selection-or-network');
        if (element.error) {
          if (staged.manual) return staged.manual.fail(element.error);
          if (element.error.code !== 4 || !plainStream()) expire('media-error');
          return;
        }
        if (element.readyState >= 1 && Number.isFinite(element.duration) && element.duration > 0) {
          corsPending = false;
          if (!matchesStandbyDuration(staged)) {
            if (staged.manual) return staged.manual.fail(new Error('Standby duration changed'));
            return expire('duration-mismatch');
          }
          if (proxy && !staged.manual) clearTimeout(staged.timeout);
        }
        const bufferedSeconds = bufferedThrough(element, 0, 18);
        if (proxy && element.paused && !staged.starting && !staged.manual && !(overlapSeconds && canMix() && staged.requestedBuffer)
            && bufferedSeconds >= (staged.mobile ? NEXT_BUFFER_SECONDS : STANDBY_BUFFER_SECONDS)) {
          // Hint only. The browser controls byte ranges and may read ahead.
          element.preload = 'metadata';
        }
        if (!staged.ready && bufferedSeconds >= (earlyOnline ? NEXT_BUFFER_SECONDS : MIN_OVERLAP + BUFFER_PADDING)) {
          if (!staged.manual) clearTimeout(staged.timeout);
          staged.ready = true;
          lastReadySeconds = (performance.now() - started) / 1000;
          staged.diagnostics?.record('transition-ready', { durationMs: Math.round(lastReadySeconds * 1000),
            bufferedSeconds });
        }
      };
      const options = { signal: controller.signal };
      for (const event of ['loadedmetadata', 'canplay', 'progress', 'error', 'durationchange']) {
        element.addEventListener(event, ready, options);
      }
      element.addEventListener('waiting', () => {
        if (staged.manual && element.readyState < 3 && !(staged.proxy && !staged.started)) {
          staged.manual.fail(new DOMException('Standby stalled', 'NetworkError'));
        } else if (staged.started) expire('standby-stalled');
      }, options);
      staged.timeout = setTimeout(() => expire('buffer-timeout'), ONLINE_BUFFER_TIMEOUT_MS);
      staged.mediaStarted = performance.now();
      element.muted = levels().muted;
      element.preload = proxy ? 'metadata' : 'auto';
      // A CORS response can be captured in a later overlap after promotion.
      // Keep permission-eligible providers playable when they disallow CORS.
      element.crossOrigin = corsPending ? 'anonymous' : null;
      element.src = source.url;
      element.load();
      ready();
    })().catch(() => { if (!controller.signal.aborted) expire('lookup-failed'); });
  }
  function complete() {
    if (!mix?.started || !valid(mix) || mix.element.paused || mix.element.ended || mix.element.error
        || mix.element.readyState < 3 || (adaptiveOnline && mix.online && !canOverlap(0))) return false;
    const promoted = mix;
    stopFrame();
    mix = undefined;
    fadeStart = undefined;
    fadingOut = false;
    clearTimeout(promoted.timeout);
    promoted.controller.abort();
    promoted.mediaController?.abort();
    promoted.metadataController?.abort();
    clearTimeout(promoted.metadataTimeout);
    promoted.capture?.stop();
    stopProbe(promoted);
    recordTransfer(promoted);
    if (promoted.online) promoted.diagnostics?.record('transition-handoff', {
      overlapSeconds: Math.max(0, audio.currentTime - promoted.startedAt),
      incomingSeconds: promoted.element.currentTime
    });
    if (!audio.promote(promoted.element)) {
      promoted.element.pause();
      promoted.element.removeAttribute('src');
      promoted.element.crossOrigin = null;
      promoted.element.load();
      if (promoted.url) URL.revokeObjectURL(promoted.url);
      apply(1);
      return false;
    }
    apply(1);
    onHandoff(promoted.next, promoted.local, promoted.url, promoted.source);
    return true;
  }
  function currentTail(staged, remaining) {
    const windowSeconds = earlyOnline ? TAIL_WINDOW : 6;
    if (staged.captureEligible && !staged.captureAttempted && (!earlyOnline || remaining <= windowSeconds)) {
      staged.captureAttempted = true;
      staged.capture = captureEnergy(audio, undefined, earlyOnline);
    }
    const slot = Math.floor((windowSeconds - remaining) / RMS_WINDOW);
    if (staged.capture && slot > (staged.tailSampleSlot || 0)) {
      const rms = staged.capture.read();
      if (earlyOnline && staged.tailSampleSlot !== undefined && slot - staged.tailSampleSlot > 2) staged.liveTail.length = 0;
      staged.tailSampleSlot = slot;
      if (Number.isFinite(rms)) staged.liveTail.push(rms);
      if (staged.liveTail.length > windowSeconds / RMS_WINDOW) staged.liveTail.shift();
      const spectrumSlot = Math.floor(slot / 2);
      if (earlyOnline && (staged.spectrumSlot === undefined || spectrumSlot > staged.spectrumSlot)) {
        if (staged.spectrumSlot !== undefined && spectrumSlot - staged.spectrumSlot > 2) staged.liveSpectrum.length = 0;
        staged.spectrumSlot = spectrumSlot;
        const bands = rms > QUIET_RMS ? staged.capture.spectrum() : undefined;
        staged.liveSpectrum.push({ slot: spectrumSlot, rms, bands });
        if (staged.liveSpectrum.length > 120) staged.liveSpectrum.shift();
      }
    }
    if (staged.outro.length) {
      const played = Math.max(0, staged.outro.length - Math.ceil(remaining / RMS_WINDOW));
      return staged.outro.slice(0, played);
    }
    return staged.liveTail.some(level => level > 0) ? staged.liveTail : [];
  }
  function finishProbe(staged, outcome) {
    const probe = staged.probe;
    if (mix !== staged || !probe) return;
    clearTimeout(probe.timeout);
    probe.capture.stop();
    staged.probe = undefined;
    staged.probeSampleCount = probe.levels.length;
    const enoughSamples = probe.levels.length >= INTRO_PROBE_WINDOWS;
    const usable = enoughSamples && probe.levels.some(level => level > 0);
    staged.probeOutcome = usable ? 'ready' : enoughSamples ? 'all-zero' : outcome;
    staged.diagnostics?.record('transition-probe', {
      probeOutcome: staged.probeOutcome, probeSampleCount: staged.probeSampleCount
    });
    if (!valid(staged)) { cancel(); return; }
    const { element } = staged;
    element.pause();
    staged.rewinding = true;
    try { element.currentTime = 0; }
    catch { cancel(); return; }
    if (usable) staged.intro = probe.levels;
  }
  function probeIntro(staged, remaining, buffered) {
    const { element } = staged;
    const probe = staged.probe;
    if (probe) {
      const time = element.currentTime;
      if (probe.rejected) finishProbe(staged, 'play-rejected');
      else if (remaining <= 4.25) finishProbe(staged, 'outgoing-deadline');
      else if (time >= 0.3 && !probe.capture.readable()) finishProbe(staged, 'capture-unreadable');
      else if (time >= INTRO_PROBE_SECONDS) finishProbe(staged, 'media-timeout');
      else if (probe.accepted && Math.floor(time / RMS_WINDOW) > probe.sampleSlot) {
        const rms = probe.capture.read();
        if (Number.isFinite(rms)) probe.levels.push(rms);
        probe.sampleSlot = Math.floor(time / RMS_WINDOW);
        if (probe.levels.length >= INTRO_PROBE_WINDOWS) finishProbe(staged, 'ready');
      }
      return true;
    }
    if (staged.intro.length || staged.starting || staged.probed) return false;
    if (!(staged.outro.length || staged.capture?.readable())) staged.probeOutcome = 'outro-unreadable';
    else if (remaining <= 5.25) {
      if (staged.probeOutcome === 'not-attempted') staged.probeOutcome = 'too-late';
    } else if (buffered < INTRO_PROBE_SECONDS + BUFFER_PADDING) staged.probeOutcome = 'buffer-short';
    else if (element.seeking || element.currentTime !== 0 || !element.seekable?.length
        || element.seekable.start(0) !== 0) staged.probeOutcome = 'seek-unavailable';
    else if (!canOverlap(INTRO_PROBE_SECONDS)) staged.probeOutcome = 'sleep';
    else {
      staged.probed = true;
      return startProbe(staged, element);
    }
    return false;
  }
  function startProbe(staged, element) {
    const capture = captureEnergy(element, outcome => {
      staged.probeOutcome = outcome;
      staged.diagnostics?.record('transition-probe', { probeOutcome: outcome, probeSampleCount: 0 });
    });
    if (!capture) return false;
    const introProbe = { capture, levels: [], sampleSlot: 0 };
    staged.probe = introProbe;
    introProbe.timeout = setTimeout(() => finishProbe(staged, 'wall-timeout'), INTRO_PROBE_TIMEOUT_MS);
    try {
      Promise.resolve(element.play()).then(() => {
        if (mix !== staged || staged.probe !== introProbe) return;
        if (valid(staged)) introProbe.accepted = true;
        else cancel();
      }, () => { introProbe.rejected = true; });
    } catch { introProbe.rejected = true; }
    return true;
  }
  function start(staged, seek, outgoing) {
    staged.starting = true;
    staged.element.preload = 'auto';
    if (seek > 0) staged.element.currentTime = seek;
    staged.playAt = staged.element.currentTime;
    function failed() {
      if (mix !== staged || staged.manual) return;
      blockedNext = staged.next;
      staged.diagnostics?.record('transition-cancelled', { reason: 'play-rejected' });
      cancel();
    }
    try {
      Promise.resolve(staged.element.play()).then(() => {
        if (mix !== staged || staged.manual) return;
        if (!valid(staged)) { cancel(); return; }
        if (adaptiveOnline && (staged.online || earlyOnline)) {
          staged.playAccepted = true;
          animate(outgoing);
        } else {
          staged.started = true;
          if (staged.online) staged.seconds = Math.max(0.1, audio.duration - audio.currentTime);
        }
      }, failed);
    } catch { failed(); }
  }
  // Use media clocks, including for files with loud endings or silent intros.
  // Short recordings need room for both their incoming and outgoing fades.
  function fixedTick(staged, remaining, outgoing) {
    const { element } = staged;
    if (!element || element.readyState < 1 || !Number.isFinite(element.duration) || element.duration <= 0) return;
    if (!matchesStandbyDuration(staged)) { cancel(); return; }
    const target = Math.min(overlapSeconds(), audio.duration / 2, element.duration / 2);
    if (remaining > target + 0.5) return;
    if (remaining > 0) animate(outgoing);
    if (remaining > target || element.seeking) return;
    const ramp = Math.min(fadeSeconds(), target, remaining);
    if (!canOverlap(ramp)) {
      if (staged.starting) cancel();
      return;
    }
    if (!staged.starting) {
      // A metadata-only Android decoder can stay suspended until play().
      if (remaining >= MIN_OVERLAP) start(staged, 0, outgoing);
      return;
    }
    if (!staged.playAccepted || element.readyState < 3 || element.currentTime <= staged.playAt) return;
    if (!staged.started) {
      staged.started = true;
      staged.startedAt = audio.currentTime;
      // Start both clocks only when the incoming decoder actually advances.
      staged.seconds = Math.max(MIN_OVERLAP, ramp);
      staged.mixAt = element.currentTime;
      staged.diagnostics?.record('transition-start', { targetSeconds: target, overlapSeconds: staged.seconds,
        bufferedSeconds: bufferedThrough(element, element.currentTime, 18) });
    }
    const elapsed = Math.min(audio.currentTime - staged.startedAt, element.currentTime - staged.mixAt);
    const progress = Math.max(0, Math.min(1, elapsed / staged.seconds));
    apply(1 - progress, progress);
    // Retire the outgoing decoder immediately, even if its file has a long tail.
    if (progress >= 1 || remaining <= 0) complete();
  }
  function adaptiveTick(staged, remaining, outgoing) {
    const { element } = staged;
    if (!element || staged.manual) return;
    if (element.readyState >= 1 && !(Number.isFinite(element.duration) && element.duration > 0)) return;
    if (element.readyState >= 1 && !matchesStandbyDuration(staged)) {
      cancel();
      return;
    }
    if (staged.rewinding) {
      if (element.seeking) { animate(outgoing); return; }
      if (element.currentTime !== 0) { cancel(); return; }
      staged.rewinding = false;
    }
    const tail = currentTail(staged, remaining);
    const incoming = element.currentTime;
    const buffered = staged.local && element.readyState >= 3
      ? element.duration - Math.max(staged.lead, incoming) : bufferedThrough(element, incoming, 18);
    if (!staged.lead && (!earlyOnline || remaining <= prepSeconds()) && probeIntro(staged, remaining, buffered)) {
      animate(outgoing);
      return;
    }
    if (earlyOnline && staged.liveSpectrum.length >= 40 && (staged.repeatAt === undefined
        || audio.currentTime - staged.repeatAt >= 0.25)) {
      staged.repeatAt = audio.currentTime;
      staged.repeatedPhraseSeconds = outroRepetition(staged.liveSpectrum);
    }
    const faded = earlyOnline && remaining <= LONG_OVERLAP && element.duration >= LONG_OVERLAP * 2
      && buffered >= remaining + BUFFER_PADDING && hasFadedOutro(tail, staged.intro);
    const target = faded ? LONG_OVERLAP : Math.max(earlyOnline ? ANDROID_OVERLAP : 0,
      adaptiveOverlap(tail, staged.intro, staged.repeatedPhraseSeconds));
    if (staged.started || (staged.playAccepted && incoming > staged.playAt)) {
      if (!staged.started && staged.proxy && remaining > 0 && buffered < remaining + BUFFER_PADDING) {
        animate(outgoing);
        return;
      }
      if (!canOverlap(Math.max(0, remaining)) || (remaining > 0 && buffered < remaining + BUFFER_PADDING)) {
        cancel();
        return;
      }
      if (!staged.started) {
        staged.started = true;
        staged.seconds = Math.max(MIN_OVERLAP, remaining);
        staged.startedAt = audio.currentTime;
        staged.mixAt = incoming;
        lastOverlapSeconds = staged.seconds;
        staged.diagnostics?.record('transition-start', { overlapSeconds: staged.seconds, bufferedSeconds: buffered,
          ...staged.overlapAnalysis });
      }
      const progress = Math.max(0, Math.min(1, (staged.seconds - remaining) / staged.seconds,
        (incoming - staged.mixAt) / staged.seconds));
      const outgoingGain = Math.cos(progress * Math.PI / 2);
      const incomingGain = Math.sin(progress * Math.PI / 2);
      const headroom = outgoingGain + incomingGain;
      apply(outgoingGain / headroom, incomingGain / headroom);
      if (remaining <= 0) complete();
      else animate(outgoing);
      return;
    }
    // Android may keep a metadata-preloaded decoder suspended until play().
    // Start it silently and wait for its clock and buffer before fading.
    const suspended = staged.proxy && element.readyState >= 1 && element.readyState < 3;
    if (remaining >= MIN_OVERLAP && remaining <= target && !staged.starting && !element.seeking
        && (suspended || buffered >= remaining + BUFFER_PADDING) && canOverlap(remaining)) {
      staged.overlapAnalysis = {
        targetSeconds: target, probeOutcome: staged.probeOutcome, probeSampleCount: staged.probeSampleCount,
        introSampleCount: staged.intro.length, outroSampleCount: tail.length,
        outroCapturedCount: staged.liveTail.length,
        outroNonzeroCount: staged.liveTail.filter(level => level > 0).length
      };
      start(staged, staged.lead, outgoing);
    }
    if (remaining > 0 && remaining <= (earlyOnline ? TAIL_WINDOW : 6)) animate(outgoing);
  }
  function seeking() {
    // Scrubbing the active decoder does not change the queued recording.
    // Keep an untouched proxy reservation, never an in-progress crossfade.
    if (earlyOnline && mix?.proxy && valid(mix) && mix.element?.paused && !mix.manual
        && !mix.starting && !mix.probe && !mix.capture && !mix.rewinding) {
      stopFrame();
      stableStart = undefined;
      return;
    }
    cancel();
  }
  function tick(outgoing) {
    const next = getNext();
    // At natural end the browser may set paused a frame before dispatching
    // ended. Keep the reservation for the repeat/sleep decision in playNext.
    if (earlyOnline && audio.ended) return;
    if (mix?.manual) {
      if (!valid(mix)) cancel();
      else if (mix.started) finishSkip(mix);
      return;
    }
    if (fadeStart !== undefined && !audio.paused && Number.isFinite(audio.currentTime)) {
      const gain = Math.min(1, Math.max(0, (audio.currentTime - fadeStart) / FADE_SECONDS));
      apply(gain);
      if (gain >= 1) fadeStart = undefined;
      else animate(outgoing);
    }
    if (audio.seeking && !audio.paused) return seeking();
    if (!next || !audio.standby || audio.paused || audio.seeking || audio.readyState < 3
        || !Number.isFinite(audio.duration) || !Number.isFinite(audio.currentTime)) {
      if (mix || fadingOut) cancel();
      return;
    }
    const remaining = audio.duration - audio.currentTime;
    if (mix && !valid(mix)) cancel();
    const localWindow = overlapSeconds && canMix() ? overlapSeconds() + 3 : MAX_SILENCE + MIX_SECONDS + 2;
    const mixing = canMix();
    const onlineLoader = earlyOnline ? loadRecordingCandidate || (!isChart(next) && loadOnline) : loadOnline;
    const onlineWindow = onlineLoader && next.sourceType !== 'device' && onlineAllowed()
      ? (adaptiveOnline ? prepSeconds() : LEGACY_ONLINE_PREP_SECONDS) : 0;
    if (!adaptiveOnline && mix?.online && remaining > LEGACY_ONLINE_PREP_SECONDS) cancel();
    let early = false;
    if (earlyOnline && canPrepare(next)) {
      if (stableStart === undefined || audio.currentTime < stableStart) stableStart = audio.currentTime;
      const buffered = bufferedThrough(audio, audio.currentTime, CURRENT_BUFFER_SECONDS);
      early = remaining > SHORT_OVERLAP && (outgoing || buffered >= Math.min(CURRENT_BUFFER_SECONDS, remaining))
        && ((audio.currentTime - stableStart >= EARLY_STABLE_SECONDS && remaining >= CURRENT_BUFFER_SECONDS)
          || remaining <= Math.max(localWindow, onlineWindow));
    } else stableStart = undefined;
    const late = mixing && remaining <= Math.max(localWindow, outgoing && !overlapSeconds ? 0 : onlineWindow);
    if (!late && !early) {
      if (adaptiveOnline && mix && !mix.speculative) cancel();
      return;
    }
    if (!mix && blockedNext !== next && (late || triedOnline !== next)) {
      prepare(next, outgoing, early && triedOnline !== next);
    }
    if (early && !mix?.element && remaining <= onlineWindow && mix?.nextCandidate?.expiresAt <= performance.now()) {
      mix.nextCandidate = undefined;
      void prepareMetadata(mix);
    }
    if (mix?.missingLocal && !mix.online && triedOnline !== next && onlineWindow
        && (early || remaining <= onlineWindow) && remaining > (adaptiveOnline ? SHORT_OVERLAP : MIX_SECONDS)
        && (!earlyOnline || early || (overlapSeconds && late && canPrepare(next)))) prepareOnline(mix);
    // Warm only the proxy decoder metadata during most of the song.
    // Request playback data once, close to the end, even with mixing off.
    if (mix?.proxy && mix.element && (!mix.ready || (overlapSeconds && mixing)) && !mix.requestedBuffer && remaining <= onlineWindow) {
      mix.requestedBuffer = true;
      mix.element.preload = 'auto';
    }
    if (!mixing) return;
    if (mix?.element?.error || (mix?.started && (mix.element.ended || mix.element.paused || mix.element.readyState < 3))) {
      blockedNext = next;
      cancel();
    }
    if (adaptiveOnline && (mix?.online || (earlyOnline && mix?.local))) {
      if (overlapSeconds) fixedTick(mix, Math.max(0, remaining), outgoing);
      else adaptiveTick(mix, Math.max(0, remaining - mix.tail), outgoing);
      return;
    }
    if (mix?.online && mix.element?.readyState >= 1
        && !durationMatches(Number(mix.source.duration), mix.element.duration)) cancel();
    if (mix?.element && mix.element.readyState >= (mix.online ? 1 : 3) && remaining > 0) {
      const available = Math.max(0, remaining - mix.tail);
      if (available <= MIX_SECONDS && !mix.starting && mix.element.duration - mix.lead >= MIX_SECONDS
          && (!mix.online || available > FADE_SECONDS) && (!adaptiveOnline || canOverlap(available))) {
        start(mix, mix.lead, outgoing);
      }
      if (mix.started) {
        const amount = 1 - Math.max(0, Math.min(1, available / (mix.seconds || MIX_SECONDS)));
        apply(1 - amount, amount);
        if (available <= 0) complete();
        else animate(outgoing);
        return;
      }
    }
    if (!adaptiveOnline
        && !mix?.starting && remaining <= FADE_SECONDS && remaining > 0) {
      fadingOut = true;
      apply(remaining / FADE_SECONDS);
      animate(outgoing);
    }
  }
  function finishSkip(staged) {
    const elapsed = staged.element.currentTime;
    if (canMix() && !audio.paused && !audio.ended && elapsed < SKIP_FADE_SECONDS && globalThis.requestAnimationFrame) {
      // Follow the incoming media clock so a stalled decoder never fades
      // out the currently audible track.
      const gain = Math.max(0, elapsed / SKIP_FADE_SECONDS);
      apply(1 - gain, gain);
      animate();
      return;
    }
    if (!complete()) staged.manual.fail(new DOMException('Standby is not playable', 'NetworkError'));
  }
  function playPrepared(next, onFailure) {
    const staged = mix;
    if (!staged || staged.next !== next || !valid(staged)) return false;
    if (staged.manual) return true;
    if (!staged.element || (!staged.online && !staged.local)) return false;
    if (staged.started && canMix() && complete()) return true;
    const { element } = staged;
    stopFrame();
    stopProbe(staged);
    if (staged.starting || !element.paused) element.pause();
    try { if (element.currentTime !== 0) element.currentTime = 0; }
    catch { return false; }
    const buffered = bufferedThrough(element, 0, NEXT_BUFFER_SECONDS);
    if (element.error || element.readyState < (staged.proxy ? 1 : 3)
        || element.currentTime !== 0 || !matchesStandbyDuration(staged)
        || (staged.online && !staged.proxy && buffered < NEXT_BUFFER_SECONDS)) return false;
    const manual = { fail(error) {
      if (mix !== staged) return;
      if (!valid(staged)) { cancel(); return; }
      staged.diagnostics?.record('transition-cancelled', { reason: error?.name || 'standby-play-failed' });
      const { source } = staged;
      cancel();
      onFailure(error, source);
    } };
    staged.manual = manual;
    element.preload = 'auto';
    staged.started = false;
    staged.startedAt = audio.currentTime;
    apply(1);
    clearTimeout(staged.timeout);
    staged.timeout = setTimeout(() => manual.fail(new DOMException('Standby play timed out', 'TimeoutError')),
      READY_PLAY_TIMEOUT_MS);
    staged.diagnostics?.record('transition-play-request', { bufferedSeconds: buffered });
    try {
      Promise.resolve(element.play()).then(() => {
        if (mix !== staged) return;
        if (!valid(staged)) { cancel(); return; }
        staged.started = true;
        finishSkip(staged);
      }, manual.fail);
    } catch (error) { manual.fail(error); }
    return true;
  }
  return {
    tick,
    cancel,
    seeking,
    pendingHandoff() {
      if (!mix?.manual || !valid(mix)) return false;
      if (audio.ended && mix.started) finishSkip(mix);
      return true;
    },
    nextCandidate(next) { return mix?.next === next && valid(mix) ? mix.nextCandidate : undefined; },
    playPrepared,
    networkChanged() { if ((mix?.online || mix?.speculative) && (earlyOnline || !onlineAllowed())) cancel(); },
    settingsChanged() {
      if (mix?.online || mix?.speculative) cancel();
      triedOnline = undefined;
    },
    preferenceChanged() { if (!earlyOnline || (mix && (mix.probe || mix.starting) && !mix.manual) || fadingOut) cancel(); },
    reset() { cancel(); blockedNext = undefined; triedOnline = undefined; },
    ended() {
      if (complete()) return true;
      if (adaptiveOnline && !earlyOnline) cancel();
      return false;
    },
    fadeIn() {
      fadeStart = audio.currentTime;
      apply(0);
    },
    // A prepared, paused standby can exist for the entire song. Master
    // volume changes must apply immediately, independently of decoder ticks.
    volumeChanged() { apply(primary, secondary); }
  };
}
