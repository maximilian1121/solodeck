import {
    getTrackMetadata, getSpotifyAlbumPage, getSpotifyPlaylistPage, getWebApiArtistAlbums, getWebApiLibrary,
    playSpotifyTrack, playWebApiTrackInContext, searchWebApi,
} from "../../api";
import { openSoloDeckSettings } from "../ConfigPage";
import { isSpotifyDj, readSpotifyExplorerCache, writeSpotifyExplorerCache } from "./explorerCache";
import { loadTrackLyrics, precacheTrack } from "../pages/homePrecache";
import type { LibraryPlayback, LibraryProvider } from "./provider";

export const spotifyLibrary: LibraryProvider = {
    name: "Spotify",
    getLibrary: getWebApiLibrary,
    search: searchWebApi,
    getTracks: (item, offset, forceRefresh) => (
        item.entity_type === "playlist" ? getSpotifyPlaylistPage : getSpotifyAlbumPage
    )(item.uri, offset, forceRefresh),
    getArtistAlbums: (item, offset) => getWebApiArtistAlbums(item.uri, offset),
    onSettings: openSoloDeckSettings,
    homeMedia: { getTrackDetails: getTrackMetadata, getLyrics: loadTrackLyrics, precacheTrack },
    unavailableCollectionMessage: item => isSpotifyDj(item)
        ? "Start Spotify DJ in a Spotify client." : undefined,
    readCache: readSpotifyExplorerCache,
    writeCache: writeSpotifyExplorerCache,
};

export const spotifyLibraryPlayback: LibraryPlayback = {
    async play(item, contextUri, position) {
        if (!item.uri) return { ok: false, error: "This Spotify item cannot be played." };
        return contextUri && position !== undefined
            ? playWebApiTrackInContext(contextUri, item.uri, position)
            : playSpotifyTrack(item.uri);
    },
};
