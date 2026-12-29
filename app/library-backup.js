import { isCatalogTrack } from './catalog.js';

export const MAX_BACKUP_BYTES = 5 * 1024 * 1024;
const V1 = 'musicy-library-v1';
const V2 = 'musicy-library-v2';
const MAX_TRACKS = 10_000;
const MAX_PLAYLISTS = 1000;
const repeats = new Set(['off', 'one', 'all']);
const trackStrings = ['recordingId', 'artistId', 'albumId', 'artist', 'album', 'sourceLabel', 'format', 'variant'];
const isRecord = value => value && typeof value === 'object' && !Array.isArray(value);
const isText = (value, limit, required = false) => typeof value === 'string' && value.length <= limit && (!required || Boolean(value.trim()));
const isTrackId = value => typeof value === 'string' && value.length <= 200;
const invalid = () => new Error('This backup contains invalid library data.');

function metadata(track) {
  const copy = { id: track.id, title: track.title, sourceType: track.sourceType };
  for (const key of trackStrings) {
    if (typeof track[key] === 'string') copy[key] = track[key];
  }
  if (Number.isFinite(track.duration) && track.duration >= 0) copy.duration = track.duration;
  if (typeof track.playable === 'boolean') copy.playable = track.playable;
  if (Array.isArray(track.metadataSources)) copy.metadataSources = track.metadataSources;
  return copy;
}

function readTracks(items) {
  if (!Array.isArray(items) || items.length > MAX_TRACKS) throw invalid();
  return items.map(track => {
    if (!isRecord(track) || !isTrackId(track.id) || !isCatalogTrack(track) || !isText(track.title, 1000, true)
        || trackStrings.some(key => track[key] !== undefined && !isText(track[key], 1000))
        || (track.duration !== undefined && (!Number.isFinite(track.duration) || track.duration < 0))
        || (track.playable !== undefined && typeof track.playable !== 'boolean')
        || (track.metadataSources !== undefined && (!Array.isArray(track.metadataSources)
          || track.metadataSources.length > 20 || !track.metadataSources.every(source => isText(source, 1000, true))))) {
      throw invalid();
    }
    const result = metadata(track);
    // Recording IDs can point at another local audio attachment. Trust an exact
    // recording ID only when it identifies this track in a supported format.
    const providerKey = track.id.replace(/^yt-/, 'yt:').replace(/^musicbrainz-/, 'musicbrainz:');
    if (![track.id, providerKey].some(key => result.recordingId === 'recording:' + key)) delete result.recordingId;
    return result;
  });
}

function playerSettings(value) {
  if (!isRecord(value) || !Number.isFinite(value.volume) || value.volume < 0 || value.volume > 1
      || typeof value.muted !== 'boolean' || !repeats.has(value.repeatMode)) throw invalid();
  return { volume: value.volume, muted: value.muted, repeatMode: value.repeatMode };
}

export function validateLibraryBackup(data) {
  if (!isRecord(data) || ![V1, V2].includes(data.format)) {
    throw new Error('Choose a Musicy library backup with a supported version.');
  }
  const likes = readTracks(data.likes);
  if (!Array.isArray(data.playlists) || data.playlists.length > MAX_PLAYLISTS) throw invalid();
  const ids = new Set();
  const playlists = data.playlists.map(playlist => {
    if (!isRecord(playlist) || !isText(playlist.id, 200, true) || ids.has(playlist.id)
        || !isText(playlist.name, 200, true) || (playlist.kind !== undefined && playlist.kind !== 'album')
        || ['collectionId', 'artist'].some(key => playlist[key] !== undefined && !isText(playlist[key], 1000))) {
      throw invalid();
    }
    ids.add(playlist.id);
    const { id, name, kind, collectionId, artist } = playlist;
    const tracks = readTracks(playlist.tracks);
    return { id, name, tracks, ...(kind === 'album' ? { kind, collectionId, artist } : {}) };
  });
  const settings = data.format === V2 ? playerSettings(data.settings) : undefined;
  return { likes, playlists, settings };
}

export function readLibraryBackup(json) {
  if (typeof json !== 'string') throw invalid();
  if (json.length > MAX_BACKUP_BYTES || new TextEncoder().encode(json).length > MAX_BACKUP_BYTES) {
    throw new Error('Choose a library backup up to 5 MB.');
  }
  let data;
  try { data = JSON.parse(json); } catch { throw new Error('This file is not valid JSON.'); }
  return validateLibraryBackup(data);
}

export function createLibraryBackup(library) {
  const tracks = items => items.filter(track => isCatalogTrack(track)).map(metadata);
  const data = {
    format: V2,
    createdAt: new Date().toISOString(),
    likes: tracks(library.likedTracks),
    playlists: library.playlists.map(({ id, name, kind, collectionId, artist, tracks: items }) => ({
      id, name, kind, collectionId, artist, tracks: tracks(items)
    })),
    settings: playerSettings(library)
  };
  const json = JSON.stringify(data);
  readLibraryBackup(json);
  return json;
}

function appendTracks(existing, incoming, allowRepeats) {
  const counts = new Map();
  for (const track of existing) counts.set(track.id, (counts.get(track.id) || 0) + 1);
  const next = [...existing];
  const seen = new Map();
  for (const track of incoming) {
    const count = (seen.get(track.id) || 0) + 1;
    seen.set(track.id, count);
    if ((!allowRepeats && count > 1) || (counts.get(track.id) || 0) >= count) continue;
    next.push(track);
  }
  return next;
}

export function planLibraryRestore(library, backup, deviceTracks, restoreSettings = false) {
  const device = new Map(deviceTracks.map(track => [track.id, track]));
  const missing = new Set();
  function usable(items) {
    return items.flatMap(track => {
      if (track.sourceType !== 'device') return [track];
      const local = device.get(track.id);
      if (local) return [{ ...local }];
      missing.add(track.id);
      return [];
    });
  }
  const likedTracks = appendTracks(library.likedTracks, usable(backup.likes), false);
  const playlists = [...library.playlists];
  const positions = new Map(playlists.map((playlist, index) => [playlist.id, index]));
  let addedPlaylists = 0;
  let existingPlaylists = 0;
  let conflicts = 0;
  let duplicates = usable(backup.likes).length - (likedTracks.length - library.likedTracks.length);
  let addedTracks = 0;
  for (const playlist of backup.playlists) {
    const tracks = usable(playlist.tracks);
    const index = positions.get(playlist.id);
    if (index === undefined) {
      playlists.push({ ...playlist, tracks });
      addedPlaylists++;
      addedTracks += tracks.length;
    } else {
      const existing = playlists[index];
      const merged = appendTracks(existing.tracks, tracks, true);
      if (playlist.name !== existing.name) conflicts++;
      duplicates += tracks.length - (merged.length - existing.tracks.length);
      if (merged.length !== existing.tracks.length) playlists[index] = { ...existing, tracks: merged };
      existingPlaylists++;
      addedTracks += merged.length - existing.tracks.length;
    }
  }
  return {
    changes: { likedTracks, playlists, ...(restoreSettings ? backup.settings : {}) },
    summary: {
      likes: likedTracks.length - library.likedTracks.length,
      playlists: addedPlaylists,
      existingPlaylists,
      playlistTracks: addedTracks,
      duplicates,
      conflicts,
      missingFiles: missing.size
    }
  };
}
