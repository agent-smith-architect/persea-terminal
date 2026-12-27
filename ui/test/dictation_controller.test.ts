import { DictationController, DictationCoordinator, type DictationTarget } from "../src/dictation_controller";
import type { RecorderEvents } from "../src/dictation_recorder";
import { DictationVAD, dbFS } from "../src/dictation_vad";
import { transcribe, TranscriptionError } from "../src/transcription_client";

function check(ok: boolean, what: string): void {
  if (!ok) throw new Error(what);
}
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const coordinator = new DictationCoordinator();
const capability = { enabled: true, mode: "utterance", streaming: false, max_bytes: 32, max_duration_seconds: 300,
  remote: false, media_types: ["audio/webm"] } as const;

function setup(selected = false) {
  let draft = selected ? "Keep OLD here" : "";
  let policyChanges = 0;
  let target: DictationTarget = { start: 0, end: 0, scopeGeneration: 1, draftRevision: 0 };
  if (selected) target = { ...target, start: 5, end: 8 };
  let events!: RecorderEvents;
  let closed = 0;
  let requests = 0;
  let resolve!: (text: string) => void;
  let reject!: (error: Error) => void;
  const results: string[] = [];
  const ctrl = new DictationController(capability, coordinator, {
    available: () => true, snapshot: () => target, changed() {}, meter() {},
    policyChanged() { policyChanges++; },
    insert: (text) => {
      draft = draft.slice(0, target.start) + text + draft.slice(target.end);
      results.push(text);
      target = { ...target, draftRevision: target.draftRevision + 1 };
      return true;
    },
  }, async (_cap, _signal, callbacks) => {
    events = callbacks;
    return {
      close() { closed++; },
      async finish(rotate) { if (!rotate) closed++; return new Blob(["voice"]); },
    };
  }, () => new Promise<string>((ok, fail) => { requests++; resolve = ok; reject = fail; }));
  return {
    ctrl, results, draft: () => draft, policyChanges: () => policyChanges,
    interrupted: () => events.interrupted("Microphone disconnected.", true),
    closed: () => closed, requests: () => requests,
    edit: () => target = { ...target, start: 3, end: 3 },
    rescope: () => target = { ...target, scopeGeneration: 2 },
    reattach: () => target = { ...target, authorityGeneration: 2 },
    reply: (text: string) => resolve(text),
    fail: (code: TranscriptionError["code"] = "transcription_busy", wait = 0) => reject(new TranscriptionError(code, wait)),
    sample: (db: number | undefined, elapsed: number) => events.sample(db, elapsed),
    phrase(start: number) {
      for (let t = 40; t <= 1200; t += 40) events.sample(t <= 400 ? -20 : -90, start + t);
    },
  };
}

async function run(): Promise<void> {
  const vad = new DictationVAD();
  check(vad.sample(-80, 30_000) === "idle" && !vad.voiced, "idle");
  check(dbFS(new Float32Array([0.1, -0.1])) < -19, "RMS");
  vad.sample(-20, 0);
  vad.sample(-20, 150);
  check(vad.sample(-20, 30_000) === "continue" && vad.sample(-45, 45_000) === "rotate", "hard cap");
  const fan = new DictationVAD();
  for (let t = 0; t <= 30_000; t += 40) {
    check(fan.sample(-40, t) === (t < 30_000 ? "continue" : "idle"), "stationary fan must reach idle");
  }
  const speech = new DictationVAD();
  for (let t = 0; t < 5000; t += 40) speech.sample(-40, t);
  for (let t = 5000; t < 6200; t += 40) speech.sample(-26 + 3 * Math.sin(t / 100), t);
  check(speech.voiced && speech.sample(-40, 7000) === "rotate", "speech over fan noise");

  for (const trace of [[-21, -22, -24], [-25, -80, -23], [-80, -80, -80]]) {
    const tail = setup();
    await tail.ctrl.start();
    tail.ctrl.setLive(true);
    trace.forEach((db, i) => tail.sample(db, i * 40));
    tail.ctrl.stop();
    await tick();
    check(tail.requests() === (trace[0] > -40 ? 1 : 0), "explicit stop " + trace);
    tail.ctrl.cancel();
  }
  const quiet = setup();
  await quiet.ctrl.start();
  quiet.ctrl.setLive(true);
  quiet.sample(-70, 30_000);
  check(!quiet.ctrl.busy && !quiet.requests() && quiet.closed() === 1, "discard silence and release device");
  quiet.ctrl.setLive(false);
  await quiet.ctrl.start();
  await quiet.ctrl.start();
  quiet.sample(-20, 300_000);
  quiet.ctrl.stop();
  await tick();
  check(quiet.closed() === 2 && quiet.requests() === 1, "duration limit finalizes once");
  quiet.reply(" ");
  await tick();
  check(!quiet.results.length && !quiet.ctrl.busy, "empty text left alone");

  for (const reason of ["manual", "interrupt", "limit", "recovered"]) {
    const s = setup();
    await s.ctrl.start();
    s.ctrl.setLive(true);
    s.sample(undefined, 30_000);
    check(s.ctrl.capture === "recording" && !s.requests(), "missing analysis is not silence");
    if (reason === "manual") {
      s.sample(undefined, 31_520);
      check(!s.ctrl.live && s.ctrl.manualOnly && s.ctrl.notice.includes("Live detection unavailable"), "manual fallback");
      s.ctrl.setLive(true);
      check(!s.ctrl.live, "no reactivation without analysis");
      s.ctrl.stop();
    } else if (reason === "interrupt") s.interrupted();
    else if (reason === "limit") s.sample(undefined, 300_000);
    else {
      s.sample(-90, 31_400);
      check(s.ctrl.live && s.ctrl.capture === "recording", "reset silence timer after recovery");
      s.ctrl.stop();
    }
    await tick();
    check(s.requests() === 1 && s.closed() === 1, "preserve clip " + reason);
    s.reply("partial");
    await tick();
    check(reason === "interrupt" ? s.ctrl.processing === "review" && !s.results.length
      : s.results[0] === "partial", "partial placement " + reason);
    s.ctrl.cancel();
  }

  const redo = setup(true);
  await redo.ctrl.start();
  redo.ctrl.setLive(true);
  redo.phrase(0);
  redo.phrase(1200);
  await tick();
  redo.fail("invalid_audio_request");
  await tick();
  redo.ctrl.recordAgain();
  await tick();
  check(redo.requests() === 1 && redo.ctrl.capture === "recording" && redo.ctrl.manualOnly, "hold B while replacing A");
  redo.ctrl.stop();
  await tick();
  redo.reply("replacement A");
  await tick();
  check(redo.requests() === 2 && redo.ctrl.review === "replacement A", "replacement precedes B");
  redo.ctrl.accept();
  redo.reply("B");
  await tick();
  check(redo.requests() === 3 && redo.ctrl.review === "B", "preserve B for explicit review");
  redo.ctrl.cancel();

  for (const code of ["audio_upload_incomplete", "invalid_audio_request", "speech_policy_changed"] as const) {
    const gap = setup(true);
    await gap.ctrl.start();
    gap.ctrl.setLive(true);
    gap.phrase(0);
    gap.phrase(1200);
    await tick();
    gap.fail(code);
    await tick();
    if (code === "speech_policy_changed") {
      gap.ctrl.retry();
      check(gap.policyChanges() === 1 && !gap.ctrl.busy && !gap.ctrl.canRetry && gap.requests() === 1
        && gap.closed() === 1 && gap.draft() === "Keep OLD here", "policy change drops queue and capture");
      continue;
    }
    check(gap.ctrl.canRetry === (code === "audio_upload_incomplete"), "retention " + code);
    gap.ctrl.discard();
    check(gap.requests() === 2, "B starts after explicit discard");
    gap.reply("B");
    await tick();
    check(gap.ctrl.processing === "review" && gap.ctrl.review === "B" && gap.draft() === "Keep OLD here",
      "failed Live phrase must not retarget selection");
    gap.ctrl.accept();
    check(gap.draft() === "Keep B here", "explicit placement after gap");
    gap.ctrl.cancel();
  }

  const intermittent = setup();
  await intermittent.ctrl.start();
  intermittent.ctrl.setLive(true);
  for (let t = 0; t <= 1640; t += 40) intermittent.sample(t % 120 === 0 ? -20 : undefined, t);
  check(intermittent.ctrl.manualOnly && !intermittent.ctrl.live, "intermittent clock progress cannot reset recovery");
  intermittent.ctrl.cancel();
  const stable = setup();
  await stable.ctrl.start();
  stable.ctrl.setLive(true);
  stable.sample(undefined, 0);
  for (let t = 40; t < 1400; t += 40) stable.sample(-70, t);
  stable.sample(undefined, 1700);
  check(stable.ctrl.live && !stable.ctrl.manualOnly, "stable progress clears the earlier fault");
  stable.ctrl.cancel();

  const originalFetch = globalThis.fetch;
  const previous = Object.getOwnPropertyDescriptor(globalThis, "document");
  try {
    Object.defineProperty(globalThis, "document", { configurable: true, value: {
      cookie: "__Host-persea-terminal-csrf=" + "a".repeat(43),
    } });
    for (const status of [404, 405]) {
      globalThis.fetch = async () => new Response("speech disabled", { status });
      const result = await transcribe(new Blob(["clip"]), new AbortController().signal, true).catch(error => error);
      check(result instanceof TranscriptionError && result.code === "speech_policy_changed"
        && !result.retryable, "disabled route " + status);
    }
  } finally {
    globalThis.fetch = originalFetch;
    if (previous) Object.defineProperty(globalThis, "document", previous);
    else Reflect.deleteProperty(globalThis, "document");
  }

  const a = setup();
  await a.ctrl.start();
  a.ctrl.setLive(true);
  for (const t of [0, 1200, 2400]) a.phrase(t);
  await tick();
  check(a.closed() === 1 && a.requests() === 1 && a.ctrl.busy, "must stop and drain at capacity");
  for (const text of ["A", "B", "C"]) {
    a.reply(text);
    await tick();
  }
  check(!a.ctrl.busy && a.results.join("") === "ABC", "queue order");
  a.ctrl.setLive(false);
  await a.ctrl.start();
  a.ctrl.stop();
  await tick();
  a.edit();
  a.reply("review");
  await tick();
  check(a.ctrl.processing === "review" && a.results.length === 3, "changed target");
  a.ctrl.accept();
  check(a.results.at(-1) === "review", "explicit insert");
  await a.ctrl.start();
  a.ctrl.stop();
  await tick();
  a.fail();
  await tick();
  check(a.ctrl.processing === "failed" && a.requests() === 5, "no automatic retries");
  a.ctrl.retry();
  await tick();
  check(a.requests() === 6, "explicit retry");
  a.rescope();
  a.reply("stale");
  await tick();
  check(a.results.length === 4, "scope fence");
  await a.ctrl.start();
  a.ctrl.stop();
  await tick();
  a.reattach();
  a.reply("retired");
  await tick();
  check(!a.ctrl.busy && a.results.length === 4, "attachment generation fence");
  const b = setup();
  await a.ctrl.start();
  await b.ctrl.start();
  check(!a.ctrl.busy && b.ctrl.busy, "single owner");
  b.ctrl.stop();
  await tick();
  b.ctrl.cancel();
  b.reply("late");
  await tick();
  check(!b.results.length, "late reply");
  for (const code of ["audio_upload_timeout", "network", "transcription_provider_error", "transcription_busy",
    "transcription_unavailable", "transcription_timeout"] as const) {
    check(new TranscriptionError(code).retryable, "retryable " + code);
  }
  for (const code of ["audio_too_large", "unsupported_audio", "invalid_audio", "transcription_configuration",
    "access_denied", "invalid_audio_request"] as const) {
    const permanent = setup();
    await permanent.ctrl.start();
    permanent.ctrl.stop();
    await tick();
    permanent.fail(code);
    await tick();
    permanent.ctrl.retry();
    check(permanent.ctrl.canRecordAgain && !permanent.ctrl.canRetry && permanent.requests() === 1, "permanent " + code);
    permanent.ctrl.discard();
  }
  for (const retry of [true, false]) {
    const delayed = setup();
    await delayed.ctrl.start();
    delayed.ctrl.stop();
    await tick();
    let now = 0;
    const originalNow = Date.now;
    const originalSchedule = globalThis.setTimeout;
    let expire!: () => void;
    try {
      Date.now = () => now;
      globalThis.setTimeout = (callback, delay) => {
        check(delay === 90_000, "60s backoff needs 90s retention");
        expire = () => { if (typeof callback === "function") callback(); };
        return 1;
      };
      delayed.fail("transcription_unavailable", 60);
      await Promise.resolve();
      now = 59_999;
      delayed.ctrl.retry();
      check(delayed.requests() === 1, "must honor Retry-After");
      now = 60_000;
      check(delayed.ctrl.canRetry, "must still have audio");
      if (retry) {
        delayed.ctrl.retry();
        check(delayed.requests() === 2, "retry at 60s");
        delayed.reply("recovered");
        await Promise.resolve();
        check(delayed.results[0] === "recovered", "recovered");
      } else {
        now = 90_000;
        expire();
        check(!delayed.ctrl.canRetry && !delayed.ctrl.busy, "must expire after usable window");
      }
    } finally { Date.now = originalNow; globalThis.setTimeout = originalSchedule; }
  }
  const expiring = setup();
  await expiring.ctrl.start();
  expiring.ctrl.stop();
  await tick();
  const schedule = globalThis.setTimeout;
  let expire: (() => void) | undefined;
  try {
    globalThis.setTimeout = (callback, delay) => {
      if (delay !== 60_000 || typeof callback !== "function") throw new Error("unexpected timer");
      expire = () => callback();
      return 1;
    };
    expiring.fail();
    await Promise.resolve();
    check(expiring.ctrl.canRetry, "failed recording retained briefly");
    expire!();
    expiring.ctrl.retry();
    check(!expiring.ctrl.busy && !expiring.ctrl.canRetry && expiring.requests() === 1, "audio expired");
  } finally { globalThis.setTimeout = schedule; }
  console.log("dictation controller and VAD passed");
}
void run();
