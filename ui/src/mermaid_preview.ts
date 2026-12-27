import "./mermaid_preview.css";

const MAX_SOURCE_BYTES = 50 * 1024;
const MAX_SVG_BYTES = 2 * 1024 * 1024;
const WORKER_COLD_BOOT_TIMEOUT_MS = 8_000;
const WORKER_JOB_TIMEOUT_MS = 5_000;
const WORKER_IDLE_SHUTDOWN_MS = 60_000;
const MAX_CACHE_ENTRIES = 32;
const SVG_NS = "http://www.w3.org/2000/svg";

const ALLOWED_SVG_ELEMENTS = new Set<string>([
  "svg", "g", "defs", "style", "title", "desc",
  "marker", "polygon", "polyline", "path", "rect",
  "circle", "ellipse", "line", "text", "tspan",
]);

export type MermaidThemePalette = Readonly<{
  bg: string;
  fg: string;
  line: string;
  accent: string;
  muted: string;
  surface: string;
  border: string;
}>;

const DARK_PALETTE: MermaidThemePalette = Object.freeze({
  bg: "#11161f",
  fg: "#e2e8f0",
  line: "#64748b",
  accent: "#60a5fa",
  muted: "#94a3b8",
  surface: "#1a2230",
  border: "#334155",
});

const LIGHT_PALETTE: MermaidThemePalette = Object.freeze({
  bg: "#faf4ed",
  fg: "#575279",
  line: "#9893a5",
  accent: "#286983",
  muted: "#797593",
  surface: "#f2e9e1",
  border: "#cecacd",
});

export function resolveMermaidPalette(doc?: Document): MermaidThemePalette {
  const body = doc?.body;
  const isLight = body?.dataset.wsTheme === "rose-pine-dawn"
    || body?.dataset.perseaTheme === "rose-pine-dawn";
  return isLight ? LIGHT_PALETTE : DARK_PALETTE;
}

export function resolveMermaidWorkerURL(rawHint?: string | null, pageHref?: string): string | undefined {
  const hint = rawHint !== undefined
    ? rawHint
    : (typeof document !== "undefined"
      ? document.querySelector('meta[name="persea-mermaid-worker"]')?.getAttribute("content")
      : undefined);
  const candidate = (hint ?? "").trim();
  if (!candidate) return undefined;
  try {
    const base = pageHref ?? (typeof window !== "undefined" ? window.location.href : "http://localhost/");
    const origin = new URL(base).origin;
    const parsed = new URL(candidate, base);
    if (parsed.origin !== origin || parsed.pathname !== "/mermaid-worker.js") return undefined;
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return undefined;
  }
}

function hasUnsafeCssUrlOrEscape(text: string): boolean {
  // Reject CSS backslash escapes (e.g. `u\72l(...)`) and @import directives.
  if (text.includes("\\") || /@import\b/i.test(text)) return true;
  if (/(?:javascript|vbscript|data)\s*:/i.test(text)) return true;
  for (const m of text.matchAll(/url\s*\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s]+))\s*\)/gi)) {
    const target = (m[1] ?? m[2] ?? m[3] ?? "").trim();
    if (!target.startsWith("#")) return true;
  }
  return false;
}

const CSS_OR_URL_SVG_ATTRS = new Set<string>([
  "style", "fill", "stroke", "filter", "clip-path", "mask",
  "marker-start", "marker-mid", "marker-end", "cursor",
]);

/**
 * Main-thread structural SVG defense-in-depth validator using `DOMParser`
 * (`application/xml`, which produces a detached XML document without executing
 * scripts or fetching resources). Inspects only element names/namespaces,
 * decoded URL/CSS/handler attributes, and `<style>` text — never rejecting
 * ordinary diagram labels like `A[Metadata: v2]` or `data-label="GET data: json"`,
 * while blocking namespace-prefixed `<x:script>`, `<foreignObject>`, `<image>`,
 * `on*` handlers, non-fragment `href`, and CSS escape / external `url(...)` tricks.
 */
export function isSafeRenderedMermaidSvg(rawSvg: string, parser?: DOMParser): boolean {
  if (!rawSvg || rawSvg.length > MAX_SVG_BYTES) return false;
  const trimmed = rawSvg.trim();
  if (!trimmed.startsWith("<svg") || !trimmed.endsWith("</svg>")) return false;
  const domParser = parser ?? (typeof DOMParser !== "undefined" ? new DOMParser() : undefined);
  if (!domParser) return false;
  // Use `application/xml` rather than `image/svg+xml` so we get identical strict
  // XML+namespace+entity parsing without instantiating CSSOM `style` attributes
  // (which triggers WebKit `style-src-attr:inline` CSP reports on detached docs).
  // Chromium applies the page's style policy even to detached SVG style
  // elements. Rename those tags only in the validation copy. Reserve the
  // alias so it cannot make malformed XML or a foreign tag pass validation.
  let inertStyle = "persea-inert-style";
  for (let suffix = 1; trimmed.includes(inertStyle); suffix++) inertStyle = "persea-inert-style-" + suffix;
  const xml = trimmed.replace(/(<\/?(?:[\w.-]+:)?)style(?=[\s/>])/g, "$1" + inertStyle);
  let doc: Document;
  try {
    doc = domParser.parseFromString(xml, "application/xml");
  } catch {
    return false;
  }
  if (doc.getElementsByTagName("parsererror").length > 0) return false;
  const root = doc.documentElement;
  if (!root || root.namespaceURI !== SVG_NS || root.localName !== "svg") return false;

  const stack: Element[] = [root];
  while (stack.length > 0) {
    const el = stack.pop()!;
    const name = el.localName === inertStyle ? "style" : el.localName;
    if (el.namespaceURI !== SVG_NS || !ALLOWED_SVG_ELEMENTS.has(name)) {
      return false;
    }
    for (let i = 0; i < el.attributes.length; i++) {
      const attr = el.attributes[i]!;
      const attrName = attr.localName.toLowerCase();
      const fullName = attr.name.toLowerCase();
      if (attrName.startsWith("on")) return false;
      const val = attr.value.trim();
      if (attrName === "href" || fullName === "xlink:href" || attrName === "src" || attrName === "action" || attrName === "formaction") {
        if (val && !val.startsWith("#")) return false;
      } else if (CSS_OR_URL_SVG_ATTRS.has(attrName)) {
        if (val && hasUnsafeCssUrlOrEscape(val)) return false;
      }
    }
    if (name === "style") {
      const cssText = el.textContent ?? "";
      if (hasUnsafeCssUrlOrEscape(cssText)) return false;
    }
    for (let i = el.children.length - 1; i >= 0; i--) {
      const child = el.children[i];
      if (child) stack.push(child);
    }
  }
  return true;
}

export type MermaidRenderResult = Readonly<{ ok: true; svg: string } | { ok: false; error: string }>;

type QueuedJob = {
  id: number;
  source: string;
  palette: MermaidThemePalette;
  cacheKey: string;
  signal?: AbortSignal;
  settled: boolean;
  timer?: ReturnType<typeof setTimeout>;
  onAbort?: () => void;
  resolve: (res: MermaidRenderResult) => void;
};

export type MermaidPreviewClientOptions = Readonly<{
  win?: Window;
  workerFactory?: () => Worker | undefined;
  svgValidator?: (svg: string) => boolean;
  coldBootTimeoutMs?: number;
  jobTimeoutMs?: number;
  idleShutdownMs?: number;
}>;

export class MermaidPreviewClient {
  private readonly win: Window;
  private readonly customWorkerFactory?: () => Worker | undefined;
  private readonly svgValidator: (svg: string) => boolean;
  private readonly coldBootTimeoutMs: number;
  private readonly jobTimeoutMs: number;
  private readonly idleShutdownMs: number;
  private worker?: Worker;
  private permanentlyFailed = false;
  private workerReady = false;
  private consecutiveBootErrors = 0;
  private disposed = false;
  private seq = 0;
  private activeJob?: QueuedJob;
  private readonly queue: QueuedJob[] = [];
  private idleTimer?: ReturnType<typeof setTimeout>;
  private readonly svgCache = new Map<string, string>();
  private readonly containerBlobs = new WeakMap<HTMLElement, string[]>();
  private readonly containerGen = new WeakMap<HTMLElement, number>();
  private readonly allLiveBlobs = new Set<string>();

  constructor(winOrOptions: Window | MermaidPreviewClientOptions = window) {
    if ("document" in winOrOptions) {
      this.win = winOrOptions;
      this.svgValidator = (svg) => isSafeRenderedMermaidSvg(svg, this.createDomParser());
      this.coldBootTimeoutMs = WORKER_COLD_BOOT_TIMEOUT_MS;
      this.jobTimeoutMs = WORKER_JOB_TIMEOUT_MS;
      this.idleShutdownMs = WORKER_IDLE_SHUTDOWN_MS;
    } else {
      this.win = winOrOptions.win ?? window;
      this.customWorkerFactory = winOrOptions.workerFactory;
      this.svgValidator = winOrOptions.svgValidator ?? ((svg) => isSafeRenderedMermaidSvg(svg, this.createDomParser()));
      this.coldBootTimeoutMs = winOrOptions.coldBootTimeoutMs ?? WORKER_COLD_BOOT_TIMEOUT_MS;
      this.jobTimeoutMs = winOrOptions.jobTimeoutMs ?? WORKER_JOB_TIMEOUT_MS;
      this.idleShutdownMs = winOrOptions.idleShutdownMs ?? WORKER_IDLE_SHUTDOWN_MS;
    }
  }

  private createDomParser(): DOMParser | undefined {
    const Ctor = (this.win as Window & typeof globalThis).DOMParser ?? (typeof DOMParser !== "undefined" ? DOMParser : undefined);
    return typeof Ctor === "function" ? new Ctor() : undefined;
  }

  private ensureWorker(): Worker | undefined {
    if (this.permanentlyFailed || this.disposed) return undefined;
    if (this.worker) return this.worker;
    let worker: Worker | undefined;
    if (this.customWorkerFactory) {
      try {
        worker = this.customWorkerFactory();
      } catch {
        worker = undefined;
      }
    } else {
      const WorkerCtor = (this.win as Window & typeof globalThis).Worker;
      if (typeof WorkerCtor !== "function") {
        this.permanentlyFailed = true;
        return undefined;
      }
      const meta = this.win.document?.querySelector('meta[name="persea-mermaid-worker"]')?.getAttribute("content");
      const url = resolveMermaidWorkerURL(meta, this.win.location?.href);
      if (!url) {
        this.permanentlyFailed = true;
        return undefined;
      }
      try {
        worker = new WorkerCtor(url);
      } catch {
        this.permanentlyFailed = true;
        return undefined;
      }
    }
    if (!worker) {
      this.permanentlyFailed = true;
      return undefined;
    }
    this.workerReady = false;
    worker.onmessage = (event: MessageEvent) => {
      const data = event.data as { id?: number; ok?: boolean; svg?: string; error?: string } | null;
      if (!data || typeof data.id !== "number") return;
      this.workerReady = true;
      this.consecutiveBootErrors = 0;
      const job = this.activeJob;
      if (!job || job.id !== data.id) return;
      this.activeJob = undefined;
      if (job.timer !== undefined) {
        clearTimeout(job.timer);
        job.timer = undefined;
      }
      if (!job.settled) {
        if (data.ok === true && typeof data.svg === "string" && this.svgValidator(data.svg)) {
          this.cacheSvg(job.cacheKey, data.svg);
          this.settleJob(job, Object.freeze({ ok: true, svg: data.svg }));
        } else {
          this.settleJob(job, Object.freeze({ ok: false, error: typeof data.error === "string" ? data.error : "render_failed" }));
        }
      }
      this.pumpQueue();
    };
    worker.onerror = () => {
      const fatal = !this.workerReady && ++this.consecutiveBootErrors >= 2;
      this.resetWorker(fatal, "worker_error");
      if (!fatal) this.pumpQueue();
    };
    this.worker = worker;
    return worker;
  }

  private cacheSvg(cacheKey: string, svg: string): void {
    this.svgCache.set(cacheKey, svg);
    if (this.svgCache.size > MAX_CACHE_ENTRIES) {
      const oldest = this.svgCache.keys().next().value;
      if (oldest !== undefined) this.svgCache.delete(oldest);
    }
  }

  private settleJob(job: QueuedJob, result: MermaidRenderResult): void {
    if (job.settled) return;
    job.settled = true;
    if (job.timer !== undefined) {
      clearTimeout(job.timer);
      job.timer = undefined;
    }
    if (job.onAbort) {
      job.signal?.removeEventListener("abort", job.onAbort);
      job.onAbort = undefined;
    }
    job.resolve(result);
  }

  private scheduleIdleShutdown(): void {
    if (this.idleTimer !== undefined) clearTimeout(this.idleTimer);
    if (!this.worker || this.activeJob || this.queue.length > 0) return;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = undefined;
      if (!this.activeJob && this.queue.length === 0) {
        this.terminateWorkerOnly();
      }
    }, this.idleShutdownMs);
  }

  private terminateWorkerOnly(): void {
    if (this.idleTimer !== undefined) {
      clearTimeout(this.idleTimer);
      this.idleTimer = undefined;
    }
    if (this.worker) {
      try { this.worker.terminate(); } catch { /* ignore */ }
      this.worker = undefined;
    }
    this.workerReady = false;
  }

  private resetWorker(permanent: boolean, reason: string): void {
    this.terminateWorkerOnly();
    if (permanent) this.permanentlyFailed = true;
    const active = this.activeJob;
    this.activeJob = undefined;
    if (active) {
      if (active.timer !== undefined) {
        clearTimeout(active.timer);
        active.timer = undefined;
      }
      this.settleJob(active, Object.freeze({ ok: false, error: reason }));
    }
    // On permanent failure (or dispose), fail every queued job immediately so no
    // Promise ever hangs. On transient reset (e.g. one diagram timed out), leave
    // non-aborted queued jobs for the next worker to pick up!
    if (permanent || this.disposed) {
      const queued = this.queue.splice(0, this.queue.length);
      for (const job of queued) {
        this.settleJob(job, Object.freeze({ ok: false, error: reason }));
      }
    }
  }

  private pumpQueue(): void {
    if (this.activeJob) return;
    while (this.queue.length > 0) {
      const next = this.queue.shift()!;
      if (next.settled || next.signal?.aborted || this.disposed) {
        this.settleJob(next, Object.freeze({ ok: false, error: "aborted" }));
        continue;
      }
      const cached = this.svgCache.get(next.cacheKey);
      if (cached !== undefined) {
        this.svgCache.delete(next.cacheKey);
        this.svgCache.set(next.cacheKey, cached);
        this.settleJob(next, Object.freeze({ ok: true, svg: cached }));
        continue;
      }
      const worker = this.ensureWorker();
      if (!worker) {
        this.settleJob(next, Object.freeze({ ok: false, error: "unavailable" }));
        continue;
      }
      if (this.idleTimer !== undefined) {
        clearTimeout(this.idleTimer);
        this.idleTimer = undefined;
      }
      this.activeJob = next;
      const limitMs = this.workerReady ? this.jobTimeoutMs : this.coldBootTimeoutMs;
      next.timer = setTimeout(() => {
        if (this.activeJob !== next) return;
        this.resetWorker(false, "timeout");
        this.pumpQueue();
      }, limitMs);
      try {
        worker.postMessage({ id: next.id, source: next.source, theme: next.palette });
        return;
      } catch {
        this.resetWorker(true, "post_failed");
        return;
      }
    }
    this.scheduleIdleShutdown();
  }

  renderSvg(
    source: string,
    palette: MermaidThemePalette,
    signal?: AbortSignal,
  ): Promise<MermaidRenderResult> {
    const trimmed = source.trim();
    if (!trimmed) return Promise.resolve(Object.freeze({ ok: false, error: "empty" }));
    if (new TextEncoder().encode(trimmed).byteLength > MAX_SOURCE_BYTES) {
      return Promise.resolve(Object.freeze({ ok: false, error: "size_limit" }));
    }
    const cacheKey = `${palette.bg}|${palette.fg}|${palette.accent}\0${trimmed}`;
    const cached = this.svgCache.get(cacheKey);
    if (cached !== undefined) {
      this.svgCache.delete(cacheKey);
      this.svgCache.set(cacheKey, cached);
      return Promise.resolve(Object.freeze({ ok: true, svg: cached }));
    }
    if (signal?.aborted || this.disposed) return Promise.resolve(Object.freeze({ ok: false, error: "aborted" }));
    if (this.permanentlyFailed) return Promise.resolve(Object.freeze({ ok: false, error: "unavailable" }));

    const id = ++this.seq;
    return new Promise((resolve) => {
      const job: QueuedJob = {
        id,
        source: trimmed,
        palette,
        cacheKey,
        ...(signal ? { signal } : {}),
        settled: false,
        resolve,
      };
      if (signal) {
        job.onAbort = () => {
          if (this.activeJob === job) {
            // Settle the caller immediately without clearing the watchdog timer
            // so a truly hung worker is still reset and subsequent queued jobs proceed.
            if (!job.settled) {
              job.settled = true;
              job.onAbort = undefined;
              job.resolve(Object.freeze({ ok: false, error: "aborted" }));
            }
            return;
          }
          const idx = this.queue.indexOf(job);
          if (idx >= 0) this.queue.splice(idx, 1);
          this.settleJob(job, Object.freeze({ ok: false, error: "aborted" }));
        };
        signal.addEventListener("abort", job.onAbort, { once: true });
      }
      this.queue.push(job);
      this.pumpQueue();
    });
  }

  /** Revokes all `blob:` URLs previously created for `container`. */
  cleanupContainer(container: HTMLElement): void {
    this.containerGen.set(container, (this.containerGen.get(container) ?? 0) + 1);
    const urls = this.containerBlobs.get(container);
    if (!urls) return;
    for (const url of urls) {
      try { URL.revokeObjectURL(url); } catch { /* ignore */ }
      this.allLiveBlobs.delete(url);
    }
    this.containerBlobs.delete(container);
  }

  /**
   * Finds `<pre data-fence="mermaid">` blocks inside `container`, renders them
   * sequentially in the lazy `mermaid-worker.js`, and replaces their visual
   * presentation with `<img src="blob:...">` plus a Diagram/Source toggle.
   */
  enhanceContainer(
    container: HTMLElement,
    opts?: Readonly<{ signal?: AbortSignal; onEnhanced?: () => void }>,
  ): void {
    this.cleanupContainer(container);
    if (this.disposed) return;
    const blocks = Array.from(container.querySelectorAll<HTMLPreElement>('pre[data-fence="mermaid"]'));
    if (blocks.length === 0) return;

    const gen = this.containerGen.get(container) ?? 1;
    const doc = container.ownerDocument ?? this.win.document;
    const palette = resolveMermaidPalette(doc);
    const createdUrls: string[] = [];
    this.containerBlobs.set(container, createdUrls);

    const tasks = blocks.map(async (pre) => {
      const code = pre.querySelector("code");
      const source = code?.textContent ?? pre.textContent ?? "";
      const res = await this.renderSvg(source, palette, opts?.signal);
      if (
        this.disposed
        || this.containerGen.get(container) !== gen
        || opts?.signal?.aborted
        || !pre.isConnected
        || !container.contains(pre)
      ) {
        return;
      }

      if (!res.ok) {
        pre.dataset.mermaidState = "fallback";
        return;
      }

      const blob = new Blob([res.svg], { type: "image/svg+xml;charset=utf-8" });
      const blobUrl = URL.createObjectURL(blob);
      createdUrls.push(blobUrl);
      this.allLiveBlobs.add(blobUrl);

      const wrapper = doc.createElement("div");
      wrapper.className = "persea-mermaid";
      wrapper.dataset.mermaidMode = "diagram";

      const bar = doc.createElement("div");
      bar.className = "persea-mermaid__bar";
      bar.setAttribute("data-review-ignore", "true");

      const label = doc.createElement("span");
      label.className = "persea-mermaid__label";
      label.textContent = "Mermaid";

      const toggle = doc.createElement("button");
      toggle.type = "button";
      toggle.className = "persea-mermaid__toggle";
      toggle.textContent = "Source";
      toggle.setAttribute("aria-label", "Show Mermaid source");

      const stage = doc.createElement("div");
      stage.className = "persea-mermaid__stage";
      stage.setAttribute("data-review-ignore", "true");
      const img = doc.createElement("img");
      img.className = "persea-mermaid__img";
      img.alt = "Mermaid diagram";
      img.src = blobUrl;
      stage.append(img);

      toggle.addEventListener("click", () => {
        const showingDiagram = wrapper.dataset.mermaidMode === "diagram";
        if (showingDiagram) {
          wrapper.dataset.mermaidMode = "source";
          stage.hidden = true;
          pre.hidden = false;
          toggle.textContent = "Diagram";
          toggle.setAttribute("aria-label", "Show rendered Mermaid diagram");
        } else {
          wrapper.dataset.mermaidMode = "diagram";
          stage.hidden = false;
          pre.hidden = true;
          toggle.textContent = "Source";
          toggle.setAttribute("aria-label", "Show Mermaid source");
        }
        opts?.onEnhanced?.();
      });

      bar.append(label, toggle);
      pre.replaceWith(wrapper);
      pre.hidden = true;
      pre.dataset.mermaidState = "rendered";
      wrapper.append(bar, stage, pre);
    });

    void Promise.all(tasks).then(() => {
      if (!this.disposed && this.containerGen.get(container) === gen && !opts?.signal?.aborted && container.isConnected) {
        opts?.onEnhanced?.();
      }
    });
  }

  dispose(): void {
    this.disposed = true;
    this.resetWorker(true, "disposed");
    for (const url of this.allLiveBlobs) {
      try { URL.revokeObjectURL(url); } catch { /* ignore */ }
    }
    this.allLiveBlobs.clear();
    this.svgCache.clear();
  }
}

type SharedEntry = { client: MermaidPreviewClient; refs: number };
const sharedClientsByWindow = new WeakMap<Window, SharedEntry>();

export type SharedMermaidPreviewHandle = Readonly<{
  client: MermaidPreviewClient;
  release: () => void;
}>;

/**
 * Shares a single lazy `MermaidPreviewClient` (one worker + one LRU cache)
 * across FileBrowserView and NotesDrawer within the same Window.
 */
export function acquireMermaidPreviewClient(win: Window = window): SharedMermaidPreviewHandle {
  let entry = sharedClientsByWindow.get(win);
  if (!entry) {
    entry = { client: new MermaidPreviewClient(win), refs: 0 };
    sharedClientsByWindow.set(win, entry);
  }
  entry.refs += 1;
  let released = false;
  return Object.freeze({
    client: entry.client,
    release: () => {
      if (released) return;
      released = true;
      const cur = sharedClientsByWindow.get(win);
      if (!cur || cur !== entry) return;
      cur.refs -= 1;
      if (cur.refs <= 0) {
        sharedClientsByWindow.delete(win);
        cur.client.dispose();
      }
    },
  });
}
