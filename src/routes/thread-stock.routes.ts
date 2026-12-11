import { Router } from 'express';
import { getThreadStock } from '../controllers/thread-stock.controller';

/** CR-GOTC-02 R2 — read only. The register is derived from the cone orders, never written. */
export const threadStockRouter = Router();

threadStockRouter.get('/', getThreadStock);
