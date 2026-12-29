import json
from pathlib import Path
from unittest import TestCase, mock
import catalog_service as server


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

    def test_chart_and_search_contract_match_shared_web_fixture(self):
        fixture = json.loads((Path(__file__).parent / 'fixtures/chart_metadata.json').read_text(encoding='utf-8'))
        song = fixture['providerSong']
        client = mock.Mock()
        client.get_explore.return_value = {'trending': {'items': [song, song]}}
        client.get_charts.side_effect = lambda region: {'videos': [
            {'playlistId': 'fixture-' + region, 'title': fixture['chartTitles'][region]}
        ]}
        client.get_playlist.return_value = {'tracks': [song, song]}
        self.addCleanup(server.explore.cache_clear)
        self.addCleanup(server.browse.cache_clear)
        with mock.patch.object(server, 'yt', return_value=client), mock.patch.object(
            server, 'search_category', side_effect=lambda query, category, limit: [song] if category == 'songs' else []
        ):
            expected = fixture['catalogTrack']
            self.assertEqual(server.search('fixture')['songs']['tracks'], [expected])
            self.assertEqual(server.explore(-1)['trending'], [expected, expected])
            for region in ('EG', 'ZZ'):
                chart = server.browse('charts', region, -1)['playlists'][0]
                self.assertEqual(chart['title'], fixture['chartTitles'][region])
                self.assertEqual(chart['tracks'], [expected, expected])
