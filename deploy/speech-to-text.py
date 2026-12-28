"""Deployment checks for the front door's optional transcription transport."""

import errno
import hashlib
import ipaddress
import json
import os
from pathlib import Path
import re
import stat
import struct
import subprocess
import sys
import xml.etree.ElementTree as ET


FRONT = "persea-terminal-front.service"
CREDENTIAL = "speech_to_text_token"


def require(condition, message):
    if not condition:
        raise SystemExit("persea-terminal deploy: " + message)


def group_id(group):
    require(isinstance(group, str) and re.fullmatch(r"[a-z_][a-z0-9_-]{0,31}", group), "unsafe speech socket group")
    proc = subprocess.run(["getent", "group", group], capture_output=True, text=True)
    require(proc.returncode == 0, f"missing speech socket group: {group}")
    row = proc.stdout.split(":")
    require(row[0] == group and int(row[2]) > 0, "unsafe speech socket group")
    return int(row[2])


def permits(target, info, uid, groups, bit):
    if uid == 0:
        return True
    mode = info.st_mode
    if uid == info.st_uid:
        return bool(mode & (bit << 6))
    try:
        acl = os.getxattr(target, "system.posix_acl_access", follow_symlinks=isinstance(target, int))
    except OSError as exc:
        if exc.errno not in (errno.ENODATA, errno.ENOTSUP):
            raise
        return bool(mode & (bit << 3 if info.st_gid in groups else bit))

    # Linux posix_acl_xattr v2. With an extended ACL the mode's group
    # bits are the mask, not the owning group's permissions. A named user
    # takes precedence over all matching groups, even when denied.
    require(acl[:4] == b"\x02\0\0\0" and len(acl) % 8 == 4, "invalid speech path ACL")
    acl_user, acl_group_obj, acl_group = 0x02, 0x04, 0x08
    mask = (mode >> 3) & 7
    matched = False
    for tag, perms, qualifier in struct.iter_unpack("<HHI", acl[4:]):
        if tag == acl_user and qualifier == uid:
            return bool(perms & mask & bit)
        if ((tag == acl_group_obj and info.st_gid in groups)
                or (tag == acl_group and qualifier in groups)):
            matched = True
            if perms & mask & bit:
                return True
    return not matched and bool(mode & bit)


def check_path(root, path, *, token=False, gid=None, uid=None, groups=()):
    # Walk without following symlinks, including in the hermetic root. The
    # source may be in the gateway account's private home directory.
    parts = Path(path).parts
    require(parts[0] == "/" and ".." not in parts, "invalid speech path")
    directory = os.open(root, os.O_DIRECTORY | os.O_NOFOLLOW)
    owners = set()
    try:
        if not token:
            require(permits(directory, os.fstat(directory), uid, groups, os.X_OK),
                    "front service cannot traverse speech socket root")
        try:
            for part in parts[1:-1]:
                child = os.open(part, os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=directory)
                os.close(directory)
                directory = child
                info = os.fstat(directory)
                require(not info.st_mode & 0o022, "writable speech path component")
                if not token:
                    require(permits(directory, info, uid, groups, os.X_OK),
                            "front service cannot traverse speech socket directory")
                owners.add(info.st_uid)
            info = os.stat(parts[-1], dir_fd=directory, follow_symlinks=False)
        except FileNotFoundError:
            require(not token, "missing speech credential")
            return  # The gateway may be offline during installation.
        require(owners <= {0, info.st_uid}, "untrusted speech path owner")
        if token:
            require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1
                    and stat.S_IMODE(info.st_mode) in (0o400, 0o600), "unsafe speech credential")
            fd = os.open(parts[-1], os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW, dir_fd=directory)
            with os.fdopen(fd, "rb") as source:
                require(os.path.samestat(info, os.fstat(fd)), "speech credential changed")
                value = source.read(8193)
                require(len(value) <= 8192 and re.fullmatch(rb"[A-Za-z0-9._~+/-]+=*\n?", value),
                        "invalid speech credential format")
        else:
            require(stat.S_ISSOCK(info.st_mode) and not info.st_mode & 0o002, "unsafe speech socket")
            if gid is not None:
                require(info.st_gid == gid, "speech socket group mismatch")
            # A socket cannot be opened as an ordinary file. Resolve the
            # attribute relative to the already checked directory descriptor.
            target = f"/proc/self/fd/{directory}/{parts[-1]}"
            require(permits(target, info, uid, groups, os.W_OK), "front service cannot write to speech socket")
    finally:
        os.close(directory)


def systemd_version():
    return int(subprocess.check_output(["systemd-analyze", "--version"], text=True).split()[1])


def preflight(root, front):
    cfg = front.get("speech_to_text")
    if not cfg:
        return
    version = systemd_version()
    if "bearer_token_file" in cfg:
        require(version >= 247, "LoadCredential needs systemd 247 or newer")
        check_path(root, cfg["bearer_token_file"], token=True)
    if "unix_socket" in cfg:
        gid = group_id(cfg["socket_group"]) if "socket_group" in cfg else None
        groups = set(os.getgrouplist(front["user"], front["gid"]))
        if gid is not None:
            groups.add(gid)
        check_path(root, cfg["unix_socket"], gid=gid, uid=front["uid"], groups=groups)
    if cfg.get("allow_remote"):
        require(version >= 249, "SocketBindDeny needs systemd 249 or newer")


def expected(cfg):
    families = "AF_UNIX"
    if "endpoint_url" in cfg:
        families += " AF_INET AF_INET6"
    settings = {"RestrictAddressFamilies": families}
    if cfg.get("allow_remote"):
        settings["SocketBindDeny"] = "any"
    else:
        settings["IPAddressDeny"] = "any"
        if "endpoint_url" in cfg:
            settings["IPAddressAllow"] = "localhost"
    if "socket_group" in cfg:
        settings["SupplementaryGroups"] = cfg["socket_group"]
    if "bearer_token_file" in cfg:
        settings["LoadCredential"] = CREDENTIAL + ":" + cfg["bearer_token_file"]
    return settings


def check_unit(path, settings):
    directives = ("RestrictAddressFamilies", "IPAddress", "SocketBind", "SupplementaryGroups",
                  "LoadCredential", "SetCredential", "ImportCredential")
    actual = [line.strip() for line in path.read_text().splitlines() if line.strip().startswith(directives)]
    require(sorted(actual) == sorted(f"{k}={v}" for k, v in settings.items()), "application sandbox drift")


def properties(unit, pid, hermetic):
    if hermetic:
        return json.loads(subprocess.check_output(["persea-sandbox-metadata", unit, pid]))
    # Use typed manager properties. systemctl's text formatting of address
    # ranges and credential arrays varies between systemd versions.
    obj = "/org/freedesktop/systemd1/unit/" + unit.replace("-", "_2d").replace(".", "_2e")

    def get(interface, name):
        output = subprocess.check_output(["busctl", "--json=short", "get-property",
                                          "org.freedesktop.systemd1", obj,
                                          "org.freedesktop.systemd1." + interface, name])
        return json.loads(output)["data"]

    # Older managers omit some properties. Inspect the interface first so a
    # failed read of an advertised property still fails verification.
    xml = subprocess.check_output(["busctl", "--xml-interface", "introspect", "org.freedesktop.systemd1", obj])
    service = ET.fromstring(xml).find("interface[@name='org.freedesktop.systemd1.Service']")
    require(service is not None, "missing systemd service interface")
    supported = {prop.get("name") for prop in service.findall("property")}
    result = {key: get("Service", key) for key in (
        "RestrictAddressFamilies", "IPAddressAllow", "IPAddressDeny", "SupplementaryGroups")}
    for key in ("SocketBindAllow", "SocketBindDeny", "LoadCredential", "LoadCredentialEncrypted"):
        if key in supported:
            result[key] = get("Service", key)
    result["DropInPaths"] = get("Unit", "DropInPaths")
    result["NeedDaemonReload"] = get("Unit", "NeedDaemonReload")
    status = Path("/proc", pid, "status").read_text().splitlines()
    result["Groups"] = list(map(int, next(line for line in status if line.startswith("Groups:")).split()[1:]))
    return result


def check_active(unit, pid, hermetic, settings):
    values = properties(unit, pid, hermetic)
    allow, families = values["RestrictAddressFamilies"]
    require(allow and sorted(families) == sorted(settings["RestrictAddressFamilies"].split()),
            "active address families drift")
    require(not values["DropInPaths"] and not values["NeedDaemonReload"], "application unit override or reload pending")
    for key, networks in (("IPAddressAllow", ["127.0.0.0/8", "::1/128"]), ("IPAddressDeny", ["0.0.0.0/0", "::/0"])):
        actual = []
        for family, address, bits in values[key]:
            ip = ipaddress.ip_address(bytes(address))
            require(family == (2 if ip.version == 4 else 10), "active address family mismatch")
            actual.append(f"{ip}/{bits}")
        require(sorted(actual) == (networks if key in settings else []), "active " + key + " drift")
    binds = [[0, 0, 0, 0]] if "SocketBindDeny" in settings else []
    if "SocketBindDeny" not in values or "SocketBindAllow" not in values:
        require(systemd_version() < 249, "missing active bind policy")
    require(values.get("SocketBindDeny", []) == binds and not values.get("SocketBindAllow"), "active bind policy drift")
    credentials = [settings["LoadCredential"].split(":", 1)] if "LoadCredential" in settings else []
    if "LoadCredential" not in values:
        require(systemd_version() < 247, "missing active credential policy")
    require(values.get("LoadCredential", []) == credentials and not values.get("LoadCredentialEncrypted"),
            "active credential drift")
    groups = settings.get("SupplementaryGroups", "").split()
    require(values["SupplementaryGroups"] == groups, "active supplementary group drift")
    if groups:
        require(group_id(groups[0]) in values["Groups"], "missing active speech socket group")


def main():
    manifest, digest, prefix, action, *args = sys.argv[1:]
    raw = Path(manifest).read_bytes()
    require(hashlib.sha256(raw).hexdigest() == digest, "host manifest changed during verification")
    front = json.loads(raw)["front"]
    cfg = front.get("speech_to_text", {})
    if action == "preflight":
        preflight(Path(prefix or "/"), front)
    elif action == "units":
        directory, *units = args
        for unit in units:
            check_unit(Path(directory, unit), expected(cfg if unit == FRONT else {}))
    elif action == "active":
        unit, pid = args
        check_active(unit, pid, bool(prefix), expected(cfg if unit == FRONT else {}))
    else:
        raise SystemExit("unknown sandbox check")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, IndexError, ET.ParseError, subprocess.SubprocessError) as exc:
        raise SystemExit(f"persea-terminal deploy: speech transport or application sandbox check failed ({type(exc).__name__})") from None
