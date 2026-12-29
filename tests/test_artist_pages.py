from unittest import TestCase, mock
import catalog_service as server


class TestArtistPages(TestCase):
    def setUp(self):
        with server.ARTIST_CURSORS_LOCK:
            server.ARTIST_CURSORS.clear()

    def test_wrong_artist_and_expired_cursor_do_not_request_provider(self):
        token = server.artist_cursor('artist-a', 'albums', {'browseId': 'fixture'})
        with mock.patch.object(server, 'yt') as provider:
            self.assertIsNone(server.artist_album_page('artist-b', token))
            expiry = server.ARTIST_CURSORS[token][0]
            with mock.patch.object(server.time, 'monotonic', return_value=expiry + 1):
                self.assertIsNone(server.artist_album_page('artist-a', token))
            provider.assert_not_called()

    def test_one_song_page_requests_one_continuation_and_changes_cursor(self):
        token = server.artist_cursor('artist-a', 'songs', {'browseId':'fixture'}, 'provider-token')
        provider = mock.Mock()
        contents = [{'fixture': True}]
        parsed = [{'title':'Synthetic song','videoId':'SYNTHETIC01','artists':[{'name':'Synthetic artist'}]}]
        with mock.patch.object(server, 'yt', return_value=provider), \
             mock.patch.object(server, 'nav', return_value=contents), \
             mock.patch.object(server, 'parse_playlist_items', return_value=parsed), \
             mock.patch.object(server, 'get_continuation_token', return_value='next-provider-token'):
            first = server.artist_album_page('artist-a', token)
        provider._send_request.assert_called_once_with('browse', {'continuation':'provider-token'})
        self.assertEqual(first['section'], 'songs')
        self.assertEqual(len(first['items']), 1)
        self.assertNotEqual(first['nextCursor'], token)
        self.assertEqual(first['status'], 'partial')

    def test_provider_loop_stops_without_new_cursor(self):
        token = server.artist_cursor('artist-a', 'songs', {'browseId':'fixture'}, 'same-token')
        with mock.patch.object(server, 'yt'), mock.patch.object(server, 'nav', return_value=[]), \
             mock.patch.object(server, 'parse_playlist_items', return_value=[]), \
             mock.patch.object(server, 'get_continuation_token', return_value='same-token'):
            self.assertIsNone(server.artist_album_page('artist-a', token)['nextCursor'])
