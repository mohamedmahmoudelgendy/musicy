"""Run with Playwright and backend dependencies. All HTTP stays on loopback."""
import contextlib
import functools
import http.server
import re
import sys
import threading
from pathlib import Path
from unittest.mock import patch

from playwright.sync_api import sync_playwright
from manual_astra_playback import tone

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import alpha_server


class Fixture(http.server.BaseHTTPRequestHandler):
    payload = tone(500, 90)
    reads = []

    def do_GET(self):
        start, end = re.fullmatch(r'bytes=(\d+)-(\d*)', self.headers['Range']).groups()
        start = int(start)
        stop = min(len(self.payload), int(end) + 1 if end else len(self.payload))
        self.send_response(206)
        self.send_header('Content-Length', str(stop - start))
        self.send_header('Content-Range', f'bytes {start}-{stop - 1}/{len(self.payload)}')
        self.end_headers()
        try:
            for i in range(start, stop, 8192):
                chunk = self.payload[i:min(i + 8192, stop)]
                self.wfile.write(chunk)
                self.reads.append(len(chunk))
        except (ConnectionResetError, BrokenPipeError, ConnectionAbortedError):
            pass

    def log_message(self, *args):
        pass


class Proxy(alpha_server.Handler):
    def send_audio(self, response, mime, *args, **kwargs):
        super().send_audio(response, 'audio/wav', *args, **kwargs)


@contextlib.contextmanager
def serve(handler):
    with http.server.ThreadingHTTPServer(('127.0.0.1', 0), handler) as server:
        thread = threading.Thread(target=server.serve_forever)
        thread.start()
        try:
            yield f'http://127.0.0.1:{server.server_port}'
        finally:
            server.shutdown()
            thread.join()


def run(browser, url, bounded):
    Fixture.reads.clear()
    alpha_server._audio_formats.clear()
    ranges = []
    context = browser.new_context(service_workers='block')
    with serve(functools.partial(Proxy, web_directory=alpha_server.ROOT / 'app' if bounded else None)) as app:
        context.route('**/*', lambda route: route.continue_() if route.request.url.startswith(app + '/') else route.abort())
        page = context.new_page()
        page.route(app + '/', lambda route: route.fulfill(content_type='text/html', body='<!doctype html>'))
        page.goto(app + '/')
        with patch('alpha_server.audio_format', return_value={'abr': 256, 'url': url, 'ext': 'webm'}) as extract, \
                patch('alpha_server.network_usage.stream', wraps=alpha_server.network_usage.stream) as stream:
            page.evaluate("""async () => {
              const a = window.audio = new Audio();
              a.preload = 'metadata';
              a.src = '/api/youtube-audio/Synthetic01?quality=normal';
              a.load();
            }""")
            page.wait_for_function('audio.readyState >= 1', timeout=5000)
            page.wait_for_timeout(1000)
            idle = sum(Fixture.reads)
            page.evaluate('() => audio.play()')
            page.wait_for_function('audio.currentTime > 1', timeout=4000)
            early = sum(Fixture.reads)
            page.evaluate('audio.currentTime = 80')
            page.wait_for_function('audio.currentTime > 81 && !audio.seeking', timeout=6000)
            page.wait_for_function('audio.ended', timeout=14000)
            extract.assert_called_once_with('Synthetic01', 'normal')
            ranges.extend(call.kwargs['headers']['Range'] for call in stream.call_args_list)
            print(dict(bounded=bounded, idle=idle, after_one_second=early, total=sum(Fixture.reads),
                       ranges=ranges), flush=True)
            if bounded:
                # One initial range and one possible continuation during probing.
                assert idle <= 512 * 1024 and early <= 896 * 1024
                assert len(ranges) <= 6 and all(not r.endswith('-') for r in ranges)
    context.close()
    return idle, early


def check_usage(browser):
    # A legacy total, a raw UID change and repeated reads of the same
    # external counter must produce exactly one external increment.
    root = alpha_server.ROOT / 'app'
    html = (root / 'index.html').read_text(encoding='utf8')
    dialog = re.search(r'<dialog [^>]*id="analysisDialog".*?</dialog>', html, flags=re.S).group()
    with serve(functools.partial(Proxy, web_directory=root)) as app:
        page = browser.new_page(user_agent='Test MusicyAndroid')
        page.route('**/*', lambda route: route.continue_() if route.request.url.startswith(app + '/') else route.abort())
        page.route(app + '/', lambda route: route.fulfill(content_type='text/html',
            body='<button id="openAnalysis"></button><span id="networkBudgetNotice"></span>' + dialog))
        page.goto(app + '/')
        page.evaluate("""async () => {
          localStorage.setItem('musicy-network-mode-v1','normal');
          const now = new Date();
          const day = [now.getFullYear(), now.getMonth()+1, now.getDate()].join('-');
          localStorage.setItem('musicy-uid-network-days-v2',JSON.stringify({[day]:{total:357850000}}));
          const {bindNetworkUsage} = await import('/network-usage.js');
          let bytes = 3000000;
          window.fetch = async () => ({ok:true, json:async()=>({session:'test',bytes:{audio:bytes}})});
          bindNetworkUsage();
          await new Promise(r => setTimeout(r, 20));
          window.dispatchEvent(new CustomEvent('musicy-native-traffic', {detail:{
            session:'android', bytes:12000000, rx:6000000, tx:6000000}}));
          bytes += 1000000;
          openAnalysis.click();
        }""")
        page.wait_for_function("document.querySelector('.usage-grid output').textContent === '1.00 MB'", timeout=3000)
        page.evaluate('refreshUsage.click()')
        page.wait_for_timeout(50)
        assert page.locator('.usage-grid output').all_text_contents() == ['1.00 MB'] * 5
        raw = page.locator('#networkUsageAndroid').text_content()
        assert '357.85 MB' in raw and raw.count('6.00 MB') == 2
        page.close()


if __name__ == '__main__':
    with serve(Fixture) as fixture, sync_playwright() as playwright:
        chrome = playwright.chromium.launch(args=['--autoplay-policy=no-user-gesture-required'])
        check_usage(chrome)
        before = run(chrome, fixture, False)
        after = run(chrome, fixture, True)
        assert after[1] < before[1]
        chrome.close()
