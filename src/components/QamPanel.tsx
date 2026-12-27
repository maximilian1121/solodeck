import {
    ButtonItem, Focusable, NavEntryPositionPreferences, PanelSection, PanelSectionRow,
    showContextMenu, SliderField, staticClasses,
} from "@decky/ui";
import { FaCheckCircle, FaCircle, FaPause, FaPlay, FaRandom, FaRedo, FaStepBackward, FaStepForward } from "react-icons/fa";
import { useRef, useState } from "react";
import type { TrackItem } from "./TrackDetailsFocusable";
import { TrackContextMenu } from "./library/TrackContextMenu";
import { ActionControl, SmoothSeekSlider } from "./playback";
import { openMusicLibraryPage } from "./libraryNavigation";
import { QueueSection } from "./qam/QueueSection";
import { NowPlayingSection } from "./qam/NowPlayingSection";
import type { PlaybackProvider } from "./qam/playbackProvider";
import { useSoloistPlayback } from "./qam/useSoloistPlayback";
import { useMusicAssistantPlayback } from "./musicAssistant/usePlayback";
import { useReceiverMode } from "./useReceiverMode";

export default function QamPanel() {
    const { status, error } = useReceiverMode(true);
    if (!status) return <div>{error || "Loading receiver…"}</div>;
    return status.receiver === "soloist"
        ? <SoloistPanel />
        : <MusicAssistantPanel running={status.running} />;
}

function SoloistPanel() {
    return <PlaybackPanel provider={useSoloistPlayback()} />;
}

function MusicAssistantPanel({ running }: { running: boolean }) {
    return <PlaybackPanel provider={useMusicAssistantPlayback(running)} />;
}

function PlaybackPanel({ provider }: { provider: PlaybackProvider }) {
    const {
        trackDetails, upcoming, promotingEntry = null, promotingUri = null,
        isDjPlayback = false, ready, connectionStatus, controlError, isPlaying,
        isShuffle, repeatMode, positionMs, durationMs, volume, canDisplayTrack,
    } = provider;
    const panelBodyRef = useRef<HTMLDivElement>(null);
    const [deviceControlFocused, setDeviceControlFocused] = useState(false);
    const [focusedAction, setFocusedAction] = useState<string | null>(null);

    const openTrackContextMenu = (
        item: TrackItem,
        event: import("@decky/ui").GamepadEvent,
        queueId?: string,
    ) => {
        const title =
            item.decorations?.identity?.name ?? item.name ?? "Unknown track";
        const artists = (item.decorations?.creators ?? [])
            .map((creator) => {
                const entity = creator.entity;
                const identity = entity?.decorations?.identity;
                const uri = entity?.uri ?? identity?.uri;
                return typeof uri === "string" &&
                    typeof identity?.name === "string"
                    ? { uri, name: identity.name }
                    : null;
            })
            .filter(
                (artist): artist is { uri: string; name: string } =>
                    artist !== null,
            );
        const album = item.decorations?.parent?.entity;
        const albumUri = album?.uri;
        const albumName = album?.decorations?.identity?.name;
        const albumImage =
            item.decorations?.visual_identity?.cover?.[0]?.url ?? null;

        showContextMenu(
            <TrackContextMenu
                title={title}
                actions={queueId ? [
                    ...(provider.onPlayQueueItem ? [{ label: "Play from here", run: () => provider.onPlayQueueItem?.(queueId) }] : []),
                    ...(provider.onRemoveQueueItem ? [{ label: "Remove from queue", run: () => provider.onRemoveQueueItem?.(queueId) }] : []),
                ] : undefined}
                artists={artists}
                albumAvailable={Boolean(albumUri && albumName)}
                onOpenAlbum={() => {
                    if (!albumUri || !albumName) return;
                    openMusicLibraryPage({
                        uri: albumUri,
                        name: albumName,
                        entity_type: "album",
                        image_url: albumImage,
                    });
                }}
                onOpenArtist={(artist) =>
                    openMusicLibraryPage({
                        uri: artist.uri,
                        name: artist.name,
                        entity_type: "artist",
                        image_url: null,
                    })
                }
            />,
            event.currentTarget as HTMLElement,
        );
    };

    const scrollPanelToTop = () => {
        let element: HTMLElement | null = panelBodyRef.current;
        while (element && element !== document.body) {
            const overflowY = window.getComputedStyle(element).overflowY;
            if (
                /(auto|scroll|overlay)/.test(overflowY) &&
                element.scrollHeight > element.clientHeight + 1
            ) {
                element.scrollTo({ top: 0, behavior: "smooth" });
                return;
            }
            element = element.parentElement;
        }
    };

    return (
        <>
            <div
                className={staticClasses.Title}
                style={{
                    display: "flex",
                    paddingRight: "16px",
                    position: "sticky",
                    top: "0px",
                }}
            >
                <div style={{ marginRight: "auto", flex: "0.9 1 0%" }}>
                    solodeck
                </div>
            </div>
            <div ref={panelBodyRef} style={{ paddingTop: "16px" }}>
                <PanelSection>
                    <NowPlayingSection
                        isDjPlayback={isDjPlayback}
                        deviceLabel={provider.deviceLabel}
                        deviceControlFocused={deviceControlFocused}
                        onDeviceSelect={provider.onDeviceSelect}
                        onDeviceFocusChange={setDeviceControlFocused}
                        trackDetails={trackDetails}
                        canDisplayTrack={canDisplayTrack}
                        onTrackContextMenu={(event) =>
                            trackDetails && openTrackContextMenu(trackDetails, event)
                        }
                    />
                    {ready && provider.canSeek !== false && durationMs > 0 && (
                        <PanelSectionRow>
                            <div onFocusCapture={scrollPanelToTop}>
                                <SmoothSeekSlider
                                    positionMs={positionMs}
                                    durationMs={durationMs}
                                    onChange={provider.onSeek}
                                />
                            </div>
                        </PanelSectionRow>
                    )}
                    <PanelSectionRow>
                        <Focusable
                            onFocusCapture={scrollPanelToTop}
                            flow-children="horizontal"
                            navEntryPreferPosition={
                                NavEntryPositionPreferences.PREFERRED_CHILD
                            }
                            noFocusRing
                            style={{
                                display: "flex",
                                justifyContent: "center",
                                alignItems: "center",
                                gap: "8px",
                                width: "fit-content",
                                maxWidth: "100%",
                                margin: "0 auto",
                                opacity: ready ? 1 : 0.5,
                            }}
                        >
                            {[
                                {
                                    id: "shuffle",
                                    label: isShuffle
                                        ? "Shuffle on"
                                        : "Shuffle off",
                                    icon: <FaRandom size={18} />,
                                    active: isShuffle,
                                    onActivate: provider.onShuffle,
                                    disabled: provider.canSetQueueMode === false,
                                },
                                {
                                    id: "previous",
                                    label: "Previous",
                                    icon: <FaStepBackward size={18} />,
                                    active: false,
                                    onActivate: provider.onPrevious,
                                },
                                {
                                    id: "play-pause",
                                    label: isPlaying ? "Pause" : "Play",
                                    icon: isPlaying ? (
                                        <FaPause size={20} />
                                    ) : (
                                        <FaPlay size={20} />
                                    ),
                                    active: false,
                                    preferredFocus: true,
                                    onActivate: provider.onPlayPause,
                                },
                                {
                                    id: "next",
                                    label: "Next",
                                    icon: <FaStepForward size={18} />,
                                    active: false,
                                    onActivate: provider.onNext,
                                },
                                {
                                    id: "loop",
                                    label:
                                        repeatMode === "track"
                                            ? "Loop 1"
                                            : repeatMode === "context"
                                              ? "Loop on"
                                              : "Loop off",
                                    icon: (
                                        <span
                                            style={{
                                                display: "inline-flex",
                                                alignItems: "center",
                                                gap: "2px",
                                            }}
                                        >
                                            <FaRedo size={18} />
                                            {repeatMode === "track" && (
                                                <span
                                                    style={{
                                                        fontSize: "10px",
                                                        fontWeight: "bold",
                                                    }}
                                                >
                                                    1
                                                </span>
                                            )}
                                        </span>
                                    ),
                                    active: repeatMode !== "off",
                                    onActivate: provider.onRepeat,
                                    disabled: provider.canSetQueueMode === false,
                                },
                            ].map((control) => (
                                <ActionControl
                                    key={control.id}
                                    id={control.id}
                                    label={control.label}
                                    icon={control.icon}
                                    focused={focusedAction === control.id}
                                    active={control.active}
                                    preferredFocus={control.preferredFocus}
                                    onFocusChange={(focused) =>
                                        setFocusedAction((current) =>
                                            focused
                                                ? control.id
                                                : current === control.id
                                                  ? null
                                                  : current,
                                        )
                                    }
                                    onActivate={() => { if (ready && !control.disabled) control.onActivate(); }}
                                />
                            ))}
                        </Focusable>
                    </PanelSectionRow>
                    {controlError && (
                        <PanelSectionRow>
                            <div
                                role="alert"
                                style={{
                                    width: "100%",
                                    boxSizing: "border-box",
                                    borderRadius: "4px",
                                    backgroundColor: "rgba(255, 91, 91, 0.1)",
                                    color: "var(--gpColor-Red)",
                                    fontSize: "13px",
                                    lineHeight: 1.4,
                                    padding: "8px 12px",
                                }}
                            >
                                {controlError}
                            </div>
                        </PanelSectionRow>
                    )}
                    <QueueSection
                        isDjPlayback={isDjPlayback}
                        repeatMode={repeatMode}
                        promotingEntry={promotingEntry}
                        promotingUri={promotingUri}
                        upcoming={upcoming}
                        canDisplayTrack={canDisplayTrack}
                        onOpenTrackContextMenu={openTrackContextMenu}
                    />
                    <PanelSectionRow>
                        <ButtonItem
                            layout="below"
                            onClick={() => openMusicLibraryPage()}
                        >
                            Browse Library
                        </ButtonItem>
                    </PanelSectionRow>
                    <PanelSectionRow>
                        <SliderField
                            label={`Volume ${volume}%`}
                            value={volume}
                            min={0}
                            max={100}
                            step={1}
                            showValue={false}
                            disabled={!ready || provider.canSetVolume === false}
                            onChange={provider.onVolume}
                        />
                    </PanelSectionRow>
                    <PanelSectionRow>
                        <div
                            style={{
                                display: "flex",
                                alignItems: "center",
                                gap: "8px",
                                width: "100%",
                                color: "var(--gpColor-Grey)",
                                fontSize: "12px",
                                lineHeight: 1.4,
                                padding: "8px 0",
                                borderTop:
                                    "1px solid var(--gpSystem-Separator)",
                            }}
                        >
                            {provider.connected ? (
                                <FaCheckCircle
                                    aria-hidden="true"
                                    color="var(--gpColor-Green)"
                                />
                            ) : (
                                <FaCircle
                                    aria-hidden="true"
                                    color="var(--gpColor-Grey)"
                                    size={10}
                                />
                            )}
                            <span>{connectionStatus}</span>
                        </div>
                    </PanelSectionRow>
                </PanelSection>
            </div>
        </>
    );
}
