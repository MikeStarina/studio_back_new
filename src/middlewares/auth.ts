import { Request, Response, NextFunction } from "express";
import ServerError from "../utils/server-error-class";
import { ITokenPayload, verifyToken } from "../utils/auth-token";
import { AUTH_COOKIE_NAME } from "../config";
import User, { TUserRole } from "../models/user";

export type AuthRequest = Request & { user?: ITokenPayload };

// Role and token version are read from the database, not the token:
// a changed role applies at once, and a changed password ends older sessions.
export const authMiddleware = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
) => {
  const token = req.cookies?.[AUTH_COOKIE_NAME];
  if (!token) {
    return next(ServerError.error401("Требуется авторизация"));
  }
  try {
    const payload = verifyToken(token);
    const user = await User.findById(payload.id, { role: 1, tokenVersion: 1 }).lean();
    if (!user || (user.tokenVersion ?? 0) !== (payload.v ?? 0)) {
      return next(ServerError.error401("Недействительный или истёкший токен"));
    }
    req.user = { id: payload.id, role: user.role };
    return next();
  } catch {
    return next(ServerError.error401("Недействительный или истёкший токен"));
  }
};

export const requireRole =
  (...roles: TUserRole[]) =>
  (req: AuthRequest, res: Response, next: NextFunction) => {
    if (!req.user) {
      return next(ServerError.error401("Требуется авторизация"));
    }
    return roles.includes(req.user.role) ? next() : next(ServerError.error403());
  };
