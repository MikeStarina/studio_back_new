/**
 * HTTP tests for POST /api/blog/import against a running API and its own database.
 * Never point them at production: they create and delete blog posts with the importtest- slug prefix.
 * The API must run with BLOG_IMPORT_TOKEN equal to IMPORT_TOKEN (32+ characters).
 *
 *   API_URL=http://localhost:8100 DBURL=mongodb://127.0.0.1:27117 IMPORT_TOKEN=... npm run test:api
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import bcrypt from "bcryptjs";

const API_URL = process.env.API_URL ?? "";
const DBURL = process.env.DBURL ?? "";
const TOKEN = process.env.IMPORT_TOKEN ?? "";

if (!API_URL || !DBURL || /pnhd\.ru/.test(API_URL) || TOKEN.length < 32) {
  throw new Error("Set API_URL, DBURL and IMPORT_TOKEN for a local API and its test database");
}

const posts = () => mongoose.connection.db!.collection("blogs");
const cleanup = () => posts().deleteMany({ slug: { $regex: "^importtest-" } });

const draft = (over: Record<string, unknown> = {}) => ({
  slug: "importtest-one",
  title: "Заголовок",
  subtitle: "Подзаголовок",
  html: "<p>Текст</p>",
  hashtags: ["один", "два"],
  author: "Студия",
  ...over,
});

const send = async (body: unknown, auth: string | null = `Bearer ${TOKEN}`) => {
  const res = await fetch(`${API_URL}/api/blog/import`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(auth ? { Authorization: auth } : {}) },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
};

const ADMIN_EMAIL = "blog-import-api-test@example.com";
const ADMIN_PASSWORD = "blog-import-api-test-password";
const users = () => mongoose.connection.db!.collection("users");
let cookie = "";

const patch = async (slug: string, body: unknown) => {
  const doc = await posts().findOne({ slug });
  const res = await fetch(`${API_URL}/api/blog/${doc!._id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify(body),
  });
  return res.status;
};

const today = () => {
  const d = new Date();
  return `${String(d.getDate()).padStart(2, "0")}.${String(d.getMonth() + 1).padStart(2, "0")}.${d.getFullYear()}`;
};

before(async () => {
  await mongoose.connect(DBURL, { dbName: "studio" });
  await cleanup();
  await users().deleteMany({ email: ADMIN_EMAIL });
  await users().insertOne({
    email: ADMIN_EMAIL,
    name: "API test admin",
    phone: "+70000000003",
    passwordHash: await bcrypt.hash(ADMIN_PASSWORD, 10),
    role: "admin",
    isVerified: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  const login = await fetch(`${API_URL}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }),
  });
  assert.equal(login.status, 200);
  cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
});

after(async () => {
  await cleanup();
  await users().deleteMany({ email: ADMIN_EMAIL });
  await mongoose.disconnect();
});

describe("blog import", () => {
  test("rejects a missing or wrong key", async () => {
    assert.equal((await send(draft(), null)).status, 401);
    assert.equal((await send(draft(), "Bearer wrong")).status, 401);
    assert.equal((await send(draft(), `Bearer ${TOKEN}x`)).status, 401);
    assert.equal(await posts().countDocuments({ slug: "importtest-one" }), 0);
  });

  test("creates an inactive imported draft without a cover", async () => {
    const res = await send(draft());
    assert.equal(res.status, 201);
    assert.equal(res.json.status, "created");
    assert.equal(res.json.slug, "importtest-one");
    const doc = await posts().findOne({ slug: "importtest-one" });
    assert.equal(doc!.isActive, false);
    assert.equal(doc!.source, "import");
    assert.equal(doc!.cover, "");
    assert.equal(doc!.blog.__html, "<p>Текст</p>");
    assert.deepEqual(doc!.hashtags, ["один", "два"]);
    assert.equal(String(doc!._id), res.json.id);
  });

  test("keeps the draft out of the public list", async () => {
    const res = await fetch(`${API_URL}/api/blog`);
    const { posts: list } = (await res.json()) as { posts: { slug: string }[] };
    assert.equal(list.some((p) => p.slug === "importtest-one"), false);
  });

  test("updates the same draft and keeps the cover", async () => {
    await posts().updateOne({ slug: "importtest-one" }, { $set: { cover: "https://cdn.pnhd.ru/x.jpg" } });
    const res = await send(draft({ title: "Новый", html: "<p>Новый текст</p>" }));
    assert.equal(res.status, 200);
    assert.equal(res.json.status, "updated");
    const doc = await posts().findOne({ slug: "importtest-one" });
    assert.equal(doc!.title, "Новый");
    assert.equal(doc!.blog.__html, "<p>Новый текст</p>");
    assert.equal(doc!.cover, "https://cdn.pnhd.ru/x.jpg");
    assert.equal(await posts().countDocuments({ slug: "importtest-one" }), 1);
  });

  test("refuses to touch a published post", async () => {
    await posts().updateOne({ slug: "importtest-one" }, { $set: { isActive: true } });
    const res = await send(draft({ title: "Чужой" }));
    assert.equal(res.status, 409);
    assert.equal((await posts().findOne({ slug: "importtest-one" }))!.title, "Новый");
  });

  test("refuses to touch a post made in the admin", async () => {
    await posts().insertOne({
      post_id: 999999,
      slug: "importtest-manual",
      title: "Ручной",
      cover: "c",
      isActive: false,
      blog: { __html: "<p>x</p>" },
      hashtags: [],
    });
    assert.equal((await send(draft({ slug: "importtest-manual" }))).status, 409);
  });

  test("saves a draft without a cover but does not publish it", async () => {
    assert.equal((await send(draft({ slug: "importtest-edit" }))).status, 201);
    assert.equal(await patch("importtest-edit", { title: "Правка", cover: "" }), 200);
    assert.equal(await patch("importtest-edit", { isActive: true }), 400);
    const doc = await posts().findOne({ slug: "importtest-edit" });
    assert.equal(doc!.title, "Правка");
    assert.equal(doc!.isActive, false);
  });

  test("refuses to overwrite a draft edited in the admin", async () => {
    const res = await send(draft({ slug: "importtest-edit", title: "Повтор" }));
    assert.equal(res.status, 409);
    assert.equal((await posts().findOne({ slug: "importtest-edit" }))!.title, "Правка");
  });

  test("dates an imported post by its first publication only", async () => {
    await posts().updateOne({ slug: "importtest-edit" }, { $set: { createdAt: "01.01.2020" } });
    assert.equal(await patch("importtest-edit", { isActive: true, cover: "https://cdn.pnhd.ru/x.jpg" }), 200);
    assert.equal((await posts().findOne({ slug: "importtest-edit" }))!.createdAt, today());

    await posts().updateOne({ slug: "importtest-edit" }, { $set: { createdAt: "01.01.2020", isActive: false } });
    assert.equal(await patch("importtest-edit", { isActive: true }), 200);
    assert.equal((await posts().findOne({ slug: "importtest-edit" }))!.createdAt, "01.01.2020");
  });

  test("refuses a second post with the same address", async () => {
    const create = await fetch(`${API_URL}/api/blog`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ slug: "importtest-one", title: "Дубль", cover: "c", blog: { __html: "<p>x</p>" } }),
    });
    assert.equal(create.status, 409);
    assert.equal(await patch("importtest-manual", { slug: "importtest-one" }), 409);
    assert.equal(await posts().countDocuments({ slug: "importtest-one" }), 1);
  });

  test("validates the body", async () => {
    const bad = [
      draft({ slug: "Bad Slug" }),
      draft({ slug: "ab" }),
      draft({ title: "" }),
      draft({ title: "я".repeat(201) }),
      draft({ subtitle: "я".repeat(301) }),
      draft({ html: "  " }),
      draft({ html: "я".repeat(300 * 1024) }),
      draft({ hashtags: Array(11).fill("т") }),
      draft({ hashtags: ["т".repeat(51)] }),
      draft({ hashtags: "тег" }),
      draft({ author: "я".repeat(101) }),
    ];
    for (const body of bad) {
      const res = await send(body);
      assert.equal(res.status, 400, JSON.stringify(res.json));
      assert.equal(typeof res.json.message, "string");
    }
  });
});
