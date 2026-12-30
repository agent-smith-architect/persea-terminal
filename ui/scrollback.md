# Scrollback controls

The dashboard's Default scrollback selector chooses how many rows the browser retains
above the live screen. Its choices are screen only, 500, 1,000, 2,000, 5,000,
7,500 and 10,000 rows. The unified terminal defaults to 1,000 rows. Legacy attachment routes retain their existing
default and history protocol.

## Importing an existing tmux session

Before the first unified attachment, the adoption request carries an optional
integer `history_rows`. Both HTTP and broker protocol boundaries reject values
outside 0..10,000; omission defaults to 10,000. The broker independently checks
the bound before performing any effects. Zero captures no history. When a
full-screen program is active, its visible alternate display is retained and the
hidden normal display is fitted to the current geometry. After a resize, the
normal screen shown on exit can differ in cells tmux hides from capture.

The chosen depth reaches the existing atomic capture composite. Its witness
checks, output boundary, capture byte cap, cursor and terminal-mode restoration,
and reconstructed journal provenance are unchanged. An oversized bootstrap still
trims the oldest history rows first, then blanks hidden normal rows if needed;
the visible alternate display is never trimmed. The
import can only read history tmux still has. See
[terminal reconstruction](../docs/terminal-reconstruction.md) for the two-screen
capture contract and its limits.
It does not set tmux's history limit, resize its window, or send terminal input.
Dashboard, session-switch and workspace adoption paths always request the full
bounded 10,000-row import. The device preference only controls browser retention:
the first device to open a session must not reduce the shared history available
to other devices. The optional API field remains an explicit server-import limit
for non-UI callers, independent of the browser default.

Adoption remains idempotent: an already active journal is not replaced or
recaptured when it is opened again. Output excluded by an earlier import cannot
be recovered by changing browser retention. Journal rotation and the bootstrap
byte limit can also limit how much older output remains available.

## Changing an open terminal

Quick actions contains the same Scrollback selector. It updates the existing
xterm buffer immediately while preserving the current viewport anchor where
possible. Reducing the value discards older browser rows; increasing it makes
room for more output without introducing a second renderer or text model.
The single-terminal URL follows the live selection, so a document reload keeps
the selected depth. A saved terminal override takes priority over a link's depth;
otherwise an explicit link depth applies to that opening, with the device default
used when no depth is supplied. An untouched device defaults to 1,000 rows.
Font-layout callbacks also check their admission and replay state before
restoring a saved viewport anchor. A callback started before a fresh transcript
arrives cannot scroll that transcript back to the old position.

Reload available history reconnects the current pane through its existing
source-bound remint and admission path. The unchanged journal is replayed into
the selected buffer size, recovering older recorded rows that a smaller browser
buffer had dropped. The controller refuses this action during a session switch,
geometry refit, reconnect, or disposal. The page also requires a committed,
non-replaying terminal outside selection mode. Normal input gating, leases and
generation checks continue to apply. Reload never changes tmux's geometry or
requests the legacy `HISTORY_REQUEST` protocol.

## Fast history replay

Cold opens and history reloads use two broker- and client-side optimizations
without changing replay authority or losing fidelity:

- **Compacted history checkpoints:** active unified sessions periodically build
  a drift-checked, two-phase compacted VT checkpoint of the retained scrollback
  and live screen. Cold opens trim the checkpoint to the client's scrollback
  limit and stream only the compacted checkpoint plus the short tail since that
  checkpoint, rather than replaying megabytes of raw intermediate output (such
  as progress bars or noisy builds). If a checkpoint is unavailable or stale,
  admission falls back cleanly to the normal bounded journal stream.
- **Coalesced backlog replay and adaptive flow control:** the browser coalesces
  initial backlog replay chunks into bounded xterm writes and defers native
  scroll synchronization until `MODE` arrives, while the front-door flow window
  adapts smoothly between 128 KiB and 192 KiB on fast ACKs and snaps back to
  128 KiB on slow links.

## Full-height normal-screen scrollback fill

When a normal-screen tmux session has fewer rows than the browser viewport (for
example, a short grid opened on a tall phone or large desktop window), the
unified terminal fills the taller viewport above the pinned live grid with
retained normal-screen scrollback automatically — without resizing tmux or
changing `terminal.rows`.

- **Single buffer authority:** xterm stays pinned at the live screen
  (`ydisp === baseY`, height `committedRows`), while a virtualized history
  backdrop projects only the visible slice of `terminal.buffer.normal` rows
  immediately above it. No second VT parser or separate text store is created.
- **Seamless scroll and selection:** Native scrolling flows continuously across
  the history/live boundary and preserves reading anchors as older rows evict.
  Desktop drag selection, double/triple-click selection, 4-quadrant `Shift+Click`
  selection extension, `Ctrl+Shift+C`, and rich-text HTML copy span both history
  and live rows without transmitting mouse-reporting sequences to live programs
  when clicking history rows. Copying, switching focus (`DECSET 1004` focus
  in/out), mouse tracking reports, and automated terminal query replies never
  yank a scrolled-up viewport back to the bottom; genuine keyboard input still
  snaps back to the live prompt. Mobile touch scroll and long-press **Select**
  entry cover history rows and preserve the exact visible scroll offset both
  when entering and when exiting frozen selection mode.
- **Alternate-screen isolation:** Full-screen alternate-screen applications
  never display normal-screen scrollback above them; the backdrop is hidden and
  the viewport stays strictly boxed at the committed `cols × rows` geometry.

## Preference scope

The dashboard sets this browser's default in `localStorage` under
`persea-terminal.scrollback.v1`. Changing Quick actions > Scrollback saves an
override for this terminal on this device under
`persea-terminal.scrollback.sessions.v1`; it does not change the device default.
Ordinary sessions key the override by logical realm, server, and session name so
the choice survives host reboots and tmux server restarts, and follows in-place
renames (both via Persea's **Session info** and external `tmux rename-session`).
Quick shells remain keyed by their ephemeral incarnation.
The bounded store keeps the latest 128 terminal choices and contains no session
capability or terminal content. Existing explicitly saved device defaults remain.

Choose Device default in the terminal selector to remove its override and apply
the current device default. Dashboard opens, Recent, switching and workspace
panes resolve the same setting. Defaults apply when a terminal is opened; changes
in another tab never shrink a terminal already open. Dashboard links follow
storage changes. If browser storage is unavailable, the current page still
applies its selection and explains that it was not saved.

## Verification

`npm run test:scrollback-controls-browser` checks launch depth, live shrink and
growth, source-bound replay, document reload, phone/landscape/desktop layouts,
console cleanliness, and the
absence of terminal input, resizing and legacy history requests in Chromium and
WebKit. The dashboard cohesion gate checks persistence, all Open links and the
adoption payload. Broker tests generate numbered history in a private tmux server
and check actual imported rows plus unchanged geometry and tmux options. HTTP and
wire tests cover zero, larger values and invalid input.
