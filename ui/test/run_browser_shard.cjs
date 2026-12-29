"use strict";

const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawn } = require("node:child_process");
const { build } = require("esbuild");
const { shards, standalone, tasks, harnesses } = require("./browser_shards.cjs");

async function execute(task, temp) {
  const { file, mode, engine } = task;
  const env = { ...process.env, ...task.env };
  if (mode) {
    env.PERSEA_E2E1_REPO_ROOT = path.resolve("..");
    env.PERSEA_E2E1_ARTIFACT_ROOT = path.join(temp, engine);
    env.PERSEA_E2E1_SKIP_UI_BUILD = "1";
    env.PERSEA_E2E1_ENGINE = engine;
    env[`PERSEA_E2E1_${mode}_ONLY`] = "1";
    if (mode === "REFIT") env.CGO_ENABLED = "1";
  }
  if (env.PERSEA_TYPING_PAUSE_EVIDENCE_DIR && task.env?.PERSEA_TYPING_PAUSE_ENGINE) {
    env.PERSEA_TYPING_PAUSE_EVIDENCE_DIR = path.join(env.PERSEA_TYPING_PAUSE_EVIDENCE_DIR, task.env.PERSEA_TYPING_PAUSE_ENGINE);
  }
  const label = [file, mode, engine, ...Object.values(task.env ?? {})].filter(Boolean).join(" ");
  const start = performance.now();
  const entry = mode ? path.join(temp, "stack.cjs") : path.join("test", file);
  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [entry], { env, stdio: "inherit" });
    child.once("error", reject);
    child.once("close", (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`${label} exited with ${signal ?? code}`));
    });
  });
  console.log(`PASS ${label} ${((performance.now() - start) / 1000).toFixed(1)}s`);
}

async function main() {
  const name = process.argv[2];
  const plan = shards[name] ?? standalone[name];
  if (!plan?.length) throw new Error(`Unknown or empty browser shard: ${name}`);
  const files = new Set(tasks(plan).map(task => task.file));
  const sources = [...files].map(file => harnesses[file]).filter(Boolean);
  if (sources.length) {
    await build({
      entryPoints: sources.map(source => path.join("test", source)),
      bundle: true, platform: "browser", format: "iife", outdir: "dist/test",
    });
  }
  const stack = "unified_terminal_page.test.ts";
  const temp = files.has(stack) ? fs.mkdtempSync(path.join(os.tmpdir(), "pt-")) : null;
  try {
    if (temp) {
      await build({
        entryPoints: [path.join("test", stack)], bundle: true, platform: "node", format: "cjs",
        outfile: path.join(temp, "stack.cjs"),
      });
    }
    for (const stage of plan) {
      if (!stage.lanes) {
        await execute(stage, temp);
        continue;
      }
      // Drain both lanes before cleaning up or moving to the next stage.
      const results = await Promise.allSettled(stage.lanes.map(async lane => {
        for (const task of lane) await execute(task, temp);
      }));
      const errors = results.filter(r => r.status === "rejected").map(r => r.reason);
      if (errors.length) throw new AggregateError(errors, `${name} failed`);
    }
  } finally {
    if (temp) fs.rmSync(temp, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
