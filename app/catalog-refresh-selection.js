const DAY = 24 * 60 * 60 * 1000;

export function refreshCandidate(artists, checked, now = Date.now()) {
  return artists.filter(artist => artist.externalIds?.youtube
    && now - (checked[artist.externalIds.youtube] || 0) >= DAY)
    .sort((a, b) => (b.plays?.length || 0) - (a.plays?.length || 0)
      || (checked[a.externalIds.youtube] || 0) - (checked[b.externalIds.youtube] || 0))[0];
}
