import type { AgentPatchResult, AgentRegistryRecord } from "../src/agent_registry_client";
import type { AliasOutcome } from "../src/alias_client";
import type { DashboardInventory, DashboardSession } from "../src/dashboard";
import type { EphemeralPromoteOutcome } from "../src/quick_shell_client";
import {
  finishKeep,
  freeSessionName,
  isKeepSettled,
  keepHere,
  keepOptions,
  keepPromotionMessage,
  promoteOrRecover,
  validateKeep,
  type KeepAgentBase,
  type KeepDestination,
  type KeepHere,
  type KeepPorts,
  type KeepRequest,
  type KeptSession,
} from "../src/quick_shell_keep";
import { WorkspaceAPIError, type WorkspaceRecord } from "../src/workspace_api";
import {
  WORKSPACE_STACK_MEMBER_CAP,
  addTabToSlot,
  reconcileWorkspaceStacks,
  resetWorkspaceStacksMemoryCacheForTests,
  writeStoredWorkspaceStacks,
} from "../src/workspace_stacks";
import { extractSplitWeights, leaf, leafEntries, sessionKey, split, splitLeaf, type WorkspaceNode } from "../src/workspace_model";

declare const process: { exitCode: number };

function equal(actual: unknown, expected: unknown, label: string): void {
  const [a, b] = [JSON.stringify(actual), JSON.stringify(expected)];
  if (a !== b) throw new Error(`${label}:\n  expected ${b}\n  got      ${a}`);
}

const REALM = "local";
const SERVER = "main";
const SCOPE = "scope-of-the-shell";
const kept: KeptSession = { realm: REALM, server: SERVER, name: "api", sessionId: "$9", draftScope: SCOPE };
const pane = (name: string) => leaf({ realm: REALM, server: SERVER, name });
const names = (tree: WorkspaceNode): string[] => leafEntries(tree).map((entry) => entry.leaf.session.name);

function session(name: string, draftScope = `scope-${name}`, aliases: unknown[] = []): DashboardSession {
  return { realm: REALM, server: SERVER, name, sessionId: "$9", draftScope, aliases, handles: { alias: `handle-${name}`, observe: "", control: "" } } as unknown as DashboardSession;
}
function inventory(sessions: readonly DashboardSession[], status = "ok"): DashboardInventory {
  return { realms: [{ name: REALM, servers: [{ label: SERVER, status, sessions }] }] } as unknown as DashboardInventory;
}
const listed = inventory([session("api", SCOPE)]);

function row(count: number): WorkspaceNode {
  const pick = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => pane(`w${from + i + 1}`));
  if (count === 1) return pane("w1");
  return count <= 4 ? split("row", pick(0, count)) : split("column", [split("row", pick(0, 3)), split("row", pick(3, count))]);
}
function workspace(name: string, tree: WorkspaceNode, revision = 1): WorkspaceRecord {
  return { workspaceId: `id-${name}`, name, revision, tree, description: `About ${name}`, tags: ["team"] } as unknown as WorkspaceRecord;
}

const toWorkspace: KeepDestination = { kind: "workspace", workspaceId: "id-Beta", name: "Beta" };
const agentBase: KeepAgentBase = { handle: "agt_1", revision: "4", alias: "Fixer", description: "Old note" };
const agentRecord = (change: Partial<KeepAgentBase> = {}): AgentRegistryRecord => ({ ...agentBase, ...change }) as unknown as AgentRegistryRecord;

/** A server with one saved workspace, and every call that the steps make. */
function server(options: Readonly<{
  records?: WorkspaceRecord[];
  update?: (store: WorkspaceRecord[], attempt: number) => void;
  list?: (attempt: number) => void;
  alias?: AliasOutcome;
  patches?: AgentPatchResult[];
  ports?: Partial<KeepPorts>;
}> = {}) {
  const store = options.records ?? [workspace("Beta", row(2))];
  const calls = { updates: [] as { revision: number; name: string; tree: WorkspaceNode; meta: unknown }[], aliases: [] as unknown[], patches: [] as unknown[], saved: [] as string[], lists: 0 };
  const ports: KeepPorts = {
    inventory: async () => listed,
    addHere: async () => ({ done: "added to Alpha" }),
    workspaces: {
      list: async () => {
        calls.lists += 1;
        options.list?.(calls.lists);
        return { items: [...store] } as never;
      },
      update: async (record, name, tree, meta) => {
        calls.updates.push({ revision: record.revision, name, tree, meta });
        options.update?.(store, calls.updates.length);
        const at = store.findIndex((item) => item.workspaceId === record.workspaceId);
        if (at < 0) throw new WorkspaceAPIError("not_found", 0);
        if (store[at]!.revision !== record.revision) throw new WorkspaceAPIError("conflict", 409, store[at]);
        store[at] = { ...store[at]!, tree, revision: record.revision + 1 };
        return store[at]!;
      },
    },
    onWorkspaceSaved: (record) => { calls.saved.push(record.name); },
    saveAlias: async (current, handle, alias) => {
      calls.aliases.push([current?.aliasId ?? null, handle, alias]);
      return options.alias ?? { ok: true };
    },
    patchAgent: async (handle, revision, patch) => {
      calls.patches.push([handle, revision, patch]);
      return options.patches?.shift() ?? { ok: true, record: agentRecord(patch) };
    },
    ...options.ports,
  };
  return { store, calls, ports };
}
const aliasTaken: AliasOutcome = { ok: false, code: "alias_in_use", message: "" };
const request = (change: Partial<KeepRequest> = {}): KeepRequest => ({ session: kept, destination: { kind: "none" }, ...change });
const failWith = (code: "conflict" | "unavailable") => () => { throw new WorkspaceAPIError(code, 0); };

async function destinations(): Promise<void> {
  const others = [
    { workspaceId: "b", name: "Beta", panes: 2 },
    { workspaceId: "c", name: "Full", panes: 6 },
    { workspaceId: "d", name: "Busy", panes: 1, block: "saving" as const },
    { workspaceId: "e", name: "Torn", panes: 1, block: "conflict" as const },
    { workspaceId: "f", name: "Edited", panes: 1, block: "unsaved" as const },
    { workspaceId: "g", name: "Stuck", panes: 1, block: "failed" as const },
  ];
  const shown = (context: Parameters<typeof keepOptions>[0]) => {
    const { options, initial } = keepOptions(context);
    return [initial, ...options.map((option) => `${option.disabled ? "x" : "+"} ${option.label}`)];
  };
  equal(shown({ here: { name: "Alpha", panes: 3 }, workspaces: others }), [
    "here",
    "+ This workspace \u2014 Alpha (3/6)",
    "+ Permanent session only",
    "+ Beta (2/6)",
    "x Full (6/6, full)",
    "x Busy (1/6, saving)",
    "x Torn (1/6, changed elsewhere)",
    "x Edited (1/6, unsaved changes)",
    "x Stuck (1/6, save failed)",
  ], "a workspace with room is the default");
  equal(shown({ here: { name: "Alpha", panes: 6 }, workspaces: [] }), [
    "none", "x This workspace \u2014 Alpha (6/6, full)", "+ Permanent session only",
  ], "a full workspace stays in the list, and is not the default");
  equal(shown({ here: { name: "Alpha", panes: 2, block: "conflict" }, workspaces: [] }), [
    "none", "x This workspace \u2014 Alpha (2/6, changed elsewhere)", "+ Permanent session only",
  ], "nor is one with a save conflict");
  equal(shown({ canSplitTerminal: true, workspaces: others.slice(0, 1) }), [
    "none", "+ Permanent session only", "+ Split with this terminal", "+ Beta (2/6)",
  ], "standalone terminal");
  equal(freeSessionName("api", (name) => name === "api" || name === "api-2"), "api-3", "a taken name gets a number");
  equal(freeSessionName("api", () => false), "api", "a free name stays");
  const longest = "a".repeat(32);
  equal(freeSessionName(longest, () => false), longest, "the longest suggestion");
  equal(freeSessionName(longest, (name) => name === longest), `${"a".repeat(30)}-2`, "its number fits in the same length");
  equal(freeSessionName(longest, (name) => !name.endsWith("-10")), `${"a".repeat(29)}-10`, "also with two digits");
}

async function fields(): Promise<void> {
  const none = { name: "api", alias: "", agentName: "", agentNote: "" };
  const refusal = (change: Partial<typeof none>, agent?: KeepAgentBase): string => {
    const result = validateKeep({ ...none, ...change }, agent);
    return result.ok ? "ok" : result.field;
  };
  equal(refusal({ name: "not a name" }), "name", "a name with spaces");
  equal(refusal({ name: "a.b" }), "name", "a tmux target separator");
  equal([refusal({ name: "a".repeat(64) }), refusal({ name: "a".repeat(65) })], ["ok", "name"], "a typed name may be longer than a suggested one");
  equal(refusal({ alias: "\u{1F600}".repeat(129) }), "alias", "a long alias counts characters");
  equal(refusal({ alias: "\u{1F600}".repeat(128) }), "ok", "the longest alias");
  equal(refusal({ alias: "a\u0007b" }), "alias", "a control character");
  equal(refusal({ agentName: "x".repeat(81) }, agentBase), "agentName", "a long agent name");
  equal(refusal({ agentNote: "x".repeat(513) }, agentBase), "agentNote", "a long note");
  const joined = "\u{1F469}\u200D\u{1F4BB}";
  equal([refusal({ agentName: `Dev ${joined}` }, agentBase), refusal({ agentNote: joined }, agentBase)], ["agentName", "agentNote"], "the agent registry refuses joined emoji");
  equal([refusal({ agentNote: "a\u0007b" }, agentBase), refusal({ agentNote: "a\u202Eb" }, agentBase)], ["agentNote", "agentNote"], "control and direction characters");
  equal([refusal({ agentName: "\u{1F469}", agentNote: "\u{1F4BB}" }, agentBase), refusal({ alias: joined })], ["ok", "ok"], "plain emoji are fine, and the alias store takes joined ones");
  const values = (change: Partial<typeof none>, agent?: KeepAgentBase): unknown => {
    const result = validateKeep({ ...none, ...change }, agent);
    return result.ok ? result.values : result;
  };
  equal(values({ name: " api ", alias: "  " }), { name: "api" }, "empty fields are not sent");
  equal(values({ agentName: "Typed", agentNote: "Unseen" }), { name: "api" }, "agent fields that were not shown are not sent");
  equal(values({ agentName: "Fixer", agentNote: "Old note" }, agentBase), { name: "api" }, "unchanged agent fields are not sent");
  equal(values({ agentName: "Fixer", agentNote: "New\n note" }, agentBase), { name: "api", agent: { base: agentBase, patch: { description: "New note" } } }, "only the changed field is sent");
  equal(values({ agentName: "Fixer", agentNote: "" }, agentBase), { name: "api", agent: { base: agentBase, patch: { description: "" } } }, "a note can be cleared");
}

async function promotion(): Promise<void> {
  const shell = { realm: REALM, server: SERVER, name: "persea-ephem-1", draftScope: SCOPE };
  let sent = 0;
  let read = 0;
  const attempt = async (outcome: EphemeralPromoteOutcome | "lost", found: DashboardInventory | "down", retry = false) => {
    sent = 0;
    read = 0;
    return promoteOrRecover(shell, async () => {
      sent += 1;
      if (outcome === "lost") throw new Error("timeout");
      return outcome;
    }, async () => {
      read += 1;
      if (found === "down") throw new Error("offline");
      return found;
    }, retry);
  };
  const refused = (code: string): EphemeralPromoteOutcome => ({ kind: "error", code, status: 0 }) as unknown as EphemeralPromoteOutcome;
  const renamed = inventory([session("other"), session("api-real", SCOPE)]);
  const keptAs = (name: string) => ({ ok: true, session: { ...kept, name } });

  equal(await attempt({ kind: "promoted", ...kept } as unknown as EphemeralPromoteOutcome, "down"), keptAs("api"), "a plain promotion");
  equal(read, 0, "it needs no session list");
  equal(await attempt("lost", renamed), keptAs("api-real"), "a lost reply is settled by the session list, under the actual name");
  equal(sent, 1, "a promotion is never repeated");
  equal(await attempt(refused("not_ephemeral"), renamed), keptAs("api-real"), "not_ephemeral means that it was kept already");
  equal(await attempt(refused("broker_unavailable"), renamed), keptAs("api-real"), "a broker that went away after the promotion");
  equal(await attempt("lost", inventory([session("other")])), { ok: false, code: "no_answer" }, "a lost request that did nothing");
  equal(await attempt("lost", inventory([], "unavailable")), { ok: false, code: "unconfirmed" }, "a server that is not listed proves nothing");
  equal(await attempt("lost", "down"), { ok: false, code: "unconfirmed" }, "nor does a list that did not load");
  equal(await attempt("lost", inventory([session("persea-ephem-1", SCOPE)])), { ok: false, code: "no_answer" }, "a quick shell that is listed under its own name was not kept");
  equal(await attempt(refused("name_taken"), renamed), { ok: false, code: "name_taken" }, "a taken name is final");
  equal(read, 0, "and is not looked up");

  // The attempt before this one was not settled.
  const promoted = { kind: "promoted", ...kept } as unknown as EphemeralPromoteOutcome;
  const still = inventory([session("other")]);
  equal([await attempt(refused("at_capacity"), renamed, true), sent], [keptAs("api-real"), 0], "a retry finds the kept session before the server can refuse for want of room");
  equal([await attempt(promoted, "down", true), sent], [{ ok: false, code: "unconfirmed" }, 0], "without a list it is still open, and nothing is sent");
  equal([await attempt(promoted, still, true), sent], [keptAs("api"), 1], "a shell that was not kept is promoted again");
  equal(await attempt(refused("at_capacity"), still, true), { ok: false, code: "at_capacity" }, "a server without room");
  let lists = 0;
  equal(await promoteOrRecover(shell, async () => refused("at_capacity"), async () => { lists += 1; return lists === 1 ? still : renamed; }, true),
    keptAs("api-real"), "the first attempt got through just after the list was read");
  equal([promoted, "unconfirmed", "no_answer", "broker_unavailable", "at_capacity", "name_taken"].map((code) =>
    isKeepSettled(typeof code === "string" ? { ok: false, code } : { ok: true, session: kept })), [true, false, false, false, true, true], "which outcomes are settled");
  equal(keepPromotionMessage("no_answer"), "Could not keep session. Try again.", "no answer");
  equal(keepPromotionMessage("unconfirmed"), "The server did not answer, so the session may be kept already. Try again to check.", "unconfirmed");
}

async function savedWorkspace(): Promise<void> {
  const keep = (at: ReturnType<typeof server>) => finishKeep(request({ destination: toWorkspace }), at.ports);

  let at = server();
  equal(await keep(at), { message: "Kept as api and added to Beta", long: false }, "added");
  equal(names(at.store[0]!.tree), ["w1", "w2", "api"], "the pane is last");
  equal([at.calls.updates[0]!.revision, at.calls.updates[0]!.name, at.calls.updates[0]!.meta], [1, "Beta", { description: "About Beta", tags: ["team"] }], "name, description and tags stay");
  equal(at.calls.saved, ["Beta"], "the page learns about the new revision");

  at = server({ update: (store, attempt) => { if (attempt === 1) store[0] = workspace("Beta", row(3), 2); } });
  equal(await keep(at), { message: "Kept as api and added to Beta", long: false }, "a conflict is read again and retried");
  equal(at.calls.updates.map((update) => update.revision), [1, 2], "with the new revision");
  equal(names(at.store[0]!.tree), ["w1", "w2", "w3", "api"], "and keeps the other edit");

  equal(at.calls.lists, 1, "which the conflict itself carries");

  at = server({ update: failWith("conflict") });
  equal(await keep(at), { message: "Kept as api. Not added to Beta: it changed elsewhere. Finish from the Dashboard.", long: true }, "two conflicts");
  equal(at.calls.updates.length, 2, "one retry only");

  at = server({
    update: (store, attempt) => {
      if (attempt !== 1) return;
      store[0] = { ...store[0]!, tree: at.calls.updates[0]!.tree, revision: 2 };
      throw new WorkspaceAPIError("unavailable", 0);
    },
  });
  equal(await keep(at), { message: "Kept as api and added to Beta", long: false }, "a lost reply whose update was saved");
  equal(at.calls.updates.length, 1, "it is not sent twice");

  at = server({
    update: (store, attempt) => {
      if (attempt === 2) store[0] = { ...store[0]!, tree: at.calls.updates[1]!.tree, revision: 2 };
      throw new WorkspaceAPIError("unavailable", 0);
    },
  });
  equal(await keep(at), { message: "Kept as api and added to Beta", long: false }, "the second reply was lost too, and the last read finds the pane");

  at = server({ update: failWith("unavailable") });
  equal(await keep(at), { message: "Kept as api. Not added to Beta: the server didn't answer. Finish from the Dashboard.", long: true }, "no answer twice");
  equal(at.calls.updates.length, 2, "and no third try");

  // The first update has no answer, and is only saved while the second one is on its way.
  at = server({
    update: (store, attempt) => {
      if (attempt === 1) throw new WorkspaceAPIError("unavailable", 0);
      store[0] = { ...store[0]!, tree: at.calls.updates[0]!.tree, revision: 2 };
    },
  });
  equal(await keep(at), { message: "Kept as api and added to Beta", long: false }, "a conflict with the first update itself");
  equal([names(at.store[0]!.tree), at.calls.saved], [["w1", "w2", "api"], ["Beta"]], "the pane is there once, and the page learns about it");
  at = server({
    update: (store, attempt) => {
      if (attempt === 1) throw new WorkspaceAPIError("unavailable", 0);
      store[0] = { ...store[0]!, tree: at.calls.updates[0]!.tree, revision: 2 };
      throw new WorkspaceAPIError("conflict", 409);
    },
  });
  equal(await keep(at), { message: "Kept as api and added to Beta", long: false }, "also when the conflict does not carry the workspace");

  at = server({ list: (attempt) => { if (attempt === 1) throw new Error("offline"); }, update: (store, attempt) => { if (attempt === 1) store[0] = workspace("Beta", row(3), 2); } });
  equal([await keep(at), at.calls.updates.length], [{ message: "Kept as api and added to Beta", long: false }, 2], "a list that did not load does not use up an update");
  at = server({ list: () => { throw new Error("offline"); } });
  equal([await keep(at), at.calls.updates.length], [{ message: "Kept as api. Not added to Beta: the server didn't answer. Finish from the Dashboard.", long: true }, 0], "no list at all");
  at = server({ list: (attempt) => { if (attempt > 1) throw new Error("offline"); }, update: failWith("unavailable") });
  equal(await keep(at), { message: "Kept as api. Beta may not have it: the server didn't answer. Finish from the Dashboard.", long: true }, "an update that nothing tells the outcome of");

  at = server({ records: [workspace("Beta", row(6))] });
  equal(await keep(at), { message: "Kept as api. Not added to Beta: it's full. Finish from the Dashboard.", long: true }, "full");
  at = server({ records: [] });
  equal((await keep(at)).message, "Kept as api. Not added to Beta: it was deleted. Finish from the Dashboard.", "deleted before the read");
  at = server({ update: (store) => { store.length = 0; } });
  equal((await keep(at)).message, "Kept as api. Not added to Beta: it was deleted. Finish from the Dashboard.", "deleted before the update");
  at = server({ records: [workspace("Beta", split("row", [pane("w1"), pane("api")]))] });
  equal((await keep(at)).message, "Kept as api. Not added to Beta: it already has a pane named api. Finish from the Dashboard.", "a pane of that name was there before");
  equal(at.calls.updates.length, 0, "nothing is written for a duplicate");
  at = server({ ports: { workspaceBlock: () => "unsaved" } });
  equal((await keep(at)).message, "Kept as api. Not added to Beta: it has unsaved changes. Finish from the Dashboard.", "edited here in the meantime");
  equal(at.calls.updates.length, 0, "the edits stay valid");

  // H5: Saved workspace at WORKSPACE_STACK_MEMBER_CAP (12) including device-local stacked tabs
  // must refuse adding a 13th session instead of silently dropping an existing tab.
  resetWorkspaceStacksMemoryCacheForTests();
  const betaTree = row(2);
  let betaStacks = reconcileWorkspaceStacks(betaTree);
  const w1Key = sessionKey({ realm: REALM, server: SERVER, name: "w1" });
  for (let i = 3; i <= WORKSPACE_STACK_MEMBER_CAP; i += 1) {
    betaStacks = addTabToSlot(betaStacks, w1Key, { realm: REALM, server: SERVER, name: `w${i}` }, false)!;
  }
  writeStoredWorkspaceStacks({ kind: "saved", id: "id-Beta" }, betaStacks);
  at = server({ records: [workspace("Beta", betaTree)] });
  equal(
    (await keep(at)).message,
    `Kept as api. Not added to Beta: it already has ${WORKSPACE_STACK_MEMBER_CAP} sessions open including stacked tabs. Finish from the Dashboard.`,
    "saved workspace at 12-member stack cap refuses 13th session",
  );
  equal(at.calls.updates.length, 0, "12-member stack cap refuses without PUT");
  resetWorkspaceStacksMemoryCacheForTests();
}

/** The open workspace: a live layout, the saved one, and the sizes that only this device has. */
function openWorkspace(live: WorkspaceNode, saved: ReturnType<KeepHere["saved"]>, change: Partial<KeepHere> = {}) {
  const state = { live, saves: [] as WorkspaceNode[], sizes: new Map<string, readonly number[]>(), splits: 0 };
  const here: KeepHere = {
    name: "Alpha",
    isOpen: () => true,
    tree: () => state.live,
    paneKey: () => sessionKey({ realm: REALM, server: SERVER, name: "w1" }),
    block: () => undefined,
    saved: () => saved,
    split: (key, target, direction) => {
      const entry = leafEntries(state.live).find((candidate) => candidate.key === key)!;
      const next = splitLeaf(state.live, entry.path, direction, pane(target.name), "after");
      if (!next.ok) return false;
      state.splits += 1;
      state.live = next.value;
      return true;
    },
    save: async (tree) => { state.saves.push(tree); return "saved"; },
    keepSizes: (seam, weights) => { state.sizes.set(seam, weights); },
    ...change,
  };
  return { state, here };
}

async function thisWorkspace(): Promise<void> {
  const api = session("api", SCOPE);
  const report = async (here: KeepHere): Promise<unknown> => {
    const { ports } = server({ ports: { addHere: (target) => keepHere(target, here) } });
    return finishKeep(request({ destination: { kind: "here", name: "Alpha" } }), ports);
  };
  const saved = split("column", [split("row", [pane("w1"), pane("w2")], [1, 1]), pane("w3")], [1, 1]);
  const dragged = split("column", [split("row", [pane("w1"), pane("w2")], [70, 30]), pane("w3")], [60, 40]);

  let { state, here } = openWorkspace(dragged, saved);
  equal(await report(here), { message: "Kept as api and added to Alpha", long: false }, "a layout without unsaved changes is saved");
  equal(names(state.saves[0]!), ["w1", "api", "w2", "w3"], "the saved layout gets the same split");
  equal([...extractSplitWeights(state.saves[0]!).values()], [[50, 50], [34, 33, 33]], "this device's divider sizes are not written to the server");
  equal([...state.sizes.entries()], [...extractSplitWeights(state.live).entries()], "they stay on this device for the new layout");

  ({ state, here } = openWorkspace(saved, saved));
  await report(here);
  equal(state.sizes.size, 0, "sizes that match the saved layout are not stored");

  ({ state, here } = openWorkspace(dragged, "unsaved"));
  equal(await report(here), { message: "Kept as api and added to Alpha. Save layout to keep it there.", long: true }, "a layout with unsaved changes gets the pane only");
  equal([state.splits, state.saves.length], [1, 0], "and is not saved");

  ({ state, here } = openWorkspace(saved, "itself"));
  equal(await report(here), { message: "Kept as api and added to Alpha", long: false }, "a scratch workspace stores itself");
  equal(state.saves.length, 0, "without a save");

  for (const [result, note] of [
    ["conflict", "The layout isn't saved: Alpha changed elsewhere. Resolve that to keep it there."],
    ["failed", "The layout isn't saved: the server refused it."],
    ["retrying", "The layout isn't saved yet: the server didn't answer."],
  ] as const) {
    ({ here } = openWorkspace(saved, saved, { save: async () => result }));
    equal(await report(here), { message: `Kept as api and added to Alpha. ${note}`, long: true }, `save: ${result}`);
  }

  ({ state, here } = openWorkspace(saved, saved, { isOpen: () => false }));
  equal(await report(here), { message: "Kept as api. Not added to Alpha: you switched workspaces. Finish from the Dashboard.", long: true }, "another workspace was opened");
  equal([state.splits, state.saves.length, state.sizes.size], [0, 0, 0], "it is not touched");

  for (const [block, reason] of [
    ["conflict", "it changed elsewhere, and that must be resolved first"],
    ["failed", "its last save failed"],
    ["busy", "it's busy"],
  ] as const) {
    ({ state, here } = openWorkspace(dragged, "unsaved", { block: () => block }));
    equal(await report(here), { message: `Kept as api. Not added to Alpha: ${reason}. Finish from the Dashboard.`, long: true }, `the open workspace: ${block}`);
    equal([state.splits, state.saves.length, state.sizes.size], [0, 0, 0], "it is not touched");
  }

  ({ here } = openWorkspace(row(6), row(6)));
  equal((await keepHere(api, here)).note, "Not added to Alpha: it's full.", "full by now");
  ({ here } = openWorkspace(split("row", [pane("w1"), pane("api")]), "unsaved"));
  equal((await keepHere(api, here)).note, "Not added to Alpha: it already has a pane named api.", "a pane of that name");
  ({ here } = openWorkspace(saved, saved, { split: () => false }));
  equal((await keepHere(api, here)).note, "Not added to Alpha: it's busy.", "busy");
  ({ state, here } = openWorkspace(split("row", [pane("w1"), pane("w2"), pane("w3"), pane("w4")]), "itself"));
  equal((await keepHere(api, here)).done, "added to Alpha", "beside a pane whose row is full");
  equal(names(state.live), ["w1", "api", "w2", "w3", "w4"], "the pane is still the one that was chosen");
  ({ state, here } = openWorkspace(saved, "itself", { paneKey: () => undefined }));
  await keepHere(api, here);
  equal(names(state.live), ["w1", "api", "w2", "w3"], "the first pane when the chosen one is gone");
}

async function detailsAndFailures(): Promise<void> {
  const agent = { base: agentBase, patch: { description: "New note" } };
  const all = request({ destination: toWorkspace, alias: "API", agent });

  let at = server();
  equal(await finishKeep(all, at.ports), { message: "Kept as api and added to Beta", long: false }, "every step");
  equal(at.calls.aliases, [[null, "handle-api", "API"]], "the alias goes to the kept session");
  equal(at.calls.patches, [["agt_1", "4", { description: "New note" }]], "with the revision that the form read");

  at = server({ alias: aliasTaken });
  equal(await finishKeep(all, at.ports), { message: "Kept as api and added to Beta. Alias not set: another session uses it. Finish from the Dashboard.", long: true }, "only the alias fails");
  equal([at.calls.updates.length, at.calls.patches.length], [1, 1], "the other steps still run");
  equal((await finishKeep(request({ alias: "API" }), at.ports)).message, "Kept as api. Alias not set: another session uses it. Finish from the Dashboard.", "without a destination");

  const down: AgentPatchResult = { ok: false, kind: "error", message: "" };
  at = server({ patches: [down] });
  equal(await finishKeep(all, at.ports), { message: "Kept as api and added to Beta. Agent details not saved: the server didn't answer. Finish from the Dashboard.", long: true }, "only the agent fails");
  equal([at.calls.updates.length, at.calls.aliases.length], [1, 1], "the other steps still run");

  at = server({ records: [workspace("Beta", row(6))] });
  await finishKeep(all, at.ports);
  equal([at.calls.aliases.length, at.calls.patches.length], [1, 1], "a full workspace stops neither alias nor agent");

  at = server({ records: [workspace("Beta", row(6))], alias: aliasTaken, patches: [down] });
  equal(await finishKeep(all, at.ports), {
    message: "Kept as api. Not added to Beta: it's full. Alias not set: another session uses it. Agent details not saved: the server didn't answer. Finish from the Dashboard.",
    long: true,
  }, "all of them fail together");

  at = server({ ports: { inventory: async () => { throw new Error("offline"); } } });
  equal((await finishKeep(all, at.ports)).message, "Kept as api and added to Beta. Alias not set: the session list didn't load. Finish from the Dashboard.", "no session list");
  equal((await finishKeep(request({ destination: { kind: "here", name: "Alpha" } }), at.ports)).message, "Kept as api. Not added to Alpha: the session list didn't load. Finish from the Dashboard.", "nor a split without one");
  at = server({ ports: { saveAlias: async () => { throw new Error("bug"); }, patchAgent: async () => { throw new Error("bug"); }, addHere: async () => { throw new Error("bug"); } } });
  equal((await finishKeep({ ...all, destination: { kind: "split" } }, at.ports)).long, true, "a step that throws does not take the report with it");

  const existing = { aliasId: "a1", displayAlias: "Old", revision: 2, state: "active" };
  at = server({ ports: { inventory: async () => inventory([session("api", SCOPE, [existing])]) } });
  await finishKeep(request({ alias: "API" }), at.ports);
  equal(at.calls.aliases, [["a1", "handle-api", "API"]], "an alias that is there is changed");
  await finishKeep(request({ alias: "Old" }), at.ports);
  equal(at.calls.aliases.length, 1, "and left alone when it is right already");

  const conflict = (change: Partial<KeepAgentBase>): AgentPatchResult => ({ ok: false, kind: "conflict", record: agentRecord(change) });
  at = server({ patches: [conflict({ revision: "5" })] });
  equal(await finishKeep(request({ agent }), at.ports), { message: "Kept as api", long: false }, "a new revision with the same name and note is retried");
  equal(at.calls.patches.map((patch) => (patch as string[])[1]), ["4", "5"], "with that revision");
  at = server({ patches: [conflict({ revision: "5", alias: "Renamed" })] });
  equal(await finishKeep(request({ agent }), at.ports), { message: "Kept as api. Agent details not saved: they were edited elsewhere. Finish from the Dashboard.", long: true }, "an edit elsewhere is not written over");
  equal(at.calls.patches.length, 1, "and not retried");
  at = server({ patches: [conflict({ revision: "5" }), conflict({ revision: "6" })] });
  equal((await finishKeep(request({ agent }), at.ports)).message, "Kept as api. Agent details not saved: they were edited elsewhere. Finish from the Dashboard.", "one retry only");
  equal(at.calls.patches.length, 2, "two requests in all");

  const order: string[] = [];
  at = server({ ports: { saveAlias: async () => { await Promise.resolve(); order.push("alias"); return { ok: true }; }, addHere: async () => { order.push("split"); return { done: "split with this terminal" }; } } });
  equal(await finishKeep(request({ destination: { kind: "split" }, alias: "API" }), at.ports), { message: "Kept as api and split with this terminal", long: false }, "standalone split");
  equal(order, ["alias", "split"], "the split page opens after the alias is set");
  equal(await finishKeep(request(), at.ports), { message: "Kept as api", long: false }, "nothing else to do");
}

async function main(): Promise<void> {
  await destinations();
  await fields();
  await promotion();
  await savedWorkspace();
  await thisWorkspace();
  await detailsAndFailures();
  console.log("quick_shell_keep: ok");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
