import { Router } from "express";
import fileUpload from "express-fileupload";
import {
  getProducts,
  getAdminProducts,
  getProductById,
  createProduct,
  updateProduct,
  deleteProduct,
  uploadProductPhoto,
  deleteProductPhoto,
} from "../controllers/products";
import {
  exportStockCsv,
  importStock,
} from "../controllers/products-stock-csv";
import { validatorStockImport } from "../validator/validator";
import { authMiddleware, requireRole } from "../middlewares/auth";
import { UPLOAD_OPTIONS } from "../config";

const router = Router();

const adminOnly = [authMiddleware, requireRole("admin")];

router.get("/", getProducts);
router.post("/", ...adminOnly, createProduct);
// Must stay above "/:id".
router.get("/admin", ...adminOnly, getAdminProducts);
router.get("/stock.csv", ...adminOnly, exportStockCsv);
router.post("/stock-import", ...adminOnly, validatorStockImport, importStock);
router.get("/:id", ...adminOnly, getProductById);
router.patch("/:id", ...adminOnly, updateProduct);
router.delete("/:id", ...adminOnly, deleteProduct);
// This router is mounted before the global fileUpload middleware in app.ts.
router.post("/:id/photos", ...adminOnly, fileUpload(UPLOAD_OPTIONS), uploadProductPhoto);
router.delete("/:id/photos", ...adminOnly, deleteProductPhoto);

export default router;
