// The operator's launch and fork commands, shared between devices.
//
// The preference record on the server is the shared copy. The device copy in
// agent_preferences stays the one that every launcher reads, so a launcher
// needs no request and still works while the server is unreachable. This module
// keeps the device copy equal to the shared one.
import {
  EPHEMERAL_LAUNCH_PROVIDERS,
  FORK_SUPPORTED_PROVIDERS,
  validateForkCommandPrefix,
  validateLaunchCommandWord,
  type EphemeralLaunchProvider,
  type ForkSupportedProvider,
} from "./agent_catalog";
import {
  readAgentPreferences,
  setAgentForkCommandPrefix,
  setAgentLaunchCommand,
  writeAgentPreferences,
  type AgentPreferences,
} from "./agent_preferences";
import type { OperatorPreferenceOutcome, OperatorPreferencePort } from "./operator_preferences";

export type AgentCommands = Readonly<{
  launch: Readonly<Partial<Record<EphemeralLaunchProvider, string>>>;
  fork: Readonly<Partial<Record<ForkSupportedProvider, string>>>;
}>;

// The front door accepts lower-case letters, digits and "_" in request keys.
const wireKey = (provider: string): string => provider.replace(/-/g, "_");

function validCommand(group: "launch" | "fork", provider: string, value: unknown): value is string {
  if (typeof value !== "string" || value === "") return false;
  const checked = group === "launch"
    ? validateLaunchCommandWord(value)
    : validateForkCommandPrefix(value, provider as ForkSupportedProvider);
  return checked.ok && checked.value === value;
}

function collect<P extends string>(
  group: "launch" | "fork",
  providers: readonly P[],
  read: (provider: P) => unknown,
): Readonly<Partial<Record<P, string>>> {
  const out: Partial<Record<P, string>> = {};
  for (const provider of providers) {
    const value = read(provider);
    if (validCommand(group, provider, value)) out[provider] = value;
  }
  return Object.freeze(out);
}

/**
 * Reads the record field. `undefined` means the front door does not share
 * commands, and `null` that none was ever saved. An entry this release would
 * not run is left out, so it cannot take the other entries with it.
 */
export function parseAgentCommands(value: unknown): AgentCommands | null | undefined {
  if (value === null) return null;
  if (typeof value !== "object" || Array.isArray(value)) return undefined;
  const { launch, fork } = value as { launch?: unknown; fork?: unknown };
  if (launch === null || typeof launch !== "object" || fork === null || typeof fork !== "object") return undefined;
  return Object.freeze({
    launch: collect("launch", EPHEMERAL_LAUNCH_PROVIDERS, (provider) => (launch as Record<string, unknown>)[wireKey(provider)]),
    fork: collect("fork", FORK_SUPPORTED_PROVIDERS, (provider) => (fork as Record<string, unknown>)[wireKey(provider)]),
  });
}

export function agentCommandsToWire(commands: AgentCommands): Readonly<{ launch: Record<string, string>; fork: Record<string, string> }> {
  const group = (entries: Readonly<Record<string, string | undefined>>): Record<string, string> => Object.fromEntries(
    Object.entries(entries).flatMap(([provider, value]) => value ? [[wireKey(provider), value]] : []),
  );
  return { launch: group(commands.launch), fork: group(commands.fork) };
}

function deviceCommands(prefs: AgentPreferences): AgentCommands {
  return Object.freeze({
    launch: collect("launch", EPHEMERAL_LAUNCH_PROVIDERS, (provider) => prefs.launchCommand[provider]),
    fork: collect("fork", FORK_SUPPORTED_PROVIDERS, (provider) => prefs.forkCommandPrefix[provider]),
  });
}

function sameAgentCommands(a: AgentCommands, b: AgentCommands): boolean {
  return EPHEMERAL_LAUNCH_PROVIDERS.every((provider) => a.launch[provider] === b.launch[provider])
    && FORK_SUPPORTED_PROVIDERS.every((provider) => a.fork[provider] === b.fork[provider]);
}

// A write loses to a save from another tab or device at most this many times.
const WRITE_ATTEMPTS = 3;

// `edits` holds the number of the newest edit of each command, counted by
// `lastEdit`, so that an older save can tell that it has been replaced.
type SyncState = { writing: number; uploads: number; lastEdit: number; edits: Map<string, number> };
const synced = new WeakMap<OperatorPreferencePort, SyncState>();

async function writeCommands(
  port: OperatorPreferencePort,
  next: (current: AgentCommands | null) => AgentCommands | undefined,
  mayRetry: () => boolean = () => true,
): Promise<OperatorPreferenceOutcome> {
  let outcome: OperatorPreferenceOutcome = "unavailable";
  for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt += 1) {
    try {
      outcome = await port.update({ agentCommands: next });
    } catch {
      // The write settled, and a subscriber threw while it was published.
      const { status } = port.snapshot();
      outcome = status === "ready" ? "saved" : status === "conflict" ? "conflict" : "unavailable";
    }
    if (outcome !== "conflict" || !mayRetry()) break;
  }
  return outcome;
}

function reconcile(port: OperatorPreferencePort, state: SyncState): void {
  if (state.writing > 0) return;
  const { available, preferences } = port.snapshot();
  const shared = preferences.agentCommands;
  if (!available || shared === undefined) return;
  const prefs = readAgentPreferences();
  const device = deviceCommands(prefs);
  if (shared !== null) {
    if (!sameAgentCommands(shared, device)) {
      writeAgentPreferences({ ...prefs, launchCommand: shared.launch as Record<string, string>, forkCommandPrefix: shared.fork as Record<string, string> });
    }
    return;
  }
  // Nothing was ever saved on the server, so commands kept by an earlier
  // release on this device become the shared ones.
  if (Object.keys(device.launch).length + Object.keys(device.fork).length === 0 || state.uploads >= WRITE_ATTEMPTS) return;
  state.uploads += 1;
  state.writing += 1;
  void writeCommands(port, (current) => (current === null ? device : undefined)).then(async (outcome) => {
    // The operator did not ask for this write. If it fails, read the record
    // again, so that the failure does not hold back their own later saves.
    if (outcome !== "saved") await port.refresh?.();
  }).catch(() => undefined).finally(() => {
    state.writing -= 1;
    reconcile(port, state);
  });
}

/** Keeps the device copy equal to the shared one for as long as `port` lives. */
export function syncAgentCommands(port: OperatorPreferencePort): void {
  if (synced.has(port)) return;
  const state: SyncState = { writing: 0, uploads: 0, lastEdit: 0, edits: new Map() };
  synced.set(port, state);
  port.subscribe(() => reconcile(port, state));
}

export type AgentCommandSaveResult = "shared" | "device" | "replaced" | "superseded";

/**
 * Saves one command. The device copy changes at once; the shared copy changes
 * by one entry, so edits made on two devices do not undo each other. "device"
 * means that only this device has it, "replaced" that another device changed the
 * same command first, and "superseded" that a later edit here took its place.
 *
 * A write that lost to another one is queued again behind any later save. It
 * goes ahead only while it is still the newest edit of its command and nobody
 * else has changed that command.
 */
export async function saveAgentCommand(
  port: OperatorPreferencePort,
  edit: Readonly<{ group: "launch"; provider: EphemeralLaunchProvider; value: string }>
    | Readonly<{ group: "fork"; provider: ForkSupportedProvider; value: string }>,
): Promise<AgentCommandSaveResult> {
  syncAgentCommands(port);
  const state = synced.get(port)!;
  const command = `${edit.group}:${edit.provider}`;
  const serial = ++state.lastEdit;
  state.edits.set(command, serial);
  const superseded = (): boolean => state.edits.get(command) !== serial;
  const inGroup = (commands: AgentCommands | null | undefined): string | undefined =>
    (commands?.[edit.group] as Readonly<Record<string, string>> | undefined)?.[edit.provider];
  let expected: string | undefined;
  let baseCaptured = false;
  let dropped: "superseded" | "replaced" | undefined;
  const before = readAgentPreferences();
  const edited = writeAgentPreferences(edit.group === "launch"
    ? setAgentLaunchCommand(before, edit.provider, edit.value)
    : setAgentForkCommandPrefix(before, edit.provider, edit.value));
  state.writing += 1;
  try {
    const outcome = await writeCommands(port, (current) => {
      if (!baseCaptured) {
        expected = inGroup(current);
        baseCaptured = true;
      } else {
        if (superseded()) { dropped = "superseded"; return undefined; }
        if (inGroup(current) !== expected) { dropped = "replaced"; return undefined; }
      }
      const base = current ?? deviceCommands(edited);
      const group: Record<string, string> = { ...base[edit.group] };
      if (edit.value === "") delete group[edit.provider];
      else group[edit.provider] = edit.value;
      return Object.freeze({ ...base, [edit.group]: Object.freeze(group) });
    }, () => !superseded() && (!baseCaptured || inGroup(port.snapshot().preferences.agentCommands) === expected));
    if (dropped) return dropped;
    if (outcome === "conflict" && superseded()) return "superseded";
    return outcome === "saved" ? "shared" : outcome === "conflict" ? "replaced" : "device";
  } finally {
    state.writing -= 1;
    reconcile(port, state);
  }
}
