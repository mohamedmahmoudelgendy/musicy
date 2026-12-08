import { els } from './app-dom.js';
import { persist, state } from './app-state.js';
import { createAccountView } from './account-view.js';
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
const library = createLibraryView({ player, buildTrackRow: trackViews.buildTrackRow, setView, onCollectionsChanged: saveCollections });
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
const account = createAccountView({
  onChange: () => {
    renderAllCollections();
    playerView.updateDeckLikeButton();
  }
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
  if (viewName === 'search') {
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

function saveAlbum(name, tracks, coverUrl) {
  const playlist = { id: makeId('pl'), name, tracks, coverUrl };
  state.playlists.push(playlist);
  saveCollections();
  setView('playlist', playlist.id);
}

const savingAudio = new Set();

async function saveLibraryAudio() {
  const { downloadRecording } = await import('./device.js');
  const tracks = [...state.likedTracks, ...state.playlists.flatMap(playlist => playlist.tracks)];
  for (const track of tracks) {
    if (!['ytmusic','albumaty','mbcatalog'].includes(track.sourceType) || savingAudio.has(track.id)) continue;
    savingAudio.add(track.id);
    try { await downloadRecording(track); }
    catch { /* The library entry stays available for a later retry. */ }
    finally { savingAudio.delete(track.id); }
  }
}

function saveCollections() {
  saveLibraryAudio().catch(()=>{});
  persist();
  account.sync();
  renderAllCollections();
  playerView.updateDeckLikeButton();
}

function addToRecent(track) {
  state.recentTracks = [track, ...state.recentTracks.filter((t) => t.id !== track.id)].slice(0, 8);
  trackViews.renderRecent();
  persist();
}

function renderAllCollections() {
  renderMobileHome(els.mobileHomeTiles, state.playlists, setView);
  trackViews.renderRecent();
  search.renderSearchResults();
  library.renderSidebarPlaylists();
  library.renderLibraryView();
  if (state.activeView === 'liked') library.renderLikedView();
  if (state.activeView === 'playlist') library.renderPlaylistDetail();
}

els.navItems.forEach((btn) => btn.addEventListener('click', () => setView(btn.dataset.nav)));
els.mobileNavBtns.forEach((btn) => btn.addEventListener('click', () => setView(btn.dataset.nav)));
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
    state.recentTracks = saved.recentTracks;
    state.playlists = saved.playlists || [];
    state.queue = saved.queue;
    state.currentIndex = saved.currentIndex;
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

const quality=document.querySelector('#alphaQuality');
quality.value=localStorage.getItem('alpha-quality') || 'normal';
quality.onchange=()=>{
  localStorage.setItem('alpha-quality',quality.value);
  if (state.currentIndex >= 0 && els.audioEl.currentSrc.includes('/api/youtube-audio/')) {
    player.loadAndPlayIndex(state.currentIndex,!els.audioEl.paused,els.audioEl.currentTime);
  }
};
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
init().then(async()=>{const {discover}=await import('./discovery.js'); await discover(player,state,trackViews.buildTrackRow);});
