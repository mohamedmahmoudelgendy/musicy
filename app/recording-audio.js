import { waitForAbortable, withTimeout } from './abort.js';
import { cachedListeningAudio } from './listening-cache.js';


function metadata(audio, signal) {
  if (audio.readyState >= HTMLMediaElement.HAVE_METADATA) return Promise.resolve(audio.duration);
  const timeout = withTimeout(signal, 22000);
  return new Promise((resolve, reject) => {
    const loaded = () => finish(resolve, audio.duration);
    const failed = () => finish(reject, new Error('This source could not be decoded'));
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

export async function chooseRecordingAudio(audio, details, signal) {
  const iterator = details.iterator ||= (details.sources[Symbol.asyncIterator]?.() || details.sources[Symbol.iterator]());
  while (true) {
    signal.throwIfAborted();
    const {value: source, done} = await waitForAbortable(iterator.next(), signal);
    if (done) break;
    if (details.forDownload && source.downloadable === false) continue;
    signal.throwIfAborted();
    let objectUrl;
    try {
      audio.preload = 'metadata';
      const cached = cachedListeningAudio(source.url);
      if (cached) objectUrl = URL.createObjectURL(cached);
      audio.src = objectUrl || source.url;
      audio.load();
      const duration = await metadata(audio, signal);
      if (duration > 0) {
        const selected = { ...source, objectUrl };
        objectUrl = undefined;
        return selected;
      }
    } catch (error) {
      signal.throwIfAborted();
      console.warn('Audio metadata unavailable',source.label,error.name);
    } finally {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    }
  }
  audio.removeAttribute('src');
  throw new Error('No playable full recording was available');
}

export function nextRecordingSources(details, source) {
  return source && details.iterator ? details : undefined;
}
