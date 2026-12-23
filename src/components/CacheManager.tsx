import { ButtonItem, PanelSection, PanelSectionRow, ToggleField } from "@decky/ui";
import { useCallback, useEffect, useState } from "react";
import {
    clearCache,
    getCacheInfo,
    saveCacheEnabled,
    saveCacheZstd,
    type CacheInfo,
    type CacheSourceStats,
} from "../api";
import { hintStyle } from "../styles";
import { clearExplorerCache, readSpotifyExplorerCache } from "./library/explorerCache";
import { clearFrontendCaches } from "./pages/homePrecache";

const DISK_SOURCES: Array<{ key: keyof Pick<CacheInfo, "lrcmux_lyrics" | "spotify_lyrics" | "playlist_tracks" | "album_tracks">; label: string }> = [
    { key: "lrcmux_lyrics", label: "lrcmux word lyrics" },
    { key: "spotify_lyrics", label: "Spotify lyrics" },
    { key: "playlist_tracks", label: "Playlist tracks" },
    { key: "album_tracks", label: "Album tracks" },
];

function formatBytes(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatSource(stats: CacheSourceStats, label: string): string {
    const compressed = stats.compressed > 0 ? `, ${stats.compressed} zstd` : "";
    return `${label}: ${stats.entries} (${formatBytes(stats.bytes)}${compressed})`;
}

function libraryCacheBytes(): number {
    try {
        return new TextEncoder().encode(JSON.stringify(readSpotifyExplorerCache())).length;
    } catch {
        return 0;
    }
}

export default function CacheManager() {
    const [info, setInfo] = useState<CacheInfo | null>(null);
    const [library, setLibrary] = useState(() => {
        const cache = readSpotifyExplorerCache();
        return {
            playlists: cache.playlists.length,
            albums: cache.albums.length,
            artists: cache.artists.length,
            pages: Object.keys(cache.pages).length,
            bytes: libraryCacheBytes(),
        };
    });
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState("");

    const refresh = useCallback(async () => {
        try {
            setInfo(await getCacheInfo());
        } catch {
            setMessage("Could not read disk cache status.");
        }
        const cache = readSpotifyExplorerCache();
        setLibrary({
            playlists: cache.playlists.length,
            albums: cache.albums.length,
            artists: cache.artists.length,
            pages: Object.keys(cache.pages).length,
            bytes: libraryCacheBytes(),
        });
    }, []);

    useEffect(() => {
        void refresh();
    }, [refresh]);

    const toggleEnabled = async (enabled: boolean) => {
        setBusy(true);
        try {
            const result = await saveCacheEnabled(enabled);
            if (!result.ok) setMessage(result.error ?? "Could not update disk caching.");
            else {
                if (!enabled) clearFrontendCaches();
                setMessage(enabled ? "Disk caching enabled." : "Disk caching disabled.");
            }
            await refresh();
        } catch {
            setMessage("Could not update disk caching.");
        } finally {
            setBusy(false);
        }
    };

    const toggleZstd = async (enabled: boolean) => {
        setBusy(true);
        try {
            const result = await saveCacheZstd(enabled);
            setMessage(result.ok
                ? (enabled ? "zstd compression enabled for new entries." : "zstd compression disabled for new entries.")
                : (result.error ?? "Could not update compression."));
            await refresh();
        } catch {
            setMessage("Could not update compression.");
        } finally {
            setBusy(false);
        }
    };

    const clearDisk = async (source?: string) => {
        setBusy(true);
        try {
            const result = await clearCache(source);
            if (result.ok) {
                clearFrontendCaches();
                setMessage(source ? "Disk cache cleared." : "All disk caches cleared.");
            } else {
                setMessage(result.error ?? "Could not clear the disk cache.");
            }
            await refresh();
        } catch {
            setMessage("Could not clear the disk cache.");
        } finally {
            setBusy(false);
        }
    };

    const clearLibrary = async () => {
        setBusy(true);
        clearExplorerCache();
        clearFrontendCaches();
        await refresh();
        setMessage("Spotify library cache cleared.");
        setBusy(false);
    };

    const clearEverything = async () => {
        setBusy(true);
        try {
            const result = await clearCache();
            clearExplorerCache();
            clearFrontendCaches();
            setMessage(result.ok ? "All caches cleared." : (result.error ?? "Could not clear all caches."));
            await refresh();
        } catch {
            setMessage("Could not clear all caches.");
        } finally {
            setBusy(false);
        }
    };

    const enabled = info?.enabled ?? true;
    const zstdAvailable = info?.zstd_available ?? true;

    return (
        <>
            <PanelSection title="Disk cache">
                <PanelSectionRow>
                    <ToggleField
                        label="Cache data on disk"
                        description="Store lyrics and playlist/album track pages across restarts."
                        checked={enabled}
                        disabled={busy}
                        onChange={(value) => void toggleEnabled(value)}
                    />
                </PanelSectionRow>
                <PanelSectionRow>
                    <ToggleField
                        label="Compress with zstd"
                        description="Compress new cache entries when it saves space; existing entries stay readable."
                        checked={info?.zstd ?? true}
                        disabled={busy || !enabled || !zstdAvailable}
                        onChange={(value) => void toggleZstd(value)}
                    />
                </PanelSectionRow>
                {!zstdAvailable && (
                    <PanelSectionRow>
                        <div style={hintStyle}>zstd is unavailable; entries are stored as plain JSON.</div>
                    </PanelSectionRow>
                )}
                {info && (
                    <PanelSectionRow>
                        <div style={hintStyle}>
                            {DISK_SOURCES.map(({ key, label }) => (
                                <div key={key}>{formatSource(info[key], label)}</div>
                            ))}
                            <div><strong>Total: {formatSource(info.total, "disk")}</strong></div>
                        </div>
                    </PanelSectionRow>
                )}
                <PanelSectionRow>
                    <ButtonItem layout="below" disabled={busy || !enabled} onClick={() => void clearDisk("playlist_tracks")}>
                        Clear playlist tracks cache
                    </ButtonItem>
                </PanelSectionRow>
                <PanelSectionRow>
                    <ButtonItem layout="below" disabled={busy || !enabled} onClick={() => void clearDisk("album_tracks")}>
                        Clear album tracks cache
                    </ButtonItem>
                </PanelSectionRow>
                <PanelSectionRow>
                    <ButtonItem layout="below" disabled={busy || !enabled} onClick={() => void clearDisk("lrcmux_lyrics")}>
                        Clear lrcmux lyrics cache
                    </ButtonItem>
                </PanelSectionRow>
                <PanelSectionRow>
                    <ButtonItem layout="below" disabled={busy || !enabled} onClick={() => void clearDisk("spotify_lyrics")}>
                        Clear Spotify lyrics cache
                    </ButtonItem>
                </PanelSectionRow>
                <PanelSectionRow>
                    <ButtonItem layout="below" disabled={busy || !enabled} onClick={() => void clearDisk()}>
                        Clear all disk cache
                    </ButtonItem>
                </PanelSectionRow>
            </PanelSection>

            <PanelSection title="Spotify library">
                <PanelSectionRow>
                    <div style={hintStyle}>
                        {library.playlists} playlists · {library.albums} albums · {library.artists} artists
                        <br />
                        {library.pages} cached {library.pages === 1 ? "page" : "pages"} · {formatBytes(library.bytes)}
                        <br />
                        Cached in the Quick Access panel for faster library browsing.
                    </div>
                </PanelSectionRow>
                <PanelSectionRow>
                    <ButtonItem layout="below" disabled={busy} onClick={() => void clearLibrary()}>
                        Clear Spotify library cache
                    </ButtonItem>
                </PanelSectionRow>
                <PanelSectionRow>
                    <ButtonItem layout="below" disabled={busy} onClick={() => void clearEverything()}>
                        Clear all caches
                    </ButtonItem>
                </PanelSectionRow>
                {message && (
                    <PanelSectionRow>
                        <div role="status" style={hintStyle}>{message}</div>
                    </PanelSectionRow>
                )}
            </PanelSection>
        </>
    );
}
