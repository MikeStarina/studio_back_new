import { Request, Response, NextFunction } from "express";
import promocode from "../models/promocodes";
import ServerError from "../utils/server-error-class";

const isMongoDuplicateKey = (err: unknown): boolean =>
  Boolean(
    err &&
      typeof err === "object" &&
      "code" in err &&
      (err as { code?: number }).code === 11000
  );

const isValidationError = (err: unknown): boolean =>
  Boolean(
    err &&
      typeof err === "object" &&
      "name" in err &&
      ["ValidationError", "CastError"].includes((err as { name: string }).name)
  );

const EDITABLE_FIELDS = [
  "name",
  "mechanic",
  "discount_ratio",
  "message",
  "isActive",
  "expiresAt",
] as const;

const pickEditable = (body: Record<string, unknown>) =>
  Object.fromEntries(
    EDITABLE_FIELDS.filter((key) => key in body).map((key) => [key, body[key]])
  );

// Stored on an order that has no working promocode; same shape as the cart's empty promocode.
export const NO_PROMOCODE = {
  name: "",
  mechanic: "discount",
  discounted_item: "all",
  discount_ratio: 1,
  qty: -1,
  message: "",
};

export const findActivePromocode = (rawName: unknown) => {
  const name = String(rawName ?? "").trim().toUpperCase();
  if (!name) return Promise.resolve(null);
  return promocode.findOne({
    name,
    isActive: { $ne: false },
    $or: [{ expiresAt: null }, { expiresAt: { $gt: new Date() } }],
  });
};

// freeShipping never changes item prices; a discount must actually lower them.
const withRatioRule = (
  body: Record<string, unknown>,
  current?: { mechanic: string; discount_ratio: number }
) => {
  if (body.mechanic === "freeShipping") return { ...body, discount_ratio: 1 };
  const mechanic = body.mechanic ?? current?.mechanic ?? "discount";
  const ratio = "discount_ratio" in body ? body.discount_ratio : current?.discount_ratio;
  if (mechanic === "discount" && !(typeof ratio === "number" && ratio < 1)) {
    throw ServerError.error400("Укажите размер скидки от 1 до 99%");
  }
  return body;
};

const assertName = (body: Record<string, unknown>, required: boolean) => {
  if (!required && !("name" in body)) return;
  if (typeof body.name !== "string" || !body.name.trim()) {
    throw ServerError.error400("Укажите код промокода");
  }
};

const toAdminError = (err: unknown) => {
  if (err instanceof ServerError) return err;
  if (isMongoDuplicateKey(err)) {
    return ServerError.error400("Промокод с таким кодом уже есть");
  }
  if (isValidationError(err)) {
    return ServerError.error400("Некорректные данные промокода");
  }
  return ServerError.error500();
};

// The cart sends what the customer typed and expects `{ promocode: [] }` when nothing matches.
export const promocodesController = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const found = await findActivePromocode(req.body?.user_promocode);
    res.status(200).send({ promocode: found ? [found] : [] });
  } catch (e) {
    next(e);
  }
};

export const getPromocodes = async (
  _req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const docs = await promocode.find({}).sort({ _id: -1 });
    return res.status(200).send({ data: docs });
  } catch (err) {
    return next(toAdminError(err));
  }
};

export const getPromocodeById = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const doc = await promocode.findById(req.params.id);
    if (!doc) return next(ServerError.error404("Промокод не найден"));
    return res.status(200).send({ data: doc });
  } catch (err) {
    return next(toAdminError(err));
  }
};

export const createPromocode = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const body = pickEditable(req.body ?? {});
    assertName(body, true);
    const doc = await promocode.create(withRatioRule(body));
    return res.status(201).send({ data: doc });
  } catch (err) {
    return next(toAdminError(err));
  }
};

export const updatePromocode = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const body = pickEditable(req.body ?? {});
    assertName(body, false);
    const current = await promocode.findById(req.params.id);
    if (!current) return next(ServerError.error404("Промокод не найден"));
    const doc = await promocode.findByIdAndUpdate(
      req.params.id,
      withRatioRule(body, current),
      { new: true, runValidators: true }
    );
    if (!doc) return next(ServerError.error404("Промокод не найден"));
    return res.status(200).send({ data: doc });
  } catch (err) {
    return next(toAdminError(err));
  }
};

export const deletePromocode = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const doc = await promocode.findByIdAndDelete(req.params.id);
    if (!doc) return next(ServerError.error404("Промокод не найден"));
    return res.status(200).send({ message: "Промокод удалён", data: doc });
  } catch (err) {
    return next(toAdminError(err));
  }
};
