const SOUNDTRACKS_KEY = "solodeck.hideSteamSoundtracks";

export function getHideSteamSoundtracks(): boolean {
    return window.localStorage.getItem(SOUNDTRACKS_KEY) === "true";
}

export function setHideSteamSoundtracks(hidden: boolean) {
    if (hidden) window.localStorage.setItem(SOUNDTRACKS_KEY, "true");
    else window.localStorage.removeItem(SOUNDTRACKS_KEY);
}
