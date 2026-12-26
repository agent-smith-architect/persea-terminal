import {
  escapeHtml,
  extractFrozenRangeRichCopy,
  extractLiveSelectionRichCopy,
  extractNormalBufferLinkText,
  extractNormalBufferRangeRichCopy,
  extractNormalBufferRangeText,
  renderStyledRowsToHtml,
  richCopyFontFamily,
  sanitizeCssColor,
  sanitizeCssFontFamily,
} from "../src/terminal_rich_copy";
import type { IBufferCell, IBufferLine, Terminal } from "@xterm/xterm";
import { extractBufferLineRuns } from "../src/terminal_history_backdrop";
import type { FrozenTerminalSnapshot } from "../src/frozen_terminal_snapshot";

function assertOk(value: unknown, message = "Expected truthy value"): asserts value {
  if (!value) throw new Error(message);
}
function assertEqual<T>(actual: T, expected: T, message?: string): void {
  if (actual !== expected) throw new Error(message ?? `${String(actual)} !== ${String(expected)}`);
}

// Escaping and CSS sanitization
assertEqual(escapeHtml(`<script>"&'</script>`), "&lt;script&gt;&quot;&amp;&#39;&lt;/script&gt;");
assertEqual(sanitizeCssColor("#00ff88"), "#00ff88");
assertEqual(sanitizeCssColor("rgb(10, 20, 30)"), "rgb(10, 20, 30)");
assertEqual(sanitizeCssColor("red; background:url(javascript:alert(1))"), undefined);
assertEqual(sanitizeCssFontFamily(`"JetBrains Mono"; background:red`), "'JetBrains Mono' background:red");
assertEqual(
  richCopyFontFamily("ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace"),
  "Menlo, Monaco, Consolas, monospace",
);
assertEqual(
  richCopyFontFamily("ui-monospace, monospace"),
  "Menlo, Consolas, DejaVu Sans Mono, Liberation Mono, Monaco, monospace",
);
assertEqual(richCopyFontFamily("JetBrains Mono, monospace"), "JetBrains Mono, monospace");

// Styled HTML preserves colors, bold/italic/underline/strikethrough, trims unstyled tails,
// joins wrapped lines, and keeps colored background trailing spaces intact.
const html = renderStyledRowsToHtml([
  {
    isWrapped: false,
    segments: [
      { text: "PASS", style: { foreground: "#50fa7b", bold: true } },
      { text: " <ok>   ", style: {} },
    ],
  },
  {
    isWrapped: false,
    segments: [
      { text: "wrap-start-", style: { italic: true, underline: true } },
    ],
  },
  {
    isWrapped: true,
    segments: [
      { text: "wrap-end", style: { foreground: "#ff5555", strikethrough: true } },
    ],
  },
  {
    isWrapped: false,
    segments: [
      { text: "secret", style: { invisible: true } },
      { text: "BADGE ", style: { foreground: "#111318", background: "#8fc7ff" } },
    ],
  },
], {
  fontFamily: "JetBrains Mono, monospace",
  fontSizePixels: 14,
  background: "#111318",
  foreground: "#f3f4f6",
});

assertOk(html.startsWith('<pre style="margin:0;font-family:JetBrains Mono, monospace;line-height:1.35;white-space:pre-wrap;">'));
assertOk(html.endsWith("</pre>"));
assertOk(!html.includes("background-color:#111318"), "terminal canvas background must not be painted onto copied output");
assertOk(!html.includes("font-size:"), "fixed terminal pixel font-size must not shrink pasted document text");
assertOk(html.includes('<span style="color:#50fa7b;font-weight:700">PASS</span> &lt;ok&gt;\n'));
assertOk(html.includes('<span style="font-style:italic;text-decoration:underline">wrap-start-</span><span style="color:#ff5555;text-decoration:line-through">wrap-end</span>\n'));
assertOk(!html.includes("secret"), "invisible text must never leak into rich HTML");
assertOk(html.includes('<span style="color:#111318;background-color:#8fc7ff">BADGE </span>'), "colored background trailing space must be preserved");

// Explicit non-default background highlights with default foreground still pair
// a contrasting foreground color, while canvas-matching backgrounds stay transparent.
const highlightHtml = renderStyledRowsToHtml([
  {
    isWrapped: false,
    segments: [
      { text: "plain", style: { background: "#faf4ed" } },
      { text: " ", style: {} },
      { text: "DIFF", style: { background: "#234a2e" } },
    ],
  },
], {
  fontFamily: "monospace",
  background: "#faf4ed",
  foreground: "#575279",
});
assertOk(!highlightHtml.includes("#faf4ed"), "canvas-matching light background must not paint white stripes");
assertOk(highlightHtml.includes('<span style="color:#575279;background-color:#234a2e">DIFF</span>'), "explicit highlight background must carry contrasting foreground");

// Frozen snapshot slicing slices styled runs across line boundaries accurately.
const snapshot: FrozenTerminalSnapshot = {
  bufferType: "normal",
  columns: 20,
  rows: 4,
  baseY: 0,
  viewportY: 0,
  fontFamily: "ui-monospace, monospace",
  fontSizePixels: 13,
  rowHeightPixels: 18,
  lines: [
    {
      text: "hello green world   ",
      copyText: "hello green world   ",
      isWrapped: false,
      segments: [
        { text: "hello ", style: {} },
        { text: "green", style: { foreground: "#22cc66", bold: true } },
        { text: " world   ", style: {} },
      ],
    },
    {
      text: "line two            ",
      copyText: "line two            ",
      isWrapped: false,
      segments: [
        { text: "line ", style: { foreground: "#6699ff" } },
        { text: "two            ", style: {} },
      ],
    },
  ],
};

const frozen = extractFrozenRangeRichCopy(
  snapshot,
  { row: 0, offset: 3 },
  { row: 1, offset: 8 },
  { background: "#0b0f14", foreground: "#e6edf3" },
);
assertOk(frozen);
assertEqual(frozen.plain, "lo green world\nline two");
assertOk(!frozen.html.includes("background-color:#0b0f14"), "frozen copy must not emit terminal canvas background");
assertOk(frozen.html.includes("font-family:Menlo, Consolas, DejaVu Sans Mono, Liberation Mono, Monaco, monospace;"), "frozen copy must replace unportable ui-monospace with concrete portable monospace stack");
assertOk(frozen.html.includes('lo <span style="color:#22cc66;font-weight:700">green</span> world\n<span style="color:#6699ff">line </span>two'));

// Live xterm rectangular (Alt-drag column) selection must never leak unselected
// text outside the selected column box, and mismatched plain text fails closed.
function fakeCell(ch: string, fgRgb?: number) {
  return {
    getWidth: () => 1,
    getChars: () => ch,
    isFgDefault: () => fgRgb === undefined,
    isBgDefault: () => true,
    isFgRGB: () => fgRgb !== undefined,
    isFgPalette: () => false,
    isBgRGB: () => false,
    isBgPalette: () => false,
    getFgColor: () => fgRgb ?? 0,
    getBgColor: () => 0,
    isBold: () => false,
    isDim: () => false,
    isItalic: () => false,
    isUnderline: () => false,
    isInverse: () => false,
    isStrikethrough: () => false,
    isInvisible: () => false,
    isBlink: () => false,
    isOverline: () => false,
  };
}
// A plain run can skip color resolution, but wide leads, continuation cells
// and styled cells must retain their exact boxes, text and attributes.
{
  const scratch = {} as IBufferCell;
  const cell = (text: string, width = 1) => ({
    ...fakeCell(text), getWidth: () => width, isInverse: () => 0, isAttributeDefault: () => true,
  });
  const cells = [
    { ...cell("a"), isFgRGB: () => { throw new Error("resolved a plain cell's color"); } },
    cell(""), cell("é"), cell("e\u0301"), cell("界", 2), cell("", 0), cell("\u0301", 0),
    { ...cell("X"), isAttributeDefault: () => false, isBold: () => 1, isFgRGB: () => true, getFgColor: () => 0xff5555 },
    { ...cell("Y"), isAttributeDefault: () => false, isInvisible: () => 1 },
    cell("z"),
  ];
  const line = {
    getCell(col: number, target?: IBufferCell) {
      assertEqual(target, scratch, "history extraction must reuse its scratch cell");
      return cells[col];
    },
  } as unknown as IBufferLine;
  const runs = extractBufferLineRuns(line, cells.length, {}, true, scratch);
  const plain = { fgKey: "" };
  assertEqual(JSON.stringify(runs), JSON.stringify([
    { text: "a ée\u0301", style: plain },
    { text: "界\u0301", style: plain, cellSpan: 2 },
    { text: "X", style: { foreground: "#ff5555", fgKey: `r:${0xff5555}`, bold: true } },
    { text: "Y", style: { fgKey: "", invisible: true } },
    { text: "z", style: plain },
  ]));
  assertOk(runs.every((run) => Object.isFrozen(run) && Object.isFrozen(run.style)));
}

function fakeLine(text: string, fgRgb?: number, isWrapped = false) {
  return {
    isWrapped,
    getCell: (col: number) => (col >= 0 && col < text.length ? fakeCell(text[col]!, fgRgb) : fakeCell(" ")),
  };
}
const rectLines = [
  fakeLine("A1first", 0x22cc66),
  fakeLine("B2other", 0x6699ff),
  fakeLine("C3third", 0xff5555),
];
const rectTerminal = {
  cols: 10,
  options: { fontFamily: "monospace", fontSize: 14, theme: { background: "#0b0f14", foreground: "#e6edf3" } },
  hasSelection: () => true,
  getSelection: () => "1\n2\n3",
  getSelectionPosition: () => ({ start: { x: 1, y: 0 }, end: { x: 2, y: 2 } }),
  buffer: { active: { length: rectLines.length, getLine: (row: number) => rectLines[row] } },
} as unknown as Terminal;
const rectRich = extractLiveSelectionRichCopy(rectTerminal, 14);
assertOk(rectRich, "rectangular column selection should produce rich HTML");
assertEqual(rectRich.plain, "1\n2\n3");
assertOk(rectRich.html.includes("font-family:Menlo, Consolas, DejaVu Sans Mono, Liberation Mono, Monaco, monospace;"));
assertOk(rectRich.html.includes("#22cc66") && rectRich.html.includes("#6699ff") && rectRich.html.includes("#ff5555"));
const rectBody = rectRich.html.replace(/^<pre[^>]*>|<\/pre>$/g, "");
assertOk(!rectBody.includes("first") && !rectBody.includes("other") && !rectBody.includes("third") && !rectBody.includes("A") && !rectBody.includes("B") && !rectBody.includes("C"), "rectangular rich HTML disclosed unselected adjacent characters");

// Long soft-wrapped URL (>16 physical rows, 0 hard breaks) must resolve in Reader
// just like the live terminal, while >16 hard breaks still bail out early.
{
  const cols = 40;
  const longUrl = `https://auth.example.com/oauth?token=${"a".repeat(960)}`;
  const wrappedLines: Array<ReturnType<typeof fakeLine>> = [];
  for (let off = 0; off < longUrl.length; off += cols) {
    wrappedLines.push(fakeLine(longUrl.slice(off, off + cols), undefined, off > 0));
  }
  assertOk(wrappedLines.length > 17, "soft-wrapped URL fixture must exceed 17 physical rows");
  const lastLen = longUrl.length - (wrappedLines.length - 1) * cols;
  const softTerm = {
    cols,
    buffer: { normal: { getNullCell: () => undefined, getLine: (row: number) => wrappedLines[row] } },
  } as unknown as Terminal;
  const resolvedLong = extractNormalBufferLinkText(softTerm, {
    start: { x: 0, y: 0 },
    end: { x: lastLen, y: wrappedLines.length - 1 },
  });
  assertEqual(resolvedLong, longUrl, "long soft-wrapped URL must not be dropped by physical row count");

  const hardLines = Array.from({ length: 19 }, (_, i) => fakeLine(`row${i}`, undefined, false));
  let hardReads = 0;
  const hardTerm = {
    cols,
    buffer: { normal: { getNullCell: () => undefined, getLine: (row: number) => {
      hardReads += 1;
      return hardLines[row];
    } } },
  } as unknown as Terminal;
  const rejectedHard = extractNormalBufferLinkText(hardTerm, {
    start: { x: 0, y: 0 },
    end: { x: 4, y: hardLines.length - 1 },
  });
  assertEqual(rejectedHard, undefined, "more than 16 hard breaks must bail out early");
  assertEqual(hardReads, 18, "stop at the first disallowed hard break after the initial row");
}

const mismatchTerminal = {
  ...rectTerminal,
  getSelection: () => "completely-different",
} as unknown as Terminal;
assertEqual(extractLiveSelectionRichCopy(mismatchTerminal, 14), undefined, "mismatched selection must fail closed without emitting HTML");

// Reader Split normal-buffer range extraction: reads terminal.buffer.normal
// directly (even while alternate screen owns buffer.active), joins wrapped
// lines cleanly, normalizes reversed ranges, and preserves portable monospace
// font and ANSI/RGB colors.
const normalLines = [
  fakeLine("prefix-RED", 0xff5555, false),
  fakeLine("wrappedEnd", 0x50fa7b, true),
  fakeLine("afterLine ", 0x6699ff, false),
];
const altLines = [fakeLine("ALT_SCREEN", 0xffffff, false)];
const readerTerminal = {
  cols: 10,
  options: { fontFamily: "ui-monospace, monospace", fontSize: 14, theme: { background: "#0b0f14", foreground: "#e6edf3" } },
  buffer: {
    active: { type: "alternate", length: altLines.length, getLine: (row: number) => altLines[row] },
    normal: { type: "normal", length: normalLines.length, getLine: (row: number) => normalLines[row] },
  },
} as unknown as Terminal;
const readerForward = extractNormalBufferRangeRichCopy(readerTerminal, { start: { x: 7, y: 0 }, end: { x: 5, y: 2 } }, 14);
assertOk(readerForward, "normal-buffer range extraction must work while alt-screen is active");
assertEqual(readerForward.plain, "REDwrappedEnd\nafter");
assertOk(readerForward.html.includes("font-family:Menlo, Consolas, DejaVu Sans Mono, Liberation Mono, Monaco, monospace;"));
assertOk(readerForward.html.includes("#ff5555") && readerForward.html.includes("#50fa7b") && readerForward.html.includes("#6699ff"));
assertOk(!readerForward.html.includes("ALT_SCREEN"), "normal-buffer copy must never leak alternate-screen content");
const readerReversed = extractNormalBufferRangeRichCopy(readerTerminal, { start: { x: 5, y: 2 }, end: { x: 7, y: 0 } }, 14);
assertEqual(readerReversed?.plain, readerForward.plain, "reversed reader range must normalize cleanly");
assertEqual(extractNormalBufferRangeRichCopy(readerTerminal, { start: { x: 3, y: 1 }, end: { x: 3, y: 1 } }), undefined, "empty range must return undefined");
assertEqual(extractNormalBufferRangeText(readerTerminal, { start: { x: 5, y: 2 }, end: { x: 7, y: 0 } }), readerForward.plain, "text alone reads the same cells, from either end");
assertEqual(extractNormalBufferRangeText(readerTerminal, { start: { x: 3, y: 1 }, end: { x: 3, y: 1 } }), "", "an empty range has no text");

// ANSI SGR 8 concealed (invisible) cells must be masked in BOTH plain text and rich HTML.
const concealedLine = {
  isWrapped: false,
  getCell: (col: number) => {
    const text = "pub SECRET end";
    if (col < 0 || col >= text.length) return fakeCell(" ");
    const base = fakeCell(text[col]!);
    if (col >= 4 && col < 10) return { ...base, isInvisible: () => true };
    return base;
  },
};
const concealedTerminal = {
  cols: 14,
  options: { fontFamily: "monospace", fontSize: 14, theme: { background: "#0b0f14", foreground: "#e6edf3" } },
  buffer: {
    active: { type: "normal", length: 1, getLine: () => concealedLine },
    normal: { type: "normal", length: 1, getLine: () => concealedLine },
  },
} as unknown as Terminal;
const concealedCopy = extractNormalBufferRangeRichCopy(concealedTerminal, { start: { x: 0, y: 0 }, end: { x: 14, y: 0 } }, 14);
assertOk(concealedCopy);
assertEqual(concealedCopy.plain, "pub        end", "SGR 8 concealed text must be masked to spaces in plain text");
assertOk(!concealedCopy.plain.includes("SECRET") && !concealedCopy.html.includes("SECRET"), "SGR 8 concealed text must never leak into plain or HTML");
assertEqual(extractNormalBufferRangeText(concealedTerminal, { start: { x: 0, y: 0 }, end: { x: 14, y: 0 } }), concealedCopy.plain, "nor into text alone");

// TUI hard-wrapped underlined URLs inside multi-line bullet lists unwrap cleanly
// in BOTH plain text and rich HTML across live xterm and frozen snapshots,
// while leaving non-link lines, code blocks, rectangular selections, and
// underlined headings untouched.
{
  function makeUnderlinedLine(
    parts: ReadonlyArray<Readonly<{ text: string; underline?: boolean }>>,
    cols: number,
  ) {
    const cells: Array<ReturnType<typeof fakeCell>> = [];
    for (const part of parts) {
      for (const ch of part.text) {
        const base = fakeCell(ch);
        cells.push(part.underline ? { ...base, isUnderline: () => true } : base);
      }
    }
    while (cells.length < cols) cells.push(fakeCell(" "));
    return {
      isWrapped: false,
      getCell: (col: number) => cells[col] ?? fakeCell(" "),
    };
  }

  const cols = 100;
  const bulletLines = [
    makeUnderlinedLine([
      { text: "  \u2022 Master Index: " },
      { text: "https://reports.example.", underline: true },
    ], cols),
    makeUnderlinedLine([
      { text: "  " },
      { text: "org/app/demo/reports/index.html", underline: true },
    ], cols),
    makeUnderlinedLine([
      { text: "  \u2022 Deep Dive: " },
      { text: "https://reports.example.org/app/demo/reports/2026-12-02_long-topic-", underline: true },
    ], cols),
    makeUnderlinedLine([
      { text: "  " },
      { text: "explainer/index.html", underline: true },
    ], cols),
    makeUnderlinedLine([{ text: "  Next steps: review findings." }], cols),
  ];
  const rawBulletSelection = [
    "  \u2022 Master Index: https://reports.example.",
    "  org/app/demo/reports/index.html",
    "  \u2022 Deep Dive: https://reports.example.org/app/demo/reports/2026-12-02_long-topic-",
    "  explainer/index.html",
    "  Next steps: review findings.",
  ].join("\n");
  const bulletTerm = {
    cols,
    options: { fontFamily: "monospace", fontSize: 14, theme: { background: "#0b0f14", foreground: "#e6edf3" } },
    hasSelection: () => true,
    getSelection: () => rawBulletSelection,
    getSelectionPosition: () => ({ start: { x: 0, y: 0 }, end: { x: 30, y: 4 } }),
    buffer: { active: { length: bulletLines.length, getLine: (row: number) => bulletLines[row] } },
  } as unknown as Terminal;

  const bulletRich = extractLiveSelectionRichCopy(bulletTerm, 14);
  assertOk(bulletRich, "bullet list with underlined wrapped URLs must extract cleanly");
  assertEqual(
    bulletRich.plain,
    [
      "  \u2022 Master Index: https://reports.example.org/app/demo/reports/index.html",
      "  \u2022 Deep Dive: https://reports.example.org/app/demo/reports/2026-12-02_long-topic-explainer/index.html",
      "  Next steps: review findings.",
    ].join("\n"),
    "underlined wrapped URLs in multi-line paragraph must unwrap cleanly without disturbing bullets",
  );
  assertOk(
    bulletRich.html.includes("https://reports.example.org/app/demo/reports/index.html")
      && bulletRich.html.includes("https://reports.example.org/app/demo/reports/2026-12-02_long-topic-explainer/index.html"),
    "rich HTML must also keep unwrapped underlined URLs contiguous",
  );

  // Copy joins these URLs in the reader too; its preview shows the rows as they are.
  const bulletReader = { ...bulletTerm, buffer: { normal: bulletTerm.buffer.active } } as unknown as Terminal;
  const bulletRange = { start: { x: 0, y: 0 }, end: { x: 30, y: 4 } };
  assertEqual(extractNormalBufferRangeRichCopy(bulletReader, bulletRange)?.plain, bulletRich.plain, "the reader's Copy joins wrapped URLs");
  assertEqual(extractNormalBufferRangeText(bulletReader, bulletRange), rawBulletSelection, "text alone keeps the line breaks inside them");

  // Single unstyled wrapped URL selection unwraps in both plain text and HTML.
  const unstyledCols = 70;
  const unstyledLines = [
    makeUnderlinedLine([{ text: "  https://docs.example.org/guides/very-long-" }], unstyledCols),
    makeUnderlinedLine([{ text: "  section/index.html" }], unstyledCols),
  ];
  const unstyledTerm = {
    cols: unstyledCols,
    options: { fontFamily: "monospace", fontSize: 14, theme: { background: "#0b0f14", foreground: "#e6edf3" } },
    hasSelection: () => true,
    getSelection: () => "https://docs.example.org/guides/very-long-\n  section/index.html",
    getSelectionPosition: () => ({ start: { x: 2, y: 0 }, end: { x: 20, y: 1 } }),
    buffer: { active: { length: unstyledLines.length, getLine: (row: number) => unstyledLines[row] } },
  } as unknown as Terminal;
  const unstyledRich = extractLiveSelectionRichCopy(unstyledTerm, 14);
  assertOk(unstyledRich);
  assertEqual(unstyledRich.plain, "https://docs.example.org/guides/very-long-section/index.html");
  assertOk(unstyledRich.html.includes("https://docs.example.org/guides/very-long-section/index.html"));

  // Underlined short URL followed by underlined heading MUST NOT merge.
  const headingLines = [
    makeUnderlinedLine([{ text: "  " }, { text: "https://example.org/first", underline: true }], cols),
    makeUnderlinedLine([{ text: "  " }, { text: "Next Section", underline: true }], cols),
    makeUnderlinedLine([{ text: "  " }, { text: "https://example.org/second", underline: true }], cols),
    makeUnderlinedLine([{ text: "  " }, { text: "Overview", underline: true }], cols),
  ];
  const rawHeading = "  https://example.org/first\n  Next Section\n  https://example.org/second\n  Overview";
  const headingTerm = {
    cols,
    options: { fontFamily: "monospace", fontSize: 14, theme: { background: "#0b0f14", foreground: "#e6edf3" } },
    hasSelection: () => true,
    getSelection: () => rawHeading,
    getSelectionPosition: () => ({ start: { x: 0, y: 0 }, end: { x: 10, y: 3 } }),
    buffer: { active: { length: headingLines.length, getLine: (row: number) => headingLines[row] } },
  } as unknown as Terminal;
  const headingRich = extractLiveSelectionRichCopy(headingTerm, 14);
  assertOk(headingRich);
  assertEqual(headingRich.plain, rawHeading, "underlined headings must never merge onto preceding short URLs");

  // Frozen Select snapshot unwraps underlined wrapped URLs identically.
  const frozenWrapped: FrozenTerminalSnapshot = {
    bufferType: "normal",
    columns: cols,
    rows: 2,
    baseY: 0,
    viewportY: 0,
    fontFamily: "monospace",
    fontSizePixels: 14,
    rowHeightPixels: 18,
    lines: [
      {
        text: "  \u2022 Link: https://reports.example.",
        isWrapped: false,
        segments: [
          { text: "  \u2022 Link: ", style: {} },
          { text: "https://reports.example.", style: { underline: true } },
        ],
      },
      {
        text: "  org/demo/index.html",
        isWrapped: false,
        segments: [
          { text: "  ", style: {} },
          { text: "org/demo/index.html", style: { underline: true } },
        ],
      },
    ],
  };
  const frozenRich = extractFrozenRangeRichCopy(frozenWrapped, { row: 0, offset: 0 }, { row: 1, offset: 21 });
  assertOk(frozenRich);
  assertEqual(frozenRich.plain, "  \u2022 Link: https://reports.example.org/demo/index.html");
  assertOk(frozenRich.html.includes("https://reports.example.org/demo/index.html"));

  // Parenthesized underlined URL + 3-line underlined URL (line 2 >= 50 chars without
  // trailing joiner, short line 3) unwrap cleanly in multi-line rich copy, and
  // parenthesized standalone selection keeps exact plain/HTML parity!
  const parenAndThreeLines = [
    makeUnderlinedLine([
      { text: "  See (" },
      { text: "https://reports.example.", underline: true },
    ], cols),
    makeUnderlinedLine([
      { text: "  " },
      { text: "org/app/index.html", underline: true },
      { text: ") ok" },
    ], cols),
    makeUnderlinedLine([
      { text: "  " },
      { text: "https://reports.example.org/segment-one-reaching-wrap-column", underline: true },
    ], cols),
    makeUnderlinedLine([
      { text: "  " },
      { text: "middle-segment-also-reaching-over-fifty-characters-long", underline: true },
    ], cols),
    makeUnderlinedLine([
      { text: "  " },
      { text: "part3", underline: true },
    ], cols),
  ];
  const rawParenAndThree = [
    "  See (https://reports.example.",
    "  org/app/index.html) ok",
    "  https://reports.example.org/segment-one-reaching-wrap-column",
    "  middle-segment-also-reaching-over-fifty-characters-long",
    "  part3",
  ].join("\n");
  const parenAndThreeTerm = {
    cols,
    options: { fontFamily: "monospace", fontSize: 14, theme: { background: "#0b0f14", foreground: "#e6edf3" } },
    hasSelection: () => true,
    getSelection: () => rawParenAndThree,
    getSelectionPosition: () => ({ start: { x: 0, y: 0 }, end: { x: 7, y: 4 } }),
    buffer: { active: { length: parenAndThreeLines.length, getLine: (row: number) => parenAndThreeLines[row] } },
  } as unknown as Terminal;
  const parenAndThreeRich = extractLiveSelectionRichCopy(parenAndThreeTerm, 14);
  assertOk(parenAndThreeRich);
  assertEqual(
    parenAndThreeRich.plain,
    [
      "  See (https://reports.example.org/app/index.html) ok",
      "  https://reports.example.org/segment-one-reaching-wrap-columnmiddle-segment-also-reaching-over-fifty-characters-longpart3",
    ].join("\n"),
    "parenthesized underlined URL and 3-line wrapped URL must both unwrap cleanly",
  );
  assertOk(parenAndThreeRich.html.includes("https://reports.example.org/app/index.html"));
  assertOk(parenAndThreeRich.html.includes("https://reports.example.org/segment-one-reaching-wrap-columnmiddle-segment-also-reaching-over-fifty-characters-longpart3"));

  const parenSingleLines = [
    makeUnderlinedLine([{ text: "  (https://docs.example.org/guides/very-long-" }], unstyledCols),
    makeUnderlinedLine([{ text: "  section/index.html)" }], unstyledCols),
  ];
  const parenSingleTerm = {
    cols: unstyledCols,
    options: { fontFamily: "monospace", fontSize: 14, theme: { background: "#0b0f14", foreground: "#e6edf3" } },
    hasSelection: () => true,
    getSelection: () => "(https://docs.example.org/guides/very-long-\n  section/index.html)",
    getSelectionPosition: () => ({ start: { x: 2, y: 0 }, end: { x: 21, y: 1 } }),
    buffer: { active: { length: parenSingleLines.length, getLine: (row: number) => parenSingleLines[row] } },
  } as unknown as Terminal;
  const parenSingleRich = extractLiveSelectionRichCopy(parenSingleTerm, 14);
  assertOk(parenSingleRich);
  assertEqual(parenSingleRich.plain, "(https://docs.example.org/guides/very-long-section/index.html)");
  assertOk(parenSingleRich.html.includes("(https://docs.example.org/guides/very-long-section/index.html)"));

  // Style discontinuity veto: an underlined extensionless URL followed by unstyled
  // prose (`passed.`) or a foreground-color change MUST NOT merge in either the
  // styled pass or the text-only fallback, matching live hover/click behavior.
  function makeStyledCopyLine(
    parts: ReadonlyArray<Readonly<{ text: string; underline?: boolean; fgPalette?: number; fgRgb?: number }>>,
    lineCols: number,
  ) {
    const cells: Array<ReturnType<typeof fakeCell>> = [];
    for (const part of parts) {
      for (const ch of part.text) {
        const base = fakeCell(ch, part.fgRgb);
        cells.push({
          ...base,
          isUnderline: () => Boolean(part.underline),
          isFgDefault: () => (part.fgPalette === undefined && part.fgRgb === undefined),
          isFgPalette: () => part.fgPalette !== undefined,
          isFgRGB: () => part.fgRgb !== undefined,
          getFgColor: () => (part.fgPalette ?? part.fgRgb ?? 0),
        });
      }
    }
    while (cells.length < lineCols) cells.push(fakeCell(" "));
    return {
      isWrapped: false,
      getCell: (col: number) => cells[col] ?? fakeCell(" "),
    };
  }

  const vetoCols = 117;
  const prUrl = "https://github.com/example-org/example-terminal-repo-demo/pull/137/checks/889900112233";
  const vetoLines = [
    makeStyledCopyLine([
      { text: "  All 17 checks on PR #137 " },
      { text: prUrl, underline: true },
    ], vetoCols),
    makeStyledCopyLine([
      { text: "  passed. Merging next." },
    ], vetoCols),
  ];
  const rawVetoSelection = `  All 17 checks on PR #137 ${prUrl}\n  passed. Merging next.`;
  const vetoTerm = {
    cols: vetoCols,
    options: { fontFamily: "monospace", fontSize: 14, theme: { background: "#0b0f14", foreground: "#e6edf3" } },
    hasSelection: () => true,
    getSelection: () => rawVetoSelection,
    getSelectionPosition: () => ({ start: { x: 0, y: 0 }, end: { x: 23, y: 1 } }),
    buffer: { active: { length: vetoLines.length, getLine: (row: number) => vetoLines[row] } },
  } as unknown as Terminal;
  const vetoRich = extractLiveSelectionRichCopy(vetoTerm, 14);
  assertOk(vetoRich, "styled discontinuity copy must still succeed");
  assertEqual(
    vetoRich.plain,
    rawVetoSelection,
    "underlined PR URL followed by unstyled `passed.` must NOT merge during rich copy",
  );
  assertOk(!vetoRich.html.includes("889900112233passed."), "HTML rich copy must NOT merge across underline break");

  // Single-URL selection crossing an underline/color discontinuity must ALSO veto
  // the fallback unwrapHardWrappedLinkSelection path (including palette 196 vs RGB red).
  const colorSplitLines = [
    makeStyledCopyLine([{ text: "  " }, { text: prUrl, underline: true, fgPalette: 196 }], vetoCols),
    makeStyledCopyLine([{ text: "  " }, { text: "extra", underline: true, fgRgb: 0xff0000 }], vetoCols),
  ];
  const rawColorSplit = `${prUrl}\n  extra`;
  const colorSplitTerm = {
    cols: vetoCols,
    options: { fontFamily: "monospace", fontSize: 14, theme: { background: "#0b0f14", foreground: "#e6edf3" } },
    hasSelection: () => true,
    getSelection: () => rawColorSplit,
    getSelectionPosition: () => ({ start: { x: 2, y: 0 }, end: { x: 7, y: 1 } }),
    buffer: { active: { length: colorSplitLines.length, getLine: (row: number) => colorSplitLines[row] } },
  } as unknown as Terminal;
  const colorSplitRich = extractLiveSelectionRichCopy(colorSplitTerm, 14);
  assertOk(colorSplitRich);
  assertEqual(
    colorSplitRich.plain,
    rawColorSplit,
    "palette-196 underlined URL + RGB-0xff0000 continuation must veto both styled and fallback unwrapping",
  );

  // Frozen snapshot parity for the exact same palette-196 vs RGB-0xff0000 discontinuity.
  const frozenColorSplit: FrozenTerminalSnapshot = {
    bufferType: "normal",
    columns: vetoCols,
    rows: 2,
    baseY: 0,
    viewportY: 0,
    fontFamily: "monospace",
    fontSizePixels: 14,
    rowHeightPixels: 18,
    lines: [
      {
        text: `  ${prUrl}`,
        copyText: `  ${prUrl}`,
        isWrapped: false,
        segments: [
          { text: "  ", style: {} },
          { text: prUrl, style: { underline: true, foreground: "#ff0000", fgKey: "p:196" } },
        ],
      },
      {
        text: "  extra",
        copyText: "  extra",
        isWrapped: false,
        segments: [
          { text: "  ", style: {} },
          { text: "extra", style: { underline: true, foreground: "#ff0000", fgKey: "r:16711680" } },
        ],
      },
    ],
  };
  const frozenColorCopy = extractFrozenRangeRichCopy(
    frozenColorSplit,
    { row: 0, offset: 2 },
    { row: 1, offset: 7 },
    { background: "#0b0f14", foreground: "#e6edf3" },
  );
  assertOk(frozenColorCopy);
  assertEqual(
    frozenColorCopy.plain,
    rawColorSplit,
    "frozen rich copy must match live rich copy on palette vs RGB fgKey discontinuity",
  );

  // Inverse-video default-fg underlined URL + normally underlined continuation
  // must unwrap cleanly in BOTH live and frozen rich copy via explicit empty fgKey.
  const invPart1 = "https://example.org/inverse-wrap-url-reaching-wrap-column/part-";
  const invPart2 = "tail/index.html";
  const invLiveLines = [
    {
      isWrapped: false,
      getCell: (col: number) => {
        const text = `  ${invPart1}`;
        if (col < 2 || col >= text.length) return fakeCell(col < text.length ? text[col]! : " ");
        const base = fakeCell(text[col]!);
        return { ...base, isUnderline: () => true, isInverse: () => true };
      },
    },
    {
      isWrapped: false,
      getCell: (col: number) => {
        const text = `  ${invPart2}`;
        if (col < 2 || col >= text.length) return fakeCell(col < text.length ? text[col]! : " ");
        const base = fakeCell(text[col]!);
        return { ...base, isUnderline: () => true };
      },
    },
  ];
  const invLiveTerm = {
    cols: 80,
    options: { fontFamily: "monospace", fontSize: 14, theme: { background: "#0b0f14", foreground: "#e6edf3" } },
    hasSelection: () => true,
    getSelection: () => `${invPart1}\n  ${invPart2}`,
    getSelectionPosition: () => ({ start: { x: 2, y: 0 }, end: { x: 2 + invPart2.length, y: 1 } }),
    buffer: { active: { length: invLiveLines.length, getLine: (row: number) => invLiveLines[row] } },
  } as unknown as Terminal;
  const invLiveRich = extractLiveSelectionRichCopy(invLiveTerm, 14);
  assertOk(invLiveRich);
  assertEqual(invLiveRich.plain, `${invPart1}${invPart2}`, "live inverse-video default-fg underlined wrap must unwrap cleanly");
}

console.log("terminal_rich_copy: PASS");
