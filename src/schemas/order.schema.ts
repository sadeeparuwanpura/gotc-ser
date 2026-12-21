import { z } from 'zod';
import { MACHINE_SETUP_MODES, ORDER_STATUSES, ROUNDING_MODES } from '../constants/domain';
import { objectIdSchema, requiredNumber } from './common.schema';

export const createOrderBodySchema = z.object({
  garmentId: objectIdSchema,
  // Defaults come from the garment when these are absent.
  quantity: z.coerce.number().int().min(1, 'Order quantity must be a positive number of pieces.').optional(),
  wastagePercent: z.coerce
    .number()
    .min(0, 'Wastage must be between 0 and 40 per cent.')
    .max(40, 'Wastage must be between 0 and 40 per cent.')
    .optional(),
  roundingMode: z.enum(ROUNDING_MODES).optional(),
  // CR-GOTC-04 R2 — absent means SAMPLE_ROOM, the floor every order was built on before.
  setupMode: z
    .enum(MACHINE_SETUP_MODES, {
      errorMap: () => ({ message: 'Choose the sample room or the production line.' })
    })
    .optional(),
  note: z.string().trim().optional()
});

export const orderListQuerySchema = z.object({
  status: z.enum(ORDER_STATUSES).optional(),
  q: z.string().trim().optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(200).default(50)
});

export const transitionBodySchema = z
  .object({ note: z.string().trim().max(500).optional() })
  .optional()
  .default({});

export type CreateOrderBody = z.infer<typeof createOrderBodySchema>;
export type OrderListQuery = z.infer<typeof orderListQuerySchema>;
export type TransitionBody = z.infer<typeof transitionBodySchema>;

/**
 * CR-GOTC-02 R2 — the cones left on the shelf when production closes, one entry per order
 * line. A line is named by its snapshot pair (thread id + colour), the same key the sheet's
 * purchase summary groups by. Fractions are allowed: a part-used cone is counted as part.
 */
const remainingLineSchema = z.object({
  threadId: objectIdSchema,
  colour: z.string().trim().toUpperCase(),
  cones: requiredNumber('Cones left must be a number of 0 or more.').min(
    0,
    'Cones left must be a number of 0 or more.'
  )
});

export const remainingBodySchema = z.object({
  lines: z.array(remainingLineSchema).min(1, 'Enter the cones left for every thread on the order.'),
  note: z.string().trim().max(500).optional()
});

export type RemainingBody = z.infer<typeof remainingBodySchema>;

/**
 * CR-GOTC-02 R2 — one order line counted from the thread stock screen, given either as cones
 * left or as cones used (the other follows from what the line bought). Exactly one of the two.
 */
export const lineCountBodySchema = z
  .object({
    threadId: objectIdSchema,
    colour: z.string().trim().toUpperCase(),
    remainingCones: z.coerce.number().min(0, 'Cones left must be a number of 0 or more.').optional(),
    usedCones: z.coerce.number().min(0, 'Cones used must be a number of 0 or more.').optional()
  })
  .refine((body) => (body.remainingCones === undefined) !== (body.usedCones === undefined), {
    message: 'Enter either the cones used or the cones left.'
  });

export type LineCountBody = z.infer<typeof lineCountBodySchema>;
