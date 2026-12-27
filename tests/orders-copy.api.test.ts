/**
 * Tests of the order copies against a running API and its own EMPTY database. The receiver is a stub in this file.
 * Never point them at production or at a database with real orders: every order there would be sent to the stub.
 *
 *   ORDERS_COPY_URL=http://127.0.0.1:8191/orders ORDERS_COPY_TOKEN=<32+ characters> \
 *   ORDERS_COPY_FROM=2026-01-01T00:00:00+03:00 ORDERS_COPY_INTERVAL_SECONDS=1 \
 *   API_URL=http://localhost:8100 DBURL=mongodb://127.0.0.1:27118 \
 *     node --require ts-node/register/transpile-only --test tests/orders-copy.api.test.ts
 *
 * Start the API with the same ORDERS_COPY_* values.
 */
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import mongoose from "mongoose";

const API_URL = process.env.API_URL ?? "";
const DBURL = process.env.DBURL ?? "";
const COPY_URL = process.env.ORDERS_COPY_URL ?? "";
const TOKEN = process.env.ORDERS_COPY_TOKEN ?? "";

if (!API_URL || !DBURL || /pnhd\.ru/.test(API_URL + COPY_URL)) {
  throw new Error("Set API_URL and DBURL to a local API and its test database");
}

type Call = { auth: string; raw: string; body: Record<string, any>; at: number };
let answer: number | "drop" = 200;
/** Some other site answers 200 with a page. */
let page = false;
let answerFor: Record<string, number> = {};
/** Record ids of every check, and the ones the stub calls lost. */
const checks: string[][] = [];
let missing: string[] = [];
const calls: Call[] = [];
const stub = createServer((req, res) => {
  let raw = "";
  req.on("data", (chunk) => (raw += chunk));
  req.on("end", () => {
    const { order: body, check } = JSON.parse(raw);
    if (check) checks.push(check);
    else calls.push({ auth: req.headers.authorization ?? "", raw, body, at: Date.now() });
    if (answer === "drop") return void req.socket.destroy();
    res.statusCode = (body && answerFor[body.number]) ?? answer;
    if (res.statusCode !== 200) return void res.end("{}");
    if (page) return void res.end("<html>ok</html>");
    res.end(JSON.stringify(check ? { ok: true, missing: check.filter((id: string) => missing.includes(id)) } : { ok: true }));
  });
});

const db = () => mongoose.connection.db!;
const orders = () => db().collection("orders");
const clear = async () => {
  await orders().deleteMany({});
  await db().collection("order_copies").deleteMany({});
};
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const waitFor = async (check: () => boolean, ms = 8000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) assert.fail(`not sent in time, calls: ${calls.map((c) => c.body.number).join(", ")}`);
    await wait(50);
  }
};
const sent = (number: string) => calls.filter((call) => call.body.number === number);

const idAt = (iso: string) =>
  new mongoose.Types.ObjectId(Math.floor(Date.parse(iso) / 1000).toString(16).padStart(8, "0") + randomBytes(8).toString("hex"));

const contacts = {
  owner_name: "Секрет Клиентов",
  owner_phone: "+79215550199",
  owner_email: "secret-client@example.com",
  owner_telegram: "@secret_client",
  comment: "Секретный комментарий",
  shipping_address: "Казань, Секретная улица, 1",
  shipping_city: { city: "Казань", code: 424 },
  shipping_point: { code: "KZN1", name: "Секретный пункт" },
};

const insert = async (number: string, fields: Record<string, unknown> = {}, iso = "2026-12-20T12:00:00+03:00") => {
  const _id = idAt(iso);
  await orders().insertOne({
    _id, order_number: number, source: "constructor", isTest: false, ...contacts,
    total_price: 1000, discounted_price: 1000, promocode: { name: "" }, isShipping: false,
    order_details: [{ name: "Футболка", qtyAll: 1, item_price: 1000 }], print_files: [],
    ...fields,
  });
  return _id;
};

describe("copies of orders", { skip: !COPY_URL && "set ORDERS_COPY_* for the API and the tests" }, () => {
  before(async () => {
    await mongoose.connect(DBURL, { dbName: "studio" });
    const foreign = await orders().countDocuments({ owner_name: { $ne: contacts.owner_name } });
    assert.equal(foreign, 0, "the test database must have no other orders");
    await clear();
    await new Promise<void>((resolve) => stub.listen(Number(new URL(COPY_URL).port), "127.0.0.1", resolve));
  });
  beforeEach(async () => {
    await clear();
    // A pass that has already read the old orders ends before the test starts counting.
    await wait(300);
    answer = 200;
    answerFor = {};
    page = false;
    missing = [];
    calls.splice(0);
    checks.splice(0);
  });
  after(async () => {
    await clear();
    await mongoose.disconnect();
    stub.closeAllConnections();
    stub.close();
  });

  test("constructor order: exact copy with the customer", async () => {
    const id = await insert("ST-9001", {
      total_price: 5000, discounted_price: 4500, promocode: { name: "SPRING10" }, isShipping: true,
      order_details: [{
        name: "Футболка Oversize", color: "Белый", qtyAll: 3, item_price: 4500, method: "dtf",
        qty: [{ name: "M", qty: 2, userQty: 2 }],
        lines: [{ color: "Белый", qty: 3, perItem: 1500, total: 4500, sizes: [{ name: "M", qty: 2 }, { name: "L", qty: 1 }] }],
        sides: [{ side: "front", method: "dtf", format: "A4", wCm: 20, hCm: 28, sourceDpi: 120 }],
      }],
      print_files: [{ name: "client-1.png", title: "Логотип.png", kind: "client", side: "front", item: 0, type: "image/png", sizeBytes: 2048, widthPx: 600, heightPx: 850 }],
      // Unknown to the copy: must not be sent.
      session_token: "hidden", payment_id: "hidden",
    });
    await waitFor(() => sent("ST-9001").length > 0);
    const [call] = sent("ST-9001");
    assert.equal(call.auth, `Bearer ${TOKEN}`);
    assert.deepEqual(call.body, {
      source_id: id.toHexString(),
      number: "ST-9001",
      source: "constructor",
      ordered_at: "2026-12-20T09:00:00.000Z",
      is_test: false,
      brief: false,
      total: 4500,
      full_total: 5000,
      promocode: "SPRING10",
      delivery: "delivery",
      delivery_cost: null,
      items: [{
        garment: "Футболка Oversize", qty: 3, total: 4500, print_total: null, image: null, places: null,
        lines: [{ color: "Белый", qty: 3, total: 4500, sizes: [["M", 2], ["L", 1]] }],
        prints: [{ side: "front", method: "dtf", format: "A4", wCm: 20, hCm: 28, dpi: 120, price: null, name: "", file: null }],
      }],
      files: [{ kind: "client", side: "front", sizeBytes: 2048, name: "Логотип.png", item: 0, type: "image/png", widthPx: 600, heightPx: 850, dpi: null }],
      client: { name: "Секрет Клиентов", phone: "+79215550199", email: "secret-client@example.com", telegram: "@secret_client" },
      comment: "Секретный комментарий",
      address: "Казань, Секретная улица, 1",
      paid: false,
      roistat: null,
    });
    assert.doesNotMatch(call.raw, /hidden/);
  });

  test("catalog order: ordered sizes, short number, print size and delivery price", async () => {
    const id = await insert("", {
      source: "cart", isShipping: true, shipping_price: 390, isPayed: true, roistat: "12345",
      owner_name: "Секрет Клиентов · @cart_client", owner_telegram: undefined, shipping_address: undefined,
      order_details: [{
        name: "Худи", color: "Черный", qtyAll: 2, item_price: 9000, printPrice: 1600, back_print: "Принт на спине", image_url: "/local/photo.png",
        qty: [{ name: "S", qty: 13, userQty: 0 }, { name: "M", qty: 11, userQty: 2 }],
        prints: [{ file: "https://cdn.example.com/secret.png", name: "secret.png", size: "20x30", format: "A4", price: 800 }],
      }],
    });
    await orders().updateOne({ _id: id }, { $unset: { order_number: 1 } });
    const number = id.toHexString().slice(-6).toUpperCase();
    await waitFor(() => sent(number).length > 0);
    const { body } = sent(number)[0];
    assert.equal(body.source, "catalog");
    assert.equal(body.full_total, null);
    assert.equal(body.delivery_cost, 390);
    assert.deepEqual(body.items, [{
      garment: "Худи", qty: 2, total: 9000, print_total: 1600, image: null, places: "Спина: Принт на спине",
      lines: [{ color: "Черный", qty: 2, total: null, sizes: [["M", 2]] }],
      prints: [{ side: "", method: "", format: "A4", wCm: 20, hCm: 30, dpi: null, price: 800, name: "secret.png", file: "https://cdn.example.com/secret.png" }],
    }]);
    assert.deepEqual(body.client, { name: "Секрет Клиентов", phone: "+79215550199", email: "secret-client@example.com", telegram: "@cart_client" });
    assert.equal(body.address, "Казань, пункт СДЭК KZN1, Секретный пункт");
    assert.equal(body.paid, true);
    assert.equal(body.roistat, "12345");
  });

  test("sent once; a changed order is sent again, an erased one goes without the customer", async () => {
    const id = await insert("ST-9002");
    await waitFor(() => sent("ST-9002").length === 1);
    await orders().updateOne({ _id: id }, { $set: { owner_phone: "", anonymizedAt: new Date() }, $unset: { owner_name: 1 } });
    await waitFor(() => sent("ST-9002").length === 2);
    await wait(2500);
    assert.equal(sent("ST-9002").length, 2);
    const { body, raw } = sent("ST-9002")[1];
    assert.equal(body.source_id, id.toHexString());
    assert.deepEqual([body.client, body.comment, body.address], [null, null, null]);
    assert.doesNotMatch(raw, /секрет|secret|5550199|казань/i);
  });

  test("a test order and an order before the start date are not sent; a later test mark is", async () => {
    await insert("ST-9003", { isTest: true });
    await insert("ST-9004", {}, "2025-12-31T23:00:00+03:00");
    const id = await insert("ST-9005");
    await waitFor(() => sent("ST-9005").length === 1);
    await orders().updateOne({ _id: id }, { $set: { isTest: true } });
    await waitFor(() => sent("ST-9005").length === 2);
    assert.equal(sent("ST-9005")[1].body.is_test, true);
    assert.equal(sent("ST-9003").length, 0);
    assert.equal(sent("ST-9004").length, 0);
  });

  test("receiver down: the order waits, only the sign of life is sent, then it gets through", async () => {
    answer = "drop";
    await insert("ST-9006");
    await waitFor(() => checks.length >= 3);
    assert.equal(sent("ST-9006").length, 0);
    assert.equal((await fetch(`${API_URL}/health`)).status, 200);
    answer = 200;
    await waitFor(() => sent("ST-9006").length === 1);
    await wait(2500);
    assert.equal(sent("ST-9006").length, 1);
  });

  test("a page of another site instead of the receiver is not a success", async () => {
    page = true;
    await insert("ST-9011");
    await waitFor(() => checks.length >= 2);
    assert.equal(sent("ST-9011").length, 0);
    page = false;
    await waitFor(() => sent("ST-9011").length === 1);
  });

  test("the receiver hears from the server even when there are no orders", async () => {
    await waitFor(() => checks.length >= 2);
    assert.deepEqual(checks.at(-1), []);
    assert.equal(calls.length, 0);
  });

  test("a refused order does not hold the others and is tried again when it changes", async () => {
    answerFor = { "ST-9007": 422 };
    const id = await insert("ST-9007", {}, "2026-12-20T12:00:00+03:00");
    await insert("ST-9008", {}, "2026-12-20T13:00:00+03:00");
    await waitFor(() => sent("ST-9008").length === 1);
    await wait(2500);
    assert.equal(sent("ST-9007").length, 1);
    answerFor = {};
    await orders().updateOne({ _id: id }, { $set: { discounted_price: 800 } });
    await waitFor(() => sent("ST-9007").length === 2);
  });

  test("an order that breaks the receiver does not block the queue", async () => {
    answerFor = { "ST-9009": 500 };
    await insert("ST-9009", {}, "2026-12-20T12:00:00+03:00");
    await insert("ST-9010", {}, "2026-12-20T13:00:00+03:00");
    await waitFor(() => sent("ST-9010").length === 1, 15000);
    await waitFor(() => sent("ST-9009").length === 3, 15000);
    const [a, b, c] = sent("ST-9009").map((call) => call.at);
    assert.ok(c - b > b - a, "the second pause is longer than the first");
  });
});
