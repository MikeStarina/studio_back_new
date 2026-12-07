/**
 * HTTP tests for the admin orders list against a running API and its own database.
 * Never point them at production: they create and delete a user and orders.
 *
 *   API_URL=http://localhost:8100 DBURL=mongodb://127.0.0.1:27117 npm run test:api
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import bcrypt from "bcryptjs";
import { randomBytes } from "node:crypto";

const API_URL = process.env.API_URL ?? "";
const DBURL = process.env.DBURL ?? "";
const ADMIN_EMAIL = "orders-admin-api-test@example.com";
const USER_EMAIL = "orders-user-api-test@example.com";
const PASSWORD = "orders-admin-api-test-password";
const PREFIX = "APITEST";

if (!API_URL || !DBURL || /pnhd\.ru/.test(API_URL)) {
  throw new Error("Set API_URL and DBURL to a local API and its test database");
}

let adminCookie = "";
let userCookie = "";

const call = async (method: string, path: string, body?: unknown, cookie = adminCookie) => {
  const res = await fetch(`${API_URL}${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
};

const orders = () => mongoose.connection.db!.collection("orders");
const users = () => mongoose.connection.db!.collection("users");

// The order date is the creation time of its _id (the stored createdAt is not reliable).
// The rest of the id is random: createFromTime alone leaves zeros, so every test order would share one short number.
const orderId = (iso: string) =>
  new mongoose.Types.ObjectId(
    Math.floor(Date.parse(iso) / 1000).toString(16).padStart(8, "0") + randomBytes(8).toString("hex")
  );

const item = (extra: Record<string, unknown> = {}) => ({
  name: "Футболка",
  color: "Белый",
  qtyAll: 2,
  item_price: 2000,
  printPrice: 0,
  ...extra,
});

const insert = async (iso: string, fields: Record<string, unknown>) => {
  const _id = orderId(iso);
  await orders().insertOne({
    _id,
    owner_name: `${PREFIX} Иван`,
    owner_phone: "79990001122",
    owner_email: "ivan@example.com",
    order_key: `${PREFIX}-key-${_id.toHexString()}`,
    total_price: 1000,
    discounted_price: 1000,
    isShipping: false,
    order_details: [item()],
    promocode: { name: "" },
    ...fields,
  });
  return _id.toHexString();
};

const cleanup = async () => {
  await orders().deleteMany({ owner_name: { $regex: `^${PREFIX}` } });
  await users().deleteMany({ email: { $in: [ADMIN_EMAIL, USER_EMAIL] } });
};

const login = async (email: string) => {
  const res = await fetch(`${API_URL}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  assert.equal(res.status, 200);
  return (res.headers.get("set-cookie") ?? "").split(";")[0];
};

const ids: Record<string, string> = {};

before(async () => {
  await mongoose.connect(DBURL, { dbName: "studio" });
  await cleanup();
  const passwordHash = await bcrypt.hash(PASSWORD, 10);
  const base = { name: "API test", phone: "+70000000000", passwordHash, isVerified: true, createdAt: new Date(), updatedAt: new Date() };
  await users().insertMany([
    { ...base, email: ADMIN_EMAIL, role: "admin" },
    { ...base, email: USER_EMAIL, role: "user" },
  ]);
  adminCookie = await login(ADMIN_EMAIL);
  userCookie = await login(USER_EMAIL);

  // Moscow is UTC+3: 2020-03-14T23:30+03:00 is still the 14th, 2020-03-15T00:30+03:00 is the 15th.
  ids.feb = await insert("2020-02-28T12:00:00+03:00", { owner_name: `${PREFIX} Февраль`, total_price: 500, discounted_price: 500 });
  ids.prevDay = await insert("2020-03-14T23:30:00+03:00", { owner_name: `${PREFIX} Вчера`, total_price: 3000, discounted_price: 3000 });
  ids.dayStart = await insert("2020-03-15T00:30:00+03:00", {
    owner_name: `${PREFIX} Пётр`,
    owner_phone: "79161234567",
    total_price: 4000,
    discounted_price: 3600,
    promocode: { name: "SPRING10" },
    order_details: [item({ printPrice: 600, prints: [{ file: "https://x/a.png", name: "a.png", size: "A4", format: "png", price: 300 }] }), item()],
  });
  ids.dayEnd = await insert("2020-03-15T23:30:00+03:00", {
    owner_name: `${PREFIX} Анна`,
    total_price: 2000,
    discounted_price: 1000,
    isShipping: true,
    promocode: { name: "SPRING10" },
  });
  ids.test = await insert("2020-03-15T12:00:00+03:00", { owner_name: `${PREFIX} Тест`, total_price: 9999, discounted_price: 9999, isTest: true });
  ids.noDiscount = await insert("2020-03-15T13:00:00+03:00", {
    owner_name: `${PREFIX} Без скидки`,
    total_price: 700,
    discounted_price: null,
    promocode: { name: "FREESHIP" },
  });
});

after(async () => {
  await cleanup();
  await mongoose.disconnect();
});

describe("access", () => {
  const routes: Array<[string, string, unknown?]> = [
    ["GET", "/api/orders/admin"],
    ["GET", "/api/orders/admin/summary"],
    ["GET", "/api/orders/admin/000000000000000000000000"],
    ["PATCH", "/api/orders/admin/000000000000000000000000", { isTest: true }],
  ];

  test("refuse requests without a session with 401", async () => {
    for (const [method, path, body] of routes) {
      assert.equal((await call(method, path, body, "")).status, 401, `${method} ${path}`);
    }
  });

  test("refuse a non-admin user with 403", async () => {
    for (const [method, path, body] of routes) {
      assert.equal((await call(method, path, body, userCookie)).status, 403, `${method} ${path}`);
    }
  });
});

describe("list", () => {
  test("shows newest first with short fields", async () => {
    const res = await call("GET", `/api/orders/admin?search=${PREFIX}&limit=10`);
    assert.equal(res.status, 200);
    assert.equal(res.json.total, 6);
    assert.equal(res.json.page, 1);
    assert.equal(res.json.pages, 1);
    assert.deepEqual(
      res.json.data.map((o: { owner_name: string }) => o.owner_name),
      [`${PREFIX} Анна`, `${PREFIX} Без скидки`, `${PREFIX} Тест`, `${PREFIX} Пётр`, `${PREFIX} Вчера`, `${PREFIX} Февраль`]
    );
    const peter = res.json.data.find((o: { _id: string }) => o._id === ids.dayStart);
    assert.deepEqual(peter, {
      _id: ids.dayStart,
      shortId: ids.dayStart.slice(-6).toUpperCase(),
      source: "cart",
      anonymized: false,
      imported: false,
      createdAt: "2020-03-14T21:30:00.000Z",
      owner_name: `${PREFIX} Пётр`,
      owner_phone: "79161234567",
      total_price: 4000,
      discounted_price: 3600,
      promocode: "SPRING10",
      isShipping: false,
      itemsCount: 2,
      hasPrint: true,
      isTest: false,
    });
    const anna = res.json.data.find((o: { _id: string }) => o._id === ids.dayEnd);
    assert.equal(anna.hasPrint, false);
    assert.equal(anna.isShipping, true);
    const test = res.json.data.find((o: { _id: string }) => o._id === ids.test);
    assert.equal(test.isTest, true);
  });

  test("pages the list", async () => {
    const first = await call("GET", `/api/orders/admin?search=${PREFIX}&limit=4&page=1`);
    const second = await call("GET", `/api/orders/admin?search=${PREFIX}&limit=4&page=2`);
    assert.equal(first.json.data.length, 4);
    assert.equal(second.json.data.length, 2);
    assert.equal(first.json.pages, 2);
    assert.equal(second.json.page, 2);
    assert.equal(second.json.data[1].owner_name, `${PREFIX} Февраль`);
  });

  test("searches by phone in any format, by name and by order number", async () => {
    const byPhone = await call("GET", "/api/orders/admin?search=%2B7%20(916)%20123-45-67");
    assert.deepEqual(byPhone.json.data.map((o: { _id: string }) => o._id), [ids.dayStart]);
    const byName = await call("GET", `/api/orders/admin?search=${encodeURIComponent(`${PREFIX} анна`)}`);
    assert.deepEqual(byName.json.data.map((o: { _id: string }) => o._id), [ids.dayEnd]);
    const byShortId = await call("GET", `/api/orders/admin?search=${ids.dayEnd.slice(-6).toLowerCase()}`);
    assert.deepEqual(byShortId.json.data.map((o: { _id: string }) => o._id), [ids.dayEnd]);
    const nothing = await call("GET", "/api/orders/admin?search=zzzнетттакого");
    assert.deepEqual(nothing.json.data, []);
    assert.equal(nothing.json.total, 0);
  });

  test("finds a phone typed with 8 by 8 and by +7", async () => {
    const id = await insert("2020-01-10T12:00:00+03:00", { owner_name: `${PREFIX} Восьмёрка`, owner_phone: "8 (916) 765-43-21" });
    const byEight = await call("GET", "/api/orders/admin?search=89167654321");
    const bySeven = await call("GET", "/api/orders/admin?search=%2B79167654321");
    await orders().deleteOne({ owner_phone: "8 (916) 765-43-21" });
    assert.deepEqual(byEight.json.data.map((o: { _id: string }) => o._id), [id]);
    assert.deepEqual(bySeven.json.data.map((o: { _id: string }) => o._id), [id]);
  });

  test("an order number is not searched among phones", async () => {
    // 79161234567 has 9161 in a row, but ST-9161 is a number, not a phone.
    const res = await call("GET", "/api/orders/admin?search=ST-9161");
    assert.deepEqual(res.json.data, []);
  });

  test("does not treat the search as a pattern", async () => {
    const res = await call("GET", "/api/orders/admin?search=.*");
    assert.equal(res.status, 200);
    assert.equal(res.json.total, 0);
  });

  test("filters by Moscow dates and can hide test orders", async () => {
    const day = await call("GET", `/api/orders/admin?search=${PREFIX}&from=2020-03-15&to=2020-03-15`);
    assert.deepEqual(
      day.json.data.map((o: { _id: string }) => o._id),
      [ids.dayEnd, ids.noDiscount, ids.test, ids.dayStart]
    );
    const visible = await call("GET", `/api/orders/admin?search=${PREFIX}&from=2020-03-15&to=2020-03-15&hideTest=1`);
    assert.deepEqual(
      visible.json.data.map((o: { _id: string }) => o._id),
      [ids.dayEnd, ids.noDiscount, ids.dayStart]
    );
    const bad = await call("GET", "/api/orders/admin?from=15.03.2020");
    assert.equal(bad.status, 400);
  });
});

describe("card", () => {
  test("returns the full order", async () => {
    const res = await call("GET", `/api/orders/admin/${ids.dayStart}`);
    assert.equal(res.status, 200);
    assert.equal(res.json.data._id, ids.dayStart);
    assert.equal(res.json.data.owner_email, "ivan@example.com");
    assert.equal(res.json.data.createdAt, "2020-03-14T21:30:00.000Z");
    assert.equal(res.json.data.order_details[0].prints[0].file, "https://x/a.png");
    assert.equal(res.json.data.isTest, false);
  });

  test("answers 404 for an unknown order and 400 for a malformed id", async () => {
    assert.equal((await call("GET", "/api/orders/admin/000000000000000000000000")).status, 404);
    assert.equal((await call("GET", "/api/orders/admin/not-an-id")).status, 400);
  });
});

describe("test flag", () => {
  test("marks and unmarks an order", async () => {
    const marked = await call("PATCH", `/api/orders/admin/${ids.dayEnd}`, { isTest: true });
    assert.equal(marked.status, 200);
    assert.equal(marked.json.data.isTest, true);
    assert.equal((await call("GET", `/api/orders/admin/${ids.dayEnd}`)).json.data.isTest, true);
    const unmarked = await call("PATCH", `/api/orders/admin/${ids.dayEnd}`, { isTest: false });
    assert.equal(unmarked.json.data.isTest, false);
  });

  test("changes nothing but the flag", async () => {
    const res = await call("PATCH", `/api/orders/admin/${ids.dayEnd}`, { isTest: false, total_price: 1, owner_name: "x" });
    assert.equal(res.status, 200);
    assert.equal(res.json.data.total_price, 2000);
    assert.equal(res.json.data.owner_name, `${PREFIX} Анна`);
  });

  test("refuses a flag that is not a boolean, and unknown orders", async () => {
    assert.equal((await call("PATCH", `/api/orders/admin/${ids.dayEnd}`, { isTest: "yes" })).status, 400);
    assert.equal((await call("PATCH", `/api/orders/admin/${ids.dayEnd}`, {})).status, 400);
    assert.equal((await call("PATCH", "/api/orders/admin/000000000000000000000000", { isTest: true })).status, 404);
  });
});

describe("summary", () => {
  // The summary is asked "as of" the evening of 2020-03-15 Moscow time.
  const AT = "2020-03-15T20:00:00%2B03:00";

  test("counts today and the month by Moscow time, skipping test orders", async () => {
    const res = await call("GET", `/api/orders/admin/summary?at=${AT}`);
    assert.equal(res.status, 200);
    // today: Пётр 3600, Анна 1000, Без скидки 700 (no discounted price: the total is used)
    assert.deepEqual(res.json.today, {
      count: 3,
      sum: 5300,
      promocodes: [{ name: "SPRING10", count: 2 }, { name: "FREESHIP", count: 1 }],
    });
    // the month adds the 14th (3000); February and the test order stay out
    assert.deepEqual(res.json.month, {
      count: 4,
      sum: 8300,
      promocodes: [{ name: "SPRING10", count: 2 }, { name: "FREESHIP", count: 1 }],
    });
  });

  test("the flag moves an order out of and back into the totals", async () => {
    await call("PATCH", `/api/orders/admin/${ids.dayEnd}`, { isTest: true });
    const without = await call("GET", `/api/orders/admin/summary?at=${AT}`);
    assert.equal(without.json.today.count, 2);
    assert.equal(without.json.today.sum, 4300);
    await call("PATCH", `/api/orders/admin/${ids.dayEnd}`, { isTest: false });
    const back = await call("GET", `/api/orders/admin/summary?at=${AT}`);
    assert.equal(back.json.today.count, 3);
  });

  test("answers for now without a date, and refuses a malformed one", async () => {
    const res = await call("GET", "/api/orders/admin/summary");
    assert.equal(res.status, 200);
    assert.equal(typeof res.json.today.count, "number");
    assert.ok(Array.isArray(res.json.month.promocodes));
    assert.equal((await call("GET", "/api/orders/admin/summary?at=bad")).status, 400);
  });
});

describe("filters and sorting", () => {
  const SITE_NUMBERS = [9, 10, 100].map((n) => `ST-97${String(Date.now()).slice(-3)}${n}`);
  const names = async (query: string) => {
    const res = await call("GET", `/api/orders/admin?search=${PREFIX}&${query.includes("limit=") ? "" : "limit=20&"}${query}`);
    assert.equal(res.status, 200, query);
    return res.json.data.map((o: { owner_name: string }) => o.owner_name.replace(`${PREFIX} `, ""));
  };

  before(async () => {
    const site = (n: number, name: string, dpis: number[], fields: Record<string, unknown> = {}) =>
      insert(`2020-04-0${n + 1}T12:00:00+03:00`, {
        owner_name: `${PREFIX} ${name}`,
        source: "constructor",
        order_number: SITE_NUMBERS[n],
        total_price: 5000 + n,
        discounted_price: 5000 + n,
        order_details: [{ name: "Футболка", print: true }],
        print_files: dpis.map((dpi, i) => ({ name: `${i}.png`, kind: "print_png", dpi })),
        ...fields,
      });
    await site(0, "Сайт низкое", [72, 300], {
      isShipping: true,
      order_details: [{ name: "Футболка", print: true }, { name: "Худи", print: true }, { name: "Свитшот", print: true }],
    });
    await site(1, "Сайт среднее", [150, 300]);
    await site(2, "Сайт хорошее", [200]);
  });

  after(async () => {
    await orders().deleteMany({ order_number: { $in: SITE_NUMBERS } });
  });

  test("filters by source", async () => {
    assert.deepEqual(await names("source=constructor"), ["Сайт хорошее", "Сайт среднее", "Сайт низкое"]);
    assert.deepEqual(await names("source=cart"), ["Анна", "Без скидки", "Тест", "Пётр", "Вчера", "Февраль"]);
  });

  test("filters by delivery", async () => {
    assert.deepEqual(await names("delivery=delivery"), ["Сайт низкое", "Анна"]);
    assert.deepEqual(await names("delivery=pickup&source=cart"), ["Без скидки", "Тест", "Пётр", "Вчера", "Февраль"]);
  });

  test("filters by promocode", async () => {
    assert.deepEqual(await names("promo=yes"), ["Анна", "Без скидки", "Пётр"]);
    assert.deepEqual(await names("promo=no&source=cart"), ["Тест", "Вчера", "Февраль"]);
  });

  test("filters by print", async () => {
    assert.deepEqual(await names("print=yes"), ["Сайт хорошее", "Сайт среднее", "Сайт низкое", "Пётр"]);
    assert.deepEqual(await names("print=no"), ["Анна", "Без скидки", "Тест", "Вчера", "Февраль"]);
  });

  test("filters by the worst print file of the order", async () => {
    assert.deepEqual(await names("quality=low"), ["Сайт низкое"]);
    assert.deepEqual(await names("quality=medium"), ["Сайт среднее"]);
    assert.deepEqual(await names("quality=ok"), ["Сайт хорошее"]);
  });

  test("sorts by every column in both directions", async () => {
    assert.deepEqual(await names("sort=date&dir=asc&source=cart"), ["Февраль", "Вчера", "Пётр", "Тест", "Без скидки", "Анна"]);
    assert.deepEqual(await names("sort=client&dir=asc"), [
      "Анна", "Без скидки", "Вчера", "Пётр", "Сайт низкое", "Сайт среднее", "Сайт хорошее", "Тест", "Февраль",
    ]);
    // the sum is the discounted price, or the full one when there is no discount
    assert.deepEqual(await names("sort=total&dir=asc&source=cart"), ["Февраль", "Без скидки", "Анна", "Вчера", "Пётр", "Тест"]);
    assert.deepEqual(await names("sort=total&dir=desc&source=cart"), ["Тест", "Пётр", "Вчера", "Анна", "Без скидки", "Февраль"]);
    // numbers go by value, not by letters: …9, …10, …100
    assert.deepEqual(await names("sort=number&dir=asc&source=constructor"), ["Сайт низкое", "Сайт среднее", "Сайт хорошее"]);
    assert.deepEqual(await names("sort=number&dir=desc&source=constructor"), ["Сайт хорошее", "Сайт среднее", "Сайт низкое"]);
    assert.deepEqual(await names("sort=promo&dir=desc&promo=yes"), ["Анна", "Пётр", "Без скидки"]);
    assert.deepEqual(await names("sort=delivery&dir=desc&source=cart"), ["Анна", "Без скидки", "Тест", "Пётр", "Вчера", "Февраль"]);
    // equal values keep newest first
    assert.deepEqual((await names("sort=items&dir=desc")).slice(0, 3), ["Сайт низкое", "Пётр", "Сайт хорошее"]);
  });

  test("pages a sorted list", async () => {
    assert.deepEqual(await names("sort=client&dir=asc&limit=2&page=2"), ["Вчера", "Пётр"]);
  });

  test("refuses unknown filter and sort values", async () => {
    for (const query of ["source=shop", "delivery=post", "promo=maybe", "print=1", "quality=bad", "sort=price", "dir=up"]) {
      assert.equal((await call("GET", `/api/orders/admin?${query}`)).status, 400, query);
    }
  });
});
