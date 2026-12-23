"""Tests for the per-source persistent lyrics cache and fetch order."""
import asyncio
import logging
import sys
import tempfile
import types
import unittest
from contextlib import asynccontextmanager
from unittest.mock import AsyncMock, patch

sys.modules.setdefault(
    "decky",
    types.SimpleNamespace(
        DECKY_PLUGIN_SETTINGS_DIR="/tmp/solodeck-test-settings",
        DECKY_PLUGIN_RUNTIME_DIR="/tmp/solodeck-test-runtime",
        DECKY_PLUGIN_DIR=".",
        logger=logging.getLogger("solodeck-test"),
    ),
)
sys.path.insert(0, "py_modules")

import lyrics_cache
import spotapi_playback


class LyricsCacheTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.cache_dir = self.directory.name

    def test_sources_are_independent(self):
        lrcmux = {"ok": True, "sync_type": "WORD_SYNCED", "lines": []}
        spotify = {"ok": True, "sync_type": "LINE_SYNCED", "lines": []}
        lyrics_cache.put("lrcmux", "spotify:track:abc", lrcmux, self.cache_dir)
        lyrics_cache.put("spotify", "spotify:track:abc", spotify, self.cache_dir)

        self.assertEqual(lyrics_cache.get("lrcmux", "spotify:track:abc", self.cache_dir), lrcmux)
        self.assertEqual(lyrics_cache.get("spotify", "spotify:track:abc", self.cache_dir), spotify)
        stats = lyrics_cache.info(self.cache_dir)
        self.assertEqual(stats["lrcmux"]["entries"], 1)
        self.assertEqual(stats["spotify"]["entries"], 1)
        self.assertEqual(stats["total"]["entries"], 2)

        lyrics_cache.clear("lrcmux", self.cache_dir)
        self.assertIsNone(lyrics_cache.get("lrcmux", "spotify:track:abc", self.cache_dir))
        self.assertEqual(lyrics_cache.get("spotify", "spotify:track:abc", self.cache_dir), spotify)

        lyrics_cache.clear(None, self.cache_dir)
        self.assertEqual(lyrics_cache.info(self.cache_dir)["total"]["entries"], 0)

    def test_failures_and_corrupt_files_are_not_cached(self):
        lyrics_cache.put("lrcmux", "spotify:track:abc", {"ok": False, "error": "nope"}, self.cache_dir)
        self.assertIsNone(lyrics_cache.get("lrcmux", "spotify:track:abc", self.cache_dir))
        path = lyrics_cache._entry_path("lrcmux", "spotify:track:abc", self.cache_dir)
        import os
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8") as f:
            f.write("{broken")
        self.assertIsNone(lyrics_cache.get("lrcmux", "spotify:track:abc", self.cache_dir))


class Plugin(spotapi_playback.SpotAPIPlaybackMixin):
    def _load_settings(self):
        return {"device_name": "Steam Deck"}

    async def _spotify_cookie(self):
        return "sp_dc=test"

    @asynccontextmanager
    async def _spotapi_catalogue(self):
        yield None, None

    @staticmethod
    def _spotapi_log_failure(operation, error):
        pass


class LyricsFetchOrderTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.plugin = Plugin()
        self.uri = "spotify:track:4iV5W9uYEdYUVa79Axb7Rh"
        self.lrcmux_result = {"ok": True, "sync_type": "WORD_SYNCED", "lines": [{"words": "hi", "start_time_ms": 0}]}
        self.spotify_result = {
            "ok": True,
            "sync_type": "LINE_SYNCED",
            "language": "en",
            "is_rtl": False,
            "lines": [{"start_time_ms": 0, "end_time_ms": 1000, "words": "hi", "syllables": []}],
        }
        self.spotify_client = AsyncMock()
        self.spotify_client.get.return_value = types.SimpleNamespace(
            sync_type="LINE_SYNCED", language="en", is_rtl=False,
            lines=[types.SimpleNamespace(
                start_time_ms=0, end_time_ms=1000, words="hi", syllables=[]
            )],
        )
        self.catalogue = AsyncMock()
        self.catalogue.__aenter__.return_value = (None, self.catalogue)
        self.catalogue.__aexit__.return_value = None

    async def test_lrcmux_succeeds_and_is_cached_without_spotify(self):
        with (
            patch.object(lyrics_cache, "default_cache_dir", return_value=self.directory.name),
            patch.object(self.plugin, "get_track_metadata", AsyncMock(return_value={"name": "Hi"})),
            patch("lrcmux_lyrics.fetch_lrcmux_lyrics", return_value=self.lrcmux_result),
            patch.object(self.plugin, "_spotapi_catalogue", return_value=self.catalogue) as catalogue,
        ):
            result = await self.plugin.get_spotify_lyrics(self.uri)
            self.assertEqual(result, self.lrcmux_result)
            catalogue.assert_not_called()
        self.assertEqual(lyrics_cache.get("lrcmux", self.uri, self.directory.name), self.lrcmux_result)
        self.assertIsNone(lyrics_cache.get("spotify", self.uri, self.directory.name))

    async def test_lrcmux_retried_and_spotify_used_as_fallback(self):
        lyrics_cache.put("spotify", self.uri, self.spotify_result, self.directory.name)
        with (
            patch.object(lyrics_cache, "default_cache_dir", return_value=self.directory.name),
            patch.object(self.plugin, "get_track_metadata", AsyncMock(return_value={"name": "Hi"})),
            patch("lrcmux_lyrics.fetch_lrcmux_lyrics", side_effect=[RuntimeError("timeout"), self.lrcmux_result]) as lrcmux,
            patch.object(self.plugin, "_spotapi_catalogue", return_value=self.catalogue) as catalogue,
        ):
            self.assertEqual(await self.plugin.get_spotify_lyrics(self.uri), self.spotify_result)
            catalogue.assert_not_called()
            self.assertEqual(lrcmux.call_count, 1)

            # A failed lrcmux attempt is not cached, so the next request tries again.
            self.assertEqual(await self.plugin.get_spotify_lyrics(self.uri), self.lrcmux_result)
            self.assertEqual(lrcmux.call_count, 2)
        self.assertEqual(lyrics_cache.get("lrcmux", self.uri, self.directory.name), self.lrcmux_result)

    async def test_spotify_fallback_fetched_and_cached_when_lrcmux_fails(self):
        @asynccontextmanager
        async def catalogue_cm():
            yield (None, self.spotify_client)

        with (
            patch.object(lyrics_cache, "default_cache_dir", return_value=self.directory.name),
            patch.object(self.plugin, "get_track_metadata", AsyncMock(return_value={"name": "Hi"})),
            patch("lrcmux_lyrics.fetch_lrcmux_lyrics", return_value=None),
            patch("spotapi_playback.LyricsClient", return_value=types.SimpleNamespace(get=self.spotify_client.get)),
            patch.object(self.plugin, "_spotapi_catalogue", catalogue_cm),
        ):
            self.assertEqual((await self.plugin.get_spotify_lyrics(self.uri))["sync_type"], "LINE_SYNCED")
        self.assertEqual(lyrics_cache.get("spotify", self.uri, self.directory.name), self.spotify_result)
        self.assertIsNone(lyrics_cache.get("lrcmux", self.uri, self.directory.name))


if __name__ == "__main__":
    unittest.main()
