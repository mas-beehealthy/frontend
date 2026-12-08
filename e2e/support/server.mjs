#!/usr/bin/env node
/**
 * BeeHealthy UI-test fixture server (local only; never deployed).
 *
 *   node e2e/support/server.mjs                     synthetic API + storage only
 *   node e2e/support/server.mjs --web-root <dir>    also serve an Expo static export
 *
 * - Listens on 127.0.0.1:4173 only and fails if the port is occupied. When
 *   forked, sends `{ listening: true }` over IPC only from a successful listen.
 * - Serves nothing but the synthetic API (`/api/*`), signed storage tickets
 *   (`/__e2e/storage/:id`) and the exact files under `--web-root` with clean
 *   URLs (`<path>.html`, `<path>/index.html`). Unknown paths are 404; there is
 *   deliberately no catch-all rewrite for dynamic receipt ids.
 * - Never reads `.env`, never contacts an upstream and never forwards requests.
 * - Every response closes its connection (`Connection: close`). A browser only
 *   auto-retries a request that failed on a *reused* keep-alive socket, so this
 *   keeps the "response dropped after commit" scenarios honest.
 * - Records a sanitized journal of API/storage requests (method, path, status,
 *   header presence, sizes, replay equality, write counts — never cookies,
 *   passwords, keys or bodies) at `GET /__e2e/requests`.
 *
 * Control routes (`POST /__e2e/reset`, `GET /__e2e/requests`) are accepted only
 * from the host runner (no Origin) or this exact origin, and only with the
 * bound Host header.
 *
 * When imported, this module exposes `createFixtureServer`/`startServer` for
 * fixture checks on an ephemeral port; the CLI path always binds 127.0.0.1:4173.
 */

import { createReadStream } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";

import {
  DEFAULT_ORIGIN,
  DEFAULT_SCENARIO,
  MAX_UPLOAD_BYTES,
  SCENARIO_NAMES,
  UnknownScenarioError,
  createFixture,
} from "./scenarios.mjs";

export const HOST = "127.0.0.1";
export const PORT = 4173;
/** Mirrors the backend's `bodyLimit`. */
export const MAX_API_BODY_BYTES = 1_000_000;
export const HEALTH_PATH = "/__e2e/health";
export const RESET_PATH = "/__e2e/reset";
export const REQUESTS_PATH = "/__e2e/requests";
export const STORAGE_PREFIX = "/__e2e/storage/";

const HERE = dirname(fileURLToPath(import.meta.url));
/** `.maestro/assets/synthetic-receipt.jpg`, served for seeded receipt images. */
export const SYNTHETIC_RECEIPT_PATH = resolve(HERE, "../../.maestro/assets/synthetic-receipt.jpg");

const USAGE = `Usage: node e2e/support/server.mjs [--web-root <dir>]

Serves the BeeHealthy UI-test fixture on http://${HOST}:${PORT}.
  --web-root <dir>   also serve the Expo static export in <dir> (must contain index.html)
  --scenario <name>  initial scenario (default "${DEFAULT_SCENARIO}"); one of:
                     ${SCENARIO_NAMES.join(", ")}
  --help             show this help
`;

const MIME_TYPES = {
  ".css": "text/css; charset=utf-8",
  ".gif": "image/gif",
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".mp4": "video/mp4",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

const PROTECTED_HEADERS = ["cookie", "authorization", "idempotency-key"];

// ---------------------------------------------------------------------------
// Server
// ---------------------------------------------------------------------------

/**
 * Build the fixture HTTP handler. `state.fixture` may be set after `listen`
 * (the origin is only known once a port is bound).
 */
export function createFixtureServer(options = {}) {
  const log = options.log ?? ((line) => console.log(`[fixture] ${line}`));
  const state = {
    fixture: options.fixture ?? null,
    webRoot: options.webRoot ?? null,
    origin: options.origin ?? DEFAULT_ORIGIN,
    boundAuthority: null, // "127.0.0.1:4173", set by startServer
    journal: [],
  };

  const server = createServer((req, res) => {
    void handleRequest(state, req, res, log).catch((error) => {
      log(`handler crashed: ${error instanceof Error ? error.stack : String(error)}`);
      if (!res.headersSent) {
        sendJson(res, 500, { error: { code: "INTERNAL_ERROR", message: "An unexpected error occurred", details: [] } });
      } else {
        res.destroy();
      }
    });
  });
  // `Connection: close` is set on every response; this only bounds how long an
  // idle (never reused) socket lingers.
  server.keepAliveTimeout = 1_000;
  return { server, state };
}

function parseCli(argv) {
  const options = { webRoot: null, scenario: DEFAULT_SCENARIO, help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--help" || arg === "-h") options.help = true;
    else if (arg === "--web-root" || arg === "--scenario") {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("--")) throw new Error(`${arg} requires a value`);
      index += 1;
      if (arg === "--web-root") options.webRoot = value;
      else options.scenario = value;
    } else throw new Error(`Unknown argument ${JSON.stringify(arg)}`);
  }
  return options;
}

async function resolveWebRoot(dir) {
  let canonical;
  try {
    canonical = await realpath(resolve(dir));
  } catch {
    throw new Error(`--web-root ${JSON.stringify(dir)} is not a directory`);
  }
  const info = await stat(canonical).catch(() => null);
  if (!info?.isDirectory()) throw new Error(`--web-root ${JSON.stringify(dir)} is not a directory`);
  const index = await stat(join(canonical, "index.html")).catch(() => null);
  if (!index?.isFile()) {
    throw new Error(`--web-root ${JSON.stringify(dir)} has no index.html (run \`expo export --platform web\` first)`);
  }
  return canonical;
}

export async function loadSyntheticReceiptJpeg(path = SYNTHETIC_RECEIPT_PATH) {
  const { readFile } = await import("node:fs/promises");
  const bytes = await readFile(path);
  const isJpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (!isJpeg) throw new Error(`${path} is not a JPEG`);
  return bytes;
}

/**
 * Start listening. Resolves once the socket is bound; rejects for an occupied
 * port or an invalid web root. Sends `{ listening: true }` to a parent process
 * (if any) only from the successful `listen` callback.
 */
export async function startServer(options = {}) {
  const host = HOST;
  const port = options.port ?? PORT;
  const log = options.log ?? ((line) => console.log(`[fixture] ${line}`));
  const webRoot = options.webRoot ? await resolveWebRoot(options.webRoot) : null;
  const syntheticJpeg = options.syntheticJpeg ?? (await loadSyntheticReceiptJpeg());

  const { server, state } = createFixtureServer({ log, webRoot });
  await new Promise((resolveListen, rejectListen) => {
    const onError = (error) => {
      server.off("listening", onListening);
      rejectListen(error);
    };
    const onListening = () => {
      server.off("error", onError);
      resolveListen();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen({ host, port, exclusive: true }, () => {
      // Successful bind: this is the only place IPC readiness is signalled.
      if (typeof process.send === "function") process.send?.({ listening: true });
    });
  });
  const address = server.address();
  const authority = `${host}:${address.port}`;
  const origin = `http://${authority}`;
  state.boundAuthority = authority;
  state.origin = origin;
  state.fixture = options.fixture ?? createFixture({ scenario: options.scenario ?? DEFAULT_SCENARIO, syntheticJpeg, origin });
  state.fixture.origin = origin;

  log(`listening on ${origin} (scenario "${state.fixture.scenario}"${webRoot ? `, web root ${webRoot}` : ", API/storage only"})`);
  return {
    server,
    fixture: state.fixture,
    origin,
    authority,
    port: address.port,
    webRoot,
    journal: state.journal,
    close: () =>
      new Promise((done) => {
        server.close(() => done());
        server.closeAllConnections?.();
      }),
  };
}

// ---------------------------------------------------------------------------
// Request handling
// ---------------------------------------------------------------------------

async function handleRequest(state, req, res, log) {
  const requestId = randomUUID();
  res.setHeader("Connection", "close");
  res.setHeader("X-Request-Id", requestId);

  let url;
  try {
    const rawPath = req.url?.split("?", 1)[0];
    if (!rawPath?.startsWith("/") || rawPath.startsWith("//")) throw new Error("Expected an origin-relative path");
    const decoded = decodeURIComponent(rawPath);
    if (/[\u0000-\u001f\\]/.test(decoded) || decoded.split("/").some((part) => part === "." || part === "..")) {
      throw new Error("Unsafe request path");
    }
    url = new URL(req.url, "http://placeholder.invalid");
  } catch {
    return sendJson(res, 400, { error: { code: "INVALID_URL", message: "Malformed request URL", requestId } });
  }
  const pathname = url.pathname;
  const method = req.method ?? "GET";

  if (pathname === HEALTH_PATH) {
    if (method !== "GET") return sendJson(res, 405, { error: { code: "METHOD_NOT_ALLOWED", message: "Use GET", requestId } }, { allow: "GET" });
    return sendJson(res, 200, { ready: true });
  }
  if (pathname === RESET_PATH) {
    if (method !== "POST") return sendJson(res, 405, { error: { code: "METHOD_NOT_ALLOWED", message: "Use POST", requestId } }, { allow: "POST" });
    return handleReset(state, req, res, requestId, log);
  }
  if (pathname === REQUESTS_PATH) {
    if (method !== "GET") return sendJson(res, 405, { error: { code: "METHOD_NOT_ALLOWED", message: "Use GET", requestId } }, { allow: "GET" });
    return handleRequests(state, req, res, requestId);
  }
  if (pathname.startsWith(STORAGE_PREFIX)) return handleApi(state, req, res, url, requestId, log);
  if (pathname.startsWith("/__e2e/")) {
    return sendJson(res, 404, { error: { code: "NOT_FOUND", message: "Resource not found", requestId, details: [] } });
  }

  if ((pathname === "/api" || pathname === "/api/") && method === "GET") {
    return sendJson(res, 200, { status: "ok", service: "beehealthy-fixture" });
  }
  if (pathname === "/api") return handleApi(state, req, res, url, requestId, log);
  if (pathname.startsWith("/api/")) {
    return handleApi(state, req, res, url, requestId, log);
  }

  if (state.webRoot) return serveStatic(state.webRoot, req, res, pathname, method);
  return sendJson(res, 404, { error: { code: "NOT_FOUND", message: "Resource not found", requestId, details: [] } });
}

/** Control routes: host runner (no Origin) or this exact origin, with our Host. */
function isAuthorizedControlRequest(state, req) {
  if (state.boundAuthority && req.headers.host !== state.boundAuthority) return false;
  const origin = req.headers.origin;
  if (origin === undefined) return true; // host runner (curl, Maestro http, node)
  return origin === state.origin;
}

function controlDenied(res, requestId) {
  return sendJson(res, 403, {
    error: { code: "FORBIDDEN", message: "Control routes accept only the host runner or the fixture origin", requestId },
  });
}

async function handleReset(state, req, res, requestId, log) {
  if (!isAuthorizedControlRequest(state, req)) return controlDenied(res, requestId);
  if (req.headers["content-type"]?.split(";", 1)[0].trim() !== "application/json") {
    return sendJson(res, 415, { error: { code: "INVALID_CONTENT_TYPE", message: "Use application/json" } });
  }
  const body = await readBody(req, MAX_API_BODY_BYTES);
  if (body.error) return sendJson(res, body.error.status, { error: { ...body.error.json.error, requestId } });
  let payload;
  try {
    payload = JSON.parse(body.bytes.length ? body.bytes.toString("utf8") : "");
  } catch {
    return sendJson(res, 400, { error: { code: "INVALID_JSON", message: "Request body must be valid JSON", requestId } });
  }
  if (payload === null || typeof payload !== "object" || Array.isArray(payload) || typeof payload.scenario !== "string") {
    return sendJson(res, 400, {
      error: { code: "INVALID_SCENARIO", message: 'Expected {"scenario":"<name>"}', requestId, details: [{ known: SCENARIO_NAMES }] },
    });
  }
  try {
    state.fixture.reset(payload.scenario);
  } catch (error) {
    if (error instanceof UnknownScenarioError) {
      return sendJson(res, 400, { error: { code: "UNKNOWN_SCENARIO", message: error.message, requestId, details: [{ known: SCENARIO_NAMES }] } });
    }
    throw error;
  }
  state.journal.length = 0;
  log(`reset to scenario "${payload.scenario}"`);
  return sendJson(res, 200, { scenario: payload.scenario });
}

function handleRequests(state, req, res, requestId) {
  if (!isAuthorizedControlRequest(state, req)) return controlDenied(res, requestId);
  return sendJson(res, 200, {
    requests: state.journal,
    scenario: state.fixture.scenario,
    writes: { ...state.fixture.writes },
  });
}

async function handleApi(state, req, res, url, requestId, log) {
  const method = req.method ?? "GET";
  const pathname = url.pathname;
  const headers = req.headers;
  const sentHeaders = {
    cookie: headers.cookie !== undefined,
    authorization: headers.authorization !== undefined,
    idempotencyKey: headers["idempotency-key"] !== undefined,
  };

  let result;
  let rawBody = null;
  if (pathname.startsWith(STORAGE_PREFIX)) {
    const storageId = pathname.slice(STORAGE_PREFIX.length).replace(/\/+$/, "");
    if (method === "PUT") {
      const body = await readBody(req, MAX_UPLOAD_BYTES);
      if (body.error) {
        result = { status: body.error.status, json: body.error.json };
      } else {
        result = state.fixture.storagePut({ storageId, headers, body: body.bytes });
      }
    } else if (method === "GET" || method === "HEAD") {
      result = state.fixture.storageGet(storageId);
      if (result) result = { status: 200, ...result };
    } else {
      result = { status: 405, json: { error: { code: "METHOD_NOT_ALLOWED", message: "Use GET, HEAD or PUT" } } };
    }
    if (result === null) result = { status: 404, json: { error: { code: "NOT_FOUND", message: "No such object", details: [] } } };
  } else {
    const route = pathname.slice("/api/".length).replace(/\/+$/, "");
    const needsBody = method === "POST" || method === "PUT" || method === "PATCH" || method === "DELETE";
    if (needsBody) {
      const body = await readBody(req, MAX_API_BODY_BYTES);
      if (body.error) {
        result = { status: body.error.status, json: body.error.json };
      } else {
        rawBody = body.bytes;
      }
    }
    if (result === undefined) {
      const request = { method, route, query: url.searchParams, headers, rawBody };
      result = route === "auth" || route.startsWith("auth/")
        ? state.fixture.handleAuth({ method, route: route.slice("auth".length).replace(/^\//, ""), headers, rawBody })
        : state.fixture.handleApi(request);
    }
  }

  if (result === null) {
    log(`unhandled ${method} ${pathname} -> 404`);
    result = { status: 404, json: { error: { code: "NOT_FOUND", message: "Resource not found", details: [] } } };
  }

  const entry = {
    seq: state.journal.length + 1,
    method,
    path: pathname,
    ...(url.searchParams.size > 0 ? { query: Object.fromEntries(url.searchParams) } : {}),
    status: result.drop ? null : result.status,
    outcome: result.drop ? "dropped" : "response",
    sentHeaders,
    ...(/\/receipts\/[^/]+\/status$/.test(pathname) && result.json?.status
      ? { receiptStatus: result.json.status, retryAfterMs: result.json.retryAfterMs }
      : {}),
    ...(result.journal ?? {}),
  };
  state.journal.push(entry);
  log(`${method} ${pathname}${url.search || ""} -> ${result.drop ? "dropped" : result.status}`);

  if (result.drop) {
    // Commit happened; close before any response byte is written.
    req.socket.destroy();
    return;
  }
  if (result.json?.error && !result.json.error.requestId) result.json.error.requestId = requestId;
  if (result.status === 204) return sendEmpty(res, result.status, result.headers);
  if (result.bytes) {
    return sendBytes(res, req, result.status, result.bytes, result.contentType, result.headers);
  }
  return sendJson(res, result.status, result.json, result.headers);
}

/** Read a request body up to `limit` bytes (rejects larger declared bodies). */
async function readBody(req, limit) {
  const declared = req.headers["content-length"];
  if (declared !== undefined && Number(declared) > limit) {
    req.resume();
    return { error: { status: 413, json: { error: { code: "BODY_TOO_LARGE", message: "Request body is too large" } } } };
  }
  const chunks = [];
  let total = 0;
  try {
    for await (const chunk of req) {
      total += chunk.length;
      if (total > limit) {
        req.destroy();
        return { error: { status: 413, json: { error: { code: "BODY_TOO_LARGE", message: "Request body is too large" } } } };
      }
      chunks.push(chunk);
    }
  } catch {
    return { error: { status: 400, json: { error: { code: "INVALID_BODY", message: "Unable to read request body" } } } };
  }
  return { bytes: Buffer.concat(chunks) };
}

// ---------------------------------------------------------------------------
// Static export
// ---------------------------------------------------------------------------

async function serveStatic(root, req, res, pathname, method) {
  const file = await resolveStaticFile(root, pathname);
  if (!file) return sendJson(res, 404, { error: { code: "NOT_FOUND", message: "Not found", details: [] } });
  if (method !== "GET" && method !== "HEAD") {
    return sendJson(res, 405, { error: { code: "METHOD_NOT_ALLOWED", message: "Use GET or HEAD" } }, { allow: "GET, HEAD" });
  }
  const type = MIME_TYPES[extname(file.path).toLowerCase()] ?? "application/octet-stream";
  const immutable = /(^|\/)_expo\/|(^|\/)assets\//.test(pathname);
  res.setHeader("Content-Type", type);
  res.setHeader("Content-Length", String(file.size));
  res.setHeader("Cache-Control", immutable ? "public, max-age=31536000, immutable" : "no-cache");
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (method === "HEAD") return res.end();
  await new Promise((done) => {
    const stream = createReadStream(file.path);
    stream.on("error", () => {
      if (!res.headersSent) res.statusCode = 500;
      res.end();
      done();
    });
    stream.on("close", done);
    stream.pipe(res);
  });
}

/** Exact file, `<path>.html`, or `<path>/index.html` — nothing else. */
async function resolveStaticFile(root, pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (/[\u0000-\u001f\\]/.test(decoded)) return null;
  if (decoded.split("/").some((segment) => segment.startsWith(".."))) return null;
  if (decoded.split("/").some((segment) => segment.startsWith(".") && segment.length > 1)) return null;
  const relative = decoded.replace(/^\/+/, "");
  const base = join(root, relative);
  const candidates = decoded.endsWith("/") || decoded === ""
    ? [join(base, "index.html")]
    : [base, `${base}.html`, join(base, "index.html")];
  for (const candidate of candidates) {
    const info = await stat(candidate).catch(() => null);
    if (!info?.isFile()) continue;
    const canonical = await realpath(candidate).catch(() => null);
    if (!canonical || !(canonical === root || canonical.startsWith(`${root}${sep}`))) return null;
    return { path: candidate, size: info.size };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Responses
// ---------------------------------------------------------------------------

function applyHeaders(res, headers) {
  for (const [name, value] of Object.entries(headers ?? {})) {
    if (name.toLowerCase() === "set-cookie" && Array.isArray(value)) {
      for (const cookie of value) res.appendHeader?.("set-cookie", cookie);
    } else {
      res.setHeader(name, value);
    }
  }
}

function sendJson(res, status, body, headers) {
  applyHeaders(res, headers);
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  if (body === undefined) return res.end();
  const encoded = JSON.stringify(body);
  res.setHeader("Content-Length", Buffer.byteLength(encoded));
  res.end(encoded);
}

function sendEmpty(res, status, headers) {
  applyHeaders(res, headers);
  res.statusCode = status;
  res.setHeader("Cache-Control", "no-store");
  res.end();
}

function sendBytes(res, req, status, bytes, contentType, headers) {
  applyHeaders(res, headers);
  res.statusCode = status;
  if (contentType) res.setHeader("Content-Type", contentType);
  res.setHeader("Content-Length", String(bytes.length));
  res.setHeader("Cache-Control", "no-store");
  if (req.method === "HEAD") return res.end();
  res.end(bytes);
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

async function main(argv) {
  let options;
  try {
    options = parseCli(argv);
  } catch (error) {
    console.error(`[fixture] ${error.message}\n\n${USAGE}`);
    return 2;
  }
  if (options.help) {
    console.log(USAGE);
    return 0;
  }
  if (!SCENARIO_NAMES.includes(options.scenario)) {
    console.error(`[fixture] Unknown scenario ${JSON.stringify(options.scenario)}. Known: ${SCENARIO_NAMES.join(", ")}`);
    return 2;
  }
  let handle;
  try {
    handle = await startServer({ webRoot: options.webRoot, scenario: options.scenario });
  } catch (error) {
    const code = error?.code;
    if (code === "EADDRINUSE") {
      console.error(
        `[fixture] ${HOST}:${PORT} is already in use. Stop the other process on that port (is a fixture server or the release runner already running?) and retry. Nothing was served.`,
      );
    } else if (code === "EACCES") {
      console.error(`[fixture] Permission denied to listen on ${HOST}:${PORT}.`);
    } else {
      console.error(`[fixture] ${error instanceof Error ? error.message : String(error)}`);
    }
    return 1;
  }
  const shutdown = () => {
    handle.close().finally(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  return new Promise(() => {}); // runs until signalled
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main(process.argv.slice(2)).then(
    (code) => {
      if (code !== undefined) process.exit(code);
    },
    (error) => {
      console.error(`[fixture] ${error instanceof Error ? error.stack : String(error)}`);
      process.exit(1);
    },
  );
}
