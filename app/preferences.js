import { catalogStore } from './catalog-store.js';
import { bindAndroidUpdates } from './android-updates.js';
import { collectionHistoryItems, removeCollection } from './collection-history.js';
import { listeningCacheItems, removeListeningCache } from './listening-cache.js';
import { loadLocalCatalog } from './local-catalog.js';
import { el } from './ui-elements.js';

const key = 'musicy-network-days-v1';
const day = (date) => [date.getFullYear(), date.getMonth()+1, date.getDate()].join('-');

export function bindPreferences(options) {
  const settings = document.querySelector('#settingsDialog');
  const analysis = document.querySelector('#analysisDialog');
  const clear = document.querySelector('#clearUsage');
  const quality = document.querySelector('#alphaQuality');
  let session = 0;
  let sessionDays = {};
  let days = {};
  let unsaved = false;

  function read() {
    try { return JSON.parse(localStorage.getItem(key)) || {}; } catch { return days; }
  }
  days = read();

  function render() {
    const now = new Date();
    const today = Math.max(days[day(now)] || 0, sessionDays[day(now)] || 0);
    let week = 0;
    let month = 0;
    for (let offset = 0; offset < 30; offset++) {
      const date = new Date(now.getFullYear(),now.getMonth(),now.getDate()-offset);
      const bytes = Math.max(days[day(date)] || 0, sessionDays[day(date)] || 0);
      if (offset < 7) week += bytes;
      month += bytes;
    }
    for (const [i,bytes] of [session,today,week,month].entries()) {
      analysis.querySelectorAll('output')[i].textContent = (bytes/1_000_000).toFixed(2)+' MB';
    }
  }

  function save() {
    try {
      localStorage.setItem(key, JSON.stringify(days));
      unsaved = false;
    } catch {
      unsaved = true;
    }
  }
  function update(change) {
    const apply = () => {
      if (!unsaved) days = read();
      change();
      save();
      if (analysis.open) render();
    };
    if (navigator.locks) navigator.locks.request(key,apply).catch(() => {});
    else apply();
  }
  window.addEventListener('storage', event => {
    if (event.key !== key || unsaved) return;
    days = read();
    if (analysis.open) render();
  });
  if (globalThis.PerformanceObserver?.supportedEntryTypes.includes('resource')) {
    const observer = new PerformanceObserver(list => {
      let bytes = 0;
      for (const entry of list.getEntries()) {
        if (!/^https?:/.test(entry.name)) continue;
        // A cache hit or an opaque response can expose zero wire bytes.
        bytes += entry.transferSize;
      }
      if (!bytes) return;
      const now = new Date();
      const date = day(now);
      update(() => {
        session += bytes;
        sessionDays[date] = (sessionDays[date] || 0) + bytes;
        days[date] = (days[date] || 0) + bytes;
        for (const date of Object.keys(days)) {
          const [year,month,number] = date.split('-').map(Number);
          if (new Date(year,month-1,number) < new Date(now.getFullYear(),now.getMonth(),now.getDate()-29)) delete days[date];
        }
      });
    });
    observer.observe({type:'resource',buffered:true});
  }

  quality.value = localStorage.getItem('alpha-quality') || 'normal';
  quality.onchange = () => localStorage.setItem('alpha-quality',quality.value);
  const openSettings = document.querySelector('#openSettings');
  const openAnalysis = document.querySelector('#openAnalysis');
  const cacheSettings = settings.querySelector('#cacheSettings');
  const cacheItems = settings.querySelector('#cacheItems');
  const cacheStatus = settings.querySelector('#cacheStatus');
  let cacheRender = 0;
  let maintenance;

  function maintainCache() {
    maintenance ??= catalogStore.maintain().finally(() => { maintenance = undefined; });
    return maintenance;
  }

  const formatSize = bytes => bytes >= 1_000_000
    ? (bytes / 1_000_000).toFixed(2) + ' MB'
    : bytes >= 1000 ? (bytes / 1000).toFixed(1) + ' KB' : bytes + ' B';
  const bytesOf = entry => new TextEncoder().encode(JSON.stringify(entry)).length;

  function section(title, entries, describe, remove) {
    const group = el('section', 'cache-group');
    const items = entries.map(entry => ({ ...describe(entry), entry }));
    const total = items.reduce((bytes, item) => bytes + item.size, 0);
    const heading = el('div', 'cache-group-heading');
    heading.append(el('h3', '', title), el('span', 'cache-size', formatSize(total)));
    group.append(heading);
    if (!items.length) group.append(el('p', '', 'Nothing stored.'));
    for (const { name, subtitle, size, entry } of items) {
      const row = el('div', 'cache-item');
      const copy = el('span', 'mobile-row-info');
      const label = el('strong', '', name);
      label.dir = 'auto';
      copy.append(label);
      if (subtitle) copy.append(el('small', '', subtitle));
      const actions = el('span', 'cache-actions');
      const amount = formatSize(size);
      const button = el('button', 'btn btn-secondary cache-remove', 'Remove');
      button.type = 'button';
      button.setAttribute('aria-label', 'Remove ' + name + ' (' + amount + ')');
      button.onclick = async () => {
        button.disabled = true;
        try {
          if (await remove(entry) === false) {
            button.disabled = false;
            return;
          }
          cacheStatus.textContent = 'Removed ' + name + ' (' + amount + ').';
          await renderCache();
        } catch {
          cacheStatus.textContent = 'Could not remove ' + name + '.';
          button.disabled = false;
        }
      };
      actions.append(el('span', 'cache-size', amount), button);
      row.append(copy, actions);
      group.append(row);
    }
    return group;
  }

  const audioDescription = entry => ({
    name: entry.title || 'Temporary audio',
    subtitle: entry.artist,
    size: entry.size ?? entry.blob?.size ?? 0
  });

  async function renderCache() {
    const request = ++cacheRender;
    try {
      const [{ directories, audio }, saved] = await Promise.all([maintainCache(), catalogStore.savedAudio()]);
      if (request !== cacheRender || !cacheSettings.open) return;
      cacheItems.replaceChildren(
        section('Recently played', options.recentTracks(),
          track => ({ name: track.title, subtitle: [track.artist, 'History entry'].filter(Boolean).join(' · '), size: bytesOf(track) }), options.removeRecentTrack),
        section('Recent searches', options.recentSearches(),
          entry => ({ name: entry.label, subtitle: 'Search history', size: bytesOf(entry) }), options.removeRecentSearch),
        ...['album', 'artist'].map(kind => section(kind === 'album' ? 'Recently opened albums' : 'Recently opened artists',
          collectionHistoryItems(kind), entry => ({ name: entry.title,
            subtitle: kind === 'album' && entry.artist ? entry.artist : 'History entry', size: bytesOf(entry) }),
          entry => removeCollection(kind, entry))),
        section('Temporary audio', audio, audioDescription,
          entry => catalogStore.removeTemporaryAudio(entry.id)),
        section('Session audio', listeningCacheItems(), audioDescription, entry => removeListeningCache(entry.url)),
        section('Saved offline audio', saved, audioDescription, async entry => {
          if (!confirm('Remove the offline copy of ' + (entry.title || 'this track') + '?')) return false;
          await catalogStore.removeSavedAudio(entry.id);
        }),
        section('Cached catalog data', directories.filter(entry => !entry.id.startsWith('device-')),
          entry => ({ name: entry.directory.catalogArtist?.title || entry.directory.tracks[0]?.artist || entry.id,
            subtitle: entry.directory.tracks.length + ' tracks', size: entry.cachedBytes ?? bytesOf(entry) }),
          async entry => {
            await catalogStore.removeDirectory(entry.id);
            (await loadLocalCatalog()).forgetCachedDirectories([entry.id]);
          })
      );
    } catch {
      cacheStatus.textContent = 'Could not load cache details.';
    }
  }

  openSettings.onclick = () => {
    settings.showModal();
    cacheStatus.textContent = '';
    if (cacheSettings.open) renderCache();
  };
  cacheSettings.ontoggle = () => { if (cacheSettings.open) renderCache(); };
  function maintainIfVisible() {
    if (document.hidden) return;
    if (settings.open && cacheSettings.open) renderCache();
    else maintainCache().catch(() => {});
  }
  setInterval(maintainIfVisible, 60_000);
  document.addEventListener('visibilitychange', maintainIfVisible);
  openAnalysis.onclick = () => { render(); analysis.showModal(); };
  bindAndroidUpdates();
  openSettings.disabled = openAnalysis.disabled = false;
  clear.onclick = () => {
    if (!confirm('Clear Musicy’s local network usage history, including this session?')) return;
    update(() => {
      session = 0;
      sessionDays = {};
      days = {};
    });
  };
}
