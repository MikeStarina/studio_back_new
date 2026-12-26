/**
 * HTTP tests for online payment (T-Bank, SBP). The bank, CDEK and Bitrix are one stub in this file:
 * start the API with the same stub addresses and keys. Never point them at production: they create and delete orders.
 *
 *   PAYMENT_ENABLED=1 TBANK_TERMINAL_KEY=TestDEMO TBANK_PASSWORD=stub-password TBANK_TAXATION=usn_income TBANK_VAT=none \
 *   TBANK_API_URL=http://127.0.0.1:8191/v2 CDEK_AUTH_URL=http://127.0.0.1:8191/cdek \
 *   CDEK_CALCULATE_DELIVERY=http://127.0.0.1:8191/cdek/calculate BITRIX_STUB_URL=http://127.0.0.1:8191/bitrix \
 *   PAYMENT_CHECK_AFTER_MS=500 ORDERS_INGEST_TOKEN=test-ingest MAIL_STUB=1 PORT=8101 npm run dev
 *
 *   PAYMENT_STUB_PORT=8191 API_URL=http://localhost:8101 DBURL=mongodb://127.0.0.1:27117 \
 *     node --require ts-node/register/transpile-only --test tests/payments.api.test.ts
 *
 * Without PAYMENT_STUB_PORT the file is skipped: the common run (npm run test:api) has payment off.
 */
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import mongoose from "mongoose";

const API_URL = process.env.API_URL ?? "";
const DBURL = process.env.DBURL ?? "";
const STUB_PORT = Number(process.env.PAYMENT_STUB_PORT ?? 0);
const skip = !STUB_PORT;
const PASSWORD = "stub-password";
const TERMINAL = "TestDEMO";
const PREFIX = "PAYTEST";
const stamp = String(Date.now()).slice(-4);
const number = (n: number) => `ST-98${n}${stamp}`;

if (!API_URL || !DBURL || /pnhd\.ru/.test(API_URL)) {
  throw new Error("Set API_URL and DBURL to a local API and its test database");
}

/** Signature as the bank documents it, written here on its own so the test does not reuse the code it checks. */
const sign = (params: Record<string, unknown>) =>
  createHash("sha256")
    .update(
      Object.entries({ ...params, Password: PASSWORD })
        .filter(([key, value]) => key !== "Token" && typeof value !== "object")
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([, value]) => String(value))
        .join("")
    )
    .digest("hex");

type BankCall = { method: string; body: Record<string, any> };
let bankCalls: BankCall[] = [];
let bitrixCalls: Array<{ method: string; fields: URLSearchParams }> = [];
let cdekBodies: Array<Record<string, any>> = [];
let cdekTotal = 476.71;
let paymentSeq = 0;
/** What GetState reports for a payment id; NEW when not set. */
const bankStates = new Map<string, { Status: string; Amount: number }>();

const stub = createServer((req, res) => {
  let raw = "";
  req.on("data", (chunk) => (raw += chunk));
  req.on("end", () => {
    const path = new URL(req.url ?? "", "http://stub").pathname;
    res.setHeader("Content-Type", "application/json");
    if (path.startsWith("/bitrix/rest/")) {
      const method = /([a-z.]+)\.json$/.exec(path)?.[1] ?? "";
      bitrixCalls.push({ method, fields: new URLSearchParams(raw) });
      return void res.end(JSON.stringify({ result: method === "crm.deal.list" ? [{ ID: "7001" }] : 1 }));
    }
    if (path.startsWith("/cdek/token")) return void res.end(JSON.stringify({ access_token: "cdek" }));
    if (path.startsWith("/cdek/calculate")) {
      cdekBodies.push(JSON.parse(raw));
      return void res.end(JSON.stringify({ total_sum: cdekTotal }));
    }
    const method = path.replace("/v2/", "");
    const body = JSON.parse(raw || "{}");
    bankCalls.push({ method, body });
    assert.equal(body.Token, sign(body), `${method} is signed`);
    if (method === "Init") {
      paymentSeq += 1;
      return void res.end(JSON.stringify({
        Success: true, ErrorCode: "0", TerminalKey: TERMINAL, Status: "NEW", PaymentId: String(9000 + paymentSeq),
        OrderId: body.OrderId, Amount: body.Amount, PaymentURL: `https://pay.example/${9000 + paymentSeq}`,
      }));
    }
    if (method === "Cancel") return void res.end(JSON.stringify({ Success: true, ErrorCode: "0", Status: "CANCELED" }));
    if (method === "GetState") {
      const state = bankStates.get(String(body.PaymentId)) ?? { Status: "NEW", Amount: 0 };
      return void res.end(JSON.stringify({ Success: true, ErrorCode: "0", PaymentId: body.PaymentId, ...state }));
    }
    res.statusCode = 404;
    res.end("{}");
  });
});

const db = () => mongoose.connection.db!;
const orders = () => db().collection("orders");
const payments = () => db().collection("payments");

const cleanup = async () => {
  const own = await orders().find({ owner_name: { $regex: `^${PREFIX}` } }).project({ _id: 1 }).toArray();
  await payments().deleteMany({ orders: { $in: own.map((o) => o._id) } });
  await orders().deleteMany({ owner_name: { $regex: `^${PREFIX}` } });
};

/** A print order as the site server stores it: its total is already the server price. */
const printOrder = async (n: number, total = 2490) => {
  await orders().insertOne({
    owner_name: `${PREFIX} Принт`, owner_phone: "+7 921 555-01-01", owner_email: "pay-test@example.com",
    order_number: number(n), source: "constructor", total_price: total, discounted_price: total,
    isShipping: false, createdAt: new Date(),
    order_details: [{ name: "Футболка оверсайз", qtyAll: 2, item_price: total, print: true }],
  });
  return number(n);
};

let product: { _id: mongoose.Types.ObjectId; name: string; price: number; type: string; slug: string };

const catalogOrder = async (overrides: Record<string, unknown> = {}, qty = 2) => {
  const full = product.price * qty;
  const res = await fetch(`${API_URL}/api/orders`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      owner_name: `${PREFIX} Каталог`, owner_phone: "79215550101", owner_email: "pay-test@example.com",
      order_total_price: full, order_discounted_price: full, order_key: PREFIX,
      items: [{ _id: String(product._id), name: product.name, qtyAll: qty, item_price: full, printPrice: 0,
        sizes: [{ name: "M", qty: 10, userQty: qty }], qty: [{ name: "M", qty: 10, userQty: qty }] }],
      isShipping: false, shipping_price: 0, roistat: "n/a",
      ...overrides,
    }),
  });
  assert.equal(res.status, 200);
  return ((await res.json()) as { id: string }).id;
};

const createPayment = (refs: string[]) =>
  fetch(`${API_URL}/api/payments`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ orders: refs }),
  });

const created = async (refs: string[]) => {
  const res = await createPayment(refs);
  assert.equal(res.status, 200);
  return (await res.json()) as { status: string; id: string; key: string; paymentUrl: string; amount: number; reason?: string };
};

const notify = (fields: Record<string, unknown>, password?: string) => {
  const body = { TerminalKey: TERMINAL, Success: true, ErrorCode: "0", ...fields };
  const Token = password ? createHash("sha256").update("forged").digest("hex") : sign(body);
  return fetch(`${API_URL}/api/payments/tbank/notify`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...body, Token, Data: { bankName: "Т-Банк" } }),
  });
};

const status = async (id: string, key: string) => {
  const res = await fetch(`${API_URL}/api/payments/${id}?k=${key}`);
  return { code: res.status, body: res.status === 200 ? ((await res.json()) as Record<string, any>) : null };
};

/** Side effects of a paid notice run after the answer to the bank. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 300));

before(async () => {
  if (skip) return;
  await mongoose.connect(DBURL, { dbName: "studio" });
  await cleanup();
  const found = await db().collection("products").findOne({ price: { $gt: 100 }, "shippingParams.weight": { $gt: 0 } });
  assert.ok(found, "the test database has a catalog product with a price and a weight");
  product = found as unknown as typeof product;
  await new Promise<void>((resolve) => stub.listen(STUB_PORT, "127.0.0.1", resolve));
});

after(async () => {
  if (skip) return;
  await cleanup();
  await mongoose.disconnect();
  stub.close();
});

beforeEach(() => {
  bankCalls = [];
  bitrixCalls = [];
  cdekBodies = [];
});

describe("payment config", { skip }, () => {
  test("reports that payment is on", async () => {
    const res = await fetch(`${API_URL}/api/payments/config`);
    assert.deepEqual(await res.json(), { enabled: true });
  });
});

describe("creating a payment", { skip }, () => {
  test("a print order is paid by its server price with a full prepayment receipt", async () => {
    const st = await printOrder(1, 2490);
    const payment = await created([st]);
    assert.equal(payment.status, "awaiting");
    assert.equal(payment.amount, 2490);
    assert.match(payment.paymentUrl, /^https:\/\/pay\.example\//);

    const init = bankCalls.find((c) => c.method === "Init")!.body;
    assert.equal(init.Amount, 249000);
    assert.equal(init.OrderId, `${st}-1`);
    assert.equal(init.PayType, "O");
    assert.match(init.NotificationURL, /\/api\/payments\/tbank\/notify$/);
    assert.match(init.SuccessURL, new RegExp(`/pay/${payment.id}\\?k=${payment.key}$`));
    assert.match(init.RedirectDueDate, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\+03:00$/);
    assert.equal(init.Receipt.Taxation, "usn_income");
    assert.equal(init.Receipt.Email, "pay-test@example.com");
    assert.equal(init.Receipt.Items.reduce((sum: number, i: any) => sum + i.Amount, 0), 249000);
    for (const item of init.Receipt.Items) {
      assert.equal(item.Amount, item.Price * item.Quantity);
      assert.equal(item.PaymentMethod, "full_prepayment");
      assert.equal(item.Tax, "none");
    }
    assert.equal((await orders().findOne({ order_number: st }))?.payment_status, "awaiting");
  });

  test("the same orders sent again get the same payment, not a second one", async () => {
    const st = await printOrder(2);
    const first = await created([st]);
    const again = await created([st]);
    assert.equal(again.id, first.id);
    assert.equal(again.paymentUrl, first.paymentUrl);
    assert.equal(bankCalls.filter((c) => c.method === "Init").length, 1);
  });

  test("a number the backend has not received yet is reported as not ready", async () => {
    const res = await createPayment([number(9)]);
    assert.equal(res.status, 409);
    assert.deepEqual(await res.json(), { reason: "not_ready" });
  });

  test("a catalog order is paid by the catalog price, not by the price from the browser", async () => {
    const id = await catalogOrder();
    const payment = await created([id]);
    assert.equal(payment.status, "awaiting");
    assert.equal(payment.amount, product.price * 2);
  });

  test("a catalog order whose browser price does not match the catalog is left to the manager", async () => {
    const id = await catalogOrder({ order_total_price: 10, order_discounted_price: 10 });
    const payment = await created([id]);
    assert.deepEqual(payment, { status: "unavailable", reason: "unpriced" });
    assert.equal(bankCalls.length, 0);
    assert.deepEqual(await created([id]), { status: "unavailable", reason: "unpriced" });
    assert.equal(bitrixCalls.filter((c) => c.method === "crm.timeline.comment.add").length, 0, "an order without a number has no deal to note");
  });

  test("an order below the SBP minimum is left to the manager, and the deal is told so once", async () => {
    const st = await printOrder(13, 5);
    assert.deepEqual(await created([st]), { status: "unavailable", reason: "unpriced" });
    assert.deepEqual(await created([st]), { status: "unavailable", reason: "unpriced" });
    const comments = bitrixCalls.filter((c) => c.method === "crm.timeline.comment.add");
    assert.equal(comments.length, 1);
    assert.match(comments[0].fields.get("fields[COMMENT]") ?? "", /Выставьте счёт вручную/);
    assert.equal((await orders().findOne({ order_number: st }))?.payment_status, "manual");
  });

  test("a payment the manager cancelled is not started again by a repeated checkout", async () => {
    const st = await printOrder(14);
    await created([st]);
    await notify({ OrderId: `${st}-1`, PaymentId: 9000 + paymentSeq, Status: "CANCELED", Amount: 249000 });
    assert.deepEqual(await created([st]), { status: "unavailable", reason: "closed" });
  });

  test("delivery is recalculated through CDEK as the site does it", async () => {
    cdekTotal = 476.71;
    const delivery = Math.round(476.71 / 0.965);
    const id = await catalogOrder({ isShipping: true, shipping_price: delivery, shipping_city: { code: 44 } });
    const payment = await created([id]);
    assert.equal(payment.amount, product.price * 2 + delivery);
    const cdek = cdekBodies[0];
    assert.equal(cdek.tariff_code, "138");
    assert.equal(cdek.to_location.code, "44");
    assert.equal(cdek.services[0].parameter, String(product.price * 2));
    const items = bankCalls.find((c) => c.method === "Init")!.body.Receipt.Items;
    assert.deepEqual(items.at(-1), {
      Name: "Доставка СДЭК", Price: delivery * 100, Quantity: 1, Amount: delivery * 100,
      Tax: "none", PaymentMethod: "full_prepayment", PaymentObject: "service", MeasurementUnit: "шт",
    });
  });

  test("a delivery price lower than CDEK gives no online payment", async () => {
    cdekTotal = 476.71;
    const id = await catalogOrder({ isShipping: true, shipping_price: 1, shipping_city: { code: 44 } });
    assert.deepEqual(await created([id]), { status: "unavailable", reason: "unpriced" });
  });

  test("a mixed cart is one payment for both orders", async () => {
    const id = await catalogOrder();
    const st = await printOrder(3, 1500);
    const payment = await created([id, st]);
    assert.equal(payment.amount, product.price * 2 + 1500);
    assert.equal(bankCalls.find((c) => c.method === "Init")!.body.OrderId, `${st}-1`);
  });
});

describe("bank notices", { skip }, () => {
  test("a confirmed payment marks the orders paid once, however often the bank repeats it", async () => {
    const st = await printOrder(4, 2490);
    const payment = await created([st]);
    const paymentId = 9000 + paymentSeq;

    for (const s of ["AUTHORIZED", "CONFIRMED", "CONFIRMED"]) {
      const res = await notify({ OrderId: `${st}-1`, PaymentId: paymentId, Status: s, Amount: 249000 });
      assert.equal(res.status, 200);
      assert.equal(await res.text(), "OK");
    }
    await settle();

    const order = await orders().findOne({ order_number: st });
    assert.equal(order?.isPayed, true);
    assert.equal(order?.payment_status, "paid");
    assert.equal((await status(payment.id, payment.key)).body?.status, "paid");
    const comments = bitrixCalls.filter((c) => c.method === "crm.timeline.comment.add");
    assert.equal(comments.length, 1, "the deal gets one paid comment");
    assert.match(comments[0].fields.get("fields[COMMENT]") ?? "", /Оплачено через СБП: 2\u00a0490\u00a0₽/);
    assert.equal(comments[0].fields.get("fields[ENTITY_ID]"), "7001");
    const lookup = bitrixCalls.find((c) => c.method === "crm.deal.list")!;
    assert.equal(lookup.fields.get("filter[UF_CRM_1700558521016]"), st);
  });

  test("a notice with a wrong signature changes nothing", async () => {
    const st = await printOrder(5);
    const payment = await created([st]);
    const res = await notify({ OrderId: `${st}-1`, PaymentId: 9000 + paymentSeq, Status: "CONFIRMED", Amount: 249000 }, "forged");
    assert.equal(res.status, 400);
    assert.equal((await status(payment.id, payment.key)).body?.status, "awaiting");
  });

  test("a confirmed notice with another amount does not mark the order paid", async () => {
    const st = await printOrder(6);
    const payment = await created([st]);
    const res = await notify({ OrderId: `${st}-1`, PaymentId: 9000 + paymentSeq, Status: "CONFIRMED", Amount: 100 });
    assert.equal(await res.text(), "OK");
    assert.equal((await status(payment.id, payment.key)).body?.status, "awaiting");
  });

  test("a rejected payment can be paid again with a new attempt, and the old one is cancelled", async () => {
    const st = await printOrder(7, 2490);
    const payment = await created([st]);
    const firstId = 9000 + paymentSeq;
    await notify({ OrderId: `${st}-1`, PaymentId: firstId, Status: "REJECTED", Success: false, ErrorCode: "1051", Amount: 249000 });
    assert.equal((await status(payment.id, payment.key)).body?.status, "failed");

    const retry = await fetch(`${API_URL}/api/payments/${payment.id}/retry?k=${payment.key}`, { method: "POST" });
    assert.equal(retry.status, 200);
    const again = (await retry.json()) as { status: string; paymentUrl: string };
    assert.equal(again.status, "awaiting");
    assert.notEqual(again.paymentUrl, payment.paymentUrl);
    assert.equal(bankCalls.filter((c) => c.method === "Init").at(-1)!.body.OrderId, `${st}-2`);
    assert.equal(bankCalls.find((c) => c.method === "Cancel")!.body.PaymentId, String(firstId));

    // The cancel of the old attempt comes back as a notice: it must not touch the new one.
    await notify({ OrderId: `${st}-1`, PaymentId: firstId, Status: "CANCELED", Amount: 249000 });
    assert.equal((await status(payment.id, payment.key)).body?.status, "awaiting");

    await notify({ OrderId: `${st}-2`, PaymentId: 9000 + paymentSeq, Status: "CONFIRMED", Amount: 249000 });
    assert.equal((await status(payment.id, payment.key)).body?.status, "paid");
  });

  test("a second attempt paid after the first is flagged for a refund and the order stays paid", async () => {
    const st = await printOrder(8, 2490);
    const payment = await created([st]);
    const firstId = 9000 + paymentSeq;
    await notify({ OrderId: `${st}-1`, PaymentId: firstId, Status: "DEADLINE_EXPIRED", Success: false, Amount: 249000 });
    assert.equal((await status(payment.id, payment.key)).body?.status, "expired");
    await fetch(`${API_URL}/api/payments/${payment.id}/retry?k=${payment.key}`, { method: "POST" });
    const secondId = 9000 + paymentSeq;

    await notify({ OrderId: `${st}-2`, PaymentId: secondId, Status: "CONFIRMED", Amount: 249000 });
    await notify({ OrderId: `${st}-1`, PaymentId: firstId, Status: "CONFIRMED", Amount: 249000 });
    await settle();

    const stored = await payments().findOne({ _id: new mongoose.Types.ObjectId(payment.id) });
    assert.equal(stored?.status, "paid");
    assert.equal(stored?.paidPaymentId, String(secondId));
    assert.deepEqual(stored?.doubleCharge, [String(firstId)]);
    const comments = bitrixCalls.filter((c) => c.method === "crm.timeline.comment.add").map((c) => c.fields.get("fields[COMMENT]"));
    assert.ok(comments.some((text) => /второй раз/.test(text ?? "")), "the manager is told to refund");
  });

  test("a refund notice moves a paid payment to refunded", async () => {
    const st = await printOrder(10, 2490);
    const payment = await created([st]);
    await notify({ OrderId: `${st}-1`, PaymentId: 9000 + paymentSeq, Status: "CONFIRMED", Amount: 249000 });
    await notify({ OrderId: `${st}-1`, PaymentId: 9000 + paymentSeq, Status: "REFUNDED", Amount: 249000 });
    assert.equal((await status(payment.id, payment.key)).body?.status, "refunded");
    assert.equal((await orders().findOne({ order_number: st }))?.payment_status, "refunded");
  });
});

describe("payment page data", { skip }, () => {
  test("is given only with the key of the link", async () => {
    const st = await printOrder(11);
    const payment = await created([st]);
    assert.equal((await status(payment.id, "0".repeat(32))).code, 404);
    assert.equal((await status("not-an-id", payment.key)).code, 404);
    const { body } = await status(payment.id, payment.key);
    assert.deepEqual(body, { status: "awaiting", amount: 2490, numbers: [st], paymentUrl: payment.paymentUrl });
  });

  test("a page still waiting after a lost notice asks the bank and shows the payment paid", async () => {
    const st = await printOrder(12, 2490);
    const payment = await created([st]);
    bankStates.set(String(9000 + paymentSeq), { Status: "CONFIRMED", Amount: 249000 });
    assert.equal((await status(payment.id, payment.key)).body?.status, "awaiting", "asked too early: the bank is not called");
    await new Promise((resolve) => setTimeout(resolve, 700));
    assert.equal((await status(payment.id, payment.key)).body?.status, "paid");
    assert.equal(bankCalls.filter((c) => c.method === "GetState").length, 1);
    await settle();
    assert.equal((await orders().findOne({ order_number: st }))?.isPayed, true);
  });
});
