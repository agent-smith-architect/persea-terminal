import { boundedFetch } from "./bounded_fetch";
import { refreshCSRFToken } from "./csrf_refresh";
import { parseWorkspaceRecord, type WorkspaceRecord } from "./workspace_api";

const SESSION_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const EPHEMERAL_PREFIX = "persea-ephem-";
const ATTACH_SHADOW_PREFIX = "persea-attach-";

const RENAME_MESSAGES = {
  invalid_name: "This session name is not allowed for this realm.",
  name_taken: "Another tmux session already uses this name on this server.",
  is_ephemeral: "Use Keep to give a quick shell a permanent tmux name.",
  session_gone: "This tmux session is no longer running.",
  not_permitted: "Renaming this session is not permitted.",
  broker_unavailable: "The tmux broker is temporarily unavailable.",
  server_unavailable: "The tmux server could not be inspected.",
  rename_failed: "Could not rename the tmux session. Try again.",
  invalid_request: "Invalid session rename request.",
} as const;

export type SessionRenameErrorCode = keyof typeof RENAME_MESSAGES;

export type SkippedRenamedWorkspace = Readonly<{
  workspaceId: string;
  name: string;
}>;

export type SessionRenameSuccess = Readonly<{
  ok: true;
  realm: string;
  server: string;
  oldName: string;
  name: string;
  sessionId: string;
  updatedWorkspaces: readonly WorkspaceRecord[];
  skippedWorkspaces: readonly SkippedRenamedWorkspace[];
  workspaceSyncFailed: boolean;
}>;

export type SessionRenameFailure = Readonly<{
  ok: false;
  code: SessionRenameErrorCode;
  message: string;
}>;

export type SessionRenameOutcome = SessionRenameSuccess | SessionRenameFailure;

export function sessionRenameErrorCode(code: string): SessionRenameErrorCode {
  const trimmed = code.trim();
  return Object.hasOwn(RENAME_MESSAGES, trimmed) ? trimmed as SessionRenameErrorCode : "rename_failed";
}

export function sessionRenameFailureMessage(code: string): string {
  return RENAME_MESSAGES[sessionRenameErrorCode(code)];
}

const LOCAL_NAME_FORMAT_MESSAGE = "Use 1 to 64 letters, digits, hyphens, or underscores, starting with a letter or digit.";

export function validateTmuxSessionName(raw: string): string | undefined {
  const name = raw.trim();
  if (!SESSION_NAME_RE.test(name) || name.startsWith(EPHEMERAL_PREFIX) || name.startsWith(ATTACH_SHADOW_PREFIX)) {
    return LOCAL_NAME_FORMAT_MESSAGE;
  }
  return undefined;
}

type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export async function renameSession(
  handle: string,
  rawName: string,
  fetcher: FetchLike = boundedFetch,
): Promise<SessionRenameOutcome> {
  const name = rawName.trim();
  const validationErr = validateTmuxSessionName(name);
  if (validationErr) {
    return Object.freeze({ ok: false, code: "invalid_name", message: validationErr });
  }
  try {
    const token = await refreshCSRFToken(undefined, fetcher);
    const response = await fetcher("/api/sessions/rename", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Persea-CSRF": token,
      },
      body: JSON.stringify({ handle, name }),
      cache: "no-store",
      credentials: "same-origin",
    });
    if (!response.ok) {
      let code: SessionRenameErrorCode = "rename_failed";
      try {
        const body = await response.json() as { code?: unknown };
        if (typeof body?.code === "string") code = sessionRenameErrorCode(body.code);
      } catch {
        // non-JSON refusal
      }
      return Object.freeze({ ok: false, code, message: sessionRenameFailureMessage(code) });
    }
    const body = await response.json() as Record<string, unknown>;
    if (
      typeof body.realm !== "string" || !body.realm
      || typeof body.server !== "string" || !body.server
      || typeof body.old_name !== "string" || !body.old_name
      || typeof body.name !== "string" || !body.name
      || typeof body.session_id !== "string" || !body.session_id
    ) {
      return Object.freeze({ ok: false, code: "rename_failed", message: RENAME_MESSAGES.rename_failed });
    }
    const updatedWorkspaces: WorkspaceRecord[] = [];
    if (Array.isArray(body.updated_workspaces)) {
      for (let i = 0; i < body.updated_workspaces.length; i += 1) {
        try {
          updatedWorkspaces.push(parseWorkspaceRecord(body.updated_workspaces[i], `rename.updated_workspaces[${i}]`));
        } catch {
          // ignore malformed workspace entry
        }
      }
    }
    const skippedWorkspaces: SkippedRenamedWorkspace[] = [];
    if (Array.isArray(body.skipped_workspaces)) {
      for (const item of body.skipped_workspaces) {
        if (item && typeof item === "object" && !Array.isArray(item)) {
          const rec = item as Record<string, unknown>;
          if (typeof rec.workspace_id === "string" && typeof rec.name === "string") {
            skippedWorkspaces.push(Object.freeze({ workspaceId: rec.workspace_id, name: rec.name }));
          }
        }
      }
    }
    return Object.freeze({
      ok: true,
      realm: body.realm,
      server: body.server,
      oldName: body.old_name,
      name: body.name,
      sessionId: body.session_id,
      updatedWorkspaces: Object.freeze(updatedWorkspaces),
      skippedWorkspaces: Object.freeze(skippedWorkspaces),
      workspaceSyncFailed: body.workspace_sync_failed === true,
    });
  } catch {
    return Object.freeze({ ok: false, code: "broker_unavailable", message: RENAME_MESSAGES.broker_unavailable });
  }
}
