import { listQuerySchema } from '../schemas/common.schema';
import { listThreadStock } from '../services/thread-stock.service';
import { asyncHandler } from '../utils/async-handler';

export const getThreadStock = asyncHandler(async (req, res) => {
  const query = listQuerySchema.parse(req.query);
  res.status(200).json(await listThreadStock(query));
});
