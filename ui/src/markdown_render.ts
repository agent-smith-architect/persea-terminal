import "./markdown_render.css";
import { parseSafeHttpUrl } from "./terminal_links";
import { copyTextDeviceLocal } from "./terminal_links_ui";
import { detectSyntaxLanguage, renderHighlightedBlock, syntaxLanguageLabel } from "./syntax_highlight";

export type MarkdownRenderOptions = Readonly<{
  doc?: Document;
  /** Optional handler invoked when clicking a relative file link inside Markdown. */
  onRelativeLink?: (href: string) => void;
  /** Optional strict image URL resolver (must return a same-origin `/` path or undefined). */
  resolveImageSrc?: (rawSrc: string) => string | undefined;
  /** Internal 1-based source line offset for nested block rendering (e.g. blockquotes). */
  lineOffset?: number;
}>;

function markSourceLines(el: HTMLElement, startLine: number, endLine: number): void {
  el.setAttribute("data-src-line-start", String(startLine));
  el.setAttribute("data-src-line-end", String(Math.max(startLine, endLine)));
}

// --- Block recognition -------------------------------------------------------

// Code between backticks on one line, such as ```x```, opens no fence.
const FENCE_RE = /^ {0,3}(`{3,}(?!.*`)|~{3,})(.*)$/;
const HEADING_RE = /^ {0,3}(#{1,6})\s+(.+)$/s;

/** A header row with a `---|---` rule under it. */
function startsTable(lines: readonly string[], at: number): boolean {
  if (at + 1 >= lines.length || !lines[at]!.includes("|")) return false;
  const rule = lines[at + 1]!.trim().replace(/^\||\|$/g, "").split("|");
  return rule.length > 1 && rule.every((cell) => /^\s*:?-{3,}:?\s*$/.test(cell));
}

type DisplayMath = Readonly<{ tex: string; end: number }>;

/** Separates `\[E = mc^2\]` from escaped brackets in prose, such as `\[NOT NULL\]`. */
const TEX_SIGN_RE = /\\[A-Za-z]{2,}|(?<!\\)[\^_](?:\{|[A-Za-z0-9](?![A-Za-z0-9]))|\s[=<>]\s/;
/** `$$` is also a shell's pid: `$$ is the shell, so kill $$` holds words side by side, and `$$ $! $$` more dollars. */
const DOLLAR_PROSE_RE = /\$|[A-Za-z]{2}\s+[A-Za-z]{2}|^[^\p{L}\p{N}]*$/u;

/**
 * Recognises display math that stands on its own lines: `\[ … \]` or `$$ … $$`.
 * Everything else that merely contains a delimiter stays ordinary text.
 */
function matchDisplayMath(lines: readonly string[], start: number): DisplayMath | undefined {
  const opening = /^ {0,3}(\\\[|\$\$)/.exec(lines[start]!);
  if (!opening) return undefined;
  const closer = opening[1] === "$$" ? "$$" : "\\]";
  const opensAlone = lines[start]!.trim() === opening[1];
  const body: string[] = [];
  let hasBlank = false;
  for (let i = start; i < lines.length; i++) {
    const text = i === start ? lines[i]!.slice(opening[0].length) : lines[i]!;
    // Same length without escapes: the `\[` in a `\\[4pt]` row gap is no delimiter.
    const plain = text.replace(/\\[\\$]/g, "  ");
    const at = plain.indexOf(closer);
    if (at < 0) {
      if (plain.includes("\\[") || /^ {0,3}(?:`{3}|~{3}|#{1,6}\s)/.test(text)) return undefined;
      if (i > start && text.trim() === "") hasBlank = true;
      // Blank lines are only safe to cross between delimiters on their own lines.
      if (hasBlank && !opensAlone) return undefined;
      body.push(text);
      continue;
    }
    const tail = /^\s*([.,;]?)\s*$/.exec(text.slice(at + closer.length));
    const last = text.slice(0, at);
    if (!tail || (hasBlank && last.trim() !== "")) return undefined;
    body.push(last);
    const tex = body.join("\n").trim();
    if (!tex || /\]\(|:\/\//.test(tex)) return undefined;
    const fillsLine = closer === "$$" && i === start && !DOLLAR_PROSE_RE.test(tex);
    if (!opensAlone && !fillsLine && !TEX_SIGN_RE.test(tex)) return undefined;
    return { tex: `${tex}${tail[1]}`, end: i + 1 };
  }
  return undefined;
}

/**
 * How much a line looks like part of a box drawing, chart or tree: 2 for shapes
 * that prose does not contain, 1 for a lone vertical bar, 0 for none.
 */
function drawingStrength(line: string): 0 | 1 | 2 {
  if (!/[\u2500-\u259f]/.test(line) || /^\s*(?:\||>|[-*+]\s|\d+[.)]\s)/.test(line)) return 0;
  if (/^\s*[\u2500-\u259f]/.test(line)) return 2;
  // A horizontal run, a corner joined to one, or a bar of block elements.
  if (/[\u2500\u2501\u2550\u2504-\u250b\u254c\u254d]{3}|[\u250c-\u254b\u2552-\u2570][\u2500\u2501\u2550]|[\u2580-\u259f]{2}/.test(line)) return 2;
  return /(?:^|\s)[\u2502\u2503\u2551\u2524\u251c\u253c](?:\s|$)/.test(line) ? 1 : 0;
}

/** `━━━━━  ━━━` rules off several columns, which only reads right when aligned. */
const COLUMN_RULE_RE = /^\s*[\u2500\u2501\u2550]{2,}(?:\s{2,}[\u2500\u2501\u2550]{2,})+\s*$/;

/** Whether the line at `at` starts a fence, heading or table, even right after text. */
function startsBlock(lines: readonly string[], at: number): boolean {
  return FENCE_RE.test(lines[at]!) || /^ {0,3}#{1,6}\s/.test(lines[at]!) || startsTable(lines, at);
}

/** Whether the line at `at` starts another block, although it has a `|` like the table rows above it. */
function endsTable(lines: readonly string[], at: number, columns: number): boolean {
  const line = lines[at]!;
  return FENCE_RE.test(line) || HEADING_RE.test(line) || /^ {0,3}>/.test(line) || matchDisplayMath(lines, at) !== undefined
    // Cells may hold drawn bars: `███ | 60%`.
    || (drawingStrength(line) === 2 && splitTableRow(line).length !== columns);
}

function isSentence(line: string): boolean {
  return /^\S/.test(line) && !/ {3}/.test(line) && (line.length > 100 || /.(?:[:.]|\*\*)\s*$/.test(line));
}

type TextRun = Readonly<{ end: number; drawing: boolean }>;

/**
 * Reads the lines from `start` up to a blank line or an interrupting block and
 * decides whether together they are an unfenced drawing. One drawn line is not
 * enough: `─────` under a title is only an underline.
 */
function scanTextRun(lines: readonly string[], start: number): TextRun {
  let end = start;
  let firstDrawn = -1;
  let lastDrawn = -1;
  let hasShape = false;
  let hasColumns = false;
  let dollarsOpen = false;
  for (; end < lines.length && lines[end]!.trim() !== ""; end++) {
    if (end > start && (startsBlock(lines, end) || (!dollarsOpen && matchDisplayMath(lines, end)))) break;
    const text = lines[end]!.replace(/`[^`]*`/g, "");
    // `so we get $$` opens math mid-line. The `$$` that closes it further down
    // must not be read as an opener, or the prose after it would become math.
    const dollars = text.replace(/\\[\\$]/g, "").match(/\$\$/g)?.length ?? 0;
    if (dollars % 2 === 1) dollarsOpen = !dollarsOpen;
    const strength = drawingStrength(text);
    if (strength === 0) continue;
    if (firstDrawn < 0) firstDrawn = end;
    lastDrawn = end;
    hasShape ||= strength === 2;
    hasColumns ||= COLUMN_RULE_RE.test(text);
  }
  if (!(hasShape && lastDrawn > firstDrawn) && !(hasColumns && end - start > 1)) return { end, drawing: false };
  // Titles, labels and axes next to the shapes belong to the drawing. Sentences
  // above it, and sentences or list items below it, are text of their own.
  for (let at = firstDrawn - 1; at >= start; at--) {
    if (isSentence(lines[at]!)) return { end: at + 1, drawing: false };
  }
  for (let at = lastDrawn + 1; at < end; at++) {
    if (isSentence(lines[at]!) || /^ {0,3}(?:>|[-*+]\s|\d+[.)]\s)/.test(lines[at]!)) return { end: at, drawing: true };
  }
  return { end, drawing: true };
}

/** Extends a drawing over single blank lines while what follows is drawn too. */
function drawingEnd(lines: readonly string[], firstEnd: number): number {
  let end = firstEnd;
  while (end + 1 < lines.length && lines[end]!.trim() === "" && lines[end + 1]!.trim() !== "") {
    if (startsBlock(lines, end + 1) || matchDisplayMath(lines, end + 1)) break;
    const next = scanTextRun(lines, end + 1);
    if (!next.drawing) break;
    end = next.end;
  }
  return end;
}

// --- Block elements ----------------------------------------------------------

/**
 * Symbols that Persea Mono may lack: superscripts, arrows, shapes, circled
 * numbers. A fallback font gives them another width, which would push the rest
 * of the row out of line, so each gets one cell, as in a terminal.
 */
const CELL_RE = /(?!\p{Emoji_Presentation})[\u1d2c-\u1d7f\u2070-\u20cf\u2100-\u24ff\u25a0-\u27ff\u2900-\u297f\u2b00-\u2bff\u{1d400}-\u{1d7ff}](?!\ufe0f)\ufe0e?/gu;
/** Above this a block is plain text: neither highlighted nor split into cells. */
const MAX_STYLED_CHARS = 32_768;

/** Adds `text` so that its columns line up in a monospace block. */
export function appendDrawing(code: HTMLElement, text: string, doc: Document): void {
  if (text.length > MAX_STYLED_CHARS) {
    code.textContent = text;
    return;
  }
  let last = 0;
  for (const match of text.matchAll(CELL_RE)) {
    if (match.index > last) code.append(doc.createTextNode(text.slice(last, match.index)));
    const cell = doc.createElement("span");
    cell.className = "persea-md-cell";
    cell.textContent = match[0];
    code.append(cell);
    last = match.index + match[0].length;
  }
  if (last < text.length) code.append(doc.createTextNode(text.slice(last)));
}

/** Frames code or a drawing with its name and a button that copies `text`. */
function createCodeCard(doc: Document, pre: HTMLElement, label: string, text: string): HTMLElement {
  const card = doc.createElement("div");
  card.className = "persea-md-code";
  const bar = doc.createElement("div");
  bar.className = "persea-md-code__bar";
  // Not part of the document: review notes must never quote or count it.
  bar.setAttribute("data-review-ignore", "true");
  const name = doc.createElement("span");
  name.className = "persea-md-code__label";
  name.textContent = label;
  const status = doc.createElement("span");
  status.className = "persea-md-code__status";
  status.setAttribute("role", "status");
  const copy = doc.createElement("button");
  copy.type = "button";
  copy.className = "persea-md-code__copy";
  copy.textContent = "Copy";
  copy.setAttribute("aria-label", `Copy ${label}`);
  let reset: ReturnType<typeof setTimeout> | undefined;
  copy.addEventListener("click", () => {
    // Device-local on purpose: a file's contents never enter shared clips.
    void copyTextDeviceLocal(text).then((ok) => {
      status.textContent = ok ? "Copied" : "Copy failed";
      clearTimeout(reset);
      reset = setTimeout(() => { status.textContent = ""; }, 2_000);
    });
  });
  bar.append(name, status, copy);
  card.append(bar, pre);
  return card;
}

/**
 * Shows the LaTeX source. math_preview.ts replaces it with a formula when it
 * can, and hides rather than removes it: review notes stay anchored to it.
 */
function createMathBlock(doc: Document, tex: string, source: string): HTMLElement {
  const block = doc.createElement("div");
  block.className = "persea-md-math";
  block.setAttribute("data-math", tex);
  const pre = doc.createElement("pre");
  pre.className = "persea-md-math__source";
  const code = doc.createElement("code");
  code.textContent = source;
  pre.append(code);
  block.append(pre);
  return block;
}

/**
 * Lightweight, zero-dependency, XSS-safe Markdown DOM renderer.
 * Builds DOM nodes strictly via createElement/createTextNode: every text run
 * becomes a DOM Text node, raw HTML stays literal text, fenced code blocks
 * reuse the zero-dep syntax highlighter, external URLs are validated via
 * parseSafeHttpUrl, and relative file links optionally delegate to the host
 * file browser.
 */
export function renderSafeMarkdown(
  source: string,
  docOrOptions?: Document | MarkdownRenderOptions,
): DocumentFragment {
  const opts: MarkdownRenderOptions = docOrOptions && "createElement" in docOrOptions
    ? { doc: docOrOptions }
    : (docOrOptions ?? {});
  const doc = opts.doc ?? document;
  const lineOffset = opts.lineOffset ?? 0;
  const frag = doc.createDocumentFragment();
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  let i = 0;
  /** End of the run of plain text that `i` is in; stale once `i` reaches it. */
  let textEnd = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    if (line.trim() === "") {
      i++;
      continue;
    }

    // Fenced code block (``` or ~~~)
    const fenceMatch = FENCE_RE.exec(line);
    if (fenceMatch) {
      const startLine = lineOffset + i + 1;
      const fenceChar = fenceMatch[1]![0]!;
      const fenceLen = fenceMatch[1]!.length;
      const langHint = (fenceMatch[2] ?? "").trim().split(/\s+/)[0] ?? "";
      // A fence inside a list is indented with its code, and that indent is not
      // code: copied Python would not run with it.
      const indent = new RegExp(`^ {0,${line.indexOf(fenceChar)}}`);
      const codeLines: string[] = [];
      i++;
      while (i < lines.length) {
        const closeMatch = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(lines[i]!);
        if (closeMatch && closeMatch[1]![0] === fenceChar && closeMatch[1]!.length >= fenceLen) {
          i++;
          break;
        }
        codeLines.push(lines[i]!.replace(indent, ""));
        i++;
      }
      const endLine = lineOffset + i;
      const pre = doc.createElement("pre");
      pre.className = "persea-md-pre";
      const isMermaid = langHint.toLowerCase() === "mermaid";
      if (isMermaid) pre.dataset.fence = "mermaid";
      markSourceLines(pre, startLine, endLine);
      const code = doc.createElement("code");
      const joined = codeLines.join("\n");
      const lang = langHint ? detectSyntaxLanguage(langHint) : undefined;
      if (lang && codeLines.length <= 400 && joined.length <= MAX_STYLED_CHARS) {
        renderHighlightedBlock(code, joined, lang, doc);
      } else if (!lang && /[\u2500-\u259f]/.test(joined)) {
        appendDrawing(code, joined, doc);
      } else {
        code.textContent = joined;
      }
      pre.append(code);
      // The Mermaid preview adds its own frame, and an empty fence needs none.
      if (isMermaid || !joined) frag.append(pre);
      else frag.append(createCodeCard(doc, pre, lang ? syntaxLanguageLabel(lang) : langHint.slice(0, 32) || "Text", joined));
      continue;
    }

    // Horizontal rule
    if (/^ {0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line)) {
      const hr = doc.createElement("hr");
      markSourceLines(hr, lineOffset + i + 1, lineOffset + i + 1);
      frag.append(hr);
      i++;
      continue;
    }

    // ATX Heading (# .. ######)
    const headingMatch = HEADING_RE.exec(line);
    if (headingMatch) {
      const level = headingMatch[1]!.length;
      const tag = `h${Math.min(6, Math.max(1, level))}` as "h1" | "h2" | "h3" | "h4" | "h5" | "h6";
      const h = doc.createElement(tag);
      markSourceLines(h, lineOffset + i + 1, lineOffset + i + 1);
      appendInline(h, trimClosingMarks(headingMatch[2]!), doc, opts.onRelativeLink, opts.resolveImageSrc);
      frag.append(h);
      i++;
      continue;
    }

    // Display math, or a drawing outside a fence
    if (i >= textEnd) {
      const math = matchDisplayMath(lines, i);
      if (math) {
        const block = createMathBlock(doc, math.tex, lines.slice(i, math.end).join("\n"));
        markSourceLines(block, lineOffset + i + 1, lineOffset + math.end);
        frag.append(block);
        i = math.end;
        continue;
      }
      const run = scanTextRun(lines, i);
      if (run.drawing && !startsTable(lines, i)) {
        const end = drawingEnd(lines, run.end);
        const text = lines.slice(i, end).join("\n");
        const pre = doc.createElement("pre");
        pre.className = "persea-md-pre";
        markSourceLines(pre, lineOffset + i + 1, lineOffset + end);
        const code = doc.createElement("code");
        appendDrawing(code, text, doc);
        pre.append(code);
        frag.append(createCodeCard(doc, pre, "Diagram", text));
        i = end;
        continue;
      }
      textEnd = run.end;
    }

    // Blockquote
    if (/^ {0,3}>\s?/.test(line)) {
      const startLine = lineOffset + i + 1;
      const quoteOffset = lineOffset + i;
      const quoteLines: string[] = [];
      while (i < lines.length && /^ {0,3}>\s?/.test(lines[i]!)) {
        quoteLines.push(lines[i]!.replace(/^ {0,3}>\s?/, ""));
        i++;
      }
      const endLine = lineOffset + i;
      const bq = doc.createElement("blockquote");
      markSourceLines(bq, startLine, endLine);
      bq.append(renderSafeMarkdown(quoteLines.join("\n"), { ...opts, lineOffset: quoteOffset }));
      frag.append(bq);
      continue;
    }

    // Pipe table (header + separator row)
    if (startsTable(lines, i)) {
      const tableStart = lineOffset + i + 1;
      const table = doc.createElement("table");
      table.className = "persea-md-table";
      const thead = doc.createElement("thead");
      const headRow = doc.createElement("tr");
      markSourceLines(headRow, tableStart, tableStart);
      const header = splitTableRow(line);
      for (const cellText of header) {
        const th = doc.createElement("th");
        appendInline(th, cellText, doc, opts.onRelativeLink, opts.resolveImageSrc);
        headRow.append(th);
      }
      thead.append(headRow);
      table.append(thead);
      i += 2;
      const tbody = doc.createElement("tbody");
      while (i < lines.length && lines[i]!.trim() !== "" && lines[i]!.includes("|") && !endsTable(lines, i, header.length)) {
        const tr = doc.createElement("tr");
        markSourceLines(tr, lineOffset + i + 1, lineOffset + i + 1);
        for (const cellText of splitTableRow(lines[i]!)) {
          const td = doc.createElement("td");
          appendInline(td, cellText, doc, opts.onRelativeLink, opts.resolveImageSrc);
          tr.append(td);
        }
        tbody.append(tr);
        i++;
      }
      table.append(tbody);
      frag.append(table);
      textEnd = i;
      continue;
    }

    // Unordered list
    if (/^ {0,3}[-*+]\s+/.test(line)) {
      const ul = doc.createElement("ul");
      while (i < lines.length && /^ {0,3}[-*+]\s+/.test(lines[i]!)) {
        const li = doc.createElement("li");
        markSourceLines(li, lineOffset + i + 1, lineOffset + i + 1);
        appendInline(li, lines[i]!.replace(/^ {0,3}[-*+]\s+/, ""), doc, opts.onRelativeLink, opts.resolveImageSrc);
        ul.append(li);
        i++;
      }
      frag.append(ul);
      continue;
    }

    // Ordered list
    if (/^ {0,3}\d+[.)]\s+/.test(line)) {
      const ol = doc.createElement("ol");
      while (i < lines.length && /^ {0,3}\d+[.)]\s+/.test(lines[i]!)) {
        const li = doc.createElement("li");
        markSourceLines(li, lineOffset + i + 1, lineOffset + i + 1);
        appendInline(li, lines[i]!.replace(/^ {0,3}\d+[.)]\s+/, ""), doc, opts.onRelativeLink, opts.resolveImageSrc);
        ol.append(li);
        i++;
      }
      frag.append(ol);
      continue;
    }

    // Paragraph (coalesce contiguous plain lines)
    const paraStart = lineOffset + i + 1;
    const paraLines: string[] = [line];
    i++;
    while (
      i < textEnd
      && !/^ {0,3}(?:>\s?|[-*+]\s|\d+[.)]\s|([-*_])(?:\s*\1){2,}\s*$)/.test(lines[i]!)
    ) {
      paraLines.push(lines[i]!);
      i++;
    }
    const paraEnd = lineOffset + i;
    const p = doc.createElement("p");
    markSourceLines(p, paraStart, paraEnd);
    appendInline(p, paraLines.join(" "), doc, opts.onRelativeLink, opts.resolveImageSrc);
    frag.append(p);
  }

  return frag;
}

/** Drops the optional marks that close a heading, as in `## Title ##`. */
function trimClosingMarks(heading: string): string {
  let end = heading.trimEnd().length;
  while (end > 0 && heading[end - 1] === "#") end -= 1;
  return heading.slice(0, end).trimEnd() || heading[0]!;
}

/** Splits on the pipes between cells, not on those in code spans or after `\`. */
function splitTableRow(raw: string): string[] {
  const row = raw.trim();
  const cells = [""];
  let lastToken = "";
  for (const [token] of row.matchAll(/`[^`]+`|\\\||[^|`\\]+|[^]/g)) {
    if (token === "|") cells.push("");
    else cells[cells.length - 1] += token.replace(/\\\|/g, "|");
    lastToken = token;
  }
  if (row.startsWith("|")) cells.shift();
  if (lastToken === "|" && cells.length > 1) cells.pop();
  return cells.map((cell) => cell.trim());
}

function isSafeRelativeFileHref(href: string): boolean {
  if (!href || href.length > 1024) return false;
  if (/[\u0000-\u0020\u007f\\]/.test(href)) return false;
  if (href.startsWith("//") || href.startsWith("#")) return false;
  // Reject any explicit URI scheme (javascript:, data:, mailto:, file:, etc.)
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(href)) return false;
  return true;
}

// --- Inline elements ---------------------------------------------------------

/** Finds the next match of `re` at or after `from`. As long as `from` never moves back, all of `text` is read once. */
function forwardFinder(text: string, re: RegExp): (from: number) => number {
  let at = -1;
  return (from) => {
    if (at < from) {
      re.lastIndex = from;
      at = re.exec(text)?.index ?? text.length;
    }
    return at;
  };
}

/**
 * The `[start, end)` of every code span, image, link, strong and emphasised
 * text. One pass over the text: a single regular expression would search the
 * rest of it again at each `[` that starts no link, and stall on long lines.
 */
function inlineSpans(text: string): Array<readonly [number, number]> {
  const nextTick = forwardFinder(text, /[`\n]/g);
  const nextBracket = forwardFinder(text, /\]/g);
  const nextURLEnd = forwardFinder(text, /[)\s]/g);
  const nextStar = forwardFinder(text, /[*\n]/g);
  const nextUnderscore = forwardFinder(text, /[_\n]/g);

  /** Where `](url)` ends after a label from `from` on, or 0. */
  const linkEnd = (from: number, minLabel: number): number => {
    const label = nextBracket(from);
    if (label < from + minLabel || text[label + 1] !== "(") return 0;
    const url = nextURLEnd(label + 2);
    return url > label + 2 && text[url] === ")" ? url + 1 : 0;
  };
  const spanEnd = (at: number): number => {
    const mark = text[at]!;
    if (mark === "!") return text[at + 1] === "[" ? linkEnd(at + 2, 0) : 0;
    if (mark === "[") return linkEnd(at + 1, 1);
    const next = mark === "`" ? nextTick : mark === "*" ? nextStar : nextUnderscore;
    if (mark !== "`" && text[at + 1] === mark) {
      const end = next(at + 2);
      return end > at + 2 && text[end] === mark && text[end + 1] === mark ? end + 2 : 0;
    }
    if (mark === "_" || (mark === "*" && text[at - 1] === "*")) return 0;
    const end = next(at + 1);
    return end > at + 1 && text[end] === mark && !(mark === "*" && text[end + 1] === "*") ? end + 1 : 0;
  };

  const spans: Array<readonly [number, number]> = [];
  const marks = /[`![*_]/g;
  for (let match = marks.exec(text); match; match = marks.exec(text)) {
    const end = spanEnd(match.index);
    if (end === 0) continue;
    spans.push([match.index, end]);
    marks.lastIndex = end;
  }
  return spans;
}

function appendInline(
  parent: HTMLElement,
  text: string,
  doc: Document,
  onRelativeLink?: (href: string) => void,
  resolveImageSrc?: (rawSrc: string) => string | undefined,
): void {
  let last = 0;
  for (const [start, end] of inlineSpans(text)) {
    if (start > last) {
      parent.append(doc.createTextNode(text.slice(last, start)));
    }
    const token = text.slice(start, end);
    if (token.startsWith("`") && token.endsWith("`")) {
      const code = doc.createElement("code");
      code.textContent = token.slice(1, -1);
      parent.append(code);
    } else if (token.startsWith("![")) {
      const splitIdx = token.indexOf("](");
      const alt = token.slice(2, splitIdx).trim();
      const rawSrc = token.slice(splitIdx + 2, -1);
      const resolved = resolveImageSrc?.(rawSrc);
      if (resolved && resolved.startsWith("/") && !resolved.startsWith("//")) {
        const img = doc.createElement("img");
        img.className = "persea-md-img";
        img.loading = "lazy";
        img.decoding = "async";
        img.alt = alt || "Image";
        img.src = resolved;
        parent.append(img);
      } else {
        // Fall back to safe link rendering (preserving README badge/image links in File Browser).
        const safe = parseSafeHttpUrl(rawSrc);
        if (safe) {
          parent.append(doc.createTextNode("!"));
          const a = doc.createElement("a");
          a.href = safe;
          a.target = "_blank";
          a.rel = "noopener noreferrer";
          a.textContent = alt || rawSrc;
          parent.append(a);
        } else if (onRelativeLink && isSafeRelativeFileHref(rawSrc)) {
          parent.append(doc.createTextNode("!"));
          const btn = doc.createElement("button");
          btn.type = "button";
          btn.className = "persea-md-rel-link";
          btn.textContent = alt || rawSrc;
          btn.title = rawSrc;
          btn.addEventListener("click", () => onRelativeLink(rawSrc));
          parent.append(btn);
        } else {
          parent.append(doc.createTextNode(token));
        }
      }
    } else if (token.startsWith("[")) {
      const splitIdx = token.indexOf("](");
      const label = token.slice(1, splitIdx);
      const href = token.slice(splitIdx + 2, -1);
      const safe = parseSafeHttpUrl(href);
      if (safe) {
        const a = doc.createElement("a");
        a.href = safe;
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        a.textContent = label;
        parent.append(a);
      } else if (onRelativeLink && isSafeRelativeFileHref(href)) {
        const btn = doc.createElement("button");
        btn.type = "button";
        btn.className = "persea-md-rel-link";
        btn.textContent = label;
        btn.title = href;
        btn.addEventListener("click", () => onRelativeLink(href));
        parent.append(btn);
      } else {
        parent.append(doc.createTextNode(token));
      }
    } else if ((token.startsWith("**") && token.endsWith("**")) || (token.startsWith("__") && token.endsWith("__"))) {
      const strong = doc.createElement("strong");
      strong.textContent = token.slice(2, -2);
      parent.append(strong);
    } else if (token.startsWith("*") && token.endsWith("*")) {
      const em = doc.createElement("em");
      em.textContent = token.slice(1, -1);
      parent.append(em);
    } else {
      parent.append(doc.createTextNode(token));
    }
    last = end;
  }
  if (last < text.length) {
    parent.append(doc.createTextNode(text.slice(last)));
  }
}
