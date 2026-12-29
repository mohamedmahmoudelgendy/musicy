const imageHosts = /^(?:i\d*\.ytimg\.com|yt3\.(?:ggpht|googleusercontent)\.com|lh\d+\.googleusercontent\.com)$/i;
const imageQueryKeys = new Set(['sqp', 'rs', 'w', 'h']);

export function chartArtworkUrl(value) {
  if (typeof value !== 'string' || value.length > 1024) return '';
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash || !imageHosts.test(url.hostname)
      || url.pathname === '/' || /\.(?:mp3|mp4|m4a|webm|ogg|wav|flac)(?:$|\/)/i.test(url.pathname)
      || [...url.searchParams.keys()].some(key => !imageQueryKeys.has(key))) return '';
    return url.href;
  } catch {
    return '';
  }
}

export function chartCoverSources(chart) {
  const firstTrackImage = chart.tracks?.map(track => chartArtworkUrl(track.artworkUrl)).find(Boolean);
  return [...new Set([chartArtworkUrl(chart.artworkUrl), firstTrackImage].filter(Boolean))];
}
