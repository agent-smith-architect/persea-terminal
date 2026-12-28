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
  /**
   * The text was read off a terminal this many columns wide. The program that
   * printed it has wrapped the rows and drawn what it could: a bullet as `•`, a
   * fraction over three rows.
   */
  terminal?: number;
}>;

function markSourceLines(el: HTMLElement, startLine: number, endLine: number): void {
  el.setAttribute("data-src-line-start", String(startLine));
  el.setAttribute("data-src-line-end", String(Math.max(startLine, endLine)));
}

// --- Block recognition -------------------------------------------------------

// Code between backticks on one line, such as ```x```, opens no fence.
const FENCE_RE = /^(\s*)(`{3,}(?!.*`)|~{3,})(.*)$/;
const FENCE_END_RE = /^(\s*)(`{3,}|~{3,})\s*$/;
/** A list item, up to where its text starts. */
const ITEM_RE = /^\s*(?:[-*+•]|\d{1,9}[.)])(?:\s{1,4}(?=\S)|\s|$)/;

/** How many blanks `line` starts with. A loop takes a fraction of the time of `search(/\S/)`. */
export function indentOf(line: string): number {
  let at = 0;
  while (line[at] === " " || line[at] === "\t") at++;
  return at;
}

/** Fenced code: the line after it, its indentation, what follows the opening marks, and whether it has closing ones. */
type Fence = Readonly<{ end: number; indent: string; info: string; isClosed: boolean }>;

/**
 * Finds the fenced code by the line that opens it. No other block can hold a
 * line that opens a fence, so this needs to know nothing else about the text.
 *
 * Four spaces make a line code, but below a list item they count from where the
 * text of the item starts. In a terminal they are only the depth of the text.
 */
export function findFences(lines: readonly string[], isTerminal: boolean): Map<number, Fence> {
  const fences = new Map<number, Fence>();
  const widthOf = (blank: string): number => (blank.includes("\t") ? blank.replace(/\t/g, "    ") : blank).length;
  /** Where the text of each list item starts that the line is part of. */
  const items: number[] = [];
  for (let at = 0; at < lines.length; at++) {
    const line = lines[at]!;
    const first = indentOf(line);
    if (first === line.length) continue;
    const depth = widthOf(line.slice(0, first));
    while (items.length > 0 && items[items.length - 1]! > depth) items.pop();
    const open = line[first] === "`" || line[first] === "~" ? FENCE_RE.exec(line) : null;
    const base = items[items.length - 1] ?? 0;
    if (open && (isTerminal || depth - base <= 3)) {
      const marks = open[2]!;
      let end = at + 1;
      let isClosed = false;
      while (end < lines.length && !isClosed) {
        const close = FENCE_END_RE.exec(lines[end++]!);
        isClosed = close !== null && close[2]!.startsWith(marks) && widthOf(close[1]!) <= Math.max(base + 3, depth);
      }
      fences.set(at, { end, indent: open[1]!, info: open[3]!.trim(), isClosed });
      at = end - 1;
      continue;
    }
    const item = ITEM_RE.exec(line);
    if (item) items.push(widthOf(item[0]));
  }
  return fences;
}

/** Text as lines, with the fenced code in it. */
type Source = Readonly<{ lines: string[]; fences: ReadonlyMap<number, Fence> }>;

const HEADING_RE = /^ {0,3}(#{1,6})\s+(.+)$/s;

/** A header row with a `---|---` rule under it. */
function startsTable(lines: readonly string[], at: number): boolean {
  if (at + 1 >= lines.length || !lines[at]!.includes("|") || !/^[\s|:-]+$/.test(lines[at + 1]!)) return false;
  const rule = lines[at + 1]!.trim().replace(/^\||\|$/g, "").split("|");
  return rule.length > 1 && rule.every((cell) => /^\s*:?-{3,}:?\s*$/.test(cell));
}

type DisplayMath = Readonly<{ tex: string; end: number }>;

/** Separates `\[E = mc^2\]` from escaped brackets in prose, such as `\[NOT NULL\]`. */
const TEX_SIGN_RE = /\\[A-Za-z]{2,}|(?<!\\)[\^_](?:\{|[A-Za-z0-9](?![A-Za-z0-9]))|\s[=<>]\s|[\w}]\[[^[\]]*\]\(/;
/** A label with an address. In `E[n](x/2)` the brackets follow a name, so that is a formula and no link. */
const LINK_RE = /(?<![\w}])\[[^[\]]*\]\((?=[^()[\]\s]*\))[^()[\]\s]*?[/.#:]/;
/** `$$` is also a shell's pid: `$$ is the shell, so kill $$` holds words side by side, and `$$ $! $$` more dollars. */
const DOLLAR_PROSE_RE = /\$|[A-Za-z]{2}\s+[A-Za-z]{2}|^[^\p{L}\p{N}]*$/u;
/** Commands with their first argument, whose words are part of the formula: `\text{for all }`. */
const TEX_GROUP_RE = /\\(?:[A-Za-z]+\*?(?:\s*\{[^{}]*\})?|[^A-Za-z])/g;
/** Words that join sentences and never stand bare in a formula, and a last word before a colon. */
const SENTENCE_RE = /\$|(?<!\S)(?:the|is|are|we|where|which|and|so|then|that|this|of|for|with|gives?|yields?|hence|thus|if|let|be|by|has|have|can)(?=[\s.,;:]|$)|[A-Za-z]{2}:\s*$/i;

/**
 * Whether `tex` is the text between two formulas. When the `$$` that opens the
 * first of them is cut off, its closing `$$` looks like the start of a formula.
 * `close` is the line of the `$$` after `tex`, if that stands alone as well.
 */
function isBetweenFormulas({ lines, fences }: Source, tex: string, close: number | undefined): boolean {
  const bare = (text: string): string => text.replace(TEX_GROUP_RE, "\u00b7");
  if (SENTENCE_RE.test(bare(tex)) || (DOLLAR_PROSE_RE.test(tex) && !TEX_SIGN_RE.test(tex))) return true;
  if (close === undefined || !/[A-Za-z]{3}/.test(bare(tex))) return false;
  // A word of its own is not much of a formula. In `rate = 2` it can be the name of
  // something, unless the next `$$` turns out to open a formula and not to end one.
  if (/^\s*[A-Za-z]{4,}[.,;]?\s*$/.test(tex)) return true;
  let end = close + 1;
  while (end < lines.length && !lines[end]!.includes("$$") && !fences.has(end)) end++;
  const next = lines.slice(close + 1, end).join("\n");
  return lines[end]?.trim() === "$$" && TEX_SIGN_RE.test(next) && !/[A-Za-z]{2}/.test(bare(next));
}

/**
 * What an inline formula has to contain. `\( … \)` also groups in `find` and in
 * regular expressions, where `\bfoo` or `\nbar` would pass for commands.
 */
const TEX_COMMAND_RE = new RegExp(`\\\\(?:${[
  "alpha|beta|[gG]amma|[dD]elta|(?:var)?epsilon|zeta|eta|(?:var)?[tT]heta|iota|kappa|[lL]ambda|mu|nu|[xX]i|(?:var)?[pP]i|(?:var)?rho",
  "(?:var)?[sS]igma|tau|[uU]psilon|(?:var)?[pP]hi|chi|[pP]si|[oO]mega|ell|hbar|imath|jmath|nabla|partial|infty|aleph|emptyset|varnothing",
  "math(?:bb|bf|cal|frak|it|normal|rm|scr|sf|tt|op|bin|rel|ord)|boldsymbol|bm|operatorname|text(?:bf|it|normal|rm|sf|tt)?|mbox",
  "[dt]?frac|[dt]?binom|sqrt|sum|prod|coprod|i{0,3}int|oint|big(?:cup|cap|vee|wedge|oplus|otimes)",
  "lim(?:inf|sup)?|max|min|sup|inf|arg(?:max|min)?|det|dim|exp|gcd|ker|ln|log|Pr|a?(?:sin|cos|tan)h?|arc(?:sin|cos|tan)|cot|sec|csc",
  "(?:wide)?(?:hat|tilde)|bar|d{0,3}dot|vec|over(?:line|brace|set|rightarrow)|under(?:line|brace|set)|stackrel|phantom|boxed",
  "[lg]eq?|[lg]eqslant|[ln]eq?|ll|gg|approx|sim(?:eq)?|cong|equiv|propto|asymp|doteq|prec(?:eq)?|succ(?:eq)?|models|vdash|perp|parallel|n?mid",
  "in|ni|notin|not|su[bp]set(?:eq)?|cup|cap|setminus|forall|n?exists|neg|land|lor|wedge|vee|top|bot|therefore|because",
  "to|gets|mapsto|implies|impliedby|iff|[lL]eft(?:right)?arrow|[rR]ightarrow|[lL]ong(?:left)?(?:right)?arrow|longmapsto|x(?:left|right)arrow|[ud]parrow",
  "cdots?|[lvd]?dots[cbmio]?|times|div|pm|mp|ast|star|circ|bullet|o(?:plus|minus|times|dot)|dagger|prime|angle|triangle|square",
  "left|right|middle|[bB]igg?[lrm]?|[lr](?:angle|floor|ceil|brace|brack|vert|Vert)|[vV]ert|begin|end|q?quad|pmod|bmod|mod",
].join("|")})(?![A-Za-z])`, "g");

/**
 * Recognises display math that stands on its own lines: `\[ … \]` or `$$ … $$`.
 * Everything else that merely contains a delimiter stays ordinary text.
 */
function matchDisplayMath(source: Source, start: number): DisplayMath | undefined {
  const { lines, fences } = source;
  // Alone on its line, `\[` may also stand deeper, as it does in a nested list.
  const opening = /^(?: {0,3}(?=\\\[|\$\$)|\s+(?=\\\[\s*$))(..)/.exec(lines[start]!);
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
      if (plain.includes("\\[") || fences.has(i) || /^ {0,3}(?:`{3}|~{3}|#{1,6}\s)/.test(text)) return undefined;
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
    if (!tex || tex.includes("://") || (!opensAlone && LINK_RE.test(tex))) return undefined;
    if (closer === "$$" && isBetweenFormulas(source, tex, opensAlone && lines[i]!.trim() === closer ? i : undefined)) return undefined;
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
function startsBlock({ lines, fences }: Source, at: number): boolean {
  return fences.has(at) || /^ {0,3}#{1,6}\s/.test(lines[at]!) || startsTable(lines, at);
}

/** Whether the line at `at` starts another block, although it has a `|` like the table rows above it. */
function endsTable(source: Source, at: number, columns: number): boolean {
  const line = source.lines[at]!;
  // None of these starts with a bar, as most rows do.
  if (/^\s*\|/.test(line)) return false;
  return source.fences.has(at) || HEADING_RE.test(line) || /^ {0,3}>/.test(line) || matchDisplayMath(source, at) !== undefined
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
function scanTextRun(source: Source, start: number): TextRun {
  const { lines } = source;
  let end = start;
  let firstDrawn = -1;
  let lastDrawn = -1;
  let hasShape = false;
  let hasColumns = false;
  let dollarsOpen = false;
  for (; end < lines.length && lines[end]!.trim() !== ""; end++) {
    if (end > start && (startsBlock(source, end) || (!dollarsOpen && matchDisplayMath(source, end)))) break;
    const text = lines[end]!.replace(/`[^`]*`/g, "");
    // `so we get $$` opens math mid-line. The `$$` that closes it further down
    // must not be read as an opener, or the prose after it would become math.
    // One alone on its line that opened nothing closes math that began above this text.
    const dollars = text.replace(/\\[\\$]/g, "").match(/\$\$/g)?.length ?? 0;
    if (dollars % 2 === 1 && (dollarsOpen || text.trim() !== "$$")) dollarsOpen = !dollarsOpen;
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
function drawingEnd(source: Source, firstEnd: number): number {
  const { lines } = source;
  let end = firstEnd;
  while (end + 1 < lines.length && lines[end]!.trim() === "" && lines[end + 1]!.trim() !== "") {
    if (startsBlock(source, end + 1) || matchDisplayMath(source, end + 1)) break;
    const next = scanTextRun(source, end + 1);
    if (!next.drawing) break;
    end = next.end;
  }
  return end;
}

// --- Rows of a terminal ------------------------------------------------------

/** Programs may leave this many columns free at the right before they wrap. */
const WRAP_SLACK = 8;

/** The width that `lines` were wrapped at: that of the longest one, unless all of them are short. */
function wrapWidth(lines: readonly string[], columns: number): number {
  return lines.reduce((most, { length }) => (length <= columns ? Math.max(most, length) : most), columns / 2);
}

/** Whether `row` was ended on purpose: the first word of the next one would still have fitted. */
function endsEarly(row: string, next: string, width: number): boolean {
  return row.length + 1 + next.trimStart().search(/\s|$/) <= width - WRAP_SLACK;
}

/** Undoes the wrapping and keeps the row breaks that were made on purpose. */
function joinRows(rows: readonly string[], width: number): string {
  return rows.reduce((text, row, at) => `${text}${endsEarly(rows[at - 1]!, row, width) ? "\n" : " "}${row}`);
}

/** Whether rows only read right one under the other, like the `a`, `─` and `b` of a fraction. */
function isLaidOut(rows: readonly string[], width: number): boolean {
  if (rows.length < 2) return false;
  // A fraction bar, or a piece of a tall bracket. Prose has neither.
  if (rows.some((row) => /\u2500{2}|[\u239b-\u23ad]/.test(row))) return true;
  const margin = rows.reduce((least, row) => Math.min(least, row.search(/\S/)), Infinity);
  return rows.some((row, at) => at > 0 && endsEarly(rows[at - 1]!, row, width))
    && rows.some((row) => row.search(/\S/) > margin || /\S {2,}\S|(?:^|\s)\u2500(?:\s|$)/.test(row));
}

// --- Block elements ----------------------------------------------------------

type BlockMarks = Readonly<{ bullet: RegExp; number: RegExp; endsText: RegExp }>;

/** The marks of list items, and all marks that end a paragraph without a blank line. */
const FILE_MARKS: BlockMarks = {
  bullet: /^ {0,3}[-*+]\s+/,
  number: /^ {0,3}\d+[.)]\s+/,
  endsText: /^ {0,3}(?:>\s?|[-*+]\s|\d+[.)]\s|([-*_])(?:\s*\1){2,}\s*$)/,
};
/** A nested list stands deeper than this renderer allows in a file. A `+ b` that deep inside other rows belongs to a formula. */
const TERMINAL_MARKS: BlockMarks = {
  bullet: /^\s*[-*+•]\s+/,
  number: /^\s*\d+[.)]\s+/,
  endsText: /^(?:\s*•\s| {0,3}(?:>\s?|[-*+]\s|\d+[.)]\s|([-*_])(?:\s*\1){2,}\s*$))/,
};

/** Text whose rows were joined, with one character between them. `line` is that of the first row. */
type Flow = Readonly<{ text: string; rows: readonly string[]; line: number }>;

/** A block on the lines `start` up to `end`. */
type Block = Readonly<{ start: number; end: number } & (
  | { kind: "fence"; fence: Fence }
  | { kind: "rule" }
  | { kind: "heading"; level: number; flow: Flow }
  | { kind: "math"; tex: string }
  | { kind: "drawing"; label: "Diagram" | "Text" }
  | { kind: "quote"; quoted: string }
  | { kind: "table"; columns: number }
  | { kind: "list"; isBulleted: boolean; first: number; items: ReadonlyArray<Readonly<{ end: number; flow: Flow }>> }
  | { kind: "paragraph"; flow: Flow }
)>;

/**
 * Splits text into its blocks. The renderer draws them, and `findFormulas` looks
 * through them, so both always agree on what is a formula and what is code.
 * `terminal` is described at `MarkdownRenderOptions`.
 */
function* scanBlocks(text: string, terminal: number | undefined): Generator<Block, void, void> {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const fences = findFences(lines, terminal !== undefined);
  const source: Source = { lines, fences };
  const marks = terminal === undefined ? FILE_MARKS : TERMINAL_MARKS;
  const width = terminal === undefined ? 0 : wrapWidth(lines, terminal);
  const flow = (line: number, rows: readonly string[]): Flow =>
    ({ line, rows, text: terminal === undefined ? rows.join(" ") : joinRows(rows, width) });
  let i = 0;
  /** End of the run of plain text that `i` is in; stale once `i` reaches it. */
  let textEnd = 0;
  /** The first line at or after `from` that no longer belongs to the paragraph at `i`. */
  const paragraphEnd = (from: number): number => {
    let end = from;
    while (end < textEnd && !marks.endsText.test(lines[end]!)) end++;
    return end;
  };

  // Four spaces are code in a file, and the depth of a list in a terminal.
  if (terminal !== undefined) {
    for (let at = 0; at < lines.length; at = fences.get(at)?.end ?? at + 1) {
      const line = lines[at]!;
      if (!/^ {4,}(?:\\\[|\$\$)/.test(line)) continue;
      lines[at] = line.trimStart();
      if (!matchDisplayMath(source, at)) lines[at] = line;
    }
  }

  while (i < lines.length) {
    const line = lines[i]!;
    const start = i;
    if (line.trim() === "") {
      i++;
      continue;
    }

    // Fenced code block (``` or ~~~)
    const fence = fences.get(i);
    if (fence) {
      i = fence.end;
      yield { kind: "fence", start, end: i, fence };
      continue;
    }

    // Horizontal rule
    if (/^ {0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line)) {
      i++;
      yield { kind: "rule", start, end: i };
      continue;
    }

    // ATX Heading (# .. ######)
    const heading = HEADING_RE.exec(line);
    if (heading) {
      i++;
      yield { kind: "heading", start, end: i, level: heading[1]!.length, flow: flow(start, [trimClosingMarks(heading[2]!)]) };
      continue;
    }

    // Display math, or a drawing outside a fence
    if (i >= textEnd) {
      const math = matchDisplayMath(source, i);
      if (math) {
        i = math.end;
        yield { kind: "math", start, end: i, tex: math.tex };
        continue;
      }
    }
    const isTable = startsTable(lines, i);
    if (i >= textEnd && !isTable) {
      const run = scanTextRun(source, i);
      textEnd = run.end;
      const mayBeLaidOut = terminal !== undefined && !run.drawing && !marks.bullet.test(line) && !marks.number.test(line);
      const rowsEnd = mayBeLaidOut ? paragraphEnd(i) : i;
      const laidOut = isLaidOut(lines.slice(i, rowsEnd), width);
      if (run.drawing || laidOut) {
        i = laidOut ? rowsEnd : drawingEnd(source, run.end);
        yield { kind: "drawing", start, end: i, label: laidOut ? "Text" : "Diagram" };
        continue;
      }
    }

    // Blockquote
    if (/^ {0,3}>\s?/.test(line)) {
      const quoted: string[] = [];
      while (i < lines.length && /^ {0,3}>\s?/.test(lines[i]!)) quoted.push(lines[i++]!.replace(/^ {0,3}>\s?/, ""));
      yield { kind: "quote", start, end: i, quoted: quoted.join("\n") };
      continue;
    }

    // Pipe table (header + separator row)
    if (isTable) {
      const columns = splitTableRow(line).length;
      i += 2;
      while (i < lines.length && lines[i]!.trim() !== "" && lines[i]!.includes("|") && !endsTable(source, i, columns)) i++;
      textEnd = i;
      yield { kind: "table", start, end: i, columns };
      continue;
    }

    // List
    const marker = marks.bullet.test(line) ? marks.bullet : marks.number;
    if (marker.test(line)) {
      const items: Array<Readonly<{ end: number; flow: Flow }>> = [];
      while (i < lines.length && marker.test(lines[i]!)) {
        const first = i;
        const rows = [lines[i++]!.replace(marker, "")];
        // In a terminal, the rest of a long item hangs below its first word.
        while (terminal !== undefined && i < textEnd && /^ {2}/.test(lines[i]!) && !marks.bullet.test(lines[i]!) && !marks.number.test(lines[i]!)) {
          rows.push(lines[i++]!.trimStart());
        }
        items.push({ end: i, flow: flow(first, rows) });
      }
      yield { kind: "list", start, end: i, isBulleted: marker === marks.bullet, first: parseInt(line, 10), items };
      continue;
    }

    // Paragraph (coalesce contiguous plain lines)
    i = paragraphEnd(i + 1);
    yield { kind: "paragraph", start, end: i, flow: flow(start, lines.slice(start, i)) };
  }
}

/** Tells the line of a position in `rows` joined to one text. Positions must be asked for in order. */
function lineFinder({ rows, line }: Flow): (at: number) => number {
  let row = 0;
  let rowEnd = rows[0]!.length;
  return (at) => {
    while (at > rowEnd && row + 1 < rows.length) rowEnd += rows[++row]!.length + 1;
    return line + row;
  };
}

/** The lines of a formula, counted from 0. */
export type FormulaLines = Readonly<{ first: number; last: number }>;

/**
 * The lines of the formulas in text from a terminal `columns` wide, from top to
 * bottom: those that `renderSafeMarkdown` would draw. It creates no elements, so
 * it can run while output streams in.
 */
export function findFormulas(text: string, columns: number): FormulaLines[] {
  const found: FormulaLines[] = [];
  const lines = text.split("\n");
  const search = (flow: Flow): void => {
    if (!flow.text.includes("\\(")) return;
    const lineOf = lineFinder(flow);
    for (const [start, end] of inlineSpans(flow.text, true)) {
      if (flow.text.startsWith("\\(", start)) found.push({ first: lineOf(start), last: lineOf(end - 1) });
    }
  };
  for (const block of scanBlocks(text, columns)) {
    if (block.kind === "math") {
      found.push({ first: block.start, last: block.end - 1 });
    } else if (block.kind === "quote") {
      for (const { first, last } of findFormulas(block.quoted, columns)) found.push({ first: block.start + first, last: block.start + last });
    } else if (block.kind === "table") {
      for (let line = block.start; line < block.end; line++) {
        if (!lines[line]!.includes("\\(")) continue;
        for (const cell of splitTableRow(lines[line]!)) search({ text: cell, rows: [cell], line });
      }
    } else if (block.kind === "list") {
      for (const { flow } of block.items) search(flow);
    } else if (block.kind === "heading" || block.kind === "paragraph") {
      search(block.flow);
    }
  }
  return found;
}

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
function createMathBlock(doc: Document, tex: string, source: string, inline = false): HTMLElement {
  const block = doc.createElement(inline ? "span" : "div");
  block.className = "persea-md-math";
  block.setAttribute("data-math", tex);
  if (inline) block.setAttribute("data-math-inline", "true");
  const pre = doc.createElement(inline ? "span" : "pre");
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
  const mark = (el: HTMLElement, start: number, end: number): void => markSourceLines(el, lineOffset + start + 1, lineOffset + end);
  const inline = (parent: HTMLElement, flow: Flow): void => {
    const lineOf = lineFinder(flow);
    appendInline(parent, flow.text, doc, opts.onRelativeLink, opts.resolveImageSrc, opts.terminal === undefined ? undefined
      : (formula, start, end) => mark(formula, lineOf(start), lineOf(end - 1) + 1));
  };

  for (const block of scanBlocks(source, opts.terminal)) {
    const { start, end } = block;
    switch (block.kind) {
      case "fence": {
        const { indent, info, isClosed } = block.fence;
        const langHint = info.split(/\s+/)[0] ?? "";
        // A fence inside a list is indented with its code, and that indent is not
        // code: copied Python would not run with it.
        const margin = new RegExp(`^(?:${indent}| {0,${indent.length}})`);
        const codeLines = lines.slice(start + 1, isClosed ? end - 1 : end).map((line) => line.replace(margin, ""));
        const pre = doc.createElement("pre");
        pre.className = "persea-md-pre";
        const isMermaid = langHint.toLowerCase() === "mermaid";
        if (isMermaid) pre.dataset.fence = "mermaid";
        mark(pre, start, end);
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
        break;
      }
      case "rule": {
        const hr = doc.createElement("hr");
        mark(hr, start, end);
        frag.append(hr);
        break;
      }
      case "heading": {
        const h = doc.createElement(`h${block.level}` as "h1" | "h2" | "h3" | "h4" | "h5" | "h6");
        mark(h, start, end);
        inline(h, block.flow);
        frag.append(h);
        break;
      }
      case "math": {
        const math = createMathBlock(doc, block.tex, lines.slice(start, end).join("\n"));
        mark(math, start, end);
        frag.append(math);
        break;
      }
      case "drawing": {
        const text = lines.slice(start, end).join("\n");
        const pre = doc.createElement("pre");
        pre.className = "persea-md-pre";
        mark(pre, start, end);
        const code = doc.createElement("code");
        appendDrawing(code, text, doc);
        pre.append(code);
        frag.append(createCodeCard(doc, pre, block.label, text));
        break;
      }
      case "quote": {
        const bq = doc.createElement("blockquote");
        mark(bq, start, end);
        bq.append(renderSafeMarkdown(block.quoted, { ...opts, lineOffset: lineOffset + start }));
        frag.append(bq);
        break;
      }
      case "table": {
        const table = doc.createElement("table");
        table.className = "persea-md-table";
        const row = (line: number, tag: "th" | "td"): HTMLElement => {
          const tr = doc.createElement("tr");
          mark(tr, line, line + 1);
          for (const text of splitTableRow(lines[line]!)) {
            const cell = doc.createElement(tag);
            inline(cell, { text, rows: [text], line });
            tr.append(cell);
          }
          return tr;
        };
        const thead = doc.createElement("thead");
        thead.append(row(start, "th"));
        const tbody = doc.createElement("tbody");
        for (let line = start + 2; line < end; line++) tbody.append(row(line, "td"));
        table.append(thead, tbody);
        frag.append(table);
        break;
      }
      case "list": {
        const list = doc.createElement(block.isBulleted ? "ul" : "ol");
        // A formula or a blank line between two items ends the list, so the next one goes on counting.
        if (!block.isBulleted && block.first !== 1) list.setAttribute("start", String(block.first));
        for (const item of block.items) {
          const li = doc.createElement("li");
          mark(li, item.flow.line, item.end);
          inline(li, item.flow);
          list.append(li);
        }
        frag.append(list);
        break;
      }
      case "paragraph": {
        const p = doc.createElement("p");
        mark(p, start, end);
        inline(p, block.flow);
        frag.append(p);
        break;
      }
    }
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
 * text, and of every `\( … \)` formula if `withMath`. One pass over the text: a
 * single regular expression would search the rest of it again at each `[` that
 * starts no link, and stall on long lines.
 */
function inlineSpans(text: string, withMath: boolean): Array<readonly [number, number]> {
  const nextTick = forwardFinder(text, /[`\n]/g);
  const nextOpen = forwardFinder(text, /\[/g);
  const nextBracket = forwardFinder(text, /\]/g);
  const nextURLEnd = forwardFinder(text, /[)\s]/g);
  const nextStar = forwardFinder(text, /[*\n]/g);
  const nextUnderscore = forwardFinder(text, /[_\n]/g);
  const nextMathEnd = forwardFinder(text, /(?<!\\)\\\)/g);
  const nextDisplayEnd = forwardFinder(text, /(?<!\\)\\\]/g);
  const nextDollars = forwardFinder(text, /\$\$/g);
  const nextFormula = forwardFinder(text, /(?<!\\)\\[([]|\$\$/g);
  const nextCommand = forwardFinder(text, TEX_COMMAND_RE);
  const nextNoMath = forwardFinder(text, /[`$"]|(?<!\\)\\\(/g);

  let formulaEnd = 0;
  /** Whether `at` is between two delimiters of math. Like the finders, it must not go back. */
  const isInFormula = (at: number): boolean => {
    for (let open = nextFormula(formulaEnd); open < at; open = nextFormula(formulaEnd)) {
      const close = (text[open] === "$" ? nextDollars : text[open + 1] === "[" ? nextDisplayEnd : nextMathEnd)(open + 2);
      formulaEnd = close < text.length ? close + 2 : open + 2;
    }
    return at < formulaEnd;
  };

  /** Where `](url)` ends after a label from `from` on, or 0. */
  const linkEnd = (from: number, minLabel: number): number => {
    const label = nextBracket(from);
    if (label < from + minLabel || text[label + 1] !== "(") return 0;
    const url = nextURLEnd(label + 2);
    return url > label + 2 && text[url] === ")" ? url + 1 : 0;
  };
  const spanEnd = (at: number): number => {
    const mark = text[at]!;
    if (mark === "\\") {
      if (text[at + 1] !== "(" || text[at - 1] === "\\") return 0;
      const end = nextMathEnd(at + 2);
      return end < text.length && nextCommand(at + 2) < end && nextNoMath(at + 2) > end ? end + 2 : 0;
    }
    if (mark === "!") return text[at + 1] === "[" ? linkEnd(at + 2, 0) : 0;
    if (mark === "[") {
      const end = linkEnd(at + 1, 1);
      if (end === 0 || at === 0) return end;
      // `\[` opens no link around another bracket, and in a formula `E[n](x)` is no link at all.
      if (text[at - 1] === "\\") return nextOpen(at + 1) < nextBracket(at + 1) ? 0 : end;
      return /[\w}]/.test(text[at - 1]!) && isInFormula(at) ? 0 : end;
    }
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
  const marks = withMath ? /[`![*_\\]/g : /[`![*_]/g;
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
  /** Called with every inline formula and its place in `text`. Without it there are none. */
  onFormula?: (formula: HTMLElement, start: number, end: number) => void,
): void {
  let last = 0;
  for (const [start, end] of inlineSpans(text, onFormula !== undefined)) {
    if (start > last) {
      parent.append(doc.createTextNode(text.slice(last, start)));
    }
    const token = text.slice(start, end);
    if (token.startsWith("\\(")) {
      const formula = createMathBlock(doc, token.slice(2, -2).trim(), token, true);
      onFormula?.(formula, start, end);
      parent.append(formula);
    } else if (token.startsWith("`") && token.endsWith("`")) {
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
