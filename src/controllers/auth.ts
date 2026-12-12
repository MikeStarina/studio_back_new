import { Request, Response, NextFunction } from "express";
import bcrypt from "bcryptjs";
import userModel from "../models/user";
import ServerError from "../utils/server-error-class";
import { sendOtpEmail } from "../utils/send-otp";
import { verifyOtp, getResendCooldown } from "../utils/otp";
import { signToken, setAuthCookie, clearAuthCookie } from "../utils/auth-token";
import { TOtpPurpose } from "../models/otp";
import { AuthRequest } from "../middlewares/auth";

const hashPassword = (password: string) => bcrypt.hash(password, 10);

const otpFailureMessage = (
  reason: "not_found" | "expired" | "too_many_attempts" | "invalid"
): string => {
  switch (reason) {
    case "not_found":
      return "Код не найден. Запросите новый.";
    case "expired":
      return "Срок действия кода истёк. Запросите новый.";
    case "too_many_attempts":
      return "Слишком много попыток. Запросите новый код.";
    default:
      return "Неверный код.";
  }
};

// Registration already reveals a taken address, so reset answers say plainly why no code comes.
const resetRefusal = (user: { isVerified: boolean } | null) => {
  if (!user) {
    return { status: 404, body: { code: "not_registered", message: "Аккаунта с такой почтой нет" } };
  }
  if (!user.isVerified) {
    return { status: 409, body: { code: "not_verified", message: "Почта не подтверждена" } };
  }
  return null;
};

export const register = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  const { email, name, phone, password } = req.body;
  const normalizedEmail = String(email).toLowerCase().trim();
  try {
    const existing = await userModel.findOne({ email: normalizedEmail });
    if (existing && existing.isVerified) {
      return next(
        ServerError.error400("Пользователь с такой почтой уже зарегистрирован")
      );
    }

    const passwordHash = await hashPassword(password);

    if (existing) {
      // Not verified yet — refresh the pending registration data.
      existing.name = name;
      existing.phone = phone;
      existing.passwordHash = passwordHash;
      await existing.save();
    } else {
      await userModel.create({
        email: normalizedEmail,
        name,
        phone,
        passwordHash,
        role: "user",
        isVerified: false,
      });
    }

    await sendOtpEmail(normalizedEmail, "register");
    return res
      .status(201)
      .send({ message: "Код подтверждения отправлен на почту", email: normalizedEmail });
  } catch (err) {
    return next(ServerError.error500());
  }
};

export const verifyOtpController = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  const { email, code } = req.body;
  const normalizedEmail = String(email).toLowerCase().trim();
  try {
    const user = await userModel.findOne({ email: normalizedEmail });
    if (!user) {
      return next(ServerError.error404("Пользователь не найден"));
    }

    const result = await verifyOtp(normalizedEmail, "register", code);
    if (!result.ok) {
      return next(ServerError.error400(otpFailureMessage(result.reason)));
    }

    user.isVerified = true;
    await user.save();

    return res.send({
      message: "Почта подтверждена. Войдите в аккаунт.",
    });
  } catch (err) {
    return next(ServerError.error500());
  }
};

export const resendOtp = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  const { email, purpose } = req.body as { email: string; purpose: TOtpPurpose };
  const normalizedEmail = String(email).toLowerCase().trim();
  try {
    const user = await userModel.findOne({ email: normalizedEmail });
    const refusal = purpose === "reset" ? resetRefusal(user) : null;
    if (refusal) {
      return res.status(refusal.status).send(refusal.body);
    }
    // Do not reveal whether the account exists.
    if (!user) {
      return res.send({ message: "Если аккаунт существует, код отправлен" });
    }

    const cooldown = await getResendCooldown(normalizedEmail, purpose);
    if (cooldown > 0) {
      return res.status(400).send({
        code: "cooldown",
        retryAfter: cooldown,
        message: `Повторная отправка возможна через ${cooldown} с`,
      });
    }

    await sendOtpEmail(normalizedEmail, purpose);
    return res.send({ message: "Код отправлен" });
  } catch (err) {
    return next(ServerError.error500());
  }
};

export const login = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  const { email, password } = req.body;
  const normalizedEmail = String(email).toLowerCase().trim();
  try {
    const user = await userModel
      .findOne({ email: normalizedEmail })
      .select("+passwordHash");
    if (!user) {
      return next(ServerError.error401("Неверная почта или пароль"));
    }

    const isMatch = await user.comparePassword(password);
    if (!isMatch) {
      return next(ServerError.error401("Неверная почта или пароль"));
    }

    if (!user.isVerified) {
      return next(
        ServerError.error401("Почта не подтверждена. Завершите регистрацию.")
      );
    }

    const token = signToken({ id: user.id, role: user.role, v: user.tokenVersion ?? 0 });
    setAuthCookie(res, token);
    return res.send({ user: user.toJSON() });
  } catch (err) {
    return next(ServerError.error500());
  }
};

export const logout = async (req: Request, res: Response) => {
  clearAuthCookie(res);
  return res.send({ message: "Вы вышли из аккаунта" });
};

export const getMe = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
) => {
  try {
    const user = await userModel.findById(req.user!.id);
    if (!user) {
      return next(ServerError.error404("Пользователь не найден"));
    }
    return res.send({ user: user.toJSON() });
  } catch (err) {
    return next(ServerError.error500());
  }
};

export const forgotPassword = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  const { email } = req.body;
  const normalizedEmail = String(email).toLowerCase().trim();
  try {
    const user = await userModel.findOne({ email: normalizedEmail });
    const refusal = resetRefusal(user);
    if (refusal) {
      return res.status(refusal.status).send(refusal.body);
    }
    // Inside the resend pause the current code stays: a new one would reset its attempt counter.
    const retryAfter = await getResendCooldown(normalizedEmail, "reset");
    if (retryAfter > 0) {
      return res.status(429).send({
        code: "cooldown",
        retryAfter,
        message: `Код уже отправлен, новый можно запросить через ${retryAfter} с`,
      });
    }

    await sendOtpEmail(normalizedEmail, "reset");
    return res.send({ message: "Код восстановления отправлен на почту" });
  } catch (err) {
    console.error("forgot-password failed:", err);
    return next(ServerError.error500());
  }
};

export const resetPassword = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  const { email, code, newPassword } = req.body;
  const normalizedEmail = String(email).toLowerCase().trim();
  try {
    const user = await userModel.findOne({ email: normalizedEmail });
    if (!user) {
      return next(ServerError.error404("Пользователь не найден"));
    }

    const result = await verifyOtp(normalizedEmail, "reset", code);
    if (!result.ok) {
      return next(ServerError.error400(otpFailureMessage(result.reason)));
    }

    user.passwordHash = await hashPassword(newPassword);
    user.tokenVersion = (user.tokenVersion ?? 0) + 1;
    await user.save();

    return res.send({
      message: "Пароль обновлён. Войдите с новым паролем.",
    });
  } catch (err) {
    return next(ServerError.error500());
  }
};

export const requestChangePassword = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
) => {
  try {
    const user = await userModel.findById(req.user!.id);
    if (!user) {
      return next(ServerError.error404("Пользователь не найден"));
    }
    await sendOtpEmail(user.email, "change");
    return res.send({ message: "Код для смены пароля отправлен на почту" });
  } catch (err) {
    return next(ServerError.error500());
  }
};

export const changePassword = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
) => {
  const { code, newPassword } = req.body;
  try {
    const user = await userModel.findById(req.user!.id);
    if (!user) {
      return next(ServerError.error404("Пользователь не найден"));
    }

    const result = await verifyOtp(user.email, "change", code);
    if (!result.ok) {
      return next(ServerError.error400(otpFailureMessage(result.reason)));
    }

    user.passwordHash = await hashPassword(newPassword);
    user.tokenVersion = (user.tokenVersion ?? 0) + 1;
    await user.save();
    // Other devices are logged out; this one gets a fresh session.
    setAuthCookie(res, signToken({ id: user.id, role: user.role, v: user.tokenVersion }));
    return res.send({ message: "Пароль успешно изменён" });
  } catch (err) {
    return next(ServerError.error500());
  }
};
