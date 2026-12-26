import { Terminal, type IBuffer, type IBufferCell, type IBufferLine } from "@xterm/xterm";
import {
  CallFoldTracker,
  MAX_CALL_FOLD_BYTES,
  MAX_CALL_FOLD_ROWS,
  buildFoldProjection,
  rebaseFoldProjection,
  scanCallFolds,
  type FoldProjection,
} from "../src/terminal_call_folds";

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`terminal_call_folds test failed: ${msg}`);
}

function assertEqual<T>(actual: T, expected: T, msg: string): void {
  if (actual !== expected) {
    throw new Error(`terminal_call_folds test failed (${msg}): got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
  }
}

function writeTerm(term: Terminal, data: string): Promise<void> {
  return new Promise((resolve) => term.write(data, resolve));
}

function makeTerm(cols = 100, rows = 30, scrollback = 500): Terminal {
  return new Terminal({ cols, rows, scrollback, allowProposedApi: true });
}

const GREEN_32_HEADER = "\x1b[1;32m\u2022\x1b[0m \x1b[1mCalled\x1b[0m";
const GREEN_256_HEADER = "\x1b[1;38;5;2m\u2022\x1b[0m \x1b[1mCalled\x1b[0m";

/** Builds a Codex-style hard-wrapped 8-space ctx_execute invocation block. */
function codexHardWrappedCall(options: Readonly<{
  header?: string;
  toolAccentOn?: string;
  toolAccentOff?: string;
  toolName?: string;
  prefixStyle?: string;
  argChunks: readonly string[];
  closeParenOnOwnHardRow?: boolean;
  closeParenDim?: boolean;
  afterParen?: string;
  rightPadSpaces?: number;
}>): string {
  const header = options.header ?? GREEN_32_HEADER;
  const accentOn = options.toolAccentOn ?? "\x1b[38;2;120;180;255m";
  const accentOff = options.toolAccentOff ?? "\x1b[0m";
  const toolName = options.toolName ?? "context-mode.ctx_execute";
  const prefixStyle = options.prefixStyle ?? "\x1b[2m";
  const pad = options.rightPadSpaces ? " ".repeat(options.rightPadSpaces) : "";
  const closeParen = options.closeParenDim ? "\x1b[2m)\x1b[0m" : ")";
  const after = options.afterParen ?? "";
  const lines: string[] = [header];
  const chunks = options.argChunks;
  assert(chunks.length > 0, "argChunks must be non-empty");
  for (let i = 0; i < chunks.length; i += 1) {
    const isLast = i === chunks.length - 1;
    const chunk = chunks[i]!;
    if (i === 0) {
      let row = `${prefixStyle}  \u2514 \x1b[0m${accentOn}${toolName}${accentOff}(\x1b[2m${chunk}\x1b[0m`;
      if (isLast && !options.closeParenOnOwnHardRow) {
        row += `${closeParen}${after}`;
      }
      row += pad;
      lines.push(row);
    } else {
      let row = `        \x1b[2m${chunk}\x1b[0m`;
      if (isLast && !options.closeParenOnOwnHardRow) {
        row += `${closeParen}${after}`;
      }
      row += pad;
      lines.push(row);
    }
  }
  if (options.closeParenOnOwnHardRow) {
    lines.push(`        ${closeParen}${after}${pad}`);
  }
  return lines.join("\r\n");
}

function assertProjectionBijection(proj: FoldProjection, label: string): void {
  const seenSrc = new Set<number>();
  for (let v = 0; v < proj.visibleCount; v += 1) {
    const s = proj.sourceRow(v);
    assert(s >= 0 && s < proj.sourceCount, `${label}: sourceRow(${v})=${s} out of range [0, ${proj.sourceCount})`);
    assert(!seenSrc.has(s), `${label}: duplicate sourceRow ${s}`);
    seenSrc.add(s);
    assertEqual(proj.visibleRow(s), v, `${label}: visibleRow(sourceRow(${v}))`);
    assertEqual(proj.nearestVisibleRow(s), v, `${label}: nearestVisibleRow(${s})`);
  }
  let hiddenTotal = 0;
  for (let s = 0; s < proj.sourceCount; s += 1) {
    const v = proj.visibleRow(s);
    if (v === undefined) {
      hiddenTotal += 1;
      const nearest = proj.nearestVisibleRow(s);
      assert(nearest >= 0 && nearest < proj.visibleCount, `${label}: nearestVisibleRow(${s})=${nearest} out of bounds`);
      const nearestFold = proj.foldAt(nearest);
      assert(nearestFold !== undefined && !nearestFold.expanded, `${label}: hidden row ${s} must snap to collapsed fold invocation row`);
      assert(s > nearestFold.invocationRow && s <= nearestFold.closingRow, `${label}: snapped fold must contain hidden row ${s}`);
    } else {
      assertEqual(proj.sourceRow(v), s, `${label}: sourceRow(visibleRow(${s}))`);
    }
  }
  assertEqual(proj.visibleCount + hiddenTotal, proj.sourceCount, `${label}: visibleCount + hiddenTotal === sourceCount`);
}

function visibleLines(term: Terminal, proj: FoldProjection): string[] {
  const out: string[] = [];
  for (let v = 0; v < proj.visibleCount; v += 1) {
    const line = term.buffer.normal.getLine(proj.sourceRow(v));
    out.push(line ? line.translateToString(true) : "");
  }
  return out;
}

async function testMultiLineAndResultPreservation(): Promise<void> {
  const term = makeTerm(100, 30);
  // First call: 5 folded rows (invocation + 5 hard-wrapped continuation rows) + 8-space indented dim result lines!
  const call1 = codexHardWrappedCall({
    header: GREEN_32_HEADER,
    argChunks: [
      '{"language":"python","code":"def compute():\\n',
      '    total = 0\\n',
      '    for i in range(10):\\n',
      '        total += i\\n',
      '    return total\\n',
      'print(compute())"}',
    ],
    rightPadSpaces: 3, // simulate tmux right-margin padding spaces
  });
  const result1 = [
    "\x1b[2m    \u2514 45\x1b[0m",
    "\x1b[2m        indented-dim-result-line-1\x1b[0m",
    "\x1b[2m        indented-dim-result-line-2\x1b[0m",
  ].join("\r\n");

  // Second call: ANSI 38;5;2 green bullet, 2 folded rows, different RGB accent color.
  const call2 = codexHardWrappedCall({
    header: GREEN_256_HEADER,
    toolAccentOn: "\x1b[38;2;255;160;90m",
    argChunks: [
      '{"language":"shell",',
      '  "code":"echo ok",',
      '  "timeout":5000}',
    ],
  });
  const result2 = "\x1b[2m    \u2514 ok\x1b[0m";

  await writeTerm(term, `intro line\r\n${call1}\r\n${result1}\r\n${call2}\r\n${result2}\r\nfooter line\r\n`);

  const folds = scanCallFolds(term.buffer.normal, term.cols);
  assertEqual(folds.length, 2, "should detect both completed multi-line calls");
  assertEqual(folds[0]!.headerRow, 1, "call1 headerRow");
  assertEqual(folds[0]!.invocationRow, 2, "call1 invocationRow");
  assertEqual(folds[0]!.closingRow, 7, "call1 closingRow");
  assertEqual(folds[0]!.hiddenCount, 5, "call1 hiddenCount === 5");
  assertEqual(folds[1]!.headerRow, 11, "call2 headerRow");
  assertEqual(folds[1]!.invocationRow, 12, "call2 invocationRow");
  assertEqual(folds[1]!.closingRow, 14, "call2 closingRow");
  assertEqual(folds[1]!.hiddenCount, 2, "call2 hiddenCount === 2");

  const proj = buildFoldProjection(term.buffer.normal.length, folds, 1);
  assertProjectionBijection(proj, "multi-line");
  assertEqual(proj.visibleCount, term.buffer.normal.length - 7, "should hide 5 + 2 = 7 rows");

  const shown = visibleLines(term, proj);
  assert(shown.includes("intro line"), "intro visible");
  assert(shown.includes("\u2022 Called"), "header visible");
  assert(shown.some((l) => l.includes("context-mode.ctx_execute(")), "invocation visible");
  assert(shown.includes("    \u2514 45"), "result1 line 0 preserved");
  assert(shown.includes("        indented-dim-result-line-1"), "8-space indented dim result line 1 preserved");
  assert(shown.includes("        indented-dim-result-line-2"), "8-space indented dim result line 2 preserved");
  assert(shown.includes("    \u2514 ok"), "result2 preserved");
  assert(shown.includes("footer line"), "footer preserved");
  assert(!shown.some((l) => l.includes("for i in range(10)")), "folded arg row hidden");
  assert(!shown.some((l) => l.includes('"timeout":5000')), "call2 folded arg row hidden");

  // foldAt hits ONLY invocation rows
  const vInv0 = proj.visibleRow(folds[0]!.invocationRow)!;
  const vInv1 = proj.visibleRow(folds[1]!.invocationRow)!;
  assertEqual(proj.foldAt(vInv0)?.id, folds[0]!.id, "foldAt call1 invocation");
  assertEqual(proj.foldAt(vInv1)?.id, folds[1]!.id, "foldAt call2 invocation");
  assertEqual(proj.foldAt(proj.visibleRow(folds[0]!.headerRow)!), undefined, "foldAt header is undefined");
  assertEqual(proj.foldAt(proj.visibleRow(8)!), undefined, "foldAt result row is undefined");
  term.dispose();
}

async function testSoftWrapsAndMixedContinuations(): Promise<void> {
  const term = makeTerm(60, 30);
  // Write a long continuous invocation that soft-wraps across multiple physical rows (isWrapped === true)
  // AND includes a hard-wrapped 8-space continuation row afterwards!
  const longCode = "a".repeat(55);
  const softPart = `{"language":"python","code":"${longCode}`;
  const hardPart = `    ${"b".repeat(45)}"}`;
  const raw = [
    GREEN_32_HEADER,
    `\x1b[2m  \u2514 \x1b[0m\x1b[36mcontext-mode.ctx_execute\x1b[0m(\x1b[2m${softPart}\x1b[0m`,
    `        \x1b[2m${hardPart}\x1b[0m)`,
    "\x1b[2m    \u2514 done\x1b[0m",
  ].join("\r\n");

  await writeTerm(term, raw + "\r\n");
  // Row 0: header
  // Row 1: invocation (wrapped=false)
  // Row 2: soft-wrap continuation (wrapped=true)
  // Row 3: hard-wrap 8-space continuation (wrapped=false)
  // Row 4: soft-wrap continuation of row 3 (wrapped=true) — depending on length
  assertEqual(term.buffer.normal.getLine(2)?.isWrapped, true, "row 2 must be soft-wrapped");
  const folds = scanCallFolds(term.buffer.normal, term.cols);
  assertEqual(folds.length, 1, "mixed soft-wrap + hard-wrap call must fold");
  const f = folds[0]!;
  assertEqual(f.headerRow, 0, "header at row 0");
  assertEqual(f.invocationRow, 1, "invocation at row 1");
  assert(f.hiddenCount >= 2, `expected >= 2 hidden rows, got ${f.hiddenCount}`);
  const resultRow = f.closingRow + 1;
  assert(
    term.buffer.normal.getLine(resultRow)?.translateToString(true).includes("done"),
    "row right after closingRow must be result row",
  );
  term.dispose();
}

async function testDimParensInsideStringsAndEscapes(): Promise<void> {
  const term = makeTerm(100, 30);
  // Contains dim `})` AND `\"})` AND `\\"})` patterns inside Python/shell string arguments!
  const call = codexHardWrappedCall({
    argChunks: [
      '{"language":"python","code":"x = ({1: 2})\\n',
      'print(\\"})\\")\\n',
      'y = f({a: b})\\n',
      'z = \\"trailing backslash \\\\\\" + \\"})\\""}',
    ],
  });
  await writeTerm(term, `${call}\r\n\x1b[2m    \u2514 survived\x1b[0m\r\n`);
  const folds = scanCallFolds(term.buffer.normal, term.cols);
  assertEqual(folds.length, 1, "dim }) inside string must not terminate early");
  assertEqual(folds[0]!.closingRow, 4, "closingRow must be the true final row");
  assertEqual(folds[0]!.hiddenCount, 3, "must fold all 3 continuation rows");
  term.dispose();
}

async function testClosingParenAloneOnContinuationRow(): Promise<void> {
  // 1) Closing `)` alone on a hard-wrapped 8-space continuation row
  const term1 = makeTerm(90, 20);
  const hardParen = codexHardWrappedCall({
    argChunks: [
      '{"language":"python",',
      '"code":"print(1)"}',
    ],
    closeParenOnOwnHardRow: true,
  });
  await writeTerm(term1, `${hardParen}\r\n\x1b[2m    \u2514 1\x1b[0m\r\n`);
  const folds1 = scanCallFolds(term1.buffer.normal, term1.cols);
  assertEqual(folds1.length, 1, "closing ) on own hard-wrapped 8-space row must fold");
  assertEqual(folds1[0]!.closingRow, 3, "closingRow includes hard-wrapped ) row");
  assertEqual(folds1[0]!.hiddenCount, 2, "hiddenCount includes hard-wrapped ) row");
  term1.dispose();

  // 2) Closing `)` alone on a genuine soft-wrapped row (`isWrapped === true` at col 0!)
  // Prefix "  └ context-mode.ctx_execute(" is 29 cells. Add exactly 31 chars of JSON so `}` lands at col 59 (60th cell)
  // and `)` wraps to col 0 of row 2 with isWrapped === true!
  const term2 = makeTerm(60, 20);
  const json31 = '{"code":"01234567890123456789"}';
  assertEqual(json31.length, 31, "json length exact for wrap test");
  const softParen = `${GREEN_32_HEADER}\r\n\x1b[2m  \u2514 \x1b[0mcontext-mode.ctx_execute(\x1b[2m${json31}\x1b[0m)\r\n\x1b[2m    \u2514 ok\x1b[0m\r\n`;
  await writeTerm(term2, softParen);
  assertEqual(term2.buffer.normal.getLine(2)?.isWrapped, true, "closing ) row must be soft-wrapped");
  assertEqual(term2.buffer.normal.getLine(2)?.getCell(0)?.getChars(), ")", "col 0 of row 2 must be )");
  const folds2 = scanCallFolds(term2.buffer.normal, term2.cols);
  assertEqual(folds2.length, 1, "closing ) alone on soft-wrapped row must fold");
  assertEqual(folds2[0]!.closingRow, 2, "closingRow is the soft-wrapped ) row");
  assertEqual(folds2[0]!.hiddenCount, 1, "hiddenCount is 1");
  term2.dispose();
}

async function testWideUnicodeAndCombiningMarks(): Promise<void> {
  // 1) Real xterm with CJK wide chars, emoji, and combining marks — including CJK forced to wrap at col cols-1!
  const term = makeTerm(50, 20);
  const cjkPayload = `{"code":"print('你好世界 🚀 cafe\u0301 テスト測試')"}`;
  const raw = `${GREEN_32_HEADER}\r\n\x1b[2m  \u2514 \x1b[0m\x1b[35mcontext-mode.ctx_execute\x1b[0m(\x1b[2m${cjkPayload}\x1b[0m)\r\n`;
  await writeTerm(term, raw);
  const folds = scanCallFolds(term.buffer.normal, term.cols);
  assertEqual(folds.length, 1, "wide Unicode CJK/emoji/combining call must fold");
  assert(folds[0]!.hiddenCount >= 1, "must fold wrapped wide Unicode row");
  term.dispose();

  // 2) Synthetic buffer with explicit width-0 cell carrying a combining mark
  const makeCell = (chars: string, width: number, opts: { bold?: boolean; dim?: boolean; fgPal?: number } = {}): IBufferCell => ({
    getWidth: () => width,
    getChars: () => chars,
    getCode: () => (chars ? chars.codePointAt(0) ?? 0 : 0),
    getFgColorMode: () => (opts.fgPal !== undefined ? 1 : 0),
    getBgColorMode: () => 0,
    getFgColor: () => opts.fgPal ?? -1,
    getBgColor: () => -1,
    isBold: () => (opts.bold ? 1 : 0),
    isItalic: () => 0,
    isDim: () => (opts.dim ? 1 : 0),
    isUnderline: () => 0,
    isBlink: () => 0,
    isInverse: () => 0,
    isInvisible: () => 0,
    isStrikethrough: () => 0,
    isOverline: () => 0,
    isFgRGB: () => false,
    isBgRGB: () => false,
    isFgPalette: () => opts.fgPal !== undefined,
    isBgPalette: () => false,
    isFgDefault: () => opts.fgPal === undefined,
    isBgDefault: () => true,
    isAttributeDefault: () => !opts.bold && !opts.dim && opts.fgPal === undefined,
  });
  const makeRow = (cells: IBufferCell[], isWrapped = false): IBufferLine => ({
    length: 60,
    isWrapped,
    getCell: (x: number) => cells[x] ?? makeCell("", 1),
    translateToString: () => cells.map((c) => c.getChars() || " ").join(""),
  });
  const headerCells = [
    makeCell("\u2022", 1, { bold: true, fgPal: 2 }),
    makeCell(" ", 1),
    ..."Called".split("").map((ch) => makeCell(ch, 1, { bold: true })),
  ];
  const invCells = [
    ..."  \u2514 ".split("").map((ch) => makeCell(ch, 1, { dim: true })),
    ..."context-mode.ctx_execute(".split("").map((ch) => makeCell(ch, 1)),
    ...'{"code":"e'.split("").map((ch) => makeCell(ch, 1, { dim: true })),
    makeCell("\u0301", 0, { dim: true }), // explicit width-0 combining mark cell!
    makeCell("中", 2, { dim: true }),
    makeCell("", 0, { dim: true }), // width-0 continuation of wide char
  ];
  const contCells = [
    ..."        ".split("").map((ch) => makeCell(ch, 1)),
    ...'"}'.split("").map((ch) => makeCell(ch, 1, { dim: true })),
    makeCell(")", 1),
  ];
  const lines = [makeRow(headerCells), makeRow(invCells), makeRow(contCells)];
  const mockBuffer: IBuffer = {
    type: "normal",
    cursorX: 0,
    cursorY: 0,
    viewportY: 0,
    baseY: 0,
    length: lines.length,
    getLine: (y: number) => lines[y],
    getNullCell: () => makeCell("", 1),
  };
  const mockFolds = scanCallFolds(mockBuffer, 60);
  assertEqual(mockFolds.length, 1, "explicit width-0 combining mark + width-2 wide char must fold");
}

async function testColumnReflowSequence(): Promise<void> {
  // 120 -> 86 -> 60 -> 120 column reflow using real xterm.resize!
  const term = makeTerm(120, 30);
  const call = codexHardWrappedCall({
    toolAccentOn: "\x1b[38;2;90;200;160m",
    argChunks: [
      '{"language":"python","code":"alpha = 1234567890; beta = 1234567890; gamma = 1234567890\\n',
      'delta = 1234567890; epsilon = 1234567890; zeta = 1234567890\\n',
      'print(alpha + beta + gamma + delta + epsilon + zeta)"}',
    ],
  });
  await writeTerm(term, `before\r\n${call}\r\n\x1b[2m    \u2514 999\x1b[0m\r\nafter\r\n`);

  const tracker = new CallFoldTracker();
  const p120 = tracker.sync(term.buffer.normal, term.cols, 0, term.buffer.normal.baseY);
  assertEqual(p120.folds.length, 1, "120 cols: 1 fold");
  assertEqual(p120.folds[0]!.hiddenCount, 2, "120 cols: 2 hidden rows");
  assertProjectionBijection(p120, "reflow-120-initial");

  // Expand this call before reflowing — reflow must discard expansion IDs!
  tracker.toggleExpanded(p120.folds[0]!.id);
  assertEqual(tracker.isExpanded(p120.folds[0]!.id), true, "expanded before reflow");

  term.resize(86, 30);
  const p86 = tracker.sync(term.buffer.normal, term.cols, 0, term.buffer.normal.baseY);
  assertEqual(p86.folds.length, 1, "86 cols: 1 fold after reflow");
  assert(p86.folds[0]!.hiddenCount >= 2, `86 cols: >= 2 hidden rows (got ${p86.folds[0]!.hiddenCount})`);
  assertEqual(p86.folds[0]!.expanded, false, "column reflow must discard previous expanded IDs");
  assertProjectionBijection(p86, "reflow-86");

  term.resize(60, 30);
  const p60 = tracker.sync(term.buffer.normal, term.cols, 0, term.buffer.normal.baseY);
  assertEqual(p60.folds.length, 1, "60 cols: 1 fold after reflow");
  assert(p60.folds[0]!.hiddenCount > p120.folds[0]!.hiddenCount, "60 cols should have more wrapped hidden rows than 120 cols");
  assertProjectionBijection(p60, "reflow-60");
  assert(visibleLines(term, p60).some((l) => l.includes("999")), "60 cols: result row stays visible");

  term.resize(120, 30);
  const p120Again = tracker.sync(term.buffer.normal, term.cols, 0, term.buffer.normal.baseY);
  assertEqual(p120Again.folds.length, 1, "120 cols restored: 1 fold");
  assertEqual(p120Again.folds[0]!.hiddenCount, 2, "120 cols restored: back to 2 hidden rows");
  assertProjectionBijection(p120Again, "reflow-120-restored");
  term.dispose();
}

async function testNegativeFailOpenCases(): Promise<void> {
  const cases: Array<Readonly<{ name: string; cols?: number; text: string }>> = [
    {
      name: "failed call (red palette 1 bullet)",
      text: codexHardWrappedCall({
        header: "\x1b[1;31m\u2022\x1b[0m \x1b[1mCalled\x1b[0m",
        argChunks: ['{"code":"a', 'b"}'],
      }),
    },
    {
      name: "bright green palette 10 bullet",
      text: codexHardWrappedCall({
        header: "\x1b[1;92m\u2022\x1b[0m \x1b[1mCalled\x1b[0m",
        argChunks: ['{"code":"a', 'b"}'],
      }),
    },
    {
      name: "truecolor green bullet",
      text: codexHardWrappedCall({
        header: "\x1b[1;38;2;0;255;0m\u2022\x1b[0m \x1b[1mCalled\x1b[0m",
        argChunks: ['{"code":"a', 'b"}'],
      }),
    },
    {
      name: "non-bold green bullet",
      text: codexHardWrappedCall({
        header: "\x1b[32m\u2022\x1b[0m \x1b[1mCalled\x1b[0m",
        argChunks: ['{"code":"a', 'b"}'],
      }),
    },
    {
      name: "dim green bullet",
      text: codexHardWrappedCall({
        header: "\x1b[1;2;32m\u2022\x1b[0m \x1b[1mCalled\x1b[0m",
        argChunks: ['{"code":"a', 'b"}'],
      }),
    },
    {
      name: "inverse green bullet",
      text: codexHardWrappedCall({
        header: "\x1b[1;7;32m\u2022\x1b[0m \x1b[1mCalled\x1b[0m",
        argChunks: ['{"code":"a', 'b"}'],
      }),
    },
    {
      name: "invisible green bullet",
      text: codexHardWrappedCall({
        header: "\x1b[1;8;32m\u2022\x1b[0m \x1b[1mCalled\x1b[0m",
        argChunks: ['{"code":"a', 'b"}'],
      }),
    },
    {
      name: "non-bold Called header",
      text: codexHardWrappedCall({
        header: "\x1b[1;32m\u2022\x1b[0m Called",
        argChunks: ['{"code":"a', 'b"}'],
      }),
    },
    {
      name: "dim Called header",
      text: codexHardWrappedCall({
        header: "\x1b[1;32m\u2022\x1b[0m \x1b[1;2mCalled\x1b[0m",
        argChunks: ['{"code":"a', 'b"}'],
      }),
    },
    {
      name: "extra text on header line",
      text: codexHardWrappedCall({
        header: "\x1b[1;32m\u2022\x1b[0m \x1b[1mCalled\x1b[0m (2)",
        argChunks: ['{"code":"a', 'b"}'],
      }),
    },
    {
      name: "pending Calling header",
      text: codexHardWrappedCall({
        header: "\x1b[1;32m\u2022\x1b[0m \x1b[1mCalling\x1b[0m",
        argChunks: ['{"code":"a', 'b"}'],
      }),
    },
    {
      name: "single-line call",
      text: codexHardWrappedCall({
        argChunks: ['{"code":"print(1)"}'],
      }),
    },
    {
      name: "non-ctx_execute tool",
      text: codexHardWrappedCall({
        toolName: "context-mode.ctx_search",
        argChunks: ['{"code":"a', 'b"}'],
      }),
    },
    {
      name: "ctx_batch_execute tool",
      text: codexHardWrappedCall({
        toolName: "context-mode.ctx_batch_execute",
        argChunks: ['{"code":"a', 'b"}'],
      }),
    },
    {
      name: "non-dim prefix (pasted plain text)",
      text: codexHardWrappedCall({
        prefixStyle: "",
        argChunks: ['{"code":"a', 'b"}'],
      }),
    },
    {
      name: "dim closing paren",
      text: codexHardWrappedCall({
        argChunks: ['{"code":"a', 'b"}'],
        closeParenDim: true,
      }),
    },
    {
      name: "malformed JSON (trailing comma)",
      text: codexHardWrappedCall({
        argChunks: ['{"code":"a",', '}'],
      }),
    },
    {
      name: "missing code string property",
      text: codexHardWrappedCall({
        argChunks: ['{"language":"python",', '"query":"hello"}'],
      }),
    },
    {
      name: "non-string code property",
      text: codexHardWrappedCall({
        argChunks: ['{"language":"python",', '"code":42}'],
      }),
    },
    {
      name: "environment suffix after )",
      text: codexHardWrappedCall({
        argChunks: ['{"code":"a', 'b"}'],
        afterParen: " [env=prod]",
      }),
    },
    {
      name: "soft-wrapped environment suffix right after ) at right margin",
      cols: 60,
      // 29-col prefix + 30-char json = 59 cols, `)` at col 59, `[env]` soft-wraps to row 2 col 0!
      text: `${GREEN_32_HEADER}\r\n\x1b[2m  \u2514 \x1b[0mcontext-mode.ctx_execute(\x1b[2m{"code":"0123456789012345678"}\x1b[0m)[env]`,
    },
    {
      name: "non-dim visible character inside JSON args",
      text: `${GREEN_32_HEADER}\r\n\x1b[2m  \u2514 \x1b[0mcontext-mode.ctx_execute(\x1b[2m{"code":"a\x1b[0mX\x1b[2m\x1b[0m\r\n        \x1b[2mb"}\x1b[0m)`,
    },
    {
      name: "blank continuation row inside unclosed call",
      text: `${GREEN_32_HEADER}\r\n\x1b[2m  \u2514 \x1b[0mcontext-mode.ctx_execute(\x1b[2m{"code":"a\x1b[0m\r\n        \r\n        \x1b[2mb"}\x1b[0m)`,
    },
    {
      name: "streaming unclosed call",
      text: `${GREEN_32_HEADER}\r\n\x1b[2m  \u2514 \x1b[0mcontext-mode.ctx_execute(\x1b[2m{"code":"still running\x1b[0m\r\n        \x1b[2mmore code...\x1b[0m`,
    },
    {
      name: "non-8-space continuation indent",
      text: `${GREEN_32_HEADER}\r\n\x1b[2m  \u2514 \x1b[0mcontext-mode.ctx_execute(\x1b[2m{"code":"a\x1b[0m\r\n    \x1b[2mb"}\x1b[0m)`,
    },
    {
      name: "missing header (invocation at row 0)",
      text: `\x1b[2m  \u2514 \x1b[0mcontext-mode.ctx_execute(\x1b[2m{"code":"a\x1b[0m\r\n        \x1b[2mb"}\x1b[0m)`,
    },
  ];

  for (const c of cases) {
    const term = makeTerm(c.cols ?? 100, 30);
    await writeTerm(term, c.text + "\r\n");
    const folds = scanCallFolds(term.buffer.normal, term.cols);
    assertEqual(folds.length, 0, `must fail open (0 folds) for: ${c.name}`);
    term.dispose();
  }

  // Exact MAX_CALL_FOLD_ROWS (256) boundary vs 257-row oversized candidate
  assertEqual(MAX_CALL_FOLD_ROWS, 256, "MAX_CALL_FOLD_ROWS must be 256");
  const term256 = makeTerm(100, 80, 400);
  // 256 total rows = header (1) + invocation (1) + 254 continuation rows
  const chunks256 = ['{"code":"start', ...Array.from({ length: MAX_CALL_FOLD_ROWS - 3 }, (_, i) => `line${i}`), 'end"}'];
  await writeTerm(term256, codexHardWrappedCall({ argChunks: chunks256 }) + "\r\n");
  const folds256 = scanCallFolds(term256.buffer.normal, term256.cols);
  assertEqual(folds256.length, 1, `exactly ${MAX_CALL_FOLD_ROWS} rows must fold`);
  assertEqual(folds256[0]!.closingRow - folds256[0]!.headerRow + 1, MAX_CALL_FOLD_ROWS, "exact 256-row span");
  term256.dispose();

  const term257 = makeTerm(100, 80, 400);
  const chunks257 = ['{"code":"start', ...Array.from({ length: MAX_CALL_FOLD_ROWS - 2 }, (_, i) => `line${i}`), 'end"}'];
  await writeTerm(term257, codexHardWrappedCall({ argChunks: chunks257 }) + "\r\n");
  const folds257 = scanCallFolds(term257.buffer.normal, term257.cols);
  assertEqual(folds257.length, 0, `oversized (${MAX_CALL_FOLD_ROWS + 1} rows) must fail open`);
  term257.dispose();

  // Oversized (> 32 KiB) payload within <= 256 rows (wide cols = 800)
  const term32k = makeTerm(800, 80);
  const bigChunk = "x".repeat(750);
  // 45 rows * 750 bytes = 33,750 bytes > 32,768 bytes, still <= 256 rows!
  const chunksBig = ['{"code":"', ...Array.from({ length: 45 }, () => bigChunk), '"}'];
  assert(chunksBig.join("").length > MAX_CALL_FOLD_BYTES, "test payload must exceed 32 KiB");
  await writeTerm(term32k, codexHardWrappedCall({ argChunks: chunksBig }) + "\r\n");
  const foldsBig = scanCallFolds(term32k.buffer.normal, term32k.cols);
  assertEqual(foldsBig.length, 0, `oversized (> ${MAX_CALL_FOLD_BYTES} bytes) must fail open`);
  term32k.dispose();
}

async function testNarrowColumnLongCallFolding(): Promise<void> {
  // Narrow phone width (~45 cols) with a ~4 KiB call spanning >64 and <=256 rows.
  const term = makeTerm(45, 24, 500);
  const codeBody = Array.from({ length: 160 }, (_, i) => `row_${String(i).padStart(3, "0")}=compute_val(${i});`).join("\\n");
  const payload = `{"language":"python","code":"${codeBody}"}`;
  assert(payload.length < MAX_CALL_FOLD_BYTES, "narrow-column payload must stay under 32 KiB");
  const raw = [
    "NARROW_BEFORE",
    GREEN_32_HEADER,
    `\x1b[2m  \u2514 \x1b[0m\x1b[36mcontext-mode.ctx_execute\x1b[0m(\x1b[2m${payload}\x1b[0m)`,
    "\x1b[2m    \u2514 NARROW_RESULT_OK\x1b[0m",
    "NARROW_AFTER",
  ].join("\r\n");
  await writeTerm(term, raw + "\r\n");

  const folds = scanCallFolds(term.buffer.normal, term.cols);
  assertEqual(folds.length, 1, "narrow 45-col call > 64 rows (<= 256 rows, <= 32 KiB) must fold");
  const span = folds[0]!.closingRow - folds[0]!.headerRow + 1;
  assert(span > 64 && span <= MAX_CALL_FOLD_ROWS, `expected 64 < span <= ${MAX_CALL_FOLD_ROWS}, got ${span}`);
  assert(folds[0]!.hiddenCount > 64, `expected hiddenCount > 64, got ${folds[0]!.hiddenCount}`);

  const proj = buildFoldProjection(term.buffer.normal.length, folds, 1);
  assertProjectionBijection(proj, "narrow-45-col");
  const shown = visibleLines(term, proj);
  assert(shown.includes("NARROW_BEFORE"), "line before narrow call visible");
  assert(shown.includes("    \u2514 NARROW_RESULT_OK"), "result after narrow call visible");
  assert(shown.includes("NARROW_AFTER"), "line after narrow call visible");
  assert(!shown.some((l) => l.includes("row_040=compute_val")), "interior row of narrow call hidden");

  // Incremental tracker must also detect a >64-row narrow call finishing across baseY.
  const streamTerm = makeTerm(45, 20, 500);
  const tracker = new CallFoldTracker();
  const partialBody = Array.from({ length: 150 }, (_, i) => `seg_${String(i).padStart(3, "0")}=step(${i});`).join("\\n");
  await writeTerm(
    streamTerm,
    `TOP_LINE\r\n${GREEN_32_HEADER}\r\n\x1b[2m  \u2514 \x1b[0mcontext-mode.ctx_execute(\x1b[2m{"code":"${partialBody}\x1b[0m`,
  );
  const pBefore = tracker.sync(streamTerm.buffer.normal, streamTerm.cols, 0, streamTerm.buffer.normal.baseY);
  assertEqual(pBefore.folds.length, 0, "unclosed narrow >64-row call stays unfolded");
  await writeTerm(streamTerm, '\x1b[2m_done"}\x1b[0m)\r\n\x1b[2m    \u2514 STREAM_OK\x1b[0m\r\n');
  const pAfter = tracker.sync(streamTerm.buffer.normal, streamTerm.cols, 0, streamTerm.buffer.normal.baseY);
  assertEqual(pAfter.folds.length, 1, "completed narrow >64-row call spanning baseY must fold incrementally");
  assert(pAfter.folds[0]!.hiddenCount > 64, "completed narrow call hiddenCount > 64");
  assertProjectionBijection(pAfter, "narrow-45-col-incremental");
  streamTerm.dispose();
  term.dispose();
}

async function testEvictionOffsetStabilityAndHeaderEviction(): Promise<void> {
  // Small scrollback so we trigger real ring eviction in xterm!
  const term = makeTerm(100, 10, 12);
  // Total capacity = 10 + 12 = 22 rows.
  const call1 = codexHardWrappedCall({ argChunks: ['{"code":"first', 'row1', 'row2"}'] }); // 4 rows
  const call2 = codexHardWrappedCall({ argChunks: ['{"code":"second', 'rowA', 'rowB"}'] }); // 4 rows
  await writeTerm(term, `line0\r\n${call1}\r\nmid\r\n${call2}\r\nafter\r\n`);

  const tracker = new CallFoldTracker();
  let evictionOffset = 0;
  let prevLen = term.buffer.normal.length;
  const pushLines = async (count: number): Promise<void> => {
    const text = Array.from({ length: count }, (_, i) => `filler-${evictionOffset}-${i}`).join("\r\n") + "\r\n";
    // Track exact evictions using an xterm marker on row 0 before writing? Even simpler:
    // we know exact capacity (22) and exact lines written, or use registerMarker!
    const marker = term.registerMarker(-term.buffer.normal.cursorY);
    const beforeMarkerLine = marker.line;
    await writeTerm(term, text);
    const afterLen = term.buffer.normal.length;
    if (afterLen === prevLen && marker.line >= 0) {
      evictionOffset += Math.max(0, beforeMarkerLine - marker.line);
    } else if (afterLen === prevLen && marker.line < 0) {
      evictionOffset += count;
    } else {
      // Partial fill before eviction started
      const growth = afterLen - prevLen;
      evictionOffset += Math.max(0, count - growth);
    }
    prevLen = afterLen;
    marker.dispose();
  };

  let p = tracker.sync(term.buffer.normal, term.cols, evictionOffset, term.buffer.normal.baseY);
  assertEqual(p.folds.length, 2, "two calls detected before eviction");
  const id1 = p.folds[0]!.id;
  const id2 = p.folds[1]!.id;

  // Expand ONLY call2; keep call1 collapsed.
  tracker.toggleExpanded(id2);
  p = tracker.sync(term.buffer.normal, term.cols, evictionOffset, term.buffer.normal.baseY);
  assertEqual(p.folds[0]!.expanded, false, "call1 stays collapsed");
  assertEqual(p.folds[1]!.expanded, true, "call2 is expanded");
  assertEqual(p.visibleCount, term.buffer.normal.length - 2, "only call1's 2 rows hidden");
  assertProjectionBijection(p, "eviction-before");

  // Push lines so row 0 ("line0") evicts, shifting call1 to headerRow 0, call2 still alive.
  // Initially 12 rows written; capacity is 22; push 11 lines -> 1 line evicted ("line0")!
  await pushLines(11);
  assert(evictionOffset >= 1, `expected evictionOffset >= 1, got ${evictionOffset}`);
  p = tracker.sync(term.buffer.normal, term.cols, evictionOffset, term.buffer.normal.baseY);
  assertEqual(p.folds.length, 2, "both calls still present when call1 header sits at row 0");
  assertEqual(p.folds[0]!.id, id1, "call1 id stable across eviction");
  assertEqual(p.folds[1]!.id, id2, "call2 id stable across eviction");
  assertEqual(p.folds[1]!.expanded, true, "call2 remains expanded across eviction");
  assertProjectionBijection(p, "eviction-shifted");

  // Push 2 more lines -> call1's header evicts off the top! call1 must fail open; call2 stays expanded!
  await pushLines(2);
  p = tracker.sync(term.buffer.normal, term.cols, evictionOffset, term.buffer.normal.baseY);
  assertEqual(p.folds.length, 1, "evicted header drops call1 cleanly (fails open)");
  assertEqual(p.folds[0]!.id, id2, "remaining fold is call2");
  assertEqual(p.folds[0]!.expanded, true, "call2 still expanded after call1 evicted");
  assertProjectionBijection(p, "eviction-header-gone");

  // Eviction overflow discards expansion IDs cleanly!
  tracker.handleEvictionOverflow();
  p = tracker.sync(term.buffer.normal, term.cols, evictionOffset, term.buffer.normal.baseY);
  assertEqual(p.folds.length, 1, "call2 redetected after overflow rescan");
  assertEqual(p.folds[0]!.expanded, false, "eviction overflow must discard expanded IDs");
  term.dispose();
}

async function testIncrementalInPlaceRedrawAndBaseYStraddle(): Promise<void> {
  const term = makeTerm(100, 12, 600);
  const tracker = new CallFoldTracker();

  // Fill scrollback with 30 lines + a finished history call, then push a streaming unclosed call
  // right across the baseY boundary!
  const histCall = codexHardWrappedCall({ argChunks: ['{"code":"hist1', 'hist2"}'] });
  const filler = Array.from({ length: 20 }, (_, i) => `hist-${i}`).join("\r\n");
  await writeTerm(term, `${filler}\r\n${histCall}\r\n`);

  // Now stream an unclosed call whose header sits right at baseY - 1 (straddling baseY!)
  const partialCall = [
    GREEN_32_HEADER,
    '\x1b[2m  \u2514 \x1b[0mcontext-mode.ctx_execute(\x1b[2m{"code":"streaming',
    '        line_two',
  ].join("\r\n");
  await writeTerm(term, `${partialCall}\r\n`);

  const lenBefore = term.buffer.normal.length;
  const p1 = tracker.sync(term.buffer.normal, term.cols, 0, term.buffer.normal.baseY);
  assertEqual(p1.folds.length, 1, "streaming unclosed call must NOT fold yet");

  // Complete the call via an in-place redraw (cursor up 1 row, overwrite line_two -> line_two"}) WITHOUT growing buffer.length!
  await writeTerm(term, '\x1b[1A\x1b[1G        \x1b[2mline_two"}\x1b[0m)');
  assertEqual(term.buffer.normal.length, lenBefore, "in-place redraw kept buffer.length unchanged");

  const p2 = tracker.sync(term.buffer.normal, term.cols, 0, term.buffer.normal.baseY);
  assertEqual(p2.folds.length, 2, "incremental tail rescan detects completed call even with unchanged buffer.length");
  assert(p2.revision > p1.revision, "revision bumped on new fold");
  assertProjectionBijection(p2, "incremental-inplace");

  // Re-syncing with no changes must preserve exact projection & revision (zero churn)
  const p3 = tracker.sync(term.buffer.normal, term.cols, 0, term.buffer.normal.baseY);
  assertEqual(p3.revision, p2.revision, "unchanged rescan keeps identical revision");

  // Large burst (> MAX_CALL_FOLD_ROWS lines arriving between two syncs) must still scan every new call in the burst!
  const burstCall = codexHardWrappedCall({ argChunks: ['{"code":"burstA', 'burstB', 'burstC"}'] });
  const postBurst = Array.from({ length: MAX_CALL_FOLD_ROWS + 30 }, (_, i) => `post-${i}`).join("\r\n");
  await writeTerm(term, `\r\n${burstCall}\r\n${postBurst}\r\n`);
  const p4 = tracker.sync(term.buffer.normal, term.cols, 0, term.buffer.normal.baseY);
  assertEqual(p4.folds.length, 3, "burst > MAX_CALL_FOLD_ROWS lines must not skip folds in the newly arrived gap");
  assertProjectionBijection(p4, "incremental-burst");
  term.dispose();
}

async function testFrozenRebaseAndEvictionCacheInvalidation(): Promise<void> {
  // 1) Frozen fold projection rebased across scrollback eviction during an active drag
  const term = makeTerm(100, 10, 20); // capacity = 30 rows
  const call1 = codexHardWrappedCall({ argChunks: ['{"code":"C1_A', 'C1_HIDDEN_1', 'C1_HIDDEN_2"}'] }); // 4 rows
  const call2 = codexHardWrappedCall({ argChunks: ['{"code":"C2_A', 'C2_EXP_1', 'C2_EXP_2"}'] }); // 4 rows
  const call3 = codexHardWrappedCall({ argChunks: ['{"code":"C3_A', 'C3_HIDDEN_1', 'C3_HIDDEN_2"}'] }); // 4 rows
  await writeTerm(
    term,
    `LEAD_0\r\nLEAD_1\r\n${call1}\r\nRES_1\r\n${call2}\r\nRES_2\r\n${call3}\r\nRES_3\r\n`,
  );

  const tracker = new CallFoldTracker();
  let evictionOffset = 0;
  let prevLen = term.buffer.normal.length;
  const pushLines = async (count: number): Promise<number> => {
    const beforeEvict = evictionOffset;
    const text = Array.from({ length: count }, (_, i) => `evict-${evictionOffset}-${i}`).join("\r\n") + "\r\n";
    const marker = term.registerMarker(-term.buffer.normal.cursorY);
    const beforeLine = marker.line;
    await writeTerm(term, text);
    const afterLen = term.buffer.normal.length;
    if (afterLen === prevLen && marker.line >= 0) {
      evictionOffset += Math.max(0, beforeLine - marker.line);
    } else if (afterLen === prevLen && marker.line < 0) {
      evictionOffset += count;
    } else {
      evictionOffset += Math.max(0, count - (afterLen - prevLen));
    }
    prevLen = afterLen;
    marker.dispose();
    return evictionOffset - beforeEvict;
  };

  // Fill to exact capacity so eviction starts on the next push.
  const padToFull = 30 - term.buffer.normal.length;
  if (padToFull > 0) await pushLines(padToFull);
  assertEqual(evictionOffset, 0, "no eviction yet at exact capacity");

  let frozen = tracker.sync(term.buffer.normal, term.cols, evictionOffset, term.buffer.normal.baseY);
  assertEqual(frozen.folds.length, 3, "3 folds before drag");
  const id2 = frozen.folds[1]!.id;
  const id3 = frozen.folds[2]!.id;
  tracker.toggleExpanded(id2);
  frozen = tracker.sync(term.buffer.normal, term.cols, evictionOffset, term.buffer.normal.baseY);
  assertEqual(frozen.folds[1]!.expanded, true, "call2 expanded before drag");
  assertEqual(frozen.folds[2]!.expanded, false, "call3 collapsed before drag");

  // Evict 2 lines ("LEAD_0", "LEAD_1") while drag is active: all 3 calls remain in buffer!
  const delta1 = await pushLines(2);
  assertEqual(delta1, 2, "evicted 2 lead lines during drag");
  const rebased1 = tracker.rebaseFrozen(frozen, delta1, term.buffer.normal.length);
  assert(rebased1.revision > frozen.revision, "rebaseFrozen bumps revision");
  assertEqual(rebased1.folds.length, 3, "all 3 folds survive 2-line eviction");
  assertEqual(rebased1.folds[0]!.headerRow, 0, "call1 shifted to row 0");
  assertEqual(rebased1.folds[1]!.id, id2, "call2 id preserved");
  assertEqual(rebased1.folds[1]!.expanded, true, "call2 expanded preserved");
  assertEqual(rebased1.folds[2]!.id, id3, "call3 id preserved");
  assertEqual(rebased1.folds[2]!.expanded, false, "call3 collapsed preserved");
  assertProjectionBijection(rebased1, "frozen-rebase-all-survive");
  const shown1 = visibleLines(term, rebased1);
  assert(shown1.includes("RES_1") && shown1.includes("RES_2") && shown1.includes("RES_3"), "real output lines remain visible after drag eviction");
  assert(shown1.some((l) => l.includes("C2_EXP_1")), "expanded call2 args stay visible");
  assert(!shown1.some((l) => l.includes("C1_HIDDEN_1")), "call1 hidden args stay folded");
  assert(!shown1.some((l) => l.includes("C3_HIDDEN_1")), "call3 hidden args stay folded");

  // Evict 3 more lines so call1's header scrolls off the top while drag continues!
  const delta2 = await pushLines(3);
  assertEqual(delta2, 3, "evicted 3 more lines during drag");
  const rebased2 = tracker.rebaseFrozen(rebased1, delta2, term.buffer.normal.length);
  assert(rebased2.revision > rebased1.revision, "second rebaseFrozen bumps revision");
  assertEqual(rebased2.folds.length, 2, "call1 dropped when header scrolled off top");
  assertEqual(rebased2.folds[0]!.id, id2, "call2 is now first fold");
  assertEqual(rebased2.folds[0]!.expanded, true, "call2 stays expanded");
  assertEqual(rebased2.folds[1]!.id, id3, "call3 is second fold");
  assertEqual(rebased2.folds[1]!.expanded, false, "call3 stays collapsed");
  assertProjectionBijection(rebased2, "frozen-rebase-header-evicted");
  const shown2 = visibleLines(term, rebased2);
  assert(shown2.includes("RES_2") && shown2.includes("RES_3"), "real output still visible after call1 evicted");
  assert(!shown2.some((l) => l.includes("C3_HIDDEN_1") || l.includes("C3_HIDDEN_2")), "call3 hidden args never leak during drag eviction");

  // Direct pure helper check: out-of-range closingRow is also dropped safely
  const truncated = rebaseFoldProjection(rebased2, 0, rebased2.folds[1]!.closingRow, 999);
  assertEqual(truncated.folds.length, 1, "rebaseFoldProjection drops folds extending past sourceCount");

  // Drag ends: tracker.sync catches up from pre-drag lastEvictionOffset with monotonic revision!
  const postDrag = tracker.sync(term.buffer.normal, term.cols, evictionOffset, term.buffer.normal.baseY);
  assert(postDrag.revision > rebased2.revision, "post-drag sync revision must stay strictly monotonic");
  assertEqual(postDrag.folds.length, 2, "post-drag sync matches surviving 2 folds");
  assertEqual(postDrag.folds[0]!.id, id2, "post-drag call2 id preserved");
  assertEqual(postDrag.folds[0]!.expanded, true, "post-drag call2 expansion preserved");
  assertProjectionBijection(postDrag, "post-drag-sync");
  term.dispose();

  // 2) Cache invalidation on evictionOffset change even when folds are empty and buffer.length is unchanged
  const emptyTerm = makeTerm(80, 6, 4); // capacity 10
  const emptyTracker = new CallFoldTracker();
  await writeTerm(emptyTerm, Array.from({ length: 10 }, (_, i) => `plain-${i}`).join("\r\n") + "\r\n");
  const lenAtCap = emptyTerm.buffer.normal.length;
  const p0 = emptyTracker.sync(emptyTerm.buffer.normal, emptyTerm.cols, 0, emptyTerm.buffer.normal.baseY);
  const pSame = emptyTracker.sync(emptyTerm.buffer.normal, emptyTerm.cols, 0, emptyTerm.buffer.normal.baseY);
  assertEqual(pSame, p0, "identical evictionOffset & content reuses cached projection");
  await writeTerm(emptyTerm, "plain-evict-1\r\nplain-evict-2\r\n");
  assertEqual(emptyTerm.buffer.normal.length, lenAtCap, "buffer length stays constant at ring cap");
  const pEvicted = emptyTracker.sync(emptyTerm.buffer.normal, emptyTerm.cols, 2, emptyTerm.buffer.normal.baseY);
  assert(pEvicted !== p0 && pEvicted.revision > p0.revision, "evictionOffset change must invalidate cached projection even with 0 folds");
  emptyTerm.dispose();
}

async function testNestedJsonAndDimWhitespace(): Promise<void> {
  // Nested JSON objects + preserved dim indentation/trailing whitespace inside strings across 8-space hard wraps.
  const term = makeTerm(100, 20);
  const nestedCall = codexHardWrappedCall({
    argChunks: [
      '{"language":"python","meta":{"a":{"b":1}},',
      '    "code":"def f():\\n    return ',
      '    42"}',
    ],
  });
  await writeTerm(term, `${nestedCall}\r\n\x1b[2m    \u2514 42\x1b[0m\r\n`);
  const folds = scanCallFolds(term.buffer.normal, term.cols);
  assertEqual(folds.length, 1, "nested JSON object + dim whitespace inside string must fold");
  assertEqual(folds[0]!.hiddenCount, 2, "nested JSON object folds 2 continuation rows");

  const tracker = new CallFoldTracker();
  const p0 = tracker.sync(term.buffer.normal, term.cols, 0, term.buffer.normal.baseY);
  const rev0 = p0.revision;
  const pNoop = tracker.setExpanded(p0.folds[0]!.id, false);
  assertEqual(pNoop?.revision, rev0, "no-op setExpanded must not bump revision");
  const pExp = tracker.setExpanded(p0.folds[0]!.id, true);
  assert(pExp && pExp.revision > rev0 && pExp.visibleCount === term.buffer.normal.length, "setExpanded(true) expands inline and bumps revision");
  const pCol = tracker.setExpanded(p0.folds[0]!.id, false);
  assert(pCol && pCol.revision > pExp.revision && pCol.visibleCount === term.buffer.normal.length - 2, "setExpanded(false) re-folds and bumps revision");
  term.dispose();
}

async function testContentVersionCacheReuseAndInvalidation(): Promise<void> {
  const term = makeTerm(100, 12, 600);
  const call1 = codexHardWrappedCall({ argChunks: ['{"code":"cached_a', 'cached_b', 'cached_c"}'] });
  const filler = Array.from({ length: 40 }, (_, i) => `scroll-line-${i}`).join("\r\n");
  await writeTerm(term, `${filler}\r\n${call1}\r\n\x1b[2m    \u2514 done\x1b[0m\r\n`);

  let getLineCalls = 0;
  const rawBuffer = term.buffer.normal;
  const countingBuffer = new Proxy(rawBuffer, {
    get(target, prop, receiver) {
      if (prop === "getLine") {
        return (y: number) => {
          getLineCalls += 1;
          return target.getLine(y);
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });

  const tracker = new CallFoldTracker();
  let version = 1;
  const p0 = tracker.sync(countingBuffer, term.cols, 0, rawBuffer.baseY, version);
  assertEqual(p0.folds.length, 1, "initial sync detects 1 fold");
  assert(getLineCalls > 0, "initial sync must scan buffer lines");

  // 20 scroll-only updates with unchanged contentVersion must reuse the cached
  // projection with ZERO buffer line reads.
  getLineCalls = 0;
  for (let i = 0; i < 20; i += 1) {
    const pScroll = tracker.sync(countingBuffer, term.cols, 0, rawBuffer.baseY, version);
    assertEqual(pScroll, p0, `scroll-only sync #${i + 1} must reuse cached projection`);
  }
  assertEqual(getLineCalls, 0, `scroll-only updates must scan 0 rows (scanned ${getLineCalls})`);

  // Fold toggle updates projection directly without rescanning buffer lines.
  const foldId = p0.folds[0]!.id;
  tracker.toggleExpanded(foldId);
  const pExpanded = tracker.sync(countingBuffer, term.cols, 0, rawBuffer.baseY, version);
  assertEqual(pExpanded.folds[0]!.expanded, true, "fold toggle expands fold");
  assert(pExpanded.revision > p0.revision, "fold toggle bumps revision");
  assertEqual(getLineCalls, 0, "fold toggle sync with unchanged contentVersion must not rescan buffer");

  // New parsed terminal output bumps contentVersion -> invalidates cache and detects new fold.
  const call2 = codexHardWrappedCall({ argChunks: ['{"code":"second_a', 'second_b"}'] });
  await writeTerm(term, `${call2}\r\n`);
  version += 1;
  const pAfterOutput = tracker.sync(countingBuffer, term.cols, 0, rawBuffer.baseY, version);
  assertEqual(pAfterOutput.folds.length, 2, "bumped contentVersion detects newly arrived fold");
  assert(getLineCalls > 0, "new output must trigger rescan");

  // Subsequent scroll-only sync after output reuses the new cached projection.
  getLineCalls = 0;
  const pScrollAfterOutput = tracker.sync(countingBuffer, term.cols, 0, rawBuffer.baseY, version);
  assertEqual(pScrollAfterOutput, pAfterOutput, "scroll after output reuses updated projection");
  assertEqual(getLineCalls, 0, "scroll after output must scan 0 rows");

  // Resize (cols change) invalidates cache even before contentVersion increments.
  term.resize(80, 12);
  const pResized = tracker.sync(countingBuffer, term.cols, 0, rawBuffer.baseY, version);
  assert(getLineCalls > 0, "column resize must invalidate fold cache");
  assert(pResized.revision > pAfterOutput.revision, "column resize bumps revision");
  term.dispose();
}

async function main(): Promise<void> {
  await testMultiLineAndResultPreservation();
  await testSoftWrapsAndMixedContinuations();
  await testDimParensInsideStringsAndEscapes();
  await testNestedJsonAndDimWhitespace();
  await testClosingParenAloneOnContinuationRow();
  await testWideUnicodeAndCombiningMarks();
  await testColumnReflowSequence();
  await testNegativeFailOpenCases();
  await testNarrowColumnLongCallFolding();
  await testEvictionOffsetStabilityAndHeaderEviction();
  await testIncrementalInPlaceRedrawAndBaseYStraddle();
  await testFrozenRebaseAndEvictionCacheInvalidation();
  await testContentVersionCacheReuseAndInvalidation();
  console.log("TERMINAL_CALL_FOLDS_UNIT_PASS");
}

main().catch((error) => {
  console.error(error?.stack || error);
  throw error;
});
