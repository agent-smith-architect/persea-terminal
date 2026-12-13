const assert = {
  ok(cond: unknown, msg?: string): asserts cond {
    if (!cond) throw new Error(msg ?? "Assertion failed");
  },
  equal(actual: unknown, expected: unknown, msg?: string): void {
    if (!Object.is(actual, expected)) {
      throw new Error(msg ?? `Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    }
  },
  deepEqual(actual: unknown, expected: unknown, msg?: string): void {
    const a = JSON.stringify(actual);
    const e = JSON.stringify(expected);
    if (a !== e) throw new Error(msg ?? `Expected ${e}, got ${a}`);
  },
};
import {
  SLEEP_DEFAULT_COLOR,
  palette256ToHex,
  quantizeRgbTo256Hex,
  rgbToHex,
  sleepFrameFromPreview,
  sleepRunStyleEqual,
} from "../src/sleep_snapshot";
import { computeHorizontalGridLayout } from "../src/terminal_fit";
import type { SessionPreview } from "../src/terminal_preview";

function makePreview(rows: string[], ansiRows: string[], overrides: Partial<SessionPreview> = {}): SessionPreview {
  return {
    rows,
    ansiRows,
    capturedAt: 1_700_000_000_000,
    width: 80,
    height: 24,
    truncated: false,
    ...overrides,
  };
}

// 1. Preserves 16-color, 256-color, 24-bit RGB, emphasis, and trims unpainted trailing blanks.
{
  const preview = makePreview(
    ["green256 rgb-text", "   ", "", "   "],
    [
      "\x1b[1;32mgreen\x1b[0m\x1b[38;5;208m256\x1b[0m \x1b[2;38;2;12;34;56;48;2;200;210;220mrgb-text\x1b[0m",
      "\x1b[44m   \x1b[0m",
      "",
      "   ",
    ],
  );
  const frame = sleepFrameFromPreview(preview);
  assert.equal(frame.source, "preview");
  assert.equal(frame.cols, 80);
  assert.equal(frame.rows, 24);
  // Row 0 has colored text, Row 1 has blue-painted blank spaces (MUST be preserved!),
  // Rows 2..3 are unpainted trailing blanks (MUST be trimmed!).
  assert.equal(frame.lines.length, 2, `Expected 2 lines after trimming unpainted trailing blanks, got ${frame.lines.length}`);
  const row0 = frame.lines[0]!;
  assert.equal(row0.map((r) => r.text).join(""), "green256 rgb-text");
  assert.equal(row0[0]!.bold, true);
  assert.deepEqual(row0[0]!.fg, { kind: "palette", index: 2 });
  assert.deepEqual(row0[1]!.fg, { kind: "palette", index: 208 });
  const rgbRun = row0.find((r) => r.text === "rgb-text");
  if (!rgbRun) throw new Error("Expected rgb-text run");
  assert.equal(rgbRun.dim, true);
  assert.deepEqual(rgbRun.fg, { kind: "rgb", r: 12, g: 34, b: 56 });
  assert.deepEqual(rgbRun.bg, { kind: "rgb", r: 200, g: 210, b: 220 });

  const row1 = frame.lines[1]!;
  assert.equal(row1.length, 1);
  assert.equal(row1[0]!.text, "   ");
  assert.deepEqual(row1[0]!.bg, { kind: "palette", index: 4 });
}

// 2. Mismatched ansiRows vs plain rows falls back safely to sanitized plain rows.
{
  const preview = makePreview(
    ["safe\x07text", "second"],
    ["different-ansi"],
  );
  const frame = sleepFrameFromPreview(preview);
  assert.equal(frame.lines.length, 2);
  assert.equal(frame.lines[0]![0]!.text, "safetext");
  assert.deepEqual(frame.lines[0]![0]!.fg, SLEEP_DEFAULT_COLOR);
  assert.equal(frame.lines[1]![0]!.text, "second");
}

// 3. Inverse and concealed flags round-trip properly and sleepRunStyleEqual distinguishes them.
{
  const preview = makePreview(
    ["inv sec"],
    ["\x1b[7minv\x1b[0m \x1b[8msec\x1b[0m"],
  );
  const frame = sleepFrameFromPreview(preview);
  const row = frame.lines[0]!;
  assert.equal(row[0]!.inverse, true);
  assert.equal(row[2]!.concealed, true);
  assert.equal(sleepRunStyleEqual(row[0]!, row[2]!), false);
  assert.equal(sleepRunStyleEqual(row[0]!, { ...row[0]!, text: "other" }), true);
}

// 4. Palette 256 and RGB hex helpers + quantization.
assert.equal(palette256ToHex(16), "000000");
assert.equal(palette256ToHex(196), "ff0000");
assert.equal(palette256ToHex(46), "00ff00");
assert.equal(palette256ToHex(21), "0000ff");
assert.equal(palette256ToHex(231), "ffffff");
assert.equal(palette256ToHex(232), "080808");
assert.equal(palette256ToHex(255), "eeeeee");
assert.equal(rgbToHex(10, 160, 255), "0aa0ff");
assert.equal(quantizeRgbTo256Hex(255, 0, 0), "ff0000");
assert.equal(quantizeRgbTo256Hex(128, 128, 128), "808080");
assert.equal(quantizeRgbTo256Hex(240, 240, 240), "eeeeee");

// 5. Shared computeHorizontalGridLayout avoids phantom horizontal overflow.
{
  const fits = computeHorizontalGridLayout({ contentWidth: 500, viewportInnerWidth: 540, basePadX: 8 });
  assert.equal(fits.overflows, false);
  assert.equal(fits.padX, 8);
  assert.equal(fits.hostWidth, 516);

  const tight = computeHorizontalGridLayout({ contentWidth: 538.99, viewportInnerWidth: 539, basePadX: 8 });
  assert.equal(tight.overflows, false);
  assert.equal(tight.padX, 0);
  assert.equal(tight.hostWidth, 539);

  const overflows = computeHorizontalGridLayout({ contentWidth: 600, viewportInnerWidth: 540, basePadX: 8 });
  assert.equal(overflows.overflows, true);
  assert.equal(overflows.padX, 8);
  assert.equal(overflows.hostWidth, 616);
}

console.log("sleep snapshot & terminal fit unit tests: PASS");
