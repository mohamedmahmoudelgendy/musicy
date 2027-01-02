import { findSavedRecording } from './playback-source.js';
import { searchKey } from './search-keys.js';
import { libraryHistory, sameCollection, trackCollection } from './collection-history.js';
import { loadLocalCatalog } from './local-catalog.js';
import { el, iconButton, setArtworkImage } from './ui-elements.js';
import { appendSongCard, isTrackBodyClick, songArtwork } from './track-views.js';
import { withTimeout } from './abort.js';
import { decideRequest, networkMode } from './network-policy.js';
import { chartEntries, chartFeedKey, createChartFeedStore, feedMessage } from './chart-feed.js';
import { chartCoverSources } from './chart-artwork.js';
import { translate as t, setInterfaceMessage } from './interface-preferences.js';
import { catalogStore } from './catalog-store.js';
import { icon } from './vendor-ui.js';
import { resolveChartRows, chartQueueEntries } from './chart-actions.js';
import { isLiked } from './app-state.js';
import { bindListButton, paintCollectionPlayButton, paintPlaybackIndicators } from './playback-indicator.js';
import { collectionEntries, toggleCollectionPlayback } from './playback-queue.js';

export async function discover(player, state, buildTrackRow, search, setView, { trackContextMenu, toggleLike, openPlaylistPicker, libraryButtons } = {}) {
  const catalog = await loadLocalCatalog().catch(() => null);
  const host = document.querySelector('#alphaMixes');
  const chartHost = document.querySelector('#alphaCharts');
  const cards = el('div', 'alpha-mixes');
  const mixPage = document.querySelector('#viewMix');
  const mixTitle = mixPage.querySelector('#mixTitle');
  const mixStatus = mixPage.querySelector('#mixStatus');
  const mixPlay = mixPage.querySelector('#mixPlay');
  const list = mixPage.querySelector('#mixTracks');
  const stage = document.querySelector('#mainStage');
  let homeScrollTop = 0;
  let openedMix = null;
  function rememberHomePosition() {
    if (state.activeView === 'home') homeScrollTop = stage.scrollTop;
  }
  function returnHome(button) {
    setView('home');
    stage.scrollTop = homeScrollTop;
    button?.focus({ preventScroll: true });
  }

  mixPage.querySelector('#mixBack').onclick = () => {
    if (typeof setView !== 'function') return;
    returnHome(Array.from(cards.children).find(button => button.dataset.mixKind === openedMix?.kind) || cards.firstElementChild);
  };
  const charts = el('div', 'alpha-chart-lists');
  const chartHeading = el('h2', '', t('Charts & trending'));
  chartHeading.dataset.message = 'Charts & trending';
  chartHeading.hidden = false;
  function mix(lists) {
    const interleaved = Array.from({ length: 8 }, (_, index) => lists.map(tracks => tracks[index])).flat().filter(Boolean);
    return [...new Map(interleaved.filter(track => track.playable !== false)
      .map(track => [track.recordingId || track.id, track])).values()];
  }

  function card(kind, name, tracks) {
    const button = el('button', 'alpha-mix');
    button.type = 'button';
    button.dataset.mixKind = kind;
    const image = el('img');
    const candidate = tracks.find(track => track.artworkUrl)?.artworkUrl || './sonora-hero.webp';
    image.loading = 'lazy';
    setArtworkImage(image, candidate, './sonora-hero.webp');
    image.alt = '';
    button.append(image, el('strong', '', t(name)), el('small', '', t('{count} tracks', { count: tracks.length })));
    if (kind === 'artist') {
      const cta = el('span', 'alpha-mix-cta', t('Open mix'));
      cta.setAttribute('aria-hidden', 'true');
      button.append(cta);
    } else {
      button.append(el('span', 'alpha-mix-tail', icon('more')));
    }
    button.onclick = () => {
      if (typeof setView !== 'function') return;
      rememberHomePosition();
      openedMix = { kind, name, tracks: [...tracks] };
      mixTitle.textContent = t(name);
      mixStatus.textContent = t('{count} tracks', { count: tracks.length });
      mixPlay.disabled = !tracks.length;
      const id = 'mix:' + kind;
      const entries = collectionEntries(id, tracks);
      bindListButton(mixPlay, player, id, () => entries);
      list.replaceChildren(...entries.map((track, startIndex) => buildTrackRow(track, {
        collectionCard: true, playlistOrigin: track.playlistOrigin,
        playFromList: () => player.queueTrackList(entries, { startIndex })
      })));
      paintPlaybackIndicators(player.snapshot);
      setView('mix');
      mixTitle.focus({ preventScroll: true });
    };
    return button;
  }

  function artistTracks(artist) {
    const directory = catalog?.directory(artist.id) || catalog?.directory(catalog?.artist(artist.artistId)?.id);
    return directory?.tracks?.length ? directory.tracks : artist.tracks || [];
  }

  const heading = el('h2', '', t('Made for you'));
  heading.dataset.message = 'Made for you';
  function renderPersonal() {
    const now = Date.now();
    const score = artist => artist.plays.reduce((total, time) => total + 2 ** (-(now - time) / (7 * 86400000)), 0);
    const activeArtists = libraryHistory('artist', state, catalog).filter(artist => artist.plays.length);
    const artists = activeArtists.sort((a, b) => score(b) - score(a));
    const frequent = mix(artists.slice(0, 5).map(artistTracks));
    const recent = [...new Map(state.recentTracks.map(track => [track.recordingId || track.id, track])).values()]
      .filter(track => {
        const artist = trackCollection('artist', track, catalog);
        return track.playable !== false && artist && activeArtists.some(entry => sameCollection('artist', entry, artist));
      });
    const related = recent.length ? mix([recent, ...artists.slice(0, 3).map(artistTracks)]) : [];
    const choices = [['artist', 'Your artist mix', frequent], ['recent', 'Based on recent listens', related]]
      .filter(([, , tracks]) => tracks.length > 1);
    heading.hidden = !choices.length;
    host.hidden = !choices.length;
    cards.replaceChildren(...choices.map(([kind, title, tracks]) => card(kind, title, tracks)));
  }

  const refreshInterval = 15 * 60 * 1000;
  const feeds = createChartFeedStore(feed, { ttl: refreshInterval });
  const page = document.querySelector('#viewChart');
  const title = page.querySelector('#chartTitle');
  const countLabel = page.querySelector('#chartCount');
  const source = page.querySelector('#chartSource');
  const status = page.querySelector('#chartStatus');
  const refresh = page.querySelector('#chartRefresh');
  const rows = page.querySelector('#chartRows');
  const pageCover = page.querySelector('#chartCover');
  const chartButtons = new Map();
  let renderedRows;
  let renderedLanguage;
  let selected = null;
  let selectedDescriptor = null;
  let favoriteKey = '';
  let favoriteUntil = 0;
  let favoriteReleases = [];
  let favoriteRequest;
  let checkingReleases = false;
  let releaseMessage = '';
  let chartJob = null;
  const controls = page.querySelector('#chartActions');
  const playAll = page.querySelector('#chartPlayAll');
  const addAll = page.querySelector('#chartAddAll');
  const shuffle = page.querySelector('#chartShuffle');
  const cancel = page.querySelector('#chartCancel');
  const actionStatus = page.querySelector('#chartActionStatus');

  function activeChart() {
    return chartEntries(feeds).find(entry => entry.id === selected) || selectedDescriptor;
  }
  let loadingChart = false;
  function chartLoading(snapshot) {
    return Boolean(snapshot.loading && snapshot.chartOrigin?.id === selected);
  }
  function syncChartControls() {
    const count = activeChart()?.tracks?.length || 0;
    const snapshot = player.snapshot;
    loadingChart = chartLoading(snapshot);
    paintCollectionPlayButton(playAll, snapshot.chartOrigin?.id === selected && snapshot.playing, 'Play all', 'Pause chart');
    playAll.disabled = !count || !!chartJob || loadingChart;
    addAll.disabled = !count || !!chartJob;
    shuffle.disabled = !!chartJob || loadingChart || (!player.shuffleActive && count < 2);
    shuffle.setAttribute('aria-pressed', String(player.shuffleActive));
    shuffle.classList.toggle('active', player.shuffleActive);
    cancel.hidden = !chartJob && !loadingChart;
    page.querySelectorAll('.chart-row-action').forEach(button => {
      button.disabled = !!chartJob || (loadingChart && button.hasAttribute('data-chart-play'));
    });
    controls.setAttribute('aria-busy', String(!!chartJob || loadingChart));
  }
  function report(key, values) { setInterfaceMessage(actionStatus, key, values); }
  function cancelChartJob() {
    if (!chartJob) return;
    chartJob.abort();
    chartJob = null;
    syncChartControls();
    report('Chart action cancelled.');
  }
  document.addEventListener('musicy-view-change', event => {
    if (event.detail !== 'chart') cancelChartJob();
  });
  document.addEventListener('musicy-shuffle-change', syncChartControls);
  document.addEventListener('musicy-playback-state', event => {
    const snapshot = event.detail;
    paintCollectionPlayButton(playAll, snapshot.chartOrigin?.id === selected && snapshot.playing, 'Play all', 'Pause chart');
    if (chartLoading(snapshot) !== loadingChart) syncChartControls();
  });
  cancel.onclick = () => {
    cancelChartJob();
    if (loadingChart) {
      player.pausePlayback();
      report('Chart action cancelled.');
    }
  };
  document.addEventListener('musicy-chart-unavailable', event => {
    if (state.activeView !== 'chart') return;
    const chart = activeChart();
    const origin = event.detail.chartOrigin;
    const index = origin ? (origin.id === chart?.id ? origin.index : -1)
      : chartQueueEntries(chart).findIndex(ref => ref.id === event.detail.id);
    if(index>=0){
      report('Recording unavailable in Musicy.');
      const rowStatus=rows.children[index]?.querySelector('.chart-row-status');
      if(rowStatus) setInterfaceMessage(rowStatus,'Recording unavailable in Musicy.');
    }
  });
  async function runChartAction(action, index = null, expectedRow = null) {
    if (chartJob || state.activeView !== 'chart') return;
    const snapshot = player.snapshot;
    if (chartLoading(snapshot) && ['play', 'play-all', 'shuffle'].includes(action)) return;
    if (action === 'shuffle' && player.shuffleActive) {
      player.shuffleQueue();
      syncChartControls();
      return;
    }
    const chart = activeChart();
    if (!chart?.tracks?.length) return;
    if (expectedRow && chart.tracks[index] !== expectedRow) { report('Chart changed. Try again.'); return; }
    const entries = chartQueueEntries(chart);
    if (!entries.length) return;
    // Queue actions only read chart metadata. No local lookup or audio load
    // until the existing player selects one reference.
    if(action==='queue') { player.enqueueTrack(entries[index],false); report('Added to queue'); return; }
    if(action==='next') { player.enqueueNext(entries[index]); report('Play next'); return; }
    if(action==='add-all') { player.queueTrackList(entries, { replaceQueue: false }); report('{count} entries queued.',{count:entries.length}); return; }
    if(action==='shuffle') { player.toggleListShuffle(entries); report('{count} entries queued.',{count:entries.length}); return; }
    if (action === 'play' || action === 'play-all') {
      const start = () => {
        player.queueTrackList(entries, { startIndex: index });
        report('{count} entries queued.', { count: entries.length });
      };
      if (action === 'play-all') toggleCollectionPlayback(player, 'chartOrigin', chart.id, start);
      else if (snapshot.chartOrigin?.id === chart.id && snapshot.chartOrigin.index === index) player.togglePlayPause();
      else start();
      return;
    }
    // Catalog-backed chart entries can be saved without importing a local file.
    if ((action === 'playlist' || action === 'like') && entries[index]?.sourceType === 'ytmusic') {
      const track = entries[index];
      if (action === 'playlist') openPlaylistPicker?.(track);
      else {
        toggleLike?.(track);
        report(isLiked(track.id) ? 'Saved to Liked Songs.' : 'Removed from Liked Songs.');
      }
      return;
    }
    // Library actions retain the previous strict matching logic, all metadata-only.
    const controller = new AbortController();
    chartJob=controller; syncChartControls();
    try {
      const reference = entries[index];
      const saved = await findSavedRecording(reference, controller.signal,
        { readSaved: catalogStore.savedFile, matchingSavedFiles: catalogStore.matchingSavedFiles });
      const chosen = saved ? reference : (await resolveChartRows([chart.tracks[index]],
        () => catalogStore.deviceLibrary(), { signal: controller.signal }))[0]?.track;
      if(controller.signal.aborted || chartJob!==controller || state.activeView!=='chart' || activeChart()?.tracks!==chart.tracks) return;
      if(!chosen){ report('Recording unavailable in Musicy.'); return; }
      if(action==='playlist') openPlaylistPicker?.(chosen);
      if(action==='like') { toggleLike?.(chosen); report(isLiked(chosen.id)?'Saved to Liked Songs.':'Removed from Liked Songs.'); }
    } catch(error) {
      if(!controller.signal.aborted) report('Could not read the local library. Try again.');
    } finally {
      if(chartJob===controller){ chartJob=null; syncChartControls(); }
    }
  }
  playAll.onclick = () => runChartAction('play-all');
  addAll.onclick = () => runChartAction('add-all');
  shuffle.onclick = () => runChartAction('shuffle');

  async function feed(path, signal = new AbortController().signal, force = false) {
    if (force) path += (path.includes('?') ? '&' : '?') + 'refresh=1';
    if (networkMode() === 'offline') throw new Error('Offline mode');
    const response = await fetch(path, { cache: 'no-store', signal: withTimeout(signal, 25000) });
    if (!response.ok) throw new Error('Discovery feed unavailable');
    return response.json();
  }

  function chartCoverIcon() {
    const icon = el('span', 'chart-cover-icon');
    icon.setAttribute('aria-hidden', 'true');
    icon.append(el('span'), el('span'), el('span'));
    return icon;
  }

  pageCover.prepend(chartCoverIcon());

  function renderCharts() {
    const focused = charts.contains(document.activeElement) ? document.activeElement.dataset.chartId : null;
    const entries = chartEntries(feeds);
    const current = new Set(entries.map(chart => chart.id));
    for (const [id, controls] of chartButtons) {
      if (current.has(id)) continue;
      controls.button.remove();
      chartButtons.delete(id);
    }
    for (const [index, chart] of entries.entries()) {
      const record = feeds.get(chartFeedKey(chart));
      let controls = chartButtons.get(chart.id);
      if (!controls) {
        const button = el('button', 'alpha-mix alpha-chart-card');
        button.type = 'button';
        button.dataset.chartId = chart.id;
        const cover = el('span', 'alpha-chart-art');
        cover.dataset.chartRegion = chart.key;
        const image = el('img');
        image.alt = '';
        const badge = el('span', 'chart-cover-badge', chart.badge);
        badge.setAttribute('aria-hidden', 'true');
        cover.append(chartCoverIcon(), image, badge);
        const label = el('strong');
        const count = el('small');
        button.append(cover, label, count);
        button.onclick = () => openChart(chart.id);
        controls = { button, image, label, count };
        chartButtons.set(chart.id, controls);
      }
      const { button, image, label, count } = controls;
      setArtworkImage(image, chartCoverSources(chart));
      label.textContent = chart.providerTitle === chart.title ? chart.title : t(chart.title);
      count.textContent = chart.tracks.length ? t('{count} tracks', { count: chart.tracks.length }) :
        t(record.pending ? 'Loading…' : 'View chart');
      if (charts.children[index] !== button) charts.insertBefore(button, charts.children[index] || null);
    }
    if (focused && state.activeView === 'home') Array.from(charts.children).find(button => button.dataset.chartId === focused)?.focus({ preventScroll: true });
    if (state.activeView === 'chart' && selected) renderChartPage();
  }

  function renderChartPage() {
    const chart = chartEntries(feeds).find(entry => entry.id === selected) || selectedDescriptor;
    if (!chart) return;
    const record = feeds.get(chartFeedKey(chart));
    title.textContent = chart.providerTitle === chart.title ? chart.title : t(chart.title);
    setInterfaceMessage(countLabel, '{count} tracks', { count: chart.tracks.length });
    source.textContent = chart.source + (chart.providerTitle && chart.providerTitle !== chart.title
      ? ' · ' + chart.providerTitle : '');
    pageCover.dataset.chartRegion = chart.key;
    pageCover.querySelector('.chart-cover-badge').textContent = chart.badge;
    setArtworkImage(pageCover.querySelector('img'), chartCoverSources(chart));
    status.textContent = feedMessage(record, chart.tracks.length, networkMode() === 'offline', Date.now(), refreshInterval);
    refresh.disabled = record.pending || networkMode() === 'offline';
    setInterfaceMessage(refresh, record.pending ? 'Loading…' : record.error ? 'Retry' : 'Refresh');
    const language = document.documentElement.lang;
    syncChartControls();
    if (chart.tracks.length && renderedRows === chart.tracks && renderedLanguage === language) return;
    renderedRows = chart.tracks;
    renderedLanguage = language;
    const chartTracks = chartQueueEntries(chart);
    rows.replaceChildren(...chart.tracks.map((track, index) => {
      // Reading/rendering rows never resolves or transfers audio.
      const row = el('li', 'chart-metadata-row playlist-item');
      const entry = chartTracks[index];
      row.dataset.chartId = chart.id;
      row.dataset.chartIndex = String(index);
      row.dataset.trackId = entry.id;
      row.dataset.trackTitle = track.title;
      const play = iconButton('play', t('Play now') + ': ' + track.title,
        () => runChartAction('play', index, track), { className: 'queue-idx-btn icon-action', filled: true });
      play.dataset.chartPlay = '';
      row.addEventListener('click', event => {
        if (isTrackBodyClick(event)) play.click();
      });
      const actions = () => [
        { glyph: 'play', label: 'Play now', action: () => runChartAction('play', index, track) },
        { glyph: 'queue-add', label: 'Add to queue', action: () => runChartAction('queue', index, track) },
        { glyph: 'queue-add', label: 'Play next', action: () => runChartAction('next', index, track) },
        { glyph: 'playlist-add', label: 'Add to playlist', action: () => runChartAction('playlist', index, track) },
        { glyph: 'heart', label: 'Toggle local favorite', action: () => runChartAction('like', index, track) },
      ];
      const more = trackContextMenu.customMoreButton(track.title, actions);
      trackContextMenu.attach(row, () => entry, { getTitle: () => track.title, getActions: actions });
      const library = libraryButtons(entry, {
        like: () => runChartAction('like', index, track),
        playlist: () => runChartAction('playlist', index, track)
      });
      const addCopy = iconButton('queue-add', t('Add {track} next', { track: track.title }),
        () => runChartAction('next', index, track));
      for (const button of [play, ...library, addCopy, more]) button.classList.add('chart-row-action');
      appendSongCard(row, entry, {
        play, cover: el('span', 'queue-handle', songArtwork(entry)), artistLink: true, library, addCopy, more
      });
      const rowStatus = el('small', 'chart-row-status');
      rowStatus.setAttribute('role', 'status');
      row.querySelector('.queue-meta').append(rowStatus);
      return row;
    }));
    if (!chart.tracks.length && !record.pending) {
      const message = el('li', 'chart-empty', t(networkMode() === 'offline'
        ? 'There is no cached chart for this session.' : 'No matching chart entries available.'));
      rows.append(message);
    }
    syncChartControls();
    paintPlaybackIndicators(player.snapshot);
  }

  function refreshSource(chart, force = false) {
    if (document.hidden || decideRequest({ kind: 'metadata' }).decision !== 'allow') return;
    const promise = feeds.refresh(chartFeedKey(chart), { force });
    renderCharts();
    return promise.then(() => {
      renderCharts();
      renderReleases();
    });
  }

  function openChart(id) {
    const chart = chartEntries(feeds).find(entry => entry.id === id);
    if (!chart || typeof setView !== 'function') return;
    rememberHomePosition();
    cancelChartJob();
    report('');
    selected = id;
    selectedDescriptor = { ...chart, tracks: [] };
    setView('chart');
    renderChartPage();
    title.focus({ preventScroll: true });
    refreshSource(chart);
  }
  page.querySelector('#chartBack').onclick = () => {
    if (typeof setView === 'function') returnHome(Array.from(charts.children).find(button => button.dataset.chartId === selected) || charts.firstElementChild);
  };
  refresh.onclick = () => {
    const chart = chartEntries(feeds).find(entry => entry.id === selected) || selectedDescriptor;
    if (chart) refreshSource(chart, true);
  };

  async function refreshDiscovery() {
    if (document.hidden || state.activeView !== 'home'
      || decideRequest({ kind: 'metadata', trigger: 'background' }).decision !== 'allow') return;
    const pending = [];
    for (const key of ['explore', 'EG', 'ZZ']) {
      const record = feeds.get(key);
      const before = record.promise;
      const promise = feeds.refresh(key, { background: true });
      if (!record.pending || before === promise) continue;
      pending.push(promise.then(() => {
        renderCharts();
        if (key === 'explore') renderReleases();
      }));
    }
    if (pending.length) {
      renderCharts();
      renderReleases();
    }
    refreshFavoriteReleases();
    await Promise.all(pending);
  }

  host.replaceChildren(heading, cards);
  chartHost.replaceChildren(chartHeading, charts);
  renderPersonal();
  renderCharts();
  renderReleases();
  document.addEventListener('musicy-history', event => {
    if (event.detail === 'removed' && openedMix) {
      openedMix = null;
      mixPlay.disabled = true;
      mixStatus.textContent = t('Listening history changed. Go back to open your updated mix.');
      list.replaceChildren();
    }
    renderPersonal();
    refreshFavoriteReleases();
    renderReleases();
  });
  function syncBackgroundDiscovery() {
    if (document.hidden || state.activeView !== 'home'
        || decideRequest({ kind: 'metadata', trigger: 'background' }).decision !== 'allow') {
      feeds.cancel({ onlyBackground: networkMode() !== 'offline' });
      favoriteRequest?.controller.abort();
    } else {
      void refreshDiscovery();
    }
  }
  document.addEventListener('visibilitychange', syncBackgroundDiscovery);
  document.addEventListener('musicy-view-change', syncBackgroundDiscovery);
  document.addEventListener('musicy-network-activity', syncBackgroundDiscovery);
  document.addEventListener('musicy-home', () => {
    const chart = chartEntries(feeds).find(entry => entry.key === 'explore');
    if (chart) void refreshSource(chart);
  });
  document.addEventListener('musicy-language', () => {
    if (openedMix) {
      mixTitle.textContent = t(openedMix.name);
      mixStatus.textContent = t('{count} tracks', { count: openedMix.tracks.length });
    }
    renderPersonal();
    renderCharts();
    renderReleases();
  });
  document.addEventListener('musicy-network-policy', () => {
    syncBackgroundDiscovery();
    renderPersonal();
    renderCharts();
    renderReleases();
  });
  setInterval(refreshDiscovery, 60_000);
  if (!document.hidden && state.activeView === 'home'
      && decideRequest({ kind: 'metadata', trigger: 'startup' }).decision === 'allow') {
    const chart = chartEntries(feeds).find(entry => entry.key === 'explore');
    if (chart) void refreshSource(chart);
  }
  function activeListeners() {
    return libraryHistory('artist', state, catalog).filter(artist => artist.plays.length);
  }

  function youtubeId(artist) {
    return artist.externalIds?.youtube || catalog?.artist(artist.artistId || artist.id)?.externalIds?.youtube;
  }

  function refreshFavoriteReleases(force = false) {
    if (state.activeView !== 'home' || document.hidden
      || decideRequest({ kind: 'metadata', trigger: force ? 'userAction' : 'background' }).decision !== 'allow') return;
    const ids = [...new Set(activeListeners().map(youtubeId).filter(Boolean))].slice(0, 3).sort();
    const key = ids.join(',');
    if (!force && key === favoriteKey && (favoriteRequest || Date.now() < favoriteUntil)) return;
    if (favoriteKey !== key) favoriteReleases = [];
    favoriteKey = key;
    if (!ids.length) {
      favoriteRequest?.controller.abort();
      favoriteRequest = undefined;
      return;
    }
    const request = { controller: new AbortController() };
    favoriteRequest?.controller.abort();
    favoriteRequest = request;
    const query = new URLSearchParams(ids.map(id => ['artist', id]));
    return feed('/api/global/artist-releases?' + query, request.controller.signal, force).then(data => {
      if (favoriteRequest !== request) return;
      favoriteReleases = Array.isArray(data.releases) ? data.releases.filter(item => typeof item?.title === 'string') : [];
      favoriteUntil = Date.now() + refreshInterval;
      renderReleases();
    }).catch(() => {
      if (favoriteRequest === request && !request.controller.signal.aborted) favoriteUntil = Date.now() + 60_000;
    }).finally(() => {
      if (favoriteRequest === request) favoriteRequest = undefined;
    });
  }

  function renderReleases() {
    const releases = [...favoriteReleases, ...(feeds.get('explore').data?.releases || [])];
    const releaseSection = document.querySelector('#mobileNewReleases');
    const artists = activeListeners();
    const plays = artists.flatMap(artist => artist.plays.map(() => artist.title));
    const isArabic = value => /\p{Script=Arabic}/u.test(value || '');
    const prefersArabic = plays.length ? plays.filter(isArabic).length * 2 >= plays.length : null;
    const names = new Set(artists.flatMap(artist => [artist.title, ...(artist.aliases || [])]).map(searchKey));
    const ids = new Set(artists.flatMap(artist => [
      artist.externalIds?.youtube || catalog?.artist(artist.artistId || artist.id)?.externalIds?.youtube,
      youtubeId(artist)
    ]).filter(Boolean));
    const similar = artists.flatMap(artist => catalog?.directory(artist.id)?.relatedArtists || []);
    const similarIds = new Set(similar.map(artist => artist.id).filter(Boolean));
    const similarNames = new Set(similar.map(artist => searchKey(artist.name)));
    const credits = album => album.credits?.length ? album.credits : [{ name: album.artist || '' }];
    const preference = album => {
      if (credits(album).some(credit => ids.has(credit.id) || names.has(searchKey(credit.name)))) return 3;
      if (credits(album).some(credit => similarIds.has(credit.id) || similarNames.has(searchKey(credit.name)))) return 2;
      return prefersArabic !== null && isArabic(album.title + ' ' + album.artist) === prefersArabic ? 1 : 0;
    };
    const ranked = releases.sort((a, b) => preference(b) - preference(a));
    const seen = new Set();
    const selected = [];
    for (const album of ranked) {
      const lead = credits(album)[0];
      const keys = [lead.id, searchKey(lead.name)].filter(Boolean);
      if (!keys.length || keys.some(key => seen.has(key))) continue;
      keys.forEach(key => seen.add(key));
      selected.push(album);
      if (selected.length === 4) break;
    }
    releaseSection.hidden = false;
    releaseSection.toggleAttribute('data-has-releases', selected.length > 0);
    const releaseFeed = feeds.get('explore');
    const releaseStatus = el('p', 'chart-note', t(releaseFeed.pending || checkingReleases ? 'Loading new releases…'
      : networkMode() === 'offline' ? (selected.length ? 'Offline · Showing last loaded releases.' : 'Offline · No loaded releases.')
      : releaseFeed.error ? (selected.length ? 'Refresh failed · Showing previous releases.' : 'New releases unavailable.')
      : !selected.length ? 'No releases loaded.' : releaseMessage));
    releaseStatus.setAttribute('role', 'status');
    const loadReleases = el('button', 'btn btn-secondary', t(releaseFeed.error ? 'Retry releases' : selected.length ? 'Refresh releases' : 'Load releases'));
    loadReleases.type = 'button';
    loadReleases.disabled = checkingReleases || releaseFeed.pending || networkMode() === 'offline';
    loadReleases.onclick = async () => {
      if (checkingReleases || networkMode() === 'offline') return;
      const keys = () => JSON.stringify([...releaseSection.querySelectorAll('.mobile-library-row')]
        .map(row => [row.dataset.releaseId, row.textContent]));
      const before = keys();
      checkingReleases = true;
      releaseMessage = '';
      renderReleases();
      try {
        await Promise.all([feeds.refresh('explore', { force: true }), refreshFavoriteReleases(true)]);
        renderReleases();
        releaseMessage = keys() === before ? 'Checked · No changes.' : 'Releases updated.';
        renderCharts();
      } finally {
        checkingReleases = false;
        renderReleases();
      }
    };
    releaseSection.replaceChildren(el('h2', '', t('New releases')), releaseStatus, loadReleases);
    for (const album of selected) {
      const row = el('button', 'mobile-library-row');
      row.dataset.releaseId = album.id || '';
      row.type = 'button';
      const artwork = el('img');
      const artist = artists.find(entry => (credits(album)[0].name
        && searchKey(entry.title) === searchKey(credits(album)[0].name))
        || (credits(album)[0].id && youtubeId(entry) === credits(album)[0].id));
      const candidate = album.artworkUrl || artist?.artworkUrl || './sonora-hero.webp';
      artwork.loading = 'lazy';
      setArtworkImage(artwork, candidate, './sonora-hero.webp');
      artwork.alt = '';
      const info = el('span', 'mobile-row-info');
      info.append(el('strong', '', album.title), el('small', '', [album.artist, t('Album')].filter(Boolean).join(' · ')));
      row.append(artwork, info, el('span', 'mobile-row-tail', '›'));
      row.onclick = () => search(album);
      releaseSection.append(row);
    }
  }

}
