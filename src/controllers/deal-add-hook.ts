import { Request, Response, NextFunction } from "express";
import ServerError from "../utils/server-error-class";

export const dealAddHook = (req: Request, res: Response, next: NextFunction) => {
  if (!req.body?.data?.FIELDS?.ID) {
    return next(ServerError.error400());
  }
  return res.status(200).send({ message: "ok" });
};
