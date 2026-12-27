import { Navigation } from "@decky/ui";

export function openMusicAssistantSettings() {
    Navigation.Navigate("/solodeck/settings/music-assistant");
    Navigation.CloseSideMenus();
}
