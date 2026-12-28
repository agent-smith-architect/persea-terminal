import { DictationController, DictationCoordinator, manualNotice, type DictationTarget } from "../src/dictation_controller";
import { openRecorder, type RecorderEvents } from "../src/dictation_recorder";
import { DictationVAD, dbFS } from "../src/dictation_vad";
import { transcribe, TranscriptionError } from "../src/transcription_client";

function check(ok: boolean, what: string): void {
  if (!ok) throw new Error(what);
}
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const coordinator = new DictationCoordinator();
const capability = { enabled: true, mode: "utterance", streaming: false, max_bytes: 32, max_duration_seconds: 300,
  remote: false, media_types: ["audio/webm"] } as const;

function setup(selected = false, recorder?: typeof openRecorder) {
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
  }, recorder ?? (async (_cap, _signal, callbacks) => {
    events = callbacks;
    return {
      close() { closed++; },
      async finish(rotate) { if (!rotate) closed++; return new Blob(["voice"]); },
    };
  }), () => new Promise<string>((ok, fail) => { requests++; resolve = ok; reject = fail; }));
  return {
    ctrl, results, draft: () => draft, policyChanges: () => policyChanges,
    interrupted: () => events.interrupted("Microphone disconnected.", true),
    lost: () => events.interrupted("Microphone disconnected.", false),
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

// Drive the real recorder's sampling loop independently of the audio clock.
async function clockTraces(): Promise<void> {
  let now = 0, audioTime = 0, level = 0, reads = 0;
  let sample!: () => void;
  const mocks = {
    performance: { now: () => now },
    navigator: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [] }) } },
    setInterval(callback: () => void, ms: number) {
      check(ms === 40, "sampling cadence");
      sample = callback;
    },
    AudioContext: class extends EventTarget {
      state = "running";
      get currentTime() { return audioTime / 1000; }
      async resume() {}
      async close() {}
      createMediaStreamSource() { return { connect() {} }; }
      createAnalyser() {
        return { getFloatTimeDomainData(buffer: Float32Array) { reads++; buffer.fill(level); } };
      }
    },
    MediaRecorder: class {
      static isTypeSupported() { return true; }
      ondataavailable?: (chunk: { data: Blob }) => void;
      onstop?: () => void;
      start() {}
      stop() {
        this.ondataavailable?.({ data: new Blob(["speech"]) });
        this.onstop?.();
      }
    },
  };
  const original = Object.getOwnPropertyDescriptors(globalThis);
  const failures: string[] = [];
  try {
    for (const [key, value] of Object.entries(mocks)) Object.defineProperty(globalThis, key, { configurable: true, value });
    for (const [trace, expected] of [
      ["one duplicate", 1720], ["280ms", 1720], ["400ms", 1720], ["quantized", 1720],
      ["interrupted", 2040], ["400ms cap", 45000], ["interrupted cap", 45000],
      ["late stall cap", 45000], ["late freeze cap", 45000],
      ["frozen", 3000], ["zeros", 2520], ["zeros + stalls", 3600], ["quiet", 3200], ["zero reset", 2800],
      ["early speech", 1240], ["after silence", 3520],
    ] as const) {
      now = audioTime = reads = 0;
      const s = setup(false, openRecorder);
      await s.ctrl.start();
      s.ctrl.setLive(true);
      const manual = trace === "frozen";
      const zeros = trace.startsWith("zeros");
      const quiet = trace === "quiet" || trace === "zero reset";
      let advanced = 0;
      for (now = 40; now <= expected; now += 40) {
        const duplicate = trace === "frozen" || (trace === "early speech" && now < 280)
          || (trace === "one duplicate" && now === 1000)
          || (trace.startsWith("interrupted") && now >= 1000 && now < 1240)
          || (trace === "late stall cap" && now >= 44800 && now < 46160)
          || (trace === "late freeze cap" && now >= 44800)
          || (trace === "zeros + stalls" && now % 1000 >= 800)
          || (trace.startsWith("400") && now % 400 === 0) || (trace === "280ms" && now % 280 === 0);
        const next = duplicate ? audioTime : trace === "quantized" ? Math.floor(now / 100) * 100 : now;
        if (next > audioTime) advanced++;
        audioTime = next;
        level = trace === "early speech" ? (now <= 440 ? 0.1 : 0)
          : trace === "after silence" ? (now > 2520 && now <= 2720 ? 0.1 : 0)
          : zeros || (trace === "zero reset" && now !== 1400) ? 0
          : !quiet && (now <= 920 || trace.endsWith("cap")) ? 0.1 : 0.000316;
        sample();
        if (s.ctrl.processing !== "idle" || s.ctrl.manualOnly) break;
      }
      if (s.ctrl.manualOnly !== manual || s.ctrl.live === manual || reads !== advanced
        || now !== (quiet || zeros ? expected + 40 : expected) || manual !== s.ctrl.notice.includes("Live detection unavailable")) {
        failures.push(trace + " at " + now + "ms, manual=" + s.ctrl.manualOnly + ", reads=" + reads + "/" + advanced);
      }
      if (manual || quiet || zeros) s.ctrl.stop();
      await tick();
      if (s.requests() !== (quiet ? 0 : 1)) failures.push(trace + " uploads=" + s.requests());
      s.ctrl.cancel();
    }
  } finally {
    for (const key of Object.keys(mocks)) {
      if (original[key]) Object.defineProperty(globalThis, key, original[key]);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
  check(!failures.length, failures.join(", "));
}

async function wakeLocks(): Promise<void> {
  const original = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const requests: string[] = [];
  const released: number[] = [];
  let grant!: () => void;
  const wakeLock = {
    async request(type: string) {
      const id = requests.push(type);
      if (id === 1) await new Promise<void>(resolve => { grant = resolve; });
      if (id === 4) throw new DOMException("denied", "NotAllowedError");
      return { async release() { released.push(id); } };
    },
  };
  try {
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: { wakeLock } });
    const s = setup();
    await s.ctrl.start();
    check(requests.join() === "screen", "request screen wake lock on recording");
    s.ctrl.cancel();
    await s.ctrl.start();
    grant();
    await tick();
    check(released.join() === "1", "release a late grant without affecting the next capture");
    s.ctrl.stop();
    check(released.join() === "1,2", "release on Stop before upload finishes");
    s.ctrl.cancel();
    await s.ctrl.start();
    s.lost();
    check(released.join() === "1,2,3", "release on interruption");
    await s.ctrl.start();
    await tick();
    check(s.ctrl.capture === "recording", "wake lock denial is harmless");
    s.ctrl.cancel();
  } finally {
    if (original) Object.defineProperty(globalThis, "navigator", original);
    else Reflect.deleteProperty(globalThis, "navigator");
  }
}

async function liveWindows(): Promise<void> {
  for (const end of ["stop", "cancel", "lost", "single"]) {
    const s = setup();
    await s.ctrl.start();
    s.ctrl.setLive(true);
    s.sample(undefined, 3000);
    check(s.ctrl.manualOnly && !s.ctrl.live, "temporary Single");
    if (end === "single") s.ctrl.setLive(false);
    if (end === "stop") s.ctrl.stop();
    else if (end === "lost") s.lost();
    else s.ctrl.cancel();
    check(!s.ctrl.manualOnly && s.ctrl.live === (end !== "single"), "remember mode after fallback " + end);
    s.ctrl.cancel();
  }
  const quiet = setup();
  await quiet.ctrl.start();
  quiet.sample(-80, 32000);
  quiet.ctrl.setLive(true);
  for (const time of [32040, 61960]) quiet.sample(-80, time);
  check(quiet.ctrl.capture === "recording", "Single silence does not count towards Live timeout");
  quiet.sample(-80, 62000);
  check(!quiet.ctrl.busy && quiet.ctrl.notice.includes("30 s"), "full Live silence window");

  const speech = setup();
  await speech.ctrl.start();
  speech.sample(-20, 40);
  speech.sample(-20, 50000);
  speech.ctrl.setLive(true);
  speech.sample(-20, 50040);
  check(speech.ctrl.processing === "idle", "Single speech does not force a cut");
  speech.sample(undefined, 54000);
  speech.sample(-20, 56000);
  speech.sample(-20, 56240);
  speech.sample(-20, 94960);
  check(speech.ctrl.live && speech.ctrl.processing === "idle", "no early cut after recovery");
  speech.sample(-20, 95000);
  await tick();
  check(speech.requests() === 1 && speech.ctrl.capture === "recording", "recovery keeps Live deadline");
  speech.ctrl.setLive(false);
  speech.sample(-20, 299960);
  speech.ctrl.setLive(true);
  speech.sample(-20, 300000);
  check(speech.ctrl.capture === "idle" && speech.ctrl.notice.includes("time limit"), "total limit spans modes");
  speech.ctrl.cancel();
}

async function run(): Promise<void> {
  await wakeLocks();
  await liveWindows();
  await clockTraces();
  for (const live of [true, false]) {
    const s = setup();
    await s.ctrl.start();
    s.ctrl.setLive(live);
    s.sample(undefined, 0);
    s.sample(undefined, 3000);
    check(s.ctrl.manualOnly && !s.ctrl.live && !!s.ctrl.notice === live, "only Live announces clock fallback");
    for (let t = 3040; t < 3280; t += 40) s.sample(-20, t);
    check(s.ctrl.manualOnly && !s.ctrl.live, "wait for continuous progress");
    s.sample(-80, 3280);
    check(!s.ctrl.manualOnly && s.ctrl.live === live && !s.ctrl.notice, "recover prior mode");
    s.sample(-80, 4040);
    await tick();
    check(s.requests() === Number(live), "speech during manual recovery rotates immediately after pause");
    s.ctrl.cancel();
  }
  for (const tail of [40, 399, 400, 800]) {
    const s = setup();
    await s.ctrl.start();
    s.ctrl.setLive(true);
    for (let i = 0; i < 5; i++) {
      s.phrase(i * 1200);
      await tick();
      s.reply("phrase");
      await tick();
    }
    s.sample(-20, 6000 + tail);
    s.ctrl.stop();
    await tick();
    check(s.requests() === (tail < 400 ? 5 : 6), "filter only brief later spikes " + tail);
    if (tail >= 400) { s.reply(""); await tick(); }
    check(!s.ctrl.busy && !s.ctrl.notice && s.results.length === 5, "no empty notice after success");
  }
  for (const outcome of ["stop", "cancel", "failure"]) {
    const s = setup();
    await s.ctrl.start();
    s.ctrl.setLive(true);
    s.phrase(0);
    await tick();
    s.reply("");
    await tick();
    if (outcome === "cancel") s.ctrl.cancel();
    else if (outcome === "failure") {
      s.phrase(1200);
      await tick();
      s.fail();
      await tick();
      s.ctrl.discard();
    } else s.ctrl.stop();
    check(!s.ctrl.busy && s.ctrl.notice === (outcome === "stop" ? "No speech detected" : ""), "empty " + outcome);
  }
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

  for (const review of [false, true]) {
    const next = setup();
    await next.ctrl.start();
    next.ctrl.setLive(true);
    next.phrase(0);
    await tick();
    next.reply(" ");
    await tick();
    check(!next.ctrl.notice, "empty phrase stays silent during recording");
    next.phrase(1200);
    await tick();
    if (review) next.edit();
    next.reply("speech");
    await tick();
    check(!next.ctrl.notice && (review ? next.ctrl.review : next.draft()) === "speech", "clear stale empty notice");
    next.ctrl.stop();
    if (review) next.ctrl.discard();
    check(!next.ctrl.notice && !next.ctrl.busy, "recognized text counts even after review discard");
  }

  for (const reason of ["manual", "interrupt", "limit", "recovered"]) {
    const s = setup();
    await s.ctrl.start();
    s.ctrl.setLive(true);
    s.sample(-70, 29_960);
    s.sample(undefined, 30_000);
    check(s.ctrl.capture === "recording" && !s.requests(), "missing analysis is not silence");
    if (reason === "manual") {
      s.sample(undefined, 32_500);
      check(s.ctrl.live && !s.ctrl.notice, "allow device startup");
      s.sample(undefined, 33_000);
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
  check(redo.requests() === 1 && redo.ctrl.capture === "recording" && !redo.ctrl.live, "hold B while replacing A");
  redo.ctrl.setLive(true);
  check(!redo.ctrl.live, "replacement is always one clip");
  redo.interrupted();
  await tick();
  redo.reply(" ");
  await tick();
  check(redo.ctrl.canRecordAgain && redo.ctrl.hasQueuedPhrases && redo.requests() === 2
    && redo.ctrl.error === "No speech detected. Record a replacement or discard."
    && redo.ctrl.notice.includes("disconnected"), "empty replacement must hold B and preserve interruption");
  redo.ctrl.recordAgain();
  await tick();
  redo.ctrl.stop();
  await tick();
  redo.reply("replacement A");
  await tick();
  check(redo.requests() === 3 && redo.ctrl.review === "replacement A" && !redo.ctrl.notice, "replacement precedes B");
  redo.ctrl.accept();
  redo.reply("B");
  await tick();
  check(redo.requests() === 4 && redo.ctrl.review === "B", "preserve B for explicit review");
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
  for (let t = 0; t <= 3640; t += 40) intermittent.sample(t % 120 === 0 ? -20 : undefined, t);
  check(!intermittent.ctrl.manualOnly && intermittent.ctrl.live && !intermittent.requests(),
    "intermittent progress neither freezes the clock nor confirms speech");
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
  check(a.ctrl.processing === "review" && a.ctrl.review === "retired" && a.results.length === 4,
    "reattachment requires review");
  a.ctrl.discard();
  const queued = setup();
  await queued.ctrl.start();
  queued.ctrl.setLive(true);
  queued.phrase(0);
  queued.reattach();
  queued.phrase(1200);
  await tick();
  check(queued.ctrl.capture === "recording" && queued.ctrl.hasQueuedPhrases, "reattach preserves Live queue");
  queued.ctrl.stop();
  queued.fail();
  await tick();
  check(queued.ctrl.canRetry, "keep Retry after reattach");
  queued.ctrl.retry();
  queued.reply("first");
  await tick();
  check(queued.ctrl.review === "first" && !queued.results.length, "retry requires review");
  queued.ctrl.accept();
  queued.reply("second");
  await tick();
  check(queued.ctrl.review === "second" && queued.results.join() === "first", "later phrase also requires review");
  queued.rescope();
  queued.ctrl.recheck();
  check(!queued.ctrl.busy && !queued.ctrl.review, "scope loss still clears pending review");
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
    check(!expiring.ctrl.busy && !expiring.ctrl.canRetry && expiring.requests() === 1
      && expiring.ctrl.notice === "Failed recording expired.", "audio expired");
  } finally { globalThis.setTimeout = schedule; }
  const expiredSilence = setup();
  expiredSilence.ctrl.live = true;
  await expiredSilence.ctrl.start();
  expiredSilence.phrase(0);
  await tick();
  check(expiredSilence.requests() === 1 && expiredSilence.ctrl.busy, "first Live phrase in flight");
  for (let ms = 1240; ms <= 31_240; ms += 40) expiredSilence.sample(-90, ms);
  check(expiredSilence.ctrl.notice === "Stopped after 30 s of silence" && expiredSilence.ctrl.busy,
    "silence notice appears while earlier phrase is still in flight");
  expiredSilence.ctrl.expireNotice();
  check(expiredSilence.ctrl.notice === "", "silence notice expired visually");
  expiredSilence.reply("");
  await tick();
  check(!expiredSilence.ctrl.busy && expiredSilence.ctrl.notice === "",
    "delayed empty reply must not resurrect No speech detected after expired silence notice");

  const editedAfterSilence = setup();
  editedAfterSilence.ctrl.live = true;
  await editedAfterSilence.ctrl.start();
  editedAfterSilence.phrase(0);
  await tick();
  for (let ms = 1240; ms <= 31_240; ms += 40) editedAfterSilence.sample(-90, ms);
  check(editedAfterSilence.ctrl.notice === "Stopped after 30 s of silence" && editedAfterSilence.ctrl.busy,
    "silence notice visible before user edit");
  editedAfterSilence.ctrl.edited();
  check(editedAfterSilence.ctrl.notice === "", "editing clears silence notice");
  editedAfterSilence.reply("");
  await tick();
  check(!editedAfterSilence.ctrl.busy && editedAfterSilence.ctrl.notice === "",
    "delayed empty reply after user-cleared silence notice must not resurrect No speech detected");

  const expiredManual = setup();
  expiredManual.ctrl.live = true;
  await expiredManual.ctrl.start();
  expiredManual.sample(undefined, 3000);
  check(expiredManual.ctrl.notice === manualNotice, "manual fallback notice appeared");
  expiredManual.ctrl.expireNotice();
  expiredManual.ctrl.stop();
  await tick();
  expiredManual.reply("");
  await tick();
  check(!expiredManual.ctrl.busy && expiredManual.ctrl.notice === "No speech detected",
    "expired fallback notice during capture must still report empty final result");

  console.log("dictation controller and VAD passed");
}
void run();
