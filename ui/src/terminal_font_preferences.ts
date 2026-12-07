export const TERMINAL_FONT_STORAGE_KEY = "persea-terminal.font.sessions.v1";
export const MIN_TERMINAL_FONT_PX = 9;
export const MAX_TERMINAL_FONT_PX = 24;
const MAX_TERMINAL_FONT_OVERRIDES = 128;

export type TerminalFontOverride =
  | Readonly<{ mode: "auto" }>
  | Readonly<{ mode: "px"; px: number }>;

type StorageLike = Pick<Storage, "getItem" | "setItem">;
type StoredEntry = readonly [scope: string, value: "auto" | number];

function validScope(scope: unknown): scope is string {
  return typeof scope === "string" && scope.length > 0 && scope.length <= 4096;
}

export function clampTerminalFontPx(value: number): number {
  return Math.max(MIN_TERMINAL_FONT_PX, Math.min(MAX_TERMINAL_FONT_PX, Math.round(value)));
}

function validStoredValue(value: unknown): "auto" | number | undefined {
  if (value === "auto") return "auto";
  if (typeof value === "number" && Number.isInteger(value) && value >= MIN_TERMINAL_FONT_PX && value <= MAX_TERMINAL_FONT_PX) {
    return value;
  }
  return undefined;
}

function resolveStorage(storage?: StorageLike): StorageLike | undefined {
  if (storage !== undefined) return storage;
  try {
    return typeof window !== "undefined" ? window.localStorage : undefined;
  } catch {
    return undefined;
  }
}

function readEntries(storage?: StorageLike): StoredEntry[] {
  const store = resolveStorage(storage);
  if (!store) return [];
  try {
    const raw: unknown = JSON.parse(store.getItem(TERMINAL_FONT_STORAGE_KEY) ?? "[]");
    if (!Array.isArray(raw)) return [];
    return raw.slice(-MAX_TERMINAL_FONT_OVERRIDES).flatMap((entry: unknown): StoredEntry[] => {
      if (!Array.isArray(entry) || entry.length !== 2 || !validScope(entry[0])) return [];
      const parsed = validStoredValue(entry[1]);
      return parsed === undefined ? [] : [[entry[0], parsed]];
    });
  } catch {
    return [];
  }
}

export function readTerminalFontOverride(
  scope: string | null | undefined,
  storage?: StorageLike,
): TerminalFontOverride | null {
  if (!validScope(scope)) return null;
  const hit = readEntries(storage).reverse().find((entry) => entry[0] === scope);
  if (!hit) return null;
  return hit[1] === "auto" ? Object.freeze({ mode: "auto" }) : Object.freeze({ mode: "px", px: hit[1] });
}

export function saveTerminalFontOverride(
  scope: string | null | undefined,
  override: TerminalFontOverride | null,
  storage?: StorageLike,
): boolean {
  if (!validScope(scope)) return false;
  const store = resolveStorage(storage);
  if (!store) return false;
  try {
    const entries = readEntries(store).filter((entry) => entry[0] !== scope);
    if (override !== null) {
      const wire: "auto" | number = override.mode === "auto" ? "auto" : clampTerminalFontPx(override.px);
      entries.push([scope, wire]);
    }
    store.setItem(TERMINAL_FONT_STORAGE_KEY, JSON.stringify(entries.slice(-MAX_TERMINAL_FONT_OVERRIDES)));
    return true;
  } catch {
    return false;
  }
}

export function resolveTerminalFont(
  override: TerminalFontOverride | null,
  defaultFont: number | null,
): number | null {
  if (override !== null) {
    return override.mode === "auto" ? null : clampTerminalFontPx(override.px);
  }
  return defaultFont;
}

export function terminalFontOverrideDiffersFromDefault(
  override: TerminalFontOverride | null,
  defaultFont: number | null,
): boolean {
  if (override === null) return false;
  return resolveTerminalFont(override, defaultFont) !== defaultFont;
}
