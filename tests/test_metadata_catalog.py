import json
from pathlib import Path
import tempfile
import unittest

import metadata_catalog as catalog


class MetadataCatalogTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        root = Path(self.temp.name)
        seed = root / 'seed.json'
        self.artist = {'id': 'yt-UC' + 'a' * 22, 'title': 'Ramy Sabry', 'aliases': ['رامي صبري']}
        self.track = {'id': 'yt-abcdefghijk', 'title': 'أغنية', 'artist': 'Ramy Sabry',
                      'artistId': 'artist:yt:UC' + 'a' * 22, 'albumId': 'yt-MPREb_test'}
        seed.write_text(json.dumps({'artists': [self.artist], 'tracks': [self.track]}), encoding='utf-8')
        catalog.configure(root / 'catalog.sqlite3', seed)

    def tearDown(self):
        catalog._path = catalog._seed = None
        self.temp.cleanup()

    def test_persistent_search_and_links(self):
        before = catalog.snapshot()
        self.assertEqual(len(before['directories']), 1)
        self.assertIn(('artist', self.artist['id']), catalog.search_ids('رامي'))
        self.assertIn(('track', self.track['id']), catalog.search_ids('اغنيه'))
        new = {**self.track, 'id': 'yt-abcdefghijZ', 'title': 'Live recording'}
        catalog.save({'tracks': [new]})
        after = catalog.snapshot()
        directory = next(iter(after['directories'].values()))
        self.assertEqual({row['id'] for row in directory['tracks']}, {self.track['id'], new['id']})
        self.assertIn(('track', new['id']), catalog.search_ids('Live'))

    def test_non_youtube_and_audio_fields_are_not_stored(self):
        catalog.save({'tracks': [
            {'id': 'albumaty-1', 'title': 'Wrong'},
            {**self.track, 'url': 'https://example.invalid/audio', 'blob': 'data'}
        ]})
        tracks = next(iter(catalog.snapshot()['directories'].values()))['tracks']
        self.assertEqual(len(tracks), 1)
        self.assertNotIn('url', tracks[0])
        self.assertNotIn('blob', tracks[0])

    def test_seed_upgrade_preserves_existing_metadata_and_discoveries(self):
        discovered = {**self.track, 'id': 'yt-abcdefghijZ', 'title': 'Live recording'}
        catalog.save({'tracks': [discovered]})
        seed = Path(catalog._seed)
        seed.write_text(json.dumps({'artists': [{**self.artist, 'title': 'Changed seed title'},
                        {'id': 'yt-UC' + 'b' * 22, 'title': 'Another artist'}]}), encoding='utf-8')
        catalog.configure(catalog._path, seed)
        directories = catalog.snapshot()['directories']
        self.assertEqual(directories[self.track['artistId']]['catalogArtist']['title'], 'Ramy Sabry')
        self.assertIn(discovered['id'], {row['id'] for row in directories[self.track['artistId']]['tracks']})
        self.assertIn('artist:yt:UC' + 'b' * 22, directories)
