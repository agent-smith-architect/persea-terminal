import type { DashboardSession } from "./dashboard";
import {
  agentDisplayTitle,
  agentProviderDescriptor,
  agentRoleLabel,
  canonicalAgentKind,
  effectiveLiveAgentActivity,
  formatAgentDateTimeTooltip,
  formatAgentHandoffBlock,
  formatAgentTime,
  isAgentPathCopyable,
  isSubagentRole,
  pathsDiffer,
  presentAgentState,
  validAgentHandle,
  type AgentLineageKind,
  type AgentStatePresentation,
  type PaneAgentBadge,
  type SessionAgentOccupant,
} from "./agent_catalog";
import {
  isAgentOccupantEnabled,
  isAgentProviderEnabled,
  readAgentPreferences,
  subscribeAgentPreferences,
  type AgentPreferences,
} from "./agent_preferences";
import {
  AGENT_PATCHED_EVENT,
  copyAgentRefWithMaterialization,
  fetchAgentSessionDetail,
  fetchAgentSessions,
  type AgentRegistryRecord,
  type AgentRegistryTerminal,
} from "./agent_registry_client";
import {
  createAgentEditForm,
  type AgentEditDraft,
  type AgentEditFormHandle,
  type AgentParentOption,
} from "./agent_edit_form";
import type { boundedFetch } from "./bounded_fetch";
import { CopyFeedback, type CopyFeedbackState } from "./copy_feedback";
import { bindTapActivation } from "./tap_activation";
import { copyTextDeviceLocal } from "./terminal_links_ui";
import { checkIcon, chevronIcon, copyIcon } from "./workspace_icons";

export type TerminalIdentityAgentOpenTarget = Readonly<{
  agent?: string;
  terminal?: string;
  view?: "list" | "lineage";
}>;

export type TerminalIdentityAgentsHost = Readonly<{
  currentScope(): string | null;
  isLive(): boolean;
  interactionGeneration(): number;
  toast(message: string): void;
  openAgents(target: TerminalIdentityAgentOpenTarget): void;
  workspaceNamesForSession?(session: DashboardSession): readonly string[];
  destinationRealm?(): string | undefined;
  currentTerminalKey?(): Readonly<{ realm: string; server: string; name: string }> | undefined;
  sharedEditDrafts?: Map<string, AgentEditDraft>;
  getParentOptions?(excludeHandle: string, realm?: string): readonly AgentParentOption[];
  ensureParentOptionsLoaded?(onLoaded: () => void): void;
  onEditorOpen?(): void;
  onAgentPatched?(record: AgentRegistryRecord): void;
  fallbackFocusTarget?(): HTMLElement | null;
  fetcher?: typeof boundedFetch;
}>;

export type TerminalEarlierAgentItem = Readonly<{
  handle: string;
  agentId: string;
  providerKind: string;
  providerLabel: string;
  monogram: string;
  title: string;
  tone: AgentStatePresentation["tone"] | "ended";
  statusText: string;
  tooltip: string;
  lastSeenHereAt: number;
  movedToTerminal?: string;
}>;

export type ClassifiedEarlierTerminalAgents = Readonly<{
  items: readonly TerminalEarlierAgentItem[];
  totalCount: number;
}>;

const HISTORY_CACHE_TTL_MS = 30_000;
const HISTORY_FETCH_LIMIT = 10;
const MAX_INLINE_EARLIER = 3;
const COPY_BLOCKED_TOAST = "Copy blocked. Select the full ID in Info.";

/**
 * Shortens a long agent session ID while preserving both prefix and suffix
 * (important for time-ordered UUIDv7 IDs that share a long prefix).
 */
export function shortenAgentId(id: string | undefined): string {
  if (!id) return "";
  const trimmed = id.trim();
  if (trimmed.length <= 16) return trimmed;
  return `${trimmed.slice(0, 8)}\u2026${trimmed.slice(-6)}`;
}

function matchTerminalEntry(
  terminals: readonly AgentRegistryTerminal[],
  currentScope: string,
  terminalKey?: Readonly<{ realm: string; server: string; name: string }>,
): AgentRegistryTerminal | undefined {
  const byScope = terminals.find((t) => t.draftScope === currentScope);
  if (byScope) return byScope;
  if (!terminalKey) return undefined;
  const byUnscopedName = terminals.find(
    (t) => !t.draftScope && t.realm === terminalKey.realm && t.server === terminalKey.server && t.name === terminalKey.name,
  );
  if (byUnscopedName) return byUnscopedName;
  return terminals.find(
    (t) => t.realm === terminalKey.realm && t.server === terminalKey.server && t.name === terminalKey.name,
  );
}

/**
 * Pure classifier and sorter for earlier agents associated with the current
 * terminal incarnation. Unlike `filterPastAgentRecords`, this preserves agents
 * that previously ran in this terminal and are currently live elsewhere
 * ("Now in <terminal>"), excludes the currently live agent in this terminal,
 * and sorts by last time seen in this terminal (descending).
 */
export function classifyEarlierTerminalAgents(
  records: readonly AgentRegistryRecord[],
  opts: Readonly<{
    currentScope: string;
    currentLiveHandle?: string;
    currentLiveAgentId?: string;
    currentLiveKind?: string;
    currentTerminalKey?: Readonly<{ realm: string; server: string; name: string }>;
    prefs: AgentPreferences;
    nowMs?: number;
  }>,
): ClassifiedEarlierTerminalAgents {
  if (!opts.prefs.enabled || !opts.currentScope) {
    return Object.freeze({ items: Object.freeze([]), totalCount: 0 });
  }
  const nowMs = opts.nowMs ?? Date.now();
  const liveKind = opts.currentLiveKind ? canonicalAgentKind(opts.currentLiveKind) : "";
  const matched: Array<Readonly<{ item: TerminalEarlierAgentItem; fallbackActive: number }>> = [];

  for (const rec of records) {
    if (!isAgentProviderEnabled(rec.provider.kind, opts.prefs)) continue;
    if (isSubagentRole(rec.role) && !opts.prefs.showSubagents) continue;

    // Exclude the currently live agent occupying this exact terminal.
    if (opts.currentLiveHandle && rec.handle === opts.currentLiveHandle) continue;
    if (opts.currentLiveAgentId && rec.agentId === opts.currentLiveAgentId) {
      if (!liveKind || canonicalAgentKind(rec.provider.kind) === liveKind) continue;
    }
    if (rec.status === "live" && rec.live?.draftScope === opts.currentScope) continue;

    const termEntry = matchTerminalEntry(rec.terminals, opts.currentScope, opts.currentTerminalKey);
    const lastSeenHereAt = termEntry?.lastSeenAt ?? rec.endedAt ?? rec.lastActiveAt;

    const isMovedLive = rec.status === "live" && rec.live !== undefined && rec.live.draftScope !== opts.currentScope;
    let tone: AgentStatePresentation["tone"] | "ended" = "ended";
    let statusText = formatAgentTime(lastSeenHereAt, nowMs) || "Ended";
    let movedToTerminal: string | undefined;
    let tooltip = formatAgentDateTimeTooltip(lastSeenHereAt) || statusText;

    if (isMovedLive && rec.live) {
      const livePresent = presentAgentState(
        {
          kind: rec.provider.kind,
          state: rec.live.state,
          presence: rec.live.presence === "detected" ? "detected" : "reported",
          reportedAt: rec.lastActiveAt,
        },
        nowMs,
      );
      tone = livePresent.tone;
      movedToTerminal = rec.live.terminal
        ?? rec.terminals.find((t) => t.alive && t.draftScope && t.draftScope !== opts.currentScope)?.name
        ?? rec.terminals.find((t) => t.alive)?.name;
      statusText = movedToTerminal ? `Now in ${movedToTerminal}` : "Live elsewhere";
      const seenHere = formatAgentDateTimeTooltip(lastSeenHereAt);
      tooltip = seenHere ? `${statusText} · last in this terminal ${seenHere}` : statusText;
    }

    const title = agentDisplayTitle({
      alias: rec.alias,
      title: rec.title,
      providerKind: rec.provider.kind,
      launchCwd: rec.launchCwd,
      terminalName: termEntry?.name ?? opts.currentTerminalKey?.name,
    });

    matched.push(Object.freeze({
      item: Object.freeze({
        handle: rec.handle,
        agentId: rec.agentId,
        providerKind: rec.provider.kind,
        providerLabel: rec.provider.label,
        monogram: rec.provider.monogram,
        title,
        tone,
        statusText,
        tooltip,
        lastSeenHereAt,
        ...(movedToTerminal ? { movedToTerminal } : {}),
      }),
      fallbackActive: rec.lastActiveAt,
    }));
  }

  matched.sort((a, b) =>
    (b.item.lastSeenHereAt - a.item.lastSeenHereAt)
    || (b.fallbackActive - a.fallbackActive)
    || a.item.handle.localeCompare(b.item.handle),
  );

  const items = Object.freeze(matched.map((entry) => entry.item));
  return Object.freeze({ items, totalCount: items.length });
}

function lineageLeadLabel(kind: AgentLineageKind | undefined): string {
  switch (kind) {
    case "spawn": return "Spawned from";
    case "continuation": return "Continued from";
    default: return "Forked from";
  }
}

type CopyButtonParts = Readonly<{
  button: HTMLButtonElement;
  iconSlot: HTMLSpanElement;
  readySpan: HTMLSpanElement;
  feedback: CopyFeedback;
  disposeTap: () => void;
}>;

type HistoryCacheEntry = Readonly<{
  scope: string;
  at: number;
  items: readonly AgentRegistryRecord[];
  nextCursor?: string;
}>;

type EarlierRowView = {
  readonly li: HTMLLIElement;
  readonly mono: HTMLSpanElement;
  readonly titleBtn: HTMLButtonElement;
  readonly meta: HTMLSpanElement;
  copyBtn?: CopyButtonParts;
  agentId: string;
  readonly disposeTitleTap: () => void;
};

export class TerminalIdentityAgents {
  readonly strip: HTMLElement;
  readonly details: HTMLElement;
  readonly statusRegion: HTMLElement;

  // Persistent strip DOM nodes (updated in place; never replaced on refresh).
  private readonly stripMono: HTMLSpanElement;
  private readonly stripTitle: HTMLSpanElement;
  private readonly stripState: HTMLSpanElement;
  private readonly stripNoId: HTMLSpanElement;
  private readonly stripIdBtn: CopyButtonParts;
  private readonly stripRefBtn: CopyButtonParts;
  private readonly stripEditBtn: HTMLButtonElement;

  // Inline agent-edit state (shared draft map with SessionSwitcherView when provided).
  private readonly editDrafts: Map<string, AgentEditDraft>;
  private readonly ownsEditDrafts: boolean;
  private readonly patchedRecords = new Map<string, AgentRegistryRecord>();
  private editingHandle?: string;
  private editingRealm?: string;
  private editingForm?: AgentEditFormHandle;
  private editDetailAbort?: AbortController;
  private editSavedTimer?: ReturnType<typeof setTimeout>;

  // Persistent Info -> Agent section DOM nodes.
  private readonly liveSection: HTMLElement;
  private readonly liveOpenLink: HTMLButtonElement;
  private readonly liveFacts: HTMLDListElement;
  private readonly liveIdRow: HTMLDivElement;
  private readonly liveIdCode: HTMLElement;
  private readonly liveIdCopyBtn: CopyButtonParts;
  private readonly liveLaunchDirRow: HTMLDivElement;
  private readonly liveLaunchDirCode: HTMLElement;
  private readonly liveLaunchDirCopyBtn: CopyButtonParts;
  private readonly liveNowInRow: HTMLDivElement;
  private readonly liveNowInCode: HTMLElement;
  private readonly liveNowInCopyBtn: CopyButtonParts;
  private readonly liveStaticRows: HTMLDivElement;
  private readonly liveStaticDisposers: Array<() => void> = [];
  private liveStaticKey = "";
  private currentLaunchDir = "";
  private currentNowIn = "";

  // Persistent Info -> Earlier in this terminal section DOM nodes.
  private readonly earlierSection: HTMLElement;
  private readonly earlierErrorEl: HTMLParagraphElement;
  private readonly earlierList: HTMLUListElement;
  private readonly earlierMoreBtn: HTMLButtonElement;
  private readonly earlierRowsByHandle = new Map<string, EarlierRowView>();

  private liveSession?: DashboardSession;
  private liveBadge?: PaneAgentBadge;
  private lastStripIdValue = "";
  private lastStripRefKey = "";
  private prefs: AgentPreferences;
  private infoVisible = false;
  private disposed = false;

  private historyCache?: HistoryCacheEntry;
  private historyError = false;
  private historyAbort?: AbortController;
  private historyInFlightKey?: string;
  private announceSerial = 0;

  private readonly disposers: Array<() => void> = [];

  constructor(private readonly host: TerminalIdentityAgentsHost) {
    this.prefs = readAgentPreferences(typeof window !== "undefined" ? window.localStorage : null);
    this.editDrafts = host.sharedEditDrafts ?? new Map<string, AgentEditDraft>();
    this.ownsEditDrafts = host.sharedEditDrafts === undefined;

    // Visually hidden polite status region for copy announcements.
    this.statusRegion = document.createElement("p");
    this.statusRegion.className = "persea-unified-identity__agent-status";
    this.statusRegion.setAttribute("role", "status");
    this.statusRegion.setAttribute("aria-live", "polite");

    // --- 1. Compact live-agent strip (between identityBar and identityInfoDrawer) ---
    this.strip = document.createElement("section");
    this.strip.className = "persea-unified-identity__agent-strip";
    this.strip.setAttribute("aria-label", "Active agent in this terminal");
    this.strip.hidden = true;

    const head = document.createElement("div");
    head.className = "persea-unified-identity__agent-head";
    this.stripMono = document.createElement("span");
    this.stripMono.className = "persea-agent-mono persea-unified-identity__agent-mono";
    this.stripMono.setAttribute("aria-hidden", "true");
    this.stripTitle = document.createElement("span");
    this.stripTitle.className = "persea-unified-identity__agent-title";
    this.stripState = document.createElement("span");
    this.stripState.className = "persea-unified-identity__agent-state";
    head.append(this.stripMono, this.stripTitle, this.stripState);

    const actions = document.createElement("div");
    actions.className = "persea-unified-identity__agent-actions";
    this.stripNoId = document.createElement("span");
    this.stripNoId.className = "persea-unified-identity__agent-no-id";
    this.stripNoId.textContent = "No session ID yet";
    this.stripNoId.hidden = true;

    this.stripIdBtn = this.createCopyButton(
      "persea-unified-identity__agent-btn persea-unified-identity__agent-id-btn",
      "ID",
      () => this.copyCurrentAgentId(this.stripIdBtn),
    );
    this.stripRefBtn = this.createCopyButton(
      "persea-unified-identity__agent-btn persea-unified-identity__agent-ref-btn",
      "Copy ref",
      () => this.copyCurrentAgentRef(this.stripRefBtn),
    );
    this.stripEditBtn = document.createElement("button");
    this.stripEditBtn.type = "button";
    this.stripEditBtn.className = "persea-unified-identity__agent-btn persea-unified-identity__agent-edit-btn";
    this.stripEditBtn.textContent = "Edit";
    this.stripEditBtn.setAttribute("aria-label", "Edit agent details");
    this.stripEditBtn.setAttribute("aria-expanded", "false");
    this.stripEditBtn.hidden = true;
    this.disposers.push(bindTapActivation(
      this.stripEditBtn,
      () => this.toggleEditor(),
      () => undefined,
      () => !this.disposed && this.host.isLive() && !this.stripEditBtn.hidden,
      () => this.host.interactionGeneration(),
    ));
    actions.append(this.stripIdBtn.button, this.stripNoId, this.stripRefBtn.button, this.stripEditBtn);
    this.strip.append(head, actions);

    // --- 2. Info drawer details (live agent facts + earlier agents in this terminal) ---
    this.details = document.createElement("div");
    this.details.className = "persea-unified-identity__agent-details";
    this.details.hidden = true;

    this.liveSection = document.createElement("section");
    this.liveSection.className = "persea-unified-identity__agent-section";
    this.liveSection.hidden = true;

    const liveHead = document.createElement("div");
    liveHead.className = "persea-unified-identity__agent-section-head";
    const liveHeading = document.createElement("span");
    liveHeading.className = "persea-unified-identity__section-title";
    liveHeading.textContent = "Agent";
    this.liveOpenLink = document.createElement("button");
    this.liveOpenLink.type = "button";
    this.liveOpenLink.className = "persea-unified-identity__agents-link";
    this.liveOpenLink.append("Open in Agents", chevronIcon("persea-unified-identity__link-chevron"));
    this.disposers.push(bindTapActivation(
      this.liveOpenLink,
      () => this.openCurrentAgentInDashboard(),
      () => undefined,
      () => !this.disposed && this.host.isLive(),
      () => this.host.interactionGeneration(),
    ));
    liveHead.append(liveHeading, this.liveOpenLink);

    this.liveFacts = document.createElement("dl");
    this.liveFacts.className = "persea-unified-identity__agent-facts";

    // Persistent Agent session ID row (full selectable code + compact copy button).
    this.liveIdRow = document.createElement("div");
    this.liveIdRow.className = "persea-unified-identity__row persea-unified-identity__agent-id-row";
    const liveIdTerm = document.createElement("dt");
    liveIdTerm.textContent = "Session ID";
    const liveIdVal = document.createElement("dd");
    liveIdVal.className = "persea-unified-identity__agent-id-val";
    this.liveIdCode = document.createElement("code");
    this.liveIdCode.className = "persea-unified-identity__agent-full-id";
    this.liveIdCopyBtn = this.createCopyButton(
      "persea-unified-identity__agent-btn persea-unified-identity__agent-icon-copy",
      "Copy",
      () => this.copyCurrentAgentId(this.liveIdCopyBtn),
      true,
    );
    liveIdVal.append(this.liveIdCode, this.liveIdCopyBtn.button);
    this.liveIdRow.append(liveIdTerm, liveIdVal);
    this.liveIdRow.hidden = true;

    // Persistent Launch dir row (full wrapping path + compact copy button).
    this.liveLaunchDirRow = document.createElement("div");
    this.liveLaunchDirRow.className = "persea-unified-identity__row persea-unified-identity__agent-id-row";
    const launchTerm = document.createElement("dt");
    launchTerm.textContent = "Launch dir";
    const launchVal = document.createElement("dd");
    launchVal.className = "persea-unified-identity__agent-id-val";
    this.liveLaunchDirCode = document.createElement("code");
    this.liveLaunchDirCode.className = "persea-unified-identity__agent-full-path";
    this.liveLaunchDirCopyBtn = this.createCopyButton(
      "persea-unified-identity__agent-btn persea-unified-identity__agent-icon-copy",
      "Copy",
      () => this.copyExplicitPath(this.currentLaunchDir, "launch dir", this.liveLaunchDirCopyBtn),
      true,
    );
    launchVal.append(this.liveLaunchDirCode, this.liveLaunchDirCopyBtn.button);
    this.liveLaunchDirRow.append(launchTerm, launchVal);
    this.liveLaunchDirRow.hidden = true;

    // Persistent Now in row (live pane CWD shown only when different from Launch dir or when Launch dir is absent).
    this.liveNowInRow = document.createElement("div");
    this.liveNowInRow.className = "persea-unified-identity__row persea-unified-identity__agent-id-row";
    const nowTerm = document.createElement("dt");
    nowTerm.textContent = "Now in";
    const nowVal = document.createElement("dd");
    nowVal.className = "persea-unified-identity__agent-id-val";
    this.liveNowInCode = document.createElement("code");
    this.liveNowInCode.className = "persea-unified-identity__agent-full-path";
    this.liveNowInCopyBtn = this.createCopyButton(
      "persea-unified-identity__agent-btn persea-unified-identity__agent-icon-copy",
      "Copy",
      () => this.copyExplicitPath(this.currentNowIn, "live path", this.liveNowInCopyBtn),
      true,
    );
    nowVal.append(this.liveNowInCode, this.liveNowInCopyBtn.button);
    this.liveNowInRow.append(nowTerm, nowVal);
    this.liveNowInRow.hidden = true;

    this.liveStaticRows = document.createElement("div");
    this.liveStaticRows.className = "persea-unified-identity__agent-static-rows";
    this.liveFacts.append(this.liveIdRow, this.liveLaunchDirRow, this.liveNowInRow, this.liveStaticRows);
    this.liveSection.append(liveHead, this.liveFacts);

    // Earlier in this terminal section.
    this.earlierSection = document.createElement("section");
    this.earlierSection.className = "persea-unified-identity__earlier-section";
    this.earlierSection.hidden = true;

    const earlierHead = document.createElement("div");
    earlierHead.className = "persea-unified-identity__agent-section-head";
    const earlierHeading = document.createElement("span");
    earlierHeading.className = "persea-unified-identity__section-title";
    earlierHeading.textContent = "Earlier in this terminal";
    earlierHead.append(earlierHeading);

    this.earlierErrorEl = document.createElement("p");
    this.earlierErrorEl.className = "persea-unified-identity__earlier-error";
    this.earlierErrorEl.textContent = "Earlier agents unavailable";
    this.earlierErrorEl.hidden = true;

    this.earlierList = document.createElement("ul");
    this.earlierList.className = "persea-unified-identity__earlier-list";

    this.earlierMoreBtn = document.createElement("button");
    this.earlierMoreBtn.type = "button";
    this.earlierMoreBtn.className = "persea-unified-identity__agents-link persea-unified-identity__earlier-more";
    this.earlierMoreBtn.append("More in Agents", chevronIcon("persea-unified-identity__link-chevron"));
    this.earlierMoreBtn.hidden = true;
    this.disposers.push(bindTapActivation(
      this.earlierMoreBtn,
      () => this.openTerminalAgentsInDashboard(),
      () => undefined,
      () => !this.disposed && this.host.isLive(),
      () => this.host.interactionGeneration(),
    ));
    this.earlierSection.append(earlierHead, this.earlierErrorEl, this.earlierList, this.earlierMoreBtn);

    this.details.append(this.liveSection, this.earlierSection);

    // Subscribe to agent preferences & AGENT_PATCHED_EVENT (works in both workspace and standalone panes).
    if (typeof window !== "undefined") {
      this.disposers.push(subscribeAgentPreferences((nextPrefs) => {
        if (this.disposed) return;
        this.prefs = nextPrefs;
        this.renderStrip();
        this.renderDetails();
        if (this.infoVisible && nextPrefs.enabled) {
          this.ensureHistoryLoaded();
        } else if (!nextPrefs.enabled) {
          this.abortHistoryFetch();
        }
      }, window));
      const onPatched = (event: Event): void => {
        if (this.disposed) return;
        const record = (event as CustomEvent<AgentRegistryRecord>).detail;
        if (!record?.handle) return;
        this.applyPatchedRecord(record);
      };
      window.addEventListener(AGENT_PATCHED_EVENT, onPatched);
      this.disposers.push(() => window.removeEventListener(AGENT_PATCHED_EVENT, onPatched));
    }
  }

  setLive(session?: DashboardSession, badge?: PaneAgentBadge): void {
    if (this.disposed) return;
    const scope = this.host.currentScope();
    const matchedSession = scope && session && session.draftScope === scope ? session : undefined;
    const prevAgent = this.liveSession?.agent;
    const prevHandle = prevAgent?.handle;
    let nextSession = matchedSession;
    if (
      nextSession?.agent
      && prevAgent
      && nextSession.agent.handle
      && nextSession.agent.handle === prevAgent.handle
      && (prevAgent.revision ?? 0) > (nextSession.agent.revision ?? 0)
    ) {
      // Preserve newer patched metadata when an older in-flight inventory poll settles after AGENT_PATCHED_EVENT.
      const { alias: _oldAlias, lineage: _oldLineage, ...rest } = nextSession.agent;
      nextSession = Object.freeze({
        ...nextSession,
        agent: Object.freeze({
          ...rest,
          ...(prevAgent.alias ? { alias: prevAgent.alias } : {}),
          ...(prevAgent.lineage ? { lineage: prevAgent.lineage } : {}),
          revision: prevAgent.revision,
        }),
      });
    }
    this.liveSession = nextSession;
    this.liveBadge = nextSession ? badge : undefined;
    this.renderStrip();
    const nextHandle = nextSession?.agent?.handle;
    // If an active occupant exited or was replaced by another agent, invalidate
    // the cached history so the departing agent appears promptly under Earlier.
    // Transitioning undefined -> initial handle on first load reuses the cache
    // cleanly without firing a duplicate request or flickering.
    if (prevHandle && prevHandle !== nextHandle) {
      this.abortHistoryFetch();
      if (this.historyCache?.scope === scope) this.historyCache = undefined;
    }
    this.renderDetails();
    if (this.infoVisible && prevHandle && prevHandle !== nextHandle) {
      this.ensureHistoryLoaded();
    }
  }

  setInfoVisible(visible: boolean): void {
    if (this.disposed) return;
    if (this.infoVisible === visible) {
      if (visible) this.ensureHistoryLoaded();
      return;
    }
    this.infoVisible = visible;
    if (!visible) {
      this.abortHistoryFetch();
      return;
    }
    this.renderDetails();
    this.ensureHistoryLoaded();
  }

  handleEscape(fallbackFocus?: HTMLElement): boolean {
    if (!this.editingHandle) return false;
    if (this.editingForm?.isSaving()) return true;
    this.closeEditor(true, false, fallbackFocus);
    return true;
  }

  onPopoverClose(): void {
    if (this.editingHandle) this.closeEditor(false, false);
  }

  closeEditor(restoreFocus = false, discardDraft = false, fallbackFocus?: HTMLElement): void {
    const prevHandle = this.editingHandle;
    if (!prevHandle) return;
    if (this.editingForm) {
      if (discardDraft) {
        this.editDrafts.delete(prevHandle);
      } else if (this.editingForm.isDirty()) {
        this.editDrafts.set(prevHandle, this.editingForm.currentDraft());
      } else {
        this.editDrafts.delete(prevHandle);
      }
      this.editingForm.element.remove();
      this.editingForm.dispose();
    }
    this.editDetailAbort?.abort();
    this.editDetailAbort = undefined;
    this.editingHandle = undefined;
    this.editingRealm = undefined;
    this.editingForm = undefined;
    this.stripEditBtn.setAttribute("aria-expanded", "false");
    this.stripEditBtn.removeAttribute("aria-controls");
    delete this.strip.dataset.editing;
    if (!this.disposed) this.renderStrip();
    if (restoreFocus && !this.disposed) {
      if (this.stripEditBtn.isConnected && !this.stripEditBtn.hidden && !this.strip.hidden) {
        this.stripEditBtn.focus({ preventScroll: true });
      } else {
        const target = fallbackFocus ?? this.host.fallbackFocusTarget?.() ?? undefined;
        if (target?.isConnected) target.focus({ preventScroll: true });
      }
    }
  }

  reset(): void {
    if (this.disposed) return;
    this.closeEditor(false, false);
    if (this.editSavedTimer !== undefined) {
      clearTimeout(this.editSavedTimer);
      this.editSavedTimer = undefined;
    }
    delete this.stripEditBtn.dataset.saved;
    this.patchedRecords.clear();
    this.abortHistoryFetch();
    this.liveSession = undefined;
    this.liveBadge = undefined;
    this.lastStripIdValue = "";
    this.lastStripRefKey = "";
    this.liveStaticKey = "";
    this.historyCache = undefined;
    this.historyError = false;
    this.statusRegion.textContent = "";
    this.stripIdBtn.feedback.selectionChanged(false);
    this.stripRefBtn.feedback.selectionChanged(false);
    this.liveIdCopyBtn.feedback.selectionChanged(false);
    this.liveLaunchDirCopyBtn.feedback.selectionChanged(false);
    this.liveNowInCopyBtn.feedback.selectionChanged(false);
    this.currentLaunchDir = "";
    this.currentNowIn = "";
    this.liveLaunchDirRow.hidden = true;
    this.liveNowInRow.hidden = true;
    this.clearEarlierRows();
    this.strip.hidden = true;
    this.liveSection.hidden = true;
    this.earlierSection.hidden = true;
    this.details.hidden = true;
  }

  private clearLiveStaticDisposers(): void {
    for (const dispose of this.liveStaticDisposers.splice(0)) dispose();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.closeEditor(false, false);
    if (this.editSavedTimer !== undefined) {
      clearTimeout(this.editSavedTimer);
      this.editSavedTimer = undefined;
    }
    if (this.ownsEditDrafts) this.editDrafts.clear();
    this.patchedRecords.clear();
    this.abortHistoryFetch();
    this.clearLiveStaticDisposers();
    this.clearEarlierRows();
    this.stripIdBtn.feedback.dispose();
    this.stripIdBtn.disposeTap();
    this.stripRefBtn.feedback.dispose();
    this.stripRefBtn.disposeTap();
    this.liveIdCopyBtn.feedback.dispose();
    this.liveIdCopyBtn.disposeTap();
    this.liveLaunchDirCopyBtn.feedback.dispose();
    this.liveLaunchDirCopyBtn.disposeTap();
    this.liveNowInCopyBtn.feedback.dispose();
    this.liveNowInCopyBtn.disposeTap();
    for (const dispose of this.disposers.splice(0)) dispose();
  }

  private createCopyButton(
    className: string,
    readyLabel: string,
    onActivate: () => void,
    iconOnly = false,
  ): CopyButtonParts {
    const button = document.createElement("button");
    button.type = "button";
    button.className = className;

    const iconSlot = document.createElement("span");
    iconSlot.className = "persea-unified-identity__agent-btn-icon";
    iconSlot.setAttribute("aria-hidden", "true");
    iconSlot.append(copyIcon("persea-unified-icon"));

    const readySpan = document.createElement("span");
    readySpan.className = "persea-unified-identity__agent-btn-ready";
    readySpan.textContent = readyLabel;

    if (iconOnly) {
      button.append(iconSlot);
    } else {
      const textStack = document.createElement("span");
      textStack.className = "persea-unified-identity__agent-btn-text";
      const doneSpan = document.createElement("span");
      doneSpan.className = "persea-unified-identity__agent-btn-done";
      doneSpan.textContent = "Copied";
      doneSpan.setAttribute("aria-hidden", "true");
      const failSpan = document.createElement("span");
      failSpan.className = "persea-unified-identity__agent-btn-fail";
      failSpan.textContent = "Failed";
      failSpan.setAttribute("aria-hidden", "true");
      textStack.append(readySpan, doneSpan, failSpan);
      button.append(iconSlot, textStack);
    }

    let lastIconDone = false;
    const feedback = new CopyFeedback((state: CopyFeedbackState) => {
      button.dataset.copyState = state;
      const isDone = state === "done";
      if (isDone !== lastIconDone) {
        lastIconDone = isDone;
        iconSlot.replaceChildren(isDone ? checkIcon("persea-unified-icon") : copyIcon("persea-unified-icon"));
      }
    });

    const disposeTap = bindTapActivation(
      button,
      () => onActivate(),
      () => undefined,
      () => !this.disposed && this.host.isLive() && !button.disabled && !button.hidden,
      () => this.host.interactionGeneration(),
    );

    return Object.freeze({ button, iconSlot, readySpan, feedback, disposeTap });
  }

  private visibleLiveOccupant(): Readonly<{ session: DashboardSession; agent: SessionAgentOccupant }> | undefined {
    const scope = this.host.currentScope();
    if (!scope || !this.liveSession || this.liveSession.draftScope !== scope) return undefined;
    const agent = this.liveSession.agent;
    if (!agent || !isAgentOccupantEnabled(agent, this.prefs)) return undefined;
    return Object.freeze({ session: this.liveSession, agent });
  }

  private renderStrip(): void {
    const live = this.visibleLiveOccupant();
    if (!live) {
      // Keep the strip visible while an inline edit is active so a transient
      // inventory poll omission cannot drop an in-progress edit.
      if (this.editingHandle && this.editingForm) {
        this.strip.hidden = false;
        this.strip.dataset.editing = "true";
        return;
      }
      this.strip.hidden = true;
      delete this.strip.dataset.editing;
      this.stripEditBtn.hidden = true;
      this.stripEditBtn.setAttribute("aria-expanded", "false");
      this.stripEditBtn.removeAttribute("aria-controls");
      if (this.lastStripIdValue !== "") {
        this.lastStripIdValue = "";
        this.stripIdBtn.feedback.selectionChanged(false);
        this.liveIdCopyBtn.feedback.selectionChanged(false);
      }
      if (this.lastStripRefKey !== "") {
        this.lastStripRefKey = "";
        this.stripRefBtn.feedback.selectionChanged(false);
      }
      return;
    }

    const { session, agent } = live;
    const handle = validAgentHandle(agent.handle) ? agent.handle : "";
    if (this.editingHandle && this.editingHandle !== handle) {
      // A different agent replaced the occupant mid-edit; stash draft & close cleanly.
      this.closeEditor(false, false);
    }

    const nowMs = Date.now();
    const provider = agentProviderDescriptor(agent.kind);
    const state = presentAgentState(agent, nowMs, session.outputActivity);
    const tone = this.liveBadge?.tone ?? state.tone;
    const finished = this.liveBadge?.finished === true;
    const title = agentDisplayTitle({
      alias: agent.alias,
      title: agent.title,
      providerKind: agent.kind,
      launchCwd: agent.launchCwd,
      terminalName: session.name,
    });

    const actAt = effectiveLiveAgentActivity(agent, session.outputActivity, nowMs);
    const ageText = formatAgentTime(actAt, nowMs);
    const baseStateLabel = this.liveBadge?.finished ? this.liveBadge.stateLabel : state.label;
    const stateLabel = state.tone === "attention" || this.liveBadge?.finished
      ? baseStateLabel
      : (ageText && ageText !== "now" ? `${baseStateLabel} \u00b7 ${ageText}` : baseStateLabel);

    this.stripMono.textContent = provider.monogram;
    this.stripMono.dataset.agentTone = tone;
    if (finished) this.stripMono.dataset.agentFinished = "true";
    else delete this.stripMono.dataset.agentFinished;

    this.stripTitle.textContent = title;
    this.stripTitle.title = title;
    this.stripState.textContent = stateLabel;
    this.stripState.dataset.agentTone = tone;
    this.stripState.title = formatAgentDateTimeTooltip(actAt) || stateLabel;

    const agentId = agent.id?.trim() || "";
    if (agentId) {
      const shortId = shortenAgentId(agentId);
      this.stripIdBtn.button.hidden = false;
      this.stripIdBtn.button.disabled = false;
      this.stripIdBtn.readySpan.textContent = `ID ${shortId}`;
      this.stripIdBtn.button.title = `Copy agent session ID: ${agentId}`;
      this.stripIdBtn.button.setAttribute("aria-label", `Copy ID ${shortId} (${agentId})`);
      this.stripNoId.hidden = true;
      if (this.lastStripIdValue !== agentId) {
        this.lastStripIdValue = agentId;
        this.stripIdBtn.feedback.selectionChanged(true);
        this.liveIdCopyBtn.feedback.selectionChanged(true);
      } else {
        this.stripIdBtn.feedback.setReady(true);
        this.liveIdCopyBtn.feedback.setReady(true);
      }
    } else {
      this.stripIdBtn.button.hidden = true;
      this.stripNoId.hidden = false;
      if (this.lastStripIdValue !== "") {
        this.lastStripIdValue = "";
        this.stripIdBtn.feedback.selectionChanged(false);
        this.liveIdCopyBtn.feedback.selectionChanged(false);
      }
    }

    const refKey = `${session.draftScope}\0${handle}\0${agentId}\0${agent.kind}`;
    this.stripRefBtn.button.hidden = false;
    this.stripRefBtn.button.disabled = false;
    this.stripRefBtn.button.title = handle
      ? `Copy agent handoff ref (${handle})`
      : "Copy agent reference";
    this.stripRefBtn.button.setAttribute(
      "aria-label",
      handle ? `Copy ref for ${handle}` : "Copy ref",
    );
    if (this.lastStripRefKey !== refKey) {
      this.lastStripRefKey = refKey;
      this.stripRefBtn.feedback.selectionChanged(true);
    } else {
      this.stripRefBtn.feedback.setReady(true);
    }

    const isEditing = Boolean(handle && this.editingHandle === handle && this.editingForm);
    this.stripEditBtn.hidden = !handle;
    this.stripEditBtn.title = handle ? "Edit agent alias, note, and lineage" : "";
    this.stripEditBtn.setAttribute("aria-expanded", String(isEditing));
    if (isEditing && this.editingForm) {
      this.stripEditBtn.setAttribute("aria-controls", this.editingForm.element.id);
      this.strip.dataset.editing = "true";
    } else {
      this.stripEditBtn.removeAttribute("aria-controls");
      delete this.strip.dataset.editing;
    }

    this.strip.hidden = false;
  }

  private toggleEditor(): void {
    const live = this.visibleLiveOccupant();
    if (!live) {
      if (this.editingHandle) this.closeEditor(true, false);
      return;
    }
    const handle = validAgentHandle(live.agent.handle) ? live.agent.handle : "";
    if (!handle) return;
    if (this.editingHandle === handle) {
      if (this.editingForm?.isSaving()) return;
      this.closeEditor(true, false);
      return;
    }
    this.openEditor(live.session, live.agent, handle);
  }

  private openEditor(session: DashboardSession, agent: SessionAgentOccupant, handle: string): void {
    if (this.editingHandle) this.closeEditor(false, false);
    this.host.onEditorOpen?.();
    let patched = this.patchedRecords.get(handle);
    if (patched && agent.revision && agent.revision > Number.parseInt(patched.revision, 10)) {
      this.patchedRecords.delete(handle);
      patched = undefined;
    }
    const provider = agentProviderDescriptor(agent.kind);
    const displayLabel = agentDisplayTitle({
      alias: patched?.alias ?? agent.alias,
      title: patched?.title ?? agent.title,
      providerKind: agent.kind,
      launchCwd: agent.launchCwd || session.panePath,
      terminalName: session.aliases[0]?.displayAlias || session.name,
    });
    const initialLineage = patched?.lineage ?? agent.lineage;
    const restoredDraft = this.editDrafts.get(handle);
    const formHandle = createAgentEditForm({
      handle,
      displayLabel,
      layout: "inline",
      aliasLabel: "Agent alias",
      ...((patched?.alias ?? agent.alias) !== undefined ? { initialAlias: patched?.alias ?? agent.alias } : {}),
      ...(patched?.description !== undefined ? { initialDescription: patched.description } : {}),
      ...(initialLineage?.parentHandle ? { initialParentHandle: initialLineage.parentHandle } : {}),
      ...(initialLineage?.parentAgentId ? { initialParentAgentId: initialLineage.parentAgentId } : {}),
      ...(initialLineage?.kind ? { initialLineageKind: initialLineage.kind } : {}),
      ...(patched?.lineage?.hasAutoParent ? { hasAutoParent: true } : {}),
      initialRevision: patched?.revision ?? String(agent.revision ?? 1),
      aliasPlaceholder: agent.title || `${provider.label} agent`,
      ...(agent.launchCwd ? { launchCwd: agent.launchCwd } : {}),
      ...(session.panePath ? { panePath: session.panePath } : {}),
      ...(session.panePathLossy ? { panePathLossy: true } : {}),
      parentOptions: this.host.getParentOptions?.(handle, session.realm) ?? [],
      loadingDetail: patched === undefined,
      ...(restoredDraft ? { restoredDraft } : {}),
      onDraftChange: (draft) => {
        if (draft) this.editDrafts.set(handle, draft);
        else this.editDrafts.delete(handle);
      },
      onSaved: (saved) => {
        this.editDrafts.delete(handle);
        this.editingForm?.element.remove();
        this.editingForm?.dispose();
        this.editingForm = undefined;
        this.editingHandle = undefined;
        this.editingRealm = undefined;
        this.editDetailAbort?.abort();
        this.editDetailAbort = undefined;
        this.patchedRecords.set(saved.handle, saved);
        this.applyPatchedRecord(saved);
        this.renderStrip();
        this.host.onAgentPatched?.(saved);
        this.flashEditSaved();
        this.announce("Saved agent details");
        if (this.stripEditBtn.isConnected && !this.stripEditBtn.hidden && !this.strip.hidden) {
          this.stripEditBtn.focus({ preventScroll: true });
        } else {
          const fallback = this.host.fallbackFocusTarget?.();
          if (fallback?.isConnected) fallback.focus({ preventScroll: true });
        }
      },
      onCancel: () => this.closeEditor(true, true),
      ...(this.host.fetcher ? { fetcher: this.host.fetcher } : {}),
    });

    this.editingHandle = handle;
    this.editingRealm = session.realm;
    this.editingForm = formHandle;
    this.strip.append(formHandle.element);
    this.renderStrip();
    formHandle.focusPrimary(!restoredDraft);
    formHandle.element.scrollIntoView?.({ block: "nearest" });

    this.host.ensureParentOptionsLoaded?.(() => {
      if (this.disposed || this.editingForm !== formHandle || this.editingHandle !== handle) return;
      formHandle.updateParentOptions(this.host.getParentOptions?.(handle, this.editingRealm) ?? []);
    });

    this.editDetailAbort?.abort();
    const controller = new AbortController();
    this.editDetailAbort = controller;
    void fetchAgentSessionDetail(handle, this.host.fetcher, controller.signal).then((detail) => {
      if (this.disposed || controller.signal.aborted || this.editingForm !== formHandle) return;
      if (detail) {
        this.patchedRecords.set(detail.handle, detail);
        formHandle.hydrateDetail(detail, false);
        formHandle.updateParentOptions(this.host.getParentOptions?.(handle, detail.realm || session.realm) ?? []);
      } else {
        formHandle.hydrateDetail(undefined, true);
      }
    }).catch(() => {
      if (this.disposed || controller.signal.aborted || this.editingForm !== formHandle) return;
      formHandle.hydrateDetail(undefined, true);
    }).finally(() => {
      if (this.editDetailAbort === controller) this.editDetailAbort = undefined;
    });
  }

  private flashEditSaved(): void {
    if (this.editSavedTimer !== undefined) clearTimeout(this.editSavedTimer);
    this.stripEditBtn.dataset.saved = "true";
    this.editSavedTimer = setTimeout(() => {
      this.editSavedTimer = undefined;
      if (!this.disposed) delete this.stripEditBtn.dataset.saved;
    }, 1_200);
  }

  private renderDetails(): void {
    if (!this.prefs.enabled || !this.host.currentScope()) {
      this.liveSection.hidden = true;
      this.earlierSection.hidden = true;
      this.details.hidden = true;
      return;
    }

    const hasLive = this.renderLiveDetails();
    const hasEarlier = this.renderEarlierDetails();
    this.details.hidden = !hasLive && !hasEarlier;
  }

  private renderLiveDetails(): boolean {
    const live = this.visibleLiveOccupant();
    if (!live) {
      this.liveSection.hidden = true;
      this.liveStaticKey = "";
      return false;
    }

    const { session, agent } = live;
    const nowMs = Date.now();
    const provider = agentProviderDescriptor(agent.kind);
    const roleLabel = agentRoleLabel(agent.role);
    const agentId = agent.id?.trim() || "";

    if (agentId) {
      this.liveIdRow.hidden = false;
      this.liveIdCode.textContent = agentId;
      this.liveIdCopyBtn.button.title = `Copy agent session ID: ${agentId}`;
      this.liveIdCopyBtn.button.setAttribute("aria-label", `Copy agent session ID ${agentId}`);
    } else {
      this.liveIdRow.hidden = true;
      this.liveIdCode.textContent = "";
    }

    const launchCwd = agent.launchCwd?.trim() || "";
    const panePath = session.panePath?.trim() || "";
    const showNowIn = Boolean(panePath && (!launchCwd || pathsDiffer(launchCwd, panePath)));

    if (launchCwd) {
      this.currentLaunchDir = launchCwd;
      this.liveLaunchDirRow.hidden = false;
      this.liveLaunchDirCode.textContent = launchCwd;
      const copyable = isAgentPathCopyable(launchCwd);
      this.liveLaunchDirCopyBtn.button.disabled = !copyable;
      this.liveLaunchDirCopyBtn.button.title = copyable
        ? `Copy launch dir: ${launchCwd}`
        : "Path may be truncated and cannot be copied";
      this.liveLaunchDirCopyBtn.button.setAttribute("aria-label", copyable ? `Copy launch dir ${launchCwd}` : "Launch dir cannot be copied");
    } else {
      this.currentLaunchDir = "";
      this.liveLaunchDirRow.hidden = true;
      this.liveLaunchDirCode.textContent = "";
    }

    if (showNowIn) {
      this.currentNowIn = panePath;
      this.liveNowInRow.hidden = false;
      this.liveNowInCode.textContent = panePath;
      const copyable = isAgentPathCopyable(panePath, session.panePathLossy);
      this.liveNowInCopyBtn.button.disabled = !copyable;
      this.liveNowInCopyBtn.button.title = copyable
        ? `Copy live directory: ${panePath}`
        : "Path is lossy or truncated and cannot be copied";
      this.liveNowInCopyBtn.button.setAttribute("aria-label", copyable ? `Copy live directory ${panePath}` : "Live directory cannot be copied");
    } else {
      this.currentNowIn = "";
      this.liveNowInRow.hidden = true;
      this.liveNowInCode.textContent = "";
    }

    const rows: Array<Readonly<{ term: string; value: string; code?: boolean; title?: string; lineageHandle?: string }>> = [];
    rows.push(Object.freeze({
      term: "Provider",
      value: roleLabel ? `${provider.label} (${roleLabel})` : provider.label,
    }));
    if (validAgentHandle(agent.handle)) {
      rows.push(Object.freeze({ term: "Handle", value: agent.handle, code: true }));
    }
    if (agent.firstSeenAt) {
      const started = formatAgentTime(agent.firstSeenAt, nowMs);
      if (started) {
        rows.push(Object.freeze({
          term: "Started",
          value: started,
          title: formatAgentDateTimeTooltip(agent.firstSeenAt),
        }));
      }
    }
    if (agent.lineage) {
      const parentText = agent.lineage.parentLabel
        || agent.lineage.parentHandle
        || (agent.lineage.parentAgentId ? shortenAgentId(agent.lineage.parentAgentId) : "");
      if (parentText) {
        const lineageJump = validAgentHandle(agent.handle)
          ? agent.handle
          : (validAgentHandle(agent.lineage.parentHandle) ? agent.lineage.parentHandle : undefined);
        rows.push(Object.freeze({
          term: lineageLeadLabel(agent.lineage.kind),
          value: parentText,
          ...(agent.lineage.parentHandle && !agent.lineage.parentLabel ? { code: true } : {}),
          ...(lineageJump ? { lineageHandle: lineageJump, title: `View lineage chain for ${parentText}` } : {}),
        }));
      }
    }

    const key = rows.map((r) => `${r.term}:${r.value}:${r.title ?? ""}:${r.lineageHandle ?? ""}`).join("\n");
    if (this.liveStaticKey !== key) {
      this.liveStaticKey = key;
      this.clearLiveStaticDisposers();
      this.liveStaticRows.replaceChildren(...rows.map((item) => {
        const row = document.createElement("div");
        row.className = "persea-unified-identity__row";
        const dt = document.createElement("dt");
        dt.textContent = item.term;
        const dd = document.createElement("dd");
        if (item.title) dd.title = item.title;
        if (item.lineageHandle) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "persea-unified-identity__lineage-link";
          if (item.title) btn.title = item.title;
          if (item.code) {
            const code = document.createElement("code");
            code.className = "persea-unified-identity__agent-code";
            code.textContent = item.value;
            btn.append(code);
          } else {
            btn.textContent = item.value;
          }
          const targetHandle = item.lineageHandle;
          this.liveStaticDisposers.push(bindTapActivation(
            btn,
            () => this.host.openAgents({ agent: targetHandle, view: "lineage" }),
            () => undefined,
            () => !this.disposed && this.host.isLive(),
            this.host.interactionGeneration,
          ));
          dd.append(btn);
        } else if (item.code) {
          const code = document.createElement("code");
          code.className = "persea-unified-identity__agent-code";
          code.textContent = item.value;
          dd.append(code);
        } else {
          dd.textContent = item.value;
        }
        row.append(dt, dd);
        return row;
      }));
    }

    this.liveOpenLink.title = validAgentHandle(agent.handle)
      ? `Open ${agent.handle} in Dashboard Agents`
      : `Open ${session.name} in Dashboard Agents`;
    this.liveSection.hidden = false;
    return true;
  }

  private renderEarlierDetails(): boolean {
    const scope = this.host.currentScope();
    if (!scope || !this.prefs.enabled) {
      this.clearEarlierRows();
      this.earlierSection.hidden = true;
      return false;
    }

    const cacheMatches = this.historyCache !== undefined && this.historyCache.scope === scope;

    if (this.historyError && !cacheMatches) {
      this.clearEarlierRows();
      this.earlierErrorEl.hidden = false;
      this.earlierList.hidden = true;
      this.earlierMoreBtn.hidden = true;
      this.earlierSection.hidden = false;
      return true;
    }

    if (!cacheMatches || !this.historyCache) {
      this.clearEarlierRows();
      this.earlierErrorEl.hidden = true;
      this.earlierSection.hidden = true;
      return false;
    }

    const classified = classifyEarlierTerminalAgents(this.historyCache.items, {
      currentScope: scope,
      ...(this.liveSession?.agent?.handle ? { currentLiveHandle: this.liveSession.agent.handle } : {}),
      ...(this.liveSession?.agent?.id ? { currentLiveAgentId: this.liveSession.agent.id } : {}),
      ...(this.liveSession?.agent?.kind ? { currentLiveKind: this.liveSession.agent.kind } : {}),
      currentTerminalKey: this.resolveCurrentTerminalKey(),
      prefs: this.prefs,
    });

    const hasMore = classified.totalCount > MAX_INLINE_EARLIER || Boolean(this.historyCache.nextCursor);
    if (classified.items.length === 0 && !hasMore) {
      this.clearEarlierRows();
      this.earlierErrorEl.hidden = true;
      this.earlierSection.hidden = true;
      return false;
    }

    this.earlierErrorEl.hidden = true;
    const visible = classified.items.slice(0, MAX_INLINE_EARLIER);
    this.earlierList.hidden = visible.length === 0;

    // Reconcile earlier rows IN PLACE by handle so background inventory updates
    // never detach a focused button, drop an in-flight tap, or reset "Copied".
    const keepHandles = new Set(visible.map((item) => item.handle));
    for (const [handle, row] of this.earlierRowsByHandle) {
      if (!keepHandles.has(handle)) {
        this.disposeEarlierRow(row);
        this.earlierRowsByHandle.delete(handle);
      }
    }

    visible.forEach((item, index) => {
      let row = this.earlierRowsByHandle.get(item.handle);
      if (!row) {
        row = this.createEarlierRow(item);
        this.earlierRowsByHandle.set(item.handle, row);
      } else {
        this.updateEarlierRow(row, item);
      }
      const currentAtIndex = this.earlierList.children[index] ?? null;
      if (currentAtIndex !== row.li) {
        this.earlierList.insertBefore(row.li, currentAtIndex);
      }
    });

    this.earlierMoreBtn.hidden = !hasMore;
    this.earlierSection.hidden = false;
    return true;
  }

  private createEarlierRow(item: TerminalEarlierAgentItem): EarlierRowView {
    const li = document.createElement("li");
    li.className = "persea-unified-identity__earlier-row";
    li.dataset.agentHandle = item.handle;

    const mono = document.createElement("span");
    mono.className = "persea-agent-mono persea-unified-identity__earlier-mono";
    mono.setAttribute("aria-hidden", "true");

    const titleBtn = document.createElement("button");
    titleBtn.type = "button";
    titleBtn.className = "persea-unified-identity__earlier-title";
    const disposeTitleTap = bindTapActivation(
      titleBtn,
      () => this.host.openAgents({ agent: item.handle }),
      () => undefined,
      () => !this.disposed && this.host.isLive(),
      () => this.host.interactionGeneration(),
    );

    const meta = document.createElement("span");
    meta.className = "persea-unified-identity__earlier-meta";

    li.append(mono, titleBtn, meta);

    const row: EarlierRowView = {
      li,
      mono,
      titleBtn,
      meta,
      agentId: "",
      disposeTitleTap,
    };
    this.updateEarlierRow(row, item);
    return row;
  }

  private updateEarlierRow(row: EarlierRowView, item: TerminalEarlierAgentItem): void {
    row.mono.textContent = item.monogram;
    row.mono.dataset.agentTone = item.tone;

    row.titleBtn.textContent = item.title;
    row.titleBtn.title = `Open ${item.title} in Agents`;
    row.titleBtn.setAttribute("aria-label", `Open ${item.title} in Agents`);

    row.meta.textContent = item.statusText;
    row.meta.title = item.tooltip;

    const cleanId = item.agentId.trim();
    if (cleanId) {
      const shortId = shortenAgentId(cleanId);
      if (!row.copyBtn) {
        const copyBtn = this.createCopyButton(
          "persea-unified-identity__agent-btn persea-unified-identity__earlier-id-btn",
          `ID ${shortId}`,
          () => {
            if (row.agentId) this.copyExplicitAgentId(row.agentId, copyBtn);
          },
        );
        row.copyBtn = copyBtn;
        row.li.append(copyBtn.button);
      }
      row.copyBtn.button.hidden = false;
      row.copyBtn.readySpan.textContent = `ID ${shortId}`;
      row.copyBtn.button.title = `Copy agent session ID: ${cleanId}`;
      row.copyBtn.button.setAttribute("aria-label", `Copy ID ${shortId} (${cleanId})`);
      if (row.agentId !== cleanId) {
        row.agentId = cleanId;
        row.copyBtn.feedback.selectionChanged(true);
      } else {
        row.copyBtn.feedback.setReady(true);
      }
    } else if (row.copyBtn) {
      row.agentId = "";
      row.copyBtn.button.hidden = true;
      row.copyBtn.feedback.selectionChanged(false);
    }
  }

  private disposeEarlierRow(row: EarlierRowView): void {
    row.disposeTitleTap();
    if (row.copyBtn) {
      row.copyBtn.feedback.dispose();
      row.copyBtn.disposeTap();
    }
    row.li.remove();
  }

  private clearEarlierRows(): void {
    for (const row of this.earlierRowsByHandle.values()) {
      this.disposeEarlierRow(row);
    }
    this.earlierRowsByHandle.clear();
  }

  private resolveCurrentTerminalKey(): Readonly<{ realm: string; server: string; name: string }> | undefined {
    if (this.liveSession) {
      return Object.freeze({
        realm: this.liveSession.realm,
        server: this.liveSession.server,
        name: this.liveSession.name,
      });
    }
    return this.host.currentTerminalKey?.();
  }

  private ensureHistoryLoaded(): void {
    if (this.disposed || !this.infoVisible || !this.prefs.enabled) return;
    const scope = this.host.currentScope();
    if (!scope) return;

    if (this.historyCache && this.historyCache.scope === scope && Date.now() - this.historyCache.at < HISTORY_CACHE_TTL_MS) {
      this.historyError = false;
      this.renderDetails();
      return;
    }

    if (this.historyInFlightKey === scope && this.historyAbort) return;

    this.abortHistoryFetch();
    this.historyError = false;
    const controller = new AbortController();
    this.historyAbort = controller;
    this.historyInFlightKey = scope;

    void fetchAgentSessions(
      {
        status: "all",
        terminalIncarnation: scope,
        limit: HISTORY_FETCH_LIMIT,
        refresh: false,
      },
      this.host.fetcher,
      controller.signal,
    ).then((resp) => {
      if (this.disposed || controller.signal.aborted || this.historyAbort !== controller) return;
      if (this.host.currentScope() !== scope) return;
      this.historyCache = Object.freeze({
        scope,
        at: Date.now(),
        items: resp.items,
        ...(resp.nextCursor ? { nextCursor: resp.nextCursor } : {}),
      });
      this.historyError = false;
      this.renderDetails();
    }).catch(() => {
      if (this.disposed || controller.signal.aborted || this.historyAbort !== controller) return;
      if (this.host.currentScope() !== scope) return;
      this.historyError = true;
      this.renderDetails();
    }).finally(() => {
      if (this.historyAbort === controller) {
        this.historyAbort = undefined;
        this.historyInFlightKey = undefined;
      }
    });
  }

  private abortHistoryFetch(): void {
    this.historyAbort?.abort();
    this.historyAbort = undefined;
    this.historyInFlightKey = undefined;
  }

  private applyPatchedRecord(record: AgentRegistryRecord): void {
    this.patchedRecords.set(record.handle, record);
    if (this.editingHandle === record.handle && this.editingForm) {
      this.editingForm.noteExternalRevision(record.revision);
    } else if (this.editingHandle && this.editingForm) {
      this.editingForm.updateParentOptions(
        this.host.getParentOptions?.(this.editingHandle, this.editingRealm) ?? [],
      );
    }
    let stripChanged = false;
    if (this.liveSession?.agent?.handle === record.handle) {
      const nextRev = Number.parseInt(record.revision, 10);
      const { alias: _prevAlias, lineage: _prevLineage, ...rest } = this.liveSession.agent;
      this.liveSession = Object.freeze({
        ...this.liveSession,
        agent: Object.freeze({
          ...rest,
          ...(record.alias ? { alias: record.alias } : {}),
          ...(record.lineage ? { lineage: record.lineage } : {}),
          ...(Number.isSafeInteger(nextRev) && nextRev > 0 ? { revision: nextRev } : {}),
        }),
      });
      stripChanged = true;
    }

    let cacheChanged = false;
    if (this.historyCache) {
      const nextItems = this.historyCache.items.map((item) => (item.handle === record.handle ? record : item));
      if (nextItems.some((item, i) => item !== this.historyCache!.items[i])) {
        this.historyCache = Object.freeze({
          ...this.historyCache,
          items: Object.freeze(nextItems),
        });
        cacheChanged = true;
      }
    }

    if (stripChanged) this.renderStrip();
    if (stripChanged || cacheChanged) this.renderDetails();
  }

  private copyExplicitPath(path: string, label: string, target: CopyButtonParts): void {
    const clean = path.trim();
    if (!clean) return;
    const attempt = target.feedback.beginAttempt();
    void copyTextDeviceLocal(clean).then((ok) => {
      if (this.disposed) return;
      target.feedback.settleAttempt(attempt, ok);
      if (ok) {
        this.announce(`Copied ${label}`);
      } else {
        this.announce("Copy failed");
        this.host.toast("Copy blocked. Select the path in Info.");
      }
    });
  }

  private copyCurrentAgentId(target: CopyButtonParts): void {
    const id = this.liveSession?.agent?.id?.trim();
    if (!id) return;
    this.copyExplicitAgentId(id, target);
  }

  private copyExplicitAgentId(id: string, target: CopyButtonParts): void {
    const attempt = target.feedback.beginAttempt();
    void copyTextDeviceLocal(id).then((ok) => {
      if (this.disposed) return;
      target.feedback.settleAttempt(attempt, ok);
      if (ok) {
        this.announce("Copied agent session ID");
      } else {
        this.announce("Copy failed");
        this.host.toast(COPY_BLOCKED_TOAST);
      }
    });
  }

  private copyCurrentAgentRef(target: CopyButtonParts): void {
    const live = this.visibleLiveOccupant();
    if (!live) return;
    const { session, agent } = live;
    const workspaces = this.host.workspaceNamesForSession?.(session) ?? [];
    const fallbackText = formatAgentHandoffBlock(session, workspaces);
    const handle = validAgentHandle(agent.handle) ? agent.handle : undefined;
    const attempt = target.feedback.beginAttempt();
    void copyAgentRefWithMaterialization({
      ...(handle ? { handle } : {}),
      ...(this.host.destinationRealm?.() ? { destinationRealm: this.host.destinationRealm!() } : {}),
      fallbackText,
      mode: "ref",
      ...(this.host.fetcher ? { fetcher: this.host.fetcher } : {}),
    }).then((outcome) => {
      if (this.disposed) return;
      const ok = outcome.state !== "err";
      target.feedback.settleAttempt(attempt, ok);
      if (ok) {
        this.announce(outcome.message);
        if (outcome.state === "degraded") this.host.toast(outcome.message);
      } else {
        this.announce(outcome.message);
        this.host.toast(outcome.message);
      }
    });
  }

  private openCurrentAgentInDashboard(): void {
    const handle = this.liveSession?.agent?.handle;
    if (validAgentHandle(handle)) {
      this.host.openAgents({ agent: handle });
      return;
    }
    this.openTerminalAgentsInDashboard();
  }

  private openTerminalAgentsInDashboard(): void {
    const key = this.resolveCurrentTerminalKey();
    if (key) {
      this.host.openAgents({ terminal: `${key.realm}/${key.server}/${key.name}` });
      return;
    }
    this.host.openAgents({});
  }

  private announce(message: string): void {
    const serial = ++this.announceSerial;
    this.statusRegion.textContent = "";
    queueMicrotask(() => {
      if (this.disposed || this.announceSerial !== serial) return;
      this.statusRegion.textContent = message;
    });
  }
}
