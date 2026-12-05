/**
 * HTTP tests for the stock CSV export and import against a running API and its own database.
 * Never point them at production: they create and delete a user and products.
 *
 *   API_URL=http://localhost:8100 DBURL=mongodb://127.0.0.1:27117 npm run test:api
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import bcrypt from "bcryptjs";

const API_URL = process.env.API_URL ?? "";
const DBURL = process.env.DBURL ?? "";
const EMAIL = "stock-csv-api-test@example.com";
const PASSWORD = "stock-csv-api-test-password";
const SLUG_A = "apitest-stock-a";
const SLUG_B = "apitest-stock-b";

if (!API_URL || !DBURL || /pnhd\.ru/.test(API_URL)) {
  throw new Error("Set API_URL and DBURL to a local API and its test database");
}

let cookie = "";

const products = () => mongoose.connection.db!.collection("products");
const users = () => mongoose.connection.db!.collection("users");

const importStock = async (rows: unknown[], dryRun: boolean, withAuth = true) => {
  const res = await fetch(`${API_URL}/api/products/stock-import`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(withAuth ? { Cookie: cookie } : {}),
    },
    body: JSON.stringify({ rows, dryRun }),
  });
  return { status: res.status, json: await res.json() };
};

const qtys = async (slug: string) =>
  ((await products().findOne({ slug }))?.sizes as { name: string; qty: number }[]).map(
    (s) => [s.name, s.qty]
  );

const seed = async () => {
  await products().deleteMany({ slug: { $in: [SLUG_A, SLUG_B] } });
  await products().insertMany([
    {
      slug: SLUG_A,
      name: 'Футболка "Тест"; A',
      color: "белый",
      oneCCode: "T-1",
      sizes: [
        { name: "S", qty: 5 },
        { name: "M", qty: 7 },
      ],
    },
    {
      slug: SLUG_B,
      name: "=Формула",
      sizes: [{ name: "L", qty: 1 }],
    },
  ]);
};

before(async () => {
  await mongoose.connect(DBURL, { dbName: "studio" });
  await users().deleteMany({ email: EMAIL });
  await users().insertOne({
    email: EMAIL,
    name: "API test user",
    phone: "+70000000002",
    passwordHash: await bcrypt.hash(PASSWORD, 10),
    role: "admin",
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
  await seed();
});

after(async () => {
  await products().deleteMany({ slug: { $in: [SLUG_A, SLUG_B] } });
  await users().deleteMany({ email: EMAIL });
  await mongoose.disconnect();
});

describe("stock csv", () => {
  test("export is admin only", async () => {
    const res = await fetch(`${API_URL}/api/products/stock.csv`);
    assert.ok([401, 403].includes(res.status));
    assert.equal((await importStock([{ slug: SLUG_A, size: "S", qty: 1 }], true, false)).status, 401);
  });

  test("export has BOM, semicolons, quoting and formula guard", async () => {
    const res = await fetch(`${API_URL}/api/products/stock.csv`, { headers: { Cookie: cookie } });
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") ?? "", /text\/csv/);
    const bytes = Buffer.from(await res.arrayBuffer());
    assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
    const text = bytes.toString("utf8");
    assert.ok(text.startsWith("﻿slug;Название;Цвет;Код 1С;Размер;Остаток\r\n"));
    assert.ok(text.includes(`${SLUG_A};"Футболка ""Тест""; A";белый;T-1;S;5\r\n`));
    assert.ok(text.includes(`${SLUG_A};"Футболка ""Тест""; A";белый;T-1;M;7\r\n`));
    assert.ok(text.includes(`${SLUG_B};'=Формула;;;L;1\r\n`));
  });

  test("dry run returns diff and writes nothing", async () => {
    const { status, json } = await importStock(
      [
        { row: 2, slug: SLUG_A, size: "S", qty: "9" },
        { row: 3, slug: SLUG_A, size: "m", qty: 7 },
      ],
      true
    );
    assert.equal(status, 200);
    assert.equal(json.data.applied, false);
    assert.deepEqual(json.data.changes, [
      { slug: SLUG_A, name: 'Футболка "Тест"; A', size: "S", from: 5, to: 9 },
    ]);
    assert.equal(json.data.unchanged, 1);
    assert.deepEqual(json.data.errors, []);
    assert.deepEqual(await qtys(SLUG_A), [["S", 5], ["M", 7]]);
  });

  test("row errors block the whole import", async () => {
    const { json } = await importStock(
      [
        { row: 2, slug: SLUG_A, size: "S", qty: 1 },
        { row: 3, slug: "no-such-slug", size: "S", qty: 1 },
        { row: 4, slug: SLUG_A, size: "XXL", qty: 1 },
        { row: 5, slug: SLUG_A, size: "M", qty: "1.5" },
        { row: 6, slug: SLUG_B, size: "L", qty: -2 },
        { row: 7, slug: SLUG_B, size: "L", qty: "" },
        { row: 8, slug: SLUG_A, size: "S", qty: 3 },
      ],
      false
    );
    assert.equal(json.data.applied, false);
    assert.deepEqual(
      json.data.errors.map((e: { row: number }) => e.row),
      [3, 4, 5, 6, 7, 8]
    );
    assert.deepEqual(await qtys(SLUG_A), [["S", 5], ["M", 7]]);
    assert.deepEqual(await qtys(SLUG_B), [["L", 1]]);
  });

  test("apply changes only listed sizes of existing products", async () => {
    const { json } = await importStock(
      [
        { slug: SLUG_A, size: "M", qty: 0 },
        { slug: SLUG_B, size: "L", qty: "12" },
      ],
      false
    );
    assert.equal(json.data.applied, true);
    assert.equal(json.data.changes.length, 2);
    assert.deepEqual(await qtys(SLUG_A), [["S", 5], ["M", 0]]);
    assert.deepEqual(await qtys(SLUG_B), [["L", 12]]);
  });

  test("bad payload is rejected at the boundary", async () => {
    assert.equal((await importStock([], false)).status, 400);
    assert.equal((await importStock([{ slug: SLUG_A, size: "S" }], false)).status, 400);
  });
});
