/**
 * HTTP tests for the promo bar against a running API and its own database.
 * Never point them at production: they create and delete a user and rewrite the promo bar setting.
 *
 *   API_URL=http://localhost:8100 DBURL=mongodb://127.0.0.1:27117 npm run test:api
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import bcrypt from "bcryptjs";

const API_URL = process.env.API_URL ?? "";
const DBURL = process.env.DBURL ?? "";
const ADMIN_EMAIL = "promo-bar-api-test@example.com";
const ADMIN_PASSWORD = "promo-bar-api-test-password";

if (!API_URL || !DBURL || /pnhd\.ru/.test(API_URL)) {
  throw new Error("Set API_URL and DBURL to a local API and its test database");
}

let cookie = "";

const call = async (method: string, path: string, body?: unknown, auth: "admin" | "none" | "user" = "admin") => {
  const res = await fetch(`${API_URL}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(auth === "admin" && cookie ? { Cookie: cookie } : {}),
      ...(auth === "user" && userCookie ? { Cookie: userCookie } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null, headers: res.headers };
};

let userCookie = "";
const USER_EMAIL = "promo-bar-api-test-user@example.com";

const collab = {
  enabled: true,
  kind: "collab",
  collabSlug: "deza",
  badge: "",
  textLong: "",
  textShort: "",
  link: "",
  showHomeCard: true,
  startsAt: null,
  endsAt: null,
};

const text = {
  enabled: true,
  kind: "text",
  collabSlug: "",
  badge: "Акция",
  textLong: "Скидка 50% на все футболки до конца недели",
  textShort: "Скидка 50%",
  link: "/futbolki",
  showHomeCard: false,
  startsAt: null,
  endsAt: null,
};

const off = { ...collab, enabled: false, showHomeCard: false };

const put = (body: unknown) => call("PUT", "/api/promo-bar", body);

const cleanup = async () => {
  const db = mongoose.connection.db!;
  await db.collection("users").deleteMany({ email: { $in: [ADMIN_EMAIL, USER_EMAIL] } });
  await db.collection("promobars").deleteMany({});
};

const login = async (email: string) => {
  const res = await call("POST", "/api/auth/login", { email, password: ADMIN_PASSWORD }, "none");
  assert.equal(res.status, 200);
  return (res.headers.get("set-cookie") ?? "").split(";")[0];
};

before(async () => {
  await mongoose.connect(DBURL, { dbName: "studio" });
  await cleanup();
  const passwordHash = await bcrypt.hash(ADMIN_PASSWORD, 10);
  const base = { name: "API test", phone: "+70000000000", passwordHash, isVerified: true, createdAt: new Date(), updatedAt: new Date() };
  await mongoose.connection.db!.collection("users").insertMany([
    { ...base, email: ADMIN_EMAIL, role: "admin" },
    { ...base, email: USER_EMAIL, role: "user" },
  ]);
  cookie = await login(ADMIN_EMAIL);
  userCookie = await login(USER_EMAIL);
});

after(async () => {
  await cleanup();
  await mongoose.disconnect();
});

describe("promo bar", () => {
  test("public answer is null and admin gets defaults when nothing is saved", async () => {
    assert.deepEqual((await call("GET", "/api/promo-bar", undefined, "none")).json, { data: null });
    const admin = await call("GET", "/api/promo-bar/admin");
    assert.equal(admin.status, 200);
    assert.deepEqual(admin.json.data, {
      enabled: false,
      kind: "collab",
      collabSlug: "",
      badge: "",
      textLong: "",
      textShort: "",
      link: "",
      showHomeCard: false,
      startsAt: null,
      endsAt: null,
    });
  });

  test("saves a collab bar and shows it publicly without the enabled flag", async () => {
    const saved = await put(collab);
    assert.equal(saved.status, 200);
    assert.deepEqual(saved.json.data, collab);
    const pub = await call("GET", "/api/promo-bar", undefined, "none");
    assert.equal(pub.status, 200);
    assert.deepEqual(pub.json, {
      data: {
        kind: "collab",
        collabSlug: "deza",
        badge: "",
        textLong: "",
        textShort: "",
        link: "",
        showHomeCard: true,
        startsAt: null,
        endsAt: null,
      },
    });
  });

  test("saves a text bar, trims strings and returns dates as ISO", async () => {
    const saved = await put({
      ...text,
      badge: "  Акция  ",
      startsAt: "2020-01-01T00:00:00.000Z",
      endsAt: "2099-01-01T00:00:00.000Z",
    });
    assert.equal(saved.status, 200);
    assert.deepEqual(saved.json.data, {
      ...text,
      startsAt: "2020-01-01T00:00:00.000Z",
      endsAt: "2099-01-01T00:00:00.000Z",
    });
    const pub = await call("GET", "/api/promo-bar", undefined, "none");
    assert.equal(pub.json.data.textLong, "Скидка 50% на все футболки до конца недели");
    assert.equal(pub.json.data.link, "/futbolki");
    assert.equal("enabled" in pub.json.data, false);
  });

  test("accepts an https link", async () => {
    const saved = await put({ ...text, link: "https://example.com/sale" });
    assert.equal(saved.status, 200);
    assert.equal(saved.json.data.link, "https://example.com/sale");
  });

  test("hides the bar when switched off", async () => {
    await put(collab);
    await put(off);
    assert.deepEqual((await call("GET", "/api/promo-bar", undefined, "none")).json, { data: null });
    assert.equal((await call("GET", "/api/promo-bar/admin")).json.data.collabSlug, "deza");
  });

  test("hides the bar before it starts and after it ends", async () => {
    await put({ ...collab, startsAt: "2099-01-01T00:00:00.000Z", endsAt: null });
    assert.deepEqual((await call("GET", "/api/promo-bar", undefined, "none")).json, { data: null });
    await put({ ...collab, startsAt: "2000-01-01T00:00:00.000Z", endsAt: "2001-01-01T00:00:00.000Z" });
    assert.deepEqual((await call("GET", "/api/promo-bar", undefined, "none")).json, { data: null });
    await put({ ...collab, startsAt: "2000-01-01T00:00:00.000Z", endsAt: null });
    assert.equal((await call("GET", "/api/promo-bar", undefined, "none")).json.data.kind, "collab");
  });

  describe("validation", () => {
    const rejected: [string, Record<string, unknown>][] = [
      ["unknown kind", { ...collab, kind: "banner" }],
      ["collab without slug", { ...collab, collabSlug: "" }],
      ["slug with capitals", { ...collab, collabSlug: "Deza" }],
      ["slug with a slash", { ...collab, collabSlug: "de/za" }],
      ["slug longer than 60", { ...collab, collabSlug: "a".repeat(61) }],
      ["text without badge", { ...text, badge: "" }],
      ["text without long text", { ...text, textLong: "  " }],
      ["text without short text", { ...text, textShort: "" }],
      ["text without link", { ...text, link: "" }],
      ["protocol-relative link", { ...text, link: "//evil.com" }],
      ["javascript link", { ...text, link: "javascript:alert(1)" }],
      ["http link", { ...text, link: "http://example.com" }],
      ["relative link without slash", { ...text, link: "futbolki" }],
      ["badge longer than 20", { ...text, badge: "a".repeat(21) }],
      ["long text longer than 80", { ...text, textLong: "a".repeat(81) }],
      ["short text longer than 30", { ...text, textShort: "a".repeat(31) }],
      ["link longer than 300", { ...text, link: `/${"a".repeat(300)}` }],
      ["endsAt equal to startsAt", { ...collab, startsAt: "2030-01-01T00:00:00.000Z", endsAt: "2030-01-01T00:00:00.000Z" }],
      ["endsAt before startsAt", { ...collab, startsAt: "2030-01-02T00:00:00.000Z", endsAt: "2030-01-01T00:00:00.000Z" }],
      ["date that is not a date", { ...collab, startsAt: "tomorrow-ish" }],
      ["enabled as a string", { ...collab, enabled: "true" }],
      ["showHomeCard missing", { ...collab, showHomeCard: undefined }],
    ];

    for (const [name, body] of rejected) {
      test(`rejects ${name}`, async () => {
        await put(off);
        const res = await put(body);
        assert.equal(res.status, 400);
        assert.equal(typeof res.json.message, "string");
        assert.ok(res.json.message.length > 0);
        assert.equal((await call("GET", "/api/promo-bar/admin")).json.data.enabled, false);
      });
    }

    test("accepts texts exactly at the limits", async () => {
      const res = await put({
        ...text,
        badge: "a".repeat(20),
        textLong: "a".repeat(80),
        textShort: "a".repeat(30),
        link: `/${"a".repeat(299)}`,
      });
      assert.equal(res.status, 200);
    });

    test("collab may carry empty text fields only, link must still be valid when given", async () => {
      assert.equal((await put({ ...collab, link: "//evil.com" })).status, 400);
    });
  });

  describe("access", () => {
    test("admin routes need a login", async () => {
      assert.equal((await call("GET", "/api/promo-bar/admin", undefined, "none")).status, 401);
      assert.equal((await call("PUT", "/api/promo-bar", collab, "none")).status, 401);
    });

    test("admin routes are closed to a regular user", async () => {
      assert.equal((await call("GET", "/api/promo-bar/admin", undefined, "user")).status, 403);
      assert.equal((await call("PUT", "/api/promo-bar", collab, "user")).status, 403);
    });
  });

  test("leaves the bar switched off", async () => {
    assert.equal((await put(off)).status, 200);
    assert.deepEqual((await call("GET", "/api/promo-bar", undefined, "none")).json, { data: null });
  });
});
