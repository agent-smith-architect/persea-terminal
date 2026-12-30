// Keep turns a quick shell into an ordinary session. The drawer owns the form
// and the promotion; the workspace page and the standalone terminal own the place
// where the session goes. Here is what they share: the rules of the form, the
// steps after the promotion, and the one sentence that reports them.
import type { AgentPatchResult, AgentRegistryRecord } from "./agent_registry_client";
import type { AliasErrorCode, AliasOutcome, DashboardAlias } from "./alias_client";
import { resolveDraftScope, type DashboardInventory, type DashboardSession } from "./dashboard";
import { ephemeralErrorMessage, type EphemeralPromoteOutcome, type EphemeralShellSummary } from "./quick_shell_client";
import { WorkspaceAPIError, type WorkspaceAPI, type WorkspaceRecord } from "./workspace_api";
import {
  PANE_CAP,
  addLeaf,
  extractSplitWeights,
  leaf,
  leafCount,
  leafEntries,
  sameSession,
  splitLeaf,
  type SessionSelector,
  type SplitDirection,
  type WorkspaceNode,
} from "./workspace_model";
import type { WorkspaceSaveQueueState } from "./workspace_save_queue";
import {
  WORKSPACE_STACK_MEMBER_CAP,
  readStoredWorkspaceStacks,
  reconcileWorkspaceStacks,
  totalWorkspaceMemberCount,
  workspaceHasSelector,
} from "./workspace_stacks";

const SESSION_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const CONTROL_CHARACTER_RE = /\p{Cc}/u;
// The agent registry also refuses format characters, such as the joiners inside some emoji.
const AGENT_REFUSED_CHARACTER_RE = /[\p{Cc}\p{Cf}]/u;
const ALIAS_MAX = 128;
/** The length that a realm's name pattern allows by default. A typed name may be longer. */
export const SUGGESTED_NAME_MAX = 32;
export const AGENT_NAME_MAX = 80;
export const AGENT_NOTE_MAX = 512;

// --- Destinations.

export type KeepDestination =
  | Readonly<{ kind: "here"; name: string }>
  | Readonly<{ kind: "split" }>
  | Readonly<{ kind: "workspace"; workspaceId: string; name: string }>
  | Readonly<{ kind: "none" }>;

/** Why a workspace cannot take a pane now. */
export type KeepBlock = "busy" | "saving" | "conflict" | "failed" | "unsaved" | "stack_full";

export type KeepContext = Readonly<{
  /** The open workspace, saved or scratch. */
  here?: Readonly<{ name: string; panes: number; block?: KeepBlock }>;
  /** A standalone terminal that can be split with the kept session. */
  canSplitTerminal?: boolean;
  /** Saved workspaces other than the open one. */
  workspaces: readonly Readonly<{ workspaceId: string; name: string; panes: number; block?: KeepBlock }>[];
  isNameTaken?: (realm: string, server: string, name: string) => boolean;
}>;

export type KeepOption = Readonly<{ value: string; label: string; disabled: boolean; destination: KeepDestination }>;

const BLOCK_LABELS: Readonly<Record<KeepBlock, string>> = {
  busy: "busy",
  saving: "saving",
  conflict: "changed elsewhere",
  failed: "save failed",
  unsaved: "unsaved changes",
  stack_full: `${WORKSPACE_STACK_MEMBER_CAP}-session limit`,
};

export function keepOptions(context: KeepContext): Readonly<{ options: readonly KeepOption[]; initial: string }> {
  const count = (panes: number, block?: KeepBlock): string =>
    `(${panes}/${PANE_CAP}${panes >= PANE_CAP ? ", full" : block ? `, ${BLOCK_LABELS[block]}` : ""})`;
  const options: KeepOption[] = [];
  const { here } = context;
  const hereOpen = here !== undefined && !here.block && here.panes < PANE_CAP;
  if (here) {
    options.push({
      value: "here",
      label: `This workspace \u2014 ${here.name} ${count(here.panes, here.block)}`,
      disabled: !hereOpen,
      destination: Object.freeze({ kind: "here", name: here.name }),
    });
  }
  options.push({ value: "none", label: "Permanent session only", disabled: false, destination: Object.freeze({ kind: "none" }) });
  if (context.canSplitTerminal) {
    options.push({ value: "split", label: "Split with this terminal", disabled: false, destination: Object.freeze({ kind: "split" }) });
  }
  for (const { workspaceId, name, panes, block } of context.workspaces) {
    options.push({
      value: `ws:${workspaceId}`,
      label: `${name} ${count(panes, block)}`,
      disabled: panes >= PANE_CAP || block !== undefined,
      destination: Object.freeze({ kind: "workspace", workspaceId, name }),
    });
  }
  return Object.freeze({ options: Object.freeze(options), initial: hereOpen ? "here" : "none" });
}

export function sessionNameTaken(inventory: DashboardInventory, realm: string, server: string, name: string): boolean {
  return inventory.realms.some((candidate) => candidate.name === realm && candidate.servers.some((item) =>
    item.label === server && item.sessions.some((session) => session.name === name)));
}

/** `base`, or the first of `base-2`, `base-3`, … that no session has yet. */
export function freeSessionName(base: string, isTaken: (name: string) => boolean): string {
  for (let n = 1; n < 100; n += 1) {
    const suffix = n === 1 ? "" : `-${n}`;
    const candidate = `${base.slice(0, SUGGESTED_NAME_MAX - suffix.length)}${suffix}`;
    if (!isTaken(candidate)) return candidate;
  }
  return base;
}

// --- Fields.

/** The agent's name and note as the form read them, and the revision they had. */
export type KeepAgentBase = Readonly<{ handle: string; revision: string; alias: string; description: string }>;
export type KeepAgentEdit = Readonly<{ base: KeepAgentBase; patch: Readonly<{ alias?: string; description?: string }> }>;

export type KeepField = "name" | "destination" | "alias" | "agentName" | "agentNote";
export type KeepFields = Readonly<{ name: string; alias: string; agentName: string; agentNote: string }>;
export type KeepValues = Readonly<{ name: string; alias?: string; agent?: KeepAgentEdit }>;

export function keepAgentBase(record: AgentRegistryRecord): KeepAgentBase {
  return Object.freeze({
    handle: record.handle,
    revision: record.revision,
    alias: record.alias ?? "",
    description: record.description ?? "",
  });
}

/** Checks every field before anything changes. `agent` is absent while its fields are not shown. */
export function validateKeep(
  fields: KeepFields,
  agent?: KeepAgentBase,
): Readonly<{ ok: true; values: KeepValues }> | Readonly<{ ok: false; field: KeepField; message: string }> {
  const refuse = (field: KeepField, message: string) => Object.freeze({ ok: false as const, field, message });
  const line = (raw: string): string => raw.replace(/\s+/g, " ").trim();
  const name = fields.name.trim();
  if (!SESSION_NAME_RE.test(name)) return refuse("name", ephemeralErrorMessage("invalid_name", "promote"));
  const alias = fields.alias.trim();
  if ([...alias].length > ALIAS_MAX || CONTROL_CHARACTER_RE.test(alias)) {
    return refuse("alias", `Use up to ${ALIAS_MAX} characters for the tmux session alias, without control characters.`);
  }
  const patch: { alias?: string; description?: string } = {};
  if (agent) {
    const agentName = line(fields.agentName);
    if ([...agentName].length > AGENT_NAME_MAX || AGENT_REFUSED_CHARACTER_RE.test(agentName)) {
      return refuse("agentName", `Use up to ${AGENT_NAME_MAX} characters for the agent name, without joined emoji or invisible characters.`);
    }
    const agentNote = line(fields.agentNote);
    if ([...agentNote].length > AGENT_NOTE_MAX || AGENT_REFUSED_CHARACTER_RE.test(agentNote)) {
      return refuse("agentNote", `Use up to ${AGENT_NOTE_MAX} characters for the agent description, without joined emoji or invisible characters.`);
    }
    if (agentName !== line(agent.alias)) patch.alias = agentName;
    if (agentNote !== line(agent.description)) patch.description = agentNote;
  }
  return Object.freeze({
    ok: true,
    values: Object.freeze({
      name,
      ...(alias ? { alias } : {}),
      ...(agent && Object.keys(patch).length > 0 ? { agent: Object.freeze({ base: agent, patch: Object.freeze(patch) }) } : {}),
    }),
  });
}

// --- The promotion, which is the commit point.

export type KeptSession = Readonly<{ realm: string; server: string; name: string; sessionId: string; draftScope: string }>;
export type KeepPromotion = Readonly<{ ok: true; session: KeptSession }> | Readonly<{ ok: false; code: string }>;

// After these the session may have been kept all the same. Any other refusal is final.
const UNSETTLED_CODES: ReadonlySet<string> = new Set([
  "not_ephemeral", "promote_failed", "broker_unavailable", "server_unavailable", "request_failed", "no_answer", "unconfirmed",
]);

export function isKeepSettled(promotion: KeepPromotion): boolean {
  return promotion.ok || !UNSETTLED_CODES.has(promotion.code);
}

/**
 * Promotes `shell` once. When the answer is lost, or says that the shell is not a
 * quick shell any more, the session list decides: a session with the same identity
 * was kept, under the name that it has there.
 *
 * `retry`: the attempt before this one was not settled. The list is then read first,
 * because the server checks for a free place before it checks the identity, so it
 * could refuse a session that has been kept already with "at_capacity".
 */
export async function promoteOrRecover(
  shell: Pick<EphemeralShellSummary, "realm" | "server" | "name" | "draftScope">,
  promote: () => Promise<EphemeralPromoteOutcome>,
  readInventory: () => Promise<DashboardInventory>,
  retry = false,
): Promise<KeepPromotion> {
  const refused = (code: string): KeepPromotion => Object.freeze({ ok: false, code });
  const kept = ({ realm, server, name, sessionId, draftScope }: KeptSession): KeepPromotion =>
    Object.freeze({ ok: true, session: Object.freeze({ realm, server, name, sessionId, draftScope }) });
  /** Resolves to undefined when the list shows that the session was not kept. */
  const lookUp = async (code?: string): Promise<KeepPromotion | undefined> => {
    let inventory: DashboardInventory;
    try { inventory = await readInventory(); } catch { return refused("unconfirmed"); }
    const found = resolveDraftScope(inventory, shell.draftScope);
    if (found.kind === "found") {
      // A server that no longer offers quick shells lists them as sessions too,
      // still under the name that the broker gave them.
      return code === "not_ephemeral" || found.session.name !== shell.name ? kept(found.session) : undefined;
    }
    const realm = inventory.realms.find((candidate) => candidate.name === shell.realm);
    const server = realm?.servers.find((candidate) => candidate.label === shell.server);
    return realm && !realm.error && server?.status === "ok" ? undefined : refused("unconfirmed");
  };
  if (retry) {
    const settled = await lookUp();
    if (settled) return settled;
  }
  let code = "no_answer";
  try {
    const outcome = await promote();
    if (outcome.kind === "promoted") return kept(outcome);
    // The attempt before a retry can still have come first, whatever this refusal says.
    if (!retry && !UNSETTLED_CODES.has(outcome.code)) return refused(outcome.code);
    code = outcome.code;
  } catch { /* The answer was lost. The promotion may not have been. */ }
  return await lookUp(code) ?? refused(code);
}

export function keepPromotionMessage(code: string): string {
  if (code === "no_answer") return "Could not keep session. Try again.";
  if (code === "unconfirmed") return "The server did not answer, so the session may be kept already. Try again to check.";
  return ephemeralErrorMessage(code, "promote");
}

// --- The steps after it. Each runs and fails on its own.

/** What became of the destination: `done` completes "Kept as api and …", `note` is a sentence. */
export type KeepPlacement = Readonly<{ done?: string; note?: string; failed?: boolean }>;

const keepAdded = (name: string, note?: string): KeepPlacement =>
  Object.freeze({ done: `added to ${name}`, ...(note ? { note } : {}) });
const keepNotAdded = (name: string, reason: string): KeepPlacement =>
  Object.freeze({ note: `Not added to ${name}: ${reason}.`, failed: true });

const NO_ANSWER = "the server didn't answer";
const LIST_FAILED = "the session list didn't load";
const NOT_LISTED = "the session isn't listed yet";
const FULL = "it's full";
const NO_ROOM = "its layout has no room";
const duplicate = (name: string): string => `it already has a pane named ${name}`;

const BLOCK_REASONS: Readonly<Record<KeepBlock, string>> = {
  busy: "it's busy",
  saving: "it's still saving",
  conflict: "it changed elsewhere, and that must be resolved first",
  failed: "its last save failed",
  unsaved: "it has unsaved changes",
  stack_full: `it already has ${WORKSPACE_STACK_MEMBER_CAP} sessions open including stacked tabs`,
};

const ALIAS_REASONS: Readonly<Record<AliasErrorCode, string>> = {
  alias_invalid: "the server refused it",
  alias_in_use: "another session uses it",
  alias_exists: "the session already has one",
  alias_changed: "it changed elsewhere",
  alias_not_found: "it changed elsewhere",
  session_gone: "the session has ended",
  alias_unavailable: NO_ANSWER,
};

export type KeepRequest = Readonly<{
  session: KeptSession;
  destination: KeepDestination;
  alias?: string;
  agent?: KeepAgentEdit;
}>;

export type KeepPorts = Readonly<{
  /** The session list, from a read that started after the promotion. */
  inventory: () => Promise<DashboardInventory>;
  /** Puts the session beside the open pane or terminal ("here" and "split"). */
  addHere: (session: DashboardSession) => Promise<KeepPlacement>;
  workspaces?: Pick<WorkspaceAPI, "list" | "update">;
  workspaceBlock?: (workspaceId: string) => KeepBlock | undefined;
  onWorkspaceSaved?: (record: WorkspaceRecord) => void;
  saveAlias: (current: DashboardAlias | undefined, handle: string, alias: string) => Promise<AliasOutcome>;
  patchAgent: (handle: string, revision: string, patch: KeepAgentEdit["patch"]) => Promise<AgentPatchResult>;
  onAgentSaved?: (record: AgentRegistryRecord) => void;
}>;

export type KeepReport = Readonly<{
  message: string;
  /** Something is left to do, so the notice stays longer. */
  long: boolean;
}>;

async function addToWorkspace(
  session: KeptSession,
  destination: Extract<KeepDestination, { kind: "workspace" }>,
  ports: KeepPorts,
): Promise<KeepPlacement> {
  const { workspaces } = ports;
  const refused = (reason: string): KeepPlacement => keepNotAdded(destination.name, reason);
  if (!workspaces) return refused("workspaces are unavailable");
  const selector: SessionSelector = Object.freeze({ realm: session.realm, server: session.server, name: session.name });
  const read = async (): Promise<WorkspaceRecord | undefined> =>
    (await workspaces.list()).items.find((item) => item.workspaceId === destination.workspaceId);
  let record: WorkspaceRecord | undefined;
  let reason = NO_ANSWER;
  // Two updates at most. What the workspace holds after the last one decides, since
  // an update without an answer may have been saved, also after the next one was sent.
  for (let updates = 0; ; ) {
    try {
      record ??= await read().catch(read);
    } catch {
      return updates === 0
        ? refused(NO_ANSWER)
        : Object.freeze({ note: `${destination.name} may not have it: ${NO_ANSWER}.`, failed: true });
    }
    if (!record) return refused("it was deleted");
    if (leafEntries(record.tree).some((entry) => sameSession(entry.leaf.session, selector))) {
      if (updates === 0) return refused(duplicate(session.name));
      ports.onWorkspaceSaved?.(record);
      return keepAdded(record.name);
    }
    if (updates === 2) return refused(reason);
    const block = ports.workspaceBlock?.(record.workspaceId);
    if (block) return refused(BLOCK_REASONS[block]);
    if (leafCount(record.tree) >= PANE_CAP) return refused(FULL);
    const reconciledStacks = reconcileWorkspaceStacks(
      record.tree,
      readStoredWorkspaceStacks({ kind: "saved", id: record.workspaceId }),
    );
    if (workspaceHasSelector(reconciledStacks, selector)) {
      if (updates === 0) return refused(duplicate(session.name));
    }
    if (totalWorkspaceMemberCount(reconciledStacks) >= WORKSPACE_STACK_MEMBER_CAP) {
      return refused(BLOCK_REASONS.stack_full);
    }
    const tree = withPane(record.tree, selector);
    if (!tree) return refused(NO_ROOM);
    updates += 1;
    try {
      const saved = await workspaces.update(record, record.name, tree, { description: record.description ?? "", tags: record.tags ?? [] });
      ports.onWorkspaceSaved?.(saved);
      return keepAdded(saved.name);
    } catch (error) {
      const { code, current } = error instanceof WorkspaceAPIError ? error : { code: "unavailable", current: undefined };
      if (code === "not_found") return refused("it was deleted");
      if (code === "invalid") return refused("the server refused the layout");
      if (code === "capacity") return refused("the server is out of space");
      reason = code === "conflict" ? "it changed elsewhere" : code === "rate_limited" ? "the server is busy" : NO_ANSWER;
      // A conflict carries the workspace as it is now.
      record = current?.workspaceId === destination.workspaceId ? current : undefined;
    }
  }
}

function withPane(tree: WorkspaceNode, session: SessionSelector): WorkspaceNode | undefined {
  for (const direction of ["row", "column"] as const) {
    const next = addLeaf(tree, leaf(session), direction);
    if (next.ok) return next.value;
  }
  return undefined;
}

/** The open workspace, as the steps see it. */
export type KeepHere = Readonly<{
  name: string;
  /** Still the workspace that was open when Keep was pressed. */
  isOpen: () => boolean;
  tree: () => WorkspaceNode | undefined;
  /** The pane to split, if it is still there. */
  paneKey: () => string | undefined;
  block: () => KeepBlock | undefined;
  /**
   * The saved layout, when the open one has no unsaved changes. "unsaved" when it
   * has some, and "itself" when the workspace stores every change on its own.
   */
  saved: () => WorkspaceNode | "unsaved" | "itself";
  split: (paneKey: string, session: DashboardSession, direction: SplitDirection) => boolean;
  save: (tree: WorkspaceNode) => Promise<WorkspaceSaveQueueState["kind"]>;
  /** Remembers divider sizes on this device only. */
  keepSizes: (seam: string, weights: readonly number[]) => void;
}>;

/**
 * Splits a pane of the open workspace with the session. A layout without unsaved
 * changes is saved with it: the same split is made in the saved layout, so the
 * divider sizes of this device stay on this device.
 */
export async function keepHere(session: DashboardSession, here: KeepHere): Promise<KeepPlacement> {
  const refused = (reason: string): KeepPlacement => keepNotAdded(here.name, reason);
  if (!here.isOpen()) return refused("you switched workspaces");
  const tree = here.tree();
  if (!tree) return refused("it's still opening");
  const block = here.block();
  if (block) return refused(BLOCK_REASONS[block]);
  const pane = leaf({ realm: session.realm, server: session.server, name: session.name });
  const entries = leafEntries(tree);
  if (entries.some((entry) => sameSession(entry.leaf.session, pane.session))) return refused(duplicate(session.name));
  if (entries.length >= PANE_CAP) return refused(FULL);
  const { key, path } = entries.find((entry) => entry.key === here.paneKey()) ?? entries[0]!;
  const direction = (["row", "column"] as const).find((candidate) => splitLeaf(tree, path, candidate, pane, "after").ok);
  if (!direction) return refused(NO_ROOM);
  const saved = here.saved();
  if (!here.split(key, session, direction)) return refused("it's busy");
  if (saved === "itself") return keepAdded(here.name);
  const next = saved === "unsaved" ? undefined : splitLeaf(saved, path, direction, pane, "after");
  if (!next?.ok) return keepAdded(here.name, "Save layout to keep it there.");
  const savedSizes = extractSplitWeights(next.value);
  for (const [seam, weights] of extractSplitWeights(here.tree() ?? next.value)) {
    if (savedSizes.get(seam)?.join() !== weights.join()) here.keepSizes(seam, weights);
  }
  switch (await here.save(next.value)) {
    case "conflict": return keepAdded(here.name, `The layout isn't saved: ${here.name} changed elsewhere. Resolve that to keep it there.`);
    case "failed": return keepAdded(here.name, "The layout isn't saved: the server refused it.");
    case "saved": return keepAdded(here.name);
    default: return keepAdded(here.name, "The layout isn't saved yet: the server didn't answer.");
  }
}

async function placeSession({ session, destination }: KeepRequest, ports: KeepPorts): Promise<KeepPlacement> {
  if (destination.kind === "none") return Object.freeze({});
  if (destination.kind === "workspace") return addToWorkspace(session, destination, ports);
  const refused = (reason: string): KeepPlacement => destination.kind === "here"
    ? keepNotAdded(destination.name, reason)
    : Object.freeze({ note: `Not split: ${reason}.`, failed: true });
  let inventory: DashboardInventory;
  try { inventory = await ports.inventory(); } catch { return refused(LIST_FAILED); }
  const found = resolveDraftScope(inventory, session.draftScope);
  if (found.kind !== "found") return refused(NOT_LISTED);
  try { return await ports.addHere(found.session); } catch { return refused("something went wrong"); }
}

/** Resolves to the reason why the alias is not set, if it is not. */
async function setAlias({ session, alias }: KeepRequest, ports: KeepPorts): Promise<string | undefined> {
  if (!alias) return undefined;
  let inventory: DashboardInventory;
  try { inventory = await ports.inventory(); } catch { return LIST_FAILED; }
  const found = resolveDraftScope(inventory, session.draftScope);
  if (found.kind !== "found") return NOT_LISTED;
  const current = found.session.aliases[0];
  if (current?.displayAlias === alias) return undefined;
  try {
    const outcome = await ports.saveAlias(current, found.session.handles.alias, alias);
    return outcome.ok ? undefined : ALIAS_REASONS[outcome.code];
  } catch { return NO_ANSWER; }
}

/** Resolves to the reason why the agent's name and note are not saved, if they are not. */
async function saveAgent({ agent }: KeepRequest, ports: KeepPorts): Promise<string | undefined> {
  if (!agent) return undefined;
  const { base, patch } = agent;
  try {
    let result = await ports.patchAgent(base.handle, base.revision, patch);
    if (!result.ok && result.kind === "conflict") {
      // The refusal carries the agent as it is now. The revision also moves for
      // reasons other than an edit; only an edit must not be written over.
      const now = keepAgentBase(result.record);
      if (now.alias !== base.alias || now.description !== base.description) return "they were edited elsewhere";
      result = await ports.patchAgent(base.handle, now.revision, patch);
    }
    if (result.ok) {
      ports.onAgentSaved?.(result.record);
      return undefined;
    }
    if (result.kind === "conflict") return "they were edited elsewhere";
    if (result.kind === "not_found") return "the agent is no longer listed";
    return result.kind === "validation" ? "the server refused them" : NO_ANSWER;
  } catch { return NO_ANSWER; }
}

export function describeKeep(name: string, placement: KeepPlacement, aliasProblem?: string, agentProblem?: string): KeepReport {
  const notes = [
    ...(placement.note ? [placement.note] : []),
    ...(aliasProblem ? [`Alias not set: ${aliasProblem}.`] : []),
    ...(agentProblem ? [`Agent details not saved: ${agentProblem}.`] : []),
  ];
  if (placement.failed || aliasProblem || agentProblem) notes.push("Finish from the Dashboard.");
  const kept = `Kept as ${name}${placement.done ? ` and ${placement.done}` : ""}`;
  return Object.freeze({ message: notes.length > 0 ? `${kept}. ${notes.join(" ")}` : kept, long: notes.length > 0 });
}

/** Runs what was asked for besides the promotion. Never rejects, and never undoes the promotion. */
export async function finishKeep(request: KeepRequest, ports: KeepPorts): Promise<KeepReport> {
  const alias = setAlias(request, ports);
  const agent = saveAgent(request, ports);
  // The split opens a new page from the session list, which should have the alias.
  const placement = request.destination.kind === "split"
    ? alias.then(() => placeSession(request, ports))
    : placeSession(request, ports);
  return describeKeep(request.session.name, await placement, await alias, await agent);
}
