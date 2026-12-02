import {
  escapeHtml,
  extractFrozenRangeRichCopy,
  extractLiveSelectionRichCopy,
  extractNormalBufferRangeRichCopy,
  renderStyledRowsToHtml,
  richCopyFontFamily,
  sanitizeCssColor,
  sanitizeCssFontFamily,
} from "../src/terminal_rich_copy";
import type { Terminal } from "@xterm/xterm";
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

console.log("terminal_rich_copy: PASS");
