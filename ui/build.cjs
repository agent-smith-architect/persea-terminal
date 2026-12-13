"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { gzipSync } = require("node:zlib");
const { buildSync } = require("esbuild");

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
  "=== JetBrains Mono (SIL Open Font License 1.1) ===",
  fs.readFileSync(path.join(__dirname, "src", "fonts", "OFL-JetBrainsMono.txt"), "utf8").trim(),
  "",
].join("\n");
fs.writeFileSync(path.join(output, "THIRD_PARTY_NOTICES.txt"), notices);
// These contain only release assets. HTML receives a per-response nonce and
// session/API data must never enter a shared compressed representation.
for (const file of ["app.js", "liveness-worker.js", "syntax-worker.js", "app.css", "xterm.css"]) {
  fs.writeFileSync(path.join(output, `${file}.gz`), gzipSync(fs.readFileSync(path.join(output, file))));
}
