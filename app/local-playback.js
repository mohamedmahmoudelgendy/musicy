import { allowArtwork } from './network-policy.js';
const chunkBytes = 192 * 1024;
const maxBytes = 60 * 1024 * 1024;
const maxTracks = 6;

function encodeChunk(bytes) {
  let text = '';
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    text += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  }
  return btoa(text);
}

async function fingerprint(blob) {
  const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function makeLocalPlaybackQueue({ tracks, selected, repeat, position, sleep, volume }, getFile) {
  const isLocal = item => item?.sourceType === 'device' && item.playable !== false;
  const entries = [];
  let size = 0;
  async function read(index) {
    const track = tracks[index];
    if (!isLocal(track)) return false;
    const file = await getFile(track.recordingId || 'recording:' + track.id);
    if (!(file?.blob instanceof Blob) || !file.blob.size || size + file.blob.size > maxBytes) return false;
    entries.push({ track, file, index });
    size += file.blob.size;
    return true;
  }
  if (!await read(selected)) throw Error('Choose an imported local audio file for Android playback.');
  for (let index = selected + 1; entries.length < maxTracks && index < tracks.length; index++) {
    if (!await read(index)) break;
  }
  for (let index = selected - 1; entries.length < maxTracks && index >= 0; index--) {
    if (!await read(index)) break;
  }
  entries.sort((a, b) => a.index - b.index);
  return {
    entries,
    selected: entries.findIndex(entry => entry.index === selected),
    repeat: repeat === 'one' || (repeat === 'all' && entries.length === tracks.length) ? repeat : 'off',
    position: Number.isFinite(position) ? Math.max(0, position) : 0,
    volume,
    sleepAt: Number.isSafeInteger(sleep?.deadline) ? sleep.deadline : 0,
    sleepUid: sleep?.option === 'track' ? sleep.uid || '' : ''
  };
}

export async function prepareLocalPlayback({ entries, selected, repeat, position, sleepAt, sleepUid, volume }, native) {
  native.clearPending();
  let published = false;
  const cancel = () => { if (!published) native.clearPending(); };
  const cannotPrepare = () => Error('Could not prepare local audio for Android playback.');
  try {
    for (const { track, file } of entries) {
      const { blob } = file;
      const expected = /^[a-f0-9]{64}$/.test(file.fingerprint || '') ? file.fingerprint : await fingerprint(blob);
      const token = native.begin(blob.size);
      if (!token) throw cannotPrepare();
      for (let offset = 0; offset < blob.size; offset += chunkBytes) {
        const bytes = new Uint8Array(await blob.slice(offset, offset + chunkBytes).arrayBuffer());
        if (!native.append(token, offset, encodeChunk(bytes))) throw cannotPrepare();
      }
      if (!native.stage(token, expected, track.title.slice(0, 240), (track.artist || '').slice(0, 240),
          track.id, track.uid || '', track.artworkUrl ? new URL(track.artworkUrl, location.href).href : '')) throw cannotPrepare();
    }
    return {
      cancel,
      start() {
        published = native.play(selected, repeat, Math.round(position * 1000), sleepAt, sleepUid, volume);
        if (!published) {
          cancel();
          throw Error('Could not start Android playback. Try playing the track in Musicy.');
        }
      }
    };
  } catch (error) {
    cancel();
    throw error;
  }
}

export function nativePlaybackCheckpoint(native, queue) {
  try {
    const checkpoint = JSON.parse(native?.takeCheckpoint() || 'null');
    if (!checkpoint || typeof checkpoint.uid !== 'string' || !checkpoint.uid ||
        !Number.isSafeInteger(checkpoint.position) || checkpoint.position < 0) return null;
    const index = queue.findIndex(track => track.uid === checkpoint.uid && track.id === checkpoint.id && track.sourceType === 'device');
    return index < 0 ? null : { index, position: checkpoint.position / 1000 };
  } catch { return null; }
}

const yieldEvent = 'musicy-local-playback-yielded';
let nextYieldRequest = 0;

export function releaseNativePlayback(events = globalThis.window, timeoutMs = 2000) {
  const native = events?.MusicyLocalPlayback;
  if (!native?.stopForWeb) return Promise.resolve();
  const request = ++nextYieldRequest;
  return new Promise((resolve, reject) => {
    function finish(error) {
      clearTimeout(timeout);
      events.removeEventListener(yieldEvent, acknowledge);
      if (error) reject(error);
      else resolve();
    }
    function acknowledge(event) {
      if (event.detail === request) finish();
    }
    const failure = () => Error('Could not return playback to Musicy.');
    const timeout = setTimeout(() => finish(failure()), timeoutMs);
    events.addEventListener(yieldEvent, acknowledge);
    try {
      const status = native.stopForWeb(request);
      if (status === 1) finish();
      else if (status !== 2) finish(failure());
    } catch {
      finish(failure());
    }
  });
}
