import {
  BUILTIN_AGENT_PROVIDERS,
  DEFAULT_LAUNCH_COMMAND_BY_PROVIDER,
  EPHEMERAL_LAUNCH_PROVIDERS,
  FORK_SUPPORTED_PROVIDERS,
  canonicalAgentKind,
  isSubagentRole,
  validateForkCommandPrefix,
  validateLaunchCommandWord,
  type EphemeralLaunchProvider,
  type ForkSupportedProvider,
  type SessionAgentOccupant,
} from "./agent_catalog";

export const AGENT_PREFS_STORAGE_KEY = "persea-terminal.agent-prefs.v1";

export type AgentPreferences = Readonly<{
  enabled: boolean;
  defaultDashboardToAgents: boolean;
  showSubagents: boolean;
  browserNotifications: boolean;
  compactCodexCalls: boolean;
  disabledProviders: readonly string[];
  forkCommandPrefix: Readonly<Record<string, string>>;
  launchCommand: Readonly<Record<string, string>>;
}>;

export const DEFAULT_AGENT_PREFERENCES: AgentPreferences = Object.freeze({
  enabled: true,
  defaultDashboardToAgents: false,
  showSubagents: true,
  browserNotifications: false,
  compactCodexCalls: true,
  disabledProviders: Object.freeze([]),
  forkCommandPrefix: Object.freeze({}),
  launchCommand: Object.freeze({}),
});

type StorageLike = Pick<Storage, "getItem" | "setItem">;

// Preferences that a storage did not take (full, or blocked by the browser), so
// that a launcher opened later still uses them. They hold until the stored text
// changes, which means that another tab has saved newer ones.
const unsaved = new WeakMap<object, Readonly<{ stored: string | null; prefs: AgentPreferences }>>();
const NO_STORAGE = Object.freeze({});

const listeners = new Set<(prefs: AgentPreferences) => void>();

function resolveStorage(storage?: StorageLike | null): StorageLike | undefined {
  if (storage === null) return undefined;
  if (storage !== undefined) return storage;
  try {
    return typeof window !== "undefined" ? window.localStorage : undefined;
  } catch {
    return undefined;
  }
}

export function normalizeAgentPreferences(raw: unknown): AgentPreferences {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return DEFAULT_AGENT_PREFERENCES;
  const obj = raw as Record<string, unknown>;
  const enabled = typeof obj.enabled === "boolean" ? obj.enabled : DEFAULT_AGENT_PREFERENCES.enabled;
  const defaultDashboardToAgents = typeof obj.defaultDashboardToAgents === "boolean"
    ? obj.defaultDashboardToAgents
    : DEFAULT_AGENT_PREFERENCES.defaultDashboardToAgents;
  const showSubagents = typeof obj.showSubagents === "boolean"
    ? obj.showSubagents
    : DEFAULT_AGENT_PREFERENCES.showSubagents;
  const browserNotifications = typeof obj.browserNotifications === "boolean"
    ? obj.browserNotifications
    : DEFAULT_AGENT_PREFERENCES.browserNotifications;
  const compactCodexCalls = typeof obj.compactCodexCalls === "boolean"
    ? obj.compactCodexCalls
    : DEFAULT_AGENT_PREFERENCES.compactCodexCalls;
  const disabled: string[] = [];
  if (Array.isArray(obj.disabledProviders)) {
    const seen = new Set<string>();
    for (const item of obj.disabledProviders) {
      if (typeof item !== "string") continue;
      const kind = canonicalAgentKind(item);
      if (!kind || seen.has(kind)) continue;
      seen.add(kind);
      disabled.push(kind);
      if (disabled.length >= 64) break;
    }
  }
  disabled.sort();
  const forkPrefixes: Record<string, string> = {};
  if (obj.forkCommandPrefix && typeof obj.forkCommandPrefix === "object" && !Array.isArray(obj.forkCommandPrefix)) {
    const rawMap = obj.forkCommandPrefix as Record<string, unknown>;
    for (const key of FORK_SUPPORTED_PROVIDERS) {
      const val = rawMap[key];
      if (typeof val !== "string") continue;
      const checked = validateForkCommandPrefix(val, key);
      if (checked.ok && checked.value) {
        forkPrefixes[key] = checked.value;
      }
    }
  }
  const launchCommands: Record<string, string> = {};
  if (obj.launchCommand && typeof obj.launchCommand === "object" && !Array.isArray(obj.launchCommand)) {
    const rawMap = obj.launchCommand as Record<string, unknown>;
    for (const key of EPHEMERAL_LAUNCH_PROVIDERS) {
      const val = rawMap[key];
      if (typeof val !== "string") continue;
      const checked = validateLaunchCommandWord(val);
      if (checked.ok && checked.value) {
        launchCommands[key] = checked.value;
      }
    }
  }
  return Object.freeze({
    enabled,
    defaultDashboardToAgents,
    showSubagents,
    browserNotifications,
    compactCodexCalls,
    disabledProviders: Object.freeze(disabled),
    forkCommandPrefix: Object.freeze(forkPrefixes),
    launchCommand: Object.freeze(launchCommands),
  });
}

export function setAgentLaunchCommand(
  prefs: AgentPreferences,
  provider: EphemeralLaunchProvider,
  raw: string,
): AgentPreferences {
  const next: Record<string, string> = { ...prefs.launchCommand };
  const checked = validateLaunchCommandWord(raw);
  if (!checked.ok || checked.value === "") {
    delete next[provider];
  } else {
    next[provider] = checked.value;
  }
  return normalizeAgentPreferences({
    ...prefs,
    launchCommand: next,
  });
}

const ALWAYS_OFFERED_LAUNCHERS: ReadonlySet<EphemeralLaunchProvider> = new Set(["claude", "codex", "antigravity"]);

/**
 * The providers to offer as "new agent" actions, in catalog order. The less
 * common ones appear once the operator sets a command for them.
 */
export function ephemeralLaunchProviders(prefs: AgentPreferences): readonly EphemeralLaunchProvider[] {
  return EPHEMERAL_LAUNCH_PROVIDERS.filter((provider) => isAgentProviderEnabled(provider, prefs)
    && (ALWAYS_OFFERED_LAUNCHERS.has(provider) || Boolean(prefs.launchCommand[provider])));
}

export function effectiveAgentLaunchCommand(
  prefs: AgentPreferences,
  provider: EphemeralLaunchProvider,
): string {
  return prefs.launchCommand[provider] || DEFAULT_LAUNCH_COMMAND_BY_PROVIDER[provider];
}

export function effectiveAgentForkPrefix(
  prefs: AgentPreferences,
  provider: string,
): string | undefined {
  const canonical = canonicalAgentKind(provider);
  return prefs.forkCommandPrefix[canonical] || prefs.launchCommand[canonical] || undefined;
}

export function setAgentForkCommandPrefix(
  prefs: AgentPreferences,
  provider: ForkSupportedProvider,
  raw: string,
): AgentPreferences {
  const next: Record<string, string> = { ...prefs.forkCommandPrefix };
  const checked = validateForkCommandPrefix(raw, provider);
  if (!checked.ok || checked.value === "") {
    delete next[provider];
  } else {
    next[provider] = checked.value;
  }
  return normalizeAgentPreferences({
    ...prefs,
    forkCommandPrefix: next,
  });
}

export function readAgentPreferences(storage?: StorageLike | null): AgentPreferences {
  const store = resolveStorage(storage);
  const raw = storedText(store);
  const pending = unsaved.get(store ?? NO_STORAGE);
  if (pending && pending.stored === raw) return pending.prefs;
  if (!raw) return DEFAULT_AGENT_PREFERENCES;
  try {
    return normalizeAgentPreferences(JSON.parse(raw));
  } catch {
    return DEFAULT_AGENT_PREFERENCES;
  }
}

function storedText(store: StorageLike | undefined): string | null {
  try { return store?.getItem(AGENT_PREFS_STORAGE_KEY) ?? null; } catch { return null; }
}

export function writeAgentPreferences(
  prefs: AgentPreferences,
  storage?: StorageLike | null,
): AgentPreferences {
  const normalized = normalizeAgentPreferences(prefs);
  const store = resolveStorage(storage);
  const key = store ?? NO_STORAGE;
  unsaved.set(key, Object.freeze({ stored: storedText(store), prefs: normalized }));
  try {
    if (store) {
      store.setItem(AGENT_PREFS_STORAGE_KEY, JSON.stringify(normalized));
      unsaved.delete(key);
    }
  } catch { /* the page keeps using the unsaved copy */ }
  for (const listener of listeners) {
    try { listener(normalized); } catch { /* isolate subscribers */ }
  }
  return normalized;
}

export function subscribeAgentPreferences(
  listener: (prefs: AgentPreferences) => void,
  win?: Pick<Window, "addEventListener" | "removeEventListener" | "localStorage">,
): () => void {
  listeners.add(listener);
  const target = win ?? (typeof window !== "undefined" ? window : undefined);
  const onStorage = (event: StorageEvent): void => {
    if (event.key !== null && event.key !== AGENT_PREFS_STORAGE_KEY) return;
    listener(readAgentPreferences(target?.localStorage));
  };
  target?.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    target?.removeEventListener("storage", onStorage);
  };
}

export function isAgentProviderEnabled(kind: string, prefs: AgentPreferences): boolean {
  if (!prefs.enabled) return false;
  const canonical = canonicalAgentKind(kind);
  if (!canonical) return false;
  return !prefs.disabledProviders.includes(canonical);
}

export function setAgentProviderEnabled(
  prefs: AgentPreferences,
  kind: string,
  enabled: boolean,
): AgentPreferences {
  const canonical = canonicalAgentKind(kind);
  if (!canonical) return prefs;
  const next = new Set(prefs.disabledProviders);
  if (enabled) next.delete(canonical);
  else next.add(canonical);
  return normalizeAgentPreferences({
    ...prefs,
    disabledProviders: [...next],
  });
}

export function isAgentOccupantEnabled(
  agent: SessionAgentOccupant | undefined,
  prefs: AgentPreferences,
): agent is SessionAgentOccupant {
  if (!agent || !prefs.enabled) return false;
  return isAgentProviderEnabled(agent.kind, prefs);
}

export function isAgentVisibleInAgentsView(
  agent: SessionAgentOccupant | undefined,
  prefs: AgentPreferences,
  includeSubagentsOverride?: boolean,
): agent is SessionAgentOccupant {
  if (!isAgentOccupantEnabled(agent, prefs)) return false;
  const showSub = includeSubagentsOverride ?? prefs.showSubagents;
  if (!showSub && isSubagentRole(agent.role)) return false;
  return true;
}

/**
 * Returns the ordered list of built-in provider slugs plus any dynamically
 * observed custom provider slugs so Dashboard Settings adapts automatically
 * to future harnesses without requiring code changes.
 */
export function knownAgentProviderKinds(observedKinds: Iterable<string> = []): readonly string[] {
  const out = BUILTIN_AGENT_PROVIDERS.map((p) => p.kind);
  const seen = new Set(out);
  const extras: string[] = [];
  for (const raw of observedKinds) {
    const kind = canonicalAgentKind(raw);
    if (!kind || seen.has(kind)) continue;
    seen.add(kind);
    extras.push(kind);
  }
  extras.sort();
  return Object.freeze([...out, ...extras]);
}
