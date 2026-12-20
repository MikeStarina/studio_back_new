/**
 * HTTP tests for the API with online payment off: production runs so until the bank keys are set.
 * Run against the API started without PAYMENT_ENABLED and T-Bank keys, as for the other test files.
 *
 *   API_URL=http://localhost:8100 DBURL=mongodb://127.0.0.1:27117 npm run test:api
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";

const API_URL = process.env.API_URL ?? "";
const DBURL = process.env.DBURL ?? "";
const PREFIX = "PAYOFFTEST";
const NUMBER = `ST-99${String(Date.now()).slice(-4)}`;

if (!API_URL || !DBURL || /pnhd\.ru/.test(API_URL)) {
  throw new Error("Set API_URL and DBURL to a local API and its test database");
}

const orders = () => mongoose.connection.db!.collection("orders");

before(async () => {
  await mongoose.connect(DBURL, { dbName: "studio" });
  await orders().insertOne({ owner_name: `${PREFIX} Принт`, order_number: NUMBER, source: "constructor", discounted_price: 990 });
});

after(async () => {
  await orders().deleteMany({ owner_name: { $regex: `^${PREFIX}` } });
  await mongoose.disconnect();
});

describe("payment off", () => {
  test("the site is told that there is no online payment", async () => {
    const res = await fetch(`${API_URL}/api/payments/config`);
    assert.deepEqual(await res.json(), { enabled: false });
  });

  test("an order is left to the manager and the bank is not called", async () => {
    const res = await fetch(`${API_URL}/api/payments`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ orders: [NUMBER] }),
    });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { status: "unavailable", reason: "disabled" });
    assert.equal(await mongoose.connection.db!.collection("payments").countDocuments({ numbers: NUMBER }), 0);
  });

  test("the old payment notice address no longer accepts anything", async () => {
    const res = await fetch(`${API_URL}/api/payments`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ object: { id: "fake" } }),
    });
    assert.equal(res.status, 400);
  });
});
