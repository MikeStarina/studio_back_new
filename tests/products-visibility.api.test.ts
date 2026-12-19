/**
 * HTTP tests for product visibility and size order against a running API and its own database.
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
const EMAIL = "visibility-api-test@example.com";
const PASSWORD = "visibility-api-test-password";
const SLUG = "apitest-visibility";
const CATEGORY = "64b7fe805eba8b48c3555f00";

if (!API_URL || !DBURL || /pnhd\.ru/.test(API_URL)) {
  throw new Error("Set API_URL and DBURL to a local API and its test database");
}

let cookie = "";
let productId = "";

const products = () => mongoose.connection.db!.collection("products");
const users = () => mongoose.connection.db!.collection("users");

const api = async (path: string, init: { method?: string; body?: unknown; auth?: boolean } = {}) => {
  const res = await fetch(`${API_URL}${path}`, {
    method: init.method ?? "GET",
    headers: {
      "Content-Type": "application/json",
      ...(init.auth === false ? {} : { Cookie: cookie }),
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  return { status: res.status, json: await res.json() };
};

const slugs = (list: { slug: string }[]) => list.map((p) => p.slug);
const sizeNames = (doc: { sizes: { name: string }[] }) => doc.sizes.map((s) => s.name);

before(async () => {
  await mongoose.connect(DBURL, { dbName: "studio" });
  await users().deleteMany({ email: EMAIL });
  await products().deleteMany({ slug: SLUG });
  await users().insertOne({
    email: EMAIL,
    name: "API test user",
    phone: "+70000000003",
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
});

after(async () => {
  await products().deleteMany({ slug: SLUG });
  await users().deleteMany({ email: EMAIL });
  await mongoose.disconnect();
});

describe("product visibility and size order", () => {
  test("new product is visible and its sizes are sorted", async () => {
    const { status, json } = await api("/api/products", {
      method: "POST",
      body: {
        slug: SLUG,
        name: "Тест видимости",
        description: "Тест",
        type: "tshirt",
        price: 100,
        color: "белый",
        category: [CATEGORY],
        sizes: [
          { name: "XL", qty: 1 },
          { name: "ONE SIZE", qty: 1 },
          { name: "XS", qty: 1 },
          { name: "2Xl", qty: 1 },
          { name: "M", qty: 1 },
        ],
      },
    });
    assert.equal(status, 201);
    productId = json.data._id;
    assert.equal(json.data.isVisible, true);
    assert.deepEqual(sizeNames(json.data), ["XS", "M", "XL", "2Xl", "ONE SIZE"]);
    assert.ok(slugs((await api("/api/products", { auth: false })).json.data).includes(SLUG));
  });

  test("kids and numeric sizes go by their first number", async () => {
    const { status, json } = await api(`/api/products/${productId}`, {
      method: "PATCH",
      body: {
        sizes: [
          { name: "10-12 лет 128-134 см", qty: 1 },
          { name: "3-4 года 92-98 см", qty: 1 },
          { name: "5-7 лет 104-110 см", qty: 1 },
        ],
      },
    });
    assert.equal(status, 200);
    assert.deepEqual(sizeNames(json.data), ["3-4 года 92-98 см", "5-7 лет 104-110 см", "10-12 лет 128-134 см"]);
  });

  test("hidden product leaves the public list and stays in the admin list", async () => {
    const hide = await api(`/api/products/${productId}`, { method: "PATCH", body: { isVisible: false } });
    assert.equal(hide.status, 200);
    assert.equal(hide.json.data.isVisible, false);

    const publicList = await api("/api/products", { auth: false });
    assert.ok(!slugs(publicList.json.data).includes(SLUG));
    const byQuery = await api(`/api/products?slug=${SLUG}&isVisible=false`, { auth: false });
    assert.deepEqual(byQuery.json.data, []);

    const adminList = await api("/api/products/admin");
    assert.equal(adminList.status, 200);
    assert.ok(slugs(adminList.json.data).includes(SLUG));

    const show = await api(`/api/products/${productId}`, { method: "PATCH", body: { isVisible: true } });
    assert.equal(show.json.data.isVisible, true);
    assert.ok(slugs((await api("/api/products", { auth: false })).json.data).includes(SLUG));
  });

  test("admin list is admin only", async () => {
    const res = await api("/api/products/admin", { auth: false });
    assert.ok([401, 403].includes(res.status));
  });
});
