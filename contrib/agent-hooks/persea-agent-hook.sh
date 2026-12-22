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

# Fast-path exit when explicitly disabled (e.g. headless sub-agent wrappers) or outside tmux.
if [ "${PERSEA_AGENT_HOOK_DISABLE:-}" = "1" ] || [ -z "${TMUX:-}" ] || [ -z "${TMUX_PANE:-}" ] || [ -z "$PROVIDER" ]; then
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

# Emit seven newline-separated lines (with embedded newlines scrubbed) and read
# with `IFS= read -r` so empty fields NEVER collapse or shift positions.
# Classification order:
#   1. Explicit sub-agent / background / worker markers -> skip immediately.
#   2. Explicit fork ancestry (`forked_from_id`, `forkedFromId`, `forkedFromSessionId`,
#      `forked_from`, `forkedFrom`) -> preserve as `--parent-id <id> --relation fork`
#      (unless conflicting distinct parent IDs appear).
#   3. Generic `parent_*` fields without `source == "fork"` -> sub-agent skip;
#      with `source == "fork"` -> preserve as fork ancestry.
PARSED="$(printf '%s' "$PAYLOAD" | jq -r '
  if type != "object" then empty else
    (
      [.forked_from_id, .forkedFromId, .forkedFromSessionId, .forked_from, .forkedFrom]
      | map(select(type == "string" and length > 0)) | unique
    ) as $explicit_forks |
    (
      [.parent_conversation_id, .parentConversationId, .parent_session_id, .parentSessionId, .parent_thread_id, .parentThreadId]
      | map(select(type == "string" and length > 0)) | unique
    ) as $generic_parents |
    ((.source // .session_source // .sessionSource // "") | tostring | ascii_downcase) as $src |
    ((.role // .agent_role // .agentRole // "") | tostring | ascii_downcase) as $role_hint |
    (($explicit_forks + $generic_parents) | unique) as $all_parents |
    (
      ([.is_background_agent, .isBackgroundAgent, .is_subagent, .isSubagent] | any(. == true or . == "true"))
      or ([.subagent_id, .subagentId, .agent_id, .agentId] | any(type == "string" and length > 0))
      or ($role_hint == "subagent" or $role_hint == "worker" or $role_hint == "background" or $role_hint == "teammate")
      or (($generic_parents | length) > 0 and $src != "fork" and ($explicit_forks | length) == 0)
    ) as $is_bg |
    (
      if ($all_parents | length) > 1 then ""
      elif ($explicit_forks | length) == 1 then $explicit_forks[0]
      elif $src == "fork" and ($generic_parents | length) == 1 then $generic_parents[0]
      else ""
      end
    ) as $fork_parent |
    (
      if ($fork_parent | length) > 0 then "fork" else "" end
    ) as $rel |
    [
      (.hookEventName // .hook_event_name // .event // ""),
      (.conversationId // .conversation_id // .sessionId // .session_id // .thread_id // ""),
      (.cwd // (if (.workspacePaths | type) == "array" and (.workspacePaths | length) > 0 then .workspacePaths[0] else "" end) // ""),
      ($is_bg | tostring),
      $fork_parent,
      $rel,
      ((.notification_type // .notificationType // "") | tostring | ascii_downcase)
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
PARENT_ID=""
RELATION=""
NOTIF_TYPE=""
{
  IFS= read -r EVENT || true
  IFS= read -r CONV_ID || true
  IFS= read -r HOOK_CWD || true
  IFS= read -r IS_BG || true
  IFS= read -r PARENT_ID || true
  IFS= read -r RELATION || true
  IFS= read -r NOTIF_TYPE || true
} <<EOF
$PARSED
EOF

if [ "$IS_BG" = "true" ]; then
  finish
fi

# Antigravity (`agy`) executes lifecycle hooks for in-process sub-agents and
# swarm workers from the SAME interactive `agy` process (inheriting $TMUX_PANE)
# without flagging them in hook JSON. Interactive primary conversations hold an
# open FD on `<presence_dir>/<conv_id>.lock`, whereas in-process sub-agents
# never acquire a presence lock. If the invoking `agy` process holds one or
# more open presence lock FDs and none matches CONV_ID, skip cleanly so
# sub-agents and swarm workers never clobber the pane's primary occupant.
agy_verify_primary_conversation() {
  local conv_id="${1,,}"
  local proc_root="${PERSEA_PROC_ROOT:-/proc}"
  local presence_dir="${PERSEA_AGY_PRESENCE_DIR:-${HOME}/.gemini/antigravity-cli/presence}"
  local owner_pid="${PERSEA_AGY_HOOK_OWNER_PID:-}"

  if [ -z "$owner_pid" ]; then
    local cur="${PPID:-0}"
    local hop=0
    local stat_line comm rest ppid
    while [ "$hop" -lt 8 ] && [ "$cur" -gt 1 ] && [ -r "$proc_root/$cur/stat" ]; do
      IFS= read -r stat_line < "$proc_root/$cur/stat" || break
      comm="${stat_line#*(}"
      comm="${comm%)*}"
      case "$comm" in
        agy|antigravity)
          owner_pid="$cur"
          break
          ;;
        sh|bash|dash|zsh|ash|ksh|fish|env|timeout)
          ;;
        *)
          # Stop at any non-wrapper intermediate process so we only inspect
          # the directly invoking Antigravity process.
          break
          ;;
      esac
      rest="${stat_line##*) }"
      read -r _ ppid _ <<< "$rest" || break
      case "$ppid" in
        ''|*[!0-9]*) break ;;
      esac
      [ "$ppid" = "$cur" ] && break
      cur="$ppid"
      hop=$((hop + 1))
    done
  fi

  [ -n "$owner_pid" ] && [ -d "$proc_root/$owner_pid/fd" ] || return 0

  local has_lock=0
  local matched=0
  local target base stem
  while IFS= read -r target; do
    case "$target" in
      "$presence_dir"/*.lock|*/antigravity-cli/presence/*.lock)
        base="${target##*/}"
        stem="${base%.lock}"
        if [[ "$stem" =~ ^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$ ]]; then
          has_lock=1
          if [ -n "$conv_id" ] && [ "${stem,,}" = "$conv_id" ]; then
            matched=1
            break
          fi
        fi
        ;;
    esac
  done < <(readlink "$proc_root/$owner_pid/fd"/* 2>/dev/null || true)

  if [ "$has_lock" -eq 1 ] && [ "$matched" -eq 0 ]; then
    return 1
  fi
  return 0
}

ACTION="mark"
STATE=""
UPDATE_ONLY=0
case "$EVENT" in
  SessionStart|sessionStart|session_start)
    STATE="idle"
    ;;
  PreInvocation|UserPromptSubmit|beforeSubmitPrompt|user_prompt_submit)
    STATE="working"
    ;;
  PermissionRequest|permission_request)
    STATE="attention"
    UPDATE_ONLY=1
    ;;
  Notification|notification)
    case "$NOTIF_TYPE" in
      permission_prompt|elicitation_dialog|action_required|input_required)
        STATE="attention"
        UPDATE_ONLY=1
        ;;
      idle_prompt)
        STATE="idle"
        UPDATE_ONLY=1
        ;;
      *)
        # Ignore informational notifications (e.g. auth_success) so they do not
        # trigger false "needs attention" badges.
        finish
        ;;
    esac
    ;;
  Stop|stop)
    STATE="idle"
    UPDATE_ONLY=1
    ;;
  SessionEnd|sessionEnd|session_end)
    ACTION="clear"
    ;;
  *)
    # Unrecognized or sub-agent event: exit cleanly without overwriting active state.
    finish
    ;;
esac

case "$PROVIDER" in
  antigravity|agy)
    if ! agy_verify_primary_conversation "$CONV_ID"; then
      finish
    fi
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
if [ -n "$PARENT_ID" ] && [ "$PARENT_ID" != "$CONV_ID" ]; then
  ARGS+=(--parent-id "$PARENT_ID")
  if [ -n "$RELATION" ]; then
    ARGS+=(--relation "$RELATION")
  fi
fi

"$BIN" "${ARGS[@]}" >/dev/null 2>&1 || true
finish
