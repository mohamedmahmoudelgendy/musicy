const lifetime = 30 * 60 * 1000;
const limit = 24;
const byteLimit = 80 * 1024 * 1024;
const entries = new Map();
let bytes = 0;

function discard(url) {
  const entry = entries.get(url);
  if (!entry) return;
  bytes -= entry.blob.size;
  entries.delete(url);
}

function current(url) {
  const entry = entries.get(url);
  if (!entry) return;
  entries.delete(url);
  entries.set(url, entry);
  return entry.blob;
}

function expire() {
  const now = Date.now();
  for (const [key, entry] of entries) {
    if (now - entry.time >= lifetime) discard(key);
  }
}

export async function listeningAudio(url, signal, track) {
  expire();
  const cached = current(url);
  if (cached) return cached;
  const response = await fetch(url, { signal });
  if (!response.ok || !response.headers.get('Content-Type')?.startsWith('audio/')) {
    throw Error('Audio unavailable');
  }
  const blob = await response.blob();
  if (!blob.size) throw Error('Empty audio');
  if (blob.size <= byteLimit) {
    discard(url);
    entries.set(url, { blob, time: Date.now(), title: track?.title, artist: track?.artist, trackId: track?.cacheId });
    bytes += blob.size;
    while (entries.size > limit || bytes > byteLimit) discard(entries.keys().next().value);
  }
  return blob;
}

export function cachedListeningAudio(url) {
  expire();
  return current(url);
}

export function listeningCacheItems() {
  expire();
  return [...entries].map(([url, { title, artist, trackId, time, blob }]) => ({
    url, title, artist, trackId, time, size: blob.size
  }));
}

export function removeListeningCache(url, blob) {
  if (!blob || entries.get(url)?.blob === blob) discard(url);
}

if (typeof window !== 'undefined') window.setInterval(expire, 60_000);
