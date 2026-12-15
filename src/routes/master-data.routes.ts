import { Router } from 'express';
import {
  getThreads,
  patchThread,
  postThread,
  removeThread
} from '../controllers/thread.controller';
import {
  getMachineTypes,
  patchMachineType,
  patchPositionRatio,
  postMachineType,
  removeMachineType
} from '../controllers/machine-type.controller';
import { getFabrics, patchFabric, postFabric, removeFabric } from '../controllers/fabric.controller';
import {
  getTexCounts,
  patchTexCount,
  postTexCount,
  removeTexCount
} from '../controllers/tex-count.controller';
import { requireAdmin, requireAnyPermission, requirePermission } from '../middleware/auth.middleware';

export const threadRouter = Router();

threadRouter.get('/', getThreads);
// Creation is also permitted with `operations` — the operations screen creates threads inline.
threadRouter.post('/', requireAnyPermission('master', 'operations'), postThread);
threadRouter.patch('/:id', requirePermission('master'), patchThread);
// CR-GOTC-02 R1 — every delete is Admin only, whatever the matrix grants.
threadRouter.delete('/:id', requireAdmin, removeThread);

export const machineTypeRouter = Router();

machineTypeRouter.get('/', getMachineTypes);
machineTypeRouter.post('/', requirePermission('master'), postMachineType);
machineTypeRouter.patch('/:id/positions/:positionId', requirePermission('master'), patchPositionRatio);
machineTypeRouter.patch('/:id', requirePermission('master'), patchMachineType);
machineTypeRouter.delete('/:id', requireAdmin, removeMachineType);

export const fabricRouter = Router();

fabricRouter.get('/', getFabrics);
fabricRouter.post('/', requirePermission('fabrics'), postFabric);
fabricRouter.patch('/:id', requirePermission('fabrics'), patchFabric);
fabricRouter.delete('/:id', requireAdmin, removeFabric);

/** CR-GOTC-03 R1 — the Tex counts a thread library entry points at. Master data, like threads. */
export const texCountRouter = Router();

texCountRouter.get('/', getTexCounts);
texCountRouter.post('/', requirePermission('master'), postTexCount);
texCountRouter.patch('/:id', requirePermission('master'), patchTexCount);
texCountRouter.delete('/:id', requireAdmin, removeTexCount);
