import {
  ErrorBoundary,
  afterPatch,
  createReactTreePatcher,
  findInReactTree,
  getReactRoot,
  type Patch,
} from "@decky/ui";
import * as DeckyUI from "@decky/ui";
import type { ReactNode } from "react";
import { FaSpotify } from "react-icons/fa";
import QamPanel from "./components/QamPanel";
import { getHideSteamSoundtracks } from "./qamPreferences";

// solodeck gets its own icon in Steam's Quick Access tab strip (next to
// Steam's tabs and Decky's own). Decky's tabs hook cannot be used for that:
// it re-adds every registered tab whenever its count check does not match the
// tab array, so adding a tab after the QAM has rendered makes every QAM
// render push another copy. Instead this patches the QAM renderer itself and
// only inserts the tab when it is not there yet.
const QAM_TAB_ID = 0x534f4c; // "SOL", clear of Steam's tabs and Decky's 999
// Steam assigns 7 to Soundtrack (named Music in older @decky/ui releases).
const SOUNDTRACK_TAB_ID = "7";

// Which load of this module the tab in Steam's tab array was built by. Steam's
// array outlives a plugin reload, so the stale tab (and its old panel code)
// has to be recognised and replaced instead of kept.
const QAM_INSTANCE_KEY = "__solodeck_qam_instance";
const qamInstance =
  ((window as unknown as Record<string, number>)[QAM_INSTANCE_KEY] ?? 0) + 1;
(window as unknown as Record<string, number>)[QAM_INSTANCE_KEY] = qamInstance;

type QamTab = {
  key: number;
  title: null;
  tab: ReactNode;
  panel: ReactNode;
  initialVisibility: boolean;
  solodeckInstance: number;
};

function buildQamTab(visible: boolean): QamTab {
  return {
    key: QAM_TAB_ID,
    title: null,
    tab: <FaSpotify />,
    initialVisibility: visible,
    solodeckInstance: qamInstance,
    panel: (
      <ErrorBoundary>
        <QamPanel />
      </ErrorBoundary>
    ),
  };
}

// Keeps exactly one solodeck tab in Steam's tab array: drops copies left
// by earlier renders/reloads, adds a fresh one after a reload and otherwise
// leaves the existing tab (and its mounted panel) alone.
function syncQamTabs(tabs: any[], visible: boolean) {
  let current: QamTab | null = null;

  for (let i = tabs.length - 1; i >= 0; i--) {
    const tab = tabs[i];
    if (tab?.key !== QAM_TAB_ID) continue;
    if (current === null && tab.solodeckInstance === qamInstance) {
      current = tab;
    } else {
      tabs.splice(i, 1);
    }
  }

  if (current === null) {
    current = buildQamTab(visible);
    tabs.push(current);
  }

  current.initialVisibility = visible;
}

const isSoundtrackTab = (tab: { key?: number | string } | null | undefined) =>
  String(tab?.key) === SOUNDTRACK_TAB_ID;

function patchQamRenderer(renderer: any) {
  let hidden: { tabs: any[]; index: number; tab: unknown } | null = null;

  function restoreSoundtracks() {
    if (hidden && !hidden.tabs.some(isSoundtrackTab)) {
      hidden.tabs.splice(hidden.index, 0, hidden.tab);
    }
    hidden = null;
  }

  const handler = createReactTreePatcher(
    [(tree) => findInReactTree(tree, (node) => node?.props?.onFocusNavDeactivated)],
    (args, ret) => {
      if (!qamTabActive) return ret;
      const tabsNode = findInReactTree(ret, (node) => Array.isArray(node?.props?.tabs));
      if (!tabsNode) return ret;

      const tabs = tabsNode.props.tabs as any[];
      const hideSoundtracks = getHideSteamSoundtracks();
      if (!hideSoundtracks || (hidden && hidden.tabs !== tabs)) restoreSoundtracks();
      if (hideSoundtracks) {
        const index = tabs.findIndex(isSoundtrackTab);
        if (index >= 0) {
          // Decky updates its own tabs and visibility setters on this array.
          // Removing only the native entry preserves the Decky tab objects.
          const [tab] = tabs.splice(index, 1);
          hidden = { tabs, index, tab };
        }
      }
      syncQamTabs(tabs, Boolean(args?.[0]?.visible));
      return ret;
    },
    "solodeckQamTab",
  );

  return { patch: afterPatch(renderer, "type", handler), restoreSoundtracks };
}

const qamPatches: { patch: Patch; restoreSoundtracks: () => void }[] = [];
let qamTabActive = false;
let qamInstallRetry: ReturnType<typeof setInterval> | null = null;

function installQamTabCore(): boolean {
  const isBrowserView = (entry: any) =>
    entry?.type?.toString?.()?.includes("QuickAccessMenuBrowserView");
  // Newer Steam builds keep the renderers in module scope. Decky supplies
  // @decky/ui at runtime, so this lookup can be absent on older loaders.
  const ui = DeckyUI as Partial<typeof DeckyUI> & {
    findModuleScopeByVar?: (
      filter: typeof isBrowserView,
    ) => Record<string, unknown> | undefined;
  };
  const qamModule =
    ui.findModuleScopeByVar?.(isBrowserView) ??
    ui.findModuleByExport?.(isBrowserView);
  if (!qamModule) return false;

  const browserView = Object.values(qamModule).find(isBrowserView);
  const embedded = Object.values(qamModule).find((entry: any) =>
    entry?.type?.toString?.()?.includes("QuickAccessMenuEmbedded"),
  );
  if (!browserView) return false;

  qamPatches.push(patchQamRenderer(browserView));
  if (embedded) qamPatches.push(patchQamRenderer(embedded));

  // The QAM stays mounted for the whole Steam session, so if it is already
  // mounted its fiber still points at the unpatched renderer. Point it at the
  // patched one so the next render goes through us.
  const root = getReactRoot(document.getElementById("root") as any);
  const qamNode =
    root &&
    findInReactTree(
      root,
      (node: any) =>
        node.elementType === browserView ||
        (embedded != null && node.elementType === embedded),
    );
  if (qamNode) {
    qamNode.type = qamNode.elementType.type;
    if (qamNode.alternate) {
      qamNode.alternate.type = qamNode.type;
    }
  }

  return true;
}

export function installQamTab() {
  if (qamTabActive) return;
  qamTabActive = true;

  if (installQamTabCore()) return;

  // Steam's QAM module may not be loaded yet; retry for up to ~10 seconds.
  let attempts = 0;
  const maxAttempts = 20;
  qamInstallRetry = setInterval(() => {
    attempts++;
    if (installQamTabCore()) {
      clearInterval(qamInstallRetry!);
      qamInstallRetry = null;
      return;
    }
    if (attempts >= maxAttempts) {
      clearInterval(qamInstallRetry!);
      qamInstallRetry = null;
      console.warn("solodeck: Steam's QAM module not found, QAM tab not added");
    }
  }, 500);
}

export function uninstallQamTab() {
  qamTabActive = false;
  if (qamInstallRetry !== null) {
    clearInterval(qamInstallRetry!);
    qamInstallRetry = null;
  }
  for (const { patch, restoreSoundtracks } of qamPatches.splice(0)) {
    restoreSoundtracks();
    patch.unpatch();
  }
}
