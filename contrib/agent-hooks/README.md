# Agent Lifecycle Hooks for Persea Terminal

Persea Terminal's Go core stays completely vendor-neutral and daemon-free: it
reads the optional pane-scoped tmux option `@persea_agent` inside its existing
`list-sessions` inventory call and validates every marker against the live pane
ID, Linux process start-time witness, UID, and bounded process ancestry.

This directory provides lightweight, opt-in hook adapters so coding agents can
publish their conversation identity, launch directory, role (`primary`,
`subagent`, `worker`, `ephemeral`), and activity state cleanly on their own
lifecycle events.

## Safety guarantees

- **Zero effect outside tmux:** hooks exit immediately when `$TMUX` / `$TMUX_PANE`
  are unset.
- **No sub-agent overwrite:** `persea-terminal agent mark` verifies the invoking
  agent process owns the pane's controlling TTY (`#{pane_tty}`), is not nested
  beneath an already-marked parent agent, and refuses same-PID `subagent`/`worker`
  overwrites of an active primary occupant. `persea-agent-hook.sh` also ignores
  `SubagentStart`, background/nested hook payloads, in-process Antigravity
  sub-agent/swarm hooks that do not match the invoking `agy` process's open
  presence lock FD, and any shell with `PERSEA_AGENT_HOOK_DISABLE=1`.
- **Dedicated tmux sub-agents & swarms:** set `PERSEA_AGENT_ROLE=subagent` (or
  `worker`) in the environment of a dedicated sub-agent tmux session so it
  registers cleanly with a visible scope badge and can be filtered in the UI.
  For headless non-interactive sub-agent runners sharing a parent tmux pane,
  export `PERSEA_AGENT_HOOK_DISABLE=1`.
- **No extra daemons or persistent JSON files:** handoff references (`persea:v1:...`)
  and JSON descriptors are generated on demand.

## Quick test inside any tmux pane

```sh
persea-terminal agent mark --check
```

## Wiring each harness

Copy or symlink `persea-agent-hook.sh` somewhere on your account (for example
`~/.local/lib/persea-terminal/persea-agent-hook.sh`, `chmod +x`).

### 1. Antigravity (`agy`) — `~/.gemini/config/hooks.json`

```json
{
  "persea-terminal": {
    "SessionStart": [
      { "type": "command", "command": "~/.local/lib/persea-terminal/persea-agent-hook.sh --provider antigravity --emit-json", "timeout": 5 }
    ],
    "PreInvocation": [
      { "type": "command", "command": "~/.local/lib/persea-terminal/persea-agent-hook.sh --provider antigravity --emit-json", "timeout": 5 }
    ],
    "Stop": [
      { "type": "command", "command": "~/.local/lib/persea-terminal/persea-agent-hook.sh --provider antigravity --emit-json", "timeout": 5 }
    ]
  }
}
```

For already-running idle `agy` panes started before hooks were enabled, run
`./persea-agy-reconcile.sh` once.

### 2. Claude Code (`claude`) — `~/.claude/settings.json`

Add under `"hooks"`:

```json
{
  "SessionStart": [{ "hooks": [{ "type": "command", "command": "~/.local/lib/persea-terminal/persea-agent-hook.sh --provider claude", "timeout": 5 }] }],
  "UserPromptSubmit": [{ "hooks": [{ "type": "command", "command": "~/.local/lib/persea-terminal/persea-agent-hook.sh --provider claude", "timeout": 5 }] }],
  "Stop": [{ "hooks": [{ "type": "command", "command": "~/.local/lib/persea-terminal/persea-agent-hook.sh --provider claude", "timeout": 5 }] }],
  "Notification": [{ "hooks": [{ "type": "command", "command": "~/.local/lib/persea-terminal/persea-agent-hook.sh --provider claude", "timeout": 5 }] }],
  "SessionEnd": [{ "hooks": [{ "type": "command", "command": "~/.local/lib/persea-terminal/persea-agent-hook.sh --provider claude", "timeout": 5 }] }]
}
```

### 3. Codex (`codex`) — `~/.codex/hooks.json`

Add entries to `SessionStart`, `UserPromptSubmit`, `PermissionRequest`,
`PostToolUse`, `Stop`, and `SessionEnd` invoking:

```sh
~/.local/lib/persea-terminal/persea-agent-hook.sh --provider codex
```

Notes for Codex hooks:
- Pair `PermissionRequest` (`attention`) with `PostToolUse` (`working`) so a
  "Needs attention" badge clears immediately once a tool approval is granted
  rather than waiting for `Stop`. `PostToolUse` passes `--only-from-state attention`
  so normal `working` tool calls exit immediately with zero tmux writes or
  inventory refreshes.
- Use `"timeout": 3` on `SessionEnd` so exiting a Codex session clears the pane
  marker promptly without delaying shell return.

### 4. Cursor / Grok Build — `~/.cursor/hooks.json`

Add entries to `sessionStart`, `beforeSubmitPrompt`, `stop`, and `sessionEnd`:

```json
{ "command": "~/.local/lib/persea-terminal/persea-agent-hook.sh --provider cursor --emit-json" }
```

(Pass `--provider grok-build` if you prefer the `GB` / Grok Build label.)

### 5. OpenCode (`opencode`)

Symlink `persea-opencode-plugin.mjs` into `~/.config/opencode/plugins/`.

### 6. Persea / OpenClaw or any future custom harness

Call `persea-terminal agent mark` directly from any shell wrapper, plugin, or
custom lifecycle hook — any valid lowercase slug (`^[a-z0-9][a-z0-9_-]{0,31}$`)
works automatically in both the Go core and UI with zero code changes:

```sh
persea-terminal agent mark --kind persea --id "$SESSION_ID" --state working --cwd "$PWD" --quiet
```

## Automatic fork detection

When hooks are installed, `persea-agent-hook.sh` automatically captures fork
parent IDs (`--parent-id <uuid> --relation fork`) for:
- **Codex (`codex fork`)**: reads `payload.forked_from_id` from line 1 of
  `transcript_path` on `SessionStart` (retrying on `UserPromptSubmit`).
- **Claude Code (`/branch` and `claude --resume <uuid> --fork-session`)**:
  reads `forkedFrom.sessionId` from `transcript_path` on `SessionStart` /
  `UserPromptSubmit`, and inspects the invoking `claude` process's initial
  `--resume <uuid> --fork-session` arguments on its first `SessionStart`.
- **Any custom harness or wrapper**: pass `--parent-id <id> --relation fork`
  directly to `persea-terminal agent mark`, or link conversations manually via
  **Edit → Fork of** in the UI.
