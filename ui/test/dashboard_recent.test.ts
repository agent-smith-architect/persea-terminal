import { parseInventory } from "../src/dashboard";
import { RECENT_PAGE_SIZE, SESSION_PAGE_SIZE, clampPage, paginateItems, recentSessionResolution, recentSessions, totalPageCount } from "../src/dashboard_recent";
import { readSessionDiscovery, rememberCommittedSession } from "../src/session_discovery";

const assert = Object.assign((value: unknown): void => { if (!value) throw new Error("Expected a truthy value"); }, {
  equal(actual: unknown, expected: unknown): void { if (actual !== expected) throw new Error(`${String(actual)} !== ${String(expected)}`); },
  deepEqual(actual: unknown, expected: unknown): void { if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`${JSON.stringify(actual)} !== ${JSON.stringify(expected)}`); },
});

// Pagination helpers
assert.equal(RECENT_PAGE_SIZE, 3);
assert.equal(SESSION_PAGE_SIZE, 10);
assert.equal(totalPageCount(0, 3), 1);
assert.equal(totalPageCount(3, 3), 1);
assert.equal(totalPageCount(4, 3), 2);
assert.equal(totalPageCount(10, 10), 1);
assert.equal(totalPageCount(11, 10), 2);
assert.equal(clampPage(-2, 10, 3), 0);
assert.equal(clampPage(0, 10, 3), 0);
assert.equal(clampPage(9, 10, 3), 3);
assert.deepEqual(paginateItems([1, 2, 3, 4, 5], 0, 3), [1, 2, 3]);
assert.deepEqual(paginateItems([1, 2, 3, 4, 5], 1, 3), [4, 5]);
assert.deepEqual(paginateItems([1, 2, 3, 4, 5], 99, 3), [4, 5]);
assert.deepEqual(paginateItems([], 0, 3), []);

const saved = new Map<string, string>();
const storage = { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => { saved.set(key, value); } };

const source = (id: number, name: string, boot = "first", realm = "r", server = "s") => ({
  realm, server, server_status: "ok", session_id: `$${id}`, name,
  authority: { realm, server, uid: 1000, selector_kind: "socket_name", selector_value: "recent-test", boot_id: boot, server_pid: 42, server_start: 100, session_id: `$${id}`, session_created: 200 + id },
  handles: { alias: "alias", observe: "observe", control: "control" }, width: 80, height: 24, attached: 0, activity: 0, unified: { state: "open", origin: "reconstructed" },
});
const inventory = (...sessions: ReturnType<typeof source>[]) => parseInventory({ aliases: [], realms: [{ name: sessions[0]?.realm ?? "r", servers: [{ label: sessions[0]?.server ?? "s", status: "ok", sessions }] }] });
const initial = inventory(source(1, "alpha"), source(2, "beta"), source(3, "gamma"));
const [alpha, beta, gamma] = initial.realms[0].servers[0].sessions;
const renamed = inventory(source(1, "renamed"));
assert.deepEqual(recentSessionResolution(renamed, alpha.draftScope, "alpha"), { kind: "found", session: renamed.realms[0].servers[0].sessions[0] });
const restarted = inventory(source(7, "alpha", "second"));
const fresh = restarted.realms[0].servers[0].sessions[0];
assert.deepEqual(recentSessionResolution(restarted, alpha.draftScope, "alpha"), { kind: "found", session: fresh });
assert.equal(recentSessionResolution(restarted, alpha.draftScope).kind, "missing");
assert.equal(recentSessionResolution(inventory(source(7, "alpha", "second"), source(8, "alpha", "second")), alpha.draftScope, "alpha").kind, "ambiguous");
assert.equal(recentSessionResolution(inventory(source(7, "alpha", "second", "other")), alpha.draftScope, "alpha").kind, "missing");
assert.equal(recentSessionResolution(inventory(source(7, "alpha", "second", "r", "other")), alpha.draftScope, "alpha").kind, "missing");
assert.equal(recentSessionResolution(restarted, "invalid", "alpha").kind, "missing");
assert.equal(recentSessionResolution(inventory(source(1, "alpha"), source(1, "alpha")), alpha.draftScope, "alpha").kind, "ambiguous");

const history = { pinned: [], recent: [{ scope: alpha.draftScope, at: 10, name: "alpha" }, { scope: gamma.draftScope, at: 30, name: "gamma" }, { scope: beta.draftScope, at: 20, name: "beta" }] };
const exactRecent = recentSessions(initial, history);
assert.deepEqual(exactRecent.map(item => item.session.name), ["gamma", "beta", "alpha"]);
assert.deepEqual(exactRecent.map(item => item.recreated), [false, false, false]);
const last = { draftScope: alpha.draftScope, at: 40, name: "alpha", realm: "r", server: "s" };
assert.deepEqual(recentSessions(initial, history, last).map(item => item.session.name), ["alpha", "gamma", "beta"]);
const restartedFallback = recentSessions(restarted, { pinned: [], recent: [{ scope: alpha.draftScope, at: 20, name: "alpha" }, { scope: fresh.draftScope, at: 10, name: "alpha" }] });
assert.equal(restartedFallback.length, 1);
assert.equal(restartedFallback[0].recreated, true);
const exactAfterRestart = recentSessions(restarted, { pinned: [], recent: [{ scope: fresh.draftScope, at: 30, name: "alpha" }, { scope: alpha.draftScope, at: 20, name: "alpha" }] });
assert.equal(exactAfterRestart.length, 1);
assert.equal(exactAfterRestart[0].recreated, false);
const lastFallback = recentSessions(restarted, { pinned: [], recent: [{ scope: alpha.draftScope, at: 20 }] }, last);
assert.equal(lastFallback[0].session, fresh);
assert.equal(lastFallback[0].recreated, true);
saved.clear();
rememberCommittedSession(storage, alpha.draftScope, 1000, "alpha");
assert.deepEqual(readSessionDiscovery(storage, 1000).recent, [{ scope: alpha.draftScope, at: 1000, name: "alpha" }]);
storage.setItem("persea-terminal.session-discovery.v1", JSON.stringify({ recent: [{ scope: alpha.draftScope, at: 1000, name: "bad\nname" }] }));
assert.equal(readSessionDiscovery(storage, 1000).recent[0].name, undefined);
console.log("Recent resolution, pagination helpers, history ordering, and restart ambiguity tests passed");
