import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { get } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadSyntheticReceiptJpeg, startServer } from "./server.mjs";

const login = { email: "avery@example.test", password: "BeeHealthy-E2E-123!" };
const json = (value) => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(value) });
const quiet = () => {};

test("fixture enforces reset and sessions without journaling credentials", async (t) => {
  const fixture = await startServer({ port: 0, log: quiet });
  t.after(fixture.close);
  const request = (path, init) => fetch(fixture.origin + path, init);
  const reset = json({ scenario: "workspace" });
  assert.equal((await request("/__e2e/reset", { ...reset, headers: { ...reset.headers, Origin: "https://unrelated.example" } })).status, 403);
  assert.equal((await request("/__e2e/reset", json({ scenario: "unknown" }))).status, 400);
  assert.deepEqual(await (await request("/__e2e/reset", reset)).json(), { scenario: "workspace" });
  assert.equal((await request("/api/pantry")).status, 401);
  const bad = await request("/api/auth/sign-in/email", json({ ...login, password: "incorrect" }));
  assert.equal(bad.status, 401);
  assert.deepEqual(await bad.json(), { code: "INVALID_EMAIL_OR_PASSWORD", message: "Invalid email or password" });
  const signedIn = await request("/api/auth/sign-in/email", json(login));
  assert.equal(signedIn.status, 200);
  const cookie = signedIn.headers.get("set-cookie").split(";")[0];
  const signed = { headers: { Cookie: cookie } };
  const home = await request("/api/receipts?limit=1&status=confirmed", signed);
  assert.equal(home.status, 200);
  assert.match(await home.text(), /Pantry Market/);
  const history = await (await request("/__e2e/requests")).json();
  assert.equal(history.requests.at(-1).sentHeaders.cookie, true);
  assert.ok(!JSON.stringify(history).includes(cookie));
  assert.ok(!JSON.stringify(history).includes(login.password));
  assert.equal((await request("/__e2e/reset", reset)).status, 200);
  assert.deepEqual((await (await request("/__e2e/requests")).json()).requests, []);
  assert.equal(await (await request("/api/auth/get-session", signed)).json(), null);
  assert.equal((await request("/api/pantry", signed)).status, 401);
});

test("signed upload rejects app cookies and parse requires the allocated JPEG", async (t) => {
  const fixture = await startServer({ port: 0, log: quiet });
  t.after(fixture.close);
  const request = (path, init) => fetch(fixture.origin + path, init);
  const signedIn = await request("/api/auth/sign-in/email", json(login));
  const cookie = signedIn.headers.get("set-cookie").split(";")[0];
  const bytes = await loadSyntheticReceiptJpeg();
  const allocationBody = json({ contentType: "image/jpeg", sizeBytes: bytes.length });
  const allocated = await request("/api/receipts/upload", {
    ...allocationBody,
    headers: { ...allocationBody.headers, Cookie: cookie, "Idempotency-Key": "fixture-test-allocation" },
  });
  assert.equal(allocated.status, 201);
  const { receiptId, upload } = await allocated.json();
  const parse = json({});
  parse.headers.Cookie = cookie;
  const parsePath = `/api/receipts/${receiptId}/parse`;
  assert.ok(!(await request(parsePath, parse)).ok);
  const put = { method: "PUT", headers: upload.headers, body: bytes };
  assert.equal((await fetch(upload.url, { ...put, headers: { ...upload.headers, Cookie: cookie } })).status, 403);
  assert.ok((await fetch(upload.url, put)).ok);
  assert.equal((await request(parsePath, parse)).status, 202);
  const statusPath = `/api/receipts/${receiptId}/status`;
  const polling = { headers: { Cookie: cookie } };
  const first = await (await request(statusPath, polling)).json();
  assert.equal(first.status, "processing");
  assert.equal(first.retryAfterMs, 1000);
  assert.equal((await (await request(statusPath, polling)).json()).status, "ready");
  const image = await (await request(`/api/receipts/${receiptId}/image`, polling)).json();
  assert.deepEqual(Buffer.from(await (await fetch(image.url)).arrayBuffer()), bytes);
});

test("fixture serves clean static URLs without dynamic rewrite and rejects unsafe paths", async (t) => {
  const webRoot = await mkdtemp(join(tmpdir(), "beehealthy-fixture-test-"));
  t.after(() => rm(webRoot, { recursive: true, force: true }));
  await assert.rejects(startServer({ port: 0, webRoot, log: quiet }), /index\.html/);
  await writeFile(join(webRoot, "index.html"), "<h1>fixture</h1>");
  await writeFile(join(webRoot, "profile.html"), "<h1>profile</h1>");
  const fixture = await startServer({ port: 0, webRoot, log: quiet });
  t.after(fixture.close);
  const clean = await fetch(`${fixture.origin}/profile`);
  assert.match(clean.headers.get("content-type"), /^text\/html/);
  assert.equal(await clean.text(), "<h1>profile</h1>");
  assert.equal((await fetch(`${fixture.origin}/receipts/any-id`)).status, 404);
  const rawStatus = await new Promise((resolve, reject) => {
    get({ hostname: "127.0.0.1", port: fixture.port, path: "/a/%2e%2e/profile" }, (response) => {
      response.resume();
      resolve(response.statusCode);
    }).on("error", reject);
  });
  assert.equal(rawStatus, 400);
  assert.equal((await fetch(`${fixture.origin}/__e2e/storage/unknown`)).status, 404);
  assert.equal(fixture.journal.at(-1).path, "/__e2e/storage/unknown");
});
