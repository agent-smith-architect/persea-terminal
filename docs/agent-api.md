# Agent API and CLI

Persea Terminal includes a built-in HTTP API (`/api/agent/v1/...`) and CLI subcommand (`persea-terminal agent`) so coding agents or automation scripts can inspect the live dashboard, navigate saved workflows, read terminal output, wait for prompts, and send guarded input to tmux sessions — with **no extra daemon or MCP server**.

## Security model

Every agent operation runs inside the same single-operator security boundary as the browser UI and respects the same tmux invariants:

1. **Two authenticated access paths:**
   - **Tailscale HTTPS (always available):** `/api/agent/v1/...` sits behind the existing front-door `s.secure` boundary (`Tailscale-User-Login` matching `ingress.operator_login`, `CanonicalHost`, same-origin `Origin` and `Sec-Fetch-Site` checks, and the `__Host-persea-terminal-csrf` double-submit token via `GET /api/csrf`).
   - **Local `AF_UNIX` agent socket (opt-in, disabled by default):** When `front.agent_api.enabled` is set to `true` in `/etc/persea-terminal/host.json`, the front door also serves `/api/agent/v1/...` on `/var/lib/persea-terminal-agent/agent.sock` (mode `0600` when only the front user is allowed, or `0660` inside a `2710` `front.user:front.group` directory when additional host UIDs are allowed). Every connection is authenticated via `SO_PEERCRED` against `allowed_uids`. Realm-scoped routes (`overview`, `describe`, `snapshot`, `agent-sessions`, `workflows`, `sessions/{realm}/...`, `occupancy-notify`) are strictly scoped to realms whose `broker_uid` matches the caller's UID (multiple realms sharing the same Unix UID are mutually accessible to that UID; cross-UID access is denied). Operator-level shared clipboard (`/api/agent/v1/clipboard`) and review endpoints (`/api/agent/v1/reviews*`) remain shared across allowlisted host UIDs. Browser-only routes (`/api/session-metadata`, `/api/agent-takeover`, `/api/aliases`, etc.) are **not** mounted on the local Unix socket.
2. **Human always wins:**
   - Any WebSocket terminal keystroke from a human browser immediately clears active agent leases on that session and pauses agent writes for a 10-second quiet window (`409 human_active`).
   - Clicking **Take over** on a session card in the Dashboard immediately pauses agent writes for 10 minutes (`409 human_active`) until the operator clicks **Resume API** or the pause expires.
3. **Protection lock and trust boundary:**
   - Checking **Protect from agents (read-only)** on a session in the Dashboard (`PUT /api/session-metadata`) binds a protection lock to the session's full incarnation (surviving tmux renames) and blocks all agent writes (`403 session_protected`). If `session-metadata.json` fails to load or faults, agent writes fail closed (`503 session_metadata_unavailable`).
   - `/api/agent/v1/sessions/.../metadata` allows setting `protected: true` but refuses clearing `protected: true` to `false` (`403 session_protected`).
   - On the **local `AF_UNIX` agent socket**, `/api/session-metadata` and `/api/agent-takeover` are **not mounted**, so local host agents cannot unlock protected sessions or resume paused sessions at all. Over **Tailscale HTTPS**, `/api/agent/v1/...` refuses unlock as a safety rail, while any process running directly under the operator's own Tailscale device identity holds the same single-operator ingress authority as the operator's browser; use the local `AF_UNIX` socket when separating agent automation from the browser's unlock and resume authority.
4. **Atomic guarded input, zero resize, private stdin delivery:**
   - `POST /api/agent/v1/sessions/{realm}/{server}/{name}/input` delivers commands to tmux over `tmux source-file -` stdin (never putting input bytes in `/proc/<pid>/cmdline`), verifies the pinned session incarnation, synchronously re-verifies exact `session_id`/`session_created`/active window+pane and rejects `synchronize-panes`, copy/tree mode (`pane_in_mode`), dead panes, and input-disabled panes (`pane_input_off`), plus optional `expect_command` and `expect_normal_screen`, immediately before `send-keys -H`. When a multi-byte payload ends with CR (`enter: true`, `--key Enter`, or trailing `\r`), the front door pauses briefly (`200ms`) between delivering the body and delivering the trailing CR—re-checking session protection and human activity before CR—so interactive TUIs with paste-burst detection receive CR as a real submit keystroke. If the second step is aborted or fails after the body was delivered, the error response includes `"partial_delivery": true` and `"bytes_sent"` so callers inspect session output before retrying.
   - Agent writes are serialized per session incarnation so **Take over** and **Protect** wait for any earlier in-flight write to settle before returning `200 OK`, and a lost broker confirmation after dispatch returns `504 delivery_unknown` rather than pretending delivery was refused.
   - Agent calls never resize tmux windows or panes.
   - Audit logs record the caller identity, agent ID, target session, byte count, and outcome — never the input bytes themselves.

## Workflow and session metadata

To help both humans and agents understand what each session and workspace is for:

- **Workspaces (workflows):** Saved workspaces support optional `description` (up to 512 characters), `tags` (up to 16 lowercase `[a-z0-9][a-z0-9_-]{0,31}` tags), and per-pane leaf `role` (up to 64 characters). Workflow metadata is persisted in a sibling `workspace-metadata.json` sidecar so `workspaces.json` remains byte-compatible with older releases on rollback.
- **Session metadata:** Per-session `role` (up to 64 characters), `note` (up to 512 characters), `protected` (boolean), `revision`, and live `session_incarnation` are stored durably in `session-metadata.json` beside `aliases.json` inside the front door's `0700` state directory.
- **Live pane facts:** Each realm broker reports live `pane_command` (`#{pane_current_command}`), `pane_path` (`#{pane_current_path}`), and `alternate_screen` (`#{alternate_on}`) in inventory replies (fetched with per-invocation random sentinels so newlines or tabs in directory names never disrupt inventory framing).

## HTTP API reference (`/api/agent/v1/...`)

All endpoints return `Cache-Control: no-store` and `application/json`. Mutating endpoints over Tailscale HTTPS require `Content-Type: application/json`, `Origin: https://<canonical_host>`, `Sec-Fetch-Site: same-origin`, and `X-Persea-CSRF` matching the `__Host-persea-terminal-csrf` cookie obtained from `GET /api/csrf`.

| Method & Path | Purpose |
|---|---|
| `GET /api/agent/v1/overview` | Combined view of saved workflows belonging to allowed realms (with resolved live member status) and all live sessions across allowed realms (`pane_command`, `pane_path`, `alternate_screen`, `role`, `note`, `protected`, `agent_active`, `human_active`, `human_paused`, `alias`, `output_activity`, plus optional live coding-agent occupant metadata `agent`, `workspaces`, and `reference` — a durable `ag_...` handle that follows the conversation across terminal incarnations when registered, or an incarnation-pinned `persea:v1:...` token otherwise). Optional query params: `q=<substring>` (filters sessions and workflows), `agent=any\|<provider>` (filters to sessions with a live verified coding-agent occupant), `role=primary\|subagent\|worker\|ephemeral` (filters by occupant role), `workspace=<name\|id>` (filters to sessions belonging to a saved workspace), `preview=1` (includes up to 24 recent pane previews). |
| `GET /api/agent/v1/describe` | Read-only resolution for a short registry handle (`?ref=ag_...`) or legacy incarnation-pinned reference (`?ref=persea:v1:...`). Handles follow a conversation across terminal exits and re-entry; returns `status` (`live`, `ended`, `unknown`), `resolution` (`matched`, `moved_terminal`, `ambiguous`, `ended`, `evidence_incomplete`), user-editable `alias` & `description`, `first_seen_at`, `last_active_at`, `ended_at`, terminal/workspace visit history, and a shell-safe `snapshot_command` only when freshly corroborated and uniquely live. |
| `GET /api/agent/v1/snapshot` | Read-only conversation-guarded pane capture (`?ref=ag_...` or `?ref=persea:v1:...`, optional `visit=N`, `format=plain\|ansi`, `lines=1..5000`). Uses capability-negotiated broker-side `agent_snapshot` verification (live process corroboration before/after plus atomic tmux pre/post `@persea_agent` marker verification) so mid-capture conversation swaps fail closed (`409 conversation_changed`, `409 multiple_live_visits`, `410 agent_ended` / `stale_target`, `503 evidence_incomplete`, `503 agent_snapshot_unsupported` on older brokers during rolling upgrades). Note: tmux pane scrollback may still retain lines emitted by prior occupants before the current conversation started. |
| `GET /api/agent/v1/agent-sessions` | Paginated listing of durable live and past agent sessions (`status=live\|past\|all`, `kind`, `role`, `terminal`, `workspace`, `since`, `q`, `limit=1..100`, `cursor`). Scoped to matching broker UID over the local Unix socket. |
| `GET /api/agent/v1/agent-sessions/{handle}` | Full detail descriptor (including terminal visit timeline and workspace history) for one registered `ag_...` handle. |
| `PATCH /api/agent/v1/agent-sessions/{handle}` | Update an agent session's user-editable `alias` (max 80 chars) and/or `description` (max 512 chars), with optional `If-Match` revision guard (`409 revision_conflict`). |
| `POST /api/agent/v1/occupancy-notify` | Local Unix socket only (not mounted on HTTPS). Best-effort lifecycle hint from `persea-terminal agent mark` so short-lived sessions and generation-fenced clears reconcile promptly. |
| `GET /api/agent/v1/workflows` | List saved workspaces/workflows. |
| `POST /api/agent/v1/workflows` | Create a saved workflow (`version: 1`, `name`, `tree`, optional `description`, optional `tags`). |
| `PUT /api/agent/v1/workflows/{id}` | Update a workflow (`If-Match: "<revision>"`). |
| `DELETE /api/agent/v1/workflows/{id}` | Delete a saved workflow (`If-Match: "<revision>"`; tmux sessions remain running). |
| `GET /api/agent/v1/sessions/{realm}/{server}/{name}/snapshot` | Read-only pane capture. Query params: `format=plain\|ansi` (default `plain`), `lines=1..5000` (default `200`). Returns `realm`, `server`, `name`, `session_id`, `pane`, `width`, `height`, `alternate_on`, `pane_command`, `pane_path`, `frozen_at`, `lines`, `history_rows`, `truncated`, `format`, `text`. |
| `POST /api/agent/v1/sessions/{realm}/{server}/{name}/wait` | Bounded server-side wait until `match` (substring), `regex` (RE2, max 256 bytes), `expect_command`, `command_changed_from`, or `idle_ms` (max 30000) succeeds, or `timeout_ms` (default 10000, max 60000) expires. Optional `lines` (1..2000, default 200). Returns `matched`, `reason` (`match`, `command`, `idle`, `timeout`), `elapsed_ms`, `pane_command`, `pane_path`, `alternate_on`, `truncated`, `text`. |
| `POST /api/agent/v1/sessions/{realm}/{server}/{name}/input` | Send guarded input (`text`, `keys`, `enter`, optional `agent_id`, `expect_command`, `expect_normal_screen`). Max 4096 encoded bytes per call. Supported `keys` names: `enter`/`return`, `tab`, `escape`/`esc`, `backspace`, `space`, `up`, `down`, `left`, `right`, `home`, `end`, `pageup`, `pagedown`, `delete`, `ctrl-a`, `ctrl-b`, `ctrl-c`, `ctrl-d`, `ctrl-e`, `ctrl-k`, `ctrl-l`, `ctrl-r`, `ctrl-u`, `ctrl-w`, `ctrl-z`. Multi-byte payloads ending in CR pause briefly before sending CR so TUI paste-burst detectors flush the body first. Returns `200` on delivery, `403 session_protected`, `409 human_active`, `409 precondition_failed`, `410 stale_target`, or `504 delivery_unknown`/`enter_canceled`; if a split trailing CR fails or is aborted after the body was delivered, the error JSON includes `"partial_delivery": true` and `"bytes_sent"`. |
| `PUT /api/agent/v1/sessions/{realm}/{server}/{name}/metadata` | Set optional `role`, `note`, and/or `protected: true`. Clearing `protected` from `true` to `false` is refused with `403 session_protected`. |
| `POST /api/agent/v1/sessions` | Create a new tmux session (`realm`, `server`, `name`) subject to the realm broker's existing `session_create` policy. |
| `GET /api/agent/v1/clipboard` | List shared text clipboard clips and snippets. An item over 16 KiB has an empty `body` plus `body_bytes`, `body_sha256`, and `body_preview`. |
| `GET /api/agent/v1/clipboard/{id}/text` | Read one item's exact text as `text/plain`, whatever its size. Returns `404 clipboard_item_not_found` when it is absent or expired. |
| `POST /api/agent/v1/clipboard` | Add a shared text clipboard item (`body`, optional `kind`, `label`, `pinned`, `origin`). The JSON request can be up to 2 MiB + 64 KiB. |

### Browser-only coordination routes

Mounted on the Tailscale HTTPS handler only (never on the local Unix socket):

- `GET /api/session-metadata` — list persisted session roles, notes, and protection flags.
- `PUT /api/session-metadata` — update a session's `role`, `note`, and `protected` flag (including unlocking `protected: false`).
- `POST /api/agent-takeover` — pause agent writes for a session (`{ realm, server, name }`) or resume them (`{ realm, server, name, resume: true }`).
- `GET /api/agent-sessions`, `GET /api/agent-sessions/{handle}`, `PATCH /api/agent-sessions/{handle}`, `DELETE /api/agent-sessions/{handle}` — browse live and historical agent sessions, edit custom agent aliases/descriptions, and remove past records.
- `POST /api/agent-sessions/{handle}/ref` — build a fresh `persea.agent-session/v1` JSON descriptor on demand and stage it into the destination realm's private staging directory (`0600`, TTL-reaped), returning concise 2-line handoff text and structured JSON. Cross-realm staging requires a live server-resolved `destination_source` binding plus explicit `allow_cross_realm: true` and strips `launch_cwd` fields; when staging is disabled or unavailable, it degrades cleanly to handle-only handoff text (`degraded_reason` from a closed allowlist).

## Built-in CLI (`persea-terminal agent`)

The same `persea-terminal` binary provides the `agent` subcommand:

```sh
persea-terminal agent [--socket PATH | --url https://host] [--agent ID] [--json] <command> [args...]
```

Connection discovery order:
1. `--socket` / `PERSEA_AGENT_SOCKET` (local Unix socket)
2. `--url` / `PERSEA_URL` (Tailscale HTTPS URL; automatically performs `GET /api/csrf` and attaches cookies + `X-Persea-CSRF` + `Origin` + `Sec-Fetch-Site: same-origin` on writes)
3. Default local socket `/var/lib/persea-terminal-agent/agent.sock` when present on the host

### Target resolution

Commands that target a session (`read`, `wait`, `send`, `note`) accept any of:
- `realm/server/session-name` (exact)
- `workflow:role` (matches a leaf `role`, session name, or alias inside a saved workflow)
- A unique session `name`, display `alias`, or session `role` across live sessions (ambiguous matches fail closed with the candidate list)

### Examples

```sh
# Inspect workflows, live sessions, and durable agent history
persea-terminal agent overview
persea-terminal agent overview --agent any --workspace Backend --json
persea-terminal agent sessions --status all
persea-terminal agent sessions --status past --terminal term-a --json
persea-terminal agent find backend --preview

# Resolve a short registry handle (or legacy persea:v1:... ref) read-only, or edit its alias/description
persea-terminal agent describe ag_k7v2aaab --json
persea-terminal agent annotate ag_k7v2aaab --alias "Registry Lead" --description "Tracks agent sessions"

# Opt-in local pane metadata publisher (no agent API socket required; see contrib/agent-hooks/)
persea-terminal agent mark --check
persea-terminal agent mark --kind antigravity --id <conv-id> --state working --cwd "$PWD" --quiet

# Read recent output from a session, short registry handle, or legacy persea:v1:... reference
persea-terminal agent read api --lines 80
persea-terminal agent read ag_k7v2aaab --lines 80
persea-terminal agent read deploy-lane:api-server --ansi

# Send a guarded command and wait for completion
persea-terminal agent send api --text "pytest -q" --enter --expect-command bash --expect-normal-screen
persea-terminal agent wait api --regex "(passed|failed)" --timeout-ms 30000

# Annotate a session or lock it read-only
persea-terminal agent note api --role api-server --note "Local dev API"
persea-terminal agent note prod-shell --protect

# Manage workflows, sessions, and shared clipboard
persea-terminal agent workflows list
persea-terminal agent workflows create --name backend --description "API and tests" --tag backend --pane desk/primary/api:api --pane desk/primary/tests:tests
persea-terminal agent create desk/primary/triage
persea-terminal agent clipboard add --body "deployment summary"
persea-terminal agent clipboard list
persea-terminal agent clipboard get <id> > clipboard.txt
```

## Enabling the optional local Unix socket

The local Unix socket is **disabled by default**. To enable it for trusted local host accounts (which must belong to `front.group`), add `agent_api` under `front` in `/etc/persea-terminal/host.json`:

```json
"front": {
  "user": "termop_q7",
  "uid": 42001,
  "group": "termshare_x9",
  "gid": 42003,
  "agent_api": {
    "enabled": true,
    "allowed_uids": [42001, 42002],
    "max_connections": 16
  }
}
```

Then run `deploy/install.sh` and `deploy/verify.sh`. The installer creates `/var/lib/persea-terminal-agent` with owner `front.user:front.group` and mode `2710` (keeping `/var/lib/persea-terminal` strictly `0700`), renders `agent_api` into `front.json`, and grants the front unit `ReadWritePaths=/var/lib/persea-terminal /var/lib/persea-terminal-agent`. Every connecting process is still verified by kernel `SO_PEERCRED` against `allowed_uids`.
