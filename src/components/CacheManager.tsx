import { ButtonItem, PanelSection, PanelSectionRow, ToggleField } from "@decky/ui";
import { useEffect, useState } from "react";
import {
    clearLyricsCache,
    getLyricsCacheInfo,
    saveLyricsCacheEnabled,
    type LyricsCacheInfo,
} from "../api";
import { clearExplorerCache } from "./library/explorerCache";
import { clearFrontendCaches } from "./pages/homePrecache";
import { hintStyle } from "../styles";

function formatBytes(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export default function CacheManager() {
    const [info, setInfo] = useState<LyricsCacheInfo | null>(null);
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState("");

    const refresh = async () => {
        try {
            setInfo(await getLyricsCacheInfo());
        } catch {
            setMessage("Could not read lyrics cache status.");
        }
    };

    useEffect(() => {
        void refresh();
    }, []);

    const toggle = async (enabled: boolean) => {
        setBusy(true);
        try {
            const result = await saveLyricsCacheEnabled(enabled);
            if (!result.ok) setMessage(result.error ?? "Could not update lyrics caching.");
            else {
                if (!enabled) clearFrontendCaches();
                setMessage(enabled ? "Lyrics caching enabled." : "Lyrics caching disabled.");
            }
            await refresh();
        } catch {
            setMessage("Could not update lyrics caching.");
        } finally {
            setBusy(false);
        }
    };

    const clear = async (source?: "spotify" | "lrcmux" | "all") => {
        setBusy(true);
        try {
            const result = await clearLyricsCache(source === "all" ? undefined : source);
            if (result.ok) {
                clearFrontendCaches();
                if (source === "all") clearExplorerCache();
                setMessage(source === "all" ? "All caches cleared." : `Cleared ${source} lyrics cache.`);
            } else {
                setMessage(result.error ?? "Could not clear the cache.");
            }
            await refresh();
        } catch {
            setMessage("Could not clear the cache.");
        } finally {
            setBusy(false);
        }
    };

    return (
        <PanelSection title="Cache manager">
            <PanelSectionRow>
                <ToggleField
                    label="Cache lyrics on disk"
                    description="Store lyrics per source so repeat plays avoid refetching."
                    checked={info?.enabled ?? true}
                    disabled={busy}
                    onChange={(enabled) => void toggle(enabled)}
                />
            </PanelSectionRow>
            {info && (
                <PanelSectionRow>
                    <div style={hintStyle}>
                        lrcmux word lyrics: {info.lrcmux.entries} ({formatBytes(info.lrcmux.bytes)})
                        <br />
                        Spotify lyrics: {info.spotify.entries} ({formatBytes(info.spotify.bytes)})
                        <br />
                        Total: {info.total.entries} ({formatBytes(info.total.bytes)})
                    </div>
                </PanelSectionRow>
            )}
            <PanelSectionRow>
                <ButtonItem
                    layout="below"
                    disabled={busy}
                    onClick={() => void clear("lrcmux")}
                >
                    Clear lrcmux cache
                </ButtonItem>
            </PanelSectionRow>
            <PanelSectionRow>
                <ButtonItem
                    layout="below"
                    disabled={busy}
                    onClick={() => void clear("spotify")}
                >
                    Clear Spotify lyrics cache
                </ButtonItem>
            </PanelSectionRow>
            <PanelSectionRow>
                <ButtonItem
                    layout="below"
                    disabled={busy}
                    onClick={() => void clear("all")}
                >
                    Clear all caches
                </ButtonItem>
            </PanelSectionRow>
            {message && (
                <PanelSectionRow>
                    <div role="status" style={hintStyle}>{message}</div>
                </PanelSectionRow>
            )}
        </PanelSection>
    );
}
