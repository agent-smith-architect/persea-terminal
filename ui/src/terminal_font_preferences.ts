export const TERMINAL_FONT_STORAGE_KEY = "persea-terminal.font.sessions.v1";
export const WORKSPACE_FONT_STORAGE_KEY = "persea-terminal.font.workspaces.v1";
export const SCRATCH_FONT_STORAGE_KEY = "persea-terminal.font.scratch.v1";
export const QUICK_SHELL_FONT_STORAGE_KEY = "persea-terminal.font.quickshell.v1";
export const TERMINAL_COMPOSER_HEIGHT_STORAGE_KEY = "persea-terminal.composer-height.sessions.v1";
export const WORKSPACE_COMPOSER_HEIGHT_STORAGE_KEY = "persea-terminal.composer-height.workspaces.v1";
export const SCRATCH_COMPOSER_HEIGHT_STORAGE_KEY = "persea-terminal.composer-height.scratch.v1";
export const QUICK_SHELL_COMPOSER_HEIGHT_STORAGE_KEY = "persea-terminal.composer-height.quickshell.v1";
export const MIN_TERMINAL_FONT_PX = 9;
export const MAX_TERMINAL_FONT_PX = 24;
export const MIN_COMPOSER_HEIGHT_PERCENT = 10;
export const MAX_COMPOSER_HEIGHT_PERCENT = 70;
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

export type ComposerHeightSize = "compact" | "expanded";

export type ComposerHeightOverride = Readonly<{
  size: ComposerHeightSize;
  percent: number;
}>;

type StorageLike = Pick<Storage, "getItem" | "setItem">;
type StoredFontValue = "auto" | "fit-width" | "fit-height" | number;
type StoredComposerHeightValue = Readonly<{ size: ComposerHeightSize; percent: number }>;

type StorageBucket = Readonly<{
  key: string;
  maxEntries: number;
  kind: "local" | "session";
}>;

type BucketSet = Readonly<{
  standalone: StorageBucket;
  workspace: StorageBucket;
  scratch: StorageBucket;
  quickShell: StorageBucket;
}>;

const FONT_BUCKETS: BucketSet = Object.freeze({
  standalone: Object.freeze({
    key: TERMINAL_FONT_STORAGE_KEY,
    maxEntries: MAX_TERMINAL_FONT_OVERRIDES,
    kind: "local",
  }),
  workspace: Object.freeze({
    key: WORKSPACE_FONT_STORAGE_KEY,
    maxEntries: MAX_WORKSPACE_FONT_OVERRIDES,
    kind: "local",
  }),
  scratch: Object.freeze({
    key: SCRATCH_FONT_STORAGE_KEY,
    maxEntries: MAX_SCRATCH_FONT_OVERRIDES,
    kind: "session",
  }),
  quickShell: Object.freeze({
    key: QUICK_SHELL_FONT_STORAGE_KEY,
    maxEntries: MAX_QUICK_SHELL_FONT_OVERRIDES,
    kind: "local",
  }),
});

const COMPOSER_HEIGHT_BUCKETS: BucketSet = Object.freeze({
  standalone: Object.freeze({
    key: TERMINAL_COMPOSER_HEIGHT_STORAGE_KEY,
    maxEntries: MAX_TERMINAL_FONT_OVERRIDES,
    kind: "local",
  }),
  workspace: Object.freeze({
    key: WORKSPACE_COMPOSER_HEIGHT_STORAGE_KEY,
    maxEntries: MAX_WORKSPACE_FONT_OVERRIDES,
    kind: "local",
  }),
  scratch: Object.freeze({
    key: SCRATCH_COMPOSER_HEIGHT_STORAGE_KEY,
    maxEntries: MAX_SCRATCH_FONT_OVERRIDES,
    kind: "session",
  }),
  quickShell: Object.freeze({
    key: QUICK_SHELL_COMPOSER_HEIGHT_STORAGE_KEY,
    maxEntries: MAX_QUICK_SHELL_FONT_OVERRIDES,
    kind: "local",
  }),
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

function bucketForContext(buckets: BucketSet, context: string | undefined): StorageBucket {
  if (context === undefined) return buckets.standalone;
  if (context === QUICK_SHELL_FONT_CONTEXT) return buckets.quickShell;
  return isTabEphemeralContext(context) ? buckets.scratch : buckets.workspace;
}

function bucketForScope(buckets: BucketSet, scope: string): StorageBucket {
  return bucketForContext(buckets, parseScopeContext(scope));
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
 * Stable per-session key across host reboots and tmux server restarts for
 * ordinary (non-ephemeral) sessions: keyed by logical `{realm, server, name}`
 * rather than a volatile incarnation tuple (`boot_id`, `server_pid`, `$id`).
 */
export function stableSessionPreferenceKey(
  realm: string | null | undefined,
  server: string | null | undefined,
  name: string | null | undefined,
): string | undefined {
  if (!realm || !server || !name) return undefined;
  const key = JSON.stringify([realm, server, name]);
  return validScope(key) ? key : undefined;
}

/**
 * Builds the device-local per-view override storage key for a terminal session.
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

export function clampComposerHeightPercent(value: number, maxPercent = MAX_COMPOSER_HEIGHT_PERCENT): number {
  const hi = Math.max(MIN_COMPOSER_HEIGHT_PERCENT, Math.min(MAX_COMPOSER_HEIGHT_PERCENT, Math.round(maxPercent)));
  return Math.max(MIN_COMPOSER_HEIGHT_PERCENT, Math.min(hi, Math.round(value)));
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

type ScopedOverrideStore<TValue, TWire> = Readonly<{
  read: (scope: string | null | undefined, storage?: StorageLike | null) => TValue | null;
  save: (scope: string | null | undefined, override: TValue | null, storage?: StorageLike | null) => boolean;
  migrateContext: (
    fromContext: string | null | undefined,
    toContext: string | null | undefined,
    options?: Readonly<{ sourceStorage?: StorageLike | null; targetStorage?: StorageLike | null }>,
  ) => number;
  clearContext: (context: string | null | undefined, storage?: StorageLike | null) => number;
  pruneWorkspaces: (knownWorkspaceIds: ReadonlySet<string>, storage?: StorageLike | null) => number;
  migrateScope: (
    fromScope: string | null | undefined,
    toScope: string | null | undefined,
    options?: Readonly<{ sourceStorage?: StorageLike | null; targetStorage?: StorageLike | null; overwrite?: boolean }>,
  ) => boolean;
  renameSession: (
    fromSessionKey: string | null | undefined,
    toSessionKey: string | null | undefined,
    options?: Readonly<{
      localStorage?: StorageLike | null;
      sessionStorage?: StorageLike | null;
      clearTargetIfSourceMissing?: boolean;
    }>,
  ) => number;
  pruneQuickShells: (knownDraftScopes: ReadonlySet<string>, storage?: StorageLike | null) => number;
}>;

function createScopedOverrideStore<TValue, TWire>(
  buckets: BucketSet,
  parseWire: (value: unknown) => TWire | undefined,
  fromWire: (wire: TWire) => TValue,
  toWire: (value: TValue) => TWire,
): ScopedOverrideStore<TValue, TWire> {
  type StoredEntry = readonly [scope: string, value: TWire];

  const readBucketEntries = (bucket: StorageBucket, storage?: StorageLike | null): StoredEntry[] => {
    const store = resolveStorage(bucket.kind, storage);
    if (!store) return [];
    try {
      const raw: unknown = JSON.parse(store.getItem(bucket.key) ?? "[]");
      if (!Array.isArray(raw)) return [];
      return raw.slice(-bucket.maxEntries).flatMap((entry: unknown): StoredEntry[] => {
        if (!Array.isArray(entry) || entry.length !== 2 || !validScope(entry[0])) return [];
        const parsed = parseWire(entry[1]);
        return parsed === undefined ? [] : [[entry[0], parsed]];
      });
    } catch {
      return [];
    }
  };

  const writeBucketEntries = (
    bucket: StorageBucket,
    entries: readonly StoredEntry[],
    storage?: StorageLike | null,
  ): boolean => {
    const store = resolveStorage(bucket.kind, storage);
    if (!store) return false;
    try {
      store.setItem(bucket.key, JSON.stringify(entries.slice(-bucket.maxEntries)));
      return true;
    } catch {
      return false;
    }
  };

  const read = (scope: string | null | undefined, storage?: StorageLike | null): TValue | null => {
    if (!validScope(scope)) return null;
    const bucket = bucketForScope(buckets, scope);
    const hit = readBucketEntries(bucket, storage).reverse().find((entry) => entry[0] === scope);
    return hit ? fromWire(hit[1]) : null;
  };

  const save = (
    scope: string | null | undefined,
    override: TValue | null,
    storage?: StorageLike | null,
  ): boolean => {
    if (!validScope(scope)) return false;
    const bucket = bucketForScope(buckets, scope);
    const store = resolveStorage(bucket.kind, storage);
    if (!store) return false;
    const entries = readBucketEntries(bucket, store).filter((entry) => entry[0] !== scope);
    if (override !== null) {
      entries.push([scope, toWire(override)]);
    }
    return writeBucketEntries(bucket, entries, store);
  };

  const migrateContext = (
    fromContext: string | null | undefined,
    toContext: string | null | undefined,
    options?: Readonly<{ sourceStorage?: StorageLike | null; targetStorage?: StorageLike | null }>,
  ): number => {
    if (!validContext(fromContext) || !validContext(toContext) || fromContext === toContext) return 0;
    const sourceBucket = bucketForContext(buckets, fromContext);
    const targetBucket = bucketForContext(buckets, toContext);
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
  };

  const clearContext = (context: string | null | undefined, storage?: StorageLike | null): number => {
    if (!validContext(context)) return 0;
    const bucket = bucketForContext(buckets, context);
    const store = resolveStorage(bucket.kind, storage);
    if (!store) return 0;
    const pref = contextPrefix(context);
    const entries = readBucketEntries(bucket, store);
    const remaining = entries.filter(([scope]) => !scope.startsWith(pref));
    const removed = entries.length - remaining.length;
    if (removed === 0) return 0;
    return writeBucketEntries(bucket, remaining, store) ? removed : 0;
  };

  const pruneWorkspaces = (knownWorkspaceIds: ReadonlySet<string>, storage?: StorageLike | null): number => {
    const store = resolveStorage(buckets.workspace.kind, storage);
    if (!store) return 0;
    const entries = readBucketEntries(buckets.workspace, store);
    if (entries.length === 0) return 0;
    const remaining = entries.filter(([scope]) => {
      const context = parseScopeContext(scope);
      if (!context || !context.startsWith(WORKSPACE_CONTEXT_PREFIX)) return true;
      const workspaceId = context.slice(WORKSPACE_CONTEXT_PREFIX.length);
      return knownWorkspaceIds.has(workspaceId);
    });
    const removed = entries.length - remaining.length;
    if (removed === 0) return 0;
    return writeBucketEntries(buckets.workspace, remaining, store) ? removed : 0;
  };

  const migrateScope = (
    fromScope: string | null | undefined,
    toScope: string | null | undefined,
    options?: Readonly<{ sourceStorage?: StorageLike | null; targetStorage?: StorageLike | null; overwrite?: boolean }>,
  ): boolean => {
    if (!validScope(fromScope) || !validScope(toScope) || fromScope === toScope) return false;
    const existing = read(fromScope, options?.sourceStorage);
    if (!existing) {
      if (options?.overwrite && read(toScope, options?.targetStorage) !== null) {
        save(toScope, null, options?.targetStorage);
        return true;
      }
      return false;
    }
    if (options?.overwrite || read(toScope, options?.targetStorage) === null) {
      if (!save(toScope, existing, options?.targetStorage)) return false;
    }
    save(fromScope, null, options?.sourceStorage);
    return true;
  };

  const renameSession = (
    fromSessionKey: string | null | undefined,
    toSessionKey: string | null | undefined,
    options?: Readonly<{
      localStorage?: StorageLike | null;
      sessionStorage?: StorageLike | null;
      clearTargetIfSourceMissing?: boolean;
    }>,
  ): number => {
    if (!validScope(fromSessionKey) || !validScope(toSessionKey) || fromSessionKey === toSessionKey) return 0;
    const clearMissing = options?.clearTargetIfSourceMissing !== false;
    let moved = 0;
    const extractSessionKey = (scope: string, contextual: boolean): Readonly<{ prefix: string; sessionKey: string }> | undefined => {
      if (!contextual) return Object.freeze({ prefix: "", sessionKey: scope });
      if (!scope.startsWith(CONTEXT_SCOPE_PREFIX)) return undefined;
      const sepIndex = scope.indexOf(CONTEXT_SCOPE_SEPARATOR, CONTEXT_SCOPE_PREFIX.length);
      if (sepIndex <= CONTEXT_SCOPE_PREFIX.length) return undefined;
      return Object.freeze({
        prefix: scope.slice(0, sepIndex + CONTEXT_SCOPE_SEPARATOR.length),
        sessionKey: scope.slice(sepIndex + CONTEXT_SCOPE_SEPARATOR.length),
      });
    };
    const renameInBucket = (bucket: StorageBucket, storage?: StorageLike | null, contextual = true): void => {
      const store = resolveStorage(bucket.kind, storage);
      if (!store) return;
      const entries = readBucketEntries(bucket, store);
      if (entries.length === 0) return;
      // Track which prefixes actually have a source entry so passive cross-tab
      // observations (clearMissing=false) never delete settings already migrated by Tab 1.
      const sourcePrefixes = new Set<string>();
      for (const [scope] of entries) {
        const parts = extractSessionKey(scope, contextual);
        if (parts && parts.sessionKey === fromSessionKey) sourcePrefixes.add(parts.prefix);
      }
      let changed = false;
      const next: StoredEntry[] = [];
      for (const [scope, value] of entries) {
        const parts = extractSessionKey(scope, contextual);
        if (!parts) {
          next.push([scope, value]);
          continue;
        }
        if (parts.sessionKey === toSessionKey) {
          if (clearMissing || sourcePrefixes.has(parts.prefix)) {
            changed = true;
            continue;
          }
          next.push([scope, value]);
          continue;
        }
        if (parts.sessionKey === fromSessionKey) {
          const candidate = `${parts.prefix}${toSessionKey}`;
          if (validScope(candidate)) {
            changed = true;
            next.push([candidate, value]);
            moved += 1;
            continue;
          }
        }
        next.push([scope, value]);
      }
      if (changed) writeBucketEntries(bucket, next, store);
    };
    renameInBucket(buckets.standalone, options?.localStorage, false);
    renameInBucket(buckets.workspace, options?.localStorage, true);
    renameInBucket(buckets.scratch, options?.sessionStorage, true);
    return moved;
  };

  const pruneQuickShells = (knownDraftScopes: ReadonlySet<string>, storage?: StorageLike | null): number => {
    const store = resolveStorage(buckets.quickShell.kind, storage);
    if (!store) return 0;
    const entries = readBucketEntries(buckets.quickShell, store);
    if (entries.length === 0) return 0;
    const pref = contextPrefix(QUICK_SHELL_FONT_CONTEXT);
    const remaining = entries.filter(([scope]) => {
      if (!scope.startsWith(pref)) return true;
      return knownDraftScopes.has(scope.slice(pref.length));
    });
    const removed = entries.length - remaining.length;
    if (removed === 0) return 0;
    return writeBucketEntries(buckets.quickShell, remaining, store) ? removed : 0;
  };

  return Object.freeze({ read, save, migrateContext, clearContext, pruneWorkspaces, migrateScope, renameSession, pruneQuickShells });
}

const fontStore = createScopedOverrideStore<TerminalFontOverride, StoredFontValue>(
  FONT_BUCKETS,
  (value) => {
    if (value === "auto" || value === "fit-width" || value === "fit-height") return value;
    if (typeof value === "number" && Number.isInteger(value) && value >= MIN_TERMINAL_FONT_PX && value <= MAX_TERMINAL_FONT_PX) {
      return value;
    }
    return undefined;
  },
  (wire) => (wire === "auto" || wire === "fit-width" || wire === "fit-height"
    ? Object.freeze({ mode: wire })
    : Object.freeze({ mode: "px", px: wire })),
  (override) => (override.mode === "px" ? clampTerminalFontPx(override.px) : override.mode),
);

const composerHeightStore = createScopedOverrideStore<ComposerHeightOverride, StoredComposerHeightValue>(
  COMPOSER_HEIGHT_BUCKETS,
  (value) => {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
    const record = value as Record<string, unknown>;
    const size = record.size;
    const percent = record.percent;
    if ((size !== "compact" && size !== "expanded")
      || typeof percent !== "number"
      || !Number.isInteger(percent)
      || percent < MIN_COMPOSER_HEIGHT_PERCENT
      || percent > MAX_COMPOSER_HEIGHT_PERCENT) {
      return undefined;
    }
    return Object.freeze({ size, percent });
  },
  (wire) => wire,
  (override) => Object.freeze({
    size: override.size,
    percent: clampComposerHeightPercent(override.percent),
  }),
);

export function readTerminalFontOverride(
  scope: string | null | undefined,
  storage?: StorageLike | null,
): TerminalFontOverride | null {
  return fontStore.read(scope, storage);
}

/**
 * Reads the stable font override for `primaryScope`, seamlessly migrating a
 * legacy incarnation-bound override from `legacyScope` (and its paired
 * Composer height override) when upgrading or on first access after deploy.
 */
export function readTerminalFontOverrideWithFallback(
  primaryScope: string | null | undefined,
  legacyScope: string | null | undefined,
  storage?: StorageLike | null,
): TerminalFontOverride | null {
  const direct = fontStore.read(primaryScope, storage);
  if (direct !== null) return direct;
  if (!primaryScope || !legacyScope || primaryScope === legacyScope) return null;
  const legacy = fontStore.read(legacyScope, storage);
  if (legacy === null) return null;
  migrateTerminalFontOverride(legacyScope, primaryScope, { sourceStorage: storage, targetStorage: storage });
  return legacy;
}

export function saveTerminalFontOverride(
  scope: string | null | undefined,
  override: TerminalFontOverride | null,
  storage?: StorageLike | null,
  legacyScope?: string | null,
): boolean {
  if (legacyScope && legacyScope !== scope) {
    fontStore.save(legacyScope, null, storage);
  }
  return fontStore.save(scope, override, storage);
}

export function readComposerHeightOverride(
  scope: string | null | undefined,
  storage?: StorageLike | null,
): ComposerHeightOverride | null {
  return composerHeightStore.read(scope, storage);
}

export function readComposerHeightOverrideWithFallback(
  primaryScope: string | null | undefined,
  legacyScope: string | null | undefined,
  storage?: StorageLike | null,
): ComposerHeightOverride | null {
  const direct = composerHeightStore.read(primaryScope, storage);
  if (direct !== null) return direct;
  if (!primaryScope || !legacyScope || primaryScope === legacyScope) return null;
  const legacy = composerHeightStore.read(legacyScope, storage);
  if (legacy === null) return null;
  composerHeightStore.migrateScope(legacyScope, primaryScope, { sourceStorage: storage, targetStorage: storage });
  return legacy;
}

export function saveComposerHeightOverride(
  scope: string | null | undefined,
  override: ComposerHeightOverride | null,
  storage?: StorageLike | null,
  legacyScope?: string | null,
): boolean {
  if (legacyScope && legacyScope !== scope) {
    composerHeightStore.save(legacyScope, null, storage);
  }
  return composerHeightStore.save(scope, override, storage);
}

/**
 * Moves per-pane font and Composer height overrides across standalone, saved
 * workspaces, and scratch workspaces when a tmux session is renamed in place.
 */
export function migrateRenamedSessionFontOverrides(
  realm: string | null | undefined,
  server: string | null | undefined,
  oldName: string | null | undefined,
  newName: string | null | undefined,
  options?: Readonly<{
    localStorage?: StorageLike | null;
    sessionStorage?: StorageLike | null;
    clearTargetIfSourceMissing?: boolean;
  }>,
): number {
  const fromKey = stableSessionPreferenceKey(realm, server, oldName);
  const toKey = stableSessionPreferenceKey(realm, server, newName);
  if (!fromKey || !toKey || fromKey === toKey) return 0;
  composerHeightStore.renameSession(fromKey, toKey, options);
  return fontStore.renameSession(fromKey, toKey, options);
}

export function migrateComposerHeightContext(
  fromContext: string | null | undefined,
  toContext: string | null | undefined,
  options?: Readonly<{
    sourceStorage?: StorageLike | null;
    targetStorage?: StorageLike | null;
  }>,
): number {
  return composerHeightStore.migrateContext(fromContext, toContext, options);
}

export function clearComposerHeightContext(
  context: string | null | undefined,
  storage?: StorageLike | null,
): number {
  return composerHeightStore.clearContext(context, storage);
}

export function pruneWorkspaceComposerHeights(
  knownWorkspaceIds: ReadonlySet<string>,
  storage?: StorageLike | null,
): number {
  return composerHeightStore.pruneWorkspaces(knownWorkspaceIds, storage);
}

export function migrateComposerHeightOverride(
  fromScope: string | null | undefined,
  toScope: string | null | undefined,
  options?: Readonly<{
    sourceStorage?: StorageLike | null;
    targetStorage?: StorageLike | null;
  }>,
): boolean {
  return composerHeightStore.migrateScope(fromScope, toScope, options);
}

export function pruneQuickShellComposerHeights(
  knownDraftScopes: ReadonlySet<string>,
  storage?: StorageLike | null,
): number {
  return composerHeightStore.pruneQuickShells(knownDraftScopes, storage);
}

/**
 * Moves per-pane font overrides (and paired per-pane Composer height overrides)
 * from one workspace context to another (for example promoting a tab-scoped
 * scratch workspace in sessionStorage into a durable saved workspace in
 * localStorage). Migrated entries append at the newest LRU end and never
 * overwrite pre-existing destination overrides.
 */
export function migrateTerminalFontContext(
  fromContext: string | null | undefined,
  toContext: string | null | undefined,
  options?: Readonly<{
    sourceStorage?: StorageLike | null;
    targetStorage?: StorageLike | null;
  }>,
): number {
  composerHeightStore.migrateContext(fromContext, toContext, options);
  return fontStore.migrateContext(fromContext, toContext, options);
}

/**
 * Removes all device-local font and Composer height overrides belonging to one
 * workspace or scratch context, leaving standalone and all other workspaces intact.
 */
export function clearTerminalFontContext(
  context: string | null | undefined,
  storage?: StorageLike | null,
): number {
  composerHeightStore.clearContext(context, storage);
  return fontStore.clearContext(context, storage);
}

/**
 * Sweeps orphaned `ws:<id>` font and Composer height overrides whose workspace
 * ID is no longer in the server's authoritative workspace list.
 */
export function pruneWorkspaceFontContexts(
  knownWorkspaceIds: ReadonlySet<string>,
  storage?: StorageLike | null,
): number {
  composerHeightStore.pruneWorkspaces(knownWorkspaceIds, storage);
  return fontStore.pruneWorkspaces(knownWorkspaceIds, storage);
}

/**
 * Moves a single per-shell font override (and paired Composer height override)
 * from one scope key to another (e.g. promoting an ephemeral Quick Shell into
 * a regular standalone or workspace session).
 */
export function migrateTerminalFontOverride(
  fromScope: string | null | undefined,
  toScope: string | null | undefined,
  options?: Readonly<{
    sourceStorage?: StorageLike | null;
    targetStorage?: StorageLike | null;
    overwrite?: boolean;
  }>,
): boolean {
  composerHeightStore.migrateScope(fromScope, toScope, options);
  return fontStore.migrateScope(fromScope, toScope, options);
}

/**
 * Sweeps orphaned Quick Shell font and Composer height overrides whose
 * ephemeral draftScope is no longer present on any healthy server.
 */
export function pruneQuickShellFontOverrides(
  knownDraftScopes: ReadonlySet<string>,
  storage?: StorageLike | null,
): number {
  composerHeightStore.pruneQuickShells(knownDraftScopes, storage);
  return fontStore.pruneQuickShells(knownDraftScopes, storage);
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
