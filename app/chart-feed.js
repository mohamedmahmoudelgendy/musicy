// Chart UI state contains metadata only, not media URLs or audio data.
import { interfaceLanguage, translate as t } from './interface-preferences.js';
import { chartArtworkUrl } from './chart-artwork.js';
const ROUTES = {
  explore: '/api/global/explore',
  EG: '/api/global/browse?section=charts&key=EG',
  ZZ: '/api/global/browse?section=charts&key=ZZ'
};

export const CHARTS = Object.freeze([
  { id: 'trending-now', key: 'explore', title: 'Trending Now', badge: 'NOW',
    source: 'YouTube Music · Explore' },
  { id: 'trending-eg', key: 'EG', title: 'Trending 20 Egypt', badge: 'EG',
    source: 'YouTube Music · Egypt chart', matches: title => /trending/i.test(title) && /\b20\b/.test(title) },
  { id: 'daily-top', key: 'ZZ', title: 'Daily Top Music', badge: 'TOP',
    source: 'YouTube Music · Global chart', matches: title => /daily/i.test(title) && /top/i.test(title) }
]);

export const chartFeedKey = chart => chart.key;
const textField = (value, limit = 160) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
const validTracks = entries => Array.isArray(entries)
  ? entries.filter(track => textField(track?.title)).slice(0, 200).map(track => ({
      id: textField(track.id), title: textField(track.title), artist: textField(track.artist),
      artworkUrl: chartArtworkUrl(track.artworkUrl), sourceLabel: textField(track.sourceLabel)
    }))
  : [];
const validPlaylists = entries => Array.isArray(entries) ? entries.filter(playlist => textField(playlist?.title)).slice(0, 8) : [];

function validRelease(item) {
  return {
    id: textField(item.id), title: textField(item.title), artist: textField(item.artist),
    artistId: textField(item.artistId), browseId: textField(item.browseId), sourceLabel: textField(item.sourceLabel),
    sourceType: textField(item.sourceType), artworkUrl: chartArtworkUrl(item.artworkUrl),
    year: Number.isSafeInteger(item.year) ? item.year : /^\d{4}$/.test(item.year) ? Number(item.year) : null,
    credits: Array.isArray(item.credits) ? item.credits.slice(0, 12).filter(credit => textField(credit?.name))
      .map(credit => ({ id: textField(credit.id), name: textField(credit.name) })) : [],
    externalIds: Object.fromEntries(['youtube', 'musicbrainz'].flatMap(key => {
      const id = textField(item.externalIds?.[key]);
      return id ? [[key, id]] : [];
    }))
  };
}

function normalizeFeed(key, data) {
  if (!data || typeof data !== 'object') throw Error('Invalid chart response');
  if (key === 'explore') {
    if (!Array.isArray(data.trending) || !Array.isArray(data.releases)) throw Error('Invalid explore response');
    return { artworkUrl: chartArtworkUrl(data.artworkUrl), trending: validTracks(data.trending),
      releases: data.releases.filter(item => textField(item?.title)).slice(0, 100).map(validRelease) };
  }
  if (!Array.isArray(data.playlists)) throw Error('Invalid chart response');
  return { playlists: validPlaylists(data.playlists).map(playlist => ({
    id: textField(playlist.id), title: textField(playlist.title),
    artworkUrl: chartArtworkUrl(playlist.artworkUrl), tracks: validTracks(playlist.tracks)
  })) };
}

export function chartEntries(store) {
  const claimed = new Map();
  const result = CHARTS.map(chart => {
    const data = store.get(chart.key).data;
    const playlist = chart.matches && validPlaylists(data?.playlists).find(entry => chart.matches(entry.title));
    if (playlist) claimed.set(chart.key, playlist);
    const tracks = (chart.key === 'explore' ? data?.trending : playlist?.tracks) || [];
    return { ...chart, tracks, providerTitle: playlist?.title, providerId: playlist?.id,
      artworkUrl: chart.key === 'explore' ? data?.artworkUrl : playlist?.artworkUrl };
  });
  for (const key of ['EG', 'ZZ']) {
    const added = new Set();
    for (const playlist of validPlaylists(store.get(key).data?.playlists)) {
      const id = playlist.id || playlist.title;
      if (playlist === claimed.get(key) || added.has(id)) continue;
      added.add(id);
      result.push({
        id: key + ':' + id, key, title: playlist.title, badge: key === 'EG' ? 'EG' : 'TOP',
        source: 'YouTube Music · ' + (key === 'EG' ? 'Egypt chart' : 'Global chart'),
        providerTitle: playlist.title, providerId: playlist.id, artworkUrl: playlist.artworkUrl, tracks: playlist.tracks
      });
    }
  }
  return result;
}

// Deduplicate concurrent requests; preserve last successful metadata on transient failures.
export function createChartFeedStore(load, { ttl = 900000, retryDelay = 60000, now = Date.now, storage = globalThis.localStorage } = {}) {
  const records = new Map(Object.keys(ROUTES).map(key => [key, {
    data: null, updatedAt: null, pending: false, error: false, retryAfter: 0, importedLegacy: false
  }]));
  const cacheKey = 'musicy-chart-metadata-v2';
  const oldKey = 'musicy-chart-metadata-v1';
  const readCache = key => {
    try { return JSON.parse(storage?.getItem(key) || '{}'); } catch { return {}; }
  };
  const saved = readCache(cacheKey);
  const old = readCache(oldKey);
  for (const [key, record] of records) {
    for (const [cached, legacy] of [[saved?.[key], false], [old?.[key], true]]) {
      if (cached && Number.isFinite(cached.updatedAt) && now() - cached.updatedAt >= 0 && now() - cached.updatedAt < 7*86400000) {
        try {
          record.data = normalizeFeed(key, cached.data);
          record.updatedAt = cached.updatedAt;
          record.importedLegacy = legacy;
          break;
        } catch {}
      }
    }
  }
  function persistMetadata() {
    try {
      const entries = Object.fromEntries([...records].filter(([, record]) => record.data && !record.importedLegacy
        && now() - record.updatedAt < 7 * 86400000).sort(([, a], [, b]) => b.updatedAt - a.updatedAt)
        .map(([key, record]) => [key, { data: normalizeFeed(key, record.data), updatedAt: record.updatedAt }]));
      const encoder = new TextEncoder();
      let text = JSON.stringify(entries);
      const overBudget = () => encoder.encode(text).length > 256000;
      if (overBudget()) {
        const optionalRows = [];
        const seen = new Set();
        for (const { data } of Object.values(entries)) {
          const groups = data.playlists || [{ artworkUrl: data.artworkUrl, tracks: data.trending }];
          for (const group of groups) {
            // Keep a cover per chart. If the list has no cover its first track image is the fallback.
            const firstTrackImage = group.artworkUrl ? null : group.tracks.find(row => row.artworkUrl);
            for (const row of group.tracks) if (row !== firstTrackImage && row.artworkUrl) optionalRows.push(row);
          }
          optionalRows.push(...(data.releases || []));
        }
        for (const row of optionalRows) {
          if (!row.artworkUrl) continue;
          if (seen.has(row.artworkUrl)) row.artworkUrl = '';
          else seen.add(row.artworkUrl);
        }
        text = JSON.stringify(entries);
        if (overBudget()) {
          for (const row of optionalRows) row.artworkUrl = '';
          text = JSON.stringify(entries);
        }
        if (overBudget() && entries.explore) {
          entries.explore.data.releases = entries.explore.data.releases.slice(0, 12);
          text = JSON.stringify(entries);
        }
      }
      if (!overBudget()) storage?.setItem(cacheKey, text);
    } catch {}
  }
  return {
    get(key) { return records.get(key); },
    refresh(key, { force = false, background = false } = {}) {
      const record = records.get(key);
      if (!record) return Promise.resolve();
      if (record.pending) return record.promise;
      const fresh = !record.importedLegacy && record.updatedAt !== null && now() - record.updatedAt < ttl;
      if (!force && (record.error ? now() < record.retryAfter : fresh)) return Promise.resolve();
      const controller = new AbortController();
      record.pending = true;
      record.controller = controller;
      record.background = background;
      record.promise = Promise.resolve().then(() => load(ROUTES[key], controller.signal)).then(data => {
        if (controller.signal.aborted) return;
        record.data = normalizeFeed(key, data);
        record.updatedAt = now();
        record.importedLegacy = false;
        record.error = false;
        record.retryAfter = 0;
        persistMetadata();
      }).catch(() => {
        if (!controller.signal.aborted) {
          record.error = true;
          record.retryAfter = now() + retryDelay;
        }
      }).finally(() => {
        record.pending = false;
        record.controller = null;
        record.promise = null;
      });
      return record.promise;
    },
    cancel({ onlyBackground = false } = {}) {
      for (const record of records.values()) {
        if (!onlyBackground || record.background) record.controller?.abort();
      }
    }
  };
}

export function feedMessage(record, trackCount, offline, now = Date.now(), ttl = 900000) {
  const fetched = record.updatedAt !== null ? ' ' + t('Metadata fetched {date}.',
    { date: new Date(record.updatedAt).toLocaleString(interfaceLanguage()) }) : '';
  if (offline) return t(trackCount ? 'Offline · Showing last loaded chart.' : 'Offline · No chart entries available.') + fetched;
  if (record.pending) return t(trackCount ? 'Refreshing · Showing last loaded chart.' : 'Loading chart…') + fetched;
  if (record.error) return t(trackCount ? 'Refresh failed · Showing previous chart.' : 'Chart unavailable. Tap Retry.') + fetched;
  if (record.updatedAt === null) return t('Chart not loaded. Tap Refresh.');
  if (!trackCount) return t('This chart was not included in the response. Tap Refresh to try again.') + fetched;
  if (now - record.updatedAt >= ttl) return t('Chart may be stale. Tap Refresh.') + fetched;
  return t('{count} entries.', { count: trackCount }) + fetched;
}
