import { Request, Response, NextFunction } from "express";
import ServerError from "../utils/server-error-class";
import { ITokenPayload, verifyToken } from "../utils/auth-token";
import { AUTH_COOKIE_NAME } from "../config";
import User, { TUserRole } from "../models/user";

export type AuthRequest = Request & { user?: ITokenPayload };

export const authMiddleware = (
  req: AuthRequest,
  res: Response,
  next: NextFunction
) => {
  try {
    const token = req.cookies?.[AUTH_COOKIE_NAME];
    if (!token) {
      return next(ServerError.error401("Требуется авторизация"));
    }
    req.user = verifyToken(token);
    return next();
  } catch {
    return next(ServerError.error401("Недействительный или истёкший токен"));
  }
};

// The role is read from the database, not the token: a role changed after login applies at once.
export const requireRole =
  (...roles: TUserRole[]) =>
  (req: AuthRequest, res: Response, next: NextFunction) => {
    if (!req.user) {
      return next(ServerError.error401("Требуется авторизация"));
    }
    User.findById(req.user.id, { role: 1 })
      .lean()
      .then((user) => {
        if (!user) return next(ServerError.error401("Требуется авторизация"));
        if (!roles.includes(user.role)) return next(ServerError.error403());
        req.user = { id: req.user!.id, role: user.role };
        return next();
      })
      .catch(next);
  };
