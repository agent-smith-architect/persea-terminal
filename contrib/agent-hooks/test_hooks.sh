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
  out="$(printf '%s' "$payload" | env MOCK_LOG="$LOG" PERSEA_TERMINAL_BIN="$MOCK_BIN" TMUX="/tmp/tmux-1000/default,1,0" TMUX_PANE="%5" "$HOOK" "$@")"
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

echo "contrib/agent-hooks fixture tests PASS"
