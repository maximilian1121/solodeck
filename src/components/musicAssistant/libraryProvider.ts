import type { BrowseItem, ContextTrack } from "../../api";
import type { TrackItem } from "../TrackDetailsFocusable";
import type { LibraryPlayback, LibraryProvider } from "../library/provider";
import { TRACK_PAGE_SIZE as PAGE_SIZE } from "../library/explorerCache";
import { call, errorMessage, type Media, type MusicAssistant } from "./client";
import { browseItem, mediaUri, trackItem } from "./media";
import { openMusicAssistantSettings } from "./settingsNavigation";

const CATEGORY_NAMES = {
    tracks: "Tracks", albums: "Albums", artists: "Artists", playlists: "Playlists",
    radios: "Radio", audiobooks: "Audiobooks", podcasts: "Podcasts",
};
type Category = keyof typeof CATEGORY_NAMES;

function folder(uri: string, name: string): BrowseItem {
    return { uri, name, entity_type: "folder", image_url: null };
}

function collectionArgs(uri: string) {
    const match = /^([^:]+):\/\/[^/]+\/(.+)$/.exec(uri);
    if (!match) throw new Error("This item has no Music Assistant collection.");
    return { provider_instance_id_or_domain: match[1], item_id: match[2] };
}

function isCategory(value: string): value is Category {
    return Object.prototype.hasOwnProperty.call(CATEGORY_NAMES, value);
}

export function createMusicAssistantLibrary(url: string): LibraryProvider {
    const collections = new Map<string, Media[]>();
    const toAlbums = (items: Media[]) => items
        .map(item => browseItem(url, item))
        .filter((item): item is BrowseItem => item !== null);
    const toTracks = (items: Media[], offset = 0) => items.flatMap((item, index) =>
        mediaUri(item) ? [{ position: offset + index, item: trackItem(url, item) }] : [],
    );

    async function storedCollection(command: string, uri: string, forceRefresh: boolean) {
        const cached = collections.get(uri);
        if (cached && !forceRefresh) return cached;
        const items = await call<Media[]>(command, collectionArgs(uri));
        collections.set(uri, items);
        return items;
    }

    async function getCategory(category: Category, offset: number, limit: number, favorite = false) {
        return call<Media[]>(`music/${category}/library_items`, {
            offset, limit, ...(favorite ? { favorite: true } : {}),
        });
    }

    async function getSidebarCategory(category: Category) {
        const page = await getCategory(category, 0, 50);
        return [...toAlbums(page), ...(page.length === 50 ? [folder(`ma:library:${category}`, `All ${CATEGORY_NAMES[category].toLowerCase()}`)] : [])];
    }

    return {
        name: "Music Assistant",
        onSettings: openMusicAssistantSettings,
        shortcuts: [
            folder("ma:browse:root", "Providers"),
            folder("ma:library:tracks", "Tracks"),
            folder("ma:library:radios", "Radio"),
            folder("ma:library:audiobooks", "Audiobooks"),
            folder("ma:library:podcasts", "Podcasts"),
            folder("ma:favorites", "Favorites"),
        ],
        async getLibrary() {
            if (!url) return { ok: false, error: "Connect to a Music Assistant server in Settings." };
            const [playlists, albums, artists] = await Promise.all([
                getSidebarCategory("playlists"), getSidebarCategory("albums"), getSidebarCategory("artists"),
            ]);
            return { ok: true, playlists, albums, artists };
        },
        async search(query) {
            if (!url) return { ok: false, error: "Connect to a Music Assistant server in Settings." };
            try {
                const result = await call<Partial<Record<Category | "podcast_episodes", Media[]>>>("music/search", {
                    search_query: query, limit: 20,
                });
                return {
                    ok: true,
                    tracks: toTracks([
                        ...(result.tracks ?? []), ...(result.radios ?? []), ...(result.audiobooks ?? []),
                        ...(result.podcast_episodes ?? []),
                    ]).map(entry => entry.item),
                    albums: toAlbums(result.albums ?? []),
                    artists: toAlbums(result.artists ?? []),
                    playlists: toAlbums(result.playlists ?? []),
                    collections: toAlbums(result.podcasts ?? []),
                };
            } catch (error) {
                return { ok: false, error: errorMessage(error) };
            }
        },
        async getTracks(item, offset, forceRefresh = false) {
            const command = item.entity_type === "playlist" ? "music/playlists/playlist_tracks" : "music/albums/album_tracks";
            const all = await storedCollection(command, item.uri, forceRefresh);
            const next = offset + PAGE_SIZE;
            return { ok: true, items: toTracks(all.slice(offset, next), offset), next_offset: next < all.length ? next : null };
        },
        async getArtistAlbums(item, offset, forceRefresh = false) {
            const all = await storedCollection("music/artists/artist_albums", item.uri, forceRefresh);
            const next = offset + PAGE_SIZE;
            return { ok: true, items: toAlbums(all.slice(offset, next)), next_offset: next < all.length ? next : null };
        },
        async getFolder(item, offset) {
            if (item.uri === "ma:favorites") {
                return {
                    collections: Object.entries(CATEGORY_NAMES).map(([key, name]) => folder(`ma:favorite:${key}`, name)),
                    tracks: [], nextOffset: null,
                };
            }
            let page: Media[];
            let nextOffset: number | null;
            const category = item.uri.split(":")[2] ?? "";
            if (item.uri.startsWith("ma:browse:")) {
                // Provider browse paths can include the server's own back row.
                // The shared breadcrumb handles returning to the parent.
                const path = item.uri.slice("ma:browse:".length);
                const all = await call<Media[]>("music/browse", { path });
                page = all.filter(entry => entry.item_id !== "back" && entry.name !== "..").slice(offset, offset + PAGE_SIZE);
                nextOffset = page.length === PAGE_SIZE ? offset + PAGE_SIZE : null;
            } else if (isCategory(category)) {
                page = await getCategory(category, offset, PAGE_SIZE, item.uri.startsWith("ma:favorite:"));
                nextOffset = page.length === PAGE_SIZE ? offset + PAGE_SIZE : null;
            } else {
                const all = await storedCollection("music/podcasts/podcast_episodes", item.uri, offset === 0);
                page = all.slice(offset, offset + PAGE_SIZE);
                nextOffset = offset + PAGE_SIZE < all.length ? offset + PAGE_SIZE : null;
            }
            const tracks: ContextTrack[] = [];
            const items: BrowseItem[] = [];
            page.forEach((media, index) => {
                const collection = browseItem(url, media);
                if (collection) items.push(collection);
                else if (mediaUri(media)) tracks.push({ position: offset + index, item: trackItem(url, media) });
            });
            return { collections: items, tracks, nextOffset };
        },
    };
}

export function createMusicAssistantLibraryActions(client: MusicAssistant): Pick<LibraryPlayback, "play" | "trackActions"> {
    async function play(item: TrackItem, contextUri?: string, option = "replace") {
        if (!client.status?.signed_in) return { ok: false, error: "Connect to Music Assistant in Settings." };
        if (!client.queueId) return { ok: false, error: "Select an output player before playing music." };
        if (!item.uri) return { ok: false, error: "This item cannot be played." };
        try {
            await call("player_queues/play_media", {
                queue_id: client.queueId, option, media: contextUri ?? item.uri,
                ...(contextUri ? { start_item: item.uri } : {}),
            });
            client.refresh();
            return { ok: true };
        } catch (error) {
            return { ok: false, error: errorMessage(error) };
        }
    }
    return {
        play: (item, contextUri) => play(item, contextUri),
        trackActions(item) {
            if (!item.uri || !client.status?.signed_in) return [];
            const uri = item.uri;
            const libraryItem = /^library:\/\/[^/]+\/(.+)$/.exec(uri);
            const remove = Boolean(item.favorite && libraryItem);
            return [
                { label: "Play next", run: () => play(item, undefined, "next") },
                { label: "Add to queue", run: () => play(item, undefined, "add") },
                {
                    label: remove ? "Remove from favorites" : "Add to favorites",
                    async run() {
                        try {
                            if (remove && libraryItem) {
                                await call("music/favorites/remove_item", {
                                    media_type: item.entity_type, library_item_id: libraryItem[1],
                                });
                            } else await call("music/favorites/add_item", { item: uri });
                            return { ok: true, favorite: !remove };
                        } catch (error) {
                            return { ok: false, error: errorMessage(error) };
                        }
                    },
                },
            ];
        },
    };
}
