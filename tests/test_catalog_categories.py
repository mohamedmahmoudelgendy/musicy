from unittest import TestCase, mock
import alpha_server as server


class TestSearchCategories(TestCase):
    def test_failure_in_songs_keeps_artists_albums_and_state(self):
        def provider(query, category, limit):
            self.assertEqual(query, 'Synthetic performer')
            self.assertGreater(limit, 0)
            if category == 'songs':
                raise RuntimeError('fixture failure')
            if category == 'albums':
                return []
            return [{'browseId': 'UCxxxxxxxxxxxxxxxxxxxxxx', 'artist': 'Synthetic performer'}]

        with mock.patch.object(server, 'search_category', side_effect=provider):
            result = server.search('Synthetic performer')
        self.assertEqual(len(result['artists']), 1)
        self.assertEqual(result['songs']['tracks'], [])
        self.assertEqual(result['categoryStates'], {'artists': 'ready', 'songs': 'unavailable', 'albums': 'empty'})

    def test_all_failed_is_distinct_from_valid_empty(self):
        with mock.patch.object(server, 'search_category', side_effect=RuntimeError):
            with self.assertRaisesRegex(RuntimeError, 'metadata unavailable'):
                server.search('Synthetic missing')
        with mock.patch.object(server, 'search_category', return_value=[]):
            self.assertEqual(set(server.search('Synthetic missing')['categoryStates'].values()), {'empty'})
