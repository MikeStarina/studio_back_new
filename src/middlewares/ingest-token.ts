import { createHash, timingSafeEqual } from "crypto";
import { Request, Response, NextFunction } from "express";
import ServerError from "../utils/server-error-class";

// Hashing first gives both sides the same length, so the comparison takes the same time for any input.
const digest = (value: string) => createHash("sha256").update(value).digest();

/**
 * Server-to-server access for the site: `Authorization: Bearer <ORDERS_INGEST_TOKEN>`.
 * Without the token in the environment the endpoint is off (503) and nothing is written.
 */
export const requireIngestToken = (req: Request, _res: Response, next: NextFunction) => {
  const expected = process.env.ORDERS_INGEST_TOKEN;
  if (!expected) {
    return next(new ServerError(503, "Приём заявок с сайта не настроен"));
  }
  const given = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1] ?? "";
  return timingSafeEqual(digest(given), digest(expected))
    ? next()
    : next(ServerError.error401("Недействительный токен"));
};
