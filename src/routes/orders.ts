import { Router } from 'express';
import { createOrder } from '../controllers/orders';
import {
  getOrders,
  getOrderById,
  getOrdersSummary,
  updateOrderFlag,
  forgetCustomer,
} from '../controllers/orders-admin';
import { importLedger, ingestSiteOrder } from '../controllers/orders-site';
import { requireIngestToken } from '../middlewares/ingest-token';
import { authMiddleware, requireRole } from '../middlewares/auth';


const router = Router();

const adminOnly = [authMiddleware, requireRole('admin')];

router.post('/', createOrder);
// Print orders from the site server: token access, no session.
router.post('/site', requireIngestToken, ingestSiteOrder);
// Orders the site took before it began sending copies here: short records from its ledger.
router.post('/site/ledger', requireIngestToken, importLedger);
router.patch('/:id');

router.get('/admin', ...adminOnly, getOrders);
// Before /admin/:id, or "summary" would be read as an order number.
router.get('/admin/summary', ...adminOnly, getOrdersSummary);
router.get('/admin/:id', ...adminOnly, getOrderById);
router.patch('/admin/:id', ...adminOnly, updateOrderFlag);
router.post('/admin/:id/forget', ...adminOnly, forgetCustomer);


export default router;
