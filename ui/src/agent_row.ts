import {
  agentProviderDescriptor,
  agentRoleLabel,
  buildAgentDescriptorJSON,
  formatAgentHandoffBlock,
  formatAgentTooltip,
  presentAgentState,
  shortAgentID,
} from "./agent_catalog";
import { compactDirectoryTail, compactRelativeAge, type AgentGroupableItem, type AgentWorkspaceGroup } from "./agent_groups";
import { copyTextDeviceLocal, isApplePlatform } from "./terminal_links_ui";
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

export type AgentRowCallbacks = Readonly<{
  onActivate: (session: DashboardSession, event: MouseEvent) => void;
  onInsertRef?: (text: string, session: DashboardSession) => boolean;
  onAnnounce?: (message: string) => void;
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
  state: "idle" | "ok" | "err",
  doc: Document,
): void {
  if (state === "ok") {
    btn.dataset.feedback = "ok";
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

  const clearTimers = (): void => {
    if (insertTimer !== undefined) { clearTimeout(insertTimer); insertTimer = undefined; }
    if (copyTimer !== undefined) { clearTimeout(copyTimer); copyTimer = undefined; }
  };

  const flashButton = (btn: HTMLButtonElement, kind: "insert" | "copy", ok: boolean, message: string): void => {
    if (kind === "insert") {
      if (insertTimer !== undefined) clearTimeout(insertTimer);
      setFeedbackIcon(btn, "insert", ok ? "ok" : "err", doc);
      insertTimer = setTimeout(() => {
        insertTimer = undefined;
        setFeedbackIcon(btn, "insert", "idle", doc);
      }, 1200);
    } else {
      if (copyTimer !== undefined) clearTimeout(copyTimer);
      setFeedbackIcon(btn, "copy", ok ? "ok" : "err", doc);
      copyTimer = setTimeout(() => {
        copyTimer = undefined;
        setFeedbackIcon(btn, "copy", "idle", doc);
      }, 1200);
    }
    callbacks.onAnnounce?.(message);
  };

  const triggerInsertRef = (): void => {
    if (!callbacks.onInsertRef || !model.canInsertRef) {
      flashButton(insertBtn, "insert", false, model.insertDisabledTitle ?? "Focus a live pane to insert");
      return;
    }
    const text = formatAgentHandoffBlock(model.session, model.workspaceNames);
    const ok = callbacks.onInsertRef(text, model.session);
    flashButton(insertBtn, "insert", ok, ok ? "Inserted reference into Composer" : (model.insertDisabledTitle ?? "Could not insert reference"));
  };

  const triggerCopyRef = (): void => {
    const text = formatAgentHandoffBlock(model.session, model.workspaceNames);
    void copyTextDeviceLocal(text).then((ok) => {
      flashButton(copyBtn, "copy", ok, ok ? "Copied agent reference" : "Copy failed");
    });
  };

  const triggerCopyJSON = (): void => {
    const text = buildAgentDescriptorJSON(model.session, model.workspaceNames);
    void copyTextDeviceLocal(text).then((ok) => {
      flashButton(copyBtn, "copy", ok, ok ? "Copied agent JSON descriptor" : "Copy failed");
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
    const primaryName = session.aliases[0]?.displayAlias ?? session.name;
    const showTmux = Boolean(session.aliases[0]?.displayAlias && session.aliases[0].displayAlias !== session.name);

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
    tmuxEl.textContent = showTmux ? session.name : "";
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

    // Priority-ordered line 2 parts (single ellipsized line).
    const parts: HTMLElement[] = [];
    if (stateInfo) {
      parts.push(makePart(stateInfo.label, "persea-agent-row__state", stateInfo.tone));
    }
    const age = compactRelativeAge(session.outputActivity ?? agent?.reportedAt, nowMs);
    if (age) parts.push(makePart(age));
    if (session.protected) parts.push(makePart("Protected"));
    else if (session.humanPaused) parts.push(makePart("Paused"));
    if (agent?.title) parts.push(makePart(agent.title));
    const dirTail = compactDirectoryTail(agent?.launchCwd || session.panePath, 2);
    if (dirTail) parts.push(makePart(dirTail));
    if (agent?.id) parts.push(makePart(shortAgentID(agent.id, 10), "persea-agent-row__id"));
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
export function agentShortcutHint(includeEsc = true): string {
  const mod = isApplePlatform() ? "\u2318" : "Ctrl ";
  const modShift = isApplePlatform() ? "\u2318\u21e7" : "Ctrl\u21e7";
  const base = `\u21b5 Go \u00b7 \u21e7\u21b5 Insert ref \u00b7 ${mod}C Copy ref \u00b7 ${modShift}C Copy JSON`;
  return includeEsc ? `${base} \u00b7 Esc` : base;
}
