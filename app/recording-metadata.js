import { chartArtworkUrl } from './chart-artwork.js';

export const metadataText = (value, limit = 240) =>
  typeof value === 'string' ? value.trim().slice(0, limit) : '';

export function chartRecordingMetadata(row) {
  const videoId = /^yt-([A-Za-z0-9_-]{11})$/.exec(metadataText(row?.id))?.[1]
    || (/^[A-Za-z0-9_-]{11}$/.test(row?.videoId || '') ? row.videoId : '')
    || /^recording:yt:([A-Za-z0-9_-]{11})$/.exec(metadataText(row?.recordingId))?.[1];
  return {
    id: videoId ? 'yt-' + videoId : metadataText(row?.id),
    ...(videoId && { videoId, recordingId: 'recording:yt:' + videoId }),
    ...(row?.artistId && { artistId: metadataText(row.artistId) }),
    ...(row?.albumId && { albumId: metadataText(row.albumId) }),
    ...(row?.variant && { variant: metadataText(row.variant) }),
    title: metadataText(row?.title),
    artist: metadataText(row?.artist),
    album: metadataText(row?.album),
    duration: Number.isFinite(row?.duration) && row.duration > 0 ? row.duration : null,
    artworkUrl: chartArtworkUrl(row?.artworkUrl),
    sourceLabel: metadataText(row?.sourceLabel)
  };
}
