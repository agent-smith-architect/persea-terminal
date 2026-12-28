# <img src="ui/icon-512.png" alt="" width="32" height="32"> Persea Terminal

**Your tmux sessions, in a browser on your tailnet.**

Run Persea Terminal on your Linux devbox and reach your shells, editors, builds,
and coding agents from a laptop, tablet, or phone. Your work stays on the devbox
when you close the browser or lose your connection.

<img src="docs/images/workspace-desktop.png" alt="A three-pane workspace with compact desktop header chrome, left-hand Edit control, workspace switcher, drag-to-dock pane grips, per-pane maximize icons, and unlocked dividers showing a Go test run, live HTTP logs, and a coding-agent review side by side" width="100%">

- **Keep sessions together.** Arrange up to six terminals in saved or instant scratch multi-pane [workspaces](ui/workspaces.md): switch directly from a stable, reorderable top workspace tab strip with miniature layout glyphs and `+N` overflow, reopen directly on Dashboard clicks or same-tab reloads (while keeping cold URLs and unadopted sessions gated), split straight out of any desktop terminal with zero reconnect and save with one click, drag panes into 5-zone splits or swaps, resize unlocked desktop dividers with per-device weights and Undo, maximize any pane right from its header (revealing contextual pane capsules), edit layouts in a non-refitting floating overlay, flip between saved workspaces instantaneously via a lease-safe Cool Pool with `persea-resume.` delta catch-up, or open an in-pane **Reader Split** to read scrollback alongside live output with no extra connection.
- **Never disturb your tmux workflow.** Native tmux clients can stay attached. Opening a browser, dragging dividers, docking panes, or toggling Reader Split never resizes tmux (opt-in **Fit width** chips let you refit only when you ask); shorter grids fill tall viewports with retained normal-screen scrollback, copying stays scroll-stable across focus and protocol events and writes portable monospace rich HTML and plain text, and `Shift+Click` selection spans history and live rows.
- **Pick up where you left off.** Reconnect restores retained output over compressed incremental catch-up and recovers automatically from session-broker restarts; uncertain input is never replayed.
- **Dictate drafts in Composer and Notes.** Optional [speech-to-text dictation](ui/dictation.md) uses a local service on your devbox. Remote transcription requires operator opt-in and your confirmation before recording.
- **Share text, images, and files across devices.** A built-in [shared clipboard](ui/clipboard.md) supports direct device paste, expiring text and image clips, OSC 52 copies, and temporary composer file/document/image staging (`⊕` picker, `Cmd/Ctrl+V`, or drag and drop) with TTL hints.
- **Work smoothly from a phone or laptop.** A touch-ready text composer, customizable [terminal key bar](ui/KEYBOARD_CONTROLS.md), eight dark and light themes, an output-sorted `Sessions | Workspaces` switcher with inline ANSI previews and instant split buttons, handle-free new-tab links with safe read-only `observe` mirrors, and `Alt+Shift+F6` keyboard pane navigation keep everyday work fast.
- **Coordinate with coding agents safely.** A built-in [Agent API and CLI](docs/agent-api.md) (`persea-terminal agent`) lets coding agents inspect workflows and sessions, read snapshots, wait for prompts, and send guarded input inside your existing security boundary — with human-wins takeover and browser-only protection locks, and no extra daemon or MCP server.

<table>
  <tr>
    <td width="62%"><img src="docs/images/dashboard-desktop.png" alt="The dashboard listing tmux sessions for two Unix users, alice and build, sorted by latest output with favorites, aliases, roles, a Protected badge, ANSI output previews, and Open links"></td>
    <td width="38%"><img src="docs/images/terminal-phone.png" alt="A tmux session on a phone filling the screen with retained scrollback above the text composer, a staged trace.log file chip, and touch controls"></td>
  </tr>
  <tr>
    <td align="center">Multi-user dashboard with output sorting, ANSI previews, and protection locks</td>
    <td align="center">Phone view with full-height scrollback fill and file staging</td>
  </tr>
</table>

<details>
<summary>More views: Light theme &amp; inline previews, Workspaces, and shared Clipboard</summary>
<br>
<p align="center">
  <img src="docs/images/switcher-light-desktop.png" alt="A terminal in the Rosé Pine Dawn light theme with the Sessions and Workspaces switcher open, sorted by latest output, showing one-click Split right and Split below buttons and an inline ANSI preview expanded for Service logs" width="100%"><br>
  <em>Rosé Pine Dawn light theme with the output-sorted Sessions | Workspaces switcher, one-click split promotion, and inline ANSI preview</em>
</p>
<table>
  <tr>
    <td width="50%"><img src="docs/images/workspaces-dashboard.png" alt="The Workspaces tab showing saved multi-pane workspaces with descriptions, tags, Edit disclosures, and the checkbox-only multi-session builder with starter layout preview"></td>
    <td width="50%"><img src="docs/images/clipboard-desktop.png" alt="The shared Clipboard dialog over a live terminal, showing direct device paste and shared image and text items with countdowns"></td>
  </tr>
  <tr>
    <td align="center">Saved workspaces, inline editing, and checkbox builder</td>
    <td align="center">Shared cross-device text and image clipboard</td>
  </tr>
</table>
</details>

## How it works

```mermaid
flowchart LR
    subgraph tailnet["Your private tailnet · devices and devbox"]
        subgraph devices["Your devices"]
            laptop["Laptop browser"]
            tablet["Tablet browser"]
            phone["Phone browser"]
        end

        subgraph devbox["Linux devbox · no TCP listener"]
            sidecar["Tailscale Service sidecar"]
            front["Persea Terminal front door"]
            sidecar <-->|AF_UNIX, SO_PEERCRED| front

            subgraph alice["Unix user: alice"]
                brokerA["Realm broker"]
                tmuxA["tmux sessions"]
                brokerA <-->|tmux control mode, journal| tmuxA
            end

            subgraph build["Unix user: build"]
                brokerB["Realm broker"]
                tmuxB["tmux sessions"]
                brokerB <-->|tmux control mode, journal| tmuxB
            end

            front <-->|AF_UNIX| brokerA
            front <-->|AF_UNIX| brokerB
        end

        devices <-->|HTTPS, tailnet policy| sidecar
    end
```

Connect your devices to Tailscale and open the terminal's Service URL.
[Tailnet access rules](https://tailscale.com/kb/1552/tailscale-services) determine
which devices can reach it; Persea Terminal also verifies the configured Tailscale
login. The deployment runs a dedicated `tailscaled` Service sidecar on the devbox
and forwards requests to the front door over a local Unix socket (`SO_PEERCRED`),
with no TCP listener. Each configured Linux user account (called a *realm*) runs
its own isolated broker under that user's Unix UID and communicates with explicitly
configured tmux servers over tmux control mode (`-C`) and a typed per-session journal.

**Access is private and single-operator:** one configured person can access all
configured realms. Only explicitly configured tmux servers are available. See the
[security model](SECURITY.md), the [deployment guide](deploy/README.md), and
[terminal reconstruction](docs/terminal-reconstruction.md) for isolation,
lifecycle, and capture details.

## Get started

### Requirements

- **Server:** Linux and tmux (tmux 3.4+ supported; tmux 3.7+/3.8 with upstream
  `send-keys` read-only fix recommended for DEC Mode 2026 synchronized output
  with inline TUI agents). Production installation also uses systemd, Tailscale,
  and administrator access.
- **Build from source:** Go, Node.js, and npm at the versions specified in
  [go.mod](go.mod), [ui/.nvmrc](ui/.nvmrc), and [ui/package.json](ui/package.json);
  Bash, Python 3, and standard GNU utilities.
- **Client:** a modern browser; Tailscale access for remote use. Node.js and npm
  are not needed to run the installed service.

### Quick Start

On your devbox, follow the [deployment guide](deploy/README.md), or ask a coding
agent to work through it with you:

1. **Choose what to expose.** Configure the Unix users, their tmux servers, and
   your Tailscale login in `/etc/persea-terminal/host.json`, using
   [host.example.json](deploy/host.example.json) as a starting point.
2. **Build and install.** Prepare the required toolchain, then run the installer.
   It installs the web service and a broker running as each configured Unix user.
3. **Set up private access.** Enroll the service's dedicated Tailscale identity;
   approve its Service and restrict access to the intended users and devices
   through your tailnet policy. Persea Terminal also checks your configured login.
4. **Open your terminals.** Visit the Service's HTTPS URL from an allowed device.
   In the dashboard, choose a configured Unix user and open an existing tmux
   session, create a new one, or open a saved workspace.

Keep your host manifest and credentials outside the repository.

Each configured Unix user needs a running tmux server at the configured socket.
Start it on the host as that user, or arrange for that user's service to restore
it at boot. Persea Terminal waits for tmux and never starts a server itself: a
server started by the broker would inherit its restricted filesystem, lack of
network access, and lifetime, so restarting the broker would end its shells.
"New session" is available only while the configured tmux server is running.

### Try it locally

Clone or download this repository to your Linux devbox, then run from the
repository directory:

```sh
scripts/local-start.sh
```

The launcher installs dependencies, builds the application, and prints a local
`URL=` to open. It creates an isolated tmux session for the demo. Use the printed
`STOP_COMMAND=` when finished; `TMUX_ATTACH=` lets you return to that session.
This demo is local to the devbox; follow Quick Start above for other devices.

## Documentation

- **User interface:** [Dashboard and session discovery](ui/dashboard.md) · [Workspaces](ui/workspaces.md) · [Shared clipboard](ui/clipboard.md) · [Scrollback](ui/scrollback.md) · [Keyboard controls](ui/KEYBOARD_CONTROLS.md)
- **Automation and agents:** [Agent API and CLI](docs/agent-api.md)
- **Operations and security:** [Deployment guide](deploy/README.md) · [Security model](SECURITY.md)
- **Internals and protocols:** [Terminal reconstruction](docs/terminal-reconstruction.md) · [Attachment wire protocol](internal/attachmentwire/README.md) · [Clipboard storage and API](internal/frontdoor/clipboard.md)

## Help and contributing

Bug reports and contributions are welcome. Include steps to reproduce and your
browser and operating system; remove terminal content and private network details
before sharing logs.

- [Contributing and tests](CONTRIBUTING.md) · [Agent instructions](AGENTS.md)
- [Dependency updates and the xterm patch](ui/DEPENDENCIES.md)
- [Changelog](CHANGELOG.md) · [Releases](RELEASING.md)
- [Security and vulnerability reporting](SECURITY.md)

## License

[MIT](LICENSE).
