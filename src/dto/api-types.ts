/**
 * Every response shape the API returns, in one file.
 *
 * `client/src/api/types.ts` hand-mirrors this file (API.md §Where the contract lives).
 * Update the mirror in the same session you change anything here.
 *
 * Errors are the only enveloped responses:
 *   { "error": { "code", "message", "details"? } }
 * Success bodies are the payloads below, bare.
 */

import type {
  GarmentStatus,
  MachineSetupMode,
  OrderStatus,
  PermissionMap,
  PlmSpecField,
  PositionName,
  Role,
  RoundingMode,
  ThreadStockGrouping
} from '../constants/domain';
import type { BodyPartMetres, Calculation, OperationCompleteness } from '../domain/threadCalculation';

// --- paging -----------------------------------------------------------------

/** Every list endpoint answers in this envelope. */
export interface Paginated<T> {
  items: T[];
  /** Matching the filter, before paging. */
  total: number;
  page: number;
  limit: number;
}

// --- auth -------------------------------------------------------------------

export interface UserSummary {
  id: string;
  name: string;
  email: string;
  role: Role;
  roleLabel: string;
}

export interface SessionResponse {
  user: UserSummary;
  permissions: PermissionMap;
}

// --- users and permissions --------------------------------------------------

export interface UserListItem extends UserSummary {
  active: boolean;
  /** Cone orders this user created and approved. */
  activity: { created: number; approved: number };
}

export type UserListResponse = Paginated<UserListItem>;

export interface RolePermissionRow {
  role: Role;
  roleLabel: string;
  permissions: PermissionMap;
  /** Shown in the matrix header under each role group. */
  userCount: number;
}

// --- threads ----------------------------------------------------------------

export interface ThreadUsage {
  /** Distinct garments with at least one operation using this thread. */
  styles: number;
  /** Only present when the request carried `?garmentId=`. */
  operationsOnGarment?: number;
}

export interface ThreadDTO {
  id: string;
  brand: string;
  /** Inverse weight — a higher ticket is a finer thread. */
  ticket: number;
  composition: string;
  coneYieldM: number;
  unitPrice: number;
  /** CR-GOTC-03 R1 — the Tex count this thread points at, or null when none is set. */
  texCountId: string | null;
  /** That Tex count's size, so the library needs no second call. Null with `texCountId`. */
  tex: number | null;
  active: boolean;
  usage: ThreadUsage;
}

export type ThreadListResponse = Paginated<ThreadDTO>;

// --- Tex counts (CR-GOTC-03 R1) ---------------------------------------------

export interface TexCountDTO {
  id: string;
  /** Direct weight — grams per 1,000 m, so a higher Tex is a heavier thread. */
  tex: number;
  description: string;
  /** `<brand> <ticket>` of every thread set to this Tex count (CR-GOTC-06 — brand first). */
  usedOn: string[];
}

export type TexCountListResponse = Paginated<TexCountDTO>;

// --- machine types ----------------------------------------------------------

export interface MachinePositionDTO {
  id: string;
  position: PositionName;
  count: number;
  consumptionRatio: number;
}

export interface MachineTypeUsage {
  operations: number;
  styles: number;
}

export interface MachineTypeDTO {
  id: string;
  name: string;
  code: string;
  colour: string;
  positions: MachinePositionDTO[];
  /** The summed position counts — "<n> threads" on the card header. */
  totalThreads: number;
  active: boolean;
  /** Operations and distinct styles sitting on this machine type. */
  usage: MachineTypeUsage;
}

export type MachineTypeListResponse = Paginated<MachineTypeDTO>;

// --- fabrics ----------------------------------------------------------------

export interface FabricDTO {
  id: string;
  name: string;
  composition: string;
  gsm: number | null;
  colour: string;
  supplier: string;
  usedOn: string[];
}

export type FabricListResponse = Paginated<FabricDTO>;

// --- garments ---------------------------------------------------------------

export interface MachineTypeToken {
  id: string;
  name: string;
  code: string;
  colour: string;
}

export interface GarmentListItem {
  id: string;
  name: string;
  styleNumber: string;
  garmentType: string;
  buyer: string;
  season: string;
  orderQuantity: number;
  status: GarmentStatus;
  /** Null unless the style is approved. */
  approvedByName: string | null;
  operationCount: number;
  machineTypesUsed: MachineTypeToken[];
  /**
   * PER_THREAD preview of the production thread requirement (PRODUCTION_LINE floor, since
   * CR-GOTC-04) — the garment screen's "Cones to order". Null when nothing is assignable.
   */
  totalCones: number | null;
  orderCount: number;
}

export interface GarmentListResponse extends Paginated<GarmentListItem> {
  /** Operations across the whole filter — the header reads "<n> styles · <n> operations". */
  operationTotal: number;
}

export interface GarmentFabricDTO {
  id: string;
  fabricId: string;
  name: string;
  composition: string;
  gsm: number | null;
  colour: string;
  supplier: string;
  parts: string[];
}

export interface GarmentDTO {
  id: string;
  name: string;
  styleNumber: string;
  garmentType: string;
  buyer: string;
  season: string;
  orderQuantity: number;
  sizeRange: string;
  status: GarmentStatus;
  wastagePercent: number;
  description: string;
  /**
   * CR-GOTC-04 R3 — the style's thread matching requirements, entered by hand. `''` when there
   * are none; clearing it to `''` is how the garment screen deletes it.
   */
  threadMatchingRequirements: string;
  fabrics: GarmentFabricDTO[];
  /** The three approval fields are null together — reopening a style clears them. */
  approvedBy: string | null;
  approvedByName: string | null;
  approvedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface NextStyleNumberResponse {
  styleNumber: string;
}

export type CalculationDTO = Calculation;

// --- operations -------------------------------------------------------------

export interface OperationPositionDTO extends MachinePositionDTO {
  threadId: string | null;
  /** R1 — 1 or 2; BOBBIN is always 1. */
  threadsPerPosition: 1 | 2;
  /** Effective colour: the override, else the operation's colour code. `''` when neither is set. */
  colour: string;
  /** The position's own colour, or null when it uses the operation's colour code. */
  colourOverride: string | null;
  /** Metres this position consumes per garment, at the current seam length — now × threadsPerPosition. */
  metresPerGarment: number;
  /** count × threadsPerPosition — the cones this position needs mounted. */
  mountedCones: number;
}

export interface OperationDTO {
  id: string;
  garmentId: string;
  sequence: number;
  name: string;
  machineTypeId: string | null;
  machineTypeName: string | null;
  machineTypeCode: string | null;
  machineTypeColour: string | null;
  seamLengthCm: number;
  /** R4 — one colour per operation, trimmed + UPPERCASE. `''` = not entered. */
  colourCode: string;
  /** R5 — how many machines run this operation, for PRODUCTION_LINE machine setup. */
  machines: number;
  notes: string;
  isComplete: boolean;
  /** Why it is not complete, broken out so the client can show the applicable chip(s). */
  completeness: OperationCompleteness;
  operationMetres: number;
  threadSummary: string;
  /**
   * The printed THREAD VARIETY cells — `LOOPER - 2 - SURFILOR 120 (2 THREADS) - WHITE` — one
   * per position slot. An unassigned position reads "—", so a sheet using these still prints
   * when incomplete.
   */
  threadCells: string[];
  /**
   * The distinct effective colours this operation pulls — `["C9573", "WHITE"]` — in position
   * order. The operations table shows them as their own column, because the floor fetches a
   * cone by colour. Empty until a thread is assigned.
   */
  threadCodes: string[];
  /** The machine type's positions inlined, so the expanded panel needs no extra call. */
  positions: OperationPositionDTO[];
  /**
   * CR-GOTC-02 R3 — the PLM section heading ("SLEEVE"). `''` when the operation has none.
   * CR-GOTC-06 — this is the BODY PART of the thread summary; editable on the operation.
   */
  section: string;
  /** CR-GOTC-02 R3 — the PLM spec as the PLM wrote it. Null unless imported from a PLM sheet. */
  plm: OperationPlmDTO | null;
}

/** Text fields exactly as the PLM sheet carried them. GOTC does no arithmetic on any of them. */
export type OperationPlmDTO = Record<PlmSpecField, string> & { criticalOperation: boolean };

// --- operations import (CR-GOTC-01 R2) ---------------------------------------

/** One cell the importer could not accept. `column` is the template's own header text. */
export interface ImportProblem {
  row: number;
  column: string;
  message: string;
}

export interface ImportSummary {
  rows: number;
  complete: number;
  incomplete: number;
}

/**
 * The body of both a dry run and a successful commit. A commit with problems never reaches
 * this shape — it is a 422 `VALIDATION_FAILED` carrying `details: { problems, summary }`
 * instead (README.md §Errors).
 */
export interface ImportReport {
  ok: boolean;
  problems: ImportProblem[];
  summary: ImportSummary;
  imported: number;
}

// --- PLM import (CR-GOTC-02 R3) ----------------------------------------------

export interface PlmImportSummary extends ImportSummary {
  /** Section heading rows found ("SLEEVE", "NECK" …). */
  sections: number;
  /** Rows that sew nothing — MANUAL, IRON-ST, no machine code — and are left out. */
  skipped: number;
  /** Operations that will import with a seam length of 0 — the PLM sheet carries none. */
  withoutSeamLength: number;
}

/** A row that describes no sewing, so it carries no thread and is not imported. */
export interface PlmSkippedRow {
  row: number;
  section: string;
  name: string;
  machineCode: string;
}

/** One distinct thread text the library could not resolve, and every row that used it. */
export interface PlmUnmatchedThread {
  text: string;
  rows: number[];
}

/**
 * `problems` block the import (nothing is saved while there is one); `warnings`,
 * `skipped` and `unmatchedThreads` do not — they describe what the import will leave for a
 * person to finish on the operations table.
 */
export interface PlmImportReport {
  ok: boolean;
  problems: ImportProblem[];
  warnings: ImportProblem[];
  summary: PlmImportSummary;
  sections: string[];
  skipped: PlmSkippedRow[];
  unmatchedThreads: PlmUnmatchedThread[];
  imported: number;
}

// --- cone orders ------------------------------------------------------------

export interface OrderLineDTO {
  threadId: string;
  brand: string;
  ticket: number;
  composition: string;
  /** CR-GOTC-03 R1 — frozen with the order. Null when the thread had no Tex count set. */
  tex: number | null;
  /** `''` when the positions had no colour yet (CR-GOTC-03 R2). */
  colour: string;
  coneYieldM: number;
  metresPerGarment: number;
  metresOrder: number;
  metresWithWastage: number;
  rawCones: number;
  /** Cones that must stand on the line at once — one per position slot. */
  threadingCones: number;
  cones: number;
  /** CR-GOTC-02 R2 — counted when production closed. Null until the order is completed. */
  remainingCones: number | null;
  /**
   * CR-GOTC-06 — the line's metres per body part, frozen with the order, in breakdown order.
   * Empty on an order made before it. Cones stay on the line: they are bought per thread.
   */
  bodyParts: BodyPartMetres[];
  /**
   * CR-GOTC-07 R2 — the body parts the purchase summary prints on the line, in breakdown order.
   * What the order recorded; where it recorded none, or not all, the style's operation breakdown
   * fills them in. Names only — no figure on the order is touched. Empty when neither knows.
   */
  bodyPartNames: string[];
}

export interface OrderRowDTO {
  sequence: number;
  name: string;
  machineName: string;
  /** CR-GOTC-04 R2 — the operation's machines when the order was made. 1 on older orders. */
  machines: number;
  cells: string[];
}

export interface OrderListItem {
  id: string;
  code: string;
  garmentId: string;
  styleNumber: string;
  garmentName: string;
  buyer: string;
  quantity: number;
  wastagePercent: number;
  roundingMode: RoundingMode;
  /**
   * CR-GOTC-04 R2 — made for the sample room (one machine of each type threaded) or the
   * production line (every operation's machines threaded). Null on orders made before it.
   */
  setupMode: MachineSetupMode | null;
  status: OrderStatus;
  totalMetres: number;
  totalCones: number;
  createdByName: string;
  createdAt: string;
  approvedByName: string | null;
  approvedAt: string | null;
  /** CR-GOTC-02 R2 — set together when production closes. */
  completedByName: string | null;
  completedAt: string | null;
  /**
   * CR-GOTC-03 R2 — operations that were not complete when the order was made. 0 means the
   * order covers the whole breakdown; more means it was built from the data entered so far.
   */
  incompleteOperationCount: number;
  note: string;
}

/** CR-GOTC-03 R2 — one operation the order was made without, frozen with it. */
export interface OrderIncompleteOperationDTO {
  sequence: number;
  name: string;
  completeness: OperationCompleteness;
}

export interface OrderDTO extends OrderListItem {
  lines: OrderLineDTO[];
  rows: OrderRowDTO[];
  /** The widest row — how many THREAD VARIETY columns the sheet prints. */
  maxCells: number;
  /** In sequence order. Empty when the breakdown was complete. */
  incompleteOperations: OrderIncompleteOperationDTO[];
  /** CR-GOTC-04 R3 — the style's thread matching requirements, frozen with the order. */
  threadMatchingRequirements: string;
}

export type OrderStatusCounts = Record<'All' | OrderStatus, number>;

export interface OrderListResponse {
  items: OrderListItem[];
  total: number;
  page: number;
  limit: number;
  /** Feeds the filter chips. */
  counts: OrderStatusCounts;
  /** Feeds the printed register header. */
  totals: { cones: number; orders: number };
}

// --- thread stock (CR-GOTC-02 R2) --------------------------------------------

/** One order line behind a thread stock row. */
export interface ThreadStockOrderRef {
  orderId: string;
  code: string;
  styleNumber: string;
  garmentName: string;
  status: OrderStatus;
  /** The order's creation date — the register's own "date" for it. */
  orderedAt: string;
  cones: number;
  /** Null while this line is still in production — not counted yet. */
  remainingCones: number | null;
  /** cones − remainingCones, from the domain module. Null with it. */
  usedCones: number | null;
  completedAt: string | null;
}

/**
 * Every cone bought of one (thread, colour), across every Ordered and Completed order — and
 * how many were left on the shelf when each run's production closed.
 */
export interface ThreadStockRow {
  /** `${threadId}|${colour}`, the same pair every other roll-up groups by. */
  key: string;
  threadId: string;
  brand: string;
  ticket: number;
  composition: string;
  colour: string;
  coneYieldM: number;
  orderCount: number;
  conesOrdered: number;
  /** On orders whose production has not closed yet — not counted. */
  conesInProduction: number;
  /** Bought on completed orders and not left over. */
  conesUsed: number;
  /** Left over at the end of production, across every completed order. */
  conesAvailable: number;
  /** conesAvailable × cone yield — an upper bound, since a part-used cone holds less. */
  metresAvailable: number;
  lastOrderedAt: string;
  /** Newest first. */
  orders: ThreadStockOrderRef[];
}

export interface ThreadStockTotals {
  threads: number;
  orders: number;
  conesOrdered: number;
  conesInProduction: number;
  conesUsed: number;
  conesAvailable: number;
}

export interface ThreadStockResponse extends Paginated<ThreadStockRow> {
  /** Across the whole filter, not the page. */
  totals: ThreadStockTotals;
}

/**
 * CR-GOTC-05 — one bought order line with its thread on it, so a group of lines from several
 * threads (one colour, one style, one order) can still name each line and count it.
 */
export interface ThreadStockLineDTO extends ThreadStockOrderRef {
  /** `${threadId}|${colour}` — the line's row on the By thread tab. */
  key: string;
  threadId: string;
  brand: string;
  ticket: number;
  composition: string;
  colour: string;
  coneYieldM: number;
}

/** The same order lines as the register, grouped by colour, by style or by order. */
export interface ThreadStockGroupDTO {
  /** The colour (`''` = none yet), the garment id, or the order id. */
  key: string;
  /** `WHITE` · `STY-4471` · `TCO-0154`. `''` for the no-colour group. */
  label: string;
  /** `''` · the garment name · `STY-4471 · Men's Crew Neck T-Shirt`. */
  detail: string;
  /** By order only — the order's status. Null on the other groupings. */
  status: OrderStatus | null;
  /** Distinct (thread, colour) pairs in the group. */
  threadCount: number;
  orderCount: number;
  conesOrdered: number;
  conesInProduction: number;
  conesUsed: number;
  conesAvailable: number;
  metresAvailable: number;
  lastOrderedAt: string;
  /** Newest order first, each order's lines in the order's own sequence. */
  lines: ThreadStockLineDTO[];
}

export interface ThreadStockGroupResponse extends Paginated<ThreadStockGroupDTO> {
  by: ThreadStockGrouping;
  /** Across the whole filter, not the page — the same four figures as the register's. */
  totals: ThreadStockTotals;
}

// --- garment thread summary (CR-GOTC-06) --------------------------------------

/** One thread variation of a style: a (thread, colour) pair, and the body parts it sews. */
export interface ThreadSummaryLineDTO {
  /** `${threadId}|${colour}`. */
  key: string;
  threadId: string;
  brand: string;
  ticket: number;
  composition: string;
  tex: number | null;
  /** `''` when the positions have no colour yet. */
  colour: string;
  metresWithWastage: number;
  /** Bought for the whole line — never split by body part. */
  cones: number;
  bodyParts: BodyPartMetres[];
}

/** Every thread one style uses, at its own order quantity and wastage. */
export interface ThreadSummaryItem {
  garmentId: string;
  styleNumber: string;
  garmentName: string;
  buyer: string;
  status: GarmentStatus;
  orderQuantity: number;
  wastagePercent: number;
  /** Distinct threads, colours and body parts. `lines.length` is the number of variations. */
  threadCount: number;
  colourCount: number;
  bodyPartCount: number;
  totalMetres: number;
  totalCones: number;
  operationCount: number;
  /** Operations still missing a machine type, a thread or a colour — the list may grow. */
  incompleteOperationCount: number;
  /** Operations with no seam length: their threads are listed, at 0 metres for that seam. */
  operationsWithoutSeamLength: number;
  /** Operations with a thread but no body part — the summary shows "—" for them. */
  operationsWithoutBodyPart: number;
  /**
   * CR-GOTC-07 R1 — the body parts `lines` sew, in the order the operation breakdown reaches
   * them. `''` (no body part entered) is last. The summary lists its rows in this order.
   */
  bodyPartOrder: string[];
  lines: ThreadSummaryLineDTO[];
}

export type ThreadSummaryResponse = Paginated<ThreadSummaryItem>;

// --- health -----------------------------------------------------------------

export interface HealthResponse {
  ok: boolean;
  db: 'connected' | 'connecting' | 'disconnected';
}
