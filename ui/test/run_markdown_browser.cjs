"use strict";

// Rich Markdown in both readers (Files on the strict /file page, Notes in a
// workspace drawer), in Chromium and WebKit: native MathML with real layout,
// the LaTeX fallback, aligned drawings, tables and Copy; review comments on a
// formula; phone widths; long documents that do not freeze the page; no CSP
// violation, inline style or console message, and no math-worker request for a
// document without formulas.

const assert = require("node:assert/strict");
const path = require("node:path");
const playwright = require(process.env.PERSEA_PLAYWRIGHT_MODULE || "playwright");
const { startWorkspaceFixture } = require("./workspace_fixture.cjs");

const UI = path.resolve(__dirname, "..");
const ENGINE = process.env.PERSEA_MARKDOWN_ENGINE || "chromium";

const FORMULA = "\\[\n\\mathbb E[X_{isr}] = \\frac{\\binom{N-x}{m}}{\\binom Nm} + \\overline{abc} + \\hat{x}\n\\]";
const WIDE_FORMULA = `$$\nS_1 = ${Array.from({ length: 24 }, (_, i) => `x_{${i}}`).join(" + ")}\n$$`;
const REFUSED = "\\[ \\pmb{x} + y = 1 \\]";
// Persea Mono has no ①, and the font that does draws it wider than one cell.
const DRAWING = "┌─────────┐\n│ ★ ① ↑ ▼ │──▶ next\n├─────────┤\n│ a -> b  │\n└─────────┘";
const CODE = "def f(x):\n    return x != 1  # ★ keep";
const FILLER = Array.from({ length: 30 }, (_, i) => `Filler paragraph ${i + 1}.`).join("\n\n");
const RICH = [
  "# Estimator",
  "The mean before the formula:",
  FORMULA,
  "The words after it.",
  WIDE_FORMULA,
  REFUSED,
  `The flow is:\n${DRAWING}`,
  `Results:\n| pipe | n |\n|---|---|\n| \`a | b\` | 1 |`,
  `\`\`\`python\n${CODE}\n\`\`\``,
  FILLER,
].join("\n\n");
const PLAIN = "# Plain\n\nIt costs $5 to $10, and `$$` is a shell's pid. Set $HOME/$PATH, not \\$x\\$ or `$x$`.\n\n| Price ($) | Cost ($) |\n|---|---|\n| $5 | 6$ |\n\n```sh\necho $$\n```";

/** Formulas inside sentences, by the element that holds each. */
const LONG_INLINE = "f_k=\\min_j(a_j+\\mathbf{1}_{j=k})/(a_k+1)+p_k\\mathbb E[f_k]+\\Delta u_{j,1}\\Delta u_{j,2}/v_j+\\sum_{r=1}^m c_r x_r";
const SENTENCE = "The rate $R^2$ of $y_{ij}=a_i+b_j$ costs $5 to $10.";
const INLINE = [
  "# Effect of $\\theta$",
  SENTENCE,
  "**Step 3 at $\\alpha=.75$ passed**, *see $U$*, [Model at $\\theta=0$](results.csv) and [the $w^*$](https://example.test/a).",
  "| Group A \u00b7 $U$ reduction (%) | $|\\delta|/2$ |\n|---|---|\n| $1-\\binom{n-k}{m}/\\binom{n}{m}$ | 5 |",
  "- An item with \\(x^2\\) and `$x$`",
  `Then $${LONG_INLINE}$ holds.`,
].join("\n\n");

/** A formula three times as wide as a phone, where the element around it could grow with it. */
const WIDE_INLINE = [LONG_INLINE, LONG_INLINE, LONG_INLINE].join("=");
const WIDE_LINKS = [
  `See [the file for $${WIDE_INLINE}$](a.md) here.`,
  `See [the page for $${WIDE_INLINE}$](https://example.test/a) here.`,
  `See **the words for $${WIDE_INLINE}$** here.`,
].join("\n\n");

const LONG = 128 * 1024;
/** 32,768 formulas, of which only this many are drawn. */
const DENSE = `# Dense\n\n${"$x$ ".repeat(LONG / 4)}`;
const DENSE_DRAWN = 1_024;
/** It froze the page for one to two seconds in Chromium, and for more than 40 in WebKit. */
const DENSE_STALL_LIMIT_MS = 1_000;
const LONG_DOCS = {
  // A regular expression that looks for links takes seconds on this line.
  "brackets.md": `# Brackets\n\n${"[".repeat(LONG)}`,
  "long.md": "## Notes\n\nWords with a [link](https://example.test/a), some `code` and *emphasis*, then more of them until the line\nwraps, and then some more words after that.\n\n".repeat(LONG / 160),
};
/** Several times what a workstation needs, because CI machines are slower. */
const RENDER_LIMIT_MS = { "brackets.md": 100, "long.md": 300 };

async function launch() {
  return playwright[ENGINE].launch({
    headless: true,
    ...(ENGINE === "chromium" ? { executablePath: require("./browser_path.cjs")(), args: ["--no-sandbox"] } : {}),
  });
}

function mockFile(name, content) {
  return {
    stat: {
      root_label: "repo", root_path: "/srv/repo", path: `/srv/repo/${name}`, rel_path: name, name, kind: "file",
      size: Buffer.byteLength(content), mod_time: 1_700_000_000, sniffed_mime: "text/plain; charset=utf-8", is_binary: false,
    },
    content,
  };
}

/** A page that records everything a clean document must not cause. */
async function openPage(browser, viewport, mobile = false) {
  const context = await browser.newContext({
    viewport, ignoreHTTPSErrors: true,
    ...(mobile ? { hasTouch: true, isMobile: ENGINE === "chromium" } : {}),
  });
  await context.addInitScript(() => {
    window.__csp = [];
    document.addEventListener("securitypolicyviolation", (e) => window.__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
    window.__copied = [];
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text) => { window.__copied.push(text); } } });
  });
  context.setDefaultTimeout(10_000);
  const page = await context.newPage();
  const problems = [];
  page.on("pageerror", (e) => problems.push(`pageerror ${e}`));
  page.on("console", (m) => { if (["error", "warning"].includes(m.type())) problems.push(`${m.type()} ${m.text()}`); });
  const finish = async (label) => {
    assert.deepEqual([...problems, ...await page.evaluate(() => window.__csp)], [], `${ENGINE} ${label}: console and CSP stay clean`);
    await context.close();
  };
  return { page, finish };
}

const fileURL = (name) => `/file?realm=local&path=${encodeURIComponent(`/srv/repo/${name}`)}`;

async function waitForFormulas(page, reader) {
  await page.waitForFunction((selector) => {
    const found = [...document.querySelectorAll(`${selector} [data-math]`)];
    return found.length > 0 && found.every((block) => block.dataset.mathState);
  }, reader, { timeout: 15_000 });
}

/** What both readers must show for INLINE. `isNarrow` if the long formula is wider than the text. */
async function assertInlineDocument(page, reader, label, { hasFileLinks, isNarrow }) {
  await waitForFormulas(page, reader);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForFunction(([selector, expected]) =>
    [...document.querySelectorAll(`${selector} [data-math-inline]`)].at(-1).hasAttribute("data-math-wide") === expected, [reader, isNarrow]);
  const seen = await page.evaluate((selector) => {
    const root = document.querySelector(selector);
    const formulas = [...root.querySelectorAll("[data-math]")];
    const sentence = root.querySelector("p");
    const square = sentence.querySelector("math msup");
    const long = formulas.at(-1).querySelector(".persea-md-math__stage");
    return {
      states: [...new Set(formulas.map((el) => el.dataset.mathState))],
      holders: formulas.map((el) => el.parentElement.tagName),
      sourceShown: formulas.some((el) => el.querySelector(".persea-md-math__source").getClientRects().length > 0),
      isMath: formulas.every((el) => {
        const math = el.querySelector("math");
        return math.namespaceURI === "http://www.w3.org/1998/Math/MathML" && math.getBoundingClientRect().width > 3;
      }),
      tableCells: [...root.querySelectorAll("tr")].map((row) => row.children.length),
      code: root.querySelector("li > code").textContent,
      prices: sentence.lastChild.textContent,
      isOneLine: sentence.getBoundingClientRect().height < 2 * parseFloat(getComputedStyle(sentence).lineHeight),
      isRaised: square.children[1].getBoundingClientRect().top < square.children[0].getBoundingClientRect().top,
      longFits: long.getBoundingClientRect().right <= root.getBoundingClientRect().right + 1,
      inlineStyles: root.querySelectorAll("[style]").length,
    };
  }, reader);
  assert.deepEqual(seen, {
    states: ["rendered"],
    // A note has no files to link to, so there the label stays in its paragraph.
    holders: ["H1", "P", "P", "STRONG", "EM", hasFileLinks ? "BUTTON" : "P", "A", "TH", "TH", "TD", "LI", "P"],
    sourceShown: false,
    isMath: true,
    tableCells: [2, 2],
    code: "$x$",
    prices: " costs $5 to $10.",
    isOneLine: !isNarrow || seen.isOneLine,
    isRaised: true,
    longFits: true,
    inlineStyles: 0,
  }, `${label}: formulas in sentences`);
}

/** What both readers must show for RICH, measured from the layout. */
async function assertRichDocument(page, reader, label) {
  await waitForFormulas(page, reader);
  await page.evaluate(() => document.fonts.ready);
  const seen = await page.evaluate((selector) => {
    const root = document.querySelector(selector);
    const box = (el) => { const { left, right, top, bottom, width, height } = el.getBoundingClientRect(); return { left, right, top, bottom, width, height }; };
    const [formula, wide] = root.querySelectorAll('[data-math-state="rendered"]');
    const [fraction] = formula.querySelectorAll("mfrac");
    const stage = wide.querySelector(".persea-md-math__stage");
    const card = [...root.querySelectorAll(".persea-md-code")].find((el) => el.querySelector(".persea-md-code__label").textContent === "Diagram");
    // The right edge of each row of the box, read from the characters themselves.
    const code = card.querySelector("code");
    const edges = [];
    const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      for (const match of node.data.matchAll(/[┐┤┘]|│(?=\n|──)/g)) {
        const range = document.createRange();
        range.setStart(node, match.index);
        range.setEnd(node, match.index + 1);
        edges.push(range.getBoundingClientRect().left);
      }
    }
    const symbols = stage.querySelectorAll("mn");
    const first = box(stage.querySelector("mi")).left;
    stage.scrollLeft = 1e6;
    const last = box(symbols[symbols.length - 1]).right;
    stage.scrollLeft = 0;
    // Only its own frame may scroll sideways, not the document or the page.
    const spilling = [stage.parentElement, root, document.documentElement].filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.className || el.tagName);
    return {
      states: [...root.querySelectorAll("[data-math]")].map((el) => el.dataset.mathState),
      namespace: formula.querySelector("math").namespaceURI,
      color: getComputedStyle(formula.querySelector("math")).color === getComputedStyle(root).color,
      numerator: box(fraction.children[0]),
      denominator: box(fraction.children[1]),
      overline: parseFloat(getComputedStyle(formula.querySelector(".persea-math-overline")).borderTopWidth),
      sourceShown: [...root.querySelectorAll(".persea-md-math__source")].map((el) => el.getClientRects().length > 0),
      refused: root.querySelector('[data-math-state="source"]').textContent,
      stage: { ...box(stage), scrolls: stage.scrollWidth > stage.clientWidth, first, last },
      spilling,
      edges,
      cells: [...root.querySelectorAll("td")].map((el) => el.textContent),
      inlineStyles: root.querySelectorAll("[style]").length,
      font: [...root.querySelectorAll("pre code, p code")].map((el) => getComputedStyle(el).fontFamily.split(",")[0].replace(/"/g, "")),
      fontLoaded: document.fonts.check('13px "Persea Mono"'),
    };
  }, reader);
  assert.deepEqual(seen.states, ["rendered", "rendered", "source"], `${label}: formulas are drawn, \\pmb stays source`);
  assert.equal(seen.namespace, "http://www.w3.org/1998/Math/MathML", label);
  assert.ok(seen.color, `${label}: a formula takes the text colour of its reader`);
  assert.ok(seen.numerator.bottom <= seen.denominator.top + 1 && seen.numerator.height > 8, `${label}: fractions are stacked, ${JSON.stringify([seen.numerator, seen.denominator])}`);
  assert.ok(seen.overline > 0, `${label}: the overline is visible`);
  assert.deepEqual(seen.sourceShown, [false, false, true], `${label}: source shows only for the refused formula`);
  assert.equal(seen.refused, REFUSED, `${label}: the refused formula reads as written`);
  assert.ok(seen.stage.first >= seen.stage.left - 1, `${label}: a wide formula can be read from its first symbol`);
  assert.ok(seen.stage.last <= seen.stage.right + 1, `${label}: and scrolled to its last`);
  assert.deepEqual(seen.spilling, [], `${label}: the page itself never scrolls sideways`);
  assert.deepEqual([[...new Set(seen.font)], seen.fontLoaded], [["Persea Mono"], true], `${label}: code and drawings use the bundled font`);
  assert.equal(seen.edges.length, 5, `${label}: every row of the box has a right edge`);
  assert.ok(Math.max(...seen.edges) - Math.min(...seen.edges) < 0.75, `${label}: the right edge is straight, ${seen.edges.map((x) => x.toFixed(1))}`);
  assert.deepEqual(seen.cells, ["a | b", "1"], `${label}: a table right after text keeps the pipe inside code`);
  assert.equal(seen.inlineStyles, 0, `${label}: no inline styles`);
  return seen;
}

async function assertCopy(page, reader, label) {
  const requests = [];
  const record = (request) => { if (request.method() !== "GET") requests.push(request.url()); };
  page.on("request", record);
  for (const [name, text] of [["Python", CODE], ["Diagram", DRAWING]]) {
    const card = page.locator(`${reader} .persea-md-code`).filter({ has: page.locator(".persea-md-code__label", { hasText: new RegExp(`^${name}$`) }) });
    await card.locator(".persea-md-code__copy").click();
    await card.locator(".persea-md-code__status", { hasText: "Copied" }).waitFor();
    assert.equal(await page.evaluate(() => window.__copied.at(-1)), text, `${label}: Copy ${name} takes the original text`);
  }
  page.off("request", record);
  assert.deepEqual(requests, [], `${label}: copied text stays on the device`);
}

async function main() {
  const fixture = await startWorkspaceFixture(UI, { tls: true, sessions: ["ws01"] });
  const browser = await launch();
  const api = await playwright.request.newContext({ baseURL: fixture.origin, ignoreHTTPSErrors: true });
  const control = async (data) => (await api.post("/__fixture/control", { data })).json();
  const workerRequests = async () => (await (await api.get("/__fixture/control")).json()).requestsByPath["/math-worker.js"] || 0;
  const threads = async (name = "rich.md") => (await (await api.get(`/api/files/reviews?realm=local&path=${encodeURIComponent(`/srv/repo/${name}`)}`)).json()).document.threads;
  const reader = ".persea-fb__markdown";
  const reset = () => control({
    reset: true,
    clearNotes: true,
    clearReviews: true,
    sessions: ["ws01"],
    fileBrowserRealms: ["local"],
    reviewRealms: ["local"],
    noteRealms: ["local"],
    fileBrowserData: {
      local: {
        roots: [{ label: "repo", path: "/srv/repo" }],
        entries: Object.fromEntries(Object.entries({ "rich.md": RICH, "plain.md": PLAIN, "inline.md": INLINE, "links.md": WIDE_LINKS, "dense.md": DENSE, ...LONG_DOCS })
          .map(([name, content]) => [`/srv/repo/${name}`, mockFile(name, content)])),
      },
    },
  });

  try {
    // 1. Files, desktop: nothing is fetched until a document has a formula.
    await reset();
    {
      const { page, finish } = await openPage(browser, { width: 1280, height: 840 });
      await page.goto(fixture.origin + fileURL("plain.md"));
      await page.locator(`${reader} .persea-md-code`).waitFor();
      await page.waitForTimeout(150);
      assert.equal(await page.locator(`${reader} p`).first().textContent(), "It costs $5 to $10, and $$ is a shell's pid. Set $HOME/$PATH, not $x$ or $x$.", `${ENGINE}: prices and variables keep their dollar signs`);
      assert.deepEqual(await page.locator(`${reader} :is(th, td)`).allTextContents(), ["Price ($)", "Cost ($)", "$5", "6$"], `${ENGINE}: and their table cells`);
      assert.equal(await workerRequests(), 0, `${ENGINE}: a document without formulas never fetches the math worker`);

      await page.goto(fixture.origin + fileURL("rich.md"));
      await assertRichDocument(page, reader, `${ENGINE} Files`);
      assert.equal(await workerRequests(), 1, `${ENGINE}: one worker serves all formulas`);
      // WebKit paints a transform on an accent only once the page is laid out again.
      const accentHeight = () => page.locator(`${reader} math mover`).last().evaluate(({ children: [base, accent] }) =>
        accent.getBoundingClientRect().top - base.getBoundingClientRect().top);
      const first = await accentHeight();
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.waitForTimeout(100);
      assert.ok(Math.abs(await accentHeight() - first) < 0.5, `${ENGINE}: accents are in place from the start (${first}, then ${await accentHeight()})`);
      await assertCopy(page, reader, `${ENGINE} Files`);
      await finish("Files");
    }

    // 1b. Formulas inside sentences, links, emphasised words and tables. One that
    //     is wider than the text gets a row of its own, also after a resize.
    {
      const { page, finish } = await openPage(browser, { width: 1280, height: 840 });
      await page.goto(fixture.origin + fileURL("inline.md"));
      await assertInlineDocument(page, reader, `${ENGINE} Files`, { hasFileLinks: true, isNarrow: false });
      await page.setViewportSize({ width: 390, height: 844 });
      await assertInlineDocument(page, reader, `${ENGINE} Files, made narrow`, { hasFileLinks: true, isNarrow: true });
      await page.setViewportSize({ width: 1280, height: 840 });
      await assertInlineDocument(page, reader, `${ENGINE} Files, made wide again`, { hasFileLinks: true, isNarrow: false });

      // A comment on the sentence quotes it as written, under a heading named as written.
      // Dragged, because a triple click ends at a formula in both engines.
      const { left, right, y } = await page.locator(`${reader} p`).first().evaluate((el) => {
        const text = document.createRange();
        text.selectNodeContents(el);
        const box = text.getBoundingClientRect();
        return { left: box.left, right: box.right, y: box.top + box.height / 2 };
      });
      await page.mouse.move(left + 1, y);
      await page.mouse.down();
      await page.mouse.move(right + 4, y, { steps: 8 });
      await page.mouse.up();
      await page.locator(".persea-fb__sel-pill-comment").click();
      await page.locator(".persea-fb__inline-comment-input").fill("sentence");
      await page.locator(".persea-fb__inline-save").click();
      await page.locator(".persea-fb__inline-marker").waitFor({ state: "visible" });
      const [thread] = await threads("inline.md");
      assert.equal(thread.anchor.exact, SENTENCE, `${ENGINE}: a sentence is quoted with its LaTeX`);
      assert.equal(thread.anchor.section_heading, "Effect of $\\theta$", `${ENGINE}: its heading is not doubled by the drawing`);
      const marked = await page.locator(`${reader} [data-math]`).evaluateAll((found) => found.map((el) => /persea-fb__note-block/.test(el.className)));
      assert.deepEqual(marked.slice(0, 4), [false, true, true, false], `${ENGINE}: the formulas in it are marked, and no others`);
      await finish("inline formulas");
    }

    // 1c. A wide formula in a link scrolls there, and does not stretch the link.
    {
      const { page, finish } = await openPage(browser, { width: 390, height: 844 });
      await page.goto(fixture.origin + fileURL("links.md"));
      await waitForFormulas(page, reader);
      await page.waitForFunction((selector) => document.querySelectorAll(`${selector} [data-math-wide]`).length === 3, reader);
      for (const holder of ["button", "a", "strong"]) {
        const stage = page.locator(`${reader} ${holder} .persea-md-math__stage`);
        const seen = () => stage.evaluate((el) => {
          const text = el.closest("p").getBoundingClientRect();
          const inside = (box) => box.left >= text.left - 1 && box.right <= text.right + 1;
          return {
            fits: inside(el.getBoundingClientRect()) && inside(el.closest("button, a, strong").getBoundingClientRect()),
            scrolls: el.scrollWidth > el.clientWidth + 50,
            left: el.scrollLeft,
            symbolShown: inside([...el.querySelectorAll("mi")].at(-1).getBoundingClientRect()),
          };
        });
        assert.deepEqual(await seen(), { fits: true, scrolls: true, left: 0, symbolShown: false }, `${ENGINE}: a wide formula in <${holder}> stays in its text`);
        await stage.hover();
        await page.mouse.wheel(2_000, 0);
        // WebKit scrolls there step by step.
        await page.waitForFunction(([selector, name]) => {
          const el = document.querySelector(`${selector} ${name} .persea-md-math__stage`);
          return el.scrollLeft + el.clientWidth >= el.scrollWidth - 1;
        }, [reader, holder]);
        assert.equal((await seen()).symbolShown, true, `${ENGINE}: and scrolls to its end in <${holder}>`);
      }
      assert.deepEqual(await page.evaluate((selector) => [document.querySelector(selector), document.documentElement].map((el) => el.scrollWidth > el.clientWidth + 1), reader), [false, false], `${ENGINE}: the page does not scroll sideways`);
      await finish("wide formulas in links");
    }

    // 1d. Thousands of formulas: a limited number is drawn, and the page goes on responding.
    {
      const stalls = [];
      for (let round = 0; round < 2; round++) {
        const { page, finish } = await openPage(browser, { width: 1280, height: 840 });
        await page.addInitScript(() => {
          window.__stall = 0;
          let last = performance.now();
          const { port1, port2 } = new MessageChannel();
          port1.onmessage = () => {
            const now = performance.now();
            window.__stall = Math.max(window.__stall, now - last);
            last = now;
            setTimeout(() => port2.postMessage(0), 0);
          };
          port2.postMessage(0);
        });
        await page.goto(fixture.origin + fileURL("dense.md"));
        await waitForFormulas(page, reader);
        await page.waitForTimeout(300);
        const seen = await page.evaluate((selector) => {
          const root = document.querySelector(selector);
          return { formulas: root.querySelectorAll("[data-math]").length, drawn: root.querySelectorAll("math").length, rest: root.querySelector("p").lastChild.textContent.length, stall: Math.round(window.__stall) };
        }, reader);
        assert.deepEqual([seen.formulas, seen.drawn, seen.rest], [DENSE_DRAWN, DENSE_DRAWN, LONG - 4 * DENSE_DRAWN + 1], `${ENGINE}: the formulas after the first ${DENSE_DRAWN} stay text`);
        stalls.push(seen.stall);
        await finish("dense formulas");
      }
      console.log(`   ${ENGINE} dense.md stalled the page for at most ${stalls.join(", ")} ms`);
      assert.ok(Math.min(...stalls) < DENSE_STALL_LIMIT_MS, `${ENGINE}: dense.md stalled the page for ${stalls.join(", ")} ms`);
    }

    // 2. Review comments on a formula quote its LaTeX, survive Raw and a reload,
    //    and mark the drawn formula. Its neighbours are quoted on their own.
    {
      const { page, finish } = await openPage(browser, { width: 1280, height: 840 });
      await page.goto(fixture.origin + fileURL("rich.md"));
      await waitForFormulas(page, reader);
      /** Comments on the selection and returns what was quoted, as the host stored it. */
      const comment = async (text) => {
        await page.locator(".persea-fb__sel-pill-comment").click();
        await page.locator(".persea-fb__inline-comment-input").fill(text);
        await page.locator(".persea-fb__inline-save").click();
        for (let tries = 0; tries < 50; tries++) {
          const saved = (await threads()).find((thread) => thread.comment === text);
          if (saved) {
            await page.locator(`.persea-fb__inline-marker[data-thread-id="${saved.id}"]`).waitFor({ state: "visible" });
            return {
              id: saved.id,
              ...saved.anchor,
              span: Buffer.from(RICH).subarray(saved.source_span?.start_byte, saved.source_span?.end_byte).toString(),
            };
          }
          await page.waitForTimeout(50);
        }
        throw new Error(`${ENGINE}: "${text}" was not saved`);
      };
      const formula = page.locator(`${reader} [data-math]`).first();
      const drag = async (from, to) => {
        await page.mouse.move(from.x, from.y);
        await page.mouse.down();
        await page.mouse.move(to.x, to.y, { steps: 6 });
        await page.mouse.up();
      };
      const centre = async (locator) => {
        const box = await locator.boundingBox();
        return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      };

      // Part of the formula: from the X to the first binomial.
      const symbols = formula.locator("math mi");
      await drag(await centre(symbols.nth(1)), await centre(formula.locator("mfrac mi").first()));
      const pill = await page.locator(".persea-fb__sel-pill").boundingBox();
      assert.ok(pill.y + pill.height <= (await formula.boundingBox()).y, `${ENGINE}: the Comment pill does not cover the formula`);
      const partial = await comment("formula");
      assert.deepEqual([partial.exact, partial.span, partial.start_line, partial.end_line], [FORMULA, FORMULA, 5, 7], `${ENGINE}: part of a formula is quoted as its whole LaTeX`);

      // From the text above into the formula.
      const above = page.locator(`${reader} p`, { hasText: "The mean before the formula:" });
      await page.evaluate(() => getSelection().removeAllRanges());
      const aboveBox = await above.boundingBox();
      await drag({ x: aboveBox.x + 1, y: aboveBox.y + aboveBox.height / 2 }, await centre(symbols.nth(1)));
      const across = await comment("text and formula");
      assert.equal(across.exact, `The mean before the formula:\n${FORMULA}`, `${ENGINE}: a selection that ends inside a formula includes it`);

      // A triple click ends at the start of the next block, which is the formula.
      await page.evaluate(() => getSelection().removeAllRanges());
      await above.click({ clickCount: 3 });
      const alone = await comment("text only");
      assert.equal(alone.exact, "The mean before the formula:", `${ENGINE}: a paragraph above a formula is quoted alone`);

      const marked = () => formula.evaluate((el) => /persea-fb__note-block/.test(el.className));
      assert.equal(await marked(), true, `${ENGINE}: a comment on the hidden LaTeX marks the drawn formula`);
      const markers = page.locator(".persea-fb__inline-marker");
      await page.locator(`.persea-fb__inline-marker[data-thread-id="${partial.id}"]`).waitFor({ state: "visible" });
      const markerGap = await page.evaluate(({ selector, threadId }) => {
        const formulaEl = document.querySelector(`${selector} [data-math]`);
        const markerEl = document.querySelector(`.persea-fb__inline-marker[data-thread-id="${threadId}"]`);
        if (!formulaEl || !markerEl) return Number.POSITIVE_INFINITY;
        return Math.abs(markerEl.getBoundingClientRect().top - formulaEl.getBoundingClientRect().top);
      }, { selector: reader, threadId: partial.id });
      assert.ok(markerGap <= 24, `${ENGINE}: its marker sits at the formula (gap=${markerGap})`);

      const toggleView = page.locator(".persea-fb__view-toggle");
      await toggleView.click();
      await page.locator(".persea-fb__line").first().waitFor();
      assert.equal(await markers.count() > 0, true, `${ENGINE}: comments stay anchored in Raw`);
      await toggleView.click();
      await waitForFormulas(page, reader);
      await page.waitForFunction((selector) => /persea-fb__note-block/.test(document.querySelector(`${selector} [data-math]`).className), reader);

      await page.reload();
      await waitForFormulas(page, reader);
      await page.waitForFunction((selector) => /persea-fb__note-block/.test(document.querySelector(`${selector} [data-math]`).className), reader);
      assert.equal((await threads()).length, 3, `${ENGINE}: all comments are kept`);

      // Jumping to the comment brings the drawn formula back into view.
      await page.locator(`${reader} p`).last().scrollIntoViewIfNeeded();
      const inView = () => formula.evaluate((el) => { const { top, bottom } = el.getBoundingClientRect(); return top >= 0 && bottom <= innerHeight; });
      assert.equal(await inView(), false, `${ENGINE}: the formula is scrolled away`);
      await page.locator(".persea-fb__notes-toggle-btn").click();
      await page.locator(".persea-fb__review-card", { hasText: "formula" }).filter({ hasNotText: "text" }).locator(".persea-fb__review-jump").click();
      await page.waitForFunction((selector) => {
        const { top, bottom } = document.querySelector(`${selector} [data-math]`).getBoundingClientRect();
        return top >= 0 && bottom <= innerHeight;
      }, reader);
      await finish("review comments");
    }

    // 2b. Delayed initial review GET completing after a save must NOT overwrite
    //     or wipe out the newly saved thread marker.
    await reset();
    {
      const { page, finish } = await openPage(browser, { width: 1280, height: 840 });
      let releaseInitialGet;
      let markInitialGetFulfilled;
      const initialGetFulfilled = new Promise((resolve) => { markInitialGetFulfilled = resolve; });
      const initialGetResponse = page.waitForResponse((resp) =>
        resp.request().method() === "GET" && resp.url().includes("/api/files/reviews"),
      );
      let sawInitialGet = false;
      const initialGetArrived = new Promise((resolve) => {
        page.route("**/api/files/reviews*", async (route) => {
          const req = route.request();
          if (req.method() === "GET" && !sawInitialGet) {
            sawInitialGet = true;
            const resp = await route.fetch();
            const body = await resp.text();
            resolve();
            await new Promise((done) => { releaseInitialGet = done; });
            await route.fulfill({ response: resp, body });
            markInitialGetFulfilled();
            return;
          }
          await route.continue();
        });
      });

      await page.goto(fixture.origin + fileURL("rich.md"));
      await waitForFormulas(page, reader);
      await initialGetArrived;

      const formula = page.locator(`${reader} [data-math]`).first();
      const symbols = formula.locator("math mi");
      const centre = async (locator) => {
        const box = await locator.boundingBox();
        return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      };
      const from = await centre(symbols.nth(1));
      const to = await centre(formula.locator("mfrac mi").first());
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(to.x, to.y, { steps: 6 });
      await page.mouse.up();
      await page.locator(".persea-fb__sel-pill-comment").click();
      await page.locator(".persea-fb__inline-comment-input").fill("survives stale initial GET");
      await page.locator(".persea-fb__inline-save").click();

      let saved;
      for (let tries = 0; tries < 50; tries++) {
        saved = (await threads()).find((t) => t.comment === "survives stale initial GET");
        if (saved) break;
        await page.waitForTimeout(50);
      }
      assert.ok(saved, `${ENGINE}: comment was saved before delayed GET completed`);
      const savedMarker = page.locator(`.persea-fb__inline-marker[data-thread-id="${saved.id}"]`);
      await savedMarker.waitFor({ state: "visible" });

      // Release the delayed initial empty GET (rev 0), deterministically await
      // both route fulfillment and the browser response settling across frames,
      // and confirm it does not clobber the newer rev 1 marker or highlight.
      releaseInitialGet();
      await Promise.all([initialGetFulfilled, initialGetResponse]);
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      const afterStaleGet = await page.evaluate(({ selector, threadId }) => {
        const formulaEl = document.querySelector(`${selector} [data-math]`);
        const markerEl = document.querySelector(`.persea-fb__inline-marker[data-thread-id="${threadId}"]`);
        return {
          hasMarker: markerEl !== null,
          hasNoteBlock: formulaEl !== null && /persea-fb__note-block/.test(formulaEl.className),
          markerGap: formulaEl && markerEl
            ? Math.abs(markerEl.getBoundingClientRect().top - formulaEl.getBoundingClientRect().top)
            : Number.POSITIVE_INFINITY,
        };
      }, { selector: reader, threadId: saved.id });
      assert.equal(afterStaleGet.hasMarker, true, `${ENGINE}: stale initial GET wiped out newly saved thread marker`);
      assert.equal(afterStaleGet.hasNoteBlock, true, `${ENGINE}: stale initial GET wiped out formula note highlight`);
      assert.ok(afterStaleGet.markerGap <= 24, `${ENGINE}: saved marker remained aligned after stale GET (gap=${afterStaleGet.markerGap})`);
      await finish("stale initial review GET guard");
    }

    // 3. Files on phones: wide content scrolls inside its own frame.
    for (const viewport of [{ width: 320, height: 568 }, { width: 390, height: 844 }, { width: 430, height: 932 }, { width: 844, height: 390 }]) {
      const label = `${ENGINE} phone ${viewport.width}x${viewport.height}`;
      const { page, finish } = await openPage(browser, viewport, true);
      await page.goto(fixture.origin + fileURL("rich.md"));
      const { stage } = await assertRichDocument(page, reader, label);
      assert.equal(stage.scrolls, true, `${label}: the wide formula scrolls`);
      const copy = await page.locator(`${reader} .persea-md-code__copy`).first().boundingBox();
      assert.ok(copy.width >= 44 && copy.height >= 44, `${label}: Copy is large enough to tap (${copy.width}x${copy.height})`);
      await finish(label);
    }

    // 4. Long documents: rendering one must not hold the page up.
    for (const [name, limit] of Object.entries(RENDER_LIMIT_MS)) {
      const { page, finish } = await openPage(browser, { width: 1280, height: 840 });
      await page.goto(fixture.origin + fileURL(name));
      await page.locator(`${reader} :is(h1, h2)`).first().waitFor();
      const times = await page.evaluate((selector) => {
        const toggle = document.querySelector(".persea-fb__view-toggle");
        return [0, 1, 2].map(() => {
          toggle.click();
          if (document.querySelector(selector)) throw new Error("still rendered");
          const start = performance.now();
          toggle.click();
          const took = performance.now() - start;
          if (!document.querySelector(selector)) throw new Error("not rendered");
          return Math.round(took);
        });
      }, reader);
      console.log(`   ${ENGINE} rendered ${name} (${LONG / 1024} KB) in ${times.join(", ")} ms`);
      assert.ok(Math.min(...times) < limit, `${ENGINE}: ${name} rendered in ${times.join(", ")} ms`);
      await finish(name);
    }

    // 5. Notes preview, in a drawer on a page that also runs terminals.
    {
      await control({
        seedNote: { realm: "local", name: "rich.md", title: "Rich note", content: RICH },
        workspace: { name: "MathWS", tree: { kind: "leaf", session: { realm: "local", server: "private", name: "ws01" }, on_missing: "offer" } },
      });
      const before = await workerRequests();
      const { page, finish } = await openPage(browser, { width: 1280, height: 840 });
      await page.goto(`${fixture.origin}/workspace?engine=unified-dev#name=MathWS`);
      await page.locator(".ws-landing__open").click();
      await page.locator('.ws-cell[data-ws-state="live"] .xterm-rows').waitFor();
      await page.locator(".ws-workspace-notes").click();
      await page.locator('.persea-notes__list-item:has-text("Rich note")').click();
      await page.waitForFunction((text) => document.querySelector(".persea-notes__editor")?.value === text, RICH);
      const editorFont = await page.locator(".persea-notes__editor").evaluate((el) => getComputedStyle(el).fontFamily);
      assert.match(editorFont, /^"?Persea Mono/, `${ENGINE}: drawings align while editing, too`);
      assert.equal(await workerRequests(), before, `${ENGINE}: editing a note does not start the math worker`);
      const preview = ".persea-notes__preview";
      await page.locator(".persea-notes__preview-toggle").click();
      await assertRichDocument(page, preview, `${ENGINE} Notes`);
      await assertCopy(page, preview, `${ENGINE} Notes`);
      await page.locator(".persea-notes__preview-toggle").click();
      assert.equal(await page.locator(".persea-notes__editor").inputValue(), RICH, `${ENGINE}: the note itself is untouched`);
      await finish("Notes");
    }
    {
      await control({ seedNote: { realm: "local", name: "inline.md", title: "Inline note", content: INLINE } });
      const { page, finish } = await openPage(browser, { width: 1280, height: 840 });
      await page.goto(`${fixture.origin}/workspace?engine=unified-dev#name=MathWS`);
      await page.locator(".ws-landing__open").click();
      await page.locator('.ws-cell[data-ws-state="live"] .xterm-rows').waitFor();
      await page.locator(".ws-workspace-notes").click();
      await page.locator('.persea-notes__list-item:has-text("Inline note")').click();
      await page.waitForFunction((text) => document.querySelector(".persea-notes__editor")?.value === text, INLINE);
      await page.locator(".persea-notes__preview-toggle").click();
      await assertInlineDocument(page, ".persea-notes__preview", `${ENGINE} Notes`, { hasFileLinks: false, isNarrow: false });
      // Another font size leaves the drawer as wide as it is, but not the formulas.
      const setFontSize = async (button, px) => {
        await page.locator(".persea-notes__overflow").click();
        const size = () => page.locator(".persea-notes__preview").evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
        for (let tries = 0; tries < 20 && await size() !== px; tries++) await page.locator(`[data-menu-key="${button}"]`).click();
        assert.equal(await size(), px, `${ENGINE}: the preview has the font size asked for`);
        await page.keyboard.press("Escape");
      };
      const width = () => page.locator(".persea-notes__preview").evaluate((el) => el.clientWidth);
      const before = await width();
      await setFontSize("font:inc", 24);
      await assertInlineDocument(page, ".persea-notes__preview", `${ENGINE} Notes, in a large font`, { hasFileLinks: false, isNarrow: true });
      await setFontSize("font:dec", 14);
      await assertInlineDocument(page, ".persea-notes__preview", `${ENGINE} Notes, in a small font again`, { hasFileLinks: false, isNarrow: false });
      assert.equal(await width(), before, `${ENGINE}: only the font size has changed`);
      await page.setViewportSize({ width: 390, height: 844 });
      await assertInlineDocument(page, ".persea-notes__preview", `${ENGINE} Notes, made narrow`, { hasFileLinks: false, isNarrow: true });
      await finish("Notes with inline formulas");
    }

    console.log(`MARKDOWN_BROWSER_PASS (${ENGINE})`);
  } finally {
    await browser.close();
    await fixture.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
