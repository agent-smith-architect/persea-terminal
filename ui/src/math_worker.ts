import temml from "temml";

const MAX_TEX_BYTES = 8 * 1024;
/** Real formulas stay near 10 KB of markup; this only stops runaway output. */
const MAX_MARKUP_CHARS = 128 * 1024;

/**
 * `maxExpand` counts expansions, not their size: a 5 KB formula that repeats
 * one long macro stays under any sane count and still builds 18 MB of markup.
 * Display blocks do not share definitions, so refusing them costs nothing.
 */
const MACRO_DEFINITION_RE = /\\(?:[egx]?def|(?:future)?let|global|long|(?:re|provide)?(?:new)?command)(?![A-Za-z])/;
/** TeX drops everything after an unescaped `%`, so `5% of x` would lose text. */
const COMMENT_RE = /(?<!\\)(?:\\\\)*%/;

export interface MathWorkerRequest {
  id: number;
  tex: string;
  /** Set for a formula inside a sentence, which TeX draws lower. */
  inline?: boolean;
}

export interface MathWorkerResponse {
  id: number;
  markup?: string;
  error?: string;
}

function toMarkup(tex: string, displayMode: boolean): string {
  return temml.renderToString(tex, {
    displayMode,
    throwOnError: true,
    trust: false,
    strict: false,
    maxExpand: 500,
    maxSize: [20, 20],
    // Nothing breaks inside a rendered formula, and the empty operator Temml
    // emits for these hints (`\pmod` has one) is also its mark for a lost `\\`.
    macros: { "\\allowbreak": "", "\\nobreak": "" },
  });
}

function renderMath(tex: string, displayMode: boolean): string {
  if (new TextEncoder().encode(tex).byteLength > MAX_TEX_BYTES) throw new Error("size_limit");
  if (COMMENT_RE.test(tex)) throw new Error("comment");
  if (MACRO_DEFINITION_RE.test(tex)) throw new Error("macro_definition");
  let markup = toMarkup(tex, displayMode);
  // Outside an environment Temml turns `\\` into an empty operator, which runs
  // two lines together (`x = 1 \\ y = 2` reads `x = 1y = 2`).
  if (markup.includes("<mo></mo>")) markup = toMarkup(`\\begin{gathered}${tex}\\end{gathered}`, displayMode);
  if (markup.length > MAX_MARKUP_CHARS) throw new Error("size_limit");
  return markup;
}

const workerScope = globalThis as unknown as {
  onmessage: ((event: MessageEvent<MathWorkerRequest>) => void) | null;
  postMessage: (message: MathWorkerResponse) => void;
};

workerScope.onmessage = (event: MessageEvent<MathWorkerRequest>) => {
  const msg = event.data;
  if (!msg || typeof msg.id !== "number" || typeof msg.tex !== "string") return;
  try {
    workerScope.postMessage({ id: msg.id, markup: renderMath(msg.tex, msg.inline !== true) });
  } catch (err) {
    const detail = err instanceof Error ? err.message : "render_failed";
    workerScope.postMessage({ id: msg.id, error: detail.slice(0, 200) });
  }
};

// Ready: the client starts timing formulas only now, not during the download.
workerScope.postMessage({ id: 0 });
