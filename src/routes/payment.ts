import { Router } from "express";
import { createPayment, getPayment, getPaymentConfig, retryPayment, tbankNotice } from "../controllers/payments";

const router = Router();

router.get("/config", getPaymentConfig);
router.post("/", createPayment);
router.post("/tbank/notify", tbankNotice);
router.get("/:id", getPayment);
router.post("/:id/retry", retryPayment);

export default router;
