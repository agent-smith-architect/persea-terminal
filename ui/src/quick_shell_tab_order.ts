// The order of the Quick Shell tabs that the operator chose, per workspace, and
// where a dragged tab lands in the strip. Kept on this device.

export const QUICK_SHELL_TAB_ORDER_KEY = "persea-quick-shell-tab-order-v1";
export const QUICK_SHELL_TAB_ORDER_MAX_SCOPES = 32;
export const QUICK_SHELL_TAB_ORDER_MAX_TABS = 64;
const MAX_NAME_CHARS = 1024;
/** Far more than any real order. Whatever is longer is not read at all, and never written. */
export const QUICK_SHELL_TAB_ORDER_MAX_CHARS = 128 * 1024;

/** Shell ids per workspace scope, the workspace that was sorted last at the end. */
export type TabOrders = ReadonlyMap<string, readonly string[]>;

function isName(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_NAME_CHARS;
}

function cleanIds(value: unknown): readonly string[] {
  return Array.isArray(value) ? [...new Set(value.filter(isName))].slice(0, QUICK_SHELL_TAB_ORDER_MAX_TABS) : [];
}

/** Leaves out whatever is not an order, and keeps the rest. */
export function parseTabOrders(raw: string | null | undefined): TabOrders {
  let byScope: unknown;
  if (raw && raw.length > QUICK_SHELL_TAB_ORDER_MAX_CHARS) return new Map();
  try { byScope = (JSON.parse(raw ?? "null") as { byScope?: unknown } | null)?.byScope; } catch { /* no order */ }
  if (!byScope || typeof byScope !== "object" || Array.isArray(byScope)) return new Map();
  const orders = Object.entries(byScope)
    .slice(-QUICK_SHELL_TAB_ORDER_MAX_SCOPES)
    .map(([scope, ids]) => [scope, cleanIds(ids)] as const)
    .filter(([scope, ids]) => isName(scope) && ids.length > 0);
  return new Map(orders);
}

/** Leaves out the oldest workspaces if the text gets too long to be read again. */
export function serializeTabOrders(orders: TabOrders): string | null {
  for (let from = 0; from < orders.size; from += 1) {
    const text = JSON.stringify({ byScope: Object.fromEntries([...orders].slice(from)) });
    if (text.length <= QUICK_SHELL_TAB_ORDER_MAX_CHARS) return text;
  }
  return null;
}

export function withTabOrder(orders: TabOrders, scope: string, ids: readonly string[]): TabOrders {
  const next = new Map(orders);
  next.delete(scope);
  const kept = cleanIds(ids);
  if (isName(scope) && kept.length > 0) next.set(scope, kept);
  return new Map([...next].slice(-QUICK_SHELL_TAB_ORDER_MAX_SCOPES));
}

/** Hands the order of a workspace to the one that its shells move to, before any that are there. */
export function withMovedTabOrder(orders: TabOrders, from: string, to: string): TabOrders {
  const moved = orders.get(from);
  if (!moved || from === to) return orders;
  const next = new Map(orders);
  next.delete(from);
  return withTabOrder(next, to, [...moved, ...(orders.get(to) ?? [])]);
}

/** Forgets shells that are gone. Returns the same map if there are none. */
export function pruneTabOrders(orders: TabOrders, isLive: (id: string) => boolean): TabOrders {
  if ([...orders.values()].every((ids) => ids.every(isLive))) return orders;
  return new Map([...orders]
    .map(([scope, ids]) => [scope, ids.filter(isLive)] as const)
    .filter(([, ids]) => ids.length > 0));
}

/**
 * The operator's order comes first, and shells it does not name follow in their
 * usual one. A shell that is still starting has no lasting id yet and stays last.
 */
export function tabOrderComparator<T extends Readonly<{ id: string; provisional: boolean }>>(
  order: readonly string[] | undefined,
  usual: (a: T, b: T) => number,
): (a: T, b: T) => number {
  const place = new Map(order?.map((id, index) => [id, index]));
  return (a, b) => {
    if (a.provisional || b.provisional) return usual(a, b);
    const [first, second] = [place.get(a.id), place.get(b.id)];
    if (first !== undefined && second !== undefined) return first - second;
    if (first === undefined && second === undefined) return usual(a, b);
    return first === undefined ? 1 : -1;
  };
}

/** Reads the storage every time, since another window of the workspace can have written to it. */
export class QuickShellTabOrders {
  /** What the storage did not take. */
  private held?: TabOrders;

  constructor(private readonly storage: () => Pick<Storage, "getItem" | "setItem" | "removeItem"> | undefined) {}

  order(scope: string): readonly string[] | undefined {
    return this.read().get(scope);
  }

  set(scope: string, ids: readonly string[]): void {
    this.write(withTabOrder(this.read(), scope, ids));
  }

  move(from: string, to: string): void {
    const orders = this.read();
    const next = withMovedTabOrder(orders, from, to);
    if (next !== orders) this.write(next);
  }

  prune(isLive: (id: string) => boolean): void {
    const orders = this.read();
    const next = pruneTabOrders(orders, isLive);
    if (next !== orders) this.write(next);
  }

  /** Changes with every change to any order, also by another window. */
  stamp(): string | null {
    if (this.held) return serializeTabOrders(this.held);
    try { return this.storage()?.getItem(QUICK_SHELL_TAB_ORDER_KEY) ?? null; } catch { return null; }
  }

  private read(): TabOrders {
    if (this.held) return this.held;
    return parseTabOrders(this.stamp());
  }

  private write(next: TabOrders): void {
    this.held = next;
    try {
      const storage = this.storage();
      if (!storage) return;
      const text = serializeTabOrders(next);
      if (text === null) storage.removeItem(QUICK_SHELL_TAB_ORDER_KEY);
      else storage.setItem(QUICK_SHELL_TAB_ORDER_KEY, text);
      this.held = undefined;
    } catch { /* The order holds until the page is left. */ }
  }
}

// --- Dragging in the strip.

type Box = Readonly<{ left: number; top: number; width: number; height: number }>;

/** How far a hand may stray from the strip before a drag stops to sort. */
export const TAB_STRIP_SLACK_PX = 16;
/** The same below the strip, where the panes begin and their top edge takes a drop. */
export const TAB_STRIP_PANE_SLACK_PX = 4;

/** Whether a drag sorts tabs here. One that already does goes on a little beside the strip. */
export function sortsTabsAt(strip: Box, x: number, y: number, sorting: boolean): boolean {
  const slack = sorting ? TAB_STRIP_SLACK_PX : 0;
  return x >= strip.left - slack && x <= strip.left + strip.width + slack
    && y >= strip.top - slack && y <= strip.top + strip.height + (sorting ? TAB_STRIP_PANE_SLACK_PX : 0);
}

/** The gap nearest to a point: 0 is in front of the first tab, and so on to the end. */
export function tabGapAt(tabs: readonly Pick<Box, "left" | "width">[], x: number, rtl = false): number {
  return tabs.filter(({ left, width }) => (rtl ? x < left + width / 2 : x > left + width / 2)).length;
}
