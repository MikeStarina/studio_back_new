import { Router } from "express";
import {
  getBlogs,
  getAdminBlogs,
  getBlogById,
  createBlog,
  updateBlog,
  deleteBlog,
  uploadBlogCover,
  importBlog,
} from "../controllers/blogs";
import { authMiddleware, requireRole } from "../middlewares/auth";
import { requireImportToken } from "../middlewares/import-token";

const router = Router();

const adminOnly = [authMiddleware, requireRole("admin")];

router.get("/", getBlogs);
router.get("/admin", ...adminOnly, getAdminBlogs);
router.post("/import", requireImportToken, importBlog);
router.post("/upload-cover", ...adminOnly, uploadBlogCover);
router.post("/", ...adminOnly, createBlog);
router.get("/:id", ...adminOnly, getBlogById);
router.patch("/:id", ...adminOnly, updateBlog);
router.delete("/:id", ...adminOnly, deleteBlog);

export default router;
