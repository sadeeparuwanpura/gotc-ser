import { Router } from 'express';
import {
  getCalculation,
  getGarmentById,
  getGarments,
  getNextStyleNumber,
  patchGarment,
  patchGarmentFabrics,
  postApproveGarment,
  postDuplicate,
  postGarment,
  postGarmentStatus,
  removeGarment
} from '../controllers/garment.controller';
import {
  getOperations,
  patchOperation,
  patchOperationOrder,
  patchOperationThread,
  postOperation,
  removeOperation
} from '../controllers/operation.controller';
import { getOperationsTemplate, postOperationsImport } from '../controllers/operation-import.controller';
import { getPlmExport, postPlmImport } from '../controllers/plm.controller';
import { getThreadSummaryExport } from '../controllers/thread-summary.controller';
import { requireAdmin, requirePermission } from '../middleware/auth.middleware';

export const garmentRouter = Router();

// The literal path must be registered before `/:id`.
garmentRouter.get('/next-style-number', getNextStyleNumber);

garmentRouter.get('/', getGarments);
garmentRouter.post('/', requirePermission('info'), postGarment);
garmentRouter.get('/:id/calculation', getCalculation);
// CR-GOTC-06 — the style's thread summary as an Excel file.
garmentRouter.get('/:id/thread-summary/export', getThreadSummaryExport);
garmentRouter.get('/:id/operations', getOperations);
garmentRouter.post('/:id/operations', requirePermission('operations'), postOperation);
garmentRouter.get('/:id/operations/template', getOperationsTemplate);
garmentRouter.post('/:id/operations/import', requirePermission('operations'), postOperationsImport);
garmentRouter.get('/:id/operations/plm-export', getPlmExport);
garmentRouter.post('/:id/operations/import-plm', requirePermission('operations'), postPlmImport);
garmentRouter.patch('/:id/operations/order', requirePermission('operations'), patchOperationOrder);
garmentRouter.post('/:id/duplicate', requirePermission('info'), postDuplicate);
// CR-GOTC-04 R4 — fabrics and parts on an existing style: the `fabrics` permission's own job.
garmentRouter.patch('/:id/fabrics', requirePermission('fabrics'), patchGarmentFabrics);
garmentRouter.post('/:id/approve', requirePermission('approve'), postApproveGarment);
garmentRouter.post('/:id/status', requirePermission('approve'), postGarmentStatus);
garmentRouter.get('/:id', getGarmentById);
garmentRouter.patch('/:id', requirePermission('info'), patchGarment);
// CR-GOTC-02 R1 — Admin only; cascades the style's operations and every one of its orders.
garmentRouter.delete('/:id', requireAdmin, removeGarment);

export const operationRouter = Router();

operationRouter.patch('/:id/threads', requirePermission('operations'), patchOperationThread);
operationRouter.patch('/:id', requirePermission('operations'), patchOperation);
operationRouter.delete('/:id', requirePermission('operations'), removeOperation);
