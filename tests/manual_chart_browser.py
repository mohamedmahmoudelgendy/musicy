# Local-only fixture for real chart controls and imported non-musical silent WAVs.
# Run with local Playwright Chromium installed: python tests/manual_chart_browser.py
from pathlib import Path
from urllib.parse import urlsplit, unquote, parse_qs
from io import BytesIO
import json
import re
from statistics import median
import wave
import mimetypes
from playwright.sync_api import sync_playwright

APP=Path(__file__).resolve().parents[1]/'app'
fixture='''
import { persist, state } from './app-state.js';
import { els } from './app-dom.js';
import { importFile, editImportedTrack } from './device.js';
import { catalogStore } from './catalog-store.js';
import { chartRecordingMetadata } from './recording-metadata.js';
function silentWav(title,seconds) {
  const rate=8000;
  const size=seconds*rate*2;
  const bytes=new ArrayBuffer(44+size);
  const dv=new DataView(bytes);
  const tag=(offset,text)=>[...text].forEach((ch,i)=>dv.setUint8(offset+i,ch.charCodeAt(0)));
  tag(0,'RIFF');dv.setUint32(4,36+size,true);tag(8,'WAVE');
  tag(12,'fmt ');dv.setUint32(16,16,true);dv.setUint16(20,1,true);dv.setUint16(22,1,true);
  dv.setUint32(24,rate,true);dv.setUint32(28,rate*2,true);dv.setUint16(32,2,true);dv.setUint16(34,16,true);
  tag(36,'data');dv.setUint32(40,size,true);
  return new File([bytes],title+'.wav',{type:'audio/wav'});
}
const online = new URLSearchParams(location.search).has('online');
const titles=['Fixture Alpha','Fixture Beta'];
if (!online) {
for (let i=0;i<titles.length;i++){
  const imported=await importFile(silentWav(titles[i],15+i));
  await editImportedTrack(imported.id,{title:titles[i],artist:'Fixture Artist',album:''});
}
const metadata=[titles[0],titles[1],titles[0],'Fixture Absent'].map(title=>({
  title,artist:'Fixture Artist',sourceLabel:'Mock source'
}));
localStorage.setItem('musicy-chart-metadata-v2',JSON.stringify({
  explore:{data:{trending:metadata,releases:[]},updatedAt:Date.now()}
}));
}
const files=[];
const fixture={files,state,persist,catalogStore,chartRecordingMetadata,audio:els.audioEl};
const readFile=catalogStore.file.bind(catalogStore);
catalogStore.file=id=>{
  files.push(id);
  if (!fixture.deferFile) return readFile(id);
  fixture.deferFile=false;
  return new Promise(resolve=>{ fixture.releaseFile=()=>resolve(readFile(id)); });
};
const snapshots=[];
document.addEventListener('musicy-playback-state', event=>snapshots.push(event.detail));
const diagnostics=[];
document.addEventListener('musicy-audio-diagnostic', event=>diagnostics.push(event.detail));
await import('./app.js');
fixture.snapshots=snapshots;
fixture.diagnostics=diagnostics;
window.fixture=fixture;
'''
html=(APP/'index.html').read_text(encoding='utf-8').replace('<script type="module" src="./app.js"></script>','<script type="module">'+fixture+'</script>')
assert 'window.fixture' in html
with sync_playwright() as p:
    browser=p.chromium.launch(headless=True)
    context=browser.new_context(viewport={'width':390,'height':750},is_mobile=True,has_touch=True,service_workers='block')
    # localhost is a trustworthy secure context for WebCrypto; all HTTP is intercepted locally.
    context.add_init_script("localStorage.setItem('musicy-network-mode-v1','offline');")
    page=context.new_page()
    errors=[];requests=[]
    online=False
    catalog=json.loads((APP.parent/'tests/fixtures/chart_metadata.json').read_text(encoding='utf-8'))
    direct=catalog['catalogTrack']
    legacy=catalog['legacyTrack']
    legacy_id='Fixture0002'
    data=BytesIO()
    with wave.open(data, 'wb') as tone:
        tone.setparams((1, 2, 8000, 0, 'NONE', 'not compressed'))
        tone.writeframes(bytes(240000))
    silent=data.getvalue()
    page.on('pageerror',lambda error:errors.append(str(error)))
    def handle(route):
        url=urlsplit(route.request.url);requests.append(route.request.url)
        if url.scheme!='http' or url.netloc!='localhost':
            route.abort();return
        if url.path=='/':route.fulfill(status=200,body=html,content_type='text/html');return
        if online and url.path.startswith('/api/'):
            if url.path=='/api/global/explore':
                route.fulfill(json={'trending': [direct, legacy], 'releases': []})
            elif url.path=='/api/global/browse':
                route.fulfill(json={'playlists': []})
            elif url.path=='/api/global/search':
                phrase = parse_qs(url.query).get('q', [''])[0]
                row = {**legacy, 'videoId': legacy_id} if phrase == legacy['artist']+' '+legacy['title'] else direct
                route.fulfill(json={'songs': {'tracks': [row]}, 'artists': [], 'albums': []})
            elif url.path=='/api/albumaty/search':
                route.fulfill(json={'tracks': []})
            elif url.path in ('/api/youtube-audio/'+direct['videoId'], '/api/youtube-audio/'+legacy_id):
                span = re.fullmatch(r'bytes=(\d+)-(\d*)', route.request.headers.get('range', ''))
                if not span:
                    route.fulfill(status=200, body=silent, content_type='audio/wav', headers={'Accept-Ranges': 'bytes'})
                else:
                    start, stop = span.groups()
                    start = int(start)
                    stop = min(int(stop) if stop else len(silent)-1, len(silent)-1)
                    if start > stop:
                        route.fulfill(status=416, headers={'Content-Range': f'bytes */{len(silent)}'})
                    else:
                        route.fulfill(status=206, body=silent[start:stop+1], content_type='audio/wav',
                                      headers={'Accept-Ranges': 'bytes', 'Content-Range': f'bytes {start}-{stop}/{len(silent)}'})
            else:
                route.abort()
            return
        target=(APP/unquote(url.path).lstrip('/')).resolve()
        if APP not in target.parents or not target.is_file():route.abort();return
        mime='text/javascript' if target.suffix=='.js' else 'application/wasm' if target.suffix=='.wasm' else mimetypes.guess_type(str(target))[0] or 'application/octet-stream'
        route.fulfill(status=200,path=str(target),content_type=mime)
    page.route('**/*',handle)
    page.goto('http://localhost/')
    try:
        page.wait_for_function('window.fixture !== undefined',timeout=30000)
    except Exception:
        print('Browser errors:',errors);print('Last routes:',requests[-20:]);raise
    page.locator('button[data-chart-id="trending-now"]').click()
    rows=page.locator('#chartRows .chart-metadata-row')
    assert rows.count()==4
    assert page.locator('#chartPlayAll').is_enabled()
    assert rows.nth(3).locator('.track-more-btn').is_visible()
    def queue():
        return page.evaluate('fixture.state.queue.map(track => track.title)')

    def playing(index):
        page.wait_for_function("""index => fixture.snapshots.at(-1)?.playing &&
            fixture.snapshots.at(-1).chartOrigin?.index === index""", arg=index)

    titles=['Fixture Alpha','Fixture Beta','Fixture Alpha','Fixture Absent']
    assert page.evaluate('fixture.files.length') == 0
    page.locator('#chartAddAll').click()
    assert queue() == titles
    assert page.evaluate('fixture.files.length') == 0

    page.locator('#chartPlayAll').click()
    playing(0)
    assert queue() == titles
    assert page.evaluate('fixture.files.length') == 1

    rows.nth(2).locator('[data-chart-play]').click()
    playing(2)
    assert rows.nth(0).get_attribute('aria-current') is None
    assert rows.nth(2).get_attribute('aria-current') == 'true'
    assert page.evaluate('fixture.files.length') == 2
    assert page.evaluate('fixture.files[0] === fixture.files[1]')
    assert page.locator('#playPauseBtn').get_attribute('aria-label') == 'Pause'

    page.locator('#mobilePlayerOpenBtn').click()
    page.locator('#playPauseBtn').click()
    page.wait_for_function("fixture.snapshots.at(-1)?.status === 'paused'")
    assert page.locator('#playPauseBtn').get_attribute('aria-label') == 'Play'
    seek=page.locator('#seekSlider')
    seek.focus()
    seek.press('End')
    seek.press('ArrowLeft')
    page.wait_for_function('fixture.audio.currentTime > 14')
    assert page.locator('#currentTimeLabel').inner_text() == '0:14'
    page.locator('#mobilePlayerCloseBtn').click()
    assert '0:14 / 0:15' in rows.nth(2).locator('.playback-row-status').inner_text()
    assert page.evaluate('document.getElementById("mobilePlayerProgress").value > 0.9')
    selected_uid=page.evaluate('fixture.snapshots.at(-1).uid')
    assert page.locator(f'[data-queue-uid="{selected_uid}"][aria-current="true"]').count() == 2

    page.locator('#mobilePlayerOpenBtn').click()
    page.locator('#nextBtn').click()
    page.wait_for_function("fixture.snapshots.at(-1)?.status === 'failed'")
    page.locator('#mobilePlayerCloseBtn').click()
    assert rows.nth(2).get_attribute('aria-current') is None
    assert rows.nth(3).get_attribute('aria-current') == 'true'
    assert 'Recording unavailable in Musicy' in rows.nth(3).locator('.chart-row-status').inner_text()
    assert page.locator('#currentTimeLabel').inner_text() == '0:00'
    assert page.evaluate('fixture.files.length') == 2
    assert queue() == titles
    page.evaluate('fixture.deferFile=true')
    rows.nth(1).locator('[data-chart-play]').click()
    page.wait_for_function("fixture.snapshots.at(-1)?.loading && typeof fixture.releaseFile === 'function'")
    page.locator('#chartCancel').click()
    page.evaluate('fixture.releaseFile()')
    page.wait_for_function("fixture.snapshots.at(-1)?.status === 'paused'")
    assert page.evaluate('!fixture.audio.src')
    assert 'Chart action cancelled' in page.locator('#chartActionStatus').inner_text()

    page.evaluate("""fixture.persist(undefined, {
        likedTracks: [fixture.state.queue[0]],
        playlists: [{id: 'fixture-playlist', name: 'Fixture playlist', tracks: [fixture.state.queue[0]]}]
    }); fixture.deferFile=true; fixture.releaseFile=undefined""")
    rows.nth(1).locator('[data-chart-play]').click()
    page.wait_for_function("fixture.snapshots.at(-1)?.loading && typeof fixture.releaseFile === 'function'")
    page.locator('#mobNavQueue').click()
    dialogs=[]
    page.on('dialog', lambda dialog: (dialogs.append(dialog.type), dialog.dismiss()))
    page.locator('#mobileClearBtn').click()
    page.evaluate('fixture.releaseFile()')
    assert page.get_by_role('status').get_by_text('Queue cleared.', exact=True).is_visible()
    assert page.locator('#mobileClearBtn').is_disabled()
    assert page.locator('#clearQueueBtn').is_disabled()
    assert page.evaluate("""!fixture.audio.src && fixture.audio.paused && fixture.state.queue.length === 0 &&
        fixture.state.likedTracks.length === 1 && fixture.state.playlists.length === 1""")
    assert page.evaluate('async () => (await fixture.catalogStore.deviceLibrary()).tracks.length') == 2
    assert not dialogs

    page.locator('#mobNavSearch').click()
    search=page.locator('#searchInput')
    history="JSON.parse(localStorage.getItem('musicy-recent-searches') || '[]')"
    search.fill('بحث تجريبي')
    assert page.evaluate(history)==[]
    search.press('Enter')
    assert [entry['label'] for entry in page.evaluate(history)]==['بحث تجريبي']
    search.fill('')
    assert page.locator('#mobileRecentSearches .mobile-history-row').count()==1
    page.locator('#mobNavHome').click()
    page.locator('#openSettings').click()
    page.locator('#cacheSettings summary').click()
    page.get_by_role('button',name='Remove بحث تجريبي',exact=False).click()
    page.wait_for_function(history+'.length === 0')
    page.get_by_role('button',name='Close settings').click()
    page.locator('#mobNavSearch').click()
    assert page.locator('#mobileRecentSearches .mobile-history-row').count()==0

    assert not errors, errors
    assert all(urlsplit(url).netloc=='localhost' and not urlsplit(url).path.startswith('/api/') for url in requests),requests
    print('PASS real app: local-only audio, duplicate occurrence, pause and seek, queue indicators, next failure and zero provider requests.')
    context.close()

    online=True
    requests.clear()
    errors.clear()
    context=browser.new_context(viewport={'width':390,'height':750},is_mobile=True,has_touch=True,service_workers='block')
    context.add_init_script("localStorage.setItem('musicy-network-mode-v1','normal');")
    context.route('**/*',handle)
    page=context.new_page()
    page.on('pageerror',lambda error:errors.append(str(error)))
    page.goto('http://localhost/?online')
    page.locator('button[data-chart-id="trending-now"]').click()
    rows=page.locator('#chartRows .chart-metadata-row')
    rows.nth(1).wait_for()
    assert not any('/api/youtube-audio/' in url or '/api/global/search?' in url for url in requests)
    rows.nth(0).locator('[data-chart-play]').click()
    playing(0)
    assert page.evaluate('fixture.audio.src').endswith('/api/youtube-audio/'+direct['videoId']+'?quality=normal')
    assert page.evaluate('fixture.state.queue[0].recordingId')==direct['recordingId']
    assert not any('/api/global/search?' in url for url in requests)
    rows.nth(1).locator('[data-chart-play]').click()
    playing(1)
    assert page.evaluate('fixture.audio.src').endswith('/api/youtube-audio/'+legacy_id+'?quality=normal')
    assert sum('/api/global/search?' in url for url in requests)==1
    assert page.evaluate(history)==[]

    # Select the same recording from Search and then Trending before closing.
    page.locator('#mobNavSearch').click()
    page.locator('#searchInput').fill(direct['title'])
    page.locator('#searchInput').press('Enter')
    page.get_by_role('button', name='Play '+direct['title'], exact=True).first.click()
    page.wait_for_function("fixture.snapshots.at(-1)?.playing && fixture.snapshots.at(-1)?.id === 'yt-Fixture0001'")
    assert page.evaluate('fixture.audio.src').endswith('/api/youtube-audio/'+direct['videoId']+'?quality=normal')
    page.locator('#mobilePlayerCloseBtn').click()
    page.locator('#mobNavHome').click()
    page.locator('button[data-chart-id="trending-now"]').click()
    page.locator('#chartPlayAll').click()
    playing(0)
    page.evaluate('fixture.audio.currentTime = 2')
    page.wait_for_function('!fixture.audio.seeking && fixture.audio.currentTime >= 2', timeout=5000)
    page.evaluate('fixture.persist()')
    chart_cache = page.evaluate("localStorage.getItem('musicy-chart-metadata-v2')")
    assert chart_cache
    selection = page.evaluate('fixture.state.queue[fixture.state.currentIndex]')
    assert page.evaluate('track => fixture.chartRecordingMetadata(track).videoId', selection) == direct['videoId']
    context.add_init_script("sessionStorage.setItem('musicy-playback-diagnostics','1');")
    times = {'cold': [], 'warm': []}
    for cycle in range(10):
        cold = cycle % 2 == 0
        if cold:
            page.evaluate("localStorage.removeItem('musicy-chart-metadata-v2')")
        else:
            page.evaluate("cache => localStorage.setItem('musicy-chart-metadata-v2', cache)", chart_cache)
        page.close()
        page = context.new_page()
        page.on('pageerror',lambda error:errors.append(str(error)))
        page.goto('http://localhost/?online')
        page.wait_for_function('window.fixture?.state.currentIndex >= 0')
        restored = page.evaluate('fixture.state.queue[fixture.state.currentIndex]')
        for key in ('id', 'uid', 'recordingId', 'sourceType', 'chartOrigin'):
            assert restored[key] == selection[key]
        assert page.evaluate('track => fixture.chartRecordingMetadata(track).videoId', restored) == direct['videoId']
        assert page.evaluate('fixture.snapshots.at(-1)?.position >= 2 && !fixture.audio.src')
        if cycle in (0, 1):
            body = '' if cycle == 0 else 'RIFF truncated fixture'
            page.evaluate('''([id, body]) => fixture.catalogStore.cacheFile(id, {
                title: 'Fixture', local: true, blob: new Blob([body], {type:'audio/wav'})
            })''', [selection['recordingId'], body])
        page.locator('#mobNavQueue').click()
        page.locator('#mobileQueueList [data-queue-play]').click()
        playing(0)
        assert page.evaluate('fixture.audio.currentTime >= 2')
        samples = page.evaluate('fixture.diagnostics')
        times['cold' if cold else 'warm'].append(next(event['elapsedMs'] for event in samples if event['stage']=='playing'))
        assert all(set(event) <= {'id', 'stage', 'elapsedMs', 'kind', 'code', 'phase', 'denied', 'timedOut', 'status'} for event in samples)
        assert len({event['id'] for event in samples}) == 1
        assert any(parse_qs(urlsplit(url).query).get('attempt') == [samples[0]['id']] for url in requests)
        if cycle == 1:
            assert any(event.get('kind') == 'temporary' for event in samples)
            assert any(event['stage'] == 'retry' for event in samples)
        if cycle in (0, 1):
            page.evaluate('id => fixture.catalogStore.removeTemporaryAudio(id)', selection['recordingId'])
    print('PASS Chromium chart reopen 10/10, audio startup median/max ms:',
          {temperature: (median(samples), max(samples)) for temperature, samples in times.items()})

    page.locator('#mobileClearBtn').click()
    assert page.get_by_role('status').get_by_text('Queue cleared.', exact=True).is_visible()
    assert page.evaluate('fixture.audio.paused && !fixture.audio.src')
    page.reload()
    page.wait_for_function('window.fixture !== undefined')
    assert page.evaluate('fixture.state.queue.length === 0 && fixture.state.currentIndex === -1')

    page.set_viewport_size({'width':1280,'height':850})
    page.locator('button[data-chart-id="trending-now"]').click()
    page.locator('#chartRows [data-chart-play]').first.click()
    playing(0)
    page.locator('#playPauseBtn').click()
    page.wait_for_function("fixture.snapshots.at(-1)?.status === 'paused'")
    page.locator('#clearQueueBtn').click()
    assert page.get_by_role('status').get_by_text('Queue cleared.', exact=True).is_visible()
    assert page.locator('#clearQueueBtn').is_disabled()
    assert page.evaluate('fixture.state.queue.length === 0 && fixture.audio.paused && !fixture.audio.src')

    assert not errors, errors
    assert all(urlsplit(url).netloc=='localhost' for url in requests),requests
    print('PASS real app: mocked Trending and Search playback, legacy lookup, cold and warm reopen, and queue clearing while loading, playing and paused.')
    browser.close()
