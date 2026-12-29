# Local, mock-only Playwright acceptance test. Run: python tests/manual_track_menu_browser.py
from pathlib import Path
from urllib.parse import urlsplit, unquote
import mimetypes
from playwright.sync_api import sync_playwright

APP = Path(__file__).resolve().parents[1] / 'app'
fixture = '''
import { createTrackContextMenu } from './track-context-menu.js';
import { createTrackViews } from './track-views.js';
import { renderQueues } from './queue-view.js';
import { renderMobileHome } from './mobile-home.js';
import { state } from './app-state.js';
import { els } from './app-dom.js';
const calls = [];
const player = {
  isLoading: false, shuffleActive: false, nextTrackIndex: () => -1,
  get snapshot() { return { uid: state.queue[state.currentIndex]?.uid, playing: false }; },
  playTrackImmediately: track => calls.push(['play',track.id]),
  enqueueTrack: (track,flag) => calls.push(['queue',track.id,flag]),
  enqueueNext: track => calls.push(['next',track.id]),
  loadAndPlayIndex: (index,flag) => calls.push(['queue-play',index,flag]),
  removeQueueItem: index => calls.push(['remove',index]),
  moveQueueItem: (a,b) => calls.push(['move',a,b]),
  togglePlayPause: () => calls.push(['toggle'])
};
const track = {id:'device-fixture',recordingId:'recording:device-fixture',sourceType:'device',sourceLabel:'On device',title:'Fixture audio',artist:'Fixture artist',duration:3};
const toggleLike = item => calls.push(['like',item.id]);
const openPlaylistPicker = item => calls.push(['playlist',item.id]);
const menu = createTrackContextMenu({player,toggleLike,openPlaylistPicker});
const views = createTrackViews({player,toggleLike,openPlaylistPicker,trackContextMenu:menu});
const host = document.createElement('div');
host.id='fixture-host';host.style.cssText='position:fixed;top:8px;left:8px;right:8px;z-index:20;max-height:calc(100vh - 16px);overflow:auto;background:var(--bg-root)';
document.body.append(host);
const row = views.buildTrackRow(track,{onRemoveFromContext:()=>calls.push(['playlist-remove'])});
row.id='fixture-row'; host.append(row);
const custom = menu.customMoreButton('Chart fixture', [{glyph:'play',label:'Play now',action:async()=>calls.push(['chart'])}]);
custom.id='chart-more';host.append(custom);
state.queue=[{...track,uid:'a'}, {...track,uid:'b'},{...track,uid:'c'}];state.currentIndex=0;
renderQueues(player,menu);
els.mobileQueueList.id='fixture-queue';host.append(els.mobileQueueList);
state.recentTracks=[track];state.playlists=[];state.likedTracks=[];
const mobile = document.createElement('div');mobile.className='mobile-home-tiles';mobile.id='fixture-mobile';
renderMobileHome(mobile,state,()=>{},item=>calls.push(['mobile-play',item.id]),menu);host.append(mobile);
window.fixture={calls,state};
'''
html = (APP / 'index.html').read_text(encoding='utf-8').replace(
    '<script type="module" src="./app.js"></script>', '<script type="module">' + fixture + '</script>'
)
assert 'window.fixture' in html
with sync_playwright() as playwright:
    browser=playwright.chromium.launch(headless=True)
    context=browser.new_context(viewport={'width':320,'height':580}, is_mobile=True, has_touch=True, service_workers='block')
    page=context.new_page()
    errors=[]
    requests=[]
    page.on('pageerror',lambda e:errors.append(str(e)))
    def route_local(route):
        url=urlsplit(route.request.url)
        requests.append(route.request.url)
        if url.scheme!='http' or url.netloc!='musicy.test':
            route.abort(); return
        if url.path=='/':
            route.fulfill(status=200,body=html,content_type='text/html'); return
        target=(APP/unquote(url.path).lstrip('/')).resolve()
        if APP not in target.parents or not target.is_file():
            route.abort(); return
        content='text/javascript' if target.suffix=='.js' else mimetypes.guess_type(str(target))[0] or 'application/octet-stream'
        route.fulfill(status=200,path=str(target),content_type=content)
    page.route('**/*',route_local)
    page.goto('http://musicy.test/')
    page.wait_for_function('Array.isArray(window.fixture?.calls)',timeout=15000)
    more=page.locator('#fixture-row .track-more-btn')
    menu=page.locator('#musicy-track-context-menu')
    assert more.is_visible()
    assert more.locator('svg circle').count() == 3
    more.click()
    assert menu.is_visible() and more.get_attribute('aria-expanded')=='true'
    assert page.evaluate('fixture.calls.length')==0
    assert menu.get_by_role('menuitem').count()>=7
    page.keyboard.press('ArrowDown')
    assert page.evaluate('document.activeElement.textContent.trim()')=='Add to queue'
    page.keyboard.press('Escape')
    assert not menu.is_visible() and more.get_attribute('aria-expanded')=='false'
    assert more.evaluate('(e)=>e===document.activeElement')
    more.click()
    menu.get_by_role('menuitem',name='Play next',exact=True).click()
    assert page.evaluate('fixture.calls.at(-1)')==['next','device-fixture']
    more.click()
    menu.get_by_role('menuitem',name='Remove from playlist',exact=True).click()
    assert page.evaluate('fixture.calls.at(-1)')==['playlist-remove']
    # A queue occurrence can move while its menu is shown; same recording, different UID.
    second=page.locator('#fixture-queue .queue-item').nth(1).locator('.track-more-btn')
    second.click()
    page.evaluate('fixture.state.queue=[fixture.state.queue[1],fixture.state.queue[0],fixture.state.queue[2]]')
    menu.get_by_role('menuitem',name='Play now',exact=True).click()
    assert page.evaluate('fixture.calls.at(-1)')==['queue-play',0,True]
    # Custom metadata row acts only through its own callback.
    page.locator('#chart-more').click()
    menu.get_by_role('menuitem',name='Play now',exact=True).click()
    assert page.evaluate('fixture.calls.at(-1)')==['chart']
    mobile=page.locator('#fixture-mobile .mobile-home-track-tile')
    assert mobile.locator('button').count()==2
    mobile.locator('.track-more-btn').click()
    assert menu.is_visible()
    page.keyboard.press('Escape')
    assert page.evaluate('fixture.calls.filter(c=>c[0]==="mobile-play").length')==0
    # Position stays within viewport regardless of text direction.
    for direction in ['rtl','ltr']:
        page.evaluate('(direction)=>document.documentElement.dir=direction',direction)
        more.click()
        box=menu.bounding_box()
        assert 0<=box['x'] and box['x']+box['width']<=321
        assert 0<=box['y'] and box['y']+box['height']<=581
        page.keyboard.press('Escape')
    assert not errors, errors
    assert all(urlsplit(url).netloc=='musicy.test' and not urlsplit(url).path.startswith('/api/') for url in requests),requests
    print('PASS 320px visible menus, focus and keyboard, queue occurrence, mobile tile, custom action, RTL/LTR boundaries, no external network.')
    browser.close()
