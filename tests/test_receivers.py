import asyncio
import logging
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest.mock import patch

sys.modules.setdefault("decky", types.SimpleNamespace(
    DECKY_PLUGIN_SETTINGS_DIR="/tmp/solodeck-test-settings",
    DECKY_PLUGIN_RUNTIME_DIR="/tmp/solodeck-test-runtime",
    logger=logging.getLogger("solodeck-test"),
))
import main


class ReceiverTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(main, "SETTINGS_FILE", str(root / "settings.json")))
        self.enterContext(patch.object(main.decky, "DECKY_PLUGIN_SETTINGS_DIR", str(root)))
        binary = root / "receiver"
        binary.write_text('#!/bin/sh\necho "$@"\nexec sleep 30\n')
        binary.chmod(0o700)
        self.enterContext(patch.object(main, "_soloist_bin", return_value=str(binary)))
        self.enterContext(patch.object(main.Plugin, "_sendspin_bin", return_value=str(binary)))
        self.enterContext(patch.object(main.Plugin, "_is_paired", return_value=False))
        self.plugin = main.Plugin()
        self.addAsyncCleanup(self.plugin._unload)

    async def started(self):
        async with asyncio.timeout(3):
            while not self.plugin._daemon_output:
                await asyncio.sleep(0.01)
        return self.plugin._daemon_proc

    async def test_switch_both_ways(self):
        plugin = self.plugin
        plugin._save_settings({"api_key": "saved", "device_name": "Deck"})
        self.assertEqual((await plugin.get_daemon_status())["receiver"], "soloist")
        url = "ws://ma.local:8927/sendspin"
        self.assertTrue((await plugin.select_receiver("sendspin", url))["ok"])
        sendspin = await self.started()
        self.assertEqual(plugin._daemon_output[0], f"daemon --name Deck --log-level INFO --url {url}")
        self.assertFalse((await plugin.start_pairing())["ok"])
        with patch.object(plugin, "_is_paired", return_value=True):
            self.assertTrue((await plugin.select_receiver("soloist", ""))["ok"])
            self.assertIsNotNone(sendspin.returncode)
            await self.started()
            self.assertIn("--api-key saved", plugin._daemon_output[0])
        self.assertEqual(plugin._load_settings()["sendspin_url"], url)

    async def test_reload_and_stop(self):
        plugin = self.plugin
        await plugin.select_receiver("sendspin", "")
        await self.started()
        self.assertNotIn("--url", plugin._daemon_output[0])
        await plugin._unload()
        await plugin._main()
        await self.started()
        await plugin.stop_daemon()
        await plugin._unload()
        await plugin._main()
        self.assertFalse(plugin._daemon_active())

    async def test_preflight_preserves_selection(self):
        plugin = self.plugin
        for url in ("http://server", "ws://host:invalid"):
            self.assertFalse((await plugin.select_receiver("sendspin", url))["ok"])
        self.assertEqual(plugin._load_settings()["receiver"], "soloist")

    async def test_music_assistant_can_be_selected_before_install(self):
        plugin = self.plugin
        with patch.object(plugin, "_sendspin_bin", return_value=None):
            self.assertTrue((await plugin.select_receiver("sendspin", ""))["ok"])
            self.assertFalse((await plugin.start_daemon())["ok"])
        self.assertEqual(plugin._load_settings()["receiver"], "sendspin")
        self.assertFalse(plugin._daemon_active())

    async def test_controls_target_only_our_daemon(self):
        await self.plugin.select_receiver("sendspin", "")
        proc = await self.started()
        with patch.object(main.subprocess, "run") as bus:
            bus.return_value.stdout = "org.mpris.MediaPlayer2.other 1 other"
            self.assertFalse((await self.plugin.sendspin_control("Next"))["ok"])
            bus.assert_called_once()
            bus.return_value.stdout += f"\norg.mpris.MediaPlayer2.sendspin {proc.pid} sendspin"
            self.assertTrue((await self.plugin.sendspin_control("Next"))["ok"])
            args = bus.call_args.args[0]
            self.assertIn("org.mpris.MediaPlayer2.sendspin", args)
            self.assertEqual(args[-1], "Next")
