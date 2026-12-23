// The document-global snippets / clips service.
//
// ONE service per document. It owns everything that is not pane-local: the
// `/api/snippets` transport, the single-flight poll loop, the authoritative
// snapshot every open sheet renders, and the device-local OSC 52 coalescer
// that publishes through the one distinguished `PUT /api/snippets/osc52`
// record. It owns NO terminal: it never selects a pane, never inserts, never
// focuses, and never touches geometry. Pane-local effects belong to the
// UnifiedTerminalPage that the operator actually tapped, reached through the
// UnifiedPaneController that owns it (clipboard integration law).
//
// Construction is inert: no request is made until a consumer retains the live
// state (retainLive) or performs a mutation, so building a service — or a
// controller that holds one — attaches, adopts, mints and navigates nothing.
//
// Every mutation goes through ONE secured requester (`send` below): same
// origin, credentials included, the CSRF header, the exact content type, and
// `cache: "no-store"` on every method. No other module in the UI fetches
// /api/snippets.
//
// Text above SNIPPET_INLINE_MAX_BYTES is uploaded raw, listed by size and
// preview only, and read on demand (`readText`), so polling stays small.

import { refreshCSRFToken } from "./csrf_refresh";
import { boundedFetch, boundedTransfer, boundedTransferBlob } from "./bounded_fetch";
import { isClipboardRetentionSeconds, type ClipboardRetentionSeconds } from "./clipboard_retention";

// --- Wire records ------------------------------------------------------------

export type SnippetKind = "snippet" | "clip";

/** A record exactly as the front door's list/mutation routes return it. */
export type SnippetRecord = Readonly<{
  id: string;
  kind: SnippetKind;
  label: string;
  body: string;
  pinned: boolean;
  origin: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
  expiresAt: string | null;
  retentionSeconds: ClipboardRetentionSeconds;
  /** Clips carry an 80-rune server-derived preview; snippets carry "". */
  preview: string;
  /**
   * Large text only (otherwise 0, "" and ""): `body` is empty, and these give
   * the text's size, hash and first visible characters. `readText` reads it.
   */
  bodyBytes: number;
  bodySHA256: string;
  bodyPreview: string;
}>;

/** The fixed id of the one global, server-owned OSC 52 record. */
export const OSC_SNIPPET_ID = "osc52";

/** Server limits, mirrored so the UI can state them; the server is authority. */
export const SNIPPET_BODY_MAX_BYTES = 16 << 20;
export const SNIPPET_BODY_MAX_LABEL = "16 MB";
/** Text up to this size travels inside the list and JSON requests. */
export const SNIPPET_INLINE_MAX_BYTES = 16 << 10;
/** An edit or OSC 52 copy is JSON, which the server bounds more tightly. */
export const SNIPPET_JSON_BODY_MAX_BYTES = 1 << 20;
export const SNIPPET_JSON_BODY_MAX_LABEL = "1 MB";
export const SNIPPET_MAX_SNIPPETS = 256;
export const SNIPPET_CLIP_RING = 20;
export const SNIPPET_LABEL_MAX_RUNES = 64;
export const SNIPPET_ORIGIN_MAX_RUNES = 32;

/** How long a device-local OSC 52 value is coalesced before it is published. */
export const OSC_QUIESCENCE_MS = 750;
/** The poll cadence while a view is retained live in a visible document. */
export const SNIPPET_POLL_MS = 4_000;

// --- Snapshot ----------------------------------------------------------------

export type SnippetStatus = "idle" | "loading" | "ready" | "unavailable";

/**
 * The authoritative view every subscriber renders. `snippets` and `clips`
 * keep the server's order (pinned first, then updated_at descending); the
 * distinguished OSC record is split out so a manual clip and the automatic
 * one are never confused for each other.
 */
/**
 * One outstanding device-clipboard delivery. `body` is the authority: it is
 * the immutable value the clipboard still owes, so an acknowledgement can
 * only be honoured by a copy that actually put THAT string on the clipboard.
  * `revision` is the OSC publication response's revision (0 when an older
  * response omitted it), never the revision of a canonical list item.
 */
export type ClipboardHandoff = Readonly<{
  body: string;
  revision: number;
}>;

export type SnippetSnapshot = Readonly<{
  status: SnippetStatus;
  snippets: readonly SnippetRecord[];
  clips: readonly SnippetRecord[];
  osc: SnippetRecord | undefined;
  /**
   * The last OSC 52 value reached the clips store but not this device's
   * system clipboard (iOS refuses writeText without a gesture). The clip row
   * is then the delivery and its Copy button is the tap.
   *
   * this names the EXACT value still owed to the clipboard, not a
   * bare flag. A bare flag let any successful copy retire it — a manual clip,
   * or a stale OSC row from before a newer failure — so the operator could be
   * told the automatic value had arrived when a different string had.
   */
  clipboardHandoff: ClipboardHandoff | undefined;
  /** Increments on every completed poll; lets a gate pin poll completion. */
  generation: number;
}>;

const EMPTY_SNAPSHOT: SnippetSnapshot = Object.freeze({
  status: "idle" as SnippetStatus,
  snippets: Object.freeze([]) as readonly SnippetRecord[],
  clips: Object.freeze([]) as readonly SnippetRecord[],
  osc: undefined,
  clipboardHandoff: undefined,
  generation: 0,
});

/**
 * What a mutation did, in the operator's terms. Every non-"ok" outcome has
 * one fixed sentence in the page's refusal table and removes the optimistic
 * row that was rendered for it — there is never a phantom item.
 */
export type SnippetOutcome =
  | "ok"
  | "conflict"
  | "full"
  | "too_large"
  | "unavailable"
  | "refused"
  | "unreachable";

// --- Pure helpers (unit-pinned) ---------------------------------------------

/**
 * Whether text is over a UTF-8 byte limit. A UTF-16 unit is one to three
 * bytes, so most answers need no encoding.
 */
export function exceedsUTF8Bytes(text: string, maxBytes: number): boolean {
  if (text.length > maxBytes) return true;
  return text.length * 3 > maxBytes && new TextEncoder().encode(text).length > maxBytes;
}

// eslint-disable-next-line no-control-regex
const UNSUPPORTED_SNIPPET_CHARACTER = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\ufffd]/;

/**
 * Classifies whether a body satisfies the server's closed storage grammar:
 * 1 byte to 16 MiB of valid UTF-8 whose only control runes are \n and \t (no
 * U+FFFD).
 */
export function classifySnippetBody(body: string): "ok" | "empty" | "too_large" | "unsupported" {
  if (body === "") return "empty";
  if (exceedsUTF8Bytes(body, SNIPPET_BODY_MAX_BYTES)) return "too_large";
  return UNSUPPORTED_SNIPPET_CHARACTER.test(body) ? "unsupported" : "ok";
}

/**
 * Whether a body is storable at all: the server's closed grammar is up to
 * 16 MiB of valid UTF-8 whose only control runes are \n and \t. A body outside it
 * can only ever produce a 400, so the client never spends a request on one —
 * and it never rewrites the operator's (or the pane's) bytes to make it fit.
 */
export function isStorableSnippetBody(body: string): boolean {
  return classifySnippetBody(body) === "ok";
}

/** A label the server accepts, derived from a body's first visible line. */
export function snippetLabelFromBody(body: string): string {
  const firstLine = body.split("\n").find((line) => line.trim() !== "") ?? "";
  const collapsed = firstLine.replace(/\t/g, " ").replace(/\s+/g, " ").trim();
  const runes = Array.from(collapsed);
  const label = runes.length > SNIPPET_LABEL_MAX_RUNES
    ? runes.slice(0, SNIPPET_LABEL_MAX_RUNES - 1).join("").trimEnd() + "…"
    : collapsed;
  return label;
}

/** An origin the server accepts: sanitized presentation metadata, never authority. */
export function sanitizeSnippetOrigin(value: string): string {
  // eslint-disable-next-line no-control-regex
  const runes = Array.from(value.replace(/[\u0000-\u001f\u007f-\u009f]/g, "").trim());
  const origin = runes.slice(0, SNIPPET_ORIGIN_MAX_RUNES).join("").trim();
  // The reserved token names the distinguished record and is refused as an
  // origin everywhere; a device that reports it gets no origin at all.
  return origin === OSC_SNIPPET_ID ? "" : origin;
}

export type OSC52Verdict =
  | Readonly<{ kind: "ignore"; reason: "read" | "selection" | "base64" | "utf8" | "oversize" | "grammar" | "malformed" }>
  | Readonly<{ kind: "write"; body: string }>;

/**
 * The longest padded base64 that can decode to SNIPPET_JSON_BODY_MAX_BYTES:
 * 4 * ceil(1048576 / 3) = 1398104 characters. clipboard-decoded-byte-cap: the pinned xterm parser
 * accepts up to 10,000,000 payload characters, every one of them chosen by
 * whatever is running in the pane, so the bound has to be applied to the
 * ENCODED length before atob decodes and allocates. Checking only the decoded
 * length still lets a pane force multi-megabyte work on a phone.
 */
export const OSC_BASE64_MAX_CHARS = 4 * Math.ceil(SNIPPET_JSON_BODY_MAX_BYTES / 3);

/**
 * The EXACT decoded size of a grammar-valid base64 string, computed from the
 * string alone: every four characters carry three bytes, less one byte per
 * `=` of padding. Callers must have validated the grammar first — padding is
 * only meaningful on a well-formed encoding.
 */
function decodedBase64Length(value: string): number {
  const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
  return (value.length / 4) * 3 - padding;
}

/**
 * `"oversize"` and `"malformed"` are distinguished so the parser can report
 * the honest reason without re-testing the payload.
 */
type Base64Decoded = Uint8Array | "oversize" | "malformed";

function decodeBase64Bytes(value: string): Base64Decoded {
  if (value.length > OSC_BASE64_MAX_CHARS) return "oversize";
  if (value.length === 0 || value.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return "malformed";
  // 1,048,576 and 1,048,577 bytes encode to the SAME 1,398,104 characters, so
  // the coarse character cap above cannot separate them — only the padding
  // can. Decide the exact decoded size here, so a body one byte over the cap
  // is refused without atob ever allocating for it. This is the single
  // authority on the byte cap: there is deliberately no second check after
  // atob, because a check that can never fire cannot detect a regression anything.
  if (decodedBase64Length(value) > SNIPPET_JSON_BODY_MAX_BYTES) return "oversize";
  let binary: string;
  try {
    binary = atob(value);
  } catch {
    return "malformed";
  }
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index) & 0xff;
  return bytes;
}

/**
 * The OSC 52 parser contract. `data` is everything after
 * `ESC ] 52 ;`. A READ (`?`), an unknown selection, malformed base64, a
 * decoded value over 1 MiB, non-fatal-decodable UTF-8, and a body outside
 * the store's grammar are all *ignored*: the caller swallows them with `true`
 * and emits no reply — zero onData, zero wire bytes, zero persistence. Only
 * selections `c` and `p` write.
 */
export function parseOSC52(data: string): OSC52Verdict {
  const separator = data.indexOf(";");
  if (separator < 0) return Object.freeze({ kind: "ignore" as const, reason: "malformed" as const });
  const selection = data.slice(0, separator);
  const payload = data.slice(separator + 1);
  if (payload === "?") return Object.freeze({ kind: "ignore" as const, reason: "read" as const });
  if (selection !== "c" && selection !== "p") return Object.freeze({ kind: "ignore" as const, reason: "selection" as const });
  // the coarse character cap is applied FIRST, so a multi-megabyte
  // payload is refused before even the grammar regex runs over it. The exact
  // byte cap then falls out of the padding, still before atob.
  if (payload.length > OSC_BASE64_MAX_CHARS) return Object.freeze({ kind: "ignore" as const, reason: "oversize" as const });
  const decoded = decodeBase64Bytes(payload);
  if (decoded === "oversize") return Object.freeze({ kind: "ignore" as const, reason: "oversize" as const });
  if (decoded === "malformed") return Object.freeze({ kind: "ignore" as const, reason: "base64" as const });
  const bytes = decoded;
  let body: string;
  try {
    // Fatal UTF-8, never atob's Latin-1 string: the upstream clipboard addon
    // corrupts non-ASCII exactly by storing that (xterm.js #6000).
    body = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return Object.freeze({ kind: "ignore" as const, reason: "utf8" as const });
  }
  if (!isStorableSnippetBody(body)) return Object.freeze({ kind: "ignore" as const, reason: "grammar" as const });
  return Object.freeze({ kind: "write" as const, body });
}

// --- Record parsing ----------------------------------------------------------

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/**
 * Parses one wire record under the server's closed grammar. A record that
 * does not satisfy it fails the whole response closed: a partially rendered
 * list would tell the operator something the store does not hold.
 */
function parseRecord(value: unknown): SnippetRecord | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  const wire = value as Record<string, unknown>;
  const id = asString(wire.id);
  const kind = asString(wire.kind);
  const body = asString(wire.body);
  const label = asString(wire.label);
  const origin = asString(wire.origin);
  const createdAt = asString(wire.created_at);
  const updatedAt = asString(wire.updated_at);
  const revision = wire.revision;
  if (id === undefined || body === undefined || label === undefined || origin === undefined) return undefined;
  if (createdAt === undefined || updatedAt === undefined) return undefined;
  if (!Number.isFinite(Date.parse(createdAt)) || !Number.isFinite(Date.parse(updatedAt))) return undefined;
  if (kind !== "snippet" && kind !== "clip") return undefined;
  if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 1) return undefined;
  if (typeof wire.pinned !== "boolean") return undefined;
  if (!(id === OSC_SNIPPET_ID || /^[0-9a-f]{32}$/.test(id))) return undefined;
  const expires = wire.expires_at;
  const expiresAt = expires === null || expires === undefined ? null : asString(expires);
  if (expiresAt === undefined) return undefined;
  if (expiresAt !== null && (!Number.isFinite(Date.parse(expiresAt)) || Date.parse(expiresAt) <= Date.parse(createdAt))) return undefined;
  // Older stores omitted policy metadata: dated records used thirty minutes,
  // and permanent records had no expiry. Kind no longer determines retention.
  const retentionSeconds = wire.retention_seconds === undefined ? (expiresAt === null ? 0 : 1800) : wire.retention_seconds;
  if (!isClipboardRetentionSeconds(retentionSeconds) || (retentionSeconds === 0) !== (expiresAt === null)) return undefined;
  const preview = wire.preview === undefined ? "" : asString(wire.preview);
  if (preview === undefined) return undefined;
  const bodyBytes = wire.body_bytes ?? 0;
  const bodySHA256 = asString(wire.body_sha256 ?? "");
  const bodyPreview = asString(wire.body_preview ?? "");
  if (typeof bodyBytes !== "number" || !Number.isSafeInteger(bodyBytes) || bodyBytes < 0 || bodySHA256 === undefined || bodyPreview === undefined) return undefined;
  if (bodyBytes === 0 ? bodySHA256 !== "" || bodyPreview !== "" : body !== "" || !/^[0-9a-f]{64}$/.test(bodySHA256)) return undefined;
  return Object.freeze({
    id, kind, label, body, origin, revision, createdAt, updatedAt, expiresAt, retentionSeconds, preview, bodyBytes, bodySHA256, bodyPreview,
    pinned: wire.pinned,
  });
}

function parseList(value: unknown): readonly SnippetRecord[] | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  const items = (value as Record<string, unknown>).items;
  if (!Array.isArray(items)) return undefined;
  const out: SnippetRecord[] = [];
  for (const item of items) {
    const record = parseRecord(item);
    if (record === undefined) return undefined;
    out.push(record);
  }
  return Object.freeze(out);
}

// --- The service -------------------------------------------------------------

export type SnippetSubscription = Readonly<{ dispose(): void }>;

/**
 * The surface a pane consumes. A page depends on this, never on the concrete
 * service, so a unit test can drive one without a document.
 */
export type SnippetServicePort = Readonly<{
  subscribe(listener: (snapshot: SnippetSnapshot) => void): SnippetSubscription;
  /** Marks a view as needing live data. Polling pauses in hidden documents. */
  retainLive(): SnippetSubscription;
  refresh(): Promise<void>;
  createSnippet(label: string, body: string): Promise<SnippetOutcome>;
  createClip(body: string, seconds?: ClipboardRetentionSeconds): Promise<SnippetOutcome>;
  updateText(record: SnippetRecord, body: string): Promise<SnippetOutcome>;
  /** An item's exact text; rejects with SnippetTextError. */
  readText(record: SnippetRecord): Promise<string>;
  setRetention(record: SnippetRecord, seconds: ClipboardRetentionSeconds): Promise<SnippetOutcome>;
  setPinned(record: SnippetRecord, pinned: boolean): Promise<SnippetOutcome>;
  remove(record: SnippetRecord): Promise<SnippetOutcome>;
  /** Device-local OSC 52 publication: latest value wins, coalesced. */
  publishOSC(body: string): void;
  /**
   * a trusted Copy that reached the system clipboard clears the
   * shared "tap Copy for this device" state — but only if it copied the exact
   * body still outstanding. Only an actual successful writeText may retire
   * it, never a render, and never a copy of some other value.
   */
  acknowledgeClipboard(body: string): void;
  snapshot(): SnippetSnapshot;
  stats(): SnippetStats;
}>;

export type SnippetStats = Readonly<{
  polls: number;
  requests: number;
  oscPuts: number;
  oscCoalesced: number;
  concurrentPolls: number;
  /** reads that started after a mutation response, to reconcile it. */
  reconcilingReads: number;
}>;

type Timer = ReturnType<typeof setTimeout>;

/** Why a large item's text could not be read. */
export class SnippetTextError extends Error {
  constructor(readonly reason: "gone" | "changed" | "unavailable") { super("Shared text could not be read"); }
}

export type SnippetServiceOptions = Readonly<{
  document?: Document;
  fetch?: (input: string, init: RequestInit) => Promise<Response>;
  csrf?: () => string | Promise<string>;
  clipboard?: Readonly<{ writeText(text: string): Promise<void> }> | undefined;
  origin?: string;
  pollIntervalMs?: number;
  oscQuiescenceMs?: number;
  setTimer?: (handler: () => void, ms: number) => Timer;
  clearTimer?: (timer: Timer) => void;
}>;

export class SnippetService implements SnippetServicePort {
  private readonly listeners = new Set<(snapshot: SnippetSnapshot) => void>();
  private current: SnippetSnapshot = EMPTY_SNAPSHOT;
  private live = 0;
  private pollTimer: Timer | undefined;
  private inFlight: Promise<void> | undefined;
  private pendingOSC: Readonly<{ body: string; serial: number }> | undefined;
  private oscTimer: Timer | undefined;
  private pendingLocalOSC: Readonly<{ body: string; serial: number }> | undefined;
  private localOSCScheduled = false;
  private localOSCInFlight = false;
  private localOSCSerial = 0;
  private lastLocalOSCSuccessSerial = 0;
  private localOSCOutcome: Readonly<{ serial: number; ok: boolean }> | undefined;
  private lastCommittedOSC: Readonly<{ serial: number; body: string; revision: number }> | undefined;
  private acknowledgedOSC: Readonly<{ body: string; serial: number }> | undefined;
  private readonly lifetimeAbort = new AbortController();
  private disposed = false;
  private readonly counters = { polls: 0, requests: 0, oscPuts: 0, oscCoalesced: 0, concurrentPolls: 0, reconcilingReads: 0 };
  /** the single owner of OSC publication. At most one PUT is ever live. */
  private oscInFlight = false;
  private pollsInFlight = 0;
  private readonly fetcher: (input: string, init: RequestInit) => Promise<Response>;
  /** The same requester with the longer deadline a file transfer needs. */
  private readonly transfer: (input: string, init: RequestInit) => Promise<Response>;
  /** For boundedTransferBlob, which applies that deadline itself. */
  private readonly blobFetcher: (input: string, init: RequestInit) => Promise<Response>;
  private readonly csrf: () => string | Promise<string>;
  private readonly clipboard: Readonly<{ writeText(text: string): Promise<void> }> | undefined;
  private readonly origin: string;
  private readonly pollIntervalMs: number;
  private readonly oscQuiescenceMs: number;
  private readonly setTimer: (handler: () => void, ms: number) => Timer;
  private readonly clearTimer: (timer: Timer) => void;
  private readonly visibilityDocument: Document | undefined;
  private readonly visibilityChanged = (): void => {
    this.cancelPoll();
    if (this.disposed || this.live === 0 || this.visibilityDocument?.visibilityState === "hidden") return;
    void this.refresh().finally(() => this.schedulePoll());
  };

  constructor(options: SnippetServiceOptions = {}) {
    this.fetcher = options.fetch ?? boundedFetch;
    this.transfer = options.fetch ?? boundedTransfer;
    this.blobFetcher = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
    this.csrf = options.csrf ?? (() => refreshCSRFToken(undefined, this.fetcher));
    this.clipboard = options.clipboard;
    this.origin = sanitizeSnippetOrigin(options.origin ?? "");
    this.pollIntervalMs = options.pollIntervalMs ?? SNIPPET_POLL_MS;
    this.oscQuiescenceMs = options.oscQuiescenceMs ?? OSC_QUIESCENCE_MS;
    this.setTimer = options.setTimer ?? ((handler, ms) => setTimeout(handler, ms));
    this.clearTimer = options.clearTimer ?? ((timer) => clearTimeout(timer));
    this.visibilityDocument = options.document ?? (typeof document === "undefined" ? undefined : document);
    this.visibilityDocument?.addEventListener("visibilitychange", this.visibilityChanged);
  }

  snapshot(): SnippetSnapshot {
    return this.current;
  }

  stats(): SnippetStats {
    return Object.freeze({ ...this.counters });
  }

  /**
   * Subscribes and delivers the CURRENT snapshot synchronously, so a pane
   * created after the service already has state renders that state before its
   * first presentation fit rather than a blank list that fills in later.
   */
  subscribe(listener: (snapshot: SnippetSnapshot) => void): SnippetSubscription {
    this.listeners.add(listener);
    listener(this.current);
    return Object.freeze({
      dispose: () => {
        this.listeners.delete(listener);
      },
    });
  }

  retainLive(): SnippetSubscription {
    this.live += 1;
    if (this.live === 1 && !this.disposed && this.visibilityDocument?.visibilityState !== "hidden") {
      void this.refresh();
      this.schedulePoll();
    }
    let released = false;
    return Object.freeze({
      dispose: () => {
        if (released) return;
        released = true;
        this.live -= 1;
        if (this.live === 0) this.cancelPoll();
      },
    });
  }

  /**
   * One poll, single-flight: a caller that arrives while a poll is running
   * joins it. Six panes with an open list therefore produce ONE request, and
   * a slow response admits no overlapping poll.
   */
  refresh(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    const running = this.inFlight;
    if (running) return running;
    const poll = this.poll().finally(() => {
      this.inFlight = undefined;
    });
    this.inFlight = poll;
    return poll;
  }

  /**
   * a read that is guaranteed to have STARTED after this call, used to
   * reconcile a settled mutation.
   *
   * `refresh()` joins whatever GET is already running, which is right for a
   * poll and WRONG here: a GET that began before the mutation carries
   * pre-mutation authority, so joining it would drop the optimistic row and
   * report "saved" while still rendering the old list. So any in-flight read
   * is awaited and discarded first; only then is a fresh read taken.
   */
  private async reconcileAfterMutation(): Promise<void> {
    if (this.disposed) return;
    const stale = this.inFlight;
    // Its outcome is irrelevant — it is the wrong read by construction.
    if (stale) await stale.catch(() => undefined);
    if (this.disposed) return;
    this.counters.reconcilingReads += 1;
    await this.refresh().catch(() => undefined);
  }

  private async poll(): Promise<void> {
    this.pollsInFlight += 1;
    this.counters.concurrentPolls = Math.max(this.counters.concurrentPolls, this.pollsInFlight);
    if (this.current.status === "idle") this.publish({ status: "loading" });
    try {
      const response = await this.send("/api/snippets", "GET");
      this.counters.polls += 1;
      if (!response.ok) {
        this.publish({ status: "unavailable", snippets: [], clips: [], osc: undefined });
        return;
      }
      const parsed = parseList(await response.json().catch(() => undefined));
      if (parsed === undefined) {
        this.publish({ status: "unavailable", snippets: [], clips: [], osc: undefined });
        return;
      }
      const snippets = parsed.filter((record) => record.kind === "snippet");
      const clips = parsed.filter((record) => record.kind === "clip" && record.id !== OSC_SNIPPET_ID);
      const osc = parsed.find((record) => record.id === OSC_SNIPPET_ID);
      this.publish({
        status: "ready",
        snippets: Object.freeze(snippets),
        clips: Object.freeze(clips),
        osc,
        generation: this.current.generation + 1,
      });
    } catch {
      this.publish({ status: "unavailable", snippets: [], clips: [], osc: undefined });
    } finally {
      this.pollsInFlight -= 1;
    }
  }

  private schedulePoll(): void {
    this.cancelPoll();
    if (this.disposed || this.live === 0 || this.visibilityDocument?.visibilityState === "hidden") return;
    this.pollTimer = this.setTimer(() => {
      this.pollTimer = undefined;
      if (this.disposed || this.live === 0 || this.visibilityDocument?.visibilityState === "hidden") return;
      void this.refresh().finally(() => this.schedulePoll());
    }, this.pollIntervalMs);
  }

  private cancelPoll(): void {
    if (this.pollTimer !== undefined) {
      this.clearTimer(this.pollTimer);
      this.pollTimer = undefined;
    }
  }

  private publish(patch: Partial<SnippetSnapshot>): void {
    this.current = Object.freeze({ ...this.current, ...patch });
    for (const listener of Array.from(this.listeners)) listener(this.current);
  }

  // --- mutations -------------------------------------------------------------

  async createSnippet(label: string, body: string): Promise<SnippetOutcome> {
    return this.mutate("/api/snippets", "POST", { kind: "snippet", label, body, pinned: false, ...(this.origin ? { origin: this.origin } : {}) });
  }

  async createClip(body: string, seconds?: ClipboardRetentionSeconds): Promise<SnippetOutcome> {
    if (seconds !== undefined && !isClipboardRetentionSeconds(seconds)) return "refused";
    if (exceedsUTF8Bytes(body, SNIPPET_INLINE_MAX_BYTES)) {
      return this.mutate("/api/snippets/text", "POST", new Blob([body], { type: "text/plain" }), undefined, {
        ...(seconds === undefined ? {} : { "X-Persea-Clipboard-Retention": String(seconds) }),
        ...(this.origin ? { "X-Persea-Clipboard-Origin": this.origin } : {}),
      });
    }
    return this.mutate("/api/snippets", "POST", { kind: "clip", body, ...(seconds === undefined ? {} : { retention_seconds: seconds }), ...(this.origin ? { origin: this.origin } : {}) });
  }

  async updateText(record: SnippetRecord, body: string): Promise<SnippetOutcome> {
    if (exceedsUTF8Bytes(body, SNIPPET_JSON_BODY_MAX_BYTES)) return "too_large";
    if (!isStorableSnippetBody(body)) return "refused";
    const label = snippetLabelFromBody(body);
    // Whitespace remains valid content. Preserve a legacy snippet's label
    // when there is no visible line from which to derive a replacement.
    return this.mutate(`/api/snippets/${record.id}`, "PATCH", { body, ...(record.kind === "snippet" && label ? { label } : {}), revision: record.revision });
  }

  async readText(record: SnippetRecord): Promise<string> {
    if (record.bodyBytes === 0) return record.body;
    if (this.disposed) throw new SnippetTextError("unavailable");
    this.counters.requests += 1;
    let result: Awaited<ReturnType<typeof boundedTransferBlob>>;
    try {
      result = await boundedTransferBlob(
        snippetTextURL(record),
        { method: "GET", cache: "no-store", credentials: "same-origin", headers: {}, signal: this.lifetimeAbort.signal },
        (input, init) => this.blobFetcher(String(input), init ?? {}),
      );
    } catch {
      throw new SnippetTextError("unavailable");
    }
    if (result.response.status === 404) throw new SnippetTextError("gone");
    if (!result.response.ok) throw new SnippetTextError("unavailable");
    // Another device may have edited the item since this record was listed.
    if (result.blob.size !== record.bodyBytes) {
      void this.refresh();
      throw new SnippetTextError("changed");
    }
    return result.blob.text();
  }

  async setRetention(record: SnippetRecord, seconds: ClipboardRetentionSeconds): Promise<SnippetOutcome> {
    if (!isClipboardRetentionSeconds(seconds)) return "refused";
    return this.mutate(`/api/snippets/${record.id}`, "PATCH", { retention_seconds: seconds, revision: record.revision });
  }

  async setPinned(record: SnippetRecord, pinned: boolean): Promise<SnippetOutcome> {
    return this.mutate(`/api/snippets/${record.id}`, "PATCH", { pinned, revision: record.revision });
  }

  async remove(record: SnippetRecord): Promise<SnippetOutcome> {
    return this.mutate(`/api/snippets/${record.id}`, "DELETE", { revision: record.revision });
  }

  /**
   * Handles an incoming OSC 52 clipboard write:
   * - Writes to the device-local clipboard immediately (microtask-coalesced so
   *   synchronous bursts settle in a single write with zero server/timer delay).
   * - Independently coalesces the shared-clipboard `PUT /api/snippets/osc52`
   *   sync on the bounded `oscQuiescenceMs` window so a flooding pane spends at
   *   most one HTTP request per window.
   */
  publishOSC(body: string): void {
    if (this.disposed || !isStorableSnippetBody(body)) return;
    const serial = ++this.localOSCSerial;
    const item = Object.freeze({ body, serial });
    this.pendingLocalOSC = item;
    this.scheduleLocalOSC();
    if (this.pendingOSC !== undefined) this.counters.oscCoalesced += 1;
    this.pendingOSC = item;
    this.armOSC();
  }

  private scheduleLocalOSC(): void {
    if (this.disposed || !this.clipboard || this.localOSCScheduled || this.localOSCInFlight) return;
    this.localOSCScheduled = true;
    queueMicrotask(() => {
      this.localOSCScheduled = false;
      void this.drainLocalOSC();
    });
  }

  private async drainLocalOSC(): Promise<void> {
    if (this.disposed || !this.clipboard || this.localOSCInFlight) return;
    const item = this.pendingLocalOSC;
    this.pendingLocalOSC = undefined;
    if (item === undefined) return;
    this.localOSCInFlight = true;
    try {
      await this.clipboard.writeText(item.body);
      if (!this.disposed) {
        if (item.serial > this.lastLocalOSCSuccessSerial) {
          this.lastLocalOSCSuccessSerial = item.serial;
        }
        if (this.localOSCOutcome === undefined || item.serial >= this.localOSCOutcome.serial) {
          this.localOSCOutcome = Object.freeze({ serial: item.serial, ok: true });
        }
      }
    } catch {
      if (!this.disposed && (this.localOSCOutcome === undefined || item.serial >= this.localOSCOutcome.serial)) {
        this.localOSCOutcome = Object.freeze({ serial: item.serial, ok: false });
      }
    } finally {
      this.localOSCInFlight = false;
    }
    if (!this.disposed) {
      this.reconcileOSCHandoff();
      if (this.pendingLocalOSC !== undefined) this.scheduleLocalOSC();
    }
  }

  private reconcileOSCHandoff(): void {
    if (this.disposed) return;
    const committed = this.lastCommittedOSC;
    if (!committed) return;
    if (this.lastLocalOSCSuccessSerial >= committed.serial) {
      if (this.current.clipboardHandoff !== undefined) this.publish({ clipboardHandoff: undefined });
      return;
    }
    if (this.acknowledgedOSC && this.acknowledgedOSC.body === committed.body && this.acknowledgedOSC.serial >= committed.serial) {
      if (this.current.clipboardHandoff !== undefined) this.publish({ clipboardHandoff: undefined });
      return;
    }
    const needHandoff = !this.clipboard
      || (
        !this.localOSCInFlight
        && this.pendingLocalOSC === undefined
        && this.localOSCOutcome !== undefined
        && this.localOSCOutcome.serial >= committed.serial
        && !this.localOSCOutcome.ok
      );
    if (!needHandoff) return;
    const prev = this.current.clipboardHandoff;
    if (prev?.body === committed.body && prev.revision === committed.revision) return;
    this.publish({
      clipboardHandoff: Object.freeze({ body: committed.body, revision: committed.revision }),
    });
  }

  /**
   * publication has ONE owner. The window is armed only when no PUT is
   * live; while one is unresolved every later value collapses into
   * `pendingOSC`, and the newest survivor is published after that PUT settles.
   * Two PUTs are therefore never live together, so an older one can never
   * commit after a newer one and overwrite both the distinguished record and
   * the device clipboard.
   */
  private armOSC(): void {
    if (this.disposed || this.oscTimer !== undefined || this.oscInFlight) return;
    this.oscTimer = this.setTimer(() => {
      this.oscTimer = undefined;
      void this.drainOSC();
    }, this.oscQuiescenceMs);
  }

  private async drainOSC(): Promise<void> {
    if (this.disposed || this.oscInFlight) return;
    const item = this.pendingOSC;
    this.pendingOSC = undefined;
    if (item === undefined) return;
    this.oscInFlight = true;
    try {
      await this.flushOSC(item);
    } finally {
      this.oscInFlight = false;
    }
    // A newer value arrived while that PUT was unresolved: it is the only one
    // that survived, and it starts its own bounded window now.
    if (!this.disposed && this.pendingOSC !== undefined) this.armOSC();
  }

  private async flushOSC(item: Readonly<{ body: string; serial: number }>): Promise<void> {
    this.counters.oscPuts += 1;
    // No If-Match: the last committed write wins for the
    // distinguished record, and device-local coalescing is this client's job.
    let publicationRevision = 0;
    const outcome = await this.mutate("/api/snippets/osc52", "PUT", { body: item.body, ...(this.origin ? { origin: this.origin } : {}) }, (value) => {
      const record = parseRecord(value);
      // A large item's response carries no text to compare.
      if (record?.id === OSC_SNIPPET_ID && (record.bodyBytes > 0 || record.body === item.body)) publicationRevision = record.revision;
    });
    if (outcome !== "ok" || this.disposed) return;
    // Always retain the latest committed server record so a subsequent failed
    // PUT for a newer value does not lose the committed fallback hand-off.
    if (this.lastCommittedOSC === undefined || item.serial >= this.lastCommittedOSC.serial) {
      this.lastCommittedOSC = Object.freeze({ serial: item.serial, body: item.body, revision: publicationRevision });
    }
    this.reconcileOSCHandoff();
  }

  /**
   * retire the "tap Copy for this device" state, and ONLY for the
   * value it is about. Called after a real `writeText` resolved from a
   * trusted gesture, with the body that write actually put on the clipboard.
   * A manual clip, or an older OSC row copied after a newer failure, carries
   * a different body and therefore cannot clear the hand-off. (A copy whose
   * body happens to equal the outstanding one DOES clear it — the clipboard
   * then genuinely holds the owed value, whichever row produced it.)
   */
  acknowledgeClipboard(body: string): void {
    if (this.disposed) return;
    this.acknowledgedOSC = Object.freeze({ body, serial: this.localOSCSerial });
    const outstanding = this.current.clipboardHandoff;
    if (outstanding !== undefined && outstanding.body === body) this.publish({ clipboardHandoff: undefined });
  }

  private async mutate(path: string, method: string, body: unknown, accepted?: (value: unknown) => void, headers: Record<string, string> = {}): Promise<SnippetOutcome> {
    let outcome: SnippetOutcome;
    try {
      const response = await this.send(path, method, body, headers);
      outcome = classifyStatus(response.status);
      if (outcome === "ok" && accepted) accepted(await response.json().catch(() => undefined));
    } catch {
      // A transport failure is an outage like any other: it must fall through
      // to the publication below, not return past it (clipboard-store-recovery).
      outcome = "unreachable";
    }
    // the reconciling read is AWAITED, and it starts after this
    // response. The caller therefore learns the outcome only once the list it
    // will render is post-mutation authority (or the snapshot has gone
    // `unavailable`, which the sheet reports honestly).
    if (outcome === "ok" || outcome === "conflict" || outcome === "full") await this.reconcileAfterMutation();
    // a mutation is also a probe of the store. A 503 or a transport
    // failure means the store is down NOW, and nothing else would say so
    // until the next poll — so later copies would keep firing mutations at a
    // store already known dead, and the first partial success would be
    // reported as a plain refusal instead of "the local half worked".
    //
    // Unlike a failed READ, this does NOT wipe the lists: the last successful
    // poll is still the last authority we had, and its rows carry the LOCAL
    // copy actions that must survive the outage. The status is what changed.
    else if (outcome === "unavailable" || outcome === "unreachable") {
      if (!this.disposed && this.current.status !== "unavailable") this.publish({ status: "unavailable" });
    }
    return outcome;
  }

  /**
   * THE secured requester. Every /api/snippets request — read and write —
   * passes through here: same-origin credentials, `no-store`, and on mutations
   * the CSRF header and the exact content type. Only `readText`, which needs a
   * single-pass download, fetches separately.
   */
  private async send(path: string, method: string, body?: unknown, extraHeaders: Record<string, string> = {}): Promise<Response> {
    if (this.disposed) throw new DOMException("disposed", "AbortError");
    const headers: Record<string, string> = { ...extraHeaders };
    const payload = body === undefined || body instanceof Blob ? body : JSON.stringify(body);
    if (body !== undefined) {
      headers["Content-Type"] = body instanceof Blob ? body.type : "application/json";
      headers["X-Persea-CSRF"] = await this.csrf();
      if (this.disposed) throw new DOMException("disposed", "AbortError");
    }
    this.counters.requests += 1;
    const large = payload instanceof Blob || (payload !== undefined && payload.length > SNIPPET_INLINE_MAX_BYTES);
    return (large ? this.transfer : this.fetcher)(path, {
      method,
      cache: "no-store",
      credentials: "same-origin",
      headers,
      signal: this.lifetimeAbort.signal,
      ...(payload === undefined ? {} : { body: payload }),
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.lifetimeAbort.abort();
    this.cancelPoll();
    this.visibilityDocument?.removeEventListener("visibilitychange", this.visibilityChanged);
    if (this.oscTimer !== undefined) this.clearTimer(this.oscTimer);
    this.oscTimer = undefined;
    // A PUT already in flight is aborted via lifetimeAbort, and nothing further
    // is ever dispatched: send, drainOSC and armOSC all refuse once disposed.
    this.pendingOSC = undefined;
    this.pendingLocalOSC = undefined;
    this.localOSCOutcome = undefined;
    this.lastCommittedOSC = undefined;
    this.acknowledgedOSC = undefined;
    this.localOSCSerial += 1;
    this.listeners.clear();
  }
}

export function snippetTextURL(record: SnippetRecord): string {
  return `/api/snippets/${record.id}/text`;
}

/** The start of an item's text, bounded so that rendering it stays cheap. */
export function snippetPreviewText(record: SnippetRecord): string {
  return record.bodyBytes > 0 ? record.bodyPreview : record.body.slice(0, 512);
}

function classifyStatus(status: number): SnippetOutcome {
  if (status >= 200 && status < 300) return "ok";
  if (status === 409 || status === 412) return "conflict";
  if (status === 507) return "full";
  if (status === 413) return "too_large";
  if (status === 503) return "unavailable";
  return "refused";
}

/**
 * The device label that rides along as sanitized presentation metadata on
 * clips and OSC writes. It names a device class, never an identity, and the
 * server never lets it select a record.
 */
export function deviceOrigin(win: Window): string {
  const coarse = typeof win.matchMedia === "function" && win.matchMedia("(pointer: coarse)").matches;
  return coarse ? "phone" : "desktop";
}
