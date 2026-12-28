import type { SpeechCapability } from "./capabilities";
import { openRecorder, type AudioLevel, type Recording } from "./dictation_recorder";
import { DictationVAD } from "./dictation_vad";
import { transcribe, TranscriptionError } from "./transcription_client";
import { normalizeComposedText } from "./dictation_insertion";

export type CaptureState = "idle" | "disclosure" | "requesting" | "recording";
export type ProcessingState = "idle" | "flushing" | "transcribing" | "review" | "failed";
export interface DictationTarget {
  start: number;
  end: number;
  draftRevision: number;
  scopeGeneration: number;
  authorityGeneration?: number;
  storageScope?: string;
}

export interface InsertionIssue {
  message: string;
  allowOverride?: boolean;
}

interface Editor {
  available(): boolean;
  snapshot(): DictationTarget;
  insert(text: string, confirmed?: boolean): true | InsertionIssue;
  changed(): void;
  policyChanged?(): void;
  meter(db: number | undefined, elapsed: number): void;
}

export class DictationCoordinator {
  private owner?: DictationController;

  cancel(): void { this.owner?.cancel(); }

  recheck(): void { this.owner?.recheck(); }

  claim(next: DictationController): void {
    if (this.owner !== next) this.owner?.cancel();
    this.owner = next;
  }

  release(previous: DictationController): void {
    if (this.owner === previous) this.owner = undefined;
  }
}

// Re-reading capabilities during standalone → workspace promotion must
// preserve the same microphone owner, including a parked Quick Shell.
const owners = new WeakMap<Document, DictationCoordinator>();
export function coordinatorFor(doc: Document): DictationCoordinator {
  let owner = owners.get(doc);
  if (!owner) owners.set(doc, owner = new DictationCoordinator());
  return owner;
}

export const manualNotice = "Live detection unavailable. Recording continues until you press Stop.";
const emptyNotice = "No speech detected";
const silenceNotice = "Stopped after 30 s of silence";
const replacementNotice = "Record the replacement phrase, then press Stop. Later phrases are held for review.";
const consentKey = "persea.dictation.remote.v1";
function disclosed(): boolean {
  try { return sessionStorage.getItem(consentKey) === "yes"; }
  catch { return false; }
}

interface Segment {
  replacing?: boolean;
  audio?: Blob;
  error?: string;
}

export class DictationController {
  capture: CaptureState = "idle";
  processing: ProcessingState = "idle";
  live = false;
  notice = "";
  review = "";
  private issue?: InsertionIssue;
  get error(): string { return this.issue?.message ?? ""; }
  get allowOverride(): boolean { return !!this.issue?.allowOverride; }
  get noticeDuration(): number {
    if (this.notice === emptyNotice) return 4000;
    if (this.notice === manualNotice || this.notice === silenceNotice) return 8000;
    return 0;
  }
  retryAt = 0;
  expiresAt = 0;
  private generation = 0;
  private operation?: AbortController;
  private target?: DictationTarget;
  private recording?: Recording;
  private wakeLock?: WakeLockSentinel;
  private queue: Segment[] = [];
  private retention?: ReturnType<typeof setTimeout>;
  private segmentStart = 0;
  private clipElapsed = 0;
  private liveStart = 0;
  private submitted = false;
  private hadTranscript = false;
  private sawEmpty = false;
  private discardedFailure = false;
  private silenceStopped = false;
  private vad = new DictationVAD();
  private suspended = false;
  private lastMeter = -Infinity;
  private unreliableSince?: number;
  private lastProgress = 0;
  private stableSince?: number;
  private uncertainClip = false;
  private restoreLive = false;
  manualOnly = false;

  constructor(
    private cap: SpeechCapability,
    private readonly coordinator: DictationCoordinator,
    private readonly editor: Editor,
    private readonly record = openRecorder,
    private readonly upload = transcribe,
  ) {}

  updateCapability(cap: SpeechCapability): void { this.cap = cap; }

  get busy(): boolean { return !!this.operation; }
  get hasQueuedPhrases(): boolean { return this.queue.length > 1; }
  get replacing(): boolean { return !!this.queue[0]?.replacing; }
  get canRecordAgain(): boolean {
    return this.processing === "failed" && !this.canRetry;
  }
  get canRetry(): boolean { return this.processing === "failed" && !!this.queue[0]?.audio; }

  recordAgain(): void {
    if (!this.canRecordAgain || !this.current()) return;
    if (!this.hasQueuedPhrases) {
      this.discard();
      void this.start();
      return;
    }
    // Reserve the failed head for one replacement clip. Later recorders
    // may still finalize, but their uploads must not overtake this one.
    this.queue[0] = { replacing: true };
    this.issue = undefined;
    this.processing = "idle";
    this.live = false;
    this.suspended = true;
    this.notice = replacementNotice;
    if (this.cap.remote && !disclosed()) {
      this.capture = "disclosure";
      this.editor.changed();
    } else void this.acquire();
  }

  async start(): Promise<void> {
    if (this.busy || !this.editor.available()) return;
    this.coordinator.claim(this);
    this.operation = new AbortController();
    this.target = this.editor.snapshot();
    this.suspended = false;
    this.submitted = this.hadTranscript = this.sawEmpty = this.discardedFailure = this.silenceStopped = false;
    this.notice = "";
    this.generation++;
    if (this.cap.remote && !disclosed()) {
      this.capture = "disclosure";
      this.editor.changed();
      return;
    }
    await this.acquire();
  }

  confirmRemote(): void {
    if (this.capture !== "disclosure" || !this.current()) return;
    try { sessionStorage.setItem(consentKey, "yes"); } catch { /* Ask each time. */ }
    void this.acquire();
  }

  private async acquire(): Promise<void> {
    const generation = this.generation;
    this.capture = "requesting";
    this.editor.changed();
    try {
      const recording = await this.record(this.cap, this.operation!.signal, {
        sample: (db, elapsed, allZero) => {
          if (this.current(generation) && this.capture === "recording") this.sample(db, elapsed, allZero);
        },
        interrupted: (message, recover) => {
          if (!this.current(generation)) return;
          if (recover && this.recording) {
            this.notice = message;
            this.suspended = this.uncertainClip = true;
            this.stop();
          } else this.interrupt(message);
        },
      });
      if (!this.current(generation)) { recording.close(); return; }
      this.recording = recording;
      this.capture = "recording";
      void this.keepAwake(recording);
      this.vad = new DictationVAD();
      this.segmentStart = this.clipElapsed = this.liveStart = this.lastProgress = 0;
      this.lastMeter = -Infinity;
      this.unreliableSince = this.stableSince = undefined;
      this.manualOnly = this.restoreLive = false;
      this.uncertainClip = false;
      this.editor.changed();
    } catch (error) {
      if (!this.current(generation)) return;
      this.interrupt(error instanceof TranscriptionError ? error.message
        : error instanceof Error && error.name === "NotAllowedError" ? "Microphone blocked. Allow it in browser or system settings."
        : "Microphone unavailable.");
    }
  }

  private async keepAwake(recording: Recording): Promise<void> {
    try {
      const lock = await navigator.wakeLock?.request("screen");
      // Stop and even a subsequent recording can precede a late grant.
      if (this.recording === recording) this.wakeLock = lock;
      else await lock?.release();
    } catch { /* Screen wake lock is optional. */ }
  }

  private endCapture(): void {
    this.recording = undefined;
    this.capture = "idle";
    void this.wakeLock?.release().catch(() => {});
    this.wakeLock = undefined;
    if (this.manualOnly) this.live = this.restoreLive;
    this.manualOnly = this.restoreLive = false;
  }

  suspendPlacement(): void {
    this.suspended = true;
  }

  private current(generation = this.generation): boolean {
    if (!this.operation || generation !== this.generation) return false;
    const here = this.editor.snapshot();
    if (!this.editor.available() || here.scopeGeneration !== this.target?.scopeGeneration
      || here.storageScope !== this.target.storageScope) {
      this.cancel();
      return false;
    }
    if (here.authorityGeneration !== this.target.authorityGeneration) {
      this.suspended = true;
      this.target.authorityGeneration = here.authorityGeneration;
    }
    return true;
  }

  setLive(live: boolean): void {
    if (this.replacing) return;
    if (live) this.recording?.resume?.();
    if (live && !this.live && !this.restoreLive) this.liveStart = this.clipElapsed;
    if (this.manualOnly && this.capture === "recording") {
      this.restoreLive = live;
      if (live) this.notice = manualNotice;
      else if (this.notice === manualNotice) this.notice = "";
    } else this.live = live;
    this.editor.changed();
  }

  selectionChanged(): void {
    if (!this.busy || !this.current()) return;
    const here = this.editor.snapshot();
    if (here.draftRevision !== this.target!.draftRevision) this.suspended = true;
    if (here.start === this.target!.start && here.end === this.target!.end) return;
    if (this.queue.length) this.suspended = true;
    else this.target = here;
  }

  edited(): void {
    if (this.busy) this.suspended = true;
    this.clearNotice();
  }

  recheck(): void {
    if (this.busy) this.current();
  }

  clearNotice(): void {
    if (!this.notice) return;
    this.notice = "";
    this.editor.changed();
  }

  expireNotice(): void {
    this.notice = "";
  }

  private sample(db: AudioLevel, elapsed: number, allZero = false): void {
    this.clipElapsed = elapsed - this.segmentStart;
    if (db !== "duplicate" && elapsed - this.lastMeter >= 80) {
      this.lastMeter = elapsed;
      this.editor.meter(db, elapsed);
    }
    if (db === undefined) {
      this.uncertainClip = true;
      this.unreliableSince ??= this.lastProgress;
      this.stableSince = undefined;
      if (!this.manualOnly && elapsed - this.lastProgress >= 3000) {
        this.manualOnly = true;
        this.restoreLive = this.live;
        if (this.live) this.notice = manualNotice;
        this.live = false;
        this.editor.changed();
      }
    } else if (typeof db === "number") this.lastProgress = elapsed;
    if (elapsed >= Math.min(300, this.cap.max_duration_seconds) * 1000) {
      this.notice = "Recording stopped at the time limit";
      this.stop();
      return;
    }
    // Explicitly enabling Live starts its windows without losing Single
    // audio. Automatic clock recovery keeps the original deadline.
    const liveElapsed = this.clipElapsed - this.liveStart;
    if (this.live && liveElapsed >= 45_000) {
      this.segmentStart = elapsed;
      this.flush(true);
      return;
    }
    if (typeof db !== "number") return;
    // Keep short words spoken immediately after a stall. Only automatic
    // decisions need to wait for a continuous run of advancing samples.
    if (this.unreliableSince !== undefined && this.stableSince === undefined) {
      this.vad.recover(this.clipElapsed);
      this.stableSince = elapsed;
    }
    const decision = this.vad.sample(db, this.clipElapsed, allZero, liveElapsed);
    if (this.unreliableSince !== undefined) {
      if (elapsed - this.stableSince! < 240) return;
      this.unreliableSince = this.stableSince = undefined;
      if (this.manualOnly) {
        this.manualOnly = false;
        this.live = this.restoreLive;
        this.restoreLive = false;
        if (this.notice === manualNotice) this.notice = "";
        this.editor.changed();
      }
    }
    if (this.live && decision === "idle") {
      this.silenceStopped = true;
      this.notice = silenceNotice;
      this.flush(false);
    } else if (this.live && decision === "rotate") {
      this.segmentStart = elapsed;
      this.flush(true);
    }
  }

  stop(): void {
    if (this.capture === "recording" && this.current()) this.flush(false, true);
  }

  private interrupt(message: string): void {
    if (this.queue[0]?.replacing) {
      this.queue[0] = { error: message };
      this.notice = "";
    } else this.notice = message;
    this.recording?.close();
    this.endCapture();
    this.pump();
  }

  private flush(rotate: boolean, explicit = false): void {
    this.selectionChanged();
    if (!this.recording) return;
    if (this.notice === manualNotice) this.notice = "";
    const briefTail = this.submitted && this.clipElapsed < 400;
    const keepShortWord = explicit && !briefTail && (this.vad.hasEnergy || this.vad.allZeroOnly);
    if (this.live && !this.uncertainClip && !this.vad.voiced && !keepShortWord) {
      this.sawEmpty = true;
      this.interrupt(this.notice);
      return;
    }
    // Reserve the slot BEFORE requesting final data. onstop callbacks may
    // arrive out of order. Each slot (including capture) costs at most
    // max_bytes, so even a stalled upload retains at most 3 * max_bytes.
    const segment: Segment = this.replacing ? this.queue[0] : {};
    if (segment.replacing) {
      if (this.notice === replacementNotice) this.notice = "";
    } else this.queue.push(segment);
    this.submitted = true;
    this.clipElapsed = this.liveStart = 0;
    this.uncertainClip = false;
    if (rotate && this.queue.length === 3) {
      this.notice = "Recording stopped: too many phrases waiting";
      rotate = false;
    }
    const generation = this.generation;
    const result = this.recording.finish(rotate);
    this.vad = new DictationVAD();
    if (!rotate) this.endCapture();
    void result.then(audio => {
      if (audio.size > this.cap.max_bytes) throw new TranscriptionError("audio_too_large");
      segment.audio = audio;
    }).catch(error => {
      segment.error = error instanceof TranscriptionError ? error.message : "Recording interrupted.";
    }).then(() => { if (this.current(generation)) this.pump(); });
    this.pump();
  }

  private pump(): void {
    if (this.processing !== "idle" && this.processing !== "flushing") {
      this.editor.changed();
      return;
    }
    const segment = this.queue[0];
    if (segment?.replacing && this.capture !== "idle") return;
    if (!segment) {
      this.processing = "idle";
      if (this.capture === "idle") {
        if (this.sawEmpty && !this.hadTranscript && !this.discardedFailure && !this.silenceStopped) this.notice ||= emptyNotice;
        this.operation = undefined;
        this.coordinator.release(this);
      }
    } else if (segment.error) {
      this.fail(segment.error);
      return;
    } else if (!segment.audio) this.processing = "flushing";
    else {
      this.processing = "transcribing";
      void this.submit(segment.audio, this.generation);
    }
    this.editor.changed();
  }

  private async submit(audio: Blob, generation: number): Promise<void> {
    let text: string;
    try {
      text = normalizeComposedText(await this.upload(audio, this.operation!.signal, this.cap.remote)).trim();
    } catch (error) {
      if (!this.current(generation)) return;
      const failure = error instanceof TranscriptionError ? error : new TranscriptionError("network");
      if (failure.code === "speech_policy_changed") {
        try { sessionStorage.removeItem(consentKey); } catch { /* Storage unavailable. */ }
        this.cancel();
        this.notice = failure.message;
        this.editor.policyChanged?.();
        this.editor.changed();
        return;
      }
      if (!failure.retryable) this.queue[0].audio = undefined;
      this.fail(failure.message, failure.retryAfter);
      return;
    }
    if (!this.current(generation)) return;
    this.selectionChanged();
    this.queue[0].audio = undefined;
    if (!text) {
      if (this.replacing) {
        this.fail("No speech detected. Record a replacement or discard.");
        return;
      }
      this.sawEmpty = true;
      this.advance();
      return;
    }
    this.hadTranscript = true;
    const result = this.suspended ? undefined : this.editor.insert(text);
    if (result !== true) {
      this.issue = result;
      this.review = text;
      this.processing = "review";
      this.editor.changed();
    } else {
      this.target = this.editor.snapshot();
      this.advance();
    }
  }

  private fail(message: string, retryAfter = 0): void {
    this.issue = { message };
    this.processing = "failed";
    if (this.canRetry) {
      const now = Date.now();
      const retention = Math.max(60_000, retryAfter * 1000 + 30_000);
      this.retryAt = now + retryAfter * 1000;
      this.expiresAt = now + retention;
      this.retention = setTimeout(() => this.expire(), retention);
    }
    if (this.capture === "recording") this.stop();
    this.editor.changed();
  }

  private expire(): void {
    if (!this.canRetry || !this.current()) return;
    this.notice = "Failed recording expired.";
    this.suspended = true;
    this.advance();
  }

  retry(): void {
    if (!this.canRetry || Date.now() < this.retryAt || !this.current()) return;
    if (Date.now() >= this.expiresAt) return this.expire();
    clearTimeout(this.retention);
    this.processing = "idle";
    this.issue = undefined;
    this.pump();
  }

  accept(): void {
    if (this.processing !== "review" || !this.current()) return;
    this.notice = "";
    const result = this.editor.insert(this.review, this.issue?.allowOverride);
    if (result !== true) {
      this.issue = result;
      this.editor.changed();
      return;
    }
    this.target = this.editor.snapshot();
    this.advance();
  }

  discard(): void {
    if ((this.processing !== "review" && this.processing !== "failed") || !this.current()) return;
    this.notice = "";
    if (this.processing === "failed") {
      this.discardedFailure = true;
      if (this.queue.length > 1) this.suspended = true;
    }
    this.advance();
  }

  private advance(): void {
    clearTimeout(this.retention);
    this.queue.shift();
    this.processing = "idle";
    this.issue = undefined;
    this.review = "";
    this.pump();
  }

  cancel(notice = ""): void {
    this.generation++;
    this.operation?.abort();
    this.operation = undefined;
    this.recording?.close();
    this.endCapture();
    clearTimeout(this.retention);
    this.processing = "idle";
    this.queue = [];
    this.issue = undefined;
    this.notice = notice;
    this.review = "";
    this.coordinator.release(this);
    this.editor.changed();
  }
}
