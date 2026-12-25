import {
  agentDisplayTitle,
  agentProviderDescriptor,
  agentRoleLabel,
  formatAgentTime,
  isAgentPathCopyable,
  isForkSupportedProvider,
  pathsDiffer,
  presentAgentState,
  shortAgentID,
  type AgentLineageKind,
} from "./agent_catalog";
import { compactDirectoryTail } from "./agent_groups";
import type { AgentRegistryRecord } from "./agent_registry_client";
import { copyTextDeviceLocal } from "./terminal_links_ui";
import {
  chevronDownIcon,
  continuationIcon,
  copyIcon,
  forkIcon,
  insertIcon,
  moreDotsIcon,
  spawnIcon,
} from "./workspace_icons";

export type LineageRailKind = "blank" | "pipe" | "tee" | "elbow" | "more";

export type LineageTreeNode = Readonly<{
  key: string;
  record?: AgentRegistryRecord;
  externalParentId?: string;
  missingParentHandle?: string;
  missingParentLabel?: string;
  externalProviderKind?: string;
  edgeKind?: AgentLineageKind;
  depth: number;
  rails: readonly LineageRailKind[];
  hasChildren: boolean;
  childCount: number;
  collapsed: boolean;
  contextOnly: boolean;
  parentCwd?: string;
}>;

export type LineageForestResult = Readonly<{
  nodes: readonly LineageTreeNode[];
  treeCount: number;
  chainRecordCount: number;
  hiddenEphemeralCount: number;
}>;

const MAX_VISIBLE_RAILS = 6;

function lineageEdgeIcon(kind: AgentLineageKind | undefined, doc: Document): SVGSVGElement {
  if (kind === "spawn") return spawnIcon("lineage-edge__icon", doc);
  if (kind === "continuation") return continuationIcon("lineage-edge__icon", doc);
  return forkIcon("lineage-edge__icon", doc);
}

function lineageEdgeLabel(kind: AgentLineageKind | undefined): string {
  if (kind === "spawn") return "spawn";
  if (kind === "continuation") return "continued";
  return "fork";
}

function computeDisplayRails(raw: readonly LineageRailKind[]): readonly LineageRailKind[] {
  if (raw.length <= MAX_VISIBLE_RAILS) return raw;
  return ["more", ...raw.slice(raw.length - (MAX_VISIBLE_RAILS - 1))];
}

/**
 * Returns every ancestor node key (registered handle, missing-parent key, or
 * external parent key) above `targetHandle` in cycle-safe order so jumping to
 * a node can persistently uncollapse its ancestors.
 */
export function lineageAncestorKeys(
  records: readonly AgentRegistryRecord[],
  targetHandle: string,
): readonly string[] {
  const byHandle = new Map<string, AgentRegistryRecord>();
  for (const r of records) byHandle.set(r.handle, r);
  const out: string[] = [];
  const seen = new Set<string>([targetHandle]);
  let cur: string | undefined = targetHandle;
  while (cur) {
    const rec = byHandle.get(cur);
    const ln = rec?.lineage;
    if (!ln) break;
    if (ln.parentHandle && ln.parentHandle !== cur) {
      if (byHandle.has(ln.parentHandle)) {
        if (seen.has(ln.parentHandle)) break;
        seen.add(ln.parentHandle);
        out.push(ln.parentHandle);
        cur = ln.parentHandle;
        continue;
      }
      out.push(`missing:${ln.parentHandle}`);
      break;
    }
    if (ln.parentAgentId && rec) {
      out.push(`ext:${rec.provider.kind}:${ln.parentAgentId}`);
    }
    break;
  }
  return out;
}

/**
 * Builds a deterministic, cycle-safe pre-order outline forest from lineage
 * records (pure function, easy to unit-test).
 */
export function buildLineageForest(
  records: readonly AgentRegistryRecord[],
  opts: Readonly<{
    collapsedHandles?: ReadonlySet<string>;
    expandedHandles?: ReadonlySet<string>;
    matchedHandles?: ReadonlySet<string>;
    filterActive?: boolean;
    ensureVisibleHandle?: string;
    defaultCollapsePastTrees?: boolean;
    hideEndedNoiseEphemeral?: boolean;
  }> = {},
): LineageForestResult {
  const byHandle = new Map<string, AgentRegistryRecord>();
  for (const r of records) byHandle.set(r.handle, r);

  const childrenByKey = new Map<string, string[]>();
  const parentOfKey = new Map<string, string>();
  const externalParents = new Map<string, Readonly<{ id?: string; handle?: string; label?: string; providerKind: string }>>();

  for (const r of records) {
    const ln = r.lineage;
    if (!ln) continue;
    if (ln.parentHandle && byHandle.has(ln.parentHandle) && ln.parentHandle !== r.handle) {
      parentOfKey.set(r.handle, ln.parentHandle);
      const list = childrenByKey.get(ln.parentHandle) ?? [];
      list.push(r.handle);
      childrenByKey.set(ln.parentHandle, list);
    } else if (ln.parentHandle && ln.parentHandle !== r.handle) {
      const missKey = `missing:${ln.parentHandle}`;
      if (!externalParents.has(missKey)) {
        externalParents.set(missKey, Object.freeze({
          handle: ln.parentHandle,
          ...(ln.parent?.label ? { label: ln.parent.label } : ln.parentLabel ? { label: ln.parentLabel } : {}),
          providerKind: ln.parent?.provider.kind ?? r.provider.kind,
        }));
      }
      parentOfKey.set(r.handle, missKey);
      const list = childrenByKey.get(missKey) ?? [];
      list.push(r.handle);
      childrenByKey.set(missKey, list);
    } else if (ln.parentAgentId) {
      const extKey = `ext:${r.provider.kind}:${ln.parentAgentId}`;
      if (!externalParents.has(extKey)) {
        externalParents.set(extKey, Object.freeze({ id: ln.parentAgentId, providerKind: r.provider.kind }));
      }
      parentOfKey.set(r.handle, extKey);
      const list = childrenByKey.get(extKey) ?? [];
      list.push(r.handle);
      childrenByKey.set(extKey, list);
    }
  }

  // Sort every sibling list chronologically (firstSeenAt asc, handle asc).
  for (const list of childrenByKey.values()) {
    list.sort((a, b) => {
      const ra = byHandle.get(a);
      const rb = byHandle.get(b);
      if (ra && rb && ra.firstSeenAt !== rb.firstSeenAt) return ra.firstSeenAt - rb.firstSeenAt;
      return a.localeCompare(b);
    });
  }

  // Collect roots: external parent placeholders + registered records with no parent in forest that have children.
  const roots: string[] = [];
  for (const extKey of externalParents.keys()) roots.push(extKey);
  for (const r of records) {
    if (!parentOfKey.has(r.handle) && (childrenByKey.get(r.handle)?.length ?? 0) > 0) {
      roots.push(r.handle);
    }
  }
  // Cycle-breaker safety: if corrupted data forms a closed parent cycle with no
  // rootless ancestor, deterministically pick the earliest node in each unvisited cycle.
  const reachable = new Set<string>();
  const markReachable = (k: string): void => {
    if (reachable.has(k)) return;
    reachable.add(k);
    for (const ch of childrenByKey.get(k) ?? []) markReachable(ch);
  };
  for (const rk of roots) markReachable(rk);
  const cycleCandidates = records
    .filter((r) => parentOfKey.has(r.handle) && !reachable.has(r.handle))
    .sort((a, b) => (a.firstSeenAt !== b.firstSeenAt ? a.firstSeenAt - b.firstSeenAt : a.handle.localeCompare(b.handle)));
  for (const cand of cycleCandidates) {
    if (reachable.has(cand.handle)) continue;
    roots.push(cand.handle);
    markReachable(cand.handle);
  }

  // Hide ended ephemeral-only leaf agents that have no alias, no description,
  // and no children unless explicitly expanded, targeted, or searched.
  const searchActive = opts.filterActive ?? Boolean(opts.matchedHandles);
  const hiddenNoiseKeys = new Set<string>();
  if (opts.hideEndedNoiseEphemeral && !searchActive) {
    for (const r of records) {
      if (r.status === "live") continue;
      if (r.handle === opts.ensureVisibleHandle) continue;
      if (r.alias || r.description) continue;
      if ((childrenByKey.get(r.handle)?.length ?? 0) > 0) continue;
      const allTermsEphemeral = r.terminals.length > 0 && r.terminals.every((t) => t.ephemeral === true);
      if (allTermsEphemeral) hiddenNoiseKeys.add(r.handle);
    }
  }

  // Filter visibility: if matchedHandles is provided, keep nodes matching or having a matching descendant.
  const visibleKeys = new Set<string>();
  const computeSubtreeStats = (rootKey: string): { hasLive: boolean; latest: number; size: number; anyMatch: boolean } => {
    let hasLive = false;
    let latest = 0;
    let size = 0;
    const seen = new Set<string>();
    const dfs = (k: string): boolean => {
      if (seen.has(k) || hiddenNoiseKeys.has(k)) return false;
      seen.add(k);
      size += 1;
      const rec = byHandle.get(k);
      if (rec) {
        if (rec.status === "live") hasLive = true;
        if (rec.lastActiveAt > latest) latest = rec.lastActiveAt;
      }
      let match = !opts.matchedHandles || (rec !== undefined && opts.matchedHandles.has(rec.handle));
      for (const ch of childrenByKey.get(k) ?? []) {
        if (dfs(ch)) match = true;
      }
      if (match) visibleKeys.add(k);
      return match;
    };
    const anyMatch = dfs(rootKey);
    return { hasLive, latest, size, anyMatch };
  };

  const rootStats = new Map<string, { hasLive: boolean; latest: number; size: number; anyMatch: boolean }>();
  const activeRoots: string[] = [];
  for (const rk of roots) {
    const st = computeSubtreeStats(rk);
    rootStats.set(rk, st);
    // Drop placeholder/root chains that became childless after noise pruning.
    const visibleChildCount = (childrenByKey.get(rk) ?? []).filter((ch) => visibleKeys.has(ch)).length;
    if (st.anyMatch && (visibleChildCount > 0 || (byHandle.has(rk) && opts.matchedHandles?.has(rk)))) {
      activeRoots.push(rk);
    }
  }

  activeRoots.sort((a, b) => {
    const sa = rootStats.get(a)!;
    const sb = rootStats.get(b)!;
    if (sa.hasLive !== sb.hasLive) return sa.hasLive ? -1 : 1;
    if (sa.latest !== sb.latest) return sb.latest - sa.latest;
    return a.localeCompare(b);
  });

  // If a specific node was jumped to (e.g. "View lineage (parent X)"), ensure
  // every ancestor along its path is expanded even if previously collapsed.
  const forcedExpandedKeys = new Set<string>();
  if (opts.ensureVisibleHandle) {
    let cur: string | undefined = opts.ensureVisibleHandle;
    const seenAnc = new Set<string>();
    while (cur && !seenAnc.has(cur)) {
      seenAnc.add(cur);
      const parent = parentOfKey.get(cur);
      if (parent) forcedExpandedKeys.add(parent);
      cur = parent;
    }
  }

  const nodes: LineageTreeNode[] = [];
  const emittedRecords = new Set<string>();

  for (const rootKey of activeRoots) {
    const stats = rootStats.get(rootKey)!;
    const defaultCollapseDepth = (opts.defaultCollapsePastTrees && !stats.hasLive)
      ? 0
      : (stats.size > 20 ? 2 : 999);
    const visited = new Set<string>();

    const walk = (
      key: string,
      depth: number,
      ancestorHasMore: readonly boolean[],
      isLastSibling: boolean,
      parentCwd?: string,
    ): void => {
      if (visited.has(key) || !visibleKeys.has(key)) return;
      visited.add(key);

      const rec = byHandle.get(key);
      const ext = externalParents.get(key);
      if (rec) emittedRecords.add(rec.handle);

      const visibleKids = (childrenByKey.get(key) ?? []).filter((ch) => visibleKeys.has(ch) && !visited.has(ch));
      const hasChildren = visibleKids.length > 0;
      const countDescendants = (startKey: string): number => {
        const seen = new Set<string>(visited);
        let count = 0;
        const step = (k: string): void => {
          for (const ch of childrenByKey.get(k) ?? []) {
            if (!visibleKeys.has(ch) || seen.has(ch)) continue;
            seen.add(ch);
            count += 1;
            step(ch);
          }
        };
        step(startKey);
        return count;
      };
      const descendantCount = hasChildren ? countDescendants(key) : 0;
      // When filtering/searching (searchActive), always auto-expand ancestors
      // that lead to matching descendants so search hits are never hidden
      // inside previously collapsed parent nodes.
      const collapsed = hasChildren && !searchActive && !forcedExpandedKeys.has(key) && (
        opts.collapsedHandles?.has(key)
          ? true
          : opts.expandedHandles?.has(key)
            ? false
            : depth >= defaultCollapseDepth
      );

      const rawRails: LineageRailKind[] = [];
      for (let i = 0; i < ancestorHasMore.length; i += 1) {
        rawRails.push(ancestorHasMore[i] ? "pipe" : "blank");
      }
      if (depth > 0) {
        rawRails.push(isLastSibling ? "elbow" : "tee");
      }
      const contextOnly = Boolean(opts.matchedHandles && rec && !opts.matchedHandles.has(rec.handle));

      nodes.push(Object.freeze({
        key,
        ...(rec ? { record: rec } : {}),
        ...(ext?.id ? { externalParentId: ext.id } : {}),
        ...(ext?.handle ? { missingParentHandle: ext.handle } : {}),
        ...(ext?.label ? { missingParentLabel: ext.label } : {}),
        ...(ext ? { externalProviderKind: ext.providerKind } : {}),
        ...(rec?.lineage?.kind && depth > 0 ? { edgeKind: rec.lineage.kind } : {}),
        depth,
        rails: Object.freeze(computeDisplayRails(rawRails)),
        hasChildren,
        childCount: descendantCount,
        collapsed,
        contextOnly,
        ...(parentCwd ? { parentCwd } : {}),
      }));

      if (!collapsed) {
        const nextParentCwd = rec?.launchCwd || parentCwd;
        const nextAncestors = depth === 0 ? [] : [...ancestorHasMore, !isLastSibling];
        for (let i = 0; i < visibleKids.length; i += 1) {
          walk(visibleKids[i]!, depth + 1, nextAncestors, i === visibleKids.length - 1, nextParentCwd);
        }
      }
    };
    walk(rootKey, 0, [], true, undefined);
  }

  return Object.freeze({
    nodes: Object.freeze(nodes),
    treeCount: activeRoots.length,
    chainRecordCount: emittedRecords.size,
    hiddenEphemeralCount: hiddenNoiseKeys.size,
  });
}

export type LineageViewCallbacks = Readonly<{
  onToggleCollapse: (key: string) => void;
  onActivateRecord: (record: AgentRegistryRecord, event: MouseEvent) => void;
  onViewDetails?: (record: AgentRegistryRecord) => void;
  onEditRecord?: (record: AgentRegistryRecord, trigger: HTMLButtonElement) => void;
  onForkRecord?: (record: AgentRegistryRecord, trigger: HTMLButtonElement) => void;
  onKeepEphemeral?: (record: AgentRegistryRecord, trigger: HTMLButtonElement) => void;
  onFilterSameFolder?: (folderPath: string) => void;
  onCopyRef?: (record: AgentRegistryRecord, btn: HTMLButtonElement) => void;
  onInsertRef?: (record: AgentRegistryRecord, btn: HTMLButtonElement) => void;
  onToggleShowEndedEphemeral?: () => void;
  onShowList: () => void;
  onRetry?: () => void;
  onAnnounce?: (message: string) => void;
}>;

export function renderLineageForestDOM(
  forest: LineageForestResult,
  opts: Readonly<{
    standaloneCount: number;
    hasFilter: boolean;
    loading?: boolean;
    error?: string;
    nowMs?: number;
    canInsertRef?: boolean;
    highlightHandle?: string;
    showingEndedEphemeral?: boolean;
    doc?: Document;
  }>,
  callbacks: LineageViewCallbacks,
): HTMLElement {
  const doc = opts.doc ?? document;
  const nowMs = opts.nowMs ?? Date.now();
  const wrapper = doc.createElement("div");
  wrapper.className = "agent-lineage-wrap persea-agent-surface";

  if (forest.nodes.length === 0) {
    const empty = doc.createElement("div");
    empty.className = "dashboard-empty agent-lineage__empty";
    const heading = doc.createElement("strong");
    const p = doc.createElement("p");
    p.className = "dashboard-empty__text";
    if (opts.loading) {
      heading.textContent = "Loading lineage\u2026";
      p.textContent = "Fetching fork and spawn relationships across live and past agent sessions.";
      empty.append(heading, p);
      wrapper.append(empty);
      return wrapper;
    }
    if (opts.error) {
      heading.textContent = "Couldn't load lineage.";
      p.textContent = opts.error;
      const actions = doc.createElement("div");
      actions.className = "agent-lineage__empty-actions";
      if (callbacks.onRetry) {
        const retryBtn = doc.createElement("button");
        retryBtn.type = "button";
        retryBtn.textContent = "Retry";
        retryBtn.addEventListener("click", () => callbacks.onRetry?.());
        actions.append(retryBtn);
      }
      const listBtn = doc.createElement("button");
      listBtn.type = "button";
      listBtn.textContent = "Show List";
      listBtn.addEventListener("click", () => callbacks.onShowList());
      actions.append(listBtn);
      empty.append(heading, p, actions);
      wrapper.append(empty);
      return wrapper;
    }
    heading.textContent = opts.hasFilter ? "No matching fork chains." : "No forks yet.";
    p.textContent = opts.hasFilter
      ? "Clear the filter or switch back to List view to see all agents."
      : "Forks appear here automatically for Codex and Claude Code when hooks are installed, or when a hook passes --parent-id. To link one by hand, open Edit on an agent and set Fork of.";
    const btn = doc.createElement("button");
    btn.type = "button";
    btn.textContent = "Show List";
    btn.addEventListener("click", () => callbacks.onShowList());
    empty.append(heading, p, btn);
    wrapper.append(empty);
    return wrapper;
  }

  const ul = doc.createElement("ul");
  ul.className = "agent-lineage";
  ul.setAttribute("aria-label", "Agent lineage");

  for (let i = 0; i < forest.nodes.length; i += 1) {
    const node = forest.nodes[i]!;
    const li = doc.createElement("li");
    li.className = "lineage-node";
    li.dataset.depth = String(node.depth);
    li.dataset.nodeKey = node.key;
    if (opts.highlightHandle && node.key === opts.highlightHandle) li.dataset.highlighted = "true";
    if (node.depth === 0 && i > 0) li.dataset.treeRoot = "true";
    if (node.edgeKind) li.dataset.edge = node.edgeKind;
    if (node.contextOnly) li.dataset.context = "true";
    if (node.externalParentId || node.missingParentHandle) li.dataset.placeholder = "external";
    li.setAttribute("aria-level", String(node.depth + 1));

    const railsEl = doc.createElement("span");
    railsEl.className = "lineage-rails";
    railsEl.setAttribute("aria-hidden", "true");
    for (const rk of node.rails) {
      const rSpan = doc.createElement("span");
      rSpan.className = "lineage-rail";
      rSpan.dataset.rail = rk;
      if (rk === "more") {
        rSpan.textContent = "\u22ef";
        rSpan.title = `${Math.max(1, node.depth - (MAX_VISIBLE_RAILS - 1))} more levels`;
      }
      railsEl.append(rSpan);
    }

    const toggleSlot = doc.createElement("span");
    toggleSlot.className = "lineage-toggle-slot";
    if (node.hasChildren) {
      const toggleBtn = doc.createElement("button");
      toggleBtn.type = "button";
      toggleBtn.className = "lineage-toggle";
      toggleBtn.dataset.focusSlot = "toggle";
      toggleBtn.setAttribute("aria-expanded", String(!node.collapsed));
      const labelTarget = node.record
        ? agentDisplayTitle({
          alias: node.record.alias,
          title: node.record.title,
          providerKind: node.record.provider.kind,
          launchCwd: node.record.launchCwd,
          terminalName: node.record.terminals[0]?.name,
        })
        : node.missingParentLabel || node.missingParentHandle || "unregistered parent";
      toggleBtn.setAttribute(
        "aria-label",
        `${node.collapsed ? "Expand" : "Collapse"} ${node.childCount} ${node.childCount === 1 ? "child agent" : "child agents"} of ${labelTarget}`,
      );
      toggleBtn.append(chevronDownIcon("lineage-toggle__chev", doc));
      toggleBtn.addEventListener("click", () => callbacks.onToggleCollapse(node.key));
      toggleSlot.append(toggleBtn);
    }

    // Node content row (reusing .persea-agent-row chrome with zero inline styles).
    const row = doc.createElement("div");
    if (node.externalParentId || node.missingParentHandle) {
      const provDesc = agentProviderDescriptor(node.externalProviderKind ?? "agent");
      const copyTarget = node.missingParentHandle ?? node.externalParentId!;
      row.className = "persea-agent-row persea-agent-row--external";
      const main = doc.createElement("div");
      main.className = "persea-agent-row__main";
      const mono = doc.createElement("span");
      mono.className = "persea-agent-mono persea-agent-row__mono persea-agent-mono--dashed";
      mono.dataset.agentTone = "ended";
      mono.textContent = provDesc.monogram;
      const l1 = doc.createElement("span");
      l1.className = "persea-agent-row__line1";
      const nm = doc.createElement("span");
      nm.className = "persea-agent-row__name persea-agent-row__name--muted";
      nm.textContent = node.missingParentHandle
        ? (node.missingParentLabel || "Parent not shown")
        : "Unregistered parent";
      l1.append(nm);
      const l2 = doc.createElement("span");
      l2.className = "persea-agent-row__line2";
      const p1 = doc.createElement("span");
      p1.className = "persea-agent-row__part";
      p1.textContent = provDesc.label;
      const p2 = doc.createElement("span");
      p2.className = "persea-agent-row__part persea-agent-row__id";
      p2.textContent = node.missingParentHandle ?? shortAgentID(node.externalParentId, 12);
      const p3 = doc.createElement("span");
      p3.className = "persea-agent-row__part";
      p3.textContent = node.missingParentHandle ? "filtered or outside window" : "not in history";
      l2.append(p1, p2, p3);
      main.append(mono, l1, l2);

      const acts = doc.createElement("span");
      acts.className = "persea-agent-row__actions";
      const copyIdBtn = doc.createElement("button");
      copyIdBtn.type = "button";
      copyIdBtn.className = "persea-agent-row__act";
      copyIdBtn.dataset.focusSlot = "copy";
      copyIdBtn.title = `Copy parent ${node.missingParentHandle ? "handle" : "ID"} ${copyTarget}`;
      copyIdBtn.setAttribute("aria-label", `Copy parent ${node.missingParentHandle ? "handle" : "ID"} ${copyTarget}`);
      copyIdBtn.append(copyIcon(undefined, doc));
      copyIdBtn.addEventListener("click", () => {
        void copyTextDeviceLocal(copyTarget).then((ok) => {
          callbacks.onAnnounce?.(ok ? "Copied parent reference" : "Copy blocked");
        });
      });
      acts.append(copyIdBtn);
      row.append(main, acts);
    } else if (node.record) {
      const rec = node.record;
      const isLive = rec.status === "live";
      const isUnknown = rec.status === "unknown";
      const lastTerm = rec.terminals[0];
      const title = agentDisplayTitle({
        alias: rec.alias,
        title: rec.title,
        providerKind: rec.provider.kind,
        launchCwd: rec.launchCwd,
        terminalName: lastTerm?.alias || lastTerm?.name,
      });
      const liveState = isLive
        ? presentAgentState({
          kind: rec.provider.kind,
          state: rec.live?.state ?? "unknown",
          presence: "reported",
          reportedAt: rec.lastActiveAt,
        }, nowMs)
        : undefined;
      const tone = liveState ? liveState.tone : isUnknown ? "unknown" : "ended";
      const stateLabel = liveState
        ? liveState.label
        : isUnknown
          ? "Unverified"
          : (rec.endedAt ? `Ended ${formatAgentTime(rec.endedAt, nowMs)}` : "Ended");

      row.className = isLive ? "persea-agent-row" : "persea-agent-row persea-agent-row--past";
      row.dataset.agentHandle = rec.handle;
      row.dataset.agentStatus = rec.status;
      if (!node.contextOnly && callbacks.onEditRecord) {
        row.dataset.actionCount = callbacks.onInsertRef ? "3" : "2";
      }

      const mainLink = doc.createElement("a");
      mainLink.className = "persea-agent-row__main";
      mainLink.dataset.focusSlot = "main";
      mainLink.href = `#section=agents&agent=${encodeURIComponent(rec.handle)}`;
      mainLink.addEventListener("click", (ev) => {
        if (ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey || ev.button !== 0) return;
        ev.preventDefault();
        callbacks.onActivateRecord(rec, ev);
      });

      const mono = doc.createElement("span");
      mono.className = "persea-agent-mono persea-agent-row__mono";
      mono.dataset.agentTone = tone;
      mono.textContent = rec.provider.monogram;
      mono.setAttribute("role", "img");
      mono.setAttribute("aria-label", `${rec.provider.label}, ${stateLabel}`);

      const l1 = doc.createElement("span");
      l1.className = "persea-agent-row__line1";
      const nm = doc.createElement("span");
      nm.className = isLive || lastTerm?.alive ? "persea-agent-row__name" : "persea-agent-row__name persea-agent-row__name--muted";
      nm.textContent = title;
      l1.append(nm);
      if (lastTerm?.name && lastTerm.name !== title) {
        const tm = doc.createElement("span");
        tm.className = "persea-agent-row__tmux";
        tm.textContent = lastTerm.name;
        l1.append(tm);
      }
      const roleText = agentRoleLabel(rec.role);
      const isLiveEphemeral = Boolean(isLive && rec.live?.ephemeral);
      if (isLiveEphemeral) {
        const ephemPill = doc.createElement("span");
        ephemPill.className = "persea-pill";
        ephemPill.textContent = "Quick shell";
        l1.append(ephemPill);
      }
      if (roleText && roleText !== "Quick shell") {
        const pill = doc.createElement("span");
        pill.className = "persea-pill";
        pill.textContent = roleText;
        l1.append(pill);
      }
      if (node.collapsed && node.childCount > 0) {
        const collapsedPill = doc.createElement("span");
        collapsedPill.className = "persea-pill";
        collapsedPill.textContent = `+${node.childCount}`;
        l1.append(collapsedPill);
      }

      const l2 = doc.createElement("span");
      l2.className = "persea-agent-row__line2";
      const stPart = doc.createElement("span");
      stPart.className = "persea-agent-row__part persea-agent-row__state";
      stPart.dataset.agentTone = tone;
      stPart.textContent = stateLabel;
      l2.append(stPart);
      if (isLive && rec.lastActiveAt) {
        const agePart = doc.createElement("span");
        agePart.className = "persea-agent-row__part";
        agePart.textContent = formatAgentTime(rec.lastActiveAt, nowMs);
        l2.append(agePart);
      }
      if (node.depth > 0) {
        const edgePart = doc.createElement("span");
        edgePart.className = "persea-agent-row__part lineage-edge";
        const edgeLabel = doc.createElement("span");
        edgeLabel.className = "lineage-edge__label";
        edgeLabel.textContent = lineageEdgeLabel(node.edgeKind);
        edgePart.append(lineageEdgeIcon(node.edgeKind, doc), edgeLabel);
        edgePart.title = lineageEdgeLabel(node.edgeKind);
        l2.append(edgePart);
      }
      if (rec.lastWorkspace) {
        const wsPart = doc.createElement("span");
        wsPart.className = "persea-agent-row__part persea-agent-row__workspace";
        const wsText = rec.lastWorkspace.deleted ? `was: ${rec.lastWorkspace.name}` : rec.lastWorkspace.name;
        wsPart.textContent = wsText;
        wsPart.title = rec.lastWorkspace.deleted ? `Deleted workspace: ${rec.lastWorkspace.name}` : `Last seen in ${rec.lastWorkspace.name}`;
        l2.append(wsPart);
      }
      const idPart = doc.createElement("span");
      idPart.className = "persea-agent-row__part persea-agent-row__id";
      idPart.textContent = rec.handle;
      l2.append(idPart);

      const nodeLaunchDir = rec.launchCwd?.trim() || "";
      const nodeLiveDir = (isLive ? rec.live?.panePath?.trim() : "") || "";
      const showNodeCwd = Boolean(
        nodeLaunchDir && (node.depth === 0 || !node.parentCwd || pathsDiffer(nodeLaunchDir, node.parentCwd)),
      );
      const showOnlyLiveDir = Boolean(!nodeLaunchDir && nodeLiveDir);
      if (showNodeCwd || showOnlyLiveDir) {
        const displayDir = showNodeCwd ? nodeLaunchDir : nodeLiveDir;
        const drifted = pathsDiffer(nodeLaunchDir, nodeLiveDir);
        const tail = compactDirectoryTail(displayDir, 2);
        if (tail) {
          const dirPart = doc.createElement("span");
          dirPart.className = drifted
            ? "persea-agent-row__part persea-agent-row__part--dir persea-agent-row__cwd-drift"
            : "persea-agent-row__part persea-agent-row__part--dir";
          dirPart.textContent = drifted ? `${tail} \u2197` : tail;
          dirPart.title = drifted
            ? `Launch dir: ${nodeLaunchDir}\nNow in: ${nodeLiveDir}`
            : showNodeCwd
              ? `Launch dir: ${nodeLaunchDir}`
              : `Now in: ${nodeLiveDir}`;
          l2.append(dirPart);
        }
      }

      mainLink.title = isLive
        ? (isLiveEphemeral ? `Open Quick Shell tab for ${title}` : `Jump to live terminal for ${title}`)
        : `Open details for ${title}`;
      mainLink.append(mono, l1, l2);
      row.append(mainLink);

      if (!node.contextOnly) {
        const acts = doc.createElement("span");
        acts.className = "persea-agent-row__actions";
        if (callbacks.onInsertRef) {
          const insBtn = doc.createElement("button");
          insBtn.type = "button";
          insBtn.className = "persea-agent-row__act";
          insBtn.dataset.refAction = "insert";
          insBtn.dataset.focusSlot = "insert";
          if (!opts.canInsertRef) insBtn.setAttribute("aria-disabled", "true");
          insBtn.title = `Insert ref ${rec.handle}`;
          insBtn.setAttribute("aria-label", `Insert ref ${rec.handle}`);
          insBtn.append(insertIcon(undefined, doc));
          insBtn.addEventListener("click", (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
            callbacks.onInsertRef?.(rec, insBtn);
          });
          acts.append(insBtn);
        }
        if (callbacks.onCopyRef) {
          const cpBtn = doc.createElement("button");
          cpBtn.type = "button";
          cpBtn.className = "persea-agent-row__act";
          cpBtn.dataset.refAction = "copy";
          cpBtn.dataset.focusSlot = "copy";
          cpBtn.title = `Copy ref ${rec.handle}`;
          cpBtn.setAttribute("aria-label", `Copy ref ${rec.handle}`);
          cpBtn.append(copyIcon(undefined, doc));
          cpBtn.addEventListener("click", (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
            callbacks.onCopyRef?.(rec, cpBtn);
          });
          acts.append(cpBtn);
        }
        // Third slot: compact ⋯ menu holding View details, Edit, Fork, Copy path, Same folder, and Keep (ephemeral).
        const moreWrap = doc.createElement("span");
        moreWrap.className = "lineage-more-wrap";
        const moreBtn = doc.createElement("button");
        moreBtn.type = "button";
        moreBtn.className = "persea-agent-row__act lineage-more-btn";
        moreBtn.dataset.refAction = "more";
        moreBtn.dataset.focusSlot = "more";
        moreBtn.title = `More actions for ${title}`;
        moreBtn.setAttribute("aria-label", `More actions for ${title}`);
        moreBtn.setAttribute("aria-haspopup", "menu");
        moreBtn.setAttribute("aria-expanded", "false");
        moreBtn.append(moreDotsIcon(undefined, doc));

        const menu = doc.createElement("div");
        menu.className = "lineage-more-menu";
        menu.setAttribute("role", "menu");
        menu.hidden = true;

        const closeMenu = (restoreFocus = false): void => {
          if (menu.hidden) return;
          menu.hidden = true;
          moreBtn.setAttribute("aria-expanded", "false");
          detachOutsideDismissIfNoneOpen();
          if (restoreFocus) moreBtn.focus({ preventScroll: true });
        };
        const addMenuItem = (label: string, onClick: () => void, titleText?: string): void => {
          const item = doc.createElement("button");
          item.type = "button";
          item.className = "lineage-more-menu__item";
          item.setAttribute("role", "menuitem");
          item.textContent = label;
          if (titleText) item.title = titleText;
          item.addEventListener("click", (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
            closeMenu(false);
            onClick();
          });
          menu.append(item);
        };

        if (callbacks.onViewDetails) {
          addMenuItem("View details", () => callbacks.onViewDetails?.(rec));
        }
        if (callbacks.onEditRecord) {
          addMenuItem("Edit\u2026", () => callbacks.onEditRecord?.(rec, moreBtn));
        }
        if (callbacks.onForkRecord && isForkSupportedProvider(rec.provider.kind) && rec.agentId) {
          addMenuItem("Fork\u2026", () => callbacks.onForkRecord?.(rec, moreBtn));
        }
        if (isLiveEphemeral && callbacks.onKeepEphemeral) {
          addMenuItem("Keep as permanent\u2026", () => callbacks.onKeepEphemeral?.(rec, moreBtn));
        }
        if (isAgentPathCopyable(nodeLaunchDir)) {
          addMenuItem(
            pathsDiffer(nodeLaunchDir, nodeLiveDir) ? "Copy launch dir" : "Copy path",
            () => {
              void copyTextDeviceLocal(nodeLaunchDir).then((ok) => {
                callbacks.onAnnounce?.(ok ? "Copied launch dir" : "Copy blocked");
              });
            },
            nodeLaunchDir,
          );
        }
        if (pathsDiffer(nodeLaunchDir, nodeLiveDir) && isAgentPathCopyable(nodeLiveDir, rec.live?.panePathLossy)) {
          addMenuItem(
            "Copy live dir",
            () => {
              void copyTextDeviceLocal(nodeLiveDir).then((ok) => {
                callbacks.onAnnounce?.(ok ? "Copied live directory" : "Copy blocked");
              });
            },
            nodeLiveDir,
          );
        }
        const filterFolder = nodeLaunchDir || nodeLiveDir;
        if (filterFolder && callbacks.onFilterSameFolder) {
          addMenuItem("Filter same folder", () => callbacks.onFilterSameFolder?.(filterFolder), filterFolder);
        }

        if (menu.childElementCount > 0) {
          moreBtn.addEventListener("click", (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
            const opening = menu.hidden;
            for (const other of wrapper.querySelectorAll<HTMLElement>(".lineage-more-menu:not([hidden])")) {
              other.hidden = true;
              other.previousElementSibling?.setAttribute("aria-expanded", "false");
            }
            if (opening) {
              delete menu.dataset.drop;
              menu.hidden = false;
              moreBtn.setAttribute("aria-expanded", "true");
              const clipEl = wrapper.closest<HTMLElement>(".ws-dashboard-overlay__sheet");
              const clipRect = clipEl?.getBoundingClientRect();
              const clipTop = clipRect ? clipRect.top : 0;
              const clipBottom = clipRect ? clipRect.bottom : (doc.defaultView?.innerHeight ?? 0);
              if (clipBottom > clipTop) {
                const menuRect = menu.getBoundingClientRect();
                const btnRect = moreBtn.getBoundingClientRect();
                if (menuRect.bottom > clipBottom - 4 && (btnRect.top - clipTop) > (clipBottom - btnRect.bottom)) {
                  menu.dataset.drop = "up";
                }
              }
              attachOutsideDismiss();
              menu.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });
            } else {
              detachOutsideDismissIfNoneOpen();
            }
          });
          menu.addEventListener("keydown", (ev) => {
            if (ev.key === "Escape") {
              ev.preventDefault();
              ev.stopPropagation();
              closeMenu(true);
              return;
            }
            const items = Array.from(menu.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]:not(:disabled)'));
            if (items.length === 0) return;
            const cur = items.indexOf(doc.activeElement as HTMLButtonElement);
            if (ev.key === "ArrowDown") {
              ev.preventDefault();
              ev.stopPropagation();
              items[(cur + 1 + items.length) % items.length]?.focus({ preventScroll: true });
            } else if (ev.key === "ArrowUp") {
              ev.preventDefault();
              ev.stopPropagation();
              items[(cur - 1 + items.length) % items.length]?.focus({ preventScroll: true });
            } else if (ev.key === "Home") {
              ev.preventDefault();
              ev.stopPropagation();
              items[0]?.focus({ preventScroll: true });
            } else if (ev.key === "End") {
              ev.preventDefault();
              ev.stopPropagation();
              items[items.length - 1]?.focus({ preventScroll: true });
            }
          });
          moreWrap.append(moreBtn, menu);
          acts.append(moreWrap);
        }
        row.append(acts);
      }
    }

    li.append(railsEl, toggleSlot, row);
    ul.append(li);
  }

  let outsidePointerListener: ((ev: Event) => void) | undefined;
  const closeAllMenus = (): void => {
    for (const openMenu of wrapper.querySelectorAll<HTMLElement>(".lineage-more-menu:not([hidden])")) {
      openMenu.hidden = true;
      openMenu.previousElementSibling?.setAttribute("aria-expanded", "false");
    }
    if (outsidePointerListener) {
      doc.removeEventListener("pointerdown", outsidePointerListener, true);
      outsidePointerListener = undefined;
    }
  };
  const detachOutsideDismissIfNoneOpen = (): void => {
    if (!outsidePointerListener) return;
    if (!wrapper.querySelector(".lineage-more-menu:not([hidden])")) {
      doc.removeEventListener("pointerdown", outsidePointerListener, true);
      outsidePointerListener = undefined;
    }
  };
  const attachOutsideDismiss = (): void => {
    if (outsidePointerListener) return;
    outsidePointerListener = (ev: Event) => {
      if (!wrapper.isConnected) {
        closeAllMenus();
        return;
      }
      const target = ev.target instanceof Element ? ev.target : null;
      if (target?.closest(".lineage-more-wrap")) return;
      closeAllMenus();
    };
    doc.addEventListener("pointerdown", outsidePointerListener, true);
  };

  wrapper.addEventListener("click", (ev) => {
    const target = ev.target instanceof Element ? ev.target : null;
    if (target?.closest(".lineage-more-wrap")) return;
    closeAllMenus();
  });

  wrapper.append(ul);

  if (opts.standaloneCount > 0 || forest.hiddenEphemeralCount > 0 || opts.showingEndedEphemeral) {
    const foot = doc.createElement("div");
    foot.className = "agent-lineage__foot";
    let added = false;
    if (opts.standaloneCount > 0) {
      const info = doc.createElement("span");
      info.textContent = `${opts.standaloneCount} standalone ${opts.standaloneCount === 1 ? "agent" : "agents"}`;
      const listBtn = doc.createElement("button");
      listBtn.type = "button";
      listBtn.className = "agent-lineage__show-list";
      listBtn.textContent = "Show in List";
      listBtn.addEventListener("click", () => callbacks.onShowList());
      foot.append(info, doc.createTextNode(" \u00b7 "), listBtn);
      added = true;
    }
    if ((forest.hiddenEphemeralCount > 0 || opts.showingEndedEphemeral) && callbacks.onToggleShowEndedEphemeral) {
      if (added) foot.append(doc.createTextNode(" \u00b7 "));
      const toggleEphem = doc.createElement("button");
      toggleEphem.type = "button";
      toggleEphem.className = "agent-lineage__show-list agent-lineage__toggle-ephem";
      toggleEphem.textContent = opts.showingEndedEphemeral
        ? "Hide ended quick-shell agents"
        : `Show ${forest.hiddenEphemeralCount} ended quick-shell ${forest.hiddenEphemeralCount === 1 ? "agent" : "agents"}`;
      toggleEphem.addEventListener("click", () => callbacks.onToggleShowEndedEphemeral?.());
      foot.append(toggleEphem);
    }
    wrapper.append(foot);
  }

  return wrapper;
}
