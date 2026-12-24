import "./formatted_preview.css";
import { appendDrawing, renderSafeMarkdown } from "./markdown_render";
import { acquireMathPreviewClient } from "./math_preview";
import { acquireMermaidPreviewClient } from "./mermaid_preview";
import { copyTextDeviceLocal } from "./terminal_links_ui";

/** A larger selection is only shown as plain text: formatting it could stall the page. */
export const MAX_FORMATTED_BYTES = 128 * 1024;

/** The part of `text` within the limit: all of it, or the whole lines that fit. */
export function boundedText(text: string): string {
  // Stops at the limit however long the text is, and never splits a character.
  const { read } = new TextEncoder().encodeInto(text, new Uint8Array(MAX_FORMATTED_BYTES));
  if (read === text.length) return text;
  const lineEnd = text.lastIndexOf("\n", read);
  return text.slice(0, lineEnd > 0 ? lineEnd : read);
}

/**
 * Removes the indentation that all lines share. Agents print their answers with
 * a margin, which would hide headings and fences from the Markdown renderer.
 *
 * A selection usually starts at the first character and not at the margin, so
 * its first line lacks the indentation that the others kept. `lead` is what
 * stands left of it on its row: blank space goes back before the lines are
 * compared, and after other text the first line has no indentation to compare.
 */
export function dedent(text: string, lead = ""): string {
  const lines = text.split("\n");
  const startsMidLine = lead.trim() !== "";
  lines[0] = startsMidLine ? lines[0]!.trimStart() : lead + lines[0]!;
  let shared = Infinity;
  for (const line of startsMidLine ? lines.slice(1) : lines) {
    const indent = line.search(/\S/);
    if (indent >= 0) shared = Math.min(shared, indent);
  }
  return lines.map((line, i) => (startsMidLine && i === 0 ? line : line.slice(shared))).join("\n");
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

/**
 * Shows captured terminal text as Markdown in a modal dialog, with the text as
 * it was one tap away. Closing cancels the formula and diagram workers and
 * drops everything: nothing is stored, sent or shared. The renderer gets no
 * file or image resolver, so the text can neither open files nor load images.
 *
 * `lead` is what stands left of the text on its first row; see `dedent`.
 */
export function openFormattedPreview(text: string, lead: string, onClose: () => void): FormattedPreview {
  const id = `persea-formatted-${++serial}`;
  const plain = text.replace(/\r\n?/g, "\n");
  const shown = boundedText(plain);

  const formatted = el("article", "persea-fb__markdown persea-md");
  let problem = "";
  if (shown.length < plain.length) {
    problem = "This selection is too large to format. Raw shows its first 128 KB; Copy takes all of it.";
  } else {
    try {
      formatted.append(renderSafeMarkdown(dedent(shown, lead)));
    } catch {
      problem = "This selection could not be formatted.";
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
  copyButton.title = "Copy the selected text to this device";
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
  body.setAttribute("aria-label", "Selected text");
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
    if (!escapeHeld) releaseKeys();
    // Closing before removing lets the browser give focus back to where it was.
    dialog.close();
    dialog.remove();
    dialog.replaceChildren();
    onClose();
  };

  // The browser may close a dialog by itself, as on the Android back gesture.
  dialog.addEventListener("close", close);
  window.addEventListener("keydown", onKey, true);
  window.addEventListener("keyup", onKey, true);
  document.body.append(dialog);
  dialog.showModal();
  body.focus({ preventScroll: true });
  for (const { client } of previews) client.enhanceContainer(formatted, { signal: abort.signal });
  return Object.freeze({ close });
}
