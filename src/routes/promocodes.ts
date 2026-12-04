import { Router } from "express";
import {
  promocodesController,
  getPromocodes,
  getPromocodeById,
  createPromocode,
  updatePromocode,
  deletePromocode,
} from "../controllers/promocodes";
import { authMiddleware, requireRole } from "../middlewares/auth";

const router = Router();

const adminOnly = [authMiddleware, requireRole("admin")];

// Public: the cart checks a code typed by the customer.
router.post("/", promocodesController);

router.get("/admin", ...adminOnly, getPromocodes);
router.post("/admin", ...adminOnly, createPromocode);
router.get("/admin/:id", ...adminOnly, getPromocodeById);
router.patch("/admin/:id", ...adminOnly, updatePromocode);
router.delete("/admin/:id", ...adminOnly, deletePromocode);

export default router;
