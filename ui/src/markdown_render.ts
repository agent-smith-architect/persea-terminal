import { parseSafeHttpUrl } from "./terminal_links";
import { detectSyntaxLanguage, renderHighlightedBlock } from "./syntax_highlight";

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

  while (i < lines.length) {
    const line = lines[i]!;
    if (line.trim() === "") {
      i++;
      continue;
    }

    // Fenced code block (``` or ~~~)
    const fenceMatch = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fenceMatch) {
      const startLine = lineOffset + i + 1;
      const fenceChar = fenceMatch[1]![0]!;
      const fenceLen = fenceMatch[1]!.length;
      const langHint = (fenceMatch[2] ?? "").trim().split(/\s+/)[0] ?? "";
      const codeLines: string[] = [];
      i++;
      while (i < lines.length) {
        const closeMatch = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(lines[i]!);
        if (closeMatch && closeMatch[1]![0] === fenceChar && closeMatch[1]!.length >= fenceLen) {
          i++;
          break;
        }
        codeLines.push(lines[i]!);
        i++;
      }
      const endLine = lineOffset + i;
      const pre = doc.createElement("pre");
      pre.className = "persea-md-pre";
      if (langHint.toLowerCase() === "mermaid") {
        pre.dataset.fence = "mermaid";
      }
      markSourceLines(pre, startLine, endLine);
      const code = doc.createElement("code");
      const joined = codeLines.join("\n");
      const lang = langHint ? detectSyntaxLanguage(langHint) : undefined;
      if (lang && codeLines.length <= 400 && joined.length <= 32_768) {
        renderHighlightedBlock(code, joined, lang, doc);
      } else {
        code.textContent = joined;
      }
      pre.append(code);
      frag.append(pre);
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
    const headingMatch = /^ {0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (headingMatch) {
      const level = headingMatch[1]!.length;
      const tag = `h${Math.min(6, Math.max(1, level))}` as "h1" | "h2" | "h3" | "h4" | "h5" | "h6";
      const h = doc.createElement(tag);
      markSourceLines(h, lineOffset + i + 1, lineOffset + i + 1);
      appendInline(h, headingMatch[2]!, doc, opts.onRelativeLink, opts.resolveImageSrc);
      frag.append(h);
      i++;
      continue;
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
    if (i + 1 < lines.length && line.includes("|") && /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(lines[i + 1]!)) {
      const tableStart = lineOffset + i + 1;
      const table = doc.createElement("table");
      table.className = "persea-md-table";
      const thead = doc.createElement("thead");
      const headRow = doc.createElement("tr");
      markSourceLines(headRow, tableStart, tableStart);
      for (const cellText of splitTableRow(line)) {
        const th = doc.createElement("th");
        appendInline(th, cellText, doc, opts.onRelativeLink, opts.resolveImageSrc);
        headRow.append(th);
      }
      thead.append(headRow);
      table.append(thead);
      i += 2;
      const tbody = doc.createElement("tbody");
      while (i < lines.length && lines[i]!.trim() !== "" && lines[i]!.includes("|")) {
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
      i < lines.length
      && lines[i]!.trim() !== ""
      && !/^ {0,3}(?:`{3,}|~{3,}|#{1,6}\s|>\s?|[-*+]\s|\d+[.)]\s|([-*_])(?:\s*\1){2,}\s*$)/.test(lines[i]!)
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

function splitTableRow(raw: string): string[] {
  const trimmed = raw.trim().replace(/^\|/, "").replace(/\|$/, "");
  return trimmed.split("|").map((c) => c.trim());
}

function isSafeRelativeFileHref(href: string): boolean {
  if (!href || href.length > 1024) return false;
  if (/[\u0000-\u0020\u007f\\]/.test(href)) return false;
  if (href.startsWith("//") || href.startsWith("#")) return false;
  // Reject any explicit URI scheme (javascript:, data:, mailto:, file:, etc.)
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(href)) return false;
  return true;
}

const INLINE_TOKEN_RE = /(`[^`\n]+`|!\[[^\]]*\]\([^)\s]+\)|\[[^\]]+\]\([^)\s]+\)|\*\*[^*\n]+\*\*|__[^_\n]+__|(?<!\*)\*[^*\n]+\*(?!\*))/g;

function appendInline(
  parent: HTMLElement,
  text: string,
  doc: Document,
  onRelativeLink?: (href: string) => void,
  resolveImageSrc?: (rawSrc: string) => string | undefined,
): void {
  INLINE_TOKEN_RE.lastIndex = 0;
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = INLINE_TOKEN_RE.exec(text)) !== null) {
    if (match.index > last) {
      parent.append(doc.createTextNode(text.slice(last, match.index)));
    }
    const token = match[0]!;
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
    last = match.index + token.length;
  }
  if (last < text.length) {
    parent.append(doc.createTextNode(text.slice(last)));
  }
}
