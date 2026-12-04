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
import { clampDrawerWidthPct, DRAWER_DEFAULT_WIDTH_PCT, parseDrawerPrefs } from "../src/file_preview_drawer";
import {
  detectSyntaxLanguage,
  INITIAL_HIGHLIGHT_STATE,
  syntaxLanguageLabel,
  tokenizeLine,
} from "../src/syntax_highlight";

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
const relButtons = frag.findAll("button");
assertEqual(relButtons.length, 1, "safe relative link should render as button");
assertEqual(relButtons[0]!.className, "persea-md-rel-link");
relButtons[0]!.click();
assertDeepEqual(clickedRelative, ["./src/app.ts#L2"]);
assertOk(frag.textAll().includes("<script>window.__xss = 1</script>"), "raw HTML should stay visible as inert text");
assertOk(frag.textAll().includes("bad"), "blocked link label should remain readable text");
assertEqual(frag.findAll("pre").length, 1);
const fenceSpans = frag.findAll("pre")[0]!.findAll("span");
assertOk(fenceSpans.some((s) => s.className === "persea-tok-kw" && s.textContent === "const"), "fenced ts block should be syntax-highlighted");
assertEqual(frag.findAll("blockquote").length, 1);
assertEqual(frag.findAll("li").length, 2);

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

console.log("FILE_BROWSER_UNIT_PASS");
