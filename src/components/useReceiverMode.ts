import { useEffect, useState } from "react";
import { getDaemonStatus, type DaemonStatus } from "../api";

export function useReceiverMode(pollPlayer = false) {
    const [status, setStatus] = useState<DaemonStatus>();
    const [error, setError] = useState("");
    useEffect(() => {
        let active = true;
        const refresh = () => {
            getDaemonStatus().then(next => {
                if (active) { setStatus(next); setError(""); }
            }).catch(e => { if (active) setError(String(e)); });
        };
        refresh();
        window.addEventListener("solodeck-receiver-change", refresh);
        const timer = pollPlayer && status?.receiver === "sendspin" ? setInterval(refresh, 3000) : undefined;
        return () => {
            active = false;
            clearInterval(timer);
            window.removeEventListener("solodeck-receiver-change", refresh);
        };
    }, [pollPlayer, status?.receiver]);

    return { status, error };
}
