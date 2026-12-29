import { albumMetadataMatch, artistNames, fuzzyArtistMatch, mergeMetadataRows, metadataSources, trackMetadataMatch, verifiedArtistMatch } from './search-metadata.js';
import { loadArtistIdentities, resolveArtist } from './artist-identity.js';
import { combineArtistDirectories } from './artist-directory.js';
import { catalogStore } from './catalog-store.js';
import { restoreAlbumatyTrack } from './catalog.js';
import { officialDirectory } from './official-catalog.js';
import { matchCatalogRecording, recordingVersion } from './recording-match.js';
import { compactSearchKey, oneEdit, phoneticKey, queryTokens, searchKey, spellingKey, splitTokens, titleAndArtistMatch, versionedQuery } from './search-keys.js';

const LIMIT = 100;
const DIRECTORY_MAX_AGE = 15 * 60 * 1000;
const artistIdentity = (id) => `artist:albumaty:${id}`;
const recordingIdentity = (id) => `recording:${id}`;
const names = (value, key = searchKey) => [value.title, ...(value.aliases || []), ...(value.metadataAliases || [])].map(key).filter(Boolean);

export class LocalCatalog {
  #db;
  #artists = new Map();
  #artistNames = new Map();
  #artistSpellings = new Map();
  #compactArtists = new Map();
  #tracks = new Map();
  #trackReferences = new Map();
  #directories = new Map();
  #recordings;
  #seed;
  #cached = new Map();

  constructor(db, seed) {
    this.#db = db;
    this.#seed = seed;
    this.#recordings = seed.recordings ?? {};
    db.exec('CREATE VIRTUAL TABLE entries USING fts5(identity UNINDEXED, kind UNINDEXED, title, context, phonetic)');
    this.#reindex();
  }

  #reindex() {
    const seed = structuredClone(this.#seed);
    this.#transaction(() => {
      this.#db.exec('DELETE FROM entries');
      for (const index of [this.#artists, this.#artistNames, this.#artistSpellings,
        this.#compactArtists, this.#tracks, this.#trackReferences, this.#directories]) index.clear();
      for (const artist of seed.artists) this.#addArtist(artist);
      for (const [id, directory] of Object.entries(seed.directories)) this.#addDirectory(id, {
        ...directory, tracks: directory.tracks.map(restoreAlbumatyTrack)
      });
      for (const directory of seed.global || [officialDirectory]) this.#addDirectory(directory.catalogArtist.id, directory);
      for (const [id, directory] of this.#cached) this.#addDirectory(id, structuredClone(directory));
    });
  }

  forgetCachedDirectories(ids) {
    let changed = false;
    for (const id of ids) {
      if (!id.startsWith('device-') && this.#cached.delete(id)) changed = true;
    }
    if (changed) this.#reindex();
  }

  updateDeviceDirectory(id, directory) {
    const recording = this.recording(id);
    this.#cached.delete(id);
    this.#transaction(() => {
      this.#directories.delete(id);
      this.#trackReferences.delete(id);
      if (recording?.sourceType === 'device' && recording.id === id) {
        this.#tracks.delete(recording.recordingId);
        this.#db.exec('DELETE FROM entries WHERE identity = ?', { bind: [recording.recordingId] });
      }
    });
    if (directory) this.rememberDirectory(id, directory, false);
  }

  #transaction(update) {
    this.#db.transaction(update);
  }

  #index(id, kind, value, context = []) {
    const title = names(value);
    const phonetic = [...title, ...context].flatMap(queryTokens).map(phoneticKey).filter(Boolean);
    this.#db.exec('DELETE FROM entries WHERE identity = ?', { bind: [id] });
    this.#db.exec('INSERT INTO entries VALUES (?, ?, ?, ?, ?)', {
      bind: [id, kind, title.join(' '), context.join(' '), phonetic.join(' ')]
    });
  }

  #indexArtistNames(artist) {
    for (const [index, key] of [[this.#artistNames, searchKey], [this.#artistSpellings, spellingKey], [this.#compactArtists, compactSearchKey]]) {
      for (const name of new Set(names(artist, key))) {
        const entries = index.get(name) || [];
        if (!entries.includes(artist)) entries.push(artist);
        index.set(name, entries);
      }
    }
    this.#index(artist.artistId, 'artist', artist);
  }

  #addArtist(value) {
    value = resolveArtist(value);
    const id = value.artistId || artistIdentity(value.id);
    const prior = this.#artists.get(id);
    if (prior) {
      prior.externalIds = { ...value.externalIds, ...prior.externalIds };
      prior.metadataSources = [...new Set([...metadataSources(prior), ...metadataSources(value)])];
      const added=(value.aliases || []).filter(a=>!prior.aliases?.includes(a));
      prior.aliases=[...new Set([...(prior.aliases || []),...added])];
      prior.metadataAliases = [...new Set([...artistNames(prior), ...artistNames(value)])].filter(name => name !== prior.title);
      this.#indexArtistNames(prior);
      return prior;
    }
    if (value.externalIds && Object.keys(value.externalIds).length && (!value.externalIds.albumaty || value.refs.length > 1)) {
      const linked = [...new Set(this.#artists.values())].filter(artist => verifiedArtistMatch(artist, value));
      if (linked.length === 1) {
        const [primary] = mergeMetadataRows('artist', linked, [value]);
        Object.assign(linked[0], primary);
        this.#artists.set(id, linked[0]);
        this.#indexArtistNames(linked[0]);
        return linked[0];
      }
    }
    const externalIds = value.externalIds || { albumaty: value.id };
    const title = externalIds.albumaty ? value.title.replace(/^[اأإ]غان[يى]\s+/u, '') : value.title;
    const artist = { ...value, title, artistId: id, externalIds, metadataAliases: artistNames({ ...value, title }).filter(name => name !== title) };
    this.#artists.set(id, artist);
    this.#indexArtistNames(artist);
    return artist;
  }

  #addTrack(value, directoryArtist) {
    const albumatyId = value.id.startsWith('albumaty-') ? value.id.slice(9) : undefined;
    const identity = this.#recordings[albumatyId];
    const baseId = identity?.musicbrainzId
      ? `recording:musicbrainz:${identity.musicbrainzId}`
      : (value.recordingId || recordingIdentity(value.id));
    const variant = recordingVersion(value);
    const id = variant && identity?.musicbrainzId ? `${baseId}:${variant}` : baseId;
    const artist = directoryArtist || (value.artistId && this.artist(value.artistId));
    const existing = this.#tracks.get(id);
    this.#trackReferences.set(value.id, id);
    if (existing && (existing.artistId || !artist)) return existing;
    const track = {
      ...existing, ...value, artistId: artist?.artistId || value.artistId,
      artist: artist?.title || value.artist || existing?.artist || '',
      recordingId: id, duration: identity?.duration || value.duration || 0,
      aliases: identity?.aliases || value.aliases || [],
      variant,
      externalIds: {
        ...value.externalIds,
        ...(albumatyId ? { albumaty: albumatyId } : {}),
        ...(identity?.musicbrainzId ? { musicbrainz: identity.musicbrainzId } : {})
      }
    };
    this.#tracks.set(id, track);
    this.#index(id, 'track', track, [...(artist ? names(artist) : artistNames({ title: track.artist }).map(searchKey)), searchKey(track.album || '')]);
    return track;
  }

  #addDirectory(id, directory) {
    const artist = directory.catalogArtist ? this.#addArtist(directory.catalogArtist) : this.artist(id);
    if (artist && directory.artworkUrl) artist.artworkUrl ||= directory.artworkUrl;
    const tracks = directory.tracks.map((track) => this.#addTrack(track, artist));
    this.#directories.set(id, { ...directory, tracks });
  }

  intent(query) {
    const phrase = searchKey(query).replace(/^اغنيه +/u,'');
    let best;
    for (const artist of new Set(this.#artists.values())) {
      for (const alias of artistNames(artist).map(searchKey).filter(Boolean)) {
        const padded = ' '+phrase+' ';
        if (!padded.includes(' '+alias+' ')) continue;
        if (!best || alias.length > best.length) best = {artist, length:alias.length, title:padded.replace(' '+alias+' ',' ').trim()};
        else if (alias.length === best.length && artist !== best.artist) best.ambiguous = true;
      }
    }
    return best?.ambiguous ? undefined : best;
  }

  artist(id) {
    return this.#artists.get(id) || this.#artists.get(artistIdentity(id));
  }

  directory(id) {
    return this.#directories.get(id);
  }

  hasFreshDirectory(id) {
    return Date.now() - (this.directory(id)?.fetchedAt || 0) < DIRECTORY_MAX_AGE;
  }

  recording(id) {
    return this.#tracks.get(id) || this.#tracks.get(this.#trackReferences.get(id));
  }

  rememberDirectory(id, directory, cache = true) {
    const cached = {
      ...directory, fetchedAt: cache ? Date.now() : directory.fetchedAt,
      catalogArtist: directory.catalogArtist || this.artist(id)
    };
    const snapshot = structuredClone(cached);
    this.#cached.set(id, snapshot);
    this.#transaction(() => this.#addDirectory(id, cached));
    if (cache) catalogStore.cacheDirectory(id, cached).then(stored => {
      if (!stored && this.#cached.get(id) === snapshot) this.forgetCachedDirectories([id]);
    }).catch(() => {});
    return this.directory(id);
  }

  merge(result) {
    this.#transaction(() => {
      result.artists = result.artists.map((artist) => this.#addArtist(artist));
      result.songs.tracks = result.songs.tracks.map((track) => {
        const known = this.recording(track.id);
        const match = known || matchCatalogRecording(track, this.#tracks.values(), (id) => this.artist(id));
        if (!match) return this.#addTrack(track);
        this.#trackReferences.set(track.id, match.recordingId);
        match.metadataSources = [...new Set([...metadataSources(match), ...metadataSources(track)])];
        return match;
      });
    });
    return result;
  }

  artistMetadataDirectory(item, ...extras) {
    const directories = [...extras.filter(Boolean)];
    const candidates = [...this.#directories].flatMap(([id, directory]) => {
      const candidate = this.artist(directory.catalogArtist?.artistId || id) || directory.catalogArtist;
      return candidate && verifiedArtistMatch(item, candidate) ? [{ candidate, directory }] : [];
    });
    const [primary] = mergeMetadataRows('artist', [item], candidates.map(row => row.candidate));
    const artistIds = new Set([item.artistId, item.id, primary.canonicalId, ...(primary.metadataIdentities || [])].filter(Boolean));
    for (const { candidate, directory } of candidates) {
      if (!verifiedArtistMatch(primary, candidate)) continue;
      directories.push(directory);
      if (candidate.artistId) artistIds.add(candidate.artistId);
    }
    for (const directory of directories) {
      if (directory.catalogArtist?.artistId) artistIds.add(directory.catalogArtist.artistId);
    }
    const tracks = [...this.#tracks.values()].filter(track => track.artistId && artistIds.has(track.artistId));
    if (!directories.length && !tracks.length) return undefined;
    const sources = extras.find(row => row?.sourceDirectories) ||
      directories.filter(row => row.sourceDirectories).sort((a, b) =>
        (b.fetchedAt || 0) - (a.fetchedAt || 0))[0] || {};
    const unique = [...new Set(directories)];
    return { ...sources, ...combineArtistDirectories(primary, [...unique, { tracks }], sources.coverage || []) };
  }

  albumsMatching(phrase) {
    const albums = [];
    for (const directory of this.#directories.values()) {
      for (const album of directory.albums || []) {
        if (albumMetadataMatch(phrase, album, directory.catalogArtist)) {
          albums.push({ ...album, artist: album.artist || directory.catalogArtist?.title,
            artistId: album.artistId || directory.catalogArtist?.artistId });
        }
      }
    }
    return mergeMetadataRows('album', albums).slice(0, LIMIT);
  }

  find(query) {
    const { phrase, spelling, variant } = versionedQuery(query);
    const tokens = splitTokens(phrase);
    if (!tokens.length) return { artists: [], tracks: [], bestArtist: null, bestTrack: null };
    const compatibleArtists = variant ? [] : this.#artistNames.get(phrase) ?? [];
    const originalArtists = variant ? [] : this.#artistSpellings.get(spelling) ?? [];
    const exactTitles = originalArtists.filter((artist) => spellingKey(artist.title) === spelling);
    const preferredArtists = mergeMetadataRows('artist', [exactTitles, originalArtists, compatibleArtists, variant ? [] : this.#compactArtists.get(compactSearchKey(phrase)) ?? []].find(group => group.length) || []);
    if (preferredArtists.length === 1) {
      const [bestArtist] = preferredArtists;
      const artists = mergeMetadataRows('artist', [bestArtist], compatibleArtists);
      return {
        artists, tracks: this.artistMetadataDirectory(bestArtist)?.tracks || [],
        bestArtist, bestTrack: null, matchedArtist: true
      };
    }
    const terms = tokens.map((token) => {
      const sound = phoneticKey(token);
      return sound.length >= 2 && sound !== token
        ? `("${token}"* OR phonetic:"${sound}"*)`
        : `"${token}"*`;
    }).join(' AND ');
    const findIds = (kind, limit) => this.#db.selectValues(
      'SELECT identity FROM entries WHERE entries MATCH ? AND kind = ? ORDER BY bm25(entries,0,0,6,2,.25) LIMIT ?',
      [terms, kind, limit]
    );
    const priority = (artist) => Number(!names(artist, spellingKey).some((name) => name.startsWith(spelling))) * 4
      + Number(!names(artist).some((name) => name.startsWith(phrase))) * 2
      + Number(!this.directory(artist.id));
    const artists = findIds('artist', 80).map((id) => this.#artists.get(id))
      .map((artist) => ({ artist, rank: priority(artist) }))
      .sort((left, right) => left.rank - right.rank)
      .map(({ artist }) => artist);
    if (!artists.length && !variant) {
      artists.push(...mergeMetadataRows('artist', [...new Set(this.#artists.values())].filter(artist => fuzzyArtistMatch(phrase, artist))).slice(0, 8));
    }
    const tracks = findIds('track', LIMIT).map((id) => this.#tracks.get(id)).filter((track) => track.variant === variant);
    if (!tracks.length && phrase.length >= 5) {
      for (const track of this.#tracks.values()) {
        if (track.variant !== variant) continue;
        const artist = track.artistId && this.artist(track.artistId);
        const titles = names(track);
        if (titles.some(title => oneEdit(phrase, title)) || trackMetadataMatch(phrase, track, artist)) tracks.push(track);
        if (tracks.length >= 12) break;
      }
    }
    const qualified = tracks.filter((track) => {
      const artist = track.artistId && this.artist(track.artistId);
      return artist && titleAndArtistMatch(tokens, names(track), names(artist));
    });
    const exact = tracks.filter((track) => spellingKey(track.title) === spelling);
    const exactAliases = tracks.filter((track) => names(track, spellingKey).includes(spelling));
    const compatible = tracks.filter((track) => names(track).includes(phrase));
    const originalTokens = splitTokens(spelling);
    const exactQualified = qualified.filter((track) => {
      const artist = this.artist(track.artistId);
      return titleAndArtistMatch(originalTokens, names(track, spellingKey), names(artist, spellingKey), true);
    });
    const combined = tracks.filter(track => trackMetadataMatch(phrase, track, this.artist(track.artistId)));
    const groups = [exact, exactQualified, exactAliases, qualified, compatible, combined, tracks];
    const ordered = [...new Map(groups.flat().map((track) => [track.recordingId, track])).values()];
    const preferred = groups.slice(0, -1).find((group) => group.length);
    const bestTrack = preferred?.length === 1 ? preferred[0] : null;
    return {
      artists, tracks: ordered, bestArtist: null, bestTrack,
      matchedArtist: Boolean(preferredArtists.length), matchedTrack: Boolean(preferred)
    };
  }
}

let opening;
let loadedCatalog;
export const getLoadedLocalCatalog = () => loadedCatalog;

export function loadLocalCatalog() {
  opening ??= Promise.all([
    import('./catalog-sqlite.js'),
    fetch('./catalog-index.json').then((response) => response.json()),
    catalogStore.directories().catch(() => []),
    loadArtistIdentities()
  ]).then(async ([{ default: init }, seed, cached]) => {
    const sqlite = await init();
    seed.global = await fetch("./global-seed.json").then(r=>r.json());
    const catalog = new LocalCatalog(new sqlite.oo1.DB(':memory:'), seed);
    for (const { id, directory } of cached) catalog.rememberDirectory(id, directory, false);
    document.addEventListener('musicy-catalog-evicted', event => catalog.forgetCachedDirectories(event.detail));
    loadedCatalog = catalog;
    return loadedCatalog;
  });
  return opening;
}
