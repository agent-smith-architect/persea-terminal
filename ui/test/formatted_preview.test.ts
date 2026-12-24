// Formatted preview of a terminal selection: how indentation and size are
// handled, what the dialog shows and copies, and that closing it leaves nothing
// behind. Selections, layout, focus and CSP are covered in real browsers by
// run_formatted_preview_browser.cjs.

import { boundedText, dedent, MAX_FORMATTED_BYTES, openFormattedPreview, type FormattedPreview } from "../src/formatted_preview";
import { acquireMathPreviewClient } from "../src/math_preview";
import { acquireMermaidPreviewClient } from "../src/mermaid_preview";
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
  ["blank lines do not count", "    a\n \n\n    b", "", "a\n\n\nb"],
  ["nothing but blanks", "  \n   ", "", "\n"],
] as const) {
  assertEqual(dedent(text, lead), expected, `dedent: ${name}`);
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

const copied: string[] = [];
Object.assign(globalThis, {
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
  const preview = openFormattedPreview(text, lead, () => { closes += 1; });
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

async function testLimit(): Promise<void> {
  const formula = "\\[\n  x^2\n  \\]\n";
  const source = formula.repeat(Math.ceil((MAX_FORMATTED_BYTES + 1) / formula.length));
  const { preview, dialog, button, shown, notice } = open(source);
  assertEqual([notice.hidden, notice.textContent.startsWith("This selection is too large to format.")], [false, true], "a selection over the limit says why");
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
    assertEqual(keyListeners.length, 0, `closed by ${how}: no key is watched`);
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
