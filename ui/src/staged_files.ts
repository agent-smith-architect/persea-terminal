// What the page knows about the composer's staged attachments beyond the
// server's record: the name each had on this device, and which were edited.

const NAMES_KEY = "persea-terminal.staged-names.v1";
const MAX_NAMES = 64;
const EDITS_CHANNEL = "persea-staged-text-v1";

type NameEntry = readonly [path: string, name: string];

function readNames(): NameEntry[] {
  try {
    const parsed: unknown = JSON.parse(sessionStorage.getItem(NAMES_KEY) ?? "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((entry): entry is NameEntry =>
      Array.isArray(entry) && entry.length === 2 && typeof entry[0] === "string" && typeof entry[1] === "string");
  } catch {
    return [];
  }
}

/**
 * Remembers what an attachment was called here. The server only ever knows
 * "file-<id>.txt" because the client's file name never leaves the browser, so
 * the name lives in this tab's session storage: a reload keeps it, another
 * device shows the staged name.
 */
export function rememberStagedFileName(path: string, name: string): void {
  try {
    const kept = readNames().filter((entry) => entry[0] !== path);
    kept.push([path, name]);
    sessionStorage.setItem(NAMES_KEY, JSON.stringify(kept.slice(-MAX_NAMES)));
  } catch {
    // Storage may be blocked; the staged name is shown instead.
  }
}

export function stagedFileName(path: string): string | undefined {
  return readNames().find((entry) => entry[0] === path)?.[1];
}

export type StagedTextEdit = Readonly<{ path: string; content: Uint8Array }>;

type EditListener = (edit: StagedTextEdit) => void;

const listeners = new Set<EditListener>();
let channel: BroadcastChannel | undefined;

function notifyListeners(edit: StagedTextEdit): void {
  for (const listener of [...listeners]) listener(edit);
}

// The preview's "Open" link edits in another tab, so a saved edit has to reach
// the composer there too.
function openChannel(): BroadcastChannel | undefined {
  if (channel || typeof window === "undefined" || typeof BroadcastChannel !== "function") return channel;
  try {
    channel = new BroadcastChannel(EDITS_CHANNEL);
    channel.addEventListener("message", (event: MessageEvent) => {
      const edit = event.data as Partial<StagedTextEdit> | null;
      if (typeof edit?.path === "string" && edit.content instanceof Uint8Array) {
        notifyListeners({ path: edit.path, content: edit.content });
      }
    });
  } catch {
    channel = undefined;
  }
  return channel;
}

/** Tells every composer in this browser that a staged file has new text. */
export function publishStagedTextEdit(edit: StagedTextEdit): void {
  notifyListeners(edit);
  try {
    openChannel()?.postMessage(edit);
  } catch {
    // Other tabs keep the size they showed before.
  }
}

export function subscribeStagedTextEdits(listener: EditListener): () => void {
  listeners.add(listener);
  openChannel();
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    channel?.close();
    channel = undefined;
  };
}
