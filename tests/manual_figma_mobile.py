# Local-only mobile UI smoke test. Requires Playwright and its Chromium browser.
# Run: python tests/manual_figma_mobile.py
from itertools import product
from pathlib import Path
from urllib.parse import urlsplit, unquote
import base64, io, json, mimetypes, sys, tempfile, wave
from playwright.sync_api import expect, sync_playwright
import re
app=Path(__file__).resolve().parents[1]/'app'
out=Path(tempfile.gettempdir())/'musicy-figma-local-qa'; out.mkdir(exist_ok=True)
mode=sys.argv[1] if len(sys.argv)>1 else 'figma'
case_matrix = [
    (width, height, theme, locale, True)
    for (width, height), theme, locale in product(
        [(360, 740), (390, 820), (412, 820)], ['dark', 'light'], ['en', 'ar']
    )
] + [(844, 390, 'dark', 'en', True), (1440, 900, 'dark', 'en', False)]

# A silent local recording lets Playwright verify playback without a network provider.
silent_wave = io.BytesIO()
with wave.open(silent_wave, 'wb') as wav:
    wav.setparams((1, 1, 8000, 0, 'NONE', 'not compressed'))
    wav.writeframes(bytes([128]) * 8000 * 30)
silent_fixture = base64.b64encode(silent_wave.getvalue()).decode('ascii')


def order(rows):
    return rows.evaluate_all('rows=>rows.map(e=>e.dataset.queueUid)')


def menu_action(page, label):
    return page.locator('#musicy-track-context-menu [role="menuitem"]').filter(
        has=page.locator(f'[data-message="{label}"]')
    )


def position_control(page, control):
    control.scroll_into_view_if_needed()
    page.evaluate('() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))')


def center(locator):
    box = locator.bounding_box()
    return (round(box['x'] + box['width'] / 2), round(box['y'] + box['height'] / 2))


def touch_event(cdp, kind, position=None):
    points = [] if position is None else [{'x': position[0], 'y': position[1], 'id': 1}]
    cdp.send('Input.dispatchTouchEvent', {'type': kind, 'touchPoints': points})


def touch_move_queue(page, cdp, origin, target, *, cancel=False):
    touch_event(cdp, 'touchStart', origin)
    page.locator('.queue-drag-preview').wait_for(timeout=1500)
    touch_event(cdp, 'touchMove', target)
    touch_event(cdp, 'touchCancel' if cancel else 'touchEnd')
    page.locator('.queue-drag-preview').wait_for(state='detached')
    assert not page.locator('#musicy-track-context-menu').is_visible()


def verify_queue_with_duplicates(page, rows):
    page.evaluate("""async fixture => {
      const { catalogStore } = await import('/catalog-store.js');
      const saved = JSON.parse(localStorage.getItem('sonora_music_state_v2'));
      const samples = Uint8Array.from(atob(fixture), ch => ch.charCodeAt(0));
      const blob = new Blob([samples], { type: 'audio/wav' });
      const fingerprint = 'a'.repeat(64);
      const id = 'device-sha256-' + fingerprint;
      const recordingId = 'recording:' + id;
      const track = { id, recordingId, title: 'Repeated queue fixture',
        artist: 'Fixture Artist', duration: 30, sourceType: 'device' };
      await catalogStore.importDeviceFile(track, blob, fingerprint);
      saved.queue = Array.from({ length: 16 }, (_, index) => ({
        ...track, uid: 'queue-repeat-' + index
      }));
      saved.currentIndex = 0;
      saved.repeatMode = 'all';
      saved.shuffleOrder = null;
      localStorage.setItem('sonora_music_state_v2', JSON.stringify(saved));
    }""", silent_fixture)
    page.reload(wait_until='domcontentloaded')
    page.locator('#openSettings:not(:disabled)').wait_for()
    page.locator('#mobNavQueue').click()
    rows.last.wait_for()
    assert rows.count() == 16
    last_more = rows.last.locator('[data-queue-more]')
    last_more.scroll_into_view_if_needed()
    stage = page.locator('#mainStage')
    assert stage.evaluate('e=>e.scrollTop') > 0
    assert last_more.bounding_box()['y'] + 44 <= page.locator('.player-bar').bounding_box()['y']

    last_play = rows.last.locator('.queue-idx-btn')
    position_control(page, last_play)
    last_play.tap()
    page.wait_for_function("!document.querySelector('#audioEl').paused")
    assert rows.last.get_attribute('aria-current') == 'true'
    expect(last_play).to_have_attribute('aria-label', re.compile('^Pause '))
    last_play.tap()
    page.wait_for_function("document.querySelector('#audioEl').paused")
    stage.evaluate('e=>e.scrollTop = 0')
    first_play = rows.first.locator('.queue-idx-btn')
    position_control(page, first_play)
    first_play.tap()
    page.wait_for_function("!document.querySelector('#audioEl').paused")
    expect(first_play).to_have_attribute('aria-label', re.compile('^Pause '))
    audio = page.locator('#audioEl')
    audio.evaluate('e=>e.currentTime = 2')
    src = audio.evaluate('e=>e.src')
    original = order(rows)
    cdp = page.context.new_cdp_session(page)
    row_three = rows.nth(2).bounding_box()
    touch_move_queue(page, cdp, center(rows.first.locator('[data-queue-handle]')),
                     (row_three['x'] + 90, row_three['y'] + row_three['height'] - 12))
    assert order(rows) == [original[1], original[2], original[0], *original[3:]]
    assert order(page.locator('#desktopQueueList .queue-item')) == order(rows)
    assert rows.nth(2).get_attribute('aria-current') == 'true'
    assert audio.evaluate('(e, src)=>e.src === src && !e.paused && e.currentTime >= 2', src)
    rows.nth(2).locator('.queue-idx-btn').click()
    page.wait_for_function("document.querySelector('#audioEl').paused")

    first_like = rows.first.locator('[data-track-like]')
    first_like.click()
    assert page.locator('.queue-item [data-track-like][aria-pressed="true"]').count() == 32
    rows.nth(2).locator('[data-queue-more]').click()
    menu_action(page, 'Remove from Liked Songs').click()
    assert page.locator('.queue-item [data-track-like][aria-pressed="false"]').count() == 32

    stage.evaluate('e=>e.scrollTop = 0')
    start = center(rows.first.locator('.queue-title'))
    next_position = (start[0], start[1] - 85)
    touch_event(cdp, 'touchStart', start)
    touch_event(cdp, 'touchMove', next_position)
    touch_event(cdp, 'touchEnd')
    page.wait_for_function("document.querySelector('#mainStage').scrollTop > 0")
    assert not page.locator('.queue-drag-preview').count()
    stage.evaluate('e=>e.scrollTop = 0')
    start = center(rows.first.locator('[data-queue-handle]'))
    touch_event(cdp, 'touchStart', start)
    page.locator('.queue-drag-preview').wait_for(timeout=1500)
    bottom = round(page.locator('.player-bar').bounding_box()['y'] - 8)
    touch_event(cdp, 'touchMove', (start[0], bottom))
    page.wait_for_function("document.querySelector('#mainStage').scrollTop > 250")
    touch_event(cdp, 'touchCancel')
    page.locator('.queue-drag-preview').wait_for(state='detached')
    assert order(rows) == [original[1], original[2], original[0], *original[3:]]
    stage.evaluate('e=>e.scrollTop = 0')

    original = order(rows)
    touch_event(cdp, 'touchStart', center(rows.first.locator('[data-queue-handle]')))
    page.locator('.queue-drag-preview').wait_for(timeout=1500)
    touch_event(cdp, 'touchMove', (start[0], bottom))
    page.wait_for_function("""() => {
      const e = document.querySelector('#mainStage');
      return e.scrollHeight - e.clientHeight - e.scrollTop < 2;
    }""")
    last_box = rows.last.bounding_box()
    assert bottom > last_box['y'] + last_box['height']
    touch_event(cdp, 'touchEnd')
    assert order(rows) == [*original[1:], original[0]]

    touch_event(cdp, 'touchStart', center(rows.last.locator('[data-queue-handle]')))
    page.locator('.queue-drag-preview').wait_for(timeout=1500)
    touch_event(cdp, 'touchMove', (start[0], stage.bounding_box()['y'] + 12))
    page.wait_for_function("document.querySelector('#mainStage').scrollTop < 2")
    first_top = rows.first.bounding_box()['y']
    touch_event(cdp, 'touchMove', (start[0], first_top + 8))
    touch_event(cdp, 'touchEnd')
    assert order(rows) == original

    shuffle = page.locator('#mobileShuffleBtn')
    shuffle.click()
    assert shuffle.get_attribute('aria-pressed') == 'true'
    shuffled = rows.evaluate_all('rows=>rows.map(e=>e.dataset.queueUid)')
    assert shuffled[0] == original[0] and sorted(shuffled) == sorted(original)
    page.reload(wait_until='domcontentloaded')
    page.locator('#openSettings:not(:disabled)').wait_for()
    page.locator('#mobNavQueue').click()
    rows.last.wait_for()
    assert rows.evaluate_all('rows=>rows.map(e=>e.dataset.queueUid)') == shuffled
    assert shuffle.get_attribute('aria-pressed') == 'true'
    shuffle.click()
    assert order(rows) == original
    rows.nth(1).locator('[data-queue-more]').click()
    menu_action(page, 'Remove from queue').click()
    assert order(rows) == [original[0], *original[2:]]
    assert page.evaluate("""async () => {
      const { catalogStore } = await import('/catalog-store.js');
      return Boolean(await catalogStore.file('recording:device-queue-fixture'));
    }""")
    page.locator('#mobileClearBtn').click()
    assert page.locator('#mobileQueueList .empty-box').is_visible()
    assert page.locator('#mobileClearBtn').is_disabled()
    shuffle.click()
    assert shuffle.get_attribute('aria-pressed') == 'false' and rows.count() == 0


with sync_playwright() as p:
 browser=p.chromium.launch()
 for width,height,theme,locale,touch in case_matrix:
  context=browser.new_context(viewport={'width':width,'height':height},has_touch=touch,is_mobile=touch,service_workers='block',user_agent='MusicyAndroid' if touch else None)
  page=context.new_page()
  errors=[]
  page.on('pageerror',lambda e:errors.append(str(e)))
  def route_local(route):
   url=urlsplit(route.request.url)
   if url.netloc!='musicy.test':
    route.abort(); return
   target=(app/unquote(url.path).lstrip('/')).resolve() if url.path!='/' else app/'index.html'
   if app not in target.parents or not target.is_file():
    route.fulfill(status=404,body=''); return
   content='text/javascript' if target.suffix=='.js' else mimetypes.guess_type(str(target))[0] or 'application/octet-stream'
   route.fulfill(path=str(target),content_type=content)
  page.route('**/*',route_local)
  page.add_init_script(f"""if(!localStorage.getItem('sonora_music_state_v2')) {{
  const tracks=Array.from({{length:4}},(_,i)=>({{id:'yt-fixtureabc'+i,recordingId:'ytmusic:fixture-'+i,uid:'fixture-'+i,sourceType:'ytmusic',sourceLabel:'YouTube Music',artist:'Fixture Artist',artistId:'artist:yt:fixtureartist',title:['First fixture with a long song name','Second fixture','Third fixture','Fourth fixture'][i],artworkUrl:'/sonora-hero.webp',duration:105,playedAt:Date.now()}}));
  localStorage.setItem('sonora_music_state_v2',JSON.stringify({{queue:tracks,currentIndex:0,recentTracks:tracks,playlists:[],likedTracks:[]}}));
  localStorage.setItem('musicy-theme',{json.dumps(theme)});
  localStorage.setItem('musicy-language',{json.dumps(locale)});
  }}""")
  page.goto('http://musicy.test/',wait_until='domcontentloaded')
  page.locator('#openSettings:not(:disabled)').wait_for()
  page.locator('#mobileQueueList .queue-item').first.wait_for(state='attached')
  assert page.evaluate('document.documentElement.scrollWidth') == width
  if width == 844 and touch:
   columns=page.locator('#mobileHomeTiles').evaluate("e=>getComputedStyle(e).gridTemplateColumns.split(' ').length")
   assert columns == 3, columns
  if touch:
   page.locator('#alphaMixes [data-mix-kind=artist]').wait_for(timeout=20000)
   page.locator('#alphaMixes [data-mix-kind=recent]').wait_for(timeout=20000)
  suffix=f'{width}-{theme}-{locale}'
  def screen(name):
   if width==390 or name in ('home', 'queue', 'search', 'library'):
    page.screenshot(path=str(out/f'{mode}-{name}-{suffix}.png'))
  screen('home')
  print(mode,width,theme,locale, 'home', page.locator('#alphaMixes .alpha-mix').count(), 'nav', page.locator('.mobile-nav').is_visible(), 'width',page.evaluate('document.documentElement.scrollWidth'),flush=True)
  if not touch:
   assert page.locator('.app-header #searchForm').is_visible()
   desktop_rows = page.locator('#desktopQueueList .queue-item')
   assert desktop_rows.count() == 4
   before = order(desktop_rows)
   handle = desktop_rows.nth(1).locator('[data-queue-handle]')
   position_control(page, handle)
   origin = center(handle)
   first = desktop_rows.first.bounding_box()
   list_top = page.locator('#desktopQueueList').bounding_box()['y']
   destination = (origin[0], max(list_top + 16, first['y'] + 20))
   page.mouse.move(*origin)
   page.mouse.down()
   page.mouse.move(*destination, steps=8)
   page.locator('.queue-drag-preview').wait_for()
   page.mouse.up()
   assert order(desktop_rows) == [before[1], before[0], *before[2:]]
   assert desktop_rows.nth(1).get_attribute('aria-current') == 'true'
   assert order(page.locator('#mobileQueueList .queue-item')) == order(desktop_rows)
   page.screenshot(path=str(out/f'{mode}-queue-{suffix}.png'))
   page.locator('#navSearch').click()
   page.wait_for_function("document.activeElement.id === 'searchInput'")
   assert page.locator('#searchForm').count() == 1
   assert page.locator('#searchInput').evaluate("e=>getComputedStyle(e).outlineStyle") == 'none'
   assert page.locator('#searchForm').evaluate("e=>getComputedStyle(e).outlineStyle") == 'solid'
   assert not errors, errors
   context.close()
   continue
  feature=page.locator('#alphaMixes [data-mix-kind=artist]')
  assert feature.locator('.alpha-mix-cta').is_visible()
  assert not page.locator('#alphaMixes [data-mix-kind=recent] .alpha-mix-cta').count()
  feature.click()
  assert page.locator('#viewMix').is_visible() and page.locator('#mixTracks .song-card').count()==4
  assert page.locator('#mobNavHome').get_attribute('aria-current')=='page'
  screen('mix')
  page.locator('#mixBack').click()
  assert feature.evaluate('e=>e===document.activeElement')
  page.locator('#heroGoSearchBtn').click()
  assert page.locator('#searchInput').is_visible()
  assert page.locator('#searchInput').evaluate('e=>e===document.activeElement')
  header=page.locator('.app-header')
  assert header.is_visible()
  assert page.locator('#searchHeader > #searchForm').is_visible()
  assert page.locator('#searchForm').count() == 1
  search_field = page.locator('#searchInput')
  search_form = page.locator('#searchForm')
  assert search_form.bounding_box()['y'] >= header.bounding_box()['height']
  for value in ['', 'Fixture' if locale=='en' else 'الفنان', '']:
   search_field.fill(value)
   assert search_field.evaluate('e=>e.matches(":focus-visible")')
   assert search_field.evaluate("e=>getComputedStyle(e).outlineStyle") == 'none'
   assert search_field.evaluate("e=>getComputedStyle(e).borderTopWidth") == '0px'
   assert search_form.evaluate("e=>getComputedStyle(e).outlineStyle") == 'solid'
  search_field.press('Tab')
  assert page.locator('#searchSubmitBtn').evaluate('e=>e.matches(":focus-visible")')
  assert page.locator('#searchSubmitBtn').evaluate("e=>getComputedStyle(e).outlineStyle") == 'solid'
  search_field.focus()
  screen('search')
  page.locator('#openAnalysis').click()
  assert page.locator('#analysisDialog').is_visible()
  page.locator('#analysisDialog .modal-head button').click()
  page.locator('#mobNavLibrary').click()
  assert page.locator('#viewLibrary').is_visible()
  assert header.is_visible()
  assert page.locator('#viewLibrary h1').bounding_box()['y'] >= header.bounding_box()['height']
  screen('library')
  page.locator('#openSettings').click()
  assert page.locator('#settingsDialog').is_visible()
  page.locator('#settingsDialog .modal-head button').click()
  page.locator('#brandHomeBtn').click()
  assert page.locator('#viewHome').is_visible()
  page.locator('#mobNavQueue').click()
  page.locator('#viewMobileQueue').wait_for()
  screen('queue')
  if width==390 and locale=='en':
   queue_rows = page.locator('#mobileQueueList .queue-item')
   leading_card = queue_rows.first.bounding_box()
   assert leading_card['x'] == 16 and leading_card['width'] == 358
   hint = page.locator('#viewMobileQueue .queue-reorder-hint').bounding_box()
   assert leading_card['y'] >= hint['y'] + hint['height']
   row = queue_rows.nth(1)
   assert 99 <= row.bounding_box()['height'] <= 110
   assert row.locator('.queue-item-actions > button').count() == 4
   assert row.locator('.queue-artwork').bounding_box()['width'] == 40
   play_bounds = row.locator('.queue-idx-btn').bounding_box()
   assert play_bounds['width'] == play_bounds['height'] == 44
   assert row.locator('.queue-idx-btn').evaluate('e=>getComputedStyle(e).borderRadius') == '50%'
   assert row.locator('[data-queue-more]').bounding_box()['height'] >= 44
  page.locator('#mobilePlayerOpenBtn').click()
  assert page.locator('#mobilePlayerDialog').is_visible()
  screen('player')
  assert page.locator('#mobilePlayerDialog #playPauseBtn').count()==1
  assert page.locator('.player-bar #playPauseBtn').count()==0
  page.locator('#mobilePlayerDialog .track-credit-link').click()
  assert not page.locator('#mobilePlayerDialog').is_visible()
  assert page.locator('#viewSearch').is_visible()
  page.locator('#mobilePlayerOpenBtn').click()
  page.locator('#mobileUpNext').click()
  page.locator('#viewMobileQueue').wait_for()
  rows=page.locator('#mobileQueueList .queue-item')
  before = order(rows)
  if width == 390 and theme == 'dark':
   cdp = context.new_cdp_session(page)
   origin = center(rows.first.locator('.queue-title'))
   target = rows.nth(2).bounding_box()
   target = (origin[0], target['y'] + target['height'] - 4)
   touch_move_queue(page, cdp, origin, target, cancel=True)
   assert order(rows) == before
   touch_move_queue(page, cdp, origin, (1, target[1]))
   assert order(rows) == before
   touch_move_queue(page, cdp, origin, target)
   assert order(rows) == [before[1], before[2], before[0], before[3]]
   before = order(rows)

  handle = rows.nth(1).locator('[data-queue-handle]')
  position_control(page, handle)
  handle.press('Enter')
  menu_action(page, 'Move up in queue').press('Enter')
  assert order(rows) == [before[1], before[0], *before[2:]]
  assert rows.first.locator('[data-queue-handle]').evaluate('e=>e === document.activeElement')
  assert page.locator('#viewMobileQueue > p[role="status"]').text_content()
  rows.first.locator('[data-queue-handle]').tap()
  assert menu_action(page, 'Move up in queue').get_attribute('aria-disabled') == 'true'
  page.keyboard.press('Escape')
  rows.nth(1).locator('[data-track-playlist]').click()
  assert page.locator('#playlistPickerDialog').is_visible()
  page.locator('#playlistPickerDialog .modal-head button').click()
  rows.nth(1).locator('[data-queue-add]').click()
  added = order(rows)
  assert added[:-1] == [before[1], before[0], *before[2:]] and added[-1] not in before
  more = rows.nth(3).locator('[data-queue-more]')
  position_control(page, more)
  more.click()
  page.keyboard.press('End')
  assert menu_action(page, 'Remove from queue').evaluate('e=>e === document.activeElement')
  page.keyboard.press('Enter')
  assert order(rows) == [before[1], before[0], before[2], added[-1]]
  page.locator('#mobNavHome').click()
  page.locator('#openSettings').click()
  assert page.locator('#settingsDialog').is_visible()
  screen('settings')
  page.locator('#settingsDialog .modal-head button').click()
  page.locator('#openAnalysis').click()
  assert page.locator('#analysisDialog').is_visible()
  screen('analysis')
  page.locator('#analysisDialog .modal-head button').click()
  if width==390 and theme=='dark' and locale=='en':
   verify_queue_with_duplicates(page, rows)
  assert not errors, errors
  print('PASS mix and Back, search focus and shared header, Library and Queue, queue controls, shared transport, artist navigation, Up next, Settings and Network usage',flush=True)
  context.close()
