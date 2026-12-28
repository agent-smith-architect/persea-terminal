export const COMPOSER_OPEN_STORAGE_KEY = "persea-terminal.composer.open.v1";
// Sessions whose Composer was closed with a draft in it. A session in neither
// list has no preference.
export const COMPOSER_CLOSED_STORAGE_KEY = "persea-terminal.composer.closed.v1";
const MAX_COMPOSER_OPEN_SCOPES = 128;

type StorageLike = Pick<Storage, "getItem" | "setItem">;

const memoryOpenScopes = new Map<string, boolean>();
const memoryClosedScopes = new Map<string, boolean>();

function validScope(scope: unknown): scope is string {
  return typeof scope === "string" && scope.length > 0 && scope.length <= 4096;
}

function resolveStorage(storage?: StorageLike | null): StorageLike | undefined {
  if (storage === null) return undefined;
  if (storage !== undefined) return storage;
  try {
    if (typeof window !== "undefined") return window.localStorage;
  } catch {
    // Fall back to tab-scoped sessionStorage when localStorage is blocked.
  }
  try {
    return typeof window !== "undefined" ? window.sessionStorage : undefined;
  } catch {
    return undefined;
  }
}

function readStoredScopes(key: string, storage?: StorageLike | null): string[] | undefined {
  const store = resolveStorage(storage);
  if (!store) return undefined;
  try {
    const raw: unknown = JSON.parse(store.getItem(key) ?? "[]");
    if (!Array.isArray(raw)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of raw) {
      if (!validScope(item)) continue;
      if (seen.has(item)) continue;
      seen.add(item);
      out.push(item);
    }
    return out.slice(-MAX_COMPOSER_OPEN_SCOPES);
  } catch {
    return undefined;
  }
}

function setMemoryScope(map: Map<string, boolean>, scope: string, open: boolean): void {
  map.delete(scope);
  map.set(scope, open);
  while (map.size > MAX_COMPOSER_OPEN_SCOPES) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

function readScope(key: string, scope: string | null | undefined, storage: StorageLike | null | undefined, fallbackMap: Map<string, boolean>): boolean {
  if (!validScope(scope)) return false;
  // Prefer the in-tab authoritative map when present so a read-only/full
  // sessionStorage cannot resurrect a scope that was closed in this tab.
  if (fallbackMap.has(scope)) return fallbackMap.get(scope) === true;
  const stored = readStoredScopes(key, storage);
  if (stored !== undefined) return stored.includes(scope);
  return false;
}

function saveScope(key: string, scope: string | null | undefined, listed: boolean, storage: StorageLike | null | undefined, fallbackMap: Map<string, boolean>): boolean {
  if (!validScope(scope)) return false;
  setMemoryScope(fallbackMap, scope, listed);
  const store = resolveStorage(storage);
  if (!store) return false;
  try {
    const existing = readStoredScopes(key, store) ?? [];
    if (!listed && !existing.includes(scope)) return true;
    const next = existing.filter((item) => item !== scope);
    if (listed) next.push(scope);
    store.setItem(key, JSON.stringify(next.slice(-MAX_COMPOSER_OPEN_SCOPES)));
    return true;
  } catch {
    return false;
  }
}

export function readComposerSessionOpen(
  scope: string | null | undefined,
  storage?: StorageLike | null,
  fallbackMap: Map<string, boolean> = memoryOpenScopes,
): boolean {
  return readScope(COMPOSER_OPEN_STORAGE_KEY, scope, storage, fallbackMap);
}

export function saveComposerSessionOpen(
  scope: string | null | undefined,
  open: boolean,
  storage?: StorageLike | null,
  fallbackMap: Map<string, boolean> = memoryOpenScopes,
): boolean {
  return saveScope(COMPOSER_OPEN_STORAGE_KEY, scope, open, storage, fallbackMap);
}

/** Whether the operator closed the Composer with a draft in it, and has not opened it since. */
export function readComposerSessionClosed(
  scope: string | null | undefined,
  storage?: StorageLike | null,
  fallbackMap: Map<string, boolean> = memoryClosedScopes,
): boolean {
  return readScope(COMPOSER_CLOSED_STORAGE_KEY, scope, storage, fallbackMap);
}

export function saveComposerSessionClosed(
  scope: string | null | undefined,
  closed: boolean,
  storage?: StorageLike | null,
  fallbackMap: Map<string, boolean> = memoryClosedScopes,
): boolean {
  return saveScope(COMPOSER_CLOSED_STORAGE_KEY, scope, closed, storage, fallbackMap);
}

/**
 * Formats a concise human-readable confirmation for Composer insert progress
 * and completion ("Inserting 1,111 chars…", "Inserted 1 file", etc.).
 * enterPressed marks a completed insert that also pressed Enter; it says what
 * was typed, not that the program accepted it.
 */
export function formatComposerInsertSummary(
  verb: "Inserting" | "Inserted",
  textLength: number,
  fileCount: number,
  enterPressed = false,
): string {
  const suffix = verb === "Inserting" ? "\u2026" : enterPressed ? " \u00b7 Enter pressed" : "";
  const safeText = Math.max(0, Math.floor(textLength));
  const safeFiles = Math.max(0, Math.floor(fileCount));
  const charPart = safeText > 0
    ? `${safeText.toLocaleString()} ${safeText === 1 ? "char" : "chars"}`
    : "";
  const filePart = safeFiles > 0
    ? `${safeFiles.toLocaleString()} ${safeFiles === 1 ? "file" : "files"}`
    : "";
  if (charPart && filePart) return `${verb} ${charPart} \u00b7 ${filePart}${suffix}`;
  if (filePart) return `${verb} ${filePart}${suffix}`;
  if (charPart) return `${verb} ${charPart}${suffix}`;
  return `${verb}${suffix}`;
}
