"""Keyless word-timed lyrics from lrcmux's public API."""

import json
import re
import ssl
from urllib.parse import urlencode
from urllib.request import Request, urlopen

import certifi


def _word_timings(text: str, words: list, start: int, end: int) -> list[dict]:
    # Providers may include spaces in the timed tokens or only in the line.
    # Match the tokens against the original text and keep its spacing intact.
    offset = 0
    previous_time = start
    timings = []
    for word in words:
        token = word["text"].strip()
        time = word["start"]
        if not token or type(time) is not int or not previous_time <= time <= end:
            return []
        remainder = text[offset:]
        leading_space = len(remainder) - len(remainder.lstrip())
        if not remainder[leading_space:].startswith(token):
            return []
        length = leading_space + len(token)
        timings.append({"start_time_ms": time, "num_chars": length})
        offset += length
        previous_time = time
    if not timings or text[offset:].strip():
        return []
    timings[-1]["num_chars"] += len(text) - offset
    return timings


def fetch_lrcmux_lyrics(track: dict) -> dict | None:
    decorations = track.get("decorations", {})
    title = decorations.get("identity", {}).get("name") or track.get("name")
    duration_ms = decorations.get("playback", {}).get("duration_ms")
    artist = next((
        name for creator in decorations.get("creators", [])
        if (name := creator.get("entity", {}).get("decorations", {}).get("identity", {}).get("name"))
    ), None)
    if not title or not artist or not duration_ms:
        return None

    duration = round(duration_ms / 1000)
    query = urlencode({
        "title": title, "artist": artist, "duration": duration, "level": "word",
        "format": "json", "strict": "true", "sources": "deezer,kugou",
    })
    request = Request(f"https://api.lrcmux.dev/get?{query}", headers={
        "Accept": "application/json",
        "User-Agent": "solodeck (https://github.com/maximilian1121/solodeck)",
    })
    tls = ssl.create_default_context(cafile=certifi.where())
    with urlopen(request, timeout=4, context=tls) as response:
        data = json.loads(response.read(1_000_001))

    matched = data["track"]
    if (
        data["meta"]["level"] != "word"
        or data["meta"]["source"]["id"] not in {"deezer", "kugou"}
        or matched["title"].strip().casefold() != title.strip().casefold()
        or matched["artist"].strip().casefold() != artist.strip().casefold()
        or type(matched["duration"]) is not int
        or abs(matched["duration"] - duration) > 2
    ):
        return None

    lines = []
    for line in data.get("lines") or []:
        text = re.sub(r"\s+", " ", line["text"]).strip()
        start, end = line.get("start"), line.get("end")
        if type(start) is not int or not 0 <= start <= duration_ms:
            continue
        if type(end) is not int or not start < end <= duration_ms + 2000:
            end = None
        lines.append({
            "words": text, "start_time_ms": start, "end_time_ms": end,
            "word_timings": _word_timings(text, line.get("words") or [], start, end or duration_ms),
        })
    if not any(line["word_timings"] for line in lines):
        return None
    return {"ok": True, "sync_type": "WORD_SYNCED", "lines": sorted(lines, key=lambda line: line["start_time_ms"])}
