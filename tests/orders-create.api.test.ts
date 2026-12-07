/**
 * HTTP tests for the order number of catalog cart orders (POST /api/orders).
 * Never point them at production: they create and delete orders.
 *
 *   API_URL=http://localhost:8100 DBURL=mongodb://127.0.0.1:27117 npm run test:api
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";

const API_URL = process.env.API_URL ?? "";
const DBURL = process.env.DBURL ?? "";
const PREFIX = "CREATETEST";
const NUMBER = `ST-96${String(Date.now()).slice(-4)}`;

if (!API_URL || !DBURL || /pnhd\.ru/.test(API_URL)) {
  throw new Error("Set API_URL and DBURL to a local API and its test database");
}

const orders = () => mongoose.connection.db!.collection("orders");

const create = async (name: string, order_number?: unknown) => {
  const res = await fetch(`${API_URL}/api/orders`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      owner_name: `${PREFIX} ${name}`,
      owner_phone: "+7 921 555-01-01",
      owner_email: "create-test@example.com",
      order_total_price: 1200,
      order_discounted_price: 1200,
      order_key: `${PREFIX}-${name}`,
      items: [{ name: "Футболка", qtyAll: 1, item_price: 1200, printPrice: 0 }],
      isShipping: false,
      shipping_price: 0,
      roistat: "n/a",
      order_number,
    }),
  });
  assert.equal(res.status, 200, name);
  return orders().findOne({ owner_name: `${PREFIX} ${name}` });
};

const cleanup = () => orders().deleteMany({ owner_name: { $regex: `^${PREFIX}` } });

before(async () => {
  await mongoose.connect(DBURL, { dbName: "studio" });
  await cleanup();
});

after(async () => {
  await cleanup();
  await mongoose.disconnect();
});

describe("catalog order number", () => {
  test("keeps the ST number the site issued", async () => {
    const stored = await create("Номер", NUMBER);
    assert.equal(stored?.order_number, NUMBER);
  });

  test("saves the order without a number when the number is already taken", async () => {
    const stored = await create("Повтор", NUMBER);
    assert.ok(stored);
    assert.equal(stored.order_number, undefined);
    assert.equal(await orders().countDocuments({ order_number: NUMBER }), 1);
  });

  test("saves the order without a number when it is missing or malformed", async () => {
    assert.equal((await create("Без номера"))?.order_number, undefined);
    assert.equal((await create("Короткий", "ST-12"))?.order_number, undefined);
    assert.equal((await create("Объект", { $ne: "" }))?.order_number, undefined);
  });
});
