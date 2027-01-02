import { durationMatches, recordingFileKey, recordingFileMatchKey, recordingVersion } from './recording-match.js';

export const SMART_AGE = 7 * 24 * 60 * 60 * 1000;
export const SMART_FILE_BYTES = 20 * 1024 ** 2;
export const SMART_CACHE_BYTES = 80 * 1024 ** 2;
export const SMART_FREE_BYTES = 50 * 1024 ** 2;
export const SMART_PERMISSION = 'https://creativecommons.org/publicdomain/zero/1.0/';

export function isSmartAudio(entry, now = Date.now()) {
  const imported = entry?.provenance === 'smart-import' && /^recording:device-[\w-]+$/.test(entry.importedId);
  const downloaded = entry?.provenance === 'smart-provider-download'
    && entry.permission === SMART_PERMISSION && entry.sourceLabel === 'Jamendo'
    && /^[1-9][0-9]*$/.test(entry.providerId);
  return entry?.temporary === true && (imported || downloaded)
    && entry.blob instanceof Blob && entry.blob.type.startsWith('audio/')
    && entry.size === entry.blob.size && entry.size > 0 && entry.size <= SMART_FILE_BYTES
    && Number.isFinite(entry.duration) && entry.duration > 0 && typeof entry.variant === 'string'
    && typeof entry.matchKey === 'string' && Boolean(entry.matchKey)
    && Number.isFinite(entry.cachedAt) && entry.cachedAt <= now
    && entry.expiresAt === entry.cachedAt + SMART_AGE && now < entry.expiresAt;
}

export function matchesSmartAudio(entry, track) {
  return isSmartAudio(entry) && entry.id === recordingFileKey(track)
    && recordingFileMatchKey(track) === entry.matchKey && recordingVersion(track) === entry.variant
    && (!(track.duration > 0) || durationMatches(track.duration, entry.duration));
}
