/**
 * HTTP tests for the "forgot password" answers against a running API and its own database.
 * Never point them at production: they create and delete users and codes.
 *
 * The API must run with MAIL_STUB=1, so letters go to its log instead of SMTP.
 *
 *   API_URL=http://localhost:8100 DBURL=mongodb://127.0.0.1:27117 npm run test:api
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import bcrypt from "bcryptjs";

const API_URL = process.env.API_URL ?? "";
const DBURL = process.env.DBURL ?? "";
const VERIFIED = "forgot-api-test-verified@example.com";
const UNVERIFIED = "forgot-api-test-unverified@example.com";
const UNKNOWN = "forgot-api-test-unknown@example.com";

if (!API_URL || !DBURL || /pnhd\.ru/.test(API_URL)) {
  throw new Error("Set API_URL and DBURL to a local API and its test database");
}

const db = () => mongoose.connection.db!;
const users = () => db().collection("users");
const otps = () => db().collection("otps");
const emails = [VERIFIED, UNVERIFIED, UNKNOWN];
// The API trusts one proxy hop, so a fresh client address per run keeps reruns clear of the per-address limit.
const octet = () => Math.floor(Math.random() * 254) + 1;
const CLIENT_IP = `10.${octet()}.${octet()}.${octet()}`;

const forgot = async (email: string) => {
  const res = await fetch(`${API_URL}/api/auth/forgot-password`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Forwarded-For": CLIENT_IP },
    body: JSON.stringify({ email }),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};

const resend = async (email: string, purpose: "register" | "reset" = "register") => {
  const res = await fetch(`${API_URL}/api/auth/resend-otp`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Forwarded-For": CLIENT_IP },
    body: JSON.stringify({ email, purpose }),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};

const insertUser = async (email: string, isVerified: boolean) =>
  users().insertOne({
    email,
    name: "API test user",
    phone: "+70000000004",
    passwordHash: await bcrypt.hash("forgot-api-test-password", 10),
    role: "user",
    isVerified,
    createdAt: new Date(),
    updatedAt: new Date(),
  });

const cleanup = async () => {
  await users().deleteMany({ email: { $in: emails } });
  await otps().deleteMany({ email: { $in: emails } });
};

before(async () => {
  await mongoose.connect(DBURL, { dbName: "studio" });
  await cleanup();
  await insertUser(VERIFIED, true);
  await insertUser(UNVERIFIED, false);
});

after(async () => {
  await cleanup();
  await mongoose.disconnect();
});

describe("forgot password", () => {
  test("an unknown address is answered with not_registered and no code", async () => {
    const res = await forgot(UNKNOWN);
    assert.equal(res.status, 404);
    assert.equal(res.body.code, "not_registered");
    assert.equal(await otps().countDocuments({ email: UNKNOWN }), 0);
  });

  test("an unconfirmed address is answered with not_verified and no reset code", async () => {
    const res = await forgot(UNVERIFIED);
    assert.equal(res.status, 409);
    assert.equal(res.body.code, "not_verified");
    assert.equal(await otps().countDocuments({ email: UNVERIFIED, purpose: "reset" }), 0);
  });

  test("a confirmed address gets a code, a repeat inside the pause gets cooldown and keeps it", async () => {
    const first = await forgot(VERIFIED);
    assert.equal(first.status, 200);
    const code = await otps().findOne({ email: VERIFIED, purpose: "reset" });
    assert.ok(code);

    const second = await forgot(VERIFIED);
    assert.equal(second.status, 429);
    assert.equal(second.body.code, "cooldown");
    assert.equal(typeof second.body.retryAfter, "number");
    assert.ok((second.body.retryAfter as number) > 0 && (second.body.retryAfter as number) <= 60);
    const kept = await otps().findOne({ email: VERIFIED, purpose: "reset" });
    assert.equal(String(kept?._id), String(code._id));
  });

  test("a repeated confirmation code request inside the pause is answered with cooldown", async () => {
    assert.equal((await resend(UNVERIFIED)).status, 200);
    const second = await resend(UNVERIFIED);
    assert.equal(second.status, 400);
    assert.equal(second.body.code, "cooldown");
    assert.equal(typeof second.body.retryAfter, "number");
  });

  test("a repeated reset code request answers like forgot-password and sends nothing", async () => {
    const unknown = await resend(UNKNOWN, "reset");
    assert.equal(unknown.status, 404);
    assert.equal(unknown.body.code, "not_registered");
    const unverified = await resend(UNVERIFIED, "reset");
    assert.equal(unverified.status, 409);
    assert.equal(unverified.body.code, "not_verified");
    assert.equal(await otps().countDocuments({ email: { $in: [UNKNOWN, UNVERIFIED] }, purpose: "reset" }), 0);
  });
});
