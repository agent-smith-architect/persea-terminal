#!/usr/bin/env bash
set -Eeuo pipefail

SCRIPT_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
# shellcheck disable=SC1091
source "$SCRIPT_DIR/lib.sh"

target=
activate_local=0
keep_releases=${PERSEA_KEEP_RELEASES:-5}
while (($#)); do
  case $1 in
    --to-release) [[ $# -ge 2 ]] || persea_die 'missing --to-release value'; target=$2; shift 2 ;;
    --activate-local) activate_local=1; shift ;;
    --keep-releases) [[ $# -ge 2 ]] || persea_die 'missing --keep-releases value'; keep_releases=$2; shift 2 ;;
    --no-prune) keep_releases=0; shift ;;
    *) persea_die "unknown argument: $1" ;;
  esac
done
persea_validate_keep_releases "$keep_releases"
persea_init_root locked
persea_require_root
if [[ $PERSEA_HERMETIC == 1 ]]; then persea_require_hermetic_mocks systemctl; fi

install_root=$(persea_path "$PERSEA_INSTALL_ROOT")
unit_root=$(persea_path "$PERSEA_UNIT_ROOT")
live_host=$PERSEA_HOST_MANIFEST_PATH
[[ -d $install_root && ! -L $install_root ]] || persea_die 'installed root is missing or unsafe'
[[ -L $install_root/current ]] || persea_die 'current is not an exact symlink'
current=$(readlink -- "$install_root/current")
[[ $current == releases/* && $current != *'..'* ]] || persea_die 'current target is ambiguous'
current_release="$install_root/$current"
persea_verify_release "$current_release"
cmp -s "$live_host" "$current_release/config/host.json" || persea_die 'live host manifest does not match the current release'
persea_assert_installed_units "$current_release" "$unit_root"
current_units=()
persea_read_release_inventory "$current_release" current_units

old_previous_present=0
old_previous=
if [[ -e $install_root/previous || -L $install_root/previous ]]; then
  [[ -L $install_root/previous ]] || persea_die 'previous is not an exact symlink'
  old_previous=$(readlink -- "$install_root/previous")
  [[ $old_previous == releases/* && $old_previous != *'..'* && -d $install_root/$old_previous && ! -L $install_root/$old_previous ]] || persea_die 'previous target is ambiguous'
  old_previous_present=1
fi
if [[ -z $target ]]; then
  [[ -L $install_root/previous ]] || persea_die 'no previous release is recorded'
  target=$(readlink -- "$install_root/previous")
fi
[[ $target == releases/* && $target != *'..'* ]] || persea_die 'rollback target must be a relative releases/ path'
[[ $target != "$current" ]] || persea_die 'rollback target is already current'
target_release="$install_root/$target"
persea_verify_release "$target_release"
target_units=()
persea_read_release_inventory "$target_release" target_units
persea_load_release_manifest "$target_release"
persea_verify_host_accounts
persea_verify_speech preflight
# Preflight helper: refuse rollback to an older target release whose broker
# .titles.json reader ceiling is smaller than any live notes .titles.json
# sidecar (preventing lossy malformed-sidecar rewrite). Checked both BEFORE
# stopping services (fast refusal) and immediately AFTER broker shutdown
# (closing any concurrent write window under the restoration trap).
check_rollback_titles_compat() {
  python3 - "$PERSEA_ROOT_PREFIX" "$target_release" "$current_release" <<'PY' || return 1
import json, os, re, stat, sys
from pathlib import Path

root_prefix = sys.argv[1]
target_rel = Path(sys.argv[2])
current_rel = Path(sys.argv[3])

# Releases prior to v0.1.94 used a 128 KiB ceiling; v0.1.94+ declares
# PERSEA_NOTES_TITLES_MAX_BYTES inside libexec/host-config.py.
target_limit = 128 * 1024
gen_path = target_rel / "libexec" / "host-config.py"
if gen_path.is_file():
    m = re.search(r"^PERSEA_NOTES_TITLES_MAX_BYTES\s*=\s*(\d+)\b", gen_path.read_text(encoding="utf-8"), re.M)
    if m:
        target_limit = int(m.group(1))

note_dirs: set[str] = set()
for rel in (target_rel, current_rel):
    cfg_dir = rel / "config"
    if not cfg_dir.is_dir():
        continue
    for broker_cfg in sorted(cfg_dir.glob("broker-*.json")):
        if not broker_cfg.is_file():
            continue
        data = json.loads(broker_cfg.read_text(encoding="utf-8"))
        nd = data.get("notes_dir")
        if isinstance(nd, str) and nd.startswith("/"):
            note_dirs.add(os.path.normpath(root_prefix + nd))

for nd in sorted(note_dirs):
    titles_path = os.path.join(nd, ".titles.json")
    try:
        st = os.lstat(titles_path)
    except FileNotFoundError:
        continue
    if stat.S_ISREG(st.st_mode) and st.st_size > target_limit:
        raise SystemExit(
            f"live notes titles sidecar {titles_path} ({st.st_size} bytes) exceeds target release ceiling ({target_limit} bytes)"
        )
PY
}
check_rollback_titles_compat || persea_die 'rollback refused: live notes titles sidecar exceeds target release limit'
target_broker_units=("${PERSEA_BROKER_UNITS[@]}")

declare -A current_set=() target_set=() union_seen=() was_active_set=()
for unit in "${current_units[@]}"; do current_set[$unit]=1; done
for unit in "${target_units[@]}"; do target_set[$unit]=1; done
union_units=()
for unit in "${current_units[@]}" "${target_units[@]}"; do
  [[ -n ${union_seen[$unit]+x} ]] && continue
  union_seen[$unit]=1
  union_units+=("$unit")
done
current_only=()
target_only=()
union_brokers=()
current_broker_units=()
for unit in "${current_units[@]}"; do [[ -n ${target_set[$unit]+x} ]] || current_only+=("$unit"); done
for unit in "${target_units[@]}"; do [[ -n ${current_set[$unit]+x} ]] || target_only+=("$unit"); done
for unit in "${union_units[@]}"; do [[ $unit == persea-terminal-front.service ]] || union_brokers+=("$unit"); done
for unit in "${current_units[@]}"; do [[ $unit == persea-terminal-front.service ]] || current_broker_units+=("$unit"); done
stop_order=(persea-terminal-front.service "${union_brokers[@]}")

was_enabled=()
was_active=()
for unit in "${union_units[@]}"; do
  if systemctl is-enabled --quiet "$unit" 2>/dev/null; then was_enabled+=("$unit"); fi
  if systemctl is-active --quiet "$unit" 2>/dev/null; then was_active+=("$unit"); was_active_set[$unit]=1; fi
done

# The sidecar is a reverse-dependent lifecycle, not part of a release's
# application-unit inventory. Snapshot both intents before the first front
# stop: stopping the front can stop the sidecar, while enablement survives.
sidecar_unit=persea-terminal-tailscaled.service
sidecar_was_active=0
sidecar_was_enabled=0
if systemctl is-active --quiet "$sidecar_unit" 2>/dev/null; then sidecar_was_active=1; fi
if systemctl is-enabled --quiet "$sidecar_unit" 2>/dev/null; then sidecar_was_enabled=1; fi
sidecar_managed=$((sidecar_was_active || sidecar_was_enabled))
if ((activate_local && sidecar_was_enabled && !sidecar_was_active)); then
  persea_die 'enabled Persea Terminal sidecar is inactive; refusing activated rollback before mutation'
fi
start_sidecar() {
  systemctl start "$sidecar_unit" || {
    printf 'persea-terminal deploy: sidecar recovery start failed: %s\n' "$sidecar_unit" >&2
    return 1
  }
}

work=$(mktemp -d /tmp/ptrb.XXXXXXXX)
chmod 0700 "$work"
cp -- "$live_host" "$work/host.json"
temporary_targets=()
cleanup() {
  local rc=$? path
  for path in "${temporary_targets[@]}"; do
    [[ $path == "$install_root"/.* || $path == "$unit_root"/.* || $path == "$(dirname -- "$live_host")"/.* ]] && rm -f -- "$path"
  done
  rm -rf -- "$work"
  exit "$rc"
}
trap cleanup EXIT

restoration_in_progress=0
restore_source() {
  local rc=$1 cleanup_rc=0 host_restore
  trap - ERR INT TERM HUP
  if ((restoration_in_progress)); then exit "$rc"; fi
  restoration_in_progress=1
  set +e
  systemctl stop "${stop_order[@]}" || cleanup_rc=1
  systemctl disable "${union_units[@]}" || cleanup_rc=1
  persea_install_release_units "$current_release" "$unit_root" || cleanup_rc=1
  persea_remove_installed_units "$unit_root" "${target_only[@]}" || cleanup_rc=1
  host_restore="$(dirname -- "$live_host")/.host.json.rollback.$$"
  if [[ $PERSEA_HERMETIC == 1 ]]; then
    install -m 0600 "$work/host.json" "$host_restore" || cleanup_rc=1
  else
    install -o root -g root -m 0600 "$work/host.json" "$host_restore" || cleanup_rc=1
  fi
  mv -Tf -- "$host_restore" "$live_host" || cleanup_rc=1
  ln -s -- "$current" "$install_root/.current.rollback.$$" &&
    mv -Tf -- "$install_root/.current.rollback.$$" "$install_root/current" || cleanup_rc=1
  if ((old_previous_present)); then
    ln -s -- "$old_previous" "$install_root/.previous.rollback.$$" &&
      mv -Tf -- "$install_root/.previous.rollback.$$" "$install_root/previous" || cleanup_rc=1
  else
    rm -f -- "$install_root/previous" || cleanup_rc=1
  fi
  systemctl daemon-reload || cleanup_rc=1
  ((${#was_enabled[@]} == 0)) || systemctl enable "${was_enabled[@]}" || cleanup_rc=1
  if ((sidecar_managed)); then
    if ((sidecar_was_enabled)); then systemctl enable "$sidecar_unit" || cleanup_rc=1; else systemctl disable "$sidecar_unit" || cleanup_rc=1; fi
  fi
  for unit in "${current_broker_units[@]}"; do
    [[ -n ${was_active_set[$unit]+x} ]] || continue
    systemctl start "$unit" || cleanup_rc=1
  done
  if [[ -n ${was_active_set[persea-terminal-front.service]+x} ]]; then systemctl start persea-terminal-front.service || cleanup_rc=1; fi
  if ((sidecar_was_active)); then start_sidecar || cleanup_rc=1; fi
  "$SCRIPT_DIR/verify.sh" >/dev/null || cleanup_rc=1
  if ((activate_local)); then
    if ((sidecar_was_active)); then
      "$SCRIPT_DIR/verify.sh" --require-active --require-sidecar >/dev/null || cleanup_rc=1
    else
      "$SCRIPT_DIR/verify.sh" --require-active >/dev/null || cleanup_rc=1
    fi
  fi
  if ((cleanup_rc)); then printf 'persea-terminal deploy: rollback source restoration failed; sidecar recovery or verification is incomplete\n' >&2; fi
  exit "$rc"
}

# Persist historical durable Notes/Reviews roots from all retained releases
# (including legacy unmarked pre-v0.1.94 custom roots) BEFORE mutating services
# or allowing post-rollback retention to prune older releases.
persea_record_durable_storage_roots "$install_root"

trap 'restore_source $?' ERR
trap 'restore_source 130' INT
trap 'restore_source 143' TERM
trap 'restore_source 129' HUP

systemctl stop "${stop_order[@]}"
# Re-verify .titles.json ceiling once brokers have stopped (under restore_source
# trap) so a concurrent title write just before stop cannot slip past preflight.
check_rollback_titles_compat || {
  printf 'persea-terminal deploy: rollback refused after broker stop: live notes titles sidecar exceeds target release limit\n' >&2
  false
}
# Clean only exact broker-managed general staged files (file-<32hex><ext> and
# .file-<32hex>.tmp) before rolling back so an older release whose broker only
# recognizes img-* cannot have its staging quota permanently occupied.
python3 - "$PERSEA_ROOT_PREFIX" "$current_release" "$target_release" <<'PY'
import json, os, re, stat, sys
from pathlib import Path

managed = re.compile(r"^(?:file-[0-9a-f]{32}(?:\.[a-z0-9]{1,12}|\.tar\.(?:gz|bz2|xz|zst|lz4))?|\.file-[0-9a-f]{32}\.tmp)$")
dirs: set[Path] = set()
protected_dirs: set[str] = set()
root_prefix = sys.argv[1]
def overlap(a: str, b: str) -> bool:
    return a == b or a.startswith(b + "/") or b.startswith(a + "/")
for rel in sys.argv[2:]:
    cfg_dir = Path(rel) / "config"
    if not cfg_dir.is_dir():
        continue
    for broker_cfg in cfg_dir.glob("broker-*.json"):
        try:
            data = json.loads(broker_cfg.read_text(encoding="utf-8"))
        except Exception:
            continue
        for key in ("notes_dir", "review_dir"):
            protected = data.get(key)
            if isinstance(protected, str) and protected.startswith("/"):
                protected_dirs.add(os.path.normpath(root_prefix + protected))
        staging = data.get("image_staging_dir")
        if isinstance(staging, str) and staging.startswith("/"):
            dirs.add(Path(os.path.normpath(root_prefix + staging)))

for directory in sorted(dirs):
    sdir = str(directory)
    rdir = os.path.realpath(sdir)
    for protected in sorted(protected_dirs):
        rprot = os.path.realpath(protected)
        if overlap(sdir, protected) or overlap(rdir, rprot):
            raise SystemExit(f"refusing rollback staging cleanup: {sdir} overlaps protected store {protected}")

for directory in sorted(dirs):
    try:
        info = os.lstat(directory)
    except OSError:
        continue
    if not stat.S_ISDIR(info.st_mode):
        continue
    try:
        entries = os.listdir(directory)
    except OSError:
        continue
    for name in entries:
        if not managed.fullmatch(name):
            continue
        path = directory / name
        try:
            st = os.lstat(path)
            if stat.S_ISREG(st.st_mode):
                os.unlink(path)
        except OSError:
            pass
PY
systemctl disable "${union_units[@]}"
persea_install_release_units "$target_release" "$unit_root"
persea_remove_installed_units "$unit_root" "${current_only[@]}"
host_new="$(dirname -- "$live_host")/.host.json.new.$$"
temporary_targets+=("$host_new")
if [[ $PERSEA_HERMETIC == 1 ]]; then
  install -m 0600 "$target_release/config/host.json" "$host_new"
else
  install -o root -g root -m 0600 "$target_release/config/host.json" "$host_new"
fi
mv -Tf -- "$host_new" "$live_host"
ln -s -- "$target" "$install_root/.current.rollback.$$"
temporary_targets+=("$install_root/.current.rollback.$$")
mv -Tf -- "$install_root/.current.rollback.$$" "$install_root/current"
ln -s -- "$current" "$install_root/.previous.rollback.$$"
temporary_targets+=("$install_root/.previous.rollback.$$")
mv -Tf -- "$install_root/.previous.rollback.$$" "$install_root/previous"
systemctl daemon-reload
"$SCRIPT_DIR/verify.sh" >/dev/null
if ((activate_local)); then
  for unit in "${target_broker_units[@]}"; do systemctl start "$unit"; done
  systemctl start persea-terminal-front.service
  systemctl enable "${target_units[@]}"
  if ((sidecar_managed)); then
    if ((sidecar_was_enabled)); then systemctl enable "$sidecar_unit"; else systemctl disable "$sidecar_unit"; fi
  fi
  if ((sidecar_was_active)); then
    start_sidecar
    "$SCRIPT_DIR/verify.sh" --require-active --require-sidecar >/dev/null
  else
    "$SCRIPT_DIR/verify.sh" --require-active >/dev/null
  fi
fi
trap - ERR INT TERM HUP
persea_prune_releases "$keep_releases"
printf 'CURRENT=%s\nRECOVERABLE_RELEASE=%s\nALIAS_STORE_PRESERVED=%s\nACTIVATION_EVIDENCE_PRESERVED=%s\n' "$target" "$current" "$(persea_path "$PERSEA_STATE_ROOT/aliases.json")" "$(persea_path "$PERSEA_EVIDENCE_ROOT")"
