#!/usr/bin/env python3
from __future__ import annotations

import copy
import hashlib
import json
import os
import runpy
import shutil
import socket
import struct
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest import mock


DEPLOY = Path(__file__).resolve().parents[1]
PROJECT = DEPLOY.parent
HELPER = DEPLOY / "host-config.py"


def fixture() -> dict:
    return {
        "version": 1,
        "front": {"user": "termop_q7", "uid": 42001, "group": "termshare_x9", "gid": 42003},
        "ingress": {
            "canonical_host": "terminal.testing-f8.ts.net",
            "operator_login": "operator-q7@example.invalid",
            "max_connections": 64,
        },
        "tailscale": {
            "service": "svc:terminal",
            "sidecar_hostname": "terminal-sidecar",
            "sidecar_tag": "tag:terminal-service",
            "tailnet_suffix": "testing-f8.ts.net",
            "protected_main_dns_name": "console.testing-f8.ts.net",
        },
        "realms": [
            {
                "id": "desk-a7",
                "display_name": "Operator Q7",
                "user": "termop_q7",
                "uid": 42001,
                "image_staging": False,
                "session_create": {"enabled": True, "servers": ["primary"]},
                "unified_terminal_dev": {"enabled": True, "server": "primary", "session": "unified-dev", "observer_session": "observer-main"},
                "servers": [{"label": "primary", "socket_name": "main-a7"}],
            },
            {
                "id": "lab-k4",
                "display_name": "Automation K4",
                "user": "tmuxbot_k4",
                "uid": 42002,
                "image_staging": False,
                "session_create": {"enabled": True, "servers": ["primary"]},
                "unified_terminal_dev": {"enabled": True, "server": "primary", "session": "unified-dev", "observer_session": "observer-main"},
                "servers": [{"label": "primary", "socket_path": "/srv/tmux-k4/main.sock"}],
            },
        ],
    }


class HostConfigTest(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory(prefix="pt-host-config-")
        self.root = Path(self.temp.name)

    def tearDown(self) -> None:
        self.temp.cleanup()

    def write(self, value: object, name: str = "host.json") -> Path:
        path = self.root / name
        path.write_text(json.dumps(value, ensure_ascii=False), encoding="utf-8")
        return path

    def run_helper(self, *args: object, success: bool = True) -> subprocess.CompletedProcess[bytes]:
        result = subprocess.run(
            ["python3", os.fspath(HELPER), *(os.fspath(value) for value in args)],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            check=False,
        )
        self.assertEqual(
            result.returncode == 0,
            success,
            msg=f"stdout={result.stdout!r} stderr={result.stderr!r}",
        )
        return result

    def assert_invalid(self, mutate) -> None:
        value = fixture()
        mutate(value)
        self.run_helper("validate", self.write(value), success=False)

    def test_speech_diagnostics(self) -> None:
        script = str(DEPLOY / "speech-to-text.py")
        group_id = runpy.run_path(script)["group_id"]
        with mock.patch("subprocess.run", return_value=subprocess.CompletedProcess([], 2, stdout="")):
            with self.assertRaisesRegex(SystemExit, "missing speech socket group: fixture-voice$"):
                group_id("fixture-voice")
            with self.assertRaisesRegex(SystemExit, "unsafe speech socket group$"):
                group_id("invalid\nname")
        with mock.patch("sys.argv", [script, str(self.root / "absent"), "digest", "", "preflight"]):
            with self.assertRaisesRegex(SystemExit, r"^persea-terminal deploy: speech transport or application sandbox check failed \(FileNotFoundError\)$"):
                runpy.run_path(script, run_name="__main__")

    def test_speech_socket_access(self) -> None:
        # Use real inode modes and a synthetic service identity distinct from
        # the test runner. No privileged account or group changes are needed.
        preflight = runpy.run_path(str(DEPLOY / "speech-to-text.py"))["preflight"]
        self.root.chmod(0o755)
        gateway = self.root / "gateway"
        gateway.mkdir()
        address = gateway / "api.sock"
        with socket.socket(socket.AF_UNIX) as listener:
            listener.bind(str(address))
            gateway_gid = gateway.stat().st_gid
            front = fixture()["front"]
            front.update(uid=os.getuid() + 1, gid=gateway_gid + 1)
            cfg = {"enabled": True, "provider": "openai", "unix_socket": "/gateway/api.sock"}
            front["speech_to_text"] = cfg

            def check(error=None, *, extra_groups=()):
                with mock.patch("subprocess.check_output", return_value="systemd 249"), \
                        mock.patch("subprocess.run", return_value=mock.Mock(returncode=0, stdout=f"fixture-voice:x:{gateway_gid}:")), \
                        mock.patch("os.getgrouplist", return_value=[front["gid"], *extra_groups]):
                    if error:
                        with self.assertRaisesRegex(SystemExit, error):
                            preflight(self.root, front)
                    else:
                        preflight(self.root, front)

            gateway.chmod(0o750)
            address.chmod(0o660)
            with self.subTest("unrelated group"):
                check("cannot traverse")
            with self.subTest("existing supplementary group"):
                check(extra_groups=[gateway_gid])
            if gateway_gid != 0:
                cfg["socket_group"] = "fixture-voice"
            else:
                front["gid"] = gateway_gid
            with self.subTest("matching group"):
                check()
            gateway.chmod(0o700)
            with self.subTest("owner-only directory"):
                check("cannot traverse")
            gateway.chmod(0o750)
            address.chmod(0o640)
            with self.subTest("read-only group"):
                check("cannot write")
            address.unlink()
            with self.subTest("offline"):
                check()
            gateway.chmod(0o700)
            with self.subTest("offline with inaccessible directory"):
                check("cannot traverse")

            # A named user takes precedence over group permissions, subject
            # to the ACL mask. The mode alone cannot distinguish these cases.
            with mock.patch("os.getxattr") as read_acl:
                gateway.chmod(0o750)
                cfg.pop("socket_group", None)
                front["gid"] = gateway_gid + 1
                for permission in (1, 0):
                    acl = [(1, 7, 0xffffffff), (2, permission, front["uid"]),
                           (4, 5, 0xffffffff), (16, 5, 0xffffffff), (32, 0, 0xffffffff)]
                    read_acl.return_value = struct.pack("<I", 2) + b"".join(struct.pack("<HHI", *e) for e in acl)
                    with self.subTest(named_acl=permission):
                        check(None if permission else "cannot traverse", extra_groups=() if permission else (gateway_gid,))

    def test_speech_to_text(self) -> None:
        cases = json.loads((DEPLOY.parent / "internal/config/testdata/speech_to_text.json").read_text())
        base = {"enabled": True, "provider": "openai"}
        for bad in cases["invalid"] + [
            {"unix_socket": "/run/persea-terminal-desk-a7/broker.sock"},
            {"unix_socket": "/run/a", "bearer_token_credential": "speech_to_text_token"},
        ]:
            with self.subTest(bad=bad):
                self.assert_invalid(lambda m: m["front"].update(speech_to_text=base | bad))
        for index, valid in enumerate([None] + cases["valid"]):
            manifest = fixture()
            if valid:
                manifest["front"]["speech_to_text"] = base | valid
            out = self.root / str(index)
            self.run_helper("render", self.write(manifest), out)
            actual = json.loads((out / "config/front.json").read_text()).get("speech_to_text")
            unix = ["RestrictAddressFamilies=AF_UNIX", "IPAddressDeny=any"]
            expected = unix.copy()
            if valid:
                cfg = {"path": "/v1/audio/transcriptions", "max_bytes": 8388608, "max_duration_seconds": 300} | base | valid
                if "endpoint_url" in valid:
                    expected = ["RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6"]
                    expected += ["SocketBindDeny=any"] if valid.get("allow_remote") else ["IPAddressDeny=any", "IPAddressAllow=localhost"]
                if "socket_group" in valid:
                    expected.append("SupplementaryGroups=" + valid["socket_group"])
                if "bearer_token_file" in valid:
                    expected.append("LoadCredential=speech_to_text_token:" + cfg.pop("bearer_token_file"))
                    cfg["bearer_token_credential"] = "speech_to_text_token"
                self.assertEqual(actual, cfg)
            else:
                self.assertIsNone(actual)
            for unit in (out / "units").glob("*.service"):
                if "tailscaled" in unit.name:
                    continue
                lines = [line for line in unit.read_text().splitlines() if line.startswith(
                    ("RestrictAddressFamilies=", "IPAddress", "SocketBind", "SupplementaryGroups=", "LoadCredential"))]
                self.assertCountEqual(lines, expected if "front" in unit.name else unix)

    def test_render_is_complete_deterministic_and_host_bound(self) -> None:
        manifest = self.write(fixture())
        first = self.root / "first"
        second = self.root / "second"
        self.run_helper("render", manifest, first)
        self.run_helper("render", manifest, second)
        expected = {
            "config/broker-desk-a7.json",
            "config/broker-lab-k4.json",
            "config/front.json",
            "config/host.json",
            "config/managed-units",
            "config/resolved-host.json",
            "units/persea-terminal-broker-desk-a7.service",
            "units/persea-terminal-broker-lab-k4.service",
            "units/persea-terminal-front.service",
            "units/persea-terminal-tailscaled.service",
        }
        actual = {path.relative_to(first).as_posix() for path in first.rglob("*") if path.is_file()}
        self.assertEqual(actual, expected)
        for relative in expected:
            self.assertEqual((first / relative).read_bytes(), (second / relative).read_bytes())
        serving_hashes = {
            "config/broker-desk-a7.json": "066cbb0166f7f7937c7cfa0cf6a292d2f2aab1a1a454dec643f29aaba656b907",
            "config/broker-lab-k4.json": "52a2f062d4ca20f41ddf63d4d5823dcb7ce4c6b9da454336e9438fa98c0d20b1",
            "units/persea-terminal-broker-desk-a7.service": "b5b08ceb4a7c777deaaaac10f40624882d62cf773837bb38f8e1f94680d7d649",
            "units/persea-terminal-broker-lab-k4.service": "2d7c989e1a5188b88a332e5812388b01461ca6a27808ddcf140b72d2e605b9da"
        }
        for relative, expected_hash in serving_hashes.items():
            self.assertEqual(hashlib.sha256((first / relative).read_bytes()).hexdigest(), expected_hash)
        self.assertEqual((first / "config/host.json").read_bytes(), manifest.read_bytes())
        resolved = json.loads((first / "config/resolved-host.json").read_text(encoding="utf-8"))
        self.assertEqual(resolved["manifest_sha256"], hashlib.sha256(manifest.read_bytes()).hexdigest())
        self.assertEqual(
            (first / "config/managed-units").read_text(encoding="utf-8").splitlines(),
            [
                "persea-terminal-broker-desk-a7.service",
                "persea-terminal-broker-lab-k4.service",
                "persea-terminal-front.service",
            ],
        )
        self.run_helper("verify-release", manifest, first)

    def test_records_have_terminal_digest_and_no_shell_code(self) -> None:
        manifest = self.write(fixture())
        output = self.run_helper("records", manifest).stdout.split(b"\0")
        self.assertEqual(output[0], b"V1")
        self.assertEqual(output[-3], b"END")
        self.assertEqual(output[-2], hashlib.sha256(manifest.read_bytes()).hexdigest().encode())
        self.assertEqual(output[-1], b"")

    def test_diagnostic_directory_matches_runtime_boundary_before_render(self) -> None:
        root = "/var/lib/persea-terminal-diagnostics"
        for directory in ("/tmp/old-capture", root, root + "-other/capture",
                          root + "/../escape", root + "/capture/", root + "//capture",
                          root + "/capture\nother-path"):
            with self.subTest(directory=directory):
                value = fixture()
                value["front"]["diagnostic_trace_dir"] = directory
                output = self.root / "refused-diagnostic"
                self.run_helper("render", self.write(value), output, success=False)
                self.assertFalse(output.exists())
        value = fixture()
        directory = root + "/capture/run-1"
        value["front"]["diagnostic_trace_dir"] = directory
        output = self.root / "valid-diagnostic"
        self.run_helper("render", self.write(value), output)
        front = json.loads((output / "config/front.json").read_text())
        self.assertEqual(front["diagnostic_trace_dir"], directory)
        self.assertIn(directory, (output / "units/persea-terminal-front.service").read_text())

    def test_missing_or_disabled_unified_serving_policy_cannot_render(self) -> None:
        for disabled in (False, True):
            value = fixture()
            if disabled:
                value["realms"][0]["unified_terminal_dev"]["enabled"] = False
            else:
                value["realms"][0].pop("unified_terminal_dev")
            output = self.root / "refused"
            self.run_helper("render", self.write(value), output, success=False)
            self.assertFalse(output.exists())

    def test_duplicate_and_unknown_keys_fail(self) -> None:
        duplicate = self.root / "duplicate.json"
        duplicate.write_text(
            '{"version":1,"version":1,"front":{},"ingress":{},"tailscale":{},"realms":[]}',
            encoding="utf-8",
        )
        self.run_helper("validate", duplicate, success=False)
        self.assert_invalid(lambda value: value.update({"surprise": True}))
        self.assert_invalid(lambda value: value["front"].update({"surprise": True}))
        self.assert_invalid(lambda value: value["realms"][0].update({"surprise": True}))

    def test_unified_dev_is_required_exact_and_service_private(self) -> None:
        value = fixture()
        value["realms"][0]["session_create"] = {
            "enabled": True,
            "servers": ["primary"],
            "name_pattern": "^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$",
            "max_sessions": 8,
            "start_directory": "/srv/example-project",
        }
        value["realms"][0]["unified_terminal_dev"] = {
            "enabled": True,
            "server": "primary",
            "session": "unified-dev",
            "observer_session": "observer-main",
        }
        manifest = self.write(value)
        release = self.root / "unified"
        self.run_helper("render", manifest, release)

        broker = json.loads((release / "config/broker-desk-a7.json").read_text(encoding="utf-8"))
        self.assertEqual(
            broker["unified_terminal_dev"],
            {
                "enabled": True,
                "server": "primary",
                "session": "unified-dev",
                "observer_session": "observer-main",
                "runtime_dir": "/run/persea-terminal-desk-a7/unified-journal",
            },
        )
        self.assertIn(
            "unified_terminal_dev",
            json.loads((release / "config/broker-lab-k4.json").read_text(encoding="utf-8")),
        )
        guarded = (release / "units/persea-terminal-broker-desk-a7.service").read_text(encoding="utf-8")
        self.assertIn(
            "TemporaryFileSystem=/run/persea-terminal-desk-a7/unified-journal:"
            "rw,nosuid,nodev,noexec,noswap,size=96M,nr_inodes=256,mode=0700,uid=42001,gid=42003\n",
            guarded,
        )
        for directive in ("MemoryHigh=850M\n", "MemoryMax=1G\n", "Environment=GOMEMLIMIT=528MiB\n", "LimitCORE=0\n"):
            self.assertIn(directive, guarded)
        unguarded = (release / "units/persea-terminal-broker-lab-k4.service").read_text(encoding="utf-8")
        for token in ("TemporaryFileSystem=", "MemoryHigh=", "MemoryMax=", "GOMEMLIMIT=", "LimitCORE="):
            self.assertIn(token, unguarded)

        def rejected(block: object) -> None:
            candidate = fixture()
            candidate["realms"][0]["session_create"] = copy.deepcopy(value["realms"][0]["session_create"])
            candidate["realms"][0]["unified_terminal_dev"] = block
            self.run_helper("validate", self.write(candidate), success=False)

        for slots in (1, 64, 4096):
            candidate = copy.deepcopy(value)
            candidate["realms"][0]["unified_terminal_dev"]["adoption_slots"] = slots
            target = self.root / f"slots-{slots}"
            self.run_helper("render", self.write(candidate), target)
            rendered = json.loads((target / "config/broker-desk-a7.json").read_text(encoding="utf-8"))
            self.assertEqual(rendered["unified_terminal_dev"]["adoption_slots"], slots)
            self.assertEqual((target / "units/persea-terminal-broker-desk-a7.service").read_text(encoding="utf-8"), guarded)
        for slots in (0, -1, 4097, True, "64", 1.5, None):
            rejected({**value["realms"][0]["unified_terminal_dev"], "adoption_slots": slots})

        for block in (
            {"enabled": False, "server": "primary", "session": "unified-dev", "observer_session": "observer-main"},
            {"enabled": True, "server": "missing", "session": "unified-dev", "observer_session": "observer-main"},
            {"enabled": True, "server": "primary", "session": "bad.name", "observer_session": "observer-main"},
            {"enabled": True, "server": "primary", "session": "same", "observer_session": "same"},
            {
                "enabled": True,
                "server": "primary",
                "session": "unified-dev",
                "observer_session": "observer-main",
                "runtime_dir": "/tmp/operator-supplied",
            },
            {
                "enabled": True,
                "server": "primary",
                "session": "unified-dev",
                "observer_session": "observer-main",
                "memory_max": "2G",
            },
        ):
            rejected(block)

        duplicate = self.root / "duplicate-unified.json"
        duplicate.write_text(
            json.dumps(value, ensure_ascii=False).replace(
                '"unified_terminal_dev": {',
                '"unified_terminal_dev": {"enabled": true, "enabled": true,',
                1,
            ),
            encoding="utf-8",
        )
        self.run_helper("validate", duplicate, success=False)

    def test_image_staging_renders_configs_units_and_fails_incoherent_manifests(self) -> None:
        value = fixture()
        value["front"]["image_upload_max_bytes"] = 10485760
        value["realms"][0]["image_staging"] = True
        release = self.root / "staging"
        self.run_helper("render", self.write(value), release)

        front = json.loads((release / "config/front.json").read_text(encoding="utf-8"))
        self.assertEqual(front["image_upload_max_bytes"], 10485760)
        broker = json.loads((release / "config/broker-desk-a7.json").read_text(encoding="utf-8"))
        self.assertEqual(broker["image_staging_dir"], "/var/lib/persea-terminal-staging/desk-a7")
        self.assertNotIn(
            "image_staging_dir",
            json.loads((release / "config/broker-lab-k4.json").read_text(encoding="utf-8")),
        )
        guarded = (release / "units/persea-terminal-broker-desk-a7.service").read_text(encoding="utf-8")
        self.assertIn("ReadWritePaths=/var/lib/persea-terminal-staging/desk-a7\n", guarded)
        unguarded = (release / "units/persea-terminal-broker-lab-k4.service").read_text(encoding="utf-8")
        self.assertNotIn("ReadWritePaths=", unguarded)

        plain = self.root / "plain"
        self.run_helper("render", self.write(fixture(), "plain.json"), plain)
        self.assertIn(
            "StateDirectoryMode=0700\n",
            (plain / "units/persea-terminal-front.service").read_text(encoding="utf-8"),
        )
        self.assertNotIn(
            "ReadWritePaths=",
            (plain / "units/persea-terminal-broker-desk-a7.service").read_text(encoding="utf-8"),
        )

        # An endpoint with every realm explicitly disabled is incoherent.
        self.assert_invalid(lambda value: value["front"].update({"image_upload_max_bytes": 10485760}))
        for bad_bytes in (0, (1 << 20) - 1, (10 << 20) + 1, True, "10485760"):
            self.assert_invalid(lambda value, bad=bad_bytes: (
                value["front"].update({"image_upload_max_bytes": bad}),
                value["realms"][0].update({"image_staging": True}),
            ))
        self.assert_invalid(lambda value: (
            value["front"].update({"image_upload_max_bytes": 10485760}),
            value["realms"][0].update({"image_staging": "yes"}),
        ))

    def test_composer_retention_is_opt_in_and_bounded(self) -> None:
        plain = self.root / "composer-absent"
        self.run_helper("render", self.write(fixture()), plain)
        self.assertNotIn("composer_retention_days", (plain / "config/front.json").read_text(encoding="utf-8"))
        for days in (0, 1, 30, 90):
            value = fixture()
            value["front"]["composer_retention_days"] = days
            release = self.root / f"composer-{days}"
            self.run_helper("render", self.write(value), release)
            front = json.loads((release / "config/front.json").read_text(encoding="utf-8"))
            self.assertEqual(front["composer_retention_days"], days)
        for bad in (-1, 91, 1.5, True, "30", None):
            self.assert_invalid(lambda value, bad=bad: value["front"].update({"composer_retention_days": bad}))

    def test_image_staging_defaults_to_every_realm_and_preserves_explicit_opt_out(self) -> None:
        value = fixture()
        for realm in value["realms"]:
            del realm["image_staging"]
        release = self.root / "default-staging"
        self.run_helper("render", self.write(value), release)
        front = json.loads((release / "config/front.json").read_text(encoding="utf-8"))
        self.assertEqual(front["image_upload_max_bytes"], 10 << 20)
        for realm in value["realms"]:
            realm_id = realm["id"]
            broker = json.loads((release / f"config/broker-{realm_id}.json").read_text(encoding="utf-8"))
            self.assertEqual(broker["image_staging_dir"], f"/var/lib/persea-terminal-staging/{realm_id}")
            unit = (release / f"units/persea-terminal-broker-{realm_id}.service").read_text(encoding="utf-8")
            self.assertIn(f"ReadWritePaths=/var/lib/persea-terminal-staging/{realm_id}\n", unit)

        value["realms"][0]["image_staging"] = False
        value["front"]["image_upload_max_bytes"] = 2 << 20
        disabled = self.root / "one-disabled"
        self.run_helper("render", self.write(value, "one-disabled.json"), disabled)
        front = json.loads((disabled / "config/front.json").read_text(encoding="utf-8"))
        self.assertEqual(front["image_upload_max_bytes"], 2 << 20)
        broker = json.loads((disabled / "config/broker-desk-a7.json").read_text(encoding="utf-8"))
        self.assertNotIn("image_staging_dir", broker)
        broker = json.loads((disabled / "config/broker-lab-k4.json").read_text(encoding="utf-8"))
        self.assertIn("image_staging_dir", broker)
        repeated = self.root / "one-disabled-again"
        self.run_helper("render", disabled / "config/host.json", repeated)
        for filename in ("front.json", "broker-desk-a7.json", "broker-lab-k4.json"):
            self.assertEqual((disabled / "config" / filename).read_bytes(), (repeated / "config" / filename).read_bytes())

    def test_staging_root_override_renders_coherently_and_fails_bad_roots(self) -> None:
        # The host-level front.staging_root override must land in one piece:
        # the broker config's image_staging_root and image_staging_dir, the
        # broker unit's ReadWritePaths, and the front config's
        # image_staging_root all derive from the same value, while the front
        # unit still carries nothing image-related.
        value = fixture()
        value["front"]["image_upload_max_bytes"] = 10485760
        value["front"]["staging_root"] = "/srv/persea-staging"
        value["realms"][0]["image_staging"] = True
        release = self.root / "staging-override"
        self.run_helper("render", self.write(value), release)

        broker = json.loads((release / "config/broker-desk-a7.json").read_text(encoding="utf-8"))
        self.assertEqual(broker["image_staging_root"], "/srv/persea-staging")
        self.assertEqual(broker["image_staging_dir"], "/srv/persea-staging/desk-a7")
        unguarded_broker = json.loads((release / "config/broker-lab-k4.json").read_text(encoding="utf-8"))
        self.assertNotIn("image_staging_root", unguarded_broker)
        self.assertNotIn("image_staging_dir", unguarded_broker)
        front = json.loads((release / "config/front.json").read_text(encoding="utf-8"))
        self.assertEqual(front["image_staging_root"], "/srv/persea-staging")
        guarded = (release / "units/persea-terminal-broker-desk-a7.service").read_text(encoding="utf-8")
        self.assertIn("ReadWritePaths=/srv/persea-staging/desk-a7\n", guarded)
        self.assertNotIn("persea-terminal-staging", guarded)
        front_unit = (release / "units/persea-terminal-front.service").read_text(encoding="utf-8")
        self.assertIn("StateDirectoryMode=0700\n", front_unit)
        self.assertNotIn("/srv/persea-staging", front_unit)
        resolved = json.loads((release / "config/resolved-host.json").read_text(encoding="utf-8"))
        self.assertEqual(resolved["front"]["staging_root"], "/srv/persea-staging")

        # Without the override nothing changes: no image_staging_root key, the
        # default root everywhere (the byte-stable path for existing hosts).
        value = fixture()
        value["front"]["image_upload_max_bytes"] = 10485760
        value["realms"][0]["image_staging"] = True
        default_release = self.root / "staging-default"
        self.run_helper("render", self.write(value, "default.json"), default_release)
        broker = json.loads((default_release / "config/broker-desk-a7.json").read_text(encoding="utf-8"))
        self.assertNotIn("image_staging_root", broker)
        self.assertEqual(broker["image_staging_dir"], "/var/lib/persea-terminal-staging/desk-a7")
        self.assertNotIn(
            "image_staging_root",
            json.loads((default_release / "config/front.json").read_text(encoding="utf-8")),
        )

        # The forbidden subtrees and unclean shapes fail at packaging, staging
        # enabled or not: the key is host policy, not a per-realm toggle.
        for bad_root in (
            "/var/lib/persea-terminal",
            "/var/lib/persea-terminal/staging",
            "/tmp",
            "/tmp/persea-staging",
            "/opt/persea-terminal",
            "/opt/persea-terminal/staging",
            "relative/path",
            "/srv/persea-staging/",
            "/srv/../srv/persea-staging",
            "/",
            "/srv/has space",
            "",
            42,
        ):
            self.assert_invalid(lambda value, bad=bad_root: value["front"].update({"staging_root": bad}))

    def test_front_state_directory_mode_is_0700_even_with_staging(self) -> None:
        # Pin for the 2026-08-20 activation failure: rendering image staging
        # support as StateDirectoryMode=0711 on the front unit violated the
        # alias store's startup invariant (its parent must have mode exactly
        # 0700), so the front refused to start and the deploy rolled back.
        # Image staging lives in its own root outside the state directory; the
        # front unit must keep 0700 and carry nothing image-related.
        value = fixture()
        value["front"]["image_upload_max_bytes"] = 10485760
        value["realms"][0]["image_staging"] = True
        release = self.root / "staging-front-mode"
        self.run_helper("render", self.write(value), release)
        front_unit = (release / "units/persea-terminal-front.service").read_text(encoding="utf-8")
        self.assertIn("StateDirectoryMode=0700\n", front_unit)
        self.assertNotIn("0711", front_unit)
        self.assertNotIn("persea-terminal-staging", front_unit)

    def test_front_store_paths_share_the_alias_store_home(self) -> None:
        # The preferences and snippet stores are the alias store's siblings
        # in the front's 0700 state directory: never the
        # staging root, never anywhere the staging override can move them.
        for name, mutate in (("default", None), ("staging-override", "/srv/persea-staging")):
            value = fixture()
            if mutate is not None:
                value["front"]["staging_root"] = mutate
                value["front"]["image_upload_max_bytes"] = 10485760
                value["realms"][0]["image_staging"] = True
            release = self.root / f"stores-{name}"
            self.run_helper("render", self.write(value, f"{name}.json"), release)
            front = json.loads((release / "config/front.json").read_text(encoding="utf-8"))
            alias_home = os.path.dirname(front["alias_store_path"])
            self.assertEqual(alias_home, "/var/lib/persea-terminal")
            self.assertEqual(front["preferences_store_path"], "/var/lib/persea-terminal/preferences.json")
            self.assertEqual(front["snippet_store_path"], "/var/lib/persea-terminal/snippets.json")
            self.assertEqual(front["workspace_store_path"], "/var/lib/persea-terminal/workspaces.json")
            self.assertEqual(front["keyboard_preferences_store_path"], "/var/lib/persea-terminal/keyboard-v1.json")
            self.assertEqual(
                len({front["alias_store_path"], front["preferences_store_path"], front["snippet_store_path"], front["workspace_store_path"], front["keyboard_preferences_store_path"]}), 5
            )
            staging_root = front.get("image_staging_root", "/var/lib/persea-terminal-staging")
            for key in ("preferences_store_path", "snippet_store_path", "workspace_store_path", "keyboard_preferences_store_path"):
                self.assertFalse(front[key].startswith(staging_root + "/"))
            self.assertNotIn("preferences", (release / "units/persea-terminal-front.service").read_text(encoding="utf-8"))
            self.run_helper("verify-release", self.write(value, f"{name}-verify.json"), release)

    def verify_store_paths_via_lib(self, front: dict, staging_root: str) -> subprocess.CompletedProcess[bytes]:
        release = self.root / "store-paths-release"
        release.mkdir(exist_ok=True)
        (release / "config").mkdir(exist_ok=True)
        (release / "config/front.json").write_text(json.dumps(front), encoding="utf-8")
        script = (
            "set -euo pipefail\n"
            'source "$1/lib.sh"\n'
            'SCRIPT_DIR="$1"\n'
            "PERSEA_HERMETIC=1\n"
            'persea_verify_front_store_paths "$2" "$3"\n'
        )
        return subprocess.run(
            ["bash", "-c", script, "bash", os.fspath(DEPLOY), os.fspath(release), staging_root],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            check=False,
        )

    def test_front_store_path_verification_accepts_old_releases_and_refuses_drift(self) -> None:
        # verify.sh judges a release by its own front.json: a release rendered
        # before the stores existed carries neither key and passes; a release
        # that carries them must keep them beside the alias store.
        alias = "/var/lib/persea-terminal/aliases.json"
        staging = "/var/lib/persea-terminal-staging"
        good = {
            "old-release": {"alias_store_path": alias},
            "current": {
                "alias_store_path": alias,
                "preferences_store_path": "/var/lib/persea-terminal/preferences.json",
                "snippet_store_path": "/var/lib/persea-terminal/snippets.json",
                "workspace_store_path": "/var/lib/persea-terminal/workspaces.json",
                "keyboard_preferences_store_path": "/var/lib/persea-terminal/keyboard-v1.json",
            },
            "one-of-two": {"alias_store_path": alias, "snippet_store_path": "/var/lib/persea-terminal/snippets.json"},
        }
        for name, front in good.items():
            result = self.verify_store_paths_via_lib(front, staging)
            self.assertEqual(result.returncode, 0, msg=f"{name}: {result.stderr!r}")
        bad = {
            "keyboard-not-sibling": {"alias_store_path": alias, "keyboard_preferences_store_path": "/var/lib/other/keyboard-v1.json"},
            "keyboard-reuses-alias": {"alias_store_path": alias, "keyboard_preferences_store_path": alias},
            "keyboard-relative": {"alias_store_path": alias, "keyboard_preferences_store_path": "keyboard-v1.json"},
            "keyboard-unclean": {"alias_store_path": alias, "keyboard_preferences_store_path": "/var/lib/persea-terminal/./keyboard-v1.json"},
            "keyboard-reuses-workspace": {"alias_store_path": alias, "workspace_store_path": "/var/lib/persea-terminal/shared.json", "keyboard_preferences_store_path": "/var/lib/persea-terminal/shared.json"},
            "under-staging-root": {"alias_store_path": alias, "snippet_store_path": f"{staging}/snippets.json"},
            "workspace-under-staging-root": {"alias_store_path": alias, "workspace_store_path": f"{staging}/workspaces.json"},
            "not-a-sibling": {"alias_store_path": alias, "preferences_store_path": "/var/lib/other/preferences.json"},
            "relative": {"alias_store_path": alias, "snippet_store_path": "snippets.json"},
            "unclean": {"alias_store_path": alias, "snippet_store_path": "/var/lib/persea-terminal/../persea-terminal/snippets.json"},
            "reuses-alias": {"alias_store_path": alias, "preferences_store_path": alias},
            "reuses-each-other": {
                "alias_store_path": alias,
                "preferences_store_path": "/var/lib/persea-terminal/shared.json",
                "snippet_store_path": "/var/lib/persea-terminal/shared.json",
            },
            "workspace-reuses-snippet": {
                "alias_store_path": alias,
                "snippet_store_path": "/var/lib/persea-terminal/shared.json",
                "workspace_store_path": "/var/lib/persea-terminal/shared.json",
            },
            "not-a-string": {"alias_store_path": alias, "snippet_store_path": 1},
        }
        for name, front in bad.items():
            result = self.verify_store_paths_via_lib(front, staging)
            self.assertNotEqual(result.returncode, 0, msg=name)
            self.assertIn(b"front store paths are incoherent", result.stderr, msg=name)

    def test_size_encoding_and_unicode_fail_closed(self) -> None:
        oversize = self.root / "oversize.json"
        oversize.write_bytes(b" " * (64 * 1024 + 1))
        self.run_helper("validate", oversize, success=False)
        invalid_utf8 = self.root / "invalid-utf8.json"
        invalid_utf8.write_bytes(b"{\xff}")
        self.run_helper("validate", invalid_utf8, success=False)
        self.assert_invalid(lambda value: value["realms"][0].update({"display_name": "Operator\u200bQ7"}))
        self.assert_invalid(lambda value: value["realms"][0].update({"display_name": " padded "}))

    def test_nfkc_casefold_display_collision_fails(self) -> None:
        def mutate(value: dict) -> None:
            value["realms"][0]["display_name"] = "Kelvin K"
            value["realms"][1]["display_name"] = "Kelvin K"

        self.assert_invalid(mutate)

    def test_identifier_selector_and_path_mutants_fail(self) -> None:
        self.assert_invalid(lambda value: value["realms"][0].update({"id": "front"}))
        self.assert_invalid(lambda value: value["realms"][1].update({"id": "desk-a7"}))
        self.assert_invalid(lambda value: value["realms"][0].update({"id": "Desk-A7"}))

        def duplicate_selector(value: dict) -> None:
            value["realms"][0]["servers"].append({"label": "secondary", "socket_name": "main-a7"})

        self.assert_invalid(duplicate_selector)

        def cross_realm_path(value: dict) -> None:
            first = value["realms"][0]["servers"][0]
            first.pop("socket_name")
            first["socket_path"] = "/srv/shared-z8/main.sock"
            value["realms"][1]["servers"][0]["socket_path"] = "/srv/shared-z8/main.sock"

        self.assert_invalid(cross_realm_path)

        def cross_realm_named_selector_for_one_uid(value: dict) -> None:
            value["realms"][1]["user"] = value["realms"][0]["user"]
            value["realms"][1]["uid"] = value["realms"][0]["uid"]
            second = value["realms"][1]["servers"][0]
            second.pop("socket_path")
            second["socket_name"] = "main-a7"

        self.assert_invalid(cross_realm_named_selector_for_one_uid)

        def ambiguous_selector(value: dict) -> None:
            value["realms"][0]["servers"][0]["socket_path"] = "/srv/tmux-a7/main.sock"

        self.assert_invalid(ambiguous_selector)
        self.assert_invalid(
            lambda value: value["realms"][1]["servers"][0].update({"socket_path": "/run/persea-terminal-lab-k4/owned.sock"})
        )
        self.assert_invalid(lambda value: value["realms"][1]["servers"][0].update({"socket_path": "/srv/../tmp/main.sock"}))
        self.assert_invalid(lambda value: value["realms"][1]["servers"][0].update({"socket_path": "//srv/tmux-k4/main.sock"}))

    def test_one_uid_can_have_separate_realms_and_socket_aliases(self) -> None:
        for selector in (
            {"socket_path": "/tmp/tmux-42001/main-a7"},
            {"socket_path": "/srv/alias-a7/main.sock"},
            {"socket_name": "different-a7"},
        ):
            with self.subTest(selector=selector):
                value = fixture()
                value["realms"][1]["user"] = value["realms"][0]["user"]
                value["realms"][1]["uid"] = value["realms"][0]["uid"]
                value["realms"][1]["servers"] = [{"label": "primary", **selector}]
                self.run_helper("validate", self.write(value))

        value = fixture()
        value["realms"][0]["servers"].append(
            {"label": "secondary", "socket_path": "/tmp/tmux-42001/main-a7"}
        )
        self.run_helper("validate", self.write(value))

    def test_identity_and_tailscale_cross_binding_mutants_fail(self) -> None:
        self.assert_invalid(lambda value: value["front"].update({"user": "Bad User"}))
        self.assert_invalid(lambda value: value["front"].update({"user": "root"}))
        self.assert_invalid(lambda value: value["front"].update({"uid": 0}))
        self.assert_invalid(lambda value: value["front"].update({"uid": 2**32 - 1}))
        self.assert_invalid(lambda value: value["front"].update({"group": "root"}))
        self.assert_invalid(lambda value: value["front"].update({"gid": 0}))
        self.assert_invalid(lambda value: value["realms"][1].update({"user": "root"}))
        self.assert_invalid(lambda value: value["realms"][1].update({"uid": 0}))
        self.assert_invalid(lambda value: value["ingress"].update({"canonical_host": "other.testing-f8.ts.net"}))
        self.assert_invalid(
            lambda value: value["tailscale"].update({"protected_main_dns_name": "terminal.testing-f8.ts.net"})
        )
        self.assert_invalid(lambda value: value["tailscale"].update({"tailnet_suffix": "public.example"}))

    def test_render_refuses_existing_or_symlink_output(self) -> None:
        manifest = self.write(fixture())
        existing = self.root / "existing"
        existing.mkdir()
        self.run_helper("render", manifest, existing, success=False)
        target = self.root / "target"
        target.mkdir()
        link = self.root / "link"
        link.symlink_to(target, target_is_directory=True)
        self.run_helper("render", manifest, link, success=False)

    def test_verify_release_rejects_generated_disagreement_and_residue(self) -> None:
        manifest = self.write(fixture())
        release = self.root / "release"
        self.run_helper("render", manifest, release)
        front = release / "config/front.json"
        front.write_bytes(front.read_bytes() + b" ")
        self.run_helper("verify-release", manifest, release, success=False)
        front.write_bytes(front.read_bytes()[:-1])
        (release / "units/unexpected.service").write_text("[Unit]\n", encoding="utf-8")
        self.run_helper("verify-release", manifest, release, success=False)

    def apply_release_modes(self, release: Path) -> None:
        for path in [release, *release.rglob("*")]:
            os.chown(path, -1, os.getgid())
            if path.is_dir() or path.relative_to(release).as_posix() == "bin/persea-terminal":
                os.chmod(path, 0o555)
            else:
                os.chmod(path, 0o444)

    def seal_release(self, release: Path) -> None:
        entries = sorted(
            path.relative_to(release).as_posix()
            for path in release.rglob("*")
            if path.is_file() and path.name != "MANIFEST.sha256"
        )
        (release / "MANIFEST.sha256").write_text(
            "".join(
                f"{hashlib.sha256((release / relative).read_bytes()).hexdigest()}  {relative}\n"
                for relative in entries
            ),
            encoding="utf-8",
        )
        self.apply_release_modes(release)

    def unseal_release(self, release: Path) -> None:
        os.chmod(release, 0o755)
        for path in release.rglob("*"):
            os.chmod(path, 0o755 if path.is_dir() else 0o644)

    def verify_release_via_lib(
        self, script_dir: Path, release: Path, function: str = "persea_verify_release"
    ) -> subprocess.CompletedProcess[bytes]:
        script = (
            "set -euo pipefail\n"
            'source "$1/lib.sh"\n'
            'SCRIPT_DIR="$2"\n'
            "PERSEA_HERMETIC=1\n"
            f'{function} "$3"\n'
        )
        return subprocess.run(
            ["bash", "-c", script, "bash", os.fspath(DEPLOY), os.fspath(script_dir), os.fspath(release)],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            check=False,
        )

    def test_release_verification_pins_the_bundled_generator(self) -> None:
        # Cross-version pin for the 2026-08-20 deploy failure: verifying an
        # installed release by re-rendering its snapshot with the CURRENT
        # source tree's generator turns every legitimate renderer change into
        # a false tamper alarm on the previous release. Each release bundles
        # the generator that produced it; verification must use that copy.
        value = fixture()
        value["front"]["image_upload_max_bytes"] = 10485760
        value["realms"][0]["image_staging"] = True
        release = self.root / "release"
        self.run_helper("render", self.write(value), release)
        (release / "bin").mkdir()
        (release / "bin/persea-terminal").write_bytes(b"#!/bin/sh\nexit 0\n")
        (release / "libexec").mkdir()
        (release / "libexec/host-config.py").write_bytes(HELPER.read_bytes())

        # A future source tree whose renderer moved the staging path constant,
        # the exact shape of the incident's rename.
        future = self.root / "future-tree"
        future.mkdir()
        mutated = HELPER.read_bytes().replace(
            b"/var/lib/persea-terminal-staging", b"/var/lib/persea-terminal-imgnext"
        )
        self.assertNotEqual(mutated, HELPER.read_bytes())
        (future / "host-config.py").write_bytes(mutated)

        try:
            self.seal_release(release)
            # (a) The bundled generator verifies its own release even after
            # the current renderer moved on.
            result = self.verify_release_via_lib(future, release)
            self.assertEqual(result.returncode, 0, msg=result.stderr.decode())
            # (b) The replaced behavior is pinned as the bug: the future
            # renderer re-renders the same snapshot to different bytes.
            direct = subprocess.run(
                [
                    "python3",
                    os.fspath(future / "host-config.py"),
                    "verify-release",
                    os.fspath(release / "config/host.json"),
                    os.fspath(release),
                ],
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                check=False,
            )
            self.assertNotEqual(direct.returncode, 0)
            self.assertIn(b"disagrees with host snapshot", direct.stderr)
            # (c) Manifest-consistent tampering with a generated file is still
            # caught, by the bundled generator.
            self.unseal_release(release)
            broker = release / "config/broker-desk-a7.json"
            tampered = json.loads(broker.read_text(encoding="utf-8"))
            tampered["image_staging_dir"] = "/var/lib/persea-terminal-staging/lab-k4"
            broker.write_text(json.dumps(tampered, ensure_ascii=False), encoding="utf-8")
            self.seal_release(release)
            result = self.verify_release_via_lib(future, release)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn(b"release host snapshot and generated files disagree", result.stderr)
            # (d) A bundled generator whose bytes disagree with its checksum
            # manifest entry must never execute — including on the direct
            # metadata-verification path, which does not run the caller's
            # full-manifest hash check first.
            self.unseal_release(release)
            bundled = release / "libexec/host-config.py"
            bundled.write_bytes(bundled.read_bytes() + b"\n# tampered generator\n")
            self.apply_release_modes(release)
            result = self.verify_release_via_lib(
                future, release, function="persea_verify_release_metadata"
            )
            self.assertNotEqual(result.returncode, 0)
            self.assertIn(b"release bundled generator disagrees with the checksum manifest", result.stderr)
        finally:
            self.unseal_release(release)

    def load_release_manifest_via_lib(
        self, script_dir: Path, release: Path
    ) -> subprocess.CompletedProcess[bytes]:
        script = (
            "set -euo pipefail\n"
            'source "$1/lib.sh"\n'
            'SCRIPT_DIR="$2"\n'
            "PERSEA_HERMETIC=1\n"
            'persea_load_release_manifest "$3"\n'
            'printf "%s\\n" "${PERSEA_REALM_IDS[@]}" "${PERSEA_BROKER_UNITS[@]}"\n'
        )
        return subprocess.run(
            ["bash", "-c", script, "bash", os.fspath(DEPLOY), os.fspath(script_dir), os.fspath(release)],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            check=False,
        )

    def future_tree_refusing_old_records(self) -> Path:
        # A simulated future source tree whose `records` implementation
        # refuses the old schema outright; rendering and verification are
        # untouched. This is the sharpest cross-version shape: any schema
        # reinterpretation is a milder variant of the same selection bug.
        future = self.root / "future-tree"
        future.mkdir()
        mutated = HELPER.read_bytes().replace(
            b'values: list[str] = ["V1"]',
            b'raise ManifestError("future generator refused old records schema")',
        )
        self.assertNotEqual(mutated, HELPER.read_bytes())
        (future / "host-config.py").write_bytes(mutated)
        return future

    def test_release_record_loading_pins_the_bundled_generator(self) -> None:
        # Cross-version generator pin: rollback
        # verified a target release with its bundled generator but then loaded
        # its realm records with the CURRENT tree's `records` parser. The
        # NUL-record stream is a deploy ABI; a future parser that refuses or
        # reinterprets the old schema would fail — or silently reshape — a
        # release that just passed self-verification. Record loading must use
        # the same manifest-hash-pinned bundled generator as verification.
        value = fixture()
        release = self.root / "release"
        self.run_helper("render", self.write(value), release)
        (release / "bin").mkdir()
        (release / "bin/persea-terminal").write_bytes(b"#!/bin/sh\nexit 0\n")
        (release / "libexec").mkdir()
        (release / "libexec/host-config.py").write_bytes(HELPER.read_bytes())
        future = self.future_tree_refusing_old_records()

        try:
            self.seal_release(release)
            # (a) The sealed release passes self-verification under the future
            # tree: its bundled generator speaks for it.
            result = self.verify_release_via_lib(future, release)
            self.assertEqual(result.returncode, 0, msg=result.stderr.decode())
            # (b) Record loading under the same future
            # tree must select the bundled generator too, so it still yields
            # the release's own realm inventory.
            result = self.load_release_manifest_via_lib(future, release)
            self.assertEqual(result.returncode, 0, msg=result.stderr.decode())
            self.assertNotIn(b"future generator refused old records schema", result.stderr)
            self.assertEqual(
                result.stdout.decode().split(),
                [
                    "desk-a7",
                    "lab-k4",
                    "persea-terminal-broker-desk-a7.service",
                    "persea-terminal-broker-lab-k4.service",
                ],
            )
            # (c) The future parser genuinely refuses this snapshot when
            # invoked directly, proving (b) did not go through it.
            direct = subprocess.run(
                [
                    "python3",
                    os.fspath(future / "host-config.py"),
                    "records",
                    os.fspath(release / "config/host.json"),
                ],
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                check=False,
            )
            self.assertNotEqual(direct.returncode, 0)
            self.assertIn(b"future generator refused old records schema", direct.stderr)
            # (d) Tamper detection carries over unchanged: a bundled generator
            # whose bytes disagree with the checksum manifest never executes
            # for record loading either.
            self.unseal_release(release)
            bundled = release / "libexec/host-config.py"
            bundled.write_bytes(bundled.read_bytes() + b"\n# tampered generator\n")
            self.apply_release_modes(release)
            result = self.load_release_manifest_via_lib(future, release)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn(b"release bundled generator disagrees with the checksum manifest", result.stderr)
        finally:
            self.unseal_release(release)

    def test_release_without_bundled_generator_is_refused(self) -> None:
        # Every public release carries its own generator. Neither verification
        # nor record loading may substitute the current checkout's schema.
        value = fixture()
        release = self.root / "release"
        self.run_helper("render", self.write(value), release)
        (release / "bin").mkdir()
        (release / "bin/persea-terminal").write_bytes(b"#!/bin/sh\nexit 0\n")
        try:
            self.seal_release(release)
            result = self.load_release_manifest_via_lib(DEPLOY, release)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn(b"release bundled generator is missing or unsafe", result.stderr)
            result = self.verify_release_via_lib(DEPLOY, release)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn(b"release bundled generator is missing or unsafe", result.stderr)
        finally:
            self.unseal_release(release)

    def test_agent_api_optional_block_and_validation(self) -> None:
        # Absent by default: front.json omits agent_api and front unit keeps ReadWritePaths=/var/lib/persea-terminal.
        base = fixture()
        out_base = self.root / "out-base"
        self.run_helper("render", self.write(base), out_base)
        front_base = json.loads((out_base / "config/front.json").read_text(encoding="utf-8"))
        self.assertNotIn("agent_api", front_base)
        unit_base = (out_base / "units/persea-terminal-front.service").read_text(encoding="utf-8")
        self.assertIn("ReadWritePaths=/var/lib/persea-terminal\n", unit_base)

        # Enabled: renders derived socket_path and adds /var/lib/persea-terminal-agent to ReadWritePaths.
        enabled = fixture()
        enabled["front"]["agent_api"] = {"enabled": True, "allowed_uids": [42001, 42002], "max_connections": 12}
        out_enabled = self.root / "out-enabled"
        self.run_helper("render", self.write(enabled), out_enabled)
        front_enabled = json.loads((out_enabled / "config/front.json").read_text(encoding="utf-8"))
        self.assertEqual(
            front_enabled["agent_api"],
            {
                "enabled": True,
                "socket_path": "/var/lib/persea-terminal-agent/agent.sock",
                "allowed_uids": [42001, 42002],
                "max_connections": 12,
            },
        )
        unit_enabled = (out_enabled / "units/persea-terminal-front.service").read_text(encoding="utf-8")
        self.assertIn("ReadWritePaths=/var/lib/persea-terminal /var/lib/persea-terminal-agent\n", unit_enabled)
        self.assertIn("StateDirectoryMode=0700\n", unit_enabled)
        self.assertIn("RuntimeDirectoryMode=0700\n", unit_enabled)

        # Invalid agent_api shapes fail closed.
        self.assert_invalid(lambda v: v["front"].update({"agent_api": {"enabled": False, "allowed_uids": [42001]}}))
        self.assert_invalid(lambda v: v["front"].update({"agent_api": {"enabled": True, "allowed_uids": []}}))
        self.assert_invalid(lambda v: v["front"].update({"agent_api": {"enabled": True, "allowed_uids": [0]}}))
        self.assert_invalid(lambda v: v["front"].update({"agent_api": {"enabled": True, "allowed_uids": [42001, 42001]}}))
        self.assert_invalid(lambda v: v["front"].update({"agent_api": {"enabled": True, "allowed_uids": [42001], "socket_path": "/tmp/x"}}))
        # Staging root must never overlap the agent socket directory.
        self.assert_invalid(lambda v: v["front"].update({"staging_root": "/var/lib/persea-terminal-agent"}))
        self.assert_invalid(lambda v: v["front"].update({"staging_root": "/var/lib/persea-terminal-agent/sub"}))
        self.assert_invalid(lambda v: v["front"].update({"staging_root": "/var/lib"}))

    def test_file_upload_max_bytes_renders_when_enabled_and_rejects_invalid_values(self) -> None:
        value = fixture()
        value["realms"][0]["image_staging"] = True
        value["front"]["file_upload_max_bytes"] = 32 << 20
        release = self.root / "file-upload-cap"
        self.run_helper("render", self.write(value, "file-cap.json"), release)
        front = json.loads((release / "config/front.json").read_text(encoding="utf-8"))
        self.assertEqual(front["file_upload_max_bytes"], 32 << 20)
        self.assertEqual(front["image_upload_max_bytes"], 10 << 20)
        # Rejected when staging is disabled or outside [1 MiB, 32 MiB], and
        # staging_root segments must start with ASCII alphanumeric to match Go & browser.
        self.assert_invalid(lambda v: v["front"].update({"file_upload_max_bytes": 20 << 20}))
        self.assert_invalid(lambda v: v["front"].update({"staging_root": "/srv/_staging"}))
        for bad in (0, (1 << 20) - 1, (32 << 20) + 1, "32m", True):
            self.assert_invalid(
                lambda v, bad_val=bad: (
                    v["realms"][0].update({"image_staging": True}),
                    v["front"].update({"file_upload_max_bytes": bad_val}),
                )
            )

    def test_file_preview_url_renders_and_validates(self) -> None:
        value = fixture()
        value["front"]["file_preview_url"] = "https://files.sample-tailnet.ts.net:8384/browse/open"
        release = self.root / "file-preview-url"
        self.run_helper("render", self.write(value, "file-preview.json"), release)
        front = json.loads((release / "config/front.json").read_text(encoding="utf-8"))
        self.assertEqual(front["file_preview_url"], "https://files.sample-tailnet.ts.net:8384/browse/open")
        for bad in (
            "",
            "http://files.sample-tailnet.ts.net/open",
            "https://user:pass@files.sample-tailnet.ts.net/open",
            "https://files.sample-tailnet.ts.net/open#frag",
            "javascript:alert(1)",
            123,
        ):
            self.assert_invalid(lambda v, bad_val=bad: v["front"].update({"file_preview_url": bad_val}))

    def test_usage_gauge_dir_renders_and_validates(self) -> None:
        value = fixture()
        value["front"]["usage_gauge_dir"] = "/srv/metrics/usage"
        release = self.root / "usage-gauge-dir"
        self.run_helper("render", self.write(value, "usage-dir.json"), release)
        front = json.loads((release / "config/front.json").read_text(encoding="utf-8"))
        self.assertEqual(front["usage_gauge_dir"], "/srv/metrics/usage")
        for bad in (
            "",
            "/",
            "/tmp/usage",
            "/var/lib/persea-terminal/usage",
            "/opt/persea-terminal/usage",
            "relative/path",
            123,
        ):
            self.assert_invalid(lambda v, bad_val=bad: v["front"].update({"usage_gauge_dir": bad_val}))

    def test_realm_file_browser_renders_and_validates(self) -> None:
        value = fixture()
        value["realms"][0]["file_browser"] = {
            "enabled": True,
            "roots": [
                {"label": "work", "path": "/srv/work"},
                {"label": "docs", "path": "/srv/docs"},
            ],
            "max_preview_bytes": 4 << 20,
            "max_download_bytes": 64 << 20,
            "max_entries": 1000,
        }
        release = self.root / "file-browser-cfg"
        self.run_helper("render", self.write(value, "fb.json"), release)
        broker = json.loads((release / "config/broker-desk-a7.json").read_text(encoding="utf-8"))
        self.assertEqual(broker["file_browser"]["enabled"], True)
        self.assertEqual(len(broker["file_browser"]["roots"]), 2)
        self.assertEqual(broker["file_browser"]["max_entries"], 1000)
        front = json.loads((release / "config/front.json").read_text(encoding="utf-8"))
        self.assertEqual(front["realms"][0].get("file_browser"), True)
        self.assertNotIn("file_browser", front["realms"][1])
        for bad in (
            {"enabled": False, "roots": [{"label": "w", "path": "/srv/w"}]},
            {"enabled": True, "roots": []},
            {"enabled": True, "roots": [{"label": "w", "path": "/"}]},
            {"enabled": True, "roots": [{"label": "w", "path": "/proc/1"}]},
            {"enabled": True, "roots": [{"label": "w", "path": "/sys"}]},
            {"enabled": True, "roots": [{"label": "w", "path": "/dev"}]},
            {"enabled": True, "roots": [{"label": "w", "path": "relative"}]},
            {"enabled": True, "roots": [{"label": "a", "path": "/srv/x"}, {"label": "a", "path": "/srv/y"}]},
            {"enabled": True, "roots": [{"label": "a", "path": "/srv/x"}, {"label": "b", "path": "/srv/x"}]},
            {"enabled": True, "roots": [{"label": "w", "path": "/srv/w"}], "max_preview_bytes": 100},
        ):
            self.assert_invalid(lambda v, bad_val=bad: v["realms"][0].update({"file_browser": bad_val}))

    def test_realm_reviews_readwrite_paths_and_overlap(self) -> None:
        # Verify all 4 combinations of (image_staging, reviews) produce exact ReadWritePaths sets,
        # and front unit NEVER references review_root.
        combos = [
            ("none", False, False, []),
            ("staging_only", True, False, ["/var/lib/persea-terminal-staging/desk-a7"]),
            ("reviews_only", False, True, ["/var/lib/persea-terminal-reviews/desk-a7"]),
            ("both", True, True, ["/var/lib/persea-terminal-staging/desk-a7", "/var/lib/persea-terminal-reviews/desk-a7"]),
        ]
        for label, staging, reviews, expected_rw in combos:
            value = fixture()
            if staging:
                value["front"]["image_upload_max_bytes"] = 4 << 20
                value["realms"][0]["image_staging"] = True
            value["realms"][0]["file_browser"] = {
                "enabled": True,
                "reviews": reviews,
                "roots": [{"label": "work", "path": "/srv/work"}],
            }
            release = self.root / f"reviews-matrix-{label}"
            self.run_helper("render", self.write(value, f"reviews-{label}.json"), release)
            unit_text = (release / "units/persea-terminal-broker-desk-a7.service").read_text(encoding="utf-8")
            rw_lines = [line.split("=", 1)[1] for line in unit_text.splitlines() if line.startswith("ReadWritePaths=")]
            self.assertEqual(rw_lines, expected_rw, f"combo={label}")
            front_unit = (release / "units/persea-terminal-front.service").read_text(encoding="utf-8")
            front_rw = [line for line in front_unit.splitlines() if line.startswith("ReadWritePaths=")]
            self.assertFalse(any("persea-terminal-reviews" in l for l in front_rw), f"front ReadWritePaths must never include review_root ({label})")
            if reviews:
                self.assertIn("InaccessiblePaths=/var/lib/persea-terminal-reviews", front_unit, f"front must mask review_root ({label})")
            else:
                self.assertNotIn("persea-terminal-reviews", front_unit, f"front must not mention review_root when disabled ({label})")
            broker_cfg = json.loads((release / "config/broker-desk-a7.json").read_text(encoding="utf-8"))
            front_cfg = json.loads((release / "config/front.json").read_text(encoding="utf-8"))
            if reviews:
                self.assertEqual(broker_cfg["file_browser"]["reviews"], True)
                self.assertEqual(broker_cfg["review_dir"], "/var/lib/persea-terminal-reviews/desk-a7")
                self.assertEqual(front_cfg["realms"][0]["reviews"], True)
            else:
                self.assertNotIn("review_dir", broker_cfg)
                self.assertNotIn("reviews", front_cfg["realms"][0])

        # Refuse review_root overlapping file_browser.roots in either direction,
        # front diagnostic_trace_dir overlap, and invalid magika_bin.
        self.assert_invalid(lambda v: (
            v["front"].update({"review_root": "/srv/work/reviews"}),
            v["realms"][0].update({"file_browser": {"enabled": True, "reviews": True, "roots": [{"label": "w", "path": "/srv/work"}]}}),
        ))
        self.assert_invalid(lambda v: (
            v["front"].update({"review_root": "/srv"}),
            v["realms"][0].update({"file_browser": {"enabled": True, "reviews": True, "roots": [{"label": "w", "path": "/srv/work"}]}}),
        ))
        self.assert_invalid(lambda v: (
            v["front"].update({"diagnostic_trace_dir": "/var/lib/persea-terminal-reviews/diag", "review_root": "/var/lib/persea-terminal-reviews"}),
            v["realms"][0].update({"file_browser": {"enabled": True, "reviews": True, "roots": [{"label": "w", "path": "/srv/work"}]}}),
        ))
        self.assert_invalid(lambda v: v["realms"][0].update({
            "file_browser": {"enabled": True, "magika_bin": "magika", "roots": [{"label": "w", "path": "/srv/work"}]},
        }))

    def test_realm_storage_8_combination_matrix_and_notes_overlaps(self) -> None:
        # Verify ALL 8 combinations of (image_staging, reviews, notes) produce
        # exact ordered ReadWritePaths (staging -> reviews -> notes), both
        # InaccessiblePaths lines appear simultaneously without overwriting,
        # and notes works fully decoupled from file_browser.
        for staging in (False, True):
            for reviews in (False, True):
                for notes in (False, True):
                    label = f"s{int(staging)}r{int(reviews)}n{int(notes)}"
                    value = fixture()
                    value["realms"][0]["image_staging"] = staging
                    if staging:
                        value["front"]["image_upload_max_bytes"] = 4 << 20
                    if reviews:
                        value["realms"][0]["file_browser"] = {
                            "enabled": True,
                            "reviews": True,
                            "roots": [{"label": "work", "path": "/srv/work"}],
                        }
                    if notes:
                        value["realms"][0]["notes"] = True
                    expected_rw = []
                    if staging:
                        expected_rw.append("/var/lib/persea-terminal-staging/desk-a7")
                    if reviews:
                        expected_rw.append("/var/lib/persea-terminal-reviews/desk-a7")
                    if notes:
                        expected_rw.append("/var/lib/persea-terminal-notes/desk-a7")

                    release = self.root / f"storage-matrix-{label}"
                    self.run_helper("render", self.write(value, f"storage-{label}.json"), release)
                    unit_text = (release / "units/persea-terminal-broker-desk-a7.service").read_text(encoding="utf-8")
                    rw_lines = [line.split("=", 1)[1] for line in unit_text.splitlines() if line.startswith("ReadWritePaths=")]
                    self.assertEqual(rw_lines, expected_rw, f"combo={label}")

                    front_unit = (release / "units/persea-terminal-front.service").read_text(encoding="utf-8")
                    front_rw = [line for line in front_unit.splitlines() if line.startswith("ReadWritePaths=")]
                    self.assertFalse(any("persea-terminal-reviews" in l for l in front_rw), label)
                    self.assertFalse(any("persea-terminal-notes" in l for l in front_rw), label)
                    inaccessible = [line.split("=", 1)[1] for line in front_unit.splitlines() if line.startswith("InaccessiblePaths=")]
                    expected_inaccessible = []
                    if reviews:
                        expected_inaccessible.append("/var/lib/persea-terminal-reviews")
                    if notes:
                        expected_inaccessible.append("/var/lib/persea-terminal-notes")
                    self.assertEqual(inaccessible, expected_inaccessible, f"combo={label}")

                    broker_cfg = json.loads((release / "config/broker-desk-a7.json").read_text(encoding="utf-8"))
                    front_cfg = json.loads((release / "config/front.json").read_text(encoding="utf-8"))
                    if notes:
                        self.assertEqual(broker_cfg["notes_dir"], "/var/lib/persea-terminal-notes/desk-a7")
                        self.assertEqual(front_cfg["realms"][0]["notes"], True)
                        if not reviews:
                            self.assertNotIn("file_browser", broker_cfg)
                            self.assertNotIn("file_browser", front_cfg["realms"][0])
                    else:
                        self.assertNotIn("notes_dir", broker_cfg)
                        self.assertNotIn("notes", front_cfg["realms"][0])

        # Custom notes_root validation & overlap rejections.
        self.assert_invalid(lambda v: v["front"].update({"notes_root": "/srv/custom-notes"}))
        self.assert_invalid(lambda v: (
            v["front"].update({"notes_root": "/srv/work/notes"}),
            v["realms"][0].update({"notes": True, "file_browser": {"enabled": True, "roots": [{"label": "w", "path": "/srv/work"}]}}),
        ))
        self.assert_invalid(lambda v: (
            v["front"].update({"notes_root": "/srv"}),
            v["realms"][0].update({"notes": True, "file_browser": {"enabled": True, "roots": [{"label": "w", "path": "/srv/work"}]}}),
        ))
        self.assert_invalid(lambda v: (
            v["front"].update({"notes_root": "/var/lib/persea-terminal-reviews/sub"}),
            v["realms"][0].update({"notes": True, "file_browser": {"enabled": True, "reviews": True, "roots": [{"label": "w", "path": "/srv/work"}]}}),
        ))
        self.assert_invalid(lambda v: (
            v["front"].update({"notes_root": "/var/lib/persea-terminal-staging", "image_upload_max_bytes": 4 << 20}),
            v["realms"][0].update({"notes": True, "image_staging": True}),
        ))
        self.assert_invalid(lambda v: (
            v["front"].update({"diagnostic_trace_dir": "/var/lib/persea-terminal-notes/diag", "notes_root": "/var/lib/persea-terminal-notes"}),
            v["realms"][0].update({"notes": True}),
        ))

    def test_session_create_ephemeral_opt_in_and_limits(self) -> None:
        # Default: session_create without ephemeral_enabled omits ephemeral keys.
        base = fixture()
        server_label = base["realms"][0]["servers"][0]["label"]
        base["realms"][0]["session_create"] = {"enabled": True, "servers": [server_label]}
        out_base = self.root / "ephem-default"
        self.run_helper("render", self.write(base, "ephem-default.json"), out_base)
        broker_base = json.loads((out_base / "config/broker-desk-a7.json").read_text(encoding="utf-8"))
        self.assertNotIn("ephemeral_enabled", broker_base["session_create"])
        self.assertNotIn("ephemeral_max_sessions", broker_base["session_create"])

        # Explicit opt-in renders ephemeral_enabled and custom bounds cleanly.
        opt_in = fixture()
        opt_in["realms"][0]["session_create"] = {
            "enabled": True,
            "servers": [server_label],
            "ephemeral_enabled": True,
            "ephemeral_max_sessions": 6,
            "ephemeral_detached_ttl_seconds": 180,
        }
        out_opt = self.root / "ephem-opt-in"
        self.run_helper("render", self.write(opt_in, "ephem-opt-in.json"), out_opt)
        broker_opt = json.loads((out_opt / "config/broker-desk-a7.json").read_text(encoding="utf-8"))
        self.assertEqual(broker_opt["session_create"]["ephemeral_enabled"], True)
        self.assertEqual(broker_opt["session_create"]["ephemeral_max_sessions"], 6)
        self.assertEqual(broker_opt["session_create"]["ephemeral_detached_ttl_seconds"], 180)

        # Invalid shapes fail closed: limits without ephemeral_enabled, opt-in
        # when enabled is false, non-boolean opt-in, and out-of-range caps/TTLs.
        for bad in (
            {"enabled": False, "ephemeral_enabled": True},
            {"enabled": True, "ephemeral_enabled": "yes"},
            {"enabled": True, "ephemeral_max_sessions": 4},
            {"enabled": True, "ephemeral_detached_ttl_seconds": 120},
            {"enabled": True, "ephemeral_enabled": False, "ephemeral_max_sessions": 4},
            {"enabled": True, "ephemeral_enabled": True, "ephemeral_max_sessions": 0},
            {"enabled": True, "ephemeral_enabled": True, "ephemeral_max_sessions": 33},
            {"enabled": True, "ephemeral_enabled": True, "ephemeral_detached_ttl_seconds": 5},
            {"enabled": True, "ephemeral_enabled": True, "ephemeral_detached_ttl_seconds": 90000},
        ):
            self.assert_invalid(lambda v, b=bad: v["realms"][0].update({"session_create": b}))

    def test_checked_in_tests_and_example_exclude_live_host_identities(self) -> None:
        live = Path("/etc/persea-terminal/host.json")
        if not live.is_file() or live.is_symlink():
            self.skipTest("no live host manifest is available")
        if not os.access(live, os.R_OK):
            self.skipTest("live host manifest is root-readable only; rerun this test as root")
        value = json.loads(live.read_text(encoding="utf-8"))
        forbidden = {
            value["front"]["user"],
            value["front"]["group"],
            value["ingress"]["operator_login"],
            value["ingress"]["canonical_host"],
            value["tailscale"]["tailnet_suffix"],
            value["tailscale"]["service"],
            value["tailscale"]["sidecar_hostname"],
            value["tailscale"]["sidecar_tag"],
            value["tailscale"]["protected_main_dns_name"],
            value["tailscale"]["protected_main_dns_name"].split(".", 1)[0],
            *(realm["user"] for realm in value["realms"]),
            *(realm["display_name"] for realm in value["realms"]),
        }
        scan_roots = [DEPLOY / "tests", DEPLOY / "host.example.json", PROJECT / "ui/test", PROJECT / "internal"]
        leaks: list[str] = []
        for root in scan_roots:
            paths = [root] if root.is_file() else list(root.rglob("*"))
            for path in paths:
                if not path.is_file() or "__pycache__" in path.parts:
                    continue
                try:
                    text = path.read_text(encoding="utf-8")
                except UnicodeDecodeError:
                    continue
                for identity in forbidden:
                    if identity and identity in text:
                        leaks.append(f"{path.relative_to(PROJECT)}:{identity!r}")
        self.assertEqual(leaks, [])


if __name__ == "__main__":
    unittest.main()
