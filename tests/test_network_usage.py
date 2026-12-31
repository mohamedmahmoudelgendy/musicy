import gzip
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread
from unittest import TestCase
from unittest.mock import patch

import network_usage


PAYLOAD = b'a small synthetic response' * 32
ENCODED = gzip.compress(PAYLOAD)


class FixtureOrigin(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.send_header('Content-Encoding', 'gzip')
        self.send_header('Content-Length', str(len(ENCODED)))
        self.end_headers()
        self.wfile.write(ENCODED)

    def log_message(self, *args):
        pass


class CategoryTransferTest(TestCase):
    def setUp(self):
        self.server = ThreadingHTTPServer(('127.0.0.1', 0), FixtureOrigin)
        self.thread = Thread(target=self.server.serve_forever)
        self.thread.start()
        self.url = f'http://127.0.0.1:{self.server.server_port}/fixture'

    def tearDown(self):
        self.server.shutdown()
        self.thread.join()
        self.server.server_close()

    def test_loopback_transfers_are_excluded(self):
        before = network_usage.snapshot()
        self.assertEqual(network_usage.get('metadata', self.url).content, PAYLOAD)
        self.assertEqual(network_usage.snapshot(), before)
        for url in ('http://[::1]/', 'http://[::ffff:7f00:1]/', 'http://private.localhost/', 'file:///sample'):
            self.assertFalse(network_usage.external_response(url))

    def test_partial_audio_progress_is_visible_and_close_does_not_count_it_twice(self):
        with patch('network_usage.external_response', return_value=True):
            def total():
                return network_usage.snapshot()['bytes'].get('audio', 0)
            before = total()
            with network_usage.stream('audio', self.url) as response:
                response.raw.read(10)
                network_usage.observe_response('audio', response)
                self.assertEqual(total() - before, 10)
                network_usage.observe_response('audio', response)
                self.assertEqual(total() - before, 10)
                response.raw.read()
            self.assertEqual(total() - before, len(ENCODED))

    def test_observed_body_uses_encoded_count_and_private_requests_do_not_contribute(self):
        with patch('network_usage.external_response', return_value=True):
            before = network_usage.snapshot()['bytes'].get('metadata', 0)
            self.assertEqual(network_usage.get('metadata', self.url).content, PAYLOAD)
            after = network_usage.snapshot()['bytes']['metadata']
            self.assertEqual(after - before, len(ENCODED))
            token = network_usage.private_request.set(True)
            try:
                self.assertEqual(network_usage.get('metadata', self.url).content, PAYLOAD)
            finally:
                network_usage.private_request.reset(token)
            self.assertEqual(network_usage.snapshot()['bytes']['metadata'], after)
