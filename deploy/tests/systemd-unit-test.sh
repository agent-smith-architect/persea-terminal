#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
DEPLOY_DIR=$(cd -- "$SCRIPT_DIR/.." && pwd -P)
for command in systemd-analyze install mktemp; do command -v "$command" >/dev/null || { printf 'missing %s\n' "$command" >&2; exit 1; }; done

TMP=$(mktemp -d "${TMPDIR:-/tmp}/persea-terminal-systemd.XXXXXXXX")
cleanup() {
  local rc=$?
  chmod -R u+w -- "$TMP" 2>/dev/null || true
  rm -rf -- "$TMP"
  exit "$rc"
}
trap cleanup EXIT

candidate="$TMP/candidate"
root="$TMP/root"
unit_root="$root/etc/systemd/system"
"$DEPLOY_DIR/generate-candidate.sh" --host-config "$DEPLOY_DIR/host.example.json" --output "$candidate" >/dev/null
mkdir -p "$unit_root" "$root/opt/persea-terminal/releases/test/bin" "$root/usr/sbin"
printf 'test\n' >"$root/opt/persea-terminal/releases/test/bin/persea-terminal"
chmod 0555 "$root/opt/persea-terminal/releases/test/bin/persea-terminal"
printf '#!/usr/bin/env bash\nexit 0\n' >"$root/usr/sbin/tailscaled"
chmod 0555 "$root/usr/sbin/tailscaled"
ln -s releases/test "$root/opt/persea-terminal/current"
install -m 0444 "$candidate"/units/*.service "$unit_root/"
python3 - "$candidate/config/host.json" "$root/etc/passwd" "$root/etc/group" <<'PY'
import json, sys
manifest = json.load(open(sys.argv[1], encoding="utf-8"))
front = manifest["front"]
accounts = {front["user"]: front["uid"]}
accounts.update({realm["user"]: realm["uid"] for realm in manifest["realms"]})
with open(sys.argv[2], "w", encoding="utf-8") as handle:
    handle.write("root:x:0:0:root:/root:/bin/sh\n")
    for user, uid in accounts.items():
        handle.write(f"{user}:x:{uid}:{front['gid']}::/nonexistent/{user}:/bin/sh\n")
with open(sys.argv[3], "w", encoding="utf-8") as handle:
    handle.write("root:x:0:\n")
    handle.write(f"{front['group']}:x:{front['gid']}:{','.join(accounts)}\n")
PY
for target in sysinit.target basic.target multi-user.target network-online.target; do
  printf '[Unit]\nDescription=%s\n' "$target" >"$unit_root/$target"
done

mapfile -t managed_units <"$candidate/config/managed-units"
systemd-analyze --root="$root" verify "${managed_units[@]}" persea-terminal-tailscaled.service
guarded="$candidate/units/persea-terminal-broker-desk-a7.service"
grep -Fxq 'TemporaryFileSystem=/run/persea-terminal-desk-a7/unified-journal:rw,nosuid,nodev,noexec,noswap,size=96M,nr_inodes=256,mode=0700,uid=42001,gid=42003' "$guarded"
grep -Fxq 'MemoryHigh=850M' "$guarded"
grep -Fxq 'MemoryMax=1G' "$guarded"
grep -Fxq 'LimitCORE=0' "$guarded"
unguarded="$candidate/units/persea-terminal-broker-lab-k4.service"
! grep -Eq '^(TemporaryFileSystem|MemoryHigh|MemoryMax|LimitCORE)=' "$unguarded"
grep -Fxq 'ReadWritePaths=/var/lib/persea-terminal-staging/desk-a7' "$guarded"
! grep -Eq '^ReadWritePaths=' "$unguarded"
# host.example.json enables staging, so this pins the incident fix: the front
# unit keeps the alias store's exact-0700 state directory and never gains
# image directives.
grep -Fxq 'StateDirectoryMode=0700' "$candidate/units/persea-terminal-front.service"
grep -Fxq 'MemoryHigh=768M' "$candidate/units/persea-terminal-front.service"
grep -Fxq 'MemoryMax=1G' "$candidate/units/persea-terminal-front.service"
grep -Fxq 'Environment=GOMEMLIMIT=512MiB' "$candidate/units/persea-terminal-front.service"
grep -Fxq 'MemoryMax=512M' "$candidate/units/persea-terminal-tailscaled.service"
! grep -Eq '^MemoryHigh=' "$candidate/units/persea-terminal-tailscaled.service"
! grep -q 'persea-terminal-staging' "$candidate/units/persea-terminal-front.service"
# Production verification runs this gate too. Before systemd 250 the
# analyzer can verify syntax, but offline scoring needs a backport.
read -r _ version _ <<<"$(systemd-analyze --version)"
[[ $version =~ ^[0-9]+$ ]] || exit 1
offline=1
if ((version < 250)) && [[ $(systemd-analyze --help) != *--offline=* ]]; then
  offline=0
  printf 'systemd %s lacks offline security scoring. Unit syntax checks remain active.\n' "$version" >&2
fi
for unit in "$candidate"/units/*.service; do
  ((offline)) || break
  report="$TMP/$(basename "$unit").security"
  systemd-analyze security --offline=yes --no-pager "$unit" >"$report"
  score=$(sed -n 's/.*Overall exposure level.*: \([0-9][0-9.]*\) .*/\1/p' "$report")
  [[ -n $score ]] || { printf 'missing systemd security score for %s\n' "$unit" >&2; exit 1; }
  limit=3.0
  [[ $(basename "$unit") != persea-terminal-tailscaled.service ]] || limit=4.5
  awk -v score="$score" -v limit="$limit" 'BEGIN { exit !(score <= limit) }' || { printf 'systemd exposure %s exceeds %s for %s\n' "$score" "$limit" "$unit" >&2; exit 1; }
done
for profile in unix loopback remote; do
  # Every example uses LoadCredential. Only remote needs SocketBindDeny.
  ((version >= 247)) || break
  [[ $profile != remote || $version -ge 249 ]] || continue
  python3 - "$DEPLOY_DIR/host.stt.example.json" "$TMP/$profile.json" "$profile" <<'PY'
import json, sys
with open(sys.argv[1]) as f:
    manifest = json.load(f)
cfg = manifest["front"]["speech_to_text"]
if sys.argv[3] != "unix":
    del cfg["unix_socket"], cfg["socket_group"]
    cfg["endpoint_url"] = "http://127.0.0.1:8190"
if sys.argv[3] == "remote":
    cfg.update(endpoint_url="https://speech.example.org", allow_remote=True)
with open(sys.argv[2], "w") as f:
    json.dump(manifest, f)
PY
  "$DEPLOY_DIR/generate-candidate.sh" --host-config "$TMP/$profile.json" --output "$TMP/$profile" >/dev/null
  unit="$TMP/$profile/units/persea-terminal-front.service"
  install -m 0444 "$unit" "$unit_root/"
  systemd-analyze --root="$root" verify persea-terminal-front.service
  ((offline)) || continue
  report="$TMP/$profile.security"
  systemd-analyze security --offline=yes --no-pager "$unit" >"$report"
  score=$(sed -n 's/.*Overall exposure level.*: \([0-9][0-9.]*\) .*/\1/p' "$report")
  printf 'speech %s exposure %s\n' "$profile" "$score"
  # Opening IP address families and removing the IP deny list each
  # increase exposure. Keep the existing Unix and broker ceilings intact.
  case $profile in
    unix) limit=3.0 ;;
    loopback) limit=3.1 ;;
    remote) limit=3.3 ;;
  esac
  [[ -n $score ]] && awk -v score="$score" -v limit="$limit" 'BEGIN { exit !(score <= limit) }' || exit 1
done
# Exercise the same D-Bus queries as active verification without a live manager.
python3 - "$DEPLOY_DIR/speech-to-text.py" <<'PY'
import json, os, runpy, subprocess, sys
from unittest.mock import patch

speech = runpy.run_path(sys.argv[1])
token = "speech_to_text_token"
source = "/etc/fixture.token"

def manager(command, **kwargs):
    if command == ["systemd-analyze", "--version"]:
        return f"systemd {version}"
    assert command[0] == "busctl"
    if "introspect" in command:
        props = "".join(f'<property name="{name}"/>' for name in values)
        return f'<node><interface name="org.freedesktop.systemd1.Service">{props}</interface></node>'
    assert "get-property" in command
    key = command[-1]
    if key not in values:
        raise subprocess.CalledProcessError(1, command)
    return json.dumps({"data": values[key]})

with patch("subprocess.check_output", manager):
    for version in (249, 247, 246, 250):
        for enabled in (False, True):
            if enabled and version < 247:
                continue
            settings = speech["expected"]({"unix_socket": "/run/fixture.sock", "bearer_token_file": source} if enabled else {})
            values = {
                "RestrictAddressFamilies": [True, ["AF_UNIX"]], "SupplementaryGroups": [],
                "IPAddressDeny": [[2, [0]*4, 0], [10, [0]*16, 0]], "IPAddressAllow": [],
                "DropInPaths": [], "NeedDaemonReload": False,
            }
            if version >= 247:
                values["LoadCredential"] = [[token, source]] if enabled else []
            if version >= 249:
                values.update(SocketBindAllow=[], SocketBindDeny=[])
            if version >= 250:
                values["LoadCredentialEncrypted"] = []
            verify = speech["check_active"]
            args = (speech["FRONT"], str(os.getpid()), False, settings)
            verify(*args)
            for name in ("LoadCredential", "LoadCredentialEncrypted"):
                if name in values:
                    with patch.dict(values, {name: [["unexpected", source]]}):
                        try:
                            verify(*args)
                        except SystemExit as exc:
                            assert "active credential drift" in str(exc)
                        else:
                            raise AssertionError(f"systemd {version} accepted unexpected {name}")
PY
if ((offline)); then
  printf 'systemd unit syntax and offline security: PASS\n'
else
  printf 'systemd unit syntax: PASS\n'
fi
