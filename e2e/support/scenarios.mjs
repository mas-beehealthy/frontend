/**
 * BeeHealthy UI-test fixture: synthetic accounts and API behaviour.
 *
 * Pure in-memory state machine with no HTTP, file or clock side effects of
 * its own; `server.mjs` adapts it to `http`. Everything here is synthetic and
 * test-only: no real accounts, receipts, storage or upstream URLs. It never
 * reads `.env` and never forwards a request.
 *
 * Wire shapes mirror the frontend contracts in `lib/api/*.ts` and the backend
 * handlers in `backend/lambda/routes/*` (Better Auth errors are
 * `{ code, message }`; application errors are `{ error: { code, message } }`).
 *
 * A handler returns one of:
 *   null                                   unknown route (the server logs + 404s)
 *   { status, json }                       JSON response
 *   { status, json?, headers }             JSON + extra headers (Set-Cookie)
 *   { status, bytes, contentType }         raw bytes
 *   { drop: true }                         commit happened, but the connection
 *                                          is closed before any response byte
 * Any result may carry `journal` (sanitized bookkeeping the server records).
 */

import { createHash, randomUUID } from "node:crypto";

// ---------------------------------------------------------------------------
// Public constants
// ---------------------------------------------------------------------------

export const DEFAULT_SCENARIO = "empty";
export const DEFAULT_ORIGIN = "http://127.0.0.1:4173";

/** The one seeded account. Sign-up creates any other account with empty state. */
export const SEED_ACCOUNT = Object.freeze({
  email: "avery@example.test",
  password: "BeeHealthy-E2E-123!",
  name: "Avery QA",
});

export const SESSION_COOKIE_NAME = "better-auth.session_token";
export const SESSION_TTL_MS = 60 * 60 * 1000;
/** Signed upload/image tickets expire five minutes after issuance. */
export const TICKET_TTL_MS = 5 * 60 * 1000;
export const MAX_UPLOAD_BYTES = 10_000_000;
/** `GET /receipts/:id/status` advertises this while the fixture is "reading". */
export const STATUS_RETRY_AFTER_MS = 1000;
/** Same tagging the real presigner signs into `x-amz-tagging`. */
export const STORAGE_TAGGING = "retention=original-90d";
export const MIN_PASSWORD_LENGTH = 8;

export const SCENARIOS = Object.freeze({
  empty: {
    base: "empty",
    description: "Avery's lists are empty.",
  },
  workspace: {
    base: "workspace",
    description:
      "Avery has a confirmed Pantry Market receipt with a pantry row, a ready Draft Market receipt, a suggested swap and 21 confirmed receipts.",
  },
  "upload-retry": {
    base: "empty",
    faults: { uploadAllocationFailures: 1 },
    description: "First upload allocation fails with 500 and allocates nothing.",
  },
  "draft-conflict": {
    base: "workspace",
    faults: { draftConflicts: 1 },
    description:
      "The first PATCH of Draft Market advances its stored version, renames it Server Market and answers 409 VERSION_CONFLICT.",
  },
  "confirm-retry": {
    base: "empty",
    faults: { dropConfirms: 1 },
    description:
      "The first confirmation commits, then the connection closes before any response byte.",
  },
  "pantry-drop": {
    base: "workspace",
    faults: { dropConsumes: 1 },
    description:
      "The first partial consume commits, then the connection closes before any response byte.",
  },
  "profile-retry": {
    base: "workspace",
    faults: { profileFailures: 1 },
    description: "The first GET /users/me answers 503.",
  },
  "swap-rejected": {
    base: "workspace",
    faults: { swapSaveRejections: 1 },
    description: "The first swap save answers 409 without changing state.",
  },
});

export const SCENARIO_NAMES = Object.freeze(Object.keys(SCENARIOS));

export class UnknownScenarioError extends Error {
  constructor(name) {
    super(`Unknown scenario ${JSON.stringify(name)}. Known: ${SCENARIO_NAMES.join(", ")}`);
    this.name = "UnknownScenarioError";
  }
}

// ---------------------------------------------------------------------------
// Stable identities (derived, never random, so every reset looks identical)
// ---------------------------------------------------------------------------

const ID_NAMESPACE = "beehealthy-e2e-fixture-v1";

/** RFC 4122-shaped (version 8) UUID derived from the given parts. */
export function stableUuid(...parts) {
  const bytes = createHash("sha256")
    .update(`${ID_NAMESPACE}:${parts.join("|")}`)
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x80;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function foodSummary(food) {
  return { id: food.id, name: food.name, category: food.category };
}

/** Synthetic catalog. `Oat cereal` starts as a reference record (`fd_OATS001`). */
export const CATALOG = Object.freeze({
  foods: Object.freeze([
    Object.freeze({ id: stableUuid("food", "rolled-oats"), name: "Rolled oats", category: "grains" }),
    Object.freeze({ id: stableUuid("food", "potato-chips"), name: "Potato chips", category: "other" }),
    Object.freeze({ id: stableUuid("food", "plain-popcorn"), name: "Plain popcorn", category: "grains" }),
  ]),
  swap: Object.freeze({
    id: stableUuid("swap", "potato-chips-plain-popcorn"),
    originalItem: "Potato chips",
    suggestedItem: "Plain popcorn",
    similarity: "Salty snack",
    benefit: "Air-popped popcorn keeps the crunch with more fiber and less fat.",
  }),
  oatCerealReference: Object.freeze({ referenceId: "fd_OATS001", name: "Oat cereal", category: "grains" }),
  oatCereal: Object.freeze({ id: stableUuid("food", "oat-cereal"), name: "Oat cereal", category: "grains" }),
});

export const WORKSPACE_RECEIPTS = Object.freeze({
  pantryMarketId: stableUuid("receipt", "pantry-market"),
  draftMarketId: stableUuid("receipt", "draft-market"),
  oldMarketId: stableUuid("receipt", "old-market"),
});

// ---------------------------------------------------------------------------
// Validation helpers (mirror backend/lambda/contracts.ts)
// ---------------------------------------------------------------------------

const MONEY = /^\d+(\.\d{1,2})?$/;
const QUANTITY = /^\d+(\.\d{1,3})?$/;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const IDEMPOTENCY_KEY = /^[\x21-\x7e]{1,200}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const RECEIPT_LIST_STATUSES = ["uploading", "processing", "ready", "confirmed", "failed"];
const PANTRY_STATUSES = ["available", "consumed", "removed", "expired"];
const BASKET_CATEGORIES = ["produce", "grains", "protein", "dairy", "other"];
const MAX_TEXT = 300;
const MAX_MONEY_CENTS = 2147483647n;

const isPlainObject = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function parseMoneyCents(value) {
  if (typeof value !== "string" || value.length === 0 || value.length > 13 || !MONEY.test(value)) {
    return null;
  }
  const [whole, fraction = ""] = value.split(".");
  const cents = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"));
  return cents <= MAX_MONEY_CENTS ? cents : null;
}

export function formatCents(cents) {
  return `${cents / 100n}.${String(cents % 100n).padStart(2, "0")}`;
}

function isQuantity(value) {
  return typeof value === "string" && QUANTITY.test(value) && Number(value) > 0 && Number(value) <= 999_999_999.999;
}

function isDateOnly(value) {
  if (typeof value !== "string" || !DATE_ONLY.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function isTimeZone(value) {
  if (typeof value !== "string" || value.length === 0 || value.length > 100) return false;
  try {
    return new Intl.DateTimeFormat("en", { timeZone: value }).resolvedOptions().timeZone.length > 0;
  } catch {
    return false;
  }
}

/** Exact millisecond arithmetic on decimal strings (up to three decimals). */
function toMillis(value) {
  const [whole, fraction = ""] = value.split(".");
  return BigInt(whole) * 1000n + BigInt(fraction.padEnd(3, "0"));
}

function fromMillis(value) {
  const whole = value / 1000n;
  const fraction = String(value % 1000n).replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : String(whole);
}

function issue(path, code, message) {
  return { path: path.split(".").filter(Boolean), code, message };
}

function fail(status, code, message, details) {
  const error = { code, message };
  if (details) error.details = details;
  return { status, json: { error } };
}

const notFound = (message = "Resource not found") => fail(404, "NOT_FOUND", message, []);
const validationError = (details, message = "Invalid request") =>
  fail(422, "VALIDATION_ERROR", message, details);

function strictKeys(body, allowed, label, issues) {
  for (const key of Object.keys(body)) {
    if (!allowed.includes(key)) {
      issues.push(issue(label, "unrecognized_keys", `Unrecognized key: "${key}"`));
    }
  }
}

function validateReceiptWrite(input, issues, { patch = false } = {}) {
  const optional = patch;
  if (input.store === undefined && optional) {
    // omitted: fine
  } else if (typeof input.store !== "string" || !input.store.trim() || input.store.trim().length > MAX_TEXT) {
    issues.push(issue("store", "too_small", "Store must be 1–300 characters."));
  }
  if (input.date === undefined && optional) {
    // omitted
  } else if (!isDateOnly(input.date)) {
    issues.push(issue("date", "invalid_string", "Enter a valid date (YYYY-MM-DD)."));
  }
  if (input.total === undefined && optional) {
    // omitted
  } else if (parseMoneyCents(input.total) === null) {
    issues.push(issue("total", "invalid_string", "Enter an amount like 19.24 (up to 2 decimals)."));
  }
  if (input.currency !== undefined && input.currency !== "USD") {
    issues.push(issue("currency", "invalid_value", "Currency must be USD."));
  }
  if (input.items === undefined && optional) {
    return;
  }
  if (!Array.isArray(input.items) || input.items.length < 1 || input.items.length > 200) {
    issues.push(issue("items", "too_small", "Add between 1 and 200 items."));
    return;
  }
  input.items.forEach((item, index) => {
    const prefix = `items.${index}`;
    if (!isPlainObject(item)) {
      issues.push(issue(prefix, "invalid_type", "Item must be an object."));
      return;
    }
    strictKeys(item, ["id", "name", "quantity", "lineTotal", "foodId"], prefix, issues);
    if (item.id !== undefined && (typeof item.id !== "string" || !UUID.test(item.id))) {
      issues.push(issue(`${prefix}.id`, "invalid_string", "Item id must be a UUID."));
    }
    if (typeof item.name !== "string" || !item.name.trim() || item.name.trim().length > MAX_TEXT) {
      issues.push(issue(`${prefix}.name`, "too_small", "Item name must be 1–300 characters."));
    }
    if (!isQuantity(item.quantity)) {
      issues.push(issue(`${prefix}.quantity`, "invalid_string", "Enter a quantity greater than 0 (up to 3 decimals)."));
    }
    if (parseMoneyCents(item.lineTotal) === null) {
      issues.push(issue(`${prefix}.lineTotal`, "invalid_string", "Enter an amount like 19.24 (up to 2 decimals)."));
    }
    if (item.foodId !== undefined && item.foodId !== null && (typeof item.foodId !== "string" || !UUID.test(item.foodId))) {
      issues.push(issue(`${prefix}.foodId`, "invalid_string", "Food id must be a UUID."));
    }
  });
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function defaultReview(query) {
  return { nonFood: false, query, suggestions: [] };
}

function defaultProfile() {
  return {
    locale: "en-US",
    timezone: "UTC",
    preferredCurrency: "USD",
    dietaryPreferences: [],
    excludedIngredients: [],
    preferencesJson: {},
  };
}

const INACTIVE_SUBSCRIPTION = Object.freeze({
  plan: "free",
  status: "inactive",
  active: false,
  currentPeriodStart: null,
  currentPeriodEnd: null,
});

function presentSubscription(record) {
  if (!record) return { ...INACTIVE_SUBSCRIPTION };
  return { ...record, active: record.plan === "paid" && record.status === "active" };
}

function emptyAccountData() {
  return {
    receipts: [],
    pantry: [],
    availableSwaps: new Set(),
    swapStates: {},
    profile: defaultProfile(),
    subscription: null,
  };
}

/** Read one cookie from a `Cookie` header value (never logged or stored). */
export function readCookie(header, name) {
  if (typeof header !== "string") return null;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    const key = part.slice(0, index).trim();
    if (key === name || key === `__Secure-${name}`) {
      const value = part.slice(index + 1).trim();
      return value || null;
    }
  }
  return null;
}

function daysBefore(date, days) {
  return new Date(Date.parse(`${date}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);
}

function sha256hex(bytes) {
  return createHash("sha256").update(bytes ?? Buffer.alloc(0)).digest("hex");
}

/** Opaque, filter-scoped pagination cursor (base64url JSON; never decoded by clients). */
function encodeCursor(filter, id) {
  return Buffer.from(JSON.stringify({ f: filter, id })).toString("base64url");
}

function decodeCursor(cursor, filter, rows) {
  let payload;
  try {
    payload = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (!isPlainObject(payload) || payload.f !== filter || typeof payload.id !== "string") return null;
  const index = rows.findIndex((row) => row.id === payload.id);
  return index < 0 ? null : index + 1;
}

function paginate(rows, query, filter, issues) {
  const limitRaw = query.get("limit");
  let limit = 20;
  if (limitRaw !== null) {
    limit = Number(limitRaw);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      issues.push(issue("limit", "too_big", "Limit must be an integer between 1 and 100."));
      return null;
    }
  }
  const cursor = query.get("cursor");
  let start = 0;
  if (cursor) {
    if (cursor.length > 1000) {
      issues.push(issue("cursor", "too_big", "Cursor is too long."));
      return null;
    }
    start = decodeCursor(cursor, filter, rows);
    if (start === null) return "invalid";
  }
  const page = rows.slice(start, start + limit);
  const last = page.at(-1);
  return {
    items: page,
    nextCursor: start + page.length < rows.length && last ? encodeCursor(filter, last.id) : null,
  };
}

// ---------------------------------------------------------------------------
// Fixture
// ---------------------------------------------------------------------------

export class Fixture {
  constructor(options = {}) {
    this.origin = (options.origin ?? DEFAULT_ORIGIN).replace(/\/+$/, "");
    this.now = options.now ?? (() => new Date());
    /** Bytes served for seeded receipt images (the synthetic JPEG asset). */
    this.syntheticJpeg = options.syntheticJpeg ?? null;
    this.reset(options.scenario ?? DEFAULT_SCENARIO);
  }

  /** Rebuild every account, session, fault counter and journal counter. */
  reset(scenarioName = DEFAULT_SCENARIO) {
    const definition = SCENARIOS[scenarioName];
    if (!definition) throw new UnknownScenarioError(scenarioName);
    this.scenario = scenarioName;
    this.baseScenario = definition.base;
    this.faults = { ...(definition.faults ?? {}) };
    this.users = new Map();
    this.sessions = new Map();
    /** Idempotency-key attempts: `${userId}:${keyHash}` → { bodyHash, count }. */
    this.keyAttempts = new Map();
    /** Cumulative committed writes since reset. */
    this.writes = { allocations: 0, confirmations: 0, pantryRows: 0 };
    /** Reference records promoted by `POST /foods/resolve`. */
    this.promotedFoods = new Map();

    const avery = this.createUser(SEED_ACCOUNT, stableUuid("user", "avery"));
    if (definition.base === "workspace") this.seedWorkspace(avery);
    return this;
  }

  takeFault(name) {
    if ((this.faults[name] ?? 0) <= 0) return false;
    this.faults[name] -= 1;
    return true;
  }

  isoNow() {
    return this.now().toISOString();
  }

  createUser({ email, name, password }, id = randomUUID()) {
    const at = this.isoNow();
    const user = {
      id,
      email: email.trim().toLowerCase(),
      name: name.trim(),
      password,
      image: null,
      emailVerified: false,
      createdAt: at,
      updatedAt: at,
      data: emptyAccountData(),
    };
    this.users.set(user.id, user);
    return user;
  }

  findUserByEmail(email) {
    const normalized = email.trim().toLowerCase();
    for (const user of this.users.values()) {
      if (user.email === normalized) return user;
    }
    return null;
  }

  // --- seeding -----------------------------------------------------------

  seedWorkspace(user) {
    const data = user.data;
    const rolledOats = CATALOG.foods[0];
    const at = (date) => `${date}T12:00:00.000Z`;

    const oatsLine = {
      id: stableUuid("line", "pantry-market", "rolled-oats"),
      name: "Rolled oats",
      quantity: "3",
      lineTotal: "4.50",
      foodId: rolledOats.id,
      matchStatus: "matched",
      matchConfidence: "1",
      review: defaultReview("rolled oats"),
    };
    data.receipts.push(
      this.seedReceipt({
        id: WORKSPACE_RECEIPTS.pantryMarketId,
        userId: user.id,
        status: "confirmed",
        version: 3,
        store: "Pantry Market",
        date: "2026-01-20",
        total: "4.50",
        items: [oatsLine],
        createdAt: at("2026-01-20"),
        confirmedAt: at("2026-01-20"),
      }),
    );
    data.pantry.push({
      id: stableUuid("pantry", "rolled-oats"),
      userId: user.id,
      receiptItemId: oatsLine.id,
      foodId: rolledOats.id,
      name: oatsLine.name,
      quantityRemaining: "3",
      unit: "item",
      expiresAt: null,
      status: "available",
      consumedAt: null,
      removedAt: null,
      createdAt: at("2026-01-20"),
      updatedAt: at("2026-01-20"),
    });

    data.receipts.push(
      this.seedReceipt({
        id: WORKSPACE_RECEIPTS.draftMarketId,
        userId: user.id,
        status: "ready",
        version: 3,
        store: "Draft Market",
        date: "2026-01-19",
        total: "4.00",
        items: [
          {
            id: stableUuid("line", "draft-market", "oat-snk"),
            name: "OAT SNK",
            quantity: "2",
            lineTotal: "4.00",
            foodId: null,
            matchStatus: "check",
            review: defaultReview("oat snk"),
          },
        ],
        createdAt: at("2026-01-19"),
      }),
    );

    // 19 extra confirmed receipts on successively earlier days, then the oldest.
    for (let index = 1; index <= 19; index += 1) {
      const date = daysBefore("2026-01-18", index - 1);
      const label = String(index).padStart(2, "0");
      data.receipts.push(
        this.seedReceipt({
          id: stableUuid("receipt", `extra-${label}`),
          userId: user.id,
          status: "confirmed",
          version: 1,
          store: `Fixture Market ${label}`,
          date,
          total: "1.00",
          items: [
            {
              id: stableUuid("line", `extra-${label}`, "staple"),
              name: `Pantry staple ${label}`,
              quantity: "1",
              lineTotal: "1.00",
              foodId: null,
              matchStatus: "check",
              review: defaultReview(`pantry staple ${label}`),
            },
          ],
          createdAt: at(date),
          confirmedAt: at(date),
        }),
      );
    }
    data.receipts.push(
      this.seedReceipt({
        id: WORKSPACE_RECEIPTS.oldMarketId,
        userId: user.id,
        status: "confirmed",
        version: 1,
        store: "Old Market",
        date: "2025-12-30",
        total: "2.00",
        items: [
          {
            id: stableUuid("line", "old-market", "basket"),
            name: "Old Market basket",
            quantity: "1",
            lineTotal: "2.00",
            foodId: null,
            matchStatus: "check",
            review: defaultReview("old market basket"),
          },
        ],
        createdAt: at("2025-12-30"),
        confirmedAt: at("2025-12-30"),
      }),
    );

    data.availableSwaps.add(CATALOG.swap.id);
  }

  seedReceipt({ id, userId, status, version, store, date, total, items, createdAt, confirmedAt = null }) {
    return {
      id,
      userId,
      status,
      version,
      currency: "USD",
      draft: {
        store,
        date,
        total,
        items: items.map((item) => ({ matchConfidence: null, ...item })),
      },
      warnings: [],
      error: null,
      createdAt,
      updatedAt: createdAt,
      confirmedAt,
      deletedAt: null,
      uploadKeyHash: null,
      uploadHash: null,
      confirmKeyHash: null,
      requestHash: null,
      image: {
        storageId: stableUuid("storage", id),
        contentType: "image/jpeg",
        sizeBytes: this.syntheticJpeg?.length ?? 0,
        bytes: null, // seeded images serve the synthetic JPEG
        uploaded: true,
        seeded: true,
      },
      processing: null,
    };
  }

  // --- sessions ----------------------------------------------------------

  issueSession(user, headers) {
    const now = this.now();
    const token = randomUUID().replace(/-/g, "") + randomUUID().replace(/-/g, "");
    const session = {
      id: stableUuid("session", token),
      token,
      userId: user.id,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + SESSION_TTL_MS).toISOString(),
    };
    this.sessions.set(token, session);
    return {
      status: 200,
      headers: {
        "set-cookie": `${SESSION_COOKIE_NAME}=${token}; Max-Age=${SESSION_TTL_MS / 1000}; Path=/; HttpOnly; SameSite=Lax`,
        ...(headers ?? {}),
      },
      session,
    };
  }

  static signOutHeaders() {
    return {
      "set-cookie": `${SESSION_COOKIE_NAME}=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax`,
    };
  }

  authenticate(headers) {
    const token = readCookie(headers?.cookie, SESSION_COOKIE_NAME);
    if (!token) return { session: null, stale: false };
    const session = this.sessions.get(token);
    if (!session) return { session: null, stale: true };
    if (Date.parse(session.expiresAt) <= this.now().getTime()) {
      this.sessions.delete(token);
      return { session: null, stale: true };
    }
    return { session, stale: false };
  }

  publicUser(user) {
    return {
      id: user.id,
      name: user.name,
      email: user.email,
      image: user.image,
      emailVerified: user.emailVerified,
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
    };
  }

  // --- auth routes (paths relative to /api/auth) --------------------------

  handleAuth({ method, route, headers, rawBody }) {
    const key = `${method} ${route}`;
    if (key === "POST sign-in/email" || key === "POST sign-up/email") {
      const result = key === "POST sign-in/email" ? this.signIn(headers, rawBody) : this.signUp(headers, rawBody);
      if (result.json?.error) {
        const { code, message } = result.json.error;
        return { ...result, json: { code, message } };
      }
      return result;
    }
    if (key === "GET get-session") return this.getSession(headers);
    if (key === "POST sign-out") return this.signOut(headers);
    if (key === "GET ok") return { status: 200, json: { ok: true } };
    return null;
  }

  readJson(rawBody, required = true) {
    if (rawBody === null || rawBody.length === 0) {
      return required ? { error: fail(400, "VALIDATION_ERROR", "Validation error: request body is required") } : { value: undefined };
    }
    try {
      return { value: JSON.parse(rawBody.toString("utf8")) };
    } catch {
      return { error: fail(400, "INVALID_JSON", "Request body must be valid JSON", []) };
    }
  }

  signIn(headers, rawBody) {
    const parsed = this.readJson(rawBody);
    if (parsed.error) return parsed.error;
    const body = parsed.value;
    if (!isPlainObject(body) || typeof body.email !== "string" || typeof body.password !== "string") {
      return fail(400, "VALIDATION_ERROR", "Validation error: email and password are required");
    }
    if (!EMAIL.test(body.email.trim())) return fail(400, "INVALID_EMAIL", "Invalid email");
    const user = this.findUserByEmail(body.email);
    if (!user || user.password !== body.password) {
      return fail(401, "INVALID_EMAIL_OR_PASSWORD", "Invalid email or password");
    }
    const issued = this.issueSession(user);
    return {
      status: 200,
      headers: issued.headers,
      json: { redirect: false, token: issued.session.token, user: this.publicUser(user) },
    };
  }

  signUp(headers, rawBody) {
    const parsed = this.readJson(rawBody);
    if (parsed.error) return parsed.error;
    const body = parsed.value;
    if (
      !isPlainObject(body) ||
      typeof body.name !== "string" ||
      !body.name.trim() ||
      typeof body.email !== "string" ||
      typeof body.password !== "string"
    ) {
      return fail(400, "VALIDATION_ERROR", "Validation error: name, email and password are required");
    }
    if (!EMAIL.test(body.email.trim())) return fail(400, "INVALID_EMAIL", "Invalid email");
    if (body.password.length < MIN_PASSWORD_LENGTH) return fail(400, "PASSWORD_TOO_SHORT", "Password too short");
    if (body.password.length > 128) return fail(400, "PASSWORD_TOO_LONG", "Password too long");
    if (this.findUserByEmail(body.email)) {
      return fail(422, "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL", "User already exists. Use another email.");
    }
    const user = this.createUser({ email: body.email, name: body.name, password: body.password });
    const issued = this.issueSession(user);
    return {
      status: 200,
      headers: issued.headers,
      json: { redirect: false, token: issued.session.token, user: this.publicUser(user) },
    };
  }

  getSession(headers) {
    const { session, stale } = this.authenticate(headers);
    if (!session) {
      return {
        status: 200,
        headers: stale ? Fixture.signOutHeaders() : undefined,
        json: null,
      };
    }
    const user = this.users.get(session.userId);
    if (!user) {
      this.sessions.delete(session.token);
      return { status: 200, headers: Fixture.signOutHeaders(), json: null };
    }
    return {
      status: 200,
      json: {
        session: { ...session, ipAddress: null, userAgent: null },
        user: this.publicUser(user),
      },
    };
  }

  signOut(headers) {
    const { session } = this.authenticate(headers);
    if (session) this.sessions.delete(session.token);
    return { status: 200, headers: Fixture.signOutHeaders(), json: { success: true } };
  }

  // --- application routes (paths relative to /api) ------------------------

  handleApi(request) {
    const { method, route, headers } = request;
    const { session } = this.authenticate(headers);
    if (!session) return fail(401, "UNAUTHENTICATED", "Authentication required");
    const user = this.users.get(session.userId);
    if (!user) return fail(401, "UNAUTHENTICATED", "Authentication required");
    request.user = user;
    return this.dispatch(request);
  }

  dispatch(request) {
    const { method, route } = request;
    let match;

    if (route === "receipts/upload" && method === "POST") return this.uploadReceipt(request);
    if (route === "receipts" && method === "POST") return this.confirmReceipt(request);
    if (route === "receipts" && method === "GET") return this.listReceipts(request);
    if ((match = /^receipts\/([^/]+)\/parse$/.exec(route)) && method === "POST") {
      return this.parseReceipt(request, match[1]);
    }
    if ((match = /^receipts\/([^/]+)\/status$/.exec(route)) && method === "GET") {
      return this.receiptStatus(request, match[1]);
    }
    if ((match = /^receipts\/([^/]+)\/image$/.exec(route)) && method === "GET") {
      return this.receiptImage(request, match[1]);
    }
    if ((match = /^receipts\/([^/]+)$/.exec(route))) {
      if (method === "GET") return this.getReceipt(request, match[1]);
      if (method === "PATCH") return this.patchReceipt(request, match[1]);
      if (method === "DELETE") return this.deleteReceipt(request, match[1]);
    }
    if (route === "foods/search" && method === "GET") return this.searchFoods(request);
    if (route === "foods/resolve" && method === "POST") return this.resolveFood(request);
    if (route === "pantry" && method === "GET") return this.listPantry(request);
    if ((match = /^pantry\/([^/]+)\/consume$/.exec(route)) && method === "POST") {
      return this.consumePantry(request, match[1]);
    }
    if ((match = /^pantry\/([^/]+)\/remove$/.exec(route)) && (method === "POST" || method === "DELETE")) {
      return this.removePantry(request, match[1]);
    }
    if ((match = /^pantry\/([^/]+)$/.exec(route)) && method === "PATCH") {
      return this.patchPantry(request, match[1]);
    }
    if (route === "basket/summary" && method === "GET") return this.basketSummary(request);
    if (route === "users/me" && method === "GET") return this.currentUser(request);
    if (route === "users/me/profile" && method === "PUT") return this.replaceProfile(request);
    if (route === "users/me/profile" && method === "PATCH") return this.updateProfile(request);
    if (route === "users/me/profile" && method === "DELETE") return this.resetProfile(request);
    if (route === "users/me/subscription" && method === "PATCH") return this.updateSubscription(request);
    if (route === "swaps/suggest" && method === "GET") return this.suggestSwaps(request);
    if (route === "swaps" && method === "GET") return this.listSwaps(request);
    if ((match = /^swaps\/([^/]+)\/state$/.exec(route))) {
      if (method === "PUT") return this.setSwapState(request, match[1]);
      if (method === "DELETE") return this.resetSwapState(request, match[1]);
    }
    if (route === "recommendations/current" && method === "GET") return this.recommendation(request);
    return null;
  }

  /** Path params must be UUID-shaped, as the backend's `z.uuid()` requires. */
  pathId(raw) {
    let id;
    try {
      id = decodeURIComponent(raw);
    } catch {
      return null;
    }
    return UUID.test(id) ? id : null;
  }

  invalidPathId(label) {
    return validationError([issue(label, "invalid_string", "Invalid id")]);
  }

  ownedReceipt(user, id) {
    const receipt = user.data.receipts.find((row) => row.id === id && row.status !== "deleted");
    return receipt ?? null;
  }

  foodById(foodId) {
    return CATALOG.foods.find((food) => food.id === foodId) ?? this.promotedFoods.get(foodId) ?? null;
  }

  isKnownFood(foodId) {
    return this.foodById(foodId) !== null;
  }

  receiptResource(receipt) {
    return {
      id: receipt.id,
      status: receipt.status,
      version: receipt.version,
      currency: receipt.currency,
      draft: {
        store: receipt.draft.store,
        date: receipt.draft.date,
        total: receipt.draft.total,
        items: receipt.draft.items.map((item) => {
          const food = item.foodId ? this.foodById(item.foodId) : null;
          const resource = {
            id: item.id,
            name: item.name,
            quantity: item.quantity,
            lineTotal: item.lineTotal,
            foodId: item.foodId ?? null,
            matchStatus: item.foodId ? item.matchStatus : "check",
            matchConfidence: item.matchConfidence ?? null,
            food: food ? foodSummary(food) : null,
          };
          if (item.review) resource.review = { nonFood: false, suggestions: [], ...item.review };
          return resource;
        }),
      },
      warnings: [...receipt.warnings],
      error: receipt.error,
    };
  }

  idempotency(request) {
    const raw = request.headers?.["idempotency-key"];
    if (typeof raw !== "string" || !IDEMPOTENCY_KEY.test(raw)) return null;
    return { keyHash: sha256hex(Buffer.from(raw, "utf8")), key: raw };
  }

  /** Remember a keyed attempt and report how it relates to earlier ones. */
  trackKeyAttempt(user, keyHash, bodyHash) {
    const entry = this.keyAttempts.get(`${user.id}:${keyHash}`);
    const replay = {
      repeatedKey: entry !== undefined,
      identicalBody: entry ? entry.bodyHash === bodyHash : null,
    };
    this.keyAttempts.set(`${user.id}:${keyHash}`, {
      bodyHash,
      count: (entry?.count ?? 0) + 1,
    });
    return replay;
  }

  writesSnapshot() {
    return { ...this.writes };
  }

  ticketUrl(storageId) {
    return `${this.origin}/__e2e/storage/${storageId}`;
  }

  ticketExpiry() {
    return new Date(this.now().getTime() + TICKET_TTL_MS).toISOString();
  }

  uploadTicket(receipt) {
    return {
      receiptId: receipt.id,
      upload: {
        url: this.ticketUrl(receipt.image.storageId),
        headers: {
          "Content-Type": receipt.image.contentType,
          "x-amz-tagging": STORAGE_TAGGING,
        },
        expiresAt: this.ticketExpiry(),
        maxBytes: MAX_UPLOAD_BYTES,
      },
    };
  }

  uploadReceipt(request) {
    const parsed = this.readJson(request.rawBody);
    if (parsed.error) return parsed.error;
    const body = parsed.value;
    const issues = [];
    if (!isPlainObject(body)) {
      return validationError([issue("", "invalid_type", "Expected an object")]);
    }
    strictKeys(body, ["contentType", "sizeBytes"], "", issues);
    if (typeof body.contentType !== "string") issues.push(issue("contentType", "invalid_type", "Expected a string"));
    if (!Number.isInteger(body.sizeBytes) || body.sizeBytes <= 0) {
      issues.push(issue("sizeBytes", "invalid_type", "Expected a positive integer"));
    }
    if (issues.length) return validationError(issues);
    if (body.contentType !== "image/jpeg") {
      return fail(415, "UNSUPPORTED_MEDIA_TYPE", "Unsupported media type");
    }
    if (body.sizeBytes > MAX_UPLOAD_BYTES) return fail(413, "UPLOAD_TOO_LARGE", "Upload too large");

    const idempotency = this.idempotency(request);
    if (!idempotency) return validationError([issue("idempotency-key", "invalid_string", "Idempotency-Key header is required")]);
    const bodyHash = sha256hex(request.rawBody);
    const user = request.user;
    const replay = this.trackKeyAttempt(user, idempotency.keyHash, bodyHash);
    const journal = { replay, writes: this.writesSnapshot() };

    if (this.takeFault("uploadAllocationFailures")) {
      return { status: 500, json: { error: { code: "INTERNAL_ERROR", message: "An unexpected error occurred", details: [] } }, journal };
    }

    const prior = user.data.receipts.find((row) => row.uploadKeyHash === idempotency.keyHash);
    if (prior) {
      if (prior.uploadHash !== bodyHash || !["uploading", "failed"].includes(prior.status)) {
        return { ...fail(409, "IDEMPOTENCY_CONFLICT", "Idempotency key was already used for a different upload"), journal };
      }
      return { status: 201, json: this.uploadTicket(prior), journal };
    }

    const now = this.isoNow();
    const receipt = {
      id: randomUUID(),
      userId: user.id,
      status: "uploading",
      version: 1,
      currency: "USD",
      draft: { store: "", date: "", total: "", items: [] },
      warnings: [],
      error: null,
      createdAt: now,
      updatedAt: now,
      confirmedAt: null,
      deletedAt: null,
      uploadKeyHash: idempotency.keyHash,
      uploadHash: bodyHash,
      confirmKeyHash: null,
      requestHash: null,
      image: {
        storageId: randomUUID(),
        contentType: body.contentType,
        sizeBytes: body.sizeBytes,
        bytes: null,
        uploaded: false,
        seeded: false,
      },
      processing: null,
    };
    user.data.receipts.push(receipt);
    this.writes.allocations += 1;
    journal.writes = this.writesSnapshot();
    return { status: 201, json: this.uploadTicket(receipt), journal };
  }

  /** Signed storage PUT: exact signed headers, exact allocated size, real image bytes. */
  storagePut(request) {
    const { storageId, headers, body } = request;
    const receipt = this.findReceiptByStorageId(storageId);
    if (!receipt || receipt.image.seeded) return notFound("No such upload");
    const journal = {};
    if (headers.cookie !== undefined || headers.authorization !== undefined || headers["idempotency-key"] !== undefined) {
      journal.rejected = "unexpected-credential-header";
      return fail(403, "SIGNATURE_MISMATCH", "The upload request included headers that are not part of its signature.");
    }
    const image = receipt.image;
    if (headers["content-type"] !== image.contentType || headers["x-amz-tagging"] !== STORAGE_TAGGING) {
      journal.rejected = "signed-header-mismatch";
      return fail(403, "SIGNATURE_MISMATCH", "The upload request headers do not match its signature.");
    }
    if (!body || body.length === 0) return fail(400, "INVALID_UPLOAD", "The upload body is empty.");
    if (body.length > image.sizeBytes) return fail(413, "ENTITY_TOO_LARGE", "The upload exceeds its allocated size.");
    if (body.length !== image.sizeBytes) {
      return fail(400, "INVALID_UPLOAD", "The upload size does not match its allocation.");
    }
    const isJpeg = body[0] === 0xff && body[1] === 0xd8 && body[2] === 0xff &&
      body.at(-2) === 0xff && body.at(-1) === 0xd9;
    if (!isJpeg) return fail(400, "INVALID_UPLOAD", "The upload is not a JPEG.");
    image.bytes = Buffer.from(body);
    image.uploaded = true;
    receipt.updatedAt = this.isoNow();
    return {
      status: 200,
      headers: { etag: `"${stableUuid("etag", storageId, image.sizeBytes)}"` },
      bytes: Buffer.alloc(0),
      contentType: null,
      journal,
    };
  }

  findReceiptByStorageId(storageId) {
    for (const user of this.users.values()) {
      const receipt = user.data.receipts.find(
        (row) => row.image && row.image.storageId === storageId && row.status !== "deleted",
      );
      if (receipt) return receipt;
    }
    return null;
  }

  storageGet(storageId) {
    const receipt = this.findReceiptByStorageId(storageId);
    if (!receipt || !receipt.image.uploaded) return null;
    if (receipt.image.seeded) {
      if (!this.syntheticJpeg) return fail(503, "STORAGE_UNAVAILABLE", "Synthetic image unavailable");
      return { bytes: this.syntheticJpeg, contentType: "image/jpeg" };
    }
    return { bytes: receipt.image.bytes, contentType: receipt.image.contentType };
  }

  // --- parse / status -----------------------------------------------------

  /** What "OCR" reads from the synthetic receipt image. */
  parsedDraft() {
    return {
      store: "Fixture Grocer",
      date: "2026-01-15",
      total: "4.00",
      items: [
        {
          id: randomUUID(),
          name: "OAT SNK",
          quantity: "2",
          lineTotal: "4.00",
          foodId: null,
          matchStatus: "check",
          matchConfidence: null,
          review: defaultReview("oat snk"),
        },
      ],
    };
  }

  parseReceipt(request, rawId) {
    const parsed = this.readJson(request.rawBody);
    if (parsed.error) return parsed.error;
    if (!isPlainObject(parsed.value) || Object.keys(parsed.value).length > 0) {
      return validationError([issue("", "invalid_type", "Expected an empty object")]);
    }
    const id = this.pathId(rawId);
    if (!id) return this.invalidPathId("id");
    const receipt = this.ownedReceipt(request.user, id);
    if (!receipt) return notFound();
    if (["processing", "ready", "confirmed"].includes(receipt.status)) {
      return { status: receipt.status === "processing" ? 202 : 200, json: this.receiptResource(receipt) };
    }
    if (!(receipt.image && receipt.image.contentType && receipt.image.uploaded)) {
      return fail(409, "INVALID_RECEIPT_STATE", "Upload the receipt image before reading it");
    }
    const now = this.isoNow();
    receipt.status = "processing";
    receipt.processing = { token: randomUUID(), startedAt: now, polls: 0 };
    receipt.version += 1;
    receipt.error = null;
    receipt.updatedAt = now;
    return { status: 202, json: this.receiptResource(receipt) };
  }

  receiptStatus(request, rawId) {
    const id = this.pathId(rawId);
    if (!id) return this.invalidPathId("id");
    const receipt = this.ownedReceipt(request.user, id);
    if (!receipt) return notFound();
    if (receipt.status === "processing" && receipt.processing) {
      receipt.processing.polls += 1;
      if (receipt.processing.polls === 1) {
        // First poll: still reading.
        return {
          status: 200,
          json: { id: receipt.id, status: "processing", version: receipt.version, error: null, retryAfterMs: STATUS_RETRY_AFTER_MS },
        };
      }
      const now = this.isoNow();
      receipt.draft = this.parsedDraft();
      receipt.warnings = [];
      receipt.status = "ready";
      receipt.processing = null;
      receipt.version += 1;
      receipt.updatedAt = now;
    }
    const snapshot = {
      id: receipt.id,
      status: receipt.status,
      version: receipt.version,
      error: receipt.error,
    };
    if (snapshot.status === "processing") snapshot.retryAfterMs = STATUS_RETRY_AFTER_MS;
    return { status: 200, json: snapshot };
  }

  receiptImage(request, rawId) {
    const id = this.pathId(rawId);
    if (!id) return this.invalidPathId("id");
    const receipt = this.ownedReceipt(request.user, id);
    if (!receipt) return notFound();
    if (!receipt.image) return notFound();
    if (!(receipt.image.uploaded && ["ready", "confirmed", "failed"].includes(receipt.status))) {
      return fail(409, "IMAGE_NOT_PARSED", "The original image is not available yet");
    }
    return { status: 200, json: { url: this.ticketUrl(receipt.image.storageId), expiresAt: this.ticketExpiry() } };
  }

  getReceipt(request, rawId) {
    const id = this.pathId(rawId);
    if (!id) return this.invalidPathId("id");
    const receipt = this.ownedReceipt(request.user, id);
    if (!receipt) return notFound();
    return { status: 200, json: this.receiptResource(receipt) };
  }

  // --- writes -------------------------------------------------------------

  /** Apply a validated write body to a receipt (mirrors backend `applyWrite`). */
  applyWrite(receipt, input, user) {
    const ids = new Set();
    const priorItems = new Map(receipt.draft.items.map((item) => [item.id, item]));
    const items = input.items.map((item) => {
      if (item.id && !priorItems.has(item.id)) {
        const error = fail(422, "FOREIGN_ITEM_ID", "Item does not belong to this receipt");
        throw error;
      }
      const id = item.id ?? randomUUID();
      if (ids.has(id)) throw fail(422, "DUPLICATE_ITEM_ID", "Duplicate item id");
      ids.add(id);
      if (item.foodId && !this.isKnownFood(item.foodId)) {
        throw fail(422, "INVALID_FOOD_ID", "Unknown food");
      }
      const prior = item.id ? priorItems.get(item.id) : undefined;
      const preserved =
        item.foodId && prior?.foodId === item.foodId && prior.matchConfidence !== null && prior.name === item.name
          ? { matchConfidence: prior.matchConfidence }
          : { matchConfidence: null };
      return {
        id,
        name: item.name.trim(),
        quantity: item.quantity.trim(),
        lineTotal: formatCents(parseMoneyCents(item.lineTotal)),
        foodId: item.foodId ?? null,
        matchStatus: item.foodId ? "matched" : "check",
        ...preserved,
      };
    });
    receipt.draft = {
      store: input.store.trim(),
      date: input.date.trim(),
      total: formatCents(parseMoneyCents(input.total)),
      items,
    };
    const sum = items.reduce((total, item) => total + parseMoneyCents(item.lineTotal), 0n);
    receipt.warnings = sum === parseMoneyCents(receipt.draft.total) ? [] : ["TOTAL_MISMATCH"];
    void user;
  }

  patchReceipt(request, rawId) {
    const id = this.pathId(rawId);
    if (!id) return this.invalidPathId("id");
    const receipt = this.ownedReceipt(request.user, id);
    if (!receipt) return notFound();
    const parsed = this.readJson(request.rawBody);
    if (parsed.error) return parsed.error;
    const input = parsed.value;
    if (!isPlainObject(input)) return validationError([issue("", "invalid_type", "Expected an object")]);
    const issues = [];
    strictKeys(input, ["store", "date", "total", "currency", "items", "expectedVersion"], "", issues);
    if (!Number.isInteger(input.expectedVersion) || input.expectedVersion < 1) {
      issues.push(issue("expectedVersion", "invalid_type", "Expected a positive integer"));
    }
    validateReceiptWrite(input, issues, { patch: true });
    if (issues.length) return validationError(issues);

    // Scenario fault: the server-side draft changed underneath this edit.
    if (receipt.id === WORKSPACE_RECEIPTS.draftMarketId && this.takeFault("draftConflicts")) {
      receipt.version += 1;
      receipt.draft.store = "Server Market";
      receipt.updatedAt = this.isoNow();
      return fail(409, "VERSION_CONFLICT", "The receipt changed on the server");
    }

    if (input.expectedVersion !== receipt.version) {
      return fail(409, "VERSION_CONFLICT", "The receipt changed on the server");
    }
    if (receipt.status !== "ready") return fail(409, "IMMUTABLE_RECEIPT", "Confirmed receipts are read-only");
    const merged = {
      store: input.store ?? receipt.draft.store,
      date: input.date ?? receipt.draft.date,
      total: input.total ?? receipt.draft.total,
      currency: "USD",
      items: (input.items ?? receipt.draft.items).map((item) => ({
        id: item.id,
        name: item.name,
        quantity: item.quantity,
        lineTotal: item.lineTotal,
        foodId: item.foodId ?? null,
      })),
    };
    try {
      this.applyWrite(receipt, merged, request.user);
    } catch (error) {
      if (error?.json?.error) return error;
      throw error;
    }
    receipt.version += 1;
    receipt.updatedAt = this.isoNow();
    return { status: 200, json: this.receiptResource(receipt) };
  }

  confirmPantry(user, receipt, now) {
    for (const item of receipt.draft.items) {
      if (user.data.pantry.some((row) => row.receiptItemId === item.id)) continue;
      user.data.pantry.push({
        id: randomUUID(),
        userId: user.id,
        receiptItemId: item.id,
        foodId: item.foodId ?? null,
        name: item.name,
        quantityRemaining: item.quantity,
        unit: "item",
        expiresAt: null,
        status: "available",
        consumedAt: null,
        removedAt: null,
        createdAt: now,
        updatedAt: now,
      });
      this.writes.pantryRows += 1;
    }
  }

  confirmReceipt(request) {
    const parsed = this.readJson(request.rawBody);
    if (parsed.error) return parsed.error;
    const input = parsed.value;
    if (!isPlainObject(input)) return validationError([issue("", "invalid_type", "Expected an object")]);
    const issues = [];
    strictKeys(input, ["store", "date", "total", "currency", "items", "receiptId", "expectedVersion"], "", issues);
    if (input.receiptId !== undefined && (typeof input.receiptId !== "string" || !UUID.test(input.receiptId))) {
      issues.push(issue("receiptId", "invalid_string", "receiptId must be a UUID"));
    }
    if (input.expectedVersion !== undefined && (!Number.isInteger(input.expectedVersion) || input.expectedVersion < 1)) {
      issues.push(issue("expectedVersion", "invalid_type", "Expected a positive integer"));
    }
    validateReceiptWrite(input, issues);
    if (issues.length) return validationError(issues);

    const idempotency = this.idempotency(request);
    if (!idempotency) return validationError([issue("idempotency-key", "invalid_string", "Idempotency-Key header is required")]);
    const bodyHash = sha256hex(request.rawBody);
    const user = request.user;
    const replay = this.trackKeyAttempt(user, idempotency.keyHash, bodyHash);
    const journal = { replay, writes: this.writesSnapshot() };

    const data = user.data;
    const prior = data.receipts.find(
      (row) => row.confirmKeyHash === idempotency.keyHash || row.uploadKeyHash === idempotency.keyHash,
    );
    if (prior && prior.status === "confirmed") {
      if (prior.requestHash !== bodyHash) {
        return { ...fail(409, "IDEMPOTENCY_CONFLICT", "Idempotency key was already used for a different receipt"), journal };
      }
      return { status: 200, json: this.receiptResource(prior), journal };
    }
    if (prior && prior.id !== input.receiptId) {
      return { ...fail(409, "IDEMPOTENCY_CONFLICT", "Idempotency key was already used for a different receipt"), journal };
    }

    const now = this.isoNow();
    let receipt;
    if (input.receiptId) {
      receipt = this.ownedReceipt(user, input.receiptId);
      if (!receipt) return { ...notFound(), journal };
      if (input.expectedVersion === undefined || input.expectedVersion !== receipt.version) {
        return { ...fail(409, "VERSION_CONFLICT", "The receipt changed on the server"), journal };
      }
      if (!["ready", "failed"].includes(receipt.status)) {
        return { ...fail(409, "INVALID_RECEIPT_STATE", "Only a ready receipt can be confirmed"), journal };
      }
    } else {
      receipt = {
        id: randomUUID(),
        userId: user.id,
        status: "ready",
        version: 1,
        currency: "USD",
        draft: { store: "", date: "", total: "", items: [] },
        warnings: [],
        error: null,
        createdAt: now,
        updatedAt: now,
        confirmedAt: null,
        deletedAt: null,
        uploadKeyHash: null,
        uploadHash: null,
        confirmKeyHash: null,
        requestHash: null,
        image: null,
        processing: null,
      };
      data.receipts.push(receipt);
    }
    try {
      this.applyWrite(receipt, input, user);
    } catch (error) {
      if (error?.json?.error) return { ...error, journal };
      throw error;
    }
    receipt.status = "confirmed";
    receipt.confirmedAt = now;
    receipt.updatedAt = now;
    receipt.version += input.receiptId ? 1 : 0;
    receipt.confirmKeyHash = idempotency.keyHash;
    receipt.requestHash = bodyHash;
    this.confirmPantry(user, receipt, now);
    this.writes.confirmations += 1;
    journal.writes = this.writesSnapshot();
    journal.committed = true;

    if (this.takeFault("dropConfirms")) return { drop: true, journal };
    return { status: input.receiptId ? 200 : 201, json: this.receiptResource(receipt), journal };
  }

  deleteReceipt(request, rawId) {
    const id = this.pathId(rawId);
    if (!id) return this.invalidPathId("id");
    const receipt = this.ownedReceipt(request.user, id);
    if (!receipt) return notFound();
    const parsed = this.readJson(request.rawBody);
    if (parsed.error) return parsed.error;
    const input = parsed.value;
    if (!isPlainObject(input)) return validationError([issue("", "invalid_type", "Expected an object")]);
    const issues = [];
    strictKeys(input, ["expectedVersion"], "", issues);
    if (!Number.isInteger(input.expectedVersion) || input.expectedVersion < 1) {
      issues.push(issue("expectedVersion", "invalid_type", "Expected a positive integer"));
    }
    if (issues.length) return validationError(issues);
    if (input.expectedVersion !== receipt.version) {
      return fail(409, "VERSION_CONFLICT", "The receipt changed on the server");
    }
    const now = this.isoNow();
    receipt.status = "deleted";
    receipt.deletedAt = now;
    receipt.updatedAt = now;
    receipt.version += 1;
    receipt.processing = null;
    if (receipt.image && !receipt.image.seeded) receipt.image.bytes = null;
    const itemIds = new Set(receipt.draft.items.map((item) => item.id));
    for (const row of request.user.data.pantry) {
      if (itemIds.has(row.receiptItemId) && row.status !== "removed") {
        row.status = "removed";
        row.removedAt = now;
        row.updatedAt = now;
      }
    }
    return { status: 204 };
  }

  listReceipts(request) {
    const issues = [];
    const query = request.query;
    const status = query.get("status");
    if (status !== null && !RECEIPT_LIST_STATUSES.includes(status)) {
      issues.push(issue("status", "invalid_value", "Unknown receipt status"));
    }
    for (const key of query.keys()) {
      if (!["limit", "cursor", "status"].includes(key)) issues.push(issue(key, "unrecognized_keys", `Unrecognized key: "${key}"`));
    }
    const filter = status ?? "all";
    const sorted = request.user.data.receipts
      .filter((row) => row.status !== "deleted" && (status === null || row.status === status))
      .sort((a, b) => b.draft.date.localeCompare(a.draft.date) || b.id.localeCompare(a.id))
      .map((row) => ({
        id: row.id,
        version: row.version,
        store: row.draft.store,
        date: row.draft.date,
        dateLabel: row.draft.date,
        itemCount: row.draft.items.length,
        total: row.draft.total ? Number(row.draft.total) : null,
        currency: row.currency,
        status: row.status,
      }));
    const page = paginate(sorted, query, filter, issues);
    if (page === "invalid") return fail(422, "INVALID_CURSOR", "The cursor no longer matches this list");
    if (page === null) return validationError(issues);
    return { status: 200, json: page };
  }

  // --- foods --------------------------------------------------------------

  foodSearchHits(query) {
    const needle = query.trim().toLowerCase();
    if (needle.length < 2 || !CATALOG.oatCereal.name.toLowerCase().includes(needle)) return [];
    return [
      {
        id: null,
        referenceId: CATALOG.oatCerealReference.referenceId,
        name: CATALOG.oatCerealReference.name,
        category: CATALOG.oatCerealReference.category,
        score: 0.9,
      },
    ];
  }

  searchFoods(request) {
    const issues = [];
    const query = request.query;
    for (const key of query.keys()) {
      if (!["q", "limit"].includes(key)) issues.push(issue(key, "unrecognized_keys", `Unrecognized key: "${key}"`));
    }
    const q = query.get("q");
    const limitRaw = query.get("limit");
    const limit = limitRaw === null ? 10 : Number(limitRaw);
    if (typeof q !== "string" || q.trim().length < 2 || q.trim().length > 100) {
      issues.push(issue("q", "too_small", "q must be 2–100 characters"));
    }
    if (!Number.isInteger(limit) || limit < 1 || limit > 20) {
      issues.push(issue("limit", "too_big", "limit must be an integer between 1 and 20"));
    }
    if (issues.length) return validationError(issues);
    return { status: 200, json: this.foodSearchHits(q).slice(0, limit) };
  }

  resolveFood(request) {
    const parsed = this.readJson(request.rawBody);
    if (parsed.error) return parsed.error;
    const input = parsed.value;
    if (!isPlainObject(input)) return validationError([issue("", "invalid_type", "Expected an object")]);
    const issues = [];
    strictKeys(input, ["referenceId"], "", issues);
    if (typeof input.referenceId !== "string" || !/^fd_[A-Za-z0-9]{6,32}$/.test(input.referenceId)) {
      issues.push(issue("referenceId", "invalid_string", "referenceId must be an OpenNutrition reference id"));
    }
    if (issues.length) return validationError(issues);
    if (input.referenceId !== CATALOG.oatCerealReference.referenceId) return notFound();
    this.promotedFoods.set(CATALOG.oatCereal.id, CATALOG.oatCereal);
    return { status: 200, json: foodSummary(CATALOG.oatCereal) };
  }

  // --- pantry -------------------------------------------------------------

  pantryResource(row) {
    const food = row.foodId ? this.foodById(row.foodId) : null;
    return { ...row, userId: undefined, food: food ? foodSummary(food) : null };
  }

  listPantry(request) {
    const issues = [];
    const query = request.query;
    const status = query.get("status") ?? "available";
    if (!PANTRY_STATUSES.includes(status)) issues.push(issue("status", "invalid_value", "Unknown pantry status"));
    for (const key of query.keys()) {
      if (!["limit", "cursor", "status"].includes(key)) issues.push(issue(key, "unrecognized_keys", `Unrecognized key: "${key}"`));
    }
    const sorted = request.user.data.pantry
      .filter((row) => row.status === status)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
      .map((row) => this.pantryResource(row));
    const page = paginate(sorted, query, status, issues);
    if (page === "invalid") return fail(422, "INVALID_CURSOR", "The cursor no longer matches this list");
    if (page === null) return validationError(issues);
    return { status: 200, json: page };
  }

  ownedPantry(user, rawId) {
    const id = this.pathId(rawId);
    if (!id) return { error: this.invalidPathId("id") };
    const row = user.data.pantry.find((item) => item.id === id);
    return row ? { row } : { error: notFound() };
  }

  patchPantry(request, rawId) {
    const found = this.ownedPantry(request.user, rawId);
    if (found.error) return found.error;
    const parsed = this.readJson(request.rawBody);
    if (parsed.error) return parsed.error;
    const input = parsed.value;
    if (!isPlainObject(input)) return validationError([issue("", "invalid_type", "Expected an object")]);
    const issues = [];
    strictKeys(input, ["quantity", "expires_at"], "", issues);
    if (input.quantity !== undefined && !isQuantity(input.quantity)) {
      issues.push(issue("quantity", "invalid_string", "Enter a quantity greater than 0 (up to 3 decimals)."));
    }
    if (input.expires_at !== undefined && input.expires_at !== null && !isDateOnly(input.expires_at)) {
      issues.push(issue("expires_at", "invalid_string", "Enter a valid date (YYYY-MM-DD)."));
    }
    if (Object.keys(input).length === 0) issues.push(issue("", "custom", "At least one field required"));
    if (issues.length) return validationError(issues);
    const row = found.row;
    if (row.status !== "available") return fail(409, "PANTRY_UNAVAILABLE", "This pantry item is no longer available");
    if (input.quantity !== undefined) row.quantityRemaining = input.quantity;
    if (input.expires_at !== undefined) row.expiresAt = input.expires_at;
    row.updatedAt = this.isoNow();
    return { status: 200, json: this.pantryResource(row) };
  }

  consumePantry(request, rawId) {
    const found = this.ownedPantry(request.user, rawId);
    if (found.error) return found.error;
    const parsed = this.readJson(request.rawBody);
    if (parsed.error) return parsed.error;
    const input = parsed.value;
    if (!isPlainObject(input)) return validationError([issue("", "invalid_type", "Expected an object")]);
    const all = input.all === true && Object.keys(input).every((key) => key === "all");
    const partial = Object.keys(input).length === 1 && typeof input.qty === "string";
    if (!all && !partial) {
      return validationError([issue("", "custom", 'Expected {qty} or {all:true}')]);
    }
    if (partial && !isQuantity(input.qty)) {
      return validationError([issue("qty", "invalid_string", "Enter a quantity greater than 0 (up to 3 decimals).")]);
    }
    const row = found.row;
    if (row.status !== "available") return fail(409, "PANTRY_UNAVAILABLE", "This pantry item is no longer available");
    const remaining = toMillis(row.quantityRemaining);
    const qty = all ? remaining : toMillis(input.qty);
    if (qty > remaining) return fail(422, "INSUFFICIENT_QUANTITY", "Not enough quantity remaining");
    const now = this.isoNow();
    const result = remaining - qty;
    row.quantityRemaining = fromMillis(result);
    if (result === 0n) {
      row.status = "consumed";
      row.consumedAt = now;
    }
    row.updatedAt = now;

    // Scenario fault: a partial consume commits but its response is lost.
    if (partial && this.takeFault("dropConsumes")) return { drop: true, journal: { committed: true } };
    return { status: 200, json: this.pantryResource(row) };
  }

  removePantry(request, rawId) {
    const found = this.ownedPantry(request.user, rawId);
    if (found.error) return found.error;
    const row = found.row;
    if (row.status !== "removed") {
      row.status = "removed";
      row.removedAt = this.isoNow();
      row.updatedAt = row.removedAt;
    }
    return { status: 204 };
  }

  basketSummary(request) {
    const issues = [];
    const query = request.query;
    const from = query.get("from");
    const to = query.get("to");
    if (from !== null && !isDateOnly(from)) issues.push(issue("from", "invalid_string", "Enter a valid date"));
    if (to !== null && !isDateOnly(to)) issues.push(issue("to", "invalid_string", "Enter a valid date"));
    if (from && to && from > to) issues.push(issue("", "custom", "from must not be after to"));
    for (const key of query.keys()) {
      if (!["from", "to"].includes(key)) issues.push(issue(key, "unrecognized_keys", `Unrecognized key: "${key}"`));
    }
    if (issues.length) return validationError(issues);
    const data = request.user.data;
    const eligible = data.receipts.filter(
      (row) => row.status === "confirmed" && (!from || row.draft.date >= from) && (!to || row.draft.date <= to),
    );
    const itemIds = new Set(eligible.flatMap((row) => row.draft.items.map((item) => item.id)));
    const rows = data.pantry.filter((row) => row.status === "available" && itemIds.has(row.receiptItemId));
    const counts = new Map(BASKET_CATEGORIES.map((id) => [id, 0]));
    for (const row of rows) {
      const category = row.foodId ? this.foodById(row.foodId)?.category ?? "other" : "other";
      if (!counts.has(category)) counts.set("other", counts.get("other") + 1);
      else counts.set(category, counts.get(category) + 1);
    }
    return {
      status: 200,
      json: {
        categories: [...counts].map(([id, count]) => ({ id, label: id[0].toUpperCase() + id.slice(1), count })),
        receiptCount: eligible.length,
        itemCount: rows.length,
      },
    };
  }

  // --- users --------------------------------------------------------------

  currentUser(request) {
    if (this.takeFault("profileFailures")) {
      return fail(503, "TEMPORARILY_UNAVAILABLE", "The service is temporarily unavailable. Try again.");
    }
    const user = request.user;
    return {
      status: 200,
      json: {
        id: user.id,
        name: user.name,
        email: user.email,
        image: user.image ?? null,
        profile: user.data.profile,
        subscription: presentSubscription(user.data.subscription),
      },
    };
  }

  validateProfileFields(input, issues) {
    const check = (key, valid, message) => {
      if (input[key] !== undefined && !valid(input[key])) {
        issues.push(issue(key, "invalid_string", message));
      }
    };
    const stringList = (value) =>
      Array.isArray(value) && value.length <= 100 && value.every((item) => typeof item === "string" && item.trim() && item.length <= 100);
    check("locale", (v) => v === "en-US", "locale must be en-US");
    check("timezone", isTimeZone, "Enter a valid IANA time zone");
    check("preferredCurrency", (v) => v === "USD", "preferredCurrency must be USD");
    check("dietaryPreferences", stringList, "Expected a list of ingredients or diets");
    check("excludedIngredients", stringList, "Expected a list of ingredients");
    check("preferencesJson", (v) => isPlainObject(v), "Expected an object");
  }

  replaceProfile(request) {
    const parsed = this.readJson(request.rawBody);
    if (parsed.error) return parsed.error;
    const input = parsed.value;
    if (!isPlainObject(input)) return validationError([issue("", "invalid_type", "Expected an object")]);
    const issues = [];
    strictKeys(input, ["locale", "timezone", "preferredCurrency", "dietaryPreferences", "excludedIngredients", "preferencesJson"], "", issues);
    this.validateProfileFields(input, issues);
    if (issues.length) return validationError(issues);
    request.user.data.profile = { ...defaultProfile(), ...input };
    return { status: 200, json: { profile: request.user.data.profile } };
  }

  updateProfile(request) {
    const parsed = this.readJson(request.rawBody);
    if (parsed.error) return parsed.error;
    const input = parsed.value;
    if (!isPlainObject(input)) return validationError([issue("", "invalid_type", "Expected an object")]);
    const issues = [];
    strictKeys(input, ["locale", "timezone", "preferredCurrency", "dietaryPreferences", "excludedIngredients", "preferencesJson"], "", issues);
    this.validateProfileFields(input, issues);
    if (issues.length) return validationError(issues);
    request.user.data.profile = { ...request.user.data.profile, ...input };
    return { status: 200, json: { profile: request.user.data.profile } };
  }

  resetProfile(request) {
    request.user.data.profile = defaultProfile();
    return { status: 204 };
  }

  updateSubscription(request) {
    const parsed = this.readJson(request.rawBody);
    if (parsed.error) return parsed.error;
    const input = parsed.value;
    if (!isPlainObject(input) || typeof input.active !== "boolean" || Object.keys(input).length !== 1) {
      return validationError([issue("", "invalid_type", "Expected {active}")]);
    }
    const data = request.user.data;
    const now = this.now();
    const at = now.toISOString();
    if (input.active) {
      const continuing =
        data.subscription?.plan === "paid" && data.subscription.status === "active";
      data.subscription = {
        plan: "paid",
        status: "active",
        currentPeriodStart: continuing ? data.subscription.currentPeriodStart ?? at : at,
        currentPeriodEnd: null,
      };
    } else if (data.subscription) {
      data.subscription = {
        plan: "free",
        status: "inactive",
        currentPeriodStart: data.subscription.currentPeriodStart,
        currentPeriodEnd: at,
      };
    }
    return { status: 200, json: { subscription: presentSubscription(data.subscription) } };
  }

  // --- discovery ----------------------------------------------------------

  swapView() {
    return {
      id: CATALOG.swap.id,
      originalItem: CATALOG.swap.originalItem,
      suggestedItem: CATALOG.swap.suggestedItem,
      similarity: CATALOG.swap.similarity,
      benefit: CATALOG.swap.benefit,
    };
  }

  suggestSwaps(request) {
    const issues = [];
    for (const key of request.query.keys()) {
      if (key !== "limit") issues.push(issue(key, "unrecognized_keys", `Unrecognized key: "${key}"`));
    }
    const limitRaw = request.query.get("limit");
    const limit = limitRaw === null ? 20 : Number(limitRaw);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      issues.push(issue("limit", "too_big", "limit must be an integer between 1 and 100"));
    }
    if (issues.length) return validationError(issues);
    const data = request.user.data;
    const items = [...data.availableSwaps].filter((id) => !data.swapStates[id]).map(() => this.swapView());
    return { status: 200, json: { items: items.slice(0, limit), generating: false } };
  }

  listSwaps(request) {
    const state = request.query.get("state");
    const issues = [];
    for (const key of request.query.keys()) {
      if (key !== "state") issues.push(issue(key, "unrecognized_keys", `Unrecognized key: "${key}"`));
    }
    if (state !== "saved" && state !== "dismissed") {
      issues.push(issue("state", "invalid_value", "state must be saved or dismissed"));
    }
    if (issues.length) return validationError(issues);
    const data = request.user.data;
    const items = [...data.availableSwaps].filter((id) => data.swapStates[id] === state).map(() => this.swapView());
    return { status: 200, json: { items } };
  }

  setSwapState(request, rawId) {
    const id = this.pathId(rawId);
    if (!id) return this.invalidPathId("id");
    if (!request.user.data.availableSwaps.has(id)) return notFound();
    const parsed = this.readJson(request.rawBody);
    if (parsed.error) return parsed.error;
    const input = parsed.value;
    if (!isPlainObject(input) || Object.keys(input).length !== 1 || (input.state !== "saved" && input.state !== "dismissed")) {
      return validationError([issue("state", "invalid_value", "state must be saved or dismissed")]);
    }
    if (this.takeFault("swapSaveRejections")) {
      return fail(409, "SWAP_STATE_REJECTED", "Fixture swap save rejected");
    }
    request.user.data.swapStates[id] = input.state;
    return { status: 200, json: { swapId: id, state: input.state } };
  }

  resetSwapState(request, rawId) {
    const id = this.pathId(rawId);
    if (!id) return this.invalidPathId("id");
    if (!request.user.data.availableSwaps.has(id)) return notFound();
    delete request.user.data.swapStates[id];
    return { status: 204 };
  }

  recommendation(request) {
    const data = request.user.data;
    const suggested = [...data.availableSwaps].find((id) => !data.swapStates[id]);
    const recommendation = suggested
      ? {
          title: "Try plain popcorn",
          description: `Swap ${CATALOG.swap.originalItem} for ${CATALOG.swap.suggestedItem}.`,
          detail: CATALOG.swap.benefit,
          swapId: suggested,
        }
      : null;
    return { status: 200, json: { recommendation, generatedAt: this.isoNow() } };
  }
}

export function createFixture(options = {}) {
  return new Fixture(options);
}

export function isScenarioName(name) {
  return typeof name === "string" && Object.hasOwn(SCENARIOS, name);
}
