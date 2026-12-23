import { ButtonItem, Focusable, Tabs } from "@decky/ui";
import { QRCodeSVG } from "qrcode.react";
import { useState } from "react";
import { openSpotifyPasteLink, type SpotifyPasteServerStatus } from "../api";

export default function SpotifyPasteLinks({ status }: { status: SpotifyPasteServerStatus }) {
    const [selectedUrl, setSelectedUrl] = useState("");
    const [openError, setOpenError] = useState("");
    const [opening, setOpening] = useState(false);
    const links = status.urls?.length
        ? status.urls
        : status.url ? [{ label: "Network", url: status.url }] : [];
    const active = links.find(({ url }) => url === selectedUrl) ?? links[0];
    const expiresIn = status.expires_in;

    async function openLink(url: string) {
        setOpening(true);
        setOpenError("");
        try {
            const result = await openSpotifyPasteLink(url);
            if (result.use_system_browser && SteamClient.System.OpenInSystemBrowser) {
                SteamClient.System.OpenInSystemBrowser(url);
            } else if (!result.ok) {
                setOpenError(result.error ?? "Could not open the system browser.");
            }
        } catch {
            setOpenError("Could not open the system browser.");
        } finally {
            setOpening(false);
        }
    }

    if (!active || expiresIn === 0) return null;

    return (
        <div style={{ width: "100%", minWidth: 0 }}>
            {expiresIn !== undefined && (
                <div style={{ padding: "0 0 8px", color: "var(--gpColor-Grey)" }}>
                    Expires in about {Math.ceil(expiresIn / 60)} min
                </div>
            )}
            <div style={{ height: "280px" }}>
                <Tabs
                    activeTab={active.url}
                    autoFocusContents={false}
                    onShowTab={(url: string) => {
                        setSelectedUrl(url);
                        setOpenError("");
                    }}
                    tabs={links.map((link) => ({
                        id: link.url,
                        title: link.label,
                        content: (
                            <Focusable
                                flow-children="horizontal"
                                style={{
                                    display: "flex", alignItems: "center", flexWrap: "wrap",
                                    gap: "16px", padding: "12px",
                                }}
                            >
                                <QRCodeSVG
                                    value={link.url}
                                    size={160}
                                    marginSize={4}
                                    aria-label={`QR code for ${link.label}`}
                                    style={{ flexShrink: 0 }}
                                />
                                <div style={{ flex: "1 1 180px", minWidth: 0 }}>
                                    <ButtonItem layout="below" disabled={opening} onClick={() => void openLink(link.url)}>
                                        <span style={{ overflowWrap: "anywhere" }}>{link.url}</span>
                                    </ButtonItem>
                                    {link.url === active.url && openError && <div role="status">{openError}</div>}
                                </div>
                            </Focusable>
                        ),
                    }))}
                />
            </div>
        </div>
    );
}
