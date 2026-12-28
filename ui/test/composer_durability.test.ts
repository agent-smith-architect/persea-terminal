// The real Composer on a minimal DOM, with a clock the test moves: what is in
// storage while someone types, inserts, changes session, or loses the page.
import { Composer, type ComposerOptions } from "../src/composer";
import { composerDraftKey, listComposerInserts, saveComposerDraft, type ComposerDraftRecord } from "../src/composer_draft_store";
import { COMPOSER_HISTORY_PREFIX, listComposerHistory, pruneComposerHistory, recordComposerHistory, removeComposerHistoryEntry, type ComposerHistoryEntry } from "../src/composer_history";
import { saveComposerSessionOpen } from "../src/composer_session_state";
import type { InputDelivery } from "../src/input_results";
import { DEFAULT_PREFERENCES } from "../src/preferences";

function equal(actual: unknown, expected: unknown, message: string): void {
  const [a, b] = [JSON.stringify(actual), JSON.stringify(expected)];
  if (a !== b) throw new Error(`${message}: expected ${b}, got ${a}`);
}

let now = 1_790_000_000_000;
Date.now = () => now;

type Timer = { at: number; run: () => void };
const timers = new Map<number, Timer>();
let timerSerial = 0;
function advance(ms: number): void {
  const end = now + ms;
  for (;;) {
    const next = [...timers].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
    if (!next) break;
    timers.delete(next[0]);
    now = Math.max(now, next[1].at);
    next[1].run();
  }
  now = end;
}

class FakeStorage {
  readonly map = new Map<string, string>();
  reads = 0;
  writes = 0;
  full = false;
  // In characters, as browsers count.
  capacity = Infinity;
  get used(): number { return [...this.map].reduce((sum, [key, value]) => sum + key.length + value.length, 0); }
  getItem(key: string): string | null { this.reads += 1; return this.map.get(key) ?? null; }
  setItem(key: string, value: string): void {
    const held = this.map.get(key);
    if (this.full || (this.capacity < Infinity && this.used + value.length + (held === undefined ? key.length : -held.length) > this.capacity)) throw new Error("QuotaExceededError");
    this.writes += 1;
    this.map.set(key, value);
  }
  removeItem(key: string): void { this.map.delete(key); }
  key(index: number): string | null { return [...this.map.keys()][index] ?? null; }
  get length(): number { return this.map.size; }
}

class FakeTarget {
  private readonly listeners = new Map<string, Set<(event: unknown) => void>>();
  addEventListener(type: string, listener: (event: unknown) => void): void {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(listener);
  }
  removeEventListener(type: string, listener: (event: unknown) => void): void { this.listeners.get(type)?.delete(listener); }
  emit(type: string, fields: object = {}): void {
    for (const listener of [...this.listeners.get(type) ?? []]) listener({ type, isTrusted: true, target: this, preventDefault() {}, ...fields });
  }
}

class FakeElement extends FakeTarget {
  readonly dataset: Record<string, string> = {};
  readonly children: FakeElement[] = [];
  readonly classList = { add() {}, remove() {}, toggle() {}, contains: () => false };
  readonly style = { setProperty() {}, removeProperty() {}, getPropertyValue: () => "" };
  value = "";
  hidden = false;
  disabled = false;
  textContent = "";
  title = "";
  isConnected = true;
  setAttribute(): void {}
  removeAttribute(): void {}
  getAttribute(): null { return null; }
  append(...nodes: FakeElement[]): void { this.children.push(...nodes); }
  prepend(...nodes: FakeElement[]): void { this.children.unshift(...nodes); }
  replaceChildren(...nodes: FakeElement[]): void { this.children.splice(0, Infinity, ...nodes); }
  after(): void {}
  before(): void {}
  remove(): void {}
  contains(): boolean { return false; }
  matches(): boolean { return false; }
  querySelector(): null { return null; }
  querySelectorAll(): [] { return []; }
  getClientRects(): [] { return []; }
  getBoundingClientRect(): object { return { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 }; }
  setSelectionRange(): void {}
  focus(): void {}
  hasPointerCapture(): boolean { return false; }
}

const local = new FakeStorage();
const session = new FakeStorage();
const fakeWindow = Object.assign(new FakeTarget(), {
  localStorage: local,
  sessionStorage: session,
  setTimeout: (run: () => void, ms = 0) => { timers.set(timerSerial += 1, { at: now + ms, run }); return timerSerial; },
  clearTimeout: (id: number) => { timers.delete(id); },
  requestAnimationFrame: () => 0,
  cancelAnimationFrame() {},
});
const created: FakeElement[] = [];
const fakeDocument = Object.assign(new FakeTarget(), {
  createElement: () => { const element = new FakeElement(); created.push(element); return element; },
  createElementNS: () => new FakeElement(),
  visibilityState: "visible",
  activeElement: null,
});
Object.assign(globalThis, {
  window: fakeWindow, document: fakeDocument, HTMLElement: FakeElement, Node: FakeElement,
  HTMLAnchorElement: class {}, HTMLButtonElement: class {}, KeyboardEvent: class {}, PointerEvent: class {},
  // Node's own would keep the process running.
  BroadcastChannel: undefined,
});

const stored = (scope: string) => JSON.parse(local.map.get(composerDraftKey(scope)) ?? "null") as ComposerDraftRecord | null;
const history = (scope: string) => listComposerHistory({ scope }).map((entry) => [entry.text, entry.state]);
const held = (scope: string) => listComposerInserts().filter((insert) => insert.scope === scope).map((insert) => insert.text);

type Mounted = Readonly<{ composer: Composer; type(text: string): void; insert(): void; deliver(result: InputDelivery): void; box(): string; click(title: string): void; load(text: string): void; says(text: string): boolean }>;
function mount(scope?: string, options: Partial<ComposerOptions> = {}): Mounted {
  let answer: ((result: InputDelivery) => void) | undefined;
  const composer = new Composer({
    page: new FakeElement(), dock: new FakeElement(),
    ...(scope === undefined ? {} : { storageScope: scope }),
    interactionGeneration: () => 0,
    availability: () => ({ canInject: true, reason: "", bracketedPasteMode: true }),
    inject: (_text: string, _event: Event, onDelivery: (result: InputDelivery) => void) => { answer = onDelivery; return "SENT"; },
    refocusTerminal() {}, insetBudget: () => 400, commitOverlayInset: async () => true,
    revealLiveEdgeForOverlay() {}, cancelPendingOverlayReveal() {},
    preferences: () => DEFAULT_PREFERENCES, updatePreferences() {}, ...options,
  } as unknown as ComposerOptions);
  const area = composer.textarea as unknown as FakeElement;
  const own = created.splice(0);
  return {
    composer,
    type(text) { area.value = text; area.emit("input"); },
    insert() { area.emit("keydown", { key: "Enter", ctrlKey: true }); },
    deliver(result) { answer!(result); },
    box: () => area.value,
    // As from the keyboard.
    click(title) { own.find((element) => element.title === title)!.emit("click", { detail: 0 }); },
    // From Recent prompts, whose rows need a real browser.
    load(text) {
      const entry = listComposerHistory({ filter: "all" }).find((item) => item.text === text)!;
      (composer as unknown as { loadHistoryEntry(entry: ComposerHistoryEntry): void }).loadHistoryEntry(entry);
    },
    says: (text) => own.some((element) => element.value.includes(text)),
  };
}
const press = (tab: Mounted, key: string): void => (tab.composer.textarea as unknown as FakeElement).emit("keydown", { key });
const compose = (tab: Mounted, type: string): void => (tab.composer.textarea as unknown as FakeElement).emit(type);
// The page goes without a word: a crash, or a reload before the answer.
const crash = (): void => timers.clear();
// What another tab stores, an empty text for a clear, with the event the browser sends for it.
// It has seen the draft that is stored, unless it wrote at the same time.
function otherTab(scope: string, text: string, savedAt = now, seenAt = stored(scope)?.savedAt ?? 0): void {
  saveComposerDraft(scope, { text, mode: "code", size: "compact", savedAt, seenAt }, { fallback: null });
  fakeWindow.emit("storage", { key: composerDraftKey(scope), newValue: local.map.get(composerDraftKey(scope)) });
}
function evicted(scope: string): void {
  local.map.delete(composerDraftKey(scope));
  fakeWindow.emit("storage", { key: composerDraftKey(scope), newValue: null });
}

// Steady typing: 200 ms after the last key, and at least once a second.
{
  const tab = mount("typing");
  for (let i = 1; i <= 9; i += 1) { tab.type("x".repeat(i)); advance(100); }
  equal(stored("typing"), null, "nothing is saved within the first second of steady typing");
  tab.type("x".repeat(10));
  advance(100);
  equal(stored("typing")?.text.length, 10, "the first second is saved while typing goes on");
  for (let i = 11; i <= 25; i += 1) { tab.type("x".repeat(i)); advance(100); }
  equal(stored("typing")!.text.length >= 20, true, "and every second after it");
  const writes = local.writes;
  tab.type("done");
  advance(199);
  equal(local.writes, writes, "a pause is what normally saves");
  advance(1);
  equal(stored("typing")?.text, "done", "200 ms after the last key");

  // Both limits end with whatever saves, and with the session or the composer.
  for (const end of [
    () => { fakeWindow.emit("pagehide"); }, () => { tab.insert(); }, () => { tab.composer.rescope("typing"); }, () => { tab.composer.destroy(); },
  ]) {
    tab.type("unsaved");
    end();
    equal(timers.size, 0, "no timer is left");
  }
}

// A key press touches no storage, however long the history is.
{
  const tab = mount("quiet");
  const reads = [local.reads, session.reads, local.writes];
  for (let i = 1; i <= 5; i += 1) { tab.type("y".repeat(i)); advance(10); }
  equal([local.reads, session.reads, local.writes], reads, "typing reads and writes no storage before a save");
  tab.composer.destroy();
}

// Insert: the text is held before the terminal gets it, until the terminal answers.
{
  let atHandoff: unknown;
  let answer = (_result: InputDelivery): void => undefined;
  const tab = mount("sent", { inject: (_text, _event, onDelivery) => { atHandoff = held("sent"); answer = onDelivery!; return "SENT"; } });
  tab.type("run the tests");
  tab.insert();
  equal([atHandoff, tab.box(), stored("sent")?.text], [["run the tests"], "", ""], "the box is empty, the text is held");
  tab.type("next");
  advance(200);
  equal([stored("sent")?.text, held("sent")], ["next", ["run the tests"]], "a new draft does not drop it");
  answer("written");
  equal([history("sent"), held("sent"), stored("sent")?.text], [[["run the tests", "sent"]], [], "next"], "a confirmed Insert is listed as sent");
  tab.composer.destroy();

  const refused = mount("refused at once", { inject: () => "NOT_SENT" });
  refused.type("still a draft");
  refused.insert();
  equal([refused.box(), stored("refused at once")?.text, held("refused at once")], ["still a draft", "still a draft", []], "a refusal at once leaves only the draft");
  refused.composer.destroy();
  equal(history("refused at once"), [], "and lists nothing");
}

// Insert A, type B, and the page is gone: both are kept, each in its place.
{
  const tab = mount("crash");
  tab.type("deploy it");
  tab.insert();
  tab.type("and then this");
  advance(200);
  crash();
  const after = mount("crash");
  equal([after.box(), history("crash"), held("crash")], ["and then this", [["deploy it", "uncertain"]], []], "A is listed as unknown, B is the draft");
  after.composer.destroy();
  equal(history("crash").length, 1, "it is listed once");

  // The page was alive after all, in another tab: its answer wins.
  tab.deliver("written");
  equal(history("crash"), [["deploy it", "sent"]], "a late confirmation corrects the entry");
}

// Bare Arrow-Up recalls what was sent, and what never left. Not what may have run.
{
  const tab = mount("recall");
  for (const [text, result] of [["git status", "written"], ["make deploy", "uncertain"]] as const) {
    tab.type(text);
    tab.insert();
    tab.deliver(result);
    advance(10);
  }
  equal(history("recall").length, 2, "both are listed");
  tab.type("");
  press(tab, "ArrowUp");
  equal(tab.box(), "git status", "the uncertain one is passed over");
  press(tab, "ArrowUp");
  equal(tab.box(), "git status", "and is not behind it");
  tab.composer.destroy();
}

// The outcomes that are not a success.
{
  const tab = mount("refused");
  tab.type("nothing arrived");
  tab.insert();
  tab.deliver("not_written");
  equal([tab.box(), stored("refused")?.text, held("refused"), history("refused")], ["nothing arrived", "nothing arrived", [], []], "text that reached nothing is a draft again");
  for (const [outcome, text] of [["uncertain", "may have run"], ["partial", "half of it"]] as const) {
    advance(10);
    tab.type(text);
    tab.insert();
    tab.deliver(outcome);
    equal([tab.box(), history("refused")[0], held("refused")], ["", [text, "uncertain"], []], `${outcome} is listed as unknown`);
  }
  advance(10);
  tab.type("refused meanwhile");
  tab.insert();
  tab.type("typed since");
  tab.deliver("not_written");
  equal([tab.box(), history("refused")[0]], ["typed since", ["refused meanwhile", "not_sent"]], "a refusal is listed as not sent when the box is in use");

  // Restore still has it. Deleting it from the list is final.
  removeComposerHistoryEntry(listComposerHistory({ scope: "refused" })[0]!.id);
  tab.composer.destroy();
  equal(history("refused").map(([text]) => text), ["half of it", "may have run"], "what Restore held is not listed again");
}

// A draft that cannot be stored again after a refusal is listed instead.
{
  const tab = mount("no room for the draft");
  tab.type("came back");
  tab.insert();
  const setItem = local.setItem;
  local.setItem = function (key, value) { if (!key.startsWith(COMPOSER_HISTORY_PREFIX)) throw new Error("QuotaExceededError"); setItem.call(this, key, value); };
  tab.deliver("not_written");
  local.setItem = setItem;
  equal([tab.box(), history("no room for the draft"), held("no room for the draft")], ["came back", [["came back", "not_sent"]], []], "one stored copy at least");
  tab.type("");
  tab.composer.destroy();
}

// A session change or teardown with an Insert open, and with a full Restore slot.
{
  const tab = mount("a");
  tab.type("open insert");
  tab.insert();
  tab.composer.rescope("b");
  equal([tab.box(), history("a"), history("b"), held("a")], ["", [["open insert", "uncertain"]], [], []], "rescope lists it under its own session");
  tab.deliver("written");
  equal([tab.box(), history("a"), history("b")], ["", [["open insert", "sent"]], []], "a late answer corrects that entry, and does not reach the next session");
  tab.type("second insert");
  tab.insert();
  tab.deliver("uncertain");
  tab.type("typed since");
  advance(200);
  tab.composer.rescope("a");
  equal(history("b"), [["second insert", "uncertain"]], "the entry survives the change");
  tab.composer.rescope("b");
  equal(tab.box(), "typed since", "and so does the draft");
  tab.insert();
  tab.composer.destroy();
  equal(history("b").map(([text, state]) => `${text}:${state}`).sort(), ["second insert:uncertain", "typed since:uncertain"], "destroy lists an open Insert");
}

// Cleared text is meant to go.
{
  const tab = mount("cleared");
  tab.type("thrown away");
  advance(200);
  tab.click("Clear composer draft");
  equal([tab.box(), stored("cleared")?.text], ["", ""], "Clear was pressed");
  tab.composer.rescope("elsewhere");
  tab.composer.rescope("cleared");
  equal([tab.box(), history("cleared")], ["", []], "a session change does not list it");
  tab.composer.destroy();
  mount("cleared").composer.destroy();
  equal(history("cleared"), [], "nor does closing or a new page");
  equal([...local.map.values(), ...session.map.values()].filter((value) => value.includes("thrown away")), [], "and no storage has it");
}

// Recent prompts cannot be written: the held copy stays.
{
  const tab = mount("full");
  tab.type("no room");
  tab.insert();
  crash();
  local.full = true;
  mount("full");
  equal(held("full"), ["no room"], "text without another copy is not dropped");
  local.full = false;
  mount("full").composer.destroy();
  equal([held("full"), history("full")], [[], [["no room", "uncertain"]]], "until there is room");
}

// The first scope arrives after the typing began.
{
  const tab = mount();
  tab.type("written early");
  advance(200);
  tab.composer.rescope("late");
  equal([tab.box(), stored("late")?.text], ["written early", "written early"], "the text stays, and is stored now");
  tab.composer.rescope("elsewhere");
  equal(tab.box(), "", "between two sessions the draft stays behind");
  tab.composer.destroy();

  const second = mount();
  second.type("also early");
  second.composer.rescope("late");
  equal([second.box(), history("late")], ["written early", [["also early", "not_sent"]]], "a stored draft wins, and the typed text is kept");
  second.composer.destroy();

  // So is what a prompt from another session replaced: until then no list could take it.
  const third = mount();
  third.type("replaced early");
  third.load("also early");
  equal(third.composer.volatileContentKind(), "text", "only this tab has it");
  third.composer.rescope("later still");
  equal([third.box(), history("later still")], ["also early", [["replaced early", "not_sent"]]], "then the session's list has it");
  third.composer.destroy();
}

// A draft over the storage limit is in this tab only: a session change lists it.
{
  const tab = mount("long");
  const long = "l".repeat(200_000);
  tab.type(long);
  advance(200);
  equal(stored("long"), null, "it is not stored as a draft");
  tab.composer.rescope("elsewhere");
  equal(history("long").map(([text, state]) => [text!.length, state]), [[200_000, "not_sent"]], "it is not lost either");
  tab.composer.destroy();
}

// Other tabs: an eviction is not a clear.
{
  const tab = mount("shared");
  tab.type("still writing this");
  advance(1200);
  evicted("shared");
  equal([tab.box(), stored("shared")], ["still writing this", null], "a key that is gone does not blank the box");
  for (const leave of [
    () => { (tab.composer.textarea as unknown as FakeElement).emit("blur"); }, () => { fakeWindow.emit("pagehide"); },
    () => { fakeDocument.visibilityState = "hidden"; fakeDocument.emit("visibilitychange"); fakeDocument.visibilityState = "visible"; },
  ]) {
    evicted("shared");
    leave();
    equal(stored("shared")?.text, "still writing this", "and the text is stored again before the page can go");
  }
  advance(1000);
  otherTab("shared", "newer text");
  equal(tab.box(), "newer text", "a newer draft is followed");
  advance(1000);
  otherTab("shared", "older text", now - 5000);
  equal(tab.box(), "newer text", "an older one is not");
  otherTab("shared", "");
  equal(tab.box(), "", "an explicit clear empties the box");
  fakeWindow.emit("pagehide");
  equal(stored("shared")?.text, "", "and nothing brings the text back");

  // A suspended page hears nothing. The clear is gone from storage too, but not its time.
  advance(1000);
  tab.type("sent elsewhere");
  advance(1000);
  saveComposerDraft("shared", { text: "", mode: "code", size: "compact", savedAt: now }, { fallback: null });
  local.map.delete(composerDraftKey("shared"));
  fakeWindow.emit("pageshow");
  equal(tab.box(), "", "it catches up when it returns");
  fakeWindow.emit("pagehide");
  equal(stored("shared"), null, "and does not store the text again");
  equal(history("shared").some(([text]) => text === "sent elsewhere"), false, "nor list it as not sent");

  // The same for a newer draft that came and went. The one here is outdated.
  advance(1000);
  tab.type("older version");
  advance(1000);
  saveComposerDraft("shared", { text: "newer version", mode: "code", size: "compact", savedAt: now }, { fallback: null });
  for (let i = 0; i < 70; i += 1) saveComposerDraft(`shared${i}`, { text: "x", mode: "code", size: "compact", savedAt: now + 1 }, { fallback: null });
  fakeWindow.emit("pageshow");
  fakeWindow.emit("pagehide");
  equal([tab.box(), stored("shared")], ["older version", null], "it stays on screen, and does not replace the newer one");
  tab.composer.destroy();
}

// What is in use is not replaced. The update waits, and arrives once it may.
{
  const bracketed = { on: false };
  const tab = mount("guarded", { availability: () => ({ canInject: true, reason: "", bracketedPasteMode: bracketed.on }) });
  const settle = (text: string): void => { tab.type(text); advance(1000); };
  // Blocks, updates from another tab, checks nothing moved, then ends the block.
  const waits = (label: string, begin: () => void, end: () => void, shown: string): void => {
    begin();
    const before = tab.box();
    advance(10);
    otherTab("guarded", `during ${label}`);
    equal(tab.box(), before, `${label}: the box keeps its text`);
    end();
    equal(tab.box(), shown, `${label}: then the newer draft arrives`);
    advance(1000);
  };
  settle("typed");
  waits("composition", () => compose(tab, "compositionstart"), () => compose(tab, "compositionend"), "during composition");
  waits("a composition that ends without a word", () => compose(tab, "compositionstart"), () => compose(tab, "blur"), "during a composition that ends without a word");
  settle("one\ntwo");
  waits("an armed guard", () => tab.insert(), () => { bracketed.on = true; tab.composer.showWithoutFocus(); tab.composer.refreshAvailability(); }, "during an armed guard");
  bracketed.on = false;
  settle("three\nfour");
  tab.insert();
  otherTab("guarded", "newer than the armed text");
  advance(1000);
  tab.insert();
  equal([tab.box(), stored("guarded")?.text], ["", "newer than the armed text"], "confirming the guard clears only what it inserts");
  tab.deliver("written");
  equal(tab.box(), "newer than the armed text", "and the newer draft follows");
  bracketed.on = true;
  advance(1000);
  settle("sent by this tab");
  waits("an open Insert", () => tab.insert(), () => tab.deliver("written"), "during an open Insert");
  equal(stored("guarded")?.text, "during an open Insert", "an Insert does not clear a draft that was not inserted");
  settle("again");
  waits("a refused Insert", () => tab.insert(), () => tab.deliver("not_written"), "during a refused Insert");
  equal(history("guarded")[0], ["again", "not_sent"], "the refused text does not replace the newer draft");

  settle("");
  press(tab, "ArrowUp");
  advance(1000);
  otherTab("guarded", "during browsing");
  equal(tab.box(), "again", "browsing: the box keeps its text");
  press(tab, "ArrowLeft");
  equal(tab.box(), "during browsing", "browsing: then the newer draft arrives");
  advance(1000);
  tab.type("");
  press(tab, "ArrowUp");
  advance(1000);
  otherTab("guarded", "during more browsing");
  (tab.composer.textarea as unknown as FakeElement).emit("pointerdown", { pointerId: 1 });
  equal(tab.box(), "during more browsing", "a tap in the box ends it too");

  // Edited in both tabs at once. The later save is the draft, the other one is kept.
  advance(1000);
  tab.type("mine");
  otherTab("guarded", "theirs");
  equal(tab.box(), "mine", "unsaved typing stays");
  advance(200);
  equal([tab.box(), stored("guarded")?.text, history("guarded")[0]], ["mine", "mine", ["theirs", "not_sent"]], "nothing is lost");
  advance(1000);
  tab.type("mine again");
  otherTab("guarded", "");
  advance(200);
  equal([tab.box(), stored("guarded")?.text], ["mine again", "mine again"], "a clear elsewhere does not take unsaved typing");
  tab.composer.destroy();
}

// The clock goes back: a later save is still the later one.
{
  const [tab, other] = [mount("clock"), mount("clock")];
  tab.type("before");
  advance(200);
  fakeWindow.emit("pageshow");
  equal(other.box(), "before", "the other tab follows");
  now -= 30_000;
  tab.type("after");
  advance(200);
  fakeWindow.emit("pageshow");
  equal(other.box(), "after", "also then");
  tab.composer.destroy();
  other.composer.destroy();
  now += 30_000;
}

// The page goes right after the terminal got the Insert, before the draft is
// cleared: the text may have run, so it does not wait in the box.
{
  for (const [label, last] of [["the draft was saved", "restart the server"], ["only its beginning was", "restart"]] as const) {
    const scope = `handoff ${last}`;
    let atHandoff: Array<[string, string]> = [];
    const tab = mount(scope, { inject: () => { atHandoff = [...local.map]; return "SENT"; } });
    tab.type(last);
    advance(1000);
    if (last !== "restart the server") tab.type("restart the server");
    tab.insert();
    crash();
    local.map.clear();
    for (const [key, value] of atHandoff) local.map.set(key, value);
    equal([stored(scope)?.text, held(scope)], [last, ["restart the server"]], "both copies are stored at that moment");
    const after = mount(scope);
    equal([after.box(), history(scope), held(scope), stored(scope)?.text], ["", [["restart the server", "uncertain"]], [], ""], label);
    after.composer.destroy();
  }
  // Also when the list cannot take it yet: the held copy has it.
  const unlisted = mount("handoff, no list");
  unlisted.type("restart the server");
  advance(1000);
  const saved = local.map.get(composerDraftKey("handoff, no list"))!;
  unlisted.insert();
  crash();
  local.map.set(composerDraftKey("handoff, no list"), saved);
  const setItem = local.setItem;
  local.setItem = function (key, value) { if (key.startsWith(COMPOSER_HISTORY_PREFIX)) throw new Error("QuotaExceededError"); setItem.call(this, key, value); };
  const waiting = mount("handoff, no list");
  local.setItem = setItem;
  equal([waiting.box(), held("handoff, no list"), waiting.composer.volatileContentKind()], ["", ["restart the server"], "none"], "it is stored, and not in the box");
  waiting.composer.destroy();
  // What was typed since, here or elsewhere, is not what was inserted.
  const tab = mount("handoff and more");
  tab.type("restart the server");
  tab.insert();
  tab.type("restart the server");
  advance(1000);
  crash();
  const after = mount("handoff and more");
  equal([after.box(), history("handoff and more")], ["restart the server", [["restart the server", "uncertain"]]], "the same text typed again is a new draft");
  after.composer.destroy();
}

// Storage is full when the Insert leaves.
{
  const large = "q".repeat(5_000);
  const tab = mount("no room to hold");
  tab.type(large);
  advance(1000);
  local.capacity = local.used + 20;
  session.full = true;
  tab.type(`${large}!`);
  tab.insert();
  equal([tab.box(), history("no room to hold"), held("no room to hold")], ["", [[`${large}!`, "uncertain"]], []], "Recent prompts shows it");
  equal([tab.composer.volatileContentKind(), tab.says("held in this tab only")], ["text", true], "as text of this tab only");
  equal(stored("no room to hold")?.text, large, "its stored draft is not thrown away");
  compose(tab, "blur");
  fakeWindow.emit("pagehide");
  equal(stored("no room to hold")?.text, large, "not by leaving the page either");
  const reloaded = mount("no room to hold");
  equal(reloaded.box(), large, "so a crash does not lose it");
  reloaded.composer.destroy();
  tab.deliver("written");
  equal([stored("no room to hold")?.text, tab.composer.volatileContentKind()], ["", "none"], "once it is confirmed, it goes");
  tab.composer.destroy();

  // Little is missing: the Insert gets the place of the draft it was.
  local.capacity = Infinity;
  const swapped = mount("room for one");
  swapped.type(large);
  advance(1000);
  local.capacity = local.used + 1_000;
  swapped.insert();
  equal([held("room for one"), swapped.composer.volatileContentKind(), stored("room for one")?.text], [[large], "none", ""], "one stored copy is enough");
  swapped.deliver("uncertain");
  equal(history("room for one"), [[large, "uncertain"]], "and stays");
  swapped.composer.destroy();

  // A refusal at once gives the place back.
  local.capacity = Infinity;
  const refused = mount("room, and refused", { inject: () => "NOT_SENT" });
  refused.type(large);
  advance(1000);
  local.capacity = local.used + 1_000;
  refused.insert();
  equal([refused.box(), stored("room, and refused")?.text, history("room, and refused")], [large, large, []], "it is a draft as before");
  refused.composer.destroy();

  // Nothing at all could be stored. It is reported until there is room.
  local.capacity = Infinity;
  local.full = true;
  const nothing = mount("nothing stored");
  nothing.type("only here");
  advance(1000);
  nothing.insert();
  nothing.deliver("uncertain");
  nothing.click("Write a new draft");
  equal([nothing.box(), history("nothing stored"), nothing.composer.volatileContentKind()], ["", [["only here", "uncertain"]], "text"], "it is still shown, and reported");
  nothing.composer.rescope("elsewhere");
  equal(nothing.composer.volatileContentKind(), "none", "in its own session");
  nothing.composer.rescope("nothing stored");
  equal(nothing.composer.volatileContentKind(), "text", "also after a session change");
  local.full = session.full = false;
  equal([nothing.composer.volatileContentKind(), local.map.size > 0 && history("nothing stored")], ["none", [["only here", "uncertain"]]], "then it is stored");
  crash();
  equal([...local.map].filter(([key, value]) => key.startsWith(COMPOSER_HISTORY_PREFIX) && value.includes("only here")).length, 1, "for the next page");
  nothing.composer.destroy();
}

// A draft that a prompt from the list replaces is listed at once.
{
  recordComposerHistory("an old prompt", "replaced");
  recordComposerHistory("another one", "replaced");
  const unsent = (): string[] => history("replaced").filter(([, state]) => state === "not_sent").map(([text]) => text!);
  const tab = mount("replaced");
  tab.type("my own draft");
  advance(1000);
  tab.load("an old prompt");
  equal([tab.box(), unsent()], ["an old prompt", ["my own draft"]], "without waiting for anything");
  advance(1000);
  crash();
  const after = mount("replaced");
  equal([after.box(), unsent()], ["an old prompt", ["my own draft"]], "so a crash does not lose it");
  after.load("another one");
  equal(unsent(), ["my own draft"], "a loaded prompt that is listed is not listed again");
  after.type("another one, edited");
  after.load("another one");
  equal(unsent(), ["another one, edited", "my own draft"], "an edited one is a draft");
  after.click("Undo loading recent prompt and restore previous draft");
  equal([after.box(), stored("replaced")?.text, unsent()], ["an old prompt", "an old prompt", ["another one, edited", "my own draft"]], "Undo has the first one that this page replaced");
  after.type("");
  after.composer.destroy();

  const undone = mount("replaced");
  undone.type("typed twice");
  undone.load("an old prompt");
  equal(unsent().includes("typed twice"), true, "listed");
  undone.click("Undo loading recent prompt and restore previous draft");
  equal([undone.box(), stored("replaced")?.text, unsent().includes("typed twice")], ["typed twice", "typed twice", false], "Undo makes it the draft again, in one place");
  undone.click("Clear composer draft");
  equal(unsent().includes("typed twice"), false, "and clearing it is final");
  undone.composer.destroy();

  // Too long to list: only Undo has it, and that is said.
  const huge = "h".repeat(600_000);
  const long = mount("replaced");
  long.type(huge);
  long.load("an old prompt");
  equal([long.composer.volatileContentKind(), unsent().includes(huge)], ["text", false], "it is in this tab only");
  long.click("Undo loading recent prompt and restore previous draft");
  equal(long.box().length, huge.length, "Undo works");
  long.type("");
  long.composer.destroy();
}

// Two tabs are edited at once, and no event has told either about the other.
{
  const [one, two] = [mount("two tabs"), mount("two tabs")];
  one.type("from one");
  two.type("from two");
  advance(200);
  equal([stored("two tabs")?.text, history("two tabs")], ["from two", [["from one", "not_sent"]]], "the draft that is replaced is listed");
  const event = { key: composerDraftKey("two tabs") };
  fakeWindow.emit("storage", event);
  equal([one.box(), two.box(), history("two tabs").length], ["from two", "from two", 1], "both show the later one, and it is listed once");

  // Taking turns is no conflict.
  for (const [tab, text] of [[one, "first turn"], [two, "second turn"], [one, "third turn"]] as const) {
    advance(1000);
    tab.type(text);
    advance(200);
    fakeWindow.emit("storage", event);
    equal([one.box(), two.box(), history("two tabs").length], [text, text, 1], "each goes on from the other's text");
  }

  // Clearing means the text in this box.
  advance(1000);
  one.type("one goes on");
  advance(200);
  two.click("Clear composer draft");
  equal([two.box(), stored("two tabs")?.text], ["one goes on", "one goes on"], "not what the other tab has typed");
  one.click("Clear composer draft");
  fakeWindow.emit("storage", event);
  equal([one.box(), two.box(), history("two tabs").length], ["", "", 1], "a clear of what both show is one");

  // Two processes: each wrote before it could see the other's text.
  advance(1000);
  one.type("overwritten unseen");
  advance(200);
  otherTab("two tabs", "written at the same time", now, 0);
  equal([one.box(), history("two tabs")[0]], ["written at the same time", ["overwritten unseen", "not_sent"]], "its author lists it");
  advance(1000);
  one.type("seen elsewhere");
  advance(200);
  otherTab("two tabs", "edited there");
  equal([one.box(), history("two tabs").length], ["edited there", 2], "text that the other tab went on from is not listed");
  advance(1000);
  one.type("saved later");
  advance(200);
  otherTab("two tabs", "saved earlier, stored later", now - 1, 0);
  equal([one.box(), stored("two tabs")?.text, history("two tabs")[0]], ["saved later", "saved later", ["saved earlier, stored later", "not_sent"]], "the later draft wins in both, and neither is lost");
  for (const tab of [one, two]) tab.composer.destroy();
}

// The operator closed the Composer with a draft in it.
{
  const close = (tab: Mounted): void => { tab.composer.closeFromTrustedEvent({ isTrusted: true, preventDefault() {} } as unknown as Event); };
  const isOpen = (tab: Mounted): boolean => tab.composer.instrumentation().open;
  const reload = (tab: Mounted, scope: string): Mounted => { fakeWindow.emit("pagehide"); tab.composer.destroy(); return mount(scope); };
  let tab = mount("closed");
  tab.composer.showWithoutFocus();
  tab.type("for later");
  close(tab);
  tab = reload(tab, "closed");
  equal([isOpen(tab), tab.box()], [false, "for later"], "it stays closed, with the draft");
  tab.composer.rescope("elsewhere");
  tab.composer.rescope("closed");
  equal([isOpen(tab), tab.box()], [false, "for later"], "also when the session comes back");
  tab.composer.showWithoutFocus();
  tab = reload(tab, "closed");
  equal(isOpen(tab), true, "opening it ends that");
  tab.type("");
  close(tab);
  tab.composer.destroy();
  saveComposerDraft("closed", { text: "arrived since", mode: "code", size: "compact", savedAt: now + 1 });
  tab = mount("closed");
  equal(isOpen(tab), true, "closing an empty one does not hide a later draft");
  tab.composer.destroy();
  saveComposerDraft("untouched", { text: "recovered", mode: "code", size: "compact", savedAt: now });
  tab = mount("untouched");
  equal(isOpen(tab), true, "nor does a pane that was never opened");
  tab.composer.destroy();
}

// The saved open state holds without a draft.
{
  saveComposerSessionOpen("open", true);
  const opened = mount("open");
  const closed = mount("never opened");
  equal([opened, closed].map((tab) => tab.composer.instrumentation().open), [true, false], "open as it was left");
  opened.composer.destroy();
  closed.composer.destroy();
}

// After 72 hours nothing is left but the open states.
{
  advance(73 * 3_600_000);
  pruneComposerHistory();
  equal([...local.map.keys(), ...session.map.keys()].filter((key) => /v2\../.test(key)), [], "no text or time of a clear");
}

console.log("composer durability unit tests: PASS");
