import { idParamSchema } from '../schemas/common.schema';
import { importPlmBodySchema } from '../schemas/plm.schema';
import { buildPlmExport } from '../services/plm-export.service';
import { importPlmOperations } from '../services/plm-import.service';
import { asyncHandler } from '../utils/async-handler';

const XLSX_CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** CR-GOTC-02 R3 — the garment's operations in the PLM's own layout. */
export const getPlmExport = asyncHandler(async (req, res) => {
  const { id } = idParamSchema.parse(req.params);
  const { styleNumber, buffer } = await buildPlmExport(id);

  res.status(200);
  res.setHeader('Content-Type', XLSX_CONTENT_TYPE);
  res.setHeader('Content-Disposition', `attachment; filename="${styleNumber}-PLM.xlsx"`);
  res.send(buffer);
});

/** CR-GOTC-02 R3 — fills the operations from a PLM operation-breakdown export. */
export const postPlmImport = asyncHandler(async (req, res) => {
  const { id } = idParamSchema.parse(req.params);
  const body = importPlmBodySchema.parse(req.body);
  res.status(200).json(await importPlmOperations(id, body));
});
