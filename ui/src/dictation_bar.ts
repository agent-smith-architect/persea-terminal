import { currentSpeech, refreshSpeech, watchSpeech, type SpeechCapability } from "./capabilities";
import { coordinatorFor, DictationController, manualNotice, type InsertionIssue } from "./dictation_controller";
import { planDictationInsertion } from "./dictation_insertion";
import { FULL_SCREEN_DRAWER } from "./docked_drawer_layout";
import { canRecord } from "./dictation_recorder";
import { clipboardIcon } from "./clipboard_icons";
import { bindTapActivation } from "./tap_activation";

let transcriptId = 0;

interface EditorBindings {
  destination: "draft" | "note";
  starting?(): void;
  available(): boolean;
  scope(): string | undefined;
  generation(): number;
  hasControl?(): boolean;
  designated?(): boolean;
  designatePane?(): void;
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

// Native focusgroup and the fallback must never both handle a key.
function toolbarNavigation(bar: HTMLElement, signal: AbortSignal) {
  if ("focusGroup" in HTMLElement.prototype) return () => {};
  const buttons = Array.from(bar.querySelectorAll("button"));
  const available = () => buttons.filter(b => bar.contains(b) && !b.disabled && b.getClientRects().length);
  const rove = (preferred?: Element | null) => {
    const choices = available();
    const current = choices.find(b => b === bar.ownerDocument.activeElement)
      ?? choices.find(b => b === preferred) ?? choices[0];
    for (const b of buttons) {
      if (!bar.contains(b)) b.removeAttribute("tabindex");
      else b.tabIndex = b === current ? 0 : -1;
    }
  };
  bar.addEventListener("focusin", () => rove(), { signal });
  bar.addEventListener("keydown", event => {
    if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    const choices = available();
    const index = choices.findIndex(b => b === event.target);
    if (index < 0) return;
    const last = choices.length - 1;
    let target: number;
    if (event.key === "Home") target = 0;
    else if (event.key === "End") target = last;
    else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      const forward = (event.key === "ArrowRight") !== (getComputedStyle(bar).direction === "rtl");
      target = (index + (forward ? 1 : last)) % choices.length;
    } else return;
    event.preventDefault();
    event.stopPropagation();
    choices[target].focus({ preventScroll: true });
  }, { signal });
  return rove;
}

// Both hosts already commit input events (including native historyUndo).
// The fallback dispatches the same event exactly once.
export class DictationBar {
  readonly mic: HTMLButtonElement;
  readonly slot: HTMLDivElement;
  readonly normal: HTMLDivElement;
  readonly details: HTMLDivElement;
  readonly pill: HTMLDivElement;
  readonly undoButton: HTMLButtonElement;
  private reveal?: number;
  private readonly controller: DictationController;
  private readonly cleanups: (() => void)[] = [];
  private readonly listeners = new AbortController();
  private revision = 0;
  private generation = 0;
  private applying = false;
  private added = false;
  private settleUntil = 0;
  private composing = false;
  private undo?: UndoEdit;
  private retryTimer?: ReturnType<typeof setTimeout>;
  private readonly render: () => void;
  private readonly bar: HTMLElement;

  constructor(private readonly area: HTMLTextAreaElement, cap: SpeechCapability, private readonly host: EditorBindings) {
    const doc = area.ownerDocument;
    const win = doc.defaultView!;
    const slot = this.slot = doc.createElement("div");
    slot.className = "dictation-slot";
    const normal = this.normal = doc.createElement("div");
    normal.className = "dictation-normal";
    const details = this.details = doc.createElement("div");
    details.className = "dictation-details";
    details.setAttribute("role", "region");
    details.setAttribute("aria-label", "Dictation details");
    const pill = this.pill = doc.createElement("div");
    pill.className = "dictation-pill";
    const noticeText = doc.createElement("span");
    noticeText.setAttribute("aria-hidden", "true");
    const bar = this.bar = doc.createElement("div");
    bar.setAttribute("role", "toolbar");
    bar.setAttribute("aria-label", "Dictation");
    bar.setAttribute("focusgroup", "toolbar wrap");
    bar.className = "dictation-bar";
    const status = doc.createElement("span");
    status.className = "dictation-status";
    status.setAttribute("aria-live", "polite");
    slot.append(normal, bar, status);
    const transcript = doc.createElement("span");
    transcript.className = "dictation-transcript";
    transcript.id = "dictation-transcript-" + ++transcriptId;
    const countdown = doc.createElement("span");
    countdown.className = "dictation-countdown";
    const timer = doc.createElement("span");
    timer.className = "dictation-time";
    const meter = doc.createElement("meter");
    meter.setAttribute("aria-label", "Microphone level");
    const reduced = win.matchMedia("(prefers-reduced-motion: reduce)");
    let capability = currentSpeech(doc, cap);
    let supported = !!capability && canRecord(capability);
    const fullScreen = win.matchMedia(FULL_SCREEN_DRAWER);
    const accessible = () => {
      if (doc.hidden || doc.visibilityState === "hidden" || !area.isConnected || area.hidden || area.closest("[inert]")) return false;
      const cell = area.closest<HTMLElement>(".ws-cell[data-ws-surface]");
      if (cell && cell.dataset.wsSurface !== "live") return false;
      if (doc.querySelector('.ws-dashboard-overlay[data-open="true"]')) return false;
      const shell = doc.querySelector('.persea-quick-shell[data-open="true"][data-phone="true"]');
      if (shell && !shell.contains(area)) return false;
      const drawers = doc.querySelectorAll<HTMLElement>('.persea-docked-drawer[data-open="true"]');
      if (!drawers.length) return true;
      if (Array.from(drawers).some(d => d.contains(area))) return true;
      if (fullScreen.matches) return false;
      const container = slot.closest<HTMLElement>(".persea-unified-composer-dock")?.parentElement;
      if (!container) return true;
      const pane = container.getBoundingClientRect();
      if (!(pane.width > 0)) return true;
      let left = pane.left;
      let right = pane.right;
      for (const drawer of drawers) {
        // Measure layout dimensions rather than getBoundingClientRect() so
        // an entrance translateX animation cannot overestimate exposed width.
        const width = drawer.offsetWidth;
        const top = drawer.offsetTop;
        const bottom = top + drawer.offsetHeight;
        if (!(width > 0) || bottom <= pane.top || top >= pane.bottom) continue;
        if (drawer.dataset.side === "left") left = Math.max(left, width);
        else right = Math.min(right, win.innerWidth - width);
      }
      return (left <= pane.left && right >= pane.right) || right - left >= 156;
    };
    const editable = () => !area.readOnly && host.available() && accessible();
    const eligible = () => supported && editable();
    const available = () => eligible() && host.designated?.() !== false;
    const ctrl = this.controller = new DictationController(capability ?? cap, coordinatorFor(doc), {
      policyChanged: () => { void refreshSpeech(doc); },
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
        timer.toggleAttribute("data-warning", seconds >= Math.min(300, (capability ?? cap).max_duration_seconds) - 30);
        meter.value = db === undefined || db <= -100 ? 0
          : reduced.matches ? (db >= -35 ? 1 : 0.5) : Math.max(0, Math.min(1, (db + 65) / 55));
      },
    });

    const cancelInaccessible = () => {
      if (ctrl.busy && area.readOnly) this.reset();
      else if (ctrl.busy && !available()) ctrl.cancel();
    };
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
      // designate a sibling pane. The controller rechecks after designation.
      const canTap = () => id === "dismiss" ? accessible()
        : id === "undo" ? editable() && host.designated?.() !== false
        : id === "mic" && !ctrl.busy ? host.hasControl?.() !== false && eligible() : available();
      this.cleanups.push(bindTapActivation(node, event => {
        if (id === "dismiss" || !this.blocksTap(event)) action();
      }, () => {}, canTap, () => host.generation() + this.generation));
      return node;
    };
    let handoff = false;
    const mic = this.mic = button("mic", "Mic", () => {
      if (ctrl.busy) return;
      const fromOtherFocus = doc.activeElement !== area && doc.activeElement !== mic;
      handoff = host.designated?.() === false || fromOtherFocus;
      if (host.designated?.() === false) host.designatePane?.();
      void ctrl.start();
      if (handoff && ctrl.busy && available()) {
        // Keep physical keys (Escape, Ctrl+Enter) out of any focused terminal
        // without focusing the textarea (which would summon a touch keyboard).
        const target = ctrl.capture === "disclosure" ? consent : cancel;
        target.focus({ preventScroll: true });
      }
    });
    const badge = doc.createElement("span");
    badge.className = "dictation-badge";
    badge.textContent = "LIVE";
    mic.replaceChildren(clipboardIcon("microphone"), badge);
    const undo = this.undoButton = button("undo", "↶", () => this.undoLast());
    undo.hidden = true;
    undo.setAttribute("aria-label", undo.title = "Undo dictation");

    const cancel = button("cancel", "", () => ctrl.cancel());
    const cancelLabel = doc.createElement("span");
    cancelLabel.textContent = "Cancel";
    cancel.append(cancelLabel);
    const cancelAll = button("cancel-all", "Cancel all", () => ctrl.cancel());
    cancel.setAttribute("aria-label", cancel.title = "Cancel dictation");
    const mode = doc.createElement("div");
    mode.className = "dictation-mode";
    mode.setAttribute("role", "group");
    mode.setAttribute("aria-label", "Recording mode");
    const single = button("single", "Single", () => ctrl.setLive(false));
    const live = button("live", "Live", () => {
      // Below 320px Live is the sole toggle, otherwise a segmented pair.
      ctrl.setLive(single.getClientRects().length ? true : !ctrl.live);
    });
    mode.append(single, live);
    const stop = button("stop", "", () => ctrl.stop());
    stop.setAttribute("aria-label", stop.title = "Stop dictation");
    const label = doc.createElement("span");
    label.textContent = "Stop";
    stop.append(label);
    const levels = doc.createElement("span");
    levels.className = "dictation-levels";
    timer.setAttribute("role", "timer");
    const processing = doc.createElement("span");
    processing.className = "dictation-processing";
    processing.setAttribute("role", "img");
    processing.setAttribute("aria-label", "Processing recorded speech");
    levels.append(meter, timer, processing);
    const progress = doc.createElement("span");
    progress.className = "dictation-progress";
    const retry = button("retry", "Retry", () => ctrl.retry());
    const again = button("again", "Redo", () => ctrl.recordAgain());
    again.setAttribute("aria-label", again.title = "Record again");
    const accept = button("accept", "Add to " + host.destination, () => ctrl.accept());
    const discard = button("discard", "Discard", () => ctrl.discard());
    const consent = button("confirm", "Continue", () => ctrl.confirmRemote());
    const dismiss = button("dismiss", "×", () => ctrl.clearNotice());
    dismiss.setAttribute("aria-label", "Dismiss");
    pill.append(noticeText, dismiss);
    const explanation = doc.createElement("span");
    explanation.className = "dictation-explanation";
    explanation.id = transcript.id + "-explanation";
    consent.setAttribute("aria-describedby", explanation.id);
    details.append(explanation, transcript, countdown);
    bar.append(cancel, cancelAll, discard, progress, mode, stop, levels, consent, accept, retry, again);
    const { signal } = this.listeners;
    // Block a second physical tap on the replacement layer, including
    // native popover and pointerdown actions. Keyboard and AT clicks pass.
    const block = (event: Event) => {
      if (!this.blocksTap(event)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    slot.addEventListener("pointerdown", block, { capture: true, signal });
    slot.addEventListener("click", block, { capture: true, signal });
    const rove = toolbarNavigation(bar, signal);
    let singleFocused = false;
    single.addEventListener("focus", () => { singleFocused = true; }, { signal });
    single.addEventListener("blur", () => {
      if (single.getClientRects().length) singleFocused = false;
    }, { signal });
    let discardFocused = false;
    discard.addEventListener("focus", () => { discardFocused = true; }, { signal });
    discard.addEventListener("blur", () => {
      if (discard.getClientRects().length) discardFocused = false;
    }, { signal });
    // In a split under four touch targets wide, keep Cancel all and the
    // primary action pinned. The head-only Discard stays with the preview
    // instead of intruding into the restored Insert target.
    const placeDiscard = () => {
      const inDetails = host.destination === "draft" && !cancelAll.hidden && slot.clientWidth < 176;
      if (inDetails === details.contains(discard)) return;
      const focused = doc.activeElement === discard || (discardFocused && doc.activeElement === doc.body);
      if (inDetails) {
        discard.removeAttribute("tabindex");
        details.prepend(discard);
      } else {
        cancelAll.after(discard);
        rove(focused ? discard : bar.querySelector('[tabindex="0"]'));
      }
      if (focused && !discard.hidden) discard.focus({ preventScroll: true });
      if (!focused) discardFocused = false;
    };
    // Moving a button changes the size of the observed editor. Schedule
    // that write outside ResizeObserver's delivery loop.
    let resizeFrame = 0;
    const clampFloating = () => {
      const dock = slot.closest(".persea-unified-composer-dock") ?? slot;
      const topLimit = win.visualViewport?.offsetTop ?? 0;
      const available = Math.max(24, Math.floor(dock.getBoundingClientRect().top - topLimit - 8));
      details.style.setProperty("--dictation-float-max", available + "px");
    };
    const clampPill = () => {
      if (pill.hidden || host.destination !== "draft") return;
      const dock = slot.closest(".persea-unified-composer-dock");
      const viewport = win.visualViewport;
      if (!dock || !viewport) return;
      const bounds = dock.getBoundingClientRect();
      const right = Math.max(0, bounds.right - viewport.offsetLeft - viewport.width);
      const left = Math.max(0, viewport.offsetLeft - bounds.left);
      pill.style.setProperty("--pill-right", right + "px");
      pill.style.setProperty("--pill-left", left + "px");
      const bottom = Math.min(bounds.top, viewport.offsetTop + viewport.height) - 6;
      const top = Math.max(viewport.offsetTop, bottom - pill.offsetHeight);
      pill.style.bottom = `calc(100% + ${bounds.top - top - pill.offsetHeight}px)`;
    };
    let noticeTimer: number | undefined;
    let previousPill = "";
    const showPill = (text: string, pending: boolean) => {
      const duration = !pending && text === ctrl.notice ? ctrl.noticeDuration : 0;
      const key = text ? `${pending ? "p:" : duration ? `t:${duration}:` : "w:"}${text}` : "";
      if (previousPill === key) return;
      previousPill = key;
      win.clearTimeout(noticeTimer);
      noticeTimer = undefined;
      pill.hidden = !text;
      noticeText.textContent = text;
      dismiss.hidden = !text || pending || !!duration;
      pill.toggleAttribute("data-warning", !dismiss.hidden);
      clampPill();
      if (duration) noticeTimer = win.setTimeout(() => {
        // A visual timeout must not interrupt the polite announcement.
        noticeTimer = undefined;
        ctrl.expireNotice();
        pill.hidden = true;
        previousPill = "";
      }, duration);
    };
    pill.hidden = dismiss.hidden = true;
    this.cleanups.push(() => win.clearTimeout(noticeTimer));
    const revealDetails = () => {
      if (this.reveal !== undefined) win.cancelAnimationFrame(this.reveal);
      this.reveal = win.requestAnimationFrame(() => {
        this.reveal = undefined;
        const body = details.parentElement;
        if (!body || details.hidden) return;
        const bounds = body.getBoundingClientRect();
        const floating = host.destination === "draft" && (bounds.height < 40 || body.closest("[data-tight]") !== null);
        details.toggleAttribute("data-floating", floating);
        if (floating) clampFloating();
        else details.style.removeProperty("--dictation-float-max");
        if (floating || details.scrollHeight > details.clientHeight) details.tabIndex = 0;
        else details.removeAttribute("tabindex");
        if (floating) return;
        const rect = details.getBoundingClientRect();
        const delta = Math.min(rect.top - bounds.top, Math.max(0, rect.bottom - bounds.bottom));
        if (delta) body.scrollTop += delta;
      });
    };
    const resize = new ResizeObserver(entries => {
      cancelInaccessible();
      clampPill();
      if (!details.hidden && entries.some(entry => entry.target === details.parentElement || entry.target === details)) revealDetails();
      if (bar.hidden) return;
      if ((!cancelAll.hidden || details.contains(discard)) && !resizeFrame) resizeFrame = win.requestAnimationFrame(() => {
        resizeFrame = 0;
        placeDiscard();
        rove(doc.activeElement === discard && bar.contains(discard) ? discard : bar.querySelector('[tabindex="0"]'));
      });
      if (ctrl.capture === "recording" && !single.getClientRects().length) {
        if (singleFocused && (doc.activeElement === single || doc.activeElement === doc.body)) {
          (live.disabled ? stop : live).focus({ preventScroll: true });
        }
        singleFocused = false;
        if (single.tabIndex === 0) rove(live);
      } else rove(bar.querySelector('[tabindex="0"]'));
    });
    resize.observe(slot);
    resize.observe(details);
    resize.observe(pill);
    this.cleanups.push(() => {
      resize.disconnect();
      win.cancelAnimationFrame(resizeFrame);
    });
    let previousDetail = "";
    let previousAction: HTMLButtonElement | string = mic;
    let requesting = false;
    this.render = () => {
      const focused = doc.activeElement;
      const recording = ctrl.capture === "recording";
      const disclosure = ctrl.capture === "disclosure";
      const review = ctrl.processing === "review";
      const failed = ctrl.processing === "failed";
      const busy = ctrl.busy;
      // Recording can give way to a consequential action while still busy,
      // and an ordinary review accept can escalate to a storage override.
      const primary = recording ? stop : disclosure ? consent : review ? accept
        : failed ? (ctrl.canRetry ? retry : again) : busy ? cancel : mic;
      const override = review && ctrl.allowOverride;
      const actionKey: HTMLButtonElement | string = primary === accept && override ? "override" : primary;
      if (actionKey !== previousAction) this.settleUntil = performance.now() + 350;
      previousAction = actionKey;
      if (watching !== busy) {
        if (busy) {
          this.added = false;
          host.starting?.();
        } else {
          singleFocused = false;
          discardFocused = false;
        }
        watching = busy;
        if (busy) {
          for (let el: HTMLElement | null = area; el; el = el.parentElement) {
            observer.observe(el, { attributes: true, attributeFilter: ["inert", "readonly", "data-ws-surface"] });
          }
        } else observer.disconnect();
      }

      const pending = recording && review;
      const detail = disclosure ? "disclosure" : review && !recording ? (override ? "review-override" : "review")
        : failed ? "failed" : "";
      const notice = !capability && ctrl.notice ? "Speech policy changed. Dictation is unavailable. Reload to check again." : ctrl.notice;
      const description = pending ? "Review pending — press Stop." : [
        disclosure ? "Audio will be sent to a remote transcription service. Continue for this browser session?" : "",
        review && !override ? `Review the transcript before adding it to your ${host.destination} at the current selection.` : "",
        ctrl.error,
        notice,
        failed && ctrl.canRetry && capability?.remote ? "Retry may incur another charge." : "",
      ].filter(Boolean).join(" ");
      const phase = ctrl.capture === "requesting" ? "Waiting for microphone…"
        : ctrl.processing === "transcribing" ? "Transcribing…"
        : ctrl.processing === "flushing" ? "Finishing recording…" : "";
      const completion = !busy && this.added ? (this.undo ? "Dictation added. Undo available." : "Dictation added.") : "";
      const message = [recording ? "Recording" : phase, description, completion].filter(Boolean).join(" ");
      if (status.textContent !== message) status.textContent = message;
      if (detail && explanation.textContent !== description) explanation.textContent = description;
      showPill(detail ? "" : description, pending);
      progress.hidden = recording || !phase;
      progress.textContent = phase;
      processing.hidden = !recording || !phase;
      bar.toggleAttribute("data-recording", recording);
      levels.title = phase;
      // Reconnecting blocks fresh captures, including Redo, while keeping
      // Stop, Retry and explicit review available for the existing draft.
      const canStart = supported && !area.readOnly && host.hasControl?.() !== false;
      again.disabled = consent.disabled = !canStart;
      mic.disabled = !canStart || busy;
      mic.title = !capability ? "Dictation unavailable. Reload to check speech policy."
        : !supported ? "Dictation unavailable in this browser" : ctrl.live ? "Dictate (Live)" : "Dictate (Single)";
      mic.setAttribute("aria-label", mic.title);
      badge.hidden = !ctrl.live;
      single.setAttribute("aria-pressed", String(!ctrl.live));
      live.setAttribute("aria-pressed", String(ctrl.live));
      live.disabled = recording && ctrl.replacing;
      live.toggleAttribute("data-unavailable", recording && ctrl.manualOnly);
      live.title = live.disabled ? "Record one replacement phrase" : ctrl.manualOnly ? manualNotice : "Insert each phrase after a pause";
      if (stop.hidden && recording) {
        timer.textContent = "00:00";
        timer.toggleAttribute("data-warning", (capability ?? cap).max_duration_seconds <= 30);
        meter.value = 0;
      }
      levels.hidden = mode.hidden = stop.hidden = !recording;
      consent.hidden = !disclosure;
      cancel.hidden = !busy || (!recording && (failed || review));
      cancelAll.hidden = recording || !(review || failed) || !ctrl.hasQueuedPhrases;
      again.hidden = !ctrl.canRecordAgain;
      discard.textContent = failed && !ctrl.canRetry && !ctrl.hasQueuedPhrases ? "Dismiss" : "Discard";
      accept.hidden = !review || recording;
      accept.textContent = override ? "Add anyway" : "Add to " + host.destination;
      accept.setAttribute("aria-describedby", explanation.id + " " + transcript.id);
      transcript.hidden = !review || recording;
      if (transcript.textContent !== ctrl.review) transcript.textContent = ctrl.review;
      discard.hidden = recording || !(review || failed);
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
      if (!undo.hidden && !this.undo) this.settleUntil = performance.now() + 350;
      undo.hidden = busy || !this.undo;
      details.hidden = !detail;
      if (!detail) {
        details.removeAttribute("tabindex");
        details.removeAttribute("data-floating");
        details.style.removeProperty("--dictation-float-max");
      }
      normal.hidden = busy;
      bar.hidden = !busy;
      placeDiscard();
      if (detail !== previousDetail) {
        previousDetail = detail;
        if (detail) {
          details.scrollTop = 0;
          if (details.parentElement) resize.observe(details.parentElement);
          revealDetails();
        } else if (details.parentElement) resize.unobserve(details.parentElement);
      }
      const next = disclosure ? (canStart ? consent : cancel) : recording ? stop : review ? accept
        : ctrl.canRecordAgain && canStart ? again
        : failed ? (retry.hidden || retry.disabled ? discard : retry) : busy ? cancel : handoff && !mic.disabled ? mic : area;
      // Only move keyboard focus when its action is replaced. A pointer
      // tap must neither blur the editor nor summon a software keyboard.
      const transfer = focused instanceof HTMLButtonElement && (
        (focused === discard && discard.hidden) || (focused === mic && busy)
        || (focused === undo && undo.hidden) || (focused === dismiss && dismiss.hidden)
        || (bar.contains(focused) && (focused.closest("[hidden]") || focused.disabled
          || (requesting && recording && focused === cancel))));
      requesting = ctrl.capture === "requesting";
      if (busy) rove(next);
      // A pane that just lost designation must not reclaim it via focusin.
      if (transfer && editable() && host.designated?.() !== false) next.focus({ preventScroll: true });
      if (!busy) handoff = false;
    };
    watchSpeech(doc, signal, next => {
      this.generation++;
      capability = next;
      supported = !!next && canRecord(next);
      if (next) ctrl.updateCapability(next);
      this.render();
    });
    fullScreen.addEventListener("change", cancelInaccessible, { signal });
    const viewportChange = () => {
      cancelInaccessible();
      clampPill();
      if (!details.hidden && details.hasAttribute("data-floating")) clampFloating();
    };
    win.addEventListener("resize", cancelInaccessible, { signal });
    win.visualViewport?.addEventListener("resize", viewportChange, { signal });
    win.visualViewport?.addEventListener("scroll", viewportChange, { signal });
    const selection = () => {
      if (!this.applying && ctrl.busy) ctrl.selectionChanged();
    };
    area.addEventListener("selectionchange", selection, { signal });
    area.addEventListener("select", selection, { signal });
    doc.addEventListener("selectionchange", selection, { signal });
    area.addEventListener("compositionstart", () => { this.composing = true; this.edited(); }, { signal });
    area.addEventListener("compositionend", () => { this.composing = false; }, { signal });
    doc.addEventListener("visibilitychange", () => {
      if (ctrl.busy && (doc.hidden || doc.visibilityState === "hidden")) {
        ctrl.cancel("Dictation canceled because the page was hidden.");
      }
    }, { signal });
    win.addEventListener("pagehide", () => this.reset(), { signal });
    this.render();
  }

  blocksTap(event: Event): boolean {
    if (event.target instanceof Element && event.target.closest(".dictation-single, .dictation-live")) return false;
    return performance.now() < this.settleUntil && (event.type.startsWith("pointer")
      || (event.type === "click" && (event as MouseEvent).detail > 0));
  }

  consumeEscape(): boolean {
    // Consume Escape without closing the editor over a result awaiting a choice.
    if (!this.busy) return false;
    if (this.controller.capture !== "idle" || this.controller.processing === "flushing"
      || this.controller.processing === "transcribing") this.controller.cancel();
    return true;
  }

  get inserting(): boolean { return this.applying; }
  get busy(): boolean { return this.controller.busy; }
  clearNotice(): void { this.controller.clearNotice(); }

  syncAvailability(reconnecting = false): void {
    if (this.area.readOnly || (!reconnecting && this.host.hasControl?.() === false)) return this.reset();
    // An upload may finish before the next socket generation even opens.
    if (reconnecting && this.busy) this.controller.suspendPlacement();
    this.render();
  }

  /** Puts focus back in the bar, whose keys cancel or finish the recording. */
  focusControls(): void {
    if (!this.busy) return;
    const visibleEnabled = (root: HTMLElement) => Array.from(root.querySelectorAll<HTMLButtonElement>("button"))
      .filter((b) => !b.disabled && !b.hidden && b.getClientRects().length > 0);
    const inBar = visibleEnabled(this.bar);
    const target = inBar.find((b) => b.tabIndex === 0) ?? inBar[0] ?? visibleEnabled(this.details)[0];
    target?.focus({ preventScroll: true });
  }

  cancelActive(): boolean {
    if (!this.busy) return false;
    this.controller.cancel();
    return true;
  }

  reset(): void {
    this.generation++;
    this.added = false;
    this.undo = undefined;
    this.composing = false;
    this.controller.cancel();
    if (this.controller.live) {
      this.controller.live = false;
      this.render();
    }
  }

  destroy(): void {
    this.reset();
    this.listeners.abort();
    if (this.reveal !== undefined) this.area.ownerDocument.defaultView?.cancelAnimationFrame(this.reveal);
    for (const cleanup of this.cleanups) cleanup();
  }

  edited(): void {
    this.revision++;
    if (this.applying) return;
    this.added = false;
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
    if (plan.next === before) {
      if (start !== plan.caret || end !== plan.caret) area.setSelectionRange(plan.caret, plan.caret);
      return true;
    }
    const issue = this.host.fits?.(plan.next);
    if (issue && (!issue.allowOverride || !confirmed)) return issue;
    const scrollTop = area.scrollTop;
    const follow = end === before.length && scrollTop + area.clientHeight >= area.scrollHeight - 24;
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
      // Native insertion can scroll the caret even when reading older text.
      area.scrollTop = follow ? area.scrollHeight : scrollTop;
      if (!follow) {
        // Firefox can reveal the caret on the next frame even after a range edit.
        const inserted = this.revision;
        doc.defaultView?.requestAnimationFrame(() => {
          if (this.revision === inserted && area.selectionEnd === plan.caret) area.scrollTop = scrollTop;
        });
      }
      // Retain a single bounded recovery step and never undo over typing.
      this.added = true;
      this.undo = before.length + plan.next.length <= 1_048_576 ? { before, after: plan.next, start, end } : undefined;
      return true;
    } finally { this.applying = false; }
  }

  private undoLast(): void {
    const undo = this.undo;
    if (!undo || this.busy || this.area.value !== undo.after) return;
    this.applying = true;
    this.undo = undefined;
    this.added = false;
    this.controller.notice = "";
    try {
      this.area.value = undo.before;
      this.area.setSelectionRange(undo.start, undo.end);
      this.area.dispatchEvent(new Event("input", { bubbles: true }));
    } finally {
      this.applying = false;
      this.render();
      this.host.changed?.();
    }
  }
}
