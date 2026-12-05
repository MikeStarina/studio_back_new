import { Router } from 'express';
import { createOrder } from '../controllers/orders';
import {
  getOrders,
  getOrderById,
  getOrdersSummary,
  updateOrderFlag,
} from '../controllers/orders-admin';
import { authMiddleware, requireRole } from '../middlewares/auth';


const router = Router();

const adminOnly = [authMiddleware, requireRole('admin')];

router.post('/', createOrder);
router.patch('/:id');

router.get('/admin', ...adminOnly, getOrders);
// Before /admin/:id, or "summary" would be read as an order number.
router.get('/admin/summary', ...adminOnly, getOrdersSummary);
router.get('/admin/:id', ...adminOnly, getOrderById);
router.patch('/admin/:id', ...adminOnly, updateOrderFlag);


export default router;
