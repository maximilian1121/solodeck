import { getBuildInfo } from "./api";

const REPOSITORY = "maximilian1121/solodeck";
const RELEASES_API = `https://api.github.com/repos/${REPOSITORY}/releases/latest`;

type GitHubRelease = {
    tag_name: string;
    assets: {
        name: string;
        browser_download_url: string;
        created_at: string;
        digest: string | null;
    }[];
};

export type PluginUpdate = {
    tag: string;
    url: string;
    sha256: string;
};

export async function checkPluginUpdate(): Promise<PluginUpdate | null> {
    const [installed, response] = await Promise.all([
        getBuildInfo(),
        fetch(RELEASES_API, { cache: "no-store", signal: AbortSignal.timeout(15000) }),
    ]);
    if (!response.ok) {
        throw new Error(`GitHub release check failed (HTTP ${response.status}).`);
    }

    const release: GitHubRelease = await response.json();
    const tag = release.tag_name;
    const match = /^solodeck-(\d+(?:\.\d+)+)\+(\d+)$/.exec(tag);
    if (!match) {
        throw new Error("GitHub did not return a solodeck release.");
    }
    const run = Number(match[2]);
    if (installed.release_run != null && run <= installed.release_run) {
        return null;
    }

    const asset = release.assets.find(
        ({ name }) => name === `solodeck-v${match[1]}.zip`,
    );
    const checksum = /^sha256:([a-f0-9]{64})$/.exec(asset?.digest ?? "");
    if (!asset || !checksum) {
        throw new Error("The latest release has no verifiable solodeck ZIP.");
    }
    const uploadedAt = Date.parse(asset.created_at);
    if (installed.release_run == null && installed.build_time != null &&
        uploadedAt <= installed.build_time * 1000) {
        return null;
    }
    // GitHub percent-encodes "+" in tag path segments (e.g. solodeck-2.0%2B13).
    const url = `https://github.com/${REPOSITORY}/releases/download/${encodeURIComponent(tag)}/${asset.name}`;
    if (asset.browser_download_url !== url) {
        throw new Error("The release ZIP URL does not match the solodeck repository.");
    }
    return { tag, url, sha256: checksum[1] };
}

export async function requestPluginUpdate(update: PluginUpdate): Promise<void> {
    // Use Decky's own confirmation, download progress and plugin reload.
    const { DeckyBackend } = window as Window & {
        DeckyBackend?: {
            call(route: string, url: string, name: string, version: string,
                sha256: string, installType: number): Promise<void>;
        };
    };
    if (!DeckyBackend?.call) {
        throw new Error("This Decky Loader version does not expose the installer.");
    }
    const updateInstallType = 2;
    await DeckyBackend.call(
        "utilities/install_plugin", update.url, "solodeck", update.tag,
        update.sha256, updateInstallType,
    );
}
