import { withTimeout } from './abort.js';
import { els } from './app-dom.js';
import { state } from './app-state.js';
import { renderArtistPlaylists } from './artist-playlists.js';
import { albumatyCollectionArtworkUrl, loadAlbumatyCollection } from './catalog.js';
import { collectionThumbnail } from './collection-artwork.js';
import { createSearchSession } from './search-session.js';
import { renderResultGroups, resultStatus } from './search-results.js';
import { createSearchTrackRow } from './search-track-row.js';
import { searchKey } from './search-keys.js';
import { el, iconButton } from './ui-elements.js';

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
  group.setAttribute('aria-label', 'Search filters');
  const buttons = FILTERS.map(([value, label]) => {
    const button = el('button', 'search-filter', label);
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

export function createSearchView({ buildTrackRow, player, setView, saveAlbum }) {
  let visibleCount = PAGE_SIZE;
  let pending;
  let searchTerm = '';
  let category = 'all';
  let tracks = [];
  let matches;
  let selection;
  let artist;
  let searching = false;
  const session = createSearchSession((result, pending) => {
    matches = result;
    searching = pending;
    if (result.bestArtist && visibleCount === PAGE_SIZE) visibleCount = 8;
    renderSearchResults();
  }, (phrase) => phrase ? state.playlists.filter((playlist) => searchKey(playlist.name).includes(phrase)).length : 0);
  const buildSearchTrackRow = createSearchTrackRow({ buildTrackRow, openCollection, getCatalog: session.catalog });

  function begin() {
    pending?.abort();
    pending = new AbortController();
    return pending;
  }

  function signalFor(request) {
    return withTimeout(request.signal, 30000);
  }

  function renderSearchResults() {
    els.searchResultsList.replaceChildren();
    if (!selection) {
      renderFilteredResults();
      return;
    }
    if (selection) {
      renderSelectionHeader();
      if (selection.kind === 'artist') {
        if (artist) {
          const latest = artist.albums.find(album => album.year &&
            !artist.albums.some(other => Number(other.year) > Number(album.year)));
          if (latest) {
            const release = el('button', 'btn btn-secondary', latest.title);
            release.type = 'button';
            release.onclick = () => openCollection('album', latest);
            els.searchResultsList.append(el('h3', '', 'Latest release'), release);
          }
          els.searchResultsList.append(renderArtistPlaylists(artist, {
            openAlbum: (item) => openCollection('album', item),
            openSongs: openArtistSongs
          }));
          const highlights = artist.tracks.filter(track => track.playable !== false).slice(0, 5);
          if (highlights.length) els.searchResultsList.append(
            el('h3', '', 'Popular songs'), ...highlights.map(buildSearchTrackRow)
          );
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
      openPlaylist: (id) => setView('playlist', id), openCollection, buildTrackRow: buildSearchTrackRow
    });
    if (matches) els.searchStatus.textContent = resultStatus(matches, searching);
    appendTrackRows(0);
  }

  function renderSelectionHeader() {
    const actions = el('div', 'search-collection-actions');
    const backLabel = artist && selection.kind !== 'artist' ? 'Back to artist' : 'Back to results';
    const back = iconButton('back', backLabel, backToCollectionList);
    const title = el('h2', '', selection.item.title);
    title.dir = 'auto';
    const artworkUrl = selection.artworkUrl || albumatyCollectionArtworkUrl(selection.kind, selection.item.id);
    const shape = selection.kind === 'artist' ? 'artist-thumbnail' : '';
    actions.append(back, collectionThumbnail(artworkUrl, `selection-thumbnail ${shape}`), title);
    if (selection.kind !== 'artist' && tracks.length) {
      actions.append(
        iconButton('play', 'Play all', () => player.playTrackList(tracks, true),
          { className: 'btn btn-primary icon-action', filled: true }),
        iconButton('playlist-add', 'Save as playlist', () => {
          saveAlbum(selection.item.title, tracks, selection.artworkUrl);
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
    }
    renderSearchResults();
  }

  function showArtist() {
    selection = { kind: 'artist', item: artist.item, artworkUrl: artist.artworkUrl };
    tracks = [];
    els.searchStatus.textContent = artist.albums.length ? `${artist.albums.length} albums.` : `${artist.tracks.length} songs.`;
  }

  async function openArtistSongs() {
    selection = {
      kind: 'songs',
      item: { title: `${artist.item.title} Â· All songs` },
      artworkUrl: artist.artworkUrl
    };
    tracks = artist.tracks;
    visibleCount = PAGE_SIZE;
    showTrackCount();
    renderSearchResults();
    const current = selection;
    const request = begin();
    if (!artist.unified && navigator.onLine) {
      try {
        const directory=await loadAlbumatyCollection('artist',artist.item,signalFor(request));
        if (current !== selection || request.signal.aborted) return;
        artist={...artist,...directory,unified:true};
      } catch { if (request.signal.aborted) return; }
    }
    let remaining = artist.albums.slice();
    async function load() {
      const failed = [];
      while (remaining.length && current === selection && !request.signal.aborted) {
        const batch = remaining.splice(0,6);
        const pages = await Promise.allSettled(batch.map(a=>loadAlbumatyCollection('album',a,signalFor(request))));
        if (current !== selection || request.signal.aborted) return;
        for (const [i,page] of pages.entries()) {
          if (page.status === 'fulfilled') tracks = tracks.concat(page.value.tracks);
          else failed.push(batch[i]);
        }
        tracks = [...new Map(tracks.map(t=>[t.recordingId || t.id,t])).values()];
        showTrackCount();
        if (remaining.length) els.searchStatus.textContent += ' Loading more releases…';
        renderSearchResults();
      }
      if (failed.length && current === selection) {
        remaining = failed;
        const retry = document.createElement('button');
        retry.textContent='Retry unloaded releases';
        retry.onclick=()=>{retry.remove();load();};
        els.searchStatus.append(retry);
      }
    }
    await load();
  }

  function showTrackCount() {
    els.searchStatus.textContent = `Tracks found (${tracks.length}).`;
  }

  function appendTrackRows(start) {
    const visibleTracks = selection ? tracks : (matches?.tracks || []);
    els.searchResultsList.append(...visibleTracks.slice(start, visibleCount).map(buildSearchTrackRow));
    els.searchMoreBtn.hidden = visibleTracks.length <= visibleCount;
  }

  async function openCollection(kind, item) {
    if (selection?.kind === kind && selection.item.id === item.id) return;
    session.stop();
    const request = begin();
    selection = { kind, item, artworkUrl: item.artworkUrl };
    if (kind === 'artist') {
      artist = undefined;
      const cached = session.catalog()?.directory(item.id);
      if (cached) {
        artist = { item, ...cached };
        showArtist();
      }
    }
    tracks = [];
    visibleCount = PAGE_SIZE;
    if (!artist || kind !== 'artist') {
      els.searchStatus.textContent = kind === 'artist' ? 'Loading artist playlistsâ€¦' : 'Loading tracksâ€¦';
    }
    renderSearchResults();
    if (artist && kind === 'artist' && (!navigator.onLine || (!item.externalIds?.albumaty && !item.externalIds?.youtube && !item.externalIds?.musicbrainz) ||
        (artist.unified && session.catalog()?.hasFreshDirectory(item.id)))) {
      pending = undefined;
      return;
    }
    try {
      const result = await loadAlbumatyCollection(kind, item, signalFor(request));
      if (pending !== request) return;
      if (kind === 'artist') {
        const directory = session.catalog()?.rememberDirectory(item.id, {...result,unified:true}) || result;
        artist = { item, ...directory };
        if (selection.kind === 'songs') {
          tracks = artist.tracks;
          selection.artworkUrl = artist.artworkUrl;
          showTrackCount();
        } else {
          showArtist();
        }
      } else {
        tracks = result.tracks;
        selection.artworkUrl = item.artworkUrl || result.artworkUrl || undefined;
        showTrackCount();
      }
    } catch {
      if (pending !== request) return;
      if (!artist || kind !== 'artist') els.searchStatus.textContent = 'Could not load this collection.';
    }
    pending = undefined;
    renderSearchResults();
  }

  function runSearch(submit = false) {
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
    appendTrackRows(start);
    els.searchResultsList.querySelectorAll('.row-play-btn')[start]?.focus();
  });
  return { renderSearchResults, openArtist(item) { setView('search'); return openCollection('artist',item); }, catalog:session.catalog };
}
