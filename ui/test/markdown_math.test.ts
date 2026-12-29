// Shared Markdown renderer and formula preview: what counts as math, a drawing or
// a table; which formulas are drawn; and what the preview does when
// the worker is slow, broken or no longer wanted. Real layout, CSP and review
// selections are covered by run_file_browser.cjs and run_notes_browser.cjs.

import { findFormulas, MAX_FORMULAS, renderSafeMarkdown } from "../src/markdown_render";
import {
  acquireMathPreviewClient,
  buildMathElement,
  MathPreviewClient,
  resolveMathWorkerURL,
} from "../src/math_preview";
import { FakeNode, fakeDoc } from "./fake_dom";

declare const process: { exit(code: number): void };

function assertEqual(actual: unknown, expected: unknown, message: string): void {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error(`${message}\n  expected ${b}\n  got      ${a}`);
}

const MATHML_NS = "http://www.w3.org/1998/Math/MathML";

function render(markdown: string, terminal?: number): FakeNode {
  const root = new FakeNode("article");
  root.append(renderSafeMarkdown(markdown, { doc: fakeDoc, ...(terminal === undefined ? {} : { terminal }) }) as unknown as FakeNode);
  // Whatever a test renders, the search that needs no elements has to find the same formulas.
  if (terminal !== undefined) {
    const drawn = root.querySelectorAll("[data-math]").map(({ dataset }) => ({ first: Number(dataset.srcLineStart) - 1, last: Number(dataset.srcLineEnd) - 1 }));
    assertEqual(findFormulas(markdown, terminal), drawn, `the lines of the formulas in: ${markdown.slice(0, 200)}`);
  }
  return root;
}

/** Every block as `kind first-last text`, where the lines are those review notes anchor to. */
function blocks(markdown: string, terminal?: number): string[] {
  return render(markdown, terminal).childNodes.map((node) => {
    const marked = node.attrs.has("data-src-line-start") ? node : node.querySelector("[data-src-line-start]")!;
    const kind = node.attrs.has("data-math") ? "math" : node.querySelector(".persea-md-code__label")?.textContent ?? node.tag;
    const text = node.attrs.get("data-math") ?? (node.querySelector("pre") ?? node).textContent;
    return `${kind} ${marked.attrs.get("data-src-line-start")}-${marked.attrs.get("data-src-line-end")} ${text}`;
  });
}

// --- Display math ------------------------------------------------------------

for (const [markdown, tex] of [
  ["\\[E = mc^2\\]", "E = mc^2"],
  ["$$\n\\frac{a}{b}\n$$", "\\frac{a}{b}"],
  ["   \\[\n   x\n   \\]", "x"],
  ["\\[\na = b\n\n+ c\n\\]", "a = b\n\n+ c"],
  ["$$x_1 + y$$.", "x_1 + y."],
  ["$$a=b$$", "a=b"],
  ["$$a+b=c$$", "a+b=c"],
  ["  $$x$$", "x"],
  ["\\[\na \\\\[4pt]\nb\n\\]", "a \\\\[4pt]\nb"],
  // Alone on its line, `\[` may stand as deep as a list puts it.
  ...[4, 5, 6, 7, 8].map((depth) => [["\\[", "x_1", "\\]"].map((line) => `${" ".repeat(depth)}${line}`).join("\n"), "x_1"] as const),
  ["\\[\nE[n](x) = 1\n\\]", "E[n](x) = 1"],
  ["\\[ E[n](x) = 1 \\]", "E[n](x) = 1"],
  ["$$\nE[n](x)\n$$", "E[n](x)"],
  ["\\[E[n](x)\\]", "E[n](x)"],
  ["\\[E[n](x/2) = 2\\]", "E[n](x/2) = 2"],
  ["\\[E[n](0.5) = y\\]", "E[n](0.5) = y"],
  ["\\[\\mathbb{E}[n](x/2) = \\operatorname{Var}[n](0.5)\\]", "\\mathbb{E}[n](x/2) = \\operatorname{Var}[n](0.5)"],
  ["$$E[n](x/2)$$", "E[n](x/2)"],
  ["$$\nrate = 2 x_1\n$$", "rate = 2 x_1"],
  ["$$\nx = 1 \\text{ if the value is known}\n$$", "x = 1 \\text{ if the value is known}"],
] as const) {
  const lines = markdown.split("\n").length;
  assertEqual(blocks(markdown), [`math 1-${lines} ${tex}`], `display math: ${markdown}`);
  assertEqual(render(markdown).textContent, markdown, `the source stays readable: ${markdown}`);
}

for (const markdown of [
  "It costs $5 to $10 in all.",
  "\\[NOT NULL\\]",
  "$$ is the shell's own pid, unlike $!",
  "\\[x^2\\] follows from the line above.",
  "    \\[ x^2 \\]",
  "\\[ x^2 is never closed",
  "$$\nx^2\n# A heading\n$$",
  "\\[ DEFAULT expression |\n\nCONSTRAINT x_1\n\\]",
  "\\[[docs](https://example.test/a_b)\\]",
  "$$100 and $$200",
  "$$a=b$$ and $$c=d$$",
  "Here $$a=b$$",
  "$$ is the shell, so kill $$",
  "$$ $! $$",
  "$$ - $$",
  "$$$$",
  "$$a\n=b$$",
  "\\[key=value\\]",
  "\\[[a_b](./a_b.md)\\]",
  "\\[see [a_b](./a_b.md) for x_1\\]",
  "\\[![a_b](a_b.png)\\]",
  "\\[[A-Z]+\\]",
  "find . \\( -name a \\)",
  "[ x^2 ]",
]) {
  assertEqual(render(markdown).querySelectorAll("[data-math]").length, 0, `not display math: ${markdown}`);
}

assertEqual(
  blocks("So we get\n\\[ a^2 \\]\nwhere a is the radius."),
  ["p 1-1 So we get", "math 2-2 a^2", "p 3-3 where a is the radius."],
  "a formula splits the paragraph around it",
);
assertEqual(
  blocks("We get $$\nx^2\n$$\nand then $$\ny^2\n$$\nin the end."),
  ["p 1-7 We get $$ x^2 $$ and then $$ y^2 $$ in the end."],
  "the closing $$ of math that opens mid-line does not turn the prose after it into math",
);
for (const prose of ["So the value is", "where $n_i = 1$ counts", "Substituting x = 1, we get", "gives y_1 = 2, and"]) {
  assertEqual(
    blocks(`x^2\n$$\n\n${prose}\n\n$$\ny^2\n$$\n\nThe end`),
    ["p 1-2 x^2 $$", `p 4-4 ${prose}`, "math 6-8 y^2", "p 10-10 The end"],
    `text that starts inside $$ … $$ keeps its prose: ${prose}`,
  );
  assertEqual(blocks(`$$\n${prose}\n$$\ny^2\n$$`), [`p 1-2 $$ ${prose}`, "math 3-5 y^2"], `also without blank lines: ${prose}`);
}
for (const terminal of [undefined, 80]) {
  for (const prose of ["Next:", "Next", "Substituting Y_i", "and so, for the rest:"]) {
    assertEqual(
      blocks(`x^2\n$$\n\n${prose}\n\n$$\ny^2\n$$`, terminal),
      [`p 1-2 x^2${terminal ? "\n" : " "}$$`, `p 4-4 ${prose}`, "math 6-8 y^2"],
      `a $$ that closes math above the text opens none, ${terminal ? "from a terminal" : "in a file"}: ${prose}`,
    );
  }
  for (const prose of ["Next:", "Next", "and so, for the rest:"]) {
    assertEqual(render(`x^2\n$$\n\n${prose}\n\n$$\ny^2`, terminal).querySelectorAll("[data-math]").length, 0, `also when the next formula is cut off as well: ${prose}`);
  }
  assertEqual(
    blocks("$$\nrate = 2\n$$\n\nNext:\n\n$$\ny^2\n$$\n\n$$\nscore\n= 3\n$$", terminal).filter((block) => block.startsWith("math")),
    ["math 1-3 rate = 2", "math 7-9 y^2", "math 11-14 score\n= 3"],
    "but one that is complete may hold words",
  );
}
assertEqual(render("As said:\n\n> \\[ a^2 \\]").querySelector("[data-math]")!.dataset.srcLineStart, "3", "a quoted formula keeps its own line");

// --- Drawings ----------------------------------------------------------------

const BOX = "┌──────┐\n│ read │──▶ parse\n└──────┘";
const PLOT = "  5 ┤      ★\n    │   ●  ↑\n  1 ┤ ●    ▼\n    └━━━━━━━━";
const COLUMNS = "Mode     Time\n━━━━━━   ━━━━\nfast     1 s";

assertEqual(
  blocks(`The flow:\n${BOX}\nThen it returns.`),
  ["p 1-1 The flow:", `Diagram 2-4 ${BOX}`, "p 5-5 Then it returns."],
  "a box drawing is split from the sentences around it",
);
assertEqual(blocks(PLOT), [`Diagram 1-4 ${PLOT}`], "a plot keeps its axis labels and leading spaces");
assertEqual(blocks(COLUMNS), [`Diagram 1-3 ${COLUMNS}`], "ruled columns stay aligned");
assertEqual(blocks(`${BOX}\n\n${BOX}`), [`Diagram 1-7 ${BOX}\n\n${BOX}`], "one blank line does not cut a drawing in two");
assertEqual(blocks("Title\n─────"), ["p 1-2 Title ─────"], "an underline is not a drawing");
assertEqual(blocks("Use `┌─┐` for the top\nand `└─┘` for the bottom"), ["p 1-2 Use ┌─┐ for the top and └─┘ for the bottom"], "drawn characters in code spans are text");
assertEqual(
  render(PLOT).querySelectorAll(".persea-md-cell").map((cell) => cell.textContent),
  ["★", "●", "↑", "●", "▼"],
  "symbols a fallback font may draw wider each get one cell",
);
assertEqual(
  render("┌─────┐\n│ ①⟶⬇ 1️⃣⏳ │\n└─────┘").querySelectorAll(".persea-md-cell").map((cell) => cell.textContent),
  ["①", "⟶", "⬇"],
  "emoji, which terminals draw two cells wide, are left alone",
);

// --- Tables ------------------------------------------------------------------

const cells = (markdown: string): string[] => render(markdown).all().filter((n) => n.tag === "th" || n.tag === "td").map((n) => n.textContent);

assertEqual(
  blocks("Results:\n| a | b |\n|---|---|\n| 1 | 2 |"),
  ["p 1-1 Results:", "table 2-2 ab12"],
  "a table may follow a sentence directly",
);
assertEqual(cells("| a | b |\n|---|---|\n| `x | y` | p \\| q |"), ["a", "b", "x | y", "p | q"], "pipes in code and escaped pipes stay in their cell");
assertEqual(cells("a | b | c\n---|---|---\n1 |  | 3"), ["a", "b", "c", "1", "", "3"], "outer pipes are optional and an empty cell is kept");
assertEqual(blocks("a | b\nis how a shell pipes"), ["p 1-2 a | b is how a shell pipes"], "a pipe without a rule is prose");

const TABLE = "a | b\n---|---\n1 | 2";
for (const [next, block] of [
  ["\\[P(A|B) = x\\]", "math 4-4 P(A|B) = x"],
  ["$$P(A|B) = x$$", "math 4-4 P(A|B) = x"],
  ["## a | b", "h2 4-4 a | b"],
  ["> a | b", "blockquote 4-4 a | b"],
  ["~~~sh | x\nls\n~~~", "Shell 4-6 ls"],
  ["\u250c\u2500 a | b | c\n\u2514\u2500 d", "Diagram 4-5 \u250c\u2500 a | b | c\n\u2514\u2500 d"],
] as const) {
  assertEqual(blocks(`${TABLE}\n${next}`), ["table 1-1 ab12", block], `a table ends where another block starts: ${next}`);
}
assertEqual(blocks(`${TABLE}\n$$ | pid\n$$P(A|B)$$`), ["table 1-1 ab12$$pid", "math 5-5 P(A|B)"], "`$$` in a cell does not hide the formula below the table");
for (const row of ["\u2588\u2588\u2588 | 60%", "```x``` | y", "$$ | the pid", "- | 5", "| # | 1 |", "| > 1 | $$x$$ |"]) {
  assertEqual(render(`${TABLE}\n${row}`).querySelectorAll("td").length, 4, `still a row of the table: ${row}`);
}

// --- Headings and inline text ------------------------------------------------

for (const [markdown, text] of [["# a", "a"], ["## a ##", "a"], ["# a # #", "a #"], ["#   a#", "a"], ["# #", "#"]] as const) {
  assertEqual(render(markdown).childNodes.map((node) => [node.tag.slice(0, 1), node.textContent]), [["h", text]], `heading: ${markdown}`);
}

/** The inline grammar as one regular expression: exact, but far too slow for a long line. */
const INLINE_RE = /(?<!`)(?<ticks>`+)(?!`)[^\n]+?(?<!`)\k<ticks>(?!`)|!\[[^\]]*\]\([^)\s]+\)|(?:(?<!\\)\[[^\]]+|(?<=\\)\[[^[\]]+)\]\([^)\s]+\)|\*\*[^*\n]+\*\*|__[^_\n]+__|(?<!\*)\*[^*\n]+\*(?!\*)/g;

const CODE_RE = /(?<!`)(`+)(?!`)([^\n]+?)(?<!`)\1(?!`)/g;
/** The words of code between backticks, without the blanks that keep a backtick apart. */
const codeWords = (ticks: string, words: string): string => (ticks.length > 1 && /^ .* $/.test(words) && words.trim() !== "" ? words.slice(1, -1) : words);

/** What `text` should look like on the page, piece by piece. */
function inlineByGrammar(text: string): string[] {
  const pieces: string[] = [];
  let last = 0;
  /** Links and emphasised words may hold code. */
  const words = (inner: string): string => inner.replace(CODE_RE, (_, ticks: string, code: string) => codeWords(ticks, code));
  for (const { 0: token, index } of text.matchAll(INLINE_RE)) {
    pieces.push(`text ${text.slice(last, index)}`);
    last = index + token.length;
    const [, bang, label, href] = /^(!?)\[([^\]]*)\]\((.+)\)$/s.exec(token) ?? [];
    if (href === undefined) pieces.push(token[0] === "`" ? `code ${words(token)}` : /^(\*\*|__)/.test(token) ? `strong ${words(token.slice(2, -2))}` : `em ${words(token.slice(1, -1))}`);
    else if (href.includes("\\") && bang) pieces.push(`text ${token}`);
    else if (href.includes("\\")) {
      let end = 0;
      for (const { 0: code, index: at, 1: ticks, 2: inner } of token.matchAll(CODE_RE)) {
        pieces.push(`text ${token.slice(end, at)}`, `code ${codeWords(ticks!, inner!)}`);
        end = at + code.length;
      }
      pieces.push(`text ${token.slice(end)}`);
    }
    else pieces.push(`text ${bang}`, `button ${bang ? label!.trim() || href : words(label!)}`);
  }
  return [...pieces, `text ${text.slice(last)}`].filter((piece) => piece !== "text ");
}

function testInline(): void {
  // A fixed sequence, so that a failure repeats.
  let seed = 7;
  const next = (below: number): number => (seed = (seed * 48271) % 2147483647) % below;
  const parts = ["`", "``", "[", "]", "(", ")", "](", "![", "*", "**", "_", "__", "\\", " ", "a", "b"];
  for (let round = 0; round < 20_000; round += 1) {
    // The first word keeps the line a paragraph.
    const text = `x ${Array.from({ length: 1 + next(16) }, () => parts[next(parts.length)]).join("")}.`;
    const root = new FakeNode("article");
    root.append(renderSafeMarkdown(text, { doc: fakeDoc, onRelativeLink: () => undefined }) as unknown as FakeNode);
    const shown = root.childNodes[0]!.childNodes.map((node) => `${node.tag === "#text" ? "text" : node.tag} ${node.textContent}`);
    assertEqual(shown, inlineByGrammar(text), `inline text: ${text}`);
  }

  // Each of these once made the renderer read the rest of the line again at every step.
  const LONG = 128 * 1024;
  const fill = (part: string): string => part.repeat(Math.ceil(LONG / part.length));
  for (const [name, text, terminal] of [
    ["[", fill("[")],
    ["![", fill("![")],
    ["[a](", fill("[a](")],
    ["![a](b", fill("![a](b")],
    ["a table cell of [", `${TABLE}\n${fill("[")} | x`],
    ["a heading with a gap", `# a${fill(" ")}b`],
    ["a heading of #", `# ${fill("#")}x`],
    ["$$ and letters", `$$${fill("a")}$$`],
    ["\\( before one \\)", `${fill("\\( a ")}\\)`, 80],
    ["\\( before one \\) and a command", `${fill("\\( a ")}\\) \\alpha`, 80],
    ["\\( and commands before a quote", `${fill("\\(\\alpha ")}"\\)`, 80],
    ["\\( that never closes", fill("\\(\\alpha "), 80],
    ["\\( before links", `${fill("\\( E[n](x) ")}\\)`, 80],
    ["links before one \\]", `\\[${fill("[a](/")}\\]`],
    ["$$ around words", fill("$$\nrate\n"), 80],
    ["$ that never closes", fill("$a ")],
    ["$ before one $", `$${fill("a ")}$`],
    ["$ before digits", fill("$5")],
    ["$ before one `", `${fill("$a ")}\`$`],
    ["$ around links", `$${fill("[a](b ")}$`],
    ["$ in links that never close", fill("[$a ")],
    ["$ in a table cell", `${TABLE}\n${fill("$a ")} | x`],
    ["\\( before one \\) in a file", `${fill("\\(a^2 ")}\\)`],
    ["\\\\$", fill("\\\\$")],
    ["$x$", fill("$x$ ")],
    ["$x$ in table cells", `${TABLE}\n${fill("$|x + y| - |x - y|$ ")} | x`],
    ["one $ far below its list", `$a${fill("\n+ b")}$`],
    ["runs of backticks", fill("``a`$b")],
  ] as ReadonlyArray<readonly [string, string, number?]>) {
    const times = [0, 1, 2].map(() => {
      const start = performance.now();
      renderSafeMarkdown(text, { doc: fakeDoc, ...(terminal === undefined ? {} : { terminal }) });
      return performance.now() - start;
    });
    assertEqual(Math.min(...times) < 100, true, `128 KB of ${name} took ${times.map(Math.round).join(", ")} ms`);
  }
}
testInline();

// --- Formulas in a sentence of a file ------------------------------------------

const inlineMath = (root: FakeNode): (string | undefined)[] => root.querySelectorAll("[data-math-inline]").map((node) => node.dataset.math);

/** Each is drawn, by the parser here and by Temml in `testFormulas`. */
const INLINE_TEX = [
  "U", "i", "xy", "100", "0.5/c", "R^2", "-1", "<", "x'", "50\\%", "\\$5", "[0, 1)", "\\{a, b\\}", "P(A | B)", "ax + by = c", "2 pq", "dx dy", "^{13}C", "^{**}",
  "m\\le n", "|\\delta|/2", "\\alpha=.75", "\\theta=0", "x \\text{ if the value is known}", "1000\\Delta T=7.36", "1-\\binom{n-k}{m}/\\binom{n}{m}",
  "y_{ij}=a_i+b_j+c_{ij}", "\\Delta u_{j,1}\\Delta u_{j,2}/v_j", "\\tau_j\\propto\\delta_j^2/\\pi_t", "f_k=\\min_j(a_j+\\mathbf{1}_{j=k})/(a_k+1)",
  "\\mathbb E Y_{ijk}=c_{ij}(w_{jk}X_{ijk}+r_{ijk})", "p_k\\mathbb E f_k=\\mathbb E[\\min_j Z_j]/(m+1)", "\\mathbb E_{\\rm obs}", "\\rm obs",
  "\\mathrm{Var}(x) \\approx \\rho", "a \\ge b", "\\hat\\beta_{\\text{OLS}}", "\\bar x \\pm \\tilde{x}", "\\mathcal{N}(0,\\sigma^2)", "\\lVert x\\rVert_2",
  "\\left(\\frac{a}{b}\\right)", "\\sum_{i=1}^n \\sqrt{x_i}", "\\int_0^1 f\\,dx", "\\operatorname*{argmax}_x", "x^\\top \\in \\mathbb{R}^{n\\times p}", "\\chi^2_1 \\ldots",
];
for (const tex of INLINE_TEX) {
  assertEqual(inlineMath(render(`Here $${tex}$ is one, ($${tex}$).`)), [tex, tex], `a formula in a sentence: ${tex}`);
  assertEqual(render(`Here $${tex}$.`).textContent, `Here $${tex}$.`, `its source stays readable: ${tex}`);
  assertEqual(render(`Here $${tex}$.`, 80).querySelectorAll("[data-math]").length, 0, `but not from a terminal: ${tex}`);
}
for (const [text, expected] of [
  ["$a$/$b$, $c$-means; \"$d$\"", ["a", "b", "c", "d"]],
  ["It costs $5 and $x$ is 3", ["x"]],
  ["wrapped $a +\nb$ here", ["a + b"]],
  ["$k$th of $n$", ["n"]],
  ["\\(x^2\\), \\(X_{ij}\\) and \\(\\alpha\\)", ["x^2", "X_{ij}", "\\alpha"]],
  ["# On $\\alpha$\n\n- $b$\n\n1. $c$\n\n> $d$", ["\\alpha", "b", "c", "d"]],
  ["The $w^*$ and $v^*$ of $a_1$ and $b_1$", ["w^*", "v^*", "a_1", "b_1"]],
  ["`a $b` and $c$ and `d$`", ["c"]],
  ["\\(\\text{cost} = \\$5\\) and \\(a_1 + \\$5\\)", ["\\text{cost} = \\$5", "a_1 + \\$5"]],
  ["($|x|$), **$|x|$** and $a$$|b|$ $|\\psi\\rangle$", ["|x|", "|x|", "|\\psi\\rangle"]],
  ["a ``b` $x$ and `c`` $y$", ["y"]],
  ["a ``b $x$", ["x"]],
] as const) {
  assertEqual(inlineMath(render(text)), expected, `formulas in: ${text}`);
}

// A price, a variable or a unit must never lose its dollar sign to a formula.
for (const text of [
  "Costs $50 to $100", "between $1.50 and $2.00", "save $5, spend $10", "$5-$10", "$5\u2013$10", "$1/$2", "$ 5 + $ 10", "$x $", "$ x$", "US$5 and CA$6",
  "$5 or 10$", "$5 (US$)", "$5 million, up from 4 million US$", "$20M revenue (5M US$)", "**$5** and **10$**",
  "$HOME/$PATH", "$HOME and $PATH", "$FOO/$BAR", "$HOME:${PATH}", "$DIR/$(pwd)", "$DIR$(pwd)", "$(a)$(b)", "$_GET/$_POST", "$PATH variable, not US$", "foo$bar$", "a_$b$",
  "Price ($) and cost ($)", "Price [$] and cost [$]", "$/kg,$/lb", "'$' and '$'", "\u201c$\u201d, \u201c\u20ac\u201d or \u201c$\u201d", "<$> and <$>", "(a)$|^(b)$", "(a)$|(b)$", "[a-z]+$|[0-9]+$", "a.*$|b.*$", "a{2}$|b{3}$", "(a)?$|(b)?$", "^\\d+$|^$", "$A$1:$B$2",
  "`$x$`", "$a `b$` c", "**`$x$`**", "``foo `$x$` bar``", "``$x$``", "``` ``$x$`` ```", "**``a `$x$` ``**", "\\$x\\$", "\\$5 and \\$x$", "$x\\$", "$$x$", "$x$$", "$a\n\nb$",
  "[costs $5](https://a.test/) or [6$](b.csv)", "https://a.test/?a=$b&c=$d",
  "\\(optional\\)", "\\(see a_b\\)", "\\(x\\)", "find . \\( -name a \\)",
]) {
  for (const shown of [text, `So ${text}.`]) {
    assertEqual(render(shown).querySelectorAll("[data-math]").length, 0, `no formula in: ${shown}`);
  }
}
assertEqual(render("From \\$5 to \\$x\\$, or `\\$`").childNodes[0]!.childNodes.map((node) => node.textContent), ["From ", "$5 to ", "$x", "$, or ", "\\$"], "an escaped dollar sign is shown without its backslash, except in code");
assertEqual(render("From \\$5", 80).textContent, "From \\$5", "and as it is from a terminal");

/** The parts of a line: what was recognised as a formula in `<math>`, code in backticks, other elements by name. */
function outline(node: FakeNode): string {
  return node.childNodes.map((child) => child.dataset.math !== undefined ? `<math>${child.dataset.math}</math>`
    : child.tag === "#text" ? child.textContent : child.tag === "code" ? `\`${child.textContent}\`` : `<${child.tag}>${outline(child)}</>`).join("");
}
for (const [text, expected] of [
  ["**Step 3 at $\\alpha=.75$ passed.**", "<strong>Step 3 at <math>\\alpha=.75</math> passed.</>"],
  ["**$x^*$ is optimal** and *so is $w^*$*", "<strong><math>x^*</math> is optimal</> and <em>so is <math>w^*</math></>"],
  ["__$x_i$ and $y__z$__", "<strong><math>x_i</math> and <math>y__z</math></>"],
  ["*see $U$* or **\\(\\beta\\)**", "<em>see <math>U</math></> or <strong><math>\\beta</math></>"],
  ["[Model at $\\theta=0$](results.csv)", "<button>Model at <math>\\theta=0</math></>"],
  ["[baseline $R^2$](metrics.csv)", "<button>baseline <math>R^2</math></>"],
  ["[on $[0,1]$](https://a.test/x)", "<a>on <math>[0,1]</math></>"],
  ["[the `a` of $E[n](x)$](a.md)", "<button>the `a` of <math>E[n](x)</math></>"],
  ["**run `a $b$` for \\$5**", "<strong>run `a $b$` for $5</>"],
  ["**[a](b.md) here**", "<strong>[a](b.md) here</>"],
  ["[a $x$](b\\c)", "[a <math>x</math>](b\\c)"],
  ["![a $x$](b.png)", "!<button>a $x$</>"],
] as const) {
  const root = new FakeNode("article");
  root.append(renderSafeMarkdown(text, { doc: fakeDoc, onRelativeLink: () => undefined }) as unknown as FakeNode);
  assertEqual(outline(root.childNodes[0]!), expected, `inside links and emphasised words: ${text}`);
}
assertEqual(outline(render("[Model at $\\theta=0$](results.csv)").childNodes[0]!), "[Model at <math>\\theta=0</math>](results.csv)", "also where the link leads nowhere, as in a note");
assertEqual(outline(render("**a `b` $U$** and *$\\alpha$*", 80).childNodes[0]!), "<strong>a `b` $U$</> and <em>$\\alpha$</>", "from a terminal, emphasised words are plain text");
assertEqual(render("**a `b` $U$** and *\\(\\alpha\\)*", 80).querySelectorAll("code").length, 0, "without code or formulas");
assertEqual(render("One $a$\ntwo $b$").querySelectorAll("[data-src-line-start]").length, 1, "review notes read a sentence with its formulas as one block");

for (const [text, expected] of [
  ["a ``foo `$x$` bar`` b", "a `foo `$x$` bar` b"],
  ["`` `a` `` and ``` ``b`` ```", "``a`` and ```b```"],
  ["` a ` and `` b", "` a ` and `` b"],
  ["`a``b` and ``c", "`a``b` and ``c"],
] as const) {
  assertEqual(outline(render(text).childNodes[0]!), expected, `code ends at as many backticks as it starts with: ${text}`);
}
assertEqual(outline(render("a ``b`` c", 80).childNodes[0]!), "a ``b`` c", "from a terminal, as before");

// The mark of a list may be a sign in a formula that goes on from the line above.
for (const [text, expected] of [
  ["So $x\n+ y$ holds", ["p So <math>x + y</math> holds"]],
  ["So $x\n- y$ holds", ["p So <math>x - y</math> holds"]],
  ["So $x\n* y$ holds", ["p So <math>x * y</math> holds"]],
  ["So $\\alpha\n+ \\beta\n- \\text{cost}$ holds\n- item", ["p So <math>\\alpha + \\beta - \\text{cost}</math> holds", "ul <li>item</>"]],
  ["So \\(x^2\n+ y\\) holds", ["p So <math>x^2 + y</math> holds"]],
  ["So $2x\n+ y$ holds", ["p So <math>2x + y</math> holds"]],
  // These are lists.
  ["It costs $5\n+ a\n+ b", ["p It costs $5", "ul <li>a</><li>b</>"]],
  ["It costs $5\n- or 6$", ["p It costs $5", "ul <li>or 6$</>"]],
  ["It costs $5:\n- a$", ["p It costs $5:", "ul <li>a$</>"]],
  ["Set $HOME\n- run a$", ["p Set $HOME", "ul <li>run a$</>"]],
  ["It costs $5\n- $x$ is new\n- $y$ too", ["p It costs $5", "ul <li><math>x</math> is new</><li><math>y</math> too</>"]],
  ["Here $x$ is\n- $y$", ["p Here <math>x</math> is", "ul <li><math>y</math></>"]],
  ["Here $x\n\n+ y$", ["p Here $x", "ul <li>y$</>"]],
  ["a\n- b $x\nc\n- d$", ["p a", "ul <li>b $x</>", "p c", "ul <li>d$</>"]],
] as const) {
  assertEqual(render(text).childNodes.map((node) => `${node.tag} ${outline(node)}`), expected, `wrapped math or a list: ${text}`);
}
assertEqual(render("So \\(\\alpha\n+ \\beta\\) holds", 80).querySelectorAll("li").length, 1, "from a terminal, as before");

for (const [row, columns, expected] of [
  ["| $5 | 6$ | $P(A | B)$ |", 3, ["$5", "6$", "<math>P(A | B)</math>"]],
  ["| $P(A | B)$ | $5 | 6$ |", 3, ["<math>P(A | B)</math>", "$5", "6$"]],
  ["| $5 | 6$ | $|x|$ | $a | b$ |", 5, ["$5", "6$", "<math>|x|</math>", "$a", "b$"]],
  ["| $5 | 6$ | $a | b$ |", 3, ["$5", "6$", "<math>a | b</math>"]],
  ["| $5 | 6$ | $|\\delta|/2$ | $\\|x\\|$ |", 4, ["$5", "6$", "<math>|\\delta|/2</math>", "<math>\\|x\\|</math>"]],
  ["| $|x|$ | $P(A | B)$ |", 2, ["<math>|x|</math>", "<math>P(A | B)</math>"]],
  ["|$5|$|x|$|", 2, ["$5", "<math>|x|</math>"]],
  ["| $|x|$ |", 2, ["<math>|x|</math>"]],
  ["| $\\left|x\\right|$ | $\\|x\\|$ or a \\| b |", 2, ["<math>\\left|x\\right|</math>", "<math>\\|x\\|</math> or a | b"]],
] as const) {
  const root = render(`${row}\n${"|---".repeat(columns)}|\n${row}`);
  for (const tag of ["th", "td"]) assertEqual(root.querySelectorAll(tag).map(outline), expected, `cells of ${row}`);
}

{
  const drawn = (markdown: string): number => render(markdown).querySelectorAll("[data-math]").length;
  const many = "$x$ ".repeat(MAX_FORMULAS - 2);
  assertEqual(drawn(`${many}\n\n> $a$ **$b$ $c$** [$d$](https://a.test/)\n\n$e$`), MAX_FORMULAS, "a document has a limited number of formulas, quotes included");
  const last = render(`${many}$a$ $b$ $c$ and \\(d^2\\).`).childNodes[0]!.childNodes.at(-1)!;
  assertEqual([last.tag, last.textContent], ["#text", " $c$ and \\(d^2\\)."], "the rest stays text, as it was written");
}

for (const [row, expected] of [
  ["| $|\\delta|/2$ | $U$ reduction (%) |", ["$|\\delta|/2$", "$U$ reduction (%)"]],
  ["|$|x|$|$P(A | B)$|", ["$|x|$", "$P(A | B)$"]],
  ["| $\\|x\\|$ | \\(|\\alpha|\\) |", ["$\\|x\\|$", "\\(|\\alpha|\\)"]],
  ["| **at $|x|$** | `a | b` |", ["at $|x|$", "a | b"]],
] as const) {
  // As the header and as a row below it.
  assertEqual(cells(`${row}\n|---|---|\n${row}`), [...expected, ...expected], `pipes in a formula stay in their cell: ${row}`);
}
for (const row of ["| Price ($) | Cost ($) |", "| $5 | 6$ |", "| $a | b$ |", "|$/kg|$/lb|", "| $HOME | $PATH |", "| $5 | $6 |", "| US$ | CA$ |"]) {
  const root = render(`${row}\n|---|---|\n${row}`);
  assertEqual([root.querySelectorAll("th").length, root.querySelectorAll("td").length, root.querySelectorAll("[data-math]").length], [2, 2, 0], `dollar signs in two cells make no formula: ${row}`);
}

// --- Code --------------------------------------------------------------------

assertEqual(blocks("```x``` is code\n\nNext"), ["p 1-1 x is code", "p 3-3 Next"], "code between backticks on one line opens no fence");

assertEqual(
  blocks("1. Run:\n   ```python\n   def f():\n       return 1\n   ```\n2. Done"),
  ["ol 1-1 Run:", "Python 2-5 def f():\n    return 1", "ol 6-6 Done"],
  "a fence in a list loses the list's indent, not its own",
);
for (const terminal of [undefined, 80]) {
  const where = terminal ? "from a terminal" : "in a file";
  const LATEX = "\\[\nx^2\n\\]\n\n$$\ny^2\n$$";
  const deep = (text: string, depth: number): string => text.replace(/^(?=.)/gm, " ".repeat(depth));
  for (const [name, item, depth] of [
    ["a numbered item", "1. Write this:", 4],
    ["a bulleted item", "- Write this:", 4],
    ["an item with a long number", "10. Write this:", 7],
    ["an item of a nested list", "1. One\n   - Write this:", 8],
    ["a nested item, after its own code", "- One\n\n  ```\n  1. x\n  ```\n\n  - Write this:", 6],
  ] as const) {
    const root = render(`${item}\n\n${deep(`\`\`\`latex\n${LATEX}\n\`\`\``, depth)}\n\n${deep("\\[\nz^2\n\\]", depth)}`, terminal);
    assertEqual(root.querySelectorAll("[data-math]").map(({ dataset }) => dataset.math), ["z^2"], `code below ${name} holds no formulas, and ends, ${where}`);
    assertEqual(root.querySelectorAll("pre").filter((pre) => pre.textContent === LATEX).length, 1, `and it loses the indent of the list, ${where}`);
  }
  assertEqual(render("1. a\n\n\t```\n\t\\[\n\tx\n\t\\]\n\t```", terminal).querySelectorAll("[data-math]").length, 0, `a tab is an indent too, ${where}`);
  assertEqual(
    blocks("- a\n\n  ```md\n      ```\n  \\[ x_1 = 2 \\]\n  ```\n\nEnd", terminal),
    ["ul 1-1 a", "Markdown 3-6     ```\n\\[ x_1 = 2 \\]", "p 8-8 End"],
    `a fence deeper than the item allows does not end the code, ${where}`,
  );
}
for (const text of ["The text\n\n    ```\n    x\n    ```", "The text\n\n\t```\n\tx\n\t```", "- a\n\nThe text\n\n    ```\n    x\n    ```"]) {
  assertEqual(render(text).querySelectorAll("pre").length, 0, `without a list around it, four spaces are no fence in a file: ${text}`);
}
assertEqual(blocks("The text\n\n     ```\n     \\[\n     x\n     \\]\n     ```", 80)[1], "Text 3-7 \\[\nx\n\\]", "in a terminal they are one");
assertEqual(blocks("```\nplain\n```"), ["Text 1-3 plain"], "an unlabelled fence is named Text");
assertEqual(blocks("```zig\nx\n```"), ["zig 1-3 x"], "an unknown language keeps its name");
assertEqual(render("```mermaid\ngraph TD\n```").querySelectorAll("button").length, 0, "Mermaid brings its own frame");
assertEqual(render("```ts\nconst x = 1;\n```").querySelector(".persea-tok-kw")?.textContent, "const", "code stays highlighted");
for (const bar of render("```ts\nx\n```").querySelectorAll(".persea-md-code__bar")) {
  assertEqual(bar.dataset.reviewIgnore, "true", "review notes never quote the code bar");
}

async function testCopy(): Promise<void> {
  const copied: string[] = [];
  let accept = true;
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { clipboard: { writeText: async (text: string) => { if (!accept) throw new Error("denied"); copied.push(text); } } },
  });
  const code = "if a < b:\n    print(\"★\")";
  const root = render(`\`\`\`python\n${code}\n\`\`\`\n\n${PLOT}`);
  const [copyCode, copyPlot] = root.querySelectorAll("button");
  const status = root.querySelector(".persea-md-code__status")!;
  copyCode!.click();
  copyPlot!.click();
  await until(() => status.textContent === "Copied", "Copy reports success");
  assertEqual(copied, [code, PLOT], "Copy takes the original text, not the highlighted or padded one");
  accept = false;
  copyCode!.click();
  await until(() => status.textContent === "Copy failed", "Copy reports a refusal");
}

// --- Text from a terminal ----------------------------------------------------

/** Wraps like an agent does: at blanks, with the rest of a paragraph below its first word. */
function wrap(text: string, columns: number, hang = ""): string {
  const rows = [""];
  for (const word of text.split(" ")) {
    const row = rows.at(-1)!;
    if (row.trim() !== "" && row.length + 1 + word.length > columns) rows.push(hang + word);
    else rows[rows.length - 1] = row + (row.trim() === "" ? "" : " ") + word;
  }
  return rows.join("\n");
}

const EXPECTATION = "\\mathbb E[Y_{ij}] = a_i\\left[c_j D_{ij}+f_{ij}\\right].";
const ARROW = "g_j \\quad\\longrightarrow\\quad g_j(t_i,\\text{first},\\text{second})";
for (const depth of [0, 2, 3, 5, 8]) {
  const pad = " ".repeat(depth);
  const text = ["The model is", "", `${pad}\\[`, `${pad}${EXPECTATION}`, `${pad}\\]`, "", "It becomes", "", `${pad}\\[`, `${pad}${ARROW}`, `${pad}\\]`].join("\n");
  for (const terminal of [undefined, 80]) {
    assertEqual(
      blocks(text, terminal),
      ["p 1-1 The model is", `math 3-5 ${EXPECTATION}`, "p 7-7 It becomes", `math 9-11 ${ARROW}`],
      `formulas ${depth} columns deep, ${terminal ? "from a terminal" : "in a file"}`,
    );
  }
}
assertEqual(
  blocks(["1. The first step:", "", "     \\[ x_1 = 2 \\]", "", "2. The second:", "", "       $$", "       x_2 = 3", "       $$", "", "3. Done"].join("\n"), 80),
  ["ol 1-1 The first step:", "math 3-3 x_1 = 2", "ol 5-5 The second:", "math 7-9 x_2 = 3", "ol 11-11 Done"],
  "formulas inside a list are drawn at any depth",
);
const CODE = "    \\[ x_1 = 2 \\]\n    $$\n    x\n    $$";
assertEqual(blocks(`\`\`\`\n${CODE}\n\`\`\``, 80), [`Text 1-6 ${CODE}`], "code keeps its indentation");
for (const terminal of [undefined, 80]) {
  assertEqual(
    render("1. a\n2. b\n\n\\[\nx_1\n\\]\n\n3. c\n4. d", terminal).querySelectorAll("ol").map((list) => list.getAttribute("start")),
    [null, "3"],
    "a list goes on counting after a formula",
  );
}

const LONG_TEX = "\\mathbb E[Y_{ij}] = \\sum_{k=1}^{n} a_k \\left[ c_j D_{ij} + f_{ij} \\right] + \\frac{b_i}{1 + \\lambda_j} + \\operatorname{Var}(Z_{ij}) + \\varepsilon_{ij}";
const SENTENCE = "Here the constant \\(\\lambda_j \\ge 0\\) shrinks every estimate towards the mean of its group, and the noise \\(\\varepsilon_{ij}\\) has the same variance in all of them, so \\(\\mathbb E[Y_{ij} \\mid a_i] = a_i\\) holds.";
for (const columns of [58, 80]) {
  const text = `${wrap(SENTENCE, columns)}\n\n  \\[\n${wrap(`  ${LONG_TEX}`, columns, "  ")}\n  \\]`;
  const root = render(text, columns);
  assertEqual(root.childNodes.map((node) => node.tag), ["p", "div"], `wrapped at ${columns} columns, it is one paragraph and one formula`);
  assertEqual(root.childNodes[0]!.textContent, SENTENCE, `the paragraph reads as it was written, at ${columns} columns`);
  assertEqual(inlineMath(root), ["\\lambda_j \\ge 0", "\\varepsilon_{ij}", "\\mathbb E[Y_{ij} \\mid a_i] = a_i"], `with its formulas, at ${columns} columns`);
  assertEqual(root.childNodes[1]!.dataset.math!.replace(/\s+/g, " "), LONG_TEX, `the wrapped formula is whole, at ${columns} columns`);
  assertEqual(inlineMath(render(text)), inlineMath(root), "as in a file");
}
assertEqual(inlineMath(render("# On \\(\\alpha\\)\n\n- \\(E[n](x) \\to 0\\)\n\na | b\n---|---\n\\(\\beta\\) | 2", 80)), ["\\alpha", "E[n](x) \\to 0", "\\beta"], "headings, lists and tables hold formulas too");

for (const [text, expected] of [
  ["\\(E[n](x/2) \\to 0\\) and \\(E[n](0.5) = \\mu\\)", ["E[n](x/2) \\to 0", "E[n](0.5) = \\mu"]],
  ["find . \\( -name a \\) gives \\(\\alpha\\)", ["\\alpha"]],
  ["first \\( and then \\(\\alpha\\)", ["\\alpha"]],
  ["\\(\\begin{cases} a \\\\(b) \\end{cases}\\)", ["\\begin{cases} a \\\\(b) \\end{cases}"]],
] as const) {
  assertEqual(inlineMath(render(text, 80)), expected, `formulas in: ${text}`);
}
assertEqual(
  findFormulas("the mean \\(\\mu_i\\) and \\(\\alpha +\n\\beta\\) hold\n\n> so is\n> \\(\\nu\\) and\n> \\[\n> x_1\n> \\]\n\n| a | \\(\\pi\\) |\n|---|---|\n| 1 | \\(\\rho\\) |", 30),
  [[0, 0], [0, 1], [4, 4], [5, 7], [9, 9], [11, 11]].map(([first, last]) => ({ first, last })),
  "every formula is found on its own lines",
);
{
  // Not all of these are drawn, but none may turn its arguments into buttons.
  const links = (text: string): string[] => {
    const root = new FakeNode("article");
    root.append(renderSafeMarkdown(text, { doc: fakeDoc, onRelativeLink: () => undefined }) as unknown as FakeNode);
    return [...root.querySelectorAll("button"), ...root.querySelectorAll("a")].map((link) => link.textContent);
  };
  assertEqual(links("where \\(E[n](x)\\), \\[Var[n](x/2)\\] and $$\\mathbb{E}[n](0.5)$$ hold"), [], "math is no link");
  assertEqual(
    links("un[link](a.md) \\(see [this](b.md)\\) $$E[n](x)$$ and[then](c.md) \\( [one](https://example.test/) \\[ x[two](d.md)"),
    ["link", "this", "then", "two", "one"],
    "a link beside math, inside brackets, or after one that never closes is still a link",
  );
}

for (const text of [
  "find . \\( -name a \\)",
  "find . \\( -name '*.c' -o -name x \\) -newer y",
  "sed 's/\\(a\\)/\\1/'",
  "sed 's/\\(\\w+\\) \\(\\nb\\)/\\2/'",
  "grep '\\(\\bfoo\\b\\)' x",
  "\\[[A-Z]+\\]",
  "      \\[[A-Z]+\\]",
  "[ -f x ]",
  "echo $$",
  "\\$5",
  "It costs $5 and $x$ is \\(x^2\\).",
  "$U$ and $x+1$, or $\\alpha$",
  "echo $HOME $1 $U$",
  "the escaped \\\\(\\alpha\\)",
  "`\\(\\alpha\\)` in code",
  "\\(\\alpha is never closed",
]) {
  const root = render(text, 80);
  assertEqual(root.querySelectorAll("[data-math]").length, 0, `from a terminal, still text: ${text}`);
  assertEqual(root.textContent.trim(), text.trim().replace(/`/g, ""), `and nothing is lost: ${text}`);
}

const FRACTION = "         a + b\nf(x)  =  ─────\n           c";
const MATRIX = "    ⎡ 1  0 ⎤\nA = ⎢      ⎥\n    ⎣ 0  1 ⎦";
const ALIGNED = "a      = b + c\nd + e  = f";
const CONTINUED = "y = a\n    + b\n    + c";
for (const [name, drawn] of [["a fraction", FRACTION], ["a short fraction", "    a\nx = ─\n    b"], ["a matrix", MATRIX], ["an aligned pair", ALIGNED], ["a sum over several rows", CONTINUED]] as const) {
  const lines = drawn.split("\n").length;
  assertEqual(blocks(`So:\n\n${drawn}\n\nDone`, 80), ["p 1-1 So:", `Text 3-${lines + 2} ${drawn}`, `p ${lines + 4}-${lines + 4} Done`], `${name} keeps its rows and columns`);
}
assertEqual(blocks("x = 1\ny = 2", 80), ["p 1-2 x = 1\ny = 2"], "short rows are not run together");
assertEqual(blocks("x = 1\ny = 2"), ["p 1-2 x = 1 y = 2"], "as they are in a file");

const PROSE = "The first estimate is the mean of all values in the group, and the second one also takes the noise into account.";
assertEqual(blocks(wrap(PROSE, 58), 58), [`p 1-2 ${PROSE}`], "wrapped prose is one paragraph again");
assertEqual(blocks(`${wrap(PROSE, 72)}\n\n${"x".repeat(78)}`, 80)[0], `p 1-2 ${PROSE}`, "also when it was wrapped a little early");
assertEqual(
  blocks(`These hold:\n${wrap(`• ${PROSE}`, 58, "  ")}\n• Short\n${wrap(`- ${PROSE}`, 58, "  ")}`, 58),
  ["p 1-1 These hold:", `ul 2-4 ${PROSE}Short${PROSE}`],
  "a list right below a sentence: `•` starts an item, and wrapped items are whole",
);
assertEqual(render(`• a\n• b`, 80).querySelectorAll("li").length, 2, "two bullets are two items");
assertEqual(render(`• a\n• b`).querySelectorAll("li").length, 0, "but only in text from a terminal");
assertEqual(
  blocks(`- one\n    - ${wrap(PROSE, 50, "      ")}\n2. two`, 58),
  [`ul 1-1 one${PROSE}`, "ol 5-5 two"],
  "a nested list is a list, however deep",
);

// --- Formulas ----------------------------------------------------------------

type Reply = { id: number; markup?: string; error?: string };
type Job = { id: number; tex: string; inline?: boolean };
const workerScope = globalThis as unknown as { postMessage: (reply: Reply) => void; onmessage: (event: { data: Job }) => void };
const replies: Reply[] = [];

/** Runs the code that ships in math-worker.js. */
function askWorker(job: Job): Reply {
  replies.length = 0;
  workerScope.onmessage({ data: job });
  return replies[0]!;
}

function draw(tex: string): FakeNode | undefined {
  const { markup } = askWorker({ id: 1, tex });
  return markup === undefined ? undefined : buildMathElement(markup, fakeDoc) as unknown as FakeNode | undefined;
}

function testFormulas(): void {
  for (const tex of INLINE_TEX) {
    const { markup, error } = askWorker({ id: 1, tex, inline: true });
    assertEqual([error, markup !== undefined && buildMathElement(markup, fakeDoc) !== undefined], [undefined, true], `drawn in a sentence: ${tex}`);
  }
  for (const [tex, text] of [
    ["\\mathbb E[X_{isr}]", "𝔼[Xisr]"],
    ["\\frac{\\binom{N-x}{m}}{\\binom Nm}", "(N−xm)(Nm)"],
    ["\\vec{x} + \\hat\\theta", "x→+θˆ"],
    ["\\overline{X} - \\underline{ab}", "X−ab"],
    ["f'(x) = \\sum_{i=1}^{n} x_i^2", "f′(x)=∑i=1nxi2"],
    ["a \\equiv b \\pmod p", "a≡b(modp)"],
    ["\\boxed{x} \\tag{1}", "x(1)"],
    ["\\left[\\begin{array}{c|c} a & b \\\\ \\hline c & d \\end{array}\\right]", "[abcd]"],
    ["50\\% \\text{ of }x", "50% of x"],
    ["\\mathop{\\mathbb{E}}_{x\\sim p}[f(x)]", "𝔼x∼p[f(x)]"],
    ["\\mathop{\\mathrm{argmin}}_x f", "argminxf"],
    ["\\begin{align} a &= b \\\\ c &= d \\end{align}", "a=bc=d"],
  ] as const) {
    const math = draw(tex);
    assertEqual(math?.textContent.replace(/[\u2061\u00a0 ]/g, ""), text.replace(/ /g, ""), `drawn: ${tex}`);
    for (const node of [math!, ...math!.all()]) {
      if (node.tag === "#text") continue;
      assertEqual([node.namespaceURI, node.attrs.has("style"), node.attrs.has("id")], [MATHML_NS, false, false], `${tex}: <${node.tag}>`);
    }
  }
  const rows = (tex: string): number | undefined => draw(tex)?.querySelectorAll("mtr").length;
  assertEqual(rows("x = 1 \\\\ y = 2"), 2, "a bare line break still separates two lines");
  assertEqual(rows("\\begin{aligned} a &= b \\\\ c \\end{aligned}"), 2, "a row with fewer cells is drawn");
  assertEqual(draw("a = b\n\n+ c")?.textContent, "a=b+c", "blank lines are only air");
  assertEqual(
    draw("\\vec{x} + \\hat{x}")!.querySelectorAll("mover").map(({ childNodes: [, accent] }) => [accent!.attrs.get("lspace"), accent!.attrs.get("rspace")]),
    [["0em", "0em"], ["0em", "0em"]],
    "an accent brings no operator spacing",
  );

  // Drawing part of these, or drawing them wrong, would misquote the author.
  for (const tex of [
    "\\pmb{x} + y",
    "\\href{javascript:alert(1)}{x}",
    "\\url{https://example.test}",
    "\\includegraphics{https://example.test/x.png}",
    "\\class{persea-md-code}{x}",
    "\\style{position:fixed}{x}",
    "\\cancel{x}",
    "\\color{red} x",
    "5% of x",
    "\\def\\a{x}\\a",
    "\\newcommand{\\a}{x}\\a",
    "\\notacommand",
    "\\frac{a}",
    // Too long, too many macros, too much markup.
    `${"x+".repeat(4_100)}x`,
    "\\implies ".repeat(600),
    `\\begin{matrix}${"&".repeat(4_000)}\\end{matrix}`,
  ]) {
    assertEqual(draw(tex) === undefined, true, `kept as source: ${tex.slice(0, 40)}`);
  }
}

/** The worker is same-origin code, but its output is still not trusted. */
function testAdapter(): void {
  const math = (inner: string): string => `<math>${inner}</math>`;
  const build = (markup: string, nodes?: number): FakeNode | undefined =>
    buildMathElement(markup, fakeDoc, nodes === undefined ? undefined : { nodes }) as unknown as FakeNode | undefined;

  assertEqual(build(math('<mi id="app" class="tml-prime">x</mi>'))?.childNodes[0]!.attrs.size, 1, "a plain formula is drawn, without its id");
  for (const markup of [
    "",
    "x",
    "<p>x</p>",
    "<mi>x</mi>",
    `${math("<mi>x</mi>")}<script>alert(1)</script>`,
    math("<mi>x</mi>") + math("<mi>y</mi>"),
    math("<script>alert(1)</script>"),
    math("<mtext><img src=x onerror=alert(1)></mtext>"),
    math("<mi onclick=alert(1)>x</mi>"),
    math('<mrow href="javascript:alert(1)"><mi>x</mi></mrow>'),
    math('<mi xlink:href="javascript:alert(1)">x</mi>'),
    math('<annotation-xml encoding="text/html"><p>x</p></annotation-xml>'),
    math("<maction><mi>x</mi></maction>"),
    math("<semantics><mi>x</mi></semantics>"),
    math("<mtext><mrow><mi>x</mi></mrow></mtext>"),
    math('<mi style="background:url(//example.test)">x</mi>'),
    math('<mi class="persea-md-code__copy">x</mi>'),
    math('<mspace width="9999em"></mspace>'),
    math("<mrow>text</mrow>"),
    math("<mi>x</mi><!-- y -->"),
    math("<mi>x</mi><mo></mo><mi>y</mi>"),
    math(`${"<mrow>".repeat(70)}<mi>x</mi>${"</mrow>".repeat(70)}`),
    "<svg><mi>x</mi></svg>",
  ]) {
    assertEqual(build(markup) === undefined, true, `refused: ${markup.slice(0, 60)}`);
  }
  assertEqual(build(math("<mi>x</mi>".repeat(8)), 9) !== undefined, true, "within the node budget");
  assertEqual(build(math("<mi>x</mi>".repeat(9)), 9) === undefined, true, "over the node budget");

  const page = "https://terminal.example/file?path=a";
  assertEqual(resolveMathWorkerURL("/math-worker.js?v=1", page), "/math-worker.js?v=1", "the versioned worker");
  for (const hint of ["https://evil.example/math-worker.js", "/syntax-worker.js", "", null]) {
    assertEqual(resolveMathWorkerURL(hint, page) === undefined, true, `not the math worker: ${hint}`);
  }
}

// --- Worker client -----------------------------------------------------------

async function until(condition: () => boolean, what: string): Promise<void> {
  for (const end = Date.now() + 3_000; !condition();) {
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}

class FakeWorker {
  onmessage: ((event: { data: Reply }) => void) | null = null;
  onerror: (() => void) | null = null;
  terminated = false;
  readonly jobs: string[] = [];
  private readonly held: Job[] = [];

  constructor(private readonly behaviour: Readonly<{ boots?: boolean; answers?: (tex: string) => boolean }>) {
    if (behaviour.boots !== false) setTimeout(() => this.onmessage?.({ data: { id: 0 } }), 0);
  }
  postMessage(job: Job): void {
    this.jobs.push(job.tex);
    if (this.behaviour.answers?.(job.tex) === false) this.held.push(job);
    else setTimeout(() => this.onmessage?.({ data: askWorker(job) }), 0);
  }
  answerHeld(): void {
    for (const job of this.held.splice(0)) this.onmessage?.({ data: askWorker(job) });
  }
  terminate(): void { this.terminated = true; }
}

type Behaviour = ConstructorParameters<typeof FakeWorker>[0];

function makeClient(behaviour: Behaviour = {}, limits: Readonly<{ idleShutdownMs?: number; bootTimeoutMs?: number; jobTimeoutMs?: number }> = {}) {
  const workers: FakeWorker[] = [];
  const client = new MathPreviewClient({} as Window, {
    bootTimeoutMs: 40,
    jobTimeoutMs: 40,
    ...limits,
    workerFactory: () => {
      workers.push(new FakeWorker(behaviour));
      return workers.at(-1) as unknown as Worker;
    },
  });
  /** Resolves with each formula's state once the render has settled. */
  const enhance = async (root: FakeNode, signal?: AbortSignal): Promise<{ states: (string | undefined)[]; calls: number }> => {
    let calls = 0;
    const found = root.querySelectorAll("[data-math]");
    client.enhanceContainer(root as unknown as HTMLElement, { onEnhanced: () => { calls += 1; }, ...(signal ? { signal } : {}) });
    await until(() => found.every((block) => block.dataset.mathState), "every formula settles");
    return { states: found.map((block) => block.dataset.mathState), calls };
  };
  return { client, workers, enhance };
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 60));

async function testClient(): Promise<void> {
  {
    const { client, workers, enhance } = makeClient();
    await enhance(render("No math, only `$$` and \\(x\\).\n\n```mermaid\ngraph TD\n```"));
    assertEqual(workers.length, 0, "a page without display math never starts the worker");

    const root = render("\\[ x^2 \\]\n\n\\[ \\pmb{y} = 1 \\]\n\n\\[ x^2 \\]");
    const sources = root.querySelectorAll(".persea-md-math__source");
    const texts = sources.map((source) => source.childNodes[0]!.childNodes[0]!);
    const { states, calls } = await enhance(root);
    assertEqual(states, ["rendered", "source", "rendered"], "what cannot be drawn stays source");
    assertEqual(workers[0]!.jobs, ["x^2", "\\pmb{y} = 1"], "a repeated formula is worked out once");
    assertEqual(calls, 1, "the page is told once, after all formulas");
    assertEqual(root.querySelectorAll("[hidden]").length, 0, "the style sheet hides the source of a drawn formula, by its state");
    // Review notes hold ranges on these text nodes and count on their lines.
    assertEqual(root.querySelectorAll(".persea-md-math__source").map((s, i) => s.childNodes[0]!.childNodes[0] === texts[i]), [true, true, true], "the source text nodes survive");
    assertEqual(root.childNodes.map((block) => block.dataset.srcLineStart), ["1", "3", "5"], "source lines survive");
    assertEqual(root.childNodes.map((block) => block.dataset.reviewAtomic), ["true", undefined, "true"], "a drawn formula is quoted whole");
    for (const stage of root.querySelectorAll(".persea-md-math__stage")) {
      assertEqual(stage.dataset.reviewIgnore, "true", "the drawing itself is not document text");
    }
    client.dispose();
    assertEqual(workers.map((worker) => worker.terminated), [true], "dispose stops the worker");
    client.enhanceContainer(render("\\[ x^2 \\]") as unknown as HTMLElement);
    await settle();
    assertEqual(workers.length, 1, "a disposed client starts nothing");
  }
  {
    const { workers, enhance } = makeClient();
    const { states } = await enhance(render(Array.from({ length: 514 }, (_, i) => `\\[ x_{${i}} \\]`).join("\n\n")));
    assertEqual([states.filter((s) => s === "rendered").length, workers[0]!.jobs.length], [512, 512], "one render draws at most 512 formulas");
  }
  {
    const { workers, enhance } = makeClient();
    const { states } = await enhance(render("\\[ x_1 \\]\n\n".repeat(MAX_FORMULAS + 6)));
    assertEqual([states.indexOf("source"), states.length, workers[0]!.jobs.length], [MAX_FORMULAS, MAX_FORMULAS + 6, 1], "nor more than the limit when they are all the same");
  }
  {
    // A long answer: the cap on nodes must not cut in before the one on formulas.
    const { enhance } = makeClient({}, { jobTimeoutMs: 5_000 });
    const { states } = await enhance(render(Array.from({ length: 512 }, (_, i) => `\\[\nx_{${i}} = ${LONG_TEX}\n\\]`).join("\n\n")));
    assertEqual(states.filter((s) => s !== "rendered").length, 0, "512 formulas that each fill a line are all drawn");
  }
  {
    const { workers, enhance } = makeClient();
    const root = render("With \\(\\sum_i x_i\\) and \\(\\notacommand + \\alpha\\):\n\n\\[ \\sum_i x_i \\]", 80);
    assertEqual((await enhance(root)).states, ["rendered", "source", "rendered"], "a formula in a sentence is drawn as well");
    assertEqual(workers[0]!.jobs.filter((tex) => tex === "\\sum_i x_i").length, 2, "and differs from the same one on its own line");
    const [small, , large] = root.querySelectorAll("[data-math]");
    assertEqual([small!, large!].map((node) => [node.tag, node.querySelector(".persea-md-math__stage")!.tag, node.querySelector("math")!.getAttribute("display"), node.querySelectorAll("munder").length]), [
      ["span", "span", null, 0],
      ["div", "div", "block", 1],
    ], "it stays in its line, with its limits beside the sum");
    assertEqual(root.childNodes[0]!.querySelectorAll(".persea-md-math__source").map((node) => [node.parent!.dataset.mathState, node.textContent]), [["rendered", "\\(\\sum_i x_i\\)"], ["source", "\\(\\notacommand + \\alpha\\)"]], "one that cannot be drawn stays as it was written");
  }
  {
    const { workers, enhance } = makeClient({ answers: (tex) => !tex.startsWith("s") });
    const { states } = await enhance(render("\\[ s^1 \\]\n\n\\[ x^1 \\]\n\n\\[ s^2 \\]\n\n\\[ x^2 \\]"));
    assertEqual(states, ["source", "rendered", "source", "source"], "a formula that hangs costs only itself; a second one ends the render");
    assertEqual(workers.map((worker) => worker.terminated), [true, true], "a hung worker is replaced");
    const again = await enhance(render("\\[ x^3 \\]"));
    assertEqual(again.states, ["rendered"], "the next render starts afresh");
  }
  {
    const { workers, enhance } = makeClient({ boots: false });
    const { states, calls } = await enhance(render("\\[ x^2 \\]\n\n\\[ y^2 \\]"));
    assertEqual([states, calls, workers.map((w) => w.terminated)], [["source", "source"], 0, [true]], "a worker that never loads leaves the source");
  }
  {
    const { workers, enhance } = makeClient({ boots: false }, { bootTimeoutMs: 60_000 });
    const pending = enhance(render("\\[ x^2 \\]"));
    await until(() => workers.length === 1, "the worker starts");
    workers[0]!.onerror!();
    assertEqual((await pending).states, ["source"], "a worker that fails to load leaves the source at once");
  }
  for (const cancel of ["cleanup", "abort", "newer render"] as const) {
    const { client, workers } = makeClient({ answers: () => false });
    const root = render("\\[ x^2 \\]");
    const abort = new AbortController();
    let calls = 0;
    client.enhanceContainer(root as unknown as HTMLElement, { signal: abort.signal, onEnhanced: () => { calls += 1; } });
    await until(() => workers[0]?.jobs.length === 1, "the formula is on its way");
    if (cancel === "cleanup") client.cleanupContainer(root as unknown as HTMLElement);
    else if (cancel === "abort") abort.abort();
    else {
      root.childNodes = [];
      client.enhanceContainer(root as unknown as HTMLElement);
    }
    workers[0]!.answerHeld();
    await settle();
    assertEqual([calls, root.querySelectorAll("math").length], [0, 0], `${cancel} drops an answer that comes too late`);
    client.dispose();
  }
  for (const cancel of ["cleanup", "abort"] as const) {
    // One reader's formula never comes back, and the limits are far beyond this test's patience.
    const { client, workers, enhance } = makeClient({ answers: (tex) => tex !== "s^1" }, { jobTimeoutMs: 60_000 });
    const start = (root: FakeNode): (() => void) => {
      const abort = new AbortController();
      client.enhanceContainer(root as unknown as HTMLElement, { signal: abort.signal });
      return () => (cancel === "abort" ? abort.abort() : client.cleanupContainer(root as unknown as HTMLElement));
    };
    const stopFirst = start(render("\\[ s^1 \\]\n\n\\[ x^1 \\]"));
    const stopSecond = start(render("\\[ x^2 \\]"));
    const other = enhance(render("\\[ x^3 \\]\n\n\\[ x^4 \\]"));
    await until(() => workers[0]?.jobs.length === 1, "the slow formula is on its way");
    stopSecond();
    stopFirst();
    assertEqual((await other).states, ["rendered", "rendered"], `${cancel}: another reader need not wait for a cancelled render`);
    assertEqual(workers.map((worker) => [worker.jobs, worker.terminated]), [[["s^1"], true], [["x^3", "x^4"], false]], `${cancel}: cancelled formulas are not worked out`);
    client.dispose();
  }
  {
    const { client, workers, enhance } = makeClient({ answers: (tex) => tex !== "s^1" }, { jobTimeoutMs: 100 });
    const abort = new AbortController();
    client.enhanceContainer(render("\\[ s^1 \\]\n\n\\[ x^1 \\]") as unknown as HTMLElement, { signal: abort.signal });
    const other = enhance(render("\\[ x^2 \\]"));
    await until(() => workers[0]?.jobs.length === 1, "the formula is on its way");
    abort.abort();
    workers[0]!.answerHeld();
    assertEqual((await other).states, ["rendered"], "a cancelled formula that is done in time");
    // Longer than any time limit that could still be running.
    for (let i = 0; i < 3; i += 1) await settle();
    assertEqual(workers.map((worker) => [worker.jobs, worker.terminated]), [[["s^1", "x^2"], false]], "leaves its worker to the next reader");
    client.dispose();
  }
  {
    const { client, workers, enhance } = makeClient({ boots: false }, { bootTimeoutMs: 60_000 });
    const abort = new AbortController();
    client.enhanceContainer(render("\\[ x^1 \\]") as unknown as HTMLElement, { signal: abort.signal });
    const other = enhance(render("\\[ x^2 \\]"));
    await until(() => workers.length === 1, "the worker starts");
    abort.abort();
    await settle();
    workers[0]!.onmessage!({ data: { id: 0 } });
    assertEqual((await other).states, ["rendered"], "a worker still loading for a cancelled render");
    assertEqual(workers.map((worker) => [worker.jobs, worker.terminated]), [[["x^2"], false]], "serves the next one");
    client.dispose();
  }
  {
    const { client, workers, enhance } = makeClient({ boots: false });
    const abort = new AbortController();
    client.enhanceContainer(render("\\[ x^1 \\]") as unknown as HTMLElement, { signal: abort.signal });
    const other = enhance(render("\\[ x^2 \\]"));
    await until(() => workers.length === 1, "the worker starts");
    abort.abort();
    assertEqual([(await other).states, workers.length], [["source"], 1], "a load that fails is waited for once, not once per render");
  }
  {
    const { workers, enhance } = makeClient({}, { idleShutdownMs: 20 });
    await enhance(render("\\[ x^2 \\]"));
    assertEqual(workers[0]!.terminated, false, "the worker stays warm for a moment");
    await until(() => workers[0]!.terminated, "an idle worker stops");
    assertEqual((await enhance(render("\\[ x^2 \\]"))).states, ["rendered"], "and comes back when needed");
    assertEqual(workers.length, 2, "as a new worker");
  }
  {
    const win = {} as Window;
    const files = acquireMathPreviewClient(win);
    const notes = acquireMathPreviewClient(win);
    assertEqual(files.client === notes.client, true, "Files and Notes share one client");
    files.release();
    files.release();
    assertEqual(acquireMathPreviewClient(win).client === notes.client, true, "releasing one keeps the other's");
  }
}

async function main(): Promise<void> {
  workerScope.postMessage = (reply) => { replies.push(reply); };
  await import("../src/math_worker");
  assertEqual(replies, [{ id: 0 }], "the worker says when it is ready");
  await testCopy();
  testFormulas();
  testAdapter();
  await testClient();
  console.log("MARKDOWN_MATH_UNIT_PASS");
  // The clients' idle timers would keep Node waiting for a minute.
  process.exit(0);
}

void main();
