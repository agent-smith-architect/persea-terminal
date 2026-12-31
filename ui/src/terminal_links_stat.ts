import { boundedFetch } from "./bounded_fetch";
import { classifyNotesPath, type NotesLinkContext } from "./notes_links";

export type StatVerifyResult = "file" | "dir" | "missing" | "forbidden" | "error" | "aborted";
export type StatVerifyPriority = "hover" | "action";

export type StatFetchResponse = Readonly<{
  ok: boolean;
  status: number;
  json?: () => Promise<unknown>;
}>;

export type StatFetch = (input: string, init: RequestInit) => Promise<StatFetchResponse>;

export type RelativeFileStatVerifierOptions = Readonly<{
  fetcher?: StatFetch;
  maxEntries?: number;
  hitTtlMs?: number;
  missTtlMs?: number;
  maxConcurrent?: number;
  now?: () => number;
  notesContext?: NotesLinkContext;
}>;

export type VerifyOptions = Readonly<{
  bypassMissCache?: boolean;
  priority?: StatVerifyPriority;
}>;

type CacheResult = "file" | "dir" | "missing" | "forbidden";

type CacheEntry = Readonly<{
  result: CacheResult;
  expiresAt: number;
}>;

type InFlightEntry = {
  promise: Promise<StatVerifyResult>;
  abort: AbortController;
  priority: StatVerifyPriority;
  cancelQueued?: () => void;
};

type QueueEntry = {
  key: string;
  priority: StatVerifyPriority;
  start: () => void;
  cancel: () => void;
};

const DEFAULT_MAX_ENTRIES = 128;
const DEFAULT_HIT_TTL_MS = 15_000;
const DEFAULT_MISS_TTL_MS = 8_000;
const DEFAULT_MAX_CONCURRENT = 2;

export function statMatchesTarget(
  result: StatVerifyResult,
  target?: boolean | Readonly<{ expectDir?: boolean; line?: number }>,
): boolean {
  const expectDir = typeof target === "boolean" ? target : Boolean(target?.expectDir);
  const hasLine = typeof target === "object" && target !== null && target.line !== undefined;
  if (expectDir) return result === "dir";
  if (hasLine) return result === "file";
  return result === "file" || result === "dir";
}

/**
 * Bounded, single-flight `/api/files/stat` verifier for relative terminal path
 * candidates. Caches definitive hits/misses (`file`, `dir`, `missing`, `forbidden`)
 * with short TTLs, never caches transient 429/5xx/network errors, prioritizes
 * explicit user clicks/taps ahead of passive hover probes, and settles every
 * queued or active promise cleanly on cancellation/clear.
 */
export class RelativeFileStatVerifier {
  private readonly fetcher: StatFetch;
  private readonly maxEntries: number;
  private readonly hitTtlMs: number;
  private readonly missTtlMs: number;
  private readonly maxConcurrent: number;
  private readonly now: () => number;
  private notesContext?: NotesLinkContext;
  private readonly cache = new Map<string, CacheEntry>();
  private readonly inFlight = new Map<string, InFlightEntry>();
  private readonly queue: QueueEntry[] = [];
  private activeCount = 0;
  private epoch = 0;

  constructor(options: RelativeFileStatVerifierOptions = {}) {
    this.fetcher = options.fetcher ?? boundedFetch;
    this.maxEntries = Math.max(1, options.maxEntries ?? DEFAULT_MAX_ENTRIES);
    this.hitTtlMs = Math.max(0, options.hitTtlMs ?? DEFAULT_HIT_TTL_MS);
    this.missTtlMs = Math.max(0, options.missTtlMs ?? DEFAULT_MISS_TTL_MS);
    this.maxConcurrent = Math.max(1, options.maxConcurrent ?? DEFAULT_MAX_CONCURRENT);
    this.now = options.now ?? (() => Date.now());
    this.notesContext = options.notesContext;
  }

  setNotesContext(ctx?: NotesLinkContext): void {
    const prevRoot = this.notesContext?.notesRoot ?? "";
    const nextRoot = ctx?.notesRoot ?? "";
    const prevRealms = this.notesContext?.noteRealms?.join(",") ?? "";
    const nextRealms = ctx?.noteRealms?.join(",") ?? "";
    if (prevRoot === nextRoot && prevRealms === nextRealms) return;
    this.notesContext = ctx;
    this.clear();
  }

  private keyOf(realm: string, path: string): string {
    return `${realm}\0${path}`;
  }

  peek(realm: string, path: string): CacheResult | undefined {
    const classified = classifyNotesPath(path, realm, this.notesContext);
    if (classified.kind === "restricted") return "forbidden";
    if (classified.kind === "noteAsset") return "file";
    const key = this.keyOf(realm, path);
    const entry = this.cache.get(key);
    if (!entry) return undefined;
    if (this.now() >= entry.expiresAt) {
      this.cache.delete(key);
      return undefined;
    }
    // Refresh insertion order for LRU eviction.
    this.cache.delete(key);
    this.cache.set(key, entry);
    return entry.result;
  }

  private remember(key: string, result: CacheResult): void {
    const isHit = result === "file" || result === "dir";
    const ttl = isHit ? this.hitTtlMs : this.missTtlMs;
    if (ttl <= 0) return;
    if (this.cache.has(key)) this.cache.delete(key);
    while (this.cache.size >= this.maxEntries) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
    }
    this.cache.set(key, Object.freeze({ result, expiresAt: this.now() + ttl }));
  }

  verify(realm: string, path: string, opts: boolean | VerifyOptions = false): Promise<StatVerifyResult> {
    const classified = classifyNotesPath(path, realm, this.notesContext);
    if (classified.kind === "restricted") {
      return Promise.resolve("forbidden");
    }
    if (classified.kind === "noteAsset") {
      return Promise.resolve("file");
    }
    const bypassMissCache = typeof opts === "boolean" ? opts : Boolean(opts.bypassMissCache);
    const priority: StatVerifyPriority = typeof opts === "boolean" ? "hover" : (opts.priority ?? "hover");
    const key = this.keyOf(realm, path);

    // Check in-flight work BEFORE cache so ordinary callers join an active
    // forced verification instead of reading a stale cached miss.
    const existing = this.inFlight.get(key);
    if (existing) {
      if (priority === "action" && existing.priority !== "action") {
        existing.priority = "action";
        const qIdx = this.queue.findIndex((q) => q.key === key);
        if (qIdx >= 0) {
          const [item] = this.queue.splice(qIdx, 1);
          if (item) {
            item.priority = "action";
            this.enqueueItem(item);
          }
        }
      }
      return existing.promise;
    }

    const cached = this.peek(realm, path);
    if (cached === "file" || cached === "dir") {
      return Promise.resolve(cached);
    }
    if ((cached === "missing" || cached === "forbidden") && !bypassMissCache) {
      return Promise.resolve(cached);
    }

    // Superseded queued hover probes must not build a backlog ahead of a new
    // hover or an explicit operator click/tap.
    if (priority === "hover") {
      this.cancelQueuedHovers();
    }

    const currentEpoch = this.epoch;
    const abort = new AbortController();
    const entry: InFlightEntry = {
      promise: Promise.resolve("aborted"),
      abort,
      priority,
    };

    const runFetch = async (): Promise<StatVerifyResult> => {
      if (abort.signal.aborted || currentEpoch !== this.epoch) return "aborted";
      const url = classified.kind === "note"
        ? `/api/notes/doc?realm=${encodeURIComponent(classified.realm)}&name=${encodeURIComponent(classified.name)}`
        : `/api/files/stat?realm=${encodeURIComponent(realm)}&path=${encodeURIComponent(path)}`;
      try {
        const resp = await this.fetcher(url, {
          method: "GET",
          cache: "no-store",
          credentials: "same-origin",
          signal: abort.signal,
        });
        if (abort.signal.aborted || currentEpoch !== this.epoch) return "aborted";
        if (resp.ok) {
          let kind: "file" | "dir" = "file";
          if (classified.kind === "file" && typeof resp.json === "function") {
            try {
              const payload = (await resp.json()) as { kind?: unknown } | null;
              if (payload && payload.kind === "dir") kind = "dir";
            } catch {
              // Keep default "file" if a minimal test double omits JSON body.
            }
          }
          if (abort.signal.aborted || currentEpoch !== this.epoch) return "aborted";
          this.remember(key, kind);
          return kind;
        }
        if (resp.status === 404) {
          this.remember(key, "missing");
          return "missing";
        }
        if (resp.status === 403) {
          this.remember(key, "forbidden");
          return "forbidden";
        }
        // Do not cache transient 429, 5xx, or unexpected errors as misses.
        return "error";
      } catch {
        return abort.signal.aborted || currentEpoch !== this.epoch ? "aborted" : "error";
      }
    };

    const promise = new Promise<StatVerifyResult>((resolve) => {
      let settled = false;
      const finish = (value: StatVerifyResult): void => {
        if (settled) return;
        settled = true;
        if (this.inFlight.get(key) === entry) {
          this.inFlight.delete(key);
        }
        resolve(value);
      };

      const start = (): void => {
        entry.cancelQueued = undefined;
        if (settled || abort.signal.aborted || currentEpoch !== this.epoch) {
          finish("aborted");
          return;
        }
        this.activeCount += 1;
        void runFetch().then(finish, () => finish("error")).finally(() => {
          this.activeCount -= 1;
          const next = this.queue.shift();
          if (next) next.start();
        });
      };

      const cancel = (): void => {
        entry.cancelQueued = undefined;
        abort.abort();
        finish("aborted");
      };

      if (this.activeCount < this.maxConcurrent) {
        start();
      } else {
        entry.cancelQueued = cancel;
        this.enqueueItem({ key, priority, start, cancel });
      }
    });

    entry.promise = promise;
    this.inFlight.set(key, entry);
    return promise;
  }

  private enqueueItem(item: QueueEntry): void {
    if (item.priority === "action") {
      // Place explicit click/tap verifications ahead of passive hover probes
      // while preserving FIFO order among concurrent explicit actions.
      let insertAt = this.queue.length;
      for (let i = 0; i < this.queue.length; i += 1) {
        if (this.queue[i]!.priority !== "action") {
          insertAt = i;
          break;
        }
      }
      this.queue.splice(insertAt, 0, item);
      return;
    }
    this.queue.push(item);
  }

  /** Cancels queued passive hover probes that have not yet started network I/O. */
  cancelQueuedHovers(): void {
    for (let i = this.queue.length - 1; i >= 0; i -= 1) {
      if (this.queue[i]!.priority === "hover") {
        const [removed] = this.queue.splice(i, 1);
        removed?.cancel();
      }
    }
  }

  clear(): void {
    this.epoch += 1;
    this.cache.clear();
    const pending = this.queue.splice(0, this.queue.length);
    for (const item of pending) {
      item.cancel();
    }
    for (const entry of this.inFlight.values()) {
      entry.abort.abort();
    }
    this.inFlight.clear();
  }
}
