// Quick Shell split layout — pure and DOM-free.
//
// The arrangement is a workspace split tree (workspace_model.ts) whose leaves
// name quick shells by a short key. It is compiled into one CSS box per pane
// and per divider, so the drawer places panes without ever moving them in the
// document, and a resized drawer needs no script. Nothing here knows about
// tmux: sizes are shares of the drawer.
import { QUICK_SHELL_MIN_SPLIT_PCT } from "./quick_shell_preferences";
import {
  DOCK_ZONES,
  WEIGHT_MAX,
  WEIGHT_MIN,
  leaf,
  leafEntries,
  moveLeaf,
  nodeAt,
  removeLeaf,
  split,
  splitChildSignatures,
  splitLeaf,
  splitSeamKey,
  type DockZone,
  type LeafEntry,
  type NodePath,
  type SplitDirection,
  type WorkspaceNode,
  type WorkspaceResult,
  type WorkspaceSplit,
} from "./workspace_model";

export const QUICK_SHELL_PANE_CAP = 4;
export const QUICK_SHELL_MIN_SLOT_WIDTH_PX = 260;
export const QUICK_SHELL_MIN_SLOT_HEIGHT_PX = 120;
/** Fingers need larger buttons, and the key bar takes a row of its own above the keyboard. */
export const QUICK_SHELL_TOUCH_MIN_SLOT_WIDTH_PX = 320;
export const QUICK_SHELL_TOUCH_MIN_SLOT_HEIGHT_PX = 180;
export const QUICK_SHELL_SEAM_PX = 8;
/** A layout that gave way to a smaller one needs this much more room to return. */
export const QUICK_SHELL_FIT_HYSTERESIS_PX = 20;

/** The drawer's body, and whether its panes are for fingers. */
export type DrawerSize = Readonly<{ width: number; height: number; touch?: boolean }>;
/** A CSS length: `calc(pct% + px)` of the drawer body. */
export type BoxLength = Readonly<{ pct: number; px: number }>;
export type LayoutBox = Readonly<{ left: BoxLength; top: BoxLength; width: BoxLength; height: BoxLength }>;
export type LayoutSeam = Readonly<{ path: NodePath; index: number; direction: SplitDirection; box: LayoutBox; before: LayoutBox; after: LayoutBox }>;
export type CompiledLayout = Readonly<{ panes: ReadonlyMap<string, LayoutBox>; seams: readonly LayoutSeam[] }>;
export type MoveDirection = Exclude<DockZone, "center">;
/** What the drawer has room for: the arrangement, the same with rows and columns exchanged, or one shell. */
export type LayoutFit = "tree" | "flipped" | "single";

// --- Leaves.

const SCOPE = "quick-shell";

/**
 * Short leaf keys for quick shells. A shell's own identity is a JSON string
 * that can exceed the model's label limit, and it changes when a starting shell
 * gets its session. A key outlives both, and also the shell's DOM nodes.
 */
export class QuickShellKeys {
  private readonly byShell = new Map<string, string>();
  private seq = 0;

  keyOf(shell: string): string {
    let key = this.byShell.get(shell);
    if (key === undefined) {
      key = `s${(this.seq += 1)}`;
      this.byShell.set(shell, key);
    }
    return key;
  }

  rename(from: string, to: string): void {
    const key = this.keyOf(from);
    this.byShell.delete(from);
    this.byShell.set(to, key);
  }

  prune(keep: (shell: string) => boolean): void {
    for (const shell of [...this.byShell.keys()]) if (!keep(shell)) this.byShell.delete(shell);
  }
}

export function paneLeaf(key: string): WorkspaceNode {
  return leaf({ realm: SCOPE, server: SCOPE, name: key });
}

/** The panes in reading order: left before right, top before bottom. */
export function paneKeys(tree: WorkspaceNode): readonly string[] {
  return leafEntries(tree).map((entry) => entry.leaf.session.name);
}

export function hasPane(tree: WorkspaceNode, key: string): boolean {
  return entryOf(tree, key) !== undefined;
}

function entryOf(tree: WorkspaceNode, key: string): LeafEntry | undefined {
  return leafEntries(tree).find((entry) => entry.leaf.session.name === key);
}

function mapPanes(node: WorkspaceNode, rename: (key: string) => string): WorkspaceNode {
  if (node.kind === "split") return split(node.direction, node.children.map((child) => mapPanes(child, rename)), node.weights);
  const key = rename(node.session.name);
  return key === node.session.name ? node : paneLeaf(key);
}

// --- Geometry.

const plus = (a: BoxLength, b: BoxLength): BoxLength => ({ pct: a.pct + b.pct, px: a.px + b.px });
const part = (a: BoxLength, share: number): BoxLength => ({ pct: a.pct * share, px: a.px * share });
const SEAM: BoxLength = { pct: 0, px: QUICK_SHELL_SEAM_PX };

/** Matches nested flexboxes whose children grow by weight around fixed dividers. */
export function compileLayout(tree: WorkspaceNode): CompiledLayout {
  const panes = new Map<string, LayoutBox>();
  const seams: LayoutSeam[] = [];
  const walk = (node: WorkspaceNode, path: NodePath, box: LayoutBox): void => {
    if (node.kind === "leaf") { panes.set(node.session.name, box); return; }
    const [at, size] = node.direction === "row" ? ["left", "width"] as const : ["top", "height"] as const;
    const total = node.weights.reduce((sum, weight) => sum + weight, 0);
    const free = plus(box[size], { pct: 0, px: -QUICK_SHELL_SEAM_PX * (node.children.length - 1) });
    let start = box[at];
    const boxes = node.weights.map((weight) => {
      const own: LayoutBox = { ...box, [at]: start, [size]: part(free, weight / total) };
      start = plus(plus(start, own[size]), SEAM);
      return own;
    });
    node.children.forEach((child, index) => {
      const before = boxes[index]!;
      const after = boxes[index + 1];
      walk(child, [...path, index], before);
      if (!after) return;
      seams.push({ path, index, direction: node.direction, box: { ...box, [at]: plus(before[at], before[size]), [size]: SEAM }, before, after });
    });
  };
  const none: BoxLength = { pct: 0, px: 0 };
  const whole: BoxLength = { pct: 100, px: 0 };
  walk(tree, [], { left: none, top: none, width: whole, height: whole });
  return { panes, seams };
}

export function cssLength({ pct, px }: BoxLength): string {
  return `calc(${Number(pct.toFixed(4))}% + ${Number(px.toFixed(4))}px)`;
}

export function lengthPx({ pct, px }: BoxLength, extent: number): number {
  return (extent * pct) / 100 + px;
}

// --- Fit.

const extentOf = (size: DrawerSize, direction: SplitDirection): number => (direction === "row" ? size.width : size.height);

/** The smallest pane that keeps every button in reach. */
export const leastPane = (touch = false): DrawerSize => (touch
  ? { width: QUICK_SHELL_TOUCH_MIN_SLOT_WIDTH_PX, height: QUICK_SHELL_TOUCH_MIN_SLOT_HEIGHT_PX }
  : { width: QUICK_SHELL_MIN_SLOT_WIDTH_PX, height: QUICK_SHELL_MIN_SLOT_HEIGHT_PX });

/** The smallest extent that gives every pane below `node` its minimum. */
function leastExtent(node: WorkspaceNode, direction: SplitDirection, touch?: boolean): number {
  if (node.kind === "leaf") return extentOf(leastPane(touch), direction);
  const least = node.children.map((child) => leastExtent(child, direction, touch));
  if (node.direction !== direction) return Math.max(...least);
  return least.reduce((sum, extent) => sum + extent, QUICK_SHELL_SEAM_PX * (least.length - 1));
}

const splitsAlong = (node: WorkspaceNode, direction: SplitDirection): boolean => (
  node.kind === "split" && (node.direction === direction || node.children.some((child) => splitsAlong(child, direction)))
);

/**
 * Whether every pane gets its minimum size. A direction that is not divided
 * does not count: there a pane is as large as a single shell would be.
 */
export function layoutFits(tree: WorkspaceNode, size: DrawerSize, slack = 0): boolean {
  return (["row", "column"] as const).every((direction) => fitsAlong(tree, direction, size, slack));
}

const fitsAlong = (tree: WorkspaceNode, direction: SplitDirection, size: DrawerSize, slack = 0): boolean => (
  !splitsAlong(tree, direction) || extentOf(size, direction) >= leastExtent(tree, direction, size.touch) + slack
);

export type DropRefusal = "full" | "narrow" | "low";

/** Why a drop is refused. An edit that gives no arrangement had too many panes. */
export function refusalOf(next: WorkspaceNode | undefined, size: DrawerSize): DropRefusal | undefined {
  if (!next) return "full";
  return fitsAlong(next, "row", size) ? fitsAlong(next, "column", size) ? undefined : "low" : "narrow";
}

export function flipLayout(node: WorkspaceNode): WorkspaceNode {
  return node.kind === "leaf" ? node : split(node.direction === "row" ? "column" : "row", node.children.map(flipLayout), node.weights);
}

/** The best view that the drawer has room for. `now` is the current one, which needs no slack to stay. */
export function chooseFit(tree: WorkspaceNode, size: DrawerSize, now: LayoutFit): LayoutFit {
  if (layoutFits(tree, size, now === "tree" ? 0 : QUICK_SHELL_FIT_HYSTERESIS_PX)) return "tree";
  if (layoutFits(flipLayout(tree), size, now === "single" ? QUICK_SHELL_FIT_HYSTERESIS_PX : 0)) return "flipped";
  return "single";
}

/**
 * The arrangement with shares held where every pane keeps its minimum. The
 * chosen shares stay in the tree and apply again once there is room. Expects a
 * layout that fits.
 */
export function holdMinimums(node: WorkspaceNode, size: DrawerSize): WorkspaceNode {
  if (node.kind === "leaf") return node;
  const extent = extentOf(size, node.direction) - QUICK_SHELL_SEAM_PX * (node.children.length - 1);
  const least = node.children.map((child) => leastExtent(child, node.direction, size.touch));
  const held = new Set<number>();
  const sizes = [...node.weights];
  for (let low = true; low;) {
    low = false;
    const free = extent - [...held].reduce((sum, index) => sum + least[index]!, 0);
    const weight = node.weights.reduce((sum, own, index) => (held.has(index) ? sum : sum + own), 0);
    node.weights.forEach((own, index) => { sizes[index] = held.has(index) ? least[index]! : (free * own) / weight; });
    sizes.forEach((own, index) => {
      if (held.has(index) || own >= least[index]! - 1e-6 || held.size === sizes.length - 1) return;
      held.add(index);
      low = true;
    });
  }
  const children = node.children.map((child, index) => holdMinimums(child, node.direction === "row" ? { ...size, width: sizes[index]! } : { ...size, height: sizes[index]! }));
  if (held.size === 0 && children.every((child, index) => child === node.children[index])) return node;
  return split(node.direction, children, held.size === 0 ? node.weights : sizes);
}

// --- Dividers. A divider shares out its two neighbours; the others keep theirs.

const tenth = (value: number): number => Math.round(value * 10) / 10;

/** The first neighbour's share in percent, and how far it can go. */
export function seamShare(tree: WorkspaceNode, seam: LayoutSeam, size: DrawerSize): Readonly<{ now: number; min: number; max: number }> {
  const parent = nodeAt(tree, seam.path) as WorkspaceSplit;
  const [first, second] = [parent.weights[seam.index]!, parent.weights[seam.index + 1]!];
  const now = tenth((first / (first + second)) * 100);
  const side = seam.direction === "row" ? "width" : "height";
  const extent = extentOf(size, seam.direction);
  const pair = lengthPx(seam.before[side], extent) + lengthPx(seam.after[side], extent);
  const least = (index: number): number => {
    const share = pair > 0 ? (leastExtent(parent.children[index]!, seam.direction, size.touch) / pair) * 100 : 0;
    return Math.max(QUICK_SHELL_MIN_SPLIT_PCT, Math.ceil(share * 10) / 10);
  };
  const min = least(seam.index);
  const max = tenth(100 - least(seam.index + 1));
  return min < max ? { now: Math.max(min, Math.min(max, now)), min, max } : { now, min: now, max: now };
}

/** Moves a divider. `shown` is the tree on screen, whose shares can differ where `holdMinimums` was at work. */
export function withSeamShare(tree: WorkspaceNode, shown: WorkspaceNode, path: NodePath, index: number, share: number): WorkspaceNode {
  const own = nodeAt(tree, path);
  const seen = nodeAt(shown, path);
  if (own?.kind !== "split" || seen?.kind !== "split" || index < 0 || index >= own.children.length - 1) return tree;
  const weights = [...seen.weights];
  const pair = weights[index]! + weights[index + 1]!;
  weights[index] = (pair * share) / 100;
  weights[index + 1] = pair - weights[index]!;
  return replaceAt(tree, path, split(own.direction, own.children, weights));
}

// --- Editing. Every edit returns a new tree, or undefined when it is not possible.

function replaceAt(tree: WorkspaceNode, path: NodePath, by: WorkspaceNode): WorkspaceNode {
  const [index, ...rest] = path;
  if (index === undefined || tree.kind === "leaf") return by;
  return split(tree.direction, tree.children.map((child, at) => (at === index ? replaceAt(child, rest, by) : child)), tree.weights);
}

const isWhole = (weight: number): boolean => Number.isInteger(weight) && weight >= WEIGHT_MIN && weight <= WEIGHT_MAX;

/** The model accepts whole weights only. A divider that follows the pointer needs finer ones. */
function wholeWeights(node: WorkspaceNode): WorkspaceNode {
  if (node.kind === "leaf") return node;
  const most = Math.max(...node.weights);
  const weights = node.weights.every(isWhole) ? node.weights : node.weights.map((weight) => Math.max(WEIGHT_MIN, Math.round((weight / most) * WEIGHT_MAX)));
  return split(node.direction, node.children.map(wholeWeights), weights);
}

const seamKeyOf = (node: WorkspaceSplit): string => splitSeamKey(node.direction, splitChildSignatures(node));

/** Gives the splits that an edit left alone their exact weights back. */
function exactWeights(edited: WorkspaceNode, from: WorkspaceNode): WorkspaceNode {
  const known = new Map<string, readonly number[]>();
  const learn = (node: WorkspaceNode): void => {
    if (node.kind === "leaf") return;
    known.set(seamKeyOf(node), node.weights);
    node.children.forEach(learn);
  };
  learn(from);
  const apply = (node: WorkspaceNode): WorkspaceNode => (
    node.kind === "leaf" ? node : split(node.direction, node.children.map(apply), known.get(seamKeyOf(node)) ?? node.weights)
  );
  return apply(edited);
}

/** Joins a row in a row, or a column in a column, so that dividers act on the panes beside them. */
function flatten(node: WorkspaceNode): WorkspaceNode {
  if (node.kind === "leaf") return node;
  const children: WorkspaceNode[] = [];
  const weights: number[] = [];
  node.children.forEach((child, index) => {
    const flat = flatten(child);
    const weight = node.weights[index]!;
    if (flat.kind === "leaf" || flat.direction !== node.direction) {
      children.push(flat);
      weights.push(weight);
      return;
    }
    const total = flat.weights.reduce((sum, own) => sum + own, 0);
    children.push(...flat.children);
    weights.push(...flat.weights.map((own) => (weight * own) / total));
  });
  return split(node.direction, children, weights);
}

function edit(tree: WorkspaceNode, change: (tree: WorkspaceNode) => WorkspaceResult<WorkspaceNode>): WorkspaceNode | undefined {
  const result = change(wholeWeights(tree));
  if (!result.ok || leafEntries(result.value).length > QUICK_SHELL_PANE_CAP) return undefined;
  return flatten(exactWeights(result.value, tree));
}

/** Which pane is where, without the shares. */
export function layoutShape(node: WorkspaceNode, withKeys = true): string {
  if (node.kind === "leaf") return withKeys ? node.session.name : ".";
  return `${node.direction}(${node.children.map((child) => layoutShape(child, withKeys)).join(",")})`;
}

const directionOf = (zone: MoveDirection): SplitDirection => (zone === "left" || zone === "right" ? "row" : "column");
const isBefore = (zone: MoveDirection): boolean => zone === "left" || zone === "top";

export function pairLayout(first: string, second: string, direction: SplitDirection, splitPct: number): WorkspaceNode {
  return split(direction, [paneLeaf(first), paneLeaf(second)], [splitPct, 100 - splitPct]);
}

/** A pair that nobody arranged runs along the drawer and has the stored share. */
export function followDock(tree: WorkspaceNode, direction: SplitDirection, splitPct: number): WorkspaceNode {
  const [first, second, ...more] = paneKeys(tree);
  if (first === undefined || second === undefined || more.length > 0) return tree;
  if (tree.kind === "split" && tree.direction === direction && tree.weights[0] === splitPct && tree.weights[1] === 100 - splitPct) return tree;
  return pairLayout(first, second, direction, splitPct);
}

export function swapPanes(tree: WorkspaceNode, one: string, other: string): WorkspaceNode {
  return mapPanes(tree, (key) => (key === one ? other : key === other ? one : key));
}

/** Puts a pane that is not in the arrangement in the place of one that is. */
export function replacePane(tree: WorkspaceNode, key: string, by: string): WorkspaceNode {
  return hasPane(tree, by) ? tree : mapPanes(tree, (own) => (own === key ? by : own));
}

/** The arrangement without a pane. With one pane left it is that pane's leaf; there is none without panes. */
export function withoutPane(tree: WorkspaceNode, key: string): WorkspaceNode | undefined {
  const entry = entryOf(tree, key);
  return entry ? edit(tree, (whole) => removeLeaf(whole, entry.path)) : tree;
}

/** The pane that a leaving pane gives its room to. */
export function neighbourOf(tree: WorkspaceNode, key: string): string | undefined {
  const path = entryOf(tree, key)?.path;
  if (!path || path.length === 0) return undefined;
  const { children } = nodeAt(tree, path.slice(0, -1)) as WorkspaceSplit;
  const index = path[path.length - 1]!;
  const next = children[index + 1];
  return next ? paneKeys(next)[0] : paneKeys(children[index - 1]!).at(-1);
}

/**
 * Drops `from` on `to`. An edge puts it there, whether it was on screen or not.
 * The center swaps two panes, or shows `from` in the place of `to`. Returns
 * `tree` itself when nothing changes.
 */
export function dropPane(tree: WorkspaceNode, from: string, to: string, zone: DockZone): WorkspaceNode | undefined {
  const target = entryOf(tree, to);
  if (from === to || !target) return undefined;
  const moved = entryOf(tree, from);
  if (zone === "center") return moved ? swapPanes(tree, from, to) : replacePane(tree, to, from);
  const next = edit(tree, (whole) => (moved
    ? moveLeaf(whole, moved.key, target.key, zone)
    : splitLeaf(whole, target.path, directionOf(zone), paneLeaf(from) as LeafEntry["leaf"], isBefore(zone) ? "before" : "after")));
  return next && layoutShape(next) === layoutShape(tree) ? tree : next;
}

/** The zones of `to` that can take `from`: within the pane cap, and with room for every pane. */
export function legalDropZones(tree: WorkspaceNode, from: string, to: string, size: DrawerSize): readonly DockZone[] {
  return DOCK_ZONES.filter((zone) => {
    const next = dropPane(tree, from, to, zone);
    return next !== undefined && (zone === "center" || layoutFits(next, size));
  });
}

/**
 * Moves a pane one place in a direction: past its neighbour, else out of its
 * branch, else to that whole side of the drawer. Undefined when it is there.
 */
export function movePane(tree: WorkspaceNode, key: string, toward: MoveDirection): WorkspaceNode | undefined {
  const entry = entryOf(tree, key);
  if (!entry || tree.kind === "leaf") return undefined;
  const direction = directionOf(toward);
  const before = isBefore(toward);
  for (let depth = entry.path.length - 1; depth >= 0; depth -= 1) {
    const path = entry.path.slice(0, depth);
    const parent = nodeAt(tree, path) as WorkspaceSplit;
    if (parent.direction !== direction) continue;
    const index = entry.path[depth]!;
    const children = [...parent.children];
    const weights = [...parent.weights];
    if (depth === entry.path.length - 1) {
      const other = index + (before ? -1 : 1);
      const neighbour = children[other];
      if (!neighbour) continue;
      // Shares belong to the place, as in a swap.
      children[other] = entry.leaf;
      children[index] = neighbour;
    } else {
      children[index] = withoutPane(children[index]!, key)!;
      children.splice(before ? index : index + 1, 0, entry.leaf);
      weights.splice(index, 0, weights[index]!);
    }
    return flatten(replaceAt(tree, path, split(direction, children, weights)));
  }
  if (tree.direction === direction) return undefined;
  return dockPane(withoutPane(tree, key)!, key, toward);
}

/** Puts a pane at a whole side of an arrangement that it is not in. */
export function dockPane(rest: WorkspaceNode, key: string, toward: MoveDirection): WorkspaceNode {
  const direction = directionOf(toward);
  const share = rest.kind === "split" && rest.direction === direction ? rest.children.length : 1;
  return flatten(split(direction, isBefore(toward) ? [paneLeaf(key), rest] : [rest, paneLeaf(key)], isBefore(toward) ? [1, share] : [share, 1]));
}
