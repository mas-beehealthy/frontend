import { fork, spawn, spawnSync } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { copyFile, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = await realpath(fileURLToPath(new URL("../../", import.meta.url)));
const origin = "http://127.0.0.1:4173";
const app = "com.beehealthy.app.e2e";
const port = "tcp:4173";
const cliEnv = { ...process.env, EXPO_NO_TELEMETRY: "1", EXPO_NO_DOTENV: "1" };
delete cliEnv.EXPO_TOKEN;
const nativeEnv = { ...cliEnv, BEEHEALTHY_E2E_NATIVE: "1", EXPO_PUBLIC_API_ORIGIN: origin };
const processes = new Map();
const groups = process.platform !== "win32";
let interrupted;

function kill(child, signal) {
  if (!child.pid) return;
  try {
    if (groups) process.kill(-child.pid, signal);
    else child.kill(signal);
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
  }
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    interrupted ??= signal;
    for (const child of processes.keys()) kill(child, "SIGTERM");
    setTimeout(() => {
      for (const child of processes.keys()) kill(child, "SIGKILL");
    }, 5000).unref();
  });
}

function checkInterrupt() {
  if (interrupted) throw new Error(`Interrupted by ${interrupted}`);
}

async function options([mode, ...args]) {
  const allowed = {
    build: ["platform", "device"],
    native: ["platform", "device", "suite", "flow", "skip-build"],
    release: ["ios-device", "android-device"],
  };
  if (!Object.hasOwn(allowed, mode)) throw new Error("Use build, native, or release");
  const flags = {};
  while (args.length) {
    const arg = args.shift();
    const key = arg.slice(2);
    if (!arg.startsWith("--") || !allowed[mode].includes(key) || Object.hasOwn(flags, key)) {
      throw new Error(`Invalid or repeated flag: ${arg}`);
    }
    const value = key === "skip-build" ? true : args.shift();
    if (!value || (typeof value === "string" && value.startsWith("-"))) {
      throw new Error(`${arg} needs a value`);
    }
    flags[key] = value;
  }
  if (mode === "release") {
    if (!flags["ios-device"] || !flags["android-device"]) {
      throw new Error("Release requires --ios-device <sim-udid> and --android-device <emulator-serial>");
    }
  } else if (!["ios", "android"].includes(flags.platform) || !flags.device) {
    throw new Error("Use --platform ios|android --device <id>");
  }
  if (flags.suite && !["regression", "smoke"].includes(flags.suite)) {
    throw new Error("Use --suite regression|smoke");
  }
  if (flags.flow) {
    if (flags.suite || !/^[a-z0-9][a-z0-9_-]*\.yml$/i.test(flags.flow)) {
      throw new Error("Use --flow <top-level filename.yml> instead of --suite");
    }
    const file = await lstat(join(root, ".maestro", flags.flow)).catch(() => null);
    if (!file?.isFile()) throw new Error(`Unknown top-level Maestro flow: ${flags.flow}`);
  }
  return { mode, flags };
}

function capture(bin, args, { cwd = root, cleanup = false } = {}) {
  if (!cleanup) checkInterrupt();
  const result = spawnSync(bin, args, { cwd, env: cliEnv, encoding: "utf8", timeout: 20_000, maxBuffer: 16 * 1024 * 1024 });
  if (result.status !== 0) {
    const why = result.error?.message || result.stderr?.trim() || result.stdout?.trim() || result.signal || result.status;
    throw new Error(`${bin} ${args.join(" ")}: ${why}`);
  }
  return result;
}

function watch(child) {
  const done = new Promise((resolve) => {
    let failure;
    child.once("error", (error) => { failure = error; });
    child.once("close", (code, signal) => {
      processes.delete(child);
      resolve({ code, signal, failure });
    });
  });
  processes.set(child, done);
  if (interrupted) kill(child, "SIGTERM");
  return done;
}

async function run(bin, args, { cwd = root, env = cliEnv, log } = {}) {
  checkInterrupt();
  console.log(`[ui] ${bin} ${args.join(" ")}${log ? ` → ${log}` : ""}`);
  const fd = log ? openSync(log, "w") : null;
  let done;
  try {
    const stdio = fd === null ? "inherit" : ["ignore", fd, fd];
    done = watch(spawn(bin, args, { cwd, env, stdio, detached: groups }));
  } finally {
    if (fd !== null) closeSync(fd);
  }
  const { code, signal, failure } = await done;
  checkInterrupt();
  if (code !== 0) throw new Error(`${failure?.message || `${bin} exited with ${signal ?? code}`}${log ? `; see ${log}` : ""}`);
}

const excluded = (path) => {
  const parts = path.split("/");
  return ["ios", "android"].includes(parts[0]) || parts.some((part) =>
    part.startsWith(".env") || [".git", ".expo", ".eas", ".vercel", "node_modules", "dist", "artifacts"].includes(part));
};
const git = (...args) => capture("git", args).stdout;

async function snapshot(dir, commit, output) {
  if (commit) {
    const paths = git("ls-tree", "-r", "-z", commit).split("\0").flatMap((entry) => {
      const split = entry.indexOf("\t");
      const file = entry.slice(split + 1);
      return /^100[67]/.test(entry) && !excluded(file) ? [file] : [];
    });
    if (!paths.length) throw new Error("No files to archive");
    const archive = join(dirname(dir), "source.tar");
    await run("git", ["--literal-pathspecs", "archive", "--format=tar", `--output=${archive}`, commit, "--", ...paths], { log: join(output, "archive.log") });
    await run("tar", ["-xf", archive, "-C", dir]);
    return;
  }
  const files = new Set(git("ls-files", "--cached", "--others", "--exclude-standard", "-z").split("\0"));
  for (const file of files) {
    checkInterrupt();
    if (!file || excluded(file)) continue;
    const from = resolve(root, file);
    if (!from.startsWith(root + sep)) throw new Error(`Unsafe source path: ${file}`);
    const info = await lstat(from).catch((error) => {
      if (["ENOENT", "ENOTDIR"].includes(error.code)) return null;
      throw error;
    });
    if (!info?.isFile() || await realpath(from) !== from) continue;
    const to = join(dir, file);
    await mkdir(dirname(to), { recursive: true });
    await copyFile(from, to);
  }
}

function adb(device, ...args) {
  return capture("adb", ["-s", device, ...args]).stdout.trim();
}

function preflight(platform, device, { build, test }) {
  if (platform === "ios") {
    const devices = JSON.parse(capture("xcrun", ["simctl", "list", "devices", "booted", "--json"]).stdout).devices;
    const iosDevices = Object.entries(devices)
      .filter(([runtime]) => runtime.includes(".iOS-"))
      .flatMap(([, entries]) => entries);
    if (!iosDevices.some((d) => d.udid === device && d.state === "Booted" && d.isAvailable !== false)) {
      throw new Error(`Not a booted iOS simulator: ${device}`);
    }
    if (build) {
      capture("xcodebuild", ["-version"]);
      capture("pod", ["--version"]);
    }
    if (!build) capture("xcrun", ["simctl", "get_app_container", device, app, "app"]);
  } else {
    if (!/^emulator-\d+$/.test(device)) throw new Error(`Not an Android emulator serial: ${device}`);
    if (adb(device, "get-state") !== "device" ||
        !/\nOK$/.test(adb(device, "emu", "avd", "name")) ||
        adb(device, "shell", "getprop", "sys.boot_completed") !== "1") {
      throw new Error(`Android emulator is not booted: ${device}`);
    }
    if (!build && !adb(device, "shell", "pm", "path", app).startsWith("package:")) {
      throw new Error(`Fixture app is not installed on ${device}`);
    }
  }
  if (test || platform === "android") {
    const java = capture("java", ["-version"]);
    const major = Number((java.stderr + java.stdout).match(/version\s+"(\d+)/)?.[1]);
    if (!(major >= 17)) throw new Error("Java 17+ is required");
  }
  if (test && !/^2\.13\.0\s*$/m.test(capture("maestro", ["--version"]).stdout)) {
    throw new Error("Maestro 2.13.0 is required on PATH");
  }
}

async function buildApp(platform, device, cwd, output) {
  const build = join(output, "build");
  await mkdir(build, { recursive: true });
  const args = platform === "ios" ? ["run:ios", "--configuration", "Release"] : ["run:android", "--variant", "release"];
  args.push("--no-bundler", "--device", device);
  if (platform === "ios") args.push("--output", build);
  await run("npx", ["--no-install", "expo", ...args], { cwd, env: nativeEnv, log: join(output, "build.log") });
  if (platform === "ios") {
    const apps = (await readdir(build, { withFileTypes: true })).filter((entry) => entry.isDirectory() && entry.name.endsWith(".app"));
    if (apps.length !== 1) throw new Error(`Expected exactly one built .app in ${build}`);
  } else {
    const dir = join(cwd, "android/app/build/outputs/apk/release");
    const metadata = JSON.parse(await readFile(join(dir, "output-metadata.json"), "utf8"));
    const name = metadata.elements?.length === 1 ? metadata.elements[0].outputFile : null;
    if (typeof name !== "string" || name !== basename(name) || !name.endsWith(".apk")) {
      throw new Error("Expected exactly one APK in Gradle output-metadata.json");
    }
    const from = join(dir, name);
    if (!(await lstat(from)).isFile()) throw new Error(`Not a regular APK: ${from}`);
    await copyFile(from, join(build, name));
  }
}

async function waitForFixture(child, done) {
  let timer;
  const ready = new Promise((resolve) => {
    child.on("message", (message) => { if (message?.listening === true) resolve(true); });
    timer = setTimeout(() => resolve(false), 30_000);
  });
  try {
    if (!await Promise.race([ready, done.then(() => false)])) throw new Error("Owned fixture did not start; see fixture.log");
  } finally {
    clearTimeout(timer);
  }
  checkInterrupt();
  const response = await fetch(`${origin}/__e2e/health`, { signal: AbortSignal.timeout(5000) });
  if (!response.ok || (await response.json()).ready !== true || child.exitCode !== null || child.signalCode !== null) {
    throw new Error("Owned fixture failed its health check; see fixture.log");
  }
}

async function stopFixture(child, done) {
  if (!processes.has(child)) return;
  kill(child, "SIGTERM");
  const timer = setTimeout(() => kill(child, "SIGKILL"), 5000);
  try { await done; } finally { clearTimeout(timer); }
}

function reverseOnPort(list) {
  return list.split("\n").map((line) => line.trim().split(/\s+/).slice(-2)).find(([remote]) => remote === port);
}

async function nativeTests(platform, device, cwd, output, flags, setStage) {
  let child;
  let done;
  let reversed = false;
  let primaryError = false;
  setStage("fixture setup");
  try {
    checkInterrupt();
    const log = openSync(join(output, "fixture.log"), "w");
    try {
      child = fork(join(cwd, "e2e/support/server.mjs"), [], {
        cwd, env: cliEnv, detached: groups, execArgv: [], stdio: ["ignore", log, log, "ipc"],
      });
      done = watch(child);
    } finally {
      closeSync(log);
    }
    await waitForFixture(child, done);
    if (platform === "android") {
      if (reverseOnPort(adb(device, "reverse", "--list"))) throw new Error(`Refusing an existing adb reverse mapping for ${port}`);
      adb(device, "reverse", "--no-rebind", port, port);
      reversed = true;
    }
    setStage("Maestro");
    const selector = flags.flow ? [] : ["--include-tags", flags.suite ?? "regression"];
    await run("maestro", ["--device", device, "test", ...selector, "--format", "junit", "--output", join(output, "junit.xml"), "--test-output-dir", join(output, "test-results"), flags.flow ? `.maestro/${flags.flow}` : ".maestro"], { cwd, env: { ...cliEnv, MAESTRO_CLI_NO_ANALYTICS: "1" }, log: join(output, "maestro.log") });
  } catch (error) {
    primaryError = true;
    throw error;
  } finally {
    try {
      if (reversed) {
        const prefix = ["-s", device, "reverse"];
        const present = reverseOnPort(capture("adb", [...prefix, "--list"], { cleanup: true }).stdout);
        if (present?.[1] === port) capture("adb", [...prefix, "--remove", port], { cleanup: true });
      }
    } catch (error) {
      if (!primaryError) {
        setStage("fixture cleanup");
        throw error;
      }
      console.error(`[ui] Android reverse cleanup: ${error.message}`);
    } finally {
      if (child) await stopFixture(child, done);
    }
  }
}

async function local({ mode, flags }) {
  const release = mode === "release";
  const devices = release ? { ios: flags["ios-device"], android: flags["android-device"] } : { [flags.platform]: flags.device };
  const parent = join(root, "artifacts/ui", release ? "release" : "native");
  await mkdir(parent, { recursive: true });
  const output = await mkdtemp(join(parent, `${new Date().toISOString().replaceAll(":", "-")}-`));
  console.log(`[ui] Artifacts: ${output}`);
  const results = { commit: null, dirty: null, web: { status: "not-run" }, ios: { status: "not-run" }, android: { status: "not-run" } };
  let scratch;
  let platform = release ? "web" : flags.platform;
  let stage = "source metadata";
  const setStage = (next) => { stage = next; };
  try {
    if (release) {
      results.commit = git("rev-parse", "HEAD").trim();
      results.dirty = git("status", "--porcelain=v1", "--untracked-files=all").length !== 0;
    }
    for (const [target, device] of Object.entries(devices)) {
      platform = target;
      setStage("prerequisites");
      preflight(target, device, { build: !flags["skip-build"], test: mode !== "build" });
    }
    let source = root;
    if (!flags["skip-build"]) {
      if (release) platform = "web";
      setStage("snapshot");
      scratch = await mkdtemp(join(tmpdir(), "beehealthy-ui-"));
      source = join(scratch, "project");
      await mkdir(source);
      await snapshot(source, release && !results.dirty ? results.commit : null, output);
      setStage("npm ci");
      await run("npm", ["ci"], { cwd: source, log: join(output, "npm-ci.log") });
    }
    if (release) {
      setStage("Playwright");
      const web = join(output, "web");
      await mkdir(web);
      await run("npm", ["run", "test:ui:web"], {
        cwd: source,
        env: { ...cliEnv, BEEHEALTHY_UI_ARTIFACTS: web, BEEHEALTHY_UI_WEB_ROOT: join(web, "build") },
        log: join(web, "playwright.log"),
      });
      results.web.status = "passed";
    }
    for (const [target, device] of Object.entries(devices)) {
      platform = target;
      const dir = join(output, platform);
      await mkdir(dir);
      if (!flags["skip-build"]) {
        setStage("build and install");
        await buildApp(platform, device, source, dir);
      }
      if (mode !== "build") await nativeTests(platform, device, source, dir, flags, setStage);
      results[platform].status = "passed";
    }
  } catch (error) {
    results[platform] = { status: "failed", stage, reason: error.message };
    throw new Error(`${platform} / ${stage}: ${error.message}`);
  } finally {
    try {
      if (release) await writeFile(join(output, "results.json"), JSON.stringify(results, null, 2) + "\n");
    } finally {
      if (scratch) await rm(scratch, { recursive: true, force: true });
    }
  }
}

try {
  await local(await options(process.argv.slice(2)));
} catch (error) {
  console.error(`[ui] ${error.message}`);
  process.exitCode = interrupted === "SIGINT" ? 130 : interrupted === "SIGTERM" ? 143 : 1;
}
