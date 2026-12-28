// The order of Quick Shell tabs: what is read from storage, its bounds, moves
// between workspaces, sorting, and where a dragged tab lands.
import {
  QUICK_SHELL_TAB_ORDER_KEY,
  QUICK_SHELL_TAB_ORDER_MAX_CHARS,
  QUICK_SHELL_TAB_ORDER_MAX_SCOPES,
  QUICK_SHELL_TAB_ORDER_MAX_TABS,
  QuickShellTabOrders,
  TAB_STRIP_PANE_SLACK_PX,
  TAB_STRIP_SLACK_PX,
  parseTabOrders,
  pruneTabOrders,
  serializeTabOrders,
  sortsTabsAt,
  tabGapAt,
  tabOrderComparator,
  withMovedTabOrder,
  withTabOrder,
  type TabOrders,
} from "../src/quick_shell_tab_order";

declare const process: { exitCode: number };

function equal(actual: unknown, expected: unknown, label: string): void {
  const [a, b] = [JSON.stringify(actual), JSON.stringify(expected)];
  if (a !== b) throw new Error(`${label}:\n  expected ${b}\n  got      ${a}`);
}
const plain = (orders: TabOrders): unknown => [...orders];
const names = (prefix: string, count: number): string[] => Array.from({ length: count }, (_, index) => `${prefix}${index}`);

function normalization(): void {
  for (const raw of [null, undefined, "", "{", "null", "3", "[]", "{}", '{"byScope":null}', '{"byScope":[["a"]]}', '{"byScope":"a"}']) {
    equal(plain(parseTabOrders(raw)), [], `no order in ${raw}`);
  }
  equal(plain(parseTabOrders(JSON.stringify({ byScope: {
    good: ["a", "b"], mixed: ["a", 1, null, "", "b", "a", {}, "x".repeat(1025)], none: [], wrong: "a", nested: { a: 1 }, "": ["a"], ["s".repeat(1025)]: ["a"],
  } }))), [["good", ["a", "b"]], ["mixed", ["a", "b"]]], "what is valid stays, once each");

  const many = parseTabOrders(JSON.stringify({ byScope: Object.fromEntries(names("ws:", QUICK_SHELL_TAB_ORDER_MAX_SCOPES + 3).map((scope) => [scope, names("t", QUICK_SHELL_TAB_ORDER_MAX_TABS + 5)])) }));
  equal([many.size, [...many.keys()][0]], [QUICK_SHELL_TAB_ORDER_MAX_SCOPES, "ws:3"], "the oldest workspaces go first");
  equal(many.get("ws:3"), names("t", QUICK_SHELL_TAB_ORDER_MAX_TABS), "a long order is cut");

  const orders = withTabOrder(new Map([["one", ["a"]], ["two", ["b"]]]), "one", ["c", "c", "a"]);
  equal(plain(orders), [["two", ["b"]], ["one", ["c", "a"]]], "the workspace sorted last goes to the end");
  equal(plain(parseTabOrders(serializeTabOrders(orders))), plain(orders), "read as written");
  equal(serializeTabOrders(new Map()), null, "nothing to write");
  equal(plain(withTabOrder(orders, "one", [])), [["two", ["b"]]], "an empty order is none");
  const full = names("ws:", QUICK_SHELL_TAB_ORDER_MAX_SCOPES).reduce<TabOrders>((all, scope) => withTabOrder(all, scope, ["a"]), new Map());
  const over = withTabOrder(full, "new", ["a"]);
  equal([over.size, over.has("ws:0"), over.has("new")], [QUICK_SHELL_TAB_ORDER_MAX_SCOPES, false, true], "one more workspace pushes the oldest out");
}

function oversized(): void {
  const real = JSON.parse.bind(JSON);
  let parsed = 0;
  JSON.parse = ((text: string) => { parsed += 1; return real(text) as unknown; }) as typeof JSON.parse;
  try {
    const text = JSON.stringify({ byScope: { ws: ["a"] } });
    equal(plain(parseTabOrders(text.padEnd(QUICK_SHELL_TAB_ORDER_MAX_CHARS))), [["ws", ["a"]]], "the longest text that is read");
    equal([plain(parseTabOrders(text.padEnd(QUICK_SHELL_TAB_ORDER_MAX_CHARS + 1))), parsed], [[], 1], "a longer one is not even parsed");
  } finally {
    JSON.parse = real;
  }
  const junk = Object.fromEntries(names("junk", QUICK_SHELL_TAB_ORDER_MAX_SCOPES).map((scope) => [scope, 7]));
  equal(plain(parseTabOrders(JSON.stringify({ byScope: { ws: ["a"], ...junk } }))), [], "only the newest entries are looked at");
  // What is written can always be read again: the oldest workspaces give way.
  const long = (scope: string) => names(`${scope}${"x".repeat(200)}`, QUICK_SHELL_TAB_ORDER_MAX_TABS);
  const big = names("ws:", QUICK_SHELL_TAB_ORDER_MAX_SCOPES).reduce<TabOrders>((all, scope) => withTabOrder(all, scope, long(scope)), new Map());
  const text = serializeTabOrders(big) ?? "";
  const kept = [...parseTabOrders(text).keys()];
  equal([text.length <= QUICK_SHELL_TAB_ORDER_MAX_CHARS, kept.length > 1, kept.at(-1)], [true, true, `ws:${QUICK_SHELL_TAB_ORDER_MAX_SCOPES - 1}`], "the newest ones stay");
}

function pruning(): void {
  const orders: TabOrders = new Map([["one", ["a", "b", "c"]], ["two", ["d"]]]);
  equal(pruneTabOrders(orders, () => true) === orders, true, "nothing to forget, nothing to write");
  equal(plain(pruneTabOrders(orders, (id) => id === "a" || id === "c")), [["one", ["a", "c"]]], "shells that are gone, and workspaces without any");
  equal(plain(orders), [["one", ["a", "b", "c"]], ["two", ["d"]]], "the given map is left alone");
}

function moving(): void {
  const orders: TabOrders = new Map([["tab", ["c", "a"]], ["ws", ["a", "z"]]]);
  equal(plain(withMovedTabOrder(orders, "tab", "ws")), [["ws", ["c", "a", "z"]]], "the shells that move come first");
  equal(plain(withMovedTabOrder(orders, "tab", "new")), [["ws", ["a", "z"]], ["new", ["c", "a"]]], "to a workspace without an order");
  equal([withMovedTabOrder(orders, "none", "ws") === orders, withMovedTabOrder(orders, "ws", "ws") === orders], [true, true], "nothing to move");
}

function sorting(): void {
  type Tab = { id: string; at: number; provisional: boolean };
  const tab = (id: string, at: number, provisional = false): Tab => ({ id, at, provisional });
  // As the drawer sorts without an order: starting shells last, then by age.
  const usual = (a: Tab, b: Tab): number => Number(a.provisional) - Number(b.provisional) || a.at - b.at;
  const sorted = (order: readonly string[] | undefined, ...tabs: Tab[]): string => tabs.sort(tabOrderComparator(order, usual)).map(({ id }) => id).join(" ");
  const [a, b, c, d] = [tab("a", 1), tab("b", 2), tab("c", 3), tab("d", 4)];
  equal(sorted(undefined, c, a, b), "a b c", "without an order, by age");
  equal(sorted(["c", "a", "b"], a, b, c), "c a b", "the order wins over age");
  equal(sorted(["c", "gone", "a"], d, b, a, c), "c a b d", "shells it does not name follow by age");
  equal(sorted(["b"], tab("old", 0), b), "b old", "even an older one");
  equal(sorted(["c", "a", "starting:1"], tab("starting:1", 0, true), a, c, b), "c a b starting:1", "a starting shell stays last");
}

function storing(): void {
  const data = new Map<string, string>();
  let writes = 0;
  const storage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { writes += 1; data.set(key, value); },
    removeItem: (key: string) => { writes += 1; data.delete(key); },
  };
  const [mine, other] = [new QuickShellTabOrders(() => storage), new QuickShellTabOrders(() => storage)];
  equal(mine.order("one"), undefined, "none yet");
  mine.set("one", ["b", "a"]);
  other.set("two", ["c"]);
  equal([mine.order("one"), mine.order("two"), other.order("one")], [["b", "a"], ["c"], ["b", "a"]], "each window sees and keeps what the other wrote");
  const stamp = mine.stamp();
  equal(other.stamp(), stamp, "both see the same state");
  other.set("two", ["d"]);
  equal(mine.stamp() === stamp, false, "and a change by the other one");
  other.set("two", ["c"]);
  writes = 0;
  mine.prune(() => true);
  mine.move("none", "two");
  equal(writes, 0, "no write without a change");
  mine.move("one", "two");
  equal([other.order("one"), other.order("two")], [undefined, ["b", "a", "c"]], "moved");
  mine.prune(() => false);
  equal(data.has(QUICK_SHELL_TAB_ORDER_KEY), false, "nothing is left behind");

  let full = true;
  const failing = new QuickShellTabOrders(() => ({ ...storage, setItem: (key, value) => { if (full) throw new Error("quota"); storage.setItem(key, value); } }));
  failing.set("one", ["b", "a"]);
  equal([failing.order("one"), data.size], [["b", "a"], 0], "without room the order holds for the page");
  equal(failing.stamp() === null, false, "which also counts as a change");
  full = false;
  failing.set("two", ["c"]);
  equal(plain(parseTabOrders(data.get(QUICK_SHELL_TAB_ORDER_KEY))), [["one", ["b", "a"]], ["two", ["c"]]], "and is written once there is");
  for (const absent of [() => undefined, () => { throw new Error("blocked"); }]) {
    const orders = new QuickShellTabOrders(absent);
    orders.set("one", ["b"]);
    equal(orders.order("one"), ["b"], "no storage at all");
  }
}

function dragging(): void {
  const strip = { left: 100, top: 10, width: 300, height: 30 };
  const inside = (x: number, y: number) => [sortsTabsAt(strip, x, y, false), sortsTabsAt(strip, x, y, true)];
  equal(inside(200, 25), [true, true], "in the strip");
  equal([inside(200, 10 - TAB_STRIP_SLACK_PX), inside(200, 40 + TAB_STRIP_PANE_SLACK_PX)], [[false, true], [false, true]], "beside it, only a drag that sorts goes on");
  equal(inside(100 - TAB_STRIP_SLACK_PX, 25), [false, true], "at its ends too");
  equal([inside(200, 41 + TAB_STRIP_PANE_SLACK_PX), inside(200, 9 - TAB_STRIP_SLACK_PX), inside(401 + TAB_STRIP_SLACK_PX, 25)], [[false, false], [false, false], [false, false]], "too far");
  const tabs = [{ left: 100, width: 80 }, { left: 184, width: 40 }, { left: 228, width: 100 }];
  equal([0, 139, 141, 203, 205, 277, 279, 900].map((x) => tabGapAt(tabs, x)), [0, 0, 1, 1, 2, 2, 3, 3], "the middle of a tab parts two gaps");
  equal(tabGapAt([], 50), 0, "no tabs");
  const mirrored = [{ left: 228, width: 100 }, { left: 184, width: 40 }, { left: 100, width: 80 }];
  equal([900, 279, 277, 205, 203, 141, 139, 0].map((x) => tabGapAt(mirrored, x, true)), [0, 0, 1, 1, 2, 2, 3, 3], "from right to left the first tab is the rightmost");
}

try {
  for (const run of [normalization, oversized, pruning, moving, sorting, storing, dragging]) run();
  console.log("quick shell tab order tests passed");
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}
