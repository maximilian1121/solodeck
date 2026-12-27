import { useMemo, useSyncExternalStore } from "react";
import type { BrowseItem } from "../api";
import LibraryPage from "./pages/LibraryPage";
import { spotifyLibrary, spotifyLibraryPlayback } from "./library/spotifyProvider";
import { useMusicAssistant } from "./musicAssistant/client";
import { createMusicAssistantLibrary, createMusicAssistantLibraryActions } from "./musicAssistant/libraryProvider";
import { musicAssistantLyrics } from "./musicAssistant/media";
import { openOutputMenu, useMusicAssistantNowPlaying } from "./musicAssistant/usePlayback";
import { useReceiverMode } from "./useReceiverMode";
import { closeMusicLibraryPage, getMusicLibraryRequest, subscribeMusicLibraryRequest } from "./libraryNavigation";

export default function LibraryRoute() {
    const request = useSyncExternalStore(subscribeMusicLibraryRequest, getMusicLibraryRequest, getMusicLibraryRequest);
    const { status, error } = useReceiverMode();
    if (!status) return <div>{error || "Loading library…"}</div>;
    return status.receiver === "soloist" ? (
        <LibraryPage
            key={request.id}
            onBack={closeMusicLibraryPage}
            initialBrowseItem={request.initialBrowseItem}
            provider={spotifyLibrary}
            playbackControls={spotifyLibraryPlayback}
        />
    ) : <MusicAssistantLibrary key={request.id} initialBrowseItem={request.initialBrowseItem} />;
}

function MusicAssistantLibrary({ initialBrowseItem }: { initialBrowseItem?: BrowseItem }) {
    const client = useMusicAssistant();
    const url = client.status?.signed_in ? client.status.url : "";
    const provider = useMemo(() => createMusicAssistantLibrary(url), [url]);
    const { snapshot, progress } = useMusicAssistantNowPlaying(client);
    const metadata = client.queue?.current_item?.media_item?.metadata;
    const lyrics = useMemo(() => musicAssistantLyrics(metadata?.lrc_lyrics, metadata?.lyrics),
        [metadata?.lrc_lyrics, metadata?.lyrics]);
    return <LibraryPage
        key={url}
        onBack={closeMusicLibraryPage}
        initialBrowseItem={initialBrowseItem}
        provider={provider}
        playbackControls={{
            ...createMusicAssistantLibraryActions(client),
            snapshot, progress, lyrics,
            output: {
                label: client.player?.display_name || client.player?.name || "Choose an output player",
                open: target => openOutputMenu(client, target),
            },
        }}
    />;
}
