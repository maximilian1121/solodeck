import type { GamepadEvent } from "@decky/ui";
import type { TrackItem } from "../TrackDetailsFocusable";
import type { QueueEntry } from "./QueueSection";

export type RepeatMode = "off" | "context" | "track";

export type PlaybackProvider = {
    trackDetails: TrackItem | null;
    upcoming: QueueEntry[];
    promotingEntry?: QueueEntry | null;
    promotingUri?: string | null;
    isDjPlayback?: boolean;
    deviceLabel?: string;
    onDeviceSelect?: (event: GamepadEvent) => void;
    ready: boolean;
    connected: boolean;
    connectionStatus: string;
    controlError: string;
    isPlaying: boolean;
    isShuffle: boolean;
    repeatMode: RepeatMode;
    positionMs: number;
    durationMs: number;
    volume: number;
    canDisplayTrack: (item: TrackItem) => boolean;
    canSeek?: boolean;
    canSetVolume?: boolean;
    canSetQueueMode?: boolean;
    onSeek: (positionMs: number) => void;
    onVolume: (volume: number) => void;
    onPlayPause: () => void;
    onPrevious: () => void;
    onNext: () => void;
    onShuffle: () => void;
    onRepeat: () => void;
    onPlayQueueItem?: (id: string) => void;
    onRemoveQueueItem?: (id: string) => void;
};
