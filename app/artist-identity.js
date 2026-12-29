import { allowArtwork } from './network-policy.js';

const rules = {
  albumaty: /^\d{1,10}$/,
  youtube: /^UC[\w-]{22}$/,
  musicbrainz: /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i,
  spotify: /^[a-zA-Z0-9]{22}$/
};
const priority = ['albumaty', 'youtube', 'musicbrainz', 'spotify'];
const prefixes = { youtube: 'yt-', musicbrainz: 'mb-', albumaty: '' };
// YouTube Music's get_artist response for this artist browse ID declares the
// same official channelId as the artist's MusicBrainz relationship.
const youtubeArtistAliases = new Map([['UCm2InzSdDYk1zurgB73wBEw', 'UCgco-cyIo51X1QWSVvb_bSw']]);
const known = new Map();
let opening;
// Reviewed public identifiers. The Albumaty keys come from the bundled catalog.
const reviewed = [
  { source: 'https://www.wikidata.org/wiki/Q7289537', reviewedAt: '2026-12-29',
    ids: { albumaty: '102', youtube: 'UCgco-cyIo51X1QWSVvb_bSw', musicbrainz: 'c56854be-e64b-4d5e-94fc-86c4c85d8f30', spotify: '5LtHZB7vU02HtNoOzNcVhc' },
    names: ['رامي صبري', 'Ramy Sabry', 'Rami Sabri', 'Ramy Sabri', 'Rami Sabry'] },
  { source: 'https://www.wikidata.org/wiki/Q108402828', reviewedAt: '2026-12-29',
    ids: { albumaty: '103', youtube: 'UC8RHvyJrUk5tBnBDN12vYug', spotify: '5miyPYjh5EcpOSqloDJPID' },
    names: ['رامي جمال', 'Ramy Gamal', 'Rami Gamal', 'Ramy Jamal', 'Rami Jamal'] }
];

export function normalizeArtistRef(value, provider, evidence = 'provider') {
  if (typeof value === 'object' && value) {
    if (value.kind !== 'artist') return;
    return normalizeArtistRef(value.rawId, value.provider, value.evidence);
  }
  if (typeof value !== 'string') return;
  let rawId = value.trim();
  if (!provider) {
    const explicit = /^artist:(albumaty|yt|youtube|mb|musicbrainz|spotify):(.+)$/.exec(rawId);
    if (explicit) [, provider, rawId] = explicit;
    else if (rawId.startsWith('yt-')) [provider, rawId] = ['youtube', rawId.slice(3)];
    else if (rawId.startsWith('mb-')) [provider, rawId] = ['musicbrainz', rawId.slice(3)];
    else if (rules.youtube.test(rawId)) provider = 'youtube';
    else if (rules.albumaty.test(rawId)) provider = 'albumaty';
  }
  if (provider === 'yt') provider = 'youtube';
  if (provider === 'mb') provider = 'musicbrainz';
  if (!Object.hasOwn(rules, provider) || !rules[provider].test(rawId)) return;
  if (provider === 'musicbrainz') rawId = rawId.toLowerCase();
  if (provider === 'youtube') rawId = youtubeArtistAliases.get(rawId) || rawId;
  return { provider, kind: 'artist', rawId, evidence: typeof evidence === 'string' ? evidence : 'provider' };
}

const key = ref => ref.provider + ':' + ref.rawId;
const array = value => Array.isArray(value) ? value : [];
const strings = value => array(value).filter(entry => typeof entry === 'string');

export function registerYouTubeArtistAlias(browseId, channelId) {
  if (!rules.youtube.test(browseId || '') || !rules.youtube.test(channelId || '') || browseId === channelId) return false;
  const existing = youtubeArtistAliases.get(browseId);
  const redirect = youtubeArtistAliases.get(channelId);
  // Conflicting relationships and redirect chains require review rather than changing an existing identity.
  if (existing && existing !== channelId || redirect || [...youtubeArtistAliases.values()].includes(browseId)) return false;
  youtubeArtistAliases.set(browseId, channelId);
  return true;
}
const links = reviewed.map(record => ({ ...record, refs: Object.entries(record.ids).map(([provider, id]) =>
  normalizeArtistRef(id, provider, record.source)) }));
const reviewedByRef = new Map(links.flatMap(record => record.refs.map(ref => [key(ref), record])));

export function linkVerifiedRefs(...groups) {
  const refs = new Map();
  for (const candidate of groups.flat()) {
    const ref = normalizeArtistRef(candidate);
    if (!ref) continue;
    const prior = refs.get(ref.provider);
    if (prior && prior.rawId !== ref.rawId) return undefined;
    const reviewedEvidence = candidate => candidate?.evidence?.startsWith('https://www.wikidata.org/');
    if (!prior || !reviewedEvidence(prior) && reviewedEvidence(ref)) refs.set(ref.provider, ref);
  }
  return [...refs.values()].sort((a, b) => priority.indexOf(a.provider) - priority.indexOf(b.provider));
}

export function artistArtwork(item) {
  const candidates = array(item?.art).filter(candidate => candidate?.role === 'portrait' &&
    typeof candidate.url === 'string' && candidate.url.length > 0);
  if (typeof item?.artworkUrl === 'string' && item.artworkUrl && !candidates.some(candidate => candidate.url === item.artworkUrl)) {
    const provider = normalizeArtistRef(item.artistId || item.id)?.provider;
    if (provider && item.artworkRole !== 'album') candidates.push({ provider, role: 'portrait', url: item.artworkUrl });
  }
  return [...new Map(candidates.sort((a, b) =>
    Number(b.provider === 'youtube') - Number(a.provider === 'youtube') || a.url.localeCompare(b.url))
    .map(candidate => [candidate.url, candidate])).values()];
}

export function preferredArtistArt(item, allowed = allowArtwork) {
  return artistArtwork(item).filter(candidate => allowed(candidate.url)).map(candidate => candidate.url);
}

export function resolveArtist(item, confirmed = []) {
  if (!item) return item;
  const native = normalizeArtistRef(item.artistId) || normalizeArtistRef(item.id);
  // Reuse stored portraits as part of the artist identity after a reload.
  const typed = array(item.refs).map(ref => normalizeArtistRef(ref)).filter(Boolean);
  const external = Object.entries(item.externalIds || {}).map(([provider, id]) => normalizeArtistRef(id, provider)).filter(Boolean);
  const original = linkVerifiedRefs(native, typed, external) || (native ? [native] : []);
  const reviewed = original.map(ref => reviewedByRef.get(key(ref))).filter(Boolean);
  const stored = [...new Set(original.map(ref => known.get(key(ref))).filter(Boolean))];
  const refs = linkVerifiedRefs(original, ...reviewed.map(row => row.refs), ...stored.map(row => row.refs), confirmed) || original;
  const first = refs[0];
  const saved = stored.filter(record => record.refs.every(ref => refs.some(candidate => key(candidate) === key(ref))))
    .sort((a, b) => a.createdAt - b.createdAt || a.canonicalId.localeCompare(b.canonicalId));
  return {
    ...item,
    canonicalId: reviewed.length && first ? 'artist:' + key(first)
      : saved[0]?.canonicalId || (first ? 'artist:' + key(first) : item.artistId || item.id),
    refs,
    externalIds: { ...item.externalIds, ...Object.fromEntries(refs.map(ref => [ref.provider, ref.rawId])) },
    aliases: [...new Set([...strings(item.aliases), ...saved.flatMap(row => strings(row.aliases)), ...reviewed.filter(row => row.refs.every(ref => refs.some(candidate => key(candidate) === key(ref))))
      .flatMap(row => row.names)])],
    art: artistArtwork({ ...item, art: [...array(item.art), ...saved.flatMap(row => array(row.art))] })
  };
}

export function canonicalArtistKey(item) {
  return resolveArtist(item)?.canonicalId;
}

export function artistRoute(ref) {
  return Object.hasOwn(prefixes, ref.provider) ? prefixes[ref.provider] + ref.rawId : undefined;
}

function database() {
  if (!globalThis.indexedDB) return Promise.resolve(null);
  opening ||= new Promise((resolve, reject) => {
    const request = indexedDB.open('musicy-identity-v1', 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore('artists', { keyPath: 'canonicalId' });
      db.createObjectStore('refs', { keyPath: ['provider','kind','rawId'] });
      db.createObjectStore('redirects', { keyPath: 'oldId' });
      db.createObjectStore('sync', { keyPath: ['canonicalId','provider','section'] });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return opening.catch(error => {
    opening = undefined;
    throw error;
  });
}

function savedArtist(record) {
  if (record?.schema !== 1 || typeof record.canonicalId !== 'string' || !Number.isFinite(record.createdAt)) return;
  const refs = linkVerifiedRefs(array(record.refs));
  if (!refs?.length) return;
  return { ...record, refs };
}

export async function loadArtistIdentities() {
  const db = await database().catch(() => null);
  if (!db) return;
  return new Promise(resolve => {
    const request = db.transaction('artists').objectStore('artists').getAll();
    request.onsuccess = () => {
      const records = request.result.filter(record => savedArtist(record));
      for (const record of records) {
        const official = record.refs.find(ref => ref.provider === 'youtube')?.rawId;
        for (const browseId of strings(record.youtubeBrowseIds)) registerYouTubeArtistAlias(browseId, official);
      }
      for (const record of records) {
        const artist = savedArtist(record);
        for (const ref of artist?.refs || []) known.set(key(ref), artist);
      }
      resolve();
    };
    request.onerror = () => resolve();
  });
}

export async function rememberArtistIdentity(item, coverage = []) {
  const resolved = resolveArtist(item);
  if (!resolved?.refs?.length) return resolved;
  try { if (localStorage.getItem('musicy-private-history') === '1') return resolved; } catch { return resolved; }
  const db = await database().catch(() => null);
  if (!db) return resolved;
  return new Promise(resolve => {
    const transaction = db.transaction(['artists','refs','redirects','sync'], 'readwrite');
    const artists = transaction.objectStore('artists');
    const request = artists.getAll();
    let saved;
    request.onsuccess = () => {
      const linked = request.result.map(savedArtist).filter(row => row?.refs.some(ref => resolved.refs.some(other => key(ref) === key(other))));
      const refs = linkVerifiedRefs(resolved.refs, ...linked.map(row => row.refs));
      if (!refs) return;
      linked.sort((a, b) => a.createdAt - b.createdAt || a.canonicalId.localeCompare(b.canonicalId));
      const canonicalId = linked[0]?.canonicalId || resolved.canonicalId;
      const youtube = refs.find(ref => ref.provider === 'youtube');
      saved = { schema: 1, canonicalId, createdAt: linked[0]?.createdAt || Date.now(), refs,
        revision: (linked[0]?.revision || 0) + 1,
        aliases: [...new Set([...linked.flatMap(row => strings(row.aliases)), ...resolved.aliases, resolved.title].filter(Boolean))],
        art: artistArtwork({ art: [...resolved.art, ...linked.flatMap(row => array(row.art))] }),
        youtubeBrowseIds: [...youtubeArtistAliases].filter(([, channel]) => channel === youtube?.rawId).map(([browse]) => browse) };
      const redirect = transaction.objectStore('redirects');
      for (const row of linked.filter(row => row.canonicalId !== canonicalId)) {
        artists.delete(row.canonicalId);
        redirect.put({ oldId: row.canonicalId, canonicalId });
      }
      artists.put(saved);
      for (const ref of refs) transaction.objectStore('refs').put({ ...ref, canonicalId });
      for (const page of coverage) transaction.objectStore('sync').put({ ...page, canonicalId });
    };
    transaction.onabort = () => resolve(resolved);
    transaction.oncomplete = () => {
      for (const ref of saved?.refs || []) known.set(key(ref), saved);
      resolve(resolveArtist(resolved));
    };
  });
}
