import { idParamSchema, listQuerySchema } from '../schemas/common.schema';
import { createTexCountBodySchema, updateTexCountBodySchema } from '../schemas/tex-count.schema';
import {
  createTexCount,
  deleteTexCount,
  listTexCounts,
  updateTexCount
} from '../services/tex-count.service';
import { asyncHandler } from '../utils/async-handler';

export const getTexCounts = asyncHandler(async (req, res) => {
  const query = listQuerySchema.parse(req.query);
  res.status(200).json(await listTexCounts(query));
});

export const postTexCount = asyncHandler(async (req, res) => {
  const body = createTexCountBodySchema.parse(req.body);
  res.status(201).json(await createTexCount(body));
});

export const patchTexCount = asyncHandler(async (req, res) => {
  const { id } = idParamSchema.parse(req.params);
  const body = updateTexCountBodySchema.parse(req.body);
  res.status(200).json(await updateTexCount(id, body));
});

export const removeTexCount = asyncHandler(async (req, res) => {
  const { id } = idParamSchema.parse(req.params);
  await deleteTexCount(id);
  res.status(204).send();
});
