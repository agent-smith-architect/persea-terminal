import { composerSync, type ComposerTextStamp } from "./composer_sync_port";
import { normalizeComposedText } from "./dictation_insertion";

// What the Composer keeps in this browser for one session: its draft, how far
// that draft's older copies are obsolete, and Inserts without an outcome. Each
// has a key of its own, so no tab rewrites what another one stored.
const COMPOSER_PREFIX = "persea-terminal.composer.";
const DRAFT_PREFIX = "persea-terminal.composer.draft.v2.";
const GENERATION_PREFIX = "persea-terminal.composer.draft.generation.v2.";
const PENDING_PREFIX = "persea-terminal.composer.pending.v2.";
const REMOVAL_PREFIX = "persea-terminal.composer.removal.v2.";
export const COMPOSER_DRAFT_INDEX_KEY = "persea-terminal.composer.draft.index.v2";
// Read only. A tab that still runs the previous version writes and prunes these.
const V1_DRAFT_PREFIX = "persea-terminal.composer.draft.v1.";

// Bytes as counted by storageBytes: 256 KiB holds about 128K ASCII characters.
export const MAX_COMPOSER_DRAFT_ENTRIES = 64;
export const MAX_COMPOSER_DRAFT_TOTAL_BYTES = 1024 * 1024;
export const MAX_COMPOSER_DRAFT_ENTRY_BYTES = 256 * 1024;
// 72 hours: survives multi-day mobile continuity without leaving drafts on
// shared devices for a week.
export const MAX_COMPOSER_DRAFT_AGE_MS = 72 * 60 * 60 * 1000;
const FUTURE_SKEW_MS = 60_000;

export type ComposerStorage = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;

export type ComposerDraftBackends = Readonly<{
  primary?: ComposerStorage | null;
  fallback?: ComposerStorage | null;
  now?: () => number;
  maxEntryBytes?: number;
  maxTotalBytes?: number;
  maxEntries?: number;
  maxAgeMs?: number;
}>;

/** What a server copy of the draft needs. Kept from one save to the next. */
export type ComposerDraftSync = Readonly<{
  // The session's record there, and the revision of its draft that this text
  // was, or was written on from.
  recordId?: string;
  baseRev?: number;
  // What the browser had seen when the text was written.
  seenRev?: number;
  storeGen?: string;
  // The operation that carries this text, and earlier ones without an answer.
  opId?: string;
  unacked?: readonly string[];
  // The server does not have this text yet.
  dirty?: boolean;
  // It does not take this text. Only an edit makes it another one to try.
  refused?: boolean;
}>;

/** An empty `text` is an explicit clear: the draft was sent, cleared or deleted. */
export type ComposerDraftRecord = ComposerDraftSync & Readonly<{
  text: string;
  mode: "prose" | "code";
  size: "compact" | "expanded";
  savedAt: number;
  // When the last draft of another tab that the writer had seen was saved. Lets
  // the author of a later one find that it was replaced unseen.
  seenAt?: number;
}>;

/** An Insert that was handed to the terminal and is not in Recent prompts yet. */
export type ComposerPendingInsert = Readonly<{
  id: string;
  scope: string;
  text: string;
  startedAt: number;
  // When the stored draft it was written in was saved.
  draftAt?: number;
  // Known, but there was no room to list it.
  outcome?: "sent" | "not_sent";
}> & ComposerInsertSync;

/** For a server copy: the draft there that this Insert was written in, and may clear. */
export type ComposerInsertSync = Pick<ComposerDraftSync, "storeGen" | "seenRev" | "baseRev" | "unacked">;

/** Another session's draft that the operator removed, until a server copy knows. */
export type ComposerDraftRemoval = Readonly<{ recordId: string; rev: number; scope: string; opId: string; storeGen: string; at: number }>;

export type WriteDraftResult = Readonly<{
  stored: boolean;
  durable: boolean;
}>;

export type StoredComposerDraft = Readonly<{
  // Absent: nothing is stored. That is not a clear.
  draft?: ComposerDraftRecord;
  durable: boolean;
  // Copies of this draft saved up to this time are obsolete.
  generation: number;
  // Other text whose place the draft took just now, because it is newer.
  displaced?: string;
}>;

// Outlives the draft's record, which makes room for other sessions.
type Generation = Readonly<{ at: number; cleared: boolean }>;

type DraftIndexEntry = Readonly<{ scope: string; bytes: number; savedAt: number; cleared?: true }>;

const textEncoder = new TextEncoder();

// Use the larger of UTF-8 byte length and UTF-16 code-unit bytes so browser
// storage ceilings (which Safari/WebKit count in UTF-16) are never underestimated.
export function storageBytes(value: string): number {
  return Math.max(textEncoder.encode(value).byteLength, value.length * 2);
}

/** The one measure for every Composer limit: the size as stored, JSON escapes included. */
export function serializedBytes(value: unknown): number {
  return storageBytes(JSON.stringify(value));
}

export const jsonBytes = (value: unknown): number => textEncoder.encode(JSON.stringify(value)).byteLength;

/**
 * The most that a server copy takes of one text, as JSON in UTF-8 without its
 * quotes: every Insert that the terminal accepts, 256 KiB, also of characters
 * that JSON doubles.
 */
export const MAX_COMPOSER_SHARED_TEXT_BYTES = 512 * 1024;
export const fitsServerCopy = (text: string): boolean => jsonBytes(text) - 2 <= MAX_COMPOSER_SHARED_TEXT_BYTES;

// Room for a record's other fields.
const RECORD_OVERHEAD_BYTES = 1024;
const MAX_UNACKED = 8;

/** The fields of a draft that no server copy has. */
export const NOT_SYNCED: ComposerDraftSync = Object.freeze({
  recordId: undefined, baseRev: undefined, seenRev: undefined, storeGen: undefined, opId: undefined, unacked: undefined, dirty: undefined, refused: undefined,
});

/** Whether a draft of this text can be stored. */
export function composerDraftFitsStorage(text: string, maxEntryBytes = MAX_COMPOSER_DRAFT_ENTRY_BYTES): boolean {
  return serializedBytes(text) + RECORD_OVERHEAD_BYTES <= maxEntryBytes;
}

/** The key whose storage event announces another tab's change to this draft. */
export function composerDraftKey(scope: string): string {
  return DRAFT_PREFIX + scope;
}

type Backends = Readonly<{
  primary: ComposerStorage | undefined;
  fallback: ComposerStorage | undefined;
  now: number;
  maxEntryBytes: number;
  maxTotalBytes: number;
  maxEntries: number;
  maxAgeMs: number;
}>;

function browserStorage(name: "localStorage" | "sessionStorage"): ComposerStorage | undefined {
  try {
    return typeof window !== "undefined" ? window[name] : undefined;
  } catch {
    return undefined;
  }
}

function resolveBackends(options?: ComposerDraftBackends): Backends {
  return {
    primary: options?.primary === undefined ? browserStorage("localStorage") : (options.primary ?? undefined),
    fallback: options?.fallback === undefined ? browserStorage("sessionStorage") : (options.fallback ?? undefined),
    now: options?.now ? options.now() : Date.now(),
    maxEntryBytes: options?.maxEntryBytes ?? MAX_COMPOSER_DRAFT_ENTRY_BYTES,
    maxTotalBytes: options?.maxTotalBytes ?? MAX_COMPOSER_DRAFT_TOTAL_BYTES,
    maxEntries: options?.maxEntries ?? MAX_COMPOSER_DRAFT_ENTRIES,
    maxAgeMs: options?.maxAgeMs ?? MAX_COMPOSER_DRAFT_AGE_MS,
  };
}

/** A stored JSON value; undefined when there is none, or it cannot be read. */
export function readStoredJson(store: ComposerStorage | undefined, key: string): unknown {
  try {
    return JSON.parse(store?.getItem(key) ?? "null") ?? undefined;
  } catch {
    return undefined;
  }
}

export function writeStored(store: ComposerStorage | undefined, key: string, value: string): boolean {
  if (!store) return false;
  try {
    store.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

export function removeStored(store: ComposerStorage | undefined, key: string): void {
  try { store?.removeItem(key); } catch { /* storage is not available */ }
}

export function storedKeys(store: ComposerStorage | undefined, prefix: string): string[] {
  const keys: string[] = [];
  try {
    for (let index = 0; index < (store?.length ?? 0); index += 1) {
      const key = store!.key(index);
      if (key?.startsWith(prefix)) keys.push(key);
    }
  } catch { /* storage is not available */ }
  return keys;
}

function isFresh(at: unknown, { now, maxAgeMs }: Backends): at is number {
  return typeof at === "number" && now - at <= maxAgeMs && at <= now + FUTURE_SKEW_MS;
}

const isId = (value: unknown): value is string => typeof value === "string" && value !== "" && value.length <= 128;
export const isRevision = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

export function parseComposerSync(value: Partial<Record<keyof ComposerDraftSync, unknown>>): ComposerDraftSync {
  const { recordId, baseRev, seenRev, storeGen, opId, unacked, dirty, refused } = value;
  return {
    ...(isId(recordId) ? { recordId } : {}),
    ...(isRevision(baseRev) ? { baseRev } : {}),
    ...(isRevision(seenRev) ? { seenRev } : {}),
    ...(isId(storeGen) ? { storeGen } : {}),
    ...(isId(opId) ? { opId } : {}),
    ...(Array.isArray(unacked) ? { unacked: unacked.filter(isId).slice(-MAX_UNACKED) } : {}),
    ...(typeof dirty === "boolean" ? { dirty } : {}),
    ...(refused === true ? { refused } : {}),
  };
}

function readDraft(store: ComposerStorage | undefined, key: string, backends: Backends): ComposerDraftRecord | undefined {
  const value = readStoredJson(store, key) as Partial<ComposerDraftRecord> | undefined;
  if (typeof value?.text !== "string" || !isFresh(value.savedAt, backends)
    || (value.mode !== "prose" && value.mode !== "code")
    || (value.size !== "compact" && value.size !== "expanded")) return undefined;
  const { text, mode, size, savedAt, seenAt } = value;
  return { ...parseComposerSync(value), text, mode, size, savedAt, ...(typeof seenAt === "number" ? { seenAt } : {}) };
}

function readGeneration(store: ComposerStorage | undefined, scope: string): Generation {
  const value = readStoredJson(store, GENERATION_PREFIX + scope) as Partial<Generation> | undefined;
  return typeof value?.at === "number" ? { at: value.at, cleared: value.cleared === true } : { at: 0, cleared: false };
}

function raiseGeneration(store: ComposerStorage | undefined, scope: string, at: number, cleared: boolean): boolean {
  const current = readGeneration(store, scope);
  if (current.at >= at && (current.cleared || !cleared)) return true;
  return writeStored(store, GENERATION_PREFIX + scope, JSON.stringify({ at: Math.max(at, current.at), cleared } satisfies Generation));
}

function readIndex(store: ComposerStorage): DraftIndexEntry[] {
  const parsed = readStoredJson(store, COMPOSER_DRAFT_INDEX_KEY);
  if (!Array.isArray(parsed)) return [];
  const byScope = new Map<string, DraftIndexEntry>();
  for (const item of parsed as Array<Partial<DraftIndexEntry> | null>) {
    if (typeof item?.scope !== "string" || typeof item.bytes !== "number" || !(item.bytes >= 0)
      || typeof item.savedAt !== "number" || byScope.has(item.scope)) continue;
    const { scope, bytes, savedAt } = item;
    byScope.set(scope, { scope, bytes, savedAt, ...(item.cleared === true ? { cleared: true } : {}) });
  }
  return [...byScope.values()];
}

function writeIndex(store: ComposerStorage, entries: readonly DraftIndexEntry[]): void {
  if (entries.length === 0) removeStored(store, COMPOSER_DRAFT_INDEX_KEY);
  else writeStored(store, COMPOSER_DRAFT_INDEX_KEY, JSON.stringify(entries));
}

function indexEntry(scope: string, value: string, draft: Pick<ComposerDraftRecord, "text" | "savedAt">): DraftIndexEntry {
  return { scope, bytes: storageBytes(value), savedAt: draft.savedAt, ...(draft.text === "" ? { cleared: true } : {}) };
}

// Removes a draft that the index chose. Another tab can have saved it again
// since: then it stays, and its new entry is returned.
function evict(store: ComposerStorage, entry: DraftIndexEntry, backends: Backends): DraftIndexEntry | undefined {
  const key = DRAFT_PREFIX + entry.scope;
  const draft = readDraft(store, key, backends);
  if (draft && draft.savedAt > entry.savedAt) return indexEntry(entry.scope, store.getItem(key)!, draft);
  removeStored(store, key);
  if (!entry.cleared) raiseGeneration(store, entry.scope, entry.savedAt, false);
  return undefined;
}

// A clear has no text to lose, then the oldest goes.
const evictionOrder = (a: DraftIndexEntry, b: DraftIndexEntry): number => Number(!a.cleared) - Number(!b.cleared) || a.savedAt - b.savedAt;

// The other drafts that stay beside one of this size, the first to go first.
function makeRoom(store: ComposerStorage, scope: string, bytes: number, backends: Backends): DraftIndexEntry[] {
  const kept: DraftIndexEntry[] = [];
  for (const entry of readIndex(store)) {
    if (entry.scope === scope) continue;
    const current = isFresh(entry.savedAt, backends) ? entry : evict(store, entry, backends);
    if (current) kept.push(current);
  }
  kept.sort(evictionOrder);
  let total = kept.reduce((sum, entry) => sum + entry.bytes, bytes);
  while (kept.length > 0 && (kept.length >= backends.maxEntries || total > backends.maxTotalBytes)) {
    const first = kept.shift()!;
    const current = evict(store, first, backends);
    total += (current?.bytes ?? 0) - first.bytes;
    if (current) kept.splice(0, kept.length, ...[...kept, current].sort(evictionOrder));
  }
  return kept;
}

function writeDraft(scope: string, draft: ComposerDraftRecord, backends: Backends): WriteDraftResult {
  const { primary, fallback } = backends;
  const key = DRAFT_PREFIX + scope;
  const value = JSON.stringify(draft);
  if (primary) {
    const entry = indexEntry(scope, value, draft);
    const others = makeRoom(primary, scope, entry.bytes, backends);
    let durable = writeStored(primary, key, value);
    if (!durable) {
      // Storage is full: the older half makes room, once.
      for (const older of others.splice(0, Math.ceil(others.length / 2))) {
        const current = evict(primary, older, backends);
        if (current) others.push(current);
      }
      durable = writeStored(primary, key, value);
    }
    if (durable) {
      writeIndex(primary, [...others, entry]);
      // A draft after a clear ends it: should this record go, that is an eviction.
      const generation = readGeneration(primary, scope);
      if (draft.text !== "" && generation.cleared) {
        writeStored(primary, GENERATION_PREFIX + scope, JSON.stringify({ at: generation.at, cleared: false } satisfies Generation));
      }
      removeStored(fallback, key);
      return { stored: true, durable };
    }
    const stored = writeStored(fallback, key, value);
    if (stored || draft.text === "") {
      // The older copy must not come back over this one.
      removeStored(primary, key);
      writeIndex(primary, others);
    }
    return { stored, durable };
  }
  return { stored: writeStored(fallback, key, value), durable: false };
}

/**
 * Stores a session's draft, or an explicit clear when its text is empty, in
 * localStorage (surviving mobile browser exits and OS tab evictions), and in
 * sessionStorage only when that is unavailable or full.
 */
export function saveComposerDraft(
  scope: string,
  draft: ComposerDraftRecord,
  options?: ComposerDraftBackends,
): WriteDraftResult {
  const backends = resolveBackends(options);
  if (!composerDraftFitsStorage(draft.text, backends.maxEntryBytes)) return { stored: false, durable: false };
  const current = readOwnDraft(scope, backends);
  const result = storeDraft(scope, withChange(current, draft, composerSync()?.stamp()), backends);
  if (result.stored && current?.text !== draft.text) composerSync()?.draftChanged(scope);
  return result;
}

function readOwnDraft(scope: string, backends: Backends): ComposerDraftRecord | undefined {
  const key = DRAFT_PREFIX + scope;
  return readDraft(backends.primary, key, backends) ?? readDraft(backends.fallback, key, backends);
}

// Other text is a new change for a server copy. The operation of the text
// before it can still arrive, so it is remembered.
function withChange(current: ComposerDraftRecord | undefined, draft: ComposerDraftRecord, stamp?: ComposerTextStamp): ComposerDraftRecord {
  const merged = { ...current, ...draft };
  // A draft that lost its place in storage, stored again: nobody wrote it now.
  if (current?.text === draft.text || (!current && draft.dirty === false)) return merged;
  if (!stamp && current?.storeGen === undefined) return merged;
  const { recordId, baseRev, opId, unacked = [], refused, ...rest } = merged;
  // The server copy was started anew: it has no draft that this one follows.
  if (stamp && stamp.storeGen !== current?.storeGen) return { ...rest, ...stamp, dirty: true };
  return {
    ...rest, recordId, baseRev, dirty: true,
    seenRev: Math.max(merged.seenRev ?? 0, stamp?.seenRev ?? 0),
    unacked: [...unacked, ...(opId === undefined ? [] : [opId])].slice(-MAX_UNACKED),
  };
}

function storeDraft(scope: string, draft: ComposerDraftRecord, backends: Backends): WriteDraftResult {
  const { primary, fallback } = backends;
  const key = DRAFT_PREFIX + scope;
  if (draft.text === "") {
    // First, so that no copy can bring the text back whatever happens next.
    if (!raiseGeneration(primary, scope, draft.savedAt, true)) {
      removeStored(primary, key);
      raiseGeneration(primary, scope, draft.savedAt, true);
    }
    removeStored(fallback, key);
    for (const store of [primary, fallback]) removeStored(store, V1_DRAFT_PREFIX + scope);
  }
  return writeDraft(scope, draft, backends);
}

/** Changes what a server copy needs, not the draft. An undefined field is removed. */
export function updateComposerDraftSync(scope: string, sync: ComposerDraftSync, options?: ComposerDraftBackends): void {
  const backends = resolveBackends(options);
  const current = readOwnDraft(scope, backends);
  if (current) writeDraft(scope, { ...current, ...sync }, backends);
}

/**
 * Stores the draft that a server copy has, as another tab would: the box of the
 * session follows it. False when it does not fit in this browser.
 */
export function storeServerDraft(
  scope: string, text: string, sync: ComposerTextStamp & Readonly<{ recordId: string; baseRev: number }>, options?: ComposerDraftBackends,
): boolean {
  const backends = resolveBackends(options);
  const current = readOwnDraft(scope, backends);
  return composerDraftFitsStorage(text, backends.maxEntryBytes) && storeDraft(scope, {
    mode: current?.mode ?? "code", size: current?.size ?? "compact", text,
    savedAt: Math.max(backends.now, (current?.savedAt ?? 0) + 1), seenAt: current?.savedAt ?? 0,
    ...sync, dirty: false,
  }, backends).stored;
}

/** The sessions with a draft that this server copy does not have yet, and may take. */
export function listUnsyncedComposerDrafts(storeGen: string, options?: ComposerDraftBackends): string[] {
  const backends = resolveBackends(options);
  const scopes = new Set<string>();
  for (const store of [backends.primary, backends.fallback]) {
    for (const key of storedKeys(store, DRAFT_PREFIX)) {
      const draft = readDraft(store, key, backends);
      if (draft?.dirty && !draft.refused && draft.storeGen === storeGen) scopes.add(key.slice(DRAFT_PREFIX.length));
    }
  }
  return [...scopes];
}

/**
 * The newest revision of this server copy that anything here is marked with. A
 * copy that answers with an older one was put back from a backup.
 */
export function newestSeenRevision(storeGen: string, options?: ComposerDraftBackends): number {
  const { primary, fallback } = resolveBackends(options);
  let newest = 0;
  for (const store of [primary, fallback]) {
    for (const key of storedKeys(store, COMPOSER_PREFIX)) {
      const value = readStoredJson(store, key) as ComposerDraftSync | undefined;
      if (value?.storeGen === storeGen && isRevision(value.seenRev)) newest = Math.max(newest, value.seenRev);
    }
  }
  return newest;
}

/**
 * For a server copy that went back to an older state. It no longer has what it
 * confirmed since, and what is still unsent was written for a state that is
 * gone: both stay here, unmarked, until somebody edits them.
 */
export function forgetServerDrafts({ storeGen, seenRev }: ComposerTextStamp, options?: ComposerDraftBackends): void {
  const backends = resolveBackends(options);
  for (const store of [backends.primary, backends.fallback]) {
    for (const key of storedKeys(store, DRAFT_PREFIX)) {
      const draft = readDraft(store, key, backends);
      if (draft?.storeGen === storeGen && (draft.dirty || (draft.seenRev ?? 0) > seenRev)) writeStored(store, key, JSON.stringify({ ...draft, ...NOT_SYNCED }));
    }
  }
  for (const insert of listComposerInserts(options)) if (insert.storeGen === storeGen) holdComposerInsert({ ...insert, ...NOT_SYNCED }, options);
  for (const { recordId } of listDraftRemovals(storeGen, options)) releaseDraftRemoval(recordId, options);
}

/** Keeps a removal until the server copy has it: the page can go before. */
export function holdDraftRemoval(removal: ComposerDraftRemoval, options?: ComposerDraftBackends): void {
  const { primary, fallback } = resolveBackends(options);
  const [key, value] = [REMOVAL_PREFIX + removal.recordId, JSON.stringify(removal)];
  if (!writeStored(primary, key, value)) writeStored(fallback, key, value);
}

export function releaseDraftRemoval(recordId: string, options?: ComposerDraftBackends): void {
  const { primary, fallback } = resolveBackends(options);
  for (const store of [primary, fallback]) removeStored(store, REMOVAL_PREFIX + recordId);
}

export function listDraftRemovals(storeGen: string, options?: ComposerDraftBackends): ComposerDraftRemoval[] {
  const backends = resolveBackends(options);
  return [backends.primary, backends.fallback].flatMap((store) => storedKeys(store, REMOVAL_PREFIX).flatMap((key) => {
    const value = readStoredJson(store, key) as Partial<ComposerDraftRemoval> | undefined;
    if (!isId(value?.recordId) || !isRevision(value.rev) || typeof value.scope !== "string" || !isId(value.opId)
      || value.storeGen !== storeGen || !isFresh(value.at, backends)) return [];
    const { recordId, rev, scope, opId, at } = value;
    return [{ recordId, rev, scope, opId, storeGen, at }];
  }));
}

/** The mark of an Insert of what the session's box has now. */
export function composerInsertSync(scope: string, options?: ComposerDraftBackends): ComposerInsertSync {
  const stamp = composerSync()?.stamp();
  if (!stamp) return {};
  const draft = readOwnDraft(scope, resolveBackends(options));
  if (draft?.storeGen !== stamp.storeGen) return stamp;
  const { baseRev, unacked = [], opId } = draft;
  return { ...stamp, ...(baseRev === undefined ? {} : { baseRev }), unacked: [...unacked, ...(opId === undefined ? [] : [opId])].slice(-MAX_UNACKED) };
}

/**
 * Reads the newest draft of a session. This tab's sessionStorage and the
 * previous version can hold copies: a newer one is moved in, once, and one that
 * a clear or a later draft made obsolete never comes back. The previous
 * version's own copy stays for its open tabs until the next clear or 72 hours.
 */
export function readComposerDraft(scope: string, options?: ComposerDraftBackends): StoredComposerDraft {
  const backends = resolveBackends(options);
  const { primary, fallback } = backends;
  const key = DRAFT_PREFIX + scope;
  const own = readDraft(primary, key, backends);
  const { at, cleared } = readGeneration(primary, scope);
  let newest = own;
  let durable = primary !== undefined;
  for (const [store, copyKey] of [[fallback, key], [primary, V1_DRAFT_PREFIX + scope], [fallback, V1_DRAFT_PREFIX + scope]] as const) {
    const copy = readDraft(store, copyKey, backends);
    if (!copy || copy.savedAt <= Math.max(at, newest?.savedAt ?? 0)) continue;
    newest = copy;
    durable = store === primary;
  }
  if (newest && newest !== own) {
    // The copy comes with its own marks. The previous version has none, and
    // moving its text is no edit: it takes none of the draft that it replaces.
    const draft = own?.text === newest.text ? { ...own, ...newest } : newest;
    const displaced = own && own.text !== "" && own.text !== draft.text ? { displaced: own.text } : {};
    if (!writeDraft(scope, draft, backends).durable) return { draft, durable, generation: at, ...displaced };
    raiseGeneration(primary, scope, draft.savedAt, draft.text === "");
    return { draft, durable: true, generation: draft.savedAt, ...displaced };
  }
  if (primary) removeStored(fallback, key);
  const draft = own ?? (cleared ? { text: "", mode: "code", size: "compact", savedAt: at } as const : undefined);
  return { ...(draft ? { draft } : {}), durable, generation: at };
}

/** Keeps an Insert until its outcome is stored elsewhere. False when there is no room. */
export function holdComposerInsert(insert: ComposerPendingInsert, options?: ComposerDraftBackends): boolean {
  const { id, scope, text, startedAt, draftAt, outcome, storeGen, seenRev, baseRev, unacked } = insert;
  const backends = resolveBackends(options);
  const { primary, fallback } = backends;
  const key = PENDING_PREFIX + id;
  const value = JSON.stringify({ id, scope, text, startedAt, draftAt, outcome, storeGen, seenRev, baseRev, unacked });
  const holder = [primary, fallback].find((store) => readStoredJson(store, key) !== undefined);
  if (holder) {
    writeStored(holder, key, value);
    return true;
  }
  if (writeStored(primary, key, value) || writeStored(fallback, key, value)) return true;
  // The draft it was written in holds the same text and goes next: the Insert
  // can have its place.
  const draftKey = DRAFT_PREFIX + scope;
  const draft = readDraft(primary, draftKey, backends);
  if (!draft || !isInsertedDraft(draft, insert)) return false;
  const stored = primary!.getItem(draftKey)!;
  removeStored(primary, draftKey);
  if (writeStored(primary, key, value)) return true;
  writeStored(primary, draftKey, stored);
  return false;
}

function isInsertedDraft(draft: ComposerDraftRecord, { text, startedAt, draftAt = startedAt }: ComposerPendingInsert): boolean {
  return draft.savedAt <= draftAt || (draft.savedAt <= startedAt && normalizeComposedText(draft.text) === text);
}

/**
 * Clears the draft that an Insert was written in, when its page went between
 * the two: the text may have run, so it must not wait in the box to be sent
 * again. What was typed since stays.
 */
export function clearInsertedDraft(insert: ComposerPendingInsert, options?: ComposerDraftBackends): void {
  const { draft } = readComposerDraft(insert.scope, options);
  if (!draft || draft.text === "" || !isInsertedDraft(draft, insert)) return;
  saveComposerDraft(insert.scope, {
    text: "", mode: draft.mode, size: draft.size, savedAt: Math.max(resolveBackends(options).now, draft.savedAt + 1), seenAt: draft.savedAt,
  }, options);
}

export function releaseComposerInsert(id: string, options?: ComposerDraftBackends): void {
  const { primary, fallback } = resolveBackends(options);
  for (const store of [primary, fallback]) removeStored(store, PENDING_PREFIX + id);
}

/** The Inserts that are held, oldest first. */
export function listComposerInserts(options?: ComposerDraftBackends): ComposerPendingInsert[] {
  const backends = resolveBackends(options);
  const held: ComposerPendingInsert[] = [];
  for (const store of [backends.primary, backends.fallback]) {
    for (const key of storedKeys(store, PENDING_PREFIX)) {
      const value = readStoredJson(store, key) as Partial<ComposerPendingInsert> | undefined;
      if (!isId(value?.id) || typeof value.scope !== "string" || typeof value.text !== "string"
        || !isFresh(value.startedAt, backends)) continue;
      const { id, scope, text, startedAt, draftAt, outcome, storeGen, seenRev, baseRev, unacked } = value;
      held.push({
        id, scope, text, startedAt, ...(typeof draftAt === "number" ? { draftAt } : {}), ...(outcome === "sent" || outcome === "not_sent" ? { outcome } : {}),
        ...parseComposerSync({ storeGen, seenRev, baseRev, unacked }),
      });
    }
  }
  return held.sort((a, b) => a.startedAt - b.startedAt);
}

/** Removes what is older than 72 hours, also what the previous version left. */
export function expireComposerDrafts(options?: ComposerDraftBackends): void {
  const backends = resolveBackends(options);
  for (const store of [backends.primary, backends.fallback]) {
    for (const prefix of [DRAFT_PREFIX, V1_DRAFT_PREFIX, GENERATION_PREFIX, PENDING_PREFIX, REMOVAL_PREFIX]) {
      for (const key of storedKeys(store, prefix)) {
        const value = readStoredJson(store, key) as { savedAt?: unknown; at?: unknown; startedAt?: unknown } | undefined;
        if (!isFresh(value?.savedAt ?? value?.at ?? value?.startedAt, backends)) removeStored(store, key);
      }
    }
  }
}
