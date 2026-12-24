// What the page knows about the composer's staged attachments beyond the
// server's record: the name each had on this device, which were edited, and
// which are gone.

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

/** A staged file holds new text, or may do. */
export type StagedFileChange = Readonly<{
  realm: string;
  path: string;
  /** What was saved and the hash of the text it replaced, if this is known. */
  content?: Uint8Array;
  baseSha256?: string;
}>;

/** What a composer needs to hear about the files behind its attachments. */
export type StagedFileListener = Readonly<{
  changed(change: StagedFileChange): void;
  /** The server no longer has the file, whatever its expiry said. */
  missing(path: string): void;
}>;

const listeners = new Set<StagedFileListener>();
let channel: BroadcastChannel | undefined;

type Message = StagedFileChange | Readonly<{ path: string; missing: true }>;

function deliver(message: Message): void {
  for (const listener of [...listeners]) {
    if ("missing" in message) listener.missing(message.path);
    else listener.changed(message);
  }
}

// Another tab may run another version of this page.
function readMessage(data: unknown): Message | undefined {
  const { realm, path, content, baseSha256, missing } = (data ?? {}) as Partial<Record<string, unknown>>;
  if (typeof path !== "string") return undefined;
  if (missing === true) return { path, missing };
  if (typeof realm !== "string") return undefined;
  return content instanceof Uint8Array && typeof baseSha256 === "string"
    ? { realm, path, content, baseSha256 }
    : { realm, path };
}

// The preview's "Open" link shows a file in another tab, so news of it has to
// reach the composer there too.
function openChannel(): BroadcastChannel | undefined {
  if (channel || typeof window === "undefined" || typeof BroadcastChannel !== "function") return channel;
  try {
    channel = new BroadcastChannel(EDITS_CHANNEL);
    channel.addEventListener("message", (event: MessageEvent) => {
      const message = readMessage(event.data);
      if (message) deliver(message);
    });
  } catch {
    channel = undefined;
  }
  return channel;
}

function publish(message: Message): void {
  deliver(message);
  try {
    openChannel()?.postMessage(message);
  } catch {
    // Other tabs keep what they knew before.
  }
}

/** Tells every composer in this browser that a staged file has new text. */
export function publishStagedFileChanged(change: StagedFileChange): void {
  publish(change);
}

/** Tells every composer in this browser that a staged file is gone. */
export function publishStagedFileMissing(path: string): void {
  publish({ path, missing: true });
}

export function subscribeStagedFiles(listener: StagedFileListener): () => void {
  listeners.add(listener);
  openChannel();
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    channel?.close();
    channel = undefined;
  };
}
