import { loadArtistDirectory } from './catalog.js';
import { loadLocalCatalog } from './local-catalog.js';
import { libraryHistory } from './collection-history.js';
import { limitedDownloadNetwork, networkMode, optionalNetworkEnabled } from './network-policy.js';
import { privateHistoryEnabled } from './storage.js';
import { refreshCandidate } from './catalog-refresh-selection.js';

const KEY = 'musicy-catalog-refresh-v1';

export function bindCatalogRefresh(state) {
  let active;
  const allowed = () => networkMode() === 'normal' && !limitedDownloadNetwork()
    && optionalNetworkEnabled('metadata') && !document.hidden && navigator.onLine
    && !privateHistoryEnabled();
  const cancel = () => { if (!allowed()) active?.abort(); };
  async function refresh() {
    if (active || !allowed()) return;
    const controller = new AbortController();
    active = controller;
    try {
      const catalog = await loadLocalCatalog();
      let checked = {};
      try { checked = JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch {}
      const artist = refreshCandidate(libraryHistory('artist', state, catalog), checked);
      if (!artist || !allowed()) return;
      const result = await loadArtistDirectory(artist, controller.signal);
      controller.signal.throwIfAborted();
      if (!allowed() || !result.coverage.some(page => ['ready', 'partial', 'empty'].includes(page.status))) return;
      catalog.rememberDirectory(artist.artistId || artist.id, result);
      checked[artist.externalIds.youtube] = Date.now();
      localStorage.setItem(KEY, JSON.stringify(checked));
    } catch {} finally { if (active === controller) active = undefined; }
  }
  for (const event of ['visibilitychange', 'musicy-network-policy', 'musicy-network-transport', 'musicy-private-history']) {
    document.addEventListener(event, cancel);
  }
  document.addEventListener('musicy-listening-history-cleared', () => {
    active?.abort();
    try { localStorage.removeItem(KEY); } catch {}
  });
  // One artist per run, on an unmetered connection only.
  setTimeout(refresh, 90_000);
  setInterval(refresh, 60 * 60 * 1000);
}
