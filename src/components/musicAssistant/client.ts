import { Navigation } from "@decky/ui";
import { useCallback, useEffect, useState } from "react";
import { maCommand, maStatus, type MusicAssistantStatus } from "../../api";

export const MUSIC_ASSISTANT_ROUTE = "/solodeck/music-assistant";

export function openMusicAssistant() {
    Navigation.Navigate(MUSIC_ASSISTANT_ROUTE);
    Navigation.CloseSideMenus();
}

export type Media = {
    name: string;
    uri?: string;
    path?: string;
    item_id?: string;
    provider?: string;
    media_type: string;
    duration?: number;
    favorite?: boolean;
    artists?: { name: string }[];
};

export type QueueItem = {
    queue_item_id: string;
    name: string;
    media_item?: Media;
    duration?: number;
};

type Player = {
    player_id: string;
    name: string;
    display_name?: string;
    available: boolean;
    volume_level?: number | null;
    volume_muted?: boolean | null;
    playback_state?: string;
    current_media?: { title?: string; artist?: string };
};

type Queue = {
    queue_id: string;
    state: string;
    current_item?: QueueItem;
    current_index?: number | null;
    elapsed_time?: number;
    shuffle_enabled?: boolean;
    repeat_mode?: "off" | "all" | "one";
};

export async function call<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
    const result = await maCommand(name, args);
    if (!result.ok) throw new Error(result.error ?? "Music Assistant command failed.");
    return result.data as T;
}

export function errorMessage(error: unknown) {
    return error instanceof Error ? error.message : String(error);
}

export function useMusicAssistant() {
    const [status, setStatus] = useState<MusicAssistantStatus>();
    const [players, setPlayers] = useState<Player[]>([]);
    const [override, setOverride] = useState<{ url: string; playerId: string }>();
    const [playerQueue, setPlayerQueue] = useState<{ playerId: string; url: string; queue: Queue | null }>();
    const [queueError, setQueueError] = useState("");
    const [error, setError] = useState("");
    const [actionError, setActionError] = useState("");
    const [refreshKey, setRefreshKey] = useState(0);
    const refresh = useCallback(() => setRefreshKey(value => value + 1), []);
    const url = status?.url;
    const playerKey = `solodeck-ma-player:${url ?? ""}`;
    const savedId = override?.url === url ? override?.playerId : window.localStorage.getItem(playerKey);
    const available = players.filter(player => player.available);
    const localPlayers = available.filter(player => player.name === status?.device_name);
    const player = savedId
        ? available.find(item => item.player_id === savedId)
        : localPlayers.length === 1 ? localPlayers[0] : undefined;
    const playerId = player?.player_id;
    const activeQueue = playerQueue && playerQueue.playerId === playerId && playerQueue.url === url
        ? playerQueue : undefined;
    const queue = activeQueue?.queue;
    const queueId = activeQueue && (queue?.queue_id ?? playerId);
    const signedIn = status?.signed_in;

    useEffect(() => {
        let active = true;
        const update = () => maStatus().then(next => {
            if (active) setStatus(next);
        }).catch(e => { if (active) setError(errorMessage(e)); });
        void update();
        window.addEventListener("solodeck-receiver-change", update);
        return () => {
            active = false;
            window.removeEventListener("solodeck-receiver-change", update);
        };
    }, []);

    useEffect(() => {
        let active = true;
        let timer: number | undefined;
        if (!signedIn) {
            setPlayers([]);
            return;
        }
        async function update() {
            try {
                const next = await call<Player[]>("players/all");
                if (active) {
                    setPlayers(next);
                    setError("");
                }
            } catch (e) {
                if (active) setError(errorMessage(e));
            } finally {
                if (active) timer = window.setTimeout(update, 4000);
            }
        }
        void update();
        return () => {
            active = false;
            window.clearTimeout(timer);
        };
    }, [signedIn, url, refreshKey]);

    useEffect(() => {
        let active = true;
        let timer: number | undefined;
        if (!signedIn || !playerId || !url) return;
        const activePlayer = { playerId, url };
        async function update() {
            try {
                const next = await call<Queue | null>("player_queues/get_active_queue", { player_id: playerId });
                if (active) {
                    setPlayerQueue({ ...activePlayer, queue: next });
                    setQueueError("");
                }
            } catch (e) {
                if (active) setQueueError(errorMessage(e));
            } finally {
                if (active) timer = window.setTimeout(update, 2500);
            }
        }
        void update();
        return () => {
            active = false;
            window.clearTimeout(timer);
        };
    }, [signedIn, url, playerId, refreshKey]);

    async function act(name: string, args: Record<string, unknown>) {
        setActionError("");
        try {
            await call(name, args);
            refresh();
            return true;
        } catch (e) {
            setActionError(errorMessage(e));
            return false;
        }
    }

    return {
        status, player, playerId, queue, queueId, error: actionError || error || (playerId ? queueError : ""),
        players: available,
        select(playerId: string) {
            if (!url) return;
            window.localStorage.setItem(playerKey, playerId);
            setPlayerQueue(undefined);
            setQueueError("");
            setActionError("");
            setOverride({ url, playerId });
        },
        act,
    };
}

export type MusicAssistant = ReturnType<typeof useMusicAssistant>;
