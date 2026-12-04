import type { IBuffer, IBufferLine, IBufferCell } from "@xterm/xterm";
import type { FrozenTerminalSnapshot, FrozenTerminalRow } from "../src/frozen_terminal_snapshot";
import {
  MAX_LINK_CHARS,
  MAX_LINK_WRAP_ROWS,
  bufferLineSource,
  buildBuiltInFileUrl,
  buildFilePreviewUrl,
  frozenLineSource,
  parseSafeFileUri,
  parseSafeHttpUrl,
  parseSafeLinkTarget,
  parseSafeUnixPathCandidate,
  resolveLinkAt,
  resolveOscLinkUri,
  resolveSingleSelectedLink,
  resolveSingleSelectedUrl,
  type LinkSegment,
} from "../src/terminal_links";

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
}>;

type MockRowSpec = Readonly<{
  isWrapped?: boolean;
  cells: readonly MockCellSpec[];
}>;

function makeBufferCell(spec: MockCellSpec | undefined): IBufferCell {
  const chars = spec?.chars ?? "";
  const width = spec?.width ?? 1;
  const inv = spec?.invisible ? 1 : 0;
  return {
    getWidth: () => width,
    getChars: () => chars,
    getCode: () => (chars ? chars.codePointAt(0) ?? 0 : 0),
    getFgColorMode: () => 0,
    getBgColorMode: () => 0,
    getFgColor: () => 0,
    getBgColor: () => 0,
    isBold: () => 0,
    isItalic: () => 0,
    isDim: () => 0,
    isUnderline: () => 0,
    isBlink: () => 0,
    isInverse: () => 0,
    isInvisible: () => inv,
    isStrikethrough: () => 0,
    isOverline: () => 0,
    isFgRGB: () => false,
    isBgRGB: () => false,
    isFgPalette: () => false,
    isBgPalette: () => false,
    isFgDefault: () => true,
    isBgDefault: () => true,
    isAttributeDefault: () => true,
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

console.log("TERMINAL_LINKS_UNIT_PASS");
