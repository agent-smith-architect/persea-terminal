"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { gzipSync } = require("node:zlib");
const { build, buildSync } = require("esbuild");

async function main() {

const development = process.argv.includes("--development");
const output = path.join(__dirname, "dist");
fs.rmSync(output, { recursive: true, force: true });
fs.mkdirSync(output, { recursive: true });
const result = buildSync({
  absWorkingDir: __dirname,
  entryPoints: ["src/app.ts"],
  bundle: true,
  format: "esm",
  platform: "browser",
  minify: !development,
  sourcemap: development,
  legalComments: "eof",
  outfile: "dist/app.js",
  loader: { ".woff2": "file" },
  assetNames: "fonts/[name]-[hash]",
  publicPath: "/",
  metafile: true,
});
fs.writeFileSync(path.join(output, "app.meta.json"), JSON.stringify(result.metafile));
buildSync({
  absWorkingDir: __dirname,
  entryPoints: ["src/liveness_worker.ts"],
  bundle: true,
  format: "iife",
  platform: "browser",
  minify: !development,
  sourcemap: development,
  outfile: "dist/liveness-worker.js",
});
buildSync({
  absWorkingDir: __dirname,
  entryPoints: ["src/syntax_worker.ts"],
  bundle: true,
  format: "iife",
  platform: "browser",
  minify: !development,
  sourcemap: development,
  legalComments: "none",
  outfile: "dist/syntax-worker.js",
});
buildSync({
  absWorkingDir: __dirname,
  entryPoints: ["src/math_worker.ts"],
  bundle: true,
  format: "iife",
  platform: "browser",
  minify: !development,
  sourcemap: development,
  legalComments: "none",
  outfile: "dist/math-worker.js",
});
const isolateElkForWorker = {
  name: "isolate-elk-for-worker",
  setup(build) {
    build.onResolve({ filter: /^elkjs\/lib\/elk\.bundled\.js$/ }, () => ({
      path: "elk-isolated-adapter",
      namespace: "persea-elk",
    }));
    build.onLoad({ filter: /^elk-isolated-adapter$/, namespace: "persea-elk" }, () => ({
      contents: [
        'const ELK = require("elkjs/lib/elk-api.js");',
        'const { Worker: FakeElkWorker } = require("elkjs/lib/elk-worker.min.js");',
        "module.exports = class IsolatedELK extends ELK {",
        "  constructor(options = {}) {",
        "    super({ ...options, workerFactory: () => new FakeElkWorker() });",
        "  }",
        "};",
      ].join("\n"),
      resolveDir: __dirname,
      loader: "js",
    }));
    build.onLoad({ filter: /elkjs[\\/]lib[\\/]elk-worker\.min\.js$/ }, (args) => {
      const src = fs.readFileSync(args.path, "utf8");
      // Inside a real browser Web Worker, `self` is defined and read-only on
      // WorkerGlobalScope. Shadowing lexical `self = undefined` makes elkjs
      // take its CJS `exports.Worker` branch instead of clobbering `self.onmessage`.
      return {
        contents: `(function(global, self) {\n${src}\n}).call(this, globalThis, undefined);\n`,
        loader: "js",
      };
    });
    build.onLoad({ filter: /beautiful-mermaid[\\/]dist[\\/]index\.js$/ }, (args) => {
      const src = fs.readFileSync(args.path, "utf8");
      const target = [
        "  const g = globalThis;",
        '  const hadSelf = "self" in g;',
        "  const origSelf = g.self;",
        '  if (hadSelf && typeof g.document === "undefined") {',
        "    delete g.self;",
        "  }",
        "  elk = new ELKBundled();",
        "  if (hadSelf) g.self = origSelf;",
      ].join("\n");
      if (!src.includes(target)) {
        throw new Error("isolate-elk-for-worker: expected beautiful-mermaid self-mutation block not found; review upgrade");
      }
      return {
        contents: src.replace(target, "  elk = new ELKBundled();"),
        loader: "js",
      };
    });
  },
};
await build({
  absWorkingDir: __dirname,
  entryPoints: ["src/mermaid_worker.ts"],
  bundle: true,
  format: "iife",
  platform: "browser",
  minify: !development,
  sourcemap: development,
  legalComments: "none",
  plugins: [isolateElkForWorker],
  outfile: "dist/mermaid-worker.js",
});
for (const file of ["index.html", "manifest.webmanifest", "icon-192.png", "icon-512.png", "apple-touch-icon.png"]) {
  fs.copyFileSync(path.join(__dirname, file), path.join(output, file));
}
fs.copyFileSync(require.resolve("@xterm/xterm/css/xterm.css"), path.join(output, "xterm.css"));
const notices = [
  "=== @xterm/xterm ===",
  fs.readFileSync(require.resolve("@xterm/xterm/LICENSE"), "utf8").trim(),
  "",
  "=== highlight.js ===",
  fs.readFileSync(path.join(__dirname, "node_modules", "highlight.js", "LICENSE"), "utf8").trim(),
  "",
  "=== parse5 ===",
  fs.readFileSync(path.join(__dirname, "node_modules", "parse5", "LICENSE"), "utf8").trim(),
  "",
  "=== entities ===",
  fs.readFileSync(path.join(__dirname, "node_modules", "entities", "LICENSE"), "utf8").trim(),
  "",
  "=== beautiful-mermaid ===",
  fs.readFileSync(path.join(__dirname, "node_modules", "beautiful-mermaid", "LICENSE"), "utf8").trim(),
  "",
  "=== elkjs (Eclipse Public License 2.0) ===",
  fs.readFileSync(path.join(__dirname, "node_modules", "elkjs", "LICENSE.md"), "utf8").trim(),
  "",
  "=== Temml ===",
  fs.readFileSync(path.join(__dirname, "node_modules", "temml", "LICENSE"), "utf8").trim(),
  "",
  "=== JetBrains Mono (SIL Open Font License 1.1) ===",
  fs.readFileSync(path.join(__dirname, "src", "fonts", "OFL-JetBrainsMono.txt"), "utf8").trim(),
  "",
  "=== DejaVu Fonts (Persea Mono Math fallback subsets) ===",
  fs.readFileSync(path.join(__dirname, "src", "fonts", "LICENSE-DejaVu.txt"), "utf8").trim(),
  "",
].join("\n");
fs.writeFileSync(path.join(output, "THIRD_PARTY_NOTICES.txt"), notices);
// These contain only release assets. HTML receives a per-response nonce and
// session/API data must never enter a shared compressed representation.
for (const file of ["app.js", "liveness-worker.js", "syntax-worker.js", "mermaid-worker.js", "math-worker.js", "app.css", "xterm.css"]) {
  fs.writeFileSync(path.join(output, `${file}.gz`), gzipSync(fs.readFileSync(path.join(output, file))));
}
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
