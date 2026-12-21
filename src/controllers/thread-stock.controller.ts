import { listQuerySchema } from '../schemas/common.schema';
import { threadStockGroupQuerySchema } from '../schemas/thread-stock.schema';
import { listThreadStock, listThreadStockGroups } from '../services/thread-stock.service';
import { asyncHandler } from '../utils/async-handler';

export const getThreadStock = asyncHandler(async (req, res) => {
  const query = listQuerySchema.parse(req.query);
  res.status(200).json(await listThreadStock(query));
});

/** CR-GOTC-05 — the same register grouped by colour, style or order. */
export const getThreadStockGroups = asyncHandler(async (req, res) => {
  const query = threadStockGroupQuerySchema.parse(req.query);
  res.status(200).json(await listThreadStockGroups(query));
});
