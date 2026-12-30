import {
  renameSession,
  sessionRenameErrorCode,
  sessionRenameFailureMessage,
  validateTmuxSessionName,
} from "../src/session_rename_client";

function fail(message: string): never {
  throw new Error(message);
}

function equal<T>(actual: T, expected: T, label: string): void {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    fail(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

async function run(): Promise<void> {
  // Local tmux session name validation matches broker policy.
  equal(validateTmuxSessionName("alpha-1_ok"), undefined, "valid name");
  equal(validateTmuxSessionName("  alpha  "), undefined, "trimmed valid name");
  equal(typeof validateTmuxSessionName(""), "string", "empty rejected");
  equal(typeof validateTmuxSessionName("-leading-dash"), "string", "leading dash rejected");
  equal(typeof validateTmuxSessionName("bad:name"), "string", "colon rejected");
  equal(typeof validateTmuxSessionName("persea-ephem-1234"), "string", "ephemeral prefix rejected");
  equal(typeof validateTmuxSessionName("persea-attach-1234"), "string", "shadow prefix rejected");
  equal(typeof validateTmuxSessionName("a".repeat(65)), "string", "overlong name rejected");

  equal(sessionRenameErrorCode("name_taken"), "name_taken", "known code preserved");
  equal(sessionRenameErrorCode("unknown_code"), "rename_failed", "unknown code falls back");
  equal(sessionRenameFailureMessage("is_ephemeral").includes("Keep"), true, "ephemeral guidance mentions Keep");

  // Client validation fails locally without issuing HTTP requests.
  let called = 0;
  const localReject = await renameSession("h1", "bad name", async () => {
    called += 1;
    return new Response("unexpected", { status: 500 });
  });
  equal(localReject.ok, false, "invalid name fails locally");
  equal(called, 0, "no network call for invalid name");

  // Mock CSRF cookie + fetch for server responses.
  const prevDoc = (globalThis as { document?: unknown }).document;
  (globalThis as { document: { cookie: string } }).document = {
    cookie: `__Host-persea-terminal-csrf=${"w".repeat(43)}`,
  };
  try {
    // Refusal with JSON code.
    const conflict = await renameSession("h1", "taken", async (input, init) => {
      const url = String(input);
      if (url === "/api/csrf") return new Response(null, { status: 204 });
      equal(url, "/api/sessions/rename", "rename endpoint");
      equal(init?.method, "POST", "POST method");
      return new Response(JSON.stringify({ code: "name_taken", error: "exists" }), {
        status: 409,
        headers: { "Content-Type": "application/json" },
      });
    });
    equal(conflict.ok, false, "conflict fails");
    if (!conflict.ok) {
      equal(conflict.code, "name_taken", "conflict code mapped");
      equal(conflict.message, sessionRenameFailureMessage("name_taken"), "conflict message mapped");
    }

    // Successful rename parses updated & skipped workspaces cleanly.
    const ok = await renameSession("h2", "worker-new", async (input, init) => {
      const url = String(input);
      if (url === "/api/csrf") return new Response(null, { status: 204 });
      const body = JSON.parse(String(init?.body ?? "{}")) as { handle?: string; name?: string };
      equal(body, { handle: "h2", name: "worker-new" }, "rename payload");
      return new Response(JSON.stringify({
        realm: "local",
        server: "default",
        old_name: "worker-old",
        name: "worker-new",
        session_id: "$9",
        updated_workspaces: [{
          workspace_id: "0123456789abcdef0123456789abcdef",
          name: "Alpha",
          normalized_name: "alpha",
          revision: 2,
          created_at: "2026-12-30T00:00:00Z",
          updated_at: "2026-12-30T00:01:00Z",
          tree: {
            kind: "leaf",
            session: { realm: "local", server: "default", name: "worker-new" },
            on_missing: "offer",
          },
        }],
        skipped_workspaces: [{ workspace_id: "fedcba9876543210fedcba9876543210", name: "Beta" }],
        workspace_sync_failed: false,
      }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
    equal(ok.ok, true, "rename succeeds");
    if (ok.ok) {
      equal(ok.oldName, "worker-old", "oldName");
      equal(ok.name, "worker-new", "new name");
      equal(ok.sessionId, "$9", "sessionId");
      equal(ok.updatedWorkspaces.length, 1, "one updated workspace");
      equal(ok.updatedWorkspaces[0]?.name, "Alpha", "updated workspace parsed");
      equal(ok.skippedWorkspaces, [{ workspaceId: "fedcba9876543210fedcba9876543210", name: "Beta" }], "skipped workspace parsed");
      equal(ok.workspaceSyncFailed, false, "sync succeeded");
    }
  } finally {
    if (prevDoc === undefined) delete (globalThis as { document?: unknown }).document;
    else (globalThis as { document?: unknown }).document = prevDoc;
  }

  console.log("session rename client unit tests: PASS");
}

run().catch((err) => {
  throw err;
});
