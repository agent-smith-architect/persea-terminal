"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const playwright = require(process.env.PERSEA_PLAYWRIGHT_MODULE || "playwright");
const { startWorkspaceFixture, withWorkspaceTLS } = require("./workspace_fixture.cjs");

const speech = {
  enabled: true, mode: "utterance", streaming: false, max_bytes: 8388608, max_duration_seconds: 300,
  remote: false, media_types: ["audio/webm", "audio/ogg", "audio/mp4", "audio/wav"],
};

// Optional codec lane. Use the actual analyser, encoder and decoder on
// two consecutive recordings from a single synthetic stream.
function installSyntheticSource() {
  const mock = window.voice = { clips: [], violations: [] };
  document.addEventListener("securitypolicyviolation", e => mock.violations.push(e.violatedDirective));
  Object.defineProperty(navigator, "mediaDevices", { value: {
    async getUserMedia() {
      const context = mock.source = new AudioContext();
      const destination = context.createMediaStreamDestination();
      const oscillator = context.createOscillator();
      const level = mock.level = context.createGain();
      level.gain.value = 0.1;
      oscillator.connect(level).connect(destination);
      oscillator.start();
      await context.resume();
      return destination.stream;
    },
  } });
  const realFetch = window.fetch.bind(window);
  window.fetch = async (url, init) => {
    if (url !== "/api/transcriptions") return realFetch(url, init);
    const bytes = await init.body.arrayBuffer();
    const signature = new Uint8Array(bytes);
    const magic = String.fromCharCode(...signature.slice(0, 8));
    const format = magic.startsWith("OggS") ? "audio/ogg" : magic.endsWith("ftyp") ? "audio/mp4"
      : signature.slice(0, 4).join() === "26,69,223,163" ? "audio/webm" : "unknown";
    try {
      const audio = await mock.source.decodeAudioData(bytes);
      mock.clips.push({ format, type: init.headers["Content-Type"], duration: audio.duration });
    } catch (error) {
      mock.clips.push({ format, error: String(error) });
    }
    return new Response(JSON.stringify({ text: "clip" }), { status: 200 });
  };
}

function installMedia(engine) {
  const mock = window.voice = {
    tracks: 0, contexts: 0, peak: 0, started: 0, requests: 0, active: 0, concurrent: 0,
    replies: [], violations: [], formats: [], denied: false, loud: false,
  };
  document.addEventListener("securitypolicyviolation", e => mock.violations.push(e.violatedDirective));
  mock.locks = [];
  Object.defineProperty(navigator, "wakeLock", { value: {
    async request(type) {
      const lock = { type, releases: 0 };
      mock.locks.push(lock);
      if (mock.waitLock) await new Promise(resolve => { mock.grantLock = resolve; });
      return { async release() { lock.releases++; } };
    },
  } });
  Object.defineProperty(navigator, "mediaDevices", { value: {
    async getUserMedia(constraints) {
      mock.resumedBeforePermission = !!mock.resumes;
      mock.constraints = constraints;
      mock.slotAtMic = document.querySelector(".persea-quick-shell__pane[data-slot-active]")?.id;
      if (mock.denied) throw new DOMException("denied", "NotAllowedError");
      if (mock.waitPermission) await new Promise(resolve => { mock.grant = resolve; });
      mock.peak = Math.max(mock.peak, ++mock.tracks);
      const track = new EventTarget();
      track.stop = () => { mock.tracks--; };
      mock.track = track;
      return { getTracks: () => [track] };
    },
  } });
  window.AudioContext = class extends EventTarget {
    constructor() {
      super();
      mock.contexts++;
      mock.context = this;
      this.state = mock.initialState || "running";
    }
    get currentTime() { return this.state === "running" && !mock.frozen ? performance.now() / 1000 : 0; }
    change(state) {
      this.state = state;
      this.dispatchEvent(new Event("statechange"));
    }
    async resume() {
      mock.resumes = (mock.resumes || 0) + 1;
      if (mock.hang) return new Promise(() => {});
      if (this.state !== "running") this.change("running");
    }
    createMediaStreamSource() { return { connect() {} }; }
    createAnalyser() {
      return { getFloatTimeDomainData(samples) {
        samples.fill(mock.zero ? 0 : mock.loud || mock.spike ? 0.2 : 0.000316);
        mock.spike = false;
      } };
    }
    async close() { --mock.contexts; }
  };
  window.MediaRecorder = class {
    static isTypeSupported(type) {
      return type.startsWith({ chromium: "audio/webm", firefox: "audio/ogg", webkit: "audio/mp4" }[engine]);
    }
    constructor(stream, options) {
      if (engine === "webkit" && options.audioBitsPerSecond) throw new Error("no bitrate support");
      mock.formats.push(options);
      this.stream = stream;
    }
    start() { this.state = "recording"; mock.started++; }
    async stop() {
      this.state = "inactive";
      if (mock.waitFlush) await new Promise(resolve => { mock.flush = resolve; });
      setTimeout(() => {
        for (const chunk of ["complete ", "clip"]) this.ondataavailable?.({ data: new Blob([chunk]) });
        this.onstop?.();
      }, 5);
    }
  };

  // Normal uploads go over TLS to the fixture. Synthesize HTTP failures
  // here so intentional non-2xx tests do not generate browser console noise.
  const realFetch = window.fetch.bind(window);
  window.fetch = async (url, init) => {
    if (mock.offline && String(url).startsWith("/api/") && url !== "/api/transcriptions") {
      mock.attempted = true;
      throw new TypeError("offline");
    }
    if (mock.refuseClaim && url === "/api/control-takeovers") {
      return new Response(JSON.stringify({ code: "lease_owner_changed" }), { status: 409 });
    }
    if (url === "/api/capabilities") {
      mock.refreshes = (mock.refreshes || 0) + 1;
      mock.cache = init.cache;
      if (mock.refreshFailure) throw new TypeError("offline");
    }
    if (mock.image && String(url).startsWith("/api/notes/assets?") && init.method === "POST") {
      await new Promise(resolve => { mock.image.release = resolve; });
      const name = "a".repeat(32) + ".png";
      return mock.image.failure ? new Response("", { status: 415 })
        : new Response(JSON.stringify({ name, rel_path: "assets/" + name, path: "/notes/assets/" + name }), { status: 201 });
    }
    if (url !== "/api/transcriptions") return realFetch(url, init);
    (mock.policies ??= []).push(new Headers(init.headers).get("X-Persea-Speech-Policy"));
    mock.requests++;
    mock.concurrent = Math.max(mock.concurrent, ++mock.active);
    try {
      const reply = mock.replies.shift();
      if (!reply) return await realFetch(url, init);
      if (reply.hold) {
        mock.signal = init.signal;
        await new Promise(resolve => { mock.release = resolve; });
        mock.release = undefined;
      }
      return new Response(JSON.stringify(reply), {
        status: reply.status || 200,
        headers: { "Content-Type": "application/json", "Retry-After": String(reply.wait ?? 1) },
      });
    } finally { mock.active--; }
  };
}

async function scenario(browser, engine, tlsMaterial, { capability, mode }) {
  const fixture = await startWorkspaceFixture(path.resolve(__dirname, ".."), {
    tls: true, tlsMaterial, sessions: ["alpha", "beta"], speechToText: capability,
  });
  try {
    const context = await browser.newContext({
      ignoreHTTPSErrors: true, baseURL: fixture.origin, viewport: mode === "phone" ? { width: 390, height: 844 } : mode === "quick-solo-touch" ? { width: 1180, height: 1100 } : { width: 1440, height: 900 },
      ...(mode === "phone" ? { screen: { width: 390, height: 844 } } : {}),
      hasTouch: ["more", "fallback", "double", "guard", "details", "queue", "phone-geometry", "touch", "phone",
        "append", "rapid", "pending", "budgets", "quick-solo-touch"].includes(mode),
      reducedMotion: mode === "touch" ? "reduce" : "no-preference",
    });
    try {
      await exercise(context, engine, capability, mode);
    } finally {
      await context.close();
    }
  } finally {
    await fixture.close();
  }
}

async function exercise(context, engine, capability, mode) {
  const page = await context.newPage();
  const issues = [];
  page.on("console", m => issues.push(m.type() + ": " + m.text()));
  page.on("pageerror", e => issues.push(String(e)));
  page.setDefaultTimeout(7500);
  await page.addInitScript(mode === "codecs" ? installSyntheticSource : installMedia, engine);
  if (mode === "more" || mode === "fallback") await page.addInitScript(fallback => {
    if (fallback) delete HTMLElement.prototype.popover;
    localStorage.setItem("persea-terminal.composer.history.v1", JSON.stringify([
      { id: "1", scope: "alpha", text: "“smart”\nsecond", insertedAt: Date.now() },
    ]));
  }, mode === "fallback");
  const api = context.request;
  const snapshot = async () => (await api.get("/__fixture/control")).json();
  const composer = page.locator(".attachment-page__composer");
  const notes = page.locator(".persea-notes-drawer");
  const field = host => host.locator(".attachment-page__composer-textarea, .persea-notes__editor");
  const action = (host, name) => host.locator(".dictation-" + name);
  // Ordinary gestures wait out the swap guard. The delivery regressions
  // below deliberately bypass this helper for the second physical tap.
  await page.addInitScript(() => {
    new MutationObserver(records => {
      for (const { target, oldValue } of records) {
        if ((target.matches(".dictation-normal, .dictation-stop, .dictation-confirm, .dictation-accept, .dictation-again, .dictation-retry, .dictation-cancel-all")
          && (oldValue === null) === target.hidden)
          || (target.matches(".dictation-undo") && oldValue === null && target.hidden)) {
          const slot = target.closest(".dictation-slot");
          if (slot) slot.lastSwap = performance.now();
        }
      }
    }).observe(document, { subtree: true, attributes: true, attributeOldValue: true, attributeFilter: ["hidden"] });
  });
  const ready = async button => {
    await button.waitFor();
    await button.evaluate(async el => {
      const t = el.closest(".dictation-slot")?.lastSwap;
      if (t) await new Promise(resolve => setTimeout(resolve, Math.max(0, t + 365 - performance.now())));
    });
  };
  const click = async (host, name) => {
    const button = action(host, name);
    await ready(button);
    await button.click();
  };
  const controls = async (host, ...expected) => {
    const visible = await action(host, "slot").locator("button:visible").evaluateAll(nodes =>
      nodes.filter(b => b.className.startsWith("dictation-")).map(b => b.classList[0].slice(10)).sort());
    assert.deepEqual(visible, expected.sort());
    const idle = expected.includes("mic");
    assert.equal(await action(host, "normal").isVisible(), idle);
    assert.equal(await action(host, "bar").isVisible(), !idle);
    if (!idle) {
      const bad = await action(host, "bar").evaluate(bar => {
        const bounds = bar.getBoundingClientRect();
        const slot = bar.closest(".dictation-slot");
        const composer = bar.closest(".attachment-page__composer");
        const limit = bounds.right - (composer ? Math.max(44, parseFloat(slot.style.getPropertyValue("--insert-zone")) || 0) : 0);
        const rects = [];
        return Array.from(bar.querySelectorAll("button")).filter(b => b.getClientRects().length).flatMap(b => {
          const box = b.getBoundingClientRect();
          const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
          const overlap = rects.some(r => r.right > box.left && r.left < box.right);
          rects.push(box);
          const min = matchMedia("(pointer: coarse)").matches ? 44 : 40;
          const safe = !overlap && box.width >= min && box.height >= min && box.top >= bounds.top - .5
            && box.bottom <= bounds.bottom + .5 && box.left >= bounds.left - .5 && box.right <= bounds.right + .5
            && (b.closest(".dictation-mode") || box.right <= limit + .5)
            && b.contains(hit) && b.scrollWidth <= b.clientWidth + 1;
          return safe ? [] : [b.className + " " + JSON.stringify({ box, limit, hit: hit?.className })];
        });
      });
      assert.deepEqual(bad, []);
    }
  };
  const focused = async locator => {
    await locator.waitFor();
    assert.ok(await locator.evaluate(el => document.activeElement === el), "focus should be on " + locator);
  };
  const start = async host => {
    await click(host, "mic");
    await action(host, "stop").waitFor();
    assert.equal(await page.evaluate(() => voice.tracks), 1);
  };
  const clean = async () => {
    await page.waitForFunction(() => voice.tracks === 0 && voice.contexts === 0);
  };
  const respond = (...items) => page.evaluate(replies => voice.replies.push(...replies), items);
  const phrase = async () => {
    await page.evaluate(() => { voice.loud = true; });
    await page.waitForTimeout(320);
    await page.evaluate(() => { voice.loud = false; });
  };
  const tap = (x, y) => engine === "firefox" ? page.mouse.click(x, y) : page.touchscreen.tap(x, y);
  const select = (host, start, end = start) => field(host).evaluate((area, range) => {
    area.focus();
    area.setSelectionRange(...range);
  }, [start, end]);
  const expectText = async (host, value) => {
    await page.waitForFunction(([selector, wanted]) => document.querySelector(selector)?.value === wanted,
      [host === composer ? ".attachment-page__composer-textarea" : ".persea-notes__editor", value]);
  };
  const openNotes = async () => {
    await page.locator(".persea-unified-notes").click();
    await page.locator(".persea-notes__new").click();
    await field(notes).waitFor();
  };
  const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  const noDelivery = async () => {
    const attachments = (await snapshot()).attachments;
    assert.deepEqual(attachments.flatMap(a => a.inputs), []);
    assert.deepEqual(attachments.flatMap(a => a.frames.filter(f => /^(INPUT:|RESIZE_REQUEST|PASTE|DELIVERY)/.test(f))), []);
    assert.ok(attachments.every(a => !a.resizes));
  };
  const geometry = async (host, label, multiline = false) => {
    const editor = field(host);
    await editor.focus();
    await controls(host, "mic");
    await page.evaluate(() => document.fonts.ready);
    await settle();
    const before = await editor.inputValue();
    await editor.evaluate(area => {
      const root = area.closest(".attachment-page__composer, .persea-notes");
      const keybar = area.closest(".persea-unified-terminal")?.querySelector(".persea-unified-keybar");
      const keyboard = () => keybar && JSON.stringify([keybar.hidden, keybar.getBoundingClientRect()]);
      const keys = keyboard();
      const base = area.getBoundingClientRect();
      const stats = voice.stats = { maxTopDelta: 0, maxHeightDelta: 0, frames: 0, errors: [] };
      const fail = msg => { if (!stats.errors.includes(msg)) stats.errors.push(msg); };
      const sample = () => {
        stats.frames++;
        const r = area.getBoundingClientRect();
        stats.maxTopDelta = Math.max(stats.maxTopDelta, Math.abs(r.top - base.top));
        stats.maxHeightDelta = Math.max(stats.maxHeightDelta, Math.abs(r.height - base.height));
        if (document.activeElement !== area || !area.isConnected) fail("editor blur");
        if (keyboard() !== keys || window.scrollX || window.scrollY) fail("keybar or document moved");
        const slot = root.querySelector(".dictation-slot");
        if (!slot) fail("missing slot");
        else {
          const bounds = slot.getBoundingClientRect();
          const min = matchMedia("(pointer: coarse)").matches ? 44 : 40;
          if (root.matches(".persea-notes") && bounds.height !== 51) fail("Notes footer " + bounds.height);
          const rects = [];
          for (const b of slot.querySelectorAll("button")) {
            if (!b.getClientRects().length) continue;
            const box = b.getBoundingClientRect();
            const x = box.left + box.width / 2, y = box.top + box.height / 2;
            if (box.width < min || box.height < min || box.left < bounds.left - 0.5 || box.right > bounds.right + 0.5
              || box.top < bounds.top - 0.5 || box.bottom > bounds.bottom + 0.5
              || rects.some(other => Math.abs(other.top - box.top) > 1 || (other.right > box.left && other.left < box.right))
              || (!b.disabled && !b.contains(document.elementFromPoint(x, y)))) fail(b.className + " " + JSON.stringify(box));
            rects.push(box);
            if (b.matches(".dictation-stop")) {
              stats.stopRight = box.right;
              if (root.matches(".persea-notes") && Math.abs(stats.mic - x) > 1) fail("Mic not under Stop");
            }
            if (b.matches(".dictation-mic")) stats.mic = x;
            if (b.matches(".attachment-page__composer-send")) stats.insertLeft = box.left;
          }
          if (!rects.length) fail("empty slot");
        }
        voice.frame = requestAnimationFrame(sample);
      };
      voice.waitFlush = voice.waitPermission = true;
      voice.grant = voice.flush = null;
      sample();
    });
    const text = multiline ? "it’s a long phrase\n".repeat(16).trim() : "short";
    await respond({ text, hold: true });
    const press = async name => {
      const button = action(host, name);
      await ready(button);
      if (engine !== "firefox" && await page.evaluate(() => matchMedia("(pointer: coarse)").matches)) await button.tap();
      else await button.click();
      await settle();
    };
    await press("mic");
    await page.waitForFunction(() => !!voice.grant);
    await controls(host, "cancel");
    assert.match(await action(host, "status").textContent(), /Waiting/);
    await page.evaluate(() => { voice.waitPermission = false; voice.grant(); });
    await action(host, "stop").waitFor();
    await settle();
    const width = await action(host, "bar").evaluate(el => el.clientWidth);
    const recording = ["cancel", ...(width >= 320 ? ["single"] : []), "live", "stop"];
    await controls(host, ...recording);
    assert.equal(await action(host, "cancel").locator("span").isVisible(), width >= 240);
    await press("live");
    await controls(host, ...recording);
    if (!multiline) {
      await press(await action(host, "single").isVisible() ? "single" : "live");
      assert.equal(await action(host, "live").getAttribute("aria-pressed"), "false");
      await press("stop");
    } else {
      await page.evaluate(() => { voice.loud = true; });
      await page.waitForTimeout(300);
      await page.evaluate(() => { voice.loud = false; });
    }
    await page.waitForFunction(() => !!voice.flush);
    await controls(host, ...multiline ? recording : ["cancel"]);
    if (multiline) {
      assert.equal(await action(host, "status").textContent(), "Recording");
      assert.ok(await action(host, "processing").isVisible());
    } else assert.match(await action(host, "status").textContent(), /Finishing/);
    await page.evaluate(() => { voice.waitFlush = voice.loud = false; voice.flush(); });
    await page.waitForFunction(() => !!voice.release);
    await settle();
    await controls(host, ...multiline ? recording : ["cancel"]);
    if (multiline) {
      assert.equal(await action(host, "status").textContent(), "Recording");
      assert.ok(await action(host, "processing").isVisible());
    } else assert.match(await action(host, "status").textContent(), /Transcribing/);
    await page.evaluate(() => voice.release());
    if (multiline) {
      await expectText(host, text);
      assert.ok(await editor.evaluate(el => el.scrollHeight > el.clientHeight));
      await settle();
      await press("stop");
    }
    await action(host, "undo").waitFor();
    await settle();
    assert.ok((await editor.inputValue()).includes(text));
    await controls(host, "mic", "undo");
    assert.equal(await action(host, "status").textContent(), "Dictation added. Undo available.");
    if (multiline) {
      await respond({ text: "more\nlines" });
      await press("mic");
      await press(await action(host, "single").isVisible() ? "single" : "live");
      await press("stop");
      await action(host, "undo").waitFor();
      assert.match(await editor.inputValue(), /more\nlines/);
    }
    if (host === notes) {
      const status = host.locator(".persea-notes__status");
      await status.filter({ hasText: /Saved/ }).waitFor();
      assert.ok(await status.evaluate(el => el.clientWidth >= el.scrollWidth), "save status clipped");
    }
    await press("undo");
    await controls(host, "mic");
    assert.equal(await editor.inputValue(), multiline ? text : before);
    const stats = await page.evaluate(() => { cancelAnimationFrame(voice.frame); return voice.stats; });
    console.log(engine, label, JSON.stringify(stats));
    assert.ok(stats.maxTopDelta <= 1 && stats.maxHeightDelta <= 1, label + " editor shift");
    if (multiline) assert.equal(stats.maxTopDelta + stats.maxHeightDelta, 0);
    assert.deepEqual(stats.errors, []);
    if (host !== notes) assert.ok(stats.stopRight <= stats.insertLeft, "Stop overlaps Insert");
    await noDelivery();
    return stats;
  };
  const late = async (host, leave) => {
    const before = await field(host).inputValue();
    await respond({ text: "LATE RESULT", hold: true });
    await start(host);
    await click(host, "stop");
    await page.waitForFunction(() => !!voice.release);
    await leave();
    await clean();
    assert.ok(await page.evaluate(() => { voice.release(); return voice.signal.aborted; }), "request must abort");
    await page.waitForFunction(() => voice.active === 0);
    assert.ok(!(await field(host).inputValue()).includes("LATE RESULT"), before);
  };
  const cancelOn = async (host, leave, restore) => {
    await start(host);
    await leave();
    await clean();
    await restore();
    await late(host, leave);
    await restore();
  };
  const disconnect = (closeLive, extra) => api.post("/__fixture/control", {
    data: { session: "alpha", closeLive, ...extra },
  });
  const stopReachable = host => action(host, "stop").evaluate(button => {
    const r = button.getBoundingClientRect();
    return button.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
  });
  const offline = async host => {
    await click(host, "live");
    await page.evaluate(() => { voice.offline = true; });
    await disconnect("browser_liveness");
    await page.waitForFunction(() => voice.attempted);
    assert.ok(await stopReachable(host), "brief reconnect keeps Stop accessible");
    assert.equal(await page.evaluate(() => voice.tracks), 1);
    const failure = host === composer
      ? page.locator(".persea-unified-notice__code").filter({ hasText: "reconnect_offline" })
      : page.locator('.ws-cell[data-ws-session="alpha"][data-ws-state="failed"][data-ws-surface="state"]');
    await failure.waitFor({ timeout: 22000 });
    assert.deepEqual(await page.evaluate(() => [voice.tracks, voice.contexts, voice.locks.at(-1).releases]), [0, 0, 1]);
    await noDelivery();
  };
  try {
    await api.post("/__fixture/control", { data: { noteRealms: ["local"], imageStaging: true, canCreateEphemeral: mode === "phone",
      ...(mode === "mobile" ? {
        session: "alpha", panePath: "/srv/repo", fileBrowserRealms: ["local"],
        fileBrowserData: { local: { roots: [{ label: "repo", path: "/srv/repo" }], entries: {
          "/srv/repo": {
            stat: { root_label: "repo", root_path: "/srv/repo", path: "/srv/repo", rel_path: "", name: "repo", kind: "dir", size: 0, mod_time: new Date().toISOString() },
            list: { root_label: "repo", root_path: "/srv/repo", path: "/srv/repo", parent_path: "", truncated: false, entries: [] },
          },
        } } },
      } : {}) } });
    if (mode === "quick-split" || mode === "quick-solo-touch") {
      await api.post("/__fixture/control", { data: { canCreateEphemeral: true, workspace: { name: "Dictate", tree: {
        kind: "leaf", session: { realm: "local", server: "private", name: "alpha" }, on_missing: "offer",
      } } } });
      await page.goto("/workspace?engine=unified-dev#name=Dictate");
      await page.locator(".ws-landing__open").click();
      await page.locator('.ws-cell[data-ws-state="live"] .xterm-rows').waitFor();
      await page.locator(".ws-workspace-quick-shell").click();
      const quick = page.locator(".persea-quick-shell");
      await quick.locator(".xterm-rows").waitFor();
      await quick.locator(".persea-quick-shell__btn--new").click();
      await page.waitForFunction(() => document.querySelectorAll(".persea-quick-shell .xterm-rows").length === 2);
      await quick.locator(".persea-quick-shell__btn--split").click();
      // By identity, because Swap changes which slot a shell is in.
      const pane = async slot => page.locator("#" + await quick.locator(`.persea-quick-shell__pane[data-slot="${slot}"]`).getAttribute("id"));
      const first = await pane(0);
      const second = await pane(1);
      const labelOf = async host => quick.locator(`.persea-quick-shell__slot-bar[data-slot="${await host.getAttribute("data-slot")}"] .persea-quick-shell__pane-label`);
      const active = async (host, label) => assert.ok(await host.evaluate(el => el.hasAttribute("data-slot-active")), label);
      // A tablet with a keyboard: one shell alone and back leave the keys with
      // the dictation, so that Escape neither minimizes the drawer nor ends it unseen.
      if (mode === "quick-solo-touch") {
        assert.ok(await page.evaluate(() => matchMedia("(pointer: coarse)").matches), "a touch screen");
        const split = quick.locator(".persea-quick-shell__btn--split");
        await (await labelOf(second)).click();
        await quick.locator('.persea-quick-shell__pane-menu [role="menuitem"]').filter({ hasText: "Move up" }).click();
        await second.getByRole("button", { name: "Open composer" }).first().click();
        const inComposer = label => second.locator(".attachment-page__composer").evaluate(dock => dock.contains(document.activeElement))
          .then(inside => assert.ok(inside, label + ": the focus is in the Composer"));
        for (const [state, reply] of [["stop"], ["accept", { text: "reviewed line" }], ["retry", { status: 400, code: "audio_upload_incomplete" }]]) {
          for (const back of [false, true]) {
            if (reply) await respond(reply);
            await start(second);
            if (state === "accept") await field(second).fill("edited while recording");
            if (reply) await click(second, "stop");
            await action(second, state).waitFor();
            await page.evaluate(() => document.activeElement.blur());
            const label = `${state}, ${back ? "all shells again" : "alone"}`;
            await (await labelOf(second)).click();
            await quick.locator('.persea-quick-shell__pane-menu [role="menuitem"]').filter({ hasText: "Only this shell" }).click();
            assert.ok(await first.isHidden(), label);
            if (back) {
              await split.click();
              await first.waitFor();
            }
            await inComposer(label);
            await page.keyboard.press("Escape");
            await settle();
            assert.ok(await quick.locator(".persea-quick-shell__header").isVisible(), label + ": the drawer stays open");
            if (reply) {
              assert.ok(await action(second, state).isVisible(), label + ": it stays");
              await click(second, "discard");
              await field(second).fill("");
            } else await clean();
            await noDelivery();
            if (!back) await split.click();
            await first.waitFor();
          }
        }
        return;
      }
      const released = async label => {
        await clean();
        assert.ok(await page.evaluate(() => voice.locks.length > 0 && voice.locks.every(lock => lock.releases === 1)), label + ": the wake lock is released");
      };
      const arrange = async (host, choice) => {
        await (await labelOf(host)).click();
        await quick.locator('.persea-quick-shell__pane-menu [role="menuitem"]').filter({ hasText: choice }).click();
      };
      for (const host of [first, second]) await host.getByRole("button", { name: "Open composer" }).first().click();
      for (const host of [first, second]) assert.ok(await field(host).isVisible(), "both Composers are open");

      // Nothing moves in the slot that records, nor in the one beside it.
      for (const [host, other, label] of [[first, second, "Quick Shell split first"], [second, first, "Quick Shell split second"]]) {
        await field(other).evaluate(area => {
          const base = area.getBoundingClientRect();
          const moved = window.siblingMoved = { max: 0 };
          const sample = () => {
            const now = area.getBoundingClientRect();
            moved.max = Math.max(moved.max, ...["left", "top", "width", "height"].map(side => Math.abs(now[side] - base[side])));
            moved.frame = requestAnimationFrame(sample);
          };
          sample();
        });
        const stats = await geometry(host, label);
        assert.deepEqual([stats.maxTopDelta, stats.maxHeightDelta], [0, 0], label);
        assert.equal(await page.evaluate(() => { cancelAnimationFrame(siblingMoved.frame); return siblingMoved.max; }), 0, label + ": the slot beside it");
      }

      // Focus in the other slot ends the capture there and then, and stays.
      for (const [host, other] of [[first, second], [second, first]]) {
        await start(host);
        await active(host, "Mic makes its slot the active one");
        assert.equal(await page.evaluate(() => voice.slotAtMic), await host.getAttribute("id"), "before the microphone opens");
        await field(other).click();
        await released("sibling Composer");
        assert.ok(await action(host, "stop").isHidden());
        await focused(field(other));
        await active(other, "the focused slot is the active one");
        await late(host, () => field(other).click());
        await focused(field(other));
        await start(host);
        await other.locator(".xterm-screen").click();
        await released("sibling terminal");
      }

      // Mic beside a running capture takes over: one microphone at a time, and
      // no Composer is focused on the way.
      await page.evaluate(() => {
        voice.peak = voice.focusedEditors = 0;
        document.addEventListener("focusin", event => {
          if (event.target.matches(".attachment-page__composer-textarea")) voice.focusedEditors++;
        });
      });
      await start(first);
      await start(second);
      assert.ok(await action(first, "stop").isHidden());
      await active(second, "the later Mic");
      assert.deepEqual(await page.evaluate(() => [voice.peak, voice.focusedEditors]), [1, 0]);
      // Order and view changes leave the shell that records alone.
      await arrange(first, "Swap");
      assert.equal(await page.evaluate(() => voice.tracks), 1, "Swap");
      await quick.locator(".persea-quick-shell__btn--split").click();
      assert.ok(await first.isHidden());
      assert.equal(await page.evaluate(() => voice.tracks), 1, "one shell");
      assert.ok(await stopReachable(second));
      await click(second, "cancel");
      await released("Cancel");
      await quick.locator(".persea-quick-shell__btn--split").click();
      await first.waitFor();

      // Escape and Ctrl+Enter reach neither shell, also right after the other
      // terminal had the focus, and Escape leaves the drawer open.
      for (const [host, other] of [[first, second], [second, first]]) {
        await field(other).fill("do not deliver");
        await other.locator(".xterm-screen").click();
        for (const keys of [["Control+Enter", "Escape"], ["Escape"]]) {
          await start(host);
          for (const key of keys) await page.keyboard.press(key);
          await settle();
          await released(keys.join(", "));
          assert.ok(await action(host, "stop").isHidden());
          assert.ok(await quick.locator(".persea-quick-shell__header").isVisible(), "the drawer stays open");
          await noDelivery();
        }
        assert.equal(await field(other).inputValue(), "do not deliver");
        await field(other).fill("");
      }

      // The same right after the split ends around the recording.
      for (const host of [first, second]) {
        for (const keys of [["Escape"], ["Control+Enter", "Escape"]]) {
          await start(host);
          await quick.locator(".persea-quick-shell__btn--split").click();
          await page.keyboard.press(keys[0]);
          assert.equal(await page.evaluate(() => voice.tracks), keys.length - 1, `${keys[0]} after unsplitting`);
          assert.ok(await host.locator(".attachment-page__composer").evaluate(dock => dock.contains(document.activeElement)), "the focus stays in the Composer");
          if (keys[1]) await page.keyboard.press(keys[1]);
          await released(`unsplit, ${keys.join(", ")}`);
          assert.ok(await quick.locator(".persea-quick-shell__header").isVisible(), "the drawer stays open");
          await noDelivery();
          await quick.locator(".persea-quick-shell__btn--split").click();
          await page.waitForFunction(() => [...document.querySelectorAll(".persea-quick-shell__pane")].filter(el => el.getClientRects().length > 0).length === 2);
        }
      }

      // Pending review and upload failure survive unsplitting and an immediate
      // Escape because focus moves to a visible dictation action, not hidden Cancel.
      await respond({ text: "reviewed line" });
      await start(first);
      await field(first).fill("edited while recording");
      await click(first, "stop");
      await action(first, "accept").waitFor();
      await quick.locator(".persea-quick-shell__btn--split").click();
      assert.ok(await second.isHidden());
      assert.ok(await first.locator(".attachment-page__composer").evaluate(dock => dock.contains(document.activeElement)), "review focus stays in Composer");
      await page.keyboard.press("Escape");
      await settle();
      assert.ok(await action(first, "accept").isVisible(), "Escape after unsplit preserves pending review");
      assert.ok(await quick.locator(".persea-quick-shell__header").isVisible(), "drawer stays open on Escape in review");
      await noDelivery();
      await click(first, "discard");
      await field(first).fill("");
      await quick.locator(".persea-quick-shell__btn--split").click();
      await page.waitForFunction(() => [...document.querySelectorAll(".persea-quick-shell__pane")].filter(el => el.getClientRects().length > 0).length === 2);

      await respond({ status: 400, code: "audio_upload_incomplete" });
      await start(first);
      await click(first, "stop");
      await action(first, "retry").waitFor();
      await quick.locator(".persea-quick-shell__btn--split").click();
      assert.ok(await second.isHidden());
      assert.ok(await first.locator(".attachment-page__composer").evaluate(dock => dock.contains(document.activeElement)), "failure focus stays in Composer");
      await page.keyboard.press("Escape");
      await settle();
      assert.ok(await action(first, "retry").isVisible(), "Escape after unsplit preserves retry failure");
      assert.ok(await quick.locator(".persea-quick-shell__header").isVisible(), "drawer stays open on Escape in failure");
      await noDelivery();
      await click(first, "discard");
      await quick.locator(".persea-quick-shell__btn--split").click();
      await page.waitForFunction(() => [...document.querySelectorAll(".persea-quick-shell__pane")].filter(el => el.getClientRects().length > 0).length === 2);

      // Panes move around a recording. It goes on in the same Composer, which
      // keeps the focus and its place in the pane on every frame.
      await page.setViewportSize({ width: 1440, height: 1100 }); // Room for one above the other.
      const middle = async locator => { const box = await locator.boundingBox(); return [box.x + box.width / 2, box.y + box.height / 2]; };
      const drag = async (source, onto, rx, ry) => {
        await page.mouse.move(...await middle(source));
        await page.mouse.down();
        const box = await onto.boundingBox();
        await page.mouse.move(box.x + box.width * rx, box.y + box.height * ry, { steps: 6 });
        assert.ok(await quick.locator(".persea-quick-shell__drop").isVisible(), "a zone is offered");
        await page.mouse.up();
      };
      const places = () => Promise.all([first, second].map(async host => Object.values(await host.boundingBox()).map(Math.round).join()));
      for (const [host, other] of [[first, second], [second, first]]) {
        for (const [name, move] of [
          ["its label, edge", async () => {
            const above = (await host.boundingBox()).y < (await other.boundingBox()).y;
            await drag(await labelOf(host), other, 0.5, above ? 0.94 : 0.2);
          }],
          ["the other label, edge", async () => {
            const above = (await other.boundingBox()).y < (await host.boundingBox()).y;
            await drag(await labelOf(other), host, 0.5, above ? 0.94 : 0.2);
          }],
          ["its tab, edge", async () => {
            const above = (await host.boundingBox()).y < (await other.boundingBox()).y;
            await drag(quick.locator(`[role="tab"][aria-controls="${await host.getAttribute("id")}"]`), other, 0.5, above ? 0.94 : 0.2);
          }],
          ["its menu", () => arrange(host, "Swap")],
          ["the other menu", () => arrange(other, /^Move (up|down)/)],
        ]) {
          await start(host);
          await field(host).focus();
          const before = await places();
          const recordings = await page.evaluate(() => voice.started);
          await field(host).evaluate(area => {
            const pane = area.closest(".persea-quick-shell__pane");
            const place = () => {
              const [inner, outer] = [area.getBoundingClientRect(), pane.getBoundingClientRect()];
              // A wide pane centres its Composer.
              return [(inner.left - outer.left) - (outer.right - inner.right), outer.bottom - inner.bottom, inner.height];
            };
            const base = place();
            const moved = window.paneMoved = { max: 0, blurs: 0 };
            area.addEventListener("blur", () => { moved.blurs += 1; }, { once: true });
            const sample = () => {
              moved.max = Math.max(moved.max, ...place().map((value, side) => Math.abs(value - base[side])));
              moved.frame = requestAnimationFrame(sample);
            };
            sample();
          });
          await move();
          await settle();
          assert.notDeepEqual(await places(), before, name + ": the panes moved");
          const now = await page.evaluate(() => { cancelAnimationFrame(paneMoved.frame); return [voice.tracks, voice.started, paneMoved.max]; });
          assert.deepEqual(now.slice(0, 2), [1, recordings], name + ": the recording goes on");
          assert.ok(now[2] <= 0.05, `${name}: expected 0 px shift, got ${now[2]}`);
          if (!name.includes("tab")) assert.equal(await page.evaluate(() => paneMoved.blurs), 0, name + ": the focus stays");
          await active(host, name + ": the recording shell is active");
          assert.ok(await stopReachable(host), name);
          await click(host, "cancel");
          await released(name);
        }
      }

      // One shell alone, in a layout of the operator's own: the recording, a
      // review and a failure stay, and Escape and Ctrl+Enter reach nothing else.
      const alone = async host => {
        await arrange(host, "Only this shell");
        assert.ok(await (host === first ? second : first).isHidden(), "alone");
        assert.ok(await host.locator(".attachment-page__composer").evaluate(dock => dock.contains(document.activeElement)), "alone: the focus stays in the Composer");
      };
      const all = async () => {
        await quick.locator(".persea-quick-shell__btn--split").click();
        for (const host of [first, second]) await host.waitFor();
      };
      for (const host of [first, second]) {
        await start(host);
        await alone(host);
        assert.equal(await page.evaluate(() => voice.tracks), 1, "alone: the recording goes on");
        assert.ok(await stopReachable(host));
        await all();
        assert.equal(await page.evaluate(() => voice.tracks), 1, "all again: the recording goes on");
        await alone(host);
        await page.keyboard.press("Control+Enter");
        assert.equal(await page.evaluate(() => voice.tracks), 1, "Ctrl+Enter sends nothing and stops nothing");
        await page.keyboard.press("Escape");
        await released("alone, Escape");
        assert.ok(await quick.locator(".persea-quick-shell__header").isVisible(), "the drawer stays open");
        await noDelivery();
        await all();
        for (const [reply, state] of [[{ text: "reviewed line" }, "accept"], [{ status: 400, code: "audio_upload_incomplete" }, "retry"]]) {
          await respond(reply);
          await start(host);
          if (state === "accept") await field(host).fill("edited while recording");
          await click(host, "stop");
          await action(host, state).waitFor();
          await arrange(host, "Swap");
          await alone(host);
          for (const key of ["Escape", "Control+Enter"]) await page.keyboard.press(key);
          await settle();
          assert.ok(await action(host, state).isVisible(), `alone: ${state} stays`);
          assert.ok(await quick.locator(".persea-quick-shell__header").isVisible(), "the drawer stays open");
          await noDelivery();
          await all();
          assert.ok(await action(host, state).isVisible(), `all again: ${state} stays`);
          await click(host, "discard");
          await field(host).fill("");
        }
      }

      // A shell dropped from the tabs becomes the active one, which ends the
      // recording beside it.
      await arrange(second, "Merge into single view");
      for (const [rx, ry] of [[0.5, 0.2], [0.5, 0.5]]) {
        await start(first);
        await drag(quick.locator(`[role="tab"][aria-controls="${await second.getAttribute("id")}"]`), first, rx, ry);
        assert.equal(await quick.locator('.persea-quick-shell__tab-item[data-active="true"] > .persea-quick-shell__tab').getAttribute("aria-controls"), await second.getAttribute("id"), "the dropped shell is active");
        assert.equal(await first.isVisible(), ry < 0.5, "the center shows the dropped shell in its place");
        await released("a hidden tab dropped");
        assert.ok(await action(first, "stop").isHidden());
        await noDelivery();
        if (ry < 0.5) await arrange(second, "Merge into single view");
      }
      await quick.locator(`[role="tab"][aria-controls="${await first.getAttribute("id")}"]`).click();

      await start(first);
      await quick.locator(".persea-quick-shell__btn--minimize").click();
      await released("Minimize");
      await noDelivery();
      return;
    }
    if (mode === "workspace" || mode === "workspace-offline") {
      const tree = { kind: "split", direction: "row", weights: [19, 81],
        children: ["alpha", "beta"].map(name => ({
          kind: "leaf", session: { realm: "local", server: "private", name }, on_missing: "offer",
        })) };
      const equalTree = { ...tree, weights: [50, 50] };
      await api.post("/__fixture/control", { data: { workspace: { name: "Dictate", tree }, canCreateEphemeral: true } });
      await api.post("/__fixture/control", { data: { workspace: { name: "Other", tree } } });
      await api.post("/__fixture/control", { data: { workspace: { name: "Equal", tree: equalTree } } });
      await page.goto("/workspace?engine=unified-dev#name=Dictate");
      await page.locator(".ws-landing__open").click();
      await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2);
      const alpha = page.locator('.ws-cell[data-ws-session="alpha"]');
      const beta = page.locator('.ws-cell[data-ws-session="beta"]');
      const open = async root => {
        await root.getByRole("button", { name: "Open composer" }).first().click();
        await start(root);
      };
      await alpha.getByRole("button", { name: "Open composer" }).first().click();
      await start(alpha);
      if (mode === "workspace-offline") {
        const reclaim = page.waitForRequest("**/api/control-takeovers");
        await disconnect("browser_liveness", { retainLease: true, holdTakeoverMs: 1000 });
        await reclaim;
        assert.ok(await stopReachable(alpha), "Stop accessible while reclaiming the previous lease");
        await page.locator('.ws-cell[data-ws-session="alpha"][data-ws-state="live"]').waitFor();
        await offline(alpha);
        return;
      }
      await page.locator(".ws-workspace-notes").click();
      await notes.waitFor();
      await settle();
      const assertReachable = async (pane, names) => {
        for (const name of names) {
          assert.ok(await action(pane, name).evaluate(el => {
            const r = el.getBoundingClientRect();
            return r.width >= 40 && r.height >= 40 && [r.left + 1, r.right - 1].every(x =>
              el.contains(document.elementFromPoint(x, r.top + r.height / 2)));
          }), name + " remains accessible in the uncovered split pane");
        }
      };
      await assertReachable(alpha, ["cancel", "stop", "live"]);
      // Flipping a desktop drawer onto a narrow split pane leaves no room
      // for recording controls, so dictation must cancel instead of stranding
      // an active microphone behind the drawer.
      await notes.locator(".persea-notes__flip").click();
      await settle();
      await clean();
      await action(alpha, "mic").waitFor();
      await notes.locator(".persea-notes__close").click();
      const dashboard = page.locator("a.ws-workspace-dashboard");
      await cancelOn(alpha, () => dashboard.click(), () => dashboard.click());
      const originalId = (await snapshot()).attachments.find(a => a.session === "alpha").id;
      const switchTo = async name => {
        await page.locator(".ws-workspace-switcher__trigger").click();
        await page.locator(`.ws-workspace-switcher__item[data-ws-workspace="${name}"]`).click();
        await page.waitForFunction(n => document.querySelector(".ws-workspace-title")?.textContent === n, name);
        assert.equal((await snapshot()).attachments.find(a => a.live && a.session === "alpha").id, originalId);
      };
      await cancelOn(alpha, () => switchTo("Other"), () => switchTo("Dictate"));
      await open(beta);
      // A wider split pane (81%) still fits beside the flipped 45% drawer.
      await page.locator(".ws-workspace-notes").click();
      await notes.waitFor();
      await settle();
      await assertReachable(beta, ["cancel", "stop", "live"]);
      await notes.locator(".persea-notes__flip").click();
      await settle();
      await assertReachable(beta, ["cancel", "stop", "live"]);
      await notes.locator(".persea-notes__close").click();
      // Hiding the previous keyboard-focused toolbar must not refocus its
      // textarea, which would immediately designate the old pane again.
      await action(beta, "stop").focus();
      await page.evaluate(() => {
        voice.focusedEditors = 0;
        document.addEventListener("focusin", event => {
          if (event.target.matches(".attachment-page__composer-textarea")) voice.focusedEditors++;
        });
      });
      await start(alpha);
      assert.equal(await alpha.getAttribute("data-ws-designated"), "true");
      assert.ok(!await field(alpha).evaluate(el => el === document.activeElement));
      assert.ok(await action(beta, "stop").isHidden());
      await start(beta);
      assert.ok(await action(alpha, "stop").isHidden());
      assert.equal(await beta.getAttribute("data-ws-designated"), "true");
      assert.ok(!await field(beta).evaluate(el => el === document.activeElement));
      assert.equal(await page.evaluate(() => voice.focusedEditors), 0);
      await click(beta, "cancel");
      await field(beta).fill("do not deliver");
      await start(alpha);
      await page.keyboard.press("Control+Enter");
      await page.keyboard.press("Escape");
      await settle();
      await noDelivery();
      assert.equal(await field(beta).inputValue(), "do not deliver");
      assert.ok(await action(alpha, "stop").isHidden());
      await beta.locator(".xterm-screen").click();
      await start(alpha);
      await page.keyboard.press("Escape");
      await settle();
      await noDelivery();
      assert.ok(await action(alpha, "stop").isHidden());
      // Same-pane terminal focus must also hand off on Mic activation so
      // Escape and Ctrl+Enter cannot leak into the designated pane's terminal.
      await alpha.locator(".xterm-screen").click();
      await start(alpha);
      await page.keyboard.press("Control+Enter");
      await page.keyboard.press("Escape");
      await settle();
      await noDelivery();
      assert.ok(await action(alpha, "stop").isHidden());
      const width = await action(alpha, "slot").evaluate(el => el.clientWidth);
      assert.ok(width >= 200 && width < 320, "narrow pane " + width);
      await geometry(alpha, "Workspace narrow");
      await page.setViewportSize({ width: 1024, height: 900 });
      await settle();
      const small = await action(alpha, "slot").evaluate(el => el.clientWidth);
      assert.ok(small < 176, "compact pane " + small);
      await geometry(alpha, "Workspace compact");
      // Narrow-split physical double-tap (>350ms apart) on Add to draft must
      // never overlap Insert on the right delivery edge.
      await field(alpha).fill("narrow ");
      await respond({ text: "split", hold: true });
      await start(alpha);
      await click(alpha, "stop");
      await page.waitForFunction(() => !!voice.release);
      await field(alpha).fill("edited A");
      await page.evaluate(() => voice.release());
      await action(alpha, "accept").waitFor();
      const narrowAccept = await action(alpha, "accept").boundingBox();
      await click(alpha, "accept");
      await action(alpha, "mic").waitFor();
      const narrowSend = await alpha.locator(".attachment-page__composer-send").boundingBox();
      assert.ok(narrowAccept && narrowSend && narrowAccept.x + narrowAccept.width <= narrowSend.x,
        `narrow Add to draft (${JSON.stringify(narrowAccept)}) overlaps Insert (${JSON.stringify(narrowSend)})`);
      await page.waitForTimeout(380);
      await page.mouse.click(narrowAccept.x + narrowAccept.width / 2, narrowAccept.y + narrowAccept.height / 2);
      await settle();
      await noDelivery();
      await page.setViewportSize({ width: 1440, height: 900 });
      await start(beta);
      await beta.locator(".persea-unified-tag").click();
      await beta.locator(".persea-unified-identity__sleep-btn").click();
      await clean();
      await alpha.locator(".xterm-screen").click();
      await start(alpha);
      await page.locator(".ws-workspace-quick-shell").click();
      const quick = page.locator(".persea-quick-shell");
      await quick.locator(".xterm-rows").waitFor();
      await open(quick);
      await click(quick, "cancel");
      await geometry(quick, "Quick Shell");
      await start(quick);
      assert.equal(await page.evaluate(() => voice.peak), 1);
      await page.locator(".ws-workspace-quick-shell").click();
      await clean();
      // 50/50 split at 1440x900: flipping a 45% drawer onto either recording
      // pane leaves only ~72px, so active capture must cancel cleanly.
      await switchTo("Equal");
      await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2);
      await start(alpha);
      await page.locator(".ws-workspace-notes").click();
      await notes.waitFor();
      await settle();
      await assertReachable(alpha, ["cancel", "stop", "live"]);
      await notes.locator(".persea-notes__flip").click();
      await settle();
      await clean();
      await action(alpha, "mic").waitFor();
      await start(beta);
      await assertReachable(beta, ["cancel", "stop", "live"]);
      await notes.locator(".persea-notes__flip").click();
      await settle();
      await clean();
      await action(beta, "mic").waitFor();
      // Animated flip with a held transcription right at the 156px boundary
      // (1550px viewport, 50/50 split = 775px pane, 40% drawer = 620px -> 155px
      // exposed) must abort the pending request despite the 12px entrance slide.
      await page.setViewportSize({ width: 1550, height: 850 });
      await settle();
      const notesResize = notes.locator(".persea-docked-drawer__resize");
      await notesResize.press("ArrowRight"); // 45% -> 40% on right side
      await settle();
      await field(alpha).fill("keep old text");
      await respond({ text: "late result", hold: true });
      await start(alpha);
      await click(alpha, "stop");
      await page.waitForFunction(() => !!voice.release);
      await notes.locator(".persea-notes__flip").click();
      await notes.locator(".persea-notes__close").click();
      await clean();
      assert.ok(await page.evaluate(() => { voice.release(); return voice.signal.aborted; }),
        "animated drawer flip onto boundary pane must abort pending transcription");
      await page.waitForFunction(() => voice.active === 0);
      assert.equal(await field(alpha).inputValue(), "keep old text");
      // Any non-live Workspace surface (e.g. Closed during uncertain width refit)
      // covers Stop and Cancel, so dictation must cancel and release wake lock.
      await start(alpha);
      await click(alpha, "live");
      const lockIndex = await page.evaluate(() => voice.locks.length - 1);
      await alpha.evaluate(el => { el.dataset.wsSurface = "state"; });
      await clean();
      assert.equal(await page.evaluate(i => voice.locks[i].releases, lockIndex), 1);
      await alpha.evaluate(el => { el.dataset.wsSurface = "live"; });
      assert.deepEqual((await snapshot()).attachments.flatMap(a => a.inputs), []);
      return;
    }
    const first = (await (await api.get("/api/inventory")).json()).realms[0].servers[0].sessions[0];
    const draft = (await snapshot()).sessions[0].draftScope;
    const hash = new URLSearchParams({ handle: first.handles.control, mode: "control", name: "alpha",
      history: "1000", draft_scope: draft, image_realm: "local", engine: "unified-dev" });
    const response = await page.goto("/terminal?engine=unified-dev#" + hash);
    assert.equal(response.headers()["permissions-policy"], capability ? "microphone=(self)" : "microphone=()");
    await page.waitForFunction(() => document.querySelector(".xterm-rows")?.textContent.includes("fixture"));
    await page.getByRole("button", { name: "Open composer" }).first().click();
    await field(composer).waitFor();
    if (!capability) {
      await openNotes();
      assert.equal(await page.locator(".dictation-mic").count(), 0);
      return;
    }
    await action(composer, "mic").waitFor();
    if (mode === "drawers") {
      await page.setViewportSize({ width: 1280, height: 800 });
      await start(composer);
      await openNotes();
      const handle = notes.locator(".persea-docked-drawer__resize");
      for (const wide of [false, true]) {
        if (wide) {
          const direction = await notes.getAttribute("data-side") === "left" ? "ArrowRight" : "ArrowLeft";
          for (let i = 0; i < 8; ++i) await handle.press(direction);
          assert.ok((await notes.boundingBox()).width >= 1087);
        }
        for (let i = 0; i < 2; ++i) {
          await notes.locator(".persea-notes__flip").click();
          for (const width of [1280, 1024, 800, 720]) {
            await page.setViewportSize({ width, height: 800 });
            await settle();
            for (const button of ["cancel", "stop", "live"]) {
              const { reachable, rect, dock } = await action(composer, button).evaluate(el => {
                const r = el.getBoundingClientRect();
                const reachable = r.width >= 40 && r.height >= 40 && [r.left + 1, r.right - 1].every(x =>
                  el.contains(document.elementFromPoint(x, r.top + r.height / 2)));
                return { reachable, rect: r.toJSON(), dock: el.closest(".persea-unified-composer-dock").getBoundingClientRect().toJSON() };
              });
              assert.ok(reachable, [button, await notes.getAttribute("data-side"), wide, width, JSON.stringify({ rect, dock })].join(" "));
            }
          }
          await page.setViewportSize({ width: 1280, height: 800 });
        }
      }
      await respond({ text: "" });
      await click(composer, "stop");
      const pill = action(composer, "pill");
      await pill.waitFor();
      for (let i = 0; i < 2; ++i) {
        await notes.locator(".persea-notes__flip").click();
        await settle();
        const [p, d] = await Promise.all([pill.boundingBox(), notes.boundingBox()]);
        assert.ok(p.x >= 0 && p.x + p.width <= 1280 && (p.x >= d.x + d.width || p.x + p.width <= d.x));
      }
      await noDelivery();
      return;
    }
    if (mode === "timers") {
      // Install after navigation so the page can read its navigation entry.
      await page.clock.install();
      const pill = action(composer, "pill");
      await respond({ text: "" });
      await start(composer);
      await page.clock.fastForward(268000);
      assert.equal(await action(composer, "time").getAttribute("data-warning"), null);
      await page.clock.fastForward(2500);
      assert.ok(await action(composer, "time").evaluate(t => t.hasAttribute("data-warning")));
      await page.clock.fastForward(30000);
      await action(composer, "mic").waitFor();
      assert.match(await pill.innerText(), /Recording stopped at the time limit/);
      await page.clock.fastForward(10000);
      assert.ok(await action(composer, "dismiss").isVisible());
      await start(composer);
      assert.ok(await pill.isHidden());
      await click(composer, "live");
      await page.clock.fastForward(31000);
      await pill.waitFor();
      assert.equal(await pill.innerText(), "Stopped after 30 s of silence");
      await page.clock.fastForward(7300);
      assert.ok(await pill.isVisible());
      await page.clock.fastForward(800);
      assert.ok(await pill.isHidden());
      // Silence timeout starts counting immediately even while an earlier
      // Live transcription is still in flight, preserves its deadline when
      // that request finishes, and never resurrects No speech detected.
      await respond({ text: "", hold: true });
      await start(composer);
      await page.evaluate(() => { voice.loud = true; });
      await page.clock.runFor(320);
      await page.evaluate(() => { voice.loud = false; });
      await page.clock.runFor(960);
      await page.clock.fastForward(50);
      await page.waitForFunction(() => !!voice.release);
      await page.clock.fastForward(30200);
      await pill.waitFor();
      assert.equal(await pill.innerText(), "Stopped after 30 s of silence");
      await page.clock.fastForward(7300);
      assert.ok(await pill.isVisible());
      await page.clock.fastForward(800);
      assert.ok(await pill.isHidden(), "silence timer must not wait for in-flight transcription");
      await page.evaluate(() => voice.release());
      await action(composer, "mic").waitFor();
      await page.clock.fastForward(200);
      assert.ok(await pill.isHidden(), "delayed empty response must not resurrect No speech detected");
      await respond({ text: "late text", hold: true });
      await start(composer);
      await page.evaluate(() => { voice.loud = true; });
      await page.clock.runFor(320);
      await page.evaluate(() => { voice.loud = false; });
      await page.clock.runFor(960);
      await page.clock.fastForward(50);
      await page.waitForFunction(() => !!voice.release);
      await page.clock.fastForward(30200);
      await pill.waitFor();
      await page.clock.fastForward(5000);
      await page.evaluate(() => voice.release());
      await expectText(composer, "late text");
      await page.clock.fastForward(2500);
      assert.ok(await pill.isVisible(), "silence deadline preserved across queue completion");
      await page.clock.fastForward(700);
      assert.ok(await pill.isHidden(), "silence pill expired at original 8s deadline");
      await respond({ text: "", hold: true });
      await start(composer);
      await page.evaluate(() => { voice.loud = true; });
      await page.clock.runFor(320);
      await page.evaluate(() => { voice.loud = false; });
      await page.clock.runFor(960);
      await page.clock.fastForward(50);
      await page.waitForFunction(() => !!voice.release);
      await page.clock.fastForward(30200);
      await pill.waitFor();
      await page.clock.fastForward(3600);
      await field(composer).fill("edited before silence expiry");
      assert.ok(await pill.isHidden(), "editing clears silence pill");
      await page.clock.fastForward(6000);
      await page.evaluate(() => voice.release());
      await action(composer, "mic").waitFor();
      await page.clock.fastForward(200);
      assert.ok(await pill.isHidden(), "delayed empty response after edit must not resurrect No speech detected");
      await respond({ text: "" });
      await start(composer);
      await page.evaluate(() => { voice.frozen = true; });
      await page.clock.fastForward(3100);
      await pill.waitFor();
      await page.clock.fastForward(4500);
      await click(composer, "live");
      await page.clock.fastForward(3700);
      assert.ok(await pill.isHidden(), "re-render did not restart 8s fallback notice");
      assert.match(await action(composer, "live").getAttribute("title"), /Live detection unavailable/);
      await click(composer, "cancel");
      await page.evaluate(() => { voice.frozen = false; });
      await openNotes();
      for (const host of [composer, notes]) {
        await settle();
        const bounds = await field(host).boundingBox();
        await start(host);
        await click(host, "live");
        await click(host, "stop");
        const empty = action(host, "pill");
        await empty.waitFor();
        assert.equal(await empty.innerText(), "No speech detected");
        assert.ok(await action(host, "dismiss").isHidden());
        assert.deepEqual(await field(host).boundingBox(), bounds);
        await page.clock.fastForward(4100);
        assert.ok(await empty.isHidden());
        assert.deepEqual(await field(host).boundingBox(), bounds);
      }
      await noDelivery();
      return;
    }
    if (mode === "notices") {
      const area = field(composer);
      const pill = action(composer, "pill");
      await area.fill("draft");
      await settle();
      const bounds = await area.boundingBox();
      await start(composer);
      await click(composer, "live");
      await page.evaluate(() => { voice.zero = true; });
      await page.waitForTimeout(2520);
      assert.equal(await action(composer, "live").getAttribute("aria-pressed"), "true");
      assert.ok(await pill.isHidden());
      await page.evaluate(() => { voice.zero = false; });
      const words = ["one", "two", "three", "four", "five."];
      let draft = "draft";
      for (const text of words) {
        await respond({ text });
        await phrase();
        draft += " " + text;
        await expectText(composer, draft);
      }
      await page.waitForTimeout(450);
      await respond({ text: "" });
      await page.evaluate(() => { voice.spike = true; });
      await page.waitForFunction(() => !voice.spike);
      await click(composer, "stop");
      await action(composer, "mic").waitFor();
      await settle();
      assert.equal(await page.evaluate(() => voice.requests), 6);
      assert.doesNotMatch(await action(composer, "status").textContent(), /No speech/);
      assert.ok(await pill.isHidden());
      assert.deepEqual(await area.boundingBox(), bounds);
      await area.evaluate(t => {
        voice.inputs = 0;
        t.addEventListener("input", () => voice.inputs++);
      });
      await respond({ text: "." });
      await start(composer);
      await click(composer, "single");
      await click(composer, "stop");
      await action(composer, "undo").waitFor();
      assert.equal(await page.evaluate(() => voice.inputs), 0);
      assert.equal(await area.inputValue(), draft);
      await click(composer, "undo");
      await expectText(composer, "draft one two three four");

      await start(composer);
      await click(composer, "live");
      await click(composer, "stop");
      await pill.waitFor();
      assert.equal(await page.evaluate(() => voice.requests), 7, "silent Live skips upload");
      assert.deepEqual(await area.boundingBox(), bounds);
      await area.fill("edited");
      assert.ok(await pill.isHidden());
      await start(composer);
      await page.evaluate(() => { voice.frozen = true; });
      await pill.waitFor();
      assert.match(await pill.innerText(), /Live detection unavailable/);
      assert.ok(await action(composer, "dismiss").isHidden());
      assert.deepEqual(await area.boundingBox(), bounds);
      await page.evaluate(() => { voice.frozen = false; });
      await pill.waitFor({ state: "hidden" });
      assert.equal(await action(composer, "live").getAttribute("aria-pressed"), "true");
      await click(composer, "cancel");
      await respond({ text: "undo target" });
      await start(composer);
      await click(composer, "single");
      await click(composer, "stop");
      await action(composer, "undo").waitFor();
      await page.evaluate(() => { voice.denied = true; });
      await click(composer, "mic");
      await pill.waitFor();
      const dismiss = action(composer, "dismiss");
      assert.equal(await dismiss.getAttribute("aria-label"), "Dismiss");
      assert.equal((await dismiss.boundingBox()).width, 24);
      assert.deepEqual(await area.boundingBox(), bounds);
      // Warning text stays click-through; only the dismiss button intercepts pointers.
      const hitTest = await pill.evaluate(el => {
        const span = el.querySelector("span").getBoundingClientRect();
        const btn = el.querySelector(".dictation-dismiss").getBoundingClientRect();
        const textHit = document.elementFromPoint(span.left + span.width / 2, span.top + span.height / 2);
        const btnHit = document.elementFromPoint(btn.left + btn.width / 2, btn.top + btn.height / 2);
        return { textPassesThrough: !el.contains(textHit), dismissHit: el.querySelector(".dictation-dismiss").contains(btnHit) };
      });
      assert.deepEqual(hitTest, { textPassesThrough: true, dismissHit: true });
      // Undo restores the previous draft and clears any stale warning pill.
      await click(composer, "undo");
      await expectText(composer, "edited");
      assert.ok(await pill.isHidden(), "Undo must clear stale warning pill");
      await click(composer, "mic");
      await pill.waitFor();
      await page.evaluate(() => {
        Object.defineProperty(visualViewport, "offsetLeft", { configurable: true, value: 1100 });
        Object.defineProperty(visualViewport, "width", { configurable: true, value: 320 });
        visualViewport.dispatchEvent(new Event("resize"));
      });
      await settle();
      const zoomed = await pill.boundingBox();
      assert.ok(zoomed.x >= 1100 && zoomed.x + zoomed.width <= 1420, JSON.stringify(zoomed));
      await page.evaluate(() => {
        delete visualViewport.offsetLeft;
        delete visualViewport.width;
        visualViewport.dispatchEvent(new Event("resize"));
      });
      await dismiss.click();
      assert.ok(await pill.isHidden());
      assert.deepEqual(await area.boundingBox(), bounds);
      // Also verify Notes warning pill click-through and Undo clearing.
      await openNotes();
      await page.evaluate(() => { voice.denied = false; });
      await respond({ text: "note undo" });
      await field(notes).fill("note base");
      await start(notes);
      await click(notes, "stop");
      await action(notes, "undo").waitFor();
      await page.evaluate(() => { voice.denied = true; });
      await click(notes, "mic");
      await action(notes, "pill").waitFor();
      const notesHit = await action(notes, "pill").evaluate(el => {
        const span = el.querySelector("span").getBoundingClientRect();
        const btn = el.querySelector(".dictation-dismiss").getBoundingClientRect();
        const textHit = document.elementFromPoint(span.left + span.width / 2, span.top + span.height / 2);
        const btnHit = document.elementFromPoint(btn.left + btn.width / 2, btn.top + btn.height / 2);
        return { textPassesThrough: !el.contains(textHit), dismissHit: el.querySelector(".dictation-dismiss").contains(btnHit) };
      });
      assert.deepEqual(notesHit, { textPassesThrough: true, dismissHit: true });
      await click(notes, "undo");
      await expectText(notes, "note base");
      assert.ok(await action(notes, "pill").isHidden(), "Notes Undo must clear stale warning pill");
      await page.evaluate(() => { voice.denied = false; });
      await clean();
      await noDelivery();
      return;
    }
    if (mode === "more" || mode === "fallback") {
      const area = field(composer);
      const more = composer.locator(".composer-more");
      const history = composer.locator(".attachment-page__composer-history-toggle");
      const menu = composer.locator(".composer-overflow");
      const resize = async width => { await page.setViewportSize({ width, height: 844 }); await settle(); };
      await resize(300);
      await area.fill("“existing”");
      await more.waitFor();
      const open = async () => {
        await more.focus();
        await page.keyboard.press("Enter");
        await menu.waitFor();
        await history.focus();
      };
      await open();
      await page.keyboard.press("Escape");
      await focused(more);
      await open();
      await area.click();
      assert.ok(await menu.isHidden(), "outside activation closes overflow");
      const prompts = async () => {
        await open();
        await page.keyboard.press("Enter");
        await page.locator(".attachment-page__composer-history-load").first().waitFor();
      };
      await prompts();
      await page.keyboard.press("Escape");
      await focused(more);
      await prompts();
      await page.locator(".attachment-page__composer-history-load").first().click();
      await expectText(composer, "“smart”\nsecond");
      await resize(900);
      await history.focus();
      await resize(300);
      await focused(more);
      await open();
      await resize(900);
      await focused(history);
      await resize(504);
      await start(composer);
      await click(composer, "stop");
      await action(composer, "undo").waitFor();
      await area.focus();
      await page.keyboard.press("Control+Enter");
      const send = composer.locator(".attachment-page__composer-send");
      assert.equal(await send.textContent(), "Insert anyway");
      for (const width of [504, 480, 900]) {
        await resize(width);
        const info = await action(composer, "normal").evaluate(row => {
          const bounds = row.getBoundingClientRect();
          const rects = [];
          const errors = [];
          const names = [];
          for (const button of row.querySelectorAll("button:not([hidden])")) {
            names.push(button.className);
            if (!button.getClientRects().length) continue;
            const r = button.getBoundingClientRect();
            const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
            if (r.width < 44 || r.height < bounds.height || r.left < bounds.left - .5 || r.right > bounds.right + .5
              || rects.some(b => b.right > r.left && b.left < r.right) || !button.contains(hit)) errors.push(button.className);
            rects.push(r);
          }
          return { errors, names: names.join(" ") };
        });
        assert.deepEqual(info.errors, []);
        for (const name of ["history-toggle", "fix", "restore", "clear", "dictation-undo", "dictation-mic", "attach", "send"]) {
          assert.ok(info.names.includes(name), name + " missing from " + info.names);
        }
      }
      const clear = composer.locator(".attachment-page__composer-clear");
      const undo = action(composer, "undo");
      await ready(undo);
      const u = await undo.boundingBox();
      const c = await clear.boundingBox();
      assert.ok(u.x + u.width <= c.x);
      await undo.click();
      await page.waitForTimeout(95);
      await page.mouse.click(c.x + c.width / 2, c.y + c.height / 2);
      await expectText(composer, "“smart”\nsecond");
      await noDelivery();
      return;
    }
    if (mode === "queue") {
      const area = field(composer);
      for (const [head, choice] of [[{ text: "A" }, "accept"],
        [{ status: 400, code: "audio_upload_incomplete" }, "retry"],
        [{ status: 413, code: "audio_too_large" }, "again"]]) {
        const before = await page.evaluate(() => voice.requests);
        await respond({ ...head, hold: true });
        await start(composer);
        if (await action(composer, "live").getAttribute("aria-pressed") !== "true") await click(composer, "live");
        await page.evaluate(() => { voice.loud = true; });
        await page.waitForTimeout(380);
        await page.evaluate(() => { voice.loud = false; });
        await page.waitForFunction(() => !!voice.release);
        await page.evaluate(() => { voice.loud = true; });
        await page.waitForTimeout(380);
        await click(composer, "stop");
        await clean();
        await area.fill("preserve " + choice);
        await page.evaluate(() => { voice.loud = false; voice.release(); });
        await action(composer, choice).waitFor();
        await controls(composer, "cancel-all", "discard", choice);
        // Exercise the toolbar's actual container widths independently of
        // the page viewport or workspace admission thresholds.
        for (const width of [197, 188, 176, 167]) {
          await action(composer, "slot").evaluate((slot, w) => { slot.style.width = w + "px"; }, width);
          await settle();
          await controls(composer, "cancel-all", ...width < 176 ? [choice] : ["discard", choice]);
          assert.ok(await action(composer, "discard").isVisible());
          if (width < 176) {
            // Reparented Discard leaves the toolbar and must remain keyboard-tabbable.
            const discardTab = await action(composer, "discard").evaluate(el => el.getAttribute("tabindex"));
            assert.notEqual(discardTab, "-1", "reparented Discard must not keep tabindex=-1");
          }
        }
        // Focus Discard before shrinking below 176px and verify focus survives reparenting.
        await action(composer, "slot").evaluate(slot => { slot.style.width = "197px"; });
        await settle();
        await action(composer, "discard").focus();
        await action(composer, "slot").evaluate(slot => { slot.style.width = "167px"; });
        await settle();
        await focused(action(composer, "discard"));
        await action(composer, "slot").evaluate(slot => { slot.style.width = "197px"; });
        await settle();
        await focused(action(composer, "discard"));
        await action(composer, "slot").evaluate(slot => { slot.style.width = ""; });
        await settle();
        if (choice === "again") {
          await respond({ text: "" }, { text: "B" });
          await click(composer, "again");
          await click(composer, "stop");
          await action(composer, "again").waitFor();
          await controls(composer, "cancel-all", "discard", "again");
          assert.match(await action(composer, "details").innerText(), /No speech detected. Record a replacement or discard/);
          assert.equal(await page.evaluate(() => voice.requests), before + 2, "B remains queued");
          await click(composer, "discard");
          await action(composer, "accept").waitFor();
          assert.equal(await action(composer, "transcript").textContent(), "B");
          await click(composer, "discard");
        } else await click(composer, "cancel-all");
        await settle();
        await controls(composer, "mic");
        assert.equal(await page.evaluate(() => voice.requests), before + (choice === "again" ? 3 : 1));
        assert.equal(await area.inputValue(), "preserve " + choice);
      }
      await noDelivery();
      return;
    }
    if (mode === "other-tab") {
      // A newer draft from another tab waits until the dictation is over.
      await field(composer).fill("mine");
      await page.waitForFunction(() => Object.entries(localStorage).some(([k, v]) => k.includes("composer.draft.v2.") && JSON.parse(v).text === "mine"));
      await start(composer);
      await page.evaluate(() => {
        const key = Object.keys(localStorage).find(k => k.includes("composer.draft.v2."));
        const newValue = JSON.stringify({ ...JSON.parse(localStorage.getItem(key)), text: "newer", savedAt: Date.now() });
        localStorage.setItem(key, newValue);
        window.dispatchEvent(new StorageEvent("storage", { key, newValue }));
      });
      await settle();
      assert.equal(await field(composer).inputValue(), "mine");
      await click(composer, "cancel");
      await expectText(composer, "newer");
      await clean();
      await noDelivery();
      return;
    }
    if (mode === "double" || mode === "guard") {
      const guarded = mode === "guard";
      await page.setViewportSize(guarded ? { width: 844, height: 390 } : { width: 390, height: 844 });
      const area = field(composer);
      const send = composer.locator(".attachment-page__composer-send");
      await area.fill(guarded ? "one\ntwo" : "draft");
      if (guarded) {
        await send.click();
        assert.equal(await send.textContent(), "Insert anyway");
        await page.waitForTimeout(425);
      } else await respond({ hold: true, text: "accepted" });
      await settle();
      const original = await send.boundingBox();
      await start(composer);
      if (guarded) await click(composer, "live");
      else {
        await click(composer, "stop");
        await page.waitForFunction(() => !!voice.release);
        await area.fill("revised");
        await page.evaluate(() => voice.release());
      }
      const target = action(composer, guarded ? "stop" : "accept");
      await ready(target);
      await settle();
      const box = await target.boundingBox();
      // Tap the right edge, inside the old collision zone even when only
      // part of Stop was over the wider multiline confirmation.
      const x = box.x + box.width - 6, y = box.y + box.height / 2;
      await tap(x, y);
      await page.waitForTimeout(95);
      await tap(x, y);
      await settle();
      // Take the intermediate readings together so browser round trips don't
      // push the stray tap past the real swap guard on a busy runner.
      const [, returned, label, draft, caption] = await Promise.all([
        noDelivery(), send.boundingBox(), send.textContent(), area.inputValue(),
        guarded ? undefined : target.textContent(),
      ]);
      assert.ok(box.x + box.width <= original.x, mode + " overlaps original Insert");
      assert.ok(box.x + box.width <= returned.x);
      assert.equal(label, "➤");
      assert.equal(draft, guarded ? "one\ntwo" : "revised accepted");
      if (!guarded) assert.equal(caption, "Add to draft");
      // A second tap that strays onto the returned Insert must also be safe.
      await tap(original.x + original.width - 12, y);
      await settle();
      await noDelivery();
      assert.equal(await send.textContent(), "➤");
      if (guarded) {
        await page.waitForTimeout(360);
        await send.click();
        assert.equal(await send.textContent(), "Insert anyway", "old confirmation must be disarmed");
        await noDelivery();
      }
      return;
    }
    if (mode === "rapid") {
      await page.setViewportSize({ width: 390, height: 844 });
      await settle();
      for (const name of ["mic", "live", "single"]) {
        const box = await action(composer, name).boundingBox();
        await tap(box.x + box.width / 2, box.y + box.height / 2);
        if (name !== "mic") assert.equal(await action(composer, name).getAttribute("aria-pressed"), "true");
        await page.waitForTimeout(95);
      }
      await click(composer, "cancel");
      await noDelivery();
      return;
    }
    if (mode === "pending") {
      await page.setViewportSize({ width: 390, height: 844 });
      for (const host of [composer, notes]) {
        if (host === notes) {
          await page.locator(".persea-unified-quick-actions").click();
          await page.locator(".persea-unified-sheet__notes").click();
          await page.locator(".persea-notes__new").click();
        }
        await field(host).fill("preserve me");
        await select(host, 11);
        await respond({ text: "X", hold: true });
        await start(host);
        await click(host, "live");
        await phrase();
        await page.waitForFunction(() => !!voice.release);
        await select(host, 0, 11);
        const bounds = await field(host).boundingBox();
        await page.evaluate(() => voice.release());
        const cue = action(host, "pill").filter({ hasText: /Review pending.*Stop/ });
        await cue.waitFor();
        await settle();
        assert.deepEqual(await field(host).boundingBox(), bounds);
        assert.ok(await cue.evaluate(el => {
          const r = el.getClientRects()[0];
          return r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth
            && getComputedStyle(el).pointerEvents === "none" && el.tabIndex === -1;
        }), "review pending cue is visible");
        const box = await action(host, "stop").boundingBox();
        const x = box.x + box.width - 10, y = box.y + box.height / 2;
        await tap(x, y);
        await page.waitForTimeout(95);
        const add = action(host, "accept");
        const hit = await add.evaluate((b, [x, y]) => ({
          ok: b.contains(document.elementFromPoint(x, y)),
          text: b.textContent,
        }), [x, y]);
        assert.ok(hit.ok, "second tap must actually land on " + hit.text);
        await tap(x, y);
        await settle();
        assert.deepEqual(await field(host).evaluate(t => [t.value, t.selectionStart, t.selectionEnd]), ["preserve me", 0, 11]);
        assert.ok(await add.isVisible());
        await click(host, "discard");
      }
      await noDelivery();
      return;
    }
    if (mode === "append") {
      await page.setViewportSize({ width: 390, height: 844 });
      const area = field(composer);
      for (const focused of [true, false]) {
        await area.fill("");
        if (!focused) await area.evaluate(t => t.blur());
        await settle();
        const bounds = await area.boundingBox();
        await start(composer);
        if (await action(composer, "live").getAttribute("aria-pressed") !== "true") await click(composer, "live");
        let draft = "";
        for (const word of ["first", "empty", "second", "third", "fourth"]) {
          if (word === "empty") {
            const before = await page.evaluate(() => voice.requests);
            await respond({ text: "" });
            await phrase();
            await page.waitForFunction(n => voice.requests > n && !voice.active, before);
            await settle();
            assert.ok(await action(composer, "pill").isHidden());
            assert.doesNotMatch(await action(composer, "status").textContent(), /No speech/);
            assert.deepEqual(await area.boundingBox(), bounds, "empty Live response must not shift textarea");
            continue;
          }
          const reading = word === "fourth";
          if (reading) await area.evaluate(t => { t.scrollTop = 0; });
          const text = "This is the " + word + " dictated phrase with enough words to wrap.";
          await respond({ text });
          await phrase();
          draft = (draft + " " + text).trim();
          await expectText(composer, draft);
          await settle();
          assert.deepEqual(await area.boundingBox(), bounds);
          const state = await area.evaluate(t => ({
            scroll: t.scrollTop, max: t.scrollHeight - t.clientHeight, end: t.selectionEnd,
            focused: document.activeElement === t, page: window.scrollY, body: t.parentElement.scrollTop,
          }));
          assert.equal(state.focused, focused);
          assert.equal(state.page + state.body, 0);
          assert.equal(state.end, draft.length);
          if (word === "third") assert.ok(state.max > 24 && state.scroll > 0);
          assert.ok(Math.abs(state.scroll - (reading ? 0 : state.max)) <= 1, word + " " + JSON.stringify(state));
        }
        await click(composer, "stop");
        await clean();
        await action(composer, "mic").waitFor();
      }
      await noDelivery();
      return;
    }
    if (mode === "budgets") {
      const area = field(composer);
      await area.fill("existing draft\n".repeat(12));
      // Keep the simulated inset budget through viewport auto-grow passes.
      await composer.evaluate(p => {
        const set = p.style.setProperty.bind(p.style);
        p.style.setProperty = (key, value, priority) =>
          set(key, key === "--persea-composer-inset-budget" && voice.budget || value, priority);
      });
      const sweep = async (control, pattern) => {
        await action(composer, control).waitFor();
        for (const [width, height] of [[320, 568], [390, 844], [667, 375], [375, 812], [430, 932]]) {
          await page.setViewportSize({ width, height });
          for (const budget of [160, 150, 140, 130, 90, 48]) {
            await composer.evaluate((p, h) => p.style.setProperty("--persea-composer-inset-budget", voice.budget = h + "px"), budget);
            await settle();
            await settle();
            const state = await composer.evaluate(panel => {
              const bounds = panel.getBoundingClientRect();
              const slot = panel.querySelector(".dictation-slot").getBoundingClientRect();
              const details = panel.querySelector(".dictation-details:not([hidden]), .dictation-pill:not([hidden])");
              const explanation = details.querySelector(".dictation-explanation, .dictation-pill > span");
              const line = explanation.getClientRects()[0];
              const covered = [...panel.querySelectorAll(".dictation-bar button")].filter(b => {
                if (!b.getClientRects().length) return false;
                const r = b.getBoundingClientRect();
                return r.height < 44 || [r.top + 1, r.bottom - 1].some(y => !b.contains(document.elementFromPoint(r.left + r.width / 2, y)));
              }).map(b => b.className);
              return {
                pinned: slot.height === 44 && slot.top >= bounds.top && slot.bottom <= bounds.bottom + .5,
                rows: getComputedStyle(panel).gridTemplateRows.split(" ").length, height: bounds.height,
                readable: line?.height > 0 && line.bottom <= slot.top && line.top >= 0
                  && (getComputedStyle(details).pointerEvents === "none"
                    || details.contains(document.elementFromPoint(line.left + 2, line.top + line.height / 2))),
                text: explanation.textContent, covered, scroll: window.scrollY,
              };
            });
            assert.ok(state.pinned && state.height <= budget + .5 && state.rows === 2 && state.readable
              && pattern.test(state.text) && !state.covered.length && !state.scroll,
              control + " " + width + "x" + height + " budget " + budget + " " + JSON.stringify(state));
          }
        }
      };
      await click(composer, "mic");
      await sweep("confirm", /remote transcription/);
      await click(composer, "confirm");
      await page.evaluate(() => { voice.frozen = true; });
      await click(composer, "live");
      await action(composer, "pill").waitFor();
      await sweep("stop", /Live detection unavailable/);
      await respond({ hold: true, text: "pending text ".repeat(100) });
      await click(composer, "stop");
      await page.waitForFunction(() => !!voice.release);
      await area.evaluate(t => t.setSelectionRange(0, 0));
      await page.evaluate(() => voice.release());
      await sweep("accept", /Review the transcript/);
      // H2: Keyboard-reduced landscape visual viewport (165 px) with 48 px budget
      // must keep the floating review explanation clamped inside visible space (>= 0).
      await page.setViewportSize({ width: 844, height: 390 });
      await page.evaluate(() => {
        Object.defineProperty(visualViewport, "height", { configurable: true, value: 165 });
        visualViewport.dispatchEvent(new Event("resize"));
      });
      await composer.evaluate(p => p.style.setProperty("--persea-composer-inset-budget", voice.budget = "48px"));
      await settle();
      await settle();
      const clamped = await composer.evaluate(panel => {
        const details = panel.querySelector(".dictation-details").getBoundingClientRect();
        const line = panel.querySelector(".dictation-explanation").getClientRects()[0];
        return { detailsTop: details.top, lineTop: line?.top ?? -1, height: details.height };
      });
      assert.ok(clamped.detailsTop >= 0 && clamped.lineTop >= 0 && clamped.height > 0,
        "floating explanation clipped above 165px viewport: " + JSON.stringify(clamped));
      await click(composer, "discard");
      await noDelivery();
      return;
    }
    if (mode === "geometry" || mode === "phone-geometry") {
      const mobile = mode === "phone-geometry";
      for (const [width, height] of mobile ? [[390, 844], [320, 568], [375, 812], [430, 932], [844, 390]] : [[1440, 900]]) {
        await page.setViewportSize({ width, height });
        await field(composer).focus();
        await settle();
        if (height === 390) {
          await page.evaluate(() => {
            Object.defineProperty(visualViewport, "height", { configurable: true, value: 255 });
            visualViewport.dispatchEvent(new Event("resize"));
          });
          if (await page.evaluate(() => matchMedia("(pointer: coarse)").matches)) await page.locator(".persea-unified-keybar").waitFor();
        }
        await geometry(composer, "Composer " + width + "x" + height);
      }
      if (mobile) {
        await page.evaluate(() => { delete visualViewport.height; visualViewport.dispatchEvent(new Event("resize")); });
        await page.setViewportSize({ width: 390, height: 844 });
      }
      await geometry(composer, "multiline", true);
      // Replacing existing smart punctuation also holds the original status
      // row height until a manual edit, even if the hint temporarily clears.
      const area = field(composer);
      await area.fill("“replace me”");
      await select(composer, 0, (await area.inputValue()).length);
      await settle();
      const bounds = await area.boundingBox();
      await respond({ text: "plain" });
      await start(composer);
      await click(composer, "stop");
      await expectText(composer, "plain");
      await settle();
      assert.deepEqual(await area.boundingBox(), bounds);
      await click(composer, "undo");
      await settle();
      assert.deepEqual(await area.boundingBox(), bounds);
      if (mobile) {
        await field(composer).fill("“more”");
        await ready(action(composer, "mic"));
        const more = composer.getByRole("button", { name: "More composer actions" });
        if (await more.isVisible()) await more.click();
        await composer.locator(".attachment-page__composer-fix").click();
        await expectText(composer, '"more"');
        assert.ok(await composer.locator(".composer-overflow").isHidden());
      }
      if (mobile) {
        await page.locator(".persea-unified-quick-actions").click();
        await page.locator(".persea-unified-sheet__notes").click();
        await page.locator(".persea-notes__new").click();
      } else await openNotes();
      await geometry(notes, "Notes " + (mobile ? "390" : "desktop"));
      return;
    }
    if (mode === "phone") {
      const main = page.locator("#app .attachment-page__composer");
      await cancelOn(main, async () => {
        await page.locator("#app .persea-unified-quick-actions").click();
        await page.locator("#app .persea-unified-sheet__quick-shell").click();
        await page.locator('.persea-quick-shell[data-phone="true"] .xterm-rows').waitFor();
      }, () => page.locator(".persea-quick-shell__btn--minimize").click());
      return;
    }
    if (mode === "mobile") {
      await page.setViewportSize({ width: 390, height: 844 });
      for (const [tile, drawer] of [["notes", "notes"], ["browse-files", "file"]]) {
        await cancelOn(composer, async () => {
          await page.locator(".persea-unified-quick-actions").click();
          await page.locator(".persea-unified-sheet__" + tile).click();
          await page.locator(".persea-" + drawer + '-drawer[data-open="true"]').waitFor();
        }, () => page.locator(drawer === "notes" ? ".persea-notes__close" : ".persea-file-drawer__close").click());
      }
      return;
    }
    if (mode === "details") {
      const area = field(composer);
      await page.setViewportSize({ width: 844, height: 390 });
      await area.fill("existing draft\n".repeat(12));
      await settle();
      await page.evaluate(() => {
        // Leave enough body height for the inline, locally scrolled details.
        Object.defineProperty(visualViewport, "height", { configurable: true, value: 265 });
        visualViewport.dispatchEvent(new Event("resize"));
      });
      await settle();
      const reveal = async (control, pattern) => {
        await action(composer, control).waitFor();
        await settle();
        const details = action(composer, "details");
        assert.match(await details.textContent(), pattern);
        const metrics = await details.evaluate(node => {
          const body = node.parentElement;
          const clip = body.getBoundingClientRect();
          const rect = node.getBoundingClientRect();
          return { visible: rect.top >= clip.top - 1 && rect.top < clip.bottom - 1
              && Math.min(rect.height, clip.height) <= clip.bottom - rect.top + 1,
            scrolled: body.scrollTop, page: window.scrollY, height: clip.height };
        });
        assert.ok(metrics.visible && !metrics.page && metrics.scrolled > 0, control + JSON.stringify(metrics));
        await focused(area);
      };
      await click(composer, "mic");
      await reveal("confirm", /remote transcription/);
      await controls(composer, "cancel", "confirm");
      await click(composer, "confirm");
      await respond({ status: 429, code: "transcription_busy", wait: 5 });
      await click(composer, "stop");
      await reveal("retry", /Retry in/);
      await controls(composer, "discard", "retry");
      const body = composer.locator(".attachment-page__composer-body");
      await body.evaluate(el => { el.scrollTop = 0; });
      const countdown = action(composer, "countdown");
      await page.waitForFunction(t => document.querySelector(".dictation-countdown").textContent !== t, await countdown.textContent());
      assert.equal(await body.evaluate(el => el.scrollTop), 0, "countdown must not scroll");
      await click(composer, "discard");
      await respond({ hold: true, text: "pending text ".repeat(100) });
      await start(composer);
      await click(composer, "live");
      await page.evaluate(() => { voice.loud = true; });
      await page.waitForTimeout(380);
      await page.evaluate(() => { voice.loud = false; });
      await page.waitForFunction(() => !!voice.release);
      await select(composer, 0);
      await page.evaluate(() => voice.release());
      await action(composer, "pill").waitFor();
      assert.match(await action(composer, "pill").textContent(), /Review pending — press Stop/);
      assert.ok(await action(composer, "details").isHidden());
      assert.ok(await action(composer, "cancel").isVisible() && await action(composer, "stop").isVisible());
      await settle();
      await body.evaluate(el => { el.scrollTop = 0; });
      await click(composer, "stop");
      await reveal("accept", /pending text/);
      assert.ok(await action(composer, "pill").isHidden());
      await page.keyboard.press("Escape");
      await controls(composer, "discard", "accept");
      assert.deepEqual((await action(composer, "accept").getAttribute("aria-describedby")).split(" "),
        [await action(composer, "explanation").getAttribute("id"), await action(composer, "transcript").getAttribute("id")]);
      await click(composer, "discard");
      await noDelivery();
      return;
    }
    if (mode === "resilience") {
      const area = field(composer);
      await area.fill("draft");
      await page.evaluate(() => { voice.initialState = "suspended"; voice.hang = true; });
      await start(composer);
      assert.ok(await page.evaluate(() => voice.resumedBeforePermission));
      await click(composer, "live");
      await page.waitForFunction(() => document.querySelector(".dictation-status").textContent.includes("Live detection unavailable"));
      assert.equal(await action(composer, "single").getAttribute("aria-pressed"), "true");
      assert.ok(await action(composer, "live").isEnabled());
      assert.match(await action(composer, "live").getAttribute("title"), /Live detection unavailable/);
      const resumes = await page.evaluate(() => { voice.hang = false; return voice.resumes; });
      await click(composer, "live");
      await page.waitForFunction(n => voice.resumes > n && document.querySelector('.dictation-live[aria-pressed="true"]'), resumes);
      assert.ok(await action(composer, "pill").isHidden());
      await click(composer, "stop");
      await expectText(composer, "draft spoken");
      await clean();
      await page.evaluate(() => { voice.initialState = "running"; voice.hang = true; });
      await start(composer);
      await click(composer, "live");
      for (const interruption of ["interrupted", "mute", "frozen"]) {
        await page.evaluate(kind => {
          if (kind === "mute") voice.track.dispatchEvent(new Event("mute"));
          else if (kind === "frozen") voice.frozen = true;
          else voice.context.change(kind);
        }, interruption);
        await page.waitForTimeout(300);
        await page.evaluate(() => {
          voice.frozen = false;
          voice.context.change("running");
          voice.track.dispatchEvent(new Event("unmute"));
          voice.loud = true;
        });
        await page.waitForFunction(() => document.querySelector(".dictation-bar meter").value > 0.6);
        assert.equal(await action(composer, "live").getAttribute("aria-pressed"), "true");
      }
      await page.evaluate(() => { voice.loud = false; voice.track.dispatchEvent(new Event("mute")); });
      await action(composer, "accept").waitFor();
      await clean();
      assert.match(await action(composer, "details").textContent(), /Microphone muted/);
      assert.equal(await area.inputValue(), "draft spoken");
      await click(composer, "discard");
      assert.ok(await action(composer, "pill").isHidden());
      await start(composer);
      await click(composer, "single");
      await page.evaluate(() => { voice.context.change("suspended"); });
      await page.waitForFunction(() => document.querySelector(".dictation-live[data-unavailable]"));
      assert.ok(await action(composer, "pill").isHidden());
      assert.doesNotMatch(await action(composer, "status").textContent(), /Live detection unavailable/);
      await click(composer, "live");
      await action(composer, "pill").waitFor();
      await click(composer, "stop");
      await expectText(composer, "draft spoken spoken");

      await respond({ status: 400, code: "audio_upload_incomplete" }, { text: "retried" });
      await start(composer);
      assert.equal(await action(composer, "live").getAttribute("aria-pressed"), "true", "Stop during fallback remembers Live");
      await click(composer, "single");
      await click(composer, "stop");
      await action(composer, "retry").waitFor();
      assert.match(await action(composer, "details").textContent(), /Upload interrupted/);
      await click(composer, "retry");
      await expectText(composer, "draft spoken spoken retried");
      await respond({ status: 400, code: "invalid_audio_request" });
      await start(composer);
      await click(composer, "stop");
      await action(composer, "again").waitFor();
      assert.ok(await action(composer, "retry").isHidden());
      await click(composer, "discard");
      await noDelivery();
      return;
    }
    if (["policy-offline", "404", "405"].includes(mode)) {
      await openNotes();
      await field(composer).fill("preserve");
      await start(composer);
      await click(composer, "stop");
      await expectText(composer, "preserve spoken");
      await page.evaluate(() => {
        sessionStorage.setItem("persea.dictation.remote.v1", "yes");
        voice.refreshFailure = true;
      });
      await respond(mode === "policy-offline" ? { status: 409, code: "speech_policy_changed" } : { status: Number(mode) });
      await start(composer);
      await click(composer, "stop");
      await page.waitForFunction(() => voice.refreshes === 1 && document.querySelectorAll(".dictation-mic:disabled").length === 2);
      assert.match(await action(composer, "pill").textContent(), /Reload/);
      await click(composer, "dismiss");
      assert.ok(await action(composer, "mic").isDisabled());
      await controls(composer, "mic", "undo");
      assert.deepEqual(await page.evaluate(() => [voice.requests, voice.cache, sessionStorage.getItem("persea.dictation.remote.v1")]),
        [2, "no-store", null]);
      await click(composer, "undo");
      await expectText(composer, "preserve");
      await noDelivery();
      await clean();
      return;
    }
    if (mode === "policy") {
      await openNotes();
      await field(composer).fill("preserve");
      await page.evaluate(() => sessionStorage.setItem("persea.dictation.remote.v1", "yes"));
      await api.post("/__fixture/control", { data: { speechToText: { ...speech, remote: true } } });
      await respond({ status: 409, code: "speech_policy_changed" });
      await start(composer);
      await click(composer, "stop");
      await action(composer, "dismiss").waitFor();
      await page.waitForFunction(() => voice.refreshes === 1 && !document.querySelector(".dictation-mic:disabled"));
      assert.deepEqual(await page.evaluate(() => [voice.requests, voice.cache, sessionStorage.getItem("persea.dictation.remote.v1")]),
        [1, "no-store", null]);
      assert.match(await action(composer, "pill").textContent(), /policy changed/);
      assert.equal(await field(composer).inputValue(), "preserve");
      // Both previously mounted editors must consult the refreshed policy.
      for (const host of [composer, notes]) {
        await click(host, "mic");
        await action(host, "confirm").waitFor();
        assert.equal(await page.evaluate(() => voice.tracks), 0);
        if (host === composer) await click(host, "cancel");
      }
      await respond({ status: 403 });
      await click(notes, "confirm");
      await click(notes, "stop");
      await expectText(notes, "spoken");
      assert.deepEqual(await page.evaluate(() => voice.policies), ["local", "remote", "remote"]);
      assert.deepEqual((await snapshot()).speechPolicies, ["remote"]);
      await api.post("/__fixture/control", { data: { speechToText: null } });
      await respond({ status: 409, code: "speech_policy_changed" });
      await start(notes);
      await click(notes, "stop");
      await page.waitForFunction(() => voice.refreshes === 2 && document.querySelectorAll(".dictation-mic:disabled").length === 2);
      assert.equal(await page.evaluate(() => voice.requests), 4);
      await clean();
      await noDelivery();
      return;
    }
    if (mode === "images") {
      await openNotes();
      const area = field(notes);
      for (const fail of [false, true]) {
        for (const pending of [false, true]) {
          await area.fill("draft ");
          await page.evaluate(failure => { voice.image = { failure }; }, fail);
          await notes.locator(".persea-notes__file-input").setInputFiles({
            name: "test.png", mimeType: "image/png",
            buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64"),
          });
          await page.waitForFunction(() => !!voice.image.release);
          assert.match(await area.inputValue(), /!\[image\]/);
          await select(notes, 0);
          await respond({ text: "added", hold: pending });
          await start(notes);
          await click(notes, "stop");
          if (pending) await page.waitForFunction(() => !!voice.release);
          else await action(notes, "undo").waitFor();
          const caret = await area.evaluate(a => a.selectionStart);
          await page.evaluate(() => voice.image.release());
          await page.waitForFunction(rejected => {
            const value = document.querySelector(".persea-notes__editor").value;
            return rejected ? !value.includes("![image]") : value.includes("a".repeat(32) + ".png");
          }, fail);
          assert.equal(await area.evaluate(a => a.selectionStart), caret);
          if (pending) {
            await page.evaluate(() => voice.release());
            await action(notes, "accept").waitFor();
            assert.ok(!(await area.inputValue()).includes("added"));
            await click(notes, "discard");
          }
          assert.ok(await action(notes, "undo").isHidden(), "image reconciliation must invalidate Undo");
        }
      }
      await noDelivery();
      return;
    }
    if (mode === "offline") {
      await start(composer);
      await offline(composer);
      return;
    }
    if (mode === "wake") {
      const hide = () => page.evaluate(() => {
        Object.defineProperty(document, "hidden", { configurable: true, value: true });
        Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
        document.dispatchEvent(new Event("visibilitychange"));
        delete document.hidden;
        delete document.visibilityState;
        document.dispatchEvent(new Event("visibilitychange"));
      });
      const warning = host => action(host, "pill").filter({ hasText: "Dictation canceled because the page was hidden." });
      await respond({ text: "draft" });
      await start(composer);
      assert.deepEqual(await page.evaluate(() => voice.locks), [{ type: "screen", releases: 0 }]);
      await click(composer, "live");
      await phrase();
      await click(composer, "stop");
      await expectText(composer, "draft");
      assert.equal(await page.evaluate(() => voice.locks[0].releases), 1);
      await hide();
      assert.ok(await warning(composer).isHidden());
      await action(composer, "undo").waitFor();
      await page.evaluate(() => { voice.waitLock = true; });
      await start(composer);
      assert.equal(await action(composer, "live").getAttribute("aria-pressed"), "true");
      const before = await field(composer).boundingBox();
      await hide();
      await clean();
      await warning(composer).waitFor();
      await page.evaluate(() => { voice.grantLock(); voice.waitLock = false; });
      await settle();
      assert.deepEqual(await field(composer).boundingBox(), before, "hidden warning shifts editor");
      assert.equal(await page.evaluate(() => voice.locks[1].releases), 1);
      await click(composer, "undo");
      await expectText(composer, "");
      await start(composer);
      await click(composer, "single");
      await click(composer, "cancel");
      await late(composer, hide);
      await warning(composer).waitFor();

      await openNotes();
      await start(notes);
      await hide();
      await clean();
      await warning(notes).waitFor();
      await respond({ text: "note" });
      await start(notes);
      await click(notes, "live");
      await phrase();
      await click(notes, "stop");
      await expectText(notes, "note");
      await notes.locator(".persea-notes__status").filter({ hasText: /Saved/ }).waitFor();
      await hide();
      await settle();
      assert.ok(await action(notes, "badge").isVisible());
      await click(notes, "undo");
      await expectText(notes, "");
      assert.ok(await page.evaluate(() => voice.locks.every(lock => lock.releases === 1)));
      await noDelivery();
      return;
    }
    if (mode === "recovery") {
      const reconnect = async closeLive => {
        const opened = page.waitForEvent("websocket");
        await disconnect(closeLive, { holdModeMs: 1200 });
        await opened;
      };
      const granted = () => page.waitForFunction(() => !document.querySelector(".dictation-mic").disabled);
      const recoverFocus = async (button, reason, key) => {
        const target = action(composer, button);
        await target.focus();
        await reconnect(reason);
        await page.locator('.persea-unified-tag__dot[data-state="live"]').waitFor({ state: "attached" });
        await focused(target);
        await page.keyboard.press(key);
        await noDelivery();
      };
      await respond({ text: "before" }, { text: "after", hold: true });
      await start(composer);
      await click(composer, "live");
      await phrase();
      await click(composer, "stop");
      await expectText(composer, "before");
      await field(composer).focus();
      await reconnect("browser_liveness");
      assert.ok(await action(composer, "mic").isDisabled());
      await granted();
      await focused(field(composer));
      await action(composer, "undo").waitFor();
      await start(composer);
      assert.equal(await action(composer, "live").getAttribute("aria-pressed"), "true");
      await reconnect("generation_refit");
      assert.equal(await page.evaluate(() => voice.tracks), 1);
      await phrase();
      await click(composer, "stop");
      await page.waitForFunction(() => !!voice.release);
      await reconnect("generation_recovering");
      assert.equal(await page.evaluate(() => { voice.release(); return voice.signal.aborted; }), false);
      await action(composer, "accept").waitFor();
      assert.equal(await field(composer).inputValue(), "before");
      await recoverFocus("accept", "browser_liveness", "Enter");
      await expectText(composer, "before after");
      await granted();
      await respond({ status: 503 }, { text: "retried" });
      await start(composer);
      await click(composer, "single");
      await click(composer, "stop");
      await action(composer, "retry").waitFor();
      await reconnect("subscriber_lagged");
      await click(composer, "retry");
      await action(composer, "accept").waitFor();
      assert.equal(await field(composer).inputValue(), "before after");
      await click(composer, "discard");
      await granted();
      await start(composer);
      await recoverFocus("stop", "generation_rotated", "Escape");
      await clean();
      await granted();
      await start(composer);
      await click(composer, "live");
      await field(composer).evaluate(area => { area.readOnly = true; });
      await clean();
      assert.ok(await action(composer, "mic").isDisabled());
      assert.ok(await action(composer, "undo").isHidden());
      assert.ok(await action(composer, "badge").isHidden());
      await noDelivery();
      return;
    }
    if (mode === "lease") {
      await start(composer);
      const owner = (await snapshot()).attachments.at(-1).offeredHandle;
      await disconnect("browser_liveness", { retainLease: true });
      await page.locator('.persea-unified-tag__dot[data-state="pending"]').waitFor({ state: "attached" });
      await page.locator('.persea-unified-tag__dot[data-state="live"]').waitFor({ state: "attached" });
      assert.equal((await snapshot()).takeoverClaims[0].reclaimHandle, owner);
      assert.equal(await page.evaluate(() => voice.tracks), 1);
      await click(composer, "stop");
      await action(composer, "accept").waitFor();
      await click(composer, "discard");
      await start(composer);
      await page.evaluate(() => { voice.refuseClaim = true; });
      await disconnect("browser_liveness", { retainLease: true });
      await page.locator(".persea-unified-notice__code").filter({ hasText: "lease_held" }).waitFor();
      await clean();
      assert.ok(await page.evaluate(() => voice.locks.every(lock => lock.releases === 1)));
      await noDelivery();
      return;
    }
    if (mode === "lease-held") {
      await start(composer);
      await disconnect("lease_held");
      await clean();
      assert.equal((await snapshot()).counters.takeovers, 0);
      assert.equal(await page.evaluate(() => voice.locks[0].releases), 1);
      return;
    }
    if (mode === "ownership") {
      const modeChange = async setMode => {
        await api.post("/__fixture/control", { data: { session: "alpha", setMode } });
        await page.waitForFunction(disabled => document.querySelector(".dictation-mic").disabled === disabled, setMode === "OBSERVE");
      };
      await cancelOn(composer, () => modeChange("OBSERVE"), () => modeChange("CONTROL"));
      await cancelOn(composer, () => composer.evaluate(el => { el.parentElement.inert = true; }),
        () => composer.evaluate(el => { el.parentElement.inert = false; }));
      await late(composer, async () => {
        await disconnect("control_displaced");
        await page.waitForFunction(() => voice.signal.aborted);
      });
      assert.equal((await snapshot()).counters.takeovers, 0);
      return;
    }
    if (mode === "codecs") {
      if (await action(composer, "mic").isDisabled()) {
        const supported = await page.evaluate(types => typeof MediaRecorder !== "undefined" &&
          ["audio/webm;codecs=opus", "audio/ogg;codecs=opus", "audio/mp4;codecs=mp4a.40.2", "audio/mp4"]
            .some(type => types.includes(type.split(";")[0]) && MediaRecorder.isTypeSupported(type)), capability.media_types);
        assert.equal(supported, false);
        console.log(engine, capability.media_types[0], "skipped, no compatible MediaRecorder");
        return;
      }
      await click(composer, "mic");
      await click(composer, "live");
      for (let i = 1; i <= 2; i++) {
        await page.evaluate(() => { voice.level.gain.value = 0.1; });
        await page.waitForFunction(() => document.querySelector(".dictation-bar meter")?.value > 0.4);
        await page.waitForTimeout(700);
        await page.evaluate(() => { voice.level.gain.value = 0; });
        await page.waitForFunction(count => voice.clips.length === count, i);
      }
      await click(composer, "stop");
      const clips = await page.evaluate(async () => { await voice.source.close(); return voice.clips; });
      for (const clip of clips) {
        assert.equal(clip.format, clip.type, JSON.stringify(clip));
        assert.ok(clip.duration > 0.4, JSON.stringify(clip));
      }
      await expectText(composer, "clip clip");
      console.log(engine, "independently decoded", clips);
      return;
    }
    if (capability.remote) {
      await action(composer, "mic").focus();
      await page.keyboard.press("Enter");
      await focused(action(composer, "confirm"));
      assert.equal(await page.evaluate(() => voice.started), 0);
      await page.keyboard.press("Space");
      await focused(action(composer, "stop"));
      await page.keyboard.press("Escape");
      await focused(field(composer));
      await start(composer);
      await click(composer, "cancel");
      await clean();
      return;
    }
    if (mode === "keyboard") {
      for (const host of [composer, notes]) {
        if (host === notes) await openNotes();
        const mic = action(host, "mic");
        assert.equal(await mic.getAttribute("title"), "Dictate (Single)");
        assert.equal(await mic.getAttribute("aria-label"), "Dictate (Single)");
        await page.evaluate(() => { voice.waitPermission = true; });
        await mic.focus();
        await page.keyboard.press("Space");
        await focused(action(host, "cancel"));
        await page.keyboard.press("Escape");
        await focused(field(host));
        await page.evaluate(() => { voice.waitPermission = false; voice.grant(); });
        await clean();
        await mic.focus();
        await page.keyboard.press("Enter");
        await focused(action(host, "stop"));
        if (engine === "chromium") {
          const contrastFailures = button => button.evaluate(button => {
            const context = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
            const luminance = color => {
              context.fillStyle = color;
              context.fillRect(0, 0, 1, 1);
              const [r, g, b] = Array.from(context.getImageData(0, 0, 1, 1).data, c => {
                const v = c / 255;
                return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
              });
              return 0.2126 * r + 0.7152 * g + 0.0722 * b;
            };
            const background = button.closest("button");
            const shell = button.closest(".persea-unified-terminal") ?? document.body;
            const key = shell === document.body ? "perseaTheme" : "theme";
            const initial = shell.dataset[key];
            const failures = [];
            for (const theme of ["default", "persea-midnight", "rose-pine", "rose-pine-dawn", "solarized-dark",
              "gruvbox-dark", "one-dark", "dracula", "catppuccin-mocha"]) {
              shell.dataset[key] = theme;
              const style = getComputedStyle(button);
              const fg = luminance(style.color);
              const bg = luminance(getComputedStyle(background).backgroundColor);
              const ratio = (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
              if (ratio < 4.5) failures.push({ theme, ratio });
            }
            if (initial === undefined) delete shell.dataset[key];
            else shell.dataset[key] = initial;
            return failures;
          });
          assert.deepEqual(await contrastFailures(action(host, "single")), [], "selected mode must meet WCAG AA");
          assert.deepEqual(await contrastFailures(action(host, "stop")), [], "Stop must meet WCAG AA");
          await click(host, "live");
          assert.deepEqual(await contrastFailures(action(host, "live")), [], "Live must meet WCAG AA");
          await click(host, "cancel");
          assert.deepEqual(await contrastFailures(action(host, "badge")), [], "Live badge must meet WCAG AA");
          await mic.focus();
          await page.keyboard.press("Enter");
          await focused(action(host, "stop"));
          await click(host, "single");
        }
        const toolbar = host.getByRole("toolbar", { name: "Dictation" });
        assert.equal(await toolbar.getAttribute("focusgroup"), "toolbar wrap");
        if (!await page.evaluate(() => "focusGroup" in HTMLElement.prototype)) {
          assert.equal(await toolbar.locator('button[tabindex="0"]').count(), 1);
        }
        for (const [key, name] of [["ArrowRight", "cancel"], ["ArrowLeft", "stop"], ["Home", "cancel"],
          ["ArrowRight", "single"], ["ArrowRight", "live"], ["End", "stop"]]) {
          await page.keyboard.press(key);
          await focused(action(host, name));
        }
        // Provide a next tab stop within the page. At the end of the
        // document Firefox can hand focus to its own browser chrome.
        await action(host, "slot").evaluate(el => {
          const after = document.createElement("button");
          after.className = "after-toolbar";
          after.style.position = "absolute";
          el.after(after);
        });
        if (host === composer) {
          await action(host, "single").focus();
          await page.setViewportSize({ width: 320, height: 700 });
          await settle();
          await focused(action(host, "live"));
          if (!await page.evaluate(() => "focusGroup" in HTMLElement.prototype)) {
            assert.equal(await toolbar.locator('button[tabindex="0"]:visible').count(), 1);
          }
          await page.keyboard.press("Tab");
          assert.ok(!await toolbar.evaluate(el => el.contains(document.activeElement)));
          await focused(host.locator(".after-toolbar"));
          await page.keyboard.press("Shift+Tab");
          await focused(action(host, "live"));
          await page.setViewportSize({ width: 1440, height: 900 });
          await settle();
          await action(host, "stop").focus();
        }
        await action(host, "stop").dispatchEvent("keydown", { key: "Escape", isComposing: true, bubbles: true });
        assert.ok(await toolbar.isVisible(), "composing Escape");
        await page.keyboard.press("Tab");
        await focused(host.locator(".after-toolbar"));
        await host.locator(".after-toolbar").evaluate(el => el.remove());
        await action(host, "cancel").focus();
        await page.keyboard.press("Space");
        await focused(field(host));
        await clean();
        await respond({ text: "late", hold: true });
        await mic.focus();
        await page.keyboard.press("Space");
        await focused(action(host, "stop"));
        await page.keyboard.press("Enter");
        await page.waitForFunction(() => !!voice.release);
        await focused(action(host, "cancel"));
        await page.keyboard.press("Escape");
        await focused(field(host));
        assert.ok(await page.evaluate(() => { voice.release(); return voice.signal.aborted; }));
        await clean();
        await respond({ status: 413, code: "audio_too_large" });
        await mic.focus();
        await page.keyboard.press("Enter");
        await focused(action(host, "stop"));
        await page.keyboard.press("Space");
        await focused(action(host, "again"));
        await controls(host, "discard", "again");
        assert.equal(await action(host, "again").textContent(), "Redo");
        await page.keyboard.press("Home");
        await focused(action(host, "discard"));
        await page.keyboard.press("Enter");
        await focused(field(host));
      }
      assert.deepEqual((await snapshot()).attachments.flatMap(a => a.inputs), []);
      return;
    }
    if (mode === "limits") {
      const reviewSize = async (host, text, warning) => {
        await respond({ text });
        await start(host);
        await click(host, "stop");
        await action(host, "accept").waitFor();
        assert.match(await action(host, "status").textContent(), warning);
        assert.equal(await field(host).inputValue(), "");
      };
      // The content alone fits. JSON escaping, fields and metadata count too.
      const large = '"'.repeat(65536);
      await reviewSize(composer, large, /offline reload storage/);
      await click(composer, "accept");
      await expectText(composer, large);
      await click(composer, "undo");
      await expectText(composer, "");
      // M3: Escalating an ordinary review accept into an offline-storage
      // override must rearm the 350 ms pointer settle guard.
      await field(composer).fill("keep");
      await respond({ text: large, hold: true });
      await start(composer);
      await click(composer, "stop");
      await page.waitForFunction(() => !!voice.release);
      await select(composer, 0, 4);
      await page.evaluate(() => voice.release());
      await action(composer, "accept").waitFor();
      const details = action(composer, "details");
      await settle();
      assert.equal(await details.getAttribute("tabindex"), "0");
      assert.equal(await details.getAttribute("role"), "region");
      assert.equal(await details.getAttribute("aria-label"), "Dictation details");
      await details.focus();
      await page.keyboard.press("PageDown");
      await page.waitForFunction(() => document.querySelector(".dictation-details").scrollTop > 0);
      await details.evaluate(el => { el.scrollTop = el.scrollHeight; });
      await page.waitForTimeout(380);
      const acceptBox = await action(composer, "accept").boundingBox();
      await page.mouse.click(acceptBox.x + acceptBox.width / 2, acceptBox.y + acceptBox.height / 2);
      await page.waitForFunction(() => /offline reload storage/.test(document.querySelector(".dictation-status")?.textContent || ""));
      assert.equal(await action(composer, "accept").textContent(), "Add anyway");
      assert.ok(await details.evaluate(el => el.scrollTop === 0 && el.querySelector(".dictation-explanation")
        .getBoundingClientRect().top >= el.getBoundingClientRect().top));
      assert.ok((await action(composer, "accept").getAttribute("aria-describedby")).includes(
        await action(composer, "explanation").getAttribute("id")));
      await page.waitForTimeout(150);
      await page.mouse.click(acceptBox.x + acceptBox.width / 2, acceptBox.y + acceptBox.height / 2);
      await settle();
      assert.equal(await field(composer).inputValue(), "keep", "double-tap must not bypass offline-storage warning");
      await page.waitForTimeout(250);
      await click(composer, "discard");
      await action(composer, "mic").waitFor();
      await field(composer).fill("");
      await reviewSize(composer, "é".repeat(131073), /paste limit/);
      await click(composer, "accept");
      assert.equal(await field(composer).inputValue(), "");
      await click(composer, "discard");
      const durable = "é".repeat(65400);
      await respond({ text: durable });
      await start(composer);
      await click(composer, "stop");
      await expectText(composer, durable);
      await page.waitForFunction(() => Object.keys(localStorage).some(k => k.includes("composer.draft") &&
        localStorage.getItem(k).includes("é".repeat(65400))));
      await page.reload();
      await page.waitForFunction(() => document.querySelector(".xterm-rows")?.textContent.includes("fixture"));
      if (!await field(composer).isVisible()) await page.getByRole("button", { name: "Open composer" }).first().click();
      await expectText(composer, durable);
      await openNotes();
      await reviewSize(notes, "é".repeat(131072), /local backup storage/);
      assert.equal(await action(notes, "accept").textContent(), "Add anyway");
      await click(notes, "discard");
      await reviewSize(notes, "é".repeat(524289), /save limit/);
      await click(notes, "accept");
      assert.equal(await field(notes).inputValue(), "");
      await click(notes, "discard");
      return;
    }
    if (mode === "touch") {
      await field(composer).fill("“a draft”");
      await composer.locator(".attachment-page__composer-attach").waitFor();
      await select(composer, 1, 4);
      if (engine === "firefox") await start(composer);
      else {
        await action(composer, "mic").tap();
        await action(composer, "stop").waitFor();
        assert.deepEqual(await field(composer).evaluate(t => [document.activeElement === t, t.selectionStart, t.selectionEnd]),
          [true, 1, 4], "touch preserved editor focus and selection");
      }
      for (const [width, height] of [[320, 568], [390, 844], [430, 932], [844, 390]]) {
        await page.setViewportSize({ width, height });
        await page.waitForTimeout(140);
        const violations = await composer.evaluate(panel => {
          const bounds = panel.getBoundingClientRect();
          const min = matchMedia("(pointer: coarse)").matches ? 44 : 40;
          return [...panel.querySelectorAll(".attachment-page__composer-footer button, .dictation-bar button")]
            .filter(b => b.getClientRects().length).flatMap(b => {
              const r = b.getBoundingClientRect();
              return r.width < min || r.height < min || r.left < bounds.left - 1 || r.right > bounds.right + 1
                || r.bottom > bounds.bottom + 1 ? [[b.className, r.toJSON(), bounds.toJSON()]] : [];
            });
        });
        assert.deepEqual(violations, [], engine + " " + width + " " + JSON.stringify(violations));
      }
      for (const [zero, loud, value] of [[true, false, 0], [false, true, 1], [false, false, 0.5]]) {
        await page.evaluate(([zero, loud]) => Object.assign(voice, { zero, loud }), [zero, loud]);
        await page.waitForFunction(v => document.querySelector(".dictation-bar meter").value === v, value);
      }
      await page.evaluate(() => { voice.frozen = true; });
      await page.waitForFunction(() => document.querySelector(".dictation-bar meter").value === 0);
      await click(composer, "cancel");
      await page.evaluate(() => { voice.denied = true; });
      await click(composer, "mic");
      const dismiss = action(composer, "dismiss");
      await dismiss.waitFor();
      if (await page.evaluate(() => matchMedia("(pointer: coarse)").matches)) {
        const { width, height } = await dismiss.boundingBox();
        assert.deepEqual([width, height], [44, 44]);
      }
      await click(composer, "dismiss");
      return;
    }

    await composer.locator('input[type="file"]').setInputFiles({
      name: "context.txt", mimeType: "text/plain", buffer: Buffer.from("notes"),
    });
    const chip = composer.locator('.attachment-page__composer-chip[data-status="staged"]');
    await chip.waitFor();
    await field(composer).fill("HelloWorld");
    await select(composer, 5);
    await start(composer);
    assert.equal(await action(composer, "single").getAttribute("aria-pressed"), "true");
    assert.ok(await composer.locator(".attachment-page__composer-send").isDisabled());
    await field(composer).press("Control+Enter");
    await click(composer, "stop");
    await expectText(composer, "Hello spoken World");
    await clean();
    assert.equal(await field(composer).evaluate(t => t.selectionStart), 12);
    await page.waitForFunction(() => Object.keys(localStorage).some(k => k.includes("composer.draft") &&
      localStorage.getItem(k).includes("Hello spoken World")));
    await click(composer, "undo");
    await expectText(composer, "HelloWorld");
    assert.ok(await chip.isVisible(), "dictation must preserve staged files");
    // Text alone would fit. The serialized file path tips this over the
    // atomic frame limit and must leave the entire draft intact.
    await respond({ text: "x".repeat(262120) });
    await select(composer, 10);
    await start(composer);
    await click(composer, "stop");
    await action(composer, "accept").waitFor();
    assert.equal(await field(composer).inputValue(), "HelloWorld");
    assert.ok(await composer.locator(".attachment-page__composer-send").isDisabled());
    await click(composer, "discard");
    await chip.locator('[aria-label^="Remove "]').click();

    await start(composer);
    await openNotes();
    await action(notes, "mic").waitFor();
    assert.equal(await page.evaluate(() => voice.tracks), 1, "desktop side-by-side editors remain accessible");
    await click(composer, "cancel");
    for (const host of [composer, notes]) {
      await field(host).fill("One old three");
      await select(host, 4, 7);
      await start(host);
      await click(host, "stop");
      await expectText(host, "One spoken three");
      await field(host).press("Control+z");
      await expectText(host, "One old three");

      await select(host, 4, 7);
      await respond({ text: "" });
      await settle();
      const before = await field(host).boundingBox();
      await start(host);
      await click(host, "stop");
      const pill = action(host, "pill");
      await pill.waitFor();
      await settle();
      assert.deepEqual(await field(host).boundingBox(), before, "silent Single did not shift editor");
      assert.ok(await pill.evaluate(el => el.innerText.trim() === "No speech detected"
        && el.tabIndex === -1 && getComputedStyle(el).pointerEvents === "none"));
      assert.ok(await action(host, "dismiss").isHidden() && await action(host, "details").isHidden());
      assert.equal(await field(host).inputValue(), "One old three");
      assert.deepEqual(await field(host).evaluate(t => [t.selectionStart, t.selectionEnd]), [4, 7]);
      const started = Date.now();
      await pill.waitFor({ state: "hidden", timeout: 5000 });
      assert.ok(Date.now() - started > 3500, "4s notice");
      assert.deepEqual(await field(host).boundingBox(), before, "dismissal did not shift editor");
      assert.equal(await action(host, "status").textContent(), "No speech detected");

      await respond({ text: "dictated", hold: true });
      await start(host);
      await click(host, "stop");
      await page.waitForFunction(() => !!voice.release);
      await field(host).fill("manual");
      await page.evaluate(() => voice.release());
      await action(host, "accept").waitFor();
      assert.equal(await field(host).inputValue(), "manual");
      // Exercise the non-focused setRangeText path with explicit recovery.
      await field(host).blur();
      await click(host, "accept");
      await expectText(host, "manual dictated");
      if (host === notes) {
        await page.waitForFunction(() => localStorage.getItem("persea-notes-drafts-v1")?.includes("manual dictated"));
      }
      await click(host, "undo");
      await expectText(host, "manual");

      await respond({ text: "changed", hold: true });
      await start(host);
      await click(host, "stop");
      await page.waitForFunction(() => !!voice.release);
      await select(host, 0, 3);
      await page.evaluate(() => voice.release());
      await click(host, "discard");
      await expectText(host, "manual");

      await field(host).fill("one four");
      await select(host, 3);
      await respond({ text: "two" }, { text: "three" });
      await start(host);
      await click(host, "live");
      for (const expected of ["one two four", "one two three four"]) {
        await page.evaluate(() => { voice.loud = true; });
        await page.waitForTimeout(400);
        await page.evaluate(() => { voice.loud = false; });
        await expectText(host, expected);
      }
      await click(host, "stop");
      await clean();
      assert.equal(await page.evaluate(() => voice.concurrent), 1);
      assert.ok(await action(host, "badge").isVisible());
      assert.equal(await action(host, "badge").textContent(), "LIVE");
      assert.equal(await action(host, "mic").getAttribute("title"), "Dictate (Live)");
      assert.equal(await action(host, "mic").getAttribute("aria-label"), "Dictate (Live)");
      await start(host);
      await click(host, "single");
      await click(host, "cancel");
    }

    await page.waitForFunction(() => document.querySelector(".persea-notes__status")?.textContent === "Saved");
    assert.ok((await snapshot()).counters.notePuts > 0);
    await start(composer);
    await start(notes);
    await start(composer);
    await field(composer).press("Escape");
    await clean();
    assert.ok(await composer.isVisible());
    assert.equal(await page.evaluate(() => voice.peak), 1);

    await start(notes);
    await page.locator(".persea-notes__preview-toggle").click();
    await clean();
    assert.ok(await action(notes, "mic").isHidden());
    await page.locator(".persea-notes__preview-toggle").click();
    await start(notes);
    await page.locator(".persea-notes__new").click();
    await clean();
    await late(notes, () => page.locator(".persea-notes__tab").first().click());
    await late(notes, () => page.locator(".persea-notes__close").click());
    await page.locator(".persea-unified-notes").click();
    await start(notes);
    await page.locator(".persea-notes__close").click();
    await clean();

    await start(composer);
    await page.evaluate(() => voice.track.dispatchEvent(new Event("ended")));
    await clean();
    await action(composer, "accept").waitFor();
    assert.match(await action(composer, "status").textContent(), /disconnected/);
    await click(composer, "discard");
    await page.evaluate(() => { voice.denied = true; });
    await click(composer, "mic");
    await action(composer, "dismiss").waitFor();
    assert.match(await action(composer, "status").textContent(), /Microphone blocked/);
    await clean();
    await page.evaluate(() => { voice.denied = false; voice.waitPermission = true; });
    await click(composer, "mic");
    await page.waitForFunction(() => !!voice.grant);
    await click(composer, "cancel");
    await page.evaluate(() => { voice.waitPermission = false; voice.grant(); });
    await clean();

    await respond({ status: 413, code: "audio_too_large" }, { status: 413, code: "audio_too_large" });
    await start(composer);
    await click(composer, "stop");
    await action(composer, "again").waitFor();
    assert.ok(await action(composer, "retry").isHidden());
    await click(composer, "again");
    await click(composer, "stop");
    await action(composer, "again").waitFor();
    assert.equal(await action(composer, "discard").textContent(), "Dismiss");
    await click(composer, "discard");
    await respond({ status: 429, code: "transcription_busy", wait: 60 });
    await start(composer);
    await click(composer, "stop");
    await action(composer, "countdown").waitFor();
    assert.match(await action(composer, "countdown").textContent(), /Retry in (60|59)s. Audio expires in (90|89)s/);
    await click(composer, "discard");
    for (const [status, code] of [[429, "transcription_busy"], [503, "transcription_unavailable"]]) {
      await respond({ status, code }, { text: "retry" });
      await field(composer).fill("manual");
      await start(composer);
      await click(composer, "stop");
      await action(composer, "retry").waitFor();
      assert.ok(await action(composer, "retry").isDisabled());
      await click(composer, "retry");
      await expectText(composer, "manual retry");
    }
    const before = (await snapshot()).counters.csrf;
    await respond({ status: 403 }, { text: "refreshed" });
    await start(composer);
    await click(composer, "stop");
    await expectText(composer, "manual retry refreshed");
    assert.equal((await snapshot()).counters.csrf, before + 1);
    assert.deepEqual(await page.evaluate(() => voice.policies.slice(-2)), ["local", "local"]);

    await start(composer);
    await page.getByRole("button", { name: "Hide composer", exact: true }).first().click();
    await clean();
    await page.getByRole("button", { name: "Open composer" }).first().click();
    await late(composer, () => page.getByRole("button", { name: "Hide composer", exact: true }).first().click());
    await page.getByRole("button", { name: "Open composer" }).first().click();
    await late(composer, async () => {
      await page.locator(".persea-unified-tag").click();
      await page.locator('.persea-session-switcher__row[aria-label="Switch to beta"]').click();
      await composer.waitFor({ state: "hidden" });
    });
    assert.equal(await field(composer).inputValue(), "");
    assert.deepEqual((await snapshot()).attachments.flatMap(a => a.inputs), [], "dictation sent terminal input");
    assert.equal(await page.evaluate(() => voice.constraints.audio.channelCount.ideal), 1);
    const format = await page.evaluate(() => voice.formats[0]);
    assert.deepEqual(format, {
      chromium: { mimeType: "audio/webm;codecs=opus", audioBitsPerSecond: 32000 },
      firefox: { mimeType: "audio/ogg;codecs=opus", audioBitsPerSecond: 32000 },
      webkit: { mimeType: "audio/mp4;codecs=mp4a.40.2" },
    }[engine]);
    console.log(engine + " dictation passed");
  } catch (error) {
    console.error(engine, await page.evaluate(() => ({
      body: document.body.innerText.slice(-520), tracks: voice.tracks, clips: voice.clips, clock: voice.source?.currentTime,
      screen: [screen.width, screen.height, matchMedia("(pointer: coarse)").matches],
      fields: [...document.querySelectorAll("textarea")].map(t => t.value.slice(-60)),
    })).catch(() => null), issues);
    throw error;
  } finally {
    assert.deepEqual(await page.evaluate(() => voice.violations), []);
    assert.deepEqual(issues, []);
    await noDelivery();
  }
}

function scenarios() {
  if (process.argv.includes("--codecs")) {
    return ["audio/webm", "audio/ogg", "audio/mp4"].map(type => ({
      mode: "codecs", capability: { ...speech, media_types: [type] }, label: type,
    }));
  }
  // Start the long gesture, geometry and silence sequences first. Short
  // cases at the end let the faster worker pick up more of the queue.
  const remote = { ...speech, remote: true };
  const local = (...modes) => modes.map(mode => ({ mode, capability: speech }));
  return [
    ...local("terminal", "quick-split", "notices", "phone-geometry", "workspace",
      "resilience", "workspace-offline", "recovery", "append", "offline", "geometry"),
    { mode: "budgets", capability: remote },
    ...local("limits", "queue", "wake", "quick-solo-touch", "keyboard", "policy-offline", "pending"),
    { mode: "details", capability: remote },
    ...local("phone", "mobile", "images", "timers", "policy", "ownership", "drawers",
      "lease", "404", "405", "touch", "more", "fallback", "guard", "double",
      "other-tab", "rapid", "lease-held"),
    { mode: "terminal", capability: remote, label: "remote" },
    { mode: "terminal", capability: undefined, label: "disabled" },
  ];
}

// Real-time 350 ms swap-guard / rapid-tap regressions run uncontended so a
// sibling worker on a 2-vCPU CI runner cannot delay the stray tap past 350 ms.
const SERIAL_TIMING_MODES = new Set(["double", "guard", "rapid", "pending", "more", "fallback", "limits"]);

async function main() {
  const workers = Number(process.env.PERSEA_DICTATION_WORKERS ?? 2);
  assert.ok(workers === 1 || workers === 2, "PERSEA_DICTATION_WORKERS must be 1 or 2");
  for (const engine of (process.env.PERSEA_DICTATION_ENGINE || "chromium").split(" ")) {
    const browser = await playwright[engine].launch(engine === "chromium"
      ? { executablePath: require("./browser_path.cjs")(), args: ["--no-sandbox"] } : {});
    try {
      const all = scenarios();
      const parallelQueue = workers > 1 ? all.filter(item => !SERIAL_TIMING_MODES.has(item.mode)) : all.slice();
      const serialQueue = workers > 1 ? all.filter(item => SERIAL_TIMING_MODES.has(item.mode)) : [];
      const errors = [];
      const runQueue = (queue) => async tlsMaterial => {
        while (queue.length) {
          const item = queue.shift();
          const name = engine + " dictation " + (item.label ?? item.mode);
          const start = performance.now();
          try {
            await scenario(browser, engine, tlsMaterial, item);
          } catch (cause) {
            errors.push(new Error(name, { cause }));
            continue;
          }
          console.log(`PASS ${name} ${((performance.now() - start) / 1000).toFixed(1)}s`);
        }
      };
      // A failure must not close the shared browser under another worker.
      const results = await Promise.allSettled(
        Array.from({ length: Math.min(workers, Math.max(1, parallelQueue.length)) }, () => withWorkspaceTLS(runQueue(parallelQueue))),
      );
      for (const result of results) if (result.status === "rejected") errors.push(result.reason);
      if (serialQueue.length) {
        const serialResult = await Promise.allSettled([withWorkspaceTLS(runQueue(serialQueue))]);
        if (serialResult[0].status === "rejected") errors.push(serialResult[0].reason);
      }
      if (errors.length) throw new AggregateError(errors, engine + " dictation failed");
    } finally { await browser.close(); }
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
