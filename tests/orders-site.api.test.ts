/**
 * HTTP tests for orders sent by the site server (print orders), data retention and "forget the customer".
 * Never point them at production: they create and delete a user and orders.
 * The API must run with ORDERS_INGEST_TOKEN=local-dev-ingest.
 *
 *   API_URL=http://localhost:8100 DBURL=mongodb://127.0.0.1:27117 npm run test:api
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import mongoose from "mongoose";
import bcrypt from "bcryptjs";
import { anonymizeExpired } from "../src/controllers/orders-retention";
import Order from "../src/models/order";
import { requireIngestToken } from "../src/middlewares/ingest-token";

const API_URL = process.env.API_URL ?? "";
const DBURL = process.env.DBURL ?? "";
const INGEST_TOKEN = process.env.INGEST_TOKEN ?? "local-dev-ingest";
const ADMIN_EMAIL = "orders-site-admin-api-test@example.com";
const USER_EMAIL = "orders-site-user-api-test@example.com";
const PASSWORD = "orders-site-api-test-password";
const PREFIX = "SITETEST";

if (!API_URL || !DBURL || /pnhd\.ru/.test(API_URL)) {
  throw new Error("Set API_URL and DBURL to a local API and its test database");
}

let adminCookie = "";
let userCookie = "";

const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
  const res = await fetch(`${API_URL}${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
};

const asAdmin = { Cookie: "" };
const ingest = (body: unknown, token: string | null = INGEST_TOKEN) =>
  call("POST", "/api/orders/site", body, token === null ? {} : { Authorization: `Bearer ${token}` });

const orders = () => mongoose.connection.db!.collection("orders");
const users = () => mongoose.connection.db!.collection("users");

const NUMBER = `ST-9${String(Date.now()).slice(-3)}`;
const OLD_NUMBER = `ST-8${String(Date.now()).slice(-3)}`;
const CART_NUMBER = `ST-7${String(Date.now()).slice(-3)}`;
const LEDGER_NUMBERS = [11, 12, 13].map((lead) => `ST-${lead}${String(Date.now()).slice(-3)}`);
const TEST_NUMBERS = [6, 5, 4, 3, 2].map((lead) => `ST-${lead}${String(Date.now()).slice(-3)}`);

const siteOrder = (number: string, extra: Record<string, unknown> = {}) => ({
  number,
  contacts: {
    name: `${PREFIX} Мария`,
    phone: "+7 999 555-01-01",
    email: "maria@example.com",
    telegram: "@maria",
    comment: "Позвонить после 18",
    delivery: "delivery",
    city: "Казань",
    address: "ул. Баумана, 1",
  },
  promocode: { name: "SPRING10", percent: 10, fullTotal: 5000 },
  total: 4500,
  items: [
    {
      garment: "Футболка Classic",
      method: "dtf",
      qty: 3,
      total: 4500,
      fullTotal: 5000,
      lines: [{ color: "Чёрный", qty: 3, perItem: 1500, total: 4500, sizes: [["M", 2], ["L", 1]] }],
      prints: [{ side: "front", method: "dtf", format: "A4", wCm: 21, hCm: 29.7, sourceDpi: 72 }],
    },
  ],
  files: [
    {
      name: `${number}-front.png`,
      title: "Файл печати",
      kind: "print_png",
      side: "front",
      item: 0,
      type: "image/png",
      sizeBytes: 123456,
      widthPx: 2480,
      heightPx: 3508,
    },
    { name: `${number}-preview.png`, title: "Макет на изделии", kind: "preview", side: "front", item: 0, type: "image/png", sizeBytes: 5000 },
  ],
  ...extra,
});

const idAt = (iso: string) =>
  new mongoose.Types.ObjectId(Math.floor(Date.parse(iso) / 1000).toString(16).padStart(8, "0") + randomBytes(8).toString("hex"));

const cleanup = async () => {
  await orders().deleteMany({ owner_name: { $regex: `^${PREFIX}` } });
  await orders().deleteMany({ order_number: { $in: [NUMBER, OLD_NUMBER, CART_NUMBER, ...TEST_NUMBERS, ...LEDGER_NUMBERS] } });
  // Erased orders lose the name the first line looks for.
  await orders().deleteMany({ "promocode.name": "OLDPROMO" });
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
  asAdmin.Cookie = adminCookie;
});

after(async () => {
  await cleanup();
  await mongoose.disconnect();
});

describe("ingest token", () => {
  test("refuses a missing or wrong token and writes nothing", async () => {
    assert.equal((await ingest(siteOrder(NUMBER), null)).status, 401);
    assert.equal((await ingest(siteOrder(NUMBER), "wrong-token")).status, 401);
    assert.equal(await orders().countDocuments({ order_number: NUMBER }), 0);
  });

  test("a session cookie is not a token", async () => {
    const res = await call("POST", "/api/orders/site", siteOrder(NUMBER), { Cookie: adminCookie });
    assert.equal(res.status, 401);
  });

  test("answers 503 when the server has no token configured", async () => {
    const saved = process.env.ORDERS_INGEST_TOKEN;
    delete process.env.ORDERS_INGEST_TOKEN;
    try {
      const errors: Array<{ status?: number }> = [];
      const req = { headers: { authorization: `Bearer ${INGEST_TOKEN}` } };
      requireIngestToken(req as never, {} as never, ((err?: { status?: number }) => errors.push(err ?? {})) as never);
      assert.equal(errors[0].status, 503);
    } finally {
      if (saved !== undefined) process.env.ORDERS_INGEST_TOKEN = saved;
    }
  });
});

describe("ingest", () => {
  test("refuses a malformed body", async () => {
    assert.equal((await ingest({ ...siteOrder(NUMBER), number: "12" })).status, 400);
    assert.equal((await ingest({ ...siteOrder(NUMBER), items: [] })).status, 400);
    assert.equal((await ingest({ ...siteOrder(NUMBER), total: "много" })).status, 400);
    assert.equal(await orders().countDocuments({ order_number: NUMBER }), 0);
  });

  test("stores the order once, and a repeat updates it instead of adding a second", async () => {
    const first = await ingest(siteOrder(NUMBER));
    assert.equal(first.status, 200);
    assert.deepEqual(first.json, { ok: true, number: NUMBER, created: true });
    const second = await ingest(siteOrder(NUMBER, { total: 4400 }));
    assert.deepEqual(second.json, { ok: true, number: NUMBER, created: false });
    assert.equal(await orders().countDocuments({ order_number: NUMBER }), 1);
    const doc = await orders().findOne({ order_number: NUMBER });
    assert.equal(doc!.discounted_price, 4400);
    assert.equal(doc!.total_price, 5000);
    assert.equal(doc!.source, "constructor");
  });

  test("keeps the source the site sends: a print order from the cart is marked as cart", async () => {
    assert.equal((await ingest(siteOrder(CART_NUMBER, { source: "shop" }))).status, 400);
    assert.equal((await ingest(siteOrder(CART_NUMBER, { source: "cart" }))).status, 200);
    const doc = await orders().findOne({ order_number: CART_NUMBER });
    assert.equal(doc!.source, "cart");
  });
});

describe("site orders in the admin", () => {
  const find = async () => {
    const res = await call("GET", `/api/orders/admin?search=${NUMBER}`, undefined, asAdmin);
    return res.json;
  };

  test("the list finds it by its ST number and shows that number", async () => {
    const list = await find();
    assert.equal(list.total, 1);
    const item = list.data[0];
    assert.equal(item.shortId, NUMBER);
    assert.equal(item.source, "constructor");
    assert.equal(item.owner_name, `${PREFIX} Мария`);
    assert.equal(item.total_price, 5000);
    assert.equal(item.discounted_price, 4400);
    assert.equal(item.promocode, "SPRING10");
    assert.equal(item.isShipping, true);
    assert.equal(item.itemsCount, 1);
    assert.equal(item.hasPrint, true);
    assert.equal(item.anonymized, false);
  });

  test("the list also finds it by phone and name", async () => {
    const byPhone = await call("GET", "/api/orders/admin?search=%2B7%20999%20555-01-01", undefined, asAdmin);
    assert.ok(byPhone.json.data.some((o: { shortId: string }) => o.shortId === NUMBER));
    const byName = await call("GET", `/api/orders/admin?search=${encodeURIComponent(`${PREFIX} мария`)}`, undefined, asAdmin);
    assert.ok(byName.json.data.some((o: { shortId: string }) => o.shortId === NUMBER));
  });

  test("the card has items, sizes and file details but no file link", async () => {
    const id = (await find()).data[0]._id;
    const res = await call("GET", `/api/orders/admin/${id}`, undefined, asAdmin);
    assert.equal(res.status, 200);
    const order = res.json.data;
    assert.equal(order.order_number, NUMBER);
    assert.equal(order.owner_telegram, "@maria");
    assert.equal(order.shipping_address, "Казань, ул. Баумана, 1");
    assert.equal(order.order_details[0].name, "Футболка Classic");
    assert.equal(order.order_details[0].color, "Чёрный");
    assert.deepEqual(order.order_details[0].qty, [
      { name: "M", qty: 2, userQty: 2 },
      { name: "L", qty: 1, userQty: 1 },
    ]);
    assert.deepEqual(order.print_files, [
      {
        name: `${NUMBER}-front.png`,
        title: "Файл печати",
        kind: "print_png",
        side: "front",
        item: 0,
        type: "image/png",
        sizeBytes: 123456,
        widthPx: 2480,
        heightPx: 3508,
        widthCm: 21,
        heightCm: 29.7,
        // The file itself is 300 dpi; the quality is that of the customer's image on this side.
        dpi: 72,
      },
      { name: `${NUMBER}-preview.png`, title: "Макет на изделии", kind: "preview", side: "front", item: 0, type: "image/png", sizeBytes: 5000 },
    ]);
  });

  test("the summary counts it, with the discounted sum and the promocode", async () => {
    const at = new Date().toISOString().replace("Z", "%2B00:00");
    const before = (await call("GET", `/api/orders/admin/summary?at=${at}`, undefined, asAdmin)).json;
    const bump = `ST-7${String(Date.now()).slice(-3)}`;
    try {
      await ingest(siteOrder(bump, { total: 1000, promocode: { name: `${PREFIX}PROMO`, percent: 10, fullTotal: 1111 } }));
      const after = (await call("GET", `/api/orders/admin/summary?at=${at}`, undefined, asAdmin)).json;
      assert.equal(after.today.count, before.today.count + 1);
      assert.equal(after.today.sum, before.today.sum + 1000);
      assert.deepEqual(
        after.today.promocodes.find((p: { name: string }) => p.name === `${PREFIX}PROMO`),
        { name: `${PREFIX}PROMO`, count: 1 }
      );
    } finally {
      await orders().deleteMany({ order_number: bump });
    }
  });
});

describe("retention", () => {
  test("erases contacts of old orders, keeps number, items, sums and promocode", async () => {
    await orders().insertMany([
      {
        _id: idAt("2019-05-10T12:00:00+03:00"),
        owner_name: `${PREFIX} Старая корзина`,
        owner_phone: "79995550102",
        owner_email: "old@example.com",
        comment: "комментарий",
        total_price: 2000,
        discounted_price: 1800,
        isShipping: true,
        shipping_price: 400,
        shipping_city: { city: "Омск" },
        shipping_point: { name: "ПВЗ", location: { address_full: "ул. Ленина" } },
        promocode: { name: "OLDPROMO" },
        order_details: [{ name: "Худи", qtyAll: 1 }],
      },
      {
        _id: idAt("2019-05-11T12:00:00+03:00"),
        order_number: OLD_NUMBER,
        source: "constructor",
        owner_name: `${PREFIX} Старый принт`,
        owner_phone: "79995550103",
        owner_email: "oldprint@example.com",
        owner_telegram: "@old",
        shipping_address: "Омск, ул. Ленина, 1",
        total_price: 3000,
        discounted_price: 3000,
        isShipping: true,
        promocode: { name: "" },
        order_details: [{ name: "Футболка", print: true }],
        print_files: [
          { name: "Иванов_Пётр_лого.png", title: "Иванов_Пётр_лого.png", kind: "client" },
          { name: "front.png", title: "Файл печати", kind: "print_png", side: "front" },
        ],
      },
    ]);
    const summaryAt = "2019-05-20T12:00:00%2B03:00";
    const before = (await call("GET", `/api/orders/admin/summary?at=${summaryAt}`, undefined, asAdmin)).json;

    // Orders made before the retention start are history: the cleanup never touches them.
    const now = new Date("2019-08-01T00:00:00+03:00");
    const first = await anonymizeExpired({ now, days: 30, from: new Date("2019-05-11T00:00:00+03:00") });
    assert.ok(first >= 1);
    const history = await orders().findOne({ "promocode.name": "OLDPROMO" });
    assert.equal(history!.owner_phone, "79995550102");
    assert.equal(history!.anonymizedAt, undefined);
    assert.ok((await orders().findOne({ order_number: OLD_NUMBER }))!.anonymizedAt instanceof Date);

    await anonymizeExpired({ now, days: 30, from: new Date("2019-01-01T00:00:00+03:00") });

    const cart = await orders().findOne({ owner_phone: "" , total_price: 2000, "promocode.name": "OLDPROMO" });
    assert.ok(cart);
    assert.equal(cart!.owner_name, undefined);
    assert.equal(cart!.owner_email, "");
    assert.equal(cart!.comment, "");
    assert.equal(cart!.shipping_city, undefined);
    assert.equal(cart!.shipping_point, undefined);
    assert.ok(cart!.anonymizedAt instanceof Date);
    assert.equal(cart!.discounted_price, 1800);
    assert.equal(cart!.order_details[0].name, "Худи");

    const print = await orders().findOne({ order_number: OLD_NUMBER });
    assert.equal(print!.owner_name, undefined);
    // The customer's own file names can carry their name; the print file is named by the site.
    assert.deepEqual(print!.print_files, [
      { name: "", title: "Файл клиента", kind: "client" },
      { name: "front.png", title: "Файл печати", kind: "print_png", side: "front" },
    ]);
    assert.equal(print!.owner_telegram, "");
    assert.equal(print!.shipping_address, "");
    assert.ok(print!.anonymizedAt instanceof Date);
    assert.equal(print!.total_price, 3000);

    const after = (await call("GET", `/api/orders/admin/summary?at=${summaryAt}`, undefined, asAdmin)).json;
    assert.deepEqual(after, before);
  });

  test("does not touch orders younger than the term", async () => {
    const fresh = await orders().findOne({ order_number: NUMBER });
    assert.equal(fresh!.owner_name, `${PREFIX} Мария`);
    assert.equal(fresh!.anonymizedAt, undefined);
  });

  test("a repeated send does not bring the contacts back", async () => {
    const res = await ingest(siteOrder(OLD_NUMBER));
    assert.equal(res.status, 200);
    assert.equal((await orders().findOne({ order_number: OLD_NUMBER }))!.owner_name, undefined);
  });
});

describe("forget the customer", () => {
  test("only an admin can do it", async () => {
    const id = (await orders().findOne({ order_number: NUMBER }))!._id.toHexString();
    assert.equal((await call("POST", `/api/orders/admin/${id}/forget`)).status, 401);
    assert.equal((await call("POST", `/api/orders/admin/${id}/forget`, undefined, { Cookie: userCookie })).status, 403);
    assert.equal((await orders().findOne({ order_number: NUMBER }))!.owner_name, `${PREFIX} Мария`);
  });

  test("erases contacts at once and keeps the order itself", async () => {
    const id = (await orders().findOne({ order_number: NUMBER }))!._id.toHexString();
    const res = await call("POST", `/api/orders/admin/${id}/forget`, undefined, asAdmin);
    assert.equal(res.status, 200);
    assert.equal(res.json.data.owner_name, "");
    assert.equal(res.json.data.owner_phone, "");
    assert.equal(res.json.data.owner_email, "");
    assert.equal(res.json.data.owner_telegram, "");
    assert.equal(res.json.data.comment, "");
    assert.equal(res.json.data.shipping_address, "");
    assert.equal(res.json.data.discounted_price, 4400);
    assert.equal(res.json.data.order_details[0].name, "Футболка Classic");
    assert.ok(res.json.data.anonymizedAt);
    const list = await call("GET", `/api/orders/admin?search=${NUMBER}`, undefined, asAdmin);
    assert.equal(list.json.data[0].anonymized, true);
    assert.equal(list.json.data[0].owner_name, "");
    // The payment handler saves the order through the model: an erased order must still pass its validation.
    assert.equal((await Order.findById(id))!.validateSync(), undefined);
  });

  test("a repeat is harmless, an unknown order is 404, a malformed id is 400", async () => {
    const id = (await orders().findOne({ order_number: NUMBER }))!._id.toHexString();
    assert.equal((await call("POST", `/api/orders/admin/${id}/forget`, undefined, asAdmin)).status, 200);
    assert.equal((await call("POST", "/api/orders/admin/000000000000000000000000/forget", undefined, asAdmin)).status, 404);
    assert.equal((await call("POST", "/api/orders/admin/nope/forget", undefined, asAdmin)).status, 400);
  });
});

// The API under test writes its logs to the folder it runs from: the repository root on a local run.
describe("logs", () => {
  const LOG_DIR = process.env.LOG_DIR ?? process.cwd();
  const lines = async (file: string) =>
    (await readFile(path.join(LOG_DIR, file), "utf8").catch(() => "")).split("\n").filter(Boolean);
  const waitForLine = async (file: string, marker: string) => {
    for (let i = 0; i < 30; i++) {
      const found = (await lines(file)).filter((line) => line.includes(marker)).pop();
      if (found) return found;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return "";
  };

  test("an error on the ingest route does not write the token to the error log", async () => {
    const marker = `logtest-${Date.now()}`;
    const res = await call("POST", `/api/orders/site?m=${marker}`, { number: "12" }, { Authorization: `Bearer ${INGEST_TOKEN}` });
    assert.equal(res.status, 400);
    const line = await waitForLine("error.log", marker);
    assert.ok(line, "the error is logged");
    assert.ok(!line.includes(INGEST_TOKEN), "no token in the log");
    assert.equal(JSON.parse(line).meta.req.headers.authorization, undefined);
  });

  test("erasing a customer's data leaves a record with the admin's id; a search leaves none", async () => {
    const id = (await orders().findOne({ order_number: NUMBER }))!._id.toHexString();
    const adminId = (await users().findOne({ email: ADMIN_EMAIL }))!._id.toHexString();
    const marker = `logtest-${Date.now()}`;
    await call("GET", `/api/orders/admin?search=${marker}`, undefined, asAdmin);
    assert.equal((await call("POST", `/api/orders/admin/${id}/forget?m=${marker}`, undefined, asAdmin)).status, 200);
    const line = await waitForLine("request.log", `${id}/forget?m=${marker}`);
    assert.ok(line, "the action is logged");
    assert.equal(JSON.parse(line).meta.userId, adminId);
    assert.ok(!(await lines("request.log")).some((l) => l.includes(`search=${marker}`)), "the search is not logged");
  });
});

describe("test orders", () => {
  const contacts = siteOrder("ST-0000").contacts;
  const isTest = async (number: string) => (await orders().findOne({ order_number: number }))?.isTest;

  test("marks an order with the test name, test Telegram or test phone", async () => {
    const [byName, byTelegram, byPhone] = TEST_NUMBERS;
    await ingest(siteOrder(byName, { contacts: { ...contacts, name: "Автотестов Тест" } }));
    await ingest(siteOrder(byTelegram, { contacts: { ...contacts, name: "Мария", telegram: "@Pinhead_Test" } }));
    await ingest(siteOrder(byPhone, { contacts: { ...contacts, name: "Мария", phone: "+7 (900) 123-45-67" } }));
    assert.equal(await isTest(byName), true);
    assert.equal(await isTest(byTelegram), true);
    assert.equal(await isTest(byPhone), true);
  });

  test("leaves a customer order unmarked, even with a surname that starts like the word", async () => {
    const number = TEST_NUMBERS[3];
    await ingest(siteOrder(number, { contacts: { ...contacts, name: "Тестова Мария" } }));
    assert.equal(await isTest(number), false);
  });

  test("marks a catalog cart order with test contacts, and leaves a customer one unmarked", async () => {
    const cartOrder = async (owner_name: string) => {
      const res = await call("POST", "/api/orders", {
        owner_name,
        owner_phone: "+7 921 555-01-01",
        owner_email: "cart-mark-test@example.com",
        order_total_price: 1200,
        order_discounted_price: 1200,
        order_key: "cart-mark-test",
        items: [{ name: "Футболка", qtyAll: 1, item_price: 1200, printPrice: 0 }],
        isShipping: false,
        shipping_price: 0,
        roistat: "n/a",
      });
      assert.equal(res.status, 200);
      return (await orders().findOne({ _id: new mongoose.Types.ObjectId(res.json.id) }))?.isTest;
    };
    try {
      assert.equal(await cartOrder("Автотестов Тест · @pinhead_test"), true);
      assert.equal(await cartOrder("Мария Иванова"), false);
    } finally {
      await orders().deleteMany({ owner_email: "cart-mark-test@example.com" });
    }
  });

  test("a repeat does not bring back a mark the admin removed", async () => {
    const number = TEST_NUMBERS[4];
    const body = siteOrder(number, { contacts: { ...contacts, name: "Тест" } });
    await ingest(body);
    const stored = await orders().findOne({ order_number: number });
    assert.equal(stored?.isTest, true);
    const unmarked = await call("PATCH", `/api/orders/admin/${stored?._id}`, { isTest: false }, asAdmin);
    assert.equal(unmarked.status, 200);
    await ingest(body);
    assert.equal(await isTest(number), false);
  });
});

describe("ledger import", () => {
  const [OLD, PROMO, KNOWN] = LEDGER_NUMBERS;
  const entry = (number: string, extra: Record<string, unknown> = {}) => ({
    number,
    receivedAt: "2020-05-10T09:30:00.000Z",
    source: "constructor",
    garment: "Футболка Classic + Худи",
    method: "dtf",
    qty: 3,
    total: 4500,
    promo: false,
    ...extra,
  });
  const importLedger = (entries: unknown, token: string | null = INGEST_TOKEN) =>
    call("POST", "/api/orders/site/ledger", { entries }, token === null ? {} : { Authorization: `Bearer ${token}` });

  test("refuses a missing token and a malformed list", async () => {
    assert.equal((await importLedger([entry(OLD)], null)).status, 401);
    assert.equal((await importLedger([entry("12")])).status, 400);
    assert.equal((await importLedger([entry(OLD, { receivedAt: "вчера" })])).status, 400);
    assert.equal(await orders().countDocuments({ order_number: OLD }), 0);
  });

  test("stores short records dated by the ledger and skips orders already stored", async () => {
    await ingest(siteOrder(KNOWN));
    const res = await importLedger([entry(OLD), entry(PROMO, { source: "cart", promo: true }), entry(KNOWN, { total: 1 })]);
    assert.equal(res.status, 200);
    assert.deepEqual(res.json, { ok: true, created: 2, skipped: 1 });
    assert.deepEqual(await importLedger([entry(OLD)]).then((r) => r.json), { ok: true, created: 0, skipped: 1 });

    const list = await call("GET", `/api/orders/admin?search=${OLD}`, undefined, asAdmin);
    assert.equal(list.json.total, 1);
    const { _id, ...item } = list.json.data[0];
    assert.deepEqual(item, {
      shortId: OLD,
      source: "constructor",
      anonymized: false,
      imported: true,
      createdAt: "2020-05-10T09:30:00.000Z",
      owner_name: "",
      total_price: 4500,
      discounted_price: 4500,
      promocode: "",
      isShipping: false,
      itemsCount: 1,
      hasPrint: true,
      isTest: false,
    });
    const card = await call("GET", `/api/orders/admin/${_id}`, undefined, asAdmin);
    assert.equal(card.json.data.imported, true);
    assert.deepEqual(
      card.json.data.order_details.map((d: { name: string; qtyAll: number; item_price: number; method: string }) => [d.name, d.qtyAll, d.item_price, d.method]),
      [["Футболка Classic + Худи", 3, 4500, "dtf"]]
    );

    const promo = await orders().findOne({ order_number: PROMO });
    assert.equal(promo?.source, "cart");
    assert.equal(promo?.promocode.name, "применён");
    // the full order stored earlier is left as it was
    assert.equal((await orders().findOne({ order_number: KNOWN }))?.discounted_price, 4500);
  });

  test("a full copy that arrives later replaces the short record", async () => {
    await ingest(siteOrder(OLD));
    const stored = await orders().findOne({ order_number: OLD });
    assert.equal(stored?.imported, false);
    assert.equal(stored?.owner_name, `${PREFIX} Мария`);
    assert.equal(await orders().countDocuments({ order_number: OLD }), 1);
  });
});
