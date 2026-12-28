import {
  AgentActivityTracker,
  buildPaneAgentBadge,
  formatAttentionDocumentTitle,
  isWindowFocusedForViewed,
  maybeDispatchAgentNotifications,
  orderedAttentionSessions,
  pickNextAttentionSession,
  shouldPollHiddenAgentNotifications,
} from "../src/agent_activity_tracker";
import { DEFAULT_AGENT_PREFERENCES, setAgentProviderEnabled } from "../src/agent_preferences";
import type { DashboardSession } from "../src/dashboard";

function assert(condition: unknown, message: string): void {
  if (!condition) throw new Error(`Assertion failed: ${message}`);
}

function equal<T>(actual: T, expected: T, message?: string): void {
  if (actual !== expected) {
    throw new Error(`${message ? `${message}: ` : ""}expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

function makeSession(opts: {
  name: string;
  scope: string;
  handle: string;
  kind?: string;
  state: "working" | "idle" | "attention";
  reportedAt: number;
  alias?: string;
  launchCwd?: string;
}): DashboardSession {
  return {
    realm: "local",
    uid: 1000,
    server: "default",
    serverStatus: "ok",
    sessionId: `$${opts.name}`,
    name: opts.name,
    width: 120,
    height: 36,
    attached: 1,
    activity: opts.reportedAt,
    outputActivity: opts.reportedAt,
    draftScope: opts.scope,
    aliases: [],
    handles: { alias: "a", observe: "o", control: "c" },
    panePath: opts.launchCwd ?? "/workspace/demo-repo",
    agent: {
      kind: opts.kind ?? "claude",
      wireKind: opts.kind ?? "claude",
      handle: opts.handle,
      ...(opts.alias ? { alias: opts.alias } : {}),
      state: opts.state,
      presence: "reported",
      launchCwd: opts.launchCwd ?? "/workspace/demo-repo",
      reportedAt: opts.reportedAt,
      firstSeenAt: opts.reportedAt - 60,
      lastActiveAt: opts.reportedAt,
      revision: 1,
    },
  };
}

// 1. Baseline warmup + working -> idle transition on unviewed vs viewed pane + clearing on focus/working.
{
  const tracker = new AgentActivityTracker();
  const nowSec = 1_790_000_000;
  const s1Working = makeSession({ name: "s1", scope: "scope-1", handle: "ag_k7v2aaab", state: "working", reportedAt: nowSec - 10, alias: "API Lead" });
  const s2Working = makeSession({ name: "s2", scope: "scope-2", handle: "ag_k7v2aaac", state: "working", reportedAt: nowSec - 5, alias: "UI Lead" });

  // First observe establishes baseline — zero spurious transitions!
  const baseline = tracker.observe([s1Working, s2Working], DEFAULT_AGENT_PREFERENCES, new Set(["scope-1"]), nowSec * 1000);
  equal(baseline.newlyAttention.length, 0, "baseline must not fire attention");
  equal(baseline.newlyFinished.length, 0, "baseline must not fire finished");
  equal(tracker.isFinished("ag_k7v2aaab"), false);
  equal(tracker.isFinished("ag_k7v2aaac"), false);

  // Both become idle; scope-1 is viewed, scope-2 is NOT viewed.
  const s1Idle = makeSession({ name: "s1", scope: "scope-1", handle: "ag_k7v2aaab", state: "idle", reportedAt: nowSec + 10, alias: "API Lead" });
  const s2Idle = makeSession({ name: "s2", scope: "scope-2", handle: "ag_k7v2aaac", state: "idle", reportedAt: nowSec + 10, alias: "UI Lead" });
  const next = tracker.observe([s1Idle, s2Idle], DEFAULT_AGENT_PREFERENCES, new Set(["scope-1"]), (nowSec + 15) * 1000);
  equal(next.newlyFinished.length, 1, "only unviewed pane fires finished");
  equal(next.newlyFinished[0]!.key, "ag_k7v2aaac");
  equal(tracker.isFinished("ag_k7v2aaab"), false, "viewed pane must not show Done");
  equal(tracker.isFinished("ag_k7v2aaac"), true, "unviewed pane shows Done by handle");
  equal(tracker.isFinished("scope-2"), true, "unviewed pane shows Done by scope");
  assert(tracker.finishedKeys().has("ag_k7v2aaac") && tracker.finishedKeys().has("scope-2"), "finishedKeys includes handle and scope");

  // markViewed clears Done.
  equal(tracker.markViewed("scope-2"), true);
  equal(tracker.isFinished("ag_k7v2aaac"), false);
  equal(tracker.markViewed("scope-2"), false, "second markViewed is idempotent");

  // Re-enter working -> idle -> working clears Done automatically.
  tracker.observe([s2Working], DEFAULT_AGENT_PREFERENCES, new Set(), (nowSec + 20) * 1000);
  tracker.observe([s2Idle], DEFAULT_AGENT_PREFERENCES, new Set(), (nowSec + 25) * 1000);
  equal(tracker.isFinished("ag_k7v2aaac"), true);
  // P2-6: a single-poll transient realm outage must preserve Done rather than wiping state.
  tracker.observe([], DEFAULT_AGENT_PREFERENCES, new Set(), (nowSec + 26) * 1000);
  tracker.observe([s2Idle], DEFAULT_AGENT_PREFERENCES, new Set(), (nowSec + 27) * 1000);
  equal(tracker.isFinished("ag_k7v2aaac"), true, "Done must survive 1-poll transient outage");
  tracker.observe([s2Working], DEFAULT_AGENT_PREFERENCES, new Set(), (nowSec + 30) * 1000);
  equal(tracker.isFinished("ag_k7v2aaac"), false, "resuming work clears Done");
  // P2-6: working -> unknown (stale/present) -> idle still fires Done on unviewed pane.
  const s2Stale = makeSession({ name: "s2", scope: "scope-2", handle: "ag_k7v2aaac", state: "working", reportedAt: nowSec - 1800, alias: "UI Lead" });
  tracker.observe([s2Stale], DEFAULT_AGENT_PREFERENCES, new Set(), (nowSec + 35) * 1000);
  const afterStale = tracker.observe([s2Idle], DEFAULT_AGENT_PREFERENCES, new Set(), (nowSec + 40) * 1000);
  equal(afterStale.newlyFinished.length, 1, "working -> unknown -> idle must still fire finished");
  equal(tracker.isFinished("ag_k7v2aaac"), true);
  // Newly spawned waiting agent after baseline must fire newlyAttention.
  const s3Waiting = makeSession({ name: "s3", scope: "scope-3", handle: "ag_k7v2aaad", state: "attention", reportedAt: nowSec + 42 });
  const spawnObs = tracker.observe([s2Idle, s3Waiting], DEFAULT_AGENT_PREFERENCES, new Set(), (nowSec + 45) * 1000);
  equal(spawnObs.newlyAttention.length, 1, "brand-new waiting agent after warmup fires attention");
}

// 2. Attention ordering (oldest reportedAt first) + deterministic cycling + document title prefix.
{
  const nowSec = 1_790_000_000;
  const newer = makeSession({ name: "s2", scope: "scope-2", handle: "ag_k7v2aaac", kind: "codex", state: "attention", reportedAt: nowSec - 20 });
  const oldest = makeSession({ name: "s1", scope: "scope-1", handle: "ag_k7v2aaab", kind: "claude", state: "attention", reportedAt: nowSec - 120 });
  const middle = makeSession({ name: "s3", scope: "scope-3", handle: "ag_k7v2aaad", kind: "antigravity", state: "attention", reportedAt: nowSec - 60 });
  const idle = makeSession({ name: "s4", scope: "scope-4", handle: "ag_k7v2aaae", kind: "claude", state: "idle", reportedAt: nowSec - 300 });

  const ordered = orderedAttentionSessions([newer, idle, oldest, middle], DEFAULT_AGENT_PREFERENCES, nowSec * 1000);
  equal(ordered.map((s) => s.name).join(","), "s1,s3,s2", "attention sorted oldest reportedAt first");

  // Disabled provider is excluded from attention list.
  const noCodex = setAgentProviderEnabled(DEFAULT_AGENT_PREFERENCES, "codex", false);
  equal(orderedAttentionSessions([newer, oldest, middle], noCodex, nowSec * 1000).map((s) => s.name).join(","), "s1,s3");

  // Deterministic cycling: prefers currentScope when already on a waiting pane (P2-4), else lastJumpedScope.
  equal(pickNextAttentionSession(ordered, undefined, undefined)?.name, "s1");
  equal(pickNextAttentionSession(ordered, "scope-1", undefined)?.name, "s3");
  const jumped = (from: string | undefined, to: string) => ({ from, to });
  equal(pickNextAttentionSession(ordered, "scope-1", jumped("scope-idle", "scope-2"))?.name, "s3", "the operator went to another waiting terminal, so the order continues from there");
  equal(pickNextAttentionSession(ordered, "scope-idle", jumped("scope-1", "scope-3"))?.name, "s2", "a terminal that does not wait falls back to the last jump");
  equal(pickNextAttentionSession(ordered, "scope-2", jumped("scope-3", "scope-2"))?.name, "s1", "wraps around to oldest");
  // A jump can leave the page on the terminal it came from: a quick shell opens
  // beside it, and another agent can open in a window of its own.
  equal(pickNextAttentionSession(ordered, "scope-1", jumped("scope-1", "scope-3"))?.name, "s2", "continues after the target of the last jump");
  equal(pickNextAttentionSession(ordered, "scope-1", jumped("scope-1", "scope-2"))?.name, "s1", "and comes back to the first");
  equal(pickNextAttentionSession(ordered, "scope-1", jumped("scope-1", "scope-gone"))?.name, "s3", "a target that no longer waits falls back to the current terminal");

  equal(formatAttentionDocumentTitle("Backend · Persea Terminal", 0), "Backend · Persea Terminal");
  equal(formatAttentionDocumentTitle("Backend · Persea Terminal", 2), "(2) Backend · Persea Terminal");
}

// 3. Pane agent badge respects enabled prefs, finished state, and automatic launchCwd fallback label.
{
  const nowSec = 1_790_000_000;
  const sess = makeSession({
    name: "term-1",
    scope: "scope-1",
    handle: "ag_k7v2aaab",
    kind: "codex",
    state: "idle",
    reportedAt: nowSec - 10,
    launchCwd: "/workspace/my-service",
  });
  const badge = buildPaneAgentBadge(sess, DEFAULT_AGENT_PREFERENCES, true, nowSec * 1000);
  assert(badge !== undefined, "enabled agent produces pane badge");
  equal(badge!.monogram, "CX");
  equal(badge!.finished, true);
  equal(badge!.stateLabel, "Done");
  assert(badge!.tooltip.includes("Codex · my-service"), `expected launchCwd fallback label in tooltip: ${badge!.tooltip}`);

  const disabled = buildPaneAgentBadge(sess, { ...DEFAULT_AGENT_PREFERENCES, enabled: false }, false, nowSec * 1000);
  equal(disabled, undefined, "disabled agents produce no pane badge");
}

// 4. Opt-in browser notifications: silent by default, silent when tab focused, fires tagged when opted-in + unfocused.
{
  const nowSec = 1_790_000_000;
  const s1 = makeSession({ name: "s1", scope: "scope-1", handle: "ag_k7v2aaab", state: "attention", reportedAt: nowSec, alias: "API Lead" });
  const obs = Object.freeze({
    newlyAttention: Object.freeze([Object.freeze({ key: "ag_k7v2aaab", session: s1, kind: "attention" as const, title: "API Lead", providerLabel: "Claude Code" })]),
    newlyFinished: Object.freeze([]),
    attentionSessions: Object.freeze([s1]),
    finishedChanged: false,
  });

  const created: Array<{ title: string; options?: NotificationOptions; onclick?: (() => void) | null; closed: boolean }> = [];
  class FakeNotification {
    static permission: NotificationPermission = "granted";
    onclick: (() => void) | null = null;
    closed = false;
    constructor(public readonly title: string, public readonly options?: NotificationOptions) {
      created.push(this);
    }
    close(): void { this.closed = true; }
  }
  let focused = false;
  const fakeWin = {
    Notification: FakeNotification,
    focus: () => { focused = true; },
  } as unknown as Window;

  // Off by default -> zero notifications.
  const hiddenDoc = { visibilityState: "hidden", hasFocus: () => false } as unknown as Document;
  maybeDispatchAgentNotifications(obs, { prefs: DEFAULT_AGENT_PREFERENCES, doc: hiddenDoc, win: fakeWin });
  equal(created.length, 0, "default browserNotifications=false must never notify");

  // Enabled, but document visible & focused -> zero notifications.
  const focusedDoc = { visibilityState: "visible", hasFocus: () => true } as unknown as Document;
  maybeDispatchAgentNotifications(obs, {
    prefs: { ...DEFAULT_AGENT_PREFERENCES, browserNotifications: true },
    doc: focusedDoc,
    win: fakeWin,
  });
  equal(created.length, 0, "focused tab must not spam notifications");

  // Enabled + hidden -> fires tagged notification; click activates and focuses window.
  let activatedHandle = "";
  maybeDispatchAgentNotifications(obs, {
    prefs: { ...DEFAULT_AGENT_PREFERENCES, browserNotifications: true },
    doc: hiddenDoc,
    win: fakeWin,
    onActivate: (sess) => { activatedHandle = sess.agent?.handle ?? ""; },
  });
  equal(created.length, 1, "opted-in unfocused tab fires notification");
  equal(created[0]!.options?.tag, "persea-agent:ag_k7v2aaab", "tagged per agent handle");
  created[0]!.onclick?.();
  equal(focused, true, "notification click focuses window");
  equal(activatedHandle, "ag_k7v2aaab", "notification click activates waiting agent");
  equal(created[0]!.closed, true, "notification closes after click");

  // P1 & P2-7 helpers: hidden background polling & window focus gating.
  equal(shouldPollHiddenAgentNotifications(DEFAULT_AGENT_PREFERENCES, fakeWin), false);
  equal(shouldPollHiddenAgentNotifications({ enabled: true, browserNotifications: true }, fakeWin), true);
  equal(shouldPollHiddenAgentNotifications({ enabled: false, browserNotifications: true }, fakeWin), false);
  equal(isWindowFocusedForViewed(focusedDoc), true);
  equal(isWindowFocusedForViewed(hiddenDoc), false);
  const visibleBlurredDoc = { visibilityState: "visible", hasFocus: () => false } as unknown as Document;
  equal(isWindowFocusedForViewed(visibleBlurredDoc), false, "visible unfocused window must not count as viewed");
}

console.log("agent_activity_tracker.test.ts: PASS");
