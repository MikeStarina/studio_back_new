import { Request, Response, NextFunction } from "express";
import promoBar, { IPromoBar } from "../models/promo-bar";
import ServerError from "../utils/server-error-class";

type PromoBarFields = Omit<IPromoBar, "startsAt" | "endsAt"> & {
  startsAt: string | null;
  endsAt: string | null;
};

const SLUG = /^[a-z0-9-]{1,60}$/;
// Only a path on this site or an https address: no "//host", "javascript:" or "http:".
const LINK = /^(\/(?!\/)|https:\/\/)/;

const EMPTY: PromoBarFields = {
  enabled: false,
  kind: "collab",
  collabSlug: "",
  badge: "",
  textLong: "",
  textShort: "",
  link: "",
  showHomeCard: false,
  startsAt: null,
  endsAt: null,
};

const toFields = (doc: IPromoBar | null): PromoBarFields =>
  doc
    ? {
        enabled: doc.enabled,
        kind: doc.kind,
        collabSlug: doc.collabSlug,
        badge: doc.badge,
        textLong: doc.textLong,
        textShort: doc.textShort,
        link: doc.link,
        showHomeCard: doc.showHomeCard,
        startsAt: doc.startsAt?.toISOString() ?? null,
        endsAt: doc.endsAt?.toISOString() ?? null,
      }
    : EMPTY;

const readBool = (body: Record<string, unknown>, key: string, label: string) => {
  if (typeof body[key] !== "boolean") {
    throw ServerError.error400(`${label}: нужно значение да или нет`);
  }
  return body[key] as boolean;
};

const readString = (body: Record<string, unknown>, key: string, label: string, max: number) => {
  const value = body[key];
  if (typeof value !== "string") {
    throw ServerError.error400(`${label}: нужна строка`);
  }
  const trimmed = value.trim();
  if (trimmed.length > max) {
    throw ServerError.error400(`${label}: не больше ${max} символов`);
  }
  return trimmed;
};

const readDate = (body: Record<string, unknown>, key: string, label: string) => {
  const value = body[key];
  if (value === null) return null;
  const date = typeof value === "string" ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) {
    throw ServerError.error400(`${label}: нужна дата в формате ISO или null`);
  }
  return date;
};

const parseBody = (body: Record<string, unknown>): IPromoBar => {
  const kind = body.kind;
  if (kind !== "collab" && kind !== "text") {
    throw ServerError.error400("Тип полосы: collab или text");
  }
  const enabled = readBool(body, "enabled", "Включение");
  const showHomeCard = readBool(body, "showHomeCard", "Карточка на главной");
  const collabSlug = readString(body, "collabSlug", "Адрес коллаба", 60);
  const badge = readString(body, "badge", "Метка", 20);
  const textLong = readString(body, "textLong", "Длинный текст", 80);
  const textShort = readString(body, "textShort", "Короткий текст", 30);
  const link = readString(body, "link", "Ссылка", 300);
  const startsAt = readDate(body, "startsAt", "Начало");
  const endsAt = readDate(body, "endsAt", "Конец");

  if (kind === "collab" && !SLUG.test(collabSlug)) {
    throw ServerError.error400("Адрес коллаба: латиница, цифры и дефис, до 60 символов");
  }
  if (kind === "text" && !(badge && textLong && textShort && link)) {
    throw ServerError.error400("Для текстовой полосы нужны метка, оба текста и ссылка");
  }
  if (link && !LINK.test(link)) {
    throw ServerError.error400("Ссылка должна начинаться с «/» или «https://»");
  }
  if (startsAt && endsAt && endsAt <= startsAt) {
    throw ServerError.error400("Конец должен быть позже начала");
  }

  return { enabled, kind, collabSlug, badge, textLong, textShort, link, showHomeCard, startsAt, endsAt };
};

/** Public: the bar to show right now, or null */
export const getPromoBar = async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const doc = await promoBar.findOne().lean();
    const now = new Date();
    const visible =
      doc && doc.enabled && (!doc.startsAt || doc.startsAt <= now) && (!doc.endsAt || now < doc.endsAt);
    if (!visible) {
      return res.status(200).send({ data: null });
    }
    const { enabled: _enabled, ...data } = toFields(doc);
    return res.status(200).send({ data });
  } catch {
    return next(ServerError.error500());
  }
};

/** Admin: the saved setting, or defaults */
export const getAdminPromoBar = async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const doc = await promoBar.findOne().lean();
    return res.status(200).send({ data: toFields(doc) });
  } catch {
    return next(ServerError.error500());
  }
};

export const updatePromoBar = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const fields = parseBody(req.body ?? {});
    const doc = await promoBar.findOneAndUpdate({}, fields, { upsert: true, new: true, lean: true });
    return res.status(200).send({ data: toFields(doc) });
  } catch (err: unknown) {
    return next(err instanceof ServerError ? err : ServerError.error500());
  }
};
