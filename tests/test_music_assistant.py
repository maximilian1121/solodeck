import unittest
from unittest.mock import patch

from test_receivers import main
from music_assistant_client import parse_discovery, server_url


class MusicAssistantTests(unittest.IsolatedAsyncioTestCase):
    async def test_connect_validates_and_saves_token_for_selected_server(self):
        plugin = main.Plugin()
        settings = {"receiver": "sendspin", "ma_url": "", "ma_token": ""}
        with (
            patch.object(plugin, "_load_settings", return_value=settings.copy()),
            patch.object(plugin, "_save_settings") as save,
            patch("music_assistant_client.request", side_effect=[
                {"server_id": "local"}, {"success": True, "token": "token"},
            ]) as request,
            patch("music_assistant_client.command", return_value=[]) as command,
        ):
            result = await plugin.ma_connect("http://ma.local:8095/", "deck", "secret", "")
            self.assertTrue(result["ok"])
            request.assert_called_with("http://ma.local:8095", "/auth/login", {
                "provider_id": "builtin", "credentials": {"username": "deck", "password": "secret"},
            })
            command.assert_called_once_with("http://ma.local:8095", "token", "players/all", {})
            self.assertEqual(save.call_args.args[0], {
                "receiver": "sendspin", "ma_url": "http://ma.local:8095", "ma_token": "token",
            })

    async def test_commands_use_saved_server_and_only_work_in_music_assistant_mode(self):
        plugin = main.Plugin()
        settings = {"receiver": "sendspin", "ma_url": "http://ma.local", "ma_token": "token"}
        with (
            patch.object(plugin, "_load_settings", return_value=settings),
            patch("music_assistant_client.command", return_value=[]) as command,
        ):
            self.assertTrue((await plugin.ma_command("players/all", {}))["ok"])
            self.assertFalse((await plugin.ma_command("config/providers", {}))["ok"])
            settings["receiver"] = "soloist"
            self.assertFalse((await plugin.ma_command("players/all", {}))["ok"])
            command.assert_called_once_with("http://ma.local", "token", "players/all", {})

    def test_discovery_deduplicates_interfaces_and_uses_advertised_web_address(self):
        line = ('=;eth0;IPv4;server;_mass._tcp;local;ma.local;192.168.10.2;8095;'
                '"name=Home Music" "internal_url=https://ma.example.net/music"')
        second = '=;eth0;IPv6;second;_mass._tcp;local;ma2.local;fd00::2;8095;'
        self.assertEqual(parse_discovery(f"{line}\n{line}\n{second}"), [
            {"name": "Home Music", "url": "https://ma.example.net/music"},
            {"name": "ma2.local", "url": "http://[fd00::2]:8095"},
        ])
        for url in ("file:///tmp/test", "https://user:pass@example.com", "http://ma/?token=x"):
            with self.assertRaises(ValueError):
                server_url(url)

    async def test_pairing_code_is_current_and_cleared_on_failure(self):
        plugin = main.Plugin()
        settings = {"ma_url": "", "ma_token": "", "device_name": "Deck"}
        with patch.object(plugin, "_load_settings", return_value=settings):
            self.assertTrue(plugin._update_sendspin_pairing(
                "Pairing required: enter pairing code 123-456 on the server.",
            ))
            self.assertEqual((await plugin.ma_status())["pairing_code"], "123456")
            plugin._update_sendspin_pairing("Pairing failed: code mismatch")
            self.assertIsNone((await plugin.ma_status())["pairing_code"])
            self.assertEqual((await plugin.ma_status())["pairing_state"], "failed")
            plugin._update_sendspin_pairing("Paired with server ma-server via dynamic_pairing_code")
            self.assertEqual((await plugin.ma_status())["pairing_state"], "paired")
