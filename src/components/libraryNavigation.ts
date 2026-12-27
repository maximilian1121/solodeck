import { Navigation } from "@decky/ui";
import type { BrowseItem } from "../api";

export const MUSIC_LIBRARY_ROUTE = "/solodeck/library";
export const LEGACY_MUSIC_ASSISTANT_ROUTE = "/solodeck/music-assistant";

export type MusicLibraryRequest = {
    id: number;
    initialBrowseItem?: BrowseItem;
};

let currentRequest: MusicLibraryRequest = { id: 0 };
const listeners = new Set<() => void>();

export function getMusicLibraryRequest(): MusicLibraryRequest {
    return currentRequest;
}

export function subscribeMusicLibraryRequest(listener: () => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

export function openMusicLibraryPage(initialBrowseItem?: BrowseItem) {
    currentRequest = {
        id: currentRequest.id + 1,
        initialBrowseItem,
    };
    listeners.forEach((listener) => listener());
    Navigation.Navigate(MUSIC_LIBRARY_ROUTE);
    Navigation.CloseSideMenus();
}

export function closeMusicLibraryPage() {
    Navigation.NavigateBack();
}
