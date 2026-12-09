import { idParamSchema } from '../schemas/common.schema';
import { importOperationsBodySchema } from '../schemas/operation-import.schema';
import { buildOperationsTemplate } from '../services/operation-template.service';
import { importOperations } from '../services/operation-import.service';
import { asyncHandler } from '../utils/async-handler';

const TEMPLATE_CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export const getOperationsTemplate = asyncHandler(async (req, res) => {
  const { id } = idParamSchema.parse(req.params);
  const { styleNumber, buffer } = await buildOperationsTemplate(id);

  res.status(200);
  res.setHeader('Content-Type', TEMPLATE_CONTENT_TYPE);
  res.setHeader('Content-Disposition', `attachment; filename="${styleNumber}-operations.xlsx"`);
  res.send(buffer);
});

export const postOperationsImport = asyncHandler(async (req, res) => {
  const { id } = idParamSchema.parse(req.params);
  const body = importOperationsBodySchema.parse(req.body);
  res.status(200).json(await importOperations(id, body));
});
