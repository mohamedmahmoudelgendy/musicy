import { artistArtwork, resolveArtist } from './artist-identity.js';
import { mergeMetadataRows, metadataSources } from './search-metadata.js';
import { recordingVersion } from './recording-match.js';

const providers = { 'YouTube Music': 'youtube', Albumaty: 'albumaty', MusicBrainz: 'musicbrainz', Audius: 'audius' };
const directoryOrder = ['albumaty', 'youtube', 'musicbrainz', 'audius'];

function withRefs(row, kind) {
  const provider = providers[row.sourceLabel];
  const refs = [...(row.refs || [])];
  if (provider && row.id && !refs.some(ref => ref.provider === provider && ref.kind === kind)) {
    refs.push({ provider, kind, rawId: row.id.replace(/^(yt-|mb-|musicbrainz-|albumaty-)/, '') });
  }
  const releaseDate = row.releaseDate || (row.year ? String(row.year) : undefined);
  const version = kind === 'recording' ? { variant: recordingVersion(row) } : {
    releaseDate, datePrecision: releaseDate ? ['year', 'month', 'day'][releaseDate.split('-').length - 1] : undefined
  };
  return { ...row, refs, ...version };
}

export function mergeDirectoryRecordings(...lists) {
  const rows = new Map();
  for (const row of lists.flat()) {
    const track = withRefs(row, 'recording');
    const recording = track.verifiedIsrc ? 'isrc:' + track.verifiedIsrc : track.recordingId || track.id;
    const key = JSON.stringify([recording, track.variant]);
    const prior = rows.get(key);
    if (!prior) {
      rows.set(key, track);
      continue;
    }
    const primary = track.sourceType === 'device' ? track : prior;
    rows.set(key, { ...primary,
      metadataSources: [...new Set([...metadataSources(prior), ...metadataSources(track)])].sort(),
      refs: [...new Map([...prior.refs, ...track.refs].map(ref => [ref.provider + ':' + ref.rawId, ref])).values()]
    });
  }
  return [...rows.values()];
}

export function combineArtistDirectories(item, directories, coverage = []) {
  const ordered = [...directories].sort((a, b) => directoryOrder.indexOf(a.provider) - directoryOrder.indexOf(b.provider));
  const art = artistArtwork({ art: [...artistArtwork(item), ...ordered.flatMap(directory => directory.artworkUrl && directory.provider
    ? [{ provider: directory.provider, role: 'portrait', url: directory.artworkUrl }] : [])] });
  const artist = resolveArtist({ ...item, art });
  return {
    catalogArtist: artist, art, artworkUrl: art[0]?.url,
    tracks: mergeDirectoryRecordings(...ordered.map(directory => directory.tracks || [])),
    albums: mergeMetadataRows('album', ...ordered.map(directory => (directory.albums || []).map(album =>
      withRefs({ ...album, artist: album.artist || artist.title, artistId: artist.canonicalId }, 'release')))),
    coverage, relatedArtists: ordered.flatMap(directory => directory.relatedArtists || [])
  };
}

export function newestReleases(albums) {
  const dated = albums.filter(row => /^\d{4}(?:-\d{2}){0,2}$/.test(row.releaseDate || String(row.year || '')))
    .map(row => {
      const [year, month, day] = (row.releaseDate || String(row.year)).split('-').map(Number);
      if (!year || (month && (month < 1 || month > 12)) || (day && (day < 1 || day > 31))) return;
      return { row, low: Date.UTC(year, (month || 1) - 1, day || 1),
        high: day ? Date.UTC(year, month - 1, day) : Date.UTC(month ? year : year + 1, month || 0, 1) - 1 };
    }).filter(Boolean);
  if (!dated.length) return [];
  const threshold = Math.max(...dated.map(item => item.low));
  return dated.filter(item => item.high >= threshold).sort((a, b) => b.low - a.low || a.row.id.localeCompare(b.row.id))
    .map(item => item.row);
}
