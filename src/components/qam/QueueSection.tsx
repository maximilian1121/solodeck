import { PanelSectionRow, type GamepadEvent } from "@decky/ui";
import { useEffect, useRef } from "react";
import TrackDetailsFocusable, { QUEUE_ROW_PROGRESS, type TrackItem } from "../TrackDetailsFocusable";

export type QueueEntry = {
    uid?: string;
    source?: string;
    item: TrackItem;
};

const quietMessageStyle = {
    width: "100%",
    boxSizing: "border-box" as const,
    color: "var(--gpColor-Grey)",
    fontSize: "13px",
    lineHeight: 1.4,
    padding: "8px 12px",
} as const;

function useQueueRowExpansion() {
    const focusedRow = useRef<HTMLDivElement | null>(null);
    const expandedRow = useRef<HTMLDivElement | null>(null);
    const frame = useRef<number | null>(null);
    const animations = useRef(new Map<HTMLDivElement, Animation>());

    useEffect(() => {
        const running = animations.current;
        return () => {
            if (frame.current !== null) window.cancelAnimationFrame(frame.current);
            frame.current = null;
            for (const animation of running.values()) animation.cancel();
            running.clear();
        };
    }, []);

    return (row: HTMLDivElement, focused: boolean) => {
        if (focused) focusedRow.current = row;
        else if (focusedRow.current === row) focusedRow.current = null;

        if (frame.current !== null) return;
        frame.current = window.requestAnimationFrame(() => {
            frame.current = null;
            const next = focusedRow.current;
            const previous = expandedRow.current;
            if (next === previous) return;
            expandedRow.current = next;

            const running = animations.current;
            const rows = new Set(running.keys());
            if (previous) rows.add(previous);
            if (next) rows.add(next);

            // Read all in-flight progress values before changing any. Giving
            // every row the same easing and start time keeps their total
            // height constant while the expansion moves through the queue.
            const values = Array.from(rows, (element) => ({
                element,
                from: element.isConnected
                    ? Number(getComputedStyle(element).getPropertyValue(QUEUE_ROW_PROGRESS))
                    : null,
            }));
            for (const { element, from } of values) {
                running.get(element)?.cancel();
                running.delete(element);
                if (from === null) continue;

                const to = element === next ? "1" : "0";
                element.style.setProperty(QUEUE_ROW_PROGRESS, to);
                const animation = element.animate([
                    { [QUEUE_ROW_PROGRESS]: String(from) },
                    { [QUEUE_ROW_PROGRESS]: to },
                ], {
                    duration: 220, easing: "ease", fill: "backwards",
                });
                const startTime = element.ownerDocument.timeline.currentTime;
                if (startTime !== null) animation.startTime = startTime;
                running.set(element, animation);
                animation.onfinish = () => {
                    if (running.get(element) === animation) running.delete(element);
                };
            }
        });
    };
}

export function QueueSection({
    isDjPlayback,
    repeatMode,
    promotingEntry,
    promotingUri,
    upcoming,
    canDisplayTrack,
    onOpenTrackContextMenu,
}: {
    isDjPlayback: boolean;
    repeatMode: string;
    promotingEntry: QueueEntry | null;
    promotingUri: string | null;
    upcoming: QueueEntry[];
    canDisplayTrack: (item: TrackItem) => boolean;
    onOpenTrackContextMenu: (item: TrackItem, event: GamepadEvent, queueId?: string) => void;
}) {
    const onQueueFocusChange = useQueueRowExpansion();
    if (isDjPlayback || repeatMode === "track") return null;

    const visibleUpcoming = upcoming.filter((entry) =>
        canDisplayTrack(entry.item),
    );
    const visiblePromotingEntry =
        promotingEntry &&
        promotingUri === promotingEntry.item.uri &&
        canDisplayTrack(promotingEntry.item)
            ? promotingEntry
            : null;

    return (
        <>
            <style>{`@property ${QUEUE_ROW_PROGRESS} { syntax: "<number>"; inherits: true; initial-value: 0; }`}</style>
            <PanelSectionRow>
                <div style={{ fontSize: "14px", fontWeight: 600, lineHeight: 1.3, paddingBottom: "10px" }}>
                    Up Next
                </div>
            </PanelSectionRow>
            {visiblePromotingEntry && (
                <PanelSectionRow
                    key={`promoting-${visiblePromotingEntry.uid ?? promotingUri}`}
                >
                    <TrackDetailsFocusable
                        item={visiblePromotingEntry.item}
                        mode="small"
                        onQueueFocusChange={onQueueFocusChange}
                        promoting
                        onSecondaryButton={(event) =>
                            onOpenTrackContextMenu(visiblePromotingEntry.item, event)
                        }
                    />
                </PanelSectionRow>
            )}
            {visibleUpcoming.length > 0 || visiblePromotingEntry ? (
                visibleUpcoming.map((entry, index) => (
                    <PanelSectionRow
                        key={entry.uid ?? entry.item.uri ?? index}
                    >
                        <TrackDetailsFocusable
                            item={entry.item}
                            mode="small"
                            onQueueFocusChange={onQueueFocusChange}
                            onSecondaryButton={(event) =>
                                onOpenTrackContextMenu(entry.item, event, entry.uid)
                            }
                        />
                    </PanelSectionRow>
                ))
            ) : (
                <PanelSectionRow>
                    <div style={quietMessageStyle}>
                        {upcoming.length > 0
                            ? "Checking track details..."
                            : "Queue is empty."}
                    </div>
                </PanelSectionRow>
            )}
        </>
    );
}
