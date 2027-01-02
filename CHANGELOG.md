# Changelog

Notable user-facing changes are recorded here. Releases use [Semantic Versioning](https://semver.org/).

## Unreleased

### Added

- **Opt-in [speech-to-text dictation](ui/dictation.md) in Composer and Notes.** Audio stays local to the configured host unless the operator enables remote transcription and you confirm it in the browser. Composer only edits the draft.
- **Composer drafts and Recent prompts can follow you to every device.** Write on the laptop and go on from the phone; a draft also survives a restart of tmux, and comes back in the new session of the same name. If two devices change the same draft, the one being written stays and the other goes to Recent prompts. Drafts of other sessions are listed under **All** with a **Draft** badge.

  This is off until the operator sets [`composer_retention_days`](deploy/README.md#composer-drafts-on-the-server) (1 to 90) in the host manifest, because the server then stores the text unencrypted for that long. Text from before stays in its browser, marked **On this device only**, until you edit it. When the server cannot be reached, the Composer keeps everything in the browser and says so.

  There is room for a month of work in many sessions: 1,000 prompts and 8 MiB in all, and any text that the terminal takes in one Insert (256 KiB). Recent prompts shows the newest 100 and adds older ones with **Show more**; **Clear** removes only the prompts that are shown. The text is compressed on its way to the browser.
- **Attached files open in the file preview.** Click a file in the composer, or its path in the terminal once inserted. The preview shows the name the file was attached under and how long it will be kept. If the server has already removed the file, the composer marks it as expired too, and Retry attaches it again.
- **Attached text can be edited**, before or after its path is inserted: open it and choose Edit. Saving replaces the text at the same path and does not extend its life. If the file changed in the meantime, Persea asks before replacing it, and unsaved text is dropped only when you choose Discard. Text over 2 MB can be previewed and downloaded but not edited.

  Both need the file browser enabled for the realm. Files under the browser's own folders remain read-only.
- **Formulas in Markdown**, in Files and in the Notes preview. LaTeX between `\[ … \]` or `$$ … $$` on lines of its own is drawn as a formula; a wide one scrolls sideways. A formula that cannot be drawn faithfully stays readable as LaTeX. A review comment on a formula quotes its LaTeX.

  `$…$` and `\(…\)` are drawn inside a sentence, heading, table cell, link or bold and italic text. `$` follows the rules of Pandoc and GitHub: no blank just inside the dollar signs, and no letter or digit right outside them. Prices such as `$5 to $10`, variables such as `$HOME/$PATH` and code stay text, and `\$` is a plain dollar sign. `\(…\)` needs a TeX command, a superscript or a subscript.
- **Box drawings, trees and text plots outside a code block keep their shape** in Markdown. They no longer wrap, and scroll sideways when wide.
- **Code blocks and drawings in Markdown have a Copy button**, and code blocks show their language. Copied text stays on the device; it does not enter the shared clipboard.
- **Terminal text can be read formatted.** Open Quick actions (`≡`) and choose **Preview formatted**. It shows the selected text or, with nothing selected, the answer on screen, at the place you were reading: headings, tables, code, drawings, Mermaid diagrams and formulas appear in a window over the terminal, without the margin that agents print. **Raw** shows the text as the terminal has it, and Copy puts that text on this device only. **Preview** in Reader Split does the same for the reader. Help explains it.

  Nothing is sent to the terminal, stored or shared, and file paths and images in the text stay text. Text over 128 KB is shown raw.
- **View formulas** appears at the top right of a terminal while LaTeX formulas are on screen, and opens the formatted preview on them. It covers no prompt, takes no focus and never resizes tmux.

  The preview of terminal text also draws `\(…\)` inside a sentence if it contains a TeX command, so `find . \( -name a \)` stays text. It never reads `$…$` as a formula. Formulas and columns that a program has laid out over several rows keep their shape, and wrapped paragraphs and `•` lists are put back together.
- **Agents in quick shells appear in the Agents menu and the Dashboard.** They count as running or waiting, can notify, and come up under **Next waiting** and in search. Choosing one opens its quick shell. If it belongs to another saved workspace, Persea goes to that workspace; a quick shell that moves to the page you are on says so first. **Keep** on its row turns the quick shell into a session. The Dashboard lists them under **Quick shells**, each with its workspace.
- **Agent launch and fork commands are shared by all your devices.** Set them in Dashboard → **Settings** → **Agent sessions**, or choose **Configure…** in **+ Agent** and in the Agents menu. A launch command is one word, such as `my-claude` or `/usr/local/bin/claude`; put options in a shell alias. A fork command may have options and is only placed in Composer. The first device you open uploads the commands it had, and the shared ones then apply everywhere.
- **Quick Shell split view gives every pane its own horizontal tab strip.** The Split button beside **Keep** shows two panes, and up to four panes can be arranged in nested rows and columns. Every quick shell belongs to one pane's strip inside its 32 px toolbar (the header drops duplicate tabs while split, keeping `+`, **Keep**, **Split**, docks, and **Minimize**). Drag a tab along a strip to reorder it or drop it into another pane's strip; drag a tab onto an edge of a pane (including its own pane's edge when it has sibling tabs) to split it out; drop a tab or pane bar onto the center of another pane to join its tabs. A label at the pointer says what a release does, or why an edge has no room. Drag a pane's free bar or `▾` menu button to move or combine the whole pane.

  Narrow panes automatically collapse to the active tab plus a `+N ▾` menu badge carrying the most urgent hidden agent tone. The `▾` menu lists the pane's tabs first and handles every move, swap, split-out, **New shell in this pane**, **Only this pane**, and **Close pane / Merge into single view** without dragging, including on touch screens; `Shift`+arrow keys on `▾` move the pane. Drag a divider, use its arrow keys, or double-click it for equal sizes. The ringed pane is active: `+` opens a new shell inside it without hiding sibling tabs, and **Keep** acts on its active shell. Scrapping or keeping a tab falls back to a sibling tab in the same pane without collapsing the split. Arranging never resizes tmux and never attaches a paused shell by itself. In a small drawer the layout turns or shows the active shell alone until there is room again. It is not offered on phones.
- **Quick Shell tabs can be sorted.** Drag a tab along the strip, or press `Shift`+Left or Right on it. Each workspace keeps its order on this device, and new shells go last.

- **Insert puts an agent reference into the note or file you are editing**: at the cursor in Notes, in an attached file, or in a comment, suggestion or reply of a file review. Undo takes it back. Once you stop editing, it goes to the Composer again. Reading a note or file changes nothing.
- **Rename a running tmux session in place** from **Session info** in the terminal header menu. Renaming updates the session in tmux without dropping the live terminal, and automatically updates saved workspaces, aliases, Composer drafts, per-pane zoom, and scrollback references to the new name.
- **Pointing at an agent of a quick shell in the Agents menu shows where it runs**, also with the arrow keys: its tab and pane are outlined, or **Shell** in the header while Quick Shell is closed. If it belongs to another workspace, that workspace's tab is, or the workspace switcher when the tab has no room.
- **Workspace panes can hold stacked session tabs on this device.** Open another session as a tab inside any pane from its Session Switcher (**Open as tab here**), or drag one pane onto the center of another to combine their tabs into one placement; **Swap** stays on `S`, `Shift`+Arrow, and the pane tab menu. Single-tab panes show zero extra chrome. On desktop browsers (fine pointer), flipping tabs inside a pane reuses the shared Warm/Cool pane pool with zero reconnects, zero tmux resizes, and zero server writes, and never triggers the **Switched** banner; on coarse-pointer tablets, flipping reconnects cleanly on demand without holding background sockets. Reloading attaches only each pane's active tab, removing a tab (`×`) never closes tmux (and promotes the next tab to anchor if the saved leaf was removed), **Next waiting** jumps to waiting agents in hidden tabs, and narrow panes collapse overflow tabs into `+N ▾` with an urgent agent badge. On phones, the workspace card lists stacked members alongside each anchor session.
- **Clicking a Persea note or note-image path opens it natively in Notes.** Clicking `<notes_dir>/<note>.md` (with optional `:line` / `:start-end` / `#L...` anchors) in any terminal, workspace pane, Quick Shell, Reader Split, Markdown preview, or `/file` URL opens that exact note directly in **Notes** (revalidating via ETag so agent edits appear immediately, jumping to cited lines in editor mode, and preserving terminal focus on mouse clicks), even on realms where File Browser is disabled. Clicking `<notes_dir>/assets/<32hex>.<ext>` opens a lightweight zoomable image preview backed by `/api/notes/asset`. Notes Preview also opens sibling note links natively. Broker isolation from `file_browser.roots` remains unchanged, and internal metadata (`.titles.json`, `.trash/`) and cross-realm paths are refused without querying `/api/files/*`.

### Changed

- **Keep** in Quick Shell needs only Enter: the suggested name is filled in. **Add to** puts the session in this workspace, in another saved workspace, beside a standalone terminal, or nowhere, and replaces **Keep & Split**. Fields are labeled explicitly as **Tmux session name**, **Tmux session alias**, **Agent name**, and **Agent description** so session and agent metadata are easy to tell apart.

  A saved workspace without unsaved layout changes is saved with the new pane. If one of these steps fails, the session is kept all the same and a notice says what is left to do.
- On a phone, **Agents** in Quick actions opens the Agents menu.
- **Quick Shell's header matches the workspace header** in size, icons and theme. **Minimize** is an amber `_` at the end, apart from the other buttons, and still leaves the shells running. With a mouse, the toolbar of each shell looks like that of a workspace pane too, and its buttons stay in place when **Paste** turns into **Copy**.
- In a very low pane the Composer is a single row, so that its text, **Clear** and **Insert** stay in reach.
- **Recent prompts keeps 200 entries for 72 hours**, up from 20 entries for 24 hours. The Composer also saves drafts for more sessions, and drafts of up to about 128K characters.
- The Composer reopens after a reload if you left it open, also when it is empty. If you closed it on a draft, it stays closed and keeps the draft.
- **The shared clipboard keeps up to 1 GB of large text**, up from 64 MB: 64 items of the largest size. Only the disk is used; the text is not held in memory.

### Fixed

- **Reconnecting after a broker stream rotation or restart no longer flashes a blank terminal.** While the replacement stream catches up, Persea holds a frozen snapshot of the previous screen over the terminal viewport (with a short quiet reconnect window for fast rotations) and swaps cleanly once replay finishes; resizing, zooming, scrolling, switching sessions, or a real failure drop the snapshot immediately.
- **Dark-mode pages no longer flash bright white before stylesheets load.** Documents now declare `<meta name="color-scheme" content="dark">` before styles apply, with Rosé Pine Dawn switching to `color-scheme: light`.
- **Per-terminal zoom, Composer height, and scrollback overrides survive host reboots and tmux server restarts.** Ordinary sessions now store these device-local preferences by logical realm, server, and session name instead of the transient tmux server incarnation, migrating existing overrides automatically on first open.
- **Workspace layout changes now save automatically outside Edit mode.** Dragging or swapping panes, keyboard rearrangement, splitting from the session switcher, Dashboard **+ Add pane**, and **Undo** persist automatically into saved workspaces without needing a separate **Save layout** click, while keeping device-local divider sizes on the device. Fixed race conditions where an in-flight **Save switch**, Back/Forward navigation, a stalled hidden save, a divider drag after a pane label edit, or reloading while a second save waited behind an in-flight PUT could drop changes or overwrite remote edits. Returning to a browser tab refreshes remote workspace updates when idle, and adopting a remote layout clears Undo history so Undo cannot erase another device's panes.
- **The Composer no longer loses text that was being inserted.** If the page reloads or crashes, or you change session, before the terminal confirms an Insert, the text is in **Recent prompts**, marked **Delivery unknown — check terminal**, and what you typed since stays in the Composer. Such text never returns to the draft by itself, and **↑** passes over it, because it may have run already: check the terminal, then click it to load it again. Text that did not reach the terminal is marked **Not sent**. If the browser has no room to store a copy, the Composer says that this tab alone has the text.
- A draft that you replace by loading a recent prompt is listed there at once as **Not sent**, until **Undo** brings it back. Text that you clear is not listed.
- When the same session is edited in two tabs at once, the later draft stays in the Composer, and the other one goes to Recent prompts.
- Drafts saved in other tabs no longer empty a Composer that is open in this one. Text that you clear or insert in one tab still disappears from the others on the same session. A newer draft from another tab waits while you dictate, compose with an input method, browse recent prompts or confirm a multiline Insert.
- Recent prompts no longer loses entries, or brings deleted ones back, when several tabs change the list at once.
- Steady typing in the Composer is saved every second. It used to be saved only after a pause.
- Text typed into the Composer before its session is known stays there.
- **File paths in Claude Code tool calls and output link correctly.** A path that is partly quoted, such as `'/srv/proj/app'/src/file.py:243`, is now one link to the whole file; it used to be cut at the quote, with a second link to a path that does not exist. A path or line number that Claude Code breaks across rows in a narrow pane opens the full path at the right line, and so does a quoted path with spaces.
- `grep -C` context rows (`file.py-244-…`) and `grep -n` rows whose text starts with a URL link to the file and line. Names with the same dashes, such as `server.log-2026-12-24.gz`, stay whole.
- In Markdown, a table directly below a line of text is drawn as a table, and a `|` in inline code, in a formula or after a backslash no longer splits its cell. The table ends where a heading, quote, code block or formula starts, even if that line has a `|`.
- In Markdown, a formula is recognised at any depth of a list and may contain `E[n](x)`, which is no longer taken for a link. Code between fences below a list item is code even when it is indented by four or more spaces. Also, a numbered list goes on counting after a formula, and text that begins in the middle of a `$$` block no longer turns the prose after it into a formula. One document can hold 512 different formulas instead of 64, and 1,024 in all; the rest stays LaTeX, so that a file full of them does not freeze the page.
- A very long line in a Markdown file or note no longer freezes the page.
- In Markdown files and notes, inline code inside bold, italic and link text is shown as code, and so is code between several backticks, such as ``` ``a `b` c`` ```.
- Box drawings line up in Notes, while editing and in the preview. Code blocks indented under a list item no longer show the list's indent.
- A review comment on the source of a Mermaid diagram marks the diagram, and opening the comment scrolls to it, while the source is hidden.
- In scrollback, Reader Split and Select, text after a symbol the terminal font lacks (`⎿`) or after wide characters lines up with its link underline and click area again.
- **Insert** in the Agents menu and the Dashboard puts an agent reference into the quick shell you were typing in; it used to go to the pane behind it. While that quick shell is paused or connecting, Insert is off and says why.
- A quick shell that starts or moves slowly no longer takes the keyboard away from the terminal, Composer or menu you went to in the meantime.
- Keeping a quick shell no longer reports a failure when only the server's answer was lost.
- Splitting from a maximized pane brings back the grid, so the new pane is no longer hidden behind it.
- Quick Shell follows the Rosé Pine Dawn theme before the first terminal opens, and its text, icons and focus rings are readable in every theme.
- A terminal that follows its output keeps following while its pane is resized.
- Header menus open above Files, Notes and Quick Shell instead of behind them, and the Quick Shell shortcut closes an open menu. On tablets, **Edit workspace** now floats above the panes as it does on a desktop.
- **Agent settings** opens the agent settings rather than the Dashboard's first page, and **All agents** on a standalone terminal keeps the search text.
- An ended agent no longer opens a different session that reuses its terminal's name. Ended agents that ran in a quick shell say so.
- The Dashboard's terminal filter includes agents in quick shells, and the full-page Dashboard offers **Open workspace** for them.

**Rolling back:** 0.1.113 refuses to load a clipboard with more than 64 MB of large text. Delete large items or let them expire first; see `deploy/README.md`. Once you save agent commands, earlier releases cannot read the shared preferences: remove `agent_commands` from `preferences.json` first; see `deploy/README.md`. If you turned on `composer_retention_days`, a packaged rollback restores the earlier configuration, but the earlier release neither uses nor expires `composer-state.json`: remove that file. For a manual downgrade, also remove the field from the host manifest, because earlier releases refuse it.

## 0.1.113 — 2026-12-23

### Changed

- **The shared clipboard holds text of up to 16 MB.** The limit was 16 KB, so an ordinary terminal copy could be refused. Up to 64 MB of large text is kept in total. Long items show their size and a short preview, and load in full only when you copy, paste, download, or attach them. Agents can read them with `persea-terminal agent clipboard get <id>`.
- **A paste over 256 KB is attached as `clipboard.txt`** in the composer, ready to insert as a path. When the session cannot take attachments, a message states the limit.

### Fixed

- A paste too large for the terminal no longer pauses typing.
- A program's own copy (OSC 52) can hold up to 1 MB instead of 16 KB, and a larger one that reaches Persea now shows a message instead of being dropped silently. By default tmux itself stops at about 768 KB.

**Rolling back:** while the clipboard holds text over 16 KB, earlier releases cannot read shared text. Delete those items or let them expire first; see `deploy/README.md`.

## 0.1.59 — 2026-12-06

### Added

- **Stat-verified relative file paths in terminal output (`terminal_links.ts`, `terminal_links_stat.ts`, `unified_terminal_page.ts`, `unified_pane_controller.ts`, `terminal_reader_split.ts`, `file_preview_drawer.ts`, `workspace_page.ts`, `app.ts`, `internal/broker/`, `internal/frontdoor/`, `internal/proto/`):**
  - Added conservative, agent-agnostic relative file and directory link resolution (e.g. `docs/guide/spec.md`, `AGENTS.md`, `Makefile`, `.gitignore`, `ui/src/app.ts:42`, `ui/src/app.ts#L10-L20`, `src/`, `./notes.md`, `../README`) resolved against the pane's verified lossless working directory (`pane_path` from `/api/inventory`, excluding lossy sanitized paths via `pane_path_lossy`) and verified on demand against `/api/files/stat` via a bounded single-flight LRU `RelativeFileStatVerifier` (with priority queueing for explicit clicks/taps ahead of 90 ms debounced modifier-hovers, short hit/miss TTLs, non-caching on 429/5xx, directory-intent matching on trailing `/`, and non-stranding cancellation on `clear()`).
  - Enforced strict link precedence (`OSC 8 > HTTP(S) URL > file:// URI > absolute Unix path > relative path`, including direct cell-level OSC 8 resolution on live, scrollback, Reader Split, and Frozen Select surfaces without requiring prior hover), verified handle-to-incarnation binding before enabling relative-link resolution, aged-base working-directory refresh on explicit click/tap (so `cd` between directories with matching filenames opens the current directory's file), and shared monotonic drawer activation fencing across workspace panes.

### Fixed

- **Instant device-local copy & streamlined clipboard feedback (`snippet_client.ts`, `unified_terminal_page.ts`):**
  - Decoupled OSC 52 device-local clipboard writes (microtask-coalesced `drainLocalOSC`) from the 750 ms server-coalesced `PUT /api/snippets/osc52` sync while preserving exact revisioned `clipboardHandoff` reconciliation on gesture-refused devices, manual acknowledgement during in-flight PUTs, and `AbortController` lifetime enforcement across `dispose()`.
  - Restricted automatic OSC 52 clipboard writes to live output on currently presented panes so historical replay bytes and Warm/Undo-parked panes cannot overwrite the operator's device clipboard.
  - Delivered immediate `t = 0 ms` `"Copied"` confirmation and contextual toolbar state on `Cmd+C`, `Ctrl+Shift+C`, helper-textarea copies, and toolbar/Reader Split copy actions (with a synchronous fallback when `navigator.clipboard` is unavailable and strict single-pane ownership across multi-pane workspaces), silencing the delayed secondary `"Shared clipboard updated"` toast on background sync success while preserving honest error/outage/unsupported-character notices.

## 0.1.58 — 2026-12-06

### Fixed

- **Workspace-switch & zoom scroll-position preservation (`unified_terminal_page.ts`, `unified_terminal_state_types.ts`, `composer.ts`, `workspace_page.ts`):**
  - Added `Composer.setPresented(boolean)` and guarded detached `Composer` (`ResizeObserver`, `scheduleAutoGrow`, `scheduleInsetPublication`, `publishInset`, `onTextareaFocus`) plus `keysResize` / `pausedResize` / `revealLiveEdgeForOverlay` against disconnected/parked DOM so open composers never consume `parkedAnchor` or reset terminal or composer textarea scroll offsets to `0` across workspace switches.
  - Preserved `parkedAnchor` non-destructively until `syncNativeScroll()` applies against measurable live layout (ignoring browser `scrollTop = 0` detach resets while immediately honoring real wheel, touch, keyboard `PageUp`/`PageDown`/`Home`/`End`, and scrollbar drag input), preserved alternate-screen `viewport.scrollTop`, guarded detached `bufferChanged` and `applyFontSize` callbacks against stale presentation epochs, and wrapped workspace zoom/edit transitions (`setWorkspaceZoom`, `beginEditing`, `syncPresentedFromZoom`) so zoom-hidden siblings always save and restore their scroll anchors and presentation state.
- **Detached-DOM xterm glyph spacing & `HistoryBackdrop` repair (`unified_terminal_page.ts`):**
  - Repaired `@xterm/xterm` `DomRenderer` `WidthCache` / default `.xterm-rows` letter-spacing drift caused when font-size or metric updates run while a pane is Warm-parked or hidden by zoom: on the first measurable presented frame, toggling `fontWeight` across equivalent CSS weights (`"normal"` ↔ `"400"`) forces `DomRenderer._handleOptionsChanged()` → `_updateDimensions()` + `_widthCache.setFont()` + `_setDefaultSpacing()` against live connected probes without touching `ThemeService` (preserving OSC 4/10/11/12 runtime palette colors), without creating `<style>` elements, and without resizing tmux, followed by full row refresh and `TerminalHistoryBackdrop.invalidate()`.
- **Workspace pooling, reconnect authority & focus isolation (`unified_pane_controller.ts`, `unified_terminal_page.ts`, `workspace_page.ts`, `file_preview_drawer.ts`):**
  - Deferred automatic Control-pane typing focus (`claimFocusOnCommit`) until `MODE(CONTROL)` is actually granted (and guarded `!presented`), eliminating cold-admission command prefix drops and using `{ preventScroll: true }` on focus restoration.
  - Added `UnifiedPaneController.cancelPendingAuthority()` (cancelling pending session switches, width refits, reload-mints, and takeover claims while cleanly clearing `switchPending` / `refitPending`) on Warm parking, Undo parking, and surviving workspace-switch pane reuse (`activeMatches` / `startNewScratch`).
  - Checked transport generation and internal closes before mutating `pane.live` / `pane.lastClose`, unified `END` frame and `transportClosed` handling so Warm/Undo panes receiving transient/reattach `END` demote/suspend cleanly, updated parked `COMMIT` / `PREPARE` / `reconnectStatus` cell states accurately, cleared `pane.lastClose` on `COMMIT`, atomically validated generation + freshness + unconsumed status in `WorkspaceInventory.tryConsumeHandle()` across the unified 250 ms write-drain and `skipSourceRemint` direct-resume path, respected `FilePreviewDrawer.containsFocus()` in `chromeOwnsFocus()`, and demoted Warm-pool panes one pane at a time on budget overflow.

## 0.1.57 — 2026-12-05

### Added

- **Terminal output search (`terminal_search.ts`, `terminal_history_backdrop.ts`, `unified_terminal_page.ts`, `unified_terminal_overlays.css`):**
  - Added zero-dependency buffer-level text search across full terminal scrollback, live screen, and alternate screen — matching across soft-wrapped logical lines and mapping wide Unicode/CJK/emoji cells to exact display columns, with `Aa` (case-sensitive) and `.*` (regex) toggles, match counter (`current / total`, bounded at `5000+`), graceful invalid-regex feedback, and debounced live refresh as new output arrives without yanking the operator's scroll position.
  - Bound `Ctrl+Shift+F` (all OSes) and `Cmd+F` (macOS) to open the floating top-right frosted-glass Find capsule (pre-filling single-line terminal selection when present) while leaving plain `Ctrl+F` (`0x06`) completely untouched for shells, Vim, tmux, and CLI agents; added `Enter` / `Shift+Enter` stepping, `Escape` dismissal returning focus to the terminal, and a **Find** tile in Quick Actions for touch/mouse ergonomics.
  - Rendered virtualized match highlights across both `TerminalHistoryBackdrop` (scrollback) and `liveSearchLayer` (live/alternate screen) distinguishing active vs inactive matches across all dark themes and Rosé Pine Dawn without clobbering text selection or triggering layout/tmux resizes.
- **File Browser folder filter shortcut (`file_browser_view.ts`):**
  - Bound `Ctrl/Cmd+F` in File Browser directory views to focus and select the existing directory entry filter input (and `Escape` to clear or exit), matching the existing in-file `Ctrl/Cmd+F` Find workflow.

### Fixed

- **Composer typing and focus no longer shift terminal scroll position (`unified_terminal_page.ts`, `composer.ts`):**
  - Preserved the operator's reading anchor in `revealLiveEdgeForOverlay` via `captureResizeAnchor()` instead of unconditionally calling `syncNativeScroll(true)`, so focusing, opening, closing, or auto-growing the composer while scrolled up in history keeps the exact scrollback view locked while operators following the live tail still keep the prompt revealed above the composer.
  - Guarded desktop `ResizeObserver` so internal in-flow dock height changes (`composerDock`, `keysPanel`, `keyBar`) that leave the outer shell height unchanged reconcile scroll instead of re-running `fitFont()`.
  - Pinned the composer dock's `min-height` around `Composer.scheduleAutoGrow()`'s transient `height: auto` measurement so typing in a multi-line draft cannot momentarily expand the terminal viewport and clamp `scrollTop` upward.

## 0.1.56 — 2026-12-05

### Fixed

- **Eliminated false `input_paused` typing lockouts & backlog query leaks (`@xterm/xterm` patch, `transport_flow.ts`, `websocket_attachment_transport.ts`, `terminal_input_scroll.ts`, `unified_terminal_page.ts`):**
  - Scheduled `@xterm/xterm` `WriteBuffer._innerWrite()` via an exception-resilient `MessageChannel` macrotask queue (with `setTimeout` fallback) and routed backlog-coalesce flushing through the Web Worker liveness timer runtime, so Chromium/WebKit background-tab timer throttling (1–60 s) can no longer starve terminal parsing and `PERSEA-FLOW/1 ACK` consumption receipts while Web Worker liveness keeps the WebSocket open.
  - Added synchronous `FlowAcknowledger.flush()` ahead of outbound `INPUT` and `PERSEA-INPUT-RESUME/1 REQUEST` frames in `WebSocketAttachmentTransport`, completed `afterConsumed()` synchronously when no terminal writes are in flight, and gated `MODE(CONTROL)` activation behind queued backlog parsing and flow ACKs so historical terminal queries (such as CPR `\x1b[6n`) in the backlog cannot leak stale replies onto live prompts or race ahead of consumption receipts.
  - Deferred automated terminal protocol replies (focus reports, CPR/DA/DECRQM/XTWINOPS/OSC color/DECRQSS answers) until in-flight xterm writes complete and send their flow ACK first, tracked user-initiated input ordinals separately so an `input_paused` refusal covering only non-user protocol traffic never locks out the operator (instead quietly clearing broker pause state via `PERSEA-INPUT-RESUME/1 REQUEST` once writes drain, while never letting an in-flight silent resume clear a genuine human typing pause), and suppressed false uncertain-input close notices when only non-user protocol frames were unanswered.

### Improved

- **Typing-paused & refusal overlay UI (`unified_terminal_overlays.css`, `unified_refusal_notice.ts`):**
  - Redesigned `.persea-unified-paused` and `.persea-unified-refusal` into theme-aware frosted-glass floating capsules matching the connection pill across all dark themes and Rosé Pine Dawn light mode, with a pulsing amber indicator dot, high-contrast primary `Resume typing` button, compact pill sizing on fine pointers (`@media (pointer: fine)`), full 44 px touch targets on coarse pointers, and clean human-readable copy (`data-refusal-code="input_paused"` retained for diagnostics).

## 0.1.55 — 2026-12-05

### Fixed

- **Warm-pool lifecycle edge cases (`unified_pane_controller.ts`, `workspace_page.ts`):**
  - Transitioned `page.transportClosed()` cleanly as an internal `page_hidden` suspension whenever the workspace host cools a Warm-parked pane in `observer.transportClosed`, preventing hidden cooled cells from accumulating stale `"Reconnecting…"` banners, `reattachEvents` burst counts, or spurious failure notices.
  - Pruned Warm workspace panes whose wall-clock `warmIdleMs` TTL elapsed while timers were paused across OS sleep or heavy tab throttling on `visibilitychange`, evicted pooled panes belonging to workspaces deleted remotely during workspace-list reconciliation, and preserved Warm/Cool control panes for zero-reconnect resurrection when splitting a pooled session into another workspace via the pane switcher.
- **Hard-wrapped link reassembly & copy parity (`terminal_links.ts`, `terminal_rich_copy.ts`):**
  - Recognized parenthesized and bracketed TUI hard-wrapped URLs (such as `(https://…)` across lines) while keeping closed parenthesized URLs cleanly bounded, fixed backward walks for 3-line HTTP(S) URLs wrapping directly before `/`, measured exact terminal display column widths in overflow checks, tracked the prior line's length across 3+ continuation lines in underlined rich copy, preserved verbatim `text/plain` and `text/html` parity when copying wrapped parenthesized links while still stripping wrappers on link activation, and unified shared hard-wrap constants/helpers in `terminal_links.ts`.

## 0.1.54 — 2026-12-05

### Improved

- **Two-tier Warm → Cool desktop workspace pool (`workspace_page.ts`, `workspace_page.css`, `unified_terminal_page.ts`):**
  - Kept healthy live desktop saved-workspace panes **Warm** (detached DOM via `setPresented(false)` with live WebSockets, silent xterm writes, and Web Worker liveness active) for up to 5 minutes idle and 12 warm panes across recently visited workspaces, so peeking into another workspace and switching back paints at `0 ms` with zero new WebSockets, zero HTTP round trips, zero `"Reconnecting…"` pill, live output already rendered, and immediate `t = 0` typing without triggering `"Typing paused"`.
  - Automatically demoted Warm panes cleanly into the existing **Cool Pool** (up to 6 workspaces / 36 suspended panes) on 5-minute idle expiry, LRU warm-pane overflow, or any transient/reattach disconnect while parked — stopping hidden background retry loops, clearing any stale connection pill text on `beginQuietResume()`, preserving broker-restart inventory fencing (`unified_reattach`), and surfacing honest `takeover_pending` without fighting if another device takes control (`control_displaced`) while Warm-parked.
  - Distinguished Warm (**Live** green badge, one-click `×` disconnect) vs Cool (**Ready** muted badge) workspaces in the Workspace Switcher and tab strip while keeping `pagehide` / teardown cleanup and coarse-touch behavior unchanged.
- **TUI hard-wrapped URL/path detection & smart copy unwrapping (`terminal_links.ts`, `terminal_rich_copy.ts`, `unified_terminal_page.ts`):**
  - Reassembled multi-line URLs and absolute Unix file paths broken across hard newlines with leading indentation by TUI agents and CLI formatters (matching ANSI underline continuity, explicit non-default color continuity, and bounded overflow/joiner wraps across up to 4 continuation lines in live xterm, Frozen Select, and Reader Split), while strictly rejecting false positives such as sentence-ending periods followed by prose, underlined headings, adjacent links/paths, and bullet items.
  - Unwrapped TUI hard-wrapped underlined URLs cleanly in both `text/plain` and `text/html` across multi-line selections (and unwrapped single multi-line wrapped URL/path selections across `Ctrl+Shift+C`, native `copy`, toolbar Copy, Frozen Select Copy, and Reader Split Copy) without altering code blocks, rectangular selections, tables, or normal prose.

## 0.1.53 — 2026-12-05

### Fixed

- **Pre-Control input truncation & parked-pane lease authority (`unified_terminal_page.ts`, `unified_pane_controller.ts`):**
  - Armed typing-pause protection across every recovery admission of a previously committed session (ordinary reconnects, reattaches, quiet Cool Pool restores, and manual reconnects/takeovers) through `MODE(CONTROL)` while silently dropping terminal-generated protocol replies (such as focus-in reports), so human typing dropped before Control arrives can never leave a truncated command tail to execute.
  - Cleared stale-lease auto-takeover eligibility (`controlLostAt`, `claimIntent`, `autoTakeoverAttempts`) on the guaranteed `DETACHED/page_hidden` transition even when a pane is parked mid-backoff without an open socket, preventing a restored workspace from silently displacing another tab's Control lease.
  - Cancelled any in-flight manual takeover claim and invalidated its operation token on `suspend()` so a delayed takeover response can never reopen a socket for a parked pane, and fell back once to a valid same-incarnation source binding when a one-shot takeover offer returns HTTP `410` (`takeover_unavailable`).
- **Workspace recovery cards, cold CSRF refresh & broker-restart inventory fencing (`workspace_page.ts`, `workspace_layout.ts`, `workspace.css`, `unified_pane_controller.ts`):**
  - Forwarded manual takeover progress (`Taking control…`, disabled) and closed refusal codes (`Takeover unavailable · <code>`) onto the workspace cell's owning **Take control** button, and hid all inner terminal stage overlays (`.persea-unified-{paused,refusal,toast}`) whenever a cell shows its state card.
  - Awaited the shared `csrfTokenOrRefresh()` before marking a cold pane's handle consumed or constructing `UnifiedPaneController`, rechecking active navigation ownership and surfacing a retryable `attach_failed` card on refresh failure instead of stranding cold open panes at **Attaching**, and added a brief abort-safe `document.cookie` settle check in `refreshCSRFToken()` so WebKit/Safari never drops a freshly minted `204 /api/csrf` cookie when NetworkProcess IPC lags by a tick.
  - Fenced `unified_unavailable` broker-restart recovery, non-cached Cool Pool restores, and bfcache `pageshow` restores with a shared `nextInventoryReadOrder()` barrier so waking panes never reuse a pre-restart snapshot or join a pre-restart in-flight `/api/inventory` read while sibling panes still share one post-trigger read.
  - Measured `WorkspaceInventory` freshness from request start rather than response receipt, treated expiry-only snapshots with `< 1 s` left as spent (`0 ms` TTL) rather than falling back to the 120 s default, enforced freshness inside per-target snapshot reuse, kept pooled restoring cells honestly `connecting` until `COMMIT` (with `data-ws-surface="live"` keeping retained Rosé Pine Dawn toolbars transparent), deferred `applyLiveTree` pooled pane resume until after DOM mount, and restored bfcache panes with elapsed-time `skipSourceRemint` and non-blanking `connecting` state.
- **Stage overlay grid bounds, non-overlap & dual-clock liveness (`unified_terminal_surface.css`, `unified_terminal_overlays.css`, `unified_terminal_toolbar.css`, `transport_liveness.ts`):**
  - Constrained all five stage-anchored overlays to `grid-row: 4 / 5; grid-column: 1 / 2;` so `.persea-unified-notice` never spills into the composer dock or key bar on short landscape viewports, cleared stale passing refusals on non-internal transport closes, and placed passing refusals/toasts in a dedicated vertical lane below `.persea-unified-connection` when the connection pill is active so the two never overlap at any window or split-pane width.
  - Tracked both monotonic (`performance.now()`) and wall-clock (`Date.now()`) deadlines in `LivenessWorkerTimerPool` (transferring the shorter remaining delay on Worker `ready` handoff and Window error fallback so backward clock steps cannot postpone heartbeats past the 20 s proof window), and terminated the idle liveness Worker immediately when the final timer clears during `pagehide` suspension.

## 0.1.52 — 2026-12-04

### Improved

- **Zero-reflow connection status pill & non-blanking workspace reconnects (`unified_terminal_surface.css`, `unified_terminal_overlays.css`, `workspace_layout.ts`, `workspace.css`, `workspace_page.ts`):**
  - Moved `.persea-unified-connection`, `.persea-unified-notice`, `.persea-unified-paused`, `.persea-unified-refusal`, and `.persea-unified-toast` out of grid flow and anchored them to row 4 (`.persea-unified-stage`'s grid area) so transient `"Reconnecting to …"` / `"Loading history…"` status pills and notices never shrink `.persea-unified-stage`, trigger `ResizeObserver` / `fitFont()`, shift the terminal font/outline, or overlap tall coarse-touch toolbars.
  - Restyled `.persea-unified-connection` as a calm, non-blocking frosted top-right floating capsule with a subtle pulsing status dot (respecting `prefers-reduced-motion`, Dark themes, and Rosé Pine Dawn light mode with AA-compliant notice contrast), deferred cleanly whenever input refusals or toasts need priority on narrow viewports.
  - Tied pane surface retention strictly to committed incarnations (`data-ws-retained="true"`, `data-ws-surface="live"`), keeping already-rendered workspace panes visible with their folded toolbar intact throughout transient `reconnecting`, `reattaching`, and retry `connecting` admission (never flashing the opaque state curtain), while clearing retention on session switches and exposing a single unambiguous recovery action owner on stopped/displaced cells.
- **Background-tab liveness stability (`liveness_worker.ts`, `transport_liveness.ts`, `build.cjs`, `static_assets.go`, `server.go`, `install.sh`):**
  - Added a same-origin Dedicated Web Worker timer (`/liveness-worker.js`, content-versioned, gzipped, and validated for exact origin and pathname) with a `ready` handshake and cancellable `Window.setTimeout` fallback that transfers only remaining time on slow script loads, plus document-level `pagehide` idle cleanup — keeping main-thread `PERSEA-LIVENESS/1 PING` proofs on schedule in background/occluded tabs instead of hitting 60 s Window throttling and churning `browser_liveness` disconnects.
  - Scheduled immediate (`0 ms`) attempt-1 recovery for a fresh `liveness_timeout` wake from OS sleep while preserving jittered exponential backoff and OFFLINE probe spacing on repeated failures.
- **Faster, quieter, safer Cool Pool workspace switching (`workspace_page.ts`, `unified_pane_controller.ts`, `websocket_attachment_transport.ts`, `unified_terminal_page.ts`, `server.go`, `dashboard.ts`):**
  - Routed the 0-HTTP-RTT cached-handle Cool Pool fast path through the standard counted `attemptReconnect` flow at `t = 0` with `csrfTokenOrRefresh` (preserving the 10 s admission deadline, retry budget, and atomic workspace switches even if the CSRF cookie expired), and derived cached-handle / source-binding cutoffs from server `handle_ttl_seconds` (with `snapshot_expires_at` fallback).
  - Kept session status honestly `pending` during quiet restore until `MODE(CONTROL)` and paused typing on the first user keystroke dropped before Control arrives (while ignoring automated terminal protocol replies like focus-in reports) so partial commands are never sent truncated.
  - Retained fresh pre-`PREPARE` control admission handles as takeover offers even after a prior commit (so clicking **Take control** after a parked pane's old source expired succeeds cleanly instead of repeating `410`), enabled per-target unconsumed-handle reuse in `WorkspaceInventory` (preserving single-flight inventory across simultaneously waking panes), forced a shared fresh inventory read when skipping expired source bindings (so long-parked panes recover cleanly across broker restarts), raised Cool Pool capacity from 4 to 6 workspaces (36 suspended panes), and skipped the `"Finding this session"` flash on cold switches when cached inventory resolves the leaf.

## 0.1.51 — 2026-12-04

### Added

- **1-click provider pinning in the Agent Usage popover (`usage_gauge.ts`, `usage_gauge.css`, `dashboard.ts`):**
  - Clicking any active provider's header directly inside the usage popover immediately pins that provider to the top header pill (without opening Customize or closing the popover), highlighting the pinned card with a `Pinned` badge and surfacing an inline `Auto` button to return to automatic lowest-remaining mode (clicking the pinned provider again also toggles back to `Auto`).
  - Unified pin state across card, pill, and Customize (including clearing hidden/unavailable pins and supporting a provider named `peak`), merged cross-tab `localStorage` edits with live `storage` sync, preserved focus across refreshes, guarded Dashboard `/` and `Escape` shortcuts while the popover is open, moved stale status onto a non-overlapping wrapped sub-row, separated pill name/percent spans with responsive ellipsis, and ensured `44px` touch targets.

### Fixed

- **Large file streaming & security hardening (`file_browser.go`, `files_api.go`, `usage_api.go`):**
  - Granted explicit transfer deadlines (`2m` for `fileRead`, `10s` for `fileList`) on the broker after admission so slow downloads/media transfers are never cut short by the 2-second handshake timeout, emitted exact `Content-Length` on full-file responses, and aborted incomplete streams (`http.ErrAbortHandler`) instead of returning silent truncated `200 OK`.
  - Required byte-zero signature + full-file + media cap (`min(max_download_bytes, 25 MiB)`) before serving inline images/PDFs, exposed `max_download_bytes` in `/api/files/stat`, added AVIF compatible-brand (`mif1` + `avif`) sniffing, restored strict `same-origin` fetch-site checks on `/api/files/{roots,stat,list}`, restricted direct `Sec-Fetch-Site: none` raw navigation to top-level `document` loads, parsed optional float-integral `window_seconds` and whole-word duration tokens (`15h` no longer matches `5h`), and eliminated `Lstat`/`Open` TOCTOU in `/api/usage` using `os.Root` + `O_NOFOLLOW|O_NONBLOCK`.
- **File preview fidelity & mobile drawer ergonomics (`file_browser_view.ts`, `file_browser.css`, `syntax_highlight.ts`):**
  - Replaced `JSON.parse`/`JSON.stringify` formatting with a lossless token-preserving JSON pretty-printer (`formatJsonPreservingTokens`) capped at 4,000 lines / 256 KiB so 64-bit integer IDs and duplicate keys stay exact and large compact arrays never freeze the terminal tab.
  - Pinned the mobile drawer `Close` (`×`) button inside the 320px viewport while keeping navigation controls horizontally scrollable, fixed CSV sticky table headers and independent column-truncation reporting, preserved literal `#` filenames in the path jump bar, disabled bogus `#L` links in Pretty JSON while syncing Raw gutter clicks into Back history, added document-scope `Ctrl/⌘+F` on standalone `/file` (closing Find when switching to non-code views), re-evaluated PDF desktop/mobile layout on orientation change, and carried Go/TypeScript multiline backtick strings across lines in `syntax_highlight.ts`.

## 0.1.50 — 2026-12-04

### Fixed

- **Mobile file-preview action strip flex sizing (`file_browser.css`):**
  - Added `flex: 0 0 auto` to `.persea-fb__btn` and mobile top/action strip children so horizontally scrollable mobile toolbars preserve natural button widths without shrinking or overlapping button labels, with a 320px Chromium/WebKit non-clip/non-overlap regression test.

## 0.1.49 — 2026-12-04

### Fixed

- **Usage gauge tone bars, pace-delta sign in Used mode, and popover layout (`usage_gauge.css`, `usage_gauge.ts`):**
  - Split combined `::-webkit-progress-value, ::-moz-progress-bar` selectors into separate rules so Chromium and WebKit reliably render `ok` (emerald), `warn` (amber), `high` (red), and `muted` tones on both the header pill meter and window bars.
  - Corrected the signed pace delta and hover tooltip when Display is switched to **Quota used** (`+26%` over-pace vs `expected used`, matching `-26%` vs `expected left` in the default **Quota remaining** mode).
  - Increased popover height headroom (`620px` max, compact card spacing) and completed Rosé Pine Dawn light-theme contrast (`color-scheme`, plan/stale badges, and Customize controls).
- **File preview direct-tab PDF reloads, large-image write deadlines, and mobile header height (`files_api.go`, `file_browser.css`):**
  - Allowed direct user-initiated top-level navigation (`Sec-Fetch-Site: none` with `Sec-Fetch-Mode: navigate`) on `GET /api/files/raw` so refreshing an opened **Open PDF ↗** tab or download link succeeds while still blocking cross-site, same-site, and non-navigate requests.
  - Extended RPC and HTTP write deadlines on `GET /api/files/raw` for inline raster images (up to `25 MiB`) so large images stream cleanly over slow links.
  - Kept the mobile (`< 720px`) file preview top bar and action strip single-row horizontally scrollable (preserving `>= 44px` touch targets while cutting mobile header height in half) and set explicit `color-scheme` for light/dark native controls.

## 0.1.48 — 2026-12-04

### Added

- **Rich file preview, syntax highlighting, media/PDF support, navigation & mobile ergonomics (`GET /api/files/*`, `/file`, `FilePreviewDrawer`):**
  - **Zero-dependency, strict-CSP syntax highlighting (`syntax_highlight.ts`):** Highlights Go, TypeScript/JavaScript, Python (including stateful multi-line triple quotes), Shell, JSON, YAML, TOML, HTML/XML, CSS, SQL, Diff/Patch, Rust, C/C++, INI/systemd, Dockerfile, Makefile, and Markdown code/fences using pure DOM spans and CSS token variables (zero external dependencies, zero inline styles, complete Dark and Rosé Pine Dawn light palettes).
  - **Rich media & structured previews:**
    - `/api/files/stat` performs a 512-byte magic sniff returning `sniffed_mime`, `is_binary`, and `max_inline_bytes` so images, PDFs, and binaries dispatch immediately without a wasted preview fetch.
    - Extended safe inline raster image allowlist (`png`, `jpeg`, `gif`, `webp`, `bmp`, `x-icon`, `avif`) streamed intact up to `min(max_download_bytes, 25 MiB)` with natural dimension readout (`W × H`) and **Fit / 100%** zoom toggle.
    - Safe inline **PDF** preview (`GET /api/files/raw?inline_pdf=1`) strictly gated on `%PDF-` magic bytes (`Content-Security-Policy: default-src 'none'; frame-ancestors 'self'; object-src 'self'`), rendering an inline desktop viewer alongside an **Open PDF ↗** native-viewer button (and a mobile-native card on coarse touch phones).
    - **CSV/TSV** sticky-header **Table / Raw** toggle and valid **JSON Pretty / Raw** toggle.
  - **Navigation & in-file search:** Added Back (`←`), Forward (`→`), and root-clamped Parent (`↑`) navigation, an editable path jump bar (`✎` supporting `:line` and `#Lstart-Lend`), in-file **Find** (`Ctrl`/`⌘+F` with Prev/Next navigation and drawer-preserving `Escape`), and clickable root-confined relative links inside rendered Markdown.
  - **Mobile polish:** Preserved the 320px Single Terminal toolbar budget on coarse phone viewports by exposing **Browse files** inside Quick Actions (`⋯`), enlarged file browser touch targets to `>= 44px`, raised mobile inputs to `16px` (preventing iOS Safari auto-zoom), added safe-area insets, and corrected touch file-pill labels to **Preview** when opening the in-place drawer.

## 0.1.47 — 2026-12-04

### Changed

- **Remaining-first agent quota gauge and steady-pace marker (`GET /api/usage`):**
  - `GET /api/usage` now includes `remaining_pct` and `window_seconds` (honoring explicit collector durations and inferring standard 5h / daily / weekly / monthly window lengths when omitted) alongside `used_pct`.
  - The usage gauge pill and breakdown popover now default to showing **quota remaining** (e.g., `24% left`, header pill summarizing the tightest remaining quota across fresh visible providers), with a per-device **Display** selector (`Quota remaining` / `Quota used`) in the Customize panel.
  - Added a strict-CSP-clean (zero inline styles) vertical red steady-pace marker across each active quota bar plus a signed delta readout (`−26%` vs pace / `+15%` reserve) and explanatory hover tooltip so over-pace burn is immediately visible relative to time remaining in the window.

## 0.1.46 — 2026-12-04

### Added

- **Non-disturbing resizable file preview & mini-browser drawer:**
  - Clicking a built-in realm file path (`⌘`/`Ctrl+Click` on desktop, **Preview** on touch, **Preview file** in Reader Split or Quick Actions) inside Single Terminal or Desktop Workspace now opens a lightweight top-layer `popover="manual"` overlay drawer (`FilePreviewDrawer`) anchored below the top header bar — leaving header controls, live terminals, control leases, and terminal geometry (`RESIZE_REQUEST` count = 0) completely undisturbed.
  - Supports half-and-half and custom side-by-side workflows with **45% / 50% / 70%** width presets, a smooth pointer/keyboard drag resize handle (`30%`–`85%`), a **Flip** side toggle (`left` / `right`), per-device preference persistence in `localStorage`, automatic full-screen sheet layout below `720px`, and an **Open ↗** link that opens the live location in a new `/file` tab.
  - In multi-pane Workspaces, clicking a file path automatically docks the drawer on the opposite horizontal half from the triggering pane until the operator explicitly flips sides; a shared **Files** button in the Workspace header (and Single Terminal toolbar when built-in file browsing is enabled for the active realm) toggles browsing anytime.
  - Strict focus & `Escape` isolation: opening from a terminal click does not steal terminal focus, keys typed inside the drawer never leak to xterm, and pressing `Escape` closes the drawer only when focus is inside the drawer (otherwise reaching terminal applications such as Vim untouched).

### Deprecated

- `front.file_preview_url` (external file-previewer redirect) is deprecated in favor of built-in per-realm `file_browser` configuration; it remains supported as a fallback when a realm does not enable `file_browser`.

## 0.1.45 — 2026-12-04

### Added

- **Built-in realm-scoped read-only file browser and preview (`GET /api/files/*`, `/file`):**
  - Operators can opt each realm into built-in file browsing via `file_browser: { enabled: true, roots: [{ label, path }] }` in host/broker config (rejecting `/` and virtual kernel filesystems such as `/proc`, `/sys`, and `/dev`, with configurable `max_preview_bytes`, `max_download_bytes`, and `max_entries`).
  - Each realm broker enforces filesystem confinement through Go's `os.OpenRoot` (`openat2` / `RESOLVE_IN_ROOT` semantics), refusing symlinks escaping configured roots, FIFOs/device nodes (`O_NONBLOCK` + `fstat` checks), and oversized reads, streaming bounded 32 KiB frames over the existing broker AF_UNIX socket.
  - The front door exposes authenticated, same-origin-guarded `GET /api/files/{roots,stat,list,raw}` endpoints with `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, `Cross-Origin-Resource-Policy: same-origin`, `Content-Security-Policy: default-src 'none'; sandbox`, magic-byte raster image detection (`image/png`, `image/jpeg`, `image/gif`, `image/webp` only), and forced `application/octet-stream` downloads for HTML, SVG, binary files, and explicit downloads.
  - Added the standalone `/file` route (CSP-strict, zero terminal WebSockets or control leases) with realm selection, root-clamped clickable breadcrumbs, filterable flat directory listings, line-numbered text/code preview with `#Lstart[-Lend]` highlighting, a zero-dependency XSS-safe Markdown rendered/raw toggle, inline raster image preview under `img-src 'self'`, binary download fallback, Copy path, Copy contents (disabled when truncated), and Download.
  - Realms advertising `file_browser` automatically route terminal Unix paths and `file://` links to same-origin `/file?realm=...` (taking precedence over `front.file_preview_url`, which remains as a fallback when built-in file browsing is not enabled for a realm) and expose a `Files` entry link in the Dashboard header.

## 0.1.44 — 2026-12-04

### Changed

- **Quiet modifier-gated terminal link hover:** Removed the floating hover tooltip that overlaid terminal rows on ordinary mouse movement. Plain mouse hover now stays completely quiet and never intercepts `Escape` from terminal applications. Holding `⌘` (macOS) or `Ctrl` (Linux/Windows) activates link underlines, pointer cursor, and a non-obstructive single-line destination readout in the pane toolbar chrome (updated live on modifier key press/release without moving the pointer).
- **Multi-account & stale-resilient agent usage gauge (`GET /api/usage`):**
  - Provider IDs now derive from the `<id>_current.json` filename stem so multi-account snapshot files (e.g. `claude-work_current.json` alongside `claude_current.json`) coexist without colliding on `provider`.
  - Staleness prefers `_usage_updated_at` (last successful reading) over `ts` (last poll attempt) and honors explicit `stale: true` with closed refresh-status reasons (`awaiting_refresh`, `rate_limited`, `refresh_failed`, `network`) on `status: "ok"` snapshots, removing brittle error-string substring heuristics that could mislabel rate-limited or deferred refreshes as `"Session expired"`.
  - The header pill's peak-usage summary now prefers fresh providers over stale providers so a stale reading never hides an active provider's utilization.

### Fixed

- **Desktop link click modifier release:** Checking `⌘`/`Ctrl` on `mousedown` only (rather than also requiring it held through `mouseup`) ensures releasing the modifier slightly before releasing the mouse button still opens the clicked link.

## 0.1.43 — 2026-12-04

### Added

- **Optional minimalistic agent usage gauge (`GET /api/usage`):**
  - Operators can point `front.usage_gauge_dir` at a read-only directory of `<provider>_current.json` snapshots (supporting both flat `session`/`weekly` and extensible multi-window schemas). The front door enforces regular-file-only bounded reads (refusing symlinks and oversized files), computes staleness honestly, maps errors to a closed safe vocabulary without leaking internal paths/details, and advertises availability via `GET /api/capabilities` plus a server-injected `<meta name="persea-usage-gauge" content="1">` tag. Unconfigured deployments hide the gauge completely and issue zero requests.
  - Added a compact, CSP-clean header pill and top-layer native `popover="auto"` breakdown panel (using progressive CSS Anchor Positioning and native `<progress>` meters with zero inline styles) in both the Dashboard and Desktop Workspace headers, with per-device customization (show/hide providers, reorder, and highest-usage vs. pinned summary mode) persisted in `localStorage`.

## 0.1.42 — 2026-12-04

### Added

- **Optional external file-previewer links (`file://` and absolute Unix paths):** Operators can configure `front.file_preview_url` (strictly validated as an `https://` endpoint and advertised via `GET /api/capabilities` plus a server-injected document `<meta>` tag with zero extra boot requests) to make `file://` OSC 8 hyperlinks, literal `file://` URIs, and absolute Unix file paths (including `:line`, `:line:col`, `#Lstart-Lend`, and soft-wrapped multi-line paths) previewable in a new tab across the live terminal, history backdrop, Reader Split, Frozen Select, and Quick Actions. On touch devices, **Copy path** copies the raw Unix path to the local device clipboard. Unconfigured deployments leave file links completely disabled.

### Changed

- **Lighter, seamless multi-workspace switching:** Expanded the workspace Cool Pool LRU budget from 1 to 4 recently visited workspaces (up to 24 parked panes, still releasing server control leases immediately on departure and manually releasable via `×`), suppressed transient `"Reconnecting… (attempt 1)"` chrome during fast Cool Pool delta catch-up (falling back cleanly to honest reconnecting status after 800 ms or on attempt 2+), and added a cached-inventory freshness guard before reusing unconsumed handles on cold workspace switches.

### Fixed

- **TUI box-border URLs and OSC 8 hover cleanup:** Excluded Unicode box-drawing characters (`U+2500`–`U+257F`) from literal URL matching so URLs adjacent to TUI borders (`│https://…│`) never swallow border glyphs, and cleared stale OSC 8 hover tooltips immediately when the pointer moves outside the link range.

## 0.1.41 — 2026-12-04

### Added

- **Clickable terminal URLs across live viewport, history backdrop, Reader Split, and Frozen Select:**
  - Added a shared, pure HTTP(S) URL resolver (`ui/src/terminal_links.ts`) operating across xterm's buffer and frozen Select snapshots that stitches soft-wrapped multi-line URLs (`isWrapped === true`, including across the history-to-live `baseY` seam and trailing empty margin cells before wrapped wide glyphs), respects wide/combining/concealed cells, trims unbalanced trailing punctuation while preserving balanced parentheses and IPv6 literals, rejects over-budget truncated candidates, and strictly allows only validated `http:`/`https:` URLs (no control chars, backslashes, or non-HTTP schemes).
  - Added live OSC 8 hyperlink support (`linkHandler` with `allowNonHttpProtocols: false`), giving explicit OSC 8 destinations precedence over literal text while showing the actual validated destination in the hover tooltip.
  - Added per-pane pointer-transparent underline highlights across all four views, a viewport-clamped hover tooltip (`role="tooltip"`, dismissible via `Escape` without exiting Select or Reader Split), desktop `⌘+Click` (macOS) / `Ctrl+Click` (Linux/Windows) activation owned cleanly across press and release (verifying the same destination on release, cancelling on drag, sending zero mouse-reporting bytes, and always opening in a new tab with `noopener,noreferrer`), an out-of-flow mobile touch action pill (**Open ↗**, device-local **Copy**, **Dismiss** with compatibility-click guarding), and keyboard-reachable **Open link ↗** actions when a selection resolves to a single HTTP(S) URL.

## 0.1.40 — 2026-12-04

### Added

- **Multi-workspace top tab strip with visual distinction & custom ordering:**
  - Replaced the fixed two-item quick-link cap with a diffed, responsive workspace tab strip (`<nav class="ws-workspace-strip">`) displaying as many saved workspaces as fit cleanly in stable order, highlighting the active workspace in-place (`aria-current="page"` and bottom accent bar) with a synthetic leading tab for `#scratch` workspaces and an rAF-coalesced `ResizeObserver` that folds overflow tabs into a `+N ▾` switcher badge while keeping the active tab visible.
  - Visually separated workspaces from terminal sessions: workspace tabs render as architectural flat tabs with miniature layout wireframe glyphs (no circular green session dots), while pane controls retain distinct `999px` capsule styling with live status dots.
  - Added per-browser custom workspace ordering (`localStorage` `persea-ws-order-v1`) via `↑`/`↓` reorder controls, **Reset order**, and polite status announcements in the Workspace Switcher popover, and fixed `upsertWorkspaceRecord` to preserve canonical server sort order.
- **Direct workspace open on Dashboard click & same-tab reload (Option C):**
  - Clicking a saved workspace from the Dashboard or reloading a live saved workspace in the same visible tab now opens panes directly without stopping at the landing card (`claimIntent: true`, `allowAdopt: false`).
  - Unadopted (`adoptable`) sessions are never auto-adopted on direct open; instead they render an explicit in-pane **Enable session** affordance (`adopt_required`). Cold URLs, new tabs, `Ctrl`/`Cmd`-clicks, bare hash edits, Back/Forward navigations, hidden tabs, and `#scratch` reloads remain on the landing card with zero WebSockets.
- **Pane-header `Switched` badge:**
  - Switched panes now display a `Switched` badge directly inside `.ws-cell__header` so `Save switch` stays grounded even when the top-bar pane picker is hidden.

### Changed

- **Contextual desktop pane capsules:**
  - Hidden the redundant top-bar pane picker while unzoomed on fine-pointer desktops (since panes are directly visible below). Maximizing a pane collapses inactive workspace tabs and reveals rounded pane capsules (`1`–`6`) inline beside **Restore grid**; coarse touch devices keep inline capsules (`>= 44px`), and `Alt+Shift+F6` opens a transient quick-picker overlay with `1`–`6` index badges and safe focus restoration.

### Fixed

- **DEC Mode 2026 synchronized output scroll-backdrop deferral & `DECRQM` reply suppression:**
  - Deferred `syncNativeScroll`, `scheduleLiveScrollSync`, and `handleXtermScroll` while `@xterm/xterm`'s `synchronizedOutputMode` is active (flushing on `CSI ? 2026 l` or xterm's 1 s `onRender` fallback) so `TerminalHistoryBackdrop` and the native scroll range never shift mid-frame against a frozen live grid.
  - Consumed `DECRQM` (`CSI ? Ps $ p` / `CSI Ps $ p`) in xterm's parser so browser terminals attached over tmux control mode do not emit duplicate or late `$y` replies into the pane's stdin alongside tmux's own replies (leaving `DSR`, focus, and mouse reporting untouched).
- **Keyboard pane-picker event handling:**
  - Stopped `keydown` propagation on handled keys inside `handlePickerKeyDown` so replacing pill DOM nodes during `Z` (zoom focused pill), `U` (undo), `W` (open switcher), or `Escape` can never bubble to the header handler and double-toggle, and enabled `Alt+Shift+F6` → `W` on single-pane workspaces.
- **Pane-pill CSS specificity:**
  - Raised `.ws-workspace-header button.ws-pane-pill` selector specificity so generic header button resets no longer flatten pane pills into rectangular buttons.
- **Broker inventory selector deduplication:**
  - Deduplicated configured labels pointing to the exact same tmux server selector within a single broker `inventory` RPC so alias labels read the tmux server once while still projecting each label's visibility, authority, and shared hidden-shadow probe budget independently (eliminating 64-selector RPC budget overruns under `tmux 3.8` and CI CPU contention).

### Documentation

- Updated `README.md` and `ui/workspaces.md` for the multi-workspace tab strip, custom ordering, contextual pane capsules, direct reload/Dashboard open, and tmux 3.7+/3.8 Mode 2026 guidance.

## 0.1.39 — 2026-12-03

### Added

- **Instant non-blocking workspace switching with bounded Cool Pool:**
  - Switching between saved workspaces on desktop now commits the destination layout, URL, title, and keyboard focus synchronously without waiting on `/api/workspaces` or `/api/inventory` round-trips (which reconcile quietly in the background with generation guards).
  - Non-overlapping panes from the departing saved workspace park in a bounded, session-identity-keyed Cool Pool (up to 1 previous workspace / 6 panes, desktop-only): controllers suspend immediately to release server `control` leases (keeping live sockets strictly within the 6-pane cap and avoiding cross-device `lease_held` conflicts) while retaining the rendered xterm DOM, scrollback buffer, saved scroll anchor, unsaved working layout, and `resumePoint`.
  - Returning to a pooled workspace paints the terminal buffer at 0 ms with zero `"Attaching"` overlay flash, restores the exact scrolled-up reading position, and catches up over `persea-resume.` delta streaming without resizing tmux.
  - The Workspace Switcher marks cached workspaces with a **Ready** pill and a one-click `×` button to release cached panes on demand.
- **Per-pane Maximize icon button & contextual top-bar Restore:**
  - Added a trailing expand/compress icon button inside each pane header on multi-pane desktops (hidden on single-pane workspaces, in Edit mode, and on coarse touch pointers): clicking it on any pane focuses and maximizes that pane in one click, and clicking again restores the grid. Double-clicking a header pane pill also toggles maximize.
  - On desktop, the top-bar **Maximize** button now stays hidden while unzoomed and appears contextually as **Restore grid** while a pane is maximized (coarse touch tablets keep the top-bar **Maximize** button at `>= 44px`).

### Changed

- **Tighter desktop chrome vertical density:**
  - Unified workspace chrome height and gutter tokens (`--ws-bar-h: 36px`, `--ws-pane-bar-h: 32px`, `--ws-pane-lead`, `--ws-pane-trail`) so desktop workspace headers tighten from `44px` to `36px`, pane headers tighten from `44px` to `32px` with compact `24px` controls and single-line session pills, and standalone desktop `/terminal` toolbars tighten to `~40px` (`30px` controls), reclaiming vertical terminal space while keeping `@media (pointer: coarse)` touch targets at `>= 44px`.
- **Left-hand `Edit` placement & non-refitting floating Edit overlay:**
  - Moved the workspace **Edit** button (`✎ Edit`, collapsing its label below `1020px`) and scratch **Save as workspace** button directly beside the workspace switcher trigger on the left-hand side of the workspace bar.
  - Converted the desktop **Edit workspace** panel into a non-modal floating overlay anchored below the left-hand header so opening or closing Edit never shrinks live terminal viewports or triggers font refits, while keeping live split dividers interactive alongside it (coarse touch devices retain the docked in-flow drawer).

### Fixed

- **Scroll-anchor preservation across DOM reparenting:** Saved and synchronously restored terminal scroll anchors around DOM moves (pane swaps, 5-zone docking, splits, `/terminal` → scratch promotion, overlapping workspace switches, and Cool Pool returns) so browser `scrollTop = 0` resets on reparented elements never lose a scrolled-up reading position.
- **History-backdrop eviction synchronization:** Ensured `renderHistoryBackdrop()` runs `syncEvictionOffset()` before synchronizing rows so theme updates, scroll callbacks, and history drag selections cannot pin rows under a stale `evictionOffset` during full-buffer streaming.
- **Coarse-pointer fit-chip & header button touch targets:** Fixed CSS cascade ordering so `.persea-unified-fit-chip__dismiss` and workspace header buttons stay `>= 44×44px` on `@media (pointer: coarse)` devices.

### Documentation

- Updated `README.md`, `ui/workspaces.md`, and refreshed `docs/images/workspace-desktop.png` and `docs/images/switcher-light-desktop.png` for the tighter desktop chrome, left-hand `Edit` button, per-pane maximize control, and instant Cool Pool workspace switching.

## 0.1.38 — 2026-12-02

### Fixed

- **Scroll-stable copy, focus, protocol replies, and Select-mode exit:**
  - Stopped `xterm.onData` and `xterm.onBinary` from unconditionally snapping a scrolled-up viewport back to the bottom on non-typing terminal traffic (`DECSET 1004` focus-in/focus-out `\x1b[I`/`\x1b[O`, SGR/X10/URXVT/binary mouse tracking reports, and automated terminal query replies such as DA1/DA2, DSR/CPR, DECRQM, XTWINOPS, OSC color replies, and DECRQSS) or on refused/sealed input, while keeping synchronous physical keystrokes (`onKey`) and user paste/typing snapping cleanly to the live prompt. Copying scrolled-up text and switching windows, menus, or workspace panes no longer jumps back to the bottom.
  - Preserved `Select` overlay scroll position back onto the live terminal viewport when exiting frozen selection mode after copying or dismissing (while continuing to follow the live tail when the operator started and stayed at the bottom).
  - Added desktop `Ctrl+Shift+C` rich+plain copy when a terminal selection is active (with zero scroll jump and zero terminal input), wired native `copy` events for Reader Split selections and standalone non-editable focus targets, hardened cross-boundary `Shift+Click` extension after live→history drags, and set `overflow-anchor: none` on `.persea-unified-scroll` and `.persea-unified-reader__scroll`.
- **Workspace UI polish:**
  - Tucked transient toasts inside workspace cells near the top edge of the pane rather than floating mid-output below the folded cell header.
  - Widened `.ws-workspace-switcher__trigger` so `Scratch workspace [Unsaved] ▾` displays untruncated on desktop screens.
  - Refined spacing between the active-pane indicator dot and the docking drag grip (`⋮⋮`) and added an explicit `aria-label` on the grip.

### Documentation

- Updated `README.md`, `ui/scrollback.md`, and refreshed `docs/images/workspace-desktop.png` and `docs/images/switcher-light-desktop.png` to reflect fluid workspaces, scratch promotion, docking, Reader Split, and scroll-stable copy ergonomics.

## 0.1.37 — 2026-12-02

### Added

- **Seamless desktop `/terminal` → scratch workspace promotion (`#scratch=<id>`):**
  - Added a swappable `UnifiedPaneHostPolicy` seam, in-document DOM reparenting (`reparentTo`), and exclusive promotion arbitration (`tryLockForPromotion`) across `UnifiedPaneController`, `UnifiedTerminalPage`, and `SessionSwitcherView` so splitting another session from a desktop `/terminal` Session Switcher (**Split right** `◫` or **Split below** `⬓`) promotes directly into `/workspace?engine=unified-dev#scratch=<id>` while preserving the original terminal's exact live WebSocket, buffer, and `SnippetService` with zero reconnect, zero tmux resize (`RESIZE_REQUEST` / `/api/session-refits`), and single `pagehide`/`pageshow` lifecycle ownership.
  - Added strict `#scratch=<id>` route parsing and typed refusals (`fragment_conflicting_keys`, `scratch_invalid`, `scratch_unavailable`), tab-scoped `sessionStorage` persistence (`persea-workspace-scratch-v1:<id>`) with honest quota-failure notices, and an honest reload landing card (**Reopen**, **Save as workspace**, **Discard**) that never auto-attaches.
  - Added one-click live **Save as workspace** in scratch workspace headers (with suggested name, conflict handling, divider/docking lock during save, and chrome focus veto so committing siblings never steal typing), converting `#scratch=<id>` into durable `#name=<name>` via a single `POST /api/workspaces` and removing the tab scratch entry with zero reconnect and zero resize.
  - Added **+ New scratch** to the `/workspace` Workspace Switcher to spin off a temporary scratch workspace from the active pane with zero reconnect, plus automatic in-place switched-pane reconciliation inside scratch workspaces.
  - Added a single document-level `popstate` route owner across `/`, `/terminal`, and `/workspace` and replaced outgoing `/terminal` history entries with handle-free passive `unifiedAdoptURL` links before pushing scratch, ensuring browser Back and Forward never steal control leases or strand live terminals under another route.
  - Kept multi-pane promotion gated strictly to desktop posture (hidden on phones) and verified handle-to-incarnation bindings before promoting.

### Testing notes

- Verified UI typecheck, production build, `npm test` (including expanded `workspace_url.test.ts` and `unified_pane_controller.test.ts`), `ci_reachability.cjs`, `go vet ./...`, Go workspace tests, and dual-engine Chromium + WebKit browser gates (`run_workspace_ux_browser.cjs` including Section 14 promotion/scratch/Save-as/Back-Forward/quota/focus/phone-gating coverage, `run_workspace_layout_browser.cjs`, `run_workspace_runtime_browser.cjs`, `run_dashboard_contract_browser.cjs`, `run_terminal_position_browser.cjs`, `run_session_menu_browser.cjs`, `run_alias_browser.cjs`, `run_view_disclosure_browser.cjs`, `run_terminal_topbar_browser.cjs`, `run_terminal_interaction_browser.cjs`, `test:selection-input-browser`, `test:terminal-controls-browser`, `run_session_switch_browser.cjs`, `run_unified_reopen_browser.cjs`, and `run_unified_ergonomics_browser.cjs` across all eight themes).

## 0.1.36 — 2026-12-02

### Added

- **Direct 5-zone workspace pane docking & Switcher split actions:**
  - Added atomic key-based pane relocation (`moveLeaf`, insert-before `splitLeaf`, `legalDockZones`) and pointer-driven 5-zone docking (**Left**, **Right**, **Top**, **Bottom** split and **Center** swap) from both cell drag grips (`⋮⋮`) and header pane pills on fine-pointer desktops — with legal-zone-only CSS drop previews (zero inline styles), `Escape` cancel, zero reconnects, and zero `RESIZE_REQUEST` or `/api/session-refits` traffic.
  - Added per-direction **Split right** (`◫`) and **Split below** (`⬓`) buttons beside eligible sessions in workspace pane Session Switchers so operators can split live sessions into a workspace in one click, automatically hiding any axis that would violate the depth limit.
  - Extended the `Alt+Shift+F6` workspace keyboard picker with `R` (toggle **Reader split**), `S` / `Shift+Arrow` (swap panes), and `U` (Undo).
- **Unlocked desktop dividers, per-device sizing & opt-in Fit width chips:**
  - Unlocked workspace split dividers outside Edit mode on fine-pointer desktops, coalescing high-frequency `ResizeObserver` font refits to one animation frame and persisting per-device divider weights quietly in `localStorage` (with a per-seam **Reset sizes** button in **Edit workspace** and full graceful degradation when storage is blocked).
  - Added a strictly opt-in, dismissible **Fit width** chip on narrow workspace cells clipping horizontally at the 9 px font floor, invoking explicit width refit only on operator tap without ever auto-resizing tmux.
- **One live working tree with Undo, Revert & bounded hidden tombstones:**
  - Unified live workspace docking, switcher splits, and **Edit workspace** onto one live working tree with **Save layout**, **Undo**, and **Revert** controls in the header and full Undo-stack rollback on editor Cancel.
  - Parked removed live panes in bounded hidden tombstones (strictly enforcing `visible + connecting + parked <= 6`, pausing idle detached layout loops, and tracking consumed handles across mounts, switches, and identity remints) so accidental removals followed by **Undo** or **Cancel** restore the exact live socket with zero reconnect.
- **In-pane Reader Split (same-session dual-view):**
  - Added a toggleable full-buffer (`0 .. length - 1`) read-only **Reader Split** inside the unified terminal (accessible via **Quick actions** or `Alt+Shift+F6` → `R`) powered by `TerminalHistoryBackdrop` with zero additional WebSocket, zero broker lease overhead, and zero tmux resize.
  - Supports independent scrolling with live-tail preservation, boundary-crossing row finalization across `baseY`, eviction-safe scroll anchoring and burst-eviction selection invalidation, normal-buffer readability during alternate-screen programs (`Reader · normal buffer`), resizable **Top** / **Side** orientation, accessible DOM rows, mouse/wrapped-word/triple-click/`Shift+Click` and keyboard range selection (`Shift+Arrow`/`PageUp`/`PageDown`/`Home`/`End`, `Cmd`/`Ctrl+A`), and plain + styled rich-HTML copy (masking ANSI SGR 8 concealed text).

### Testing notes

- Verified UI typecheck, production build, `npm test` (expanded `workspace_model.test.ts` and `terminal_rich_copy.test.ts`), `ci_reachability.cjs`, `go vet ./...`, Go workspace tests, and dual-engine Chromium + WebKit browser gates (`run_workspace_ux_browser.cjs`, `run_workspace_runtime_browser.cjs`, `run_workspace_layout_browser.cjs`, `run_dashboard_contract_browser.cjs`, `run_terminal_position_browser.cjs`, `run_session_menu_browser.cjs`, `run_alias_browser.cjs`, `run_view_disclosure_browser.cjs`, `run_terminal_topbar_browser.cjs`, `run_terminal_interaction_browser.cjs`, `run_selection_input_browser.cjs`, `run_terminal_controls_browser.cjs`, `run_session_switch_browser.cjs`, and `run_unified_ergonomics_browser.cjs` across all eight themes).

## 0.1.35 — 2026-12-02

### Added

- **Handle-free session links & read-only mirror (`mode=observe`):**
  - Converted every row in the in-terminal **Session Switcher** and every **Open** action on the Dashboard into a real handle-free `<a href>` link (`/terminal?engine=unified-dev#engine=unified-dev&adopt=1&...`), so right-click **Open in new tab/window**, middle-click, `Cmd`/`Ctrl`-click, and **Copy link** work natively without embedding expiring one-time handles. Plain left-click and keyboard `Enter` continue to switch in place or open inline in one step.
  - Passive handle-free arrivals no longer auto-displace an active controller on `lease_held`: instead they stop cleanly and offer **Take control here** and **Watch read-only** (which mints a fresh `observe` handle from live inventory).
  - Read-only mirror tabs (`mode=observe`) render a **Read-only** badge and an explicit **Take control** link in the toolbar, stream replay and live output without disturbing the active controller, emit zero `INPUT`, `RESIZE_REQUEST`, `MODE_REQUEST(CONTROL)`, `PERSEA-INPUT-RESUME`, or `/api/session-refits` traffic, and stay scroll-stable when receiving terminal queries or local keystrokes.
  - Right-clicking the **Current** row or a sibling-live **In pane** row in the Session Switcher targets a read-only mirror; plain-clicking a sibling-live row inside a workspace focuses that pane instead of displacing its control lease.
- **In-place Workspace Switcher & cross-workspace navigation:**
  - Upgraded the workspace header title into an interactive **Workspace Switcher** (`<name> ▾`) with search, miniature layout diagrams, real `<a href>` links for every saved workspace, space-permitting quick-switch links on wide screens, and ambient activity indicators derived from the existing inventory refresh.
  - Switching workspaces in place resolves destination leaves against one fresh inventory snapshot, reuses matching live sockets by exact `(incarnation, mode)` without reconnecting or resizing tmux (including panes switched in place earlier), tears down departed panes cleanly, carries full incarnation authority on adoptions, and guards transitions with a monotone navigation generation so late responses never overwrite a newer workspace.
  - Bare URL hash edits and browser Back/Forward on `/workspace` now tear down departed panes and render the destination workspace's landing card without auto-attaching.
  - Added a lazy-loaded **Sessions | Workspaces** toggle to the single-terminal Session Switcher and wired `W` inside the `Alt+Shift+F6` workspace header picker to open the Workspace Switcher directly.
- **History & cross-boundary `Shift+Click` selection extension:**
  - Desktop `Shift+Click` (and `Shift+Click+Drag`) now extends terminal selections across normal-screen scrollback history rows and across the history/live boundary in both directions while keeping a persistent directional anchor across backward/forward extensions, respecting Alt-column and double/triple-click precedence, clamping on ring eviction, and emitting zero mouse-reporting bytes when mouse tracking is active.

### Changed

- **Portable monospace font stack in rich-text copy (`text/html`):** Replaced unportable CSS system font aliases (`ui-monospace`, `SFMono-Regular`) in rich-text clipboard HTML with a concrete cross-platform monospace stack (`Menlo, Consolas, DejaVu Sans Mono, Liberation Mono, Monaco, monospace`) while preserving concrete caller fonts, fixing proportional sans-serif fallback when pasting into rich-text editors such as Apple Notes.

### Testing notes

- Verified UI typecheck, production build, `npm test` (including expanded `terminal_rich_copy.test.ts` and `terminal_interaction_contract.test.ts`), `ci_reachability.cjs`, `go vet ./...`, and dual-engine Chromium + WebKit browser gates (`run_workspace_ux_browser.cjs`, `run_terminal_position_browser.cjs`, `run_session_menu_browser.cjs`, `run_session_switch_browser.cjs`, `run_dashboard_navigation_browser.cjs`, `run_dashboard_redesign_browser.cjs`, `run_dashboard_cohesion_browser.cjs`, `run_pwa_landing_browser.cjs`, `run_clipboard_browser.cjs`, `run_scrollback_controls_browser.cjs`, `run_view_disclosure_browser.cjs`, `run_terminal_controls_browser.cjs`, `run_terminal_touch_browser.cjs`, `run_workspace_runtime_browser.cjs`, and `run_unified_ergonomics_browser.cjs` across all eight themes).

## 0.1.34 — 2026-12-01

### Changed

- **Streamlined Workspaces editing on the Dashboard and inside live workspaces:**
  - **Dashboard inline workspace card editor:** Opening **Edit** on a saved workspace card now combines workspace rename, one-click session checkboxes (output-sorted, including offline saved members marked `offline` so stale panes can be unchecked immediately), starter layout presets with a live labeled miniature diagram preview, and description/tags fields into a single form with one **Save changes** commit and a dirty-aware **Reset** control. Existing pane roles, alias hints, and `on_missing` policies are preserved on save, and background inventory refreshes preserve in-progress edits.
  - **Live `Edit workspace` drawer:** Replaced the unsorted add-pane dropdown with a one-click, output-sorted `Sessions (N/6)` checkbox strip beside the live preview and layout presets; added one-click `←` / `→` pane reorder controls; removed the redundant `Set label` button in favor of live label editing with immediate refusal feedback; tucked targeted per-pane `Replace` / `Split beside` / `Split below` controls under a compact **Split or replace…** disclosure; added collapsible **Description & tags** editing inline; and wired `Enter` (non-IME) to save and `Escape` to cancel cleanly.
- **Resize drag-selection hardening:** Ending an in-progress history-to-live pointer drag cleanly during terminal geometry resizes prevents stale selection state from carrying across geometry transitions.
- **Refreshed README, screenshots, and component documentation:**
  - Promoted the hero multi-pane workspace view above the fold in `README.md`, updated feature highlights for full-height scrollback fill, adaptive rich-text copy, inline workspace editing, broker-restart recovery, and on-demand switcher previews.
  - Regenerated all five documentation screenshots from the current UI bundle and added a new **Rosé Pine Dawn** light-theme screenshot demonstrating the output-sorted session switcher and inline ANSI preview (`docs/images/switcher-light-desktop.png`).
  - Updated `ui/workspaces.md` for inline Dashboard editing and the streamlined `Edit workspace` drawer, and refreshed `ui/clipboard.md` for the current composer controls and adaptive rich-text HTML copy.

### Testing notes

- Verified UI typecheck, production build, `npm test`, `ci_reachability.cjs`, and dual-engine Chromium + WebKit browser gates (`run_workspace_ux_browser.cjs`, `run_workspace_runtime_browser.cjs`, `run_dashboard_navigation_browser.cjs`, `run_dashboard_redesign_browser.cjs`, `run_dashboard_cohesion_browser.cjs`, `run_pwa_landing_browser.cjs`, `run_unified_ergonomics_browser.cjs`, and `run_terminal_position_browser.cjs`), including new browser tests covering Dashboard inline session/layout/metadata edits, live 1-click pane toggle and `←` reorder, and `Escape` cancel.

## 0.1.33 — 2026-12-01

### Added

- **Full-height normal-screen scrollback fill:** When a tmux session has fewer rows than the browser viewport (for example, a short grid viewed on a tall portrait phone or large desktop window), Persea Terminal now fills the viewport above the pinned live terminal grid with retained normal-screen scrollback automatically — without resizing tmux, changing `terminal.rows`, or duplicating VT parsing.
  - Scrolling remains native and seamless across the history/live boundary, preserving reading anchors as older rows evict and keeping full-screen alternate-screen programs strictly boxed at `cols × rows` with zero scrollback bleed-through.
  - Desktop mouse drag selection works across the history/live boundary in both directions alongside double- and triple-click selection and rich-text HTML/plain copy, while clicking history rows never transmits spurious SGR mouse-reporting bytes to live applications.
  - Mobile touch scrolling and long-press **Select** entry work across history rows, and entering frozen **Select** preserves the exact visible pixel offset across tail, row-boundary, and mid-row positions.
- **Automatic recovery from `unified_unavailable` after broker restarts:** When an open or long-inactive terminal tab loses its session-broker attachment with `unified_unavailable` (for example after a local broker restart while the front door stayed running), the transport now drops its stale source binding, re-verifies the pinned session incarnation through live inventory, and re-adopts cleanly when the session is still alive and `adoptable` — without operator intervention. If the session is genuinely blocked (e.g., multi-pane or multi-window), the notice stops retrying cleanly and now offers a manual **Reconnect** action once the block clears.

### Changed

- **Cleaner rich-text copy (`text/html`) matching native terminal emulators:** Removed the terminal canvas `background-color`, hardcoded default foreground `color`, and shrunk fixed pixel `font-size` from rich-text HTML `<pre>` blocks, and switched to `white-space: pre-wrap`. Pasting into dark- or light-mode rich-text apps (such as Apple Notes, Mail, Google Docs, Word, or Notion) now blends cleanly onto the destination canvas at native readable size with proper line wrapping while keeping bold, italic, underlines, ANSI/RGB accent colors, and explicit highlight/inverse backgrounds intact.
- **Top-bar Quick actions and Composer SVG icon parity:** Replaced the tiny Unicode `☰` and `✎` glyphs in the terminal top bar with crisp 20×20 px SVGs matching the Paste icon's visual weight and alignment while preserving button height, typography, and touch targets.
- **In-terminal session switcher & workspace overlay polish:**
  - Pinned the switcher row order while the menu is open so background output updates cannot shuffle rows mid-pointer, re-sorting on the next open or explicit sort toggle.
  - Preserved closed-preview scrollback/output freshness by invalidating stale cached previews whenever session metadata changes while closed, and added an inline `"Refreshing preview…"` status that preserves inner scroll position during manual refreshes.
  - Tightened keyboard handling with innermost-first `Escape` unwinding (preview → search query → popover), IME composition guards, hardened `Enter` single-target switching, focus restoration, and stable WAI-ARIA sort button semantics.
  - Elevated open workspace popovers above focused sibling panes (`z-index: 25`), added automatic viewport-aware horizontal alignment (`data-workspace-align="start"`) so narrow leftmost panes never clip past the viewport edge, improved Rosé Pine Dawn current-row activity contrast, and restricted tap activation mouse/pointer presses to primary buttons without breaking multi-touch controls.

### Testing notes

- Verified UI typecheck, build, unit/contract suites (`npm test`, `ci_reachability.cjs`), Go `vet`, and dual-engine Chromium + WebKit browser suites (`run_terminal_position_browser.cjs` + 9/9 mutation suite, `run_unified_scroll_geometry_browser.cjs`, `run_scrollback_controls_browser.cjs`, `run_unified_reopen_browser.cjs`, `run_reconnect_outage_browser.cjs`, `run_session_menu_browser.cjs`, `run_session_switch_browser.cjs`, `run_terminal_controls_browser.cjs`, `run_terminal_touch_browser.cjs`, `run_terminal_topbar_browser.cjs`, `run_terminal_interaction_browser.cjs`, `run_selection_input_browser.cjs`, `run_view_disclosure_browser.cjs`, `run_unified_ergonomics_browser.cjs`, `run_workspace_ux_browser.cjs`, `run_workspace_runtime_browser.cjs`, `run_dashboard_cohesion_browser.cjs`, `run_dashboard_redesign_browser.cjs`, `run_alias_browser.cjs`, `run_loading_state_browser.cjs`, `run_typing_pause_browser.cjs`, `run_pwa_landing_browser.cjs`, `run_dashboard_navigation_browser.cjs`, `test:alternate-screen-browser`, `test:slow-link-private-stack`, `test:width-refit-private-stack`, and `run_clipboard_browser.cjs`).

## 0.1.32 — 2026-11-30

### Added

- **On-demand inline preview inside the in-terminal session switcher:** Every non-current session row (including blocked sessions) now offers a 44×44 px focus-neutral **Preview** eye button that expands a single-open inline accordion drawer below that row. Previews are fetched strictly on demand via `GET /api/session-previews` (zero passive prefetching or background polling, respecting the front-door cache and token bucket, never attaching, resizing, or sending input), render ANSI-colored tail output in the active terminal theme with dimensions/capture time and an explicit `↻` Refresh control, and automatically abort and clear when switching previews or closing the popover.
- **Switcher keyboard shortcuts:** Pressing `Enter` in the switcher's search input immediately switches when a single selectable non-current session matches, and `Escape` unwinds cleanly (clear non-empty search → collapse open preview → close the popover).

### Changed

- **In-terminal session switcher default output ordering & freshness hierarchy:**
  - Switched the terminal session menu to default-sort by latest output descending (`⇅ Output` / `⇅ Name` self-documenting toggle with favorites first and natural name tie-breaking, matching the Dashboard with zero extra requests).
  - Opening the switcher in Output order starts at the top so pinned favorites and freshly active sessions appear immediately, while Name order continues scrolling the current session into view inside the popover without disturbing outer scroll.
  - Surfaced compact relative time since last output (`now`, `1m`, `12m`, `2h`, `3d`) across selectable, current, and blocked rows with contrast-safe freshness tiers (`< 2m` active pill, `2m–30m` recent, `> 30m` muted idle) across all eight themes, and enriched row tooltips with the live running command (`pane_current_command`) when present.

### Testing notes

- Verified UI typecheck, build, unit/contract suites (`npm test`, including expanded `session_switcher.test.ts` and `dashboard.test.ts`), `ci_reachability.cjs`, and Chromium + WebKit browser suites (`run_session_menu_browser.cjs`, `run_session_switch_browser.cjs`, `run_terminal_controls_browser.cjs`, `run_terminal_interaction_browser.cjs`, `run_alias_browser.cjs`, `run_workspace_ux_browser.cjs`, `run_dashboard_cohesion_browser.cjs`, `run_dashboard_redesign_browser.cjs`).

## 0.1.31 — 2026-11-30

### Added

- **Rich-text terminal copy (`text/html` + `text/plain`):** Copying from a live terminal selection (both stream and Alt-drag rectangular column selections, failing closed to plain text if cells diverge) or frozen **Select** overlay (via the toolbar **Copy** button or native `Cmd+C`/`Ctrl+C`) now writes both styled HTML (`text/html` preserving active terminal foreground/background colors, bold, dim, italic, underline, strikethrough, inverse, and monospace font styling) and plain text (`text/plain`) to the local device clipboard with automatic `writeText` fallback, while keeping shared clipboard snippets strictly plain text.
- **Right-click / new-tab open for Dashboard and session links:** Converted the terminal session menu's **Dashboard** action and every Dashboard **Open** control (including adoptable sessions) to real links so right-click "Open link in new tab/window", middle-click, and `Cmd`/`Ctrl`-click work natively. Opening an adoptable session in a new tab lands on a themed, auto-focused confirmation card that never runs adoption passively on page load, re-verifies the exact session incarnation at both client and broker boundaries before adopting, and boots the terminal directly in place (or immediately when already open).

### Changed

- **Faster cold-open history loading on active sessions:**
  - Replaced `tmux save-buffer` temp-file checkpointing with bounded direct `tmux show-buffer` / `delete-buffer` streaming so in-generation history checkpoints work reliably inside hardened private mount namespaces (`ProtectSystem=strict` / `PrivateTmp=yes`) with zero temp files.
  - Added zero-allocation tracking of xterm `modifyOtherKeys` (`CSI > 4 ; N m`) and bounded normal/alt-screen kitty keyboard protocol stacks (`CSI >/< /= ... u`) in the broker mode tracker so sessions running modern coding CLIs stay eligible for compacted checkpoints while genuinely unknown modes continue failing closed.
  - Enabled compacted checkpoint reuse on adopted sessions that excluded pre-adoption history whenever a connecting client's requested history fits within the adopted subset (without leaking pre-adoption lines), and lowered the checkpoint compaction trigger from `512 KiB` to `128 KiB`.
- **Sticky-bottom scroll with free scrolling while loading/streaming:** Terminal auto-follow now tracks tail state continuously so scrolling away from the bottom during initial history backlog replay or heavy live output immediately disarms auto-follow without snapping back, and scrolling back to the bottom smoothly re-arms sticky tail following (with fractional-DPR/zoom tolerance).
- **Dashboard default output sorting, inline pagination, and polish:**
  - Sessions now default-sort by latest output activity first (`Sort: Output`) within each server group (favorites first, natural name tie-breaking), paired with a zero-request `Sort: Output` / `Sort: Name` toggle.
  - Replaced the separate **Settings → Sessions** "Recent sessions on the Sessions tab" max-items dropdown with compact inline pagination (`3` per page, `‹ 1 / N ›`) on Recent and per-server pagination (`10` per page with Prev/Next controls) on the main session list, framing Recent in a matching card surface.
- **Unified checkbox-only Workspaces builder:** Removed the redundant primary-session dropdown from **Workspaces → New workspace**; operators now pick 1 to 6 sessions directly from a single output-sorted checkbox list showing aliases, tmux names, and realms, with starter layout presets and live miniature diagram preview once 2+ sessions are selected.
- **Mobile terminal session tag shows both alias and tmux name:** On narrow screens (`< 720px`), the terminal toolbar session button now stacks the bold display alias above the muted monospace tmux session name inside the existing 44 px button height without toolbar overflow down to 320 px.

### Fixed

- **Workspace-mode pane header overlap:** Restored transparent background specificity and a dedicated left indicator gutter on folded live workspace toolbars (with matching 36 px fine-pointer tag height) so the session button and toolbar no longer overlap the designated-pane indicator dot or cell header border.
- **Touch ghost-click prevention on synchronous control teardown:** Retained a one-shot `touchend` suppressor across pointer-up activation in `bindTapActivation` so controls that re-render synchronously on touch release (such as switching tabs inside **Terminal Keys**) never let Chromium synthesize a stray click onto the newly rendered control underneath.
- **Immediate cleanup of disposed session rows:** Cancelled pending passive thumbnail stagger timers and detached replaced/disposed alias form inputs so removed session cards (such as during Recent pagination) are released cleanly without detached-DOM retention.

### Testing notes

- Verified full Go race suite (`go test -race ./...`), `go vet ./...`, UI unit/contract/browser suites (`npm test`, `ci_reachability.cjs`), Chromium + WebKit Dashboard (`cohesion`, `recent`, `redesign`, `navigation`), Alias, Topbar, Terminal Controls, Workspace UX & Runtime, and Resume Order suites.

## 0.1.30 — 2026-11-29

### Changed

- **Compact TTL hint on inserted staged file/image paths:** When inserting one or more staged files or images from the composer (`⊕` picker, clipboard paste, or terminal drag-and-drop), Persea Terminal now appends a space-separated remaining-TTL tag (for example `[temp, ~6h TTL]`, `[temp, ~45m TTL]`, or `[temp, under 1m TTL]`, anchored to server time via the HTTP `Date` header and using the earliest remaining expiry in a multi-file batch) so coding agents receiving the path know the staged copy is temporary and should copy it elsewhere if they need to keep it — while preserving space-delimited path tokenization, single-line normalization, and text-only `Restore`.
- **Faster CI and local deploy velocity:**
  - Isolated disposable Go test tmux servers with `-f /dev/null`, replaced an O(N²) fixture marshal loop in `TestAliasByteLimitEvictsOldestDetachedOnDisk`, and enabled `t.Parallel()` across audited isolated tests in `internal/broker` and `internal/frontdoor`.
  - Deduplicated `deploy/install.sh` to run one `go test -race ./...` pass instead of running the Go test suite twice back-to-back, preserving the clean ephemeral sandbox and full pre-activation test gate with zero persistent build caches.
  - Sharded the CI browser suites into balanced parallel lanes behind stable required gate jobs (`UI (Dashboard)`, `UI (Terminal)`, `UI (Controls)` plus `UI (Contracts)` and `UI (Workspace)`), parallelized dual-engine runs inside `test:dashboard-redesign-browser`, `test:keybar-repeat-browser`, and `test:width-refit-private-stack`, and scoped per-lane Go/tmux/browser installs strictly to the lanes that use them while keeping `release.yml` and branch rulesets unchanged.

### Testing notes

- Verified full Go race suite (`CGO_ENABLED=1 CC=/usr/bin/clang go test -race ./...`), `go vet ./...`, deploy tooling tests (`host-config-test.py`, `hermetic-deploy-test.sh`), UI contracts (`npm test` including composer TTL unit and Chromium geometry browser tests), `ci_reachability.cjs`, and parallel Chromium + WebKit browser runs.

## 0.1.29 — 2026-11-29

### Added

- **Arbitrary file and document staging from the terminal and composer (`⊕`):** Extended temporary file uploads beyond PNG/JPEG/GIF/WebP images to any file or document type (PDF, DOCX, XLSX, PPTX, TXT, Markdown, CSV, JSON, archives including `.tar.gz`/`.zip`, HEIC, extensionless files, and 0-byte files) via the composer `⊕` picker, clipboard paste, or drag-and-drop directly onto the terminal (opening the composer with staged chips, skipping dragged folders with explicit feedback, checking TTL expiry before insert, and never injecting bytes automatically). Standard images (<= 10 MiB) continue through `POST /api/session-images` (`img-<id>.<ext>`), while all other files and larger uploads stage via `POST /api/session-files` (`FrameFile` up to 32 MiB, `0600` non-executable inside the broker's `0700` staging directory, sharing the existing 6-hour TTL with idle background reaping and 64-file / 256 MiB per-realm quota, write-before-evict durability, bounded concurrent memory admission across front door and broker, `ReadFrameWithAdmission` frame-type gating, server-generated `file-<32hex><ext>` basenames with zero filename or dotfile transmission, and automatic `file-*` cleanup in `deploy/rollback.sh`). Added optional `front.file_upload_max_bytes` (1 MiB–32 MiB, inheriting `image_upload_max_bytes` when omitted).
- **Built-in Agent API and CLI (`persea-terminal agent`):** Added a native `/api/agent/v1/...` HTTP API and matching `persea-terminal agent` CLI subcommand inside the existing `persea-terminal` binary (no extra daemon or MCP server). Supports `overview` / `find`, saved `workflows` CRUD, read-only pane `snapshot` (plain or ANSI), bounded server-side `wait` (pinned to the initial session incarnation; substring, regex, command change, or output idle), atomic guarded `input` delivered via `tmux source-file -` stdin (never exposing input bytes in process arguments, rejecting synchronized/copy-mode/dead/input-off/moved panes, honoring `expect_command` and `expect_normal_screen`, reporting `504 delivery_unknown` if confirmation is lost after dispatch, zero resize, payload-free audit logging), session metadata (`role`, `note`, `protected`), policy-gated session `create`, and shared `clipboard`. Works over the existing Tailscale HTTPS + CSRF boundary out of the box (HTTPS required for non-loopback `--url`, redirects disabled) and optionally over a local `AF_UNIX` socket (`/var/lib/persea-terminal-agent/agent.sock`, `SO_PEERCRED` UID allowlist, browser-only routes unmounted) when enabled via `front.agent_api` in `/etc/persea-terminal/host.json`.
- **Dashboard workflow context, session protection, and human-wins takeover:**
  - Extended saved workspaces with optional `description`, lowercase `tags`, and per-pane leaf `role` metadata stored in a rollback-safe sibling `workspace-metadata.json` sidecar (leaving `workspaces.json` strictly v1-compatible for rollback), editable on Dashboard workspace cards without discarding unrelated drafts and preserved on duplication.
  - Surfaced live `pane_command` (`#{pane_current_command}`) and `pane_path` (`#{pane_current_path}`) via sentinel-framed reads in session inventory and Dashboard **Session information**, along with durable incarnation-bound per-session `role`, `note`, and **Protect from agents (read-only)** controls (`session-metadata.json`, surviving tmux renames, failing closed on store errors, and submitting dirty fields with revision preconditions).
  - Added live **Agent active** badges with one-click **Take over** / **Resume agents** controls (`/api/agent-takeover`), per-session write serialization so takeover/protection waits for in-flight agent writes to settle, and immediate 10-second agent-write quiet windows on any human WebSocket keystroke (`409 human_active`).

### Changed

- **Faster cold-open history loading:** Added two-phase immutable named-buffer tmux checkpoints on active unified sessions (with exact FIFO retention boundaries, incremental DECSET 2004/1004 tracking, and per-client `HistoryLimit` trimming), an explicit compacted wire discriminator on admission `PREPARE`, client-side initial backlog write coalescing with deferred scroll sync until `MODE`, and smooth adaptive front-door flow windowing (`128 KiB`–`192 KiB` on fast ACKs, snapping back to `128 KiB` on slow links).

### Testing notes

- Verified full Go race suite (`CGO_ENABLED=1 CC=/usr/bin/clang go test -race ./internal/... ./cmd/...` under `umask 0022` and `TMPDIR=/tmp`), `go vet ./...`, deploy tooling tests (`host-config-test.py`, `systemd-unit-test.sh`), UI typecheck and unit/contract suites (`npm test`), and Chromium + WebKit browser suites (`test:browser:dashboard`, `test:browser:workspace`, `test:loading-state-browser`, `test:typing-pause-browser`, `test:resume-order-browser`, `test:slow-link-private-stack`, and UI mutant gates).

## 0.1.28 — 2026-11-28

### Changed

- **Streamlined mobile composer:** Removed the **Code** / **Prose** mode toggle (raw terminal input stays active with `autocorrect="off"`, `autocapitalize="off"`, `spellcheck="false"`, and `autocomplete="off"`, while the smart-punctuation **Fix** button still appears automatically when curly quotes or dashes are present). Replaced **Restore** on confirmed **Inserted** receipts with a one-tap **New** button that opens a focused empty draft, while keeping **Restore** strictly for undoing **Clear** or recovering failed, partial, or uncertain inserts.
- **Confirmed "Resume typing" recovery:** Added a control-only `PERSEA-INPUT-RESUME/1` exchange (`REQUEST` / `RESUMED` / `STILL_PAUSED`) so clicking **Resume typing** waits for broker confirmation that the attached view is caught up and unpaused before re-enabling keystrokes (`Checking…`), keeping typing paused with explicit feedback if output is still catching up and preserving terminal focus only when the user did not move focus elsewhere during the round-trip. Increased `deliveredMarks` history from 128 to 1024 entries.
- **High-RTT and congested-link resilience:**
  - Decoupled frontdoor WebSocket relay reads (`PING`, `ACK`, `INPUT`, displacement) from blocking on an in-flight `wsWritePump` write via an ordered priority writer with dispatch-time flow-window accounting and bounded teardown flushing of settled priority replies before close.
  - Added bounded broker `ping` / `pong` liveness (`60s` budget paused only while flow control holds the window closed, closing with transient `broker_deadline` if a broker stalls).
  - Separated reconnect deadlines by phase (endpoint resolution, socket open, and post-open admission), added per-pane wake jitter, gated hidden-tab workspace refresh polling on document visibility, and made CSRF token refreshes single-flight across mutating clients.
  - Coalesced queued adjacent live-tail `RecordOutput` events up to 16 KiB (stopping at geometry boundaries), streamed large full-replay admission backlogs (> 256 KiB) in bounded catch-up rounds before `MODE`, added a bounded 250 ms xterm write-drain settle window before reconnect resume checks, coalesced `LIVE` native scroll sync per animation frame while piggybacking `LIVE` flow ACKs on data writes, tolerated backward NTP clock steps in liveness checks, avoided double-buffering 10 MiB image downloads, and applied bounded per-handler transfer deadlines to `/api/session-images` and `/api/clipboard/images` (plus a 15 s broker staging deadline).

### Fixed

- **iOS Safari composer auto-zoom:** Enforced a static CSS `font-size: max(16px, var(--persea-composer-font-size, 16px))` floor on `.attachment-page__composer-textarea` under `@media (pointer: coarse)` and removed the focus-time JavaScript font-size swap that raced iOS UIKit's async zoom pass and left the viewport stuck zoomed after Insert, while keeping fine-pointer sizing (9–24 px) and unrestricted WCAG 1.4.4 pinch-zoom intact.
- **Composer `Restore` double-insertion trap:** Stopped populating `lastRestore` on confirmed inserts (`delivery === "written"`) so operators cannot accidentally reload already-inserted text and append duplicate copies into the terminal prompt.
- **Composer `Clear` light-theme contrast:** Removed the muted text color override on `.attachment-page__composer-clear` so `Clear` meets WCAG AA contrast across all eight themes including Rosé Pine Dawn.
- **Narrow-viewport UI edge cases:** Capped `.ws-cell__mount .persea-unified-identity__details` width inside narrow workspace panes, tightened `< 360px` composer chrome spacing, fixed Rosé Pine Dawn dashboard icon contrast, and clamped `applyCanonicalScroll()` projection to `syncedBaseY` while `writesInFlight > 0` so async scroll events during live bursts cannot break tail following.

### Testing notes

- Verified full Go race suite (`CGO_ENABLED=1 CC=/usr/bin/clang go test -race ./internal/... ./cmd/...` under `umask 0022` and `TMPDIR=/tmp`, 2,926 tests across 13 packages), `go vet ./...`, `go build ./...`, `python3 deploy/tests/host-config-test.py` (23 tests), both UI causal mutant gates (`test:terminal-controls-mutants` 24/24 killed + 2/2 clean controls; `test:terminal-keys-mutants` 8/8 pass), full `npm run test:ci` on Batch 1 & Batch 2 across Chromium and WebKit, and full composer unit/topbar/view-disclosure/typing-pause/clipboard/controls/ergonomics/landing gates on the mobile composer fixes. Physical iPhone Safari re-verification of the 16 px coarse-pointer CSS floor requires testing the deployed build on hardware.

## 0.1.27 — 2026-11-28

### Changed

- **Composer polish and theme parity:** Removed the redundant inline text-size popover and expand toggle (text size stays in Dashboard Settings → Appearance; height uses auto-grow and the top resize grip), renamed the mode pill to **Code** / **Prose**, gated the smart-punctuation **Fix** warning to **Code** mode only, renamed **Clear** and hid it when the draft and attachments are empty, centered the full-width dock with a zero-height inset hairline, and wired composer chrome and alert surfaces to active theme tokens across all eight themes (including Rosé Pine Dawn light-theme contrast).
- **Phone toolbar and Quick Actions (`≡`):** Unified coarse-pointer toolbar controls to one shared typography and padding token with per-button widths so geometry readouts and **Copied** feedback never clip and the session tag stays visible down to 320px viewports. Removed duplicate actions from the Quick Actions sheet so it holds only unique terminal tools (**Keys**, conditional **Hide keyboard**, **Attach image**, **Keyboard settings**, **Help**, and **Scrollback**).
- **In-terminal session switcher:** Collapsed session metadata and inline alias editing into a toggleable **Session info** drawer (expanded by default only in observe-only mode), compacted session rows to show name/alias and quiet relative output age (`now`, `3m`, `2h`, `2d`), synced operator favorites from `/api/dashboard-preferences` with gold `★` pins and an output-activity sort toggle (`⇅`), and moved switcher status below the list to eliminate vertical layout shift on open and refresh.
- **Terminal keys and Keyboard settings:** Omitted visible key-bar keys from **All keys → Navigation** when no modifier is armed (restoring the full set when a modifier is armed or compact-strip mode hides the bar row), refreshed default **Favorites** to a balanced 12-key coding set (`Alt`, `⇧`, `Ctrl+c`, `Ctrl+d`, `↵`, `⇧+⇥`, `Ctrl+r`, `Ctrl+l`, `Home`, `End`, `Pg↑`, `Pg↓`), made the Keyboard settings body scrollable with unclipped bar preview chips on narrow phones, and removed unused legacy key-bar exports.
- **Documentation, diagram, and screenshots:** Refreshed README architecture diagram, workspace guide (`ui/workspaces.md`), component docs (`ui/dashboard.md`, `ui/clipboard.md`, `ui/KEYBOARD_CONTROLS.md`), and desktop/phone screenshots (`docs/images/dashboard-desktop.png`, `docs/images/workspaces-dashboard.png`, `docs/images/clipboard-desktop.png`, `docs/images/terminal-phone.png`).

### Fixed

- **Workspace-pane session switcher width:** Anchored `.persea-unified-identity__details` cleanly inside narrow workspace cells so the switcher popover stays readable instead of shrinking to the narrow session chip.
- **Session switcher favorites revision sync:** Guarded `/api/dashboard-preferences` loads against mid-flight revision bumps and unavailable responses so newly toggled favorites sync without dropping updates.
- **Composer font-size scroll preservation:** Captured `scrollTop` and selection state before mutating `--persea-composer-font-size` in `Composer.applyFontSize()` so layout anchoring cannot shift the restored scroll position.
- **Session info drawer generation fence:** Incremented `keyInteractionGeneration` when toggling **Session info** so held taps cannot cross drawer transitions.

### Testing notes

- Verified full Go race suite (`CGO_ENABLED=1 CC=/usr/bin/clang go test -race ./internal/... ./cmd/...` under `umask 0022` and `TMPDIR=/tmp`), `go vet ./...`, `go build ./...`, `python3 deploy/tests/host-config-test.py`, both UI causal mutant gates (`test:terminal-controls-mutants` 24/24 killed + 2/2 clean controls; `test:terminal-keys-mutants` 8/8 pass), and full `npm run test:ci` across Chromium and WebKit (unit/contract suites, Dashboard, Terminal, Controls, Workspace, and `test:width-refit-private-stack`). Not tested on a real iPhone; desktop browser emulation does not prove physical iOS software keyboard or dictation behavior.

## 0.1.26 — 2026-11-27

### Changed

- **Key-reconciled in-place save for switched workspace panes:** After switching a workspace pane to another session in-place, the workspace header now offers a one-click **Save switch** action (disabled when the target session is already open in another pane), and the visual editor offers **Use current** on that pane card. Saving updates the durable workspace layout and re-keys the live cell in place so the active terminal, scrollback, and WebSocket survive with zero reconnect or `RESIZE_REQUEST`.
- **Workspace editor live label persistence:** Typing a pane **Display label** now updates the local draft and miniature layout diagram live without losing input focus, survives layout presets and other editor actions without requiring a separate **Set label** click, and visibly refuses invalid labels on **Save** without sending a write.

### Fixed

- **Workspace Cancel-during-Save race:** Disabling **Cancel** and the header **Edit workspace** button while a workspace `PUT` is in flight (and guarding editor state transitions against `saving`) prevents a late save response from colliding with a cancelled or reopened edit session.
- **Hidden workspace header buttons:** Added explicit `[hidden] { display: none; }` rules for `.ws-workspace-header` controls so hidden buttons such as **Maximize** on single-pane workspaces and **Save switch** when unused never remain visible under `display: inline-flex`.
- **Pane header accessible label on re-keying:** Updating a cell's leaf now keeps `.ws-cell__header`'s `aria-label` synchronized with the current session name.
- **WebKit workspace test coverage:** Extended `run_workspace_ux_browser.cjs` to run in both Chromium and WebKit (over TLS) as part of `test:browser:workspace`, updated stale compact-toolbar assertions in `run_workspace_webkit_f11.cjs` to match the current 6-button toolbar and View disclosure, and fixed a stray `body` reference in `workspace_fixture.cjs`'s `DELETE` handler.

### Testing notes

- Verified full Go suite (`CGO_ENABLED=1 CC=/usr/bin/clang go test -race ./internal/... ./cmd/...` under a 20-byte `TMPDIR`), `host-config-test.py`, shell syntax checks, UI unit/contract suite (`npm test`), `ci_reachability.cjs`, `test:workspace-rotation-webkit`, and the full `test:browser:workspace` gate including Chromium + WebKit passes of `run_workspace_ux_browser.cjs` (observed red before the fixes, green after). Not tested on a real iPhone.

## 0.1.25 — 2026-11-25

### Changed

- **Workspaces visual & daily-use overhaul:**
  - Synced `/workspace` chrome (header, cells, dividers, editor, landing card, and phone view) to all eight operator themes via class/data-attribute tokens with zero inline style attributes, including light color-scheme support for Rosé Pine Dawn.
  - Added presentation-only pane **Maximize / Restore grid** (zero `RESIZE_REQUEST`, all sibling sockets remain live and retain output while hidden), a roving-tabindex header pane picker with live status dots and immediate switched-session indicators, and a capture-phase `Alt+Shift+F6` shortcut to jump from an active terminal into the pane picker without leaking terminal input.
  - De-duplicated fine-pointer live pane headers so the folded toolbar uses the full header bar without clipping a redundant session name beside it, while keeping non-live pane headers readable and preserving DOM selection and toolbar Tab order.
  - Replaced the disabled-checkbox durable workspace landing screen with a focused launch card showing a miniature layout diagram and only the workspace's member sessions with honest inventory states (`ready to open` / `can be enabled` / `missing`).
  - Upgraded the workspace editor with an interactive miniature draft diagram, contextual layout presets (preserving pane labels and `on_missing`), pane position swapping, in-place session replacement, global session aliases in pickers, pending-removal chips with undo, and human-readable split collapse labels.
- **Dashboard Workspaces & Sessions polish:**
  - Upgraded Dashboard workspace cards with miniature split diagrams, pane counts, passive availability exceptions that update in place on inventory refresh, member chips, and desktop **Duplicate workspace** under Manage.
  - Added an inline multi-session workspace builder (up to 6 panes with contextual starter layout presets and live miniature preview) plus an inline **Open** link right after creation, while preserving the quick single-session form and phone limitations.
  - Added `This device` scope labeling on Sessions settings, active theme/font summary on Appearance, and scoped Left/Right keyboard focus navigation across Dashboard section buttons.
- **Refreshed README screenshots:** Updated `docs/images/dashboard-desktop.png` and `docs/images/workspace-desktop.png` to match the current UI.

### Fixed

- **Workspace editor draft & conflict safety:** Divider drag/nudge now merges weights into the staged draft by split direction and ordered child identities instead of overwriting staged labels/edits (locking diverged live seams until Save), normalized-name `409` collisions no longer offer cross-workspace Reload that could retarget another workspace, and concurrent Saves are guarded at page level.
- **Locked dividers outside Edit mode:** Dividers outside Edit mode now render as quiet `presentation` seams with no resize cursor, hover highlight, grip buttons, coarse hit padding, or dead Tab stop.
- **Dashboard mini-preview alignment:** Session output thumbnails on the Dashboard now align terminal text to the left instead of inheriting button center alignment.
- **Broker pre-PREPARE admission close ordering:** Suppressed early binary `END` frames before the initial `PREPARE` reaches the wire and unified initial admission failure handling (`openStream` / encode / `Start` errors) so startup failures deliver a single `attach_failed` control error and close cleanly instead of triggering `broker_protocol`, and added explicit reviewed notice copy for `broker_protocol`.

### Testing notes

- Verified full Go suite (`CGO_ENABLED=1 go test -race ./...` under 20-byte `TMPDIR`, including new broker initial-admission and frontdoor pre-PREPARE tests), UI unit/contract tests (`npm test`), full Dashboard Chromium + WebKit suites (`test:browser:dashboard`), full Workspace Chromium + WebKit suites (`test:browser:workspace` including new `run_workspace_ux_browser.cjs`), `test:pwa-landing-browser`, and `test:terminal-position-browser`. Not tested on a real iPhone.

## 0.1.24 — 2026-11-25

### Changed

- **Direct Paste in Clipboard Add text:** In terminal mode, the **Add text** view now exposes an explicit **Paste** button alongside **Save** and **Cancel**, so pasting manually when browser clipboard reads are blocked takes one fewer step (delivering through the existing input boundary without Enter and sharing storable text in the background, while **Save** and **Cancel** continue to send zero input).

### Testing notes

- Verified in Chromium and WebKit across all five clipboard viewports (`run_clipboard_browser.cjs` and `run_unified_ergonomics_browser.cjs`): `Add text` exposes **Paste**, `Cancel` sends no input, and **Paste** sends directly without Enter while sharing in the background. Observed failing before the change. Not tested on a real iPhone.

## 0.1.23 — 2026-11-24

### Changed

- **Faster, central device pasting:** **Paste from this device** is now the primary action at the top of Clipboard rather than a small footer button. In a terminal, clicking it reads this device’s clipboard and delivers text directly to the terminal (respecting the multiline safety guard and never appending Enter) or stages images directly into the composer, while sharing storable items in the background so shared-store outages or the 16 KB limit never block local pasting. **Save from device** remains in the footer when you want to import without pasting.
- **Clearer Clipboard actions and handoff visibility:** Shared clipboard rows now show a labeled **Paste** / **Insert** button with a distinct icon, the terminal **Edit text** view and **Image** preview expose explicit **Paste** / **Insert image** actions (while **Save** and **Cancel** continue to send zero input), and the toolbar Clipboard button displays a subtle indicator dot when an OSC 52 terminal copy awaits local delivery without adding background polling.
- **Direct image paste and drag-and-drop in the terminal:** Pasting an image (`Cmd+V` / `Ctrl+V`) or dragging and dropping image files onto the terminal viewport now stages them directly into the composer for review without intercepting plain-text paste.
- **Dashboard ergonomics:** Enlarged session output previews include a direct **Open** button in the dialog footer; creating a session offers a direct **Open** action right in the confirmation; `/` focuses the session filter, `Enter` opens the sole matching session when filtered down to one, `Escape` clears the filter or closes the New session panel; and the header Clipboard button shows the clipboard icon.
- **Dependencies and CI:** Updated Playwright to 1.65.1, pinned `actions/setup-go` and `actions/setup-node` to v7.1.0, and scoped `push` CI runs to `main` so pull requests run once per update.

### Fixed

- **Saved cursor across scroll-up regions (`@xterm/xterm` patch):** `DECSC`/`DECRC` and `SCOSC`/`SCORC` now stay anchored to the same screen row when `CSI S` archives lines into scrollback on the normal buffer, matching tmux.
- **tmux 3.6+ guarded resize compatibility:** Omitted the unused `run-shell` fallback on control-connection guarded resizes, preventing tmux 3.6+ from emitting an asynchronous failure line outside `%begin`/`%end` when a stale resize guard evaluates false.
- **Remaining layout-shift tap drops:** `Select`, `Clipboard`, generation-fenced click controls (`Attach image`, `Show keyboard`, `Hide keyboard`, alias `Save`), and held/tapped repeat keys no longer drop a still press when a layout shift moves the control.
- **Freshness receipt ordering:** The broker now records an attachment frame’s delivered sequence before bytes hit the socket, eliminating a race where an immediate consumption receipt plus input could be falsely paused.
- **Sidecar boot ordering:** Ordered `persea-terminal-tailscaled.service` after `tailscaled.service` so `/run/tailscale` exists before the sidecar namespace masks it.
- **Ubuntu 26.04 and tmux 3.5+ test portability:** Fixed setgid fixture setup in the hermetic deploy suite, accepted tmux 3.5+ literal tabs in session previews, stabilized multi-delivery control-mode batching and zero-progress finalization tests, deferred listener close on observer exit, and normalized test fixture umask in release-retention tests.

### Testing notes

- Verified locally and in CI on Ubuntu 26.04 (Go 1.27.4, tmux 3.6a, Playwright 1.65.1): `go vet`, `go build`, `CGO_ENABLED=1 go test -race ./...`, `host-config-test.py`, `hermetic-deploy-test.sh` (121/121), UI contracts/unit/scrollback/key-input suites, and Chromium + WebKit browser suites covering Clipboard (direct paste, offline paste, image paste, editor Paste, Save from device, OSC 52 handoff indicator, expiry), tap and repeat-key layout shift, native click activation, alias activation fence, terminal controls, terminal interaction, unified ergonomics, workspace runtime, and dashboard navigation/redesign/cohesion/scrollback. Each new regression test was observed failing before its fix. Not tested on a real iPhone.

## 0.1.22 — 2026-10-08

### Fixed

- A press on a terminal control is no longer lost when the page moves the control while it is held. The connection status line that appears above the quick actions while history loads did this, so a press on Keys could do nothing. Seen with a mouse, trackpad or pen.
- Favorites of sessions that are gone no longer fill the list. Such a favorite stays so that it can follow its session if the session returns under the same name, but it shows no star and cannot be removed by hand; once the list held its limit of them, no new favorite could be added. When the list is full, the oldest of them is now removed to keep room for a new favorite. A favorite is removed only when its server listed all of its sessions without it, so a session on a stopped or unreachable server keeps its favorite.
- When two session-list refreshes overlapped, for example from two open pages, the older view of a server could undo the newer one: set back a session's name after a rename, or take a favorite that had just followed a restarted session for a gone one. Only the newest view of each server is now used.

### Changed

- When a session's recording ends and its pages reconnect to a full replay, the server log now states why in one line: the session, whether the recording recovers, and a cause such as the end of the session, a capacity limit, storage, a stalled recording or a failed history rotation. The line carries no terminal content and no error text.

### Testing notes

- A browser test in Chromium and WebKit holds a press while a status line moves the control. It checks that a pointer that leaves because of the layout keeps the press, and that a drag-off, a change of state, or a control that is hidden, made invisible or disabled during the press still cancels it. The terminal controls test does the same on the Keys control, and holds a row of each session list while the list closes, or closes and opens again. Server tests check the full favorites list against real inventory replies (stopped, failing and truncated servers keep their favorites; a favorite that follows a restarted session is kept) and two overlapping refreshes in both orders, including across a rename. Server tests end a recording in each way the server can end one (a lost connection, a flow-control fault, a failed history rotation or width change, the end of the session) and check that exactly one cause is logged for each. The automatic history rotation test failed now and then on slow test machines because it wrote output faster than it could be saved; it now writes in steps and slows every save on purpose, so it tests the slow case on every run, and it no longer assumes that the output finished before the rotation. Each new test was shown to fail without the change it checks. Not tested on a real iPhone.

## 0.1.21 — 2026-10-07

### Changed

- Terminal history now crosses the network compressed. Opening a session, switching to another session and reloading the page send the whole history; terminal output usually becomes three to four times smaller, so these wait less on a slow connection. Small messages, such as typing reports and connection checks, are not compressed. The browser decompresses natively, so the page itself does not change.

### Testing notes

- Server tests read the frames on the wire: large output is compressed, small messages and connection checks are not, a browser that does not offer compression gets uncompressed messages, and a compressed browser message that would expand past the size limit ends the connection as "message too big" before it is read in full. The slow-connection test, now also in WebKit, measures the bytes on the link while the whole history loads. The ingress test checks that its proxy carries the compression offer through. Each new test was shown to fail without the change it checks. Not tested on a real iPhone.

## 0.1.20 — 2026-10-07

### Changed

- The terminal now knows what became of the text you type and insert. The server reports, for each piece of input, whether it was written to the terminal in full, refused, or written only in part. When the connection ends before that report arrives, the page tells you once that your last input may not have arrived. Nothing is ever sent again automatically.
- The composer shows "Inserting" until the terminal has taken the text, then "Inserted". Only one Insert waits at a time; Insert, Restore and Clear wait with it. If nothing of it reached the terminal, the text goes back into the empty draft. If it may have arrived, completely or in part, the text stays available with Restore and the composer asks you to check the terminal before you insert it again.
- An Insert that the connection did not take, or that is too large to send at once, keeps your draft and says why. Before, the draft was cleared and the composer reported the text as inserted.

### Fixed

- A Fit requested while an earlier size change was still waiting to be drawn was treated as done when that earlier change applied, so typing was allowed before the requested size arrived. A Fit now waits until earlier size changes are drawn.
- When the history was replayed after a connection was lost in the middle of a non-ASCII character, the first character of the replay could be joined to that broken character. The replay now starts clean.

### Upgrade notes

- A terminal page that was open during the upgrade cannot reconnect correctly, because the server now sends input reports it does not know. Reload it once.

### Testing notes

- Server tests check that each input gets exactly one outcome by the bytes the terminal took (also when control is revoked during the write, when the write fails, and for input held during a size change), that outcomes are sent in order and grouped, that a full backlog (also while output to the front door is stalled) and a failed report end the connection, and that the front door rejects reports that go back or ahead. A test with a real tmux server checks the reports for refused and written input. In Chromium and WebKit, tests check the composer for each outcome and for a connection that ends first, one Insert at a time, Clear and Ctrl+Enter while an Insert waits, a session switch while an Insert waits, a focus report sent just before an Insert, an Insert the connection refuses or that is too large, and the order checks on reports. Other new browser tests cover the two fixes. Each new test was shown to fail without the change it checks. Not tested on a real iPhone.

## 0.1.19 — 2026-10-07

### Fixed

- The session list that opens when you select the session name above the terminal now uses the height of the page. Before, it stopped at a fixed height, so on a tall window it showed only a few sessions above an empty area. It stops a small margin above the bottom of the visible page, and above an open on-screen keyboard.

### Testing notes

- In Chromium and WebKit, at phone, landscape and desktop sizes, a test with more sessions than fit checks that the list ends near the bottom of the page and stays inside it. The test was shown to fail without the change.

## 0.1.18 — 2026-10-06

### Changed

- After a short connection loss, the terminal now receives only the output it missed instead of its whole history. On a slow link this makes a reconnect take about as long as the missed output needs, not as long as the history. The terminal keeps its screen, scroll position and selection. When the page cannot continue exactly where it stopped, the server sends the whole history, as before. This happens after a server restart or a width change, when you switch sessions, and when you reload the history. A reconnect that must first take control back from the page's own lost connection also resumes, which is the usual case when a phone changes network.

### Fixed

- A size change that arrived while the terminal was still drawing earlier output could apply before that output, so the output wrapped at the wrong width. A size change and a reconnect's reset now wait until the earlier output is drawn.
- After a connection was lost in the middle of a control sequence, the first characters of the history replayed on the next connection could be lost. The replay now starts clean.

### Upgrade notes

- A terminal page that was open during the upgrade cannot reconnect, because the server now sends stream positions it does not know. Reload it once.

### Testing notes

- Server tests resume from the position after every frame of a stream that has small records, a record larger than one frame, and size changes. Each resume shows exactly what a page that never lost the connection shows. Other server tests check that a position from another stream or outside the stream gets the whole history, and that everything missed is sent before COMMIT. In Chromium and WebKit, a test checks the order of output and size changes, when the page offers a position, that it refuses a resumed admission it did not offer or that does not continue its screen, that connections which overlap never make it receive output twice, and that a history replay after a connection lost inside a control sequence starts clean. A test with a real tmux server over a slow link drops the connection while the shell prints, once seen by both ends and once by the browser only, where the page must take its control back first. After the reconnect, the screen must equal tmux's screen, every attempt must offer the page's position, and less than one sixteenth of the history may cross the link. Each new test was shown to fail without the change it checks. Not tested on a real iPhone.

## 0.1.17 — 2026-10-06

### Fixed

- A favorite now follows its session when tmux restarts, as an alias does. The server keeps the session name of each favorite. When the session is gone, the favorite moves to the running session with the same name on the same server, if that server's session list was read completely and no other favorite already holds the session. When two saved favorites have the same name, the newer one moves, and the older one is removed once its server's session list shows it is gone. The dashboard shows the moved favorite at its next refresh.
- When you remove a favorite at the same moment the server moves it to a restarted session, the dashboard now says that favorites changed and asks you to refresh. Before, it reported success and the restarted session kept its star.
- The size limits on tmux command output now apply. Before, a reply of any size was kept in full in server memory.

### Upgrade notes

- An earlier release cannot read the favorites saved by this release. Before a rollback, see "Favorites and rollback" in `deploy/README.md`.

### Testing notes

- A test with a real tmux server checks that a favorite follows a restarted session. A test runs a command the way tmux commands are run and checks that output larger than the limit keeps exactly the bytes the limit allows. Server tests check the order of inventory passes, servers that cannot be reached, same-name favorites, and storage faults. In Chromium and WebKit, a test checks that the dashboard reads favorites again when a refresh reports a newer revision during a read, and that a removal that meets a moved favorite is reported. Each new test was shown to fail without the change it checks. Not tested on a real iPhone.

## 0.1.16 — 2026-10-06

### Added

- **Output** in the dashboard's session filters, beside All, Favorites and Recent. It shows every running session with the most recent output first, so you can see which sessions printed something lately. It sorts the session list the dashboard already reads, so it adds no session list requests and no polling. A row that comes into view loads its preview, as when scrolling. A session whose output time is unknown comes last.

### Fixed

- A session's output time now counts output in all of its windows. Before, only the window shown in tmux counted.
- When a dashboard refresh moved a row whose alias editor was open, the editor stayed on screen but no longer blocked the page, and Escape did not close it. The row now keeps its place in the page while the other rows move around it.

### Upgrade notes

- A page that was open before the update shows the earlier filters until it is reloaded.

### Testing notes

- A test with a real tmux server checks that output in a window other than the current one updates the session's output time. In Chromium and WebKit, at phone, landscape and desktop sizes, a test checks the Output order (ties by name, unknown and future times last), that a refresh sorts it again, that switching to it does not read the session list again, that an alias editor stays open and modal while its row moves up or down, and that the filter row fits the screen. Each new test was shown to fail without the change it checks. Not tested on a real iPhone.

## 0.1.15 — 2026-10-05

### Fixed

- On a connection that stops passing data without closing, such as Wi-Fi with no internet behind it, every page request now ends within a time limit, including the reply body. Before, the dashboard could keep Refresh disabled for minutes, a terminal could wait for its appearance settings, and a workspace pane could wait behind a session list read that never ended.
- The first connection of a terminal now stops after 10 seconds when it cannot open, and the terminal then recovers as after any other lost connection. Before, it could stay at "Connecting" until the browser gave up.

### Changed

- After a failed refresh, the dashboard tries again by itself with increasing delays (up to 30 seconds), and at once when the device comes back online. The status line says it will try again. A session that was being created when the server stopped answering is shown as possibly created, and the list is read again.
- A workspace pane whose session list cannot be read offers Retry. When a pane creates a session and gets no reply, it says the session may have been created; Retry reads the session list and does not create it again.
- When the connection is lost, the terminal tries to reconnect every 5 seconds for the first two minutes, then every 15 seconds.
- The terminal tag stays at "Connecting" until the terminal has received its history. When this takes more than a second, the status line says "Loading history…".
- The session list scrolls to the current session when it opens, from the terminal tag or from quick actions.
- Dashboard previews load one at a time.
- The browser keeps the app's code and styles between visits and reloads. A page load after the first one downloads only the small page document. The server names each file by its content, so a new release is always loaded fresh.
- A terminal or workspace starts its session list, settings and workspace reads at the same time. Reconnecting no longer reads the session list only to renew the request token.

### Upgrade notes

- A page that was open before the update keeps the earlier behavior until it is reloaded.

### Testing notes

- A test server holds replies open after the first byte. In Chromium and WebKit, the tests check that the dashboard, the appearance settings and the shared session list read end at their time limits and recover by themselves when the server answers again, also when the device comes back online. Other new tests cover the cached file headers and the request token (Go), the first-connection limit and the reconnect timing, the "Loading history…" state, and the session list scroll. Each new test was shown to fail without the change it checks. Not tested on a real iPhone.

## 0.1.14 — 2026-10-03

### Fixed

- Session aliases work again. An alias now names a session by its tmux server and session name. It follows the session when tmux renames it, and it comes back after a restart when a session with the same name starts again on the same server. Before, every alias was lost at each restart, and the text of a lost alias could not be used again.
- The page title and the terminal tag show the current alias, also when it was changed on another device. A save is never undone by a session list that was read before it, also in workspaces.

### Added

- **Terminal position** in Settings → Appearance. It sets where a terminal sits when it is smaller than its window: **Top center** (the new default), **Top left** (the earlier placement) or **Center**. On an axis where the terminal is larger than its window, it starts at the edge and scrolls, as before. A change applies at once to every open terminal and workspace pane.
- The dashboard shows the sessions most recently opened on this device above the session list. They use the same rows as the list, with Preview, Favorite and the other actions. Settings sets how many are shown: Off, 3 (the default), 5 or 8.
- The alias of the current session can be edited from the terminal tag.

### Changed

- The session list that opens from the terminal tag starts with a Dashboard button. Its rows show the alias first, then the tmux name, and mark the current session. On a short screen, such as a phone in landscape, the whole panel scrolls so the list keeps room for its rows.
- The dashboard shows the alias first, then the tmux name. The toolbar is smaller: Refresh is an icon button, and the default scrollback setting is now in Settings → Sessions.
- Aliases can no longer be set in the configuration file. A configuration that still contains `aliases` does not load.

### Upgrade notes

- At the first start, the existing alias store is replaced by an empty one, because the earlier format did not record session names. Set your aliases again.
- A page that was open before the update cannot save appearance settings. Reload it.
- An earlier release cannot read appearance preferences saved by this release. Before a rollback, see "Appearance preferences and rollback" in `deploy/README.md`.

### Testing notes

- Aliases were tested against real tmux servers and the broker: a restart with a new tmux server, renames, a session replaced by one with the same name, incomplete session lists, and the store limits. In Chromium and WebKit, at phone, landscape and desktop sizes, the tests cover alias editing, saves that overlap with session list refreshes (also in workspaces), Recent sessions, and each terminal position with scrolling, selection and Select. Each new test was shown to fail without the change it checks. Touch scrolling and the on-screen keyboard were not tested on a real iPhone.

## 0.1.13 — 2026-10-02

### Fixed

- A terminal no longer stops updating until the service restarts when the recorder of its output loses its connection to tmux while it starts a new recording file.
- The session list no longer misses its reply deadline when many hidden attachment sessions wait for cleanup. Each reply checks at most four of them, in turn.

### Testing notes

- The recorder fix was tested with a forced order of events and with real tmux output bursts: none of 48 bursts on 4 CPUs and on 1 CPU left a recorder stuck (before the fix, 14 did). The session-list fix was tested with 600 hidden sessions over the real broker protocol: each reply took well under 0.1 s. The first cleanup of a newly started tmux server still checks every hidden session, and one tmux call that hangs can still delay a reply, as before.

## 0.1.12 — 2026-10-02

### Fixed

- The service no longer restarts repeatedly at boot while waiting for a user's tmux server to start.
- An open terminal page keeps trying when its tmux server or broker is temporarily unavailable or its session list is incomplete, instead of reporting that the session has ended.
- Stray hidden sessions restored after a reboot are cleaned up as soon as the broker sees them. Attachments that belong to a running or suspended broker are kept.
- Hidden attachment sessions are no longer part of the session list, so they cannot push regular sessions out of a long list.
- A very long session list is shortened and marked as incomplete instead of failing to load.

### Changed

- "New session" is available only when that account's tmux server is running. Start tmux on the host first; Persea Terminal never starts a tmux server itself.
- Session names that start with `persea-attach-` followed by 32 hexadecimal characters are reserved for hidden attachment sessions. "New session" refuses them.

### Testing notes

- The boot condition was reproduced: the service ran with a read-only temporary directory and no tmux server. 0.1.11 exits at start. 0.1.12 starts, reports that no tmux server is running, and works normally when tmux starts. Cleanup of restored hidden sessions, protection of attachments whose broker is running, paused or hidden from other processes, and very long session lists were tested against real tmux servers. Page recovery during outages and with incomplete session lists was tested in Chromium and WebKit. A full host reboot was not part of the tests.

## 0.1.11 — 2026-09-27

### Fixed

- Installing 0.1.10 could stop at random, because one of the server tests that the installer runs failed in about 3 % of runs. The server started the 30-second clock for output that a page has not taken in only after the output had reached the page. It now starts the clock before it sends the output. In 1,200 repeated runs the test did not fail.

### Testing notes

- Only the order of two steps in the server changed. The test that failed passed in 1,200 repeated runs under load, and the full server test suite passed.

## 0.1.10 — 2026-09-27

### Changed

- Terminal output uses fewer bytes, helping it arrive sooner on slow connections. Pages open during this upgrade must be reloaded once to reconnect.

### Fixed

- Right after a page caught up, a command could still be refused as typed while behind, because the server's record of what the page had shown could lag by up to a tenth of a second. The server now updates that record before it judges each key.

### Testing notes

- Measured on recorded output, the new format sends about 23–24 % fewer bytes for the same terminal output, and the server spends much less time checking it. Tested on a local stack in Chromium and WebKit at desktop and phone sizes, and in desktop Chromium through a link limited to 32 KiB/s with 150 ms of delay in each direction. Real mobile networks and iPhone keyboards were not tested.

## 0.1.9 — 2026-09-27

### Changed

- Each open terminal page now costs the server about 64 KiB of connection buffers instead of 32 MiB. With four pages open, the front door's memory high-water mark fell from about 80 MiB to about 22 MiB in testing.
- When no terminal is open, the session host now checks its recording work once per second instead of 20 times per second, so an idle server stays idle.
- The front door and the Tailscale sidecar now run with memory limits, so a fault in either cannot use up the host's memory. Normal use stays far below these limits.
- When a page falls far behind the session, typing is paused instead of going to a screen that may be a minute or more old. Keys typed while the page is more than about 10 seconds behind are not sent, and the page shows "Catching up — what you typed was not sent". The notice stays on screen with a Resume typing button, and until you press it nothing you type, paste or insert is sent. Press it once the page has caught up, then type the whole command again; nothing typed before the press is sent later. If the page is still behind, the next key you type is not sent and the notice comes back. The page keeps control of the session and keeps showing output while it catches up.

### Fixed

- A page that kept answering the server's connection checks but stopped taking in terminal output kept its connection, and control of the session, indefinitely. The server now closes such a connection when output has waited 30 seconds without progress. A page that works again reconnects by itself.

### Testing notes

- Tested on a local stack in desktop Chromium through a link limited to 32 KiB/s, with 150 ms of delay in each direction. 11 seconds after about 1 MiB of output, a page that was still taking it in refused a typed command: no key reached the shell and nothing more was sent until Resume typing was pressed, and the command typed after that ran. On this link the notice appeared about 12 seconds after typing began, because it waits behind output already on its way to the page; keys typed meanwhile were not sent either. Real mobile networks and iPhone keyboards were not tested.

## 0.1.8 — 2026-09-27

### Changed

- A view that falls behind is no longer disconnected. Before, when 4 MiB of output waited for a view, the server ended it and the page reloaded the whole history; on a slow connection with busy output, it could keep doing so until the server shortened the history. Now the server stops buffering output for that view, and the view reads what it missed from the server's saved history on the same connection, then continues live. How far a view can fall behind is still limited: when the server shortens the history, the page reconnects to the short version as before.
- When output is faster than the connection, the page now keeps control and keeps catching up, instead of reconnecting and reloading the history about every two minutes. What it shows can fall behind the session until the server next shortens the history.
- "This page kept falling behind" now appears only when the server cannot keep sending a view its output, for example when it runs out of memory for readers. A slow connection alone no longer causes it.

### Fixed

- After another window took control, a "Take control here" that failed to connect could get a new round of quick retries based on the old connection. The old connection is now judged when it ends.

### Testing notes

- Tested on a local stack in desktop Chromium through a link limited to 32 KiB/s, with 150 ms of delay in each direction and 3.5 MiB of history, for 10 minutes each. With about 20 KB/s of new output, the page got control after about 2.5 minutes, as before, and no view was ended for falling behind. With about 41 KB/s of new output, faster than the link, no view was ended for falling behind, and the page had control on every connection after the first; it reconnected only when the server shortened the history. Real mobile networks were not tested.

## 0.1.7 — 2026-09-26

### Fixed

- 0.1.6 could not be installed. The installer runs the test suite in a deeper temporary directory, and there a new test's Unix socket path was longer than the system allows. 0.1.7 contains the same changes as 0.1.6 and installs; use it instead of 0.1.6. CI now runs the Go tests with a temporary directory as long as the installer's.

## 0.1.6 — 2026-09-26

### Changed

- A connection now counts as stable only after its view has received all history and then stayed up for 20 seconds. Before, the 20 seconds started when the view opened, so on a slow connection a view that never finished loading started a new round of quick retries after each loss.
- When a view falls behind three times in a row before it has received all history, the terminal stops with "This page kept falling behind" and a Reconnect button, instead of loading the same history again and again. The count starts again when the server shortens the history, when you switch sessions and when you press Reconnect. This is a limit on retries: a view that would have caught up much later also stops, and Reconnect resumes it.

### Fixed

- On a slow connection, the page now learns why the server ended a view, for example because the view fell behind or because the server shortened the history. Before, the server waited only 1 second for that reason to get through, so the page treated it as a lost connection: it waited between retries, and it could not tell that a view kept falling behind.
- An error in the page's own handling of written output, such as keeping the scroll position, no longer freezes the view. The terminal now stops with "The terminal stopped" and a Reconnect button. Before, no later output or input reached the screen, and the page did not say why.

### Testing notes

- Tested in desktop Chromium through a local link limited to 32 KiB/s, with 150 ms of delay in each direction, 3.5 MiB of history and about 20 KB/s of new output. The page received the server's reason each time a view ended: once because it fell behind, and once because the server shortened the history, as it does when history grows large. The page then got control after about 2.5 minutes. Real mobile networks were not tested.

## 0.1.5 — 2026-09-26

### Changed

- Opening or reconnecting to a session with a long history now works on slow connections. The terminal opens after a small part of the history arrives, and the rest follows at the speed of the connection. The server sends output only as fast as the page can show it, so liveness checks wait behind at most about 150 KiB of output. As before, you can type only after the page has received all history: on a 32 KiB/s connection, 1 MiB of history takes about 45 seconds. A key typed before then now shows "Input not sent — history is still loading".
- The terminal connection uses a new protocol version. A terminal page that was open during the upgrade cannot reconnect; reload it.

### Fixed

- On a slow connection, a session with a long history no longer fails to open and retries over and over. Before, up to 256 KiB of history had to arrive before the session could open, and liveness checks waited behind all output already sent.

### Testing notes

- Tested in desktop Chromium through a local link limited to 32 KiB/s and to 256 KiB/s, with 150 ms of delay in each direction and more than 1 MiB of history. Real mobile networks were not tested.

## 0.1.4 — 2026-09-26

### Changed

- While a view loads, waiting updates now count against the 4 MiB limit on waiting output by their size alone. Before, the view was also stopped after 1,024 updates, however small they were.
- After a lost connection, the terminal retries quickly for about 30 seconds as before, then keeps trying on its own: every 15 seconds while the page is visible, and at once when the network comes back, the page becomes visible again or the window gets focus. Meanwhile it shows "Connection lost" with a Reconnect button; a workspace pane shows the same state with Retry. Before, it stopped after the quick phase and waited for Reconnect.
- A connection that drops again soon after it reconnects now shares the quick retries of the loss before it, instead of starting a new round. Only a connection that stayed up for 20 seconds starts a new round, so a view that keeps failing settles into the slower retries.
- When a terminal stops because a view kept falling behind, input kept being refused, or the connection broke protocol, the notice now has a Reconnect button.
- Typed input that cannot be sent because the connection is congested now shows a short "Input not sent" notice. As before, input is never queued or replayed.
- A page that reconnects on its own now takes control automatically only while it is visible and within 30 seconds of losing its connection, when control is most likely still held by that lost connection. Otherwise, if another window or device controls the session, the page stops with "Already controlled elsewhere" and a Take control here button. Opening a session, Reconnect and switching sessions take control as before.

### Fixed

- A view that falls behind while it loads is now stopped at once, so the browser reconnects sooner. Before, the broker could first report the view as live and then stop it, or notice the problem only after all history was sent.
- After this page took control from another window, the next dropped connection no longer leaves it saying "Reconnecting…" forever without trying.
- When the server ends a page that stopped answering its liveness checks, for example a phone that was in the background, the page reconnects instead of showing "This page fell behind".
- A reconnect attempt that times out now really closes its connection. Before, the browser rejected the close, so the old attempt kept its control lease and the next attempt had to take control from it.
- A terminal page or workspace restored with the browser's back or forward button reconnects instead of staying detached, unless it had stopped with a notice, for example because another device took control.
- When a workspace pane stops reattaching, for example because its view kept falling behind, it now says why and offers Retry. Before, it kept showing "Reattaching" with nothing running.
- When the page itself stops a view because of data it cannot use, it now shows a notice with Reconnect instead of freezing silently.

### Testing notes

- Recovery was tested in desktop Chromium against simulated connection loss, stalled connections, server liveness closes, control takeovers, back/forward navigation and hidden pages. Real mobile networks, iOS and low-end hardware were not tested.

## 0.1.3 — 2026-09-25

### Changed

- The help for Fit rows, Fit width and Terminal size now says that these actions fix the tmux window at the new size for every attached terminal, and how to give sizing back.

### Fixed

- A terminal view no longer reconnects over and over while a full-screen program repaints its screen many times per second. A view can now hold up to 1,024 small updates while the browser loads the history, instead of 64; the 4 MiB limit on waiting output is unchanged.
- When the broker drops a view that has fallen behind, its log now names the limit that was reached.

## 0.1.2 — 2026-09-25

### Fixed

- Sessions running a full-screen program, such as an editor, a pager or a monitor, now open without waiting for the program to exit, including after the terminal was resized. Journal rotation and width refit work for them too. When the program exits, the normal screen is restored; after a resize, a few cells that tmux hides can differ. See [terminal reconstruction](docs/terminal-reconstruction.md).
- Composer font changes keep the draft's scroll position after a scroll gesture is interrupted by switching tabs or leaving the window.
- When the recorder refuses to open a session because its source quota is full, every resource reserved for that open is now released.

### Testing notes

- Browser behavior was tested in desktop Chromium and WebKit, including phone-sized viewports. iOS keyboard behavior and low-end hardware were not tested on real devices.

## 0.1.1 — 2026-09-24

### Added

- Old releases are pruned after a successful install or rollback. Five are kept by default; use `--keep-releases <n>` or `PERSEA_KEEP_RELEASES` to change the count, or `--no-prune` to keep every release. The current and previous releases are never removed.
- Each GitHub release includes a source archive, a checksum file and a build provenance attestation.
- Issue templates and a code of conduct.

### Changed

- The installer keeps its deployment lock until every step it started has finished, including cancelled steps. Build steps run without access to the lock.
- The installer refuses to upgrade an install that predates the first public release.

### Removed

- Migration and rollback tools for layouts that predate the first public release.

### Fixed

- On first open, the automatic font size now matches what Fit font gives. Before, a desktop could stay at 24px and overflow, and a phone could open at 9px. An explicit font choice still wins.
- Workspace session chips show the session name instead of one letter.
- A width refit could end the previous attachment with a fault instead of refitting it.
- Changing the composer font no longer moves the draft's scroll position, and no longer interrupts a scroll the user has started.
- The composer no longer keeps a height measured while the temporary focus font was applied, and auto-grow no longer skips a content measurement when an inset update is already pending.
- When recording fails before a rotation starts, the rotation now reports the storage error instead of a generic failure.

### Testing notes

- Browser behavior was tested in desktop Chromium and WebKit, including phone-sized viewports. iOS keyboard behavior and low-end hardware were not tested on real devices.

## 0.1.0 — 2026-09-13

First public release.

### Added

- Browser access to existing and new tmux sessions across configured Unix users.
- Private HTTPS access through Tailscale, with a separate broker for each Unix user.
- Mobile-friendly selection, copying, keyboard controls, and terminal preferences.
- Output history and session reopening, with bounded journal storage.
- Deployment checks, immutable releases, and rollback tooling.

See [release instructions](RELEASING.md) for tagging and publishing.
