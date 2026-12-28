// Formatted preview of a terminal selection: how indentation and size are
// handled, what the dialog shows and copies, and that closing it leaves nothing
// behind. Selections, layout, focus and CSP are covered in real browsers by
// run_formatted_preview_browser.cjs.

import { boundedText, dedent, MAX_FORMATTED_BYTES, FormulaSearch, openFormattedPreview, type FormattedPreview } from "../src/formatted_preview";
import { acquireMathPreviewClient } from "../src/math_preview";
import { acquireMermaidPreviewClient } from "../src/mermaid_preview";
import { answerAround, HistoryRows, terminalRow, type TerminalRows } from "../src/terminal_answer";
import { fakeBody, fakeDoc, FakeNode } from "./fake_dom";

declare const process: { exit(code: number): void };

function assertEqual(actual: unknown, expected: unknown, message: string): void {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error(`${message}\n  expected ${b}\n  got      ${a}`);
}

// --- Indentation -------------------------------------------------------------

for (const [name, text, lead, expected] of [
  ["a margin goes", "  # A\n\n  ┌──┐\n  └──┘", "", "# A\n\n┌──┐\n└──┘"],
  ["a first line taken from its first character", "# A\n\n  text", "  ", "# A\n\ntext"],
  ["a first line that starts deeper than the rest", "┌──┐\n  ┌──┴──┴──┐", "     ", "   ┌──┐\n┌──┴──┴──┐"],
  ["a first line taken from inside the margin", " # A\n  text", " ", "# A\ntext"],
  ["code keeps its shape", "def f():\n      return 1", "  ", "def f():\n    return 1"],
  ["code at the left edge keeps its shape", "def f():\n    return 1", "", "def f():\n    return 1"],
  ["after an agent's bullet", "So:\n\n  \\[\n  x\n  \\]", "• ", "So:\n\n\\[\nx\n\\]"],
  ["from the middle of a sentence", " x is\n  small", "  We know that", "x is\nsmall"],
  ["from the end of the line above", "\n\n     ┌──┐\n  ┌──┴──┴──┐", "  As drawn:", "\n\n   ┌──┐\n┌──┴──┴──┐"],
  ["with the bullet in the margin", "• So:\n\n  \\[\n  x\n  \\]", "", "So:\n\n\\[\nx\n\\]"],
  ["several steps, each with its bullet", "● One:\n  a\n\n● Two:\n  b", "", "One:\na\n\nTwo:\nb"],
  ["a bullet left of a rectangle", "So:\n\n  x", "⏺ ", "So:\n\nx"],
  ["a list keeps its bullets", "• one\n• two\n  more", "", "• one\n• two\n  more"],
  ["so does a list inside the margin", "• So:\n\n  • one\n  • two", "", "So:\n\n• one\n• two"],
  ["an answer between a prompt and a question", "$ agent\n\n• So:\n\n  \\[\n  x\n  \\]\n\n› next\n  row", "", "$ agent\n\nSo:\n\n\\[\nx\n\\]\n\n› next\n  row"],
  ["the end of one answer and the next", "    a\n  b\n\n• So:\n     x", "", "  a\nb\n\nSo:\n   x"],
  ["bullets with nothing below them", "• one\n\n• two", "", "• one\n\n• two"],
  ["a list with wrapped items", "• one\n  more\n• two\n  more", "", "• one\n  more\n• two\n  more"],
  ["such a list after a sentence, with a gap", "It holds:\n\n• one\n  more\n• two\n  more\n\n• three\n  more", "", "It holds:\n\n• one\n  more\n• two\n  more\n\n• three\n  more"],
  ["an answer after such a list", "• one\n  more\n• two\n\n$ agent\n\n• So:\n\n  x", "", "• one\n  more\n• two\n\n$ agent\n\nSo:\n\nx"],
  ["another agent's answer right after it", "• one\n  more\n• two\n\n● So:\n\n  x", "", "• one\n  more\n• two\n\nSo:\n\nx"],
  ["bullets in code", "```\n• one\n  more\n\n• two\n  more\n```", "", "```\n• one\n  more\n\n• two\n  more\n```"],
  ["bullets in the code of an answer", "• So:\n\n  ```\n  • one\n    more\n\n  • two\n  ```", "", "So:\n\n```\n• one\n  more\n\n• two\n```"],
  ["code that starts left of its fence", "• So:\n\n  ```\n• one\n\n • two\n  x\n  ```\n\n  End", "", "So:\n\n```\n• one\n\n• two\nx\n```\n\nEnd"],
  ["code that is deeper than its fence", "  ~~~\n      a\n    b\n  ~~~\n  End", "", "~~~\n    a\n  b\n~~~\nEnd"],
  ["other symbols are text", "✓ Done\n  in 2 s", "", "✓ Done\n  in 2 s"],
  ["blank lines do not count", "    a\n \n\n    b", "", "a\n\n\nb"],
  ["nothing but blanks", "  \n   ", "", "\n"],
] as const) {
  assertEqual(dedent(text, lead), expected, `dedent: ${name}`);
}

// --- The answer on screen ----------------------------------------------------

/** Rows as a terminal of `columns` holds them: padded, and `>` marks one that it wrapped onto from the row above. */
function terminalRows(rows: readonly string[], columns = 40): TerminalRows {
  return { length: rows.length, at: (row) => terminalRow(rows[row]!.replace(/^>/, "").padEnd(columns), rows[row]!.startsWith(">")) };
}

const SESSION = terminalRows([
  "$ agent", // 0
  "",
  "• The estimate is", // 2
  "",
  "  \\[",
  "  \\mathbb E[Y_{ij}] = a_i", // 5
  "  \\]",
  "",
  "  and it holds for every i.", // 8
  "",
  "› next question", // 10
  "",
  "",
]);
const ANSWER = "• The estimate is\n\n  \\[\n  \\mathbb E[Y_{ij}] = a_i\n  \\]\n\n  and it holds for every i.";
for (const [name, first, last, expected] of [
  ["all of it is on screen", 2, 8, { text: ANSWER, firstLine: 0, lastLine: 6 }],
  ["only its middle is", 5, 6, { text: ANSWER, firstLine: 3, lastLine: 4 }],
  ["the screen starts at a blank row", 3, 5, { text: ANSWER, firstLine: 2, lastLine: 3 }],
  ["the prompt below it is on screen too", 8, 12, { text: `${ANSWER}\n\n› next question`, firstLine: 6, lastLine: 8 }],
  ["the command above it is", 0, 3, { text: `$ agent\n\n${ANSWER}`, firstLine: 0, lastLine: 3 }],
] as const) {
  assertEqual(answerAround(SESSION, first, last), { lines: expected.text.split("\n"), firstLine: expected.firstLine, lastLine: expected.lastLine }, `answer: ${name}`);
}
assertEqual(answerAround(terminalRows(["", "", ""]), 0, 2).lines.join(""), "", "an empty screen has no answer");
assertEqual(answerAround(terminalRows([]), 0, 0).lines, [], "nor does a terminal without rows");
assertEqual(
  answerAround(terminalRows(["one two", ">three", "\u00a0four"], 8), 1, 2),
  { lines: ["one two three", " four"], firstLine: 0, lastLine: 1 },
  "a wrapped row continues its line, and hard blanks are blanks",
);
const DEEP = terminalRows(["$ x", ...Array.from({ length: 1_400 }, (_, i) => `  line ${i}`)]);
const PART = answerAround(DEEP, 700, 740);
assertEqual([PART.lines.length, PART.lines[PART.firstLine], PART.lines[PART.lastLine]], [1_041, "  line 699", "  line 739"], "a very long answer is followed for 500 rows each way");

{
  // A buffer of 4 live rows, with a history that keeps at most `limit` rows.
  const lines: { text: string }[] = [];
  let evicted = 0;
  let reads = 0;
  const buffer = {
    get length() { return lines.length; },
    get baseY() { return Math.max(0, lines.length - 4); },
    getLine: (row: number) => ({ isWrapped: false, translateToString: () => { reads += 1; return lines[row]!.text; } }),
  } as unknown as Parameters<HistoryRows["read"]>[0];
  const print = (text: string, limit = 8): void => {
    lines.push({ text });
    if (lines.length > limit) { lines.shift(); evicted += 1; }
  };
  const kept = new HistoryRows();
  const all = (): string[] => {
    const rows = kept.read(buffer, evicted);
    return Array.from({ length: rows.length }, (_, row) => rows.at(row).text);
  };
  for (let i = 0; i < 8; i += 1) print(`row ${i}`);
  assertEqual([all(), reads], [["row 0", "row 1", "row 2", "row 3", "row 4", "row 5", "row 6", "row 7"], 8], "all rows are read once");
  lines[6]!.text = "row 6, changed";
  assertEqual([all()[6], reads], ["row 6, changed", 12], "after that only the live ones, which can change");
  print("row 8");
  print("row 9");
  assertEqual([all(), reads], [["row 2", "row 3", "row 4", "row 5", "row 6, changed", "row 7", "row 8", "row 9"], 18], "a row keeps its text when older ones are dropped");
  assertEqual([all(), reads], [["row 2", "row 3", "row 4", "row 5", "row 6, changed", "row 7", "row 8", "row 9"], 22], "and is kept for good");
  lines.forEach((line, i) => { line.text = `new ${i}`; });
  kept.clear();
  assertEqual(all(), lines.map((line) => line.text), "and is read again after the screen was replaced");
}

// --- Size limit --------------------------------------------------------------

assertEqual(MAX_FORMATTED_BYTES, 131_072, "the limit is 128 KiB");
const FULL = "x".repeat(MAX_FORMATTED_BYTES);
assertEqual(boundedText(FULL) === FULL, true, "a selection of exactly the limit is whole");
assertEqual(boundedText(`${FULL}x`) === FULL, true, "one byte more is cut");
const LINES = "0123456789\n".repeat(20_000);
const CUT = boundedText(LINES);
assertEqual([CUT.endsWith("\n0123456789"), CUT.length > MAX_FORMATTED_BYTES - 12, LINES.startsWith(CUT)], [true, true, true], "a cut falls between two lines");
assertEqual(boundedText("─".repeat(50_000)).length, Math.floor(MAX_FORMATTED_BYTES / 3), "the limit counts bytes, not characters");
assertEqual(boundedText(`x${"😀".repeat(40_000)}`).length, 1 + 2 * Math.floor((MAX_FORMATTED_BYTES - 1) / 4), "no character is split");

// --- Dialog ------------------------------------------------------------------

const workers: FakeWorker[] = [];
class FakeWorker {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  terminated = false;
  readonly jobs: Array<{ id: number }> = [];
  constructor(readonly url: string) { workers.push(this); }
  postMessage(job: { id: number }): void { this.jobs.push(job); }
  terminate(): void { this.terminated = true; }
  addEventListener(): void { /* the clients assign their handlers */ }
}

type Key = Readonly<{ type: string; key: string; repeat: boolean }>;
const keyListeners: Array<Readonly<{ type: string; run: (event: unknown) => void }>> = [];
/** Whether a key press or release got past the preview to the page. */
function reachesPage({ type, key, repeat }: Key): boolean {
  let stopped = 0;
  const event = { type, key, repeat, preventDefault: () => { stopped += 1; }, stopImmediatePropagation: () => { stopped += 1; } };
  for (const listener of [...keyListeners]) if (listener.type === type) listener.run(event);
  if (stopped === 1) throw new Error("a key is either swallowed or left alone");
  return stopped === 0;
}

/** Which elements are watched for a new size. */
const watched = new Set<unknown>();
class FakeResizeObserver {
  private readonly targets: unknown[] = [];
  observe(target: unknown): void { this.targets.push(target); watched.add(target); }
  disconnect(): void { for (const target of this.targets) watched.delete(target); }
}

const copied: string[] = [];
Object.assign(globalThis, {
  ResizeObserver: FakeResizeObserver,
  cancelAnimationFrame: () => undefined,
  document: fakeDoc,
  window: {
    document: fakeDoc,
    location: { href: "https://terminal.example/terminal" },
    Worker: FakeWorker,
    // Every diagram is an empty drawing; what may be in one is tested with the renderer.
    DOMParser: class {
      parseFromString(): unknown {
        const documentElement = { namespaceURI: "http://www.w3.org/2000/svg", localName: "svg", attributes: [], children: [] };
        return { getElementsByTagName: () => [], documentElement };
      }
    },
    addEventListener: (type: string, run: (event: unknown) => void) => { keyListeners.push({ type, run }); },
    removeEventListener: (type: string, run: (event: unknown) => void) => {
      const at = keyListeners.findIndex((listener) => listener.type === type && listener.run === run);
      if (at >= 0) keyListeners.splice(at, 1);
    },
  },
});
Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: { clipboard: { writeText: async (text: string) => { copied.push(text); } } },
});

for (const name of ["math", "mermaid"]) {
  const meta = new FakeNode("meta");
  meta.setAttribute("name", `persea-${name}-worker`);
  meta.setAttribute("content", `/${name}-worker.js`);
  fakeBody.append(meta);
}

type Opened = Readonly<{ preview: FormattedPreview; dialog: FakeNode; closes: () => number; button: (name: string) => FakeNode; shown: () => string; notice: FakeNode }>;

function open(text: string, lead = ""): Opened {
  let closes = 0;
  const preview = openFormattedPreview({ text, lead, columns: 80 }, () => { closes += 1; });
  const dialog = fakeBody.querySelector("dialog")!;
  const views = [dialog.querySelector("article")!, dialog.querySelector(".persea-formatted__body")!.childNodes.at(-1)!];
  return {
    preview,
    dialog,
    closes: () => closes,
    button: (name) => dialog.querySelectorAll("button").find((node) => node.textContent === name)!,
    shown: () => {
      const visible = views.filter((view) => !view.hidden);
      assertEqual(visible.length, 1, "exactly one view shows");
      return `${visible[0]!.tag}: ${visible[0]!.textContent}`;
    },
    notice: dialog.querySelector(".persea-formatted__notice")!,
  };
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));

async function testViewsAndCopy(): Promise<void> {
  const source = "# Title\r\n\r\n  text with **weight**";
  const { preview, dialog, button, shown, notice } = open(source, "  ");
  assertEqual(dialog.open, true, "the dialog is open");
  assertEqual(notice.hidden, true, "there is nothing to warn about");
  assertEqual(shown(), "article: Titletext with weight", "it opens formatted, without the margin");
  assertEqual(dialog.querySelectorAll("h1").length + dialog.querySelectorAll("strong").length, 2, "Markdown is rendered");
  const pressed = (): unknown[] => ["Formatted", "Raw"].map((name) => button(name).attrs.get("aria-pressed"));
  assertEqual(pressed(), ["true", "false"], "Formatted is on");

  button("Raw").click();
  assertEqual([shown(), pressed()], ["pre: # Title\n\n  text with **weight**", ["false", "true"]], "Raw shows the text as it was");
  button("Copy").click();
  await settle();
  assertEqual(copied.splice(0), [source], "Copy takes the captured text, untouched");
  assertEqual(button("Copied") !== undefined, true, "and says so");
  button("Formatted").click();
  assertEqual([shown(), pressed()], ["article: Titletext with weight", ["true", "false"]], "and back");
  assertEqual(workers.length, 0, "text without formulas or diagrams starts no worker");
  preview.close();
}

/** What a program prints must not open files, load images or run markup. */
function testIsolation(): void {
  const { preview, dialog } = open([
    "[notes](./notes.md) [up](../../etc/passwd) [home](~/x) [js](javascript:alert(1)) [site](https://example.test/a)",
    "![pic](./pic.png) ![abs](/api/files/raw?path=x) ![remote](https://example.test/x.png)",
    "<img src=x onerror=alert(1)> <script>alert(1)</script>",
  ].join("\n\n"));
  const tags = new Set(dialog.querySelector("article")!.all().map((node) => node.tag));
  assertEqual([...tags].sort(), ["#text", "a", "p"], "only text and links come out");
  assertEqual(
    dialog.querySelectorAll("a").map((node) => { const { href, rel } = node as unknown as { href: string; rel: string }; return [href, rel]; }),
    [["https://example.test/a", "noopener noreferrer"], ["https://example.test/x.png", "noopener noreferrer"]],
    "links lead to the web only, and a remote image is a link",
  );
  preview.close();
}

function testVisibleFormula(): void {
  const formulaAt = (text: string, firstLine = 0, lastLine = text.split("\n").length - 1): number | undefined =>
    new FormulaSearch().visibleLine({ lines: text.split("\n"), firstLine, lastLine }, 80);
  assertEqual(formulaAt(ANSWER), 2, "a formula on screen is found where it starts");
  assertEqual([formulaAt(ANSWER, 4, 6), formulaAt(ANSWER, 0, 2)], [2, 2], "also when only its end or its beginning shows");
  assertEqual([formulaAt(ANSWER, 0, 1), formulaAt(ANSWER, 5, 6)], [undefined, undefined], "one out of view does not count");
  assertEqual(formulaAt("So\n\nthe mean \\(\\mu_i\\) is"), 2, "one in a sentence counts");
  const LONG_SENTENCE = `the mean \\(\\mu_i\\) of ${"all these many words ".repeat(3)}\nand ${"some more words ".repeat(4)}\nend`;
  assertEqual([formulaAt(LONG_SENTENCE, 0, 1), formulaAt(LONG_SENTENCE, 1, 2)], [0, undefined], "unless only the rest of the sentence is in view");
  const TALL = `• So:\n\n  \\[\n  \\begin{aligned}\n${"  x_i &= a \\\\\n".repeat(64)}  \\end{aligned}\n  \\]\n\n  End`;
  assertEqual([formulaAt(TALL, 20, 50), formulaAt(TALL, 69, 72), formulaAt(TALL, 70, 72)], [2, 2, undefined], "the middle of a tall formula counts, and nothing after it");
  assertEqual(formulaAt("1. Write this:\n\n    ```\n    \\[\n    x^2\n    \\]\n    ```"), undefined, "LaTeX in the code of a list does not");
  assertEqual(formulaAt("x^2\n$$\n\nNext:\n\n$$\ny^2\n$$", 0, 4), undefined, "nor does the text between two formulas");
  const BELOW = "\n\n$ find . \\( -name a \\)";
  assertEqual([formulaAt(LONG_SENTENCE + BELOW, 1, 4), formulaAt(ANSWER + BELOW, 6, 8)], [undefined, undefined], "a shell command in view does not make up for that");
  for (const text of [
    "$ find . \\( -name a -o -name b \\) -print",
    "$ sed 's/\\(a\\)/\\1/' x",
    "$ grep '\\(\\bfoo\\b\\)\\|\\(\\nbar\\)' x",
    "\\[[A-Z]+\\]",
    "    \\[[A-Z]+\\]",
    "if [ -f x ]; then echo $$; fi\n12345\nkill $$",
    "echo $$\n$$\nis the pid\n$$",
    "costs \\$5 or $x$",
    "[ x^2 ]",
    "\\[ x^2 is never closed",
  ]) {
    assertEqual(formulaAt(text) === undefined, true, `no formula: ${text}`);
  }
}

/** While output streams in below a large table, the search runs four times a second. */
function testSearchCost(): void {
  const table = Array.from({ length: 485 }, (_, row) => `  |${Array.from({ length: 20 }, (_, column) => ` ${row}.${column} |`).join("")}`);
  table.splice(1, 0, `  |${"---|".repeat(20)}`);
  const text = `• The values:\n\n${table.join("\n")}\n\n  \\[\n  x^2 = 1\n  \\]\n\n  Working`;
  const lastLine = text.split("\n").length - 1;
  const { createElement, createElementNS, createTextNode, createDocumentFragment } = fakeDoc;
  let created = 0;
  const counted = <A extends unknown[], R>(create: (...args: A) => R) => (...args: A): R => { created += 1; return create(...args); };
  Object.assign(fakeDoc, {
    createElement: counted(createElement), createElementNS: counted(createElementNS),
    createTextNode: counted(createTextNode), createDocumentFragment: counted(createDocumentFragment),
  });
  const search = new FormulaSearch();
  /** Of the times that only a line went on, and of those that all of the text had to be searched again. */
  const [going, whole]: [number[], number[]] = [[], []];
  try {
    for (let i = 0; i < 100; i += 1) {
      // A new formula comes every tenth time, and is gone the next.
      const added = `${".".repeat(i)}${i % 10 === 0 ? " \\(\\alpha\\)" : ""}`;
      const lines = `${text}${added}`.split("\n");
      const start = performance.now();
      const line = search.visibleLine({ lines, firstLine: lastLine - 40, lastLine }, 160);
      (i % 10 < 2 ? whole : going).push(performance.now() - start);
      assertEqual(line, 489, "the formula below the table is found");
    }
    document.createElement("p");
  } finally {
    Object.assign(fakeDoc, { createElement, createElementNS, createTextNode, createDocumentFragment });
  }
  assertEqual(created, 1, "the search creates no elements");
  const [each, again] = [going, whole].map((times) => times.sort((a, b) => a - b)[times.length >> 1]!) as [number, number];
  // Drawing the table to look for formulas took 17 to 48 ms. Now it is about 0.05 and 0.6.
  assertEqual([each < 1, again < 5, each * 3 < again], [true, true, true], `a search took ${each.toFixed(2)} ms, and one of all the text ${again.toFixed(2)}`);
}

/** What the search takes over from the last time has to be what it would find now. */
function testSearchReuse(): void {
  let seed = 11;
  const next = (n: number): number => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return Math.floor((seed / 2_147_483_648) * n);
  };
  const parts = [
    "• So:", "• one", "$ sh", "  text that is long enough to be wrapped", "  text", "    deep", "  - item", "  1. item", "", "", "",
    "  \\[", "  \\]", "  x_1", "  $$", "  \\[ x_1 \\]", "  the \\(\\alpha\\) is", "  \\(\\beta", "  and \\) so", "  ```", "      ```", "  ──", "  a │ b", "  ---|---", "  \\(\\mu\\) | b",
  ];
  for (let round = 0; round < 400; round += 1) {
    const search = new FormulaSearch();
    const lines = Array.from({ length: next(12) }, () => parts[next(parts.length)]!);
    for (let step = 0; step < 12; step += 1) {
      // Output grows, or replaces its last lines, as a spinner or a redrawn answer does.
      if (next(3) === 0) lines.splice(lines.length - next(4));
      lines.push(...Array.from({ length: next(3) }, () => parts[next(parts.length)]!));
      for (const firstLine of [0, next(lines.length + 1)]) {
        const answer = { lines: [...lines], firstLine, lastLine: firstLine + next(6) };
        assertEqual(search.visibleLine(answer, 40) ?? null, new FormulaSearch().visibleLine(answer, 40) ?? null, `the search goes on from an older text: ${JSON.stringify(lines)}`);
      }
    }
  }
  // Below a wide line, the short rows were broken on purpose, so they are a drawing.
  const broken = ["the \\(\\alpha\\) is", "  deep", ""];
  const wider = new FormulaSearch();
  assertEqual(
    [broken, [...broken, "text that is long enough to be wrapped"]].map((lines) => wider.visibleLine({ lines, firstLine: 0, lastLine: 2 }, 40) ?? null),
    [0, null],
    "a wider line can change what the lines above it are",
  );
  const [search, formula] = [new FormulaSearch(), ["\\[", "x_1", "\\]", ""]];
  const large = [...formula, ...Array.from({ length: 1_320 }, () => "x".repeat(99))];
  const visible = (lines: readonly string[]): number | null => search.visibleLine({ lines, firstLine: 0, lastLine: 2 }, 100) ?? null;
  assertEqual([visible(large.slice(0, 1_300)), visible(large), visible(large.slice(0, 1_300))], [0, null, 0], "text that the preview refuses has no formulas to view");
}

async function testLimit(): Promise<void> {
  const formula = "\\[\n  x^2\n  \\]\n";
  const source = formula.repeat(Math.ceil((MAX_FORMATTED_BYTES + 1) / formula.length));
  const { preview, dialog, button, shown, notice } = open(source);
  assertEqual([notice.hidden, notice.textContent.startsWith("This text is too large to format.")], [false, true], "a selection over the limit says why");
  assertEqual(dialog.attrs.get("aria-describedby"), (notice as unknown as { id: string }).id, "also to a screen reader");
  assertEqual(button("Formatted").disabled, true, "Formatted is off");
  button("Formatted").click();
  const text = shown().replace("pre: ", "");
  assertEqual([source.startsWith(text), text.length > MAX_FORMATTED_BYTES - 20, text.length <= MAX_FORMATTED_BYTES], [true, true, true], "Raw shows the beginning");
  assertEqual([dialog.querySelector("article")!.childNodes.length, workers.length], [0, 0], "nothing was formatted");
  button("Copy").click();
  await settle();
  assertEqual(copied.splice(0).map((value) => value === source), [true], "Copy still takes all of it");
  preview.close();

  const nested = open(">".repeat(60_000));
  assertEqual([nested.notice.hidden, nested.button("Formatted").disabled, nested.shown().length], [false, true, 60_005], "text the renderer fails on is shown raw");
  nested.preview.close();
}

async function testClose(): Promise<void> {
  const source = "\\[ x^2 + y = 1 \\]\n\n```mermaid\ngraph TD\n  A --> B\n```";
  for (const [how, act] of [
    ["the page", ({ preview }: Opened) => preview.close()],
    ["its button", ({ dialog }: Opened) => dialog.querySelector(".persea-formatted__close")!.click()],
    ["the browser", ({ dialog }: Opened) => dialog.close()],
  ] as const) {
    const opened = open(source);
    await settle();
    assertEqual(workers.map(({ url, terminated }) => `${url} ${terminated}`).sort(), ["/math-worker.js false", "/mermaid-worker.js false"], "both workers are running");
    const article = opened.dialog.querySelector("article")!;
    act(opened);
    assertEqual(workers.map(({ terminated }) => terminated), [true, true], `closed by ${how}: the workers are stopped`);
    assertEqual([opened.dialog.isConnected, opened.dialog.open, opened.dialog.childNodes.length, opened.closes()], [false, false, 0, 1], `closed by ${how}: the dialog is gone`);
    assertEqual([keyListeners.length, watched.size], [0, 0], `closed by ${how}: neither keys nor sizes are watched`);
    const before = article.textContent;
    for (const worker of workers.splice(0)) worker.onmessage?.({ data: { id: 1, markup: "<math><mi>x</mi></math>", ok: true, svg: "<svg/>" } });
    await settle();
    assertEqual(article.textContent, before, `closed by ${how}: a late answer changes nothing`);
    opened.preview.close();
    assertEqual(opened.closes(), 1, "closing twice is one close");
  }
}

/** Files and Notes use the same two workers, which then outlive the preview: it takes back its own work only. */
async function testSharedWorkers(): Promise<void> {
  const others = [acquireMathPreviewClient(window), acquireMermaidPreviewClient(window)];
  const freed: string[] = [];
  const revoke = URL.revokeObjectURL;
  URL.revokeObjectURL = (url) => { freed.push(url); revoke.call(URL, url); };
  const diagram = (to: string): string => `\`\`\`mermaid\ngraph TD\n  A --> ${to}\n\`\`\``;
  const { preview, dialog } = open(["\\[ a = 1 \\]", "\\[ b = 2 \\]", diagram("B"), diagram("C"), diagram("D")].join("\n\n"));
  await settle();
  const running = ["math", "mermaid"].map((name) => workers.find(({ url }) => url === `/${name}-worker.js`)!);
  const answer = async (): Promise<void> => {
    for (const { onmessage, jobs } of running) onmessage?.({ data: { id: jobs.at(-1)?.id, ok: true, svg: "<svg></svg>" } });
    await settle();
  };
  await answer();
  assertEqual(running.map(({ jobs }) => jobs.length), [1, 2], "the first formula and, after one diagram, the second are being drawn");
  const { src } = dialog.querySelector("img") as unknown as { src: string };
  preview.close();
  assertEqual(freed, [src], "the diagram that was drawn is freed");
  await answer();
  assertEqual(running.map(({ jobs }) => jobs.length), [1, 2], "those still waiting are dropped");
  assertEqual(running.map(({ terminated }) => terminated), [false, false], "the workers stay for the others");
  for (const { release } of others) release();
  assertEqual(workers.splice(0).map(({ terminated }) => terminated), [true, true], "and stop with the last of them");
  URL.revokeObjectURL = revoke;
}

function testEscape(): void {
  const { dialog, closes } = open("text");
  assertEqual(reachesPage({ type: "keydown", key: "a", repeat: false }), true, "other keys are left alone");
  assertEqual([reachesPage({ type: "keyup", key: "Escape", repeat: false }), closes()], [false, 0], "the end of an earlier press closes nothing");
  assertEqual([reachesPage({ type: "keydown", key: "Escape", repeat: false }), dialog.isConnected, closes()], [false, false, 1], "Escape closes the preview and goes no further");
  assertEqual(reachesPage({ type: "keydown", key: "Escape", repeat: true }), false, "nor does the same press while it is held");
  assertEqual([reachesPage({ type: "keyup", key: "Escape", repeat: false }), keyListeners.length], [false, 0], "until it is released");
  assertEqual(reachesPage({ type: "keydown", key: "Escape", repeat: false }), true, "the next press belongs to the page");

  // The release can go missing, for example to another window.
  open("text");
  reachesPage({ type: "keydown", key: "Escape", repeat: false });
  assertEqual([reachesPage({ type: "keydown", key: "Escape", repeat: false }), keyListeners.length], [true, 0], "a new press is recognised without a release");
}

async function main(): Promise<void> {
  await testViewsAndCopy();
  testIsolation();
  testVisibleFormula();
  testSearchCost();
  testSearchReuse();
  await testLimit();
  await testClose();
  await testSharedWorkers();
  testEscape();
  console.log("FORMATTED_PREVIEW_UNIT_PASS");
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
