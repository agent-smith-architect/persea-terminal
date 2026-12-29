// The seam between the Composer with its stores and a server copy of their
// text (composer_sync.ts). Unconnected, the Composer keeps everything in this
// browser. Nothing here, or in the Composer, knows how a copy is kept: a page
// without one, and the Composer bundled alone, carry none of that code.

/** What every text written now is marked with: the server copy that was in use. */
export type ComposerTextStamp = Readonly<{ storeGen: string; seenRev: number }>;

/** The Composer of one session, as the server copy sees it. */
export type ComposerBox = Readonly<{
  scope(): string | undefined;
  // Nothing in it is unsaved, in use, or waiting for an answer.
  mayReplace(): boolean;
  // Shows the draft that is stored for its session.
  follow(): void;
  focused(): boolean;
}>;

/** The draft of a session, listed because no box here shows it. */
export type ComposerListedDraft = Readonly<{
  recordId: string;
  rev: number;
  name: string;
  // The Composer of that session has it in its box, or wrote on from it.
  shown?: boolean;
}>;

export interface ComposerSyncPort {
  stamp(): ComposerTextStamp;
  /** The stored draft of a session has other text. */
  draftChanged(scope: string): void;
  /** Prompts were listed, learned their outcome, or were deleted. */
  promptsChanged(): void;
  removeDraft(draft: ComposerListedDraft, scope: string): void;
  attach(box: ComposerBox): () => void;
  /** A newer draft waits for a box that was in use. */
  readonly waiting: boolean;
  settle(): void;
  /** The operator looks at a Composer or its list. */
  opened(): void;
  /** The revision that a session list was answered with. */
  hint(etag: string): void;
  status(): Readonly<{ days: number; failing: boolean }>;
  /** Text that the server copy does not have and will not get by itself. */
  promptOnlyHere(entry: Readonly<{ id: string; state: string; storeGen?: string; synced?: boolean; refused?: boolean }>): boolean;
  draftOnlyHere(scope: string): boolean;
  subscribe(listener: () => void): () => void;
}

let connected: ComposerSyncPort | undefined;

export function connectComposerSync(port: ComposerSyncPort | undefined): void {
  connected = port;
}

export function composerSync(): ComposerSyncPort | undefined {
  return connected;
}
