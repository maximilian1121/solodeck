"""Tests for the per-source persistent disk cache and lyrics fetch order."""
import logging
import os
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

import disk_cache
import spotapi_playback


class DiskCacheTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.cache_dir = self.directory.name

    def test_sources_are_independent(self):
        lrcmux = {"ok": True, "sync_type": "WORD_SYNCED", "lines": []}
        spotify = {"ok": True, "sync_type": "LINE_SYNCED", "lines": []}
        tracks = {"ok": True, "items": [{"position": 0}], "next_offset": 30}
        disk_cache.put("lrcmux_lyrics", "spotify:track:abc", lrcmux, self.cache_dir)
        disk_cache.put("spotify_lyrics", "spotify:track:abc", spotify, self.cache_dir)
        disk_cache.put("playlist_tracks", "spotify:playlist:p#0", tracks, self.cache_dir)

        self.assertEqual(disk_cache.get("lrcmux_lyrics", "spotify:track:abc", self.cache_dir), lrcmux)
        self.assertEqual(disk_cache.get("spotify_lyrics", "spotify:track:abc", self.cache_dir), spotify)
        self.assertEqual(disk_cache.get("playlist_tracks", "spotify:playlist:p#0", self.cache_dir), tracks)
        stats = disk_cache.info(self.cache_dir)
        self.assertEqual(stats["lrcmux_lyrics"]["entries"], 1)
        self.assertEqual(stats["spotify_lyrics"]["entries"], 1)
        self.assertEqual(stats["playlist_tracks"]["entries"], 1)
        self.assertEqual(stats["total"]["entries"], 3)

        disk_cache.clear("lrcmux_lyrics", self.cache_dir)
        self.assertIsNone(disk_cache.get("lrcmux_lyrics", "spotify:track:abc", self.cache_dir))
        self.assertEqual(disk_cache.get("playlist_tracks", "spotify:playlist:p#0", self.cache_dir), tracks)

        disk_cache.clear(None, self.cache_dir)
        self.assertEqual(disk_cache.info(self.cache_dir)["total"]["entries"], 0)

    def test_failures_and_corrupt_files_are_not_cached(self):
        disk_cache.put("lrcmux_lyrics", "spotify:track:abc", {"ok": False, "error": "nope"}, self.cache_dir)
        self.assertIsNone(disk_cache.get("lrcmux_lyrics", "spotify:track:abc", self.cache_dir))
        path = disk_cache._entry_path("lrcmux_lyrics", "spotify:track:abc", self.cache_dir)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8") as f:
            f.write("{broken")
        self.assertIsNone(disk_cache.get("lrcmux_lyrics", "spotify:track:abc", self.cache_dir))

    def test_zstd_compression_and_format_interop(self):
        value = {"ok": True, "items": [{"position": i, "item": {"name": "Song " + str(i)}} for i in range(30)]}
        disk_cache.put("playlist_tracks", "spotify:playlist:p#0", value, self.cache_dir, compress=True)
        path = disk_cache._entry_path("playlist_tracks", "spotify:playlist:p#0", self.cache_dir)
        with open(path, "rb") as f:
            self.assertTrue(f.read(4).startswith(disk_cache.ZSTD_MAGIC))
        self.assertEqual(disk_cache.get("playlist_tracks", "spotify:playlist:p#0", self.cache_dir), value)
        self.assertEqual(disk_cache.info(self.cache_dir)["playlist_tracks"]["compressed"], 1)

        mtime = os.path.getmtime(path)
        disk_cache.put("playlist_tracks", "spotify:playlist:p#0", value, self.cache_dir, compress=True)
        self.assertEqual(os.path.getmtime(path), mtime)

        # Existing compressed entries stay readable when compression is off.
        self.assertEqual(disk_cache.get("playlist_tracks", "spotify:playlist:p#0", self.cache_dir, compress=False), value)
        # Existing plain entries are upgraded lazily when compression is on.
        disk_cache.put("album_tracks", "spotify:album:a#0", value, self.cache_dir, compress=False)
        self.assertEqual(disk_cache.get("album_tracks", "spotify:album:a#0", self.cache_dir, compress=True), value)
        self.assertEqual(disk_cache.info(self.cache_dir)["album_tracks"]["compressed"], 1)

    def test_settings_helpers(self):
        self.assertTrue(disk_cache.enabled_for({}))
        self.assertFalse(disk_cache.enabled_for({"lyrics_cache_enabled": False}))
        self.assertFalse(disk_cache.enabled_for({"disk_cache_enabled": False, "lyrics_cache_enabled": True}))
        self.assertTrue(disk_cache.zstd_for({}))
        self.assertFalse(disk_cache.zstd_for({"disk_cache_zstd": False}))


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
            patch.object(disk_cache, "default_cache_dir", return_value=self.directory.name),
            patch.object(self.plugin, "get_track_metadata", AsyncMock(return_value={"name": "Hi"})),
            patch("lrcmux_lyrics.fetch_lrcmux_lyrics", return_value=self.lrcmux_result),
            patch.object(self.plugin, "_spotapi_catalogue", return_value=self.catalogue) as catalogue,
        ):
            result = await self.plugin.get_spotify_lyrics(self.uri)
            self.assertEqual(result, self.lrcmux_result)
            catalogue.assert_not_called()
        self.assertEqual(disk_cache.get("lrcmux_lyrics", self.uri, self.directory.name), self.lrcmux_result)
        self.assertIsNone(disk_cache.get("spotify_lyrics", self.uri, self.directory.name))

    async def test_lrcmux_retried_and_spotify_used_as_fallback(self):
        disk_cache.put("spotify_lyrics", self.uri, self.spotify_result, self.directory.name)
        with (
            patch.object(disk_cache, "default_cache_dir", return_value=self.directory.name),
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
        self.assertEqual(disk_cache.get("lrcmux_lyrics", self.uri, self.directory.name), self.lrcmux_result)

    async def test_spotify_fallback_fetched_and_cached_when_lrcmux_fails(self):
        @asynccontextmanager
        async def catalogue_cm():
            yield (None, self.spotify_client)

        with (
            patch.object(disk_cache, "default_cache_dir", return_value=self.directory.name),
            patch.object(self.plugin, "get_track_metadata", AsyncMock(return_value={"name": "Hi"})),
            patch("lrcmux_lyrics.fetch_lrcmux_lyrics", return_value=None),
            patch("spotapi_playback.LyricsClient", return_value=types.SimpleNamespace(get=self.spotify_client.get)),
            patch.object(self.plugin, "_spotapi_catalogue", catalogue_cm),
        ):
            self.assertEqual((await self.plugin.get_spotify_lyrics(self.uri))["sync_type"], "LINE_SYNCED")
        self.assertEqual(disk_cache.get("spotify_lyrics", self.uri, self.directory.name), self.spotify_result)
        self.assertIsNone(disk_cache.get("lrcmux_lyrics", self.uri, self.directory.name))


if __name__ == "__main__":
    unittest.main()
