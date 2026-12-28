// One document-global client for the operator preference record (preferences).
//
// The service owns the sole GET/PUT transport and the strong revision. Pane
// controllers subscribe to it; they never fetch independently, so a six-pane
// workspace still performs one read and one deliberate write. Construction is
// inert except for reading a presentation-only local hint. Server authority
// always replaces that hint before a pane is constructed by the production
// boot paths.
import { agentCommandsToWire, parseAgentCommands, type AgentCommands } from "./agent_commands";
import { csrfTokenOrRefresh } from "./csrf_refresh";
import { boundedFetch, boundedFetchWithin } from "./bounded_fetch";
import { DEFAULT_UNIFIED_THEME, isUnifiedThemeID, type UnifiedThemeID } from "./unified_themes";
import { DEFAULT_TERMINAL_POSITION, isTerminalPosition, type TerminalPosition } from "./terminal_position";
import { DEFAULT_TERMINAL_FONT, isTerminalFontChoice, measureTerminalCell, type TerminalFontChoice } from "./terminal_typography";

export const OPERATOR_PREFERENCES_HINT_KEY = "persea-terminal.operator-preferences-hint.v1";

// The composer's face, in px. A plain number with a default, never a
// tri-state: the composer has no auto-fit to hand the decision back to, so
// there is nothing for "auto" to mean. It shares the terminal font's range
// because the same eyes read both.
export const COMPOSER_FONT_SIZE_MIN = 9;
export const COMPOSER_FONT_SIZE_MAX = 24;
export const DEFAULT_COMPOSER_FONT_SIZE = 11;

export type DefaultSessionPreference = Readonly<{ realm: string; server: string; name: string }>;

export const SESSION_CREATE_MIN_COLS = 20;
export const SESSION_CREATE_MAX_COLS = 300;
export const SESSION_CREATE_MIN_ROWS = 8;
export const SESSION_CREATE_MAX_ROWS = 120;
export const SESSION_CREATE_MAX_CELLS = 36000;

export type NewSessionSizePreference =
  | Readonly<{ mode: "server" }>
  | Readonly<{ mode: "fit-window" }>
  | Readonly<{ mode: "fixed"; columns: number; rows: number }>;

export const DEFAULT_NEW_SESSION_SIZE: NewSessionSizePreference = Object.freeze({ mode: "server" as const });

export function validSessionCreateSize(columns: unknown, rows: unknown): boolean {
  return Number.isSafeInteger(columns) && Number.isSafeInteger(rows)
    && (columns as number) >= SESSION_CREATE_MIN_COLS && (columns as number) <= SESSION_CREATE_MAX_COLS
    && (rows as number) >= SESSION_CREATE_MIN_ROWS && (rows as number) <= SESSION_CREATE_MAX_ROWS
    && (columns as number) * (rows as number) <= SESSION_CREATE_MAX_CELLS;
}

export function isStartWorkspaceId(value: unknown): value is string | null {
  return value === null || (typeof value === "string" && /^[0-9a-f]{32}$/.test(value));
}

export function estimateFitWindowSessionSize(
  fontSizePx: number | null,
  fontChoice: TerminalFontChoice = DEFAULT_TERMINAL_FONT,
  viewport?: Readonly<{ width: number; height: number }>,
): Readonly<{ columns: number; rows: number }> {
  const width = viewport?.width ?? (typeof window !== "undefined" ? window.innerWidth : 1280);
  const height = viewport?.height ?? (typeof window !== "undefined" ? window.innerHeight : 800);
  const px = fontSizePx ?? 14;
  const cell = measureTerminalCell(px, fontChoice);
  const availW = Math.max(160, width - 32);
  const availH = Math.max(120, height - 88);
  const cols = Math.max(SESSION_CREATE_MIN_COLS, Math.min(240, Math.floor(availW / cell.width)));
  const rows = Math.max(SESSION_CREATE_MIN_ROWS, Math.min(80, Math.floor(availH / cell.height)));
  return Object.freeze({ columns: cols, rows });
}

export function resolveNewSessionBirthSize(
  preferences: Pick<OperatorPreferences, "newSessionSize" | "fontSize" | "terminalFont">,
  viewport?: Readonly<{ width: number; height: number }>,
): Readonly<{ columns: number; rows: number }> | undefined {
  const pref = preferences.newSessionSize;
  if (pref.mode === "server") return undefined;
  if (pref.mode === "fixed") {
    return validSessionCreateSize(pref.columns, pref.rows)
      ? Object.freeze({ columns: pref.columns, rows: pref.rows })
      : undefined;
  }
  return estimateFitWindowSessionSize(preferences.fontSize, preferences.terminalFont, viewport);
}

// fontSize is the font-size tri-state: a number is the operator's explicit size,
// which overrides auto-fit on every load and reattach, and `null` is "auto" —
// the page fits the font to the viewport. `null` is a stored state, not the
// absence of one: the wire carries it as JSON null, and the record's own
// revision covers it like any other field. No number in 9…24 is spent as a
// sentinel, so every size in the range stays a choice an operator can make.
// terminalPosition places a terminal grid that is smaller than its space.
// agentCommands is null until the operator first saves a command, and absent
// when the front door is older than the field.
export type OperatorPreferences = Readonly<{
  version: 1;
  theme: UnifiedThemeID;
  fontSize: number | null;
  composerFontSize: number;
  terminalPosition: TerminalPosition;
  terminalFont: TerminalFontChoice;
  defaultSession: DefaultSessionPreference | null;
  newSessionSize: NewSessionSizePreference;
  startWorkspaceId: string | null;
  agentCommands?: AgentCommands | null;
}>;

export const DEFAULT_OPERATOR_PREFERENCES: OperatorPreferences = Object.freeze({
  version: 1 as const,
  theme: DEFAULT_UNIFIED_THEME,
  fontSize: null,
  composerFontSize: DEFAULT_COMPOSER_FONT_SIZE,
  terminalPosition: DEFAULT_TERMINAL_POSITION,
  terminalFont: DEFAULT_TERMINAL_FONT,
  defaultSession: null,
  newSessionSize: DEFAULT_NEW_SESSION_SIZE,
  startWorkspaceId: null,
});

export type OperatorPreferenceStatus = "hint" | "loading" | "ready" | "conflict" | "unavailable";
export type OperatorPreferenceSnapshot = Readonly<{
  preferences: OperatorPreferences;
  revision: number;
  stored: boolean;
  available: boolean;
  status: OperatorPreferenceStatus;
  message: string;
  generation: number;
}>;
export type OperatorPreferenceOutcome = "saved" | "conflict" | "unavailable" | "refused";
export type OperatorPreferenceSubscription = Readonly<{ dispose(): void }>;
// A preview is an in-document presentation lease, not record authority. The
// opaque token lets the write that owns it remove exactly its own overlay;
// an older queued mutation can publish in between without clearing it, and a
// stale completion can never clear a newer preview.
export type OperatorPreferencePreviewToken = Readonly<{ id: number; kind: "composer-font-size" }>;
// An absent patch key means "leave this field alone"; an explicit `null`
// fontSize means "store auto". The two are distinct, so merge() must test for
// `undefined` rather than use `??`, which would swallow the auto state.
export type OperatorPreferencePatch = Readonly<{
  theme?: UnifiedThemeID;
  fontSize?: number | null;
  composerFontSize?: number;
  terminalPosition?: TerminalPosition;
  terminalFont?: TerminalFontChoice;
  defaultSession?: DefaultSessionPreference | null;
  newSessionSize?: NewSessionSizePreference;
  startWorkspaceId?: string | null;
  // Computed from the stored commands when the write runs, so that a queued or
  // repeated edit changes its own entry only. Returning undefined aborts a
  // stale queued retry without issuing a PUT.
  agentCommands?: (current: AgentCommands | null) => AgentCommands | undefined;
}>;

export type OperatorPreferencePort = Readonly<{
  snapshot(): OperatorPreferenceSnapshot;
  subscribe(listener: (snapshot: OperatorPreferenceSnapshot) => void): OperatorPreferenceSubscription;
  load(): Promise<void>;
  refresh?(): Promise<void>;
  preview?(patch: OperatorPreferencePatch): OperatorPreferencePreviewToken | undefined;
  update(patch: OperatorPreferencePatch, preview?: OperatorPreferencePreviewToken): Promise<OperatorPreferenceOutcome>;
}>;

export type OperatorPreferenceStats = Readonly<{ gets: number; puts: number; conflicts: number; publications: number }>;
export type OperatorPreferencesServiceOptions = Readonly<{
  fetch?: (input: string, init: RequestInit) => Promise<Response>;
  csrf?: () => string;
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem">;
  requestTimeoutMs?: number;
}>;

const UNAVAILABLE = "Applied for this page only; preferences unavailable.";
const CONFLICT = "Preferences changed elsewhere. Review and try again.";
const LABEL = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;

function exactObject(value: unknown, keys: readonly string[]): Record<string, unknown> | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  const object = value as Record<string, unknown>;
  const actual = Object.keys(object).sort();
  const expected = [...keys].sort();
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) return undefined;
  return object;
}

// Like exactObject, but a named key may be absent. Used ONLY for the local
// presentation hint: a hint written by a release before composer_font_size or
// terminal_position existed is worth honouring for the theme it carries, and a
// missing field reads as its default. The wire record stays exact — it comes
// from the server this release is deployed with.
function objectWithRequired(value: unknown, required: readonly string[]): Record<string, unknown> | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  const object = value as Record<string, unknown>;
  if (required.some((key) => !(key in object))) return undefined;
  return object;
}

function validName(value: string): boolean {
  if (value.length === 0 || new TextEncoder().encode(value).length > 128) return false;
  // eslint-disable-next-line no-control-regex
  return !/[\u0000-\u001f\u007f-\u009f]/.test(value);
}

function parseDefaultSession(value: unknown): DefaultSessionPreference | null | undefined {
  if (value === null) return null;
  const object = exactObject(value, ["realm", "server", "name"]);
  if (object === undefined || typeof object.realm !== "string" || typeof object.server !== "string" || typeof object.name !== "string") return undefined;
  if (!LABEL.test(object.realm) || !LABEL.test(object.server) || !validName(object.name)) return undefined;
  return Object.freeze({ realm: object.realm, server: object.server, name: object.name });
}

function parseNewSessionSize(value: unknown): NewSessionSizePreference | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  const obj = value as Record<string, unknown>;
  if (obj.mode === "server" || obj.mode === "fit-window") {
    if (Object.keys(obj).length !== 1) return undefined;
    return Object.freeze({ mode: obj.mode });
  }
  if (obj.mode === "fixed") {
    const exact = exactObject(obj, ["mode", "columns", "rows"]);
    if (!exact || !validSessionCreateSize(exact.columns, exact.rows)) return undefined;
    return Object.freeze({ mode: "fixed" as const, columns: exact.columns as number, rows: exact.rows as number });
  }
  return undefined;
}

function validFontSize(value: unknown): value is number | null {
  return value === null || (Number.isSafeInteger(value) && (value as number) >= 9 && (value as number) <= 24);
}

export function validComposerFontSize(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= COMPOSER_FONT_SIZE_MIN && (value as number) <= COMPOSER_FONT_SIZE_MAX;
}

function validPreferences(preferences: OperatorPreferences): boolean {
  return preferences.version === 1
    && isUnifiedThemeID(preferences.theme)
    && validFontSize(preferences.fontSize)
    && validComposerFontSize(preferences.composerFontSize)
    && isTerminalPosition(preferences.terminalPosition)
    && isTerminalFontChoice(preferences.terminalFont)
    && parseDefaultSession(preferences.defaultSession) !== undefined
    && parseNewSessionSize(preferences.newSessionSize) !== undefined
    && isStartWorkspaceId(preferences.startWorkspaceId);
}

function freezePreferences(preferences: OperatorPreferences): OperatorPreferences {
  const newSize = preferences.newSessionSize.mode === "fixed"
    ? Object.freeze({ mode: "fixed" as const, columns: preferences.newSessionSize.columns, rows: preferences.newSessionSize.rows })
    : Object.freeze({ mode: preferences.newSessionSize.mode });
  return Object.freeze({
    version: 1 as const,
    theme: preferences.theme,
    fontSize: preferences.fontSize,
    composerFontSize: preferences.composerFontSize,
    terminalPosition: preferences.terminalPosition,
    terminalFont: preferences.terminalFont,
    defaultSession: preferences.defaultSession === null ? null : Object.freeze({ ...preferences.defaultSession }),
    newSessionSize: newSize,
    startWorkspaceId: preferences.startWorkspaceId,
    ...(preferences.agentCommands === undefined ? {} : { agentCommands: preferences.agentCommands }),
  });
}

type ParsedRecord = Readonly<{ preferences: OperatorPreferences; revision: number; stored: boolean; available: boolean }>;

// What one PUT attempt established before anything was published. Transport and
// parsing are fallible preparation; publication is the commit. Keeping them in
// separate steps is what stops a subscriber exception from being read as a
// transport failure (see write()).
type WriteSettlement =
  | Readonly<{ kind: "record"; record: ParsedRecord }>
  | Readonly<{ kind: "conflict"; record: ParsedRecord }>
  | Readonly<{ kind: "degraded"; preferences: OperatorPreferences }>;

function parseRecord(value: unknown, etag: string | null): ParsedRecord | undefined {
  // Require the baseline schema keys and validate every known field strictly,
  // while tolerating unknown future fields for forward-compatible rollouts.
  const object = objectWithRequired(value, ["version", "theme", "font_size", "composer_font_size", "terminal_position", "default_session", "revision", "stored", "available"]);
  if (object === undefined || object.version !== 1 || !isUnifiedThemeID(object.theme)) return undefined;
  if (!validFontSize(object.font_size)) return undefined;
  if (!validComposerFontSize(object.composer_font_size)) return undefined;
  if (!isTerminalPosition(object.terminal_position)) return undefined;
  const terminalFont = object.terminal_font === undefined ? DEFAULT_TERMINAL_FONT : object.terminal_font;
  if (!isTerminalFontChoice(terminalFont)) return undefined;
  if (!Number.isSafeInteger(object.revision) || (object.revision as number) < 0) return undefined;
  if (typeof object.stored !== "boolean" || typeof object.available !== "boolean") return undefined;
  const revision = object.revision as number;
  if (etag !== `"${revision}"`) return undefined;
  const defaultSession = parseDefaultSession(object.default_session);
  if (defaultSession === undefined) return undefined;
  const newSessionSize = object.new_session_size === undefined ? DEFAULT_NEW_SESSION_SIZE : parseNewSessionSize(object.new_session_size);
  if (newSessionSize === undefined) return undefined;
  const startWorkspaceId = object.start_workspace_id === undefined ? null : object.start_workspace_id;
  if (!isStartWorkspaceId(startWorkspaceId)) return undefined;
  const agentCommands = object.agent_commands === undefined ? undefined : parseAgentCommands(object.agent_commands);
  return Object.freeze({
    preferences: freezePreferences({
      version: 1, theme: object.theme, fontSize: object.font_size, composerFontSize: object.composer_font_size,
      terminalPosition: object.terminal_position, terminalFont, defaultSession, newSessionSize, startWorkspaceId,
      ...(agentCommands === undefined ? {} : { agentCommands }),
    }),
    revision,
    stored: object.stored,
    available: object.available,
  });
}

function objectWithOptional(value: unknown, required: readonly string[], optional: readonly string[]): Record<string, unknown> | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  const object = value as Record<string, unknown>;
  const keys = Object.keys(object);
  if (required.some((key) => !keys.includes(key))) return undefined;
  if (keys.some((key) => !required.includes(key) && !optional.includes(key))) return undefined;
  return object;
}

// The hint is a device-local paint before the server answers and a cross-tab
// signal after it; it is never a source of record truth, so it
// carries no revision and nothing in it is adopted after load. agent_commands
// is there for the signal alone and is not read back.
function readHint(storage: OperatorPreferencesServiceOptions["storage"]): OperatorPreferences | undefined {
  if (storage === undefined) return undefined;
  try {
    const raw = storage.getItem(OPERATOR_PREFERENCES_HINT_KEY);
    if (raw === null) return undefined;
    const object = objectWithOptional(
      JSON.parse(raw),
      ["version", "theme", "font_size", "default_session"],
      ["composer_font_size", "terminal_position", "terminal_font", "new_session_size", "start_workspace_id", "agent_commands"],
    );
    if (object === undefined || object.version !== 1 || !isUnifiedThemeID(object.theme)) return undefined;
    const defaultSession = parseDefaultSession(object.default_session);
    const composerFontSize = object.composer_font_size === undefined ? DEFAULT_COMPOSER_FONT_SIZE : object.composer_font_size;
    const terminalPosition = object.terminal_position === undefined ? DEFAULT_TERMINAL_POSITION : object.terminal_position;
    const terminalFont = object.terminal_font === undefined ? DEFAULT_TERMINAL_FONT : object.terminal_font;
    const newSessionSize = object.new_session_size === undefined ? DEFAULT_NEW_SESSION_SIZE : parseNewSessionSize(object.new_session_size);
    const startWorkspaceId = object.start_workspace_id === undefined ? null : object.start_workspace_id;
    if (defaultSession === undefined || newSessionSize === undefined || !isStartWorkspaceId(startWorkspaceId)) return undefined;
    const preferences = { version: 1 as const, theme: object.theme, fontSize: object.font_size as number | null, composerFontSize, terminalPosition, terminalFont, defaultSession, newSessionSize, startWorkspaceId };
    if (!validPreferences(preferences as OperatorPreferences)) return undefined;
    return freezePreferences(preferences as OperatorPreferences);
  } catch {
    return undefined;
  }
}

function writeHint(storage: OperatorPreferencesServiceOptions["storage"], preferences: OperatorPreferences): void {
  if (storage === undefined) return;
  try {
    storage.setItem(OPERATOR_PREFERENCES_HINT_KEY, JSON.stringify({
      version: 1,
      theme: preferences.theme,
      font_size: preferences.fontSize,
      composer_font_size: preferences.composerFontSize,
      terminal_position: preferences.terminalPosition,
      terminal_font: preferences.terminalFont,
      default_session: preferences.defaultSession,
      new_session_size: preferences.newSessionSize,
      start_workspace_id: preferences.startWorkspaceId,
      ...(preferences.agentCommands ? { agent_commands: agentCommandsToWire(preferences.agentCommands) } : {}),
    }));
  } catch { /* the server record remains authoritative */ }
}

function browserStorage(): OperatorPreferencesServiceOptions["storage"] {
  if (typeof window === "undefined") return undefined;
  try { return window.localStorage; } catch { return undefined; }
}

export class OperatorPreferencesService implements OperatorPreferencePort {
  private readonly listeners = new Set<(snapshot: OperatorPreferenceSnapshot) => void>();
  private current: OperatorPreferenceSnapshot;
  private authoritative: Readonly<{
    record: ParsedRecord;
    status: OperatorPreferenceStatus;
    message: string;
  }>;
  private previewSerial = 0;
  private composerPreview?: Readonly<{ token: OperatorPreferencePreviewToken; value: number }>;
  private loadPromise: Promise<void> | undefined;
  private mutation: Promise<OperatorPreferenceOutcome> = Promise.resolve("saved");
  private readonly fetcher: (input: string, init: RequestInit) => Promise<Response>;
  private readonly csrf: () => string | Promise<string>;
  private readonly storage: OperatorPreferencesServiceOptions["storage"];
  private readonly counters = { gets: 0, puts: 0, conflicts: 0, publications: 0 };

  constructor(options: OperatorPreferencesServiceOptions = {}) {
    // The terminal waits for these before its first fit, so they get a short
    // budget that covers the body too; past it the page uses its defaults.
    this.fetcher = options.fetch ?? boundedFetchWithin(options.requestTimeoutMs ?? 5_000);
    const csrfFetch = options.fetch ?? boundedFetch;
    this.csrf = options.csrf ?? (() => csrfTokenOrRefresh(undefined, csrfFetch));
    this.storage = options.storage ?? browserStorage();
    const hint = readHint(this.storage);
    const record = Object.freeze({
      preferences: hint ?? DEFAULT_OPERATOR_PREFERENCES,
      revision: 0,
      stored: false,
      available: false,
    });
    const status = hint ? "hint" as const : "loading" as const;
    this.authoritative = Object.freeze({ record, status, message: "" });
    this.current = Object.freeze({
      ...record,
      status,
      message: "",
      generation: 0,
    });
  }

  snapshot(): OperatorPreferenceSnapshot { return this.current; }
  stats(): OperatorPreferenceStats { return Object.freeze({ ...this.counters }); }

  subscribe(listener: (snapshot: OperatorPreferenceSnapshot) => void): OperatorPreferenceSubscription {
    this.listeners.add(listener);
    listener(this.current);
    let disposed = false;
    return Object.freeze({ dispose: () => {
      if (disposed) return;
      disposed = true;
      this.listeners.delete(listener);
    } });
  }

  load(): Promise<void> {
    if (this.loadPromise !== undefined) return this.loadPromise;
    this.loadPromise = this.read(true);
    return this.loadPromise;
  }

  // a preference saved in another tab —
  // the dashboard's Appearance card, another terminal — reaches this document
  // without a reload. Every publication writes the localStorage hint, so the
  // `storage` event is the cross-tab SIGNAL; the record itself is always taken
  // from the server by an authoritative read, never from the hint, because the
  // hint carries no operator identity and a same-origin leftover from another
  // profile must not move a loaded record. With refetchOnForeground, a tab
  // coming back to the foreground re-reads too, because a backgrounded phone
  // tab may have been suspended while the event fired. A failed re-read keeps
  // the current record. Only a loaded service reacts (refresh() is a no-op
  // before load), and an unchanged revision publishes nothing.
  watchExternalChanges(options: Readonly<{ refetchOnForeground?: boolean }> = {}): () => void {
    if (typeof window === "undefined" || typeof document === "undefined") return () => undefined;
    const refetch = options.refetchOnForeground === true;
    const onStorage = (event: StorageEvent): void => {
      if (event.key !== null && event.key !== OPERATOR_PREFERENCES_HINT_KEY) return;
      void this.refresh();
    };
    const onForeground = (): void => {
      if (document.visibilityState === "visible") void this.refresh();
    };
    window.addEventListener("storage", onStorage);
    if (refetch) {
      document.addEventListener("visibilitychange", onForeground);
      window.addEventListener("focus", onForeground);
    }
    return () => {
      window.removeEventListener("storage", onStorage);
      document.removeEventListener("visibilitychange", onForeground);
      window.removeEventListener("focus", onForeground);
    };
  }

  // Re-reads the server record. Serialized behind writes so a stale GET can
  // never overtake a PUT's settlement; a no-op before the first load.
  refresh(): Promise<void> {
    if (this.loadPromise === undefined) return Promise.resolve();
    const operation = this.mutation.then(() => this.read(false), () => this.read(false));
    this.mutation = operation.then(() => "saved" as const, () => "saved" as const);
    return operation;
  }

  update(patch: OperatorPreferencePatch, preview?: OperatorPreferencePreviewToken): Promise<OperatorPreferenceOutcome> {
    const operation = this.mutation.then(() => this.write(patch), () => this.write(patch));
    const settled = operation.then(
      (outcome) => {
        this.settlePreview(preview);
        return outcome;
      },
      (error: unknown) => {
        this.settlePreview(preview);
        throw error;
      },
    );
    this.mutation = settled;
    return settled;
  }

  // Publish an in-document presentation intent without writing the local hint.
  // Every pane subscribed to this one service sees the face immediately; the
  // later stored publication writes the hint and therefore remains the sole
  // cross-tab signal.
  preview(patch: OperatorPreferencePatch): OperatorPreferencePreviewToken | undefined {
    if (Object.keys(patch).length !== 1 || patch.composerFontSize === undefined) return undefined;
    const preferences = this.merge(patch);
    if (preferences === undefined || !this.authoritative.record.available) return undefined;
    const token = Object.freeze({ id: ++this.previewSerial, kind: "composer-font-size" as const });
    this.composerPreview = Object.freeze({ token, value: preferences.composerFontSize });
    this.publishProjection();
    return token;
  }

  private publish(record: ParsedRecord, status: OperatorPreferenceStatus, message: string): void {
    this.authoritative = Object.freeze({ record, status, message });
    writeHint(this.storage, record.preferences);
    this.publishProjection();
  }

  private publishProjection(): void {
    const authority = this.authoritative;
    const preview = this.composerPreview;
    const preferences = preview === undefined
      ? authority.record.preferences
      : freezePreferences({ ...authority.record.preferences, composerFontSize: preview.value });
    this.current = Object.freeze({
      ...authority.record,
      preferences,
      status: preview === undefined ? authority.status : "loading",
      message: preview === undefined ? authority.message : "Saving preferences…",
      generation: this.current.generation + 1,
    });
    this.counters.publications += 1;
    for (const listener of [...this.listeners]) listener(this.current);
  }

  private settlePreview(token: OperatorPreferencePreviewToken | undefined): void {
    if (token === undefined || this.composerPreview?.token !== token) return;
    this.composerPreview = undefined;
    this.publishProjection();
  }

  private unavailable(preferences: OperatorPreferences = DEFAULT_OPERATOR_PREFERENCES): void {
    this.publish({ preferences: freezePreferences(preferences), revision: 0, stored: false, available: false }, "unavailable", UNAVAILABLE);
  }

  private async read(publishFailure: boolean): Promise<void> {
    this.counters.gets += 1;
    try {
      const response = await this.request({ method: "GET", cache: "no-store", credentials: "same-origin" });
      if (!response.ok) { if (publishFailure) this.unavailable(); return; }
      const record = parseRecord(await response.json(), response.headers.get("ETag"));
      if (record === undefined) { if (publishFailure) this.unavailable(); return; }
      // A refresh that finds the record unchanged publishes nothing: every
      // subscriber already holds it, and a publication is a real event to them.
      if (!publishFailure && record.revision === this.authoritative.record.revision && this.authoritative.status === "ready") return;
      this.publish(record, record.available ? "ready" : "unavailable", record.available ? "" : UNAVAILABLE);
    } catch {
      if (publishFailure) this.unavailable();
    }
  }

  private merge(
    patch: OperatorPreferencePatch,
    base: OperatorPreferences = this.authoritative.record.preferences,
  ): OperatorPreferences | undefined {
    let agentCommandsField: { agentCommands?: AgentCommands | null } = {};
    if (patch.agentCommands) {
      const computed = patch.agentCommands(base.agentCommands ?? null);
      if (computed === undefined) return undefined;
      agentCommandsField = { agentCommands: computed };
    } else if (base.agentCommands !== undefined) {
      agentCommandsField = { agentCommands: base.agentCommands };
    }
    const preferences = freezePreferences({
      version: 1,
      theme: patch.theme ?? base.theme,
      fontSize: patch.fontSize === undefined ? base.fontSize : patch.fontSize,
      composerFontSize: patch.composerFontSize ?? base.composerFontSize,
      terminalPosition: patch.terminalPosition ?? base.terminalPosition,
      terminalFont: patch.terminalFont ?? base.terminalFont,
      defaultSession: patch.defaultSession === undefined ? base.defaultSession : patch.defaultSession,
      newSessionSize: patch.newSessionSize ?? base.newSessionSize,
      startWorkspaceId: patch.startWorkspaceId === undefined ? base.startWorkspaceId : patch.startWorkspaceId,
      ...agentCommandsField,
    });
    return validPreferences(preferences) ? preferences : undefined;
  }

  private async write(patch: OperatorPreferencePatch): Promise<OperatorPreferenceOutcome> {
    await this.load();
    // A queued full-record write is rebased only on stored/server authority.
    // `current` may carry a newer composer preview whose owning write is still
    // behind this operation in the serial queue; persisting that projection
    // here would let the older operation steal the newer intent.
    const authority = this.authoritative.record;
    const next = this.merge(patch, authority.preferences);
    if (next === undefined) return "refused";
    if (!authority.available) {
      this.unavailable(next);
      return "unavailable";
    }
    // An older front door refuses a record with a field it does not know.
    if (patch.agentCommands && authority.preferences.agentCommands === undefined) return "refused";
    const revision = authority.revision;
    this.counters.puts += 1;
    // The attempt owns every fallible transport step; publication happens after
    // it, outside that catch. A subscriber that throws during the commit is a
    // subscriber fault, not a transport fault: catching it here would republish
    // "unavailable" at revision 0 over a record the server had already stored,
    // and the short-circuit above would then make every later save a page-only
    // no-op that never issues another PUT. The exception still leaves through
    // this same operation, so the direct caller keeps its synchronous-commit
    // rejection.
    const settlement = await this.attempt(next, revision, patch.agentCommands !== undefined);
    if (settlement.kind === "conflict") {
      this.counters.conflicts += 1;
      this.publish(settlement.record, "conflict", CONFLICT);
      return "conflict";
    }
    if (settlement.kind === "record") {
      const { record } = settlement;
      this.publish(record, record.available ? "ready" : "unavailable", record.available ? "" : UNAVAILABLE);
      return record.available ? "saved" : "unavailable";
    }
    this.unavailable(settlement.preferences);
    return "unavailable";
  }

  private async attempt(next: OperatorPreferences, revision: number, sendAgentCommands: boolean): Promise<WriteSettlement> {
    try {
      const tokenOrPromise = this.csrf();
      const token = typeof tokenOrPromise === "string" ? tokenOrPromise : await tokenOrPromise;
      const response = await this.request({
        method: "PUT",
        cache: "no-store",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          "X-Persea-CSRF": token,
          "If-Match": `"${revision}"`,
        },
        body: JSON.stringify({
          version: 1, theme: next.theme, font_size: next.fontSize, composer_font_size: next.composerFontSize,
          terminal_position: next.terminalPosition, terminal_font: next.terminalFont, default_session: next.defaultSession,
          new_session_size: next.newSessionSize, start_workspace_id: next.startWorkspaceId,
          // Left out of other saves: the front door then keeps the stored
          // commands, including any that this release cannot read.
          ...(sendAgentCommands && next.agentCommands ? { agent_commands: agentCommandsToWire(next.agentCommands) } : {}),
        }),
      });
      if (response.status === 412) {
        const record = parseRecord(await response.json(), response.headers.get("ETag"));
        // An unreadable conflict body carries no authority at all, so the page
        // falls back to the default record rather than the attempted value.
        return record === undefined
          ? { kind: "degraded", preferences: DEFAULT_OPERATOR_PREFERENCES }
          : { kind: "conflict", record };
      }
      if (!response.ok) return { kind: "degraded", preferences: next };
      const record = parseRecord(await response.json(), response.headers.get("ETag"));
      return record === undefined ? { kind: "degraded", preferences: next } : { kind: "record", record };
    } catch {
      return { kind: "degraded", preferences: next };
    }
  }

  private request(init: RequestInit): Promise<Response> {
    return this.fetcher("/api/preferences", init);
  }
}
