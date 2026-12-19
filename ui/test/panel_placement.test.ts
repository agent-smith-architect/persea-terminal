import {
  SHIFT_ADVANTAGE_THRESHOLD,
  chooseAutoShift,
  claimSide,
  estimatePanelWidthPx,
  hiddenShare,
  placeOnOpen,
  sideAvoiding,
  type HorizontalSide,
  type SidePanelAdapter,
} from "../src/panel_placement";

const assert = {
  equal<T>(actual: T, expected: T, message?: string): void {
    if (actual !== expected) throw new Error(message ?? `${String(actual)} !== ${String(expected)}`);
  },
  ok(cond: unknown, message?: string): void {
    if (!cond) throw new Error(message ?? "assertion failed");
  },
  closeTo(actual: number, expected: number, eps = 1e-9, message?: string): void {
    if (Math.abs(actual - expected) > eps) {
      throw new Error(message ?? `${actual} is not within ${eps} of ${expected}`);
    }
  },
};

type RecordedPanel = SidePanelAdapter & {
  moves: HorizontalSide[];
  dismisses: number;
};

function makePanel(id: string, open: boolean, currentSide: HorizontalSide | undefined): RecordedPanel {
  let isOpen = open;
  let side = currentSide;
  const moves: HorizontalSide[] = [];
  let dismisses = 0;
  return {
    id,
    moves,
    get dismisses() { return dismisses; },
    isOpen: () => isOpen,
    side: () => side,
    moveTo(next: HorizontalSide) {
      side = next;
      moves.push(next);
    },
    dismiss() {
      isOpen = false;
      dismisses += 1;
    },
  };
}

// 1. hiddenShare basics and edge cases.
{
  assert.equal(hiddenShare({ left: 0, width: 0 }, 400, 1200, "right"), 0);
  assert.equal(hiddenShare({ left: 0, width: -100 }, 400, 1200, "left"), 0);
  assert.equal(hiddenShare({ left: 0, width: 600 }, 0, 1200, "right"), 0);
  assert.equal(hiddenShare({ left: 0, width: 600 }, 400, 0, "left"), 0);
  assert.equal(hiddenShare({ left: Number.NaN, width: 600 }, 400, 1200, "left"), 0);

  assert.closeTo(hiddenShare({ left: 0, width: 600 }, 600, 1200, "left"), 1);
  assert.closeTo(hiddenShare({ left: 0, width: 600 }, 600, 1200, "right"), 0);
  assert.closeTo(hiddenShare({ left: 400, width: 400 }, 600, 1200, "left"), 0.5);
  assert.closeTo(hiddenShare({ left: 400, width: 400 }, 600, 1200, "right"), 0.5);
  assert.closeTo(hiddenShare({ left: -100, width: 500 }, 1000, 800, "left"), 0.8);
}

// 2. estimatePanelWidthPx matches CSS clamp(minPx, pct%, maxVwRatio * vw).
{
  assert.equal(estimatePanelWidthPx(50, 320, 0.85, 0), 0);
  assert.equal(estimatePanelWidthPx(50, 320, 0.85, -100), 0);
  assert.equal(estimatePanelWidthPx(50, 320, 0.85, 1200), 600);
  assert.equal(estimatePanelWidthPx(20, 320, 0.85, 1000), 320); // minPx floor
  assert.equal(estimatePanelWidthPx(95, 320, 0.85, 1000), 850); // maxVwRatio ceiling
  assert.equal(estimatePanelWidthPx(50, 420, 0.85, 450), 382.5); // ceiling beats minPx on narrow viewport
}

// 3. sideAvoiding layout table (vw = 1200).
{
  const vw = 1200;
  // 50/50 two-column layout with 50% panel
  assert.equal(sideAvoiding({ left: 0, width: 600 }, 600, vw), "right");
  assert.equal(sideAvoiding({ left: 600, width: 600 }, 600, vw), "left");

  // 2x2 grid (top & bottom rows share horizontal rects)
  assert.equal(sideAvoiding({ left: 0, width: 600 }, 540, vw), "right");
  assert.equal(sideAvoiding({ left: 600, width: 600 }, 540, vw), "left");

  // 3-column layout: outer panes shift opposite; middle column stays put
  assert.equal(sideAvoiding({ left: 0, width: 400 }, 480, vw), "right");
  assert.equal(sideAvoiding({ left: 400, width: 400 }, 480, vw), undefined);
  assert.equal(sideAvoiding({ left: 400, width: 400 }, 600, vw), undefined);
  assert.equal(sideAvoiding({ left: 800, width: 400 }, 480, vw), "left");

  // 70/30 layout (wide left 840px, narrow right 360px)
  assert.equal(sideAvoiding({ left: 0, width: 840 }, 600, vw), "right");
  assert.equal(sideAvoiding({ left: 840, width: 360 }, 600, vw), "left");
  assert.equal(sideAvoiding({ left: 0, width: 840 }, 360, vw), "right");
  assert.equal(sideAvoiding({ left: 840, width: 360 }, 360, vw), "left");

  // Stacked rows (full width) and single/zoomed pane stay put
  assert.equal(sideAvoiding({ left: 0, width: 1200 }, 600, vw), undefined);
  assert.equal(sideAvoiding({ left: 0, width: 1200 }, 420, vw), undefined);

  // Panel >= 85% viewport width disables avoidance even on outer panes
  assert.equal(sideAvoiding({ left: 0, width: 400 }, vw * 0.85, vw), undefined);
  assert.equal(sideAvoiding({ left: 800, width: 400 }, vw * 0.9, vw), undefined);
  assert.equal(sideAvoiding({ left: 800, width: 400 }, vw * 0.84, vw), "left");
}

// 4. Exact 25 percentage-point boundary.
{
  assert.equal(SHIFT_ADVANTAGE_THRESHOLD, 0.25);

  // Contained pane: vw = 1200, panelWidth = 400 (right edge panel covers [800, 1200]).
  // pane = [500, 900] -> hLeft = 0, hRight = 100/400 = 0.25 -> "left"
  assert.equal(sideAvoiding({ left: 500, width: 400 }, 400, 1200), "left");
  // pane = [499.6, 899.6] -> hLeft = 0, hRight = 99.6/400 = 0.249 -> undefined
  assert.equal(sideAvoiding({ left: 499.6, width: 400 }, 400, 1200), undefined);

  // Mirrored left-side boundary: left panel covers [0, 400].
  // pane = [300, 700] -> hLeft = 100/400 = 0.25, hRight = 0 -> "right"
  assert.equal(sideAvoiding({ left: 300, width: 400 }, 400, 1200), "right");
  // pane = [300.4, 700.4] -> hLeft = 99.6/400 = 0.249, hRight = 0 -> undefined
  assert.equal(sideAvoiding({ left: 300.4, width: 400 }, 400, 1200), undefined);

  // Partially hidden on both sides (pane contained inside viewport):
  // vw = 1000, panelWidth = 600 (left [0, 600], right [400, 1000]), pane width = 800.
  assert.equal(sideAvoiding({ left: 200, width: 800 }, 600, 1000), "left"); // 0.75 - 0.5 = 0.25
  assert.equal(sideAvoiding({ left: 199.6, width: 800 }, 600, 1000), undefined); // 0.7495 - 0.5005 = 0.249
  assert.equal(sideAvoiding({ left: 0, width: 800 }, 600, 1000), "right"); // 0.75 - 0.5 = 0.25
  assert.equal(sideAvoiding({ left: 0.4, width: 800 }, 600, 1000), undefined); // 0.7495 - 0.5005 = 0.249
}

// 5. Strict 4-step placeOnOpen order.
{
  const vw = 1200;
  // Step 1 wins over occupiedSides, anchorClientX, and homeSide:
  // Narrow right pane with link click right of center must still open on the left.
  assert.equal(
    placeOnOpen({
      pane: { left: 840, width: 360 },
      panelWidthPx: 540,
      viewportWidth: vw,
      occupiedSides: new Set<HorizontalSide>(["left"]),
      anchorClientX: 1050,
      homeSide: "right",
    }),
    "left",
  );

  // Step 2 wins over anchorClientX and homeSide when pane avoidance is indeterminate.
  assert.equal(
    placeOnOpen({
      pane: { left: 0, width: vw },
      panelWidthPx: 540,
      viewportWidth: vw,
      occupiedSides: new Set<HorizontalSide>(["right"]),
      anchorClientX: 950, // would pick left
      homeSide: "right",
    }),
    "left",
  );
  assert.equal(
    placeOnOpen({
      pane: { left: 0, width: vw },
      panelWidthPx: 540,
      viewportWidth: vw,
      occupiedSides: new Set<HorizontalSide>(["left"]),
      anchorClientX: 250, // would pick right
      homeSide: "left",
    }),
    "right",
  );

  // When both sides are occupied, fall through to Step 3 (anchor).
  assert.equal(
    placeOnOpen({
      pane: { left: 0, width: vw },
      panelWidthPx: 540,
      viewportWidth: vw,
      occupiedSides: new Set<HorizontalSide>(["left", "right"]),
      anchorClientX: 200,
      homeSide: "left",
    }),
    "right",
  );

  // Step 3: anchor >= 5% from center beats homeSide; inside deadzone falls back to homeSide.
  assert.equal(
    placeOnOpen({
      panelWidthPx: 540,
      viewportWidth: vw,
      anchorClientX: 540, // exactly -5% from 600
      homeSide: "left",
    }),
    "right",
  );
  assert.equal(
    placeOnOpen({
      panelWidthPx: 540,
      viewportWidth: vw,
      anchorClientX: 660, // exactly +5% from 600
      homeSide: "right",
    }),
    "left",
  );
  assert.equal(
    placeOnOpen({
      panelWidthPx: 540,
      viewportWidth: vw,
      anchorClientX: 541, // inside 5% deadzone
      homeSide: "left",
    }),
    "left",
  );
  assert.equal(
    placeOnOpen({
      panelWidthPx: 540,
      viewportWidth: vw,
      anchorClientX: Number.NaN,
      homeSide: "right",
    }),
    "right",
  );

  // Step 4: fallback to homeSide.
  assert.equal(
    placeOnOpen({
      panelWidthPx: 540,
      viewportWidth: vw,
      homeSide: "left",
    }),
    "left",
  );
}

// 6. claimSide in "open" and "move" modes.
{
  // "open" dismisses conflicting sibling, ignores closed and non-side panels.
  const files = makePanel("files", true, "right");
  const notes = makePanel("notes", false, "right");
  const quickBottom = makePanel("quick", true, undefined);
  const opener = makePanel("opener", true, "right");
  claimSide([files, notes, quickBottom, opener], "opener", "right", "open");
  assert.equal(files.dismisses, 1);
  assert.equal(files.moves.length, 0);
  assert.equal(notes.dismisses, 0);
  assert.equal(quickBottom.dismisses, 0);
  assert.equal(opener.dismisses, 0);

  // "move" swaps non-destructively when opposite side is free (ignoring non-side panels).
  const a = makePanel("files", true, "left");
  const b = makePanel("notes", true, "right");
  const bottomQs = makePanel("quick", true, undefined);
  claimSide([a, b, bottomQs], "files", "right", "move");
  assert.equal(b.dismisses, 0);
  assert.equal(b.moves.length, 1);
  assert.equal(b.moves[0], "left");
  assert.equal(b.side(), "left");
  assert.equal(bottomQs.moves.length, 0);
  assert.equal(bottomQs.dismisses, 0);

  // "move" dismisses multiple conflicting siblings on the target side.
  const files2 = makePanel("files", true, "right");
  const notes2 = makePanel("notes", true, "left");
  const quickRight = makePanel("quick", true, "right");
  claimSide([files2, notes2, quickRight], "notes", "right", "move");
  assert.equal(files2.dismisses, 1);
  assert.equal(quickRight.dismisses, 1);
  assert.equal(files2.moves.length, 0);
  assert.equal(quickRight.moves.length, 0);

  // "move" dismisses conflicting sibling when opposite side is occupied by a third open panel.
  const mover = makePanel("quick", true, "right");
  const conflict = makePanel("notes", true, "right");
  const blocker = makePanel("files", true, "left");
  claimSide([mover, conflict, blocker], "quick", "right", "move");
  assert.equal(conflict.dismisses, 1);
  assert.equal(conflict.moves.length, 0);
  assert.equal(blocker.dismisses, 0);
}

// 7. chooseAutoShift only moves when exactly one side panel is open.
{
  const vw = 1200;
  const rightPane = { left: 600, width: 600 };
  const widthOf = () => 600;

  // 0 open side panels -> undefined
  assert.equal(chooseAutoShift([makePanel("files", false, "right")], rightPane, vw, widthOf), undefined);
  assert.equal(chooseAutoShift([makePanel("quick", true, undefined)], rightPane, vw, widthOf), undefined);

  // 1 open side panel on the obscuring side -> shift left
  const sole = makePanel("files", true, "right");
  const bottomQs = makePanel("quick", true, undefined);
  const shift = chooseAutoShift([sole, bottomQs], rightPane, vw, widthOf);
  assert.ok(shift !== undefined, "expected shift for sole open side panel");
  assert.equal(shift!.panel.id, "files");
  assert.equal(shift!.side, "left");

  // Already on the best side -> undefined
  const leftSole = makePanel("files", true, "left");
  assert.equal(chooseAutoShift([leftSole], rightPane, vw, widthOf), undefined);

  // Symmetric / zoomed pane -> undefined
  assert.equal(chooseAutoShift([sole], { left: 0, width: vw }, vw, widthOf), undefined);

  // 2 open side panels -> never auto-shift in dual-side-drawer mode
  const second = makePanel("notes", true, "left");
  assert.equal(chooseAutoShift([sole, second], rightPane, vw, widthOf), undefined);
}

console.log("panel_placement tests passed");
