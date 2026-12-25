import { ButtonItem, PanelSection, PanelSectionRow, TextField } from "@decky/ui";
import { useState } from "react";
import {
    getDaemonStatus, selectReceiver, startDaemon, stopDaemon,
    type ActionResult, type DaemonStatus,
} from "../api";
import { hintStyle, errorColor, outputStyle } from "../styles";

export function ReceiverSettings({ status, update }: {
    status: DaemonStatus;
    update: (next: DaemonStatus) => void;
}) {
    const [url, setUrl] = useState<string>();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const sendspin = status.receiver === "sendspin";
    const address = url ?? status.sendspin_url;

    async function run(action: () => Promise<ActionResult>) {
        setBusy(true);
        setError("");
        try {
            const result = await action();
            if (!result.ok) setError(result.error ?? "Receiver change failed.");
            update(await getDaemonStatus());
            window.dispatchEvent(new Event("solodeck-receiver-change"));
        } catch (e) {
            setError(String(e));
        } finally {
            setBusy(false);
        }
    }

    return <PanelSection title="Music receiver">
        <PanelSectionRow>
            <div style={hintStyle}>
                {sendspin ? "Music Assistant / Sendspin" : "Spotify / Soloist"}
                {status.running ? " · Running" : " · Stopped"}
            </div>
        </PanelSectionRow>
        <PanelSectionRow>
            <TextField label="Sendspin server" value={address}
                description="Leave blank for local discovery or enter a ws:// or wss:// URL. Requires the Sendspin CLI."
                onChange={e => setUrl(e.target.value)} />
        </PanelSectionRow>
        {(!sendspin || address !== status.sendspin_url) && <PanelSectionRow>
            <ButtonItem layout="below" disabled={busy}
                onClick={() => run(() => selectReceiver("sendspin", address))}>
                {sendspin ? "Apply and restart Sendspin" : "Switch to Music Assistant / Sendspin"}
            </ButtonItem>
        </PanelSectionRow>}
        {sendspin && <>
            <PanelSectionRow>
                <ButtonItem layout="below" disabled={busy}
                    onClick={() => run(status.running ? stopDaemon : startDaemon)}>
                    {status.running ? "Stop Sendspin" : "Start Sendspin"}
                </ButtonItem>
            </PanelSectionRow>
            <PanelSectionRow>
                <ButtonItem layout="below" disabled={busy}
                    onClick={() => run(() => selectReceiver("soloist", ""))}>
                    Switch to Spotify / Soloist
                </ButtonItem>
            </PanelSectionRow>
            {status.output.length > 0 && <PanelSectionRow>
                <div style={outputStyle}>{status.output.slice(-6).join("\n")}</div>
            </PanelSectionRow>}
        </>}
        {(error || status.error) && <PanelSectionRow>
            <div style={{ ...hintStyle, color: errorColor }}>{error || status.error}</div>
        </PanelSectionRow>}
    </PanelSection>;
}
