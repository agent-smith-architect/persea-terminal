/**
 * Main-thread client for the lazy, same-origin `syntax-worker.js` Highlight.js
 * worker. Never instantiates the worker until a code file is actually opened,
 * validates the worker URL strictly same-origin, enforces job deadlines, and
 * degrades cleanly when Workers are unavailable or the worker fails to load.
 */

export type WorkerLineSpan = readonly [kindCode: number, text: string];

export const WORKER_TOKEN_CLASS_BY_CODE: readonly string[] = Object.freeze([
  "",                    // 0 plain
  "persea-tok-cmt",      // 1 comment
  "persea-tok-str",      // 2 string
  "persea-tok-kw",       // 3 keyword
  "persea-tok-type",     // 4 type
  "persea-tok-num",      // 5 number
  "persea-tok-prop",     // 6 property / variable
  "persea-tok-tag",      // 7 tag / meta / symbol
  "persea-tok-add",      // 8 diff addition
  "persea-tok-del",      // 9 diff deletion
  "persea-tok-hdr",      // 10 heading / section
  "persea-tok-fn",       // 11 function / title
  "persea-tok-literal",  // 12 literal / built_in / regexp
]);

const WORKER_JOB_TIMEOUT_MS = 5000;
const MAX_CLIENT_LINES = 50_000;
const MAX_CLIENT_TOTAL_CHARS = 4_000_000;

export function resolveSyntaxWorkerURL(rawHint?: string | null, pageHref?: string): string | undefined {
  const hint = rawHint !== undefined
    ? rawHint
    : (typeof document !== "undefined"
      ? document.querySelector('meta[name="persea-syntax-worker"]')?.getAttribute("content")
      : undefined);
  const candidate = (hint ?? "").trim();
  if (!candidate) return undefined;
  try {
    const base = pageHref ?? (typeof window !== "undefined" ? window.location.href : "http://localhost/");
    const origin = new URL(base).origin;
    const parsed = new URL(candidate, base);
    if (parsed.origin !== origin || parsed.pathname !== "/syntax-worker.js") return undefined;
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return undefined;
  }
}

type PendingJob = {
  resolve: (tokens: readonly (readonly WorkerLineSpan[] | null)[] | undefined) => void;
  timer: ReturnType<typeof setTimeout>;
};

export class SyntaxWorkerClient {
  private worker?: Worker;
  private failed = false;
  private seq = 0;
  private readonly pending = new Map<number, PendingJob>();

  constructor(private readonly win: Window = window) {}

  private ensureWorker(): Worker | undefined {
    if (this.failed) return undefined;
    if (this.worker) return this.worker;
    const WorkerCtor = (this.win as Window & typeof globalThis).Worker;
    if (typeof WorkerCtor !== "function") {
      this.failed = true;
      return undefined;
    }
    const meta = this.win.document?.querySelector('meta[name="persea-syntax-worker"]')?.getAttribute("content");
    const url = resolveSyntaxWorkerURL(meta, this.win.location?.href);
    if (!url) {
      this.failed = true;
      return undefined;
    }
    try {
      const worker = new WorkerCtor(url);
      worker.onmessage = (event: MessageEvent) => {
        const data = event.data as { id?: number; ok?: boolean; lineTokens?: readonly (readonly WorkerLineSpan[] | null)[] } | null;
        if (!data || typeof data.id !== "number") return;
        const job = this.pending.get(data.id);
        if (!job) return;
        job.resolve(data.ok === true && Array.isArray(data.lineTokens) ? data.lineTokens : undefined);
      };
      worker.onerror = () => {
        this.resetWorker(true);
      };
      this.worker = worker;
      return worker;
    } catch {
      this.failed = true;
      return undefined;
    }
  }

  highlightLines(
    language: string,
    lines: readonly string[],
    signal?: AbortSignal,
  ): Promise<readonly (readonly WorkerLineSpan[] | null)[] | undefined> {
    if (!language || lines.length === 0 || lines.length > MAX_CLIENT_LINES) {
      return Promise.resolve(undefined);
    }
    let total = 0;
    for (let i = 0; i < lines.length; i++) {
      total += lines[i]!.length;
      if (total > MAX_CLIENT_TOTAL_CHARS) return Promise.resolve(undefined);
    }
    if (signal?.aborted) return Promise.resolve(undefined);

    const worker = this.ensureWorker();
    if (!worker) return Promise.resolve(undefined);

    const id = ++this.seq;
    return new Promise((resolve) => {
      const finish = (value: readonly (readonly WorkerLineSpan[] | null)[] | undefined) => {
        const job = this.pending.get(id);
        if (!job) return;
        this.pending.delete(id);
        clearTimeout(job.timer);
        signal?.removeEventListener("abort", onAbort);
        resolve(value);
      };
      const onAbort = () => finish(undefined);
      const timer = setTimeout(() => {
        finish(undefined);
        // Terminate a stuck worker so future files get a clean instance.
        this.resetWorker(false);
      }, WORKER_JOB_TIMEOUT_MS);

      this.pending.set(id, { resolve: finish, timer });
      signal?.addEventListener("abort", onAbort, { once: true });
      try {
        worker.postMessage({ id, language, lines });
      } catch {
        finish(undefined);
        this.resetWorker(true);
      }
    });
  }

  dispose(): void {
    this.resetWorker(false);
  }

  private resetWorker(permanentFailure: boolean): void {
    if (permanentFailure) this.failed = true;
    const prev = this.worker;
    this.worker = undefined;
    if (prev) {
      try { prev.terminate(); } catch { /* ignore */ }
    }
    for (const job of Array.from(this.pending.values())) {
      job.resolve(undefined);
    }
  }
}

export function renderWorkerLineSpans(
  parent: HTMLElement,
  line: string,
  spans: readonly WorkerLineSpan[] | null | undefined,
  doc: Document = document,
): void {
  if (!spans || spans.length === 0) {
    parent.textContent = line || " ";
    return;
  }
  const frag = doc.createDocumentFragment();
  for (const [code, text] of spans) {
    const cls = WORKER_TOKEN_CLASS_BY_CODE[code] ?? "";
    if (!cls) {
      frag.append(doc.createTextNode(text));
    } else {
      const span = doc.createElement("span");
      span.className = cls;
      span.textContent = text;
      frag.append(span);
    }
  }
  parent.replaceChildren(frag);
}
