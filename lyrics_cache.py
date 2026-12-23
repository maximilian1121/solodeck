"""Persistent, per-source lyrics cache.

Spotify and lrcmux lyrics are stored independently so a failed lrcmux lookup is
never cached: the next request can retry lrcmux while still falling back to
cached Spotify lyrics.
"""

import hashlib
import json
import os
import shutil

SOURCES = ("spotify", "lrcmux")
MAX_ENTRIES_PER_SOURCE = 500


def default_cache_dir() -> str:
    import decky

    root = getattr(decky, "DECKY_PLUGIN_RUNTIME_DIR", "") or os.path.join(
        os.path.expanduser("~"), ".local", "share", "solodeck"
    )
    return os.path.join(root, "lyrics-cache")


def _source_dir(source: str, cache_dir: str | None) -> str:
    if source not in SOURCES:
        raise ValueError(f"Unknown lyrics cache source: {source}")
    return os.path.join(cache_dir or default_cache_dir(), source)


def _entry_path(source: str, uri: str, cache_dir: str | None) -> str:
    key = hashlib.sha256(uri.encode("utf-8")).hexdigest()[:32] + ".json"
    return os.path.join(_source_dir(source, cache_dir), key)


def get(source: str, uri: str, cache_dir: str | None = None) -> dict | None:
    """Return cached lyrics for one source, or None on miss/corruption."""
    try:
        with open(_entry_path(source, uri, cache_dir), "r", encoding="utf-8") as f:
            data = json.load(f)
        lyrics = data.get("lyrics") if isinstance(data, dict) else None
        if isinstance(lyrics, dict) and lyrics.get("ok") is True:
            return lyrics
    except (OSError, ValueError):
        pass
    return None


def _prune(directory: str) -> None:
    try:
        entries = [
            (os.path.getmtime(os.path.join(directory, name)), os.path.join(directory, name))
            for name in os.listdir(directory)
            if name.endswith(".json")
        ]
    except OSError:
        return
    for _, path in sorted(entries)[:-MAX_ENTRIES_PER_SOURCE]:
        try:
            os.unlink(path)
        except OSError:
            pass


def put(source: str, uri: str, lyrics: dict, cache_dir: str | None = None) -> None:
    """Store a successful lyrics result; failures are intentionally not cached."""
    if not isinstance(lyrics, dict) or lyrics.get("ok") is not True:
        return
    path = _entry_path(source, uri, cache_dir)
    try:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        tmp = path + ".tmp"
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump({"uri": uri, "source": source, "lyrics": lyrics}, f)
        os.replace(tmp, path)
        _prune(os.path.dirname(path))
    except OSError:
        pass


def info(cache_dir: str | None = None) -> dict:
    """Return entry count and byte size for each source and in total."""
    stats = {}
    for source in SOURCES:
        directory = _source_dir(source, cache_dir)
        entries = 0
        total_bytes = 0
        try:
            for name in os.listdir(directory):
                path = os.path.join(directory, name)
                if not name.endswith(".json") or not os.path.isfile(path):
                    continue
                entries += 1
                try:
                    total_bytes += os.path.getsize(path)
                except OSError:
                    pass
        except OSError:
            pass
        stats[source] = {"entries": entries, "bytes": total_bytes}
    stats["total"] = {
        "entries": sum(stats[source]["entries"] for source in SOURCES),
        "bytes": sum(stats[source]["bytes"] for source in SOURCES),
    }
    return stats


def clear(source: str | None = None, cache_dir: str | None = None) -> None:
    """Remove one source's cache, or all lyrics caches when source is None."""
    targets = SOURCES if source is None else (source,)
    for name in targets:
        shutil.rmtree(_source_dir(name, cache_dir), ignore_errors=True)
    if source is None:
        try:
            os.rmdir(cache_dir or default_cache_dir())
        except OSError:
            pass
