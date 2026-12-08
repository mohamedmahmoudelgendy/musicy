const musicbrainzArtist = 'c8b03190-306c-4120-bb0b-6f2ebfc06ea9';
const musicbrainzRecording = '1a67e215-a19e-40c9-9b12-732de134bf5f';

export const officialArtist = {
  id: musicbrainzArtist,
  artistId: `artist:musicbrainz:${musicbrainzArtist}`,
  title: 'The Weeknd',
  aliases: ['Weeknd'],
  externalIds: { musicbrainz: musicbrainzArtist }
};

export const officialDirectory = {
  catalogArtist: officialArtist,
  albums: [],
  tracks: [{
    id: `musicbrainz-${musicbrainzRecording}`,
    recordingId: `recording:musicbrainz:${musicbrainzRecording}`,
    verifiedIsrc: 'USUG11904206',
    externalIds: { musicbrainz: musicbrainzRecording },
    title: 'Blinding Lights',
    artist: 'The Weeknd',
    album: 'After Hours',
    duration: 200,
    sourceType: 'official',
    sourceLabel: 'YouTube'
  }]
};
