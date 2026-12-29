import http.client
import json
import threading
import unittest
from contextlib import contextmanager
from types import SimpleNamespace
from unittest.mock import patch
from http.server import ThreadingHTTPServer

from alpha_server import Handler, cached_audio_format
from catalog_service import picture


class QuietHandler(Handler):
    def log_message(self, *args):
        pass


class LocalServerPolicyTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = ThreadingHTTPServer(('127.0.0.1', 0), QuietHandler)
        cls.thread = threading.Thread(target=cls.server.serve_forever)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.thread.join()
        cls.server.server_close()

    def request(self, path='/', headers=None, method='GET'):
        conn = http.client.HTTPConnection('127.0.0.1', self.server.server_port, timeout=3)
        try:
            conn.request(method, path, headers=headers or {})
            response = conn.getresponse()
            return response.status, dict(response.getheaders()), response.read()
        finally:
            conn.close()

    def test_shell_navigations_allow_own_hosts_and_send_restrictive_headers(self):
        for host in ('127.0.0.1', 'localhost'):
            status, headers, _ = self.request(headers={
                'Host': f'{host}:{self.server.server_port}',
                'Sec-Fetch-Site': 'none'
            })
            self.assertEqual(status, 200)
            self.assertEqual(headers['X-Content-Type-Options'], 'nosniff')
            self.assertIn("frame-src 'none'", headers['Content-Security-Policy'])
            self.assertIn("frame-ancestors 'none'", headers['Content-Security-Policy'])

    def test_origin_and_fetch_metadata_reject_outside_requests(self):
        for headers in (
            {'Host': 'external.invalid'},
            {'Origin': 'https://external.invalid'},
            {'Sec-Fetch-Site': 'cross-site'},
            {'Sec-Fetch-Site': 'same-site'}
        ):
            self.assertEqual(self.request(headers=headers)[0], 403)
        self.assertEqual(self.request('/api/global/explore', method='HEAD')[0], 405)
        self.assertEqual(self.request('/api/unknown?' + '&'.join(f'arg{i}=v' for i in range(33)))[0], 400)

    def test_catalog_fields_are_validated_before_provider_requests(self):
        invalid = (
            '/api/global/search',
            '/api/global/search?q=',
            '/api/global/search?q=first&q=second',
            '/api/global/search?q=' + 'x' * 121,
            '/api/global/search?q=%0Aabc',
            '/api/global/search?q=%FF',
            '/api/identity?resource=https://invalid.example/artist/test',
            '/api/catalog/unknown',
            '/api/global/artist/artist-id?cursor=short',
            '/api/global/songs/artist-id?offset=-1',
        )
        with patch('catalog_service.search', return_value={'fixture': True}) as search:
            with patch('alpha_server.providers.identity') as identity:
                for url in invalid:
                    expected = 404 if 'unknown' in url else 400
                    self.assertEqual(self.request(url)[0], expected)
                search.assert_not_called()
                identity.assert_not_called()
                self.assertEqual(self.request('/api/global/search?q=Fixture+Artist')[0], 200)
                search.assert_called_once_with('Fixture Artist')

    def test_local_usage_endpoint_is_aggregate_read_only_and_not_cached(self):
        with patch('alpha_server.network_usage.snapshot', return_value={'session': 'fixture', 'bytes': {'metadata': 31}}):
            status, headers, body = self.request('/api/local-network-usage')
            self.assertEqual(status, 200)
            self.assertEqual(headers['Cache-Control'], 'no-store')
            self.assertEqual(body, b'{"session": "fixture", "bytes": {"metadata": 31}}')
            self.assertEqual(self.request('/api/local-network-usage', headers={'Origin': 'https://elsewhere.invalid'})[0], 403)

    def test_chart_thumb_prefers_valid_nearby_size(self):
        self.assertEqual(picture({'thumbnails': [
            {'url': 'https://i.ytimg.com/cover.png', 'width': 720},
            {'url': 'https://i.ytimg.com/fixture/wide.jpg', 'width': 256},
            {'url': 'https://invalid.example/other.png', 'width': 256}
        ]}), 'https://i.ytimg.com/fixture/wide.jpg')
        self.assertEqual(picture({'thumbnails': [
            {'url': 'https://i.ytimg.com/stream.mp4', 'width': 256},
            {'url': 'https://i.ytimg.com/cover.png?token=private', 'width': 256}
        ]}), '')

    def test_cached_format_refreshes_once_on_expiry_and_keeps_the_range(self):
        for video, expired in (('Fixture0001', 403), ('Fixture0002', 410)):
            with self.subTest(expired=expired):
                old = {'url': 'https://fixture.invalid/old?signed=private', 'ext': 'm4a'}
                fresh = {'url': 'https://fixture.invalid/fresh?signed=private', 'ext': 'm4a'}
                forwarded = []
                attempt = '12345678-1234-1234-1234-123456789012'

                @contextmanager
                def stream(category, url, headers, timeout):
                    forwarded.append((url, headers.get('Range')))
                    if url == old['url']:
                        yield SimpleNamespace(status_code=expired, headers={})
                    else:
                        yield SimpleNamespace(status_code=206, headers={
                            'Content-Range': 'bytes 2-4/5', 'Accept-Ranges': 'bytes', 'Content-Length': '3'
                        }, iter_content=lambda size: [b'abc'])

                with patch('alpha_server.audio_format', side_effect=[old, fresh]) as extract, \
                        patch('alpha_server.network_usage.stream', stream), patch('builtins.print') as report:
                    cached_audio_format((video, 'normal'))
                    status, headers, body = self.request(
                        f'/api/youtube-audio/{video}?attempt={attempt}', {'Range': 'bytes=2-4'})
                    self.assertEqual(extract.call_count, 2)
                self.assertEqual((status, body), (206, b'abc'))
                self.assertEqual(headers['Content-Range'], 'bytes 2-4/5')
                self.assertEqual(forwarded, [(old['url'], 'bytes=2-4'), (fresh['url'], 'bytes=2-4')])
                events = [json.loads(call.args[0]) for call in report.call_args_list]
                self.assertTrue(all(row['audioAttempt'] == attempt for row in events))
                self.assertEqual([(row['status'], row['retry']) for row in events if row['stage'] == 'upstream'],
                                 [(expired, False), (206, True)])
                self.assertNotIn('fixture.invalid', str(events))
                self.assertNotIn(video, str(events))

    def test_invalid_ranges_and_fresh_errors_do_not_trigger_refresh(self):
        for video, upstream, downstream in (('Fixture0003', 416, 416), ('Fixture0004', 502, 502),
                                             ('Fixture0005', 403, 502)):
            with self.subTest(upstream=upstream):
                @contextmanager
                def stream(*args, **kwargs):
                    yield SimpleNamespace(status_code=upstream, headers={'Content-Range': 'bytes */5'})

                fmt = {'url': 'https://fixture.invalid/file', 'ext': 'm4a'}
                with patch('alpha_server.audio_format', return_value=fmt) as extract, \
                        patch('alpha_server.network_usage.stream', stream):
                    status, headers, body = self.request(
                        f'/api/youtube-audio/{video}', {'Range': 'bytes=20-24'})
                    extract.assert_called_once_with(video, 'normal')
                self.assertEqual(status, downstream)
                self.assertEqual(headers['Cache-Control'], 'no-store')
                if upstream == 416:
                    self.assertEqual(headers['Content-Range'], 'bytes */5')
                    self.assertEqual(body, b'')
