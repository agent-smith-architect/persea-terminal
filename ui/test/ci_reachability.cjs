"use strict";

// Runs before npm ci. Follow only executable npm chains, selected shard
// plans and their inputs. Importing the whole manifest cannot cover a shard.
const fs = require("node:fs");
const path = require("node:path");
const { shards, standalone, harnesses, tasks } = require("./browser_shards.cjs");
const units = require("./run_units.cjs");
const UI = path.resolve(__dirname, "..");
const scripts = require("../package.json").scripts;
const workflow = fs.readFileSync(path.join(UI, "../.github/workflows/ci.yml"), "utf8");
const files = fs.readdirSync(__dirname);
const failures = [];
const scriptNames = text => Array.from(text.matchAll(/\bnpm (?:run ([\w:-]+)|(test))\b/g), m => m[1] || m[2]);
const invocations = text => text.matchAll(/(PERSEA_\w+_ENGINE)="?([a-z ]+?)"? node test\/(run_\w+\.cjs)/g);

function scriptsFrom(roots) {
  const visited = new Set();
  function visit(name) {
    if (visited.has(name)) return;
    if (!Object.hasOwn(scripts, name)) return failures.push(`missing npm script: ${name}`);
    visited.add(name);
    scriptNames(scripts[name]).forEach(visit);
  }
  roots.forEach(visit);
  return visited;
}

const commands = workflow.split("\n").filter(line => /^\s*(?:- )?(?:command|run):/.test(line));
const ci = scriptsFrom(commands.flatMap(scriptNames));
const local = scriptsFrom(["test:browser"]);
const leaves = [...local].filter(name => scripts[name].includes("node test/"));
for (const name of ["test", "typecheck", "test:unit", ...leaves]) {
  if (!ci.has(name)) failures.push(`test group is unreachable from CI: ${name}`);
}
const reached = new Set();
const engines = new Set();
const stacks = new Set();
const plans = new Set();

function visitFile(file) {
  if (reached.has(file)) return;
  if (!files.includes(file)) return failures.push(`missing test file: ${file}`);
  reached.add(file);
  if (!file.endsWith(".cjs")) return;
  const source = fs.readFileSync(path.join(__dirname, file), "utf8").replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "");
  for (const [, input] of source.matchAll(/"(?:test\/|\.\/)?(\w+(?:_browser_harness\.ts|_browser\.test\.ts|_browser\.cjs))"/g)) {
    visitFile(input);
  }
}

for (const name of ci) {
  const command = scripts[name];
  for (const [, file] of command.matchAll(/\bnode test\/([\w.]+\.cjs)\b/g)) visitFile(file);
  for (const [, input] of command.matchAll(/\besbuild test\/(\w+_harness\.ts)\b/g)) visitFile(input);
  for (const [, key, engine, file] of invocations(command)) engines.add(`${file} ${key}=${engine}`);
  for (const [, key] of command.matchAll(/\bnode test\/run_browser_shard\.cjs ([\w:-]+)/g)) {
    const plan = shards[key];
    if (!plan?.length) { failures.push(`unknown or empty shard: ${key}`); continue; }
    if (plans.has(key)) failures.push(`duplicate browser shard: ${key}`);
    if (!local.has(name)) failures.push(`shard is absent from test:browser: ${name}`);
    plans.add(key);
    for (const task of tasks(plan)) {
      visitFile(task.file);
      if (harnesses[task.file]) visitFile(harnesses[task.file]);
      if (task.mode) stacks.add(`${task.mode} ${task.engine}`);
      for (const [variable, value] of Object.entries(task.env ?? {})) {
        engines.add(`${task.file} ${variable}=${value}`);
      }
    }
  }
}

for (const key of Object.keys(shards)) {
  if (!plans.has(key)) failures.push(`shard is unreachable from CI: ${key}`);
}
for (const mode of ["ALTERNATE chromium", "SLOW_LINK chromium", "SLOW_LINK webkit", "REFIT chromium", "REFIT webkit"]) {
  if (!stacks.has(mode)) failures.push(`private stack is unreachable from CI: ${mode}`);
}
// Every engine advertised by a standalone suite must also run in CI.
function expectEngine(expected) {
  if (!engines.has(expected)) failures.push(`missing engine invocation: ${expected}`);
}
for (const task of Object.values(standalone).flatMap(tasks)) {
  for (const [key, engine] of Object.entries(task.env ?? {})) expectEngine(`${task.file} ${key}=${engine}`);
}
for (const command of Object.values(scripts)) {
  for (const [, key, list, file] of invocations(command)) {
    for (const engine of list.split(" ")) expectEngine(`${file} ${key}=${engine}`);
  }
}
if (reached.has("run_units.cjs")) {
  for (const name of units) visitFile(`${name}.test.ts`);
}
if (reached.has("attachment_protocol_reducer.test.ts") &&
    /from "\.\/attachment_wire_binary\.test"/.test(fs.readFileSync(path.join(__dirname, "attachment_protocol_reducer.test.ts"), "utf8"))) {
  visitFile("attachment_wire_binary.test.ts");
}
if (ci.has("typecheck") && scripts.typecheck.includes("tsc -p tsconfig.json") &&
    require("../tsconfig.json").include.includes("test/**/*.ts")) visitFile("activation_generation_types.test.ts");

// Existing manual mutation and separately provisioned WebKit diagnostics
// must retain their developer commands. New runners default to mandatory CI.
const manual = [
  "run_terminal_controls_mutants.cjs", "run_terminal_keys_mutants.cjs", "run_terminal_position_mutants.cjs",
  "run_workspace_rotation_webkit.cjs", "run_workspace_webkit_f11.cjs",
];
for (const file of manual) {
  if (!files.includes(file) || !Object.values(scripts).some(cmd => cmd.includes(`node test/${file}`))) {
    failures.push(`missing developer entrypoint: ${file}`);
  }
}
const required = files.filter(file => /(?:^run_.*\.cjs$|\.test\.(?:cjs|ts)$|_harness\.ts$|_browser\.cjs$)/.test(file) && !manual.includes(file));
for (const file of required) {
  if (!reached.has(file)) failures.push(`unreachable from CI: ${file}`);
}
if (failures.length) {
  console.error(`CI reachability check failed:\n${failures.map(failure => `  - ${failure}`).join("\n")}`);
  process.exitCode = 1;
} else {
  console.log(`CI reachability: ${required.length} files, ${units.length} Node entries, ${plans.size} browser shards, ${stacks.size} private stacks. ${manual.length} manual commands verified.`);
}
