import type { IBuffer, IBufferLine, IBufferCell } from "@xterm/xterm";
import type { FrozenTerminalSnapshot, FrozenTerminalRow } from "../src/frozen_terminal_snapshot";
import {
  MAX_LINK_CHARS,
  MAX_LINK_WRAP_ROWS,
  bufferLineSource,
  buildBuiltInFileUrl,
  buildFilePreviewUrl,
  frozenLineSource,
  normalizeAbsoluteDirPath,
  parseRelativePathCandidate,
  parseSafeFileUri,
  parseSafeHttpUrl,
  parseSafeLinkTarget,
  parseSafeUnixPathCandidate,
  resolveLinkAt,
  resolveOscLinkUri,
  resolveSingleSelectedLink,
  resolveSingleSelectedUrl,
  unwrapHardWrappedLinkSelection,
  type LinkSegment,
} from "../src/terminal_links";

import { RelativeFileStatVerifier, statMatchesTarget } from "../src/terminal_links_stat";

function assertEqual<T>(actual: T, expected: T, message?: string): void {
  if (actual !== expected) throw new Error(message ?? `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

function assertDeepEqual(actual: unknown, expected: unknown, message?: string): void {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error(message ?? `expected ${b}, got ${a}`);
}

type MockCellSpec = Readonly<{
  chars?: string;
  width?: number;
  invisible?: boolean;
  underline?: boolean;
  fgPalette?: number;
}>;

type MockRowSpec = Readonly<{
  isWrapped?: boolean;
  cells: readonly MockCellSpec[];
}>;

function makeBufferCell(spec: MockCellSpec | undefined): IBufferCell {
  const chars = spec?.chars ?? "";
  const width = spec?.width ?? 1;
  const inv = spec?.invisible ? 1 : 0;
  const underline = spec?.underline ? 1 : 0;
  const hasFgPalette = spec?.fgPalette !== undefined;
  const fgColor = spec?.fgPalette ?? 0;
  return {
    getWidth: () => width,
    getChars: () => chars,
    getCode: () => (chars ? chars.codePointAt(0) ?? 0 : 0),
    getFgColorMode: () => (hasFgPalette ? 1 : 0),
    getBgColorMode: () => 0,
    getFgColor: () => fgColor,
    getBgColor: () => 0,
    isBold: () => 0,
    isItalic: () => 0,
    isDim: () => 0,
    isUnderline: () => underline,
    isBlink: () => 0,
    isInverse: () => 0,
    isInvisible: () => inv,
    isStrikethrough: () => 0,
    isOverline: () => 0,
    isFgRGB: () => false,
    isBgRGB: () => false,
    isFgPalette: () => hasFgPalette,
    isBgPalette: () => false,
    isFgDefault: () => !hasFgPalette,
    isBgDefault: () => true,
    isAttributeDefault: () => !underline && !hasFgPalette && !inv,
  };
}

function makeMockBuffer(cols: number, rows: readonly MockRowSpec[]): IBuffer {
  const lines: IBufferLine[] = rows.map((row) => ({
    length: cols,
    isWrapped: row.isWrapped === true,
    getCell: (x: number) => makeBufferCell(row.cells[x]),
    translateToString: () => row.cells.map((c) => c.chars || " ").join(""),
  }));
  return {
    type: "normal",
    cursorY: 0,
    cursorX: 0,
    viewportY: 0,
    baseY: Math.max(0, rows.length - 1),
    length: rows.length,
    getLine: (y: number) => lines[y],
    getNullCell: () => makeBufferCell({}),
  };
}

function makeFrozenFromSpecs(cols: number, rows: readonly MockRowSpec[]): FrozenTerminalSnapshot {
  const frozenRows: FrozenTerminalRow[] = rows.map((row, rowIndex) => {
    let text = "";
    let copyText = "";
    const columnOffsets: number[] = [];
    const columnRanges: Array<Readonly<{ start: number; end: number }>> = [];
    let leadColumns: number[] = [];
    let leadStart = 0;
    let leadInvisible = false;

    for (let col = 0; col < cols; col += 1) {
      columnOffsets[col] = text.length;
      const cell = row.cells[col];
      if (!cell) {
        const start = text.length;
        text += " ";
        copyText += " ";
        columnRanges[col] = Object.freeze({ start, end: text.length });
        continue;
      }
      const width = cell.width ?? 1;
      if (width === 0) {
        const combining = cell.chars ?? "";
        if (combining && leadColumns.length > 0) {
          text += combining;
          copyText += leadInvisible ? " ".repeat(combining.length) : combining;
          for (const lc of leadColumns) columnRanges[lc] = Object.freeze({ start: leadStart, end: text.length });
        }
        columnRanges[col] = leadColumns.length > 0
          ? Object.freeze({ start: leadStart, end: text.length })
          : Object.freeze({ start: text.length, end: text.length });
        continue;
      }
      const chars = cell.chars || " ";
      leadStart = text.length;
      leadInvisible = cell.invisible === true;
      text += chars;
      copyText += leadInvisible ? " ".repeat(chars.length) : chars;
      leadColumns = [];
      for (let off = 0; off < width && col + off < cols; off += 1) {
        leadColumns.push(col + off);
        columnRanges[col + off] = Object.freeze({ start: leadStart, end: text.length });
      }
    }
    columnOffsets[cols] = text.length;

    let wrappedMarginCols = 0;
    const nextWrapped = rowIndex + 1 < rows.length && rows[rowIndex + 1]?.isWrapped === true;
    if (nextWrapped) {
      for (let col = cols - 1; col >= 0; col -= 1) {
        const cell = row.cells[col];
        if (cell && (cell.width ?? 1) === 1 && (cell.chars ?? "") === "" && cell.invisible !== true) {
          wrappedMarginCols += 1;
          continue;
        }
        break;
      }
    }

    return Object.freeze({
      text,
      copyText,
      isWrapped: row.isWrapped === true,
      ...(wrappedMarginCols > 0 ? { wrappedMarginCols } : {}),
      columnOffsets: Object.freeze(columnOffsets),
      columnRanges: Object.freeze(columnRanges),
    });
  });

  return Object.freeze({
    bufferType: "normal",
    columns: cols,
    rows: rows.length,
    baseY: 0,
    viewportY: 0,
    fontFamily: "monospace",
    fontSizePixels: 14,
    rowHeightPixels: 18,
    lines: Object.freeze(frozenRows),
  });
}

function asciiRow(text: string, cols: number, isWrapped = false): MockRowSpec {
  const cells: MockCellSpec[] = [];
  for (let i = 0; i < cols; i += 1) {
    const ch = i < text.length ? text[i]! : "";
    cells.push({ chars: ch, width: 1 });
  }
  return { isWrapped, cells };
}

function assertBothAdapters(
  name: string,
  cols: number,
  rows: readonly MockRowSpec[],
  row: number,
  col: number,
  expectedUrl: string | undefined,
  expectedSegments?: readonly LinkSegment[],
): void {
  const buf = makeMockBuffer(cols, rows);
  const frozen = makeFrozenFromSpecs(cols, rows);
  const fromBuffer = resolveLinkAt(bufferLineSource(buf, cols), row, col);
  const fromFrozen = resolveLinkAt(frozenLineSource(frozen), row, col);

  assertEqual(fromBuffer?.url, expectedUrl, `${name}: buffer adapter url mismatch`);
  assertEqual(fromFrozen?.url, expectedUrl, `${name}: frozen adapter url mismatch`);
  if (expectedSegments !== undefined) {
    assertDeepEqual(fromBuffer?.segments, expectedSegments, `${name}: buffer adapter segments mismatch`);
    assertDeepEqual(fromFrozen?.segments, expectedSegments, `${name}: frozen adapter segments mismatch`);
  }
}

// 1. parseSafeHttpUrl validation & rejections
assertEqual(parseSafeHttpUrl("https://example.com/a?b=1#c"), "https://example.com/a?b=1#c");
assertEqual(parseSafeHttpUrl("http://localhost:8080/health"), "http://localhost:8080/health");
assertEqual(parseSafeHttpUrl("http://[::1]:8080/api"), "http://[::1]:8080/api");
assertEqual(parseSafeHttpUrl("https://[2001:db8::1]/v1"), "https://[2001:db8::1]/v1");
assertEqual(parseSafeHttpUrl("javascript:alert(1)"), undefined);
assertEqual(parseSafeHttpUrl("data:text/html,<script>1</script>"), undefined);
assertEqual(parseSafeHttpUrl("file:///etc/passwd"), undefined);
assertEqual(parseSafeHttpUrl("blob:https://example.com/123"), undefined);
assertEqual(parseSafeHttpUrl("ftp://example.com/file"), undefined);
assertEqual(parseSafeHttpUrl("https://evil.example\\@trusted.example"), undefined);
assertEqual(parseSafeHttpUrl("https://example.com/\u0007bell"), undefined);
assertEqual(parseSafeHttpUrl("https://"), undefined);
assertEqual(parseSafeHttpUrl("https://..."), undefined);
assertEqual(parseSafeHttpUrl("https://example.com/" + "a".repeat(MAX_LINK_CHARS)), undefined);

// 2. Soft-wrapped seam URL (e.g. row 0 in history, row 1 in live)
{
  const cols = 20;
  const rows = [
    asciiRow("see https://example.", cols, false),
    asciiRow("com/runs/42/log ok  ", cols, true),
  ];
  const expectedSegments: readonly LinkSegment[] = [
    { row: 0, startCol: 4, endCol: 20 },
    { row: 1, startCol: 0, endCol: 15 },
  ];
  assertBothAdapters("seam top half", cols, rows, 0, 8, "https://example.com/runs/42/log", expectedSegments);
  assertBothAdapters("seam bottom half", cols, rows, 1, 6, "https://example.com/runs/42/log", expectedSegments);
  assertBothAdapters("before seam url", cols, rows, 0, 2, undefined);
  assertBothAdapters("after seam url", cols, rows, 1, 16, undefined);
}

// 3. Wide glyph + empty trailing margin cell before soft wrap + combining character
{
  const cols = 11;
  // Row 0: "https://a/" (cols 0..9) + empty margin cell (col 10, width 1, chars "")
  // Row 1 (isWrapped=true): wide CJK '漢' (cols 0..1) + '.t' + 'e\u0301' (combining in lead cell) + 'st'
  const row0Cells: MockCellSpec[] = [
    ..."https://a/".split("").map((chars) => ({ chars, width: 1 })),
    { chars: "", width: 1 }, // empty margin cell before wrapped wide glyph!
  ];
  const row1Cells: MockCellSpec[] = [
    { chars: "漢", width: 2 },
    { chars: "", width: 0 }, // wide trailing placeholder
    { chars: ".", width: 1 },
    { chars: "t", width: 1 },
    { chars: "e\u0301", width: 1 }, // combining acute in lead cell (real xterm layout)
    { chars: "s", width: 1 },
    { chars: "t", width: 1 },
    { chars: " ", width: 1 },
    { chars: "", width: 1 },
    { chars: "", width: 1 },
    { chars: "", width: 1 },
  ];
  const rows: MockRowSpec[] = [
    { isWrapped: false, cells: row0Cells },
    { isWrapped: true, cells: row1Cells },
  ];
  const expectedUrl = new URL("https://a/漢.te\u0301st").href;
  const expectedSegments: readonly LinkSegment[] = [
    { row: 0, startCol: 0, endCol: 10 },
    { row: 1, startCol: 0, endCol: 7 },
  ];
  assertBothAdapters("wide+margin+combining on row0", cols, rows, 0, 3, expectedUrl, expectedSegments);
  assertBothAdapters("wide+margin+combining on wide second cell", cols, rows, 1, 1, expectedUrl, expectedSegments);
  assertBothAdapters("wide+margin+combining on combining lead", cols, rows, 1, 4, expectedUrl, expectedSegments);
  assertBothAdapters("wide+margin+combining past end", cols, rows, 1, 7, undefined);
}

// 4. Concealed cells act as boundaries and never leak hidden text
{
  const cols = 30;
  const text = "https://example.com/okSECRETxx";
  const cells: MockCellSpec[] = text.split("").map((chars, i) => ({
    chars,
    width: 1,
    invisible: i >= 22 && i < 28, // "SECRET" is invisible
  }));
  const rows: MockRowSpec[] = [{ isWrapped: false, cells }];
  assertBothAdapters("concealed stops url", cols, rows, 0, 10, "https://example.com/ok", [
    { row: 0, startCol: 0, endCol: 22 },
  ]);
  assertBothAdapters("concealed cell itself not clickable", cols, rows, 0, 24, undefined);
}

// 5. Balanced parentheses, IPv6 brackets, percent escapes, trailing prose punctuation
{
  const cols = 64;
  const wikiLine = "(https://en.wikipedia.org/wiki/Foo_(bar)%20baz).";
  assertBothAdapters("balanced parens + percent", cols, [asciiRow(wikiLine, cols)], 0, 12, "https://en.wikipedia.org/wiki/Foo_(bar)%20baz", [
    { row: 0, startCol: 1, endCol: 46 },
  ]);
  const ipv6Line = "[http://[::1]:8080/status?ok=1],";
  assertBothAdapters("ipv6 brackets", cols, [asciiRow(ipv6Line, cols)], 0, 10, "http://[::1]:8080/status?ok=1", [
    { row: 0, startCol: 1, endCol: 30 },
  ]);
}

// 6. Hard-indented and boxed prose lines MUST NOT join across hard newlines
{
  const cols = 32;
  const hardIndented = [
    asciiRow("  https://ci.example/jobs       ", cols, false),
    asciiRow("  pending                       ", cols, false),
  ];
  assertBothAdapters("hard indented stays separate", cols, hardIndented, 0, 6, "https://ci.example/jobs", [
    { row: 0, startCol: 2, endCol: 25 },
  ]);
  assertBothAdapters("hard indented next line not link", cols, hardIndented, 1, 4, undefined);

  const boxed = [
    asciiRow("│ https://ci.example/jobs │     ", cols, false),
    asciiRow("│ pending                 │     ", cols, false),
  ];
  assertBothAdapters("boxed stays separate", cols, boxed, 0, 6, "https://ci.example/jobs", [
    { row: 0, startCol: 2, endCol: 25 },
  ]);
  assertBothAdapters("boxed next line not link", cols, boxed, 1, 4, undefined);
}

// 7. Over-budget row walk discards candidate instead of opening a truncated URL
{
  const cols = 20;
  const rows: MockRowSpec[] = [];
  rows.push(asciiRow("https://example.com/", cols, false));
  for (let i = 1; i <= MAX_LINK_WRAP_ROWS + 2; i += 1) {
    rows.push(asciiRow("abcdefghijklmnopqrst", cols, true));
  }
  assertBothAdapters("over-budget start truncated", cols, rows, 0, 5, undefined);
  assertBothAdapters("over-budget tail truncated", cols, rows, rows.length - 1, 5, undefined);
}

// 8. resolveSingleSelectedUrl
assertEqual(resolveSingleSelectedUrl("  <https://example.com/a(b)>.  "), "https://example.com/a(b)");
assertEqual(resolveSingleSelectedUrl("(http://[::1]:3000/test)"), "http://[::1]:3000/test");
assertEqual(resolveSingleSelectedUrl("https://a.example https://b.example"), undefined);
assertEqual(resolveSingleSelectedUrl("file:///etc/hosts"), undefined);
assertEqual(resolveSingleSelectedUrl("javascript:alert(1)"), undefined);

// 9. Box-drawing borders directly adjacent to URLs must not be swallowed
{
  const cols = 40;
  const line = "│https://example.com/runs/7│            ";
  assertBothAdapters("tight box-bordered url", cols, [asciiRow(line, cols)], 0, 10, "https://example.com/runs/7", [
    { row: 0, startCol: 1, endCol: 27 },
  ]);
}

// 10. File URI & Unix path validation + previewer URL construction
{
  const previewBase = "https://files.example.ts.net:8384/browse/open";
  assertDeepEqual(parseSafeFileUri("file:///srv/repo/src/app.ts"), { path: "/srv/repo/src/app.ts" });
  assertDeepEqual(parseSafeFileUri("file://localhost/srv/repo/notes.md#L10-L25"), { path: "/srv/repo/notes.md", line: 10, endLine: 25 });
  assertDeepEqual(parseSafeFileUri("file:///srv/repo/my%20file.ts:42:5"), { path: "/srv/repo/my file.ts", line: 42, col: 5 });
  assertEqual(parseSafeFileUri("file://evil.example/srv/repo/app.ts"), undefined);
  assertEqual(parseSafeFileUri("file:///srv/../etc/passwd"), undefined);
  assertEqual(parseSafeFileUri("file:///single"), undefined);

  assertDeepEqual(parseSafeUnixPathCandidate("/srv/repo/src/app.ts:42:9"), { path: "/srv/repo/src/app.ts", line: 42, col: 9 });
  assertDeepEqual(parseSafeUnixPathCandidate("/srv/repo/notes.md#L12-L18"), { path: "/srv/repo/notes.md", line: 12, endLine: 18 });
  assertEqual(parseSafeUnixPathCandidate("/api"), undefined);
  assertEqual(parseSafeUnixPathCandidate("//comment/line"), undefined);
  assertEqual(parseSafeUnixPathCandidate("/srv/repo/../secret.txt"), undefined);

  assertEqual(
    buildFilePreviewUrl(previewBase, { path: "/srv/repo/app.ts", line: 42, endLine: 50 }),
    "https://files.example.ts.net:8384/browse/open?path=%2Fsrv%2Frepo%2Fapp.ts&line=42&end_line=50",
  );
  assertEqual(buildFilePreviewUrl("javascript:alert(1)", { path: "/srv/repo/app.ts" }), undefined);

  // OSC 8 resolver accepts HTTP(S) always, file:// only when previewer is configured.
  assertEqual(resolveOscLinkUri("file:///srv/repo/app.ts#L5")?.url, undefined);
  const oscFile = resolveOscLinkUri("file:///srv/repo/app.ts#L5-L9", { filePreviewUrl: previewBase });
  assertEqual(oscFile?.kind, "file");
  assertEqual(oscFile?.raw, "/srv/repo/app.ts#L5-L9");
  assertEqual(oscFile?.copyText, "/srv/repo/app.ts");
  assertEqual(oscFile?.url, "https://files.example.ts.net:8384/browse/open?path=%2Fsrv%2Frepo%2Fapp.ts&line=5&end_line=9");
  assertEqual(resolveOscLinkUri("javascript:alert(1)", { filePreviewUrl: previewBase }), undefined);
  assertEqual(resolveOscLinkUri("file://evil.example/etc/passwd", { filePreviewUrl: previewBase }), undefined);

  // Soft-wrapped Unix path & box-bordered path resolve ONLY when filePreviewUrl is configured.
  const cols = 22;
  const wrappedPathRows = [
    asciiRow("see │/srv/project/sub/", cols, false),
    asciiRow("file_name.ts:42:5│ ok ", cols, true),
  ];
  const src = bufferLineSource(makeMockBuffer(cols, wrappedPathRows), cols);
  assertEqual(resolveLinkAt(src, 0, 8), undefined, "unix path must stay inactive when filePreviewUrl is unconfigured");
  const resolved = resolveLinkAt(src, 0, 8, { filePreviewUrl: previewBase });
  assertEqual(resolved?.kind, "file");
  assertEqual(resolved?.raw, "/srv/project/sub/file_name.ts:42:5");
  assertEqual(resolved?.copyText, "/srv/project/sub/file_name.ts");
  assertEqual(
    resolved?.url,
    "https://files.example.ts.net:8384/browse/open?path=%2Fsrv%2Fproject%2Fsub%2Ffile_name.ts&line=42&col=5",
  );
  assertDeepEqual(resolved?.segments, [
    { row: 0, startCol: 5, endCol: 22 },
    { row: 1, startCol: 0, endCol: 17 },
  ]);

  // False positives: relative word/path, HTTP(S) URLs, single segments must not mis-classify as file links.
  const fpCols = 64;
  const fpRow = asciiRow("rel foo/bar/baz.ts and https://example.com/a/b and /api end", fpCols);
  const fpSrc = bufferLineSource(makeMockBuffer(fpCols, [fpRow]), fpCols);
  assertEqual(resolveLinkAt(fpSrc, 0, 8, { filePreviewUrl: previewBase }), undefined, "word/path must not match /bar/baz.ts");
  const httpHit = resolveLinkAt(fpSrc, 0, 35, { filePreviewUrl: previewBase });
  assertEqual(httpHit?.kind, "url");
  assertEqual(httpHit?.url, "https://example.com/a/b");
  assertEqual(resolveLinkAt(fpSrc, 0, 52, { filePreviewUrl: previewBase }), undefined, "single segment /api must not match");

  // resolveSingleSelectedLink supports wrapped Unix paths & file:// URIs when configured.
  assertEqual(resolveSingleSelectedLink("(/srv/repo/app.ts:42)"), undefined);
  const selFile = resolveSingleSelectedLink("(/srv/repo/app.ts:42).", { filePreviewUrl: previewBase });
  assertEqual(selFile?.kind, "file");
  assertEqual(selFile?.copyText, "/srv/repo/app.ts");
  assertEqual(selFile?.url, "https://files.example.ts.net:8384/browse/open?path=%2Fsrv%2Frepo%2Fapp.ts&line=42");

  // Built-in realm file browser takes precedence over deprecated filePreviewUrl.
  assertEqual(parseSafeLinkTarget("/file?realm=local&path=%2Fsrv%2Fapp.ts#L4"), "/file?realm=local&path=%2Fsrv%2Fapp.ts#L4");
  assertEqual(parseSafeLinkTarget("/api/files/raw?realm=local"), undefined);
  assertEqual(parseSafeLinkTarget("//evil.example/file"), undefined);
  assertEqual(buildBuiltInFileUrl("local", { path: "/srv/app.ts", line: 10, endLine: 20 }), "/file?realm=local&path=%2Fsrv%2Fapp.ts#L10-L20");
  assertEqual(buildBuiltInFileUrl("../bad", { path: "/srv/app.ts" }), undefined);

  const builtInResolved = resolveLinkAt(src, 0, 8, {
    realm: "local",
    fileBrowserRealms: ["local"],
    filePreviewUrl: previewBase,
  });
  assertEqual(builtInResolved?.kind, "file");
  assertEqual(builtInResolved?.file?.realm, "local");
  assertEqual(builtInResolved?.url, "/file?realm=local&path=%2Fsrv%2Fproject%2Fsub%2Ffile_name.ts#L42");

  // Realm without file_browser falls back to external previewer if configured, or stays disabled.
  const otherRealmFallback = resolveLinkAt(src, 0, 8, {
    realm: "other",
    fileBrowserRealms: ["local"],
    filePreviewUrl: previewBase,
  });
  assertEqual(otherRealmFallback?.url, "https://files.example.ts.net:8384/browse/open?path=%2Fsrv%2Fproject%2Fsub%2Ffile_name.ts&line=42&col=5");
  assertEqual(otherRealmFallback?.file?.realm, undefined);
  assertEqual(resolveLinkAt(src, 0, 8, { realm: "other", fileBrowserRealms: ["local"] }), undefined);

  const builtInOsc = resolveOscLinkUri("file:///srv/repo/app.ts#L5-L9", { realm: "local", fileBrowserRealms: ["local"] });
  assertEqual(builtInOsc?.url, "/file?realm=local&path=%2Fsrv%2Frepo%2Fapp.ts#L5-L9");
  assertEqual(builtInOsc?.file?.realm, "local");
}

// 13. TUI hard-wrapped URLs and Unix paths (styled & unstyled) + anti-false-positive guards.
{
  function styledRow(
    parts: ReadonlyArray<Readonly<{ text: string; underline?: boolean; fgPalette?: number }>>,
    cols: number,
    isWrapped = false,
  ): MockRowSpec {
    const cells: MockCellSpec[] = [];
    for (const part of parts) {
      for (const ch of part.text) {
        cells.push({
          chars: ch,
          width: 1,
          ...(part.underline ? { underline: true } : {}),
          ...(part.fgPalette !== undefined ? { fgPalette: part.fgPalette } : {}),
        });
      }
    }
    while (cells.length < cols) cells.push({ chars: "", width: 1 });
    return { isWrapped, cells: cells.slice(0, cols) };
  }

  // 13a. Underlined TUI hard-wraps: host-dot break, hyphen-slug break, extension-dot break.
  const tuiCols = 117;
  const tuiRows: MockRowSpec[] = [
    styledRow([
      { text: "  \u2022 Master Index (start here): " },
      { text: "https://reports.example.", underline: true },
    ], tuiCols),
    styledRow([
      { text: "  " },
      { text: "org/app/project_demo/reports/index.html", underline: true },
    ], tuiCols),
    styledRow([
      { text: "  \u2022 Topic Models Explainer: " },
      { text: "https://reports.example.org/app/project_demo/reports/2026-12-02_very-long-topic-models-", underline: true },
    ], tuiCols),
    styledRow([
      { text: "  " },
      { text: "explainer/index.html", underline: true },
    ], tuiCols),
    styledRow([
      { text: "  \u2022 Deep Dive Analysis: " },
      { text: "https://reports.example.org/app/project_demo/reports/2026-12-01_deep-dive-walkthrough/index.", underline: true },
    ], tuiCols),
    styledRow([
      { text: "  " },
      { text: "html", underline: true },
    ], tuiCols),
  ];
  const tuiBufSrc = bufferLineSource(makeMockBuffer(tuiCols, tuiRows), tuiCols);

  const expected1 = "https://reports.example.org/app/project_demo/reports/index.html";
  const hit1Top = resolveLinkAt(tuiBufSrc, 0, 35);
  const hit1Bot = resolveLinkAt(tuiBufSrc, 1, 10);
  assertEqual(hit1Top?.url, expected1, "host-dot break top row must resolve full URL");
  assertEqual(hit1Bot?.url, expected1, "host-dot break continuation row must resolve full URL");
  assertDeepEqual(hit1Top?.segments, [
    { row: 0, startCol: 31, endCol: 55 },
    { row: 1, startCol: 2, endCol: 41 },
  ]);
  assertDeepEqual(hit1Bot?.segments, hit1Top?.segments);
  // Leading 2-space indent on continuation row must NOT activate the link.
  assertEqual(resolveLinkAt(tuiBufSrc, 1, 0), undefined);

  const expected2 = "https://reports.example.org/app/project_demo/reports/2026-12-02_very-long-topic-models-explainer/index.html";
  assertEqual(resolveLinkAt(tuiBufSrc, 2, 40)?.url, expected2, "hyphen break top row must resolve full URL");
  assertEqual(resolveLinkAt(tuiBufSrc, 3, 5)?.url, expected2, "hyphen break bottom row must resolve full URL");

  const expected3 = "https://reports.example.org/app/project_demo/reports/2026-12-01_deep-dive-walkthrough/index.html";
  assertEqual(resolveLinkAt(tuiBufSrc, 4, 40)?.url, expected3, "extension-dot break top row must resolve full URL");
  assertEqual(resolveLinkAt(tuiBufSrc, 5, 3)?.url, expected3, "extension-dot break bottom row must resolve full URL");

  // Frozen snapshot carries segment styles and resolves identical multi-row TUI hard wraps.
  const frozenTuiSnap: FrozenTerminalSnapshot = {
    bufferType: "normal",
    columns: tuiCols,
    rows: 2,
    baseY: 0,
    viewportY: 0,
    fontFamily: "monospace",
    fontSizePixels: 14,
    rowHeightPixels: 18,
    lines: [
      {
        text: "  \u2022 Master Index (start here): https://reports.example.",
        isWrapped: false,
        segments: [
          { text: "  \u2022 Master Index (start here): ", style: {} },
          { text: "https://reports.example.", style: { underline: true } },
        ],
      },
      {
        text: "  org/app/project_demo/reports/index.html",
        isWrapped: false,
        segments: [
          { text: "  ", style: {} },
          { text: "org/app/project_demo/reports/index.html", style: { underline: true } },
        ],
      },
    ],
  };
  const frozenTuiSrc = frozenLineSource(frozenTuiSnap);
  assertEqual(resolveLinkAt(frozenTuiSrc, 0, 35)?.url, expected1, "frozenLineSource must resolve underlined TUI hard-wrap top row");
  assertEqual(resolveLinkAt(frozenTuiSrc, 1, 12)?.url, expected1, "frozenLineSource must resolve underlined TUI hard-wrap bottom row");

  // 13b. 3-line hard-wrapped underlined URL resolves from row 0, row 1, AND row 2,
  // including when line 3 wraps right before a leading slash `/`.
  const threeCols = 60;
  const threeRows: MockRowSpec[] = [
    styledRow([{ text: "  " }, { text: "https://reports.example.org/api/v1/exports?token=0123456-", underline: true }], threeCols),
    styledRow([{ text: "  " }, { text: "789abcdef&filter=active&sort=desc&cursor=xyz9876543210-", underline: true }], threeCols),
    styledRow([{ text: "  " }, { text: "final&limit=50", underline: true }], threeCols),
  ];
  const threeSrc = bufferLineSource(makeMockBuffer(threeCols, threeRows), threeCols);
  const expectedThree = "https://reports.example.org/api/v1/exports?token=0123456-789abcdef&filter=active&sort=desc&cursor=xyz9876543210-final&limit=50";
  assertEqual(resolveLinkAt(threeSrc, 0, 10)?.url, expectedThree);
  assertEqual(resolveLinkAt(threeSrc, 1, 10)?.url, expectedThree);
  assertEqual(resolveLinkAt(threeSrc, 2, 10)?.url, expectedThree);

  const slashWrapRows: MockRowSpec[] = [
    styledRow([{ text: "  " }, { text: "https://reports.example.org/very-long-segment-alpha", underline: true }], threeCols),
    styledRow([{ text: "  " }, { text: "middle-continuation-segment-beta", underline: true }], threeCols),
    styledRow([{ text: "  " }, { text: "/tail/index.html", underline: true }], threeCols),
  ];
  const slashWrapSrc = bufferLineSource(makeMockBuffer(threeCols, slashWrapRows), threeCols);
  const expectedSlashWrap = "https://reports.example.org/very-long-segment-alphamiddle-continuation-segment-beta/tail/index.html";
  assertEqual(resolveLinkAt(slashWrapSrc, 0, 10)?.url, expectedSlashWrap);
  assertEqual(resolveLinkAt(slashWrapSrc, 2, 5)?.url, expectedSlashWrap, "3-line URL wrapping before `/` must walk backward cleanly");

  // Parenthesized & balanced-paren hard-wrapped URLs (e.g. Markdown/prose "(https://...)").
  const parenRows: MockRowSpec[] = [
    styledRow([
      { text: "  See (" },
      { text: "https://reports.example.", underline: true },
    ], tuiCols),
    styledRow([
      { text: "  " },
      { text: "org/app/index.html", underline: true },
      { text: ") for details" },
    ], tuiCols),
    styledRow([
      { text: "  Wiki " },
      { text: "https://en.wikipedia.org/wiki/Foo_(bar-", underline: true },
    ], tuiCols),
    styledRow([
      { text: "  " },
      { text: "baz)", underline: true },
    ], tuiCols),
    styledRow([
      { text: "  Done (" },
      { text: "https://example.org/finished", underline: true },
      { text: ")" },
    ], tuiCols),
    styledRow([
      { text: "  " },
      { text: "next", underline: true },
    ], tuiCols),
  ];
  const parenSrc = bufferLineSource(makeMockBuffer(tuiCols, parenRows), tuiCols);
  assertEqual(resolveLinkAt(parenSrc, 0, 12)?.url, "https://reports.example.org/app/index.html", "parenthesized hard-wrapped URL top row");
  assertEqual(resolveLinkAt(parenSrc, 1, 6)?.url, "https://reports.example.org/app/index.html", "parenthesized hard-wrapped URL bottom row");
  assertEqual(resolveLinkAt(parenSrc, 2, 12)?.url, "https://en.wikipedia.org/wiki/Foo_(bar-baz)", "balanced paren hard-wrapped URL");
  assertEqual(resolveLinkAt(parenSrc, 3, 3)?.url, "https://en.wikipedia.org/wiki/Foo_(bar-baz)", "balanced paren hard-wrapped URL bottom row");
  assertEqual(resolveLinkAt(parenSrc, 4, 12)?.url, "https://example.org/finished", "closed parenthesized URL must NOT swallow next line");

  // 13c. Colored hard-wrapped bare Unix path with trailing prose after continuation token.
  const pathCols = 90;
  const pathRows: MockRowSpec[] = [
    styledRow([{ text: "  " }, { text: "/opt/app/releases/d018501a1417f1b7c79f4c8fad6d73a6e59df5f2-", fgPalette: 12 }], pathCols),
    styledRow([
      { text: "  " },
      { text: "beb7bb5cced22eaf", fgPalette: 12 },
      { text: " activated and verified" },
    ], pathCols),
  ];
  const pathSrc = bufferLineSource(makeMockBuffer(pathCols, pathRows), pathCols);
  const fileOpts = { realm: "local", fileBrowserRealms: ["local"] };
  const pathTop = resolveLinkAt(pathSrc, 0, 10, fileOpts);
  const pathBot = resolveLinkAt(pathSrc, 1, 6, fileOpts);
  assertEqual(pathTop?.kind, "file");
  assertEqual(pathTop?.copyText, "/opt/app/releases/d018501a1417f1b7c79f4c8fad6d73a6e59df5f2-beb7bb5cced22eaf");
  assertEqual(pathBot?.copyText, pathTop?.copyText);
  assertEqual(resolveLinkAt(pathSrc, 1, 22, fileOpts), undefined, "trailing prose after wrapped path must not become part of the link");

  // 13d. Unstyled TUI hard-wrap (Claude Code / plain text overflow after hyphen or flush right edge).
  const plainCols = 60;
  const plainRows: MockRowSpec[] = [
    asciiRow("  See https://docs.example.org/guides/very-long-section-", plainCols, false),
    asciiRow("  overview/index.html for details.", plainCols, false),
  ];
  const plainSrc = bufferLineSource(makeMockBuffer(plainCols, plainRows), plainCols);
  assertEqual(resolveLinkAt(plainSrc, 0, 15)?.url, "https://docs.example.org/guides/very-long-section-overview/index.html");
  assertEqual(resolveLinkAt(plainSrc, 1, 8)?.url, "https://docs.example.org/guides/very-long-section-overview/index.html");

  // 13e. Two separate wrapped URLs touching the same middle line resolve independently.
  const dualCols = 42;
  const dualRows: MockRowSpec[] = [
    styledRow([{ text: "  " }, { text: "https://first.example.org/part-one-", underline: true }], dualCols),
    styledRow([
      { text: "  " },
      { text: "tail", underline: true },
      { text: " and " },
      { text: "https://second.example.org/x-", underline: true },
    ], dualCols),
    styledRow([{ text: "  " }, { text: "end", underline: true }], dualCols),
  ];
  const dualSrc = bufferLineSource(makeMockBuffer(dualCols, dualRows), dualCols);
  assertEqual(resolveLinkAt(dualSrc, 1, 3)?.url, "https://first.example.org/part-one-tail");
  assertEqual(resolveLinkAt(dualSrc, 1, 20)?.url, "https://second.example.org/x-end");

  // 13f. Anti-false-positive guards: must NEVER merge unrelated consecutive lines!
  const guardCols = 80;
  const sentenceRows: MockRowSpec[] = [
    asciiRow("  Read the complete architecture specification at https://example.org/spec.", guardCols, false),
    asciiRow("  Next we configure the worker pool.", guardCols, false),
    asciiRow("  Check the deployment guide at https://example.org/guide.", guardCols, false),
    asciiRow("  and then restart the daemon.", guardCols, false),
  ];
  const sentenceSrc = bufferLineSource(makeMockBuffer(guardCols, sentenceRows), guardCols);
  assertEqual(resolveLinkAt(sentenceSrc, 0, 55)?.url, "https://example.org/spec", "sentence period + capitalized prose must NOT join");
  assertEqual(resolveLinkAt(sentenceSrc, 2, 40)?.url, "https://example.org/guide", "sentence period + lowercase prose must NOT join");

  const headingRows: MockRowSpec[] = [
    styledRow([{ text: "  " }, { text: "https://example.org/first", underline: true }], guardCols),
    styledRow([{ text: "  " }, { text: "Next Section Title", underline: true }], guardCols),
    styledRow([{ text: "  " }, { text: "https://example.org/second", underline: true }], guardCols),
    styledRow([{ text: "  " }, { text: "Overview", underline: true }], guardCols),
    styledRow([{ text: "  " }, { text: "https://example.org/third", underline: true }], guardCols),
    styledRow([{ text: "  " }, { text: "https://example.org/fourth", underline: true }], guardCols),
  ];
  const headingSrc = bufferLineSource(makeMockBuffer(guardCols, headingRows), guardCols);
  assertEqual(resolveLinkAt(headingSrc, 0, 10)?.url, "https://example.org/first", "underlined multi-word heading must NOT merge");
  assertEqual(resolveLinkAt(headingSrc, 2, 10)?.url, "https://example.org/second", "short underlined URL + short heading must NOT merge");
  assertEqual(resolveLinkAt(headingSrc, 4, 10)?.url, "https://example.org/third", "adjacent underlined URLs must NOT merge");

  const coloredPathList: MockRowSpec[] = [
    styledRow([{ text: "  " }, { text: "/etc/hosts", fgPalette: 12 }], guardCols),
    styledRow([{ text: "  " }, { text: "/etc/passwd", fgPalette: 12 }], guardCols),
  ];
  const coloredListSrc = bufferLineSource(makeMockBuffer(guardCols, coloredPathList), guardCols);
  assertEqual(resolveLinkAt(coloredListSrc, 0, 5, fileOpts)?.copyText, "/etc/hosts", "adjacent colored paths must NOT merge");

  // 13g. Smart copy unwrapping helper for multi-line single-link selections.
  assertEqual(
    unwrapHardWrappedLinkSelection("https://reports.example.\n  org/app/project_demo/reports/index.html"),
    "https://reports.example.org/app/project_demo/reports/index.html",
  );
  assertEqual(
    unwrapHardWrappedLinkSelection("(https://reports.example.org/path-\n  part/index.html)"),
    "(https://reports.example.org/path-part/index.html)",
    "clipboard unwrap must preserve outer selected parens verbatim for plain/HTML parity",
  );
  assertEqual(
    resolveSingleSelectedUrl("(https://reports.example.org/path-\n  part/index.html)"),
    "https://reports.example.org/path-part/index.html",
    "resolveSingleSelectedUrl must still strip outer parens when opening wrapped URL",
  );
  assertEqual(
    resolveSingleSelectedUrl("https://reports.example.\n  org/app/index.html"),
    "https://reports.example.org/app/index.html",
  );
  assertEqual(
    unwrapHardWrappedLinkSelection("/opt/app/releases/d018501a1417f1b7c79f4c8fad6d73a6e59df5f2-\n  beb7bb5cced22eaf"),
    "/opt/app/releases/d018501a1417f1b7c79f4c8fad6d73a6e59df5f2-beb7bb5cced22eaf",
  );
  assertEqual(
    resolveSingleSelectedLink("/opt/app/releases/d018501a1417f1b7c79f4c8fad6d73a6e59df5f2-\n  beb7bb5cced22eaf", fileOpts)?.copyText,
    "/opt/app/releases/d018501a1417f1b7c79f4c8fad6d73a6e59df5f2-beb7bb5cced22eaf",
  );
  // Negative unwrapHardWrappedLinkSelection cases: must return undefined.
  assertEqual(unwrapHardWrappedLinkSelection("https://example.org/a"), undefined, "single line returns undefined");
  assertEqual(unwrapHardWrappedLinkSelection("https://example.org/a\nhttps://example.org/b"), undefined, "two separate URLs must not merge");
  assertEqual(unwrapHardWrappedLinkSelection("https://example.org/a\n\n  b"), undefined, "blank intermediate line must not merge");
  assertEqual(unwrapHardWrappedLinkSelection("/etc/hosts\n/etc/passwd"), undefined, "two separate paths must not merge");
  assertEqual(unwrapHardWrappedLinkSelection("/opt/foo\nbar"), undefined, "short non-wrapped path + word must not merge");
  assertEqual(unwrapHardWrappedLinkSelection("const x = 1;\nconst y = 2;"), undefined, "code lines must not unwrap");
}

// 14. Relative file path candidate parsing, priority, and bounded stat verifier.
{
  assertEqual(normalizeAbsoluteDirPath("/srv/repo/"), "/srv/repo");
  assertEqual(normalizeAbsoluteDirPath("/srv/my repo"), "/srv/my repo");
  assertEqual(normalizeAbsoluteDirPath("/"), "/");
  assertEqual(normalizeAbsoluteDirPath("relative/dir"), undefined);
  assertEqual(normalizeAbsoluteDirPath("/srv/../etc"), undefined);
  assertEqual(normalizeAbsoluteDirPath("//host/share"), undefined);

  // Positive relative path shapes against /srv/repo
  assertDeepEqual(
    parseRelativePathCandidate("docs/guide/example.md", "/srv/repo"),
    { path: "/srv/repo/docs/guide/example.md" },
  );
  assertDeepEqual(
    parseRelativePathCandidate("AGENTS.md", "/srv/repo"),
    { path: "/srv/repo/AGENTS.md" },
  );
  assertDeepEqual(
    parseRelativePathCandidate("Makefile", "/srv/repo"),
    { path: "/srv/repo/Makefile" },
  );
  assertDeepEqual(
    parseRelativePathCandidate("Makefile", "/"),
    { path: "/Makefile" },
  );
  assertDeepEqual(
    parseRelativePathCandidate(".gitignore", "/srv/repo"),
    { path: "/srv/repo/.gitignore" },
  );
  assertDeepEqual(
    parseRelativePathCandidate("ui/src/workspace_page.ts:42:7", "/srv/repo"),
    { path: "/srv/repo/ui/src/workspace_page.ts", line: 42, col: 7 },
  );
  assertDeepEqual(
    parseRelativePathCandidate("ui/src/app.ts#L10-L20", "/srv/repo"),
    { path: "/srv/repo/ui/src/app.ts", line: 10, endLine: 20 },
  );
  assertDeepEqual(
    parseRelativePathCandidate("ui/src/", "/srv/repo"),
    { path: "/srv/repo/ui/src", expectDir: true },
  );
  assertDeepEqual(
    parseRelativePathCandidate("src/", "/srv/repo"),
    { path: "/srv/repo/src", expectDir: true },
  );
  assertDeepEqual(
    parseRelativePathCandidate("src/app.ts/", "/srv/repo"),
    { path: "/srv/repo/src/app.ts", expectDir: true },
  );
  assertDeepEqual(
    parseRelativePathCandidate("dir/sub/..", "/srv/repo"),
    { path: "/srv/repo/dir" },
  );
  assertDeepEqual(
    parseRelativePathCandidate("./notes.md", "/srv/repo"),
    { path: "/srv/repo/notes.md" },
  );
  assertDeepEqual(
    parseRelativePathCandidate("../README", "/srv/repo/ui"),
    { path: "/srv/repo/README" },
  );
  assertDeepEqual(
    parseRelativePathCandidate("src/app.ts", "/srv/my repo"),
    { path: "/srv/my repo/src/app.ts" },
  );

  // Negative cases: domains, prose pairs/triples, protocols, dates, ratios, semvers, escapes, invalid anchors
  for (const rejected of [
    "example.io",
    "example.com",
    "docs.example.org",
    "example.com/docs/app.ts",
    "www.example.org/readme.md",
    "and/or",
    "ui/ux",
    "ci/cd",
    "read/write",
    "true/false",
    "yes/no/maybe",
    "HTTP/1.1",
    "TLS/1.3",
    "2026/12/06",
    "17/17",
    "v0.1.57",
    "0.1.58",
    "1.2.3",
    "./",
    "../",
    "../..",
    "../../../escape.txt",
    "a.md:1000001",
    "a.md:10:1000001",
    "src/:10",
    "FOO=bar/baz.ts",
    "user@host.md",
    "-flag.ts",
    "plainword",
    ".hidden",
    "/abs/path.ts",
    "https://example.org/docs/spec.md",
  ]) {
    assertEqual(parseRelativePathCandidate(rejected, "/srv/repo"), undefined, `must reject non-relative token: ${rejected}`);
  }

  // Buffer-level resolution with wrappers, priority, non-ASCII/special-char boundaries, and non-stitching
  const relOpts = {
    realm: "local",
    fileBrowserRealms: ["local"],
    panePath: "/srv/repo",
  };
  const proseLine = "Missing spec (docs/guide/spec.md, routed from AGENTS.md) in ui/src/ & example.io and/or HTTP/1.1";
  const edgeLine = "Check c++/src/main.cc and café/src/app.ts and dir/sub/.., plus ui/src/app.ts:42:7 and yes/no/maybe";
  const cols = Math.max(proseLine.length, edgeLine.length) + 4;
  const proseBuf = makeMockBuffer(cols, [
    { cells: [...proseLine].map((ch) => ({ chars: ch })) },
    { cells: [..."https://example.org/docs/spec.md /srv/other/app.ts"].map((ch) => ({ chars: ch })) },
    { cells: [..."docs/first.md"].map((ch) => ({ chars: ch })) },
    { cells: [..."docs/second.md"].map((ch) => ({ chars: ch })) },
    { cells: [...edgeLine].map((ch) => ({ chars: ch })) },
  ]);
  const proseSrc = bufferLineSource(proseBuf, cols);

  const specHit = resolveLinkAt(proseSrc, 0, proseLine.indexOf("guide"), relOpts);
  assertEqual(specHit?.kind, "file");
  assertEqual(specHit?.relative, true);
  assertEqual(specHit?.relativeText, "docs/guide/spec.md");
  assertEqual(specHit?.file?.path, "/srv/repo/docs/guide/spec.md");
  assertEqual(specHit?.raw, "/srv/repo/docs/guide/spec.md");
  assertEqual(specHit?.segments[0]?.startCol, proseLine.indexOf("docs/guide/spec.md"), "must exclude leading paren");
  assertEqual(specHit?.segments[0]?.endCol, proseLine.indexOf("docs/guide/spec.md") + "docs/guide/spec.md".length, "must exclude trailing comma");

  const agentsHit = resolveLinkAt(proseSrc, 0, proseLine.indexOf("AGENTS.md") + 2, relOpts);
  assertEqual(agentsHit?.file?.path, "/srv/repo/AGENTS.md");
  assertEqual(agentsHit?.relative, true);

  const dirHit = resolveLinkAt(proseSrc, 0, proseLine.indexOf("ui/src/") + 3, relOpts);
  assertEqual(dirHit?.file?.path, "/srv/repo/ui/src");
  assertEqual(dirHit?.file?.expectDir, true);
  assertEqual(dirHit?.relative, true);

  // Absolute-path recognizer must not steal `/src/...` out of `c++/src/main.cc` or `café/src/app.ts`
  const cppHit = resolveLinkAt(proseSrc, 4, edgeLine.indexOf("main.cc"), relOpts);
  assertEqual(cppHit?.relative, true);
  assertEqual(cppHit?.file?.path, "/srv/repo/c++/src/main.cc");
  const cafeHit = resolveLinkAt(proseSrc, 4, edgeLine.indexOf("app.ts"), relOpts);
  assertEqual(cafeHit?.relative, true);
  assertEqual(cafeHit?.file?.path, "/srv/repo/café/src/app.ts");
  // Terminal `/..` preserved through punctuation trimming
  const dotDotHit = resolveLinkAt(proseSrc, 4, edgeLine.indexOf("dir/sub/..") + 4, relOpts);
  assertEqual(dotDotHit?.relative, true);
  assertEqual(dotDotHit?.file?.path, "/srv/repo/dir");
  // Built-in file link label aligns with line-only drawer navigation (no misleading `:col`)
  const lineColHit = resolveLinkAt(proseSrc, 4, edgeLine.indexOf("ui/src/app.ts:42:7") + 8, relOpts);
  assertEqual(lineColHit?.raw, "/srv/repo/ui/src/app.ts:42");
  assertEqual(lineColHit?.file?.col, undefined);
  // Multi-word prose slash chains rejected
  assertEqual(resolveLinkAt(proseSrc, 4, edgeLine.indexOf("yes/no/maybe") + 4, relOpts), undefined);

  // Zero false positives in prose
  assertEqual(resolveLinkAt(proseSrc, 0, proseLine.indexOf("example.io") + 3, relOpts), undefined, "example.io must not resolve");
  assertEqual(resolveLinkAt(proseSrc, 0, proseLine.indexOf("and/or") + 2, relOpts), undefined, "and/or must not resolve");
  assertEqual(resolveLinkAt(proseSrc, 0, proseLine.indexOf("HTTP/1.1") + 3, relOpts), undefined, "HTTP/1.1 must not resolve");

  // Strict priority: URL and absolute path beat relative matching
  const urlHit = resolveLinkAt(proseSrc, 1, 25, relOpts);
  assertEqual(urlHit?.kind, "url");
  assertEqual(urlHit?.relative, undefined);
  const absHit = resolveLinkAt(proseSrc, 1, 40, relOpts);
  assertEqual(absHit?.kind, "file");
  assertEqual(absHit?.file?.path, "/srv/other/app.ts");
  assertEqual(absHit?.relative, undefined);

  // Adjacent lines must never stitch relative paths
  assertEqual(resolveLinkAt(proseSrc, 2, 5, relOpts)?.file?.path, "/srv/repo/docs/first.md");
  assertEqual(resolveLinkAt(proseSrc, 3, 5, relOpts)?.file?.path, "/srv/repo/docs/second.md");

  // Without built-in fileBrowserRealms or panePath, relative paths stay disabled
  assertEqual(resolveLinkAt(proseSrc, 0, proseLine.indexOf("AGENTS.md") + 2, { realm: "local", fileBrowserRealms: ["local"] }), undefined);
  assertEqual(resolveLinkAt(proseSrc, 0, proseLine.indexOf("AGENTS.md") + 2, { filePreviewUrl: "https://preview.example/open", panePath: "/srv/repo" }), undefined);

  // Selected relative path resolution (including matched single quotes and trailing comma)
  const selRel = resolveSingleSelectedLink("`ui/src/app.ts:15`", relOpts);
  assertEqual(selRel?.kind, "file");
  assertEqual(selRel?.relative, true);
  assertEqual(selRel?.file?.path, "/srv/repo/ui/src/app.ts");
  assertEqual(selRel?.file?.line, 15);
  assertEqual(resolveSingleSelectedLink("'src/app.ts'", relOpts)?.file?.path, "/srv/repo/src/app.ts");
  assertEqual(resolveSingleSelectedLink("'src/app.ts',", relOpts)?.file?.path, "/srv/repo/src/app.ts");
  assertEqual(resolveSingleSelectedLink("dir/sub/..", relOpts)?.file?.path, "/srv/repo/dir");
}

// 15. RelativeFileStatVerifier: typed results, bounded LRU cache, single-flight,
// concurrency cap, action priority, 429/5xx non-cached, and non-stranding clear().
async function runStatVerifierTests(): Promise<void> {
  let now = 1_000;
  let calls = 0;
  let active = 0;
  let maxActive = 0;
  const startedUrls: string[] = [];
  const pending: Array<{ url: string; resolve: () => void }> = [];
  const verifier = new RelativeFileStatVerifier({
    maxEntries: 2,
    hitTtlMs: 1_000,
    missTtlMs: 500,
    maxConcurrent: 2,
    now: () => now,
    fetcher: async (url, init) => {
      calls += 1;
      active += 1;
      startedUrls.push(url);
      maxActive = Math.max(maxActive, active);
      await new Promise<void>((resolve) => {
        const entry = { url, resolve };
        pending.push(entry);
        init.signal?.addEventListener("abort", () => resolve(), { once: true });
      });
      active -= 1;
      if (init.signal?.aborted) throw new DOMException("aborted", "AbortError");
      if (url.includes("missing")) return { ok: false, status: 404 };
      if (url.includes("forbidden")) return { ok: false, status: 403 };
      if (url.includes("ratelimit")) return { ok: false, status: 429 };
      if (url.includes("outage")) return { ok: false, status: 503 };
      if (url.includes("folder")) return { ok: true, status: 200, json: async () => ({ kind: "dir" }) };
      return { ok: true, status: 200, json: async () => ({ kind: "file" }) };
    },
  });

  // Single-flight dedupe + concurrency cap <= 2
  const p1 = verifier.verify("local", "/srv/repo/a.md", { priority: "action" });
  const p1Dup = verifier.verify("local", "/srv/repo/a.md", { priority: "hover" });
  const p2 = verifier.verify("local", "/srv/repo/missing.md", { priority: "action" });
  const p3 = verifier.verify("local", "/srv/repo/folder", { priority: "action" });
  assertEqual(calls, 2, "concurrency cap must hold 3rd distinct stat queued");
  assertEqual(maxActive, 2);
  pending.shift()!.resolve();
  assertEqual(await p1, "file");
  assertEqual(await p1Dup, "file");
  pending.shift()!.resolve();
  assertEqual(await p2, "missing");
  await new Promise((r) => setTimeout(r, 0));
  assertEqual(calls, 3, "queued 3rd request runs once slot frees");
  pending.shift()!.resolve();
  assertEqual(await p3, "dir");

  // Directory-intent matching
  assertEqual(statMatchesTarget("file", true), false, "trailing-slash dir candidate must not match regular file");
  assertEqual(statMatchesTarget("dir", true), true);
  assertEqual(statMatchesTarget("file", false), true);

  // Cache hit + LRU eviction (maxEntries=2 evicted a.md when folder landed)
  assertEqual(verifier.peek("local", "/srv/repo/folder"), "dir");
  assertEqual(verifier.peek("local", "/srv/repo/missing.md"), "missing");
  assertEqual(verifier.peek("local", "/srv/repo/a.md"), undefined, "oldest entry must be LRU evicted");

  // Ordinary caller joins an in-flight forced verification instead of reading stale cached miss
  let missingCallsBefore = calls;
  const pForced = verifier.verify("local", "/srv/repo/missing.md", { bypassMissCache: true, priority: "action" });
  const pJoiner = verifier.verify("local", "/srv/repo/missing.md", { priority: "hover" });
  assertEqual(calls, missingCallsBefore + 1, "bypassMissCache starts one fresh stat; hover joins it");
  pending.shift()!.resolve();
  assertEqual(await pForced, "missing");
  assertEqual(await pJoiner, "missing");

  // Miss TTL expiry
  now += 600;
  assertEqual(verifier.peek("local", "/srv/repo/missing.md"), undefined, "miss TTL expired");
  assertEqual(verifier.peek("local", "/srv/repo/folder"), "dir", "hit TTL still valid");

  // 429 and 503 outages must NOT cache as misses, whereas 403 caches forbidden
  const pRate = verifier.verify("local", "/srv/repo/ratelimit.md");
  const pOut = verifier.verify("local", "/srv/repo/outage.md");
  await new Promise((r) => setTimeout(r, 0));
  pending.shift()!.resolve();
  pending.shift()!.resolve();
  assertEqual(await pRate, "error");
  assertEqual(await pOut, "error");
  assertEqual(verifier.peek("local", "/srv/repo/ratelimit.md"), undefined, "429 must not be cached as miss");
  assertEqual(verifier.peek("local", "/srv/repo/outage.md"), undefined, "5xx must not be cached as miss");

  const pForb = verifier.verify("local", "/srv/repo/forbidden.md");
  await new Promise((r) => setTimeout(r, 0));
  pending.shift()!.resolve();
  assertEqual(await pForb, "forbidden");
  assertEqual(verifier.peek("local", "/srv/repo/forbidden.md"), "forbidden");

  // clear() while active AND queued requests exist settles EVERY promise to "aborted" (zero stranded promises)
  const pAct1 = verifier.verify("local", "/srv/repo/active1.md", { priority: "action" });
  const pAct2 = verifier.verify("local", "/srv/repo/active2.md", { priority: "action" });
  const pQueued = verifier.verify("local", "/srv/repo/queued.md", { priority: "action" });
  verifier.clear();
  const [rAct1, rAct2, rQueued] = await Promise.all([pAct1, pAct2, pQueued]);
  assertEqual(rAct1, "aborted");
  assertEqual(rAct2, "aborted");
  assertEqual(rQueued, "aborted");
  assertEqual(verifier.peek("local", "/srv/repo/folder"), undefined);
  pending.length = 0;

  // Explicit action priority jumps ahead of queued hover probe
  const seqVerifier = new RelativeFileStatVerifier({
    maxConcurrent: 1,
    now: () => now,
    fetcher: async (url) => {
      startedUrls.push(url);
      await new Promise<void>((resolve) => pending.push({ url, resolve }));
      return { ok: true, status: 200, json: async () => ({ kind: "file" }) };
    },
  });
  startedUrls.length = 0;
  const pHold = seqVerifier.verify("local", "/srv/repo/hold.md", { priority: "hover" });
  const pHoverQueued = seqVerifier.verify("local", "/srv/repo/hover-wait.md", { priority: "hover" });
  const pActionPriority = seqVerifier.verify("local", "/srv/repo/click-now.md", { priority: "action" });
  pending.shift()!.resolve();
  assertEqual(await pHold, "file");
  await new Promise((r) => setTimeout(r, 0));
  assertEqual(startedUrls[1]?.includes("click-now.md"), true, "explicit action must start ahead of queued hover");
  pending.shift()!.resolve();
  assertEqual(await pActionPriority, "file");
  await new Promise((r) => setTimeout(r, 0));
  pending.shift()!.resolve();
  assertEqual(await pHoverQueued, "file");

  console.log("TERMINAL_LINKS_UNIT_PASS");
}

void runStatVerifierTests().catch((err) => {
  console.error(err);
  throw err;
});
