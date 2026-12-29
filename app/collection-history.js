import { searchKey } from './search-keys.js';
import { trackArtist } from './search-track-row.js';
import { consolidateArtistHistory } from './history-migration.js';
import { verifiedArtistMatch } from './search-metadata.js';
import { privateHistoryEnabled } from './storage.js';

const HISTORY_KEY = 'musicy-collection-history';
export const HISTORY_AGE = 30 * 24 * 60 * 60 * 1000;
const HISTORY_LIMIT = 30;
const PLAY_LIMIT = 24;
const history = { artists: [], albums: [] };
try {
  const saved = JSON.parse(localStorage.getItem(HISTORY_KEY));
  for (const group of ['artists', 'albums']) {
    if (Array.isArray(saved?.[group])) history[group] = saved[group].filter(item => typeof item?.title === 'string');
  }
} catch {}

function saveHistory(notify = true, reason = 'updated') {
  try { localStorage.setItem(HISTORY_KEY, JSON.stringify(history)); } catch { return false; }
  if (notify) document.dispatchEvent(new CustomEvent('musicy-history', { detail: reason }));
  return true;
}

export function expireCollectionHistory(now = Date.now()) {
  let changed = false;
  for (const group of ['artists', 'albums']) {
    const prior = history[group];
    const reconciled = group === 'artists' ? consolidateArtistHistory(prior) : prior;
    history[group] = reconciled.flatMap(item => {
      const lastAccessed = Number.isFinite(item.lastAccessed) ? item.lastAccessed : now;
      if (now - lastAccessed >= HISTORY_AGE) return [];
      const plays = Array.isArray(item.plays) ? item.plays.filter(time => Number.isFinite(time) && now - time < HISTORY_AGE) : [];
      if (lastAccessed === item.lastAccessed && plays.length === item.plays?.length) return [item];
      return [{ ...item, lastAccessed, plays }];
    }).sort((a, b) => b.lastAccessed - a.lastAccessed).slice(0, HISTORY_LIMIT);
    if (JSON.stringify(prior) !== JSON.stringify(history[group])) changed = true;
  }
  if (changed) saveHistory(false);
  return changed;
}

export function rememberCollection(kind, item, playedAt, save = true) {
  if (privateHistoryEnabled()) return;
  if (!history[kind + 's'] || !item.title) return;
  const now = Date.now();
  expireCollectionHistory(now);
  const group = kind + 's';
  const items = history[group];
  const previous = items.find(entry => sameCollection(kind, entry, item));
  const details = Object.fromEntries(Object.entries(item).filter(([, value]) => value != null && value !== ''));
  const plays = previous?.plays || [];
  const lastAccessed = playedAt ?? now;
  const next = { ...previous, ...details, lastAccessed: Math.max(lastAccessed, previous?.lastAccessed || 0),
    plays: playedAt ? [playedAt, ...plays].slice(0, PLAY_LIMIT) : plays };
  history[group] = (kind === 'artist' ? consolidateArtistHistory([next, ...items])
    : [next, ...items.filter(entry => entry !== previous)].sort((a, b) => b.lastAccessed - a.lastAccessed))
    .slice(0, HISTORY_LIMIT);
  if (save) saveHistory();
}

export function resolveCollectionHistory(kind, original, resolved) {
  if (privateHistoryEnabled()) return;
  const group = kind + 's';
  const index = history[group].findIndex(entry => sameCollection(kind, entry, original));
  if (index < 0) return;
  const details = Object.fromEntries(Object.entries(resolved).filter(([, value]) => value != null && value !== ''));
  history[group][index] = { ...history[group][index], ...details };
  if (kind === 'artist') history[group] = consolidateArtistHistory(history[group]);
  saveHistory(false);
}

export function removeCollection(kind, item) {
  const group = kind + 's';
  history[group] = history[group].filter(entry => !sameCollection(kind, entry, item));
  saveHistory(true, 'removed');
}

export function migrateListeningHistory(tracks, catalog) {
  if (privateHistoryEnabled()) return;
  const migration = HISTORY_KEY + '-timed';
  try {
    if (localStorage.getItem(migration)) return;
  } catch { return; }
  expireCollectionHistory();
  const previous = { ...history };
  for (const track of [...tracks].reverse()) {
    for (const kind of ['album', 'artist']) {
      const item = trackCollection(kind, track, catalog);
      if (item) rememberCollection(kind, item, track.playedAt, false);
    }
  }
  if (!saveHistory(false)) {
    Object.assign(history, previous);
    return;
  }
  try { localStorage.setItem(migration, '1'); } catch {}
}

export function albumTitleKey(title) {
  return searchKey(title.replace(/^(?:[اآأإ]لبوم|album)\s+/iu, ''));
}

export function sameCollection(kind, first, second) {
  if (kind === 'artist') return verifiedArtistMatch(first, second);
  if (first.id && second.id && first.id === second.id) return true;
  if (first.id && second.id) return false;
  const name = kind === 'album' ? albumTitleKey : searchKey;
  return name(first.title) === name(second.title)
    && (kind === 'artist' || !first.artist || !second.artist || searchKey(first.artist) === searchKey(second.artist));
}

export function trackCollection(kind, track, catalog) {
  if (kind === 'artist') {
    if (!track.artist || track.artist === 'Unknown artist') return;
    return trackArtist(track, catalog) || { title: track.artist };
  }
  const albumName = track.album && albumTitleKey(track.album);
  const isSingles = !albumName || ['سنجلات', 'سنغلات', 'singles', 'single'].includes(albumName);
  const catalogTrack = catalog?.recording(track.id);
  let known = catalogTrack?.albumId && (isSingles || albumTitleKey(catalogTrack.album || '') === albumName)
    ? catalogTrack : undefined;
  const artist = catalog?.artist(track.artistId);
  const directory = artist && catalog.directory(artist.id);
  if (!known && !track.albumId && directory) {
    const matches = directory.tracks.filter(entry => entry.albumId && (
      isSingles ? searchKey(entry.title) === searchKey(track.title) : albumTitleKey(entry.album || '') === albumName));
    const albums = new Map(matches.map(entry => [entry.albumId, entry]));
    if (albums.size === 1) [known] = albums.values();
  }
  const title = isSingles ? known?.album : track.album;
  if (!title) return;
  const albumId = track.albumId || known?.albumId;
  let id;
  if (/^(yt-|mb-|audius-)/.test(albumId || '') || /^\d+$/.test(albumId || '')) id = albumId;
  else if (/^MPRE/.test(albumId || '')) id = 'yt-' + albumId;
  return { id, title, artist: track.artist, artistId: track.artistId, artworkUrl: track.artworkUrl };
}

export function collectionHistoryItems(kind) {
  expireCollectionHistory();
  return [...history[kind + 's']];
}

export function libraryHistory(kind, state, catalog) {
  expireCollectionHistory();
  const entries = history[kind + 's'].map(item => ({ ...item, tracks: [] }));
  const tracks = [...state.recentTracks, ...state.likedTracks, ...state.playlists.flatMap(entry => entry.tracks)];
  for (const track of tracks) {
    const item = trackCollection(kind, track, catalog);
    if (!item) continue;
    let entry = entries.find(candidate => sameCollection(kind, candidate, item));
    if (!entry) continue;
    if (!entry.id && item.id) {
      entry.id = item.id;
      entry.externalIds = item.externalIds;
    }
    if (!entry.tracks.some(existing => existing.id === track.id)) entry.tracks.push(track);
  }
  return entries;
}
