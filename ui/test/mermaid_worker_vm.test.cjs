"use strict";

// Browser-free Node `vm` smoke test for `dist/mermaid-worker.js` ELK isolation:
// reproduces real browser `WorkerGlobalScope.prototype.self` (non-configurable,
// getter-only) and verifies consecutive ELK-backed flowcharts, label-text
// containing `data:` / `metadata:`, and clean `@import` stripping without
// corrupting downstream `text { font-family }` CSS rules.

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const workerCode = fs.readFileSync(path.join(__dirname, "..", "dist", "mermaid-worker.js"), "utf8");

const posted = [];
const sandbox = {
  console,
  setTimeout,
  clearTimeout,
  TextEncoder,
  TextDecoder,
  URL,
  atob,
  btoa,
  postMessage: (msg) => posted.push(msg),
};
sandbox.globalThis = sandbox;
Object.defineProperty(sandbox, "self", {
  get() { return sandbox; },
  enumerable: true,
  configurable: false,
});

vm.createContext(sandbox);
vm.runInContext(workerCode, sandbox, { filename: "mermaid-worker.js" });

assert.equal(typeof sandbox.onmessage, "function", "worker must register globalThis.onmessage without ELK clobbering it");

const cases = [
  { id: 1, label: "first ELK flowchart", source: "graph TD\n  A[Client] --> B[Frontdoor]\n  B --> C[Broker]" },
  { id: 2, label: "second consecutive ELK flowchart", source: "flowchart LR\n  X[Metadata: v2] --> Y[GET data: json]" },
  { id: 3, label: "sequence diagram with data: label", source: "sequenceDiagram\n  Alice->>Bob: GET data: json\n  Bob-->>Alice: 200 OK" },
  { id: 4, label: "class diagram with +metadata: Map", source: "classDiagram\n  class Record {\n    +metadata: Map\n  }" },
];

for (const tc of cases) {
  posted.length = 0;
  sandbox.onmessage({ data: { id: tc.id, source: tc.source } });
  assert.equal(posted.length, 1, `${tc.label}: expected 1 worker response, got ${posted.length}`);
  const msg = posted[0];
  assert.equal(msg.id, tc.id, `${tc.label}: response id mismatch`);
  assert.equal(msg.ok, true, `${tc.label}: expected ok=true, got ${JSON.stringify(msg)}`);
  assert.ok(typeof msg.svg === "string" && msg.svg.startsWith("<svg") && msg.svg.endsWith("</svg>"), `${tc.label}: invalid SVG envelope`);
  assert.equal(/@import\b/i.test(msg.svg), false, `${tc.label}: @import must be stripped`);
  assert.equal(/500;600;700|display=swap/i.test(msg.svg), false, `${tc.label}: truncated @import fragment must not corrupt SVG stylesheet`);
}

console.log("MERMAID_WORKER_VM_PASS");
