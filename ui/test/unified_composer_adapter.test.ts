import { describeAgentRefInsertFailure, isAgentRefInsertOk } from "../src/agent_row";
import { insertInlineComposerText, needsMultilinePasteGuard, shouldFrameBracketedPaste } from "../src/composer";
import { DEFAULT_PREFERENCES, createPreferencesStore, type PreferencesV1 } from "../src/preferences";
import { unifiedComposerAvailability, withCompactDensity, withStoredDensity, type UnifiedComposerGate } from "../src/unified_composer_adapter";

const assert = {
  equal(actual: unknown, expected: unknown, message = "values differ"): void { if (actual !== expected) throw new Error(`${message}: ${String(actual)} !== ${String(expected)}`); },
  ok(value: unknown, message = "expected truthy value"): void { if (!value) throw new Error(message); },
};

function gate(overrides: Partial<UnifiedComposerGate>): UnifiedComposerGate {
  return Object.freeze({
    closed: false,
    capabilityMode: "control" as const,
    prepared: true,
    committed: true,
    controlGranted: true,
    typingPaused: false,
    fitPending: false,
    bracketedPasteMode: false,
    ...overrides,
  });
}

// --- availability matrix ----------------------------------------------------

// The go state, in both bracketed-paste modes. The mode is a passthrough of
// xterm's tracked DEC 2004 state: it decides whether the Composer's multiline
// guard trips, so flattening it to a constant would silently disable (or
// permanently arm) the guard.
{
  const plain = unifiedComposerAvailability(gate({}));
  assert.ok(plain.canInject, "committed control page must accept Insert");
  assert.equal(plain.reason, "Ready to insert without running it.");
  assert.equal(plain.bracketedPasteMode, false, "bracketed-paste OFF must pass through");
  const bracketed = unifiedComposerAvailability(gate({ bracketedPasteMode: true }));
  assert.ok(bracketed.canInject, "bracketed-paste mode must not change injectability");
  assert.equal(bracketed.bracketedPasteMode, true, "bracketed-paste ON must pass through");
}

// A destroyed page refuses outright, and reports no paste mode: there is no
// terminal left whose mode could be read.
{
  const closed = unifiedComposerAvailability(gate({ closed: true, bracketedPasteMode: true }));
  assert.equal(closed.canInject, false, "closed page must refuse");
  assert.equal(closed.reason, "This page is closed.");
  assert.equal(closed.bracketedPasteMode, false, "closed page reports no paste mode");
}

// Observe capability refuses regardless of connection state.
{
  const observe = unifiedComposerAvailability(gate({ capabilityMode: "observe", bracketedPasteMode: true }));
  assert.equal(observe.canInject, false, "observe page must refuse");
  assert.equal(observe.reason, "This session is read-only.");
  assert.equal(observe.bracketedPasteMode, true, "observe still reports the real paste mode");
}

// No admission, admission without commit, or a commit whose control grant has
// not landed yet: nothing is attached for typing. The grant case matters — the
// broker refuses input until the MODE(CONTROL) round-trip completes, and an
// Insert in that window would be dropped by sendInput.
{
  for (const state of [
    { prepared: false, committed: false, controlGranted: false },
    { prepared: true, committed: false, controlGranted: false },
    { prepared: true, committed: true, controlGranted: false },
  ]) {
    const detached = unifiedComposerAvailability(gate(state));
    assert.equal(detached.canInject, false, `must refuse while ${JSON.stringify(state)}`);
    assert.equal(detached.reason, "No terminal is attached.");
  }
}

// THE FIT SEAL. While an explicit vertical fit is pending, the page's
// sendInput DROPS every byte (deliberately — a keystroke replayed across a
// cut would land in the wrong screen). Availability must therefore refuse
// with everything else green, or an Insert would be counted into the seal's
// drop diagnostics and silently vanish.
{
  const sealed = unifiedComposerAvailability(gate({ fitPending: true, bracketedPasteMode: true }));
  assert.equal(sealed.canInject, false, "the Fit input seal must refuse Insert");
  assert.equal(sealed.reason, "Terminal typing is disabled locally.");
  assert.equal(sealed.bracketedPasteMode, true, "the seal does not hide the paste mode");
}

// THE TYPING PAUSE. After the broker's input_paused refusal the page drops
// every keystroke until the operator presses Resume typing, so a composer
// Insert must be refused too — with the reason saying how to continue — or it
// would vanish into the same drop.
{
  const paused = unifiedComposerAvailability(gate({ typingPaused: true, bracketedPasteMode: true }));
  assert.equal(paused.canInject, false, "the typing pause must refuse Insert");
  assert.equal(paused.reason, "Typing is paused. Press Resume typing first.");
  assert.equal(paused.bracketedPasteMode, true, "the pause does not hide the paste mode");
}

// Refusal precedence: closed beats capability beats attachment beats the
// typing pause beats the seal — each reason is only ever shown when
// everything before it is fine.
{
  assert.equal(unifiedComposerAvailability(gate({ closed: true, capabilityMode: "observe", prepared: false, fitPending: true })).reason, "This page is closed.");
  assert.equal(unifiedComposerAvailability(gate({ capabilityMode: "observe", prepared: false, committed: false, fitPending: true })).reason, "This session is read-only.");
  assert.equal(unifiedComposerAvailability(gate({ prepared: false, committed: false, controlGranted: false, fitPending: true })).reason, "No terminal is attached.");
  assert.equal(unifiedComposerAvailability(gate({ controlGranted: false, typingPaused: true })).reason, "No terminal is attached.");
  assert.equal(unifiedComposerAvailability(gate({ typingPaused: true, fitPending: true })).reason, "Typing is paused. Press Resume typing first.");
}

// --- compact-density preference adapters -------------------------------------

// Reads force compact density (compact IS the unified design) without
// touching anything else; a stored compact snapshot passes through untouched.
{
  const forced = withCompactDensity(DEFAULT_PREFERENCES);
  assert.equal(forced.composer.density, "compact", "reads must force compact density");
  assert.equal(forced.composer.mode, DEFAULT_PREFERENCES.composer.mode, "mode must survive the density force");
  assert.equal(forced.composer.panelSize, DEFAULT_PREFERENCES.composer.panelSize, "panel size must survive the density force");
  assert.equal(forced.composer.heightPercent, DEFAULT_PREFERENCES.composer.heightPercent, "height branches must survive the density force");
  assert.equal(withCompactDensity(forced), forced, "an already-compact snapshot passes through identically");
}

// Writes restore the stored density: the unified page must never flip the
// legacy page's layout through the shared store.
{
  const written: PreferencesV1 = Object.freeze({
    version: 1,
    composer: Object.freeze({
      density: "compact" as const,
      mode: "code" as const,
      panelSize: "expanded" as const,
      heightPercent: Object.freeze({
        standard: Object.freeze({ compact: null, expanded: null }),
        compact: Object.freeze({ compact: 30, expanded: null }),
      }),
    }),
    keyBar: Object.freeze({ collapsed: false }),
  });
  const restored = withStoredDensity(DEFAULT_PREFERENCES, written);
  assert.equal(restored.composer.density, "standard", "writes must restore the stored density");
  assert.equal(restored.composer.mode, "code", "the written mode must survive the restore");
  assert.equal(restored.composer.panelSize, "expanded", "the written size must survive the restore");
  assert.equal(restored.composer.heightPercent.compact.compact, 30, "the written compact height must survive the restore");
  assert.equal(withStoredDensity(written, written), written, "matching densities pass through identically");
}

// Full round trip through the REAL store and validator: what the unified page
// persists must survive copyValidated with the stored density intact, the
// compact height branch updated, and the standard branch untouched.
{
  const backing = new Map<string, string>();
  const storage = {
    getItem: (key: string) => backing.get(key) ?? null,
    setItem: (key: string, value: string) => { backing.set(key, value); },
    removeItem: (key: string) => { backing.delete(key); },
  };
  const store = createPreferencesStore(storage);
  const read = withCompactDensity(store.snapshot().preferences);
  assert.equal(read.composer.density, "compact", "the unified composer must read compact density");
  // What Composer.persistComposer emits while running as compact density: its
  // own density, and a height write into the compact branch only.
  const persisted: PreferencesV1 = Object.freeze({
    version: 1,
    composer: Object.freeze({
      density: "compact" as const,
      mode: read.composer.mode,
      panelSize: read.composer.panelSize,
      heightPercent: Object.freeze({
        standard: read.composer.heightPercent.standard,
        compact: Object.freeze({ compact: 25, expanded: null }),
      }),
    }),
    keyBar: read.keyBar,
  });
  const result = store.update(withStoredDensity(store.snapshot().preferences, persisted));
  assert.equal(result.status, "", "the adapted write must validate cleanly");
  assert.equal(result.preferences.composer.density, "standard", "the shared store keeps its own density");
  assert.equal(result.preferences.composer.heightPercent.compact.compact, 25, "the compact height write lands");
  assert.equal(result.preferences.composer.heightPercent.standard.compact, null, "the standard branch stays untouched");
}

// --- multiline paste guard & bracketed framing predicates -------------------
{
  // Only newlines trip the guard when bracketed paste mode is off; tabs do NOT.
  assert.equal(needsMultilinePasteGuard("echo hi", false), false, "single line never trips guard");
  assert.equal(needsMultilinePasteGuard("col\tvalue", false), false, "tabs must not trip multiline guard");
  assert.equal(needsMultilinePasteGuard("line 1\nline 2", false), true, "multiline with bracketed paste off trips guard");
  assert.equal(needsMultilinePasteGuard("line 1\nline 2", true), false, "multiline with bracketed paste on bypasses guard");

  // Framing wraps bracketed mode OR any multiline/tabbed text so tmux enforces
  // the pane's true bracketed-paste flag even if xterm.js missed DECSET 2004.
  assert.equal(shouldFrameBracketedPaste("echo hi", false), false, "plain single-line off is unframed");
  assert.equal(shouldFrameBracketedPaste("echo hi", true), true, "bracketed mode on frames single-line");
  assert.equal(shouldFrameBracketedPaste("col\tvalue", false), true, "tabbed text is always framed");
  assert.equal(shouldFrameBracketedPaste("line 1\nline 2", false), true, "multiline text is always framed");
}

// --- inline cursor-position composer insertion ------------------------------
{
  // Empty draft: no extra whitespace, caret at end.
  const rEmpty = insertInlineComposerText("", "[tmux=work agent=antigravity handle=ag_aaa]", 0);
  assert.equal(rEmpty.usedBlock, false);
  assert.equal(rEmpty.next, "[tmux=work agent=antigravity handle=ag_aaa]");
  assert.equal(rEmpty.caret, rEmpty.next.length);

  // Start of non-empty draft: trailing space added, caret stays before trailing space.
  const rStart = insertInlineComposerText("please review", "ref1", 0);
  assert.equal(rStart.next, "ref1 please review");
  assert.equal(rStart.caret, 4, "caret must sit immediately after inserted token before trailing space");

  // End of non-empty draft: leading space added.
  const rEnd = insertInlineComposerText("check", "ref1", 5);
  assert.equal(rEnd.next, "check ref1");
  assert.equal(rEnd.caret, 10);

  // Middle between words: before space, after space, and between two spaces.
  const rMidBefore = insertInlineComposerText("check please", "ref1", 5);
  assert.equal(rMidBefore.next, "check ref1 please");
  assert.equal(rMidBefore.caret, 10);

  const rMidAfter = insertInlineComposerText("check please", "ref1", 6);
  assert.equal(rMidAfter.next, "check ref1 please");
  assert.equal(rMidAfter.caret, 10);

  const rMidBetween = insertInlineComposerText("check  please", "ref1", 6);
  assert.equal(rMidBetween.next, "check ref1 please");
  assert.equal(rMidBetween.caret, 10);

  // Consecutive inline inserts using returned caret separate with one space.
  const rSecond = insertInlineComposerText(rMidAfter.next, "ref2", rMidAfter.caret);
  assert.equal(rSecond.next, "check ref1 ref2 please");
  assert.equal(rSecond.caret, 15);

  // Delimiters and prefix tokens skip redundant spaces.
  assert.equal(insertInlineComposerText("see ()", "ref1", 5).next, "see (ref1)");
  assert.equal(insertInlineComposerText("see []", "ref1", 5).next, "see [ref1]");
  assert.equal(insertInlineComposerText("see {}", "ref1", 5).next, "see {ref1}");
  assert.equal(insertInlineComposerText('see ""', "ref1", 5).next, 'see "ref1"');
  assert.equal(insertInlineComposerText("see ''", "ref1", 5).next, "see 'ref1'");
  assert.equal(insertInlineComposerText("see ``", "ref1", 5).next, "see `ref1`");
  assert.equal(insertInlineComposerText('Fix "foo"', "ref1", 9).next, 'Fix "foo" ref1');
  assert.equal(insertInlineComposerText("see `foo`", "ref1", 9).next, "see `foo` ref1");
  assert.equal(insertInlineComposerText('"foo"', "ref1", 0).next, 'ref1 "foo"');
  assert.equal(insertInlineComposerText('see "", thanks', "ref1", 5).next, 'see "ref1", thanks');
  assert.equal(insertInlineComposerText("open @", "/tmp/note.md", 6).next, "open @/tmp/note.md");
  assert.equal(insertInlineComposerText("ref=", "ag_1234", 4).next, "ref=ag_1234");
  assert.equal(insertInlineComposerText("check, thanks", "ref1", 5).next, "check ref1, thanks");
  assert.equal(insertInlineComposerText("check. next", "ref1", 5).next, "check ref1. next");
  assert.equal(insertInlineComposerText("is it?", "ref1", 5).next, "is it ref1?");

  // Surrounding whitespace on single-line token is trimmed.
  const rTrim = insertInlineComposerText("hi there", "  ref1  ", 3);
  assert.equal(rTrim.next, "hi ref1 there");
  assert.equal(rTrim.caret, 7);

  // Out-of-bounds caret clamps safely.
  assert.equal(insertInlineComposerText("hi", "ref1", -10).next, "ref1 hi");
  assert.equal(insertInlineComposerText("hi", "ref1", 999).next, "hi ref1");

  // Multiline payloads fall back to block append cleanly.
  const rMulti = insertInlineComposerText("draft", "line1\nline2", 2);
  assert.equal(rMulti.usedBlock, true);
  assert.equal(rMulti.next, "draft\n\nline1\nline2");
  assert.equal(rMulti.caret, rMulti.next.length);

  const rMultiCRLF = insertInlineComposerText("draft\n", "a\r\nb", 0);
  assert.equal(rMultiCRLF.usedBlock, true);
  assert.equal(rMultiCRLF.next, "draft\n\na\r\nb");
}

// --- agent ref insertion outcome classification & failure messaging ---------
{
  assert.equal(isAgentRefInsertOk(true), true, "boolean true is ok");
  assert.equal(isAgentRefInsertOk("staged_durable"), true, "staged_durable is ok");
  assert.equal(isAgentRefInsertOk("staged_ephemeral"), true, "staged_ephemeral is ok");
  assert.equal(isAgentRefInsertOk(false), false, "boolean false is not ok");
  assert.equal(isAgentRefInsertOk("recovery_pending"), false, "recovery_pending is not ok");
  assert.equal(isAgentRefInsertOk("too_large"), false, "too_large is not ok");
  assert.equal(isAgentRefInsertOk("target_changed"), false, "target_changed is not ok");
  assert.equal(isAgentRefInsertOk("unavailable"), false, "unavailable is not ok");
  assert.equal(
    describeAgentRefInsertFailure("recovery_pending"),
    "Finish composer draft recovery in the terminal first",
    "recovery_pending must not misreport Target pane changed",
  );
  assert.equal(
    describeAgentRefInsertFailure("too_large"),
    "Composer text limit reached",
    "too_large must report Composer text limit reached",
  );
  assert.equal(
    describeAgentRefInsertFailure("target_changed"),
    "Target pane changed — insertion cancelled",
    "target_changed keeps exact mismatch message",
  );
  assert.equal(
    describeAgentRefInsertFailure("unavailable"),
    "Target terminal is unavailable",
    "unavailable reports unavailable terminal",
  );
}

console.log("unified composer adapter tests PASS");
