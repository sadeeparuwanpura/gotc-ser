import { Router } from 'express';
import { getThreadStock, getThreadStockGroups } from '../controllers/thread-stock.controller';

/** CR-GOTC-02 R2 — read only. The register is derived from the cone orders, never written. */
export const threadStockRouter = Router();

threadStockRouter.get('/', getThreadStock);
// CR-GOTC-05 — the same order lines by colour, by style or by order (`?by=`).
threadStockRouter.get('/groups', getThreadStockGroups);
