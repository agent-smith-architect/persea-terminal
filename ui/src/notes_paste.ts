import { parseFragment, type DefaultTreeAdapterTypes } from "parse5";
import { parseSafeHttpUrl } from "./terminal_links";

const MAX_HTML_INPUT_BYTES = 512 * 1024;
const MAX_TREE_DEPTH = 48;
const MAX_VISITED_NODES = 25_000;

type AnyNode = DefaultTreeAdapterTypes.Node;
type ElementNode = DefaultTreeAdapterTypes.Element;
type TextNode = DefaultTreeAdapterTypes.TextNode;
type ParentNode = DefaultTreeAdapterTypes.ParentNode;

// Strip CSI, OSC, DCS/PM/APC, and 2-byte ESC terminal sequences cleanly.
// eslint-disable-next-line no-control-regex
const ANSI_SEQUENCE_RE = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[PX^_][^\x1b]*\x1b\\|[@-Z\\-_])/g;

export function stripAnsiEscapes(raw: string): string {
  return raw.replace(ANSI_SEQUENCE_RE, "");
}

/**
 * Returns a Markdown fenced code block whose backtick run is guaranteed longer
 * than any backtick run inside `body`, preventing fence breakage when pasting
 * Markdown snippets containing ``` blocks.
 */
export function safeBlockFence(body: string, lang = ""): string {
  const cleaned = stripAnsiEscapes(body).replace(/\r\n?/g, "\n").replace(/\n+$/, "");
  let maxRun = 0;
  for (const m of cleaned.matchAll(/`+/g)) {
    if (m[0].length > maxRun) maxRun = m[0].length;
  }
  const fence = "`".repeat(Math.max(3, maxRun + 1));
  const safeLang = /^[A-Za-z0-9_+#.-]{1,32}$/.test(lang) ? lang : "";
  return `${fence}${safeLang}\n${cleaned}\n${fence}`;
}

/**
 * Returns a Markdown inline code span whose delimiter length strictly exceeds
 * any backtick run inside `text`, with space padding if `text` starts or ends
 * with a backtick or space.
 */
export function safeInlineCode(text: string): string {
  const cleaned = stripAnsiEscapes(text).replace(/\r?\n/g, " ");
  let maxRun = 0;
  for (const m of cleaned.matchAll(/`+/g)) {
    if (m[0].length > maxRun) maxRun = m[0].length;
  }
  const delim = "`".repeat(maxRun + 1);
  const pad = cleaned.startsWith("`") || cleaned.endsWith("`") || (cleaned.startsWith(" ") && cleaned.endsWith(" ") && cleaned.trim().length > 0);
  return pad ? `${delim} ${cleaned} ${delim}` : `${delim}${cleaned}${delim}`;
}

function isElement(node: AnyNode): node is ElementNode {
  return "tagName" in node;
}

function isText(node: AnyNode): node is TextNode {
  return node.nodeName === "#text";
}

function getAttr(el: ElementNode, name: string): string | undefined {
  const target = name.toLowerCase();
  for (const attr of el.attrs) {
    if (attr.name.toLowerCase() === target) return attr.value;
  }
  return undefined;
}

function parseStyleMap(raw: string | undefined): Map<string, string> {
  const map = new Map<string, string>();
  if (!raw) return map;
  for (const decl of raw.split(";")) {
    const idx = decl.indexOf(":");
    if (idx <= 0) continue;
    const k = decl.slice(0, idx).trim().toLowerCase();
    const v = decl.slice(idx + 1).trim().toLowerCase();
    if (k && v) map.set(k, v);
  }
  return map;
}

const SKIP_TAGS = new Set([
  "script", "style", "noscript", "template", "svg", "math",
  "iframe", "object", "embed", "head", "meta", "link", "title", "button",
]);

function extractCodeLanguage(el: ElementNode): string {
  const check = (value: string | undefined): string => {
    if (!value) return "";
    const langMatch = /(?:^|\s)(?:language-|lang-|highlight-source-)([A-Za-z0-9_+#.-]{1,32})/.exec(value);
    return langMatch?.[1] ?? "";
  };
  const fromEl = check(getAttr(el, "class")) || (getAttr(el, "data-lang") ?? "");
  if (fromEl) return fromEl;
  for (const child of el.childNodes) {
    if (isElement(child) && child.tagName === "code") {
      const fromCode = check(getAttr(child, "class"));
      if (fromCode) return fromCode;
    }
  }
  return "";
}

function isMonospacePreLikeDiv(el: ElementNode): boolean {
  const style = parseStyleMap(getAttr(el, "style"));
  const ws = style.get("white-space") ?? "";
  const ff = style.get("font-family") ?? "";
  if (ws === "pre" || ws === "pre-wrap") return true;
  if (ff && /(?:monospace|consolas|menlo|monaco|jetbrains|fira\s*code|courier|sf\s*mono|cascadia)/i.test(ff)) {
    // VS Code copies code as a root <div style="...font-family: ...; white-space: pre;">
    // with child <div> lines.
    return el.childNodes.some((c) => isElement(c) && (c.tagName === "div" || c.tagName === "br" || c.tagName === "span"));
  }
  return false;
}

function isGoogleDocsWrapperB(el: ElementNode): boolean {
  if (el.tagName !== "b") return false;
  const id = getAttr(el, "id") ?? "";
  if (id.startsWith("docs-internal-guid-")) return true;
  const style = parseStyleMap(getAttr(el, "style"));
  const weight = style.get("font-weight") ?? "";
  return weight === "normal" || weight === "400";
}

function styleIsBold(style: Map<string, string>): boolean {
  const w = style.get("font-weight") ?? "";
  if (!w) return false;
  if (w === "bold" || w === "bolder") return true;
  const num = Number.parseInt(w, 10);
  return Number.isFinite(num) && num >= 600;
}

function styleIsItalic(style: Map<string, string>): boolean {
  const s = style.get("font-style") ?? "";
  return s === "italic" || s === "oblique";
}

function styleIsStrike(style: Map<string, string>): boolean {
  const d = style.get("text-decoration") ?? style.get("text-decoration-line") ?? "";
  return d.includes("line-through");
}

function styleIsMonospace(style: Map<string, string>): boolean {
  const ff = style.get("font-family") ?? "";
  return /(?:monospace|consolas|menlo|monaco|jetbrains|fira\s*code|courier|sf\s*mono|cascadia)/i.test(ff);
}

class TraversalBudgetExceeded extends Error {}

interface WalkState {
  nodes: number;
  structured: boolean;
}

function collectRawText(node: AnyNode, state: WalkState, depth: number, preserveLineBreaks = false): string {
  if (depth > MAX_TREE_DEPTH || ++state.nodes > MAX_VISITED_NODES) {
    throw new TraversalBudgetExceeded();
  }
  if (isText(node)) return node.value;
  if (!isElement(node)) return "";
  if (SKIP_TAGS.has(node.tagName)) return "";
  if (node.tagName === "br") return "\n";
  const parts: string[] = [];
  for (let i = 0; i < node.childNodes.length; i++) {
    const child = node.childNodes[i]!;
    parts.push(collectRawText(child, state, depth + 1, preserveLineBreaks));
    if (preserveLineBreaks && isElement(child) && child.tagName === "div" && i + 1 < node.childNodes.length) {
      parts.push("\n");
    }
  }
  return parts.join("");
}

function collapseInlineSpaces(text: string): string {
  return text.replace(/[\t\r\n]+/g, " ").replace(/ {2,}/g, " ");
}

function renderInlineChildren(parent: ParentNode, state: WalkState, depth: number): string {
  const parts: string[] = [];
  for (const child of parent.childNodes) {
    parts.push(renderInlineNode(child, state, depth + 1));
  }
  return parts.join("");
}

function wrapInline(text: string, marker: string): string {
  if (!text.trim()) return text;
  const lead = /^\s*/.exec(text)?.[0] ?? "";
  const trail = /\s*$/.exec(text)?.[0] ?? "";
  const core = text.slice(lead.length, text.length - trail.length);
  if (!core) return text;
  return `${lead}${marker}${core}${marker}${trail}`;
}

function renderInlineNode(node: AnyNode, state: WalkState, depth: number): string {
  if (depth > MAX_TREE_DEPTH || ++state.nodes > MAX_VISITED_NODES) {
    throw new TraversalBudgetExceeded();
  }
  if (isText(node)) {
    return collapseInlineSpaces(stripAnsiEscapes(node.value));
  }
  if (!isElement(node)) return "";
  const tag = node.tagName;
  if (SKIP_TAGS.has(tag)) return "";
  if (tag === "br") return "\n";
  if (tag === "img") {
    const alt = (getAttr(node, "alt") ?? "").trim();
    return alt;
  }
  if (tag === "input") {
    if ((getAttr(node, "type") ?? "").toLowerCase() === "checkbox") {
      const checked = getAttr(node, "checked") !== undefined;
      state.structured = true;
      return checked ? "[x] " : "[ ] ";
    }
    return "";
  }
  if (tag === "code" || tag === "kbd" || tag === "samp" || getAttr(node, "data-stringify-type") === "code") {
    const raw = collectRawText(node, state, depth + 1);
    if (!raw) return "";
    state.structured = true;
    return safeInlineCode(raw);
  }
  if (tag === "a") {
    const label = renderInlineChildren(node, state, depth).trim();
    const rawHref = getAttr(node, "href") ?? "";
    const safeUrl = parseSafeHttpUrl(rawHref);
    if (!safeUrl) return label;
    state.structured = true;
    if (!label || label === safeUrl) return safeUrl;
    const escapedLabel = label.replace(/\[/g, "\\[").replace(/\]/g, "\\]");
    return `[${escapedLabel}](${safeUrl})`;
  }
  if (tag === "strong" || (tag === "b" && !isGoogleDocsWrapperB(node))) {
    const inner = renderInlineChildren(node, state, depth);
    if (!inner.trim()) return inner;
    state.structured = true;
    return wrapInline(inner, "**");
  }
  if (tag === "em" || tag === "i") {
    const inner = renderInlineChildren(node, state, depth);
    if (!inner.trim()) return inner;
    state.structured = true;
    return wrapInline(inner, "*");
  }
  if (tag === "del" || tag === "s" || tag === "strike") {
    const inner = renderInlineChildren(node, state, depth);
    if (!inner.trim()) return inner;
    state.structured = true;
    return wrapInline(inner, "~~");
  }
  if (tag === "span") {
    const style = parseStyleMap(getAttr(node, "style"));
    if (styleIsMonospace(style) && !node.childNodes.some((c) => isElement(c))) {
      const raw = collectRawText(node, state, depth + 1);
      if (raw.trim()) {
        state.structured = true;
        return safeInlineCode(raw);
      }
    }
    let inner = renderInlineChildren(node, state, depth);
    if (!inner.trim()) return inner;
    if (styleIsStrike(style)) {
      state.structured = true;
      inner = wrapInline(inner, "~~");
    }
    if (styleIsItalic(style)) {
      state.structured = true;
      inner = wrapInline(inner, "*");
    }
    if (styleIsBold(style)) {
      state.structured = true;
      inner = wrapInline(inner, "**");
    }
    return inner;
  }
  return renderInlineChildren(node, state, depth);
}

function renderList(el: ElementNode, state: WalkState, depth: number, indent: number): string {
  state.structured = true;
  const ordered = el.tagName === "ol";
  const startAttr = Number.parseInt(getAttr(el, "start") ?? "1", 10);
  let num = Number.isFinite(startAttr) && startAttr > 0 ? startAttr : 1;
  const lines: string[] = [];
  const prefixPad = "  ".repeat(indent);

  for (const child of el.childNodes) {
    if (!isElement(child) || child.tagName !== "li") continue;
    const inlineParts: string[] = [];
    const nestedLists: string[] = [];
    for (const liChild of child.childNodes) {
      if (isElement(liChild) && (liChild.tagName === "ul" || liChild.tagName === "ol")) {
        const rendered = renderList(liChild, state, depth + 1, indent + 1);
        if (rendered) nestedLists.push(rendered);
      } else if (isElement(liChild) && liChild.tagName === "p") {
        const text = renderInlineChildren(liChild, state, depth + 1).trim();
        if (text) inlineParts.push(text);
      } else if (isElement(liChild) && liChild.tagName === "pre") {
        const code = collectRawText(liChild, state, depth + 1);
        nestedLists.push(safeBlockFence(code, extractCodeLanguage(liChild)));
      } else {
        inlineParts.push(renderInlineNode(liChild, state, depth + 1));
      }
    }
    const bullet = ordered ? `${num}. ` : "- ";
    num += 1;
    const itemText = inlineParts
      .join("")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/^(\[[ x]\])[ \t]+/, "$1 ")
      .trim();
    if (itemText) {
      lines.push(`${prefixPad}${bullet}${itemText}`);
    } else if (nestedLists.length > 0) {
      lines.push(`${prefixPad}${bullet}`);
    }
    for (const nested of nestedLists) {
      lines.push(nested);
    }
  }
  return lines.join("\n");
}

function renderTable(table: ElementNode, state: WalkState, depth: number): string {
  const rows: string[][] = [];
  const collectRows = (parent: ParentNode, d: number): void => {
    if (d > MAX_TREE_DEPTH || ++state.nodes > MAX_VISITED_NODES) {
      throw new TraversalBudgetExceeded();
    }
    for (const child of parent.childNodes) {
      if (!isElement(child)) continue;
      if (child.tagName === "tr") {
        const cells: string[] = [];
        for (const cell of child.childNodes) {
          if (isElement(cell) && (cell.tagName === "th" || cell.tagName === "td")) {
            const text = renderInlineChildren(cell, state, d + 1)
              .replace(/\n+/g, " ")
              .replace(/\|/g, "\\|")
              .trim();
            cells.push(text);
          }
        }
        if (cells.length > 0) rows.push(cells);
      } else if (child.tagName === "thead" || child.tagName === "tbody" || child.tagName === "tfoot") {
        collectRows(child, d + 1);
      }
    }
  };
  collectRows(table, depth + 1);
  if (rows.length === 0) return "";
  state.structured = true;
  const colCount = Math.max(...rows.map((r) => r.length));
  const normalizeRow = (r: string[]): string => {
    const padded = [...r];
    while (padded.length < colCount) padded.push("");
    return `| ${padded.join(" | ")} |`;
  };
  const header = normalizeRow(rows[0]!);
  const sep = `| ${Array.from({ length: colCount }, () => "---").join(" | ")} |`;
  const body = rows.slice(1).map(normalizeRow);
  return [header, sep, ...body].join("\n");
}

const BLOCK_TAGS = new Set([
  "h1", "h2", "h3", "h4", "h5", "h6",
  "p", "div", "section", "article", "main", "header", "footer", "aside", "nav",
  "pre", "blockquote", "ul", "ol", "table", "hr",
]);

function hasBlockChild(el: ParentNode): boolean {
  return el.childNodes.some((c) => isElement(c) && (BLOCK_TAGS.has(c.tagName) || isGoogleDocsWrapperB(c)));
}

function renderBlocks(parent: ParentNode, state: WalkState, depth: number): string[] {
  if (depth > MAX_TREE_DEPTH || ++state.nodes > MAX_VISITED_NODES) {
    throw new TraversalBudgetExceeded();
  }
  const blocks: string[] = [];
  let inlineBuf: string[] = [];

  const flushInline = (): void => {
    const joined = inlineBuf.join("").replace(/[ \t]+\n/g, "\n").trim();
    inlineBuf = [];
    if (joined) blocks.push(joined);
  };

  for (const child of parent.childNodes) {
    if (isText(child)) {
      const t = collapseInlineSpaces(stripAnsiEscapes(child.value));
      if (t.trim() || inlineBuf.length > 0) inlineBuf.push(t);
      continue;
    }
    if (!isElement(child)) continue;
    const tag = child.tagName;
    if (SKIP_TAGS.has(tag)) continue;

    if (isGoogleDocsWrapperB(child)) {
      flushInline();
      blocks.push(...renderBlocks(child, state, depth + 1));
      continue;
    }

    if (tag === "pre") {
      flushInline();
      state.structured = true;
      const code = collectRawText(child, state, depth + 1);
      blocks.push(safeBlockFence(code, extractCodeLanguage(child)));
      continue;
    }

    if (tag === "div" && isMonospacePreLikeDiv(child)) {
      flushInline();
      state.structured = true;
      const code = collectRawText(child, state, depth + 1, true);
      blocks.push(safeBlockFence(code, extractCodeLanguage(child)));
      continue;
    }

    if (/^h[1-6]$/.test(tag)) {
      flushInline();
      const level = Number.parseInt(tag[1]!, 10);
      const text = renderInlineChildren(child, state, depth + 1).replace(/\n+/g, " ").trim();
      if (text) {
        state.structured = true;
        blocks.push(`${"#".repeat(level)} ${text}`);
      }
      continue;
    }

    if (tag === "hr") {
      flushInline();
      state.structured = true;
      blocks.push("---");
      continue;
    }

    if (tag === "blockquote") {
      flushInline();
      const inner = renderBlocks(child, state, depth + 1).join("\n\n");
      if (inner) {
        state.structured = true;
        blocks.push(inner.split("\n").map((line) => (line ? `> ${line}` : ">")).join("\n"));
      }
      continue;
    }

    if (tag === "ul" || tag === "ol") {
      flushInline();
      const rendered = renderList(child, state, depth + 1, 0);
      if (rendered) blocks.push(rendered);
      continue;
    }

    if (tag === "table") {
      flushInline();
      const rendered = renderTable(child, state, depth + 1);
      if (rendered) blocks.push(rendered);
      continue;
    }

    if (tag === "p" || tag === "div" || tag === "section" || tag === "article" || tag === "main" || tag === "header" || tag === "footer" || tag === "aside") {
      flushInline();
      if (hasBlockChild(child)) {
        blocks.push(...renderBlocks(child, state, depth + 1));
      } else {
        const text = renderInlineChildren(child, state, depth + 1).replace(/[ \t]+\n/g, "\n").trim();
        if (text) blocks.push(text);
      }
      continue;
    }

    inlineBuf.push(renderInlineNode(child, state, depth + 1));
  }

  flushInline();
  return blocks;
}

export type SmartPasteResult = Readonly<{
  text: string;
  usedHtml: boolean;
}>;

/**
 * Converts clipboard HTML + plain text into clean Markdown using `parse5.parseFragment`
 * (zero DOM instantiation, zero network fetches, hard size/depth/node limits).
 * Falls back to ANSI-stripped plain text when HTML is absent, oversized, malformed,
 * exceeds traversal bounds, or carries no semantic structure.
 */
export function convertClipboardToMarkdown(html: string, plain: string): SmartPasteResult {
  const safePlain = stripAnsiEscapes(plain).replace(/\r\n?/g, "\n");
  if (!html || !html.trim()) {
    return Object.freeze({ text: safePlain, usedHtml: false });
  }
  if (html.length > MAX_HTML_INPUT_BYTES) {
    return Object.freeze({ text: safePlain, usedHtml: false });
  }
  try {
    const frag = parseFragment(html);
    const state: WalkState = { nodes: 0, structured: false };
    const blocks = renderBlocks(frag, state, 0);
    const markdown = blocks.join("\n\n").replace(/\n{3,}/g, "\n\n").trim();
    if (!markdown) {
      return Object.freeze({ text: safePlain, usedHtml: false });
    }
    if (!state.structured && safePlain.trim()) {
      return Object.freeze({ text: safePlain, usedHtml: false });
    }
    return Object.freeze({ text: markdown, usedHtml: true });
  } catch {
    return Object.freeze({ text: safePlain, usedHtml: false });
  }
}

/**
 * Reports whether clipboard HTML represents a bare copied image (one `<img>`
 * element with no meaningful accompanying text or table/list markup), as
 * opposed to a spreadsheet/document clipboard entry (Excel/Word/Numbers) that
 * bundles a sidecar bitmap alongside structured text/tables.
 */
export function isSingleImageHtml(html: string): boolean {
  if (!html || !html.trim() || html.length > MAX_HTML_INPUT_BYTES) return false;
  try {
    const frag = parseFragment(html);
    let imgCount = 0;
    let hasTextOrOtherContent = false;
    let visited = 0;
    const walk = (node: AnyNode, depth: number): void => {
      if (hasTextOrOtherContent || visited > MAX_VISITED_NODES || depth > MAX_TREE_DEPTH) return;
      visited += 1;
      if (node.nodeName === "#text") {
        if (((node as TextNode).value ?? "").trim() !== "") {
          hasTextOrOtherContent = true;
        }
        return;
      }
      if (node.nodeName === "#comment") return;
      const tag = node.nodeName.toLowerCase();
      if (tag === "img") {
        imgCount += 1;
        return;
      }
      if (tag === "style" || tag === "script" || tag === "meta" || tag === "link" || tag === "title" || tag === "head") {
        return;
      }
      if (tag === "table" || tag === "tr" || tag === "td" || tag === "th" || tag === "ul" || tag === "ol" || tag === "pre") {
        hasTextOrOtherContent = true;
        return;
      }
      const children = (node as ParentNode).childNodes ?? [];
      for (const child of children) walk(child, depth + 1);
    };
    walk(frag, 0);
    return imgCount === 1 && !hasTextOrOtherContent;
  } catch {
    return false;
  }
}

/**
 * Inserts text into a `<textarea>` while preserving native Undo history when
 * supported (`document.execCommand("insertText")`), falling back cleanly to
 * `setRangeText` + synthetic `input` event.
 */
export function insertTextIntoTextarea(textarea: HTMLTextAreaElement, text: string): void {
  const doc = textarea.ownerDocument;
  textarea.focus({ preventScroll: true });
  let insertedViaExec = false;
  // Guard execCommand strictly on actual focus ownership so hidden/closed
  // textareas can NEVER type text into whatever else currently holds focus
  // (such as an xterm terminal textarea).
  if (doc.activeElement === textarea) {
    try {
      if (typeof doc.execCommand === "function") {
        insertedViaExec = doc.execCommand("insertText", false, text);
      }
    } catch {
      insertedViaExec = false;
    }
  }
  if (!insertedViaExec) {
    const start = textarea.selectionStart ?? textarea.value.length;
    const end = textarea.selectionEnd ?? textarea.value.length;
    textarea.setRangeText(text, start, end, "end");
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  }
}
