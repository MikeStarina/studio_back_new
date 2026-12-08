import { Request, Response, NextFunction } from "express";
import crypto from "crypto";
import { readFile } from "fs/promises";
import { UploadedFile } from "express-fileupload";
import blog from "../models/blog";
import ServerError from "../utils/server-error-class";
import {
  getBlogCoversPrefix,
  deleteObjectByKey,
  keyFromCdnUrl,
  uploadBlogCoverObject,
} from "../utils/yandex-storage";

const ALLOWED_MIME: Record<string, string> = {
  "image/jpeg": ".jpg",
  "image/jpg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
};

const isValidationError = (err: unknown): boolean =>
  Boolean(
    err &&
      typeof err === "object" &&
      "name" in err &&
      (err as { name: string }).name === "ValidationError"
  );

const isMongoDuplicateKey = (err: unknown): boolean =>
  Boolean(
    err &&
      typeof err === "object" &&
      "code" in err &&
      (err as { code?: number }).code === 11000
  );

const safeDeleteStorageUrl = async (url?: string | null) => {
  const key = url ? keyFromCdnUrl(url) : null;
  // The address comes from a request body: only this section's own folder may be cleaned up.
  if (!key?.startsWith(`${getBlogCoversPrefix()}/`)) return;
  try {
    await deleteObjectByKey(key);
  } catch (err) {
    console.error("Failed to delete blog cover from storage:", err);
  }
};

const formatCreatedAt = (date = new Date()) => {
  const dd = String(date.getDate()).padStart(2, "0");
  const mm = String(date.getMonth() + 1).padStart(2, "0");
  const yyyy = date.getFullYear();
  return `${dd}.${mm}.${yyyy}`;
};

const normalizeHashtags = (value: unknown): string[] => {
  if (!Array.isArray(value)) return [];
  return value
    .map((t) => (typeof t === "string" ? t.trim() : ""))
    .filter(Boolean);
};

const assertBlogBody = (body: Record<string, unknown>, partial = false) => {
  if (!partial || "title" in body) {
    const title = typeof body.title === "string" ? body.title.trim() : "";
    if (!title) throw ServerError.error400("title обязателен");
  }
  if (!partial || "slug" in body) {
    const slug = typeof body.slug === "string" ? body.slug.trim() : "";
    if (!slug) throw ServerError.error400("slug обязателен");
  }
  if (!partial) {
    const cover = typeof body.cover === "string" ? body.cover.trim() : "";
    if (!cover) throw ServerError.error400("cover обязателен");
  }
  if (!partial || "blog" in body) {
    const blogField = body.blog;
    const html =
      blogField &&
      typeof blogField === "object" &&
      typeof (blogField as { __html?: unknown }).__html === "string"
        ? String((blogField as { __html: string }).__html).trim()
        : "";
    if (!html || html === "<p></p>") {
      throw ServerError.error400("Текст поста обязателен");
    }
  }
};

const nextPostId = async (): Promise<number> => {
  const last = await blog.findOne({}).sort({ post_id: -1 }).select("post_id");
  return (last?.post_id ?? 0) + 1;
};

/** Public: active posts sorted by post_id desc */
export const getBlogs = async (
  _req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const posts = await blog
      .find({ isActive: { $ne: false } })
      .sort({ post_id: -1 });
    return res.status(200).send({ posts });
  } catch {
    return next(ServerError.error500());
  }
};

/** Admin: all posts */
export const getAdminBlogs = async (
  _req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const posts = await blog.find({}).sort({ post_id: -1 });
    return res.status(200).send({ data: posts });
  } catch {
    return next(ServerError.error500());
  }
};

export const getBlogById = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const doc = await blog.findById(req.params.id);
    if (!doc) {
      return next(ServerError.error404("Пост не найден"));
    }
    return res.status(200).send({ data: doc });
  } catch {
    return next(ServerError.error500());
  }
};

export const createBlog = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const body = req.body ?? {};
    assertBlogBody(body);

    const html = String((body.blog as { __html: string }).__html);
    const doc = await blog.create({
      post_id: await nextPostId(),
      title: String(body.title).trim(),
      subtitle:
        typeof body.subtitle === "string" ? body.subtitle.trim() : "",
      slug: String(body.slug).trim(),
      createdAt:
        typeof body.createdAt === "string" && body.createdAt.trim()
          ? body.createdAt.trim()
          : formatCreatedAt(),
      cover: String(body.cover).trim(),
      likes: 0,
      hashtags: normalizeHashtags(body.hashtags),
      author: typeof body.author === "string" ? body.author.trim() : "",
      blog: { __html: html },
      isActive: body.isActive !== false && body.isActive !== "false",
    });
    return res.status(201).send({ data: doc });
  } catch (err: unknown) {
    if (err instanceof ServerError) {
      return next(err);
    }
    if (isMongoDuplicateKey(err)) {
      return next(ServerError.error409("Статья с таким адресом уже есть"));
    }
    if (isValidationError(err)) {
      return next(ServerError.error400("Некорректные данные поста"));
    }
    return next(ServerError.error500());
  }
};

export const updateBlog = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const existing = await blog.findById(req.params.id);
    if (!existing) {
      return next(ServerError.error404("Пост не найден"));
    }

    const body = { ...(req.body ?? {}) };
    delete body._id;
    delete body.__v;
    delete body.post_id;
    delete body.source;
    delete body.publishedAt;
    assertBlogBody(body, true);

    if (typeof body.title === "string") body.title = body.title.trim();
    if (typeof body.subtitle === "string") body.subtitle = body.subtitle.trim();
    if (typeof body.slug === "string") body.slug = body.slug.trim();
    if (typeof body.cover === "string") body.cover = body.cover.trim();
    if (typeof body.author === "string") body.author = body.author.trim();
    if (typeof body.createdAt === "string") {
      body.createdAt = body.createdAt.trim();
    }
    if ("hashtags" in body) {
      body.hashtags = normalizeHashtags(body.hashtags);
    }
    if ("isActive" in body) {
      body.isActive = body.isActive !== false && body.isActive !== "false";
    }
    if (
      body.blog &&
      typeof body.blog === "object" &&
      typeof (body.blog as { __html?: unknown }).__html === "string"
    ) {
      body.blog = {
        __html: String((body.blog as { __html: string }).__html),
      };
    }

    const isActive = "isActive" in body ? body.isActive : existing.isActive !== false;
    const cover = typeof body.cover === "string" ? body.cover : existing.cover;
    if (isActive && !cover) {
      throw ServerError.error400("Без обложки пост нельзя опубликовать");
    }
    body.editedAt = new Date();
    if (isActive && !existing.publishedAt) {
      body.publishedAt = new Date();
      // An imported draft may wait for its editor: the site shows the day it went live.
      if (existing.source === "import" && existing.isActive === false && !("createdAt" in body)) {
        body.createdAt = formatCreatedAt();
      }
    }

    const doc = await blog.findByIdAndUpdate(req.params.id, body, {
      new: true,
      runValidators: true,
    });
    if (!doc) {
      return next(ServerError.error404("Пост не найден"));
    }

    if (
      typeof body.cover === "string" &&
      body.cover &&
      body.cover !== existing.cover
    ) {
      await safeDeleteStorageUrl(existing.cover);
    }

    return res.status(200).send({ data: doc });
  } catch (err: unknown) {
    if (err instanceof ServerError) {
      return next(err);
    }
    if (isMongoDuplicateKey(err)) {
      return next(ServerError.error409("Статья с таким адресом уже есть"));
    }
    if (isValidationError(err)) {
      return next(ServerError.error400("Некорректные данные поста"));
    }
    return next(ServerError.error500());
  }
};

export const deleteBlog = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const doc = await blog.findByIdAndDelete(req.params.id);
    if (!doc) {
      return next(ServerError.error404("Пост не найден"));
    }
    await safeDeleteStorageUrl(doc.cover);
    return res.status(200).send({ message: "Пост удалён", data: doc });
  } catch {
    return next(ServerError.error500());
  }
};

export const uploadBlogCover = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const uploaded = req.files?.files;
    const file = (Array.isArray(uploaded) ? uploaded[0] : uploaded) as
      | UploadedFile
      | undefined;
    if (!file) {
      return next(ServerError.error400("Файл не передан"));
    }

    const ext = ALLOWED_MIME[file.mimetype];
    if (!ext) {
      return next(
        ServerError.error400(
          "Неверный формат файла. Используйте jpg, png или webp"
        )
      );
    }

    const body: Buffer =
      file.data && file.data.length > 0
        ? file.data
        : file.tempFilePath
          ? await readFile(file.tempFilePath)
          : Buffer.alloc(0);

    if (!body.length) {
      return next(ServerError.error400("Файл не передан"));
    }

    const key = `${getBlogCoversPrefix()}/${crypto.randomUUID()}${ext}`;
    const url = await uploadBlogCoverObject(key, body, file.mimetype);
    return res.status(200).send({ data: { url } });
  } catch (err) {
    console.error("Blog cover upload failed:", err);
    if (err instanceof ServerError) {
      return next(err);
    }
    return next(
      ServerError.error500("Не удалось загрузить обложку в хранилище")
    );
  }
};

const IMPORT_SLUG = /^[a-z0-9-]{3,120}$/;
const IMPORT_MAX_HTML = 300 * 1024;
const IMPORT_MAX_COVER = 1024 * 1024;

// The import key is not an admin login: the declared type must match the file's own signature.
const isJpeg = (b: Buffer) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
const COVER_SIGNATURE = new Map<string, (b: Buffer) => boolean>([
  ["image/jpeg", isJpeg],
  ["image/jpg", isJpeg],
  ["image/png", (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))],
  ["image/webp", (b) => b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP"],
]);

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");

const parseImportCover = (value: unknown) => {
  const { type, data, titled } = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const matches = typeof type === "string" ? COVER_SIGNATURE.get(type) : undefined;
  const bytes = typeof data === "string" ? Buffer.from(data, "base64") : Buffer.alloc(0);
  if (!matches || !bytes.length || bytes.length > IMPORT_MAX_COVER || !matches(bytes)) {
    throw ServerError.error400("cover: { type, data } — jpg, png или webp в base64, до 1 МБ");
  }
  return { type: type as string, ext: ALLOWED_MIME[type as string], bytes, titled: titled === true };
};

const uploadImportCover = async (cover: ReturnType<typeof parseImportCover>) => {
  try {
    return await uploadBlogCoverObject(
      // "-titled": the title is drawn on the cover, the site hides the repeated heading above it.
      // A cover uploaded in the admin gets a plain name, so the heading comes back with it.
      `${getBlogCoversPrefix()}/${crypto.randomUUID()}${cover.titled ? "-titled" : ""}${cover.ext}`,
      cover.bytes,
      cover.type
    );
  } catch (err) {
    console.error("Blog cover upload failed:", err);
    throw ServerError.error500("Не удалось загрузить обложку в хранилище");
  }
};

const parseImportBody = (body: Record<string, unknown>) => {
  const slug = text(body.slug);
  if (!IMPORT_SLUG.test(slug)) {
    throw ServerError.error400(
      "slug: от 3 до 120 символов, только строчные латинские буквы, цифры и дефис"
    );
  }
  const title = text(body.title);
  if (!title || title.length > 200) {
    throw ServerError.error400("title: от 1 до 200 символов");
  }
  if (body.subtitle !== undefined && typeof body.subtitle !== "string") {
    throw ServerError.error400("subtitle должен быть строкой");
  }
  const subtitle = text(body.subtitle);
  if (subtitle.length > 300) {
    throw ServerError.error400("subtitle: не больше 300 символов");
  }
  const html = typeof body.html === "string" ? body.html : "";
  if (!html.trim() || html.trim() === "<p></p>") {
    throw ServerError.error400("html: текст статьи обязателен");
  }
  if (Buffer.byteLength(html) > IMPORT_MAX_HTML) {
    throw ServerError.error400("html: не больше 300 КБ");
  }
  const rawTags = body.hashtags ?? [];
  if (
    !Array.isArray(rawTags) ||
    rawTags.length > 10 ||
    rawTags.some((t) => typeof t !== "string" || t.length > 50)
  ) {
    throw ServerError.error400("hashtags: до 10 строк, каждая до 50 символов");
  }
  if (body.author !== undefined && typeof body.author !== "string") {
    throw ServerError.error400("author должен быть строкой");
  }
  const author = text(body.author);
  if (author.length > 100) {
    throw ServerError.error400("author: не больше 100 символов");
  }
  return {
    slug,
    title,
    subtitle,
    html,
    hashtags: normalizeHashtags(rawTags),
    author,
    cover: body.cover === undefined ? undefined : parseImportCover(body.cover),
  };
};

/** Draft from an external generator; auth is the BLOG_IMPORT_TOKEN check in the route. */
export const importBlog = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const { slug, html, cover, ...fields } = parseImportBody(req.body ?? {});

    const existing = await blog.findOne({ slug });
    const untouched =
      existing?.source === "import" &&
      existing.isActive === false &&
      !existing.editedAt &&
      !existing.publishedAt;
    if (existing && !untouched) {
      return next(ServerError.error409("Статья с таким адресом уже есть"));
    }
    const coverUrl = cover ? await uploadImportCover(cover) : undefined;

    try {
      if (existing) {
        const oldCover = existing.cover;
        Object.assign(existing, fields, { blog: { __html: html } });
        if (coverUrl) existing.cover = coverUrl;
        await existing.save();
        if (coverUrl) await safeDeleteStorageUrl(oldCover);
        return res
          .status(200)
          .send({ id: existing.id, slug, status: "updated" });
      }

      const doc = await blog.create({
        post_id: await nextPostId(),
        slug,
        ...fields,
        createdAt: formatCreatedAt(),
        cover: coverUrl ?? "",
        likes: 0,
        blog: { __html: html },
        isActive: false,
        source: "import",
      });
      return res.status(201).send({ id: doc.id, slug, status: "created" });
    } catch (err) {
      // The post was not written, so nothing points at the file that was just uploaded.
      await safeDeleteStorageUrl(coverUrl);
      throw err;
    }
  } catch (err: unknown) {
    if (err instanceof ServerError) {
      return next(err);
    }
    if (isMongoDuplicateKey(err)) {
      return next(ServerError.error409("Статья с таким адресом уже есть"));
    }
    if (isValidationError(err)) {
      return next(ServerError.error400("Некорректные данные статьи"));
    }
    return next(ServerError.error500());
  }
};
