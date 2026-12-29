import { parseFragment, type DefaultTreeAdapterTypes } from "parse5";
import { MAX_FORMULAS } from "./markdown_render";

const MATHML_NS = "http://www.w3.org/1998/Math/MathML";

const MAX_TEX_BYTES = 8 * 1024;
/** Different ones; a long scientific answer has a few hundred. `MAX_FORMULAS` counts repeated ones as well. */
const MAX_EXPRESSIONS = 512;
/** 512 formulas that each fill a line need about 30,000; layout cost grows with this. */
const MAX_NODES = 40_000;
const MAX_DEPTH = 64;

const BOOT_TIMEOUT_MS = 8_000;
const JOB_TIMEOUT_MS = 2_000;
/** What is left to a formula whose render is cancelled: ample for one that works, and little for the next render to wait. */
const CANCEL_GRACE_MS = 100;
const IDLE_SHUTDOWN_MS = 60_000;
/** One slow answer can be a suspended tab. A second ends the render. */
const MAX_HANGS = 2;

// --- Temml markup -> native MathML -------------------------------------------
//
// Temml returns an HTML string. parse5 reads it into plain objects, and the DOM
// is rebuilt from the closed vocabulary below, so nothing in the string reaches
// an HTML parser that belongs to the page.
//
// Anything not listed rejects the whole formula and the reader keeps the LaTeX
// source. Dropping only the unknown part would be worse: Chromium draws the
// stroke of `\cancel{x}` from a class alone, so ignoring it would show `x`.

const TOKEN_ELEMENTS: ReadonlySet<string> = new Set(["mi", "mn", "mo", "mtext"]);
const LAYOUT_ELEMENTS: ReadonlySet<string> = new Set([
  "math", "mfrac", "mover", "mpadded", "mphantom", "mroot", "mrow", "mspace",
  "msqrt", "mstyle", "msub", "msubsup", "msup", "mtable", "mtd", "mtr",
  "munder", "munderover",
]);

const FLAG = /^(?:true|false)$/;
const LENGTH = /^-?\d{1,2}(?:\.\d+)?(?:em|ex|pt|px)?$/;
const ATTRIBUTES: ReadonlyMap<string, RegExp> = new Map([
  ["accent", FLAG],
  ["accentunder", FLAG],
  ["depth", LENGTH],
  ["display", /^block$/],
  ["displaystyle", FLAG],
  ["fence", FLAG],
  ["form", /^(?:prefix|infix|postfix)$/],
  ["height", LENGTH],
  ["linethickness", LENGTH],
  ["lspace", LENGTH],
  ["mathsize", LENGTH],
  ["mathvariant", /^(?:normal|italic)$/],
  ["maxsize", LENGTH],
  ["minsize", LENGTH],
  ["movablelimits", FLAG],
  ["rspace", LENGTH],
  ["scriptlevel", /^[0-3]$/],
  ["separator", FLAG],
  ["stretchy", FLAG],
  ["symmetric", FLAG],
  ["voffset", LENGTH],
  ["width", LENGTH],
]);

/** Temml classes with a matching rule in markdown_render.css. */
const STYLED_CLASS = /^(?:tml-(?:hat-[1-4]|tilde-[2-4]|prime|(?:sml|med|lrg)-pad|left|right|small|jot|tag)|chr-(?:sml|med|lrg)|wbk-(?:sml|med|lrg)(?:-acc|-vec)?|wbk-(?:acc|vec))$/;
/** Temml classes that change nothing here: fonts we do not ship, and hooks. */
const PLAIN_CLASSES: ReadonlySet<string> = new Set([
  "mathcal", "mathscr", "tml-display", "tml-label", "tml-tageqn", "tml-vec",
]);
/** WebKit gives the stretched bar of these no height, so CSS draws both rules. */
const RULED_CLASSES: ReadonlyMap<string, string> = new Map([
  ["tml-overline", "persea-math-overline"],
  ["tml-underline", "persea-math-underline"],
]);

/**
 * Temml also lays out with inline styles, which the /file policy blocks. Each
 * declaration it uses maps to a class, or to "" when browsers already do it.
 */
const STYLES: ReadonlyMap<string, string> = new Map([
  ["display:block math", ""],
  ["math-depth:0", "persea-math-depth-0"],
  ["math-depth:2", "persea-math-depth-2"],
  ["font-weight:bold", "persea-math-bold"],
  ["margin-left:-0.1667em", "persea-math-thin-back"],
  ["padding:3pt", "persea-math-box-pad"],
  ["border:1px solid", "persea-math-box"],
  ["width:100%", "persea-math-wide"],
  ["width:50%", "persea-math-side"],
  ["padding:0", "persea-math-flush"],
  ["padding-left:0em", "persea-math-left-0"],
  ["padding-left:0pt", "persea-math-left-0"],
  ["padding-left:0.1389em", "persea-math-left-s"],
  ["padding-left:1em", "persea-math-left-1"],
  ["padding-left:5.9776pt", ""],
  ["padding-right:0em", "persea-math-right-0"],
  ["padding-right:0pt", "persea-math-right-0"],
  ["padding-right:0.1389em", "persea-math-right-s"],
  ["padding-right:0.4em", ""],
  ["padding-right:5.9776pt", ""],
  ["border-top:0.06em solid", "persea-math-rule-top"],
  ["border-bottom:0.06em solid", "persea-math-rule-bottom"],
  ["border-left:0.06em solid", "persea-math-rule-left"],
  ["border-right:0.06em solid", "persea-math-rule-right"],
]);
/**
 * A table row with fewer cells than the others gets empty cells, and Temml
 * 0.14.1 prints its options object into their style.
 */
const STRAY_OPTIONS = /^level:\d;color:[^;]*;font:[^;]*;font-family:[^;]*;font-size:[^;]*;font-weight:[^;]*;font-shape:[^;]*;max-size:[^;]*;strict:[a-z]*;/;

type MarkupNode = DefaultTreeAdapterTypes.ChildNode;
type MarkupElement = DefaultTreeAdapterTypes.Element;

function isElement(node: MarkupNode | undefined): node is MarkupElement {
  return node !== undefined && "tagName" in node;
}

function classesFor(node: MarkupElement): string[] {
  const classes: string[] = [];
  for (const { name, value } of node.attrs) {
    if (name === "class") {
      for (const token of value.split(/\s+/)) {
        const ruled = RULED_CLASSES.get(token);
        if (ruled) classes.push(ruled);
        else if (STYLED_CLASS.test(token)) classes.push(token);
        else if (token && !PLAIN_CLASSES.has(token)) throw new Error(`class ${token}`);
      }
    } else if (name === "style") {
      // `\pmb` puts its weight on a wrapper that MathML does not pass on.
      if (node.tagName === "mstyle") throw new Error("mstyle style");
      for (const raw of value.replace(STRAY_OPTIONS, "").split(";")) {
        const declaration = raw.trim();
        if (!declaration) continue;
        const mapped = STYLES.get(declaration);
        if (mapped === undefined) throw new Error(`style ${declaration}`);
        if (mapped) classes.push(mapped);
      }
    }
  }
  return classes;
}

/**
 * Rebuilds one Temml formula as native MathML, or returns undefined when any
 * part of it is outside the supported vocabulary. `budget` is shared by all
 * formulas of a render.
 */
export function buildMathElement(
  markup: string,
  doc: Document,
  budget: { nodes: number } = { nodes: MAX_NODES },
): Element | undefined {
  const build = (node: MarkupElement, depth: number): Element => {
    const tag = node.tagName;
    if (!TOKEN_ELEMENTS.has(tag) && !LAYOUT_ELEMENTS.has(tag)) throw new Error(`element ${tag}`);
    if (depth > MAX_DEPTH || --budget.nodes < 0) throw new Error("size");
    // Temml's stand-in for a line break it could not place: `a \\ b` as `ab`.
    if (tag === "mo" && node.attrs.length === 0 && node.childNodes.length === 0) throw new Error("line break");

    const classes = classesFor(node);
    // A ruled pair keeps its base; the second child is only the bar itself.
    const ruled = classes.some((name) => name.endsWith("line"));
    // `\mathop{\mathbb E}` comes as an operator with elements in it, not text.
    const grouped = tag === "mo" && node.childNodes.some(isElement);
    const isToken = TOKEN_ELEMENTS.has(tag) && !grouped;
    const isRow = ruled || grouped;
    const el = doc.createElementNS(MATHML_NS, isRow ? "mrow" : tag);
    for (const { name, value } of node.attrs) {
      // An id from a document must not shadow one of the page's own elements.
      if (name === "class" || name === "style" || name === "id") continue;
      if (!ATTRIBUTES.get(name)?.test(value)) throw new Error(`attribute ${name}`);
      if (!isRow) el.setAttribute(name, value);
    }
    if (classes.length > 0) el.setAttribute("class", classes.join(" "));

    for (const child of ruled ? node.childNodes.slice(0, 1) : node.childNodes) {
      if (child.nodeName === "#text" && "value" in child) {
        if (isToken) el.append(doc.createTextNode(child.value));
        else if (child.value.trim()) throw new Error("text");
      } else if (!isElement(child)) {
        throw new Error(child.nodeName);
      } else if (child.tagName === "span" && child.attrs.length === 1 && child.attrs[0]!.value === "tml-eqn") {
        // The automatic number of `align`: Temml counts them in CSS, per page.
        continue;
      } else if (isToken) {
        throw new Error(`<${child.tagName}> in <${tag}>`);
      } else {
        const part = build(child, depth + 1);
        if (child.tagName === "mo" && child !== node.childNodes[0] && /^m(?:over|under)/.test(tag)) {
          // WebKit spaces an accent like an operator in a row, which leaves a gap
          // on both sides of `\vec{x}`.
          part.setAttribute("lspace", "0em");
          part.setAttribute("rspace", "0em");
        }
        el.append(part);
      }
    }
    return el;
  };

  try {
    const roots = parseFragment(markup).childNodes;
    const root = roots[0];
    if (roots.length !== 1 || !isElement(root) || root.tagName !== "math") return undefined;
    return build(root, 0);
  } catch {
    return undefined;
  }
}

// --- Worker client -----------------------------------------------------------

export function resolveMathWorkerURL(hint: string | null | undefined, pageHref: string): string | undefined {
  try {
    const page = new URL(pageHref);
    const url = new URL(hint ?? "", page);
    if (url.origin !== page.origin || url.pathname !== "/math-worker.js") return undefined;
    return `${url.pathname}${url.search}`;
  } catch {
    return undefined;
  }
}

export type MathPreviewClientOptions = Readonly<{
  workerFactory?: () => Worker | undefined;
  bootTimeoutMs?: number;
  jobTimeoutMs?: number;
  idleShutdownMs?: number;
}>;

const isInline = (block: HTMLElement): boolean => block.dataset.mathInline === "true";
/** TeX draws the same formula lower in a sentence than on lines of its own. */
const jobKey = (block: HTMLElement): string => `${isInline(block) ? "inline" : "display"} ${block.dataset.math ?? ""}`;

/** The text around an inline formula. A link or emphasised words in it are only as wide as the formula itself. */
const textAround = (formula: Element): Element | null => formula.closest("p, li, h1, h2, h3, h4, h5, h6, td, th");

const drawnInline = (container: HTMLElement): HTMLElement[] =>
  [...container.querySelectorAll<HTMLElement>("[data-math-inline]")].filter(({ dataset }) => dataset.mathState === "rendered");

/** Gives an inline formula that is wider than its paragraph a row of its own. Returns whether any changed. */
export function fitInlineFormulas(container: HTMLElement): boolean {
  const sizes = drawnInline(container).map((formula) => {
    const text = textAround(formula);
    const isInTable = text === null || /^t[dh]$/i.test(text.tagName);
    return { formula, isWide: !isInTable && formula.querySelector("math")!.getBoundingClientRect().width > text.clientWidth };
  });
  const changed = sizes.filter(({ formula, isWide }) => formula.hasAttribute("data-math-wide") !== isWide);
  for (const { formula, isWide } of changed) formula.toggleAttribute("data-math-wide", isWide);
  return changed.length > 0;
}

/**
 * Replaces the LaTeX source in `[data-math]` blocks with native MathML.
 *
 * The worker starts with the first formula and stops after a minute without
 * work. Renders run one after another, and a cancelled one makes way for the
 * next. A formula that is refused, too large, too slow or beyond the first
 * `MAX_FORMULAS` keeps its source, which stays in the DOM either way because
 * review notes are anchored to it.
 */
export class MathPreviewClient {
  private worker?: Worker;
  private ready?: Promise<Worker | undefined>;
  private settleJob?: (markup?: string) => void;
  private settleBoot?: (ready: boolean) => void;
  private idleTimer?: ReturnType<typeof setTimeout>;
  private queue: Promise<void> = Promise.resolve();
  private seq = 0;
  private disposed = false;
  private readonly runs = new WeakMap<HTMLElement, AbortController>();

  constructor(private readonly win: Window, private readonly opts: MathPreviewClientOptions = {}) {}

  /** Cancels the render in progress for `container`, if any. */
  cleanupContainer(container: HTMLElement): void {
    this.runs.get(container)?.abort();
    this.runs.delete(container);
  }

  enhanceContainer(
    container: HTMLElement,
    /** With `fitInline`, inline formulas are kept within the width of their text, also when that or its font size changes. */
    opts: Readonly<{ signal?: AbortSignal; onEnhanced?: () => void; fitInline?: boolean }> = {},
  ): void {
    this.cleanupContainer(container);
    const blocks = Array.from(container.querySelectorAll<HTMLElement>("[data-math]"));
    if (blocks.length === 0 || opts.signal?.aborted) return;
    const run = new AbortController();
    this.runs.set(container, run);
    const cancel = (): void => run.abort();
    opts.signal?.addEventListener("abort", cancel);
    const onRendered = (): void => {
      if (opts.fitInline && blocks.some(isInline)) this.keepInlineFitted(container, [run.signal, opts.signal], opts.onEnhanced);
      opts.onEnhanced?.();
    };
    this.queue = this.queue
      .then(() => this.renderBlocks(blocks, run.signal, onRendered))
      .catch(() => undefined)
      .finally(() => opts.signal?.removeEventListener("abort", cancel));
  }

  dispose(): void {
    this.disposed = true;
    this.stopWorker();
  }

  private keepInlineFitted(container: HTMLElement, signals: ReadonlyArray<AbortSignal | undefined>, onChanged?: () => void): void {
    fitInlineFormulas(container);
    const { ResizeObserver: Observer } = this.win as Window & typeof globalThis;
    if (typeof Observer !== "function") return;
    let frame = 0;
    const resizes = new Observer(() => {
      // A row more or less changes the height, which an observer must not do in its own callback.
      this.win.cancelAnimationFrame(frame);
      frame = this.win.requestAnimationFrame(() => {
        if (fitInlineFormulas(container)) onChanged?.();
      });
    });
    resizes.observe(container);
    // Another font size leaves the container as it is, but not the height of the text.
    // Fitting changes that as well, but not what is wide, so it ends after one more look.
    const texts = new Set(drawnInline(container).map(textAround));
    for (const text of texts) if (text) resizes.observe(text);
    const stop = (): void => {
      resizes.disconnect();
      this.win.cancelAnimationFrame(frame);
    };
    for (const signal of signals) signal?.addEventListener("abort", stop, { once: true });
  }

  private async renderBlocks(blocks: readonly HTMLElement[], signal: AbortSignal, onRendered: () => void): Promise<void> {
    const isCurrent = (): boolean => !this.disposed && !signal.aborted;
    if (!isCurrent()) return;
    const cancelled = new Promise<undefined>((resolve) => {
      signal.addEventListener("abort", () => resolve(undefined), { once: true });
    });
    clearTimeout(this.idleTimer);
    const markups = new Map<string, string | undefined>();
    let hangs = 0;
    const drawable = blocks.slice(0, MAX_FORMULAS);
    for (const block of drawable) {
      const key = jobKey(block);
      if (markups.has(key)) continue;
      if (markups.size >= MAX_EXPRESSIONS || hangs >= MAX_HANGS) break;
      // A worker that is still loading is as useful to the next render as to this one.
      const worker = await Promise.race([this.readyWorker(), cancelled]);
      if (!worker || !isCurrent()) break;
      markups.set(key, await this.runJob(worker, block.dataset.math ?? "", isInline(block), signal));
      if (!this.worker) hangs += 1;
      if (!isCurrent()) break;
    }
    if (this.worker) {
      this.idleTimer = setTimeout(() => this.stopWorker(), this.opts.idleShutdownMs ?? IDLE_SHUTDOWN_MS);
    }
    if (!isCurrent()) return;

    // Everything lands in one pass, so the page moves and re-anchors once.
    const budget = { nodes: MAX_NODES };
    let rendered = 0;
    for (const block of blocks.slice(MAX_FORMULAS)) block.dataset.mathState = "source";
    for (const block of drawable) {
      const markup = markups.get(jobKey(block));
      const math = markup === undefined ? undefined : buildMathElement(markup, block.ownerDocument, budget);
      const source = block.querySelector<HTMLElement>(".persea-md-math__source");
      if (!math || !source) {
        block.dataset.mathState = "source";
        continue;
      }
      const stage = block.ownerDocument.createElement(isInline(block) ? "span" : "div");
      stage.className = "persea-md-math__stage";
      stage.setAttribute("data-review-ignore", "true");
      stage.append(math);
      source.before(stage);
      // The style sheet hides the source by this state. For a `hidden` on each, WebKit goes
      // through the page again every time, because the page has `:has(> :not([hidden]))` rules.
      block.dataset.mathState = "rendered";
      block.dataset.reviewAtomic = "true";
      rendered += 1;
    }
    if (rendered > 0) onRendered();
  }

  /** Resolves once the script has loaded and answered, so its download never counts against a formula. */
  private readyWorker(): Promise<Worker | undefined> {
    if (this.ready) return this.ready;
    const worker = this.createWorker();
    if (!worker) return Promise.resolve(undefined);
    this.worker = worker;
    return this.ready = new Promise((resolve) => {
      const timer = setTimeout(() => this.stopWorker(), this.opts.bootTimeoutMs ?? BOOT_TIMEOUT_MS);
      this.settleBoot = (ready) => {
        clearTimeout(timer);
        this.settleBoot = undefined;
        resolve(ready ? worker : undefined);
      };
      worker.onerror = () => {
        if (this.worker === worker) this.stopWorker();
      };
      worker.onmessage = (event: MessageEvent) => {
        if (this.worker !== worker) return;
        const data = event.data as { id?: number; markup?: string } | null;
        if (this.settleBoot) this.settleBoot(true);
        else if (data?.id === this.seq) this.settleJob?.(typeof data.markup === "string" ? data.markup : undefined);
      };
    });
  }

  private createWorker(): Worker | undefined {
    if (this.opts.workerFactory) return this.opts.workerFactory();
    const WorkerCtor = (this.win as Window & typeof globalThis).Worker;
    const hint = this.win.document.querySelector('meta[name="persea-math-worker"]')?.getAttribute("content");
    const url = resolveMathWorkerURL(hint, this.win.location.href);
    if (!url || typeof WorkerCtor !== "function") return undefined;
    try {
      return new WorkerCtor(url);
    } catch {
      return undefined;
    }
  }

  private runJob(worker: Worker, tex: string, inline: boolean, signal: AbortSignal): Promise<string | undefined> {
    if (new TextEncoder().encode(tex).byteLength > MAX_TEX_BYTES) return Promise.resolve(undefined);
    return new Promise((resolve) => {
      // Nothing interrupts a worker in the middle of a formula: one that takes too long
      // ends with its worker, which other readers would then have to start again.
      const allow = (ms: number) => setTimeout(() => this.stopWorker(), ms);
      let timer = allow(this.opts.jobTimeoutMs ?? JOB_TIMEOUT_MS);
      const hurry = (): void => {
        clearTimeout(timer);
        timer = allow(CANCEL_GRACE_MS);
      };
      signal.addEventListener("abort", hurry);
      this.settleJob = (markup) => {
        clearTimeout(timer);
        signal.removeEventListener("abort", hurry);
        this.settleJob = undefined;
        resolve(markup);
      };
      worker.postMessage({ id: ++this.seq, tex, inline });
    });
  }

  private stopWorker(): void {
    clearTimeout(this.idleTimer);
    this.worker?.terminate();
    this.worker = undefined;
    this.ready = undefined;
    this.settleBoot?.(false);
    this.settleJob?.();
  }
}

// --- Sharing -----------------------------------------------------------------

type SharedEntry = { client: MathPreviewClient; refs: number };
const sharedClients = new WeakMap<Window, SharedEntry>();

export type SharedMathPreviewHandle = Readonly<{ client: MathPreviewClient; release: () => void }>;

/** Files and Notes share one client, and so at most one worker, per window. */
export function acquireMathPreviewClient(win: Window = window): SharedMathPreviewHandle {
  const entry = sharedClients.get(win) ?? { client: new MathPreviewClient(win), refs: 0 };
  sharedClients.set(win, entry);
  entry.refs += 1;
  let released = false;
  return Object.freeze({
    client: entry.client,
    release: () => {
      if (released) return;
      released = true;
      entry.refs -= 1;
      if (entry.refs > 0) return;
      if (sharedClients.get(win) === entry) sharedClients.delete(win);
      entry.client.dispose();
    },
  });
}
