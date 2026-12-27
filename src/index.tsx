import { ButtonItem, PanelSection, PanelSectionRow, staticClasses } from "@decky/ui";
import { definePlugin, routerHook } from "@decky/api";
import { useEffect, useRef } from "react";
import { FaMusic } from "react-icons/fa";
import ConfigPage, { openSoloDeckSettings, SOLODECK_SETTINGS_ROUTE } from "./components/ConfigPage";
import LibraryRoute from "./components/LibraryRoute";
import { MUSIC_LIBRARY_ROUTE, LEGACY_MUSIC_ASSISTANT_ROUTE } from "./components/libraryNavigation";
import { installQamTab, uninstallQamTab } from "./qamTab";

function SoloDeckTitle() {
    const opened = useRef(false);
    useEffect(() => {
        // Decky mounts the title when its plugin row is selected. Unlike the
        // content, the title stays mounted when the Quick Access Menu closes.
        if (!opened.current) {
            opened.current = true;
            openSoloDeckSettings();
        }
    }, []);
    return <div className={staticClasses.Title}>solodeck</div>;
}

export default definePlugin(() => {
    installQamTab();
    routerHook.removeRoute(MUSIC_LIBRARY_ROUTE);
    routerHook.addRoute(MUSIC_LIBRARY_ROUTE, LibraryRoute, { exact: true });
    routerHook.removeRoute(LEGACY_MUSIC_ASSISTANT_ROUTE);
    routerHook.addRoute(LEGACY_MUSIC_ASSISTANT_ROUTE, LibraryRoute, { exact: true });
    routerHook.removeRoute(SOLODECK_SETTINGS_ROUTE);
    routerHook.addRoute(SOLODECK_SETTINGS_ROUTE, ConfigPage);

    return {
        name: "solodeck",
        titleView: <SoloDeckTitle />,
        content: (
            <PanelSection>
                <PanelSectionRow>
                    <ButtonItem layout="below" onClick={openSoloDeckSettings}>
                        Open solodeck settings
                    </ButtonItem>
                </PanelSectionRow>
            </PanelSection>
        ),
        icon: <FaMusic />,
        onDismount: () => {
            uninstallQamTab();
            routerHook.removeRoute(MUSIC_LIBRARY_ROUTE);
            routerHook.removeRoute(LEGACY_MUSIC_ASSISTANT_ROUTE);
            routerHook.removeRoute(SOLODECK_SETTINGS_ROUTE);
        },
    };
});
