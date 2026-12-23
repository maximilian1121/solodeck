import { ButtonItem, PanelSection, PanelSectionRow } from "@decky/ui";
import { useState } from "react";
import { checkPluginUpdate, requestPluginUpdate, type PluginUpdate } from "../pluginUpdates";

export default function PluginUpdates({ version }: { version: string | null }) {
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState("");
    const [update, setUpdate] = useState<PluginUpdate | null>(null);

    async function check() {
        setBusy(true);
        setUpdate(null);
        setMessage("Checking GitHub for updates…");
        try {
            const available = await checkPluginUpdate();
            setUpdate(available);
            setMessage(available ? `Available build: ${available.tag}` : "solodeck is up to date.");
        } catch (error) {
            setMessage(error instanceof Error ? error.message : "Could not check for updates.");
        } finally {
            setBusy(false);
        }
    }

    async function install() {
        if (!update) return;
        setBusy(true);
        try {
            await requestPluginUpdate(update);
            setMessage("Confirm the update in Decky’s install prompt.");
        } catch (error) {
            setMessage(error instanceof Error ? error.message : "Could not open the install prompt.");
        } finally {
            setBusy(false);
        }
    }

    return (
        <PanelSection title="solodeck updates">
            {version && <PanelSectionRow>Installed version {version}</PanelSectionRow>}
            <PanelSectionRow>
                <ButtonItem layout="below" disabled={busy} onClick={check}>
                    Check for updates
                </ButtonItem>
            </PanelSectionRow>
            {message && <PanelSectionRow><div role="status">{message}</div></PanelSectionRow>}
            {update && (
                <PanelSectionRow>
                    <ButtonItem layout="below" disabled={busy} onClick={install}>
                        Install update
                    </ButtonItem>
                </PanelSectionRow>
            )}
        </PanelSection>
    );
}
