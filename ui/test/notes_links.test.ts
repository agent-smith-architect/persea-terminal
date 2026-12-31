import { readDocumentCapabilities } from "../src/capabilities";
import {
  classifyNotesPath,
  computeLineSelectionOffsets,
  isNotesDirPath,
  isValidNoteName,
  normalizeNotesRoot,
  resolveMarkdownLocalHref,
} from "../src/notes_links";
import {
  hasFileLinkDestination,
  resolveLinkAt,
  resolveOscLinkUri,
  resolveSingleSelectedLink,
  type LinkLineSource,
} from "../src/terminal_links";
import { RelativeFileStatVerifier, type StatFetch } from "../src/terminal_links_stat";

function assertOk<T>(value: T, message?: string): asserts value is NonNullable<T> {
  if (!value) {
    throw new Error(message ?? `expected truthy value, got ${JSON.stringify(value)}`);
  }
}

function assertEqual<T>(actual: T, expected: T, message?: string): void {
  if (actual !== expected) {
    throw new Error(message ?? `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

function assertDeepEqual(actual: unknown, expected: unknown, message?: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) {
    throw new Error(message ?? `expected ${e}, got ${a}`);
  }
}

function singleLineSource(text: string): LinkLineSource {
  const charStartCol: number[] = [];
  const charEndCol: number[] = [];
  for (let i = 0; i < text.length; i += 1) {
    charStartCol.push(i);
    charEndCol.push(i + 1);
  }
  return {
    rowCount: 1,
    cols: Math.max(80, text.length),
    isWrapped: () => false,
    extractRow: (row) => (row === 0 ? { text, charStartCol, charEndCol } : undefined),
  };
}

async function run(): Promise<void> {
  const customRoot = "/srv/custom-notes";
  const ctx = Object.freeze({ notesRoot: customRoot, noteRealms: Object.freeze(["local", "other"]) });
  const validHash = "0123456789abcdef0123456789abcdef";

  // 1. normalizeNotesRoot validation
  assertEqual(normalizeNotesRoot("/srv/custom-notes/"), "/srv/custom-notes");
  assertEqual(normalizeNotesRoot("/var/lib/persea-terminal-notes"), "/var/lib/persea-terminal-notes");
  assertEqual(normalizeNotesRoot("/"), undefined);
  assertEqual(normalizeNotesRoot("relative/notes"), undefined);
  assertEqual(normalizeNotesRoot("/srv/../notes"), undefined);
  assertEqual(normalizeNotesRoot("/srv/notes with space"), undefined);
  assertEqual(normalizeNotesRoot("/srv/notes//sub"), undefined);

  // 2. isValidNoteName mirrors Go proto.ValidNoteName (including `..` rejection)
  assertEqual(isValidNoteName("plan.md"), true);
  assertEqual(isValidNoteName("agent-20261231-060000-ab12.md"), true);
  assertEqual(isValidNoteName("v1.2_draft.md"), true);
  assertEqual(isValidNoteName("foo..bar.md"), false);
  assertEqual(isValidNoteName(".hidden.md"), false);
  assertEqual(isValidNoteName(".titles.json"), false);
  assertEqual(isValidNoteName("notes.txt"), false);
  assertEqual(isValidNoteName(`${"a".repeat(81)}.md`), false);
  assertEqual(isValidNoteName(`${"a".repeat(80)}.md`), true);

  // 3. classifyNotesPath — exact matches, prefix collisions, traversal, metadata, trash, cross-realm
  assertDeepEqual(
    classifyNotesPath(`${customRoot}/local/plan.md`, "local", ctx),
    { kind: "note", realm: "local", name: "plan.md" },
  );
  assertDeepEqual(
    classifyNotesPath(`${customRoot}/local/assets/${validHash}.png`, "local", ctx),
    { kind: "noteAsset", realm: "local", name: `${validHash}.png` },
  );
  assertDeepEqual(
    classifyNotesPath(`${customRoot}/local/assets/${validHash}.webp`, "local", ctx),
    { kind: "noteAsset", realm: "local", name: `${validHash}.webp` },
  );
  // Prefix collision must remain ordinary file
  assertDeepEqual(
    classifyNotesPath(`${customRoot}-backup/local/plan.md`, "local", ctx),
    { kind: "file" },
  );
  assertDeepEqual(
    classifyNotesPath("/srv/repo/assets/diagram.png", "local", ctx),
    { kind: "file" },
  );
  // Internal metadata, trash, invalid names, subdirectories, and traversal fail closed
  for (const bad of [
    customRoot,
    `${customRoot}/local`,
    `${customRoot}/local/`,
    `${customRoot}/local/.titles.json`,
    `${customRoot}/local/.titles.json.corrupt`,
    `${customRoot}/local/.assets-gc.json`,
    `${customRoot}/local/.trash/1700000000000-0123456789abcdef.md`,
    `${customRoot}/local/foo..bar.md`,
    `${customRoot}/local/sub/plan.md`,
    `${customRoot}/local/assets`,
    `${customRoot}/local/assets/not-32-hex.png`,
    `${customRoot}/local/assets/${validHash}.svg`,
    `${customRoot}/local/../local/plan.md`,
    `${customRoot}/local/./plan.md`,
    `${customRoot}//local/plan.md`,
    `/tmp/../srv/custom-notes/local/plan.md`,
    `${customRoot}/local\\plan.md`,
    `${customRoot}/local/plan\u0000.md`,
  ]) {
    assertDeepEqual(
      classifyNotesPath(bad, "local", ctx),
      { kind: "restricted", reason: "internal" },
      `expected internal refusal for ${bad}`,
    );
  }
  // Cross-realm refusal (strictly scoped to originating realm)
  assertDeepEqual(
    classifyNotesPath(`${customRoot}/other/secret.md`, "local", ctx),
    { kind: "restricted", reason: "cross_realm" },
  );
  assertDeepEqual(
    classifyNotesPath(`${customRoot}/other/assets/${validHash}.png`, "local", ctx),
    { kind: "restricted", reason: "cross_realm" },
  );
  // Disabled realm
  assertDeepEqual(
    classifyNotesPath(`${customRoot}/disabled/plan.md`, "disabled", ctx),
    { kind: "restricted", reason: "notes_disabled" },
  );
  // Unconfigured notesRoot falls through to ordinary file
  assertDeepEqual(
    classifyNotesPath(`${customRoot}/local/plan.md`, "local", { noteRealms: ["local"] }),
    { kind: "file" },
  );

  // 4. isNotesDirPath
  assertEqual(isNotesDirPath(`${customRoot}/local`, "local", ctx), true);
  assertEqual(isNotesDirPath(`${customRoot}/local/assets`, "local", ctx), true);
  assertEqual(isNotesDirPath(`${customRoot}/other`, "local", ctx), false);
  assertEqual(isNotesDirPath(`${customRoot}-backup/local`, "local", ctx), false);

  // 5. computeLineSelectionOffsets
  const sampleText = "line 1\nline 2\nline 3\nline 4";
  assertDeepEqual(computeLineSelectionOffsets(sampleText, 2), {
    start: 7,
    end: 13,
    clampedLine: 2,
    clampedEndLine: 2,
    totalLines: 4,
    exceeded: false,
  });
  assertDeepEqual(computeLineSelectionOffsets(sampleText, 2, 3), {
    start: 7,
    end: 20,
    clampedLine: 2,
    clampedEndLine: 3,
    totalLines: 4,
    exceeded: false,
  });
  assertDeepEqual(computeLineSelectionOffsets(sampleText, 99), {
    start: 21,
    end: 27,
    clampedLine: 4,
    clampedEndLine: 4,
    totalLines: 4,
    exceeded: true,
  });

  // 6. resolveMarkdownLocalHref (including rawPath preservation for traversal refusal & colon line anchors)
  assertDeepEqual(
    resolveMarkdownLocalHref(`${customRoot}/local/plan.md`, "sibling.md#L10-L15"),
    { path: `${customRoot}/local/sibling.md`, rawPath: `${customRoot}/local/sibling.md`, line: 10, endLine: 15 },
  );
  assertDeepEqual(
    resolveMarkdownLocalHref(`${customRoot}/local/plan.md`, "sibling.md:12-18"),
    { path: `${customRoot}/local/sibling.md`, rawPath: `${customRoot}/local/sibling.md`, line: 12, endLine: 18 },
  );
  assertDeepEqual(
    resolveMarkdownLocalHref(`${customRoot}/local/plan.md`, "./sibling.md"),
    { path: `${customRoot}/local/sibling.md`, rawPath: `${customRoot}/local/sibling.md` },
  );
  assertDeepEqual(
    resolveMarkdownLocalHref(`${customRoot}/local/plan.md`, "../other/secret.md"),
    { path: `${customRoot}/other/secret.md`, rawPath: `${customRoot}/local/../other/secret.md` },
  );
  assertDeepEqual(
    resolveMarkdownLocalHref("/srv/repo/docs/README.md", `${customRoot}/local/plan.md:42-57`),
    { path: `${customRoot}/local/plan.md`, rawPath: `${customRoot}/local/plan.md`, line: 42, endLine: 57 },
  );
  assertDeepEqual(
    resolveMarkdownLocalHref("/srv/repo/docs/README.md", "assets/diagram.png"),
    { path: "/srv/repo/docs/assets/diagram.png", rawPath: "/srv/repo/docs/assets/diagram.png" },
  );
  // Encoded traversal under Notes root must preserve traversal segments in rawPath so classifyNotesPath refuses!
  const encodedTrashEscape = resolveMarkdownLocalHref(`${customRoot}/local/a.md`, ".trash/%2e%2e/b.md");
  assertOk(encodedTrashEscape);
  assertDeepEqual(classifyNotesPath(encodedTrashEscape.rawPath, "local", ctx), { kind: "restricted", reason: "internal" });
  const encodedRealmEscape = resolveMarkdownLocalHref("/srv/repo/README.md", `${customRoot}/other/%2e%2e/local/a.md`);
  assertOk(encodedRealmEscape);
  assertDeepEqual(classifyNotesPath(encodedRealmEscape.rawPath, "local", ctx), { kind: "restricted", reason: "internal" });
  assertEqual(resolveMarkdownLocalHref(`${customRoot}/local/plan.md`, "javascript:alert(1)"), undefined);
  assertEqual(resolveMarkdownLocalHref(`${customRoot}/local/plan.md`, "#heading"), undefined);

  // 7. terminal_links integration — Notes-only realm (FileBrowser disabled!) + custom root + external preview isolation
  const notesOnlyOpts = Object.freeze({
    realm: "local",
    noteRealms: Object.freeze(["local", "other"]),
    notesRoot: customRoot,
    filePreviewUrl: "https://external-preview.example/open",
  });
  assertEqual(hasFileLinkDestination(notesOnlyOpts), true);

  // Valid note path with line range routes to built-in `/file` (NEVER external preview!)
  const noteLine = `See ${customRoot}/local/plan.md:42-57 now`;
  const hitNote = resolveLinkAt(singleLineSource(noteLine), 0, 10, notesOnlyOpts);
  assertOk(hitNote, "expected note link hit");
  assertEqual(hitNote.kind, "file");
  assertEqual(hitNote.url, `/file?realm=local&path=${encodeURIComponent(`${customRoot}/local/plan.md`)}#L42-L57`);
  assertDeepEqual(hitNote.file, { path: `${customRoot}/local/plan.md`, realm: "local", line: 42, endLine: 57 });

  // Valid note asset path routes to built-in `/file` (omits line anchor, NEVER external preview)
  const assetPath = `${customRoot}/local/assets/${validHash}.png`;
  const hitAsset = resolveLinkAt(singleLineSource(`Image ${assetPath}`), 0, 10, notesOnlyOpts);
  assertOk(hitAsset, "expected note asset hit");
  assertEqual(hitAsset.url, `/file?realm=local&path=${encodeURIComponent(assetPath)}`);
  assertDeepEqual(hitAsset.file, { path: assetPath, realm: "local" });

  // Restricted Notes paths NEVER fall through to filePreviewUrl or fileBrowser!
  for (const restrictedPath of [
    `${customRoot}/local/.titles.json`,
    `${customRoot}/local/.trash/1700000000000-0123456789abcdef.md`,
    `${customRoot}/other/secret.md`,
    `${customRoot}/local/plan.md/`,
  ]) {
    const withFilesAndPreview = Object.freeze({
      realm: "local",
      fileBrowserRealms: Object.freeze(["local"]),
      noteRealms: Object.freeze(["local", "other"]),
      notesRoot: customRoot,
      filePreviewUrl: "https://external-preview.example/open",
    });
    assertEqual(resolveLinkAt(singleLineSource(`Check ${restrictedPath}`), 0, 10, withFilesAndPreview), undefined);
    assertEqual(resolveOscLinkUri(`file://${restrictedPath}`, withFilesAndPreview), undefined);
    assertEqual(resolveSingleSelectedLink(restrictedPath, withFilesAndPreview), undefined);
  }

  // Ordinary file in Notes-only realm without filePreviewUrl is NOT linked
  const notesOnlyNoExt = Object.freeze({
    realm: "local",
    noteRealms: Object.freeze(["local"]),
    notesRoot: customRoot,
  });
  assertEqual(resolveLinkAt(singleLineSource("See /etc/hosts"), 0, 6, notesOnlyNoExt), undefined);
  assertOk(resolveLinkAt(singleLineSource(`See ${customRoot}/local/plan.md`), 0, 6, notesOnlyNoExt));

  // Relative note path when panePath is the realm's notes directory on a Notes-only realm
  const inNotesDirOpts = Object.freeze({
    realm: "local",
    noteRealms: Object.freeze(["local"]),
    notesRoot: customRoot,
    panePath: `${customRoot}/local`,
    filePreviewUrl: "https://external-preview.example/open",
  });
  const relHit = resolveLinkAt(singleLineSource("plan.md:5"), 0, 2, inNotesDirOpts);
  assertOk(relHit, "expected relative note hit inside notes dir");
  assertEqual(relHit.relative, true);
  assertDeepEqual(relHit.file, { path: `${customRoot}/local/plan.md`, realm: "local", line: 5 });
  // Escaping notes_dir via `../../...` on a Notes-only realm must NOT fall through to filePreviewUrl
  assertEqual(resolveLinkAt(singleLineSource("../../etc/hosts"), 0, 3, inNotesDirOpts), undefined);
  assertEqual(resolveSingleSelectedLink("../../etc/hosts", inNotesDirOpts), undefined);

  // 8. RelativeFileStatVerifier never calls `/api/files/stat` for Notes paths
  const fetchedUrls: string[] = [];
  const fakeFetch: StatFetch = async (url) => {
    fetchedUrls.push(url);
    if (url.startsWith("/api/notes/doc?")) {
      return { ok: true, status: 200 };
    }
    if (url.startsWith("/api/files/stat?")) {
      return { ok: true, status: 200, json: async () => ({ kind: "file" }) };
    }
    return { ok: false, status: 404 };
  };
  const verifier = new RelativeFileStatVerifier({ fetcher: fakeFetch, notesContext: ctx });

  // Restricted -> forbidden with ZERO fetches
  assertEqual(verifier.peek("local", `${customRoot}/local/.titles.json`), "forbidden");
  assertEqual(await verifier.verify("local", `${customRoot}/local/.titles.json`), "forbidden");
  assertEqual(await verifier.verify("local", `${customRoot}/other/secret.md`), "forbidden");
  // Asset -> file with ZERO fetches
  assertEqual(verifier.peek("local", assetPath), "file");
  assertEqual(await verifier.verify("local", assetPath), "file");
  assertEqual(fetchedUrls.length, 0, "Restricted & asset Notes paths must issue zero network requests");

  // Note -> verifies via /api/notes/doc, NEVER /api/files/stat
  assertEqual(await verifier.verify("local", `${customRoot}/local/plan.md`), "file");
  assertDeepEqual(fetchedUrls, ["/api/notes/doc?realm=local&name=plan.md"]);

  // Ordinary file -> still uses /api/files/stat
  assertEqual(await verifier.verify("local", "/srv/repo/README.md"), "file");
  assertEqual(fetchedUrls.at(-1), `/api/files/stat?realm=local&path=${encodeURIComponent("/srv/repo/README.md")}`);

  // 9. capabilities.ts parses persea-notes-root only when persea-note-realms is set
  const makeMetaDoc = (metas: Record<string, string>) => ({
    querySelector: (selector: string) => {
      const m = /^meta\[name="([^"]+)"\]$/.exec(selector);
      if (!m) return null;
      const content = metas[m[1]!];
      return content !== undefined ? { content } : null;
    },
  }) as unknown as Document;

  const capsEnabled = readDocumentCapabilities(makeMetaDoc({
    "persea-note-realms": "local,other",
    "persea-notes-root": "/srv/custom-notes/",
  }));
  assertEqual(capsEnabled.notesRoot, "/srv/custom-notes");

  const capsDisabled = readDocumentCapabilities(makeMetaDoc({
    "persea-notes-root": "/srv/custom-notes",
  }));
  assertEqual(capsDisabled.notesRoot, undefined);

  const capsBadRoot = readDocumentCapabilities(makeMetaDoc({
    "persea-note-realms": "local",
    "persea-notes-root": "../bad",
  }));
  assertEqual(capsBadRoot.notesRoot, undefined);

  console.log("notes_links unit tests passed");
}

void run();
