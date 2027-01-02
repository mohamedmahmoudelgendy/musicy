import { fadeSeconds, overlapOptions, overlapSeconds, playbackPreference, setFadeSeconds, setOverlapSeconds, setPlaybackPreference } from './playback-preferences.js';
import { catalogStore } from './catalog-store.js';
import { bindAndroidUpdates } from './android-updates.js';
import { collectionHistoryItems, removeCollection } from './collection-history.js';
import { listeningCacheItems, removeListeningCache } from './listening-cache.js';
import { loadLocalCatalog } from './local-catalog.js';
import { el } from './ui-elements.js';
import { artworkPolicy, decideRequest, networkMode, optionalNetworkEnabled, setArtworkPolicy, setNetworkMode, setOptionalNetworkEnabled } from './network-policy.js';
import { bindNetworkUsage } from './network-usage.js';
import { bindInterfacePreferences, translate } from './interface-preferences.js';

export function bindPreferences(options) {
  const settings = document.querySelector('#settingsDialog');
  bindInterfacePreferences(settings);
  bindNetworkUsage();
  const external = settings.querySelector('#musicyExternalControls');
  const externalKey = 'musicy-external-controls';
  const applyExternal = () => {
    const enabled = localStorage.getItem(externalKey) !== '0';
    external.checked = enabled;
    window.MusicyPlayback?.setExternalControls?.(enabled);
  };
  applyExternal();
  external.onchange = () => {
    localStorage.setItem(externalKey, external.checked ? '1' : '0');
    applyExternal();
  };
  for (const [preference, id] of Object.entries({
    smoothTransitions: '#musicySmoothTransitions'
  })) {
    const control = settings.querySelector(id);
    control.checked = playbackPreference(preference);
    control.onchange = () => {
      if (!setPlaybackPreference(preference, control.checked)) control.checked = playbackPreference(preference);
    };
  }
  const overlap = settings.querySelector('#musicySmoothSeconds');
  const smooth = settings.querySelector('#musicySmoothTransitions');
  const fade = settings.querySelector('#musicyFadeSeconds');
  const option = seconds => new Option(String(seconds), String(seconds));
  overlap.replaceChildren(...overlapOptions.map(option));
  const syncOverlap = () => {
    const windowSeconds = overlapSeconds();
    overlap.value = String(windowSeconds);
    fade.replaceChildren(...overlapOptions.slice(0, windowSeconds).map(option));
    fade.value = String(fadeSeconds());
    overlap.disabled = fade.disabled = !smooth.checked;
  };
  smooth.addEventListener('change', syncOverlap);
  overlap.onchange = () => {
    setOverlapSeconds(Number(overlap.value));
    syncOverlap();
  };
  fade.onchange = () => {
    if (!setFadeSeconds(Number(fade.value))) syncOverlap();
  };
  syncOverlap();
  const quality = document.querySelector('#alphaQuality');
  quality.value = localStorage.getItem('alpha-quality') || 'normal';
  quality.onchange = () => {
    localStorage.setItem('alpha-quality', quality.value);
    document.dispatchEvent(new Event('musicy-audio-quality'));
  };
  const modeSelect = settings.querySelector('#musicyNetworkMode');
  const modeDescription = settings.querySelector('#musicyNetworkDescription');
  const artwork = settings.querySelector('#musicyOnlineArtwork');
  const artworkNote = settings.querySelector('#musicyArtworkDescription');
  artwork.value = artworkPolicy();
  const artworkDescriptions = { offline: 'Offline mode uses local artwork.', 'art-disabled': 'Online artwork is off.',
    'art-saver': 'Data saver uses local artwork unless you choose On.',
    'art-not-visible': 'Data saver loads online thumbnails when they enter view.',
    online: 'Online cover art loads when needed.' };
  function showArtwork() {
    const { reason } = decideRequest({ kind: 'art' });
    artworkNote.textContent = translate(artworkDescriptions[reason]);
  }
  artwork.onchange = () => { setArtworkPolicy(artwork.value); showArtwork(); };
  const optionalOptions = { metadata: '#musicyHomeFeeds', update: '#musicyAutomaticUpdates' };
  for (const [kind, selector] of Object.entries(optionalOptions)) {
    const control = settings.querySelector(selector);
    control.checked = optionalNetworkEnabled(kind);
    control.onchange = () => setOptionalNetworkEnabled(kind, control.checked);
  }
  const descriptions = { normal: 'Online discovery is enabled. Library changes save track details only.', saver: 'Limits automatic online activity and cover art. Library changes never download audio.', offline: 'Uses the local library and catalog. Online search and update checks are disabled.' };
  const showMode = () => {
    modeSelect.value = networkMode();
    modeDescription.textContent = translate(descriptions[networkMode()]);
    showArtwork();
  };
  modeSelect.onchange = () => { setNetworkMode(modeSelect.value); showMode(); };
  document.addEventListener('musicy-language', showMode);
  showMode();
  const openSettings = document.querySelector('#openSettings');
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
      if (entry.smart) {
        const keep = el('button', 'btn btn-secondary', translate('Keep offline'));
        keep.type = 'button';
        keep.onclick = async () => {
          keep.disabled = true;
          try {
            if (await catalogStore.promoteSmartAudio(entry.id)) cacheStatus.textContent = translate('Saved on this device.');
            await renderCache();
          } catch {
            cacheStatus.textContent = translate('Not enough app storage.');
            keep.disabled = false;
          }
        };
        actions.prepend(keep);
      }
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
        section('Cached catalog data', directories,
          entry => ({ name: entry.title || entry.id, subtitle: entry.trackCount + ' tracks', size: entry.size }),
          async entry => {
            await catalogStore.removeDirectory(entry.id);
            (await loadLocalCatalog()).forgetCachedDirectories([entry.id]);
          })
      );
      const clear = el('button', 'btn btn-secondary', translate('Clear temporary audio'));
      clear.type = 'button';
      clear.disabled = !audio.length;
      clear.onclick = async () => {
        clear.disabled = true;
        document.dispatchEvent(new Event('musicy-temporary-audio-cleared'));
        try {
          await catalogStore.clearTemporaryAudio();
          cacheStatus.textContent = translate('Temporary audio cleared.');
          await renderCache();
        } catch {
          cacheStatus.textContent = translate('Could not load cache details.');
          clear.disabled = false;
        }
      };
      cacheItems.append(clear);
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
    else catalogStore.maintainWhenDue().catch(() => {});
  }
  setInterval(maintainIfVisible, 5 * 60_000);
  document.addEventListener('visibilitychange', maintainIfVisible);
  bindAndroidUpdates();
  openSettings.disabled = false;
}
