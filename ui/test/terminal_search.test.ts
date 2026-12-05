import {
  flattenSearchSegments,
  formatSearchCountLabel,
  pickInitialMatchIndex,
  searchTerminalBuffer,
  stepSearchMatchIndex,
  type SearchBuffer,
  type SearchBufferCell,
  type SearchBufferLine,
} from "../src/terminal_search";

function assert(cond: unknown, msg: string): void {
  if (!cond) throw new Error(`terminal_search test failed: ${msg}`);
}

function assertEqual<T>(actual: T, expected: T, msg: string): void {
  if (actual !== expected) {
    throw new Error(`terminal_search test failed (${msg}): got ${JSON.stringify(actual)}, want ${JSON.stringify(expected)}`);
  }
}

type FakeRowSpec = Readonly<{
  text: string;
  wrapped?: boolean;
  cols?: number;
  cells?: readonly Readonly<{ chars: string; width: number }>[];
}>;

function makeBuffer(rows: readonly FakeRowSpec[]): SearchBuffer {
  const lines: SearchBufferLine[] = rows.map((spec) => {
    const cells: SearchBufferCell[] = [];
    if (spec.cells) {
      for (const c of spec.cells) {
        cells.push({ getChars: () => c.chars, getWidth: () => c.width });
      }
    } else {
      for (const ch of spec.text) {
        cells.push({ getChars: () => ch, getWidth: () => 1 });
      }
    }
    const width = Math.max(spec.cols ?? cells.length, cells.length);
    return {
      isWrapped: Boolean(spec.wrapped),
      length: width,
      translateToString: (trimRight = false) => {
        const raw = spec.text.padEnd(width, " ");
        return trimRight ? raw.replace(/\s+$/, "") : raw;
      },
      getCell: (x: number) => cells[x] ?? { getChars: () => "", getWidth: () => 1 },
    };
  });
  return {
    length: lines.length,
    getLine: (y: number) => lines[y],
  };
}

// 1. Basic case-insensitive & case-sensitive search
{
  const buf = makeBuffer([
    { text: "alpha Beta ALPHA" },
    { text: "nothing here" },
    { text: "final alpha" },
  ]);
  const ci = searchTerminalBuffer(buf, "alpha", { caseSensitive: false, regex: false });
  assertEqual(ci.matches.length, 3, "case-insensitive count");
  assertEqual(ci.truncated, false, "not truncated");
  assertEqual(JSON.stringify(ci.matches[0]!.segments), JSON.stringify([{ row: 0, startCol: 0, endCol: 5 }]), "first match segment");
  assertEqual(JSON.stringify(ci.matches[1]!.segments), JSON.stringify([{ row: 0, startCol: 11, endCol: 16 }]), "second match segment");
  assertEqual(JSON.stringify(ci.matches[2]!.segments), JSON.stringify([{ row: 2, startCol: 6, endCol: 11 }]), "third match segment");

  const cs = searchTerminalBuffer(buf, "ALPHA", { caseSensitive: true, regex: false });
  assertEqual(cs.matches.length, 1, "case-sensitive count");
  assertEqual(cs.matches[0]!.segments[0]!.startCol, 11, "case-sensitive startCol");
}

// 2. Soft-wrapped logical line spanning multiple physical rows (including trailing space on wrapped seam)
{
  const buf = makeBuffer([
    { text: "error: verylong", cols: 15 },
    { text: "token_name ok", wrapped: true, cols: 15 },
    { text: "hello ", cols: 6 },
    { text: "world!", wrapped: true, cols: 6 },
  ]);
  const wrapped = searchTerminalBuffer(buf, "verylongtoken_name", { caseSensitive: false, regex: false });
  assertEqual(wrapped.matches.length, 1, "wrapped match count");
  assertEqual(wrapped.matches[0]!.firstRow, 0, "wrapped firstRow");
  assertEqual(wrapped.matches[0]!.lastRow, 1, "wrapped lastRow");
  assertEqual(
    JSON.stringify(wrapped.matches[0]!.segments),
    JSON.stringify([
      { row: 0, startCol: 7, endCol: 15 },
      { row: 1, startCol: 0, endCol: 10 },
    ]),
    "wrapped split segments",
  );

  const seamSpace = searchTerminalBuffer(buf, "hello world", { caseSensitive: false, regex: false });
  assertEqual(seamSpace.matches.length, 1, "wrapped seam space preserved");
  assertEqual(
    JSON.stringify(seamSpace.matches[0]!.segments),
    JSON.stringify([
      { row: 2, startCol: 0, endCol: 6 },
      { row: 3, startCol: 0, endCol: 5 },
    ]),
    "seam space segments",
  );
}

// 3. Wide Unicode glyphs (CJK + surrogate-pair emoji) map to exact display columns
{
  const buf = makeBuffer([
    {
      text: "日本語 rocket 🚀 end",
      cols: 22,
      cells: [
        { chars: "日", width: 2 }, { chars: "", width: 0 },
        { chars: "本", width: 2 }, { chars: "", width: 0 },
        { chars: "語", width: 2 }, { chars: "", width: 0 },
        { chars: " ", width: 1 },
        { chars: "r", width: 1 }, { chars: "o", width: 1 }, { chars: "c", width: 1 },
        { chars: "k", width: 1 }, { chars: "e", width: 1 }, { chars: "t", width: 1 },
        { chars: " ", width: 1 },
        { chars: "🚀", width: 2 }, { chars: "", width: 0 },
        { chars: " ", width: 1 },
        { chars: "e", width: 1 }, { chars: "n", width: 1 }, { chars: "d", width: 1 },
      ],
    },
  ]);
  const res1 = searchTerminalBuffer(buf, "rocket", { caseSensitive: false, regex: false });
  assertEqual(res1.matches.length, 1, "ascii after CJK");
  assertEqual(JSON.stringify(res1.matches[0]!.segments), JSON.stringify([{ row: 0, startCol: 7, endCol: 13 }]), "rocket columns after CJK");

  const res2 = searchTerminalBuffer(buf, "🚀 end", { caseSensitive: false, regex: false });
  assertEqual(res2.matches.length, 1, "emoji + text");
  assertEqual(JSON.stringify(res2.matches[0]!.segments), JSON.stringify([{ row: 0, startCol: 14, endCol: 20 }]), "emoji + end exact columns");
}

// 4. Regex mode, zero-width safety, and invalid regex reporting
{
  const buf = makeBuffer([
    { text: "status=200 ok" },
    { text: "status=503 fail" },
  ]);
  const rx = searchTerminalBuffer(buf, "status=[45]\\d{2}", { caseSensitive: false, regex: true });
  assertEqual(rx.matches.length, 1, "regex matched 503");
  assertEqual(rx.matches[0]!.firstRow, 1, "regex row");
  assertEqual(rx.matches[0]!.segments[0]!.startCol, 0, "regex start");
  assertEqual(rx.matches[0]!.segments[0]!.endCol, 10, "regex end");

  // Zero-width regex must terminate cleanly without hanging.
  const zeroWidth = searchTerminalBuffer(buf, "^", { caseSensitive: false, regex: true });
  assertEqual(zeroWidth.matches.length, 0, "zero-width regex yields zero non-empty matches");

  // Invalid regex reports clean error string without throwing.
  const invalid = searchTerminalBuffer(buf, "[unclosed", { caseSensitive: false, regex: true });
  assertEqual(invalid.matches.length, 0, "invalid regex matches");
  assertEqual(invalid.invalidRegex, "Invalid regex", "invalid regex label");
  assertEqual(formatSearchCountLabel(-1, 0, false, true, invalid.invalidRegex), "Invalid regex", "formatted invalid regex");
}

// 5. Match cap truncation & count formatting
{
  const buf = makeBuffer([{ text: "a ".repeat(30) }]);
  const capped = searchTerminalBuffer(buf, "a", { caseSensitive: false, regex: false }, 10);
  assertEqual(capped.matches.length, 10, "capped at maxMatches");
  assertEqual(capped.truncated, true, "truncated flag set");
  assertEqual(formatSearchCountLabel(0, capped.matches.length, capped.truncated, true), "1 / 10+", "truncated count label");
  assertEqual(formatSearchCountLabel(-1, 0, false, true), "0 / 0", "empty count label");
  assertEqual(formatSearchCountLabel(-1, 0, false, false), "", "blank query count label");
}

// 6. Initial match selection, stepping, and segment flattening
{
  const buf = makeBuffer([
    { text: "hit 0" },
    { text: "x" },
    { text: "hit 2" },
    { text: "x" },
    { text: "hit 4" },
    { text: "x" },
    { text: "hit 6" },
  ]);
  const { matches } = searchTerminalBuffer(buf, "hit", { caseSensitive: false, regex: false });
  assertEqual(pickInitialMatchIndex(matches, 2, 5), 2, "prefers latest visible match (row 4)");
  assertEqual(pickInitialMatchIndex(matches, 5, 5), 2, "falls back to nearest match above viewport (row 4)");
  assertEqual(pickInitialMatchIndex(matches, 1, 1), 0, "row 0 is nearest above row 1");
  assertEqual(stepSearchMatchIndex(3, 4, 1), 0, "step forward wraps");
  assertEqual(stepSearchMatchIndex(0, 4, -1), 3, "step backward wraps");

  const flat = flattenSearchSegments(matches, 2);
  assertEqual(flat.length, 4, "flattened count");
  assert(flat.filter((s) => s.active).length === 1 && flat[2]!.active === true, "exactly one active segment");
}

console.log("terminal_search: PASS");
