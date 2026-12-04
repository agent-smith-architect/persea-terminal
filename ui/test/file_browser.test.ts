import {
  breadcrumbSegments,
  buildFileRawUrl,
  buildFileViewerUrl,
  formatByteSize,
  isMarkdownFilename,
  parseFileLineHash,
} from "../src/file_browser_view";
import { renderSafeMarkdown } from "../src/markdown_render";
import { clampDrawerWidthPct, DRAWER_DEFAULT_WIDTH_PCT, parseDrawerPrefs } from "../src/file_preview_drawer";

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
  textContent = "";
  className = "";
  href = "";
  target = "";
  rel = "";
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

// 1. URL builders & line hash parser
assertEqual(buildFileViewerUrl("local", "/srv/app.ts"), "/file?realm=local&path=%2Fsrv%2Fapp.ts");
assertEqual(buildFileViewerUrl("local", "/srv/app.ts", 12), "/file?realm=local&path=%2Fsrv%2Fapp.ts#L12");
assertEqual(buildFileViewerUrl("local", "/srv/app.ts", 12, 18), "/file?realm=local&path=%2Fsrv%2Fapp.ts#L12-L18");
assertEqual(buildFileViewerUrl("local", "/srv/app.ts", 12, 12), "/file?realm=local&path=%2Fsrv%2Fapp.ts#L12");
assertEqual(buildFileRawUrl("local", "/srv/app.ts", { download: true }), "/api/files/raw?realm=local&path=%2Fsrv%2Fapp.ts&download=1");
assertEqual(buildFileRawUrl("local", "/srv/app.ts", { inlineText: true }), "/api/files/raw?realm=local&path=%2Fsrv%2Fapp.ts&inline_text=1");

assertDeepEqual(parseFileLineHash("#L42"), { start: 42, end: 42 });
assertDeepEqual(parseFileLineHash("#L10-L25"), { start: 10, end: 25 });
assertDeepEqual(parseFileLineHash("#L10-5"), { start: 10, end: 10 });
assertEqual(parseFileLineHash("#L0"), undefined);
assertEqual(parseFileLineHash("#not-a-line"), undefined);

// 2. Formatting & root-clamped breadcrumbs
assertEqual(formatByteSize(0), "0 B");
assertEqual(formatByteSize(512), "512 B");
assertEqual(formatByteSize(2048), "2.0 KiB");
assertEqual(formatByteSize(3 * 1024 * 1024), "3.0 MiB");
assertEqual(isMarkdownFilename("README.md"), true);
assertEqual(isMarkdownFilename("notes.MARKDOWN"), true);
assertEqual(isMarkdownFilename("server.go"), false);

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

// 3. Safe Markdown rendering: blocks raw HTML & unsafe link schemes
const mdInput = [
  "# Release Notes",
  "",
  "See [docs](https://example.com/docs) and [bad](javascript:alert(1)) and [data](data:text/html,hi).",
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

const frag = renderSafeMarkdown(mdInput, fakeDoc) as unknown as FakeNode;
assertEqual(frag.findAll("script").length, 0, "raw <script> must never become an element");
assertEqual(frag.findAll("img").length, 0, "raw <img> must never become an element");
assertEqual(frag.findAll("h1").length, 1);
assertEqual(frag.findAll("h1")[0]!.textAll(), "Release Notes");
const anchors = frag.findAll("a");
assertEqual(anchors.length, 1, "only safe https:// link should render as <a>");
assertEqual(anchors[0]!.href, "https://example.com/docs");
assertEqual(anchors[0]!.rel, "noopener noreferrer");
assertEqual(anchors[0]!.target, "_blank");
assertOk(frag.textAll().includes("<script>window.__xss = 1</script>"), "raw HTML should stay visible as inert text");
assertOk(frag.textAll().includes("bad"), "blocked link label should remain readable text");
assertEqual(frag.findAll("pre").length, 1);
assertEqual(frag.findAll("blockquote").length, 1);
assertEqual(frag.findAll("li").length, 2);

// 4. Drawer preference parsing & width clamping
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
