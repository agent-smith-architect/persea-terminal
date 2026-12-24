import { sha256HexBytes } from "./file_review_host";
import { readStagedText, StagedTextSaveError } from "./image_staging_client";
import type { StagedFileChange } from "./staged_files";

/** One save as it was heard of; `sha256` is missing until it is worked out. */
type Save = { readonly baseSha256: string; readonly content: Uint8Array; sha256?: string };

/** Their texts are kept until the file has been read. */
const MAX_SAVES = 16;

/**
 * Keeps the latest text of one staged file, so that it can be uploaded again
 * once the server has dropped the file.
 *
 * News of saves comes late, out of order, twice or never, and an answer to
 * reading the file may be overtaken by a save. But every save names the text it
 * replaced, which puts most of them in order, and reading the file settles
 * everything heard of before. In between, `isCertain` says whether the latest
 * text is known.
 */
export class StagedTextFollower {
  private latest: File;
  private certain = true;
  private uploadSha256?: string;
  /** The text that was last read, or else the upload. */
  private start?: string;
  /** Texts from before `start`. */
  private readonly past = new Set<string>();
  /** What was heard of since, as it came. */
  private saves: Save[] = [];
  private isFull = false;
  /** A text was read whose save was not heard of. That news may still come. */
  private missedSave = false;
  /** The one reading that counts: it began after everything heard of was saved. */
  private reading?: AbortController;
  private ended = false;

  constructor(
    readonly path: string,
    private readonly upload: File,
    private readonly onChange: () => void,
    private readonly read: (realm: string, path: string, signal: AbortSignal) => Promise<Uint8Array> = readStagedText,
  ) {
    this.latest = upload;
  }

  /** The file with its latest text, as far as that was ever certain. */
  get file(): File { return this.latest; }

  /** False while a save was heard of that may have written a later text than `file` has. */
  get isCertain(): boolean { return this.certain; }

  /** True once the server no longer has the file. */
  get isGone(): boolean { return this.ended; }

  /** Takes in the news that the file was saved, or may have been. */
  async follow({ realm, content, baseSha256 }: StagedFileChange): Promise<void> {
    // What is being read may be older than this save.
    this.stopReading();
    if (content && baseSha256) {
      this.certain = false;
      const save: Save = { baseSha256, content };
      if (this.saves.length < MAX_SAVES) this.saves.push(save);
      else this.isFull = true;
      this.uploadSha256 ??= await this.upload.arrayBuffer().then((bytes) => sha256HexBytes(new Uint8Array(bytes))).catch(() => undefined);
      this.start ??= this.uploadSha256;
      save.sha256 = await sha256HexBytes(content);
      const latest = this.findLatest();
      this.certain = latest !== undefined;
      if (this.certain) this.hold(this.saves.find(({ sha256 }) => sha256 === latest)?.content);
      this.onChange();
    }
    if (!this.ended) await this.readBack(realm);
  }

  /** The server has dropped the file. News of the saves before that still counts. */
  end(): void {
    this.ended = true;
    this.stopReading();
  }

  /** The latest text according to the saves heard of, or undefined if they do not tell. */
  private findLatest(): string | undefined {
    const { start, past, saves } = this;
    if (this.isFull || saves.some(({ sha256 }) => sha256 === undefined)) return undefined;
    // In order, each save replaced the text of the one before.
    if (!this.missedSave && saves.every(({ baseSha256 }, i) => baseSha256 === (saves[i - 1]?.sha256 ?? start))) {
      return saves.at(-1)?.sha256 ?? start;
    }
    // Out of order, the texts have to tell. They cannot if one came back, as an
    // undo brings it: the upload then followed a text, another text followed two,
    // or the saves lead round in a circle.
    if (saves.some(({ baseSha256, sha256 }) => sha256 === this.uploadSha256
      || saves.some((other) => other.sha256 === sha256 && other.baseSha256 !== baseSha256))) return undefined;
    // What led to a text from before `start` is old news.
    const steps = saves.map(({ baseSha256, sha256 }) => ({ from: baseSha256, to: past.has(sha256!) ? start : sha256 }));
    let circle = steps;
    for (let size = Infinity; circle.length < size;) {
      size = circle.length;
      circle = circle.filter(({ from }) => circle.some(({ to }) => to === from));
    }
    if (circle.length > 0) return undefined;
    // Otherwise every text but the latest was replaced. If more than one is left,
    // a save is missing.
    const open = new Set([start, ...steps.map(({ to }) => to)].filter((text) => !steps.some(({ from }) => from === text)));
    return open.size === 1 ? [...open][0] : undefined;
  }

  private hold(content: Uint8Array | undefined): void {
    if (content) this.latest = new File([content as BlobPart], this.upload.name, { type: this.upload.type });
  }

  private stopReading(): void {
    this.reading?.abort();
    this.reading = undefined;
  }

  private async readBack(realm: string): Promise<void> {
    this.stopReading();
    const reading = new AbortController();
    this.reading = reading;
    try {
      const content = await this.read(realm, this.path, reading.signal);
      const sha256 = await sha256HexBytes(content);
      if (this.reading !== reading) return;
      if (this.findLatest() !== sha256) this.missedSave = true;
      for (const text of [this.start, ...this.saves.flatMap((save) => [save.baseSha256, save.sha256])]) {
        if (text !== undefined) this.past.add(text);
      }
      this.start = sha256;
      this.saves = [];
      this.isFull = false;
      this.certain = true;
      this.hold(content);
    } catch (error) {
      if (this.reading !== reading || !(error instanceof StagedTextSaveError && error.kind === "expired")) return;
      this.end();
    }
    this.onChange();
  }
}
