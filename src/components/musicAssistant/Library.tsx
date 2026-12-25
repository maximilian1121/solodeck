import {
    ButtonItem, DropdownItem, Menu, MenuItem, Navigation, PanelSection, PanelSectionRow,
    showContextMenu, SidebarNavigation, TextField, ToggleField,
} from "@decky/ui";
import { useEffect, useState } from "react";
import { FaList, FaMusic, FaPlay } from "react-icons/fa";
import { hintStyle } from "../../styles";
import { call, errorMessage, useMusicAssistant, type Media, type MusicAssistant, type QueueItem } from "./client";
import { MusicAssistantError, openMusicAssistantSettings, PlaybackControls, PlayerPicker } from "./Playback";

const PAGE_SIZE = 32;
const categories = [
    ["tracks", "Tracks"], ["albums", "Albums"], ["artists", "Artists"], ["playlists", "Playlists"],
    ["radios", "Radio"], ["audiobooks", "Audiobooks"], ["podcasts", "Podcasts"],
] as const;
const detailsCommands: Record<string, string> = {
    album: "music/albums/album_tracks",
    playlist: "music/playlists/playlist_tracks",
    artist: "music/artists/artist_albums",
    podcast: "music/podcasts/podcast_episodes",
};

function BrowseLibrary({ client }: { client: MusicAssistant }) {
    const [category, setCategory] = useState("albums");
    const [query, setQuery] = useState("");
    const [search, setSearch] = useState("");
    const [favorites, setFavorites] = useState(false);
    const [parents, setParents] = useState<Media[]>([]);
    const [offset, setOffset] = useState(0);
    const [items, setItems] = useState<Media[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");
    const [revision, setRevision] = useState(0);
    const parent = parents[parents.length - 1];
    const paged = !search && !parent && category !== "providers";

    useEffect(() => {
        let active = true;
        setLoading(true);
        setError("");
        setItems([]);
        async function load() {
            try {
                let list: Media[];
                if (parent?.path || (!parent && !search && category === "providers")) {
                    list = await call("music/browse", { path: parent?.path ?? "root" });
                } else if (parent?.item_id && parent.provider && detailsCommands[parent.media_type]) {
                    list = await call(detailsCommands[parent.media_type], {
                        item_id: parent.item_id,
                        provider_instance_id_or_domain: parent.provider,
                    });
                } else if (search) {
                    const matches = await call<Record<string, Media[]>>("music/search", {
                        search_query: search, limit: 15,
                    });
                    list = categories.flatMap(([key]) => matches[key] ?? []);
                } else {
                    list = await call(`music/${category}/library_items`, {
                        limit: PAGE_SIZE, offset, ...(favorites ? { favorite: true } : {}),
                    });
                }
                if (active) setItems(list);
            } catch (e) {
                if (active) setError(errorMessage(e));
            } finally {
                if (active) setLoading(false);
            }
        }
        void load();
        return () => { active = false; };
    }, [category, offset, search, favorites, parent, revision]);

    const canOpen = (item: Media) => Boolean(item.path ||
        (detailsCommands[item.media_type] && item.provider && item.item_id));
    function browse(item: Media) {
        setNotice("");
        setParents(previous => [...previous, item]);
    }
    async function enqueue(item: Media, option: "replace" | "next" | "add") {
        if (!item.uri || !client.queueId) return;
        setNotice("");
        if (await client.act("player_queues/play_media", { queue_id: client.queueId, media: item.uri, option })) {
            setNotice(option === "replace" ? `Playing ${item.name}` : `Queued ${item.name}`);
        }
    }
    function menu(item: Media) {
        const playable = !!item.uri && !item.path;
        return <Menu label={item.name}>
            {canOpen(item) && <MenuItem onSelected={() => browse(item)}>Browse</MenuItem>}
            {playable && <>
                <MenuItem disabled={!client.queueId} onSelected={() => enqueue(item, "replace")}>Play now</MenuItem>
                <MenuItem disabled={!client.queueId} onSelected={() => enqueue(item, "next")}>Play next</MenuItem>
                <MenuItem disabled={!client.queueId} onSelected={() => enqueue(item, "add")}>Add to queue</MenuItem>
                <MenuItem onSelected={async () => {
                    const remove = item.favorite && item.provider === "library" && item.item_id;
                    const ok = remove
                        ? await client.act("music/favorites/remove_item", {
                            media_type: item.media_type, library_item_id: item.item_id,
                        })
                        : await client.act("music/favorites/add_item", { item: item.uri });
                    if (ok) setRevision(old => old + 1);
                }}>{item.favorite && item.provider === "library" ? "Remove from favorites" : "Add to favorites"}</MenuItem>
            </>}
        </Menu>;
    }

    return <PanelSection>
        {parent ? <PanelSectionRow>
            <ButtonItem layout="below" onClick={() => {
                setNotice("");
                setParents(previous => previous.slice(0, -1));
            }}>Back from {parent.name}</ButtonItem>
        </PanelSectionRow> : <>
            <PanelSectionRow>
                <TextField label="Search" value={query} onChange={event => setQuery(event.target.value)} />
            </PanelSectionRow>
            <PanelSectionRow>
                <ButtonItem layout="below" disabled={!query.trim()}
                    onClick={() => { setNotice(""); setSearch(query.trim()); }}>Search providers and library</ButtonItem>
            </PanelSectionRow>
            {search ? <PanelSectionRow>
                <ButtonItem layout="below" onClick={() => { setSearch(""); setQuery(""); }}>Clear search</ButtonItem>
            </PanelSectionRow> : <>
                <PanelSectionRow>
                    <DropdownItem label="Browse" selectedOption={category}
                        rgOptions={[...categories.map(([data, label]) => ({ data, label })), { data: "providers", label: "Providers" }]}
                        onChange={({ data }) => { setCategory(data); setOffset(0); setNotice(""); }} />
                </PanelSectionRow>
                {category !== "providers" && <PanelSectionRow>
                    <ToggleField label="Favorites only" checked={favorites}
                        onChange={value => { setFavorites(value); setOffset(0); setNotice(""); }} />
                </PanelSectionRow>}
            </>}
        </>}
        <PanelSectionRow><PlayerPicker client={client} /></PanelSectionRow>
        {parent?.uri && !parent.path && <PanelSectionRow>
            <ButtonItem layout="below"
                onClick={event => showContextMenu(menu(parent), event.currentTarget as HTMLElement)}>
                {parent.name} options
            </ButtonItem>
        </PanelSectionRow>}
        <MusicAssistantError message={error || client.error} />
        {notice && <div aria-live="polite" style={hintStyle}>{notice}</div>}
        {loading && <div style={hintStyle}>Loading music…</div>}
        {!loading && !error && items.length === 0 && <div style={hintStyle}>No items found.</div>}
        {items.map((item, index) => {
            const artists = item.artists?.map(artist => artist.name).join(", ");
            return <PanelSectionRow key={`${item.uri ?? item.path ?? item.name}-${index}`}>
                <ButtonItem layout="below" disabled={!canOpen(item) && !item.uri}
                    description={artists || (item.media_type === "folder" ? undefined : item.media_type)}
                    onClick={event => canOpen(item)
                        ? browse(item)
                        : showContextMenu(menu(item), event.currentTarget as HTMLElement)}>
                    {item.name}
                </ButtonItem>
            </PanelSectionRow>;
        })}
        {paged && offset > 0 && <PanelSectionRow>
            <ButtonItem layout="below" onClick={() => setOffset(offset - PAGE_SIZE)}>Previous page</ButtonItem>
        </PanelSectionRow>}
        {paged && items.length === PAGE_SIZE && <PanelSectionRow>
            <ButtonItem layout="below" onClick={() => setOffset(offset + PAGE_SIZE)}>Next page</ButtonItem>
        </PanelSectionRow>}
    </PanelSection>;
}

function PlayerQueue({ client }: { client: MusicAssistant }) {
    const [items, setItems] = useState<QueueItem[]>([]);
    const [error, setError] = useState("");
    const [loaded, setLoaded] = useState(false);
    const [page, setPage] = useState(0);
    const { queueId } = client;
    const start = Math.max(0, client.queue?.current_index ?? 0) + page * PAGE_SIZE;

    useEffect(() => {
        let active = true;
        let timer: number | undefined;
        setLoaded(false);
        setItems([]);
        setError("");
        if (!queueId) return;
        async function update() {
            try {
                const next = await call<QueueItem[]>("player_queues/items", {
                    queue_id: queueId, offset: start, limit: PAGE_SIZE,
                });
                if (active) {
                    setItems(next);
                    setError("");
                    setLoaded(true);
                }
            } catch (e) {
                if (active) setError(errorMessage(e));
            } finally {
                if (active) timer = window.setTimeout(update, 3000);
            }
        }
        void update();
        return () => {
            active = false;
            window.clearTimeout(timer);
        };
    }, [queueId, start]);

    return <PanelSection>
        <PanelSectionRow><PlayerPicker client={client} /></PanelSectionRow>
        <MusicAssistantError message={error || client.error} />
        {queueId && !error && <div style={hintStyle}>{!loaded ? "Loading queue…" : items.length === 0 ? "Queue is empty." : ""}</div>}
        {queueId && items.map(item => {
            const current = item.queue_item_id === client.queue?.current_item?.queue_item_id;
            return <PanelSectionRow key={item.queue_item_id}>
                <ButtonItem layout="below" description={current ? "Now playing" : item.media_item?.artists?.map(a => a.name).join(", ")}
                    onClick={event => showContextMenu(<Menu label={item.name}>
                        <MenuItem disabled={current} onSelected={() => client.act("player_queues/play_index", {
                            queue_id: queueId, index: item.queue_item_id,
                        })}>Play from here</MenuItem>
                        <MenuItem disabled={current} onSelected={() => client.act("player_queues/delete_item", {
                            queue_id: queueId, item_id_or_index: item.queue_item_id,
                        })}>Remove from queue</MenuItem>
                    </Menu>, event.currentTarget as HTMLElement)}>{item.name}</ButtonItem>
            </PanelSectionRow>;
        })}
        {queueId && page > 0 && <PanelSectionRow>
            <ButtonItem layout="below" onClick={() => setPage(page - 1)}>Previous page</ButtonItem>
        </PanelSectionRow>}
        {queueId && items.length === PAGE_SIZE && <PanelSectionRow>
            <ButtonItem layout="below" onClick={() => setPage(page + 1)}>Next page</ButtonItem>
        </PanelSectionRow>}
    </PanelSection>;
}

export default function MusicAssistantLibrary() {
    const client = useMusicAssistant();
    if (!client.status?.signed_in) return <PanelSection title="Music Assistant">
        <MusicAssistantError message={client.error} />
        <PanelSectionRow><ButtonItem layout="below" onClick={openMusicAssistantSettings}>
            {client.status ? "Connect to Music Assistant" : "Music Assistant settings"}
        </ButtonItem></PanelSectionRow>
        <PanelSectionRow><ButtonItem layout="below" onClick={() => Navigation.NavigateBack()}>Back</ButtonItem></PanelSectionRow>
    </PanelSection>;

    return <SidebarNavigation title="Music Assistant" showTitle disableRouteReporting pages={[
        { title: "Library", identifier: "library", icon: <FaMusic />, content: <BrowseLibrary client={client} /> },
        { title: "Now playing", identifier: "playback", hideTitle: true, icon: <FaPlay />, content: <PlaybackControls client={client} /> },
        { title: "Queue", identifier: "queue", icon: <FaList />, content: <PlayerQueue key={client.queueId} client={client} /> },
    ]} />;
}
