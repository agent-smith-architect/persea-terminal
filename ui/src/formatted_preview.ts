import "./formatted_preview.css";
import { appendDrawing, findFences, findFormulas, indentOf, renderSafeMarkdown, type FormulaLines } from "./markdown_render";
import { acquireMathPreviewClient } from "./math_preview";
import { acquireMermaidPreviewClient } from "./mermaid_preview";
import type { TerminalAnswer } from "./terminal_answer";
import { copyTextDeviceLocal } from "./terminal_links_ui";

/** A larger text is only shown as it is: formatting it could stall the page. */
export const MAX_FORMATTED_BYTES = 128 * 1024;

/** The part of `text` within the limit: all of it, or the whole lines that fit. */
export function boundedText(text: string): string {
  // Stops at the limit however long the text is, and never splits a character.
  const { read } = new TextEncoder().encodeInto(text, new Uint8Array(MAX_FORMATTED_BYTES));
  if (read === text.length) return text;
  const lineEnd = text.lastIndexOf("\n", read);
  return text.slice(0, lineEnd > 0 ? lineEnd : read);
}

/** The bullet that an agent prints at the left edge, where an answer or a step of it starts. */
const ANSWER_MARK_RE = /^[•●⏺◦](?= )/;

/**
 * Removes the indentation that lines share. Agents print their answers with a
 * margin, which would hide headings and fences from the Markdown renderer.
 *
 * Each answer has a margin of its own: it goes from its bullet, which is part of
 * the margin, to the next line at the left edge, such as a prompt. A bullet with
 * nothing indented below it belongs to a list and stays. So do the bullets of a
 * list whose items follow each other without a blank line. Fenced code moves
 * with the text around it and is otherwise left alone.
 *
 * A selection usually starts at the first character and not at the margin, so
 * its first line lacks the indentation that the others kept. `lead` is what
 * stands left of it on its row: blank space goes back before the lines are
 * compared, and after other text the first line has no indentation to compare.
 */
export function dedent(text: string, lead = ""): string {
  const lines = text.split("\n");
  const left = lead.replace(ANSWER_MARK_RE, " ");
  const startsMidLine = left.trim() !== "";
  lines[0] = startsMidLine ? lines[0]!.trimStart() : left + lines[0]!;
  const fences = findFences(lines, true);
  /** The bullet of the list that goes on at this point, over blank lines too. */
  let listMark = "";
  const startsAnswer = (at: number): boolean =>
    ANSWER_MARK_RE.test(lines[at]!) && lines[at]![0] !== listMark && (at === 0 || lines[at - 1]!.trim() === "");

  for (let start = 0, end = 0; start < lines.length; start = end) {
    const isAnswer = startsAnswer(start);
    const isFixed = startsMidLine && start === 0;
    let shared = Infinity;
    for (end = start; end < lines.length; end = fences.get(end)?.end ?? end + 1) {
      const line = lines[end]!;
      const indent = indentOf(line);
      if (indent === line.length) continue;
      if (end > start && (isAnswer ? indent === 0 : startsAnswer(end))) break;
      if (indent === 0 && line[0] !== listMark) listMark = "";
      if (!(end === start && (isAnswer || isFixed))) shared = Math.min(shared, indent);
    }
    if (isAnswer) {
      const isList = end < lines.length && lines[end - 1]!.trim() !== "" && lines[end]!.startsWith(lines[start]!.slice(0, 2));
      if (isList) listMark = lines[start]![0]!;
      if (isList || shared === Infinity) continue;
      lines[start] = lines[start]!.replace(ANSWER_MARK_RE, " ");
      shared = Math.min(shared, indentOf(lines[start]!));
    }
    for (let at = isFixed ? start + 1 : start; at < end; at += 1) lines[at] = lines[at]!.slice(Math.min(shared, indentOf(lines[at]!)));
  }
  return lines.join("\n");
}

/** What can open or close a formula or code, or start an answer. */
const TELLING_RE = /[\\$`~]|^[•●⏺◦] /;

/**
 * Finds the formulas on screen: those that the preview would draw. Terminals ask
 * for them all the time, mostly because a line was added to a long answer or a
 * clock went on. Such lines leave the formulas as they are.
 */
export class FormulaSearch {
  private lines: readonly string[] = [];
  private columns = 0;
  private formulas: readonly FormulaLines[] = [];
  /** The length of the text that was searched, and by how much it may change before its size has to be checked again. */
  private length = 0;
  private slack = 0;

  /** The first line of the first formula that is on screen, at least in part. */
  visibleLine({ lines, firstLine, lastLine }: TerminalAnswer, columns: number): number | undefined {
    if (columns !== this.columns || this.mayDiffer(lines)) {
      const text = lines.join("\n");
      this.formulas = [];
      this.length = text.length;
      this.slack = Infinity;
      // Most text has none, and what is too large is not drawn either.
      if (/\\[[(]|\$\$/.test(text)) {
        const { read, written } = new TextEncoder().encodeInto(text, new Uint8Array(MAX_FORMATTED_BYTES));
        const isWhole = read === text.length;
        if (isWhole) this.formulas = findFormulas(dedent(text), columns);
        // No character takes more than three bytes for each of its UTF-16 units.
        this.slack = isWhole ? (MAX_FORMATTED_BYTES - written) / 3 : 0;
      }
    }
    this.lines = lines;
    this.columns = columns;
    return this.formulas.find(({ first, last }) => last >= firstLine && first <= lastLine)?.first;
  }

  /** Whether `lines` may hold other formulas than the last ones did. */
  private mayDiffer(lines: readonly string[]): boolean {
    let same = 0;
    while (same < lines.length && lines[same] === this.lines[same]) same += 1;
    if (same === lines.length && same === this.lines.length) return false;
    // What is added to a paragraph can turn all of it into a drawing or a table.
    while (same > 0 && lines[same - 1] !== "") same -= 1;
    const isTelling = (line: string): boolean => TELLING_RE.test(line);
    if (lines.slice(same).some(isTelling) || this.lines.slice(same).some(isTelling)) return true;
    // The widest line tells where the text was wrapped.
    const width = (all: readonly string[]): number => all.reduce((most, { length }) => (length <= this.columns ? Math.max(most, length) : most), 0);
    const length = lines.reduce((sum, line) => sum + line.length + 1, -1);
    return width(lines) !== width(this.lines) || Math.abs(length - this.length) > this.slack;
  }
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

function button(text: string, action: () => void, className = ""): HTMLButtonElement {
  const node = el("button", className, text);
  node.type = "button";
  node.addEventListener("click", action);
  return node;
}

let serial = 0;

export type FormattedPreview = Readonly<{ close(): void }>;

export type PreviewSource = Readonly<{
  text: string;
  /** What stands left of the text on its first row; see `dedent`. */
  lead?: string;
  /** The width of the terminal that the text comes from. */
  columns: number;
  /** The line to open at, if the text starts above what was on screen. */
  firstLine?: number;
  /** The first line of a formula that has to be in view as well. */
  formulaLine?: number;
}>;

/**
 * Shows captured terminal text as Markdown in a modal dialog, with the text as
 * it was one tap away. Closing cancels the formula and diagram workers and
 * drops everything: nothing is stored, sent or shared. The renderer gets no
 * file or image resolver, so the text can neither open files nor load images.
 */
export function openFormattedPreview(
  { text, lead = "", columns, firstLine = 0, formulaLine }: PreviewSource,
  onClose: () => void,
): FormattedPreview {
  const id = `persea-formatted-${++serial}`;
  const plain = text.replace(/\r\n?/g, "\n");
  const shown = boundedText(plain);

  const formatted = el("article", "persea-fb__markdown persea-md");
  let problem = "";
  if (shown.length < plain.length) {
    problem = "This text is too large to format. Raw shows its first 128 KB; Copy takes all of it.";
  } else {
    try {
      formatted.append(renderSafeMarkdown(dedent(shown, lead), { terminal: columns }));
    } catch {
      problem = "This text could not be formatted.";
    }
  }
  // A wide table scrolls by itself instead of taking the text around it along.
  for (const table of formatted.querySelectorAll("table")) {
    const scroller = el("div", "persea-formatted__table");
    table.before(scroller);
    scroller.append(table);
  }
  const raw = el("pre", "persea-md persea-md-pre");
  appendDrawing(raw, shown, document);

  const show = (asFormatted: boolean): void => {
    formatted.hidden = !asFormatted;
    raw.hidden = asFormatted;
    formattedButton.setAttribute("aria-pressed", String(asFormatted));
    rawButton.setAttribute("aria-pressed", String(!asFormatted));
  };
  const formattedButton = button("Formatted", () => show(true));
  formattedButton.disabled = problem !== "";
  const rawButton = button("Raw", () => show(false));
  const view = el("div", "persea-formatted__view");
  view.setAttribute("role", "group");
  view.setAttribute("aria-label", "View");
  view.append(formattedButton, rawButton);
  show(problem === "");

  let copyReset: ReturnType<typeof setTimeout> | undefined;
  const status = el("span", "persea-sr-only");
  status.setAttribute("role", "status");
  const copyButton = button("Copy", () => {
    void copyTextDeviceLocal(text).then((ok) => {
      if (closed) return;
      copyButton.textContent = ok ? "Copied" : "Failed";
      status.textContent = ok ? "Copied to this device" : "Copy failed";
      clearTimeout(copyReset);
      copyReset = setTimeout(() => { copyButton.textContent = "Copy"; status.textContent = ""; }, 1_600);
    });
  }, "persea-formatted__copy");
  copyButton.title = "Copy this text to this device";
  const closeButton = button("×", () => close(), "persea-formatted__close");
  closeButton.title = "Close";
  closeButton.setAttribute("aria-label", "Close preview");

  const title = el("h2", "", "Preview");
  title.id = `${id}-title`;
  const header = el("header", "persea-formatted__header");
  header.append(title, view, copyButton, closeButton, status);
  const notice = el("p", "persea-formatted__notice", problem);
  notice.id = `${id}-notice`;
  notice.hidden = problem === "";
  const body = el("div", "persea-formatted__body");
  body.tabIndex = 0;
  body.setAttribute("role", "region");
  body.setAttribute("aria-label", "Terminal text");
  body.append(formatted, raw);
  const dialog = el("dialog", "persea-formatted");
  dialog.tabIndex = -1;
  dialog.setAttribute("aria-labelledby", title.id);
  dialog.setAttribute("aria-describedby", notice.id);
  dialog.append(header, notice, body);

  // Each of the two starts its worker only when it meets a formula or a diagram.
  const previews = problem ? [] : [acquireMathPreviewClient(window), acquireMermaidPreviewClient(window)];
  const abort = new AbortController();
  let closed = false;
  let escapeHeld = false;

  // Taken on the window, before the terminal, Select or a drawer can see it. The
  // press that closes the dialog stays ours until it is released: its repeats
  // would otherwise reach the terminal, where Escape interrupts an agent.
  const onKey = (event: KeyboardEvent): void => {
    if (event.key !== "Escape") return;
    const isPress = event.type === "keydown";
    if (closed && isPress && !event.repeat) {
      releaseKeys();
      return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
    if (isPress) {
      escapeHeld = true;
      close();
    } else if (closed) {
      releaseKeys();
    }
  };
  const releaseKeys = (): void => {
    window.removeEventListener("keydown", onKey, true);
    window.removeEventListener("keyup", onKey, true);
  };

  const close = (): void => {
    if (closed) return;
    closed = true;
    abort.abort();
    for (const { client, release } of previews) {
      client.cleanupContainer(formatted);
      release();
    }
    clearTimeout(copyReset);
    resizes.disconnect();
    cancelAnimationFrame(layoutFrame);
    if (!escapeHeld) releaseKeys();
    // Closing before removing lets the browser give focus back to where it was.
    dialog.close();
    dialog.remove();
    dialog.replaceChildren();
    onClose();
  };

  /** Gives an inline formula that is wider than its paragraph a row of its own. */
  const fitInline = (): void => {
    const sizes = [...formatted.querySelectorAll<HTMLElement>("[data-math-inline]")].map((formula) => {
      const drawn = formula.querySelector("math")?.getBoundingClientRect().width ?? 0;
      return { formula, isWide: !formula.closest("table") && drawn > (formula.parentElement?.clientWidth ?? 0) };
    });
    for (const { formula, isWide } of sizes) formula.toggleAttribute("data-math-wide", isWide);
  };

  /** A line that some part of the preview starts at, or a line below its last one, and how far down that is. */
  type Height = Readonly<{ line: number; y: number }>;
  /** Where the lines `first` up to `end` of the text went, as far as they are in `part`. */
  const partOf = (part: HTMLElement): Readonly<{ first: number; end: number; top: number; bottom: number }> => {
    const { top, bottom } = (part.closest(".persea-md-code, .persea-mermaid") ?? part).getBoundingClientRect();
    const origin = body.getBoundingClientRect().top - body.scrollTop;
    return { first: Number(part.dataset.srcLineStart) - 1, end: Number(part.dataset.srcLineEnd), top: top - origin, bottom: bottom - origin };
  };
  /**
   * How far down `line` is. Blocks, table rows and inline formulas know their
   * lines. A long paragraph or code block has many more, spread evenly between.
   */
  const heightOf = (line: number): number => {
    let above: Height = { line: 0, y: 0 };
    let below: Height | undefined;
    const add = (height: Height): void => {
      if (height.line > line) {
        if (!below || height.line < below.line) below = height;
      } else if (height.line > above.line || (height.line === above.line && height.y < above.y)) {
        above = height;
      }
    };
    for (const part of formatted.querySelectorAll<HTMLElement>("[data-src-line-end]")) {
      const { first, end, top, bottom } = partOf(part);
      add({ line: first, y: top });
      add({ line: end, y: bottom });
    }
    return below ? above.y + (below.y - above.y) * (line - above.line) / (below.line - above.line) : above.y;
  };

  let placedAt = 0;
  /** Scrolls to what was on screen when the text was captured. */
  const place = (): void => {
    let target = firstLine > 0 ? heightOf(firstLine) - 8 : 0;
    const formula = [...formatted.querySelectorAll<HTMLElement>("[data-math]")].map(partOf)
      .find(({ first, end }) => first <= (formulaLine ?? firstLine) && end > (formulaLine ?? firstLine));
    if (formula) {
      const atTop = formula.top - 8;
      const atBottom = formula.bottom + 24 - body.clientHeight;
      // All of it in view, or if it is too tall for that, the part that was on screen.
      target = atBottom < atTop ? Math.min(Math.max(target, atBottom), atTop) : Math.max(target, atTop);
    }
    body.scrollTop = target;
    placedAt = body.scrollTop;
  };
  // Drawn formulas, the font they load and a turned phone change the height of the
  // text above. Until the reader scrolls, the preview keeps its place by itself,
  // and the browser must not do so as well.
  body.toggleAttribute("data-placed", firstLine > 0 || formulaLine !== undefined);
  body.addEventListener("scroll", () => {
    if (Math.abs(body.scrollTop - placedAt) > 1) body.toggleAttribute("data-placed", false);
  });
  const onLayout = (): void => {
    if (formatted.hidden) return;
    fitInline();
    if (body.hasAttribute("data-placed")) place();
  };
  let layoutFrame = 0;
  const resizes = new ResizeObserver(() => {
    cancelAnimationFrame(layoutFrame);
    layoutFrame = requestAnimationFrame(onLayout);
  });

  // The browser may close a dialog by itself, as on the Android back gesture.
  dialog.addEventListener("close", close);
  window.addEventListener("keydown", onKey, true);
  window.addEventListener("keyup", onKey, true);
  resizes.observe(formatted);
  document.body.append(dialog);
  dialog.showModal();
  body.focus({ preventScroll: true });
  onLayout();
  for (const { client } of previews) client.enhanceContainer(formatted, { signal: abort.signal, onEnhanced: onLayout });
  return Object.freeze({ close });
}
