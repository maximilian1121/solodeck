import type { ActionResult, BrowseItem, ContextTrack, LibrarySearchResults, TrackLyrics } from "../../api";
import type { TrackItem } from "../TrackDetailsFocusable";
import type { PlaybackProgressSnapshot, PlaybackSnapshot } from "../playbackSnapshot";
import type { ExplorerCache } from "./explorerCache";

type Page<T> = ActionResult & { items?: T[]; next_offset?: number | null };

export type HomeMediaProvider = {
    getTrackDetails: (uri: string) => Promise<TrackItem | null>;
    getLyrics: (uri: string) => Promise<TrackLyrics | null>;
    precacheTrack: (track: TrackItem) => void;
};

export type LibraryProvider = {
    name: string;
    getLibrary: () => Promise<ActionResult & {
        playlists?: BrowseItem[]; albums?: BrowseItem[]; artists?: BrowseItem[];
    }>;
    search: (query: string) => Promise<LibrarySearchResults>;
    getTracks: (item: BrowseItem, offset: number, forceRefresh?: boolean) => Promise<Page<ContextTrack>>;
    getArtistAlbums: (item: BrowseItem, offset: number, forceRefresh?: boolean) => Promise<Page<BrowseItem>>;
    getFolder?: (item: BrowseItem, offset: number) => Promise<{
        collections: BrowseItem[]; tracks: ContextTrack[]; nextOffset: number | null;
    }>;
    shortcuts?: BrowseItem[];
    homeMedia?: HomeMediaProvider;
    unavailableCollectionMessage?: (item: BrowseItem) => string | undefined;
    onSettings: () => void;
    readCache?: () => ExplorerCache;
    writeCache?: (cache: ExplorerCache) => void;
};

export type LibraryPlayback = {
    snapshot?: PlaybackSnapshot;
    progress?: PlaybackProgressSnapshot;
    lyrics?: TrackLyrics | null;
    play: (item: TrackItem, contextUri?: string, position?: number) => Promise<ActionResult>;
    trackActions?: (item: TrackItem) => { label: string; run: () => Promise<ActionResult & { favorite?: boolean }> }[];
    output?: { label: string; open: (target: HTMLElement) => void };
};
