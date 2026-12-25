# solodeck

Run **[Spotify Soloist](https://github.com/spotify/soloist)** — Spotify's official Connect CLI/daemon for headless devices — on your Steam Deck as a **[Decky Loader](https://decky.xyz/)** plugin.

Turn your Deck into a Spotify Connect speaker you can select from the Spotify app, with playback controls, library browsing, and timed lyrics right in Steam's Quick Access Menu.

![solodeck in the Steam Quick Access Menu](media/QAM-tab.png)

## Features

- **Spotify Connect receiver** — advertises your Deck as a Connect device and keeps it available while the plugin is loaded.
- **Playback and library in Quick Access** — browse, search, and start tracks on the paired device from the in-game Quick Access Menu.
- **Timed lyrics** — word-level lyrics when available, with a fallback lookup for tracks missing syllable timestamps.
- **Self-contained installer** — no build tools on the Deck; the one-click shortcut installs and updates the latest release.
- **Dedicated QAM tab** — its own icon in the Quick Access tab strip, one button away without going through Decky's plugin list. The Quick Access page itself is just a title; configuration lives in solodeck's Decky page.

## Quick start

1. **Install** — download and run [`solodeck-install.desktop`](https://raw.githubusercontent.com/maximilian1121/solodeck/main/solodeck-install.desktop) on your Deck ([details](#installation)).
2. **Download Soloist** — open solodeck in Decky and select **Download Soloist**; Spotify's binary is fetched at runtime ([details](#spotify-soloist)).
3. **Pair** — enter your Spotify Soloist API key, start pairing, and choose **Steam Deck** in the Spotify app.
4. **Optional: sign in to Spotify** — enable library browsing, search, and lyrics from the plugin settings ([details](#spotify-account-and-library)).

## Music Assistant / Sendspin

In this build, open **solodeck → General → Music receiver**. Spotify / Soloist
is the default. For Music Assistant you can skip Spotify setup entirely.

1. In Desktop Mode, install the [Sendspin CLI](https://github.com/Sendspin/sendspin-cli)
   as the Deck user with `uv tool install sendspin`. The executable must be on
   Decky's PATH or in `~/.local/bin`. Do not start a separate systemd service.
2. Leave the server field blank for discovery on a trusted LAN, or enter
   your server's Sendspin WebSocket URL, such as `ws://192.168.1.100:8927/sendspin`.
   Avoid including secrets in the URL. Configure pairing in Sendspin if required.
3. Choose **Switch to Music Assistant / Sendspin**. Select the configured
   device name (default `solodeck`) in Music Assistant. Running means the
   process is active. Check the General page for connection logs and pairing codes.
4. Browse and queue music in Music Assistant. Quick Access provides previous,
   play/pause and next through Sendspin's default Linux MPRIS integration and
   `busctl`. The Spotify library and lyrics are specific to Spotify mode.

Switching stops the old receiver and starts the selected one when configured.
Switch back in General, then open **Soloist** if Spotify still needs pairing.
The plugin remembers the receiver, Sendspin address and manual stop across reloads.
Spotify credentials and pairing are preserved.

## Contents

- [Installation](#installation)
- [Spotify Soloist](#spotify-soloist)
- [Configuration](#configuration)
  - [API key and pairing](#api-key-and-pairing)
  - [Spotify account and library](#spotify-account-and-library)
  - [Timed lyrics](#timed-lyrics)
  - [Cache](#cache)
- [The daemon](#the-daemon)
- [Updating](#updating)
- [Development](#development)
- [License](#license)

## Installation

### One-click on Steam Deck

Download [`solodeck-install.desktop`](https://raw.githubusercontent.com/maximilian1121/solodeck/main/solodeck-install.desktop), place it on your desktop, and allow it to run as a program (right-click → **Properties** → **Permissions** → **Allow executing file as program**).

Double-click the shortcut to download the latest pre-built plugin from GitHub Releases, install it into Decky Loader, and reload the frontend. Run it again anytime to update. Nothing is built on your Deck.

If double-clicking does not run it, open Konsole in the folder where you downloaded the file:

```bash
chmod +x solodeck-install.desktop
./solodeck-install.desktop
```

### Requirements

- Decky Loader 3.x
- Network access to download Soloist (or set `SOLOIST_RELEASE_URL` to a local mirror before downloading)

## Spotify Soloist

> [!IMPORTANT]
> **Soloist is not bundled with this plugin.** Spotify does not allow redistributing the binary, so solodeck downloads it on demand from Spotify's official builds.

1. Open solodeck's page in Decky.
2. Select **Download Soloist** to fetch `soloist_release_x86_64.tar.gz` from `soloist-builds.spotifycdn.com` into `~/homebrew/data/solodeck/soloist/soloist`. It persists across plugin updates.
3. Once downloaded, you can pair and start the daemon.

Soloist builds expire after 90 days. When your build expires, select **Download Soloist** again to fetch a newer one.

## Configuration

Open solodeck in Decky's Quick Access tab to configure it.

### API key and pairing

- Enter your **Spotify Soloist API key** (generated from Spotify for Developers; the account must have Premium).
- Select **Start pairing**: Soloist advertises itself as the **Steam Deck** Spotify Connect device. Once selected in the Spotify app, it stores the session and exits.

> [!NOTE]
> The API key is stored in Decky's plugin settings directory (`~/homebrew/settings/solodeck/settings.json`, mode `0600`). Soloist has no config file or environment variable for the key, so it is passed on the command line and is visible to `ps` while pairing or the daemon runs.

### Spotify account and library

The Quick Access panel can browse your Spotify library, search, and start a track on the paired Soloist device using [SpotAPI](https://github.com/Aran404/SpotAPI). This is a separate connection from Soloist and does not require a Spotify Web API client ID. SpotAPI uses unofficial Spotify interfaces, which can change or rate-limit requests.

**LAN paste page:** On a trusted private network, open **Settings → Pathfinder / Library** and select **Start temporary LAN paste page**. The **LAN paste** section shows a tab for each network interface; select one to see its link and QR code, then open the link on this PC or scan it from another device on the same network. Sign in to Spotify there and paste the resulting `sp_dc` cookie into the plugin. The page sends the cookie over unencrypted HTTP, so only use it on a network you trust; it closes after one paste.

**Manual connection:** Sign in at `open.spotify.com` in a desktop browser. In developer tools, open **Application** (or **Storage**) → **Cookies** → `open.spotify.com`, copy the value of `sp_dc`, and paste it into the plugin. This cookie grants access to your account — treat it like a password.

By default the session is kept only in memory. After signing in, you can optionally save an encrypted session protected by a password you choose; enter that password after a plugin or Steam restart to unlock it. The password is not stored — if you forget it, sign in and save a new session. This login does not change the Soloist pairing flow.

Spotify catalogue and library data are cached by the panel for convenience. Disconnect the account in settings to clear its current session.

### Timed lyrics

solodeck asks [lrcmux](https://lrcmux.dev/) for word-level timing first (sending the track title, artist, and duration; no API key required), and falls back to Spotify's timed lyrics when lrcmux has no match or is unavailable. Failed lookups are not cached, so lrcmux is retried on the next play while cached Spotify lyrics remain available as a fallback.

### Cache

The **Cache** tab in settings manages all cached data:

- **Disk cache** — successful lyrics (Spotify and lrcmux) and playlist/album track pages are stored separately by source, up to 500 entries per source and 32 MB total (least-recently-used entries are pruned first). Failed lookups are never cached, unchanged entries are not rewritten, and entries are written atomically.
- **zstd compression** — optional and enabled by default; new entries are compressed only when the compressed output is smaller than plain JSON. Both formats remain readable, so toggling compression never invalidates existing cache entries.
- **Spotify library cache** — the panel's local library/track page cache; clear it here along with in-memory caches.

Use **Clear all caches** to reset everything.

## The daemon

Once paired, the plugin keeps **Soloist** running as a daemon for as long as the plugin is loaded, so your Deck stays available as a Spotify Connect device. It starts automatically after pairing and whenever the plugin loads (including after a plugin update or reload).

The same page shows the daemon state and provides **Start Soloist daemon**, **Stop Soloist daemon**, and **Restart Soloist daemon** controls. Stopping is remembered: the daemon stays stopped across plugin reloads until started again. Changing the API key requires a restart to take effect.

The daemon is supervised: if it exits unexpectedly after running normally, it is restarted automatically. A process that fails immediately (invalid API key, another Soloist instance holding the data directory, an expired Soloist build) is not restarted in a loop; the reason is shown on the plugin page and in the log at `~/homebrew/logs/solodeck/`.

Starting a new pairing stops the daemon first, because pairing clears the stored session and Soloist does not allow two instances to share its data directory.

The daemon enables Soloist's WebSocket API on a fixed loopback port (`--ws 127.0.0.1:35797`); it is not reachable from the network. The QAM panel connects directly to this WebSocket for playback updates, without polling the Python backend. On Linux, Soloist uses the system's default PipeWire output (falling back to PulseAudio if PipeWire is unavailable); no output device is forced by the plugin. The plugin supplies the user's runtime directory to Soloist when needed so it can find the audio session — no manual PipeWire environment setup is required.

## Updating

- **One-click:** run [`solodeck-install.desktop`](https://raw.githubusercontent.com/maximilian1121/solodeck/main/solodeck-install.desktop) again to install the latest GitHub Release.
- **In Decky:** open solodeck from the Decky tab, or select **Settings** below **Search** in the library sidebar. In **General**, go to **solodeck updates**, select **Check for updates**, then **Install update** if a newer build is available. Confirm the installation in Decky's prompt; it downloads, installs, and reloads solodeck.

**General → Quick Access Menu** also has a **Hide Steam Soundtracks tab** toggle. Reopen Quick Access to apply the change.

## Development

### Building

```bash
python3 build.py
```

`build.py` compiles the frontend and packages the plugin into `solodeck-v<version>.zip` using the version from `package.json`. Soloist is downloaded separately at runtime and is not included in the archive.

Every push to `main` triggers a GitHub Actions build and creates a GitHub Release with the packaged ZIP attached. Releases are tagged `solodeck-<version>+<ci-run>` (e.g. `solodeck-2.0+11`) using the version from `package.json`, so the release version matches the plugin version while each CI run gets its own tag.

### Local deploy

> [!NOTE]
> This is a local-only deploy tool — the Steam Deck is not reachable over SSH from the development machine.

```bash
python3 deploy.py             # build + install into local Decky
python3 deploy.py --local     # same as above (explicit)
python3 deploy.py --no-build  # install the newest existing zip
```

It installs into the Decky Loader on this machine (`~/homebrew`) using Decky's own install API (no sudo required), then uses Steam's local CEF debug port to reload the frontend.

## License

BSD 3-Clause — see [LICENSE](LICENSE). The bundled [SpotAPI](https://github.com/Aran404/SpotAPI) dependency is GPL-3.0; its license is included with the dependency in the plugin package.
