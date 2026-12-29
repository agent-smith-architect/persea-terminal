"use strict";
// The real broker, front door and a private tmux server, behind a loopback
// proxy that stands in for Tailscale Serve. The front door can be killed and
// started again on the same state, as in a crash, and the proxy can lose
// answers. Everything lives in one temporary directory.

const childProcess = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const https = require("node:https");
const net = require("node:net");
const path = require("node:path");

const OPERATOR = "operator@example.test";

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(check, label, timeout = 10_000) {
  const end = Date.now() + timeout;
  for (;;) {
    const value = await check();
    if (value === true) return;
    if (Date.now() > end) throw new Error(`${label}: ${JSON.stringify(value)}`);
    await pause(25);
  }
}

function run(command, args, options = {}) {
  const result = childProcess.spawnSync(command, args, { encoding: "utf8", ...options });
  if (result.status !== 0) throw new Error(`${command} ${args.join(" ")}: ${result.error ?? result.stderr}`);
  return result.stdout;
}

/** Builds the server once for the stacks of a run. */
function buildServer(ui) {
  const dir = fs.mkdtempSync("/tmp/pt.build-");
  const binary = path.join(dir, "persea-terminal");
  run("go", ["build", "-o", binary, "./cmd/persea-terminal"], { cwd: path.join(ui, "..") });
  return { ui, binary, remove: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

/**
 * `documents` are extra pages of the test, by path. `intercept(request)` may
 * answer "drop": the front door gets the request, and its answer is lost.
 * Without `sessions` there is no broker: the pages have only the state itself.
 */
async function startComposerStack({ ui, binary }, { tls = false, days = 30, sessions = [], documents = {} } = {}) {
  // Short: a Unix socket's path has about 107 bytes.
  const dir = fs.mkdtempSync("/tmp/pt.composer-");
  fs.chmodSync(dir, 0o700);
  const at = (name) => path.join(dir, name);
  const tmux = (...args) => run("tmux", ["-S", at("tmux.sock"), "-f", at("tmux.conf"), ...args]);
  const children = new Map();
  let server;
  const sockets = new Set();
  const close = async () => {
    server?.close();
    for (const socket of sockets) socket.destroy();
    for (const child of children.values()) child.kill("SIGKILL");
    childProcess.spawnSync("tmux", ["-S", at("tmux.sock"), "kill-server"]);
    fs.rmSync(dir, { recursive: true, force: true });
  };

  const spawn = async (name, args, socket) => {
    const log = fs.openSync(at(`${name}.log`), "a");
    const child = childProcess.spawn(binary, args, { cwd: dir, stdio: ["ignore", log, log] });
    fs.closeSync(log);
    children.set(name, child);
    await until(async () => {
      if (child.exitCode !== null) throw new Error(`${name} stopped: ${fs.readFileSync(at(`${name}.log`), "utf8").slice(-800)}`);
      return new Promise((resolve) => {
        const probe = net.connect(socket, () => { probe.destroy(); resolve(true); });
        probe.on("error", () => resolve("no answer"));
      });
    }, `${name} starts`);
  };

  try {
    fs.cpSync(path.join(ui, "dist"), at("ui"), { recursive: true });
    fs.writeFileSync(at("tmux.conf"), "set -g status off\nset -g history-limit 2000\n");
    const newSession = (name) => tmux("new-session", "-d", "-s", name, "-x", "100", "-y", "30", "PS1='$ ' exec bash --norc --noprofile -i");
    sessions.forEach(newSession);
    fs.mkdirSync(at("journal"), { mode: 0o700 });
    const uid = process.getuid();
    fs.writeFileSync(at("broker.json"), JSON.stringify({
      realm: "local", front_uid: uid, servers: [{ label: "private", socket_path: at("tmux.sock") }],
      session_create: { enabled: true, servers: ["private"] },
      unified_terminal_dev: { enabled: true, server: "private", session: sessions[0] ?? "none", observer_session: "observer", runtime_dir: at("journal") },
    }), { mode: 0o600 });
    if (sessions.length > 0) await spawn("broker", ["broker", "--socket", at("broker.sock"), "--config", at("broker.json")], at("broker.sock"));

    const stack = {
      dir, tmux, newSession, close, intercept: () => undefined, requests: [],
      // The state as it is on disk.
      stored: () => JSON.parse(fs.readFileSync(at("composer-state.json"), "utf8")),
      // Another one in its place, while the front door is down.
      restore: (state) => fs.writeFileSync(at("composer-state.json"), JSON.stringify(state)),
      log: () => fs.readFileSync(at("front.log"), "utf8"),
      killFront: async () => {
        const child = children.get("front");
        const gone = new Promise((resolve) => child.once("exit", resolve));
        child.kill("SIGKILL");
        await gone;
      },
      startFront: async (retention = days) => {
        fs.writeFileSync(at("front.json"), JSON.stringify({
          ingress: { socket_path: at("front.sock"), peer_uid: uid, canonical_host: stack.host, operator_login: OPERATOR, max_connections: 64, ...(tls ? { hermetic_tls: true } : {}) },
          realms: [{ name: "local", socket: at("broker.sock"), broker_uid: uid }],
          alias_store_path: at("aliases.json"), preferences_store_path: at("preferences.json"), workspace_store_path: at("workspaces.json"),
          ...(retention === 0 ? {} : { composer_retention_days: retention }),
        }), { mode: 0o600 });
        await spawn("front", ["front", "--config", at("front.json"), "--static-dir", "ui"], at("front.sock"));
      },
    };

    const forwarded = (request) => ({
      ...request.headers, host: "localhost", "x-forwarded-host": stack.host, "x-forwarded-proto": tls ? "https" : "http",
      "tailscale-user-login": OPERATOR, "tailscale-user-name": "Operator", "tailscale-user-profile-pic": "https://invalid.example.test/p",
      "tailscale-headers-info": "https://tailscale.com/s/serve-headers",
    });
    const handle = (request, response) => {
      const { pathname } = new URL(request.url, "http://localhost");
      if (documents[pathname] !== undefined) {
        const [type, body] = documents[pathname];
        response.writeHead(200, { "Content-Type": type, "Cache-Control": "no-store" }).end(body);
        return;
      }
      const chunks = [];
      request.on("data", (chunk) => chunks.push(chunk));
      request.on("error", () => undefined);
      request.on("end", async () => {
        const body = Buffer.concat(chunks);
        const entry = { method: request.method, pathname, at: Date.now(), agent: request.headers["user-agent"], body: body.toString("utf8") };
        stack.requests.push(entry);
        const verdict = await stack.intercept(entry, response);
        if (response.writableEnded || response.destroyed) return;
        const upstream = http.request({ socketPath: at("front.sock"), method: request.method, path: request.url, headers: forwarded(request) }, (answer) => {
          entry.status = answer.statusCode;
          if (verdict === "drop") {
            answer.resume();
            answer.on("end", () => request.socket.destroy());
            return;
          }
          response.writeHead(answer.statusCode, answer.rawHeaders);
          answer.pipe(response);
        });
        // The front door is down: Tailscale Serve says the same.
        upstream.on("error", () => { if (!response.headersSent) response.writeHead(502).end(); else response.destroy(); });
        upstream.end(body);
      });
    };
    if (tls) {
      run("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-keyout", at("key.pem"), "-out", at("cert.pem"),
        "-days", "1", "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1"]);
      server = https.createServer({ key: fs.readFileSync(at("key.pem")), cert: fs.readFileSync(at("cert.pem")) }, handle);
    } else server = http.createServer(handle);
    server.on(tls ? "secureConnection" : "connection", (socket) => {
      sockets.add(socket);
      socket.on("error", () => undefined);
      socket.on("close", () => sockets.delete(socket));
    });
    server.on("upgrade", (request, socket, head) => {
      stack.requests.push({ method: request.method, pathname: new URL(request.url, "http://localhost").pathname, at: Date.now(), agent: request.headers["user-agent"], body: "" });
      const upstream = net.connect(at("front.sock"), () => {
        if (socket.destroyed) { upstream.destroy(); return; }
        const headers = Object.entries(forwarded(request)).map(([name, value]) => `${name}: ${value}`);
        upstream.write(`${request.method} ${request.url} HTTP/1.1\r\n${headers.join("\r\n")}\r\n\r\n`);
        upstream.write(head);
        socket.pipe(upstream).pipe(socket);
      });
      // Flush any HTTP rejection or immediate WS close frame to the client
      // before destroying socket; abrupt socket.destroy() on upstream close
      // can truncate the 101 handshake under CPU load.
      upstream.on("error", () => socket.destroy());
      upstream.on("close", () => { if (!socket.destroyed) socket.end(() => socket.destroy()); });
      socket.on("error", () => upstream.destroy()).on("close", () => upstream.destroy());
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    stack.host = `127.0.0.1:${server.address().port}`;
    stack.origin = `${tls ? "https" : "http"}://${stack.host}`;
    await stack.startFront();
    return stack;
  } catch (error) {
    await close();
    throw error;
  }
}

module.exports = { buildServer, pause, startComposerStack, until };
