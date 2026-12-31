import { waitForAbortable, withTimeout } from './abort.js';
import { cachedListeningAudio, removeListeningCache } from './listening-cache.js';
import { networkMode, playbackNetworkAvailable } from './network-policy.js';
import { durationMatches } from './recording-match.js';
import { SMART_PERMISSION } from './smart-cache.js';


function metadata(audio, timeout) {
  if (audio.readyState >= 1) return Promise.resolve(audio.duration);
  if (audio.error) return Promise.reject(audio.error);
  return new Promise((resolve, reject) => {
    const loaded = () => finish(resolve, audio.duration);
    const failed = () => finish(reject, audio.error || new Error('Audio metadata unavailable'));
    const abort = () => finish(reject, timeout.reason);
    function finish(settle, result) {
      audio.removeEventListener('loadedmetadata', loaded);
      audio.removeEventListener('error', failed);
      timeout.removeEventListener('abort', abort);
      settle(result);
    }
    audio.addEventListener('loadedmetadata', loaded, { once: true });
    audio.addEventListener('error', failed, { once: true });
    timeout.addEventListener('abort', abort, { once: true });
    if (timeout.aborted) abort();
  });
}

function transientAudioError(error) {
  return error?.code === 2 || error?.name === 'TimeoutError' || error?.name === 'NetworkError';
}

export function takePlaybackRetry(budget) {
  if (budget?.delays) return budget.delays.shift();
  if (!budget?.available) return false;
  budget.available = false;
  return true;
}

function retryRecordingSource(details, source, error) {
  if (!transientAudioError(error) || details.retriedSources?.has(source.url)) return false;
  const retry = takePlaybackRetry(details.retryBudget);
  if (!retry) return false;
  (details.retriedSources ??= new Set()).add(source.url);
  return typeof retry === 'number' ? retry : details.retryDelayMs ?? 200;
}

export function waitForRecordingRetry(signal, delay = 200) {
  return new Promise((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, delay);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
  });
}

export async function chooseRecordingAudio(audio, details, signal,
  { timeoutSignal = withTimeout, metadataTimeout = 22000, diagnostics, adaptiveAndroid = false } = {}) {
  let lastError;
  const online = () => adaptiveAndroid ? playbackNetworkAvailable() : networkMode() !== 'offline';
  const iterator = details.iterator ||= (details.sources[Symbol.asyncIterator]?.() || details.sources[Symbol.iterator]());
  while (true) {
    signal.throwIfAborted();
    if (!online() && !details.local) break;
    const pending = details.pendingSource;
    if (!pending && details.tried?.size >= details.maxSources) break;
    details.pendingSource = undefined;
    const {value: source, done} = pending
      ? { value: pending } : await waitForAbortable(iterator.next(), signal);
    if (done) break;
    if (!source?.url) continue;
    details.tried ||= new Set();
    if (!pending && details.tried.has(source.url)) continue;
    details.tried.add(source.url);
    if (pending && details.retryDelay) await waitForRecordingRetry(signal, details.retryDelay);
    details.retryDelay = undefined;
    signal.throwIfAborted();
    const cached = pending ? undefined : cachedListeningAudio(source.url);
    for (const blob of cached ? [cached, undefined] : [undefined]) {
      if (!blob && !online() && !details.local) break;
      let objectUrl;
      const started = performance.now();
      try {
        audio.preload = 'metadata';
        if (blob?.size) objectUrl = URL.createObjectURL(blob);
        if (blob && !objectUrl) throw new Error('Empty audio');
        diagnostics?.record('source', { kind: blob ? 'listening-cache' : 'candidate' });
        audio.src = objectUrl || diagnostics?.sourceUrl(source.url) || source.url;
        audio.load();
        const duration = await metadata(audio, timeoutSignal(signal, metadataTimeout));
        if (duration > 0 && (!source.prepared || durationMatches(source.duration, duration))) {
          diagnostics?.record('metadata', adaptiveAndroid ? { durationMs: Math.round(performance.now() - started) } : undefined);
          const selected = { ...source, objectUrl, cachedBlob: blob };
          objectUrl = undefined;
          return selected;
        }
      } catch (error) {
        signal.throwIfAborted();
        if (error?.name === 'NotAllowedError' || error?.name === 'AbortError' || error?.code === 1) throw error;
        lastError = error;
        const retry = !blob && retryRecordingSource(details, source, error);
        if (retry !== false) {
          details.pendingSource = source;
          details.retryDelay = retry;
          diagnostics?.record('retry', { phase: 'metadata' });
        }
        diagnostics?.record('metadata-failed', {
          ...(adaptiveAndroid && { durationMs: Math.round(performance.now() - started) }), code: audio.error?.code || 0,
          timedOut: error?.name === 'TimeoutError' });
      } finally {
        if (objectUrl) URL.revokeObjectURL(objectUrl);
      }
      if (blob) removeListeningCache(source.url, blob);
      audio.removeAttribute('src');
      audio.load();
    }
  }
  audio.removeAttribute('src');
  throw lastError || new Error('No playable full recording was available');
}

export function recoverRecordingSource(details, source, error) {
  if (!source) return details?.recoverTemporary?.();
  if (source.cachedBlob) {
    removeListeningCache(source.url, source.cachedBlob);
    details.pendingSource = source;
  } else {
    const retry = retryRecordingSource(details, source, error);
    if (retry !== false) {
      details.pendingSource = source;
      details.retryDelay = retry;
    }
  }
  return details;
}

export function authorizedDownload(source) {
  if (source?.label !== 'Jamendo' || source.downloadable !== true
      || typeof source.downloadUrl !== 'string' || source.downloadUrl === source.url) return false;
  try {
    const url = new URL(source.downloadUrl);
    return url.protocol === 'https:' && (url.hostname === 'jamendo.com' || url.hostname.endsWith('.jamendo.com'))
      && !url.username && !url.password && !url.port && !url.hash && url.pathname !== '/';
  } catch { return false; }
}

// Only the two playback routes generated by candidates(). Never attach an
// arbitrary provider link, download URL or non-media API to an idle decoder.
export function isPlaybackRoute(source) {
  return typeof source?.url === 'string' && (
    /^\/api\/youtube-audio\/[\w-]{11}\?quality=(?:low|normal|high)$/.test(source.url)
    || /^\/api\/audio-file\?id=\d{1,10}&url=https?%3A%2F%2F[^&#]+$/i.test(source.url));
}

export function authorizedTransitionStream(source) {
  const duration = Number(source?.duration);
  if (!authorizedDownload(source) || source.permission !== SMART_PERMISSION
      || typeof source.providerId !== 'string' || !/^[1-9][0-9]*$/.test(source.providerId)
      || typeof source.url !== 'string' || !Number.isFinite(duration) || duration <= 0) return false;
  try {
    const url = new URL(source.url);
    return url.protocol === 'https:' && (url.hostname === 'jamendo.com' || url.hostname.endsWith('.jamendo.com'))
      && !url.username && !url.password && !url.port && !url.hash
      && (url.pathname !== '/' || url.searchParams.get('trackid') === source.providerId);
  } catch { return false; }
}
