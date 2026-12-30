/**
 * All thread and cone arithmetic lives here.
 *
 * No other file — server or client — divides by 100, multiplies by a consumption ratio,
 * applies wastage, or calls Math.ceil on a cone count. The garment screen, the
 * thread-requirement table, the printed cone order and the register must never be able to
 * disagree, and one implementation is the only way to guarantee that.
 *
 * Pure functions only: no database, no HTTP, no framework. See CALCULATIONS.md and
 * NOTES.md §CR-GOTC-01 for the colour, two-thread and machine-setup rules added here.
 */

import {
  POSITION_LABELS,
  POSITION_SORT_ORDER,
  type MachineSetupMode,
  type PositionName,
  type RoundingMode
} from '../constants/domain';

export type { MachineSetupMode };

// ---------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------

export interface MachinePosition {
  id: string;
  position: PositionName;
  /** How many of that position the machine has. */
  count: number;
  /** Metres of thread consumed per metre of seam. */
  consumptionRatio: number;
}

export interface MachineType {
  id: string;
  name: string;
  code: string;
  colour: string;
  positions: MachinePosition[];
}

export interface Thread {
  id: string;
  brand: string;
  /** Inverse weight — a higher ticket is a finer thread. */
  ticket: number;
  composition: string;
  coneYieldM: number;
  /**
   * CR-GOTC-03 R1 — size in Tex (direct weight, grams per 1,000 m), carried through to the
   * thread requirement and the order lines. Never used in arithmetic. Optional so small
   * fixtures can omit it; absent and null both mean "not set".
   */
  tex?: number | null;
}

export interface Operation {
  id: string;
  sequence: number;
  name: string;
  machineTypeId: string | null;
  seamLengthCm: number;
  /** Keyed by machine-type position id; values are thread ids. */
  threads: Record<string, string | undefined>;
  /** One colour per operation, trimmed + UPPERCASE. `''` means not entered. Optional so small
   *  fixtures can omit it entirely — treated the same as `''`. */
  colourCode?: string;
  /** Per-position colour, keyed by position id. Overrides `colourCode` at that position only. */
  colourOverrides?: Record<string, string | undefined>;
  /** Per-position thread count, keyed by position id. Only `2` is ever stored; absent means 1. */
  threadsPerPosition?: Record<string, number | undefined>;
  /** How many machines run this operation, for PRODUCTION_LINE machine setup. Default 1. */
  machines?: number;
  notes?: string;
  /**
   * CR-GOTC-06 — the body part this operation sews ("SLEEVE", "NECK"). It is the PLM's section
   * heading, or typed on the operation. Splits metres for display; never changes a total.
   * Optional so small fixtures can omit it; absent and `''` both mean "not entered".
   */
  section?: string;
}

export interface CalculationInput {
  operations: readonly Operation[];
  machineTypes: readonly MachineType[];
  threads: readonly Thread[];
  quantity: number;
  wastagePercent: number;
  roundingMode: RoundingMode;
  /**
   * CR-GOTC-04 R2 — which machines the threading floor counts. SAMPLE_ROOM is one machine of
   * each type, each counted once however many operations use it — the rule the floor has always
   * followed, so omitting this changes no figure. PRODUCTION_LINE threads every operation's own
   * `machines` at once, so a repeated machine type is another machine on the line.
   */
  setupMode?: MachineSetupMode;
}

// ---------------------------------------------------------------------------
// Outputs
// ---------------------------------------------------------------------------

export interface ThreadConsumer {
  operationId: string;
  sequence: number;
  operationName: string;
  /** Upper and lower loopers both report as LOOPER, matching the summary strings. */
  position: string;
  metres: number;
}

/** CR-GOTC-06 — the part of one thread's order metres that one body part sews. */
export interface BodyPartMetres {
  /** Trimmed + UPPERCASE. `''` = operations with no body part entered. */
  bodyPart: string;
  metresWithWastage: number;
}

export interface ThreadRollupEntry {
  /** `${threadId}|${colour}` — everything that groups by thread groups by this pair. */
  key: string;
  threadId: string;
  /** The effective colour this group was rolled up under. `''` = no colour yet. */
  colour: string;
  thread: Thread;
  metresPerGarment: number;
  consumers: ThreadConsumer[];
  /**
   * How many cones of this (thread, colour) must be **mounted at once**.
   *
   * A cone feeds one position. A double-needle machine running the same thread on both
   * needles needs two cones standing on it, however little thread the job consumes — you
   * cannot feed two needles from one cone.
   *
   * **Each machine slot is counted once, at its maximum.** A sequence re-uses the same
   * machine over and over — STY-4471 puts four operations on the one Four Thread Overlock —
   * and that is one machine being used again, not four overlocks standing on the line. When
   * the same position carries this (thread, colour) with one thread in one operation and two
   * in another (R1), the slot needs the larger of the two, not their sum.
   */
  threadingCones: number;
  /** CR-GOTC-06 — `metresPerGarment` split by body part, in `bodyPartOrder`. */
  bodyParts: { bodyPart: string; metresPerGarment: number }[];
}

export interface OrderScaling {
  metresOrder: number;
  metresWithWastage: number;
}

export interface RoundingResult {
  /** Whole cones per thread, in the order the raw values were given. */
  cones: number[];
  /** The order's cone figure under the chosen mode. */
  totalCones: number;
}

export interface CalculationThread {
  /** `${threadId}|${colour}` — use as the React key; two colours of one thread are two rows. */
  key: string;
  threadId: string;
  brand: string;
  ticket: number;
  composition: string;
  /** CR-GOTC-03 R1 — from the thread library's Tex count. Null when the thread has none set. */
  tex: number | null;
  /** From the operations, not the thread library. `''` = positions with no colour yet. */
  colour: string;
  coneYieldM: number;
  metresPerGarment: number;
  metresOrder: number;
  metresWithWastage: number;
  rawCones: number;
  /** ceil(rawCones), consumption alone — the threading floor is not folded in here. */
  consumptionCones: number;
  /** Cones needed to thread the line at once — the floor under `cones`. */
  threadingCones: number;
  /** What to buy: the greater of consumption and the threading requirement. */
  cones: number;
  consumers: ThreadConsumer[];
  /**
   * CR-GOTC-06 — `metresWithWastage` split by body part, in `bodyPartOrder`. Metres only:
   * cones are bought per thread and colour, and one cone sews every body part that uses it, so
   * a cone count per body part would add up to more than there is to buy.
   */
  bodyParts: BodyPartMetres[];
}

export interface CalculationOperation {
  id: string;
  sequence: number;
  name: string;
  operationMetres: number;
  isComplete: boolean;
  threadSummary: string;
}

export interface MachineTypeRef {
  id: string;
  name: string;
  code: string;
  colour: string;
}

export interface IncompleteOperationRef {
  id: string;
  sequence: number;
  name: string;
  /** CR-GOTC-03 R2 — what is still missing, so a cone order can say what it left out. */
  completeness: OperationCompleteness;
}

// ---------------------------------------------------------------------------
// R5 — machine setup cones
// ---------------------------------------------------------------------------

export interface MachineSetupItem {
  position: PositionName;
  threadId: string;
  brand: string;
  ticket: number;
  colour: string;
  /** Per machine: count × threadsPerPosition. In SAMPLE_ROOM, only the cones this group adds. */
  cones: number;
}

export interface MachineSetupGroup {
  machineTypeId: string;
  machineTypeName: string;
  machineTypeCode: string;
  machineTypeColour: string;
  /** PRODUCTION_LINE: the single operation this row is. SAMPLE_ROOM: always null. */
  operationId: string | null;
  operationSequences: number[];
  /** SAMPLE_ROOM: always 1. PRODUCTION_LINE: the operation's own `machines`. */
  machines: number;
  /** SAMPLE_ROOM only — a layout this machine has not carried before. */
  rethread: boolean;
  items: MachineSetupItem[];
  /** Σ items.cones × machines. */
  cones: number;
}

export interface MachineSetupLine {
  key: string;
  threadId: string;
  brand: string;
  ticket: number;
  colour: string;
  cones: number;
}

/** CR-GOTC-04 R1 — the machines of one type standing in the sample room or on the line. */
export interface MachineAllocation {
  machineTypeId: string;
  machineTypeName: string;
  machineTypeCode: string;
  machineTypeColour: string;
  /** Every operation sewn on this machine type, in sequence order. */
  operationSequences: number[];
  /** SAMPLE_ROOM: 1 — one machine of each type. PRODUCTION_LINE: Σ the operations' `machines`. */
  machines: number;
}

export interface MachineSetup {
  mode: MachineSetupMode;
  groups: MachineSetupGroup[];
  lines: MachineSetupLine[];
  totalCones: number;
  /** CR-GOTC-04 R1 — per machine type, in order of first use. See `allocateMachines`. */
  allocation: MachineAllocation[];
  totalMachines: number;
}

export interface Calculation {
  quantity: number;
  wastagePercent: number;
  roundingMode: RoundingMode;
  /** CR-GOTC-04 R2 — the machines the threading floor counted. SAMPLE_ROOM unless asked. */
  setupMode: MachineSetupMode;
  totalMetres: number;
  totalCones: number;
  threadCount: number;
  operationCount: number;
  machineChangeovers: number;
  machineTypesUsed: MachineTypeRef[];
  /**
   * CR-GOTC-03 R2 — true as soon as there is something to buy: at least one thread line with
   * a cone in it. It no longer waits for every operation to be complete; an order made while
   * `incompleteOperations` is non-empty is built from the data entered so far and freezes
   * that list alongside it.
   */
  canCreateOrder: boolean;
  incompleteOperations: IncompleteOperationRef[];
  threads: CalculationThread[];
  operations: CalculationOperation[];
  machineSetup: { sampleRoom: MachineSetup; productionLine: MachineSetup };
}

export interface PositionSpec {
  label: string;
  count: number;
  /** `<brand> <ticket>`, or an em dash when the position has no thread. */
  spec: string;
  /** Effective colour (override, else the operation's colour code), uppercase, when a thread
   *  is assigned. `''` when the position has no thread. */
  code: string;
  /** 1 or 2 — the marker "(2 threads)" / "(2 THREADS)" only appears when this is 2 and a
   *  thread is assigned. */
  threadsPerPosition: 1 | 2;
}

export interface OperationCompleteness {
  noMachineType: boolean;
  positionsWithoutThread: number;
  positionsWithoutColour: number;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const UNASSIGNED = '—';

/**
 * Float-noise guard at the ceiling step only. A raw count of 1.0000000000000002 must buy
 * one cone, not two. Intermediate metres are never rounded — see CALCULATIONS.md.
 */
const CONE_EPSILON = 1e-9;

function ceilCones(rawCones: number): number {
  if (!Number.isFinite(rawCones) || rawCones <= 0) return 0;
  return Math.ceil(rawCones - CONE_EPSILON);
}

/** Rounds for transport/display only, after every calculation step is complete. */
export function roundTo(value: number, decimals: number): number {
  if (!Number.isFinite(value)) return 0;
  const factor = 10 ** decimals;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

function indexById<T extends { id: string }>(items: readonly T[]): Map<string, T> {
  return new Map(items.map((item) => [item.id, item]));
}

function isLooper(position: PositionName): boolean {
  return position === 'UPPER_LOOPER' || position === 'LOWER_LOOPER';
}

/** Loopers first — that is how the factory's existing sheets read. */
export function sortPositions(machineType: MachineType | null): MachinePosition[] {
  if (!machineType) return [];
  return [...machineType.positions].sort(
    (a, b) => POSITION_SORT_ORDER[a.position] - POSITION_SORT_ORDER[b.position]
  );
}

/** R1 — 1 or 2. BOBBIN always carries one thread, whatever the operation's map says. */
export function threadsPerPosition(operation: Operation, position: MachinePosition): 1 | 2 {
  if (position.position === 'BOBBIN') return 1;
  return operation.threadsPerPosition?.[position.id] === 2 ? 2 : 1;
}

/**
 * R4 — the position's own colour override if it has one, else the operation's colour code.
 * Always trimmed and UPPERCASE, so "white" and "White" and " WHITE " are one colour.
 */
export function colourAt(operation: Operation, position: MachinePosition): string {
  const override = operation.colourOverrides?.[position.id];
  const colour = (override && override.trim()) || operation.colourCode || '';
  return colour.trim().toUpperCase();
}

/**
 * CR-GOTC-06 — the one way a thread is named: brand, then ticket — "Astra 90", the way the
 * factory and its PLM sheets write it. It used to read "90 Astra".
 */
export function threadName(thread: { brand: string; ticket: number }): string {
  return `${thread.brand} ${thread.ticket}`;
}

/** CR-GOTC-06 — "Sleeve", " SLEEVE " and "SLEEVE" are one body part. `''` = not entered. */
export function bodyPartOf(operation: Operation): string {
  return (operation.section ?? '').trim().replace(/\s+/g, ' ').toUpperCase();
}

/**
 * CR-GOTC-07 R1 — a style's body parts in the order its operation breakdown first reaches them.
 * Operations with no body part come last, wherever they sit: `''` is a gap, not a place.
 */
export function bodyPartOrder(operations: readonly Operation[]): string[] {
  const parts = new Set([...operations].sort((a, b) => a.sequence - b.sequence).map(bodyPartOf));
  return parts.delete('') ? [...parts, ''] : [...parts];
}

// ---------------------------------------------------------------------------
// Step 1 — metres per position, per garment
// ---------------------------------------------------------------------------

/**
 * `positionMetres = (seamLengthCm / 100) × consumptionRatio × count × threadsPerPosition`
 *
 * The /100 converts seam centimetres to metres. `count` multiplies because a two-needle
 * machine lays two parallel threads over the same seam length; `threadsPerPosition` (R1)
 * multiplies again because running two threads through one needle doubles what that needle
 * consumes without adding another needle to the machine.
 */
export function positionMetres(
  seamLengthCm: number,
  consumptionRatio: number,
  count: number,
  threadsPerPosition: number = 1
): number {
  const seam = Number.isFinite(seamLengthCm) ? seamLengthCm : 0;
  if (seam <= 0) return 0;
  return (seam / 100) * consumptionRatio * count * threadsPerPosition;
}

// ---------------------------------------------------------------------------
// Step 2 — operation total
// ---------------------------------------------------------------------------

/**
 * Sum over the machine type's positions — what the machine consumes, whether or not a
 * thread has been picked yet. The expanded panel prints this as
 * "Operation total <n> m / garment".
 */
export function operationMetres(operation: Operation, machineType: MachineType | null): number {
  return sortPositions(machineType).reduce(
    (total, position) =>
      total +
      positionMetres(
        operation.seamLengthCm,
        position.consumptionRatio,
        position.count,
        threadsPerPosition(operation, position)
      ),
    0
  );
}

// ---------------------------------------------------------------------------
// Step 3 — roll up per thread and colour, per garment
// ---------------------------------------------------------------------------

/**
 * Groups every position of every operation by `${threadId}|${colour}` (R4) — two colours of
 * the same thread are two rows everywhere downstream: purchase cones, threading cones,
 * thread requirement rows, cone order lines. Positions with no thread contribute nothing and
 * make the operation incomplete; a position with a thread but no colour still contributes
 * metres, grouped under colour `''`.
 */
export function rollUpByThread(
  operations: readonly Operation[],
  machineTypes: readonly MachineType[],
  threads: readonly Thread[]
): ThreadRollupEntry[] {
  const machineTypeById = indexById(machineTypes);
  const threadById = indexById(threads);
  const rollup = new Map<string, ThreadRollupEntry>();
  /**
   * Cones already mounted toward each group's threading floor, keyed by position id, value =
   * the largest count × threadsPerPosition seen at that slot for this group. A position id
   * belongs to exactly one machine type, so this is "the cones standing on this machine for
   * this (thread, colour)" — counted once per machine, at its maximum, however many
   * operations use it or whether they run one thread or two (R1).
   */
  const mountedSlots = new Map<string, Map<string, number>>();

  const ordered = [...operations].sort((a, b) => a.sequence - b.sequence);

  for (const operation of ordered) {
    const machineType = operation.machineTypeId ? machineTypeById.get(operation.machineTypeId) ?? null : null;
    const bodyPart = bodyPartOf(operation);
    for (const position of sortPositions(machineType)) {
      const threadId = operation.threads[position.id];
      if (!threadId) continue;
      const thread = threadById.get(threadId);
      if (!thread) continue;

      const colour = colourAt(operation, position);
      const key = `${threadId}|${colour}`;

      let entry = rollup.get(key);
      let slots = mountedSlots.get(key);
      if (!entry || !slots) {
        entry = {
          key,
          threadId,
          colour,
          thread,
          metresPerGarment: 0,
          consumers: [],
          threadingCones: 0,
          bodyParts: []
        };
        slots = new Map<string, number>();
        rollup.set(key, entry);
        mountedSlots.set(key, slots);
      }

      const tpp = threadsPerPosition(operation, position);
      const metres = positionMetres(operation.seamLengthCm, position.consumptionRatio, position.count, tpp);
      entry.metresPerGarment += metres;

      const part = entry.bodyParts.find((candidate) => candidate.bodyPart === bodyPart);
      if (part) part.metresPerGarment += metres;
      else entry.bodyParts.push({ bodyPart, metresPerGarment: metres });

      /*
       * Only for operations that actually sew. A seam length of zero means the operation has
       * not been filled in yet — the screen shows "must be > 0" under the field — and a
       * machine that sews nothing is not standing on the line consuming cones. Without this
       * guard an empty draft operation would demand a cone order.
       */
      if (operation.seamLengthCm > 0) {
        const mounted = position.count * tpp;
        slots.set(position.id, Math.max(slots.get(position.id) ?? 0, mounted));
      }

      entry.consumers.push({
        operationId: operation.id,
        sequence: operation.sequence,
        operationName: operation.name,
        position: isLooper(position.position) ? 'LOOPER' : position.position,
        metres
      });
    }
  }

  // The breakdown's order, not the thread's own: a thread that starts on the neck and comes back
  // to the sleeve still lists SLEEVE first when the breakdown does.
  const partOrder = bodyPartOrder(ordered);
  for (const [key, entry] of rollup) {
    const slots = mountedSlots.get(key);
    entry.threadingCones = slots ? [...slots.values()].reduce((sum, value) => sum + value, 0) : 0;
    entry.bodyParts.sort((a, b) => partOrder.indexOf(a.bodyPart) - partOrder.indexOf(b.bodyPart));
  }

  return [...rollup.values()];
}

// ---------------------------------------------------------------------------
// Step 4 — scale to the order and add wastage
// ---------------------------------------------------------------------------

/**
 * Wastage is applied at order level, **after** multiplying by quantity — not per garment,
 * not per operation.
 */
export function applyOrderScaling(
  metresPerGarment: number,
  quantity: number,
  wastagePercent: number
): OrderScaling {
  const pieces = Number.isFinite(quantity) && quantity > 0 ? quantity : 0;
  const wastage = Number.isFinite(wastagePercent) ? wastagePercent : 0;
  const metresOrder = metresPerGarment * pieces;
  return { metresOrder, metresWithWastage: metresOrder * (1 + wastage / 100) };
}

// ---------------------------------------------------------------------------
// Step 5 — cones
// ---------------------------------------------------------------------------

/** `rawCones = metresWithWastage / coneYieldM`, guarded against a zero yield. */
export function rawConeCount(metresWithWastage: number, coneYieldM: number): number {
  const yieldM = Number.isFinite(coneYieldM) && coneYieldM > 0 ? coneYieldM : 1;
  return metresWithWastage / yieldM;
}

/**
 * Turns raw per-thread cone counts into whole cones under the order's rounding mode.
 *
 * Per-thread `cones` is always the ceiling of that thread's own raw count — you cannot buy
 * a fraction of a cone of a particular thread. Only `totalCones` follows the mode, which is
 * why ORDER_TOTAL can report fewer cones than the lines add up to. That difference is the
 * point of the mode and is printed on the sheet.
 */
export function applyRounding(
  rawCones: readonly number[],
  mode: RoundingMode,
  /**
   * Cones that must be mounted at once, per thread — see `ThreadRollupEntry.threadingCones`.
   * Consumption alone is not enough: a short run can need less than one cone of thread and
   * still need two cones on the machine. Omitted (or zero) means no floor applies, which is
   * what the pure arithmetic vectors in CALCULATIONS.md assert.
   */
  threadingCones: readonly number[] = []
): RoundingResult {
  const required = rawCones.map((raw, index) =>
    Math.max(ceilCones(raw), threadingCones[index] ?? 0)
  );

  if (mode === 'PER_THREAD_PLUS_SAFETY') {
    const cones = required.map((count) => count + 1);
    return { cones, totalCones: cones.reduce((sum, count) => sum + count, 0) };
  }

  if (mode === 'ORDER_TOTAL') {
    // Interchangeable threads can share a ceiling, but the machines still have to be
    // threaded — the order can never be smaller than the number of cones on the line.
    const rawTotal = rawCones.reduce((sum, value) => sum + value, 0);
    const threadingTotal = threadingCones.reduce((sum, value) => sum + value, 0);
    return { cones: required, totalCones: Math.max(ceilCones(rawTotal), threadingTotal) };
  }

  return { cones: required, totalCones: required.reduce((sum, count) => sum + count, 0) };
}

// ---------------------------------------------------------------------------
// Derived flags
// ---------------------------------------------------------------------------

/**
 * R4 — complete only when the operation has a machine type, and every position carries both
 * a thread and a non-empty effective colour. A position with a thread but no colour still
 * counts toward `positionsWithoutColour` rather than `positionsWithoutThread` — it already
 * contributes metres, it just has nowhere on the floor to pull a cone from.
 */
export function operationCompleteness(
  operation: Operation,
  machineType: MachineType | null
): OperationCompleteness {
  if (!operation.machineTypeId || !machineType) {
    return { noMachineType: true, positionsWithoutThread: 0, positionsWithoutColour: 0 };
  }

  const positions = sortPositions(machineType);
  return {
    noMachineType: false,
    positionsWithoutThread: positions.filter((position) => !operation.threads[position.id]).length,
    positionsWithoutColour: positions.filter((position) => colourAt(operation, position) === '').length
  };
}

export function isOperationComplete(operation: Operation, machineType: MachineType | null): boolean {
  const completeness = operationCompleteness(operation, machineType);
  return (
    !completeness.noMachineType &&
    completeness.positionsWithoutThread === 0 &&
    completeness.positionsWithoutColour === 0
  );
}

// ---------------------------------------------------------------------------
// Thread summary strings
// ---------------------------------------------------------------------------

/**
 * One entry per position slot, applying the collapse rules in CALCULATIONS.md:
 *
 * 1. Sort UPPER_LOOPER, LOWER_LOOPER, BOBBIN, SPREADER, NEEDLE.
 * 2. Adjacent upper + lower loopers collapse into one LOOPER entry (counts summed) only when
 *    they carry the same thread, the same effective colour (R4) and the same threads per
 *    position (R1).
 * 3. Otherwise a looper is UPPER LOOPER / LOWER LOOPER when the machine has both, and
 *    plain LOOPER when it has only one.
 */
export function positionSpecEntries(
  operation: Operation,
  machineType: MachineType | null,
  threads: readonly Thread[]
): PositionSpec[] {
  const threadById = indexById(threads);
  const positions = sortPositions(machineType);
  const hasBothLoopers =
    positions.some((entry) => entry.position === 'UPPER_LOOPER') &&
    positions.some((entry) => entry.position === 'LOWER_LOOPER');

  const entries: PositionSpec[] = [];
  let index = 0;

  while (index < positions.length) {
    const position = positions[index];
    if (!position) break;

    const threadId = operation.threads[position.id];
    const thread = threadId ? threadById.get(threadId) : undefined;
    const spec = thread ? threadName(thread) : UNASSIGNED;
    // Effective colour — blank until a thread is actually assigned at this position.
    const code = thread ? colourAt(operation, position) : '';
    const tpp = threadsPerPosition(operation, position);

    const next = positions[index + 1];
    const collapses =
      position.position === 'UPPER_LOOPER' &&
      next?.position === 'LOWER_LOOPER' &&
      operation.threads[next.id] === threadId &&
      colourAt(operation, next) === colourAt(operation, position) &&
      threadsPerPosition(operation, next) === tpp;

    if (collapses && next) {
      entries.push({
        label: 'LOOPER',
        count: position.count + next.count,
        spec,
        code,
        threadsPerPosition: tpp
      });
      index += 2;
      continue;
    }

    const label = isLooper(position.position)
      ? hasBothLoopers
        ? POSITION_LABELS[position.position]
        : 'LOOPER'
      : POSITION_LABELS[position.position];

    entries.push({ label, count: position.count, spec, code, threadsPerPosition: tpp });
    index += 1;
  }

  return entries;
}

/**
 * `{ upper: false }` → screen cells (`LOOPER 2 × Surfilor 120 (2 threads)`).
 * `{ upper: true }`  → printed cells (`LOOPER - 2 - SURFILOR 120 (2 THREADS)`).
 * The "(2 threads)" marker only appears when the spot runs two threads (R1) and a thread is
 * actually assigned there.
 */
export function formatPositionSpecs(
  operation: Operation,
  machineType: MachineType | null,
  threads: readonly Thread[],
  options: { upper: boolean; withCode?: boolean }
): string[] {
  return positionSpecEntries(operation, machineType, threads).map((entry) => {
    const showCode = options.withCode === true && entry.code !== '';
    const twoThreads = entry.threadsPerPosition === 2 && entry.spec !== UNASSIGNED;

    if (options.upper) {
      const marker = twoThreads ? ' (2 THREADS)' : '';
      const code = showCode ? ` - ${entry.code}` : '';
      return `${entry.label} - ${entry.count} - ${entry.spec.toUpperCase()}${marker}${code}`;
    }

    const marker = twoThreads ? ' (2 threads)' : '';
    const code = showCode ? ` · ${entry.code}` : '';
    return `${entry.label} ${entry.count} × ${entry.spec}${marker}${code}`;
  });
}

/**
 * The distinct effective colours an operation pulls — `["C9573", "WHITE"]` — in position
 * order. The floor picks a cone off the rack by colour, not by ticket and brand, so the
 * operations table carries them as their own column rather than burying them in the thread
 * summary. Two positions carrying the same thread and colour produce one entry, because it
 * is one cone to fetch; a position with nothing assigned yet contributes nothing.
 */
export function distinctThreadCodes(
  operation: Operation,
  machineType: MachineType | null,
  threads: readonly Thread[]
): string[] {
  const seen = new Set<string>();
  const codes: string[] = [];

  for (const entry of positionSpecEntries(operation, machineType, threads)) {
    if (entry.code === '' || seen.has(entry.code)) continue;
    seen.add(entry.code);
    codes.push(entry.code);
  }

  return codes;
}

/** The operations table's "Thread" column. Empty when no machine type is selected. */
export function formatThreadSummary(
  operation: Operation,
  machineType: MachineType | null,
  threads: readonly Thread[]
): string {
  return formatPositionSpecs(operation, machineType, threads, { upper: false }).join(' · ');
}

/**
 * R2 — the Excel import template's `Threads` sheet label, and the one string the importer
 * matches a sheet's thread cells against (after normalising both sides — see
 * `operation-import.service.ts`). No thousands separator on the cone yield, unlike the thread
 * library's duplicate-message formatting, so a sheet built from the template reads back
 * exactly.
 */
export function formatThreadLabel(thread: Thread): string {
  return `${threadName(thread)} · ${thread.composition} · ${thread.coneYieldM} m`;
}

/**
 * The label as it was written before CR-GOTC-06, ticket first ("160 Gramax · …"). Only ever
 * read, never written: templates and PLM exports already saved on someone's computer carry it,
 * and they must still import.
 */
export function formatLegacyThreadLabel(thread: Thread): string {
  return `${thread.ticket} ${thread.brand} · ${thread.composition} · ${thread.coneYieldM} m`;
}

// ---------------------------------------------------------------------------
// R5 — machine setup cones. No metres anywhere in this section.
// ---------------------------------------------------------------------------

/** An operation's own machine count — an integer of at least 1, defaulting to 1. */
function machinesOf(operation: Operation): number {
  return Number.isInteger(operation.machines) && (operation.machines as number) >= 1
    ? (operation.machines as number)
    : 1;
}

/**
 * CR-GOTC-04 R1 — the machines that stand in the sample room or on the line, per machine type,
 * in order of first use. SAMPLE_ROOM is one machine of each type however many operations use
 * it; PRODUCTION_LINE adds up every operation's own `machines`, because on a line each
 * operation has its own workstation.
 *
 * Unlike the cones, this does not wait for a seam length. A machine stands in the room whether
 * or not its seam has been measured yet — a PLM sheet imports with no seam lengths at all — so
 * every operation with a machine type counts. Operations without one have no machine to count.
 */
export function allocateMachines(
  operations: readonly Operation[],
  machineTypes: readonly MachineType[],
  mode: MachineSetupMode
): { allocation: MachineAllocation[]; totalMachines: number } {
  const machineTypeById = indexById(machineTypes);
  const byMachineType = new Map<string, MachineAllocation>();

  for (const operation of [...operations].sort((a, b) => a.sequence - b.sequence)) {
    const machineType = operation.machineTypeId ? machineTypeById.get(operation.machineTypeId) ?? null : null;
    if (!machineType) continue;

    const machines = mode === 'PRODUCTION_LINE' ? machinesOf(operation) : 1;
    const existing = byMachineType.get(machineType.id);
    if (existing) {
      existing.operationSequences.push(operation.sequence);
      if (mode === 'PRODUCTION_LINE') existing.machines += machines;
    } else {
      byMachineType.set(machineType.id, {
        machineTypeId: machineType.id,
        machineTypeName: machineType.name,
        machineTypeCode: machineType.code,
        machineTypeColour: machineType.colour,
        operationSequences: [operation.sequence],
        machines
      });
    }
  }

  const allocation = [...byMachineType.values()];
  return { allocation, totalMachines: allocation.reduce((sum, entry) => sum + entry.machines, 0) };
}

/**
 * SAMPLE_ROOM: one machine per machine type. The first layout an operation gives a machine
 * type is that machine's setup; a later operation that threads the same machine type
 * differently is a re-thread that adds only the cones the changed positions need (the slot
 * already carrying the right thread and colour needs nothing more); an operation that
 * returns to an earlier layout joins that earlier group and adds nothing. Totals per
 * (thread, colour) equal the threading floor `rollUpByThread` already computes.
 *
 * PRODUCTION_LINE: every operation with a machine type and seam > 0 is its own row — one
 * group per operation, not per layout, so the client can edit that operation's `machines`
 * inline — and needs `machines` (default 1) full sets of Σ count × threadsPerPosition.
 *
 * Operations with seam ≤ 0 or no machine type are ignored in both modes, the same guard the
 * threading floor uses: a machine that sews nothing is not standing on the line.
 */
export function machineSetup(
  operations: readonly Operation[],
  machineTypes: readonly MachineType[],
  threads: readonly Thread[],
  mode: MachineSetupMode
): MachineSetup {
  const machineTypeById = indexById(machineTypes);
  const threadById = indexById(threads);
  const ordered = [...operations].sort((a, b) => a.sequence - b.sequence);

  const totals = new Map<string, MachineSetupLine>();
  const addCones = (threadId: string, colour: string, cones: number): void => {
    if (cones <= 0) return;
    const thread = threadById.get(threadId);
    if (!thread) return;
    const key = `${threadId}|${colour}`;
    const existing = totals.get(key);
    if (existing) {
      existing.cones += cones;
    } else {
      totals.set(key, { key, threadId, colour, brand: thread.brand, ticket: thread.ticket, cones });
    }
  };

  const groups: MachineSetupGroup[] = [];

  if (mode === 'PRODUCTION_LINE') {
    for (const operation of ordered) {
      const machineType = operation.machineTypeId ? machineTypeById.get(operation.machineTypeId) ?? null : null;
      if (!machineType || !(operation.seamLengthCm > 0)) continue;

      const items: MachineSetupItem[] = [];
      for (const position of sortPositions(machineType)) {
        const threadId = operation.threads[position.id];
        const thread = threadId ? threadById.get(threadId) : undefined;
        if (!threadId || !thread) continue;
        items.push({
          position: position.position,
          threadId,
          brand: thread.brand,
          ticket: thread.ticket,
          colour: colourAt(operation, position),
          cones: position.count * threadsPerPosition(operation, position)
        });
      }

      const machines = machinesOf(operation);
      const cones = items.reduce((sum, item) => sum + item.cones, 0) * machines;

      groups.push({
        machineTypeId: machineType.id,
        machineTypeName: machineType.name,
        machineTypeCode: machineType.code,
        machineTypeColour: machineType.colour,
        operationId: operation.id,
        operationSequences: [operation.sequence],
        machines,
        rethread: false,
        items,
        cones
      });

      for (const item of items) addCones(item.threadId, item.colour, item.cones * machines);
    }
  } else {
    interface MachineState {
      /** The largest count × threadsPerPosition mounted so far, keyed by `positionId|threadId|colour`. */
      mounted: Map<string, number>;
      setups: Array<{ group: MachineSetupGroup; signature: string }>;
    }
    const byMachine = new Map<string, MachineState>();

    for (const operation of ordered) {
      const machineType = operation.machineTypeId ? machineTypeById.get(operation.machineTypeId) ?? null : null;
      if (!machineType || !(operation.seamLengthCm > 0)) continue;

      let machine = byMachine.get(machineType.id);
      if (!machine) {
        machine = { mounted: new Map<string, number>(), setups: [] };
        byMachine.set(machineType.id, machine);
      }

      const added: MachineSetupItem[] = [];
      const layout: string[] = [];

      for (const position of sortPositions(machineType)) {
        const threadId = operation.threads[position.id];
        const thread = threadId ? threadById.get(threadId) : undefined;
        if (!threadId || !thread) continue;

        const colour = colourAt(operation, position);
        const slotKey = `${position.id}|${threadId}|${colour}`;
        const need = position.count * threadsPerPosition(operation, position);
        layout.push(`${slotKey}:${need}`);

        const have = machine.mounted.get(slotKey) ?? 0;
        if (need > have) {
          machine.mounted.set(slotKey, need);
          added.push({
            position: position.position,
            threadId,
            brand: thread.brand,
            ticket: thread.ticket,
            colour,
            cones: need - have
          });
        }
      }

      const signature = layout.join(',');
      const same = machine.setups.find((setup) => setup.signature === signature);
      if (same) {
        same.group.operationSequences.push(operation.sequence);
      } else {
        const group: MachineSetupGroup = {
          machineTypeId: machineType.id,
          machineTypeName: machineType.name,
          machineTypeCode: machineType.code,
          machineTypeColour: machineType.colour,
          operationId: null,
          operationSequences: [operation.sequence],
          machines: 1,
          rethread: machine.setups.length > 0,
          items: added,
          cones: added.reduce((sum, item) => sum + item.cones, 0)
        };
        machine.setups.push({ group, signature });
        groups.push(group);
      }

      for (const item of added) addCones(item.threadId, item.colour, item.cones);
    }
  }

  const lines = [...totals.values()].sort((a, b) => b.cones - a.cones || a.key.localeCompare(b.key));
  return {
    mode,
    groups,
    lines,
    totalCones: lines.reduce((sum, line) => sum + line.cones, 0),
    ...allocateMachines(operations, machineTypes, mode)
  };
}

// ---------------------------------------------------------------------------
// The whole payload
// ---------------------------------------------------------------------------

export function buildCalculation(input: CalculationInput): Calculation {
  const machineTypeById = indexById(input.machineTypes);
  const operations = [...input.operations].sort((a, b) => a.sequence - b.sequence);

  const rollup = rollUpByThread(operations, input.machineTypes, input.threads);

  const setupMode = input.setupMode ?? 'SAMPLE_ROOM';
  const sampleRoom = machineSetup(operations, input.machineTypes, input.threads, 'SAMPLE_ROOM');
  const productionLine = machineSetup(operations, input.machineTypes, input.threads, 'PRODUCTION_LINE');

  /*
   * CR-GOTC-04 R2 — the floor under each thread's cones follows where the style is sewn.
   * SAMPLE_ROOM keeps the roll-up's own floor, which equals the sample-room setup by
   * construction (vector 22). PRODUCTION_LINE takes the production-line setup's cones for the
   * same `${threadId}|${colour}` key — every operation's machines threaded at once — and is never
   * the smaller of the two, since each operation adds at least what its slot already needed.
   */
  const productionFloor = new Map(productionLine.lines.map((line) => [line.key, line.cones]));
  const floorOf = (entry: ThreadRollupEntry): number =>
    setupMode === 'PRODUCTION_LINE' ? productionFloor.get(entry.key) ?? 0 : entry.threadingCones;

  const scaled = rollup.map((entry) => {
    const { metresOrder, metresWithWastage } = applyOrderScaling(
      entry.metresPerGarment,
      input.quantity,
      input.wastagePercent
    );
    return {
      entry,
      metresOrder,
      metresWithWastage,
      rawCones: rawConeCount(metresWithWastage, entry.thread.coneYieldM),
      threadingCones: floorOf(entry)
    };
  });

  const rounded = applyRounding(
    scaled.map((line) => line.rawCones),
    input.roundingMode,
    scaled.map((line) => line.threadingCones)
  );

  const threads: CalculationThread[] = scaled
    .map((line, position) => ({
      key: line.entry.key,
      threadId: line.entry.threadId,
      brand: line.entry.thread.brand,
      ticket: line.entry.thread.ticket,
      composition: line.entry.thread.composition,
      tex: line.entry.thread.tex ?? null,
      colour: line.entry.colour,
      coneYieldM: line.entry.thread.coneYieldM,
      metresPerGarment: roundTo(line.entry.metresPerGarment, 2),
      metresOrder: roundTo(line.metresOrder, 2),
      metresWithWastage: roundTo(line.metresWithWastage, 2),
      rawCones: roundTo(line.rawCones, 2),
      consumptionCones: ceilCones(line.rawCones),
      threadingCones: line.threadingCones,
      cones: rounded.cones[position] ?? 0,
      consumers: line.entry.consumers.map((consumer) => ({
        ...consumer,
        metres: roundTo(consumer.metres, 2)
      })),
      bodyParts: line.entry.bodyParts.map((part) => ({
        bodyPart: part.bodyPart,
        metresWithWastage: roundTo(
          applyOrderScaling(part.metresPerGarment, input.quantity, input.wastagePercent).metresWithWastage,
          2
        )
      }))
    }))
    .sort((a, b) => b.cones - a.cones || b.metresWithWastage - a.metresWithWastage);

  const incompleteOperations: IncompleteOperationRef[] = [];
  const machineTypesUsed: MachineTypeRef[] = [];
  const seenMachineTypes = new Set<string>();
  let machineChangeovers = 0;

  const operationRows: CalculationOperation[] = operations.map((operation, index) => {
    const machineType = operation.machineTypeId
      ? machineTypeById.get(operation.machineTypeId) ?? null
      : null;

    if (machineType && !seenMachineTypes.has(machineType.id)) {
      seenMachineTypes.add(machineType.id);
      machineTypesUsed.push({
        id: machineType.id,
        name: machineType.name,
        code: machineType.code,
        colour: machineType.colour
      });
    }

    const previous = operations[index - 1];
    if (previous && previous.machineTypeId !== operation.machineTypeId) {
      machineChangeovers += 1;
    }

    const complete = isOperationComplete(operation, machineType);
    if (!complete) {
      incompleteOperations.push({
        id: operation.id,
        sequence: operation.sequence,
        name: operation.name,
        completeness: operationCompleteness(operation, machineType)
      });
    }

    return {
      id: operation.id,
      sequence: operation.sequence,
      name: operation.name,
      operationMetres: roundTo(operationMetres(operation, machineType), 2),
      isComplete: complete,
      threadSummary: formatThreadSummary(operation, machineType, input.threads)
    };
  });

  const totalMetres = scaled.reduce((sum, line) => sum + line.metresWithWastage, 0);

  return {
    quantity: input.quantity,
    wastagePercent: input.wastagePercent,
    roundingMode: input.roundingMode,
    setupMode,
    totalMetres: roundTo(totalMetres, 2),
    totalCones: rounded.totalCones,
    threadCount: threads.length,
    operationCount: operations.length,
    machineChangeovers,
    machineTypesUsed,
    // CR-GOTC-03 R2 — order from the data entered so far. A position with no thread simply is
    // not in the roll-up yet; nothing is guessed for it. Only "nothing to buy at all" refuses.
    canCreateOrder: threads.some((thread) => thread.cones > 0),
    incompleteOperations,
    threads,
    operations: operationRows,
    machineSetup: { sampleRoom, productionLine }
  };
}

// ---------------------------------------------------------------------------
// CR-GOTC-02 R2 — thread stock: what was bought, and what was left at the end
// ---------------------------------------------------------------------------

/** One cone-order line that was actually bought — an Ordered or Completed order. */
export interface StockEntry {
  /** `${threadId}|${colour}` — the same pair every other roll-up groups by. */
  key: string;
  coneYieldM: number;
  /** Cones bought on this line (the snapshot's `cones`). */
  cones: number;
  /** Cones counted on the shelf when production closed; null while production runs. */
  remainingCones: number | null;
}

export interface StockTotals {
  key: string;
  orderLines: number;
  conesOrdered: number;
  /** Bought on orders whose production has not closed — nobody has counted them yet. */
  conesInProduction: number;
  /** Bought on closed orders and not left over. */
  conesUsed: number;
  /** Left over at the end of production, across every closed order. */
  conesAvailable: number;
  /**
   * `conesAvailable × coneYieldM`, line by line (a thread's yield can differ between two
   * snapshots). An upper bound: a part-used cone is counted as a fraction, not measured.
   */
  metresAvailable: number;
}

/**
 * One order line's count, either way round: a line is `cones` bought, split into what was used
 * and what was left. The count is clamped into `0..cones` — the service refuses an
 * out-of-range count on the way in; this keeps an old or hand-edited record honest.
 */
export function splitLineCount(
  cones: number,
  count: { remainingCones: number } | { usedCones: number }
): { remainingCones: number; usedCones: number } {
  const bought = Number.isFinite(cones) && cones > 0 ? cones : 0;
  const clamp = (value: number): number => Math.min(Math.max(Number.isFinite(value) ? value : 0, 0), bought);
  const remaining = 'remainingCones' in count ? clamp(count.remainingCones) : clamp(bought - count.usedCones);
  return { remainingCones: roundTo(remaining, 2), usedCones: roundTo(bought - remaining, 2) };
}

/**
 * Sums the stock register per (thread, colour). A line with no count yet is still in
 * production: its cones are bought but neither used nor available. A count larger than the
 * line bought is clamped — the service refuses one on the way in, this keeps an old or
 * hand-edited record from showing more cones on the shelf than were ever ordered.
 */
export function rollUpThreadStock(entries: readonly StockEntry[]): StockTotals[] {
  const byKey = new Map<string, StockTotals>();

  for (const entry of entries) {
    const totals = byKey.get(entry.key) ?? {
      key: entry.key,
      orderLines: 0,
      conesOrdered: 0,
      conesInProduction: 0,
      conesUsed: 0,
      conesAvailable: 0,
      metresAvailable: 0
    };

    const cones = Number.isFinite(entry.cones) && entry.cones > 0 ? entry.cones : 0;
    totals.orderLines += 1;
    totals.conesOrdered += cones;

    if (entry.remainingCones === null || !Number.isFinite(entry.remainingCones)) {
      totals.conesInProduction += cones;
    } else {
      const split = splitLineCount(cones, { remainingCones: entry.remainingCones });
      totals.conesAvailable += split.remainingCones;
      totals.conesUsed += split.usedCones;
      totals.metresAvailable +=
        split.remainingCones * (Number.isFinite(entry.coneYieldM) ? entry.coneYieldM : 0);
    }

    byKey.set(entry.key, totals);
  }

  // Counts can be fractional (2.5 cones left), so every sum is rounded for transport only.
  return [...byKey.values()].map((totals) => ({
    ...totals,
    conesOrdered: roundTo(totals.conesOrdered, 2),
    conesInProduction: roundTo(totals.conesInProduction, 2),
    conesUsed: roundTo(totals.conesUsed, 2),
    conesAvailable: roundTo(totals.conesAvailable, 2),
    metresAvailable: roundTo(totals.metresAvailable, 2)
  }));
}
