/**
 * HTTP tests for admin access against a running API and its own database.
 * Never point them at production: they create and delete a user.
 *
 *   API_URL=http://localhost:8100 DBURL=mongodb://127.0.0.1:27117 npm run test:api
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import bcrypt from "bcryptjs";

const API_URL = process.env.API_URL ?? "";
const DBURL = process.env.DBURL ?? "";
const EMAIL = "admin-role-api-test@example.com";
const PASSWORD = "admin-role-api-test-password";

if (!API_URL || !DBURL || /pnhd\.ru/.test(API_URL)) {
  throw new Error("Set API_URL and DBURL to a local API and its test database");
}

let cookie = "";

const users = () => mongoose.connection.db!.collection("users");
const setRole = (role: string) => users().updateOne({ email: EMAIL }, { $set: { role } });
const adminList = async () =>
  (await fetch(`${API_URL}/api/banners/admin`, { headers: { Cookie: cookie } })).status;

before(async () => {
  await mongoose.connect(DBURL, { dbName: "studio" });
  await users().deleteMany({ email: EMAIL });
  await users().insertOne({
    email: EMAIL,
    name: "API test user",
    phone: "+70000000001",
    passwordHash: await bcrypt.hash(PASSWORD, 10),
    role: "user",
    isVerified: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  const login = await fetch(`${API_URL}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
  });
  assert.equal(login.status, 200);
  cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
});

after(async () => {
  await users().deleteMany({ email: EMAIL });
  await mongoose.disconnect();
});

describe("admin role", () => {
  test("a user made admin after login gets admin lists without logging in again", async () => {
    await setRole("admin");
    assert.equal(await adminList(), 200);
  });

  test("an admin demoted after login is refused with 403, not logged out", async () => {
    await setRole("user");
    assert.equal(await adminList(), 403);
  });

  test("a deleted account is logged out with 401", async () => {
    await users().deleteMany({ email: EMAIL });
    assert.equal(await adminList(), 401);
  });
});
