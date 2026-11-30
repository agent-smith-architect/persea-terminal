declare const process: { stdout: { write(value: string): void } };

import {
  compactOutputActivityLabel,
  outputFreshness,
  sessionSwitcherRows,
  soleSelectableSwitchTarget,
  switcherInventory,
  type SessionSwitcherInventory,
} from "../src/session_switcher";
import type { DashboardAlias, DashboardInventory, DashboardSession } from "../src/dashboard";
import { outputActivityLabel, compareSessionNames } from "../src/session_metadata";

const assert = {
  equal(actual: unknown, expected: unknown, message = "values differ"): void {
    if (actual !== expected) throw new Error(`${message}: ${String(actual)} !== ${String(expected)}`);
  },
  deepEqual(actual: unknown, expected: unknown, message = "values differ"): void {
    if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`${message}: ${JSON.stringify(actual)} !== ${JSON.stringify(expected)}`);
  },
};

const alias = (displayAlias: string): DashboardAlias => ({ aliasId: `alias-${displayAlias}`, displayAlias, revision: 1, state: "bound" });
const session = (
  name: string,
  draftScope: string,
  unified: DashboardSession["unified"],
  activity: number,
  aliases: readonly DashboardAlias[] = [],
  paneCommand?: string,
): DashboardSession => ({
  handles: { alias: `alias-${name}`, observe: `observe-${name}`, control: `control-${name}` },
  realm: "local", uid: 1000, server: "private", serverStatus: "ok", sessionId: `$${draftScope}`,
  name, width: 80, height: 24, attached: 0, activity, outputActivity: activity, aliases, draftScope,
  ...(paneCommand ? { paneCommand } : {}),
  ...(unified ? { unified } : {}),
});

const alpha = session("alpha", "scope-a", { state: "open", origin: "birth" }, 1_000, [alias("first")], "bash");
const beta = session("beta", "scope-b", { state: "adoptable" }, 2_000, [alias("build lane")], "agy");
const blocked = session("blocked", "scope-c", { state: "blocked_alt_screen" }, 3_000);
const unavailable = session("legacy", "scope-d", undefined, 4_000);
const inventory: SessionSwitcherInventory = Object.freeze({
  sessions: Object.freeze([alpha, beta, blocked, unavailable]),
  groups: Object.freeze([Object.freeze({ key: "local\u0000private", realm: "local", realmLabel: "Local operator", server: "private", sessions: Object.freeze([alpha, beta, blocked, unavailable]) })]),
});

{
  // Default sort is latest output descending within each group.
  const rows = sessionSwitcherRows(inventory, "scope-a", "", () => "blocked reason", 4_200_000);
  assert.deepEqual(rows.map((row) => [row.session.name, row.selectable, row.current, row.reason]), [
    ["legacy", false, false, "Unified terminal unavailable"],
    ["blocked", false, false, "blocked reason"],
    ["beta", true, false, ""],
    ["alpha", true, true, ""],
  ], "default output sort and closed eligibility");
  assert.equal(rows[3]?.activityLabel, "Output 53m ago", "output time is honest and compact");
  assert.equal(rows[3]?.statusLabel, "Output 53m ago", "the current row keeps its activity; the Current chip marks it");
  assert.equal(rows[2]?.commandLabel, "agy", "running command is projected for tooltip context");
  assert.equal(rows[3]?.commandLabel, "bash", "current running command is projected");
  assert.deepEqual(
    rows.map((row) => [row.realmLabel, row.serverLabel, row.primaryAlias, row.geometryLabel, row.attachmentLabel]),
    [
      ["Local operator", "private", "", "80×24", "0 attached"],
      ["Local operator", "private", "", "80×24", "0 attached"],
      ["Local operator", "private", "build lane", "80×24", "0 attached"],
      ["Local operator", "private", "first", "80×24", "0 attached"],
    ],
    "group, alias and compact metadata projection",
  );
  assert.equal(soleSelectableSwitchTarget(rows)?.name, "beta", "soleSelectableSwitchTarget ignores current and blocked sessions");
}

{
  // Name sort orders alphabetically within each group.
  const rows = sessionSwitcherRows(inventory, "scope-c", "", () => "blocked reason", 4_200_000, { sort: "name" });
  assert.deepEqual(rows.map((row) => row.session.name), ["alpha", "beta", "blocked", "legacy"], "name sort orders naturally");
  assert.equal(rows[2]?.statusLabel, "blocked reason", "a blocked current row hid its refusal behind the current label");
  assert.equal(soleSelectableSwitchTarget(rows), undefined, "multiple selectable non-current targets must return undefined");
}

{
  const filtered = sessionSwitcherRows(inventory, "scope-a", "BUILD", () => "blocked reason", 4_200_000);
  assert.deepEqual(filtered.map((row) => row.session.name), ["beta"], "name/alias search is shared with dashboard semantics");
  assert.equal(soleSelectableSwitchTarget(filtered)?.name, "beta", "single filtered selectable match resolves cleanly");
}

{
  const remote = { ...beta, realm: "remote", server: "build", draftScope: "scope-remote" };
  const projected = switcherInventory({
    realms: [
      { name: "local", displayName: "Alice", servers: [{ realm: "local", label: "private", status: "ok", canCreate: false, sessions: [alpha] }] },
      { name: "remote", displayName: "Build user", servers: [{ realm: "remote", label: "build", status: "ok", canCreate: false, sessions: [remote] }] },
    ],
    detachedAliases: [],
  } satisfies DashboardInventory, 7);
  assert.equal(projected.readOrder, 7, "the list lost the order of the read that produced it");
  assert.deepEqual(projected.groups?.map((group) => [group.realmLabel, group.server, group.sessions[0]?.name]), [
    ["Alice", "private", "alpha"],
    ["Build user", "build", "beta"],
  ], "per-user realm hierarchy was flattened");
}

{
  const now = 200_000_000;
  assert.equal(outputActivityLabel(undefined, now), "Output time unknown");
  assert.equal(outputActivityLabel(0, now), "Output time unknown");
  assert.equal(outputActivityLabel(999_999, now), "Output time unknown");
  assert.equal(outputActivityLabel(now / 1000 - 9 * 3600, now), "Output 9h ago", "no eight-hour cap");
  assert.equal(outputActivityLabel(now / 1000 - 2 * 86_400, now), "Output 2d ago");
  const active = { ...alpha, activity: 1, outputActivity: now / 1000 - 10 };
  assert.equal(sessionSwitcherRows({ sessions: [active] }, null, "", () => "", now)[0]?.activityLabel, "Output just now", "session interaction must not mask recent output");
  assert.deepEqual(["qt10", "qt2", "qt1"].map(name => ({ name })).sort(compareSessionNames).map(item => item.name), ["qt1", "qt2", "qt10"]);
}

{
  // Favorites lead within each group in BOTH Output (default) and Name sorts.
  const favoredOutput = sessionSwitcherRows(inventory, "scope-a", "", () => "blocked reason", 4_200_000, {
    favorites: new Set(["scope-a", "scope-b"]),
  });
  assert.deepEqual(favoredOutput.map((row) => [row.session.name, row.favorite]), [
    ["beta", true],
    ["alpha", true],
    ["legacy", false],
    ["blocked", false],
  ], "favorites must sort ahead of non-favorites and order by latest output in default Output mode");

  const favoredName = sessionSwitcherRows(inventory, "scope-a", "", () => "blocked reason", 4_200_000, {
    favorites: new Set(["scope-b"]),
    sort: "name",
  });
  assert.deepEqual(favoredName.map((row) => [row.session.name, row.favorite]), [
    ["beta", true],
    ["alpha", false],
    ["blocked", false],
    ["legacy", false],
  ], "favorites must sort ahead of non-favorites in Name mode");

  assert.equal(compactOutputActivityLabel(undefined, 200_000_000), "");
  assert.equal(compactOutputActivityLabel(200_000 - 10, 200_000_000), "now");
  assert.equal(compactOutputActivityLabel(200_000 - 180, 200_000_000), "3m");
  assert.equal(compactOutputActivityLabel(200_000 - 7200, 200_000_000), "2h");
  assert.equal(compactOutputActivityLabel(200_000 - 2 * 86_400, 200_000_000), "2d");

  assert.equal(outputFreshness(undefined, 200_000_000), "unknown");
  assert.equal(outputFreshness(200_000 - 10, 200_000_000), "active");
  assert.equal(outputFreshness(200_000 - 90, 200_000_000), "active");
  assert.equal(outputFreshness(200_000 - 180, 200_000_000), "recent");
  assert.equal(outputFreshness(200_000 - 1799, 200_000_000), "recent");
  assert.equal(outputFreshness(200_000 - 3600, 200_000_000), "idle");

  const withRevision = switcherInventory({
    realms: [],
    detachedAliases: [],
    favoritesRevision: 9,
  } satisfies DashboardInventory, 11);
  assert.equal(withRevision.favoritesRevision, 9, "switcherInventory must retain favoritesRevision");
}
process.stdout.write("session_switcher.test: PASS\n");
