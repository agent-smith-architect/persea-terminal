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
- **Image attachments (`internal/broker/notes_assets.go`, `internal/frontdoor/notes_assets_api.go`):**
  Pasted, dragged, or attached raster images (`PNG`, `JPEG`, `GIF`, `WebP`, up
  to `image_upload_max_bytes` and 50 MP decoded pixels) are stored
  content-addressed under `<notes_dir>/assets/<sha256[:32]><ext>` with
  idempotent deduplication, separate realm asset caps (500 files / 128 MiB),
  7-day grace orphan GC piggybacked on daily pruning, and immutable 7-day
  same-origin streaming via `GET /api/notes/asset`. Notes Preview renders
  strictly same-realm `assets/` links via `<img loading="lazy" decoding="async">`
  with click-to-zoom; Send → Insert text rewrites `assets/` links to absolute
  paths so agents in any working directory can read them.
- **Frontdoor API (`internal/frontdoor/notes_api.go`):** Exposes
  `GET /api/notes`, `GET /api/notes/doc` (`ETag`/`304`), `PUT /api/notes/doc`
  (`If-None-Match: *` or `If-Match: "<sha256>"`, CSRF + Same-Origin), and
  `POST /api/notes/mutate` (`set_title`, `delete`, `restore`), advertising
  enabled realms via `<meta name="persea-note-realms">` and the configured
  Notes root via `<meta name="persea-notes-root">` (routing hint only; all
  authorization stays server-side).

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
- [`ui/src/insert_editors.ts`](src/insert_editors.ts): Insert in the Agents menu
  puts its reference into the note being edited, at the cursor
  ([where Insert goes](workspaces.md)). A preview takes none.
- [`ui/src/markdown_render.ts`](src/markdown_render.ts) and
  [`ui/src/math_preview.ts`](src/math_preview.ts): Markdown preview shared with
  the file browser. Display math (`\[ … \]`, `$$ … $$`) and inline math (`$…$`,
  `\(…\)`) become native MathML through a lazy worker, and stay LaTeX when they
  cannot be drawn faithfully. `$` follows the rules of Pandoc and GitHub, so that
  prices and shell variables stay text; text from a terminal never uses it.
- [`ui/src/notes_links.ts`](src/notes_links.ts): Pure path classifier matching
  `<notes_root>/<realm>/<note>.md` and `<notes_root>/<realm>/assets/<32hex>.<ext>`
  strictly to the originating realm so terminals, Quick Shell, Reader Split,
  Markdown previews, and `/file` URLs route Notes paths directly to Notes and
  the dedicated Note image preview (`ui/src/note_image_preview.ts`), refusing
  internal metadata, `.trash/`, traversal, and cross-realm paths without
  querying `/api/files/*` or falling back to an external file previewer.
- [`ui/src/notes_drawer.ts`](src/notes_drawer.ts): Workspace-scoped multi-tab
  drawer (left-dock default, plus standalone `mode: "page"` for `/file`),
  targeted `openNote()` with ETag revalidation and wrapped-text line selection,
  sibling Markdown link navigation, native `<textarea>` + safe Markdown preview,
  SSD-friendly debounced saves (2s idle / 15s max-wait + bounded local recovery
  drafts), non-destructive conflict bar (`Keep both` / `Overwrite` /
  `Reload disk`), 10s Delete Undo, header `⇄` left/right dock flip, and
  realm-checked Send to Terminal Composer. When another side panel (**Files** or
  left/right **Quick Shell**) is open on the opposite edge, clicking `⇄` swaps
  them while keeping both open; when Notes is the sole open side panel in a
  multi-pane workspace, selecting a covered pane temporarily shifts Notes to the
  opposite side without overwriting its saved side preference.
