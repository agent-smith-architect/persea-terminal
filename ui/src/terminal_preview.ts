import { boundedFetch } from "./bounded_fetch";
import type { UnifiedTheme } from "./unified_themes";

export const PREVIEW_EYE_ICON_PATH = "M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Zm13 0a3 3 0 1 0-6 0 3 3 0 0 0 6 0";

export type SessionPreviewTarget = Readonly<{ realm: string; server: string; sessionId: string }>;
export type SessionPreview = Readonly<{
  rows: readonly string[];
  ansiRows: readonly string[];
  capturedAt: number;
  width: number;
  height: number;
  truncated: boolean;
}>;
export type SessionPreviewOutcome =
  | Readonly<{ ok: true; preview: SessionPreview; fetchedAt: number }>
  | Readonly<{ ok: false; message: string }>;

// Shared freshness window for passive sleeping-pane refreshes (5 minutes).
// Dashboard and sleeping workspace panes share one bounded in-memory snapshot
// cache so neither duplicates /api/session-previews traffic for the same session.
export const SLEEP_PREVIEW_STALE_MS = 5 * 60 * 1_000;
const MAX_CACHED_PREVIEWS = 64;

export type CachedSessionPreview = Readonly<{
  preview: SessionPreview;
  fetchedAt: number;
}>;

const previewCache = new Map<string, CachedSessionPreview>();
const previewCacheListeners = new Set<(key: string, entry: CachedSessionPreview) => void>();

export function previewCacheKey(session: SessionPreviewTarget): string {
  return `${session.realm}\0${session.server}\0${session.sessionId}`;
}

export function getCachedSessionPreview(
  session: SessionPreviewTarget,
  maxAgeMs?: number,
  now = Date.now(),
): CachedSessionPreview | undefined {
  const entry = previewCache.get(previewCacheKey(session));
  if (!entry) return undefined;
  if (maxAgeMs !== undefined && now - entry.fetchedAt > maxAgeMs) return undefined;
  return entry;
}

export function putCachedSessionPreview(
  session: SessionPreviewTarget,
  preview: SessionPreview,
  now = Date.now(),
): CachedSessionPreview {
  const key = previewCacheKey(session);
  const entry: CachedSessionPreview = Object.freeze({ preview, fetchedAt: now });
  // Refresh LRU insertion order and keep cache strictly bounded.
  previewCache.delete(key);
  previewCache.set(key, entry);
  while (previewCache.size > MAX_CACHED_PREVIEWS) {
    const oldest = previewCache.keys().next().value;
    if (oldest === undefined) break;
    previewCache.delete(oldest);
  }
  for (const listener of [...previewCacheListeners]) {
    try { listener(key, entry); } catch { /* isolate listener errors */ }
  }
  return entry;
}

export function onSessionPreviewCached(
  listener: (key: string, entry: CachedSessionPreview) => void,
): () => void {
  previewCacheListeners.add(listener);
  return () => { previewCacheListeners.delete(listener); };
}

export function invalidateCachedSessionPreview(session: SessionPreviewTarget): void {
  previewCache.delete(previewCacheKey(session));
}

export function clearSessionPreviewCache(): void {
  previewCache.clear();
}

function previewObject(value: unknown, label: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label} must be an object`);
  return value as Record<string, unknown>;
}
function previewArray(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`${label} must be an array`);
  return value;
}
function previewString(value: unknown, label: string): string {
  if (typeof value !== "string") throw new Error(`${label} must be a string`);
  return value;
}
function previewInteger(value: unknown, label: string, minimum = 0): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < minimum) throw new Error(`${label} must be an integer >= ${minimum}`);
  return value;
}
function previewBoolean(value: unknown, label: string): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value !== "boolean") throw new Error(`${label} must be a boolean`);
  return value;
}

/**
 * Strict parse of one on-demand pane preview, same discipline as
 * parseInventory: a wrong shape throws and renders as an error state, never as
 * partially-trusted content. Plain rows are always available. Bounded SGR
 * styling becomes text spans with bounded colors, never executable markup.
 */
export function parsePreview(value: unknown): SessionPreview {
  const v = previewObject(value, "preview");
  const rows = previewArray(v.rows, "preview.rows").map((row, i) => previewString(row, `preview.rows[${i}]`));
  if (rows.length > 41 || rows.join("\n").length > 8192) throw new Error("Preview exceeds its bounds");
  const ansiRows = previewArray(v.ansi_rows, "preview.ansi_rows").map((row, i) => previewString(row, `preview.ansi_rows[${i}]`));
  if (ansiRows.length !== rows.length || ansiRows.join("\n").length > 8192) throw new Error("Preview styling exceeds its bounds");
  return {
    rows,
    ansiRows,
    capturedAt: previewInteger(v.captured_at, "preview.captured_at", 1),
    width: previewInteger(v.width, "preview.width", 1),
    height: previewInteger(v.height, "preview.height", 1),
    truncated: previewBoolean(v.truncated, "preview.truncated"),
  };
}

// The preview is an authenticated GET carrying identity only, exactly like the
// adoption POST body: realm, server label, session ID — never depth or geometry.
export function previewRequestPath(session: SessionPreviewTarget): string {
  return `/api/session-previews?${new URLSearchParams({ realm: session.realm, server: session.server, session_id: session.sessionId }).toString()}`;
}

/**
 * Operator wording for a preview failure. The server sends a code from a
 * closed set and never free text; an unrecognised code falls back to a neutral
 * message rather than being shown raw.
 */
export function previewFailureMessage(code: string, status: number): string {
  switch (code.trim()) {
    case "session_gone": return "This session just ended.";
    case "server_unavailable": return "The tmux server is unavailable.";
    default:
      if (status === 429) return "Previews are refreshing too fast. Try again in a moment.";
      return status === 503 ? "The realm is unreachable." : "The preview could not be loaded.";
  }
}

export function formatPreviewMeta(preview: Pick<SessionPreview, "capturedAt" | "width" | "height" | "truncated">): string {
  const date = new Date(preview.capturedAt);
  const captured = Number.isNaN(date.valueOf()) ? String(preview.capturedAt) : date.toLocaleTimeString();
  return `${preview.width}×${preview.height} · captured ${captured}${preview.truncated ? " · truncated" : ""}`;
}

export async function fetchSessionPreview(
  session: SessionPreviewTarget,
  signal: AbortSignal,
  fetcher: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> = boundedFetch,
): Promise<SessionPreviewOutcome> {
  try {
    const response = await fetcher(previewRequestPath(session), {
      cache: "no-store",
      credentials: "same-origin",
      signal,
    });
    if (signal.aborted) throw new DOMException("preview aborted", "AbortError");
    if (!response.ok) {
      return Object.freeze({ ok: false, message: previewFailureMessage(await response.text().catch(() => ""), response.status) });
    }
    const preview = parsePreview(await response.json());
    if (signal.aborted) throw new DOMException("preview aborted", "AbortError");
    const entry = putCachedSessionPreview(session, preview);
    return Object.freeze({ ok: true, preview, fetchedAt: entry.fetchedAt });
  } catch (error) {
    if (signal.aborted || (error instanceof DOMException && error.name === "AbortError")) throw error;
    return Object.freeze({ ok: false, message: "The preview could not be loaded. Use its Refresh button to retry." });
  }
}

export type RenderTerminalPreviewOptions = Readonly<{
  /**
   * When true, renders strictly with stylesheet classes (zero inline `style`
   * attributes) while preserving bold/dim/italic/underline/strike/concealed
   * semantics for strict CSP surfaces such as sleeping workspace panes.
   */
  plainClassOnly?: boolean;
}>;

export function renderTrimmedTerminalPreview(
  screen: HTMLElement,
  preview: Pick<SessionPreview, "rows" | "ansiRows">,
  palette: UnifiedTheme,
  preserveScroll = false,
  options?: RenderTerminalPreviewOptions,
): void {
  const previousTop = screen.scrollTop;
  const previousLeft = screen.scrollLeft;
  const wasAtBottom = !preserveScroll || screen.scrollHeight - screen.clientHeight - previousTop <= 2;
  let end = preview.rows.length;
  while (end > 1 && preview.rows[end - 1]!.trim() === "") end -= 1;
  renderTerminalPreview(screen, preview.rows.slice(0, end), preview.ansiRows.slice(0, end), palette, options);
  if (wasAtBottom) {
    screen.scrollTop = screen.scrollHeight;
  } else {
    screen.scrollTop = Math.min(previousTop, Math.max(0, screen.scrollHeight - screen.clientHeight));
    screen.scrollLeft = previousLeft;
  }
}

type Color = number | readonly [number, number, number];
type Style = { foreground?: Color; background?: Color; bold?: boolean; dim?: boolean; italic?: boolean; underline?: boolean; inverse?: boolean; concealed?: boolean; strike?: boolean };
export type PreviewRun = Readonly<{ text: string; style: Readonly<Style> }>;
const SGR = /\x1b\[([0-9;:]{0,96})m/g;

function sgrStyle(style: Style, parameters: string): Style {
  const parts = parameters === "" ? [0] : parameters.split(";").map(part => part.includes(":") ? part : Number(part || "0"));
  const color = (values: readonly number[]): Color | undefined => values.length === 1 && values[0] >= 0 && values[0] <= 255 ? values[0]
    : values.length === 3 && values.every(value => Number.isInteger(value) && value >= 0 && value <= 255) ? [values[0], values[1], values[2]] : undefined;
  for (let i = 0; i < parts.length; i++) {
    const parameter = parts[i];
    if (typeof parameter === "string") {
      const fields = parameter.split(":"); const key = Number(fields[0]); const kind = Number(fields[1]);
      const values = kind === 2 ? fields.slice(fields.length === 6 ? 3 : 2).map(Number) : kind === 5 ? fields.slice(2).map(Number) : [];
      const value = color(values);
      if ((key === 38 || key === 48) && value !== undefined) style[key === 38 ? "foreground" : "background"] = value;
      continue;
    }
    if (parameter === 0) style = {};
    else if (parameter === 1) style.bold = true;
    else if (parameter === 2) style.dim = true;
    else if (parameter === 3) style.italic = true;
    else if (parameter === 4) style.underline = true;
    else if (parameter === 7) style.inverse = true;
    else if (parameter === 8) style.concealed = true;
    else if (parameter === 9) style.strike = true;
    else if (parameter === 22) { delete style.bold; delete style.dim; }
    else if (parameter === 23) delete style.italic;
    else if (parameter === 24) delete style.underline;
    else if (parameter === 27) delete style.inverse;
    else if (parameter === 28) delete style.concealed;
    else if (parameter === 29) delete style.strike;
    else if (parameter === 39) delete style.foreground;
    else if (parameter === 49) delete style.background;
    else if (parameter >= 30 && parameter <= 37) style.foreground = parameter - 30;
    else if (parameter >= 90 && parameter <= 97) style.foreground = parameter - 90 + 8;
    else if (parameter >= 40 && parameter <= 47) style.background = parameter - 40;
    else if (parameter >= 100 && parameter <= 107) style.background = parameter - 100 + 8;
    else if (parameter === 38 || parameter === 48) {
      const mode = parts[++i]; const size = mode === 2 ? 3 : mode === 5 ? 1 : 0;
      if (size === 0) continue;
      const values = parts.slice(i + 1, i + 1 + size);
      const value = values.every(value => typeof value === "number") ? color(values as number[]) : undefined;
      i += size;
      if (value !== undefined) style[parameter === 38 ? "foreground" : "background"] = value;
    }
  }
  return style;
}

/** SGR is interpreted as a small data format, never as HTML or a terminal. */
export function previewRuns(rows: readonly string[]): readonly PreviewRun[] {
  const source = rows.join("\n");
  if (rows.length > 41 || source.length > 8192) throw new Error("Preview exceeds its bounds");
  const runs: PreviewRun[] = []; let style: Style = {}; let offset = 0;
  const append = (text: string): void => {
    if (/\x1b|[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(text)) throw new Error("Invalid preview styling");
    if (text) runs.push({ text, style: { ...style } });
  };
  for (const match of source.matchAll(SGR)) {
    append(source.slice(offset, match.index));
    style = sgrStyle(style, match[1]); offset = match.index! + match[0].length;
  }
  append(source.slice(offset));
  return runs;
}

function cssColor(color: Color | undefined, palette: UnifiedTheme): string | undefined {
  if (color === undefined) return undefined;
  if (typeof color !== "number") return `rgb(${color.join(",")})`;
  if (color < 16) return palette.ansi[color];
  if (color >= 232) { const gray = 8 + (color - 232) * 10; return `rgb(${gray},${gray},${gray})`; }
  const n = color - 16; const channel = (level: number): number => level === 0 ? 0 : 55 + 40 * level;
  return `rgb(${channel(Math.floor(n / 36))},${channel(Math.floor(n / 6) % 6)},${channel(n % 6)})`;
}

export function renderTerminalPreview(
  screen: HTMLElement,
  rows: readonly string[],
  ansiRows: readonly string[],
  palette: UnifiedTheme,
  options?: RenderTerminalPreviewOptions,
): void {
  let runs: readonly PreviewRun[];
  try {
    runs = previewRuns(ansiRows);
    if (runs.map(run => run.text).join("") !== rows.join("\n")) throw new Error("Preview representations differ");
  } catch {
    // A malformed styling stream can only lose color. It cannot gain markup,
    // URLs, terminal side effects, or text different from the plain snapshot.
    screen.textContent = rows.join("\n").replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, ""); return;
  }
  const plainClassOnly = options?.plainClassOnly === true;
  const fragment = document.createDocumentFragment();
  for (const { text, style } of runs) {
    const span = document.createElement("span"); span.textContent = text;
    if (plainClassOnly) {
      if (style.bold) span.classList.add("persea-preview-bold");
      if (style.dim) span.classList.add("persea-preview-dim");
      if (style.italic) span.classList.add("persea-preview-italic");
      if (style.underline) span.classList.add("persea-preview-underline");
      if (style.strike) span.classList.add("persea-preview-strike");
      if (style.concealed) span.classList.add("persea-preview-concealed");
    } else {
      let foreground = cssColor(style.foreground, palette), background = cssColor(style.background, palette);
      if (style.inverse) [foreground, background] = [background ?? palette.background, foreground ?? palette.foreground];
      if (foreground) span.style.color = foreground;
      if (background) span.style.backgroundColor = background;
      if (style.bold) span.style.fontWeight = "700";
      if (style.dim) span.style.opacity = "0.7";
      if (style.italic) span.style.fontStyle = "italic";
      if (style.underline || style.strike) span.style.textDecoration = [style.underline ? "underline" : "", style.strike ? "line-through" : ""].filter(Boolean).join(" ");
      if (style.concealed) span.style.visibility = "hidden";
    }
    fragment.append(span);
  }
  if (rows.join("").trim() === "") fragment.append(document.createTextNode("(blank pane)"));
  screen.replaceChildren(fragment);
}
