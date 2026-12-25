import os
import sys

plugin_dir = os.path.dirname(os.path.realpath(__file__))
# Decky loads main.py via importlib without putting its directory on sys.path.
# Add it explicitly so the plugin's sibling modules are importable.
if plugin_dir not in sys.path:
    sys.path.insert(0, plugin_dir)
sys.path.insert(0, os.path.join(plugin_dir, "py_modules"))

# Decky's frozen Python may include html but omit html.parser. Supply the
# parser without replacing an already-loaded standard-library package.
stdlib_fallback = os.path.join(plugin_dir, "vendor", "python-stdlib")
sys.path.append(stdlib_fallback)
import html
html_fallback = os.path.join(stdlib_fallback, "html")
if html_fallback not in html.__path__:
    html.__path__.append(html_fallback)

import asyncio
import json
import shutil
from urllib.parse import urlsplit
import signal
import ssl
import subprocess
import tarfile
import tempfile
import time
import urllib.error
import urllib.request
from collections import deque


import certifi
from spotapi import AsyncClient
from music_assistant_client import MusicAssistantMixin, sendspin_runtime
from spotapi_adapter import SpotAPIAdapterMixin
from spotapi_playback import SpotAPIPlaybackMixin
from spotify_paste_server import SpotifyPasteServerMixin

import decky

# Spotify Soloist download archive. Override with SOLOIST_RELEASE_URL for
# local/offline testing (e.g. a file:// URL to a local tarball).
SOLOIST_RELEASE_URL = os.environ.get(
    "SOLOIST_RELEASE_URL",
    "https://soloist-builds.spotifycdn.com/soloist_release_x86_64.tar.gz",
)

# The plugin's own configuration lives under the settings dir Decky manages.
SETTINGS_FILE = os.path.join(decky.DECKY_PLUGIN_SETTINGS_DIR, "settings.json")
DEFAULT_DEVICE_NAME = "solodeck"

# Download status phases.
DL_IDLE = "idle"
DL_DOWNLOADING = "downloading"
DL_EXTRACTING = "extracting"
DL_DONE = "done"
DL_FAILED = "failed"

# How much process output to keep for the UI. Soloist prints progress lines
# while it waits for the device to be picked in the Spotify app and while the
# daemon is running.
OUTPUT_LINES = 200

# The daemon is supervised: an unexpected exit is restarted after a short
# delay. A process that dies almost immediately (bad key, another instance
# holding the data directory, expired build) is not restarted, because that
# would just loop and spam the log.
DAEMON_RESTART_DELAY = 3.0
DAEMON_MIN_UPTIME = 10.0
SOLOIST_WS_PORT = 35797

# After soloist exits with code 0 from --pair, it may need a moment to flush
# the session to disk before _is_paired() reports true. Poll briefly.
PAIRED_POLL_INTERVAL = 0.5
PAIRED_POLL_TIMEOUT = 5.0


def _soloist_root() -> str:
    # Persistent runtime data dir, outside the plugin folder so a downloaded
    # soloist survives plugin updates/reinstalls.
    root = decky.DECKY_PLUGIN_RUNTIME_DIR or os.path.join(
        os.path.expanduser("~"), ".local", "share", "solodeck"
    )
    return os.path.join(root, "soloist")


def _soloist_bin() -> str:
    return os.path.join(_soloist_root(), "soloist")


class Plugin(SpotAPIAdapterMixin, SpotAPIPlaybackMixin, SpotifyPasteServerMixin, MusicAssistantMixin):
    def __init__(self):
        self._pairing_task: asyncio.Task | None = None
        self._pairing_proc: asyncio.subprocess.Process | None = None
        self._pairing_output: deque[str] = deque(maxlen=OUTPUT_LINES)
        self._pairing_exit_code: int | None = None
        self._pairing_error: str | None = None
        self._pairing_cancelled = False

        self._receiver_lock = asyncio.Lock()
        self._daemon_task: asyncio.Task | None = None
        self._daemon_proc: asyncio.subprocess.Process | None = None
        self._daemon_output: deque[str] = deque(maxlen=OUTPUT_LINES)
        self._daemon_exit_code: int | None = None
        self._daemon_error: str | None = None
        self._daemon_stopping = False
        self._daemon_started_at: float | None = None
        self._daemon_restarts = 0

        self._download_task: asyncio.Task | None = None
        self._download_progress = {
            "status": DL_IDLE,
            "downloaded": 0,
            "total": 0,
            "percent": 0,
            "error": None,
        }

        self._spotify_session_cookie: str | None = None
        self._spotify_restore_lock = asyncio.Lock()
        self._init_spotify_paste_server()
        self._init_music_assistant()

    async def _main(self):
        settings = self._load_settings()
        if settings["daemon_enabled"] and (settings["receiver"] == "sendspin" or self._is_paired()):
            result = await self.start_daemon()
            self._daemon_error = result.get("error")
        self._warm_task = asyncio.create_task(self._warm_player_loop())

    # Where soloist is expected to live after the user downloads it.
    async def get_soloist_status(self) -> dict:
        path = _soloist_bin()
        installed = os.path.isfile(path)
        version = None
        if installed:
            try:
                version = await asyncio.to_thread(self._read_soloist_version)
            except Exception:
                version = None
        return {
            "installed": installed,
            "version": version,
            "path": path,
        }

    async def get_soloist_version(self) -> str:
        path = _soloist_bin()
        if not os.path.isfile(path):
            raise RuntimeError(f"soloist is not downloaded yet (expected at {path})")
        return await asyncio.to_thread(self._read_soloist_version)

    def _read_soloist_version(self) -> str:
        path = _soloist_bin()
        result = subprocess.run(
            [path, "--version"], capture_output=True, text=True, timeout=10
        )
        return result.stdout.strip()

    # Build metadata baked in by build.py.
    async def get_build_info(self) -> dict:
        package_json = os.path.join(decky.DECKY_PLUGIN_DIR, "package.json")
        with open(package_json, "r", encoding="utf-8") as f:
            metadata = json.load(f)

        build_time = metadata.get("build_time")
        age_days = (time.time() - build_time) / 86400 if build_time else None

        return {
            "version": metadata.get("version"),
            "build_time": build_time,
            "release_run": metadata.get("release_run"),
            "age_days": age_days,
        }

    async def open_spotify_paste_link(self, url: str) -> dict:
        status = await self.get_spotify_paste_status()
        if not status.get("expires_in") or not any(
            entry["url"] == url for entry in status.get("urls", [])
        ):
            return {"ok": False, "error": "This temporary link is no longer active."}

        if not sys.platform.startswith("linux") or not shutil.which("xdg-open"):
            return {"ok": False, "use_system_browser": True}

        env = self._soloist_environment()
        runtime_dir = env.get("XDG_RUNTIME_DIR")
        if runtime_dir and os.path.exists(os.path.join(runtime_dir, "bus")):
            env.setdefault("DBUS_SESSION_BUS_ADDRESS", f"unix:path={runtime_dir}/bus")
        try:
            process = await asyncio.create_subprocess_exec(
                "xdg-open", url, env=env,
                stdin=asyncio.subprocess.DEVNULL,
                stdout=asyncio.subprocess.DEVNULL,
                stderr=asyncio.subprocess.DEVNULL,
            )
            return_code = await asyncio.wait_for(process.wait(), timeout=1)
        except asyncio.TimeoutError:
            # Some desktop launchers stay alive while the browser is open.
            return {"ok": True}
        except OSError:
            return {"ok": False, "use_system_browser": True}
        return {"ok": True} if return_code == 0 else {"ok": False, "use_system_browser": True}

    # The config centre reads this on mount so the API key field is prefilled.
    async def get_config(self) -> dict:
        settings = self._load_settings()
        return {
            "api_key": settings["api_key"],
            "device_name": settings["device_name"],
            "paired": self._is_paired(),
        }

    async def save_api_key(self, api_key: str) -> dict:
        key = (api_key or "").strip()
        if not key:
            return {"ok": False, "error": "Enter your Spotify Soloist API key first."}

        settings = self._load_settings()
        settings["api_key"] = key
        self._save_settings(settings)
        decky.logger.info("Saved Spotify Soloist API key")
        return {"ok": True}

    async def save_device_name(self, device_name: str) -> dict:
        name = (device_name or "").strip()
        if not name:
            return {"ok": False, "error": "Enter your Spotify Soloist API key first."}

        settings = self._load_settings()
        settings["device_name"] = name
        self._save_settings(settings)
        decky.logger.info(f"Saved Soloist device name: {name}")
        return {"ok": True}

    # --- Disk cache management ---------------------------------------------

    async def get_cache_info(self) -> dict:
        import disk_cache

        stats = disk_cache.info()
        settings = self._load_settings()
        stats["enabled"] = disk_cache.enabled_for(settings)
        stats["zstd"] = disk_cache.zstd_for(settings)
        stats["zstd_available"] = disk_cache.zstd_available()
        return stats

    async def clear_cache(self, source: str = "") -> dict:
        import disk_cache

        source = (source or "").strip().lower()
        if source and source not in disk_cache.SOURCES:
            return {"ok": False, "error": "Unknown cache source."}
        await asyncio.to_thread(disk_cache.clear, source or None)
        return {"ok": True}

    async def save_cache_enabled(self, enabled: bool) -> dict:
        settings = self._load_settings()
        settings["disk_cache_enabled"] = bool(enabled)
        settings["lyrics_cache_enabled"] = bool(enabled)
        self._save_settings(settings)
        return {"ok": True}

    async def save_cache_zstd(self, enabled: bool) -> dict:
        settings = self._load_settings()
        settings["disk_cache_zstd"] = bool(enabled)
        self._save_settings(settings)
        return {"ok": True}

    # --- Spotify account authentication -----------------------------------

    async def _spotify_cookie(self) -> str | None:
        # Restore an opted-in plaintext session on demand, so QAM/library calls
        # work even when the user has not opened the config screen this launch.
        if self._spotify_session_cookie:
            return self._spotify_session_cookie
        async with self._spotify_restore_lock:
            if self._spotify_session_cookie:
                return self._spotify_session_cookie
            try:
                cookie = await asyncio.to_thread(
                    lambda: open(
                        self._spotify_plaintext_session_path(), encoding="utf-8"
                    ).read().strip()
                )
            except OSError:
                return None
            if not cookie:
                return None
            result = await self.connect_spotify(cookie)
            return self._spotify_session_cookie if result.get("ok") else None

    async def get_auth_status(self) -> bool:
        # Presence does not guarantee that Spotify still accepts the session.
        return bool(await self._spotify_cookie())

    async def _validate_spotify_cookie(self, cookie: str) -> dict:
        value = (cookie or "").strip()
        if value.startswith("sp_dc="):
            value = value[6:]
        if not value or any(c in value for c in "\r\n;"):
            return {"ok": False, "error": "Enter the sp_dc cookie value only."}
        value = "sp_dc=" + value
        try:
            client = await asyncio.wait_for(AsyncClient.from_cookies(value), timeout=30)
            await client.close()
        except asyncio.TimeoutError:
            return {"ok": False, "error": "Spotify took too long to respond. Check your connection and try again."}
        except Exception:
            # Upstream error details can contain credentials; do not log them.
            return {"ok": False, "error": "Could not connect to Spotify. Check the cookie and your internet connection, then try again."}
        return {"ok": True, "cookie": value}

    async def connect_spotify(self, cookie: str) -> dict:
        result = await self._validate_spotify_cookie(cookie)
        if not result.get("ok"):
            return result
        self._spotify_session_cookie = result["cookie"]
        await self._reset_spotify_client()
        await self._reset_player()
        return {"ok": True, "persistent": False}

    def _spotify_password_store(self):
        # This file contains only password-encrypted data, separate from settings.
        from spotify_password_store import PasswordSessionStore
        return PasswordSessionStore(os.path.join(decky.DECKY_PLUGIN_SETTINGS_DIR, "spotify-session.enc"))

    async def get_spotify_saved_session_status(self) -> dict:
        try:
            encrypted = await asyncio.to_thread(self._spotify_password_store().exists)
            plaintext = await asyncio.to_thread(os.path.isfile, self._spotify_plaintext_session_path())
            return {"saved": encrypted or plaintext, "encrypted": encrypted, "unencrypted": plaintext}
        except Exception:
            return {"saved": False, "error": "Could not check the saved Spotify session."}

    def _spotify_plaintext_session_path(self) -> str:
        return os.path.join(decky.DECKY_PLUGIN_SETTINGS_DIR, "spotify-session.txt")

    async def save_spotify_session_unencrypted(self) -> dict:
        cookie = await self._spotify_cookie()
        if not cookie:
            return {"ok": False, "error": "Connect your Spotify account first."}
        path = self._spotify_plaintext_session_path()
        try:
            def write_session():
                os.makedirs(os.path.dirname(path), mode=0o700, exist_ok=True)
                temporary = path + ".tmp"
                fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
                try:
                    with os.fdopen(fd, "w", encoding="utf-8") as output:
                        output.write(cookie)
                        output.flush()
                        os.fsync(output.fileno())
                    os.replace(temporary, path)
                finally:
                    if os.path.exists(temporary):
                        os.unlink(temporary)
            await asyncio.to_thread(write_session)
            return {"ok": True, "encrypted": False}
        except OSError:
            return {"ok": False, "error": "Could not save the Spotify session."}

    async def unlock_spotify_session_unencrypted(self) -> dict:
        path = self._spotify_plaintext_session_path()
        try:
            cookie = await asyncio.to_thread(lambda: open(path, encoding="utf-8").read().strip())
        except OSError:
            return {"ok": False, "error": "No readable saved Spotify session was found."}
        return await self.connect_spotify(cookie)

    async def save_spotify_session(self, password: str) -> dict:
        cookie = await self._spotify_cookie()
        if not cookie:
            return {"ok": False, "error": "Connect your Spotify account first."}
        if not isinstance(password, str) or not password:
            return {"ok": False, "error": "Enter a password to protect the saved session."}
        try:
            await asyncio.to_thread(self._spotify_password_store().save, cookie, password)
            return {"ok": True}
        except Exception:
            # Never expose password, cookie, or cryptographic exception details.
            return {"ok": False, "error": "Could not save the protected Spotify session."}

    async def unlock_spotify_session(self, password: str) -> dict:
        if not isinstance(password, str) or not password:
            return {"ok": False, "error": "Enter your session password."}
        try:
            cookie = await asyncio.to_thread(self._spotify_password_store().unlock, password)
        except Exception:
            return {"ok": False, "error": "Could not unlock the saved session. Check your password and try again."}
        # Validate with Spotify before presenting the restored account as connected.
        return await self.connect_spotify(cookie)

    async def forget_spotify_session(self) -> dict:
        try:
            await asyncio.to_thread(self._spotify_password_store().clear)
            try:
                os.unlink(self._spotify_plaintext_session_path())
            except FileNotFoundError:
                pass
            return {"ok": True}
        except Exception:
            return {"ok": False, "error": "Could not remove the saved Spotify session."}

    async def logout_spotify(self) -> dict:
        await self._stop_spotify_paste_server()
        self._spotify_session_cookie = None
        await self._reset_spotify_client()
        await self._reset_player()
        return {"ok": True}

    async def _unload(self) -> None:
        if self._sendspin_install_task is not None:
            self._sendspin_install_task.cancel()
            await asyncio.gather(self._sendspin_install_task, return_exceptions=True)
        await self._shutdown_daemon()
        task = getattr(self, "_warm_task", None)
        if task is not None:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        await self._stop_spotify_paste_server()
        self._spotify_session_cookie = None
        await self._reset_spotify_client()
        await self._reset_player()

    # --- soloist download -------------------------------------------------

    async def get_download_status(self) -> dict:
        return dict(self._download_progress)

    async def download_soloist(self) -> dict:
        if self._download_task is not None and not self._download_task.done():
            return {"ok": False, "error": "Soloist download already in progress."}

        self._download_progress = {
            "status": DL_DOWNLOADING,
            "downloaded": 0,
            "total": 0,
            "percent": 0,
            "error": None,
        }
        self._download_task = asyncio.create_task(self._download_soloist())
        decky.logger.info("Downloading Spotify Soloist")
        return {"ok": True}

    async def _download_soloist(self) -> None:
        # Keep network reads and archive extraction off Decky's event loop so
        # get_download_status can report progress while this work is running.
        await asyncio.to_thread(self._download_soloist_sync, self._download_progress)

    def _download_soloist_sync(self, progress: dict) -> None:
        try:
            root = _soloist_root()
            os.makedirs(root, exist_ok=True)
            with tempfile.TemporaryDirectory(prefix="solodeck-soloist-") as tmpdir:
                tarball = os.path.join(tmpdir, "soloist.tar.gz")

                # Download.
                progress["status"] = DL_DOWNLOADING
                decky.logger.info(f"Downloading soloist from {SOLOIST_RELEASE_URL}")
                tls = ssl.create_default_context()
                # Decky's packaged Python can lack OpenSSL's default CA bundle.
                # Preserve an explicitly configured trust store for private mirrors.
                if not (os.environ.get("SSL_CERT_FILE") or os.environ.get("SSL_CERT_DIR")):
                    tls.load_verify_locations(cafile=certifi.where())
                with urllib.request.urlopen(SOLOIST_RELEASE_URL, timeout=30, context=tls) as resp:
                    total = resp.headers.get("content-length")
                    try:
                        progress["total"] = max(0, int(total)) if total else 0
                    except ValueError:
                        progress["total"] = 0
                    with open(tarball, "wb") as out:
                        while True:
                            chunk = resp.read(65536)
                            if not chunk:
                                break
                            out.write(chunk)
                            progress["downloaded"] += len(chunk)
                            if progress["total"]:
                                progress["percent"] = min(100, int(
                                    progress["downloaded"] * 100 / progress["total"]
                                ))

                # Extract.
                progress["status"] = DL_EXTRACTING
                progress["percent"] = 0
                extract_dir = os.path.join(tmpdir, "extract")
                os.makedirs(extract_dir, exist_ok=True)
                with tarfile.open(tarball, "r:gz") as tar:
                    tar.extractall(extract_dir)

                # The tarball contains a top-level `soloist` executable (and
                # possibly other files). Find it and install it.
                found = None
                for dirpath, _dirnames, filenames in os.walk(extract_dir):
                    for name in filenames:
                        candidate = os.path.join(dirpath, name)
                        if os.access(candidate, os.X_OK) and name != "soloist.tar.gz":
                            found = candidate
                            break
                    if found:
                        break
                if not found:
                    raise RuntimeError("soloist executable not found in download archive")

                final_bin = _soloist_bin()
                shutil.move(found, final_bin)
                os.chmod(final_bin, 0o755)

            progress["status"] = DL_DONE
            progress["percent"] = 100
            decky.logger.info(f"Soloist downloaded and installed to {final_bin}")
        except Exception as e:
            progress["status"] = DL_FAILED
            if isinstance(getattr(e, "reason", e), ssl.SSLCertVerificationError):
                progress["error"] = (
                    "Soloist’s download certificate could not be verified. "
                    "Check this PC’s clock and trusted CA certificates, then retry."
                )
            else:
                progress["error"] = str(e)
            decky.logger.error(f"Soloist download failed: {e}")

    # --- soloist pairing ---------------------------------------------------

    async def start_pairing(self, api_key: str | None = None) -> dict:
        async with self._receiver_lock:
            if self._load_settings()["receiver"] != "soloist":
                return {"ok": False, "error": "Select Spotify in General first."}
            return await self._start_pairing(api_key)

    async def _start_pairing(self, api_key: str | None = None) -> dict:
        if self._pairing_running():
            return {"ok": False, "error": "Pairing is already in progress."}

        status = await self.get_soloist_status()
        if not status["installed"]:
            return {"ok": False, "error": "Soloist is not downloaded yet. Click \"Download Soloist\" first."}

        if api_key is not None:
            saved = await self.save_api_key(api_key)
            if not saved["ok"]:
                return saved

        settings = self._load_settings()
        if not settings["api_key"]:
            return {"ok": False, "error": "Enter your Spotify Soloist API key first."}

        # Pairing clears the stored session, and soloist refuses to share its
        # data directory with a running daemon, so stop it first.
        await self._shutdown_daemon()

        args = [
            status["path"],
            "--device-name",
            settings["device_name"],
            "--api-key",
            settings["api_key"],
            "--pair",
        ]

        self._pairing_output.clear()
        self._pairing_exit_code = None
        self._pairing_error = None
        self._pairing_cancelled = False

        try:
            proc = await asyncio.create_subprocess_exec(
                *args,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.STDOUT,
                start_new_session=True,
                env=self._soloist_environment(),
            )
        except Exception as e:
            decky.logger.error(f"Failed to start soloist pairing: {e}")
            return {"ok": False, "error": str(e)}

        self._pairing_proc = proc
        self._pairing_task = asyncio.create_task(self._run_pairing(proc))
        decky.logger.info(f"Started Spotify pairing as '{settings['device_name']}'")
        return {"ok": True}

    async def get_pairing_status(self) -> dict:
        return {
            "running": self._pairing_running(),
            "cancelled": self._pairing_cancelled,
            "exit_code": self._pairing_exit_code,
            "output": list(self._pairing_output),
            "error": self._pairing_error,
        }

    async def cancel_pairing(self) -> dict:
        proc = self._pairing_proc
        if proc is None or proc.returncode is not None:
            return {"ok": True}

        decky.logger.info("Cancelling Spotify pairing")
        self._pairing_cancelled = True
        await self._stop_process(proc)
        return {"ok": True}

    # --- soloist daemon ----------------------------------------------------

    async def get_daemon_status(self) -> dict:
        proc = self._daemon_proc
        pid = proc.pid if proc is not None else None
        uptime = None
        if self._daemon_started_at is not None:
            uptime = time.time() - self._daemon_started_at
        settings = self._load_settings()
        return {
            "receiver": settings["receiver"],
            "sendspin_url": settings["sendspin_url"],
            "running": self._daemon_active(),
            "enabled": settings.get("daemon_enabled", True),
            "paired": self._is_paired(),
            "pid": pid,
            "exit_code": self._daemon_exit_code,
            "error": self._daemon_error,
            "output": list(self._daemon_output),
            "restarts": self._daemon_restarts,
            "uptime": uptime,
        }

    async def sendspin_control(self, action: str) -> dict:
        if action not in ("Previous", "PlayPause", "Next"):
            return {"ok": False, "error": "Unknown playback command."}
        proc = self._daemon_proc
        if not proc or proc.returncode is not None or self._load_settings()["receiver"] != "sendspin":
            return {"ok": False, "error": "Sendspin is stopped."}

        # Only address the MPRIS service owned by our child, never another player.
        def control():
            def bus(*args):
                return subprocess.run(
                    ["busctl", "--user", "--no-pager", *args],
                    env=self._soloist_environment(), capture_output=True,
                    text=True, timeout=3, check=True,
                ).stdout

            for line in bus("--no-legend", "list").splitlines():
                fields = line.split()
                if (len(fields) >= 2 and fields[0].startswith("org.mpris.MediaPlayer2.")
                        and fields[1] == str(proc.pid)):
                    bus("call", fields[0], "/org/mpris/MediaPlayer2",
                        "org.mpris.MediaPlayer2.Player", action)
                    return {"ok": True}
            return {"ok": False, "error": "Connect Music Assistant and enable Sendspin MPRIS controls."}

        try:
            return await asyncio.to_thread(control)
        except (OSError, subprocess.SubprocessError):
            return {"ok": False, "error": "Could not reach Sendspin over the session bus."}

    def _sendspin_bin(self):
        bundled = str(sendspin_runtime() / "bin/sendspin")
        return shutil.which(bundled) or shutil.which("sendspin") or shutil.which(
            os.path.expanduser("~/.local/bin/sendspin")
        )

    async def select_receiver(self, receiver: str, url: str) -> dict:
        async with self._receiver_lock:
            if receiver not in ("soloist", "sendspin"):
                return {"ok": False, "error": "Unknown receiver."}
            if self._pairing_running():
                return {"ok": False, "error": "Finish or cancel Spotify pairing first."}
            if receiver == "sendspin":
                url = url.strip()
                if url:
                    try:
                        parsed = urlsplit(url)
                        if (parsed.scheme not in ("ws", "wss") or not parsed.hostname
                                or parsed.username is not None or parsed.port == 0
                                or parsed.query or parsed.fragment or "\\" in url
                                or any(c.isspace() or ord(c) < 32 for c in url)):
                            raise ValueError
                    except ValueError:
                        return {"ok": False, "error": "Enter a ws:// or wss:// server URL."}

            await self._shutdown_daemon()
            settings = self._load_settings()
            settings["receiver"] = receiver
            if receiver == "sendspin":
                settings["sendspin_url"] = url
            settings["daemon_enabled"] = True
            self._save_settings(settings)
            self._daemon_output.clear()
            self._daemon_error = self._daemon_exit_code = None
            if receiver == "sendspin":
                await self._reset_player()
                if not self._sendspin_bin():
                    return {"ok": True}
            elif not self._is_paired():
                # Leave Soloist selected so the user can complete setup.
                return {"ok": True}
            result = await self._start_receiver()
            self._daemon_error = result.get("error")
            return result

    async def start_daemon(self) -> dict:
        async with self._receiver_lock:
            return await self._start_receiver()

    async def _start_receiver(self) -> dict:
        if self._daemon_active():
            return {"ok": True}
        if self._load_settings()["receiver"] == "sendspin":
            if not self._sendspin_bin():
                return {"ok": False, "error": "Install the Deck player from Music Assistant settings."}
        else:
            if not os.path.isfile(_soloist_bin()):
                return {"ok": False, "error": "Download Soloist first."}
            if not self._is_paired():
                return {"ok": False, "error": "Pair this device with Spotify first."}

        self._set_daemon_enabled(True)
        self._daemon_output.clear()
        self._daemon_exit_code = None
        self._daemon_error = None
        self._daemon_restarts = 0
        self._daemon_stopping = False

        self._daemon_task = asyncio.create_task(self._daemon_supervisor())
        decky.logger.info("Starting receiver")
        return {"ok": True}

    async def stop_daemon(self) -> dict:
        async with self._receiver_lock:
            return await self._stop_daemon()

    async def _stop_daemon(self) -> dict:
        self._set_daemon_enabled(False)
        await self._shutdown_daemon()
        self._daemon_exit_code = None
        self._daemon_error = None
        decky.logger.info("Stopped receiver")
        return {"ok": True}

    async def restart_daemon(self) -> dict:
        async with self._receiver_lock:
            await self._shutdown_daemon()
            return await self._start_receiver()

    # --- internal helpers --------------------------------------------------

    def _data_dir(self) -> str:
        # soloist's default Linux data directory (see its storage options).
        xdg = os.environ.get("XDG_DATA_HOME")
        if xdg:
            return os.path.join(xdg, "soloist")
        return os.path.join(os.path.expanduser("~"), ".local", "share", "soloist")

    def _is_paired(self) -> bool:
        # A successful pairing stores the Spotify user's data below
        # settings/Users; before pairing that directory does not exist.
        users = os.path.join(self._data_dir(), "settings", "Users")
        try:
            return any(os.scandir(users))
        except OSError:
            return False

    async def _wait_for_paired(self) -> bool:
        # soloist may need a moment to flush the session to disk after it
        # exits from --pair. Poll _is_paired() briefly instead of failing
        # on the first check.
        deadline = time.monotonic() + PAIRED_POLL_TIMEOUT
        while time.monotonic() < deadline:
            if self._is_paired():
                return True
            await asyncio.sleep(PAIRED_POLL_INTERVAL)
        return self._is_paired()

    def _load_settings(self) -> dict:
        settings = {
            "api_key": "",
            "device_name": DEFAULT_DEVICE_NAME,
            "receiver": "soloist",
            "sendspin_url": "",
            "ma_url": "",
            "ma_token": "",
            "daemon_enabled": True,
            "disk_cache_enabled": True,
            "disk_cache_zstd": True,
        }
        try:
            with open(SETTINGS_FILE, "r", encoding="utf-8") as f:
                data = json.load(f)
        except (FileNotFoundError, json.JSONDecodeError):
            return settings

        if isinstance(data, dict):
            if data.get("receiver") == "sendspin":
                settings["receiver"] = "sendspin"
            for key in ("sendspin_url", "ma_url", "ma_token"):
                if isinstance(data.get(key), str):
                    settings[key] = data[key]
            if isinstance(data.get("api_key"), str):
                settings["api_key"] = data["api_key"]
            if isinstance(data.get("device_name"), str) and data["device_name"].strip():
                settings["device_name"] = data["device_name"].strip()
            if isinstance(data.get("daemon_enabled"), bool):
                settings["daemon_enabled"] = data["daemon_enabled"]
            if isinstance(data.get("disk_cache_enabled"), bool):
                settings["disk_cache_enabled"] = data["disk_cache_enabled"]
            elif isinstance(data.get("lyrics_cache_enabled"), bool):
                settings["disk_cache_enabled"] = data["lyrics_cache_enabled"]
            if isinstance(data.get("disk_cache_zstd"), bool):
                settings["disk_cache_zstd"] = data["disk_cache_zstd"]
        return settings

    def _save_settings(self, settings: dict) -> None:
        os.makedirs(decky.DECKY_PLUGIN_SETTINGS_DIR, exist_ok=True)
        tmp = SETTINGS_FILE + ".tmp"
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(settings, f, indent=2)
            f.write("\n")
        os.replace(tmp, SETTINGS_FILE)

    def _set_daemon_enabled(self, enabled: bool) -> None:
        settings = self._load_settings()
        if settings["daemon_enabled"] != enabled:
            settings["daemon_enabled"] = enabled
            self._save_settings(settings)

    def _pairing_running(self) -> bool:
        return self._pairing_task is not None and not self._pairing_task.done()

    def _daemon_active(self) -> bool:
        proc = self._daemon_proc
        if proc is not None and proc.returncode is None:
            return True
        return self._daemon_task is not None and not self._daemon_task.done()

    def _soloist_environment(self) -> dict[str, str]:
        env = os.environ.copy()
        if not env.get("XDG_RUNTIME_DIR"):
            runtime_dir = f"/run/user/{os.getuid()}"
            if os.path.isdir(runtime_dir):
                env["XDG_RUNTIME_DIR"] = runtime_dir
                decky.logger.info(
                    f"Using user runtime directory for Soloist audio: {runtime_dir}"
                )
            else:
                decky.logger.warning(
                    "XDG_RUNTIME_DIR is unset and the user runtime directory "
                    f"{runtime_dir} does not exist; Soloist may not reach PipeWire"
                )
        return env

    async def _run_pairing(self, proc: asyncio.subprocess.Process) -> None:
        try:
            assert proc.stdout is not None
            while True:
                line = await proc.stdout.readline()
                if not line:
                    break
                text = line.decode("utf-8", "replace").rstrip()
                if text:
                    self._pairing_output.append(text)
                    decky.logger.info(f"[pairing] {text}")

            self._pairing_exit_code = await proc.wait()
            if self._pairing_cancelled:
                decky.logger.info("Spotify pairing cancelled")
            elif self._pairing_exit_code == 0:
                decky.logger.info("Spotify pairing finished successfully")
                # The device is paired now, so keep it available in Spotify.
                # Give soloist a moment to flush the session to disk before
                # starting the daemon (which gates on _is_paired()).
                self._set_daemon_enabled(True)
                if not await self._wait_for_paired():
                    decky.logger.warning(
                        "Pairing exited cleanly but soloist did not register "
                        "as paired within timeout"
                    )
                result = await self.start_daemon()
                if not result["ok"]:
                    decky.logger.warning(
                        f"Could not start daemon after pairing: {result.get('error')}"
                    )
            else:
                decky.logger.warning(f"Spotify pairing exited with {self._pairing_exit_code}")
        except asyncio.CancelledError:
            raise
        except Exception as e:
            self._pairing_error = str(e)
            decky.logger.error(f"Spotify pairing failed: {e}")
        finally:
            if self._pairing_proc is proc:
                self._pairing_proc = None

    async def _daemon_supervisor(self) -> None:
        settings = self._load_settings()
        while not self._daemon_stopping:
            proc = await self._spawn_daemon(settings)
            if proc is None:
                return

            if self._daemon_stopping:
                await self._stop_process(proc)
                return
            self._daemon_proc = proc
            self._daemon_started_at = time.time()
            started = time.monotonic()
            try:
                await self._read_daemon_output(proc, settings["receiver"] == "sendspin")
                code = await proc.wait()
            except asyncio.CancelledError:
                raise
            finally:
                self._daemon_proc = None
                self._daemon_started_at = None
            self._daemon_exit_code = code
            if self._daemon_stopping:
                return

            uptime = time.monotonic() - started
            name = settings["receiver"].capitalize()
            if name == "Soloist" and code == 10:
                self._daemon_error = "This soloist build has expired. Download a newer Soloist build."
                decky.logger.error("Soloist daemon stopped: build expired")
                return
            if uptime < DAEMON_MIN_UPTIME:
                self._daemon_error = f"{name} exited with code {code}."
                decky.logger.error(
                    f"{name} daemon exited after {uptime:.1f}s with code {code}"
                )
                return

            self._daemon_restarts += 1
            decky.logger.warning(
                f"{name} daemon exited with {code}; "
                f"restarting in {DAEMON_RESTART_DELAY:.0f}s"
            )
            await asyncio.sleep(DAEMON_RESTART_DELAY)
            settings = self._load_settings()

    async def _spawn_daemon(self, settings: dict) -> asyncio.subprocess.Process | None:
        env = self._soloist_environment()
        if settings["receiver"] == "sendspin":
            self._sendspin_pairing_code = None
            self._sendspin_pairing_state = "waiting"
            binary = self._sendspin_bin()
            if not binary:
                self._daemon_error = "Sendspin executable missing."
                return None
            args = [binary, "daemon", "--name", settings["device_name"], "--log-level", "INFO"]
            if binary == str(sendspin_runtime() / "bin/sendspin"):
                args.extend(["--settings-dir", str(sendspin_runtime() / "identity")])
                env.pop("LD_LIBRARY_PATH", None)
            runtime_dir = env.get("XDG_RUNTIME_DIR")
            if runtime_dir:
                env.setdefault("DBUS_SESSION_BUS_ADDRESS", f"unix:path={runtime_dir}/bus")
            if settings["sendspin_url"]:
                args.extend(["--url", settings["sendspin_url"]])
        else:
            if not settings["api_key"]:
                self._daemon_error = "No Spotify Soloist API key saved."
                return None

            args = [
                _soloist_bin(),
                "--device-name",
                settings["device_name"],
                "--api-key",
                settings["api_key"],
                "--ws",
                f"127.0.0.1:{SOLOIST_WS_PORT}",
            ]
        try:
            proc = await asyncio.create_subprocess_exec(
                *args,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.STDOUT,
                start_new_session=True,
                env=env,
            )
        except Exception as e:
            self._daemon_error = str(e)
            decky.logger.error(f"Failed to start receiver: {e}")
            return None

        decky.logger.info(
            f"Started receiver as '{settings['device_name']}' (pid {proc.pid})"
        )
        return proc

    async def _read_daemon_output(self, proc: asyncio.subprocess.Process, sendspin: bool) -> None:
        assert proc.stdout is not None
        while True:
            line = await proc.stdout.readline()
            if not line:
                break
            text = line.decode("utf-8", "replace").rstrip()
            if text and not (sendspin and self._update_sendspin_pairing(text)):
                self._daemon_output.append(text)
                decky.logger.info(f"[daemon] {text}")

    async def _shutdown_daemon(self) -> None:
        self._daemon_stopping = True
        proc = self._daemon_proc
        if proc is not None and proc.returncode is None:
            await self._stop_process(proc)

        task = self._daemon_task
        if task is not None and task is not asyncio.current_task() and not task.done():
            try:
                await asyncio.wait_for(task, timeout=10)
            except asyncio.TimeoutError:
                task.cancel()
                try:
                    await task
                except asyncio.CancelledError:
                    pass
            except Exception as e:
                decky.logger.error(f"Receiver task failed: {e}")

        self._daemon_task = None
        self._daemon_stopping = False

    async def _stop_process(self, proc: asyncio.subprocess.Process) -> None:
        try:
            os.killpg(os.getpgid(proc.pid), signal.SIGTERM)
        except ProcessLookupError:
            return

        try:
            await asyncio.wait_for(proc.wait(), timeout=5)
        except asyncio.TimeoutError:
            try:
                os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
            except ProcessLookupError:
                pass
