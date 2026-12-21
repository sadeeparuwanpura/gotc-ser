import { z } from 'zod';
import { THREAD_STOCK_GROUPINGS } from '../constants/domain';
import { listQuerySchema } from './common.schema';

const GROUPING_INVALID = 'Group the thread stock by colour, style or order.';

/** CR-GOTC-05 — `GET /thread-stock/groups`: the list query, plus which way to group. */
export const threadStockGroupQuerySchema = listQuerySchema.extend({
  by: z.enum(THREAD_STOCK_GROUPINGS, {
    errorMap: () => ({ message: GROUPING_INVALID })
  })
});

export type ThreadStockGroupQuery = z.infer<typeof threadStockGroupQuerySchema>;
