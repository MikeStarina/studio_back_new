import { Router } from "express";
import { getPromoBar, getAdminPromoBar, updatePromoBar } from "../controllers/promo-bar";
import { authMiddleware, requireRole } from "../middlewares/auth";

const router = Router();

const adminOnly = [authMiddleware, requireRole("admin")];

router.get("/", getPromoBar);
router.get("/admin", ...adminOnly, getAdminPromoBar);
router.put("/", ...adminOnly, updatePromoBar);

export default router;
