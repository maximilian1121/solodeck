"""Music Assistant's HTTP API and local DNS-SD discovery."""
import asyncio
import ipaddress
import json
import os
import re
import shlex
import shutil
import ssl
import subprocess
import time
import urllib.error
import urllib.request
from pathlib import Path
from urllib.parse import urlsplit

import certifi
import decky


SENDSPIN_VERSION = "9.1.0"
COMMANDS = {
    "players/all", "players/cmd/volume_set", "players/cmd/volume_mute",
    "players/cmd/play_pause", "players/cmd/next", "players/cmd/previous", "players/cmd/stop",
    "player_queues/get_active_queue", "player_queues/items",
    "player_queues/seek", "player_queues/shuffle", "player_queues/repeat",
    "player_queues/play_media", "player_queues/play_index", "player_queues/delete_item",
    "music/search", "music/browse", "music/albums/album_tracks", "music/playlists/playlist_tracks",
    "music/artists/artist_albums", "music/podcasts/podcast_episodes", "music/favorites/add_item", "music/favorites/remove_item",
    *(f"music/{category}/library_items" for category in
      ("tracks", "albums", "artists", "playlists", "radios", "audiobooks", "podcasts")),
}

PAIRING_CODE = re.compile(r"Pairing required: enter pairing code\s+([0-9]+(?:[ -]+[0-9]+)*)", re.I)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def server_url(url):
    url = url.strip().rstrip("/")
    parsed = urlsplit(url)
    if (parsed.scheme not in ("http", "https") or not parsed.hostname
            or parsed.port == 0 or parsed.username is not None
            or parsed.query or parsed.fragment or "\\" in url
            or any(c.isspace() or ord(c) < 32 for c in url)):
        raise ValueError("Enter the Music Assistant web address, including http:// or https://.")
    return url


def request(url, path, data=None, token=""):
    headers = {"Accept": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    if data is not None:
        headers["Content-Type"] = "application/json"
    opener = urllib.request.build_opener(
        urllib.request.ProxyHandler({}), NoRedirect(),
        urllib.request.HTTPSHandler(context=ssl.create_default_context(cafile=certifi.where())),
    )
    req = urllib.request.Request(
        url + path, data=json.dumps(data).encode() if data is not None else None, headers=headers,
    )
    try:
        with opener.open(req, timeout=8) as response:
            body = response.read(8 * 1024 * 1024 + 1)
            if len(body) > 8 * 1024 * 1024:
                raise ValueError("The Music Assistant response was too large.")
            result = json.loads(body) if body else None
    except urllib.error.HTTPError as err:
        if err.code in (401, 403):
            raise ValueError("Music Assistant denied access. Check your sign-in and permissions.") from None
        if 300 <= err.code < 400:
            raise ValueError("Use the final Music Assistant address shown in your browser.") from None
        try:
            details = json.loads(err.read(8192)).get("details")
        except (ValueError, AttributeError):
            details = None
        raise ValueError(details if isinstance(details, str) else
                         f"Music Assistant returned HTTP {err.code}.") from None
    except (OSError, UnicodeError):
        raise ValueError("Could not reach Music Assistant at this address.") from None
    if isinstance(result, dict) and "error_code" in result:
        raise ValueError(str(result.get("details") or "Music Assistant rejected the command."))
    return result


def command(url, token, name, args):
    return request(url, "/api", {"message_id": "solodeck", "command": name, "args": args}, token)


def parse_discovery(output):
    servers = {}
    for line in output.splitlines():
        fields = line.split(";", 9)
        if len(fields) < 9 or fields[0] != "=" or fields[4] != "_mass._tcp":
            continue
        try:
            address = ipaddress.ip_address(fields[7])
            if address.is_link_local and address.version == 6:
                continue
            host = f"[{address}]" if address.version == 6 else str(address)
            txt = dict(pair.split("=", 1) for pair in
                       shlex.split(fields[9] if len(fields) == 10 else "") if "=" in pair)
            fallback = server_url(f"http://{host}:{int(fields[8])}")
            advertised = txt.get("internal_url") or txt.get("base_url")
            try:
                url = server_url(advertised) if advertised else fallback
            except ValueError:
                url = fallback
        except ValueError:
            continue
        key = txt.get("server_id") or fields[3]
        name = txt.get("server_name") or txt.get("name") or fields[6]
        servers.setdefault(key, {"name": name, "url": url})
    return list(servers.values())


def discover_servers():
    try:
        result = subprocess.run(
            ["avahi-browse", "--resolve", "--terminate", "--parsable", "_mass._tcp"],
            capture_output=True, text=True, errors="replace", timeout=5, check=False,
        )
        return parse_discovery(result.stdout)
    except subprocess.TimeoutExpired as err:
        return parse_discovery((err.stdout or b"").decode("utf-8", "replace"))
    except OSError:
        return []


def sendspin_runtime():
    return Path(decky.DECKY_PLUGIN_RUNTIME_DIR or Path.home() / ".local/share/solodeck") / "sendspin"


class MusicAssistantMixin:
    def _init_music_assistant(self):
        self._sendspin_install_task = None
        self._sendspin_install_error = None
        self._sendspin_pairing_code = None
        self._sendspin_pairing_time = 0.0
        self._sendspin_pairing_state = "waiting"

    async def ma_discover(self):
        return await asyncio.to_thread(discover_servers)

    async def ma_status(self):
        if (self._sendspin_pairing_code
                and time.monotonic() - self._sendspin_pairing_time >= 120):
            self._sendspin_pairing_code = None
            self._sendspin_pairing_state = "expired"
        settings = self._load_settings()
        return {
            "url": settings["ma_url"],
            "device_name": settings["device_name"],
            "signed_in": bool(settings["ma_url"] and settings["ma_token"]),
            "installed": bool(self._sendspin_bin()),
            "installing": bool(self._sendspin_install_task and not self._sendspin_install_task.done()),
            "install_error": self._sendspin_install_error,
            "pairing_code": self._sendspin_pairing_code,
            "pairing_state": self._sendspin_pairing_state,
        }

    async def ma_connect(self, url: str, username: str, password: str, token: str):
        try:
            async with self._receiver_lock:
                settings = self._load_settings()
                if settings["receiver"] != "sendspin":
                    raise ValueError("Select Music Assistant mode first.")
                url = server_url(url)
                info = await asyncio.to_thread(request, url, "/info")
                if not isinstance(info, dict) or not info.get("server_id"):
                    raise ValueError("This address did not identify a Music Assistant server.")
                token = token.strip()
                if not token:
                    login = await asyncio.to_thread(request, url, "/auth/login", {
                        "provider_id": "builtin",
                        "credentials": {"username": username.strip(), "password": password},
                    })
                    token = login.get("token") if isinstance(login, dict) else None
                if not isinstance(token, str) or not token or any(c.isspace() for c in token):
                    raise ValueError("Sign in with a Music Assistant account or a valid access token.")
                await asyncio.to_thread(command, url, token, "players/all", {})
                settings = self._load_settings()
                settings.update(ma_url=url, ma_token=token)
                self._save_settings(settings)
            return {"ok": True}
        except (ValueError, OSError) as err:
            return {"ok": False, "error": str(err)}

    async def ma_disconnect(self):
        async with self._receiver_lock:
            settings = self._load_settings()
            settings.update(ma_url="", ma_token="")
            self._save_settings(settings)
        return {"ok": True}

    async def ma_command(self, name: str, args: dict):
        settings = self._load_settings()
        if settings["receiver"] != "sendspin" or not settings["ma_url"] or not settings["ma_token"]:
            return {"ok": False, "error": "Connect to Music Assistant in settings."}
        if name not in COMMANDS or not isinstance(args, dict):
            return {"ok": False, "error": "Unknown Music Assistant command."}
        try:
            data = await asyncio.to_thread(
                command, settings["ma_url"], settings["ma_token"], name, args,
            )
            return {"ok": True, "data": data}
        except ValueError as err:
            return {"ok": False, "error": str(err)}

    async def ma_install_player(self):
        if self._load_settings()["receiver"] != "sendspin":
            return {"ok": False, "error": "Select Music Assistant mode first."}
        if self._sendspin_install_task and not self._sendspin_install_task.done():
            return {"ok": True}
        bundled = Path(__file__).resolve().parent / "tools" / "uv"
        uv = str(bundled) if os.access(bundled, os.X_OK) else shutil.which("uv")
        if not uv:
            return {"ok": False, "error": "The player installer is missing from this build."}
        self._sendspin_install_error = None
        self._sendspin_install_task = asyncio.create_task(self._install_ma_player(uv))
        return {"ok": True}

    async def _install_ma_player(self, uv):
        root = sendspin_runtime()
        env = self._soloist_environment()
        env.pop("LD_LIBRARY_PATH", None)
        env.update(UV_TOOL_DIR=str(root / "tools"), UV_TOOL_BIN_DIR=str(root / "bin"),
                   UV_PYTHON_INSTALL_DIR=str(root / "python"), UV_CACHE_DIR=str(root / "cache"))
        proc = None
        try:
            proc = await asyncio.create_subprocess_exec(
                uv, "--no-config", "--quiet", "tool", "install", "--python", "3.12",
                "--managed-python", f"sendspin=={SENDSPIN_VERSION}",
                stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.STDOUT,
                start_new_session=True, env=env,
            )
            code = await asyncio.wait_for(proc.wait(), timeout=600)
            if code or not os.access(root / "bin/sendspin", os.X_OK):
                self._sendspin_install_error = "The Deck player could not be installed. Check your internet connection and retry."
                return
            async with self._receiver_lock:
                settings = self._load_settings()
                if settings["receiver"] == "sendspin" and settings["daemon_enabled"]:
                    result = await self._start_receiver()
                    self._daemon_error = result.get("error")
        except (OSError, TimeoutError):
            self._sendspin_install_error = "Player installation could not finish. Retry to resume setup."
        finally:
            if proc is not None and proc.returncode is None:
                await self._stop_process(proc)

    def _update_sendspin_pairing(self, line):
        code = PAIRING_CODE.search(line)
        if code:
            self._sendspin_pairing_code = re.sub(r"[^0-9]", "", code[1])
            self._sendspin_pairing_time = time.monotonic()
            self._sendspin_pairing_state = "code"
            return True
        if re.search(r"\b(?:paired with server|pairing (?:succeeded|successful|complete|completed))\b", line, re.I):
            self._sendspin_pairing_state = "paired"
            self._sendspin_pairing_code = None
        elif re.search(r"\bpairing (?:failed|cancelled|timed out)\b", line, re.I):
            self._sendspin_pairing_state = "failed"
            self._sendspin_pairing_code = None
        return False
