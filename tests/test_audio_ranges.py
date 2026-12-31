import unittest
import http.client
from contextlib import contextmanager
from http.server import ThreadingHTTPServer
from threading import Thread
from types import SimpleNamespace
from unittest.mock import patch

from alpha_server import DecoderPrefixes, Handler, SeekPriority, android_audio_range, valid_audio_response_range


class QuietHandler(Handler):
    def log_message(self, *args):
        pass


class AudioRangeTest(unittest.TestCase):
    def test_prefix_replay_is_contiguous_short_lived_and_scoped_to_the_resolved_format(self):
        cache = DecoderPrefixes()
        fmt, other = {}, {}
        with patch('alpha_server.time.monotonic', return_value=5) as now:
            cache.append(fmt, 0, 20, b'abc')
            cache.append(fmt, 4, 20, b'ef')
            self.assertIsNone(cache.read(fmt, 3))
            cache.append(fmt, 3, 20, b'def')
            self.assertEqual(cache.read(fmt, 1), (20, b'bcdef'))
            self.assertIsNone(cache.read(other, 0))
            cache.append(other, 0, 20, b'other')
            cache.append({}, 0, 20, b'third')
            self.assertIsNone(cache.read(fmt, 0))
            now.return_value = 246
            self.assertIsNone(cache.read(other, 0))

    def test_android_open_ranges_limit_the_header_and_preserve_seek_offsets(self):
        self.assertEqual(android_audio_range('bytes=0-', 96), ('bytes=0-65535', 13800))
        self.assertEqual(android_audio_range('bytes=65536-', 96), ('bytes=65536-196607', 13800))
        self.assertEqual(android_audio_range('bytes=1000000-', 96), ('bytes=1000000-1131071', 13800))
        self.assertEqual(android_audio_range('bytes=19-23', 96), ('bytes=19-23', None))
        self.assertEqual(android_audio_range(None, 96), (None, None))

    def test_seek_wakes_only_active_stream_and_expires_on_budget_stop_or_timeout(self):
        priority = SeekPriority()
        with patch('alpha_server.time.monotonic', return_value=10) as now:
            priority.signal('active', True)
            self.assertFalse(priority.wait('standby', 16384, 0))
            self.assertTrue(priority.wait('active', 384 * 1024, 11))
            self.assertFalse(priority.wait('active', 1, 0))
            priority.signal('active', True)
            priority.signal('active', False)
            self.assertFalse(priority.wait('active', 1, 0))
            priority.signal('active', True)
            now.return_value = 15
            self.assertFalse(priority.wait('active', 1, 0))

    def test_partial_responses_match_requested_offsets(self):
        self.assertTrue(valid_audio_response_range('bytes=2-4', 206, 'bytes 2-4/5'))
        self.assertTrue(valid_audio_response_range('bytes=20-', 206, 'bytes 20-99/100'))
        self.assertFalse(valid_audio_response_range('bytes=20-', 206, 'bytes 0-99/100'))
        self.assertFalse(valid_audio_response_range('bytes=2-4', 206, 'bytes 2-9/10'))
        self.assertFalse(valid_audio_response_range('bytes=2-', 206, None))

    def test_ignored_ranges_do_not_forward_an_entire_file(self):
        self.assertTrue(valid_audio_response_range(None, 200, None))
        self.assertTrue(valid_audio_response_range('bytes=0-', 200, None))
        self.assertFalse(valid_audio_response_range('bytes=20-', 200, None))
        self.assertFalse(valid_audio_response_range('bytes=0-1023', 200, None))
        self.assertFalse(valid_audio_response_range('bytes=4-2', 200, None))
        self.assertTrue(valid_audio_response_range('bytes=200-', 416, 'bytes */100'))

    def test_proxy_stops_iterating_on_client_disconnect(self):
        class Writer:
            def write(self, chunk):
                raise BrokenPipeError('fixture client cancelled')

        seen = []

        def body(_size):
            for chunk in (b'first', b'unexpected'):
                seen.append(chunk)
                yield chunk

        handler = SimpleNamespace(headers={}, close_connection=False, wfile=Writer(),
                                  send_response=lambda *args: None, send_header=lambda *args: None,
                                  end_headers=lambda: None)
        response = SimpleNamespace(status_code=200, headers={'Content-Length': '15'}, iter_content=body)
        Handler.send_audio(handler, response, 'audio/wav', {}, 0, False)
        self.assertTrue(handler.close_connection)
        self.assertEqual(seen, [b'first'])

    def test_automatic_download_rejects_unverified_permission_and_changed_identity(self):
        server = ThreadingHTTPServer(('127.0.0.1', 0), QuietHandler)
        thread = Thread(target=server.serve_forever)
        thread.start()
        row = dict(title='Fixture', artist='Artist', providerId='25', downloadable=True,
                   downloadUrl='https://files.jamendo.com/approved', duration=30)
        try:
            with patch('alpha_server.providers.jamendo_candidates', return_value=[row]), \
                    patch('alpha_server.network_usage.stream') as stream:
                for id_ in ('25', '26'):
                    with self.subTest(id_=id_):
                        conn = http.client.HTTPConnection('127.0.0.1', server.server_port, timeout=3)
                        conn.request('GET', '/api/authorized-download?title=Fixture&artist=Artist&automatic=1&id=' + id_)
                        response = conn.getresponse()
                        self.assertEqual(response.status, 404)
                        response.read()
                        conn.close()
                stream.assert_not_called()
        finally:
            server.shutdown()
            thread.join()
            server.server_close()

    def test_authorized_download_revalidates_redirects(self):
        server = ThreadingHTTPServer(('127.0.0.1', 0), QuietHandler)
        thread = Thread(target=server.serve_forever)
        thread.start()
        try:
            row = dict(title='Fixture', artist='Artist', downloadable=True,
                       downloadUrl='https://files.jamendo.com/approved')
            calls = []

            @contextmanager
            def stream(category, url, **kwargs):
                calls.append(url)
                yield SimpleNamespace(status_code=302, headers={'Location': 'https://invalid.example/file'})

            with patch('alpha_server.providers.jamendo_candidates', return_value=[row]), \
                    patch('alpha_server.network_usage.stream', stream):
                conn = http.client.HTTPConnection('127.0.0.1', server.server_port, timeout=3)
                conn.request('GET', '/api/authorized-download?title=Fixture&artist=Artist')
                response = conn.getresponse()
                self.assertEqual(response.status, 502)
                response.read()
                conn.close()
            self.assertEqual(calls, [row['downloadUrl']])
        finally:
            server.shutdown()
            thread.join()
            server.server_close()


if __name__ == '__main__':
    unittest.main()
