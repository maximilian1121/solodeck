"""Verify the installer understands CI release tags."""
import importlib.util
import io
import json
import unittest
from pathlib import Path
from unittest.mock import patch

spec = importlib.util.spec_from_file_location(
    "solodeck_installer_test",
    Path(__file__).resolve().parents[1] / "install_solodeck.py",
)
installer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(installer)


class InstallerReleaseTests(unittest.TestCase):
    def test_fallback_uses_version_from_ci_tag(self):
        release = {"tag_name": "solodeck-2.0+11", "assets": []}
        response = io.BytesIO(json.dumps(release).encode())
        response.__enter__ = lambda self: self
        response.__exit__ = lambda self, *args: None
        with patch.object(installer.urllib.request, "urlopen", return_value=response):
            url, name = installer.latest_release_zip()
        self.assertEqual(
            url,
            "https://github.com/maximilian1121/solodeck/releases/download/"
            "solodeck-2.0+11/solodeck-v2.0.zip",
        )
        self.assertEqual(name, "solodeck-solodeck-2.0+11.zip")

    def test_fallback_uses_asset_url_when_present(self):
        release = {
            "tag_name": "solodeck-2.0+11",
            "assets": [{"name": "solodeck-v2.0.zip", "browser_download_url": "https://example.test/solodeck-v2.0.zip"}],
        }
        response = io.BytesIO(json.dumps(release).encode())
        response.__enter__ = lambda self: self
        response.__exit__ = lambda self, *args: None
        with patch.object(installer.urllib.request, "urlopen", return_value=response):
            url, name = installer.latest_release_zip()
        self.assertEqual(url, "https://example.test/solodeck-v2.0.zip")
        self.assertEqual(name, "solodeck-v2.0.zip")
