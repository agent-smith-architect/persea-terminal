"use strict";

// Workspace fixture: an in-process front door + unified broker double
// hosting N SESSIONS, each with its own one-time handles, control lease,
// takeover offers, source binding, journal output, and broker automaton. The
// reopen fixture (unified_reopen_fixture.cjs) models one session; this one
// reproduces the same front-door semantics per session so the workspace runtime gate can
// drive the REAL bundled /workspace document against six independent
// attachments and inject per-session outcomes: adoptable, missing, blocked
// projections, a foreign lease holder (lease_held → takeover), typed
// subscriber closes, silent transport drops, expired bindings, a killed
// session replaced by a same-name successor, and one-shot 429s per path.
//
// Documents carry the exact CSP shape the front sends: the nonce'd base policy
// on every document, plus `style-src-attr 'unsafe-inline'` only for the exact
// `/terminal?engine=unified-dev` and `/workspace?engine=unified-dev` keys.

const crypto = require("crypto");
const childProcess = require("child_process");
const fs = require("fs");
const http = require("http");
const https = require("https");
const os = require("os");
const path = require("path");
const { Socket, subprotocols, cookieCSRF, createSnippetStore, readJSON, token, WS_GUID, LIVENESS_PREFIX, REFUSAL_PREFIX, PLAYWRIGHT_SCREENSHOT_STYLE_HASH, attachFlow } = require("./unified_reopen_fixture.cjs");
const { createStagedFiles } = require("./staged_files_fixture.cjs");

const STYLE_NONCE = "BBBBBBBBBBBBBBBBBBBBBB";
const CSRF_TOKEN = "wwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwww";
const BASE_CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'nonce-" + STYLE_NONCE
  + "'; connect-src 'self'; img-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";
const ATTRIBUTE_CSP = BASE_CSP + "; style-src-attr 'unsafe-inline'";
const REALM = "local";
const SERVER = "private";

function authorityFor(sessionId, created, bootId = "boot-workspace", serverPid = 42, serverStart = 100) {
  return Object.freeze({
    realm: REALM, server: SERVER, uid: 1000, selector_kind: "socket_path", selector_value: "/tmp/private.sock",
    boot_id: bootId, server_pid: serverPid, server_start: serverStart, session_id: sessionId, session_created: created,
  });
}

// The client's authorityKey (dashboard.ts) for a fixture authority, so a gate
// can name the incarnation key a pane must pin.
function draftScopeFor(authority) {
  return JSON.stringify([
    authority.realm, authority.server, authority.selector_kind, authority.selector_value, authority.boot_id, authority.session_id,
    authority.uid, authority.server_pid, authority.server_start, authority.session_created,
  ]);
}

function hermeticTLS() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "persea-workspace-tls-"));
  try {
    return generateTLS(dir);
  } catch (error) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}

function generateTLS(dir) {
  const keyPath = path.join(dir, "key.pem");
  const certPath = path.join(dir, "cert.pem");
  const result = childProcess.spawnSync("openssl", [
    "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", keyPath, "-out", certPath,
    "-days", "1", "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1",
  ], { stdio: ["ignore", "ignore", "pipe"] });
  if (result.status !== 0) throw new Error(`workspace TLS material could not be generated: ${String(result.stderr).slice(-400)}`);
  return { dir, key: fs.readFileSync(keyPath, "utf8"), cert: fs.readFileSync(certPath, "utf8") };
}

// Only the immutable PEM strings cross fixture boundaries. Each worker
// owns its directory until the last server using that pair has closed.
async function withWorkspaceTLS(run) {
  const { dir, key, cert } = hermeticTLS();
  try {
    return await run(Object.freeze({ key, cert }));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function startWorkspaceFixture(ui, options = {}) {
  // As in the unified fixture, a test that takes screenshots may authorize
  // only Playwright WebKit's no-op screenshot style, so the capture itself is
  // not reported as a CSP violation. Without the option the policy is exact.
  const baseCSP = options.playwrightScreenshotStyle
    ? BASE_CSP.replace("; connect-src", ` ${PLAYWRIGHT_SCREENSHOT_STYLE_HASH}; connect-src`)
    : BASE_CSP;
  const attributeCSP = baseCSP + "; style-src-attr 'unsafe-inline'";
  const index = fs.readFileSync(path.join(ui, "dist/index.html"), "utf8").replace("__PERSEA_STYLE_NONCE__", STYLE_NONCE);
  const files = {
    "/app.js": { file: path.join(ui, "dist/app.js"), type: "text/javascript" },
    "/liveness-worker.js": { file: path.join(ui, "dist/liveness-worker.js"), type: "text/javascript" },
    "/syntax-worker.js": { file: path.join(ui, "dist/syntax-worker.js"), type: "text/javascript" },
    "/mermaid-worker.js": { file: path.join(ui, "dist/mermaid-worker.js"), type: "text/javascript" },
    "/math-worker.js": { file: path.join(ui, "dist/math-worker.js"), type: "text/javascript" },
    "/app.css": { file: path.join(ui, "dist/app.css"), type: "text/css" },
    "/xterm.css": { file: path.join(ui, "dist/xterm.css"), type: "text/css" },
    // session memory installable shell. index.html links these, so a fixture that does not
    // serve them makes the page 404 assets the front door always has
    // (`requiredBundleFiles` refuses to start a release without them). Same paths,
    // same media types.
    "/manifest.webmanifest": { file: path.join(ui, "dist/manifest.webmanifest"), type: "application/manifest+json" },
    "/icon-192.png": { file: path.join(ui, "dist/icon-192.png"), type: "image/png" },
    "/icon-512.png": { file: path.join(ui, "dist/icon-512.png"), type: "image/png" },
    "/apple-touch-icon.png": { file: path.join(ui, "dist/apple-touch-icon.png"), type: "image/png" },
  };
  const fontsDir = path.join(ui, "dist/fonts");
  if (fs.existsSync(fontsDir)) {
    for (const entry of fs.readdirSync(fontsDir)) {
      if (entry.endsWith(".woff2")) {
        files[`/fonts/${entry}`] = { file: path.join(fontsDir, entry), type: "font/woff2" };
      }
    }
  }
  // Optional extra documents (a harness page) served with the document CSP.
  const extraDocuments = options.documents || {};

  let nextSessionSerial = 0;
  let nextAttachmentId = 0;
  const state = {
    bootId: "boot-workspace",
    serverPid: 42,
    serverStart: 100,
    sessions: new Map(),        // name -> session record
    workspaces: new Map(),      // normalized name -> durable workspace record
    handles: new Map(),         // handle -> { purpose, consumed, session }
    offers: new Map(),          // losing handle -> { used, session }
    takeoverClaims: [],         // exact offer/source presented to takeover
    adoptionBodies: [],         // exact /api/session-adoptions JSON bodies
    attachments: [],            // per WebSocket attachment
    rateLimits: [],             // one-shot 429s: { path, session?, remaining }
    preferences: { version: 1, theme: "default", font_size: null, composer_font_size: 11, terminal_position: "top-center", terminal_font: "persea-mono", default_session: null, new_session_size: { mode: "server" }, start_workspace_id: null, agent_commands: null, revision: 0, stored: false, available: true },
    preferencesCorrupt: false,
    sessionCreateLog: [],
    counters: { documents: 0, inventory: 0, csrf: 0, workspaceReads: 0, workspaceWrites: 0, handleRequests: 0, takeovers: 0, adoptions: 0, refits: 0, websockets: 0, replays: 0, sessionsCreated: 0, favicon: 0, requests: 0, preferencesGet: 0, preferencesPut: 0, ephemeralDiscoveries: 0, ephemeralHandlesMinted: 0, previews: 0, notePuts: 0, noteMutates: 0, noteAssetPuts: 0, noteAssetGets: 0 },
    requestsByPath: {},
    holdInventoryMs: 0,
    holdWorkspaceWriteMs: 0,
    holdWorkspaceWrite: false,
    heldWorkspaceWriteResolvers: [],
    holdWorkspaceListMs: 0,
    holdWorkspaceList: false,
    heldWorkspaceListResolvers: [],
    workspaceWriteLog: [],
  };

  function makeSession(name, patch = {}) {
    nextSessionSerial += 1;
    const sessionId = `$${nextSessionSerial}`;
    const session = {
      name,
      sessionId,
      authority: authorityFor(sessionId, 200 + nextSessionSerial, state.bootId, state.serverPid, state.serverStart),
      // open | adoptable | missing | blocked_alt_screen | blocked_multi_pane | blocked_multi_window | blocked_foreign_server | slots_exhausted | unavailable
      projection: "open",
      detail: null,
      adopted: true,
      // The foreign lease holder: another device's live attachment. A newcomer is refused lease_held and takes over.
      foreignHolder: false,
      lease: null,             // { attachment: id } | { foreign: true }
      bindings: new Set(),
      source: token(),
      columns: 80,
      rows: 24,
      output: [],              // journal: every LIVE payload, so a reattach replays snapshot+tail
      holdPrepareMs: 0,
      holdModeMs: 0,
      holdTakeoverMs: 0,
      holdHandleMs: 0,
      holdAdoptionMs: 0,
      holdLeaseRefusalMs: 0,
      replayFocusReporting: false,
      closeOnAttach: "",       // one-shot: close the next attachment right after upgrade with this reason
      displacedForeign: 0,
      created: false,
      resumeSupported: false,
      stream: `AAAAAAAAAAAAAAAAAAAAAAAAA${String.fromCharCode(65 + (nextSessionSerial % 26))}`,
      streamLog: [],           // [{ seq, startOffset, endOffset, data: Buffer }]
      streamSeq: 0,
      streamOffset: 0,
      previewRows: null,
      previewAnsiRows: null,
      previewError: null,
      holdPreviewMs: 0,
      aliases: [],
      ...patch,
    };
    state.sessions.set(name, session);
    return session;
  }

  function reset(names) {
    for (const attachment of state.attachments) if (attachment.socket && !attachment.socket.closed) attachment.socket.close(1000, "fixture_reset");
    state.bootId = "boot-workspace";
    state.serverPid = 42;
    state.serverStart = 100;
    state.sessions.clear();
    state.handles.clear();
    state.offers.clear();
    state.workspaces.clear();
    state.takeoverClaims = [];
    state.adoptionBodies = [];
    state.attachments = [];
    state.rateLimits = [];
    for (const key of Object.keys(state.counters)) state.counters[key] = 0;
    state.requestsByPath = {};
    state.preferences = { version: 1, theme: "default", font_size: null, composer_font_size: 11, terminal_position: "top-center", terminal_font: "persea-mono", default_session: null, new_session_size: { mode: "server" }, start_workspace_id: null, agent_commands: null, revision: 0, stored: false, available: true };
    state.preferencesCorrupt = false;
    state.sessionCreateLog = [];
    state.usageGauge = false;
    state.usagePayload = { enabled: false, generated_at: new Date().toISOString(), providers: [] };
    state.fileBrowserRealms = [];
    state.fileBrowserData = null;
    state.reviewRealms = [];
    state.reviewDocs = new Map();
    state.noteRealms = [];
    state.notesRoot = "/var/lib/persea-terminal-notes";
    state.speechToText = options.speechToText;
    state.speechPolicies = [];
    state.noteImageMaxBytes = 10 * 1024 * 1024;
    state.noteDocs = new Map(); // `${realm}/${name}` -> { realm, name, path, title, content, sha256, mtime_ms }
    state.noteTrash = new Map(); // `${realm}/${trashId}` -> { ...doc, trashId, deletedAt }
    state.noteAssets = new Map(); // `${realm}/${name}` -> { mime, bytes }
    state.imageStaging = false;
    state.canCreateEphemeral = false;
    state.inventoryScopes = true;
    state.ephemeralListFault = false;
    state.ephemeralCreateError = "";
    state.holdEphemeralCreateMs = 0;
    state.holdEphemeralCreate = false;
    for (const resolve of state.heldEphemeralCreateResolvers || []) resolve();
    state.heldEphemeralCreateResolvers = [];
    state.holdEphemeralDiscoverMs = 0;
    state.ephemeralDetachedTtlSeconds = 0;
    state.ephemeralShells = new Map();
    state.ephemeralCreateLog = [];
    state.ephemeralScrapLog = [];
    state.agentRecords = [];
    state.agentDetailFault = false;
    state.agentPatchLog = [];
    state.agentPatchFaults = [];
    state.aliasLog = [];
    state.aliasError = "";
    state.renameLog = [];
    state.promoteLog = [];
    state.holdPromote = false;
    state.promoteFull = false;
    for (const resolve of state.heldPromoteResolvers || []) resolve();
    state.heldPromoteResolvers = [];
    snippets.reset();
    state.holdInventoryMs = 0;
    state.holdWorkspaceWriteMs = 0;
    state.holdWorkspaceWrite = false;
    for (const resolve of state.heldWorkspaceWriteResolvers) resolve();
    state.heldWorkspaceWriteResolvers = [];
    state.holdWorkspaceListMs = 0;
    state.holdWorkspaceList = false;
    for (const resolve of state.heldWorkspaceListResolvers) resolve();
    state.heldWorkspaceListResolvers = [];
    state.workspaceWriteLog = [];
    for (const name of names) makeSession(name);
  }
  // The /api/snippets store double (clipboard): ONE store for the whole document,
  // exactly as the front door holds one global store for the operator.
  const snippets = createSnippetStore(CSRF_TOKEN);
  reset(options.sessions || ["ws01", "ws02", "ws03", "ws04", "ws05", "ws06"]);

  function workspaceWire(name, tree, prior, meta) {
    const now = "2026-08-28T00:00:00Z";
    const description = meta && meta.description !== undefined ? meta.description : (prior?.description ?? "");
    const tags = meta && Array.isArray(meta.tags) ? meta.tags : (prior?.tags ?? []);
    return {
      workspace_id: prior ? prior.workspace_id : crypto.createHash("sha256").update(`workspace:${name}`).digest("hex").slice(0, 32),
      name, normalized_name: name.toLowerCase(), revision: prior ? prior.revision + 1 : 1,
      created_at: prior ? prior.created_at : now, updated_at: now, tree,
      ...(description ? { description } : {}),
      ...(tags.length > 0 ? { tags } : {}),
    };
  }

  function putWorkspace(name, tree, meta) {
    const normalized = name.toLowerCase();
    const record = workspaceWire(name, tree, state.workspaces.get(normalized), meta);
    state.workspaces.set(normalized, record);
    return record;
  }

  let inventoryResponses = 0;
  const mint = (purpose, session, mintedBy, extra = {}) => {
    const handle = token();
    state.handles.set(handle, { purpose, consumed: false, session: session.name, sessionId: session.sessionId, mintedBy, ...extra });
    return handle;
  };

  const inventory = () => {
    inventoryResponses += 1;
    const mintedBy = `inventory#${inventoryResponses}`;
    const sessions = [];
    const aliases = [];
    for (const session of state.sessions.values()) {
      if (session.projection === "missing" || session.ephemeral) continue;
      if (Array.isArray(session.aliases)) {
        for (const a of session.aliases) {
          aliases.push({
            session_incarnation: session.authority,
            realm: REALM,
            server: SERVER,
            session_name: session.name,
            ...a,
          });
        }
      }
      const unified = session.projection === "open" ? { state: "open", origin: "birth", ...(session.detail ? { detail: session.detail } : {}) }
        : session.projection === "adoptable" ? (session.adopted ? { state: "open", origin: "reconstructed", ...(session.detail ? { detail: session.detail } : {}) } : { state: "adoptable" })
          : { state: session.projection };
      sessions.push({
        handles: { alias: mint("alias", session, mintedBy), observe: mint("observe", session, mintedBy), control: mint("control", session, mintedBy) },
        realm: REALM, server: SERVER, server_status: "ok", session_id: session.sessionId, name: session.name,
        width: session.columns, height: session.rows, attached: session.lease ? 1 : 0, activity: 1_700_000_000 + nextSessionSerial,
        ...(session.panePath ? { pane_path: session.panePath } : {}),
        ...(session.agent ? { agent: session.agent, pane_command: session.agent.kind } : {}),
        authority: session.authority, unified,
      });
    }
    // As the front door does: only the shells that run an agent, and no handles.
    const ephemeralAgents = [...state.ephemeralShells.values()].filter((shell) => shell.agent).map((shell) => ({
      realm: REALM, server: SERVER, session_id: shell.sessionId, name: shell.name, authority: shell.authority,
      ...(shell.workspaceScope && state.inventoryScopes ? { workspace_scope: shell.workspaceScope } : {}),
      workspace_scope_known: state.inventoryScopes,
      output_activity: 1_700_000_000 + nextSessionSerial,
      pane_command: shell.agent.kind,
      ...(shell.panePath ? { pane_path: shell.panePath } : {}),
      agent: shell.agent,
    }));
    return {
      image_upload: state.imageStaging === true,
      handle_ttl_seconds: 120,
      realms: [{ name: REALM, display_name: "Local realm", servers: [{ label: SERVER, status: "ok", can_create: true, can_stage_images: state.imageStaging === true, ...(state.canCreateEphemeral ? { can_create_ephemeral: true } : {}), ...(ephemeralAgents.length ? { ephemeral_agents: ephemeralAgents } : {}), sessions }] }],
      aliases,
    };
  };

  const staged = createStagedFiles({
    authorized: (request) => request.headers["x-persea-csrf"] === CSRF_TOKEN && cookieCSRF(request) === CSRF_TOKEN,
    browserEnabled: (realm) => state.fileBrowserRealms.includes(realm),
  });

  const snapshot = () => ({
    counters: { ...state.counters, inventoryResponses },
    speechPolicies: state.speechPolicies,
    staged: staged.snapshot(),
    snippets: snippets.stats(),
    preferences: { ...state.preferences },
    requestsByPath: { ...state.requestsByPath },
    workspaces: [...state.workspaces.values()].map((record) => ({ ...record })),
    workspaceWriteLog: state.workspaceWriteLog.map((entry) => ({ ...entry })),
    heldWorkspaceWrites: state.heldWorkspaceWriteResolvers.length,
    heldWorkspaceLists: state.heldWorkspaceListResolvers.length,
    ephemeralShells: [...state.ephemeralShells.values()].map((s) => ({
      name: s.name, sessionId: s.sessionId, panePath: s.panePath || "", busyCommand: s.busyCommand || "",
      width: s.width, height: s.height, workspaceScope: s.workspaceScope || "", draftScope: draftScopeFor(s.authority),
      liveAttachments: state.attachments.filter((a) => a.sessionId === s.sessionId && a.socket && !a.socket.closed).length,
    })),
    ephemeralCreateLog: state.ephemeralCreateLog.slice(),
    ephemeralScrapLog: state.ephemeralScrapLog.slice(),
    promoteLog: state.promoteLog.slice(),
    heldPromotes: state.heldPromoteResolvers.length,
    aliasLog: state.aliasLog.slice(),
    renameLog: state.renameLog.slice(),
    agentPatchLog: state.agentPatchLog.slice(),
    sessionCreateLog: state.sessionCreateLog.slice(),
    adoptionBodies: state.adoptionBodies.slice(),
    sessions: [...state.sessions.values()].map((session) => ({
      name: session.name, sessionId: session.sessionId, draftScope: draftScopeFor(session.authority), projection: session.projection, detail: session.detail, adopted: session.adopted,
      leaseHeld: session.lease !== null, leaseAttachment: session.lease && session.lease.attachment ? session.lease.attachment : null, foreignHolder: session.foreignHolder,
      aliases: session.aliases, agent: session.agent, displacedForeign: session.displacedForeign, bindings: session.bindings.size, outputLines: session.output.length,
      created: session.created,
      handlesMinted: [...state.handles.values()].filter((entry) => entry.sessionId === session.sessionId).length,
      handlesConsumed: [...state.handles.values()].filter((entry) => entry.sessionId === session.sessionId && entry.consumed).length,
      consumedFrom: [...state.handles.values()].filter((entry) => entry.sessionId === session.sessionId && entry.consumed).map((entry) => entry.mintedBy),
      attachments: state.attachments.filter((attachment) => attachment.sessionId === session.sessionId).map((attachment) => attachment.id),
      liveAttachments: state.attachments.filter((attachment) => attachment.sessionId === session.sessionId && attachment.socket && !attachment.socket.closed).map((attachment) => attachment.id),
    })),
    attachments: state.attachments.map((attachment) => ({
      id: attachment.id, session: attachment.session, sessionId: attachment.sessionId, handlePurpose: attachment.handlePurpose, takeover: attachment.takeover, engine: attachment.engine,
      mode: attachment.mode, modeRequests: attachment.modeRequests.slice(), inputResumes: attachment.inputResumes || 0, mintedBy: attachment.mintedBy, source: attachment.source, frames: attachment.frames.slice(), inputs: attachment.inputs.slice(), closeReason: attachment.closeReason,
      live: attachment.socket ? !attachment.socket.closed : false, resizes: attachment.resizes || 0, refusals: attachment.refusals || 0,
      committed: attachment.committed, replayLines: attachment.replayLines,
      resumed: Boolean(attachment.resumed), resumeOffer: attachment.resumeOffer || null,
      offeredHandle: attachment.offeredHandle,
    })),
    handles: [...state.handles.entries()].map(([handle, entry]) => ({ handle, ...entry })),
    offers: [...state.offers.entries()].map(([handle, entry]) => ({ handle, ...entry })),
    takeoverClaims: state.takeoverClaims.map((entry) => ({ ...entry })),
  });

  const chargeRateLimit = (pathname, sessionName) => {
    const limit = state.rateLimits.find((entry) => entry.path === pathname && entry.remaining > 0 && (!entry.session || entry.session === sessionName));
    if (!limit) return false;
    limit.remaining -= 1;
    return true;
  };

  const appendStreamChunk = (session, buf) => {
    const startOffset = session.streamOffset;
    const endOffset = startOffset + buf.byteLength;
    session.streamSeq += 1;
    session.streamOffset = endOffset;
    const entry = { seq: session.streamSeq, startOffset, endOffset, data: buf };
    session.streamLog.push(entry);
    return entry;
  };

  const ensureSessionStreamInit = (session) => {
    if (session.streamSeq > 0) return;
    const initial = Buffer.from(
      (session.replayFocusReporting ? "\x1b[?1004h" : "")
      + `fixture-replay ${session.name}\r\n`
      + session.output.map((line) => `${line}\r\n`).join(""),
      "binary",
    );
    appendStreamChunk(session, initial);
  };

  const writeLive = (session, text) => {
    let seq;
    let offset;
    if (session.resumeSupported) {
      ensureSessionStreamInit(session);
      const entry = appendStreamChunk(session, Buffer.from(`${text}\r\n`, "binary"));
      seq = String(entry.seq);
      offset = String(entry.endOffset);
    }
    session.output.push(text);
    for (const attachment of state.attachments) {
      if (attachment.session === session.name && attachment.writeLive) attachment.writeLive(text, seq !== undefined ? { seq, offset } : undefined);
    }
  };

  const liveAgentSession = (handle) => [...state.sessions.values(), ...state.ephemeralShells.values()]
    .find((session) => session.agent && session.agent.handle === handle);
  // The registry's record of an agent that runs in a session or a quick shell.
  const liveAgentRecord = ({ name, agent, panePath, ephemeral }) => {
    const now = Math.floor(Date.now() / 1000);
    return {
      handle: agent.handle,
      realm: REALM,
      agent_id: agent.id || agent.handle,
      provider: { kind: agent.kind },
      status: "live",
      alias: agent.alias || "",
      description: agent.description || "",
      revision: String(agent.revision || 1),
      launch_cwd: agent.launch_cwd || panePath || "/srv/project",
      first_seen_at: agent.first_seen_at || now - 600,
      last_active_at: agent.last_active_at || now - 5,
      live: { state: agent.state || "idle", presence: agent.presence || "reported", server: SERVER, terminal: name, ...(ephemeral ? { ephemeral: true } : {}) },
      terminals: [{ realm: REALM, server: SERVER, name }],
    };
  };

  const handler = async (request, response) => {
    const url = new URL(request.url, "http://localhost");
    response.setHeader("Cache-Control", "no-store");
    if (url.pathname === "/__fixture/link-target" && request.method === "GET") {
      response.setHeader("Content-Type", "text/html; charset=utf-8");
      response.setHeader("Content-Security-Policy", "default-src 'none'");
      response.writeHead(200);
      response.end("<!doctype html><meta charset=\"utf-8\"><title>Link Target</title><main id=\"target\">ok</main>");
      return;
    }
    if (url.pathname !== "/__fixture/control" && await staged.handle(request, response, url)) return;
    if (url.pathname === "/__fixture/control") {
      if (request.method === "POST") {
        const input = (await readJSON(request)) || {};
        if (input.reset) reset(input.sessions || ["ws01", "ws02", "ws03", "ws04", "ws05", "ws06"]);
        if (input.workspace && typeof input.workspace.name === "string" && input.workspace.tree) putWorkspace(input.workspace.name, input.workspace.tree, input.workspace);
        if (typeof input.dropWorkspace === "string") state.workspaces.delete(input.dropWorkspace.toLowerCase());
        if (typeof input.holdInventoryMs === "number") state.holdInventoryMs = input.holdInventoryMs;
        if (typeof input.holdWorkspaceWriteMs === "number") state.holdWorkspaceWriteMs = input.holdWorkspaceWriteMs;
        if (typeof input.holdWorkspaceWrite === "boolean") state.holdWorkspaceWrite = input.holdWorkspaceWrite;
        if (input.releaseWorkspaceWrite) {
          state.holdWorkspaceWrite = false;
          const resolvers = state.heldWorkspaceWriteResolvers.splice(0);
          for (const resolve of resolvers) resolve();
        }
        if (typeof input.holdWorkspaceListMs === "number") state.holdWorkspaceListMs = input.holdWorkspaceListMs;
        if (typeof input.holdWorkspaceList === "boolean") state.holdWorkspaceList = input.holdWorkspaceList;
        if (input.releaseWorkspaceList) {
          state.holdWorkspaceList = false;
          const resolvers = state.heldWorkspaceListResolvers.splice(0);
          for (const resolve of resolvers) resolve();
        }
        if (input.clearWorkspaceWriteLog) state.workspaceWriteLog = [];
        if (typeof input.usageGauge === "boolean") state.usageGauge = input.usageGauge;
        if (input.usagePayload && typeof input.usagePayload === "object") state.usagePayload = input.usagePayload;
        if (typeof input.imageStaging === "boolean") state.imageStaging = input.imageStaging;
        staged.control(input);
        if (Array.isArray(input.fileBrowserRealms)) state.fileBrowserRealms = input.fileBrowserRealms.map(String);
        if (input.fileBrowserData && typeof input.fileBrowserData === "object") state.fileBrowserData = input.fileBrowserData;
        if (Array.isArray(input.reviewRealms)) state.reviewRealms = input.reviewRealms.map(String);
        if (input.clearReviews) state.reviewDocs.clear();
        if (Array.isArray(input.noteRealms)) state.noteRealms = input.noteRealms.map(String);
        if (typeof input.notesRoot === "string" && input.notesRoot.startsWith("/")) {
          state.notesRoot = input.notesRoot.replace(/\/+$/, "");
        }
        if ("speechToText" in input) state.speechToText = input.speechToText;
        if (typeof input.noteImageMaxBytes === "number") state.noteImageMaxBytes = input.noteImageMaxBytes;
        if (input.clearNotes) {
          state.noteDocs.clear();
          state.noteTrash.clear();
          state.noteAssets.clear();
        }
        if (input.deleteNote && typeof input.deleteNote === "object") {
          const { realm, name } = input.deleteNote;
          if (typeof realm === "string" && typeof name === "string") {
            state.noteDocs.delete(`${realm}/${name}`);
          }
        }
        if (input.seedNote && typeof input.seedNote === "object") {
          const { realm, name, content, title } = input.seedNote;
          if (typeof realm === "string" && typeof name === "string" && typeof content === "string") {
            const sha = crypto.createHash("sha256").update(content, "utf8").digest("hex");
            state.noteDocs.set(`${realm}/${name}`, {
              realm,
              name,
              path: `${state.notesRoot}/${realm}/${name}`,
              title: typeof title === "string" ? title : "",
              content,
              sha256: sha,
              mtime_ms: Date.now(),
            });
          }
        }
        if (input.seedNoteAsset && typeof input.seedNoteAsset === "object") {
          const { realm, name, mime, base64 } = input.seedNoteAsset;
          if (typeof realm === "string" && typeof name === "string" && typeof mime === "string" && typeof base64 === "string") {
            state.noteAssets.set(`${realm}/${name}`, { mime, bytes: Buffer.from(base64, "base64") });
          }
        }
        // Registry records of agents that ended.
        if (Array.isArray(input.agentRecords)) state.agentRecords = input.agentRecords;
        // Keep: a promotion that waits, and refusals of the steps that follow it.
        if (typeof input.holdPromote === "boolean") state.holdPromote = input.holdPromote;
        if (typeof input.promoteFull === "boolean") state.promoteFull = input.promoteFull;
        if (input.releasePromote) {
          state.holdPromote = false;
          for (const resolve of state.heldPromoteResolvers.splice(0)) resolve();
        }
        if (typeof input.aliasError === "string") state.aliasError = input.aliasError;
        if (typeof input.agentDetailFault === "boolean") state.agentDetailFault = input.agentDetailFault;
        // One for each coming PATCH: "revision" (it only moved on), "edited" (so did the note), or "error".
        if (Array.isArray(input.agentPatchFaults)) state.agentPatchFaults = input.agentPatchFaults.map(String);
        // Quick shells that already run: [{ name, workspaceScope?, agent? }].
        for (const { name, ...patch } of input.quickShells || []) {
          const shell = makeSession(name, { ephemeral: true, width: 120, height: 36, busyCommand: "", panePath: "/srv/project", output: [Buffer.from(`quick-shell ${name} ready\r\n`)], ...patch });
          state.ephemeralShells.set(shell.sessionId, shell);
        }
        // Agent occupants by session name; null removes one.
        if (input.agents && typeof input.agents === "object") {
          for (const [name, agent] of Object.entries(input.agents)) {
            for (const session of [...state.sessions.values(), ...state.ephemeralShells.values()]) {
              if (session.name === name) session.agent = agent || undefined;
            }
          }
        }
        if (typeof input.canCreateEphemeral === "boolean") state.canCreateEphemeral = input.canCreateEphemeral;
        // false: a broker of an earlier release, whose inventory does not say where a quick shell belongs.
        if (typeof input.inventoryScopes === "boolean") state.inventoryScopes = input.inventoryScopes;
        if (typeof input.ephemeralListFault === "boolean") state.ephemeralListFault = input.ephemeralListFault;
        if (typeof input.ephemeralCreateError === "string") state.ephemeralCreateError = input.ephemeralCreateError;
        if (typeof input.holdEphemeralCreateMs === "number") state.holdEphemeralCreateMs = input.holdEphemeralCreateMs;
        if (typeof input.holdEphemeralCreate === "boolean") state.holdEphemeralCreate = input.holdEphemeralCreate;
        if (input.releaseEphemeralCreate) {
          state.holdEphemeralCreate = false;
          for (const resolve of state.heldEphemeralCreateResolvers.splice(0)) resolve();
        }
        if (typeof input.holdEphemeralDiscoverMs === "number") state.holdEphemeralDiscoverMs = input.holdEphemeralDiscoverMs;
        if (typeof input.ephemeralDetachedTtlSeconds === "number") state.ephemeralDetachedTtlSeconds = input.ephemeralDetachedTtlSeconds;
        if (typeof input.ephemeralBusyCommand === "string") {
          const targetSession = typeof input.ephemeralBusySession === "string" ? input.ephemeralBusySession : "";
          for (const s of state.ephemeralShells.values()) {
            if (!targetSession || s.name === targetSession || s.sessionId === targetSession) {
              s.busyCommand = input.ephemeralBusyCommand;
            }
          }
        }
        if (input.clearEphemeralScope) {
          const targetSession = typeof input.clearEphemeralScope === "string" ? input.clearEphemeralScope : "";
          for (const s of state.ephemeralShells.values()) {
            if (!targetSession || s.name === targetSession || s.sessionId === targetSession) {
              s.workspaceScope = "";
            }
          }
        }
        if (input.ephemeralScopes && typeof input.ephemeralScopes === "object") {
          for (const [targetSession, nextScope] of Object.entries(input.ephemeralScopes)) {
            for (const s of state.ephemeralShells.values()) {
              if (s.name === targetSession || s.sessionId === targetSession) {
                s.workspaceScope = typeof nextScope === "string" ? nextScope : "";
              }
            }
          }
        }
        if (input.dropEphemeralSocket) {
          const reason = typeof input.dropEphemeralSocket === "string" ? input.dropEphemeralSocket : "browser_liveness";
          for (const s of state.ephemeralShells.values()) {
            s.bindings.clear();
            for (const attachment of state.attachments) {
              if (attachment.session === s.name && attachment.socket && !attachment.socket.closed) {
                attachment.close(1011, reason);
              }
            }
          }
        }
        // true ends every quick shell, a name only that one.
        if (input.killEphemeral) {
          for (const s of [...state.ephemeralShells.values()]) {
            if (typeof input.killEphemeral === "string" && s.name !== input.killEphemeral) continue;
            for (const attachment of state.attachments) {
              if (attachment.session === s.name && attachment.socket && !attachment.socket.closed) {
                attachment.close(1011, "stale_target");
              }
            }
            s.projection = "missing";
            s.bindings.clear();
            s.lease = null;
            state.ephemeralShells.delete(s.sessionId);
          }
        }
        if (input.updateFileContent && typeof input.updateFileContent === "object") {
          const { realm, path: p, content } = input.updateFileContent;
          const entry = state.fileBrowserData?.[realm]?.entries?.[p];
          if (entry && typeof content === "string") {
            entry.content = content;
            entry.stat.size = Buffer.byteLength(content, "utf8");
          }
        }
        if (input.session) {
          const session = state.sessions.get(input.session);
          if (session) {
            for (const key of ["projection", "detail", "adopted", "foreignHolder", "holdPrepareMs", "holdModeMs", "holdTakeoverMs", "holdHandleMs", "holdAdoptionMs", "holdLeaseRefusalMs", "replayFocusReporting", "closeOnAttach", "columns", "rows", "resumeSupported", "panePath", "previewRows", "previewAnsiRows", "previewError", "holdPreviewMs", "aliases"]) {
              if (input[key] !== undefined) session[key] = input[key];
            }
            if (session.foreignHolder && !session.lease) session.lease = { foreign: true };
            if (input.expireBindings) session.bindings.clear();
            if (input.expireOffers) {
              for (const [h, entry] of state.offers.entries()) {
                if (entry.session === session.name) state.offers.delete(h);
              }
            }
            if (input.rotateStream) {
              nextSessionSerial += 1;
              const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
              const ch1 = alphabet[Math.floor(nextSessionSerial / 32) % 32];
              const ch2 = alphabet[nextSessionSerial % 32];
              session.stream = `ROTATEDSTREAMAAAAAAAAAAA${ch1}${ch2}`;
              session.streamLog = [];
              session.streamSeq = 0;
              session.streamOffset = 0;
            }
            if (typeof input.writeLive === "string") writeLive(session, input.writeLive);
            if (input.setMode === "CONTROL" || input.setMode === "OBSERVE") {
              for (const attachment of state.attachments) {
                if (attachment.session === session.name && !attachment.socket.closed) attachment.setMode?.(input.setMode);
              }
            }
            if (typeof input.endLive === "string") {
              // The front's in-band END: the epoch ended, the socket stays open.
              for (const attachment of state.attachments) {
                if (attachment.session === session.name && attachment.socket && !attachment.socket.closed && attachment.endLive) attachment.endLive(input.endLive);
              }
            }
            if (typeof input.closeLive === "string") {
              for (const attachment of state.attachments) {
                if (attachment.session !== session.name || !attachment.socket || attachment.socket.closed) continue;
                // A half-open connection can outlive the browser's socket.
                if (input.retainLease && session.lease?.attachment === attachment.id) {
                  session.lease = { stale: true, handle: attachment.offeredHandle };
                }
                attachment.close(1011, input.closeLive);
              }
            }
            if (input.kill) {
              for (const attachment of state.attachments) {
                if (attachment.session === session.name && attachment.socket && !attachment.socket.closed) attachment.close(1011, input.killReason || "");
              }
              session.projection = "missing";
              session.bindings.clear();
              session.lease = null;
            }
          }
        }
        if (typeof input.createSession === "string") {
          // A brand-new incarnation (a decoy or a genuine successor): new
          // session_id and creation time, so a different authority key.
          makeSession(input.createSession, { created: true });
        }
        if (typeof input.replaceSession === "string") {
          makeSession(input.replaceSession, {
            projection: input.replacementProjection || "open",
            detail: input.replacementDetail || null,
            created: true,
          });
        }
        if (typeof input.rebootBootId === "string" && input.rebootBootId) {
          state.bootId = input.rebootBootId;
          state.serverPid += 100;
          state.serverStart += 500;
          for (const attachment of state.attachments) {
            if (attachment.socket && !attachment.socket.closed) attachment.socket.close(1011, "reboot");
          }
          state.handles.clear();
          state.offers.clear();
          for (const session of state.sessions.values()) {
            if (session.projection === "missing" || session.ephemeral) continue;
            nextSessionSerial += 1;
            const nextId = `$${nextSessionSerial}`;
            session.sessionId = nextId;
            session.authority = authorityFor(nextId, 200 + nextSessionSerial, state.bootId, state.serverPid, state.serverStart);
            session.bindings.clear();
            session.lease = null;
          }
        }
        if (input.expireAllBindings) for (const session of state.sessions.values()) session.bindings.clear();
        if (typeof input.closeAllLive === "string") {
          for (const attachment of state.attachments) if (attachment.socket && !attachment.socket.closed) attachment.close(1011, input.closeAllLive);
        }
        if (typeof input.writeLiveAll === "string") for (const session of state.sessions.values()) writeLive(session, input.writeLiveAll);
        if (input.rateLimit) state.rateLimits.push({ path: input.rateLimit.path, session: input.rateLimit.session, remaining: input.rateLimit.count || 1 });
        if (input.resetRequests) state.requestsByPath = {};
        if (input.preferences && typeof input.preferences === "object") state.preferences = { ...state.preferences, ...input.preferences };
        if (typeof input.preferencesAvailable === "boolean") state.preferences.available = input.preferencesAvailable;
        if (typeof input.preferencesCorrupt === "boolean") state.preferencesCorrupt = input.preferencesCorrupt;
        snippets.control(input);
      }
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify(snapshot()));
      return;
    }
    state.counters.requests += 1;
    state.requestsByPath[url.pathname] = (state.requestsByPath[url.pathname] || 0) + 1;
    // A gate that opens the dashboard beside its panes (Settings) needs the
    // empty favorites record the front door returns, not a 404.
    if (request.method === "GET" && url.pathname === "/api/dashboard-preferences") {
      response.setHeader("Content-Type", "application/json");
      response.setHeader("Cache-Control", "no-store");
      response.setHeader("ETag", '"0"');
      response.end(JSON.stringify({ version: 1, favorites: [], revision: 0, available: true }));
      return;
    }
    // Shared factory keyboard defaults for the real mounted panes.
    if (request.method === "GET" && url.pathname === "/api/keyboard-preferences") {
      response.setHeader("Content-Type", "application/json");
      response.setHeader("Cache-Control", "no-store");
      response.setHeader("ETag", '"0"');
      response.end(JSON.stringify({
        version: 1,
        layout: {
          bar: ["key:escape:0", "key:tab:0", "modifier:ctrl", "key:arrow-left:0", "key:arrow-down:0", "key:arrow-up:0", "key:arrow-right:0"],
          favorites: ["modifier:alt", "modifier:shift", "key:c:1", "key:d:1", "key:enter:0", "key:tab:4", "key:r:1", "key:l:1", "key:home:0", "key:end:0", "key:page-up:0", "key:page-down:0"],
        },
        prefixes: { tmux: "key:b:1", screen: "key:a:1" },
        revision: 0, stored: false, available: true,
      }));
      return;
    }
    // session memory. The dashboard document reads the operator's
    // default-session preference exactly once per page, so a fixture that does
    // not answer this makes the page log a 404 the product never produces.
    // Mirrors `getPreferences` / `writePreferences` in
    // `internal/frontdoor/preferences_api.go` for an operator with nothing
    // stored: the `defaultPreferences()` record (version 1, theme "default",
    // font size 14, no default session), revision 0, `stored: false`, plus the
    // `available` flag of the preferencesResponse wrapper, under the same
    // Cache-Control/Content-Type/ETag headers. preferences adds the exact strong-CAS
    // mutation path used by all pane controllers through one shared service.
    if (request.method === "GET" && url.pathname === "/api/usage") {
      state.requestsByPath[url.pathname] = (state.requestsByPath[url.pathname] || 0) + 1;
      response.setHeader("Cache-Control", "no-store");
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify(state.usagePayload));
      return;
    }
    if (request.method === "GET" && url.pathname === "/api/agent-sessions") {
      state.requestsByPath[url.pathname] = (state.requestsByPath[url.pathname] || 0) + 1;
      response.setHeader("Cache-Control", "no-store");
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify({ items: state.agentRecords, counts: { live: 0, past: state.agentRecords.length, subagents: 0 } }));
      return;
    }
    if (request.method === "GET" && url.pathname.startsWith("/api/agent-sessions/")) {
      state.requestsByPath[url.pathname] = (state.requestsByPath[url.pathname] || 0) + 1;
      const handle = decodeURIComponent(url.pathname.slice("/api/agent-sessions/".length));
      response.setHeader("Cache-Control", "no-store");
      response.setHeader("Content-Type", "application/json");
      const fromRecords = state.agentRecords.find((item) => item && item.handle === handle);
      if (fromRecords) {
        response.end(JSON.stringify(fromRecords));
        return;
      }
      const liveSession = liveAgentSession(handle);
      if (liveSession && !state.agentDetailFault) {
        response.end(JSON.stringify(liveAgentRecord(liveSession)));
        return;
      }
      response.statusCode = 404;
      response.end(JSON.stringify({ error: "not_found" }));
      return;
    }
    if (request.method === "PATCH" && url.pathname.startsWith("/api/agent-sessions/")) {
      const handle = decodeURIComponent(url.pathname.slice("/api/agent-sessions/".length));
      const body = await readJSON(request);
      const session = liveAgentSession(handle);
      const ifMatch = request.headers["if-match"] || "";
      const reply = (status, value) => {
        state.agentPatchLog.push({ handle, ifMatch, body, status });
        response.writeHead(status, { "Content-Type": "application/json" });
        response.end(JSON.stringify(value));
      };
      if (request.headers["x-persea-csrf"] !== CSRF_TOKEN || !body) { reply(400, { error: "invalid" }); return; }
      if (!session) { reply(404, { error: "not_found" }); return; }
      const fault = state.agentPatchFaults.shift();
      if (fault === "error") { reply(503, { error: "unavailable" }); return; }
      if (fault === "revision" || fault === "edited") {
        session.agent = { ...session.agent, revision: (session.agent.revision || 1) + 1, ...(fault === "edited" ? { description: "Edited elsewhere" } : {}) };
      }
      const current = liveAgentRecord(session);
      if (ifMatch !== `"${current.revision}"`) { reply(409, { error: "revision_conflict", record: current }); return; }
      session.agent = {
        ...session.agent,
        ...(typeof body.alias === "string" ? { alias: body.alias } : {}),
        ...(typeof body.description === "string" ? { description: body.description } : {}),
        revision: (session.agent.revision || 1) + 1,
      };
      reply(200, liveAgentRecord(session));
      return;
    }
    // The alias of a session: created by its handle, then changed by its record.
    const aliasMatch = url.pathname.match(/^\/api\/aliases(?:\/([^/]+))?$/);
    if (aliasMatch && request.method === (aliasMatch[1] ? "PATCH" : "POST")) {
      const body = await readJSON(request);
      const text = typeof body?.display_alias === "string" ? body.display_alias : "";
      const entry = { method: request.method, alias: text, ifMatch: request.headers["if-match"] || "", status: 0 };
      state.aliasLog.push(entry);
      const refuse = (status, code) => { entry.status = status; response.writeHead(status); response.end(code); };
      const sessions = [...state.sessions.values()].filter((item) => item.projection !== "missing");
      const session = aliasMatch[1]
        ? sessions.find((item) => item.aliases.some((alias) => alias.alias_id === aliasMatch[1]))
        : sessions.find((item) => item.sessionId === state.handles.get(body?.handle)?.sessionId);
      if (request.headers["x-persea-csrf"] !== CSRF_TOKEN || !text) { refuse(400, "alias_invalid"); return; }
      if (state.aliasError) { refuse(state.aliasError === "alias_unavailable" ? 503 : 409, state.aliasError); return; }
      if (!session) { refuse(410, "session_gone"); return; }
      if (sessions.some((item) => item !== session && item.aliases.some((alias) => alias.display_alias === text))) { refuse(409, "alias_in_use"); return; }
      const current = session.aliases[0];
      if (!aliasMatch[1] && current) { refuse(409, "alias_exists"); return; }
      if (aliasMatch[1] && entry.ifMatch !== `"${current.revision}"`) { refuse(409, "alias_changed"); return; }
      const next = { alias_id: current?.alias_id || token(), display_alias: text, revision: (current?.revision || 0) + 1, state: "active" };
      session.aliases = [next];
      entry.status = aliasMatch[1] ? 200 : 201;
      response.writeHead(entry.status, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ ...next, realm: REALM, server: SERVER, session_name: session.name, session_incarnation: session.authority }));
      return;
    }
    if ((request.method === "GET" || request.method === "POST") && url.pathname.startsWith("/api/files/")) {
      state.requestsByPath[url.pathname] = (state.requestsByPath[url.pathname] || 0) + 1;
      response.setHeader("Cache-Control", "no-store");
      response.setHeader("X-Content-Type-Options", "nosniff");
      response.setHeader("Cross-Origin-Resource-Policy", "same-origin");

      const sha256 = (text) => crypto.createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex");
      const computeDiskState = (th, currentText, currentSha) => {
        if (!th.source_span || !th.source_span.base_sha256) return "unchanged";
        if (currentSha === th.source_span.base_sha256) return "unchanged";
        if (th.source_span.expected_after_sha256 && currentSha === th.source_span.expected_after_sha256) return "applied_exact";
        if (th.kind === "suggestion" && typeof th.suggestion === "string" && th.suggestion.length > 0 && currentText.includes(th.suggestion)) return "likely_applied";
        return "file_changed";
      };
      const hydrateDoc = (realmName, filePath, rawEntry) => {
        const key = `${realmName}\0${filePath}`;
        const rawText = rawEntry ? (rawEntry.content || "") : "";
        const currentSha = sha256(rawText);
        let doc = state.reviewDocs.get(key);
        if (!doc) {
          doc = {
            schema_version: 2,
            doc_key: sha256(filePath),
            canonical_path: filePath,
            display_path: filePath,
            realm: realmName,
            revision: 0,
            updated_at: "2026-12-06T00:00:00Z",
            threads: [],
            seenOps: new Set(),
          };
          state.reviewDocs.set(key, doc);
        }
        const threads = doc.threads.map((th) => ({ ...th, disk_state: computeDiskState(th, rawText, currentSha) }));
        return {
          docObj: doc,
          currentSha,
          wireDoc: {
            schema_version: 2,
            doc_key: doc.doc_key,
            canonical_path: doc.canonical_path,
            display_path: doc.display_path,
            realm: realmName,
            revision: doc.revision,
            updated_at: doc.updated_at,
            threads,
          },
        };
      };

      if (request.method === "POST" && url.pathname === "/api/files/reviews/mutate") {
        if (request.headers["x-persea-csrf"] !== CSRF_TOKEN) {
          response.writeHead(403, { "Content-Type": "application/json" });
          response.end(JSON.stringify({ code: "csrf", error: "csrf token mismatch" }));
          return;
        }
        const body = await readJSON(request);
        const realm = String(body?.realm || "");
        const reqPath = String(body?.path || "");
        const realmData = state.fileBrowserData && state.fileBrowserData[realm];
        const entry = realmData?.entries?.[reqPath];
        if (!realmData || !entry || !state.reviewRealms.includes(realm)) {
          response.writeHead(404, { "Content-Type": "application/json" });
          response.end(JSON.stringify({ code: "reviews_disabled", error: "reviews disabled" }));
          return;
        }
        const { docObj, currentSha } = hydrateDoc(realm, reqPath, entry);
        const ifMatch = request.headers["if-match"];
        if (typeof ifMatch === "string" && ifMatch !== `"rev-${docObj.revision}"`) {
          const refreshed = hydrateDoc(realm, reqPath, entry);
          response.setHeader("ETag", `"rev-${docObj.revision}"`);
          response.writeHead(412, { "Content-Type": "application/json" });
          response.end(JSON.stringify({ conflict: true, error_code: "revision_conflict", error: "revision conflict", document: refreshed.wireDoc }));
          return;
        }
        const opId = String(body.op_id || "");
        if (opId && docObj.seenOps.has(opId)) {
          const refreshed = hydrateDoc(realm, reqPath, entry);
          response.setHeader("ETag", `"rev-${docObj.revision}"`);
          response.setHeader("Content-Type", "application/json");
          response.end(JSON.stringify({ replayed: true, document: refreshed.wireDoc }));
          return;
        }
        const nowIso = new Date().toISOString();
        const actor = { actor_type: "operator", actor_id: "operator:fixture", display_name: "Operator" };
        let threadId = String(body.thread_id || "");
        if (body.action === "create") {
          threadId = `t${docObj.threads.length + 1}`;
          const isSug = body.suggestion !== undefined;
          let sourceSpan = body.source_span || undefined;
          if (sourceSpan && isSug) {
            const rawBuf = Buffer.from(entry.content || "", "utf8");
            const afterBuf = Buffer.concat([
              rawBuf.subarray(0, sourceSpan.start_byte),
              Buffer.from(String(body.suggestion), "utf8"),
              rawBuf.subarray(sourceSpan.end_byte),
            ]);
            sourceSpan = { ...sourceSpan, expected_after_sha256: crypto.createHash("sha256").update(afterBuf).digest("hex") };
          }
          docObj.threads.push({
            id: threadId,
            kind: isSug ? "suggestion" : "comment",
            status: "open",
            created_by: actor,
            created_at: nowIso,
            updated_at: nowIso,
            anchor: body.anchor || { kind: "file" },
            ...(sourceSpan ? { source_span: sourceSpan } : {}),
            comment: String(body.comment || ""),
            ...(isSug ? { suggestion: String(body.suggestion) } : {}),
            replies: [],
          });
        } else if (body.action === "reply") {
          const th = docObj.threads.find((t) => t.id === threadId);
          if (!th) { response.writeHead(404, { "Content-Type": "application/json" }); response.end(JSON.stringify({ error: "not_found" })); return; }
          th.replies.push({ id: `r${th.replies.length + 1}`, author: actor, body: String(body.body || ""), created_at: nowIso });
          th.updated_at = nowIso;
        } else if (body.action === "resolve" || body.action === "reopen") {
          const th = docObj.threads.find((t) => t.id === threadId);
          if (!th) { response.writeHead(404, { "Content-Type": "application/json" }); response.end(JSON.stringify({ error: "not_found" })); return; }
          th.status = body.action === "resolve" ? "resolved" : "open";
          if (body.action === "resolve") { th.resolved_at = nowIso; th.resolved_by = actor; }
          else { delete th.resolved_at; delete th.resolved_by; }
          th.updated_at = nowIso;
        } else if (body.action === "revise") {
          const th = docObj.threads.find((t) => t.id === threadId);
          if (!th) { response.writeHead(404, { "Content-Type": "application/json" }); response.end(JSON.stringify({ error: "not_found" })); return; }
          if (typeof body.comment === "string") th.comment = body.comment;
          if (body.clear_suggestion) { th.kind = "comment"; delete th.suggestion; }
          else if (typeof body.suggestion === "string") { th.kind = "suggestion"; th.suggestion = body.suggestion; }
          th.updated_at = nowIso;
        } else if (body.action === "delete") {
          docObj.threads = docObj.threads.filter((t) => t.id !== threadId);
        }
        docObj.revision += 1;
        docObj.updated_at = nowIso;
        if (opId) docObj.seenOps.add(opId);
        const refreshed = hydrateDoc(realm, reqPath, entry);
        response.setHeader("ETag", `"rev-${docObj.revision}"`);
        response.setHeader("Content-Type", "application/json");
        response.end(JSON.stringify({
          thread_id: threadId,
          document: refreshed.wireDoc,
          review_md_path: `/var/lib/persea-terminal-reviews/${realm}/docs/${docObj.doc_key}.review.md`,
          current_sha256: currentSha,
        }));
        return;
      }

      const realm = url.searchParams.get("realm") || "";
      const reqPath = url.searchParams.get("path") || "";
      const realmData = state.fileBrowserData && state.fileBrowserData[realm];
      if (!realmData) {
        response.writeHead(404, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ code: "disabled", error: "file browser is disabled for this realm" }));
        return;
      }
      if (url.pathname === "/api/files/roots") {
        response.setHeader("Content-Type", "application/json");
        response.end(JSON.stringify({
          realm,
          roots: realmData.roots || [],
          ...(realmData.home_dir ? { home_dir: realmData.home_dir } : {}),
        }));
        return;
      }
      const entry = realmData.entries && realmData.entries[reqPath];
      if (!entry) {
        const insideRoot = (realmData.roots || []).some((r) => reqPath === r.path || reqPath.startsWith(`${r.path}/`));
        response.writeHead(insideRoot ? 404 : 403, { "Content-Type": "application/json" });
        response.end(JSON.stringify({
          code: insideRoot ? "not_found" : "outside_roots",
          error: insideRoot ? "file not found" : "path is outside configured file-browser roots",
        }));
        return;
      }
      if (url.pathname === "/api/files/detect") {
        response.setHeader("Content-Type", "application/json");
        response.end(JSON.stringify({
          path: reqPath,
          syntax_language: entry.syntaxLang || "",
          source: entry.syntaxLang ? "fast" : "none",
        }));
        return;
      }
      if (url.pathname === "/api/files/reviews") {
        if (!state.reviewRealms.includes(realm)) {
          response.setHeader("Content-Type", "application/json");
          response.end(JSON.stringify({ enabled: false }));
          return;
        }
        const { docObj, currentSha, wireDoc } = hydrateDoc(realm, reqPath, entry);
        response.setHeader("ETag", `"rev-${docObj.revision}"`);
        response.setHeader("Content-Type", "application/json");
        response.end(JSON.stringify({
          enabled: true,
          realm,
          document: wireDoc,
          review_md_path: `/var/lib/persea-terminal-reviews/${realm}/docs/${docObj.doc_key}.review.md`,
          current_sha256: currentSha,
          ...(url.searchParams.get("critic") === "1" ? { critic_md: entry.content || "" } : {}),
        }));
        return;
      }
      if (url.pathname === "/api/files/stat") {
        response.setHeader("Content-Type", "application/json");
        response.end(JSON.stringify(entry.stat));
        return;
      }
      if (url.pathname === "/api/files/list") {
        if (!entry.stat || entry.stat.kind !== "dir") {
          response.writeHead(400, { "Content-Type": "application/json" });
          response.end(JSON.stringify({ code: "not_a_dir", error: "not a directory" }));
          return;
        }
        response.setHeader("Content-Type", "application/json");
        response.end(JSON.stringify(entry.list));
        return;
      }
      if (url.pathname === "/api/files/raw") {
        if (entry.stat.kind !== "file") {
          response.writeHead(400, { "Content-Type": "application/json" });
          response.end(JSON.stringify({ code: "is_a_dir", error: "cannot read directory" }));
          return;
        }
        const download = url.searchParams.get("download") === "1";
        const inlineText = url.searchParams.get("inline_text") === "1";
        const inlinePdf = url.searchParams.get("inline_pdf") === "1";
        const buf = entry.base64 ? Buffer.from(entry.base64, "base64") : Buffer.from(entry.content || "", "utf8");
        const isPdf = !download && inlinePdf && (entry.pdfMime === "application/pdf" || entry.stat.sniffed_mime === "application/pdf");
        const contentType = download
          ? "application/octet-stream"
          : isPdf
            ? "application/pdf"
            : entry.imageMime
              ? entry.imageMime
              : (entry.binary ? "application/octet-stream" : (inlineText ? "text/plain; charset=utf-8" : "application/octet-stream"));
        response.setHeader(
          "Content-Security-Policy",
          isPdf ? "default-src 'none'; frame-ancestors 'self'; object-src 'self'" : "default-src 'none'; sandbox",
        );
        response.setHeader("Content-Type", contentType);
        if (isPdf) {
          response.setHeader("Content-Disposition", `inline; filename="${entry.stat.name}"`);
        }
        response.setHeader("X-Persea-File-Truncated", entry.truncated ? "true" : "false");
        response.setHeader("X-Persea-File-Binary", entry.binary ? "true" : "false");
        response.setHeader("X-Persea-File-Total-Bytes", String(entry.totalBytes ?? buf.length));
        if (entry.syntaxLang) {
          response.setHeader("X-Persea-File-Syntax-Lang", entry.syntaxLang);
        }
        if (entry.detectAvailable) {
          response.setHeader("X-Persea-File-Detect-Available", "1");
        }
        if (download || contentType === "application/octet-stream") {
          response.setHeader("Content-Disposition", `attachment; filename="${entry.stat.name}"`);
        }
        response.end(buf);
        return;
      }
    }
    if (request.method === "GET" && url.pathname === "/api/preferences") {
      state.counters.preferencesGet += 1;
      response.setHeader("Cache-Control", "no-store");
      response.setHeader("Content-Type", "application/json");
      response.setHeader("ETag", `"${state.preferences.revision}"`);
      response.end(state.preferencesCorrupt ? '{"version":1,"theme":"unknown"}\n' : `${JSON.stringify(state.preferences)}\n`);
      return;
    }
    if (request.method === "PUT" && url.pathname === "/api/preferences") {
      state.counters.preferencesPut += 1;
      response.setHeader("Cache-Control", "no-store");
      response.setHeader("Content-Type", "application/json");
      if (!state.preferences.available) { response.writeHead(503); response.end("preferences store unavailable\n"); return; }
      if (request.headers["if-match"] !== `"${state.preferences.revision}"`) {
        response.setHeader("ETag", `"${state.preferences.revision}"`);
        response.writeHead(412);
        response.end(`${JSON.stringify(state.preferences)}\n`);
        return;
      }
      const body = await readJSON(request);
      if (request.headers["x-persea-csrf"] !== CSRF_TOKEN || !body || body.version !== 1) {
        response.writeHead(403); response.end("forbidden\n"); return;
      }
      // The front door requires the position: absent, null or unknown is a
      // malformed record.
      if (!["top-center", "top-left", "center"].includes(body.terminal_position)) {
        response.writeHead(400); response.end("invalid preferences request\n"); return;
      }
      if ("agent_commands" in body && (!body.agent_commands?.launch || !body.agent_commands?.fork)) {
        response.writeHead(400); response.end("invalid preferences request\n"); return;
      }
      state.preferences = {
        version: 1, theme: body.theme, font_size: body.font_size,
        // An absent composer face is the default, exactly as the front door
        // reads it: the field is a plain integer with a default, so a client
        // that predates it still states a whole record as far as it knows.
        composer_font_size: typeof body.composer_font_size === "number" ? body.composer_font_size : 11,
        terminal_position: body.terminal_position,
        terminal_font: body.terminal_font ?? state.preferences.terminal_font ?? "persea-mono",
        default_session: body.default_session,
        new_session_size: body.new_session_size ?? state.preferences.new_session_size ?? { mode: "server" },
        start_workspace_id: body.start_workspace_id === undefined ? (state.preferences.start_workspace_id ?? null) : body.start_workspace_id,
        agent_commands: body.agent_commands ?? state.preferences.agent_commands ?? null,
        revision: state.preferences.revision + 1, stored: true, available: true,
      };
      response.setHeader("ETag", `"${state.preferences.revision}"`);
      response.end(`${JSON.stringify(state.preferences)}\n`);
      return;
    }
    if (url.pathname === "/api/clipboard/preferences") {
      await snippets.preferences(request, response, url, `${request.socket.encrypted ? "https" : "http"}://${request.headers.host}`);
      return;
    }
    if (url.pathname === "/api/notes" || url.pathname === "/api/notes/doc" || url.pathname === "/api/notes/mutate" || url.pathname === "/api/notes/assets" || url.pathname === "/api/notes/asset") {
      const realm = url.searchParams.get("realm") || "";
      response.setHeader("Cache-Control", "no-store");
      response.setHeader("X-Content-Type-Options", "nosniff");
      if (!state.noteRealms.includes(realm)) {
        response.writeHead(404, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ code: "notes_disabled", error: "notes disabled" }));
        return;
      }
      const deriveTitle = (name, content) => {
        for (const rawLine of String(content).replace(/\r\n?/g, "\n").split("\n")) {
          const line = rawLine.trim();
          if (!line) continue;
          const stripped = line.replace(/^#{1,6}\s+/, "").trim();
          if (stripped) return [...stripped].slice(0, 120).join("");
        }
        return name.replace(/\.md$/, "");
      };
      const toDoc = (rec) => {
        const derived = deriveTitle(rec.name, rec.content);
        return {
          realm: rec.realm,
          name: rec.name,
          path: rec.path,
          ...(rec.title ? { title: rec.title } : {}),
          derived_title: derived,
          display_title: rec.title || derived,
          sha256: rec.sha256,
          size: Buffer.byteLength(rec.content, "utf8"),
          mtime_ms: rec.mtime_ms,
          content: rec.content,
        };
      };
      if (request.method === "GET" && url.pathname === "/api/notes") {
        const items = [...state.noteDocs.values()]
          .filter((rec) => rec.realm === realm)
          .sort((a, b) => b.mtime_ms - a.mtime_ms || a.name.localeCompare(b.name))
          .map((rec) => {
            const d = toDoc(rec);
            return { name: d.name, path: d.path, ...(d.title ? { title: d.title } : {}), derived_title: d.derived_title, display_title: d.display_title, size: d.size, mtime_ms: d.mtime_ms };
          });
        response.setHeader("Content-Type", "application/json");
        response.end(JSON.stringify({ realm, notes_dir: `${state.notesRoot}/${realm}`, items }));
        return;
      }
      if (request.method === "GET" && url.pathname === "/api/notes/doc") {
        const name = url.searchParams.get("name") || "";
        const rec = state.noteDocs.get(`${realm}/${name}`);
        if (!rec) {
          response.writeHead(404, { "Content-Type": "application/json" });
          response.end(JSON.stringify({ code: "note_not_found", error: "note not found" }));
          return;
        }
        const etag = `"${rec.sha256}"`;
        const inm = String(request.headers["if-none-match"] || "").trim();
        if (inm === etag) {
          response.writeHead(304, { ETag: etag });
          response.end();
          return;
        }
        response.writeHead(200, { "Content-Type": "application/json", ETag: etag });
        response.end(JSON.stringify(toDoc(rec)));
        return;
      }
      if (request.method === "PUT" && url.pathname === "/api/notes/doc") {
        const csrfHeader = String(request.headers["x-persea-csrf"] || "");
        if (csrfHeader !== CSRF_TOKEN || cookieCSRF(request) !== CSRF_TOKEN) {
          response.writeHead(403, { "Content-Type": "application/json" });
          response.end(JSON.stringify({ code: "csrf", error: "csrf required" }));
          return;
        }
        const name = url.searchParams.get("name") || "";
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        const content = Buffer.concat(chunks).toString("utf8");
        const key = `${realm}/${name}`;
        const existing = state.noteDocs.get(key);
        const ifNoneMatch = String(request.headers["if-none-match"] || "").trim();
        const ifMatch = String(request.headers["if-match"] || "").trim();
        state.counters.notePuts += 1;
        if (ifNoneMatch === "*" && !ifMatch) {
          if (existing) {
            response.writeHead(412, { "Content-Type": "application/json" });
            response.end(JSON.stringify({ conflict: true, code: "note_conflict", current: toDoc(existing) }));
            return;
          }
          const sha = crypto.createHash("sha256").update(content, "utf8").digest("hex");
          const rec = { realm, name, path: `${state.notesRoot}/${realm}/${name}`, title: "", content, sha256: sha, mtime_ms: Date.now() };
          state.noteDocs.set(key, rec);
          response.writeHead(201, { "Content-Type": "application/json", ETag: `"${sha}"` });
          response.end(JSON.stringify(toDoc(rec)));
          return;
        }
        if (ifMatch && !ifNoneMatch) {
          if (!existing) {
            response.writeHead(404, { "Content-Type": "application/json" });
            response.end(JSON.stringify({ code: "note_not_found", error: "note not found" }));
            return;
          }
          const expectedSha = ifMatch.replace(/^W\//, "").replace(/^"+|"+$/g, "");
          const newSha = crypto.createHash("sha256").update(content, "utf8").digest("hex");
          if (existing.sha256 === newSha) {
            response.writeHead(200, { "Content-Type": "application/json", ETag: `"${existing.sha256}"` });
            response.end(JSON.stringify(toDoc(existing)));
            return;
          }
          if (existing.sha256 !== expectedSha) {
            response.writeHead(412, { "Content-Type": "application/json" });
            response.end(JSON.stringify({ conflict: true, code: "note_conflict", current: toDoc(existing) }));
            return;
          }
          existing.content = content;
          existing.sha256 = newSha;
          existing.mtime_ms = Date.now();
          response.writeHead(200, { "Content-Type": "application/json", ETag: `"${newSha}"` });
          response.end(JSON.stringify(toDoc(existing)));
          return;
        }
        response.writeHead(400, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ code: "note_invalid", error: "precondition required" }));
        return;
      }
      if (request.method === "POST" && url.pathname === "/api/notes/mutate") {
        const csrfHeader = String(request.headers["x-persea-csrf"] || "");
        if (csrfHeader !== CSRF_TOKEN || cookieCSRF(request) !== CSRF_TOKEN) {
          response.writeHead(403, { "Content-Type": "application/json" });
          response.end(JSON.stringify({ code: "csrf", error: "csrf required" }));
          return;
        }
        const payload = await readJSON(request);
        state.counters.noteMutates += 1;
        if (payload.action === "set_title") {
          const rec = state.noteDocs.get(`${realm}/${payload.name}`);
          if (!rec) {
            response.writeHead(404, { "Content-Type": "application/json" });
            response.end(JSON.stringify({ code: "note_not_found", error: "not found" }));
            return;
          }
          if ((rec.title || "") !== (payload.expected_title ?? "")) {
            const d = toDoc(rec);
            response.writeHead(412, { "Content-Type": "application/json" });
            response.end(JSON.stringify({ ok: false, conflict: true, code: "note_conflict", current_title: rec.title || "", derived_title: d.derived_title, display_title: d.display_title }));
            return;
          }
          rec.title = String(payload.title || "");
          const d = toDoc(rec);
          response.writeHead(200, { "Content-Type": "application/json" });
          response.end(JSON.stringify({ ok: true, name: rec.name, path: rec.path, title: rec.title, derived_title: d.derived_title, display_title: d.display_title }));
          return;
        }
        if (payload.action === "delete") {
          const key = `${realm}/${payload.name}`;
          const rec = state.noteDocs.get(key);
          if (!rec) {
            response.writeHead(404, { "Content-Type": "application/json" });
            response.end(JSON.stringify({ code: "note_not_found", error: "not found" }));
            return;
          }
          if (payload.expected_sha !== rec.sha256) {
            response.writeHead(412, { "Content-Type": "application/json" });
            response.end(JSON.stringify({ ok: false, conflict: true, code: "note_conflict", current: toDoc(rec) }));
            return;
          }
          const trashId = `${Date.now()}-${crypto.randomBytes(8).toString("hex")}`;
          state.noteDocs.delete(key);
          state.noteTrash.set(`${realm}/${trashId}`, { ...rec, trashId, deletedAt: Date.now() });
          response.writeHead(200, { "Content-Type": "application/json" });
          response.end(JSON.stringify({ ok: true, name: rec.name, trash_id: trashId, previous_title: rec.title || "" }));
          return;
        }
        if (payload.action === "restore") {
          const tKey = `${realm}/${payload.trash_id}`;
          const trashed = state.noteTrash.get(tKey);
          if (!trashed) {
            response.writeHead(404, { "Content-Type": "application/json" });
            response.end(JSON.stringify({ code: "note_not_found", error: "trash not found" }));
            return;
          }
          const liveKey = `${realm}/${trashed.name}`;
          if (state.noteDocs.has(liveKey)) {
            response.writeHead(412, { "Content-Type": "application/json" });
            response.end(JSON.stringify({ ok: false, conflict: true, code: "note_conflict" }));
            return;
          }
          const restored = { realm: trashed.realm, name: trashed.name, path: trashed.path, title: trashed.title, content: trashed.content, sha256: trashed.sha256, mtime_ms: Date.now() };
          state.noteDocs.set(liveKey, restored);
          state.noteTrash.delete(tKey);
          response.writeHead(200, { "Content-Type": "application/json" });
          response.end(JSON.stringify({ ok: true, name: restored.name, path: restored.path, document: toDoc(restored) }));
          return;
        }
        response.writeHead(400, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ code: "note_invalid", error: "unknown action" }));
        return;
      }
      if (request.method === "POST" && url.pathname === "/api/notes/assets") {
        if (state.noteImageMaxBytes <= 0) {
          response.writeHead(404, { "Content-Type": "application/json" });
          response.end(JSON.stringify({ code: "notes_disabled", error: "image uploads disabled" }));
          return;
        }
        const csrfHeader = String(request.headers["x-persea-csrf"] || "");
        if (csrfHeader !== CSRF_TOKEN || cookieCSRF(request) !== CSRF_TOKEN) {
          response.writeHead(403, { "Content-Type": "application/json" });
          response.end(JSON.stringify({ code: "csrf", error: "csrf required" }));
          return;
        }
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        const body = Buffer.concat(chunks);
        const mime = String(request.headers["content-type"] || "").split(";")[0].trim();
        const extMap = { "image/png": ".png", "image/jpeg": ".jpg", "image/gif": ".gif", "image/webp": ".webp" };
        const ext = extMap[mime];
        if (!ext || body.length === 0 || body.length > state.noteImageMaxBytes) {
          response.writeHead(body.length > state.noteImageMaxBytes ? 413 : 415, { "Content-Type": "application/json" });
          response.end(JSON.stringify({ code: "note_invalid", error: "unsupported image" }));
          return;
        }
        state.counters.noteAssetPuts += 1;
        const hash = crypto.createHash("sha256").update(body).digest("hex").slice(0, 32);
        const name = `${hash}${ext}`;
        const key = `${realm}/${name}`;
        const deduplicated = state.noteAssets.has(key);
        if (!deduplicated) {
          state.noteAssets.set(key, { mime, bytes: body });
        }
        response.writeHead(deduplicated ? 200 : 201, { "Content-Type": "application/json" });
        response.end(JSON.stringify({
          name,
          rel_path: `assets/${name}`,
          path: `${state.notesRoot}/${realm}/assets/${name}`,
          mime,
          size: body.length,
          ...(deduplicated ? { deduplicated: true } : {}),
        }));
        return;
      }
      if (request.method === "GET" && url.pathname === "/api/notes/asset") {
        const name = url.searchParams.get("name") || "";
        const rec = state.noteAssets.get(`${realm}/${name}`);
        if (!rec) {
          response.writeHead(404, { "Content-Type": "application/json", "Cache-Control": "no-store" });
          response.end(JSON.stringify({ code: "note_not_found", error: "asset not found" }));
          return;
        }
        state.counters.noteAssetGets += 1;
        response.writeHead(200, {
          "Content-Type": rec.mime,
          "Content-Length": String(rec.bytes.length),
          "Cache-Control": "private, max-age=604800, immutable",
          "Cross-Origin-Resource-Policy": "same-origin",
          "Content-Security-Policy": "default-src 'none'; sandbox",
        });
        response.end(rec.bytes);
        return;
      }
    }
    if (url.pathname === "/api/snippets" || url.pathname.startsWith("/api/snippets/")) {
      await snippets.handle(request, response, url, `${request.socket.encrypted ? "https" : "http"}://${request.headers.host}`);
      return;
    }
    // Workspace clipboard gates exercise shared text and pane authority. Image
    // transfers use the separate clipboard fixture; this collection is empty.
    if (request.method === "GET" && url.pathname === "/api/clipboard/images" && !url.search) {
      response.setHeader("Content-Type", "application/json");
      response.setHeader("Cache-Control", "no-store");
      response.setHeader("X-Content-Type-Options", "nosniff");
      response.end(JSON.stringify({ items: [] }));
      return;
    }
    if (request.method === "GET" && url.pathname === "/api/session-previews") {
      state.counters.previews += 1;
      const session = [...state.sessions.values()].find(item => item.projection !== "missing" && item.sessionId === url.searchParams.get("session_id"));
      if (!session || url.searchParams.get("realm") !== REALM || url.searchParams.get("server") !== SERVER) { response.writeHead(404); response.end("session_gone"); return; }
      if (session.holdPreviewMs > 0) {
        const hold = session.holdPreviewMs;
        session.holdPreviewMs = 0;
        await new Promise((done) => setTimeout(done, hold));
        if (response.destroyed) return;
      }
      if (session.previewError) {
        const status = typeof session.previewError.status === "number" ? session.previewError.status : 503;
        const code = typeof session.previewError.code === "string" ? session.previewError.code : "server_unavailable";
        response.setHeader("Cache-Control", "no-store");
        response.writeHead(status, { "Content-Type": "text/plain" });
        response.end(code);
        return;
      }
      const rows = Array.isArray(session.previewRows) ? session.previewRows : ["Fixture workspace session preview."];
      const ansiRows = Array.isArray(session.previewAnsiRows) ? session.previewAnsiRows : rows;
      response.setHeader("Cache-Control", "no-store"); response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify({ realm: REALM, server: SERVER, session_id: session.sessionId,
        rows, ansi_rows: ansiRows, width: session.columns, height: session.rows, captured_at: Date.now(), truncated: false }));
      return;
    }
    if (request.method === "GET" && url.pathname === "/api/capabilities") {
      response.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      response.end(JSON.stringify({ speech_to_text: state.speechToText }));
      return;
    }
    if (options.speechToText && request.method === "POST" && request.url === "/api/transcriptions") {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const policy = request.headers["x-persea-speech-policy"];
      state.speechPolicies.push(policy);
      if (!state.speechToText || policy !== (state.speechToText.remote ? "remote" : "local")) {
        response.writeHead(409, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ code: "speech_policy_changed" }));
        return;
      }
      const valid = request.headers["x-persea-csrf"] === CSRF_TOKEN
        && request.headers.cookie?.includes("__Host-persea-terminal-csrf=")
        && !request.headers["content-encoding"] && state.speechToText.media_types.includes(request.headers["content-type"])
        && Buffer.concat(chunks).toString() === "complete clip";
      response.writeHead(valid ? 200 : 400, { "Content-Type": "application/json" });
      response.end(JSON.stringify(valid ? { text: "spoken" } : { code: "invalid_audio_request" }));
      return;
    }
    // The real front door mints the CSRF cookie on this small read.
    if (request.method === "GET" && url.pathname === "/api/csrf") {
      state.counters.csrf += 1;
      response.setHeader("Cache-Control", "no-store");
      response.setHeader("Set-Cookie", `__Host-persea-terminal-csrf=${CSRF_TOKEN}; Path=/; Secure; SameSite=Strict`);
      response.writeHead(204);
      response.end();
      return;
    }
    if (request.method === "GET" && url.pathname === "/api/inventory") {
      state.counters.inventory += 1;
      if (chargeRateLimit("/api/inventory")) { response.writeHead(429); response.end("too many requests"); return; }
      if (state.holdInventoryMs > 0) {
        const hold = state.holdInventoryMs;
        state.holdInventoryMs = 0;
        await new Promise((done) => setTimeout(done, hold));
      }
      response.setHeader("Content-Type", "application/json");
      response.setHeader("Set-Cookie", `__Host-persea-terminal-csrf=${CSRF_TOKEN}; Path=/; Secure; SameSite=Strict`);
      response.end(JSON.stringify(inventory()));
      return;
    }
    if (request.method === "GET" && url.pathname === "/api/workspaces") {
      state.counters.workspaceReads += 1;
      if (chargeRateLimit("/api/workspaces")) { response.writeHead(429); response.end("too many requests"); return; }
      const payload = JSON.stringify({ version: 1, items: [...state.workspaces.values()] });
      if (state.holdWorkspaceList) {
        state.holdWorkspaceList = false;
        await new Promise((done) => { state.heldWorkspaceListResolvers.push(done); });
        if (response.destroyed) return;
      }
      if (state.holdWorkspaceListMs > 0) {
        const hold = state.holdWorkspaceListMs;
        state.holdWorkspaceListMs = 0;
        await new Promise((done) => setTimeout(done, hold));
        if (response.destroyed) return;
      }
      response.setHeader("Content-Type", "application/json");
      response.setHeader("Set-Cookie", `__Host-persea-terminal-csrf=${CSRF_TOKEN}; Path=/; Secure; SameSite=Strict`);
      response.end(payload);
      return;
    }
    if (request.method === "POST" && url.pathname === "/api/workspaces") {
      state.counters.workspaceWrites += 1;
      const body = await readJSON(request);
      if (request.headers["x-persea-csrf"] !== CSRF_TOKEN || !body || body.version !== 1 || typeof body.name !== "string" || !body.tree) { response.writeHead(400); response.end("invalid"); return; }
      const normalized = body.name.toLowerCase();
      const current = state.workspaces.get(normalized);
      if (current) { response.setHeader("Content-Type", "application/json"); response.writeHead(409); response.end(JSON.stringify(current)); return; }
      const next = workspaceWire(body.name, body.tree, undefined, body);
      state.workspaces.set(next.normalized_name, next);
      response.setHeader("Content-Type", "application/json");
      response.writeHead(201);
      response.end(JSON.stringify(next));
      return;
    }
    const workspaceMatch = url.pathname.match(/^\/api\/workspaces\/([0-9a-f]{32})$/);
    if (request.method === "PUT" && workspaceMatch) {
      state.counters.workspaceWrites += 1;
      const body = await readJSON(request);
      const ifMatch = typeof request.headers["if-match"] === "string" ? request.headers["if-match"] : "";
      const logPut = (status, revision) => {
        state.workspaceWriteLog.push({
          method: "PUT",
          workspaceId: workspaceMatch[1],
          ifMatch,
          name: typeof body?.name === "string" ? body.name : "",
          status,
          at: Date.now(),
          ...(revision !== undefined ? { revision } : {}),
        });
      };
      if (state.holdWorkspaceWrite) {
        state.holdWorkspaceWrite = false;
        await new Promise((done) => { state.heldWorkspaceWriteResolvers.push(done); });
        if (response.destroyed) return;
      }
      if (state.holdWorkspaceWriteMs > 0) {
        const hold = state.holdWorkspaceWriteMs;
        state.holdWorkspaceWriteMs = 0;
        await new Promise((done) => setTimeout(done, hold));
        if (response.destroyed) return;
      }
      const current = [...state.workspaces.values()].find((record) => record.workspace_id === workspaceMatch[1]);
      if (request.headers["x-persea-csrf"] !== CSRF_TOKEN || !body || body.version !== 1 || typeof body.name !== "string" || !body.tree) { logPut(400); response.writeHead(400); response.end("invalid"); return; }
      if (!current) { logPut(404); response.writeHead(404); response.end("not found"); return; }
      if (ifMatch !== `"${current.revision}"`) { logPut(409, current.revision); response.setHeader("Content-Type", "application/json"); response.writeHead(409); response.end(JSON.stringify(current)); return; }
      const owner = state.workspaces.get(body.name.toLowerCase());
      if (owner && owner.workspace_id !== current.workspace_id) { logPut(409, owner.revision); response.setHeader("Content-Type", "application/json"); response.writeHead(409); response.end(JSON.stringify(owner)); return; }
      state.workspaces.delete(current.normalized_name);
      const next = workspaceWire(body.name, body.tree, current, body);
      state.workspaces.set(next.normalized_name, next);
      logPut(200, next.revision);
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify(next));
      return;
    }
    if (request.method === "DELETE" && workspaceMatch) {
      state.counters.workspaceWrites += 1;
      const current = [...state.workspaces.values()].find((record) => record.workspace_id === workspaceMatch[1]);
      if (request.headers["x-persea-csrf"] !== CSRF_TOKEN) { response.writeHead(400); response.end("invalid"); return; }
      if (!current) { response.writeHead(404); response.end("not found"); return; }
      if (request.headers["if-match"] !== `"${current.revision}"`) { response.setHeader("Content-Type", "application/json"); response.writeHead(409); response.end(JSON.stringify(current)); return; }
      state.workspaces.delete(current.normalized_name);
      response.writeHead(204);
      response.end();
      return;
    }
    if (request.method === "POST" && url.pathname === "/api/attachment-handles") {
      state.counters.handleRequests += 1;
      const body = await readJSON(request);
      if (request.headers["x-persea-csrf"] !== CSRF_TOKEN || !body || (body.purpose !== "control" && body.purpose !== "observe")) {
        response.writeHead(400); response.end("invalid attachment-handle request"); return;
      }
      const session = [...state.sessions.values()].find((candidate) => candidate.bindings.has(body.source));
      if (chargeRateLimit("/api/attachment-handles", session && session.name)) { response.writeHead(429); response.end("too many requests"); return; }
      if (!session) { response.writeHead(410); response.end("attachment source is unavailable"); return; }
      if (session.holdHandleMs > 0) {
        const hold = session.holdHandleMs;
        session.holdHandleMs = 0;
        await new Promise((done) => setTimeout(done, hold));
        if (response.destroyed) return;
      }
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify({ handle: mint(body.purpose, session, "attachment-handles") }));
      return;
    }
    if (request.method === "POST" && url.pathname === "/api/control-takeovers") {
      state.counters.takeovers += 1;
      const body = await readJSON(request);
      const code = (status, value) => { response.setHeader("Content-Type", "application/json"); response.writeHead(status); response.end(JSON.stringify({ code: value })); };
      if (request.headers["x-persea-csrf"] !== CSRF_TOKEN || !body || typeof body.request_id !== "string" || (!body.offer) === (!body.source)) {
        code(400, "invalid_takeover_request"); return;
      }
      state.takeoverClaims.push(body.offer ? { kind: "offer", value: body.offer, ...(body.reclaim_handle ? { reclaimHandle: body.reclaim_handle } : {}) } : { kind: "source", value: body.source, ...(body.reclaim_handle ? { reclaimHandle: body.reclaim_handle } : {}) });
      if (body.reclaim_handle !== undefined && typeof body.reclaim_handle !== "string") {
        code(400, "invalid_takeover_request"); return;
      }
      let session;
      let offer = null;
      if (body.offer) {
        offer = state.offers.get(body.offer);
        if (!offer || offer.used) { code(410, "takeover_unavailable"); return; }
        session = state.sessions.get(offer.session);
      } else {
        session = [...state.sessions.values()].find((candidate) => candidate.bindings.has(body.source));
        if (!session) { code(410, "takeover_unavailable"); return; }
      }
      if (session && session.holdTakeoverMs > 0) {
        const hold = session.holdTakeoverMs;
        session.holdTakeoverMs = 0;
        await new Promise((done) => setTimeout(done, hold));
        if (response.destroyed) return;
      }
      if (chargeRateLimit("/api/control-takeovers", session && session.name)) { code(429, "rate_limited"); return; }
      if (body.reclaim_handle && session && session.lease) {
        const incumbentHandle = session.lease.foreign ? "__foreign__" : (session.lease.handle || "");
        if (incumbentHandle !== body.reclaim_handle) {
          code(409, "lease_owner_changed");
          return;
        }
      }
      if (offer) offer.used = true;
      response.setHeader("Content-Type", "application/json");
      response.writeHead(201);
      response.end(JSON.stringify({ handle: mint("control-takeover", session, "control-takeovers", body.reclaim_handle ? { reclaimHandle: body.reclaim_handle } : {}) }));
      return;
    }
    if (request.method === "POST" && url.pathname === "/api/session-adoptions") {
      state.counters.adoptions += 1;
      const body = await readJSON(request);
      if (body) state.adoptionBodies.push(body);
      const session = body && [...state.sessions.values()].find((candidate) => candidate.sessionId === body.session_id);
      if (request.headers["x-persea-csrf"] !== CSRF_TOKEN || !session) { response.writeHead(400); response.end("invalid"); return; }
      if (chargeRateLimit("/api/session-adoptions", session.name)) { response.writeHead(429); response.end("too many requests"); return; }
      if (session.holdAdoptionMs > 0) {
        const hold = session.holdAdoptionMs;
        session.holdAdoptionMs = 0;
        await new Promise((done) => setTimeout(done, hold));
        if (response.destroyed) return;
      }
      session.adopted = true;
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify(body));
      return;
    }
    if (request.method === "POST" && url.pathname === "/api/session-refits") {
      state.counters.refits += 1;
      response.writeHead(400);
      response.end("refit_not_expected");
      return;
    }
    if (request.method === "POST" && url.pathname === "/api/sessions") {
      const body = await readJSON(request);
      if (request.headers["x-persea-csrf"] !== CSRF_TOKEN || !body || typeof body.name !== "string") { response.writeHead(400); response.end("invalid_name"); return; }
      const existing = state.sessions.get(body.name);
      if (existing && existing.projection !== "missing") { response.writeHead(409); response.end("name_taken"); return; }
      const cols = typeof body.columns === "number" ? body.columns : null;
      const rows = typeof body.rows === "number" ? body.rows : null;
      state.sessionCreateLog.push({ name: body.name, columns: cols, rows });
      state.counters.sessionsCreated += 1;
      const created = makeSession(body.name, { created: true, ...(cols && rows ? { width: cols, height: rows } : {}) });
      response.setHeader("Content-Type", "application/json");
      response.writeHead(201);
      response.end(JSON.stringify({
        realm: REALM,
        server: SERVER,
        name: body.name,
        session_id: created.sessionId,
        ...(cols && rows ? { columns: cols, rows } : {}),
      }));
      return;
    }
    if (request.method === "POST" && url.pathname === "/api/sessions/rename") {
      const body = await readJSON(request);
      const failRename = (status, code) => {
        response.writeHead(status, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ code, error: code }));
      };
      if (request.headers["x-persea-csrf"] !== CSRF_TOKEN || !body || typeof body.handle !== "string" || typeof body.name !== "string") {
        failRename(400, "invalid_request"); return;
      }
      const nextName = body.name.trim();
      if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(nextName) || nextName.startsWith("persea-ephem-") || nextName.startsWith("persea-attach-")) {
        failRename(400, "invalid_name"); return;
      }
      const entry = state.handles.get(body.handle);
      if (!entry || entry.purpose !== "alias") {
        failRename(410, "session_gone"); return;
      }
      const session = [...state.sessions.values()].find((item) => item.sessionId === entry.sessionId && item.projection !== "missing");
      if (!session) {
        failRename(410, "session_gone"); return;
      }
      if (session.ephemeral) {
        failRename(403, "is_ephemeral"); return;
      }
      const oldName = session.name;
      if (nextName !== oldName) {
        const collision = state.sessions.get(nextName);
        if (collision && collision.projection !== "missing") {
          failRename(409, "name_taken"); return;
        }
        state.sessions.delete(oldName);
        session.name = nextName;
        state.sessions.set(nextName, session);
        for (const h of state.handles.values()) {
          if (h.sessionId === session.sessionId) h.session = nextName;
        }
        for (const attachment of state.attachments) {
          if (attachment.sessionId === session.sessionId) attachment.session = nextName;
        }
      }
      const treeHasName = (node, targetName) => {
        if (!node) return false;
        if (node.kind === "leaf") {
          return node.session?.realm === REALM && node.session?.server === SERVER && node.session?.name === targetName;
        }
        return Array.isArray(node.children) && node.children.some((child) => treeHasName(child, targetName));
      };
      const renameNode = (node) => {
        if (!node) return node;
        if (node.kind === "leaf") {
          if (node.session?.realm === REALM && node.session?.server === SERVER && node.session?.name === oldName) {
            return { ...node, session: { ...node.session, name: nextName } };
          }
          return node;
        }
        return { ...node, children: (node.children || []).map(renameNode) };
      };
      const updatedWorkspaces = [];
      const skippedWorkspaces = [];
      if (nextName !== oldName) {
        for (const [key, record] of [...state.workspaces.entries()]) {
          if (!treeHasName(record.tree, oldName)) continue;
          if (treeHasName(record.tree, nextName)) {
            skippedWorkspaces.push({ workspace_id: record.workspace_id, name: record.name });
            continue;
          }
          const nextRec = {
            ...record,
            revision: record.revision + 1,
            updated_at: "2026-08-28T00:01:00Z",
            tree: renameNode(record.tree),
          };
          state.workspaces.set(key, nextRec);
          updatedWorkspaces.push(nextRec);
        }
      }
      state.renameLog.push({ oldName, name: nextName, sessionId: session.sessionId });
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({
        realm: REALM,
        server: SERVER,
        old_name: oldName,
        name: nextName,
        session_id: session.sessionId,
        authority: session.authority,
        updated_workspaces: updatedWorkspaces,
        skipped_workspaces: skippedWorkspaces,
        workspace_sync_failed: false,
      }));
      return;
    }
    if (request.method === "GET" && url.pathname === "/api/ephemeral-shells") {
      const discoverOnly = request.headers["x-persea-ephemeral-discover"] === "1";
      if (discoverOnly) state.counters.ephemeralDiscoveries += 1;
      if (state.ephemeralListFault) {
        response.setHeader("Content-Type", "application/json");
        response.end(JSON.stringify({
          shells: [],
          realms: [{ name: REALM, status: "error", servers: [] }],
          image_upload: false,
        }));
        return;
      }
      const shells = [];
      for (const s of state.ephemeralShells.values()) {
        if (s.projection === "missing") continue;
        let handle;
        if (!discoverOnly) {
          handle = mint("control", s, "ephemeral_list");
          state.counters.ephemeralHandlesMinted += 1;
        }
        shells.push({
          realm: REALM,
          server: SERVER,
          name: s.name,
          session_id: s.sessionId,
          authority: s.authority,
          width: s.width,
          height: s.height,
          ...(s.workspaceScope ? { workspace_scope: s.workspaceScope } : {}),
          ...(handle ? { handle, expires_at: Date.now() + 120_000 } : {}),
          ...(s.panePath ? { pane_path: s.panePath } : {}),
          pane_command: s.busyCommand || "bash",
          busy: Boolean(s.busyCommand),
          can_stage_images: false,
          ...(s.agent ? { agent: s.agent } : {}),
          unified: { state: "open", origin: "birth" },
        });
      }
      const payload = JSON.stringify({
        shells,
        realms: [{
          name: REALM,
          display_name: "Local realm",
          status: "ok",
          servers: state.canCreateEphemeral
            ? [{ label: SERVER, status: "ok", max_sessions: 4, detached_ttl_seconds: state.ephemeralDetachedTtlSeconds }]
            : [],
        }],
        image_upload: false,
      });
      if (discoverOnly && state.holdEphemeralDiscoverMs > 0) {
        await new Promise((r) => setTimeout(r, state.holdEphemeralDiscoverMs));
      }
      response.setHeader("Content-Type", "application/json");
      response.end(payload);
      return;
    }
    if (request.method === "POST" && url.pathname === "/api/ephemeral-shells") {
      if (state.holdEphemeralCreate) {
        state.holdEphemeralCreate = false;
        await new Promise((done) => { state.heldEphemeralCreateResolvers.push(done); });
        if (response.destroyed) return;
      }
      if (state.holdEphemeralCreateMs > 0) {
        await new Promise((r) => setTimeout(r, state.holdEphemeralCreateMs));
      }
      const body = await readJSON(request);
      if (request.headers["x-persea-csrf"] !== CSRF_TOKEN || !body || body.realm !== REALM || body.server !== SERVER) {
        response.writeHead(400, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ code: "invalid_request" }));
        return;
      }
      if (!state.canCreateEphemeral) {
        response.writeHead(403, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ code: "not_permitted" }));
        return;
      }
      if (state.ephemeralCreateError) {
        const status = state.ephemeralCreateError === "at_capacity" ? 409 : 503;
        response.writeHead(status, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ code: state.ephemeralCreateError }));
        return;
      }
      const reqCols = Number.isInteger(body.columns) && body.columns >= 80 && body.columns <= 240 ? body.columns : 120;
      const reqRows = Number.isInteger(body.rows) && body.rows >= 20 && body.rows <= 80 ? body.rows : 36;
      const reqScope = typeof body.workspace_scope === "string" ? body.workspace_scope : "";
      state.ephemeralCreateLog.push({
        realm: body.realm,
        server: body.server,
        source_binding: body.source_binding || "",
        columns: body.columns ?? null,
        rows: body.rows ?? null,
        workspace_scope: reqScope,
      });
      let inheritedPath = "/srv/default-project";
      if (body.source_binding) {
        for (const candidate of state.sessions.values()) {
          if (candidate.source === body.source_binding && candidate.panePath) {
            inheritedPath = candidate.panePath;
            break;
          }
        }
      }
      const hex = crypto.randomBytes(8).toString("hex");
      const name = `persea-ephem-${hex}`;
      const session = makeSession(name, {
        ephemeral: true,
        width: reqCols,
        height: reqRows,
        columns: reqCols,
        rows: reqRows,
        workspaceScope: reqScope,
        panePath: inheritedPath,
        busyCommand: "",
        output: [Buffer.from(`quick-shell ${name} ready\r\n`)],
      });
      state.ephemeralShells.set(session.sessionId, session);
      response.writeHead(201, { "Content-Type": "application/json" });
      response.end(JSON.stringify({
        realm: REALM,
        server: SERVER,
        name: session.name,
        session_id: session.sessionId,
        authority: session.authority,
        width: session.width,
        height: session.height,
        ...(session.workspaceScope ? { workspace_scope: session.workspaceScope } : {}),
        handle: mint("control", session, "ephemeral_create"),
        pane_path: session.panePath,
        pane_command: "bash",
        busy: false,
        can_stage_images: false,
        unified: { state: "open", origin: "birth" },
        expires_at: Date.now() + 120_000,
      }));
      return;
    }
    if (request.method === "POST" && url.pathname === "/api/ephemeral-shells/scope") {
      const body = await readJSON(request);
      if (request.headers["x-persea-csrf"] !== CSRF_TOKEN || !body || !body.authority || typeof body.workspace_scope !== "string" || !body.workspace_scope) {
        response.writeHead(400, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ code: "invalid_scope" }));
        return;
      }
      const sid = body.authority.session_id;
      const session = state.ephemeralShells.get(sid);
      if (!session || session.projection === "missing") {
        response.writeHead(410, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ code: "session_gone" }));
        return;
      }
      session.workspaceScope = body.workspace_scope;
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({
        realm: REALM,
        server: SERVER,
        session_id: session.sessionId,
        workspace_scope: session.workspaceScope,
      }));
      return;
    }
    if (request.method === "DELETE" && url.pathname === "/api/ephemeral-shells") {
      const body = await readJSON(request);
      if (request.headers["x-persea-csrf"] !== CSRF_TOKEN || !body || !body.authority || !body.authority.session_id) {
        response.writeHead(400, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ code: "invalid_request" }));
        return;
      }
      const sid = body.authority.session_id;
      const session = state.ephemeralShells.get(sid);
      if (!session || session.projection === "missing") {
        state.ephemeralScrapLog.push({ session_id: sid, force: Boolean(body.force), outcome: "already_gone" });
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ scrapped: true, already_gone: true }));
        return;
      }
      if (!body.force && session.busyCommand) {
        state.ephemeralScrapLog.push({ session_id: sid, force: false, outcome: "command_running", command: session.busyCommand });
        response.writeHead(409, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ code: "command_running", command: session.busyCommand }));
        return;
      }
      for (const attachment of state.attachments) {
        if (attachment.session === session.name && attachment.socket && !attachment.socket.closed) {
          attachment.close(1000, "scrapped");
        }
      }
      session.projection = "missing";
      session.bindings.clear();
      session.lease = null;
      state.ephemeralShells.delete(sid);
      state.ephemeralScrapLog.push({ session_id: sid, force: Boolean(body.force), outcome: "scrapped" });
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ scrapped: true }));
      return;
    }
    if (request.method === "POST" && url.pathname === "/api/ephemeral-shells/promote") {
      const body = await readJSON(request);
      if (request.headers["x-persea-csrf"] !== CSRF_TOKEN || !body || !body.authority || typeof body.name !== "string" || !body.name) {
        response.writeHead(400, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ code: "invalid_name" }));
        return;
      }
      const sid = body.authority.session_id;
      if (state.holdPromote) {
        state.holdPromote = false;
        await new Promise((done) => { state.heldPromoteResolvers.push(done); });
        if (response.destroyed) return;
      }
      state.promoteLog.push({ sessionId: sid, name: body.name });
      // As the broker does: the count of sessions comes before any look at this one.
      if (state.promoteFull) {
        response.writeHead(409, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ code: "at_capacity" }));
        return;
      }
      if ([...state.sessions.values()].some((item) => item.sessionId === sid && !item.ephemeral && item.projection !== "missing")) {
        response.writeHead(403, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ code: "not_ephemeral" }));
        return;
      }
      const session = state.ephemeralShells.get(sid);
      if (!session || session.projection === "missing") {
        response.writeHead(410, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ code: "session_gone" }));
        return;
      }
      const collision = state.sessions.get(body.name);
      if (collision && collision.projection !== "missing") {
        response.writeHead(409, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ code: "name_taken" }));
        return;
      }
      const oldName = session.name;
      state.sessions.delete(oldName);
      session.name = body.name;
      session.ephemeral = false;
      state.sessions.set(body.name, session);
      state.ephemeralShells.delete(sid);
      for (const attachment of state.attachments) {
        if (attachment.session === oldName) attachment.session = body.name;
      }
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({
        realm: REALM,
        server: SERVER,
        name: session.name,
        session_id: session.sessionId,
        authority: session.authority,
      }));
      return;
    }
    if (request.method === "GET" && url.pathname === "/favicon.ico") {
      state.counters.favicon += 1;
      response.writeHead(204); response.end(); return;
    }
    if (request.method === "GET" && (url.pathname === "/" || url.pathname === "/terminal" || url.pathname === "/workspace" || url.pathname === "/file")) {
      state.counters.documents += 1;
      response.setHeader("Content-Type", "text/html");
      const exact = (url.pathname === "/terminal" || url.pathname === "/workspace") && url.search === "?engine=unified-dev";
      response.setHeader("Content-Security-Policy", exact ? attributeCSP : baseCSP);
      response.setHeader("Set-Cookie", `__Host-persea-terminal-csrf=${CSRF_TOKEN}; Path=/; Secure; SameSite=Strict`);
      let htmlDoc = index;
      const speech = url.pathname !== "/file" && options.speechToText;
      response.setHeader("Permissions-Policy", speech ? "microphone=(self)" : "microphone=()");
      if (speech) {
        const content = JSON.stringify(speech).replaceAll('"', "&quot;");
        htmlDoc = htmlDoc.replace("</head>", `<meta name="persea-speech-to-text" content="${content}"></head>`);
      }
      if (state.usageGauge) {
        htmlDoc = htmlDoc.replace("</head>", '<meta name="persea-usage-gauge" content="1"></head>');
      }
      if (state.fileBrowserRealms.length > 0) {
        htmlDoc = htmlDoc.replace("</head>", `<meta name="persea-file-browser-realms" content="${state.fileBrowserRealms.join(",")}"></head>`);
      }
      if (state.reviewRealms.length > 0) {
        htmlDoc = htmlDoc.replace("</head>", `<meta name="persea-review-realms" content="${state.reviewRealms.join(",")}"></head>`);
      }
      if (state.noteRealms.length > 0) {
        htmlDoc = htmlDoc.replace("</head>", `<meta name="persea-note-realms" content="${state.noteRealms.join(",")}"></head>`);
        htmlDoc = htmlDoc.replace("</head>", `<meta name="persea-notes-root" content="${state.notesRoot}"></head>`);
        if (state.noteImageMaxBytes > 0) {
          htmlDoc = htmlDoc.replace("</head>", `<meta name="persea-note-image-max-bytes" content="${state.noteImageMaxBytes}"></head>`);
        }
      }
      htmlDoc = htmlDoc.replace("</head>", '<meta name="persea-ephemeral-api" content="1"></head>');
      response.end(htmlDoc);
      return;
    }
    const extra = extraDocuments[url.pathname];
    if (extra && request.method === "GET") {
      response.setHeader("Content-Type", extra.type || "text/html");
      response.setHeader("Content-Security-Policy", attributeCSP);
      response.setHeader("Set-Cookie", `__Host-persea-terminal-csrf=${CSRF_TOKEN}; Path=/; Secure; SameSite=Strict`);
      response.end(typeof extra.body === "function" ? extra.body() : fs.readFileSync(extra.file));
      return;
    }
    const file = files[url.pathname];
    if (!file || request.method !== "GET") { response.writeHead(404); response.end("not found"); return; }
    response.setHeader("Content-Type", file.type);
    response.setHeader("Content-Security-Policy", baseCSP);
    response.end(fs.readFileSync(file.file));
  };
  const ownedTLS = options.tls && !options.tlsMaterial ? hermeticTLS() : null;
  const material = options.tls ? options.tlsMaterial ?? ownedTLS : null;
  const server = material
    ? https.createServer({ key: material.key, cert: material.cert }, (request, response) => { void handler(request, response); })
    : http.createServer((request, response) => { void handler(request, response); });

  server.on("upgrade", (request, raw) => {
    state.counters.websockets += 1;
    state.counters.requests += 1;
    state.requestsByPath["/ws"] = (state.requestsByPath["/ws"] || 0) + 1;
    const url = new URL(request.url, "http://localhost");
    const refuse = (status, text) => {
      raw.write(`HTTP/1.1 ${status} ${text}\r\nContent-Type: text/plain\r\nConnection: close\r\nContent-Length: ${Buffer.byteLength(text)}\r\n\r\n${text}`);
      raw.destroy();
    };
    if (url.pathname !== "/ws" || url.search !== "") { refuse(400, "invalid mode"); return; }
    const offered = subprotocols(request);
    if (!offered.values.includes("persea-terminal.v3") || !offered.handle || (offered.mode !== "control" && offered.mode !== "observe")) {
      refuse(400, "invalid mode"); return;
    }
    if (offered.csrf !== CSRF_TOKEN || offered.csrf !== cookieCSRF(request)) { refuse(403, "csrf"); return; }
    const entry = state.handles.get(offered.handle);
    if (!entry || entry.consumed || (offered.takeover ? entry.purpose !== "control-takeover" : entry.purpose !== offered.mode)) {
      refuse(410, "stale snapshot"); return;
    }
    const session = state.sessions.get(entry.session);
    if (!session) { refuse(410, "stale snapshot"); return; }
    if (chargeRateLimit("/ws", session.name)) { refuse(429, "too many requests"); return; }
    entry.consumed = true;
    const accept = crypto.createHash("sha1").update(request.headers["sec-websocket-key"] + WS_GUID).digest("base64");
    raw.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
      + `Sec-WebSocket-Accept: ${accept}\r\nSec-WebSocket-Protocol: persea-terminal.v3\r\n\r\n`);
    nextAttachmentId += 1;
    const attachment = {
      id: nextAttachmentId,
      session: session.name,
      sessionId: session.sessionId,
      handlePurpose: entry.purpose,
      mintedBy: entry.mintedBy,
      takeover: offered.takeover,
      engine: offered.engine || "",
      mode: "OBSERVE",
      modeRequests: [],
      inputResumes: 0,
      frames: [],
      inputs: [],
      closeReason: null,
      socket: null,
      source: session.source,
      holdsLease: false,
      committed: false,
      replayLines: 0,
      offeredHandle: offered.handle,
    };
    state.attachments.push(attachment);
    const socket = new Socket(raw, (text) => onText(text), (reason) => {
      attachment.closeReason = attachment.closeReason || reason;
      if (attachment.holdsLease && session.lease && session.lease.attachment === attachment.id) session.lease = null;
    });
    attachment.socket = socket;
    attachment.close = (code, reason) => { attachment.closeReason = reason; socket.close(code, reason); };
    const closeWith = attachment.close;
    const flowFrame = attachFlow(attachment, socket, () => closeWith(1011, "bad_flow"));

    if (offered.mode === "control") {
      if (session.lease && !offered.takeover) {
        const holderLive = session.lease.foreign || session.lease.stale || (() => {
          const holder = state.attachments.find((entry) => entry.id === session.lease.attachment);
          return holder && holder.socket && !holder.socket.closed;
        })();
        if (holderLive) {
          const refuseLease = () => {
            if (socket.closed) return;
            state.offers.set(offered.handle, { used: false, session: session.name });
            closeWith(1011, "lease_held");
          };
          if (session.holdLeaseRefusalMs > 0) {
            const hold = session.holdLeaseRefusalMs;
            session.holdLeaseRefusalMs = 0;
            setTimeout(refuseLease, hold);
          } else {
            refuseLease();
          }
          return;
        }
        session.lease = null;
      }
      if (offered.takeover && session.lease) {
        if (entry.reclaimHandle) {
          const incumbentHandle = session.lease.foreign ? "__foreign__" : (session.lease.handle || "");
          if (incumbentHandle !== entry.reclaimHandle) {
            state.offers.set(offered.handle, { used: false, session: session.name });
            closeWith(1011, "lease_held");
            return;
          }
        }
        if (session.lease.foreign) {
          session.displacedForeign += 1;
          session.foreignHolder = false;
        } else {
          const holder = state.attachments.find((entry) => entry.id === session.lease.attachment);
          if (holder && holder.socket && !holder.socket.closed) {
            holder.closeReason = "control_displaced";
            holder.socket.close(1000, "control_displaced");
          }
        }
      }
      session.lease = { attachment: attachment.id, handle: offered.handle };
      attachment.holdsLease = true;
    }
    if (attachment.engine === "unified-dev" && session.projection === "adoptable" && !session.adopted) { closeWith(1011, "unified_unavailable"); return; }
    if (session.projection === "missing") { closeWith(1011, "stale_target"); return; }
    if (session.projection === "recovering") { closeWith(1011, "generation_recovering"); return; }
    if (session.projection !== "open" && session.projection !== "adoptable") { closeWith(1011, "unified_unavailable"); return; }
    if (session.closeOnAttach) {
      const reason = session.closeOnAttach;
      session.closeOnAttach = "";
      closeWith(1011, reason);
      return;
    }

    // Broker automaton. Source binding is established at PREPARE, as the front does.
    session.bindings.add(session.source);
    const epoch = "17";
    const cut = "1";
    const frame = (value) => ({ version: 1, source: session.source, epoch, ...value });
    state.counters.replays += 1;
    const offeredResumeRaw = offered.values.find((v) => v.startsWith("persea-resume."));
    attachment.resumeOffer = offeredResumeRaw || null;
    attachment.resumed = false;
    let prepareFrame;
    if (session.resumeSupported) {
      ensureSessionStreamInit(session);
      let matchedResume = false;
      if (offeredResumeRaw) {
        const parts = offeredResumeRaw.slice("persea-resume.".length).split(".");
        if (parts.length === 3 && parts[0] === session.stream) {
          const offerSeq = Number(parts[1]);
          const offerOffset = Number(parts[2]);
          if (Number.isSafeInteger(offerSeq) && Number.isSafeInteger(offerOffset)
            && offerSeq >= 1 && offerSeq <= session.streamSeq
            && offerOffset >= 0 && offerOffset <= session.streamOffset) {
            const deltaChunks = session.streamLog
              .filter((chunk) => chunk.seq > offerSeq)
              .map((chunk) => chunk.data);
            const delta = deltaChunks.length > 0 ? Buffer.concat(deltaChunks) : Buffer.alloc(0);
            if (offerOffset + delta.byteLength === session.streamOffset) {
              matchedResume = true;
              attachment.resumed = true;
              attachment.replayLines = deltaChunks.length;
              prepareFrame = frame({
                type: "PREPARE", cut, kind: "INITIAL", columns: session.columns, rows: session.rows,
                history: [], truncated: false, replay: delta,
                stream: session.stream, resumed: true,
                seq: String(session.streamSeq), offset: String(session.streamOffset),
              });
            }
          }
        }
      }
      if (!matchedResume) {
        const fullReplay = Buffer.concat(session.streamLog.map((chunk) => chunk.data));
        attachment.replayLines = session.output.length;
        prepareFrame = frame({
          type: "PREPARE", cut, kind: "INITIAL", columns: session.columns, rows: session.rows,
          history: [], truncated: false, replay: fullReplay,
          stream: session.stream,
          seq: String(session.streamSeq), offset: String(session.streamOffset),
        });
      }
    } else {
      // Snapshot+tail: the whole journal so far, so a reattach after a typed
      // subscriber close carries the event that triggered it.
      const replayText = (session.replayFocusReporting ? "\x1b[?1004h" : "") + `fixture-replay ${session.name}\r\n` + session.output.map((line) => `${line}\r\n`).join("");
      attachment.replayLines = session.output.length;
      const replay = Buffer.from(replayText, "binary");
      prepareFrame = frame({ type: "PREPARE", cut, kind: "INITIAL", columns: session.columns, rows: session.rows, history: [], truncated: false, replay });
    }
    const sendPrepare = () => socket.sendAttachment(prepareFrame);
    if (session.holdPrepareMs > 0) {
      const hold = session.holdPrepareMs;
      setTimeout(() => { if (!socket.closed) sendPrepare(); }, hold);
    } else {
      sendPrepare();
    }
    let live = false;
    function onText(text) {
      if (flowFrame(text)) return;
      if (text.startsWith(LIVENESS_PREFIX)) {
        const nonce = text.slice(LIVENESS_PREFIX.length + "PING ".length);
        socket.sendText(`${LIVENESS_PREFIX}PONG ${nonce}`);
        return;
      }
      if (text.startsWith("PERSEA-INPUT-RESUME/1")) {
        attachment.inputResumes += 1;
        attachment.frames.push("INPUT_RESUME");
        if (attachment.mode !== "CONTROL") { closeWith(1011, "observe_mode"); return; }
        socket.sendText("PERSEA-INPUT-RESUME/1 RESUMED");
        return;
      }
      let value;
      try { value = JSON.parse(text); } catch { closeWith(1011, "bad_attachment"); return; }
      attachment.frames.push(value.type === "INPUT" ? `INPUT:${JSON.stringify(Buffer.from(value.data, "base64").toString("binary"))}` : value.type === "RESIZE_REQUEST" ? `RESIZE_REQUEST:${value.columns}x${value.rows}` : value.type);
      if (value.type === "READY") {
        if (live || value.cut !== cut) { closeWith(1011, "attachment_failed"); return; }
        live = true;
        attachment.committed = true;
        socket.sendAttachment(frame({ type: "COMMIT", cut }));
        if (session.resumeSupported) {
          if (!attachment.resumed) {
            const liveBuf = Buffer.from(`fixture-live ${session.name}\r\n`, "binary");
            const entry = appendStreamChunk(session, liveBuf);
            socket.sendAttachment(frame({ type: "LIVE", cut, data: liveBuf, seq: String(entry.seq), offset: String(entry.endOffset) }));
          }
          attachment.writeLive = (data, pos) => {
            if (!socket.closed) socket.sendAttachment(frame({ type: "LIVE", cut, data: Buffer.from(`${data}\r\n`, "binary"), ...(pos ? { seq: pos.seq, offset: pos.offset } : {}) }));
          };
        } else {
          socket.sendAttachment(frame({ type: "LIVE", cut, data: Buffer.from(`fixture-live ${session.name}\r\n`, "binary") }));
          attachment.writeLive = (data) => {
            if (!socket.closed) socket.sendAttachment(frame({ type: "LIVE", cut, data: Buffer.from(`${data}\r\n`, "binary") }));
          };
        }
        attachment.setMode = mode => {
          attachment.mode = mode;
          socket.sendAttachment(frame({ type: "MODE", mode }));
        };
        // The front's in-band END: the epoch ended; the socket stays open.
        attachment.endLive = (reason) => { if (!socket.closed) socket.sendAttachment(frame({ type: "END", reason })); };
        return;
      }
      if (!live) { closeWith(1011, "attachment_failed"); return; }
      if (value.type === "MODE_REQUEST") {
        attachment.modeRequests.push(value.mode);
        if (offered.mode === "observe" && value.mode === "CONTROL") { closeWith(1011, "observe_mode"); return; }
        const grantMode = () => {
          if (socket.closed) return;
          attachment.setMode(value.mode);
        };
        if (session.holdModeMs > 0) {
          const hold = session.holdModeMs;
          session.holdModeMs = 0;
          setTimeout(grantMode, hold);
        } else {
          grantMode();
        }
        return;
      }
      if (value.type === "INPUT") {
        // Every INPUT frame gets its result, numbered per socket, as the
        // real server reports it.
        socket.inputCount = (socket.inputCount || 0) + 1;
        if (attachment.mode !== "CONTROL") { socket.sendText(`PERSEA-INPUT/1 ${socket.inputCount} input_refused`); return; }
        attachment.inputs.push(Buffer.from(value.data, "base64").toString("binary"));
        socket.sendText(`PERSEA-INPUT/1 ${socket.inputCount}`);
        return;
      }
      if (value.type === "RESIZE_REQUEST") {
        if (attachment.mode !== "CONTROL") { closeWith(1011, "observe_mode"); return; }
        attachment.resizes = (attachment.resizes || 0) + 1;
        // A committed geometry event on the ordered tail: same cut, new rows,
        // columns unchanged (a vertical fit never changes columns).
        session.rows = value.rows;
        socket.sendAttachment(frame({ type: "PREPARE", cut, kind: "RESIZE", columns: session.columns, rows: value.rows, history: [], truncated: false, replay: "" }));
        return;
      }
      if (value.type === "HISTORY_REQUEST" || value.type === "DEFER") return;
      closeWith(1011, "bad_attachment");
    }
  });

  // Every accepted socket, so close() can release the ones an upgrade took
  // out of the HTTP keep-alive pool.
  const rawSockets = new Set();
  server.on("connection", (socket) => { rawSockets.add(socket); socket.on("close", () => rawSockets.delete(socket)); });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const origin = `${material ? "https" : "http"}://127.0.0.1:${server.address().port}`;
      resolve({
        origin,
        styleNonce: STYLE_NONCE,
        draftScopeFor: (name) => { const session = state.sessions.get(name); return session ? draftScopeFor(session.authority) : undefined; },
        close: () => new Promise((done) => {
          reset([]);
          if (server.closeAllConnections) server.closeAllConnections();
          server.close(() => {
            if (ownedTLS) fs.rmSync(ownedTLS.dir, { recursive: true, force: true });
            done();
          });
          setTimeout(() => { for (const socket of rawSockets) socket.destroy(); }, 100);
        }),
      });
    });
  });
}

module.exports = { startWorkspaceFixture, withWorkspaceTLS, STYLE_NONCE, CSRF_TOKEN, BASE_CSP, ATTRIBUTE_CSP, REALM, SERVER };
