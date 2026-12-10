import { listeningAudio } from './listening-cache.js';
import { catalogStore } from './catalog-store.js';
import { loadLocalCatalog } from './local-catalog.js';
import { resolveRecording } from './offline-audio.js';
import { chooseRecordingAudio } from './recording-audio.js';

export async function downloadRecording(track, { temporary = false } = {}) {
  const signal=AbortSignal.timeout(180000);
  const details=await resolveRecording(track,signal);
  const catalog = await loadLocalCatalog();
  const id = catalog.recording(track.id)?.recordingId || track.recordingId || 'recording:' + track.id;
  if (details.blob) {
    if (details.temporary && !temporary) {
      await catalogStore.saveFile(id, { title: track.title, artist: track.artist, blob: details.blob, local: true });
      await catalogStore.removeTemporaryAudio(details.id);
    }
    return;
  }
  const probe=new Audio();
  details.forDownload = true;
  try {
    while (!signal.aborted) {
      const source = await chooseRecordingAudio(probe, details, signal);
      try {
        const blob = await listeningAudio(source.downloadUrl || source.url, signal, { ...track, cacheId: id });
        const url = URL.createObjectURL(blob);
        try {
          await chooseRecordingAudio(probe,{sources:[{url}]},signal);
        } finally {
          URL.revokeObjectURL(url);
        }
        const file = { title: track.title, artist: track.artist, sourceLabel: source.label, blob, local: true };
        if (temporary) await catalogStore.cacheFile(id, file);
        else await catalogStore.saveFile(id, file);
        return;
      } catch (error) {
        signal.throwIfAborted();
        if (error.name === 'QuotaExceededError') throw error;
        console.warn('Offline save failed',source.label,error.name);
      } finally {
        if (source.objectUrl) URL.revokeObjectURL(source.objectUrl);
      }
    }
    signal.throwIfAborted();
  } finally {
    probe.removeAttribute('src');
    probe.load();
  }
}
export async function importFile(file) {
  const {parseBlob}=await import('./catalog-audio-tags.js');
  const {common,format}=await parseBlob(file,{duration:true,skipCovers:true});
  if(!format.codec || !format.duration) throw Error('Unsupported file');
  const id='device-'+crypto.randomUUID();
  const track={id,recordingId:'recording:'+id,title:common.title || file.name.replace(/\.[^.]+$/,''),artist:common.artist || 'Unknown artist',
    album:common.album || '',duration:format.duration,sourceType:'device',sourceLabel:'On device'};
  await catalogStore.saveFile(track.recordingId,{blob:file,local:true,title:track.title,artist:track.artist});
  const catalog=await loadLocalCatalog();
  const directory={tracks:[track],albums:[]};
  await catalogStore.cacheDirectory(id,directory);
  catalog.rememberDirectory(id,directory,false);
  return track;
}
