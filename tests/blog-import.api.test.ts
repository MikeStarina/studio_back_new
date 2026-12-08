/**
 * HTTP tests for POST /api/blog/import against a running API and its own database.
 * Never point them at production: they create and delete blog posts with the importtest- slug prefix.
 * The API must run with BLOG_IMPORT_TOKEN equal to IMPORT_TOKEN (32+ characters).
 * Covers go to a stub storage this file starts on S3_STUB_PORT (9555), so the API must run with
 * YANDEX_S3_ENDPOINT=http://127.0.0.1:9555 YANDEX_S3_FORCE_PATH_STYLE=true YANDEX_S3_BUCKET=covers
 * YANDEX_S3_ACCESS_KEY_ID=test YANDEX_S3_SECRET_ACCESS_KEY=test CDN_PUBLIC_URL=http://cdn.test
 *
 *   API_URL=http://localhost:8100 DBURL=mongodb://127.0.0.1:27117 IMPORT_TOKEN=... npm run test:api
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import bcrypt from "bcryptjs";
import http from "node:http";

const API_URL = process.env.API_URL ?? "";
const DBURL = process.env.DBURL ?? "";
const TOKEN = process.env.IMPORT_TOKEN ?? "";

if (!API_URL || !DBURL || /pnhd\.ru/.test(API_URL) || TOKEN.length < 32) {
  throw new Error("Set API_URL, DBURL and IMPORT_TOKEN for a local API and its test database");
}

type StoredObject = { method: string; path: string; type: string; body: Buffer };
const stored: StoredObject[] = [];
let storageDown = false;
// Answers like an S3 storage in path style: 127.0.0.1:<port>/covers/<key>.
const storage = http.createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on("data", (c: Buffer) => chunks.push(c));
  req.on("end", () => {
    if (storageDown) {
      res.writeHead(403);
      return res.end();
    }
    stored.push({
      method: req.method ?? "",
      path: (req.url ?? "").split("?")[0].replace(/^\/covers/, ""),
      type: String(req.headers["content-type"] ?? ""),
      body: Buffer.concat(chunks),
    });
    res.writeHead(req.method === "DELETE" ? 204 : 200, { ETag: '"stub"' });
    res.end();
  });
});

const webp = (size = 64) =>
  Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBPVP8 "), Buffer.alloc(size, 7)]);
const jpeg = () => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 7)]);
const cover = (bytes: Buffer, type = "image/webp") => ({ type, data: bytes.toString("base64") });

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
  await new Promise<void>((resolve) => storage.listen(Number(process.env.S3_STUB_PORT ?? 9555), "127.0.0.1", resolve));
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
  storage.close();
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

describe("blog import with a cover", () => {
  test("uploads the cover and puts its address into the draft", async () => {
    const bytes = webp();
    const res = await send(draft({ slug: "importtest-cover", cover: cover(bytes) }));
    assert.equal(res.status, 201);
    const doc = await posts().findOne({ slug: "importtest-cover" });
    assert.match(doc!.cover, /^http:\/\/cdn\.test\/blog-covers\/[0-9a-f-]{36}\.webp$/);
    const put = stored.find((o) => o.method === "PUT" && doc!.cover.endsWith(o.path));
    assert.ok(put, "the cover reached the storage");
    assert.equal(put!.type, "image/webp");
    assert.deepEqual(put!.body, bytes);
    assert.equal(doc!.isActive, false);
  });

  test("marks a cover with the title on it so the site can hide the repeated heading", async () => {
    const res = await send(draft({ slug: "importtest-titled", cover: { ...cover(webp()), titled: true } }));
    assert.equal(res.status, 201);
    const doc = await posts().findOne({ slug: "importtest-titled" });
    assert.match(doc!.cover, /^http:\/\/cdn\.test\/blog-covers\/[0-9a-f-]{36}-titled\.webp$/);
  });

  test("replaces the cover of an untouched draft and removes the old file", async () => {
    const old = (await posts().findOne({ slug: "importtest-cover" }))!.cover;
    const res = await send(draft({ slug: "importtest-cover", cover: cover(webp(80)) }));
    assert.equal(res.status, 200);
    const doc = await posts().findOne({ slug: "importtest-cover" });
    assert.notEqual(doc!.cover, old);
    assert.ok(stored.some((o) => o.method === "DELETE" && old.endsWith(o.path)), "the old cover was deleted");
  });

  test("refuses a cover that is not a picture or is too large", async () => {
    const before = stored.length;
    const bad = [
      cover(Buffer.from("<script>alert(1)</script>")),
      cover(Buffer.from("<svg></svg>"), "image/svg+xml"),
      cover(webp(), "image/png"),
      cover(webp(), "toString"),
      cover(webp(), "constructor"),
      cover(webp(), "valueOf"),
      cover(webp(), "__proto__"),
      cover(webp(2 * 1024 * 1024)),
      { type: "image/webp" },
      "картинка",
    ];
    for (const c of bad) {
      const res = await send(draft({ slug: "importtest-badcover", cover: c }));
      assert.equal(res.status, 400, JSON.stringify(res.json));
    }
    assert.equal(await posts().countDocuments({ slug: "importtest-badcover" }), 0);
    assert.equal(stored.length, before);
  });

  test("does not upload a cover for a post it may not change", async () => {
    await posts().updateOne({ slug: "importtest-cover" }, { $set: { isActive: true } });
    const before = stored.length;
    assert.equal((await send(draft({ slug: "importtest-cover", cover: cover(webp()) }))).status, 409);
    assert.equal(stored.length, before);
  });

  test("takes a jpeg declared as image/jpg", async () => {
    const res = await send(draft({ slug: "importtest-jpg", cover: cover(jpeg(), "image/jpg") }));
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.match((await posts().findOne({ slug: "importtest-jpg" }))!.cover, /\.jpg$/);
  });

  test("leaves no stray file when two imports of one new post collide", async () => {
    const start = stored.length;
    const both = await Promise.all([
      send(draft({ slug: "importtest-race", cover: cover(webp(70)) })),
      send(draft({ slug: "importtest-race", cover: cover(webp(90)) })),
    ]);
    assert.ok(both.some((r) => r.status === 201), JSON.stringify(both));
    const doc = await posts().findOne({ slug: "importtest-race" });
    const mine = stored.slice(start);
    const deleted = mine.filter((o) => o.method === "DELETE").map((o) => o.path);
    const left = mine.filter((o) => o.method === "PUT" && !deleted.includes(o.path)).map((o) => o.path);
    assert.equal(left.length, 1, JSON.stringify(mine.map((o) => [o.method, o.path])));
    assert.ok(doc!.cover.endsWith(left[0]));
  });

  test("names the storage when the cover cannot be uploaded and saves nothing", async () => {
    storageDown = true;
    try {
      const res = await send(draft({ slug: "importtest-nostorage", cover: cover(webp()) }));
      assert.equal(res.status, 500);
      assert.equal(res.json.message, "Не удалось загрузить обложку в хранилище");
      assert.equal(await posts().countDocuments({ slug: "importtest-nostorage" }), 0);
    } finally {
      storageDown = false;
    }
  });
});
