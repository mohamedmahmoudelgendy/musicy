import { searchKey } from './search-keys.js';
import { libraryHistory, sameCollection, trackCollection } from './collection-history.js';
import { loadLocalCatalog } from './local-catalog.js';
import { el } from './ui-elements.js';

export async function discover(player, state, buildTrackRow, search) {
  const catalog = await loadLocalCatalog();
  const host = document.querySelector('#alphaMixes');
  const english = await fetch('./global-seed.json').then(r => r.json());
  const cards = el('div', 'alpha-mixes');
  const list = el('div', 'alpha-mix-list');
  const charts = el('div', 'alpha-chart-lists');
  const chartHeading = el('h2', '', 'Charts & trending');
  chartHeading.hidden = true;
  function mix(lists) {
    const interleaved = Array.from({ length: 8 }, (_, index) => lists.map(tracks => tracks[index])).flat().filter(Boolean);
    return [...new Map(interleaved.filter(track => track.playable !== false)
      .map(track => [track.recordingId || track.id, track])).values()];
  }

  function card(name, tracks, artworkUrl) {
    const button = el('button', 'alpha-mix');
    const image = el('img');
    image.src = artworkUrl || tracks.find(track => track.artworkUrl)?.artworkUrl || './sonora-hero.webp';
    image.alt = '';
    button.append(image, el('strong', '', name), el('small', '', tracks.length + ' tracks'));
    button.onclick = () => {
      const play = el('button', 'btn btn-primary', 'Play mix');
      play.onclick = () => player.playTrackList(tracks, true);
      list.replaceChildren(el('h2', '', name), play, ...tracks.map(track => buildTrackRow(track)));
      list.scrollIntoView({ block: 'nearest' });
    };
    return button;
  }

  function artistTracks(artist) {
    const directory = catalog.directory(artist.id) || catalog.directory(catalog.artist(artist.artistId)?.id);
    const global = english.find(item => (item.tracks || []).some(track => track.artistId && track.artistId === artist.artistId));
    return directory?.tracks?.length ? directory.tracks : global?.tracks || artist.tracks;
  }

  const heading = el('h2', '', 'Made for you');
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
  const feeds = new Map();
  let refreshAfter = 0;
  let refreshing = false;
  let favoriteKey = '';
  let favoriteUntil = 0;
  let favoriteReleases = [];
  let favoriteRequest;

  async function feed(path) {
    const response = await fetch(path, { cache: 'no-store', signal: AbortSignal.timeout(25000) });
    if (!response.ok) throw new Error('Discovery feed unavailable');
    return response.json();
  }

  function renderCharts() {
    const trending = feeds.get('explore')?.trending || [];
    const remotePlaylists = ['EG', 'ZZ'].flatMap(key => feeds.get(key)?.playlists || []);
    const playlists = [...new Map(remotePlaylists.map(playlist => [playlist.title, playlist])).values()];
    if (trending.length) playlists.unshift({ title: 'Trending now', tracks: trending });
    chartHeading.hidden = !playlists.length;
    charts.replaceChildren(...playlists.map(playlist => card(playlist.title, playlist.tracks, playlist.artworkUrl)));
  }

  async function refreshDiscovery() {
    if (refreshing || document.hidden || state.activeView !== 'home' || Date.now() < refreshAfter) return;
    refreshing = true;
    const results = await Promise.allSettled([
      feed('/api/global/explore'),
      feed('/api/global/browse?section=charts&key=EG'),
      feed('/api/global/browse?section=charts&key=ZZ')
    ]);
    const keys = ['explore', 'EG', 'ZZ'];
    for (const [index, result] of results.entries()) {
      if (result.status === 'fulfilled') feeds.set(keys[index], result.value);
    }
    if (results.some(result => result.status === 'fulfilled')) {
      renderCharts();
      renderReleases();
    }
    refreshFavoriteReleases();
    refreshAfter = Date.now() + (results.every(result => result.status === 'fulfilled') ? refreshInterval : 60_000);
    refreshing = false;
  }

  host.replaceChildren(heading, cards, chartHeading, charts, list);
  renderPersonal();
  document.addEventListener('musicy-history', event => {
    if (event.detail === 'removed') list.replaceChildren();
    renderPersonal();
    refreshFavoriteReleases();
    renderReleases();
  });
  document.addEventListener('visibilitychange', refreshDiscovery);
  document.addEventListener('musicy-home', refreshDiscovery);
  setInterval(refreshDiscovery, 60_000);
  await refreshDiscovery();
  function activeListeners() {
    return libraryHistory('artist', state, catalog).filter(artist => artist.plays.length);
  }

  function musicBrainzId(artist) {
    return artist.externalIds?.musicbrainz || catalog.artist(artist.artistId || artist.id)?.externalIds?.musicbrainz;
  }

  function refreshFavoriteReleases() {
    const ids = [...new Set(activeListeners().map(musicBrainzId).filter(Boolean))].slice(0, 3).sort();
    const key = ids.join(',');
    if (key === favoriteKey && (favoriteRequest || Date.now() < favoriteUntil)) return;
    if (favoriteKey !== key) favoriteReleases = [];
    favoriteKey = key;
    if (!ids.length) {
      favoriteRequest = undefined;
      return;
    }
    const request = {};
    favoriteRequest = request;
    const query = new URLSearchParams(ids.map(id => ['artist', id]));
    feed('/api/global/artist-releases?' + query).then(data => {
      if (favoriteRequest !== request) return;
      favoriteReleases = data.releases;
      favoriteUntil = Date.now() + refreshInterval;
      renderReleases();
    }).catch(() => {
      if (favoriteRequest === request) favoriteUntil = Date.now() + 60_000;
    }).finally(() => {
      if (favoriteRequest === request) favoriteRequest = undefined;
    });
  }

  function renderReleases() {
    const releases = [...favoriteReleases, ...(feeds.get('explore')?.releases || [])];
    const releaseSection = document.querySelector('#mobileNewReleases');
    const artists = activeListeners();
    const plays = artists.flatMap(artist => artist.plays.map(() => artist.title));
    const isArabic = value => /\p{Script=Arabic}/u.test(value || '');
    const prefersArabic = plays.length ? plays.filter(isArabic).length * 2 >= plays.length : null;
    const names = new Set(artists.flatMap(artist => [artist.title, ...(artist.aliases || [])]).map(searchKey));
    const ids = new Set(artists.flatMap(artist => [
      artist.externalIds?.youtube || catalog.artist(artist.artistId || artist.id)?.externalIds?.youtube,
      musicBrainzId(artist)
    ]).filter(Boolean));
    const similar = artists.flatMap(artist => catalog.directory(artist.id)?.relatedArtists || []);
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
    releaseSection.hidden = !selected.length;
    releaseSection.replaceChildren(el('h2', '', 'New releases'));
    for (const album of selected) {
      const row = el('button', 'mobile-library-row');
      row.type = 'button';
      const artwork = el('img');
      const artist = artists.find(entry => searchKey(entry.title) === searchKey(credits(album)[0].name)
        || musicBrainzId(entry) === credits(album)[0].id && Boolean(credits(album)[0].id));
      artwork.src = album.artworkUrl || artist?.artworkUrl || './sonora-hero.webp';
      artwork.alt = '';
      const info = el('span', 'mobile-row-info');
      info.append(el('strong', '', album.title), el('small', '', [album.artist, 'Album'].filter(Boolean).join(' · ')));
      row.append(artwork, info, el('span', 'mobile-row-tail', '›'));
      row.onclick = () => search(album);
      releaseSection.append(row);
    }
  }

}
