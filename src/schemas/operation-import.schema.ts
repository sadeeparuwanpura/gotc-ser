import { z } from 'zod';

/**
 * R2 — the Excel import's body shape only. Every cell arrives as a string (the browser only
 * reads cells; the server decides everything) and `operation-import.service.ts` is the one
 * place that checks what they mean — machine type and thread lookups, the colour regex, the
 * 1/2 threads rule and the bobbin exception are all semantics, not shape, so none of them are
 * zod rules here.
 */

const MAX_ROWS = 300;

const positionCellSchema = z.object({
  thread: z.string().optional(),
  threads: z.string().optional(),
  colour: z.string().optional()
});

const importRowSchema = z.object({
  /** The Excel row number (the header is row 1) — carried through to every problem reported. */
  row: z.coerce.number().int().min(1),
  sequence: z.string(),
  /** CR-GOTC-06 — the Body part column. A template downloaded before it has none. */
  section: z.string().default(''),
  name: z.string(),
  machineType: z.string(),
  seamLengthCm: z.string(),
  colourCode: z.string(),
  notes: z.string(),
  positions: z
    .object({
      NEEDLE: positionCellSchema.optional(),
      UPPER_LOOPER: positionCellSchema.optional(),
      LOWER_LOOPER: positionCellSchema.optional(),
      SPREADER: positionCellSchema.optional(),
      BOBBIN: positionCellSchema.optional()
    })
    .default({})
});

export const importOperationsBodySchema = z.object({
  mode: z.enum(['append', 'replace']),
  dryRun: z.boolean(),
  rows: z
    .array(importRowSchema)
    .min(1, 'The sheet has no operation rows.')
    .max(MAX_ROWS, 'The sheet has more than 300 operations. Split it into two files.')
});

export type ImportRow = z.infer<typeof importRowSchema>;
export type ImportOperationsBody = z.infer<typeof importOperationsBodySchema>;
