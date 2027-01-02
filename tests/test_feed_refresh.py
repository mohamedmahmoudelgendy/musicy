import unittest
from unittest.mock import patch
import alpha_server
import catalog_service

class FeedRefreshTest(unittest.TestCase):
    def test_manual_refresh_bypasses_origin_cache_then_keeps_new_result(self):
        with patch.object(catalog_service, 'yt') as client:
            def read(query):
                return catalog_service.explore(alpha_server.feed_bucket('qa-explore', query, 900))
            client.return_value.get_explore.return_value = {}
            read({})
            read({})
            read({'refresh': ['1']})
            read({})
            self.assertEqual(client.return_value.get_explore.call_count, 2)
        catalog_service.explore.cache_clear()
