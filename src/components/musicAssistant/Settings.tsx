import { ButtonItem, PanelSection, PanelSectionRow, TextField } from "@decky/ui";
import { useEffect, useState } from "react";
import {
    getDaemonStatus, maConnect, maDisconnect, maDiscover, maInstallPlayer, maStatus,
    restartDaemon, selectReceiver, startDaemon, stopDaemon,
    type ActionResult, type DaemonStatus, type MusicAssistantStatus,
} from "../../api";
import { openMusicLibraryPage } from "../libraryNavigation";
import { errorColor, hintStyle, outputStyle } from "../../styles";

export function MusicAssistantSettings({ daemon, update }: {
    daemon: DaemonStatus;
    update: (status: DaemonStatus) => void;
}) {
    const [status, setStatus] = useState<MusicAssistantStatus>();
    const [servers, setServers] = useState<Awaited<ReturnType<typeof maDiscover>>>([]);
    const [scanning, setScanning] = useState(false);
    const [scanError, setScanError] = useState("");
    const [address, setAddress] = useState<string>();
    const [sendspinUrl, setSendspinUrl] = useState<string>();
    const [username, setUsername] = useState("");
    const [password, setPassword] = useState("");
    const [token, setToken] = useState("");
    const [useToken, setUseToken] = useState(false);
    const [advanced, setAdvanced] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const url = address ?? status?.url ?? "";
    const playerUrl = sendspinUrl ?? daemon.sendspin_url;

    function discover() {
        setScanning(true);
        setScanError("");
        maDiscover().then(found => {
            setServers(found);
            if (found.length === 1) setAddress(previous => previous ?? found[0].url);
        }).catch(e => setScanError(String(e))).finally(() => setScanning(false));
    }

    useEffect(() => {
        let active = true;
        let loading = false;
        async function refresh() {
            if (loading) return;
            loading = true;
            try {
                const next = await maStatus();
                if (active) setStatus(next);
            } catch (e) {
                if (active) setError(String(e));
            } finally {
                loading = false;
            }
        }
        void refresh();
        discover();
        const timer = window.setInterval(refresh, 1500);
        return () => {
            active = false;
            window.clearInterval(timer);
        };
    }, []);

    async function run(action: () => Promise<ActionResult>) {
        setBusy(true);
        setError("");
        try {
            const result = await action();
            if (!result.ok) setError(result.error ?? "Music Assistant setup failed.");
            const [nextStatus, nextDaemon] = await Promise.all([maStatus(), getDaemonStatus()]);
            setStatus(nextStatus);
            update(nextDaemon);
            window.dispatchEvent(new Event("solodeck-receiver-change"));
        } catch (e) {
            setError(String(e));
        } finally {
            setBusy(false);
        }
    }

    return <>
        <PanelSection title="Music Assistant server">
            {status?.signed_in ? <>
                <PanelSectionRow><div style={hintStyle}>Signed in to {status.url}</div></PanelSectionRow>
                <PanelSectionRow>
                    <ButtonItem layout="below" onClick={() => openMusicLibraryPage()}>Browse library</ButtonItem>
                </PanelSectionRow>
                <PanelSectionRow>
                    <ButtonItem layout="below" onClick={() => {
                        if (SteamClient.System.OpenInSystemBrowser) SteamClient.System.OpenInSystemBrowser(status.url);
                        else setError("Open the server address in a browser to manage players and providers.");
                    }}>Open Music Assistant</ButtonItem>
                </PanelSectionRow>
                <PanelSectionRow>
                    <ButtonItem layout="below" disabled={busy} onClick={() => run(maDisconnect)}>
                        Disconnect account
                    </ButtonItem>
                </PanelSectionRow>
            </> : status && <>
                {servers.map(server => <PanelSectionRow key={server.url}>
                    <ButtonItem layout="below" disabled={busy}
                        description={server.url} onClick={() => setAddress(server.url)}>
                        {server.name}{url === server.url ? " · Selected" : ""}
                    </ButtonItem>
                </PanelSectionRow>)}
                <PanelSectionRow>
                    <ButtonItem layout="below" disabled={scanning || busy} onClick={discover}>
                        {scanning ? "Finding local servers…" : "Scan for local servers"}
                    </ButtonItem>
                </PanelSectionRow>
                {!scanning && !servers.length && <PanelSectionRow>
                    <div style={hintStyle}>{scanError || "No local servers found. Enter the web address below."}</div>
                </PanelSectionRow>}
                <PanelSectionRow>
                    <TextField label="Server address" value={url} description="For example, http://musicassistant.local:8095"
                        onChange={e => setAddress(e.target.value)} />
                </PanelSectionRow>
                {useToken ? <PanelSectionRow>
                    <TextField label="Access token" description="Create a long-lived token in your Music Assistant profile."
                        bIsPassword value={token} onChange={e => setToken(e.target.value)} />
                </PanelSectionRow> : <>
                    <PanelSectionRow>
                        <TextField label="Username" value={username} onChange={e => setUsername(e.target.value)} />
                    </PanelSectionRow>
                    <PanelSectionRow>
                        <TextField label="Password" bIsPassword value={password} onChange={e => setPassword(e.target.value)} />
                    </PanelSectionRow>
                </>}
                <PanelSectionRow>
                    <ButtonItem layout="below" disabled={busy || !url.trim() || (useToken ? !token.trim() : !username.trim() || !password)}
                        onClick={() => run(async () => {
                            const result = await maConnect(url, useToken ? "" : username, useToken ? "" : password, useToken ? token : "");
                            if (result.ok) {
                                setPassword("");
                                setToken("");
                                setAddress(undefined);
                            }
                            return result;
                        })}>{busy ? "Connecting…" : "Sign in"}</ButtonItem>
                </PanelSectionRow>
                <PanelSectionRow>
                    <ButtonItem layout="below" disabled={busy} onClick={() => setUseToken(!useToken)}>
                        {useToken ? "Use username and password" : "Use an access token"}
                    </ButtonItem>
                </PanelSectionRow>
            </>}
        </PanelSection>
        {status && <PanelSection title="Play on this Deck">
            {!status.installed || status.installing ? <PanelSectionRow>
                <ButtonItem layout="below" disabled={busy || status.installing} onClick={() => run(maInstallPlayer)}
                    description="Downloads Sendspin for local audio. You can control other players without it.">
                    {status.installing ? "Installing Deck player…" : "Install Deck player"}
                </ButtonItem>
            </PanelSectionRow> : <>
                <PanelSectionRow>
                    <div style={hintStyle}>{daemon.running
                        ? `${status.device_name} is running`
                        : "Deck player stopped"}</div>
                </PanelSectionRow>
                <PanelSectionRow>
                    <ButtonItem layout="below" disabled={busy}
                        onClick={() => run(daemon.running ? stopDaemon : startDaemon)}>
                        {daemon.running ? "Stop Deck player" : "Start Deck player"}
                    </ButtonItem>
                </PanelSectionRow>
                {daemon.running && <PanelSectionRow>
                    <div aria-live="polite" style={hintStyle}>
                        {status.pairing_code ? <>
                            <div style={{ fontSize: 24, letterSpacing: 4, color: "white" }}>{status.pairing_code}</div>
                            Enter this code in Music Assistant to finish pairing.
                        </> : status.pairing_state === "paired" ? "Deck player paired."
                            : status.pairing_state === "failed" ? "Pairing failed. Try pairing the player again in Music Assistant."
                            : status.pairing_state === "expired" ? "The code expired. Start pairing again in Music Assistant."
                            : `In Music Assistant, open Settings → Players → Add player. Choose ${status.device_name} and select Pair device. The code will appear here.`}
                    </div>
                </PanelSectionRow>}
                <PanelSectionRow>
                    <ButtonItem layout="below" onClick={() => setAdvanced(!advanced)}>
                        {advanced ? "Hide player options" : "Player options"}
                    </ButtonItem>
                </PanelSectionRow>
                {advanced && <>
                    <PanelSectionRow>
                        <TextField label="Sendspin address" value={playerUrl}
                            description="Leave blank for local discovery. Enter a ws:// or wss:// address for a direct connection."
                            onChange={e => setSendspinUrl(e.target.value)} />
                    </PanelSectionRow>
                    <PanelSectionRow>
                        <ButtonItem layout="below" disabled={busy} onClick={() => run(
                            playerUrl !== daemon.sendspin_url ? () => selectReceiver("sendspin", playerUrl) : restartDaemon,
                        )}>{playerUrl !== daemon.sendspin_url ? "Apply player address" : "Restart Deck player"}</ButtonItem>
                    </PanelSectionRow>
                    {daemon.output.length > 0 && <PanelSectionRow>
                        <div style={outputStyle}>{daemon.output.slice(-8).join("\n")}</div>
                    </PanelSectionRow>}
                </>}
            </>}
        </PanelSection>}
        {(error || status?.install_error || (status?.installed && daemon.error)) && <PanelSectionRow>
            <div role="alert" style={{ ...hintStyle, color: errorColor }}>
                {error || status?.install_error || daemon.error}
            </div>
        </PanelSectionRow>}
    </>;
}
