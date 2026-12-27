import type { BrowseItem, TrackLyrics } from "../../api";
import type { TrackItem } from "../TrackDetailsFocusable";
import type { Media, MediaImage, QueueItem } from "./client";

export function mediaUri(item?: Media) {
    if (!item) return undefined;
    return item.uri ?? (item.provider && item.item_id && item.media_type
        ? `${item.provider}://${item.media_type}/${item.item_id}` : undefined);
}

function artwork(url: string, image?: MediaImage): string | null {
    if (!image) return null;
    if (image.remotely_accessible && /^https?:\/\//i.test(image.path)) return image.path;
    if (!url) return null;
    if (image.proxy_id) return `${url}/imageproxy/${encodeURIComponent(image.proxy_id)}?size=768`;
    if (image.path && image.provider) {
        const path = encodeURIComponent(encodeURIComponent(image.path));
        return `${url}/imageproxy?path=${path}&provider=${encodeURIComponent(image.provider)}&size=768`;
    }
    return null;
}

function mediaImage(item?: Media) {
    return item?.metadata?.images?.find(image => image.type === "thumb") ?? item?.image;
}

const collectionTypes = new Set(["artist", "album", "playlist", "podcast", "folder", "browse_folder"]);

export function browseItem(url: string, media: Media): BrowseItem | null {
    const uri = mediaUri(media);
    const folder = media.path || media.media_type === "podcast";
    if ((!uri && !media.path) || (!folder && !collectionTypes.has(media.media_type))) return null;
    const type = media.media_type;
    return {
        uri: media.path ? `ma:browse:${media.path}` : uri!,
        name: media.name,
        entity_type: type === "artist" || type === "album" || type === "playlist" ? type : "folder",
        image_url: artwork(url, mediaImage(media)),
        creators: media.artists?.map(artist => ({ name: artist.name, uri: mediaUri(artist) })),
    };
}

export function trackItem(url: string, media?: Media, queued?: QueueItem): TrackItem {
    const uri = mediaUri(media);
    const name = media?.name ?? queued?.name;
    const cover = artwork(url, mediaImage(media) ?? queued?.image ?? mediaImage(media?.album));
    const duration = media?.duration ?? queued?.duration ?? 0;
    return {
        uri, name, entity_type: media?.media_type ?? "track",
        favorite: media?.favorite,
        decorations: {
            identity: { uri, name },
            visual_identity: { cover: cover ? [{ url: cover, size: "large" }] : [] },
            playback: { duration_ms: duration * 1000 },
            creators: media?.artists?.map(artist => ({
                entity: { uri: mediaUri(artist), decorations: { identity: { name: artist.name } } },
            })),
            parent: media?.album && {
                entity: { uri: mediaUri(media.album), decorations: { identity: { name: media.album.name } } },
            },
        },
    };
}

export function musicAssistantLyrics(lrc?: string | null, plain?: string | null): TrackLyrics | null {
    const lines = (lrc ?? "").split(/\r?\n/).flatMap(line => {
        const stamps = [...line.matchAll(/\[(\d+):([0-5]?\d)(?:[.:](\d{1,3}))?\]/g)];
        if (!stamps.length) return [];
        const last = stamps[stamps.length - 1];
        const words = line.slice((last.index ?? 0) + last[0].length).trim();
        if (!words) return [];
        return stamps.map(([, minutes, seconds, fraction]) => ({
            start_time_ms: (Number(minutes) * 60 + Number(seconds)) * 1000 + Number((fraction ?? "").padEnd(3, "0")),
            end_time_ms: null,
            words,
        }));
    }).sort((a, b) => a.start_time_ms - b.start_time_ms);
    if (lines.length) return { ok: true, sync_type: "LINE_SYNCED", lines };
    const text = plain?.trim();
    return text ? {
        ok: true,
        sync_type: "UNSYNCED",
        lines: text.split(/\r?\n/).map(words => ({ start_time_ms: 0, end_time_ms: null, words })),
    } : null;
}
