/**
 * HTTP tests for cross-origin access and the session cookie against a running API and its own database.
 * Never point them at production: they create and delete a user.
 *
 *   API_URL=http://localhost:8100 DBURL=mongodb://127.0.0.1:27117 FRONTEND_URL=http://localhost:3200 npm run test:api
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import bcrypt from "bcryptjs";

const API_URL = process.env.API_URL ?? "";
const DBURL = process.env.DBURL ?? "";
const FRONTEND_URL = process.env.FRONTEND_URL ?? "http://localhost:3200";
const EMAIL = "cors-cookie-api-test@example.com";
const PASSWORD = "cors-cookie-api-test-password";

if (!API_URL || !DBURL || /pnhd\.ru/.test(API_URL)) {
  throw new Error("Set API_URL and DBURL to a local API and its test database");
}

const users = () => mongoose.connection.db!.collection("users");

before(async () => {
  await mongoose.connect(DBURL, { dbName: "studio" });
  await users().deleteMany({ email: EMAIL });
  await users().insertOne({
    email: EMAIL,
    name: "API test user",
    phone: "+70000000002",
    passwordHash: await bcrypt.hash(PASSWORD, 10),
    role: "user",
    isVerified: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
});

after(async () => {
  await users().deleteMany({ email: EMAIL });
  await mongoose.disconnect();
});

describe("cross-origin access", () => {
  test("the site origin may send the session cookie", async () => {
    const res = await fetch(`${API_URL}/api/categories`, { headers: { Origin: FRONTEND_URL } });
    assert.equal(res.headers.get("access-control-allow-origin"), FRONTEND_URL);
    assert.equal(res.headers.get("access-control-allow-credentials"), "true");
  });

  test("a foreign origin gets no permission to read answers", async () => {
    const res = await fetch(`${API_URL}/api/categories`, { headers: { Origin: "https://evil.example" } });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("access-control-allow-origin"), null);
    assert.equal(res.headers.get("access-control-allow-credentials"), null);
  });

  test("a foreign origin gets no permission for admin methods", async () => {
    const res = await fetch(`${API_URL}/api/promocodes/admin/x`, {
      method: "OPTIONS",
      headers: {
        Origin: "https://evil.example",
        "Access-Control-Request-Method": "DELETE",
        "Access-Control-Request-Headers": "content-type",
      },
    });
    assert.equal(res.headers.get("access-control-allow-origin"), null);
    assert.equal(res.headers.get("access-control-allow-methods"), null);
  });
});

describe("session cookie", () => {
  test("over HTTPS the cookie is Secure and is not sent from other sites", async () => {
    const login = await fetch(`${API_URL}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Forwarded-Proto": "https" },
      body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
    });
    assert.equal(login.status, 200);
    const cookie = login.headers.get("set-cookie") ?? "";
    assert.match(cookie, /^token=/);
    assert.match(cookie, /; HttpOnly/);
    assert.match(cookie, /; Secure/);
    assert.match(cookie, /; SameSite=Lax/);
  });
});
