import {
  agentDisplayTitle,
  agentProviderDescriptor,
  agentRoleLabel,
  buildAgentDescriptorJSON,
  effectiveLiveAgentActivity,
  formatAgentDateTimeTooltip,
  formatAgentHandoffBlock,
  formatAgentTime,
  formatAgentTooltip,
  presentAgentState,
  shortAgentID,
} from "./agent_catalog";
import {
  buildAgentRecordDescriptorJSON,
  copyAgentRefWithMaterialization,
  formatRecordFallbackRefText,
  materializeAgentRef,
  type AgentRegistryRecord,
} from "./agent_registry_client";
import { compactDirectoryTail, compactRelativeAge, type AgentGroupableItem, type AgentWorkspaceGroup } from "./agent_groups";
import { isApplePlatform } from "./terminal_links_ui";
import type { DashboardSession } from "./dashboard";
import { checkIcon, copyIcon, insertIcon, workspaceFolderIcon } from "./workspace_icons";

export type AgentRowModel = Readonly<{
  session: DashboardSession;
  rowId: string;
  href: string;
  selectable: boolean;
  current: boolean;
  currentLabel?: string; // "Active" (workspace focused pane) | "Current" (standalone)
  inPane?: boolean;      // true if open in sibling pane of same workspace
  workspaceNames: readonly string[];
  extraWorkspaces: readonly string[];
  showServerLabel?: boolean;
  serverDisplayLabel?: string;
  canInsertRef: boolean;
  insertDisabledTitle?: string;
  openInNewTab?: boolean;
  nowMs?: number;
}>;

export type AgentInsertTarget = Readonly<{
  realm: string;
  source?: string;
  scope: string;
}>;

export type AgentRowCallbacks = Readonly<{
  onActivate: (session: DashboardSession, event: MouseEvent) => void;
  onInsertRef?: (text: string, session: DashboardSession, expectedScope?: string) => boolean;
  onAnnounce?: (message: string) => void;
  getDestinationRealm?: () => string | undefined;
  getInsertTarget?: () => AgentInsertTarget | undefined;
}>;

export type AgentRowHandle = Readonly<{
  element: HTMLDivElement;
  mainLink: HTMLAnchorElement;
  update: (model: AgentRowModel) => void;
  setKeyboardActive: (active: boolean) => void;
  triggerInsertRef: () => void;
  triggerCopyRef: () => void;
  triggerCopyJSON: () => void;
  dispose: () => void;
}>;

function setFeedbackIcon(
  btn: HTMLButtonElement,
  kind: "insert" | "copy",
  state: "idle" | "pending" | "ok" | "degraded" | "err",
  doc: Document,
): void {
  if (state === "pending") {
    btn.dataset.feedback = "pending";
    btn.setAttribute("aria-busy", "true");
    return;
  }
  btn.removeAttribute("aria-busy");
  if (state === "ok") {
    btn.dataset.feedback = "ok";
    btn.replaceChildren(checkIcon(undefined, doc));
    return;
  }
  if (state === "degraded") {
    btn.dataset.feedback = "degraded";
    btn.replaceChildren(checkIcon(undefined, doc));
    return;
  }
  if (state === "err") {
    btn.dataset.feedback = "err";
    btn.textContent = "!";
    return;
  }
  delete btn.dataset.feedback;
  btn.replaceChildren(kind === "insert" ? insertIcon(undefined, doc) : copyIcon(undefined, doc));
}

/**
 * Shared 2-line compact agent row (44px fine, 52px coarse) used by both the
 * top-bar Agents dropdown and the pane SessionSwitcher's Agents tab.
 * Uses DOM node creation only with a fixed action slot so titles align identically across rows.
 */
export function createAgentRow(
  initial: AgentRowModel,
  callbacks: AgentRowCallbacks,
  doc: Document = document,
): AgentRowHandle {
  let model = initial;
  const root = doc.createElement("div");
  root.className = "persea-agent-row";

  const mainLink = doc.createElement("a");
  mainLink.className = "persea-agent-row__main";

  const mono = doc.createElement("span");
  mono.className = "persea-agent-mono persea-agent-row__mono";
  mono.setAttribute("role", "img");

  const line1 = doc.createElement("span");
  line1.className = "persea-agent-row__line1";
  const nameEl = doc.createElement("span");
  nameEl.className = "persea-agent-row__name";
  const tmuxEl = doc.createElement("span");
  tmuxEl.className = "persea-agent-row__tmux";
  const pillsWrap = doc.createElement("span");
  pillsWrap.className = "persea-agent-row__pills";
  line1.append(nameEl, tmuxEl, pillsWrap);

  const line2 = doc.createElement("span");
  line2.className = "persea-agent-row__line2";

  mainLink.append(mono, line1, line2);

  const actions = doc.createElement("span");
  actions.className = "persea-agent-row__actions";

  const insertBtn = doc.createElement("button");
  insertBtn.type = "button";
  insertBtn.className = "persea-agent-row__act";
  insertBtn.dataset.refAction = "insert";
  insertBtn.append(insertIcon(undefined, doc));

  const copyBtn = doc.createElement("button");
  copyBtn.type = "button";
  copyBtn.className = "persea-agent-row__act";
  copyBtn.dataset.refAction = "copy";
  copyBtn.append(copyIcon(undefined, doc));

  actions.append(insertBtn, copyBtn);
  root.append(mainLink, actions);

  let insertTimer: ReturnType<typeof setTimeout> | undefined;
  let copyTimer: ReturnType<typeof setTimeout> | undefined;
  let insertBusy = false;
  let copyBusy = false;

  const clearTimers = (): void => {
    if (insertTimer !== undefined) { clearTimeout(insertTimer); insertTimer = undefined; }
    if (copyTimer !== undefined) { clearTimeout(copyTimer); copyTimer = undefined; }
  };

  const flashButton = (
    btn: HTMLButtonElement,
    kind: "insert" | "copy",
    state: "ok" | "degraded" | "err",
    message: string,
  ): void => {
    const duration = state === "ok" ? 1200 : 2400;
    if (kind === "insert") {
      if (insertTimer !== undefined) clearTimeout(insertTimer);
      setFeedbackIcon(btn, "insert", state, doc);
      insertTimer = setTimeout(() => {
        insertTimer = undefined;
        setFeedbackIcon(btn, "insert", "idle", doc);
      }, duration);
    } else {
      if (copyTimer !== undefined) clearTimeout(copyTimer);
      setFeedbackIcon(btn, "copy", state, doc);
      copyTimer = setTimeout(() => {
        copyTimer = undefined;
        setFeedbackIcon(btn, "copy", "idle", doc);
      }, duration);
    }
    callbacks.onAnnounce?.(message);
  };

  const triggerInsertRef = (): void => {
    if (insertBusy) return;
    if (!callbacks.onInsertRef || !model.canInsertRef) {
      flashButton(insertBtn, "insert", "err", model.insertDisabledTitle ?? "Focus a live pane to insert");
      return;
    }
    const capturedSession = model.session;
    const capturedTarget = callbacks.getInsertTarget?.();
    const expectedScope = capturedTarget?.scope;
    if (!expectedScope) {
      flashButton(insertBtn, "insert", "err", model.insertDisabledTitle ?? "Focus a live pane to insert");
      return;
    }
    const handle = capturedSession.agent?.handle;
    const fallbackText = formatAgentHandoffBlock(capturedSession, model.workspaceNames);
    if (!handle) {
      const ok = callbacks.onInsertRef(fallbackText, capturedSession, expectedScope);
      flashButton(insertBtn, "insert", ok ? "ok" : "err", ok ? "Inserted reference into Composer" : (model.insertDisabledTitle ?? "Could not insert reference"));
      return;
    }
    const destRealm = capturedTarget?.realm ?? callbacks.getDestinationRealm?.() ?? capturedSession.realm;
    const crossRealm = destRealm !== capturedSession.realm;
    let allowCrossRealm = false;
    if (crossRealm) {
      if (!capturedTarget?.source) {
        const ok = callbacks.onInsertRef(fallbackText, capturedSession, expectedScope);
        flashButton(insertBtn, "insert", ok ? "degraded" : "err", ok ? "Cross-realm file skipped — inserted handle only" : "Could not insert reference");
        return;
      }
      if (typeof window !== "undefined" && typeof window.confirm === "function") {
        allowCrossRealm = window.confirm(
          `Stage agent reference ${handle} from realm "${capturedSession.realm}" into realm "${destRealm}"? Launch paths are omitted across realms.`,
        );
      }
      if (!allowCrossRealm) {
        callbacks.onAnnounce?.("Cross-realm ref staging cancelled");
        return;
      }
    }
    insertBusy = true;
    const pendingTimer = setTimeout(() => setFeedbackIcon(insertBtn, "insert", "pending", doc), 150);
    const matOpts = capturedTarget?.source
      ? { destinationSource: capturedTarget.source, allowCrossRealm }
      : {};
    void materializeAgentRef(handle, matOpts).then((res) => {
      clearTimeout(pendingTimer);
      insertBusy = false;
      if (res.ok) {
        const ok = callbacks.onInsertRef?.(res.text, capturedSession, expectedScope) ?? false;
        if (!ok) {
          flashButton(insertBtn, "insert", "err", "Target pane changed — insertion cancelled");
          return;
        }
        flashButton(
          insertBtn,
          "insert",
          res.fileStaged ? "ok" : "degraded",
          res.fileStaged ? `Inserted ref ${handle} into Composer` : "Ref file unavailable — inserted handle only",
        );
        return;
      }
      if (res.kind === "not_found" || res.kind === "forbidden" || res.kind === "cross_realm_confirmation_required") {
        flashButton(insertBtn, "insert", "err", res.message);
        return;
      }
      const ok = callbacks.onInsertRef?.(fallbackText, capturedSession, expectedScope) ?? false;
      flashButton(
        insertBtn,
        "insert",
        ok ? "degraded" : "err",
        ok ? "Ref file unavailable — inserted handle only" : "Target pane changed — insertion cancelled",
      );
    });
  };

  const triggerCopyRef = (): void => {
    if (copyBusy) return;
    copyBusy = true;
    const pendingTimer = setTimeout(() => setFeedbackIcon(copyBtn, "copy", "pending", doc), 150);
    const fallbackText = formatAgentHandoffBlock(model.session, model.workspaceNames);
    // Copy ref stages within the agent's own realm (never cross-realm).
    void copyAgentRefWithMaterialization({
      handle: model.session.agent?.handle,
      fallbackText,
      mode: "ref",
    }).then((outcome) => {
      clearTimeout(pendingTimer);
      copyBusy = false;
      flashButton(copyBtn, "copy", outcome.state, outcome.message);
    });
  };

  const triggerCopyJSON = (): void => {
    if (copyBusy) return;
    copyBusy = true;
    const fallbackText = buildAgentDescriptorJSON(model.session, model.workspaceNames);
    void copyAgentRefWithMaterialization({
      handle: model.session.agent?.handle,
      fallbackText,
      mode: "json",
    }).then((outcome) => {
      copyBusy = false;
      flashButton(copyBtn, "copy", outcome.state, outcome.message);
    });
  };

  mainLink.addEventListener("click", (event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    if (model.openInNewTab) return; // Native target="_blank" link
    event.preventDefault();
    if (!model.selectable) return;
    callbacks.onActivate(model.session, event);
  });

  insertBtn.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    triggerInsertRef();
  });

  copyBtn.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    triggerCopyRef();
  });

  const makePart = (text: string, extraClass?: string, tone?: string, title?: string): HTMLSpanElement => {
    const span = doc.createElement("span");
    span.className = extraClass ? `persea-agent-row__part ${extraClass}` : "persea-agent-row__part";
    span.textContent = text;
    if (tone) span.dataset.agentTone = tone;
    if (title) span.title = title;
    return span;
  };

  const makePill = (text: string, variant?: "accent" | "warn"): HTMLSpanElement => {
    const pill = doc.createElement("span");
    pill.className = variant ? `persea-pill persea-pill--${variant}` : "persea-pill";
    pill.textContent = text;
    return pill;
  };

  const update = (next: AgentRowModel): void => {
    model = next;
    const { session } = next;
    const nowMs = next.nowMs ?? Date.now();
    const agent = session.agent;
    const provider = agent ? agentProviderDescriptor(agent.kind) : undefined;
    const stateInfo = agent ? presentAgentState(agent, nowMs, session.outputActivity) : undefined;
    const primaryName = agent
      ? agentDisplayTitle({
        alias: agent.alias,
        title: agent.title,
        providerKind: agent.kind,
        terminalName: session.aliases[0]?.displayAlias || session.name,
      })
      : (session.aliases[0]?.displayAlias || session.name);
    const secondaryTmux = primaryName !== session.name && !primaryName.endsWith(` in ${session.name}`) ? session.name : "";
    const showTmux = Boolean(secondaryTmux);

    root.dataset.sessionScope = session.draftScope;
    if (next.current) root.dataset.current = "true";
    else delete root.dataset.current;

    mainLink.id = next.rowId;
    mainLink.href = next.href;
    if (next.openInNewTab) {
      mainLink.target = "_blank";
      mainLink.rel = "noopener";
    } else {
      mainLink.removeAttribute("target");
      mainLink.removeAttribute("rel");
    }
    if (!next.selectable) mainLink.setAttribute("aria-disabled", "true");
    else mainLink.removeAttribute("aria-disabled");

    const tooltip = formatAgentTooltip(session, next.workspaceNames, nowMs);
    mainLink.title = tooltip;

    if (provider && stateInfo) {
      mono.hidden = false;
      mono.textContent = provider.monogram;
      mono.dataset.agentTone = stateInfo.tone;
      mono.setAttribute("aria-label", `${provider.label}, ${stateInfo.label}`);
    } else {
      mono.hidden = true;
    }

    nameEl.textContent = primaryName;
    tmuxEl.textContent = showTmux ? secondaryTmux : "";
    tmuxEl.hidden = !showTmux;

    // Pills on line 1 (non-interactive status tags only).
    const pills: HTMLElement[] = [];
    if (next.current && next.currentLabel) {
      pills.push(makePill(next.currentLabel, "accent"));
    } else if (next.inPane) {
      pills.push(makePill("In pane"));
    }
    const roleText = agentRoleLabel(agent?.role);
    if (roleText) pills.push(makePill(roleText));
    if (!next.current && !next.selectable && !next.openInNewTab) pills.push(makePill("No browser access"));
    pillsWrap.replaceChildren(...pills);

    // Priority-ordered line 2 parts: keep state, age, and handle crisp (flex: none)
    // and place the shrinkable directory tail last so handles never truncate to "a…".
    const parts: HTMLElement[] = [];
    if (stateInfo) {
      parts.push(makePart(stateInfo.label, "persea-agent-row__state", stateInfo.tone));
    }
    const age = compactRelativeAge(effectiveLiveAgentActivity(agent, session.outputActivity, nowMs), nowMs);
    if (age) parts.push(makePart(age));
    if (session.protected) parts.push(makePart("Protected"));
    else if (session.humanPaused) parts.push(makePart("Paused"));
    if (agent?.handle) parts.push(makePart(agent.handle, "persea-agent-row__id"));
    else if (agent?.id) parts.push(makePart(shortAgentID(agent.id, 10), "persea-agent-row__id"));
    if (agent?.title && agent.alias && agent.title !== agent.alias) {
      parts.push(makePart(agent.title, "persea-agent-row__part--dir"));
    }
    const dirTail = compactDirectoryTail(agent?.launchCwd || session.panePath, 2);
    if (dirTail) parts.push(makePart(dirTail, "persea-agent-row__part--dir", undefined, agent?.launchCwd || session.panePath));
    if (next.extraWorkspaces.length > 0) {
      parts.push(makePart(`+${next.extraWorkspaces.length}`, undefined, undefined, `Also in: ${next.extraWorkspaces.join(", ")}`));
    }
    if (next.showServerLabel && next.serverDisplayLabel) {
      parts.push(makePart(next.serverDisplayLabel));
    }
    line2.replaceChildren(...parts);

    // Fixed action slot: Insert ref (when callback provided) + Copy ref.
    insertBtn.hidden = !callbacks.onInsertRef;
    if (callbacks.onInsertRef) {
      if (next.canInsertRef) {
        insertBtn.removeAttribute("aria-disabled");
        insertBtn.title = `Insert reference to ${primaryName} into Composer (Shift+Enter)`;
      } else {
        insertBtn.setAttribute("aria-disabled", "true");
        insertBtn.title = next.insertDisabledTitle ?? "Focus a live pane to insert";
      }
      insertBtn.setAttribute("aria-label", `Insert reference to ${primaryName} into Composer`);
    }
    copyBtn.title = `Copy reference to ${primaryName}`;
    copyBtn.setAttribute("aria-label", `Copy reference to ${primaryName}`);
  };

  update(initial);

  return Object.freeze({
    element: root,
    mainLink,
    update,
    setKeyboardActive: (active: boolean) => {
      if (active) root.dataset.keyboardActive = "true";
      else delete root.dataset.keyboardActive;
    },
    triggerInsertRef,
    triggerCopyRef,
    triggerCopyJSON,
    dispose: clearTimers,
  });
}

export type AgentGroupHeadOptions = Readonly<{
  unassignedHint?: string;
}>;

/**
 * Shared sticky workspace group header rendered identically in both AgentsMenu
 * and SessionSwitcherView's Agents tab.
 */
export function renderAgentGroupHead<T extends AgentGroupableItem>(
  group: AgentWorkspaceGroup<T>,
  options?: AgentGroupHeadOptions,
  doc: Document = document,
): HTMLDivElement {
  const head = doc.createElement("div");
  head.className = "persea-agent-group__head";
  const folderVariant = group.kind === "current"
    ? (group.scratch ? "scratch" : "open")
    : group.kind === "none"
      ? "scratch"
      : "closed";
  head.append(workspaceFolderIcon(folderVariant, "persea-agent-group__icon", doc));
  const name = doc.createElement("span");
  name.className = "persea-agent-group__name";
  name.textContent = group.label;
  head.append(name);
  if (group.kind === "current") {
    const tag = doc.createElement("span");
    tag.className = group.scratch ? "persea-pill" : "persea-pill persea-pill--accent";
    tag.textContent = group.scratch ? "Unsaved" : "Current";
    head.append(tag);
  }
  if (group.kind === "none" && options?.unassignedHint) {
    const hint = doc.createElement("span");
    hint.className = "persea-agent-group__hint";
    hint.textContent = options.unassignedHint;
    head.append(hint);
  }
  const meta = doc.createElement("span");
  meta.className = "persea-agent-group__meta";
  if (group.attention) {
    const attn = doc.createElement("span");
    attn.className = "persea-agent-group__attn";
    attn.setAttribute("aria-hidden", "true");
    meta.append(attn);
  }
  const count = doc.createElement("span");
  count.className = "persea-pill";
  count.textContent = String(group.items.length);
  meta.append(count);
  head.append(meta);
  return head;
}

/**
 * Shared platform-aware desktop keyboard shortcut hint for Agents menus/tabs.
 */
export function agentShortcutHint(_includeEsc = true): string {
  const mod = isApplePlatform() ? "\u2318" : "Ctrl+";
  return `\u21b5 Go \u00b7 \u21e7\u21b5 Insert ref \u00b7 ${mod}C Copy ref`;
}

export type PastAgentRowModel = Readonly<{
  record: AgentRegistryRecord;
  rowId: string;
  href?: string;
  canNavigate: boolean;
  blockedReason?: "current" | "busy" | "closed";
  canInsertRef: boolean;
  insertDisabledTitle?: string;
  openInNewTab?: boolean;
  nowMs?: number;
}>;

export type PastAgentRowCallbacks = Readonly<{
  onActivate?: (record: AgentRegistryRecord, event: MouseEvent) => void;
  onInsertRef?: (text: string, record: AgentRegistryRecord, expectedScope?: string) => boolean;
  onAnnounce?: (message: string) => void;
  getDestinationRealm?: () => string | undefined;
  getInsertTarget?: () => AgentInsertTarget | undefined;
}>;

export type PastAgentRowHandle = Readonly<{
  element: HTMLDivElement;
  mainLink: HTMLAnchorElement;
  record: () => AgentRegistryRecord;
  blockedMessage?: string;
  setKeyboardActive: (active: boolean) => void;
  triggerInsertRef: () => void;
  triggerCopyRef: () => void;
  triggerCopyJSON: () => void;
  dispose: () => void;
}>;

/**
 * Compact 2-line past-agent row (matching live agent row grid so both full
 * title and full 8-char `ag_...` handle stay legible without clipping) shared
 * by the top-bar Agents dropdown and the pane SessionSwitcher's Agents tab.
 */
export function createPastAgentRow(
  initial: PastAgentRowModel,
  callbacks: PastAgentRowCallbacks,
  doc: Document = document,
): PastAgentRowHandle {
  const model = initial;
  const { record } = model;
  const nowMs = model.nowMs ?? Date.now();
  const lastTerm = record.terminals[0];
  const displayTitle = agentDisplayTitle({
    alias: record.alias,
    title: record.title,
    providerKind: record.provider.kind,
    terminalName: lastTerm?.alias || lastTerm?.name,
  });

  const root = doc.createElement("div");
  root.className = "persea-agent-row persea-agent-row--past";
  root.dataset.agentHandle = record.handle;
  root.dataset.agentStatus = "past";

  const mainLink = doc.createElement("a");
  mainLink.className = "persea-agent-row__main";
  mainLink.id = model.rowId;
  if (model.canNavigate && model.href) {
    mainLink.href = model.href;
    if (model.openInNewTab) {
      mainLink.target = "_blank";
      mainLink.rel = "noopener";
    }
  } else {
    mainLink.href = "#";
    mainLink.setAttribute("aria-disabled", "true");
  }

  const blockedReason = model.canNavigate ? undefined : (model.blockedReason ?? (lastTerm?.alive ? "busy" : "closed"));
  const blockedMessage = blockedReason === "current"
    ? "Already in this terminal"
    : blockedReason === "busy"
      ? "Terminal is open elsewhere"
      : "Terminal closed — copy its ref instead";
  const endedText = record.endedAt ? `Ended ${formatAgentTime(record.endedAt, nowMs)}` : "Ended";
  const tooltipLines = [
    `${record.provider.label} · ${endedText}`,
    `Handle: ${record.handle}`,
    record.description ? `Note: ${record.description}` : "",
    record.firstSeenAt ? `First seen: ${formatAgentDateTimeTooltip(record.firstSeenAt)}` : "",
    model.canNavigate && lastTerm
      ? `Last terminal: ${lastTerm.name}`
      : (lastTerm ? `${blockedMessage} (${lastTerm.name})` : blockedMessage),
  ].filter(Boolean);
  mainLink.title = tooltipLines.join("\n");

  const mono = doc.createElement("span");
  mono.className = "persea-agent-mono persea-agent-row__mono";
  mono.dataset.agentTone = "ended";
  mono.setAttribute("role", "img");
  mono.setAttribute("aria-label", `${record.provider.label}, Ended`);
  mono.textContent = record.provider.monogram;

  const line1 = doc.createElement("span");
  line1.className = "persea-agent-row__line1";
  const titleEl = doc.createElement("span");
  titleEl.className = blockedReason === "closed"
    ? "persea-agent-row__name persea-agent-row__name--muted"
    : "persea-agent-row__name";
  titleEl.textContent = displayTitle;
  line1.append(titleEl);
  if (lastTerm && lastTerm.name && lastTerm.name !== displayTitle) {
    const tmuxEl = doc.createElement("span");
    tmuxEl.className = "persea-agent-row__tmux";
    tmuxEl.textContent = lastTerm.name;
    line1.append(tmuxEl);
  }

  const line2 = doc.createElement("span");
  line2.className = "persea-agent-row__line2";
  const endedPart = doc.createElement("span");
  endedPart.className = "persea-agent-row__part";
  endedPart.textContent = endedText;
  const handlePart = doc.createElement("span");
  handlePart.className = "persea-agent-row__part persea-agent-row__id";
  handlePart.textContent = record.handle;
  line2.append(endedPart, handlePart);

  mainLink.append(mono, line1, line2);

  const actions = doc.createElement("span");
  actions.className = "persea-agent-row__actions";

  const insertBtn = doc.createElement("button");
  insertBtn.type = "button";
  insertBtn.className = "persea-agent-row__act";
  insertBtn.dataset.refAction = "insert";
  insertBtn.append(insertIcon(undefined, doc));
  insertBtn.hidden = !callbacks.onInsertRef;
  if (callbacks.onInsertRef) {
    if (model.canInsertRef) {
      insertBtn.title = `Insert ref ${record.handle} into Composer (Shift+Enter)`;
    } else {
      insertBtn.setAttribute("aria-disabled", "true");
      insertBtn.title = model.insertDisabledTitle ?? "Focus a live pane to insert";
    }
    insertBtn.setAttribute("aria-label", `Insert ref ${record.handle} into Composer`);
  }

  const copyBtn = doc.createElement("button");
  copyBtn.type = "button";
  copyBtn.className = "persea-agent-row__act";
  copyBtn.dataset.refAction = "copy";
  copyBtn.append(copyIcon(undefined, doc));
  copyBtn.title = `Copy ref ${record.handle}`;
  copyBtn.setAttribute("aria-label", `Copy ref ${record.handle}`);

  actions.append(insertBtn, copyBtn);
  root.append(mainLink, actions);

  let insertTimer: ReturnType<typeof setTimeout> | undefined;
  let copyTimer: ReturnType<typeof setTimeout> | undefined;
  let insertBusy = false;
  let copyBusy = false;
  const fallbackText = formatRecordFallbackRefText(record);

  const clearTimers = (): void => {
    if (insertTimer !== undefined) { clearTimeout(insertTimer); insertTimer = undefined; }
    if (copyTimer !== undefined) { clearTimeout(copyTimer); copyTimer = undefined; }
  };

  const flash = (btn: HTMLButtonElement, kind: "insert" | "copy", state: "ok" | "degraded" | "err", message: string): void => {
    const duration = state === "ok" ? 1200 : 2400;
    if (kind === "insert") {
      if (insertTimer !== undefined) clearTimeout(insertTimer);
      setFeedbackIcon(btn, "insert", state, doc);
      insertTimer = setTimeout(() => { insertTimer = undefined; setFeedbackIcon(btn, "insert", "idle", doc); }, duration);
    } else {
      if (copyTimer !== undefined) clearTimeout(copyTimer);
      setFeedbackIcon(btn, "copy", state, doc);
      copyTimer = setTimeout(() => { copyTimer = undefined; setFeedbackIcon(btn, "copy", "idle", doc); }, duration);
    }
    callbacks.onAnnounce?.(message);
  };

  const triggerInsertRef = (): void => {
    if (insertBusy) return;
    if (!callbacks.onInsertRef || !model.canInsertRef) {
      flash(insertBtn, "insert", "err", model.insertDisabledTitle ?? "Focus a live pane to insert");
      return;
    }
    const capturedTarget = callbacks.getInsertTarget?.();
    const expectedScope = capturedTarget?.scope;
    if (!expectedScope) {
      flash(insertBtn, "insert", "err", model.insertDisabledTitle ?? "Focus a live pane to insert");
      return;
    }
    const destRealm = capturedTarget?.realm ?? callbacks.getDestinationRealm?.() ?? record.realm;
    const crossRealm = destRealm !== record.realm;
    let allowCrossRealm = false;
    if (crossRealm) {
      if (!capturedTarget?.source) {
        const ok = callbacks.onInsertRef(fallbackText, record, expectedScope);
        flash(insertBtn, "insert", ok ? "degraded" : "err", ok ? "Cross-realm file skipped — inserted handle only" : "Could not insert reference");
        return;
      }
      if (typeof window !== "undefined" && typeof window.confirm === "function") {
        allowCrossRealm = window.confirm(
          `Stage agent reference ${record.handle} from realm "${record.realm}" into realm "${destRealm}"? Launch paths are omitted across realms.`,
        );
      }
      if (!allowCrossRealm) {
        callbacks.onAnnounce?.("Cross-realm ref staging cancelled");
        return;
      }
    }
    insertBusy = true;
    const pendingTimer = setTimeout(() => setFeedbackIcon(insertBtn, "insert", "pending", doc), 150);
    const matOpts = capturedTarget?.source
      ? { destinationSource: capturedTarget.source, allowCrossRealm }
      : {};
    void materializeAgentRef(record.handle, matOpts).then((res) => {
      clearTimeout(pendingTimer);
      insertBusy = false;
      if (res.ok) {
        const ok = callbacks.onInsertRef?.(res.text, record, expectedScope) ?? false;
        if (!ok) {
          flash(insertBtn, "insert", "err", "Target pane changed — insertion cancelled");
          return;
        }
        flash(
          insertBtn,
          "insert",
          res.fileStaged ? "ok" : "degraded",
          res.fileStaged ? `Inserted ref ${record.handle} into Composer` : "Ref file unavailable — inserted handle only",
        );
        return;
      }
      if (res.kind === "not_found" || res.kind === "forbidden" || res.kind === "cross_realm_confirmation_required") {
        flash(insertBtn, "insert", "err", res.message);
        return;
      }
      const ok = callbacks.onInsertRef?.(fallbackText, record, expectedScope) ?? false;
      flash(insertBtn, "insert", ok ? "degraded" : "err", ok ? "Ref file unavailable — inserted handle only" : "Target pane changed — insertion cancelled");
    });
  };

  const triggerCopyRef = (): void => {
    if (copyBusy) return;
    copyBusy = true;
    const pendingTimer = setTimeout(() => setFeedbackIcon(copyBtn, "copy", "pending", doc), 150);
    // Copy ref stages within the agent's own realm (never cross-realm).
    void copyAgentRefWithMaterialization({
      handle: record.handle,
      fallbackText,
      mode: "ref",
    }).then((outcome) => {
      clearTimeout(pendingTimer);
      copyBusy = false;
      flash(copyBtn, "copy", outcome.state, outcome.message);
    });
  };

  const triggerCopyJSON = (): void => {
    if (copyBusy) return;
    copyBusy = true;
    void copyAgentRefWithMaterialization({
      handle: record.handle,
      fallbackText: buildAgentRecordDescriptorJSON(record),
      mode: "json",
    }).then((outcome) => {
      copyBusy = false;
      flash(copyBtn, "copy", outcome.state, outcome.message);
    });
  };

  mainLink.addEventListener("click", (event) => {
    if (!model.canNavigate) {
      event.preventDefault();
      callbacks.onAnnounce?.(blockedMessage);
      return;
    }
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    if (model.openInNewTab) return;
    event.preventDefault();
    callbacks.onActivate?.(record, event);
  });

  insertBtn.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    triggerInsertRef();
  });
  copyBtn.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    triggerCopyRef();
  });

  return Object.freeze({
    element: root,
    mainLink,
    record: () => record,
    ...(!model.canNavigate ? { blockedMessage } : {}),
    setKeyboardActive: (active: boolean) => {
      if (active) root.dataset.keyboardActive = "true";
      else delete root.dataset.keyboardActive;
    },
    triggerInsertRef,
    triggerCopyRef,
    triggerCopyJSON,
    dispose: clearTimers,
  });
}
