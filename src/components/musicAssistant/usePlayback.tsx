import { showContextMenu, Menu, MenuItem } from "@decky/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { sendspinControl } from "../../api";
import { openMusicAssistantSettings } from "./settingsNavigation";
import { call, errorMessage, useMusicAssistant, type MusicAssistant, type QueueItem } from "./client";
import { mediaUri, trackItem } from "./media";
import type { PlaybackProvider, RepeatMode } from "../qam/playbackProvider";
import type { PlaybackProgressSnapshot, PlaybackSnapshot } from "../playbackSnapshot";

export function openOutputMenu(client: MusicAssistant, target: HTMLElement) {
    if (!client.status?.signed_in) {
        openMusicAssistantSettings();
        return;
    }
    showContextMenu(<Menu label="Output player">
        {client.players.map(player => <MenuItem
            key={player.player_id} disabled={player.player_id === client.playerId}
            onSelected={() => client.select(player.player_id)}>
            {player.display_name || player.name}
        </MenuItem>)}
        {client.player && <MenuItem onSelected={() => client.act("players/cmd/stop", { player_id: client.playerId })}>
            Stop playback
        </MenuItem>}
        {client.player && typeof client.player.volume_muted === "boolean" && <MenuItem
            onSelected={() => client.act("players/cmd/volume_mute", {
                player_id: client.playerId, muted: !client.player?.volume_muted,
            })}>
            {client.player.volume_muted ? "Unmute" : "Mute"}
        </MenuItem>}
        <MenuItem onSelected={openMusicAssistantSettings}>Music Assistant settings</MenuItem>
    </Menu>, target);
}

export function useMusicAssistantPlayback(running: boolean): PlaybackProvider {
    const client = useMusicAssistant();
    const { status, player, playerId, queue, queueId, act } = client;
    const { snapshot, progress } = useMusicAssistantNowPlaying(client);
    const [queued, setQueued] = useState<{ id: string; items: QueueItem[] }>();
    const [queueError, setQueueError] = useState("");
    const [localError, setLocalError] = useState("");
    const [refreshQueue, setRefreshQueue] = useState(0);
    const [positionMs, setPositionMs] = useState(progress.positionMs);
    const [volume, setVolume] = useState<number>();
    const seekTimer = useRef<number | undefined>(undefined);
    const volumeTimer = useRef<number | undefined>(undefined);
    const offset = queue?.current_index == null ? 0 : queue.current_index + 1;
    const currentItemId = queue?.current_item?.queue_item_id;
    const queueKey = queueId ? JSON.stringify([status?.url, queueId, offset, currentItemId]) : undefined;

    useEffect(() => {
        setQueueError("");
        if (!queueId || !queueKey) return;
        let active = true;
        let timer: number | undefined;
        async function refresh(id: string, key: string) {
            try {
                const items = await call<QueueItem[]>("player_queues/items", { queue_id: id, offset, limit: 40 });
                if (active) {
                    setQueued({ id: key, items });
                    setQueueError("");
                }
            } catch (error) {
                if (active) setQueueError(errorMessage(error));
            } finally {
                if (active) timer = window.setTimeout(() => void refresh(id, key), 3000);
            }
        }
        void refresh(queueId, queueKey);
        return () => {
            active = false;
            window.clearTimeout(timer);
        };
    }, [queueId, queueKey, offset, refreshQueue]);

    useEffect(() => {
        function update() {
            if (seekTimer.current !== undefined) return;
            const elapsed = progress.isPlaying ? Math.max(0, Date.now() - progress.timestampMs) : 0;
            setPositionMs(Math.min(progress.durationMs || Number.MAX_SAFE_INTEGER, progress.positionMs + elapsed));
        }
        update();
        if (!progress.isPlaying) return;
        const timer = window.setInterval(update, 100);
        return () => window.clearInterval(timer);
    }, [progress]);

    useEffect(() => () => {
        window.clearTimeout(seekTimer.current);
        seekTimer.current = undefined;
    }, [playerId, currentItemId]);
    useEffect(() => {
        setVolume(undefined);
        return () => window.clearTimeout(volumeTimer.current);
    }, [playerId]);

    async function transport(name: string, local: "Previous" | "PlayPause" | "Next") {
        if (playerId) {
            await act(`players/cmd/${name}`, { player_id: playerId });
        } else if (running && !status?.signed_in) {
            try {
                const result = await sendspinControl(local);
                setLocalError(result.error ?? "");
            } catch (error) {
                setLocalError(errorMessage(error));
            }
        }
    }

    async function queueAction(name: string, args: Record<string, unknown>) {
        if (queueId && await act(`player_queues/${name}`, { queue_id: queueId, ...args })) {
            setRefreshQueue(value => value + 1);
        }
    }

    const repeatMode: RepeatMode = queue?.repeat_mode === "one" ? "track"
        : queue?.repeat_mode === "all" ? "context" : "off";
    return {
        trackDetails: snapshot.currentTrack,
        upcoming: queued && queued.id === queueKey ? queued.items.map(item => ({
            uid: item.queue_item_id, item: trackItem(status?.url ?? "", item.media_item, item),
        })) : [],
        deviceLabel: !status?.signed_in ? "Set up Music Assistant"
            : player ? `Playing on ${player.display_name || player.name}` : "Choose an output player",
        onDeviceSelect: event => openOutputMenu(client, event.currentTarget as HTMLElement),
        ready: Boolean(playerId || (running && status && !status.signed_in)),
        connected: Boolean(status?.signed_in && !client.connectionError),
        connectionStatus: status?.signed_in
            ? client.connectionError ? "Music Assistant connection unavailable" : "Connected to Music Assistant"
            : running ? "Sendspin is running" : "Music Assistant setup required",
        controlError: client.error || queueError || localError,
        isPlaying: progress.isPlaying,
        isShuffle: Boolean(queue?.shuffle_enabled),
        repeatMode,
        positionMs,
        durationMs: progress.durationMs,
        volume: volume ?? player?.volume_level ?? 0,
        canDisplayTrack: item => Boolean(item.name),
        canSeek: Boolean(queue?.current_item),
        canSetVolume: typeof player?.volume_level === "number",
        canSetQueueMode: Boolean(queueId),
        onSeek(position) {
            setPositionMs(position);
            window.clearTimeout(seekTimer.current);
            seekTimer.current = window.setTimeout(async () => {
                await queueAction("seek", { position: Math.round(position / 1000) });
                seekTimer.current = undefined;
            }, 350);
        },
        onVolume(value) {
            if (!playerId) return;
            setVolume(value);
            window.clearTimeout(volumeTimer.current);
            volumeTimer.current = window.setTimeout(async () => {
                await act("players/cmd/volume_set", { player_id: playerId, volume_level: value });
                setVolume(current => current === value ? undefined : current);
            }, 180);
        },
        onPlayPause: () => void transport("play_pause", "PlayPause"),
        onPrevious: () => void transport("previous", "Previous"),
        onNext: () => void transport("next", "Next"),
        onShuffle: () => void queueAction("shuffle", { shuffle_enabled: !queue?.shuffle_enabled }),
        onRepeat: () => void queueAction("repeat", { repeat_mode: repeatMode === "off" ? "all" : repeatMode === "context" ? "one" : "off" }),
        onPlayQueueItem: id => void queueAction("play_index", { index: id }),
        onRemoveQueueItem: id => void queueAction("delete_item", { item_id_or_index: id }),
    };
}

export function useMusicAssistantNowPlaying(client: MusicAssistant) {
    const { player, queue, status } = client;
    const current = queue?.current_item;
    const media = player?.current_media;
    const currentTrack = useMemo(() => {
        if (current) return trackItem(status?.url ?? "", current.media_item, current);
        if (!media?.title) return null;
        return trackItem(status?.url ?? "", {
            name: media.title, media_type: "track", duration: media.duration,
            artists: media.artist ? [{ name: media.artist, media_type: "artist" }] : undefined,
            image: media.image_url ? { path: media.image_url, remotely_accessible: true } : undefined,
        });
    }, [current, media, status?.url]);
    const snapshot = useMemo<PlaybackSnapshot>(() => ({
        currentTrack, currentTrackUri: currentTrack?.uri ?? null, contextUri: mediaUri(current?.origin?.container) ?? null,
        currentTrackAlbumUri: currentTrack?.decorations?.parent?.entity?.uri ?? null, upcomingTracks: [],
    }), [currentTrack, current?.origin?.container]);
    const progress = useMemo<PlaybackProgressSnapshot>(() => ({
        positionMs: Math.max(0, (queue?.elapsed_time ?? 0) * 1000),
        timestampMs: queue?.elapsed_time_last_updated ? queue.elapsed_time_last_updated * 1000 : Date.now(),
        isPlaying: (queue?.state ?? player?.playback_state) === "playing",
        durationMs: currentTrack?.decorations?.playback?.duration_ms ?? 0,
    }), [queue, player?.playback_state, currentTrack]);
    return { snapshot, progress };
}
