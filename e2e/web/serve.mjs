#!/usr/bin/env node
/**
 * Browser-suite web server: export the Expo web build into an isolated
 * directory, then hand that directory to the local fixture server
 * (`e2e/support/server.mjs --web-root <dir>`), which also serves the
 * synthetic API/storage on 127.0.0.1:4173.
 *
 * Used as Playwright's `webServer` command (`npm run test:ui:web:serve`) and
 * standalone for the recorder (`npm run test:ui:web:record` in another
 * terminal). The server runs in the foreground until it is interrupted.
 *
 * The export is a build separate from the app's normal output:
 * - It never targets the normal `dist/` (or legacy `web-build/`) directory and
 *   refuses to write into any directory it cannot prove is a previous export.
 * - `EXPO_NO_DOTENV=1` keeps `.env` out of the build, so the inlined API origin
 *   is always the fixture origin below.
 *
 * Exits non-zero on: unsafe target, occupied fixture port, missing fixture
 * server, a failed or unusable export, or a failing server child.
 */

import { spawn } from "node:child_process";
import { access, readdir, realpath, stat } from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const FIXTURE_HOST = "127.0.0.1";
const FIXTURE_PORT = 4173;
const FIXTURE_ORIGIN = `http://${FIXTURE_HOST}:${FIXTURE_PORT}`;
const DEFAULT_WEB_ROOT = path.join("artifacts", "ui", "web-export");
/** The app's normal web build outputs; a fixture export must never own them. */
const NORMAL_OUTPUTS = ["dist", "web-build"];
/** Entries that mark a directory as a previous static export. */
const EXPORT_MARKERS = ["index.html", "_expo"];

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = await resolveRealPath(path.resolve(scriptDir, "..", ".."));
const serverScript = path.join(projectRoot, "e2e", "support", "server.mjs");
const expoCli = path.join(projectRoot, "node_modules", "expo", "bin", "cli");
const localEnv = { ...process.env };
delete localEnv.EXPO_TOKEN;

class ServeError extends Error {}

async function main() {
  const webRoot = await resolveSafeWebRoot(process.env.BEEHEALTHY_UI_WEB_ROOT || DEFAULT_WEB_ROOT);
  await ensurePortFree();
  ensure(
    await pathExists(serverScript),
    `Fixture server not found at ${show(serverScript)}. It lives in e2e/support; the browser suite cannot run without it.`,
  );

  console.log(`[test:ui:web:serve] exporting the web build to ${show(webRoot)}`);
  // `expo export` replaces the output directory itself; the guard above is
  // what makes that replacement safe.
  const exportCode = await run(
    process.execPath,
    [expoCli, "export", "--platform", "web", "--output-dir", webRoot],
    {
      env: {
        ...localEnv,
        // Ordinary app config, never the native E2E variant.
        BEEHEALTHY_E2E_NATIVE: "0",
        EXPO_NO_TELEMETRY: "1",
        EXPO_NO_DOTENV: "1",
        EXPO_PUBLIC_API_ORIGIN: FIXTURE_ORIGIN,
      },
    },
  );
  ensure(exportCode === 0, `Expo web export failed (exit ${exportCode}).`);
  ensure(
    await pathExists(path.join(webRoot, "index.html")),
    `Export finished without ${show(path.join(webRoot, "index.html"))}; nothing to serve.`,
  );

  console.log(`[test:ui:web:serve] serving ${show(webRoot)} + synthetic API at ${FIXTURE_ORIGIN}`);
  process.exitCode = await run(process.execPath, [serverScript, "--web-root", webRoot], {
    env: localEnv,
    stdio: "inherit",
    forwardSignals: true,
  });
}

/** Resolves the configured export directory, refusing anything unsafe to replace. */
async function resolveSafeWebRoot(requested) {
  ensure(
    typeof requested === "string" && requested.trim() !== "",
    "BEEHEALTHY_UI_WEB_ROOT must be a non-empty directory path.",
  );
  // Guard both the path as requested and its symlink-resolved form, against
  // each normal output in both forms: a symlink must not let `dist/` (or the
  // project) be replaced under another name, in either direction.
  const lexical = path.resolve(projectRoot, requested);
  const webRoot = await resolveRealPath(lexical);
  const candidates = new Set([lexical, webRoot]);
  const normalOutputs = new Map();
  for (const name of NORMAL_OUTPUTS) {
    const output = path.join(projectRoot, name);
    normalOutputs.set(output, name);
    normalOutputs.set(await resolveRealPath(output), name);
  }
  const refuse = (reason) => {
    throw new ServeError(`Refusing to export into ${show(webRoot)}: ${reason}`);
  };

  for (const candidate of candidates) {
    if (containsPath(candidate, projectRoot)) {
      refuse("it is the project directory or one of its parents.");
    }
    for (const [output, name] of normalOutputs) {
      if (containsPath(candidate, output) || containsPath(output, candidate)) {
        refuse(`it overlaps ${name}/, the app's normal web export output.`);
      }
    }
  }

  // An existing directory may only be replaced when it is empty or clearly an
  // earlier export, so this helper never deletes anything it did not build.
  const info = await stat(webRoot).catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (info && !info.isDirectory()) refuse("it exists and is not a directory.");
  if (info) {
    const entries = await readdir(webRoot);
    const looksLikeExport = EXPORT_MARKERS.every((marker) => entries.includes(marker));
    if (entries.length > 0 && !looksLikeExport) {
      refuse(`it is not empty and does not look like a previous export (missing ${EXPORT_MARKERS.join("/")}).`);
    }
  }
  return webRoot;
}

async function ensurePortFree() {
  const error = await new Promise((resolve) => {
    const probe = net.createServer();
    probe.once("error", resolve);
    probe.listen({ host: FIXTURE_HOST, port: FIXTURE_PORT }, () => probe.close(() => resolve(null)));
  });
  ensure(
    error === null,
    `Port ${FIXTURE_PORT} is already in use${error ? ` (${error.code})` : ""}. Stop whatever is ` +
      "listening (including an earlier `npm run test:ui:web:serve` or fixture server) and retry; " +
      "the browser suite never reuses a fixture process it did not start.",
  );
}

/** Symlink-aware absolute path, resolving the nearest existing ancestors. */
async function resolveRealPath(target) {
  let current = target;
  const rest = [];
  for (;;) {
    try {
      return path.join(await realpath(current), ...rest);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      const parent = path.dirname(current);
      if (parent === current) throw error;
      rest.unshift(path.basename(current));
      current = parent;
    }
  }
}

/** True when `descendant` equals `ancestor` or lives below it. */
function containsPath(ancestor, descendant) {
  const key = (value) => (process.platform === "linux" ? value : value.toLowerCase());
  const relative = path.relative(key(ancestor), key(descendant));
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

async function pathExists(target) {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

function ensure(condition, message) {
  if (!condition) throw new ServeError(message);
}

function show(target) {
  const relative = path.relative(projectRoot, target);
  return relative !== "" && !relative.startsWith("..") ? relative : target;
}

/**
 * Runs a child to completion with inherited stdio and resolves with its exit
 * code (1 when it was terminated by a signal). With `forwardSignals`, SIGINT
 * and SIGTERM reach the child, e.g. when Playwright stops its `webServer`.
 */
function run(command, args, { forwardSignals = false, ...options }) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: projectRoot, stdio: "inherit", ...options });
    if (forwardSignals) {
      for (const signal of ["SIGINT", "SIGTERM"]) {
        process.once(signal, () => {
          if (child.exitCode === null && child.signalCode === null) child.kill(signal);
        });
      }
    }
    child.once("error", reject);
    child.once("exit", (code, signal) => resolve(code ?? (signal ? 1 : 0)));
  });
}

main().catch((error) => {
  console.error(`[test:ui:web:serve] ${error instanceof ServeError ? error.message : error}`);
  process.exitCode = 1;
});
