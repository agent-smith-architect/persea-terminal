import { parseSafeHttpUrl } from "./terminal_links";

/**
 * Lightweight, zero-dependency, XSS-safe Markdown DOM renderer.
 * Builds DOM nodes strictly via createElement/createTextNode: every text run
 * becomes a DOM Text node, raw HTML stays literal text, and hyperlink targets
 * are validated via parseSafeHttpUrl before creating an anchor element.
 */
export function renderSafeMarkdown(source: string, doc: Document = document): DocumentFragment {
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
      const fenceChar = fenceMatch[1]![0]!;
      const fenceLen = fenceMatch[1]!.length;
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
      const pre = doc.createElement("pre");
      pre.className = "persea-md-pre";
      const code = doc.createElement("code");
      code.textContent = codeLines.join("\n");
      pre.append(code);
      frag.append(pre);
      continue;
    }

    // Horizontal rule
    if (/^ {0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line)) {
      frag.append(doc.createElement("hr"));
      i++;
      continue;
    }

    // ATX Heading (# .. ######)
    const headingMatch = /^ {0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (headingMatch) {
      const level = headingMatch[1]!.length;
      const tag = `h${Math.min(6, Math.max(1, level))}` as "h1" | "h2" | "h3" | "h4" | "h5" | "h6";
      const h = doc.createElement(tag);
      appendInline(h, headingMatch[2]!, doc);
      frag.append(h);
      i++;
      continue;
    }

    // Blockquote
    if (/^ {0,3}>\s?/.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^ {0,3}>\s?/.test(lines[i]!)) {
        quoteLines.push(lines[i]!.replace(/^ {0,3}>\s?/, ""));
        i++;
      }
      const bq = doc.createElement("blockquote");
      bq.append(renderSafeMarkdown(quoteLines.join("\n"), doc));
      frag.append(bq);
      continue;
    }

    // Pipe table (header + separator row)
    if (i + 1 < lines.length && line.includes("|") && /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(lines[i + 1]!)) {
      const table = doc.createElement("table");
      table.className = "persea-md-table";
      const thead = doc.createElement("thead");
      const headRow = doc.createElement("tr");
      for (const cellText of splitTableRow(line)) {
        const th = doc.createElement("th");
        appendInline(th, cellText, doc);
        headRow.append(th);
      }
      thead.append(headRow);
      table.append(thead);
      i += 2;
      const tbody = doc.createElement("tbody");
      while (i < lines.length && lines[i]!.trim() !== "" && lines[i]!.includes("|")) {
        const tr = doc.createElement("tr");
        for (const cellText of splitTableRow(lines[i]!)) {
          const td = doc.createElement("td");
          appendInline(td, cellText, doc);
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
        appendInline(li, lines[i]!.replace(/^ {0,3}[-*+]\s+/, ""), doc);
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
        appendInline(li, lines[i]!.replace(/^ {0,3}\d+[.)]\s+/, ""), doc);
        ol.append(li);
        i++;
      }
      frag.append(ol);
      continue;
    }

    // Paragraph (coalesce contiguous plain lines)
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
    const p = doc.createElement("p");
    appendInline(p, paraLines.join(" "), doc);
    frag.append(p);
  }

  return frag;
}

function splitTableRow(raw: string): string[] {
  const trimmed = raw.trim().replace(/^\|/, "").replace(/\|$/, "");
  return trimmed.split("|").map((c) => c.trim());
}

const INLINE_TOKEN_RE = /(`[^`\n]+`|\[[^\]]+\]\([^)\s]+\)|\*\*[^*\n]+\*\*|__[^_\n]+__|(?<!\*)\*[^*\n]+\*(?!\*))/g;

function appendInline(parent: HTMLElement, text: string, doc: Document): void {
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
