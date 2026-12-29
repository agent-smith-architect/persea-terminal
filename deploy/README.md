# Persea Terminal production packaging

This directory is the production deployment boundary. It renders one supervised
AF_UNIX broker per configured realm, one trusted front door, and an optional
isolated Tailscale Service sidecar. It never creates, discovers, renames,
resizes, or destroys tmux servers, sessions, windows, or panes. It has no
Funnel, tailnet-policy, DNS, SSH, or global Tailscale reset operation.

Sessions running full-screen programs can be opened, rotated and explicitly
refitted while the alternate screen is active. The visible alternate display,
hidden normal display and bounded history are reconstructed from one
drift-checked tmux capture transaction. Saved normal displays of any height
are fitted to the current geometry; cells tmux hides after a resize are
approximated when the app exits.
Opening and rotation do not resize the pane or send it input. See
[terminal reconstruction](../docs/terminal-reconstruction.md) for the capture
contract and its limits. During a rolling upgrade, an older broker may still
report that a full-screen program blocks adoption or defers rotation; the front
door and UI continue to recognize those legacy statuses.

## Host manifest and realms

Operators configure exactly one file:

```text
/etc/persea-terminal/host.json
```

It must be an ordinary root-owned `0600` file. Copy
[`host.example.json`](host.example.json), replace every synthetic account and
Tailscale value, and retain `version: 1`. The strict parser rejects duplicate or
unknown keys, unsafe names or Unicode, normalized display-name collisions,
ambiguous tmux selectors (globally for absolute paths and per UID for named
servers), path/unit collisions, and account/UID/group drift
before installation writes.

The manifest contains:

- `front`: the Unix account and shared group used by the browser-facing process;
- `ingress`: the exact Tailscale Service hostname, operator login, and connection bound;
- `tailscale`: Service, sidecar hostname/tag, tailnet suffix, and protected main-node identity;
- `realms`: stable realm IDs, display labels, Unix account bindings, and explicit tmux selectors.

Each realm produces `broker-<id>.json`,
`persea-terminal-broker-<id>.service`, and
`/run/persea-terminal-<id>/broker.sock`. `socket_name` means tmux `-L`;
`socket_path` means tmux `-S`. Exactly one is required per server. There is no
socket-directory scan and no fallback to a default tmux server.

A Unix account may have several realms. Configure a separate realm for each
server used by the Unified terminal, whose provider selects one server per realm.

Start each configured tmux server as its realm's Unix user, outside the broker
service. Use that user's normal host shell or a separate user service that
restores sessions at boot. The broker can start before tmux; the dashboard
reports no server until tmux is running and then enables "New session" if the
realm's policy permits it. The broker never starts tmux servers, because their
shells would inherit its read-only filesystem, blocked network, and service
lifetime, and would end whenever the broker restarts.

Session names matching `persea-attach-` followed by exactly 32 hexadecimal
characters are reserved for internal attachments. The broker omits them from inventory
and session creation refuses them. At startup, when a tmux server first
appears, and during inventory, the broker removes detached, single-window
copies whose attachment owner options are all empty or absent and whose session
environment has no living broker owner. Each attachment records its owner's boot
ID, process ID and process start time as part of creating the session. This
protects attachments still being created, even if their broker is suspended or
another broker reaches the server through a different socket selector. Restored
copies need no waiting period: the first sweep removes them, and inventory catches
copies restored later. Ordinary sessions and live attachments are preserved.
An interrupted attachment with only some ownership options matches neither rule
and remains hidden, also after a broker restart.
If a dead owner's process ID is reused by a process the broker cannot inspect,
its leftovers are kept. After that process ends, a later inventory removes a
leftover without owner options. A leftover with all three owner options is
checked only when a broker first connects to that tmux server, so it is removed
after the next broker restart. Uncertain ownership is logged
and preserves that session without blocking the rest of the server's inventory.
The creation witness is removed from the session environment once its ownership
options are set, so later panes do not inherit it.

The first sweep of a newly started tmux server inspects every hidden copy. After
it, inventories take turns among configured servers and inspect at most four
eligible hidden copies per reply. A cursor walks each server's copies in finite
rounds, so live owners do not prevent later copies from being checked. Copies
waiting for inspection remain hidden and do not make the visible list incomplete.

Inventory replies also have a byte limit. If session names or other row data make
the reply too large, the broker returns fewer sessions and marks every affected
server's list incomplete.

An open page treats an unavailable or truncated inventory as temporary. It reports
that a session ended only when a complete inventory from its healthy server omits
the pinned identity. After its fast retries, a visible page continues with
Offline probes, every 5 seconds for the first two minutes and then every 15;
there is no finite total retry count. A first connection that does not open
within 10 seconds enters the same recovery.

Each serving realm requires the Unified terminal's
closed manifest block `unified_terminal_dev`. Its required fields are
`enabled: true`, `server`, `session`, and `observer_session`; the selected
server and target must already be allowed by that realm's `session_create`
policy, and the observer must be a different safe session name. The renderer
sets the runtime path to
`/run/persea-terminal-<realm>/unified-journal` and adds a service-private
`noswap` 96 MiB/256-inode tmpfs, broker cgroup bounds, and a hard zero core
limit to that broker. An absent or disabled Unified configuration is refused;
broker startup sets and verifies `PR_SET_DUMPABLE=0` before it
opens the journal or starts broker work; an unsupported platform or failed
guard prevents the configured broker from starting.

The Unified terminal is the dashboard's action for eligible sessions, using the
adoption transaction. The optional integer `adoption_slots` (1..4096)
sets the broker's existing complete-pane admission limit; omission retains its
default of nine: eight ordinary sources and one reserved transactional
successor. Retiring and recovered journals keep their slots until cleanup
settles. This changes only the count limit: the hard byte, inode,
tmpfs, and memory budgets still apply and may refuse admission earlier.

The journal does not provide isolation between processes sharing a Unix account.
Do not add `runtime_dir`, storage sizing, or memory limits
to the host manifest, and never hand-edit generated broker configs or
units.

Composer file and image staging is enabled by default for every configured realm.
Set `image_staging: false` on a realm to disable it explicitly. The front's
`image_upload_max_bytes` defaults to 10 MiB when any realm enables staging;
an explicit limit must be between 1 MiB and 10 MiB. An optional
`file_upload_max_bytes` (between 1 MiB and 32 MiB) sets the maximum size for
general file and document uploads (`POST /api/session-files`); when omitted,
general file uploads inherit `image_upload_max_bytes`. If every realm disables
staging, omit the front limits as well. Normalization preserves explicit opt-outs.
The renderer derives each staging
directory as `<staging-root>/<realm-id>` — per-realm paths are never authored
in the manifest — emits it into the broker config and opens exactly that
directory through the broker unit's `ReadWritePaths`. The staging root is
host-level configuration: `front.staging_root` (optional) overrides the
default `/var/lib/persea-terminal-staging`; it must be a clean absolute path
and may not live under `/var/lib/persea-terminal`, `/tmp`, or
`/opt/persea-terminal`. The default is
deliberately a sibling of the front's state directory, never inside it: the
front's alias store refuses to start unless `/var/lib/persea-terminal` has
mode exactly `0700` (its siblings — `preferences.json`, `dashboard-preferences.json`,
`keyboard-v1.json`, `snippets.json`, `workspaces.json`, and, when enabled,
`composer-state.json` — are rendered into that same directory and answer 503
rather than start elsewhere), so the front unit gains nothing image-related and its
`StateDirectoryMode` stays `0700` unconditionally (the front only relays
upload bytes to the realm broker; brokers own the staged files). The installer
pre-creates the root (`root:root 0711`, traversal only) and each realm
directory (realm-owned `0700`) before units start; a missing directory fails
broker start rather than silently disabling staging, and the broker's startup
probe re-asserts ownership and mode.

When a realm enables both staging and `file_browser`, the file preview can open
that realm's staged files and edit staged text of up to 2 MiB in place. The
staging directory does not become a browse root: it is never listed, only a
staged file's exact path opens, and nothing under a browse root becomes
writable. No manifest field or unit permission changes.

Durable Markdown notes are opt-in per realm (`"notes": true`) and independent
of `file_browser`. When enabled on one or more realms, the renderer derives
each realm's store as `<notes-root>/<realm-id>` (default root
`/var/lib/persea-terminal-notes`, optionally overridden via `front.notes_root`),
opens only that leaf directory in the realm broker unit's `ReadWritePaths`,
and masks the notes root with `InaccessiblePaths` in the front unit. The
installer pre-creates the root (`root:root 0711`) and each realm leaf
(realm-owned `0700`) after verifying root-owned non-writable ancestors and
non-overlap with staging, reviews, front stores, and all browse roots. Unlike
ephemeral staging files, `deploy/uninstall.sh` preserves the notes root
(`NOTES_PRESERVED=<path>`) and refuses to delete staging if it overlaps notes;
include `/var/lib/persea-terminal-notes` in host backups when enabled.

To add, remove, reorder, or edit realms, change the host manifest and rerun the
guarded installer. An unchanged broker keeps its PID. A changed/new broker is
the only broker restarted/started; the front is restarted after brokers.
Removal stops and removes only that broker service and never touches its
configured tmux socket or sessions. A manifest edit without installation is
reported as drift and has no implicit runtime effect.

## Candidate, install, verify, rollback

The document names `app.js`, `app.css` and `xterm.css` by content
(`?v=` and the first 128 bits of their SHA-256), and the browser keeps those
responses. The document itself is never cached, so after an install or a
rollback the next page load uses that release's assets. A page that is already
open keeps the code it loaded until it reloads.

Generate a side-effect-free review candidate from any regular fixture:

```sh
deploy/generate-candidate.sh \
  --host-config "$PWD/deploy/host.example.json" \
  --output /absolute/review-directory
```

### Optional diagnostics

Optional diagnostic captures use a pre-existing subdirectory of
`/var/lib/persea-terminal-diagnostics`, separate from the front's private
`/var/lib/persea-terminal` state. Diagnostic files deliberately permit analyst
group reads (0640), so provision a traversable parent and a setgid capture
directory for the intended analyst group. Keep the clipboard/state directory
0700. Diagnostics are disabled unless `diagnostic_trace_dir` is configured;
they are not a reason to relax private state permissions.

### Optional local Agent API socket

The built-in `/api/agent/v1/...` HTTP API is always reachable over the existing
Tailscale HTTPS ingress with the same operator login and CSRF checks. To also
expose it to trusted local host accounts over an `AF_UNIX` socket with
`SO_PEERCRED` UID checks, configure `front.agent_api` in
`/etc/persea-terminal/host.json` (`enabled: true`, `allowed_uids`, optional
`max_connections`). When enabled, the installer creates
`/var/lib/persea-terminal-agent` (`front.user:front.group`, mode `2710`) so
`/var/lib/persea-terminal` remains strictly `0700`, and adds
`/var/lib/persea-terminal-agent` to the front unit's `ReadWritePaths`. See
[Agent API and CLI](../docs/agent-api.md) for details.

### Optional speech-to-text dictation

Omit `front.speech_to_text` to disable dictation. The default example leaves
the microphone disabled, omits the capability and exposes no transcription
route. [host.stt.example.json](host.stt.example.json) shows a complete example
for an OpenAI-compatible gateway on a local Unix socket. Replace the synthetic
host identities, group and token source before use. The gateway runs separately.

The block requires `"enabled": true`, `"provider": "openai"` and exactly one
transport. Paths and origins are separate. The optional HTTP `path` defaults to
`/v1/audio/transcriptions`. Use a clean absolute path with no URL escapes,
query, fragment or credentials. The origin has no trailing slash.

| Transport | Manifest settings | Front service network policy |
|---|---|---|
| Disabled or Unix | Omit the block or set `unix_socket`, optionally with `socket_group` | `RestrictAddressFamilies=AF_UNIX`, `IPAddressDeny=any` |
| Loopback | Set `endpoint_url` to `http://127.0.0.1:8190`, `http://[::1]:8190` or equivalent HTTPS, with an explicit port. Hostnames are refused. | `AF_UNIX AF_INET AF_INET6`, `IPAddressDeny=any`, `IPAddressAllow=localhost` |
| Remote | Set an HTTPS origin such as `https://speech.example.org`, `allow_remote: true` and `bearer_token_file` | `AF_UNIX AF_INET AF_INET6`, `SocketBindDeny=any` |

**Remote transcription sends audio off the host.** Opting in removes
`IPAddressDeny=any` from the entire front service. Go enforces the HTTPS
destination on the transcription client. It validates every DNS answer before
dialing a numeric address, refuses private and special-purpose networks, and
verifies TLS against the original host. It follows no redirects and uses no
ambient HTTP proxies or cookies. This is an application-level restriction.
There is no custom host egress firewall requirement. The front continues to
listen only on Unix sockets. The remote profile also denies explicit IP binds
through [systemd socket bind restrictions](https://man7.org/linux/man-pages/man5/systemd.resource-control.5.html).
Every broker retains its Unix-only sandbox.

Set `bearer_token_file` to an absolute path on the host. It is optional for
local providers that accept unauthenticated requests. The example local gateway
requires a token. Use a single ordinary file with mode 0400 or 0600, no symlinks
or hardlinks, and parent directories owned by root or the file owner without
group or world write access. The file contains just the Bearer token, at most
8 KiB including an optional final LF. Never put the token in the manifest.
The installer checks the source, and systemd supplies it with
`LoadCredential=speech_to_text_token:<source>`. Generated `front.json` contains
only `bearer_token_credential: "speech_to_text_token"` for authentication.
Direct development configurations may use `bearer_token_file` instead.
Restart the front service after rotating the source. Keep credentials and
groups referenced by retained releases available for rollback.

For Unix transport use a private socket directory and ensure the service can
traverse every parent directory and write to the socket. An optional non-root
`socket_group` becomes a supplementary group. Install and rollback check the
group, credential source and access to the socket before changing services.
An offline gateway is allowed. Existing directories must still be traversable.
Active verification uses `busctl` to check the effective systemd properties,
rejects unit overrides and verifies process group membership. Token loading
requires systemd 247 or newer. The remote profile requires systemd 249 or newer.
Offline security scoring runs when supported by `systemd-analyze`.
Rollback restores the target's transport, including microphone denial and
removal of the credential directive for disabled targets.

The optional `model`, `language` and `prompt` fields are forwarded only when
present. Omit `language` and `prompt` for strict gateways that require automatic
language detection and reject prompts. Prompts are limited to
4,096 UTF-8 bytes and appear in readable release snapshots. Keep secrets
and terminal context out of prompts. The optional `max_bytes` defaults to
8,388,608 (range 1–26,214,400) and `max_duration_seconds` defaults to 300
(range 1–1,200). Duration is a browser recording limit. The front validates
bytes and container signatures. The provider decodes the audio and enforces
its own duration limit. Local gateways may use temporary files during decoding.

The authenticated browser API accepts one raw utterance per
`POST /api/transcriptions` with the usual Origin and CSRF checks. Each request
must include exactly one `X-Persea-Speech-Policy` header matching the transport
shown to the user. The value is `local` for Unix and loopback transports or
`remote` when `allow_remote` is true. A missing, repeated, invalid or stale
value returns `409 speech_policy_changed` before the front admits the clip,
reads audio or contacts the provider. Reload the page and review the current
transport before recording again.

The front allows 75 seconds for upload and 200 seconds for transcription.
The response deadline is 280 seconds from the start of upload. An interrupted
read or a body shorter than its declared length returns
`400 audio_upload_incomplete`. An upload timeout returns
`408 audio_upload_timeout`. In either case the browser can retain the recording
for manual retry. A clean empty upload or malformed declaration returns
`400 invalid_audio_request` and an oversized clip returns `413 audio_too_large`.
The front never forwards an incomplete HTTP upload; container decoding and
media completeness belong to the provider.

On success the response contains only a JSON `text` string. The front keeps
uploads in memory, forwards them only to the configured provider and never
writes transcripts to a terminal.
Only the Dashboard, Terminal and Workspace documents allow microphone use
by their own origin. File preview and API responses keep microphone denial.

### Build toolchain

Use the latest stable Go, Node and npm releases; `go.mod` and `ui/package.json`
declare minimum requirements. Build checks also need tmux, less, clang,
Python 3, and Chromium's system libraries. From a prepared checkout, install the
OS browser libraries with `cd ui && npm ci && npx --no-install playwright install-deps chromium`
(this step may request root). The installer downloads the locked Playwright
Chromium build into its disposable build workspace and runs browser regressions
there as the build user. Node, npm and Chromium are build/test dependencies,
not runtime dependencies of the installed Go service.

The installer refuses any `node`, `npm`, or `go` whose path has a group- or
other-writable ancestor directory, and it checks the resolved target as well as
the symlink. A user who can write to a build tool can substitute a compiler and
get their code into a root-installed release, so the toolchain must be writable
only by root. Package managers that install into a shared, group-writable prefix
(Homebrew under `/home/linuxbrew`, a Conda environment) are rejected by design.

Supply a root-owned toolchain and point the installer at it:

```sh
sudo mkdir -p /opt/persea-toolchain && sudo chown root:root /opt/persea-toolchain
sudo chmod 0755 /opt/persea-toolchain
# extract official go and node release archives here, root-owned
sudo env \
  PERSEA_GO_BIN=/opt/persea-toolchain/go/bin/go \
  PERSEA_NODE_BIN=/opt/persea-toolchain/node/bin/node \
  PERSEA_NPM_BIN=/opt/persea-toolchain/node/bin/npm \
  deploy/install.sh --activate-local
```

`npm` finds `node` through the build PATH the installer constructs, so only these
three variables are needed.

Install from the root of a clean committed standalone checkout. On a fresh or fully
inactive/disabled deployment, omitting `--activate-local` installs the immutable
release and units without enabling or starting them. If any managed unit is
active or enabled, omission is rejected before build/import; upgrades therefore
use `--activate-local` so changed and removed brokers are handled transactionally:

```sh
sudo deploy/install.sh
sudo deploy/install.sh --activate-local
sudo deploy/verify.sh --require-active
```

Active verification checks the configured broker's exact cgroup/core values and
enters its mount namespace to read back the private tmpfs type, owner/mode,
`noswap` option, byte ceiling, and inode ceiling. A release is not accepted from
host-namespace `/run` metadata alone because `TemporaryFileSystem=` is private
to the service mount namespace.

Unified recording broker units also set `GOMEMLIMIT=528MiB`. This is a soft Go
collector policy, not a hard heap or service cap. It was qualified with the
eight-source recording profile, simultaneous retained readers/decoder/capture
owners and dense recovery overlap; the 96 MiB tmpfs and native process/kernel
memory are accounted separately. The cgroup limits remain 850 MiB High and 1 GiB
Max. See the [recording memory worksheet](../internal/broker/recording_memory.md)
for the capacities, measurement method and end-to-end verification requirements.

The front door unit sets `MemoryHigh=768M`, `MemoryMax=1G` and
`GOMEMLIMIT=512MiB`, and the Tailscale sidecar unit sets `MemoryMax=512M`. These
contain a runaway process; they are not a budget for normal use, which stays
far below them. The sidecar has no pressure threshold, because throttling the
network daemon would only add latency.

The installer resolves external Node/npm and Go toolchains from its `PATH`.
For nonstandard locations, pass absolute trusted paths as `PERSEA_NODE_BIN`,
`PERSEA_NPM_BIN`, and `PERSEA_GO_BIN` through the root environment. Candidates
inside the checkout or below group/other-writable directory boundaries are
rejected. These toolchains are trusted build inputs. The installer runs UI
checks/build, Go tests, the clang-backed
race suite, and the fresh build as the configured front UID in a scrubbed,
short, private workspace. Root revokes the build UID's access before importing
individually verified artifacts into a separate root-owned stage.

Releases live under `/opt/persea-terminal/releases`. The
`/opt/persea-terminal/current` path is intentionally an atomic symlink to one
immutable release; systemd units can use one stable path while upgrades and
rollback switch the complete binary/UI/config set atomically. `previous` records
the recoverable prior target. Generated `config/host.json`,
`config/resolved-host.json`, and `config/managed-units` bind every release to the
complete manifest digest. Every payload is covered by `MANIFEST.sha256`.

Upgrades require the release shape shipped with the first public release, 0.1.0:
a host snapshot, resolved host, managed-unit inventory, and checksum manifest.
An installation missing that shape is unsupported and is refused before upgrade.

Rollback restores the target host snapshot, exact unit inventory/bytes,
symlinks, and requested lifecycle. Uninstall removes only the current manifest's
application units and package pointers. Both preserve tmux state, the
front's durable stores (aliases, preferences, favorites, keyboard defaults, snippets, workspaces), and activation evidence:

```sh
sudo deploy/rollback.sh --activate-local
sudo deploy/rollback.sh --to-release releases/<release-id> --activate-local
sudo deploy/uninstall.sh
```

### Release retention

After a successful install (including activation when requested) or rollback,
the installer keeps at most five immutable releases. Set
`--keep-releases <n>` on either command, or `PERSEA_KEEP_RELEASES=<n>`, to choose
another limit of at least two. Flags override the environment. Use
`--no-prune`, `--keep-releases 0`, or `PERSEA_KEEP_RELEASES=0` to disable
deletion. Uninstall preserves all remaining releases.

`current`, `previous`, and every other install-root symlink that resolves to
a release are protected, as are releases whose executable is still used by a
managed unit's MainPID (unchanged brokers can outlive several upgrades).
Unidentifiable running executables also skip pruning. Remaining places go to the newest releases in
`.release-order.json`, an atomic, owner-only ledger outside the immutable
payloads. A release gets its position on the first successful maintenance pass;
reinstalling it or rolling back does not move it to the front. Releases from
earlier installers have no recorded order: their directory modification times
(nanosecond precision, release ID as a deterministic tie breaker) initialize
the ledger once. Later timestamp changes do not change recorded order.

Pruning accepts only immediate release directories named as a 40-digit commit
hash plus a 16-digit host digest, with the installer's exact ownership, modes,
regular-file inventory and public-release shape. It refuses symlinks or
hardlinks inside releases, paths outside the resolved install root, and
filesystem boundary crossings. Any unexpected entry, unfinished stage,
transaction or bridge, invalid ledger, ambiguous pointer, or protected set
larger than the limit skips pruning with a warning. Thus safety can leave more
than the requested count; a pruning failure never fails a successful deployment.

Install, rollback and uninstall serialize through
`/run/persea-terminal-deploy.lock`; the lock is held through verification and
retention, including restoration and exit cleanup. The transaction shell owns
the lock directly. Trusted synchronous steps inherit it. Commands that change
user or run build code use a trusted waiting process that retains the lock but
closes all non-stdio descriptors for its child. Unprivileged build code cannot
unlock the deployment or retain its descriptor in a detached process. Killing
the launcher cannot unlock a build step still in progress: the trusted waiter
holds exclusion until its direct child exits and is reaped. INT, TERM and HUP
delivered to the waiter are forwarded to that child while the waiter keeps
waiting, even if the child ignores cancellation. The child stays in the
transaction's process group, so group cancellation also reaches its descendants;
forwarding targets only the direct child to avoid signalling the waiter again.
SIGKILL of the trusted waiter itself cannot be handled: if the launcher and all
other trusted lock holders have also exited, exclusion ends even while the
wrapped child remains alive. Detached build descendants cannot hold the lock;
the waiter tracks the wrapped command, not processes that outlive that command.
Services started by systemd do not
inherit the lock. A surviving trusted step can keep a later deployment waiting,
with a diagnostic, until it exits. Do not run older deploy tooling concurrently.

Before each removal, pruning opens the candidate without following symlinks,
checks its validated device/inode identity, and rechecks protected pointers.
It renames the candidate relative to opened directory descriptors into a fresh
owner-only `.prune-<random>` quarantine inside `releases/`, then rechecks its
identity. All permission changes and recursive deletion use those descriptors.
Validation records every descendant's type, device, inode, owner, group and mode,
each file's link count, and every directory's entry set. Removal checks the full
entry set when entering a directory and rescans if its mutation witness changes
unexpectedly. Each opened object is compared with its recorded identity and
security metadata before changing permissions, descending or unlinking, even
when the parent witness is unchanged. Only permission and entry changes made
by removal itself are allowed. This keeps ordinary removal linear in directory
width rather than scanning all remaining siblings twice per unlink.
Substituted directories or files and added entries are refused, even
when their ownership and modes match the original release.
The helper checks `/proc/self/mountinfo` immediately before deletion and checks
device and Linux mount IDs on opened descendants; same-filesystem bind mounts
are refused too. A mismatch stops pruning and reports the retained quarantine
for operator inspection. Later runs report and leave recognized quarantines
alone, while still allowing safe pruning of ordinary releases. Inspect any
mounts and retained contents before manually removing a quarantine.

These boundaries defend against concurrent deployment tools, unprivileged build
code releasing or retaining the deployment lock, symlink/hardlink/mount tricks,
and replacement of validated directories. A malicious concurrent root process
outside the deployment tools is out of scope: it can already change any file,
kill trusted processes, or race the final check and unlink. Detected changes
still stop pruning and preserve the remaining quarantine for inspection.

Retention requires Python 3.11 or later and Linux mount metadata; if these are
unavailable it skips deletion with a warning. Durable front stores and
activation evidence are outside the release tree and are never pruned.

### Shared clipboard and rollback

Clipboard text uses the existing snippets file, migrated to version 2. Existing
permanent text remains permanent. New items use a shared default retention,
initially 30 minutes, stored in `clipboard-preferences.json` beside that file.
Repeated exact content renews one item and preserves any longer retention.

Images use a separate owner-only `clipboard-images/` directory beside that file,
with no new host-manifest field. The existing `image_upload_max_bytes` enables
the image API and bounds each image; total storage is limited to 20 images and
64 MiB. Images use the shared retention choices. Existing PCI1 metadata is
normalized on read; renewal or merge writes PCI2. The front's existing state
directory grants cover this directory; no broker or staging permissions widen.
See [the storage contract](../internal/frontdoor/clipboard.md) for exact routes,
formats, and reclamation behavior.

During healthy maintenance, the running front removes expired text and image
data within one maintenance interval, even without a browser. I/O failures
retry, and a faulted store requires restart. Disabling uploads preserves this
cleanup. A package rollback preserves durable stores; it does not downgrade
their schema. Keep the binary, UI, and configuration together when rolling back.

Text over 16 KiB is kept in an owner-only `clipboard-text/` directory beside the
snippets file, limited to 1 GiB in total. While such an item exists, the
snippets file is version 3, which earlier releases refuse: after a rollback
their shared text is unavailable, though nothing is lost. Before you start the
earlier release, delete the large items (their rows show a size) or let them
expire. The front then writes version 2 again, which you can confirm with
`"version":2` in the snippets file. Earlier releases ignore the empty directory.
Release 0.1.113 reads version 3 but refuses more than 64 MiB of large text;
before going back to it, reduce the large items to below that.

### Appearance preferences and rollback

The appearance record in `preferences.json` carries `terminal_position`
(`top-center`, `top-left` or `center`). A record written before the field
existed reads as `top-center` and is not rewritten until the operator saves.
Earlier releases decode the store strictly and do not know the field: after a
rollback across it, their preferences store reports unavailable, terminals use
the default appearance, and Settings cannot save. Before you start the earlier
release, remove `terminal_position` from each record and keep the file's owner
and mode.

The same record carries `agent_commands`, the operator's launch and fork
commands, once they are first saved; a device that already had commands of its
own saves them when it loads. Earlier releases refuse this field in the same
way. Remove `agent_commands` from each record as well before you start one.
The commands are data for the browser: the front never runs them, and a request
that creates a session cannot carry one.

### Favorites and rollback

`dashboard-preferences.json` records each favorite's tmux session name in
`favorite_names`. Earlier releases decode the file strictly and do not know the
field: after a rollback across it, favorites report unavailable. Before you
start the earlier release, remove `favorite_names` from each operator entry and
keep the file's owner and mode.

### Composer drafts on the server

`front.composer_retention_days` keeps Composer drafts and Recent prompts on the
server, so that they appear on every device. It is an integer from 0 to 90. Absent
or 0 means off, and nothing is written: an upgrade never starts storing prompts by
itself.

```json
"composer_retention_days": 30
```

The front stores them in `composer-state.json` beside `preferences.json`, owner-only
and in plain text, at most 8 MiB. No other store may use that path. A text
expires that many days after it was last saved or inserted, also when no browser
is open. Text written before this was turned on stays in the browser that has it.

If the front cannot use the file, for example because its mode is wrong, terminals
work as before and the Composer keeps its text in the browser. The front's log says why.

To turn it off, set 0 or remove the field and install again. The front then deletes
the file when it starts. Turning it on again starts an empty file, and no browser
fills that with what the old one held.

**Rollback.** `deploy/rollback.sh` restores the earlier release with its own front
configuration. A release from before this feature neither reads nor expires
`composer-state.json`, so the file stays as it is; an earlier release with the
smaller store limits (512 KiB / 200 prompts) treats a larger file as unavailable
while keeping browser-local copies intact. If you do not intend to return to
the newer release, remove it, or turn the feature off and install before you roll back:

```sh
sudo rm /var/lib/persea-terminal/composer-state.json
```

**Manual downgrade.** Earlier releases refuse a host manifest or front configuration
with this field. If you install one from the current manifest, remove
`composer_retention_days` from it first, and remove the file as above.

`deploy/uninstall.sh` keeps the front's state directory, and with it this file. Remove
it by hand if the text should go.

### Shared keyboard preferences and rollback

The front stores shared keyboard defaults in `keyboard-v1.json`, alongside
`preferences.json`, with the same owner-only durable-file rules. Generated
front configuration includes `keyboard_preferences_store_path`. An unavailable keyboard store leaves terminal
service running: its GET reports `available:false`, and mutations return 503.
The store does not change the appearance preference schema. Roll back using
the target release's configuration and binary together.

`GET/PUT /api/keyboard-preferences` uses the operator identity, Origin/CSRF,
no-store, ETag and If-Match contracts of `/api/preferences`. The complete value
is `{version:1, layout:{bar:string[], favorites:string[]}, prefixes:object}`;
GET, successful PUT and 412 include `revision`, `stored`, and `available`.
The record is replaced atomically on a matching revision. Lists are ordered,
unique, and bounded to 100 entries each; prefixes are bounded to 20. There is
no relation requiring the bar to be a subset of favorites. The request limit
is 32 KiB and the store limit is 1 MiB.

Keys are canonical `key:<encodeURIComponent(key)>:<mask>` IDs, with masks
0 through 7 and keys from navigation, F1–F12, or one ASCII printable character.
Sequences are `sequence:<encodeURIComponent(prefix name)>:<key ID>`.
Both the bar and favorites additionally permit `modifier:ctrl`, `modifier:alt`, and
`modifier:shift`; prefix values must be key IDs. Validation records structural
intent, independently of whether the browser can encode a chord. Missing
sequence prefixes do not invalidate saved settings. Prefix names follow
`[A-Za-z][A-Za-z0-9 _-]{0,31}`, excluding `constructor`, `prototype`, and
`__proto__`; case-fold duplicate names are refused like other duplicate JSON
keys. Legacy convenience IDs are not accepted by this new endpoint: clients
normalize `tmux:n`, `tmux:p`, `tmux:o`, `screen:n`, and `screen:p` into canonical
sequences before writing. Device overrides belong to browser storage and are
not uploaded automatically by the server.

## Isolated Tailscale Service identity

“Separate tagged host” means a separate Tailscale node identity, not necessarily
a second physical machine. The production host runs a second root-owned
`tailscaled` in userspace-networking mode:

```text
remote tailnet client -> manifest tailscale.service:80 or :443
  -> persea-terminal-tailscaled.service
  -> unix:/run/persea-terminal/front.sock
  -> Persea Terminal
```

The Tailscale Serve adapter omits `X-Forwarded-Proto` for plaintext
port 80 and emits `https` for TLS. Persea Terminal accepts the absent header
only as a GET/HEAD redirect signal after the trusted-peer and exact-host checks.
Application requests require exactly one `https` value; explicit `http` and
malformed values are denied. The hermetic loopback adapter instead requires
exactly one `http` value.

The protected main-node identity retains its existing routes, Tailscale SSH, and
`/run/tailscale/tailscaled.sock`. The sidecar unit orders itself
`After=persea-terminal-front.service network-online.target tailscaled.service`
so the host daemon settles before the sidecar starts at boot. Every sidecar command uses
`/run/persea-terminal-tailscale/tailscaled.sock` explicitly; preservation
readbacks use the main socket explicitly. The sidecar's state and runtime roots
are private root-owned directories. Tailscale's LocalAPI socket mode is not the
confidentiality boundary; the non-traversable runtime parent is verified as
that boundary.

### Tailscale compatibility policy

The deploy scripts do not pin Tailscale to an exact version or commit. The
host package auto-updates, and the sidecar unit executes the system
`/usr/sbin/tailscaled`, so an exact pin can only block deploys after an
upgrade; it can never protect the running sidecar. Two mechanisms replace it:

1. **Version floor** (`PERSEA_TS_MIN_VERSION` in `deploy/lib.sh`): the
   Tailscale release the ingress slice was validated against. The CLI and the
   daemon each report their version; MAJOR.MINOR.PATCH is compared numerically
   and anything below the floor is refused with the floor named. Newer patch,
   minor, and major releases pass this check. Pre-release suffixes
   (`1.103.5-dev...`) are reduced to their core version; an unparseable version
   is refused.
2. **Capability probe** (`PERSEA_TS_REQUIRED_CAPABILITIES` in
   `deploy/lib.sh`): every `tailscaled` flag the sidecar unit's `ExecStart`
   uses, and every `tailscale` subcommand and option the deploy scripts
   invoke, is checked against the installed binary's offline `--help` output.
   A missing entry is refused with the exact help path and token named, for
   example `tailscale serve --help lacks required flag --service`. The probe
   never contacts a daemon: every `--help` form exits before opening a socket,
   and the CLI help is still requested through the explicit main-socket
   wrapper so no default-socket invocation exists.

The two checks are the only Tailscale gates. A commit hash is not a
compatibility signal and is not checked. Adding a new `tailscale` option or
`tailscaled` flag to any deploy script means adding its entry to the
capability table; the hermetic suite fakes a binary whose help lacks one
entry and expects the refusal to name it.

The running sidecar is covered separately: verification compares the sidecar
MainPID's executable inode with the on-disk daemon, so a package upgrade that
replaced the binary under a running sidecar is refused until the unit is
restarted.

Activation and deactivation record the versions they validated, without
gating on them, as `tailscale-version.json` in their evidence directory under
`/var/lib/persea-terminal-deployments/<stamp>/`: the floor, the CLI and
daemon `version` and `long version`, and the capability table that was
probed. An incident can therefore show which Tailscale a release was
activated against.

Install, verify, and interactively enroll the sidecar after the application
release is active:

```sh
sudo deploy/install-tailscale-sidecar.sh
sudo deploy/verify.sh --require-sidecar
sudo deploy/login-tailscale-sidecar.sh
```

The login requests exactly the manifest's sidecar hostname and sole tag. It
accepts no auth-key argument and never uses `--reset`. A tailnet administrator
must own the tag, authorize it to advertise the manifest Service, approve the
Service (or configure a narrow auto-approver), and grant intended users TCP 80
and 443.
For the fully synthetic example manifest, an equivalent policy fragment is:

```json
{
  "tagOwners": {"tag:terminal-service": ["autogroup:admin"]},
  "autoApprovers": {"services": {"svc:terminal": ["tag:terminal-service"]}},
  "grants": [{"src": ["autogroup:member"], "dst": ["svc:terminal"], "ip": ["tcp:80", "tcp:443"]}]
}
```

Policy edits and Service approval remain administrator actions outside these
scripts. Remote activation is a separate guarded mutation:

```sh
sudo deploy/activate-service.sh
sudo deploy/deactivate-service.sh
sudo deploy/uninstall-tailscale-sidecar.sh
sudo deploy/uninstall-tailscale-sidecar.sh --purge-state
```

Activation requires the exact tag, non-protected sidecar identity, Service FQDN,
active runtime/socket readback, and positive/peer-mismatch/positive AF_UNIX
probes. It configures only the manifest Service, then boundedly requires
advertisement, approval, DNS, exact HTTPS plus HTTP-redirect Serve config, and
Funnel-free readback.
Failure drains and clears only that Service while proving main-node and
non-target Service preservation. `--purge-state` is an explicit irreversible
request accepted only after the Service is clear and the daemon is stopped.

## Verification

Run the configuration, deployment lifecycle, and offline systemd checks:

```sh
python3 deploy/tests/host-config-test.py

deploy/tests/hermetic-deploy-test.sh
deploy/tests/systemd-unit-test.sh
```

Packaging verification alone proves packaging, not reachability. A remotely
reachable claim additionally requires sidecar login, tailnet authorization,
exact live Serve readback, and browser acceptance from another tailnet node.
