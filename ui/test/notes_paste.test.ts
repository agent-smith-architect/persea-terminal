import {
  generateNoteFilename,
  NOTE_NAME_RE,
  strictAppendOnlyMerge,
} from "../src/notes_api";
import {
  convertClipboardToMarkdown,
  safeBlockFence,
  safeInlineCode,
  stripAnsiEscapes,
} from "../src/notes_paste";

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

function assertMatch(actual: string, pattern: RegExp, message?: string): void {
  if (!pattern.test(actual)) {
    throw new Error(message ?? `expected ${JSON.stringify(actual)} to match ${pattern}`);
  }
}

// 1. ANSI stripping
assertEqual(stripAnsiEscapes("\x1b[32mPASS\x1b[0m \x1b]0;title\x07ok"), "PASS ok");

// 2. Dynamic code fences & inline code spans with nested backticks
assertEqual(
  safeBlockFence("```ts\nconst x = 1;\n```", "markdown"),
  "````markdown\n```ts\nconst x = 1;\n```\n````",
);
assertEqual(safeInlineCode("`tick`"), "`` `tick` ``");
assertEqual(safeInlineCode("a``b"), "```a``b```");

// 3. Persea Terminal rich <pre> copy fixture
{
  const html = '<pre data-persea-rich-copy="true" style="font-family:JetBrains Mono"><span>\x1b[31merror:\x1b[0m failed</span>\n<span>exit 1</span></pre>';
  const res = convertClipboardToMarkdown(html, "error: failed\nexit 1");
  assertEqual(res.usedHtml, true);
  assertEqual(res.text, "```\nerror: failed\nexit 1\n```");
}

// 4. VS Code copy fixture (monospace white-space: pre div with line divs)
{
  const html = '<div style="color:#d4d4d4;font-family:Consolas, monospace;white-space:pre"><div><span>const a = 1;</span></div><div><span>const b = 2;</span></div></div>';
  const res = convertClipboardToMarkdown(html, "const a = 1;\nconst b = 2;");
  assertEqual(res.usedHtml, true);
  assertEqual(res.text, "```\nconst a = 1;\nconst b = 2;\n```");
}

// 5. GitHub rendered Markdown fixture (headings, task lists, tables, code lang, links)
{
  const html = [
    "<h2>Release Checklist</h2>",
    "<ul>",
    '<li><input type="checkbox" checked> Shipped backend</li>',
    '<li><input type="checkbox"> Verify <a href="https://example.com/pr/131">PR #131</a></li>',
    "</ul>",
    '<div class="highlight-source-ts"><pre><code class="language-ts">const ok = true;</code></pre></div>',
    "<table><thead><tr><th>Item</th><th>Status</th></tr></thead><tbody><tr><td>Notes</td><td><strong>Ready</strong></td></tr></tbody></table>",
  ].join("");
  const res = convertClipboardToMarkdown(html, "fallback");
  assertEqual(res.usedHtml, true);
  assertMatch(res.text, /^## Release Checklist/);
  assertMatch(res.text, /- \[x\] Shipped backend/);
  assertMatch(res.text, /- \[ \] Verify \[PR #131\]\(https:\/\/example\.com\/pr\/131\)/);
  assertMatch(res.text, /```ts\nconst ok = true;\n```/);
  assertMatch(res.text, /\| Item \| Status \|\n\| --- \| --- \|\n\| Notes \| \*\*Ready\*\* \|/);
}

// 6. Google Docs <b id="docs-internal-guid-..." style="font-weight:normal"> wrapper
{
  const html = '<b id="docs-internal-guid-1234" style="font-weight:normal;"><p><span>Plain intro </span><span style="font-weight:700">bold phrase</span><span> and </span><span style="font-style:italic">italic</span>.</p></b>';
  const res = convertClipboardToMarkdown(html, "Plain intro bold phrase and italic.");
  assertEqual(res.usedHtml, true);
  assertEqual(res.text, "Plain intro **bold phrase** and *italic*.");
}

// 7. Slack fixture
{
  const html = '<p>Run <span data-stringify-type="code">go test ./...</span> then check <b>logs</b>.</p>';
  const res = convertClipboardToMarkdown(html, "Run go test ./... then check logs.");
  assertEqual(res.usedHtml, true);
  assertEqual(res.text, "Run `go test ./...` then check **logs**.");
}

// 8. Malicious HTML & protocol injection safety (zero DOM/network, javascript:/data: stripped)
{
  const html = '<p>Hello <script>alert(1)</script><img src="https://evil.invalid/track.png" onerror="alert(2)" alt="pic"><svg onload="alert(3)"></svg><a href="javascript:alert(4)">Click</a> and <a href="data:text/html,boom">Data</a></p>';
  const res = convertClipboardToMarkdown(html, "Hello Click and Data");
  assertEqual(res.text.includes("alert("), false);
  assertEqual(res.text.includes("javascript:"), false);
  assertEqual(res.text.includes("data:text/html"), false);
  assertEqual(res.text.includes("evil.invalid"), false);
}

// 9. Oversized (>512 KiB) & deeply nested (>48 levels) HTML cleanly fall back to plain text
{
  const hugeHtml = "<p>" + "x".repeat(600 * 1024) + "</p>";
  const resHuge = convertClipboardToMarkdown(hugeHtml, "safe plain fallback");
  assertEqual(resHuge.usedHtml, false);
  assertEqual(resHuge.text, "safe plain fallback");

  const deepHtml = "<div>".repeat(80) + "<strong>deep</strong>" + "</div>".repeat(80);
  const resDeep = convertClipboardToMarkdown(deepHtml, "deep plain fallback");
  assertEqual(resDeep.usedHtml, false);
  assertEqual(resDeep.text, "deep plain fallback");
}

// 10. Strict append-only merge semantics
assertDeepEqual(strictAppendOnlyMerge("a", "a", "a"), { ok: true, merged: "a", kind: "identical" });
assertDeepEqual(strictAppendOnlyMerge("a", "a", "a\nb"), { ok: true, merged: "a\nb", kind: "remote_only" });
assertDeepEqual(strictAppendOnlyMerge("a", "a\nc", "a"), { ok: true, merged: "a\nc", kind: "local_only" });
// Keepalive / timeout-retry prefix subsumption must never duplicate text!
assertDeepEqual(strictAppendOnlyMerge("base\n", "base\nA\nB", "base\nA"), {
  ok: true,
  merged: "base\nA\nB",
  kind: "local_only",
});
assertDeepEqual(strictAppendOnlyMerge("base\n", "base\nA", "base\nA\nB"), {
  ok: true,
  merged: "base\nA\nB",
  kind: "remote_only",
});
// Empty base (create conflict) must NEVER concatenate two unrelated documents!
assertDeepEqual(strictAppendOnlyMerge("", "local doc", "remote doc"), { ok: false });
assertDeepEqual(strictAppendOnlyMerge("base\n", "base\nlocal", "base\nagent"), {
  ok: true,
  merged: "base\nagent\nlocal",
  kind: "append_merge",
});
assertDeepEqual(strictAppendOnlyMerge("line1\nline2", "EDITED\nline2", "line1\nline2\nagent"), { ok: false });

// 11. Filename generator matches strict broker validator
for (let i = 0; i < 20; i += 1) {
  const name = generateNoteFilename();
  assertMatch(name, NOTE_NAME_RE);
}

console.log("notes_paste & notes_api unit tests: PASS");
