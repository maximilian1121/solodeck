"""Persistent, per-source disk cache for lyrics and Spotify track lists.

Each source is stored independently so failed lookups are never cached: the
next request retries the source while cached results from other sources remain
available as fallbacks.

Entries are stored as compact JSON, optionally zstd-compressed when that
actually makes the file smaller. Both formats carry a distinct header, so
toggling compression never invalidates existing entries. Unchanged entries are
not rewritten, reads refresh their recency, and total disk usage is bounded.
"""

import hashlib
import json
import os
import shutil
import time

SOURCES = ("spotify_lyrics", "lrcmux_lyrics", "playlist_tracks", "album_tracks")
MAX_ENTRIES_PER_SOURCE = 500
MAX_TOTAL_BYTES = 32 * 1024 * 1024
ZSTD_MAGIC = b"\x28\xb5\x2f\xfd"
_compressor = None
_decompressor = None


def enabled_for(settings: dict) -> bool:
    """Resolve the disk cache toggle, honoring the older lyrics-only setting."""
    if isinstance(settings.get("disk_cache_enabled"), bool):
        return settings["disk_cache_enabled"]
    return settings.get("lyrics_cache_enabled", True) is not False


def zstd_for(settings: dict) -> bool:
    if isinstance(settings.get("disk_cache_zstd"), bool):
        return settings["disk_cache_zstd"]
    return True


def zstd_available() -> bool:
    try:
        import zstandard  # noqa: F401
    except ImportError:
        return False
    return True


def default_cache_dir() -> str:
    import decky

    root = getattr(decky, "DECKY_PLUGIN_RUNTIME_DIR", "") or os.path.join(
        os.path.expanduser("~"), ".local", "share", "solodeck"
    )
    return os.path.join(root, "solodeck-cache")


def _source_dir(source: str, cache_dir: str | None) -> str:
    if source not in SOURCES:
        raise ValueError(f"Unknown disk cache source: {source}")
    return os.path.join(cache_dir or default_cache_dir(), source)


def _entry_path(source: str, key: str, cache_dir: str | None) -> str:
    digest = hashlib.sha256(key.encode("utf-8")).hexdigest()[:32]
    return os.path.join(_source_dir(source, cache_dir), digest + ".json")


def _codecs():
    global _compressor, _decompressor
    if _compressor is None or _decompressor is None:
        import zstandard

        _compressor = zstandard.ZstdCompressor(level=3)
        _decompressor = zstandard.ZstdDecompressor()
    return _compressor, _decompressor


def _encode(source: str, key: str, value: dict, compress: bool) -> bytes:
    payload = json.dumps(
        {"key": key, "source": source, "data": value},
        separators=(",", ":"),
    ).encode("utf-8")
    if compress:
        try:
            compressor, _ = _codecs()
            compressed = compressor.compress(payload)
            if len(compressed) < len(payload):
                return compressed
        except ImportError:
            pass
    return payload


def _decode(raw: bytes) -> dict | None:
    try:
        if raw.startswith(ZSTD_MAGIC):
            _, decompressor = _codecs()
            raw = decompressor.decompress(raw)
        data = json.loads(raw)
        payload = data.get("data") if isinstance(data, dict) else None
        if isinstance(payload, dict) and payload.get("ok") is True:
            return payload
    except (ValueError, OSError, ImportError):
        pass
    return None


def _touch(path: str) -> None:
    try:
        now = time.time()
        os.utime(path, (now, now))
    except OSError:
        pass


def _write_atomic(path: str, raw: bytes) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "wb") as f:
        f.write(raw)
    os.replace(tmp, path)


def _prune(cache_dir: str) -> None:
    """Keep the cache within both per-source count and total byte budgets."""
    root = cache_dir or default_cache_dir()
    entries = []
    per_source: dict[str, list[tuple[float, int, str]]] = {source: [] for source in SOURCES}
    total_bytes = 0
    for source in SOURCES:
        directory = _source_dir(source, root)
        try:
            names = os.listdir(directory)
        except OSError:
            continue
        for name in names:
            path = os.path.join(directory, name)
            if not name.endswith(".json"):
                continue
            try:
                stat = os.stat(path)
            except OSError:
                continue
            record = (stat.st_mtime, stat.st_size, path)
            entries.append(record)
            per_source[source].append(record)
            total_bytes += stat.st_size

    victims = set()
    for records in per_source.values():
        records.sort()
        for _, _, path in records[:-MAX_ENTRIES_PER_SOURCE]:
            victims.add(path)
    total_bytes -= sum(size for _, size, path in victims)
    entries.sort()
    for mtime, size, path in entries:
        if total_bytes <= MAX_TOTAL_BYTES:
            break
        if path not in victims:
            victims.add(path)
            total_bytes -= size
    for path in victims:
        try:
            os.unlink(path)
        except OSError:
            pass


def get(
    source: str,
    key: str,
    cache_dir: str | None = None,
    *,
    compress: bool = False,
) -> dict | None:
    """Return one cached response, or None on miss/corruption."""
    path = _entry_path(source, key, cache_dir)
    try:
        with open(path, "rb") as f:
            raw = f.read()
    except OSError:
        return None
    payload = _decode(raw)
    if payload is None:
        return None
    _touch(path)
    # Lazily upgrade an uncompressed entry when compression is enabled.
    if compress and not raw.startswith(ZSTD_MAGIC):
        try:
            upgraded = _encode(source, key, payload, True)
            if upgraded.startswith(ZSTD_MAGIC):
                _write_atomic(path, upgraded)
        except OSError:
            pass
    return payload


def put(
    source: str,
    key: str,
    value: dict,
    cache_dir: str | None = None,
    *,
    compress: bool = False,
) -> None:
    """Store a successful result; skip unchanged entries and prune on write."""
    if not isinstance(value, dict) or value.get("ok") is not True:
        return
    path = _entry_path(source, key, cache_dir)
    try:
        with open(path, "rb") as f:
            existing = f.read()
        if _decode(existing) == value:
            return
    except (OSError, ValueError):
        pass
    try:
        raw = _encode(source, key, value, compress)
        _write_atomic(path, raw)
        _prune(cache_dir)
    except OSError:
        pass


def info(cache_dir: str | None = None) -> dict:
    """Return entry count, byte size, and compression stats per source."""
    stats = {}
    for source in SOURCES:
        directory = _source_dir(source, cache_dir)
        entries = 0
        total_bytes = 0
        compressed = 0
        try:
            names = os.listdir(directory)
        except OSError:
            names = []
        for name in names:
            path = os.path.join(directory, name)
            if not name.endswith(".json") or not os.path.isfile(path):
                continue
            try:
                with open(path, "rb") as f:
                    is_compressed = f.read(4) == ZSTD_MAGIC
                size = os.path.getsize(path)
            except OSError:
                continue
            entries += 1
            total_bytes += size
            compressed += 1 if is_compressed else 0
        stats[source] = {"entries": entries, "bytes": total_bytes, "compressed": compressed}
    stats["total"] = {
        "entries": sum(stats[source]["entries"] for source in SOURCES),
        "bytes": sum(stats[source]["bytes"] for source in SOURCES),
        "compressed": sum(stats[source]["compressed"] for source in SOURCES),
    }
    return stats


def clear(source: str | None = None, cache_dir: str | None = None) -> None:
    """Remove one source's cache, or all disk caches when source is None."""
    targets = SOURCES if source is None else (source,)
    for name in targets:
        shutil.rmtree(_source_dir(name, cache_dir), ignore_errors=True)
    if source is None:
        try:
            os.rmdir(cache_dir or default_cache_dir())
        except OSError:
            pass
