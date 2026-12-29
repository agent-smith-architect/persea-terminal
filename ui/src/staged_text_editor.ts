import type { AgentRefInsertResult } from "./agent_row";
import { boundedTransfer } from "./bounded_fetch";
import { sha256HexBytes } from "./file_review_host";
import { readStagedText, saveStagedText, StagedTextSaveError, type ImageStagingFetch, type StagedTextSaveFailure } from "./image_staging_client";
import { insertDocumentId, insertReferenceAtCaret } from "./insert_editors";
import { publishStagedFileChanged, publishStagedFileMissing } from "./staged_files";
import { copyTextDeviceLocal } from "./terminal_links_ui";

export type EditableText = Readonly<{
  /** The text as a textarea holds it: LF line endings, no byte order mark. */
  text: string;
  bom: boolean;
  eol: "\n" | "\r\n" | "\r";
  /** The file mixes line-ending styles, which a textarea cannot represent. */
  mixedEol: boolean;
}>;

/**
 * Splits a file into editable text and what must be put back on save.
 * Undefined when a round trip would change bytes the operator never touched:
 * anything that is not valid UTF-8, or holds NUL.
 */
export function decodeEditableText(bytes: Uint8Array): EditableText | undefined {
  const bom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  let raw: string;
  try {
    raw = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bom ? bytes.subarray(3) : bytes);
  } catch {
    return undefined;
  }
  if (raw.includes("\0")) return undefined;
  const count = (needle: string): number => raw.split(needle).length - 1;
  const crlf = count("\r\n");
  const styles = ([["\r\n", crlf], ["\n", count("\n") - crlf], ["\r", count("\r") - crlf]] as const).filter(([, n]) => n > 0);
  return Object.freeze({
    text: raw.replace(/\r\n?/g, "\n"),
    bom,
    eol: styles.length === 1 ? styles[0]![0] : "\n",
    mixedEol: styles.length > 1,
  });
}

export function encodeEditableText(text: string, original: EditableText): Uint8Array {
  const body = new TextEncoder().encode(original.eol === "\n" ? text : text.replaceAll("\n", original.eol));
  if (!original.bom) return body;
  const out = new Uint8Array(body.length + 3);
  out.set([0xef, 0xbb, 0xbf]);
  out.set(body, 3);
  return out;
}

export type StagedTextFile = Readonly<{
  realm: string;
  path: string;
  name: string;
  /** Hash of the bytes `content` was decoded from. */
  sha256: string;
  content: EditableText;
  maxBytes: number;
}>;

export type StagedTextEditorOptions = Readonly<{
  win: Window;
  fetch?: ImageStagingFetch;
  formatSize(bytes: number): string;
  announce(message: string): void;
  notify(message: string): void;
  /** True when focus is inside the view that hosts the editor. */
  hostHasFocus(): boolean;
  focusHost(): void;
  /** Editing is over: show the preview again. */
  onFinish(): void;
  /** `insertTarget` gives another answer than before. */
  onInsertTargetChange?(): void;
  /** The file has new text and the operator stays on it. */
  reload(file: StagedTextFile): void;
}>;

type Prompt = "unsaved" | "conflict" | "expired";

type EditSession = {
  readonly id: number;
  readonly file: StagedTextFile;
  baseSha256: string;
  save?: AbortController;
  next?: () => void;
  /** A save failed, so the file may hold something else than the preview shows. */
  stale?: true;
};

/**
 * Edits whose view was torn down by in-page navigation, oldest first. Each is
 * handed back once, when its file is edited again.
 */
const interrupted = new Map<string, Readonly<{ sessionId: number; baseSha256: string; text: string }>>();
const MAX_INTERRUPTED = 16;
let editSessionSerial = 0;

function draftKey(file: StagedTextFile): string {
  return `${file.realm}\0${file.path}`;
}

const FAILURE_COPY: Readonly<Record<Exclude<StagedTextSaveFailure, "conflict" | "expired">, string>> = Object.freeze({
  too_large: "Not saved: the text is over the size limit.",
  not_text: "Not saved: only plain text can be saved here.",
  busy: "Not saved: too many uploads at once. Try again.",
  capacity: "Not saved: the server's file staging space is full.",
  unavailable: "Not saved: editing is unavailable right now. Try again.",
  network: "Not saved: the server did not answer. Try again.",
});

/**
 * Edits one staged text attachment inside the file preview. It never touches
 * a file-browser root: the only thing it can write is the staged file it was
 * opened on, through saveStagedText. Typed text is dropped only by an explicit
 * Discard.
 */
export class StagedTextEditor {
  /** Prompt and text area; takes the place of the preview while editing. */
  readonly element: HTMLDivElement;
  /** Save, Cancel, and state; lives with the preview's other file actions. */
  readonly actions: HTMLDivElement;

  private readonly textarea: HTMLTextAreaElement;
  private readonly prompt: HTMLDivElement;
  private readonly promptText: HTMLParagraphElement;
  private readonly promptButtons: HTMLDivElement;
  private readonly saveButton: HTMLButtonElement;
  private readonly cancelButton: HTMLButtonElement;
  private readonly status: HTMLSpanElement;
  private session?: EditSession;
  private promptKind?: Prompt;
  private takesInsert = false;

  constructor(private readonly options: StagedTextEditorOptions) {
    const doc = options.win.document;
    this.saveButton = this.button("Save", "persea-fb__btn--primary persea-fb__edit-save", () => { void this.save(); });
    this.saveButton.title = "Save (Ctrl/Cmd+S)";
    this.cancelButton = this.button("Cancel", "persea-fb__edit-cancel", () => this.cancel());
    this.status = doc.createElement("span");
    this.status.className = "persea-fb__edit-status";
    this.actions = doc.createElement("div");
    this.actions.className = "persea-fb__edit-actions";
    this.actions.hidden = true;
    this.actions.append(this.saveButton, this.cancelButton, this.status);

    this.promptText = doc.createElement("p");
    this.promptText.className = "persea-fb__edit-prompt-text";
    this.promptButtons = doc.createElement("div");
    this.promptButtons.className = "persea-fb__edit-prompt-buttons";
    this.prompt = doc.createElement("div");
    this.prompt.className = "persea-fb__edit-prompt";
    this.prompt.hidden = true;
    this.prompt.setAttribute("role", "group");
    this.prompt.append(this.promptText, this.promptButtons);

    this.textarea = doc.createElement("textarea");
    this.textarea.className = "persea-fb__edit-text";
    this.textarea.spellcheck = false;
    this.textarea.autocomplete = "off";
    this.textarea.setAttribute("autocapitalize", "off");
    this.textarea.setAttribute("autocorrect", "off");
    this.textarea.addEventListener("input", () => {
      if (!this.promptKind) this.hidePrompt();
      this.sync();
    });
    this.textarea.addEventListener("beforeinput", (event) => this.refuseOversizeInsert(event));

    this.element = doc.createElement("div");
    this.element.className = "persea-fb__editor";
    this.element.hidden = true;
    this.element.append(this.prompt, this.textarea);
  }

  get file(): StagedTextFile | undefined { return this.session?.file; }

  begin(file: StagedTextFile): void {
    this.session = { id: (editSessionSerial += 1), file, baseSha256: file.sha256 };
    this.textarea.value = file.content.text;
    this.textarea.setAttribute("aria-label", `Edit ${file.name}`);
    this.element.hidden = false;
    this.actions.hidden = false;
    this.hidePrompt();
    // Taken out even when the file already holds this text: left in, it would
    // come back over a later edit of the file.
    const draft = interrupted.get(draftKey(file));
    interrupted.delete(draftKey(file));
    if (draft && draft.text !== file.content.text) {
      this.session.baseSha256 = draft.baseSha256;
      this.textarea.value = draft.text;
      this.showMessage("Your unsaved changes from before were restored.");
    } else if (file.content.mixedEol) {
      this.showMessage("This file mixes line-ending styles. Saving makes them all LF.");
    }
    this.textarea.setSelectionRange(0, 0);
    this.textarea.scrollTop = 0;
    this.sync();
    this.focus();
  }

  focus(): void {
    this.textarea.focus({ preventScroll: true });
  }

  /** The edit that takes an agent reference. None during a save or behind a question. */
  insertTarget(): Readonly<{ realm: string; path: string; id: number }> | undefined {
    const session = this.session;
    if (!session || session.save || this.promptKind) return undefined;
    return { realm: session.file.realm, path: session.file.path, id: insertDocumentId(session) };
  }

  insertReference(text: string, beforeFocus?: () => void): AgentRefInsertResult {
    const file = this.insertTarget() && this.session?.file;
    if (!file) return "target_changed";
    return insertReferenceAtCaret(this.textarea, text, (next) => encodeEditableText(next, file.content).byteLength <= file.maxBytes, beforeFocus);
  }

  /**
   * Asks to leave the editor. True when nothing would be lost: the edit is
   * over and the caller goes on. Otherwise the operator is asked, and
   * `proceed` runs once they saved or discarded.
   */
  requestClose(proceed: () => void): boolean {
    const session = this.session;
    if (!session) return true;
    if (!session.save && !this.dirty()) {
      this.finish(false, true);
      return true;
    }
    session.next = proceed;
    // While a save runs the answer decides: success goes on to `proceed`.
    if (!session.save) this.showPrompt(this.promptKind ?? "unsaved");
    return false;
  }

  /** Escape: closes a prompt first, then the editor; never drops text. */
  escape(): void {
    if (this.promptKind) this.keepEditing();
    else this.cancel();
  }

  async save(replaceNewer = false): Promise<void> {
    const session = this.session;
    if (!session || session.save) return;
    if (!this.dirty()) {
      this.finish(false);
      return;
    }
    const { file } = session;
    const content = encodeEditableText(this.textarea.value, file.content);
    if (content.byteLength > file.maxBytes) {
      session.next = undefined;
      this.showMessage(`Not saved: the text is ${this.options.formatSize(content.byteLength)}, over the ${this.options.formatSize(file.maxBytes)} edit limit.`);
      return;
    }
    const controller = new AbortController();
    session.save = controller;
    const hadFocus = this.options.hostHasFocus();
    this.hidePrompt();
    this.sync();
    // The pressed Save button is disabled or gone by now. The read-only text
    // keeps the keyboard inside the preview without raising a phone's.
    if (hadFocus) this.focus();
    try {
      const { realm, path } = file;
      const fetcher = this.options.fetch ?? boundedTransfer;
      if (replaceNewer) session.baseSha256 = await sha256HexBytes(await readStagedText(realm, path, controller.signal, fetcher));
      const { baseSha256 } = session;
      await saveStagedText(realm, path, baseSha256, content, controller.signal, fetcher);
      // The view may be gone by now, and have kept this text as unsaved. An edit
      // begun since then is another one, even if it says the same.
      if (interrupted.get(draftKey(file))?.sessionId === session.id) interrupted.delete(draftKey(file));
      publishStagedFileChanged({ realm, path, baseSha256, content });
      if (this.session === session) this.finish(true);
    } catch (error) {
      const kind = error instanceof StagedTextSaveError ? error.kind : "network";
      if (kind === "expired") publishStagedFileMissing(file.path);
      if (this.session !== session) return;
      session.save = undefined;
      session.stale = true;
      this.sync();
      if (controller.signal.aborted) {
        session.next = undefined;
        this.showMessage("Stopped waiting. The save may still have gone through.");
      } else if (kind === "conflict" || kind === "expired") {
        this.showPrompt(kind);
      } else {
        session.next = undefined;
        this.showMessage(FAILURE_COPY[kind]);
      }
    }
  }

  dispose(): void {
    const session = this.session;
    if (session && this.dirty()) {
      const key = draftKey(session.file);
      interrupted.delete(key);
      interrupted.set(key, Object.freeze({ sessionId: session.id, baseSha256: session.baseSha256, text: this.textarea.value }));
      if (interrupted.size > MAX_INTERRUPTED) interrupted.delete(interrupted.keys().next().value!);
    }
    this.session = undefined;
    this.options.win.removeEventListener("beforeunload", this.onBeforeUnload);
  }

  private readonly onBeforeUnload = (event: BeforeUnloadEvent): void => {
    event.preventDefault();
    // Engines without preventDefault support for this event read returnValue.
    event.returnValue = "";
  };

  private dirty(): boolean {
    return this.session !== undefined && this.textarea.value !== this.session.file.content.text;
  }

  private cancel(): void {
    const session = this.session;
    if (!session) return;
    if (session.save) session.save.abort();
    else if (this.dirty()) this.showPrompt("unsaved");
    else this.finish(false);
  }

  private keepEditing(): void {
    if (this.session) this.session.next = undefined;
    this.hidePrompt();
    this.focus();
  }

  /** `leaving`: the caller puts something else in place of the preview. */
  private finish(saved: boolean, leaving = false): void {
    const session = this.session;
    if (!session) return;
    const hadFocus = this.options.hostHasFocus();
    const { file, next, stale } = session;
    this.session = undefined;
    this.textarea.value = "";
    this.hidePrompt();
    this.element.hidden = true;
    this.actions.hidden = true;
    this.sync();
    this.options.onFinish();
    // The focused control is gone; without a new home for focus the keyboard
    // would fall out of the preview, and Escape with it.
    if (hadFocus) this.options.focusHost();
    if (saved) this.options.notify(`Saved ${file.name}`);
    else if (stale) publishStagedFileChanged({ realm: file.realm, path: file.path });
    if (next) next();
    else if (!leaving && (saved || stale)) this.options.reload(file);
  }

  private sync(): void {
    const saving = this.session?.save !== undefined;
    const dirty = this.dirty();
    this.textarea.readOnly = saving;
    this.saveButton.disabled = saving || !dirty;
    this.status.textContent = saving ? "Saving\u2026" : dirty ? "Unsaved changes" : "";
    // Registered only while there is something to lose: a standing listener
    // would keep the page out of the back/forward cache.
    if (saving || dirty) this.options.win.addEventListener("beforeunload", this.onBeforeUnload);
    else this.options.win.removeEventListener("beforeunload", this.onBeforeUnload);
    this.reportInsertTarget();
  }

  private reportInsertTarget(): void {
    const takes = this.insertTarget() !== undefined;
    if (takes === this.takesInsert) return;
    this.takesInsert = takes;
    this.options.onInsertTargetChange?.();
  }

  // A paste far over the limit could never be saved and would freeze the tab
  // while the text area lays it out. UTF-16 length never exceeds UTF-8 length,
  // so this only refuses text that is certainly too large.
  private refuseOversizeInsert(event: InputEvent): void {
    const session = this.session;
    if (!session || !event.cancelable) return;
    const incoming = (event.data ?? event.dataTransfer?.getData("text/plain") ?? "").length;
    const replaced = this.textarea.selectionEnd - this.textarea.selectionStart;
    if (incoming <= replaced || this.textarea.value.length - replaced + incoming <= session.file.maxBytes) return;
    event.preventDefault();
    this.showMessage(`Not inserted: the text would go over the ${this.options.formatSize(session.file.maxBytes)} edit limit.`);
  }

  private showPrompt(kind: Prompt): void {
    const name = this.session?.file.name ?? "";
    const discard = (label: string): HTMLButtonElement => this.button(label, "persea-fb__edit-discard", () => this.finish(false));
    const keep = this.button("Keep editing", "persea-fb__edit-keep", () => this.keepEditing());
    const primary = "persea-fb__btn--primary persea-fb__edit-confirm";
    this.promptKind = kind;
    if (kind === "unsaved") {
      this.renderPrompt(`${name} has unsaved changes.`, [
        this.button("Save", primary, () => { void this.save(); }), discard("Discard"), keep,
      ]);
    } else if (kind === "conflict") {
      this.renderPrompt(`${name} changed after you opened it. Saving now replaces the newer text.`, [
        this.button("Replace it", primary, () => { void this.save(true); }), discard("Discard my changes"), keep,
      ]);
    } else {
      this.renderPrompt(`${name} has expired and cannot be saved. Copy your text to keep it.`, [
        this.button("Copy text", primary, () => this.copyText()), discard("Discard"), keep,
      ]);
    }
  }

  private showMessage(message: string): void {
    this.promptKind = undefined;
    this.renderPrompt(message, []);
  }

  private renderPrompt(message: string, buttons: readonly HTMLButtonElement[]): void {
    this.promptText.textContent = message;
    this.prompt.setAttribute("aria-label", message);
    this.promptButtons.replaceChildren(...buttons);
    this.promptButtons.hidden = buttons.length === 0;
    this.prompt.hidden = false;
    // One set of answers at a time: a question replaces Save and Cancel.
    this.actions.toggleAttribute("data-asking", buttons.length > 0);
    this.options.announce(message);
    // Asked for from the terminal, the question must not pull the keyboard
    // away from it.
    if (buttons.length > 0 && this.options.hostHasFocus()) buttons[0]!.focus({ preventScroll: true });
    this.reportInsertTarget();
  }

  private hidePrompt(): void {
    this.promptKind = undefined;
    this.prompt.hidden = true;
    this.actions.removeAttribute("data-asking");
    this.reportInsertTarget();
  }

  private copyText(): void {
    void copyTextDeviceLocal(this.textarea.value).then((copied) => {
      this.options.announce(copied ? "Text copied" : "Copy unavailable");
    });
  }

  private button(label: string, className: string, activate: () => void): HTMLButtonElement {
    const button = this.options.win.document.createElement("button");
    button.type = "button";
    button.className = `persea-fb__btn ${className}`;
    button.textContent = label;
    button.addEventListener("click", activate);
    return button;
  }
}
