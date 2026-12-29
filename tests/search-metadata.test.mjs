import assert from 'node:assert/strict';
import { artistNames, fuzzyArtistMatch, trackMetadataMatch, albumMetadataMatch, mergeMetadataRows, metadataSources } from '../app/search-metadata.js';
import { matchCatalogRecording, recordingVersion } from '../app/recording-match.js';
const sabry={id:'s01',artistId:'artist:local:s01',title:'رامي صبري',sourceLabel:'Local catalog'};
const other={id:'s02',artistId:'artist:local:s02',title:'رامي جمال',sourceLabel:'Local catalog'};
assert.ok(artistNames(sabry).includes('Ramy Sabry'));
assert.ok(fuzzyArtistMatch('Ramy Sarby',sabry));
assert.ok(fuzzyArtistMatch('رامى صبرى',sabry));
assert.ok(!fuzzyArtistMatch('Ramy Gamal',sabry));
assert.ok(fuzzyArtistMatch('Rami Jamal',other));
const track={id:'fixture-track',title:'Midnight Lantern',artist:sabry.title,album:'Blue Station'};
assert.ok(trackMetadataMatch('Blue Ramy Sabry Lantern Station',track,sabry));
assert.ok(trackMetadataMatch('Midngiht Sabry Blue',track,sabry));
assert.ok(!trackMetadataMatch('Midnight Ramy Gamal Blue',track,sabry));
assert.ok(!trackMetadataMatch('Midnight Sabry Red Station',track,sabry));
const album={id:'alb1',title:'Blue Station',artist:sabry.title,year:2026,sourceLabel:'Local catalog'};
assert.ok(albumMetadataMatch('Ramy Sabry Bule Station',album,sabry));
assert.ok(!albumMetadataMatch('Rami Jamal Blue Station',album,sabry));
assert.ok(!albumMetadataMatch('Ramy Sabry',album,sabry));
const artists=mergeMetadataRows('artist',[sabry,other],[{id:'mb-1',title:'Ramy Sabry',sourceLabel:'MusicBrainz',externalIds:{musicbrainz:'mb-1'}}]);
assert.equal(artists.length,3, 'a spelling alone cannot verify a provider identity');
const editions=[{...album,id:'mb-blue',artist:'Rami Sabri',sourceLabel:'MusicBrainz'}, {...album,id:'alb2',artist:'Ramy Gamal'}, {...album,id:'mb-blue-1999',year:1999,sourceLabel:'MusicBrainz'}];
const albums=mergeMetadataRows('album',[album],editions);
assert.equal(albums.length,3);
assert.deepEqual(metadataSources(albums[0]),['Local catalog','MusicBrainz']);
assert.equal(albums[0].id,'alb1');
assert.equal(mergeMetadataRows('album',[album,{...album,id:'alb3'}]).length,2);
const sameName = { id:'yt-same', artistId:'artist:yt:same', title:'Ramy Sabry',
  externalIds:{youtube:'same'}, sourceLabel:'YouTube Music' };
const aliasOnly = { id:'mb-other', artistId:'artist:mb:other', title:'Ramy Sabry',
  externalIds:{musicbrainz:'other'}, sourceLabel:'MusicBrainz' };
assert.equal(mergeMetadataRows('artist', [sameName, aliasOnly]).length, 2);
for (const candidates of [[sabry, sameName, aliasOnly], [sameName, aliasOnly, sabry]]) {
  assert.equal(mergeMetadataRows('artist', candidates).length, 3);
}
const verifiedAlias = { ...aliasOnly, externalIds:{ ...aliasOnly.externalIds, youtube:'same' } };
const verifiedArtists = mergeMetadataRows('artist', [sameName, verifiedAlias, sabry]);
assert.equal(verifiedArtists.length, 2);
assert.equal(verifiedArtists[0].artistId, sameName.artistId);
assert.deepEqual(verifiedArtists[0].externalIds, {youtube:'same',musicbrainz:'other'});
assert.ok(!verifiedArtists[0].metadataIdentities.includes(sabry.artistId));

const localAlbums = Array.from({length:500}, (_, index) => ({
  id:`local-${index}`, title:`Release ${index}`, artistId:sabry.artistId, year:2026, sourceLabel:'Albumaty'
}));
const globalAlbums = localAlbums.slice(200,250).map((row,index) => ({ ...row,id:`yt-${index}`,sourceLabel:'YouTube Music' }));
const anotherEdition = {...globalAlbums[0],id:'mb-deluxe',sourceLabel:'MusicBrainz',edition:'Deluxe'};
const allAlbums = mergeMetadataRows('album', localAlbums, globalAlbums, [anotherEdition]);
assert.equal(allAlbums.length, 501);
assert.deepEqual(allAlbums[200].sourceIds,['local-200','yt-0']);
assert.deepEqual(metadataSources(allAlbums[200]),['Albumaty','YouTube Music']);
assert.equal(allAlbums.at(-1).id,'mb-deluxe');

const studio = {...track,id:'studio',artistId:sabry.artistId,duration:205,sourceType:'albumaty'};
const different = {...studio,id:'yt-studio',sourceType:'ytmusic'};
const findArtist = id => id === sabry.artistId ? sabry : undefined;
assert.equal(matchCatalogRecording(different,[studio],findArtist),studio);
assert.equal(matchCatalogRecording({...different,duration:150},[studio],findArtist),undefined);
assert.equal(matchCatalogRecording({...different,artistId:'same-name'},[studio],findArtist),undefined);
assert.equal(matchCatalogRecording({...different,title:track.title+' (Live)'},[studio],findArtist),undefined);
assert.notEqual(recordingVersion({...studio,title:track.title+' (Acoustic)'}),recordingVersion({...studio,title:track.title+' (Instrumental)'}));
assert.equal(recordingVersion({...studio,title:track.title+' (Acoustic)',variant:'edit'}),'acoustic');
console.log('Passed synthetic aliases, Arab/Latin typing, fuzzy matching, all three fields, source provenance, distinct artists/years/editions.');

import { LocalCatalog } from '../app/local-catalog.js';
{
const db={ exec(){}, transaction(callback){callback();}, selectValues(){return[];} };
const sabry={id:'102',artistId:'artist:albumaty:102',title:'رامي صبري',externalIds:{albumaty:'102'}};
const alt={id:'yt-UCm2InzSdDYk1zurgB73wBEw',artistId:'artist:yt:UCm2InzSdDYk1zurgB73wBEw',title:'Ramy Sabry',
  externalIds:{youtube:'UCm2InzSdDYk1zurgB73wBEw'}};
const track = (id,album,artist) => ({id,title:id.replace('fixture-',''),album,artist});
const a={catalogArtist:sabry,tracks:[track('fixture-Lantern','Blue Station',sabry.title)],albums:[{id:'al1',title:'Blue Station',sourceLabel:'MusicBrainz'}]};
const b={catalogArtist:alt,tracks:[track('fixture-Harbor','Gold Shore',alt.title)],albums:[{id:'al2',title:'Gold Shore',sourceLabel:'Local catalog'}]};
const catalog=new LocalCatalog(db,{artists:[sabry,alt],directories:{},global:[a,b]});
const result=catalog.artistMetadataDirectory(sabry);
if(result.tracks.length!==2||result.albums.length!==2)throw Error('Not merged');
const match=catalog.find('Ramy Sabry Blue Lantern');
if(match.tracks[0]?.id!=='fixture-Lantern')throw Error(JSON.stringify(match));
if(catalog.albumsMatching('Ramy Sarby Blue').length!==1)throw Error('Album fuzzy match failed');
console.log('LocalCatalog synthetic: two artist directories unioned; combined/fuzzy queries matched.');

}
