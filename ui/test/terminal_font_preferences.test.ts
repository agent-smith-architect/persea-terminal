import {
  MAX_QUICK_SHELL_FONT_OVERRIDES,
  MAX_SCRATCH_FONT_OVERRIDES,
  MAX_TERMINAL_FONT_OVERRIDES,
  MAX_WORKSPACE_FONT_OVERRIDES,
  QUICK_SHELL_COMPOSER_HEIGHT_STORAGE_KEY,
  QUICK_SHELL_FONT_STORAGE_KEY,
  SCRATCH_COMPOSER_HEIGHT_STORAGE_KEY,
  SCRATCH_FONT_STORAGE_KEY,
  TERMINAL_COMPOSER_HEIGHT_STORAGE_KEY,
  TERMINAL_FONT_STORAGE_KEY,
  WORKSPACE_COMPOSER_HEIGHT_STORAGE_KEY,
  WORKSPACE_FONT_STORAGE_KEY,
  clampComposerHeightPercent,
  clampTerminalFontPx,
  clearTerminalFontContext,
  ephemeralFontContext,
  migrateRenamedSessionFontOverrides,
  migrateTerminalFontContext,
  migrateTerminalFontOverride,
  overrideForTerminalFontFit,
  pruneQuickShellFontOverrides,
  pruneWorkspaceFontContexts,
  quickShellFontContext,
  readComposerHeightOverride,
  readComposerHeightOverrideWithFallback,
  readTerminalFontOverride,
  readTerminalFontOverrideWithFallback,
  resolveTerminalFont,
  resolveTerminalFontMode,
  resolvedTerminalFontEqual,
  saveComposerHeightOverride,
  saveTerminalFontOverride,
  scratchFontContext,
  stableSessionPreferenceKey,
  terminalFontOverrideDiffersFromDefault,
  terminalFontScope,
  workspaceFontContext,
} from "../src/terminal_font_preferences";

function fail(message: string): never {
  throw new Error(message);
}

function equal<T>(actual: T, expected: T, label: string): void {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    fail(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

class MemoryStorage {
  private readonly map = new Map<string, string>();
  getItem(key: string): string | null { return this.map.get(key) ?? null; }
  setItem(key: string, value: string): void { this.map.set(key, value); }
}

const localStore = new MemoryStorage();
const sessionStore = new MemoryStorage();

// Pin explicit bucket capacities so standalone, workspace, scratch, and quick-shell caps cannot silently drift.
equal(MAX_TERMINAL_FONT_OVERRIDES, 128, "standalone cap pinned at 128");
equal(MAX_WORKSPACE_FONT_OVERRIDES, 256, "workspace cap pinned at 256");
equal(MAX_SCRATCH_FONT_OVERRIDES, 64, "scratch cap pinned at 64");
equal(MAX_QUICK_SHELL_FONT_OVERRIDES, 64, "quick-shell cap pinned at 64");

equal(readTerminalFontOverride("local:default:$1", localStore), null, "initial empty override");
equal(resolveTerminalFont(null, 14), 14, "null override falls back to numeric default");
equal(resolveTerminalFont(null, null), null, "null override falls back to auto default");

// Saving a px override isolates standalone scopes from one another.
equal(saveTerminalFontOverride("local:default:$1", { mode: "px", px: 18 }, localStore), true, "save px override");
equal(readTerminalFontOverride("local:default:$1", localStore), { mode: "px", px: 18 }, "read saved px override");
equal(readTerminalFontOverride("local:default:$2", localStore), null, "sibling scope unaffected");
equal(resolveTerminalFont(readTerminalFontOverride("local:default:$1", localStore), 14), 18, "override beats default");
equal(terminalFontOverrideDiffersFromDefault({ mode: "px", px: 18 }, 14), true, "differs from default");
equal(terminalFontOverrideDiffersFromDefault({ mode: "px", px: 14 }, 14), false, "matches numeric default");

// Auto override wins over an explicit default font.
equal(saveTerminalFontOverride("local:default:$2", { mode: "auto" }, localStore), true, "save auto override");
equal(readTerminalFontOverride("local:default:$2", localStore), { mode: "auto" }, "read auto override");
equal(resolveTerminalFont(readTerminalFontOverride("local:default:$2", localStore), 16), null, "auto override beats fixed default");
equal(terminalFontOverrideDiffersFromDefault({ mode: "auto" }, 16), true, "auto override differs from fixed default");
equal(terminalFontOverrideDiffersFromDefault({ mode: "auto" }, null), false, "auto override matches auto default");

// Workspace font contexts use a dedicated localStorage key and scratch contexts use sessionStorage.
const standaloneScope = terminalFontScope("local:default:$1");
const wsAScope = terminalFontScope("local:default:$1", workspaceFontContext("ws-alpha"));
const wsBScope = terminalFontScope("local:default:$1", workspaceFontContext("ws-beta"));
const scratchScope = terminalFontScope("local:default:$1", scratchFontContext("scr-9"));
const ephemeralScope = terminalFontScope("local:default:$1", ephemeralFontContext("Demo"));
equal(standaloneScope, "local:default:$1", "standalone scope preserves bare session key");
equal(wsAScope !== standaloneScope && wsAScope !== wsBScope && wsAScope !== scratchScope && ephemeralScope !== wsAScope, true, "contexts produce distinct keys");
equal(saveTerminalFontOverride(wsAScope, { mode: "px", px: 11 }, localStore), true, "save workspace A override");
equal(saveTerminalFontOverride(wsBScope, { mode: "px", px: 15 }, localStore), true, "save workspace B override");
equal(saveTerminalFontOverride(scratchScope, { mode: "px", px: 12 }, sessionStore), true, "save scratch override");
equal(readTerminalFontOverride(standaloneScope, localStore), { mode: "px", px: 18 }, "standalone override untouched by workspace saves");
equal(readTerminalFontOverride(wsAScope, localStore), { mode: "px", px: 11 }, "workspace A override isolated");
equal(readTerminalFontOverride(wsBScope, localStore), { mode: "px", px: 15 }, "workspace B override isolated");
equal(readTerminalFontOverride(scratchScope, sessionStore), { mode: "px", px: 12 }, "scratch override stored in session bucket");
equal(JSON.parse(localStore.getItem(WORKSPACE_FONT_STORAGE_KEY) ?? "[]").length, 2, "workspace overrides stored under dedicated workspace key");
equal(JSON.parse(localStore.getItem(TERMINAL_FONT_STORAGE_KEY) ?? "[]").length, 2, "standalone key contains only standalone overrides");
equal(JSON.parse(sessionStore.getItem(SCRATCH_FONT_STORAGE_KEY) ?? "[]").length, 1, "scratch overrides stored under scratch key");

// Migrating a scratch workspace into a saved workspace moves overrides across buckets
// to the newest LRU position and cleans up the scratch key.
const promotedScope = terminalFontScope("local:default:$1", workspaceFontContext("ws-promoted"));
equal(
  migrateTerminalFontContext(
    scratchFontContext("scr-9"),
    workspaceFontContext("ws-promoted"),
    { sourceStorage: sessionStore, targetStorage: localStore },
  ),
  1,
  "migrate scratch context to saved workspace",
);
equal(readTerminalFontOverride(scratchScope, sessionStore), null, "scratch override removed after migration");
equal(readTerminalFontOverride(promotedScope, localStore), { mode: "px", px: 12 }, "saved workspace inherited scratch override");
const wsRawAfterMigrate = JSON.parse(localStore.getItem(WORKSPACE_FONT_STORAGE_KEY) ?? "[]") as Array<[string, unknown]>;
equal(wsRawAfterMigrate[wsRawAfterMigrate.length - 1]?.[0], promotedScope, "migrated entry placed at newest LRU position");
equal(readTerminalFontOverride(standaloneScope, localStore), { mode: "px", px: 18 }, "standalone untouched by migration");

// Clearing a workspace context removes only that workspace's entries.
equal(clearTerminalFontContext(workspaceFontContext("ws-alpha"), localStore), 1, "clear workspace A context");
equal(readTerminalFontOverride(wsAScope, localStore), null, "workspace A override cleared");
equal(readTerminalFontOverride(wsBScope, localStore), { mode: "px", px: 15 }, "workspace B override retained");
equal(readTerminalFontOverride(standaloneScope, localStore), { mode: "px", px: 18 }, "standalone override retained");

// Pruning deleted workspaces against an authoritative list removes vanished IDs only.
equal(pruneWorkspaceFontContexts(new Set(["ws-beta"]), localStore), 1, "prune removes ws-promoted while keeping ws-beta");
equal(readTerminalFontOverride(promotedScope, localStore), null, "vanished workspace pruned");
equal(readTerminalFontOverride(wsBScope, localStore), { mode: "px", px: 15 }, "known workspace retained after prune");
equal(readTerminalFontOverride(standaloneScope, localStore), { mode: "px", px: 18 }, "standalone untouched by workspace prune");

// Scratch spam cannot evict standalone overrides (separate storage buckets).
for (let i = 0; i < MAX_SCRATCH_FONT_OVERRIDES + 20; i += 1) {
  saveTerminalFontOverride(terminalFontScope("local:default:$9", scratchFontContext(`spam-${i}`)), { mode: "px", px: 13 }, sessionStore);
}
equal(readTerminalFontOverride(standaloneScope, localStore), { mode: "px", px: 18 }, "scratch churn never evicts standalone overrides");

// Clearing removes only that scope.
equal(saveTerminalFontOverride("local:default:$1", null, localStore), true, "clear scope 1");
equal(readTerminalFontOverride("local:default:$1", localStore), null, "scope 1 cleared");
equal(readTerminalFontOverride("local:default:$2", localStore), { mode: "auto" }, "scope 2 retained");

// Clamping and bounded standalone LRU eviction.
equal(clampTerminalFontPx(2), 9, "clamp low");
equal(clampTerminalFontPx(99), 24, "clamp high");
for (let i = 0; i < MAX_TERMINAL_FONT_OVERRIDES + 12; i += 1) {
  saveTerminalFontOverride(`scope-${i}`, { mode: "px", px: 12 + (i % 6) }, localStore);
}
const raw = JSON.parse(localStore.getItem(TERMINAL_FONT_STORAGE_KEY) ?? "[]") as unknown[];
equal(raw.length, MAX_TERMINAL_FONT_OVERRIDES, "bounded standalone override entries");
equal(readTerminalFontOverride("scope-0", localStore), null, "oldest evicted");
equal(readTerminalFontOverride(`scope-${MAX_TERMINAL_FONT_OVERRIDES + 11}`, localStore), { mode: "px", px: 12 + ((MAX_TERMINAL_FONT_OVERRIDES + 11) % 6) }, "newest retained");

// Fail-closed guards: empty scope, invalid oversized context, crafted @ctx: bare scope, null storage, corrupt JSON.
equal(terminalFontScope("", workspaceFontContext("ws-alpha")), undefined, "empty session scope rejected even with context");
equal(terminalFontScope("local:default:$1", "x".repeat(600)), undefined, "oversized context fails closed instead of aliasing standalone");
equal(terminalFontScope("@ctx:ws%3Aalpha::local:default:$1"), undefined, "bare scope starting with @ctx: rejected");
equal(readTerminalFontOverride("scope-139", null), null, "explicit null storage never falls back to global");
equal(saveTerminalFontOverride("scope-139", { mode: "px", px: 15 }, null), false, "explicit null storage refuses writes");
equal(saveTerminalFontOverride("", { mode: "px", px: 15 }, localStore), false, "empty scope refused");
localStore.setItem(TERMINAL_FONT_STORAGE_KEY, "{not-valid-json");
equal(readTerminalFontOverride(`scope-${MAX_TERMINAL_FONT_OVERRIDES + 11}`, localStore), null, "corrupt JSON ignored");

// Quick Shell font overrides live in their own bounded localStorage bucket,
// isolated per shell, migratable on promotion, and prunable on clean discovery.
const qs1 = terminalFontScope("qs-scope-1", quickShellFontContext());
const qs2 = terminalFontScope("qs-scope-2", quickShellFontContext());
equal(saveTerminalFontOverride(qs1, { mode: "px", px: 19 }, localStore), true, "save quick-shell 1 font");
equal(saveTerminalFontOverride(qs2, { mode: "px", px: 11 }, localStore), true, "save quick-shell 2 font");
equal(readTerminalFontOverride(qs1, localStore), { mode: "px", px: 19 }, "read quick-shell 1 font");
equal(readTerminalFontOverride(qs2, localStore), { mode: "px", px: 11 }, "read quick-shell 2 font");
equal(JSON.parse(localStore.getItem(QUICK_SHELL_FONT_STORAGE_KEY) ?? "[]").length, 2, "quick-shell fonts stored in dedicated localStorage key");
equal(migrateTerminalFontOverride(qs1, terminalFontScope("qs-scope-1", workspaceFontContext("ws-beta")), { sourceStorage: localStore, targetStorage: localStore }), true, "migrate quick-shell font override on promote");
equal(readTerminalFontOverride(qs1, localStore), null, "source quick-shell font cleared after migrate");
equal(readTerminalFontOverride(terminalFontScope("qs-scope-1", workspaceFontContext("ws-beta")), localStore), { mode: "px", px: 19 }, "promoted destination inherited quick-shell font");
equal(pruneQuickShellFontOverrides(new Set(["qs-scope-alive"]), localStore), 1, "prune removes vanished quick-shell font overrides");
equal(readTerminalFontOverride(qs2, localStore), null, "vanished quick-shell 2 pruned");

// Persistent local fit-width and fit-height modes round-trip across all buckets,
// differ from the default "both" fit so Reset stays visible, and survive migration.
const fitStore = new MemoryStorage();
const fitSessionStore = new MemoryStorage();
const fitStandalone = terminalFontScope("local:default:$fit");
const fitWs = terminalFontScope("local:default:$fit", workspaceFontContext("ws-fit"));
const fitScratch = terminalFontScope("local:default:$fit", scratchFontContext("scr-fit"));
const fitQs = terminalFontScope("qs-fit-1", quickShellFontContext());
equal(saveTerminalFontOverride(fitStandalone, { mode: "fit-width" }, fitStore), true, "save standalone fit-width");
equal(saveTerminalFontOverride(fitWs, { mode: "fit-height" }, fitStore), true, "save workspace fit-height");
equal(saveTerminalFontOverride(fitScratch, { mode: "fit-width" }, fitSessionStore), true, "save scratch fit-width");
equal(saveTerminalFontOverride(fitQs, { mode: "fit-height" }, fitStore), true, "save quick-shell fit-height");
equal(readTerminalFontOverride(fitStandalone, fitStore), { mode: "fit-width" }, "read standalone fit-width");
equal(readTerminalFontOverride(fitWs, fitStore), { mode: "fit-height" }, "read workspace fit-height");
equal(readTerminalFontOverride(fitScratch, fitSessionStore), { mode: "fit-width" }, "read scratch fit-width");
equal(readTerminalFontOverride(fitQs, fitStore), { mode: "fit-height" }, "read quick-shell fit-height");
equal(resolveTerminalFontMode(null, null), { kind: "fit", fit: "both" }, "default null resolves to fit-both");
equal(resolveTerminalFontMode({ mode: "auto" }, 16), { kind: "fit", fit: "both" }, "auto resolves to fit-both");
equal(resolveTerminalFontMode({ mode: "fit-width" }, null), { kind: "fit", fit: "width" }, "fit-width resolves to width");
equal(resolveTerminalFontMode({ mode: "fit-height" }, 16), { kind: "fit", fit: "height" }, "fit-height resolves to height");
equal(resolveTerminalFont({ mode: "fit-width" }, 16), null, "fit-width numeric resolver returns null");
equal(resolveTerminalFont({ mode: "fit-height" }, 16), null, "fit-height numeric resolver returns null");
equal(terminalFontOverrideDiffersFromDefault({ mode: "fit-width" }, null), true, "fit-width differs from auto default");
equal(terminalFontOverrideDiffersFromDefault({ mode: "fit-height" }, null), true, "fit-height differs from auto default");
equal(terminalFontOverrideDiffersFromDefault({ mode: "fit-width" }, 14), true, "fit-width differs from numeric default");
equal(overrideForTerminalFontFit("both", null), null, "fit-both clears override when default is auto");
equal(overrideForTerminalFontFit("both", 14), { mode: "auto" }, "fit-both stores auto override when default is numeric");
equal(overrideForTerminalFontFit("width", null), { mode: "fit-width" }, "fit-width stores fit-width override");
equal(overrideForTerminalFontFit("height", 14), { mode: "fit-height" }, "fit-height stores fit-height override");
equal(resolvedTerminalFontEqual({ kind: "fit", fit: "width" }, { kind: "fit", fit: "height" }), false, "distinct fit modes not equal");
equal(resolvedTerminalFontEqual({ kind: "fit", fit: "width" }, { kind: "fit", fit: "width" }), true, "identical fit modes equal");
equal(
  migrateTerminalFontContext(
    scratchFontContext("scr-fit"),
    workspaceFontContext("ws-fit-promoted"),
    { sourceStorage: fitSessionStore, targetStorage: fitStore },
  ),
  1,
  "migrate scratch fit-width override to saved workspace",
);
equal(
  readTerminalFontOverride(terminalFontScope("local:default:$fit", workspaceFontContext("ws-fit-promoted")), fitStore),
  { mode: "fit-width" },
  "migrated workspace retains fit-width",
);
equal(
  migrateTerminalFontOverride(fitQs, terminalFontScope("qs-fit-1", workspaceFontContext("ws-fit")), { sourceStorage: fitStore, targetStorage: fitStore }),
  true,
  "migrate quick-shell fit-height override",
);
equal(
  readTerminalFontOverride(terminalFontScope("qs-fit-1", workspaceFontContext("ws-fit")), fitStore),
  { mode: "fit-height" },
  "promoted quick-shell retains fit-height",
);

// Per-view Composer height overrides share the exact 4-bucket storage engine
// with separate keys and stay locked in sync across migrate/clear/prune.
const chLocal = new MemoryStorage();
const chSession = new MemoryStorage();
const chStandalone = terminalFontScope("local:default:$cmp");
const chWsA = terminalFontScope("local:default:$cmp", workspaceFontContext("ws-cmp-a"));
const chWsB = terminalFontScope("local:default:$cmp", workspaceFontContext("ws-cmp-b"));
const chScratch = terminalFontScope("local:default:$cmp", scratchFontContext("scr-cmp"));
const chQs = terminalFontScope("qs-cmp-1", quickShellFontContext());

equal(clampComposerHeightPercent(5, 55), 10, "clamp composer height low");
equal(clampComposerHeightPercent(68, 55), 55, "clamp composer height compact max");
equal(clampComposerHeightPercent(80, 70), 70, "clamp composer height standard max");

equal(saveComposerHeightOverride(chStandalone, { size: "expanded", percent: 45 }, chLocal), true, "save standalone composer height");
equal(saveComposerHeightOverride(chWsA, { size: "expanded", percent: 50 }, chLocal), true, "save wsA composer height");
equal(saveComposerHeightOverride(chScratch, { size: "expanded", percent: 42 }, chSession), true, "save scratch composer height");
equal(saveComposerHeightOverride(chQs, { size: "compact", percent: 22 }, chLocal), true, "save quick-shell composer height");
equal(chLocal.getItem(TERMINAL_COMPOSER_HEIGHT_STORAGE_KEY)?.includes("45"), true, "standalone uses dedicated key");
equal(chLocal.getItem(WORKSPACE_COMPOSER_HEIGHT_STORAGE_KEY)?.includes("50"), true, "workspace uses dedicated key");
equal(chSession.getItem(SCRATCH_COMPOSER_HEIGHT_STORAGE_KEY)?.includes("42"), true, "scratch uses sessionStorage key");
equal(chLocal.getItem(QUICK_SHELL_COMPOSER_HEIGHT_STORAGE_KEY)?.includes("22"), true, "quick-shell uses dedicated key");
equal(chLocal.getItem(TERMINAL_FONT_STORAGE_KEY), null, "composer height never touches font keys");
equal(readComposerHeightOverride(chStandalone, chLocal), { size: "expanded", percent: 45 }, "read standalone composer height");
equal(readComposerHeightOverride(chWsA, chLocal), { size: "expanded", percent: 50 }, "read wsA composer height");
equal(readComposerHeightOverride(chWsB, chLocal), null, "unrelated workspace has no composer height override");

// Context lifecycle helpers automatically migrate, prune, and clear Composer heights alongside fonts.
migrateTerminalFontContext(scratchFontContext("scr-cmp"), workspaceFontContext("ws-cmp-saved"), {
  sourceStorage: chSession,
  targetStorage: chLocal,
});
equal(
  readComposerHeightOverride(terminalFontScope("local:default:$cmp", workspaceFontContext("ws-cmp-saved")), chLocal),
  { size: "expanded", percent: 42 },
  "scratch->saved workspace migration carries composer height",
);
equal(readComposerHeightOverride(chScratch, chSession), null, "migrated scratch composer height removed from source");

migrateTerminalFontOverride(chQs, terminalFontScope("qs-cmp-1", workspaceFontContext("ws-cmp-saved")), {
  sourceStorage: chLocal,
  targetStorage: chLocal,
});
equal(
  readComposerHeightOverride(terminalFontScope("qs-cmp-1", workspaceFontContext("ws-cmp-saved")), chLocal),
  { size: "compact", percent: 22 },
  "promoted quick-shell carries composer height",
);
equal(readComposerHeightOverride(chQs, chLocal), null, "promoted quick-shell clears old composer height");

pruneWorkspaceFontContexts(new Set(["ws-cmp-saved"]), chLocal);
equal(readComposerHeightOverride(chWsA, chLocal), null, "deleted workspace composer height pruned");
equal(
  readComposerHeightOverride(terminalFontScope("local:default:$cmp", workspaceFontContext("ws-cmp-saved")), chLocal),
  { size: "expanded", percent: 42 },
  "kept workspace composer height preserved",
);
clearTerminalFontContext(workspaceFontContext("ws-cmp-saved"), chLocal);
equal(
  readComposerHeightOverride(terminalFontScope("local:default:$cmp", workspaceFontContext("ws-cmp-saved")), chLocal),
  null,
  "cleared workspace removes composer height",
);
equal(readComposerHeightOverride(chStandalone, chLocal), { size: "expanded", percent: 45 }, "standalone composer height untouched by workspace clear");

saveComposerHeightOverride(chQs, { size: "expanded", percent: 38 }, chLocal);
pruneQuickShellFontOverrides(new Set(), chLocal);
equal(readComposerHeightOverride(chQs, chLocal), null, "orphan quick-shell composer height pruned");

// Reboot-resilient stable session keys, one-time legacy incarnation fallback
// migration, and in-place tmux rename migration across all buckets.
const rebootLocal = new MemoryStorage();
const rebootSession = new MemoryStorage();
const stableOld = stableSessionPreferenceKey("local", "default", "worker-old");
const stableNew = stableSessionPreferenceKey("local", "default", "worker-new");
const stableOther = stableSessionPreferenceKey("local", "default", "other");
equal(stableSessionPreferenceKey("", "default", "x"), undefined, "missing realm rejected");
equal(stableSessionPreferenceKey("local", "", "x"), undefined, "missing server rejected");
equal(stableSessionPreferenceKey("local", "default", ""), undefined, "missing name rejected");
equal(stableOld, JSON.stringify(["local", "default", "worker-old"]), "stable key uses logical realm/server/name");

// Legacy incarnation-keyed font + composer height migrate transparently on first read.
const legacyBoot1 = JSON.stringify(["local", "default", "socket_name", "default", "boot-1", "$1", 1000, 111, 222, 333]);
const legacyWsScope = terminalFontScope(legacyBoot1, workspaceFontContext("ws-reboot"));
const stableWsOld = terminalFontScope(stableOld, workspaceFontContext("ws-reboot"));
const stableWsNew = terminalFontScope(stableNew, workspaceFontContext("ws-reboot"));
saveTerminalFontOverride(legacyWsScope, { mode: "px", px: 19 }, rebootLocal);
saveComposerHeightOverride(legacyWsScope, { size: "expanded", percent: 44 }, rebootLocal);

equal(readTerminalFontOverrideWithFallback(stableWsOld, legacyWsScope, rebootLocal), { mode: "px", px: 19 }, "legacy font migrates to stable scope");
equal(readTerminalFontOverride(legacyWsScope, rebootLocal), null, "legacy font cleared after migration");
equal(readComposerHeightOverride(stableWsOld, rebootLocal), { size: "expanded", percent: 44 }, "paired composer height migrated with font");
equal(readComposerHeightOverride(legacyWsScope, rebootLocal), null, "legacy composer height cleared after migration");

// Composer-height-only legacy override (no font override) also migrates on fallback read.
const legacyStandalone = JSON.stringify(["local", "default", "socket_name", "default", "boot-1", "$2", 1000, 111, 222, 444]);
saveComposerHeightOverride(legacyStandalone, { size: "compact", percent: 26 }, rebootLocal);
equal(readComposerHeightOverrideWithFallback(stableOld, legacyStandalone, rebootLocal), { size: "compact", percent: 26 }, "composer-height-only legacy migrates");
equal(readComposerHeightOverride(legacyStandalone, rebootLocal), null, "legacy standalone composer height removed");

// After a simulated reboot (new boot_id / $id), reading via stable key retains the override.
const legacyBoot2 = JSON.stringify(["local", "default", "socket_name", "default", "boot-2", "$99", 1000, 999, 888, 777]);
const legacyWsBoot2 = terminalFontScope(legacyBoot2, workspaceFontContext("ws-reboot"));
equal(readTerminalFontOverrideWithFallback(stableWsOld, legacyWsBoot2, rebootLocal), { mode: "px", px: 19 }, "font survives reboot with new boot_id/session_id");
equal(readComposerHeightOverrideWithFallback(stableWsOld, legacyWsBoot2, rebootLocal), { size: "expanded", percent: 44 }, "composer height survives reboot");

// Saving with a legacyScope explicitly cleans up any unmigrated legacy entry.
const legacyCleanup = JSON.stringify(["local", "default", "socket_name", "default", "boot-1", "$3", 1000, 111, 222, 555]);
saveTerminalFontOverride(legacyCleanup, { mode: "px", px: 11 }, rebootLocal);
saveTerminalFontOverride(stableOther, { mode: "px", px: 16 }, rebootLocal, legacyCleanup);
equal(readTerminalFontOverride(legacyCleanup, rebootLocal), null, "save clears legacy scope");
equal(readTerminalFontOverride(stableOther, rebootLocal), { mode: "px", px: 16 }, "save writes stable scope");

// Renaming a tmux session migrates font & composer height across standalone, workspaces, and scratch.
saveTerminalFontOverride(stableOld, { mode: "px", px: 17 }, rebootLocal);
const scratchOld = terminalFontScope(stableOld, scratchFontContext("scr-r1"));
const scratchNew = terminalFontScope(stableNew, scratchFontContext("scr-r1"));
saveTerminalFontOverride(scratchOld, { mode: "fit-width" }, rebootSession);
saveComposerHeightOverride(scratchOld, { size: "expanded", percent: 36 }, rebootSession);

const migratedCount = migrateRenamedSessionFontOverrides("local", "default", "worker-old", "worker-new", {
  localStorage: rebootLocal,
  sessionStorage: rebootSession,
});
equal(migratedCount, 3, "migrated standalone + workspace + scratch font overrides");
equal(readTerminalFontOverride(stableOld, rebootLocal), null, "old standalone font removed");
equal(readTerminalFontOverride(stableNew, rebootLocal), { mode: "px", px: 17 }, "new standalone font migrated");
equal(readComposerHeightOverride(stableNew, rebootLocal), { size: "compact", percent: 26 }, "new standalone composer height migrated");
equal(readTerminalFontOverride(stableWsOld, rebootLocal), null, "old workspace font removed");
equal(readTerminalFontOverride(stableWsNew, rebootLocal), { mode: "px", px: 19 }, "new workspace font migrated");
equal(readComposerHeightOverride(stableWsNew, rebootLocal), { size: "expanded", percent: 44 }, "new workspace composer height migrated");
equal(readTerminalFontOverride(scratchOld, rebootSession), null, "old scratch font removed");
equal(readTerminalFontOverride(scratchNew, rebootSession), { mode: "fit-width" }, "new scratch font migrated");
equal(readComposerHeightOverride(scratchNew, rebootSession), { size: "expanded", percent: 36 }, "new scratch composer height migrated");
equal(readTerminalFontOverride(stableOther, rebootLocal), { mode: "px", px: 16 }, "unrelated session untouched by rename");

// Dead-session stale settings under target name must NEVER win over live session on rename or Keep.
const deadTarget = stableSessionPreferenceKey("local", "default", "reused-name")!;
const liveSource = stableSessionPreferenceKey("local", "default", "live-source")!;
saveTerminalFontOverride(deadTarget, { mode: "px", px: 22 }, rebootLocal);
saveTerminalFontOverride(liveSource, { mode: "px", px: 11 }, rebootLocal);
migrateRenamedSessionFontOverrides("local", "default", "live-source", "reused-name", { localStorage: rebootLocal, sessionStorage: rebootSession });
equal(readTerminalFontOverride(deadTarget, rebootLocal), { mode: "px", px: 11 }, "live session zoom beats stale dead-session zoom on rename");
// When the live session has default zoom (no override), renaming clears any dead-session zoom on the target name.
const defaultSource = stableSessionPreferenceKey("local", "default", "default-source")!;
equal(readTerminalFontOverride(defaultSource, rebootLocal), null, "source has default zoom");
migrateRenamedSessionFontOverrides("local", "default", "default-source", "reused-name", { localStorage: rebootLocal, sessionStorage: rebootSession });
equal(readTerminalFontOverride(deadTarget, rebootLocal), null, "renaming default-zoom session clears stale dead-session zoom");
// Keep promotion with overwrite: true also overwrites or clears dead-session zoom.
saveTerminalFontOverride(deadTarget, { mode: "px", px: 23 }, rebootLocal);
const qsDeadCheck = terminalFontScope("qs-keep-default", quickShellFontContext());
migrateTerminalFontOverride(qsDeadCheck, deadTarget, { sourceStorage: rebootLocal, targetStorage: rebootLocal, overwrite: true });
equal(readTerminalFontOverride(deadTarget, rebootLocal), null, "Keep overwrite clears stale dead-session zoom when Quick Shell had default");

// Cross-tab idempotency: once Tab 1 migrated live-source -> reused-name (11px),
// Tab 2 observing the rename passively (clearTargetIfSourceMissing: false) MUST NOT erase 11px!
saveTerminalFontOverride(deadTarget, { mode: "px", px: 11 }, rebootLocal);
saveComposerHeightOverride(deadTarget, { size: "expanded", percent: 48 }, rebootLocal);
migrateRenamedSessionFontOverrides("local", "default", "already-moved-source", "reused-name", {
  localStorage: rebootLocal,
  sessionStorage: rebootSession,
  clearTargetIfSourceMissing: false,
});
equal(readTerminalFontOverride(deadTarget, rebootLocal), { mode: "px", px: 11 }, "passive second-tab observation preserves migrated font");
equal(readComposerHeightOverride(deadTarget, rebootLocal), { size: "expanded", percent: 48 }, "passive second-tab observation preserves migrated composer height");

console.log("terminal font preferences unit tests: PASS");
