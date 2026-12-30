(async () => {
 const {createPlaybackOutput,createSmoothPlayback}=await import('/smooth-playback.js');
 const sleep=ms=>new Promise(r=>setTimeout(r,ms));
 const tracks=[{id:'qa-a',duration:20},{id:'qa-b',duration:20}];
 const sources=tracks.map((t,i)=>({label:'Jamendo',providerId:String(101+i),
 permission:'https://creativecommons.org/publicdomain/zero/1.0/',downloadable:true,
 url:'https://files.jamendo.com/qa-next-'+i+'.mp3',
 downloadUrl:'https://files.jamendo.com/download/qa-next-'+i,duration:20}));
 const urls=tracks.map((t,j)=>{
  const rate=16000,n=rate*t.duration,b=new ArrayBuffer(44+n*2),v=new DataView(b);
  const tag=(i,s)=>[...s].forEach((c,k)=>v.setUint8(i+k,c.charCodeAt(0)));
  tag(0,'RIFF');v.setUint32(4,36+n*2,true);tag(8,'WAVE');tag(12,'fmt ');
  v.setUint32(16,16,true);v.setUint16(20,1,true);v.setUint16(22,1,true);
  v.setUint32(24,rate,true);v.setUint32(28,rate*2,true);v.setUint16(32,2,true);
  v.setUint16(34,16,true);tag(36,'data');v.setUint32(40,n*2,true);
  for(let i=0;i<n;i++) {const sec=i/rate,g=Math.min(1,Math.max(0.01,(20-sec)/4));
    v.setInt16(44+2*i,Math.round(4000*g*Math.sin(2*Math.PI*(220+j*110)*sec)),true);}
  return URL.createObjectURL(new Blob([b],{type:'audio/wav'}));
 });
 const descriptor=Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype,'src');
 Object.defineProperty(HTMLMediaElement.prototype,'src',{...descriptor,set(value){
   const m=/^https:\/\/files\.jamendo\.com\/qa-next-([01])\.mp3$/.exec(value);
   if(String(value).startsWith('https:')&&!m) throw Error('Unexpected external media request');
   return descriptor.set.call(this,m?urls[Number(m[1])]:value);
 }});
 const results=[];
 try {
  for(const scenario of ['ready-mix-off','ready-mix-off','ready-mix-off']) {
   let index=0,stopped=false,metadataCalls=0,streamCalls=0,failed=0;
   const events=[],audio=createPlaybackOutput(new Audio());
   const smooth=createSmoothPlayback({audio,earlyOnline:true,adaptiveOnline:true,
    settings:()=>({volume:0.2,muted:false}), getNext:()=>index===0?tracks[1]:undefined,
    getCurrent:()=>tracks[index],getCurrentSource:()=>sources[index],
    getNextIdentity:()=>index===0?'next':undefined,canPrepare:()=>true,canMix:()=>false,
    onlineAllowed:()=>scenario!=='network-blocked',isChart:()=>scenario==='chart-metadata-only',
    loadLocal:async()=>undefined,loadRecordingCandidate:async()=>{metadataCalls++;return {id:'qa-candidate'};},
    loadOnline:async()=>{streamCalls++;return sources[1];},
    diagnostics:()=>({record:(event,fields)=>events.push({event,...fields})}),
    onHandoff:()=>{index++}});
   const frame=()=>{if(!stopped){smooth.tick();requestAnimationFrame(frame)}};
   audio.src=urls[0];await audio.play();requestAnimationFrame(frame);
   await sleep(3800);
   const prepared=Boolean(smooth.nextCandidate(tracks[1]));
   const ready=events.some(e=>e.event==='transition-ready');
   let clickMs=null,handled=false,clockAdvanced=false,firstSignalMs=null,captureError=null;
   if(scenario==='ready-mix-off') {

    let ctx,stream,analyser,samples;
    try {
      const el=audio.standby();
      if(typeof el.captureStream!=='function') throw Error('capture-unsupported');
      stream=el.captureStream();ctx=new AudioContext();
      const src=ctx.createMediaStreamSource(stream);analyser=ctx.createAnalyser();
      analyser.fftSize=256;src.connect(analyser);samples=new Float32Array(256);await ctx.resume();
    } catch(e) { captureError=String(e); }
    const click=performance.now();

    handled=smooth.playPrepared(tracks[1],()=>failed++);
    for(let i=0;i<100 && !index;i++) await sleep(20);

    clickMs=Math.round(performance.now()-click);
    if(analyser) for(let i=0;i<100;i++){
      analyser.getFloatTimeDomainData(samples);
      if(samples.some(x=>Math.abs(x)>0.001)){firstSignalMs=Math.round(performance.now()-click);break;}
      await sleep(10);
    }
    stream?.getTracks().forEach(t=>t.stop());if(ctx)await ctx.close().catch(()=>{});

    const at=audio.currentTime;await sleep(200);clockAdvanced=audio.currentTime>at;
   }
   results.push({scenario,metadataCalls,streamCalls,prepared,ready,handled,index,failed,clickMs,firstSignalMs,captureError,clockAdvanced,
     events:events.map(e=>e.event)});
   stopped=true;smooth.cancel();audio.pause();audio.removeAttribute('src');audio.load();
  }
 } finally {
  Object.defineProperty(HTMLMediaElement.prototype,'src',descriptor);
  urls.forEach(URL.revokeObjectURL);
 }
 return results;
})()
