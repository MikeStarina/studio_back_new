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

// freeShipping never changes item prices.
const withRatioRule = (body: Record<string, unknown>) =>
  body.mechanic === "freeShipping" ? { ...body, discount_ratio: 1 } : body;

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
  const name = String(req.body?.user_promocode ?? "").trim().toUpperCase();

  try {
    const found = name
      ? await promocode.find({
          name,
          isActive: { $ne: false },
          $or: [
            { expiresAt: null },
            { expiresAt: { $gt: new Date() } },
          ],
        })
      : [];
    res.status(200).send({ promocode: found });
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
    const doc = await promocode.findByIdAndUpdate(
      req.params.id,
      withRatioRule(body),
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
