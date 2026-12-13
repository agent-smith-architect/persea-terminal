# Durable Markdown Notes

Persea Terminal provides an opt-in, realm-scoped **Notes** drawer for taking
working Markdown notes alongside terminal sessions and sharing them directly
with CLI agents by file path.

## Architecture & ownership

- **Storage (`internal/broker/notes.go`):** Each realm broker with `"notes": true`
  owns an exact-`0700` directory (`<notes_root>/<realm>`, default
  `/var/lib/persea-terminal-notes/<realm>`) outside all `file_browser.roots`,
  staging, reviews, and front-door state. Every note is stored as pure UTF-8
  Markdown (`.md`) with zero hidden metadata comments so agents running under
  the realm UID can read and edit it directly.
- **Custom titles:** Display titles live in a broker-managed `.titles.json`
  sidecar updated with `expected_title` compare-and-swap so renaming a note
  never changes its filename or invalidates paths already shared with agents.
- **Trash & Undo:** Deleting a note moves it into `.trash/` with a deletion
  timestamp sidecar, reserves the filename for 30 seconds for one-click Undo
  (`restore` via atomic `link()`), and prunes entries 30 days after deletion.
- **Frontdoor API (`internal/frontdoor/notes_api.go`):** Exposes
  `GET /api/notes`, `GET /api/notes/doc` (`ETag`/`304`), `PUT /api/notes/doc`
  (`If-None-Match: *` or `If-Match: "<sha256>"`, CSRF + Same-Origin), and
  `POST /api/notes/mutate` (`set_title`, `delete`, `restore`), advertising
  enabled realms via `<meta name="persea-note-realms">`.

## UI modules

- [`ui/src/docked_drawer.ts`](src/docked_drawer.ts): Shared non-disturbing
  top-layer overlay drawer (`popover="manual"` + nonced `<style>` sheet for
  zero inline `[style]` attributes) reused by `FilePreviewDrawer` and
  `NotesDrawer`.
- [`ui/src/notes_api.ts`](src/notes_api.ts): Typed API client with CSRF refresh
  and conservative `strictAppendOnlyMerge()`.
- [`ui/src/notes_paste.ts`](src/notes_paste.ts): Safe `parse5.parseFragment`
  HTML-to-Markdown paste converter (bounded input size, depth, and node count;
  ANSI escape stripping; dynamic code fences; strict HTTP(S) URL validation).
- [`ui/src/notes_drawer.ts`](src/notes_drawer.ts): Workspace-scoped multi-tab
  drawer (left-dock default), native `<textarea>` + safe Markdown preview,
  SSD-friendly debounced saves (2s idle / 15s max-wait + bounded local recovery
  drafts), non-destructive conflict bar (`Keep both` / `Overwrite` /
  `Reload disk`), 10s Delete Undo, and realm-checked Send to Terminal Composer.
