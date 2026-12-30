import { z } from 'zod';
import { BODY_PART_MAX, BODY_PART_MESSAGE } from '../constants/domain';
import { objectIdSchema } from './common.schema';

const seamLengthSchema = z.coerce
  .number({ invalid_type_error: 'Seam length must be a number of centimetres.' })
  .min(0, 'Seam length must be a number of centimetres.');

const COLOUR_MESSAGE = 'Colour must be letters, numbers, spaces or hyphens, up to 20 characters.';

/** R4 — trimmed and UPPERCASE before the shape is checked, so "white" and "White" are one colour. */
const colourSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9 -]{0,20}$/, COLOUR_MESSAGE);

const MACHINES_MESSAGE = 'Machines must be a whole number between 1 and 50.';

/** R5 — how many machines run an operation, for PRODUCTION_LINE machine setup. */
const machinesSchema = z.coerce
  .number({ invalid_type_error: MACHINES_MESSAGE })
  .int(MACHINES_MESSAGE)
  .min(1, MACHINES_MESSAGE)
  .max(50, MACHINES_MESSAGE);

/** CR-GOTC-06 — the operation's body part. UPPERCASE, as the PLM writes its headings. `''` clears it. */
const sectionSchema = z.string().trim().toUpperCase().max(BODY_PART_MAX, BODY_PART_MESSAGE);

export const createOperationBodySchema = z.object({
  name: z.string().trim().optional(),
  machineTypeId: objectIdSchema.nullable().optional(),
  seamLengthCm: seamLengthSchema.optional(),
  notes: z.string().trim().optional()
});

export const updateOperationBodySchema = z
  .object({
    name: z.string().trim().optional(),
    machineTypeId: objectIdSchema.nullable().optional(),
    seamLengthCm: seamLengthSchema.optional(),
    colourCode: colourSchema.optional(),
    machines: machinesSchema.optional(),
    notes: z.string().trim().optional(),
    section: sectionSchema.optional()
  })
  .refine((body) => Object.keys(body).length > 0, { message: 'Nothing to update.' });

/**
 * One position at a time, matching the select in the expanded thread panel.
 *
 * R1/R4 — `threadId`, `threadsPerPosition` and `colour` are independent: send only the ones
 * that changed. `threadId: null` unassigns; `colour: null` or `''` clears the override back
 * to the operation's colour code. At least one of the three must be present.
 */
export const updateOperationThreadBodySchema = z
  .object({
    positionId: objectIdSchema,
    threadId: objectIdSchema.nullable().optional(),
    threadsPerPosition: z.union([z.literal(1), z.literal(2)]).optional(),
    colour: colourSchema.nullable().optional()
  })
  .refine(
    (body) =>
      body.threadId !== undefined || body.threadsPerPosition !== undefined || body.colour !== undefined,
    { message: 'Nothing to update.' }
  );

export const reorderOperationsBodySchema = z.object({
  orderedIds: z.array(objectIdSchema).min(1, 'Send the full ordered list of operation ids.')
});

export type CreateOperationBody = z.infer<typeof createOperationBodySchema>;
export type UpdateOperationBody = z.infer<typeof updateOperationBodySchema>;
export type UpdateOperationThreadBody = z.infer<typeof updateOperationThreadBodySchema>;
export type ReorderOperationsBody = z.infer<typeof reorderOperationsBodySchema>;
