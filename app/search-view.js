import { albumTitleKey, rememberCollection, resolveCollectionHistory, trackCollection } from './collection-history.js';
import { withTimeout } from './abort.js';
import { els } from './app-dom.js';
import { state } from './app-state.js';
import { renderArtistPlaylists } from './artist-playlists.js';
import { artistArtwork, rememberArtistIdentity, resolveArtist } from './artist-identity.js';
import { newestReleases } from './artist-directory.js';
import { albumatyCollectionArtworkUrl, isAlbumatyTrack, isCatalogTrack, isFreshArtistDirectory, loadAlbumatyCollection, loadAlbumatyTrack, loadArtistDirectory, loadArtistPage, searchCatalog } from './catalog.js';
import { collectionThumbnail } from './collection-artwork.js';
import { networkMode } from './network-policy.js';
import { createSearchSession } from './search-session.js';
import { renderResultGroups, resultStatus } from './search-results.js';
import { createSearchTrackRow } from './search-track-row.js';
import { searchKey } from './search-keys.js';
import { searchHistoryLabels } from './search-history.js';
import { el, iconButton } from './ui-elements.js';
import { bindListButton } from './playback-indicator.js';
import { collectionEntries } from './playback-queue.js';
import { createListShuffleButton } from './player-controls.js';
import { translate as t } from './interface-preferences.js';

const PAGE_SIZE = 24;

const FILTERS = [
  ['all', 'All'],
  ['tracks', 'Songs'],
  ['artist', 'Artists'],
  ['playlist', 'Playlists'],
  ['album', 'Albums']
];

function createSearchFilters(container, onChange) {
  const group = el('div', 'search-filters');
  group.setAttribute('role', 'group');
  group.dataset.label = 'Search filters';
  group.setAttribute('aria-label', t('Search filters'));
  const buttons = FILTERS.map(([value, label]) => {
    const button = el('button', 'search-filter', t(label));
    button.dataset.message = label;
    button.type = 'button';
    button.setAttribute('aria-pressed', String(value === 'all'));
    button.addEventListener('click', () => {
      if (button.getAttribute('aria-pressed') === 'true') return;
      for (const filter of buttons) {
        filter.setAttribute('aria-pressed', String(filter === button));
      }
      onChange(value);
    });
    group.append(button);
    return button;
  });
  container.append(group);
}

export function createSearchView({ buildTrackRow, player, setView, saveAlbum, searchHistory }) {
  let visibleCount = PAGE_SIZE;
  let pending;
  let searchTerm = '';
  let category = 'all';
  let tracks = [];
  let matches;
  let selection;
  let returnView;
  let artist;
  let visibleAlbums = PAGE_SIZE;
  let searching = false;
  const retrySearch = el('button', 'btn btn-secondary', t('Retry search'));
  retrySearch.dataset.message = 'Retry search';
  retrySearch.type = 'button';
  retrySearch.hidden = true;
  retrySearch.onclick = () => session.start(searchTerm, category, true);
  els.searchStatus.after(retrySearch);
  const session = createSearchSession((result, pending) => {
    matches = result;
    searching = pending;
    if (result.bestArtist && visibleCount === PAGE_SIZE) visibleCount = 8;
    renderSearchResults();
  }, (phrase) => phrase ? state.playlists.filter((playlist) => searchKey(playlist.name).includes(phrase)).length : 0);
  const buildSearchTrackRow = createSearchTrackRow({
    buildTrackRow: (track, options) => buildTrackRow(track, { ...options, collectionCard: Boolean(selection) }),
    openCollection: chooseCollection, getCatalog: session.catalog,
    onChoose(track) {
      if (searchTerm && !selection && isCatalogTrack(track)) searchHistory.select('track', track);
    }
  });

  function begin() {
    pending?.abort();
    pending = new AbortController();
    return pending;
  }

  function signalFor(request) {
    return withTimeout(request.signal, 30000);
  }

  const history = document.querySelector('#mobileRecentSearches');
  function chooseCollection(kind, item) {
    if (searchTerm && !selection) searchHistory.select(kind, item);
    return openCollection(kind, item);
  }

  function reopen(entry) {
    if (!searchHistory.contains(entry)) return;
    if (entry.kind === 'playlist' && !state.playlists.some(playlist => playlist.id === entry.item.id)) {
      searchHistory.remove(entry);
      return;
    }
    searchHistory.reopen(entry);
    if (entry.kind === 'query') {
      els.searchInput.value = entry.label;
      runSearch(true, false);
    } else if (entry.kind === 'artist' || entry.kind === 'album') openCollection(entry.kind, entry.item);
    else if (entry.kind === 'playlist') setView('playlist', entry.item.id);
    else {
      player.playTrackImmediately(entry.item);
      document.getElementById('mobilePlayerOpenBtn').click();
    }
  }

  function renderHistory() {
    const recent = searchHistory.items();
    history.hidden = !recent.length || Boolean(searchTerm || selection);
    history.replaceChildren(el('h2', '', 'Recent searches'));
    for (const entry of recent) {
      const row = el('div', 'mobile-history-row');
      const open = el('button', 'mobile-history-open');
      const text = el('span', 'mobile-row-info');
      const name = el('strong', '', entry.label);
      name.dir = 'auto';
      text.append(name, el('small', '', searchHistoryLabels[entry.kind]));
      open.type = 'button';
      const artwork = entry.kind === 'artist' ? artistArtwork(entry.item).map(candidate => candidate.url) : entry.item?.artworkUrl;
      open.append(artwork?.length
        ? collectionThumbnail(artwork, 'mobile-history-icon')
        : el('span', 'mobile-history-icon', '↗'), text);
      open.onclick = () => reopen(entry);
      const remove = iconButton('close', 'Remove ' + entry.label, () => searchHistory.remove(entry));
      row.append(open, remove);
      history.append(row);
    }
  }

  const genreBrowse = document.querySelector('.mobile-search-browse');
  genreBrowse.addEventListener('click', (event) => {
    const genre = event.target.closest('[data-genre]');
    if (!genre) return;
    openGenre(genre.dataset.genre);
  });

  function renderSearchResults() {
    const browsing = !searchTerm && !selection;
    genreBrowse.hidden = !browsing;
    els.searchHeader.classList.toggle('is-browsing', browsing);
    els.searchHeader.classList.toggle('is-collection', Boolean(selection));
    retrySearch.hidden = !searchTerm || Boolean(selection) || searching ||
      !['partial', 'unavailable', 'limited'].includes(matches?.status);
    renderHistory();
    els.searchResultsList.replaceChildren();
    if (!selection) {
      renderFilteredResults();
      return;
    }
    if (selection) {
      renderSelectionHeader();
      if (selection.kind === 'genre') {
        for (const playlist of selection.playlists || []) {
          const section = el('section', 'genre-playlist');
          const heading = el('h3', '', playlist.title);
          heading.dir = 'auto';
          const id = 'genre:' + (playlist.id || selection.item.title + ':' + playlist.title);
          const entries = collectionEntries(id, playlist.tracks);
          const row = (track, startIndex) => buildSearchTrackRow(track, () => player.queueTrackList(entries, { startIndex }));
          section.append(heading, collectionButton(id, () => entries),
            createListShuffleButton(player, () => entries), ...entries.slice(0, 6).map(row));
          if (playlist.tracks.length > 6) {
            const more = el('button', 'btn btn-secondary', 'Show all ' + playlist.tracks.length + ' tracks');
            more.type = 'button';
            more.onclick = () => more.replaceWith(...entries.slice(6).map((track, i) => row(track, i + 6)));
            section.append(more);
          }
          els.searchResultsList.append(section);
        }
        els.searchMoreBtn.hidden = true;
        return;
      }
      if (selection.kind === 'artist') {
        if (artist) {
          const latest = newestReleases(artist.albums);
          if (latest.length) {
            els.searchResultsList.append(el('h3', '', latest.length === 1 ? 'Latest release' : 'Recent releases'));
            for (const album of latest.slice(0, 3)) {
              const release = el('button', 'btn btn-secondary', album.title);
              release.type = 'button';
              release.onclick = () => openCollection('album', album);
              els.searchResultsList.append(release);
            }
          }
          els.searchResultsList.append(renderArtistPlaylists(artist, {
            openAlbum: (item) => openCollection('album', item),
            openSongs: openArtistSongs, visible: visibleAlbums, onVisible: count => { visibleAlbums = count; },
            nextPage: !pending && artist.coverage?.some(page => page.section !== 'songs' && page.nextCursor) && networkMode() !== 'offline'
              ? button => nextArtistPage(button, false) : undefined
          }));
          const highlights = artist.tracks.filter(track => track.playable !== false).slice(0, 5);
          if (highlights.length) els.searchResultsList.append(
            el('h3', '', 'Popular songs'), ...highlights.map(buildSearchTrackRow)
          );
        }
        const failed = artist?.coverage?.some(page => ['unavailable', 'limited'].includes(page.status) ||
          page.status === 'partial' && !page.nextCursor);
        if (!pending && failed && networkMode() !== 'offline' && navigator.onLine) {
          const retry = el('button', 'btn btn-secondary', t('Retry'));
          retry.type = 'button';
          retry.onclick = () => openCollection('artist', artist.item, true);
          els.searchResultsList.append(retry);
        }
        els.searchMoreBtn.hidden = true;
        return;
      }
    }
    appendTrackRows(0);
  }

  function renderFilteredResults() {
    renderResultGroups({
      container: els.searchResultsList, category, searchTerm, matches, playlists: state.playlists,
      openPlaylist: item => {
        if (searchTerm && !selection) searchHistory.select('playlist', item);
        setView('playlist', item.id);
      }, openCollection: chooseCollection, buildTrackRow: buildSearchTrackRow
    });
    if (matches) els.searchStatus.textContent = resultStatus(matches, searching);
    appendTrackRows(0);
  }

  function selectionId() {
    const item = selection.kind === 'songs' ? artist.item : selection.item;
    return selection.kind + ':' + (item.id || item.artistId || item.title);
  }

  function collectionButton(id, getEntries) {
    return bindListButton(iconButton('play', 'Play all', null,
      { className: 'btn btn-primary icon-action collection-play', filled: true }), player, id, getEntries);
  }

  function renderSelectionHeader() {
    const actions = el('div', 'search-collection-actions');
    const backLabel = artist && selection.kind !== 'artist' ? 'Back to artist'
      : returnView ? 'Back to ' + returnView : selection.kind === 'genre' ? 'Back to genres' : 'Back to results';
    const back = iconButton('back', backLabel, backToCollectionList);
    const title = el('h2', '', selection.item.title);
    title.dir = 'auto';
    const artworkUrl = selection.kind === 'artist' || selection.kind === 'songs'
      ? (artist?.art || artistArtwork(selection.item)).map(candidate => candidate.url)
      : selection.artworkUrl || albumatyCollectionArtworkUrl(selection.kind, selection.item.id);
    const shape = selection.kind === 'artist' ? 'artist-thumbnail' : '';
    actions.append(back, collectionThumbnail(artworkUrl, `selection-thumbnail ${shape}`), title);
    if (selection.kind !== 'artist' && selection.kind !== 'genre' && tracks.length) {
      actions.append(
        collectionButton(selectionId(), () => collectionEntries(selectionId(), tracks)),
        createListShuffleButton(player, () => collectionEntries(selectionId(), tracks)),
        iconButton('playlist-add', 'Save as playlist', () => {
          saveAlbum(selection.item.title, tracks, selection.artworkUrl, selection.item);
        })
      );
    }
    els.searchResultsList.append(actions);
  }

  function backToCollectionList() {
    pending?.abort();
    pending = undefined;
    if (artist && selection.kind !== 'artist') {
      showArtist();
    } else {
      selection = undefined;
      artist = undefined;
      els.searchStatus.textContent = '';
      if (returnView) setView(returnView);
      returnView = undefined;
    }
    renderSearchResults();
  }

  function showArtist() {
    selection = { kind: 'artist', item: artist.item, artworkUrl: artist.artworkUrl };
    tracks = [];
    const status = artist.coverage || [];
    const incomplete = status.some(page => ['partial','unavailable','limited'].includes(page.status));
    els.searchStatus.textContent = `${artist.albums.length} albums and ${artist.tracks.length} songs loaded.` +
      (pending ? ' Updating catalog…' : incomplete ? ' Partial catalog.' : '');
  }

  function openArtistSongs() {
    selection = {
      kind: 'songs',
      item: { title: `${artist.item.title} Â· All songs` },
      artworkUrl: artist.artworkUrl
    };
    tracks = artist.tracks;
    visibleCount = PAGE_SIZE;
    showTrackCount();
    renderSearchResults();
  }

  function showTrackCount() {
    els.searchStatus.textContent = `Tracks found (${tracks.length}).`;
  }

  function appendTrackRows(start) {
    const visibleTracks = selection ? tracks : (matches?.tracks || []);
    if (start === 0 && !selection) {
      const local = visibleTracks.filter(track => track.sourceType === 'device' && track.playable !== false);
      if (local.length) {
        const bar = el('div', 'search-collection-actions');
        const getLocal = () => collectionEntries('local-search:' + searchTerm, local);
        const play = bindListButton(iconButton('play', t('Play all local'), null,
          { className: 'btn btn-primary icon-action collection-play', filled: true }),
          player, 'local-search:' + searchTerm, getLocal, 'Play all local');
        bar.append(play, createListShuffleButton(player, getLocal));
        els.searchResultsList.append(bar);
      }
    }
    const entries = selection ? collectionEntries(selectionId(), visibleTracks)
      : collectionEntries('local-search:' + searchTerm, visibleTracks.filter(track => track.sourceType === 'device' && track.playable !== false));
    els.searchResultsList.append(...visibleTracks.slice(start, visibleCount).map((track, index) => {
      const startIndex = selection ? start + index : entries.findIndex(item => item.id === track.id);
      return startIndex < 0 ? buildSearchTrackRow(track)
        : buildSearchTrackRow(entries[startIndex], () => player.queueTrackList(entries, { startIndex }));
    }));
    const canLoadArtistSongs = selection?.kind === 'songs' && !pending && networkMode() !== 'offline' &&
      artist?.coverage?.some(page => page.section === 'songs' && page.nextCursor);
    els.searchMoreBtn.hidden = visibleTracks.length <= visibleCount && !canLoadArtistSongs;
  }

  async function openGenre(title) {
    session.stop();
    const request = begin();
    artist = undefined;
    returnView = undefined;
    const current = { kind: 'genre', item: { title } };
    selection = current;
    els.searchStatus.textContent = 'Loading playlists…';
    renderSearchResults();
    try {
      const data = await fetch('/api/global/browse?' + new URLSearchParams({ section: 'genre', key: title.toLowerCase() }),
        { signal: signalFor(request) });
      if (!data.ok) throw new Error('Genre unavailable');
      current.playlists = (await data.json()).playlists;
      if (pending !== request) return;
      els.searchStatus.textContent = current.playlists.length ? '' : 'No playlists available for this genre.';
    } catch {
      if (pending !== request) return;
      els.searchStatus.textContent = 'Could not load this genre. Go back and tap it to retry.';
    }
    pending = undefined;
    renderSearchResults();
  }

  async function loadFullAlbum(item, fallback, signal) {
    const titleKey = albumTitleKey(item.title);
    const catalog = session.catalog();
    const tried = new Set();
    async function tryAlbums(candidates) {
      for (const candidate of candidates) {
        signal.throwIfAborted();
        if (!candidate?.id || tried.has(candidate.id)) continue;
        tried.add(candidate.id);
        try {
          const directory = await loadAlbumatyCollection('album', candidate, withTimeout(signal, 10000));
          if (directory.tracks.length) {
            const { tracks, visits, ...collection } = candidate;
            return { item: collection, directory };
          }
        } catch {
          signal.throwIfAborted();
        }
      }
    }
    const namedAlbums = albums => albums.filter(album => albumTitleKey(album.title) === titleKey);
    const known = await tryAlbums([item]);
    if (known) return known;

    const sourceTrack = fallback.find(isAlbumatyTrack);
    let precise;
    if (sourceTrack) {
      try {
        const details = await loadAlbumatyTrack(sourceTrack.id, withTimeout(signal, 8000), sourceTrack);
        if (details.albumId && (!details.album || albumTitleKey(details.album) === titleKey)) {
          precise = { ...item, id: details.albumId, title: details.album || item.title };
        }
      } catch {
        signal.throwIfAborted();
      }
    }
    const verified = await tryAlbums([precise]);
    if (verified) return verified;

    const artistItem = (item.artistId && catalog?.artist(item.artistId))
      || fallback.map(track => trackCollection('artist', track, catalog)).find(candidate => candidate?.id)
      || (item.artist && catalog?.find(item.artist).bestArtist);
    if (artistItem) {
      const cached = catalog?.directory(artistItem.id);
      const match = await tryAlbums(namedAlbums(cached?.albums || []).map(album => ({ ...item, ...album })));
      if (match) return match;
      try {
        const directory = await loadAlbumatyCollection('artist', artistItem, withTimeout(signal, 12000));
        const artistMatch = await tryAlbums(namedAlbums(directory.albums || []).map(album => ({ ...item, ...album })));
        if (artistMatch) return artistMatch;
      } catch {
        signal.throwIfAborted();
      }
    }
    const data = await searchCatalog(item.title, signal);
    const candidates = namedAlbums(data.albums || []);
    const artistAliases = [item.artist, artistItem?.title, ...(artistItem?.aliases || [])].filter(Boolean).map(searchKey);
    const matching = candidates.filter(album => album.artist && artistAliases.includes(searchKey(album.artist)));
    const safe = matching.length ? matching : candidates.length === 1 && (!candidates[0].artist || !artistAliases.length) ? candidates : [];
    const result = await tryAlbums(safe.map(album => ({ ...item, ...album })));
    if (result) return result;
    throw new Error('Album catalog unavailable');
  }

  async function nextArtistPage(button, songs) {
    if (!artist || pending || networkMode() === 'offline') return;
    const page = artist.coverage?.find(entry => entry.nextCursor && (entry.section === 'songs') === songs);
    if (!page) return;
    const request = begin();
    if (button) button.disabled = true;
    try {
      const next = await loadArtistPage(artist.item, artist, page, signalFor(request));
      if (pending !== request) return;
      pending = undefined;
      updateArtist(next, true);
    } catch (error) {
      if (pending !== request) return;
      pending = undefined;
      if (error.status === 410) {
        await openCollection('artist', artist.item, true);
        if (songs && selection?.kind === 'artist' && artist) openArtistSongs();
        return;
      }
      els.searchStatus.textContent = 'More results are unavailable. Retry to keep your loaded results.';
      if (button) button.disabled = false;
    }
  }

  function updateArtist(directory, save = false) {
    const item = resolveArtist(directory.catalogArtist || selection.item);
    const catalog = session.catalog();
    let local = directory;
    if (catalog && item.canonicalId) {
      const stored = save ? catalog.rememberDirectory(item.canonicalId, directory) : directory;
      local = catalog.artistMetadataDirectory(item, stored) || directory;
    }
    artist = { ...local, item };
    if (selection.kind === 'songs') {
      tracks = artist.tracks;
      showTrackCount();
    } else showArtist();
    renderSearchResults();
  }

  async function openCollection(kind, item, force = false) {
    if (kind === 'artist') item = resolveArtist(item);
    const key = kind === 'artist' ? item.canonicalId : item.id;
    const selected = kind === 'artist' ? selection?.item.canonicalId : selection?.item.id;
    if (!force && selection?.kind === kind && key && selected === key) return;
    rememberCollection(kind, { id: item.id, title: item.title, artist: item.artist,
      artworkUrl: item.artworkUrl, artistId: item.artistId, externalIds: item.externalIds, sourceIds: item.sourceIds,
      canonicalId: item.canonicalId, refs: item.refs, art: item.art });
    session.stop();
    const request = begin();
    selection = { kind, item, artworkUrl: item.artworkUrl };
    if (kind === 'artist') {
      artist = undefined;
      if (!force) visibleAlbums = PAGE_SIZE;
      const catalog = session.catalog();
      const cached = catalog?.artistMetadataDirectory(item, catalog.directory(item.canonicalId), catalog.directory(item.id));
      if (cached) {
        artist = { item, ...cached };
        showArtist();
      }
    }
    const fallback = item.tracks || [];
    tracks = [];
    if (kind === 'artist' && !artist && fallback.length) artist = { item, tracks: fallback, albums: [], artworkUrl: item.artworkUrl };
    visibleCount = PAGE_SIZE;
    if (!artist || kind !== 'artist') {
      els.searchStatus.textContent = kind === 'artist' ? 'Loading artist playlistsâ€¦' : 'Loading tracksâ€¦';
    }
    renderSearchResults();
    if (networkMode() === 'offline' || !navigator.onLine) {
      pending = undefined;
      if (kind !== 'artist') tracks = fallback.length ? fallback : session.catalog()?.albumDirectory(item.id)?.tracks || session.catalog()?.directory(item.id)?.tracks || [];
      if (kind !== 'artist' && tracks.length) showTrackCount();
      else if (!artist) els.searchStatus.textContent = 'No saved data for this collection.';
      renderSearchResults();
      return;
    }
    if (!force && kind === 'artist' && isFreshArtistDirectory(item, artist)) {
      pending = undefined;
      showArtist();
      renderSearchResults();
      return;
    }
    try {
      if (kind === 'album') {
        const { item: resolved, directory } = await loadFullAlbum(item, fallback, signalFor(request));
        if (pending !== request) return;
        selection.item = resolved;
        selection.artworkUrl = directory.artworkUrl || resolved.artworkUrl;
        resolveCollectionHistory('album', item, resolved);
        tracks = directory.tracks;
        session.catalog()?.rememberAlbum(resolved, directory);
        showTrackCount();
        pending = undefined;
        renderSearchResults();
        return;
      }
      const result = await loadArtistDirectory(item, signalFor(request), partial => {
        if (pending === request) updateArtist(partial);
      }, artist);
      if (pending !== request) return;
      pending = undefined;
      updateArtist(result, result.sourceDirectories.length > 0);
      resolveCollectionHistory('artist', item, artist.item);
      rememberArtistIdentity(artist.item, result.coverage).then(renderHistory);
      return;
    } catch {
      if (pending !== request) return;
      if (fallback.length) {
        if (kind === 'album') tracks = fallback;
        els.searchStatus.textContent = 'Showing tracks from your library. The full catalog is unavailable.';
      } else if (!artist || kind !== 'artist') els.searchStatus.textContent = 'Could not load this collection.';
    }
    pending = undefined;
    renderSearchResults();
  }

  function runSearch(submit = false, remember = submit) {
    returnView = undefined;
    const query = els.searchInput.value.trim();
    pending?.abort();
    pending = undefined;
    searchTerm = query;
    selection = undefined;
    artist = undefined;
    matches = undefined;
    tracks = [];
    visibleCount = PAGE_SIZE;
    if (query && state.activeView !== 'search') setView('search');
    if (!query) {
      els.searchStatus.textContent = '';
      renderSearchResults();
    }
    if (query && remember) searchHistory.confirmQuery(query);
    renderHistory();
    genreBrowse.hidden = Boolean(query);
    els.searchHeader.classList.toggle('is-browsing', !query);
    session.start(query, category, submit);
  }

  els.searchForm.addEventListener('submit', (event) => {
    event.preventDefault();
    runSearch(true);
  });
  createSearchFilters(els.searchHeader, (value) => {
    category = value;
    runSearch();
  });
  els.searchInput.addEventListener('input', (event) => {
    if (!event.isComposing) runSearch();
  });
  els.searchInput.addEventListener('compositionend', () => runSearch());
  els.searchMoreBtn.addEventListener('click', () => {
    const start = visibleCount;
    visibleCount += PAGE_SIZE;
    if (selection?.kind === 'songs' && start >= tracks.length && artist?.coverage?.some(page => page.section === 'songs' && page.nextCursor)) {
      nextArtistPage(els.searchMoreBtn, true).finally(() => { els.searchMoreBtn.disabled = false; });
      return;
    }
    appendTrackRows(start);
    els.searchResultsList.querySelectorAll('.row-play-btn')[start]?.focus();
  });
  els.searchHeader.classList.add('is-browsing');
  searchHistory.subscribe(renderHistory);
  renderHistory();
  setInterval(renderHistory, 60_000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) renderHistory(); });
  document.addEventListener('musicy-language', renderSearchResults);
  return { renderSearchResults, browse() {
    els.searchInput.value = '';
    runSearch();
  }, openFromLibrary(kind, item) {
    const playerDialog = document.getElementById('mobilePlayerDialog');
    if (playerDialog.open) playerDialog.close();
    returnView = state.activeView === 'home' ? 'home' : 'library';
    selection = undefined;
    artist = undefined;
    els.searchInput.value = '';
    searchTerm = '';
    setView('search');
    return openCollection(kind, item);
  }, openArtist(item) { setView('search'); return openCollection('artist',item); }, catalog:session.catalog };
}
