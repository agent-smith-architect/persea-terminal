import {
  ephemeralDraftScope,
  ephemeralErrorMessage,
  ephemeralServerStatus,
  formatEphemeralPath,
  parseEphemeralAuthority,
  parseEphemeralShellRecord,
  syntheticInventoryForEphemeral,
  type EphemeralListResult,
} from "../src/quick_shell_client";
import { clampQuickShellSize, parseQuickShellPrefs } from "../src/quick_shell_drawer";

function fail(message: string): never {
  throw new Error(message);
}

function equal<T>(actual: T, expected: T, label: string): void {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    fail(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

function assert(condition: unknown, label: string): asserts condition {
  if (!condition) fail(label);
}

const sampleAuth = {
  realm: "local",
  server: "default",
  uid: 1000,
  selector_kind: "socket_name",
  selector_value: "default",
  boot_id: "boot-1",
  server_pid: 101,
  server_start: 202,
  session_id: "$7",
  session_created: 1700000000,
};

// Authority & record parsing fail closed on malformed shapes.
equal(parseEphemeralAuthority(null), undefined, "null authority rejected");
equal(parseEphemeralAuthority({ ...sampleAuth, session_id: "" }), undefined, "empty session_id rejected");
const parsedAuth = parseEphemeralAuthority(sampleAuth);
assert(parsedAuth !== undefined, "valid authority parses");
equal(
  ephemeralDraftScope(parsedAuth),
  JSON.stringify(["local", "default", "socket_name", "default", "boot-1", "$7", 1000, 101, 202, 1700000000]),
  "draftScope canonical tuple",
);

equal(parseEphemeralShellRecord({ realm: "local" }), undefined, "partial record rejected");
equal(
  parseEphemeralShellRecord({
    realm: "other",
    server: "default",
    name: "persea-ephem-0123456789abcdef",
    session_id: "$7",
    authority: sampleAuth,
    handle: "H1",
  }),
  undefined,
  "mismatched realm vs authority must fail closed",
);

const rec = parseEphemeralShellRecord({
  realm: "local",
  server: "default",
  name: "persea-ephem-0123456789abcdef",
  session_id: "$7",
  authority: sampleAuth,
  handle: "HANDLE_TOKEN_1",
  pane_path: "/srv/work/projects/sample-app",
  pane_command: "bash",
  busy: false,
  can_stage_images: true,
  unified: { state: "adoptable" },
  expires_at: 1800000000000,
});
assert(rec !== undefined, "valid shell record parses");
equal(rec.handle, "HANDLE_TOKEN_1", "handle preserved");
equal(rec.canStageImages, true, "canStageImages preserved");
equal(rec.busy, false, "busy preserved");
equal(rec.unified?.state, "adoptable", "adoptable unified projection preserved for post-restart recovery");

const healthyList: EphemeralListResult = Object.freeze({
  shells: Object.freeze([rec]),
  realms: Object.freeze([
    Object.freeze({
      name: "local",
      status: "ok",
      servers: Object.freeze([Object.freeze({ label: "default", status: "ok" })]),
    }),
  ]),
  imageUpload: true,
});

// Healthy inventory wraps active ephemeral shells and preserves unified state.
const invActive = syntheticInventoryForEphemeral(healthyList, "local", "default");
const firstRealm = invActive.realms[0];
assert(firstRealm !== undefined, "active inventory has realm");
const firstServer = firstRealm.servers[0];
assert(firstServer !== undefined, "active inventory has server");
const firstSession = firstServer.sessions[0];
assert(firstSession !== undefined, "active inventory has session");
equal(firstSession.draftScope, rec.draftScope, "session draftScope matches");
equal(firstSession.handles.control, "HANDLE_TOKEN_1", "session control handle matches");
equal(firstSession.unified?.state, "adoptable", "synthetic inventory preserves adoptable state");

// Healthy empty server reports status "ok" so UnifiedPaneController proves session_gone.
const healthyEmptyList: EphemeralListResult = Object.freeze({
  shells: Object.freeze([]),
  realms: Object.freeze([
    Object.freeze({
      name: "local",
      status: "ok",
      servers: Object.freeze([Object.freeze({ label: "default", status: "ok" })]),
    }),
  ]),
  imageUpload: false,
});
equal(ephemeralServerStatus(healthyEmptyList, "local", "default"), "ok", "healthy server reports ok");
const invEmpty = syntheticInventoryForEphemeral(healthyEmptyList, "local", "default");
const emptyRealm = invEmpty.realms[0];
assert(emptyRealm !== undefined, "empty inventory has realm");
const emptyServer = emptyRealm.servers[0];
assert(emptyServer !== undefined, "empty inventory has server");
equal(emptyServer.status, "ok", "healthy empty server stays ok");
equal(emptyServer.sessions.length, 0, "healthy empty server has 0 sessions");

// Transient realm/server error MUST NOT fabricate status "ok" (prevents false "Quick shell ended").
const faultedList: EphemeralListResult = Object.freeze({
  shells: Object.freeze([]),
  realms: Object.freeze([
    Object.freeze({ name: "local", status: "error", servers: Object.freeze([]) }),
  ]),
  imageUpload: false,
});
equal(ephemeralServerStatus(faultedList, "local", "default"), "error", "errored realm fails closed as error");
const invFaulted = syntheticInventoryForEphemeral(faultedList, "local", "default");
const faultedRealm = invFaulted.realms[0];
assert(faultedRealm !== undefined, "faulted inventory has realm");
const faultedServer = faultedRealm.servers[0];
assert(faultedServer !== undefined, "faulted inventory has server");
equal(faultedRealm.error, "unavailable", "faulted realm carries error");
equal(faultedServer.status, "error", "faulted server is NOT fabricated as ok");

// Missing realm/server status also fails closed as error.
const missingStatusList: EphemeralListResult = Object.freeze({
  shells: Object.freeze([]),
  realms: Object.freeze([]),
  imageUpload: false,
});
equal(ephemeralServerStatus(missingStatusList, "local", "default"), "error", "missing realm fails closed");

// Path formatter & context-aware closed error copy.
equal(formatEphemeralPath(undefined), "", "undefined path formats empty");
equal(formatEphemeralPath("/"), "/", "root path preserved");
equal(formatEphemeralPath("/home/user"), "/home/user", "two-segment path preserved");
equal(formatEphemeralPath("/srv/work/projects/sample-app/"), "\u2026/projects/sample-app", "long path truncated");
assert(/quick shell limit/i.test(ephemeralErrorMessage("at_capacity", "create")), "create at_capacity mentions quick shell limit");
assert(/session limit/i.test(ephemeralErrorMessage("at_capacity", "promote")), "promote at_capacity mentions session limit");
assert(/slot limit/i.test(ephemeralErrorMessage("slots_exhausted", "create")), "slots_exhausted mentions slot limit");
assert(/already exists/i.test(ephemeralErrorMessage("name_taken", "promote")), "name_taken message");
assert(/failed/i.test(ephemeralErrorMessage("unknown_code_xyz")), "unknown code fallback");

// Dock & size preference clamping.
equal(clampQuickShellSize("bottom", 10), 25, "bottom min clamped");
equal(clampQuickShellSize("bottom", 95), 75, "bottom max clamped");
equal(clampQuickShellSize("right", 12), 30, "right min clamped");
equal(clampQuickShellSize("right", 99), 80, "right max clamped");
equal(parseQuickShellPrefs(null), { dock: "bottom", bottomPct: 42, rightPct: 45 }, "default prefs");
equal(parseQuickShellPrefs('{"dock":"right","bottomPct":60,"rightPct":55}'), { dock: "right", bottomPct: 60, rightPct: 55 }, "stored prefs");
equal(parseQuickShellPrefs("{bad json"), { dock: "bottom", bottomPct: 42, rightPct: 45 }, "malformed prefs fall back");

console.log("quick shell client & prefs unit tests: PASS");
