// Device-local Quick Shell layout and birth-size preferences.
// Kept in a dependency-free module so both QuickShellDrawer and Dashboard
// Settings can share the exact schema without circular imports.

export type QuickShellDock = "bottom" | "top" | "left" | "right";
export const QUICK_SHELL_DOCKS = Object.freeze(["left", "bottom", "top", "right"] as const);
export const QUICK_SHELL_SIZE_PRESETS = Object.freeze([35, 50, 70] as const);
export const QUICK_SHELL_MIN_BOTTOM_PCT = 25;
export const QUICK_SHELL_MAX_BOTTOM_PCT = 75;
export const QUICK_SHELL_DEFAULT_BOTTOM_PCT = 42;
export const QUICK_SHELL_MIN_RIGHT_PCT = 30;
export const QUICK_SHELL_MAX_RIGHT_PCT = 80;
export const QUICK_SHELL_DEFAULT_RIGHT_PCT = 52;
export const QUICK_SHELL_MIN_SPLIT_PCT = 20;
export const QUICK_SHELL_MAX_SPLIT_PCT = 80;
export const QUICK_SHELL_DEFAULT_SPLIT_PCT = 50;

export const QUICK_SHELL_PREFS_KEY = "persea-quick-shell-prefs-v1";
export const QUICK_SHELL_DEFAULT_COLS = 110;
export const QUICK_SHELL_MIN_COLS = 80;
export const QUICK_SHELL_MAX_COLS = 240;

export type QuickShellBirthSize = "auto" | "fit" | "custom" | "server" | "80x24" | "120x36" | "160x48";
export const QUICK_SHELL_BIRTH_SIZES = Object.freeze(["auto", "fit", "custom", "server", "80x24", "120x36", "160x48"] as const);
export const QUICK_SHELL_BIRTH_SIZE_LABELS: Readonly<Record<QuickShellBirthSize, string>> = Object.freeze({
  auto: "110 cols (Default)",
  fit: "Fit drawer",
  custom: "Custom width\u2026",
  server: "Server default",
  "80x24": "80 \u00d7 24",
  "120x36": "120 \u00d7 36",
  "160x48": "160 \u00d7 48",
});

export type QuickShellPrefs = Readonly<{
  dock: QuickShellDock;
  bottomPct: number;
  rightPct: number;
  birthSize: QuickShellBirthSize;
  customColumns?: number;
  /** Share of the first split slot. Absent means an even split. */
  splitPct?: number;
}>;

export function isQuickShellDock(value: unknown): value is QuickShellDock {
  return value === "bottom" || value === "top" || value === "left" || value === "right";
}

export function isVerticalEdgeDock(dock: QuickShellDock): boolean {
  return dock === "bottom" || dock === "top";
}

export function isQuickShellBirthSize(value: unknown): value is QuickShellBirthSize {
  return (
    value === "auto" ||
    value === "fit" ||
    value === "custom" ||
    value === "server" ||
    value === "80x24" ||
    value === "120x36" ||
    value === "160x48"
  );
}

export function clampQuickShellCols(raw: unknown): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return QUICK_SHELL_DEFAULT_COLS;
  }
  return Math.round(Math.min(QUICK_SHELL_MAX_COLS, Math.max(QUICK_SHELL_MIN_COLS, raw)));
}

export function clampQuickShellSize(dock: QuickShellDock, raw: number): number {
  const min = isVerticalEdgeDock(dock) ? QUICK_SHELL_MIN_BOTTOM_PCT : QUICK_SHELL_MIN_RIGHT_PCT;
  const max = isVerticalEdgeDock(dock) ? QUICK_SHELL_MAX_BOTTOM_PCT : QUICK_SHELL_MAX_RIGHT_PCT;
  if (!Number.isFinite(raw)) {
    return isVerticalEdgeDock(dock) ? QUICK_SHELL_DEFAULT_BOTTOM_PCT : QUICK_SHELL_DEFAULT_RIGHT_PCT;
  }
  return Math.round(Math.min(max, Math.max(min, raw)));
}

/** Keeps one decimal, so a divider drag follows the pointer on wide drawers. */
export function clampQuickShellSplit(raw: unknown): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return QUICK_SHELL_DEFAULT_SPLIT_PCT;
  return Math.round(Math.min(QUICK_SHELL_MAX_SPLIT_PCT, Math.max(QUICK_SHELL_MIN_SPLIT_PCT, raw)) * 10) / 10;
}

/** Replaces the split share and leaves the field out when the split is even. */
export function withQuickShellSplit(prefs: QuickShellPrefs, raw: unknown): QuickShellPrefs {
  const { splitPct: _previous, ...rest } = prefs;
  const splitPct = clampQuickShellSplit(raw);
  return Object.freeze(splitPct === QUICK_SHELL_DEFAULT_SPLIT_PCT ? rest : { ...rest, splitPct });
}

export function parseQuickShellPrefs(raw: string | null | undefined): QuickShellPrefs {
  const defaults: QuickShellPrefs = Object.freeze({
    dock: "bottom",
    bottomPct: QUICK_SHELL_DEFAULT_BOTTOM_PCT,
    rightPct: QUICK_SHELL_DEFAULT_RIGHT_PCT,
    birthSize: "auto",
  });
  if (!raw) return defaults;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return defaults;
    const dock: QuickShellDock = isQuickShellDock(parsed.dock) ? parsed.dock : "bottom";
    const bottomPct = typeof parsed.bottomPct === "number"
      ? clampQuickShellSize("bottom", parsed.bottomPct)
      : QUICK_SHELL_DEFAULT_BOTTOM_PCT;
    const rightPct = typeof parsed.rightPct === "number"
      ? clampQuickShellSize("right", parsed.rightPct)
      : QUICK_SHELL_DEFAULT_RIGHT_PCT;
    const birthSize: QuickShellBirthSize = isQuickShellBirthSize(parsed.birthSize) ? parsed.birthSize : "auto";
    const hasCustomCols = typeof parsed.customColumns === "number" && Number.isFinite(parsed.customColumns);
    const customColumns = birthSize === "custom"
      ? clampQuickShellCols(parsed.customColumns)
      : hasCustomCols
        ? clampQuickShellCols(parsed.customColumns)
        : undefined;
    return withQuickShellSplit(
      customColumns !== undefined
        ? { dock, bottomPct, rightPct, birthSize, customColumns }
        : { dock, bottomPct, rightPct, birthSize },
      parsed.splitPct,
    );
  } catch {
    return defaults;
  }
}

function safeStorage(win: Window | undefined): Storage | undefined {
  try { return win?.localStorage; } catch { return undefined; }
}

export function readQuickShellPrefs(win: Window | undefined = typeof window !== "undefined" ? window : undefined): QuickShellPrefs {
  return parseQuickShellPrefs(safeStorage(win)?.getItem(QUICK_SHELL_PREFS_KEY));
}

export function writeQuickShellPrefs(prefs: QuickShellPrefs, win: Window | undefined = typeof window !== "undefined" ? window : undefined): void {
  try {
    safeStorage(win)?.setItem(QUICK_SHELL_PREFS_KEY, JSON.stringify(prefs));
  } catch { /* degraded storage retains in-memory preferences */ }
}

export function resetQuickShellLayout(win: Window | undefined = typeof window !== "undefined" ? window : undefined): QuickShellPrefs {
  const current = readQuickShellPrefs(win);
  const next: QuickShellPrefs = Object.freeze(
    current.customColumns !== undefined
      ? {
          dock: "bottom",
          bottomPct: QUICK_SHELL_DEFAULT_BOTTOM_PCT,
          rightPct: QUICK_SHELL_DEFAULT_RIGHT_PCT,
          birthSize: current.birthSize,
          customColumns: current.customColumns,
        }
      : {
          dock: "bottom",
          bottomPct: QUICK_SHELL_DEFAULT_BOTTOM_PCT,
          rightPct: QUICK_SHELL_DEFAULT_RIGHT_PCT,
          birthSize: current.birthSize,
        },
  );
  writeQuickShellPrefs(next, win);
  return next;
}
