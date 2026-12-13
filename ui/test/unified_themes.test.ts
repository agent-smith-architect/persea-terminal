const assert = {
  equal<T>(actual: T, expected: T, message?: string): void {
    if (actual !== expected) throw new Error(`${message ?? "assertion failed"}: ${String(actual)} !== ${String(expected)}`);
  },
  deepEqual(actual: unknown, expected: unknown, message?: string): void {
    if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`${message ?? "deep equality failed"}: ${JSON.stringify(actual)} !== ${JSON.stringify(expected)}`);
  },
  ok(value: boolean, message?: string): void { if (!value) throw new Error(message ?? "assertion failed"); },
  throws(run: () => void, pattern: RegExp): void {
    try { run(); } catch (error) {
      if (pattern.test(error instanceof Error ? error.message : String(error))) return;
    }
    throw new Error(`expected error matching ${pattern}`);
  },
};

declare const require: (name: string) => unknown;
const fs = require("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
const path = require("node:path") as { join(...parts: string[]): string };

import {
  DEFAULT_UNIFIED_THEME,
  UNIFIED_THEME_IDS,
  contrastRatio,
  isUnifiedThemeID,
  unifiedTheme,
} from "../src/unified_themes";

assert.deepEqual(UNIFIED_THEME_IDS, [
  "default",
  "persea-midnight",
  "rose-pine",
  "rose-pine-dawn",
  "solarized-dark",
  "gruvbox-dark",
  "one-dark",
  "dracula",
  "catppuccin-mocha",
]);
assert.equal(DEFAULT_UNIFIED_THEME, "default");

for (const id of UNIFIED_THEME_IDS) {
  assert.equal(isUnifiedThemeID(id), true, `${id} was not accepted by the closed theme grammar`);
  const palette = unifiedTheme(id);
  assert.equal(palette.id, id);
  assert.equal(palette.ansi.length, 16, `${id} does not provide the full ANSI palette`);
  assert.equal(new Set(palette.ansi).size, 16, `${id} aliases ANSI colours`);
  assert.ok(contrastRatio(palette.foreground, palette.background) >= 4.5, `${id} foreground contrast is below 4.5:1`);
  assert.ok(contrastRatio(palette.selectionForeground, palette.selectionBackground) >= 4.5, `${id} selection contrast is below 4.5:1`);
  assert.ok(contrastRatio(palette.selectionBackground, palette.background) >= 1.25, `${id} selection is not distinguishable from the field`);
  assert.equal(palette.xterm.background, palette.background);
  assert.equal(palette.xterm.foreground, palette.foreground);
  assert.equal(palette.xterm.selectionBackground, palette.selectionBackground);
  assert.equal(palette.xterm.selectionForeground, palette.selectionForeground);
}

for (const value of ["", "dark", "Default", "rose_pine", "catppuccin"]) {
  assert.equal(isUnifiedThemeID(value), false, `${value} escaped the closed theme grammar`);
}

assert.throws(() => unifiedTheme("dark" as never), /unknown unified theme/);

// Persea Charcoal (default) keeps ergonomic foreground contrast (~13:1) and
// WCAG AA >= 4.5:1 across all ANSI foreground colors (indices 1..15, including
// cobalt blue and muted brightBlack).
const charcoal = unifiedTheme("default");
assert.equal(charcoal.label, "Persea Charcoal");
assert.ok(contrastRatio(charcoal.foreground, charcoal.background) >= 12.5 && contrastRatio(charcoal.foreground, charcoal.background) <= 14.5,
  `Persea Charcoal foreground contrast out of comfort band: ${contrastRatio(charcoal.foreground, charcoal.background)}`);
for (let i = 1; i < charcoal.ansi.length; i += 1) {
  const ratio = contrastRatio(charcoal.ansi[i]!, charcoal.background);
  assert.ok(ratio >= 4.5, `Persea Charcoal ansi[${i}] (${charcoal.ansi[i]}) contrast ${ratio.toFixed(2)} < 4.5:1`);
}

// Persea Midnight preserves the exact legacy high-contrast palette.
const midnight = unifiedTheme("persea-midnight");
assert.equal(midnight.label, "Persea Midnight");
assert.equal(midnight.background, "#111318");
assert.equal(midnight.foreground, "#f3f4f6");
assert.equal(midnight.pageBackground, "#0b0f14");
assert.equal(midnight.chromeBackground, "#1b1e25");
assert.equal(midnight.accent, "#8fc7ff");

// Automated CSS token-drift guard: every theme in unified_themes.ts must match
// its CSS custom property declarations in app.css and workspace.css exactly.
const appCSS = fs.readFileSync(path.join(process.cwd(), "src", "app.css"), "utf8");
const workspaceCSS = fs.readFileSync(path.join(process.cwd(), "src", "workspace.css"), "utf8");
const extractBlock = (css: string, anchor: string): string => {
  const idx = css.indexOf(anchor);
  assert.ok(idx >= 0, `CSS missing selector block ${anchor}`);
  const open = css.indexOf("{", idx);
  const close = css.indexOf("}", open);
  assert.ok(open >= 0 && close > open, `malformed CSS block ${anchor}`);
  return css.slice(open + 1, close);
};
const readVar = (block: string, name: string): string => {
  const match = block.match(new RegExp(`${name}:\\s*(#[0-9a-f]{6})`, "i"));
  assert.ok(Boolean(match), `CSS block missing ${name}: ${block}`);
  return match![1]!.toLowerCase();
};

for (const id of UNIFIED_THEME_IDS) {
  const palette = unifiedTheme(id);
  const appBlock = extractBlock(appCSS, `.persea-unified-terminal[data-theme="${id}"]`);
  assert.equal(readVar(appBlock, "--persea-page-bg"), palette.pageBackground.toLowerCase(), `app.css page-bg drift for ${id}`);
  assert.equal(readVar(appBlock, "--persea-terminal-bg"), palette.background.toLowerCase(), `app.css terminal-bg drift for ${id}`);
  assert.equal(readVar(appBlock, "--persea-chrome-bg"), palette.chromeBackground.toLowerCase(), `app.css chrome-bg drift for ${id}`);
  assert.equal(readVar(appBlock, "--persea-chrome-fg"), palette.chromeForeground.toLowerCase(), `app.css chrome-fg drift for ${id}`);
  assert.equal(readVar(appBlock, "--persea-accent"), palette.accent.toLowerCase(), `app.css accent drift for ${id}`);

  const wsBlock = id === "default"
    ? extractBlock(workspaceCSS, "body.ws-document {")
    : extractBlock(workspaceCSS, `body.ws-document[data-ws-theme="${id}"]`);
  assert.equal(readVar(wsBlock, "--ws-bg"), palette.pageBackground.toLowerCase(), `workspace.css bg drift for ${id}`);
  assert.equal(readVar(wsBlock, "--ws-surface"), palette.background.toLowerCase(), `workspace.css surface drift for ${id}`);
  assert.equal(readVar(wsBlock, "--ws-chrome"), palette.chromeBackground.toLowerCase(), `workspace.css chrome drift for ${id}`);
  assert.equal(readVar(wsBlock, "--ws-fg"), palette.chromeForeground.toLowerCase(), `workspace.css fg drift for ${id}`);
  assert.equal(readVar(wsBlock, "--ws-accent"), palette.accent.toLowerCase(), `workspace.css accent drift for ${id}`);
}
