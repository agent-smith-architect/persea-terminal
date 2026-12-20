#!/usr/bin/env bash
# Fixture tests for contrib/agent-hooks/persea-agent-hook.sh.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HOOK="$SCRIPT_DIR/persea-agent-hook.sh"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

LOG="$TMP/mock.log"
MOCK_BIN="$TMP/mock-persea-terminal"
cat > "$MOCK_BIN" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$MOCK_LOG"
EOF
chmod +x "$MOCK_BIN"

run_case() {
  local name="$1"
  local payload="$2"
  shift 2
  : > "$LOG"
  local out
  out="$(printf '%s' "$payload" | env MOCK_LOG="$LOG" PERSEA_TERMINAL_BIN="$MOCK_BIN" PERSEA_PROC_ROOT="$TMP/empty_proc" TMUX="/tmp/tmux-1000/default,1,0" TMUX_PANE="%5" "$HOOK" "$@")"
  printf '%s\t%s\n' "$out" "$(cat "$LOG")"
}

# 1. SessionStart with ID and cwd (Antigravity camelCase + --emit-json).
res="$(run_case "agy-start" '{"hookEventName":"SessionStart","conversationId":"conv-1","cwd":"/workspace/app"}' --provider antigravity --emit-json)"
[ "$res" = $'{}\tagent mark --kind antigravity --state idle --quiet --id conv-1 --cwd /workspace/app' ] || { echo "FAIL 1: $res"; exit 1; }

# 2. Stop with ID and MISSING cwd MUST NOT shift `false` into --cwd, and MUST pass --update-only.
res="$(run_case "stop-no-cwd" '{"hook_event_name":"Stop","session_id":"conv-2"}' --provider claude)"
[ "$res" = $'\tagent mark --kind claude --state idle --quiet --update-only --id conv-2' ] || { echo "FAIL 2: $res"; exit 1; }

# 3. Background Stop with MISSING cwd MUST be ignored (is_background_agent=true preserved!).
res="$(run_case "bg-stop-no-cwd" '{"hook_event_name":"stop","conversation_id":"conv-3","is_background_agent":true}' --provider cursor --emit-json)"
[ "$res" = $'{}\t' ] || { echo "FAIL 3: $res"; exit 1; }

# 4. SessionEnd with cwd and MISSING ID MUST NOT shift cwd into --id!
res="$(run_case "end-no-id" '{"hook_event_name":"SessionEnd","cwd":"/workspace/app"}' --provider claude)"
[ "$res" = $'\tagent mark --clear --quiet' ] || { echo "FAIL 4: $res"; exit 1; }

# 5. Unrecognized event MUST NOT overwrite state with unknown.
res="$(run_case "unknown-event" '{"hookEventName":"SomeFutureEvent","conversationId":"conv-5"}' --provider antigravity --emit-json)"
[ "$res" = $'{}\t' ] || { echo "FAIL 5: $res"; exit 1; }

# 6. Malformed trailing `--provider` without value MUST exit immediately without hanging.
timeout 2 bash -c "printf '{}' | env MOCK_LOG='$LOG' PERSEA_TERMINAL_BIN='$MOCK_BIN' TMUX=/tmp/sock,1,0 TMUX_PANE=%5 '$HOOK' --provider" || { echo "FAIL 6: hung or errored"; exit 1; }

# 7. SubagentStart MUST NOT overwrite the pane's primary occupant.
res="$(run_case "subagent-start" '{"hook_event_name":"SubagentStart","session_id":"sub-1"}' --provider claude)"
[ "$res" = $'\t' ] || { echo "FAIL 7: $res"; exit 1; }

# 8. Nested parentConversationId / is_subagent payloads MUST be ignored.
res="$(run_case "parent-conv" '{"hookEventName":"PreInvocation","conversationId":"sub-2","parentConversationId":"main-1"}' --provider antigravity --emit-json)"
[ "$res" = $'{}\t' ] || { echo "FAIL 8: $res"; exit 1; }
res="$(run_case "is-subagent" '{"hook_event_name":"UserPromptSubmit","session_id":"sub-3","is_subagent":true}' --provider codex)"
[ "$res" = $'\t' ] || { echo "FAIL 8b: $res"; exit 1; }
res="$(run_case "bg-string-true" '{"hookEventName":"PreInvocation","conversationId":"sub-4","isBackgroundAgent":"true"}' --provider antigravity --emit-json)"
[ "$res" = $'{}\t' ] || { echo "FAIL 8c: $res"; exit 1; }
res="$(run_case "bg-false-with-subagent-true" '{"hook_event_name":"UserPromptSubmit","session_id":"sub-5","is_background_agent":"false","is_subagent":true}' --provider codex)"
[ "$res" = $'\t' ] || { echo "FAIL 8d: $res"; exit 1; }
res="$(run_case "empty-parent-with-camel-parent" '{"hookEventName":"PreInvocation","conversationId":"sub-6","parent_conversation_id":"","parentConversationId":"main-1"}' --provider antigravity --emit-json)"
[ "$res" = $'{}\t' ] || { echo "FAIL 8e: $res"; exit 1; }

# 9. PERSEA_AGENT_HOOK_DISABLE=1 MUST suppress registration cleanly.
: > "$LOG"
out="$(printf '{"hookEventName":"PreInvocation","conversationId":"conv-9"}' | env MOCK_LOG="$LOG" PERSEA_TERMINAL_BIN="$MOCK_BIN" PERSEA_AGENT_HOOK_DISABLE=1 TMUX="/tmp/tmux-1000/default,1,0" TMUX_PANE="%5" "$HOOK" --provider antigravity --emit-json)"
[ "$out" = "{}" ] && [ ! -s "$LOG" ] || { echo "FAIL 9: out=$out log=$(cat "$LOG")"; exit 1; }

# 10. Antigravity in-process sub-agent isolation via presence lock FD witness.
FAKE_PROC="$TMP/proc"
FAKE_PRESENCE="$TMP/presence"
mkdir -p "$FAKE_PROC/4242/fd" "$FAKE_PRESENCE"
MAIN_UUID="11111111-2222-3333-4444-555555555555"
SUB_UUID="aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
: > "$FAKE_PRESENCE/$MAIN_UUID.lock"
ln -s "$FAKE_PRESENCE/$MAIN_UUID.lock" "$FAKE_PROC/4242/fd/39"

# 10a. Matching primary UUID MUST mark.
: > "$LOG"
out="$(printf '{"hookEventName":"PreInvocation","conversationId":"%s","cwd":"/workspace/app"}' "$MAIN_UUID" | env MOCK_LOG="$LOG" PERSEA_TERMINAL_BIN="$MOCK_BIN" PERSEA_PROC_ROOT="$FAKE_PROC" PERSEA_AGY_PRESENCE_DIR="$FAKE_PRESENCE" PERSEA_AGY_HOOK_OWNER_PID=4242 TMUX="/tmp/tmux-1000/default,1,0" TMUX_PANE="%5" "$HOOK" --provider antigravity --emit-json)"
[ "$out" = "{}" ] && [ "$(cat "$LOG")" = "agent mark --kind antigravity --state working --quiet --id $MAIN_UUID --cwd /workspace/app" ] || { echo "FAIL 10a: out=$out log=$(cat "$LOG")"; exit 1; }

# 10b. Different in-process sub-agent UUID from the SAME agy PID MUST be ignored!
: > "$LOG"
out="$(printf '{"hookEventName":"PreInvocation","conversationId":"%s","cwd":"/workspace/app"}' "$SUB_UUID" | env MOCK_LOG="$LOG" PERSEA_TERMINAL_BIN="$MOCK_BIN" PERSEA_PROC_ROOT="$FAKE_PROC" PERSEA_AGY_PRESENCE_DIR="$FAKE_PRESENCE" PERSEA_AGY_HOOK_OWNER_PID=4242 TMUX="/tmp/tmux-1000/default,1,0" TMUX_PANE="%5" "$HOOK" --provider antigravity --emit-json)"
[ "$out" = "{}" ] && [ ! -s "$LOG" ] || { echo "FAIL 10b: out=$out log=$(cat "$LOG")"; exit 1; }

# 10b2. ID-less Antigravity SessionEnd while owner holds a primary lock MUST NOT clear!
: > "$LOG"
out="$(printf '{"hookEventName":"SessionEnd"}' | env MOCK_LOG="$LOG" PERSEA_TERMINAL_BIN="$MOCK_BIN" PERSEA_PROC_ROOT="$FAKE_PROC" PERSEA_AGY_PRESENCE_DIR="$FAKE_PRESENCE" PERSEA_AGY_HOOK_OWNER_PID=4242 TMUX="/tmp/tmux-1000/default,1,0" TMUX_PANE="%5" "$HOOK" --provider antigravity --emit-json)"
[ "$out" = "{}" ] && [ ! -s "$LOG" ] || { echo "FAIL 10b2: out=$out log=$(cat "$LOG")"; exit 1; }

# 10c. When owner agy PID holds zero presence locks (fail-open compatibility), mark succeeds.
rm -f "$FAKE_PROC/4242/fd/39"
: > "$LOG"
out="$(printf '{"hookEventName":"SessionStart","conversationId":"%s","cwd":"/workspace/app"}' "$MAIN_UUID" | env MOCK_LOG="$LOG" PERSEA_TERMINAL_BIN="$MOCK_BIN" PERSEA_PROC_ROOT="$FAKE_PROC" PERSEA_AGY_PRESENCE_DIR="$FAKE_PRESENCE" PERSEA_AGY_HOOK_OWNER_PID=4242 TMUX="/tmp/tmux-1000/default,1,0" TMUX_PANE="%5" "$HOOK" --provider antigravity --emit-json)"
[ "$out" = "{}" ] && [ "$(cat "$LOG")" = "agent mark --kind antigravity --state idle --quiet --id $MAIN_UUID --cwd /workspace/app" ] || { echo "FAIL 10c: out=$out log=$(cat "$LOG")"; exit 1; }

echo "contrib/agent-hooks fixture tests PASS"
