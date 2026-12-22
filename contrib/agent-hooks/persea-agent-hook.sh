#!/usr/bin/env bash
# Universal hook adapter for Persea Terminal's local agent metadata publisher.
#
# Reads bounded lifecycle hook JSON from stdin (Antigravity, Claude Code, Codex,
# Cursor, Grok Build, or custom harnesses) and invokes `persea-terminal agent mark`.
# Keeps vendor-specific hook schemas outside Persea's Go core.
#
# Dependencies: bash, jq, head, tail, grep, persea-terminal (Linux /proc for PID
# corroboration; optional tmux for marker inspection).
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

# Cap stdin at 512 KiB so unexpectedly large tool/hook payloads never bloat memory.
PAYLOAD="$(head -c 524288 2>/dev/null || true)"
if [ -z "$PAYLOAD" ]; then
  finish
fi

# Emit nine newline-separated lines (with embedded newlines scrubbed) and read
# with `IFS= read -r` so empty fields NEVER collapse or shift positions.
# Classification order:
#   1. Explicit sub-agent / background / worker markers -> skip immediately.
#   2. Explicit fork ancestry (`forked_from_id`, `forkedFromId`, `forkedFromSessionId`,
#      `forked_from`, `forkedFrom` — string or object `{sessionId}`) -> preserve as
#      `--parent-id <id> --relation fork` (unless conflicting distinct parent IDs appear).
#   3. Generic `parent_*` fields without `source == "fork"` -> sub-agent skip;
#      with `source == "fork"` -> preserve as fork ancestry.
PARSED="$(printf '%s' "$PAYLOAD" | jq -r '
  if type != "object" then empty else
    (
      [
        .forked_from_id, .forkedFromId, .forkedFromSessionId, .forked_from, .forkedFrom,
        (if (.forkedFrom | type) == "object" then (.forkedFrom.sessionId // .forkedFrom.session_id) else empty end),
        (if (.forked_from | type) == "object" then (.forked_from.session_id // .forked_from.sessionId) else empty end)
      ]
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
      ((.notification_type // .notificationType // "") | tostring | ascii_downcase),
      (.transcript_path // .transcriptPath // ""),
      $src
    ] | map(tostring | gsub("[\r\n\t]"; " ")) | .[]
  end
' 2>/dev/null || true)"

if [ -z "$PARSED" ]; then
  # Truncated large PostToolUse payload fallback (>512 KiB tool_response):
  # extract minimal fields from the leading JSON prefix so "Needs attention"
  # still clears cleanly without reading unbounded tool output into memory.
  if [[ "$PAYLOAD" =~ \"(hook_event_name|hookEventName|event)\"[[:space:]]*:[[:space:]]*\"(PostToolUse|post_tool_use)\" ]]; then
    if [[ "$PAYLOAD" =~ \"(is_background_agent|isBackgroundAgent|is_subagent|isSubagent)\"[[:space:]]*:[[:space:]]*(true|\"true\") ]] \
      || [[ "$PAYLOAD" =~ \"(subagent_id|subagentId|agent_id|agentId)\"[[:space:]]*:[[:space:]]*\"[^\"]+\" ]]; then
      finish
    fi
    EVENT="PostToolUse"
    CONV_ID=""
    HOOK_CWD=""
    IS_BG="false"
    PARENT_ID=""
    RELATION=""
    NOTIF_TYPE=""
    TRANSCRIPT_PATH=""
    SESSION_SOURCE=""
    if [[ "$PAYLOAD" =~ \"(conversationId|conversation_id|sessionId|session_id|thread_id)\"[[:space:]]*:[[:space:]]*\"([^\"\\]{1,128})\" ]]; then
      CONV_ID="${BASH_REMATCH[2]}"
    fi
  else
    finish
  fi
else
  EVENT=""
  CONV_ID=""
  HOOK_CWD=""
  IS_BG=""
  PARENT_ID=""
  RELATION=""
  NOTIF_TYPE=""
  TRANSCRIPT_PATH=""
  SESSION_SOURCE=""
  {
    IFS= read -r EVENT || true
    IFS= read -r CONV_ID || true
    IFS= read -r HOOK_CWD || true
    IFS= read -r IS_BG || true
    IFS= read -r PARENT_ID || true
    IFS= read -r RELATION || true
    IFS= read -r NOTIF_TYPE || true
    IFS= read -r TRANSCRIPT_PATH || true
    IFS= read -r SESSION_SOURCE || true
  } <<EOF
$PARSED
EOF
fi

if [ "$IS_BG" = "true" ]; then
  finish
fi

is_uuid() {
  [[ "${1:-}" =~ ^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$ ]]
}

# Codex `SessionStart` sends `source:"fork"` without a parent field; the parent
# thread UUID is recorded on line 1 of `transcript_path` as `payload.forked_from_id`.
codex_extract_fork_parent() {
  [ -n "$TRANSCRIPT_PATH" ] && [ -f "$TRANSCRIPT_PATH" ] && [ -r "$TRANSCRIPT_PATH" ] || return 0
  local first_line cand
  first_line="$(head -c 65536 -- "$TRANSCRIPT_PATH" 2>/dev/null | head -n 1 || true)"
  case "$first_line" in
    *forked_from_id*) ;;
    *) return 0 ;;
  esac
  cand="$(printf '%s' "$first_line" | jq -r 'if type == "object" then (.payload.forked_from_id // .forked_from_id // "") else "" end' 2>/dev/null || true)"
  if is_uuid "$cand" && [ "$cand" != "$CONV_ID" ]; then
    PARENT_ID="$cand"
    RELATION="fork"
  fi
}

# Claude `/branch` writes `forkedFrom: {"sessionId": "..."}` into `transcript_path`.
claude_extract_transcript_fork_parent() {
  [ -n "$TRANSCRIPT_PATH" ] && [ -f "$TRANSCRIPT_PATH" ] && [ -r "$TRANSCRIPT_PATH" ] || return 0
  local line cand
  line="$(head -c 262144 -- "$TRANSCRIPT_PATH" 2>/dev/null | grep -m 1 -F '"forkedFrom"' || true)"
  if [ -z "$line" ]; then
    line="$(tail -c 262144 -- "$TRANSCRIPT_PATH" 2>/dev/null | grep -m 1 -F '"forkedFrom"' || true)"
  fi
  [ -n "$line" ] || return 0
  cand="$(printf '%s' "$line" | jq -r 'if type == "object" and (.forkedFrom | type) == "object" then (.forkedFrom.sessionId // .forkedFrom.session_id // "") else "" end' 2>/dev/null || true)"
  if is_uuid "$cand" && [ "$cand" != "$CONV_ID" ]; then
    PARENT_ID="$cand"
    RELATION="fork"
  fi
}

# Claude `claude --resume <uuid> --fork-session` does not include the parent UUID
# in hook JSON or `<pid>.json`. Inspect the directly invoking `claude` process's
# `/proc/<pid>/cmdline` strictly on its initial SessionStart so a later `/clear`
# or `/branch` in the same process never inherits the old CLI `--resume` parent.
claude_extract_argv_fork_parent() {
  case "$SESSION_SOURCE" in
    clear|compact) return 0 ;;
  esac
  local proc_root="${PERSEA_PROC_ROOT:-/proc}"
  local owner_pid="${PERSEA_CLAUDE_HOOK_OWNER_PID:-}"
  local owner_start=""
  local stat_line comm rest ppid
  if [ -z "$owner_pid" ]; then
    local cur="${PPID:-0}"
    local hop=0
    while [ "$hop" -lt 8 ] && [ "$cur" -gt 1 ] && [ -r "$proc_root/$cur/stat" ]; do
      IFS= read -r stat_line < "$proc_root/$cur/stat" || break
      comm="${stat_line#*(}"
      comm="${comm%)*}"
      case "$comm" in
        claude|claude-code|node|bun)
          owner_pid="$cur"
          break
          ;;
        sh|bash|dash|zsh|ash|ksh|fish|env|timeout)
          ;;
        *)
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
  [ -n "$owner_pid" ] && [ -r "$proc_root/$owner_pid/cmdline" ] || return 0

  if [ -r "$proc_root/$owner_pid/stat" ]; then
    IFS= read -r stat_line < "$proc_root/$owner_pid/stat" || stat_line=""
    if [ -n "$stat_line" ]; then
      rest="${stat_line##*) }"
      # /proc/<pid>/stat field 22 (starttime) is the 20th token after `) `.
      read -r _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ owner_start _ <<< "$rest" || owner_start=""
    fi
  fi

  local -a argv=()
  mapfile -d '' -t argv < <(head -c 32768 -- "$proc_root/$owner_pid/cmdline" 2>/dev/null || true)
  local has_fork=0
  local resume_id=""
  local expect_resume=0
  local arg val
  for arg in "${argv[@]}"; do
    if [ "$expect_resume" -eq 1 ]; then
      expect_resume=0
      if is_uuid "$arg"; then
        resume_id="$arg"
      fi
      continue
    fi
    case "$arg" in
      --)
        break
        ;;
      --fork-session)
        has_fork=1
        ;;
      --resume|-r)
        expect_resume=1
        ;;
      --resume=*)
        val="${arg#--resume=}"
        if is_uuid "$val"; then
          resume_id="$val"
        fi
        ;;
      -r=*)
        val="${arg#-r=}"
        if is_uuid "$val"; then
          resume_id="$val"
        fi
        ;;
    esac
  done
  if [ "$has_fork" -ne 1 ]; then
    return 0
  fi

  # Guard against misattribution on a later conversation inside the same claude
  # process (including in-process `/resume C` where SessionEnd already cleared
  # `@persea_agent` before SessionStart for C fires, or where the first
  # SessionStart already got its parent from the transcript or matched resume_id).
  # Claim a per-(pid, start) stamp file atomically on the first SessionStart for
  # any `--fork-session` process; subsequent conversations in the same process
  # see the existing stamp with a different CONV_ID and skip argv inheritance.
  local state_dir="${PERSEA_HOOK_STATE_DIR:-${XDG_RUNTIME_DIR:-/tmp}/persea-claude-fork-$(id -u)}"
  local allow_argv_parent=0
  if [ -n "$owner_start" ]; then
    if [ ! -e "$state_dir" ]; then
      mkdir -m 0700 -p "$state_dir" 2>/dev/null || true
    fi
    if [ ! -L "$state_dir" ] && [ -d "$state_dir" ] && [ -O "$state_dir" ]; then
      local stale_f stale_base stale_pid
      for stale_f in "$state_dir"/*; do
        [ -e "$stale_f" ] || break
        [ -f "$stale_f" ] && [ ! -L "$stale_f" ] || continue
        stale_base="${stale_f##*/}"
        if [[ "$stale_base" =~ ^([0-9]+)_[0-9]+$ ]]; then
          stale_pid="${BASH_REMATCH[1]}"
          if [ "$stale_pid" != "$owner_pid" ] && [ ! -d "$proc_root/$stale_pid" ]; then
            rm -f -- "$stale_f" 2>/dev/null || true
          fi
        fi
      done
      local stamp_file="$state_dir/${owner_pid}_${owner_start}"
      if [ ! -L "$stamp_file" ]; then
        if ( set -C; printf '%s\n' "$CONV_ID" > "$stamp_file" ) 2>/dev/null; then
          allow_argv_parent=1
        else
          local first_conv=""
          IFS= read -r first_conv < "$stamp_file" 2>/dev/null || first_conv=""
          if [ -n "$first_conv" ] && [ "$first_conv" = "$CONV_ID" ]; then
            allow_argv_parent=1
          fi
        fi
      fi
    fi
  else
    # Fallback guard when owner_start is unavailable: refuse if existing
    # `@persea_agent` already belongs to this PID with a different conv.
    local existing_marker="${PERSEA_EXISTING_MARKER_JSON:-}"
    if [ -z "$existing_marker" ]; then
      local tmux_sock="${TMUX%%,*}"
      if [ -n "$tmux_sock" ] && [ -S "$tmux_sock" ] && command -v tmux >/dev/null 2>&1; then
        existing_marker="$(tmux -S "$tmux_sock" display-message -p -t "$TMUX_PANE" '#{@persea_agent}' 2>/dev/null || true)"
      fi
    fi
    local blocked=0
    if [ -n "$existing_marker" ]; then
      local same_proc_other_conv
      same_proc_other_conv="$(printf '%s' "$existing_marker" | jq -r \
        --arg pid "$owner_pid" --arg start "$owner_start" --arg conv "$CONV_ID" '
        if type != "object" then "0"
        elif ((.pid // "" | tostring) == $pid)
          and ($start == "" or (.start // "" | tostring) == $start)
          and ((.id // "") | length > 0)
          and ((.id // "") != $conv) then "1"
        else "0"
        end
      ' 2>/dev/null || true)"
      if [ "$same_proc_other_conv" = "1" ]; then
        blocked=1
      fi
    fi
    if [ "$blocked" -eq 0 ]; then
      allow_argv_parent=1
    fi
  fi

  if [ "$allow_argv_parent" -eq 1 ] && [ -z "$PARENT_ID" ] && is_uuid "$resume_id" && [ "$resume_id" != "$CONV_ID" ]; then
    PARENT_ID="$resume_id"
    RELATION="fork"
  fi
}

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
ONLY_FROM_STATE=""
case "$EVENT" in
  SessionStart|sessionStart|session_start)
    STATE="idle"
    ;;
  PreInvocation|UserPromptSubmit|beforeSubmitPrompt|user_prompt_submit)
    STATE="working"
    ;;
  PostToolUse|post_tool_use)
    STATE="working"
    UPDATE_ONLY=1
    ONLY_FROM_STATE="attention"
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

# Capture automatic fork ancestry for providers whose hook JSON omits parent IDs.
case "$PROVIDER" in
  codex)
    if [ -z "$PARENT_ID" ]; then
      case "$EVENT" in
        SessionStart|sessionStart|session_start|UserPromptSubmit|user_prompt_submit)
          codex_extract_fork_parent
          ;;
      esac
    fi
    ;;
  claude|claude-code)
    case "$EVENT" in
      SessionStart|sessionStart|session_start)
        if [ -z "$PARENT_ID" ]; then
          claude_extract_transcript_fork_parent
        fi
        # Always run on SessionStart so `--fork-session` processes claim their
        # (pid, start) stamp even when transcript or payload already supplied a
        # parent or CONV_ID matched `--resume`, preventing false parents on a
        # subsequent in-process `/resume`.
        claude_extract_argv_fork_parent
        ;;
      UserPromptSubmit|user_prompt_submit)
        if [ -z "$PARENT_ID" ]; then
          claude_extract_transcript_fork_parent
        fi
        ;;
    esac
    ;;
esac

ARGS=(agent mark --kind "$PROVIDER" --state "$STATE" --quiet)
if [ "$UPDATE_ONLY" -eq 1 ]; then
  ARGS+=(--update-only)
fi
if [ -n "$ONLY_FROM_STATE" ]; then
  ARGS+=(--only-from-state "$ONLY_FROM_STATE")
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
