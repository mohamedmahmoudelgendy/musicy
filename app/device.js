import { listeningAudio } from './listening-cache.js';
import { catalogStore } from './catalog-store.js';
import { loadLocalCatalog } from './local-catalog.js';
import { resolveRecording } from './offline-audio.js';
import { chooseRecordingAudio } from './recording-audio.js';

export async function downloadRecording(track) {
  const signal=AbortSignal.timeout(180000);
  const details=await resolveRecording(track,signal);
  if(details.blob) return;
  const probe=new Audio();
  let source;
  let duration;
  try {
    const direct = details.sources?.length === 1 && details.sources[0].url.startsWith('/api/youtube-audio/');
    source = direct ? details.sources[0] : await chooseRecordingAudio(probe, details, signal);
    duration = details.duration || source.duration || probe.duration;
  }
  finally { if(source?.objectUrl) URL.revokeObjectURL(source.objectUrl); probe.removeAttribute('src'); probe.load(); }
  const url = source.url.startsWith('/api/youtube-audio/') ? source.url : '/api/audio-file?'+new URLSearchParams({id:track.id.slice(9),url:source.url});
  const blob = await listeningAudio(url, signal);
  const localUrl=URL.createObjectURL(blob);
  try {
    await chooseRecordingAudio(probe,{duration,sources:[{url:localUrl}]},signal);
  } finally {
    probe.removeAttribute('src');
    probe.load();
    URL.revokeObjectURL(localUrl);
  }
  const catalog=await loadLocalCatalog();
  const id=catalog.recording(track.id)?.recordingId || track.recordingId || 'recording:'+track.id;
  await catalogStore.saveFile(id,{title:track.title,artist:track.artist,sourceLabel:source.label,blob,local:true});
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
