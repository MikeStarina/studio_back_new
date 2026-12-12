/**
 * HTTP tests for abuse protection against a running API and its own database.
 * Never point them at production: they create and delete users, codes and an order.
 *
 *   API_URL=http://localhost:8100 DBURL=mongodb://127.0.0.1:27117 npm run test:api
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import bcrypt from "bcryptjs";

const API_URL = process.env.API_URL ?? "";
const DBURL = process.env.DBURL ?? "";
const EMAIL = "hardening-api-test@example.com";
const PASSWORD = "hardening-api-test-password";

if (!API_URL || !DBURL || /pnhd\.ru/.test(API_URL)) {
  throw new Error("Set API_URL and DBURL to a local API and its test database");
}

const db = () => mongoose.connection.db!;
const users = () => db().collection("users");
const otps = () => db().collection("otps");
const orders = () => db().collection("orders");

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(`${API_URL}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });

const productCount = async (query = "") => {
  const res = await fetch(`${API_URL}/api/products${query}`);
  assert.equal(res.status, 200);
  return ((await res.json()) as { data: unknown[] }).data.length;
};

const cleanup = async () => {
  await users().deleteMany({ email: EMAIL });
  await otps().deleteMany({ email: EMAIL });
  await orders().deleteMany({ owner_email: EMAIL });
};

before(async () => {
  await mongoose.connect(DBURL, { dbName: "studio" });
  await cleanup();
  await users().insertOne({
    email: EMAIL,
    name: "API test user",
    phone: "+70000000003",
    passwordHash: await bcrypt.hash(PASSWORD, 10),
    role: "user",
    isVerified: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
});

after(async () => {
  await cleanup();
  await mongoose.disconnect();
});

describe("catalog query", () => {
  test("database operators in the address are ignored", async () => {
    const all = await productCount();
    assert.ok(all > 0);
    assert.equal(await productCount("?slug[$in][]=no-such-product"), all);
    assert.equal(await productCount("?$where=false"), all);
  });

  test("a plain field filter still works", async () => {
    assert.equal(await productCount("?slug=no-such-product"), 0);
  });
});

describe("password reset", () => {
  test("a repeated request inside the pause keeps the code and its attempt counter", async () => {
    await post("/api/auth/forgot-password", { email: EMAIL });
    const first = await otps().findOne({ email: EMAIL, purpose: "reset" });
    assert.ok(first);
    await post("/api/auth/forgot-password", { email: EMAIL });
    const second = await otps().findOne({ email: EMAIL, purpose: "reset" });
    assert.equal(String(second?._id), String(first._id));
  });

  test("a new password ends the sessions opened with the old one", async () => {
    const login = await post("/api/auth/login", { email: EMAIL, password: PASSWORD });
    assert.equal(login.status, 200);
    const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
    const me = () => fetch(`${API_URL}/api/auth/me`, { headers: { Cookie: cookie } });
    assert.equal((await me()).status, 200);

    await otps().deleteMany({ email: EMAIL });
    await otps().insertOne({
      email: EMAIL,
      purpose: "reset",
      codeHash: await bcrypt.hash("123456", 10),
      attempts: 0,
      expiresAt: new Date(Date.now() + 600_000),
    });
    const reset = await post("/api/auth/reset-password", {
      email: EMAIL,
      code: "123456",
      newPassword: "hardening-api-test-new-password",
    });
    assert.equal(reset.status, 200);
    assert.equal((await me()).status, 401);
  });
});

describe("request limits", () => {
  test("a burst of code requests from one address is cut off with 429", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 35; i += 1) {
      statuses.push((await post("/api/auth/resend-otp", { email: "nobody@example.com", purpose: "reset" })).status);
    }
    // An unknown address is answered 404 (not_registered) until the limit cuts in.
    assert.equal([404, 429].includes(statuses[0]), true);
    assert.equal(statuses[34], 429);
  });

  test("an upload over 20 MB is refused with 413", async () => {
    const form = new FormData();
    form.append("files", new Blob([new Uint8Array(21 * 1024 * 1024)], { type: "image/png" }), "big.png");
    const res = await fetch(`${API_URL}/api/uploads`, { method: "POST", body: form });
    assert.equal(res.status, 413);
  });
});

describe("webhooks and paid services", () => {
  test("a payment notice that the payment provider does not confirm leaves the order unpaid", async () => {
    const { insertedId } = await orders().insertOne({
      owner_name: "API test",
      owner_phone: "+70000000003",
      owner_email: EMAIL,
      total_price: 100,
      discounted_price: 100,
      isPayed: false,
      order_details: [],
    });
    const res = await post("/api/payments", { object: { id: "forged-payment", metadata: { id: String(insertedId) } } });
    assert.notEqual(res.status, 200);
    const order = await orders().findOne({ _id: insertedId });
    assert.equal(order?.isPayed, false);
  });

  test("malformed webhook bodies are refused and the API stays up", async () => {
    assert.equal((await post("/api/payments", {})).status, 400);
    assert.equal((await post("/api/dealadd", {})).status, 400);
    assert.equal((await fetch(`${API_URL}/health`)).status, 200);
  });

  test("image generation is closed to visitors", async () => {
    assert.equal((await post("/api/generate", {})).status, 401);
  });
});
