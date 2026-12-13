#!/usr/bin/env bash
set -Eeuo pipefail

SCRIPT_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
# shellcheck disable=SC1091
source "$SCRIPT_DIR/lib.sh"

(($# == 0)) || persea_die 'uninstall.sh takes no arguments'
persea_init_root locked
persea_require_root
if [[ $PERSEA_HERMETIC == 1 ]]; then persea_require_hermetic_mocks systemctl; fi
install_root=$(persea_path "$PERSEA_INSTALL_ROOT")
unit_root=$(persea_path "$PERSEA_UNIT_ROOT")
[[ -d $install_root && ! -L $install_root ]] || persea_die 'installed root is missing or unsafe'
current_target=
for link in current previous; do
  if [[ -e $install_root/$link || -L $install_root/$link ]]; then
    [[ -L $install_root/$link ]] || persea_die "unsafe $link target"
    target=$(readlink -- "$install_root/$link")
    [[ $target == releases/* && $target != *'..'* ]] || persea_die "ambiguous $link target"
    [[ $link != current ]] || current_target=$target
  fi
done
[[ -n $current_target ]] || persea_die 'current release is missing'
current_release="$install_root/$current_target"
persea_verify_release "$current_release"
persea_read_release_inventory "$current_release" current_units
broker_units=("${current_units[@]:0:${#current_units[@]}-1}")
systemctl stop persea-terminal-front.service "${broker_units[@]}"
systemctl disable "${current_units[@]}"
for unit in "${current_units[@]}"; do
  [[ ! -e $unit_root/$unit || ( -f $unit_root/$unit && ! -L $unit_root/$unit ) ]] || persea_die "unsafe installed unit: $unit"
done
persea_remove_installed_units "$unit_root" "${current_units[@]}"
rm -f -- "$install_root/current" "$install_root/previous"
systemctl daemon-reload
# Staged operator images are ephemeral content on a 6-hour TTL; unlike the
# alias store, reviews, and notes they carry no identity worth preserving
# across an uninstall. Refuse removal if staging overlaps review or notes roots.
staging_root=$(persea_path "$(persea_release_staging_root "$current_release")")
review_root=$(persea_path "$(persea_release_review_root "$current_release")")
notes_root=$(persea_path "$(persea_release_notes_root "$current_release")")
python3 - "$staging_root" "$review_root" "$notes_root" <<'PY' || persea_die 'refusing uninstall staging removal overlapping preserved notes/reviews'
import os, sys
staging, review, notes = sys.argv[1], sys.argv[2], sys.argv[3]
def overlap(a, b):
    a, b = os.path.normpath(a), os.path.normpath(b)
    return a == b or a.startswith(b + "/") or b.startswith(a + "/")
for other, label in ((review, "review_root"), (notes, "notes_root")):
    if overlap(staging, other) or overlap(os.path.realpath(staging), os.path.realpath(other)):
        raise SystemExit(f"staging_root {staging} overlaps {label} {other}")
PY
staged_images_removed=0
if [[ -d $staging_root && ! -L $staging_root ]]; then
  rm -rf -- "$staging_root"
  staged_images_removed=1
fi
printf 'RELEASES_PRESERVED=%s\nALIAS_STORE_PRESERVED=%s\nACTIVATION_EVIDENCE_PRESERVED=%s\nNOTES_PRESERVED=%s\nSTAGED_IMAGES_REMOVED=%s\n' "$install_root/releases" "$(persea_path "$PERSEA_STATE_ROOT/aliases.json")" "$(persea_path "$PERSEA_EVIDENCE_ROOT")" "$notes_root" "$staged_images_removed"
