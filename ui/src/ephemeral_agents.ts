// Agents that run in quick shells.
//
// The inventory lists them apart from sessions, so they never join a session
// picker, a count of sessions or a workspace layout. They carry no handle: a
// page opens one through the Quick Shell drawer.
import type { SessionAgentOccupant } from "./agent_catalog";
import type { AgentRegistryRecord } from "./agent_registry_client";
import type { DashboardInventory, DashboardSession } from "./dashboard";
import { parseEphemeralShellSummary, type EphemeralShellSummary } from "./quick_shell_client";
import type { WorkspaceRecord } from "./workspace_api";

export type EphemeralAgent = Readonly<
  & Pick<DashboardSession, "realm" | "uid" | "server" | "sessionId" | "name" | "draftScope" | "aliases">
  & Partial<Pick<DashboardSession, "outputActivity" | "paneCommand" | "panePath" | "panePathLossy" | "role" | "note" | "protected" | "humanPaused">>
  & {
    ephemeral: true;
    agent: SessionAgentOccupant;
    /** The workspace it belongs to. Without one it belongs nowhere, unless `scopeUnknown`. */
    workspaceScope?: string;
    /** Its broker is an earlier release, which does not say where a shell belongs. */
    scopeUnknown?: true;
  }
>;

/** A terminal that an agent row, group or reference can describe. */
export type AgentTerminal = DashboardSession | EphemeralAgent;

export function isEphemeralAgent(terminal: AgentTerminal): terminal is EphemeralAgent {
  return "ephemeral" in terminal;
}

/** Leaves out a row it cannot read; the sessions beside it still count. */
export function parseEphemeralAgents(value: unknown): readonly EphemeralAgent[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((raw): EphemeralAgent[] => {
    const shell = parseEphemeralShellSummary(raw);
    if (!shell?.agent) return [];
    const { output_activity: output, workspace_scope_known: scopeKnown } = raw as { output_activity?: unknown; workspace_scope_known?: unknown };
    return [Object.freeze({
      ephemeral: true as const,
      realm: shell.realm,
      uid: shell.authority.uid,
      server: shell.server,
      sessionId: shell.sessionId,
      name: shell.name,
      draftScope: shell.draftScope,
      aliases: [],
      agent: shell.agent,
      ...(scopeKnown !== true ? { scopeUnknown: true as const } : shell.workspaceScope ? { workspaceScope: shell.workspaceScope } : {}),
      ...(Number.isSafeInteger(output) && (output as number) > 0 ? { outputActivity: output as number } : {}),
      ...(shell.paneCommand ? { paneCommand: shell.paneCommand } : {}),
      ...(shell.panePath ? { panePath: shell.panePath } : {}),
      ...(shell.panePathLossy ? { panePathLossy: true as const } : {}),
    })];
  });
}

export function inventoryEphemeralAgents(inventory: DashboardInventory | undefined): readonly EphemeralAgent[] {
  return inventory?.realms.flatMap((realm) => realm.servers.flatMap((server) => server.ephemeralAgents ?? [])) ?? [];
}

/** Fills in where a shell belongs from the list of quick shells, for a broker that leaves it out of the inventory. */
export function withListedScopes(
  agents: readonly EphemeralAgent[],
  listed: ((draftScope: string) => Pick<EphemeralShellSummary, "workspaceScope"> | undefined) | undefined,
): readonly EphemeralAgent[] {
  if (!listed || !agents.some((agent) => agent.scopeUnknown)) return agents;
  return agents.map((agent) => {
    const shell = agent.scopeUnknown ? listed(agent.draftScope) : undefined;
    if (!shell) return agent;
    const { scopeUnknown: _unknown, ...rest } = agent;
    return { ...rest, ...(shell.workspaceScope ? { workspaceScope: shell.workspaceScope } : {}) };
  });
}

/** Puts a saved alias or lineage on the matching agent. The same list comes back when nothing matches. */
export function withAgentRecord<T extends AgentTerminal>(terminals: readonly T[], record: AgentRegistryRecord): readonly T[] {
  if (!terminals.some((terminal) => terminal.agent?.handle === record.handle)) return terminals;
  const revision = Number.parseInt(record.revision, 10);
  return Object.freeze(terminals.map((terminal) => {
    if (terminal.agent?.handle !== record.handle) return terminal;
    const { alias: _alias, lineage: _lineage, ...rest } = terminal.agent;
    return {
      ...terminal,
      agent: Object.freeze({
        ...rest,
        ...(record.alias ? { alias: record.alias } : {}),
        ...(record.lineage ? { lineage: record.lineage } : {}),
        ...(Number.isSafeInteger(revision) && revision > 0 ? { revision } : {}),
      }),
    };
  }));
}

// Where a quick shell belongs, seen from the current page. No label: it is
// already here. With a workspaceId, choosing it goes to that workspace. With
// `moves`, it has no page of its own to go to, so choosing it brings it here.
// With `unknown`, the page finds out first and then does one or the other.
export type QuickShellPlace = Readonly<{ label?: string; workspaceId?: string; moves?: true; unknown?: true }>;

export const workspaceIdOfScope = (scope: string | undefined): string | undefined =>
  scope?.startsWith("ws:") ? scope.slice(3) : undefined;

type ShellHome = Readonly<{ workspaceScope?: string; scopeUnknown?: true }>;

export function quickShellPlace(
  { workspaceScope: scope, scopeUnknown }: ShellHome,
  currentScope: string | undefined,
  saved: readonly Pick<WorkspaceRecord, "workspaceId" | "name">[],
  canOpenWorkspace: boolean,
): QuickShellPlace {
  if (scopeUnknown) return { label: "Workspace unknown", unknown: true };
  if (scope === undefined || scope === currentScope) return {};
  const id = workspaceIdOfScope(scope);
  const home = id ? saved.find((record) => record.workspaceId === id) : undefined;
  if (home) return canOpenWorkspace ? { label: home.name, workspaceId: home.workspaceId } : { label: home.name, moves: true };
  const label = scope === "standalone" ? "the standalone terminal" : scope.startsWith("scratch:") ? "a scratch workspace" : "another workspace";
  return { label, moves: true };
}

/** The name of the workspace a quick shell belongs to, on its own. */
export function quickShellHomeName(
  { workspaceScope: scope, scopeUnknown }: ShellHome,
  saved: readonly Pick<WorkspaceRecord, "workspaceId" | "name">[],
): string {
  if (scopeUnknown) return "Workspace unknown";
  if (scope === undefined) return "No workspace";
  if (scope === "standalone") return "Standalone terminal";
  if (scope.startsWith("scratch:")) return "Scratch workspace";
  const id = workspaceIdOfScope(scope);
  return saved.find((record) => record.workspaceId === id)?.name ?? "Another workspace";
}
