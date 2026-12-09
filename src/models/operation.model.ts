import { Schema, Types, model, type HydratedDocument } from 'mongoose';

export interface OperationAttrs {
  garment: Types.ObjectId;
  sequence: number;
  name: string;
  machineType: Types.ObjectId | null;
  seamLengthCm: number;
  /** Keyed by the machine type's embedded position `_id`. Cleared when the machine changes. */
  threads: Map<string, Types.ObjectId>;
  /** R4 — one colour per operation, trimmed + UPPERCASE. `''` = not entered. */
  colourCode: string;
  /** R4 — per-position colour override, keyed by position id. Cleared when the machine changes. */
  colourOverrides: Map<string, string>;
  /** R1 — per-position thread count, keyed by position id. Only `2` is ever stored; absent
   *  means 1. Cleared when the machine changes. */
  threadsPerPosition: Map<string, number>;
  /** R5 — how many machines run this operation, for PRODUCTION_LINE machine setup. */
  machines: number;
  notes: string;
  createdAt: Date;
  updatedAt: Date;
}

export type OperationDocument = HydratedDocument<OperationAttrs>;

const OperationSchema = new Schema<OperationAttrs>(
  {
    garment: { type: Schema.Types.ObjectId, ref: 'Garment', required: true, index: true },
    sequence: { type: Number, required: true, min: 1 },
    name: { type: String, trim: true, default: '' },
    machineType: { type: Schema.Types.ObjectId, ref: 'MachineType', default: null },
    seamLengthCm: { type: Number, default: 0, min: 0 },
    threads: {
      type: Map,
      of: { type: Schema.Types.ObjectId, ref: 'Thread' },
      default: (): Map<string, Types.ObjectId> => new Map()
    },
    colourCode: { type: String, trim: true, uppercase: true, default: '' },
    colourOverrides: {
      type: Map,
      of: String,
      default: (): Map<string, string> => new Map()
    },
    threadsPerPosition: {
      type: Map,
      of: Number,
      default: (): Map<string, number> => new Map()
    },
    machines: { type: Number, default: 1, min: 1, max: 50 },
    notes: { type: String, trim: true, default: '' }
  },
  { timestamps: true }
);

/** Sequences are contiguous 1..n per garment; reordering rewrites the whole set at once. */
OperationSchema.index({ garment: 1, sequence: 1 }, { unique: true });

export const OperationModel = model<OperationAttrs>('Operation', OperationSchema);
