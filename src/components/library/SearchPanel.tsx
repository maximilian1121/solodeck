import { Focusable, Tabs, TextField } from "@decky/ui";
import type { ReactNode } from "react";
import type { BrowseItem, ContextTrack, LibrarySearchResults } from "../../api";
import { quietMessageStyle } from "./explorerCache";

type SearchTab = "all" | "tracks" | "albums" | "artists" | "playlists";

type SearchPanelProps = {
    providerName: string;
    searchText: string;
    onSearchTextChange: (value: string) => void;
    searchLoading: boolean;
    searchResults: LibrarySearchResults | null;
    activeTab: SearchTab;
    onShowTab: (tab: SearchTab) => void;
    onBrowseItem: (item: BrowseItem) => void;
    renderBrowseButton: (item: BrowseItem, onClick: () => void) => ReactNode;
    renderTrackButton: (entry: ContextTrack) => ReactNode;
};

export default function SearchPanel({
    providerName,
    searchText,
    onSearchTextChange,
    searchLoading,
    searchResults,
    activeTab,
    onShowTab,
    onBrowseItem,
    renderBrowseButton,
    renderTrackButton,
}: SearchPanelProps) {
    const status = (
        <>
            {searchLoading && <div style={quietMessageStyle}>Searching {providerName}...</div>}
            {searchResults && !searchResults.ok && (
                <div style={{ ...quietMessageStyle, color: "var(--gpColor-Red)" }}>
                    {searchResults.error}
                </div>
            )}
            {searchResults?.ok && !searchLoading && !(
                searchResults.tracks?.length ||
                searchResults.playlists?.length ||
                searchResults.albums?.length ||
                searchResults.artists?.length || searchResults.collections?.length
            ) && <div style={quietMessageStyle}>No results found. Try a different search.</div>}
        </>
    );
    const browseRows = (items: BrowseItem[] | undefined) =>
        items?.map((item) => renderBrowseButton(item, () => onBrowseItem(item)));

    const tabs: { id: SearchTab; title: string }[] = [
        { id: "all", title: "All" },
        { id: "tracks", title: "Tracks" },
        { id: "albums", title: "Albums" },
        { id: "artists", title: "Artists" },
        { id: "playlists", title: "Playlists" },
    ];

    const tabContent: Record<SearchTab, ReactNode> = {
        all: <>
            {searchResults?.tracks?.map((item, position) => renderTrackButton({ item, position }))}
            {browseRows([
                ...(searchResults?.playlists ?? []),
                ...(searchResults?.artists ?? []),
                ...(searchResults?.albums ?? []),
                ...(searchResults?.collections ?? []),
            ])}
        </>,
        tracks: searchResults?.tracks?.map((item, position) => renderTrackButton({ item, position })),
        albums: browseRows(searchResults?.albums),
        artists: browseRows(searchResults?.artists),
        playlists: browseRows(searchResults?.playlists),
    };

    return (
        <div style={{ height: "100%", minHeight: 0, minWidth: 0, display: "flex", flexDirection: "column", overflow: "hidden" }}>
            <Focusable flow-children="vertical" style={{ flex: "0 0 auto", minHeight: 0 }}>
                <TextField
                    label={`Search ${providerName}`}
                    value={searchText}
                    onChange={(event) => onSearchTextChange(event.target.value)}
                    onKeyDown={(event) => {
                        if (event.key === "Enter") {
                            event.preventDefault();
                            event.stopPropagation();
                        }
                    }}
                />
            </Focusable>
            <div style={{ flex: "1 1 0", minHeight: 0, minWidth: 0 }}>
                <Tabs
                    activeTab={activeTab}
                    autoFocusContents={false}
                    onShowTab={(id: string) => {
                        const tab = tabs.find((entry) => entry.id === id);
                        if (tab) onShowTab(tab.id);
                    }}
                    tabs={tabs.map((tab) => ({
                        ...tab,
                        content: (
                            <Focusable flow-children="vertical" style={{ paddingBottom: "20px" }}>
                                {status}
                                {tabContent[tab.id]}
                            </Focusable>
                        ),
                    }))}
                />
            </div>
        </div>
    );
}
