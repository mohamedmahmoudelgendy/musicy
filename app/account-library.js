import { apiOrigin, restoreAlbumatyTrack } from './catalog.js';

export class AccountRequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export async function requestAccount(path = '', method = 'GET', data) {
  const response = await fetch(`${apiOrigin}/api/account${path}`, {
    method,
    credentials: 'include',
    headers: data ? { 'Content-Type': 'application/json' } : undefined,
    body: data ? JSON.stringify(data) : undefined,
    signal: AbortSignal.timeout(15000)
  });
  const result = await response.json();
  if (!response.ok) throw new AccountRequestError(response.status, result.error || 'Account service is unavailable.');
  return result;
}

function albumatyMetadata(track) {
  const match = /^albumaty-(\d{1,10})$/.exec(track.id);
  if (track.sourceType !== 'albumaty' || !match) return null;
  return { id: match[1], title: track.title || '', artist: track.artist || '' };
}

export function accountLibrary(state) {
  return {
    likedTracks: state.likedTracks.map(albumatyMetadata).filter(Boolean),
    playlists: state.playlists.map(({ id, name, tracks, coverUrl }) => ({
      id, name, coverUrl, tracks: tracks.map(albumatyMetadata).filter(Boolean)
    }))
  };
}

export function restoreLibrary(library) {
  return {
    likedTracks: library.likedTracks.map(restoreAlbumatyTrack),
    playlists: library.playlists.map(({ id, name, tracks, coverUrl }) => ({
      id, name, coverUrl, tracks: tracks.map(restoreAlbumatyTrack)
    }))
  };
}
