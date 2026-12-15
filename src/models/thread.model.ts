import { Schema, Types, model, type HydratedDocument } from 'mongoose';
import { TICKET_MAX, TICKET_MIN } from '../constants/domain';

export interface ThreadAttrs {
  brand: string;
  /** Ticket is inverse weight — a higher ticket is a finer thread. Do not "correct" this. */
  ticket: number;
  composition: string;
  coneYieldM: number;
  unitPrice: number;
  /** CR-GOTC-03 R1 — the thread's size in Tex, from the Tex counts tab. Null until set. */
  texCount: Types.ObjectId | null;
  active: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export type ThreadDocument = HydratedDocument<ThreadAttrs>;

const ThreadSchema = new Schema<ThreadAttrs>(
  {
    brand: { type: String, required: true, trim: true },
    // Ticket is inverse weight — a higher ticket is a finer thread.
    ticket: {
      type: Number,
      required: true,
      min: [TICKET_MIN, `Ticket must be between ${TICKET_MIN} and ${TICKET_MAX}. Higher ticket means finer thread.`],
      max: [TICKET_MAX, `Ticket must be between ${TICKET_MIN} and ${TICKET_MAX}. Higher ticket means finer thread.`]
    },
    composition: { type: String, required: true, trim: true },
    coneYieldM: { type: Number, required: true, min: [1, 'Cone yield must be a positive number of metres.'] },
    unitPrice: { type: Number, default: 0, min: 0 },
    // Not part of the thread's identity: a Tex size describes the thread, it does not make it
    // a different one.
    texCount: { type: Schema.Types.ObjectId, ref: 'TexCount', default: null, index: true },
    active: { type: Boolean, default: true }
  },
  { timestamps: true }
);

/**
 * R4 (CR-GOTC-01) — colour moved off the thread library entry and onto the operation, so
 * one library entry per brand / ticket / composition / cone yield. `cr01-thread-colour.ts`
 * migrates the thread colours it replaces onto the operations that used them.
 */
ThreadSchema.index({ brand: 1, ticket: 1, composition: 1, coneYieldM: 1 }, { unique: true });

export const ThreadModel = model<ThreadAttrs>('Thread', ThreadSchema);
