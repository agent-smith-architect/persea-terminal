export const TERMINAL_FONT_STORAGE_KEY = "persea-terminal.font.sessions.v1";
export const WORKSPACE_FONT_STORAGE_KEY = "persea-terminal.font.workspaces.v1";
export const SCRATCH_FONT_STORAGE_KEY = "persea-terminal.font.scratch.v1";
export const QUICK_SHELL_FONT_STORAGE_KEY = "persea-terminal.font.quickshell.v1";
export const MIN_TERMINAL_FONT_PX = 9;
export const MAX_TERMINAL_FONT_PX = 24;
export const MAX_TERMINAL_FONT_OVERRIDES = 128;
export const MAX_WORKSPACE_FONT_OVERRIDES = 256;
export const MAX_SCRATCH_FONT_OVERRIDES = 64;
export const MAX_QUICK_SHELL_FONT_OVERRIDES = 64;
export const EPHEMERAL_WORKSPACE_FONT_CONTEXT = "ephemeral";
export const QUICK_SHELL_FONT_CONTEXT = "quickshell";

const CONTEXT_SCOPE_PREFIX = "@ctx:";
const CONTEXT_SCOPE_SEPARATOR = "::";
const WORKSPACE_CONTEXT_PREFIX = "ws:";
const SCRATCH_CONTEXT_PREFIX = "scratch:";
const EPHEMERAL_CONTEXT_PREFIX = "ephemeral:";

export type TerminalFontFit = "both" | "width" | "height";

export type TerminalFontOverride =
  | Readonly<{ mode: "auto" }>
  | Readonly<{ mode: "fit-width" }>
  | Readonly<{ mode: "fit-height" }>
  | Readonly<{ mode: "px"; px: number }>;

export type ResolvedTerminalFont =
  | Readonly<{ kind: "fit"; fit: TerminalFontFit }>
  | Readonly<{ kind: "px"; px: number }>;

type StorageLike = Pick<Storage, "getItem" | "setItem">;
type StoredFontValue = "auto" | "fit-width" | "fit-height" | number;
type StoredEntry = readonly [scope: string, value: StoredFontValue];

type StorageBucket = Readonly<{
  key: string;
  maxEntries: number;
  kind: "local" | "session";
}>;

const STANDALONE_BUCKET: StorageBucket = Object.freeze({
  key: TERMINAL_FONT_STORAGE_KEY,
  maxEntries: MAX_TERMINAL_FONT_OVERRIDES,
  kind: "local",
});

const WORKSPACE_BUCKET: StorageBucket = Object.freeze({
  key: WORKSPACE_FONT_STORAGE_KEY,
  maxEntries: MAX_WORKSPACE_FONT_OVERRIDES,
  kind: "local",
});

const SCRATCH_BUCKET: StorageBucket = Object.freeze({
  key: SCRATCH_FONT_STORAGE_KEY,
  maxEntries: MAX_SCRATCH_FONT_OVERRIDES,
  kind: "session",
});

const QUICK_SHELL_BUCKET: StorageBucket = Object.freeze({
  key: QUICK_SHELL_FONT_STORAGE_KEY,
  maxEntries: MAX_QUICK_SHELL_FONT_OVERRIDES,
  kind: "local",
});

function validScope(scope: unknown): scope is string {
  return typeof scope === "string" && scope.length > 0 && scope.length <= 4096;
}

function validContext(context: unknown): context is string {
  return typeof context === "string" && context.length > 0 && context.length <= 512;
}

function contextPrefix(context: string): string {
  return `${CONTEXT_SCOPE_PREFIX}${encodeURIComponent(context)}${CONTEXT_SCOPE_SEPARATOR}`;
}

function parseScopeContext(scope: string): string | undefined {
  if (!scope.startsWith(CONTEXT_SCOPE_PREFIX)) return undefined;
  const sepIndex = scope.indexOf(CONTEXT_SCOPE_SEPARATOR, CONTEXT_SCOPE_PREFIX.length);
  if (sepIndex <= CONTEXT_SCOPE_PREFIX.length) return undefined;
  try {
    return decodeURIComponent(scope.slice(CONTEXT_SCOPE_PREFIX.length, sepIndex));
  } catch {
    return undefined;
  }
}

function isTabEphemeralContext(context: string): boolean {
  return context.startsWith(SCRATCH_CONTEXT_PREFIX)
    || context === EPHEMERAL_WORKSPACE_FONT_CONTEXT
    || context.startsWith(EPHEMERAL_CONTEXT_PREFIX);
}

function bucketForContext(context: string | undefined): StorageBucket {
  if (context === undefined) return STANDALONE_BUCKET;
  if (context === QUICK_SHELL_FONT_CONTEXT) return QUICK_SHELL_BUCKET;
  return isTabEphemeralContext(context) ? SCRATCH_BUCKET : WORKSPACE_BUCKET;
}

function bucketForScope(scope: string): StorageBucket {
  return bucketForContext(parseScopeContext(scope));
}

export function workspaceFontContext(workspaceId: string): string {
  return `${WORKSPACE_CONTEXT_PREFIX}${workspaceId}`;
}

export function scratchFontContext(scratchId: string): string {
  return `${SCRATCH_CONTEXT_PREFIX}${scratchId}`;
}

export function quickShellFontContext(): string {
  return QUICK_SHELL_FONT_CONTEXT;
}

export function ephemeralFontContext(name?: string): string {
  const trimmed = name?.trim() ?? "";
  return trimmed.length > 0 ? `${EPHEMERAL_CONTEXT_PREFIX}${trimmed.slice(0, 128)}` : EPHEMERAL_WORKSPACE_FONT_CONTEXT;
}

/**
 * Builds the device-local font-override storage key for a terminal session.
 * Standalone terminals use the bare session scope (rejecting any crafted bare
 * scope carrying the internal `@ctx:` prefix); workspace panes namespace the
 * session under their workspace or scratch context so resizing a pane inside a
 * workspace never affects standalone views or other workspaces.
 *
 * Fails closed (`undefined`) when a non-empty context is supplied but invalid.
 */
export function terminalFontScope(
  sessionScope: string | null | undefined,
  context?: string | null,
): string | undefined {
  if (!validScope(sessionScope)) return undefined;
  if (context === undefined || context === null || context === "") {
    if (sessionScope.startsWith(CONTEXT_SCOPE_PREFIX)) return undefined;
    return sessionScope;
  }
  if (!validContext(context)) return undefined;
  const scoped = `${contextPrefix(context)}${sessionScope}`;
  return validScope(scoped) ? scoped : undefined;
}

export function clampTerminalFontPx(value: number): number {
  return Math.max(MIN_TERMINAL_FONT_PX, Math.min(MAX_TERMINAL_FONT_PX, Math.round(value)));
}

function validStoredValue(value: unknown): StoredFontValue | undefined {
  if (value === "auto" || value === "fit-width" || value === "fit-height") return value;
  if (typeof value === "number" && Number.isInteger(value) && value >= MIN_TERMINAL_FONT_PX && value <= MAX_TERMINAL_FONT_PX) {
    return value;
  }
  return undefined;
}

function resolveStorage(kind: "local" | "session", storage?: StorageLike | null): StorageLike | undefined {
  if (storage === null) return undefined;
  if (storage !== undefined) return storage;
  try {
    if (typeof window === "undefined") return undefined;
    return kind === "session" ? window.sessionStorage : window.localStorage;
  } catch {
    return undefined;
  }
}

function readBucketEntries(bucket: StorageBucket, storage?: StorageLike | null): StoredEntry[] {
  const store = resolveStorage(bucket.kind, storage);
  if (!store) return [];
  try {
    const raw: unknown = JSON.parse(store.getItem(bucket.key) ?? "[]");
    if (!Array.isArray(raw)) return [];
    return raw.slice(-bucket.maxEntries).flatMap((entry: unknown): StoredEntry[] => {
      if (!Array.isArray(entry) || entry.length !== 2 || !validScope(entry[0])) return [];
      const parsed = validStoredValue(entry[1]);
      return parsed === undefined ? [] : [[entry[0], parsed]];
    });
  } catch {
    return [];
  }
}

function writeBucketEntries(
  bucket: StorageBucket,
  entries: readonly StoredEntry[],
  storage?: StorageLike | null,
): boolean {
  const store = resolveStorage(bucket.kind, storage);
  if (!store) return false;
  try {
    store.setItem(bucket.key, JSON.stringify(entries.slice(-bucket.maxEntries)));
    return true;
  } catch {
    return false;
  }
}

export function readTerminalFontOverride(
  scope: string | null | undefined,
  storage?: StorageLike | null,
): TerminalFontOverride | null {
  if (!validScope(scope)) return null;
  const bucket = bucketForScope(scope);
  const hit = readBucketEntries(bucket, storage).reverse().find((entry) => entry[0] === scope);
  if (!hit) return null;
  const value = hit[1];
  if (value === "auto" || value === "fit-width" || value === "fit-height") {
    return Object.freeze({ mode: value });
  }
  return Object.freeze({ mode: "px", px: value });
}

export function saveTerminalFontOverride(
  scope: string | null | undefined,
  override: TerminalFontOverride | null,
  storage?: StorageLike | null,
): boolean {
  if (!validScope(scope)) return false;
  const bucket = bucketForScope(scope);
  const store = resolveStorage(bucket.kind, storage);
  if (!store) return false;
  const entries = readBucketEntries(bucket, store).filter((entry) => entry[0] !== scope);
  if (override !== null) {
    const wire: StoredFontValue = override.mode === "px" ? clampTerminalFontPx(override.px) : override.mode;
    entries.push([scope, wire]);
  }
  return writeBucketEntries(bucket, entries, store);
}

/**
 * Moves per-pane font overrides from one workspace context to another (for
 * example promoting a tab-scoped scratch workspace in sessionStorage into a
 * durable saved workspace in localStorage). Migrated entries append at the
 * newest LRU end and never overwrite pre-existing destination overrides.
 */
export function migrateTerminalFontContext(
  fromContext: string | null | undefined,
  toContext: string | null | undefined,
  options?: Readonly<{
    sourceStorage?: StorageLike | null;
    targetStorage?: StorageLike | null;
  }>,
): number {
  if (!validContext(fromContext) || !validContext(toContext) || fromContext === toContext) return 0;
  const sourceBucket = bucketForContext(fromContext);
  const targetBucket = bucketForContext(toContext);
  const sourceStore = resolveStorage(sourceBucket.kind, options?.sourceStorage);
  const targetStore = resolveStorage(targetBucket.kind, options?.targetStorage);
  if (!sourceStore || !targetStore) return 0;

  const fromPref = contextPrefix(fromContext);
  const toPref = contextPrefix(toContext);
  const sourceEntries = readBucketEntries(sourceBucket, sourceStore);
  const moving = sourceEntries.filter(([scope]) => scope.startsWith(fromPref));
  if (moving.length === 0) return 0;

  const sameBucket = sourceBucket.key === targetBucket.key && sourceStore === targetStore;
  const remainingSource = sourceEntries.filter(([scope]) => !scope.startsWith(fromPref));
  const baseTarget = sameBucket ? remainingSource : readBucketEntries(targetBucket, targetStore);
  const existingTargets = new Set(baseTarget.filter(([scope]) => scope.startsWith(toPref)).map(([scope]) => scope));
  const nextTarget: StoredEntry[] = [...baseTarget];
  let migrated = 0;

  for (const [scope, value] of moving) {
    const sessionPart = scope.slice(fromPref.length);
    const targetScope = `${toPref}${sessionPart}`;
    if (validScope(sessionPart) && validScope(targetScope) && !existingTargets.has(targetScope)) {
      nextTarget.push([targetScope, value]);
      existingTargets.add(targetScope);
      migrated += 1;
    }
  }

  if (sameBucket) {
    return writeBucketEntries(targetBucket, nextTarget, targetStore) ? migrated : 0;
  }
  if (!writeBucketEntries(targetBucket, nextTarget, targetStore)) return 0;
  writeBucketEntries(sourceBucket, remainingSource, sourceStore);
  return migrated;
}

/**
 * Removes all device-local font overrides belonging to one workspace or
 * scratch context, leaving standalone and all other workspaces intact.
 */
export function clearTerminalFontContext(
  context: string | null | undefined,
  storage?: StorageLike | null,
): number {
  if (!validContext(context)) return 0;
  const bucket = bucketForContext(context);
  const store = resolveStorage(bucket.kind, storage);
  if (!store) return 0;
  const pref = contextPrefix(context);
  const entries = readBucketEntries(bucket, store);
  const remaining = entries.filter(([scope]) => !scope.startsWith(pref));
  const removed = entries.length - remaining.length;
  if (removed === 0) return 0;
  return writeBucketEntries(bucket, remaining, store) ? removed : 0;
}

/**
 * Sweeps orphaned `ws:<id>` font overrides whose workspace ID is no longer in
 * the server's authoritative workspace list (including workspaces deleted on
 * another device or via API).
 */
export function pruneWorkspaceFontContexts(
  knownWorkspaceIds: ReadonlySet<string>,
  storage?: StorageLike | null,
): number {
  const store = resolveStorage(WORKSPACE_BUCKET.kind, storage);
  if (!store) return 0;
  const entries = readBucketEntries(WORKSPACE_BUCKET, store);
  if (entries.length === 0) return 0;
  const remaining = entries.filter(([scope]) => {
    const context = parseScopeContext(scope);
    if (!context || !context.startsWith(WORKSPACE_CONTEXT_PREFIX)) return true;
    const workspaceId = context.slice(WORKSPACE_CONTEXT_PREFIX.length);
    return knownWorkspaceIds.has(workspaceId);
  });
  const removed = entries.length - remaining.length;
  if (removed === 0) return 0;
  return writeBucketEntries(WORKSPACE_BUCKET, remaining, store) ? removed : 0;
}

/**
 * Moves a single per-shell font override from one scope key to another (e.g.
 * promoting an ephemeral Quick Shell into a regular standalone or workspace
 * session). Leaves existing destination overrides intact and removes the source
 * override once copied.
 */
export function migrateTerminalFontOverride(
  fromScope: string | null | undefined,
  toScope: string | null | undefined,
  options?: Readonly<{
    sourceStorage?: StorageLike | null;
    targetStorage?: StorageLike | null;
  }>,
): boolean {
  if (!validScope(fromScope) || !validScope(toScope) || fromScope === toScope) return false;
  const existing = readTerminalFontOverride(fromScope, options?.sourceStorage);
  if (!existing) return false;
  if (readTerminalFontOverride(toScope, options?.targetStorage) === null) {
    if (!saveTerminalFontOverride(toScope, existing, options?.targetStorage)) return false;
  }
  saveTerminalFontOverride(fromScope, null, options?.sourceStorage);
  return true;
}

/**
 * Sweeps orphaned Quick Shell font overrides whose ephemeral draftScope is no
 * longer present on any healthy server.
 */
export function pruneQuickShellFontOverrides(
  knownDraftScopes: ReadonlySet<string>,
  storage?: StorageLike | null,
): number {
  const store = resolveStorage(QUICK_SHELL_BUCKET.kind, storage);
  if (!store) return 0;
  const entries = readBucketEntries(QUICK_SHELL_BUCKET, store);
  if (entries.length === 0) return 0;
  const pref = contextPrefix(QUICK_SHELL_FONT_CONTEXT);
  const remaining = entries.filter(([scope]) => {
    if (!scope.startsWith(pref)) return true;
    return knownDraftScopes.has(scope.slice(pref.length));
  });
  const removed = entries.length - remaining.length;
  if (removed === 0) return 0;
  return writeBucketEntries(QUICK_SHELL_BUCKET, remaining, store) ? removed : 0;
}

export function overrideForTerminalFontFit(
  fit: TerminalFontFit,
  defaultFont: number | null,
): TerminalFontOverride | null {
  if (fit === "width") return Object.freeze({ mode: "fit-width" });
  if (fit === "height") return Object.freeze({ mode: "fit-height" });
  return defaultFont === null ? null : Object.freeze({ mode: "auto" });
}

export function resolveTerminalFontMode(
  override: TerminalFontOverride | null,
  defaultFont: number | null,
): ResolvedTerminalFont {
  if (override !== null) {
    if (override.mode === "auto") return Object.freeze({ kind: "fit", fit: "both" });
    if (override.mode === "fit-width") return Object.freeze({ kind: "fit", fit: "width" });
    if (override.mode === "fit-height") return Object.freeze({ kind: "fit", fit: "height" });
    return Object.freeze({ kind: "px", px: clampTerminalFontPx(override.px) });
  }
  if (defaultFont === null) return Object.freeze({ kind: "fit", fit: "both" });
  return Object.freeze({ kind: "px", px: clampTerminalFontPx(defaultFont) });
}

export function resolvedTerminalFontEqual(
  left: ResolvedTerminalFont,
  right: ResolvedTerminalFont,
): boolean {
  if (left.kind !== right.kind) return false;
  return left.kind === "fit" && right.kind === "fit"
    ? left.fit === right.fit
    : left.kind === "px" && right.kind === "px" && left.px === right.px;
}

export function resolveTerminalFont(
  override: TerminalFontOverride | null,
  defaultFont: number | null,
): number | null {
  const resolved = resolveTerminalFontMode(override, defaultFont);
  return resolved.kind === "px" ? resolved.px : null;
}

export function terminalFontOverrideDiffersFromDefault(
  override: TerminalFontOverride | null,
  defaultFont: number | null,
): boolean {
  if (override === null) return false;
  return !resolvedTerminalFontEqual(
    resolveTerminalFontMode(override, defaultFont),
    resolveTerminalFontMode(null, defaultFont),
  );
}
