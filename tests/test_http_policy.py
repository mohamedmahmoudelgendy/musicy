import http.client
import threading
import unittest
from unittest.mock import patch
from http.server import ThreadingHTTPServer

from alpha_server import Handler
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
