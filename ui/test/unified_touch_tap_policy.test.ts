import {
  TOUCH_DOUBLE_TAP_RADIUS_PX,
  TOUCH_DOUBLE_TAP_WINDOW_MS,
  isDoubleTapWindow,
  pointToRectDistance,
  shouldTouchTapSummonKeyboard,
  touchLinkSlopOffsets,
  type TouchKeyboardTapInput,
} from "../src/unified_touch_tap_policy";

const assert = {
  equal(actual: unknown, expected: unknown, message = "values differ"): void {
    if (actual !== expected) throw new Error(`${message}: ${String(actual)} !== ${String(expected)}`);
  },
  ok(value: unknown, message = "expected truthy value"): void {
    if (!value) throw new Error(message);
  },
};

// 1. Touch link hit-slop bounds: exact center first, vertical slop strictly < half a row
//    so taps aimed at the center of an adjacent plain row never get stolen.
for (const cellHeight of [6, 10, 12, 14, 16, 18, 20, 24, 32]) {
  const offsets = touchLinkSlopOffsets(8, cellHeight);
  assert.equal(offsets[0]?.dx, 0, "first offset must be exact center dx");
  assert.equal(offsets[0]?.dy, 0, "first offset must be exact center dy");
  for (const off of offsets) {
    assert.ok(
      Math.abs(off.dy) < cellHeight * 0.5,
      `vertical slop ${off.dy} must be < half row (${cellHeight * 0.5}) for cellHeight=${cellHeight}`,
    );
    assert.ok(Math.abs(off.dy) <= 7, `vertical slop must stay <= 7px (got ${off.dy})`);
    assert.ok(Math.abs(off.dx) <= 10, `horizontal slop must stay <= 10px (got ${off.dx})`);
  }
}

{
  const standard = touchLinkSlopOffsets(8, 17);
  assert.equal(standard.length, 5, "standard cell produces exact + 4 cardinal offsets");
  assert.equal(standard[1]?.dy, -6);
  assert.equal(standard[2]?.dy, 6);
  assert.equal(standard[3]?.dx, -10);
  assert.equal(standard[4]?.dx, 10);

  const fallback = touchLinkSlopOffsets(0, Number.NaN);
  assert.equal(fallback.length, 5, "invalid dimensions fall back to safe default cell size");
}

// 2. Point-to-rect distance helper.
{
  const rect = { left: 100, top: 200, right: 220, bottom: 218 };
  assert.equal(pointToRectDistance(150, 209, rect), 0, "inside rect is distance 0");
  assert.equal(pointToRectDistance(150, 195, rect), 5, "above rect measures vertical gap");
  assert.equal(pointToRectDistance(94, 210, rect), 6, "left of rect measures horizontal gap");
  assert.equal(pointToRectDistance(223, 222, rect), 5, "corner measures Euclidean 3-4-5 distance");
}

// 3. Double-tap window helper.
{
  const prev = { x: 120, y: 180, at: 1_000 };
  assert.equal(isDoubleTapWindow(undefined, 120, 180, 1_100), false);
  assert.equal(isDoubleTapWindow(prev, 124, 182, 1_000 + TOUCH_DOUBLE_TAP_WINDOW_MS), true);
  assert.equal(isDoubleTapWindow(prev, 124, 182, 1_000 + TOUCH_DOUBLE_TAP_WINDOW_MS + 1), false);
  assert.equal(isDoubleTapWindow(prev, 120 + TOUCH_DOUBLE_TAP_RADIUS_PX, 180, 1_150), true);
  assert.equal(isDoubleTapWindow(prev, 120 + TOUCH_DOUBLE_TAP_RADIUS_PX + 1, 180, 1_150), false);
  assert.equal(isDoubleTapWindow(prev, 120, 180, 999), false, "negative clock delta does not match");
}

// 4. Touch-to-keyboard gating policy.
const basePhoneLive: TouchKeyboardTapInput = {
  isTouchPointer: true,
  keyboardOpen: false,
  mouseTrackingActive: false,
  isLiveCell: true,
  clientY: 160,
  liveTop: 50,
  liveBottom: 750, // 700px tall (~39 rows)
  cellHeight: 18,
  cursorClientY: 710, // cursor near bottom prompt box
  isDoubleTap: false,
};

// Desktop / non-touch always passes through.
assert.equal(shouldTouchTapSummonKeyboard({ ...basePhoneLive, isTouchPointer: false }), true);

// Keyboard already open always passes through.
assert.equal(shouldTouchTapSummonKeyboard({ ...basePhoneLive, keyboardOpen: true }), true);

// Active SGR mouse tracking on live grid passes through so TUI clicks work.
assert.equal(shouldTouchTapSummonKeyboard({ ...basePhoneLive, mouseTrackingActive: true }), true);
// Active mouse tracking on scrollback history rows still stays read-only.
assert.equal(
  shouldTouchTapSummonKeyboard({ ...basePhoneLive, mouseTrackingActive: true, isLiveCell: false }),
  false,
);

// Reading scrollback history never summons keyboard on single tap (or double tap on history).
assert.equal(shouldTouchTapSummonKeyboard({ ...basePhoneLive, isLiveCell: false, clientY: 710 }), false);
assert.equal(shouldTouchTapSummonKeyboard({ ...basePhoneLive, isLiveCell: false, clientY: 710, isDoubleTap: true }), false);

// Scrolled up so only top few read-only rows of a tall live screen peek out at bottom of viewport:
// must NOT fail open or treat peeking rows as the bottom prompt strip.
assert.equal(
  shouldTouchTapSummonKeyboard({
    ...basePhoneLive,
    isLiveCell: true,
    liveTop: 600,
    liveBottom: 1200,
    viewportHeight: 620,
    cursorClientY: 1150,
    clientY: 625,
  }),
  false,
);

// Slightly scrolled up while the live input box / cursor row IS still visible on screen:
// tapping directly on the visible input zone summons the keyboard!
assert.equal(
  shouldTouchTapSummonKeyboard({
    ...basePhoneLive,
    isLiveCell: true,
    viewportHeight: 700,
    clientY: 710,
  }),
  true,
);

// Double-tap anywhere on visible live output still works even when scrolled up.
assert.equal(
  shouldTouchTapSummonKeyboard({
    ...basePhoneLive,
    isLiveCell: true,
    clientY: 120,
    isDoubleTap: true,
  }),
  true,
);

// Blank area below live content (e.g. after `clear` or fresh session with prompt near top):
// tapping anywhere below the live content bottom summons keyboard (Probe A & Probe E).
assert.equal(
  shouldTouchTapSummonKeyboard({
    ...basePhoneLive,
    liveTop: 50,
    liveBottom: 158, // 6 rows of content on a 60-row grid
    viewportHeight: 620,
    cursorClientY: 60,
    clientY: 500, // blank area near bottom of phone viewport
  }),
  true,
);

// Fresh agent layout near top/mid screen with hidden cursor (input row above content bottom):
// tapping the input row summons keyboard, while tapping read-only banner at row 0 stays suppressed.
assert.equal(
  shouldTouchTapSummonKeyboard({
    ...basePhoneLive,
    liveTop: 50,
    liveBottom: 410, // 20 rows of live content
    viewportHeight: 620,
    cursorClientY: undefined,
    clientY: 330, // input row ~4.4 rows above content bottom
  }),
  true,
);
assert.equal(
  shouldTouchTapSummonKeyboard({
    ...basePhoneLive,
    liveTop: 50,
    liveBottom: 410,
    viewportHeight: 620,
    cursorClientY: undefined,
    clientY: 86, // read-only row 2 with hidden cursor (Probe C)
  }),
  false,
);

// Bottom-edge forgiveness: tapping below the last row of the live screen summons keyboard.
assert.equal(
  shouldTouchTapSummonKeyboard({
    ...basePhoneLive,
    clientY: 760,
  }),
  true,
);

// Upper/middle read-only output on live screen does NOT summon keyboard on single tap.
assert.equal(shouldTouchTapSummonKeyboard({ ...basePhoneLive, clientY: 120 }), false);
assert.equal(shouldTouchTapSummonKeyboard({ ...basePhoneLive, clientY: 420 }), false);

// Tapping in the bottom prompt strip (even if cursor is temporarily hidden or moved during streaming) summons keyboard.
assert.equal(shouldTouchTapSummonKeyboard({ ...basePhoneLive, cursorClientY: undefined, clientY: 660 }), true);
assert.equal(shouldTouchTapSummonKeyboard({ ...basePhoneLive, cursorClientY: 100, clientY: 690 }), true);

// Tapping in the cursor band summons keyboard even when prompt is at the top (e.g. after `clear`).
assert.equal(shouldTouchTapSummonKeyboard({ ...basePhoneLive, cursorClientY: 70, clientY: 95 }), true);
// Mid-screen away from top cursor and bottom strip stays read-only.
assert.equal(shouldTouchTapSummonKeyboard({ ...basePhoneLive, cursorClientY: 70, clientY: 340 }), false);

// Double-tap anywhere on the live screen acts as an explicit keyboard escape hatch.
assert.equal(shouldTouchTapSummonKeyboard({ ...basePhoneLive, clientY: 120, isDoubleTap: true }), true);

// Compact 12-row terminal fixture (liveHeight = 204px): top output suppresses, bottom prompt summons.
const compactTerminal: TouchKeyboardTapInput = {
  ...basePhoneLive,
  liveTop: 60,
  liveBottom: 264,
  cellHeight: 17,
  cursorClientY: 255,
};
assert.equal(shouldTouchTapSummonKeyboard({ ...compactTerminal, clientY: 95 }), false);
assert.equal(shouldTouchTapSummonKeyboard({ ...compactTerminal, clientY: 248 }), true);

// Ultra-short live surface (<= 5 rows) fails open so user is never locked out of typing.
assert.equal(
  shouldTouchTapSummonKeyboard({ ...basePhoneLive, liveTop: 60, liveBottom: 130, cellHeight: 17, cursorClientY: 120, clientY: 68 }),
  true,
);

// Fling-arrest recentScroll suppresses normal prompt keyboard summon, but MUST NOT swallow
// live TUI mouse-tracking clicks, explicit double-taps, or already-open keyboard taps.
assert.equal(
  shouldTouchTapSummonKeyboard({ ...basePhoneLive, clientY: 710, recentScroll: true }),
  false,
  "recentScroll suppresses ordinary prompt-zone tap to avoid popping keyboard on fling arrest",
);
assert.equal(
  shouldTouchTapSummonKeyboard({ ...basePhoneLive, mouseTrackingActive: true, clientY: 160, recentScroll: true }),
  true,
  "recentScroll must NOT swallow live SGR mouse-tracking TUI clicks",
);
assert.equal(
  shouldTouchTapSummonKeyboard({ ...basePhoneLive, mouseTrackingActive: true, isLiveCell: false, clientY: 160, recentScroll: true }),
  false,
  "mouseTrackingActive on scrollback history remains read-only even with recentScroll",
);
assert.equal(
  shouldTouchTapSummonKeyboard({ ...basePhoneLive, clientY: 120, isDoubleTap: true, recentScroll: true }),
  true,
  "double-tap escape hatch still works during recentScroll",
);
assert.equal(
  shouldTouchTapSummonKeyboard({ ...basePhoneLive, keyboardOpen: true, clientY: 160, recentScroll: true }),
  true,
  "taps while keyboard is already open still pass through during recentScroll",
);

console.log("unified_touch_tap_policy unit tests: PASS");
