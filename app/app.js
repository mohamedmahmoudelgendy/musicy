import { bindSmartOffline } from './smart-offline.js';
import { expireCollectionHistory, HISTORY_AGE, migrateListeningHistory, rememberCollection, trackCollection } from './collection-history.js';
import { els } from './app-dom.js';
import { persist, state } from './app-state.js';
import { bindPreferences } from './preferences.js';
import { isCatalogTrack } from './catalog.js';
import { catalogStore } from './catalog-store.js';
import { importFile } from './device.js';
import { makeId } from './ids.js';
import { translate } from './interface-preferences.js';
import { renderMobileHome } from './mobile-home.js';
import { bindMobilePlayer, mobilePlayerQuery } from './mobile-player.js';
import { prepareRecordingCandidate, resolveRecording, resolveTransitionStream } from './offline-audio.js';
import { installNetworkPolicy, networkMode } from './network-policy.js';
import { createLibraryView } from './library-view.js';
import { bindLibraryTools } from './library-tools.js';
import { Playback } from './playback.js';
import { paintPlaybackIndicators } from './playback-indicator.js';
import { bindPlayerControls, updateVolumeUI } from './player-controls.js';
import { createPlaylistDialogs } from './playlist-dialogs.js';
import { bindQueueControls, renderQueues } from './queue-view.js';
import { trackArtist } from './search-track-row.js';
import { createSearchHistory } from './search-history.js';
import { createSearchView } from './search-view.js';
import { loadSavedAppState, privateHistoryEnabled, reconcileDeviceTracks } from './storage.js';
import { createSleepTimer } from './sleep-timer.js';
import { createTrackContextMenu } from './track-context-menu.js';
import { createTrackViews } from './track-views.js';
import { refreshArtworkImages } from './ui-elements.js';
import * as playerView from './player-view.js';

installNetworkPolicy();
document.addEventListener('musicy-playback-state', event => paintPlaybackIndicators(event.detail));
let skippedNoticeTimer;
function showPlaybackFailure(event) {
  let notice = document.getElementById('playbackSkipNotice');
  if (!notice) {
    notice = document.createElement('p');
    notice.id = 'playbackSkipNotice';
    notice.className = 'account-sync-notice';
    notice.setAttribute('role', 'status');
    document.body.append(notice);
  }
  const { title, message, retry } = event.detail;
  const skipped = event.type === 'musicy-track-skipped';
  notice.textContent = [title, translate(message), skipped && translate('Skipping to the next track.')].filter(Boolean).join(' · ');
  if (retry) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn btn-secondary';
    button.textContent = translate('Retry playback');
    button.onclick = () => { notice.hidden = true; retry(); };
    notice.append(' ', button);
  }
  notice.hidden = false;
  clearTimeout(skippedNoticeTimer);
  skippedNoticeTimer = setTimeout(() => { notice.hidden = true; }, 8000);
}
document.addEventListener('musicy-track-skipped', showPlaybackFailure);
document.addEventListener('musicy-playback-unavailable', showPlaybackFailure);

const sleepTimer = createSleepTimer({
  selected: () => state.queue[state.currentIndex]?.uid || state.queue[state.currentIndex]?.id,
  pause: () => player.pausePlayback()
});

const player = new Playback({
  state,
  audio: els.audioEl,
  view: playerView,
  persist,
  onQueueChanged: () => renderQueues(player, trackContextMenu, trackViews),
  onPlayed: addToRecent,
  beforeTrackEnd: () => sleepTimer.poll(true),
  sleepSetting: () => sleepTimer.getSetting(),
  sleepHandoff: () => sleepTimer.clear(),
  loadTrack: resolveRecording,
  loadRecordingCandidate: prepareRecordingCandidate,
  loadTransitionStream: resolveTransitionStream
});

const trackContextMenu = createTrackContextMenu({ player, toggleLike, openPlaylistPicker });
trackContextMenu.attach(els.playerTrack, () => state.queue[state.currentIndex]);
const trackViews = createTrackViews({ player, toggleLike, openPlaylistPicker, trackContextMenu });
const library = createLibraryView({ player, buildTrackRow: trackViews.buildTrackRow, setView, onCollectionsChanged: saveCollections,
  getCatalog: () => search.catalog(), openCollection: (kind, item) => search.openFromLibrary(kind, item)
});
const mobileLayout = matchMedia(mobilePlayerQuery);
const searchFormHome = document.createComment('Desktop search form');
els.searchForm.before(searchFormHome);
function placeSearchForm() {
  if (mobileLayout.matches) els.searchHeader.querySelector('.search-heading').after(els.searchForm);
  else searchFormHome.after(els.searchForm);
}
placeSearchForm();
mobileLayout.addEventListener('change', placeSearchForm);

const searchHistory = createSearchHistory();
const search = createSearchView({ buildTrackRow: trackViews.buildTrackRow, player, setView, saveAlbum, searchHistory });
document.addEventListener('alpha-artist', event => {
  const playerDialog = document.getElementById('mobilePlayerDialog');
  if (playerDialog.open) playerDialog.close('artist');
  const artist = trackArtist(event.detail,search.catalog());
  if (artist) search.openArtist(artist);
  else if (event.detail.artist && event.detail.artist !== 'Unknown artist') {
    els.searchInput.value=event.detail.artist;
    els.searchForm.requestSubmit();
  }
});
const playlistDialogs = createPlaylistDialogs({
  player,
  setView,
  onCollectionsChanged: saveCollections
});
function openPlaylistPicker(track) {
  playlistDialogs.openPlaylistPicker(track);
}

bindQueueControls(player);
document.addEventListener('musicy-language', () => {
  renderQueues(player, trackContextMenu, trackViews);
  renderHomeShortcuts();
});
bindSmartOffline(() => state.queue[state.currentIndex]);
bindPlayerControls(player, { toggleLike, openPlaylistPicker });
bindMobilePlayer({ openQueue: () => {
  setView('queue');
  els.mainStage.focus({ preventScroll: true });
} });

const mobileParentTab = { chart: 'home', mix: 'home', liked: 'library', playlist: 'library' };

function setView(viewName, playlistId = null) {
  const updateSidebar = state.activeView === 'playlist' || viewName === 'playlist';
  if (state.activeView !== viewName || playlistId !== null) els.mainStage.scrollTop = 0;
  state.activeView = viewName;
  document.dispatchEvent(new CustomEvent('musicy-view-change', { detail: viewName }));
  if (playlistId) state.activePlaylistId = playlistId;
  els.appShell.setAttribute('data-view', viewName);

  els.viewPanels.forEach((p) => {
    p.classList.toggle('active', p.dataset.viewPanel === viewName);
  });
  [...els.navItems, ...els.mobileNavBtns].forEach((button) => {
    const currentTab = button.classList.contains('mobile-nav-btn') ? mobileParentTab[viewName] || viewName : viewName;
    const active = button.dataset.nav === currentTab;
    button.classList.toggle('active', active);
    if (active) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  });

  if (updateSidebar) library.updateSidebarSelection();
  if (viewName === 'playlist') library.renderPlaylistDetail();
  if (viewName === 'liked') library.renderLikedView();
  if (viewName === 'library') library.renderLibraryView();
  if (viewName === 'home') document.dispatchEvent(new Event('musicy-home'));
  if (viewName === 'search' && !mobileLayout.matches) {
    setTimeout(() => els.searchInput.focus(), 50);
  }
}

function toggleLike(track) {
  if (!isCatalogTrack(track)) return;
  const idx = state.likedTracks.findIndex((t) => t.id === track.id);
  const likedTracks = [...state.likedTracks];
  if (idx >= 0) likedTracks.splice(idx, 1);
  else {
    const { playlistOrigin, ...reference } = track;
    likedTracks.unshift(reference);
  }
  saveCollections({ likedTracks });
}

function saveAlbum(name, tracks, coverUrl, collection) {
  const playlist = { id: makeId('pl'), name, tracks, coverUrl, kind: 'album', collectionId: collection?.id, artist: collection?.artist };
  if (saveCollections({ playlists: [...state.playlists, playlist] })) setView('playlist', playlist.id);
}

// Library operations save metadata only. Audio import or attachment is explicit.
let undoPlaylistToast, undoPlaylistTimeout;
function saveCollections(changes, undo = false) {
  const previous = state.playlists;
  const activeId = state.activePlaylistId;
  if (!persist(undefined, changes)) return false;
  renderAllCollections();
  playerView.updateDeckLikeButton();
  trackViews.refreshLikes();
  if (undo && changes?.playlists) {
    const applied = state.playlists;
    undoPlaylistToast?.remove();
    clearTimeout(undoPlaylistTimeout);
    const notice = document.createElement('div');
    notice.className = 'account-sync-notice';
    const action = document.createElement('button');
    action.type = 'button';
    action.className = 'btn btn-secondary';
    action.textContent = 'Undo playlist change';
    const status = document.createElement('span');
    status.setAttribute('role', 'status');
    status.textContent = 'Playlist updated. ';
    notice.append(status, action);
    document.body.append(notice);
    undoPlaylistToast = notice;
    action.onclick = () => {
      if (state.playlists !== applied) {
        status.textContent = 'The library has changed. Undo expired.';
        action.remove();
      } else if (saveCollections({ playlists: previous })) {
        notice.remove();
        if (previous.some(playlist => playlist.id === activeId)) setView('playlist', activeId);
      } else status.textContent = 'Unable to undo the change.';
    };
    undoPlaylistTimeout = setTimeout(() => notice.remove(), 12_000);
  }
  return true;
}

document.addEventListener('musicy-library-imported', event => {
  if (event.detail.settingsRestored) {
    player.updatePlaybackVolume();
    updateVolumeUI();
    playerView.updateRepeatUI(player);
  }
  renderAllCollections();
  playerView.updateDeckLikeButton();
  trackViews.refreshLikes();
});
document.addEventListener('musicy-network-policy', () => {
  if (networkMode() === 'offline') player.stopOnlinePlayback();
  renderAllCollections();
  renderQueues(player, trackContextMenu, trackViews);
  player.refreshSelectionView();
  refreshArtworkImages();
});
document.addEventListener('musicy-artwork-policy', () => {
  refreshArtworkImages();
  playerView.updateDeckArtwork(state.queue[state.currentIndex]);
});

function addToRecent(track) {
  if (privateHistoryEnabled()) return;
  const playedAt = Date.now();
  const { playlistOrigin, ...reference } = track;
  state.recentTracks = [{ ...reference, playedAt }, ...state.recentTracks.filter(t => t.id !== track.id && playedAt - t.playedAt < HISTORY_AGE)].slice(0, 8);
  for (const kind of ['artist', 'album']) {
    const collection = trackCollection(kind, track, search.catalog());
    if (collection) rememberCollection(kind, collection, playedAt);
  }
  renderHomeShortcuts();
  trackViews.renderRecent();
  persist();
}

function renderHomeShortcuts() {
  renderMobileHome(els.mobileHomeTiles, state, setView, track => {
    player.playTrackImmediately(track);
    if (mobileLayout.matches) document.getElementById('mobilePlayerOpenBtn').click();
  }, trackContextMenu);
}

function renderAllCollections() {
  renderHomeShortcuts();
  trackViews.renderRecent();
  search.renderSearchResults();
  library.renderSidebarPlaylists();
  library.renderLibraryView();
  if (state.activeView === 'liked') library.renderLikedView();
  if (state.activeView === 'playlist') library.renderPlaylistDetail();
}

els.navItems.forEach((btn) => btn.addEventListener('click', () => setView(btn.dataset.nav)));
els.mobileNavBtns.forEach(button => button.addEventListener('click', () => {
  const view = button.dataset.nav;
  if (view === 'search' && els.searchHeader.classList.contains('is-collection')) search.browse();
  setView(view);
}));
els.brandHomeBtn.addEventListener('click', () => setView('home'));

els.heroGoSearchBtn.addEventListener('click', () => {
  if (els.searchHeader.classList.contains('is-collection')) search.browse();
  setView('search');
  els.searchInput.focus({ preventScroll: true });
});

let deferredInstallPrompt = null;

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
});

async function handleInstallClick() {
  if (deferredInstallPrompt) {
    deferredInstallPrompt.prompt();
    await deferredInstallPrompt.userChoice;
    deferredInstallPrompt = null;
    return;
  }
  els.installDialog.showModal();
}

els.installPwaBtn.addEventListener('click', handleInstallClick);
els.mobileInstallBtn.addEventListener('click', handleInstallClick);
els.closeInstallDialog.addEventListener('click', () => els.installDialog.close());
els.confirmInstallDialog.addEventListener('click', () => els.installDialog.close());

async function init() {
  const device = await showDevice().catch(() => {
    notice.textContent = 'Could not read the On Device library.';
    return null;
  });
  const saved = loadSavedAppState();
  if (saved) {
    state.volume = saved.volume;
    state.muted = saved.muted;
    state.repeatMode = saved.repeatMode;
    state.shuffleOrder = saved.shuffleOrder;
    state.likedTracks = saved.likedTracks;
    const now = Date.now();
    state.recentTracks = saved.recentTracks
      .filter(track => !Number.isFinite(track.playedAt) || now - track.playedAt < HISTORY_AGE)
      .slice(0, 8).map(track => Number.isFinite(track.playedAt) ? track : { ...track, playedAt: now });
    state.playlists = saved.playlists || [];
    state.queue = saved.queue;
    state.currentIndex = saved.currentIndex;
    if (device) Object.assign(state, reconcileDeviceTracks(state, device.tracks, device.deleted));
    if (state.recentTracks.length !== saved.recentTracks.length || saved.recentTracks.some(track => !Number.isFinite(track.playedAt))) {
      persist(saved.lastPosition);
    }
    playerView.updateRepeatUI(player);

    if (state.currentIndex >= 0 && state.queue[state.currentIndex]) {
      player.restoreSelection(saved.lastPosition || 0);
    } else {
      playerView.updateDeckUI(null);
      if (saved.currentIndex >= 0) persist(0);
    }
  } else {
    playerView.updateDeckUI(null);
  }

  els.audioEl.volume = state.volume;
  els.audioEl.muted = state.muted;
  updateVolumeUI();

  renderAllCollections();
  renderQueues(player, trackContextMenu, trackViews);
  // Local listening uses the browser guest library.

  if ('serviceWorker' in navigator) {
    const serviceWorkers = navigator.serviceWorker;
    if (navigator.userAgent.includes('MusicyAndroid')) {
      // The Android shell ships its offline assets with each APK.
      serviceWorkers.getRegistration('./').then(registration => registration?.unregister()).catch(() => {});
      return;
    }
    serviceWorkers.register('./sw.js').then(registration => {
      const showUpdate = () => {
        if (!serviceWorkers.controller) return;
        const message = document.querySelector('#musicyWebUpdateNotice');
        if (message) message.hidden = false;
      };
      if (registration.waiting) showUpdate();
      registration.addEventListener('updatefound', () => {
        const worker = registration.installing;
        worker?.addEventListener('statechange', () => {
          if (worker.state === 'installed') showUpdate();
        });
      });
    }).catch(() => {});
  }
}

if (navigator.userAgent.includes('MusicyAndroid')) {
  els.installPwaBtn.parentElement.hidden = true;
  els.mobileInstallBtn.parentElement.hidden = true;
}
function removeRecentTrack(track) {
  state.recentTracks = state.recentTracks.filter(item => item.id !== track.id);
  persist();
  renderHomeShortcuts();
  trackViews.renderRecent();
  document.dispatchEvent(new CustomEvent('musicy-history', { detail: 'removed' }));
  document.dispatchEvent(new CustomEvent('musicy-listening-history-cleared', { detail: track }));
}

function expireHistory() {
  const historyChanged = expireCollectionHistory();
  const tracks = state.recentTracks.filter(track => Date.now() - track.playedAt < HISTORY_AGE);
  const tracksChanged = tracks.length !== state.recentTracks.length;
  if (tracksChanged) {
    state.recentTracks = tracks;
    persist();
    renderHomeShortcuts();
    trackViews.renderRecent();
  }
  if (historyChanged || tracksChanged) document.dispatchEvent(new CustomEvent('musicy-history', { detail: 'removed' }));
}

setInterval(expireHistory, 60_000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) expireHistory(); });
bindPreferences({
  recentTracks: () => state.recentTracks, removeRecentTrack,
  recentSearches: searchHistory.items, removeRecentSearch: searchHistory.remove
});
bindLibraryTools(els.audioEl, sleepTimer);
const notice=document.querySelector('#alphaNotice');
async function showDevice() {
  const device = await catalogStore.deviceLibrary();
  library.setDeviceTracks(device.tracks);
  return device;
}
document.addEventListener('musicy-device-library-changed', event => {
  const { tracks, deleted } = event.detail;
  const selected = state.queue[state.currentIndex];
  Object.assign(state, reconcileDeviceTracks(state, tracks, deleted));
  player.refreshDeviceLibrary(selected);
  renderAllCollections();
  playerView.updateDeckLikeButton();
  trackViews.refreshLikes();
  showDevice().catch(() => { notice.textContent = 'Could not refresh the On Device list.'; });
});
const importInput = document.querySelector('#alphaImport');
importInput.addEventListener('change', async () => {
  const files = Array.from(importInput.files || []);
  importInput.value = '';
  if (!files.length) return;
  importInput.disabled = true;
  notice.textContent = 'Importing local audio…';
  let saved = 0, failed = 0, duplicates = 0;
  const failures = new Set();
  try {
    for (const file of files) {
      try {
        const track = await importFile(file);
        if (track.alreadyImported) duplicates++;
        else saved++;
      } catch (error) {
        failed++;
        failures.add(error?.name === 'QuotaExceededError' ? 'Not enough app storage.' : error?.message || 'Could not import an audio file.');
      }
    }
    notice.textContent = [
      `${saved} imported`, `${duplicates} already imported`, `${failed} failed`, ...failures
    ].join(' · ');
    await showDevice();
  } catch {
    notice.textContent += ' Could not refresh the On Device list.';
  } finally {
    importInput.disabled = false;
  }
});
init().then(async () => {
  const { loadLocalCatalog } = await import('./local-catalog.js');
  const catalog = await loadLocalCatalog().catch(() => null);
  migrateListeningHistory(state.recentTracks, catalog);
  const { discover } = await import('./discovery.js');
  await discover(player, state, trackViews.buildTrackRow, album => search.openFromLibrary('album', album), setView,
    { trackContextMenu, toggleLike, openPlaylistPicker, libraryButtons: trackViews.libraryButtons });
});
