import { Schema, model, type HydratedDocument } from 'mongoose';
import { TEX_MAX, TEX_MIN } from '../constants/domain';

/**
 * CR-GOTC-03 R1 — the factory's list of Tex sizes, which a thread library entry points at.
 * Tex is direct weight (grams per 1,000 m): a higher Tex is a heavier thread.
 */
export interface TexCountAttrs {
  tex: number;
  description: string;
  createdAt: Date;
  updatedAt: Date;
}

export type TexCountDocument = HydratedDocument<TexCountAttrs>;

const TEX_MESSAGE = `Tex must be a whole number between ${TEX_MIN} and ${TEX_MAX} — grams per 1,000 m of thread.`;

const TexCountSchema = new Schema<TexCountAttrs>(
  {
    tex: {
      type: Number,
      required: true,
      min: [TEX_MIN, TEX_MESSAGE],
      max: [TEX_MAX, TEX_MESSAGE],
      validate: { validator: Number.isInteger, message: TEX_MESSAGE }
    },
    description: { type: String, trim: true, default: '' }
  },
  { timestamps: true }
);

/** One entry per Tex size. Declared here rather than as `unique: true` so there is one index. */
TexCountSchema.index({ tex: 1 }, { unique: true });

export const TexCountModel = model<TexCountAttrs>('TexCount', TexCountSchema);
