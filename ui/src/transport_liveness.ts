export const TRANSPORT_LIVENESS_PREFIX = "PERSEA-LIVENESS/1 ";
export const TRANSPORT_LIVENESS_FRAME_BYTES = 55;
export const TRANSPORT_LIVENESS_CHALLENGE_MS = 10_000;
export const TRANSPORT_LIVENESS_PROOF_MS = 20_000;

const noncePattern = /^[0-9a-f]{32}$/;

export type TransportLivenessRuntime = Readonly<{
  now(): number;
  wallNow(): number;
  setTimeout(callback: () => void, delayMs: number): unknown;
  clearTimeout(handle: unknown): void;
  subscribeWake(callback: () => void): () => void;
}>;

export type TransportLivenessNonceSource = () => string;
export type ServerLivenessFrame =
  | Readonly<{ type: "ORDINARY" }>
  | Readonly<{ type: "PONG"; nonce: string }>
  | Readonly<{ type: "VIOLATION" }>;

export function decodeServerLivenessFrame(payload: string): ServerLivenessFrame {
  if (!payload.startsWith(TRANSPORT_LIVENESS_PREFIX)) return Object.freeze({ type: "ORDINARY" });
  if (payload.length !== TRANSPORT_LIVENESS_FRAME_BYTES) return Object.freeze({ type: "VIOLATION" });
  const verb = payload.slice(TRANSPORT_LIVENESS_PREFIX.length, TRANSPORT_LIVENESS_PREFIX.length + 4);
  const separator = payload[TRANSPORT_LIVENESS_PREFIX.length + 4];
  const nonce = payload.slice(TRANSPORT_LIVENESS_PREFIX.length + 5);
  if (verb !== "PONG" || separator !== " " || !noncePattern.test(nonce)) return Object.freeze({ type: "VIOLATION" });
  return Object.freeze({ type: "PONG", nonce });
}

export function encodeBrowserLivenessPing(nonce: string): string {
  if (!noncePattern.test(nonce)) throw new Error("transport liveness nonce unavailable");
  return `${TRANSPORT_LIVENESS_PREFIX}PING ${nonce}`;
}

export const secureTransportLivenessNonce: TransportLivenessNonceSource = () => {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  let nonce = "";
  for (const value of bytes) nonce += value.toString(16).padStart(2, "0");
  return nonce;
};

type LivenessWorkerFactory = (url: string) => Pick<Worker, "postMessage" | "terminate" | "addEventListener">;
type TimerEntry = {
  fn: () => void;
  delayMs: number;
  monoDueAt: number;
  wallDueAt: number;
  fallback?: ReturnType<typeof setTimeout>;
};

export function resolveLivenessWorkerURL(
  rawOverride?: string | null,
  baseHref?: string,
): string | undefined {
  if (rawOverride === undefined) {
    if (typeof document === "undefined" || typeof window === "undefined" || typeof Worker !== "function") return undefined;
  }
  const raw = (rawOverride !== undefined
    ? rawOverride
    : document.querySelector('meta[name="persea-liveness-worker"]')?.getAttribute("content")
  )?.trim();
  if (!raw || /[\s\r\n]/.test(raw)) return undefined;
  const base = baseHref ?? (typeof window !== "undefined" ? window.location.href : undefined);
  if (!base) return undefined;
  try {
    const origin = new URL(base).origin;
    const parsed = new URL(raw, base);
    if (parsed.origin !== origin || parsed.pathname !== "/liveness-worker.js") return undefined;
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return undefined;
  }
}

export class LivenessWorkerTimerPool {
  private worker?: Pick<Worker, "postMessage" | "terminate" | "addEventListener">;
  private workerReady = false;
  private disabled = false;
  private pageSuspended = false;
  private nextId = 1;
  private readonly entries = new Map<number, TimerEntry>();
  private idleTimer?: ReturnType<typeof setTimeout>;

  constructor(
    private readonly resolveURL: () => string | undefined = () => resolveLivenessWorkerURL(),
    private readonly createWorker: LivenessWorkerFactory = (url) => new Worker(url),
    private readonly nowMs: () => number = () => Date.now(),
    private readonly idleGraceMs = 2_000,
    private readonly monoNowMs: () => number = () => (
      typeof globalThis.performance?.now === "function" ? globalThis.performance.now() : this.nowMs()
    ),
  ) {}

  setTimeout(callback: () => void, delayMs: number): number {
    const id = this.nextId++;
    const delay = Number.isFinite(delayMs) ? Math.max(0, Math.floor(delayMs)) : 0;
    const monoDueAt = this.monoNowMs() + delay;
    const wallDueAt = this.nowMs() + delay;
    if (!this.disabled) this.ensureWorker();
    if (this.worker && this.workerReady) {
      this.clearIdleTimer();
      this.entries.set(id, { fn: callback, delayMs: delay, monoDueAt, wallDueAt });
      try {
        this.worker.postMessage({ type: "set", id, delayMs: delay });
        return id;
      } catch {
        this.fallbackAllToWindow();
        return id;
      }
    }
    if (this.worker) this.clearIdleTimer();
    const entry: TimerEntry = { fn: callback, delayMs: delay, monoDueAt, wallDueAt };
    this.entries.set(id, entry);
    this.armWindowFallback(id, entry, delay);
    return id;
  }

  clearTimeout(handle: unknown): void {
    if (typeof handle !== "number") return;
    const entry = this.entries.get(handle);
    if (!entry) return;
    this.entries.delete(handle);
    if (entry.fallback !== undefined) {
      globalThis.clearTimeout(entry.fallback);
      entry.fallback = undefined;
    }
    if (this.worker && this.workerReady) {
      try { this.worker.postMessage({ type: "clear", id: handle }); } catch { this.fallbackAllToWindow(); }
    }
    if (this.entries.size === 0) this.scheduleIdleTerminate();
  }

  suspendPage(): void {
    this.pageSuspended = true;
    this.terminateIfIdle();
  }

  resumePage(): void {
    this.pageSuspended = false;
  }

  terminateIfIdle(): void {
    if (this.entries.size > 0) return;
    this.clearIdleTimer();
    if (!this.worker) return;
    const old = this.worker;
    this.worker = undefined;
    this.workerReady = false;
    try { old.terminate(); } catch { /* already closed */ }
  }

  private armWindowFallback(id: number, entry: TimerEntry, delayMs: number): void {
    entry.fallback = globalThis.setTimeout(() => {
      const current = this.entries.get(id);
      if (current !== entry) return;
      entry.fallback = undefined;
      this.entries.delete(id);
      if (this.entries.size === 0) this.scheduleIdleTerminate();
      entry.fn();
    }, Math.max(0, Math.floor(delayMs)));
  }

  private ensureWorker(): void {
    if (this.worker || this.disabled) return;
    const url = this.resolveURL();
    if (!url) {
      this.disabled = true;
      return;
    }
    try {
      const worker = this.createWorker(url);
      this.workerReady = false;
      worker.addEventListener("message", (event: MessageEvent<{ type?: string; id?: number }>) => {
        if (this.worker !== worker) return;
        const msg = event.data;
        if (!msg || typeof msg !== "object") return;
        if (msg.type === "ready") {
          this.handleWorkerReady(worker);
          return;
        }
        if (msg.type !== "fire" || typeof msg.id !== "number") return;
        const entry = this.entries.get(msg.id);
        if (!entry) return;
        if (entry.fallback !== undefined) {
          globalThis.clearTimeout(entry.fallback);
          entry.fallback = undefined;
        }
        this.entries.delete(msg.id);
        if (this.entries.size === 0) this.scheduleIdleTerminate();
        entry.fn();
      });
      worker.addEventListener("error", (event: Event) => {
        if (this.worker !== worker) return;
        event.preventDefault?.();
        this.fallbackAllToWindow();
      });
      this.worker = worker;
    } catch {
      this.disabled = true;
    }
  }

  private remainingDelay(entry: TimerEntry, monoNow: number, wallNow: number): number {
    const monoRem = entry.monoDueAt - monoNow;
    const wallRem = entry.wallDueAt - wallNow;
    return Math.max(0, Math.min(entry.delayMs, Math.floor(Math.min(monoRem, wallRem))));
  }

  private handleWorkerReady(worker: Pick<Worker, "postMessage" | "terminate" | "addEventListener">): void {
    if (this.worker !== worker || this.workerReady) return;
    this.workerReady = true;
    if (this.entries.size === 0) {
      this.scheduleIdleTerminate();
      return;
    }
    const monoNow = this.monoNowMs();
    const wallNow = this.nowMs();
    for (const [id, entry] of this.entries.entries()) {
      if (entry.fallback !== undefined) {
        globalThis.clearTimeout(entry.fallback);
        entry.fallback = undefined;
      }
      const remaining = this.remainingDelay(entry, monoNow, wallNow);
      try {
        worker.postMessage({ type: "set", id, delayMs: remaining });
      } catch {
        this.fallbackAllToWindow();
        return;
      }
    }
  }

  private fallbackAllToWindow(): void {
    this.disabled = true;
    this.workerReady = false;
    this.clearIdleTimer();
    const old = this.worker;
    this.worker = undefined;
    if (old) {
      try { old.terminate(); } catch { /* already closed */ }
    }
    const monoNow = this.monoNowMs();
    const wallNow = this.nowMs();
    for (const [id, entry] of this.entries.entries()) {
      if (entry.fallback !== undefined) continue;
      this.armWindowFallback(id, entry, this.remainingDelay(entry, monoNow, wallNow));
    }
  }

  private scheduleIdleTerminate(): void {
    if (this.pageSuspended) {
      this.terminateIfIdle();
      return;
    }
    if (!this.worker || this.idleTimer !== undefined) return;
    this.idleTimer = globalThis.setTimeout(() => {
      this.idleTimer = undefined;
      this.terminateIfIdle();
    }, this.idleGraceMs);
  }

  private clearIdleTimer(): void {
    if (this.idleTimer === undefined) return;
    globalThis.clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
  }
}

const sharedLivenessTimerPool = new LivenessWorkerTimerPool();
if (typeof globalThis.addEventListener === "function") {
  globalThis.addEventListener("pagehide", () => {
    sharedLivenessTimerPool.suspendPage();
    globalThis.queueMicrotask?.(() => sharedLivenessTimerPool.terminateIfIdle());
  });
  globalThis.addEventListener("pageshow", () => {
    sharedLivenessTimerPool.resumePage();
  });
}

export const browserTransportLivenessRuntime: TransportLivenessRuntime = Object.freeze({
  now: () => globalThis.performance.now(),
  wallNow: () => Date.now(),
  setTimeout: (callback: () => void, delayMs: number) => sharedLivenessTimerPool.setTimeout(callback, delayMs),
  clearTimeout: (handle: unknown) => sharedLivenessTimerPool.clearTimeout(handle),
  subscribeWake: (callback: () => void) => {
    const focus = () => callback();
    const online = () => callback();
    const visible = () => { if (document.visibilityState === "visible") callback(); };
    globalThis.addEventListener("focus", focus);
    globalThis.addEventListener("online", online);
    document.addEventListener("visibilitychange", visible);
    return () => {
      globalThis.removeEventListener("focus", focus);
      globalThis.removeEventListener("online", online);
      document.removeEventListener("visibilitychange", visible);
    };
  },
});

export class TransportLiveness {
  private state: "IDLE" | "ACTIVE" | "RETIRED" = "IDLE";
  private timer?: unknown;
  private timerVersion = 0;
  private timerScheduledMonotonicAt?: number;
  private timerEvent?: "CHALLENGE" | "EXPIRY";
  private timerEventMonotonicAt?: number;
  private timerEventWallAt?: number;
  private unsubscribeWake?: () => void;
  private outstandingNonce?: string;
  private outstandingNonceEpoch = 0;
  private monotonicExpiresAt?: number;
  private wallExpiresAt?: number;
  private lastMonotonicNow?: number;
  private lastWallNow?: number;
  private wallReproofRequired = false;
  private wallStepEpoch = 0;

  constructor(
    private readonly sendText: (payload: string) => void,
    private readonly isOpen: () => boolean,
    private readonly onFailure: (reason: string) => void,
    private readonly runtime: TransportLivenessRuntime = browserTransportLivenessRuntime,
    private readonly nonceSource: TransportLivenessNonceSource = secureTransportLivenessNonce,
  ) {}

  start(): void {
    if (this.state !== "IDLE") return;
    this.state = "ACTIVE";
    this.unsubscribeWake = this.runtime.subscribeWake(() => this.evaluateExpiry());
    const observed = this.observeClocks();
    if (!observed) return;
    this.monotonicExpiresAt = observed.monotonic + TRANSPORT_LIVENESS_CHALLENGE_MS;
    this.wallExpiresAt = observed.wall + TRANSPORT_LIVENESS_CHALLENGE_MS;
    this.sendChallenge(observed);
  }

  retire(): void {
    if (this.state === "RETIRED") return;
    this.state = "RETIRED";
    this.clearTimer();
    this.unsubscribeWake?.();
    this.unsubscribeWake = undefined;
    this.outstandingNonce = undefined;
    this.outstandingNonceEpoch = 0;
    this.monotonicExpiresAt = undefined;
    this.wallExpiresAt = undefined;
    this.lastMonotonicNow = undefined;
    this.lastWallNow = undefined;
    this.wallReproofRequired = false;
    this.wallStepEpoch = 0;
  }

  receive(payload: string): "ORDINARY" | "CONSUMED" | "FAILED" {
    const decoded = decodeServerLivenessFrame(payload);
    if (decoded.type === "ORDINARY") return "ORDINARY";
    if (this.state !== "ACTIVE") return "FAILED";
    if (decoded.type !== "PONG" || decoded.nonce !== this.outstandingNonce) {
      this.fail("liveness_protocol");
      return "FAILED";
    }
    const observed = this.observeClocks();
    if (!observed) return "FAILED";
    if (this.expired(observed)) {
      this.fail("liveness_timeout");
      return "FAILED";
    }
    const answeredEpoch = this.outstandingNonceEpoch;
    this.outstandingNonce = undefined;
    if (this.wallReproofRequired && answeredEpoch < this.wallStepEpoch) {
      // This PONG answered a PING sent before the backward wall-clock step.
      // Issue a fresh challenge stamped at the current epoch before reopening INPUT.
      this.clearTimer();
      this.sendChallenge(observed);
      return this.state === "ACTIVE" ? "CONSUMED" : "FAILED";
    }
    this.wallReproofRequired = false;
    this.clearTimer();
    this.monotonicExpiresAt = observed.monotonic + TRANSPORT_LIVENESS_PROOF_MS;
    this.wallExpiresAt = observed.wall + TRANSPORT_LIVENESS_PROOF_MS;
    this.scheduleEvent(
      "CHALLENGE",
      observed.monotonic + TRANSPORT_LIVENESS_CHALLENGE_MS,
      observed.wall + TRANSPORT_LIVENESS_CHALLENGE_MS,
      observed,
    );
    return "CONSUMED";
  }

  beforeInput(): "ALLOW" | "REPROOF_PENDING" | "FAILED" {
    if (this.state !== "ACTIVE") return "FAILED";
    const observed = this.observeClocks();
    if (!observed) return "FAILED";
    if (this.expired(observed)) {
      this.fail("liveness_timeout");
      return "FAILED";
    }
    if (this.wallReproofRequired) {
      if (this.outstandingNonce === undefined) {
        this.sendChallenge(observed);
      } else {
        this.reconcileTimer(observed);
      }
      return this.state === "ACTIVE" ? "REPROOF_PENDING" : "FAILED";
    }
    this.reconcileTimer(observed);
    return this.state === "ACTIVE" ? "ALLOW" : "FAILED";
  }

  private sendChallenge(observed: Readonly<{ monotonic: number; wall: number }>): void {
    if (this.state !== "ACTIVE") return;
    if (this.expired(observed)) {
      this.fail("liveness_timeout");
      return;
    }
    this.monotonicExpiresAt = Math.min(this.monotonicExpiresAt!, observed.monotonic + TRANSPORT_LIVENESS_CHALLENGE_MS);
    this.wallExpiresAt = Math.min(this.wallExpiresAt!, observed.wall + TRANSPORT_LIVENESS_CHALLENGE_MS);
    if (!this.isOpen()) {
      this.fail("liveness_send_unavailable");
      return;
    }
    let nonce: string;
    let payload: string;
    try {
      nonce = this.nonceSource();
      payload = encodeBrowserLivenessPing(nonce);
      this.sendText(payload);
    } catch {
      this.fail("liveness_send_failed");
      return;
    }
    this.outstandingNonce = nonce;
    this.outstandingNonceEpoch = this.wallStepEpoch;
    this.scheduleEvent("EXPIRY", this.monotonicExpiresAt, this.wallExpiresAt, observed);
  }

  private evaluateExpiry(): void {
    if (this.state !== "ACTIVE") return;
    const observed = this.observeClocks();
    if (!observed) return;
    if (this.expired(observed)) {
      this.fail("liveness_timeout");
      return;
    }
    if (this.wallReproofRequired && this.outstandingNonce === undefined) {
      this.sendChallenge(observed);
      return;
    }
    this.reconcileTimer(observed);
  }

  private observeClocks(): Readonly<{ monotonic: number; wall: number }> | undefined {
    const monotonic = this.runtime.now();
    const wall = this.runtime.wallNow();
    if (!Number.isFinite(monotonic) || !Number.isFinite(wall)
      || (this.lastMonotonicNow !== undefined && monotonic < this.lastMonotonicNow)) {
      this.fail("liveness_clock_anomaly");
      return undefined;
    }
    if (this.lastWallNow !== undefined && wall < this.lastWallNow) {
      // A backward NTP/NITZ wall-clock adjustment must neither accept INPUT on
      // unproved wall time nor drop an otherwise healthy connection. Retain
      // the existing monotonic expiry, clamp wall deadlines conservatively to
      // the new wall origin, and require a fresh nonce PONG issued after this
      // step before INPUT.
      this.wallStepEpoch += 1;
      this.wallReproofRequired = true;
      if (this.monotonicExpiresAt !== undefined) {
        const remainingMonotonic = Math.max(0, this.monotonicExpiresAt - monotonic);
        this.wallExpiresAt = Math.min(this.wallExpiresAt ?? wall + remainingMonotonic, wall + remainingMonotonic);
      }
      if (this.timerEventMonotonicAt !== undefined) {
        const remainingEvent = Math.max(0, this.timerEventMonotonicAt - monotonic);
        this.timerEventWallAt = Math.min(this.timerEventWallAt ?? wall + remainingEvent, wall + remainingEvent);
      }
    }
    this.lastMonotonicNow = monotonic;
    this.lastWallNow = wall;
    return Object.freeze({ monotonic, wall });
  }

  private expired(observed: Readonly<{ monotonic: number; wall: number }>): boolean {
    return this.monotonicExpiresAt === undefined || this.wallExpiresAt === undefined
      || observed.monotonic >= this.monotonicExpiresAt || observed.wall >= this.wallExpiresAt;
  }

  private scheduleEvent(
    event: "CHALLENGE" | "EXPIRY",
    monotonicAt: number,
    wallAt: number,
    observed: Readonly<{ monotonic: number; wall: number }>,
  ): void {
    this.clearTimer();
    this.timerEvent = event;
    this.timerEventMonotonicAt = monotonicAt;
    this.timerEventWallAt = wallAt;
    this.reconcileTimer(observed);
  }

  private reconcileTimer(observed: Readonly<{ monotonic: number; wall: number }>): void {
    if (this.state !== "ACTIVE") return;
    const event = this.timerEvent;
    const eventMonotonicAt = this.timerEventMonotonicAt;
    const eventWallAt = this.timerEventWallAt;
    if (event === undefined || eventMonotonicAt === undefined || eventWallAt === undefined
      || this.monotonicExpiresAt === undefined || this.wallExpiresAt === undefined) {
      this.fail("liveness_timer_unavailable");
      return;
    }
    if (observed.monotonic >= eventMonotonicAt || observed.wall >= eventWallAt) {
      if (event === "EXPIRY") {
        this.fail("liveness_timeout");
        return;
      }
      this.clearTimer();
      this.sendChallenge(observed);
      return;
    }
    const effectiveMonotonicAt = Math.min(eventMonotonicAt, this.monotonicExpiresAt);
    const effectiveWallAt = Math.min(eventWallAt, this.wallExpiresAt);
    const delay = Math.max(0, Math.min(
      effectiveMonotonicAt - observed.monotonic,
      effectiveWallAt - observed.wall,
    ));
    const scheduledMonotonicAt = observed.monotonic + delay;
    if (this.timer !== undefined && this.timerScheduledMonotonicAt !== undefined
      && this.timerScheduledMonotonicAt <= scheduledMonotonicAt) return;
    this.cancelScheduledTimer();
    const version = ++this.timerVersion;
    this.timerScheduledMonotonicAt = scheduledMonotonicAt;
    this.timer = this.runtime.setTimeout(() => {
      if (this.state !== "ACTIVE" || this.timerVersion !== version) return;
      this.timer = undefined;
      this.timerScheduledMonotonicAt = undefined;
      this.timerVersion += 1;
      this.evaluateExpiry();
    }, delay);
  }

  private cancelScheduledTimer(): void {
    if (this.timer !== undefined) this.runtime.clearTimeout(this.timer);
    this.timer = undefined;
    this.timerScheduledMonotonicAt = undefined;
    this.timerVersion += 1;
  }

  private clearTimer(): void {
    this.cancelScheduledTimer();
    this.timerEvent = undefined;
    this.timerEventMonotonicAt = undefined;
    this.timerEventWallAt = undefined;
  }

  private fail(reason: string): void {
    if (this.state !== "ACTIVE") return;
    this.retire();
    this.onFailure(reason);
  }
}
