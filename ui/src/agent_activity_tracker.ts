import {
  agentDisplayTitle,
  agentProviderDescriptor,
  presentAgentState,
  type AgentStatePresentation,
  type PaneAgentBadge,
} from "./agent_catalog";
import { isAgentOccupantEnabled, type AgentPreferences } from "./agent_preferences";
import type { DashboardSession } from "./dashboard";
import type { AgentTerminal } from "./ephemeral_agents";

export type TrackedAgentTransition<T extends AgentTerminal = DashboardSession> = Readonly<{
  key: string;
  session: T;
  kind: "attention" | "finished";
  title: string;
  providerLabel: string;
}>;

export type AgentActivityObservation<T extends AgentTerminal = DashboardSession> = Readonly<{
  newlyAttention: readonly TrackedAgentTransition<T>[];
  newlyFinished: readonly TrackedAgentTransition<T>[];
  attentionSessions: readonly T[];
  finishedChanged: boolean;
}>;

type TrackedEntry = {
  scope: string;
  tone: AgentStatePresentation["tone"];
  wasWorking?: boolean;
  finishedAt?: number;
  missingPolls?: number;
};

export function agentTrackingKey(session: Pick<DashboardSession, "draftScope" | "agent">): string {
  return session.agent?.handle ?? session.draftScope;
}

export function shouldPollHiddenAgentNotifications(
  prefs: Pick<AgentPreferences, "enabled" | "browserNotifications">,
  win: Window | undefined = typeof window !== "undefined" ? window : undefined,
): boolean {
  if (!prefs.enabled || !prefs.browserNotifications) return false;
  const NotificationCtor = (win as (Window & { Notification?: typeof Notification }) | undefined)?.Notification;
  return typeof NotificationCtor === "function" && NotificationCtor.permission === "granted";
}

export function isWindowFocusedForViewed(doc: Document): boolean {
  if (doc.visibilityState !== "visible") return false;
  return typeof doc.hasFocus === "function" ? doc.hasFocus() : true;
}

/**
 * Returns live enabled agents currently in "attention" state, sorted oldest-first
 * (`reportedAt` asc) so the longest-waiting approval prompt is always answered first.
 */
export function orderedAttentionSessions<T extends AgentTerminal>(
  sessions: readonly T[],
  prefs: AgentPreferences,
  nowMs = Date.now(),
): readonly T[] {
  const waiting: T[] = [];
  for (const session of sessions) {
    if (!isAgentOccupantEnabled(session.agent, prefs)) continue;
    if (presentAgentState(session.agent, nowMs, session.outputActivity).tone === "attention") {
      waiting.push(session);
    }
  }
  waiting.sort((a, b) => {
    const ra = a.agent?.reportedAt ?? a.agent?.lastActiveAt ?? Number.MAX_SAFE_INTEGER;
    const rb = b.agent?.reportedAt ?? b.agent?.lastActiveAt ?? Number.MAX_SAFE_INTEGER;
    if (ra !== rb) return ra - rb;
    const fa = a.agent?.firstSeenAt ?? Number.MAX_SAFE_INTEGER;
    const fb = b.agent?.firstSeenAt ?? Number.MAX_SAFE_INTEGER;
    if (fa !== fb) return fa - fb;
    return a.draftScope.localeCompare(b.draftScope);
  });
  return Object.freeze(waiting);
}

/** The last "Next waiting" jump: its target, and the terminal the page was on beside it. */
export type AttentionJump = Readonly<{ from: string | undefined; to: string }>;

/**
 * Picks the next waiting agent, oldest first, and starts over after the last.
 *
 * `currentScope` is the terminal the page is on. A quick shell opens beside it,
 * and an agent can open in a window of its own, so a page that has not moved
 * since the last jump continues after the target of that jump. Once the operator
 * goes to another terminal, the order continues from there.
 */
export function pickNextAttentionSession<T extends AgentTerminal>(
  ordered: readonly T[],
  currentScope: string | undefined,
  last: AttentionJump | undefined,
): T | undefined {
  const stayed = last !== undefined && (currentScope === last.from || currentScope === last.to);
  for (const scope of stayed ? [last.to, currentScope] : [currentScope, last?.to]) {
    const index = ordered.findIndex((session) => session.draftScope === scope);
    if (index >= 0) return ordered[(index + 1) % ordered.length];
  }
  return ordered[0];
}

export function formatAttentionDocumentTitle(baseTitle: string, attentionCount: number): string {
  return attentionCount > 0 ? `(${attentionCount}) ${baseTitle}` : baseTitle;
}

export function buildPaneAgentBadge(
  session: DashboardSession,
  prefs: AgentPreferences,
  finished: boolean,
  nowMs = Date.now(),
): PaneAgentBadge | undefined {
  if (!isAgentOccupantEnabled(session.agent, prefs)) return undefined;
  const occ = session.agent;
  const provider = agentProviderDescriptor(occ.kind);
  const state = presentAgentState(occ, nowMs, session.outputActivity);
  const effectiveFinished = finished && state.tone !== "attention" && state.tone !== "working";
  const label = agentDisplayTitle({
    alias: occ.alias,
    title: occ.title,
    providerKind: occ.kind,
    launchCwd: occ.launchCwd || session.panePath,
    terminalName: session.aliases[0]?.displayAlias || session.name,
  });
  const stateLabel = effectiveFinished ? "Done" : state.label;
  return Object.freeze({
    kind: provider.kind,
    monogram: provider.monogram,
    providerLabel: provider.label,
    tone: state.tone,
    stateLabel,
    ...(occ.alias ? { alias: occ.alias } : {}),
    finished: effectiveFinished,
    tooltip: `${label} · ${provider.label} · ${stateLabel}${state.ageLabel ? ` (${state.ageLabel})` : ""}`,
  });
}

/**
 * Lightweight, purely client-side transition tracker for:
 * 1. "Finished since you last looked" (`working -> idle` on an unviewed pane, cleared on view/focus)
 * 2. Edge-triggered transitions into `attention` and `finished` for opt-in browser notifications.
 *
 * The first `observe()` establishes baseline state without firing notifications or spurious badges.
 */
export class AgentActivityTracker {
  private readonly entries = new Map<string, TrackedEntry>();
  private initialized = false;

  observe<T extends AgentTerminal>(
    sessions: readonly T[],
    prefs: AgentPreferences,
    viewedScopes: ReadonlySet<string>,
    nowMs = Date.now(),
  ): AgentActivityObservation<T> {
    const attentionSessions = orderedAttentionSessions(sessions, prefs, nowMs);
    const newlyAttention: TrackedAgentTransition<T>[] = [];
    const newlyFinished: TrackedAgentTransition<T>[] = [];
    const seenKeys = new Set<string>();
    let finishedChanged = false;

    for (const session of sessions) {
      if (!isAgentOccupantEnabled(session.agent, prefs)) continue;
      const key = agentTrackingKey(session);
      seenKeys.add(key);
      const occ = session.agent;
      const tone = presentAgentState(occ, nowMs, session.outputActivity).tone;
      const isViewed = viewedScopes.has(session.draftScope);
      const prev = this.entries.get(key);

      if (!this.initialized) {
        this.entries.set(key, {
          scope: session.draftScope,
          tone,
          ...(tone === "working" ? { wasWorking: true } : {}),
        });
        continue;
      }

      if (!prev) {
        if (tone === "attention") {
          const provider = agentProviderDescriptor(occ.kind);
          newlyAttention.push(Object.freeze({
            key,
            session,
            kind: "attention",
            providerLabel: provider.label,
            title: agentDisplayTitle({
              alias: occ.alias,
              title: occ.title,
              providerKind: occ.kind,
              launchCwd: occ.launchCwd || session.panePath,
              terminalName: session.aliases[0]?.displayAlias || session.name,
            }),
          }));
        }
        this.entries.set(key, {
          scope: session.draftScope,
          tone,
          ...(tone === "working" ? { wasWorking: true } : {}),
        });
        continue;
      }

      let nextFinishedAt = prev.finishedAt;
      let nextWasWorking = prev.wasWorking === true;
      if (tone === "working") {
        nextWasWorking = true;
      } else if (tone !== "unknown") {
        nextWasWorking = false;
      }

      if (isViewed || tone === "working" || tone === "attention") {
        if (nextFinishedAt !== undefined) {
          nextFinishedAt = undefined;
          finishedChanged = true;
        }
      }

      if (prev.tone !== "attention" && tone === "attention") {
        const provider = agentProviderDescriptor(occ.kind);
        newlyAttention.push(Object.freeze({
          key,
          session,
          kind: "attention",
          providerLabel: provider.label,
          title: agentDisplayTitle({
            alias: occ.alias,
            title: occ.title,
            providerKind: occ.kind,
            launchCwd: occ.launchCwd || session.panePath,
            terminalName: session.aliases[0]?.displayAlias || session.name,
          }),
        }));
      } else if ((prev.tone === "working" || prev.wasWorking) && tone === "idle" && !isViewed) {
        if (nextFinishedAt === undefined) {
          nextFinishedAt = nowMs;
          finishedChanged = true;
        }
        const provider = agentProviderDescriptor(occ.kind);
        newlyFinished.push(Object.freeze({
          key,
          session,
          kind: "finished",
          providerLabel: provider.label,
          title: agentDisplayTitle({
            alias: occ.alias,
            title: occ.title,
            providerKind: occ.kind,
            launchCwd: occ.launchCwd || session.panePath,
            terminalName: session.aliases[0]?.displayAlias || session.name,
          }),
        }));
      }

      this.entries.set(key, {
        scope: session.draftScope,
        tone,
        ...(nextWasWorking ? { wasWorking: true } : {}),
        ...(nextFinishedAt !== undefined ? { finishedAt: nextFinishedAt } : {}),
      });
    }

    for (const [key, entry] of Array.from(this.entries.entries())) {
      if (!seenKeys.has(key)) {
        const misses = (entry.missingPolls ?? 0) + 1;
        if (misses >= 2) {
          if (entry.finishedAt !== undefined) finishedChanged = true;
          this.entries.delete(key);
        } else {
          entry.missingPolls = misses;
        }
      }
    }

    this.initialized = true;
    return Object.freeze({
      newlyAttention: Object.freeze(newlyAttention),
      newlyFinished: Object.freeze(newlyFinished),
      attentionSessions,
      finishedChanged,
    });
  }

  markViewed(scopeOrKey: string | null | undefined): boolean {
    if (!scopeOrKey) return false;
    let changed = false;
    for (const [key, entry] of this.entries.entries()) {
      if ((key === scopeOrKey || entry.scope === scopeOrKey) && entry.finishedAt !== undefined) {
        delete entry.finishedAt;
        changed = true;
      }
    }
    return changed;
  }

  isFinished(scopeOrKey: string | null | undefined): boolean {
    if (!scopeOrKey) return false;
    const direct = this.entries.get(scopeOrKey);
    if (direct) return direct.finishedAt !== undefined;
    for (const entry of this.entries.values()) {
      if (entry.scope === scopeOrKey && entry.finishedAt !== undefined) return true;
    }
    return false;
  }

  finishedKeys(): ReadonlySet<string> {
    const out = new Set<string>();
    for (const [key, entry] of this.entries.entries()) {
      if (entry.finishedAt !== undefined) {
        out.add(key);
        out.add(entry.scope);
      }
    }
    return out;
  }

  reset(): void {
    this.entries.clear();
    this.initialized = false;
  }
}

export function maybeDispatchAgentNotifications<T extends AgentTerminal>(
  observation: Pick<AgentActivityObservation<T>, "newlyAttention" | "newlyFinished">,
  opts: Readonly<{
    prefs: AgentPreferences;
    doc?: Document;
    win?: Window;
    onActivate?: (session: T) => void;
  }>,
): void {
  if (!opts.prefs.enabled || !opts.prefs.browserNotifications) return;
  const win = opts.win ?? (typeof window !== "undefined" ? window : undefined);
  const doc = opts.doc ?? (typeof document !== "undefined" ? document : undefined);
  if (!win || !doc) return;
  const NotificationCtor = (win as Window & { Notification?: typeof Notification }).Notification;
  if (typeof NotificationCtor !== "function" || NotificationCtor.permission !== "granted") return;
  // Only notify when the operator is not actively looking at this tab.
  const tabHidden = doc.visibilityState === "hidden" || (typeof doc.hasFocus === "function" && !doc.hasFocus());
  if (!tabHidden) return;

  const events = [...observation.newlyAttention, ...observation.newlyFinished];
  for (const ev of events) {
    try {
      const heading = ev.kind === "attention"
        ? `Needs attention · ${ev.title}`
        : `Finished · ${ev.title}`;
      const body = ev.kind === "attention"
        ? `${ev.providerLabel} is waiting in ${ev.session.name}`
        : `${ev.providerLabel} finished in ${ev.session.name}`;
      const n = new NotificationCtor(heading, {
        body,
        tag: `persea-agent:${ev.key}`,
        silent: ev.kind === "finished",
      });
      n.onclick = () => {
        try { win.focus(); } catch { /* ignore */ }
        opts.onActivate?.(ev.session);
        n.close();
      };
    } catch {
      // Notifications are strictly best-effort and never break terminal UX.
    }
  }
}
