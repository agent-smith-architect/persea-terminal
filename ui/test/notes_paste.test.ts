import {
  buildNoteAssetUrl,
  computeNoteAssetName,
  generateNoteFilename,
  NOTE_NAME_RE,
  rewriteNoteAssetLinksToAbsolute,
  sniffImageBytes,
  strictAppendOnlyMerge,
} from "../src/notes_api";
import {
  convertClipboardToMarkdown,
  isSingleImageHtml,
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
// Empty base (create conflict) must NEVER concatenate or subsume unrelated documents!
assertDeepEqual(strictAppendOnlyMerge("", "local doc", "remote doc"), { ok: false });
assertDeepEqual(strictAppendOnlyMerge("", "ab", "a"), { ok: false });
assertDeepEqual(strictAppendOnlyMerge("", "a", "ab"), { ok: false });
// Deletions & mid-doc replacements must NEVER be silently reversed by prefix checks!
assertDeepEqual(strictAppendOnlyMerge("one\ntwo", "one\ntwo\nthree", "one"), { ok: false });
assertDeepEqual(strictAppendOnlyMerge("one\ntwo", "one", "one\ntwo\nthree"), { ok: false });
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

// 12. Notes Image Paste helpers: magic-byte sniffing, Excel/Word table vs bare <img> detection,
//     URL builder, absolute-path rewrite for Composer text insert, & WebCrypto deterministic naming
{
  const pngSig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
  const jpgSig = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1]);
  const gifSig = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1, 0, 1, 0, 0, 0]);
  const webpSig = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x10, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
  const svgSig = new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'></svg>");
  assertDeepEqual(sniffImageBytes(pngSig), { ext: ".png", mime: "image/png" });
  assertDeepEqual(sniffImageBytes(jpgSig), { ext: ".jpg", mime: "image/jpeg" });
  assertDeepEqual(sniffImageBytes(gifSig), { ext: ".gif", mime: "image/gif" });
  assertDeepEqual(sniffImageBytes(webpSig), { ext: ".webp", mime: "image/webp" });
  assertEqual(sniffImageBytes(svgSig), undefined);

  assertEqual(isSingleImageHtml('<img src="https://example.com/pic.png">'), true);
  assertEqual(isSingleImageHtml('<html><body><!--StartFragment--><img src="a.png"><!--EndFragment--></body></html>'), true);
  assertEqual(isSingleImageHtml("<table><tr><td>A</td><td>1</td></tr></table>"), false);
  assertEqual(isSingleImageHtml("<p>Caption</p><img src='a.png'>"), false);
  assertEqual(isSingleImageHtml(""), false);

  const hash32 = "a".repeat(32);
  assertEqual(buildNoteAssetUrl("local", `${hash32}.png`), `/api/notes/asset?realm=local&name=${hash32}.png`);
  assertEqual(buildNoteAssetUrl("local", "../escape.png"), undefined);
  assertEqual(buildNoteAssetUrl("local", `${hash32}.svg`), undefined);

  const rewritten = rewriteNoteAssetLinksToAbsolute(
    `See ![shot](assets/${hash32}.png) and [ext](https://example.com).`,
    "/var/lib/persea-terminal-notes/local",
  );
  assertEqual(
    rewritten,
    `See ![shot](/var/lib/persea-terminal-notes/local/assets/${hash32}.png) and [ext](https://example.com).`,
  );

  // Code examples (fenced blocks, blockquoted fences, 4-space/tab indented code,
  // and inline code spans) must NOT be rewritten, while live Markdown links
  // outside code, inside regular blockquotes, and after unmatched backticks ARE.
  const withCodeExamples = [
    `Real: ![live](assets/${hash32}.png)`,
    `Inline: \`![example](assets/${hash32}.png)\` and \`\`![double](assets/${hash32}.jpg)\`\``,
    `Unmatched \` backtick still rewrites ![after](assets/${hash32}.webp)`,
    "",
    `    ![indented4](assets/${hash32}.png)`,
    `\t![indentedTab](assets/${hash32}.jpg)`,
    "# Heading",
    `    ![after-heading](assets/${hash32}.png)`,
    "---",
    `    ![after-hr](assets/${hash32}.jpg)`,
    "",
    "> ~~~",
    `> ![quoted-fence](assets/${hash32}.png)`,
    "> ~~~",
    `> Real quoted: ![quoted-live](assets/${hash32}.png)`,
    "```markdown",
    `![fenced](assets/${hash32}.png)`,
    "```",
    "~~~~",
    `![tilde](assets/${hash32}.gif)`,
    "~~~~",
    `Trailing: ![end](assets/${hash32}.png)`,
  ].join("\n");
  const expectedCodePreserved = [
    `Real: ![live](/var/lib/persea-terminal-notes/local/assets/${hash32}.png)`,
    `Inline: \`![example](assets/${hash32}.png)\` and \`\`![double](assets/${hash32}.jpg)\`\``,
    `Unmatched \` backtick still rewrites ![after](/var/lib/persea-terminal-notes/local/assets/${hash32}.webp)`,
    "",
    `    ![indented4](assets/${hash32}.png)`,
    `\t![indentedTab](assets/${hash32}.jpg)`,
    "# Heading",
    `    ![after-heading](assets/${hash32}.png)`,
    "---",
    `    ![after-hr](assets/${hash32}.jpg)`,
    "",
    "> ~~~",
    `> ![quoted-fence](assets/${hash32}.png)`,
    "> ~~~",
    `> Real quoted: ![quoted-live](/var/lib/persea-terminal-notes/local/assets/${hash32}.png)`,
    "```markdown",
    `![fenced](assets/${hash32}.png)`,
    "```",
    "~~~~",
    `![tilde](assets/${hash32}.gif)`,
    "~~~~",
    `Trailing: ![end](/var/lib/persea-terminal-notes/local/assets/${hash32}.png)`,
  ].join("\n");
  assertEqual(
    rewriteNoteAssetLinksToAbsolute(withCodeExamples, "/var/lib/persea-terminal-notes/local"),
    expectedCodePreserved,
  );

  void computeNoteAssetName(pngSig).then((computed) => {
    if (!computed || !computed.relPath.startsWith("assets/") || !computed.name.endsWith(".png")) {
      throw new Error(`unexpected computeNoteAssetName result: ${JSON.stringify(computed)}`);
    }
    console.log("notes_paste & notes_api unit tests: PASS");
  });
}
