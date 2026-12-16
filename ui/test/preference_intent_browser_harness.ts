// The page's two preference call sites must settle the
// MATCHING intent when the operation rejects, not only when it fulfils.
//
// OperatorPreferencesService.update() is deliberately rejection-capable: the
// service publishes its committed record to every subscriber synchronously and
// only then resolves, so a subscriber that throws rejects the same operation
// (pinned at test/operator_preferences.test.ts). A document with more than one
// subscriber is the ordinary case — a workspace runs one service for every
// pane — so that rejection reaches the page whose control started the write.
//
// This harness mounts the REAL UnifiedTerminalPage against the REAL service and
// drives the real Zoom in button, with a sibling subscriber that throws on the
// publication that control commits. It then performs a later authoritative
// publication. If the matching intent were kept, it would mask that publication
// for the rest of the document's life; if the rejection were unhandled, the
// void call would leak it to the window.
//
// the theme picker lives on the dashboard's Appearance card, not
// on the terminal page. The theme cases therefore mount the REAL Dashboard on
// the SAME service as the terminal page (one service, many subscribers — the
// document the product actually runs) and drive the card's real theme select:
// the card's save must settle its status line when the operation rejects, the
// terminal must follow the record live, and a newer pick must win over an
// older operation's failure.
import { Dashboard } from "../src/dashboard";
import { OperatorPreferencesService } from "../src/operator_preferences";
import { SCRATCH_FONT_STORAGE_KEY, TERMINAL_FONT_STORAGE_KEY, WORKSPACE_FONT_STORAGE_KEY } from "../src/terminal_font_preferences";
import { UnifiedTerminalPage } from "../src/unified_terminal_page";

const NONCE = "AAAAAAAAAAAAAAAAAAAAAA";
const SOURCE = "preference-intent-source";
const EPOCH = 1n;
const ROWS = 24;
const encoder = new TextEncoder();

type CaseResult = { name: string; detail: Record<string, unknown> };

const unhandled: string[] = [];
window.addEventListener("unhandledrejection", (event) => {
  event.preventDefault();
  const reason = (event as PromiseRejectionEvent).reason;
  unhandled.push(String(reason && (reason as Error).message ? (reason as Error).message : reason));
});

function settle(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 30))));
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

class MemoryStorage {
  private readonly values = new Map<string, string>();
  getItem(key: string): string | null { return this.values.get(key) ?? null; }
  setItem(key: string, value: string): void { this.values.set(key, value); }
  removeItem(key: string): void { this.values.delete(key); }
}

// One in-memory preference record with a strong revision, exactly like the
// front door's: GET reads it, PUT compares If-Match and bumps the revision.
function preferenceServer() {
  let revision = 0;
  let puts = 0;
  let record: { theme: string; font_size: number | null; composer_font_size: number; terminal_position: string } = { theme: "default", font_size: 14, composer_font_size: 13, terminal_position: "top-center" };
  const body = () => JSON.stringify({
    version: 1, theme: record.theme, font_size: record.font_size, composer_font_size: record.composer_font_size,
    terminal_position: record.terminal_position, default_session: null, revision, stored: true, available: true,
  });
  const headers = () => ({ "Content-Type": "application/json", ETag: `"${revision}"`, "Cache-Control": "no-store" });
  return {
    read: () => ({ ...record, revision, puts }),
    fetch: async (_input: string, init: RequestInit): Promise<Response> => {
      if ((init.method ?? "GET") === "GET") return new Response(body(), { status: 200, headers: headers() });
      puts += 1;
      const sent = new Headers(init.headers).get("If-Match");
      if (sent !== `"${revision}"`) return new Response(body(), { status: 412, headers: headers() });
      const patch = JSON.parse(String(init.body)) as { theme: string; font_size: number | null; composer_font_size: number; terminal_position: string };
      record = { theme: patch.theme, font_size: patch.font_size, composer_font_size: patch.composer_font_size, terminal_position: patch.terminal_position };
      revision += 1;
      return new Response(body(), { status: 200, headers: headers() });
    },
  };
}

type Mounted = {
  page: UnifiedTerminalPage;
  service: OperatorPreferencesService;
  server: ReturnType<typeof preferenceServer>;
  shell: HTMLElement;
  root: HTMLElement;
};

let generation = 0;
let cut = 9n;

// The boot the product performs: the document-global service is loaded BEFORE
// the page exists (ui/src/app.ts), so the page's own subscription is the first
// one the service holds.
async function mount(opts: {
  service?: OperatorPreferencesService;
  server?: ReturnType<typeof preferenceServer>;
  scope?: string;
  fontScopeContext?: string;
} = {}): Promise<Mounted> {
  const root = document.createElement("div");
  root.className = "preference-intent-root";
  document.body.append(root);
  const server = opts.server ?? preferenceServer();
  const service = opts.service ?? new OperatorPreferencesService({
    fetch: server.fetch,
    csrf: () => "csrf-token",
    storage: new MemoryStorage(),
  });
  if (!opts.service) await service.load();
  const page = new UnifiedTerminalPage({
    root,
    port: { trySend: () => "ACCEPTED", finalize: () => undefined },
    capabilityMode: "control",
    styleNonce: NONCE,
    rememberSource: () => undefined,
    preferences: service,
    scrollbackScope: opts.scope ?? `intent-scope-${generation + 1}`,
    ...(opts.fontScopeContext ? { fontScopeContext: opts.fontScopeContext } : {}),
  });
  generation += 1;
  cut += 1n;
  page.openTransport(generation);
  page.receiveDecoded(generation, {
    version: 1, source: SOURCE, epoch: EPOCH,
    type: "PREPARE", cut, kind: "INITIAL", columns: 80, rows: ROWS,
    history: [], truncated: false, replay: encoder.encode("ready"),
  });
  page.receiveDecoded(generation, { version: 1, source: SOURCE, epoch: EPOCH, type: "COMMIT", cut });
  page.receiveDecoded(generation, { version: 1, source: SOURCE, epoch: EPOCH, type: "MODE", mode: "CONTROL" });
  await settle();
  const shell = root.querySelector(".persea-unified-terminal");
  if (!(shell instanceof HTMLElement)) throw new Error("harness: the unified shell did not render");
  return { page, service, server, shell, root };
}

function dismount(mounted: Mounted): void {
  mounted.page.destroy();
  mounted.root.remove();
}

type MountedDashboard = { root: HTMLElement; select: HTMLSelectElement; status: HTMLElement };

// The product's dashboard, on the terminal's service. Inventory and workspaces
// are refused (503): the card renders from the preferences read alone, and
// both refusals are caught by the dashboard's own status lines.
function mountDashboard(mounted: Mounted): MountedDashboard {
  const root = document.createElement("div");
  root.className = "preference-intent-dashboard";
  document.body.append(root);
  const fetcher = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/api/preferences")) return mounted.server.fetch(url, init ?? {});
    return new Response("{}", { status: 503, headers: { "Content-Type": "application/json" } });
  };
  new Dashboard(root, fetcher, mounted.service).mount();
  const select = root.querySelector('.dashboard-appearance select[aria-label="Terminal theme"]');
  if (!(select instanceof HTMLSelectElement)) throw new Error("harness: the dashboard theme select is absent");
  const status = root.querySelector(".dashboard-appearance__status");
  if (!(status instanceof HTMLElement)) throw new Error("harness: the dashboard appearance status is absent");
  return { root, select, status };
}

function dismountDashboard(dashboard: MountedDashboard): void {
  dashboard.root.remove();
  document.body.classList.remove("dashboard-mode");
}

// The dashboard card's own control, driven the way the operator drives it.
function chooseTheme(dashboard: MountedDashboard, id: string): void {
  const select = dashboard.select;
  select.value = id;
  select.dispatchEvent(new Event("change", { bubbles: true }));
}

function clickZoomIn(mounted: Mounted): void {
  const button = Array.from(mounted.root.querySelectorAll("button")).find((node) => node.textContent === "Zoom in");
  if (!button) throw new Error("harness: the Zoom in control is absent");
  button.click();
}

function clickZoomOut(mounted: Mounted): void {
  const button = Array.from(mounted.root.querySelectorAll("button")).find((node) => node.textContent === "Zoom out");
  if (!button) throw new Error("harness: the Zoom out control is absent");
  button.click();
}

function fontReadoutText(mounted: Mounted): string {
  return mounted.root.querySelector(".persea-unified-view-popover__font-readout")?.textContent ?? "";
}

function renderedFontPx(mounted: Mounted): number | null {
  const rows = mounted.root.querySelector(".xterm-rows");
  if (!(rows instanceof HTMLElement)) return null;
  const px = Number.parseFloat(getComputedStyle(rows).fontSize);
  return Number.isFinite(px) ? Math.round(px) : null;
}

function clearAllFontStorage(): void {
  window.localStorage.removeItem(TERMINAL_FONT_STORAGE_KEY);
  window.localStorage.removeItem(WORKSPACE_FONT_STORAGE_KEY);
  window.sessionStorage.removeItem(SCRATCH_FONT_STORAGE_KEY);
}

// A sibling subscriber that fails exactly once, on the publication the page's
// control commits, and is healthy afterwards — so the later authoritative
// publication is a clean one and the case measures only what the page kept.
function faultySibling(service: OperatorPreferencesService, fails: (snapshot: { theme: string; fontSize: number | null }) => boolean): { fired: () => boolean } {
  let armed = true;
  service.subscribe((snapshot) => {
    if (!armed || !fails({ theme: snapshot.preferences.theme, fontSize: snapshot.preferences.fontSize })) return;
    armed = false;
    throw new Error("sibling preference observer");
  });
  return { fired: () => !armed };
}

async function themeRejection(): Promise<CaseResult> {
  const mounted = await mount();
  const dashboard = mountDashboard(mounted);
  await settle();
  const sibling = faultySibling(mounted.service, (snapshot) => snapshot.theme === "dracula");
  const before = unhandled.length;
  chooseTheme(dashboard, "dracula");
  await delay(250);
  const committed = {
    live: mounted.shell.dataset.theme,
    stored: mounted.server.read().theme,
    status: mounted.service.snapshot().status,
    revision: mounted.service.snapshot().revision,
    statusText: dashboard.status.textContent,
    selectValue: dashboard.select.value,
  };
  // A later authoritative publication. A retained intent masks it forever.
  const outcome = await mounted.service.update({ theme: "gruvbox-dark" });
  await delay(150);
  const detail = {
    siblingThrew: sibling.fired(),
    unhandledRejections: unhandled.slice(before),
    committedLiveTheme: committed.live,
    committedStoredTheme: committed.stored,
    committedStatus: committed.status,
    committedRevision: committed.revision,
    committedStatusText: committed.statusText,
    committedSelectValue: committed.selectValue,
    laterOutcome: outcome,
    laterLiveTheme: mounted.shell.dataset.theme,
    laterSelectValue: dashboard.select.value,
  };
  dismountDashboard(dashboard);
  dismount(mounted);
  return { name: "theme_rejection_settles_matching_intent", detail };
}

async function zoomIsTerminalLocal(): Promise<CaseResult> {
  clearAllFontStorage();
  const paneA = await mount({ scope: "local:default:paneA" });
  const paneB = await mount({ service: paneA.service, server: paneA.server, scope: "local:default:paneB" });
  const beforePuts = paneA.server.read().puts;
  clickZoomIn(paneA);
  await delay(650);
  const afterZoom = {
    paneAFont: paneA.shell.dataset.fontBaseline,
    paneASource: paneA.shell.dataset.fontSource,
    paneBFont: paneB.shell.dataset.fontBaseline,
    paneBSource: paneB.shell.dataset.fontSource,
    putsAfterZoom: paneA.server.read().puts - beforePuts,
    storedFont: paneA.server.read().font_size,
  };
  // Changing the Dashboard default updates pane B, while pane A keeps its local zoom.
  const outcome = await paneA.service.update({ fontSize: 20 });
  await delay(150);
  const afterDefault = {
    outcome,
    paneAFont: paneA.shell.dataset.fontBaseline,
    paneBFont: paneB.shell.dataset.fontBaseline,
  };
  // Resetting pane A clears its local override so it rejoins the global default (20).
  const resetBtn = paneA.root.querySelector(".persea-unified-view-popover__font-reset") as HTMLButtonElement | null;
  const resetVisibleBefore = Boolean(resetBtn && !resetBtn.hidden);
  resetBtn?.click();
  await delay(150);
  const afterReset = {
    resetVisibleBefore,
    resetVisibleAfter: resetBtn?.getAttribute("aria-disabled") !== "true",
    paneAFont: paneA.shell.dataset.fontBaseline,
    paneASource: paneA.shell.dataset.fontSource,
  };
  // Fit font overrides an explicit default locally without issuing a PUT.
  const putsBeforeFit = paneA.server.read().puts;
  const fitBtn = paneA.root.querySelector('.persea-unified-text-fit__btn[data-text-fit="both"]') as HTMLButtonElement | null;
  fitBtn?.click();
  await delay(150);
  const afterFit = {
    paneAFont: paneA.shell.dataset.fontBaseline,
    paneASource: paneA.shell.dataset.fontSource,
    paneBFont: paneB.shell.dataset.fontBaseline,
    putsAfterFit: paneA.server.read().puts - putsBeforeFit,
  };
  dismount(paneB);
  dismount(paneA);
  clearAllFontStorage();
  return { name: "zoom_is_terminal_local", detail: { afterZoom, afterDefault, afterReset, afterFit } };
}

async function workspaceFontScopeIsolation(): Promise<CaseResult> {
  clearAllFontStorage();
  const sharedSession = "local:default:shared-session";
  const standalone = await mount({ scope: sharedSession });
  const wsA = await mount({ service: standalone.service, server: standalone.server, scope: sharedSession, fontScopeContext: "ws:alpha" });
  const wsB = await mount({ service: standalone.service, server: standalone.server, scope: sharedSession, fontScopeContext: "ws:beta" });
  const putsBefore = standalone.server.read().puts;

  // Standalone zoomed to 16px leaves both workspaces at default 14px.
  clickZoomIn(standalone);
  clickZoomIn(standalone);
  await delay(150);
  const afterStandaloneZoom = {
    standaloneFont: standalone.shell.dataset.fontBaseline,
    standaloneRenderedPx: renderedFontPx(standalone),
    standaloneReadout: fontReadoutText(standalone),
    wsAFont: wsA.shell.dataset.fontBaseline,
    wsARenderedPx: renderedFontPx(wsA),
    wsBFont: wsB.shell.dataset.fontBaseline,
    wsBRenderedPx: renderedFontPx(wsB),
  };

  // Workspace A zoomed to 12px leaves standalone (16px) and Workspace B (14px) untouched.
  clickZoomOut(wsA);
  clickZoomOut(wsA);
  await delay(150);
  const afterWsAZoom = {
    standaloneFont: standalone.shell.dataset.fontBaseline,
    standaloneRenderedPx: renderedFontPx(standalone),
    wsAFont: wsA.shell.dataset.fontBaseline,
    wsARenderedPx: renderedFontPx(wsA),
    wsAReadout: fontReadoutText(wsA),
    wsBFont: wsB.shell.dataset.fontBaseline,
    wsBRenderedPx: renderedFontPx(wsB),
  };

  // Workspace B zoomed to 18px leaves standalone (16px) and Workspace A (12px) untouched.
  clickZoomIn(wsB);
  clickZoomIn(wsB);
  clickZoomIn(wsB);
  clickZoomIn(wsB);
  await delay(150);
  const afterWsBZoom = {
    standaloneFont: standalone.shell.dataset.fontBaseline,
    standaloneRenderedPx: renderedFontPx(standalone),
    wsAFont: wsA.shell.dataset.fontBaseline,
    wsARenderedPx: renderedFontPx(wsA),
    wsBFont: wsB.shell.dataset.fontBaseline,
    wsBRenderedPx: renderedFontPx(wsB),
    wsBReadout: fontReadoutText(wsB),
  };

  // Fresh remounts read back each context's independent persisted font from separate buckets.
  dismount(wsB);
  dismount(wsA);
  dismount(standalone);
  const reopenedStandalone = await mount({ scope: sharedSession });
  const reopenedWsA = await mount({ service: reopenedStandalone.service, server: reopenedStandalone.server, scope: sharedSession, fontScopeContext: "ws:alpha" });
  const afterReload = {
    standaloneFont: reopenedStandalone.shell.dataset.fontBaseline,
    standaloneRenderedPx: renderedFontPx(reopenedStandalone),
    wsAFont: reopenedWsA.shell.dataset.fontBaseline,
    wsARenderedPx: renderedFontPx(reopenedWsA),
  };

  // Reusing a live pane across workspace switches immediately switches font context and rendered size.
  reopenedWsA.page.setFontScopeContext("ws:beta");
  await delay(150);
  const afterSwitchToBeta = {
    font: reopenedWsA.shell.dataset.fontBaseline,
    renderedPx: renderedFontPx(reopenedWsA),
  };
  reopenedWsA.page.setFontScopeContext("ws:alpha");
  await delay(150);
  const afterSwitchBackToAlpha = {
    font: reopenedWsA.shell.dataset.fontBaseline,
    renderedPx: renderedFontPx(reopenedWsA),
  };
  reopenedWsA.page.setFontScopeContext("ws:gamma");
  await delay(150);
  const afterSwitchToUnset = {
    font: reopenedWsA.shell.dataset.fontBaseline,
    renderedPx: renderedFontPx(reopenedWsA),
    source: reopenedWsA.shell.dataset.fontSource,
  };

  // Unpresented (Warm Pool) rebind must apply the destination workspace's rendered font when re-presented.
  reopenedWsA.page.setPresented(false);
  reopenedWsA.page.setFontScopeContext("ws:beta");
  reopenedWsA.page.setPresented(true);
  await settle();
  await delay(100);
  const afterUnpresentedRebind = {
    font: reopenedWsA.shell.dataset.fontBaseline,
    renderedPx: renderedFontPx(reopenedWsA),
  };

  // Carry-on-promotion (split from /terminal into scratch) preserves rendered size
  // under sessionStorage scratch bucket without linking back to standalone localStorage.
  reopenedStandalone.page.setFontScopeContext("scratch:s1", { carry: true });
  await delay(100);
  const carriedSnapshot = {
    font: reopenedStandalone.shell.dataset.fontBaseline,
    renderedPx: renderedFontPx(reopenedStandalone),
    readout: fontReadoutText(reopenedStandalone),
    scratchRaw: window.sessionStorage.getItem(SCRATCH_FONT_STORAGE_KEY),
  };
  clickZoomIn(reopenedStandalone);
  await delay(150);
  const afterScratchZoom = {
    scratchFont: reopenedStandalone.shell.dataset.fontBaseline,
    scratchRenderedPx: renderedFontPx(reopenedStandalone),
    standaloneStoredRaw: window.localStorage.getItem(TERMINAL_FONT_STORAGE_KEY),
  };

  const putsDelta = reopenedStandalone.server.read().puts - putsBefore;

  dismount(reopenedWsA);
  dismount(reopenedStandalone);
  clearAllFontStorage();
  return {
    name: "workspace_font_scope_isolated_from_standalone_and_siblings",
    detail: {
      afterStandaloneZoom,
      afterWsAZoom,
      afterWsBZoom,
      afterReload,
      afterSwitchToBeta,
      afterSwitchBackToAlpha,
      afterSwitchToUnset,
      afterUnpresentedRebind,
      carriedSnapshot,
      afterScratchZoom,
      putsDelta,
    },
  };
}

// A newer intent must survive an older operation's failure: the identity fence
// on the rejection path is the same one the fulfilled path uses.
async function newerIntentSurvives(): Promise<CaseResult> {
  const mounted = await mount();
  const dashboard = mountDashboard(mounted);
  await settle();
  const sibling = faultySibling(mounted.service, (snapshot) => snapshot.theme === "dracula");
  const before = unhandled.length;
  chooseTheme(dashboard, "dracula");
  chooseTheme(dashboard, "one-dark");
  await delay(400);
  const detail = {
    siblingThrew: sibling.fired(),
    unhandledRejections: unhandled.slice(before),
    liveTheme: mounted.shell.dataset.theme,
    storedTheme: mounted.server.read().theme,
    status: mounted.service.snapshot().status,
    selectValue: dashboard.select.value,
    statusText: dashboard.status.textContent,
  };
  dismountDashboard(dashboard);
  dismount(mounted);
  return { name: "newer_theme_intent_survives_older_rejection", detail };
}

// control-lifecycle/R3/R4 lifecycle pin. The controller owns these transitions; using
// its internal seam here avoids a fake reimplementation while still mounting
// and destroying the real xterm page in a browser. destroy() must synchronously
// restore the original row and close any page-owned disclosure before terminal
// teardown removes the shell.
async function destroyRestoresPresentation(): Promise<CaseResult> {
  const mounted = await mount();
  const internals = mounted.page as unknown as {
    keyBar: HTMLElement;
    keyRow: HTMLElement;
    keysPanel: { open: boolean; element: HTMLElement; showAll(group: string): void };
    viewPopover: HTMLElement;
    viewPopoverOpen: boolean;
    setViewPopover(open: boolean): void;
    popoverOwner: string;
  };
  const originalNodes = Array.from(internals.keyRow.children);
  const originalAttributes = Array.from(internals.keyRow.attributes, (attribute) => [attribute.name, attribute.value]);
  internals.keyBar.hidden = false;
  internals.keysPanel.showAll("Function");
  internals.setViewPopover(true);
  const entered = {
    bank: internals.keysPanel.element.dataset.group,
    viewOpen: internals.viewPopoverOpen,
    owner: internals.popoverOwner,
  };
  const popover = internals.viewPopover;
  mounted.page.destroy();
  const restoredNodes = Array.from(internals.keyRow.children);
  const detail = {
    entered,
    labels: restoredNodes.map((node) => node.textContent),
    sameNodes: restoredNodes.every((node, index) => node === originalNodes[index]),
    attributes: Array.from(internals.keyRow.attributes, (attribute) => [attribute.name, attribute.value]),
    originalAttributes,
    keysOpen: internals.keysPanel.open,
    viewOpen: internals.viewPopoverOpen,
    popoverHidden: popover.hidden,
    owner: internals.popoverOwner,
  };
  mounted.root.remove();
  return { name: "destroy_restores_terminal_controls_presentation", detail };
}

function judge(results: readonly CaseResult[]): string[] {
  const failures: string[] = [];
  const byName = new Map(results.map((result) => [result.name, result.detail]));
  const theme = byName.get("theme_rejection_settles_matching_intent")!;
  const zoomLocal = byName.get("zoom_is_terminal_local")!;
  const wsScope = byName.get("workspace_font_scope_isolated_from_standalone_and_siblings")!;
  const newer = byName.get("newer_theme_intent_survives_older_rejection")!;
  const lifecycle = byName.get("destroy_restores_terminal_controls_presentation")!;

  for (const [name, detail] of [["theme", theme], ["newer", newer]] as const) {
    if (detail.siblingThrew !== true) failures.push(`${name}: the sibling subscriber never threw; the case proves nothing`);
    if ((detail.unhandledRejections as string[]).length > 0) {
      failures.push(`${name}: the page leaked an unhandled rejection ${JSON.stringify(detail.unhandledRejections)}`);
    }
  }

  if (theme.committedStoredTheme !== "dracula") failures.push(`theme: the write did not commit ${JSON.stringify(theme)}`);
  if (theme.committedLiveTheme !== "dracula") failures.push(`theme: the committed record is not live ${JSON.stringify(theme)}`);
  if (theme.committedStatus !== "ready") failures.push(`theme: a subscriber fault was reported as a transport failure ${JSON.stringify(theme)}`);
  if (theme.committedStatusText !== "Saved — open terminals follow." || theme.committedSelectValue !== "dracula") {
    failures.push(`theme: the card did not settle its own save on the rejection path ${JSON.stringify(theme)}`);
  }
  if (theme.laterLiveTheme !== "gruvbox-dark" || theme.laterSelectValue !== "gruvbox-dark") {
    failures.push(`theme: a retained intent masked the later authoritative publication ${JSON.stringify(theme)}`);
  }

  const az = zoomLocal.afterZoom as Record<string, unknown>;
  const ad = zoomLocal.afterDefault as Record<string, unknown>;
  const ar = zoomLocal.afterReset as Record<string, unknown>;
  const af = zoomLocal.afterFit as Record<string, unknown>;
  if (az.paneAFont !== "15" || az.paneASource !== "terminal" || az.paneBFont !== "14" || az.paneBSource !== "default" || az.putsAfterZoom !== 0 || az.storedFont !== 14) {
    failures.push(`zoom_is_terminal_local: zooming pane A leaked to sibling or server ${JSON.stringify(az)}`);
  }
  if (ad.paneAFont !== "15" || ad.paneBFont !== "20") {
    failures.push(`zoom_is_terminal_local: default change did not preserve zoomed pane A while updating pane B ${JSON.stringify(ad)}`);
  }
  if (ar.resetVisibleBefore !== true || ar.resetVisibleAfter !== false || ar.paneAFont !== "20" || ar.paneASource !== "default") {
    failures.push(`zoom_is_terminal_local: Reset did not return pane A to global default ${JSON.stringify(ar)}`);
  }
  if (af.paneAFont !== "auto" || af.paneASource !== "terminal" || af.paneBFont !== "20" || af.putsAfterFit !== 0) {
    failures.push(`zoom_is_terminal_local: Fit font leaked to sibling or server ${JSON.stringify(af)}`);
  }

  const wsStand = wsScope.afterStandaloneZoom as Record<string, unknown>;
  const wsAfterA = wsScope.afterWsAZoom as Record<string, unknown>;
  const wsAfterB = wsScope.afterWsBZoom as Record<string, unknown>;
  const wsReload = wsScope.afterReload as Record<string, unknown>;
  const wsBeta = wsScope.afterSwitchToBeta as Record<string, unknown>;
  const wsAlpha = wsScope.afterSwitchBackToAlpha as Record<string, unknown>;
  const wsUnset = wsScope.afterSwitchToUnset as Record<string, unknown>;
  const wsUnpresented = wsScope.afterUnpresentedRebind as Record<string, unknown>;
  const wsCarry = wsScope.carriedSnapshot as Record<string, unknown>;
  const wsScratchZoom = wsScope.afterScratchZoom as Record<string, unknown>;
  if (
    wsStand.standaloneFont !== "16" || wsStand.standaloneRenderedPx !== 16
    || !String(wsStand.standaloneReadout).includes("This terminal")
    || wsStand.wsAFont !== "14" || wsStand.wsARenderedPx !== 14
    || wsStand.wsBFont !== "14" || wsStand.wsBRenderedPx !== 14
  ) {
    failures.push(`workspace_font_scope: standalone zoom leaked to workspaces ${JSON.stringify(wsStand)}`);
  }
  if (
    wsAfterA.standaloneFont !== "16" || wsAfterA.standaloneRenderedPx !== 16
    || wsAfterA.wsAFont !== "12" || wsAfterA.wsARenderedPx !== 12
    || !String(wsAfterA.wsAReadout).includes("This pane")
    || wsAfterA.wsBFont !== "14" || wsAfterA.wsBRenderedPx !== 14
  ) {
    failures.push(`workspace_font_scope: workspace A zoom leaked to standalone or workspace B ${JSON.stringify(wsAfterA)}`);
  }
  if (
    wsAfterB.standaloneFont !== "16" || wsAfterB.standaloneRenderedPx !== 16
    || wsAfterB.wsAFont !== "12" || wsAfterB.wsARenderedPx !== 12
    || wsAfterB.wsBFont !== "18" || wsAfterB.wsBRenderedPx !== 18
    || !String(wsAfterB.wsBReadout).includes("This pane")
  ) {
    failures.push(`workspace_font_scope: workspace B zoom leaked to standalone or workspace A ${JSON.stringify(wsAfterB)}`);
  }
  if (
    wsReload.standaloneFont !== "16" || wsReload.standaloneRenderedPx !== 16
    || wsReload.wsAFont !== "12" || wsReload.wsARenderedPx !== 12
  ) {
    failures.push(`workspace_font_scope: reload did not restore independent standalone/workspace overrides ${JSON.stringify(wsReload)}`);
  }
  if (
    wsBeta.font !== "18" || wsBeta.renderedPx !== 18
    || wsAlpha.font !== "12" || wsAlpha.renderedPx !== 12
    || wsUnset.font !== "14" || wsUnset.renderedPx !== 14 || wsUnset.source !== "default"
    || wsScope.putsDelta !== 0
  ) {
    failures.push(`workspace_font_scope: live setFontScopeContext failed across workspace switches ${JSON.stringify(wsScope)}`);
  }
  if (wsUnpresented.font !== "18" || wsUnpresented.renderedPx !== 18) {
    failures.push(`workspace_font_scope: unpresented rebind did not render destination workspace font on re-present ${JSON.stringify(wsUnpresented)}`);
  }
  if (
    wsCarry.font !== "16" || wsCarry.renderedPx !== 16
    || !String(wsCarry.readout).includes("This pane")
    || !String(wsCarry.scratchRaw ?? "").includes("@ctx:scratch%3As1::local:default:shared-session")
    || wsScratchZoom.scratchFont !== "17" || wsScratchZoom.scratchRenderedPx !== 17
    || !String(wsScratchZoom.standaloneStoredRaw ?? "").includes('["local:default:shared-session",16]')
  ) {
    failures.push(`workspace_font_scope: carry promotion did not preserve size and isolate scratch from standalone ${JSON.stringify({ wsCarry, wsScratchZoom })}`);
  }

  if (newer.liveTheme !== "one-dark") failures.push(`newer: the newest theme intent did not survive the older rejection ${JSON.stringify(newer)}`);
  if (newer.storedTheme !== "one-dark") failures.push(`newer: the newest theme intent was not the stored authority ${JSON.stringify(newer)}`);
  if (newer.selectValue !== "one-dark" || newer.statusText !== "Saved — open terminals follow.") {
    failures.push(`newer: the card's select or status line did not follow the newest pick ${JSON.stringify(newer)}`);
  }
  const entered = lifecycle.entered as Record<string, unknown>;
  if (entered.bank !== "Function" || entered.viewOpen !== true || entered.owner !== "view") {
    failures.push(`lifecycle: the setup never entered both transient states ${JSON.stringify(lifecycle)}`);
  }
  if (lifecycle.labels !== undefined && (lifecycle.labels as string[]).join(" ") !== "Esc ⇥ Ctrl ← ↓ ↑ →") {
    failures.push(`lifecycle: destroy did not restore the standard labels ${JSON.stringify(lifecycle)}`);
  }
  if (lifecycle.sameNodes !== true || lifecycle.keysOpen !== false
    || JSON.stringify(lifecycle.attributes) !== JSON.stringify(lifecycle.originalAttributes)) {
    failures.push(`lifecycle: destroy did not restore the original node identities/attributes ${JSON.stringify(lifecycle)}`);
  }
  if (lifecycle.viewOpen !== false || lifecycle.popoverHidden !== true || lifecycle.owner !== "none") {
    failures.push(`lifecycle: destroy left a disclosure owner or popover alive ${JSON.stringify(lifecycle)}`);
  }
  return failures;
}

declare global {
  interface Window { __preferenceIntentHarness: { run(): Promise<{ cases: CaseResult[]; failures: string[] }> }; }
}

window.__preferenceIntentHarness = {
  async run(): Promise<{ cases: CaseResult[]; failures: string[] }> {
    const cases: CaseResult[] = [];
    cases.push(await themeRejection());
    cases.push(await zoomIsTerminalLocal());
    cases.push(await workspaceFontScopeIsolation());
    cases.push(await newerIntentSurvives());
    cases.push(await destroyRestoresPresentation());
    return { cases, failures: judge(cases) };
  },
};
document.body.dataset.preferenceIntentHarnessReady = "true";
