import { searchKey } from './search-keys.js';
import { makeId } from './ids.js';

const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });
const text = value => typeof value === 'string' ? value : '';
const duration = track => Number.isFinite(track.duration) ? track.duration : null;

export function libraryTrackRows(tracks, query = '', sort = 'original') {
  const tokens = searchKey(query).split(' ').filter(Boolean);
  const rows = tracks.map((track, index) => ({ track, index })).filter(({ track }) => {
    const metadata = searchKey([track.title, track.artist, track.album].map(text).join(' '));
    return tokens.every(token => metadata.includes(token));
  });
  const compare = (left, right) => {
    const a = left.track, b = right.track;
    if (sort === 'title') return collator.compare(text(a.title), text(b.title));
    if (sort === 'artist') return collator.compare(text(a.artist), text(b.artist)) || collator.compare(text(a.title), text(b.title));
    if (sort === 'album') return collator.compare(text(a.album), text(b.album)) || collator.compare(text(a.title), text(b.title));
    if (sort === 'shortest' || sort === 'longest') {
      const x = duration(a), y = duration(b);
      if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
      return sort === 'shortest' ? x - y : y - x;
    }
    return 0;
  };
  return rows.sort((a,b) => compare(a,b) || a.index - b.index);
}

export function moveLibraryTrack(tracks, from, to) {
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < 0 ||
      from >= tracks.length || to >= tracks.length || from === to) return false;
  const [track] = tracks.splice(from,1);
  tracks.splice(to,0,track);
  return true;
}

export function removeLibraryTracks(tracks, selected) {
  return tracks.filter(track => !selected.has(track.occurrenceId));
}

export function playlistOccurrences(tracks) {
  const ids = new Set();
  return tracks.map(track => {
    let occurrenceId = track.occurrenceId;
    if (typeof occurrenceId !== 'string' || !occurrenceId || ids.has(occurrenceId)) occurrenceId = makeId('slot');
    ids.add(occurrenceId);
    return occurrenceId === track.occurrenceId ? track : { ...track, occurrenceId };
  });
}

export function playlistQueueEntries(playlist) {
  return playlist ? playlistOccurrences(playlist.tracks).map(({ chartOrigin, ...track }) => ({
    ...track, playlistOrigin: { id: playlist.id, occurrenceId: track.occurrenceId }
  })) : [];
}

export function nextPlaylistName(requested, playlists, ignoreId) {
  const existing = new Set(playlists.filter(list => list.id !== ignoreId).map(list => list.name.toLocaleLowerCase()));
  let name = requested, index = 2;
  while (existing.has(name.toLocaleLowerCase())) {
    const suffix = ` (${index++})`;
    name = requested.slice(0, 200 - suffix.length).trimEnd() + suffix;
  }
  return name;
}
