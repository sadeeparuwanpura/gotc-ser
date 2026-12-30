import { Schema, Types, model, type HydratedDocument } from 'mongoose';
import {
  MACHINE_SETUP_MODES,
  ORDER_STATUSES,
  ROUNDING_MODES,
  type MachineSetupMode,
  type OrderStatus,
  type RoundingMode
} from '../constants/domain';
import type { BodyPartMetres, OperationCompleteness } from '../domain/threadCalculation';

/** One printed row of the cone-order sheet, frozen at creation so the paper never changes. */
export interface OrderRowAttrs {
  sequence: number;
  name: string;
  machineName: string;
  /** CR-GOTC-04 R2 — the operation's machines, printed on a production line order. */
  machines: number;
  cells: string[];
}

/**
 * CR-GOTC-03 R2 — an operation that was not complete when the order was made, frozen with the
 * order. The order holds only what was assigned at that moment; this is what it left out.
 */
export interface OrderIncompleteOperationAttrs {
  sequence: number;
  name: string;
  completeness: OperationCompleteness;
}

export interface OrderLineAttrs {
  thread: Types.ObjectId;
  brand: string;
  ticket: number;
  composition: string;
  /** CR-GOTC-03 R1 — the thread's Tex size when the order was made. Null when none was set. */
  tex: number | null;
  /** `''` when the positions had no colour yet — allowed since CR-GOTC-03 R2. */
  colour: string;
  coneYieldM: number;
  metresPerGarment: number;
  metresOrder: number;
  metresWithWastage: number;
  rawCones: number;
  /** Cones that must stand on the line at once — one per position slot. */
  threadingCones: number;
  cones: number;
  /**
   * CR-GOTC-02 R2 — cones of this line counted on the shelf when production closed. Null
   * until the order is completed. May be fractional: a part-used cone is counted as part.
   */
  remainingCones: number | null;
  /**
   * CR-GOTC-06 — the line's metres per body part, frozen with the order. Empty on an order made
   * before it; its sheet takes the names from the style's breakdown instead (CR-GOTC-07 R2).
   */
  bodyParts: BodyPartMetres[];
}

export interface ConeOrderAttrs {
  code: string;
  garment: Types.ObjectId;
  styleNumber: string;
  garmentName: string;
  buyer: string;
  quantity: number;
  wastagePercent: number;
  roundingMode: RoundingMode;
  /** CR-GOTC-04 R2 — whose machines the threading floor counted. Null on older orders. */
  setupMode: MachineSetupMode | null;
  status: OrderStatus;
  lines: OrderLineAttrs[];
  rows: OrderRowAttrs[];
  /** CR-GOTC-03 R2 — empty on an order made from a complete breakdown, and on older orders. */
  incompleteOperations: OrderIncompleteOperationAttrs[];
  /** CR-GOTC-04 R3 — the style's thread matching requirements when the order was made. */
  threadMatchingRequirements: string;
  totalMetres: number;
  totalCones: number;
  createdBy: Types.ObjectId;
  createdByName: string;
  approvedBy: Types.ObjectId | null;
  approvedByName: string | null;
  approvedAt: Date | null;
  /** CR-GOTC-02 R2 — who closed production and counted the left-over cones, and when. */
  completedBy: Types.ObjectId | null;
  completedByName: string | null;
  completedAt: Date | null;
  note: string;
  createdAt: Date;
  updatedAt: Date;
}

export type ConeOrderDocument = HydratedDocument<ConeOrderAttrs>;

const OrderLineBodyPartSchema = new Schema<BodyPartMetres>(
  {
    // `''` when the operations had no body part entered, so not `required`.
    bodyPart: { type: String, default: '' },
    metresWithWastage: { type: Number, required: true }
  },
  { _id: false }
);

const OrderLineSchema = new Schema<OrderLineAttrs>(
  {
    thread: { type: Schema.Types.ObjectId, ref: 'Thread', required: true },
    brand: { type: String, required: true },
    ticket: { type: Number, required: true },
    composition: { type: String, required: true },
    tex: { type: Number, default: null },
    // Not `required`: Mongoose's required check refuses an empty string, and since CR-GOTC-03
    // R2 an order may carry the threads whose positions have no colour yet, grouped under ''.
    colour: { type: String, default: '' },
    coneYieldM: { type: Number, required: true },
    metresPerGarment: { type: Number, required: true },
    metresOrder: { type: Number, required: true },
    metresWithWastage: { type: Number, required: true },
    rawCones: { type: Number, required: true },
    // Older orders predate the threading floor, so this is not required on read.
    threadingCones: { type: Number, default: 0 },
    cones: { type: Number, required: true },
    remainingCones: { type: Number, default: null, min: 0 },
    bodyParts: { type: [OrderLineBodyPartSchema], default: [] }
  },
  { _id: false }
);

const OrderRowSchema = new Schema<OrderRowAttrs>(
  {
    sequence: { type: Number, required: true },
    name: { type: String, default: '' },
    machineName: { type: String, default: '' },
    machines: { type: Number, default: 1, min: 1 },
    cells: { type: [String], default: [] }
  },
  { _id: false }
);

const OrderIncompleteOperationSchema = new Schema<OrderIncompleteOperationAttrs>(
  {
    sequence: { type: Number, required: true },
    name: { type: String, default: '' },
    completeness: {
      noMachineType: { type: Boolean, default: false },
      positionsWithoutThread: { type: Number, default: 0 },
      positionsWithoutColour: { type: Number, default: 0 }
    }
  },
  { _id: false }
);

const ConeOrderSchema = new Schema<ConeOrderAttrs>(
  {
    code: { type: String, required: true, unique: true },
    garment: { type: Schema.Types.ObjectId, ref: 'Garment', required: true, index: true },
    // Frozen garment identity, so the sheet reprints identically.
    styleNumber: { type: String, required: true },
    garmentName: { type: String, required: true },
    buyer: { type: String, required: true },
    quantity: { type: Number, required: true, min: 1 },
    wastagePercent: { type: Number, required: true, min: 0, max: 40 },
    roundingMode: { type: String, enum: ROUNDING_MODES, default: 'PER_THREAD' },
    // Null, not a guess, on orders made before CR-GOTC-04: their sheets print no mode.
    setupMode: { type: String, enum: MACHINE_SETUP_MODES, default: null },
    status: { type: String, enum: ORDER_STATUSES, default: 'Pending approval', index: true },
    lines: { type: [OrderLineSchema], required: true },
    rows: { type: [OrderRowSchema], required: true },
    incompleteOperations: { type: [OrderIncompleteOperationSchema], default: [] },
    threadMatchingRequirements: { type: String, default: '' },
    totalMetres: { type: Number, required: true },
    totalCones: { type: Number, required: true },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    createdByName: { type: String, required: true },
    // Also holds the rejector — the sheet reads "Rejected by <name> · <date>".
    approvedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    approvedByName: { type: String, default: null },
    approvedAt: { type: Date, default: null },
    completedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    completedByName: { type: String, default: null },
    completedAt: { type: Date, default: null },
    note: { type: String, default: '' }
  },
  { timestamps: true }
);

ConeOrderSchema.index({ status: 1, createdAt: -1 });

export const ConeOrderModel = model<ConeOrderAttrs>('ConeOrder', ConeOrderSchema);
