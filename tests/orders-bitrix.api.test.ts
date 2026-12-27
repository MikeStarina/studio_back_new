/**
 * HTTP tests for the Bitrix24 deal of a catalog cart order (POST /api/orders). Bitrix itself is a stub in this file:
 * start the API with the same BITRIX_STUB_URL. Never point them at production: they create and delete orders.
 *
 *   BITRIX_STUB_URL=http://127.0.0.1:8190 API_URL=http://localhost:8100 DBURL=mongodb://127.0.0.1:27117 \
 *     node --require ts-node/register/transpile-only --test tests/orders-bitrix.api.test.ts
 *
 * Only this file: the stub lives here, for the other tests Bitrix must be off (no BITRIX_STUB_URL).
 */
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import mongoose from "mongoose";

const API_URL = process.env.API_URL ?? "";
const DBURL = process.env.DBURL ?? "";
const STUB_URL = process.env.BITRIX_STUB_URL ?? "";
const PREFIX = "DEALTEST";
const NUMBER = `ST-97${String(Date.now()).slice(-4)}`;

if (!API_URL || !DBURL || /pnhd\.ru/.test(API_URL)) {
  throw new Error("Set API_URL and DBURL to a local API and its test database");
}

/** How the stub answers: as Bitrix does, with a dropped connection, with a page instead of JSON, or never. */
let stubMode: "ok" | "down" | "html" | "hang" = "ok";

const calls: Array<{ method: string; fields: URLSearchParams }> = [];
const stub = createServer((req, res) => {
  let body = "";
  req.on("data", (chunk) => (body += chunk));
  req.on("end", () => {
    const method = /([a-z.]+)\.json$/.exec(new URL(req.url ?? "", STUB_URL).pathname)?.[1] ?? "";
    calls.push({ method, fields: new URLSearchParams(body) });
    if (stubMode === "down") return void req.socket.destroy();
    if (stubMode === "hang") return;
    if (stubMode === "html") return void res.end("<html>502 Bad Gateway</html>");
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ result: 501 }));
  });
});

const orders = () => mongoose.connection.db!.collection("orders");
const TEE = new mongoose.Types.ObjectId();
const cleanup = async () => {
  await mongoose.connection.db!.collection("products").deleteMany({ slug: { $regex: `^${PREFIX}` } });
  await orders().deleteMany({ owner_name: { $regex: `^${PREFIX}` } });
  await mongoose.connection.db!.collection("leads").deleteMany({ name: { $regex: `^${PREFIX}` } });
};

const post = (order: Record<string, unknown>) =>
  fetch(`${API_URL}/api/orders`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      owner_phone: "79215550101",
      owner_email: "deal-test@example.com",
      order_key: PREFIX,
      isShipping: false,
      shipping_price: 0,
      roistat: "148963",
      ...order,
    }),
  });

const create = async (order: Record<string, unknown>) => {
  const res = await post(order);
  assert.equal(res.status, 200);
  const { id } = (await res.json()) as { id: string };
  const deal = calls.find((call) => call.method === "crm.deal.add");
  assert.ok(deal, "the deal was sent to Bitrix");
  return { id, deal: (name: string) => deal.fields.get(`FIELDS[${name}]`) };
};

/** Text of the deal with the non-breaking spaces of the prices made plain. */
const plain = (value: string | null) => (value ?? "").replace(/[  ]/g, " ");

describe("Bitrix deal of a catalog order", { skip: !STUB_URL && "set BITRIX_STUB_URL for the API and the tests" }, () => {
  before(async () => {
    await new Promise<void>((resolve) => stub.listen(Number(new URL(STUB_URL).port), "127.0.0.1", resolve));
    await mongoose.connect(DBURL, { dbName: "studio" });
    await cleanup();
    await mongoose.connection.db!.collection("products").insertOne({
      _id: TEE, slug: `${PREFIX}-tee`, name: "Футболка Deza x Pinhead", type: "totebag", price: 3850, color: "бежевый", isVisible: false,
    });
  });
  beforeEach(() => {
    calls.splice(0);
    stubMode = "ok";
  });
  after(async () => {
    await cleanup();
    await mongoose.disconnect();
    stub.closeAllConnections();
    stub.close();
  });

  test("pickup order: number, item, color, sizes, total and contacts", async () => {
    const { id, deal } = await create({
      order_number: NUMBER,
      owner_name: `${PREFIX} Иван · @ivan_print`,
      owner_telegram: "@ivan_print",
      order_total_price: 7700,
      order_discounted_price: 7700,
      items: [{
        _id: String(TEE), name: "Футболка Deza x Pinhead", color: "бежевый", qtyAll: 2, item_price: 7700, printPrice: 0,
        qty: [{ name: "S", qty: 13, userQty: 1 }, { name: "M", qty: 11, userQty: 0 }, { name: "L", qty: 13, userQty: 1 }],
      }],
    });

    assert.equal(deal("TITLE"), `Новый заказ с сайта № ${NUMBER}`);
    assert.equal(deal("UF_CRM_1700558521016"), NUMBER);
    assert.equal(deal("UF_CRM_DEAL_URL_PAGE"), "2506");
    assert.equal(deal("UF_CRM_6A7B1BE7505A0"), "2256");
    assert.equal(deal("UF_CRM_1721128589"), "148963");
    assert.equal(deal("CATEGORY_ID"), "52");
    assert.equal(deal("CONTACT_ID"), "501");
    assert.equal(deal("OPPORTUNITY"), "7700");
    assert.equal(plain(deal("COMMENTS")), [
      `Заказ № ${NUMBER} из корзины сайта`,
      "",
      "<b>Изделие</b>",
      "Футболка Deza x Pinhead",
      "Цвет: бежевый",
      "Размеры: S — 1 шт, L — 1 шт",
      "Сумма: 7 700 ₽",
      "",
      "<b>Итого: 2 шт, 7 700 ₽</b>",
      "",
      "<b>Клиент</b>",
      `${PREFIX} Иван`,
      "79215550101, deal-test@example.com",
      "Telegram: @ivan_print, https://t.me/ivan_print",
      "Получение: самовывоз из студии",
      "",
      `В админке: ${id}`,
    ].join("<br>"));
  });

  test("several items with a print, a promocode and delivery; client text is escaped", async () => {
    const promocode = `${PREFIX}${String(Date.now()).slice(-5)}`;
    const promocodes = mongoose.connection.db!.collection("promocodes");
    await promocodes.insertOne({ name: promocode, mechanic: "discount", discount_ratio: 0.9, discounted_item: "all", qty: -1, message: "", isActive: true });
    try {
      const { deal } = await create({
        owner_name: `${PREFIX} <b>&Пётр`,
        order_total_price: 5000,
        order_discounted_price: 4500,
        order_promocode: { name: promocode },
        isShipping: true,
        shipping_price: 350,
        shipping_city: { city: "Казань" },
        shipping_point: { code: "KZN5", name: "KZN5, Казань, ул. Баумана", location: { address: "ул. Баумана, 1" } },
        items: [
          {
            name: "Худи", color: "чёрный", qtyAll: 1, item_price: 3800, printPrice: 800,
            qty: [{ name: "L", qty: 5, userQty: 1 }],
            prints: [{ file: "https://cdn.example.com/a.png?x=1&y=2", name: "a.png", size: "20x30", format: "A4", price: 800 }],
          },
          { name: "Шоппер", color: "белый", qtyAll: 1, item_price: 1200, printPrice: 0, qty: [{ name: "ONE SIZE", qty: 5, userQty: 1 }] },
        ],
      });

      assert.equal(deal("TITLE"), "Новый заказ с сайта");
      assert.equal(deal("UF_CRM_1700558521016"), null);
      assert.equal(deal("OPPORTUNITY"), "4850");
      const text = plain(deal("COMMENTS"));
      assert.ok(text.includes([
        "<b>Изделие 1 из 2</b>", "Худи", "Цвет: чёрный", "Размеры: L — 1 шт",
        "Принт 1: A4, 20x30, https://cdn.example.com/a.png?x=1&amp;y=2", "Сумма: 3 800 ₽, из них печать 800 ₽",
        "", "<b>Изделие 2 из 2</b>", "Шоппер",
      ].join("<br>")), text);
      assert.ok(text.includes([
        "<b>Итого: 2 шт, 4 850 ₽</b>", `Промокод ${promocode}: 4 500 ₽ вместо 5 000 ₽`, "Доставка: 350 ₽",
      ].join("<br>")), text);
      assert.ok(text.includes(`${PREFIX} &lt;b&gt;&amp;Пётр`), text);
      assert.ok(text.includes("Получение: доставка, Казань, пункт СДЭК KZN5, ул. Баумана, 1<br>"), text);
    } finally {
      await promocodes.deleteOne({ name: promocode });
    }
  });

  test("CDEK gave no price: the deal asks the manager to calculate it instead of showing a free delivery", async () => {
    const { deal } = await create({
      owner_name: `${PREFIX} Доставка`,
      order_total_price: 1200,
      order_discounted_price: 1200,
      isShipping: true,
      shipping_price: null,
      shipping_city: { city: "Кировск" },
      items: [{ name: "Шоппер", color: "белый", qtyAll: 1, item_price: 1200, printPrice: 0, qty: [{ name: "ONE SIZE", qty: 5, userQty: 1 }] }],
    });

    assert.equal(deal("OPPORTUNITY"), "1200");
    const text = plain(deal("COMMENTS"));
    assert.ok(text.includes("<b>Итого без доставки: 1 шт, 1 200 ₽</b><br>Доставка: СДЭК не посчитал, рассчитай и сообщи клиенту<br>"), text);
    assert.ok(text.includes("Получение: доставка, Кировск<br>"), text);
  });

  test("ad tags of the visit are in the deal of an order; a missing or malformed one is skipped", async () => {
    const { deal } = await create({
      owner_name: `${PREFIX} Метки`,
      order_total_price: 1200,
      order_discounted_price: 1200,
      utm: { source: "yandex", medium: "cpc", campaign: "Зима & худи", term: 5, other: "x" },
      items: [{ name: "Шоппер", color: "белый", qtyAll: 1, item_price: 1200, printPrice: 0, qty: [{ name: "ONE SIZE", qty: 5, userQty: 1 }] }],
    });

    assert.equal(deal("UTM_SOURCE"), "yandex");
    assert.equal(deal("UTM_MEDIUM"), "cpc");
    assert.equal(deal("UTM_CAMPAIGN"), "Зима & худи");
    assert.equal(deal("UTM_CONTENT"), null);
    assert.equal(deal("UTM_TERM"), null);
    assert.equal(deal("UTM_OTHER"), null);
  });

  test("a long ad tag cut in the middle of an emoji does not cost the deal", async () => {
    const { deal } = await create({
      owner_name: `${PREFIX} Эмодзи`,
      order_total_price: 1200,
      order_discounted_price: 1200,
      utm: { source: "vk", campaign: `${"a".repeat(199)}🎄 зима` },
      items: [{ name: "Шоппер", color: "белый", qtyAll: 1, item_price: 1200, printPrice: 0, qty: [{ name: "ONE SIZE", qty: 5, userQty: 1 }] }],
    });

    assert.equal(deal("UTM_SOURCE"), "vk");
    assert.equal(deal("UTM_CAMPAIGN"), "a".repeat(199));
  });

  test("ad tags of the visit are in the deal of a call request", async () => {
    const res = await fetch(`${API_URL}/api/leads`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: `${PREFIX} Метки`, phone: "+79215550101", roistat: "148963",
        utm: { source: "vk", campaign: "Зима & худи" },
      }),
    });

    assert.equal(res.status, 200);
    const deal = calls.find((call) => call.method === "crm.deal.add");
    assert.equal(deal?.fields.get("FIELDS[UTM_SOURCE]"), "vk");
    assert.equal(deal?.fields.get("FIELDS[UTM_CAMPAIGN]"), "Зима & худи");
    assert.equal(deal?.fields.get("FIELDS[UTM_MEDIUM]"), null);
  });

  test("call request: an & or # in the name does not cut off the phone", async () => {
    const name = `${PREFIX} Иван & Ко #1`;
    const res = await fetch(`${API_URL}/api/leads`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, phone: "+79215550101", roistat: "148963" }),
    });

    assert.equal(res.status, 200);
    const [contact, deal] = calls;
    assert.equal(contact.fields.get("FIELDS[NAME]"), name);
    assert.equal(contact.fields.get("FIELDS[PHONE][0][VALUE]"), "+79215550101");
    assert.equal(deal.fields.get("FIELDS[NAME]"), name);
    assert.equal(deal.fields.get("FIELDS[COMMENTS]"), "+79215550101");
    assert.equal(deal.fields.get("FIELDS[CATEGORY_ID]"), "52");
  });

  for (const [what, contacts] of [
    ["no contacts", {}],
    ["no phone", { name: `${PREFIX} Без телефона` }],
    ["no name", { phone: "+79215550101" }],
    ["blank contacts", { name: "   ", phone: "   " }],
  ] as const) {
    test(`call request with ${what} is rejected and does not reach Bitrix`, async () => {
      const res = await fetch(`${API_URL}/api/leads`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...contacts, roistat: "148963" }),
      });

      assert.equal(res.status, 400);
      assert.deepEqual(calls, []);
    });
  }

  for (const mode of ["down", "html", "hang"] as const) {
    test(`Bitrix failure (${mode}): the order is saved once and the customer gets an answer`, { timeout: 40_000 }, async () => {
      stubMode = mode;
      const owner_name = `${PREFIX} ${mode}`;
      const res = await post({
        owner_name,
        order_total_price: 1200,
        order_discounted_price: 1200,
        items: [{ name: "Шоппер", color: "белый", qtyAll: 1, item_price: 1200, printPrice: 0, qty: [{ name: "ONE SIZE", qty: 5, userQty: 1 }] }],
      });

      assert.equal(res.status, 200);
      const { id } = (await res.json()) as { id: string };
      const saved = await orders().find({ owner_name }).toArray();
      assert.deepEqual(saved.map((order) => String(order._id)), [id]);
    });
  }
});
