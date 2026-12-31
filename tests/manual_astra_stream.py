"""Manual Android/WebView acceptance check using only generated 96 kb/s tones.

With ffmpeg on PATH (or set FFMPEG), run python tests/manual_astra_stream.py.
For a dedicated QA WebView use --android and adb reverse tcp:46103 tcp:46103.
Open http://127.0.0.1:46103/ in a blank QA WebView with JavaScript, DOM storage,
autoplay and the MusicyAndroid user agent. Never load this in a user profile.
"""
import argparse
import functools
import http.server
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import threading
import time
from unittest.mock import patch
from urllib.parse import urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import alpha_server
import network_usage

APP = alpha_server.ROOT / 'app'
PORT = 46103
BASE = f'http://127.0.0.1:{PORT}'
PREFIX = 'Tone' + os.urandom(3).hex()
RESULT = threading.Event()
READS = []
PAYLOADS = {}
SAMPLES = []


def generate(seconds, frequency, ext):
    codec = ['-c:a', 'opus', '-strict', '-2'] if ext == 'webm' else ['-c:a', 'aac', '-movflags', 'faststart']
    with tempfile.TemporaryDirectory() as folder:
        path = Path(folder) / ('signal.' + ext)
        signal = f'sine=frequency={frequency}:duration={seconds}'
        if seconds == 38:
            signal += ",volume=0.07:enable='gte(t,24)'"
        subprocess.run([os.getenv('FFMPEG', 'ffmpeg'), '-loglevel', 'error', '-f', 'lavfi', '-i',
                        signal, *codec, '-b:a', '96k', str(path)], check=True)
        return path.read_bytes()


class Origin(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        data = PAYLOADS[self.path[1:]]
        start, end = re.fullmatch(r'bytes=([0-9]+)-([0-9]*)', self.headers['Range']).groups()
        start = int(start)
        stop = min(len(data), int(end) + 1 if end else len(data))
        time.sleep(0.08)
        self.send_response(206)
        self.send_header('Content-Length', str(stop - start))
        self.send_header('Content-Range', f'bytes {start}-{stop - 1}/{len(data)}')
        self.end_headers()
        entry = dict(id=self.path[1:], start=start, stop=stop, sent=0)
        READS.append(entry)
        print('request', self.path, start, stop, flush=True)
        try:
            for offset in range(start, stop, 8192):
                chunk = data[offset:min(stop, offset + 8192)]
                self.wfile.write(chunk)
                entry['sent'] += len(chunk)
                time.sleep(.006)
        except ConnectionError:
            pass

    def log_message(self, *args):
        pass


class Proxy(alpha_server.Handler):
    def handle_get(self):
        path = urlsplit(self.path).path
        if path == '/':
            return self.send_data(200, self.server.page, 'text/html; charset=utf-8')
        if path == '/favicon.ico':
            return self.send_data(200, b'', 'image/x-icon')
        if path == '/scenario.js':
            return self.send_data(200, self.server.script, 'text/javascript')
        if path.endswith('.js') or path == '/api/local-network-usage' or path.startswith('/api/youtube-audio/' + PREFIX):
            return super().handle_get()
        self.send_error(404)

    def do_POST(self):
        if self.path.startswith('/api/local-seek/'):
            return super().do_POST()
        if self.path != '/sample' or not self.local_origin_allowed():
            return self.send_error(403)
        sample = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        sample.update(sent=sum(row['sent'] for row in READS), observed=network_usage.snapshot()['bytes'].get('audio', 0))
        SAMPLES.append(sample)
        print(json.dumps(sample), flush=True)
        self.send_data(200, {})
        if sample.get('done') or sample.get('error'):
            RESULT.set()


SCENARIO = """
const report = data => fetch('/sample', {method:'POST', body:JSON.stringify(data)});
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function run(durations, seek) {
  localStorage.setItem('musicy-network-mode-v1', 'normal');
  localStorage.setItem('alpha-quality', 'normal');
  localStorage.setItem('musicy-smooth-transitions', '1');
  sessionStorage.setItem('musicy-playback-diagnostics', '1');
  const {installNetworkPolicy} = await import('/network-policy.js');
  const {Playback} = await import('/playback.js');
  const {createPlaybackOutput} = await import('/smooth-playback.js');
  const {prepareRecordingCandidate} = await import('/offline-audio.js');
  const {bindNetworkUsage} = await import('/network-usage.js');
  installNetworkPolicy();
  window.dispatchEvent(new CustomEvent('musicy-native-network', {detail:{
    transport:'mobile', metered:true, saveData:false}}));
  bindNetworkUsage();
  document.querySelector('#openAnalysis').click();
  const display = () => document.querySelector('.usage-grid output').textContent;
  const main = new Audio(), spare = new Audio();
  const audio = createPlaybackOutput(main, () => spare);
  const state = {queue:[], currentIndex:-1, volume:.1, muted:false, repeatMode:'off'};
  const plays = [], events = [], overlap = {}, timings = [];
  document.addEventListener('musicy-audio-diagnostic', e => {
    if (['transition-start','transition-cancelled','transition-handoff'].includes(e.detail.stage)) events.push(e.detail);
  });
  const player = new Playback({state,audio,view:new Proxy({}, {get:()=>()=>{}}),
    persist(){}, onQueueChanged(){}, onPlayed(track){plays.push(track.id)},
    loadRecordingCandidate: prepareRecordingCandidate,
    loadTrack(track, signal, {localOnly}) {
      if (!localOnly) return {sources:[{url:'/api/youtube-audio/'+track.id.slice(3)+'?quality=normal',duration:track.duration}]};
    }});
  for (const type of ['play','playing','pause','stalled','timeupdate','seeking','seeked','waiting','canplay']) {
    audio.addEventListener(type, () => player.notifyPlaybackState(type));
  }
  audio.addEventListener('ended',()=>player.handleAudioEnded());
  const now = () => Math.round(performance.now());
  await sleep(200);
  const start = now();
  const sample = () => ({ms:now()-start,track:state.currentIndex,position:audio.currentTime,display:display()});
  const timer = setInterval(()=>report(sample()),5000);
  player.queueTrackList(durations.map((duration,i)=>({id:'yt-Synthetic0'+(i+1),title:'Signal '+i,artist:'Fixture',
    sourceType:'ytmusic',chartOrigin:{id:'fixture',index:i},duration})));
  let target, index = 0, since = 0, previous = now();
  while (now()-start < 100000 && player.snapshot.status !== 'ended') {
    await new Promise(resolve=>requestAnimationFrame(resolve));
    if (!main.paused && !spare.paused && main.volume>0 && spare.volume>0) {
      overlap[state.currentIndex] = (overlap[state.currentIndex]||0) + now()-previous;
    }
    previous = now();
    if (!seek) continue;
    if (target && !audio.seeking && audio.currentTime > target+.05 && audio.readyState>=3) {
      timings.push({target,ms:now()-since,position:audio.currentTime});
      await report(timings.at(-1));
      target = undefined;
      since = now();
      if (index===seek.length) break;
    }
    if (!target && audio.currentTime>3 && now()-since>3000) {
      since = now();
      target=seek[index++];
      player.beginSeek();
      audio.currentTime=target;
      player.notifyPlaybackState('seek');
    }
  }
  clearInterval(timer);
  document.querySelector('#refreshUsage').click();
  await sleep(250);
  await report({...sample(),done:true,status:player.snapshot.status,timings,plays,events,overlap});
  player.clearQueue();
}
"""


def run(args):
    durations = [210, 180] if args.seek else [38, 24, 12]
    targets = [150, 60, 80, 150, 60] if args.seek else None
    for i, duration in enumerate(durations, 1):
        PAYLOADS[PREFIX + str(i)] = generate(duration, 300 + 40 * i, args.ext)
    print('sizes', list(map(len, PAYLOADS.values())), flush=True)
    html = (APP / 'index.html').read_text(encoding='utf8')
    dialog = re.search(r'<dialog [^>]*id="analysisDialog".*?</dialog>', html, flags=re.S).group()
    with (http.server.ThreadingHTTPServer(('127.0.0.1', 0), Origin) as fixture,
          http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(Proxy, web_directory=APP)) as server):
        origin = f'http://127.0.0.1:{fixture.server_port}'
        server.page = ('<!doctype html><meta charset="utf-8"><button id="openAnalysis"></button>'
                       '<span id="networkBudgetNotice"></span>' + dialog + '<script type="module" src="/scenario.js"></script>').encode()
        server.script = (SCENARIO.replace('Synthetic0', PREFIX)
                         + f'run({durations},{json.dumps(targets)}).catch(e=>report({{error:String(e.stack||e)}}));').encode()

        def resolve(video, quality):
            assert quality == 'normal' and video in PAYLOADS
            return {'abr': 96, 'url': origin + '/' + video, 'ext': args.ext}

        # Only the stand-in origin is counted. App assets and dialog polling are local.
        with (patch('alpha_server.audio_format', side_effect=resolve),
              patch('network_usage.external_response', side_effect=lambda url: url.startswith(origin + '/'))):
            for service in (fixture, server):
                threading.Thread(target=service.serve_forever, daemon=True).start()
            print('ready', BASE, flush=True)
            if args.android:
                assert RESULT.wait(145)
            else:
                from playwright.sync_api import sync_playwright
                with sync_playwright() as p:
                    browser = p.chromium.launch(args=['--autoplay-policy=no-user-gesture-required'])
                    page = browser.new_page(user_agent='Test MusicyAndroid')
                    page.goto(BASE)
                    assert RESULT.wait(110)
                    browser.close()
            server.shutdown()
            fixture.shutdown()
    last = SAMPLES[-1]
    assert last.get('done'), last
    if args.seek:
        assert [entry['target'] for entry in last['timings']] == targets
        assert all(entry['ms'] < 1500 and 0.05 <= entry['position'] - entry['target'] < .5 for entry in last['timings'])
        offsets = [row['start'] for row in READS if row['id'] == PREFIX + '1']
        assert any(1600000 < start < 1900000 for start in offsets)
        assert any(580000 < start < 810000 for start in offsets)
    else:
        assert last['status'] == 'ended' and last['plays'] == ['yt-' + key for key in PAYLOADS]
        assert all(last['overlap'].get(str(i), 0) > 500 for i in range(len(durations)-1))
        if args.android:
            assert 8000 < last['overlap']['0'] < 10500 and 500 < last['overlap']['1'] < 2000
        assert len(SAMPLES) >= 12 and SAMPLES[5]['sent'] < 1_000_000
        assert last['display'] == f"{last['observed']/1e6:.2f} MB"


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--android', action='store_true')
    parser.add_argument('--seek', action='store_true')
    parser.add_argument('--ext', choices=['m4a', 'webm'], default='webm')
    run(parser.parse_args())
