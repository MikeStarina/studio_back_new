import { Router } from "express";
import rateLimit from "express-rate-limit";
import {
  register,
  verifyOtpController,
  resendOtp,
  login,
  logout,
  getMe,
  forgotPassword,
  resetPassword,
  requestChangePassword,
  changePassword,
} from "../controllers/auth";
import {
  validatorRegister,
  validatorLogin,
  validatorVerifyOtp,
  validatorResendOtp,
  validatorForgot,
  validatorReset,
  validatorChangePassword,
} from "../validator/validator";
import { authMiddleware } from "../middlewares/auth";

const router = Router();

// Per address and per route, to slow down password and code guessing.
const limit = (max: number) =>
  rateLimit({
    windowMs: 15 * 60 * 1000,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    message: { message: "Слишком много попыток. Попробуй через 15 минут." },
  });

router.post("/register", limit(10), validatorRegister, register);
router.post("/verify-otp", limit(20), validatorVerifyOtp, verifyOtpController);
router.post("/resend-otp", limit(10), validatorResendOtp, resendOtp);
router.post("/login", limit(30), validatorLogin, login);
router.post("/logout", logout);
router.get("/me", authMiddleware, getMe);

router.post("/forgot-password", limit(10), validatorForgot, forgotPassword);
router.post("/reset-password", limit(20), validatorReset, resetPassword);

router.post("/change-password/request", limit(10), authMiddleware, requestChangePassword);
router.post(
  "/change-password",
  limit(20),
  authMiddleware,
  validatorChangePassword,
  changePassword
);

export default router;
