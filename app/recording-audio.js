import { cachedListeningAudio } from './listening-cache.js';
import { durationMatches } from './recording-match.js';

function metadata(audio, signal) {
  if (audio.readyState >= HTMLMediaElement.HAVE_METADATA) return Promise.resolve(audio.duration);
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(22000)]);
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
  for (const source of details.sources) {
    signal.throwIfAborted();
    let objectUrl;
    try {
      audio.preload = 'metadata';
      const cached = cachedListeningAudio(source.url);
      if (cached) objectUrl = URL.createObjectURL(cached);
      audio.src = objectUrl || source.url;
      audio.load();
      const duration = await metadata(audio, signal);
      const expected = details.duration || source.duration;
      if (Number.isFinite(duration) && duration > 0 && (!expected || durationMatches(duration, expected))) {
        const selected = { ...source, objectUrl };
        objectUrl = undefined;
        return selected;
      }
    } catch {
      signal.throwIfAborted();
    } finally {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    }
  }
  audio.removeAttribute('src');
  throw new Error('No source matched the recorded duration');
}

export function nextRecordingSources(details, source) {
  if (!source) return undefined;
  const sources = details.sources.slice(details.sources.findIndex(candidate => candidate.url === source.url) + 1);
  return sources.length || details.youtube ? { ...details, sources } : undefined;
}
