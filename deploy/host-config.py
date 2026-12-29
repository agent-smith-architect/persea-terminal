#!/usr/bin/env python3
"""Strict host-manifest validator and deterministic release renderer."""

from __future__ import annotations

import argparse
import hashlib
import ipaddress
import json
import os
import posixpath
import re
import stat
import sys
import unicodedata
import urllib.parse
from pathlib import Path
from typing import Any


MAX_MANIFEST_BYTES = 64 * 1024
MAX_UNIX_PATH_BYTES = 107
ID_RE = re.compile(r"^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$")
ACCOUNT_RE = re.compile(r"^[a-z_][a-z0-9_-]{0,31}$")
DNS_LABEL_RE = re.compile(r"^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$")
SERVICE_RE = re.compile(r"^svc:([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)$")
TAG_RE = re.compile(r"^tag:([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)$")

TOP_KEYS = {"version", "front", "ingress", "tailscale", "realms"}
FRONT_KEYS = {"user", "uid", "group", "gid"}
OPTIONAL_FRONT_KEYS = {"diagnostic_trace_dir", "image_upload_max_bytes", "file_upload_max_bytes", "staging_root", "review_root", "notes_root", "agent_api", "file_preview_url", "usage_gauge_dir", "speech_to_text", "composer_retention_days"}
AGENT_API_REQUIRED = {"enabled", "allowed_uids"}
AGENT_API_OPTIONAL = {"max_connections"}
DEFAULT_AGENT_SOCKET_DIR = "/var/lib/persea-terminal-agent"
DEFAULT_AGENT_SOCKET_PATH = f"{DEFAULT_AGENT_SOCKET_DIR}/agent.sock"
# The wire caps (proto.MaxImage / proto.MaxFile) and the config floor the front
# door enforces at load time; validating here makes a bad manifest fail at packaging instead.
IMAGE_UPLOAD_MIN_BYTES = 1 << 20
IMAGE_UPLOAD_MAX_BYTES = 10 << 20
FILE_UPLOAD_MAX_BYTES = 32 << 20
COMPOSER_RETENTION_MAX_DAYS = 90
# Default broker-side staging root (config.DefaultImageStagingRoot). The root
# is host-level configuration: front.staging_root overrides it, and realm
# staging directories are derived as <root>/<realm-id> — never authored per
# realm in the manifest. The default is a sibling of the front's state
# directory, never inside it: the front's alias store requires
# /var/lib/persea-terminal to keep mode exactly 0700, so the front unit must
# gain nothing image-related.
DEFAULT_IMAGE_STAGING_ROOT = "/var/lib/persea-terminal-staging"
DEFAULT_REVIEW_ROOT = "/var/lib/persea-terminal-reviews"
DEFAULT_NOTES_ROOT = "/var/lib/persea-terminal-notes"
# Matches proto.NoteMaxTitlesBytes in this release's broker binary so rollback
# preflight can refuse a lossy downgrade when a live .titles.json exceeds an
# older target release's bounded reader ceiling (128 KiB prior to v0.1.94).
PERSEA_NOTES_TITLES_MAX_BYTES = 524288
# Subtrees a staging root may never live under (or be); mirrors the Go
# config's forbiddenImageStagingParents so a bad manifest fails at packaging
# instead of at broker load.
FORBIDDEN_STAGING_PARENTS = ("/var/lib/persea-terminal", DEFAULT_AGENT_SOCKET_DIR, "/tmp", "/opt/persea-terminal")
DEPLOY_PATH_RE = re.compile(r"^[A-Za-z0-9/_.-]+$")
STAGING_ROOT_RE = re.compile(r"^(?:/[A-Za-z0-9][A-Za-z0-9_.-]{0,63})+$")
DIAGNOSTIC_TRACE_ROOT = "/var/lib/persea-terminal-diagnostics"
INGRESS_KEYS = {"canonical_host", "operator_login", "max_connections"}
TAILSCALE_KEYS = {
    "service",
    "sidecar_hostname",
    "sidecar_tag",
    "tailnet_suffix",
    "protected_main_dns_name",
}
REALM_KEYS = {"id", "display_name", "user", "uid", "servers"}
# Optional keys are permitted but not required, so an existing manifest stays
# valid and an absent block keeps that realm attach-only.
OPTIONAL_REALM_KEYS = {"session_create", "unified_terminal_dev", "image_staging", "file_browser", "notes"}
FILE_BROWSER_REQUIRED = {"enabled", "roots"}
FILE_BROWSER_OPTIONAL = {"max_preview_bytes", "max_download_bytes", "max_entries", "magika_bin", "reviews"}
FILE_BROWSER_ROOT_KEYS = {"label", "path"}
FORBIDDEN_FILE_BROWSER_ROOTS = ("/proc", "/sys", "/dev")
FILE_BROWSER_LABEL_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$")
SESSION_CREATE_REQUIRED = {"enabled"}
SESSION_CREATE_OPTIONAL = {
    "servers",
    "name_pattern",
    "max_sessions",
    "start_directory",
    "columns",
    "rows",
    "ephemeral_enabled",
    "ephemeral_max_sessions",
    "ephemeral_detached_ttl_seconds",
}
UNIFIED_TERMINAL_DEV_KEYS = {"enabled", "server", "session", "observer_session"}
SESSION_NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$")
SERVER_KEYS = {"label", "socket_name", "socket_path"}


class ManifestError(ValueError):
    pass


def fail(message: str) -> None:
    raise ManifestError(message)


def strict_object(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            fail(f"duplicate JSON key: {key}")
        result[key] = value
    return result


def exact_keys(value: Any, expected: set[str], where: str) -> dict[str, Any]:
    if not isinstance(value, dict):
        fail(f"{where} must be an object")
    actual = set(value)
    if actual != expected:
        missing = sorted(expected - actual)
        unknown = sorted(actual - expected)
        fail(f"{where} keys mismatch; missing={missing!r} unknown={unknown!r}")
    return value


def exact_int(value: Any, where: str, lower: int, upper: int) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or not lower <= value <= upper:
        fail(f"{where} must be an integer in [{lower}, {upper}]")
    return value


def exact_string(value: Any, where: str) -> str:
    if not isinstance(value, str):
        fail(f"{where} must be a string")
    return value


def safe_id(value: Any, where: str) -> str:
    result = exact_string(value, where)
    if not ID_RE.fullmatch(result):
        fail(f"{where} is not a safe lowercase identifier")
    return result


def account_name(value: Any, where: str) -> str:
    result = exact_string(value, where)
    if not ACCOUNT_RE.fullmatch(result):
        fail(f"{where} is not a safe Unix account name")
    return result


def dns_name(value: Any, where: str, *, require_ts_net: bool = False) -> str:
    result = exact_string(value, where)
    if not result or result != result.lower() or len(result.encode()) > 253:
        fail(f"{where} is not a canonical lowercase DNS name")
    labels = result.split(".")
    if len(labels) < 2 or any(not DNS_LABEL_RE.fullmatch(label) for label in labels):
        fail(f"{where} has an invalid DNS label")
    if require_ts_net and (len(labels) < 3 or labels[-2:] != ["ts", "net"]):
        fail(f"{where} must be a Tailscale ts.net suffix")
    return result


def display_name(value: Any, where: str) -> tuple[str, str]:
    result = exact_string(value, where)
    if not result or result != result.strip() or len(result.encode()) > 128:
        fail(f"{where} must be trimmed, nonempty, and at most 128 UTF-8 bytes")
    if any(unicodedata.category(char) in {"Cc", "Cf"} for char in result):
        fail(f"{where} contains a Unicode control or format character")
    return result, unicodedata.normalize("NFKC", result).casefold()


def socket_path(value: Any, where: str) -> str:
    result = exact_string(value, where)
    if (
        not result.startswith("/")
        or result.startswith("//")
        or result != posixpath.normpath(result)
        or len(result.encode()) > MAX_UNIX_PATH_BYTES
        or "\x00" in result
    ):
        fail(f"{where} must be a clean absolute Unix socket path")
    managed = (
        result == "/run/persea-terminal"
        or result.startswith("/run/persea-terminal/")
        or result.startswith("/run/persea-terminal-")
    )
    if managed:
        fail(f"{where} collides with a Persea-managed runtime path")
    return result


def load_manifest(path: Path, production: bool = False) -> tuple[dict[str, Any], bytes, str]:
    try:
        info = path.lstat()
    except OSError as exc:
        fail(f"cannot stat host manifest: {exc}")
    if not stat.S_ISREG(info.st_mode) or path.is_symlink():
        fail("host manifest must be an ordinary non-symlink file")
    if production and (info.st_uid, info.st_gid, stat.S_IMODE(info.st_mode)) != (0, 0, 0o600):
        fail("production host manifest must be root:root mode 0600")
    try:
        raw = path.read_bytes()
    except OSError as exc:
        fail(f"cannot read host manifest: {exc}")
    if len(raw) > MAX_MANIFEST_BYTES:
        fail("host manifest exceeds 64 KiB")
    try:
        text = raw.decode("utf-8", "strict")
        value = json.loads(text, object_pairs_hook=strict_object)
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        fail(f"invalid UTF-8 JSON host manifest: {exc}")
    manifest = validate_manifest(value)
    return manifest, raw, hashlib.sha256(raw).hexdigest()


def session_create(value: Any, where: str, labels: set[str]) -> dict[str, Any] | None:
    """Validate a realm's optional session-creation policy.

    Absent means creation stays disabled, which is what keeps an existing
    deployment attach-only after an upgrade. The broker re-validates all of this
    at load time; the checks here exist so a bad manifest fails at packaging
    rather than at service start.
    """
    if value is None:
        return None
    if not isinstance(value, dict):
        fail(f"{where} must be an object")
    block = exact_keys(value, SESSION_CREATE_REQUIRED | (SESSION_CREATE_OPTIONAL & set(value)), where)
    enabled = block.get("enabled")
    if not isinstance(enabled, bool):
        fail(f"{where}.enabled must be a boolean")
    rendered: dict[str, Any] = {"enabled": enabled}
    servers_value = block.get("servers")
    if servers_value is not None:
        if not isinstance(servers_value, list) or not servers_value:
            fail(f"{where}.servers must be a nonempty list when present")
        seen: set[str] = set()
        for index, label in enumerate(servers_value):
            name = exact_string(label, f"{where}.servers[{index}]")
            if name not in labels:
                fail(f"{where}.servers[{index}] is not a server of this realm")
            if name in seen:
                fail(f"{where}.servers[{index}] is duplicated")
            seen.add(name)
        rendered["servers"] = list(servers_value)
    pattern = block.get("name_pattern")
    if pattern is not None:
        text = exact_string(pattern, f"{where}.name_pattern")
        if not text.startswith("^") or not text.endswith("$"):
            fail(f"{where}.name_pattern must be anchored with ^ and $")
        try:
            re.compile(text)
        except re.error:
            fail(f"{where}.name_pattern is not a valid regular expression")
        # The broker compiles this with Go's RE2, which has no lookaround and no
        # backreferences. Python's re accepts both, so a pattern validated here
        # could still fail at service start — a deployment that packages cleanly
        # and then refuses to run. Reject the constructs the two dialects disagree
        # on rather than discovering the difference in production.
        for construct in ("(?=", "(?!", "(?<=", "(?<!", "(?P=", r"\1", r"\2", r"\3",
                          r"\4", r"\5", r"\6", r"\7", r"\8", r"\9"):
            if construct in text:
                fail(f"{where}.name_pattern uses {construct!r}, which Go's RE2 engine does not support")
        rendered["name_pattern"] = text
    maximum = block.get("max_sessions")
    if maximum is not None:
        rendered["max_sessions"] = exact_int(maximum, f"{where}.max_sessions", 1, 256)
    ephem_enabled = block.get("ephemeral_enabled")
    if ephem_enabled is not None:
        if not isinstance(ephem_enabled, bool):
            fail(f"{where}.ephemeral_enabled must be a boolean")
        if ephem_enabled and not enabled:
            fail(f"{where}.ephemeral_enabled requires {where}.enabled: true")
        if ephem_enabled:
            rendered["ephemeral_enabled"] = True
    ephem_max = block.get("ephemeral_max_sessions")
    if ephem_max is not None:
        if not ephem_enabled:
            fail(f"{where}.ephemeral_max_sessions requires {where}.ephemeral_enabled: true")
        rendered["ephemeral_max_sessions"] = exact_int(ephem_max, f"{where}.ephemeral_max_sessions", 1, 32)
    ephem_ttl = block.get("ephemeral_detached_ttl_seconds")
    if ephem_ttl is not None:
        if not ephem_enabled:
            fail(f"{where}.ephemeral_detached_ttl_seconds requires {where}.ephemeral_enabled: true")
        rendered["ephemeral_detached_ttl_seconds"] = exact_int(
            ephem_ttl, f"{where}.ephemeral_detached_ttl_seconds", 10, 86400
        )
    directory = block.get("start_directory")
    if directory is not None:
        rendered["start_directory"] = socket_path(directory, f"{where}.start_directory")
    columns, rows = block.get("columns"), block.get("rows")
    if (columns is None) != (rows is None):
        fail(f"{where} columns and rows must be set together")
    if columns is not None:
        rendered["columns"] = exact_int(columns, f"{where}.columns", 1, 1000)
        rendered["rows"] = exact_int(rows, f"{where}.rows", 1, 1000)
    return rendered


def unified_terminal_dev(
    value: Any,
    where: str,
    realm_id: str,
    labels: set[str],
    creation: dict[str, Any] | None,
) -> dict[str, Any] | None:
    """Validate unified admission policy and derive its private runtime root."""
    if value is None:
        return None
    expected = UNIFIED_TERMINAL_DEV_KEYS | ({"adoption_slots"} if isinstance(value, dict) and "adoption_slots" in value else set())
    block = exact_keys(value, expected, where)
    slots = {}
    if "adoption_slots" in block:
        slots["adoption_slots"] = exact_int(block["adoption_slots"], f"{where}.adoption_slots", 1, 4096)
    if block["enabled"] is not True:
        fail(f"{where}.enabled must be exactly true")
    server = safe_id(block["server"], f"{where}.server")
    session = exact_string(block["session"], f"{where}.session")
    observer = exact_string(block["observer_session"], f"{where}.observer_session")
    if not SESSION_NAME_RE.fullmatch(session):
        fail(f"{where}.session is invalid")
    if not SESSION_NAME_RE.fullmatch(observer) or observer == session:
        fail(f"{where}.observer_session is invalid")
    if creation is None or not creation["enabled"] or server not in labels:
        fail(f"{where} requires enabled session_create authority for its server")
    allowed_servers = creation.get("servers")
    if allowed_servers is not None and server not in allowed_servers:
        fail(f"{where}.server is outside session_create policy")
    pattern = creation.get("name_pattern", r"^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$")
    if re.fullmatch(pattern, session) is None:
        fail(f"{where}.session is outside session_create policy")
    return {
        "enabled": True,
        "server": server,
        "session": session,
        "observer_session": observer,
        "runtime_dir": f"/run/persea-terminal-{realm_id}/unified-journal",
        **slots,
    }


def file_browser_config(value: Any, where: str) -> dict[str, Any] | None:
    if value is None:
        return None
    if not isinstance(value, dict):
        fail(f"{where} must be an object")
    optional = FILE_BROWSER_OPTIONAL & set(value)
    block = exact_keys(value, FILE_BROWSER_REQUIRED | optional, where)
    if block["enabled"] is not True:
        fail(f"{where}.enabled must be exactly true")
    raw_roots = block["roots"]
    if not isinstance(raw_roots, list) or not 1 <= len(raw_roots) <= 16:
        fail(f"{where}.roots must contain 1 to 16 entries")
    seen_labels: set[str] = set()
    seen_paths: set[str] = set()
    roots: list[dict[str, str]] = []
    for idx, raw_root in enumerate(raw_roots):
        rw = f"{where}.roots[{idx}]"
        entry = exact_keys(raw_root, FILE_BROWSER_ROOT_KEYS, rw)
        label = exact_string(entry["label"], f"{rw}.label")
        if not FILE_BROWSER_LABEL_RE.fullmatch(label) or label in seen_labels:
            fail(f"{rw}.label is invalid or duplicated")
        path = exact_string(entry["path"], f"{rw}.path")
        if (
            not path
            or path == "/"
            or len(path.encode()) > 512
            or not posixpath.isabs(path)
            or posixpath.normpath(path) != path
            or any(ord(ch) < 0x20 or ord(ch) == 0x7F for ch in path)
        ):
            fail(f"{rw}.path must be a clean absolute path")
        for forbidden in FORBIDDEN_FILE_BROWSER_ROOTS:
            if path == forbidden or path.startswith(forbidden + "/"):
                fail(f"{rw}.path must not be inside {forbidden}")
        if path in seen_paths:
            fail(f"{rw}.path is duplicated")
        seen_labels.add(label)
        seen_paths.add(path)
        roots.append({"label": label, "path": path})
    rendered: dict[str, Any] = {"enabled": True, "roots": roots}
    if "max_preview_bytes" in block:
        rendered["max_preview_bytes"] = exact_int(block["max_preview_bytes"], f"{where}.max_preview_bytes", 1024, 16 << 20)
    if "max_download_bytes" in block:
        rendered["max_download_bytes"] = exact_int(block["max_download_bytes"], f"{where}.max_download_bytes", 1024, 512 << 20)
    if "max_entries" in block:
        rendered["max_entries"] = exact_int(block["max_entries"], f"{where}.max_entries", 1, 10000)
    if "magika_bin" in block:
        magika_bin = exact_string(block["magika_bin"], f"{where}.magika_bin")
        if (
            not magika_bin
            or magika_bin == "/"
            or len(magika_bin.encode()) > 512
            or not posixpath.isabs(magika_bin)
            or posixpath.normpath(magika_bin) != magika_bin
            or magika_bin == "/tmp"
            or magika_bin.startswith("/tmp/")
            or any(ord(ch) < 0x20 or ord(ch) == 0x7F for ch in magika_bin)
        ):
            fail(f"{where}.magika_bin must be a clean absolute path outside /tmp")
        rendered["magika_bin"] = magika_bin
    if "reviews" in block:
        if not isinstance(block["reviews"], bool):
            fail(f"{where}.reviews must be a boolean")
        if block["reviews"]:
            rendered["reviews"] = True
    return rendered


SPEECH_KEYS = {
    "enabled", "provider", "unix_socket", "socket_group", "endpoint_url", "path",
    "allow_remote", "bearer_token_file", "model", "language", "prompt", "max_bytes",
    "max_duration_seconds",
}

# Keep literal-address classification in sync with config.PublicSpeechAddress.
# The front also checks the entire DNS result on every outbound connection.
SPEECH_SPECIAL = tuple(map(ipaddress.ip_network, (
    "0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "168.63.129.16/32",
    "169.254.0.0/16", "172.16.0.0/12", "192.0.0.0/24", "192.0.2.0/24", "192.31.196.0/24",
    "192.52.193.0/24", "192.88.99.0/24", "192.168.0.0/16", "192.175.48.0/24",
    "198.18.0.0/15", "198.51.100.0/24", "203.0.113.0/24", "224.0.0.0/3",
    "2001::/23", "2001:db8::/32", "2002::/16", "2620:4f:8000::/48", "3fff::/20",
)))


def validate_speech_origin(cfg: dict[str, Any]) -> None:
    match = re.fullmatch(r"(https?)://(\[[0-9a-fA-F:]+\]|[a-zA-Z0-9.-]+)(?::([1-9][0-9]{0,4}))?", cfg["endpoint_url"])
    if not match or int(match[3] or 0) > 65535:
        fail("invalid speech_to_text endpoint origin")
    host = match[2].lower()
    if host in {"127.0.0.1", "[::1]"}:
        if not match[3] or "allow_remote" in cfg:
            fail("speech_to_text loopback requires an explicit port and no remote opt-in")
        return
    if match[1] != "https" or cfg.get("allow_remote") is not True or "bearer_token_file" not in cfg:
        fail("remote speech_to_text requires HTTPS, allow_remote and a credential")
    try:
        ip = ipaddress.ip_address(host.strip("[]"))
    except ValueError:
        labels = host.split(".")
        if (len(host) > 253 or len(labels) < 2 or host.endswith(".localhost")
                or not all(DNS_LABEL_RE.fullmatch(label) for label in labels) or not labels[-1][0].isalpha()):
            fail("invalid remote speech_to_text host")
    else:
        if (ip.version == 6 and ip not in ipaddress.ip_network("2000::/3")) or any(ip in prefix for prefix in SPEECH_SPECIAL):
            fail("unsafe remote speech_to_text address")


def speech_to_text_config(value: Any, sockets: set[str]) -> dict[str, Any]:
    if (not isinstance(value, dict) or set(value) - SPEECH_KEYS or value.get("enabled") is not True
            or value.get("provider") != "openai" or ("unix_socket" in value) == ("endpoint_url" in value)):
        fail("invalid front.speech_to_text block")
    cfg = {"path": "/v1/audio/transcriptions", "max_bytes": 8388608, "max_duration_seconds": 300, **value}
    for key in cfg.keys() - {"enabled", "allow_remote", "max_bytes", "max_duration_seconds"}:
        if not exact_string(cfg[key], "speech_to_text." + key):
            fail("empty speech_to_text field")
    for key, limit in (("path", 1024), ("unix_socket", 107), ("bearer_token_file", 4095)):
        if key in cfg:
            p = cfg[key]
            if (not re.fullmatch(r"/[a-zA-Z0-9_./~-]+", p) or p.startswith("//")
                    or posixpath.normpath(p) != p or len(p) > limit):
                fail("unsafe speech_to_text." + key)
    if "unix_socket" in cfg:
        if "allow_remote" in cfg or cfg["unix_socket"] in sockets:
            fail("invalid speech_to_text socket or remote opt-in")
        if "socket_group" in cfg and account_name(cfg["socket_group"], "speech_to_text.socket_group") == "root":
            fail("speech_to_text socket_group cannot be root")
    else:
        if "socket_group" in cfg:
            fail("socket_group requires unix_socket")
        validate_speech_origin(cfg)
    if "model" in cfg and not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}", cfg["model"]):
        fail("invalid speech_to_text.model")
    if "language" in cfg and (len(cfg["language"]) > 35 or not re.fullmatch(r"[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*", cfg["language"])):
        fail("invalid speech_to_text.language")
    prompt = cfg.get("prompt", "")
    if (prompt.strip() != prompt or "\ufffd" in prompt or any(unicodedata.category(c) in {"Cc", "Cs"} for c in prompt)
            or len(prompt.encode()) > 4096):
        fail("invalid speech_to_text.prompt")
    exact_int(cfg["max_bytes"], "speech_to_text.max_bytes", 1, 26214400)
    exact_int(cfg["max_duration_seconds"], "speech_to_text.max_duration_seconds", 1, 1200)
    return cfg


def validate_manifest(value: Any) -> dict[str, Any]:
    root = exact_keys(value, TOP_KEYS, "manifest")
    if root["version"] != 1 or isinstance(root["version"], bool):
        fail("manifest.version must be exactly 1")

    if not isinstance(root["front"], dict):
        fail("front must be an object")
    front = root["front"]
    front_keys = set(front)
    missing_front = sorted(FRONT_KEYS - front_keys)
    unknown_front = sorted(front_keys - FRONT_KEYS - OPTIONAL_FRONT_KEYS)
    if missing_front or unknown_front:
        fail(f"front keys mismatch; missing={missing_front!r} unknown={unknown_front!r}")
    front_user = account_name(front["user"], "front.user")
    front_uid = exact_int(front["uid"], "front.uid", 1, 2**32 - 2)
    front_group = account_name(front["group"], "front.group")
    front_gid = exact_int(front["gid"], "front.gid", 1, 2**32 - 2)
    diagnostic_trace_dir = None
    if "diagnostic_trace_dir" in front:
        diagnostic_trace_dir = exact_string(front["diagnostic_trace_dir"], "front.diagnostic_trace_dir")
        # Match the front's runtime boundary before any build or activation.
        # These paths also appear verbatim in systemd ReadWritePaths directives.
        if (
            not diagnostic_trace_dir.startswith(DIAGNOSTIC_TRACE_ROOT + "/")
            or posixpath.normpath(diagnostic_trace_dir) != diagnostic_trace_dir
            or not DEPLOY_PATH_RE.fullmatch(diagnostic_trace_dir)
        ):
            fail(f"front.diagnostic_trace_dir must be a clean absolute path below {DIAGNOSTIC_TRACE_ROOT}")
    image_upload_max_bytes = None
    if "image_upload_max_bytes" in front:
        image_upload_max_bytes = exact_int(
            front["image_upload_max_bytes"],
            "front.image_upload_max_bytes",
            IMAGE_UPLOAD_MIN_BYTES,
            IMAGE_UPLOAD_MAX_BYTES,
        )
    file_upload_max_bytes = None
    if "file_upload_max_bytes" in front:
        file_upload_max_bytes = exact_int(
            front["file_upload_max_bytes"],
            "front.file_upload_max_bytes",
            IMAGE_UPLOAD_MIN_BYTES,
            FILE_UPLOAD_MAX_BYTES,
        )
    staging_root = None
    if "staging_root" in front:
        staging_root = exact_string(front["staging_root"], "front.staging_root")
        if (
            not staging_root
            or staging_root == "/"
            or len(staging_root) > 256
            or not posixpath.isabs(staging_root)
            or posixpath.normpath(staging_root) != staging_root
            or not STAGING_ROOT_RE.fullmatch(staging_root)
        ):
            fail("front.staging_root must be a clean absolute path")
        for forbidden in FORBIDDEN_STAGING_PARENTS:
            if staging_root == forbidden or staging_root.startswith(forbidden + "/") or forbidden.startswith(staging_root + "/"):
                fail(f"front.staging_root must not overlap {forbidden}")
    review_root = None
    if "review_root" in front:
        review_root = exact_string(front["review_root"], "front.review_root")
        if (
            not review_root
            or review_root == "/"
            or len(review_root) > 256
            or not posixpath.isabs(review_root)
            or posixpath.normpath(review_root) != review_root
            or not STAGING_ROOT_RE.fullmatch(review_root)
        ):
            fail("front.review_root must be a clean absolute path")
        for forbidden in FORBIDDEN_STAGING_PARENTS:
            if review_root == forbidden or review_root.startswith(forbidden + "/") or forbidden.startswith(review_root + "/"):
                fail(f"front.review_root must not overlap {forbidden}")
    notes_root = None
    if "notes_root" in front:
        notes_root = exact_string(front["notes_root"], "front.notes_root")
        if (
            not notes_root
            or notes_root == "/"
            or len(notes_root) > 256
            or not posixpath.isabs(notes_root)
            or posixpath.normpath(notes_root) != notes_root
            or not STAGING_ROOT_RE.fullmatch(notes_root)
        ):
            fail("front.notes_root must be a clean absolute path")
        for forbidden in FORBIDDEN_STAGING_PARENTS:
            if notes_root == forbidden or notes_root.startswith(forbidden + "/") or forbidden.startswith(notes_root + "/"):
                fail(f"front.notes_root must not overlap {forbidden}")
    eff_staging = staging_root if staging_root is not None else DEFAULT_IMAGE_STAGING_ROOT
    eff_review = review_root if review_root is not None else DEFAULT_REVIEW_ROOT
    eff_notes = notes_root if notes_root is not None else DEFAULT_NOTES_ROOT
    if eff_review == eff_staging or eff_review.startswith(eff_staging + "/") or eff_staging.startswith(eff_review + "/"):
        fail("front.review_root must not overlap staging_root")
    if eff_notes == eff_staging or eff_notes.startswith(eff_staging + "/") or eff_staging.startswith(eff_notes + "/"):
        fail("front.notes_root must not overlap staging_root")
    if eff_notes == eff_review or eff_notes.startswith(eff_review + "/") or eff_review.startswith(eff_notes + "/"):
        fail("front.notes_root must not overlap review_root")
    file_preview_url = None
    if "file_preview_url" in front:
        file_preview_url = exact_string(front["file_preview_url"], "front.file_preview_url")
        if (
            not file_preview_url
            or len(file_preview_url.encode()) > 512
            or file_preview_url != file_preview_url.strip()
            or "\\" in file_preview_url
            or any(ch.isspace() or unicodedata.category(ch) in {"Cc", "Cf"} for ch in file_preview_url)
        ):
            fail("front.file_preview_url must be a clean https URL up to 512 bytes")
        parsed_preview = urllib.parse.urlsplit(file_preview_url)
        if (
            parsed_preview.scheme != "https"
            or not parsed_preview.hostname
            or parsed_preview.username is not None
            or parsed_preview.password is not None
            or parsed_preview.fragment
        ):
            fail("front.file_preview_url must be an https URL without userinfo or fragment")
    usage_gauge_dir = None
    if "usage_gauge_dir" in front:
        usage_gauge_dir = exact_string(front["usage_gauge_dir"], "front.usage_gauge_dir")
        if (
            not usage_gauge_dir
            or usage_gauge_dir == "/"
            or len(usage_gauge_dir) > 256
            or not posixpath.isabs(usage_gauge_dir)
            or posixpath.normpath(usage_gauge_dir) != usage_gauge_dir
            or not STAGING_ROOT_RE.fullmatch(usage_gauge_dir)
        ):
            fail("front.usage_gauge_dir must be a clean absolute path")
        for forbidden in FORBIDDEN_STAGING_PARENTS:
            if usage_gauge_dir == forbidden or usage_gauge_dir.startswith(forbidden + "/") or forbidden.startswith(usage_gauge_dir + "/"):
                fail(f"front.usage_gauge_dir must not overlap {forbidden}")
    composer_retention_days = None
    if "composer_retention_days" in front:
        composer_retention_days = front["composer_retention_days"]
        if type(composer_retention_days) is not int or not 0 <= composer_retention_days <= COMPOSER_RETENTION_MAX_DAYS:
            fail(f"front.composer_retention_days must be an integer from 0 to {COMPOSER_RETENTION_MAX_DAYS}")
    if front_user == "root" or front_group == "root":
        fail("front must use an unprivileged account and non-root group")
    agent_api = None
    if "agent_api" in front:
        raw_agent = front["agent_api"]
        if not isinstance(raw_agent, dict):
            fail("front.agent_api must be an object")
        expected = AGENT_API_REQUIRED | (AGENT_API_OPTIONAL & set(raw_agent))
        block = exact_keys(raw_agent, expected, "front.agent_api")
        if block["enabled"] is not True:
            fail("front.agent_api.enabled must be exactly true")
        raw_uids = block["allowed_uids"]
        if not isinstance(raw_uids, list) or not 1 <= len(raw_uids) <= 32:
            fail("front.agent_api.allowed_uids must contain 1 to 32 entries")
        seen_uids: set[int] = set()
        allowed_uids: list[int] = []
        for idx, item in enumerate(raw_uids):
            uid = exact_int(item, f"front.agent_api.allowed_uids[{idx}]", 1, 2**32 - 2)
            if uid in seen_uids:
                fail(f"front.agent_api.allowed_uids[{idx}] is duplicated")
            seen_uids.add(uid)
            allowed_uids.append(uid)
        agent_api = {
            "enabled": True,
            "socket_path": DEFAULT_AGENT_SOCKET_PATH,
            "allowed_uids": allowed_uids,
        }
        if "max_connections" in block:
            agent_api["max_connections"] = exact_int(block["max_connections"], "front.agent_api.max_connections", 1, 64)

    ingress = exact_keys(root["ingress"], INGRESS_KEYS, "ingress")
    canonical_host = dns_name(ingress["canonical_host"], "ingress.canonical_host")
    operator_login = exact_string(ingress["operator_login"], "ingress.operator_login")
    if (
        not operator_login
        or operator_login != operator_login.strip()
        or len(operator_login.encode()) > 254
        or any(unicodedata.category(char) in {"Cc", "Cf"} for char in operator_login)
    ):
        fail("ingress.operator_login is invalid")
    max_connections = exact_int(ingress["max_connections"], "ingress.max_connections", 1, 256)

    tailscale = exact_keys(root["tailscale"], TAILSCALE_KEYS, "tailscale")
    service = exact_string(tailscale["service"], "tailscale.service")
    service_match = SERVICE_RE.fullmatch(service)
    if not service_match:
        fail("tailscale.service must be svc:<dns-label>")
    sidecar_hostname = safe_id(tailscale["sidecar_hostname"], "tailscale.sidecar_hostname")
    sidecar_tag = exact_string(tailscale["sidecar_tag"], "tailscale.sidecar_tag")
    if not TAG_RE.fullmatch(sidecar_tag):
        fail("tailscale.sidecar_tag must be tag:<dns-label>")
    tailnet_suffix = dns_name(tailscale["tailnet_suffix"], "tailscale.tailnet_suffix", require_ts_net=True)
    protected_main = dns_name(tailscale["protected_main_dns_name"], "tailscale.protected_main_dns_name")
    expected_host = f"{service_match.group(1)}.{tailnet_suffix}"
    sidecar_dns = f"{sidecar_hostname}.{tailnet_suffix}"
    if canonical_host != expected_host:
        fail("ingress.canonical_host does not match the Service and tailnet suffix")
    if not protected_main.endswith(f".{tailnet_suffix}"):
        fail("tailscale.protected_main_dns_name is outside the configured tailnet")
    if protected_main in {canonical_host, sidecar_dns}:
        fail("protected main DNS identity collides with the Service or sidecar identity")

    realms_value = root["realms"]
    if not isinstance(realms_value, list) or not 1 <= len(realms_value) <= 32:
        fail("realms must contain 1 to 32 entries")
    realm_ids: set[str] = set()
    normalized_displays: set[str] = set()
    global_socket_paths: set[str] = set()
    global_named_selectors: set[tuple[int, str]] = set()
    realms: list[dict[str, Any]] = []
    for realm_index, raw_realm in enumerate(realms_value):
        where = f"realms[{realm_index}]"
        optional = OPTIONAL_REALM_KEYS & set(raw_realm) if isinstance(raw_realm, dict) else set()
        realm = exact_keys(raw_realm, REALM_KEYS | optional, where)
        realm_id = safe_id(realm["id"], f"{where}.id")
        if realm_id in {"front", "tailscaled"} or realm_id in realm_ids:
            fail(f"{where}.id is reserved or duplicated")
        realm_ids.add(realm_id)
        shown, normalized = display_name(realm["display_name"], f"{where}.display_name")
        if normalized in normalized_displays:
            fail(f"{where}.display_name collides after NFKC casefold normalization")
        normalized_displays.add(normalized)
        user = account_name(realm["user"], f"{where}.user")
        uid = exact_int(realm["uid"], f"{where}.uid", 1, 2**32 - 2)
        if user == "root":
            fail(f"{where}.user must be unprivileged")
        servers_value = realm["servers"]
        if not isinstance(servers_value, list) or not 1 <= len(servers_value) <= 16:
            fail(f"{where}.servers must contain 1 to 16 entries")
        labels: set[str] = set()
        selectors: set[str] = set()
        servers: list[dict[str, str]] = []
        for server_index, raw_server in enumerate(servers_value):
            server_where = f"{where}.servers[{server_index}]"
            if not isinstance(raw_server, dict):
                fail(f"{server_where} must be an object")
            if set(raw_server) not in ({"label", "socket_name"}, {"label", "socket_path"}):
                fail(f"{server_where} must contain label and exactly one socket selector")
            server = exact_keys(raw_server, set(raw_server), server_where)
            label = safe_id(server["label"], f"{server_where}.label")
            if label in labels:
                fail(f"{server_where}.label is duplicated")
            labels.add(label)
            if "socket_name" in server:
                selector_value = safe_id(server["socket_name"], f"{server_where}.socket_name")
                selector_key = f"name:{selector_value}"
                global_key = (uid, selector_value)
                if global_key in global_named_selectors:
                    fail(f"{server_where} duplicates a named tmux selector for UID {uid}")
                global_named_selectors.add(global_key)
                normalized_server = {"label": label, "socket_name": selector_value}
            else:
                selector_value = socket_path(server["socket_path"], f"{server_where}.socket_path")
                selector_key = f"path:{selector_value}"
                if selector_value in global_socket_paths:
                    fail(f"{server_where} duplicates an absolute tmux selector across realms")
                global_socket_paths.add(selector_value)
                normalized_server = {"label": label, "socket_path": selector_value}
            if selector_key in selectors:
                fail(f"{server_where} duplicates an exact tmux selector")
            selectors.add(selector_key)
            servers.append(normalized_server)
        runtime_socket = f"/run/persea-terminal-{realm_id}/broker.sock"
        if len(runtime_socket.encode()) > MAX_UNIX_PATH_BYTES:
            fail(f"{where}.id makes the broker socket path too long")
        creation = session_create(realm.get("session_create"), f"{where}.session_create", labels)
        unified_dev = unified_terminal_dev(
            realm.get("unified_terminal_dev"),
            f"{where}.unified_terminal_dev",
            realm_id,
            labels,
            creation,
        )
        image_staging = realm.get("image_staging", True)
        if not isinstance(image_staging, bool):
            fail(f"{where}.image_staging must be a boolean")
        notes_enabled = realm.get("notes", False)
        if not isinstance(notes_enabled, bool):
            fail(f"{where}.notes must be a boolean")
        fb = file_browser_config(realm.get("file_browser"), f"{where}.file_browser")
        realms.append(
            {
                "id": realm_id,
                "display_name": shown,
                "user": user,
                "uid": uid,
                "servers": servers,
                **({"session_create": creation} if creation is not None else {}),
                **({"unified_terminal_dev": unified_dev} if unified_dev is not None else {}),
                **({"file_browser": fb} if fb is not None else {}),
                **({"notes": True} if notes_enabled else {}),
                "image_staging": image_staging,
            }
        )

    # Every realm gets image attachment unless explicitly disabled. Keep the
    # normalized false value so validating a resolved manifest cannot re-enable
    # an operator's opt-out. The front endpoint follows the enabled realms.
    any_staging = any(realm["image_staging"] for realm in realms)
    if any_staging and image_upload_max_bytes is None:
        image_upload_max_bytes = 10 << 20
    if not any_staging and (image_upload_max_bytes is not None or file_upload_max_bytes is not None):
        fail("front.image_upload_max_bytes / front.file_upload_max_bytes and at least one realms[].image_staging must be configured together")

    # Ensure review and notes storage never overlap ANY realm's read-only
    # file_browser roots, staging root, each other, or front-owned directories.
    any_reviews = any(realm.get("file_browser", {}).get("reviews") is True for realm in realms)
    if review_root is not None and not any_reviews:
        fail("front.review_root requires at least one realm with file_browser.reviews=true")
    any_notes = any(realm.get("notes") is True for realm in realms)
    if notes_root is not None and not any_notes:
        fail("front.notes_root requires at least one realm with notes=true")
    if any_reviews or any_notes:
        def paths_overlap(a: str, b: str) -> bool:
            return a == b or a.startswith(b + "/") or b.startswith(a + "/")

        forbidden_front_paths = [
            "/var/lib/persea-terminal",
            "/run/persea-terminal",
            "/etc/persea-terminal",
            "/opt/persea-terminal",
            DEFAULT_AGENT_SOCKET_DIR,
        ]
        if diagnostic_trace_dir is not None:
            forbidden_front_paths.append(diagnostic_trace_dir)
        if usage_gauge_dir is not None:
            forbidden_front_paths.append(usage_gauge_dir)
        eff_staging = staging_root if staging_root is not None else DEFAULT_IMAGE_STAGING_ROOT
        forbidden_front_paths.append(eff_staging)
        if any_reviews:
            for fp in forbidden_front_paths:
                if paths_overlap(eff_review, fp):
                    fail(f"review_root {eff_review!r} must not overlap {fp!r}")
            for realm in realms:
                fb = realm.get("file_browser")
                if not fb:
                    continue
                for root_entry in fb["roots"]:
                    rp = root_entry["path"]
                    if paths_overlap(eff_review, rp):
                        fail(f"review_root {eff_review!r} must not overlap file_browser root {rp!r}")
                    realm_review_dir = f"{eff_review}/{realm['id']}"
                    if paths_overlap(realm_review_dir, rp):
                        fail(f"review_dir {realm_review_dir!r} must not overlap file_browser root {rp!r}")
        if any_notes:
            for fp in forbidden_front_paths:
                if paths_overlap(eff_notes, fp):
                    fail(f"notes_root {eff_notes!r} must not overlap {fp!r}")
            if paths_overlap(eff_notes, eff_review):
                fail(f"notes_root {eff_notes!r} must not overlap review_root {eff_review!r}")
            for realm in realms:
                fb = realm.get("file_browser")
                if not fb:
                    continue
                for root_entry in fb["roots"]:
                    rp = root_entry["path"]
                    if paths_overlap(eff_notes, rp):
                        fail(f"notes_root {eff_notes!r} must not overlap file_browser root {rp!r}")
                    realm_notes_dir = f"{eff_notes}/{realm['id']}"
                    if paths_overlap(realm_notes_dir, rp):
                        fail(f"notes_dir {realm_notes_dir!r} must not overlap file_browser root {rp!r}")

    speech = None
    if "speech_to_text" in front:
        sockets = global_socket_paths | {"/run/persea-terminal/front.sock", DEFAULT_AGENT_SOCKET_PATH}
        sockets.update(f"/run/persea-terminal-{realm['id']}/broker.sock" for realm in realms)
        speech = speech_to_text_config(front["speech_to_text"], sockets)
    return {
        "version": 1,
        "front": {
            "user": front_user,
            "uid": front_uid,
            "group": front_group,
            "gid": front_gid,
            **({"diagnostic_trace_dir": diagnostic_trace_dir} if diagnostic_trace_dir is not None else {}),
            **({"image_upload_max_bytes": image_upload_max_bytes} if image_upload_max_bytes is not None else {}),
            **({"file_upload_max_bytes": file_upload_max_bytes} if file_upload_max_bytes is not None else {}),
            **({"staging_root": staging_root} if staging_root is not None else {}),
            **({"review_root": review_root} if review_root is not None else {}),
            **({"notes_root": notes_root} if notes_root is not None else {}),
            **({"agent_api": agent_api} if agent_api is not None else {}),
            **({"speech_to_text": speech} if speech is not None else {}),
            **({"file_preview_url": file_preview_url} if file_preview_url is not None else {}),
            **({"usage_gauge_dir": usage_gauge_dir} if usage_gauge_dir is not None else {}),
            **({"composer_retention_days": composer_retention_days} if composer_retention_days is not None else {}),
        },
        "ingress": {
            "canonical_host": canonical_host,
            "operator_login": operator_login,
            "max_connections": max_connections,
        },
        "tailscale": {
            "service": service,
            "sidecar_hostname": sidecar_hostname,
            "sidecar_tag": sidecar_tag,
            "tailnet_suffix": tailnet_suffix,
            "protected_main_dns_name": protected_main,
        },
        "realms": realms,
    }


def compact_json(value: Any) -> bytes:
    return (json.dumps(value, ensure_ascii=False, separators=(",", ":")) + "\n").encode()


def hardening(speech: dict[str, Any] | None = None) -> str:
    network = "RestrictAddressFamilies=AF_UNIX\nIPAddressDeny=any"
    if speech:
        if "endpoint_url" in speech:
            network = "RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6\n"
            network += "SocketBindDeny=any" if speech.get("allow_remote") else "IPAddressDeny=any\nIPAddressAllow=localhost"
        if "socket_group" in speech:
            network += f"\nSupplementaryGroups={speech['socket_group']}"
        if "bearer_token_file" in speech:
            network += f"\nLoadCredential=speech_to_text_token:{speech['bearer_token_file']}"
    return f"""NoNewPrivileges=yes
CapabilityBoundingSet=
AmbientCapabilities=
PrivateDevices=yes
ProtectSystem=strict
ProtectHome=read-only
ProtectControlGroups=yes
ProtectKernelModules=yes
ProtectKernelTunables=yes
ProtectKernelLogs=yes
ProtectClock=yes
ProtectHostname=yes
{network}
RestrictNamespaces=yes
RestrictRealtime=yes
RestrictSUIDSGID=yes
LockPersonality=yes
MemoryDenyWriteExecute=yes
SystemCallArchitectures=native"""


def broker_unit(manifest: dict[str, Any], realm: dict[str, Any]) -> bytes:
    realm_id = realm["id"]
    same_identity = realm["user"] == manifest["front"]["user"] and realm["uid"] == manifest["front"]["uid"]
    runtime_mode = "0700" if same_identity else "2710"
    umask = "0077" if same_identity else "0007"
    retention_controls = ""
    if "unified_terminal_dev" in realm:
        runtime_dir = realm["unified_terminal_dev"]["runtime_dir"]
        retention_controls = (
            f"TemporaryFileSystem={runtime_dir}:"
            f"rw,nosuid,nodev,noexec,noswap,size=96M,nr_inodes=256,mode=0700,"
            f"uid={realm['uid']},gid={manifest['front']['gid']}\n"
            "MemoryHigh=850M\n"
            "MemoryMax=1G\n"
            "Environment=GOMEMLIMIT=528MiB\n"
            "LimitCORE=0\n"
        )
    if realm["image_staging"]:
        # ProtectSystem=strict makes the filesystem read-only inside the
        # broker's mount namespace; the staging directory must be opened
        # explicitly. The path carries no `-` prefix on purpose: the installer
        # pre-creates it, and a missing directory must fail unit start rather
        # than silently disable staging.
        staging_root = manifest["front"].get("staging_root", DEFAULT_IMAGE_STAGING_ROOT)
        retention_controls += f"ReadWritePaths={staging_root}/{realm_id}\n"
    if realm.get("file_browser", {}).get("reviews") is True:
        review_root = manifest["front"].get("review_root", DEFAULT_REVIEW_ROOT)
        retention_controls += f"ReadWritePaths={review_root}/{realm_id}\n"
    if realm.get("notes") is True:
        notes_root = manifest["front"].get("notes_root", DEFAULT_NOTES_ROOT)
        retention_controls += f"ReadWritePaths={notes_root}/{realm_id}\n"
    return f"""[Unit]
Description=Persea Terminal {realm_id} tmux broker
Before=persea-terminal-front.service

[Service]
Type=simple
User={realm['user']}
Group={manifest['front']['group']}
WorkingDirectory=/opt/persea-terminal/current
ExecStart=/opt/persea-terminal/current/bin/persea-terminal broker --socket /run/persea-terminal-{realm_id}/broker.sock --config /opt/persea-terminal/current/config/broker-{realm_id}.json
Restart=on-failure
RestartSec=2s
RuntimeDirectory=persea-terminal-{realm_id}
RuntimeDirectoryMode={runtime_mode}
UMask={umask}
{retention_controls}{hardening()}

[Install]
WantedBy=multi-user.target
""".encode()


def front_unit(manifest: dict[str, Any], broker_units: list[str]) -> bytes:
    dependencies = " ".join(broker_units)
    read_write_paths = "/var/lib/persea-terminal"
    diagnostic_trace_dir = manifest["front"].get("diagnostic_trace_dir")
    if diagnostic_trace_dir is not None:
        read_write_paths += f" {diagnostic_trace_dir}"
    if "agent_api" in manifest["front"]:
        read_write_paths += f" {DEFAULT_AGENT_SOCKET_DIR}"
    inaccessible_lines: list[str] = []
    if any(realm.get("file_browser", {}).get("reviews") is True for realm in manifest["realms"]):
        eff_review = manifest["front"].get("review_root", DEFAULT_REVIEW_ROOT)
        inaccessible_lines.append(f"InaccessiblePaths={eff_review}\n")
    if any(realm.get("notes") is True for realm in manifest["realms"]):
        eff_notes = manifest["front"].get("notes_root", DEFAULT_NOTES_ROOT)
        inaccessible_lines.append(f"InaccessiblePaths={eff_notes}\n")
    inaccessible_line = "".join(inaccessible_lines)
    # The state directory holds the alias store, whose startup invariant
    # requires the parent to have mode exactly 0700; image staging lives in
    # its own root (front.staging_root, default DEFAULT_IMAGE_STAGING_ROOT)
    # precisely so this mode never varies.
    # The memory limits contain a runaway front door rather than budget normal
    # use, which stays far below them: per-connection buffers are small and the
    # flow window bounds relayed output per page. GOMEMLIMIT makes the
    # collector work harder before the cgroup pressure threshold is reached.
    return f"""[Unit]
Description=Persea Terminal trusted AF_UNIX front door
Wants={dependencies}
After={dependencies}

[Service]
Type=simple
User={manifest['front']['user']}
Group={manifest['front']['group']}
WorkingDirectory=/opt/persea-terminal/current
ExecStart=/opt/persea-terminal/current/bin/persea-terminal front --config /opt/persea-terminal/current/config/front.json --static-dir ui
Restart=on-failure
RestartSec=2s
RuntimeDirectory=persea-terminal
RuntimeDirectoryMode=0700
StateDirectory=persea-terminal
StateDirectoryMode=0700
UMask=0077
ReadWritePaths={read_write_paths}
{inaccessible_line}MemoryHigh=768M
MemoryMax=1G
Environment=GOMEMLIMIT=512MiB
{hardening(manifest["front"].get("speech_to_text"))}

[Install]
WantedBy=multi-user.target
""".encode()


def sidecar_unit() -> bytes:
    return b"""[Unit]
Description=Persea Terminal isolated Tailscale Service sidecar
Requires=persea-terminal-front.service
After=persea-terminal-front.service network-online.target tailscaled.service
Wants=network-online.target tailscaled.service

[Service]
Type=simple
User=root
Group=root
ExecStart=/usr/sbin/tailscaled --state=/var/lib/persea-terminal-tailscale/tailscaled.state --statedir=/var/lib/persea-terminal-tailscale --socket=/run/persea-terminal-tailscale/tailscaled.sock --tun=userspace-networking --port=0
Restart=on-failure
RestartSec=2s
StateDirectory=persea-terminal-tailscale
StateDirectoryMode=0700
RuntimeDirectory=persea-terminal-tailscale
RuntimeDirectoryMode=0700
UMask=0077
# Contains a runaway sidecar; a pressure threshold is deliberately not set,
# because throttling the network daemon would only add latency.
MemoryMax=512M
NoNewPrivileges=yes
CapabilityBoundingSet=CAP_DAC_OVERRIDE CAP_NET_ADMIN CAP_NET_RAW
AmbientCapabilities=
PrivateDevices=yes
PrivateTmp=yes
ProtectSystem=strict
ProtectHome=yes
ProtectControlGroups=yes
ProtectKernelModules=yes
ProtectKernelTunables=yes
ProtectKernelLogs=yes
ProtectClock=yes
ProtectHostname=yes
RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6 AF_NETLINK
RestrictNamespaces=yes
RestrictRealtime=yes
RestrictSUIDSGID=yes
LockPersonality=yes
MemoryDenyWriteExecute=yes
SystemCallArchitectures=native
ReadWritePaths=/var/lib/persea-terminal-tailscale /run/persea-terminal-tailscale
InaccessiblePaths=/run/tailscale /var/lib/tailscale

[Install]
WantedBy=multi-user.target
"""


def rendered_files(manifest: dict[str, Any], raw: bytes, digest: str) -> dict[str, bytes]:
    files: dict[str, bytes] = {"config/host.json": raw}
    broker_units: list[str] = []
    resolved_realms: list[dict[str, Any]] = []
    front_realms: list[dict[str, Any]] = []
    for realm in manifest["realms"]:
        realm_id = realm["id"]
        unit = f"persea-terminal-broker-{realm_id}.service"
        config_path = f"config/broker-{realm_id}.json"
        unit_path = f"units/{unit}"
        socket = f"/run/persea-terminal-{realm_id}/broker.sock"
        broker_config = {"realm": realm_id, "front_uid": manifest["front"]["uid"], "servers": realm["servers"]}
        # Historical release verification preserves omitted fields exactly;
        # current render admission requires the enabled Unified policy.
        if "session_create" in realm:
            broker_config["session_create"] = realm["session_create"]
        if "unified_terminal_dev" in realm:
            broker_config["unified_terminal_dev"] = realm["unified_terminal_dev"]
        if "file_browser" in realm:
            broker_config["file_browser"] = realm["file_browser"]
            if realm["file_browser"].get("reviews") is True:
                review_root = manifest["front"].get("review_root", DEFAULT_REVIEW_ROOT)
                if "review_root" in manifest["front"]:
                    broker_config["review_root"] = review_root
                broker_config["review_dir"] = f"{review_root}/{realm_id}"
        if realm.get("notes") is True:
            notes_root = manifest["front"].get("notes_root", DEFAULT_NOTES_ROOT)
            if "notes_root" in manifest["front"]:
                broker_config["notes_root"] = notes_root
            broker_config["notes_dir"] = f"{notes_root}/{realm_id}"
        if realm["image_staging"]:
            staging_root = manifest["front"].get("staging_root", DEFAULT_IMAGE_STAGING_ROOT)
            # The override travels explicitly so the broker validates its
            # staging dir against the same root the unit and installer used;
            # the default stays absent, keeping existing configs byte-stable.
            if "staging_root" in manifest["front"]:
                broker_config["image_staging_root"] = staging_root
            broker_config["image_staging_dir"] = f"{staging_root}/{realm_id}"
        files[config_path] = compact_json(broker_config)
        files[unit_path] = broker_unit(manifest, realm)
        broker_units.append(unit)
        front_realm_entry: dict[str, Any] = {
            "name": realm_id,
            "display_name": realm["display_name"],
            "socket": socket,
            "broker_uid": realm["uid"],
        }
        if "file_browser" in realm:
            front_realm_entry["file_browser"] = True
            if realm["file_browser"].get("reviews") is True:
                front_realm_entry["reviews"] = True
        if realm.get("notes") is True:
            front_realm_entry["notes"] = True
        front_realms.append(front_realm_entry)
        resolved_realms.append(
            {
                "id": realm_id,
                "unit": unit,
                "config": config_path,
                "socket": socket,
                "user": realm["user"],
                "uid": realm["uid"],
            }
        )
    front_config = {
        "ingress": {
            "socket_path": "/run/persea-terminal/front.sock",
            "peer_uid": 0,
            "canonical_host": manifest["ingress"]["canonical_host"],
            "operator_login": manifest["ingress"]["operator_login"],
            "max_connections": manifest["ingress"]["max_connections"],
        },
        "realms": front_realms,
        "alias_store_path": "/var/lib/persea-terminal/aliases.json",
        # The optional stores share the alias store's home: the
        # front's 0700 StateDirectory, never the broker-owned staging root.
        "preferences_store_path": "/var/lib/persea-terminal/preferences.json",
        "snippet_store_path": "/var/lib/persea-terminal/snippets.json",
        "workspace_store_path": "/var/lib/persea-terminal/workspaces.json",
        "keyboard_preferences_store_path": "/var/lib/persea-terminal/keyboard-v1.json",
        "handle_ttl_seconds": 120,
        "handle_capacity": 4096,
    }
    if "diagnostic_trace_dir" in manifest["front"]:
        front_config["diagnostic_trace_dir"] = manifest["front"]["diagnostic_trace_dir"]
    if "staging_root" in manifest["front"]:
        # The front confines broker-returned staged paths against the same
        # host-level root the brokers stage into.
        front_config["image_staging_root"] = manifest["front"]["staging_root"]
    if "review_root" in manifest["front"]:
        front_config["review_root"] = manifest["front"]["review_root"]
    if "notes_root" in manifest["front"]:
        front_config["notes_root"] = manifest["front"]["notes_root"]
    if "image_upload_max_bytes" in manifest["front"]:
        front_config["image_upload_max_bytes"] = manifest["front"]["image_upload_max_bytes"]
    if "file_upload_max_bytes" in manifest["front"]:
        front_config["file_upload_max_bytes"] = manifest["front"]["file_upload_max_bytes"]
    if "agent_api" in manifest["front"]:
        front_config["agent_api"] = manifest["front"]["agent_api"]
    if "speech_to_text" in manifest["front"]:
        speech = manifest["front"]["speech_to_text"].copy()
        if speech.pop("bearer_token_file", None):
            speech["bearer_token_credential"] = "speech_to_text_token"
        front_config["speech_to_text"] = speech
    if "file_preview_url" in manifest["front"]:
        front_config["file_preview_url"] = manifest["front"]["file_preview_url"]
    if "usage_gauge_dir" in manifest["front"]:
        front_config["usage_gauge_dir"] = manifest["front"]["usage_gauge_dir"]
    if "composer_retention_days" in manifest["front"]:
        front_config["composer_retention_days"] = manifest["front"]["composer_retention_days"]
    managed_units = broker_units + ["persea-terminal-front.service"]
    files["config/front.json"] = compact_json(front_config)
    files["units/persea-terminal-front.service"] = front_unit(manifest, broker_units)
    files["units/persea-terminal-tailscaled.service"] = sidecar_unit()
    files["config/managed-units"] = ("\n".join(managed_units) + "\n").encode()
    resolved = {
        "version": 1,
        "manifest_sha256": digest,
        "front": manifest["front"],
        "ingress": manifest["ingress"],
        "tailscale": manifest["tailscale"],
        "realms": resolved_realms,
        "managed_units": managed_units,
    }
    files["config/resolved-host.json"] = compact_json(resolved)
    return files


def render(manifest_path: Path, output: Path) -> None:
    manifest, raw, digest = load_manifest(manifest_path)
    for realm in manifest["realms"]:
        if not realm.get("unified_terminal_dev", {}).get("enabled"):
            fail(f"realm {realm['id']} requires enabled unified_terminal_dev for serving")
    if output.exists() or output.is_symlink():
        fail(f"candidate output already exists: {output}")
    output.mkdir(mode=0o700, parents=False)
    try:
        for relative, payload in rendered_files(manifest, raw, digest).items():
            target = output / relative
            target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            if target.is_symlink() or target.exists():
                fail(f"generated target collision: {relative}")
            target.write_bytes(payload)
            target.chmod(0o600)
    except Exception:
        # The caller owns cleanup; never follow or remove a path that appeared later.
        raise


def verify_release(manifest_path: Path, release: Path) -> None:
    manifest, raw, digest = load_manifest(manifest_path)
    expected = rendered_files(manifest, raw, digest)
    actual: set[str] = set()
    for directory_name in ("config", "units"):
        directory = release / directory_name
        if not directory.is_dir() or directory.is_symlink():
            fail(f"release {directory_name} directory is missing or unsafe")
        for target in directory.iterdir():
            if not target.is_file() or target.is_symlink():
                fail(f"release generated target is unsafe: {target.name}")
            actual.add(f"{directory_name}/{target.name}")
    if actual != set(expected):
        fail(
            "release generated inventory mismatch; "
            f"missing={sorted(set(expected) - actual)!r} unexpected={sorted(actual - set(expected))!r}"
        )
    for relative, payload in expected.items():
        if (release / relative).read_bytes() != payload:
            fail(f"release generated file disagrees with host snapshot: {relative}")


def emit_records(manifest: dict[str, Any], digest: str) -> None:
    values: list[str] = ["V1"]
    scalars = {
        "PERSEA_FRONT_USER": manifest["front"]["user"],
        "PERSEA_FRONT_UID": str(manifest["front"]["uid"]),
        "PERSEA_GROUP": manifest["front"]["group"],
        "PERSEA_GROUP_GID": str(manifest["front"]["gid"]),
        "PERSEA_OPERATOR": manifest["ingress"]["operator_login"],
        "PERSEA_MAX_CONNECTIONS": str(manifest["ingress"]["max_connections"]),
        "PERSEA_SERVICE": manifest["tailscale"]["service"],
        "PERSEA_SIDECAR_HOSTNAME": manifest["tailscale"]["sidecar_hostname"],
        "PERSEA_SIDECAR_TAG": manifest["tailscale"]["sidecar_tag"],
        "PERSEA_TAILNET_SUFFIX": manifest["tailscale"]["tailnet_suffix"],
        "PERSEA_CANONICAL_SERVICE_FQDN": manifest["ingress"]["canonical_host"],
        "PERSEA_PROTECTED_MAIN_DNS_NAME": manifest["tailscale"]["protected_main_dns_name"],
    }
    for key, value in scalars.items():
        values.extend(["SCALAR", key, value])
    for realm in manifest["realms"]:
        realm_id = realm["id"]
        values.extend(
            [
                "REALM",
                realm_id,
                realm["display_name"],
                realm["user"],
                str(realm["uid"]),
                f"persea-terminal-broker-{realm_id}.service",
                f"/run/persea-terminal-{realm_id}/broker.sock",
                f"config/broker-{realm_id}.json",
            ]
        )
    values.extend(["END", digest])
    sys.stdout.buffer.write(b"\0".join(value.encode() for value in values) + b"\0")


def main() -> int:
    parser = argparse.ArgumentParser()
    subparsers = parser.add_subparsers(dest="command", required=True)
    for name in ("validate", "records", "digest"):
        command = subparsers.add_parser(name)
        command.add_argument("manifest", type=Path)
        command.add_argument("--production", action="store_true")
    renderer = subparsers.add_parser("render")
    renderer.add_argument("manifest", type=Path)
    renderer.add_argument("output", type=Path)
    verifier = subparsers.add_parser("verify-release")
    verifier.add_argument("manifest", type=Path)
    verifier.add_argument("release", type=Path)
    args = parser.parse_args()
    try:
        if args.command == "render":
            render(args.manifest, args.output)
            return 0
        if args.command == "verify-release":
            verify_release(args.manifest, args.release)
            return 0
        manifest, _raw, digest = load_manifest(args.manifest, args.production)
        if args.command == "records":
            emit_records(manifest, digest)
        elif args.command == "digest":
            print(digest)
        else:
            print("VALID")
        return 0
    except ManifestError as exc:
        print(f"persea-terminal host config: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
