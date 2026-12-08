const lifetime = 30 * 60 * 1000;
const limit = 24;
const entries = new Map();

export async function listeningAudio(url, signal) {
  const now = Date.now();
  for (const [key, entry] of entries) {
    if (now - entry.time > lifetime) entries.delete(key);
  }
  if (entries.has(url)) return entries.get(url).blob;
  const response = await fetch(url, {signal});
  if (!response.ok || !response.headers.get('Content-Type')?.startsWith('audio/')) {
    throw Error('Audio unavailable');
  }
  const blob = await response.blob();
  if (!blob.size) throw Error('Empty audio');
  if (entries.size >= limit) entries.delete(entries.keys().next().value);
  entries.set(url, {blob,time:Date.now()});
  return blob;
}

export function cachedListeningAudio(url) {
  const entry = entries.get(url);
  return entry && Date.now()-entry.time < lifetime ? entry.blob : undefined;
}
