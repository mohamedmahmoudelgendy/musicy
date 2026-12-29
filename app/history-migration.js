import { resolveArtist } from './artist-identity.js';
import { mergeMetadataRows, verifiedArtistMatch } from './search-metadata.js';

export function consolidateArtistHistory(rows, wrapped = false) {
  const stamp = wrapped ? 'selectedAt' : 'lastAccessed';
  const ordered = [...rows].sort((a, b) => (b[stamp] || 0) - (a[stamp] || 0));
  const kept = [];
  for (const row of ordered) {
    if (wrapped && row.kind !== 'artist') {
      kept.push(row);
      continue;
    }
    const item = resolveArtist(wrapped ? row.item : row);
    if (!item) continue;
    const prior = kept.find(candidate => (!wrapped || candidate.kind === 'artist') &&
      verifiedArtistMatch(wrapped ? candidate.item : candidate, item));
    if (!prior) {
      kept.push(wrapped ? { ...row, item } : item);
      continue;
    }
    const preferred = wrapped ? prior.item : prior;
    const merged = mergeMetadataRows('artist', [preferred, item])[0];
    if (wrapped) prior.item = merged;
    else Object.assign(prior, merged, { plays: [...new Set([...(prior.plays || []), ...(row.plays || [])])].sort((a,b) => b-a).slice(0,24) });
  }
  return kept;
}
