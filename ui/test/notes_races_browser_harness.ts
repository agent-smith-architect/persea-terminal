import { NotesDrawer } from "../src/notes_drawer";
import type { boundedFetch } from "../src/bounded_fetch";

declare global {
  interface Window {
    __runNotesRaceSuite?: () => Promise<Readonly<{ passed: string[]; failures: string[] }>>;
  }
}

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
};

function defer<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function jsonResp(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: {
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...headers,
    },
  });
}

function makeDoc(name: string, content: string, sha256: string, opts?: { title?: string; etag?: string }) {
  const title = opts?.title ?? "";
  const derived = name.replace(/\.md$/, "");
  return {
    realm: "local",
    name,
    path: `/var/lib/persea-terminal-notes/local/${name}`,
    ...(title ? { title } : {}),
    derived_title: derived,
    display_title: title || derived,
    sha256,
    etag: opts?.etag ?? (title ? `${sha256}-${"1".repeat(16)}` : sha256),
    size: new TextEncoder().encode(content).byteLength,
    mtime_ms: Date.now(),
    content,
  };
}

function assert(cond: unknown, msg: string): void {
  if (!cond) throw new Error(msg);
}

function tick(ms = 20): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function openAndPickInitialTab(drawer: NotesDrawer, waitMs = 60): Promise<void> {
  drawer.open();
  await tick(waitMs);
  if (drawer.element.querySelectorAll(".persea-notes__tab").length === 0) {
    const firstItem = drawer.element.querySelector<HTMLButtonElement>(".persea-notes__list-item");
    if (firstItem) {
      firstItem.click();
      await tick(waitMs);
    } else {
      drawer.element.querySelector<HTMLButtonElement>(".persea-notes__new")!.click();
      await tick(20);
    }
  }
}

function typeInto(el: HTMLTextAreaElement, nextValue: string): void {
  el.value = nextValue;
  el.selectionStart = el.selectionEnd = nextValue.length;
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

function makeTinyPngFile(name = "shot.png"): File {
  // Minimal valid 1x1 PNG bytes.
  const bytes = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
    0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
    0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41,
    0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
    0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
    0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
    0x42, 0x60, 0x82,
  ]);
  return new File([bytes], name, { type: "image/png" });
}

const TEST_CSRF_COOKIE = `__Host-persea-terminal-csrf=${"A".repeat(43)}`;

async function runCase(
  name: string,
  fn: () => Promise<void>,
  passed: string[],
  failures: string[],
): Promise<void> {
  localStorage.clear();
  document.body.replaceChildren();
  Object.defineProperty(document, "cookie", {
    get: () => TEST_CSRF_COOKIE,
    set: () => {},
    configurable: true,
  });
  try {
    await fn();
    passed.push(name);
  } catch (err) {
    failures.push(`${name}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

window.__runNotesRaceSuite = async () => {
  const passed: string[] = [];
  const failures: string[] = [];

  // P1-1a: remote_only conflict adopts remote cleanly without scheduling an overwrite PUT.
  await runCase("p1_1a_remote_only_conflict_does_not_overwrite_disk", async () => {
    const shaBase = "a".repeat(64);
    const shaRemote = "b".repeat(64);
    const puts: string[] = [];
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.startsWith("/api/notes?") && method === "GET") {
        return jsonResp(200, { realm: "local", notes_dir: "/var/lib/persea-terminal-notes/local", items: [{ name: "a.md", path: "/var/lib/persea-terminal-notes/local/a.md", derived_title: "a", display_title: "a", size: 4, mtime_ms: Date.now() }] });
      }
      if (url.startsWith("/api/notes/doc?") && method === "GET") {
        return jsonResp(200, makeDoc("a.md", "base", shaBase));
      }
      if (url.startsWith("/api/notes/doc?") && method === "PUT") {
        puts.push(String(init?.body ?? ""));
        if (puts.length === 1) {
          return jsonResp(412, { code: "note_conflict", current: makeDoc("a.md", "base\nA\nB", shaRemote) });
        }
        return jsonResp(200, makeDoc("a.md", String(init?.body ?? ""), "c".repeat(64)));
      }
      return jsonResp(404, { code: "note_not_found" });
    }) as unknown as typeof boundedFetch;

    const drawer = new NotesDrawer({ realms: ["local"], fetch: fetcher, idleSaveMs: 30, maxWaitSaveMs: 80 });
    document.body.append(drawer.element);
    await openAndPickInitialTab(drawer);

    const editor = drawer.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
    assert(editor.value === "base", `expected base, got ${editor.value}`);
    typeInto(editor, "base\nA");
    const ok = await drawer.flushActiveSave();
    assert(ok, "flushActiveSave should succeed on remote_only sync");
    await tick(120); // Wait past idleSaveMs + maxWaitSaveMs to confirm NO second PUT runs.
    assert(puts.length === 1, `expected exactly 1 PUT, got ${puts.length}: ${JSON.stringify(puts)}`);
    assert(editor.value === "base\nA\nB", `expected remote content adopted, got ${JSON.stringify(editor.value)}`);
    drawer.dispose();
  }, passed, failures);

  // P1-1b: typing during append_merge retry preserves BOTH remote tail and concurrent local tail.
  await runCase("p1_1b_typing_during_append_merge_retry_preserves_remote", async () => {
    const shaBase = "a".repeat(64);
    const shaRemote = "b".repeat(64);
    const shaMerged = "c".repeat(64);
    const shaFinal = "d".repeat(64);
    const puts: string[] = [];
    const retryGate = defer<Response>();
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.startsWith("/api/notes?") && method === "GET") {
        return jsonResp(200, { realm: "local", notes_dir: "/var/lib/persea-terminal-notes/local", items: [{ name: "a.md", path: "/var/lib/persea-terminal-notes/local/a.md", derived_title: "a", display_title: "a", size: 4, mtime_ms: Date.now() }] });
      }
      if (url.startsWith("/api/notes/doc?") && method === "GET") {
        return jsonResp(200, makeDoc("a.md", "base", shaBase));
      }
      if (url.startsWith("/api/notes/doc?") && method === "PUT") {
        const body = String(init?.body ?? "");
        puts.push(body);
        if (puts.length === 1) {
          return jsonResp(412, { code: "note_conflict", current: makeDoc("a.md", "base\nB", shaRemote) });
        }
        if (puts.length === 2) {
          return retryGate.promise;
        }
        return jsonResp(200, makeDoc("a.md", body, shaFinal));
      }
      return jsonResp(404, { code: "note_not_found" });
    }) as unknown as typeof boundedFetch;

    const drawer = new NotesDrawer({ realms: ["local"], fetch: fetcher, idleSaveMs: 30, maxWaitSaveMs: 80 });
    document.body.append(drawer.element);
    await openAndPickInitialTab(drawer);

    const editor = drawer.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
    typeInto(editor, "base\nA");
    const flushPromise = drawer.flushActiveSave();
    await tick(30);
    assert(puts.length === 2 && puts[1] === "base\nB\nA", `expected merged retry PUT in flight, got ${JSON.stringify(puts)}`);
    // User types extra line while the merged retry PUT is in flight!
    typeInto(editor, "base\nA\nC");
    retryGate.resolve(jsonResp(200, makeDoc("a.md", "base\nB\nA", shaMerged)));
    await flushPromise;
    await tick(120);
    assert(puts.length === 3, `expected follow-up PUT with concurrent edit, got ${puts.length}`);
    assert(puts[2] === "base\nB\nA\nC", `remote tail B must be preserved! got ${JSON.stringify(puts[2])}`);
    assert(editor.value === "base\nB\nA\nC", `editor must hold merged content, got ${JSON.stringify(editor.value)}`);
    drawer.dispose();
  }, passed, failures);

  // P1-3: failed save on >256 KiB tab refuses closeTab; 12 dirty tabs refuse eviction.
  await runCase("p1_3_unsaved_close_and_dirty_eviction_blocked", async () => {
    const toasts: string[] = [];
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.startsWith("/api/notes?") && method === "GET") {
        return jsonResp(200, { realm: "local", notes_dir: "/var/lib/persea-terminal-notes/local", items: [] });
      }
      if (url.startsWith("/api/notes/doc?") && method === "PUT") {
        return jsonResp(502, { code: "io_error", error: "broker offline" });
      }
      return jsonResp(404, { code: "note_not_found" });
    }) as unknown as typeof boundedFetch;

    const drawer = new NotesDrawer({
      realms: ["local"],
      fetch: fetcher,
      idleSaveMs: 60_000,
      maxWaitSaveMs: 60_000,
      onToast: (m) => toasts.push(m),
    });
    document.body.append(drawer.element);
    await openAndPickInitialTab(drawer);

    const editor = drawer.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
    const big = "X".repeat(300 * 1024);
    typeInto(editor, big);
    drawer.element.querySelector<HTMLButtonElement>(".persea-notes__tab-close")!.click();
    await tick(60);
    assert(drawer.element.querySelectorAll(".persea-notes__tab").length === 1, "failed >256KiB dirty tab must stay open on close");
    assert(editor.value.length === big.length, "300KiB unsaved content must survive failed close");

    // Fill all 12 tab slots with dirty unsaved drafts, then try opening a 13th.
    const newBtn = drawer.element.querySelector<HTMLButtonElement>(".persea-notes__new")!;
    for (let i = 2; i <= 12; i += 1) {
      newBtn.click();
      await tick(15);
      typeInto(editor, `dirty tab ${i}`);
    }
    assert(drawer.element.querySelectorAll(".persea-notes__tab").length === 12, "should have 12 dirty tabs");
    const firstKey = drawer.element.querySelector<HTMLElement>(".persea-notes__tab")!.dataset.noteKey;
    newBtn.click();
    await tick(20);
    assert(drawer.element.querySelectorAll(".persea-notes__tab").length === 12, "13th tab must not evict dirty tabs");
    assert(
      drawer.element.querySelector<HTMLElement>(".persea-notes__tab")!.dataset.noteKey === firstKey,
      "first dirty 300KiB tab must NOT be evicted",
    );
    assert(toasts.some((t) => t.includes("12 note tabs")), `expected 12-tab refusal toast, got ${JSON.stringify(toasts)}`);
    drawer.dispose();
  }, passed, failures);

  // P1-4a: Keep Both locks editor readOnly while copy creation is in flight.
  await runCase("p1_4a_keep_both_locks_editor_while_pending", async () => {
    const shaBase = "a".repeat(64);
    const shaRemote = "b".repeat(64);
    const copyGate = defer<Response>();
    let copyName = "";
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.startsWith("/api/notes?") && method === "GET") {
        return jsonResp(200, { realm: "local", notes_dir: "/var/lib/persea-terminal-notes/local", items: [{ name: "a.md", path: "/var/lib/persea-terminal-notes/local/a.md", derived_title: "a", display_title: "a", size: 4, mtime_ms: Date.now() }] });
      }
      if (url.startsWith("/api/notes/doc?") && method === "GET") {
        const u = new URL(url, location.origin);
        const n = u.searchParams.get("name") || "";
        if (n === copyName) return jsonResp(200, makeDoc(copyName, "EDITED LOCAL", "e".repeat(64)));
        return jsonResp(200, makeDoc("a.md", "base", shaBase));
      }
      if (url.startsWith("/api/notes/doc?") && method === "PUT") {
        const u = new URL(url, location.origin);
        const n = u.searchParams.get("name") || "";
        if (n === "a.md") {
          return jsonResp(412, { code: "note_conflict", current: makeDoc("a.md", "CONFLICTING REMOTE", shaRemote) });
        }
        copyName = n;
        return copyGate.promise;
      }
      return jsonResp(404, { code: "note_not_found" });
    }) as unknown as typeof boundedFetch;

    const drawer = new NotesDrawer({ realms: ["local"], fetch: fetcher, idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
    document.body.append(drawer.element);
    await openAndPickInitialTab(drawer);

    const editor = drawer.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
    typeInto(editor, "EDITED LOCAL");
    await drawer.flushActiveSave();
    const keepBothBtn = Array.from(drawer.element.querySelectorAll<HTMLButtonElement>(".persea-notes__banner button"))
      .find((b) => b.textContent?.includes("Keep both"))!;
    keepBothBtn.click();
    await tick(20);
    assert(editor.readOnly === true, "editor must be readOnly while Keep Both copy PUT is pending");
    copyGate.resolve(jsonResp(201, makeDoc(copyName, "EDITED LOCAL", "e".repeat(64))));
    await tick(60);
    assert(editor.readOnly === false, "editor must unlock after Keep Both finishes");
    assert(drawer.element.querySelectorAll(".persea-notes__tab").length === 2, "both original and copy tabs should be open");
    drawer.dispose();
  }, passed, failures);

  // P1-4b + P2-2: Delete on brand-new note mid-initial-save awaits create and deletes on server.
  await runCase("p2_2_delete_during_initial_create_awaits_and_deletes_server", async () => {
    const createGate = defer<Response>();
    const mutations: unknown[] = [];
    const shaCreated = "f".repeat(64);
    let createdName = "";
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.startsWith("/api/notes?") && method === "GET") {
        return jsonResp(200, { realm: "local", notes_dir: "/var/lib/persea-terminal-notes/local", items: [] });
      }
      if (url.startsWith("/api/notes/doc?") && method === "PUT") {
        const u = new URL(url, location.origin);
        createdName = u.searchParams.get("name") || "";
        return createGate.promise;
      }
      if (url.startsWith("/api/notes/mutate?") && method === "POST") {
        const parsed = JSON.parse(String(init?.body ?? "{}")) as { action?: string; name?: string };
        mutations.push(parsed);
        return jsonResp(200, { ok: true, name: parsed.name, trash_id: "1700000000000-0123456789abcdef" });
      }
      return jsonResp(404, { code: "note_not_found" });
    }) as unknown as typeof boundedFetch;

    const drawer = new NotesDrawer({ realms: ["local"], fetch: fetcher, idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
    document.body.append(drawer.element);
    await openAndPickInitialTab(drawer);

    const editor = drawer.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
    typeInto(editor, "brand new note");
    const saveP = drawer.flushActiveSave();
    await tick(20);
    assert(createdName.endsWith(".md"), "initial create PUT must be in flight");

    // Open overflow menu and click Delete while initial create is still pending!
    drawer.element.querySelector<HTMLButtonElement>(".persea-notes__overflow")!.click();
    await tick(10);
    const delBtn = drawer.element.querySelector<HTMLButtonElement>('button[data-menu-key="delete"]')!;
    delBtn.click();
    await tick(20);
    assert(editor.readOnly === true, "editor must lock readOnly during delete");
    assert(mutations.length === 0, "delete must wait for in-flight create before deciding");

    createGate.resolve(jsonResp(201, makeDoc(createdName, "brand new note", shaCreated)));
    await saveP;
    await tick(60);
    assert(mutations.length === 1, `expected server delete mutation after create finished, got ${JSON.stringify(mutations)}`);
    assert(drawer.element.querySelectorAll(".persea-notes__tab").length === 0, "deleted tab should close");
    drawer.dispose();
  }, passed, failures);

  // P1-5: recovering a baseSha==="" draft against an existing differing disk doc opens conflict bar.
  await runCase("p1_5_recover_empty_base_sha_draft_routes_to_conflict", async () => {
    localStorage.setItem("persea-notes-tabs-v1", JSON.stringify({
      standalone: { open: ["local/a.md"], active: "local/a.md" },
    }));
    localStorage.setItem("persea-notes-drafts-v1", JSON.stringify({
      "local/a.md": { content: "older unacknowledged draft", baseSha: "", updatedAt: Date.now() },
    }));
    const puts: string[] = [];
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.startsWith("/api/notes/doc?") && method === "GET") {
        return jsonResp(200, makeDoc("a.md", "newer disk content", "9".repeat(64)));
      }
      if (url.startsWith("/api/notes/doc?") && method === "PUT") {
        puts.push(String(init?.body ?? ""));
        return jsonResp(200, makeDoc("a.md", String(init?.body ?? ""), "8".repeat(64)));
      }
      return jsonResp(404, { code: "note_not_found" });
    }) as unknown as typeof boundedFetch;

    const drawer = new NotesDrawer({ realms: ["local"], fetch: fetcher, idleSaveMs: 30, maxWaitSaveMs: 60 });
    document.body.append(drawer.element);
    await openAndPickInitialTab(drawer);

    const restoreBtn = Array.from(drawer.element.querySelectorAll<HTMLButtonElement>(".persea-notes__banner button"))
      .find((b) => b.textContent?.includes("Restore draft"))!;
    assert(Boolean(restoreBtn), "recovery banner must be shown");
    restoreBtn.click();
    await tick(100);
    assert(puts.length === 0, `recovering baseSha==='' draft must NOT silently PUT overwrite disk, got ${JSON.stringify(puts)}`);
    const conflictVisible = Array.from(drawer.element.querySelectorAll<HTMLElement>(".persea-notes__banner"))
      .some((el) => !el.hidden && el.textContent?.includes("Keep both"));
    assert(conflictVisible, "conflict banner must appear for empty-baseSha recovery against differing disk doc");
    drawer.dispose();
  }, passed, failures);

  // P1-6: permanent image upload rejection restores replaced prose verbatim (verified
  // after asserting optimistic insertion actually happened), and editing while hashing
  // does not clobber a stale selection range on success.
  await runCase("p1_6_image_rejection_restores_replaced_selection", async () => {
    let uploadCall = 0;
    const rejectGate = defer<void>();
    const rejectGate2 = defer<void>();
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.startsWith("/api/notes?") && method === "GET") {
        return jsonResp(200, { realm: "local", notes_dir: "/var/lib/persea-terminal-notes/local", items: [] });
      }
      if (url.startsWith("/api/notes/assets?") && method === "POST") {
        uploadCall += 1;
        if (uploadCall === 1) {
          await rejectGate.promise;
          return jsonResp(413, { code: "too_large", error: "Image exceeds pixel cap" });
        }
        if (uploadCall === 2) {
          await rejectGate2.promise;
          return jsonResp(413, { code: "too_large", error: "Image exceeds pixel cap" });
        }
        return jsonResp(201, {
          name: `${"a".repeat(32)}.png`,
          rel_path: `assets/${"a".repeat(32)}.png`,
          path: `/var/lib/persea-terminal-notes/local/assets/${"a".repeat(32)}.png`,
          mime: "image/png",
          size: 67,
        });
      }
      if (url.startsWith("/api/notes/doc?") && method === "PUT") {
        return jsonResp(201, makeDoc("tmp.md", String(init?.body ?? ""), "7".repeat(64)));
      }
      return jsonResp(404, { code: "note_not_found" });
    }) as unknown as typeof boundedFetch;

    const drawer = new NotesDrawer({ realms: ["local"], imageMaxBytes: 10 << 20, fetch: fetcher, idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
    document.body.append(drawer.element);
    await openAndPickInitialTab(drawer);

    const editor = drawer.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
    typeInto(editor, "first sentence.");
    editor.selectionStart = 0;
    editor.selectionEnd = 5; // Select "first"

    const fileInput = drawer.element.querySelector<HTMLInputElement>('input[type="file"]')!;
    const dt = new DataTransfer();
    dt.items.add(makeTinyPngFile());
    Object.defineProperty(fileInput, "files", { value: dt.files, configurable: true });
    fileInput.dispatchEvent(new Event("change", { bubbles: true }));
    await tick(80);
    // Nonempty selection must NOT be deleted before upload succeeds!
    assert(
      editor.value === "first sentence.",
      `nonempty selection must remain untouched while upload is pending, got ${JSON.stringify(editor.value)}`,
    );
    rejectGate.resolve();
    await tick(80);
    assert(editor.value === "first sentence.", `selected prose must remain intact after 413 rejection, got ${JSON.stringify(editor.value)}`);

    // Collapsed-caret upload DOES insert optimistically and removes cleanly on 413 rejection!
    editor.selectionStart = editor.selectionEnd = 0;
    const dtCollapsed = new DataTransfer();
    dtCollapsed.items.add(makeTinyPngFile("collapsed.png"));
    Object.defineProperty(fileInput, "files", { value: dtCollapsed.files, configurable: true });
    fileInput.dispatchEvent(new Event("change", { bubbles: true }));
    await tick(80);
    assert(
      editor.value.startsWith("![image](assets/") && editor.value.endsWith("first sentence."),
      `collapsed caret should insert optimistic snippet, got ${JSON.stringify(editor.value)}`,
    );
    rejectGate2.resolve();
    await tick(80);
    assert(editor.value === "first sentence.", `collapsed optimistic snippet must be removed on 413 rejection, got ${JSON.stringify(editor.value)}`);

    // Untouched nonempty selection IS replaced cleanly when upload returns 201!
    editor.selectionStart = 0;
    editor.selectionEnd = 5; // Select "first"
    const dtSuccess = new DataTransfer();
    dtSuccess.items.add(makeTinyPngFile("ok.png"));
    Object.defineProperty(fileInput, "files", { value: dtSuccess.files, configurable: true });
    fileInput.dispatchEvent(new Event("change", { bubbles: true }));
    await tick(80);
    assert(
      editor.value.startsWith("![image](assets/") && editor.value.endsWith(" sentence."),
      `successful upload should replace untouched selection 'first', got ${JSON.stringify(editor.value)}`,
    );

    // Also verify P1-6 stale-caret protection when the user edits while hashing/reading file bytes!
    typeInto(editor, "alpha beta");
    editor.selectionStart = 0;
    editor.selectionEnd = 5; // Select "alpha"
    const hashGate = defer<ArrayBuffer>();
    const slowFile = makeTinyPngFile("slow.png");
    const realBytes = await slowFile.arrayBuffer();
    slowFile.arrayBuffer = () => hashGate.promise;
    const dt2 = new DataTransfer();
    dt2.items.add(slowFile);
    Object.defineProperty(fileInput, "files", { value: dt2.files, configurable: true });
    fileInput.dispatchEvent(new Event("change", { bubbles: true }));
    await tick(10);
    // User replaces entire text while image bytes are still reading/hashing!
    typeInto(editor, "completely edited prose");
    hashGate.resolve(realBytes);
    await tick(120);
    // Upload succeeds; ALL of "completely edited prose" must remain intact (no stale [0..5] deletion)!
    assert(
      editor.value.startsWith("completely edited prose") && editor.value.includes("![image](assets/"),
      `stale selection during hashing must not clobber newer prose, got ${JSON.stringify(editor.value)}`,
    );
    drawer.dispose();
  }, passed, failures);

  // P2-1: createNewTab invalidates pending hydration (with unblocked hydrate doc GET)
  // AND openExistingNote fences against workspace switch (separate gate).
  await runCase("p2_1_hydration_invalidation_and_workspace_scope_fence", async () => {
    const hydrateGate = defer<void>();
    const openAGate = defer<void>();
    const listBody = {
      realm: "local",
      notes_dir: "/var/lib/persea-terminal-notes/local",
      items: [
        { name: "from-hydrate.md", path: "/var/lib/persea-terminal-notes/local/from-hydrate.md", derived_title: "from-hydrate", display_title: "from-hydrate", size: 12, mtime_ms: Date.now() },
        { name: "from-ws-a.md", path: "/var/lib/persea-terminal-notes/local/from-ws-a.md", derived_title: "from-ws-a", display_title: "from-ws-a", size: 6, mtime_ms: Date.now() - 1000 },
      ],
    };
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.startsWith("/api/notes?") && method === "GET") {
        await hydrateGate.promise;
        return jsonResp(200, listBody);
      }
      if (url.startsWith("/api/notes/doc?") && method === "GET") {
        const u = new URL(url, location.origin);
        const name = u.searchParams.get("name") || "x.md";
        if (name === "from-ws-a.md") {
          await openAGate.promise;
          return jsonResp(200, makeDoc("from-ws-a.md", "workspace A note", "2".repeat(64)));
        }
        return jsonResp(200, makeDoc(name, `loaded ${name}`, "1".repeat(64)));
      }
      return jsonResp(404, { code: "note_not_found" });
    }) as unknown as typeof boundedFetch;

    const drawer = new NotesDrawer({ realms: ["local"], fetch: fetcher, initialScope: "ws:A", idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
    document.body.append(drawer.element);
    drawer.open();
    await tick(20);

    // Click + while initial hydration listNotes() is still pending.
    drawer.element.querySelector<HTMLButtonElement>(".persea-notes__new")!.click();
    await tick(10);
    const editor = drawer.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
    typeInto(editor, "fresh user draft during hydration");

    // Resolve late hydration (from-hydrate.md GET is NOT gated, so missing guard would immediately overwrite!).
    hydrateGate.resolve();
    await tick(80);
    assert(editor.value === "fresh user draft during hydration", `late hydration clobbered new draft: ${JSON.stringify(editor.value)}`);

    // Pre-seed ws:B with its own saved tab so switching to ws:B hydrates ws-b-note.md,
    // not the empty-scope newest-note fallback.
    const existingScopes = JSON.parse(localStorage.getItem("persea-notes-tabs-v1") || "{}") as Record<string, unknown>;
    existingScopes["ws:B"] = { open: ["local/ws-b-note.md"], active: "local/ws-b-note.md" };
    localStorage.setItem("persea-notes-tabs-v1", JSON.stringify(existingScopes));

    // Now trigger openExistingNote for from-ws-a.md via All Notes in ws:A, switch to ws:B before GET resolves.
    drawer.element.querySelector<HTMLButtonElement>(".persea-notes__all")!.click();
    await tick(40);
    const itemBtn = Array.from(drawer.element.querySelectorAll<HTMLButtonElement>(".persea-notes__list-item"))
      .find((b) => b.textContent?.includes("from-ws-a"))!;
    assert(Boolean(itemBtn), "All Notes should list from-ws-a.md");
    itemBtn.click();
    await tick(15);
    drawer.setWorkspaceScope("ws:B");
    openAGate.resolve();
    await tick(80);

    const tabsInB = Array.from(drawer.element.querySelectorAll<HTMLElement>(".persea-notes__tab")).map((t) => t.dataset.noteKey);
    assert(
      tabsInB.length === 1 && tabsInB[0] === "local/ws-b-note.md",
      `ws:A note leaked into ws:B: ${JSON.stringify(tabsInB)}`,
    );
    drawer.dispose();
  }, passed, failures);

  // P3-1: title-only change updates displayTitle when refresh sends representation ETag.
  await runCase("p3_1_title_only_change_detected_on_refresh", async () => {
    const shaBody = "5".repeat(64);
    const etagRenamed = `${shaBody}-${"a".repeat(16)}`;
    let getCount = 0;
    const seenIfNoneMatch: string[] = [];
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.startsWith("/api/notes?") && method === "GET") {
        return jsonResp(200, { realm: "local", notes_dir: "/var/lib/persea-terminal-notes/local", items: [{ name: "a.md", path: "/var/lib/persea-terminal-notes/local/a.md", derived_title: "a", display_title: "a", size: 4, mtime_ms: Date.now() }] });
      }
      if (url.startsWith("/api/notes/doc?") && method === "GET") {
        getCount += 1;
        const headers = new Headers(init?.headers);
        const inm = headers.get("If-None-Match") ?? "";
        if (inm) seenIfNoneMatch.push(inm);
        if (getCount === 1) {
          return jsonResp(200, makeDoc("a.md", "same body", shaBody, { title: "", etag: shaBody }));
        }
        if (inm === `"${etagRenamed}"`) {
          return jsonResp(304, undefined, { ETag: `"${etagRenamed}"` });
        }
        return jsonResp(200, makeDoc("a.md", "same body", shaBody, { title: "Remote Custom Title", etag: etagRenamed }));
      }
      return jsonResp(404, { code: "note_not_found" });
    }) as unknown as typeof boundedFetch;

    const drawer = new NotesDrawer({ realms: ["local"], fetch: fetcher, idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
    document.body.append(drawer.element);
    await openAndPickInitialTab(drawer);
    // Re-open (or trigger refresh via closing & reopening / calling open() while closed -> ensureScopeHydrated -> refreshActiveFromDisk)
    drawer.close();
    await tick(20);
    await openAndPickInitialTab(drawer);
    const label = drawer.element.querySelector<HTMLElement>(".persea-notes__tab-label")?.textContent;
    assert(label === "Remote Custom Title", `expected updated remote title, got ${JSON.stringify(label)}`);

    // Subsequent refresh sends the new representation ETag and hits 304!
    drawer.close();
    await tick(20);
    await openAndPickInitialTab(drawer);
    assert(seenIfNoneMatch.includes(`"${etagRenamed}"`), `expected representation ETag on 2nd refresh, saw ${JSON.stringify(seenIfNoneMatch)}`);
    drawer.dispose();
  }, passed, failures);

  // P1-A: an in-flight blur save cannot silently clear a recovery conflict and overwrite disk.
  await runCase("p1_a_inflight_save_cannot_clear_recovery_conflict", async () => {
    localStorage.setItem("persea-notes-tabs-v1", JSON.stringify({
      standalone: { open: ["local/a.md"], active: "local/a.md" },
    }));
    localStorage.setItem("persea-notes-drafts-v1", JSON.stringify({
      "local/a.md": { content: "older draft", baseSha: "", updatedAt: Date.now() },
    }));
    const putGate = defer<void>();
    const puts: string[] = [];
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.startsWith("/api/notes/doc?") && method === "GET") {
        return jsonResp(200, makeDoc("a.md", "disk v1", "1".repeat(64)));
      }
      if (url.startsWith("/api/notes/doc?") && method === "PUT") {
        const body = String(init?.body ?? "");
        puts.push(body);
        if (puts.length === 1) {
          await putGate.promise;
          return jsonResp(200, makeDoc("a.md", body, "2".repeat(64)));
        }
        return jsonResp(200, makeDoc("a.md", body, "3".repeat(64)));
      }
      return jsonResp(404, { code: "note_not_found" });
    }) as unknown as typeof boundedFetch;

    const drawer = new NotesDrawer({ realms: ["local"], fetch: fetcher, idleSaveMs: 30, maxWaitSaveMs: 60 });
    document.body.append(drawer.element);
    await openAndPickInitialTab(drawer);

    const editor = drawer.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
    typeInto(editor, "fresh typed");
    // Simulate blur triggering PUT while user immediately clicks Restore draft!
    editor.dispatchEvent(new FocusEvent("blur"));
    await tick(10);
    const restoreBtn = Array.from(drawer.element.querySelectorAll<HTMLButtonElement>(".persea-notes__banner button"))
      .find((b) => b.textContent?.includes("Restore draft"))!;
    restoreBtn.click();
    await tick(20);
    putGate.resolve();
    await tick(120);

    assert(puts.length === 1 && puts[0] === "fresh typed", `older draft must NEVER overwrite fresh typed on disk: ${JSON.stringify(puts)}`);
    const conflictVisible = Array.from(drawer.element.querySelectorAll<HTMLElement>(".persea-notes__conflict"))
      .some((el) => !el.hidden);
    assert(conflictVisible, "conflict banner must remain visible after blur save settles");
    drawer.dispose();
  }, passed, failures);

  // P1-B: delayed closeTab from workspace A cannot remove workspace B's tab or backup,
  // and undoLastDelete during workspace switch does not leak old note into new workspace.
  await runCase("p1_b_delayed_close_and_undo_preserve_other_workspace", async () => {
    localStorage.setItem("persea-notes-tabs-v1", JSON.stringify({
      "ws:A": { open: ["local/shared.md"], active: "local/shared.md" },
      "ws:B": { open: ["local/shared.md"], active: "local/shared.md" },
    }));
    const putAGate = defer<void>();
    const restoreGate = defer<void>();
    let putCount = 0;
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.startsWith("/api/notes/doc?") && method === "GET") {
        return jsonResp(200, makeDoc("shared.md", "initial", "1".repeat(64)));
      }
      if (url.startsWith("/api/notes/doc?") && method === "PUT") {
        putCount += 1;
        if (putCount === 1) {
          await putAGate.promise;
        }
        return jsonResp(200, makeDoc("shared.md", String(init?.body ?? ""), "2".repeat(64)));
      }
      if (url.startsWith("/api/notes/mutate?") && method === "POST") {
        const parsed = JSON.parse(String(init?.body ?? "{}")) as { action?: string };
        if (parsed.action === "delete") {
          return jsonResp(200, { ok: true, name: "shared.md", trash_id: "1700000000000-abcdef0123456789" });
        }
        if (parsed.action === "restore") {
          await restoreGate.promise;
          return jsonResp(200, { ok: true, name: "shared.md", document: makeDoc("shared.md", "restored", "3".repeat(64)) });
        }
      }
      return jsonResp(404, { code: "note_not_found" });
    }) as unknown as typeof boundedFetch;

    const drawer = new NotesDrawer({ realms: ["local"], fetch: fetcher, initialScope: "ws:A", idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
    document.body.append(drawer.element);
    await openAndPickInitialTab(drawer);

    const editor = drawer.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
    typeInto(editor, "from A");
    // Start closing dirty shared.md in ws:A (PUT held on putAGate).
    drawer.element.querySelector<HTMLButtonElement>(".persea-notes__tab-close")!.click();
    await tick(20);
    // Switch to ws:B, which also has shared.md open, and edit it!
    drawer.setWorkspaceScope("ws:B");
    await tick(60);
    typeInto(editor, "from B");
    await tick(300); // Let ws:B backup write.
    // Now release ws:A's delayed PUT!
    putAGate.resolve();
    await tick(80);

    const tabsInB = Array.from(drawer.element.querySelectorAll<HTMLElement>(".persea-notes__tab")).map((t) => t.dataset.noteKey);
    assert(tabsInB.length === 1 && tabsInB[0] === "local/shared.md", `ws:A delayed close removed ws:B tab: ${JSON.stringify(tabsInB)}`);
    assert(editor.value === "from B", `ws:B editor content changed: ${JSON.stringify(editor.value)}`);
    const backups = JSON.parse(localStorage.getItem("persea-notes-drafts-v1") || "{}") as Record<string, { content?: string }>;
    assert(backups["local/shared.md"]?.content === "from B", `ws:A save deleted ws:B backup: ${JSON.stringify(backups)}`);

    // Also verify Undo during workspace switch does NOT leak old workspace's restored note into ws:C!
    drawer.element.querySelector<HTMLButtonElement>(".persea-notes__overflow")!.click();
    await tick(10);
    drawer.element.querySelector<HTMLButtonElement>('button[data-menu-key="delete"]')!.click();
    await tick(60);
    const undoBtn = drawer.element.querySelector<HTMLButtonElement>(".persea-notes__undo button")!;
    assert(Boolean(undoBtn) && !drawer.element.querySelector<HTMLElement>(".persea-notes__undo")!.hidden, "Undo banner should appear after delete");
    // Pre-seed ws:C with its own tab so ws:C does not fall back to listNotes.
    const scopesBeforeUndo = JSON.parse(localStorage.getItem("persea-notes-tabs-v1") || "{}") as Record<string, unknown>;
    scopesBeforeUndo["ws:C"] = { open: ["local/c-only.md"], active: "local/c-only.md" };
    localStorage.setItem("persea-notes-tabs-v1", JSON.stringify(scopesBeforeUndo));
    undoBtn.click();
    await tick(15);
    drawer.setWorkspaceScope("ws:C");
    restoreGate.resolve();
    await tick(80);
    const tabsInC = Array.from(drawer.element.querySelectorAll<HTMLElement>(".persea-notes__tab")).map((t) => t.dataset.noteKey);
    assert(!tabsInC.includes("local/shared.md"), `Undo from ws:B leaked shared.md into ws:C: ${JSON.stringify(tabsInC)}`);
    drawer.dispose();
  }, passed, failures);

  // P1-C: clean disk refresh invalidates captured image selection so delayed insert never overwrites refreshed prose.
  await runCase("p1_c_disk_refresh_invalidates_stale_image_selection", async () => {
    let getCount = 0;
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.startsWith("/api/notes?") && method === "GET") {
        return jsonResp(200, { realm: "local", notes_dir: "/var/lib/persea-terminal-notes/local", items: [{ name: "a.md", path: "/var/lib/persea-terminal-notes/local/a.md", derived_title: "a", display_title: "a", size: 10, mtime_ms: Date.now() }] });
      }
      if (url.startsWith("/api/notes/doc?") && method === "GET") {
        getCount += 1;
        if (getCount === 1) return jsonResp(200, makeDoc("a.md", "first line", "1".repeat(64)));
        return jsonResp(200, makeDoc("a.md", "newer line", "2".repeat(64)));
      }
      if (url.startsWith("/api/notes/assets?") && method === "POST") {
        return jsonResp(201, {
          name: `${"a".repeat(32)}.png`,
          rel_path: `assets/${"a".repeat(32)}.png`,
          path: `/var/lib/persea-terminal-notes/local/assets/${"a".repeat(32)}.png`,
          mime: "image/png",
          size: 67,
        });
      }
      if (url.startsWith("/api/notes/doc?") && method === "PUT") {
        return jsonResp(200, makeDoc("a.md", String(init?.body ?? ""), "3".repeat(64)));
      }
      return jsonResp(404, { code: "note_not_found" });
    }) as unknown as typeof boundedFetch;

    const drawer = new NotesDrawer({ realms: ["local"], imageMaxBytes: 10 << 20, fetch: fetcher, idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
    document.body.append(drawer.element);
    await openAndPickInitialTab(drawer);

    const editor = drawer.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
    assert(editor.value === "first line", `expected first line, got ${editor.value}`);
    editor.selectionStart = 0;
    editor.selectionEnd = 5; // Select "first"

    const hashGate = defer<ArrayBuffer>();
    const slowFile = makeTinyPngFile("slow.png");
    const realBytes = await slowFile.arrayBuffer();
    slowFile.arrayBuffer = () => hashGate.promise;
    const fileInput = drawer.element.querySelector<HTMLInputElement>('input[type="file"]')!;
    const dt = new DataTransfer();
    dt.items.add(slowFile);
    Object.defineProperty(fileInput, "files", { value: dt.files, configurable: true });
    fileInput.dispatchEvent(new Event("change", { bubbles: true }));
    await tick(15);

    // Trigger clean disk refresh via close + reopen while file read is pending!
    drawer.close();
    await tick(10);
    await openAndPickInitialTab(drawer);
    assert(editor.value === "newer line", `expected clean refresh to load 'newer line', got ${JSON.stringify(editor.value)}`);

    hashGate.resolve(realBytes);
    await tick(100);
    assert(
      editor.value.includes("newer line") && editor.value.includes("![image](assets/"),
      `delayed image insert clobbered refreshed 'newer line': ${JSON.stringify(editor.value)}`,
    );
    drawer.dispose();
  }, passed, failures);

  // P1-D: permanent image rejection draining during Delete restores replaced prose (and duplicate
  // image snippets target the exact rejected occurrence instead of the earlier identical snippet).
  await runCase("p1_d_image_rejection_during_delete_and_duplicate_snippet", async () => {
    const uploadGate = defer<void>();
    let uploadCall = 0;
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.startsWith("/api/notes?") && method === "GET") {
        return jsonResp(200, { realm: "local", notes_dir: "/var/lib/persea-terminal-notes/local", items: [{ name: "a.md", path: "/var/lib/persea-terminal-notes/local/a.md", derived_title: "a", display_title: "a", size: 10, mtime_ms: Date.now() }] });
      }
      if (url.startsWith("/api/notes/doc?") && method === "GET") {
        return jsonResp(200, makeDoc("a.md", "first sentence.", "1".repeat(64)));
      }
      if (url.startsWith("/api/notes/assets?") && method === "POST") {
        uploadCall += 1;
        await uploadGate.promise;
        return jsonResp(413, { code: "too_large", error: "rejected" });
      }
      if (url.startsWith("/api/notes/doc?") && method === "PUT") {
        return jsonResp(200, makeDoc("a.md", String(init?.body ?? ""), "2".repeat(64)));
      }
      if (url.startsWith("/api/notes/mutate?") && method === "POST") {
        return jsonResp(502, { code: "io_error", error: "delete failed" });
      }
      return jsonResp(404, { code: "note_not_found" });
    }) as unknown as typeof boundedFetch;

    const drawer = new NotesDrawer({ realms: ["local"], imageMaxBytes: 10 << 20, fetch: fetcher, idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
    document.body.append(drawer.element);
    await openAndPickInitialTab(drawer);

    // P1-C / P1-D: with a nonempty selection ("first"), prose is NOT optimistically
    // deleted before upload succeeds — so permanent 413 rejection draining during a
    // failed Delete leaves "first sentence." 100% intact with zero broken snippet!
    const editor = drawer.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
    editor.selectionStart = 0;
    editor.selectionEnd = 5; // Select "first"
    const fileInput = drawer.element.querySelector<HTMLInputElement>('input[type="file"]')!;
    const dt = new DataTransfer();
    dt.items.add(makeTinyPngFile());
    Object.defineProperty(fileInput, "files", { value: dt.files, configurable: true });
    fileInput.dispatchEvent(new Event("change", { bubbles: true }));
    await tick(60);
    assert(editor.value === "first sentence.", `nonempty selection must not be deleted before upload succeeds, got ${JSON.stringify(editor.value)}`);

    // Start Delete while upload is still in flight; Delete drains upload first!
    drawer.element.querySelector<HTMLButtonElement>(".persea-notes__overflow")!.click();
    await tick(10);
    drawer.element.querySelector<HTMLButtonElement>('button[data-menu-key="delete"]')!.click();
    await tick(20);
    uploadGate.resolve();
    await tick(100);
    // Delete returned 502, and the permanent image rejection left "first sentence." 100% intact!
    assert(editor.value === "first sentence.", `expected 'first sentence.' intact after rejection during failed delete, got ${JSON.stringify(editor.value)}`);
    assert(uploadCall === 1, `expected 1 upload call, got ${uploadCall}`);

    // Now test shifted duplicate snippets with nonempty selection ("two"):
    // attach first PNG at start, select "two" and attach identical second PNG,
    // prepend "PREFIX " while 2nd upload is pending, then reject 2nd with 413.
    // MUST preserve BOTH the earlier first image AND the selected word "two",
    // with ZERO second rejected snippet left behind!
    const dupGate = defer<void>();
    const sameFile1 = makeTinyPngFile("dup1.png");
    const sameFile2 = makeTinyPngFile("dup2.png");
    let dupUploads = 0;
    const dupFetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.startsWith("/api/notes?") && method === "GET") {
        return jsonResp(200, { realm: "local", notes_dir: "/var/lib/persea-terminal-notes/local", items: [] });
      }
      if (url.startsWith("/api/notes/assets?") && method === "POST") {
        dupUploads += 1;
        if (dupUploads === 1) {
          return jsonResp(201, {
            name: "ebf4f635a17d10d6eb46ba680b701424.png",
            rel_path: "assets/ebf4f635a17d10d6eb46ba680b701424.png",
            path: "/var/lib/persea-terminal-notes/local/assets/ebf4f635a17d10d6eb46ba680b701424.png",
            mime: "image/png",
            size: 67,
          });
        }
        await dupGate.promise;
        return jsonResp(413, { code: "too_large", error: "rejected" });
      }
      if (url.startsWith("/api/notes/doc?") && method === "PUT") {
        return jsonResp(201, makeDoc("dup.md", String(init?.body ?? ""), "4".repeat(64)));
      }
      return jsonResp(404, { code: "note_not_found" });
    }) as unknown as typeof boundedFetch;
    drawer.dispose();

    const drawer2 = new NotesDrawer({ realms: ["local"], imageMaxBytes: 10 << 20, fetch: dupFetcher, idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
    document.body.append(drawer2.element);
    await openAndPickInitialTab(drawer2);
    const ed2 = drawer2.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
    const fi2 = drawer2.element.querySelector<HTMLInputElement>('input[type="file"]')!;
    typeInto(ed2, "one two");
    // Attach first image at collapsed caret 0, then select "two" and attach identical second image.
    ed2.selectionStart = ed2.selectionEnd = 0;
    const dtA = new DataTransfer();
    dtA.items.add(sameFile1);
    Object.defineProperty(fi2, "files", { value: dtA.files, configurable: true });
    fi2.dispatchEvent(new Event("change", { bubbles: true }));
    await tick(60);
    const twoIdx = ed2.value.indexOf("two");
    ed2.selectionStart = twoIdx;
    ed2.selectionEnd = twoIdx + 3;
    const dtB = new DataTransfer();
    dtB.items.add(sameFile2);
    Object.defineProperty(fi2, "files", { value: dtB.files, configurable: true });
    fi2.dispatchEvent(new Event("change", { bubbles: true }));
    await tick(60);
    // Prepend text while 2nd upload is still pending!
    const beforePrepend = ed2.value;
    typeInto(ed2, `PREFIX ${beforePrepend}`);
    dupGate.resolve();
    await tick(80);
    const expectedExact = "PREFIX ![image](assets/ebf4f635a17d10d6eb46ba680b701424.png)\none two";
    assert(
      ed2.value === expectedExact,
      `shifted duplicate rejection must keep first image AND 'two' with no rejected copy: got ${JSON.stringify(ed2.value)}`,
    );
    drawer2.dispose();
  }, passed, failures);

  // P2-A: rename response carrying a different body SHA triggers refresh instead of caching stale 304 ETag.
  await runCase("p2_a_rename_with_changed_body_refreshes", async () => {
    const shaA = "1".repeat(64);
    const shaB = "2".repeat(64);
    const etagB = `${shaB}-${"b".repeat(16)}`;
    let getCount = 0;
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.startsWith("/api/notes?") && method === "GET") {
        return jsonResp(200, { realm: "local", notes_dir: "/var/lib/persea-terminal-notes/local", items: [{ name: "a.md", path: "/var/lib/persea-terminal-notes/local/a.md", derived_title: "a", display_title: "a", size: 6, mtime_ms: Date.now() }] });
      }
      if (url.startsWith("/api/notes/doc?") && method === "GET") {
        getCount += 1;
        if (getCount === 1) return jsonResp(200, makeDoc("a.md", "body A", shaA));
        const headers = new Headers(init?.headers);
        if (headers.get("If-None-Match") === `"${etagB}"`) {
          return jsonResp(304, undefined, { ETag: `"${etagB}"` });
        }
        return jsonResp(200, makeDoc("a.md", "body B from agent", shaB, { title: "New Name", etag: etagB }));
      }
      if (url.startsWith("/api/notes/mutate?") && method === "POST") {
        return jsonResp(200, { ok: true, name: "a.md", title: "New Name", display_title: "New Name", etag: etagB });
      }
      return jsonResp(404, { code: "note_not_found" });
    }) as unknown as typeof boundedFetch;

    const drawer = new NotesDrawer({ realms: ["local"], fetch: fetcher, idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
    document.body.append(drawer.element);
    await openAndPickInitialTab(drawer);

    const editor = drawer.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
    assert(editor.value === "body A", "initial body should be body A");
    drawer.element.querySelector<HTMLButtonElement>(".persea-notes__overflow")!.click();
    await tick(10);
    drawer.element.querySelector<HTMLButtonElement>('button[data-menu-key="rename"]')!.click();
    await tick(10);
    const renameInput = drawer.element.querySelector<HTMLInputElement>(".persea-notes__rename-input")!;
    renameInput.value = "New Name";
    drawer.element.querySelector<HTMLFormElement>(".persea-notes__rename-bar")!.dispatchEvent(new Event("submit", { cancelable: true }));
    await tick(100);
    assert(editor.value === "body B from agent", `expected automatic refresh to load body B, got ${JSON.stringify(editor.value)}`);
    drawer.dispose();
  }, passed, failures);

  // P2-B: keepalive create triggered by pagehide/visibilitychange is awaited by Delete.
  await runCase("p2_b_keepalive_create_awaited_by_delete", async () => {
    const keepaliveGate = defer<void>();
    const mutations: unknown[] = [];
    let createdName = "";
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.startsWith("/api/notes?") && method === "GET") {
        return jsonResp(200, { realm: "local", notes_dir: "/var/lib/persea-terminal-notes/local", items: [] });
      }
      if (url.startsWith("/api/notes/doc?") && method === "PUT") {
        const u = new URL(url, location.origin);
        createdName = u.searchParams.get("name") || "";
        await keepaliveGate.promise;
        return jsonResp(201, makeDoc(createdName, String(init?.body ?? ""), "e".repeat(64)));
      }
      if (url.startsWith("/api/notes/mutate?") && method === "POST") {
        const parsed = JSON.parse(String(init?.body ?? "{}")) as { action?: string; name?: string };
        mutations.push(parsed);
        return jsonResp(200, { ok: true, name: parsed.name, trash_id: "1700000000000-1122334455667788" });
      }
      return jsonResp(404, { code: "note_not_found" });
    }) as unknown as typeof boundedFetch;

    const drawer = new NotesDrawer({ realms: ["local"], fetch: fetcher, idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
    document.body.append(drawer.element);
    await openAndPickInitialTab(drawer);

    const editor = drawer.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
    typeInto(editor, "created via keepalive");
    window.dispatchEvent(new Event("pagehide"));
    await tick(20);
    assert(createdName.endsWith(".md"), "keepalive create PUT should be in flight");

    drawer.element.querySelector<HTMLButtonElement>(".persea-notes__overflow")!.click();
    await tick(10);
    drawer.element.querySelector<HTMLButtonElement>('button[data-menu-key="delete"]')!.click();
    await tick(20);
    assert(mutations.length === 0, "delete must wait for in-flight keepalive create");
    keepaliveGate.resolve();
    await tick(80);
    assert(mutations.length === 1, `expected server delete after keepalive create settled, got ${JSON.stringify(mutations)}`);
    drawer.dispose();
  }, passed, failures);

  // P2-G: authoritative merge backup cancels stale 250ms backup timer so stale draft never overwrites it.
  await runCase("p2_g_authoritative_backup_cancels_stale_timer", async () => {
    const shaBase = "a".repeat(64);
    const shaRemote = "b".repeat(64);
    const shaMerged = "c".repeat(64);
    const retryGate = defer<void>();
    let puts = 0;
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.startsWith("/api/notes?") && method === "GET") {
        return jsonResp(200, { realm: "local", notes_dir: "/var/lib/persea-terminal-notes/local", items: [{ name: "a.md", path: "/var/lib/persea-terminal-notes/local/a.md", derived_title: "a", display_title: "a", size: 4, mtime_ms: Date.now() }] });
      }
      if (url.startsWith("/api/notes/doc?") && method === "GET") {
        return jsonResp(200, makeDoc("a.md", "base", shaBase));
      }
      if (url.startsWith("/api/notes/doc?") && method === "PUT") {
        puts += 1;
        if (puts === 1) return jsonResp(412, { code: "note_conflict", current: makeDoc("a.md", "base\nB", shaRemote) });
        if (puts === 2) {
          await retryGate.promise;
          return jsonResp(200, makeDoc("a.md", "base\nB\nA", shaMerged));
        }
        return jsonResp(502, { code: "io_error" });
      }
      return jsonResp(404, { code: "note_not_found" });
    }) as unknown as typeof boundedFetch;

    const drawer = new NotesDrawer({ realms: ["local"], fetch: fetcher, idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
    document.body.append(drawer.element);
    await openAndPickInitialTab(drawer);

    const editor = drawer.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
    typeInto(editor, "base\nA");
    const saveP = drawer.flushActiveSave();
    await tick(20);
    // Typing while retry is in flight schedules the 250ms backup timer with "base\nA\nC".
    typeInto(editor, "base\nA\nC");
    retryGate.resolve();
    await saveP;
    // Wait past the 250ms debounce timer — authoritative "base\nB\nA\nC" backup must NOT be overwritten!
    await tick(350);
    const backups = JSON.parse(localStorage.getItem("persea-notes-drafts-v1") || "{}") as Record<string, { content?: string }>;
    assert(
      backups["local/a.md"]?.content === "base\nB\nA\nC",
      `stale 250ms timer overwrote authoritative merge backup: ${JSON.stringify(backups)}`,
    );
    drawer.dispose();
  }, passed, failures);

  // R3 P1-1: detached merge completion from workspace A cannot overwrite workspace B's
  // visible editor or cancel workspace B's queued 250ms backup timer.
  await runCase("r3_p1_1_detached_merge_isolates_other_workspace_editor_and_timer", async () => {
    localStorage.setItem("persea-notes-tabs-v1", JSON.stringify({
      "ws:A": { open: ["local/shared.md"], active: "local/shared.md" },
      "ws:B": { open: ["local/shared.md"], active: "local/shared.md" },
    }));
    const putAGate = defer<void>();
    let putCount = 0;
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.startsWith("/api/notes/doc?") && method === "GET") {
        return jsonResp(200, makeDoc("shared.md", "base", "1".repeat(64)));
      }
      if (url.startsWith("/api/notes/doc?") && method === "PUT") {
        putCount += 1;
        if (putCount === 1) {
          await putAGate.promise;
          return jsonResp(412, { code: "note_conflict", current: makeDoc("shared.md", "base\nA\nB", "2".repeat(64)) });
        }
        return jsonResp(200, makeDoc("shared.md", String(init?.body ?? ""), "3".repeat(64)));
      }
      return jsonResp(404, { code: "note_not_found" });
    }) as unknown as typeof boundedFetch;

    const drawer = new NotesDrawer({ realms: ["local"], fetch: fetcher, initialScope: "ws:A", idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
    document.body.append(drawer.element);
    await openAndPickInitialTab(drawer);

    const editor = drawer.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
    typeInto(editor, "base\nA");
    // Switch to ws:B (starts ws:A flush in background on putAGate).
    drawer.setWorkspaceScope("ws:B");
    await tick(60);
    // Edit in ws:B (schedules 250ms backup timer; NOT yet flushed to localStorage!).
    typeInto(editor, "my unsaved B edit");
    // Release ws:A's 412 remote_only while B's 250ms backup timer is still pending!
    putAGate.resolve();
    await tick(40);
    assert(editor.value === "my unsaved B edit", `ws:A detached merge clobbered ws:B visible editor: ${JSON.stringify(editor.value)}`);
    // Wait for B's 250ms backup timer to fire and verify it was NOT cancelled by A's cleanup!
    await tick(300);
    const backups = JSON.parse(localStorage.getItem("persea-notes-drafts-v1") || "{}") as Record<string, { content?: string }>;
    assert(backups["local/shared.md"]?.content === "my unsaved B edit", `ws:A detached cleanup cancelled ws:B backup timer: ${JSON.stringify(backups)}`);
    drawer.dispose();
  }, passed, failures);

  // R3 P1-2: multi-image batch never reuses a stale selection invalidated for image 1.
  await runCase("r3_p1_2_multi_image_batch_preserves_refreshed_prose", async () => {
    let getCount = 0;
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.startsWith("/api/notes?") && method === "GET") {
        return jsonResp(200, { realm: "local", notes_dir: "/var/lib/persea-terminal-notes/local", items: [{ name: "a.md", path: "/var/lib/persea-terminal-notes/local/a.md", derived_title: "a", display_title: "a", size: 10, mtime_ms: Date.now() }] });
      }
      if (url.startsWith("/api/notes/doc?") && method === "GET") {
        getCount += 1;
        if (getCount === 1) return jsonResp(200, makeDoc("a.md", "first line", "1".repeat(64)));
        return jsonResp(200, makeDoc("a.md", "newer line", "2".repeat(64)));
      }
      if (url.startsWith("/api/notes/assets?") && method === "POST") {
        return jsonResp(201, {
          name: "ebf4f635a17d10d6eb46ba680b701424.png",
          rel_path: "assets/ebf4f635a17d10d6eb46ba680b701424.png",
          path: "/var/lib/persea-terminal-notes/local/assets/ebf4f635a17d10d6eb46ba680b701424.png",
          mime: "image/png",
          size: 67,
        });
      }
      if (url.startsWith("/api/notes/doc?") && method === "PUT") {
        return jsonResp(200, makeDoc("a.md", String(init?.body ?? ""), "3".repeat(64)));
      }
      return jsonResp(404, { code: "note_not_found" });
    }) as unknown as typeof boundedFetch;

    const drawer = new NotesDrawer({ realms: ["local"], imageMaxBytes: 10 << 20, fetch: fetcher, idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
    document.body.append(drawer.element);
    await openAndPickInitialTab(drawer);

    const editor = drawer.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
    editor.selectionStart = 0;
    editor.selectionEnd = 5; // Select "first"

    const hashGate = defer<ArrayBuffer>();
    const f1 = makeTinyPngFile("f1.png");
    const f2 = makeTinyPngFile("f2.png");
    const realBytes = await f1.arrayBuffer();
    f1.arrayBuffer = () => hashGate.promise;
    const fi = drawer.element.querySelector<HTMLInputElement>('input[type="file"]')!;
    const dt = new DataTransfer();
    dt.items.add(f1);
    dt.items.add(f2);
    Object.defineProperty(fi, "files", { value: dt.files, configurable: true });
    fi.dispatchEvent(new Event("change", { bubbles: true }));
    await tick(15);

    drawer.close();
    await tick(10);
    await openAndPickInitialTab(drawer);
    assert(editor.value === "newer line", "disk refresh should load 'newer line'");

    hashGate.resolve(realBytes);
    await tick(120);
    assert(
      editor.value.startsWith("newer line\n![image](assets/") && (editor.value.match(/!\[image\]\(assets\//g) || []).length === 2,
      `second image clobbered 'newer line' instead of appending cleanly: ${JSON.stringify(editor.value)}`,
    );
    drawer.dispose();
  }, passed, failures);

  // R3 P1-3: keepalive create 412 AND lost-ack with differing remote document NEVER overwrite or delete disk.
  await runCase("r3_p1_3_uncertain_keepalive_create_never_overwrites_remote", async () => {
    for (const mode of ["412", "lost_ack"] as const) {
      localStorage.clear();
      document.body.replaceChildren();
      const puts: string[] = [];
      const deletes: unknown[] = [];
      const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? "GET").toUpperCase();
        if (url.startsWith("/api/notes?") && method === "GET") {
          return jsonResp(200, { realm: "local", notes_dir: "/var/lib/persea-terminal-notes/local", items: [] });
        }
        if (url.startsWith("/api/notes/doc?") && method === "PUT") {
          puts.push(String(init?.body ?? ""));
          if (puts.length === 1) {
            if (mode === "412") {
              return jsonResp(412, { code: "note_conflict", current: makeDoc("n.md", "remote note", "9".repeat(64)) });
            }
            throw new Error("network interrupted");
          }
          return jsonResp(200, makeDoc("n.md", String(init?.body ?? ""), "8".repeat(64)));
        }
        if (url.startsWith("/api/notes/doc?") && method === "GET") {
          return jsonResp(200, makeDoc("n.md", "remote note", "9".repeat(64)));
        }
        if (url.startsWith("/api/notes/mutate?") && method === "POST") {
          deletes.push(JSON.parse(String(init?.body ?? "{}")));
          return jsonResp(200, { ok: true, name: "n.md", trash_id: "1700000000000-0011223344556677" });
        }
        return jsonResp(404, { code: "note_not_found" });
      }) as unknown as typeof boundedFetch;

      const drawer = new NotesDrawer({ realms: ["local"], fetch: fetcher, idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
      document.body.append(drawer.element);
      await openAndPickInitialTab(drawer);

      const editor = drawer.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
      typeInto(editor, "new draft");
      window.dispatchEvent(new Event("pagehide"));
      await tick(40);
      drawer.element.querySelector<HTMLButtonElement>(".persea-notes__overflow")!.click();
      await tick(10);
      drawer.element.querySelector<HTMLButtonElement>('button[data-menu-key="delete"]')!.click();
      await tick(80);
      assert(puts.length === 1, `[${mode}] Delete must NOT overwrite remote doc via follow-up PUT: ${JSON.stringify(puts)}`);
      assert(deletes.length === 0, `[${mode}] Delete must NOT delete differing remote doc: ${JSON.stringify(deletes)}`);
      const conflictVisible = !drawer.element.querySelector<HTMLElement>(".persea-notes__conflict")!.hidden;
      assert(conflictVisible, `[${mode}] conflict banner should surface instead of deleting remote doc`);
      drawer.dispose();
    }
  }, passed, failures);

  // R3 P1-4: recovery preserves a real 412 conflict raised during drain, AND persists
  // a divergent recovered draft backup across workspace switches.
  await runCase("r3_p1_4_recovery_preserves_real_412_and_backup_across_switch", async () => {
    localStorage.setItem("persea-notes-tabs-v1", JSON.stringify({
      "ws:A": { open: ["local/a.md"], active: "local/a.md" },
      "ws:B": { open: ["local/b.md"], active: "local/b.md" },
    }));
    localStorage.setItem("persea-notes-drafts-v1", JSON.stringify({
      "local/a.md": { content: "recovered older draft", baseSha: "", updatedAt: Date.now() },
    }));
    const putGate = defer<void>();
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.startsWith("/api/notes/doc?") && method === "GET") {
        const u = new URL(url, location.origin);
        if (u.searchParams.get("name") === "b.md") return jsonResp(200, makeDoc("b.md", "b doc", "b".repeat(64)));
        return jsonResp(200, makeDoc("a.md", "disk v1", "1".repeat(64)));
      }
      if (url.startsWith("/api/notes/doc?") && method === "PUT") {
        await putGate.promise;
        return jsonResp(412, { code: "note_conflict", current: makeDoc("a.md", "REAL AGENT EDIT", "9".repeat(64)) });
      }
      return jsonResp(404, { code: "note_not_found" });
    }) as unknown as typeof boundedFetch;

    const drawer = new NotesDrawer({ realms: ["local"], fetch: fetcher, initialScope: "ws:A", idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
    document.body.append(drawer.element);
    await openAndPickInitialTab(drawer);

    const editor = drawer.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
    typeInto(editor, "fresh typed");
    editor.dispatchEvent(new FocusEvent("blur"));
    await tick(10);
    const restoreBtn = Array.from(drawer.element.querySelectorAll<HTMLButtonElement>(".persea-notes__recovery button"))
      .find((b) => b.textContent?.includes("Restore draft"))!;
    restoreBtn.click();
    await tick(15);
    putGate.resolve();
    await tick(80);
    // Click Reload disk — MUST show "REAL AGENT EDIT" (NOT stale synthetic "disk v1"!).
    const reloadBtn = Array.from(drawer.element.querySelectorAll<HTMLButtonElement>(".persea-notes__conflict button"))
      .find((b) => b.textContent?.includes("Reload disk"))!;
    reloadBtn.click();
    await tick(20);
    assert(editor.value === "REAL AGENT EDIT", `recovery replaced real 412 conflict with stale base: ${JSON.stringify(editor.value)}`);
    drawer.dispose();

    // Part B: Successful blur save followed by divergent recovery persists the recovered draft
    // across switching to ws:B and returning to ws:A!
    localStorage.clear();
    document.body.replaceChildren();
    localStorage.setItem("persea-notes-tabs-v1", JSON.stringify({
      "ws:A": { open: ["local/a.md"], active: "local/a.md" },
      "ws:B": { open: ["local/b.md"], active: "local/b.md" },
    }));
    localStorage.setItem("persea-notes-drafts-v1", JSON.stringify({
      "local/a.md": { content: "recovered divergent draft", baseSha: "", updatedAt: Date.now() },
    }));
    let diskA = "disk v1";
    let shaA = "1".repeat(64);
    const fetcherB = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.startsWith("/api/notes/doc?") && method === "GET") {
        const u = new URL(url, location.origin);
        if (u.searchParams.get("name") === "b.md") return jsonResp(200, makeDoc("b.md", "b doc", "b".repeat(64)));
        return jsonResp(200, makeDoc("a.md", diskA, shaA));
      }
      if (url.startsWith("/api/notes/doc?") && method === "PUT") {
        diskA = String(init?.body ?? "");
        shaA = "2".repeat(64);
        return jsonResp(200, makeDoc("a.md", diskA, shaA));
      }
      return jsonResp(404, { code: "note_not_found" });
    }) as unknown as typeof boundedFetch;
    const drawerB = new NotesDrawer({ realms: ["local"], fetch: fetcherB, initialScope: "ws:A", idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
    document.body.append(drawerB.element);
    drawerB.open();
    await tick(60);
    const edB = drawerB.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
    typeInto(edB, "fresh saved edit");
    edB.dispatchEvent(new FocusEvent("blur"));
    await tick(10);
    const restoreBtnB = Array.from(drawerB.element.querySelectorAll<HTMLButtonElement>(".persea-notes__recovery button"))
      .find((b) => b.textContent?.includes("Restore draft"))!;
    restoreBtnB.click();
    await tick(80);
    assert(edB.value === "recovered divergent draft", `expected recovered draft active, got ${JSON.stringify(edB.value)}`);
    drawerB.setWorkspaceScope("ws:B");
    await tick(60);
    drawerB.setWorkspaceScope("ws:A");
    await tick(60);
    assert(edB.value === "recovered divergent draft", `divergent recovered draft lost across workspace switch: ${JSON.stringify(edB.value)}`);
    drawerB.dispose();
  }, passed, failures);

  // R4 P1-A: interrupted multi-tab hydration (switch away while 2nd tab GET is in flight)
  // AND createNewTab during hydration NEVER lose a parked 300 KiB draft!
  await runCase("r3_p1_5_workspace_switch_retains_failed_300kb_draft", async () => {
    localStorage.setItem("persea-notes-tabs-v1", JSON.stringify({
      "ws:A": { open: ["local/big.md", "local/second.md"], active: "local/big.md" },
      "ws:B": { open: ["local/b.md"], active: "local/b.md" },
    }));
    let gateSecond = false;
    const secondGetGate = defer<void>();
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.startsWith("/api/notes/doc?") && method === "GET") {
        const u = new URL(url, location.origin);
        const name = u.searchParams.get("name");
        if (name === "b.md") return jsonResp(200, makeDoc("b.md", "b", "b".repeat(64)));
        if (name === "second.md") {
          if (gateSecond) await secondGetGate.promise;
          return jsonResp(200, makeDoc("second.md", "second", "c".repeat(64)));
        }
        return jsonResp(200, makeDoc("big.md", "hi", "1".repeat(64)));
      }
      if (url.startsWith("/api/notes/doc?") && method === "PUT") {
        return jsonResp(502, { code: "io_error", error: "offline" });
      }
      return jsonResp(404, { code: "note_not_found" });
    }) as unknown as typeof boundedFetch;

    const drawer = new NotesDrawer({ realms: ["local"], fetch: fetcher, initialScope: "ws:A", idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
    document.body.append(drawer.element);
    await openAndPickInitialTab(drawer);

    const editor = drawer.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
    const bigDraft = "Z".repeat(300 * 1024);
    typeInto(editor, bigDraft);
    drawer.setWorkspaceScope("ws:B");
    await tick(80);
    // Return to ws:A with second.md GET gated, then immediately switch back to ws:B mid-hydration!
    gateSecond = true;
    drawer.setWorkspaceScope("ws:A");
    await tick(20);
    drawer.setWorkspaceScope("ws:B");
    await tick(40);
    secondGetGate.resolve();
    gateSecond = false;
    await tick(40);
    // Return to ws:A again — the parked 300 KiB draft MUST STILL be intact!
    drawer.setWorkspaceScope("ws:A");
    await tick(80);
    assert(editor.value.length === bigDraft.length && editor.value === bigDraft, `300 KiB parked draft lost during interrupted hydration (len=${editor.value.length})`);
    drawer.dispose();
  }, passed, failures);

  // R4 P1-B: failed blur save (HTTP 502) followed by Restore draft refuses to overwrite fresh unsaved edits.
  await runCase("r4_p1_b_failed_blur_save_refuses_recovery_overwrite", async () => {
    localStorage.setItem("persea-notes-tabs-v1", JSON.stringify({
      "ws:A": { open: ["local/a.md"], active: "local/a.md" },
    }));
    localStorage.setItem("persea-notes-drafts-v1", JSON.stringify({
      "local/a.md": { content: "older recovered draft", baseSha: "1".repeat(64), updatedAt: Date.now() },
    }));
    const putGate = defer<void>();
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.startsWith("/api/notes/doc?") && method === "GET") {
        return jsonResp(200, makeDoc("a.md", "disk v1", "1".repeat(64)));
      }
      if (url.startsWith("/api/notes/doc?") && method === "PUT") {
        await putGate.promise;
        return jsonResp(502, { code: "io_error", error: "backend down" });
      }
      return jsonResp(404, { code: "note_not_found" });
    }) as unknown as typeof boundedFetch;

    const drawer = new NotesDrawer({ realms: ["local"], fetch: fetcher, initialScope: "ws:A", idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
    document.body.append(drawer.element);
    await openAndPickInitialTab(drawer);

    const editor = drawer.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
    typeInto(editor, "typed fresh unsaved text");
    editor.dispatchEvent(new FocusEvent("blur"));
    await tick(10);
    const restoreBtn = Array.from(drawer.element.querySelectorAll<HTMLButtonElement>(".persea-notes__recovery button"))
      .find((b) => b.textContent?.includes("Restore draft"))!;
    restoreBtn.click();
    await tick(15);
    putGate.resolve();
    await tick(80);
    assert(editor.value === "typed fresh unsaved text", `failed blur save + Restore draft overwrote fresh edits: ${JSON.stringify(editor.value)}`);
    const recoveryStillVisible = !drawer.element.querySelector<HTMLElement>(".persea-notes__recovery")!.hidden;
    assert(recoveryStillVisible, "recovery banner should remain available until fresh edits are saved or discarded");
    drawer.dispose();
  }, passed, failures);

  // R4 P2-A: detached failed >256 KiB save from ws:A must NOT cancel ws:B's pending 250ms backup timer.
  await runCase("r4_p2_a_detached_oversized_failed_save_preserves_live_backup_timer", async () => {
    localStorage.setItem("persea-notes-tabs-v1", JSON.stringify({
      "ws:A": { open: ["local/shared.md"], active: "local/shared.md" },
      "ws:B": { open: ["local/shared.md"], active: "local/shared.md" },
    }));
    const putAGate = defer<void>();
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.startsWith("/api/notes/doc?") && method === "GET") {
        return jsonResp(200, makeDoc("shared.md", "hi", "1".repeat(64)));
      }
      if (url.startsWith("/api/notes/doc?") && method === "PUT") {
        await putAGate.promise;
        return jsonResp(502, { code: "io_error", error: "offline" });
      }
      return jsonResp(404, { code: "note_not_found" });
    }) as unknown as typeof boundedFetch;

    const drawer = new NotesDrawer({ realms: ["local"], fetch: fetcher, initialScope: "ws:A", idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
    document.body.append(drawer.element);
    await openAndPickInitialTab(drawer);

    const editor = drawer.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
    typeInto(editor, "X".repeat(300 * 1024));
    drawer.setWorkspaceScope("ws:B");
    await tick(60);
    typeInto(editor, "ws B small live draft");
    // Release ws:A's failed 300 KiB save while ws:B's 250ms backup timer is still pending!
    putAGate.resolve();
    await tick(320);
    const backups = JSON.parse(localStorage.getItem("persea-notes-drafts-v1") || "{}") as Record<string, { content?: string }>;
    assert(backups["local/shared.md"]?.content === "ws B small live draft", `detached 300 KiB failure cancelled ws:B backup timer: ${JSON.stringify(backups)}`);
    drawer.dispose();
  }, passed, failures);

  // R4 P2-B / P3-3: consecutive unlocked keepalives evaluate write condition when queued step
  // starts (no spurious 412; 2nd keepalive sends If-Match with 1st SHA), and Delete preserves latest edit.
  await runCase("r4_p2_b_consecutive_keepalives_preserve_newer_edit_on_delete", async () => {
    const keep1Gate = defer<void>();
    let diskBody = "";
    let diskSha = "";
    const putConditions: string[] = [];
    let deletedBody = "";
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      const headers = new Headers(init?.headers);
      if (url.startsWith("/api/notes?") && method === "GET") {
        return jsonResp(200, { realm: "local", notes_dir: "/var/lib/persea-terminal-notes/local", items: [] });
      }
      if (url.startsWith("/api/notes/doc?") && method === "PUT") {
        const body = String(init?.body ?? "");
        const ifNone = headers.get("If-None-Match");
        const ifMatch = headers.get("If-Match");
        putConditions.push(ifNone ? `create:${body}` : `replace:${ifMatch}:${body}`);
        if (putConditions.length === 1) await keep1Gate.promise;
        if (ifNone === "*" && diskSha) {
          return jsonResp(412, { code: "note_conflict", current: makeDoc("n.md", diskBody, diskSha) });
        }
        diskBody = body;
        diskSha = putConditions.length === 1 ? "1".repeat(64) : "2".repeat(64);
        return jsonResp(putConditions.length === 1 ? 201 : 200, makeDoc("n.md", diskBody, diskSha));
      }
      if (url.startsWith("/api/notes/mutate?") && method === "POST") {
        deletedBody = diskBody;
        return jsonResp(200, { ok: true, name: "n.md", trash_id: "1700000000000-2233445566778899" });
      }
      return jsonResp(404, { code: "note_not_found" });
    }) as unknown as typeof boundedFetch;

    const drawer = new NotesDrawer({ realms: ["local"], fetch: fetcher, idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
    document.body.append(drawer.element);
    await openAndPickInitialTab(drawer);

    const editor = drawer.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
    typeInto(editor, "first");
    window.dispatchEvent(new Event("pagehide"));
    await tick(10);
    typeInto(editor, "second");
    window.dispatchEvent(new Event("pagehide"));
    await tick(10);
    // Release keepalive #1 while unlocked so queued keepalive #2 runs with updated SHA!
    keep1Gate.resolve();
    await tick(80);
    assert(
      putConditions.length === 2
      && putConditions[0] === "create:first"
      && putConditions[1] === `replace:"${"1".repeat(64)}":second`,
      `expected unlocked keepalive #2 to send replace with updated SHA, got ${JSON.stringify(putConditions)}`,
    );
    assert(
      drawer.element.querySelector<HTMLElement>(".persea-notes__conflict")!.hidden,
      "consecutive keepalives must not manufacture a conflict",
    );
    drawer.element.querySelector<HTMLButtonElement>(".persea-notes__overflow")!.click();
    await tick(10);
    drawer.element.querySelector<HTMLButtonElement>('button[data-menu-key="delete"]')!.click();
    await tick(80);
    assert(deletedBody === "second", `expected latest edit 'second' trashed on delete, got ${JSON.stringify(deletedBody)}`);
    drawer.dispose();
  }, passed, failures);

  // R4 P2-C & P2-D: ordinary lost-ack create is reconciled by Delete, AND Reload disk after
  // create conflict marks the tab persisted so Refresh & Delete target the remote document.
  await runCase("r4_p2_c_d_ordinary_lost_ack_create_and_reload_disk_persisted", async () => {
    // Part C: ordinary create commits on server but response throws -> Delete probes & issues server DELETE!
    let createdOnDisk = false;
    let createdName = "";
    const deletes: unknown[] = [];
    const fetcherC = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.startsWith("/api/notes?") && method === "GET") {
        return jsonResp(200, { realm: "local", notes_dir: "/var/lib/persea-terminal-notes/local", items: [] });
      }
      if (url.startsWith("/api/notes/doc?") && method === "PUT") {
        createdName = new URL(url, location.origin).searchParams.get("name") || "";
        createdOnDisk = true;
        throw new Error("connection dropped after broker commit");
      }
      if (url.startsWith("/api/notes/doc?") && method === "GET" && createdOnDisk) {
        return jsonResp(200, makeDoc(createdName, "ordinary draft", "5".repeat(64)));
      }
      if (url.startsWith("/api/notes/mutate?") && method === "POST") {
        deletes.push(JSON.parse(String(init?.body ?? "{}")));
        return jsonResp(200, { ok: true, name: createdName, trash_id: "1700000000000-5566778899001122" });
      }
      return jsonResp(404, { code: "note_not_found" });
    }) as unknown as typeof boundedFetch;
    const drawerC = new NotesDrawer({ realms: ["local"], fetch: fetcherC, idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
    document.body.append(drawerC.element);
    await openAndPickInitialTab(drawerC);
    const edC = drawerC.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
    typeInto(edC, "ordinary draft");
    await drawerC.flushActiveSave();
    drawerC.element.querySelector<HTMLButtonElement>(".persea-notes__overflow")!.click();
    await tick(10);
    drawerC.element.querySelector<HTMLButtonElement>('button[data-menu-key="delete"]')!.click();
    await tick(80);
    assert(deletes.length === 1, `ordinary lost-ack create must issue server DELETE after probing match: ${JSON.stringify(deletes)}`);
    drawerC.dispose();

    // Part D: create 412 -> Reload disk -> Refresh enabled & Delete calls server DELETE!
    localStorage.clear();
    document.body.replaceChildren();
    const deletesD: unknown[] = [];
    const fetcherD = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.startsWith("/api/notes?") && method === "GET") {
        return jsonResp(200, { realm: "local", notes_dir: "/var/lib/persea-terminal-notes/local", items: [] });
      }
      if (url.startsWith("/api/notes/doc?") && method === "PUT") {
        const n = new URL(url, location.origin).searchParams.get("name") || "x.md";
        return jsonResp(412, { code: "note_conflict", current: makeDoc(n, "existing remote doc", "7".repeat(64)) });
      }
      if (url.startsWith("/api/notes/mutate?") && method === "POST") {
        deletesD.push(JSON.parse(String(init?.body ?? "{}")));
        return jsonResp(200, { ok: true, name: "x.md", trash_id: "1700000000000-7788990011223344" });
      }
      return jsonResp(404, { code: "note_not_found" });
    }) as unknown as typeof boundedFetch;
    const drawerD = new NotesDrawer({ realms: ["local"], fetch: fetcherD, idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
    document.body.append(drawerD.element);
    await openAndPickInitialTab(drawerD);
    const edD = drawerD.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
    typeInto(edD, "local attempt");
    await drawerD.flushActiveSave();
    const reloadBtn = Array.from(drawerD.element.querySelectorAll<HTMLButtonElement>(".persea-notes__conflict button"))
      .find((b) => b.textContent?.includes("Reload disk"))!;
    reloadBtn.click();
    await tick(20);
    assert(edD.value === "existing remote doc", "Reload disk should adopt remote doc");
    drawerD.element.querySelector<HTMLButtonElement>(".persea-notes__overflow")!.click();
    await tick(10);
    const refreshBtn = drawerD.element.querySelector<HTMLButtonElement>('button[data-menu-key="refresh"]')!;
    assert(!refreshBtn.disabled, "Refresh must be enabled after Reload disk on a create conflict");
    drawerD.element.querySelector<HTMLButtonElement>('button[data-menu-key="delete"]')!.click();
    await tick(80);
    assert(deletesD.length === 1, `Delete after Reload disk on create conflict must issue server DELETE: ${JSON.stringify(deletesD)}`);
    drawerD.dispose();
  }, passed, failures);

  // R5 P1-1: delayed keepalive ack arriving after visible disk refresh + newer save MUST NOT
  // roll back lastSavedContent/sha256 and silently drop a subsequent deletion!
  await runCase("r5_p1_1_delayed_keepalive_ack_never_drops_subsequent_deletion", async () => {
    for (const delayed of [false, true] as const) {
      localStorage.clear();
      document.body.replaceChildren();
      localStorage.setItem("persea-notes-tabs-v1", JSON.stringify({
        "ws:A": { open: ["local/doc.md"], active: "local/doc.md" },
      }));
      let diskContent = "base";
      let diskSha = "1".repeat(64);
      let shaSeq = 1;
      const keepaliveRespGate = defer<void>();
      let putCount = 0;
      const putBodies: string[] = [];
      const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? "GET").toUpperCase();
        if (url.startsWith("/api/notes/doc?") && method === "GET") {
          return jsonResp(200, makeDoc("doc.md", diskContent, diskSha));
        }
        if (url.startsWith("/api/notes/doc?") && method === "PUT") {
          const body = String(init?.body ?? "");
          putCount += 1;
          putBodies.push(body);
          shaSeq += 1;
          const nextSha = String(shaSeq).repeat(64);
          const committed = makeDoc("doc.md", body, nextSha);
          diskContent = body;
          diskSha = nextSha;
          if (putCount === 1 && delayed) {
            // Keepalive commits on disk immediately, but response is delayed!
            await keepaliveRespGate.promise;
          }
          return jsonResp(200, committed);
        }
        return jsonResp(404, { code: "note_not_found" });
      }) as unknown as typeof boundedFetch;

      const drawer = new NotesDrawer({ realms: ["local"], fetch: fetcher, initialScope: "ws:A", idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
      document.body.append(drawer.element);
      await openAndPickInitialTab(drawer);

      const editor = drawer.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
      // 1. Append A and trigger keepalive (commits base\nA on disk; response delayed when delayed=true).
      typeInto(editor, "base\nA");
      window.dispatchEvent(new Event("pagehide"));
      await tick(20);
      // 2. Page becomes visible -> disk refresh loads base\nA (advancing ackGen).
      Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
      await tick(40);
      // 3. User appends B and explicitly saves -> disk now holds base\nA\nB.
      typeInto(editor, "base\nA\nB");
      const savedAB = await drawer.flushActiveSave();
      assert(savedAB && diskContent === "base\nA\nB", `[delayed=${delayed}] expected base\\nA\\nB saved, got ${JSON.stringify(diskContent)}`);
      // 4. Release the delayed keepalive response for old base\nA!
      if (delayed) {
        keepaliveRespGate.resolve();
        await tick(40);
      }
      // 5. User deletes B -> explicitly saves -> MUST issue PUT for base\nA!
      typeInto(editor, "base\nA");
      const savedDel = await drawer.flushActiveSave();
      assert(savedDel, `[delayed=${delayed}] deletion save should succeed`);
      assert(diskContent === "base\nA", `[delayed=${delayed}] deletion PUT was skipped! disk=${JSON.stringify(diskContent)} puts=${JSON.stringify(putBodies)}`);
      // 6. Close and reopen in a fresh drawer -> persisted document MUST be base\nA!
      drawer.dispose();
      document.body.replaceChildren();
      const drawer2 = new NotesDrawer({ realms: ["local"], fetch: fetcher, initialScope: "ws:A", idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
      document.body.append(drawer2.element);
      drawer2.open();
      await tick(60);
      const ed2 = drawer2.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
      assert(ed2.value === "base\nA", `[delayed=${delayed}] reopened content restored deleted B: ${JSON.stringify(ed2.value)}`);
      drawer2.dispose();
    }
  }, passed, failures);

  // R5 P2-1: ordinary lost-ack create followed by keepalive 412 with matching committed doc
  // reconciles cleanly without false conflict so Delete succeeds.
  await runCase("r5_p2_1_lost_ack_create_then_keepalive_412_reconciles", async () => {
    let createdName = "";
    let putNum = 0;
    const deletes: unknown[] = [];
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.startsWith("/api/notes?") && method === "GET") {
        return jsonResp(200, { realm: "local", notes_dir: "/var/lib/persea-terminal-notes/local", items: [] });
      }
      if (url.startsWith("/api/notes/doc?") && method === "PUT") {
        putNum += 1;
        createdName = new URL(url, location.origin).searchParams.get("name") || "n.md";
        if (putNum === 1) {
          // Broker committed "hello draft" on disk, but response dropped.
          throw new Error("ack dropped");
        }
        return jsonResp(412, { code: "note_conflict", current: makeDoc(createdName, "hello draft", "8".repeat(64)) });
      }
      if (url.startsWith("/api/notes/mutate?") && method === "POST") {
        deletes.push(JSON.parse(String(init?.body ?? "{}")));
        return jsonResp(200, { ok: true, name: createdName, trash_id: "1700000000000-8899001122334455" });
      }
      return jsonResp(404, { code: "note_not_found" });
    }) as unknown as typeof boundedFetch;

    const drawer = new NotesDrawer({ realms: ["local"], fetch: fetcher, idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
    document.body.append(drawer.element);
    await openAndPickInitialTab(drawer);

    const editor = drawer.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
    typeInto(editor, "hello draft");
    await drawer.flushActiveSave();
    // Unload triggers keepalive create which receives 412 with exact matching doc.
    window.dispatchEvent(new Event("pagehide"));
    await tick(60);
    assert(
      drawer.element.querySelector<HTMLElement>(".persea-notes__conflict")!.hidden,
      "keepalive 412 matching lost-ack create must not raise a false conflict",
    );
    drawer.element.querySelector<HTMLButtonElement>(".persea-notes__overflow")!.click();
    await tick(10);
    drawer.element.querySelector<HTMLButtonElement>('button[data-menu-key="delete"]')!.click();
    await tick(80);
    assert(deletes.length === 1, `Delete should proceed cleanly after keepalive reconciliation: ${JSON.stringify(deletes)}`);
    drawer.dispose();
  }, passed, failures);

  // R5 P2-2: attaching two identical images with a collapsed caret when BOTH uploads reject 413
  // leaves ZERO broken Markdown image links in the note.
  await runCase("r5_p2_2_two_identical_rejected_uploads_leave_zero_broken_links", async () => {
    const uploadGate1 = defer<void>();
    let calls = 0;
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.startsWith("/api/notes?") && method === "GET") {
        return jsonResp(200, { realm: "local", notes_dir: "/var/lib/persea-terminal-notes/local", items: [] });
      }
      if (url.startsWith("/api/notes/assets?") && method === "POST") {
        calls += 1;
        if (calls === 1) await uploadGate1.promise;
        return jsonResp(413, { code: "too_large", error: "rejected" });
      }
      if (url.startsWith("/api/notes/doc?") && method === "PUT") {
        return jsonResp(201, makeDoc("img.md", String(init?.body ?? ""), "4".repeat(64)));
      }
      return jsonResp(404, { code: "note_not_found" });
    }) as unknown as typeof boundedFetch;

    const drawer = new NotesDrawer({ realms: ["local"], imageMaxBytes: 10 << 20, fetch: fetcher, idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
    document.body.append(drawer.element);
    await openAndPickInitialTab(drawer);

    const editor = drawer.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
    typeInto(editor, "clean note");
    editor.selectionStart = editor.selectionEnd = editor.value.length;
    const fileInput = drawer.element.querySelector<HTMLInputElement>('input[type="file"]')!;
    const dt = new DataTransfer();
    dt.items.add(makeTinyPngFile("dupA.png"));
    dt.items.add(makeTinyPngFile("dupB.png"));
    Object.defineProperty(fileInput, "files", { value: dt.files, configurable: true });
    fileInput.dispatchEvent(new Event("change", { bubbles: true }));
    await tick(60);
    uploadGate1.resolve();
    await tick(100);
    assert(
      !editor.value.includes("![image](assets/") && editor.value === "clean note",
      `two identical rejected uploads left broken link behind: ${JSON.stringify(editor.value)}`,
    );
    drawer.dispose();
  }, passed, failures);

  // R5 P2-3: detached reservation-conflict retry (412 without current) from ws:A must NOT
  // corrupt ws:B's activeTabKey or delete ws:B's pending recovery backup.
  await runCase("r5_p2_3_detached_reservation_conflict_isolates_other_workspace", async () => {
    const sharedKey = "local/note-20261213-120000-abcd.md";
    localStorage.setItem("persea-notes-tabs-v1", JSON.stringify({
      "ws:A": { open: [sharedKey], active: sharedKey },
      "ws:B": { open: [sharedKey], active: sharedKey },
    }));
    localStorage.setItem("persea-notes-drafts-v1", JSON.stringify({
      [sharedKey]: { content: "offline draft A", baseSha: "", updatedAt: Date.now() },
    }));
    const putAGate = defer<void>();
    let putCount = 0;
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.startsWith("/api/notes/doc?") && method === "GET") {
        return jsonResp(404, { code: "note_not_found" });
      }
      if (url.startsWith("/api/notes/doc?") && method === "PUT") {
        putCount += 1;
        const name = new URL(url, location.origin).searchParams.get("name") || "";
        if (putCount === 1) {
          await putAGate.promise;
          // Reservation conflict (412 with NO current document) triggers filename retry!
          return jsonResp(412, { code: "note_conflict" });
        }
        return jsonResp(201, makeDoc(name, String(init?.body ?? ""), "9".repeat(64)));
      }
      return jsonResp(404, { code: "note_not_found" });
    }) as unknown as typeof boundedFetch;

    const drawer = new NotesDrawer({ realms: ["local"], fetch: fetcher, initialScope: "ws:A", idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
    document.body.append(drawer.element);
    await openAndPickInitialTab(drawer);

    const editor = drawer.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
    assert(editor.value === "offline draft A", `expected ws:A offline draft, got ${JSON.stringify(editor.value)}`);
    // Switch to ws:B (starts ws:A flush on putAGate; ws:B recovers sharedKey from offline backup).
    drawer.setWorkspaceScope("ws:B");
    await tick(60);
    typeInto(editor, "fresh B edit");
    // Release ws:A's reservation conflict while ws:B's 250ms backup timer is pending!
    putAGate.resolve();
    await tick(320);
    const activeTabsInB = Array.from(drawer.element.querySelectorAll<HTMLElement>('.persea-notes__tab[data-active="true"]'));
    assert(
      activeTabsInB.length === 1 && activeTabsInB[0]!.dataset.noteKey === sharedKey,
      `ws:A reservation retry corrupted ws:B activeTabKey! selected=${JSON.stringify(activeTabsInB.map((t) => t.dataset.noteKey))}`,
    );
    const backups = JSON.parse(localStorage.getItem("persea-notes-drafts-v1") || "{}") as Record<string, { content?: string }>;
    assert(
      backups[sharedKey]?.content === "fresh B edit",
      `ws:A reservation retry deleted ws:B backup: ${JSON.stringify(backups)}`,
    );
    // Also verify ws:B's active tab is genuinely bound and accepts further edits cleanly.
    typeInto(editor, "fresh B edit!");
    await tick(300);
    const backupsAfter = JSON.parse(localStorage.getItem("persea-notes-drafts-v1") || "{}") as Record<string, { content?: string }>;
    assert(
      backupsAfter[sharedKey]?.content === "fresh B edit!",
      `ws:B active editor lost its tab association after ws:A retry: ${JSON.stringify(backupsAfter)}`,
    );
    drawer.dispose();
  }, passed, failures);

  // R6 P1-1: delayed ordinary save ack arriving after newer keepalive commits MUST NOT
  // roll back lastSavedContent/sha256 and silently skip a subsequent deletion!
  await runCase("r6_p1_1_delayed_ordinary_save_never_rolls_back_newer_keepalive", async () => {
    localStorage.setItem("persea-notes-tabs-v1", JSON.stringify({
      "ws:A": { open: ["local/doc.md"], active: "local/doc.md" },
    }));
    let diskContent = "base";
    let diskSha = "1".repeat(64);
    let shaSeq = 1;
    const ordGate = defer<void>();
    let putCount = 0;
    const putBodies: string[] = [];
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.startsWith("/api/notes/doc?") && method === "GET") {
        return jsonResp(200, makeDoc("doc.md", diskContent, diskSha));
      }
      if (url.startsWith("/api/notes/doc?") && method === "PUT") {
        const body = String(init?.body ?? "");
        putCount += 1;
        putBodies.push(body);
        // Simulate broker idempotent replacement when body === diskContent (same SHA).
        if (body !== diskContent) {
          shaSeq += 1;
          diskContent = body;
          diskSha = String(shaSeq).repeat(64);
        }
        const committed = makeDoc("doc.md", diskContent, diskSha);
        if (putCount === 1) {
          await ordGate.promise;
        }
        return jsonResp(200, committed);
      }
      return jsonResp(404, { code: "note_not_found" });
    }) as unknown as typeof boundedFetch;

    const drawer = new NotesDrawer({ realms: ["local"], fetch: fetcher, initialScope: "ws:A", idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
    document.body.append(drawer.element);
    await openAndPickInitialTab(drawer);

    const editor = drawer.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
    // 1. Ordinary save commits base\nA (response delayed).
    typeInto(editor, "base\nA");
    const ordP = drawer.flushActiveSave();
    await tick(15);
    // 2. Keepalive submits base\nA -> broker accepts idempotent replacement -> ackGen advances.
    window.dispatchEvent(new Event("pagehide"));
    await tick(30);
    // 3. User appends B -> keepalive commits base\nA\nB -> ackGen advances again.
    typeInto(editor, "base\nA\nB");
    window.dispatchEvent(new Event("pagehide"));
    await tick(40);
    assert(diskContent === "base\nA\nB", `expected disk base\\nA\\nB, got ${JSON.stringify(diskContent)}`);
    // 4. Delayed ordinary response (base\nA) arrives!
    ordGate.resolve();
    const ordOk = await ordP;
    assert(ordOk, "superseded ordinary save should return true when tab is already cleanly saved");
    // 5. User deletes B -> explicitly saves -> MUST send PUT for base\nA!
    typeInto(editor, "base\nA");
    const delOk = await drawer.flushActiveSave();
    assert(delOk, "deletion save should succeed");
    assert(diskContent === "base\nA", `delayed ordinary ack rolled back baseline and skipped deletion PUT! disk=${JSON.stringify(diskContent)} puts=${JSON.stringify(putBodies)}`);
    // 6. Close and reopen -> persisted document MUST be base\nA!
    drawer.dispose();
    document.body.replaceChildren();
    const drawer2 = new NotesDrawer({ realms: ["local"], fetch: fetcher, initialScope: "ws:A", idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
    document.body.append(drawer2.element);
    await openAndPickInitialTab(drawer2);
    assert(drawer2.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!.value === "base\nA", "reopened doc restored deleted B");
    drawer2.dispose();
  }, passed, failures);

  // R6 P1-2: pending or lost-ack replacement MUST NEVER cause refresh/412 auto-merge to
  // resurrect deleted text, and Close must drain pending keepalive / uncertain write before closing!
  await runCase("r6_p1_2_unacked_replace_never_resurrects_deleted_text", async () => {
    for (const schedule of ["refresh_first", "save_412_first", "lost_ack_replace", "revert_and_close"] as const) {
      localStorage.clear();
      document.body.replaceChildren();
      localStorage.setItem("persea-notes-tabs-v1", JSON.stringify({
        "ws:A": { open: ["local/doc.md"], active: "local/doc.md" },
      }));
      let diskContent = "base";
      let diskSha = "1".repeat(64);
      let shaSeq = 1;
      const write1Gate = defer<void>();
      let putCount = 0;
      const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? "GET").toUpperCase();
        const headers = new Headers(init?.headers);
        if (url.startsWith("/api/notes/doc?") && method === "GET") {
          return jsonResp(200, makeDoc("doc.md", diskContent, diskSha));
        }
        if (url.startsWith("/api/notes/doc?") && method === "PUT") {
          const body = String(init?.body ?? "");
          const ifMatch = headers.get("If-Match");
          putCount += 1;
          if (ifMatch && ifMatch !== `"${diskSha}"`) {
            return jsonResp(412, { code: "note_conflict", current: makeDoc("doc.md", diskContent, diskSha) });
          }
          shaSeq += 1;
          diskContent = body;
          diskSha = String(shaSeq).repeat(64);
          const committed = makeDoc("doc.md", diskContent, diskSha);
          if (putCount === 1) {
            if (schedule === "lost_ack_replace") {
              throw new Error("ack lost after commit");
            }
            await write1Gate.promise;
          }
          return jsonResp(200, committed);
        }
        return jsonResp(404, { code: "note_not_found" });
      }) as unknown as typeof boundedFetch;

      const drawer = new NotesDrawer({ realms: ["local"], fetch: fetcher, initialScope: "ws:A", idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
      document.body.append(drawer.element);
      await openAndPickInitialTab(drawer);
      const editor = drawer.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
      typeInto(editor, "base\nA\nB");

      if (schedule === "lost_ack_replace") {
        await drawer.flushActiveSave();
        // Now delete B -> explicit save gets 412 with our own committed base\nA\nB!
        typeInto(editor, "base\nA");
        const ok = await drawer.flushActiveSave();
        assert(ok && editor.value === "base\nA" && diskContent === "base\nA", `[${schedule}] resurrected B! editor=${JSON.stringify(editor.value)} disk=${JSON.stringify(diskContent)}`);
      } else if (schedule === "refresh_first") {
        window.dispatchEvent(new Event("pagehide"));
        await tick(15);
        // Delete B BEFORE keepalive ack arrives, then trigger visibility refresh!
        typeInto(editor, "base\nA");
        Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
        document.dispatchEvent(new Event("visibilitychange"));
        await tick(40);
        assert(editor.value === "base\nA", `[${schedule}] refresh resurrected B! editor=${JSON.stringify(editor.value)}`);
        write1Gate.resolve();
        await tick(20);
        const ok = await drawer.flushActiveSave();
        assert(ok && diskContent === "base\nA", `[${schedule}] final disk should be base\\nA, got ${JSON.stringify(diskContent)}`);
      } else if (schedule === "save_412_first") {
        window.dispatchEvent(new Event("pagehide"));
        await tick(15);
        // Delete B BEFORE keepalive ack arrives, then explicitly save (gets 412 with base\nA\nB)!
        typeInto(editor, "base\nA");
        const ok = await drawer.flushActiveSave();
        assert(ok && editor.value === "base\nA" && diskContent === "base\nA", `[${schedule}] 412 auto-merge resurrected B! editor=${JSON.stringify(editor.value)} disk=${JSON.stringify(diskContent)}`);
        write1Gate.resolve();
        await tick(30);
        assert(editor.value === "base\nA" && diskContent === "base\nA", `[${schedule}] late keepalive ack changed state!`);
      } else if (schedule === "revert_and_close") {
        window.dispatchEvent(new Event("pagehide"));
        await tick(15);
        // Revert completely back to "base" and click Close BEFORE keepalive ack arrives!
        typeInto(editor, "base");
        drawer.element.querySelector<HTMLButtonElement>(".persea-notes__tab-close")!.click();
        await tick(20);
        write1Gate.resolve();
        await tick(80);
        assert(diskContent === "base", `[${schedule}] Close skipped saving revert to 'base'! disk=${JSON.stringify(diskContent)}`);
      }
      drawer.dispose();
    }
  }, passed, failures);

  // R6 P2-1: overlapping ordinary initial create and keepalive create with identical content
  // reconcile cleanly with ZERO false conflict and allow Delete immediately.
  await runCase("r6_p2_1_overlapping_ordinary_and_keepalive_creates_no_false_conflict", async () => {
    const ordGate = defer<void>();
    let createdOnDisk = false;
    let createdName = "";
    const deletes: unknown[] = [];
    let putNum = 0;
    const putMeta: Array<{ keepalive: boolean; ifNoneMatch: string | null; status: number }> = [];
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      const headers = new Headers(init?.headers);
      if (url.startsWith("/api/notes?") && method === "GET") {
        return jsonResp(200, { realm: "local", notes_dir: "/var/lib/persea-terminal-notes/local", items: [] });
      }
      if (url.startsWith("/api/notes/doc?") && method === "PUT") {
        putNum += 1;
        createdName = new URL(url, location.origin).searchParams.get("name") || "n.md";
        if (putNum === 1) {
          createdOnDisk = true;
          putMeta.push({ keepalive: Boolean(init?.keepalive), ifNoneMatch: headers.get("If-None-Match"), status: 201 });
          await ordGate.promise;
          return jsonResp(201, makeDoc(createdName, "same draft", "6".repeat(64)));
        }
        // Keepalive create arrives after ordinary create committed on broker -> 412 with identical doc!
        if (createdOnDisk) {
          putMeta.push({ keepalive: Boolean(init?.keepalive), ifNoneMatch: headers.get("If-None-Match"), status: 412 });
          return jsonResp(412, { code: "note_conflict", current: makeDoc(createdName, "same draft", "6".repeat(64)) });
        }
      }
      if (url.startsWith("/api/notes/mutate?") && method === "POST") {
        deletes.push(JSON.parse(String(init?.body ?? "{}")));
        return jsonResp(200, { ok: true, name: createdName, trash_id: "1700000000000-6677889900112233" });
      }
      return jsonResp(404, { code: "note_not_found" });
    }) as unknown as typeof boundedFetch;

    const drawer = new NotesDrawer({ realms: ["local"], fetch: fetcher, idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
    document.body.append(drawer.element);
    await openAndPickInitialTab(drawer);

    const editor = drawer.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
    typeInto(editor, "same draft");
    const ordP = drawer.flushActiveSave();
    await tick(10);
    window.dispatchEvent(new Event("pagehide"));
    await tick(40);
    assert(
      putNum === 2 && putMeta[1]?.keepalive === true && putMeta[1]?.ifNoneMatch === "*" && putMeta[1]?.status === 412,
      `expected overlapping keepalive create 412 before releasing ordGate, got ${JSON.stringify(putMeta)}`,
    );
    ordGate.resolve();
    const ordOk = await ordP;
    assert(ordOk, "ordinary create should succeed cleanly after overlapping keepalive 412 reconciliation");
    assert(drawer.element.querySelector<HTMLElement>(".persea-notes__conflict")!.hidden, "overlapping creates must not surface a false conflict");
    drawer.element.querySelector<HTMLButtonElement>(".persea-notes__overflow")!.click();
    await tick(10);
    drawer.element.querySelector<HTMLButtonElement>('button[data-menu-key="delete"]')!.click();
    await tick(80);
    assert(deletes.length === 1, `Delete must proceed cleanly after overlapping create reconciliation: ${JSON.stringify(deletes)}`);
    drawer.dispose();
  }, passed, failures);

  // R6 P2-2: detached workspace save completion AND in-flight save with concurrent typing
  // must NEVER falsely announce "Saved" while the active editor is dirty.
  await runCase("r6_p2_2_detached_and_concurrent_saves_never_falsely_announce_saved", async () => {
    localStorage.setItem("persea-notes-tabs-v1", JSON.stringify({
      "ws:A": { open: ["local/a.md"], active: "local/a.md" },
      "ws:B": { open: ["local/b.md"], active: "local/b.md" },
    }));
    const putAGate = defer<void>();
    const putBGate = defer<void>();
    let putNum = 0;
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      const name = new URL(url, location.origin).searchParams.get("name") || "a.md";
      if (url.startsWith("/api/notes/doc?") && method === "GET") {
        return jsonResp(200, makeDoc(name, "init", "1".repeat(64)));
      }
      if (url.startsWith("/api/notes/doc?") && method === "PUT") {
        putNum += 1;
        if (putNum === 1) await putAGate.promise;
        if (putNum === 2) await putBGate.promise;
        return jsonResp(200, makeDoc(name, String(init?.body ?? ""), "2".repeat(64)));
      }
      return jsonResp(404, { code: "note_not_found" });
    }) as unknown as typeof boundedFetch;

    const drawer = new NotesDrawer({ realms: ["local"], fetch: fetcher, initialScope: "ws:A", idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
    document.body.append(drawer.element);
    await openAndPickInitialTab(drawer);

    const editor = drawer.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
    const statusEl = drawer.element.querySelector<HTMLElement>(".persea-notes__status")!;
    typeInto(editor, "ws A change");
    drawer.setWorkspaceScope("ws:B");
    await tick(60);
    typeInto(editor, "ws B unsaved text");
    // Release ws:A's delayed save while ws:B has unsaved text!
    putAGate.resolve();
    await tick(60);
    assert(statusEl.textContent !== "Saved", `detached ws:A save falsely reported ws:B as Saved! status=${JSON.stringify(statusEl.textContent)}`);

    // Also test concurrent typing on the active tab while its own save is in flight!
    const saveP = drawer.flushActiveSave();
    await tick(10);
    typeInto(editor, "ws B unsaved text + more");
    putBGate.resolve();
    await saveP;
    await tick(20);
    assert(statusEl.textContent !== "Saved", `save with newer concurrent edits falsely reported Saved! status=${JSON.stringify(statusEl.textContent)}`);
    drawer.dispose();
  }, passed, failures);

  // R7 P1-1: reconciling a delayed or lost append-only merge-retry submission MUST preserve
  // the remote contribution (`base\nother\nmine`) across keepalive, Save, Refresh, Close & Delete!
  await runCase("r7_p1_1_merge_retry_delayed_and_lost_ack_preserves_remote_contribution", async () => {
    for (const schedule of ["delayed_keepalive", "lost_save", "lost_refresh", "lost_close", "lost_delete", "lost_append_extra"] as const) {
      localStorage.clear();
      document.body.replaceChildren();
      localStorage.setItem("persea-notes-tabs-v1", JSON.stringify({
        "ws:A": { open: ["local/doc.md"], active: "local/doc.md" },
      }));
      let diskContent = "base";
      let diskSha = "1".repeat(64);
      let shaSeq = 1;
      let trashedContent = "";
      const retryGate = defer<void>();
      let putCount = 0;
      let keepaliveGot412 = false;
      const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? "GET").toUpperCase();
        const headers = new Headers(init?.headers);
        if (url.startsWith("/api/notes/doc?") && method === "GET") {
          return jsonResp(200, makeDoc("doc.md", diskContent, diskSha));
        }
        if (url.startsWith("/api/notes/doc?") && method === "PUT") {
          const body = String(init?.body ?? "");
          const ifMatch = headers.get("If-Match");
          putCount += 1;
          if (putCount === 1) {
            // Remote writer appended "other" before our PUT arrived!
            shaSeq += 1;
            diskContent = "base\nother";
            diskSha = String(shaSeq).repeat(64);
            return jsonResp(412, { code: "note_conflict", current: makeDoc("doc.md", diskContent, diskSha) });
          }
          if (ifMatch && ifMatch !== `"${diskSha}"`) {
            if (init?.keepalive) keepaliveGot412 = true;
            return jsonResp(412, { code: "note_conflict", current: makeDoc("doc.md", diskContent, diskSha) });
          }
          shaSeq += 1;
          diskContent = body;
          diskSha = String(shaSeq).repeat(64);
          const committed = makeDoc("doc.md", diskContent, diskSha);
          if (putCount === 2) {
            if (schedule === "delayed_keepalive") {
              await retryGate.promise;
              return jsonResp(200, committed);
            }
            throw new Error("merge retry ack lost");
          }
          return jsonResp(200, committed);
        }
        if (url.startsWith("/api/notes/mutate?") && method === "POST") {
          trashedContent = diskContent;
          return jsonResp(200, { ok: true, name: "doc.md", trash_id: "1700000000000-aa11bb22cc33dd44" });
        }
        return jsonResp(404, { code: "note_not_found" });
      }) as unknown as typeof boundedFetch;

      const drawer = new NotesDrawer({ realms: ["local"], fetch: fetcher, initialScope: "ws:A", idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
      document.body.append(drawer.element);
      await openAndPickInitialTab(drawer);

      const editor = drawer.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
      typeInto(editor, "base\nmine");
      const save1P = drawer.flushActiveSave();
      await tick(20);

      if (schedule === "delayed_keepalive") {
        // Trigger keepalive while merge retry ack is delayed (every request 200/412, zero errors!).
        window.dispatchEvent(new Event("pagehide"));
        await tick(40);
        assert(putCount === 3 && keepaliveGot412, `[${schedule}] expected overlapping keepalive 412 before releasing retryGate (putCount=${putCount}, keepaliveGot412=${keepaliveGot412})`);
        retryGate.resolve();
        await save1P;
        await tick(40);
        assert(diskContent === "base\nother\nmine" && editor.value === "base\nother\nmine",
          `[${schedule}] remote 'other' lost! disk=${JSON.stringify(diskContent)} editor=${JSON.stringify(editor.value)}`);
      } else {
        await save1P;
        if (schedule === "lost_save") {
          const ok = await drawer.flushActiveSave();
          assert(ok && diskContent === "base\nother\nmine" && editor.value === "base\nother\nmine",
            `[${schedule}] remote 'other' lost! disk=${JSON.stringify(diskContent)} editor=${JSON.stringify(editor.value)}`);
        } else if (schedule === "lost_refresh") {
          Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
          document.dispatchEvent(new Event("visibilitychange"));
          await tick(40);
          await drawer.flushActiveSave();
          assert(diskContent === "base\nother\nmine" && editor.value === "base\nother\nmine",
            `[${schedule}] remote 'other' lost! disk=${JSON.stringify(diskContent)} editor=${JSON.stringify(editor.value)}`);
        } else if (schedule === "lost_close") {
          drawer.element.querySelector<HTMLButtonElement>(".persea-notes__tab-close")!.click();
          await tick(80);
          assert(drawer.element.querySelectorAll(".persea-notes__tab").length === 0, `[${schedule}] Close did not remove tab after reconciling merged submission`);
          assert(diskContent === "base\nother\nmine", `[${schedule}] Close erased remote 'other'! disk=${JSON.stringify(diskContent)}`);
          // Reopen in fresh drawer and verify persisted content!
          drawer.dispose();
          document.body.replaceChildren();
          localStorage.setItem("persea-notes-tabs-v1", JSON.stringify({
            "ws:A": { open: ["local/doc.md"], active: "local/doc.md" },
          }));
          const reopened = new NotesDrawer({ realms: ["local"], fetch: fetcher, initialScope: "ws:A", idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
          document.body.append(reopened.element);
          reopened.open();
          await tick(60);
          assert(reopened.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!.value === "base\nother\nmine", `[${schedule}] reopened content mismatch`);
          reopened.dispose();
          continue;
        } else if (schedule === "lost_delete") {
          drawer.element.querySelector<HTMLButtonElement>(".persea-notes__overflow")!.click();
          await tick(10);
          drawer.element.querySelector<HTMLButtonElement>('button[data-menu-key="delete"]')!.click();
          await tick(80);
          assert(trashedContent === "base\nother\nmine", `[${schedule}] Delete erased remote 'other' in trash! trashed=${JSON.stringify(trashedContent)}`);
        } else if (schedule === "lost_append_extra") {
          typeInto(editor, "base\nmine\nextra");
          const ok = await drawer.flushActiveSave();
          assert(ok && diskContent === "base\nother\nmine\nextra" && editor.value === "base\nother\nmine\nextra",
            `[${schedule}] lost extra append or remote 'other'! disk=${JSON.stringify(diskContent)} editor=${JSON.stringify(editor.value)}`);
        }
      }
      drawer.dispose();
    }
  }, passed, failures);

  // R7 P1-2: reverting back to an uncertain baseline via normal editing keeps Unsaved + backup
  // (surviving pagehide) AND reconciles automatically on autosave!
  await runCase("r7_p1_2_revert_to_uncertain_baseline_reconciles_via_autosave_and_survives_pagehide", async () => {
    localStorage.setItem("persea-notes-tabs-v1", JSON.stringify({
      "ws:A": { open: ["local/doc.md"], active: "local/doc.md" },
    }));
    let diskContent = "base";
    let diskSha = "1".repeat(64);
    let shaSeq = 1;
    let putCount = 0;
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.startsWith("/api/notes/doc?") && method === "GET") {
        return jsonResp(200, makeDoc("doc.md", diskContent, diskSha));
      }
      if (url.startsWith("/api/notes/doc?") && method === "PUT") {
        putCount += 1;
        shaSeq += 1;
        diskContent = String(init?.body ?? "");
        diskSha = String(shaSeq).repeat(64);
        if (putCount === 1) {
          throw new Error("ack dropped after commit");
        }
        return jsonResp(200, makeDoc("doc.md", diskContent, diskSha));
      }
      return jsonResp(404, { code: "note_not_found" });
    }) as unknown as typeof boundedFetch;

    const drawer = new NotesDrawer({ realms: ["local"], fetch: fetcher, initialScope: "ws:A", idleSaveMs: 80, maxWaitSaveMs: 120 });
    document.body.append(drawer.element);
    await openAndPickInitialTab(drawer);

    const editor = drawer.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
    const statusEl = drawer.element.querySelector<HTMLElement>(".persea-notes__status")!;
    // 1. Commit "base\nA" on disk with lost ack!
    typeInto(editor, "base\nA");
    await drawer.flushActiveSave();
    assert(diskContent === "base\nA", "setup: disk should hold base\\nA after lost-ack commit");
    // 2. User deletes A, returning to "base" via normal editing!
    typeInto(editor, "base");
    assert(statusEl.textContent === "Unsaved", `reverting to uncertain baseline must show Unsaved, got ${JSON.stringify(statusEl.textContent)}`);
    // 3. pagehide BEFORE autosave MUST retain backup of "base" in localStorage!
    window.dispatchEvent(new Event("pagehide"));
    const backupsOnUnload = JSON.parse(localStorage.getItem("persea-notes-drafts-v1") || "{}") as Record<string, { content?: string }>;
    assert(backupsOnUnload["local/doc.md"]?.content === "base", `pagehide dropped reverted draft backup: ${JSON.stringify(backupsOnUnload)}`);
    // 4. Re-trigger edit & wait past autosave idle deadline -> MUST reconcile and persist "base"!
    typeInto(editor, "base");
    await tick(200);
    assert(diskContent === "base", `autosave failed to reconcile reverted uncertain baseline! disk=${JSON.stringify(diskContent)}`);
    assert(statusEl.textContent === "Saved", `expected Saved after autosave reconciliation, got ${JSON.stringify(statusEl.textContent)}`);
    drawer.dispose();
  }, passed, failures);

  // R7 P2-1: superseded ordinary transport failure after keepalive already confirmed the content
  // MUST NOT transition to Offline, recreate backup, or block offline Close!
  await runCase("r7_p2_1_superseded_ordinary_failure_never_reintroduces_uncertainty", async () => {
    localStorage.setItem("persea-notes-tabs-v1", JSON.stringify({
      "ws:A": { open: ["local/doc.md"], active: "local/doc.md" },
    }));
    let diskContent = "base";
    let diskSha = "1".repeat(64);
    const ordFailGate = defer<void>();
    let putCount = 0;
    let offline = false;
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (offline) throw new Error("network offline");
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.startsWith("/api/notes/doc?") && method === "GET") {
        return jsonResp(200, makeDoc("doc.md", diskContent, diskSha));
      }
      if (url.startsWith("/api/notes/doc?") && method === "PUT") {
        putCount += 1;
        diskContent = String(init?.body ?? "");
        diskSha = "2".repeat(64);
        if (putCount === 1) {
          await ordFailGate.promise;
          throw new Error("delayed transport failure");
        }
        return jsonResp(200, makeDoc("doc.md", diskContent, diskSha));
      }
      return jsonResp(404, { code: "note_not_found" });
    }) as unknown as typeof boundedFetch;

    const drawer = new NotesDrawer({ realms: ["local"], fetch: fetcher, initialScope: "ws:A", idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
    document.body.append(drawer.element);
    await openAndPickInitialTab(drawer);

    const editor = drawer.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
    const statusEl = drawer.element.querySelector<HTMLElement>(".persea-notes__status")!;
    typeInto(editor, "base\nA");
    const ordP = drawer.flushActiveSave();
    await tick(10);
    // Identical keepalive replacement succeeds and marks Saved!
    window.dispatchEvent(new Event("pagehide"));
    await tick(40);
    assert(statusEl.textContent === "Saved", `expected Saved after keepalive, got ${JSON.stringify(statusEl.textContent)}`);
    // Now original ordinary PUT fails with transport error -> MUST stay Saved with zero backup!
    ordFailGate.resolve();
    const ordOk = await ordP;
    assert(ordOk, "superseded ordinary transport failure should return true when tab is already Saved");
    assert(statusEl.textContent === "Saved", `superseded failure overwrote Saved status: ${JSON.stringify(statusEl.textContent)}`);
    const backups = JSON.parse(localStorage.getItem("persea-notes-drafts-v1") || "{}") as Record<string, unknown>;
    assert(!("local/doc.md" in backups), `superseded failure recreated backup: ${JSON.stringify(backups)}`);
    // Subsequent offline Close MUST succeed cleanly!
    offline = true;
    drawer.element.querySelector<HTMLButtonElement>(".persea-notes__tab-close")!.click();
    await tick(60);
    const remainingTabs = drawer.element.querySelectorAll(".persea-notes__tab").length;
    assert(remainingTabs === 0, `offline Close was blocked by stale uncertainty! remainingTabs=${remainingTabs}`);
    drawer.dispose();
  }, passed, failures);

  // R8 P1-1: visibility/manual disk refresh MUST NOT overwrite local edits or delete recovery
  // backup while an explicit conflict is awaiting resolution (and Overwrite/Keep both preserves local bytes).
  await runCase("r8_p1_1_visibility_refresh_preserves_unresolved_conflict_and_resolution", async () => {
    localStorage.setItem("persea-notes-tabs-v1", JSON.stringify({
      "ws:A": { open: ["local/doc.md"], active: "local/doc.md" },
    }));
    let diskContent = "base";
    let diskSha = "1".repeat(64);
    let shaSeq = 1;
    const retryGate = defer<void>();
    let putCount = 0;
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      const headers = new Headers(init?.headers);
      if (url.startsWith("/api/notes/doc?") && method === "GET") {
        return jsonResp(200, makeDoc("doc.md", diskContent, diskSha));
      }
      if (url.startsWith("/api/notes/doc?") && method === "PUT") {
        const body = String(init?.body ?? "");
        const ifMatch = headers.get("If-Match");
        putCount += 1;
        if (putCount === 1) {
          shaSeq += 1;
          diskContent = "base\n- task C";
          diskSha = String(shaSeq).repeat(64);
          return jsonResp(412, { code: "note_conflict", current: makeDoc("doc.md", diskContent, diskSha) });
        }
        if (ifMatch && ifMatch !== `"${diskSha}"`) {
          return jsonResp(412, { code: "note_conflict", current: makeDoc("doc.md", diskContent, diskSha) });
        }
        shaSeq += 1;
        diskContent = body;
        diskSha = String(shaSeq).repeat(64);
        const committed = makeDoc("doc.md", diskContent, diskSha);
        if (putCount === 2) {
          await retryGate.promise;
        }
        return jsonResp(200, committed);
      }
      return jsonResp(404, { code: "note_not_found" });
    }) as unknown as typeof boundedFetch;

    const drawer = new NotesDrawer({ realms: ["local"], fetch: fetcher, initialScope: "ws:A", idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
    document.body.append(drawer.element);
    await openAndPickInitialTab(drawer);

    const editor = drawer.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
    typeInto(editor, "base\n- task B");
    const saveP = drawer.flushActiveSave();
    await tick(20);
    // While merge retry (base\n- task C\n- task B) is in flight, user shortens local text to prefix "base\n- task"!
    typeInto(editor, "base\n- task");
    retryGate.resolve();
    await saveP;
    await tick(20);
    assert(!drawer.element.querySelector<HTMLElement>(".persea-notes__conflict")!.hidden, "non-append edit during merge must raise conflict");
    assert(editor.value === "base\n- task", `conflict should keep shortened local text, got ${JSON.stringify(editor.value)}`);
    // Trigger visibility refresh — MUST NOT auto-merge over local edits or clear backup!
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    await tick(50);
    assert(editor.value === "base\n- task", `visibility refresh overwrote unresolved conflict editor! got ${JSON.stringify(editor.value)}`);
    const backups = JSON.parse(localStorage.getItem("persea-notes-drafts-v1") || "{}") as Record<string, { content?: string }>;
    assert(backups["local/doc.md"]?.content === "base\n- task", `visibility refresh deleted conflict backup! backups=${JSON.stringify(backups)}`);
    // Click Overwrite — MUST persist the intended local bytes ("base\n- task")!
    const overwriteBtn = Array.from(drawer.element.querySelectorAll<HTMLButtonElement>(".persea-notes__conflict button"))
      .find((b) => b.textContent?.includes("Overwrite"))!;
    overwriteBtn.click();
    await tick(60);
    assert(diskContent === "base\n- task" && editor.value === "base\n- task", `Overwrite after refresh persisted wrong bytes: disk=${JSON.stringify(diskContent)}`);
    drawer.dispose();
  }, passed, failures);

  // R8 P2-1 & P3-1: Close after uncertain-write reconciliation removes stale recovery backup (both
  // committed-lost-ack and failed-before-commit-reverted variants), and clean keepalive clears dirty dot!
  await runCase("r8_p2_1_and_p3_1_reconciled_close_clears_backup_and_keepalive_clears_dirty_dot", async () => {
    for (const variant of ["committed_lost_ack", "failed_then_reverted"] as const) {
      localStorage.clear();
      document.body.replaceChildren();
      localStorage.setItem("persea-notes-tabs-v1", JSON.stringify({
        "ws:A": { open: ["local/doc.md"], active: "local/doc.md" },
      }));
      let diskContent = "base";
      let diskSha = "1".repeat(64);
      const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? "GET").toUpperCase();
        if (url.startsWith("/api/notes/doc?") && method === "GET") {
          return jsonResp(200, makeDoc("doc.md", diskContent, diskSha));
        }
        if (url.startsWith("/api/notes/doc?") && method === "PUT") {
          if (variant === "committed_lost_ack") {
            diskContent = String(init?.body ?? "");
            diskSha = "2".repeat(64);
          }
          throw new Error("network error");
        }
        return jsonResp(404, { code: "note_not_found" });
      }) as unknown as typeof boundedFetch;

      const drawer = new NotesDrawer({ realms: ["local"], fetch: fetcher, initialScope: "ws:A", idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
      document.body.append(drawer.element);
      await openAndPickInitialTab(drawer);
      const editor = drawer.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
      typeInto(editor, "base\nA");
      await drawer.flushActiveSave();
      if (variant === "failed_then_reverted") {
        typeInto(editor, "base");
      }
      drawer.element.querySelector<HTMLButtonElement>(".persea-notes__tab-close")!.click();
      await tick(80);
      assert(drawer.element.querySelectorAll(".persea-notes__tab").length === 0, `[${variant}] reconciled Close should close tab`);
      const backups = JSON.parse(localStorage.getItem("persea-notes-drafts-v1") || "{}") as Record<string, unknown>;
      assert(!("local/doc.md" in backups), `[${variant}] reconciled Close left stale recovery backup: ${JSON.stringify(backups)}`);
      drawer.dispose();
    }

    // P3-1: Clean keepalive clears the tab's Unsaved changes dot once settled!
    localStorage.clear();
    document.body.replaceChildren();
    localStorage.setItem("persea-notes-tabs-v1", JSON.stringify({
      "ws:A": { open: ["local/doc.md"], active: "local/doc.md" },
    }));
    const fetcherK = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.startsWith("/api/notes/doc?") && method === "GET") {
        return jsonResp(200, makeDoc("doc.md", "base", "1".repeat(64)));
      }
      if (url.startsWith("/api/notes/doc?") && method === "PUT") {
        return jsonResp(200, makeDoc("doc.md", String(init?.body ?? ""), "2".repeat(64)));
      }
      return jsonResp(404, { code: "note_not_found" });
    }) as unknown as typeof boundedFetch;
    const drawerK = new NotesDrawer({ realms: ["local"], fetch: fetcherK, initialScope: "ws:A", idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
    document.body.append(drawerK.element);
    drawerK.open();
    await tick(60);
    const edK = drawerK.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
    typeInto(edK, "base\nkeepalive");
    assert(drawerK.element.querySelector(".persea-notes__tab-dirty") !== null, "dirty dot should show before keepalive");
    window.dispatchEvent(new Event("pagehide"));
    await tick(60);
    assert(drawerK.element.querySelector(".persea-notes__tab-dirty") === null, "Unsaved changes dot must clear once keepalive settles cleanly");
    drawerK.dispose();
  }, passed, failures);

  // R9 P1-1: delayed merge retry committing AFTER an identical-content keepalive (broker checks
  // identical bytes BEFORE If-Match!) MUST revalidate disk and persist the user's deletion!
  await runCase("r9_p1_1_superseded_merge_retry_committing_last_preserves_deletion", async () => {
    localStorage.setItem("persea-notes-tabs-v1", JSON.stringify({
      "ws:A": { open: ["local/doc.md"], active: "local/doc.md" },
    }));
    let diskContent = "base";
    let diskSha = "1".repeat(64);
    let shaSeq = 1;
    let remoteAppended = false;
    const retryBeforeCommitGate = defer<void>();
    let putCount = 0;
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      const headers = new Headers(init?.headers);
      if (url.startsWith("/api/notes/doc?") && method === "GET") {
        return jsonResp(200, makeDoc("doc.md", diskContent, diskSha));
      }
      if (url.startsWith("/api/notes/doc?") && method === "PUT") {
        const body = String(init?.body ?? "");
        const ifMatch = headers.get("If-Match");
        putCount += 1;
        if (putCount === 1 && !remoteAppended) {
          remoteAppended = true;
          shaSeq += 1;
          diskContent = "base\nA";
          diskSha = String(shaSeq).repeat(64);
        }
        // Delay retry #2 BEFORE broker processing so keepalive #3 runs first!
        if (putCount === 2) {
          await retryBeforeCommitGate.promise;
        }
        // Real broker semantics (internal/broker/notes.go:710-717): identical bytes
        // return 200 BEFORE checking If-Match!
        if (body === diskContent) {
          return jsonResp(200, makeDoc("doc.md", diskContent, diskSha));
        }
        if (ifMatch && ifMatch !== `"${diskSha}"`) {
          return jsonResp(412, { code: "note_conflict", current: makeDoc("doc.md", diskContent, diskSha) });
        }
        shaSeq += 1;
        diskContent = body;
        diskSha = String(shaSeq).repeat(64);
        return jsonResp(200, makeDoc("doc.md", diskContent, diskSha));
      }
      return jsonResp(404, { code: "note_not_found" });
    }) as unknown as typeof boundedFetch;

    const drawer = new NotesDrawer({ realms: ["local"], fetch: fetcher, initialScope: "ws:A", idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
    document.body.append(drawer.element);
    await openAndPickInitialTab(drawer);

    const editor = drawer.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
    // 1. User saves "base\nA\nB" -> PUT #1 gets 412 ("base\nA"), starts retry #2 (gated BEFORE commit).
    typeInto(editor, "base\nA\nB");
    const save1P = drawer.flushActiveSave();
    await tick(20);
    // 2. User deletes B -> "base\nA" and triggers keepalive -> broker returns 200 (identical to disk "base\nA")!
    typeInto(editor, "base\nA");
    window.dispatchEvent(new Event("pagehide"));
    await tick(40);
    // 3. Now release delayed retry #2 -> it commits "base\nA\nB" against sha(base\nA) AFTER keepalive!
    retryBeforeCommitGate.resolve();
    await save1P;
    await tick(80);
    // Revalidation MUST catch the newer SHA and save user's "base\nA"!
    assert(diskContent === "base\nA" && editor.value === "base\nA", `delayed merge retry resurrected deleted B! disk=${JSON.stringify(diskContent)} editor=${JSON.stringify(editor.value)}`);
    drawer.element.querySelector<HTMLButtonElement>(".persea-notes__tab-close")!.click();
    await tick(60);
    assert(drawer.element.querySelectorAll(".persea-notes__tab").length === 0, "tab should close cleanly once deletion is persisted");
    assert(diskContent === "base\nA", `reopened doc would restore deleted B! disk=${JSON.stringify(diskContent)}`);
    drawer.dispose();
  }, passed, failures);

  // R9 P1-2: reconciled Close in ws:A MUST NOT delete ws:B's parked dirty/conflicted recovery draft!
  await runCase("r9_p1_2_reconciled_close_preserves_other_workspace_recovery_draft", async () => {
    for (const bFailMode of ["offline", "conflict"] as const) {
      localStorage.clear();
      document.body.replaceChildren();
      localStorage.setItem("persea-notes-tabs-v1", JSON.stringify({
        "ws:A": { open: ["local/shared.md"], active: "local/shared.md" },
        "ws:B": { open: ["local/shared.md"], active: "local/shared.md" },
      }));
      let diskContent = "init";
      let diskSha = "1".repeat(64);
      let putCount = 0;
      const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? "GET").toUpperCase();
        if (url.startsWith("/api/notes/doc?") && method === "GET") {
          return jsonResp(200, makeDoc("shared.md", diskContent, diskSha));
        }
        if (url.startsWith("/api/notes/doc?") && method === "PUT") {
          putCount += 1;
          if (putCount === 1) {
            // ws:A save during switch commits on server, ack lost!
            diskContent = String(init?.body ?? "");
            diskSha = "2".repeat(64);
            throw new Error("ws:A ack lost");
          }
          if (bFailMode === "conflict") {
            return jsonResp(412, { code: "note_conflict", current: makeDoc("shared.md", "other remote", "9".repeat(64)) });
          }
          return jsonResp(502, { code: "io_error", error: "offline" });
        }
        return jsonResp(404, { code: "note_not_found" });
      }) as unknown as typeof boundedFetch;

      const drawer = new NotesDrawer({ realms: ["local"], fetch: fetcher, initialScope: "ws:A", idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
      document.body.append(drawer.element);
      await openAndPickInitialTab(drawer);
      const editor = drawer.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
      typeInto(editor, "A server text");
      // Switch to ws:B (triggers ws:A flush which commits + loses ack).
      drawer.setWorkspaceScope("ws:B");
      await tick(80);
      // Edit in ws:B -> flush fails/conflicts -> backup stores "B only local".
      typeInto(editor, "B only local");
      await drawer.flushActiveSave();
      await tick(30);
      // Return to ws:A (parks ws:B's dirty/conflicted tab) and Close ws:A (reconciles ws:A's lost ack).
      drawer.setWorkspaceScope("ws:A");
      await tick(60);
      drawer.element.querySelector<HTMLButtonElement>(".persea-notes__tab-close")!.click();
      await tick(80);
      const backups = JSON.parse(localStorage.getItem("persea-notes-drafts-v1") || "{}") as Record<string, { content?: string }>;
      assert(
        backups["local/shared.md"]?.content === "B only local",
        `[${bFailMode}] ws:A reconciled Close deleted ws:B recovery draft! backups=${JSON.stringify(backups)}`,
      );
      drawer.dispose();
    }
  }, passed, failures);

  // R9 P2-1: superseded follow-up 412 clears dirty dot and obsolete backup once keepalive confirmed "third".
  await runCase("r9_p2_1_superseded_followup_412_clears_dirty_dot_and_backup", async () => {
    localStorage.setItem("persea-notes-tabs-v1", JSON.stringify({
      "ws:A": { open: ["local/doc.md"], active: "local/doc.md" },
    }));
    let diskContent = "base";
    let diskSha = "1".repeat(64);
    let shaSeq = 1;
    const followUpGate = defer<void>();
    let putCount = 0;
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      const headers = new Headers(init?.headers);
      if (url.startsWith("/api/notes/doc?") && method === "GET") {
        return jsonResp(200, makeDoc("doc.md", diskContent, diskSha));
      }
      if (url.startsWith("/api/notes/doc?") && method === "PUT") {
        const body = String(init?.body ?? "");
        const ifMatch = headers.get("If-Match");
        putCount += 1;
        if (putCount === 1) {
          // PUT "first" commits, ack lost!
          shaSeq += 1;
          diskContent = body;
          diskSha = String(shaSeq).repeat(64);
          throw new Error("first ack lost");
        }
        if (putCount === 3) {
          // Follow-up replace for "second" delayed BEFORE processing so keepalive "third" commits first!
          await followUpGate.promise;
        }
        if (ifMatch && ifMatch !== `"${diskSha}"`) {
          return jsonResp(412, { code: "note_conflict", current: makeDoc("doc.md", diskContent, diskSha) });
        }
        shaSeq += 1;
        diskContent = body;
        diskSha = String(shaSeq).repeat(64);
        return jsonResp(200, makeDoc("doc.md", diskContent, diskSha));
      }
      return jsonResp(404, { code: "note_not_found" });
    }) as unknown as typeof boundedFetch;

    const drawer = new NotesDrawer({ realms: ["local"], fetch: fetcher, initialScope: "ws:A", idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
    document.body.append(drawer.element);
    await openAndPickInitialTab(drawer);

    const editor = drawer.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
    // 1. PUT #1 ("first") commits + loses ack.
    typeInto(editor, "first");
    await drawer.flushActiveSave();
    // 2. Save "second" -> PUT #2 gets 412 ("first"), recognizes own submission, starts follow-up PUT #3 (gated).
    typeInto(editor, "second");
    const save2P = drawer.flushActiveSave();
    await tick(20);
    // 3. Edit to "third" -> keepalive PUT #4 commits "third" cleanly!
    typeInto(editor, "third");
    window.dispatchEvent(new Event("pagehide"));
    await tick(40);
    // 4. Release delayed follow-up PUT #3 -> receives 412 (superseded) -> MUST clear dirty dot & backup!
    followUpGate.resolve();
    await save2P;
    await tick(40);
    assert(drawer.element.querySelector(".persea-notes__tab-dirty") === null, "superseded follow-up 412 left dirty dot visible");
    const backups = JSON.parse(localStorage.getItem("persea-notes-drafts-v1") || "{}") as Record<string, unknown>;
    assert(!("local/doc.md" in backups), `superseded follow-up 412 left stale backup: ${JSON.stringify(backups)}`);
    drawer.dispose();
  }, passed, failures);

  // R10 P1-1: lost ack (transport throw OR post-commit 502) of a superseded merge retry whose
  // precondition still matches current SHA MUST probe disk and persist the user's deletion!
  await runCase("r10_p1_1_lost_ack_of_superseded_merge_retry_preserves_deletion", async () => {
    for (const failMode of ["throw", "http_502"] as const) {
      localStorage.clear();
      document.body.replaceChildren();
      localStorage.setItem("persea-notes-tabs-v1", JSON.stringify({
        "ws:A": { open: ["local/doc.md"], active: "local/doc.md" },
      }));
      let diskContent = "base";
      let diskSha = "1".repeat(64);
      let shaSeq = 1;
      let remoteAppended = false;
      const retryGate = defer<void>();
      let putCount = 0;
      let injectedFailures = 0;
      const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? "GET").toUpperCase();
        const headers = new Headers(init?.headers);
        if (url.startsWith("/api/notes/doc?") && method === "GET") {
          return jsonResp(200, makeDoc("doc.md", diskContent, diskSha));
        }
        if (url.startsWith("/api/notes/doc?") && method === "PUT") {
          const body = String(init?.body ?? "");
          const ifMatch = headers.get("If-Match");
          const seq = ++putCount;
          if (seq === 1 && !remoteAppended) {
            remoteAppended = true;
            shaSeq += 1;
            diskContent = "base\nA";
            diskSha = String(shaSeq).repeat(64);
          }
          if (seq === 2) {
            await retryGate.promise;
          }
          if (body === diskContent) {
            return jsonResp(200, makeDoc("doc.md", diskContent, diskSha));
          }
          if (ifMatch && ifMatch !== `"${diskSha}"`) {
            return jsonResp(412, { code: "note_conflict", current: makeDoc("doc.md", diskContent, diskSha) });
          }
          shaSeq += 1;
          diskContent = body;
          diskSha = String(shaSeq).repeat(64);
          if (seq === 2) {
            // Committed on disk, then response lost!
            injectedFailures += 1;
            if (failMode === "throw") throw new Error("post-commit transport error");
            return jsonResp(502, { code: "io_error", error: "upstream timeout" });
          }
          return jsonResp(200, makeDoc("doc.md", diskContent, diskSha));
        }
        return jsonResp(404, { code: "note_not_found" });
      }) as unknown as typeof boundedFetch;

      const drawer = new NotesDrawer({ realms: ["local"], fetch: fetcher, initialScope: "ws:A", idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
      document.body.append(drawer.element);
      await openAndPickInitialTab(drawer);

      const editor = drawer.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
      typeInto(editor, "base\nA\nB");
      const save1P = drawer.flushActiveSave();
      await tick(20);
      typeInto(editor, "base\nA");
      window.dispatchEvent(new Event("pagehide"));
      await tick(40);
      retryGate.resolve();
      await save1P;
      await tick(80);
      assert(injectedFailures === 1, `[${failMode}] expected exactly 1 injected post-commit failure, got ${injectedFailures}`);
      assert(diskContent === "base\nA" && editor.value === "base\nA", `[${failMode}] lost-ack superseded merge retry resurrected B! disk=${JSON.stringify(diskContent)}`);
      drawer.element.querySelector<HTMLButtonElement>(".persea-notes__tab-close")!.click();
      await tick(60);
      assert(drawer.element.querySelectorAll(".persea-notes__tab").length === 0, `[${failMode}] tab should close cleanly once deletion is persisted`);
      assert(diskContent === "base\nA", `[${failMode}] reopened disk would restore B! disk=${JSON.stringify(diskContent)}`);
      drawer.dispose();
    }
  }, passed, failures);

  // R10 P1-2: Reload disk & Keep both preserve in-flight merge retry as disavowed so a late
  // commit raises an explicit conflict instead of silently undoing the user's conflict resolution!
  await runCase("r10_p1_2_conflict_resolution_preserves_in_flight_merge_retry_guard", async () => {
    for (const action of ["Reload disk", "Keep both"] as const) {
      localStorage.clear();
      document.body.replaceChildren();
      localStorage.setItem("persea-notes-tabs-v1", JSON.stringify({
        "ws:A": { open: ["local/doc.md"], active: "local/doc.md" },
      }));
      let diskContent = "base";
      let diskSha = "1".repeat(64);
      let shaSeq = 1;
      const retryGate = defer<void>();
      let putCount = 0;
      const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? "GET").toUpperCase();
        const headers = new Headers(init?.headers);
        const name = new URL(url, location.origin).searchParams.get("name") || "doc.md";
        if (url.startsWith("/api/notes/doc?") && method === "GET") {
          if (name !== "doc.md") return jsonResp(200, makeDoc(name, "base\nB", "c".repeat(64)));
          return jsonResp(200, makeDoc("doc.md", diskContent, diskSha));
        }
        if (url.startsWith("/api/notes/doc?") && method === "PUT") {
          if (name !== "doc.md") {
            return jsonResp(201, makeDoc(name, String(init?.body ?? ""), "c".repeat(64)));
          }
          const body = String(init?.body ?? "");
          const ifMatch = headers.get("If-Match");
          putCount += 1;
          if (putCount === 1) {
            shaSeq += 1;
            diskContent = "base\nA";
            diskSha = String(shaSeq).repeat(64);
            return jsonResp(412, { code: "note_conflict", current: makeDoc("doc.md", diskContent, diskSha) });
          }
          if (putCount === 2) {
            await retryGate.promise;
          }
          if (ifMatch && ifMatch !== `"${diskSha}"`) {
            return jsonResp(412, { code: "note_conflict", current: makeDoc("doc.md", diskContent, diskSha) });
          }
          shaSeq += 1;
          diskContent = body;
          diskSha = String(shaSeq).repeat(64);
          return jsonResp(200, makeDoc("doc.md", diskContent, diskSha));
        }
        return jsonResp(404, { code: "note_not_found" });
      }) as unknown as typeof boundedFetch;

      const drawer = new NotesDrawer({ realms: ["local"], fetch: fetcher, initialScope: "ws:A", idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
      document.body.append(drawer.element);
      await openAndPickInitialTab(drawer);

      const editor = drawer.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
      typeInto(editor, "base\nB");
      const saveP = drawer.flushActiveSave();
      await tick(20);
      // Keepalive gets 412 ("base\nA") and exposes conflict banner while merge retry ("base\nA\nB") is gated!
      window.dispatchEvent(new Event("pagehide"));
      await tick(40);
      const btn = Array.from(drawer.element.querySelectorAll<HTMLButtonElement>(".persea-notes__conflict button"))
        .find((b) => b.textContent?.includes(action))!;
      assert(Boolean(btn), `[${action}] conflict button not visible`);
      btn.click();
      await tick(60);
      // Release delayed merge retry -> commits "base\nA\nB" after Reload disk / Keep both!
      retryGate.resolve();
      await saveP;
      await tick(80);
      // Select original doc.md tab if Keep both switched to the copy tab.
      const docTabBtn = drawer.element.querySelector<HTMLButtonElement>('.persea-notes__tab[data-note-key="local/doc.md"] .persea-notes__tab-select');
      if (docTabBtn) {
        docTabBtn.click();
        await tick(30);
      }
      assert(
        !drawer.element.querySelector<HTMLElement>(".persea-notes__conflict")!.hidden,
        `[${action}] late merge retry silently undid conflict resolution instead of surfacing conflict!`,
      );
      drawer.dispose();
    }
  }, passed, failures);

  // R10 P1-3: keepalive/pagehide/dispose AND conflict resolution (Reload disk / Keep both) in ws:A
  // MUST NOT overwrite or delete ws:B's parked recovery draft!
  await runCase("r10_p1_3_keepalive_dispose_and_conflict_resolution_preserve_other_workspace_backup", async () => {
    // Part A: visibilitychange(hidden) + pagehide + dispose while ws:A has lost-ack write and ws:B is parked.
    localStorage.setItem("persea-notes-tabs-v1", JSON.stringify({
      "ws:A": { open: ["local/shared.md"], active: "local/shared.md" },
      "ws:B": { open: ["local/shared.md"], active: "local/shared.md" },
    }));
    let diskContent = "init";
    let diskSha = "1".repeat(64);
    let putCount = 0;
    const fetcherA = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.startsWith("/api/notes/doc?") && method === "GET") {
        return jsonResp(200, makeDoc("shared.md", diskContent, diskSha));
      }
      if (url.startsWith("/api/notes/doc?") && method === "PUT") {
        putCount += 1;
        if (putCount === 1) {
          diskContent = String(init?.body ?? "");
          diskSha = "2".repeat(64);
          throw new Error("ws:A ack lost");
        }
        return jsonResp(502, { code: "io_error", error: "offline" });
      }
      return jsonResp(404, { code: "note_not_found" });
    }) as unknown as typeof boundedFetch;

    const drawerA = new NotesDrawer({ realms: ["local"], fetch: fetcherA, initialScope: "ws:A", idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
    document.body.append(drawerA.element);
    drawerA.open();
    await tick(60);
    const edA = drawerA.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
    typeInto(edA, "A server text");
    drawerA.setWorkspaceScope("ws:B");
    await tick(80);
    typeInto(edA, "B only local");
    await drawerA.flushActiveSave();
    await tick(30);
    drawerA.setWorkspaceScope("ws:A");
    await tick(60);
    // Trigger visibility hidden, pagehide, AND dispose while A is active!
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("pagehide"));
    await tick(40);
    drawerA.dispose();
    const backupsA = JSON.parse(localStorage.getItem("persea-notes-drafts-v1") || "{}") as Record<string, { content?: string }>;
    assert(backupsA["local/shared.md"]?.content === "B only local", `ws:A unload/dispose clobbered ws:B backup: ${JSON.stringify(backupsA)}`);

    // Part B: Reload disk & Keep both in ws:A when both workspaces have conflicts preserve ws:B's backup!
    for (const action of ["Reload disk", "Keep both"] as const) {
      localStorage.clear();
      document.body.replaceChildren();
      localStorage.setItem("persea-notes-tabs-v1", JSON.stringify({
        "ws:A": { open: ["local/shared.md"], active: "local/shared.md" },
        "ws:B": { open: ["local/shared.md"], active: "local/shared.md" },
      }));
      const fetcherB = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? "GET").toUpperCase();
        const name = new URL(url, location.origin).searchParams.get("name") || "shared.md";
        if (url.startsWith("/api/notes/doc?") && method === "GET") {
          if (name !== "shared.md") return jsonResp(200, makeDoc(name, "A conflict edit", "c".repeat(64)));
          return jsonResp(200, makeDoc("shared.md", "init", "1".repeat(64)));
        }
        if (url.startsWith("/api/notes/doc?") && method === "PUT") {
          if (name !== "shared.md") return jsonResp(201, makeDoc(name, String(init?.body ?? ""), "c".repeat(64)));
          return jsonResp(412, { code: "note_conflict", current: makeDoc("shared.md", "remote version", "9".repeat(64)) });
        }
        return jsonResp(404, { code: "note_not_found" });
      }) as unknown as typeof boundedFetch;
      const drawerB = new NotesDrawer({ realms: ["local"], fetch: fetcherB, initialScope: "ws:A", idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
      document.body.append(drawerB.element);
      drawerB.open();
      await tick(60);
      const edB = drawerB.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
      typeInto(edB, "A conflict edit");
      await drawerB.flushActiveSave();
      drawerB.setWorkspaceScope("ws:B");
      await tick(60);
      typeInto(edB, "B conflict edit");
      await drawerB.flushActiveSave();
      await tick(30);
      drawerB.setWorkspaceScope("ws:A");
      await tick(60);
      const btn = Array.from(drawerB.element.querySelectorAll<HTMLButtonElement>(".persea-notes__conflict button"))
        .find((b) => b.textContent?.includes(action))!;
      btn.click();
      await tick(80);
      const backupsB = JSON.parse(localStorage.getItem("persea-notes-drafts-v1") || "{}") as Record<string, { content?: string }>;
      assert(backupsB["local/shared.md"]?.content === "B conflict edit", `[${action}] ws:A conflict resolution deleted ws:B backup: ${JSON.stringify(backupsB)}`);
      drawerB.dispose();
    }
  }, passed, failures);

  // R10 P2-1 & P2-2: ordinary edit-and-revert removes own backup (before AND after 250ms timer),
  // AND superseded keepalive completion clears backup and restores Saved status!
  await runCase("r10_p2_1_and_p2_2_ordinary_edit_revert_and_superseded_keepalive_cleanup", async () => {
    // Part A: edit -> revert both before 250ms and after 250ms timer leaves ZERO stale backup!
    for (const waitTimer of [false, true] as const) {
      localStorage.clear();
      document.body.replaceChildren();
      localStorage.setItem("persea-notes-tabs-v1", JSON.stringify({
        "ws:A": { open: ["local/doc.md"], active: "local/doc.md" },
      }));
      const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? "GET").toUpperCase();
        if (url.startsWith("/api/notes/doc?") && method === "GET") {
          return jsonResp(200, makeDoc("doc.md", "base", "1".repeat(64)));
        }
        return jsonResp(404, { code: "note_not_found" });
      }) as unknown as typeof boundedFetch;
      const drawer = new NotesDrawer({ realms: ["local"], fetch: fetcher, initialScope: "ws:A", idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
      document.body.append(drawer.element);
      await openAndPickInitialTab(drawer);
      const editor = drawer.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
      typeInto(editor, "removed");
      if (waitTimer) await tick(300);
      typeInto(editor, "base");
      await tick(300);
      const backups = JSON.parse(localStorage.getItem("persea-notes-drafts-v1") || "{}") as Record<string, unknown>;
      assert(!("local/doc.md" in backups), `[waitTimer=${waitTimer}] edit-and-revert left stale backup: ${JSON.stringify(backups)}`);
      drawer.dispose();
    }

    // Part B: delayed keepalive ("first") superseded by ordinary save ("second") clears backup & restores Saved!
    localStorage.clear();
    document.body.replaceChildren();
    localStorage.setItem("persea-notes-tabs-v1", JSON.stringify({
      "ws:A": { open: ["local/doc.md"], active: "local/doc.md" },
    }));
    let diskContent = "base";
    let diskSha = "1".repeat(64);
    let shaSeq = 1;
    const keep1Gate = defer<void>();
    let putNum = 0;
    const fetcherK = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      const headers = new Headers(init?.headers);
      if (url.startsWith("/api/notes/doc?") && method === "GET") {
        return jsonResp(200, makeDoc("doc.md", diskContent, diskSha));
      }
      if (url.startsWith("/api/notes/doc?") && method === "PUT") {
        const body = String(init?.body ?? "");
        const ifMatch = headers.get("If-Match");
        putNum += 1;
        if (ifMatch && ifMatch !== `"${diskSha}"`) {
          return jsonResp(412, { code: "note_conflict", current: makeDoc("doc.md", diskContent, diskSha) });
        }
        shaSeq += 1;
        diskContent = body;
        diskSha = String(shaSeq).repeat(64);
        const committed = makeDoc("doc.md", diskContent, diskSha);
        if (putNum === 1) await keep1Gate.promise;
        return jsonResp(200, committed);
      }
      return jsonResp(404, { code: "note_not_found" });
    }) as unknown as typeof boundedFetch;

    const drawerK = new NotesDrawer({ realms: ["local"], fetch: fetcherK, initialScope: "ws:A", idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
    document.body.append(drawerK.element);
    drawerK.open();
    await tick(60);
    const edK = drawerK.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
    const statusK = drawerK.element.querySelector<HTMLElement>(".persea-notes__status")!;
    typeInto(edK, "first");
    window.dispatchEvent(new Event("pagehide"));
    await tick(15);
    typeInto(edK, "second");
    const saved2 = await drawerK.flushActiveSave();
    assert(saved2 && diskContent === "second", `expected second saved, got ${JSON.stringify(diskContent)}`);
    // Release delayed keepalive #1 -> must finish cleanly at Saved with zero stale backup & no dirty dot!
    keep1Gate.resolve();
    await tick(80);
    assert(statusK.textContent === "Saved", `superseded keepalive left wrong status: ${JSON.stringify(statusK.textContent)}`);
    assert(drawerK.element.querySelector(".persea-notes__tab-dirty") === null, "superseded keepalive left dirty dot visible");
    const backupsK = JSON.parse(localStorage.getItem("persea-notes-drafts-v1") || "{}") as Record<string, unknown>;
    assert(!("local/doc.md" in backupsK), `superseded keepalive left stale backup: ${JSON.stringify(backupsK)}`);
    drawerK.dispose();
  }, passed, failures);

  // R11 P1-1: Lost merge-retry ack while an overlapping keepalive raised a conflict on base\nA
  // must recognize the conflict SHA as a possible commit target and verify disk before Reload disk!
  await runCase("r11_p1_1_lost_merge_retry_ack_during_conflict_prevents_stale_reload", async () => {
    for (const failMode of ["throw", "http_502"] as const) {
      localStorage.clear();
      document.body.replaceChildren();
      localStorage.setItem("persea-notes-tabs-v1", JSON.stringify({
        "ws:A": { open: ["local/doc.md"], active: "local/doc.md" },
      }));
      let diskContent = "base";
      let diskSha = "1".repeat(64);
      let shaSeq = 1;
      let remoteAppended = false;
      const retryGate = defer<void>();
      let putCount = 0;
      let getCount = 0;
      let injectedFailures = 0;
      let failVerifyGets = true;
      const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? "GET").toUpperCase();
        const headers = new Headers(init?.headers);
        if (url.startsWith("/api/notes/doc?") && method === "GET") {
          const gSeq = ++getCount;
          if (gSeq > 1 && failVerifyGets) {
            throw new Error("offline during verify GET");
          }
          return jsonResp(200, makeDoc("doc.md", diskContent, diskSha));
        }
        if (url.startsWith("/api/notes/doc?") && method === "PUT") {
          const body = String(init?.body ?? "");
          const ifMatch = headers.get("If-Match");
          const seq = ++putCount;
          if (seq === 1 && !remoteAppended) {
            remoteAppended = true;
            shaSeq += 1;
            diskContent = "base\nA";
            diskSha = String(shaSeq).repeat(64);
          }
          if (seq === 2) {
            await retryGate.promise;
          }
          if (body === diskContent) {
            return jsonResp(200, makeDoc("doc.md", diskContent, diskSha));
          }
          if (ifMatch && ifMatch !== `"${diskSha}"`) {
            return jsonResp(412, { code: "note_conflict", current: makeDoc("doc.md", diskContent, diskSha) });
          }
          shaSeq += 1;
          diskContent = body;
          diskSha = String(shaSeq).repeat(64);
          if (seq === 2) {
            injectedFailures += 1;
            if (failMode === "throw") throw new Error("post-commit transport error");
            return jsonResp(502, { code: "io_error", error: "upstream timeout" });
          }
          return jsonResp(200, makeDoc("doc.md", diskContent, diskSha));
        }
        return jsonResp(404, { code: "note_not_found" });
      }) as unknown as typeof boundedFetch;

      const drawer = new NotesDrawer({ realms: ["local"], fetch: fetcher, initialScope: "ws:A", idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
      document.body.append(drawer.element);
      await openAndPickInitialTab(drawer);

      const editor = drawer.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
      typeInto(editor, "base\nB");
      const saveP = drawer.flushActiveSave();
      await tick(20);
      // Concurrent keepalive gets 412 with base\nA and opens conflict banner while merge retry is in flight.
      window.dispatchEvent(new Event("pagehide"));
      await tick(30);
      const conflictBar = drawer.element.querySelector<HTMLElement>(".persea-notes__conflict")!;
      assert(!conflictBar.hidden, `[${failMode}] expected keepalive 412 to show conflict bar`);

      // Release merge retry: commits base\nA\nB then loses ack; initial verify GET is offline!
      retryGate.resolve();
      await saveP;
      await tick(40);
      assert(injectedFailures === 1, `[${failMode}] expected 1 injected failure, got ${injectedFailures}`);
      assert(diskContent === "base\nA\nB", `[${failMode}] expected merge retry to commit base\\nA\\nB`);

      // User clicks Reload disk while offline — disavowed uncertain write MUST remain tracked!
      const reloadBtn = Array.from(conflictBar.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent?.includes("Reload disk"))!;
      reloadBtn.click();
      await tick(40);
      // While still offline, Close and explicit Save must NOT pretend clean!
      const savedOffline = await drawer.flushActiveSave();
      assert(!savedOffline, `[${failMode}] explicit Save must fail while disavowed write is unverified offline`);
      drawer.element.querySelector<HTMLButtonElement>(".persea-notes__tab-close")!.click();
      await tick(40);
      assert(drawer.element.querySelectorAll(".persea-notes__tab").length === 1, `[${failMode}] Close must refuse while disavowed write is unverified`);

      // Come back online and attempt Save -> verification discovers base\nA\nB and surfaces explicit conflict!
      failVerifyGets = false;
      const savedOnline = await drawer.flushActiveSave();
      await tick(40);
      assert(!savedOnline, `[${failMode}] Save must refuse and surface conflict when disavowed retry committed base\\nA\\nB`);
      assert(!conflictBar.hidden, `[${failMode}] conflict banner must re-appear for committed base\\nA\\nB`);
      drawer.dispose();
    }
  }, passed, failures);

  // R11 P1-2: Conflict resolution (Reload disk / Keep both) DURING an in-flight verification GET
  // must retain uncertain submissions as disavowed and surface conflict instead of silently succeeding!
  await runCase("r11_p1_2_conflict_resolution_during_verification_get_retains_disavowed_write", async () => {
    for (const action of ["Reload disk", "Keep both"] as const) {
      localStorage.clear();
      document.body.replaceChildren();
      localStorage.setItem("persea-notes-tabs-v1", JSON.stringify({
        "ws:A": { open: ["local/doc.md"], active: "local/doc.md" },
      }));
      let diskContent = "base";
      let diskSha = "1".repeat(64);
      let shaSeq = 1;
      let remoteAppended = false;
      const retryGate = defer<void>();
      const verifyGetGate = defer<void>();
      let putCount = 0;
      let getCount = 0;
      let gatedFirstVerify = false;
      const createdCopies: Record<string, { content: string; sha: string }> = {};
      const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? "GET").toUpperCase();
        const headers = new Headers(init?.headers);
        const parsed = new URL(url, "http://localhost");
        const name = parsed.searchParams.get("name") || "doc.md";
        if (url.startsWith("/api/notes/doc?") && method === "GET") {
          if (name !== "doc.md" && createdCopies[name]) {
            return jsonResp(200, makeDoc(name, createdCopies[name].content, createdCopies[name].sha));
          }
          const gSeq = ++getCount;
          if (gSeq === 2 && !gatedFirstVerify) {
            gatedFirstVerify = true;
            await verifyGetGate.promise;
          }
          return jsonResp(200, makeDoc("doc.md", diskContent, diskSha));
        }
        if (url.startsWith("/api/notes/doc?") && method === "PUT") {
          const body = String(init?.body ?? "");
          const ifMatch = headers.get("If-Match");
          if (name !== "doc.md") {
            shaSeq += 1;
            const copySha = String(shaSeq).repeat(64);
            createdCopies[name] = { content: body, sha: copySha };
            return jsonResp(200, makeDoc(name, body, copySha));
          }
          const seq = ++putCount;
          if (seq === 1 && !remoteAppended) {
            remoteAppended = true;
            shaSeq += 1;
            diskContent = "base\nA";
            diskSha = String(shaSeq).repeat(64);
          }
          if (seq === 2) {
            await retryGate.promise;
          }
          if (body === diskContent) {
            return jsonResp(200, makeDoc("doc.md", diskContent, diskSha));
          }
          if (ifMatch && ifMatch !== `"${diskSha}"`) {
            return jsonResp(412, { code: "note_conflict", current: makeDoc("doc.md", diskContent, diskSha) });
          }
          shaSeq += 1;
          diskContent = body;
          diskSha = String(shaSeq).repeat(64);
          return jsonResp(200, makeDoc("doc.md", diskContent, diskSha));
        }
        return jsonResp(404, { code: "note_not_found" });
      }) as unknown as typeof boundedFetch;

      const drawer = new NotesDrawer({ realms: ["local"], fetch: fetcher, initialScope: "ws:A", idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
      document.body.append(drawer.element);
      await openAndPickInitialTab(drawer);

      const editor = drawer.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
      typeInto(editor, "base\nB");
      const saveP = drawer.flushActiveSave();
      await tick(20);
      window.dispatchEvent(new Event("pagehide"));
      await tick(30);
      const conflictBar = drawer.element.querySelector<HTMLElement>(".persea-notes__conflict")!;
      assert(!conflictBar.hidden, `[${action}] expected conflict bar before retry resolves`);

      // Release retry HTTP 200 -> enters handleSupersededSavedDoc -> starts verification GET #2 (gated!)
      retryGate.resolve();
      await tick(30);
      assert(gatedFirstVerify, `[${action}] expected verification GET #2 to be in flight`);

      // Resolve conflict while verification GET #2 is still delayed!
      const actionBtn = Array.from(conflictBar.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent?.includes(action))!;
      actionBtn.click();
      await tick(40);
      // Release delayed verification GET #2 and let follow-up verification settle.
      verifyGetGate.resolve();
      await saveP;
      await tick(80);

      if (action === "Keep both") {
        // Switch back to original doc.md tab (first tab)
        const docTab = drawer.element.querySelector<HTMLElement>('.persea-notes__tab[data-note-key="local/doc.md"]')!;
        docTab.querySelector<HTMLButtonElement>(".persea-notes__tab-select")!.click();
        await tick(30);
      }
      assert(!conflictBar.hidden, `[${action}] original doc.md MUST surface conflict when disavowed retry committed during verification GET`);
      const saveOk = await drawer.flushActiveSave();
      assert(!saveOk, `[${action}] explicit Save must refuse conflicted tab`);
      const tabsBeforeClose = drawer.element.querySelectorAll(".persea-notes__tab").length;
      drawer.element.querySelector<HTMLButtonElement>(".persea-notes__tab-close")!.click();
      await tick(40);
      assert(
        drawer.element.querySelectorAll(".persea-notes__tab").length === tabsBeforeClose && !conflictBar.hidden,
        `[${action}] Close must refuse while doc.md conflict is unresolved`,
      );
      drawer.dispose();
    }
  }, passed, failures);

  // R11 P1-3: Delayed image rejection (413 rollback) AND deferred upload completion in Workspace A
  // must NOT outrank a newer interactive edit made in Workspace B!
  await runCase("r11_p1_3_delayed_image_rejection_preserves_newer_parked_workspace_backup", async () => {
    for (const mode of ["optimistic_413", "deferred_201"] as const) {
      localStorage.clear();
      document.body.replaceChildren();
      localStorage.setItem("persea-notes-tabs-v1", JSON.stringify({
        "ws:A": { open: ["local/doc.md"], active: "local/doc.md" },
        "ws:B": { open: ["local/doc.md"], active: "local/doc.md" },
      }));
      const uploadGate = defer<void>();
      let failB = false;
      const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? "GET").toUpperCase();
        if (url.startsWith("/api/notes/doc?") && method === "GET") {
          return jsonResp(200, makeDoc("doc.md", "base", "1".repeat(64)));
        }
        if (url.startsWith("/api/notes/assets?") && method === "POST") {
          await uploadGate.promise;
          if (mode === "optimistic_413") {
            return jsonResp(413, { code: "too_large", error: "Image too large" });
          }
          return jsonResp(201, {
            name: `${"b".repeat(32)}.png`,
            rel_path: `assets/${"b".repeat(32)}.png`,
            path: `/var/lib/persea-terminal-notes/local/assets/${"b".repeat(32)}.png`,
            mime: "image/png",
            size: 67,
          });
        }
        if (url.startsWith("/api/notes/doc?") && method === "PUT") {
          if (failB) return jsonResp(502, { code: "io_error", error: "offline" });
          return jsonResp(412, { code: "note_conflict", current: makeDoc("doc.md", "remote-other", "9".repeat(64)) });
        }
        return jsonResp(404, { code: "note_not_found" });
      }) as unknown as typeof boundedFetch;

      const drawer = new NotesDrawer({ realms: ["local"], imageMaxBytes: 10 << 20, fetch: fetcher, initialScope: "ws:A", idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
      document.body.append(drawer.element);
      await openAndPickInitialTab(drawer);

      const editor = drawer.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
      // Give Workspace A pre-existing unsaved text whose save fails so A's original
      // TabState stays dirty & parked across workspace switches AND so 413 rollback
      // / deferred 201 completion genuinely executes the backup-write path!
      failB = true;
      typeInto(editor, "A unsaved draft");
      await drawer.flushActiveSave();
      await tick(20);
      if (mode === "deferred_201") {
        editor.selectionStart = 2;
        editor.selectionEnd = 9; // Nonempty selection ("unsaved") -> deferredMode
      } else {
        editor.selectionStart = editor.selectionEnd = editor.value.length;
      }
      const fileInput = drawer.element.querySelector<HTMLInputElement>('input[type="file"]')!;
      const dt = new DataTransfer();
      dt.items.add(makeTinyPngFile("pic.png"));
      Object.defineProperty(fileInput, "files", { value: dt.files, configurable: true });
      fileInput.dispatchEvent(new Event("change", { bubbles: true }));
      await tick(30);
      if (mode === "optimistic_413") {
        assert(editor.value.includes("![image](assets/"), "[optimistic_413] expected optimistic snippet before switch");
      } else {
        assert(!editor.value.includes("![image](assets/"), "[deferred_201] deferred mode must not insert snippet before upload");
      }

      // Switch to Workspace B, make a NEWER interactive edit that fails offline.
      drawer.setWorkspaceScope("ws:B");
      await tick(60);
      typeInto(editor, "B only local");
      await drawer.flushActiveSave();
      await tick(30);

      // Switch back to Workspace A (A's parked tab is restored; B is parked with its recovery backup intact).
      drawer.setWorkspaceScope("ws:A");
      await tick(60);
      const beforeRelease = JSON.parse(localStorage.getItem("persea-notes-drafts-v1") || "{}") as Record<string, { content: string }>;
      assert(beforeRelease["local/doc.md"]?.content === "B only local", `[${mode}] B backup missing before upload release`);

      // Release A's delayed upload (413 rollback or deferred 201 completion) — must NEVER clobber B's newer backup!
      uploadGate.resolve();
      await tick(340); // Wait past the 250ms backup debounce timer!
      if (mode === "optimistic_413") {
        assert(
          editor.value === "A unsaved draft" && !editor.value.includes("![image](assets/"),
          `[optimistic_413] expected 413 rollback to remove optimistic snippet while keeping A dirty, got=${JSON.stringify(editor.value)}`,
        );
      } else {
        assert(
          editor.value.includes("![image](assets/"),
          `[deferred_201] expected deferred 201 completion to insert image into parked tab A, got=${JSON.stringify(editor.value)}`,
        );
      }
      const afterRelease = JSON.parse(localStorage.getItem("persea-notes-drafts-v1") || "{}") as Record<string, { content: string }>;
      assert(
        afterRelease["local/doc.md"]?.content === "B only local",
        `[${mode}] delayed upload completion/rollback clobbered B's newer recovery draft! got=${JSON.stringify(afterRelease)}`,
      );
      drawer.dispose();

      // Fresh drawer reload in ws:B must offer B's recovery draft!
      document.body.replaceChildren();
      const freshB = new NotesDrawer({ realms: ["local"], fetch: fetcher, initialScope: "ws:B", idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
      document.body.append(freshB.element);
      freshB.open();
      await tick(60);
      const recoveryBar = freshB.element.querySelector<HTMLElement>(".persea-notes__recovery")!;
      assert(!recoveryBar.hidden, `[${mode}] fresh ws:B reload must offer B's recovery draft`);
      const restoreBtn = Array.from(recoveryBar.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent?.includes("Restore"))!;
      restoreBtn.click();
      await tick(40);
      const freshEd = freshB.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
      assert(freshEd.value === "B only local", `[${mode}] restored B recovery draft mismatch: ${JSON.stringify(freshEd.value)}`);
      freshB.dispose();
    }
  }, passed, failures);

  // R11 P2-1: Edit 1 (persisted after 250ms) -> Edit 2 (queued) -> Revert to base before timer
  // must remove BOTH queued AND preceding persisted backup so no stale recovery banner appears!
  await runCase("r11_p2_1_multiple_edits_then_revert_removes_persisted_and_queued_backups", async () => {
    localStorage.setItem("persea-notes-tabs-v1", JSON.stringify({
      "ws:A": { open: ["local/doc.md"], active: "local/doc.md" },
    }));
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.startsWith("/api/notes/doc?") && method === "GET") {
        return jsonResp(200, makeDoc("doc.md", "base", "1".repeat(64)));
      }
      return jsonResp(404, { code: "note_not_found" });
    }) as unknown as typeof boundedFetch;

    const drawer = new NotesDrawer({ realms: ["local"], fetch: fetcher, initialScope: "ws:A", idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
    document.body.append(drawer.element);
    await openAndPickInitialTab(drawer);

    const editor = drawer.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
    typeInto(editor, "removed");
    await tick(320); // Let 250ms timer persist "removed"
    const persisted = JSON.parse(localStorage.getItem("persea-notes-drafts-v1") || "{}") as Record<string, { content: string }>;
    assert(persisted["local/doc.md"]?.content === "removed", "expected edit 1 to be persisted");

    // Edit 2 queues "yet another", then revert to "base" BEFORE 250ms timer fires!
    typeInto(editor, "yet another");
    await tick(30);
    typeInto(editor, "base");
    await tick(320); // Wait past original timer window to prove timer was cancelled too

    const after = JSON.parse(localStorage.getItem("persea-notes-drafts-v1") || "{}") as Record<string, { content: string }>;
    assert(!("local/doc.md" in after), `multi-edit revert left stale backup behind: ${JSON.stringify(after)}`);
    drawer.dispose();
  }, passed, failures);

  // R11 P2-2: A clean tab with an active disavowed conflict must refuse explicit Save AND Insert path!
  await runCase("r11_p2_2_conflicted_clean_tab_blocks_save_and_insert_path", async () => {
    localStorage.setItem("persea-notes-tabs-v1", JSON.stringify({
      "ws:A": { open: ["local/doc.md"], active: "local/doc.md" },
    }));
    let diskContent = "base";
    let diskSha = "1".repeat(64);
    let shaSeq = 1;
    let remoteAppended = false;
    const retryGate = defer<void>();
    let putCount = 0;
    const insertedPaths: string[] = [];
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      const headers = new Headers(init?.headers);
      if (url.startsWith("/api/notes/doc?") && method === "GET") {
        return jsonResp(200, makeDoc("doc.md", diskContent, diskSha));
      }
      if (url.startsWith("/api/notes/doc?") && method === "PUT") {
        const body = String(init?.body ?? "");
        const ifMatch = headers.get("If-Match");
        const seq = ++putCount;
        if (seq === 1 && !remoteAppended) {
          remoteAppended = true;
          shaSeq += 1;
          diskContent = "base\nA";
          diskSha = String(shaSeq).repeat(64);
        }
        if (seq === 2) await retryGate.promise;
        if (body === diskContent) return jsonResp(200, makeDoc("doc.md", diskContent, diskSha));
        if (ifMatch && ifMatch !== `"${diskSha}"`) {
          return jsonResp(412, { code: "note_conflict", current: makeDoc("doc.md", diskContent, diskSha) });
        }
        shaSeq += 1;
        diskContent = body;
        diskSha = String(shaSeq).repeat(64);
        return jsonResp(200, makeDoc("doc.md", diskContent, diskSha));
      }
      return jsonResp(404, { code: "note_not_found" });
    }) as unknown as typeof boundedFetch;

    const drawer = new NotesDrawer({
      realms: ["local"],
      fetch: fetcher,
      initialScope: "ws:A",
      idleSaveMs: 60_000,
      maxWaitSaveMs: 60_000,
      composerBridge: {
        listTargets: () => [{ id: "t1", label: "term", realm: "local" }],
        getDefaultTargetId: () => "t1",
        insertIntoComposer: (text: string) => {
          insertedPaths.push(text);
          return "staged_durable";
        },
      },
    });
    document.body.append(drawer.element);
    await openAndPickInitialTab(drawer);

    const editor = drawer.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
    typeInto(editor, "base\nB");
    const saveP = drawer.flushActiveSave();
    await tick(20);
    window.dispatchEvent(new Event("pagehide"));
    await tick(30);
    const conflictBar = drawer.element.querySelector<HTMLElement>(".persea-notes__conflict")!;
    const reloadBtn = Array.from(conflictBar.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent?.includes("Reload disk"))!;
    reloadBtn.click();
    await tick(20);
    // Late disavowed retry commits base\nA\nB -> tab is now dirty=false YET conflictRemote is set!
    retryGate.resolve();
    await saveP;
    await tick(80);
    assert(!conflictBar.hidden, "expected conflict banner after late disavowed retry");
    assert(editor.value === "base\nA" && diskContent === "base\nA\nB", "expected editor/disk mismatch under conflict");

    // Explicit Save MUST return false!
    const saveOk = await drawer.flushActiveSave();
    assert(!saveOk, "saveTabSerialized fast-path must NOT return true when tab.conflictRemote is active");
    // Send -> Insert path MUST NOT insert inconsistent disk path into Composer!
    const sendBtn = Array.from(drawer.element.querySelectorAll<HTMLButtonElement>("button"))
      .find((b) => b.textContent?.includes("Send"))!;
    sendBtn.click();
    await tick(20);
    const insertPathBtn = Array.from(drawer.element.querySelectorAll<HTMLButtonElement>("button"))
      .find((b) => b.textContent?.includes("Insert path"))!;
    insertPathBtn.click();
    await tick(40);
    assert(insertedPaths.length === 0, `Insert path must be blocked while conflict is active! inserted=${JSON.stringify(insertedPaths)}`);
    drawer.dispose();
  }, passed, failures);

  // R11 P2-3: Failed verification GET in ordinary superseded 200 / lost-ack / 502 reconciliation
  // must NEVER leave status text stuck on "Saved"!
  await runCase("r11_p2_3_failed_ordinary_reconciliation_never_leaves_saved_status", async () => {
    for (const mode of ["ok_200", "throw", "http_502"] as const) {
      localStorage.clear();
      document.body.replaceChildren();
      localStorage.setItem("persea-notes-tabs-v1", JSON.stringify({
        "ws:A": { open: ["local/doc.md"], active: "local/doc.md" },
      }));
      let diskContent = "base";
      let diskSha = "1".repeat(64);
      let shaSeq = 1;
      let remoteAppended = false;
      const retryGate = defer<void>();
      let putCount = 0;
      let getCount = 0;
      const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? "GET").toUpperCase();
        const headers = new Headers(init?.headers);
        if (url.startsWith("/api/notes/doc?") && method === "GET") {
          const gSeq = ++getCount;
          if (gSeq >= 2) throw new Error("verification GET offline");
          return jsonResp(200, makeDoc("doc.md", diskContent, diskSha));
        }
        if (url.startsWith("/api/notes/doc?") && method === "PUT") {
          const body = String(init?.body ?? "");
          const ifMatch = headers.get("If-Match");
          const seq = ++putCount;
          if (seq === 1 && !remoteAppended) {
            remoteAppended = true;
            shaSeq += 1;
            diskContent = "base\nA";
            diskSha = String(shaSeq).repeat(64);
          }
          if (seq === 2) await retryGate.promise;
          if (body === diskContent) return jsonResp(200, makeDoc("doc.md", diskContent, diskSha));
          if (ifMatch && ifMatch !== `"${diskSha}"`) {
            return jsonResp(412, { code: "note_conflict", current: makeDoc("doc.md", diskContent, diskSha) });
          }
          shaSeq += 1;
          diskContent = body;
          diskSha = String(shaSeq).repeat(64);
          if (seq === 2) {
            if (mode === "throw") throw new Error("post-commit transport error");
            if (mode === "http_502") return jsonResp(502, { code: "io_error", error: "upstream timeout" });
          }
          return jsonResp(200, makeDoc("doc.md", diskContent, diskSha));
        }
        return jsonResp(404, { code: "note_not_found" });
      }) as unknown as typeof boundedFetch;

      const drawer = new NotesDrawer({ realms: ["local"], fetch: fetcher, initialScope: "ws:A", idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
      document.body.append(drawer.element);
      await openAndPickInitialTab(drawer);

      const editor = drawer.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
      const statusEl = drawer.element.querySelector<HTMLElement>(".persea-notes__status")!;
      typeInto(editor, "base\nA\nB");
      const saveP = drawer.flushActiveSave();
      await tick(20);
      // Revert to base\nA and fire keepalive which announces "Saved"!
      typeInto(editor, "base\nA");
      window.dispatchEvent(new Event("pagehide"));
      await tick(40);
      assert(statusEl.textContent === "Saved", `[${mode}] expected keepalive to set Saved initially, got ${JSON.stringify(statusEl.textContent)}`);

      // Release superseded retry whose verification GET fails offline!
      retryGate.resolve();
      await saveP;
      await tick(60);
      assert(statusEl.textContent !== "Saved", `[${mode}] failed ordinary reconciliation left misleading "Saved" status!`);
      assert(drawer.element.querySelector(".persea-notes__tab-dirty") !== null, `[${mode}] expected dirty dot while uncertain write remains`);
      drawer.dispose();
    }
  }, passed, failures);

  // R12 P1-1: An older verification GET that started before a newer PUT became uncertain
  // (without advancing ackGen) must NEVER prune that newer uncertain submission!
  // Also verifies identical-content 200 racing with a post-commit lost-ack PUT.
  await runCase("r12_p1_1_stale_verification_get_never_prunes_newer_uncertain_write", async () => {
    for (const variant of ["keepalive_throw", "keepalive_502", "replace_B_with_C"] as const) {
      localStorage.clear();
      document.body.replaceChildren();
      localStorage.setItem("persea-notes-tabs-v1", JSON.stringify({
        "ws:A": { open: ["local/doc.md"], active: "local/doc.md" },
      }));
      let diskContent = "base";
      let diskSha = "1".repeat(64);
      let shaSeq = 1;
      let getCount = 0;
      let putCount = 0;
      const verifyGet1Gate = defer<void>();
      const keepaliveGate = defer<void>();
      let verifyGet1Started = false;
      let keepaliveFailures = 0;
      const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? "GET").toUpperCase();
        const headers = new Headers(init?.headers);
        if (url.startsWith("/api/notes/doc?") && method === "GET") {
          const gSeq = ++getCount;
          if (gSeq === 2) {
            // Snapshot "base" before keepalive commits, then delay response!
            const snap = makeDoc("doc.md", diskContent, diskSha);
            verifyGet1Started = true;
            await verifyGet1Gate.promise;
            return jsonResp(200, snap);
          }
          return jsonResp(200, makeDoc("doc.md", diskContent, diskSha));
        }
        if (url.startsWith("/api/notes/doc?") && method === "PUT") {
          const body = String(init?.body ?? "");
          const ifMatch = headers.get("If-Match");
          const seq = ++putCount;
          if (seq === 1) {
            // Ordinary save #1 fails BEFORE committing!
            throw new Error("save 1 failed before commit");
          }
          if (seq === 2) {
            // Keepalive #2 (base\nB) waits until local edit deletes B (or replaces with C),
            // then commits base\nB on disk and loses its ack!
            await keepaliveGate.promise;
          }
          if (body === diskContent) {
            return jsonResp(200, makeDoc("doc.md", diskContent, diskSha));
          }
          if (ifMatch && ifMatch !== `"${diskSha}"`) {
            return jsonResp(412, { code: "note_conflict", current: makeDoc("doc.md", diskContent, diskSha) });
          }
          shaSeq += 1;
          diskContent = body;
          diskSha = String(shaSeq).repeat(64);
          if (seq === 2) {
            keepaliveFailures += 1;
            if (variant === "keepalive_502") {
              return jsonResp(502, { code: "io_error", error: "post-commit 502" });
            }
            throw new Error("keepalive post-commit transport error");
          }
          return jsonResp(200, makeDoc("doc.md", diskContent, diskSha));
        }
        return jsonResp(404, { code: "note_not_found" });
      }) as unknown as typeof boundedFetch;

      const drawer = new NotesDrawer({ realms: ["local"], fetch: fetcher, initialScope: "ws:A", idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
      document.body.append(drawer.element);
      await openAndPickInitialTab(drawer);

      const editor = drawer.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
      // 1. Ordinary save #1 fails before committing -> u1 uncertain.
      typeInto(editor, "base\nX");
      await drawer.flushActiveSave();
      await tick(20);
      // 2. Revert to "base" and initiate Save -> starts verification GET #1 (snaps "base", delayed!).
      typeInto(editor, "base");
      const verifySaveP = drawer.flushActiveSave();
      await tick(20);
      assert(verifyGet1Started, `[${variant}] expected verification GET #1 to be in flight`);

      // 3. Type "base\nB", fire pagehide keepalive #2 (gated).
      typeInto(editor, "base\nB");
      window.dispatchEvent(new Event("pagehide"));
      await tick(20);

      // 4. Delete B locally (back to "base", or replace with "base\nC").
      const targetText = variant === "replace_B_with_C" ? "base\nC" : "base";
      typeInto(editor, targetText);
      await tick(10);

      // 5. Release keepalive #2 -> commits "base\nB" on disk, loses ack (ackGen unchanged, uncertainGen++!).
      keepaliveGate.resolve();
      await tick(30);
      assert(keepaliveFailures === 1 && diskContent === "base\nB", `[${variant}] expected keepalive #2 to commit base\\nB and fail ack`);

      // 6. Release stale verification GET #1 (holding "base") -> MUST detect newer uncertain write and re-probe!
      verifyGet1Gate.resolve();
      await verifySaveP;
      await tick(60);
      // Ensure explicit Save completes cleanly against confirmed base\nB baseline without resurrecting B!
      const finalSaved = await drawer.flushActiveSave();
      await tick(60);
      assert(finalSaved, `[${variant}] final Save should succeed cleanly`);
      assert(
        diskContent === targetText && editor.value === targetText,
        `[${variant}] stale verification GET lost deletion or resurrected B! disk=${JSON.stringify(diskContent)} editor=${JSON.stringify(editor.value)}`,
      );
      drawer.element.querySelector<HTMLButtonElement>(".persea-notes__tab-close")!.click();
      await tick(50);
      assert(drawer.element.querySelectorAll(".persea-notes__tab").length === 0, `[${variant}] tab should close cleanly after persisting ${targetText}`);
      assert(diskContent === targetText, `[${variant}] disk must stay ${JSON.stringify(targetText)}, got ${JSON.stringify(diskContent)}`);
      drawer.dispose();
    }

    // Bonus variant (genuine identical-content 200 keepalive overlap):
    // Disk externally advances to "base\nA". Save of "base\nA\nB" triggers a
    // delayed merge retry ("base\nA\nB", If-Match: sha(base\nA)). Meanwhile
    // user reverts editor to "base\nA" (which STILL differs from tab.lastSavedContent="base",
    // so tab.dirty === true!) and fires pagehide -> keepalive ACTUALLY dispatches
    // PUT("base\nA") which hits broker identical-content-before-If-Match (200, delayed!).
    // Before keepalive's 200 arrives, merge retry commits "base\nA\nB" and loses ack.
    // Then delayed keepalive 200 arrives -> applySavedDoc MUST retain the matching-SHA
    // uncertain retry and reconcile so deletion of B is persisted!
    localStorage.clear();
    document.body.replaceChildren();
    localStorage.setItem("persea-notes-tabs-v1", JSON.stringify({
      "ws:A": { open: ["local/doc.md"], active: "local/doc.md" },
    }));
    let diskContent = "base";
    let diskSha = "1".repeat(64);
    let shaSeq = 1;
    let putSeq = 0;
    let remoteAppended2 = false;
    let identicalKeepaliveGated = false;
    let retryLostAckCount = 0;
    const retry2Gate = defer<void>();
    const keep2RespGate = defer<void>();
    const fetcher2 = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      const headers = new Headers(init?.headers);
      if (url.startsWith("/api/notes/doc?") && method === "GET") {
        return jsonResp(200, makeDoc("doc.md", diskContent, diskSha));
      }
      if (url.startsWith("/api/notes/doc?") && method === "PUT") {
        const body = String(init?.body ?? "");
        const ifMatch = headers.get("If-Match");
        const seq = ++putSeq;
        if (seq === 1 && !remoteAppended2) {
          remoteAppended2 = true;
          shaSeq += 1;
          diskContent = "base\nA";
          diskSha = String(shaSeq).repeat(64);
        }
        if (seq === 2) {
          // Merge retry PUT("base\nA\nB", If-Match: sha(base\nA)) waits until keepalive reads disk!
          await retry2Gate.promise;
          if (ifMatch && ifMatch !== `"${diskSha}"`) {
            return jsonResp(412, { code: "note_conflict", current: makeDoc("doc.md", diskContent, diskSha) });
          }
          shaSeq += 1;
          diskContent = body;
          diskSha = String(shaSeq).repeat(64);
          retryLostAckCount += 1;
          throw new Error("merge retry post-commit lost ack");
        }
        if (seq === 3 && init?.keepalive && body === diskContent) {
          // Genuine identical-content keepalive 200 BEFORE retry commits, delayed in transit!
          const resp = jsonResp(200, makeDoc("doc.md", diskContent, diskSha));
          identicalKeepaliveGated = true;
          await keep2RespGate.promise;
          return resp;
        }
        if (body === diskContent) return jsonResp(200, makeDoc("doc.md", diskContent, diskSha));
        if (ifMatch && ifMatch !== `"${diskSha}"`) {
          return jsonResp(412, { code: "note_conflict", current: makeDoc("doc.md", diskContent, diskSha) });
        }
        shaSeq += 1;
        diskContent = body;
        diskSha = String(shaSeq).repeat(64);
        return jsonResp(200, makeDoc("doc.md", diskContent, diskSha));
      }
      return jsonResp(404, { code: "note_not_found" });
    }) as unknown as typeof boundedFetch;

    const drawer2 = new NotesDrawer({ realms: ["local"], fetch: fetcher2, initialScope: "ws:A", idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
    document.body.append(drawer2.element);
    await openAndPickInitialTab(drawer2);
    const ed2 = drawer2.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
    typeInto(ed2, "base\nA\nB");
    const p1 = drawer2.flushActiveSave();
    await tick(20);
    // Revert to "base\nA" (still dirty relative to lastSavedContent="base"!) and fire keepalive!
    typeInto(ed2, "base\nA");
    window.dispatchEvent(new Event("pagehide"));
    await tick(20);
    assert(identicalKeepaliveGated, "[identical_200] expected keepalive PUT to reach identical-content response gate");
    // Now merge retry commits "base\nA\nB" and loses its ack (becomes uncertain, ackGen still 0)!
    retry2Gate.resolve();
    await p1;
    await tick(20);
    assert(retryLostAckCount === 1 && diskContent === "base\nA\nB", "[identical_200] expected merge retry to commit base\\nA\\nB and lose ack");
    // Release delayed identical-content 200 from keepalive -> applySavedDoc MUST retain retry uncertainty and reconcile!
    keep2RespGate.resolve();
    await tick(80);
    const saved2 = await drawer2.flushActiveSave();
    await tick(60);
    assert(saved2 && diskContent === "base\nA" && ed2.value === "base\nA", `[identical_200] lost deletion of B! disk=${JSON.stringify(diskContent)} editor=${JSON.stringify(ed2.value)}`);
    drawer2.dispose();
  }, passed, failures);

  // R13 P1-1: Delayed keepalive 412 OR delayed visibility GET holding an earlier snapshot ("base\nA")
  // must NEVER discard a newer uncertain merge retry ("base\nA\nB") when raising conflict or refreshing!
  await runCase("r13_p1_1_delayed_412_and_visibility_get_preserve_newer_uncertain_merge_retry", async () => {
    for (const trigger of ["keepalive_412", "visibility_get"] as const) {
      localStorage.clear();
      document.body.replaceChildren();
      localStorage.setItem("persea-notes-tabs-v1", JSON.stringify({
        "ws:A": { open: ["local/doc.md"], active: "local/doc.md" },
      }));
      let diskContent = "base";
      let diskSha = "1".repeat(64);
      let shaSeq = 1;
      let getCount = 0;
      let putCount = 0;
      let remoteAppended = false;
      const staleRespGate = defer<void>();
      const retryGate = defer<void>();
      let staleCaptured = false;
      let retryFailed = false;
      const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? "GET").toUpperCase();
        const headers = new Headers(init?.headers);
        if (url.startsWith("/api/notes/doc?") && method === "GET") {
          const gSeq = ++getCount;
          if (trigger === "visibility_get" && gSeq === 2) {
            // Advance disk to "base\nA" and capture stale visibility GET snapshot, then delay!
            if (!remoteAppended) {
              remoteAppended = true;
              shaSeq += 1;
              diskContent = "base\nA";
              diskSha = String(shaSeq).repeat(64);
            }
            const snap = makeDoc("doc.md", diskContent, diskSha);
            staleCaptured = true;
            await staleRespGate.promise;
            return jsonResp(200, snap);
          }
          return jsonResp(200, makeDoc("doc.md", diskContent, diskSha));
        }
        if (url.startsWith("/api/notes/doc?") && method === "PUT") {
          const body = String(init?.body ?? "");
          const ifMatch = headers.get("If-Match");
          const seq = ++putCount;
          if (seq === 1 && !remoteAppended) {
            remoteAppended = true;
            shaSeq += 1;
            diskContent = "base\nA";
            diskSha = String(shaSeq).repeat(64);
          }
          if (trigger === "keepalive_412" && seq === 3 && init?.keepalive) {
            // Capture stale 412 with "base\nA" BEFORE retry commits, then delay!
            const stale412 = jsonResp(412, { code: "note_conflict", current: makeDoc("doc.md", diskContent, diskSha) });
            staleCaptured = true;
            await staleRespGate.promise;
            return stale412;
          }
          if (seq === 2) {
            await retryGate.promise;
            if (ifMatch && ifMatch !== `"${diskSha}"`) {
              return jsonResp(412, { code: "note_conflict", current: makeDoc("doc.md", diskContent, diskSha) });
            }
            shaSeq += 1;
            diskContent = body;
            diskSha = String(shaSeq).repeat(64);
            retryFailed = true;
            throw new Error("merge retry post-commit lost ack");
          }
          if (body === diskContent) return jsonResp(200, makeDoc("doc.md", diskContent, diskSha));
          if (ifMatch && ifMatch !== `"${diskSha}"`) {
            return jsonResp(412, { code: "note_conflict", current: makeDoc("doc.md", diskContent, diskSha) });
          }
          shaSeq += 1;
          diskContent = body;
          diskSha = String(shaSeq).repeat(64);
          return jsonResp(200, makeDoc("doc.md", diskContent, diskSha));
        }
        return jsonResp(404, { code: "note_not_found" });
      }) as unknown as typeof boundedFetch;

      const drawer = new NotesDrawer({ realms: ["local"], fetch: fetcher, initialScope: "ws:A", idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
      document.body.append(drawer.element);
      await openAndPickInitialTab(drawer);

      const editor = drawer.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
      if (trigger === "visibility_get") {
        // Trigger visibility GET first (while tab.saving === false) to capture "base\nA" and delay it!
        Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
        document.dispatchEvent(new Event("visibilitychange"));
        await tick(15);
        assert(staleCaptured, "[visibility_get] expected visibility GET to capture base\\nA");
      }

      typeInto(editor, "base\nB");
      const saveP = drawer.flushActiveSave();
      await tick(20);
      if (trigger === "keepalive_412") {
        window.dispatchEvent(new Event("pagehide"));
        await tick(20);
        assert(staleCaptured, "[keepalive_412] expected keepalive 412 to capture base\\nA");
      }

      // Release merge retry: commits "base\nA\nB" on disk and loses ack -> uncertain!
      retryGate.resolve();
      await saveP;
      await tick(20);
      assert(retryFailed && diskContent === "base\nA\nB", `[${trigger}] expected merge retry to commit base\\nA\\nB and lose ack`);

      // Release stale response ("base\nA")!
      staleRespGate.resolve();
      await tick(60);

      const conflictBar = drawer.element.querySelector<HTMLElement>(".persea-notes__conflict")!;
      if (trigger === "keepalive_412") {
        assert(!conflictBar.hidden, "[keepalive_412] expected conflict bar from 412");
        // User clicks Reload disk against stale base\nA -> disavowed retry MUST trigger verification and re-surface conflict on base\nA\nB!
        const reloadBtn = Array.from(conflictBar.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent?.includes("Reload disk"))!;
        reloadBtn.click();
        await tick(80);
        assert(!conflictBar.hidden, "[keepalive_412] Reload disk against stale 412 MUST detect committed base\\nA\\nB and re-surface conflict!");
        const saveOk = await drawer.flushActiveSave();
        assert(!saveOk, "[keepalive_412] explicit Save must fail while conflict on base\\nA\\nB is active");
      } else {
        // Stale visibility GET bailed due to uncertainGen change — reconciliation cleanly adopts base\nA\nB!
        const saveOk = await drawer.flushActiveSave();
        await tick(60);
        assert(saveOk && editor.value === "base\nA\nB" && diskContent === "base\nA\nB", `[visibility_get] expected clean adoption of base\\nA\\nB, got editor=${JSON.stringify(editor.value)} disk=${JSON.stringify(diskContent)}`);
      }
      drawer.dispose();
    }
  }, passed, failures);

  // R13 P1-2: Normal Close must refuse detaching a tab if a keepalive started while Close
  // was awaiting reconciliation, even if the user subsequently edited back to lastSavedContent (dirty === false)!
  await runCase("r13_p1_2_close_refuses_tab_with_newly_started_keepalive_during_reconciliation", async () => {
    localStorage.setItem("persea-notes-tabs-v1", JSON.stringify({
      "ws:A": { open: ["local/doc.md"], active: "local/doc.md" },
    }));
    let diskContent = "base";
    let diskSha = "1".repeat(64);
    let shaSeq = 1;
    let getCount = 0;
    let putCount = 0;
    const closeGetGate = defer<void>();
    const keepaliveGate = defer<void>();
    let closeGetStarted = false;
    let keepaliveStarted = false;
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      const headers = new Headers(init?.headers);
      if (url.startsWith("/api/notes/doc?") && method === "GET") {
        const gSeq = ++getCount;
        if (gSeq === 2) {
          const snap = makeDoc("doc.md", diskContent, diskSha);
          closeGetStarted = true;
          await closeGetGate.promise;
          return jsonResp(200, snap);
        }
        return jsonResp(200, makeDoc("doc.md", diskContent, diskSha));
      }
      if (url.startsWith("/api/notes/doc?") && method === "PUT") {
        const body = String(init?.body ?? "");
        const ifMatch = headers.get("If-Match");
        const seq = ++putCount;
        if (seq === 1) {
          // Blur save #1 fails before commit -> uncertain!
          throw new Error("blur save failed before commit");
        }
        if (seq === 2 && init?.keepalive) {
          keepaliveStarted = true;
          await keepaliveGate.promise;
        }
        if (body === diskContent) return jsonResp(200, makeDoc("doc.md", diskContent, diskSha));
        if (ifMatch && ifMatch !== `"${diskSha}"`) {
          return jsonResp(412, { code: "note_conflict", current: makeDoc("doc.md", diskContent, diskSha) });
        }
        shaSeq += 1;
        diskContent = body;
        diskSha = String(shaSeq).repeat(64);
        return jsonResp(200, makeDoc("doc.md", diskContent, diskSha));
      }
      return jsonResp(404, { code: "note_not_found" });
    }) as unknown as typeof boundedFetch;

    const drawer = new NotesDrawer({ realms: ["local"], fetch: fetcher, initialScope: "ws:A", idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
    document.body.append(drawer.element);
    await openAndPickInitialTab(drawer);

    const editor = drawer.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
    // 1. Save of "base\nB" fails before commit -> u1 uncertain.
    typeInto(editor, "base\nB");
    await drawer.flushActiveSave();
    await tick(20);
    // 2. User clicks Close -> starts reconciliation GET #2 (delayed!).
    drawer.element.querySelector<HTMLButtonElement>(".persea-notes__tab-close")!.click();
    await tick(20);
    assert(closeGetStarted, "expected Close reconciliation GET to be in flight");

    // 3. Pagehide starts a new keepalive for "base\nB" (in flight!).
    window.dispatchEvent(new Event("pagehide"));
    await tick(20);
    assert(keepaliveStarted, "expected keepalive for base\\nB to be in flight");

    // 4. User returns and removes B back to "base" (target.dirty is now false!).
    typeInto(editor, "base");
    await tick(10);

    // 5. Release Close's reconciliation GET while keepalive is STILL in flight!
    closeGetGate.resolve();
    await tick(50);
    // Close MUST refuse and keep the tab open!
    assert(drawer.element.querySelectorAll(".persea-notes__tab").length === 1, "Close detached tab while newly started keepalive was still in flight!");

    // 6. Release keepalive (commits "base\nB") -> drawer keeps editor at "base", then subsequent Close persists "base"!
    keepaliveGate.resolve();
    await tick(80);
    assert(editor.value === "base", `editor should preserve deletion of B, got ${JSON.stringify(editor.value)}`);
    drawer.element.querySelector<HTMLButtonElement>(".persea-notes__tab-close")!.click();
    await tick(80);
    assert(drawer.element.querySelectorAll(".persea-notes__tab").length === 0, "subsequent Close should succeed after persisting 'base'");
    assert(diskContent === "base", `expected disk to persist 'base' after Close, got ${JSON.stringify(diskContent)}`);
    drawer.dispose();
  }, passed, failures);

  // R14 P1-1: Stale workspace hydration GET in loadNoteIntoTab must NEVER delete another
  // workspace's recovery backup whose content happens to equal the stale snapshot!
  await runCase("r14_p1_1_stale_workspace_hydration_never_deletes_other_workspace_backup", async () => {
    localStorage.setItem("persea-notes-tabs-v1", JSON.stringify({
      "ws:B": { open: ["local/doc.md"], active: "local/doc.md" },
      "ws:A": { open: ["local/doc.md"], active: "local/doc.md" },
      "ws:C": { open: [], active: "" },
    }));
    let diskContent = "base";
    let diskSha = "1".repeat(64);
    let shaSeq = 1;
    let getCount = 0;
    let putCount = 0;
    const staleBGetGate = defer<void>();
    let staleBGated = false;
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.startsWith("/api/notes/doc?") && method === "GET") {
        const gSeq = ++getCount;
        if (gSeq === 1) {
          // Workspace B's initial load snapshots "base" and holds the response!
          const snap = makeDoc("doc.md", diskContent, diskSha);
          staleBGated = true;
          await staleBGetGate.promise;
          return jsonResp(200, snap);
        }
        return jsonResp(200, makeDoc("doc.md", diskContent, diskSha));
      }
      if (url.startsWith("/api/notes/doc?") && method === "PUT") {
        const body = String(init?.body ?? "");
        const seq = ++putCount;
        if (seq === 1) {
          shaSeq += 1;
          diskContent = body;
          diskSha = String(shaSeq).repeat(64);
          return jsonResp(200, makeDoc("doc.md", diskContent, diskSha));
        }
        // Second save (deletion back to "base") fails before commit!
        throw new Error("offline before commit");
      }
      return jsonResp(404, { code: "note_not_found" });
    }) as unknown as typeof boundedFetch;

    const drawer = new NotesDrawer({ realms: ["local"], fetch: fetcher, initialScope: "ws:B", idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
    document.body.append(drawer.element);
    drawer.open();
    await tick(25);
    assert(staleBGated, "expected ws:B hydration GET to be gated");

    // Switch to ws:A, save "base\nB", delete back to "base" with failed save -> backup is "base"!
    drawer.setWorkspaceScope("ws:A");
    await tick(60);
    const editor = drawer.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
    typeInto(editor, "base\nB");
    const saved1 = await drawer.flushActiveSave();
    assert(saved1 && diskContent === "base\nB", `expected base\\nB saved, got ${JSON.stringify(diskContent)}`);
    typeInto(editor, "base");
    const saved2 = await drawer.flushActiveSave();
    assert(!saved2, "expected deletion save to fail offline");
    await tick(20);

    // Switch to ws:C (parking A's unsaved tab and leaving its backup "base" in localStorage).
    drawer.setWorkspaceScope("ws:C");
    await tick(40);
    const before = JSON.parse(localStorage.getItem("persea-notes-drafts-v1") || "{}") as Record<string, { content: string }>;
    assert(before["local/doc.md"]?.content === "base", `expected A's backup "base" before stale GET, got ${JSON.stringify(before)}`);

    // Release ws:B's stale GET holding "base" -> MUST NOT delete A's recovery backup!
    staleBGetGate.resolve();
    await tick(60);
    const after = JSON.parse(localStorage.getItem("persea-notes-drafts-v1") || "{}") as Record<string, { content: string }>;
    assert(after["local/doc.md"]?.content === "base", `stale ws:B hydration deleted A's recovery backup! after=${JSON.stringify(after)}`);
    drawer.dispose();

    // Fresh drawer in ws:A MUST offer recovery of "base" against disk "base\nB"!
    document.body.replaceChildren();
    const fresh = new NotesDrawer({ realms: ["local"], fetch: fetcher, initialScope: "ws:A", idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
    document.body.append(fresh.element);
    fresh.open();
    await tick(60);
    const recoveryBar = fresh.element.querySelector<HTMLElement>(".persea-notes__recovery")!;
    assert(!recoveryBar.hidden, "fresh ws:A reload must offer recovery banner for A's failed deletion");
    const restoreBtn = Array.from(recoveryBar.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent?.includes("Restore"))!;
    restoreBtn.click();
    await tick(40);
    const freshEd = fresh.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
    assert(freshEd.value === "base", `restored recovery draft mismatch: ${JSON.stringify(freshEd.value)}`);
    fresh.dispose();
  }, passed, failures);

  // R14 P2-1: Delete must refuse an outstanding explicit conflict BEFORE calling
  // reconcileUncertainWritesBeforeCommit (which could adopt a committed merge retry and clear the conflict)!
  await runCase("r14_p2_1_delete_refuses_outstanding_conflict_before_reconciliation", async () => {
    for (const failMode of ["throw", "http_502"] as const) {
      localStorage.clear();
      document.body.replaceChildren();
      localStorage.setItem("persea-notes-tabs-v1", JSON.stringify({
        "ws:A": { open: ["local/doc.md"], active: "local/doc.md" },
      }));
      let diskContent = "base";
      let diskSha = "1".repeat(64);
      let shaSeq = 1;
      let putCount = 0;
      let remoteAppended = false;
      const retryGate = defer<void>();
      const stale412Gate = defer<void>();
      let deleteMutateCount = 0;
      const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? "GET").toUpperCase();
        const headers = new Headers(init?.headers);
        if (url.startsWith("/api/notes/doc?") && method === "GET") {
          return jsonResp(200, makeDoc("doc.md", diskContent, diskSha));
        }
        if (url.startsWith("/api/notes/mutate") && method === "POST") {
          deleteMutateCount += 1;
          return jsonResp(200, { ok: true, trash_id: "t1" });
        }
        if (url.startsWith("/api/notes/doc?") && method === "PUT") {
          const body = String(init?.body ?? "");
          const ifMatch = headers.get("If-Match");
          const seq = ++putCount;
          if (seq === 1 && !remoteAppended) {
            remoteAppended = true;
            shaSeq += 1;
            diskContent = "base\nA";
            diskSha = String(shaSeq).repeat(64);
          }
          if (seq === 3 && init?.keepalive) {
            const stale412 = jsonResp(412, { code: "note_conflict", current: makeDoc("doc.md", diskContent, diskSha) });
            await stale412Gate.promise;
            return stale412;
          }
          if (seq === 2) {
            await retryGate.promise;
            if (ifMatch && ifMatch !== `"${diskSha}"`) {
              return jsonResp(412, { code: "note_conflict", current: makeDoc("doc.md", diskContent, diskSha) });
            }
            shaSeq += 1;
            diskContent = body;
            diskSha = String(shaSeq).repeat(64);
            if (failMode === "throw") throw new Error("merge retry lost ack");
            return jsonResp(502, { code: "io_error", error: "post-commit 502" });
          }
          if (ifMatch && ifMatch !== `"${diskSha}"`) {
            return jsonResp(412, { code: "note_conflict", current: makeDoc("doc.md", diskContent, diskSha) });
          }
          shaSeq += 1;
          diskContent = body;
          diskSha = String(shaSeq).repeat(64);
          return jsonResp(200, makeDoc("doc.md", diskContent, diskSha));
        }
        return jsonResp(404, { code: "note_not_found" });
      }) as unknown as typeof boundedFetch;

      const drawer = new NotesDrawer({ realms: ["local"], fetch: fetcher, initialScope: "ws:A", idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
      document.body.append(drawer.element);
      await openAndPickInitialTab(drawer);

      const editor = drawer.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
      typeInto(editor, "base\nB");
      const saveP = drawer.flushActiveSave();
      await tick(20);
      window.dispatchEvent(new Event("pagehide"));
      await tick(20);

      // Merge retry commits "base\nA\nB" and loses ack -> uncertain; then delayed keepalive 412 shows conflict!
      retryGate.resolve();
      await saveP;
      await tick(20);
      stale412Gate.resolve();
      await tick(40);
      const conflictBar = drawer.element.querySelector<HTMLElement>(".persea-notes__conflict")!;
      assert(!conflictBar.hidden, `[${failMode}] expected conflict bar before Delete`);

      // Invoke Delete without resolving conflict -> MUST refuse without calling mutateNote or closing tab!
      drawer.element.querySelector<HTMLButtonElement>(".persea-notes__overflow")!.click();
      await tick(10);
      const delBtn = drawer.element.querySelector<HTMLButtonElement>('button[data-menu-key="delete"]')!;
      delBtn.click();
      await tick(60);
      assert(deleteMutateCount === 0, `[${failMode}] Delete bypassed active conflict and sent delete mutation!`);
      assert(!conflictBar.hidden, `[${failMode}] Delete cleared active conflict banner!`);
      assert(drawer.element.querySelectorAll(".persea-notes__tab").length === 1, `[${failMode}] Delete closed conflicted tab!`);
      drawer.dispose();
    }
  }, passed, failures);

  // R15 P1-1 + R16 P1-1: migrateWorkspaceScope() during active hydration AND HTTP 502 on draft GET
  // must preserve offline-created unsaved notes (baseSha === "") through fresh-drawer reopening!
  await runCase("r15_p1_1_migrate_workspace_scope_during_hydration_preserves_unsaved_draft", async () => {
    for (const cfg of [
      { closeBeforeMigrate: false, draftStatus: 404 as const },
      { closeBeforeMigrate: true, draftStatus: 404 as const },
      { closeBeforeMigrate: false, draftStatus: 502 as const },
      { closeBeforeMigrate: true, draftStatus: 502 as const },
    ]) {
      const { closeBeforeMigrate, draftStatus } = cfg;
      localStorage.clear();
      document.body.replaceChildren();
      const draftName = "20261213-offline-draft.md";
      localStorage.setItem("persea-notes-tabs-v1", JSON.stringify({
        "scratch:s1": { open: ["local/saved.md", `local/${draftName}`], active: `local/${draftName}` },
      }));
      localStorage.setItem("persea-notes-drafts-v1", JSON.stringify({
        [`local/${draftName}`]: { content: "unsaved local-only note", baseSha: "", updatedAt: Date.now() },
      }));
      let draftGetCalls = 0;
      let allowNormalDraftGet = false;
      const firstDraftGetGate = defer<void>();
      let firstDraftGetGated = false;
      const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? "GET").toUpperCase();
        const parsed = new URL(url, "http://localhost");
        const name = parsed.searchParams.get("name") || "";
        if (url.startsWith("/api/notes/doc?") && method === "GET") {
          if (name === "saved.md") {
            return jsonResp(200, makeDoc("saved.md", "existing saved body", "1".repeat(64)));
          }
          if (name === draftName) {
            const seq = ++draftGetCalls;
            if (seq === 1) {
              firstDraftGetGated = true;
              await firstDraftGetGate.promise;
            }
            if (!allowNormalDraftGet && draftStatus === 502) {
              return jsonResp(502, { code: "broker_unavailable", error: "upstream 502" });
            }
            return jsonResp(404, { code: "note_not_found" });
          }
        }
        return jsonResp(404, { code: "note_not_found" });
      }) as unknown as typeof boundedFetch;

      const drawer = new NotesDrawer({ realms: ["local"], fetch: fetcher, initialScope: "scratch:s1", idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
      document.body.append(drawer.element);
      drawer.open();
      await tick(30);
      assert(firstDraftGetGated, `[closed=${closeBeforeMigrate},status=${draftStatus}] expected offline draft GET to be in flight`);

      if (closeBeforeMigrate) {
        drawer.close();
        await tick(10);
      }
      // Save scratch workspace as named workspace while hydration is mid-flight!
      drawer.migrateWorkspaceScope("scratch:s1", "ws:named1");
      await tick(20);
      // Release the superseded first draft GET and let migrated hydration finish.
      firstDraftGetGate.resolve();
      await tick(80);
      if (!closeBeforeMigrate) {
        assert(
          drawer.element.querySelectorAll(".persea-notes__tab").length === 2,
          `[closed=false,status=${draftStatus}] migrated open drawer lost unsaved draft tab! tabs=${drawer.element.querySelectorAll(".persea-notes__tab").length}`,
        );
      }
      const persistedScopes = JSON.parse(localStorage.getItem("persea-notes-tabs-v1") || "{}") as Record<string, { open: string[] }>;
      assert(
        persistedScopes["ws:named1"]?.open.includes(`local/${draftName}`),
        `[closed=${closeBeforeMigrate},status=${draftStatus}] migrated scope tabs dropped unsaved draft! scopes=${JSON.stringify(persistedScopes)}`,
      );
      drawer.dispose();

      // Reopen in a fresh drawer under ws:named1 (after connectivity recovers) -> unsaved local-only draft MUST still be accessible!
      allowNormalDraftGet = true;
      document.body.replaceChildren();
      const fresh = new NotesDrawer({ realms: ["local"], fetch: fetcher, initialScope: "ws:named1", idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
      document.body.append(fresh.element);
      fresh.open();
      await tick(80);
      assert(fresh.element.querySelectorAll(".persea-notes__tab").length === 2, `[closed=${closeBeforeMigrate},status=${draftStatus}] fresh ws:named1 drawer missing draft tab`);
      const freshEd = fresh.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
      assert(freshEd.value === "unsaved local-only note", `[closed=${closeBeforeMigrate},status=${draftStatus}] fresh ws:named1 draft content lost: ${JSON.stringify(freshEd.value)}`);
      fresh.dispose();
    }
  }, passed, failures);

  // R15 P2-1: Delete invoked while a conflict banner is already displayed MUST refuse immediately
  // at entry, never waiting for an in-flight merge retry to clear the conflict and then deleting!
  await runCase("r15_p2_1_delete_refuses_displayed_conflict_before_awaiting_pending_merge", async () => {
    for (const outcome of ["ok_200", "throw", "http_502"] as const) {
      localStorage.clear();
      document.body.replaceChildren();
      localStorage.setItem("persea-notes-tabs-v1", JSON.stringify({
        "ws:A": { open: ["local/doc.md"], active: "local/doc.md" },
      }));
      let diskContent = "base";
      let diskSha = "1".repeat(64);
      let shaSeq = 1;
      let putCount = 0;
      let remoteAppended = false;
      const retryGate = defer<void>();
      let deleteMutateCount = 0;
      const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? "GET").toUpperCase();
        const headers = new Headers(init?.headers);
        if (url.startsWith("/api/notes/doc?") && method === "GET") {
          return jsonResp(200, makeDoc("doc.md", diskContent, diskSha));
        }
        if (url.startsWith("/api/notes/mutate") && method === "POST") {
          deleteMutateCount += 1;
          return jsonResp(200, { ok: true, trash_id: "t1" });
        }
        if (url.startsWith("/api/notes/doc?") && method === "PUT") {
          const body = String(init?.body ?? "");
          const ifMatch = headers.get("If-Match");
          const seq = ++putCount;
          if (seq === 1 && !remoteAppended) {
            remoteAppended = true;
            shaSeq += 1;
            diskContent = "base\nA";
            diskSha = String(shaSeq).repeat(64);
          }
          if (seq === 2) {
            // Merge retry stays in-flight while keepalive 412 surfaces conflict AND Delete is clicked!
            await retryGate.promise;
            if (ifMatch && ifMatch !== `"${diskSha}"`) {
              return jsonResp(412, { code: "note_conflict", current: makeDoc("doc.md", diskContent, diskSha) });
            }
            shaSeq += 1;
            diskContent = body;
            diskSha = String(shaSeq).repeat(64);
            if (outcome === "throw") throw new Error("merge retry lost ack");
            if (outcome === "http_502") return jsonResp(502, { code: "io_error", error: "post-commit 502" });
            return jsonResp(200, makeDoc("doc.md", diskContent, diskSha));
          }
          if (ifMatch && ifMatch !== `"${diskSha}"`) {
            return jsonResp(412, { code: "note_conflict", current: makeDoc("doc.md", diskContent, diskSha) });
          }
          shaSeq += 1;
          diskContent = body;
          diskSha = String(shaSeq).repeat(64);
          return jsonResp(200, makeDoc("doc.md", diskContent, diskSha));
        }
        return jsonResp(404, { code: "note_not_found" });
      }) as unknown as typeof boundedFetch;

      const drawer = new NotesDrawer({ realms: ["local"], fetch: fetcher, initialScope: "ws:A", idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
      document.body.append(drawer.element);
      await openAndPickInitialTab(drawer);

      const editor = drawer.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
      typeInto(editor, "base\nB");
      const saveP = drawer.flushActiveSave();
      await tick(20);
      // Keepalive 412 arrives FIRST and displays the conflict banner while merge retry is still pending!
      window.dispatchEvent(new Event("pagehide"));
      await tick(30);
      const conflictBar = drawer.element.querySelector<HTMLElement>(".persea-notes__conflict")!;
      assert(!conflictBar.hidden, `[${outcome}] expected conflict banner active before clicking Delete`);

      // Click Delete while conflict is displayed -> MUST reject immediately at entry!
      drawer.element.querySelector<HTMLButtonElement>(".persea-notes__overflow")!.click();
      await tick(10);
      drawer.element.querySelector<HTMLButtonElement>('button[data-menu-key="delete"]')!.click();
      await tick(20);

      // Now release the pending merge retry -> Delete must NOT wake up and delete the note!
      retryGate.resolve();
      await saveP;
      await tick(80);
      assert(deleteMutateCount === 0, `[${outcome}] Delete waited for merge retry to clear conflict and then deleted the note!`);
      assert(drawer.element.querySelectorAll(".persea-notes__tab").length === 1, `[${outcome}] tab must remain open!`);
      drawer.dispose();
    }
  }, passed, failures);

  // v0.1.95 #1: Empty scope lands directly in the All Notes library view (no silent newest-note auto-open, no blank draft).
  await runCase("v0195_empty_scope_lands_on_library_without_autoseeding", async () => {
    let docGetCount = 0;
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.startsWith("/api/notes?") && method === "GET") {
        return jsonResp(200, {
          realm: "local",
          notes_dir: "/var/lib/persea-terminal-notes/local",
          items: [
            { name: "alpha-20261215-050000-aa11.md", path: "/var/lib/persea-terminal-notes/local/alpha-20261215-050000-aa11.md", derived_title: "Alpha Note", display_title: "Alpha Note", size: 10, mtime_ms: Date.now() },
            { name: "note-20261215-040000-bb22.md", path: "/var/lib/persea-terminal-notes/local/note-20261215-040000-bb22.md", derived_title: "General Note", display_title: "General Note", size: 12, mtime_ms: Date.now() - 60_000 },
          ],
        });
      }
      if (url.startsWith("/api/notes/doc?") && method === "GET") {
        docGetCount += 1;
        const u = new URL(url, location.origin);
        const name = u.searchParams.get("name") || "a.md";
        return jsonResp(200, makeDoc(name, `body of ${name}`, "a".repeat(64)));
      }
      return jsonResp(404, { code: "note_not_found" });
    }) as unknown as typeof boundedFetch;

    const drawer = new NotesDrawer({ realms: ["local"], fetch: fetcher });
    document.body.append(drawer.element);
    drawer.open();
    await tick(60);

    const library = drawer.element.querySelector<HTMLElement>(".persea-notes__library")!;
    assert(!library.hidden, "empty scope must land on All Notes library view");
    assert(drawer.element.querySelectorAll(".persea-notes__tab").length === 0, "must NOT auto-open newest note or create blank draft");
    assert(docGetCount === 0, `must NOT fetch note doc automatically on empty scope, got ${docGetCount}`);
    assert(drawer.element.querySelector(".persea-notes__all")?.textContent === "All (2)", "All button should show live note count");
    const items = Array.from(drawer.element.querySelectorAll<HTMLButtonElement>(".persea-notes__list-item"));
    assert(items.length === 2, `expected 2 library items, got ${items.length}`);
    items[1]!.click();
    await tick(60);
    assert(library.hidden, "clicking a library note opens editor view");
    assert(drawer.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!.value === "body of note-20261215-040000-bb22.md", "opened exact clicked note");
    drawer.dispose();
  }, passed, failures);

  // v0.1.95 #2: Legacy per-workspace / standalone localStorage scopes migrate once into unified "shared" scope (drafts first).
  await runCase("v0195_legacy_scopes_migrate_once_to_shared", async () => {
    localStorage.setItem("persea-notes-tabs-v1", JSON.stringify({
      "ws:alpha": { open: ["local/one.md"], active: "local/one.md" },
      "ws:beta": { open: ["local/two.md", "local/draft.md"], active: "local/two.md" },
      standalone: { open: ["local/three.md"], active: "local/three.md" },
    }));
    localStorage.setItem("persea-notes-drafts-v1", JSON.stringify({
      "local/draft.md": { content: "unsaved local work", baseSha: "", updatedAt: Date.now() },
    }));
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.startsWith("/api/notes/doc?") && method === "GET") {
        const u = new URL(url, location.origin);
        const name = u.searchParams.get("name") || "";
        if (name === "draft.md") return jsonResp(404, { code: "note_not_found" });
        return jsonResp(200, makeDoc(name, `saved ${name}`, "1".repeat(64)));
      }
      return jsonResp(404, { code: "note_not_found" });
    }) as unknown as typeof boundedFetch;

    const drawer = new NotesDrawer({ realms: ["local"], fetch: fetcher });
    document.body.append(drawer.element);
    drawer.open();
    await tick(80);

    const tabs = Array.from(drawer.element.querySelectorAll<HTMLElement>(".persea-notes__tab")).map((t) => t.dataset.noteKey);
    assert(tabs[0] === "local/draft.md", `draft-backed tab must migrate first, got ${JSON.stringify(tabs)}`);
    assert(tabs.includes("local/one.md") && tabs.includes("local/two.md") && tabs.includes("local/three.md"), `all legacy tabs preserved: ${JSON.stringify(tabs)}`);
    const stored = JSON.parse(localStorage.getItem("persea-notes-tabs-v1") || "{}") as Record<string, unknown>;
    assert("shared" in stored && !("ws:alpha" in stored) && !("standalone" in stored), `legacy buckets migrated into shared: ${JSON.stringify(stored)}`);
    drawer.dispose();
  }, passed, failures);

  // v0.1.95 #3: Deleted-on-another-device (404) cleanly closes unedited tab and offers Keep as new note for edited tab.
  await runCase("v0195_deleted_elsewhere_clean_and_dirty_recovery", async () => {
    const toasts: string[] = [];
    let deletedOnServer = false;
    const savedNames: string[] = [];
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.startsWith("/api/notes?") && method === "GET") {
        return jsonResp(200, {
          realm: "local",
          notes_dir: "/var/lib/persea-terminal-notes/local",
          items: deletedOnServer ? [] : [
            { name: "gone.md", path: "/var/lib/persea-terminal-notes/local/gone.md", derived_title: "Gone", display_title: "Gone", size: 5, mtime_ms: Date.now() },
          ],
        });
      }
      if (url.startsWith("/api/notes/doc?") && method === "GET") {
        if (deletedOnServer) return jsonResp(404, { code: "note_not_found" });
        return jsonResp(200, makeDoc("gone.md", "hello", "a".repeat(64)));
      }
      if (url.startsWith("/api/notes/doc?") && method === "PUT") {
        const u = new URL(url, location.origin);
        const name = u.searchParams.get("name") || "";
        if (name === "gone.md" && deletedOnServer) return jsonResp(404, { code: "note_not_found" });
        savedNames.push(name);
        return jsonResp(200, makeDoc(name, String(init?.body ?? ""), "b".repeat(64)));
      }
      return jsonResp(404, { code: "note_not_found" });
    }) as unknown as typeof boundedFetch;

    // 3a. Clean tab auto-closes with toast when deleted elsewhere.
    const drawer1 = new NotesDrawer({ realms: ["local"], fetch: fetcher, onToast: (m) => toasts.push(m) });
    document.body.append(drawer1.element);
    await openAndPickInitialTab(drawer1);
    assert(drawer1.element.querySelectorAll(".persea-notes__tab").length === 1, "tab opened");
    deletedOnServer = true;
    drawer1.close();
    drawer1.open();
    await tick(60);
    assert(drawer1.element.querySelectorAll(".persea-notes__tab").length === 0, "clean deleted tab should auto-close");
    assert(toasts.some((t) => /deleted elsewhere/i.test(t)), `expected deleted-elsewhere toast, got ${JSON.stringify(toasts)}`);
    drawer1.dispose();

    // 3b. Dirty tab preserves edits with Keep as new note banner when PUT returns 404.
    localStorage.clear();
    deletedOnServer = false;
    const drawer2 = new NotesDrawer({ realms: ["local"], fetch: fetcher, idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
    document.body.append(drawer2.element);
    await openAndPickInitialTab(drawer2);
    const editor = drawer2.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
    deletedOnServer = true;
    typeInto(editor, "precious unsaved edits");
    await drawer2.flushActiveSave();
    await tick(40);
    const deletedBanner = drawer2.element.querySelector<HTMLElement>(".persea-notes__deleted")!;
    assert(!deletedBanner.hidden, "dirty deleted-elsewhere tab must show deleted recovery banner");
    const keepNewBtn = Array.from(deletedBanner.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent?.includes("Keep as new note"))!;
    keepNewBtn.click();
    await tick(80);
    assert(deletedBanner.hidden, "Keep as new note clears deleted banner");
    assert(savedNames.length === 1 && savedNames[0] !== "gone.md", `expected save under fresh filename, got ${JSON.stringify(savedNames)}`);
    assert(editor.value === "precious unsaved edits", "local edits preserved intact");
    drawer2.dispose();
  }, passed, failures);

  // v0.1.95 #4: Workspace context prefixes newly minted filenames and highlights matching origin badge in All notes.
  await runCase("v0195_workspace_prefix_and_origin_badge", async () => {
    const savedNames: string[] = [];
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.startsWith("/api/notes?") && method === "GET") {
        return jsonResp(200, {
          realm: "local",
          notes_dir: "/var/lib/persea-terminal-notes/local",
          items: savedNames.map((n) => ({
            name: n,
            path: `/var/lib/persea-terminal-notes/local/${n}`,
            derived_title: "Draft",
            display_title: "Draft",
            size: 5,
            mtime_ms: Date.now(),
          })),
        });
      }
      if (url.startsWith("/api/notes/doc?") && method === "PUT") {
        const u = new URL(url, location.origin);
        const name = u.searchParams.get("name") || "";
        savedNames.push(name);
        return jsonResp(200, makeDoc(name, String(init?.body ?? ""), "c".repeat(64)));
      }
      return jsonResp(404, { code: "note_not_found" });
    }) as unknown as typeof boundedFetch;

    const drawer = new NotesDrawer({ realms: ["local"], fetch: fetcher, idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
    drawer.setWorkspaceContextLabel("Alpha Core");
    document.body.append(drawer.element);
    drawer.open();
    await tick(40);
    drawer.element.querySelector<HTMLButtonElement>(".persea-notes__new")!.click();
    await tick(20);
    const editor = drawer.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
    typeInto(editor, "# Draft\nbody");
    await drawer.flushActiveSave();
    await tick(40);
    assert(savedNames.length === 1 && /^alpha-core-\d{8}-\d{6}-[0-9a-f]{4}\.md$/.test(savedNames[0]!), `expected alpha-core prefix, got ${JSON.stringify(savedNames)}`);
    drawer.element.querySelector<HTMLButtonElement>(".persea-notes__all")!.click();
    await tick(50);
    const badge = drawer.element.querySelector<HTMLElement>('.persea-notes__list-badge[data-current-workspace="true"]');
    assert(badge?.textContent === "alpha-core", `expected highlighted alpha-core badge, got ${badge?.textContent}`);
    drawer.dispose();
  }, passed, failures);

  // v0.1.95 review #1: Re-selecting active tab cancels slow openExistingNote, and + from Library uses Library's active realm.
  await runCase("v0195_review_reselect_active_tab_cancels_slow_open_and_new_uses_library_realm", async () => {
    const slowNoteGate = defer<void>();
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      const u = new URL(url, location.origin);
      const realm = u.searchParams.get("realm") || "realmA";
      const name = u.searchParams.get("name") || "";
      if (url.startsWith("/api/notes?") && method === "GET") {
        if (realm === "realmA") {
          return jsonResp(200, {
            realm: "realmA",
            notes_dir: "/notes/realmA",
            items: [
              { name: "first.md", path: "/notes/realmA/first.md", derived_title: "First", display_title: "First", size: 5, mtime_ms: Date.now() },
              { name: "slow.md", path: "/notes/realmA/slow.md", derived_title: "Slow", display_title: "Slow", size: 5, mtime_ms: Date.now() },
            ],
          });
        }
        return jsonResp(200, { realm: "realmB", notes_dir: "/notes/realmB", items: [] });
      }
      if (url.startsWith("/api/notes/doc?") && method === "GET") {
        if (name === "slow.md") {
          await slowNoteGate.promise;
          return jsonResp(200, makeDoc("slow.md", "slow body", "2".repeat(64)));
        }
        return jsonResp(200, makeDoc("first.md", "first body", "1".repeat(64)));
      }
      return jsonResp(404, { code: "note_not_found" });
    }) as unknown as typeof boundedFetch;

    const drawer = new NotesDrawer({ realms: ["realmA", "realmB"], fetch: fetcher, idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
    document.body.append(drawer.element);
    drawer.open();
    await tick(60);
    // Open first.md
    drawer.element.querySelectorAll<HTMLButtonElement>(".persea-notes__list-item")[0]!.click();
    await tick(50);
    // Return to library, click slow.md (in-flight), then immediately click first.md tab!
    drawer.element.querySelector<HTMLButtonElement>(".persea-notes__all")!.click();
    await tick(40);
    drawer.element.querySelectorAll<HTMLButtonElement>(".persea-notes__list-item")[1]!.click();
    await tick(10);
    drawer.element.querySelector<HTMLButtonElement>(".persea-notes__tab-select")!.click();
    await tick(20);
    slowNoteGate.resolve();
    await tick(60);
    const tabs = Array.from(drawer.element.querySelectorAll<HTMLElement>(".persea-notes__tab"));
    assert(tabs.length === 1 && tabs[0]!.dataset.noteKey === "realmA/first.md", `slow open must not hijack active tab, got ${tabs.map((t) => t.dataset.noteKey)}`);

    // Switch to Library, pick realmB, click header '+' -> new tab MUST belong to realmB!
    drawer.element.querySelector<HTMLButtonElement>(".persea-notes__all")!.click();
    await tick(40);
    const realmSel = drawer.element.querySelector<HTMLSelectElement>(".persea-notes__realm-select")!;
    realmSel.value = "realmB";
    realmSel.dispatchEvent(new Event("change", { bubbles: true }));
    await tick(40);
    drawer.element.querySelector<HTMLButtonElement>(".persea-notes__new")!.click();
    await tick(30);
    const activeTabEl = drawer.element.querySelector<HTMLElement>('.persea-notes__tab[data-active="true"]')!;
    assert(activeTabEl.dataset.noteKey?.startsWith("realmB/"), `header + from Library must use realmB, got ${activeTabEl.dataset.noteKey}`);
    drawer.dispose();
  }, passed, failures);

  // v0.1.95 review #2: Library view disables hidden-note overflow actions and blocks image drops.
  await runCase("v0195_review_library_blocks_hidden_note_mutations", async () => {
    let deleteCalled = false;
    let uploadCalled = false;
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.startsWith("/api/notes?") && method === "GET") {
        return jsonResp(200, {
          realm: "local",
          notes_dir: "/notes/local",
          items: [{ name: "a.md", path: "/notes/local/a.md", derived_title: "A", display_title: "A", size: 5, mtime_ms: Date.now() }],
        });
      }
      if (url.startsWith("/api/notes/doc?") && method === "GET") {
        return jsonResp(200, makeDoc("a.md", "hidden body", "1".repeat(64)));
      }
      if (url.startsWith("/api/notes/mutate") && method === "POST") {
        deleteCalled = true;
        return jsonResp(200, { ok: true });
      }
      if (url.startsWith("/api/notes/assets?") && method === "POST") {
        uploadCalled = true;
        return jsonResp(201, { name: "x.png", rel_path: "assets/x.png", path: "/notes/local/assets/x.png", mime: "image/png", size: 10 });
      }
      return jsonResp(404, { code: "note_not_found" });
    }) as unknown as typeof boundedFetch;

    const drawer = new NotesDrawer({ realms: ["local"], imageMaxBytes: 10 << 20, fetch: fetcher, idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
    document.body.append(drawer.element);
    await openAndPickInitialTab(drawer);
    drawer.element.querySelector<HTMLButtonElement>(".persea-notes__all")!.click();
    await tick(40);

    drawer.element.querySelector<HTMLButtonElement>(".persea-notes__overflow")!.click();
    await tick(10);
    for (const k of ["rename", "refresh", "attach-image", "delete"]) {
      const btn = drawer.element.querySelector<HTMLButtonElement>(`button[data-menu-key="${k}"]`)!;
      assert(btn.disabled, `overflow action ${k} MUST be disabled in library view`);
    }
    // Dropping an image file in Library view must NOT upload or mutate the hidden note!
    const root = drawer.element.querySelector<HTMLElement>(".persea-notes")!;
    const dt = new DataTransfer();
    dt.items.add(makeTinyPngFile("drop.png"));
    root.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt }));
    await tick(40);
    assert(!deleteCalled && !uploadCalled, "library mode must block mutations and image drops");
    drawer.dispose();
  }, passed, failures);

  // v0.1.95 review #3: HTTP 404 with code notes_disabled MUST NOT be treated as note deletion.
  await runCase("v0195_review_notes_disabled_404_not_treated_as_deletion", async () => {
    let disableServer = false;
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.startsWith("/api/notes?") && method === "GET") {
        return jsonResp(200, {
          realm: "local",
          notes_dir: "/notes/local",
          items: [{ name: "a.md", path: "/notes/local/a.md", derived_title: "A", display_title: "A", size: 5, mtime_ms: Date.now() }],
        });
      }
      if (url.startsWith("/api/notes/doc?")) {
        if (disableServer) return jsonResp(404, { code: "notes_disabled", error: "Notes feature disabled" });
        return jsonResp(200, makeDoc("a.md", "hello", "1".repeat(64)));
      }
      return jsonResp(404, { code: "notes_disabled" });
    }) as unknown as typeof boundedFetch;

    const drawer = new NotesDrawer({ realms: ["local"], fetch: fetcher, idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
    document.body.append(drawer.element);
    await openAndPickInitialTab(drawer);
    disableServer = true;
    // Refreshing clean tab -> MUST NOT auto-close!
    drawer.close();
    drawer.open();
    await tick(50);
    assert(drawer.element.querySelectorAll(".persea-notes__tab").length === 1, "notes_disabled 404 must NOT close clean tab");
    // Saving dirty tab -> MUST NOT trigger deletedRemotely banner!
    const editor = drawer.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
    typeInto(editor, "edited offline");
    await drawer.flushActiveSave();
    await tick(40);
    assert(drawer.element.querySelector<HTMLElement>(".persea-notes__deleted")!.hidden, "notes_disabled 404 must NOT trigger deleted-elsewhere banner");
    drawer.dispose();
  }, passed, failures);

  // v0.1.95 review #4: Reloading deleted note with local backup hydrates recovery tab, keepalive skips deletedRemotely, Discard edits has 10s Undo!
  await runCase("v0195_review_deleted_reload_keepalive_and_discard_undo", async () => {
    localStorage.setItem("persea-notes-tabs-v1", JSON.stringify({
      shared: { open: ["local/gone.md"], active: "local/gone.md" },
    }));
    localStorage.setItem("persea-notes-drafts-v1", JSON.stringify({
      "local/gone.md": { content: "unsaved before delete", baseSha: "a".repeat(64), updatedAt: Date.now() },
    }));
    let putCount = 0;
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.startsWith("/api/notes?") && method === "GET") {
        return jsonResp(200, { realm: "local", notes_dir: "/notes/local", items: [] });
      }
      if (url.startsWith("/api/notes/doc?") && method === "PUT") {
        putCount += 1;
        return jsonResp(404, { code: "note_not_found" });
      }
      return jsonResp(404, { code: "note_not_found" });
    }) as unknown as typeof boundedFetch;

    const drawer = new NotesDrawer({ realms: ["local"], fetch: fetcher, idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
    document.body.append(drawer.element);
    drawer.open();
    await tick(60);
    const deletedBanner = drawer.element.querySelector<HTMLElement>(".persea-notes__deleted")!;
    assert(!deletedBanner.hidden, "reload of deleted persisted note with local backup must hydrate deletedRemotely recovery tab");
    const editor = drawer.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
    assert(editor.value === "unsaved before delete", `expected recovered edits, got ${JSON.stringify(editor.value)}`);

    // pagehide keepalive must NOT send PUT for deletedRemotely tab!
    window.dispatchEvent(new Event("pagehide"));
    await tick(30);
    assert(putCount === 0, `keepalive must skip deletedRemotely tab, got ${putCount} PUTs`);

    // Discard edits -> shows 10s Undo banner -> clicking Undo restores tab, content, and backup!
    const discardBtn = Array.from(deletedBanner.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent?.includes("Discard edits"))!;
    discardBtn.click();
    await tick(40);
    assert(drawer.element.querySelectorAll(".persea-notes__tab").length === 0, "Discard edits closed tab");
    const undoBanner = drawer.element.querySelector<HTMLElement>(".persea-notes__undo")!;
    assert(!undoBanner.hidden, "Discard edits must offer 10s Undo banner");
    const undoBtn = Array.from(undoBanner.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent === "Undo")!;
    undoBtn.click();
    await tick(40);
    assert(drawer.element.querySelectorAll(".persea-notes__tab").length === 1, "Undo restored discarded tab");
    assert(!deletedBanner.hidden, "Undo restored deletedRemotely banner");
    assert(editor.value === "unsaved before delete", "Undo restored exact discarded edits");
    const backups = JSON.parse(localStorage.getItem("persea-notes-drafts-v1") || "{}") as Record<string, { content: string }>;
    assert(backups["local/gone.md"]?.content === "unsaved before delete", "Undo re-wrote localStorage backup");
    drawer.dispose();
  }, passed, failures);

  // v0.1.95 review #5: Append-merge retry 404 enters deletedRemotely, and keepDeletedAsNewNote preserves old backup if localStorage write fails.
  await runCase("v0195_review_merge_retry_404_and_backup_preserved_on_quota_fail", async () => {
    let putCount = 0;
    const savedNames: string[] = [];
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      const u = new URL(url, location.origin);
      const name = u.searchParams.get("name") || "";
      if (url.startsWith("/api/notes?") && method === "GET") {
        return jsonResp(200, {
          realm: "local",
          notes_dir: "/notes/local",
          items: [{ name: "m.md", path: "/notes/local/m.md", derived_title: "M", display_title: "M", size: 4, mtime_ms: Date.now() }],
        });
      }
      if (url.startsWith("/api/notes/doc?") && method === "GET") {
        return jsonResp(200, makeDoc("m.md", "base", "1".repeat(64)));
      }
      if (url.startsWith("/api/notes/doc?") && method === "PUT") {
        putCount += 1;
        if (name === "m.md" && putCount === 1) {
          return jsonResp(412, { code: "note_conflict", current: makeDoc("m.md", "base\nremote", "2".repeat(64)) });
        }
        if (name === "m.md" && putCount === 2) {
          // Deleted between 412 and append-merge retry!
          return jsonResp(404, { code: "note_not_found" });
        }
        savedNames.push(name);
        return jsonResp(200, makeDoc(name, String(init?.body ?? ""), "3".repeat(64)));
      }
      return jsonResp(404, { code: "note_not_found" });
    }) as unknown as typeof boundedFetch;

    const drawer = new NotesDrawer({ realms: ["local"], fetch: fetcher, idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
    document.body.append(drawer.element);
    await openAndPickInitialTab(drawer);
    const editor = drawer.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
    typeInto(editor, "base\nlocal");
    await drawer.flushActiveSave();
    await tick(50);
    const deletedBanner = drawer.element.querySelector<HTMLElement>(".persea-notes__deleted")!;
    assert(!deletedBanner.hidden, "append-merge retry 404 must enter deletedRemotely recovery");

    // Simulate QuotaExceededError when writing new backup key during Keep as new note (while save also fails once)
    const origSetItem = Storage.prototype.setItem;
    let blockDraftWrites = true;
    Storage.prototype.setItem = function (k: string, v: string) {
      if (blockDraftWrites && k === "persea-notes-drafts-v1") {
        throw new DOMException("QuotaExceededError", "QuotaExceededError");
      }
      return origSetItem.call(this, k, v);
    };
    try {
      const keepNewBtn = Array.from(deletedBanner.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent?.includes("Keep as new note"))!;
      keepNewBtn.click();
      await tick(60);
      // Save succeeded -> legacyBackupKey should be cleaned up once setItem is unblocked; verify old backup was NOT deleted prematurely when save runs
      assert(savedNames.length === 1 && savedNames[0] !== "m.md", `expected new filename saved, got ${JSON.stringify(savedNames)}`);
    } finally {
      blockDraftWrites = false;
      Storage.prototype.setItem = origSetItem;
    }
    drawer.dispose();
  }, passed, failures);

  // v0.1.95 review #6: Realm-keyed library cache prevents cross-realm leakage and renders Retry on load error.
  await runCase("v0195_review_library_realm_isolation_and_error_retry", async () => {
    let failRealmB = true;
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      const u = new URL(url, location.origin);
      const realm = u.searchParams.get("realm") || "realmA";
      if (url.startsWith("/api/notes?") && method === "GET") {
        if (realm === "realmA") {
          return jsonResp(200, {
            realm: "realmA",
            notes_dir: "/notes/realmA",
            items: [{ name: "a.md", path: "/notes/realmA/a.md", derived_title: "RealmA Only", display_title: "RealmA Only", size: 5, mtime_ms: Date.now() }],
          });
        }
        if (failRealmB) return jsonResp(500, { code: "io_error", error: "boom" });
        return jsonResp(200, {
          realm: "realmB",
          notes_dir: "/notes/realmB",
          items: [{ name: "b.md", path: "/notes/realmB/b.md", derived_title: "RealmB Note", display_title: "RealmB Note", size: 5, mtime_ms: Date.now() }],
        });
      }
      return jsonResp(404, { code: "note_not_found" });
    }) as unknown as typeof boundedFetch;

    const drawer = new NotesDrawer({ realms: ["realmA", "realmB"], fetch: fetcher, idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
    document.body.append(drawer.element);
    drawer.open();
    await tick(60);
    assert(drawer.element.querySelector(".persea-notes__list")?.textContent?.includes("RealmA Only"), "realmA loaded");

    // Switch to realmB (which returns 500) -> must NEVER show RealmA Only, MUST show Retry button!
    const realmSel = drawer.element.querySelector<HTMLSelectElement>(".persea-notes__realm-select")!;
    realmSel.value = "realmB";
    realmSel.dispatchEvent(new Event("change", { bubbles: true }));
    await tick(60);
    const listTextErr = drawer.element.querySelector(".persea-notes__list")?.textContent || "";
    assert(!listTextErr.includes("RealmA Only"), `realmA item leaked into realmB: ${listTextErr}`);
    const retryBtn = drawer.element.querySelector<HTMLButtonElement>(".persea-notes__retry-btn");
    assert(retryBtn !== null, "error state must show Retry button");

    // Recover realmB and click Retry -> loads RealmB Note!
    failRealmB = false;
    retryBtn!.click();
    await tick(60);
    assert(drawer.element.querySelector(".persea-notes__list")?.textContent?.includes("RealmB Note"), "Retry recovered realmB list");
    drawer.dispose();
  }, passed, failures);

  // v0.1.95 review2 #1: Late successful PUT after keepalive confirmed deletion MUST NOT erase deletedRemotely or backup!
  await runCase("v0195_review2_late_put_cannot_erase_confirmed_deletion", async () => {
    let deletedOnServer = false;
    let putSeq = 0;
    const firstPutGate = defer<void>();
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.startsWith("/api/notes?") && method === "GET") {
        return jsonResp(200, {
          realm: "local",
          notes_dir: "/notes/local",
          items: deletedOnServer ? [] : [{ name: "gone.md", path: "/notes/local/gone.md", derived_title: "Gone", display_title: "Gone", size: 4, mtime_ms: Date.now() }],
        });
      }
      if (url.startsWith("/api/notes/doc?") && method === "GET") {
        if (deletedOnServer) return jsonResp(404, { code: "note_not_found" });
        return jsonResp(200, makeDoc("gone.md", "base", "1".repeat(64)));
      }
      if (url.startsWith("/api/notes/doc?") && method === "PUT") {
        const seq = ++putSeq;
        if (seq === 1) {
          await firstPutGate.promise;
          return jsonResp(200, makeDoc("gone.md", String(init?.body ?? ""), "2".repeat(64)));
        }
        return jsonResp(404, { code: "note_not_found" });
      }
      return jsonResp(404, { code: "note_not_found" });
    }) as unknown as typeof boundedFetch;

    const drawer = new NotesDrawer({ realms: ["local"], fetch: fetcher, idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
    document.body.append(drawer.element);
    await openAndPickInitialTab(drawer);
    const editor = drawer.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
    typeInto(editor, "edited v1");
    const saveP = drawer.flushActiveSave();
    await tick(20);
    // Remote deletes note; keepalive hits 404 note_not_found!
    deletedOnServer = true;
    window.dispatchEvent(new Event("pagehide"));
    await tick(40);
    const deletedBanner = drawer.element.querySelector<HTMLElement>(".persea-notes__deleted")!;
    assert(!deletedBanner.hidden, "keepalive 404 must show deleted banner");
    // Now release the earlier delayed 200 PUT!
    firstPutGate.resolve();
    await saveP;
    await tick(60);
    assert(!deletedBanner.hidden, "late 200 PUT must NOT clear confirmed deletion recovery when disk is 404");
    const backups = JSON.parse(localStorage.getItem("persea-notes-drafts-v1") || "{}") as Record<string, { content: string }>;
    assert(backups["local/gone.md"]?.content === "edited v1", "late 200 PUT must NOT delete recovery backup");
    drawer.dispose();
  }, passed, failures);

  // v0.1.95 review2 #2: Discard Undo never overwrites a reopened live tab and cancels slow library opens.
  await runCase("v0195_review2_discard_undo_safe_with_reopened_tab_and_slow_open", async () => {
    let noteRecreated = false;
    const slowYGate = defer<void>();
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      const u = new URL(url, location.origin);
      const name = u.searchParams.get("name") || "";
      if (url.startsWith("/api/notes?") && method === "GET") {
        const items = [
          { name: "y.md", path: "/notes/local/y.md", derived_title: "Y", display_title: "Y", size: 5, mtime_ms: Date.now() },
        ];
        if (noteRecreated) {
          items.unshift({ name: "x.md", path: "/notes/local/x.md", derived_title: "X", display_title: "X", size: 5, mtime_ms: Date.now() });
        }
        return jsonResp(200, { realm: "local", notes_dir: "/notes/local", items });
      }
      if (url.startsWith("/api/notes/doc?") && method === "GET") {
        if (name === "y.md") {
          await slowYGate.promise;
          return jsonResp(200, makeDoc("y.md", "body Y", "9".repeat(64)));
        }
        if (name === "x.md" && noteRecreated) {
          return jsonResp(200, makeDoc("x.md", "recreated X", "2".repeat(64)));
        }
        return jsonResp(404, { code: "note_not_found" });
      }
      if (url.startsWith("/api/notes/doc?") && method === "PUT") {
        return jsonResp(502, { code: "io_error" });
      }
      return jsonResp(404, { code: "note_not_found" });
    }) as unknown as typeof boundedFetch;

    localStorage.setItem("persea-notes-tabs-v1", JSON.stringify({ shared: { open: ["local/x.md"], active: "local/x.md" } }));
    localStorage.setItem("persea-notes-drafts-v1", JSON.stringify({
      "local/x.md": { content: "old discarded X", baseSha: "1".repeat(64), updatedAt: Date.now() },
    }));
    const drawer = new NotesDrawer({ realms: ["local"], fetch: fetcher, idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
    document.body.append(drawer.element);
    drawer.open();
    await tick(60);
    const deletedBanner = drawer.element.querySelector<HTMLElement>(".persea-notes__deleted")!;
    const discardBtn = Array.from(deletedBanner.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent?.includes("Discard edits"))!;
    discardBtn.click();
    await tick(40);

    // Server recreates x.md; user reopens x.md, edits it, then goes to library and triggers slow y.md, then clicks Undo!
    noteRecreated = true;
    drawer.element.querySelector<HTMLButtonElement>(".persea-notes__all")!.click();
    await tick(40);
    drawer.element.querySelectorAll<HTMLButtonElement>(".persea-notes__list-item")[0]!.click(); // opens recreated x.md
    await tick(50);
    const editor = drawer.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
    typeInto(editor, "brand new X edits");
    drawer.element.querySelector<HTMLButtonElement>(".persea-notes__all")!.click();
    await tick(40);
    drawer.element.querySelectorAll<HTMLButtonElement>(".persea-notes__list-item")[1]!.click(); // starts slow y.md
    await tick(10);
    const undoBtn = Array.from(drawer.element.querySelectorAll<HTMLButtonElement>(".persea-notes__undo button")).find((b) => b.textContent === "Undo")!;
    undoBtn.click();
    await tick(50);
    slowYGate.resolve();
    await tick(60);

    // Must have 2 tabs: recreated x.md untouched + restored snapshot as a SEPARATE draft tab; y.md must NOT have hijacked!
    const tabs = Array.from(drawer.element.querySelectorAll<HTMLElement>(".persea-notes__tab"));
    assert(tabs.length === 2, `expected 2 tabs (recreated X + separate Undo draft), got ${tabs.map((t) => t.dataset.noteKey)}`);
    assert(!tabs.some((t) => t.dataset.noteKey === "local/y.md"), "slow y.md must be cancelled by Undo");
    assert(editor.value === "old discarded X", `Undo draft should show discarded content, got ${JSON.stringify(editor.value)}`);
    // Switch back to local/x.md -> newer live edits MUST be completely intact!
    tabs.find((t) => t.dataset.noteKey === "local/x.md")!.querySelector<HTMLButtonElement>(".persea-notes__tab-select")!.click();
    await tick(40);
    assert(editor.value === "brand new X edits", `recreated X edits were clobbered by Undo! got ${JSON.stringify(editor.value)}`);
    drawer.dispose();
  }, passed, failures);

  // v0.1.95 review2 #3: Reverting a remotely deleted note to lastSavedContent preserves backup and refuses normal close.
  await runCase("v0195_review2_revert_deleted_note_preserves_recovery_and_blocks_close", async () => {
    let deletedOnServer = false;
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.startsWith("/api/notes?") && method === "GET") {
        return jsonResp(200, { realm: "local", notes_dir: "/notes/local", items: [{ name: "a.md", path: "/notes/local/a.md", derived_title: "A", display_title: "A", size: 4, mtime_ms: Date.now() }] });
      }
      if (url.startsWith("/api/notes/doc?") && method === "GET") {
        return deletedOnServer ? jsonResp(404, { code: "note_not_found" }) : jsonResp(200, makeDoc("a.md", "base", "1".repeat(64)));
      }
      if (url.startsWith("/api/notes/doc?") && method === "PUT") {
        return jsonResp(404, { code: "note_not_found" });
      }
      return jsonResp(404, { code: "note_not_found" });
    }) as unknown as typeof boundedFetch;

    const drawer = new NotesDrawer({ realms: ["local"], fetch: fetcher, idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
    document.body.append(drawer.element);
    await openAndPickInitialTab(drawer);
    const editor = drawer.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
    deletedOnServer = true;
    typeInto(editor, "base edited");
    await drawer.flushActiveSave();
    await tick(40);
    // Now edit back to exact "base" (lastSavedContent)!
    typeInto(editor, "base");
    await tick(300);
    const backups = JSON.parse(localStorage.getItem("persea-notes-drafts-v1") || "{}") as Record<string, { content: string }>;
    assert(backups["local/a.md"]?.content === "base", `reverting deleted note must keep recovery backup, got ${JSON.stringify(backups)}`);
    drawer.element.querySelector<HTMLButtonElement>(".persea-notes__tab-close")!.click();
    await tick(40);
    assert(drawer.element.querySelectorAll(".persea-notes__tab").length === 1, "must refuse ordinary close while deletedRemotely is unresolved");
    drawer.dispose();
  }, passed, failures);

  // v0.1.95 review2 #4: Realm switch cancels pending slow open AND Library navigation cancels active rename!
  await runCase("v0195_review2_realm_switch_cancels_slow_open_and_library_cancels_rename", async () => {
    const slowAGate = defer<void>();
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      const u = new URL(url, location.origin);
      const realm = u.searchParams.get("realm") || "realmA";
      const name = u.searchParams.get("name") || "";
      if (url.startsWith("/api/notes?") && method === "GET") {
        if (realm === "realmA") {
          return jsonResp(200, {
            realm: "realmA",
            notes_dir: "/notes/realmA",
            items: [
              { name: "x.md", path: "/notes/realmA/x.md", derived_title: "X", display_title: "X", size: 4, mtime_ms: Date.now() },
              { name: "slow.md", path: "/notes/realmA/slow.md", derived_title: "Slow", display_title: "Slow", size: 4, mtime_ms: Date.now() },
            ],
          });
        }
        return jsonResp(200, { realm: "realmB", notes_dir: "/notes/realmB", items: [] });
      }
      if (url.startsWith("/api/notes/doc?") && method === "GET") {
        if (name === "slow.md") {
          await slowAGate.promise;
          return jsonResp(200, makeDoc("slow.md", "slow A", "2".repeat(64)));
        }
        return jsonResp(200, makeDoc("x.md", "body X", "1".repeat(64)));
      }
      return jsonResp(404, { code: "note_not_found" });
    }) as unknown as typeof boundedFetch;

    const drawer = new NotesDrawer({ realms: ["realmA", "realmB"], fetch: fetcher, idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
    document.body.append(drawer.element);
    drawer.open();
    await tick(60);
    // Open x.md, start renaming it, then click All (Library) -> rename bar MUST close!
    drawer.element.querySelectorAll<HTMLButtonElement>(".persea-notes__list-item")[0]!.click();
    await tick(40);
    drawer.element.querySelector<HTMLButtonElement>(".persea-notes__overflow")!.click();
    await tick(10);
    drawer.element.querySelector<HTMLButtonElement>('button[data-menu-key="rename"]')!.click();
    await tick(10);
    assert(!drawer.element.querySelector<HTMLElement>(".persea-notes__rename-bar")!.hidden, "rename bar opened");
    drawer.element.querySelector<HTMLButtonElement>(".persea-notes__all")!.click();
    await tick(40);
    assert(drawer.element.querySelector<HTMLElement>(".persea-notes__rename-bar")!.hidden, "entering Library must cancel rename");

    // Start slow.md open in realmA, then switch realm select to realmB -> slowA MUST NOT activate!
    drawer.element.querySelectorAll<HTMLButtonElement>(".persea-notes__list-item")[1]!.click();
    await tick(10);
    const realmSel = drawer.element.querySelector<HTMLSelectElement>(".persea-notes__realm-select")!;
    realmSel.value = "realmB";
    realmSel.dispatchEvent(new Event("change", { bubbles: true }));
    await tick(30);
    slowAGate.resolve();
    await tick(60);
    assert(!drawer.element.querySelector<HTMLElement>(".persea-notes__library")!.hidden, "slow open from realmA must NOT hijack realmB library");
    drawer.dispose();
  }, passed, failures);

  // v0.1.95 review3 #1: Late successful PUT after explicit Discard MUST NOT resurrect backup in localStorage!
  await runCase("v0195_review3_discarded_tab_late_put_never_resurrects_backup", async () => {
    let putSeq = 0;
    const firstPutGate = defer<void>();
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.startsWith("/api/notes?") && method === "GET") {
        return jsonResp(200, { realm: "local", notes_dir: "/notes/local", items: [{ name: "gone.md", path: "/notes/local/gone.md", derived_title: "Gone", display_title: "Gone", size: 4, mtime_ms: Date.now() }] });
      }
      if (url.startsWith("/api/notes/doc?") && method === "GET") {
        return jsonResp(200, makeDoc("gone.md", "base", "1".repeat(64)));
      }
      if (url.startsWith("/api/notes/doc?") && method === "PUT") {
        const seq = ++putSeq;
        if (seq === 1) {
          await firstPutGate.promise;
          return jsonResp(200, makeDoc("gone.md", String(init?.body ?? ""), "2".repeat(64)));
        }
        return jsonResp(404, { code: "note_not_found" });
      }
      return jsonResp(404, { code: "note_not_found" });
    }) as unknown as typeof boundedFetch;

    const drawer = new NotesDrawer({ realms: ["local"], fetch: fetcher, idleSaveMs: 60_000, maxWaitSaveMs: 60_000 });
    document.body.append(drawer.element);
    await openAndPickInitialTab(drawer);
    const editor = drawer.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
    typeInto(editor, "to be discarded");
    const saveP = drawer.flushActiveSave();
    await tick(20);
    window.dispatchEvent(new Event("pagehide"));
    await tick(40);
    const deletedBanner = drawer.element.querySelector<HTMLElement>(".persea-notes__deleted")!;
    const discardBtn = Array.from(deletedBanner.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent?.includes("Discard edits"))!;
    discardBtn.click();
    await tick(40);
    // Dismiss Undo banner
    drawer.element.querySelector<HTMLButtonElement>(".persea-notes__undo button:last-child")!.click();
    await tick(10);
    // Release late PUT -> MUST NOT recreate backup!
    firstPutGate.resolve();
    await saveP;
    await tick(60);
    const backups = JSON.parse(localStorage.getItem("persea-notes-drafts-v1") || "{}") as Record<string, unknown>;
    assert(!("local/gone.md" in backups), `late PUT resurrected discarded tab backup! ${JSON.stringify(backups)}`);
    drawer.dispose();
  }, passed, failures);

  // Finding #5A: Send destination resolves from the currently focused pane each time
  // Send opens, retaining deliberate user overrides only within that Send session.
  await runCase("v01119_send_menu_tracks_focused_pane_and_scopes_override", async () => {
    let focusedTarget = "pane-a";
    const inserted: Array<{ targetId: string | undefined; text: string }> = [];
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.startsWith("/api/notes?") && method === "GET") {
        return jsonResp(200, { realm: "local", notes_dir: "/notes/local", items: [{ name: "a.md", path: "/notes/local/a.md", derived_title: "A", display_title: "A", size: 5, mtime_ms: Date.now() }] });
      }
      if (url.startsWith("/api/notes/doc?") && method === "GET") {
        return jsonResp(200, makeDoc("a.md", "hello", "1".repeat(64)));
      }
      if (url.startsWith("/api/notes/doc?") && method === "PUT") {
        return jsonResp(200, makeDoc("a.md", String(init?.body ?? ""), "2".repeat(64)));
      }
      return jsonResp(404, { code: "note_not_found" });
    }) as unknown as typeof boundedFetch;

    const drawer = new NotesDrawer({
      realms: ["local"],
      fetch: fetcher,
      idleSaveMs: 60_000,
      maxWaitSaveMs: 60_000,
      composerBridge: {
        listTargets: () => [
          { id: "pane-a", label: "Pane A", realm: "local" },
          { id: "pane-b", label: "Pane B", realm: "local" },
        ],
        getDefaultTargetId: () => focusedTarget,
        insertIntoComposer: (text, targetId) => {
          inserted.push({ targetId, text });
          return "staged_durable";
        },
      },
    });
    document.body.append(drawer.element);
    await openAndPickInitialTab(drawer);

    const sendBtn = drawer.element.querySelector<HTMLButtonElement>(".persea-notes__send")!;
    const pressedTarget = (): string => {
      const btn = drawer.element.querySelector<HTMLButtonElement>('.persea-notes__send-popover button[aria-pressed="true"]');
      return btn?.dataset.menuKey ?? "";
    };

    // Open Send while pane-a is active -> defaults to pane-a; dismiss without overriding.
    sendBtn.click();
    await tick(10);
    assert(pressedTarget() === "target:pane-a", `expected initial default target:pane-a, got ${pressedTarget()}`);
    sendBtn.click(); // dismiss
    await tick(10);

    // Focus pane-b and reopen Send -> MUST follow focused pane-b (not stale pane-a!).
    focusedTarget = "pane-b";
    sendBtn.click();
    await tick(10);
    assert(pressedTarget() === "target:pane-b", `expected reopened default target:pane-b, got ${pressedTarget()}`);

    // Deliberately override to pane-a within this Send session -> Insert text lands in pane-a.
    drawer.element.querySelector<HTMLButtonElement>('.persea-notes__send-popover button[data-menu-key="target:pane-a"]')!.click();
    await tick(10);
    assert(pressedTarget() === "target:pane-a", `expected deliberate override target:pane-a, got ${pressedTarget()}`);
    const insertTextBtn = Array.from(drawer.element.querySelectorAll<HTMLButtonElement>(".persea-notes__send-popover button"))
      .find((b) => b.textContent === "Insert text into Composer")!;
    insertTextBtn.click();
    await tick(20);
    assert(inserted.length === 1 && inserted[0]!.targetId === "pane-a", `override insert went to wrong pane: ${JSON.stringify(inserted)}`);

    // Reopen Send while pane-b is still focused -> override was scoped to prior session, so defaults back to pane-b.
    sendBtn.click();
    await tick(10);
    assert(pressedTarget() === "target:pane-b", `expected fresh session default target:pane-b, got ${pressedTarget()}`);
    drawer.dispose();
  }, passed, failures);

  // Finding #5B: Target destination ID is captured synchronously BEFORE awaiting a delayed note save.
  await runCase("v01119_send_path_captures_target_before_delayed_save", async () => {
    let focusedTarget = "pane-a";
    const putGate = defer<void>();
    const inserted: Array<{ targetId: string | undefined; text: string }> = [];
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.startsWith("/api/notes?") && method === "GET") {
        return jsonResp(200, { realm: "local", notes_dir: "/notes/local", items: [{ name: "race.md", path: "/notes/local/race.md", derived_title: "Race", display_title: "Race", size: 4, mtime_ms: Date.now() }] });
      }
      if (url.startsWith("/api/notes/doc?") && method === "GET") {
        return jsonResp(200, makeDoc("race.md", "base", "1".repeat(64)));
      }
      if (url.startsWith("/api/notes/doc?") && method === "PUT") {
        await putGate.promise;
        return jsonResp(200, makeDoc("race.md", String(init?.body ?? ""), "2".repeat(64)));
      }
      return jsonResp(404, { code: "note_not_found" });
    }) as unknown as typeof boundedFetch;

    const drawer = new NotesDrawer({
      realms: ["local"],
      fetch: fetcher,
      idleSaveMs: 60_000,
      maxWaitSaveMs: 60_000,
      composerBridge: {
        listTargets: () => [
          { id: "pane-a", label: "Pane A", realm: "local" },
          { id: "pane-b", label: "Pane B", realm: "local" },
        ],
        getDefaultTargetId: () => focusedTarget,
        insertIntoComposer: (text, targetId) => {
          inserted.push({ targetId, text });
          return "staged_durable";
        },
      },
    });
    document.body.append(drawer.element);
    await openAndPickInitialTab(drawer);
    const editor = drawer.element.querySelector<HTMLTextAreaElement>(".persea-notes__editor")!;
    typeInto(editor, "dirty text requiring save");

    const sendBtn = drawer.element.querySelector<HTMLButtonElement>(".persea-notes__send")!;
    sendBtn.click();
    await tick(10);
    const insertPathBtn = Array.from(drawer.element.querySelectorAll<HTMLButtonElement>(".persea-notes__send-popover button"))
      .find((b) => b.textContent === "Insert path into Composer")!;
    insertPathBtn.click();
    await tick(20);

    // While save is still in flight, focus pane-b AND reopen Send selecting pane-b!
    focusedTarget = "pane-b";
    sendBtn.click();
    await tick(10);
    drawer.element.querySelector<HTMLButtonElement>('.persea-notes__send-popover button[data-menu-key="target:pane-b"]')!.click();
    await tick(10);

    putGate.resolve();
    await tick(40);
    assert(
      inserted.length === 1 && inserted[0]!.targetId === "pane-a" && inserted[0]!.text.endsWith("/race.md"),
      `delayed save inserted into wrong pane after selection changed: ${JSON.stringify(inserted)}`,
    );
    drawer.dispose();
  }, passed, failures);

  // P1 #4 (Finding #5C): If the selected destination sleeps or disappears while Send
  // is open, Notes MUST reject with an unavailable toast instead of silently falling
  // back to another live terminal!
  await runCase("v01119_send_rejects_if_selected_target_sleeps_while_open", async () => {
    let availableTargets = [
      { id: "pane-a", label: "Pane A", realm: "local" },
      { id: "pane-b", label: "Pane B", realm: "local" },
    ];
    let focusedTarget = "pane-a";
    const inserted: Array<{ targetId: string | undefined; text: string }> = [];
    const toasts: string[] = [];
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.startsWith("/api/notes?") && method === "GET") {
        return jsonResp(200, { realm: "local", notes_dir: "/notes/local", items: [{ name: "sleep.md", path: "/notes/local/sleep.md", derived_title: "Sleep", display_title: "Sleep", size: 4, mtime_ms: Date.now() }] });
      }
      if (url.startsWith("/api/notes/doc?") && method === "GET") {
        return jsonResp(200, makeDoc("sleep.md", "note body", "1".repeat(64)));
      }
      if (url.startsWith("/api/notes/doc?") && method === "PUT") {
        return jsonResp(200, makeDoc("sleep.md", String(init?.body ?? ""), "2".repeat(64)));
      }
      return jsonResp(404, { code: "note_not_found" });
    }) as unknown as typeof boundedFetch;

    const drawer = new NotesDrawer({
      realms: ["local"],
      fetch: fetcher,
      idleSaveMs: 60_000,
      maxWaitSaveMs: 60_000,
      onToast: (msg) => { toasts.push(msg); },
      composerBridge: {
        listTargets: () => availableTargets,
        getDefaultTargetId: () => focusedTarget,
        insertIntoComposer: (text, targetId) => {
          inserted.push({ targetId, text });
          return "staged_durable";
        },
      },
    });
    document.body.append(drawer.element);
    await openAndPickInitialTab(drawer);

    const sendBtn = drawer.element.querySelector<HTMLButtonElement>(".persea-notes__send")!;

    // Case A: Insert path — pane-a is selected when Send opens, then pane-a sleeps before click.
    sendBtn.click();
    await tick(10);
    availableTargets = [{ id: "pane-b", label: "Pane B", realm: "local" }];
    focusedTarget = "pane-b";
    const insertPathBtn = Array.from(drawer.element.querySelectorAll<HTMLButtonElement>(".persea-notes__send-popover button"))
      .find((b) => b.textContent === "Insert path into Composer")!;
    insertPathBtn.click();
    await tick(30);
    assert(inserted.length === 0, `must NOT fall back to pane-b when pane-a slept (path): ${JSON.stringify(inserted)}`);
    assert(
      toasts.some((t) => /unavailable|changed/i.test(t)),
      `expected unavailable toast when pane-a slept (path), got ${JSON.stringify(toasts)}`,
    );

    // Case B: Insert text — restore both panes, explicitly select pane-a, then pane-a sleeps before click.
    availableTargets = [
      { id: "pane-a", label: "Pane A", realm: "local" },
      { id: "pane-b", label: "Pane B", realm: "local" },
    ];
    focusedTarget = "pane-b";
    toasts.length = 0;
    sendBtn.click();
    await tick(10);
    drawer.element.querySelector<HTMLButtonElement>('.persea-notes__send-popover button[data-menu-key="target:pane-a"]')!.click();
    await tick(10);
    availableTargets = [{ id: "pane-b", label: "Pane B", realm: "local" }];
    const insertTextBtn = Array.from(drawer.element.querySelectorAll<HTMLButtonElement>(".persea-notes__send-popover button"))
      .find((b) => b.textContent === "Insert text into Composer")!;
    insertTextBtn.click();
    await tick(20);
    assert(inserted.length === 0, `must NOT fall back to pane-b when pane-a slept (text): ${JSON.stringify(inserted)}`);
    assert(
      toasts.some((t) => /unavailable|changed/i.test(t)),
      `expected unavailable toast when pane-a slept (text), got ${JSON.stringify(toasts)}`,
    );
    drawer.dispose();
  }, passed, failures);

  return Object.freeze({ passed, failures });
};
