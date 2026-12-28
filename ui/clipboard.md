# Shared Clipboard behavior

Dashboard and the terminal expose the same Clipboard dialog. The clipboard icon
opens it when no terminal text is selected; a selected range still turns that
control into Copy. The terminal menu (`≡`) exposes secondary controls (Keys,
Attach file, Keyboard settings, Help, Scrollback, and Hide keyboard while a
keyboard is active) without duplicating primary top-bar routes (Clipboard,
Composer, Session switcher) or raw key buttons.

![Shared Clipboard dialog over a live terminal showing direct device paste and shared text and image items](../docs/images/clipboard-desktop.png)

Action feedback floats below the dialog header without changing the list's
bounds, scroll height or scroll position. A short fade and 4px translation
smooth its appearance and dismissal; reduced-motion mode removes animation.
Success is green with a check mark, errors are red with a warning icon, and
informational/progress messages use blue. Text explains the outcome independently
of color. Success and informational messages clear after five seconds, paused
while hovered with a mouse or focused. Errors and progress remain until dismissed,
replaced or a view change. Every message has a 44px dismiss control; keyboard
dismissal returns focus to the dialog's Close control. Older timers cannot clear
newer messages. The polite status region announces feedback without taking focus.
Closing the dialog clears its message and timers. Composer insertion receipts
show the result and hide control; composer font size is configured in Dashboard
Settings → Appearance. In the composer itself, a **Fix** helper appears when
smart punctuation is detected in a draft, while **Clear** appears only when a
draft or staged attachment is present.

The floating, dismissible message follows [Carbon's toast guidance](https://carbondesignsystem.com/components/notification/usage/).
Announcements follow the [W3C status message guidance](https://www.w3.org/WAI/WCAG22/Understanding/status-messages.html).

The dialog opens one list of text and images, ordered by their latest update.
Exact repeated text or image content reuses its existing item, moves it to the
top, and renews its expiry without shortening a longer retention choice.
Reading, copying an existing row, and pasting do not renew it. Dashboard
Clipboard settings select the default retention (initially 30 minutes). Each
row can set its expiry to 30 minutes, 4 hours, 1 day, 1 week, 30 days, or no
expiry. An explicit choice sets that duration from the current update time;
it can shorten a duration or replace No expiry. Repeating a choice restarts
that duration without adding the remaining time. Existing permanent snippets
remain permanent unless explicitly changed. Remaining time is orange below 15 minutes
and red below 5 minutes. Storage remains bounded; explicitly retained items
are protected from automatic eviction. See the server contract for limits.
Long countdowns show whole hours plus minutes, or days plus hours, instead of
rounding every partial hour/day upward. A small server/device clock difference
must not make a freshly selected four-hour duration read as five hours.

## Copying and importing

- Persea's terminal Copy writes both rich HTML (`text/html` using a concrete,
  cross-platform monospace font stack — `Menlo, Consolas, DejaVu Sans Mono,
  Liberation Mono, Monaco, monospace` — and `white-space: pre-wrap` without an
  opaque canvas background or fixed shrunk font size so pasted text preserves
  monospace alignment and adapts cleanly to light or dark rich-text documents
  such as Apple Notes, Mail, or Word while preserving ANSI/RGB accent colors,
  explicit highlight/inverse backgrounds, bold, dim, italic, underline, and
  strikethrough) and plain text (`text/plain`) to the local device clipboard
  for live, history, and frozen Select copies, falling back to `writeText`
  when `ClipboardItem` is unavailable, while independently storing plain text
  in the shared clipboard. A shared-store outage must not prevent a successful
  local copy. Feedback distinguishes the two outcomes.
- Desktop mouse selection supports `Shift+Click` selection extension across
  normal-screen scrollback history rows and across the history/live boundary in
  both directions (in addition to live-screen selection and cross-boundary drag)
  without jumping scroll or emitting mouse-reporting bytes when mouse tracking
  is active.
- A trusted browser Copy (`Cmd+C`/`Ctrl+C` with a selection) in Persea's
  terminal or frozen selection populates both `text/html` and `text/plain` on
  the clipboard event and shares the plain text (composer and Clipboard editor
  copies remain plain text). Ctrl+C without a selection retains its terminal
  interrupt behavior.
- **Preview formatted** in Quick actions, and **Preview** in Reader Split, show
  the selected text as Markdown in a dialog. With nothing selected they show the
  answer on screen: the rows in view and those above and below them, up to the
  next row that starts at the left edge. **View formulas**, at the top right of
  the terminal while a formula is in view, opens the same dialog. What is copied
  while it is open, with a button or with `Cmd+C`/`Ctrl+C`, stays on this device
  and is not added to the shared clipboard.
- That dialog draws `\[ … \]` and `$$ … $$` on lines of their own, and `\( … \)`
  in a sentence if it contains a TeX command. `$ … $` and `[ … ]` stay text, as
  does everything else that shells and regular expressions also use.
- Copying outside Persea is pasted directly into a terminal with the central
  **Paste from this device** action at the top of Clipboard (or saved to the
  shared store without pasting via **Save from device**; on the Dashboard, the
  central **Paste from device** action imports directly into the shared list).
  The app does not monitor other applications or read the OS clipboard during
  polling. Browser permissions and trusted gestures govern clipboard access.
  Direct terminal paste checks terminal authority before and after reading the
  device clipboard, delivers through the existing input/composer boundary, and
  independently shares storable content in the background so store outages or
  the 16 MB shared-text limit never block local pasting. When an API is
  unavailable, Add text accepts native paste and Add image opens the device
  picker. Native image paste directly in the terminal (`Cmd+V`/`Ctrl+V`) or
  inside the dialog also stages/adds an image without intercepting plain-text
  paste. An empty or refused read leaves the list open with a status message.
  Cancelling the device file picker does not cancel its parent Clipboard dialog.
- Copying an existing shared item does not create another copy or extend its
  deadline. Saving edited text updates its shared item, renews expiry, and
  merges an exact duplicate if one exists. Images can be copied when
  supported or downloaded. Safari's image write starts in the gesture with a
  promised PNG representation, before the authenticated image fetch settles.
- When a terminal app's automatic copy cannot reach the device clipboard,
  Clipboard shows a persistent retry notice. Its Copy action is bound to that
  exact value and only retries local delivery. Failed, unrelated, and stale
  copies do not clear the notice; a matching successful copy does.
- A program's own copy (OSC 52) can hold up to 1 MB. A larger one is not saved
  anywhere, and a message says so. With its default settings tmux discards a
  copy over about 768 KB before Persea sees it, so no message can appear.

## Large text

An item can hold up to 16 MB of text. The list never carries text over 16 KiB:
such a row shows its first characters and its size, and Copy, Paste, Download,
and Attach read the whole text when chosen. If the item was deleted or changed
in the meantime, the action says so instead of using other text.

Text over 256 KiB opens as a read-only preview with Copy, Download, and, in a
terminal, Attach. Laying out more text than that in an editor stalls phones.
Saved edits are limited to 1 MB.

One terminal paste carries at most 256 KB, because it must reach the program as
one input frame: splitting it could leave the program inside half a bracketed
paste. Longer pastes, whether from the device, a native `Cmd+V`/`Ctrl+V`, or a
shared item, are attached to the composer as `clipboard.txt`, and Insert sends
its path. When the session cannot take attachments, a message states the limit.
Neither case sends part of the text or pauses typing. The realm's upload limit
still applies to the attached file, which shows the refusal if it is over.

## Attached files

When the realm has the file browser enabled, a file attached to the composer is
a button that opens it in the file preview. The draft keeps its focus and
selection; opened from the keyboard, the preview takes focus and returns it on
close. The same file opens from its path in the terminal after Insert. Without
the file browser the attachment is a plain label.

The preview calls the file by the name it was attached under. That name never
leaves the browser: this tab remembers it, and elsewhere the stored name
(`file-<id>.txt`) appears. Attached files are temporary, so the preview shows
how long is left and says so when one has expired. The server may drop one early
to make room for others. Once any tab finds a file gone, the composer marks the
attachment as expired and does not insert its path; Retry attaches it again.

Edit is offered for attached UTF-8 text of up to 2 MiB, and only there: files
under a browser root are read-only. Larger text can still be previewed and
downloaded. Save (`Ctrl+S`/`Cmd+S`) replaces the text at the same path, so it
works before and after Insert, and keeps the byte order mark and line endings.
A file that mixes line endings is saved with LF, which the editor announces.
Saving never extends the file's life.

Typed text is dropped only by Discard. Escape, closing the preview, and opening
another file ask first when there are unsaved changes; closing the tab triggers
the browser's own warning. Moving to another workspace in the same tab keeps the
unsaved text of up to 16 files, and brings it back when the file is edited again.
If the file changed since it was opened, Save asks before replacing it, and
Discard shows the newer text. If it has expired, the text stays in the editor to
copy.

A saved edit updates the attachment in every open tab. The composer reads the
file back after a save, so Retry after expiry uploads the text as last saved
even if two tabs saved at almost the same time. If the file is gone before the
composer knows which text is the latest, it asks to attach the file again
instead of offering Retry.

The front door accepts the save as `PUT /api/session-files?realm=…&path=…` with
the raw text, the CSRF header, and `If-Match` holding the SHA-256 of the text
the edit started from. The realm's broker replaces the file atomically, and
only if it is a file it staged itself: a regular, owner-only `file-<id>` entry
directly inside that realm's staging directory. A repeated save of the same
text succeeds, so a lost response is safe to retry.

## Terminal authority and cancellation

Opening or adding text enters an editor with Save and Cancel (plus an explicit
Paste action in terminal mode). Save updates shared storage; Cancel returns to
the list. Neither sends terminal input; only the explicit Paste action sends
text (and shares storable added text in the background).
Rows expose separate copy, paste, and delete actions; Delete is visually
distinct. Text Paste uses the existing input boundary and adds no Enter. The
existing unsafe multiline policy can route text to the composer for further
review. Dragging and dropping files or images onto the terminal viewport stages
them into the composer for review without sending terminal bytes. When staged
paths are inserted into the terminal, the composer appends a compact remaining-TTL
tag (for example `[temp, ~6h TTL]`) after a space so agents receiving the path
know the staged copy is temporary without interfering with path splitting. When an
unacknowledged OSC 52 terminal copy awaits local delivery, the toolbar
clipboard button shows a subtle indicator dot without eager background polling.

To attach an image, the client fetches its original bytes after the operator
asks to add it to the composer.
The dialog lifetime and destination identity must still match after that fetch.
Existing composer staging handles realm ownership, limits, cancellation, and
the final attachment path. Removing an attachment before Send sends no input.

There is no universal terminal undo after delivery: shells and terminal apps
can process bytes immediately. Do not implement guessed backspaces, Ctrl+U,
or another control sequence as a generic undo. Cancellation belongs before
the input boundary.

## Ownership and verification

`SnippetService` owns the document's text snapshot, mutations, revision
reconciliation, and OSC 52 coalescing. `ClipboardImages` owns a separate binary
API client. `ClipboardPreferencesService` owns the versioned default retention
and reconciles concurrent changes. Each content client has one single-flight poll loop while a visible view is
retained; hiding the document pauses polling and returning refreshes it.
The dialog owns its view, focus return, pending gestures, and operation lifetime.
Polling must not replace a row under a held pointer, disrupt an open native
expiry selector, or take focus from an editor.
Native selectors use focus as their ownership boundary: their OS popup may
consume pointer release outside the document, so they must not enter the
held-pointer set. A committed selection blurs the selector and shows saving
feedback until the service has reconciled the new revision.

`TerminalKeysPanel` keeps advanced configured sequences available in keyboard
settings and explicit favorites. Everyday All keys exposes ordinary groups;
it does not present the former Sequences/prefix chooser. Prefix bytes are sent
to the terminal program, where a nested tmux or screen instance may use them;
they do not control Persea's outer tmux. Panel background taps preserve the
active terminal/composer editor without preventing a native scrolling gesture.

Run `npm run test:clipboard-browser` for the Chromium/WebKit cross-device text,
image, cancellation, expiry, and access-boundary checks. Existing ergonomics,
workspace, session-switch, scroll-geometry, and key-panel gates retain their
original input and layout guarantees. OS clipboard prompts and the native
iPhone software keyboard require hardware verification; desktop WebKit alone
does not prove them.
