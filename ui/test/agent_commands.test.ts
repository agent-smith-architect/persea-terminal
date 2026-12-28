import { agentCommandsToWire, parseAgentCommands, saveAgentCommand, syncAgentCommands } from "../src/agent_commands";
import { validateForkCommandPrefix, validateLaunchCommandWord, type ForkSupportedProvider } from "../src/agent_catalog";
import {
  AGENT_PREFS_STORAGE_KEY,
  DEFAULT_AGENT_PREFERENCES,
  ephemeralLaunchProviders,
  readAgentPreferences,
  setAgentLaunchCommand,
  setAgentProviderEnabled,
  writeAgentPreferences,
} from "../src/agent_preferences";
import { OPERATOR_PREFERENCES_HINT_KEY, OperatorPreferencesService } from "../src/operator_preferences";

declare const require: (id: string) => any;
declare const process: { exitCode: number; cwd(): string };
const fs = require("node:fs");
const path = require("node:path");

function same(actual: unknown, expected: unknown, message: string): void {
  const text = (value: unknown): string | undefined => JSON.stringify(value, (_key, item: unknown) =>
    item && typeof item === "object" && !Array.isArray(item) ? Object.fromEntries(Object.entries(item).sort(([x], [y]) => x < y ? -1 : 1)) : item);
  const a = text(actual); const b = text(expected);
  if (a !== b) throw new Error(`${message}: ${a} !== ${b}`);
}

class Device implements Pick<Storage, "getItem" | "setItem" | "removeItem"> {
  readonly values = new Map<string, string>();
  constructor(commands?: Readonly<{ launch?: Record<string, string>; fork?: Record<string, string> }>) {
    if (commands) this.values.set(AGENT_PREFS_STORAGE_KEY, JSON.stringify({ launchCommand: commands.launch ?? {}, forkCommandPrefix: commands.fork ?? {} }));
  }
  full = false;
  getItem(key: string): string | null { return this.values.get(key) ?? null; }
  setItem(key: string, value: string): void {
    if (this.full) throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
    this.values.set(key, value);
  }
  removeItem(key: string): void { this.values.delete(key); }
  // The page of one browser: launchers read its storage through `window`.
  use(): this {
    (globalThis as { window?: unknown }).window = { localStorage: this, addEventListener: () => undefined, removeEventListener: () => undefined };
    return this;
  }
  commands(): unknown {
    const prefs = readAgentPreferences();
    return { launch: prefs.launchCommand, fork: prefs.forkCommandPrefix };
  }
}

type Wire = { launch: Record<string, string>; fork: Record<string, string> };

// The front door's rules: a strong revision, and an omitted field is kept.
class Server {
  record: Record<string, unknown> = {
    version: 1, theme: "default", font_size: null, composer_font_size: 11, terminal_position: "top-center",
    terminal_font: "persea-mono", default_session: null, new_session_size: { mode: "server" }, start_workspace_id: null,
    agent_commands: null,
  };
  revision = 0;
  puts: Record<string, unknown>[] = [];
  beforePut?: () => void;
  held?: Promise<void>;
  failPuts = 0;
  constructor(commands?: Wire | "unsupported") {
    if (commands === "unsupported") delete this.record.agent_commands;
    else if (commands) { this.record.agent_commands = commands; this.revision = 1; }
  }
  save(commands: Wire): void { this.record.agent_commands = commands; this.revision += 1; }
  service(storage: Device): OperatorPreferencesService {
    return new OperatorPreferencesService({ fetch: this.fetch, csrf: () => "csrf-token", storage });
  }
  readonly fetch = async (_input: string, init: RequestInit): Promise<Response> => {
    const answer = (status: number): Response => new Response(
      JSON.stringify({ ...this.record, revision: this.revision, stored: this.revision > 0, available: true }),
      { status, headers: { "Content-Type": "application/json", ETag: `"${this.revision}"` } },
    );
    if (init.method !== "PUT") return answer(200);
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    this.puts.push(body);
    const intervene = this.beforePut; this.beforePut = undefined; intervene?.();
    await this.held;
    if (this.failPuts > 0) { this.failPuts -= 1; return new Response("busy", { status: 503 }); }
    if (Object.keys(body).some((key) => !(key in this.record))) return new Response("invalid", { status: 400 });
    if (new Headers(init.headers).get("If-Match") !== `"${this.revision}"`) return answer(412);
    this.record = { ...this.record, ...body };
    this.revision += 1;
    return answer(200);
  };
}

const settle = async (): Promise<void> => { for (let i = 0; i < 12; i += 1) await new Promise((resolve) => setTimeout(resolve, 0)); };
async function open(server: Server, device: Device): Promise<OperatorPreferencesService> {
  device.use();
  const service = server.service(device);
  syncAgentCommands(service);
  await service.load();
  await settle();
  return service;
}

const cases: Record<string, () => Promise<void> | void> = {
  "the browser and the front door accept the same commands"() {
    const law = JSON.parse(fs.readFileSync(path.join(process.cwd(), "..", "internal", "frontdoor", "testdata", "agent_command_law.json"), "utf8")) as {
      launch: { value: string; valid: boolean }[]; fork: { provider: ForkSupportedProvider; value: string; valid: boolean }[];
      commands: { value: unknown; valid: boolean }[];
    };
    // Text from a person is trimmed first; the record holds the trimmed form.
    for (const { value, valid } of law.launch) {
      const checked = validateLaunchCommandWord(value);
      same(checked.ok && checked.value === value, valid, `launch ${JSON.stringify(value)}`);
    }
    for (const { provider, value, valid } of law.fork) {
      const checked = validateForkCommandPrefix(value, provider);
      same(checked.ok && checked.value === value, valid, `fork ${provider} ${JSON.stringify(value)}`);
    }
    // What the front door refuses, the browser can neither keep nor send.
    for (const { value, valid } of law.commands) {
      let kept = true;
      try { same(agentCommandsToWire(parseAgentCommands(value)!), value, "kept"); } catch { kept = false; }
      same(kept, valid, `commands ${JSON.stringify(value)}`);
    }
  },

  "a stored entry that this release would not run is left out"() {
    same(parseAgentCommands({
      launch: { claude: "my-claude", codex: "codex; id", grok_build: "grok-fast", other: "x" },
      fork: { claude: "claude --dangerously-skip-permissions", codex: "codex --profile review" },
    }), { launch: { claude: "my-claude", "grok-build": "grok-fast" }, fork: { codex: "codex --profile review" } }, "parsed commands");
    same([parseAgentCommands(null), parseAgentCommands("text"), parseAgentCommands({ launch: {} })], [null, undefined, undefined], "unusable values");
  },

  "the first device uploads once and every later device receives the same commands"() {
    return (async () => {
      const server = new Server();
      const laptop = new Device({ launch: { claude: "my-claude", "grok-build": "grok-fast" }, fork: { codex: "codex --profile review" } });
      await open(server, laptop);
      const uploaded = { launch: { claude: "my-claude", grok_build: "grok-fast" }, fork: { codex: "codex --profile review" } };
      same(server.record.agent_commands, uploaded, "uploaded commands");
      same(server.puts.length, 1, "uploads");

      const phone = new Device({ launch: { claude: "old-claude", codex: "codex-fast" } });
      await open(server, phone);
      same(phone.commands(), { launch: { claude: "my-claude", "grok-build": "grok-fast" }, fork: { codex: "codex --profile review" } }, "phone commands");
      same(server.puts.length, 1, "the second device must not upload");
    })();
  },

  async "a device without commands writes nothing"() {
    const server = new Server();
    await open(server, new Device());
    same([server.puts.length, server.record.agent_commands], [0, null], "writes");
  },

  async "cleared commands stay cleared on a device that still holds older ones"() {
    const server = new Server({ launch: {}, fork: {} });
    const device = new Device({ launch: { claude: "old-claude" } });
    await open(server, device);
    same([device.commands(), server.puts.length], [{ launch: {}, fork: {} }, 0], "device commands and writes");
  },

  async "an older front door keeps commands on the device and other saves working"() {
    const server = new Server("unsupported");
    const device = new Device({ launch: { claude: "my-claude" } });
    const service = await open(server, device);
    same(server.puts.length, 0, "no upload to a front door without the field");
    same(await saveAgentCommand(service, { group: "launch", provider: "codex", value: "codex-fast" }), "device", "outcome");
    same(device.commands(), { launch: { claude: "my-claude", codex: "codex-fast" }, fork: {} }, "device commands");
    same(await service.update({ theme: "dracula" }), "saved", "theme save");
  },

  async "other saves leave the stored commands to the server"() {
    const server = new Server({ launch: { claude: "my-claude" }, fork: {} });
    const service = await open(server, new Device());
    same(await service.update({ theme: "dracula" }), "saved", "theme save");
    same(["agent_commands" in server.puts[0]!, server.record.agent_commands], [false, { launch: { claude: "my-claude" }, fork: {} }], "theme request");
  },

  async "quick edits and an edit on another device all survive"() {
    const server = new Server({ launch: { claude: "my-claude" }, fork: {} });
    const device = new Device();
    const service = await open(server, device);
    server.beforePut = () => server.save({ launch: { claude: "my-claude", antigravity: "my-agy" }, fork: {} });
    const outcomes = await Promise.all([
      saveAgentCommand(service, { group: "launch", provider: "codex", value: "codex-fast" }),
      saveAgentCommand(service, { group: "fork", provider: "claude", value: "claude --model opus" }),
      saveAgentCommand(service, { group: "launch", provider: "claude", value: "" }),
    ]);
    await settle();
    same(outcomes, ["shared", "shared", "shared"], "outcomes");
    same(server.record.agent_commands, { launch: { codex: "codex-fast", antigravity: "my-agy" }, fork: { claude: "claude --model opus" } }, "server commands");
    same(device.commands(), { launch: { codex: "codex-fast", antigravity: "my-agy" }, fork: { claude: "claude --model opus" } }, "device commands");
  },

  async "a delayed save never replaces a newer edit of the same command"() {
    const server = new Server({ launch: { claude: "my-claude" }, fork: {} });
    const device = new Device();
    const service = await open(server, device);
    // Another device moves the record on while the first save is on its way.
    server.beforePut = () => server.save({ launch: { claude: "my-claude", codex: "codex-fast" }, fork: {} });
    let release = (): void => undefined;
    server.held = new Promise((resolve) => { release = resolve; });
    const first = saveAgentCommand(service, { group: "launch", provider: "claude", value: "first-claude" });
    await settle();
    const second = saveAgentCommand(service, { group: "launch", provider: "claude", value: "second-claude" });
    release();
    same(await Promise.all([first, second]), ["superseded", "shared"], "outcomes");
    await settle();
    same(server.record.agent_commands, { launch: { claude: "second-claude", codex: "codex-fast" }, fork: {} }, "server commands");
    same(device.commands(), { launch: { claude: "second-claude", codex: "codex-fast" }, fork: {} }, "device commands");
    same(server.puts.length, 2, "the older save is not sent again");
  },

  async "a save gives way to another device that changed the same command first"() {
    const server = new Server({ launch: { claude: "my-claude" }, fork: {} });
    const device = new Device();
    const service = await open(server, device);
    server.beforePut = () => server.save({ launch: { claude: "their-claude" }, fork: {} });
    same(await saveAgentCommand(service, { group: "launch", provider: "claude", value: "late-claude" }), "replaced", "outcome");
    same([device.commands(), server.puts.length], [{ launch: { claude: "their-claude" }, fork: {} }, 1], "device commands and writes");
  },

  async "a queued conflict retry rechecks whether another device changed the same command"() {
    const server = new Server({ launch: {}, fork: {} });
    const device = new Device();
    const service = await open(server, device);
    // Put 1 (Claude) conflicts against another device's Antigravity save, so
    // it queues a retry behind Put 2 (Codex). Before Put 2 hits the server,
    // the other device saves Claude. Put 1's already-queued retry must abort
    // without overwriting the other device's Claude command.
    server.beforePut = () => {
      server.save({ launch: { antigravity: "their-agy" }, fork: {} });
      server.beforePut = () => server.save({ launch: { antigravity: "their-agy", claude: "their-claude" }, fork: {} });
    };
    const outcomes = await Promise.all([
      saveAgentCommand(service, { group: "launch", provider: "claude", value: "our-claude" }),
      saveAgentCommand(service, { group: "launch", provider: "codex", value: "our-codex" }),
    ]);
    await settle();
    same(outcomes, ["replaced", "shared"], "outcomes");
    same(server.record.agent_commands, { launch: { antigravity: "their-agy", claude: "their-claude", codex: "our-codex" }, fork: {} }, "server commands");
    same(device.commands(), { launch: { antigravity: "their-agy", claude: "their-claude", codex: "our-codex" }, fork: {} }, "device commands");
    same(server.puts.length, 3, "queued Claude retry sent no PUT");
  },

  async "a device whose storage is full still uses the shared commands"() {
    const server = new Server({ launch: { claude: "my-claude" }, fork: {} });
    const device = new Device({ launch: { claude: "old-claude" } });
    device.full = true;
    const service = await open(server, device);
    same(device.commands(), { launch: { claude: "my-claude" }, fork: {} }, "commands that the server sent");
    same(await saveAgentCommand(service, { group: "launch", provider: "codex", value: "codex-fast" }), "shared", "outcome");
    same(device.commands(), { launch: { claude: "my-claude", codex: "codex-fast" }, fork: {} }, "commands after a save");
    // A storage that is passed in answers for itself.
    same(readAgentPreferences(new Device({ launch: { claude: "other-claude" } })).launchCommand, { claude: "other-claude" }, "another storage");
    // Another tab found room and saved: its text is the newer one.
    device.values.set(AGENT_PREFS_STORAGE_KEY, JSON.stringify({ launchCommand: { claude: "tab-claude" } }));
    same(device.commands(), { launch: { claude: "tab-claude" }, fork: {} }, "commands from another tab");
    device.full = false;
    writeAgentPreferences(setAgentLaunchCommand(readAgentPreferences(), "claude", "stored-claude"));
    same(JSON.parse(device.getItem(AGENT_PREFS_STORAGE_KEY)!).launchCommand, { claude: "stored-claude" }, "stored once there is room");
  },

  async "a browser that blocks storage keeps the shared commands for the page"() {
    const server = new Server({ launch: { claude: "my-claude" }, fork: {} });
    (globalThis as { window?: unknown }).window = {
      get localStorage(): Storage { throw new DOMException("denied", "SecurityError"); },
      addEventListener: () => undefined, removeEventListener: () => undefined,
    };
    const service = server.service(new Device());
    syncAgentCommands(service);
    await service.load();
    same([readAgentPreferences().launchCommand, readAgentPreferences(null).launchCommand], [{ claude: "my-claude" }, { claude: "my-claude" }], "commands");
  },

  async "a save is visible on the device before the server answers"() {
    const server = new Server({ launch: {}, fork: {} });
    const device = new Device();
    const service = await open(server, device);
    const pending = saveAgentCommand(service, { group: "launch", provider: "claude", value: "my-claude" });
    same(device.commands(), { launch: { claude: "my-claude" }, fork: {} }, "device commands");
    await pending;
  },

  async "a failed upload does not turn later saves into page-only ones"() {
    const server = new Server();
    server.failPuts = 1;
    const service = await open(server, new Device({ launch: { claude: "my-claude" } }));
    same(service.snapshot().status, "ready", "status");
    same(server.record.agent_commands, { launch: { claude: "my-claude" }, fork: {} }, "uploaded on the next attempt");
    same(await service.update({ theme: "dracula" }), "saved", "theme save");
  },

  async "uploads stop after three failures"() {
    const server = new Server();
    server.failPuts = 99;
    const device = new Device({ launch: { claude: "my-claude" } });
    await open(server, device);
    await settle();
    same([server.puts.length, device.commands()], [3, { launch: { claude: "my-claude" }, fork: {} }], "uploads and device commands");
  },

  async "a save of commands signals other tabs of the browser"() {
    const server = new Server({ launch: {}, fork: {} });
    const device = new Device();
    const service = await open(server, device);
    const before = device.getItem(OPERATOR_PREFERENCES_HINT_KEY);
    await saveAgentCommand(service, { group: "launch", provider: "claude", value: "my-claude" });
    if (device.getItem(OPERATOR_PREFERENCES_HINT_KEY) === before) throw new Error("the stored hint did not change, so no storage event fires");
    same(new OperatorPreferencesService({ fetch: server.fetch, storage: device }).snapshot().status, "hint", "the hint must stay readable");
  },

  "less common agents are offered once they have a command"() {
    new Device().use();
    same(ephemeralLaunchProviders(DEFAULT_AGENT_PREFERENCES), ["claude", "codex", "antigravity"], "defaults");
    const withCursor = writeAgentPreferences(setAgentLaunchCommand(DEFAULT_AGENT_PREFERENCES, "cursor", "cursor-agent"));
    same(ephemeralLaunchProviders(withCursor), ["claude", "codex", "antigravity", "cursor"], "with a command");
    same(ephemeralLaunchProviders(setAgentProviderEnabled(withCursor, "cursor", false)), ["claude", "codex", "antigravity"], "turned off");
  },
};

const keepAlive = setInterval(() => {}, 1_000);
void (async () => {
  for (const [name, run] of Object.entries(cases)) {
    try { await run(); } catch (error) { throw new Error(`${name}: ${(error as Error).message}`); }
  }
  console.log(`agent commands: ${Object.keys(cases).length} cases passed`);
})().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => clearInterval(keepAlive));
