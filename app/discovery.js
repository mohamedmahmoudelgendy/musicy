import { searchKey } from './search-keys.js';
import { libraryHistory, sameCollection, trackCollection } from './collection-history.js';
import { loadLocalCatalog } from './local-catalog.js';
import { el, setArtworkImage } from './ui-elements.js';
import { withTimeout } from './abort.js';
import { decideRequest, networkMode } from './network-policy.js';
import { chartEntries, chartFeedKey, createChartFeedStore, feedMessage } from './chart-feed.js';
import { chartCoverSources } from './chart-artwork.js';
import { translate as t } from './interface-preferences.js';

export async function discover(player, state, buildTrackRow, search, setView) {
  const catalog = await loadLocalCatalog().catch(() => null);
  const host = document.querySelector('#alphaMixes');
  const seed = await fetch('./global-seed.json').then(r => r.json()).catch(() => []);
  const english = Array.isArray(seed) ? seed : [];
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
  mixPlay.onclick = () => {
    if (openedMix?.tracks.length) player.playTrackList(openedMix.tracks, true);
  };
  mixPage.querySelector('#mixBack').onclick = () => {
    if (typeof setView !== 'function') return;
    returnHome(Array.from(cards.children).find(button => button.dataset.mixName === openedMix?.name) || cards.firstElementChild);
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

  function card(name, tracks, artworkUrl) {
    const button = el('button', 'alpha-mix');
    button.type = 'button';
    button.dataset.mixName = name;
    const image = el('img');
    const candidate = artworkUrl || tracks.find(track => track.artworkUrl)?.artworkUrl || './sonora-hero.webp';
    image.loading = 'lazy';
    setArtworkImage(image, candidate, './sonora-hero.webp');
    image.alt = '';
    button.append(image, el('strong', '', t(name)), el('small', '', t('{count} tracks', { count: tracks.length })));
    button.onclick = () => {
      if (typeof setView !== 'function') return;
      rememberHomePosition();
      openedMix = { name, tracks: [...tracks] };
      mixTitle.textContent = t(name);
      mixStatus.textContent = t('{count} tracks', { count: tracks.length });
      mixPlay.disabled = !tracks.length;
      list.replaceChildren(...tracks.map(track => buildTrackRow(track)));
      setView('mix');
      mixTitle.focus({ preventScroll: true });
    };
    return button;
  }

  function artistTracks(artist) {
    const directory = catalog?.directory(artist.id) || catalog?.directory(catalog?.artist(artist.artistId)?.id);
    const global = english.find(item => (item.tracks || []).some(track => track.artistId && track.artistId === artist.artistId));
    return directory?.tracks?.length ? directory.tracks : global?.tracks || artist.tracks;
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
    const choices = [['Your artist mix', frequent], ['Based on recent listens', related]]
      .filter(([, tracks]) => tracks.length > 1);
    heading.hidden = !choices.length;
    cards.replaceChildren(...choices.map(([title, tracks]) => card(title, tracks)));
  }

  const refreshInterval = 15 * 60 * 1000;
  const feeds = createChartFeedStore(feed, { ttl: refreshInterval });
  const page = document.querySelector('#viewChart');
  const title = page.querySelector('#chartTitle');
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

  async function feed(path, signal = new AbortController().signal) {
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
    source.textContent = chart.source + (chart.providerTitle && chart.providerTitle !== chart.title
      ? ' · ' + chart.providerTitle : '');
    pageCover.dataset.chartRegion = chart.key;
    pageCover.querySelector('.chart-cover-badge').textContent = chart.badge;
    setArtworkImage(pageCover.querySelector('img'), chartCoverSources(chart));
    status.textContent = feedMessage(record, chart.tracks.length, networkMode() === 'offline', Date.now(), refreshInterval);
    refresh.disabled = record.pending || networkMode() === 'offline';
    refresh.textContent = t(record.pending ? 'Loading…' : record.error ? 'Retry' : 'Refresh');
    const language = document.documentElement.lang;
    if (chart.tracks.length && renderedRows === chart.tracks && renderedLanguage === language) return;
    renderedRows = chart.tracks;
    renderedLanguage = language;
    rows.replaceChildren(...chart.tracks.map((track, index) => {
      // Chart pages present provider metadata only. They never trigger audio transfers.
      const row = el('li', 'chart-metadata-row');
      const rank = el('span', 'chart-rank', String(index + 1));
      const cover = el('span', 'chart-row-cover');
      const image = el('img');
      image.alt = '';
      setArtworkImage(image, track.artworkUrl);
      cover.append(image);
      const info = el('div', 'chart-track-info');
      const name = el('strong', '', track.title || t('Unknown title'));
      const artist = el('small', '', track.artist || t('Unknown artist'));
      name.dir = artist.dir = 'auto';
      info.append(name, artist);
      if (track.sourceLabel) info.append(el('small', 'chart-track-source', track.sourceLabel));
      row.append(rank, cover, info);
      return row;
    }));
    if (!chart.tracks.length && !record.pending) {
      const message = el('li', 'chart-empty', t(networkMode() === 'offline'
        ? 'There is no cached chart for this session.' : 'No matching chart entries available.'));
      rows.append(message);
    }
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

  host.replaceChildren(heading, cards, chartHeading, charts);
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
  document.addEventListener('visibilitychange', refreshDiscovery);
  document.addEventListener('musicy-home', refreshDiscovery);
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
    if (decideRequest({ kind: 'metadata', trigger: 'background' }).decision !== 'allow') {
      feeds.cancel({ onlyBackground: networkMode() !== 'offline' });
      favoriteRequest?.controller.abort();
    }
    renderPersonal();
    renderCharts();
    renderReleases();
    refreshDiscovery();
  });
  setInterval(refreshDiscovery, 60_000);
  await refreshDiscovery();
  function activeListeners() {
    return libraryHistory('artist', state, catalog).filter(artist => artist.plays.length);
  }

  function musicBrainzId(artist) {
    return artist.externalIds?.musicbrainz || catalog?.artist(artist.artistId || artist.id)?.externalIds?.musicbrainz;
  }

  function refreshFavoriteReleases() {
    if (state.activeView !== 'home' || document.hidden
      || decideRequest({ kind: 'metadata', trigger: 'background' }).decision !== 'allow') return;
    const ids = [...new Set(activeListeners().map(musicBrainzId).filter(Boolean))].slice(0, 3).sort();
    const key = ids.join(',');
    if (key === favoriteKey && (favoriteRequest || Date.now() < favoriteUntil)) return;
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
    feed('/api/global/artist-releases?' + query, request.controller.signal).then(data => {
      if (favoriteRequest !== request) return;
      favoriteReleases = Array.isArray(data.releases) ? data.releases.filter(item => typeof item?.title === 'string') : [];
      favoriteUntil = Date.now() + refreshInterval;
      renderReleases();
    }).catch(() => {
      if (favoriteRequest === request) favoriteUntil = Date.now() + 60_000;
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
      musicBrainzId(artist)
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
    const releaseStatus = el('p', 'chart-note', t(releaseFeed.pending ? 'Loading new releases…'
      : networkMode() === 'offline' ? (selected.length ? 'Offline · Showing last loaded releases.' : 'Offline · No loaded releases.')
      : releaseFeed.error ? (selected.length ? 'Refresh failed · Showing previous releases.' : 'New releases unavailable.')
      : !selected.length ? 'No releases loaded.' : ''));
    releaseStatus.setAttribute('role', 'status');
    const loadReleases = el('button', 'btn btn-secondary', t(releaseFeed.error ? 'Retry releases' : selected.length ? 'Refresh releases' : 'Load releases'));
    loadReleases.type = 'button';
    loadReleases.disabled = releaseFeed.pending || networkMode() === 'offline';
    loadReleases.onclick = () => {
      const chart = chartEntries(feeds).find(entry => entry.key === 'explore');
      if (chart) {
        const work = refreshSource(chart, true);
        renderReleases();
        return work;
      }
    };
    releaseSection.replaceChildren(el('h2', '', t('New releases')), releaseStatus, loadReleases);
    for (const album of selected) {
      const row = el('button', 'mobile-library-row');
      row.type = 'button';
      const artwork = el('img');
      const artist = artists.find(entry => searchKey(entry.title) === searchKey(credits(album)[0].name)
        || musicBrainzId(entry) === credits(album)[0].id && Boolean(credits(album)[0].id));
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
