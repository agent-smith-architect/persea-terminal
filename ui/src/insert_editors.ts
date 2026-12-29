// The editors beside the terminals that take an agent reference: a note, a
// staged file, and the text boxes of a file review.
import type { AgentInsertTarget, AgentRefInsertResult } from "./agent_row";
import { insertTextIntoTextarea } from "./notes_paste";

export type InsertEditor = Readonly<{
  /** It is on screen. Once it is not, Insert goes back to a Composer. */
  isOpen(): boolean;
  /** Where a reference goes. None while the text cannot change, such as during a save. */
  target(): AgentInsertTarget | undefined;
  /** `beforeFocus` closes the menu that asked, which would keep the focus otherwise. */
  insert(text: string, beforeFocus?: () => void): AgentRefInsertResult;
}>;

/** Why Insert is off while the operator is in an editor that takes no text at the moment. */
export const EDITOR_INSERT_DISABLED_TITLE = "Finish saving or answer the question in the editor to insert";

/**
 * The editors that the operator worked in since they last went to a Composer,
 * the latest one last. To open one is not enough: the focus has to go in.
 */
export class InsertEditors {
  private engaged: readonly InsertEditor[] = [];
  private visit = 0;

  /** `onChanged`: an editor takes text again, or no longer, which an open agent list shows. */
  constructor(private readonly onChanged?: () => void) {}

  engage(editor: InsertEditor): void {
    this.engaged = [...this.engaged.filter((other) => other !== editor), editor];
    this.moveOn();
  }

  release(editor: InsertEditor): void {
    if (!this.engaged.includes(editor)) return;
    this.engaged = this.engaged.filter((other) => other !== editor);
    this.moveOn();
    this.notifyChanged();
  }

  /** The operator went to a Composer. */
  clear(): void {
    this.engaged = [];
    this.moveOn();
  }

  current(): InsertEditor | undefined {
    return this.engaged.filter((editor) => editor.isOpen()).at(-1);
  }

  notifyChanged(): void {
    this.onChanged?.();
  }

  /**
   * The operator went elsewhere, or opened or closed a list of agents. A
   * reference still on its way goes nowhere, even if they are back when it
   * comes: the cursor is another one, and the keyboard can be in a search.
   */
  moveOn(): void {
    this.visit += 1;
  }

  /** The target as it is now, in `workspace`. After `moveOn` its scope is another one. */
  stamp(target: AgentInsertTarget | undefined, workspace = ""): AgentInsertTarget | undefined {
    return target && Object.freeze({ ...target, scope: `${this.visit}\0${workspace}\0${target.scope}` });
  }
}

/** What is typed next belongs to an open dialog, and must not end up in a text behind it. */
export const behindDialog = (doc: Document): boolean => doc.querySelector("dialog:modal") !== null;

const documentIds = new WeakMap<object, number>();
let documentSerial = 0;

/**
 * Names what an editor holds, for the scope of an insert target. Never used
 * again, unlike a file name: a new note can get its real one while a reference
 * is on its way, and a reopened file is not the same edit.
 */
export function insertDocumentId(held: object): number {
  let id = documentIds.get(held);
  if (id === undefined) {
    id = documentSerial += 1;
    documentIds.set(held, id);
  }
  return id;
}

/**
 * Inserts at the caret like typing, but all of it or nothing: a browser cuts
 * text at `maxlength`, and what does not pass `fits` could not be saved.
 */
export function insertReferenceAtCaret(
  textarea: HTMLTextAreaElement,
  text: string,
  fits: (value: string) => boolean,
  beforeFocus?: () => void,
): AgentRefInsertResult {
  const { value, selectionStart, selectionEnd, maxLength } = textarea;
  const next = value.slice(0, selectionStart) + text + value.slice(selectionEnd);
  if ((maxLength >= 0 && next.length > maxLength) || !fits(next)) return "editor_full";
  beforeFocus?.();
  insertTextIntoTextarea(textarea, text);
  return true;
}
