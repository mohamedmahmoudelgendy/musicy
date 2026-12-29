import { recordingMatchKey, versionedQuery } from './search-keys.js';

const DURATION_TOLERANCE = 12;
const keys = (items) => items.filter(Boolean).map(recordingMatchKey);
const titles = (track) => keys([track.title, ...(track.aliases || [])]);
const credits = (track, artist) => keys([track.artist, artist?.title, ...(artist?.aliases || [])]);
const overlap = (left, right) => left.some((key) => right.includes(key));

export function recordingVersion(track) {
  const titleVersion = versionedQuery(track.title).variant;
  const albumQualifier = /\([^()]+\)\s*$/.exec(track.album || '')?.[0];
  const albumVersion = versionedQuery(albumQualifier || track.album || '').variant;
  const versions = [track.variant, titleVersion, albumVersion].filter(Boolean).join(' ').split(' ').filter(Boolean);
  if (versions.some(version => ['acoustic', 'instrumental', 'radio-edit', 'sped-up', 'slowed', 'demo'].includes(version))) {
    const legacyEdit = versions.indexOf('edit');
    if (legacyEdit >= 0) versions.splice(legacyEdit, 1);
  }
  return [...new Set(versions)].sort().join(' ');
}

export function durationMatches(left, right) {
  return Number.isFinite(left) && Number.isFinite(right) && left > 0 && right > 0
    && Math.abs(left - right) <= Math.min(DURATION_TOLERANCE, Math.min(left, right) * 0.07);
}

export function matchCatalogRecording(candidate, recordings, findArtist) {
  if (!candidate.verifiedIsrc && !candidate.artist) return undefined;
  const matches = [];
  const verified = [];
  for (const track of recordings) {
    if (candidate.sourceType === 'device' || track.sourceType === 'device') continue;
    if (recordingVersion(candidate) !== recordingVersion(track)) continue;
    if (candidate.verifiedIsrc && track.verifiedIsrc) {
      if (candidate.verifiedIsrc === track.verifiedIsrc) verified.push(track);
      continue;
    }
    if (!durationMatches(candidate.duration, track.duration)) continue;
    if (candidate.sourceType && candidate.sourceType === track.sourceType && candidate.id !== track.id) continue;
    if (!overlap(titles(candidate), titles(track))) continue;
    const candidateArtist = findArtist(candidate.artistId);
    const trackArtist = findArtist(track.artistId);
    if ((candidate.artistId || track.artistId) && !(candidate.artistId && candidate.artistId === track.artistId) &&
        !(candidateArtist && candidateArtist === trackArtist)) continue;
    if (overlap(credits(candidate, candidateArtist), credits(track, trackArtist))) {
      matches.push(track);
    }
  }
  const preferred = verified.length ? verified : matches;
  return preferred.length === 1 ? preferred[0] : undefined;
}

export function verifyRecordingDetails(expected, details, artist) {
  const version = recordingVersion(expected);
  if (version.includes('preview')) return false;
  if (details.youtube && !details.sources?.length) return !version;
  if (!details.sources?.length || !details.artist || recordingVersion(details) !== version) return false;
  if (!overlap(titles(expected), titles(details))) return false;
  const expectedCredits = credits(expected, artist);
  if (expectedCredits.length && !overlap(expectedCredits, credits(details))) return false;
  return true;
}

export function recordingFileKey(track) {
  return track.recordingId || (/^yt-[A-Za-z0-9_-]{11}$/.test(track.id)
    ? 'recording:yt:' + track.id.slice(3) : 'recording:' + track.id);
}

export function recordingFileMatchKey(track) {
  const title = recordingMatchKey(track.title || '');
  const artist = recordingMatchKey(track.artist || '');
  return title && artist && artist !== 'unknown artist'
    ? JSON.stringify([title, artist, recordingVersion(track)]) : undefined;
}
