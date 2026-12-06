// Controller-level pins for an in-place session switch.
//
// The projection observer is presentation only: a throw from it inside the
// switch commit, after the point of no return, must not be read as a commit
// failure and must not render a terminal `attachment_failed` verdict over a
// session that already committed. Settlement failures that are NOT
// presentation-only stay terminal, and a failure before the identity is
// replaced stays an ordinary pre-commit refusal.
//
// The projection-detail guard is keyed by the controller's CURRENT resolved
// incarnation, not the one it was constructed with (workspace rotationC under session switch's
// replaceable identity). After a switch A -> B the guard must accept B's key
// and refuse A's; keying by the construction-time `options.incarnationKey`
// inverts both answers.
//
// Why the class is driven this way: `new UnifiedPaneController(...)` builds a
// `UnifiedTerminalPage` (xterm, a live DOM, a WebSocket transport), which a
// node unit bundle has no way to supply, and the browser suites cannot
// separate the two spellings of the guard because the commit already clears
// the outgoing detail (both then behave alike on a live tree). So the real
// prototype methods run against explicit collaborator stubs: every field the
// exercised methods read is set here by name, and nothing is re-implemented.
const assert = {
  equal<T>(actual: T, expected: T, message?: string): void {
    if (actual !== expected) throw new Error(`${message ?? "assertion failed"}: ${JSON.stringify(actual)} !== ${JSON.stringify(expected)}`);
  },
};

import { UnifiedPaneController, type ResolvedPaneIdentity, type UnifiedPaneObserver } from "../src/unified_pane_controller";
import type { DashboardSession } from "../src/dashboard";
import type { UnifiedInventoryDetail } from "../src/unified_close_policy";

const DETAIL: UnifiedInventoryDetail = "rotation_deferred_alt_screen";

const dashboardSession = (name: string, draftScope: string): DashboardSession => Object.freeze({
  handles: Object.freeze({ alias: `alias-${name}`, observe: `observe-${name}`, control: `control-${name}` }),
  realm: "local", uid: 1000, server: "private", serverStatus: "ok", sessionId: `$${draftScope}`,
  name, width: 80, height: 24, attached: 0, activity: 1_000, aliases: Object.freeze([]), draftScope,
  unified: Object.freeze({ state: "open", origin: "birth" }),
});

const resolvedIdentity = (session: DashboardSession): ResolvedPaneIdentity => Object.freeze({
  selector: Object.freeze({ realm: session.realm, server: session.server, name: session.name }),
  incarnationKey: session.draftScope,
  sessionId: session.sessionId,
});

const runtimeIdentity = (session: DashboardSession) => Object.freeze({
  resolved: resolvedIdentity(session),
  incarnationKey: session.draftScope,
  sessionName: session.name,
  session,
});

type Harness = Readonly<{
  controller: UnifiedPaneController;
  commit(session: DashboardSession): void;
  details: (UnifiedInventoryDetail | undefined)[];
  presentations: string[];
  failures: string[];
  endpoints: string[];
}>;

// Builds a controller whose exercised methods are the real ones. `page` and
// `transport` are the two collaborators the commit primitive calls; both are
// recorded so the pins can read what the commit did.
const harness = (initial: DashboardSession, observer: UnifiedPaneObserver): Harness => {
  const details: (UnifiedInventoryDetail | undefined)[] = [];
  const presentations: string[] = [];
  const failures: string[] = [];
  const endpoints: string[] = [];
  const recordingObserver: UnifiedPaneObserver = Object.freeze({
    ...observer,
    projectionDetail: (detail) => { details.push(detail); observer.projectionDetail?.(detail); },
  });
  const page = {
    replaceSessionPresentation: (value: { sessionName: string }) => { presentations.push(value.sessionName); },
    failSessionSwitch: (reason: string) => { failures.push(reason); },
  };
  const transport = {
    invalidateEndpointWork: () => {},
    replaceEndpoint: (_endpoint: unknown, reason: string) => { endpoints.push(reason); },
  };
  const fields = {
    options: Object.freeze({ incarnationKey: initial.draftScope, observer: recordingObserver }),
    host: Object.freeze({ observer: recordingObserver }),
    page, transport,
    currentIdentity: runtimeIdentity(initial),
    projectionDetail: undefined as UnifiedInventoryDetail | undefined,
    operationToken: 0,
    counters: { sourceRemints: 0, identityRemints: 0, takeovers: 0, adoptions: 0, switches: 0 },
    committedOnce: true,
    connected: true,
    disposed: false,
    snapshotGeneration: 1,
    lastControlHandle: initial.handles.control as string | undefined,
    lastControlHandleIdentity: initial.draftScope as string | null,
    reloadMintAbort: undefined as AbortController | undefined,
  };
  Object.setPrototypeOf(fields, UnifiedPaneController.prototype);
  const controller = fields as unknown as UnifiedPaneController;
  const commit = (session: DashboardSession): void => {
    const prepared = Object.freeze({
      abort: new AbortController(),
      session,
      identity: runtimeIdentity(session),
      endpoint: { url: `wss://fixture/${session.name}` },
      presentation: Object.freeze({ sessionName: session.name, composerStorageScope: session.draftScope }),
    });
    (controller as unknown as { commitSessionSwitch(value: unknown): void }).commitSessionSwitch(prepared);
  };
  return Object.freeze({ controller, commit, details, presentations, failures, endpoints });
};

const alpha = dashboardSession("alpha", "scope-a");
const beta = dashboardSession("beta", "scope-b");

// --- The re-keyed guard.
{
  const h = harness(alpha, {});

  assert.equal(h.controller.updateProjectionDetail("scope-a", DETAIL), true, "the birth incarnation must accept its own detail");
  assert.equal(h.controller.state().projectionDetail, DETAIL, "the accepted detail was not recorded");
  assert.equal(h.details.length, 1, "the observer did not fire for the accepted detail");

  h.commit(beta);
  assert.equal(h.controller.state().incarnationKey, "scope-b", "the commit did not replace the identity");
  assert.equal(h.presentations.join(","), "beta", "the commit did not replace the presentation");
  assert.equal(h.endpoints.join(","), "session_switch", "the commit did not replace the endpoint");
  assert.equal(h.failures.length, 0, "an ordinary commit rendered a failure");
  // The commit clears A's detail: it named a session this controller no
  // longer holds.
  assert.equal(h.details.length, 2, "the commit did not notify the cleared detail");
  assert.equal(h.details[1], undefined, "the commit cleared the detail with the wrong value");
  assert.equal(h.controller.state().projectionDetail, undefined, "A's detail survived the commit");

  // The property under pin: B's key is the only accepted key.
  const before = h.details.length;
  assert.equal(h.controller.updateProjectionDetail("scope-b", DETAIL), true, "the switched controller refused its own current incarnation key");
  assert.equal(h.controller.state().projectionDetail, DETAIL, "the switched controller did not record B's detail");
  assert.equal(h.details.length, before + 1, "the observer did not fire for B's detail");
  assert.equal(h.details[before], DETAIL, "the observer received the wrong detail for B");
}

{
  const h = harness(alpha, {});
  h.commit(beta);
  const before = h.details.length;
  assert.equal(h.controller.updateProjectionDetail("scope-a", DETAIL), false, "a stale incarnation key was accepted after the switch");
  assert.equal(h.controller.state().projectionDetail, undefined, "a stale key mutated the projection detail");
  assert.equal(h.details.length, before, "a stale key fired the projection observer");
}

// A disposed controller refuses every key, current or stale.
{
  const h = harness(alpha, {});
  (h.controller as unknown as { disposed: boolean }).disposed = true;
  assert.equal(h.controller.updateProjectionDetail("scope-a", DETAIL), false, "a disposed controller accepted a detail");
  assert.equal(h.details.length, 0, "a disposed controller fired the projection observer");
}

// --- The presentation observer cannot terminalize a committed switch.
{
  let thrown = 0;
  const h = harness(alpha, {
    projectionDetail: () => { thrown += 1; throw new Error("presentation observer failed"); },
  });
  // Give the controller a detail to clear, so the commit reaches the throwing
  // observer after the point of no return.
  assert.equal(h.controller.updateProjectionDetail("scope-a", DETAIL), true, "the detail the commit must clear was refused");
  assert.equal(thrown, 1, "the throwing observer was not reached before the commit");

  h.commit(beta);
  assert.equal(thrown, 2, "the commit did not reach the throwing observer");
  assert.equal(h.failures.length, 0, `a presentation observer throw terminalized a committed switch: ${JSON.stringify(h.failures)}`);
  assert.equal(h.controller.state().incarnationKey, "scope-b", "the switch did not commit B");
  assert.equal(h.presentations.join(","), "beta", "the commit stopped before replacing the presentation");
  assert.equal(h.endpoints.join(","), "session_switch", "the commit stopped before replacing the endpoint");
  assert.equal(h.controller.state().counters.switches, 1, "the committed switch was not counted");
  // The refusal path is unchanged for the ordinary caller: the observer still
  // throws inside `updateProjectionDetail`, and the caller still gets true.
  assert.equal(h.controller.updateProjectionDetail("scope-b", DETAIL), true, "a throwing observer changed the guard's answer");
  assert.equal(h.controller.state().projectionDetail, DETAIL, "a throwing observer discarded the recorded detail");
}

// A commit that fails BEFORE the identity is replaced is still a pre-commit
// refusal, not a terminal B verdict: the isolation above must not swallow it.
{
  const h = harness(alpha, {});
  (h.controller as unknown as { transport: { invalidateEndpointWork(): void } }).transport.invalidateEndpointWork = () => {
    throw new Error("endpoint work could not be invalidated");
  };
  let refused = "";
  try { h.commit(beta); } catch (error) { refused = (error as Error).message; }
  assert.equal(refused, "session switch commit failed before identity replacement", "a pre-commit failure was not raised as a refusal");
  assert.equal(h.controller.state().incarnationKey, "scope-a", "a refused commit replaced the identity");
  assert.equal(h.failures.length, 0, "a pre-commit refusal rendered a terminal verdict");
}

// A settlement failure AFTER the point of no return is still terminal.
{
  const h = harness(alpha, {});
  (h.controller as unknown as { page: { replaceSessionPresentation(value: unknown): void } }).page.replaceSessionPresentation = () => {
    throw new Error("presentation replacement failed");
  };
  h.commit(beta);
  assert.equal(h.controller.state().incarnationKey, "scope-b", "the identity was rolled back after the point of no return");
  assert.equal(h.failures.join(","), "attachment_failed", "a post-commit settlement failure was not terminal");
}

// --- The observer hears a close before the page's reaction to it. A page that
// stops at once inside its close handling (the reattach burst limit detaches)
// reports DETACHED through the same sink before its close call returns; the
// observer must not then overwrite that stop with the close that caused it.
{
  type Sink = Readonly<{ transportClosed(generation: number, reason: string): void; reconnectStatus(status: unknown): void }>;
  const events: string[] = [];
  let sink: Sink | undefined;
  const page = {
    transportClosed: (_generation: number, reason: string) => { sink?.reconnectStatus(Object.freeze({ state: "DETACHED", attempt: 0, reason })); },
    reconnectStatus: () => {},
  };
  const observer: UnifiedPaneObserver = Object.freeze({
    transportClosed: (_generation: number, reason: string) => { events.push(`closed:${reason}`); },
    reconnectStatus: (status) => { events.push(`status:${status.state}`); },
  });
  const fields = { page, reconnecting: false, host: Object.freeze({ observer }) };
  Object.setPrototypeOf(fields, UnifiedPaneController.prototype);
  sink = (fields as unknown as { observingSink(): Sink }).observingSink();
  sink.transportClosed(1, "subscriber_lagged");
  assert.equal(events.join(","), "closed:subscriber_lagged,status:DETACHED", "the observer heard the page's stop before the close that caused it");
}

// --- Swappable host policy & reparenting (desktop /terminal → scratch promotion seam).
{
  type Sink = Readonly<{ transportClosed(generation: number, reason: string): void; openTransport(generation: number): void }>;
  const oldEvents: string[] = [];
  const newEvents: string[] = [];
  const pageCalls: string[] = [];
  let forgotReload = 0;
  const inflightReload = new AbortController();
  const page = {
    openTransport: () => {},
    transportClosed: () => {},
    abortPanePathRefresh: () => {},
    setPanePath: () => {},
    updateHostPolicy: (next: Readonly<{ loadWorkspaces?: unknown; watchReadOnly?: unknown }>) => {
      pageCalls.push(`policy:ws=${next.loadWorkspaces ? "yes" : "no"}:watch=${next.watchReadOnly ? "yes" : "no"}`);
    },
    reparentTo: (_root: unknown, workspaceCell: boolean) => {
      pageCalls.push(`reparent:${workspaceCell}`);
    },
  };
  const fields = {
    page,
    disposed: false,
    reconnecting: false,
    snapshotGeneration: 0,
    reloadMintAbort: inflightReload as AbortController | undefined,
    host: Object.freeze({
      resolveInventory: async () => { throw new Error("unused"); },
      forgetReloadHandle: () => { forgotReload += 1; },
      observer: Object.freeze({
        openTransport: (gen: number) => { oldEvents.push(`open:${gen}`); },
        transportClosed: (gen: number, reason: string) => { oldEvents.push(`closed:${gen}:${reason}`); },
      }),
    }),
  };
  Object.setPrototypeOf(fields, UnifiedPaneController.prototype);
  const controller = fields as unknown as UnifiedPaneController;
  const sink = (fields as unknown as { observingSink(): Sink }).observingSink();
  sink.openTransport(1);
  assert.equal(oldEvents.join(","), "open:1", "initial observer must receive pre-promotion events");

  controller.setHostPolicy(Object.freeze({
    resolveInventory: async () => { throw new Error("unused"); },
    observer: Object.freeze({
      openTransport: (gen: number) => { newEvents.push(`open:${gen}`); },
      transportClosed: (gen: number, reason: string) => { newEvents.push(`closed:${gen}:${reason}`); },
    }),
  }), 7);

  assert.equal(inflightReload.signal.aborted, true, "setHostPolicy must abort in-flight single-terminal reload mint");
  assert.equal(forgotReload, 1, "setHostPolicy must clear the outgoing single-terminal reload handle");
  assert.equal(fields.snapshotGeneration, 7, "setHostPolicy must synchronize workspace snapshot generation");
  assert.equal(pageCalls.join(","), "policy:ws=no:watch=no", "setHostPolicy must propagate cleared single-terminal policies to page");

  controller.reparentTo({} as HTMLElement, true);
  assert.equal(pageCalls.join(","), "policy:ws=no:watch=no,reparent:true", "reparentTo must forward to page");

  sink.transportClosed(1, "control_displaced");
  assert.equal(oldEvents.join(","), "open:1", "old observer must receive zero events after promotion");
  assert.equal(newEvents.join(","), "closed:1:control_displaced", "new workspace observer must receive events on the existing sink");
}

// --- Promotion arbitration & verified-identity gate.
{
  const makePromoController = (overrides: Record<string, unknown> = {}) => {
    const fields = {
      options: Object.freeze({ capabilityMode: "control" }),
      page: {
        committedGeometry: () => Object.freeze({ columns: 80, rows: 24, committed: true }),
      },
      transport: {
        sessionSwitchState: () => Object.freeze({ retryToken: 0, generation: 1, socketState: "open" as const }),
        endpointReplacementBusy: () => false,
      },
      currentIdentity: runtimeIdentity(alpha),
      connected: true,
      disposed: false,
      reconnecting: false,
      switchPending: false,
      refitPending: false,
      promotionPending: false,
      identityVerified: true,
      operationToken: 3,
      ...overrides,
    };
    Object.setPrototypeOf(fields, UnifiedPaneController.prototype);
    return fields as unknown as UnifiedPaneController;
  };

  // Unverified handle-only attachment must decline promotion.
  assert.equal(makePromoController({ identityVerified: false }).tryLockForPromotion(), undefined, "unverified attachment must refuse promotion lock");
  // In-flight session switch must decline promotion.
  assert.equal(makePromoController({ switchPending: true }).tryLockForPromotion(), undefined, "in-flight switch must refuse promotion lock");
  // Displaced / non-open socket must decline promotion.
  assert.equal(makePromoController({
    transport: {
      sessionSwitchState: () => Object.freeze({ retryToken: 0, generation: 1, socketState: "closed" as const }),
      endpointReplacementBusy: () => false,
    },
  }).tryLockForPromotion(), undefined, "closed/displaced socket must refuse promotion lock");

  // Acquiring the lock blocks concurrent switchSession and re-locking until released.
  const c = makePromoController();
  const lock = c.tryLockForPromotion();
  assert.equal(lock !== undefined, true, "verified live controller must grant promotion lock");
  assert.equal(lock!.operationToken, 3);
  assert.equal(lock!.incarnationKey, "scope-a");
  assert.equal(c.tryLockForPromotion(), undefined, "concurrent promotion lock must be refused");
  void (c as unknown as { switchSession(s: DashboardSession): Promise<Readonly<{ ok: boolean; message: string }>> }).switchSession(beta).then((res) => {
    assert.equal(res.ok, false, "switchSession must be refused while promotion lock is held");
    assert.equal(res.message, "Opening workspace…");
  });
  lock!.release();
  const lock2 = c.tryLockForPromotion();
  assert.equal(lock2 !== undefined, true, "releasing promotion lock must allow a subsequent lock");
  lock2!.release();
}

// --- A restored page reattaches only a pane that was live or recovering on its
// own: one stopped with a notice keeps it, so a restore can neither replay a
// refusal nor take control back from where the operator moved it.
for (const [recovering, expected] of [[true, 1], [false, 0]] as const) {
  let attaches = 0;
  let cancelledTakeovers = 0;
  const detaches: string[] = [];
  const transport = {
    recoveryActive: () => recovering,
    detach: (reason: string) => { detaches.push(reason); },
    attachAgain: () => { attaches += 1; },
  };
  const page = { cancelPendingTakeover: () => { cancelledTakeovers += 1; } };
  const fields = { transport, page, operationToken: 0, disposed: false, connected: true, resumeOnRestore: false };
  Object.setPrototypeOf(fields, UnifiedPaneController.prototype);
  const controller = fields as unknown as UnifiedPaneController;
  controller.suspend();
  if (recovering) controller.suspend();
  assert.equal(detaches.join(","), "page_hidden", "idempotent suspend must detach once when already suspended");
  assert.equal(cancelledTakeovers >= 1, true, "suspend must cancel any pending takeover");
  assert.equal(fields.operationToken >= 1, true, "suspend must invalidate in-flight operation tokens");
  assert.equal(controller.isSuspended(), recovering, "isSuspended must reflect whether resume will reattach");
  controller.resume();
  controller.resume();
  assert.equal(controller.isSuspended(), false, "resume must clear suspended state");
  assert.equal(attaches, expected, recovering ? "a recovering pane was not reattached exactly once" : "a pane stopped with a notice was reattached on restore");
}

// --- When the host cools/suspends a Warm-parked pane inside observer.transportClosed,
// observingSink must transition the page with "page_hidden" so hidden cooled cells
// never accumulate stale connection banners, reattach burst counts, or notices.
{
  for (const [suspendInObserver, incomingReason, expectedPageReason] of [
    [true, "browser_liveness", "page_hidden"],
    [true, "subscriber_lagged", "page_hidden"],
    [false, "browser_liveness", "browser_liveness"],
    [false, "control_displaced", "control_displaced"],
  ] as const) {
    const pageReasons: string[] = [];
    const transport = {
      recoveryActive: () => true,
      detach: () => undefined,
    };
    const page = {
      cancelPendingTakeover: () => undefined,
      transportClosed: (_gen: number, reason: string) => { pageReasons.push(reason); },
    };
    const fields: Record<string, unknown> = {
      transport,
      page,
      operationToken: 0,
      disposed: false,
      connected: true,
      resumeOnRestore: false,
      minIdentityReadOrder: 0,
    };
    Object.setPrototypeOf(fields, UnifiedPaneController.prototype);
    const controller = fields as unknown as UnifiedPaneController;
    fields.host = Object.freeze({
      observer: {
        transportClosed: () => {
          if (suspendInObserver) controller.suspend();
        },
      },
    });
    const sink = (fields as unknown as { observingSink(): { transportClosed(g: number, r: string): void } }).observingSink();
    sink.transportClosed(1, incomingReason);
    assert.equal(
      pageReasons.join(","),
      expectedPageReason,
      `suspendInObserver=${suspendInObserver} incoming=${incomingReason} expected page reason ${expectedPageReason}`,
    );
  }
}


// Inventory reads can resume out of order. A consumer that resumes with an
// older snapshot must not move the consumed generation back: the next refresh
// would then accept a snapshot this pane has already shown as new.
async function consumedGenerationNeverMovesBack(): Promise<void> {
  const asked: number[] = [];
  let generation = 1;
  const resolveInventory = async (_signal: AbortSignal, newerThan: number) => {
    asked.push(newerThan);
    return Object.freeze({ generation, readOrder: generation, inventory: Object.freeze({ realms: [], detachedAliases: [] }) });
  };
  const fields = {
    options: Object.freeze({ resolveInventory }),
    host: Object.freeze({ resolveInventory }),
    snapshotGeneration: 2,
    disposed: false,
  };
  Object.setPrototypeOf(fields, UnifiedPaneController.prototype);
  const inventory = (fields as unknown as { sessionInventory(refresh: boolean, signal: AbortSignal): Promise<unknown> }).sessionInventory.bind(fields);
  await inventory(true, new AbortController().signal);
  assert.equal(fields.snapshotGeneration, 2, "an older snapshot moved the consumed generation back");
  generation = 3;
  await inventory(true, new AbortController().signal);
  assert.equal(asked.join(","), "2,2", "a refresh did not ask for a snapshot newer than the one already shown");
  assert.equal(fields.snapshotGeneration, 3, "a newer snapshot was not recorded");
}

void consumedGenerationNeverMovesBack().then(() => console.log("unified pane controller tests PASS"));
