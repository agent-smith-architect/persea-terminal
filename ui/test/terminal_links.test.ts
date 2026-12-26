import type { IBuffer, IBufferLine, IBufferCell } from "@xterm/xterm";
import type { FrozenTerminalSnapshot, FrozenTerminalRow } from "../src/frozen_terminal_snapshot";
import {
  LinkHoverCellCache,
  MAX_LINK_CHARS,
  MAX_LINK_WRAP_ROWS,
  bufferLineSource,
  buildBuiltInFileUrl,
  buildFilePreviewUrl,
  frozenLineSource,
  normalizeAbsoluteDirPath,
  parseHomePathCandidate,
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
  type LinkHoverCacheKey,
  type LinkSegment,
} from "../src/terminal_links";

import { RelativeFileStatVerifier, statMatchesTarget } from "../src/terminal_links_stat";
import { ensureRealmHomeDirLoaded, getRealmHomeDir, resetRealmHomeDirCache } from "../src/realm_home_dirs";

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
  fgRgb?: number;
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
  const hasFgRgb = spec?.fgRgb !== undefined;
  const hasFgPalette = !hasFgRgb && spec?.fgPalette !== undefined;
  const fgColor = hasFgRgb ? spec!.fgRgb! : (spec?.fgPalette ?? 0);
  return {
    getWidth: () => width,
    getChars: () => chars,
    getCode: () => (chars ? chars.codePointAt(0) ?? 0 : 0),
    getFgColorMode: () => (hasFgRgb ? 2 : hasFgPalette ? 1 : 0),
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
    isFgRGB: () => hasFgRgb,
    isBgRGB: () => false,
    isFgPalette: () => hasFgPalette,
    isBgPalette: () => false,
    isFgDefault: () => !hasFgPalette && !hasFgRgb,
    isBgDefault: () => true,
    isAttributeDefault: () => !underline && !hasFgPalette && !hasFgRgb && !inv,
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

  // Bracketed compact agent ref: trailing `]` after metadata_json path strips cleanly.
  const refLine = "[tmux=work agent=antigravity name=Terminal handle=ag_k7v2aaab metadata_json=/var/lib/persea-terminal-staging/local/file-1234.json]";
  const refSrc = bufferLineSource(makeMockBuffer(refLine.length, [asciiRow(refLine, refLine.length)]), refLine.length);
  const pathStart = refLine.indexOf("/var/lib/");
  const refResolved = resolveLinkAt(refSrc, 0, pathStart + 10, { filePreviewUrl: previewBase });
  assertEqual(refResolved?.kind, "file");
  assertEqual(refResolved?.raw, "/var/lib/persea-terminal-staging/local/file-1234.json");
  assertEqual(refResolved?.copyText, "/var/lib/persea-terminal-staging/local/file-1234.json");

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
    parts: ReadonlyArray<Readonly<{ text: string; underline?: boolean; fgPalette?: number; fgRgb?: number }>>,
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
          ...(part.fgRgb !== undefined ? { fgRgb: part.fgRgb } : {}),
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

  // 13c2. Template extension (.j2) joins across a dot-wrap AND terminates at the right margin without swallowing next-line prose.
  const j2Line = "  /srv/provision/roles/app/templates/service.json.j2";
  const j2Cols = j2Line.length;
  const j2Rows: MockRowSpec[] = [
    asciiRow(j2Line, j2Cols, false),
    asciiRow("  v2_rendered cleanly", j2Cols, false),
  ];
  const j2Src = bufferLineSource(makeMockBuffer(j2Cols, j2Rows), j2Cols);
  const j2Hit = resolveLinkAt(j2Src, 0, 20, fileOpts);
  assertEqual(j2Hit?.kind, "file");
  assertEqual(j2Hit?.copyText, "/srv/provision/roles/app/templates/service.json.j2");
  assertEqual(resolveLinkAt(j2Src, 1, 5, fileOpts), undefined, "next-line token after flush .j2 path must not be swallowed");

  const j2DotLine = "  /srv/provision/roles/app/templates/service.json.";
  const j2DotCols = j2DotLine.length;
  const j2DotRows: MockRowSpec[] = [
    asciiRow(j2DotLine, j2DotCols, false),
    asciiRow("  j2 rendered cleanly", j2DotCols, false),
  ];
  const j2DotSrc = bufferLineSource(makeMockBuffer(j2DotCols, j2DotRows), j2DotCols);
  assertEqual(resolveLinkAt(j2DotSrc, 0, 20, fileOpts)?.copyText, "/srv/provision/roles/app/templates/service.json.j2");
  assertEqual(resolveLinkAt(j2DotSrc, 1, 2, fileOpts)?.copyText, "/srv/provision/roles/app/templates/service.json.j2");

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

  // Style discontinuities near the right margin (prevEndCol >= cols - 4) must NEVER
  // fall through into unstyled Gate 3 heuristics and swallow prose or em-dashes.
  const marginCols = 117;
  const exactMarginUrl = "https://reports.example.org/app/project_demo_tok1234/reports/2026-01-01_sample-report-layout-overview/index.html";
  assertEqual(2 + exactMarginUrl.length, marginCols - 3, "fixture URL ends at cols - 3 (114/117)");
  const prPrefix = "  All 17 checks on PR #137 ";
  const prMarginUrl = "https://github.com/example-org/example-terminal-repo-demo/pull/137/checks/889900112233";
  assertEqual(prPrefix.length + prMarginUrl.length, marginCols - 4, "PR URL fixture ends at cols - 4 (113/117)");

  const styleGuardRows: MockRowSpec[] = [
    // 0-1: Underlined URL at cols - 3 followed by unstyled em-dash prose clause
    styledRow([{ text: "  " }, { text: exactMarginUrl, underline: true }], marginCols),
    styledRow([{ text: "  \u2014 Section 3 now includes the full overview and attribution." }], marginCols),
    // 2-3: Underlined URL at cols - 3 followed by unstyled lowercase conjunction
    styledRow([{ text: "  " }, { text: exactMarginUrl, underline: true }], marginCols),
    styledRow([{ text: "  and clarified metrics across the index." }], marginCols),
    // 4-5: Underlined extensionless PR URL at cols - 4 (113/117) followed by unstyled lowercase verb
    styledRow([
      { text: prPrefix },
      { text: prMarginUrl, underline: true },
    ], marginCols),
    styledRow([{ text: "  passed. Merging and publishing the release next." }], marginCols),
    // 6-7: Colored URL at cols - 3 followed by unstyled prose
    styledRow([{ text: "  " }, { text: exactMarginUrl, fgPalette: 12 }], marginCols),
    styledRow([{ text: "  and verified live." }], marginCols),
    // 8-9: Underlined URL at cols - 3 followed by underlined multi-word lowercase heading
    styledRow([{ text: "  " }, { text: exactMarginUrl, underline: true }], marginCols),
    styledRow([{ text: "  " }, { text: "v2 release notes", underline: true }], marginCols),
    // 10-11: Unstyled URL at cols - 3 followed by underlined word
    styledRow([{ text: "  " }, { text: exactMarginUrl }], marginCols),
    styledRow([{ text: "  " }, { text: "details", underline: true }], marginCols),
    // 12-13: Underlined URL with fgPalette 12 followed by underlined word with different fgPalette 9
    styledRow([{ text: "  " }, { text: exactMarginUrl, underline: true, fgPalette: 12 }], marginCols),
    styledRow([{ text: "  " }, { text: "extra", underline: true, fgPalette: 9 }], marginCols),
    // 14-15: Genuine underlined wrap ending in a digit before sentence period (`pull/12\n  3. Next`)
    styledRow([
      { text: "  See the complete release notes on PR " },
      { text: "https://github.com/example-org/example-terminal-repo-demo-long-name/pull/12", underline: true },
    ], marginCols),
    styledRow([
      { text: "  " },
      { text: "3", underline: true },
      { text: ". Next we deploy live." },
    ], marginCols),
    // 16-17: Colored URL with fgPalette 196 (#ff0000) followed by RGB 0xff0000 continuation (distinct SGR identities)
    styledRow([{ text: "  " }, { text: exactMarginUrl, fgPalette: 196 }], marginCols),
    styledRow([{ text: "  " }, { text: "extra", fgRgb: 0xff0000 }], marginCols),
    // 18-19: Colored URL at cols - 3 followed by same-color `v2 release notes` prose (must NOT fall through)
    styledRow([{ text: "  " }, { text: exactMarginUrl, fgPalette: 12 }], marginCols),
    styledRow([{ text: "  " }, { text: "v2 release notes", fgPalette: 12 }], marginCols),
  ];
  const styleGuardSrc = bufferLineSource(makeMockBuffer(marginCols, styleGuardRows), marginCols);
  const emDashHit = resolveLinkAt(styleGuardSrc, 0, 20);
  assertEqual(emDashHit?.url, exactMarginUrl, "underlined URL at margin must NOT swallow em-dash on next row");
  assertEqual(emDashHit?.segments.length, 1);
  assertEqual(resolveLinkAt(styleGuardSrc, 1, 2), undefined, "clicking unstyled em-dash on next row must NOT walk back into underlined URL");

  const andHit = resolveLinkAt(styleGuardSrc, 2, 20);
  assertEqual(andHit?.url, exactMarginUrl, "underlined URL at margin must NOT swallow lowercase prose on next row");
  assertEqual(andHit?.segments.length, 1);
  assertEqual(resolveLinkAt(styleGuardSrc, 3, 2), undefined, "clicking unstyled prose word on next row must NOT walk back into underlined URL");

  assertEqual(
    resolveLinkAt(styleGuardSrc, 4, 40)?.url,
    prMarginUrl,
    "underlined extensionless URL at cols - 4 (113/117) must NOT swallow `passed.`",
  );
  assertEqual(resolveLinkAt(styleGuardSrc, 6, 20)?.url, exactMarginUrl, "colored URL at margin must NOT swallow unstyled prose");
  assertEqual(resolveLinkAt(styleGuardSrc, 8, 20)?.url, exactMarginUrl, "underlined URL at margin must NOT swallow underlined multi-word heading");
  assertEqual(resolveLinkAt(styleGuardSrc, 10, 20)?.url, exactMarginUrl, "unstyled URL at margin must NOT swallow underlined token");
  assertEqual(resolveLinkAt(styleGuardSrc, 12, 20)?.url, exactMarginUrl, "underlined URL with distinct fg color must NOT merge across color change");
  assertEqual(
    resolveLinkAt(styleGuardSrc, 14, 40)?.url,
    "https://github.com/example-org/example-terminal-repo-demo-long-name/pull/123",
    "genuine underlined digit wrap before `. Next` must still resolve",
  );
  assertEqual(
    resolveLinkAt(styleGuardSrc, 16, 20)?.url,
    exactMarginUrl,
    "palette-196 URL must NOT merge with RGB-0xff0000 token despite identical CSS color",
  );
  assertEqual(
    resolveLinkAt(styleGuardSrc, 18, 20)?.url,
    exactMarginUrl,
    "colored URL at margin must NOT swallow same-color `v2 release notes` prose",
  );

  // Frozen snapshot parity for underlined margin URL followed by unstyled em-dash,
  // AND palette-196 vs RGB-0xff0000 `fgKey` identity parity with live xterm buffer.
  const frozenMarginSnap: FrozenTerminalSnapshot = {
    bufferType: "normal",
    columns: marginCols,
    rows: 4,
    baseY: 0,
    viewportY: 0,
    fontFamily: "monospace",
    fontSizePixels: 14,
    rowHeightPixels: 18,
    lines: [
      {
        text: `  ${exactMarginUrl}`,
        isWrapped: false,
        segments: [
          { text: "  ", style: {} },
          { text: exactMarginUrl, style: { underline: true } },
        ],
      },
      {
        text: "  \u2014 Section 3 now includes the full overview.",
        isWrapped: false,
        segments: [
          { text: "  \u2014 Section 3 now includes the full overview.", style: {} },
        ],
      },
      {
        text: `  ${exactMarginUrl}`,
        isWrapped: false,
        segments: [
          { text: "  ", style: {} },
          { text: exactMarginUrl, style: { foreground: "#ff0000", fgKey: "p:196" } },
        ],
      },
      {
        text: "  extra",
        isWrapped: false,
        segments: [
          { text: "  ", style: {} },
          { text: "extra", style: { foreground: "#ff0000", fgKey: "r:16711680" } },
        ],
      },
    ],
  };
  const frozenMarginSrc = frozenLineSource(frozenMarginSnap);
  assertEqual(resolveLinkAt(frozenMarginSrc, 0, 20)?.url, exactMarginUrl, "frozenLineSource must not swallow unstyled em-dash");
  assertEqual(resolveLinkAt(frozenMarginSrc, 1, 2), undefined, "frozenLineSource must not walk back from unstyled em-dash");
  assertEqual(
    resolveLinkAt(frozenMarginSrc, 2, 20)?.url,
    exactMarginUrl,
    "frozenLineSource must match live buffer on palette-196 vs RGB-0xff0000 fgKey distinction",
  );

  // Inverse-video default-foreground parity: an inverse-video underlined URL
  // (where rendered CSS foreground becomes theme background, yet fgKey is explicitly
  // empty `""`) followed by a normally underlined continuation must resolve identically
  // across live buffer and frozen snapshot.
  const invUrlPart1 = "https://example.org/inverse-wrap-url-reaching-wrap-column/part-";
  const invUrlPart2 = "tail/index.html";
  const invFrozenSnap: FrozenTerminalSnapshot = {
    bufferType: "normal",
    columns: 80,
    rows: 2,
    baseY: 0,
    viewportY: 0,
    fontFamily: "monospace",
    fontSizePixels: 14,
    rowHeightPixels: 18,
    lines: [
      {
        text: `  ${invUrlPart1}`,
        isWrapped: false,
        segments: [
          { text: "  ", style: { fgKey: "" } },
          { text: invUrlPart1, style: { foreground: "#0b0f14", background: "#e6edf3", fgKey: "", inverse: true, underline: true } },
        ],
      },
      {
        text: `  ${invUrlPart2}`,
        isWrapped: false,
        segments: [
          { text: "  ", style: { fgKey: "" } },
          { text: invUrlPart2, style: { fgKey: "", underline: true } },
        ],
      },
    ],
  };
  const invFrozenSrc = frozenLineSource(invFrozenSnap);
  assertEqual(
    resolveLinkAt(invFrozenSrc, 0, 10)?.url,
    `${invUrlPart1}${invUrlPart2}`,
    "frozen inverse-video default-fg underlined URL must match live parity via explicit empty fgKey",
  );

  // Unstyled Gate 3 anti-false-positives + preserved genuine unstyled wraps.
  const jsMarginUrl = "https://reports.example.org/app/project_demo_tok1234/reports/2026-01-01_sample-report-layout-overview/src/app.js";
  const tsMarginUrl = "https://reports.example.org/app/project_demo_tok1234/reports/2026-01-01_sample-report-layout-overview/src/app.ts";
  assertEqual(2 + jsMarginUrl.length, marginCols - 3, "jsMarginUrl ends at cols - 3 (114/117)");
  assertEqual(2 + tsMarginUrl.length, marginCols - 3, "tsMarginUrl ends at cols - 3 (114/117)");
  const flushSlashUrl = "https://reports.example.org/app/project_demo_tok1234/reports/2026-01-01_sample-report-layout-overview/guide/v100/";
  assertEqual(2 + flushSlashUrl.length, marginCols - 2, "flushSlashUrl ends at cols - 2 (115/117)");

  const unstyledGuardRows: MockRowSpec[] = [
    // 0-1: Unstyled complete .html at cols - 3 + em-dash
    asciiRow(`  ${exactMarginUrl}`, marginCols, false),
    asciiRow("  \u2014 Section 3 details", marginCols, false),
    // 2-3: Unstyled complete .html at cols - 3 + lowercase prose
    asciiRow(`  ${exactMarginUrl}`, marginCols, false),
    asciiRow("  and clarified metrics across the index", marginCols, false),
    // 4-5: Unstyled complete .html at cols - 3 + parenthetical metadata
    asciiRow(`  ${exactMarginUrl}`, marginCols, false),
    asciiRow("  (HTTP 200, comments=1)", marginCols, false),
    // 6-7: Unstyled complete .html at cols - 3 + `and/or` prose
    asciiRow(`  ${exactMarginUrl}`, marginCols, false),
    asciiRow("  and/or secondary pages", marginCols, false),
    // 8-9: Unstyled extensionless URL at cols - 4 (113/117) + lowercase verb
    asciiRow(`${prPrefix}${prMarginUrl}`, marginCols, false),
    asciiRow("  passed. Next we tag the release.", marginCols, false),
    // 10-11: Unstyled extensionless URL at cols - 4 (113/117) + bracketed citation
    asciiRow(`${prPrefix}${prMarginUrl}`, marginCols, false),
    asciiRow("  [1]", marginCols, false),
    // 12-13: Unstyled extensionless URL at cols - 4 (113/117) + numbered list item
    asciiRow(`${prPrefix}${prMarginUrl}`, marginCols, false),
    asciiRow("  2. Next deploy live.", marginCols, false),
    // 14-15: Unstyled directory URL ending in `/` + prose
    asciiRow("  See https://reports.example.org/app/project_demo_tok1234/reports/2026-01-01_sample-guide/", marginCols, false),
    asciiRow("  and check the figures.", marginCols, false),
    // 16-17: Unstyled directory URL ending in `/` + collapsed transcript banner (`+1 line`)
    asciiRow("    \"url\":\"https://github.com/example-org/example-repo-with-long-name-for-margin-test/", marginCols, false),
    asciiRow("    +1 line (^t to view transcript)", marginCols, false),
    // 18-19: Unstyled genuine split incomplete extension (`index.ht` + `ml (HTTP 200)`)
    asciiRow("  https://reports.example.org/app/project_demo_tok1234/reports/2026-01-01_sample-report-layout-overview/index.ht", marginCols, false),
    asciiRow("  ml (HTTP 200)", marginCols, false),
    // 20-21: Unstyled genuine split extension with fragment at margin (`index.htm` + `l#top`)
    asciiRow("  https://reports.example.org/app/project_demo_tok1234/reports/2026-01-01_sample-report-layout-overview1/index.htm", marginCols, false),
    asciiRow("  l#top (HTTP 200)", marginCols, false),
    // 22-23: Unstyled genuine fragment continuation right after `.html` (`index.html` + `#stage1-ref`)
    asciiRow(`  ${exactMarginUrl}`, marginCols, false),
    asciiRow("  #stage1-ref (HTTP 200)", marginCols, false),
    // 24-25: Unstyled genuine trailing `/` + structured path segment
    asciiRow("    \"url\":\"https://github.com/example-org/example-repo-with-long-name-for-margin-test/actions/", marginCols, false),
    asciiRow("    runs/46421110592\"}", marginCols, false),
    // 26-27: Unstyled flush right-edge mid-word break onto standalone non-sentence token
    asciiRow("  https://reports.example.org/app/project_demo_tok1234/reports/2026-01-01_sample-report-layout-overview/very-long-seg", marginCols, false),
    asciiRow("  ment", marginCols, false),
    // 28-29: Complete `.md` well short of right margin followed by `x is ...` must NOT falsely merge into `.mdx`
    asciiRow("  See https://reports.example.org/app/project_demo_tok1234/reports/2026-01-01/README.md", marginCols, false),
    asciiRow("  x is the input parameter.", marginCols, false),
    // 30-31: Complete `.js` at margin + `on Monday` prose must NOT falsely merge into `.json`
    asciiRow(`  ${jsMarginUrl}`, marginCols, false),
    asciiRow("  on Monday we review it.", marginCols, false),
    // 32-33: Complete `.ts` at margin + `x is defined` prose must NOT falsely merge into `.tsx`
    asciiRow(`  ${tsMarginUrl}`, marginCols, false),
    asciiRow("  x is defined above.", marginCols, false),
    // 34-35: Flush-right `/` + `docs (HTTP 200)` must still resolve to `…/docs`
    asciiRow(`  ${flushSlashUrl}`, marginCols, false),
    asciiRow("  docs (HTTP 200)", marginCols, false),
    // 36-37: Unstyled `.html` at margin + `v2 release notes` prose must NOT falsely merge
    asciiRow(`  ${exactMarginUrl}`, marginCols, false),
    asciiRow("  v2 release notes", marginCols, false),
  ];
  const unstyledGuardSrc = bufferLineSource(makeMockBuffer(marginCols, unstyledGuardRows), marginCols);
  assertEqual(resolveLinkAt(unstyledGuardSrc, 0, 20)?.url, exactMarginUrl, "unstyled margin URL must NOT swallow em-dash");
  assertEqual(resolveLinkAt(unstyledGuardSrc, 2, 20)?.url, exactMarginUrl, "unstyled margin URL must NOT swallow lowercase prose");
  assertEqual(resolveLinkAt(unstyledGuardSrc, 4, 20)?.url, exactMarginUrl, "unstyled margin URL must NOT swallow `(HTTP`");
  assertEqual(resolveLinkAt(unstyledGuardSrc, 6, 20)?.url, exactMarginUrl, "unstyled margin URL must NOT swallow `and/or`");
  assertEqual(
    resolveLinkAt(unstyledGuardSrc, 8, 40)?.url,
    prMarginUrl,
    "unstyled extensionless margin URL at cols - 4 (113/117) must NOT swallow `passed.`",
  );
  assertEqual(
    resolveLinkAt(unstyledGuardSrc, 10, 40)?.url,
    prMarginUrl,
    "unstyled extensionless margin URL at cols - 4 must NOT swallow `[1]`",
  );
  assertEqual(
    resolveLinkAt(unstyledGuardSrc, 12, 40)?.url,
    prMarginUrl,
    "unstyled extensionless margin URL at cols - 4 must NOT swallow numbered list `2.`",
  );
  assertEqual(
    resolveLinkAt(unstyledGuardSrc, 14, 20)?.url,
    "https://reports.example.org/app/project_demo_tok1234/reports/2026-01-01_sample-guide/",
    "unstyled directory URL ending in `/` must NOT swallow prose `and`",
  );
  assertEqual(
    resolveLinkAt(unstyledGuardSrc, 16, 20)?.url,
    "https://github.com/example-org/example-repo-with-long-name-for-margin-test/",
    "unstyled truncated URL ending in `/` must NOT swallow `+1 line` transcript banner",
  );
  assertEqual(resolveLinkAt(unstyledGuardSrc, 18, 20)?.url, exactMarginUrl, "unstyled split `.ht` + `ml` must still resolve");
  assertEqual(resolveLinkAt(unstyledGuardSrc, 19, 2)?.url, exactMarginUrl, "unstyled split `.ht` + `ml` bottom row must still resolve");
  assertEqual(
    resolveLinkAt(unstyledGuardSrc, 20, 20)?.url,
    "https://reports.example.org/app/project_demo_tok1234/reports/2026-01-01_sample-report-layout-overview1/index.html#top",
    "unstyled split `.htm` + `l#top` at margin must still resolve",
  );
  assertEqual(resolveLinkAt(unstyledGuardSrc, 22, 20)?.url, `${exactMarginUrl}#stage1-ref`, "unstyled `.html` + `#stage1-ref` must still resolve");
  assertEqual(
    resolveLinkAt(unstyledGuardSrc, 24, 20)?.url,
    "https://github.com/example-org/example-repo-with-long-name-for-margin-test/actions/runs/46421110592",
    "unstyled trailing `/` + structured `runs/46421110592` must still resolve",
  );
  assertEqual(
    resolveLinkAt(unstyledGuardSrc, 26, 20)?.url,
    "https://reports.example.org/app/project_demo_tok1234/reports/2026-01-01_sample-report-layout-overview/very-long-segment",
    "unstyled flush right-edge mid-word wrap onto standalone token must still resolve",
  );
  assertEqual(
    resolveLinkAt(unstyledGuardSrc, 28, 20)?.url,
    "https://reports.example.org/app/project_demo_tok1234/reports/2026-01-01/README.md",
    "complete `.md` well short of margin must NOT falsely merge `x` into `.mdx`",
  );
  assertEqual(resolveLinkAt(unstyledGuardSrc, 30, 20)?.url, jsMarginUrl, "complete `.js` at margin + `on Monday` must NOT merge into `.json`");
  assertEqual(resolveLinkAt(unstyledGuardSrc, 32, 20)?.url, tsMarginUrl, "complete `.ts` at margin + `x is defined` must NOT merge into `.tsx`");
  assertEqual(resolveLinkAt(unstyledGuardSrc, 34, 20)?.url, `${flushSlashUrl}docs`, "flush-right `/` + `docs (HTTP 200)` must resolve to `…/docs`");
  assertEqual(resolveLinkAt(unstyledGuardSrc, 36, 20)?.url, exactMarginUrl, "unstyled `.html` at margin + `v2 release notes` must NOT merge");

  // 3-row backward-walk symmetry: `…/file` → `.ht` → `ml?foo=…` must resolve
  // identically from row 0, row 1, AND row 2.
  const threeRowCols = 40;
  const threeRowBase = "https://example.org/alpha/beta/file";
  assertEqual(2 + threeRowBase.length, threeRowCols - 3, "3-row base ends at cols - 3");
  const threeRowSpec: MockRowSpec[] = [
    asciiRow(`  ${threeRowBase}`, threeRowCols, false),
    asciiRow("  .ht", threeRowCols, false),
    asciiRow("  ml?foo=bar123456789012345678901234", threeRowCols, false),
  ];
  const threeRowSrc = bufferLineSource(makeMockBuffer(threeRowCols, threeRowSpec), threeRowCols);
  const expectedThreeRowUrl = `${threeRowBase}.html?foo=bar123456789012345678901234`;
  assertEqual(resolveLinkAt(threeRowSrc, 0, 10)?.url, expectedThreeRowUrl, "3-row split extension resolves from row 0");
  assertEqual(resolveLinkAt(threeRowSrc, 1, 3)?.url, expectedThreeRowUrl, "3-row split extension resolves from row 1");
  assertEqual(resolveLinkAt(threeRowSrc, 2, 4)?.url, expectedThreeRowUrl, "3-row split extension resolves from row 2 (backward walk parity)");

  const inlineDashLine = "  https://example.org/guide/index.html\u2014 and https://example.org/guide/index.html\u2013 and https://en.wikipedia.org/wiki/2020\u20132025 and https://en.wikipedia.org/wiki/A\u2014B";
  const inlineDashSrc = bufferLineSource(makeMockBuffer(180, [asciiRow(inlineDashLine, 180, false)]), 180);
  assertEqual(resolveLinkAt(inlineDashSrc, 0, 10)?.url, "https://example.org/guide/index.html", "trailing em-dash must be trimmed");
  assertEqual(resolveLinkAt(inlineDashSrc, 0, inlineDashLine.indexOf("index.html\u2013"))?.url, "https://example.org/guide/index.html", "trailing en-dash must be trimmed");
  assertEqual(
    resolveLinkAt(inlineDashSrc, 0, inlineDashLine.indexOf("2020\u20132025"))?.raw,
    "https://en.wikipedia.org/wiki/2020\u20132025",
    "internal en-dash inside URL path must be preserved",
  );
  assertEqual(
    resolveLinkAt(inlineDashSrc, 0, inlineDashLine.indexOf("A\u2014B"))?.raw,
    "https://en.wikipedia.org/wiki/A\u2014B",
    "internal em-dash inside literal URL must be preserved",
  );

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
  assertEqual(unwrapHardWrappedLinkSelection("https://example.org/guide/index.html\n  \u2014"), undefined, "URL + em-dash must not unwrap");
  assertEqual(unwrapHardWrappedLinkSelection("https://example.org/guide/index.html\n  and"), undefined, "complete .html URL + plain word must not unwrap");
  assertEqual(unwrapHardWrappedLinkSelection("https://example.org/very-long-\n  path/index.html\n  and"), undefined, "3-line wrapped .html URL + trailing plain word must not unwrap");
  assertEqual(unwrapHardWrappedLinkSelection("/srv/workspace/project/docs/architecture/README.md\n  and"), undefined, "complete .md path + plain word must not unwrap");
  assertEqual(unwrapHardWrappedLinkSelection("https://example.org/guide/index.ht\n  ml"), "https://example.org/guide/index.html", "split .ht + ml selection must unwrap");
  assertEqual(unwrapHardWrappedLinkSelection("https://example.org/guide/index.htm\n  l#top"), "https://example.org/guide/index.html#top", "split .htm + l#top selection must unwrap");
  assertEqual(unwrapHardWrappedLinkSelection("https://example.org/guide/index.html\n  #section-2"), "https://example.org/guide/index.html#section-2", "URL + #fragment selection must unwrap");
  assertEqual(unwrapHardWrappedLinkSelection("/srv/workspace/project/docs/architecture/README.md\n  :42"), "/srv/workspace/project/docs/architecture/README.md:42", "path + :line selection must unwrap");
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
    parseRelativePathCandidate("service.json.j2", "/srv/repo"),
    { path: "/srv/repo/service.json.j2" },
  );
  assertDeepEqual(
    parseRelativePathCandidate("template.jinja2:12", "/srv/repo"),
    { path: "/srv/repo/template.jinja2", line: 12 },
  );
  assertDeepEqual(
    parseRelativePathCandidate("layout.twig", "/srv/repo"),
    { path: "/srv/repo/layout.twig" },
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

  // Directory-intent and line-anchor matching
  assertEqual(statMatchesTarget("file", true), false, "trailing-slash dir candidate must not match regular file");
  assertEqual(statMatchesTarget("dir", true), true);
  assertEqual(statMatchesTarget("file", false), true);
  assertEqual(statMatchesTarget("dir", { line: 22 }), false, "line-anchored candidate must not match a directory");
  assertEqual(statMatchesTarget("file", { line: 22 }), true, "line-anchored candidate matches regular file");
  assertEqual(statMatchesTarget("dir", {}), true, "plain candidate matches directory");
  assertEqual(statMatchesTarget("file", { expectDir: true }), false, "expectDir target rejects regular file");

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

  // 16. Line anchors (:line, :line:col, ranges, dangling range, #L, paren, glued grep),
  //     tilde ~/... home expansion, malformed/truncation/remote rejection, hard-wrap joins/non-joins,
  //     and per-realm home_dir single-flight cache.
  {
    // 16a. Line anchors on absolute, relative, and home paths
    assertDeepEqual(parseSafeUnixPathCandidate("/srv/repo/app.ts:22"), { path: "/srv/repo/app.ts", line: 22 });
    assertDeepEqual(parseSafeUnixPathCandidate("/srv/repo/app.ts:22:5"), { path: "/srv/repo/app.ts", line: 22, col: 5 });
    assertDeepEqual(parseSafeUnixPathCandidate("/srv/repo/app.ts:22-40"), { path: "/srv/repo/app.ts", line: 22, endLine: 40 });
    assertDeepEqual(parseSafeUnixPathCandidate("/srv/repo/app.ts:22-L40"), { path: "/srv/repo/app.ts", line: 22, endLine: 40 });
    assertDeepEqual(parseSafeUnixPathCandidate("/srv/repo/app.ts:22\u201340"), { path: "/srv/repo/app.ts", line: 22, endLine: 40 });
    assertDeepEqual(parseSafeUnixPathCandidate("/srv/repo/app.ts:22:5-40:10"), { path: "/srv/repo/app.ts", line: 22, endLine: 40, col: 5 });
    assertDeepEqual(parseSafeUnixPathCandidate("/srv/repo/app.ts:22:5-15"), { path: "/srv/repo/app.ts", line: 22, col: 5 }, "line:col-col is a single-line span");
    assertDeepEqual(parseSafeUnixPathCandidate("/srv/repo/app.ts:22-"), { path: "/srv/repo/app.ts", line: 22 }, "dangling colon range falls back to start line");
    assertDeepEqual(parseSafeUnixPathCandidate("/srv/repo/app.ts#L22"), { path: "/srv/repo/app.ts", line: 22 });
    assertDeepEqual(parseSafeUnixPathCandidate("/srv/repo/app.ts#L22-L40"), { path: "/srv/repo/app.ts", line: 22, endLine: 40 });
    assertDeepEqual(parseSafeUnixPathCandidate("/srv/repo/app.ts#L22C5-L40C10"), { path: "/srv/repo/app.ts", line: 22, endLine: 40, col: 5 });
    assertDeepEqual(parseSafeUnixPathCandidate("/srv/repo/app.ts(12,5)"), { path: "/srv/repo/app.ts", line: 12, col: 5 });
    assertDeepEqual(parseRelativePathCandidate("configs/openclaw.json:381-399", "/srv/repo"), {
      path: "/srv/repo/configs/openclaw.json",
      line: 381,
      endLine: 399,
    });
    assertDeepEqual(parseRelativePathCandidate("src/app.ts(12,5)", "/srv/repo"), {
      path: "/srv/repo/src/app.ts",
      line: 12,
      col: 5,
    });
    assertDeepEqual(parseRelativePathCandidate("src/app.ts:22-", "/srv/repo"), {
      path: "/srv/repo/src/app.ts",
      line: 22,
    });

    // Malformed colon & hash anchors rejected on all path types
    for (const bad of [
      "/srv/repo/app.ts:0",
      "/srv/repo/app.ts:1000001",
      "/srv/repo/app.ts:10000000",
      "/srv/repo/app.ts:22--40",
      "/srv/repo/app.ts:0:22",
      "/srv/repo/app.ts:22:0",
      "/srv/repo/app.ts:22:5:9",
      "/srv/repo/app.ts#L0",
      "/srv/repo/app.ts#L10-L1000001",
      "/srv/repo/.../app.ts:22",
      "/srv/repo/app\u2026:22",
    ]) {
      assertEqual(parseSafeUnixPathCandidate(bad), undefined, `must reject malformed abs path anchor: ${bad}`);
    }
    for (const badRel of [
      "src/app.ts:0",
      "src/app.ts:1000001",
      "src/app.ts:10000000",
      "src/app.ts:22--40",
      "src/app.ts:0:22",
      "src/app.ts#L10-L1000001",
      "10/12:30-45",
      "v1.2:3-4",
      "10.0.0.1:22-40",
      "example.com/x.md:3-4",
      "sha256:12-34",
      ".../f.md:22",
      "src/ver\u2026",
    ]) {
      assertEqual(parseRelativePathCandidate(badRel, "/srv/repo"), undefined, `must reject malformed/false-positive relative token: ${badRel}`);
    }

    // 16b. Home-relative `~/...` expansion + negative cases
    assertDeepEqual(parseHomePathCandidate("~/.agent/AGENTS.md", "/home/demo"), {
      path: "/home/demo/.agent/AGENTS.md",
    });
    assertDeepEqual(parseHomePathCandidate("~/.agent/AGENTS.md:22-40", "/home/demo"), {
      path: "/home/demo/.agent/AGENTS.md",
      line: 22,
      endLine: 40,
    });
    assertDeepEqual(parseHomePathCandidate("~/.agent/AGENTS.md:22-", "/home/demo"), {
      path: "/home/demo/.agent/AGENTS.md",
      line: 22,
    });
    assertDeepEqual(parseHomePathCandidate("~/notes/", "/home/demo"), {
      path: "/home/demo/notes",
      expectDir: true,
    });
    assertDeepEqual(parseHomePathCandidate("~/.config/app.json:10", "/Users/Jane Doe"), {
      path: "/Users/Jane Doe/.config/app.json",
      line: 10,
    });
    assertEqual(parseHomePathCandidate("~/AGENTS.md", undefined), undefined, "must require advertised homeDir");
    assertEqual(parseHomePathCandidate("~/AGENTS.md", "/"), undefined, "must never expand against root /");
    for (const badHome of [
      "~/",
      "~//x",
      "~/../x",
      "~/*.md",
      "~5m",
      "~other/x",
      "user@h:~/x",
      "~/:10",
      "~/dir/:10",
      "~/a.md:0",
      "~/a.md:1000001",
      "~/a.md:22--40",
      "~/.../a.md",
      "~/ver\u2026",
    ]) {
      assertEqual(parseHomePathCandidate(badHome, "/home/demo"), undefined, `must reject invalid home token: ${badHome}`);
    }

    // 16c. Buffer-level resolution: glued grep, ~/..., remote specs, joined path lists, truncation
    const homeAndRelOpts = {
      realm: "local",
      fileBrowserRealms: ["local"],
      panePath: "/srv/repo",
      homeDir: "/home/demo",
    };
    const bufLines = [
      "Read ~/.agent/AGENTS.md:22-40 and src/a.ts:12:import x plus src/app.ts(12,5): ok",
      "Skip ~user/x and user@host:~/notes.md and user@host:/etc/hosts and .../f.md:22 and /opt/ver\u2026",
      "PATH=/usr/bin:/usr/local/bin and /opt/repo/README.md\u2026 done",
      "Grep /srv/repo/app.ts:12-20:const v = 1; and ~/.agent/cfg.toml:8:key=val",
    ];
    const lineCols = Math.max(...bufLines.map((l) => l.length)) + 4;
    const bufSrc = bufferLineSource(makeMockBuffer(lineCols, bufLines.map((l) => asciiRow(l, lineCols, false))), lineCols);

    const homeHit = resolveLinkAt(bufSrc, 0, bufLines[0]!.indexOf("AGENTS.md"), homeAndRelOpts);
    assertEqual(homeHit?.kind, "file");
    assertEqual(homeHit?.relative, true);
    assertEqual(homeHit?.home, true);
    assertEqual(homeHit?.file?.path, "/home/demo/.agent/AGENTS.md");
    assertEqual(homeHit?.file?.line, 22);
    assertEqual(homeHit?.file?.endLine, 40);
    assertEqual(homeHit?.url, "/file?realm=local&path=%2Fhome%2Fdemo%2F.agent%2FAGENTS.md#L22-L40");

    const grepRelHit = resolveLinkAt(bufSrc, 0, bufLines[0]!.indexOf("src/a.ts") + 3, homeAndRelOpts);
    assertEqual(grepRelHit?.file?.path, "/srv/repo/src/a.ts");
    assertEqual(grepRelHit?.file?.line, 12);
    assertEqual(grepRelHit?.relative, true);
    assertEqual(resolveLinkAt(bufSrc, 0, bufLines[0]!.indexOf("import") + 2, homeAndRelOpts), undefined, "glued grep code text after `:12:` must not link");

    const parenRelHit = resolveLinkAt(bufSrc, 0, bufLines[0]!.indexOf("src/app.ts") + 4, homeAndRelOpts);
    assertEqual(parenRelHit?.file?.path, "/srv/repo/src/app.ts");
    assertEqual(parenRelHit?.file?.line, 12);

    assertEqual(resolveLinkAt(bufSrc, 1, bufLines[1]!.indexOf("~user/x") + 2, homeAndRelOpts), undefined, "~user/x must not link");
    assertEqual(resolveLinkAt(bufSrc, 1, bufLines[1]!.indexOf("~/notes.md") + 2, homeAndRelOpts), undefined, "user@host:~/notes.md must not link");
    assertEqual(resolveLinkAt(bufSrc, 1, bufLines[1]!.indexOf("/etc/hosts") + 2, homeAndRelOpts), undefined, "user@host:/etc/hosts must not link");
    assertEqual(resolveLinkAt(bufSrc, 1, bufLines[1]!.indexOf(".../f.md") + 4, homeAndRelOpts), undefined, ".../f.md:22 must not link");
    assertEqual(resolveLinkAt(bufSrc, 1, bufLines[1]!.indexOf("/opt/ver") + 3, homeAndRelOpts), undefined, "/opt/ver… truncated path must not link");

    assertEqual(resolveLinkAt(bufSrc, 2, bufLines[2]!.indexOf("/usr/bin") + 2, homeAndRelOpts)?.file?.path, "/usr/bin", "PATH list splits before :/usr/local/bin");
    assertEqual(resolveLinkAt(bufSrc, 2, bufLines[2]!.indexOf("/usr/local/bin") + 3, homeAndRelOpts)?.file?.path, "/usr/local/bin");
    assertEqual(resolveLinkAt(bufSrc, 2, bufLines[2]!.indexOf("/opt/repo/README.md") + 5, homeAndRelOpts)?.file?.path, "/opt/repo/README.md", "known filename followed by ellipsis still links");

    const grepAbsHit = resolveLinkAt(bufSrc, 3, bufLines[3]!.indexOf("/srv/repo/app.ts") + 5, homeAndRelOpts);
    assertEqual(grepAbsHit?.file?.path, "/srv/repo/app.ts");
    assertEqual(grepAbsHit?.file?.line, 12);
    assertEqual(grepAbsHit?.file?.endLine, 20);
    const grepHomeHit = resolveLinkAt(bufSrc, 3, bufLines[3]!.indexOf("~/.agent/cfg.toml") + 5, homeAndRelOpts);
    assertEqual(grepHomeHit?.file?.path, "/home/demo/.agent/cfg.toml");
    assertEqual(grepHomeHit?.file?.line, 8);
    assertEqual(grepHomeHit?.home, true);

    // Selected ~/... path resolves with home: true
    const selHome = resolveSingleSelectedLink("`~/.agent/AGENTS.md:22-40`", homeAndRelOpts);
    assertEqual(selHome?.kind, "file");
    assertEqual(selHome?.relative, true);
    assertEqual(selHome?.home, true);
    assertEqual(selHome?.file?.path, "/home/demo/.agent/AGENTS.md");
    assertEqual(selHome?.file?.line, 22);
    assertEqual(selHome?.file?.endLine, 40);

    // 16d. Hard-wrap joins & non-joins for anchors, relative paths, and ~/...
    const wrapCols = 44;
    const joinCases: Array<{ rows: [string, string]; col0: number; col1: number; path: string; line?: number; endLine?: number; label: string }> = [
      {
        rows: ["  /srv/workspace/project/docs/README.md", "  :22-40"],
        col0: 15, col1: 4, path: "/srv/workspace/project/docs/README.md", line: 22, endLine: 40,
        label: ".md + :22-40 wrap",
      },
      {
        rows: ["  /srv/workspace/project/docs/README.md:", "  22"],
        col0: 15, col1: 2, path: "/srv/workspace/project/docs/README.md", line: 22,
        label: ".md: + 22 wrap",
      },
      {
        rows: ["  /srv/workspace/project/docs/guide.md:22-", "  40"],
        col0: 15, col1: 2, path: "/srv/workspace/project/docs/guide.md", line: 22, endLine: 40,
        label: ":22- + 40 wrap",
      },
      {
        rows: ["  packages/ui/components/workspace/dir/", "  file.md:22"],
        col0: 12, col1: 4, path: "/srv/repo/packages/ui/components/workspace/dir/file.md", line: 22,
        label: "relative dir/ + file.md:22 wrap",
      },
      {
        rows: ["  ~/.config/persea/workspaces/long-dir/", "  AGENTS.md:15"],
        col0: 12, col1: 4, path: "/home/demo/.config/persea/workspaces/long-dir/AGENTS.md", line: 15,
        label: "home ~/.../ + AGENTS.md:15 wrap",
      },
    ];
    for (const tc of joinCases) {
      const wSrc = bufferLineSource(
        makeMockBuffer(wrapCols, [asciiRow(tc.rows[0], wrapCols, false), asciiRow(tc.rows[1], wrapCols, false)]),
        wrapCols,
      );
      const hitTop = resolveLinkAt(wSrc, 0, tc.col0, homeAndRelOpts);
      const hitBot = resolveLinkAt(wSrc, 1, tc.col1, homeAndRelOpts);
      assertEqual(hitTop?.file?.path, tc.path, `${tc.label}: top row path`);
      assertEqual(hitTop?.file?.line, tc.line, `${tc.label}: top row line`);
      assertEqual(hitTop?.file?.endLine, tc.endLine, `${tc.label}: top row endLine`);
      assertEqual(hitBot?.file?.path, tc.path, `${tc.label}: bottom row path`);
      assertEqual(hitBot?.file?.line, tc.line, `${tc.label}: bottom row line`);
      assertEqual(hitBot?.file?.endLine, tc.endLine, `${tc.label}: bottom row endLine`);
    }

    // Non-joins: prose after colon, prose after line number, date after line number, adjacent ~/ paths
    const nonJoinRows: MockRowSpec[] = [
      // 0-1: `.md:` + `the` prose
      asciiRow("  /srv/workspace/project/docs/README.md:", wrapCols, false),
      asciiRow("  the deployment completed.", wrapCols, false),
      // 2-3: `:22` + `40 items`
      asciiRow("  /srv/workspace/project/docs/README.md:22", wrapCols, false),
      asciiRow("  40 items processed", wrapCols, false),
      // 4-5: `:22` + ISO date
      asciiRow("  /srv/workspace/project/docs/README.md:22", wrapCols, false),
      asciiRow("  2026-12-23 release notes", wrapCols, false),
      // 6-7: adjacent ~/... list items
      asciiRow("  ~/.config/persea/alpha/Makefile", wrapCols, false),
      asciiRow("  ~/.config/persea/beta/AGENTS.md", wrapCols, false),
    ];
    const nonJoinSrc = bufferLineSource(makeMockBuffer(wrapCols, nonJoinRows), wrapCols);
    assertEqual(resolveLinkAt(nonJoinSrc, 0, 15, homeAndRelOpts)?.file?.path, "/srv/workspace/project/docs/README.md");
    assertEqual(resolveLinkAt(nonJoinSrc, 0, 15, homeAndRelOpts)?.file?.line, undefined);
    assertEqual(resolveLinkAt(nonJoinSrc, 1, 3, homeAndRelOpts), undefined, ".md: + the must NOT join");
    assertEqual(resolveLinkAt(nonJoinSrc, 2, 15, homeAndRelOpts)?.file?.line, 22, ":22 + 40 items must keep line 22");
    assertEqual(resolveLinkAt(nonJoinSrc, 3, 2, homeAndRelOpts), undefined, "40 items must NOT join onto :22");
    assertEqual(resolveLinkAt(nonJoinSrc, 4, 15, homeAndRelOpts)?.file?.line, 22, ":22 + date must keep line 22");
    assertEqual(resolveLinkAt(nonJoinSrc, 5, 4, homeAndRelOpts), undefined, "date must NOT join onto :22");
    assertEqual(resolveLinkAt(nonJoinSrc, 6, 10, homeAndRelOpts)?.file?.path, "/home/demo/.config/persea/alpha/Makefile");
    assertEqual(resolveLinkAt(nonJoinSrc, 7, 10, homeAndRelOpts)?.file?.path, "/home/demo/.config/persea/beta/AGENTS.md");

    // Multi-line selection unwrapping for ~/...
    assertEqual(
      unwrapHardWrappedLinkSelection("~/.config/persea/workspaces/long-dir/\n  AGENTS.md:22-40"),
      "~/.config/persea/workspaces/long-dir/AGENTS.md:22-40",
    );
    assertEqual(
      unwrapHardWrappedLinkSelection("~/.config/persea/alpha/Makefile\n~/.config/persea/beta/AGENTS.md"),
      undefined,
      "adjacent ~/... lines must NOT unwrap together",
    );

    // 16e. Per-realm homeDir cache: single-flight, positive/empty caching, transient error retry, reset
    resetRealmHomeDirCache();
    let rootsFetches = 0;
    let releaseFirst!: () => void;
    const homeFetcher = async (input: RequestInfo | URL): Promise<Response> => {
      const url = String(input);
      rootsFetches += 1;
      if (url.includes("realm=local")) {
        await new Promise<void>((resolve) => { releaseFirst = resolve; });
        return { ok: true, status: 200, json: async () => ({ roots: [{ path: "/home/demo" }], home_dir: "/home/demo/" }) } as unknown as Response;
      }
      if (url.includes("realm=nohome")) {
        return { ok: true, status: 200, json: async () => ({ roots: [{ path: "/srv/repo" }] }) } as unknown as Response;
      }
      if (url.includes("realm=flaky")) {
        if (rootsFetches <= 3) return { ok: false, status: 503, json: async () => ({}) } as unknown as Response;
        return { ok: true, status: 200, json: async () => ({ home_dir: "/home/flaky" }) } as unknown as Response;
      }
      return { ok: false, status: 500, json: async () => ({}) } as unknown as Response;
    };
    const h1 = ensureRealmHomeDirLoaded("local", { fetcher: homeFetcher });
    const h2 = ensureRealmHomeDirLoaded("local", { fetcher: homeFetcher });
    assertEqual(rootsFetches, 1, "concurrent loads for same realm must single-flight");
    releaseFirst();
    assertEqual(await h1, "/home/demo");
    assertEqual(await h2, "/home/demo");
    assertEqual(getRealmHomeDir("local"), "/home/demo");
    assertEqual(await ensureRealmHomeDirLoaded("local", { fetcher: homeFetcher }), "/home/demo");
    assertEqual(rootsFetches, 1, "cached positive home_dir must not refetch");

    assertEqual(await ensureRealmHomeDirLoaded("nohome", { fetcher: homeFetcher }), undefined);
    assertEqual(rootsFetches, 2);
    assertEqual(await ensureRealmHomeDirLoaded("nohome", { fetcher: homeFetcher }), undefined);
    assertEqual(rootsFetches, 2, "cached omitted home_dir must not refetch");

    let flakyClock = 1_000;
    assertEqual(await ensureRealmHomeDirLoaded("flaky", { fetcher: homeFetcher, now: () => flakyClock }), undefined);
    assertEqual(rootsFetches, 3, "transient HTTP error fails once");
    flakyClock += 31_000;
    assertEqual(await ensureRealmHomeDirLoaded("flaky", { fetcher: homeFetcher, now: () => flakyClock }), "/home/flaky", "transient HTTP error retries after backoff");
    assertEqual(rootsFetches, 4);

    resetRealmHomeDirCache();
    assertEqual(getRealmHomeDir("local"), undefined, "resetRealmHomeDirCache clears stored entries");

    // 16f. Opus review regressions: ReDoS timing, non-line hash & timestamp abs/file:// preservation,
    //      relative hard-wrap safety checks, colon copy unwrapping, and 30s home_dir retry backoff.
    {
      // Blocker #1: flat malformed-colon regex must not backtrack on long dash runs.
      const evilToken = `a:1${"-".repeat(5000)}x`;
      const t0 = performance.now();
      assertEqual(parseSafeUnixPathCandidate(`/srv/repo/${evilToken}`), undefined);
      assertEqual(parseRelativePathCandidate(evilToken, "/srv/repo"), undefined);
      const elapsed = performance.now() - t0;
      assertEqual(elapsed < 50, true, `malformed colon regex took too long (${elapsed.toFixed(1)}ms)`);

      // High #2: non-line `#fragment` and colon-timestamp filenames keep linking on abs & file://
      assertDeepEqual(parseSafeUnixPathCandidate("/a/docs/README.md#usage"), { path: "/a/docs/README.md" });
      assertDeepEqual(parseSafeUnixPathCandidate("/a/docs/spec.pdf#page=3"), { path: "/a/docs/spec.pdf" });
      assertDeepEqual(parseSafeFileUri("file:///a/docs/README.md#usage"), { path: "/a/docs/README.md" });
      assertEqual(
        resolveOscLinkUri("file:///a/docs/README.md#usage", homeAndRelOpts)?.file?.path,
        "/a/docs/README.md",
        "OSC 8 file:// URI with non-line fragment must still resolve",
      );
      assertDeepEqual(
        parseSafeUnixPathCandidate("/var/log/app-2026-12-23T10:00:00"),
        { path: "/var/log/app-2026-12-23T10:00:00" },
        "timestamped absolute filename with colons must still resolve",
      );
      assertDeepEqual(
        parseSafeUnixPathCandidate("/var/log/app-2026-12-23T10:15:30"),
        { path: "/var/log/app-2026-12-23T10:15:30" },
        "non-zero timestamped absolute filename with colons must stay intact",
      );

      // High #3: relative hard-wrap safety checks (style, numbered list, open wrapper, absolute path)
      const relSafetyCols = 40;
      const coloredRelRows: MockRowSpec[] = [
        {
          cells: [
            ...[..."  "].map((chars) => ({ chars })),
            ...[..."packages/workspace/feature/docs/"].map((chars) => ({ chars, fgPalette: 12 })),
          ],
        },
        asciiRow("  README.md explains this feature", relSafetyCols, false),
      ];
      const coloredRelSrc = bufferLineSource(makeMockBuffer(relSafetyCols, coloredRelRows), relSafetyCols);
      assertEqual(
        resolveLinkAt(coloredRelSrc, 0, 15, homeAndRelOpts)?.file?.path,
        "/srv/repo/packages/workspace/feature/docs",
        "colored relative dir must NOT join unstyled README.md on next line",
      );
      assertEqual(
        resolveLinkAt(coloredRelSrc, 1, 5, homeAndRelOpts)?.file?.path,
        "/srv/repo/README.md",
        "unstyled README.md must stay standalone rather than joining colored dir above",
      );

      const relNonJoinRows: MockRowSpec[] = [
        // 0-1: relative `a.ts:` + numbered list `1. First change`
        asciiRow("  packages/workspace/feature/src/a.ts:", relSafetyCols, false),
        asciiRow("  1. First change", relSafetyCols, false),
        // 2-3: relative dir/ + opening paren `(README.md`
        asciiRow("  packages/workspace/feature/src/docs/", relSafetyCols, false),
        asciiRow("  (README.md)", relSafetyCols, false),
        // 4-5: relative prefix + standalone absolute path on row 1
        asciiRow("  packages/workspace/feature/src/app", relSafetyCols, false),
        asciiRow("  /srv/other/b.md", relSafetyCols, false),
      ];
      const relNonJoinSrc = bufferLineSource(makeMockBuffer(relSafetyCols, relNonJoinRows), relSafetyCols);
      assertEqual(resolveLinkAt(relNonJoinSrc, 0, 15, homeAndRelOpts)?.file?.line, undefined, "a.ts: + numbered list must NOT parse line 1");
      assertEqual(resolveLinkAt(relNonJoinSrc, 1, 2, homeAndRelOpts), undefined, "numbered list item must NOT walk back into a.ts:");
      assertEqual(resolveLinkAt(relNonJoinSrc, 2, 15, homeAndRelOpts)?.file?.path, "/srv/repo/packages/workspace/feature/src/docs");
      assertEqual(resolveLinkAt(relNonJoinSrc, 3, 4, homeAndRelOpts)?.file?.path, "/srv/repo/README.md", "(README.md) must not join docs/");
      assertEqual(
        resolveLinkAt(relNonJoinSrc, 5, 6, homeAndRelOpts)?.file?.path,
        "/srv/other/b.md",
        "standalone absolute path on row 1 must never be stolen by relative prefix on row 0",
      );

      // Medium #4: colon-ending selection must NOT join non-anchor prose
      assertEqual(
        unwrapHardWrappedLinkSelection("/opt/workspace/project/docs/file.md:\n  the"),
        undefined,
        "file.md: + prose must NOT unwrap into file.md:the",
      );
      assertEqual(
        unwrapHardWrappedLinkSelection("/opt/workspace/project/docs/file.md:\n  42"),
        "/opt/workspace/project/docs/file.md:42",
        "file.md: + line number must still unwrap cleanly",
      );

      // Medium #5: transient home_dir failure honors 30s backoff and retries automatically after backoff
      let clock = 10_000;
      let retryCalls = 0;
      const retryFetcher = async (): Promise<Response> => {
        retryCalls += 1;
        if (retryCalls === 1) return { ok: false, status: 503, json: async () => ({}) } as unknown as Response;
        return { ok: true, status: 200, json: async () => ({ home_dir: "/home/recovered" }) } as unknown as Response;
      };
      assertEqual(await ensureRealmHomeDirLoaded("retryrealm", { fetcher: retryFetcher, now: () => clock }), undefined);
      assertEqual(retryCalls, 1);
      clock += 5_000;
      assertEqual(await ensureRealmHomeDirLoaded("retryrealm", { fetcher: retryFetcher, now: () => clock }), undefined);
      assertEqual(retryCalls, 1, "must honor 30s backoff before retrying transient error");
      clock += 26_000;
      assertEqual(await ensureRealmHomeDirLoaded("retryrealm", { fetcher: retryFetcher, now: () => clock }), "/home/recovered");
      assertEqual(retryCalls, 2, "must retry cleanly after 30s backoff");
      resetRealmHomeDirCache();
    }

    // 17. Quoted path words, `grep -n` output and rows cut at a TUI's wrap column.
    {
      type Expected = Readonly<{ path: string; line?: number; endLine?: number; relative?: true }>;
      const sourcesFor = (rows: readonly MockRowSpec[], cols: number) => [
        ["buffer", bufferLineSource(makeMockBuffer(cols, rows), cols)],
        ["frozen", frozenLineSource(makeFrozenFromSpecs(cols, rows))],
      ] as const;
      /** Asserts that `visible` resolves to `expected` on every one of its cells, and nowhere beyond them. */
      const assertWord = (text: string, visible: string, expected: Expected): void => {
        const cols = text.length + 2;
        const start = text.indexOf(visible);
        for (const [name, source] of sourcesFor([asciiRow(text, cols)], cols)) {
          for (let col = start; col < start + visible.length; col += 1) {
            const hit = resolveLinkAt(source, 0, col, homeAndRelOpts);
            assertDeepEqual(
              { path: hit?.file?.path, line: hit?.file?.line, endLine: hit?.file?.endLine, relative: hit?.relative },
              { path: expected.path, line: expected.line, endLine: expected.endLine, relative: expected.relative },
              `${name} ${JSON.stringify(text)} col ${col}: got ${hit?.raw}`,
            );
            assertEqual(hit!.copyText, expected.path, `${text}: copies the unquoted path`);
            assertDeepEqual(hit!.segments, [{ row: 0, startCol: start, endCol: start + visible.length }], `${text}: one highlight over the whole word`);
          }
          for (const col of [start - 1, start + visible.length]) {
            if (col < 0) continue;
            assertEqual(resolveLinkAt(source, 0, col, homeAndRelOpts)?.file?.path === expected.path, false, `${text}: link must end at the word`);
          }
        }
      };
      const linksIn = (rows: readonly string[], cols: number): string[] => {
        const source = bufferLineSource(makeMockBuffer(cols, rows.map((row) => asciiRow(row, cols))), cols);
        const found = new Set<string>();
        rows.forEach((row, r) => {
          for (let col = 0; col < row.length; col += 1) {
            const hit = resolveLinkAt(source, r, col, homeAndRelOpts);
            if (hit) found.add(hit.raw);
          }
        });
        return [...found];
      };

      // 17a. A shell joins quoted and unquoted pieces into one word; so does the link.
      const words: ReadonlyArray<readonly [string, string, Expected]> = [
        ["grep -rn \"ucount\" '/srv/proj/app'/src/pkg --include=*.py", "'/srv/proj/app'/src/pkg", { path: "/srv/proj/app/src/pkg" }],
        ["grep -n \"^#\" '/srv/proj/app/.private/run_v9'/README.md; ls", "'/srv/proj/app/.private/run_v9'/README.md", { path: "/srv/proj/app/.private/run_v9/README.md" }],
        ["'/srv/proj/app/run_v10'/script.py | cut -c1-200; ls", "'/srv/proj/app/run_v10'/script.py", { path: "/srv/proj/app/run_v10/script.py" }],
        ["(cd '/srv/proj/app'/.private; ls)", "'/srv/proj/app'/.private", { path: "/srv/proj/app/.private" }],
        ["'/srv/proj/app'/src/file.py:243", "'/srv/proj/app'/src/file.py:243", { path: "/srv/proj/app/src/file.py", line: 243 }],
        ["'/srv/proj/app'/src/file.py:243:  code", "'/srv/proj/app'/src/file.py:243", { path: "/srv/proj/app/src/file.py", line: 243 }],
        ["see '/srv/proj/app'/file.py#L10-L20.", "'/srv/proj/app'/file.py#L10-L20", { path: "/srv/proj/app/file.py", line: 10, endLine: 20 }],
        ["cat \"/srv/proj/app\"/src/file.py", "\"/srv/proj/app\"/src/file.py", { path: "/srv/proj/app/src/file.py" }],
        ["cat /srv/proj/'sub dir'/file.py", "/srv/proj/'sub dir'/file.py", { path: "/srv/proj/sub dir/file.py" }],
        ["cat '/srv/dir with space'/sub/file.py ok", "'/srv/dir with space'/sub/file.py", { path: "/srv/dir with space/sub/file.py" }],
        ["cat '/a/b'\"/c/d.py\" ok", "'/a/b'\"/c/d.py\"", { path: "/a/b/c/d.py" }],
        ["cat '/srv/web'/app/'(auth)'/page.tsx", "'/srv/web'/app/'(auth)'/page.tsx", { path: "/srv/web/app/(auth)/page.tsx" }],
        ["cat ~/'sub dir'/file.py", "~/'sub dir'/file.py", { path: "/home/demo/sub dir/file.py", relative: true }],
        ["cat ~/dir/'sub'/file.py", "~/dir/'sub'/file.py", { path: "/home/demo/dir/sub/file.py", relative: true }],
        ["cat 'src'/pkg/module.py:10", "'src'/pkg/module.py:10", { path: "/srv/repo/src/pkg/module.py", line: 10, relative: true }],
        ["bash -lc \"cat '/srv/proj/app'/src/x.py; ls\"", "'/srv/proj/app'/src/x.py", { path: "/srv/proj/app/src/x.py" }],
        ["cat '/srv/proj/app'/a.py|head", "'/srv/proj/app'/a.py", { path: "/srv/proj/app/a.py" }],
        ["Did you read '/srv/proj/app'/a.py?", "'/srv/proj/app'/a.py", { path: "/srv/proj/app/a.py" }],
      ];
      for (const [text, visible, expected] of words) assertWord(text, visible, expected);

      // 17b. Everything else keeps its own links, or none: exact link set per line.
      const lines: ReadonlyArray<readonly [string, readonly string[]]> = [
        ["ls '/srv/a/b', '/srv/c/d'", ["/srv/a/b", "/srv/c/d"]],
        ["[\"/srv/a/b.py\",\"/srv/c/d.py\"]", ["/srv/a/b.py", "/srv/c/d.py"]],
        ["don't use '/srv/a/b' isn't it's '/srv/c/d'", ["/srv/a/b", "/srv/c/d"]],
        ["'/srv/a/b's owner and '/srv/c/d'.", ["/srv/a/b", "/srv/c/d"]],
        ["-I'/usr/local/include' f\"/srv/app/x.py missing\"", ["/usr/local/include", "/srv/app/x.py"]],
        ["'hello'/world", []],
        ["grep 'foo'/bar", []],
        ["'hello there'/world/x.py", []],
        ["cat \"$HOME\"/src/app/x.py \"$(pwd)\"/src/app/x.py", []],
        ["'~'/sub/x.py \"~\"/sub/x.py '~/dir'/file.py ~'/dir'/x.py", []],
        ["'/srv/proj/app\u2026)", []],
        ["'/srv/proj/app'/src/p\u2026)", []],
        ["'/srv/proj/app'/../etc/passwd", []],
        ["'/srv/proj/app'//etc/passwd", []],
        ["'/srv/proj/app'/*.log '/srv/proj/app'/$f/x '/srv/proj/app'/{a,b}", []],
        ["'/srv/proj/app'/my\\ dir", []],
        ["'/srv/proj/app'/\u2502", ["/srv/proj/app"]],
        ["user@host:'/srv/proj'/app/x.py", []],
        ["'some sentence about /a/b'", ["/a/b"]],
        ["'some sentence about /a/b'/c/d", ["/a/b"]],
        ["'/usr/bin/env python'", ["/usr/bin/env"]],
        ["'/srv/run.sh now' '/srv/app was moved to x.py'", ["/srv/run.sh", "/srv/app", "/srv/repo/x.py"]],
        ["'/srv/run.sh input.csv'", ["/srv/run.sh", "/srv/repo/input.csv"]],
        ["'/srv/my docs/plan.md'", ["/srv/my docs/plan.md"]],
        ["\"https://example.com/a\"/b/c/d.py", ["https://example.com/a"]],
        ["cp /srv/a/b.py '/srv/c'/", ["/srv/a/b.py", "/srv/c"]],
      ];
      for (const [text, expected] of lines) assertDeepEqual(linksIn([text], text.length + 2), expected, `${text}: got ${JSON.stringify(linksIn([text], text.length + 2))}`);
      const quotedNote = "say 'see /a/b'";
      assertDeepEqual(
        linksIn([quotedNote, "'/srv/proj/app'/x.py"], quotedNote.length + 10).concat(linksIn([quotedNote, "'/srv/q'/x"], quotedNote.length)),
        ["/a/b", "/srv/proj/app/x.py", "/a/b", "/srv/q/x"],
        "a closing quote must not open a word on the next row, even at the right edge",
      );

      // 17c. `grep -n` rows: matched text glued to the anchor, URLs after it, and `grep -C` context rows.
      for (const glued of ["def foo():", "[\"Start\"]", "0", "/bar", "# comment", "'x'", "(a)", "https://example.com/a", "   code"]) {
        for (const file of ["/srv/proj/app/module.py", "src/pkg/module.py"]) {
          const path = file.startsWith("/") ? file : `/srv/repo/${file}`;
          assertWord(`     ${file}:243:${glued}`, `${file}:243`, { path, line: 243, ...(file.startsWith("/") ? {} : { relative: true as const }) });
        }
      }
      assertWord("     /srv/proj/app/module.py:243:12:foo", "/srv/proj/app/module.py:243:12", { path: "/srv/proj/app/module.py", line: 243 });
      assertWord("     /srv/proj/app/module.py-244-    code", "/srv/proj/app/module.py-244", { path: "/srv/proj/app/module.py", line: 244 });
      // File names hold the same dashes. Rotated logs and numbered files stay whole, and
      // hovering a row and selecting it never disagree.
      const dashed: ReadonlyArray<readonly [string, string]> = [
        ["/srv/logs/server.log-2026-12-24.gz", "/srv/logs/server.log-2026-12-24.gz"],
        ["/srv/logs/server.log-2026-12-24", "/srv/logs/server.log-2026-12-24"],
        ["/srv/repo/a.py-1-test.txt", "/srv/repo/a.py-1-test.txt"],
        ["/srv/repo/a.py-1-test", "/srv/repo/a.py-1-test"],
        ["/srv/proj/a.csv-1-2", "/srv/proj/a.csv-1-2"],
        ["/srv/proj/a.csv-1-2.", "/srv/proj/a.csv-1-2"],
        ["src/a.py-1-test.txt", "/srv/repo/src/a.py-1-test.txt"],
        ["/srv/repo/a.py-1-test.txt:3:foo", "/srv/repo/a.py-1-test.txt:3"],
        ["/srv/proj/a.py-244-    return x", "/srv/proj/a.py:244"],
        ["  \u23bf  /srv/proj/a.py-244-def foo():", "/srv/proj/a.py:244"],
        ["  \u23bf  /srv/proj/a.py:243:def foo():", "/srv/proj/a.py:243"],
        ["src/a.py-244-    return x", "/srv/repo/src/a.py:244"],
        ["'/srv/proj'/a.py-244-    return x", "/srv/proj/a.py:244"],
        ["/srv/proj/a.py-244-", "/srv/proj/a.py:244"],
        ["/srv/proj/a.py-244-}", "/srv/proj/a.py:244"],
        ["/srv/proj/a.py-244-import os", "/srv/proj/a.py:244"],
        ["/srv/proj/a.py-244-os.path.join(a, b)", "/srv/proj/a.py:244"],
        ["/srv/proj/a.js-3-module.exports = {", "/srv/proj/a.js:3"],
        ["/srv/proj/a.yml-3-services:", "/srv/proj/a.yml:3"],
        ["/srv/proj/a.csv-3-1,2,3", "/srv/proj/a.csv:3"],
        ["/srv/logs/app.log-3-2026-12-24 10:00:00 INFO start", "/srv/logs/app.log:3"],
        ["/srv/logs/app.log-3-192.168.1.1 - - GET", "/srv/logs/app.log:3"],
        ["/srv/notes/a.md-3-1. First item", "/srv/notes/a.md:3"],
        ["/srv/repo/a.py-1-b.py-244-    return x", "/srv/repo/a.py-1-b.py:244"],
      ];
      for (const [text, expected] of dashed) {
        assertDeepEqual(linksIn([text], text.length + 2), [expected], `hover ${text}: got ${linksIn([text], text.length + 2)}`);
        const selected = resolveSingleSelectedLink(text, homeAndRelOpts)?.raw;
        assertEqual(selected, expected, `selection ${text}: got ${selected}`);
      }
      for (const [text, expected] of [
        ["/srv/logs/server.log-2026-12-24.gz was rotated", ["/srv/logs/server.log-2026-12-24.gz"]],
        ["/srv/logs/server.log-2026-12-24  /srv/logs/server.log-2026-12-23", ["/srv/logs/server.log-2026-12-24", "/srv/logs/server.log-2026-12-23"]],
        ["/srv/repo/a.py-1-test.txt, /srv/b/c.py", ["/srv/repo/a.py-1-test.txt", "/srv/b/c.py"]],
        ["/srv/logs/server.log-2026-12-24.gz\u2502", ["/srv/logs/server.log-2026-12-24.gz"]],
      ] as const) assertDeepEqual(linksIn([text], text.length + 2), expected, `${text}: got ${linksIn([text], text.length + 2)}`);

      // 17d. The layout Claude Code draws, at every pane width: a tool call wraps at the pane
      //      width with a 6-column indent, output 5 columns short of it with a 5-column indent.
      //      Words longer than the row are cut; shorter ones move to the next row whole.
      const wrapWords = (text: string, width: number): number[][] => {
        const rows: number[][] = [[]];
        let at = 0;
        text.split(" ").forEach((word, index) => {
          let row = rows.at(-1)!;
          if (index > 0) {
            if (row.length >= width) rows.push(row = []);
            row.push(at - 1);
          }
          const cutHere = 1 + Math.floor((word.length - (width - row.length) - 1) / width);
          if (word.length > width ? Math.floor((word.length - 1) / width) < cutHere : row.length > 0 && word.length > 0 && row.length + word.length > width) {
            rows.push(row = []);
          }
          for (let i = 0; i < word.length; i += 1) {
            if (row.length >= width) rows.push(row = []);
            row.push(at + i);
          }
          at += word.length + 1;
        });
        return rows;
      };
      const layouts: ReadonlyArray<readonly ["call" | "output", string, string, Expected]> = [
        ["call", "(grep -rn \"ucount\" '/srv/proj/app'/src/pkg --include=*.py | head; ls)", "'/srv/proj/app'/src/pkg", { path: "/srv/proj/app/src/pkg" }],
        ["call", "(grep -n x '/srv/proj/app/.private/research/run_v9'/README.md; ls)", "'/srv/proj/app/.private/research/run_v9'/README.md", { path: "/srv/proj/app/.private/research/run_v9/README.md" }],
        ["call", "(cat /srv/proj/app/'sub dir'/deeper/notes.md)", "/srv/proj/app/'sub dir'/deeper/notes.md", { path: "/srv/proj/app/sub dir/deeper/notes.md" }],
        ["call", "(ls /srv/proj/app/src/pkg/deeper/tree --all)", "/srv/proj/app/src/pkg/deeper/tree", { path: "/srv/proj/app/src/pkg/deeper/tree" }],
        ["output", "/srv/proj/app/src/pkg/module.py:243:            [\"Start\", \"ucount\"],", "/srv/proj/app/src/pkg/module.py:243", { path: "/srv/proj/app/src/pkg/module.py", line: 243 }],
        ["output", "/srv/proj/app/src/pkg/module.py:1328:    #     col_count = 1", "/srv/proj/app/src/pkg/module.py:1328", { path: "/srv/proj/app/src/pkg/module.py", line: 1328 }],
        ["output", "/srv/proj/app/src/pkg/module.py:243:def foo(a):", "/srv/proj/app/src/pkg/module.py:243", { path: "/srv/proj/app/src/pkg/module.py", line: 243 }],
        ["output", "src/pkg/deeper/nested/module.py:243:   code", "src/pkg/deeper/nested/module.py:243", { path: "/srv/repo/src/pkg/deeper/nested/module.py", line: 243, relative: true }],
        ["output", "/srv/proj/app/docs/guide/index.md", "/srv/proj/app/docs/guide/index.md", { path: "/srv/proj/app/docs/guide/index.md" }],
        ["output", "/srv/logs/archive/server.log-2026-12-24.gz", "/srv/logs/archive/server.log-2026-12-24.gz", { path: "/srv/logs/archive/server.log-2026-12-24.gz" }],
        ["output", "/srv/proj/app/src/pkg/module.py-1-test", "/srv/proj/app/src/pkg/module.py-1-test", { path: "/srv/proj/app/src/pkg/module.py-1-test" }],
        ["output", "/srv/proj/app/src/pkg/module.py-1328-def foo(a):", "/srv/proj/app/src/pkg/module.py-1328", { path: "/srv/proj/app/src/pkg/module.py", line: 1328 }],
        ["call", "(cat '/srv/my docs/plan.md')", "/srv/my docs/plan.md", { path: "/srv/my docs/plan.md" }],
        ["call", "(cat '/srv/my big project docs/spring release plan.md'; ls)", "/srv/my big project docs/spring release plan.md", { path: "/srv/my big project docs/spring release plan.md" }],
        ["call", "(cat '/srv/my project/documentation-and-planning/release/quarterly plan.md')", "/srv/my project/documentation-and-planning/release/quarterly plan.md", { path: "/srv/my project/documentation-and-planning/release/quarterly plan.md" }],
      ];
      for (let cols = 30; cols <= 124; cols += 1) {
        for (const [kind, text, visible, expected] of layouts) {
          const indent = kind === "call" ? 6 : 5;
          const wrapped = wrapWords(text, kind === "call" ? cols - 6 : cols - 10);
          // The same row twice, as consecutive matches print it: neither may swallow the other.
          const drawn = [...wrapped, ...wrapped].map((row) => `${" ".repeat(indent)}${row.map((offset) => text[offset]).join("")}`);
          const extracted = drawn.map((row) => {
            const columns = Array.from({ length: cols }, (_, col) => col);
            return { text: row.padEnd(cols), charStartCol: columns, charEndCol: columns.map((col) => col + 1) };
          });
          const source = { rowCount: drawn.length, cols, isWrapped: () => false, extractRow: (r: number) => extracted[r] };
          const from = text.indexOf(visible);
          drawn.forEach((_, r) => wrapped[r % wrapped.length]!.forEach((offset, x) => {
            if (offset < from || offset >= from + visible.length || text[offset] === " ") return;
            const hit = resolveLinkAt(source, r, indent + x, homeAndRelOpts);
            assertDeepEqual(
              [hit?.file?.path, hit?.file?.line, hit?.relative],
              [expected.path, expected.line, expected.relative],
              `${kind} at ${cols} cols, row ${r} col ${indent + x} of ${JSON.stringify(drawn)}: got ${hit?.raw}`,
            );
          }));
        }
      }

      // 17e. Rows that only look cut: a list of paths, or the next word of a command.
      const listCols = 40;
      const exact = (path: string): string => `     ${path.padEnd(listCols - 10, "z")}`;
      assertDeepEqual(
        linksIn([exact("/srv/proj/app/src/a"), exact("/srv/proj/app/src/b")], listCols),
        [exact("/srv/proj/app/src/a").trim(), exact("/srv/proj/app/src/b").trim()],
        "paths that exactly fill their rows stay separate",
      );
      const quotedRow = `      ${"'/srv/proj'/app/".padEnd(listCols - 6, "q")}`;
      assertDeepEqual(linksIn([quotedRow, "      '/opt/other'/b.py"], listCols), [quotedRow.trim().replaceAll("'", ""), "/opt/other/b.py"], "a row that opens a quote starts a new word");
      assertDeepEqual(linksIn(["      tmux -S sock -f /srv/proj/dev/null".padEnd(listCols, " ").trimEnd(), "      new-session -d"], listCols), ["/srv/proj/dev/null"], "a word that fits its row was never cut");
      assertDeepEqual(linksIn([`      ls ${"/srv/proj/app/".padEnd(listCols - 9, "q")}`, "      --all --color"], listCols), ["/srv/proj/app/".padEnd(listCols - 9, "q")], "a flag is the next word");

      const brokenQuotes: ReadonlyArray<readonly [readonly string[], number, readonly string[]]> = [
        [["cat '/srv/my", "      docs/plan.md'"], 24, ["/srv/my docs/plan.md"]],
        [["cat \"/srv/my", "      docs/plan.md\""], 24, ["/srv/my docs/plan.md"]],
        // The first row is exactly full, but no word is longer than a row, so none was cut.
        [[`${"      cat -n notes.md".padEnd(32, " ")}'/srv/my`.padStart(40), "      docs/plan.md'"], 40, ["/srv/repo/notes.md", "/srv/my docs/plan.md"]],
        // `docs/plan.md` had room on the first row, so the break was there before the TUI drew it.
        [["cat '/srv/my", "      docs/plan.md'"], 40, ["/srv/my", "/srv/repo/docs/plan.md"]],
        [["cat '/srv/my", "", "      docs/plan.md'"], 24, ["/srv/my", "/srv/repo/docs/plan.md"]],
        [["cat '/srv/my", "      docs/plan.md\""], 24, ["/srv/my", "/srv/repo/docs/plan.md"]],
        // Sentences, commands and lists between quotes keep the links they have on one row.
        [["      echo '/srv/app was", "      moved to x.py'"], 30, ["/srv/app", "/srv/repo/x.py"]],
        [["      sh -c '/srv/run.sh", "      reports/x.csv'"], 30, ["/srv/run.sh", "/srv/repo/reports/x.csv"]],
        [["      '/usr/bin/env python", "      tools/x.py'"], 30, ["/usr/bin/env", "/srv/repo/tools/x.py"]],
        [["      '/srv/tool build", "      --flag docs/plan.md'"], 30, ["/srv/tool", "/srv/repo/docs/plan.md"]],
        [["      '/srv/a/first", "      /srv/b/second.md'"], 30, ["/srv/a/first", "/srv/b/second.md"]],
        [["      '/srv/my notes and", "      some other text'"], 30, ["/srv/my"]],
      ];
      for (const [rows, cols, expected] of brokenQuotes) assertDeepEqual(linksIn(rows, cols), expected, `${JSON.stringify(rows)} at ${cols}: got ${JSON.stringify(linksIn(rows, cols))}`);
      const styledRows = ["cat '/srv/my", "      docs/plan.md'"].map((row, r) => ({ cells: Array.from(row, (chars) => ({ chars, underline: r === 0 })) }));
      const styled = bufferLineSource(makeMockBuffer(24, styledRows), 24);
      assertDeepEqual(
        [resolveLinkAt(styled, 0, 6, homeAndRelOpts)?.raw, resolveLinkAt(styled, 1, 8, homeAndRelOpts)?.raw],
        ["/srv/my", "/srv/repo/docs/plan.md"],
        "an underline that ends with the row ends the word",
      );

      // 17f. Selections read the same way, and a list of quoted paths is never joined.
      const selections: ReadonlyArray<readonly [string, string | undefined]> = [
        ["/srv/proj/app/module.py:243", "/srv/proj/app/module.py:243"],
        ["/srv/proj/app/module.py:243:", "/srv/proj/app/module.py:243"],
        ["/srv/proj/app/module.py:243:def", "/srv/proj/app/module.py:243"],
        ["'/srv/proj/app'/src/file.py", "/srv/proj/app/src/file.py"],
        ["`'/srv/proj/app'/src/file.py:243:`", "/srv/proj/app/src/file.py:243"],
        ["('/srv/proj/app'/src/file.py);", "/srv/proj/app/src/file.py"],
        ["'/srv/a b'/'c d'", "/srv/a b/c d"],
        ["~/'sub dir'/file.py", "/home/demo/sub dir/file.py"],
        ["'~'/sub/x.py", undefined],
        ["'/srv/proj/app'/../x", undefined],
        ["'/srv/proj/app'/*.py", undefined],
        ["/srv/proj/app'/src/x.py", undefined],
        ["'/srv/a/b','/srv/c/d'", undefined],
      ];
      for (const [selected, expected] of selections) {
        const hit = resolveSingleSelectedLink(selected, homeAndRelOpts);
        assertEqual(hit?.raw, expected, `selection ${JSON.stringify(selected)}: got ${hit?.raw}`);
      }
      assertEqual(
        unwrapHardWrappedLinkSelection("'/srv/proj/app'/src/\n      pkg/module.py:12"),
        "'/srv/proj/app'/src/pkg/module.py:12",
        "a copied quoted word keeps its quotes",
      );
      const longDir = "/srv/workspace/project/packages/analysis/one";
      for (const separator of [",\n", "\n"]) {
        assertEqual(unwrapHardWrappedLinkSelection(`'${longDir}'${separator}'${longDir}'`), undefined, "a list of quoted paths keeps its line breaks");
      }

      // 17g. No input makes the scanner or its patterns backtrack.
      const hostile: ReadonlyArray<readonly [string, (n: number) => string]> = [
        ["quotes", (n) => "'".repeat(n)],
        ["alternating quotes", (n) => "'\"".repeat(n / 2)],
        ["openers", (n) => "('/a".repeat(n / 4)],
        ["unclosed", (n) => `"${" '/a/b".repeat(n / 6)}`],
        ["quoted words", (n) => `'/a${" b".repeat(n / 2)}!`],
        ["joined pieces", (n) => "a/'b'".repeat(n / 5)],
        ["slashes", (n) => `${"/a".repeat(n / 2)}'`],
        ["context rows", (n) => `${"a.py-1".repeat(n / 6)}`],
        ["dots", (n) => `${".a".repeat(n / 2)}-1`],
        ["dashed names", (n) => `${"a.py-1-".repeat(n / 7)} x`],
        ["name then punctuation", (n) => `a.py-1-b${"),".repeat(n / 2)}x`],
      ];
      for (const [name, make] of hostile) {
        const text = make(12_000);
        const source = bufferLineSource(makeMockBuffer(text.length, [asciiRow(text, text.length)]), text.length);
        const row = source.extractRow(0)!;
        const t0 = performance.now();
        resolveLinkAt({ rowCount: 1, cols: text.length, isWrapped: () => false, extractRow: () => row }, 0, text.length >> 1, homeAndRelOpts);
        const elapsed = performance.now() - t0;
        assertEqual(elapsed < 400, true, `${name}: 12k characters took ${elapsed.toFixed(1)}ms`);
      }
      // 18. LinkHoverCellCache reuses unchanged cell results (hits and misses)
      //     and invalidates on every cell, buffer, scroll, geometry, fold, OSC,
      //     and options change.
      {
        const cache = new LinkHoverCellCache<string | undefined>();
        const baseKey: LinkHoverCacheKey = {
          surface: "terminal",
          row: 12,
          col: 8,
          bufferVersion: 4,
          bufferType: "normal",
          evictionOffset: 0,
          scrollTop: 120,
          viewportY: 10,
          cols: 120,
          rows: 36,
          generation: 1,
          selectEpoch: 0,
          foldRevision: -1,
          oscRangeKey: "",
          optionsKey: "/file\0local\0/srv/proj\0/home/demo\0local",
        };
        assertEqual(cache.get(baseKey).hit, false, "cold hover cache must miss");
        cache.set(baseKey, "https://example.test/hit");
        const sameHit = cache.get({ ...baseKey });
        assertEqual(sameHit.hit, true, "identical hover key must hit");
        if (sameHit.hit) assertEqual(sameHit.value, "https://example.test/hit", "hover hit returns cached value");

        const mutations: ReadonlyArray<readonly [string, Partial<LinkHoverCacheKey>]> = [
          ["surface", { surface: "reader" }],
          ["row", { row: 13 }],
          ["col", { col: 9 }],
          ["bufferVersion", { bufferVersion: 5 }],
          ["bufferType", { bufferType: "alternate" }],
          ["evictionOffset", { evictionOffset: 1 }],
          ["scrollTop", { scrollTop: 140 }],
          ["viewportY", { viewportY: 11 }],
          ["cols", { cols: 100 }],
          ["rows", { rows: 30 }],
          ["generation", { generation: 2 }],
          ["selectEpoch", { selectEpoch: 1 }],
          ["foldRevision", { foldRevision: 3 }],
          ["oscRangeKey", { oscRangeKey: "1:https://x.test:1,1-5,1" }],
          ["optionsKey", { optionsKey: "/file\0local\0/other\0/home/demo\0local" }],
        ];
        for (const [field, patch] of mutations) {
          assertEqual(cache.get({ ...baseKey, ...patch }).hit, false, `changing ${field} must invalidate hover cache`);
        }

        // Caching a negative miss (`undefined`) also prevents repeated scans on non-link cells.
        cache.set(baseKey, undefined);
        const missCached = cache.get({ ...baseKey });
        assertEqual(missCached.hit, true, "cached undefined miss must hit");
        if (missCached.hit) assertEqual(missCached.value, undefined, "cached miss preserves undefined");
        cache.invalidate();
        assertEqual(cache.get(baseKey).hit, false, "invalidate() must clear hover cache");
      }
    }
  }

  console.log("TERMINAL_LINKS_UNIT_PASS");
}

void runStatVerifierTests().catch((err) => {
  console.error(err);
  throw err;
});
