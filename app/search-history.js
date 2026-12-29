import { isCatalogTrack } from './catalog.js';
import { resolveArtist } from './artist-identity.js';
import { consolidateArtistHistory } from './history-migration.js';
import { searchKey } from './search-keys.js';
import { HISTORY_AGE, privateHistoryEnabled } from './storage.js';

const key = 'musicy-recent-searches';
const limit = 6;
export const searchHistoryLabels = Object.freeze({
  query: 'Search', artist: 'Artist', album: 'Album', playlist: 'Playlist', track: 'Song'
});

const sameEntry = (a, b) => a.kind === b.kind && (a.kind === 'query'
  ? searchKey(a.label) === searchKey(b.label) : a.item.id === b.item.id);

function validEntry(entry) {
  return Boolean(typeof entry?.label === 'string' && entry.label.trim()
    && Object.hasOwn(searchHistoryLabels, entry.kind)
    && (entry.kind === 'query' || typeof entry.item?.id === 'string' && entry.item.id)
    && (entry.kind !== 'track' || isCatalogTrack(entry.item)));
}

function selectionData(kind, item) {
  if (kind === 'track') {
    const { sourceUrl, url, audioUrl, ...metadata } = item;
    return metadata;
  }
  return {
    id: item.id, title: item.title, name: item.name, artist: item.artist, artistId: item.artistId,
    artworkUrl: item.artworkUrl, externalIds: item.externalIds, sourceIds: item.sourceIds,
    canonicalId: item.canonicalId, refs: item.refs, art: item.art
  };
}

export function createSearchHistory({ storage = globalThis.localStorage, now = Date.now,
  isPrivate = privateHistoryEnabled } = {}) {
  const listeners = new Set();
  let recent = [];
  let saved;
  try {
    saved = JSON.parse(storage?.getItem(key));
    if (Array.isArray(saved)) {
      recent = saved.map(entry => typeof entry === 'string' ? { kind: 'query', label: entry } : entry)
        .filter(validEntry).map(entry => ({
          ...entry, item: entry.kind === 'query' ? undefined : selectionData(entry.kind, entry.item),
          selectedAt: Number.isFinite(entry.selectedAt) ? entry.selectedAt : now()
        }));
    }
  } catch {}

  function save() {
    try { storage?.setItem(key, JSON.stringify(recent)); } catch {}
  }

  function items() {
    const current = now();
    const fresh = consolidateArtistHistory(recent.filter(entry =>
      entry.selectedAt <= current && current - entry.selectedAt < HISTORY_AGE), true);
    const unique = fresh.filter((entry, index) => !fresh.slice(0, index).some(previous => sameEntry(entry, previous))).slice(0, limit);
    if (JSON.stringify(unique) !== JSON.stringify(recent)) {
      recent = unique;
      save();
    }
    return [...recent];
  }
  function changed() {
    save();
    for (const notify of listeners) notify();
  }
  function remember(kind, item) {
    if (isPrivate()) return;
    if (kind === 'artist') item = resolveArtist(item);
    const label = kind === 'query' ? item : item?.title || item?.name;
    const entry = { kind, label, item: kind === 'query' ? undefined : item, selectedAt: now() };
    if (!validEntry(entry)) return;
    if (entry.item) entry.item = selectionData(kind, item);
    recent = [entry, ...items().filter(previous => kind === 'artist' || !sameEntry(entry, previous))];
    items();
    changed();
  }
  const contains = entry => items().some(previous => sameEntry(previous, entry));
  items();
  if (saved !== null && JSON.stringify(recent) !== JSON.stringify(saved)) save();

  return {
    items, contains,
    confirmQuery: query => remember('query', query),
    select: (kind, item) => remember(kind, item),
    reopen(entry) {
      if (contains(entry)) remember(entry.kind, entry.kind === 'query' ? entry.label : entry.item);
    },
    remove(entry) {
      if (!contains(entry)) return false;
      recent = recent.filter(item => !sameEntry(item, entry));
      changed();
      return true;
    },
    subscribe(notify) {
      listeners.add(notify);
      return () => listeners.delete(notify);
    }
  };
}
