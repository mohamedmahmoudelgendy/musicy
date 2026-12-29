// Metadata-only matching. Keep playback sources and recording variants out of entity resolution.
import { oneEdit, phoneticKey, queryTokens, searchKey } from './search-keys.js';
import { artistArtwork, canonicalArtistKey, resolveArtist } from './artist-identity.js';

const aliases = [
  ['رامي صبري', 'Ramy Sabry', 'Rami Sabri', 'Ramy Sabri', 'Rami Sabry'],
  ['رامي جمال', 'Ramy Gamal', 'Rami Gamal', 'Ramy Jamal', 'Rami Jamal'],
  ['مها فتوني', 'مها فتون', 'Maha Ftouni']
];
const aliasIndex = new Map(aliases.flatMap(group => group.map(name => [searchKey(name), group])));
const keys = names => [...new Set(names.filter(Boolean).map(searchKey).filter(Boolean))];
const listAliases = row => [...(row?.aliases || []), ...(row?.metadataAliases || [])];
export const artistNames = row => {
  const names = [row?.title, ...listAliases(row)].filter(Boolean);
  return [...new Set(names.flatMap(name => aliasIndex.get(searchKey(name)) || [name]))];
};
const artistKeys = row => keys(artistNames(row));
const intersects = (a, b) => a.some(value => b.includes(value));

function sameWord(a, b) {
  if (a === b || (a.length >= 3 && b.startsWith(a)) || oneEdit(a, b)) return true;
  const phonetic = phoneticKey(a);
  return phonetic.length >= 3 && phonetic === phoneticKey(b);
}

export function fuzzyArtistMatch(query, row) {
  const words = queryTokens(query);
  return words.length > 0 && artistNames(row).some(name => {
    const candidate = queryTokens(name);
    return candidate.length === words.length && words.every((word, index) => sameWord(word, candidate[index]));
  });
}

// Try alternative spellings of each field independently; do not require the fields to be in a fixed order.
function combinedFieldsMatch(query, fields, requireTitle) {
  const wanted = queryTokens(query);
  if (!wanted.length) return false;
  const usable = fields.map(names => keys(names).slice(0, 16).map(queryTokens));
  function visit(index, remaining, titleUsed) {
    if (!remaining.length) return !requireTitle || titleUsed;
    if (index >= usable.length) return false;
    for (const phrase of usable[index]) {
      const rest = [...remaining];
      const initial = rest.length;
      for (const token of phrase) {
        const exact = rest.indexOf(token);
        const hit = exact >= 0 ? exact : rest.findIndex(word => sameWord(word, token));
        if (hit >= 0) rest.splice(hit, 1);
      }
      if (rest.length < initial && visit(index + 1, rest, titleUsed || index === 0)) return true;
    }
    return visit(index + 1, remaining, titleUsed);
  }
  return visit(0, wanted, false);
}

export function trackMetadataMatch(query, track, artist) {
  const performer = { title: track.artist, aliases: artistNames(artist) };
  return combinedFieldsMatch(query, [
    [track.title, ...listAliases(track)], artistNames(performer), [track.album]
  ], false);
}

export function albumMetadataMatch(query, album, artist) {
  return combinedFieldsMatch(query, [
    [album.title, ...listAliases(album)], artistNames({ title: album.artist, aliases: artistNames(artist) })
  ], true);
}

const sourceLabels = { albumaty: 'Albumaty', youtube: 'YouTube Music', musicbrainz: 'MusicBrainz', audius: 'Audius' };
export function metadataSources(row) {
  if (row.sourceType === 'device') return [];
  return [...new Set([
    ...(row.metadataSources || []), row.sourceLabel,
    ...(row.refs || []).filter(ref => ref.kind === 'release' || ref.kind === 'recording')
      .map(ref => sourceLabels[ref.provider])
  ].filter(Boolean))].sort();
}

function providerIds(row) {
  const ids = { ...row.metadataExternalIds, ...row.externalIds };
  if (row.sourceLabel && row.id != null) ids[`source:${row.sourceLabel}`] = row.id;
  return ids;
}

function conflicts(a, b) {
  const other = providerIds(b);
  return Object.entries(providerIds(a)).some(([source, id]) => id && other[source] && String(id) !== String(other[source]));
}

function sameId(a, b, kind) {
  if (kind === 'artist' && a.canonicalId && a.canonicalId === b.canonicalId) return true;
  if (kind === 'artist' && a.artistId && a.artistId === b.artistId) return true;
  if (a.id != null && a.id === b.id && a.sourceLabel === b.sourceLabel) return true;
  return Object.entries(a.externalIds || {}).some(([source, id]) => id && String(id) === String(b.externalIds?.[source] || ''));
}

export function verifiedArtistMatch(a, b) {
  if (!a || !b) return false;
  const left = resolveArtist(a), right = resolveArtist(b);
  return !conflicts(left, right) && sameId(left, right, 'artist');
}

function alternateArtistName(a, b) {
  return a.title && b.title && searchKey(a.title) !== searchKey(b.title) &&
    intersects(artistKeys({ title: a.title, aliases: a.aliases }), artistKeys({ title: b.title, aliases: b.aliases }));
}

function metadataMatch(a, b, kind) {
  if (kind === 'artist') return false;
  if (!intersects(keys([a.title, ...listAliases(a)]), keys([b.title, ...listAliases(b)]))) return false;
  const artistMatches = a.artistId && a.artistId === b.artistId ||
    alternateArtistName({ title: a.artist }, { title: b.artist });
  return Boolean(artistMatches && a.year && b.year && String(a.year) === String(b.year) &&
    searchKey(a.edition || '') === searchKey(b.edition || ''));
}

function combine(prior, row, kind, verified) {
  const names = kind === 'artist' ? artistNames : value => [value.title, ...listAliases(value)];
  prior.metadataAliases = [...new Set([...names(prior), ...names(row)])].filter(name => name !== prior.title);
  prior.metadataSources = [...new Set([...metadataSources(prior), ...metadataSources(row)])].sort();
  prior.metadataExternalIds = { ...providerIds(row), ...providerIds(prior) };
  const identities = value => kind === 'artist' ? [value.artistId || value.id] : [value.id];
  prior.metadataIdentities = [...new Set([...(prior.metadataIdentities || []), ...(row.metadataIdentities || []),
    ...identities(prior), ...identities(row)].filter(Boolean))];
  if (kind === 'album') {
    prior.sourceIds = [...new Set([prior.id, ...(prior.sourceIds || []), row.id, ...(row.sourceIds || [])].filter(Boolean))];
    prior.refs = [...new Map([...(prior.refs || []), ...(row.refs || [])]
      .map(ref => [ref.provider + ':' + ref.rawId, ref])).values()];
    if ((row.releaseDate || '').length > (prior.releaseDate || '').length) {
      prior.releaseDate = row.releaseDate;
      prior.datePrecision = row.datePrecision;
    }
  }
  if (verified) prior.externalIds = { ...row.externalIds, ...prior.externalIds };
  if (kind === 'artist') {
    prior.refs = [...new Map([...(prior.refs || []), ...(row.refs || [])].map(ref => [ref.provider, ref])).values()];
    prior.art = artistArtwork({ art: [...artistArtwork(prior), ...artistArtwork(row)] });
    prior.artworkUrl = prior.art[0]?.url || prior.artworkUrl || row.artworkUrl;
    prior.canonicalId = canonicalArtistKey(prior);
  }
  for (const field of ['artworkUrl', 'artist', 'year', 'tracks']) {
    if (!prior[field]) prior[field] = row[field];
  }
  return prior;
}

function mergeGroups(rows, kind, verified) {
  const neighbors = rows.map(() => new Set());
  for (let right = 1; right < rows.length; right++) {
    for (let left = 0; left < right; left++) {
      const a = rows[left], b = rows[right];
      if (!(verified ? sameId(a, b, kind) : metadataMatch(a, b, kind)) || conflicts(a, b)) continue;
      neighbors[left].add(right);
      neighbors[right].add(left);
    }
  }
  const visited = new Set();
  const consumed = new Set();
  for (let index = 0; index < rows.length; index++) {
    if (visited.has(index) || !neighbors[index].size) continue;
    const group = [index];
    visited.add(index);
    for (const member of group) for (const next of neighbors[member]) {
      if (visited.has(next)) continue;
      visited.add(next);
      group.push(next);
    }
    const compatible = group.every((a, position) => group.slice(position + 1).every(b =>
      verified ? !conflicts(rows[a], rows[b]) : neighbors[a].has(b)));
    if (!compatible) continue;
    for (const member of group.slice(1).sort((a, b) => a - b)) {
      combine(rows[index], rows[member], kind, verified);
      consumed.add(member);
    }
  }
  return rows.filter((_, index) => !consumed.has(index));
}

export function mergeMetadataRows(kind, ...lists) {
  const rows = lists.flat().filter(row => row?.title).map(row => ({
    ...(kind === 'artist' ? resolveArtist(row) : row), metadataSources: metadataSources(row)
  }));
  // Resolve alternate names against the whole batch before assigning any aliases.
  const verified = mergeGroups(rows, kind, true);
  return kind === 'artist' ? verified : mergeGroups(verified, kind, false);
}
