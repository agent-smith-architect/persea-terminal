# Dashboard and session discovery

The dashboard top navigation separates **Sessions**, **Agents**, [Workspaces](workspaces.md), and **Settings**. By default it opens on Sessions (or directly on Agents when **Start Dashboard on Agents** is enabled in Settings). The header has one New session action (on Sessions), one ↻ Refresh button (on Sessions and Agents), and the shared Clipboard. New session
expands a single form above the list: choose the user/server explicitly when
more than one is available, supply a required tmux name, and optionally supply
a display alias. Creation uses the selected user's existing creation API and
offers an inline **Open** action once created. Its
returned session ID locates the new session before a separate alias save; a
failed alias save offers a retry that never repeats creation. A retry refreshes
the inventory and refuses to bind a different incarnation or duplicate a save
whose response was lost.

Keyboard navigation on the Sessions tab keeps common actions fast: pressing `/`
focuses the filter input, `Enter` in the filter opens a sole matching session,
and `Escape` clears a non-empty filter or closes the New session form.

Every available session has the same terminal icon and Open link. An open
session follows a normal link (same-tab click, or right-click / modifier-click
to open in a new tab or window). An adoptable session performs its one adoption
only after a trusted same-tab click, and its link also supports opening in a
new tab or window (landing on a focused confirmation card that never runs
adoption passively on page load).

Favorites and a preview are always available beside Open. A session's alias is
its main title, with the tmux name in smaller text beside it. Without an alias,
the tmux name is the title. A pencil beside the title opens the alias editor in a focused dialog for both adding and
editing an alias. Saving or clearing it closes the dialog and returns focus to
the pencil. Its draft, baseline revision and current incarnation remain governed
by the same refresh and conflict rules. The information button reveals session
facts directly with a preview beside them; on phones the preview comes first.
There is no second information disclosure. A single-server user
heading shows the user's display name; multiple servers retain their labels so
the choice stays clear.

Recent sessions are browsed directly inside **Sessions → Recent** (newest first) without duplicating a separate top Recent pane. A single compact resume note appears above the toolbar only when a remembered session has ended, is ambiguous across multiple matches, or is blocked. A configured default is offered under **Default session** only on first-run devices with no recent live session. Opening the dashboard with `?resume=1`, including from the installed app, switches Sessions to **Recent** for that load and focuses the first Recent row's Open action (or the default's Open action); it never activates it.

Settings has a Sessions card with Default scrollback (saved on this device).
The live count follows the All, Favorites and Recent filters.

By default (`Sort: Output`), each server group sorts favorites first, then
sessions by latest output first (sessions whose output time is unknown — absent
or in the future — sort last, with natural name tie-breaking). Clicking the
inline **Sort: Output / Sort: Name** toggle switches between output order and
natural name order (`session1`, `session2`, `session10`) without extra inventory
requests. Server groups with more than 10 matching sessions paginate inline
(10 per page with Prev/Next controls) while keeping any open alias dialog or
in-flight adoption visible. A row that the new order brings into view loads its
one preview, as when scrolling. A row whose alias editor is open keeps its
place in the page while the other rows move around it, so the editor stays open
and modal.

Recent first looks for the exact session previously opened. After a restart, it
can show a single running session with the same name in the same realm and server.
It never chooses between multiple matches. Ended, ambiguous and blocked sessions
keep their short explanation above the Sessions toolbar.

The dashboard uses one scoped control and spacing system: 44px minimum targets,
clear primary actions, a bounded desktop width, and reflow for phones and enlarged
text. Appearance, Keyboard and aliases of sessions that are not running are collapsible Settings
panels with inset controls. Dashboard chrome follows the operator's terminal
palette; these layout rules do not restyle the terminal surface.

Appearance also sets **Terminal position**: where a terminal grid that is
smaller than its space sits. **Top center** is the default; **Top left** and
**Center** are the alternatives. On an axis where the grid is larger than its
space, the grid starts at the edge and scrolls, so nothing is clipped. The
choice is part of the shared appearance preferences, like Theme and Terminal
font, and applies at once to every open terminal and workspace pane. It moves
the grid only; it never resizes a session. Select and the replay notice use the
same position.

Session rows share their metadata wording with the terminal's session menu:

- Size is columns × rows of the active tmux window.
- Attached counts tmux clients; it is not an agent or task status.
- **Output … ago** uses the optional `output_activity` inventory field, taken
  from tmux's `window_activity`: the newest value over all the session's windows,
  read in the same `list-sessions` call. tmux also initializes it when a window is
  created. Unknown, zero or implausibly future
  values are reported as unknown. The older `activity` field still carries
  session interaction time and remains available in Details.
- **Command and Directory** inside Session information reflect the active pane's
  `pane_current_command` and `pane_current_path` from the same `list-sessions`
  call.
- **Role, Note, and Protect from agents** inside Session information persist
  optional operator notes and a read-only agent lock in `session-metadata.json`
  (`/api/session-metadata`). Only the browser UI can clear a protection lock;
  agents can read protected sessions but cannot send input or unlock them.
- **Agent sessions registry, history, and file refs:** when a live pane
  publishes verified coding-agent metadata through `persea-terminal agent mark`
  (see `contrib/agent-hooks/`), the front door tracks each conversation durably
  in `agent-registry.json` under a short, non-recycled opaque handle (`ag_...`),
  recording `first_seen_at`, `last_active_at`, `ended_at`, terminal visit
  history, and workspace membership snapshots across exits and terminal
  switches. The top-level **Agents** Dashboard section (`Sessions · Agents ·
  Workspaces · Settings`) provides **Live / Past / All**, workspace, terminal,
  and `Sub-agents` filters, provider monograms (`AG`, `CC`, `CX`, `CR`, `GB`,
  `OC`, `PS`), inline editing of per-agent **alias** and **description**,
  expandable terminal/workspace traceability, safe removal of past records, and
  on-demand JSON descriptor file materialization (**Insert ref**, **Copy ref**,
  **Copy JSON**) with crisp short-handle references instead of raw base64 blobs.
  Expanding a Session card's details on **Sessions** also shows the agents that
  have run in that terminal and deep-links straight into **Agents**.
  **Settings → Agent sessions** lets each device toggle the index, choose
  **Start Dashboard on Agents**, include sub-agents by default, and enable or
  disable individual coding-agent providers (all enabled by default, including
  custom lowercase slugs).
- **Agent commands** in the same panel are shared between devices through
  `agent_commands` in `/api/preferences`. A launch command is one word (a
  program, path or shell alias), because it is typed into a new quick shell with
  Enter. A fork command may have up to four words from a per-provider list of
  options, because it is only placed in Composer. The front door and the browser
  apply the same rules (`internal/frontdoor/testdata/agent_command_law.json`
  tests both), and no request that creates a session carries a command. A
  device's older local commands are uploaded only while the server has none. A
  save that lost to another one is retried only while it is still the newest
  edit of its command, and commands that the browser's storage does not take
  still apply until the page closes.
- **Agents in quick shells** arrive in `ephemeral_agents`, beside `sessions` in
  each inventory server, and never among the sessions. They count, sort, filter
  and notify like other agents. The list has one **Quick shells** group for them,
  after the current workspace as in the Agents menu, and each card names the
  workspace of its shell. The overlay opens the shell in the drawer; the full
  page offers **Open workspace** when that workspace is saved. A broker of an
  earlier release does not say where a shell belongs: `workspace_scope_known` is
  then false, and the card reads **Workspace unknown**.
- **API input and Take over:** while an agent is actively writing through the
  Agent API, the session row shows an **API input** pill with a one-click
  **Take over** button (`/api/agent-takeover`) that immediately pauses API
  writes for that session until the operator clicks **Resume API** or the
  pause expires. Any human keystroke in an open terminal also pauses API
  writes immediately. See [Agent API and CLI](../docs/agent-api.md).

There is no eight-hour limit. The old **quiet** label used `session_activity`,
which can remain unchanged while a process continues producing output. In tmux
3.4, [window creation](https://github.com/tmux/tmux/blob/3.4/window.c) and
[pane output parsing](https://github.com/tmux/tmux/blob/3.4/input.c) update window
activity; [session interaction](https://github.com/tmux/tmux/blob/3.4/server-client.c)
updates the separate session timer. The broker test drives background output in
a private tmux server to prove that the two values can diverge.

The history explanation in Session information means that earlier history was
bootstrapped from a capture of the screen and the selected available scrollback
when browser access began. Default scrollback in Settings controls the
import and browser retention limits. An open terminal offers the same control
and an explicit reload of available recorded history. See [Scrollback](scrollback.md)
for bounds, storage, replay, and what an increase can recover. The typed journal
provenance remains unchanged.

## Refresh and identity

Session cards and their controls are keyed by exact `draftScope` incarnation,
never by a reused name or a reusable tmux session ID alone. Connected DOM islands
remain in place on refresh. Their metadata, links and callbacks read the latest
inventory while alias forms retain their baseline revision and unsaved values.
An alias change elsewhere must still pass the server's revision check.

Each saved workspace card shows a miniature layout diagram, pane count, and
passive availability exceptions derived from the already-loaded session list
(without extra polling). Member details, renaming, duplication (desktop only),
and deletion live under Manage. Desktop users can create a 1-to-6-pane
workspace directly from the Workspaces tab with starter layout presets and an
inline Open link after confirmation; workspace drafts survive background,
foreground, and manual refresh as well as 409/507 failures. List request
generations prevent an older response from undoing a later local mutation.
Workspace deletion requires a confirmation naming the workspace, then uses the
existing revision precondition. Deletion removes the saved layout; it does not
close any terminal session. Phone workspace limitations are unchanged. See
[Workspaces](workspaces.md) for the workspace runtime, editor, keyboard picker,
and storage bounds.

Filtering updates the matching count and offers a clear action for no results.
A failed refresh retains the last good inventory and says when it was read.
It retries by itself after 2, 4, 8, 16, then every 30 seconds (with jitter)
while the document is visible, and at once when the network or the window comes
back. A retry that cannot run (a hidden page, an edit or a save in progress)
waits one more delay. There is
no ambiguous "Updated just now" timestamp. The visible
document checks inventory every 60 seconds; a quick window return does not
repeat a recent read. Manual refresh stays available.

Each request of the page ends within a deadline that covers the response body:
10 seconds, 5 for appearance preferences, and 120 for image uploads and
downloads. The deadline applies per request while the page is active, so an
action made of several requests can take longer. A create request without a
reply says the outcome is unknown and refreshes the list; the page never sends
it again by itself. Reads are deduplicated and
do not replace connected row controls. Hidden documents do not poll. Destruction
retires outstanding reads and removes listeners.

## Output snapshots

Wide rows load one snapshot when their small thumbnail enters the viewport.
Passive first captures load one at a time, staggered below the server's
two-per-second budget.
Narrow rows show an eye button and load on demand. Opening information or the
preview dialog also loads it if necessary. The row, information panel and dialog
share that capture. Inventory refresh, returning to the window, reopening
information and enlarging the thumbnail reuse it. Only
Refresh preview requests another capture. The old image stays visible while a
refresh is pending or fails. The server may reuse a capture for three seconds.
The modal shows capture time and dimensions, exposes a direct **Open** action
for the previewed session, supports Escape and normal focus restoration, and
closes when its session disappears.

The broker's existing read-only `capture-pane` call includes SGR attributes.
Plain `rows` remain compatible with older clients; additive `ansi_rows` preserve
bounded style information. Other escapes are removed, inherited colors survive
row truncation, and the combined capture has the same 8 KiB budget. The browser
creates text spans with known styles and terminal palette colors, including
16-color, indexed and RGB colors. It never interprets captured text as HTML or
terminal commands. Preview reads do not attach, resize or send input.

## Shared favorites and device history

All, Favorites and Recent are presentation filters, paired with the Output/Name
sort toggle. Favorites sort first within each server group; under Output sort
(default), sessions order by latest output descending with natural name
tie-breaking (`session1`, `session2`, `session10`), while Name sort orders by
natural name directly. Up to 128 favorites
are session identities persisted per authenticated operator through
`/api/dashboard-preferences`, shared across that operator's devices. ETag/If-Match
revision checks and intent rebasing preserve unrelated concurrent changes. The
client reconciles a lost reply before retrying and imports old device pins only
after the shared save is confirmed.

Favorites follow their sessions by the alias rule. The server keeps each
favorite's tmux session name (pages receive identities only). Each inventory
read records the current name of a running favorite, so a tmux rename is
followed. When a favorite's session no longer exists and its server's session
list is complete, the favorite moves to the running session with the same realm,
server and name, unless that session is already a favorite; the newest favorite
wins a name. The inventory reply carries the favorites revision, and the page
reads the favorites at once when it is newer than its own. The page itself never
moves a favorite.

Aliases name a session by its realm, server and tmux name. After a
restart, an alias returns when a session with the same name starts on that
server. If tmux renames a running session, its alias follows the rename. Each
running session has at most one alias, and running sessions cannot share alias
text. Reusing text from a detached alias removes that older entry.

Settings lists aliases of sessions that are not running, with their session
names and a Remove button. This section is hidden when empty. Removing an
entry prevents that alias from returning. At the store limit, a new alias
replaces the oldest detached entry; running aliases are retained.

The terminal tag and page title use the current alias from the session list.
Opening the tag refreshes that list and shows a compact top bar with a
**Dashboard** link (supporting right-click / modifier-click open in new tab or
window), a collapsible **Session info** drawer (which holds alias
editing and session facts; observe-only pages expand it by default), and the
in-terminal session switcher. The switcher defaults to **Sort: Output**
(favorites first, then latest output descending with natural name tie-breaking)
with a zero-request `⇅ Output` / `⇅ Name` toggle, shows compact freshness-tiered
relative output times (`now`, `1m`, `2h`, `2d`) across selectable, current, and
blocked rows, and offers an on-demand **Preview** eye button beside every
non-current session that expands one inline ANSI-colored snapshot drawer at a
time (fetched strictly on click via `/api/session-previews`, never prefetched
or polled, and cleared when the popover closes). Typing a filter and pressing
`Enter` switches immediately when a single selectable non-current session
matches, while `Escape` unwinds search, then an open preview, then the popover.
The alias
leads the tag in bold alongside the muted tmux name — inline on wide screens and
stacked compactly on narrow phones so the underlying tmux session name stays
visible at all widths. Inside Session info, the compact Alias row shows the current name or
None. Edit opens a field with Save, Clear when a name exists, and Cancel. Save
or Cancel returns to the compact row. Revision conflicts preserve a draft and
offer Reload saved alias. Name conflicts explain that another running session
uses the alias. The same wording appears in the dashboard and in the optional
alias step after session creation.

Alias store version 2 records session names and the last incarnation on which
each alias was shown. Older stores are replaced with an empty version 2 store
on load; old records cannot be converted because they do not contain names.
Alias text updates and removal require the saved revision; only creation needs
a live session handle. Writes remain atomic and durable. The store keeps at most
1024 records and 1 MiB; detached entries are evicted oldest first. If the store
cannot be saved, the session list stays available and the front door logs the
failure once. Creating an alias while a server's inventory is incomplete is
refused as unavailable.

The dedicated durable `dashboard-preferences.json` file is a sibling of the
configured appearance preferences store. It preserves that store's closed schema
and rollback compatibility: older releases ignore the new file. Store failures
report unavailable state and do not silently downgrade to device-only favorites.

Recent remains device history, recorded only after an accepted terminal COMMIT.
It keeps at most 32 records from the last 30 days. Each new history entry includes
the session name so it can be found after a restart; earlier entries without a name
can still match their exact identity.
Neither history nor favorites contain capability handles or terminal content;
they grant no authority.

The scrollback choice is also device-local, under `persea-terminal.scrollback.v1`.
It is shared between this origin's tabs and applied to later opens. An active
terminal changes its own retention only after the operator changes its selector;
another tab cannot unexpectedly shrink a reader's active buffer.

The in-terminal session menu lists sessions as compact single-line rows within
their existing realm/server groups: shared favorites carry a star and sort first
by default, followed by natural name ordering, with a compact output-recency
timestamp (`now`, `3m`, `2h`, `2d`) or a **Current** pill on the right and full
dimensions/attachment metadata on hover. A sort toggle (`⇅`) beside Refresh
switches between default (favorites first, then natural name) and latest-output
order without adding extra inventory requests. Current-session facts and alias
editing sit inside the collapsible **Session info** drawer; search, sort,
Refresh, and the Dashboard action remain outside the scrolling list. Existing
admission, trusted activation, Control and geometry rules still govern every
selection.

## Verification

`npm run build && npm run test:dashboard-redesign-browser` runs the focused
Chromium and WebKit gates. They also run inside the full `npm run test:browser`
regression gate. The focused checks cover a real 60-second refresh, exact DOM
focus, drafts and selection, fresh links, deletion confirmation and revision,
same-name reincarnation, empty filters, themes, enlarged text and responsive
layout. `test:dashboard-cohesion-browser` adds shared favorites across independent
browser contexts, concurrent saves, passive Recent rows, consistent actions, creation
and alias recovery, colored cached previews, modal errors and session removal,
settings spacing and responsive layouts. Session-menu tests use a private fixture and assert zero additional
terminal input, adoption or resize during menu interaction.

`npm run test:terminal-position-browser` (Chromium and WebKit, inside
`test:browser:terminal`) places grids smaller, wider and taller than their
space for every Terminal position on desktop and phone viewports. With Center
it checks history scrolling, follow-tail, anchors, touch and wheel scrolling,
taps, long-press, Select, and the replay notice. It also checks that a change
in Settings reaches an open terminal and workspace panes without a reload.
`npm run test:terminal-position-mutants` breaks each of those parts in a
private build and requires the gate to fail on the matching assertion.
WebKit cannot synthesize a trusted touch drag, so its touch-scroll check
scrolls the scroller by script; on iOS, momentum scrolling is a
physical-device check.

Dashboard viewports include 320, 390, 430, 768, 844, 1440 and 1920 CSS pixels.
Menu viewports include 360, 390, 430, 844 and 1440. The existing toolbar's very
narrow identity-chip fallback remains covered by the full toolbar and quick-sheet
tests. Browser engines do not prove the iOS software keyboard or dictation;
those remain physical-device checks.
