// Quick Shell split layout: geometry against a flexbox reference, edits, the
// pane cap, what fits, short leaf keys, and the drop zones shared with
// workspaces.
import { dockTargetAt, dockZoneAt, legalDockZoneAt } from "../src/dock_zones";
import {
  QUICK_SHELL_MIN_SLOT_HEIGHT_PX,
  QUICK_SHELL_MIN_SLOT_WIDTH_PX,
  QUICK_SHELL_PANE_CAP,
  QUICK_SHELL_SEAM_PX,
  QUICK_SHELL_TOUCH_MIN_SLOT_HEIGHT_PX,
  QUICK_SHELL_TOUCH_MIN_SLOT_WIDTH_PX,
  QuickShellKeys,
  chooseFit,
  compileLayout,
  cssLength,
  dockPane,
  dropPane,
  flipLayout,
  followDock,
  holdMinimums,
  layoutFits,
  layoutShape,
  legalDropZones,
  lengthPx,
  movePane,
  neighbourOf,
  pairLayout,
  paneKeys,
  paneLeaf,
  refusalOf,
  replacePane,
  seamShare,
  swapPanes,
  withSeamShare,
  withoutPane,
  type DrawerSize,
  type LayoutBox,
} from "../src/quick_shell_layout";
import { DOCK_ZONES, nodeAt, split, validateWorkspaceTree, type WorkspaceNode, type WorkspaceSplit } from "../src/workspace_model";

declare const process: { exitCode: number };

function equal(actual: unknown, expected: unknown, label: string): void {
  const [a, b] = [JSON.stringify(actual), JSON.stringify(expected)];
  if (a !== b) throw new Error(`${label}:\n  expected ${b}\n  got      ${a}`);
}
function ok(value: unknown, label: string): void { if (!value) throw new Error(label); }
function near(actual: number, expected: number, label: string, by = 0.01): void {
  if (!(Math.abs(actual - expected) <= by)) throw new Error(`${label}: ${actual} is not ${expected}`);
}

const row = (...children: WorkspaceNode[]): WorkspaceNode => split("row", children);
const column = (...children: WorkspaceNode[]): WorkspaceNode => split("column", children);
const [A, B, C, D] = ["a", "b", "c", "d"].map(paneLeaf) as [WorkspaceNode, WorkspaceNode, WorkspaceNode, WorkspaceNode];
const shape = (tree: WorkspaceNode | undefined): string | undefined => tree && layoutShape(tree);
const ROOMY: DrawerSize = { width: 1800, height: 1000 };

type Rect = { left: number; top: number; width: number; height: number };
const px = (box: LayoutBox, size: DrawerSize): Rect => ({
  left: lengthPx(box.left, size.width), top: lengthPx(box.top, size.height),
  width: lengthPx(box.width, size.width), height: lengthPx(box.height, size.height),
});
const nearRect = (actual: Rect, expected: Rect, label: string): void => {
  for (const side of ["left", "top", "width", "height"] as const) near(actual[side], expected[side], `${label} ${side}`);
};

// What a browser does with nested flexboxes: fixed dividers, the rest by weight.
function flexbox(tree: WorkspaceNode, rect: Rect): { panes: Record<string, Rect>; seams: Rect[] } {
  if (tree.kind === "leaf") return { panes: { [tree.session.name]: rect }, seams: [] };
  const out: { panes: Record<string, Rect>; seams: Rect[] } = { panes: {}, seams: [] };
  const isRow = tree.direction === "row";
  const free = (isRow ? rect.width : rect.height) - QUICK_SHELL_SEAM_PX * (tree.children.length - 1);
  const total = tree.weights.reduce((sum, weight) => sum + weight, 0);
  let at = isRow ? rect.left : rect.top;
  tree.children.forEach((child, index) => {
    const size = (free * tree.weights[index]!) / total;
    const inner = flexbox(child, isRow ? { ...rect, left: at, width: size } : { ...rect, top: at, height: size });
    Object.assign(out.panes, inner.panes);
    out.seams.push(...inner.seams);
    at += size;
    if (index === tree.children.length - 1) return;
    out.seams.push(isRow ? { ...rect, left: at, width: QUICK_SHELL_SEAM_PX } : { ...rect, top: at, height: QUICK_SHELL_SEAM_PX });
    at += QUICK_SHELL_SEAM_PX;
  });
  return out;
}

// Repeatable random numbers, so that a failure can be looked into.
let state = 7;
const random = (below: number): number => { state = (state * 48271) % 2147483647; return state % below; };
function randomTree(keys: readonly string[], direction: "row" | "column" = random(2) ? "row" : "column"): WorkspaceNode {
  if (keys.length === 1) return paneLeaf(keys[0]!);
  const cuts = new Set([1 + random(keys.length - 1), 1 + random(keys.length - 1)]);
  const at = [0, ...[...cuts].sort(), keys.length];
  const children = at.slice(1).map((end, index) => randomTree(keys.slice(at[index], end), direction === "row" ? "column" : "row"));
  return split(direction, children, children.map(() => 1 + random(1000) / 10));
}

function geometry(): void {
  for (let round = 0; round < 400; round += 1) {
    const tree = randomTree(["a", "b", "c", "d"].slice(0, 2 + random(3)));
    const layout = compileLayout(tree);
    // One compiled layout holds at every size of the drawer.
    for (const size of [{ width: 700, height: 400 }, { width: 1333, height: 777 }]) {
      const expected = flexbox(tree, { left: 0, top: 0, ...size });
      equal([...layout.panes.keys()], Object.keys(expected.panes), "every pane has a box, in reading order");
      for (const [key, box] of layout.panes) nearRect(px(box, size), expected.panes[key]!, `${layoutShape(tree)} pane ${key}`);
      equal(layout.seams.length, expected.seams.length, "one divider per seam");
      layout.seams.forEach((seam, index) => nearRect(px(seam.box, size), expected.seams[index]!, `${layoutShape(tree)} divider ${index}`));
    }
    equal(layout.seams.length, layout.panes.size - 1, "panes and dividers");
  }
  const nested = compileLayout(row(A, column(B, C)));
  equal(cssLength(nested.panes.get("a")!.width), "calc(50% + -4px)", "half without its part of the divider");
  equal(cssLength(nested.panes.get("c")!.left), "calc(50% + 4px)", "right column");
  equal(cssLength(nested.panes.get("c")!.top), "calc(50% + 4px)", "lower right");
  equal(nested.seams.map((seam) => [seam.path, seam.index, seam.direction]), [[[1], 0, "column"], [[], 0, "row"]].reverse(), "dividers from the outside in");
  equal(cssLength(compileLayout(A).panes.get("a")!.width), "calc(100% + 0px)", "one pane fills the drawer");
}

function edits(): void {
  // A tab from the strip onto the only pane.
  equal(DOCK_ZONES.map((zone) => shape(dropPane(A, "b", "a", zone))), ["row(b,a)", "row(a,b)", "column(b,a)", "column(a,b)", "b"], "a tab onto one pane");
  // Up to four, nested.
  equal(shape(dropPane(row(A, B), "c", "b", "bottom")), "row(a,column(b,c))", "a third pane below the second");
  equal(shape(dropPane(row(A, B), "c", "a", "right")), "row(a,c,b)", "a third pane joins the row");
  equal(shape(dropPane(row(A, column(B, C)), "d", "a", "top")), "row(column(d,a),column(b,c))", "a grid of four");
  const four = row(column(D, A), column(B, C));
  for (const zone of ["left", "right", "top", "bottom"] as const) equal(dropPane(four, "e", "b", zone), undefined, `no fifth pane at ${zone}`);
  equal(shape(dropPane(four, "e", "b", "center")), "row(column(d,a),column(e,c))", "a fifth shell takes a place");
  equal(QUICK_SHELL_PANE_CAP, 4, "cap");
  // A pane that is on screen.
  equal(shape(dropPane(four, "d", "c", "right")), "row(a,column(b,row(c,d)))", "a pane beside another one");
  equal(shape(dropPane(four, "d", "c", "center")), "row(column(c,a),column(b,d))", "two panes swap");
  equal(dropPane(four, "d", "d", "left"), undefined, "a pane onto itself");
  equal(dropPane(four, "d", "gone", "left"), undefined, "onto a pane that is gone");
  // A drop that changes nothing leaves the sizes alone.
  const uneven = split("row", [A, B], [70.3, 29.7]);
  ok(dropPane(uneven, "a", "b", "left") === uneven, "already there");
  equal((dropPane(uneven, "c", "b", "bottom") as WorkspaceSplit).weights.length, 2, "the row keeps two places");
  // Splits that an edit does not touch keep their exact sizes.
  const fine = split("row", [split("column", [A, B], [61.3, 38.7]), C], [44.4, 55.6]);
  equal((nodeAt(dropPane(fine, "d", "c", "bottom")!, [0]) as WorkspaceSplit).weights, [61.3, 38.7], "exact weights survive elsewhere");
  equal((swapPanes(fine, "a", "c") as WorkspaceSplit).weights, [44.4, 55.6], "a swap leaves sizes with their places");
  // Equal panes stay equal when another one joins.
  const three = dropPane(split("row", [A, B], [50, 50]), "c", "b", "right") as WorkspaceSplit;
  ok(three.weights.every((weight) => weight === three.weights[0]), "three equal panes");
  // A row in a row is one row.
  equal(shape(withoutPane(row(A, column(row(B, C), D)), "d")), "row(a,b,c)", "a branch that is left alone joins its parent");

  equal(shape(withoutPane(row(A, column(B, C)), "b")), "row(a,c)", "the branch closes");
  equal(shape(withoutPane(row(A, B), "b")), "a", "one pane is left");
  equal(withoutPane(A, "a"), undefined, "none is left");
  equal(shape(withoutPane(row(A, B), "x")), "row(a,b)", "a pane that is not there");
  equal(["a", "b", "c", "d"].map((key) => neighbourOf(row(A, column(B, C), D), key)), ["b", "c", "b", "c"], "who gets the room");
  equal(neighbourOf(A, "a"), undefined, "alone");
  equal(shape(replacePane(row(A, B), "b", "c")), "row(a,c)", "replace");
  equal(shape(replacePane(row(A, B), "b", "a")), "row(a,b)", "no shell shows twice");
  equal(shape(flipLayout(row(A, column(B, C)))), "column(a,row(b,c))", "rows and columns exchanged");

  // Random edits keep the invariants of the workspace model.
  for (let round = 0; round < 600; round += 1) {
    const keys = ["a", "b", "c", "d"];
    let tree = randomTree(keys.slice(0, 2 + random(3)));
    for (let step = 0; step < 6; step += 1) {
      const from = keys[random(4)]!;
      const present = paneKeys(tree);
      const to = present[random(present.length)]!;
      const next = random(4) === 0 && tree.kind === "split"
        ? (["left", "right", "top", "bottom"] as const).map((side) => movePane(tree, to, side)).find(Boolean)
        : random(5) === 0 && present.length > 2 ? withoutPane(tree, to) : dropPane(tree, from, to, DOCK_ZONES[random(5)]!);
      if (!next) continue;
      const whole = JSON.parse(JSON.stringify(next, (key, value) => (key === "weights" ? value.map(() => 1) : value))) as WorkspaceNode;
      const verdict = validateWorkspaceTree(whole);
      ok(verdict.ok, `${layoutShape(tree)} -> ${layoutShape(next)}: ${JSON.stringify(verdict)}`);
      ok(paneKeys(next).length <= QUICK_SHELL_PANE_CAP, "cap");
      for (const seam of compileLayout(next).seams) {
        const parent = nodeAt(next, seam.path) as WorkspaceSplit;
        ok(parent.weights.every((weight) => weight > 0) && parent.children.every((child) => child.kind === "leaf" || child.direction !== parent.direction), `flat: ${layoutShape(next)}`);
      }
      tree = next;
    }
  }
}

function moves(): void {
  const go = (tree: WorkspaceNode, key: string) => (["left", "right", "top", "bottom"] as const).map((side) => shape(movePane(tree, key, side)));
  equal(go(row(A, B), "a"), [undefined, "row(b,a)", "column(a,b)", "column(b,a)"], "the left one of two");
  equal(go(column(A, B), "b"), ["row(b,a)", "row(a,b)", "column(b,a)", undefined], "the lower one of two");
  equal(go(row(A, B, C), "b"), ["row(b,a,c)", "row(a,c,b)", "column(b,row(a,c))", "column(row(a,c),b)"], "the middle of three");
  equal(go(row(A, column(B, C)), "a"), [undefined, "row(column(b,c),a)", "column(a,b,c)", "column(b,c,a)"], "past a column, or into it");
  equal(go(row(A, column(B, C)), "c"), ["row(a,c,b)", "row(a,b,c)", "row(a,column(c,b))", "column(row(a,b),c)"], "out of its column");
  equal(go(column(row(A, B), C), "a"), ["row(a,column(b,c))", "column(row(b,a),c)", "column(a,b,c)", "column(b,a,c)"], "to the whole side");
  equal(go(A, "a"), [undefined, undefined, undefined, undefined], "a single pane");
  const uneven = split("row", [A, B], [70, 30]);
  equal((movePane(uneven, "a", "right") as WorkspaceSplit).weights, [70, 30], "sizes belong to the place");
  // A pane from outside goes to a whole side, with a share like the others.
  const docked = (rest: WorkspaceNode) => (["left", "right", "top", "bottom"] as const).map((side) => shape(dockPane(rest, "d", side)));
  equal(docked(A), ["row(d,a)", "row(a,d)", "column(d,a)", "column(a,d)"], "beside one pane");
  equal(docked(row(A, B)), ["row(d,a,b)", "row(a,b,d)", "column(d,row(a,b))", "column(row(a,b),d)"], "beside a row");
  equal(docked(column(row(A, B), C)), ["row(d,column(row(a,b),c))", "row(column(row(a,b),c),d)", "column(d,row(a,b),c)", "column(row(a,b),c,d)"], "beside a nested one");
  for (const [rest, side, share] of [[row(A, B, C), "right", 0.25], [row(A, B), "left", 1 / 3], [row(A, B), "top", 0.5]] as const) {
    const { children, weights } = dockPane(rest, "d", side) as WorkspaceSplit;
    const at = children.findIndex((child) => layoutShape(child) === "d");
    near(weights[at]! / weights.reduce((sum, weight) => sum + weight, 0), share, `the share at the ${side}`);
  }
  const wideFirst = dockPane(split("row", [A, B], [70, 30]), "d", "right") as WorkspaceSplit;
  near(wideFirst.weights[0]! / wideFirst.weights[1]!, 70 / 30, "the others keep their shares among themselves");
  // Every arrangement of two and three panes can be reached with moves alone.
  for (const [start, total] of [[row(A, B), 4], [row(A, B, C), 6 * 6]] as const) {
    const seen = new Map([[layoutShape(start), start]]);
    for (const tree of seen.values()) {
      for (const key of paneKeys(tree)) for (const side of ["left", "right", "top", "bottom"] as const) {
        const next = movePane(tree, key, side);
        if (next && !seen.has(layoutShape(next))) seen.set(layoutShape(next), next);
      }
    }
    equal(seen.size, total, `arrangements of ${paneKeys(start).length}`);
  }
}

function fit(): void {
  const [w, h, gap] = [QUICK_SHELL_MIN_SLOT_WIDTH_PX, QUICK_SHELL_MIN_SLOT_HEIGHT_PX, QUICK_SHELL_SEAM_PX];
  equal([w, h, gap], [260, 120, 8], "smallest pane");
  const [wide, tall] = [2 * w + gap, 2 * h + gap];
  ok(layoutFits(row(A, B), { width: wide, height: 100 }), "a low drawer can still be split side by side");
  ok(!layoutFits(row(A, B), { width: wide - 1, height: 900 }), "too narrow");
  ok(!layoutFits(row(A, column(B, C)), { width: wide, height: tall - 1 }), "the nested column counts");
  ok(layoutFits(row(A, column(B, C)), { width: wide, height: tall }), "just enough");
  const pair = column(A, B);
  equal(chooseFit(pair, { width: 1000, height: tall }, "tree"), "tree", "just enough");
  equal(chooseFit(pair, { width: 1000, height: tall - 1 }, "tree"), "flipped", "turned before it collapses");
  equal(chooseFit(pair, { width: 1000, height: tall + 19 }, "flipped"), "flipped", "a few pixels do not turn it back");
  equal(chooseFit(pair, { width: 1000, height: tall + 20 }, "flipped"), "tree", "enough again");
  equal(chooseFit(pair, { width: wide - 1, height: tall - 1 }, "tree"), "single", "neither");
  equal(chooseFit(pair, { width: wide + 19, height: tall - 1 }, "single"), "single", "a few pixels do not bring it back");
  equal(chooseFit(pair, { width: wide + 20, height: tall - 1 }, "single"), "flipped", "turned from alone");
  equal(chooseFit(pair, { width: wide, height: tall - 1 }, "flipped"), "flipped", "stays turned");

  // Only zones with room are offered.
  equal(legalDropZones(A, "b", "a", ROOMY), ["left", "right", "top", "bottom", "center"], "room on all sides");
  equal(legalDropZones(A, "b", "a", { width: wide - 1, height: 500 }), ["top", "bottom", "center"], "too narrow for side by side");
  equal(legalDropZones(A, "b", "a", { width: 900, height: tall - 1 }), ["left", "right", "center"], "too low for a stack");
  equal(legalDropZones(row(column(A, B), column(C, D)), "e", "a", ROOMY), ["center"], "no fifth pane");
  equal(legalDropZones(row(A, B), "a", "b", { width: 700, height: tall - 1 }), ["left", "right", "center"], "a pane on screen");
  equal(legalDropZones(A, "a", "a", ROOMY), [], "onto itself");
  equal(legalDropZones(row(A, B), "a", "b", { width: wide - 1, height: tall - 1 }), ["center"], "a pair without room for two offers no edge, not even the one it has");

  // Why a zone is refused, in the order in which the drawer says it.
  equal(refusalOf(row(A, B), { width: wide, height: 60 }), undefined, "a direction that is not divided needs no room");
  equal(refusalOf(row(A, B), { width: wide - 1, height: 900 }), "narrow", "too narrow");
  equal(refusalOf(column(A, B), { width: 100, height: tall - 1 }), "low", "too low");
  equal(refusalOf(column(row(A, B), C), { width: wide - 1, height: tall - 1 }), "narrow", "both: the width first");
  equal(refusalOf(row(A, column(B, C)), { width: wide, height: tall - 1 }), "low", "a nested column");
  equal(refusalOf(dropPane(row(column(A, B), column(C, D)), "e", "a", "left"), ROOMY), "full", "a fifth pane, whatever the room");
  for (let round = 0; round < 200; round += 1) {
    const tree = randomTree(["a", "b", "c", "d"].slice(0, 2 + random(3)));
    const size = { width: 200 + random(1100), height: 100 + random(600) };
    equal(refusalOf(tree, size) === undefined, layoutFits(tree, size), `${layoutShape(tree)} in ${size.width} x ${size.height}`);
  }
  // Four edges in the drawers that a small laptop opens.
  equal(legalDropZones(A, "b", "a", { width: 530, height: 698 }), [...DOCK_ZONES], "at the side");
  equal(legalDropZones(A, "b", "a", { width: 1280, height: 249 }), [...DOCK_ZONES], "at the bottom");

  // Panes for fingers are larger, wherever a size counts.
  const [tw, th] = [QUICK_SHELL_TOUCH_MIN_SLOT_WIDTH_PX, QUICK_SHELL_TOUCH_MIN_SLOT_HEIGHT_PX];
  equal([tw, th], [320, 180], "smallest pane for fingers");
  const touch = { width: 2 * tw + gap, height: 2 * th + gap, touch: true };
  ok(layoutFits(row(A, column(B, C)), touch), "just enough for fingers");
  equal([refusalOf(row(A, B), { ...touch, width: touch.width - 1 }), refusalOf(column(A, B), { ...touch, height: touch.height - 1 })], ["narrow", "low"], "one pixel less is not");
  equal(legalDropZones(A, "b", "a", { width: 530, height: 249, touch: true }), ["center"], "a drawer that only a mouse can split");
  const least = compileLayout(holdMinimums(split("row", [A, B], [5, 95]), { ...touch, width: 1000 })).panes;
  near(px(least.get("a")!, { width: 1000, height: 400 }).width, tw, "a held pane for fingers");
  near(seamShare(row(A, B), compileLayout(row(A, B)).seams[0]!, { ...touch, width: 1008 }).min, 32, "and its divider stops there", 0.1);

  // Chosen sizes give way to the minimum, and come back with the room.
  const uneven = split("column", [A, B], [80, 20]);
  ok(holdMinimums(uneven, { width: 600, height: 1200 }) === uneven, "nothing to hold");
  const held = compileLayout(holdMinimums(uneven, { width: 600, height: 600 })).panes;
  near(px(held.get("b")!, { width: 600, height: 600 }).height, h, "the small pane keeps its minimum");
  near(px(held.get("a")!, { width: 600, height: 600 }).height, 600 - gap - h, "the other one gives way");
  for (let round = 0; round < 400; round += 1) {
    const tree = randomTree(["a", "b", "c", "d"].slice(0, 2 + random(3)));
    const size = { width: 530 + random(900), height: 250 + random(700) };
    if (!layoutFits(tree, size)) continue;
    const layout = compileLayout(holdMinimums(tree, size));
    for (const [key, box] of layout.panes) {
      const rect = px(box, size);
      ok(rect.width >= w - 0.01 || Math.abs(rect.width - size.width) < 0.01, `${layoutShape(tree)} ${key} width ${rect.width}`);
      ok(rect.height >= h - 0.01 || Math.abs(rect.height - size.height) < 0.01, `${layoutShape(tree)} ${key} height ${rect.height}`);
    }
    // No divider can push a pane below its minimum, however deep it sits.
    layout.seams.forEach((seam) => {
      const shown = holdMinimums(tree, size);
      const { min, max, now } = seamShare(shown, seam, size);
      ok(min <= now && now <= max, `${layoutShape(tree)} divider ${min} ${now} ${max}`);
      for (const share of [min, max]) {
        const moved = withSeamShare(tree, shown, seam.path, seam.index, share);
        const least = compileLayout(holdMinimums(moved, size));
        const side = seam.direction === "row" ? "width" : "height";
        const again = least.seams.find((other) => JSON.stringify([other.path, other.index]) === JSON.stringify([seam.path, seam.index]))!;
        const extent = seam.direction === "row" ? size.width : size.height;
        near(lengthPx(again.before[side], extent) + lengthPx(again.after[side], extent), lengthPx(seam.before[side], extent) + lengthPx(seam.after[side], extent), "a divider only shares out its neighbours", 1);
      }
    });
  }
}

function dividers(): void {
  const size = { width: 1000 + 2 * QUICK_SHELL_SEAM_PX, height: 800 };
  const tree = split("row", [A, B, C], [50, 25, 25]);
  const [first, second] = compileLayout(tree).seams;
  equal(seamShare(tree, first!, { ...size, width: 1616 }), { now: 66.7, min: 21.7, max: 78.3 }, "a share of the two neighbours");
  const moved = withSeamShare(tree, tree, second!.path, second!.index, 60) as WorkspaceSplit;
  equal(moved.weights, [50, 30, 20], "the first pane keeps its size");
  equal((withSeamShare(moved, moved, [], 1, 50) as WorkspaceSplit).weights, [50, 25, 25], "equal again");
  ok(withSeamShare(tree, tree, [0], 0, 50) === tree, "no such divider");
  ok(withSeamShare(tree, tree, [], 2, 50) === tree, "no divider after the last pane");
  // The turned view has the same dividers.
  equal(shape(withSeamShare(tree, flipLayout(tree), [], 0, 50)), "row(a,b,c)", "a turned layout keeps its direction");

  // A pair that nobody arranged runs along the drawer.
  const pair = pairLayout("a", "b", "row", 61.5);
  equal((pair as WorkspaceSplit).weights, [61.5, 38.5], "the stored share");
  ok(followDock(pair, "row", 61.5) === pair, "nothing to do");
  const turned = followDock(swapPanes(pair, "a", "b"), "column", 50) as WorkspaceSplit;
  equal([layoutShape(turned), turned.weights], ["column(b,a)", [50, 50]], "a swapped pair turns with the dock");
  equal(shape(followDock(row(A, B, C), "column", 50)), "row(a,b,c)", "three panes stay");
}

function keys(): void {
  const shell = (n: number): string => JSON.stringify(["realm-with-a-long-name", "server-with-a-long-name", `$${n}`, "x".repeat(120), 1_700_000_000 + n]);
  const own = new QuickShellKeys();
  const [one, two] = [own.keyOf(shell(1)), own.keyOf(shell(2))];
  ok(one !== two && own.keyOf(shell(1)) === one, "one key per shell");
  ok(shell(1).length > 128 && one.length <= 8, "short, whatever the identity looks like");
  equal(validateWorkspaceTree(row(paneLeaf(shell(1)), A)).ok, false, "the identity itself is no leaf name");
  equal(validateWorkspaceTree(row(paneLeaf(one), paneLeaf(two))).ok, true, "a key is");
  // A starting shell gets its session under the same key.
  const starting = own.keyOf("starting:3");
  own.rename("starting:3", shell(3));
  equal(own.keyOf(shell(3)), starting, "renamed");
  ok(own.keyOf("starting:3") !== starting, "the old name is free");
  own.prune((id) => id === shell(1));
  equal(own.keyOf(shell(1)), one, "kept");
  ok(own.keyOf(shell(2)) !== two, "a key is never used twice");
}

function zones(): void {
  const rect = { left: 100, top: 50, width: 400, height: 200 };
  const at = (rx: number, ry: number) => dockZoneAt(rect, rect.left + rx * rect.width, rect.top + ry * rect.height);
  equal([at(0.1, 0.5), at(0.9, 0.5), at(0.5, 0.1), at(0.5, 0.9), at(0.5, 0.5)], [...DOCK_ZONES], "edges and center");
  equal([at(0.25, 0.25), at(0.75, 0.75), at(0.249, 0.5), at(0.5, 0.751)], ["center", "center", "left", "bottom"], "the edge band is a quarter");
  equal([at(0, 0), at(1, 1), at(0.1, 0.05), at(0.95, 0.9)], ["left", "right", "top", "right"], "corners go to the nearer edge, sides first");
  equal([at(-0.01, 0.5), at(1.01, 0.5), at(0.5, -0.01), at(0.5, 1.01)], [undefined, undefined, undefined, undefined], "outside");
  equal(dockZoneAt({ ...rect, width: 0 }, 100, 60), undefined, "a pane without a size");
  const legal = (...allowed: string[]) => legalDockZoneAt(rect, 120, 150, (zone) => allowed.includes(zone));
  equal([legal("left", "center"), legal("center"), legal("right"), legal()], ["left", "center", undefined, undefined], "an edge without room gives way to the center");

  // Where a refusal shows, an edge without room keeps the pointer.
  const target = (rx: number, ry: number, ...allowed: string[]) => {
    const hit = dockTargetAt(rect, rect.left + rx * rect.width, rect.top + ry * rect.height, (zone) => allowed.includes(zone));
    return hit && `${hit.legal ? "" : "no "}${hit.zone}`;
  };
  equal([target(0.05, 0.5, "left", "center"), target(0.05, 0.5, "center"), target(0.05, 0.5)], ["left", "no left", "no left"], "never the center instead");
  equal([target(0.5, 0.5, "center"), target(0.5, 0.5, "left")], ["center", "no center"], "the center itself");
  equal([target(0.05, 0.1, "top"), target(0.05, 0.9, "bottom"), target(0.05, 0.1, "bottom")], ["top", "bottom", "no left"], "from a side to the other edge of its corner");
  equal([target(0.1, 0.05, "left"), target(0.9, 0.05, "right"), target(0.9, 0.95, "left")], ["left", "right", "no bottom"], "from above or below too");
  equal([target(0.05, 0.1, "left", "top"), target(0.05, 0.3, "top")], ["left", "no left"], "only where the nearer edge has no room, and only in the corner");
  equal([target(-0.01, 0.5, "left"), dockTargetAt({ ...rect, height: 0 }, 110, 50, () => true)], [undefined, undefined], "outside, or without a size");
}

try {
  for (const run of [geometry, edits, moves, fit, dividers, keys, zones]) run();
  console.log("quick shell layout tests passed");
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}
