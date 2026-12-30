import { leaf, split, type WorkspaceNode } from "../src/workspace_model";
import {
  WorkspaceAPI,
  WorkspaceAPIError,
  validateWorkspaceDescription,
  validateWorkspaceTags,
  type WorkspaceRecord,
} from "../src/workspace_api";
import {
  DEFAULT_RETRY_DELAYS_MS,
  WorkspaceSaveQueue,
  clearPendingWorkspaceRecovery,
  mergeForwardRevision,
  readPendingWorkspaceRecoveries,
  snapshotOfRecord,
  writePendingWorkspaceRecoveries,
  type WorkspacePendingRecovery,
  type WorkspaceSaveQueueState,
  type WorkspaceSnapshot,
} from "../src/workspace_save_queue";

function fail(message: string): never {
  throw new Error(message);
}

function assert(condition: unknown, label: string): asserts condition {
  if (!condition) fail(label);
}

function equal<T>(actual: T, expected: T, label: string): void {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    fail(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

type ScheduledTimer = { id: number; at: number; fn: () => void; cleared: boolean };

class FakeClock {
  nowMs = 1_000;
  private nextId = 1;
  readonly timers: ScheduledTimer[] = [];

  setTimeout = (fn: () => void, ms: number): ReturnType<typeof setTimeout> => {
    const entry: ScheduledTimer = { id: this.nextId++, at: this.nowMs + ms, fn, cleared: false };
    this.timers.push(entry);
    return entry.id as unknown as ReturnType<typeof setTimeout>;
  };

  clearTimeout = (raw: ReturnType<typeof setTimeout>): void => {
    const id = raw as unknown as number;
    const entry = this.timers.find((t) => t.id === id);
    if (entry) entry.cleared = true;
  };

  advance(ms: number): void {
    const target = this.nowMs + ms;
    for (;;) {
      const next = this.timers
        .filter((t) => !t.cleared && t.at <= target)
        .sort((a, b) => a.at - b.at || a.id - b.id)[0];
      if (!next) break;
      next.cleared = true;
      this.nowMs = next.at;
      next.fn();
    }
    this.nowMs = target;
  }
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
  }
}

function makeRecord(overrides: Partial<WorkspaceRecord> & { workspaceId?: string; name?: string; revision?: number; tree?: WorkspaceNode } = {}): WorkspaceRecord {
  const name = overrides.name ?? "Ops";
  return Object.freeze({
    workspaceId: overrides.workspaceId ?? "0123456789abcdef0123456789abcdef",
    name,
    normalizedName: overrides.normalizedName ?? name.toLowerCase(),
    ...(overrides.description !== undefined ? { description: overrides.description } : {}),
    ...(overrides.tags !== undefined ? { tags: Object.freeze([...overrides.tags]) } : {}),
    revision: overrides.revision ?? 1,
    createdAt: overrides.createdAt ?? "2026-12-01T00:00:00Z",
    updatedAt: overrides.updatedAt ?? "2026-12-01T00:00:00Z",
    tree: overrides.tree ?? leaf({ realm: "local", server: "default", name: "ws01" }),
  });
}

function makeSnap(name: string, tree: WorkspaceNode, description = "", tags: readonly string[] = []): WorkspaceSnapshot {
  return Object.freeze({ name, description, tags: Object.freeze([...tags]), tree });
}

const s1 = leaf({ realm: "local", server: "default", name: "ws01" });
const s2 = leaf({ realm: "local", server: "default", name: "ws02" });
const s3 = leaf({ realm: "local", server: "default", name: "ws03" });
const tree2 = split("row", [s1, s2]);
const tree3 = split("row", [s1, s2, s3]);

async function run(): Promise<void> {
  // 1. Exported validators agree with server constraints.
  {
    equal(validateWorkspaceDescription("  hello world  "), { ok: true, value: "hello world" }, "trimmed description");
    equal(validateWorkspaceDescription("a".repeat(513)).ok, false, "over-length description rejected");
    equal(validateWorkspaceDescription("bad\u0007bell").ok, false, "control character rejected");
    equal(validateWorkspaceDescription("bad\u200bzero").ok, false, "format character rejected");
    equal(validateWorkspaceTags("Ops, backend, ops, deploy-1"), { ok: true, value: ["ops", "backend", "deploy-1"] }, "tags normalized and deduped");
    equal(validateWorkspaceTags("bad tag!").ok, false, "invalid tag syntax rejected");
    equal(validateWorkspaceTags(Array.from({ length: 17 }, (_, i) => `t${i}`).join(",")).ok, false, "over-cap tags rejected");
  }

  // 2. Unreadable 409 response in WorkspaceAPI is classified as "conflict", NEVER "unavailable".
  {
    const api = new WorkspaceAPI(async (input) => {
      if (String(input).includes("/api/csrf")) return new Response("", { status: 204 });
      return new Response("not-json-body", { status: 409, headers: { "Content-Type": "text/plain" } });
    });
    const prevDoc = (globalThis as { document?: unknown }).document;
    (globalThis as { document?: unknown }).document = { cookie: "__Host-persea-terminal-csrf=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" };
    try {
      let caught: unknown;
      try {
        await api.update({ workspaceId: "0123456789abcdef0123456789abcdef", revision: 1 }, "Ops", s1);
      } catch (err) {
        caught = err;
      }
      assert(caught instanceof WorkspaceAPIError, "expected WorkspaceAPIError");
      equal(caught.code, "conflict", "unreadable 409 must report conflict, never unavailable");
      equal(caught.status, 409, "unreadable 409 status");
      equal(caught.current, undefined, "unreadable 409 carries undefined current");
    } finally {
      (globalThis as { document?: unknown }).document = prevDoc;
    }
  }

  // 3. Coalescing: N rapid edits produce at most 2 PUTs, never aborting in-flight PUT, monotonic If-Match.
  {
    const clock = new FakeClock();
    const calls: Array<{ revision: number; name: string; desc: string; resolve: (r: WorkspaceRecord) => void }> = [];
    const acks: number[] = [];
    const q = new WorkspaceSaveQueue(makeRecord({ revision: 1, tree: s1 }), {
      now: () => clock.nowMs,
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
      update: (rec, name, _tree, meta) => new Promise((resolve) => {
        calls.push({ revision: rec.revision, name, desc: meta.description ?? "", resolve });
      }),
      onAck: (rec) => acks.push(rec.revision),
    });

    q.set(makeSnap("Ops", tree2, "d1"), 250);
    equal(q.state.kind, "pending", "pending before debounce");
    clock.advance(250);
    equal(calls.length, 1, "first PUT dispatched after 250ms");
    equal(calls[0]!.revision, 1, "first PUT uses rev=1");
    equal(q.state.kind, "saving", "saving while PUT in flight");

    // 5 rapid edits while PUT #1 is in flight -> MUST NOT dispatch a second concurrent PUT!
    q.set(makeSnap("Ops", tree3, "d2"), 250);
    q.set(makeSnap("Ops", tree3, "d3"), 250);
    q.set(makeSnap("Ops", tree3, "d4"), 250);
    q.set(makeSnap("Ops", tree3, "d5"), 250);
    q.set(makeSnap("Ops", tree3, "final"), 250);
    clock.advance(500);
    equal(calls.length, 1, "at most 1 PUT in flight at a time");

    // Resolve PUT #1 -> immediately coalesces remaining edits into 1 follow-up PUT with rev=2!
    calls[0]!.resolve(makeRecord({ revision: 2, tree: tree2, description: "d1" }));
    await flushMicrotasks();
    equal(calls.length, 2, "N rapid edits coalesce into at most 2 PUTs");
    equal(calls[1]!.revision, 2, "follow-up PUT uses newly acked revision");
    equal(calls[1]!.desc, "final", "follow-up PUT sends latest desired snapshot");

    calls[1]!.resolve(makeRecord({ revision: 3, tree: tree3, description: "final" }));
    await flushMicrotasks();
    equal(q.state.kind, "saved", "saved after follow-up PUT");
    equal(q.revision, 3, "ack revision updated to 3");
    equal(acks, [2, 3], "both acks observed");
    equal(q.isIdle(), true, "queue is idle");
  }

  // 4. Version-based completion prevents endless save loop even when server normalizes returned tree/metadata.
  {
    const clock = new FakeClock();
    let callCount = 0;
    const q = new WorkspaceSaveQueue(makeRecord({ revision: 1, tree: s1 }), {
      now: () => clock.nowMs,
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
      update: async () => {
        callCount += 1;
        return makeRecord({ revision: 2, tree: tree2, description: "server-normalized" });
      },
    });
    q.set(makeSnap("Ops", tree2, "client-desc"), 0);
    await flushMicrotasks();
    equal(callCount, 1, "must NOT re-PUT when server normalizes response");
    equal(q.state.kind, "saved", "settled as saved");
  }

  // 5. Own timed-out write: retry gets 409 with same content -> adopted cleanly as ack (NO conflict)!
  {
    const clock = new FakeClock();
    let attempt = 0;
    const states: string[] = [];
    const ackedRevs: number[] = [];
    const q = new WorkspaceSaveQueue(makeRecord({ revision: 4, tree: s1 }), {
      now: () => clock.nowMs,
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
      update: async () => {
        attempt += 1;
        if (attempt === 1) throw new Error("request timed out");
        throw new WorkspaceAPIError("conflict", 409, makeRecord({ revision: 5, tree: tree2, description: "saved-before-timeout" }));
      },
      onStateChange: (s) => states.push(s.kind),
      onAck: (rec) => ackedRevs.push(rec.revision),
    });

    q.set(makeSnap("Ops", tree2, "saved-before-timeout"), 0);
    await flushMicrotasks();
    equal(q.state.kind, "retrying", "timeout enters retrying");
    clock.advance(DEFAULT_RETRY_DELAYS_MS[0]!);
    await flushMicrotasks();
    equal(attempt, 2, "retried once");
    equal(q.state.kind, "saved", "same-content 409 must adopt server record without entering conflict");
    equal(q.revision, 5, "revision adopted from 409 body");
    equal(ackedRevs, [5], "onAck called for adopted timed-out write");
    equal(states.includes("conflict"), false, "never entered conflict state");
  }

  // 6. True remote 409 (same workspace, different content) pauses with zero automatic retries;
  //    Keep mine sends 1 PUT with their revision; Use theirs adopts their snapshot.
  {
    const clock = new FakeClock();
    const revisions: number[] = [];
    const remoteRec = makeRecord({ revision: 7, name: "Ops", tree: tree3, description: "remote" });
    let phase = 0;
    const q = new WorkspaceSaveQueue(makeRecord({ revision: 6, tree: s1 }), {
      now: () => clock.nowMs,
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
      update: async (rec, name, tree, meta) => {
        revisions.push(rec.revision);
        phase += 1;
        if (phase === 1) throw new WorkspaceAPIError("conflict", 409, remoteRec);
        return makeRecord({ revision: rec.revision + 1, name, tree, description: meta.description });
      },
    });

    q.set(makeSnap("Ops", tree2, "mine"), 0);
    await flushMicrotasks();
    assert(q.state.kind === "conflict", "entered conflict state");
    equal(q.state.current?.revision, 7, "conflict carries remote revision");
    clock.advance(60_000);
    await flushMicrotasks();
    equal(revisions, [6], "409 conflict must NEVER auto-retry");

    // Keep mine sends 1 PUT with If-Match=7!
    q.resolveKeepMine();
    await flushMicrotasks();
    equal(revisions, [6, 7], "Keep mine must send PUT with server's latest revision");
    equal(q.state.kind, "saved", "Keep mine saved cleanly");
    equal(q.revision, 8, "revision advanced to 8");

    // Use theirs adopts remote record cleanly.
    const newerRemote = makeRecord({ revision: 9, name: "Ops Remote", tree: s1 });
    q.resolveUseTheirs(newerRemote);
    equal(q.revision, 9, "Use theirs updates revision");
    equal(q.desiredSnapshot.name, "Ops Remote", "Use theirs updates desired snapshot");
    equal(q.state.kind, "saved", "Use theirs settles saved");
  }

  // 7. 409 with unreadable body enters conflict(undefined) and never auto-retries.
  {
    const clock = new FakeClock();
    let calls = 0;
    const q = new WorkspaceSaveQueue(makeRecord({ revision: 1, tree: s1 }), {
      now: () => clock.nowMs,
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
      update: async () => {
        calls += 1;
        throw new WorkspaceAPIError("conflict", 409);
      },
    });
    q.set(makeSnap("Ops", tree2), 0);
    await flushMicrotasks();
    assert(q.state.kind === "conflict", "unreadable 409 enters conflict");
    equal(q.state.current, undefined, "unreadable 409 has undefined current");
    clock.advance(60_000);
    await flushMicrotasks();
    equal(calls, 1, "unreadable 409 must never auto-retry");
  }

  // 8. Name-taken 409 (other workspaceId): reverts name to ack.name, notifies callback, and STILL saves layout!
  {
    const clock = new FakeClock();
    const sent: Array<{ name: string; tree: WorkspaceNode }> = [];
    const nameCollisions: Array<{ taken: string; restored: string }> = [];
    const otherOwner = makeRecord({ workspaceId: "fedcba9876543210fedcba9876543210", name: "Other", revision: 3 });
    const q = new WorkspaceSaveQueue(makeRecord({ revision: 2, name: "Ops", tree: s1 }), {
      now: () => clock.nowMs,
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
      update: async (rec, name, tree) => {
        sent.push({ name, tree });
        if (name === "Other") throw new WorkspaceAPIError("conflict", 409, otherOwner);
        return makeRecord({ revision: rec.revision + 1, name, tree });
      },
      onNameTaken: (taken, restored) => nameCollisions.push({ taken, restored }),
    });

    q.set(makeSnap("Other", tree2), 0);
    await flushMicrotasks();
    equal(nameCollisions, [{ taken: "Other", restored: "Ops" }], "name collision callback fired");
    equal(sent.length, 2, "must re-pump layout change under restored name");
    equal(sent[1]!.name, "Ops", "second PUT uses restored name");
    equal(q.state.kind, "saved", "layout change saved despite name collision");
    equal(q.revision, 3, "revision advanced");
  }

  // 9. Retry backoff (1→2→4→8→16→30s), pause while hidden, resume immediately on visible/online.
  {
    const clock = new FakeClock();
    let hidden = false;
    let calls = 0;
    const recordedDelays: number[] = [];
    const q = new WorkspaceSaveQueue(makeRecord({ revision: 1, tree: s1 }), {
      now: () => clock.nowMs,
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
      isHidden: () => hidden,
      update: async () => {
        calls += 1;
        if (calls <= 4) throw new WorkspaceAPIError("rate_limited", 429);
        return makeRecord({ revision: 2, tree: tree2 });
      },
      onStateChange: (s) => {
        if (s.kind === "retrying") recordedDelays.push(s.nextDelayMs);
      },
    });

    q.set(makeSnap("Ops", tree2), 0);
    await flushMicrotasks();
    equal(recordedDelays, [1000], "first retry delay 1s");
    clock.advance(1000);
    await flushMicrotasks();
    equal(recordedDelays, [1000, 2000], "second retry delay 2s");

    // Page becomes hidden -> retry pauses!
    hidden = true;
    q.setPageHidden(true);
    clock.advance(60_000);
    await flushMicrotasks();
    equal(calls, 2, "retry timer must pause while page is hidden");

    // Page becomes visible -> resumes immediately!
    hidden = false;
    q.setPageHidden(false);
    await flushMicrotasks();
    equal(calls, 3, "resumed on visible");

    // Online event resumes immediately without waiting for timer!
    q.onOnline();
    await flushMicrotasks();
    equal(calls, 4, "resumed on online");
    q.retryNow();
    await flushMicrotasks();
    equal(calls, 5, "manual retryNow dispatched");
    equal(q.state.kind, "saved", "eventually saved");
  }

  // 10. Forward-only revision guard never allows revisions to move backwards.
  {
    const r5 = makeRecord({ revision: 5, name: "Ops5", tree: tree2 });
    const r4 = makeRecord({ revision: 4, name: "Ops4", tree: s1 });
    const r6 = makeRecord({ revision: 6, name: "Ops6", tree: tree3 });
    equal(mergeForwardRevision(r5, r4).revision, 5, "mergeForwardRevision refuses downgrade");
    equal(mergeForwardRevision(r5, r6).revision, 6, "mergeForwardRevision accepts upgrade");

    const q = new WorkspaceSaveQueue(r5, { update: async () => r6 });
    equal(q.observeAuthoritative(r4), false, "older revision ignored");
    equal(q.revision, 5, "revision stayed 5");
    equal(q.observeAuthoritative(r6), true, "newer revision adopted");
    equal(q.revision, 6, "revision upgraded to 6");
    equal(q.desiredSnapshot.name, "Ops6", "desired updated when idle");
    equal(snapshotOfRecord(r6).name, "Ops6", "snapshotOfRecord extracts name");
  }

  // 11. WorkspaceAPI.update always sends keepalive: true through its bounded fetcher,
  //     and queue.flush() dispatches synchronously without aborting on dispose().
  {
    const clock = new FakeClock();
    const seenInits: Array<RequestInit | undefined> = [];
    const api = new WorkspaceAPI(async (input, init) => {
      if (String(input).includes("/api/csrf")) return new Response("", { status: 204 });
      seenInits.push(init);
      return new Response(JSON.stringify({
        workspace_id: "0123456789abcdef0123456789abcdef",
        name: "Ops",
        normalized_name: "ops",
        revision: 2,
        created_at: "2026-12-01T00:00:00Z",
        updated_at: "2026-12-01T00:00:01Z",
        tree: { kind: "split", direction: "row", weights: [50, 50], children: [
          { kind: "leaf", session: { realm: "local", server: "default", name: "ws01" }, on_missing: "offer" },
          { kind: "leaf", session: { realm: "local", server: "default", name: "ws02" }, on_missing: "offer" },
        ] },
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    });
    const prevDoc = (globalThis as { document?: unknown }).document;
    (globalThis as { document?: unknown }).document = { cookie: "__Host-persea-terminal-csrf=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" };
    try {
      const q = new WorkspaceSaveQueue(makeRecord({ revision: 1, tree: s1 }), {
        now: () => clock.nowMs,
        setTimeout: clock.setTimeout,
        clearTimeout: clock.clearTimeout,
        update: (rec, name, tree, meta) => api.update(rec, name, tree, meta),
      });
      q.set(makeSnap("Ops", tree2), 800);
      equal(seenInits.length, 0, "debounced before flush");
      q.flush();
      equal(seenInits.length, 1, "flush() dispatches synchronously");
      equal(seenInits[0]?.keepalive, true, "every workspace PUT sets keepalive: true through fetcher");
      q.dispose();
      await flushMicrotasks();
      equal(q.revision, 2, "dispose() must not abort an in-flight PUT");
    } finally {
      (globalThis as { document?: unknown }).document = prevDoc;
    }
  }

  // 12. 400/404/507 map to explicit non-retrying failed states; resumeWith recovers from refused.
  {
    const clock = new FakeClock();
    let mode: "invalid" | "not_found" | "capacity" | "ok" = "invalid";
    const states: WorkspaceSaveQueueState[] = [];
    const q = new WorkspaceSaveQueue(makeRecord({ revision: 1, tree: s1 }), {
      now: () => clock.nowMs,
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
      update: async (rec, name, tree) => {
        if (mode === "invalid") throw new WorkspaceAPIError("invalid", 400);
        if (mode === "not_found") throw new WorkspaceAPIError("not_found", 404);
        if (mode === "capacity") throw new WorkspaceAPIError("capacity", 507);
        return makeRecord({ revision: rec.revision + 1, name, tree });
      },
      onStateChange: (s) => states.push(s),
    });
    q.set(makeSnap("Ops", tree2), 0);
    await flushMicrotasks();
    equal(q.state, { kind: "failed", reason: "refused" }, "400 maps to failed/refused");

    mode = "ok";
    q.resumeWith(makeSnap("Ops", tree3), 0);
    await flushMicrotasks();
    equal(q.state.kind, "saved", "resumeWith recovers from refused");
    equal(q.revision, 2, "recovered save incremented revision");

    mode = "not_found";
    q.set(makeSnap("Ops", s1), 0);
    await flushMicrotasks();
    equal(q.state, { kind: "failed", reason: "deleted" }, "404 maps to failed/deleted");
    assert(states.length > 0, "state transitions observed");
  }

  // 13. Earlier timed-out write followed by a second edit recognizes our own
  //     committed write on 409 and re-pumps the newer edit without a false conflict.
  {
    const clock = new FakeClock();
    const sent: Array<{ rev: number; desc: string }> = [];
    const states: string[] = [];
    let calls = 0;
    const snap1 = makeSnap("Ops", tree2, "first");
    const snap2 = makeSnap("Ops", tree3, "second");
    const q = new WorkspaceSaveQueue(makeRecord({ revision: 1, tree: s1 }), {
      now: () => clock.nowMs,
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
      update: async (rec, name, tree, meta) => {
        calls += 1;
        sent.push({ rev: rec.revision, desc: meta.description ?? "" });
        if (calls === 1) throw new Error("timeout");
        if (calls === 2) {
          // Server committed snap1 (rev 2) before client timed out; snap2 against rev 1 gets 409 carrying snap1.
          throw new WorkspaceAPIError("conflict", 409, makeRecord({ revision: 2, name: "Ops", tree: tree2, description: "first" }));
        }
        return makeRecord({ revision: rec.revision + 1, name, tree, description: meta.description });
      },
      onStateChange: (s) => states.push(s.kind),
    });

    q.set(snap1, 0);
    await flushMicrotasks();
    equal(q.state.kind, "retrying", "first timed-out write enters retrying");
    // Edit again while retrying (keeps backoff intact!)
    q.set(snap2, 250);
    equal(q.state.kind, "retrying", "editing while retrying must keep retrying state");
    clock.advance(250);
    await flushMicrotasks();
    equal(calls, 1, "editing while retrying must NOT reset backoff to 250ms");
    // Advance full 1000ms backoff -> sends snap2 against rev 1 -> 409 carrying snap1 -> adopts rev 2 -> sends snap2 against rev 2!
    clock.advance(750);
    await flushMicrotasks();
    equal(sent, [
      { rev: 1, desc: "first" },
      { rev: 1, desc: "second" },
      { rev: 2, desc: "second" },
    ], "must recognize earlier timed-out write and re-pump newer edit against rev 2");
    equal(q.state.kind, "saved", "settled saved without false conflict");
    equal(q.revision, 3, "revision advanced to 3");
    equal(states.includes("conflict"), false, "never entered false conflict");
  }

  // 14. Reverting back to the acknowledged snapshot while retrying a definite
  //     429 non-commit cancels backoff cleanly.
  {
    const clock = new FakeClock();
    let calls = 0;
    const q = new WorkspaceSaveQueue(makeRecord({ revision: 1, tree: s1 }), {
      now: () => clock.nowMs,
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
      update: async () => {
        calls += 1;
        throw new WorkspaceAPIError("rate_limited", 429);
      },
    });
    q.set(makeSnap("Ops", tree2), 0);
    await flushMicrotasks();
    equal(q.state.kind, "retrying", "entered retrying on 429");
    q.set(makeSnap("Ops", s1), 250);
    equal(q.state.kind, "saved", "reverting to acknowledged state cancels retry");
    clock.advance(60_000);
    await flushMicrotasks();
    equal(calls, 1, "no further retries after reverting to acknowledged state");
  }

  // 15. Ambiguous PUT (timeout/network/5xx) followed by undo back to A MUST NOT
  //     short-circuit to saved: it reconciles against the server and restores A.
  {
    const clock = new FakeClock();
    const sent: Array<{ rev: number; name: string }> = [];
    let calls = 0;
    const snapA = makeSnap("Ops", s1);
    const snapB = makeSnap("OpsB", tree2);
    const q = new WorkspaceSaveQueue(makeRecord({ revision: 1, name: "Ops", tree: s1 }), {
      now: () => clock.nowMs,
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
      update: async (rec, name, tree) => {
        calls += 1;
        sent.push({ rev: rec.revision, name });
        if (calls === 1) throw new Error("request timed out");
        if (calls === 2) {
          // Server actually committed snapB (rev 2) before timing out!
          throw new WorkspaceAPIError("conflict", 409, makeRecord({ revision: 2, name: "OpsB", tree: tree2 }));
        }
        return makeRecord({ revision: rec.revision + 1, name, tree });
      },
    });
    q.set(snapB, 0);
    await flushMicrotasks();
    equal(q.state.kind, "retrying", "ambiguous PUT enters retrying");
    equal(q.hasUncertainOutcome(), true, "uncertain outcome tracked");
    // Revert locally to snapA: must NOT claim saved without reconciling server!
    q.set(snapA, 0);
    equal(q.state.kind, "retrying", "reverting after ambiguous PUT must keep retrying");
    clock.advance(1000);
    await flushMicrotasks();
    equal(sent, [
      { rev: 1, name: "OpsB" },
      { rev: 1, name: "Ops" },
      { rev: 2, name: "Ops" },
    ], "must reconcile committed snapB on 409 and then write snapA at rev 2");
    equal(q.state.kind, "saved", "settled saved after authoritative reconciliation");
    equal(q.revision, 3, "revision advanced to 3");
    equal(q.acknowledged.name, "Ops", "server restored to A");
    equal(q.hasUncertainOutcome(), false, "uncertain outcome cleared on ack");
  }

  // 16. Rejected name collision for earlier rename B must NOT overwrite a newer
  //     desired rename C queued while B was in flight.
  {
    const clock = new FakeClock();
    const sentNames: string[] = [];
    const nameTakenCalls: string[] = [];
    let releaseFirst!: () => void;
    let calls = 0;
    const q = new WorkspaceSaveQueue(makeRecord({ revision: 1, name: "Alpha", tree: s1 }), {
      now: () => clock.nowMs,
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
      update: async (rec, name, tree) => {
        calls += 1;
        sentNames.push(name);
        if (calls === 1) {
          await new Promise<void>((resolve) => { releaseFirst = resolve; });
          throw new WorkspaceAPIError("conflict", 409, makeRecord({ workspaceId: "ws-other", revision: 1, name: "TakenName", tree: s1 }));
        }
        return makeRecord({ revision: rec.revision + 1, name, tree });
      },
      onNameTaken: (taken) => nameTakenCalls.push(taken),
    });
    q.set(makeSnap("TakenName", s1), 0);
    await flushMicrotasks();
    // While "TakenName" PUT is in flight, operator types a newer valid name "Charlie".
    q.set(makeSnap("Charlie", s1), 250);
    releaseFirst();
    await flushMicrotasks();
    equal(sentNames, ["TakenName", "Charlie"], "newer desired rename C must be sent immediately, not reverted to Alpha");
    equal(nameTakenCalls, [], "stale name collision must not fire onNameTaken for superseded rename");
    equal(q.acknowledged.name, "Charlie", "server committed Charlie");
    equal(q.state.kind, "saved", "queue settled saved");
  }

  // 17. Detached queue drains in-flight + queued PUTs without firing detached
  //     page callbacks, and invokes onIdle once settled.
  {
    const clock = new FakeClock();
    const sentNames: string[] = [];
    let pageCallbacksFired = 0;
    let idleFired = 0;
    let releaseFirst!: () => void;
    let calls = 0;
    const q = new WorkspaceSaveQueue(makeRecord({ revision: 1, name: "Beta", tree: s1 }), {
      now: () => clock.nowMs,
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
      update: async (rec, name, tree) => {
        calls += 1;
        sentNames.push(name);
        if (calls === 1) {
          await new Promise<void>((resolve) => { releaseFirst = resolve; });
        }
        return makeRecord({ revision: rec.revision + 1, name, tree });
      },
      onAck: () => { pageCallbacksFired += 1; },
      onStateChange: () => { pageCallbacksFired += 1; },
    });
    q.set(makeSnap("FirstName", s1), 0);
    await flushMicrotasks();
    q.set(makeSnap("SecondName", s1), 250);
    const beforeDetach = pageCallbacksFired;
    q.detachCallbacks(() => { idleFired += 1; });
    q.flush();
    releaseFirst();
    await flushMicrotasks();
    equal(sentNames, ["FirstName", "SecondName"], "detached queue must drain follow-up queued PUT");
    equal(pageCallbacksFired, beforeDetach, "detached callbacks must never fire into torn-down page");
    equal(q.acknowledged.name, "SecondName", "SecondName committed durably");
    equal(idleFired, 1, "onIdle fired once detached queue settled");
  }

  // 18. rewriteTrees + observeSessionRename update desired, ackedBody, and
  //     unconfirmedSentBodies so a retrying PUT after a tmux rename never
  //     writes the old session name back, while passive observeAuthoritative
  //     still refuses to advance a busy queue.
  {
    const clock = new FakeClock();
    const sentTrees: WorkspaceNode[] = [];
    let calls = 0;
    const renamed = leaf({ realm: "local", server: "default", name: "ws02-renamed" });
    const q = new WorkspaceSaveQueue(makeRecord({ revision: 1, name: "Ops", tree: s1 }), {
      now: () => clock.nowMs,
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
      update: async (rec, name, tree) => {
        calls += 1;
        sentTrees.push(tree);
        if (calls === 1) throw new WorkspaceAPIError("unavailable", 503);
        return makeRecord({ revision: rec.revision + 1, name, tree });
      },
    });
    q.set(makeSnap("Ops", tree2), 0);
    await flushMicrotasks();
    equal(q.state.kind, "retrying", "503 enters retrying");
    // Session ws02 renamed -> ws02-renamed on server (rev 1 -> 2).
    q.rewriteTrees((tree) => (tree === tree2 ? split("row", [s1, renamed]) : tree));
    const renamedRec = makeRecord({ revision: 2, name: "Ops", tree: s1 });
    equal(q.observeAuthoritative(renamedRec), false, "passive observeAuthoritative refuses retrying queue");
    equal(q.observeSessionRename(makeRecord({ revision: 3, name: "Ops", tree: s1 })), false, "observeSessionRename refuses revision gap");
    equal(q.observeSessionRename(renamedRec), true, "observeSessionRename advances exact +1 rename bump");
    q.retryNow();
    await flushMicrotasks();
    equal(q.state.kind, "saved", "retry saved cleanly against rev 2");
    equal(sentTrees.length, 2, "retried once");
    equal(sentTrees[1], split("row", [s1, renamed]), "retried PUT sent renamed leaf, never old ws02");
  }

  // 19. rewriteTrees while a PUT with the pre-rename tree is IN FLIGHT advances
  //     version so the stale ack immediately triggers a corrective follow-up PUT,
  //     and updateConflictCurrent keeps "Use theirs" current across a rename.
  {
    const clock = new FakeClock();
    const sentTrees: WorkspaceNode[] = [];
    let releaseFirst!: () => void;
    let calls = 0;
    const renamed = leaf({ realm: "local", server: "default", name: "ws02-renamed" });
    const q = new WorkspaceSaveQueue(makeRecord({ revision: 1, name: "Ops", tree: s1 }), {
      now: () => clock.nowMs,
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
      update: async (rec, name, tree) => {
        calls += 1;
        sentTrees.push(tree);
        if (calls === 1) {
          await new Promise<void>((resolve) => { releaseFirst = resolve; });
        }
        return makeRecord({ revision: rec.revision + 1, name, tree });
      },
    });
    q.set(makeSnap("Ops", tree2), 0);
    await flushMicrotasks();
    equal(calls, 1, "first PUT (with old ws02) in flight");
    // Session renamed while PUT #1 is still in flight!
    q.rewriteTrees((tree) => (tree === tree2 ? split("row", [s1, renamed]) : tree));
    equal(q.observeSessionRename(makeRecord({ revision: 2, name: "Ops", tree: s1 })), false, "observeSessionRename does not mutate ack while PUT is in flight");
    releaseFirst();
    await flushMicrotasks();
    equal(calls, 2, "stale ack must immediately trigger corrective follow-up PUT");
    equal(sentTrees[1], split("row", [s1, renamed]), "corrective PUT persisted renamed leaf");
    equal(q.state.kind, "saved", "settled saved after corrective PUT");

    // Conflicted queue updates conflict.current cleanly on rename.
    const conflictQ = new WorkspaceSaveQueue(makeRecord({ revision: 1, name: "Ops", tree: s1 }), {
      update: async () => {
        throw new WorkspaceAPIError("conflict", 409, makeRecord({ revision: 2, name: "Ops", tree: tree2 }));
      },
    });
    conflictQ.set(makeSnap("Ops", tree3), 0);
    await flushMicrotasks();
    assert(conflictQ.state.kind === "conflict", "entered conflict");
    conflictQ.observeSessionRename(makeRecord({ revision: 3, name: "Ops", tree: split("row", [s1, renamed]) }));
    assert(conflictQ.state.kind === "conflict" && conflictQ.state.current?.revision === 3, "conflict current updated to rev 3");
    equal(conflictQ.state.current?.tree, split("row", [s1, renamed]), "Use theirs sees renamed tree");
  }

  // 20. observeAuthoritative MUST NOT advance a busy, retrying, conflict, or failed queue.
  {
    const clock = new FakeClock();
    let calls = 0;
    const sentRevs: number[] = [];
    const remote2 = makeRecord({ revision: 2, name: "Ops", tree: split("row", [s1, s3]), description: "remote" });
    const q = new WorkspaceSaveQueue(makeRecord({ revision: 1, name: "Ops", tree: s1 }), {
      now: () => clock.nowMs,
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
      update: async (rec) => {
        calls += 1;
        sentRevs.push(rec.revision);
        if (calls === 1) throw new WorkspaceAPIError("rate_limited", 429);
        throw new WorkspaceAPIError("conflict", 409, remote2);
      },
    });
    q.set(makeSnap("Ops", tree2), 0);
    await flushMicrotasks();
    equal(q.state.kind, "retrying", "retrying after 429");
    equal(q.observeAuthoritative(remote2), false, "observeAuthoritative refuses to advance retrying queue");
    equal(q.revision, 1, "revision stays at 1 so next retry triggers honest 409");
    q.retryNow();
    await flushMicrotasks();
    equal(sentRevs, [1, 1], "retry still uses base rev 1 instead of silently overwriting rev 2");
    equal(q.state.kind, "conflict", "entered conflict instead of overwriting remote rev 2");
    equal(q.observeAuthoritative(makeRecord({ revision: 3, tree: tree3 })), false, "observeAuthoritative refuses to advance conflicted queue");
  }

  // 21. resumeWith recovers from capacity (507) but preserves deleted (404) while updating desired.
  {
    const clock = new FakeClock();
    let mode: "capacity" | "ok" | "deleted" = "capacity";
    const q = new WorkspaceSaveQueue(makeRecord({ revision: 1, tree: s1 }), {
      now: () => clock.nowMs,
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
      update: async (rec, name, tree) => {
        if (mode === "capacity") throw new WorkspaceAPIError("capacity", 507);
        if (mode === "deleted") throw new WorkspaceAPIError("not_found", 404);
        return makeRecord({ revision: rec.revision + 1, name, tree });
      },
    });
    q.set(makeSnap("Ops", tree2), 0);
    await flushMicrotasks();
    equal(q.state, { kind: "failed", reason: "capacity" }, "507 maps to failed/capacity");
    mode = "ok";
    q.resumeWith(makeSnap("Ops", tree3), 0);
    await flushMicrotasks();
    equal(q.state.kind, "saved", "resumeWith recovers from capacity failure");
    equal(q.revision, 2, "recovered capacity write advanced revision");

    mode = "deleted";
    q.set(makeSnap("Ops", s1), 0);
    await flushMicrotasks();
    equal(q.state, { kind: "failed", reason: "deleted" }, "404 maps to failed/deleted");
    q.resumeWith(makeSnap("Ops", tree2), 0);
    await flushMicrotasks();
    equal(q.state, { kind: "failed", reason: "deleted" }, "deleted stays failed on resumeWith");
    equal(q.desiredSnapshot.tree, tree2, "desired snapshot updated for Save as new workspace");
  }

  // 22. Pending unload recovery round-trip across all four server states.
  {
    const mem = new Map<string, string>();
    const storage = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => { mem.set(k, v); },
      removeItem: (k: string) => { mem.delete(k); },
    };
    const clock = new FakeClock();
    let releasePut1!: () => void;
    const liveQueue = new WorkspaceSaveQueue(makeRecord({ revision: 1, tree: s1 }), {
      now: () => clock.nowMs,
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
      update: () => new Promise<WorkspaceRecord>((resolve) => {
        releasePut1 = () => resolve(makeRecord({ revision: 2, tree: tree2 }));
      }),
    });
    // PUT A (tree2) is in flight while newer edit B (tree3) is queued behind it.
    liveQueue.set(makeSnap("Ops", tree2), 0);
    liveQueue.set(makeSnap("Ops", tree3), 250);
    const exported = liveQueue.exportPendingRecovery();
    assert(exported !== undefined, "busy queue exports recovery record");
    equal(exported.baseRevision, 1, "exported base revision");
    equal(exported.unconfirmed.length, 1, "in-flight PUT A recorded as unconfirmed");
    writePendingWorkspaceRecoveries(storage, new Map<string, WorkspacePendingRecovery>([[exported.workspaceId, exported]]));
    const parsedMap = readPendingWorkspaceRecoveries(storage);
    const recovery = parsedMap.get(exported.workspaceId);
    assert(recovery !== undefined, "recovery round-tripped through sessionStorage");

    // Case A: Latest save (B) already landed -> discarded (undefined).
    const caseA = WorkspaceSaveQueue.restorePendingRecovery(makeRecord({ revision: 3, tree: tree3 }), recovery, {
      update: async () => fail("must not PUT when already landed"),
    });
    equal(caseA, undefined, "already-landed desired snapshot discards recovery");

    // Case B: Earlier in-flight save (A) landed -> adopts rev 2 and saves B immediately!
    const sentB: number[] = [];
    const caseB = WorkspaceSaveQueue.restorePendingRecovery(makeRecord({ revision: 2, tree: tree2 }), recovery, {
      update: async (rec, name, tree) => {
        sentB.push(rec.revision);
        return makeRecord({ revision: rec.revision + 1, name, tree });
      },
    });
    assert(caseB !== undefined, "case B creates recovery queue");
    await flushMicrotasks();
    equal(sentB, [2], "case B sends desired B against rev 2 without false conflict");
    equal(caseB.state.kind, "saved", "case B settled saved");
    equal(caseB.revision, 3, "case B advanced to rev 3");

    // Case C: Nothing landed yet (rev 1) -> sends desired B against rev 1.
    const sentC: number[] = [];
    const caseC = WorkspaceSaveQueue.restorePendingRecovery(makeRecord({ revision: 1, tree: s1 }), recovery, {
      update: async (rec, name, tree) => {
        sentC.push(rec.revision);
        return makeRecord({ revision: rec.revision + 1, name, tree });
      },
    });
    assert(caseC !== undefined, "case C creates recovery queue");
    await flushMicrotasks();
    equal(sentC, [1], "case C sends desired B against rev 1");
    equal(caseC.state.kind, "saved", "case C settled saved");

    // Case D: Another device wrote an unrelated rev 2 -> enters conflict without overwriting!
    let caseDPuts = 0;
    const remoteOther = makeRecord({ revision: 2, tree: split("row", [s1, s3]), description: "other-device" });
    const caseD = WorkspaceSaveQueue.restorePendingRecovery(remoteOther, recovery, {
      update: async () => { caseDPuts += 1; return remoteOther; },
    });
    assert(caseD !== undefined, "case D creates conflicted queue");
    equal(caseDPuts, 0, "case D must never overwrite another device's change");
    assert(caseD.state.kind === "conflict", "case D enters conflict");
    equal(caseD.state.current?.revision, 2, "case D carries server conflict record");

    clearPendingWorkspaceRecovery(storage, exported.workspaceId);
    equal(readPendingWorkspaceRecoveries(storage).size, 0, "cleared recovery entry");
    releasePut1();
  }

  console.log("workspace save queue unit tests: PASS");
}

void run().catch((err) => {
  console.error(err);
  throw err;
});
