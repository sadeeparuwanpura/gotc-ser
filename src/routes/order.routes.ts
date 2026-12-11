import { Router } from 'express';
import {
  getOrderById,
  getOrders,
  patchRemaining,
  postApprove,
  postComplete,
  postOrder,
  postPlace,
  postReject,
  postSubmit,
  removeOrder
} from '../controllers/order.controller';
import { requireAdmin, requirePermission } from '../middleware/auth.middleware';

export const orderRouter = Router();

orderRouter.get('/', getOrders);
orderRouter.get('/:id', getOrderById);
orderRouter.post('/', requirePermission('orders'), postOrder);
orderRouter.post('/:id/submit', requirePermission('orders'), postSubmit);
orderRouter.post('/:id/approve', requirePermission('approve'), postApprove);
orderRouter.post('/:id/reject', requirePermission('approve'), postReject);
orderRouter.post('/:id/place', requirePermission('approve'), postPlace);
// CR-GOTC-02 R2 — production closed: count the cones left over, and correct that count later.
orderRouter.post('/:id/complete', requirePermission('orders'), postComplete);
orderRouter.patch('/:id/remaining', requirePermission('orders'), patchRemaining);
// CR-GOTC-02 R1 — Admin only, and at any status.
orderRouter.delete('/:id', requireAdmin, removeOrder);
