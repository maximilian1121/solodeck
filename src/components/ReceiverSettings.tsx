import { DropdownItem, PanelSection, PanelSectionRow } from "@decky/ui";
import { useState } from "react";
import { getDaemonStatus, selectReceiver, type DaemonStatus } from "../api";
import { errorColor } from "../styles";

export function ReceiverSettings({ status, update }: {
    status: DaemonStatus;
    update: (next: DaemonStatus) => void;
}) {
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");

    async function changeMode(receiver: DaemonStatus["receiver"]) {
        if (status.receiver === receiver) return;
        setBusy(true);
        setError("");
        try {
            const result = await selectReceiver(receiver, status.sendspin_url);
            if (!result.ok) setError(result.error ?? "Could not switch music modes.");
            update(await getDaemonStatus());
            window.dispatchEvent(new Event("solodeck-receiver-change"));
        } catch (e) {
            setError(String(e));
        } finally {
            setBusy(false);
        }
    }

    return <PanelSection title="Music mode">
        <PanelSectionRow>
            <DropdownItem label="Active mode"
                rgOptions={[
                    { data: "soloist", label: "Spotify Connect" },
                    { data: "sendspin", label: "Music Assistant" },
                ]}
                selectedOption={status.receiver}
                disabled={busy}
                onChange={({ data }) => void changeMode(data)} />
        </PanelSectionRow>
        {error && <PanelSectionRow><div role="alert" style={{ color: errorColor }}>{error}</div></PanelSectionRow>}
    </PanelSection>;
}
