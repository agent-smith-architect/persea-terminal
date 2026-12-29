import {
  NOT_SYNCED,
  clearInsertedDraft,
  expireComposerDrafts,
  fitsServerCopy,
  holdComposerInsert,
  listComposerInserts,
  parseComposerSync,
  readStoredJson,
  releaseComposerInsert,
  removeStored,
  serializedBytes,
  storedKeys,
  writeStored,
  type ComposerDraftBackends,
  type ComposerInsertSync,
  type ComposerPendingInsert,
  type ComposerStorage,
} from "./composer_draft_store";
import { composerSync, type ComposerListedDraft, type ComposerTextStamp } from "./composer_sync_port";

// One key per prompt. Tabs share no list that one could write back without
// another one's change, and a deletion marks the prompt's own key.
export const COMPOSER_HISTORY_PREFIX = "persea-terminal.composer.history.v2.";
// The previous version's list, which its open tabs still write. Moved in and removed.
export const COMPOSER_HISTORY_V1_KEY = "persea-terminal.composer.history.v1";
// The next four are for localStorage, which a whole origin shares: about 5 MiB.
// What a server copy lists stays in memory and has the server's own limits.
export const COMPOSER_HISTORY_MAX_ENTRIES = 200;
// More than one Clear can delete: 1,000 prompts of the server and the ones here.
export const COMPOSER_HISTORY_MAX_DELETED = 2048;
export const COMPOSER_HISTORY_MAX_AGE_MS = 72 * 60 * 60 * 1000;
// Holds every Insert that the terminal accepts, 256 KiB. JSON makes up to two
// characters, so four stored bytes, of one byte: a quote, a line break. The rest
// is for the longest scope and the other fields.
export const COMPOSER_HISTORY_MAX_STORAGE_BYTES = 4 * 256 * 1024 + 64 * 1024;
export const COMPOSER_HISTORY_FUTURE_SKEW_MS = 60_000;
export const COMPOSER_HISTORY_PREVIEW_MAX_CHARS = 320;
// An Insert that still has no outcome by then belongs to a page that is gone.
const ABANDONED_INSERT_MS = 2 * 60_000;
const ANNOUNCE_DELAY_MS = 50;

export type ComposerHistoryFilter = "session" | "all";

// sent: the terminal confirmed it. not_sent: nothing reached the terminal.
// uncertain: it may have, whole or in part, so it may have run.
export type ComposerHistoryState = "sent" | "not_sent" | "uncertain";

// For one Insert, what is known replaces what is not, never the reverse.
const CERTAINTY: Readonly<Record<ComposerHistoryState, number>> = Object.freeze({ uncertain: 0, not_sent: 1, sent: 2 });

export type ComposerHistoryEntry = Readonly<{
  id: string;
  scope: string;
  text: string;
  insertedAt: number;
  state: ComposerHistoryState;
  // The server copy has it in this state, or does not take it. A new state has
  // to be sent again.
  synced?: boolean;
  refused?: boolean;
  // A draft that only the server copy lists. It was never inserted.
  draft?: ComposerListedDraft;
}> & ComposerInsertSync;

export type ComposerHistoryCounts = Readonly<{
  session: number;
  all: number;
}>;

export type ComposerHistoryCache = {
  // Newest first; undefined until the list is asked for again.
  entries: readonly ComposerHistoryEntry[] | undefined;
  // What storage holds, null for a deletion; undefined until it is read.
  stored: Map<string, ComposerHistoryEntry | null> | undefined;
  // Changes that storage refused, null for a deletion. They hold in this tab
  // and are tried again with the next change.
  readonly unsaved: Map<string, ComposerHistoryEntry | null>;
  // Server stamps of deletions that storage refused, so retries still name their storeGen.
  readonly unsavedDeletedStamps: Map<string, ComposerTextStamp>;
};

type HistoryOptions = Readonly<{
  nowMs?: number;
  storage?: ComposerStorage | null;
  cache?: ComposerHistoryCache;
}>;

const MAX_SCOPE_LENGTH = 4096;
const MAX_ID_LENGTH = 128;

let entrySerial = 0;

export function createComposerHistoryCache(): ComposerHistoryCache {
  return { entries: undefined, stored: undefined, unsaved: new Map(), unsavedDeletedStamps: new Map() };
}

const defaultCache: ComposerHistoryCache = createComposerHistoryCache();
const historyListeners = new Set<() => void>();
let watchingStorage = false;
let announcing = false;

export function subscribeComposerHistory(listener: () => void): () => void {
  historyListeners.add(listener);
  return () => { historyListeners.delete(listener); };
}

function notifyHistoryListeners(): void {
  for (const listener of historyListeners) {
    try { listener(); } catch { /* listener errors must not break history persistence */ }
  }
}

const listed = (entries: ComposerHistoryCache["entries"]): string => JSON.stringify(entries?.map(({ id, state, draft }) => [id, state, draft?.shown]));

function rereadStorage(): void {
  const before = listed(defaultCache.entries);
  if (listed(loadEntries()) !== before) notifyHistoryListeners();
}

// One key changed in another tab. Only that one is read: a cleared list is one
// event per prompt, and the listeners hear of them together.
function followStoredEntry(id: string): void {
  const { stored, unsaved, unsavedDeletedStamps } = defaultCache;
  if (!stored) return rereadStorage();
  const nowMs = Date.now();
  const store = resolveStorage();
  const known = stored.get(id);
  let current = readEntry(store, id, nowMs);
  if (current !== undefined && certainty(current) < certainty(known)) {
    // It was written before that tab could see what is known here.
    if (writeEntry(store, id, known!, nowMs) === undefined) unsaved.set(id, known!);
    current = known;
  } else if (unsaved.has(id) && certainty(current) >= certainty(unsaved.get(id))) {
    unsaved.delete(id);
    unsavedDeletedStamps.delete(id);
  }
  if (JSON.stringify(current) === JSON.stringify(known)) return;
  if (current === undefined) stored.delete(id);
  else stored.set(id, current);
  defaultCache.entries = undefined;
  if (announcing) return;
  announcing = true;
  window.setTimeout(() => {
    announcing = false;
    notifyHistoryListeners();
  }, ANNOUNCE_DELAY_MS);
}

// Other tabs announce their writes, so between two events the parsed entries
// are current and a render needs no storage access. A page that was suspended
// can have missed some.
function watchStorage(): boolean {
  if (watchingStorage) return true;
  if (typeof window === "undefined" || typeof window.addEventListener !== "function") return false;
  window.addEventListener("storage", ({ key }) => {
    if (key === null || key === COMPOSER_HISTORY_V1_KEY) rereadStorage();
    else if (key.startsWith(COMPOSER_HISTORY_PREFIX)) followStoredEntry(key.slice(COMPOSER_HISTORY_PREFIX.length));
  });
  window.addEventListener("pageshow", rereadStorage);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") rereadStorage(); });
  watchingStorage = true;
  return true;
}

function resolveStorage(storage?: ComposerStorage | null): ComposerStorage | undefined {
  if (storage === null) return undefined;
  if (storage !== undefined) return storage;
  try {
    return typeof window !== "undefined" ? window.localStorage : undefined;
  } catch {
    return undefined;
  }
}

function insertBackends({ storage, nowMs }: HistoryOptions): ComposerDraftBackends {
  return {
    ...(storage === undefined ? {} : { primary: storage, fallback: null }),
    ...(nowMs === undefined ? {} : { now: () => nowMs }),
  };
}

function normalizeScope(scope: string | null | undefined): string {
  if (typeof scope !== "string") return "";
  if (scope.length === 0 || scope.length > MAX_SCOPE_LENGTH) return "";
  return scope;
}

function isFreshTimestamp(timestamp: unknown, nowMs: number): timestamp is number {
  return typeof timestamp === "number" && timestamp <= nowMs + COMPOSER_HISTORY_FUTURE_SKEW_MS
    && nowMs - timestamp <= COMPOSER_HISTORY_MAX_AGE_MS;
}

const isId = (value: unknown): value is string => typeof value === "string" && value !== "" && value.length <= MAX_ID_LENGTH;

function parseEntry(raw: unknown, nowMs: number): ComposerHistoryEntry | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const { id, scope, text, insertedAt, state, storeGen, seenRev, baseRev, unacked, refused, synced } = raw as Partial<Record<keyof ComposerHistoryEntry, unknown>>;
  if (!isId(id) || normalizeScope(scope as string) === "" || typeof text !== "string" || text.trim() === ""
    || !isFreshTimestamp(insertedAt, nowMs)) return undefined;
  return Object.freeze({
    id, scope: scope as string, text, insertedAt,
    // An unknown state gets the one that asks for a look at the terminal.
    state: state === "sent" || state === "not_sent" ? state : "uncertain",
    ...parseComposerSync({ storeGen, seenRev, baseRev, unacked, refused }),
    ...(typeof synced === "boolean" ? { synced } : {}),
  });
}

/** The entry, null when it was deleted, undefined when there is neither. */
function readEntry(store: ComposerStorage | undefined, id: string, nowMs: number): ComposerHistoryEntry | null | undefined {
  const value = readStoredJson(store, COMPOSER_HISTORY_PREFIX + id);
  if (isFreshTimestamp((value as { deletedAt?: unknown } | undefined)?.deletedAt, nowMs)) return null;
  const entry = parseEntry(value, nowMs);
  return entry?.id === id ? entry : undefined;
}

// A deletion is final.
function certainty(entry: ComposerHistoryEntry | null | undefined): number {
  if (entry === undefined) return -1;
  return entry === null ? Infinity : CERTAINTY[entry.state];
}

// Another tab can have deleted the prompt or learned its outcome since: that
// stays. Returns what storage holds afterwards, undefined when it refused.
function writeEntry(
  store: ComposerStorage | undefined, id: string, entry: ComposerHistoryEntry | null, nowMs: number, stamp?: ComposerTextStamp,
): ComposerHistoryEntry | null | undefined {
  const stored = readEntry(store, id, nowMs);
  if (stored !== undefined && certainty(stored) >= certainty(entry)) return stored;
  // With a stamp, the server copy still has to hear of the deletion.
  return writeStored(store, COMPOSER_HISTORY_PREFIX + id, JSON.stringify(entry ?? { deletedAt: nowMs, ...stamp })) ? entry : undefined;
}

function importPreviousVersion(store: ComposerStorage, nowMs: number): void {
  // An open tab of that version can add a prompt meanwhile, so the list goes
  // only when it is still the one that was moved. If it keeps changing, the
  // next load goes on.
  for (let pass = 0; pass < 3; pass += 1) {
    const previous = readStoredJson(store, COMPOSER_HISTORY_V1_KEY);
    if (previous === undefined) return;
    let moved = true;
    for (const item of Array.isArray(previous) ? previous.slice(0, COMPOSER_HISTORY_MAX_ENTRIES) : []) {
      // It listed confirmed prompts only. What the key here says is known better.
      const entry = parseEntry({ ...item, state: "sent" }, nowMs);
      if (!entry || readEntry(store, entry.id, nowMs) !== undefined) continue;
      moved = writeEntry(store, entry.id, entry, nowMs) !== undefined && moved;
    }
    if (!moved) return;
    if (JSON.stringify(readStoredJson(store, COMPOSER_HISTORY_V1_KEY)) !== JSON.stringify(previous)) continue;
    removeStored(store, COMPOSER_HISTORY_V1_KEY);
    return;
  }
}

// One entry per text and session, the newest.
function newestEntries(entries: ComposerHistoryEntry[]): ComposerHistoryEntry[] {
  const texts = new Map<string, Set<string>>();
  return entries
    .sort((a, b) => b.insertedAt - a.insertedAt || CERTAINTY[b.state] - CERTAINTY[a.state])
    .filter(({ scope, text, draft }) => {
      const key = `${draft ? "draft" : ""}\u0000${scope}`;
      const known = texts.get(key) ?? new Set();
      texts.set(key, known);
      return !known.has(text) && known.add(text);
    });
}

// What storage has room for. Sent prompts make room first, and of those the ones
// that a server copy has.
function fitStorage(entries: ComposerHistoryEntry[]): ComposerHistoryEntry[] {
  const kept = new Set<ComposerHistoryEntry>();
  let total = 0;
  const place = ({ state, synced }: ComposerHistoryEntry): number => (state !== "sent" ? 0 : synced ? 2 : 1);
  for (const entry of [...entries].sort((a, b) => place(a) - place(b))) {
    const bytes = serializedBytes(entry);
    if (kept.size >= COMPOSER_HISTORY_MAX_ENTRIES || total + bytes > COMPOSER_HISTORY_MAX_STORAGE_BYTES) continue;
    kept.add(entry);
    total += bytes;
  }
  return entries.filter((entry) => kept.has(entry));
}

function listEntries({ stored, unsaved }: ComposerHistoryCache, nowMs: number): readonly ComposerHistoryEntry[] {
  const found = new Map<string, ComposerHistoryEntry>();
  for (const [id, entry] of [...(stored ?? []), ...unsaved]) {
    if (entry && isFreshTimestamp(entry.insertedAt, nowMs)) found.set(id, entry);
    else found.delete(id);
  }
  return Object.freeze(fitStorage(newestEntries([...found.values()])));
}

function loadEntries({ nowMs = Date.now(), storage, cache = defaultCache }: HistoryOptions = {}, useCached = false): readonly ComposerHistoryEntry[] {
  if (useCached && storage === undefined && cache === defaultCache && watchStorage() && cache.stored) {
    cache.entries ??= listEntries(cache, nowMs);
    if ([cache.entries[0], cache.entries.at(-1)].every((entry) => !entry || isFreshTimestamp(entry.insertedAt, nowMs))) return cache.entries;
  }
  const store = resolveStorage(storage);
  const stored = new Map<string, ComposerHistoryEntry | null>();
  const deleted: Array<Readonly<{ key: string; at: number; unsent: boolean }>> = [];
  if (store) {
    importPreviousVersion(store, nowMs);
    for (const [id, entry] of cache.unsaved) {
      const stamp = entry === null ? cache.unsavedDeletedStamps.get(id) : undefined;
      if (writeEntry(store, id, entry, nowMs, stamp) !== undefined) {
        cache.unsaved.delete(id);
        cache.unsavedDeletedStamps.delete(id);
      }
    }
    for (const key of storedKeys(store, COMPOSER_HISTORY_PREFIX)) {
      const value = readStoredJson(store, key);
      const { deletedAt: at, storeGen } = (value ?? {}) as { deletedAt?: unknown; storeGen?: unknown };
      const entry = parseEntry(value, nowMs);
      if (isFreshTimestamp(at, nowMs)) deleted.push({ key, at, unsent: storeGen !== undefined });
      else if (entry && key === COMPOSER_HISTORY_PREFIX + entry.id) stored.set(entry.id, entry);
      else removeStored(store, key);
    }
    // Without its mark, a deletion that no server copy has yet would not reach one.
    deleted.sort((a, b) => Number(b.unsent) - Number(a.unsent) || b.at - a.at);
    for (const { key } of deleted.splice(COMPOSER_HISTORY_MAX_DELETED)) removeStored(store, key);
    for (const { key } of deleted) stored.set(key.slice(COMPOSER_HISTORY_PREFIX.length), null);
  }
  cache.stored = stored;
  cache.entries = listEntries(cache, nowMs);
  const kept = new Set(cache.entries.map(({ id }) => id));
  for (const [id, entry] of [...stored, ...cache.unsaved]) {
    if (!entry || kept.has(id)) continue;
    // Not when it is deleted here: that waits for storage.
    if (cache.unsaved.get(id) !== null) cache.unsaved.delete(id);
    stored.delete(id);
    removeStored(store, COMPOSER_HISTORY_PREFIX + id);
  }
  return cache.entries;
}

// What a server copy lists. It stays in memory: storage gets only what was
// written in this browser.
let remote: readonly ComposerHistoryEntry[] = [];
let merged: Readonly<{ local: readonly ComposerHistoryEntry[]; remote: readonly ComposerHistoryEntry[]; entries: readonly ComposerHistoryEntry[] }> | undefined;

// Every prompt that is known, before one of the same text hides another. No
// limit applies: the server's list and the one here each have theirs.
function everyEntry(local: readonly ComposerHistoryEntry[], { stored, unsaved }: ComposerHistoryCache): ComposerHistoryEntry[] {
  const entries = new Map(local.map((entry) => [entry.id, entry]));
  for (const entry of remote) {
    const own = unsaved.has(entry.id) ? unsaved.get(entry.id) : stored?.get(entry.id);
    if (own === null) continue;
    // The session can have been restarted since: the server follows it.
    entries.set(entry.id, own && certainty(own) > certainty(entry) ? { ...own, scope: entry.scope } : entry);
  }
  return [...entries.values()];
}

function visibleEntries(options: HistoryOptions, useCached = false): readonly ComposerHistoryEntry[] {
  const local = loadEntries(options, useCached);
  if (options.storage !== undefined || options.cache !== undefined || remote.length === 0) return local;
  if (merged?.local !== local || merged.remote !== remote) merged = { local, remote, entries: Object.freeze(newestEntries(everyEntry(local, defaultCache))) };
  return merged.entries;
}

/**
 * Lists what a server copy has now. A prompt that it confirmed before and has
 * no longer was deleted or expired there, and goes here too. `replaced`: it was
 * started anew or went back, so nothing that it confirmed counts any more.
 */
export function followServerPrompts(entries: readonly ComposerHistoryEntry[], { storeGen, seenRev }: ComposerTextStamp, replaced = false): void {
  const before = listed(visibleEntries({}, true));
  const { stored } = defaultCache;
  const store = resolveStorage();
  const ids = new Set(entries.map(({ id }) => id));
  for (const [id, entry] of stored ?? []) {
    if (!entry?.synced || (entry.storeGen === storeGen && (ids.has(id) || (!replaced && (entry.seenRev ?? 0) > seenRev)))) continue;
    stored!.delete(id);
    removeStored(store, COMPOSER_HISTORY_PREFIX + id);
    defaultCache.entries = undefined;
  }
  remote = entries;
  if (listed(visibleEntries({}, true)) !== before) notifyHistoryListeners();
}

/** What this server copy still has to hear: prompts, and the ones that were deleted. `ids` are all that are stored. */
export function listUnsyncedPrompts(storeGen: string): Readonly<{
  prompts: readonly ComposerHistoryEntry[]; deleted: readonly string[]; ids: ReadonlySet<string>;
}> {
  const nowMs = Date.now();
  const store = resolveStorage();
  const prompts = new Map<string, ComposerHistoryEntry>();
  const deleted = new Set<string>();
  const ids = new Set<string>();
  const add = (entry: ComposerHistoryEntry | undefined): void => {
    if (!entry) return;
    ids.add(entry.id);
    if (!entry.synced && !entry.refused && entry.storeGen === storeGen) prompts.set(entry.id, entry);
  };
  for (const key of storedKeys(store, COMPOSER_HISTORY_PREFIX)) {
    const value = readStoredJson(store, key) as Readonly<{ deletedAt?: unknown; storeGen?: unknown }> | undefined;
    if (isFreshTimestamp(value?.deletedAt, nowMs)) {
      if (value!.storeGen === storeGen) deleted.add(key.slice(COMPOSER_HISTORY_PREFIX.length));
    } else add(parseEntry(value, nowMs));
  }
  for (const [id, entry] of defaultCache.unsaved) {
    if (entry) add(entry);
    else {
      prompts.delete(id);
      if (defaultCache.unsavedDeletedStamps.get(id)?.storeGen === storeGen) deleted.add(id);
    }
  }
  return { prompts: [...prompts.values()].sort((a, b) => a.insertedAt - b.insertedAt), deleted: [...deleted], ids };
}

type SentPrompt = Readonly<{ id: string; state: ComposerHistoryState }>;

// Notes in storage what the server copy made of a prompt, unless its state is
// another one by now.
function markEntry(store: ComposerStorage | undefined, { id, state }: SentPrompt, marks: Partial<ComposerHistoryEntry>): void {
  const entry = readEntry(store, id, Date.now());
  if (!entry || entry.state !== state) return;
  const { scope, text, insertedAt } = entry;
  const marked: ComposerHistoryEntry = Object.freeze({ id, scope, text, insertedAt, state, ...marks });
  if (!writeStored(store, COMPOSER_HISTORY_PREFIX + id, JSON.stringify(marked)) || !defaultCache.stored?.has(id)) return;
  defaultCache.stored.set(id, marked);
  defaultCache.entries = undefined;
}

/** The server copy does not take this prompt. It stays here, also after a reload. */
export function refuseServerPrompt(prompt: SentPrompt, { storeGen, seenRev }: ComposerTextStamp): void {
  markEntry(resolveStorage(), prompt, { storeGen, seenRev, refused: true });
}

/**
 * For a server copy that went back to an older state. What it still had to get
 * was written for a state that is gone: it stays here, unmarked.
 */
export function forgetServerPrompts({ storeGen, seenRev }: ComposerTextStamp): void {
  const store = resolveStorage();
  for (const key of storedKeys(store, COMPOSER_HISTORY_PREFIX)) {
    const value = readStoredJson(store, key) as Partial<ComposerHistoryEntry> & Readonly<{ deletedAt?: number }> | undefined;
    if (value?.storeGen !== storeGen) continue;
    const settled = value.deletedAt !== undefined || value.synced || value.refused;
    writeStored(store, key, JSON.stringify({ ...value, ...(settled ? { seenRev: Math.min(value.seenRev ?? 0, seenRev) } : NOT_SYNCED) }));
  }
  const { unsaved, unsavedDeletedStamps } = defaultCache;
  for (const [id, entry] of unsaved) if (entry?.storeGen === storeGen) unsaved.set(id, Object.freeze({ ...entry, ...NOT_SYNCED }));
  for (const [id, stamp] of unsavedDeletedStamps) {
    if (stamp.storeGen === storeGen) unsavedDeletedStamps.set(id, { storeGen, seenRev: Math.min(stamp.seenRev, seenRev) });
  }
  rereadStorage();
}

/** The server copy has these: prompts in the state that was sent, and deletions. */
export function confirmServerPrompts(sent: readonly SentPrompt[], deleted: readonly string[], { storeGen, seenRev }: ComposerTextStamp): void {
  const store = resolveStorage();
  for (const prompt of sent) markEntry(store, prompt, { storeGen, seenRev, synced: true });
  for (const id of deleted) {
    if (defaultCache.unsavedDeletedStamps.get(id)?.storeGen === storeGen) defaultCache.unsavedDeletedStamps.delete(id);
    const value = readStoredJson(store, COMPOSER_HISTORY_PREFIX + id) as { deletedAt?: unknown } | undefined;
    if (value?.deletedAt !== undefined) writeStored(store, COMPOSER_HISTORY_PREFIX + id, JSON.stringify({ deletedAt: value.deletedAt }));
  }
}

function historyChanged(options: HistoryOptions): readonly ComposerHistoryEntry[] {
  const entries = loadEntries(options);
  if ((options.cache ?? defaultCache) === defaultCache) notifyHistoryListeners();
  return entries;
}

export function newComposerHistoryId(nowMs = Date.now()): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return crypto.randomUUID();
    }
  } catch {
    // Fall back to monotonic timestamp-prefixed ID in environments without randomUUID.
  }
  entrySerial = (entrySerial + 1) & 0xfffff;
  const random = Math.floor(Math.random() * 0xffffffff).toString(36);
  return `${Math.max(0, Math.floor(nowMs)).toString(36)}-${entrySerial.toString(36)}-${random}`;
}

/**
 * Sweeps expired (>72h) Composer text from browser storage on app boot and
 * periodically while a page remains open, even on non-terminal routes, and
 * lists Inserts whose page went before it heard of them.
 */
export function pruneComposerHistory(options: HistoryOptions = {}): number {
  const nowMs = options.nowMs ?? Date.now();
  const before = (options.cache ?? defaultCache).entries?.length ?? 0;
  expireComposerDrafts(insertBackends({ ...options, nowMs }));
  recoverComposerInserts({ ...options, nowMs, startedBefore: nowMs - ABANDONED_INSERT_MS });
  return Math.max(0, before - loadEntries({ ...options, nowMs }).length);
}

type RecordOptions = HistoryOptions & Readonly<{
  // The Insert's own id, so that recording it again updates one entry.
  id?: string;
  insertedAt?: number;
  // What a server copy needs. By default the text was written now.
  sync?: ComposerInsertSync;
}>;

// stored: the list holds the text in storage, or has no reason to. Otherwise
// the caller must keep its own copy.
function addEntry(
  text: string,
  scope: string | null | undefined,
  state: ComposerHistoryState,
  options: RecordOptions = {},
): Readonly<{ entry?: ComposerHistoryEntry; stored: boolean }> {
  const { nowMs = Date.now(), cache = defaultCache, id = newComposerHistoryId(nowMs) } = options;
  const insertedAt = Math.min(options.insertedAt ?? nowMs, nowMs);
  const normalizedScope = normalizeScope(scope);
  if (typeof text !== "string" || text.trim() === "" || normalizedScope === "" || !isFreshTimestamp(insertedAt, nowMs)) return { stored: true };
  const store = resolveStorage(options.storage);
  const stored = readEntry(store, id, nowMs);
  const unsaved = cache.unsaved.get(id);
  const known = certainty(unsaved) > certainty(stored) ? unsaved : stored;
  if (known === null) return { stored: true };
  if (known && certainty(known) > CERTAINTY[state]) return { entry: known, stored: known === stored };
  const same = (item: ComposerHistoryEntry): boolean => item.id === id || (item.scope === normalizedScope && item.text === text);
  const sync: ComposerInsertSync = options.sync ?? composerSync()?.stamp() ?? {};
  const entry: ComposerHistoryEntry = Object.freeze({
    id, scope: normalizedScope, text, insertedAt, state, ...parseComposerSync(sync),
  });
  // It is in the terminal, so it is listed only if every device can have it. The
  // others can be the only copy: they may take the whole budget.
  if (state === "sent" && !fitsServerCopy(text)) {
    // Too long to list, but it was sent: it must not stay listed as anything else.
    deleteEntries(loadEntries(options).filter((item) => same(item) && item.insertedAt <= insertedAt), options);
    return { stored: true };
  }
  if (writeEntry(store, id, entry, nowMs) === undefined) cache.unsaved.set(id, entry);
  else {
    cache.unsaved.delete(id);
    cache.unsavedDeletedStamps.delete(id);
  }
  if (sync.storeGen !== undefined) composerSync()?.promptsChanged();
  // A newer entry can have the same text, or the limits drop this one, which
  // loses nothing when it was sent.
  const holder = historyChanged(options).find(same);
  return holder ? { entry: holder, stored: !cache.unsaved.has(holder.id) } : { stored: state === "sent" };
}

function deleteEntries(entries: readonly ComposerHistoryEntry[], options: HistoryOptions = {}): void {
  if (entries.length === 0) return;
  const { nowMs = Date.now(), cache = defaultCache } = options;
  const store = resolveStorage(options.storage);
  for (const { id, storeGen, seenRev = 0 } of entries) {
    releaseComposerInsert(id, insertBackends(options));
    cache.unsaved.delete(id);
    cache.unsavedDeletedStamps.delete(id);
    const stamp = storeGen === undefined ? undefined : { storeGen, seenRev };
    if (writeEntry(store, id, null, nowMs, stamp) === null) continue;
    removeStored(store, COMPOSER_HISTORY_PREFIX + id);
    if (writeEntry(store, id, null, nowMs, stamp) === null) continue;
    cache.unsaved.set(id, null);
    if (stamp) cache.unsavedDeletedStamps.set(id, stamp);
  }
  historyChanged(options);
  composerSync()?.promptsChanged();
}

// Those of the default list include what a server copy has.
function knownEntries(options: HistoryOptions = {}): readonly ComposerHistoryEntry[] {
  const local = loadEntries(options);
  return options.storage === undefined && options.cache === undefined ? everyEntry(local, defaultCache) : local;
}

/**
 * Records a confirmed-inserted Composer prompt in browser-local history, and
 * returns its entry once that is stored. Unverified (empty-scope), empty/
 * whitespace-only, and oversized prompts are ignored. Re-inserting identical
 * text within the same session bumps it to top.
 */
export function recordComposerHistory(
  text: string,
  scope: string | null | undefined,
  options?: RecordOptions,
): ComposerHistoryEntry | undefined {
  const { entry, stored } = addEntry(text, scope, "sent", options);
  return stored ? entry : undefined;
}

/**
 * Lists text that was never handed to the terminal, for lack of another place.
 * False when it could not be stored: the caller must hold on to its copy.
 */
export function recordUnsentComposerPrompt(
  text: string,
  scope: string | null | undefined,
  options?: RecordOptions,
): boolean {
  return addEntry(text, scope, "not_sent", options).stored;
}

/** Lists an Insert with its outcome. Its held copy, and the draft it left, go only once the entry is stored. */
export function finishComposerInsert(insert: ComposerPendingInsert, state: ComposerHistoryState, options: HistoryOptions = {}): boolean {
  const { id, startedAt, storeGen, seenRev, baseRev, unacked } = insert;
  const { stored } = addEntry(insert.text, insert.scope, state, { ...options, id, insertedAt: startedAt, sync: { storeGen, seenRev, baseRev, unacked } });
  if (stored || state === "sent") clearInsertedDraft(insert, insertBackends(options));
  if (stored) releaseComposerInsert(insert.id, insertBackends(options));
  else if (state !== "uncertain") holdComposerInsert({ ...insert, outcome: state }, insertBackends(options));
  return stored;
}

/** Lists the held Inserts of a session, or of all: whoever waited for them is gone. */
export function recoverComposerInserts(options: HistoryOptions & Readonly<{ scope?: string; startedBefore?: number }> = {}): void {
  const { scope, startedBefore = Infinity, ...rest } = options;
  for (const insert of listComposerInserts(insertBackends(rest))) {
    if ((scope !== undefined && insert.scope !== scope) || insert.startedAt >= startedBefore) continue;
    // The held copy has the text.
    clearInsertedDraft(insert, insertBackends(rest));
    finishComposerInsert(insert, insert.outcome ?? "uncertain", rest);
  }
}

/** Whether only this tab has a prompt of the session that the terminal may not have. */
export function hasUnstoredComposerPrompt(
  scope: string | undefined, { retry = false, ...options }: HistoryOptions & Readonly<{ retry?: boolean }> = {},
): boolean {
  const { unsaved } = options.cache ?? defaultCache;
  if (unsaved.size === 0) return false;
  if (retry) loadEntries(options);
  const held = new Set(listComposerInserts(insertBackends(options)).map(({ id }) => id));
  return [...unsaved.values()].some((entry) => entry !== null && entry.scope === scope && entry.state !== "sent" && !held.has(entry.id));
}

export function listComposerHistory(
  options: HistoryOptions & Readonly<{ scope?: string | null; filter?: ComposerHistoryFilter }> = {},
): readonly ComposerHistoryEntry[] {
  const normalizedScope = normalizeScope(options.scope);
  const all = visibleEntries(options, true);
  // The draft that a session has in its own box is not listed there.
  const listable = all.some(({ draft, scope }) => draft?.shown && scope === normalizedScope)
    ? Object.freeze(all.filter(({ draft, scope }) => !draft?.shown || scope !== normalizedScope))
    : all;
  if (options.filter === "all") return listable;
  if (normalizedScope === "") return Object.freeze([]);
  return Object.freeze(listable.filter((entry) => entry.scope === normalizedScope));
}

export function countComposerHistory(
  scope: string | null | undefined,
  options?: HistoryOptions,
): ComposerHistoryCounts {
  const normalizedScope = normalizeScope(scope);
  const all = listComposerHistory({ ...options, scope, filter: "all" });
  let sessionCount = 0;
  if (normalizedScope !== "") {
    for (const entry of all) {
      if (entry.scope === normalizedScope) sessionCount += 1;
    }
  }
  return Object.freeze({ session: sessionCount, all: all.length });
}

export function removeComposerHistoryEntry(id: string, options?: HistoryOptions): boolean {
  const known = knownEntries(options);
  const entry = known.find((item) => item.id === id);
  if (entry?.draft) composerSync()?.removeDraft(entry.draft, entry.scope);
  // With those that it hides: they would show up in its place.
  else if (entry) deleteEntries(known.filter((item) => item.id === id || (!item.draft && item.scope === entry.scope && item.text === entry.text)), options);
  return entry !== undefined;
}

/**
 * Deletes the prompts that the list shows, or those of them in `only`. The
 * operator has not seen what it leaves out for lack of room, or as an older copy
 * of the same text: that stays, and is listed next.
 */
export function clearComposerHistory(
  options: HistoryOptions & Readonly<{ scope?: string | null; filter?: ComposerHistoryFilter; only?: ReadonlySet<string> }> = {},
): number {
  // A draft was never inserted: it is no prompt to clear.
  const entries = listComposerHistory({ ...options, filter: options.filter ?? "all" }).filter(({ id, draft }) => !draft && (options.only?.has(id) ?? true));
  deleteEntries(entries, options);
  return entries.length;
}

export function formatComposerHistoryPreview(
  text: string,
  maxChars = COMPOSER_HISTORY_PREVIEW_MAX_CHARS,
): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) return trimmed;
  // The start is enough: a prompt can be long, and a list has many.
  const chars = Array.from(trimmed.slice(0, 2 * maxChars + 2));
  if (chars.length <= maxChars) return trimmed;
  return `${chars.slice(0, Math.max(1, maxChars - 1)).join("").trimEnd()}\u2026`;
}

export function formatComposerHistoryAge(insertedAt: number, nowMs = Date.now()): string {
  const diffMs = Math.max(0, nowMs - insertedAt);
  const diffSec = Math.floor(diffMs / 1000);
  if (diffSec < 45) return "just now";
  const diffMin = Math.max(1, Math.round(diffSec / 60));
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.max(1, Math.floor(diffMin / 60));
  if (diffHr < 24) return `${diffHr}h ago`;
  return `${Math.max(1, Math.floor(diffHr / 24))}d ago`;
}

export function formatComposerHistoryMeta(
  entry: Pick<ComposerHistoryEntry, "text" | "insertedAt">,
  nowMs = Date.now(),
): string {
  const age = formatComposerHistoryAge(entry.insertedAt, nowMs);
  const { text } = entry;
  let chars = 0;
  let lines = 1;
  for (let index = 0; index < text.length; index += 1, chars += 1) {
    const unit = text.charCodeAt(index);
    if (unit === 10) lines += 1;
    // Both halves of a pair are one character.
    else if (unit >= 0xd800 && unit < 0xdc00 && (text.charCodeAt(index + 1) & 0xfc00) === 0xdc00) index += 1;
  }
  const sizePart = lines > 1
    ? `${lines.toLocaleString()} lines \u00b7 ${chars.toLocaleString()} ch`
    : `${chars.toLocaleString()} ch`;
  return `${age} \u00b7 ${sizePart}`;
}
