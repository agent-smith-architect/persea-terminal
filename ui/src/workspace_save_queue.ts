import { parseWorkspaceTree, serializeWorkspace, type WorkspaceNode } from "./workspace_model";
import {
  WorkspaceAPIError,
  type WorkspaceMetadataInput,
  type WorkspaceRecord,
} from "./workspace_api";

export const DEFAULT_RETRY_DELAYS_MS: readonly number[] = Object.freeze([1000, 2000, 4000, 8000, 16000, 30000]);
export const PENDING_WORKSPACE_RECOVERY_KEY = "persea-ws-pending-recovery-v1";
const MAX_PENDING_RECOVERY_WORKSPACES = 8;
const MAX_PENDING_RECOVERY_UNCONFIRMED = 8;
const MAX_PENDING_RECOVERY_BYTES = 128 * 1024;

export type WorkspaceSnapshot = Readonly<{
  name: string;
  description: string;
  tags: readonly string[];
  tree: WorkspaceNode;
}>;

export type WorkspacePendingRecovery = Readonly<{
  workspaceId: string;
  baseName: string;
  baseRevision: number;
  desired: WorkspaceSnapshot;
  unconfirmed: readonly WorkspaceSnapshot[];
}>;

export type WorkspaceSaveQueueState =
  | Readonly<{ kind: "saved"; savedDurationMs?: number }>
  | Readonly<{ kind: "pending" }>
  | Readonly<{ kind: "saving" }>
  | Readonly<{ kind: "retrying"; attempt: number; nextDelayMs: number }>
  | Readonly<{ kind: "conflict"; current?: WorkspaceRecord }>
  | Readonly<{ kind: "failed"; reason: "refused" | "deleted" | "capacity" }>;

export type WorkspaceSaveQueueCallbacks = Readonly<{
  onStateChange?: (state: WorkspaceSaveQueueState) => void;
  onAck?: (record: WorkspaceRecord, body: WorkspaceSnapshot, durationMs: number) => void;
  onNameTaken?: (takenName: string, restoredName: string, owner: WorkspaceRecord) => void;
  isHidden?: () => boolean;
  onIdle?: () => void;
}>;

export type WorkspaceSaveQueueDeps = Readonly<{
  update: (
    record: Pick<WorkspaceRecord, "workspaceId" | "revision">,
    name: string,
    tree: WorkspaceNode,
    meta: WorkspaceMetadataInput,
  ) => Promise<WorkspaceRecord>;
  onStateChange?: (state: WorkspaceSaveQueueState) => void;
  onAck?: (record: WorkspaceRecord, body: WorkspaceSnapshot, durationMs: number) => void;
  onNameTaken?: (takenName: string, restoredName: string, owner: WorkspaceRecord) => void;
  onIdle?: () => void;
  now?: () => number;
  setTimeout?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeout?: (id: ReturnType<typeof setTimeout>) => void;
  isHidden?: () => boolean;
  retryDelaysMs?: readonly number[];
}>;

export function snapshotOfRecord(record: WorkspaceRecord): WorkspaceSnapshot {
  return Object.freeze({
    name: record.name,
    description: record.description ?? "",
    tags: Object.freeze([...(record.tags ?? [])]),
    tree: record.tree,
  });
}

export function snapshotsEqual(a: WorkspaceSnapshot, b: WorkspaceSnapshot): boolean {
  if (a.name !== b.name) return false;
  if (a.description !== b.description) return false;
  if (a.tags.length !== b.tags.length) return false;
  for (let i = 0; i < a.tags.length; i += 1) {
    if (a.tags[i] !== b.tags[i]) return false;
  }
  return JSON.stringify(serializeWorkspace(a.tree).root) === JSON.stringify(serializeWorkspace(b.tree).root);
}

/**
 * Forward-only revision guard: an authoritative record replaces current ONLY
 * when it belongs to the same workspace and carries a strictly higher revision.
 */
export function mergeForwardRevision(current: WorkspaceRecord, incoming: WorkspaceRecord): WorkspaceRecord {
  if (incoming.workspaceId !== current.workspaceId) return current;
  return incoming.revision > current.revision ? incoming : current;
}

/**
 * Single-flight, coalescing, revision-monotonic save queue for one saved
 * workspace. Pure logic with injectable clock and timers so concurrency and
 * conflict recovery can be verified deterministically in unit tests.
 *
 * Invariants:
 * - At most one PUT in flight per workspace.
 * - `If-Match` always uses the highest confirmed revision (`ack.revision`).
 * - N rapid edits coalesce into at most 2 PUTs.
 * - Never aborts an in-flight PUT (prevents self-409s).
 * - Decides completion via `version === ackedVersion`, never by comparing
 *   against the server's normalized copy (prevents endless save loops).
 * - Never auto-retries a 409 conflict; adopts our own timed-out write cleanly
 *   when the 409 body matches the exact payload we sent.
 */
export class WorkspaceSaveQueue {
  private ack: WorkspaceRecord;
  private ackedBody?: WorkspaceSnapshot;
  private desired: WorkspaceSnapshot;
  private version = 0;
  private ackedVersion = 0;
  private inflight?: Promise<void>;
  private inflightBody?: WorkspaceSnapshot;
  private timer?: ReturnType<typeof setTimeout>;
  private retryAttempt = 0;
  private hiddenPaused = false;
  private disposed = false;
  // Bounded memory of unconfirmed bodies sent against `this.ack.revision` that
  // failed with a transient/timeout error, so a later 409 carrying our own
  // timed-out write is recognized even if the user edited again before retry.
  private unconfirmedSentBodies: WorkspaceSnapshot[] = [];
  private stateVal: WorkspaceSaveQueueState = Object.freeze({ kind: "saved" });

  private readonly nowFn: () => number;
  private readonly setTimeoutFn: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  private readonly clearTimeoutFn: (id: ReturnType<typeof setTimeout>) => void;
  private isHiddenFn: () => boolean;
  private onStateChangeFn?: (state: WorkspaceSaveQueueState) => void;
  private onAckFn?: (record: WorkspaceRecord, body: WorkspaceSnapshot, durationMs: number) => void;
  private onNameTakenFn?: (takenName: string, restoredName: string, owner: WorkspaceRecord) => void;
  private onIdleFn?: () => void;
  private readonly retryDelays: readonly number[];

  constructor(initial: WorkspaceRecord, private readonly deps: WorkspaceSaveQueueDeps) {
    this.ack = initial;
    this.desired = snapshotOfRecord(initial);
    this.nowFn = deps.now ?? (() => Date.now());
    this.setTimeoutFn = deps.setTimeout ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimeoutFn = deps.clearTimeout ?? ((id) => clearTimeout(id));
    this.isHiddenFn = deps.isHidden ?? (() => false);
    this.onStateChangeFn = deps.onStateChange;
    this.onAckFn = deps.onAck;
    this.onNameTakenFn = deps.onNameTaken;
    this.onIdleFn = deps.onIdle;
    this.retryDelays = deps.retryDelaysMs && deps.retryDelaysMs.length > 0 ? deps.retryDelaysMs : DEFAULT_RETRY_DELAYS_MS;
  }

  rebindCallbacks(callbacks: WorkspaceSaveQueueCallbacks): void {
    this.onStateChangeFn = callbacks.onStateChange;
    this.onAckFn = callbacks.onAck;
    this.onNameTakenFn = callbacks.onNameTaken;
    this.onIdleFn = callbacks.onIdle;
    if (callbacks.isHidden !== undefined) {
      this.isHiddenFn = callbacks.isHidden;
    }
  }

  /**
   * Detaches page-bound UI callbacks while letting in-flight and queued PUTs
   * continue draining cleanly across same-document route transitions.
   */
  detachCallbacks(onIdle?: () => void): void {
    this.onStateChangeFn = undefined;
    this.onAckFn = undefined;
    this.onNameTakenFn = undefined;
    this.onIdleFn = onIdle;
    if (this.isIdle()) {
      this.onIdleFn?.();
    }
  }

  hasUncertainOutcome(): boolean {
    return this.unconfirmedSentBodies.length > 0;
  }

  get workspaceId(): string { return this.ack.workspaceId; }
  get revision(): number { return this.ack.revision; }
  get acknowledged(): WorkspaceRecord { return this.ack; }
  get desiredSnapshot(): WorkspaceSnapshot { return this.desired; }
  get state(): WorkspaceSaveQueueState { return this.stateVal; }

  isBusy(): boolean {
    return this.inflight !== undefined
      || this.version !== this.ackedVersion
      || this.stateVal.kind === "pending"
      || this.stateVal.kind === "saving"
      || this.stateVal.kind === "retrying";
  }

  hasPendingChanges(): boolean {
    return this.version !== this.ackedVersion;
  }

  isConflict(): boolean {
    return this.stateVal.kind === "conflict";
  }

  isIdle(): boolean {
    return this.inflight === undefined
      && this.timer === undefined
      && this.version === this.ackedVersion
      && this.stateVal.kind === "saved";
  }

  /**
   * Forward-only revision observation (e.g. from background `api.list()`).
   * Refuses to advance a non-idle queue so passive list reads can never skip
   * conflict detection or discard unconfirmed writes.
   */
  observeAuthoritative(record: WorkspaceRecord): boolean {
    if (!this.isIdle()) return false;
    if (record.workspaceId !== this.ack.workspaceId || record.revision <= this.ack.revision) {
      return false;
    }
    this.ack = record;
    this.unconfirmedSentBodies.length = 0;
    this.desired = snapshotOfRecord(record);
    this.ackedBody = undefined;
    return true;
  }

  /**
   * Rewrites every cached tree in this queue (desired, last acked body,
   * unconfirmed in-flight/timed-out bodies, and any conflict server record)
   * in place — e.g. when a tmux session is renamed — so in-flight saves,
   * retries, Use theirs, and Keep mine never restore the old session name.
   */
  rewriteTrees(fn: (tree: WorkspaceNode) => WorkspaceNode): void {
    const nextDesired = fn(this.desired.tree);
    if (nextDesired !== this.desired.tree) {
      this.desired = Object.freeze({ ...this.desired, tree: nextDesired });
      // If a PUT carrying the pre-rename tree is already in flight, advance
      // version so its acknowledgement triggers a corrective follow-up PUT.
      if (this.inflight !== undefined) {
        this.version += 1;
      }
    }
    if (this.ackedBody) {
      const nextAcked = fn(this.ackedBody.tree);
      if (nextAcked !== this.ackedBody.tree) {
        this.ackedBody = Object.freeze({ ...this.ackedBody, tree: nextAcked });
      }
    }
    for (let i = 0; i < this.unconfirmedSentBodies.length; i += 1) {
      const prior = this.unconfirmedSentBodies[i]!;
      const nextPrior = fn(prior.tree);
      if (nextPrior !== prior.tree) {
        this.unconfirmedSentBodies[i] = Object.freeze({ ...prior, tree: nextPrior });
      }
    }
    if (this.stateVal.kind === "conflict" && this.stateVal.current) {
      const nextConflictTree = fn(this.stateVal.current.tree);
      if (nextConflictTree !== this.stateVal.current.tree) {
        this.stateVal = Object.freeze({
          kind: "conflict",
          current: Object.freeze({ ...this.stateVal.current, tree: nextConflictTree }),
        });
      }
    }
  }

  /**
   * Updates the conflict snapshot's authoritative server record when a newer
   * revision arrives (e.g. from an in-place session rename), so "Use theirs"
   * and "Keep mine" use the latest server tree and revision.
   */
  updateConflictCurrent(record: WorkspaceRecord): void {
    if (this.stateVal.kind !== "conflict") return;
    if (record.workspaceId !== this.ack.workspaceId) return;
    const prev = this.stateVal.current;
    if (prev && record.revision <= prev.revision) return;
    this.stateVal = Object.freeze({ kind: "conflict", current: record });
  }

  /**
   * Advances this queue across a server-side in-place session rename when
   * `record.revision === this.ack.revision + 1` (proving no remote edits
   * happened in between). Unlike passive `observeAuthoritative`, this also
   * updates a `pending` or `retrying` queue (with no active in-flight PUT)
   * while preserving its rewritten `desired` tree and pending retry state.
   */
  observeSessionRename(record: WorkspaceRecord): boolean {
    if (record.workspaceId !== this.ack.workspaceId) return false;
    if (this.stateVal.kind === "conflict") {
      const prevRev = this.stateVal.current?.revision ?? 0;
      this.updateConflictCurrent(record);
      return record.revision > prevRev;
    }
    if (this.inflight !== undefined) return false;
    if (record.revision !== this.ack.revision + 1) return false;
    this.ack = record;
    if (this.isIdle()) {
      this.unconfirmedSentBodies.length = 0;
      this.desired = snapshotOfRecord(record);
      this.ackedBody = undefined;
    } else {
      this.ackedBody = snapshotOfRecord(record);
    }
    return true;
  }

  /**
   * Exports a bounded, tab-local recovery snapshot if this queue has pending,
   * in-flight, or retrying work that could otherwise be lost across reload.
   */
  exportPendingRecovery(): WorkspacePendingRecovery | undefined {
    if (this.isIdle() || this.stateVal.kind === "conflict" || this.stateVal.kind === "failed") {
      return undefined;
    }
    const unconfirmed: WorkspaceSnapshot[] = [];
    for (const snap of this.unconfirmedSentBodies) {
      if (!unconfirmed.some((existing) => snapshotsEqual(existing, snap))) {
        unconfirmed.push(snap);
      }
    }
    if (this.inflightBody && !unconfirmed.some((existing) => snapshotsEqual(existing, this.inflightBody!))) {
      unconfirmed.push(this.inflightBody);
    }
    return Object.freeze({
      workspaceId: this.ack.workspaceId,
      baseName: this.ack.name,
      baseRevision: this.ack.revision,
      desired: this.desired,
      unconfirmed: Object.freeze(unconfirmed.slice(-MAX_PENDING_RECOVERY_UNCONFIRMED)),
    });
  }

  /**
   * Rehydrates a pending unload recovery snapshot against the freshly loaded
   * authoritative server record using existing conflict rules. Returns
   * `undefined` when the desired snapshot is already durable on the server.
   */
  static restorePendingRecovery(
    serverRecord: WorkspaceRecord,
    recovery: WorkspacePendingRecovery,
    deps: WorkspaceSaveQueueDeps,
  ): WorkspaceSaveQueue | undefined {
    if (recovery.workspaceId !== serverRecord.workspaceId) return undefined;
    const serverSnap = snapshotOfRecord(serverRecord);
    if (snapshotsEqual(serverSnap, recovery.desired)) {
      return undefined;
    }
    if (serverRecord.revision <= recovery.baseRevision) {
      const queue = new WorkspaceSaveQueue(serverRecord, deps);
      queue.unconfirmedSentBodies = recovery.unconfirmed.slice(-MAX_PENDING_RECOVERY_UNCONFIRMED);
      queue.set(recovery.desired, 0);
      return queue;
    }
    if (recovery.unconfirmed.some((prior) => snapshotsEqual(serverSnap, prior))) {
      const queue = new WorkspaceSaveQueue(serverRecord, deps);
      queue.set(recovery.desired, 0);
      return queue;
    }
    const conflictedBase = Object.freeze({ ...serverRecord, revision: recovery.baseRevision });
    const queue = new WorkspaceSaveQueue(conflictedBase, deps);
    queue.desired = recovery.desired;
    queue.version = 1;
    queue.ackedVersion = 0;
    queue.stateVal = Object.freeze({ kind: "conflict", current: serverRecord });
    return queue;
  }

  set(snapshot: WorkspaceSnapshot, delayMs: number): void {
    this.desired = snapshot;
    this.version += 1;
    if (this.stateVal.kind === "conflict" || this.stateVal.kind === "failed") {
      return;
    }
    if (
      !this.inflight
      && this.unconfirmedSentBodies.length === 0
      && snapshotsEqual(snapshot, this.ackedBody ?? snapshotOfRecord(this.ack))
    ) {
      this.clearTimer();
      this.retryAttempt = 0;
      this.hiddenPaused = false;
      this.ackedVersion = this.version;
      this.setState(Object.freeze({ kind: "saved" }));
      return;
    }
    // While in exponential backoff (`retrying`), keep the backoff schedule and
    // warning intact so rapid edits under 429/outage do not hammer the server;
    // the next retry (or explicit Retry now / flush) will send the updated body.
    if (this.stateVal.kind === "retrying") {
      return;
    }
    this.retryAttempt = 0;
    this.hiddenPaused = false;
    if (!this.inflight) {
      this.setState(Object.freeze({ kind: "pending" }));
    }
    this.rearm(delayMs);
  }

  /**
   * Clears a non-conflict refusal or capacity failure (e.g. after a new edit or
   * Undo) and schedules saving the replacement snapshot. Leaves a deleted
   * workspace (`404`) failed while still recording the latest desired snapshot.
   */
  resumeWith(snapshot: WorkspaceSnapshot, delayMs = 0): void {
    if (this.stateVal.kind === "failed" && this.stateVal.reason !== "deleted") {
      this.stateVal = Object.freeze({ kind: "pending" });
    }
    this.set(snapshot, delayMs);
  }

  flush(): void {
    this.clearTimer();
    if (this.stateVal.kind === "conflict" || this.stateVal.kind === "failed") {
      return;
    }
    if (this.stateVal.kind === "retrying") {
      this.retryAttempt = 0;
      this.hiddenPaused = false;
    }
    this.pump();
  }

  retryNow(): void {
    if (this.stateVal.kind !== "retrying" && this.stateVal.kind !== "failed") return;
    if (this.version === this.ackedVersion && this.unconfirmedSentBodies.length === 0) {
      this.setState(Object.freeze({ kind: "saved" }));
      return;
    }
    this.clearTimer();
    this.retryAttempt = 0;
    this.hiddenPaused = false;
    this.setState(Object.freeze({ kind: "pending" }));
    this.pump();
  }

  resolveUseTheirs(authoritative: WorkspaceRecord): void {
    if (authoritative.workspaceId === this.ack.workspaceId && authoritative.revision >= this.ack.revision) {
      this.ack = authoritative;
    }
    this.clearTimer();
    this.retryAttempt = 0;
    this.hiddenPaused = false;
    this.ackedBody = undefined;
    this.unconfirmedSentBodies.length = 0;
    this.desired = snapshotOfRecord(this.ack);
    this.ackedVersion = this.version;
    this.setState(Object.freeze({ kind: "saved" }));
  }

  resolveKeepMine(authoritative?: WorkspaceRecord): void {
    const candidate = authoritative
      ?? (this.stateVal.kind === "conflict" ? this.stateVal.current : undefined);
    if (candidate && candidate.workspaceId === this.ack.workspaceId && candidate.revision > this.ack.revision) {
      this.ack = candidate;
    }
    this.clearTimer();
    this.retryAttempt = 0;
    this.hiddenPaused = false;
    this.ackedBody = undefined;
    this.unconfirmedSentBodies.length = 0;
    if (this.version === this.ackedVersion) {
      this.version += 1;
    }
    this.setState(Object.freeze({ kind: "pending" }));
    this.pump();
  }

  setPageHidden(hidden: boolean): void {
    if (hidden) {
      if (this.stateVal.kind === "retrying" && this.timer !== undefined) {
        this.clearTimer();
        this.hiddenPaused = true;
      }
      return;
    }
    if (this.hiddenPaused && this.stateVal.kind === "retrying" && !this.disposed) {
      this.hiddenPaused = false;
      this.retryAttempt = 0;
      this.pump();
    }
  }

  onOnline(): void {
    if (this.disposed || this.stateVal.kind !== "retrying") return;
    this.clearTimer();
    this.hiddenPaused = false;
    this.retryAttempt = 0;
    this.pump();
  }

  /**
   * Stops future timers on teardown without aborting any in-flight PUT.
   */
  dispose(): void {
    this.disposed = true;
    this.clearTimer();
  }

  private clearTimer(): void {
    if (this.timer !== undefined) {
      this.clearTimeoutFn(this.timer);
      this.timer = undefined;
    }
  }

  private rearm(delayMs: number): void {
    this.clearTimer();
    if (this.inflight) return;
    if (delayMs <= 0) {
      this.pump();
      return;
    }
    this.timer = this.setTimeoutFn(() => {
      this.timer = undefined;
      this.pump();
    }, delayMs);
  }

  private setState(next: WorkspaceSaveQueueState): void {
    this.stateVal = next;
    this.onStateChangeFn?.(next);
    if (this.isIdle()) {
      this.onIdleFn?.();
    }
  }

  private pump(): void {
    if (this.inflight) return;
    if (this.stateVal.kind === "conflict" || this.stateVal.kind === "failed") return;
    if (this.version === this.ackedVersion) {
      if (this.stateVal.kind !== "saved") {
        this.setState(Object.freeze({ kind: "saved" }));
      }
      return;
    }

    this.clearTimer();
    const body = this.desired;
    const sentVersion = this.version;

    if (
      this.unconfirmedSentBodies.length === 0
      && snapshotsEqual(body, this.ackedBody ?? snapshotOfRecord(this.ack))
    ) {
      this.ackedVersion = sentVersion;
      this.retryAttempt = 0;
      this.setState(Object.freeze({ kind: "saved" }));
      return;
    }

    const startedAt = this.nowFn();
    this.inflightBody = body;
    this.setState(Object.freeze({ kind: "saving" }));

    let request: Promise<WorkspaceRecord>;
    try {
      request = this.deps.update(
        { workspaceId: this.ack.workspaceId, revision: this.ack.revision },
        body.name,
        body.tree,
        { description: body.description, tags: body.tags },
      );
    } catch (syncErr) {
      request = Promise.reject(syncErr);
    }

    const flight = request.then(
      (record) => {
        const durationMs = Math.max(0, this.nowFn() - startedAt);
        this.ack = mergeForwardRevision(this.ack, record);
        this.ackedBody = body;
        this.ackedVersion = sentVersion;
        this.retryAttempt = 0;
        this.unconfirmedSentBodies.length = 0;
        this.inflight = undefined;
        this.inflightBody = undefined;
        this.onAckFn?.(this.ack, body, durationMs);

        if (!this.disposed && this.version !== this.ackedVersion) {
          if (snapshotsEqual(this.desired, this.ackedBody)) {
            this.ackedVersion = this.version;
            this.setState(Object.freeze({ kind: "saved", savedDurationMs: durationMs }));
          } else {
            this.pump();
          }
          return;
        }
        this.setState(Object.freeze({ kind: "saved", savedDurationMs: durationMs }));
      },
      (error: unknown) => {
        const durationMs = Math.max(0, this.nowFn() - startedAt);
        this.inflight = undefined;
        this.inflightBody = undefined;

        if (error instanceof WorkspaceAPIError) {
          if (error.code === "conflict") {
            if (error.current && error.current.workspaceId === this.ack.workspaceId) {
              const currentSnap = snapshotOfRecord(error.current);
              if (snapshotsEqual(currentSnap, body)) {
                // Our own write committed on the server after a client timeout.
                this.ack = mergeForwardRevision(this.ack, error.current);
                this.ackedBody = body;
                this.ackedVersion = sentVersion;
                this.retryAttempt = 0;
                this.unconfirmedSentBodies.length = 0;
                this.onAckFn?.(this.ack, body, durationMs);
                if (!this.disposed && this.version !== this.ackedVersion) {
                  this.pump();
                } else {
                  this.setState(Object.freeze({ kind: "saved", savedDurationMs: durationMs }));
                }
                return;
              }
              const matchedEarlier = this.unconfirmedSentBodies.find((prior) => snapshotsEqual(currentSnap, prior));
              if (matchedEarlier) {
                // An earlier timed-out write from this tab committed, and the
                // operator edited again before retry: adopt the server revision
                // and immediately save the newer desired snapshot without a false conflict.
                this.ack = mergeForwardRevision(this.ack, error.current);
                this.ackedBody = matchedEarlier;
                this.retryAttempt = 0;
                this.unconfirmedSentBodies.length = 0;
                this.onAckFn?.(this.ack, matchedEarlier, durationMs);
                if (!this.disposed && this.version !== this.ackedVersion) {
                  this.pump();
                } else {
                  this.setState(Object.freeze({ kind: "saved", savedDurationMs: durationMs }));
                }
                return;
              }
              this.setState(Object.freeze({ kind: "conflict", current: error.current }));
              return;
            }
            if (error.current && error.current.workspaceId !== this.ack.workspaceId) {
              // Name collision against a different workspace: only revert to the
              // last acknowledged name if the operator has not already typed a
              // newer desired name while this PUT was in flight.
              const restoredName = this.ack.name;
              if (this.desired.name === body.name) {
                this.onNameTakenFn?.(body.name, restoredName, error.current);
                this.desired = Object.freeze({ ...this.desired, name: restoredName });
                this.version += 1;
              }
              if (!this.disposed) {
                this.pump();
              }
              return;
            }
            // 409 without a parseable conflict record: never auto-retry.
            this.setState(Object.freeze({ kind: "conflict" }));
            return;
          }
          if (error.code === "invalid") {
            this.setState(Object.freeze({ kind: "failed", reason: "refused" }));
            return;
          }
          if (error.code === "not_found") {
            this.setState(Object.freeze({ kind: "failed", reason: "deleted" }));
            return;
          }
          if (error.code === "capacity") {
            this.setState(Object.freeze({ kind: "failed", reason: "capacity" }));
            return;
          }
        }

        // Transient failure:
        // - 429 rate_limited proves the server rejected the request before
        //   mutating durable state, so the write is definitely uncommitted.
        // - Network errors, client timeouts, and 5xx responses are ambiguous:
        //   remember the sent body so a later 409 carrying our own timed-out
        //   write is recognized and so reverting locally never skips server
        //   reconciliation.
        const definitelyUncommitted = error instanceof WorkspaceAPIError && error.code === "rate_limited";
        if (!definitelyUncommitted && !this.unconfirmedSentBodies.some((prior) => snapshotsEqual(prior, body))) {
          this.unconfirmedSentBodies.push(body);
          if (this.unconfirmedSentBodies.length > 6) {
            this.unconfirmedSentBodies.shift();
          }
        }
        const nextDelayMs = this.retryDelays[Math.min(this.retryAttempt, this.retryDelays.length - 1)]!;
        this.retryAttempt += 1;
        this.setState(Object.freeze({ kind: "retrying", attempt: this.retryAttempt, nextDelayMs }));
        if (this.disposed) return;
        if (this.isHiddenFn()) {
          this.hiddenPaused = true;
          return;
        }
        this.timer = this.setTimeoutFn(() => {
          this.timer = undefined;
          this.pump();
        }, nextDelayMs);
      },
    );

    this.inflight = flight;
  }
}

type SessionStorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

type SerializedSnapshot = Readonly<{
  name: string;
  description: string;
  tags: readonly string[];
  tree: unknown;
}>;

type SerializedPendingRecovery = Readonly<{
  workspaceId: string;
  baseName: string;
  baseRevision: number;
  desired: SerializedSnapshot;
  unconfirmed: readonly SerializedSnapshot[];
}>;

function serializePendingSnapshot(snap: WorkspaceSnapshot): SerializedSnapshot {
  return Object.freeze({
    name: snap.name,
    description: snap.description,
    tags: snap.tags,
    tree: serializeWorkspace(snap.tree).root,
  });
}

function parsePendingSnapshot(raw: unknown): WorkspaceSnapshot | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.name !== "string" || obj.name.length === 0) return undefined;
  if (typeof obj.description !== "string") return undefined;
  if (!Array.isArray(obj.tags) || obj.tags.some((t) => typeof t !== "string")) return undefined;
  const parsed = parseWorkspaceTree(obj.tree);
  if (!parsed.ok) return undefined;
  return Object.freeze({
    name: obj.name,
    description: obj.description,
    tags: Object.freeze([...(obj.tags as string[])]),
    tree: parsed.value,
  });
}

export function readPendingWorkspaceRecoveries(
  storage: SessionStorageLike | undefined,
): Map<string, WorkspacePendingRecovery> {
  const result = new Map<string, WorkspacePendingRecovery>();
  if (!storage) return result;
  try {
    const rawText = storage.getItem(PENDING_WORKSPACE_RECOVERY_KEY);
    if (!rawText || rawText.length > MAX_PENDING_RECOVERY_BYTES) return result;
    const parsed: unknown = JSON.parse(rawText);
    if (!Array.isArray(parsed)) return result;
    for (const item of parsed.slice(-MAX_PENDING_RECOVERY_WORKSPACES)) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const rec = item as Record<string, unknown>;
      if (typeof rec.workspaceId !== "string" || !rec.workspaceId) continue;
      if (typeof rec.baseName !== "string" || !rec.baseName) continue;
      if (typeof rec.baseRevision !== "number" || !Number.isInteger(rec.baseRevision) || rec.baseRevision < 1) continue;
      const desired = parsePendingSnapshot(rec.desired);
      if (!desired) continue;
      const unconfirmed: WorkspaceSnapshot[] = [];
      if (Array.isArray(rec.unconfirmed)) {
        for (const u of rec.unconfirmed.slice(-MAX_PENDING_RECOVERY_UNCONFIRMED)) {
          const parsedUnconfirmed = parsePendingSnapshot(u);
          if (parsedUnconfirmed) unconfirmed.push(parsedUnconfirmed);
        }
      }
      result.set(rec.workspaceId, Object.freeze({
        workspaceId: rec.workspaceId,
        baseName: rec.baseName,
        baseRevision: rec.baseRevision,
        desired,
        unconfirmed: Object.freeze(unconfirmed),
      }));
    }
  } catch {
    // Corrupt storage never blocks boot.
  }
  return result;
}

export function writePendingWorkspaceRecoveries(
  storage: SessionStorageLike | undefined,
  entries: ReadonlyMap<string, WorkspacePendingRecovery>,
): boolean {
  if (!storage) return false;
  try {
    if (entries.size === 0) {
      storage.removeItem(PENDING_WORKSPACE_RECOVERY_KEY);
      return true;
    }
    const serialized: SerializedPendingRecovery[] = [...entries.values()]
      .slice(-MAX_PENDING_RECOVERY_WORKSPACES)
      .map((entry) => Object.freeze({
        workspaceId: entry.workspaceId,
        baseName: entry.baseName,
        baseRevision: entry.baseRevision,
        desired: serializePendingSnapshot(entry.desired),
        unconfirmed: Object.freeze(entry.unconfirmed.slice(-MAX_PENDING_RECOVERY_UNCONFIRMED).map(serializePendingSnapshot)),
      }));
    let text = JSON.stringify(serialized);
    while (text.length > MAX_PENDING_RECOVERY_BYTES && serialized.length > 1) {
      serialized.shift();
      text = JSON.stringify(serialized);
    }
    if (text.length > MAX_PENDING_RECOVERY_BYTES) return false;
    storage.setItem(PENDING_WORKSPACE_RECOVERY_KEY, text);
    return true;
  } catch {
    return false;
  }
}

export function clearPendingWorkspaceRecovery(
  storage: SessionStorageLike | undefined,
  workspaceId?: string,
): void {
  if (!storage) return;
  try {
    if (!workspaceId) {
      storage.removeItem(PENDING_WORKSPACE_RECOVERY_KEY);
      return;
    }
    const existing = readPendingWorkspaceRecoveries(storage);
    if (!existing.delete(workspaceId)) return;
    writePendingWorkspaceRecoveries(storage, existing);
  } catch {
    // ignore
  }
}
