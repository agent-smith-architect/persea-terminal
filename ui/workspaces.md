# Workspaces

Workspaces group up to six tmux sessions into a single desktop browser tab using
nested row and column splits. Saved workspaces persist on the front door and are
available across an operator's desktop browsers.

![A three-pane workspace showing a Go test run, live HTTP logs, and a coding-agent review side by side](../docs/images/workspace-desktop.png)

## Saved model and storage

A saved workspace stores its display name, optional `description` and `tags`,
and a recursive split tree whose leaves name sessions by selector (`realm`,
`server`, `name`), an optional `alias_hint`, an optional `role`, and an
`on_missing` policy (`offer`, `create`, or `skip`). It never stores capability
handles, tmux session IDs, incarnation keys, or terminal geometry. Description,
tags, and pane roles also let the built-in [Agent API and CLI](../docs/agent-api.md)
locate workflows and sessions by purpose.

- **Store path:** `/var/lib/persea-terminal/workspaces.json` (rendered as
  `workspace_store_path` alongside the front's other owner-only `0700` stores).
- **Bounds:** up to 64 saved workspaces per operator, 1 to 6 panes per
  workspace, 2 to 4 children per split, maximum split depth 3, unique leaves per
  workspace, and 256 KiB total store size.
- **Validation and concurrency:** malformed trees or over-cap writes fail closed
  as a whole. Updates and deletions use ETag / `If-Match` revision checks; a
  `409` conflict preserves the operator's draft with reload/retry choices.

## Creating and managing workspaces

![The dashboard Workspaces tab showing saved miniature layout diagrams and the multi-session builder](../docs/images/workspaces-dashboard.png)

Each saved workspace card on the dashboard **Workspaces** tab renders a
miniature layout diagram, its pane count, and passive availability exceptions
derived from the already-loaded session inventory (without extra polling).

- **Multi-session builder (desktop):** choose a name, check 1 to 6 sessions
  directly from the unified checkbox list (ordered by latest output first and
  showing aliases alongside tmux names), choose a starter layout preset once
  two or more sessions are selected (such as **Main + stack**, **Side by side**,
  or grid arrangements), and preview the labeled layout diagram before saving.
  After creation, an inline **Open** link opens the new workspace directly.
- **Inline editing (`Edit` / `Manage`):** on desktop, opening **Edit** on any
  saved workspace card lets you rename the workspace, check or uncheck member
  sessions directly from the output-sorted session list (including offline saved
  members marked `offline`), apply starter layout presets with a live labeled
  miniature diagram preview, and update description or tags — all saved together
  in a single **Save changes** request (with a dirty-aware **Reset** button).
  Duplicate and Delete stay alongside the editor; deletion requires confirming
  the workspace name and removes only the saved layout — it never closes any
  tmux session.
- **Draft resilience:** in-progress workspace drafts survive background,
  foreground, and manual inventory refreshes as well as `409` and `507` errors.

## Runtime behavior and invariants

Opening a saved workspace navigates to `/workspace?engine=unified-dev#name=<name>`.
Clicking a saved workspace directly from the **Dashboard** or reloading an already-open
saved workspace in the same visible tab opens its panes directly without stopping at the
landing card — while still never auto-adopting unadopted sessions (an unadopted pane
shows an explicit in-pane **Enable session** button). Opening a bare/shared workspace URL
in a new tab, editing the URL hash directly, reloading a `#scratch=<id>` tab, or using
browser Back/Forward renders the landing card first and never auto-attaches until a
trusted **Open workspace** click.

- **Seamless desktop `/terminal` → scratch promotion (`#scratch=<id>`):** on
  desktop, opening a single terminal's Session Switcher shows **Split right**
  (`◫`) and **Split below** (`⬓`) buttons beside eligible sessions. Clicking
  either verifies the live attachment identity against fresh inventory and
  promotes directly into `/workspace?engine=unified-dev#scratch=<id>`,
  reparenting the active terminal into pane 1 with **zero WebSocket reconnect**,
  zero tmux resize, and single `pagehide`/`pageshow` lifecycle ownership while
  attaching the split session concurrently. Scratch workspaces live only in the
  current tab's `sessionStorage` (`persea-workspace-scratch-v1:<id>`) with zero
  server writes until you click **Save as workspace**, which commits the layout
  via a single `POST /api/workspaces`, removes the tab scratch entry, and
  switches the URL to `#name=<name>` without reconnecting or resizing any pane.
  Reloading or navigating back to `#scratch=<id>` renders an honest landing card
  (**Reopen**, **Save as workspace**, **Discard**) that never auto-attaches;
  in-place session switches inside a scratch workspace reconcile immediately so
  reload and **Save as workspace** record the live sessions. From any saved
  workspace, the Workspace Switcher also offers **+ New scratch** to branch a
  temporary scratch workspace from the active pane with zero reconnect.

- **Presentation-only layout:** split weights are CSS flex proportions only.
  Dragging a divider, nudging a split, docking panes, toggling Reader Split,
  maximizing a pane, or resizing the browser window never emits `RESIZE_REQUEST`
  or `/api/session-refits` to tmux. Each cell refits only its own font
  presentation (coalesced to one animation frame during drags). When a narrow
  workspace cell clips horizontally at the 9 px font floor, an opt-in
  dismissible **Fit width** chip offers an explicit width refit without ever
  resizing automatically.
- **Direct 5-zone docking, tabbed slot placements & unlocked desktop dividers:**
  on fine-pointer desktops, split dividers are unlocked during normal operation
  and persist per-device sizing overrides quietly in `localStorage` without
  writing to the server (clearable anytime via **Reset sizes** inside **Edit
  workspace**). Drag any pane from its cell drag grip (`⋮⋮`) or header pane pill
  onto another cell's **Left**, **Right**, **Top**, or **Bottom** zone to split
  live with zero reconnects, or onto its **Center** zone to combine both panes'
  sessions as horizontal tabs in one placement (**Swap** stays on `S`,
  `Shift`+Arrow, and the slot tab menu). Illegal depth- or arity-exceeding drop
  zones are excluded automatically, and `Escape` cancels an active drag. Inside
  a workspace pane's Session Switcher, each eligible session offers **Open as
  tab here**, **Split right** (`◫`), and **Split below** (`⬓`) buttons.
  - **Device-local tab stacks (`persea-ws-stacks-v1`):** extra tabs stacked in a
    pane are stored per device in `localStorage` (or `sessionStorage` under
    `persea-ws-stacks-scratch-v1` for scratch workspaces, migrating automatically
    on **Save as workspace**) without changing `workspaces.json`. A single-tab
    pane hides the tab strip completely so 1-tab workspaces have zero extra
    chrome. On desktop browsers (fine pointer), flipping between a pane's own
    tabs reuses the shared Warm → Cool pane pool with zero reconnects, zero tmux
    resizes, and zero server writes, and never triggers the **Switched** /
    **Save switch** banner (coarse-pointer tablets reconnect cleanly on flip
    without holding background sockets; switching to an unrelated session via
    Session Switcher still shows **Switched**).
    Reloading attaches only each slot's active tab, leaving inactive tabs cold
    until selected. Up to 12 total sessions may be open across a workspace's
    slots (each unique across the workspace). Clicking `×` on a tab removes only
    the tab and never closes tmux; removing a slot's saved anchor leaf promotes
    the next tab to anchor and autosaves cleanly. Narrow panes collapse overflow
    tabs into `+N ▾` with an urgent agent dot and accessible `menuitemradio`
    popover, **Next waiting** activates hidden stacked tabs directly, in-place
    tmux session renames rewrite stored and live stacks automatically, and phone
    workspace cards list stacked members as read-only links with zero terminal
    transports.
- **One live working tree with automatic persistence, Undo & bounded tombstones:**
  live docking, keyboard swaps, switcher splits, Dashboard **+ Add pane**, and
  **Edit workspace** operate on one live working tree and automatically save
  structural edits on saved workspaces (250 ms coalesced single-flight PUTs
  with `keepalive: true` and the standard 10 s request deadline, preserving
  server divider proportions on surviving splits so device-local divider sizes
  never leak). **Undo** stays available in the header after a save acknowledges
  and saves the restored layout back automatically; adopting a remote layout
  clears Undo history so Undo can never overwrite another device's edits.
  Tab-scoped `sessionStorage` unload recovery protects edits still queued behind
  an in-flight save across immediate reloads using the existing 409 conflict
  rules. Removed panes are parked in bounded hidden tombstones (strictly
  enforcing `visible + connecting + parked <= 6`) so accidental removal
  followed by **Undo** resurrects the exact live socket with zero reconnect;
  switching workspaces, closing Edit, or hitting the 6-pane budget retires
  tombstones cleanly.
- **In-pane Reader Split (same-session dual-view):** toggle **Reader split**
  from **Quick actions** or press `Alt+Shift+F6` then `R` to open a read-only,
  independently scrollable full-buffer (`0 .. length - 1`) view beside or above
  the live terminal without opening a second WebSocket, acquiring another lease,
  or resizing tmux. Scroll back to inspect history while live output continues
  at the tail (or press **Live** to follow), read normal-buffer history even
  while an alternate-screen program is active, resize or flip **Top** / **Side**
  orientation, select text by mouse, double/triple-click (including wrapped
  words), `Shift+Click`, or keyboard (`Shift+Arrow`/`PageUp`/`PageDown`/`Home`/`End`,
  `Cmd`/`Ctrl+A`), and copy plain + styled rich HTML (`Cmd`/`Ctrl+C` or **Copy**,
  with ANSI SGR 8 concealed text masked).
- **Maximize and Restore grid:** on multi-pane desktops, every pane header
  carries a trailing expand/compress icon button (hidden on single-pane layouts,
  in Edit mode, and on coarse touch pointers). Clicking it on any pane focuses
  and maximizes that pane in one step in CSS while keeping sibling panes
  attached in the background (no disconnect, reconnect, or tmux resize);
  double-clicking a header pane pill toggles maximize as well. While a pane is
  maximized, the top bar reveals a contextual **Restore grid** button (coarse
  touch tablets keep the top-bar **Maximize** / **Restore grid** button at
  `>= 44px`). Click the pane icon again, click **Restore grid**, press
  `Alt+Shift+F6` then `Z`, or select another pane in the header picker to exit
  maximize cleanly.
- **Header chrome, workspace tabs, and contextual pane capsules:** the compact
  desktop workspace header (`36px`, with `32px` pane headers; `@media (pointer: coarse)`
  expands targets to `>= 44px`) leads with a stable **workspace tab strip** that
  displays as many saved workspaces as fit cleanly in stable order (alphabetical by
  default, or customizable per browser via `↑`/`↓` reorder controls and **Reset order**
  in the switcher popover, persisted in `localStorage`). Each workspace tab carries a
  miniature layout glyph and highlights the active workspace in-place with an accent
  bottom indicator so workspaces are visually distinct from terminal sessions; hidden
  workspaces fold into a `+N ▾` switcher trigger beside **Edit** (`✎ Edit`, or
  **Save as workspace** on scratch workspaces). On unzoomed desktops, panes already
  appear directly below with their own headers (including an in-header **Switched**
  badge when switched in place), so the top-bar pane capsule strip stays hidden until
  needed: maximizing a pane collapses inactive workspace tabs and reveals rounded pane
  capsules (`1`–`6` with live status dots) inline beside **Restore grid**, coarse touch
  tablets keep pane capsules inline, and `Alt+Shift+F6` opens a transient quick-picker
  overlay for keyboard pane switching, docking, or zoom. A designated-pane focus veto
  ensures background reconnects in sibling panes never steal keyboard focus from the
  active pane.
- **Instant in-place workspace switching & Warm → Cool Pool:** clicking the workspace
  switcher trigger (or pressing `Alt+Shift+F6` then `W`) opens a searchable
  list of saved workspaces with miniature layout diagrams and real links
  (right-click or `Cmd`/`Ctrl`-click opens in a new tab). Selecting another
  saved workspace commits the destination layout, URL, title, and keyboard focus
  synchronously while reconciling workspace metadata quietly in the background:
  overlapping panes reuse their exact live sockets with zero reconnect or tmux
  resize (including sessions switched in place earlier), and departing healthy
  desktop saved-workspace panes park **Warm** (detached DOM via `setPresented(false)`
  with live WebSockets, xterm writes, and Web Worker liveness kept alive up to
  12 warm panes / 5 minutes idle) so quick workspace peeks return at 0 ms with
  zero reconnects, live output already rendered, and immediate typing. On idle
  expiry, warm-cap LRU overflow, or a transient disconnect while parked, Warm
  panes automatically demote into the bounded session-identity **Cool Pool**
  (up to 6 recently visited workspaces / 36 panes, LRU-evicted), releasing
  server `control` leases while keeping the rendered xterm buffer, scroll
  anchor, unsaved working layout, and `resumePoint` ready (never running hidden
  background reconnect storms or fighting another device that takes control
  while parked). Warm workspaces appear in the switcher with a green **Live**
  pill and cooled workspaces with a **Ready** pill, both with a one-click `×`
  release control; flipping back to a Cool workspace paints the buffer at 0 ms
  with zero `"Attaching"` or transient `"Reconnecting…"` flash, opens the resumed
  WebSocket at 0 HTTP round trips whenever fresh presentation inventory already
  holds an unconsumed handle, the CSRF cookie is valid, and terminal writes are
  drained, and catches up quietly over `persea-resume.` delta
  streaming. Transient reconnects on already-rendered panes keep the terminal
  visible with an out-of-flow floating status pill instead of blanking or
  resizing the pane. Editing the URL hash
  directly or using browser Back/Forward tears down departed panes and renders
  the destination workspace's landing card rather than auto-attaching.
- **Keyboard pane picker:** press `Alt+Shift+F6` from a terminal pane to focus
  the header pane picker. Use `←`/`→`/`Home`/`End` to move across pills, `1`–`6`
  to activate a pane directly, `S` or `Shift+←`/`→` to swap adjacent panes, `U`
  to undo the last layout change, `R` to toggle **Reader split** on the focused
  pane, `Z` to toggle maximize on the focused pill, `W` to open the workspace
  switcher, `A` to toggle the workspace-grouped **Agents** header dropdown (with live workspace groups, a collapsible **Recently ended** section, **All agents & history →** jump into the Dashboard overlay's **Agents** section, `Enter` to focus or switch workspace, `Shift+Enter` to insert a materialized file/handle reference where the operator worked last, `Ctrl/Cmd+C` to copy ref, and `Ctrl/Cmd+Shift+C` to copy JSON), `F` to toggle the **Files** drawer (when enabled on a realm), `N` to
  toggle the **Notes** drawer (when enabled on a realm), `T` to toggle **Quick
  Shell**, and `Escape` to return focus to the designated pane.
- **Side-panel auto-shift & coordination:** when a single side-docked panel
  (**Files**, **Notes**, or left/right **Quick Shell**) is open on desktop,
  selecting a covered pane via a pane pill, keyboard shortcut, Dashboard
  focus action, Send-to-composer, or switching focus to another pane shifts that
  panel temporarily to the opposite side without overwriting its saved dock
  preference or resizing terminals. While a covering panel (**Files**, **Notes**,
  or non-bottom **Quick Shell**) is open in a multi-pane workspace, pane pills
  appear inline in the header at constant height so switching panes stays one
  click away. Flipping a side panel with `⇄` (or Quick Shell's dock button)
  onto an occupied opposite side swaps the two open side panels when the other
  edge is free.
- **Sibling-live switcher safety:** inside a workspace pane's session switcher,
  sessions already live in another pane are marked **In pane**; clicking one
  focuses that sibling pane instead of displacing its control lease, while
  right-click or `Cmd`/`Ctrl`-click opens a handle-free read-only mirror in a
  new tab.
- **Sleeping panes:** open any workspace pane's session identity menu and choose
  **Sleep pane** to disconnect that pane immediately (closing its WebSocket and
  releasing its server control lease) and replace it with a selectable,
  scrollable frozen terminal snapshot matching the live pane's font, row pitch,
  padding, theme palette, and full 16/256/24-bit ANSI colors (captured directly
  from the live xterm buffer on sleep with zero network round trip, and hydrated
  from `/api/session-previews` on cold reload or refresh). Controls (`☾` cue,
  live session alias and name, capture time, **Refresh** `↻`, and **Wake**) stay
  compact inside the pane's single top header bar with a dashed pane border and
  no extra bottom bar. Sleep state is stored per browser (`localStorage` for
  saved workspaces, `sessionStorage` for scratch workspaces, migrated on **Save
  as workspace** and pruned when leaves or workspaces are removed), so reloading
  or switching workspaces keeps sleeping panes disconnected without consuming
  handles or WebSockets. Clicking **Refresh** (`↻`) updates the snapshot on
  demand, and visible sleeping panes in the active workspace refresh passively
  at most once every 5 minutes by piggybacking on the workspace's existing
  presentation check — sharing one bounded in-memory preview cache with the
  Dashboard so neither duplicates `/api/session-previews` traffic. Clicking
  **Wake** keeps the frozen frame visible while reconnecting explicitly without
  auto-taking over if another client currently holds control (presenting **Take
  control** first), and clears the persisted sleep preference only after the
  pane commits live.
- **Single-flight inventory and honest pane states:** all panes in a workspace
  share one single-flight `/api/inventory` fetch at a time. Every cell renders
  an explicit visible state (live, connecting, sleeping, missing with create/skip,
  ambiguous, blocked projection, reconnecting/reattaching, displaced/takeover,
  rate-limited) so a workspace never shows a silent blank pane.
- **Header menus and drawers:** Files, Notes and Quick Shell use the browser's
  top layer, so the header menus do too (`header_menu_layer.ts`). A menu opened
  last is on top. The open menu closes on an outside click, on Escape, or when a
  drawer opens; a form that is being edited in the Agents menu stays open
  and is raised above the drawer, and so does **Edit workspace**. The editor
  floats on tablets as on a desktop. Only a touch window narrower than 720 px
  keeps it in the page.
- **Agents in quick shells:** the Agents menu lists them under **Quick shells**.
  Choosing one from another saved workspace switches there first, so the shell
  keeps its workspace. One from a scratch workspace or the standalone terminal
  moves to this workspace; its row says so beforehand and a notice confirms it.
  When the broker does not say where a shell belongs, the page looks it up in the
  list of quick shells first. A shell never moves out of a workspace that its row
  did not name: a notice names it, and choosing the shell again moves it.
  **Keep** opens the drawer's own Keep form.
- **Keep** turns the active quick shell into an ordinary session. The form lies
  over the drawer's body and scrolls inside it, so the terminal keeps its rows.
  The suggested name is selected, and Enter accepts it.
  - **Add to** offers this workspace (the default while it has room), **Permanent
    session only** and the other saved workspaces. A standalone terminal offers
    **Split with this terminal** instead of this workspace. A saved workspace that
    is full, still saving, in conflict or edited on this page without being saved
    cannot be chosen: a new revision would discard those edits. Neither can this
    workspace while a save conflict is open. A choice that disappears from the
    list stays selected as **no longer available**, and Keep asks for another.
  - A saved workspace is saved immediately with the new pane, building on top of
    any pending autosave. The split is made in the saved layout, so divider
    sizes of this device stay on this device. An open **Edit workspace** changes
    none of this. A maximized pane goes back to the grid, so the new pane is in
    sight.
  - The terminal of a standalone split is the one that was there when Keep was
    pressed. After a switch to another session nothing is split.
  - **Optional: session alias & agent** (or **Optional: tmux session alias**
    when no agent is running) sets the **Tmux session alias**, **Agent name**,
    and **Agent description**. The agent's fields appear only once their current
    text was read, and only changed ones are sent.
  - The promotion comes first and is never repeated or rolled back. If its answer
    is lost, the session list tells whether the shell was kept. If that list is
    missing too, the next Keep reads it before it sends anything. Until then the
    shell keeps its tab and its font. The other steps run on their own
    (`quick_shell_keep.ts`): one that fails does not stop the rest, and a single
    notice says what is left to do. Opening another workspace in the meantime
    leaves that workspace untouched.
- **Session info rename and reboot-resilient zoom:** **Session info** in a
  running pane's tag menu exposes **Tmux session → Rename** to rename an
  ordinary tmux session in place without dropping its live attachment; the
  server updates saved workspaces, aliases, Composer drafts, and session
  metadata while the browser migrates device-local font, Composer height, and
  scrollback preferences. Ordinary sessions key those visual preferences by
  logical `(realm, server, name)` so per-pane zoom survives host reboots and
  tmux server restarts.
- **Quick Shell tab order:** drag a tab along the strip, or press `Shift`+Left or
  Right on it. A line marks the new place. Below the header the same drag looks
  for a pane instead (see split view), and back on the strip it sorts again.
  Escape and leaving the page cancel. Near an end of a long strip the tabs scroll.
  - Only numbers change: tabs, pane labels, notices and open questions. Panes stay
    where they are in the document, nothing attaches and tmux is not resized.
  - The order is kept per workspace on this device (`quick_shell_tab_order.ts`),
    for 32 workspaces, and other windows of the browser follow it. New shells go
    last. A shell is forgotten once the server lists it nowhere.
- **Insert follows the operator.** An agent reference from the Agents menu, the
  session switcher or the Dashboard goes to the Composer that was worked in last:
  a pane's, or that of the active quick shell. Closing the drawer means the pane
  again. A quick shell that is paused or connecting takes none and Insert is off;
  the pane behind it is never used instead. If the operator goes elsewhere before
  the reference is ready, also to another workspace with the same session or quick shell,
  or closes the list they asked from, it is not inserted, even if they are back by
  then. A quick shell that takes a while to start or to move here does
  not pull the focus back from where the operator went.
  - A note, an attached file being edited and the text boxes of a file review take
    the reference too, at the cursor, once the focus has been in them
    (`insert_editors.ts`). To open or scroll one is not enough. When the editor
    closes or turns into a preview, Insert goes back to the Composer from before.
    While a file or a review is being saved, or a file asks a question, Insert is
    off. A reference that would make the text too large to save is refused.
  - On a touch screen or a narrow page a review is written in a modal sheet over
    the whole page, so the Agents menu cannot be reached from there. Copy the
    reference first and paste it.
- **The Agents menu shows where a quick shell is.** Pointing at its agent, or going
  there with the arrow keys, outlines its tab and, on screen, its pane. While the
  drawer is closed its header button is outlined, and for a shell of another saved
  workspace the tab of that workspace, or the workspace switcher while the header
  has no room for the tab. Nothing opens, moves or takes the focus.
- **Quick Shell split view:** the drawer shows up to four panes in nested rows
  and columns, with each pane owning a partition of the workspace's quick shells
  (`quick_shell_slots.ts`). Every split pane renders an identical horizontal tab
  strip and `▾` menu inside its existing 32 px toolbar (`44 px` on coarse touch)
  while the drawer header hides its duplicate strip and keeps `+`, **Keep**,
  **Split**, dock controls, and **Minimize**. The active pane has the ring; focus
  in a pane or clicking the free part of its bar activates it without disturbing
  an active text selection. Every pane's selected tab carries a non-color
  underline, while only the drawer-active tab is filled. `+` opens a new shell
  inside the active pane alongside its sibling tabs; scrapping or keeping a tab
  falls back to a sibling tab before collapsing a pane. Arrow keys inside a
  pane's tab strip move focus without replacing panes, and Enter or Space selects.
  - **Split** partitions the open shells across two panes, stacked in a left or
    right drawer and side by side at the top or bottom. Such a pair turns with
    the dock. A drop at an edge, cross-slot move, or directional move makes the
    layout the operator's own, which then keeps its form at every dock.
  - **Uniform drag rules:** drag a tab along a strip to reorder or into another
    pane's strip to move it at the drop gap; drop a tab onto the center of
    another pane to join its tabs; drop a tab onto any edge (including its own
    pane's edge when it has sibling tabs) to split it out into a new pane. Drag
    the free part of a pane bar or its `▾` menu button to move or combine the
    whole pane (all its tabs together). When a pane's last tab leaves, the pane
    collapses automatically. A label beside the pointer names the tab or pane
    and what a release does; an edge without room refuses and says why. Escape,
    leaving the page, a new window size, or the end of either shell cancels the
    drag. Touch scrolls strips and uses the `▾` menu instead of dragging.
  - **Narrow pane collapse:** when a split pane is too narrow for multiple tabs,
    its strip collapses automatically to the active tab plus a `+N ▾` badge
    showing the count of hidden sibling tabs and the most urgent hidden agent
    state dot (`attention` over `working`).
  - With a mouse, a pane's toolbar has the rules of a workspace pane, in the
    folded header too (`unified_terminal_toolbar.css`). Tablets and phones keep
    their touch sizes.
  - The `▾` slot menu lists the pane's tabs first (for 1-click switching from
    collapsed `+N ▾` panes or touch) followed by move, swap, **Split … out**,
    **Move … to …**, **New shell in this pane**, **Only this pane / shell**, and
    **Close pane / Merge into single view** (which folds tabs into a neighbour
    without stopping any shell). `Shift`+arrow keys on `▾` move the pane. The
    menu closes when shells or available room change, and every action rechecks
    both. **Only this pane / shell** keeps the layout waiting behind Split
    (`1/3`). On a layout of the operator's own, Split toggles it off and on.
  - Every seam has its own divider: drag it, use its arrow keys, or double-click
    it for equal sizes. Escape during a drag puts the sizes back. Only the share of a plain pair is stored, with the
    drawer's dock and size.
  - A pane is at least 120 px high and 260 px wide where the layout divides that
    direction. With a coarse pointer it is 180 px high and 320 px wide, so that the
    44 px targets and the key bar fit. In a smaller drawer rows and columns change
    places; if that does not fit either, the active shell shows alone. The layout
    returns with the room.
  - A pane too low for the Composer's rows gets it as one row: close, text, Clear
    and Insert (`data-tight` in `composer.ts`). Attachments and questions about the
    text follow below by scrolling. Under 320 px of width the toolbar button closes
    it instead. It is the height that counts, so this applies to low workspace panes
    and to phones with the keyboard open too.
  - `quick_shell_layout.ts` holds the tree and turns it into one box per pane.
    Panes never move in the document. Arranging, dragging and minimizing send no
    resize to tmux, and each shell keeps its scroll row or keeps following its
    output.
  - Splitting prefers a partner that is attached. A paused one shows **Attach
    shell** until it is pressed, because attaching takes the shell over from
    another tab or device. That holds for a dropped tab and when it is alone on
    screen too, and opening the drawer again never presses it. For the same
    reason the layout is kept across Minimize and workspace switches but not
    across a reload. When a dropped or added shell is paused, its notice takes
    the focus, so that typing goes to no other shell.
  - When a shell ends, is kept or is scrapped, only its pane goes and its
    neighbours take the room. A launch that fails gives its pane back to the
    shell it replaced. If another shell was opened there meanwhile, the launch
    changes nothing on screen, whether it fails or not.
  - Moving the focus to another pane cancels dictation, as in the grid, and so
    does dropping a hidden tab. Moving panes and **Only this shell** do not.
- **Next waiting** goes through every waiting agent, oldest first, and then
  starts again. A quick shell opens beside the active pane, so the next click
  continues after that shell and not after the pane.
- **Inventory after a change:** an answer to a request from before a quick shell
  was kept, closed or moved is discarded, and a new request replaces it.

## Visual layout editor and switched panes

Clicking **Edit** beside the workspace switcher opens the layout editor (as a
non-modal floating overlay below the left-hand header on desktop so live
terminal viewports never shrink or refit while dividers remain draggable beside
it, and as a docked drawer on coarse touch devices):

- **Unlocked layout controls:** add or remove sessions in one click from the
  output-sorted `Sessions (N/6)` checkbox strip (up to the 6-pane cap), reorder
  panes with `←` / `→` buttons, edit pane labels live with instant validation,
  open **Split or replace…** on a pane card for targeted splits or replacements, expand
  **Description & tags** to update workspace metadata inline, drag or nudge
  dividers, and apply starter presets. Changes save automatically (valid edits
  survive **Done**, `Escape`, and implicit closure; **Revert** inside Edit
  restores the state from when Edit opened). Editor tiles show live session
  labels (current aliases and tmux names) from the latest inventory.
- **Switched-pane reconciliation:** switching a pane's session through its
  in-pane identity menu updates only that live pane without mutating the saved
  workspace. On a saved workspace, a **Save switch** button in the header
  re-keys the pane synchronously in place (one Undo step) and saves immediately;
  inside **Edit workspace**, each switched pane also exposes a **Use current**
  button that re-checks the pane's current live session at click time.
- **Save guard:** single-flight coalescing ensures at most one PUT is in flight
  per workspace, monotonic `If-Match` revisions never advance passively while a
  queue is busy, returning to a foreground tab refreshes remote changes when
  idle, and any genuine `409` conflict pauses with **Keep mine** / **Use
  theirs** review.

## Phone posture

Multi-pane grids are desktop-only (`ui/src/workspace_posture.ts`). On phones,
the Workspaces tab omits creation and duplication controls, and opening a
workspace URL displays an honest card listing each member session with an
individual **Open** link so each session opens cleanly in single-terminal view.

## Verification

Run the workspace unit and browser gates from `ui/`:

```sh
npm run test:workspace-ux-browser       # Chromium + WebKit UX, editor, presets, Maximize, Save switch, phone posture
npm run test:workspace-runtime-browser  # multi-pane runtime, single-flight inventory, focus veto, error states
npm run test:workspace-layout-browser   # split tree rendering, dividers, exhaustive pane-state matrix
npm run test:quick-shell-split-browser  # Quick Shell chrome and themes, Minimize, split view
npm run test:quick-shell-arrange-browser # Quick Shell layouts: drag, label menu, dividers, one shell alone, touch
npm run test:quick-shell-tab-order-browser # Quick Shell tab order: drag, keys, cancel, storage, long strips
npm run test:quick-shell-keep-browser   # Keep: destinations, details, refusals, lost answers, small drawers
npm run test:browser:workspace          # full workspace CI lane (includes dashboard contract + private-stack refit)
```

Pure model and URL checks (`workspace_model.test.ts`, `workspace_url.test.ts`,
`workspace_inventory.test.ts`, `quick_shell_layout.test.ts`,
`quick_shell_tab_order.test.ts`) run inside `npm run test:unit`; server storage
and route tests (`internal/frontdoor/workspace_*_test.go`) run inside
`go test ./...`.
