import { idParamSchema, listQuerySchema } from '../schemas/common.schema';
import { buildThreadSummaryExport } from '../services/thread-summary-export.service';
import { listThreadSummaries } from '../services/thread-summary.service';
import { asyncHandler } from '../utils/async-handler';

const XLSX_CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** CR-GOTC-06 R1 — every style's threads, by body part. */
export const getThreadSummary = asyncHandler(async (req, res) => {
  const query = listQuerySchema.parse(req.query);
  res.status(200).json(await listThreadSummaries(query));
});

/** CR-GOTC-06 R4 — one style's thread summary as an Excel sheet. */
export const getThreadSummaryExport = asyncHandler(async (req, res) => {
  const { id } = idParamSchema.parse(req.params);
  const { styleNumber, buffer } = await buildThreadSummaryExport(id);

  res.status(200);
  res.setHeader('Content-Type', XLSX_CONTENT_TYPE);
  res.setHeader('Content-Disposition', `attachment; filename="${styleNumber}-thread-summary.xlsx"`);
  res.send(buffer);
});
