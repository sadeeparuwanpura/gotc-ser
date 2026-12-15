import { z } from 'zod';
import { TEX_MAX, TEX_MIN } from '../constants/domain';
import { requiredNumber } from './common.schema';

/** Tex is direct weight — grams per 1,000 m, so a higher Tex is a heavier thread. */
const TEX_MESSAGE = `Tex must be a whole number between ${TEX_MIN} and ${TEX_MAX} — grams per 1,000 m of thread.`;
const DESCRIPTION_MESSAGE = 'Description must be 120 characters or fewer.';

const texSchema = requiredNumber(TEX_MESSAGE).int(TEX_MESSAGE).min(TEX_MIN, TEX_MESSAGE).max(TEX_MAX, TEX_MESSAGE);
const descriptionSchema = z.string().trim().max(120, DESCRIPTION_MESSAGE);

export const createTexCountBodySchema = z.object({
  tex: texSchema,
  description: descriptionSchema.default('')
});

export const updateTexCountBodySchema = z
  .object({
    tex: texSchema.optional(),
    description: descriptionSchema.optional()
  })
  .refine((body) => Object.keys(body).length > 0, { message: 'Nothing to update.' });

export type CreateTexCountBody = z.infer<typeof createTexCountBodySchema>;
export type UpdateTexCountBody = z.infer<typeof updateTexCountBodySchema>;
