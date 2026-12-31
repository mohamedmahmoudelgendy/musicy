"""Run against a foreground Musicy QA WebView forwarded to localhost:9223.

Requires websocket-client and the Playwright fixture's Python dependencies.
Each case has isolated settings, synthetic WAVs and a separate player. The
network transport is simulated, so these timings do not include provider delay.
"""
import json
import urllib.request

import websocket
from manual_astra_playback import script

setup="""
const mockStore=()=>{
 const values=new Map();
 return {getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value),removeItem:key=>values.delete(key)};
};
for(const storage of ['localStorage','sessionStorage']) Object.defineProperty(window,storage,{value:mockStore()});
Object.defineProperty(window,'MusicyLocalPlayback',{value:undefined});
const urls=[320,500].map(freq=>{
 const rate=16000,n=rate*11,b=new ArrayBuffer(44+n*2),v=new DataView(b);
 const tag=(i,s)=>[...s].forEach((c,k)=>v.setUint8(i+k,c.charCodeAt(0)));
 tag(0,'RIFF');v.setUint32(4,36+n*2,true);tag(8,'WAVE');tag(12,'fmt ');v.setUint32(16,16,true);
 v.setUint16(20,1,true);v.setUint16(22,1,true);v.setUint32(24,rate,true);v.setUint32(28,rate*2,true);
 v.setUint16(32,2,true);v.setUint16(34,16,true);tag(36,'data');v.setUint32(40,n*2,true);
 for(let i=0;i<n;i++) v.setInt16(44+2*i,Math.round((freq===320&&i<rate*6?5200:650)*Math.sin(2*Math.PI*freq*i/rate)),true);
 return URL.createObjectURL(new Blob([b],{type:'audio/wav'}));
});
const descriptor=Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype,'src'), requests=[];
Object.defineProperty(HTMLMediaElement.prototype,'src',{...descriptor,set(value){
 const j=['/api/youtube-audio/Synthetic01?quality=normal','/api/youtube-audio/Synthetic02?quality=normal'].indexOf(value);
 if(j<0 && !String(value).startsWith('blob:')) throw Error('unexpected media');
 requests.push(j);
 return descriptor.set.call(this,j>=0?urls[j]:value);
}});
const nativeFetch = window.fetch.bind(window);
window.fetch = async path=> {
 if(path==='/fixture.wav') return await nativeFetch(urls[1]);
 throw Error('No remote requests permitted');
};
"""


def run():
    with urllib.request.urlopen('http://127.0.0.1:9223/json/list', timeout=5) as response:
        target, = [item for item in json.load(response)
                   if item['url'].startswith('http://127.0.0.1:41735/?androidVersionCode=')]
    ws = websocket.create_connection(target['webSocketDebuggerUrl'], suppress_origin=True, timeout=35)
    sequence = 0

    def send(method, **params):
        nonlocal sequence
        sequence += 1
        ws.send(json.dumps(dict(id=sequence, method=method, params=params)))
        while True:
            data = json.loads(ws.recv())
            if data.get('id') == sequence:
                if data.get('error'):
                    raise ValueError(data['error'])
                return data['result']

    def evaluate(expression):
        frame = send('Page.getFrameTree')['frameTree']['frame']['id']
        context = send('Page.createIsolatedWorld', frameId=frame, worldName='MusicyTest' + str(sequence))
        reply = send('Runtime.evaluate', expression=expression, contextId=context['executionContextId'],
                     awaitPromise=True, returnByValue=True, userGesture=True)
        if reply.get('exceptionDetails'):
            raise ValueError(reply['exceptionDetails'])
        return reply['result'].get('value')

    try:
        assert evaluate("navigator.userAgent.includes('MusicyAndroid') && !document.hidden")
        send('Network.enable')
        send('Network.setBlockedURLs', urls=['*Synthetic01*', '*Synthetic02*'])
        for smooth, manual, local in [(False, True, False), (True, True, False), (True, False, False),
                                      (False, False, False), (True, False, True)]:
            params = json.dumps(dict(smooth=smooth, manual=manual, local=local))
            result = evaluate('(async()=>{' + setup + 'try{return {requests, ... await (' + script + ')('
                              + params + ')};} finally {urls.forEach(u=>URL.revokeObjectURL(u))}})()')
            print(json.dumps(result), flush=True)
            assert result['coldStarts'] == 1 and result['advanced']
            assert result['requests'] == [0, -1 if local else 1]
            assert len(result['plays']) == 2
            assert bool(result['overlapFrames']) == smooth
            if not smooth or manual:
                assert 0 <= result['signalMs'] < 1000
            else:
                assert result['signalBeforePromotionMs'] > 0
    finally:
        send('Network.setBlockedURLs', urls=[])
        ws.close()


if __name__ == '__main__':
    run()
