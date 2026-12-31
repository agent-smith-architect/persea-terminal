"use strict";

const { spawn } = require("node:child_process");
const assert = require("node:assert/strict");

// An explicit list makes a deleted or renamed entry point a build failure.
// The reachability gate also checks for new tests missing from this list.
const entries = [
  "agent_activity_tracker", "agent_catalog", "agent_commands", "agent_groups", "agent_lineage",
  "alias_client", "attachment_protocol_reducer", "bounded_fetch", "clipboard_clients",
  "clipboard_diagnostics", "composer_draft_store", "composer_durability", "composer_history",
  "composer_image_attachment", "composer_session_state", "composer_sync", "copy_feedback",
  "copy_feedback_style", "dashboard", "dashboard_cohesion", "dashboard_recent",
  "dictation_controller", "dictation_insertion", "ephemeral_agents", "file_browser",
  "formatted_preview", "frozen_terminal_snapshot", "geometry_availability", "ios_backspace_router",
  "keyboard_preferences", "long_press_activation", "markdown_math", "notes_links", "notes_paste",
  "operator_preferences", "panel_placement", "preferences", "quick_shell_client", "quick_shell_keep",
  "quick_shell_layout", "quick_shell_slots", "quick_shell_tab_order", "session_list_model", "session_memory",
  "session_rename_client", "session_switcher", "sleep_snapshot", "snippet_client", "staged_text", "terminal_actions",
  "terminal_call_folds", "terminal_font_preferences", "terminal_identity_agents",
  "terminal_input_scroll", "terminal_interaction_contract", "terminal_links", "terminal_rich_copy",
  "terminal_search", "unified_close_policy", "unified_composer_adapter", "unified_focus_claim",
  "unified_key_bar", "unified_keyboard_baseline", "unified_pane_controller", "unified_refusal_notice",
  "unified_themes", "unified_touch_tap_policy", "usage_gauge", "viewport_meta",
  "workspace_failure_policy", "workspace_inventory", "workspace_model", "workspace_navigation",
  "workspace_save_queue", "workspace_sleep_preferences", "workspace_slot_keys", "workspace_stacks", "workspace_url",
];

async function main() {
  const count = Number(process.env.PERSEA_UNIT_WORKERS ?? 2);
  assert.ok(Number.isSafeInteger(count) && count > 0, "PERSEA_UNIT_WORKERS must be a positive integer");
  assert.ok(entries.length && new Set(entries).size === entries.length, "empty or duplicate unit entries");
  await require("esbuild").build({
    entryPoints: entries.map(name => `test/${name}.test.ts`),
    bundle: true, platform: "node", format: "cjs",
    outdir: "dist/test", outExtension: { ".js": ".cjs" },
  });

  const failed = [];
  async function worker(queue) {
    while (queue.length) {
      const name = queue.shift();
      const start = performance.now();
      const status = await new Promise(resolve => {
        const child = spawn(process.execPath, [`dist/test/${name}.test.cjs`], { stdio: "inherit" });
        child.once("error", resolve);
        child.once("close", (code, signal) => resolve(signal ?? code));
      });
      const time = Math.round(performance.now() - start);
      console.log(`${status === 0 ? "PASS" : "FAIL"} ${name}.test.ts ${time}ms (exit ${status})`);
      if (status !== 0) failed.push(name);
    }
  }
  // Markdown measures a 100 ms rendering budget. Keep CPU-heavy link tests
  // out of that measurement, then start them at the front of the shared queue.
  await worker(entries.filter(name => name === "markdown_math"));
  const queue = entries.filter(name => name !== "markdown_math")
    .sort((a, b) => Number(b === "terminal_links") - Number(a === "terminal_links"));
  await Promise.all(Array.from({ length: Math.min(count, queue.length) }, () => worker(queue)));
  if (failed.length) throw new Error(`Failed unit tests: ${failed.join(", ")}`);
  console.log(`All ${entries.length} Node tests passed`);
}

module.exports = entries;
if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
