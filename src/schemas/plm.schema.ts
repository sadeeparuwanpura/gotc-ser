import { z } from 'zod';
import { PLM_COLUMNS, type PlmColumnKey } from '../constants/domain';

/**
 * CR-GOTC-02 R3 — the PLM import's body shape only. As with the GOTC template import, the
 * browser reads cells and sends strings, matched to the PLM's columns by header text; the
 * server decides everything else in `plm-import.service.ts` — which rows are section
 * headings, which sew nothing, which machine and which thread each cell names.
 *
 * The row cap is on raw sheet rows (section headings and blank rows included), so it is
 * looser than the 300-operation cap the service applies once the rows are classified.
 */

const MAX_SHEET_ROWS = 600;

const cellsShape = Object.fromEntries(
  PLM_COLUMNS.map((column) => [column.key, z.string().optional()])
) as Record<PlmColumnKey, z.ZodOptional<z.ZodString>>;

const plmRowSchema = z.object({
  /** The sheet's own row number — carried through to every problem and warning. */
  row: z.coerce.number().int().min(1),
  cells: z.object(cellsShape)
});

export const importPlmBodySchema = z.object({
  mode: z.enum(['append', 'replace']),
  dryRun: z.boolean(),
  /** The PLM carries no colour: one code for every operation, unless a row has its own. */
  colourCode: z.string().optional().default(''),
  rows: z
    .array(plmRowSchema)
    .min(1, 'The sheet has no operation rows.')
    .max(MAX_SHEET_ROWS, `The sheet has more than ${MAX_SHEET_ROWS} rows. Split it into two files.`)
});

export type PlmRow = z.infer<typeof plmRowSchema>;
export type ImportPlmBody = z.infer<typeof importPlmBodySchema>;
