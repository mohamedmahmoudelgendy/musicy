import { recordingMatchKey, versionedQuery } from './search-keys.js';

const DURATION_TOLERANCE = 12;
const keys = (items) => items.filter(Boolean).map(recordingMatchKey);
const titles = (track) => keys([track.title, ...(track.aliases || [])]);
const credits = (track, artist) => keys([track.artist, artist?.title, ...(artist?.aliases || [])]);
const overlap = (left, right) => left.some((key) => right.includes(key));

export function recordingVersion(track) {
  const titleVersion = versionedQuery(track.title).variant;
  const albumQualifier = /\([^()]+\)\s*$/.exec(track.album || '')?.[0];
  const albumVersion = albumQualifier ? versionedQuery(albumQualifier).variant : '';
  const versions = [track.variant, titleVersion, albumVersion].filter(Boolean).join(' ').split(' ');
  return [...new Set(versions)].sort().join(' ');
}

export function durationMatches(left, right) {
  return Number.isFinite(left) && Number.isFinite(right) && left > 0 && right > 0
    && Math.abs(left - right) <= Math.min(DURATION_TOLERANCE, Math.min(left, right) * 0.07);
}

export function matchCatalogRecording(candidate, recordings, findArtist) {
  if (!candidate.verifiedIsrc && (!candidate.artist || !candidate.duration)) return undefined;
  const matches = [];
  for (const track of recordings) {
    if (recordingVersion(candidate) !== recordingVersion(track)) continue;
    if (candidate.verifiedIsrc && track.verifiedIsrc) {
      if (candidate.verifiedIsrc === track.verifiedIsrc) return track;
      continue;
    }
    if (!durationMatches(candidate.duration, track.duration) || !overlap(titles(candidate), titles(track))) continue;
    if (candidate.artistId && track.artistId && candidate.artistId !== track.artistId) continue;
    if (overlap(credits(candidate, findArtist(candidate.artistId)), credits(track, findArtist(track.artistId)))) {
      matches.push(track);
    }
  }
  return matches.length === 1 ? matches[0] : undefined;
}

export function verifyRecordingDetails(expected, details, artist) {
  const version = recordingVersion(expected);
  if (version.includes('preview')) return false;
  if (details.youtube && !details.sources?.length) return !version;
  if (!details.sources?.length || !details.artist || recordingVersion(details) !== version) return false;
  if (!overlap(titles(expected), titles(details))) return false;
  const expectedCredits = credits(expected, artist);
  if (expectedCredits.length && !overlap(expectedCredits, credits(details))) return false;
  if (!details.duration) return Boolean(expected.duration);
  return !expected.duration || durationMatches(expected.duration, details.duration);
}
