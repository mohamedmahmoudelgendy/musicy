const lifetime = 30 * 60 * 1000;
const limit = 24;
const byteLimit = 80 * 1024 * 1024;
const entries = new Map();

function expire() {
  const now = Date.now();
  for (const [key, entry] of entries) {
    if (now - entry.time >= lifetime) entries.delete(key);
  }
}

export async function listeningAudio(url, signal, track) {
  expire();
  if (entries.has(url)) return entries.get(url).blob;
  const response = await fetch(url, { signal });
  if (!response.ok || !response.headers.get('Content-Type')?.startsWith('audio/')) {
    throw Error('Audio unavailable');
  }
  const blob = await response.blob();
  if (!blob.size) throw Error('Empty audio');
  if (blob.size <= byteLimit) {
    entries.delete(url);
    entries.set(url, { blob, time: Date.now(), title: track?.title, artist: track?.artist, trackId: track?.cacheId });
    let bytes = [...entries.values()].reduce((total, entry) => total + entry.blob.size, 0);
    while (entries.size > limit || bytes > byteLimit) {
      const first = entries.keys().next().value;
      bytes -= entries.get(first).blob.size;
      entries.delete(first);
    }
  }
  return blob;
}

export function cachedListeningAudio(url) {
  expire();
  return entries.get(url)?.blob;
}

export function listeningCacheItems() {
  expire();
  return [...entries].map(([url, entry]) => ({ ...entry, url }));
}

export function removeListeningCache(url) {
  entries.delete(url);
}

setInterval(expire, 60_000);
