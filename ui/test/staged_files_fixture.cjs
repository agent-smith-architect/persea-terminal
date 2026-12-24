"use strict";

// The front door's staged-attachment surface for browser fixtures: POST and
// PUT /api/session-files, POST /api/session-images, and the staged-path
// answers of GET /api/files/stat and /api/files/raw.

const crypto = require("node:crypto");

const PREVIEW_MAX = 2 * 1024 * 1024;
const EDIT_MAX = 2 * 1024 * 1024;
const TTL_MS = 6 * 3600 * 1000;
const ROOT = "/var/lib/persea-terminal-staging";
const sha256 = (body) => crypto.createHash("sha256").update(body).digest("hex");

function createStagedFiles({ authorized, browserEnabled }) {
  const files = new Map(); // path -> { realm, body, expiresAt }
  const saves = [];        // { path, ifMatch, status }
  let fault = 0;           // status answered by the next saves
  let holdMs = 0;
  let ttlMs = TTL_MS;

  const readBody = async (request) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    return Buffer.concat(chunks);
  };
  const json = (response, status, value) => {
    response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    response.end(JSON.stringify(value));
  };
  const refuse = (response, status, code) => json(response, status, { code, error: `fixture refusal ${code}` });
  const record = (path, file) => ({
    id: /-([0-9a-f]{32})/.exec(path)[1],
    path,
    bytes: file.body.length,
    media_type: path.includes("/img-") ? "image/png" : "text/plain",
    expires_at: file.expiresAt,
  });

  async function save(request, response, url) {
    const path = url.searchParams.get("path") || "";
    const body = await readBody(request);
    const ifMatch = /^"([0-9a-f]{64})"$/.exec(request.headers["if-match"] || "")?.[1];
    const answer = (status, code) => { saves.push({ path, status }); refuse(response, status, code); };
    if (holdMs) await new Promise((resolve) => setTimeout(resolve, holdMs));
    if (fault) { answer(fault, "io"); return; }
    if (!browserEnabled(url.searchParams.get("realm"))) { answer(404, "disabled"); return; }
    if (!ifMatch) { answer(428, "precondition"); return; }
    if (body.length > EDIT_MAX) { answer(413, "too_large"); return; }
    const file = files.get(path);
    if (!file) { answer(404, "not_found"); return; }
    if (!file.body.equals(body) && sha256(file.body) !== ifMatch) { answer(412, "conflict"); return; }
    file.body = body;
    saves.push({ path, status: 200 });
    json(response, 200, record(path, file));
  }

  return {
    control(input) {
      if (input.reset) { files.clear(); saves.length = 0; fault = 0; holdMs = 0; ttlMs = TTL_MS; }
      if (typeof input.stagedSaveFault === "number") fault = input.stagedSaveFault;
      if (typeof input.stagedSaveHoldMs === "number") holdMs = input.stagedSaveHoldMs;
      if (typeof input.stagedTTLMs === "number") ttlMs = input.stagedTTLMs;
      if (typeof input.stagedExpire === "string") files.delete(input.stagedExpire);
      if (input.stagedRewrite) files.get(input.stagedRewrite.path).body = Buffer.from(input.stagedRewrite.base64, "base64");
    },
    snapshot: () => ({
      saves: saves.map((entry) => ({ ...entry })),
      files: [...files].map(([path, file]) => ({ path, bytes: file.body.length, sha256: sha256(file.body), base64: file.body.length < 65536 ? file.body.toString("base64") : "" })),
    }),
    /** Answers a staging request; false when it is not one. */
    async handle(request, response, url) {
      const images = url.pathname === "/api/session-images";
      if (images || url.pathname === "/api/session-files") {
        if (!authorized(request)) { response.writeHead(403); response.end("forbidden\n"); return true; }
        if (request.method === "PUT" && !images) { await save(request, response, url); return true; }
        if (request.method !== "POST") { response.writeHead(405); response.end(); return true; }
        const realm = url.searchParams.get("realm");
        const name = `${images ? "img" : "file"}-${crypto.randomBytes(16).toString("hex")}${images ? ".png" : url.searchParams.get("ext") || ""}`;
        const file = { realm, body: await readBody(request), expiresAt: new Date(Date.now() + ttlMs).toISOString() };
        files.set(`${ROOT}/${realm}/${name}`, file);
        json(response, 201, record(`${ROOT}/${realm}/${name}`, file));
        return true;
      }
      const path = url.searchParams.get("path") || "";
      if (!path.startsWith(`${ROOT}/${url.searchParams.get("realm")}/`) || !browserEnabled(url.searchParams.get("realm"))) return false;
      if (url.pathname !== "/api/files/stat" && url.pathname !== "/api/files/raw") return false;
      const file = files.get(path);
      if (!file) { refuse(response, 404, "not_found"); return true; }
      const name = path.slice(path.lastIndexOf("/") + 1);
      const image = name.startsWith("img-");
      if (url.pathname === "/api/files/stat") {
        json(response, 200, {
          root_label: name, root_path: path, path, rel_path: ".", name, kind: "file",
          size: file.body.length, mod_time: new Date().toISOString(),
          sniffed_mime: image ? "image/png" : "text/plain; charset=utf-8", is_binary: image,
          staged: { expires_at: file.expiresAt, ...(image ? {} : { edit_max_bytes: EDIT_MAX }) },
        });
        return true;
      }
      const inlineText = url.searchParams.get("inline_text") === "1";
      const body = inlineText ? file.body.subarray(0, PREVIEW_MAX) : file.body;
      response.writeHead(200, {
        "Content-Security-Policy": "default-src 'none'; sandbox",
        "Content-Type": image ? "image/png" : inlineText ? "text/plain; charset=utf-8" : "application/octet-stream",
        "X-Persea-File-Truncated": String(body.length < file.body.length),
        "X-Persea-File-Binary": String(image),
        "X-Persea-File-Total-Bytes": String(file.body.length),
      });
      response.end(body);
      return true;
    },
  };
}

module.exports = { createStagedFiles };
