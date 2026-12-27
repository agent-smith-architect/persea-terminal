import type { SpeechCapability } from "./capabilities";
import { coordinatorFor, DictationController, type InsertionIssue } from "./dictation_controller";
import { planDictationInsertion } from "./dictation_insertion";
import { FULL_SCREEN_DRAWER } from "./docked_drawer_layout";
import { canRecord } from "./dictation_recorder";
import { clipboardIcon } from "./clipboard_icons";
import { bindTapActivation } from "./tap_activation";

interface EditorBindings {
  available(): boolean;
  scope(): string | undefined;
  generation(): number;
  hasControl?(): boolean;
  designated?(): boolean;
  authorityGeneration?(): number;
  fits?(value: string): InsertionIssue | undefined;
  changed?(): void;
}

interface UndoEdit {
  before: string;
  after: string;
  start: number;
  end: number;
}

// Both hosts already commit input events (including native historyUndo).
// The fallback dispatches the same event exactly once.
export class DictationBar {
  readonly mic: HTMLButtonElement;
  readonly element: HTMLDivElement;
  private readonly controller: DictationController;
  private readonly cleanups: (() => void)[] = [];
  private readonly listeners = new AbortController();
  private revision = 0;
  private generation = 0;
  private applying = false;
  private composing = false;
  private undo?: UndoEdit;
  private retryTimer?: ReturnType<typeof setTimeout>;
  private readonly render: () => void;

  constructor(private readonly area: HTMLTextAreaElement, cap: SpeechCapability, private readonly host: EditorBindings) {
    const doc = area.ownerDocument;
    const win = doc.defaultView!;
    const bar = this.element = doc.createElement("div");
    bar.className = "dictation-bar";
    const status = doc.createElement("span");
    status.className = "dictation-status";
    status.setAttribute("aria-live", "polite");
    const transcript = doc.createElement("span");
    transcript.className = "dictation-transcript";
    const countdown = doc.createElement("span");
    countdown.className = "dictation-countdown";
    const timer = doc.createElement("span");
    timer.className = "dictation-time";
    const meter = doc.createElement("meter");
    meter.setAttribute("aria-label", "Microphone level");
    const reduced = win.matchMedia("(prefers-reduced-motion: reduce)");
    const supported = canRecord(cap);
    const fullScreen = win.matchMedia(FULL_SCREEN_DRAWER);
    const accessible = () => {
      if (doc.hidden || doc.visibilityState === "hidden" || !area.isConnected || area.hidden || area.closest("[inert]")) return false;
      if (doc.querySelector('.ws-dashboard-overlay[data-open="true"]')) return false;
      const shell = doc.querySelector('.persea-quick-shell[data-open="true"][data-phone="true"]');
      if (shell && !shell.contains(area)) return false;
      const drawer = fullScreen.matches && doc.querySelector('.persea-docked-drawer[data-open="true"]');
      return !drawer || drawer.contains(area);
    };
    const eligible = () => supported && !area.readOnly && host.hasControl?.() !== false && host.available() && accessible();
    const available = () => eligible() && host.designated?.() !== false;
    const ctrl = this.controller = new DictationController(cap, coordinatorFor(doc), {
      available,
      snapshot: () => ({
        start: area.selectionStart, end: area.selectionEnd, draftRevision: this.revision,
        scopeGeneration: this.generation, storageScope: host.scope(), authorityGeneration: host.authorityGeneration?.(),
      }),
      insert: (text, confirmation) => this.insert(text, confirmation),
      changed: () => { this.render(); host.changed?.(); },
      meter: (db, elapsed) => {
        const seconds = Math.floor(elapsed / 1000);
        const clock = String(Math.floor(seconds / 60)).padStart(2, "0") + ":" + String(seconds % 60).padStart(2, "0");
        if (timer.textContent !== clock) timer.textContent = clock;
        meter.value = reduced.matches ? 0.5 : Math.max(0, Math.min(1, (db + 65) / 55));
      },
    });

    const cancelInaccessible = () => { if (ctrl.busy && !available()) ctrl.cancel(); };
    const observer = new MutationObserver(cancelInaccessible);
    let watching = false;
    const button = (id: string, label: string, action: () => void) => {
      const node = doc.createElement("button");
      node.type = "button";
      node.className = "dictation-" + id;
      node.textContent = label;
      // Cancels pointerdown before blur, keeping the owning selection
      // intact for both the initial snapshot and explicit review.
      // Pointerdown precedes focusin. Only a fresh Mic activation may
      // designate a sibling pane. The controller rechecks after focus.
      const canTap = () => id === "mic" && !ctrl.busy ? eligible() : available();
      this.cleanups.push(bindTapActivation(node, action, () => {}, canTap, () => host.generation() + this.generation));
      return node;
    };
    this.mic = button("mic", "Mic", () => {
      if (ctrl.capture === "recording") ctrl.stop();
      else {
        if (host.designated?.() === false) area.focus({ preventScroll: true });
        void ctrl.start();
      }
    });
    this.mic.replaceChildren(clipboardIcon("microphone"));
    const single = button("single", "Single", () => ctrl.setLive(false));
    const live = button("live", "Live", () => ctrl.setLive(true));
    live.title = "Insert each phrase after a pause";
    const stop = button("stop", "Stop", () => ctrl.stop());
    const cancel = button("cancel", "Cancel", () => ctrl.cancel());
    const retry = button("retry", "Retry", () => ctrl.retry());
    const again = button("again", "Record again", () => {
      if (!ctrl.canRecordAgain) return;
      ctrl.discard();
      void ctrl.start();
    });
    const accept = button("accept", "Insert here", () => ctrl.accept());
    const discard = button("discard", "Discard", () => ctrl.discard());
    const consent = button("confirm", "Continue", () => ctrl.confirmRemote());
    const undo = button("undo", "Undo dictation", () => this.undoLast());
    const dismiss = button("dismiss", "Dismiss", () => ctrl.cancel());
    bar.append(status, countdown, timer, meter, single, live, stop, consent, transcript, accept, retry, again, discard, cancel, undo, dismiss);

    this.render = () => {
      const focused = doc.activeElement;
      const recording = ctrl.capture === "recording";
      const disclosure = ctrl.capture === "disclosure";
      const review = ctrl.processing === "review";
      const failed = ctrl.processing === "failed";
      const busy = ctrl.busy;
      const newAction = (recording && stop.hidden) || (review && accept.hidden) || (failed && discard.hidden);
      if (watching !== busy) {
        watching = busy;
        if (busy) {
          for (let el: HTMLElement | null = area; el; el = el.parentElement) {
            observer.observe(el, { attributes: true, attributeFilter: ["inert"] });
          }
        } else observer.disconnect();
      }
      const message = [
        disclosure ? "Audio will be sent to a remote transcription service. Continue for this browser session?" : "",
        ctrl.capture === "requesting" ? "Waiting for microphone…" : "",
        recording ? "Recording" : "",
        ctrl.processing === "transcribing" ? "Transcribing…" : "",
        ctrl.processing === "flushing" ? "Finishing recording…" : "",
        review ? "Review transcript" : "",
        ctrl.notice, ctrl.error,
        failed && ctrl.canRetry && cap.remote ? "Retry may incur another charge." : "",
      ].filter(Boolean).join(" ");
      if (status.textContent !== message) status.textContent = message;
      status.hidden = !message;
      this.mic.setAttribute("aria-pressed", String(recording));
      this.mic.disabled = !supported || area.readOnly || host.hasControl?.() === false || (busy && !recording);
      this.mic.title = !supported ? "Dictation unavailable in this browser"
        : recording ? "Stop dictation" : ctrl.live ? "Dictate (Live)" : "Dictate (Single)";
      this.mic.setAttribute("aria-label", this.mic.title);
      single.setAttribute("aria-pressed", String(!ctrl.live));
      live.setAttribute("aria-pressed", String(ctrl.live));
      if (timer.hidden && recording) {
        timer.textContent = "00:00";
        meter.value = 0;
      }
      timer.hidden = meter.hidden = single.hidden = live.hidden = stop.hidden = !recording;
      consent.hidden = !disclosure;
      cancel.hidden = !busy || ctrl.canRecordAgain;
      again.hidden = !ctrl.canRecordAgain;
      discard.textContent = failed && !ctrl.canRetry ? "Dismiss" : "Discard";
      accept.hidden = transcript.hidden = !review;
      if (transcript.textContent !== ctrl.review) transcript.textContent = ctrl.review;
      discard.hidden = !(review || failed);
      retry.hidden = countdown.hidden = !ctrl.canRetry;
      clearTimeout(this.retryTimer);
      if (ctrl.canRetry) {
        const now = Date.now();
        const wait = ctrl.retryAt - now;
        retry.disabled = wait > 0;
        const remaining = Math.max(0, Math.ceil((ctrl.expiresAt - now) / 1000));
        countdown.textContent = (wait > 0 ? "Retry in " + Math.ceil(wait / 1000) + "s. " : "Retry available. ")
          + "Audio expires in " + remaining + "s.";
        this.retryTimer = setTimeout(this.render, wait > 0 ? Math.min(1000, wait) : 1000);
      }
      undo.hidden = busy || !this.undo;
      dismiss.hidden = busy || !ctrl.notice;
      bar.hidden = !busy && !ctrl.notice && !this.undo;

      // Preserve keyboard ownership when a focused action disappears.
      // Pointer taps that kept focus in the editor leave it there.
      const lostAction = focused instanceof HTMLButtonElement && bar.contains(focused)
        && (focused.hidden || focused.disabled || (focused === cancel && newAction));
      if ((focused === this.mic && this.mic.disabled) || lostAction) {
        const next = disclosure ? consent : review ? accept : ctrl.canRecordAgain ? again
          : failed ? (retry.hidden || retry.disabled ? discard : retry) : recording ? stop : busy ? cancel : area;
        if (accessible()) next.focus({ preventScroll: true });
      }
    };
    const { signal } = this.listeners;
    fullScreen.addEventListener("change", cancelInaccessible, { signal });
    const selection = () => {
      if (!this.applying && ctrl.busy) ctrl.selectionChanged();
    };
    area.addEventListener("selectionchange", selection, { signal });
    area.addEventListener("select", selection, { signal });
    doc.addEventListener("selectionchange", selection, { signal });
    area.addEventListener("compositionstart", () => { this.composing = true; this.edited(); }, { signal });
    area.addEventListener("compositionend", () => { this.composing = false; }, { signal });
    doc.addEventListener("visibilitychange", () => { if (doc.hidden || doc.visibilityState === "hidden") this.reset(); }, { signal });
    win.addEventListener("pagehide", () => this.reset(), { signal });
    this.render();
  }

  get busy(): boolean { return this.controller.busy; }

  syncAvailability(): void {
    if (this.area.readOnly || this.host.hasControl?.() === false) this.reset();
    else this.render();
  }

  cancelActive(): boolean {
    if (!this.busy) return false;
    this.controller.cancel();
    return true;
  }

  reset(): void {
    this.generation++;
    this.undo = undefined;
    this.composing = false;
    this.controller.live = false;
    this.controller.cancel();
  }

  destroy(): void {
    this.reset();
    this.listeners.abort();
    for (const cleanup of this.cleanups) cleanup();
  }

  edited(): void {
    this.revision++;
    if (this.applying) return;
    this.controller.edited();
    if (this.undo) {
      this.undo = undefined;
      this.render();
    }
  }

  private insert(text: string, confirmed = false): true | InsertionIssue {
    const area = this.area;
    const before = area.value;
    const start = area.selectionStart;
    const end = area.selectionEnd;
    const plan = planDictationInsertion(before, start, end, text);
    if (!plan || this.composing) return { message: "Finish editing before inserting." };
    const issue = this.host.fits?.(plan.next);
    if (issue && (!issue.allowOverride || !confirmed)) return issue;
    this.applying = true;
    try {
      const doc = area.ownerDocument;
      const revision = this.revision;
      if (doc.activeElement === area && area.value === before) {
        try { doc.execCommand("insertText", false, plan.replacement); } catch { /* use range API */ }
      }
      if (area.value === before && area.value !== plan.next) {
        area.setRangeText(plan.replacement, start, end, "end");
      }
      if (area.value !== plan.next) return { message: "Could not insert the transcript." };
      area.setSelectionRange(plan.caret, plan.caret);
      if (revision === this.revision) area.dispatchEvent(new Event("input", { bubbles: true }));
      // Retain a single bounded recovery step and never undo over typing.
      this.undo = before.length + plan.next.length <= 1_048_576 ? { before, after: plan.next, start, end } : undefined;
      return true;
    } finally { this.applying = false; }
  }

  private undoLast(): void {
    const undo = this.undo;
    if (!undo || this.busy || this.area.value !== undo.after) return;
    this.area.value = undo.before;
    this.area.setSelectionRange(undo.start, undo.end);
    this.area.dispatchEvent(new Event("input", { bubbles: true }));
  }
}
