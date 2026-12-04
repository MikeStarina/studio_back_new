/**
 * HTTP tests for promocodes against a running API and its own database.
 * Never point them at production: they create and delete a user and promocodes.
 *
 *   API_URL=http://localhost:8100 DBURL=mongodb://127.0.0.1:27117 npm run test:api
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import bcrypt from "bcryptjs";

const API_URL = process.env.API_URL ?? "";
const DBURL = process.env.DBURL ?? "";
const ADMIN_EMAIL = "promocodes-api-test@example.com";
const ADMIN_PASSWORD = "promocodes-api-test-password";
const PREFIX = "APITEST";

if (!API_URL || !DBURL || /pnhd\.ru/.test(API_URL)) {
  throw new Error("Set API_URL and DBURL to a local API and its test database");
}

let cookie = "";

const call = async (method: string, path: string, body?: unknown, withAuth = true) => {
  const res = await fetch(`${API_URL}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(withAuth && cookie ? { Cookie: cookie } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null, headers: res.headers };
};

const check = async (code: string) =>
  (await call("POST", "/api/promocodes/", { user_promocode: code }, false)).json.promocode;

const cleanup = async () => {
  const db = mongoose.connection.db!;
  await db.collection("promocodes").deleteMany({ name: { $regex: `^${PREFIX}` } });
  await db.collection("users").deleteMany({ email: ADMIN_EMAIL });
};

before(async () => {
  await mongoose.connect(DBURL, { dbName: "studio" });
  await cleanup();
  await mongoose.connection.db!.collection("users").insertOne({
    email: ADMIN_EMAIL,
    name: "API test admin",
    phone: "+70000000000",
    passwordHash: await bcrypt.hash(ADMIN_PASSWORD, 10),
    role: "admin",
    isVerified: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  const login = await call("POST", "/api/auth/login", { email: ADMIN_EMAIL, password: ADMIN_PASSWORD }, false);
  assert.equal(login.status, 200);
  cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
});

after(async () => {
  await cleanup();
  await mongoose.disconnect();
});

describe("cart check", () => {
  test("finds an active code typed in lowercase with spaces", async () => {
    await call("POST", "/api/promocodes/admin", { name: `${PREFIX}10`, discount_ratio: 0.9 });
    const found = await check(` ${PREFIX.toLowerCase()}10 `);
    assert.equal(found.length, 1);
    assert.equal(found[0].name, "APITEST10");
    assert.equal(found[0].discount_ratio, 0.9);
  });

  test("rejects a switched-off code", async () => {
    const created = await call("POST", "/api/promocodes/admin", { name: `${PREFIX}OFF`, discount_ratio: 0.9 });
    await call("PATCH", `/api/promocodes/admin/${created.json.data._id}`, { isActive: false });
    assert.deepEqual(await check(`${PREFIX}OFF`), []);
  });

  test("rejects an expired code and accepts it again once extended", async () => {
    const created = await call("POST", "/api/promocodes/admin", {
      name: `${PREFIX}OLD`,
      discount_ratio: 0.8,
      expiresAt: "2020-01-01T23:59:59.999+03:00",
    });
    assert.deepEqual(await check(`${PREFIX}OLD`), []);
    await call("PATCH", `/api/promocodes/admin/${created.json.data._id}`, { expiresAt: "2099-01-01T23:59:59.999+03:00" });
    assert.equal((await check(`${PREFIX}OLD`)).length, 1);
  });

  test("returns an empty list for an empty or unknown code", async () => {
    assert.deepEqual(await check(""), []);
    assert.deepEqual(await check(`${PREFIX}NOPE`), []);
  });
});

describe("admin endpoints", () => {
  test("refuse requests without a session", async () => {
    const res = await call("GET", "/api/promocodes/admin", undefined, false);
    assert.equal(res.status, 401);
  });

  test("refuse a duplicate code regardless of case", async () => {
    await call("POST", "/api/promocodes/admin", { name: `${PREFIX}DUP`, discount_ratio: 0.9 });
    const res = await call("POST", "/api/promocodes/admin", { name: `${PREFIX.toLowerCase()}dup`, discount_ratio: 0.5 });
    assert.equal(res.status, 400);
    assert.equal(res.json.message, "Промокод с таким кодом уже есть");
  });

  test("refuse a discount without a real percentage", async () => {
    const missing = await call("POST", "/api/promocodes/admin", { name: `${PREFIX}NULL`, discount_ratio: null });
    assert.equal(missing.status, 400);
    const tooBig = await call("POST", "/api/promocodes/admin", { name: `${PREFIX}BIG`, discount_ratio: 5 });
    assert.equal(tooBig.status, 400);
  });

  test("free shipping keeps prices, switching back to discount needs a percentage", async () => {
    const created = await call("POST", "/api/promocodes/admin", {
      name: `${PREFIX}SHIP`,
      mechanic: "freeShipping",
      discount_ratio: 0.5,
    });
    assert.equal(created.json.data.discount_ratio, 1);
    const id = created.json.data._id;
    const noRatio = await call("PATCH", `/api/promocodes/admin/${id}`, { mechanic: "discount" });
    assert.equal(noRatio.status, 400);
    const withRatio = await call("PATCH", `/api/promocodes/admin/${id}`, { mechanic: "discount", discount_ratio: 0.85 });
    assert.equal(withRatio.status, 200);
    assert.equal(withRatio.json.data.discount_ratio, 0.85);
  });

  test("list shows codes, delete removes them", async () => {
    const created = await call("POST", "/api/promocodes/admin", { name: `${PREFIX}DEL`, discount_ratio: 0.9 });
    const list = await call("GET", "/api/promocodes/admin");
    assert.ok(list.json.data.some((p: { name: string }) => p.name === "APITESTDEL"));
    const removed = await call("DELETE", `/api/promocodes/admin/${created.json.data._id}`);
    assert.equal(removed.status, 200);
    assert.deepEqual(await check(`${PREFIX}DEL`), []);
  });
});
