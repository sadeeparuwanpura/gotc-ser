import { Router } from 'express';
import { getThreadSummary } from '../controllers/thread-summary.controller';

/** CR-GOTC-06 — read only: every style with the threads it uses, by body part. */
export const threadSummaryRouter = Router();

threadSummaryRouter.get('/', getThreadSummary);
