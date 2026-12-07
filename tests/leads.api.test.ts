/**
 * HTTP test for the callback request form against a running local API and its own database.
 * Never point it at production: outside production the API does not call Bitrix24, in production it does.
 *
 *   API_URL=http://localhost:8100 DBURL=mongodb://127.0.0.1:27117 npm run test:api
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { BITRIX_ENABLED } from "../src/utils/bitrix";

const API_URL = process.env.API_URL ?? "";
const DBURL = process.env.DBURL ?? "";
const NAME = "LEADTEST Проверка";

if (!API_URL || !DBURL || /pnhd\.ru/.test(API_URL)) {
  throw new Error("Set API_URL and DBURL to a local API and its test database");
}

const leads = () => mongoose.connection.db!.collection("leads");

before(async () => {
  await mongoose.connect(DBURL, { dbName: "studio" });
  await leads().deleteMany({ name: NAME });
});

after(async () => {
  await leads().deleteMany({ name: NAME });
  await mongoose.disconnect();
});

test("Bitrix24 is off outside production", () => {
  assert.equal(BITRIX_ENABLED, false);
});

test("a lead is saved, and a mail failure does not take the API down", async () => {
  const res = await fetch(`${API_URL}/api/leads`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: NAME, phone: "+70000000000" }),
  });
  assert.equal(res.status, 200);
  assert.equal(await leads().countDocuments({ name: NAME }), 1);
  // The local API has no mail account: the staff mail fails a moment after the answer.
  await new Promise((resolve) => setTimeout(resolve, 3000));
  assert.equal((await fetch(`${API_URL}/health`)).status, 200);
});
