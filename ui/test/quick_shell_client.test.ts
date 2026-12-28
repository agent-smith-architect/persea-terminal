import {
  createEphemeralShell,
  discoverEphemeralShells,
  ephemeralDraftScope,
  ephemeralErrorMessage,
  ephemeralServerStatus,
  extractEphemeralTargetsFromInventory,
  extractEphemeralTargetsFromList,
  formatEphemeralPath,
  parseEphemeralAuthority,
  parseEphemeralShellRecord,
  parseEphemeralShellSummary,
  syntheticInventoryForEphemeral,
  type EphemeralListResult,
} from "../src/quick_shell_client";
import { readDocumentCapabilities } from "../src/capabilities";
import type { DashboardInventory } from "../src/dashboard";
import { clampQuickShellCols, clampQuickShellSize, clampQuickShellSplit, formatDetachedTtl, formatQuickShellTabLabel, parseQuickShellPrefs, resetQuickShellLayout, stagedPastAgentToast, suggestSessionName, withQuickShellSplit } from "../src/quick_shell_drawer";
import { computeHorizontalGridLayout, computeNormalLiveTailTop, hasPoisonedDomLetterSpacing } from "../src/unified_terminal_page";

function fail(message: string): never {
  throw new Error(message);
}

function equal<T>(actual: T, expected: T, label: string): void {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    fail(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

function assert(condition: unknown, label: string): asserts condition {
  if (!condition) fail(label);
}

const sampleAuth = {
  realm: "local",
  server: "default",
  uid: 1000,
  selector_kind: "socket_name",
  selector_value: "default",
  boot_id: "boot-1",
  server_pid: 101,
  server_start: 202,
  session_id: "$7",
  session_created: 1700000000,
};

// Authority & record parsing fail closed on malformed shapes.
equal(parseEphemeralAuthority(null), undefined, "null authority rejected");
equal(parseEphemeralAuthority({ ...sampleAuth, session_id: "" }), undefined, "empty session_id rejected");
const parsedAuth = parseEphemeralAuthority(sampleAuth);
assert(parsedAuth !== undefined, "valid authority parses");
equal(
  ephemeralDraftScope(parsedAuth),
  JSON.stringify(["local", "default", "socket_name", "default", "boot-1", "$7", 1000, 101, 202, 1700000000]),
  "draftScope canonical tuple",
);

equal(parseEphemeralShellRecord({ realm: "local" }), undefined, "partial record rejected");
equal(
  parseEphemeralShellRecord({
    realm: "other",
    server: "default",
    name: "persea-ephem-0123456789abcdef",
    session_id: "$7",
    authority: sampleAuth,
    handle: "H1",
  }),
  undefined,
  "mismatched realm vs authority must fail closed",
);

const rec = parseEphemeralShellRecord({
  realm: "local",
  server: "default",
  name: "persea-ephem-0123456789abcdef",
  session_id: "$7",
  authority: sampleAuth,
  handle: "HANDLE_TOKEN_1",
  pane_path: "/srv/work/projects/sample-app",
  pane_command: "bash",
  busy: false,
  can_stage_images: true,
  unified: { state: "adoptable" },
  expires_at: 1800000000000,
});
assert(rec !== undefined, "valid shell record parses");
equal(rec.handle, "HANDLE_TOKEN_1", "handle preserved");
equal(rec.canStageImages, true, "canStageImages preserved");
equal(rec.busy, false, "busy preserved");
equal(rec.unified?.state, "adoptable", "adoptable unified projection preserved for post-restart recovery");

const healthyList: EphemeralListResult = Object.freeze({
  shells: Object.freeze([rec]),
  realms: Object.freeze([
    Object.freeze({
      name: "local",
      status: "ok",
      servers: Object.freeze([Object.freeze({ label: "default", status: "ok" })]),
    }),
  ]),
  imageUpload: true,
});

// Healthy inventory wraps active ephemeral shells and preserves unified state.
const invActive = syntheticInventoryForEphemeral(healthyList, "local", "default");
const firstRealm = invActive.realms[0];
assert(firstRealm !== undefined, "active inventory has realm");
const firstServer = firstRealm.servers[0];
assert(firstServer !== undefined, "active inventory has server");
const firstSession = firstServer.sessions[0];
assert(firstSession !== undefined, "active inventory has session");
equal(firstSession.draftScope, rec.draftScope, "session draftScope matches");
equal(firstSession.handles.control, "HANDLE_TOKEN_1", "session control handle matches");
equal(firstSession.unified?.state, "adoptable", "synthetic inventory preserves adoptable state");

// Healthy empty server reports status "ok" so UnifiedPaneController proves session_gone.
const healthyEmptyList: EphemeralListResult = Object.freeze({
  shells: Object.freeze([]),
  realms: Object.freeze([
    Object.freeze({
      name: "local",
      status: "ok",
      servers: Object.freeze([Object.freeze({ label: "default", status: "ok" })]),
    }),
  ]),
  imageUpload: false,
});
equal(ephemeralServerStatus(healthyEmptyList, "local", "default"), "ok", "healthy server reports ok");
const invEmpty = syntheticInventoryForEphemeral(healthyEmptyList, "local", "default");
const emptyRealm = invEmpty.realms[0];
assert(emptyRealm !== undefined, "empty inventory has realm");
const emptyServer = emptyRealm.servers[0];
assert(emptyServer !== undefined, "empty inventory has server");
equal(emptyServer.status, "ok", "healthy empty server stays ok");
equal(emptyServer.sessions.length, 0, "healthy empty server has 0 sessions");

// Transient realm/server error MUST NOT fabricate status "ok" (prevents false "Quick shell ended").
const faultedList: EphemeralListResult = Object.freeze({
  shells: Object.freeze([]),
  realms: Object.freeze([
    Object.freeze({ name: "local", status: "error", servers: Object.freeze([]) }),
  ]),
  imageUpload: false,
});
equal(ephemeralServerStatus(faultedList, "local", "default"), "error", "errored realm fails closed as error");
const invFaulted = syntheticInventoryForEphemeral(faultedList, "local", "default");
const faultedRealm = invFaulted.realms[0];
assert(faultedRealm !== undefined, "faulted inventory has realm");
const faultedServer = faultedRealm.servers[0];
assert(faultedServer !== undefined, "faulted inventory has server");
equal(faultedRealm.error, "unavailable", "faulted realm carries error");
equal(faultedServer.status, "error", "faulted server is NOT fabricated as ok");

// Missing realm/server status also fails closed as error.
const missingStatusList: EphemeralListResult = Object.freeze({
  shells: Object.freeze([]),
  realms: Object.freeze([]),
  imageUpload: false,
});
equal(ephemeralServerStatus(missingStatusList, "local", "default"), "error", "missing realm fails closed");

// Path formatter & context-aware closed error copy.
equal(formatEphemeralPath(undefined), "", "undefined path formats empty");
equal(formatEphemeralPath("/"), "/", "root path preserved");
equal(formatEphemeralPath("/home/user"), "/home/user", "two-segment path preserved");
equal(formatEphemeralPath("/srv/work/projects/sample-app/"), "\u2026/projects/sample-app", "long path truncated");
assert(/quick shell limit/i.test(ephemeralErrorMessage("at_capacity", "create")), "create at_capacity mentions quick shell limit");
assert(/session limit/i.test(ephemeralErrorMessage("at_capacity", "promote")), "promote at_capacity mentions session limit");
assert(/slot limit/i.test(ephemeralErrorMessage("slots_exhausted", "create")), "slots_exhausted mentions slot limit");
assert(/already exists/i.test(ephemeralErrorMessage("name_taken", "promote")), "name_taken message");
assert(/failed/i.test(ephemeralErrorMessage("unknown_code_xyz")), "unknown code fallback");

// Dock & size preference clamping across all 4 symmetrical edges.
equal(clampQuickShellSize("bottom", 10), 25, "bottom min clamped");
equal(clampQuickShellSize("bottom", 95), 75, "bottom max clamped");
equal(clampQuickShellSize("top", 10), 25, "top min clamped symmetrically with bottom");
equal(clampQuickShellSize("top", 95), 75, "top max clamped symmetrically with bottom");
equal(clampQuickShellSize("right", 12), 30, "right min clamped");
equal(clampQuickShellSize("right", 99), 80, "right max clamped");
equal(clampQuickShellSize("left", 12), 30, "left min clamped symmetrically with right");
equal(clampQuickShellSize("left", 99), 80, "left max clamped symmetrically with right");
equal(parseQuickShellPrefs(null), { dock: "bottom", bottomPct: 42, rightPct: 52, birthSize: "auto" }, "default prefs");
equal(parseQuickShellPrefs('{"dock":"right","bottomPct":60,"rightPct":55}'), { dock: "right", bottomPct: 60, rightPct: 55, birthSize: "auto" }, "stored right prefs without birthSize default to auto");
equal(parseQuickShellPrefs('{"dock":"left","bottomPct":50,"rightPct":40,"birthSize":"160x48"}'), { dock: "left", bottomPct: 50, rightPct: 40, birthSize: "160x48" }, "stored left prefs with birthSize");
equal(parseQuickShellPrefs('{"dock":"top","bottomPct":35,"rightPct":55,"birthSize":"server"}'), { dock: "top", bottomPct: 35, rightPct: 55, birthSize: "server" }, "stored top prefs with server birthSize");
equal(parseQuickShellPrefs('{"dock":"bottom","bottomPct":42,"rightPct":52,"birthSize":"fit"}'), { dock: "bottom", bottomPct: 42, rightPct: 52, birthSize: "fit" }, "stored fit birthSize preserved");
equal(parseQuickShellPrefs('{"dock":"bottom","bottomPct":42,"rightPct":52,"birthSize":"custom"}'), { dock: "bottom", bottomPct: 42, rightPct: 52, birthSize: "custom", customColumns: 110 }, "custom birthSize defaults customColumns to 110");
equal(parseQuickShellPrefs('{"dock":"bottom","bottomPct":42,"rightPct":52,"birthSize":"custom","customColumns":132}'), { dock: "bottom", bottomPct: 42, rightPct: 52, birthSize: "custom", customColumns: 132 }, "custom birthSize preserves customColumns");
equal(parseQuickShellPrefs('{"dock":"bottom","bottomPct":42,"rightPct":52,"birthSize":"custom","customColumns":999}'), { dock: "bottom", bottomPct: 42, rightPct: 52, birthSize: "custom", customColumns: 240 }, "customColumns clamped to max");
equal(clampQuickShellCols(50), 80, "custom cols clamped to min 80");
equal(clampQuickShellCols(110), 110, "default 110 cols unchanged");
equal(clampQuickShellCols(300), 240, "custom cols clamped to max 240");
equal(clampQuickShellCols(undefined), 110, "missing custom cols defaults to 110");
equal(parseQuickShellPrefs('{"dock":"center","bottomPct":50,"rightPct":50,"birthSize":"huge"}'), { dock: "bottom", bottomPct: 50, rightPct: 50, birthSize: "auto" }, "unknown dock & birthSize fall back cleanly");
equal(parseQuickShellPrefs("{bad json"), { dock: "bottom", bottomPct: 42, rightPct: 52, birthSize: "auto" }, "malformed prefs fall back");

// Split view: the first slot's share, stored only when the slots differ.
const splitPrefs = (splitPct: string) => parseQuickShellPrefs(`{"dock":"right","bottomPct":42,"rightPct":52,"splitPct":${splitPct}}`);
equal(splitPrefs("61.5"), { dock: "right", bottomPct: 42, rightPct: 52, birthSize: "auto", splitPct: 61.5 }, "stored split share");
equal(splitPrefs("3").splitPct, 20, "split share clamped to min");
equal(splitPrefs("99").splitPct, 80, "split share clamped to max");
equal("splitPct" in splitPrefs("50"), false, "equal slots need no field");
for (const bad of ['"60"', "null", "{}", "1e999"]) equal("splitPct" in splitPrefs(bad), false, `split share ${bad} falls back to equal slots`);
equal(clampQuickShellSplit(33.333), 33.3, "split share keeps one decimal");
equal(clampQuickShellSplit(Number.NaN), 50, "a split share that is no number is 50");
const wideSplit = withQuickShellSplit(splitPrefs("50"), 70);
equal(wideSplit, { dock: "right", bottomPct: 42, rightPct: 52, birthSize: "auto", splitPct: 70 }, "split share set");
equal(parseQuickShellPrefs(JSON.stringify(wideSplit)), wideSplit, "split share survives storage");
equal(withQuickShellSplit(wideSplit, 50), { dock: "right", bottomPct: 42, rightPct: 52, birthSize: "auto" }, "equal slots drop the field");
const stored = new Map([["persea-quick-shell-prefs-v1", JSON.stringify(wideSplit)]]);
const splitWindow = { localStorage: { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => { stored.set(key, value); } } } as unknown as Window;
resetQuickShellLayout(splitWindow);
equal(JSON.parse(stored.get("persea-quick-shell-prefs-v1")!), { dock: "bottom", bottomPct: 42, rightPct: 52, birthSize: "auto" }, "a layout reset gives equal slots");

// Short-viewport normal-buffer live tail computation (prevents cursor scroll jump).
// 1. Full-height viewport: grid fits in viewport -> always returns maximumTop unchanged.
equal(
  computeNormalLiveTailTop({
    gridOuterHeight: 400,
    viewportHeight: 600,
    hostTopY: 108,
    padY: 8,
    cellHeight: 16,
    terminalRows: 24,
    cursorY: 0,
    maximumTop: 120,
  }),
  120,
  "full-height viewport preserves maximumTop when cursor is at top",
);

// 2. Short viewport (no scrollback): 30 rows * 16px + 16px pad = 496px grid inside 200px viewport.
equal(
  computeNormalLiveTailTop({
    gridOuterHeight: 496,
    viewportHeight: 200,
    hostTopY: 8,
    padY: 8,
    cellHeight: 16,
    terminalRows: 30,
    cursorY: 0,
    maximumTop: 296,
  }),
  0,
  "short viewport keeps fresh prompt cursor at top instead of jumping to blank rows",
);
equal(
  computeNormalLiveTailTop({
    gridOuterHeight: 496,
    viewportHeight: 200,
    hostTopY: 8,
    padY: 8,
    cellHeight: 16,
    terminalRows: 30,
    cursorY: 5,
    maximumTop: 296,
  }),
  0,
  "short viewport stays at top while cursor still fits within viewport",
);
equal(
  computeNormalLiveTailTop({
    gridOuterHeight: 496,
    viewportHeight: 200,
    hostTopY: 8,
    padY: 8,
    cellHeight: 16,
    terminalRows: 30,
    cursorY: 12,
    maximumTop: 296,
  }),
  24,
  "short viewport tracks cursor smoothly once cursor passes viewport height",
);
equal(
  computeNormalLiveTailTop({
    gridOuterHeight: 496,
    viewportHeight: 200,
    hostTopY: 8,
    padY: 8,
    cellHeight: 16,
    terminalRows: 30,
    cursorY: 29,
    maximumTop: 296,
  }),
  296,
  "short viewport reaches maximumTop when cursor reaches bottom row",
);

// 3. Short viewport with 50 lines of scrollback (historyHeight = 800) after `clear` (cursorY = 0).
equal(
  computeNormalLiveTailTop({
    gridOuterHeight: 496,
    viewportHeight: 200,
    hostTopY: 808,
    padY: 8,
    cellHeight: 16,
    terminalRows: 30,
    cursorY: 0,
    maximumTop: 1096,
  }),
  800,
  "short viewport after clear with scrollback anchors at liveScreenTop, not blank tail",
);
equal(
  computeNormalLiveTailTop({
    gridOuterHeight: 496,
    viewportHeight: 200,
    hostTopY: 808,
    padY: 8,
    cellHeight: 16,
    terminalRows: 30,
    cursorY: 29,
    maximumTop: 1096,
  }),
  1096,
  "short viewport with scrollback and full live screen reaches maximumTop",
);

// 4. Tiny viewport shorter than one cell still pins cursorTopY in view.
equal(
  computeNormalLiveTailTop({
    gridOuterHeight: 496,
    viewportHeight: 12,
    hostTopY: 8,
    padY: 8,
    cellHeight: 16,
    terminalRows: 30,
    cursorY: 5,
    maximumTop: 484,
  }),
  80,
  "ultra-short viewport pins cursorTopY so cursor is never scrolled off top",
);

// 5. Tall TUI agent session (e.g. 63-row pane on phone with input cursor at row 59 and
//    non-blank input border/status bar on rows 60..62) scrolls all the way to maximumTop.
equal(
  computeNormalLiveTailTop({
    gridOuterHeight: 1024,
    viewportHeight: 560,
    hostTopY: 8008,
    padY: 8,
    cellHeight: 16,
    terminalRows: 63,
    cursorY: 59,
    lastContentRow: 62,
    maximumTop: 8464,
  }),
  8464,
  "tall TUI with footer rows below cursor scrolls all the way to maximumTop",
);

// 6. Hidden hardware cursor (Ink/React TUI painting synthetic cursor while hardware cursor
//    stays parked at row 0) anchors to the bottom of non-blank content instead of top.
equal(
  computeNormalLiveTailTop({
    gridOuterHeight: 1024,
    viewportHeight: 560,
    hostTopY: 8008,
    padY: 8,
    cellHeight: 16,
    terminalRows: 63,
    cursorY: 0,
    lastContentRow: 62,
    cursorHidden: true,
    maximumTop: 8464,
  }),
  8464,
  "hidden hardware cursor anchors to bottom of live content rather than parked row 0",
);

// 6b. Hidden hardware cursor parked BELOW populated content (e.g. row 59 on a 60-row grid
//     with only rows 0..17 populated) must anchor to lastContentRow (17), never blank rows.
equal(
  computeNormalLiveTailTop({
    gridOuterHeight: 976,
    viewportHeight: 560,
    hostTopY: 8,
    padY: 8,
    cellHeight: 16,
    terminalRows: 60,
    cursorY: 59,
    lastContentRow: 17,
    cursorHidden: true,
    maximumTop: 416,
  }),
  0,
  "hidden hardware cursor parked below populated content reveals populated rows rather than blank tail",
);

// 7. Partial TUI content (cursor at row 12, footer at row 15, rows 16..62 blank) reveals
//    both cursor and footer without scrolling into blank trailing rows.
equal(
  computeNormalLiveTailTop({
    gridOuterHeight: 1024,
    viewportHeight: 200,
    hostTopY: 8,
    padY: 8,
    cellHeight: 16,
    terminalRows: 63,
    cursorY: 12,
    lastContentRow: 15,
    maximumTop: 824,
  }),
  72,
  "partial TUI content reveals footer rows below cursor without scrolling into trailing blanks",
);

// 8. Visible cursor near top with full content below keeps visible cursor in view at top.
equal(
  computeNormalLiveTailTop({
    gridOuterHeight: 1024,
    viewportHeight: 200,
    hostTopY: 8,
    padY: 8,
    cellHeight: 16,
    terminalRows: 63,
    cursorY: 2,
    lastContentRow: 62,
    cursorHidden: false,
    maximumTop: 824,
  }),
  32,
  "visible cursor near top stays in view while showing full viewport of content below",
);

// Tight horizontal bounds layout: keep 8px padding when room exists, compress
// side padding down to 0px when content fits inside viewportInnerWidth (avoiding
// phantom horizontal scrollbars), and keep full 8px padding only on true overflow.
equal(
  computeHorizontalGridLayout({ contentWidth: 360.2, viewportInnerWidth: 390, basePadX: 8 }),
  { padX: 8, hostWidth: 377, overflows: false },
  "wide room preserves full 8px side padding without overflow",
);
equal(
  computeHorizontalGridLayout({ contentWidth: 382.4, viewportInnerWidth: 389.6, basePadX: 8 }),
  { padX: 3, hostWidth: 389, overflows: false },
  "tight fit compresses side padding to eliminate phantom horizontal scrollbar",
);
equal(
  computeHorizontalGridLayout({ contentWidth: 374.1, viewportInnerWidth: 375, basePadX: 8 }),
  { padX: 0, hostWidth: 375, overflows: false },
  "exact-edge fit compresses side padding to 0px with zero horizontal overflow",
);
equal(
  computeHorizontalGridLayout({ contentWidth: 375.1, viewportInnerWidth: 375, basePadX: 8 }),
  { padX: 8, hostWidth: 392, overflows: true },
  "true content overflow preserves full 8px side padding and reports overflow",
);
equal(
  computeHorizontalGridLayout({ contentWidth: 592.890625 / 1.1, viewportInnerWidth: 592.890625 / 1.1, basePadX: 8 }),
  { padX: 0, hostWidth: 539, overflows: false },
  "CSS zoom equal extents (592.890625px / 1.1) stay non-overflowing without floor/ceil inflation",
);
equal(
  computeHorizontalGridLayout({ contentWidth: 539.01, viewportInnerWidth: 592.890625 / 1.1, basePadX: 8 }),
  { padX: 0, hostWidth: 539, overflows: false },
  "CSS zoom 1-LayoutUnit rounding difference stays non-overflowing",
);

// Multi-realm & busy tab label formatting.
equal(formatQuickShellTabLabel(rec, false), "sample-app", "single-realm tab label shows path tail");
equal(formatQuickShellTabLabel(rec, true), "local \u00b7 sample-app", "multi-realm tab label prefixes realm");
equal(
  formatQuickShellTabLabel({ ...rec, busy: true, paneCommand: "pytest" }, true),
  "local \u00b7 sample-app (pytest)",
  "multi-realm busy tab label includes realm and command",
);
equal(
  formatQuickShellTabLabel({ ...rec, panePath: undefined, busy: true, paneCommand: "vim" }, false),
  "local (vim)",
  "pathless busy tab label falls back to realm with command",
);

// DomRenderer hidden-open letter-spacing poisoning detector.
equal(hasPoisonedDomLetterSpacing("normal", 8.4), false, "normal spacing is healthy");
equal(hasPoisonedDomLetterSpacing("0px", 8.4), false, "0px spacing is healthy");
equal(hasPoisonedDomLetterSpacing("0.25px", 8.4), false, "subpixel spacing rounding is healthy");
equal(hasPoisonedDomLetterSpacing("-0.4px", 8.4), false, "tiny negative subpixel spacing is healthy");
equal(hasPoisonedDomLetterSpacing("8.4px", 8.4), true, "~1 cellWidth spacing from hidden WidthCache probe is poisoned");
equal(hasPoisonedDomLetterSpacing("4.5px", 8.4), true, ">=0.45*cellWidth spacing is poisoned");
equal(hasPoisonedDomLetterSpacing("2.1px", 4.0), true, "poisoned spacing detected even at small font sizes");
equal(hasPoisonedDomLetterSpacing("3px", 8.4, 3), false, "explicitly configured letterSpacing is respected");
equal(hasPoisonedDomLetterSpacing("11.4px", 8.4, 3), true, "poisoned delta above configured letterSpacing is detected");

// Ephemeral target extraction from /api/ephemeral-shells list and /api/inventory.
const multiRealmList: EphemeralListResult = Object.freeze({
  shells: Object.freeze([]),
  realms: Object.freeze([
    Object.freeze({
      name: "local",
      displayName: "Primary Host",
      status: "ok",
      servers: Object.freeze([
        Object.freeze({ label: "default", status: "ok" }),
        Object.freeze({ label: "empty-srv", status: "no_server" }),
        Object.freeze({ label: "broken-srv", status: "error" }),
      ]),
    }),
    Object.freeze({
      name: "down",
      displayName: "Down Host",
      status: "error",
      servers: Object.freeze([Object.freeze({ label: "default", status: "ok" })]),
    }),
    Object.freeze({
      name: "disabled",
      status: "ok",
      servers: Object.freeze([]),
    }),
  ]),
  imageUpload: false,
});
equal(
  extractEphemeralTargetsFromList(multiRealmList),
  [
    { realm: "local", displayName: "Primary Host", server: "default" },
    { realm: "local", displayName: "Primary Host", server: "empty-srv" },
  ],
  "list target extractor keeps healthy ok/no_server targets and skips errored/disabled entries",
);

const sampleInventory: DashboardInventory = Object.freeze({
  realms: Object.freeze([
    Object.freeze({
      name: "local",
      displayName: "Primary Host",
      servers: Object.freeze([
        Object.freeze({ realm: "local", label: "default", status: "ok", canCreate: true, canCreateEphemeral: true as const, sessions: Object.freeze([]) }),
        Object.freeze({ realm: "local", label: "no-ephem", status: "ok", canCreate: true, sessions: Object.freeze([]) }),
        Object.freeze({ realm: "local", label: "fresh", status: "no_server", canCreate: true, canCreateEphemeral: true as const, sessions: Object.freeze([]) }),
      ]),
    }),
    Object.freeze({
      name: "broken",
      displayName: "Broken Host",
      error: "timeout",
      servers: Object.freeze([
        Object.freeze({ realm: "broken", label: "default", status: "ok", canCreate: true, canCreateEphemeral: true as const, sessions: Object.freeze([]) }),
      ]),
    }),
  ]),
  aliases: Object.freeze([]),
  detachedAliases: Object.freeze([]),
});
equal(
  extractEphemeralTargetsFromInventory(sampleInventory),
  [
    { realm: "local", displayName: "Primary Host", server: "default" },
    { realm: "local", displayName: "Primary Host", server: "fresh" },
  ],
  "inventory target extractor keeps healthy canCreateEphemeral servers and skips errored realms",
);

// Document capability parsing for persea-ephemeral-api meta tag.
const mockDoc = (metas: Record<string, string>) => ({
  querySelector: (selector: string) => {
    const match = /meta\[name="([^"]+)"\]/.exec(selector);
    const val = match ? metas[match[1] ?? ""] : undefined;
    return val !== undefined ? { content: val } : null;
  },
}) as unknown as Document;
equal(readDocumentCapabilities(undefined).ephemeralApi, false, "undefined doc omits ephemeralApi");
equal(readDocumentCapabilities(mockDoc({})).ephemeralApi, false, "absent meta disables ephemeralApi");
equal(readDocumentCapabilities(mockDoc({ "persea-ephemeral-api": "1" })).ephemeralApi, true, "meta=1 enables ephemeralApi");
equal(readDocumentCapabilities(mockDoc({ "persea-ephemeral-api": "0" })).ephemeralApi, false, "meta=0 disables ephemeralApi");

// Non-minting discovery summary parsing and header verification.
const summaryOnly = parseEphemeralShellSummary({
  realm: "local",
  server: "default",
  name: "persea-ephem-0123456789abcdef",
  session_id: sampleAuth.session_id,
  authority: sampleAuth,
  pane_path: "/srv/sample-app",
  pane_command: "bash",
  busy: false,
});
assert(summaryOnly !== undefined, "summary parser accepts handle-free discovery record");
assert(parseEphemeralShellRecord({
  realm: "local",
  server: "default",
  name: "persea-ephem-0123456789abcdef",
  session_id: sampleAuth.session_id,
  authority: sampleAuth,
}) === undefined, "attachable record parser rejects handle-free discovery record");
assert(
  ephemeralErrorMessage("slots_exhausted").toLowerCase().includes("quick shell"),
  "slots_exhausted error explains quick shells as a potential cause",
);

void (async () => {
  let seenHeader = "";
  const mockFetch = async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const hdrs = init?.headers as Record<string, string> | undefined;
    seenHeader = hdrs?.["X-Persea-Ephemeral-Discover"] ?? "";
    return new Response(JSON.stringify({
      shells: [{
        realm: "local",
        server: "default",
        name: "persea-ephem-0123456789abcdef",
        session_id: sampleAuth.session_id,
        authority: sampleAuth,
        pane_path: "/srv/sample-app",
      }],
      realms: [{
        name: "local",
        display_name: "Primary Host",
        status: "ok",
        servers: [{ label: "default", status: "ok", max_sessions: 4, detached_ttl_seconds: 0 }],
      }],
      image_upload: false,
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  const discovered = await discoverEphemeralShells(mockFetch as never);
  equal(seenHeader, "1", "discoverEphemeralShells sends X-Persea-Ephemeral-Discover: 1");
  equal(discovered.shells.length, 1, "discoverEphemeralShells parses handle-free summary");
  equal(discovered.realms[0]?.servers[0]?.maxSessions, 4, "discoverEphemeralShells parses max_sessions");
  equal(discovered.realms[0]?.servers[0]?.detachedTtlSeconds, 0, "discoverEphemeralShells parses detached_ttl_seconds");
  equal(extractEphemeralTargetsFromList(discovered)[0]?.maxSessions, 4, "target extractor carries maxSessions");

  // Healthy realm omitting a server reports "disabled" (ephemeral_enabled=false),
  // distinct from errored/missing realm ("error").
  const disabledServerList: EphemeralListResult = Object.freeze({
    shells: Object.freeze([]),
    realms: Object.freeze([
      Object.freeze({ name: "local", status: "ok", servers: Object.freeze([]) }),
    ]),
    imageUpload: false,
  });
  equal(ephemeralServerStatus(disabledServerList, "local", "default"), "disabled", "healthy realm omitting server reports disabled");
  equal(ephemeralServerStatus(faultedList, "local", "default"), "error", "errored realm still reports error");

  // Opt-in detached TTL formatting.
  equal(formatDetachedTtl(0), "", "0s formats empty");
  equal(formatDetachedTtl(45), "45s", "sub-minute formats seconds");
  equal(formatDetachedTtl(300), "5m", "300s formats minutes");
  equal(formatDetachedTtl(7200), "2h", "whole hours format hours");

  // Workspace scope + birth geometry parsing & synthetic inventory propagation.
  const scopedRecord = parseEphemeralShellRecord({
    realm: "local",
    server: "default",
    name: "persea-ephem-1122334455667788",
    session_id: "$21",
    authority: { ...sampleAuth, session_id: "$21" },
    handle: "handle-scoped",
    expires_at: Date.now() + 60_000,
    width: 142,
    height: 38,
    workspace_scope: "ws:0123456789abcdef0123456789abcdef",
  });
  equal(scopedRecord?.width, 142, "width parsed from ephemeral record");
  equal(scopedRecord?.height, 38, "height parsed from ephemeral record");
  equal(scopedRecord?.workspaceScope, "ws:0123456789abcdef0123456789abcdef", "workspace_scope parsed");
  if (scopedRecord) {
    const synth = syntheticInventoryForEphemeral({
      shells: Object.freeze([scopedRecord]),
      realms: Object.freeze([Object.freeze({ name: "local", status: "ok", servers: Object.freeze([Object.freeze({ label: "default", status: "ok" })]) })]),
      imageUpload: false,
    }, "local", "default");
    const sess = synth.realms[0]?.servers[0]?.sessions[0];
    equal(sess?.width, 142, "synthetic inventory propagates real ephemeral width");
    equal(sess?.height, 38, "synthetic inventory propagates real ephemeral height");
  }

  // PR C: Ephemeral shell occupant agent parsing, tab labels, Keep suggestion, and source_alias_handle / source_agent POST payload.
  const agentShellSummary = parseEphemeralShellSummary({
    realm: "local",
    server: "default",
    name: "persea-ephem-aabbccdd11223344",
    session_id: "$25",
    authority: { ...sampleAuth, session_id: "$25" },
    pane_path: "/srv/sample-app/api",
    pane_command: "claude",
    busy: true,
    agent: {
      kind: "claude",
      id: "11111111-2222-3333-4444-555555555555",
      state: "working",
      presence: "reported",
      handle: "ag_abcd2345",
      alias: "Auth Refactor",
      title: "Fix OAuth",
      lineage: { parent_handle: "ag_root2345", parent_label: "Main", kind: "fork" },
    },
  });
  assert(agentShellSummary !== undefined, "ephemeral shell summary with agent parses");
  equal(agentShellSummary.agent?.kind, "claude", "agent kind parsed on ephemeral summary");
  equal(agentShellSummary.agent?.alias, "Auth Refactor", "agent alias parsed on ephemeral summary");
  equal(agentShellSummary.agent?.lineage?.parentHandle, "ag_root2345", "agent lineage parent parsed on ephemeral summary");
  equal(formatQuickShellTabLabel(agentShellSummary), "Auth Refactor", "tab label prefers agent alias");
  equal(formatQuickShellTabLabel(agentShellSummary, true), "local · Auth Refactor", "tab label prefixes realm when showRealm=true");
  equal(formatQuickShellTabLabel(agentShellSummary, false, null), "api (claude)", "disabled provider suppresses agent alias in tab label");
  equal(suggestSessionName(agentShellSummary), "Auth-Refactor", "Keep suggestion prefers sanitized agent alias");
  equal(suggestSessionName(agentShellSummary, null), "api", "disabled provider suppresses agent alias in Keep suggestion");

  const withSourceApplied = parseEphemeralShellRecord({
    realm: "local",
    server: "default",
    name: "persea-ephem-aabbccdd11223349",
    session_id: "$29",
    authority: { ...sampleAuth, session_id: "$29" },
    handle: "handle-sa",
    expires_at: Date.now() + 60_000,
    pane_path: "/srv/sample-app/live-dir",
    source_applied: true,
  });
  equal(withSourceApplied?.sourceApplied, true, "parseEphemeralShellRecord parses source_applied=true");

  const untitledAgentShell = parseEphemeralShellSummary({
    realm: "local",
    server: "default",
    name: "persea-ephem-aabbccdd11223345",
    session_id: "$26",
    authority: { ...sampleAuth, session_id: "$26" },
    pane_path: "/srv/sample-app/worker",
    pane_command: "codex",
    busy: true,
    agent: { kind: "codex", state: "idle", presence: "detected" },
  });
  assert(untitledAgentShell !== undefined, "untitled agent ephemeral summary parses");
  equal(formatQuickShellTabLabel(untitledAgentShell), "worker", "untitled agent tab falls back to folder tail without duplicating command");
  equal(suggestSessionName(untitledAgentShell), "worker", "untitled agent Keep suggestion falls back to folder tail");

  // Verify createEphemeralShell sends source_alias_handle or source_agent exclusively when provided.
  const sentBodies: Array<Record<string, unknown>> = [];
  const createMockFetch = async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    sentBodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
    return new Response(JSON.stringify({
      realm: "local",
      server: "default",
      name: "persea-ephem-ccddeeff00112233",
      session_id: "$27",
      authority: { ...sampleAuth, session_id: "$27" },
      handle: "handle-created",
      expires_at: Date.now() + 60_000,
      pane_path: "/srv/sample-app",
    }), { status: 201, headers: { "Content-Type": "application/json" } });
  };
  const g = globalThis as { document?: unknown };
  const prevDoc = g.document;
  g.document = { cookie: `__Host-persea-terminal-csrf=${"A".repeat(43)}` };
  try {
    await createEphemeralShell({ realm: "local", server: "default", sourceAliasHandle: "alias-tok-1" }, createMockFetch as never);
    await createEphemeralShell({ realm: "local", server: "default", sourceAgent: "ag_live2345" }, createMockFetch as never);
  } finally {
    if (prevDoc === undefined) delete g.document;
    else g.document = prevDoc;
  }
  equal(sentBodies[0]?.source_alias_handle, "alias-tok-1", "createEphemeralShell sends source_alias_handle");
  equal(sentBodies[0]?.source_agent, undefined, "source_alias_handle does not also send source_agent");
  equal(sentBodies[1]?.source_agent, "ag_live2345", "createEphemeralShell sends source_agent");
  equal(sentBodies[1]?.source_alias_handle, undefined, "source_agent does not also send source_alias_handle");

  // Finding #10: Quick Shell staged past-agent toast matches actual Insert behavior.
  equal(
    stagedPastAgentToast(false),
    "Command staged. Review, then Shift-click Insert to run, or Insert and press Enter.",
    "desktop staged-command toast explains Shift-click Insert vs Insert + Enter",
  );
  equal(
    stagedPastAgentToast(true),
    "Command staged. Review, tap Insert, then press Enter.",
    "coarse-pointer staged-command toast uses touch-friendly copy",
  );
  console.log("quick shell client & prefs unit tests: PASS");
})();
