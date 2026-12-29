import { REQUEST_DEADLINE_MS, boundedFetch, boundedFetchWithin, type Fetch } from "./bounded_fetch";
import {
  NOT_SYNCED,
  fitsServerCopy,
  forgetServerDrafts,
  holdDraftRemoval,
  jsonBytes,
  listComposerInserts,
  listDraftRemovals,
  listUnsyncedComposerDrafts,
  newestSeenRevision,
  readComposerDraft,
  releaseDraftRemoval,
  storeServerDraft,
  updateComposerDraftSync,
  type ComposerDraftRecord,
  type ComposerDraftRemoval,
} from "./composer_draft_store";
import {
  confirmServerPrompts,
  followServerPrompts,
  forgetServerPrompts,
  listUnsyncedPrompts,
  newComposerHistoryId,
  refuseServerPrompt,
  type ComposerHistoryEntry,
  type ComposerHistoryState,
} from "./composer_history";
import {
  connectComposerSync,
  type ComposerBox,
  type ComposerListedDraft,
  type ComposerSyncPort,
  type ComposerTextStamp,
} from "./composer_sync_port";
import { csrfToken, csrfTokenOrRefresh, mintCSRFToken } from "./csrf_refresh";

// Keeps Composer drafts and Recent prompts on the server too, once per
// document. The browser's own stores stay the first place for everything that
// is written; this module sends what they hold and shows what other devices
// sent. See ui/composer.md for the rules, and
// internal/frontdoor/composer_apply.go for the server's half.

const STATE_URL = "/api/composer-state";

const DELAYS = Object.freeze({
  // The panes of a workspace attach first: they share the operator's request budget.
  start: 5_000,
  // An Insert or a deletion.
  prompt: 250,
  // A draft: after a pause, at the latest, and between two that go alone. One
  // save writes the whole file, so this bounds what a page can cost.
  idle: 5_000,
  longest: 30_000,
  between: 15_000,
  // The first wait after a failure. It doubles up to the last.
  retry: 5_000,
  lastRetry: 60_000,
  // Opening the Composer or Recent prompts reads again what is older.
  stale: 30_000,
});
const ACTIVE_MS = 10_000;

// The server's limits: operations and bytes in one request.
const MAX_OPS = 32;
const MAX_BODY_BYTES = 1000 * 1024;
const MAX_DELETIONS = 1000;
const MAX_SUPERSEDED = 16;
const ID = /^[A-Za-z0-9_-]{1,64}$/;
// Beside a Notes save of up to 60 KiB, browsers accept little more.
const LEAVE_MAX_BYTES = 16 * 1024;
// So that a long Clear goes at least in part.
const LEAVE_MAX_DELETIONS = 200;

// A phone link of 50 KiB/s carries even an incompressible 8 MiB state (~164 s)
// and the largest 1 MiB request (~20 s). The server waits as long (composerTransferTimeout).
const LARGE_BODY = 256 * 1024;
const bodyEncoder = new TextEncoder();
const readState = boundedFetchWithin(REQUEST_DEADLINE_MS, undefined, 180_000);
const sendLarge = boundedFetchWithin(30_000);

/** Whether a serialized POST body exceeds the small-request timeout budget in UTF-8 bytes. */
export function isLargeComposerBody(body: string): boolean {
  if (body.length > LARGE_BODY) return true;
  return body.length * 3 > LARGE_BODY && bodyEncoder.encode(body).byteLength > LARGE_BODY;
}

const composerFetch: Fetch = (input, init) => {
  if (init?.method !== "POST") return readState(input, init);
  return (typeof init.body === "string" && isLargeComposerBody(init.body) ? sendLarge : boundedFetch)(input, init);
};

type ServerRecord = Readonly<{ record_id: string; scope: string; name: string; draft: string; draft_rev: number; touched_at: number }>;
type ServerPrompt = Readonly<{ history_id: string; record_id: string; text: string; state: ComposerHistoryState; at: number }>;
type Snapshot = Readonly<{ store_gen: string; rev: number; records: readonly ServerRecord[]; history: readonly ServerPrompt[] }>;

type Operation = Readonly<{ op_id: string; seen_rev: number }> & (
  | Readonly<{ kind: "insert"; scope: string; base_rev: number; supersedes: readonly string[]; history_id: string; text: string; state: ComposerHistoryState; at: number; record_id?: string }>
  | Readonly<{ kind: "draft"; scope: string; base_rev: number; supersedes: readonly string[]; active: boolean; text: string; record_id?: string }>
  | Readonly<{ kind: "delete"; history_ids: readonly string[] }>);
type InsertOperation = Extract<Operation, { kind: "insert" }>;
type DraftOperation = Extract<Operation, { kind: "draft" }>;

type Result = Readonly<{ op_id: string; status: string; record_id?: string; draft_rev?: number }>;
type Reply = Readonly<{ store_gen: string; rev: number; refresh: boolean; results: readonly Result[] }>;

type Change = Readonly<{ since: number; last: number }>;

export type ComposerSyncOptions = Readonly<{
  days: number;
  // What the page was served with: the copy's generation and revision.
  etag: string;
  fetcher?: Fetch;
  // Browser tests shorten them.
  delays?: Partial<typeof DELAYS>;
}>;

const visible = (): boolean => document.visibilityState !== "hidden";

const isString = (value: unknown): value is string => typeof value === "string";
const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

/** "<generation>.<revision>", as the page, the session lists and the ETag have it. */
export function parseComposerEtag(value: unknown): ComposerTextStamp | undefined {
  const match = isString(value) ? /^([A-Za-z0-9_-]{1,64})\.(0|[1-9][0-9]{0,15})$/.exec(value) : null;
  const seenRev = Number(match?.[2]);
  return match && isCount(seenRev) ? { storeGen: match[1]!, seenRev } : undefined;
}

function parseSnapshot(value: unknown): Snapshot {
  const { store_gen, rev, records, history } = value as Partial<Snapshot>;
  if (!isString(store_gen) || !isCount(rev) || !Array.isArray(records) || !Array.isArray(history)
    || !(records as Partial<ServerRecord>[]).every((record) => isString(record.record_id) && isString(record.scope) && isString(record.name)
      && isString(record.draft) && isCount(record.draft_rev) && isCount(record.touched_at))
    || !(history as Partial<ServerPrompt>[]).every((prompt) => isString(prompt.history_id) && isString(prompt.record_id) && isString(prompt.text)
      && isCount(prompt.at) && (prompt.state === "sent" || prompt.state === "not_sent" || prompt.state === "uncertain"))) {
    throw new Error("composer state is malformed");
  }
  return { store_gen, rev, records, history };
}

function parseReply(value: unknown): Reply {
  const { store_gen, rev, refresh, results } = value as Partial<Reply>;
  if (!isString(store_gen) || !isCount(rev) || typeof refresh !== "boolean" || !Array.isArray(results)) throw new Error("composer state reply is malformed");
  return { store_gen, rev, refresh, results };
}

const insertOpId = (id: string, state: ComposerHistoryState): string => `${id}-${state[0]!}`;
const draftKey = (scope: string): string => `draft:${scope}`;
const promptKey = ({ id, state }: Readonly<{ id: string; state: string }>): string => `prompt:${id}:${state}`;
const deletionKey = (id: string): string => `deleted:${id}`;

class ComposerSync implements ComposerSyncPort {
  private readonly days: number;
  private readonly fetcher: Fetch;
  private readonly delays: typeof DELAYS;
  private readonly startedAt = Date.now();
  private known: ComposerTextStamp;
  private snapshot: Snapshot | undefined;
  private hinted: ComposerTextStamp | undefined;
  private readAt = 0;
  private readDue = true;
  // The newest revision that this browser had seen when the last read began. An
  // older answer is then no matter of another tab: the server went back.
  private heard = 0;

  private promptsDueAt = Infinity;
  // Sessions with a changed draft: since when, and the last change.
  private readonly drafts = new Map<string, Change>();
  private draftsNotBefore = 0;
  // Also in storage, until the server has them.
  private readonly removals = new Map<string, ComposerDraftRemoval>();
  private maxOps = MAX_OPS;

  // What the server refused, for a browser whose storage could not note it. It
  // stays here until the next edit.
  private readonly refused = new Set<string>();
  // What it has, for a browser whose storage could not note it.
  private readonly confirmed = new Set<string>();
  // Pending Inserts that were sent as the page went.
  private readonly sentPending = new Set<string>();
  private readonly draftsOnlyHere = new Set<string>();

  private readonly boxes = new Set<ComposerBox>();
  private readonly listeners = new Set<() => void>();
  private busy = false;
  private failing = false;
  private writeFailed = false;
  private replacedOnce = false;
  private retryDelay = 0;
  private retryAt = 0;
  private timer: number | undefined;
  waiting = false;

  constructor({ days, fetcher = composerFetch, delays }: ComposerSyncOptions, known: ComposerTextStamp) {
    this.days = days;
    this.fetcher = fetcher;
    this.delays = { ...DELAYS, ...delays };
    this.known = known;
    this.findRemovals();
    // On the window, so that it comes after the Composer, Notes and the
    // workspace have stored and sent theirs.
    window.addEventListener("visibilitychange", () => {
      if (visible()) this.comeBack();
      else {
        this.leave();
        this.schedule();
      }
    });
    window.addEventListener("pageshow", (event) => { if (event.persisted) this.comeBack(); });
    this.schedule();
  }

  // ---- What the Composer and its stores tell ------------------------------

  stamp(): ComposerTextStamp { return this.known; }

  draftChanged(scope: string): void {
    const now = Date.now();
    this.drafts.set(scope, { since: this.drafts.get(scope)?.since ?? now, last: now });
    this.refused.delete(draftKey(scope));
    if (this.draftsOnlyHere.delete(scope)) this.announce();
    this.schedule();
  }

  promptsChanged(): void {
    this.promptsDueAt = Math.min(this.promptsDueAt, Date.now() + this.delays.prompt);
    this.schedule();
  }

  removeDraft({ recordId, rev }: ComposerListedDraft, scope: string): void {
    const removal: ComposerDraftRemoval = { recordId, rev, scope, opId: newComposerHistoryId(), storeGen: this.known.storeGen, at: Date.now() };
    this.removals.set(recordId, removal);
    holdDraftRemoval(removal);
    this.publish();
    this.promptsChanged();
  }

  attach(box: ComposerBox): () => void {
    this.boxes.add(box);
    this.settle();
    return () => { this.boxes.delete(box); };
  }

  opened(): void {
    if (Date.now() - this.readAt > this.delays.stale) this.readNow();
  }

  hint(etag: string): void {
    this.hinted = parseComposerEtag(etag) ?? this.hinted;
    this.schedule();
  }

  status(): Readonly<{ days: number; failing: boolean }> { return { days: this.days, failing: this.failing }; }

  promptOnlyHere(entry: Parameters<ComposerSyncPort["promptOnlyHere"]>[0]): boolean {
    return !entry.synced && (entry.storeGen !== this.known.storeGen || entry.refused === true || this.refused.has(promptKey(entry)));
  }

  draftOnlyHere(scope: string): boolean { return this.draftsOnlyHere.has(scope); }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private announce(): void {
    for (const listener of [...this.listeners]) listener();
  }

  // ---- When to read and write ---------------------------------------------

  // The operator is looking: also after a failure this does not wait.
  private readNow(): void {
    this.readDue = true;
    this.retryAt = 0;
    this.schedule();
  }

  private comeBack(): void {
    // Also what other tabs left, and what this page could not send as it went.
    this.findUnsent();
    this.readNow();
  }

  private findRemovals(): void {
    for (const removal of listDraftRemovals(this.known.storeGen)) this.removals.set(removal.recordId, removal);
  }

  private findUnsent(): void {
    const now = Date.now();
    this.findRemovals();
    const { storeGen } = this.known;
    for (const scope of listUnsyncedComposerDrafts(storeGen)) {
      if (!this.drafts.has(scope) && !this.refused.has(draftKey(scope))) this.drafts.set(scope, { since: now, last: 0 });
    }
    const { prompts, deleted } = listUnsyncedPrompts(storeGen);
    if (prompts.length + deleted.length + this.removals.size > 0) this.promptsDueAt = Math.min(this.promptsDueAt, now);
  }

  private draftsDueAt(): number {
    let due = Infinity;
    for (const { since, last } of this.drafts.values()) due = Math.min(due, last + this.delays.idle, since + this.delays.longest);
    return Math.max(due, this.draftsNotBefore);
  }

  private writeDueAt(): number {
    return Math.max(Math.min(this.promptsDueAt, this.draftsDueAt()), this.startedAt + this.delays.start);
  }

  private schedule(): void {
    if (this.timer !== undefined) window.clearTimeout(this.timer);
    this.timer = undefined;
    if (this.busy) return;
    const { hinted, snapshot } = this;
    if (hinted) {
      this.hinted = undefined;
      // An older one was on its way while this page read or wrote.
      if (hinted.storeGen !== this.known.storeGen || !snapshot || hinted.seenRev > snapshot.rev) this.readDue = true;
    }
    const now = Date.now();
    // Nobody reads a hidden page, nor waits for it to try again: it does both
    // when it is shown.
    let at = this.readDue && visible() ? now : this.writeDueAt();
    if (this.retryAt > now) at = visible() ? Math.max(at, this.retryAt) : Infinity;
    if (at === Infinity) return;
    this.timer = window.setTimeout(() => {
      this.timer = undefined;
      void this.run();
    }, Math.max(0, at - now));
  }

  private async run(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    const reading = !this.snapshot || (this.readDue && visible());
    try {
      if (reading) await this.read();
      else await this.write();
      if (!reading) this.writeFailed = false;
      if (!this.writeFailed) {
        this.retryDelay = 0;
        this.setFailing(false);
      }
    } catch {
      // Everything is still in this browser, and nothing says what the server
      // got: the same operations are sent again.
      if (reading) this.readDue = true;
      else {
        this.writeFailed = true;
        this.promptsDueAt = Date.now();
        this.draftsNotBefore = 0;
      }
      this.retryDelay = Math.min(this.delays.lastRetry, this.retryDelay * 2 || this.delays.retry);
      this.retryAt = Date.now() + this.retryDelay;
      this.setFailing(true);
    } finally {
      this.busy = false;
      this.schedule();
    }
  }

  private setFailing(failing: boolean): void {
    if (this.failing === failing) return;
    this.failing = failing;
    this.announce();
  }

  // ---- Reading ------------------------------------------------------------

  private async read(): Promise<void> {
    this.readDue = false;
    this.readAt = Date.now();
    const { snapshot } = this;
    this.heard = Math.max(this.known.seenRev, newestSeenRevision(this.known.storeGen));
    const response = await this.fetcher(STATE_URL, {
      cache: "no-store", credentials: "same-origin", redirect: "error",
      ...(snapshot ? { headers: { "If-None-Match": `W/"${snapshot.store_gen}.${snapshot.rev}"` } } : {}),
    });
    if (response.status !== 304 && !response.ok) throw new Error(`composer state is unavailable (${response.status})`);
    const next = response.status === 304 ? snapshot! : parseSnapshot(await response.json());
    // The same copy with an older state is one from a backup.
    const restored = next.store_gen === this.known.storeGen && next.rev < this.heard;
    const replaced = restored || next.store_gen !== this.known.storeGen;
    this.snapshot = next;
    this.known = { storeGen: next.store_gen, seenRev: next.rev };
    if (replaced) this.removals.clear();
    if (restored) {
      forgetServerDrafts(this.known);
      forgetServerPrompts(this.known);
    }
    this.settle(replaced);
    if (!snapshot || replaced) this.findUnsent();
    if (replaced) this.announce();
  }

  private record(scope: string): ServerRecord | undefined {
    return this.snapshot?.records.find((record) => record.scope === scope);
  }

  // The stored draft, if it is marked for the copy in use.
  private ownDraft(scope: string): ComposerDraftRecord | undefined {
    const { draft } = readComposerDraft(scope);
    return draft?.storeGen === this.known.storeGen ? draft : undefined;
  }

  /** Shows what the server has wherever nothing here is unsent or in use. */
  settle(replaced = false): void {
    this.waiting = false;
    const scopes = new Set([...this.boxes].map((box) => box.scope()));
    for (const scope of scopes) if (scope !== undefined) this.show(scope);
    this.publish(replaced);
  }

  private show(scope: string): void {
    const { draft } = readComposerDraft(scope);
    const own = draft?.storeGen === this.known.storeGen ? draft : undefined;
    this.markOnlyHere(scope, draft !== undefined && draft.text !== "" && (!own || own.refused === true));
    const { snapshot } = this;
    if (!snapshot || own?.dirty || listComposerInserts().some((insert) => insert.scope === scope)) return;
    if ((own?.seenRev ?? 0) > snapshot.rev) {
      // Another tab has saved it since this state was read.
      if (own!.seenRev! > this.heard) {
        this.readDue = true;
        this.schedule();
      }
      return;
    }
    const server = this.record(scope);
    if (!server) {
      // It expired there, or was never saved. The text stays, and is sent when
      // somebody writes on.
      if (own?.recordId !== undefined) {
        updateComposerDraftSync(scope, NOT_SYNCED);
        this.markOnlyHere(scope, own.text !== "");
      }
      return;
    }
    const base = own?.baseRev;
    if (base === server.draft_rev || (!draft && server.draft === "")) return;
    const sync = { ...this.known, recordId: server.record_id, baseRev: server.draft_rev };
    if ((draft?.text ?? "") === server.draft) {
      updateComposerDraftSync(scope, { ...NOT_SYNCED, ...sync, dirty: false });
      this.markOnlyHere(scope, false);
      return;
    }
    // Only this browser has the text, and nobody has written on it since: it
    // is not sent by itself, nor replaced. Recent prompts lists the other one.
    if (base === undefined && draft && draft.text !== "") return;
    const boxes = [...this.boxes].filter((box) => box.scope() === scope);
    if (!boxes.every((box) => box.mayReplace())) {
      this.waiting = true;
      return;
    }
    if (!storeServerDraft(scope, server.draft, sync)) return;
    this.markOnlyHere(scope, false);
    for (const box of boxes) box.follow();
  }

  private markOnlyHere(scope: string, onlyHere: boolean): void {
    const marked = onlyHere || this.refused.has(draftKey(scope));
    if (this.draftsOnlyHere.has(scope) === marked) return;
    if (marked) this.draftsOnlyHere.add(scope);
    else this.draftsOnlyHere.delete(scope);
    this.announce();
  }

  // Hands Recent prompts what the server has: its prompts, and drafts that no
  // box here shows, so that one of a session that is gone can be reached.
  private publish(replaced = false): void {
    const { snapshot } = this;
    if (!snapshot) return;
    const scopes = new Map(snapshot.records.map((record) => [record.record_id, record.scope]));
    const shown = new Set([...this.boxes].map((box) => box.scope()));
    const entries: ComposerHistoryEntry[] = snapshot.history.map(({ history_id: id, record_id, text, state, at }) => Object.freeze({
      id, scope: scopes.get(record_id) ?? "", text, insertedAt: at, state, ...this.known, synced: true,
    }));
    for (const { record_id: recordId, scope, name, draft: text, draft_rev: rev, touched_at } of snapshot.records) {
      if (text.trim() === "" || this.removals.get(recordId)?.rev === rev) continue;
      const own = shown.has(scope) ? readComposerDraft(scope).draft : undefined;
      const inBox = own !== undefined && (own.text === text || (own.storeGen === snapshot.store_gen && own.baseRev === rev));
      entries.push(Object.freeze({
        id: `draft-${recordId}-${rev}`, scope, text, insertedAt: touched_at, state: "not_sent" as const, synced: true,
        draft: Object.freeze({ recordId, rev, name, ...(inBox ? { shown: true } : {}) }),
      }));
    }
    followServerPrompts(entries, this.known, replaced);
  }

  // ---- Writing ------------------------------------------------------------

  // What is unsent, in the order that keeps it safe: a prompt before the draft
  // that takes its place. Whatever is left out stays for the next request.
  private collect(maxBytes: number, maxOps: number, leaving = false): Operation[] {
    const { storeGen, seenRev } = this.known;
    const operations: Operation[] = [];
    let bytes = jsonBytes({ store_gen: storeGen, known_rev: seenRev, ops: [] });
    const add = (operation: Operation): boolean => {
      const size = jsonBytes(operation) + 1;
      if (operations.length >= maxOps || bytes + size > maxBytes) return false;
      operations.push(operation);
      bytes += size;
      return true;
    };

    const { prompts, deleted, ids } = listUnsyncedPrompts(storeGen);
    const pending = listComposerInserts().filter((insert) => insert.storeGen === storeGen);
    const waitingFor = new Set(pending.map(({ scope }) => scope));
    const cleared = new Map<string, string[]>();
    const left = new Set<string>();
    for (const prompt of [
      ...prompts,
      // Their outcome may never arrive. The server lists them as unknown until it does.
      ...(leaving ? pending.filter(({ id }) => !ids.has(id)).map((insert) => ({ ...insert, insertedAt: insert.startedAt, state: insert.outcome ?? "uncertain" as const })) : []),
    ]) {
      const { id, scope, text, state, insertedAt } = prompt;
      const key = promptKey(prompt);
      if (this.refused.has(key) || this.confirmed.has(key)) continue;
      const opId = insertOpId(id, state);
      if (!ID.test(opId) || !fitsServerCopy(text)) {
        this.refusePrompt(prompt);
        continue;
      }
      const recordId = this.ownDraft(scope)?.recordId;
      if (!add({
        op_id: opId, kind: "insert", ...(recordId === undefined ? {} : { record_id: recordId }), scope, seen_rev: prompt.seenRev ?? 0,
        base_rev: prompt.baseRev ?? 0, supersedes: [...new Set([...prompt.unacked ?? [], ...cleared.get(scope) ?? []])].slice(-MAX_SUPERSEDED),
        history_id: id, text, state, at: insertedAt,
      })) {
        left.add(scope);
        continue;
      }
      if (!ids.has(id)) this.sentPending.add(id);
      if (state !== "not_sent") cleared.set(scope, [...cleared.get(scope) ?? [], opId]);
    }

    // An Insert that went out as unknown, and whose text is back in the draft.
    for (const id of ids) this.sentPending.delete(id);
    const returned = [...this.sentPending].filter((id) => !ids.has(id) && !pending.some((insert) => insert.id === id));
    const deletions = [...new Set([...deleted, ...returned])].filter((id) => ID.test(id) && !this.confirmed.has(deletionKey(id)));
    const atOnce = leaving ? LEAVE_MAX_DELETIONS : MAX_DELETIONS;
    for (let from = 0; from < deletions.length; from += atOnce) {
      add({ op_id: newComposerHistoryId(), kind: "delete", seen_rev: seenRev, history_ids: deletions.slice(from, from + atOnce) });
    }

    for (const [recordId, { scope, rev, opId }] of this.removals) {
      add({ op_id: opId, kind: "draft", record_id: recordId, scope, seen_rev: seenRev, base_rev: rev, supersedes: [], active: false, text: "" });
    }

    // Drafts go along with a prompt. Alone they wait for their own time.
    const draftsDue = leaving || operations.length > 0 || Date.now() >= this.draftsDueAt();
    for (const scope of draftsDue ? [...this.drafts.keys()] : []) {
      const draft = this.ownDraft(scope);
      const superseded = [...new Set([...draft?.unacked ?? [], ...cleared.get(scope) ?? []])].slice(-MAX_SUPERSEDED);
      const server = this.record(scope);
      if (!draft?.dirty || draft.refused || this.refused.has(draftKey(scope))) {
        this.drafts.delete(scope);
        continue;
      }
      if (draft.text === "" && draft.recordId === undefined && this.snapshot && !server && superseded.length === 0) {
        updateComposerDraftSync(scope, { dirty: false });
        this.drafts.delete(scope);
        continue;
      }
      if (!fitsServerCopy(draft.text)) {
        this.refuseDraft(scope);
        this.drafts.delete(scope);
        continue;
      }
      // Its Insert goes first: until then the server's copy of the text stays.
      if (left.has(scope) || (!leaving && waitingFor.has(scope))) continue;
      const opId = draft.opId ?? newComposerHistoryId();
      if (!add({
        op_id: opId, kind: "draft", ...(draft.recordId === undefined ? {} : { record_id: draft.recordId }), scope, seen_rev: draft.seenRev ?? 0,
        // Written before the page knew of an empty draft there: nothing is replaced.
        base_rev: draft.baseRev ?? (server?.draft === "" ? server.draft_rev : 0),
        supersedes: superseded, active: this.isActive(scope), text: draft.text,
      })) continue;
      // Stored before the request: after a crash the same text is the same operation.
      updateComposerDraftSync(scope, { opId, unacked: superseded });
      cleared.delete(scope);
    }
    for (const [scope, ids] of cleared) {
      const draft = this.ownDraft(scope);
      if (draft) updateComposerDraftSync(scope, { unacked: [...draft.unacked ?? [], ...ids] });
    }
    return operations;
  }

  // Whether the operator is writing it now. Their text then wins.
  private isActive(scope: string): boolean {
    const last = this.drafts.get(scope)?.last;
    return last !== undefined && Date.now() - last < ACTIVE_MS && [...this.boxes].some((box) => box.scope() === scope && box.focused());
  }

  private refusePrompt(prompt: Readonly<{ id: string; state: ComposerHistoryState }>): void {
    this.refused.add(promptKey(prompt));
    refuseServerPrompt(prompt, this.known);
    this.announce();
  }

  private refuseDraft(scope: string): void {
    this.refused.add(draftKey(scope));
    updateComposerDraftSync(scope, { refused: true });
    this.markOnlyHere(scope, true);
  }

  private body(operations: readonly Operation[]): string {
    return JSON.stringify({ store_gen: this.known.storeGen, known_rev: this.known.seenRev, ops: operations });
  }

  private send(body: string, token: string, keepalive = false): Promise<Response> {
    return this.fetcher(STATE_URL, {
      method: "POST", cache: "no-store", credentials: "same-origin", redirect: "error", keepalive,
      headers: { "Content-Type": "application/json", "X-Persea-CSRF": token }, body,
    });
  }

  private async write(): Promise<void> {
    const operations = this.collect(MAX_BODY_BYTES, this.maxOps);
    const drafts = operations.some(({ kind }) => kind === "draft");
    // Whatever changes from here on is due by itself.
    this.promptsDueAt = Infinity;
    if (drafts || operations.length === 0) {
      this.draftsNotBefore = Math.max(this.draftsNotBefore, Date.now() + (drafts ? this.delays.between : this.delays.idle));
    }
    if (operations.length === 0) {
      this.maxOps = MAX_OPS;
      return;
    }
    const body = this.body(operations);
    let response = await this.send(body, await csrfTokenOrRefresh());
    if (response.status === 403) response = await this.send(body, await mintCSRFToken());
    if (response.status === 409) {
      this.readDue = true;
      if (this.replacedOnce) throw new Error("composer state is replaced again");
      this.replacedOnce = true;
      return;
    }
    // Look again whether everything fitted.
    this.promptsChanged();
    if (response.status === 400 || response.status === 413) {
      // One of them is not acceptable. Alone, it says which.
      if (operations.length > 1) this.maxOps = 1;
      else this.refuseOperation(operations[0]!);
      return;
    }
    if (!response.ok) throw new Error(`composer state is unavailable (${response.status})`);
    const reply = parseReply(await response.json());
    this.replacedOnce = false;
    this.receive(operations, reply, !reply.refresh);
  }

  private refuseOperation(operation: Operation): void {
    if (operation.kind === "insert") this.refusePrompt({ id: operation.history_id, state: operation.state });
    else if (operation.kind === "delete") for (const id of operation.history_ids) this.confirmed.add(deletionKey(id));
    else if (!this.finishRemoval(operation)) this.refuseDraft(operation.scope);
  }

  // `complete`: nothing but these operations changed the state that was read.
  private receive(operations: readonly Operation[], reply: Reply, complete: boolean): void {
    if (reply.store_gen !== this.known.storeGen) {
      this.readDue = true;
      return;
    }
    const stamp: ComposerTextStamp = { storeGen: reply.store_gen, seenRev: reply.rev };
    const results = new Map(reply.results.map((result) => [result.op_id, result]));
    const prompts: { id: string; state: ComposerHistoryState }[] = [];
    const deletions: string[] = [];
    let follows = complete;
    for (const operation of operations) {
      const result = results.get(operation.op_id);
      if (!result) {
        follows = false;
        continue;
      }
      const applied = result.status === "applied";
      if (operation.kind === "delete") {
        if (applied) deletions.push(...operation.history_ids);
        else this.refuseOperation(operation);
      } else if (operation.kind === "insert") {
        if (applied) {
          prompts.push({ id: operation.history_id, state: operation.state });
          this.moveBase(operation, result, stamp);
        } else this.refuseOperation(operation);
      } else if (!this.finishRemoval(operation)) {
        if (applied || result.status === "conflict") this.finishDraft(operation, result, stamp);
        else if (this.ownDraft(operation.scope)?.opId === operation.op_id) this.refuseOperation(operation);
        // The server left the answer open: another change came after this one.
        if (applied && operation.text !== "" && result.draft_rev === undefined) follows = false;
      }
    }
    for (const prompt of prompts) this.confirmed.add(promptKey(prompt));
    for (const id of deletions) {
      this.confirmed.add(deletionKey(id));
      this.sentPending.delete(id);
    }
    confirmServerPrompts(prompts, deletions, stamp);
    if (follows && this.snapshot) {
      this.snapshot = withOperations(this.snapshot, operations, results, reply.rev);
      this.known = stamp;
      this.readAt = Date.now();
      this.settle();
    } else this.readDue = true;
  }

  // The Insert cleared the server's draft, so what was written since follows that.
  private moveBase(operation: InsertOperation, { record_id: recordId, draft_rev: rev }: Result, { seenRev }: ComposerTextStamp): void {
    const draft = this.ownDraft(operation.scope);
    if (!draft) return;
    const unacked = (draft.unacked ?? []).filter((id) => id !== operation.op_id);
    updateComposerDraftSync(operation.scope, {
      unacked, ...seenSince(draft, seenRev),
      ...(recordId === undefined ? {} : { recordId }), ...(rev === undefined ? {} : { baseRev: Math.max(draft.baseRev ?? 0, rev) }),
    });
  }

  // Refused only when the session has a newer draft, and that is listed again.
  private finishRemoval({ op_id: opId, record_id: recordId = "" }: DraftOperation): boolean {
    if (this.removals.get(recordId)?.opId !== opId) return false;
    this.removals.delete(recordId);
    releaseDraftRemoval(recordId);
    return true;
  }

  private finishDraft(operation: DraftOperation, { record_id: recordId, draft_rev: rev }: Result, { seenRev }: ComposerTextStamp): void {
    const { scope, op_id: opId } = operation;
    const draft = this.ownDraft(scope);
    if (!draft) return;
    // Later text is still unsent, and follows the one that arrived. Otherwise
    // the server has this text, as the draft or in its list, so its draft may
    // take the place, also of a first one that was written on none.
    const current = draft.opId === opId;
    const base = current || rev !== undefined ? { baseRev: Math.max(draft.baseRev ?? 0, rev ?? 0) } : {};
    updateComposerDraftSync(scope, {
      ...(recordId === undefined ? {} : { recordId }), ...base,
      ...(current ? { seenRev: Math.max(draft.seenRev ?? 0, seenRev), opId: undefined, unacked: undefined, dirty: false }
        : { ...seenSince(draft, seenRev), unacked: (draft.unacked ?? []).filter((id) => id !== opId && !operation.supersedes.includes(id)) }),
    });
    if (current) this.drafts.delete(scope);
    else this.drafts.set(scope, { since: Date.now(), last: this.drafts.get(scope)?.last ?? 0 });
  }

  // The page is hidden, and may never run again. Only a synchronous start is
  // certain, with the cookie that the browser has now. Whatever does not fit or
  // arrive is still stored here.
  private leave(): void {
    let token: string;
    try { token = csrfToken(); } catch { return; }
    const operations = this.collect(LEAVE_MAX_BYTES, MAX_OPS, true);
    if (operations.length === 0) return;
    void this.send(this.body(operations), token, true).then(async (response) => {
      if (!response.ok) return;
      // It can have passed a request that was open, so the state is read again.
      this.receive(operations, parseReply(await response.json()), false);
      this.schedule();
    }).catch(() => undefined);
  }
}

// Unsent text that no request had yet cannot be a repeat, so it counts as
// written now. An operation keeps what its first attempt said: the server
// refuses a repeat by that.
const seenSince = ({ opId, seenRev = 0 }: ComposerDraftRecord, now: number): Readonly<{ seenRev?: number }> => (opId === undefined ? { seenRev: Math.max(seenRev, now) } : {});

// The state that was read, with own operations that the server applied to it.
function withOperations(snapshot: Snapshot, operations: readonly Operation[], results: ReadonlyMap<string, Result>, rev: number): Snapshot {
  const records = new Map(snapshot.records.map((record) => [record.record_id, record]));
  const history = new Map(snapshot.history.map((prompt) => [prompt.history_id, prompt]));
  const now = Date.now();
  for (const operation of operations) {
    const { status, record_id: recordId = "", draft_rev: draftRev } = results.get(operation.op_id)!;
    if (status !== "applied") continue;
    if (operation.kind === "delete") {
      for (const id of operation.history_ids) history.delete(id);
      continue;
    }
    if (recordId !== "") {
      const record = records.get(recordId) ?? { record_id: recordId, scope: operation.scope, name: "", draft: "", draft_rev: 0, touched_at: now };
      const text = operation.kind === "draft" ? operation.text : "";
      records.set(recordId, draftRev === undefined ? record : { ...record, draft: text, draft_rev: draftRev, touched_at: now });
    }
    if (operation.kind === "insert") {
      const { history_id, text, state, at } = operation;
      const known = history.get(history_id);
      // As there: what is known is not replaced by what is not.
      if (known?.state !== "sent" && (!known || state !== "uncertain")) history.set(history_id, { ...known, history_id, record_id: recordId, text, state, at });
    }
  }
  return { store_gen: snapshot.store_gen, rev, records: [...records.values()], history: [...history.values()] };
}

/** Starts it for this document. Without a usable server copy it is never called. */
export function startComposerSync(options: ComposerSyncOptions): void {
  const known = parseComposerEtag(options.etag);
  if (known) connectComposerSync(new ComposerSync(options, known));
}
