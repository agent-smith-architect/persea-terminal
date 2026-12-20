#!/usr/bin/env bash
# Universal hook adapter for Persea Terminal's local agent metadata publisher.
#
# Reads bounded lifecycle hook JSON from stdin (Antigravity, Claude Code, Codex,
# Cursor, Grok Build, or custom harnesses) and invokes `persea-terminal agent mark`.
# Keeps vendor-specific hook schemas outside Persea's Go core.
#
# Dependencies: bash, jq, head, persea-terminal (Linux /proc for PID corroboration).
#
# Usage:
#   persea-agent-hook.sh --provider antigravity --emit-json
#   persea-agent-hook.sh --provider claude
#   persea-agent-hook.sh --provider codex
#   persea-agent-hook.sh --provider cursor --emit-json
#   persea-agent-hook.sh --provider grok-build --emit-json

set -u

PROVIDER=""
EMIT_JSON=0
ROLE_ARG="${PERSEA_AGENT_ROLE:-}"
BIN="${PERSEA_TERMINAL_BIN:-persea-terminal}"

while [ "$#" -gt 0 ]; do
  case "$1" in
    --provider)
      [ "$#" -ge 2 ] || break
      PROVIDER="$2"
      shift 2
      ;;
    --role)
      [ "$#" -ge 2 ] || break
      ROLE_ARG="$2"
      shift 2
      ;;
    --emit-json)
      EMIT_JSON=1
      shift
      ;;
    *)
      shift
      ;;
  esac
done

finish() {
  if [ "$EMIT_JSON" -eq 1 ]; then
    printf '{}\n'
  fi
  exit 0
}

# Fast-path exit outside tmux: zero process overhead when not inside a tmux pane.
if [ -z "${TMUX:-}" ] || [ -z "${TMUX_PANE:-}" ] || [ -z "$PROVIDER" ]; then
  finish
fi

if ! command -v "$BIN" >/dev/null 2>&1 || ! command -v jq >/dev/null 2>&1; then
  finish
fi

# Cap stdin at 64 KiB so unexpectedly large tool/hook payloads never bloat memory.
PAYLOAD="$(head -c 65536 2>/dev/null || true)"
if [ -z "$PAYLOAD" ]; then
  finish
fi

# Emit exactly four newline-separated lines (with embedded newlines scrubbed)
# and read with `IFS= read -r` so empty fields NEVER collapse or shift positions.
PARSED="$(printf '%s' "$PAYLOAD" | jq -r '
  if type != "object" then empty else
    [
      (.hookEventName // .hook_event_name // .event // ""),
      (.conversationId // .conversation_id // .sessionId // .session_id // .thread_id // ""),
      (.cwd // (if (.workspacePaths | type) == "array" and (.workspacePaths | length) > 0 then .workspacePaths[0] else "" end) // ""),
      ((.is_background_agent // .isBackgroundAgent // false) | tostring)
    ] | map(tostring | gsub("[\r\n\t]"; " ")) | .[]
  end
' 2>/dev/null || true)"

if [ -z "$PARSED" ]; then
  finish
fi

EVENT=""
CONV_ID=""
HOOK_CWD=""
IS_BG=""
{
  IFS= read -r EVENT || true
  IFS= read -r CONV_ID || true
  IFS= read -r HOOK_CWD || true
  IFS= read -r IS_BG || true
} <<EOF
$PARSED
EOF

if [ "$IS_BG" = "true" ]; then
  finish
fi

ACTION="mark"
STATE=""
UPDATE_ONLY=0
case "$EVENT" in
  SessionStart|sessionStart|session_start)
    STATE="idle"
    ;;
  PreInvocation|UserPromptSubmit|beforeSubmitPrompt|user_prompt_submit|SubagentStart|subagent_start)
    STATE="working"
    ;;
  Notification|PermissionRequest|notification|permission_request)
    STATE="attention"
    UPDATE_ONLY=1
    ;;
  Stop|stop)
    STATE="idle"
    UPDATE_ONLY=1
    ;;
  SessionEnd|sessionEnd|session_end)
    ACTION="clear"
    ;;
  *)
    # Unrecognized event: exit cleanly without overwriting an active state.
    finish
    ;;
esac

if [ "$ACTION" = "clear" ]; then
  ARGS=(agent mark --clear --quiet)
  if [ -n "$CONV_ID" ]; then
    ARGS+=(--id "$CONV_ID")
  fi
  "$BIN" "${ARGS[@]}" >/dev/null 2>&1 || true
  finish
fi

ARGS=(agent mark --kind "$PROVIDER" --state "$STATE" --quiet)
if [ "$UPDATE_ONLY" -eq 1 ]; then
  ARGS+=(--update-only)
fi
if [ -n "$CONV_ID" ]; then
  ARGS+=(--id "$CONV_ID")
fi
if [ -n "$HOOK_CWD" ]; then
  ARGS+=(--cwd "$HOOK_CWD")
fi
if [ -n "$ROLE_ARG" ]; then
  ARGS+=(--role "$ROLE_ARG")
fi

"$BIN" "${ARGS[@]}" >/dev/null 2>&1 || true
finish
