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
  pathsDiffer,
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
import type { AgentTerminal, QuickShellPlace } from "./ephemeral_agents";
import type { ReviewComposerStageResult } from "./file_review_notes";
import { checkIcon, continuationIcon, copyIcon, editIcon, forkIcon, insertIcon, keepIcon, moonIcon, moreDotsIcon, shellIcon, spawnIcon, workspaceFolderIcon } from "./workspace_icons";

export type AgentRefInsertResult = boolean | ReviewComposerStageResult | "target_changed" | "editor_full";

export function isAgentRefInsertOk(result: AgentRefInsertResult | undefined): boolean {
  return result === true || result === "staged_durable" || result === "staged_ephemeral";
}

export function describeAgentRefInsertFailure(
  result: AgentRefInsertResult | undefined,
  fallback = "Target changed — insertion cancelled",
): string {
  if (result === "recovery_pending") return "Finish composer draft recovery in the terminal first";
  if (result === "too_large") return "Composer text limit reached";
  if (result === "editor_full") return "Not inserted: too long for this editor";
  if (result === "target_changed") return "Target changed — insertion cancelled";
  if (result === "unavailable") return "Target terminal is unavailable";
  return fallback;
}

export type AgentPaneState = "live" | "sleeping" | "waking";

export type AgentRowModel<T extends AgentTerminal = DashboardSession> = Readonly<{
  session: T;
  rowId: string;
  href: string;
  selectable: boolean;
  current: boolean;
  currentLabel?: string; // "Active" (workspace focused pane) | "Current" (standalone)
  inPane?: boolean;      // true if open in sibling pane of same workspace
  paneState?: AgentPaneState;
  // Set for a quick shell: the page it belongs to when that is another one,
  // and whether choosing it brings it here.
  quickShell?: QuickShellPlace;
  finished?: boolean;    // transitioned working -> idle while pane was not viewed
  aliasOverride?: string;
  editing?: boolean;
  editFormId?: string;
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
  /** What the operator calls it. A Composer without one. */
  place?: string;
}>;

/** Why Insert is off while the operator is in a quick shell that is paused or still connecting. */
export const QUICK_SHELL_INSERT_DISABLED_TITLE = "Attach this quick shell or focus a live pane to insert";

export type AgentRowCallbacks<T extends AgentTerminal = DashboardSession> = Readonly<{
  onActivate: (session: T, event: MouseEvent) => void;
  onInsertRef?: (text: string, session: T, expectedScope?: string) => AgentRefInsertResult;
  onEdit?: (session: T, trigger: HTMLButtonElement) => void;
  onKeep?: (session: T) => void;
  onOpenLineage?: (targetHandle: string) => void;
  onAnnounce?: (message: string) => void;
  getDestinationRealm?: () => string | undefined;
  getInsertTarget?: () => AgentInsertTarget | undefined;
}>;

export type AgentRowHandle<T extends AgentTerminal = DashboardSession> = Readonly<{
  element: HTMLDivElement;
  mainLink: HTMLAnchorElement;
  editButton?: HTMLButtonElement;
  update: (model: AgentRowModel<T>) => void;
  setKeyboardActive: (active: boolean) => void;
  triggerInsertRef: () => void;
  triggerCopyRef: () => Promise<boolean>;
  triggerCopyJSON: () => Promise<boolean>;
  triggerEdit: () => void;
  flashEditSaved: () => void;
  flashChanged: () => void;
  dispose: () => void;
}>;

function truncateLabel(raw: string, maxChars: number): string {
  const chars = Array.from(raw.trim());
  if (chars.length <= maxChars) return raw.trim();
  return `${chars.slice(0, Math.max(1, maxChars - 1)).join("")}\u2026`;
}

function makeEditButton(doc: Document): HTMLButtonElement {
  const btn = doc.createElement("button");
  btn.type = "button";
  btn.className = "persea-agent-row__act";
  btn.dataset.refAction = "edit";
  const fineSpan = doc.createElement("span");
  fineSpan.className = "persea-agent-row__edit-fine";
  const fineLabel = doc.createElement("span");
  fineLabel.className = "persea-sr-only";
  fineSpan.append(editIcon(undefined, doc), fineLabel);
  const coarseSpan = doc.createElement("span");
  coarseSpan.className = "persea-agent-row__edit-coarse";
  const coarseLabel = doc.createElement("span");
  coarseLabel.className = "persea-sr-only";
  coarseSpan.append(moreDotsIcon(undefined, doc), coarseLabel);
  btn.append(fineSpan, coarseSpan);
  return btn;
}

function setEditButtonLabels(btn: HTMLButtonElement, displayName: string): void {
  const fineLabel = btn.querySelector<HTMLElement>(".persea-agent-row__edit-fine .persea-sr-only");
  const coarseLabel = btn.querySelector<HTMLElement>(".persea-agent-row__edit-coarse .persea-sr-only");
  if (fineLabel) fineLabel.textContent = `Edit ${displayName}`;
  if (coarseLabel) coarseLabel.textContent = `Actions for ${displayName}`;
  btn.title = `Edit ${displayName} (F2)`;
}

function makeLineageCuePart(
  lineage: Readonly<{ parentHandle?: string; parentLabel?: string; parentAgentId?: string; kind?: "fork" | "spawn" | "continuation" }>,
  doc: Document,
): HTMLSpanElement | undefined {
  const rawLabel = lineage.parentLabel || lineage.parentHandle || shortAgentID(lineage.parentAgentId, 8);
  if (!rawLabel) return undefined;
  const span = doc.createElement("span");
  span.className = "persea-agent-row__part persea-agent-row__part--dir persea-agent-row__lineage";
  const icon = lineage.kind === "spawn"
    ? spawnIcon("persea-agent-row__lineage-icon", doc)
    : lineage.kind === "continuation"
      ? continuationIcon("persea-agent-row__lineage-icon", doc)
      : forkIcon("persea-agent-row__lineage-icon", doc);
  span.append(icon, doc.createTextNode(truncateLabel(rawLabel, 14)));
  const relWord = lineage.kind === "spawn" ? "Spawned from" : lineage.kind === "continuation" ? "Continued from" : "Forked from";
  const fullRef = lineage.parentLabel && lineage.parentHandle
    ? `${lineage.parentLabel} (${lineage.parentHandle})`
    : rawLabel;
  span.title = `${relWord} ${fullRef}`;
  return span;
}

function makeLineageActionButton(doc: Document): HTMLButtonElement {
  const btn = doc.createElement("button");
  btn.type = "button";
  btn.className = "persea-agent-row__act persea-agent-row__lineage-btn";
  btn.dataset.refAction = "lineage";
  btn.hidden = true;
  btn.append(forkIcon(undefined, doc));
  return btn;
}

function syncLineageActionButton(
  btn: HTMLButtonElement | undefined,
  lineage: Readonly<{ parentHandle?: string; parentLabel?: string; parentAgentId?: string; kind?: "fork" | "spawn" | "continuation" }> | undefined,
  jumpHandle: string | undefined,
  doc: Document,
): void {
  if (!btn) return;
  const target = jumpHandle || lineage?.parentHandle;
  const rawLabel = lineage?.parentLabel || lineage?.parentHandle || shortAgentID(lineage?.parentAgentId, 8);
  if (!lineage || !target || !rawLabel) {
    btn.hidden = true;
    delete btn.dataset.lineageHandle;
    return;
  }
  const relWord = lineage.kind === "spawn" ? "Spawned from" : lineage.kind === "continuation" ? "Continued from" : "Forked from";
  const fullRef = lineage.parentLabel && lineage.parentHandle
    ? `${lineage.parentLabel} (${lineage.parentHandle})`
    : rawLabel;
  const icon = lineage.kind === "spawn"
    ? spawnIcon(undefined, doc)
    : lineage.kind === "continuation"
      ? continuationIcon(undefined, doc)
      : forkIcon(undefined, doc);
  btn.replaceChildren(icon);
  btn.hidden = false;
  btn.dataset.lineageHandle = target;
  btn.title = `${relWord} ${fullRef} \u2014 view lineage`;
  btn.setAttribute("aria-label", `${relWord} ${fullRef}, view lineage`);
}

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
export function createAgentRow<T extends AgentTerminal = DashboardSession>(
  initial: AgentRowModel<T>,
  callbacks: AgentRowCallbacks<T>,
  doc: Document = document,
): AgentRowHandle<T> {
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

  const lineageBtn = callbacks.onOpenLineage ? makeLineageActionButton(doc) : undefined;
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

  const editBtn = callbacks.onEdit ? makeEditButton(doc) : undefined;
  if (lineageBtn) actions.append(lineageBtn);
  if (editBtn) {
    root.dataset.actionCount = "3";
    actions.append(insertBtn, copyBtn, editBtn);
  } else {
    actions.append(insertBtn, copyBtn);
  }
  const keepBtn = callbacks.onKeep ? doc.createElement("button") : undefined;
  if (keepBtn) {
    keepBtn.type = "button";
    keepBtn.className = "persea-agent-row__act";
    keepBtn.dataset.refAction = "keep";
    keepBtn.append(keepIcon(undefined, doc));
    keepBtn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      callbacks.onKeep?.(model.session);
    });
    actions.insertBefore(keepBtn, insertBtn);
  }
  root.append(mainLink, actions);

  let insertTimer: ReturnType<typeof setTimeout> | undefined;
  let copyTimer: ReturnType<typeof setTimeout> | undefined;
  let editTimer: ReturnType<typeof setTimeout> | undefined;
  let changeTimer: ReturnType<typeof setTimeout> | undefined;
  let insertBusy = false;
  let copyBusy = false;

  lineageBtn?.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    const target = lineageBtn.dataset.lineageHandle;
    if (target) callbacks.onOpenLineage?.(target);
  });

  const clearTimers = (): void => {
    if (insertTimer !== undefined) { clearTimeout(insertTimer); insertTimer = undefined; }
    if (copyTimer !== undefined) { clearTimeout(copyTimer); copyTimer = undefined; }
    if (editTimer !== undefined) { clearTimeout(editTimer); editTimer = undefined; }
    if (changeTimer !== undefined) { clearTimeout(changeTimer); changeTimer = undefined; }
  };

  const restoreEditIcon = (): void => {
    if (!editBtn) return;
    delete editBtn.dataset.feedback;
    const fineSpan = doc.createElement("span");
    fineSpan.className = "persea-agent-row__edit-fine";
    fineSpan.append(editIcon(undefined, doc));
    const coarseSpan = doc.createElement("span");
    coarseSpan.className = "persea-agent-row__edit-coarse";
    coarseSpan.append(moreDotsIcon(undefined, doc));
    editBtn.replaceChildren(fineSpan, coarseSpan);
  };

  const flashEditSaved = (): void => {
    if (!editBtn) return;
    if (editTimer !== undefined) clearTimeout(editTimer);
    editBtn.dataset.feedback = "ok";
    editBtn.replaceChildren(checkIcon(undefined, doc));
    editTimer = setTimeout(() => {
      editTimer = undefined;
      restoreEditIcon();
    }, 1200);
  };

  const flashChanged = (): void => {
    if (changeTimer !== undefined) clearTimeout(changeTimer);
    root.dataset.changed = "true";
    changeTimer = setTimeout(() => {
      changeTimer = undefined;
      delete root.dataset.changed;
    }, 1250);
  };

  const triggerEdit = (): void => {
    if (!callbacks.onEdit || !editBtn || !model.session.agent?.handle) return;
    callbacks.onEdit(model.session, editBtn);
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
    const destRealm = capturedTarget?.realm ?? callbacks.getDestinationRealm?.() ?? capturedSession.realm;
    const crossRealm = destRealm !== capturedSession.realm;
    const fallbackText = formatAgentHandoffBlock(capturedSession, model.workspaceNames, { crossRealm, omitCwd: crossRealm });
    if (!handle) {
      const outcome = callbacks.onInsertRef(fallbackText, capturedSession, expectedScope);
      const ok = isAgentRefInsertOk(outcome);
      flashButton(
        insertBtn,
        "insert",
        ok ? "ok" : "err",
        ok ? `Inserted reference into ${capturedTarget.place ?? "Composer"}` : describeAgentRefInsertFailure(outcome, model.insertDisabledTitle ?? "Could not insert reference"),
      );
      return;
    }
    let allowCrossRealm = false;
    if (crossRealm) {
      if (!capturedTarget?.source) {
        const outcome = callbacks.onInsertRef(fallbackText, capturedSession, expectedScope);
        const ok = isAgentRefInsertOk(outcome);
        flashButton(
          insertBtn,
          "insert",
          ok ? "degraded" : "err",
          ok ? "Cross-realm file skipped — inserted handle only" : describeAgentRefInsertFailure(outcome, "Could not insert reference"),
        );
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
        const outcome = callbacks.onInsertRef?.(res.text, capturedSession, expectedScope) ?? false;
        if (!isAgentRefInsertOk(outcome)) {
          flashButton(insertBtn, "insert", "err", describeAgentRefInsertFailure(outcome));
          return;
        }
        flashButton(
          insertBtn,
          "insert",
          res.fileStaged ? "ok" : "degraded",
          res.fileStaged ? `Inserted ref ${handle} into ${capturedTarget.place ?? "Composer"}` : "Ref file unavailable — inserted handle only",
        );
        return;
      }
      if (res.kind === "not_found" || res.kind === "forbidden" || res.kind === "cross_realm_confirmation_required") {
        flashButton(insertBtn, "insert", "err", res.message);
        return;
      }
      const outcome = callbacks.onInsertRef?.(fallbackText, capturedSession, expectedScope) ?? false;
      const ok = isAgentRefInsertOk(outcome);
      flashButton(
        insertBtn,
        "insert",
        ok ? "degraded" : "err",
        ok ? "Ref file unavailable — inserted handle only" : describeAgentRefInsertFailure(outcome),
      );
    });
  };

  const triggerCopyRef = (): Promise<boolean> => {
    if (copyBusy) return Promise.resolve(false);
    copyBusy = true;
    const pendingTimer = setTimeout(() => setFeedbackIcon(copyBtn, "copy", "pending", doc), 150);
    const fallbackText = formatAgentHandoffBlock(model.session, model.workspaceNames);
    // Copy ref stages within the agent's own realm (never cross-realm).
    return copyAgentRefWithMaterialization({
      handle: model.session.agent?.handle,
      fallbackText,
      mode: "ref",
    }).then((outcome) => {
      clearTimeout(pendingTimer);
      copyBusy = false;
      flashButton(copyBtn, "copy", outcome.state, outcome.message);
      return outcome.state !== "err";
    });
  };

  const triggerCopyJSON = (): Promise<boolean> => {
    if (copyBusy) return Promise.resolve(false);
    copyBusy = true;
    const fallbackText = buildAgentDescriptorJSON(model.session, model.workspaceNames);
    return copyAgentRefWithMaterialization({
      handle: model.session.agent?.handle,
      fallbackText,
      mode: "json",
    }).then((outcome) => {
      copyBusy = false;
      flashButton(copyBtn, "copy", outcome.state, outcome.message);
      return outcome.state !== "err";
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

  editBtn?.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    triggerEdit();
  });

  const makePart = (text: string, extraClass?: string, tone?: string, title?: string): HTMLSpanElement => {
    const span = doc.createElement("span");
    span.className = extraClass ? `persea-agent-row__part ${extraClass}` : "persea-agent-row__part";
    span.textContent = text;
    if (tone) span.dataset.agentTone = tone;
    if (title) span.title = title;
    return span;
  };

  const makePill = (text: string, variant?: "accent" | "warn" | "done"): HTMLSpanElement => {
    const pill = doc.createElement("span");
    pill.className = variant ? `persea-pill persea-pill--${variant}` : "persea-pill";
    pill.textContent = text;
    return pill;
  };

  const update = (next: AgentRowModel<T>): void => {
    model = next;
    const { session } = next;
    const nowMs = next.nowMs ?? Date.now();
    const agent = session.agent;
    const provider = agent ? agentProviderDescriptor(agent.kind) : undefined;
    const stateInfo = agent ? presentAgentState(agent, nowMs, session.outputActivity) : undefined;
    const effectiveAlias = next.aliasOverride !== undefined ? next.aliasOverride : agent?.alias;
    const primaryName = agent
      ? agentDisplayTitle({
        alias: effectiveAlias,
        title: agent.title,
        providerKind: agent.kind,
        launchCwd: agent.launchCwd,
        terminalName: session.aliases[0]?.displayAlias || session.name,
      })
      : (session.aliases[0]?.displayAlias || session.name);
    const secondaryTmux = primaryName !== session.name && !primaryName.endsWith(` in ${session.name}`) ? session.name : "";
    // A quick shell's name is generated and says nothing about it.
    const showTmux = Boolean(secondaryTmux) && !next.quickShell;

    root.dataset.sessionScope = session.draftScope;
    if (agent?.handle) root.dataset.agentHandle = agent.handle;
    else delete root.dataset.agentHandle;
    if (next.current) root.dataset.current = "true";
    else delete root.dataset.current;
    if (next.editing) root.dataset.editing = "true";
    else delete root.dataset.editing;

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

    const baseTooltip = formatAgentTooltip(session, next.workspaceNames, nowMs);
    mainLink.title = next.paneState === "sleeping"
      ? `${baseTooltip}\nPane asleep \u2014 Enter wakes it`
      : baseTooltip;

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
    if (next.paneState === "sleeping") {
      const sleepPill = doc.createElement("span");
      sleepPill.className = "persea-pill persea-pill--sleep";
      sleepPill.append(moonIcon("persea-pill__icon", doc), doc.createTextNode("Asleep"));
      pills.push(sleepPill);
    } else if (next.paneState === "waking") {
      pills.push(makePill("Waking\u2026"));
    } else if (next.current && next.currentLabel) {
      pills.push(makePill(next.currentLabel, "accent"));
    } else if (next.inPane) {
      pills.push(makePill("In pane"));
    }
    if (next.finished && stateInfo?.tone !== "attention" && stateInfo?.tone !== "working") {
      pills.push(makePill("Done", "done"));
    }
    const roleText = agentRoleLabel(agent?.role);
    if (roleText && roleText !== "Quick shell") pills.push(makePill(roleText));
    if (!next.current && !next.selectable && !next.openInNewTab) pills.push(makePill("No browser access"));
    pillsWrap.replaceChildren(...pills);

    // Priority-ordered line 2 parts: keep state, age, and handle crisp (flex: none)
    // and place shrinkable lineage & directory tails last so handles never truncate to "a…".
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
    if (agent?.lineage) {
      const linPart = makeLineageCuePart(agent.lineage, doc);
      if (linPart) parts.push(linPart);
    }
    syncLineageActionButton(lineageBtn, agent?.lineage, agent?.handle, doc);
    if (lineageBtn && !lineageBtn.hidden) {
      root.dataset.hasLineageAction = "true";
    } else {
      delete root.dataset.hasLineageAction;
    }
    if (agent?.title && effectiveAlias && agent.title !== effectiveAlias) {
      parts.push(makePart(agent.title, "persea-agent-row__part--dir"));
    }
    const launchDir = agent?.launchCwd?.trim() || "";
    const liveDir = session.panePath?.trim() || "";
    const cwdDrifted = pathsDiffer(launchDir, liveDir);
    const primaryDir = launchDir || liveDir;
    const dirTail = compactDirectoryTail(primaryDir, 2);
    if (dirTail) {
      const dirText = cwdDrifted ? `${dirTail} \u2197` : dirTail;
      const dirTitle = cwdDrifted
        ? `Launch dir: ${launchDir}\nNow in: ${liveDir}`
        : launchDir
          ? `Launch dir: ${launchDir}`
          : `Now in: ${liveDir}`;
      parts.push(makePart(dirText, cwdDrifted ? "persea-agent-row__part--dir persea-agent-row__cwd-drift" : "persea-agent-row__part--dir", undefined, dirTitle));
    }
    if (next.extraWorkspaces.length > 0) {
      parts.push(makePart(`+${next.extraWorkspaces.length}`, undefined, undefined, `Also in: ${next.extraWorkspaces.join(", ")}`));
    }
    if (next.showServerLabel && next.serverDisplayLabel) {
      parts.push(makePart(next.serverDisplayLabel));
    }
    if (next.quickShell?.label) {
      // Where it opens comes before the handle and folder, which the tooltip has.
      const { label, moves, unknown } = next.quickShell;
      const place = moves ? `Moves here from ${label}` : label;
      const title = unknown ? "Its broker is an earlier release that does not name the workspace" : moves ? place : `Opens in ${label}`;
      parts.splice(1, parts.length, makePart(place, "persea-agent-row__place", undefined, title));
    }
    line2.replaceChildren(...parts);

    // Fixed action slot: Insert ref + Copy ref + Edit (when callback provided).
    insertBtn.hidden = !callbacks.onInsertRef;
    if (callbacks.onInsertRef) {
      const place = callbacks.getInsertTarget?.()?.place ?? "Composer";
      if (next.canInsertRef) {
        insertBtn.removeAttribute("aria-disabled");
        insertBtn.title = `Insert reference to ${primaryName} into ${place} (Shift+Enter)`;
      } else {
        insertBtn.setAttribute("aria-disabled", "true");
        insertBtn.title = next.insertDisabledTitle ?? "Focus a live pane to insert";
      }
      insertBtn.setAttribute("aria-label", `Insert reference to ${primaryName} into ${place}`);
    }
    copyBtn.title = `Copy reference to ${primaryName}`;
    copyBtn.setAttribute("aria-label", `Copy reference to ${primaryName}`);
    if (keepBtn) {
      keepBtn.hidden = !next.quickShell;
      if (next.quickShell) root.dataset.hasKeepAction = "true";
      else delete root.dataset.hasKeepAction;
      keepBtn.title = `Keep ${primaryName} as a permanent session`;
      keepBtn.setAttribute("aria-label", keepBtn.title);
    }
    if (editBtn) {
      const canEdit = Boolean(agent?.handle);
      if (canEdit) {
        delete editBtn.dataset.placeholder;
        editBtn.disabled = false;
        editBtn.tabIndex = 0;
        editBtn.removeAttribute("aria-hidden");
        editBtn.setAttribute("aria-expanded", String(Boolean(next.editing)));
        if (next.editFormId) editBtn.setAttribute("aria-controls", next.editFormId);
        else editBtn.removeAttribute("aria-controls");
        setEditButtonLabels(editBtn, primaryName);
      } else {
        editBtn.dataset.placeholder = "true";
        editBtn.disabled = true;
        editBtn.tabIndex = -1;
        editBtn.setAttribute("aria-hidden", "true");
        editBtn.removeAttribute("aria-expanded");
        editBtn.removeAttribute("aria-controls");
      }
    }
  };

  update(initial);

  return Object.freeze({
    element: root,
    mainLink,
    ...(editBtn ? { editButton: editBtn } : {}),
    update,
    setKeyboardActive: (active: boolean) => {
      if (active) root.dataset.keyboardActive = "true";
      else delete root.dataset.keyboardActive;
    },
    triggerInsertRef,
    triggerCopyRef,
    triggerCopyJSON,
    triggerEdit,
    flashEditSaved,
    flashChanged,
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
  existing?: HTMLDivElement,
): HTMLDivElement {
  const head = existing ?? doc.createElement("div");
  head.className = "persea-agent-group__head";
  const folderVariant = group.kind === "current"
    ? (group.scratch ? "scratch" : "open")
    : group.kind === "none"
      ? "scratch"
      : "closed";
  const sig = `${group.kind}|${group.scratch ? 1 : 0}|${group.label}|${options?.unassignedHint ?? ""}|${group.attention ? 1 : 0}|${group.items.length}`;
  if (existing && head.dataset.headSig === sig) {
    return head;
  }
  head.dataset.headSig = sig;
  const children: HTMLElement[] = [];
  const icon = group.kind === "ephemeral"
    ? shellIcon("persea-agent-group__icon", doc)
    : workspaceFolderIcon(folderVariant, "persea-agent-group__icon", doc);
  children.push(icon as unknown as HTMLElement);
  const name = doc.createElement("span");
  name.className = "persea-agent-group__name";
  name.textContent = group.label;
  children.push(name);
  if (group.kind === "current") {
    const tag = doc.createElement("span");
    tag.className = group.scratch ? "persea-pill" : "persea-pill persea-pill--accent";
    tag.textContent = group.scratch ? "Unsaved" : "Current";
    children.push(tag);
  }
  if (group.kind === "none" && options?.unassignedHint) {
    const hint = doc.createElement("span");
    hint.className = "persea-agent-group__hint";
    hint.textContent = options.unassignedHint;
    children.push(hint);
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
  children.push(meta);
  head.replaceChildren(...children);
  return head;
}

/**
 * Shared platform-aware desktop keyboard shortcut hint for Agents menus/tabs.
 */
export function agentShortcutHint(includeEdit = false): string {
  const mod = isApplePlatform() ? "\u2318" : "Ctrl+";
  return includeEdit
    ? `\u21b5 Go \u00b7 \u21e7\u21b5 Insert \u00b7 ${mod}C Copy \u00b7 F2 Edit`
    : `\u21b5 Go \u00b7 \u21e7\u21b5 Insert ref \u00b7 ${mod}C Copy ref`;
}

export type PastAgentRowModel = Readonly<{
  record: AgentRegistryRecord;
  rowId: string;
  href?: string;
  canNavigate: boolean;
  blockedReason?: "current" | "busy" | "closed";
  editing?: boolean;
  editFormId?: string;
  workspaceLabel?: string;
  canInsertRef: boolean;
  insertDisabledTitle?: string;
  openInNewTab?: boolean;
  nowMs?: number;
}>;

export type PastAgentRowCallbacks = Readonly<{
  onActivate?: (record: AgentRegistryRecord, event: MouseEvent) => void;
  onInsertRef?: (text: string, record: AgentRegistryRecord, expectedScope?: string) => AgentRefInsertResult;
  onEdit?: (record: AgentRegistryRecord, trigger: HTMLButtonElement) => void;
  onOpenLineage?: (targetHandle: string) => void;
  onAnnounce?: (message: string) => void;
  getDestinationRealm?: () => string | undefined;
  getInsertTarget?: () => AgentInsertTarget | undefined;
}>;

export type PastAgentRowHandle = Readonly<{
  element: HTMLDivElement;
  mainLink: HTMLAnchorElement;
  editButton?: HTMLButtonElement;
  record: () => AgentRegistryRecord;
  blockedMessage: () => string | undefined;
  update: (model: PastAgentRowModel) => void;
  setKeyboardActive: (active: boolean) => void;
  triggerInsertRef: () => void;
  triggerCopyRef: () => Promise<boolean>;
  triggerCopyJSON: () => Promise<boolean>;
  triggerEdit: () => void;
  flashEditSaved: () => void;
  dispose: () => void;
}>;

/**
 * Compact 2-line past-agent row (matching live agent row grid with in-place
 * updates so minute ticks never rebuild the row or blur an open inline editor).
 */
export function createPastAgentRow(
  initial: PastAgentRowModel,
  callbacks: PastAgentRowCallbacks,
  doc: Document = document,
): PastAgentRowHandle {
  let model = initial;
  let currentBlockedMessage: string | undefined;

  const root = doc.createElement("div");
  root.className = "persea-agent-row persea-agent-row--past";
  root.dataset.agentStatus = "past";

  const mainLink = doc.createElement("a");
  mainLink.className = "persea-agent-row__main";

  const mono = doc.createElement("span");
  mono.className = "persea-agent-mono persea-agent-row__mono";
  mono.dataset.agentTone = "ended";
  mono.setAttribute("role", "img");

  const line1 = doc.createElement("span");
  line1.className = "persea-agent-row__line1";
  const titleEl = doc.createElement("span");
  const tmuxEl = doc.createElement("span");
  tmuxEl.className = "persea-agent-row__tmux";
  line1.append(titleEl, tmuxEl);

  const line2 = doc.createElement("span");
  line2.className = "persea-agent-row__line2";

  mainLink.append(mono, line1, line2);

  const actions = doc.createElement("span");
  actions.className = "persea-agent-row__actions";

  const lineageBtn = callbacks.onOpenLineage ? makeLineageActionButton(doc) : undefined;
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

  const editBtn = callbacks.onEdit ? makeEditButton(doc) : undefined;
  if (lineageBtn) actions.append(lineageBtn);
  if (editBtn) {
    root.dataset.actionCount = "3";
    actions.append(insertBtn, copyBtn, editBtn);
  } else {
    actions.append(insertBtn, copyBtn);
  }
  root.append(mainLink, actions);

  let insertTimer: ReturnType<typeof setTimeout> | undefined;
  let copyTimer: ReturnType<typeof setTimeout> | undefined;
  let editTimer: ReturnType<typeof setTimeout> | undefined;
  let insertBusy = false;
  let copyBusy = false;

  lineageBtn?.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    const target = lineageBtn.dataset.lineageHandle;
    if (target) callbacks.onOpenLineage?.(target);
  });

  const clearTimers = (): void => {
    if (insertTimer !== undefined) { clearTimeout(insertTimer); insertTimer = undefined; }
    if (copyTimer !== undefined) { clearTimeout(copyTimer); copyTimer = undefined; }
    if (editTimer !== undefined) { clearTimeout(editTimer); editTimer = undefined; }
  };

  const restoreEditIcon = (): void => {
    if (!editBtn) return;
    delete editBtn.dataset.feedback;
    const fineSpan = doc.createElement("span");
    fineSpan.className = "persea-agent-row__edit-fine";
    fineSpan.append(editIcon(undefined, doc));
    const coarseSpan = doc.createElement("span");
    coarseSpan.className = "persea-agent-row__edit-coarse";
    coarseSpan.append(moreDotsIcon(undefined, doc));
    editBtn.replaceChildren(fineSpan, coarseSpan);
  };

  const flashEditSaved = (): void => {
    if (!editBtn) return;
    if (editTimer !== undefined) clearTimeout(editTimer);
    editBtn.dataset.feedback = "ok";
    editBtn.replaceChildren(checkIcon(undefined, doc));
    editTimer = setTimeout(() => {
      editTimer = undefined;
      restoreEditIcon();
    }, 1200);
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
    const record = model.record;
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
    const fallbackText = formatRecordFallbackRefText(record, { crossRealm });
    let allowCrossRealm = false;
    if (crossRealm) {
      if (!capturedTarget?.source) {
        const outcome = callbacks.onInsertRef(fallbackText, record, expectedScope);
        const ok = isAgentRefInsertOk(outcome);
        flash(insertBtn, "insert", ok ? "degraded" : "err", ok ? "Cross-realm file skipped — inserted handle only" : describeAgentRefInsertFailure(outcome, "Could not insert reference"));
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
        const outcome = callbacks.onInsertRef?.(res.text, record, expectedScope) ?? false;
        if (!isAgentRefInsertOk(outcome)) {
          flash(insertBtn, "insert", "err", describeAgentRefInsertFailure(outcome));
          return;
        }
        flash(
          insertBtn,
          "insert",
          res.fileStaged ? "ok" : "degraded",
          res.fileStaged ? `Inserted ref ${record.handle} into ${capturedTarget.place ?? "Composer"}` : "Ref file unavailable — inserted handle only",
        );
        return;
      }
      if (res.kind === "not_found" || res.kind === "forbidden" || res.kind === "cross_realm_confirmation_required") {
        flash(insertBtn, "insert", "err", res.message);
        return;
      }
      const outcome = callbacks.onInsertRef?.(fallbackText, record, expectedScope) ?? false;
      const ok = isAgentRefInsertOk(outcome);
      flash(insertBtn, "insert", ok ? "degraded" : "err", ok ? "Ref file unavailable — inserted handle only" : describeAgentRefInsertFailure(outcome));
    });
  };

  const triggerCopyRef = (): Promise<boolean> => {
    if (copyBusy) return Promise.resolve(false);
    const record = model.record;
    const fallbackText = formatRecordFallbackRefText(record);
    copyBusy = true;
    const pendingTimer = setTimeout(() => setFeedbackIcon(copyBtn, "copy", "pending", doc), 150);
    return copyAgentRefWithMaterialization({
      handle: record.handle,
      fallbackText,
      mode: "ref",
    }).then((outcome) => {
      clearTimeout(pendingTimer);
      copyBusy = false;
      flash(copyBtn, "copy", outcome.state, outcome.message);
      return outcome.state !== "err";
    });
  };

  const triggerCopyJSON = (): Promise<boolean> => {
    if (copyBusy) return Promise.resolve(false);
    const record = model.record;
    copyBusy = true;
    return copyAgentRefWithMaterialization({
      handle: record.handle,
      fallbackText: buildAgentRecordDescriptorJSON(record),
      mode: "json",
    }).then((outcome) => {
      copyBusy = false;
      flash(copyBtn, "copy", outcome.state, outcome.message);
      return outcome.state !== "err";
    });
  };

  const triggerEdit = (): void => {
    if (!callbacks.onEdit || !editBtn) return;
    callbacks.onEdit(model.record, editBtn);
  };

  mainLink.addEventListener("click", (event) => {
    if (!model.canNavigate) {
      event.preventDefault();
      if (currentBlockedMessage) callbacks.onAnnounce?.(currentBlockedMessage);
      return;
    }
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    if (model.openInNewTab) return;
    event.preventDefault();
    callbacks.onActivate?.(model.record, event);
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
  editBtn?.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    triggerEdit();
  });

  const update = (next: PastAgentRowModel): void => {
    model = next;
    const { record } = next;
    const nowMs = next.nowMs ?? Date.now();
    const lastTerm = record.terminals[0];
    const displayTitle = agentDisplayTitle({
      alias: record.alias,
      title: record.title,
      providerKind: record.provider.kind,
      launchCwd: record.launchCwd,
      terminalName: lastTerm?.alias || lastTerm?.name,
    });

    root.dataset.agentHandle = record.handle;
    if (next.editing) root.dataset.editing = "true";
    else delete root.dataset.editing;

    mainLink.id = next.rowId;
    if (next.canNavigate && next.href) {
      mainLink.href = next.href;
      mainLink.removeAttribute("aria-disabled");
      if (next.openInNewTab) {
        mainLink.target = "_blank";
        mainLink.rel = "noopener";
      } else {
        mainLink.removeAttribute("target");
        mainLink.removeAttribute("rel");
      }
    } else {
      mainLink.href = "#";
      mainLink.setAttribute("aria-disabled", "true");
      mainLink.removeAttribute("target");
      mainLink.removeAttribute("rel");
    }

    const blockedReason = next.canNavigate ? undefined : (next.blockedReason ?? (lastTerm?.alive ? "busy" : "closed"));
    currentBlockedMessage = blockedReason === undefined
      ? undefined
      : blockedReason === "current"
        ? "Already in this terminal"
        : blockedReason === "busy"
          ? "Terminal is open elsewhere"
          : lastTerm?.alive && lastTerm.ephemeral
            ? "Its quick shell is still running \u2014 open Quick Shell to use it"
          : "Terminal closed \u2014 copy its ref instead";
    const endedText = record.endedAt ? `Ended ${formatAgentTime(record.endedAt, nowMs)}` : "Ended";
    const tooltipLines = [
      `${record.provider.label} \u00b7 ${endedText}`,
      `Handle: ${record.handle}`,
      record.description ? `Note: ${record.description}` : "",
      record.lineage?.parentHandle || record.lineage?.parentAgentId
        ? `${record.lineage.kind === "spawn" ? "Spawned from" : record.lineage.kind === "continuation" ? "Continued from" : "Forked from"}: ${record.lineage.parent?.label ?? record.lineage.parentHandle ?? shortAgentID(record.lineage.parentAgentId, 12)}`
        : "",
      record.firstSeenAt ? `First seen: ${formatAgentDateTimeTooltip(record.firstSeenAt)}` : "",
      next.canNavigate && lastTerm
        ? `Last terminal: ${lastTerm.name}`
        : (lastTerm && currentBlockedMessage ? `${currentBlockedMessage} (${lastTerm.name})` : (currentBlockedMessage ?? "")),
    ].filter(Boolean);
    mainLink.title = tooltipLines.join("\n");

    mono.setAttribute("aria-label", `${record.provider.label}, Ended`);
    mono.textContent = record.provider.monogram;

    titleEl.className = blockedReason === "closed"
      ? "persea-agent-row__name persea-agent-row__name--muted"
      : "persea-agent-row__name";
    titleEl.textContent = displayTitle;
    if (lastTerm && lastTerm.name && lastTerm.name !== displayTitle) {
      tmuxEl.textContent = lastTerm.name;
      tmuxEl.hidden = false;
    } else {
      tmuxEl.textContent = "";
      tmuxEl.hidden = true;
    }

    const parts: HTMLElement[] = [];
    const endedPart = doc.createElement("span");
    endedPart.className = "persea-agent-row__part";
    endedPart.textContent = endedText;
    parts.push(endedPart);
    if (lastTerm?.ephemeral) {
      const shellPart = doc.createElement("span");
      shellPart.className = "persea-agent-row__part persea-pill";
      shellPart.textContent = "Quick shell";
      parts.push(shellPart);
    }
    if (next.workspaceLabel) {
      const wsPart = doc.createElement("span");
      wsPart.className = "persea-agent-row__part persea-agent-row__workspace";
      wsPart.textContent = next.workspaceLabel;
      wsPart.title = next.workspaceLabel;
      parts.push(wsPart);
    }
    const handlePart = doc.createElement("span");
    handlePart.className = "persea-agent-row__part persea-agent-row__id";
    handlePart.textContent = record.handle;
    parts.push(handlePart);
    if (record.lineage && (record.lineage.parentHandle || record.lineage.parentAgentId)) {
      const pastLineage = {
        ...(record.lineage.parentHandle ? { parentHandle: record.lineage.parentHandle } : {}),
        ...(record.lineage.parent?.label ? { parentLabel: record.lineage.parent.label } : {}),
        ...(record.lineage.parentAgentId ? { parentAgentId: record.lineage.parentAgentId } : {}),
        ...(record.lineage.kind ? { kind: record.lineage.kind } : {}),
      };
      const linPart = makeLineageCuePart(pastLineage, doc);
      if (linPart) parts.push(linPart);
      syncLineageActionButton(lineageBtn, pastLineage, record.handle, doc);
    } else {
      syncLineageActionButton(lineageBtn, undefined, undefined, doc);
    }
    if (lineageBtn && !lineageBtn.hidden) {
      root.dataset.hasLineageAction = "true";
    } else {
      delete root.dataset.hasLineageAction;
    }
    if (record.launchCwd) {
      const pastDirTail = compactDirectoryTail(record.launchCwd, 2);
      if (pastDirTail) {
        const dirPart = doc.createElement("span");
        dirPart.className = "persea-agent-row__part persea-agent-row__part--dir";
        dirPart.textContent = pastDirTail;
        dirPart.title = `Launch dir: ${record.launchCwd}`;
        parts.push(dirPart);
      }
    }
    line2.replaceChildren(...parts);

    insertBtn.hidden = !callbacks.onInsertRef;
    if (callbacks.onInsertRef) {
      const place = callbacks.getInsertTarget?.()?.place ?? "Composer";
      if (next.canInsertRef) {
        insertBtn.removeAttribute("aria-disabled");
        insertBtn.title = `Insert ref ${record.handle} into ${place} (Shift+Enter)`;
      } else {
        insertBtn.setAttribute("aria-disabled", "true");
        insertBtn.title = next.insertDisabledTitle ?? "Focus a live pane to insert";
      }
      insertBtn.setAttribute("aria-label", `Insert ref ${record.handle} into ${place}`);
    }
    copyBtn.title = `Copy ref ${record.handle}`;
    copyBtn.setAttribute("aria-label", `Copy ref ${record.handle}`);
    if (editBtn) {
      editBtn.setAttribute("aria-expanded", String(Boolean(next.editing)));
      if (next.editFormId) editBtn.setAttribute("aria-controls", next.editFormId);
      else editBtn.removeAttribute("aria-controls");
      setEditButtonLabels(editBtn, displayTitle);
    }
  };

  update(initial);

  return Object.freeze({
    element: root,
    mainLink,
    ...(editBtn ? { editButton: editBtn } : {}),
    record: () => model.record,
    blockedMessage: () => currentBlockedMessage,
    update,
    setKeyboardActive: (active: boolean) => {
      if (active) root.dataset.keyboardActive = "true";
      else delete root.dataset.keyboardActive;
    },
    triggerInsertRef,
    triggerCopyRef,
    triggerCopyJSON,
    triggerEdit,
    flashEditSaved,
    dispose: clearTimers,
  });
}
