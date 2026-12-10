import { expireCollectionHistory, HISTORY_AGE, migrateListeningHistory, rememberCollection, trackCollection } from './collection-history.js';
import { els } from './app-dom.js';
import { persist, state } from './app-state.js';
import { bindPreferences } from './preferences.js';
import { isCatalogTrack } from './catalog.js';
import { makeId } from './ids.js';
import { renderMobileHome } from './mobile-home.js';
import { bindMobilePlayer } from './mobile-player.js';
import { resolveRecording } from './offline-audio.js';
import { createLibraryView } from './library-view.js';
import { Playback } from './playback.js';
import { bindPlayerControls, updateVolumeUI } from './player-controls.js';
import { createPlaylistDialogs } from './playlist-dialogs.js';
import { bindQueueControls, renderQueues } from './queue-view.js';
import { trackArtist } from './search-track-row.js';
import { createSearchView } from './search-view.js';
import { loadSavedAppState } from './storage.js';
import { createTrackContextMenu } from './track-context-menu.js';
import { createTrackViews } from './track-views.js';
import * as playerView from './player-view.js';

const player = new Playback({
  state,
  audio: els.audioEl,
  view: playerView,
  persist,
  onQueueChanged: () => renderQueues(player, trackContextMenu),
  onPlayed: addToRecent,
  loadTrack: resolveRecording
});

const trackContextMenu = createTrackContextMenu({ player, toggleLike, openPlaylistPicker });
trackContextMenu.attach(els.playerTrack, () => state.queue[state.currentIndex]);
const trackViews = createTrackViews({ player, toggleLike, openPlaylistPicker, trackContextMenu });
const library = createLibraryView({ player, buildTrackRow: trackViews.buildTrackRow, setView, onCollectionsChanged: saveCollections,
  getCatalog: () => search.catalog(), openCollection: (kind, item) => search.openFromLibrary(kind, item)
});
const mobileLayout = matchMedia('(max-width: 819px)');
const searchFormHome = document.createComment('Desktop search form');
els.searchForm.before(searchFormHome);
function placeSearchForm() {
  if (mobileLayout.matches) els.searchHeader.querySelector('.search-heading').after(els.searchForm);
  else searchFormHome.after(els.searchForm);
}
placeSearchForm();
mobileLayout.addEventListener('change', placeSearchForm);

const search = createSearchView({ buildTrackRow: trackViews.buildTrackRow, player, setView, saveAlbum });
document.addEventListener('alpha-artist', event => {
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
bindPlayerControls(player, { toggleLike, openPlaylistPicker });
bindMobilePlayer({ audio: els.audioEl, openQueue: () => {
  setView('queue');
  els.mainStage.focus({ preventScroll: true });
} });

function setView(viewName, playlistId = null) {
  const updateSidebar = state.activeView === 'playlist' || viewName === 'playlist';
  if (state.activeView !== viewName || playlistId !== null) els.mainStage.scrollTop = 0;
  state.activeView = viewName;
  if (playlistId) state.activePlaylistId = playlistId;
  els.appShell.setAttribute('data-view', viewName);

  els.viewPanels.forEach((p) => {
    p.classList.toggle('active', p.dataset.viewPanel === viewName);
  });
  [...els.navItems, ...els.mobileNavBtns].forEach((button) => {
    const active = button.dataset.nav === viewName;
    button.classList.toggle('active', active);
    if (active) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  });

  if (updateSidebar) library.updateSidebarSelection();
  if (viewName === 'playlist') library.renderPlaylistDetail();
  if (viewName === 'liked') library.renderLikedView();
  if (viewName === 'library') library.renderLibraryView();
  if (viewName === 'home') document.dispatchEvent(new Event('musicy-home'));
  if (viewName === 'search' && matchMedia('(min-width: 820px)').matches) {
    setTimeout(() => els.searchInput.focus(), 50);
  }
}

function toggleLike(track) {
  if (!isCatalogTrack(track)) return;
  const idx = state.likedTracks.findIndex((t) => t.id === track.id);
  if (idx >= 0) {
    state.likedTracks.splice(idx, 1);
  } else {
    state.likedTracks.unshift({ ...track });
  }
  saveCollections();
}

function saveAlbum(name, tracks, coverUrl, collection) {
  const playlist = { id: makeId('pl'), name, tracks, coverUrl, kind: 'album', collectionId: collection?.id, artist: collection?.artist };
  state.playlists.push(playlist);
  saveCollections();
  setView('playlist', playlist.id);
}

const savingAudio = new Set();

let libraryAudioIds = new Set();

function refreshLibraryAudioSet() {
  const tracks = [...state.likedTracks, ...state.playlists.flatMap(playlist => playlist.tracks)];
  const newTracks = tracks.filter(track => !libraryAudioIds.has(track.id));
  libraryAudioIds = new Set(tracks.map(track => track.id));
  return newTracks;
}

async function saveLibraryAudio() {
  const tracks = refreshLibraryAudioSet();
  if (!tracks.length) return;
  const { downloadRecording } = await import('./device.js');
  for (const track of tracks) {
    if (!['ytmusic', 'albumaty', 'mbcatalog'].includes(track.sourceType) || savingAudio.has(track.id)) continue;
    savingAudio.add(track.id);
    try { await downloadRecording(track, { temporary: true }); }
    catch { /* The library entry remains available. */ }
    finally { savingAudio.delete(track.id); }
  }
}

function saveCollections() {
  saveLibraryAudio().catch(()=>{});
  persist();
  renderAllCollections();
  playerView.updateDeckLikeButton();
}

function addToRecent(track) {
  const playedAt = Date.now();
  state.recentTracks = [{ ...track, playedAt }, ...state.recentTracks.filter(t => t.id !== track.id && playedAt - t.playedAt < HISTORY_AGE)].slice(0, 8);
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
  });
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

els.heroGoSearchBtn.addEventListener('click', () => setView('search'));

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
  const saved = loadSavedAppState();
  if (saved) {
    state.volume = saved.volume;
    state.muted = saved.muted;
    state.repeatMode = saved.repeatMode;
    state.likedTracks = saved.likedTracks;
    const now = Date.now();
    state.recentTracks = saved.recentTracks
      .filter(track => !Number.isFinite(track.playedAt) || now - track.playedAt < HISTORY_AGE)
      .slice(0, 8).map(track => Number.isFinite(track.playedAt) ? track : { ...track, playedAt: now });
    state.playlists = saved.playlists || [];
    state.queue = saved.queue;
    state.currentIndex = saved.currentIndex;
    refreshLibraryAudioSet();
    if (state.recentTracks.length !== saved.recentTracks.length || saved.recentTracks.some(track => !Number.isFinite(track.playedAt))) {
      persist(saved.lastPosition);
    }
    playerView.updateRepeatUI(player);

    if (state.currentIndex >= 0 && state.queue[state.currentIndex]) {
      await player.loadAndPlayIndex(state.currentIndex, false, saved.lastPosition || 0);
    } else {
      playerView.updateDeckUI(null);
    }
  } else {
    playerView.updateDeckUI(null);
  }

  els.audioEl.volume = state.volume;
  els.audioEl.muted = state.muted;
  updateVolumeUI();

  renderAllCollections();
  renderQueues(player, trackContextMenu);
  // Local listening uses the browser guest library.

  if ('serviceWorker' in navigator) {
    if (navigator.serviceWorker.controller) {
      navigator.serviceWorker.addEventListener('controllerchange', () => location.reload(), {once:true});
    }
    navigator.serviceWorker.register('./sw.js').catch(() => {});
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
  recentSearches: search.historyItems, removeRecentSearch: search.removeHistoryEntry
});
const notice=document.querySelector('#alphaNotice');
async function showDevice() {
  const {catalogStore}=await import('./catalog-store.js');
  const dirs=await catalogStore.directories();
  const files=dirs.filter(d=>d.id.startsWith('device-')).flatMap(d=>d.directory.tracks);
  document.querySelector('#alphaDevice').replaceChildren(...files.map(t=>trackViews.buildTrackRow(t)));
}
document.querySelector('#alphaImport').onchange=async event=>{
  const {importFile}=await import('./device.js');
  let saved=0; let failed=0;
  for(const file of event.target.files){try{await importFile(file);saved++;}catch{failed++;}}
  notice.textContent=' Imported: '+saved+(failed?' Â· Failed: '+failed:'');
  event.target.value=''; await showDevice();
};
showDevice().catch(()=>{});
init().then(async () => {
  const { loadLocalCatalog } = await import('./local-catalog.js');
  const catalog = await loadLocalCatalog().catch(() => null);
  migrateListeningHistory(state.recentTracks, catalog);
  const { discover } = await import('./discovery.js');
  await discover(player, state, trackViews.buildTrackRow, album => search.openFromLibrary('album', album));
});
