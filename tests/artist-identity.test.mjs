import assert from 'node:assert/strict';
import test from 'node:test';
import { artistArtwork, canonicalArtistKey, linkVerifiedRefs, normalizeArtistRef, resolveArtist } from '../app/artist-identity.js';
import { combineArtistDirectories, newestReleases } from '../app/artist-directory.js';
import { isFreshArtistDirectory, loadAlbumatyCollection, loadArtistDirectory, loadArtistPage } from '../app/catalog.js';
import { consolidateArtistHistory } from '../app/history-migration.js';
import { mergeMetadataRows, metadataSources, verifiedArtistMatch } from '../app/search-metadata.js';

const officialChannel = 'UCgco-cyIo51X1QWSVvb_bSw';
const artistBrowseId = 'UCm2InzSdDYk1zurgB73wBEw';
const albumaty = { id: '102', artistId: 'artist:albumaty:102', title: 'رامي صبري', sourceLabel: 'Albumaty',
  artworkUrl: 'https://example.invalid/albumaty-portrait.jpg' };
const youtube = { id: 'yt-' + artistBrowseId, artistId: 'artist:yt:' + artistBrowseId, title: 'Ramy Sabry',
  externalIds: { youtube: artistBrowseId }, sourceLabel: 'YouTube Music', artworkUrl: 'https://example.invalid/youtube-portrait.jpg' };

test('Arabic and English entry points resolve the same artist and prefer its YouTube Music portrait', () => {
  assert.equal(normalizeArtistRef(artistBrowseId).rawId, officialChannel);
  assert.equal(canonicalArtistKey(albumaty), canonicalArtistKey(youtube));
  assert.ok(verifiedArtistMatch(albumaty, youtube));
  for (const input of [[albumaty, youtube], [youtube, albumaty]]) {
    const merged = mergeMetadataRows('artist', input);
    assert.equal(merged.length, 1);
    assert.equal(artistArtwork(merged[0])[0].url, youtube.artworkUrl);
  }
  const unknown = { ...youtube, id: 'yt-UCxxxxxxxxxxxxxxxxxxxxxx', artistId: 'artist:yt:UCxxxxxxxxxxxxxxxxxxxxxx',
    externalIds: { youtube: 'UCxxxxxxxxxxxxxxxxxxxxxx' } };
  assert.equal(mergeMetadataRows('artist', [albumaty, unknown]).length, 2);
  assert.equal(linkVerifiedRefs(resolveArtist(albumaty).refs, resolveArtist(unknown).refs), undefined);
});

test('Artist directory union keeps source membership, release versions, and date uncertainty', () => {
  const album = { title: 'Synthetic release', year: 2025 };
  const directory = combineArtistDirectories(youtube, [
    { provider: 'youtube', artworkUrl: youtube.artworkUrl, albums: [
      { ...album, id: 'yt-1', sourceLabel: 'YouTube Music', releaseDate: '2025-06-01' },
      { ...album, id: 'yt-2', sourceLabel: 'YouTube Music', edition: 'Live' }
    ], tracks: [{id:'yt-track',title:'Synthetic recording',recordingId:'same',sourceLabel:'YouTube Music'}] },
    { provider: 'albumaty', artworkUrl: albumaty.artworkUrl, albums: [
      { ...album, id: '1', sourceLabel: 'Albumaty' },
      { id:'2', title:'Arabic-only release', year:2024, sourceLabel:'Albumaty' }
    ], tracks: [{id:'albumaty-1',title:'Synthetic recording',recordingId:'same',sourceLabel:'Albumaty'}] }
  ]);
  assert.equal(directory.artworkUrl, youtube.artworkUrl);
  assert.equal(directory.albums.length, 3);
  const shared = directory.albums.find(row => row.id === '1');
  assert.deepEqual(metadataSources(shared), ['Albumaty', 'YouTube Music']);
  assert.deepEqual(shared.sourceIds, ['1', 'yt-1']);
  assert.equal(shared.releaseDate, '2025-06-01');
  assert.equal(directory.tracks.length, 1);
  assert.deepEqual(metadataSources(directory.tracks[0]), ['Albumaty', 'YouTube Music']);
  assert.equal(newestReleases(directory.albums).length, 2);
});

test('History migration combines both saved artist rows while leaving independent searches and timestamps intact', () => {
  const rows = [
    { kind: 'artist', item: albumaty, label: albumaty.title, selectedAt: 10 },
    { kind: 'query', label: youtube.title, selectedAt: 8 },
    { kind: 'query', label: albumaty.title, selectedAt: 9 },
    { kind: 'artist', item: youtube, label: youtube.title, selectedAt: 11 }
  ];
  const migrated = consolidateArtistHistory(rows, true);
  assert.equal(migrated.length, 3);
  assert.deepEqual(migrated.map(row => row.selectedAt), [11, 9, 8]);
  assert.equal(artistArtwork(migrated[0].item)[0].url, youtube.artworkUrl);
  assert.deepEqual(consolidateArtistHistory(migrated, true), migrated);
  const listeningHistory = consolidateArtistHistory([
    { ...albumaty, lastAccessed: 12, plays: [8, 10] }, { ...youtube, lastAccessed: 11, plays: [5, 8] }
  ]);
  assert.equal(listeningHistory.length, 1);
  assert.deepEqual(listeningHistory[0].plays, [10, 8, 5]);
});

test('Both artist entry points request both catalogs and each cursor advances its own section', async () => {
  const original = globalThis.fetch;
  const requests = [];
  let failYoutube = false;
  globalThis.fetch = async url => {
    requests.push(String(url));
    const query = new URL(String(url), 'http://localhost').searchParams;
    const cursor = query.get('cursor');
    function ok(json) { return { ok: true, json: async () => json }; }
    if (cursor === 'albums-1') return ok({ section: 'albums', items: [{id:'yt-release-2',title:'Older release'}], status:'ready', nextCursor:null });
    if (cursor === 'songs-1') return ok({ section: 'songs', items: [{id:'yt-track-2',title:'Another recording'}], status:'ready', nextCursor:null });
    if (String(url).startsWith('/api/global/artist/')) {
      if (failYoutube) return { ok: false, status: 503 };
      return ok({ albums: [{id:'yt-release-1',title:'First release'}], tracks: [{id:'yt-track-1',title:'First recording'}],
        artworkUrl: youtube.artworkUrl, coverage: [
          {section:'albums',status:'partial',nextCursor:'albums-1'},
          {section:'songs',status:'partial',nextCursor:'songs-1'}
        ] });
    }
    if (String(url).startsWith('/api/albumaty/collections/artist/')) {
      return ok({ albums: [{id:'22',title:'Other release'}], tracks: [{id:'42',title:'Other recording'}],
        artworkUrl: albumaty.artworkUrl });
    }
    if (String(url).startsWith('/api/mb/artist/')) return ok({ tracks:[], albums:[] });
    throw new Error('Unexpected request ' + url);
  };
  try {
    const signal = new AbortController().signal;
    const fromArabic = await loadArtistDirectory(albumaty, signal);
    const fromLatin = await loadArtistDirectory(youtube, signal);
    const items = directory => [...directory.albums, ...directory.tracks].map(row => row.id).sort();
    assert.deepEqual(items(fromArabic), items(fromLatin));
    assert.equal(fromArabic.artworkUrl, youtube.artworkUrl);
    assert.equal(fromLatin.artworkUrl, youtube.artworkUrl);
    assert.deepEqual(requests.filter(url => url.includes('/api/global/artist/')), [
      '/api/global/artist/' + officialChannel, '/api/global/artist/' + officialChannel
    ]);
    const page = fromArabic.coverage.find(entry => entry.provider === 'youtube' && entry.section === 'albums');
    const nextAlbums = await loadArtistPage(albumaty, fromArabic, page, signal);
    const songPage = nextAlbums.coverage.find(entry => entry.provider === 'youtube' && entry.section === 'songs');
    const nextSongs = await loadArtistPage(albumaty, nextAlbums, songPage, signal);
    assert.equal(nextSongs.albums.length, 3);
    assert.equal(nextSongs.tracks.length, 3);
    assert.ok(nextSongs.coverage.every(entry => !entry.nextCursor));
    failYoutube = true;
    const recovered = await loadArtistDirectory(youtube, signal, undefined, nextSongs);
    assert.deepEqual(items(recovered), items(nextSongs));
    assert.equal(recovered.coverage.find(entry => entry.provider === 'youtube').status, 'unavailable');
    const uncachedFailure = await loadArtistDirectory(youtube, signal);
    assert.deepEqual(uncachedFailure.albums.map(row => row.id), ['22']);
  } finally { globalThis.fetch = original; }
});

test('A shared release retains tracks from both providers when opened', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async url => ({ ok:true, json:async () => ({ albums: [], tracks: String(url).startsWith('/api/global/')
    ? [{id:'yt-track-3',title:'Other track',sourceLabel:'YouTube Music'}]
    : [{id:'10',title:'Only in Albumaty'}] }) });
  try {
    const directory = await loadAlbumatyCollection('album',{id:'9',sourceIds:['9','yt-release'],title:'Shared release'},new AbortController().signal);
    assert.deepEqual(directory.tracks.map(row => row.id), ['albumaty-10', 'yt-track-3']);
  } finally { globalThis.fetch = original; }
});

test('Fresh cache must contain every linked source and cannot leak another artist directory', async () => {
  const time = Date.now();
  const coverage = [{provider:'albumaty',rawId:'102',section:'albums',status:'ready',asOf:time}];
  assert.equal(isFreshArtistDirectory(albumaty, { coverage }, time), false);
  const original = globalThis.fetch;
  globalThis.fetch = async url => {
    if (String(url).startsWith('/api/mb/artist/')) return { ok:true, json:async () => ({tracks:[],albums:[]}) };
    if (String(url).startsWith('/api/global/')) return { ok:true, json:async () => ({tracks:[],albums:[{id:'yt-current',title:'Current'}]}) };
    return { ok:false, status:503, json:async () => ({}) };
  };
  try {
    const crossArtist = { ...albumaty, id:'103', artistId:'artist:albumaty:103' };
    const previous = { coverage, sourceDirectories:[{provider:'albumaty',rawId:'102',albums:[{id:'old',title:'Different artist'}],tracks:[]}] };
    const result = await loadArtistDirectory(crossArtist, new AbortController().signal, undefined, previous);
    assert.deepEqual(result.albums.map(row => row.id), ['yt-current']);
  } finally { globalThis.fetch = original; }
});

test('An unreviewed artist learns its official channel from that artist page response', async () => {
  const alternate = 'UCaaaaaaaaaaaaaaaaaaaaaa';
  const official = 'UCbbbbbbbbbbbbbbbbbbbbbb';
  const left = { id:'yt-'+alternate, artistId:'artist:yt:'+alternate, title:'Synthetic artist' };
  const right = { id:'yt-'+official, artistId:'artist:yt:'+official, title:'Synthetic artist' };
  assert.equal(verifiedArtistMatch(left, right), false);
  const original = globalThis.fetch;
  globalThis.fetch = async url => ({
    ok:true, json:async () => String(url).startsWith('/api/global/artist/')
      ? { tracks:[], albums:[], youtubeChannelId:official } : {}
  });
  try {
    await loadArtistDirectory(left, new AbortController().signal);
    assert.ok(verifiedArtistMatch(left, right));
    assert.equal(canonicalArtistKey(left), canonicalArtistKey(right));
    const ambiguous = { id:'yt-UCcccccccccccccccccccccc', title:left.title };
    assert.equal(verifiedArtistMatch(left, ambiguous), false);
  } finally { globalThis.fetch = original; }
});
