import { createHash, timingSafeEqual } from "crypto";
import { Request, Response, NextFunction } from "express";
import ServerError from "../utils/server-error-class";

const MIN_TOKEN_LENGTH = 32;

// Hashing first gives both sides the same length, so the comparison takes the same time for any input.
const digest = (value: string) => createHash("sha256").update(value).digest();

/**
 * Server-to-server access for the article generator: `Authorization: Bearer <BLOG_IMPORT_TOKEN>`.
 * Without a token of at least 32 characters the endpoint is off (503) and nothing is written.
 */
export const requireImportToken = (req: Request, _res: Response, next: NextFunction) => {
  const expected = process.env.BLOG_IMPORT_TOKEN ?? "";
  if (expected.length < MIN_TOKEN_LENGTH) {
    return next(ServerError.error503("Импорт выключен"));
  }
  const given = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1] ?? "";
  return timingSafeEqual(digest(given), digest(expected))
    ? next()
    : next(ServerError.error401("Неверный ключ"));
};
