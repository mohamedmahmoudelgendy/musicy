import { authorizedTransitionStream } from './recording-audio.js';
import { durationMatches } from './recording-match.js';

const MAX_SILENCE = 5;
const MIN_SILENCE = 0.8;
const EDGE_MARGIN = 0.15;
const PCM_LIMIT = 10 ** (-50 / 20) * 32768;
const MIX_SECONDS = 2;
const FADE_SECONDS = 0.75;
const ONLINE_PREP_SECONDS = MIX_SECONDS + 4;
const ONLINE_TIMEOUT_MS = 6500;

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

export function createSmoothPlayback({ audio, settings, getNext, loadLocal, loadOnline,
  onlineAllowed = () => false, onHandoff }) {
  let mix;
  let fadeStart;
  let fadingOut = false;
  let blockedNext;
  let triedOnline;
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
  function apply(gain, secondaryGain = 0) {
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
    if (!mix && fadeStart === undefined && !fadingOut) return;
    const previous = mix;
    mix = undefined;
    fadeStart = undefined;
    fadingOut = false;
    if (previous) {
      clearTimeout(previous.timeout);
      previous.controller.abort();
      if (previous.element) {
        previous.element.pause();
        previous.element.removeAttribute('src');
        previous.element.load();
      }
      if (previous.url) URL.revokeObjectURL(previous.url);
    }
    apply(1);
  }
  function prepare(next, outgoing) {
    const staged = { next, controller: new AbortController(), lead: 0, tail: 0 };
    mix = staged;
    void (async () => {
      const local = await loadLocal(next, staged.controller.signal);
      if (!(local?.blob instanceof Blob) || !local.blob.size) {
        staged.missingLocal = true;
        return;
      }
      const element = audio.standby();
      element.volume = 0;
      if (element.volume !== 0 || !Number.isFinite(audio.volume)) return;
      const [incomingEdges, outgoingEdges] = await Promise.all([
        pcmSilenceEdges(local.blob).catch(() => ({})),
        outgoing ? pcmSilenceEdges(outgoing).catch(() => ({})) : {}
      ]);
      staged.controller.signal.throwIfAborted();
      staged.element = element;
      staged.local = local;
      staged.url = URL.createObjectURL(local.blob);
      staged.lead = incomingEdges.lead || 0;
      staged.tail = outgoingEdges.tail || 0;
      element.muted = levels().muted;
      element.preload = 'auto';
      element.src = staged.url;
      element.load();
    })().catch(error => {
      if (error?.name === 'OfflineRecordingError') staged.missingLocal = true;
    });
  }
  function prepareOnline(staged) {
    triedOnline = staged.next;
    staged.online = true;
    staged.timeout = setTimeout(() => { if (mix === staged) cancel(); }, ONLINE_TIMEOUT_MS);
    void (async () => {
      const source = await loadOnline(staged.next, staged.controller.signal);
      staged.controller.signal.throwIfAborted();
      if (!onlineAllowed() || !authorizedTransitionStream(source)) {
        cancel();
        return;
      }
      const element = audio.standby();
      element.volume = 0;
      if (element.volume !== 0 || !Number.isFinite(audio.volume)) {
        cancel();
        return;
      }
      staged.element = element;
      staged.source = source;
      element.muted = levels().muted;
      // Let the browser obtain metadata and its initial media bytes. Start
      // normal streaming only when the transition is actually ready to start.
      element.preload = 'metadata';
      element.src = source.url;
      element.load();
    })().catch(() => { if (mix === staged) cancel(); });
  }
  function complete() {
    if (!mix?.started || mix.next !== getNext() || mix.element.paused || mix.element.ended
        || mix.element.error || mix.element.readyState < 3 || (mix.online && !onlineAllowed())) return false;
    const promoted = mix;
    stopFrame();
    mix = undefined;
    fadeStart = undefined;
    fadingOut = false;
    clearTimeout(promoted.timeout);
    if (!audio.promote(promoted.element)) return false;
    apply(1);
    onHandoff(promoted.next, promoted.local, promoted.url, promoted.source);
    return true;
  }
  function tick(outgoing) {
    const next = getNext();
    if (fadeStart !== undefined && !audio.paused && Number.isFinite(audio.currentTime)) {
      const gain = Math.min(1, Math.max(0, (audio.currentTime - fadeStart) / FADE_SECONDS));
      apply(gain);
      if (gain >= 1) fadeStart = undefined;
      else animate(outgoing);
    }
    if (!next || !audio.standby || audio.paused || audio.seeking || audio.readyState < 3
        || !Number.isFinite(audio.duration) || !Number.isFinite(audio.currentTime)) {
      if (mix || fadingOut) cancel();
      return;
    }
    const remaining = audio.duration - audio.currentTime;
    if (mix && mix.next !== next) cancel();
    if (mix?.online && (!onlineAllowed() || remaining > ONLINE_PREP_SECONDS)) cancel();
    if (remaining > MAX_SILENCE + MIX_SECONDS + 2) return;
    if (!mix && blockedNext !== next) prepare(next, outgoing);
    if (mix?.missingLocal && !mix.online && loadOnline && triedOnline !== next && onlineAllowed()
        && remaining <= ONLINE_PREP_SECONDS && remaining > MIX_SECONDS) prepareOnline(mix);
    if (mix?.element?.error || (mix?.started && (mix.element.ended || mix.element.paused || mix.element.readyState < 3))) {
      blockedNext = next;
      cancel();
    }
    if (mix?.online && mix.element?.readyState >= 1
        && !durationMatches(Number(mix.source.duration), mix.element.duration)) cancel();
    if (mix?.element && mix.element.readyState >= (mix.online ? 1 : 3) && remaining > 0) {
      const available = Math.max(0, remaining - mix.tail);
      if (available <= MIX_SECONDS && !mix.starting && mix.element.duration - mix.lead >= MIX_SECONDS
          && (!mix.online || available > FADE_SECONDS)) {
        const staged = mix;
        staged.starting = true;
        if (staged.lead > 0) staged.element.currentTime = staged.lead;
        Promise.resolve(staged.element.play()).then(() => {
          if (mix === staged) {
            staged.started = true;
            if (staged.online) staged.seconds = Math.max(0.1, audio.duration - audio.currentTime);
          }
        }, () => {
          if (mix !== staged) return;
          blockedNext = next;
          cancel();
        });
      }
      if (mix.started) {
        const amount = 1 - Math.max(0, Math.min(1, available / (mix.seconds || MIX_SECONDS)));
        apply(1 - amount, amount);
        if (available <= 0) complete();
        else animate(outgoing);
        return;
      }
    }
    if (!mix?.starting && remaining <= FADE_SECONDS && remaining > 0) {
      fadingOut = true;
      apply(remaining / FADE_SECONDS);
      animate(outgoing);
    }
  }
  return {
    tick,
    cancel,
    networkChanged() { if (mix?.online && !onlineAllowed()) cancel(); },
    reset() { cancel(); blockedNext = undefined; triedOnline = undefined; },
    ended() { return complete(); },
    fadeIn() {
      fadeStart = audio.currentTime;
      apply(0);
    },
    volumeChanged() {
      const next = getNext();
      if (!next) { cancel(); apply(1); }
      else if (!mix && fadeStart === undefined) apply(1);
      else tick();
    }
  };
}
