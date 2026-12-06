/**
 * Dedicated same-origin Web Worker for Highlight.js syntax tokenization.
 *
 * Keeps Highlight.js (~190 languages) completely out of the main `app.js`
 * bundle and off the UI main thread. Emits compact allowlisted token-kind
 * tuples per line after verifying reconstructed text matches the exact source
 * line byte-for-byte — never passes raw HTML into the live DOM.
 */
import hljs from "highlight.js";

export type WorkerTokenKind =
  | "plain"
  | "cmt"
  | "str"
  | "kw"
  | "type"
  | "num"
  | "prop"
  | "tag"
  | "add"
  | "del"
  | "hdr"
  | "fn"
  | "literal";

export type WorkerLineSpan = readonly [kindCode: number, text: string];

export type SyntaxWorkerRequest = Readonly<{
  id: number;
  language: string;
  lines: readonly string[];
}>;

export type SyntaxWorkerResponse =
  | Readonly<{
    id: number;
    ok: true;
    language: string;
    lineTokens: readonly (readonly WorkerLineSpan[] | null)[];
  }>
  | Readonly<{
    id: number;
    ok: false;
    reason: string;
  }>;

const MAX_LINES = 50_000;
const MAX_TOTAL_CHARS = 4_000_000;
const MAX_LINE_CHARS = 16_384;

// Numeric codes match TOKEN_KIND_BY_CODE in syntax_worker_client.ts.
const KIND_PLAIN = 0;
const KIND_CMT = 1;
const KIND_STR = 2;
const KIND_KW = 3;
const KIND_TYPE = 4;
const KIND_NUM = 5;
const KIND_PROP = 6;
const KIND_TAG = 7;
const KIND_ADD = 8;
const KIND_DEL = 9;
const KIND_HDR = 10;
const KIND_FN = 11;
const KIND_LITERAL = 12;

function classifyHljsClasses(classAttr: string): number {
  const classes = classAttr.split(/\s+/);
  let best = KIND_PLAIN;
  for (const cls of classes) {
    if (!cls.startsWith("hljs-")) continue;
    const tok = cls.slice(5);
    switch (tok) {
      case "comment":
      case "quote":
        return KIND_CMT;
      case "string":
      case "template-variable":
      case "subst":
        return KIND_STR;
      case "addition":
        return KIND_ADD;
      case "deletion":
        return KIND_DEL;
      case "keyword":
      case "selector-tag":
      case "doctag":
      case "operator":
        best = KIND_KW;
        break;
      case "type":
      case "class":
      case "title.class_":
      case "class_":
        best = KIND_TYPE;
        break;
      case "number":
        best = KIND_NUM;
        break;
      case "attr":
      case "attribute":
      case "property":
      case "variable":
      case "params":
      case "selector-attr":
      case "selector-pseudo":
        best = KIND_PROP;
        break;
      case "tag":
      case "name":
      case "meta":
      case "symbol":
      case "bullet":
      case "link":
      case "selector-id":
      case "selector-class":
        best = KIND_TAG;
        break;
      case "section":
        best = KIND_HDR;
        break;
      case "title":
      case "function_":
      case "function":
        best = KIND_FN;
        break;
      case "literal":
      case "built_in":
      case "regexp":
        best = KIND_LITERAL;
        break;
      default:
        break;
    }
  }
  return best;
}

function decodeHtmlEntities(raw: string): string {
  if (!raw.includes("&")) return raw;
  return raw.replace(/&(?:#x([0-9a-fA-F]+)|#(\d+)|([a-zA-Z]+));/g, (full, hex, dec, named) => {
    if (hex) {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : full;
    }
    if (dec) {
      const cp = Number.parseInt(dec, 10);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : full;
    }
    switch (named) {
      case "amp": return "&";
      case "lt": return "<";
      case "gt": return ">";
      case "quot": return "\"";
      case "apos": return "'";
      default: return full;
    }
  });
}

function pushSpan(target: WorkerLineSpan[], kind: number, text: string): void {
  if (!text) return;
  const prev = target.length > 0 ? target[target.length - 1] : undefined;
  if (prev && prev[0] === kind) {
    target[target.length - 1] = [kind, prev[1] + text];
  } else {
    target.push([kind, text]);
  }
}

/**
 * Parses Highlight.js HTML (`<span class="hljs-...">...</span>`) strictly
 * without any DOM parser, preserving active class scope across `\n` line
 * boundaries and verifying exact line text reconstruction.
 */
function parseHljsHtmlToLineTokens(
  html: string,
  originalLines: readonly string[],
  oversizedMask: ReadonlySet<number>,
): (readonly WorkerLineSpan[] | null)[] {
  const result: WorkerLineSpan[][] = [[]];
  const stack: number[] = [KIND_PLAIN];
  let currentKind = KIND_PLAIN;

  const appendText = (raw: string) => {
    const decoded = decodeHtmlEntities(raw);
    if (!decoded) return;
    let start = 0;
    while (start <= decoded.length) {
      const nl = decoded.indexOf("\n", start);
      if (nl < 0) {
        if (start < decoded.length) {
          pushSpan(result[result.length - 1]!, currentKind, decoded.slice(start));
        }
        break;
      }
      if (nl > start) {
        pushSpan(result[result.length - 1]!, currentKind, decoded.slice(start, nl));
      }
      result.push([]);
      start = nl + 1;
    }
  };

  let i = 0;
  const len = html.length;
  while (i < len) {
    const lt = html.indexOf("<", i);
    if (lt < 0) {
      appendText(html.slice(i));
      break;
    }
    if (lt > i) {
      appendText(html.slice(i, lt));
    }
    const gt = html.indexOf(">", lt + 1);
    if (gt < 0) {
      appendText(html.slice(lt));
      break;
    }
    const tag = html.slice(lt + 1, gt);
    if (tag.startsWith("/")) {
      if (stack.length > 1) stack.pop();
      currentKind = stack[stack.length - 1] ?? KIND_PLAIN;
    } else if (tag.startsWith("span")) {
      const m = /class="([^"]*)"/.exec(tag);
      const clsKind = m ? classifyHljsClasses(m[1]!) : KIND_PLAIN;
      const effective = clsKind !== KIND_PLAIN ? clsKind : currentKind;
      stack.push(effective);
      currentKind = effective;
    }
    i = gt + 1;
  }

  const out: (readonly WorkerLineSpan[] | null)[] = new Array(originalLines.length);
  for (let idx = 0; idx < originalLines.length; idx++) {
    if (oversizedMask.has(idx)) {
      out[idx] = null;
      continue;
    }
    const spans = result[idx];
    const expected = originalLines[idx] ?? "";
    if (!spans || spans.length === 0) {
      out[idx] = null;
      continue;
    }
    // Verify exact source reconstruction before trusting any tokens.
    let reconstructed = "";
    let hasHighlight = false;
    for (const sp of spans) {
      reconstructed += sp[1];
      if (sp[0] !== KIND_PLAIN) hasHighlight = true;
    }
    if (!hasHighlight || reconstructed !== expected) {
      out[idx] = null;
      continue;
    }
    out[idx] = spans;
  }
  return out;
}

function handleRequest(req: SyntaxWorkerRequest): SyntaxWorkerResponse {
  if (!req || typeof req.id !== "number" || typeof req.language !== "string" || !Array.isArray(req.lines)) {
    return { id: typeof req?.id === "number" ? req.id : -1, ok: false, reason: "invalid_request" };
  }
  const langKey = req.language.trim().toLowerCase();
  if (!langKey || !hljs.getLanguage(langKey)) {
    return { id: req.id, ok: false, reason: "unsupported_language" };
  }
  if (req.lines.length === 0 || req.lines.length > MAX_LINES) {
    return { id: req.id, ok: false, reason: "line_limit" };
  }
  let totalChars = 0;
  let highlightLineLimit = req.lines.length;
  for (let i = 0; i < req.lines.length; i++) {
    const line = typeof req.lines[i] === "string" ? req.lines[i]! : "";
    totalChars += line.length;
    if (totalChars > MAX_TOTAL_CHARS) {
      return { id: req.id, ok: false, reason: "size_limit" };
    }
    if (line.length > MAX_LINE_CHARS && highlightLineLimit === req.lines.length) {
      // Stop highlighting at the first oversized line so skipping its contents
      // can never corrupt multiline comment/string state for subsequent lines.
      highlightLineLimit = i;
    }
  }
  const oversized = new Set<number>();
  for (let i = highlightLineLimit; i < req.lines.length; i++) {
    oversized.add(i);
  }
  if (highlightLineLimit === 0) {
    return {
      id: req.id,
      ok: true,
      language: langKey,
      lineTokens: new Array<null>(req.lines.length).fill(null),
    };
  }
  try {
    const joined = req.lines.slice(0, highlightLineLimit).join("\n");
    const highlighted = hljs.highlight(joined, { language: langKey, ignoreIllegals: true });
    const parsedPrefix = parseHljsHtmlToLineTokens(highlighted.value, req.lines.slice(0, highlightLineLimit), new Set<number>());
    const lineTokens = new Array<readonly WorkerLineSpan[] | null>(req.lines.length).fill(null);
    for (let i = 0; i < parsedPrefix.length; i++) {
      lineTokens[i] = parsedPrefix[i] ?? null;
    }
    return {
      id: req.id,
      ok: true,
      language: langKey,
      lineTokens,
    };
  } catch {
    return { id: req.id, ok: false, reason: "highlight_error" };
  }
}

const workerScope = self as unknown as {
  onmessage: ((event: MessageEvent<SyntaxWorkerRequest>) => void) | null;
  postMessage: (msg: SyntaxWorkerResponse) => void;
};

workerScope.onmessage = (event: MessageEvent<SyntaxWorkerRequest>) => {
  workerScope.postMessage(handleRequest(event.data));
};
