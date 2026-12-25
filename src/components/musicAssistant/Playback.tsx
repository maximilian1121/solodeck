import { ButtonItem, DropdownItem, Navigation, PanelSection, PanelSectionRow, SliderField } from "@decky/ui";
import { useEffect, useRef, useState } from "react";
import { sendspinControl, type DaemonStatus } from "../../api";
import { errorColor, hintStyle } from "../../styles";
import { errorMessage, openMusicAssistant, useMusicAssistant, type MusicAssistant } from "./client";

export function openMusicAssistantSettings() {
    Navigation.Navigate("/solodeck/settings/music-assistant");
    Navigation.CloseSideMenus();
}

export function MusicAssistantError({ message }: { message: string }) {
    return message ? <div role="alert" style={{ ...hintStyle, color: errorColor }}>{message}</div> : null;
}

export function PlayerPicker({ client }: { client: MusicAssistant }) {
    return <DropdownItem label="Output player"
        rgOptions={client.players.map(player => ({
            data: player.player_id, label: player.display_name || player.name,
        }))}
        selectedOption={client.playerId}
        strDefaultLabel={client.players.length ? "Choose a player" : "No players available"}
        disabled={!client.players.length}
        onChange={({ data }) => client.select(data)} />;
}

export function PlaybackControls({ client, compact = false }: { client: MusicAssistant; compact?: boolean }) {
    const { player, playerId, queue, queueId, act } = client;
    const current = queue?.current_item;
    const duration = current?.duration || current?.media_item?.duration || 0;
    const volume = player?.volume_level;
    const [pendingVolume, setPendingVolume] = useState<number>();
    const [pendingSeek, setPendingSeek] = useState<number>();
    const volumeTimer = useRef<number | undefined>(undefined);
    const seekTimer = useRef<number | undefined>(undefined);
    useEffect(() => {
        setPendingVolume(undefined);
        return () => window.clearTimeout(volumeTimer.current);
    }, [playerId]);
    useEffect(() => {
        setPendingSeek(undefined);
        return () => window.clearTimeout(seekTimer.current);
    }, [queueId, current?.queue_item_id]);

    const transport = [
        { name: "Previous", command: "previous" },
        { name: (queue?.state ?? player?.playback_state) === "playing" ? "Pause" : "Play", command: "play_pause" },
        { name: "Next", command: "next" },
    ];
    const repeat = queue?.repeat_mode ?? "off";
    const title = current?.media_item?.name ?? current?.name ?? player?.current_media?.title;
    const artists = current?.media_item?.artists?.map(artist => artist.name).join(", ") || player?.current_media?.artist;
    return <PanelSection title={compact ? "Music Assistant" : "Now playing"}>
        <PanelSectionRow><PlayerPicker client={client} /></PanelSectionRow>
        {title && <PanelSectionRow>
            <div style={{ overflowWrap: "anywhere" }}>
                <strong>{title}</strong>
                {artists && <div style={hintStyle}>{artists}</div>}
            </div>
        </PanelSectionRow>}
        {transport.map(({ name, command }) => <PanelSectionRow key={command}>
            <ButtonItem layout="below" disabled={!playerId}
                onClick={() => act(`players/cmd/${command}`, { player_id: playerId })}>{name}</ButtonItem>
        </PanelSectionRow>)}
        {!compact && queueId && duration > 0 && <PanelSectionRow>
            <SliderField label="Position" min={0} max={Math.ceil(duration)} step={1} showValue valueSuffix="s"
                value={pendingSeek ?? Math.min(duration, Math.round(queue?.elapsed_time ?? 0))}
                onChange={position => {
                    setPendingSeek(position);
                    window.clearTimeout(seekTimer.current);
                    seekTimer.current = window.setTimeout(async () => {
                        await act("player_queues/seek", { queue_id: queueId, position });
                        setPendingSeek(value => value === position ? undefined : value);
                    }, 250);
                }} />
        </PanelSectionRow>}
        {!compact && playerId && typeof volume === "number" && <PanelSectionRow>
            <SliderField label="Volume" min={0} max={100} step={1} showValue valueSuffix="%"
                value={pendingVolume ?? volume}
                onChange={volume_level => {
                    setPendingVolume(volume_level);
                    window.clearTimeout(volumeTimer.current);
                    volumeTimer.current = window.setTimeout(async () => {
                        await act("players/cmd/volume_set", { player_id: playerId, volume_level });
                        setPendingVolume(value => value === volume_level ? undefined : value);
                    }, 250);
                }} />
        </PanelSectionRow>}
        {!compact && playerId && typeof player?.volume_muted === "boolean" && <PanelSectionRow>
            <ButtonItem layout="below" onClick={() => act("players/cmd/volume_mute", {
                player_id: playerId, muted: !player.volume_muted,
            })}>{player.volume_muted ? "Unmute" : "Mute"}</ButtonItem>
        </PanelSectionRow>}
        {!compact && playerId && <PanelSectionRow>
            <ButtonItem layout="below" onClick={() => act("players/cmd/stop", { player_id: playerId })}>Stop</ButtonItem>
        </PanelSectionRow>}
        {!compact && queueId && <>
            <PanelSectionRow>
                <ButtonItem layout="below" onClick={() => act("player_queues/shuffle", {
                    queue_id: queueId, shuffle_enabled: !queue?.shuffle_enabled,
                })}>Shuffle {queue?.shuffle_enabled ? "on" : "off"}</ButtonItem>
            </PanelSectionRow>
            <PanelSectionRow>
                <ButtonItem layout="below" onClick={() => act("player_queues/repeat", {
                    queue_id: queueId, repeat_mode: repeat === "off" ? "all" : repeat === "all" ? "one" : "off",
                })}>Repeat {repeat}</ButtonItem>
            </PanelSectionRow>
        </>}
        <MusicAssistantError message={client.error} />
    </PanelSection>;
}

export function MusicAssistantQuickAccess({ daemon }: { daemon: DaemonStatus }) {
    const client = useMusicAssistant();
    const [error, setError] = useState("");
    return <>
        {client.status?.signed_in ? <PlaybackControls client={client} compact /> : <PanelSection title="Music Assistant">
            {daemon.running && (["Previous", "PlayPause", "Next"] as const).map(action =>
                <PanelSectionRow key={action}><ButtonItem layout="below" onClick={async () => {
                    try {
                        const result = await sendspinControl(action);
                        setError(result.error ?? "");
                    } catch (e) {
                        setError(errorMessage(e));
                    }
                }}>{action === "PlayPause" ? "Play / Pause" : action}</ButtonItem></PanelSectionRow>
            )}
            <MusicAssistantError message={error || client.error} />
        </PanelSection>}
        <PanelSection>
            {client.status?.signed_in && <PanelSectionRow>
                <ButtonItem layout="below" onClick={openMusicAssistant}>Open Music Assistant library</ButtonItem>
            </PanelSectionRow>}
            <PanelSectionRow>
                <ButtonItem layout="below" onClick={openMusicAssistantSettings}>
                    {client.status?.signed_in ? "Music Assistant settings" : "Set up Music Assistant"}
                </ButtonItem>
            </PanelSectionRow>
        </PanelSection>
    </>;
}
