"use strict";

// Stages run in order. Only explicit pairs of independent lanes overlap.
const parallel = (left, right) => ({ lanes: [left, right] });
const run = (name, engine, key = name.toUpperCase()) => ({
  file: `run_${name}_browser.cjs`,
  env: engine ? { [`PERSEA_${key}_ENGINE`]: engine } : {},
});
const both = (name, key) => ["chromium", "webkit"].map(engine => run(name, engine, key));
const together = (name, key) => parallel(...both(name, key).map(task => [task]));
const stack = (mode, engine) => ({ file: "unified_terminal_page.test.ts", mode, engine });
const firefox = [
  run("terminal_position", "firefox", "POSITION"), run("compact_reader", "firefox", "COMPACT"),
  run("header_menu_layer", "firefox", "HEADER_MENU"),
];
const typing = together("typing_pause");
const keybar = together("keybar_repeat", "KEYS");
const keys = engine => ["terminal_keys", "terminal_keys_editor", "terminal_keys_picker"]
  .map(name => run(name, engine, "KEYS"));
const cohesion = [...both("dashboard_cohesion", "DASHBOARD"), ...both("scrollback_controls", "DASHBOARD")];
const redesign = [together("dashboard_redesign", "DASHBOARD"), together("session_menu", "DASHBOARD")];
const refit = [stack("REFIT", "chromium"), stack("REFIT", "webkit")];
const alternate = stack("ALTERNATE", "chromium");
const slowChromium = stack("SLOW_LINK", "chromium");
const slowWebKit = stack("SLOW_LINK", "webkit");

const shards = {
  "dashboard:core": [
    alternate, run("dashboard_navigation"), ...redesign,
    parallel(
      [...cohesion, ...both("markdown")],
      [...both("dashboard_recent", "DASHBOARD"), ...both("usage_gauge", "USAGE"), run("unified_reopen")],
    ),
  ],
  "dashboard:flows:a": [
    parallel(
      [run("pwa_landing"), run("reconnect_outage"), run("session_switch")],
      [{ file: "mermaid_worker_vm.test.cjs" }, ...both("file", "FILE_BROWSER"),
        ...both("notes_races", "NOTES"), ...both("notes")],
    ),
  ],
  "dashboard:flows:b": [
    // unified_ergonomics asserts a 1.1 s 1 MiB OSC clipboard budget, so keep it uncontended.
    run("unified_ergonomics"),
    parallel([run("terminal_topbar"), run("alias")], [run("request_stall")]),
  ],
  "terminal:core:a": [
    run("binary_attachment"), ...both("resume_order", "RESUME"), run("terminal_interaction"),
    ...both("selection_input", "SELECTION"), ...both("formatted_preview", "PREVIEW"),
    ...both("compact_reader", "COMPACT"), run("view_disclosure"),
  ],
  "terminal:core:b": [
    run("terminal_touch"), ...both("terminal_position", "POSITION"), ...both("terminal_links", "LINKS"),
    ...both("reconnect_veil", "VEIL"),
  ],
  "terminal:slow:chromium": [slowChromium, run("unified_recovery")],
  "terminal:slow:webkit": [slowWebKit, ...both("composer_durability")],
  "terminal:composer": [
    ...both("composer_sync"), ...firefox, ...both("terminal_search", "SEARCH"), run("refit_accounting"),
  ],
  "controls:keys": [
    run("native_click_activation"), run("tap_layout_shift"),
    parallel(
      [run("terminal_controls", "chromium"), ...keys("webkit")],
      [run("terminal_controls", "webkit"), ...keys("chromium")],
    ),
    run("loading_state"), keybar, typing,
  ],
  "workspace:ux": [
    // Run multi-pane workspace_ux uncontended so sibling WebKit/Chromium suites
    // do not starve its waitForFunction or popover timing on 2-vCPU CI runners.
    run("workspace_ux", "webkit"),
    parallel(
      [...both("agents_menu"), ...both("header_menu_layer", "HEADER_MENU")],
      [...both("agent_commands"), ...both("quick_shell_tab_order")],
    ),
  ],
  "workspace:shells": [
    run("workspace_ux", "chromium"),
    // Each Quick Shell suite runs 4 internal browser lanes by default; cap each
    // overlapped side to 2 lanes so 2-vCPU CI runners stay at 4 total browsers
    // instead of thrashing 8 concurrent WebKit/Chromium contexts.
    parallel(
      both("quick_shell_split").map(t => ({ ...t, env: { ...t.env, PERSEA_QUICK_SHELL_LANES: "2" } })),
      [...both("quick_shell_arrange"), ...both("quick_shell_keep")]
        .map(t => ({ ...t, env: { ...t.env, PERSEA_QUICK_SHELL_LANES: "2" } })),
    ),
  ],
  "workspace:runtime": [
    run("dashboard_contract"), run("workspace_layout"), ...both("quick_shell_agents"),
    run("workspace_runtime"), ...refit,
  ],
};

// Standalone commands use the same tasks, with their own clean build.
const standalone = {
  redesign: [...redesign, ...cohesion], cohesion, keybar: [keybar],
  keys: [parallel(keys("chromium"), keys("webkit")), keybar],
  "terminal:firefox": firefox, typing: [typing], refit, alternate: [alternate],
  "slow:chromium": [slowChromium], "slow:webkit": [slowWebKit],
};

const harnesses = {
  "run_notes_races_browser.cjs": "notes_races_browser_harness.ts",
  "run_resume_order_browser.cjs": "resume_order_browser_harness.ts",
  "run_refit_accounting_browser.cjs": "refit_accounting_browser_harness.ts",
  "run_loading_state_browser.cjs": "loading_state_browser_harness.ts",
  "run_terminal_keys_browser.cjs": "terminal_keys_catalog_harness.ts",
  "run_typing_pause_browser.cjs": "typing_pause_browser_harness.ts",
  "run_dashboard_contract_browser.cjs": "dashboard_contract_browser_harness.ts",
  "run_workspace_layout_browser.cjs": "workspace_layout_browser_harness.ts",
  "run_workspace_runtime_browser.cjs": "workspace_page_browser_harness.ts",
};

const tasks = plan => plan.flatMap(stage => stage.lanes ? stage.lanes.flat() : [stage]);
module.exports = { shards, standalone, harnesses, tasks };
