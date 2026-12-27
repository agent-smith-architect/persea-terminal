"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const playwright = require(process.env.PERSEA_PLAYWRIGHT_MODULE || "playwright");
const { startWorkspaceFixture } = require("./workspace_fixture.cjs");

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
  Object.defineProperty(navigator, "mediaDevices", { value: {
    async getUserMedia(constraints) {
      mock.constraints = constraints;
      if (mock.denied) throw new DOMException("denied", "NotAllowedError");
      if (mock.waitPermission) await new Promise(resolve => { mock.grant = resolve; });
      mock.peak = Math.max(mock.peak, ++mock.tracks);
      const track = new EventTarget();
      track.stop = () => { mock.tracks--; };
      mock.track = track;
      return { getTracks: () => [track] };
    },
  } });
  window.AudioContext = class {
    constructor() { mock.contexts++; }
    createMediaStreamSource() { return { connect() {} }; }
    createAnalyser() {
      return { getFloatTimeDomainData(samples) { samples.fill(mock.loud ? 0.2 : 0); } };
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
    stop() {
      this.state = "inactive";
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
    if (url !== "/api/transcriptions") return realFetch(url, init);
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

async function scenario(browser, engine, capability, mode = "terminal") {
  const fixture = await startWorkspaceFixture(path.resolve(__dirname, ".."), {
    tls: true, sessions: ["alpha", "beta"], speechToText: capability,
  });
  const context = await browser.newContext({
    ignoreHTTPSErrors: true, baseURL: fixture.origin, viewport: mode === "phone" ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    ...(mode === "phone" ? { screen: { width: 390, height: 844 } } : {}),
    hasTouch: mode === "touch" || mode === "phone", reducedMotion: mode === "touch" ? "reduce" : "no-preference",
  });
  const page = await context.newPage();
  const issues = [];
  page.on("console", m => issues.push(m.type() + ": " + m.text()));
  page.on("pageerror", e => issues.push(String(e)));
  page.setDefaultTimeout(7500);
  await page.addInitScript(mode === "codecs" ? installSyntheticSource : installMedia, engine);
  const api = context.request;
  const snapshot = async () => (await api.get("/__fixture/control")).json();
  const composer = page.locator(".attachment-page__composer");
  const notes = page.locator(".persea-notes-drawer");
  const field = host => host.locator(".attachment-page__composer-textarea, .persea-notes__editor");
  const action = (host, name) => host.locator(".dictation-" + name);
  const click = async (host, name) => action(host, name).click();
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
    if (mode === "workspace") {
      const tree = { kind: "split", direction: "row", weights: [50, 50],
        children: ["alpha", "beta"].map(name => ({
          kind: "leaf", session: { realm: "local", server: "private", name }, on_missing: "offer",
        })) };
      await api.post("/__fixture/control", { data: { workspace: { name: "Dictate", tree }, canCreateEphemeral: true } });
      await api.post("/__fixture/control", { data: { workspace: { name: "Other", tree } } });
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
      await start(alpha);
      assert.ok(await action(beta, "stop").isHidden());
      await start(beta);
      assert.ok(await action(alpha, "stop").isHidden());
      assert.equal(await beta.getAttribute("data-ws-designated"), "true");
      await beta.locator(".persea-unified-tag").click();
      await beta.locator(".persea-unified-identity__sleep-btn").click();
      await clean();
      await alpha.locator(".xterm-screen").click();
      await start(alpha);
      await page.locator(".ws-workspace-quick-shell").click();
      const quick = page.locator(".persea-quick-shell");
      await quick.locator(".xterm-rows").waitFor();
      await open(quick);
      assert.equal(await page.evaluate(() => voice.peak), 1);
      await page.locator(".ws-workspace-quick-shell").click();
      await clean();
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
    if (mode === "ownership") {
      const modeChange = async setMode => {
        await api.post("/__fixture/control", { data: { session: "alpha", setMode } });
        await page.waitForFunction(disabled => document.querySelector(".dictation-mic").disabled === disabled, setMode === "OBSERVE");
      };
      await cancelOn(composer, () => modeChange("OBSERVE"), () => modeChange("CONTROL"));
      await cancelOn(composer, () => composer.evaluate(el => { el.parentElement.inert = true; }),
        () => composer.evaluate(el => { el.parentElement.inert = false; }));
      await late(composer, async () => {
        await api.post("/__fixture/control", { data: { session: "alpha", closeLive: "browser_liveness" } });
        await page.waitForFunction(() => voice.signal.aborted);
      });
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
          const lowContrast = await action(host, "single").evaluate(button => {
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
            const shell = button.closest(".persea-unified-terminal") ?? document.body;
            const key = shell === document.body ? "perseaTheme" : "theme";
            const initial = shell.dataset[key];
            const failures = [];
            for (const theme of ["default", "persea-midnight", "rose-pine", "rose-pine-dawn", "solarized-dark",
              "gruvbox-dark", "one-dark", "dracula", "catppuccin-mocha"]) {
              shell.dataset[key] = theme;
              const style = getComputedStyle(button);
              const fg = luminance(style.color);
              const bg = luminance(style.backgroundColor);
              const ratio = (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
              if (ratio < 4.5) failures.push({ theme, ratio });
            }
            if (initial === undefined) delete shell.dataset[key];
            else shell.dataset[key] = initial;
            return failures;
          });
          assert.deepEqual(lowContrast, [], "selected mode must meet WCAG AA");
        }
        await page.keyboard.press("Tab");
        await focused(action(host, "cancel"));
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
        await page.keyboard.press("Tab");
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
      assert.equal(await composer.locator("meter").evaluate(m => m.value), 0.5);
      await click(composer, "cancel");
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
      await start(host);
      await click(host, "stop");
      await action(host, "dismiss").waitFor();
      assert.equal(await field(host).inputValue(), "One old three");
      assert.deepEqual(await field(host).evaluate(t => [t.selectionStart, t.selectionEnd]), [4, 7]);
      await click(host, "dismiss");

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
    assert.match(await action(composer, "status").textContent(), /disconnected/);
    await page.evaluate(() => { voice.denied = true; });
    await click(composer, "mic");
    await action(composer, "dismiss").waitFor();
    assert.match(await action(composer, "status").textContent(), /permission denied/);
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

    const hide = () => page.evaluate(() => {
      Object.defineProperty(document, "hidden", { configurable: true, value: true });
      document.dispatchEvent(new Event("visibilitychange"));
      delete document.hidden;
    });
    await start(composer);
    await hide();
    await clean();
    await late(composer, hide);
    await start(composer);
    await composer.locator(".attachment-page__composer-close").click();
    await clean();
    await page.getByRole("button", { name: "Open composer" }).first().click();
    await late(composer, () => composer.locator(".attachment-page__composer-close").click());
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
    try {
      assert.deepEqual(await page.evaluate(() => voice.violations), []);
      assert.deepEqual(issues, []);
    } finally {
      await context.close();
      await fixture.close();
    }
  }
}

async function main() {
  for (const engine of (process.env.PERSEA_DICTATION_ENGINE || "chromium").split(" ")) {
    const browser = await playwright[engine].launch(engine === "chromium"
      ? { executablePath: require("./browser_path.cjs")(), args: ["--no-sandbox"] } : {});
    try {
      if (process.argv.includes("--codecs")) {
        for (const type of ["audio/webm", "audio/ogg", "audio/mp4"]) {
          await scenario(browser, engine, { ...speech, media_types: [type] }, "codecs");
        }
        continue;
      }
      await scenario(browser, engine);
      await scenario(browser, engine, { ...speech, remote: true });
      await scenario(browser, engine, speech, "touch");
      await scenario(browser, engine, speech, "workspace");
      await scenario(browser, engine, speech, "ownership");
      await scenario(browser, engine, speech, "mobile");
      await scenario(browser, engine, speech, "phone");
      await scenario(browser, engine, speech, "keyboard");
      await scenario(browser, engine, speech, "limits");
      await scenario(browser, engine, speech);
    } finally { await browser.close(); }
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
