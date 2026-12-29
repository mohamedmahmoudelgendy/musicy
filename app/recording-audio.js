import { waitForAbortable, withTimeout } from './abort.js';
import { cachedListeningAudio, removeListeningCache } from './listening-cache.js';
import { networkMode } from './network-policy.js';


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

export async function chooseRecordingAudio(audio, details, signal,
  { timeoutSignal = withTimeout, metadataTimeout = 22000, diagnostics } = {}) {
  const iterator = details.iterator ||= (details.sources[Symbol.asyncIterator]?.() || details.sources[Symbol.iterator]());
  while (true) {
    signal.throwIfAborted();
    if (networkMode() === 'offline' && !details.local) break;
    const pending = details.pendingSource;
    details.pendingSource = undefined;
    const {value: source, done} = pending
      ? { value: pending } : await waitForAbortable(iterator.next(), signal);
    if (done) break;
    if (details.forDownload && source.downloadable === false) continue;
    signal.throwIfAborted();
    const cached = pending ? undefined : cachedListeningAudio(source.url);
    for (const blob of cached ? [cached, undefined] : [undefined]) {
      if (!blob && networkMode() === 'offline' && !details.local) break;
      let objectUrl;
      try {
        audio.preload = 'metadata';
        if (blob?.size) objectUrl = URL.createObjectURL(blob);
        if (blob && !objectUrl) throw new Error('Empty audio');
        diagnostics?.record('source', { kind: blob ? 'listening-cache' : 'candidate' });
        audio.src = objectUrl || diagnostics?.sourceUrl(source.url) || source.url;
        audio.load();
        const duration = await metadata(audio, timeoutSignal(signal, metadataTimeout));
        if (duration > 0) {
          diagnostics?.record('metadata');
          const selected = { ...source, objectUrl, cachedBlob: blob };
          objectUrl = undefined;
          return selected;
        }
      } catch (error) {
        signal.throwIfAborted();
        diagnostics?.record('metadata-failed', { code: audio.error?.code || 0,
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
  throw new Error('No playable full recording was available');
}

export function recoverRecordingSource(details, source) {
  if (!source) return details?.recoverTemporary?.();
  if (source.cachedBlob) {
    removeListeningCache(source.url, source.cachedBlob);
    details.pendingSource = source;
  }
  return details;
}
