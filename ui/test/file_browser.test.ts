import {
  breadcrumbSegments,
  buildFileRawUrl,
  buildFileViewerUrl,
  computeParentWithinRoot,
  formatByteSize,
  formatJsonPreservingTokens,
  isCsvOrTsvFilename,
  isJsonFilename,
  isMarkdownFilename,
  parseDelimitedTable,
  parseFileLineHash,
  parsePathJumpInput,
  resolveRelativeFilePath,
} from "../src/file_browser_view";
import { renderSafeMarkdown } from "../src/markdown_render";
import {
  FileReviewNoteStore,
  formatAnchorLocation,
  formatReviewNotesMarkdown,
} from "../src/file_review_notes";
import { clampDrawerWidthPct, DRAWER_DEFAULT_WIDTH_PCT, parseDrawerPrefs } from "../src/file_preview_drawer";
import {
  computeChunkHighlightStates,
  detectHighlightLanguage,
  detectSyntaxLanguage,
  highlightLanguageLabel,
  INITIAL_HIGHLIGHT_STATE,
  syntaxLanguageLabel,
  toFastSyntaxLanguage,
  tokenizeLine,
} from "../src/syntax_highlight";
import { resolveSyntaxWorkerURL } from "../src/syntax_worker_client";
import {
  isSafeRenderedMermaidSvg,
  MermaidPreviewClient,
  resolveMermaidPalette,
  resolveMermaidWorkerURL,
} from "../src/mermaid_preview";
import {
  extractRawSourceSpan,
  formatAgentHandoffMarkdown,
  formatDiskStateBadge,
  sha256HexUtf8,
  type HostReviewThread,
} from "../src/file_review_host";

function assertEqual<T>(actual: T, expected: T, message?: string): void {
  if (actual !== expected) throw new Error(message ?? `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}
function assertDeepEqual(actual: unknown, expected: unknown, message?: string): void {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error(message ?? `expected ${b}, got ${a}`);
}
function assertOk(cond: unknown, message?: string): void {
  if (!cond) throw new Error(message ?? "expected truthy value");
}

// Minimal deterministic DOM stub to test renderSafeMarkdown XSS/formatting guarantees in Node.
class FakeNode {
  readonly children: FakeNode[] = [];
  readonly attrs = new Map<string, string>();
  readonly listeners = new Map<string, Array<() => void>>();
  textContent = "";
  className = "";
  href = "";
  target = "";
  rel = "";
  type = "";
  title = "";
  constructor(readonly tag: string) {}
  append(...nodes: Array<FakeNode | string>): void {
    for (const n of nodes) {
      if (typeof n === "string") {
        const tn = new FakeNode("#text");
        tn.textContent = n;
        this.children.push(tn);
      } else {
        this.children.push(n);
      }
    }
  }
  setAttribute(k: string, v: string): void { this.attrs.set(k, v); }
  addEventListener(event: string, fn: () => void): void {
    const arr = this.listeners.get(event) ?? [];
    arr.push(fn);
    this.listeners.set(event, arr);
  }
  click(): void {
    for (const fn of this.listeners.get("click") ?? []) fn();
  }
  textAll(): string {
    if (this.tag === "#text") return this.textContent;
    if (this.children.length === 0) return this.textContent;
    return this.children.map((c) => c.textAll()).join("");
  }
  findAll(tag: string): FakeNode[] {
    const out: FakeNode[] = [];
    if (this.tag === tag) out.push(this);
    for (const c of this.children) out.push(...c.findAll(tag));
    return out;
  }
}

const fakeDoc = {
  createDocumentFragment: () => new FakeNode("#fragment"),
  createElement: (tag: string) => new FakeNode(tag),
  createTextNode: (text: string) => {
    const n = new FakeNode("#text");
    n.textContent = text;
    return n;
  },
} as unknown as Document;

// 1. URL builders, line hash, path jump, relative link & parent helpers
assertEqual(buildFileViewerUrl("local", "/srv/app.ts"), "/file?realm=local&path=%2Fsrv%2Fapp.ts");
assertEqual(buildFileViewerUrl("local", "/srv/app.ts", 12), "/file?realm=local&path=%2Fsrv%2Fapp.ts#L12");
assertEqual(buildFileViewerUrl("local", "/srv/app.ts", 12, 18), "/file?realm=local&path=%2Fsrv%2Fapp.ts#L12-L18");
assertEqual(buildFileViewerUrl("local", "/srv/app.ts", 12, 12), "/file?realm=local&path=%2Fsrv%2Fapp.ts#L12");
assertEqual(buildFileRawUrl("local", "/srv/app.ts", { download: true }), "/api/files/raw?realm=local&path=%2Fsrv%2Fapp.ts&download=1");
assertEqual(buildFileRawUrl("local", "/srv/app.ts", { inlineText: true }), "/api/files/raw?realm=local&path=%2Fsrv%2Fapp.ts&inline_text=1");
assertEqual(buildFileRawUrl("local", "/srv/doc.pdf", { inlinePdf: true }), "/api/files/raw?realm=local&path=%2Fsrv%2Fdoc.pdf&inline_pdf=1");

assertDeepEqual(parseFileLineHash("#L42"), { start: 42, end: 42 });
assertDeepEqual(parseFileLineHash("#L10-L25"), { start: 10, end: 25 });
assertDeepEqual(parseFileLineHash("#L10-5"), { start: 10, end: 10 });
assertEqual(parseFileLineHash("#L0"), undefined);
assertEqual(parseFileLineHash("#not-a-line"), undefined);

assertDeepEqual(parsePathJumpInput("/srv/repo/src/app.ts:4"), { path: "/srv/repo/src/app.ts", line: 4, endLine: 4 });
assertDeepEqual(parsePathJumpInput("/srv/repo/src/app.ts:4:12"), { path: "/srv/repo/src/app.ts", line: 4, endLine: 4 });
assertDeepEqual(parsePathJumpInput("/srv/repo/src/app.ts:4-9"), { path: "/srv/repo/src/app.ts", line: 4, endLine: 9 });
assertDeepEqual(parsePathJumpInput("/srv/repo/src/app.ts#L2-L5"), { path: "/srv/repo/src/app.ts", line: 2, endLine: 5 });
assertDeepEqual(parsePathJumpInput("/srv/repo/src"), { path: "/srv/repo/src" });
assertDeepEqual(parsePathJumpInput("/srv/repo/report#final.csv"), { path: "/srv/repo/report#final.csv" }, "literal # in filename must not be stripped");
assertEqual(parsePathJumpInput("   "), undefined);

assertDeepEqual(resolveRelativeFilePath("/srv/repo/README.md", "./src/app.ts#L2-L4"), { path: "/srv/repo/src/app.ts", line: 2, endLine: 4 });
assertDeepEqual(resolveRelativeFilePath("/srv/repo/docs/guide.md", "../src/app.ts"), { path: "/srv/repo/src/app.ts" });
assertEqual(resolveRelativeFilePath("/srv/repo/README.md", "javascript:alert(1)"), undefined);
assertEqual(resolveRelativeFilePath("/srv/repo/README.md", "//evil.example/a"), undefined);
assertEqual(resolveRelativeFilePath("/srv/repo/README.md", "#section"), undefined);

assertEqual(computeParentWithinRoot("/srv/repo", "/srv/repo"), undefined);
assertEqual(computeParentWithinRoot("/srv/repo", "/srv/repo/src"), "/srv/repo");
assertEqual(computeParentWithinRoot("/srv/repo", "/srv/repo/src/app.ts"), "/srv/repo/src");
assertEqual(computeParentWithinRoot("/srv/repo", "/etc/passwd"), undefined);

// 2. Formatting, CSV/TSV parser & root-clamped breadcrumbs
assertEqual(formatByteSize(0), "0 B");
assertEqual(formatByteSize(512), "512 B");
assertEqual(formatByteSize(2048), "2.0 KiB");
assertEqual(formatByteSize(3 * 1024 * 1024), "3.0 MiB");
assertEqual(isMarkdownFilename("README.md"), true);
assertEqual(isMarkdownFilename("notes.MARKDOWN"), true);
assertEqual(isMarkdownFilename("server.go"), false);
assertEqual(isCsvOrTsvFilename("metrics.csv"), "csv");
assertEqual(isCsvOrTsvFilename("metrics.TSV"), "tsv");
assertEqual(isCsvOrTsvFilename("metrics.txt"), undefined);
assertEqual(isJsonFilename("config.json"), true);
assertEqual(isJsonFilename("config.json5"), false);

const csv = parseDelimitedTable('name,note,score\n"Alice, A.","Said ""hi""",95\nBob,ok,88\n', ",");
assertDeepEqual(csv.headers, ["name", "note", "score"]);
assertDeepEqual(csv.rows, [
  ["Alice, A.", 'Said "hi"', "95"],
  ["Bob", "ok", "88"],
]);
assertEqual(csv.truncated, false);
const truncatedCsv = parseDelimitedTable("a,b\n1,2\n3,4\n5,6\n", ",", 2);
assertEqual(truncatedCsv.rows.length, 2);
assertEqual(truncatedCsv.truncated, true);
assertEqual(truncatedCsv.truncatedRows, true);
assertEqual(truncatedCsv.truncatedCols, false);
const wideCols = Array.from({ length: 65 }, (_, i) => `c${i}`).join(",");
const wideCsv = parseDelimitedTable(`${wideCols}\n${wideCols}\n`, ",");
assertEqual(wideCsv.headers.length, 64);
assertEqual(wideCsv.truncated, true);
assertEqual(wideCsv.truncatedCols, true);

// Lossless token-preserving JSON pretty-printer: keeps 64-bit IDs & duplicate keys, bounds output rows.
const losslessJson = formatJsonPreservingTokens('{"id":9007199254740993,"k":1,"k":2,"empty":{}}');
assertOk(losslessJson?.includes("9007199254740993"), "64-bit integer literal must not round to 9007199254740992");
assertOk(losslessJson?.includes('"k": 1') && losslessJson?.includes('"k": 2'), "duplicate keys must be preserved");
const hugeArray = `[${Array.from({ length: 5000 }, (_, i) => i).join(",")}]`;
assertEqual(formatJsonPreservingTokens(hugeArray, 4000), undefined, "pretty JSON must refuse unbounded line expansion");

assertDeepEqual(
  breadcrumbSegments("repo", "/srv/repo", "/srv/repo/src/ui/app.ts"),
  [
    { label: "repo", path: "/srv/repo" },
    { label: "src", path: "/srv/repo/src" },
    { label: "ui", path: "/srv/repo/src/ui" },
    { label: "app.ts", path: "/srv/repo/src/ui/app.ts" },
  ],
);
assertDeepEqual(
  breadcrumbSegments("repo", "/srv/repo", "/srv/repo"),
  [{ label: "repo", path: "/srv/repo" }],
);
assertDeepEqual(
  breadcrumbSegments("repo", "/srv/repo", "/etc/passwd"),
  [{ label: "repo", path: "/srv/repo" }],
  "breadcrumbs must clamp to root and never synthesize segments outside root",
);

// 3. Zero-dep CSP-clean syntax highlighter
assertEqual(detectSyntaxLanguage("server.go"), "go");
assertEqual(detectSyntaxLanguage("app.tsx"), "ts");
assertEqual(detectSyntaxLanguage("Dockerfile.prod"), "dockerfile");
assertEqual(detectSyntaxLanguage("Makefile"), "makefile");
assertEqual(detectSyntaxLanguage("script.py"), "python");
assertEqual(detectSyntaxLanguage("unknown.xyz"), undefined);
assertEqual(syntaxLanguageLabel("go"), "Go");

const goLine = tokenizeLine('func main() { return 42 } // ok', "go");
assertOk(goLine.tokens.some((t) => t.kind === "kw" && t.text === "func"));
assertOk(goLine.tokens.some((t) => t.kind === "num" && t.text === "42"));
assertOk(goLine.tokens.some((t) => t.kind === "cmt" && t.text === "// ok"));

// Go multiline raw backtick string keeps `//` as string, not comment
const goRaw1 = tokenizeLine("s := `line one", "go", INITIAL_HIGHLIGHT_STATE);
assertEqual(goRaw1.nextState.inBacktickString, true);
const goRaw2 = tokenizeLine("// still inside raw string` // real comment", "go", goRaw1.nextState);
assertEqual(goRaw2.nextState.inBacktickString, undefined);
assertOk(goRaw2.tokens.some((t) => t.kind === "str" && t.text.includes("// still inside raw string`")));
assertOk(goRaw2.tokens.some((t) => t.kind === "cmt" && t.text === "// real comment"));

// Stateful multi-line Python triple-quoted string
const py1 = tokenizeLine('doc = """hello', "python", INITIAL_HIGHLIGHT_STATE);
assertEqual(py1.nextState.pyTripleQuote, '"""');
const py2 = tokenizeLine('still string""" + 1', "python", py1.nextState);
assertEqual(py2.nextState.pyTripleQuote, undefined);
assertOk(py2.tokens.some((t) => t.kind === "str" && t.text === 'still string"""'));
assertOk(py2.tokens.some((t) => t.kind === "num" && t.text === "1"));

// JSON property keys vs string values
const jsonLine = tokenizeLine('  "enabled": true, "name": "demo"', "json");
assertOk(jsonLine.tokens.some((t) => t.kind === "prop" && t.text === '"enabled"'));
assertOk(jsonLine.tokens.some((t) => t.kind === "kw" && t.text === "true"));
assertOk(jsonLine.tokens.some((t) => t.kind === "str" && t.text === '"demo"'));

// Diff lines
assertEqual(tokenizeLine("+added line", "diff").tokens[0]!.kind, "add");
assertEqual(tokenizeLine("-removed line", "diff").tokens[0]!.kind, "del");
assertEqual(tokenizeLine("@@ -1,3 +1,4 @@", "diff").tokens[0]!.kind, "tag");

// 4. Safe Markdown rendering: blocks raw HTML & unsafe link schemes, highlights code fences, wires relative links
const mdInput = [
  "# Release Notes",
  "",
  "See [docs](https://example.com/docs), [source](./src/app.ts#L2), [bad](javascript:alert(1)) and [data](data:text/html,hi).",
  "",
  "<script>window.__xss = 1</script> <img src=x onerror=alert(1)>",
  "",
  "- **bold** item with `code`",
  "- *italic* item",
  "",
  "> quoted note",
  "",
  "```ts",
  "const x = 1 < 2;",
  "```",
].join("\n");

const clickedRelative: string[] = [];
const frag = renderSafeMarkdown(mdInput, {
  doc: fakeDoc,
  onRelativeLink: (href) => clickedRelative.push(href),
}) as unknown as FakeNode;
assertEqual(frag.findAll("script").length, 0, "raw <script> must never become an element");
assertEqual(frag.findAll("img").length, 0, "raw <img> must never become an element");
assertEqual(frag.findAll("h1").length, 1);
assertEqual(frag.findAll("h1")[0]!.textAll(), "Release Notes");
const anchors = frag.findAll("a");
assertEqual(anchors.length, 1, "only safe https:// link should render as <a>");
assertEqual(anchors[0]!.href, "https://example.com/docs");
assertEqual(anchors[0]!.rel, "noopener noreferrer");
assertEqual(anchors[0]!.target, "_blank");
const relButtons = frag.findAll("button").filter((button) => button.className === "persea-md-rel-link");
assertEqual(relButtons.length, 1, "safe relative link should render as button");
relButtons[0]!.click();
assertDeepEqual(clickedRelative, ["./src/app.ts#L2"]);
assertOk(frag.textAll().includes("<script>window.__xss = 1</script>"), "raw HTML should stay visible as inert text");
assertOk(frag.textAll().includes("bad"), "blocked link label should remain readable text");
assertEqual(frag.findAll("pre").length, 1);
const fenceSpans = frag.findAll("pre")[0]!.findAll("span");
assertOk(fenceSpans.some((s) => s.className === "persea-tok-kw" && s.textContent === "const"), "fenced ts block should be syntax-highlighted");
assertEqual(frag.findAll("blockquote").length, 1);
assertEqual(frag.findAll("li").length, 2);
// Source-line stamping on rendered Markdown blocks for Raw <-> Rendered re-anchoring
assertEqual(frag.findAll("h1")[0]!.attrs.get("data-src-line-start"), "1");
assertEqual(frag.findAll("h1")[0]!.attrs.get("data-src-line-end"), "1");
assertEqual(frag.findAll("blockquote")[0]!.attrs.get("data-src-line-start"), "10");
assertEqual(frag.findAll("pre")[0]!.attrs.get("data-src-line-start"), "12");
assertEqual(frag.findAll("pre")[0]!.attrs.get("data-src-line-end"), "14");

// 5. Drawer preference parsing & width clamping
assertEqual(clampDrawerWidthPct(10), 30);
assertEqual(clampDrawerWidthPct(50), 50);
assertEqual(clampDrawerWidthPct(99), 85);
assertEqual(clampDrawerWidthPct(Number.NaN), DRAWER_DEFAULT_WIDTH_PCT);
assertDeepEqual(parseDrawerPrefs(null), { widthPct: 50, side: "right", userChoseSide: false });
assertDeepEqual(parseDrawerPrefs("bad-json"), { widthPct: 50, side: "right", userChoseSide: false });
assertDeepEqual(
  parseDrawerPrefs(JSON.stringify({ widthPct: 70, side: "left", userChoseSide: true })),
  { widthPct: 70, side: "left", userChoseSide: true },
);
assertDeepEqual(
  parseDrawerPrefs(JSON.stringify({ widthPct: 5, side: "top", userChoseSide: "yes" })),
  { widthPct: 30, side: "right", userChoseSide: false },
);

// 6. Selection-based Review Notes store & Roughdraft-inspired Markdown formatter
{
  const backing = new Map<string, string>();
  const fakeStorage = {
    get length() { return backing.size; },
    clear() { backing.clear(); },
    key(i: number) { return [...backing.keys()][i] ?? null; },
    getItem(k: string) { return backing.get(k) ?? null; },
    setItem(k: string, v: string) { backing.set(k, v); },
    removeItem(k: string) { backing.delete(k); },
  } as Storage;

  const store = new FileReviewNoteStore(fakeStorage);
  assertEqual(store.list("local", "/srv/repo/README.md").length, 0);

  const added1 = store.add("local", "/srv/repo/README.md", {
    anchor: {
      kind: "quote",
      exact: "legacy parser",
      prefix: "replace the ",
      suffix: " before launch",
      startLine: 14,
      endLine: 16,
      sectionHeading: "Migration",
    },
    comment: "Prefer the streaming decoder.",
    suggestion: "streaming decoder",
  }, "2026-12-06T12:00:00.000Z");
  assertEqual(added1.note?.id, "s1");
  assertEqual(added1.note?.kind, "suggestion");

  const added2 = store.add("local", "/srv/repo/README.md", {
    anchor: { kind: "lines", startLine: 42, endLine: 49 },
    comment: "Exit early on abort.",
  }, "2026-12-06T12:01:00.000Z");
  assertEqual(added2.note?.id, "c2");
  assertEqual(added2.note?.kind, "comment");

  const added3 = store.add("local", "/srv/repo/README.md", {
    anchor: { kind: "file" },
    comment: "Solid overall plan.",
  }, "2026-12-06T12:02:00.000Z");
  assertEqual(added3.note?.id, "c3");

  // Unchanged suggestion text stays a plain comment, not a suggestion.
  const unchangedSug = store.add("local", "/srv/repo/other.ts", {
    anchor: { kind: "quote", exact: "foo", startLine: 3, endLine: 3 },
    comment: "Check naming",
    suggestion: "foo",
  }, "2026-12-06T12:03:00.000Z");
  assertEqual(unchangedSug.note?.kind, "comment");
  assertEqual(unchangedSug.note?.id, "c1");

  // File isolation
  assertEqual(store.list("local", "/srv/repo/README.md").length, 3);
  assertEqual(store.list("local", "/srv/repo/other.ts").length, 1);

  const md = formatReviewNotesMarkdown("/srv/repo/README.md", store.list("local", "/srv/repo/README.md"));
  assertOk(md.includes("Review comments for `/srv/repo/README.md`:"), "missing header");
  assertOk(md.includes("- **[s1]** `L14-L16` (§ `Migration`)"), "missing code-encoded suggestion heading & span");
  assertOk(md.includes("`{~~legacy parser~>streaming decoder~~}`"), "missing CriticMarkup inline edit");
  assertOk(md.includes("Context: `replace the [legacy parser] before launch`"), "short exact quote should include context");
  assertOk(md.includes("Comment: Prefer the streaming decoder."), "missing comment");
  assertOk(md.includes("- **[c2]** `L42-L49`"), "missing line-range note");
  assertOk(md.includes("- **[overall]**\n  Solid overall plan."), "missing overall file note");

  // Source-derived Markdown/HTML in quotes and headings stays literal code, and `~>` forces fenced blocks
  const safeExport = formatReviewNotesMarkdown("/srv/repo/doc.md", [
    {
      id: "c1",
      kind: "comment",
      anchor: { kind: "quote", exact: "[click](https://evil.example) <script>x</script>", startLine: 2, endLine: 2, sectionHeading: "Heading [a](b)" },
      comment: "Verify escaping",
      createdAt: "2026-12-06T12:00:00.000Z",
      updatedAt: "2026-12-06T12:00:00.000Z",
    },
    {
      id: "s2",
      kind: "suggestion",
      anchor: { kind: "quote", exact: "a ~> b", startLine: 4, endLine: 4 },
      comment: "Delimiter inside text must not emit ambiguous CriticMarkup",
      suggestion: "a -> c",
      createdAt: "2026-12-06T12:00:00.000Z",
      updatedAt: "2026-12-06T12:00:00.000Z",
    },
  ]);
  assertOk(safeExport.includes("(§ `Heading [a](b)`)"), "section heading must be code-encoded");
  assertOk(safeExport.includes("> `[click](https://evil.example) <script>x</script>`"), "short quote must be code-encoded");
  assertOk(!safeExport.includes("{~~a ~> b"), "delimiter ~> must fall back to fenced blocks");
  assertOk(safeExport.includes("Original:\n  ```text\n  a ~> b\n  ```"), "fenced original expected");

  // Multiline suggestion containing triple backticks gets safe longer fence
  const multiMd = formatReviewNotesMarkdown("/srv/repo/doc.md", [{
    id: "s1",
    kind: "suggestion",
    anchor: { kind: "quote", exact: "```js\nold()\n```", startLine: 5, endLine: 7 },
    comment: "Use safer helper",
    suggestion: "```js\nnewFn()\n```",
    createdAt: "2026-12-06T12:00:00.000Z",
    updatedAt: "2026-12-06T12:00:00.000Z",
  }]);
  assertOk(multiMd.includes("````text"), "multiline block containing ``` must use a 4-backtick fence");

  assertEqual(formatAnchorLocation({ kind: "quote", exact: "hi", startLine: 8, endLine: 10, sectionHeading: "Intro" }), "L8–L10 · § Intro");
  assertEqual(formatAnchorLocation({ kind: "file" }), "File");

  // Oversized comment rejected cleanly instead of silently truncated
  const oversized = store.add("local", "/srv/repo/README.md", {
    anchor: { kind: "file" },
    comment: "x".repeat(8001),
  });
  assertEqual(oversized.persisted, false);
  assertEqual(oversized.error, "too_long");
  assertEqual(store.list("local", "/srv/repo/README.md").length, 3);

  // Snapshot removal deletes ONLY exact exported (id, updatedAt) pairs and preserves concurrent additions/edits
  const snapBefore = store.list("local", "/srv/repo/README.md").map((n) => ({ id: n.id, updatedAt: n.updatedAt }));
  const editedC2 = store.update("local", "/srv/repo/README.md", "c2", { comment: "Exit immediately on abort." }, "2026-12-06T12:05:00.000Z");
  assertEqual(editedC2.persisted, true);
  assertEqual(editedC2.note?.comment, "Exit immediately on abort.");
  const concurrent = store.add("local", "/srv/repo/README.md", { anchor: { kind: "file" }, comment: "Concurrent note" }, "2026-12-06T12:06:00.000Z");
  assertEqual(concurrent.persisted, true);
  const afterSnapRemove = store.removeSnapshot("local", "/srv/repo/README.md", snapBefore);
  assertEqual(afterSnapRemove.persisted, true);
  assertEqual(afterSnapRemove.removedCount, 2, "only unchanged s1 and c3 should be removed");
  assertDeepEqual(afterSnapRemove.notes.map((n) => n.id), ["c2", "c4"], "edited c2 and concurrent c4 must survive Clear after insert");

  // Storage write failure refuses save cleanly without destroying existing notes
  const failingStorage = {
    get length() { return backing.size; },
    clear() {},
    key(i: number) { return [...backing.keys()][i] ?? null; },
    getItem(k: string) { return backing.get(k) ?? null; },
    setItem() { throw new Error("QuotaExceededError"); },
    removeItem() { throw new Error("QuotaExceededError"); },
  } as Storage;
  const failStore = new FileReviewNoteStore(failingStorage);
  const failedAdd = failStore.add("local", "/srv/repo/README.md", { anchor: { kind: "file" }, comment: "Should fail cleanly" });
  assertEqual(failedAdd.persisted, false);
  assertEqual(failedAdd.error, "storage_full");
  assertEqual(failedAdd.notes.length, 2, "failed write must retain existing stored notes untouched");

  assertEqual(store.remove("local", "/srv/repo/README.md", "c2").notes.length, 1);
  assertEqual(store.clear("local", "/srv/repo/README.md").persisted, true);
  assertEqual(store.list("local", "/srv/repo/README.md").length, 0);

  // Resilient to corrupt storage JSON
  fakeStorage.setItem("persea-file-review-notes-v1", "{corrupt");
  assertEqual(store.list("local", "/srv/repo/README.md").length, 0);
}

// 7. Expanded syntax detection, chunk highlight state tracking & same-origin worker URL guard
assertEqual(detectHighlightLanguage("Cargo.toml"), "ini");
assertEqual(highlightLanguageLabel("ini", "Cargo.toml"), "TOML");
assertEqual(detectHighlightLanguage("CMakeLists.txt"), "cmake");
assertEqual(detectHighlightLanguage("main.kt"), "kotlin");
assertEqual(detectHighlightLanguage("tool", "#!/usr/bin/env python3\nprint(1)\n"), "python");
assertEqual(detectHighlightLanguage("tool", "plain text", "rust"), "rust");
assertEqual(detectHighlightLanguage("tool", "plain text", "../evil"), undefined);
assertEqual(toFastSyntaxLanguage("typescript"), "ts");
assertEqual(toFastSyntaxLanguage("kotlin"), undefined);

{
  // Multiline block comment state must propagate cleanly across chunk boundaries.
  const lines = [
    "const a = 1;",
    "/* start comment",
    "still inside comment",
    "still inside comment 2",
    "end comment */",
    "const b = 2;",
  ];
  const states = computeChunkHighlightStates(lines, "ts", 2);
  assertEqual(states.length, 3);
  assertEqual(states[0]!.inBlockComment, false);
  assertEqual(states[1]!.inBlockComment, true, "chunk 1 starts inside multiline block comment");
  assertEqual(states[2]!.inBlockComment, true, "chunk 2 still starts inside multiline block comment");
  const afterClose = tokenizeLine(lines[4]!, "ts", states[2]!);
  assertEqual(afterClose.nextState.inBlockComment, false);
}

assertEqual(resolveSyntaxWorkerURL("/syntax-worker.js?v=abc", "https://terminal.example/file"), "/syntax-worker.js?v=abc");
assertEqual(resolveSyntaxWorkerURL("https://evil.example/syntax-worker.js", "https://terminal.example/file"), undefined);
assertEqual(resolveSyntaxWorkerURL("/other.js", "https://terminal.example/file"), undefined);
assertEqual(resolveSyntaxWorkerURL("", "https://terminal.example/file"), undefined);

// 7b. Mermaid worker URL guard, fail-closed SVG check without DOMParser, & single-flight worker lifecycle
assertEqual(resolveMermaidWorkerURL("/mermaid-worker.js?v=xyz", "https://terminal.example/file"), "/mermaid-worker.js?v=xyz");
assertEqual(resolveMermaidWorkerURL("https://evil.example/mermaid-worker.js", "https://terminal.example/file"), undefined);
assertEqual(resolveMermaidWorkerURL("/syntax-worker.js", "https://terminal.example/file"), undefined);
// Fail-closed in Node where DOMParser is absent (browser DOMParser structural matrix runs in run_file_browser.cjs).
assertEqual(isSafeRenderedMermaidSvg('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), false);
assertEqual(resolveMermaidPalette({ body: { dataset: { wsTheme: "rose-pine-dawn" } } } as unknown as Document).bg, "#faf4ed");
assertEqual(resolveMermaidPalette({ body: { dataset: { perseaTheme: "rose-pine-dawn" } } } as unknown as Document).bg, "#faf4ed");
assertEqual(resolveMermaidPalette({ body: { dataset: { wsTheme: "default", perseaTheme: "rose-pine-dawn" } } } as unknown as Document).bg, "#faf4ed");

// 8. Host Review v2: UTF-8 exact byte-span mapping, SHA-256, disk state badges & handoff Markdown
async function runAsyncReviewV2Tests(): Promise<void> {
  // Verify SHA-256 against known OpenSSL digests for empty string and UTF-8 multibyte text ("héllo").
  assertEqual(await sha256HexUtf8(""), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  assertEqual(await sha256HexUtf8("héllo"), "3c48591d8d098a4538f5e013dfcf406e948eac4d3277b10bf614e295d6068179");

  // Multibyte UTF-8 + CRLF exact byte offsets
  const utf8Src = "const café = 1;\r\nconst alpha = 10;\r\nconst alpha = 20;\r\n";
  const baseSha = await sha256HexUtf8(utf8Src);
  const exactRes = extractRawSourceSpan(
    utf8Src,
    { kind: "quote", exact: "alpha", prefix: "const ", suffix: " = 20;", startLine: 3, endLine: 3 },
    baseSha,
    "code",
  );
  assertOk(exactRes, "expected exact UTF-8 source span");
  assertEqual(exactRes!.expandedToRawLines, false);
  const rawBytes = new TextEncoder().encode(utf8Src);
  const sliced = new TextDecoder().decode(rawBytes.slice(exactRes!.span.start_byte, exactRes!.span.end_byte));
  assertEqual(sliced, "alpha", "byte offsets must slice exact UTF-8 passage after multibyte char");
  assertEqual(exactRes!.span.line_start, 3);
  assertEqual(exactRes!.span.line_end, 3);

  // Rendered Markdown selection crossing formatting (`**strict** mode`) expands cleanly to raw lines
  const mdSrc = "# Spec\n\nAlways enable **strict** mode here.\n";
  const mdSha = await sha256HexUtf8(mdSrc);
  const mdRes = extractRawSourceSpan(
    mdSrc,
    { kind: "quote", exact: "enable strict mode", startLine: 3, endLine: 3 },
    mdSha,
    "markdown",
  );
  assertOk(mdRes, "rendered Markdown crossing formatting should expand to raw lines");
  assertEqual(mdRes!.expandedToRawLines, true);
  assertEqual(mdRes!.span.original_text, "Always enable **strict** mode here.");
  assertEqual(mdRes!.span.line_start, 3);
  assertEqual(mdRes!.span.line_end, 3);

  // Disk-state badge labels
  assertDeepEqual(formatDiskStateBadge("applied_exact"), { label: "Matches disk", tone: "ok" });
  assertDeepEqual(formatDiskStateBadge("likely_applied"), { label: "Likely on disk", tone: "ok" });
  assertDeepEqual(formatDiskStateBadge("file_changed"), { label: "File changed", tone: "warn" });
  assertEqual(formatDiskStateBadge("unchanged"), undefined);

  // Agent handoff Markdown includes POSIX single-quoted CLI commands, editable source path, & replies
  const thread: HostReviewThread = {
    id: "t1",
    kind: "suggestion",
    status: "open",
    created_by: { actor_type: "operator", actor_id: "op" },
    created_at: "2026-12-06T12:00:00Z",
    updated_at: "2026-12-06T12:00:00Z",
    anchor: { kind: "lines", start_line: 3, end_line: 3 },
    source_span: {
      base_sha256: baseSha,
      start_byte: 0,
      end_byte: 4,
      original_text: "50ms",
      line_start: 3,
      line_end: 3,
    },
    comment: "Tighten target",
    suggestion: "25ms",
    replies: [{ id: "r1", author: { actor_type: "agent", actor_id: "uid:42002", display_name: "codex" }, body: "Applied", created_at: "2026-12-06T12:01:00Z" }],
    disk_state: "unchanged",
  };
  const trickyPath = "/srv/repo/plan_$(id)_$HOME.md";
  const handoff = formatAgentHandoffMarkdown(trickyPath, "local", [thread], {
    reviewMdPath: "/var/lib/persea-terminal-reviews/local/docs/abc.review.md",
  });
  assertOk(handoff.includes(`Editable source file:** \`${trickyPath}\``), "handoff must name editable source file");
  assertOk(handoff.includes(`--path '${trickyPath}'`), "handoff CLI path must use POSIX single quotes to block shell expansion");
  assertOk(handoff.includes("--thread 't1'"), "single-thread handoff should prefill single-quoted thread id");
  assertOk(handoff.includes("{~~50ms~>25ms~~}"), "v2 handoff must include line-anchored suggestion via source_span.original_text");
  assertOk(handoff.includes("codex (uid:42002): Applied"), "v2 handoff must include verified agent ID alongside display_name");
  assertOk(handoff.includes("Generated summary (read-only)"), "handoff should label review.md read-only");

  // Regression: rendered Markdown `**one** two` on L1 must NOT bind to literal `one two` on L3!
  const paraMd = "**one** two\n\nliteral one two here\n";
  const paraSha = await sha256HexUtf8(paraMd);
  const paraRes = extractRawSourceSpan(
    paraMd,
    { kind: "quote", exact: "one two", startLine: 1, endLine: 1 },
    paraSha,
    "markdown",
  );
  assertOk(paraRes, "expected raw-line expansion on L1");
  assertEqual(paraRes!.expandedToRawLines, true, "formatted L1 must expand to L1 raw line instead of binding L3");
  assertEqual(paraRes!.span.line_start, 1);
  assertEqual(paraRes!.span.original_text, "**one** two");

  // Regression: BOM byteOffsetBase shifts exact byte offsets by 3 bytes!
  const bomRes = extractRawSourceSpan("alpha\n", { kind: "quote", exact: "alpha", startLine: 1, endLine: 1 }, paraSha, "code", 3);
  assertOk(bomRes, "expected BOM-shifted span");
  assertEqual(bomRes!.span.start_byte, 3);
  assertEqual(bomRes!.span.end_byte, 8);

  // Regression (Mermaid P1/P2): worker crash/timeout/dispose settles ALL queued jobs,
  // dispatches single-flight one job at a time, and drops aborted queued jobs before postMessage!
  {
    const palette = resolveMermaidPalette(undefined);
    let spawned = 0;
    const postedIds: number[] = [];
    const client = new MermaidPreviewClient({
      win: {} as Window,
      coldBootTimeoutMs: 60,
      jobTimeoutMs: 60,
      idleShutdownMs: 60_000,
      svgValidator: () => true,
      workerFactory: () => {
        spawned += 1;
        const workerNum = spawned;
        const fake: {
          onmessage: ((ev: MessageEvent) => void) | null;
          onerror: ((ev: Event) => void) | null;
          postMessage: (msg: { id: number; source: string }) => void;
          terminate: () => void;
        } = {
          onmessage: null,
          onerror: null,
          postMessage(msg) {
            postedIds.push(msg.id);
            if (workerNum === 1) {
              // Hang job 1 until timeout triggers resetWorker(false)
              return;
            }
            setTimeout(() => {
              fake.onmessage?.({ data: { id: msg.id, ok: true, svg: `<svg data-id="${msg.id}"></svg>` } } as MessageEvent);
            }, 5);
          },
          terminate() { /* noop */ },
        };
        return fake as unknown as Worker;
      },
    });
    const ac = new AbortController();
    const p1 = client.renderSvg("graph TD\n  A-->B", palette);
    const p2 = client.renderSvg("graph TD\n  C-->D", palette, ac.signal);
    const p3 = client.renderSvg("graph TD\n  E-->F", palette);
    // Single-flight: only job 1 should have been posted while active.
    assertEqual(postedIds.length, 1, "single-flight queue must dispatch only one job at a time");
    // Abort queued job 2 before worker 1 times out -> never sent to worker!
    ac.abort();
    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
    assertEqual(r1.ok, false, "hung job 1 must settle with timeout");
    assertEqual(r2.ok, false, "aborted queued job 2 must settle as aborted");
    assertEqual(r3.ok, true, "queued job 3 must succeed on respawned worker after job 1 timeout");
    assertEqual(postedIds.length, 2, "aborted queued job 2 must never be posted to worker");
    client.dispose();
  }
}

void runAsyncReviewV2Tests().then(() => {
  console.log("FILE_BROWSER_UNIT_PASS");
});
