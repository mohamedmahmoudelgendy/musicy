"""Headless Chromium regression for Android's playback path. All requests intercepted.
Run locally with Playwright installed: py -3.13 tests/manual_astra_playback.py
"""
from io import BytesIO
import json
import math
from pathlib import Path
import struct
from urllib.parse import urlsplit
import wave
from playwright.sync_api import sync_playwright

APP = Path(__file__).resolve().parents[1] / "app"
ORIGIN = "http://127.0.0.1:41735"


def tone(frequency, seconds):
    rate = 16000
    data = BytesIO()
    with wave.open(data, "wb") as output:
        output.setparams((1, 2, rate, 0, "NONE", "not compressed"))
        output.writeframes(b"".join(struct.pack("<h", int(
            (5200 if frequency == 320 and i < (seconds - 5) * rate else 650)
            * math.sin(i * 2 * math.pi * frequency / rate))) for i in range(rate * seconds)))
    return data.getvalue()


audio_files = {"/api/youtube-audio/Synthetic01": tone(320, 11),
               "/api/youtube-audio/Synthetic02": tone(500, 11)}
script = """
async ({smooth, manual, local, cellular = false}) => {
  localStorage.setItem('musicy-network-mode-v1', 'normal');
  localStorage.setItem('musicy-smooth-transitions', smooth ? '1' : '0');
  sessionStorage.setItem('musicy-playback-diagnostics', '1');
  const {installNetworkPolicy} = await import('/network-policy.js');
  const {Playback} = await import('/playback.js');
  const {createPlaybackOutput} = await import('/smooth-playback.js');
  const {prepareRecordingCandidate, resolveTransitionStream} = await import('/offline-audio.js');
  installNetworkPolicy();
  window.dispatchEvent(new CustomEvent('musicy-native-network', {detail: {
    transport: cellular ? 'mobile' : 'wifi', metered: cellular, saveData: false}}));
  const diagnostics = [], plays = [], levels = [];
  let trigger, promoted, firstSignal, coldStarts = 0;
  document.addEventListener('musicy-audio-diagnostic', event => diagnostics.push(event.detail));
  const main = new Audio(), spare = new Audio();
  const context = new AudioContext(), meter = context.createAnalyser();
  meter.fftSize = 256;
  const samples = new Float32Array(meter.fftSize);
  let stream;
  function attachMeter() {
    stream = spare.captureStream();
    context.createMediaStreamSource(stream).connect(meter);
  }
  // The silent intro probe starts and stops a separate capture. Measure
  // the actual overlap only after playback has restarted with positive gain.
  if (!smooth) spare.addEventListener('canplay', attachMeter, {once:true});
  await context.resume();
  const file = local && await (await fetch('/fixture.wav')).blob();
  const audio = createPlaybackOutput(main, () => spare);
  const state = {queue: [], currentIndex: -1, volume: 0.15, muted: false, repeatMode: 'off'};
  const player = new Playback({state, audio, view: new Proxy({}, {get: () => () => {}}),
    persist() {}, onQueueChanged() {}, onPlayed(track) {
      plays.push(track.id);
      if (plays.length === 2) promoted = performance.now();
    },
    loadRecordingCandidate: prepareRecordingCandidate, loadTransitionStream: resolveTransitionStream,
    loadTrack(track, signal, {localOnly}) {
      if (localOnly) return local ? {blob: file, local: true} : undefined;
      coldStarts++;
      return {sources: [{url: '/api/youtube-audio/' + track.id.slice(3) + '?quality=normal', duration: 11}]};
    }
  });
  for (const type of ['pause','stalled','timeupdate','seeking','waiting']) {
    audio.addEventListener(type, () => player.notifyPlaybackState(type));
  }
  audio.addEventListener('ended', () => {
    trigger ??= performance.now();
    player.handleAudioEnded();
  });
  player.queueTrackList([1,2].map(i => ({
    id: (local && i === 2 ? 'device-' : 'yt-') + 'Synthetic0' + i,
    artist: 'Synthetic', title: 'Signal ' + i, sourceType: local && i === 2 ? 'device' : 'ytmusic',
    chartOrigin: {id: 'fixture', index: i}, duration: 11
  })));
  const start = performance.now();
  while (performance.now() - start < 16000 && !(promoted && firstSignal && audio.currentTime > .25)) {
    await new Promise(resolve => requestAnimationFrame(resolve));
    if (!firstSignal && !spare.paused && spare.volume > 0) {
      if (!stream) attachMeter();
      meter.getFloatTimeDomainData(samples);
      if (samples.some(value => Math.abs(value) > .001)) firstSignal = performance.now();
    }
    if (!main.paused && !spare.paused && main.volume > 0 && spare.volume > 0) {
      levels.push([main.volume, spare.volume]);
    }
    if (manual && !trigger && main.currentTime > 3) {
      trigger = performance.now();
      player.playNext();
    }
  }
  const result = {smooth, manual, local, cellular, coldStarts, plays,
    signalMs: firstSignal && trigger && Math.round(firstSignal - trigger),
    signalBeforePromotionMs: firstSignal && promoted && Math.round(promoted - firstSignal),
    handoffMs: promoted && trigger && Math.round(promoted - trigger),
    overlapFrames: levels.length, advanced: audio.currentTime > .2 && player.snapshot.playing,
    diagnostics: diagnostics.filter(e => e.stage.startsWith('transition-'))};
  stream?.getTracks().forEach(track => track.stop());
  await context.close();
  player.clearQueue();
  return result;
}
"""


def run_scenario(browser, smooth, manual, local=False, cellular=False):
    blocked = []
    requested = []
    context = browser.new_context(user_agent="Synthetic MusicyAndroid", service_workers="block")

    def respond(route):
        request = route.request
        path = urlsplit(request.url).path
        if request.url.startswith(ORIGIN + "/"):
            if path == "/":
                return route.fulfill(content_type="text/html", body="<!doctype html><title>Synthetic</title>")
            if path == "/fixture.wav" and local:
                return route.fulfill(content_type="audio/wav", body=audio_files["/api/youtube-audio/Synthetic02"])
            if path.endswith(".js") and (APP / path[1:]).is_file():
                return route.fulfill(content_type="text/javascript", path=APP / path[1:])
            if path in audio_files:
                body = audio_files[path]
                start = int(request.headers.get("range", "bytes=0-")[6:].split("-")[0])
                # Metadata preload may resume via a nonzero byte range.
                # Count initial loads, not valid continuations of that load.
                if start == 0:
                    requested.append(path)
                return route.fulfill(status=206, content_type="audio/wav", body=body[start:], headers={
                    "Accept-Ranges": "bytes", "Content-Range": f"bytes {start}-{len(body)-1}/{len(body)}"})
        blocked.append(path)
        return route.abort()

    context.route("**/*", respond)
    page = context.new_page()
    page.goto(ORIGIN + "/")
    result = page.evaluate(script, {"smooth": smooth, "manual": manual, "local": local, "cellular": cellular})
    context.close()
    print(json.dumps(result), flush=True)
    assert not blocked, blocked
    assert requested.count("/api/youtube-audio/Synthetic02") == (0 if local else 1), requested
    assert result["coldStarts"] == 1 and result["advanced"]
    assert result["plays"] == ["yt-Synthetic01", "device-Synthetic02" if local else "yt-Synthetic02"]
    assert bool(result["overlapFrames"]) == smooth
    if not smooth or manual:
        assert result["handoffMs"] < 1000
        assert result["signalMs"] < 1000
    else:
        assert 1500 < result["signalBeforePromotionMs"] < 2400, result


if __name__ == "__main__":
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(args=["--autoplay-policy=no-user-gesture-required"])
        for scenario in [(False, True), (True, True), (True, False), (False, False), (True, False, True),
                         (False, True, False, True), (True, False, False, True)]:
            run_scenario(browser, *scenario)
        browser.close()
