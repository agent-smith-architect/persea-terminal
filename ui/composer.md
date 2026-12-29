# Composer drafts and Recent prompts

What the Composer keeps, where, and for how long. Dictation into the draft is
described in [dictation.md](dictation.md), attachments in
[clipboard.md](clipboard.md#attached-files).

## In the browser

Every draft and every Insert is stored in `localStorage` first, and works
without a server copy:

- `composer_draft_store.ts` keeps one draft per session and a copy of each
  Insert until its outcome is known;
- `composer_history.ts` keeps Recent prompts: 200 entries and about 1 MiB, for
  72 hours. Prompts that were sent make room first, and of those the ones that the
  server has.

These limits are small because all pages of the origin share about 5 MiB. They do not
apply to what the server lists.

An Insert whose outcome never arrived is listed as **Delivery unknown — check
terminal**, one that did not reach the terminal as **Not sent**. Neither returns
to the draft by itself, because it may have run already.

## On the server

The operator turns it on with `front.composer_retention_days` in the host
manifest; see [deploy/README.md](../deploy/README.md#composer-drafts-on-the-server).
The page is then served with `persea-composer-retention-days` and
`persea-composer-etag`. Without the first, the sync module never starts and the
page sends nothing.

`composer_sync.ts` runs once per document. The Composer and its stores do not
import it: they talk to the port in `composer_sync_port.ts`, so a Composer that is
bundled alone has no sync code and no stylesheet.

### What is sent, and when

| Change | Sent |
|---|---|
| Insert, deletion | after 250 ms, together with changed drafts |
| Draft | 5 s after the last change, 30 s after the first at the latest, and at least 15 s after the last save of drafts alone |
| Anything in the first 5 s of a page | afterwards, so that the panes of a workspace attach first |
| Page hidden | at once, whole operations up to 16 KiB, prompts before drafts |
| After a failure | again after 5 s, doubling up to 60 s, only while the page is visible |

State is read when the page opens or comes back to the front, when a session
list reports a newer revision (`composer_etag`), and when the Composer or Recent
prompts opens after more than 30 s. A state of 1 KiB or more is sent with gzip when the
browser accepts it, which makes it about a quarter as long, and an unchanged one is only
confirmed (304). A reply must begin within 10 s and may then take 180 s. `readInventory()` in `dashboard.ts` is the one
reader of session lists and passes that revision on, for the Dashboard, a
standalone terminal and a workspace alike.

### Rules

- **Text from before is never sent by itself.** Each draft and prompt is marked
  with the server copy (`store_gen`) that it was written under. Text without a mark,
  or with that of another copy, stays in the browser until somebody edits it.
- **Unsent text is not replaced.** A server draft is shown only where the box has
  nothing unsent and no Insert is open. While the operator dictates, composes with an
  input method, browses prompts or confirms an Insert, it waits.
- **No text is lost to a conflict.** Between two changed drafts the one being written
  wins, and the other goes to Recent prompts as **Not sent**.
- **A repeated request changes nothing.** The operation ID of a draft is stored before
  the request, and the next text names the IDs that had no answer (`supersedes`).
  The server records both for every operation, also for one that changes nothing, so a
  save that arrives late cannot undo a clear. What it has forgotten it refuses.
  The rules for this are in `internal/frontdoor/composer_apply.go`.
- **A refusal is remembered.** Text that the server refused is not sent again after a
  reload, only after an edit.
- **A restored backup gets nothing by itself.** When a page knows a later revision than
  the server has, its unsent text loses its mark and stays in the browser until somebody
  edits it. The server refuses requests from such a page (409).
- **A removed draft stays removed.** The removal of another session's draft is kept in
  `localStorage` until the server has confirmed it.
- **Server prompts stay in memory.** They are never copied to `localStorage`, so
  they do not outlive the server's retention there. A server draft that a box shows is
  stored as that session's draft.
- **A draft survives its session.** When tmux restarts, the draft moves to the new
  session of the same name on the same server. A draft whose session is not on this
  page is listed under **All** with a **Draft** badge.

### What the Composer says

| State | Footer of Recent prompts |
|---|---|
| No server copy | Stored in this browser · expires after 72h · never auto-inserts |
| Server copy | Saved on this server for 30 days · never auto-inserts |
| Last request failed | Not synced · kept in this browser |

Text that will not reach the server without another edit is marked **On this device
only**: text from before, and text that the server refused, as a rule because it found
no room.

Recent prompts opens with the newest 100 rows, and **Show more** adds 200 at a time. The
numbers on **This session** and **All** count every prompt. Closing the list or changing
the tab goes back to 100.

**Clear** removes the prompts that had a row at its first click, on every device. While
there are older ones it says how many it takes (**Clear 100**). The older ones stay, and
so does one that arrives before the second click. Drafts of other sessions are removed
one by one.

### Limits

The server keeps one file for all sessions:

| | At most |
|---|---|
| File | 8 MiB |
| One text | 512 KiB as JSON: every Insert that the terminal takes, 256 KiB, also of characters that JSON doubles |
| Prompts | 1,000 |
| Sessions with a draft or prompts | 256 |
| One request | 32 operations, 1 MiB |

They are meant for a page that runs wild. The file is only as long as what is in it. When
it is full, the oldest prompts that reached a terminal make room for new text. Drafts and
all other prompts are never dropped for it.

Each change writes the whole file, and each device that is open then reads it. To measure
that: `go test -run '^$' -bench ComposerState ./internal/frontdoor`.

## Tests

- `npm run test:composer-durability` and `npm run test:composer-sync`: stores, and what
  is sent when.
- `npm run test:composer-durability-browser`: without a server copy.
- `npm run test:composer-sync-browser`: several devices against a real front door,
  broker and tmux, in Chromium and WebKit. It needs Go and tmux. It also holds
  `test/fixtures/cold_workspace_load.json`, from which the front door's request budget
  is tested, against the requests of a real six-pane workspace.
