/**
 * HTTP tests for the price of a catalog cart order (POST /api/orders): the server counts it, the browser's sums are not trusted.
 * Bitrix and CDEK are a stub in this file: start the API with the same addresses.
 * Never point them at production: they create and delete orders, products and promocodes.
 *
 *   BITRIX_STUB_URL=http://127.0.0.1:8190 CDEK_AUTH_URL=http://127.0.0.1:8190/cdek \
 *   CDEK_CALCULATE_DELIVERY=http://127.0.0.1:8190/cdek/calculate CDEK_DELIVERY_POINTS_URL=http://127.0.0.1:8190/cdek/points API_URL=http://localhost:8100 DBURL=mongodb://127.0.0.1:27117 \
 *     node --require ts-node/register/transpile-only --test tests/orders-price.api.test.ts
 */
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import mongoose from "mongoose";

const API_URL = process.env.API_URL ?? "";
const DBURL = process.env.DBURL ?? "";
const STUB_URL = process.env.BITRIX_STUB_URL ?? "";
const PREFIX = "PRICETEST";

if (!API_URL || !DBURL || /pnhd\.ru/.test(API_URL)) {
  throw new Error("Set API_URL and DBURL to a local API and its test database");
}

/** The delivery point as CDEK returns it. */
const VVO = {
  code: "VVO1", name: "На Светланской", type: "PVZ",
  location: { city_code: 288, city: "Владивосток", region: "Приморский край", region_code: 25, address: "ул. Светланская, 1" },
};

let cdekDown = false;
/** The first token request that reaches the stub is refused. The API also asks at its start, before the stub listens. */
let tokenRefusals = 1;
const deals: URLSearchParams[] = [];
const cdekRequests: Array<Record<string, unknown>> = [];
const stub = createServer((req, res) => {
  let body = "";
  req.on("data", (chunk) => (body += chunk));
  req.on("end", () => {
    const url = req.url ?? "";
    res.setHeader("Content-Type", "application/json");
    if (url.startsWith("/cdek/token") && tokenRefusals-- > 0) return void res.end(JSON.stringify({ error: "invalid_client" }));
    if (url.startsWith("/cdek/token")) return void res.end(JSON.stringify({ access_token: "stub-token" }));
    if (url.startsWith("/cdek/points")) {
      if (cdekDown) return void res.end(JSON.stringify({ errors: [{ code: "down" }] }));
      const code = new URL(url, STUB_URL).searchParams.get("code");
      return void res.end(JSON.stringify(code === VVO.code ? [VVO] : []));
    }
    if (url.startsWith("/cdek/calculate")) {
      if (cdekDown || req.headers.authorization?.trim() !== "Bearer stub-token") return void res.end(JSON.stringify({ errors: [{ code: "down" }] }));
      cdekRequests.push(JSON.parse(body));
      return void res.end(JSON.stringify({ total_sum: 386 }));
    }
    if (url.includes("crm.deal.add")) deals.push(new URLSearchParams(body));
    res.end(JSON.stringify({ result: 501 }));
  });
});

const collection = (name: string) => mongoose.connection.db!.collection(name);
const cleanup = async () => {
  await collection("orders").deleteMany({ owner_name: { $regex: `^${PREFIX}` } });
  await collection("products").deleteMany({ slug: { $regex: `^${PREFIX}` } });
  await collection("promocodes").deleteMany({ name: { $regex: `^${PREFIX}` } });
};

const tee = new mongoose.Types.ObjectId();
const hoodie = new mongoose.Types.ObjectId();
const draft = new mongoose.Types.ObjectId();
const product = (_id: mongoose.Types.ObjectId, name: string, type: string, price: number, weight: number) => ({
  _id, slug: `${PREFIX}-${type}`, name, type, price, color: "чёрный", description: "test", isVisible: false,
  shippingParams: { weight, width: 10, length: 10, depth: 10 }, sizes: [{ name: "S", qty: 5 }, { name: "M", qty: 5 }],
});

const size = (name: string, userQty: number) => ({ name, qty: 5, userQty });
const item = (_id: mongoose.Types.ObjectId, name: string, qtyAll: number, item_price: number, extra: Record<string, unknown> = {}) => ({
  _id: String(_id), name, color: "чёрный", qtyAll, item_price, printPrice: 0, qty: [size("S", qtyAll)], ...extra,
});

const post = (order: Record<string, unknown>) =>
  fetch(`${API_URL}/api/orders`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      owner_name: `${PREFIX} Иван`, owner_phone: "79215550101", owner_email: "price-test@example.com",
      order_key: PREFIX, isShipping: false, shipping_price: 0, roistat: "n/a", ...order,
    }),
  });

const create = async (order: Record<string, unknown>) => {
  const res = await post(order);
  assert.equal(res.status, 200);
  const { id } = (await res.json()) as { id: string };
  const stored = await collection("orders").findOne({ _id: new mongoose.Types.ObjectId(id) });
  assert.ok(stored);
  assert.equal(deals.length, 1);
  return {
    stored,
    sum: deals[0].get("FIELDS[OPPORTUNITY]"),
    text: (deals[0].get("FIELDS[COMMENTS]") ?? "").replace(/[\u00A0\u202F]/g, " "),
  };
};

describe("price of a catalog order", { skip: !STUB_URL && "set BITRIX_STUB_URL and CDEK addresses for the API and the tests" }, () => {
  before(async () => {
    await new Promise<void>((resolve) => stub.listen(Number(new URL(STUB_URL).port), "127.0.0.1", resolve));
    await mongoose.connect(DBURL, { dbName: "studio" });
    await cleanup();
    await collection("products").insertMany([product(tee, "Футболка тест", "totebag", 1500, 300), product(hoodie, "Худи тест", "hoodie", 4000, 900), product(draft, "Черновик тест", "draft", 0, 100)]);
    await collection("promocodes").insertMany([
      { name: `${PREFIX}ALL`, mechanic: "discount", discount_ratio: 0.9, discounted_item: "all", isActive: true },
      { name: `${PREFIX}HOODIE`, mechanic: "discount", discount_ratio: 0.5, discounted_item: "hoodie", isActive: true },
      { name: `${PREFIX}ODD`, mechanic: "discount", discount_ratio: 0.9333, discounted_item: "all", isActive: true },
      { name: `${PREFIX}FREE`, mechanic: "freeShipping", discount_ratio: 1, discounted_item: "all", isActive: true },
    ]);
  });
  beforeEach(() => {
    deals.splice(0);
    cdekRequests.splice(0);
    cdekDown = false;
  });
  after(async () => {
    await cleanup();
    await mongoose.disconnect();
    stub.closeAllConnections();
    stub.close();
  });

  test("a refused CDEK token is not remembered: the next order gets its delivery counted", async () => {
    const order = { order_total_price: 1500, order_discounted_price: 1500, isShipping: true, shipping_price: 350, shipping_city: { code: 44, city: "Москва" }, items: [item(tee, "Футболка тест", 1, 1500)] };
    assert.equal((await create(order)).stored.shipping_price, 350);
    deals.splice(0);
    assert.equal((await create(order)).stored.shipping_price, 400);
  });

  test("an honest order keeps its sums and has no warning", async () => {
    const { stored, sum, text } = await create({
      order_total_price: 7000, order_discounted_price: 7000,
      items: [item(tee, "Футболка тест", 2, 3000), item(hoodie, "Худи тест", 1, 4000)],
    });
    assert.equal(stored.total_price, 7000);
    assert.equal(stored.discounted_price, 7000);
    assert.deepEqual(stored.order_details.map((x: { item_price: number }) => x.item_price), [3000, 4000]);
    assert.equal(sum, "7000");
    assert.ok(!text.includes("Проверь"), text);
  });

  test("forged sums are replaced with the catalog price and the manager is told", async () => {
    const { stored, sum, text } = await create({
      order_total_price: 1, order_discounted_price: 1,
      items: [item(hoodie, "Худи тест", 2, 1)],
    });
    assert.equal(stored.total_price, 8000);
    assert.equal(stored.discounted_price, 8000);
    assert.equal(stored.order_details[0].item_price, 8000);
    assert.equal(sum, "8000");
    assert.ok(text.includes("на сайте клиент видел 1 ₽, сервер насчитал 8 000 ₽"), text);
  });

  test("the quantity is the sum of the sizes, the name is the one from the catalog", async () => {
    const { stored, text } = await create({
      order_total_price: 1500, order_discounted_price: 1500,
      items: [item(tee, "Худи тест", 1, 1500, { textile: "Худи тест,размер:S.", qty: [size("S", 2), size("M", 3)] })],
    });
    assert.equal(stored.order_details[0].qtyAll, 5);
    assert.equal(stored.order_details[0].name, "Футболка тест");
    assert.equal(stored.order_details[0].textile, "Футболка тест,размер:S,размер:M.");
    assert.equal(stored.discounted_price, 7500);
    assert.ok(text.includes("Футболка тест<br>"), text);
  });

  test("a negative or fractional quantity is refused and no order is made", async () => {
    for (const qty of [[size("S", 2), size("M", -1)], [size("S", 0.5)]]) {
      const res = await post({
        owner_name: `${PREFIX} Минус`, order_total_price: 1500, order_discounted_price: 1500,
        items: [item(tee, "Футболка тест", 1, 1500, { qty })],
      });
      assert.equal(res.status, 400);
    }
    assert.equal(await collection("orders").countDocuments({ owner_name: `${PREFIX} Минус` }), 0);
    assert.equal(deals.length, 0);
  });

  test("the discount is the one of the stored promocode, not of the request", async () => {
    const { stored, text } = await create({
      order_total_price: 5500, order_discounted_price: 55,
      order_promocode: { name: `${PREFIX}ALL`, discount_ratio: 0.01 },
      items: [item(tee, "Футболка тест", 1, 1500), item(hoodie, "Худи тест", 1, 4000)],
    });
    assert.equal(stored.total_price, 5500);
    assert.equal(stored.discounted_price, 4950);
    assert.ok(text.includes("4 950 ₽ вместо 5 500 ₽"), text);
  });

  test("a promocode for one product type lowers only that type", async () => {
    const { stored } = await create({
      order_total_price: 5500, order_discounted_price: 3500,
      order_promocode: { name: `${PREFIX}HOODIE` },
      items: [item(tee, "Футболка тест", 1, 1500), item(hoodie, "Худи тест", 1, 4000)],
    });
    assert.equal(stored.discounted_price, 3500);
  });

  test("the delivery is counted by CDEK again, for the weight and price from the catalog", async () => {
    const { stored, sum, text } = await create({
      order_total_price: 7000, order_discounted_price: 7000, isShipping: true, shipping_price: 1, shipping_city: { code: 44, city: "Москва" },
      items: [item(tee, "Футболка тест", 2, 3000), item(hoodie, "Худи тест", 1, 4000)],
    });
    // 386 / 0.965 = 400: the site adds the acquiring fee the same way.
    assert.equal(stored.shipping_price, 400);
    assert.equal(sum, "7400");
    assert.deepEqual(cdekRequests, [{
      tariff_code: "138", from_location: { code: "137" }, to_location: { code: "44" },
      services: [{ code: "INSURANCE", parameter: "7000" }], packages: [{ weight: 600 }, { weight: 900 }],
    }]);
    assert.ok(text.includes("на сайте клиент видел 7 001 ₽, сервер насчитал 7 400 ₽"), text);
  });

  test("the city of the delivery comes from CDEK by the delivery point, not from the request", async () => {
    const { stored, text } = await create({
      order_total_price: 1500, order_discounted_price: 1500, isShipping: true, shipping_price: 400,
      shipping_city: { code: 44, city: "Москва" }, shipping_point: { code: "VVO1", name: "Подделка", location: { address: "ул. Не та, 5" } },
      items: [item(tee, "Футболка тест", 1, 1500)],
    });
    assert.deepEqual(cdekRequests.map((x) => x.to_location), [{ code: "288" }]);
    assert.equal(stored.shipping_city.code, 288);
    assert.equal(stored.shipping_city.city, "Владивосток");
    assert.equal(stored.shipping_point.name, "На Светланской");
    assert.ok(text.includes("Владивосток") && text.includes("ул. Светланская, 1"), text);
    assert.ok(!text.includes("Москва") && !text.includes("Не та") && !text.includes("Проверь"), text);
  });

  test("a point CDEK does not know, or no point at all, keeps the order and warns the manager", async () => {
    const order = {
      order_total_price: 1500, order_discounted_price: 1500, isShipping: true, shipping_price: 400,
      shipping_city: { code: 44, city: "Москва" }, items: [item(tee, "Футболка тест", 1, 1500)],
    };
    const unknown = await create({ ...order, shipping_point: { code: "NOPE", name: "Нет такого" } });
    assert.equal(unknown.stored.shipping_price, 400);
    assert.ok(unknown.text.includes("доставку сервер не пересчитал"), unknown.text);
    deals.splice(0);
    const missing = await create(order);
    assert.equal(missing.stored.shipping_price, 400);
    assert.ok(missing.text.includes("Пункт выдачи не выбран"), missing.text);
  });

  test("the answer has the sums the server counted: the site shows them to the customer", async () => {
    const res = await post({
      order_total_price: 1, order_discounted_price: 1, isShipping: true, shipping_price: 1,
      shipping_city: { code: 288, city: "Владивосток" }, shipping_point: { code: "VVO1" }, order_promocode: { name: `${PREFIX}ODD` },
      items: [item(tee, "Футболка тест", 1, 1), item(hoodie, "Худи тест", 1, 1)],
    });
    // 1500 * 0.9333 = 1399.95 and 4000 * 0.9333 = 3733.2: together 5133.15, rounded once over the order.
    assert.deepEqual(((await res.json()) as { price: unknown }).price, {
      items: [{ full: 1500, discounted: 1400 }, { full: 4000, discounted: 3733 }], shipping: 400,
    });
    assert.equal(deals[0].get("FIELDS[OPPORTUNITY]"), "5533");
  });

  test("CDEK does not answer: the order is taken with the site's delivery price and a warning", async () => {
    cdekDown = true;
    const { stored, text } = await create({
      order_total_price: 1500, order_discounted_price: 1500, isShipping: true, shipping_price: 350, shipping_city: { code: 44, city: "Москва" },
      items: [item(tee, "Футболка тест", 1, 1500)],
    });
    assert.equal(stored.shipping_price, 350);
    assert.ok(text.includes("доставку сервер не пересчитал"), text);
  });

  test("a delivery the site could not price stays for the manager; a free one comes only from the promocode", async () => {
    const order = { order_total_price: 1500, order_discounted_price: 1500, isShipping: true, shipping_city: { code: 44, city: "Москва" }, items: [item(tee, "Футболка тест", 1, 1500)] };
    assert.equal((await create({ ...order, shipping_price: null })).stored.shipping_price, null);
    deals.splice(0);
    assert.equal((await create({ ...order, shipping_price: 0, order_promocode: { name: `${PREFIX}FREE` } })).stored.shipping_price, 0);
    deals.splice(0);
    assert.equal((await create({ ...order, shipping_price: 0 })).stored.shipping_price, 400);
  });

  test("an item that is not in the catalog, or has a print, is taken with a warning", async () => {
    const { stored, text } = await create({
      order_total_price: 3300, order_discounted_price: 3300,
      items: [
        item(new mongoose.Types.ObjectId(), "Старый товар", 1, 1000),
        item(tee, "Футболка тест", 1, 1, { printPrice: 800, prints: [{ file: "https://cdn.example.com/a.png", name: "a.png", size: "20x30", format: "A4", price: 800 }] }),
      ],
    });
    assert.deepEqual(stored.order_details.map((x: { item_price: number }) => x.item_price), [1000, 2300]);
    assert.equal(stored.discounted_price, 3300);
    assert.ok(text.includes("«Старый товар» нет в каталоге"), text);
    assert.ok(text.includes("цену печати на «Футболка тест»"), text);
  });

  test("a print in the old text form is not given away silently", async () => {
    const { text } = await create({
      order_total_price: 1500, order_discounted_price: 1500,
      items: [item(tee, "Футболка тест", 1, 1500, { front_print: "Файл: https://cdn.example.com/a.png, Превью: https://cdn.example.com/b.png; Размер: 20x30 см." })],
    });
    assert.ok(text.includes("цену печати на «Футболка тест»"), text);
  });

  test("a product without a price in the catalog is not sold for nothing silently", async () => {
    const { text } = await create({ order_total_price: 0, order_discounted_price: 0, items: [item(draft, "Черновик тест", 1, 0)] });
    assert.ok(text.includes("«Черновик тест» нет в каталоге"), text);
  });

  test("fields only the site server fills are not taken from the browser", async () => {
    const { stored } = await create({
      order_total_price: 1500, order_discounted_price: 1500,
      items: [item(tee, "Футболка тест", 1, 1500, {
        method: "dtf",
        lines: [{ color: "чёрный", qty: 5, perItem: 1500, total: 7500, sizes: [{ name: "M", qty: 5 }] }],
        sides: [{ side: "front", method: "dtf", format: "A4", wCm: 20, hCm: 30 }],
      })],
    });
    const [saved] = stored.order_details;
    assert.deepEqual([saved.method, saved.lines, saved.sides], [undefined, [], []]);
    assert.equal(saved.qtyAll, 1);
  });
});
