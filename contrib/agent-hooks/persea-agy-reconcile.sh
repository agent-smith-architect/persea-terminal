#!/usr/bin/env bash
# Optional one-shot reconciler for already-running Antigravity (`agy`) sessions
# started before hooks were configured. Inspects the current user's tmux panes
# and publishes `@persea_agent` ONLY when:
#   1. Exactly ONE live foreground `agy` process owns the pane's controlling TTY.
#   2. That process holds open a UNIQUE valid UUID presence lock file.
#
# Not a daemon: run once manually after enabling hooks to backfill existing
# long-lived `agy` panes. Does not pass `--force`, preserving foreground-TTY
# and nested-parent protection.

set -euo pipefail

BIN="${PERSEA_TERMINAL_BIN:-persea-terminal}"
SOCK="${PERSEA_TMUX_SOCKET:-/tmp/tmux-$(id -u)/default}"
PRESENCE_DIR="${HOME}/.gemini/antigravity-cli/presence"

if [ ! -S "$SOCK" ] || ! command -v "$BIN" >/dev/null 2>&1; then
  exit 0
fi

# Snapshot process table once (pid, ppid, pgrp, tpgid, tty, comm).
PS_TABLE="$(ps -u "$(id -u)" -o pid=,ppid=,pgrp=,tpgid=,comm= 2>/dev/null || true)"
[ -n "$PS_TABLE" ] || exit 0

SEP=$'\x1f'
tmux -N -S "$SOCK" list-panes -a -F "#{pane_id}${SEP}#{pane_pid}${SEP}#{pane_tty}" |
while IFS="$SEP" read -r pane_id pane_pid pane_tty; do
  [ -n "$pane_id" ] && [ -n "$pane_pid" ] || continue

  # Find ALL live foreground `agy` processes descending from pane_pid (pgrp == tpgid).
  mapfile -t agy_pids < <(printf '%s\n' "$PS_TABLE" | awk -v root="$pane_pid" '
    { pid=$1; ppid[pid]=$2; pgrp[pid]=$3; tpgid[pid]=$4; comm[pid]=$5 }
    END {
      for (p in comm) {
        if (comm[p] != "agy") continue;
        if (tpgid[p] <= 0 || pgrp[p] != tpgid[p]) continue;
        cur = p; hops = 0;
        while (cur > 1 && hops <= 16) {
          if (cur == root) { print p; break }
          cur = ppid[cur]; hops++;
        }
      }
    }
  ')
  # Require a UNIQUE foreground agy process in this pane.
  [ "${#agy_pids[@]}" -eq 1 ] || continue
  agy_pid="${agy_pids[0]}"

  # Inspect open file descriptors of the unique foreground agy process for a
  # single valid UUID presence lock.
  uuids="$(
    for fd in "/proc/$agy_pid/fd"/*; do
      target="$(readlink "$fd" 2>/dev/null || true)"
      case "$target" in
        "$PRESENCE_DIR"/*.lock)
          base="${target##*/}"
          stem="${base%.lock}"
          if [[ "$stem" =~ ^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$ ]]; then
            printf '%s\n' "$stem"
          fi
          ;;
      esac
    done | sort -u
  )"
  count="$(printf '%s\n' "$uuids" | sed '/^$/d' | wc -l)"
  [ "$count" -eq 1 ] || continue
  conv_id="$(printf '%s\n' "$uuids" | sed '/^$/d' | head -n 1)"

  # Publish with honest `unknown` state (we did not observe live activity) and
  # omit `--cwd` rather than guessing launch_cwd from mutable /proc/cwd.
  "$BIN" agent mark \
    --tmux-socket "$SOCK" \
    --pane "$pane_id" \
    --pid "$agy_pid" \
    --kind antigravity \
    --id "$conv_id" \
    --state unknown \
    --quiet || true
done
