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

# 11. PermissionRequest -> attention --update-only, PostToolUse -> working --update-only --only-from-state attention (Codex attention clearing).
res="$(run_case "codex-perm" '{"hook_event_name":"PermissionRequest","session_id":"cx-1"}' --provider codex)"
[ "$res" = $'\tagent mark --kind codex --state attention --quiet --update-only --id cx-1' ] || { echo "FAIL 11a: $res"; exit 1; }
res="$(run_case "codex-post-tool" '{"hook_event_name":"PostToolUse","session_id":"cx-1"}' --provider codex)"
[ "$res" = $'\tagent mark --kind codex --state working --quiet --update-only --only-from-state attention --id cx-1' ] || { echo "FAIL 11b: $res"; exit 1; }
# 11c. Oversized PostToolUse payloads (both 75 KiB parsed and >512 KiB truncated) MUST still clear attention!
BIG_75K="$(printf '{"hook_event_name":"PostToolUse","session_id":"cx-big75","tool_response":"%075000d"}' 0)"
res="$(run_case "codex-post-tool-75k" "$BIG_75K" --provider codex)"
[ "$res" = $'\tagent mark --kind codex --state working --quiet --update-only --only-from-state attention --id cx-big75' ] || { echo "FAIL 11c1: $res"; exit 1; }
BIG_600K="$(printf '{"hook_event_name":"PostToolUse","session_id":"cx-big600","tool_response":"%0600000d"}' 0)"
res="$(run_case "codex-post-tool-600k" "$BIG_600K" --provider codex)"
[ "$res" = $'\tagent mark --kind codex --state working --quiet --update-only --only-from-state attention --id cx-big600' ] || { echo "FAIL 11c2: $res"; exit 1; }

# 12. Codex automatic fork detection via line 1 of transcript_path (`payload.forked_from_id`).
CX_PARENT="11111111-2222-7333-8444-555555555555"
CX_CHILD="22222222-3333-7444-8555-666666666666"
CX_TRANSCRIPT="$TMP/codex-rollout.jsonl"
printf '{"timestamp":"2026-12-22T07:00:00Z","type":"session_meta","payload":{"id":"%s","forked_from_id":"%s"}}\n{"type":"msg"}\n' "$CX_CHILD" "$CX_PARENT" > "$CX_TRANSCRIPT"
res="$(run_case "codex-fork-start" "{\"hook_event_name\":\"SessionStart\",\"source\":\"fork\",\"session_id\":\"$CX_CHILD\",\"transcript_path\":\"$CX_TRANSCRIPT\",\"cwd\":\"/workspace/app\"}" --provider codex)"
[ "$res" = $'\tagent mark --kind codex --state idle --quiet --id '"$CX_CHILD"' --cwd /workspace/app --parent-id '"$CX_PARENT"' --relation fork' ] || { echo "FAIL 12a: $res"; exit 1; }
# Retry on UserPromptSubmit also picks up transcript parent.
res="$(run_case "codex-fork-prompt" "{\"hook_event_name\":\"UserPromptSubmit\",\"session_id\":\"$CX_CHILD\",\"transcript_path\":\"$CX_TRANSCRIPT\",\"cwd\":\"/workspace/app\"}" --provider codex)"
[ "$res" = $'\tagent mark --kind codex --state working --quiet --id '"$CX_CHILD"' --cwd /workspace/app --parent-id '"$CX_PARENT"' --relation fork' ] || { echo "FAIL 12b: $res"; exit 1; }
# Self-referential forked_from_id is ignored.
printf '{"type":"session_meta","payload":{"id":"%s","forked_from_id":"%s"}}\n' "$CX_CHILD" "$CX_CHILD" > "$CX_TRANSCRIPT"
res="$(run_case "codex-fork-self" "{\"hook_event_name\":\"SessionStart\",\"source\":\"fork\",\"session_id\":\"$CX_CHILD\",\"transcript_path\":\"$CX_TRANSCRIPT\"}" --provider codex)"
[ "$res" = $'\tagent mark --kind codex --state idle --quiet --id '"$CX_CHILD" ] || { echo "FAIL 12c: $res"; exit 1; }

# 13. Claude `/branch` automatic fork detection via nested `forkedFrom.sessionId` in transcript_path.
CC_PARENT="aaaaaaaa-1111-4222-8333-bbbbbbbbbbbb"
CC_CHILD="cccccccc-2222-4333-8444-dddddddddddd"
CC_TRANSCRIPT="$TMP/claude-branch.jsonl"
printf '{"type":"file-history-snapshot","messageId":"m0"}\n{"type":"user","sessionId":"%s","forkedFrom":{"sessionId":"%s","messageUuid":"m1"}}\n' "$CC_CHILD" "$CC_PARENT" > "$CC_TRANSCRIPT"
res="$(run_case "claude-branch-start" "{\"hook_event_name\":\"SessionStart\",\"session_id\":\"$CC_CHILD\",\"transcript_path\":\"$CC_TRANSCRIPT\",\"cwd\":\"/workspace/app\"}" --provider claude)"
[ "$res" = $'\tagent mark --kind claude --state idle --quiet --id '"$CC_CHILD"' --cwd /workspace/app --parent-id '"$CC_PARENT"' --relation fork' ] || { echo "FAIL 13a: $res"; exit 1; }
res="$(run_case "claude-branch-prompt" "{\"hook_event_name\":\"UserPromptSubmit\",\"session_id\":\"$CC_CHILD\",\"transcript_path\":\"$CC_TRANSCRIPT\"}" --provider claude)"
[ "$res" = $'\tagent mark --kind claude --state working --quiet --id '"$CC_CHILD"' --parent-id '"$CC_PARENT"' --relation fork' ] || { echo "FAIL 13b: $res"; exit 1; }

# 14. Claude `claude --resume <uuid> --fork-session` automatic fork detection from parent /proc/<pid>/cmdline.
HOOK_STATE="$TMP/hook-state"
mkdir -p "$FAKE_PROC/5151" "$HOOK_STATE"
printf '5151 (claude) S 100 5151 100 34821 5151 0 0 0 0 0 0 0 0 0 20 0 1 0 987654 0 0\n' > "$FAKE_PROC/5151/stat"
printf 'claude\0--resume\0%s\0--fork-session\0' "$CC_PARENT" > "$FAKE_PROC/5151/cmdline"
# 14a. Initial SessionStart (source=startup) captures parent from argv and claims (pid, start).
: > "$LOG"
printf '{"hook_event_name":"SessionStart","source":"startup","session_id":"%s","cwd":"/workspace/app"}' "$CC_CHILD" \
  | env MOCK_LOG="$LOG" PERSEA_TERMINAL_BIN="$MOCK_BIN" PERSEA_PROC_ROOT="$FAKE_PROC" PERSEA_HOOK_STATE_DIR="$HOOK_STATE" PERSEA_CLAUDE_HOOK_OWNER_PID=5151 TMUX="/tmp/tmux-1000/default,1,0" TMUX_PANE="%5" "$HOOK" --provider claude
[ "$(cat "$LOG")" = "agent mark --kind claude --state idle --quiet --id $CC_CHILD --cwd /workspace/app --parent-id $CC_PARENT --relation fork" ] || { echo "FAIL 14a: $(cat "$LOG")"; exit 1; }
# 14b. Later `/clear` (source=clear) MUST NOT inherit stale CLI `--resume` parent!
CC_CLEARED="eeeeeeee-3333-4444-8555-ffffffffffff"
: > "$LOG"
printf '{"hook_event_name":"SessionStart","source":"clear","session_id":"%s","cwd":"/workspace/app"}' "$CC_CLEARED" \
  | env MOCK_LOG="$LOG" PERSEA_TERMINAL_BIN="$MOCK_BIN" PERSEA_PROC_ROOT="$FAKE_PROC" PERSEA_HOOK_STATE_DIR="$HOOK_STATE" PERSEA_CLAUDE_HOOK_OWNER_PID=5151 TMUX="/tmp/tmux-1000/default,1,0" TMUX_PANE="%5" "$HOOK" --provider claude
[ "$(cat "$LOG")" = "agent mark --kind claude --state idle --quiet --id $CC_CLEARED --cwd /workspace/app" ] || { echo "FAIL 14b: $(cat "$LOG")"; exit 1; }
# 14c. In-process `/resume C` after SessionEnd cleared the marker MUST NOT inherit stale CLI `--resume A` parent!
CC_RESUMED="99999999-3333-4444-8555-888888888888"
: > "$LOG"
printf '{"hook_event_name":"SessionStart","source":"resume","session_id":"%s","cwd":"/workspace/app"}' "$CC_RESUMED" \
  | env MOCK_LOG="$LOG" PERSEA_TERMINAL_BIN="$MOCK_BIN" PERSEA_PROC_ROOT="$FAKE_PROC" PERSEA_HOOK_STATE_DIR="$HOOK_STATE" PERSEA_CLAUDE_HOOK_OWNER_PID=5151 TMUX="/tmp/tmux-1000/default,1,0" TMUX_PANE="%5" "$HOOK" --provider claude
[ "$(cat "$LOG")" = "agent mark --kind claude --state idle --quiet --id $CC_RESUMED --cwd /workspace/app" ] || { echo "FAIL 14c: $(cat "$LOG")"; exit 1; }
# 14d. UserPromptSubmit without transcript forkedFrom MUST NOT fall back to argv `--resume`!
: > "$LOG"
printf '{"hook_event_name":"UserPromptSubmit","session_id":"%s","cwd":"/workspace/app"}' "$CC_CLEARED" \
  | env MOCK_LOG="$LOG" PERSEA_TERMINAL_BIN="$MOCK_BIN" PERSEA_PROC_ROOT="$FAKE_PROC" PERSEA_HOOK_STATE_DIR="$HOOK_STATE" PERSEA_CLAUDE_HOOK_OWNER_PID=5151 TMUX="/tmp/tmux-1000/default,1,0" TMUX_PANE="%5" "$HOOK" --provider claude
[ "$(cat "$LOG")" = "agent mark --kind claude --state working --quiet --id $CC_CLEARED --cwd /workspace/app" ] || { echo "FAIL 14d: $(cat "$LOG")"; exit 1; }
# 14e. Fresh claude PID with `--resume=<uuid>` (no `--fork-session`) MUST NOT mark as fork!
mkdir -p "$FAKE_PROC/5152" "$FAKE_PROC/5153"
printf '5152 (claude) S 100 5152 100 34821 5152 0 0 0 0 0 0 0 0 0 20 0 1 0 987655 0 0\n' > "$FAKE_PROC/5152/stat"
printf 'claude\0--resume=%s\0' "$CC_PARENT" > "$FAKE_PROC/5152/cmdline"
: > "$LOG"
printf '{"hook_event_name":"SessionStart","source":"resume","session_id":"%s"}' "$CC_CHILD" \
  | env MOCK_LOG="$LOG" PERSEA_TERMINAL_BIN="$MOCK_BIN" PERSEA_PROC_ROOT="$FAKE_PROC" PERSEA_HOOK_STATE_DIR="$HOOK_STATE" PERSEA_CLAUDE_HOOK_OWNER_PID=5152 TMUX="/tmp/tmux-1000/default,1,0" TMUX_PANE="%5" "$HOOK" --provider claude
[ "$(cat "$LOG")" = "agent mark --kind claude --state idle --quiet --id $CC_CHILD" ] || { echo "FAIL 14e: $(cat "$LOG")"; exit 1; }
# 14f. Fresh claude PID with `-r <uuid> --fork-session` captures fork parent on first SessionStart.
printf '5153 (claude) S 100 5153 100 34821 5153 0 0 0 0 0 0 0 0 0 20 0 1 0 987656 0 0\n' > "$FAKE_PROC/5153/stat"
printf 'claude\0-r\0%s\0--fork-session\0' "$CC_PARENT" > "$FAKE_PROC/5153/cmdline"
# Seed unrelated non-stamp files and a stale numeric stamp in HOOK_STATE:
# unrelated files MUST survive cleanup, stale numeric stamp gets pruned!
: > "$HOOK_STATE/my_notes"
: > "$HOOK_STATE/tax_2026"
: > "$HOOK_STATE/999999_11111"
: > "$LOG"
printf '{"hook_event_name":"SessionStart","source":"startup","session_id":"%s"}' "$CC_CHILD" \
  | env MOCK_LOG="$LOG" PERSEA_TERMINAL_BIN="$MOCK_BIN" PERSEA_PROC_ROOT="$FAKE_PROC" PERSEA_HOOK_STATE_DIR="$HOOK_STATE" PERSEA_CLAUDE_HOOK_OWNER_PID=5153 TMUX="/tmp/tmux-1000/default,1,0" TMUX_PANE="%5" "$HOOK" --provider claude
[ "$(cat "$LOG")" = "agent mark --kind claude --state idle --quiet --id $CC_CHILD --parent-id $CC_PARENT --relation fork" ] || { echo "FAIL 14f: $(cat "$LOG")"; exit 1; }
[ -f "$HOOK_STATE/my_notes" ] && [ -f "$HOOK_STATE/tax_2026" ] && [ ! -e "$HOOK_STATE/999999_11111" ] || { echo "FAIL 14g: stale cleanup touched unrelated files or missed stale numeric stamp"; exit 1; }

# 14h. If initial SessionStart got its parent from transcript (or matched --resume ID),
# (pid, start) MUST STILL be claimed so a later `/resume C` never gets a false parent!
mkdir -p "$FAKE_PROC/5154"
printf '5154 (claude) S 100 5154 100 34821 5154 0 0 0 0 0 0 0 0 0 20 0 1 0 987657 0 0\n' > "$FAKE_PROC/5154/stat"
printf 'claude\0--resume\0%s\0--fork-session\0' "$CC_PARENT" > "$FAKE_PROC/5154/cmdline"
: > "$LOG"
printf '{"hook_event_name":"SessionStart","source":"startup","session_id":"%s","transcript_path":"%s"}' "$CC_CHILD" "$CC_TRANSCRIPT" \
  | env MOCK_LOG="$LOG" PERSEA_TERMINAL_BIN="$MOCK_BIN" PERSEA_PROC_ROOT="$FAKE_PROC" PERSEA_HOOK_STATE_DIR="$HOOK_STATE" PERSEA_CLAUDE_HOOK_OWNER_PID=5154 TMUX="/tmp/tmux-1000/default,1,0" TMUX_PANE="%5" "$HOOK" --provider claude
[ "$(cat "$LOG")" = "agent mark --kind claude --state idle --quiet --id $CC_CHILD --parent-id $CC_PARENT --relation fork" ] || { echo "FAIL 14h1: $(cat "$LOG")"; exit 1; }
: > "$LOG"
printf '{"hook_event_name":"SessionStart","source":"resume","session_id":"%s"}' "$CC_RESUMED" \
  | env MOCK_LOG="$LOG" PERSEA_TERMINAL_BIN="$MOCK_BIN" PERSEA_PROC_ROOT="$FAKE_PROC" PERSEA_HOOK_STATE_DIR="$HOOK_STATE" PERSEA_CLAUDE_HOOK_OWNER_PID=5154 TMUX="/tmp/tmux-1000/default,1,0" TMUX_PANE="%5" "$HOOK" --provider claude
[ "$(cat "$LOG")" = "agent mark --kind claude --state idle --quiet --id $CC_RESUMED" ] || { echo "FAIL 14h2: $(cat "$LOG")"; exit 1; }

# 14i. Symlinked HOOK_STATE directory MUST be refused (no file written or deleted through it).
SYM_TARGET="$TMP/sym-target"
mkdir -p "$SYM_TARGET"
: > "$SYM_TARGET/999998_11111"
ln -s "$SYM_TARGET" "$TMP/sym-state"
mkdir -p "$FAKE_PROC/5155"
printf '5155 (claude) S 100 5155 100 34821 5155 0 0 0 0 0 0 0 0 0 20 0 1 0 987658 0 0\n' > "$FAKE_PROC/5155/stat"
printf 'claude\0--resume\0%s\0--fork-session\0' "$CC_PARENT" > "$FAKE_PROC/5155/cmdline"
: > "$LOG"
printf '{"hook_event_name":"SessionStart","source":"startup","session_id":"%s"}' "$CC_CHILD" \
  | env MOCK_LOG="$LOG" PERSEA_TERMINAL_BIN="$MOCK_BIN" PERSEA_PROC_ROOT="$FAKE_PROC" PERSEA_HOOK_STATE_DIR="$TMP/sym-state" PERSEA_CLAUDE_HOOK_OWNER_PID=5155 TMUX="/tmp/tmux-1000/default,1,0" TMUX_PANE="%5" "$HOOK" --provider claude
[ -f "$SYM_TARGET/999998_11111" ] && [ ! -e "$SYM_TARGET/5155_987658" ] || { echo "FAIL 14i: symlinked state dir was accessed"; exit 1; }

echo "contrib/agent-hooks fixture tests PASS"
