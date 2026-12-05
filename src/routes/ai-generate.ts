import { Router } from 'express';
import { generateImage } from '../controllers/ai-generate';
import { authMiddleware, requireRole } from '../middlewares/auth';


const router = Router();



// Each call is billed by the image service.
router.post('/', authMiddleware, requireRole('admin'), generateImage);



export default router;