import { MachineTypeModel } from '../models/machine-type.model';
import { OperationModel, type OperationDocument } from '../models/operation.model';
import { TexCountModel } from '../models/tex-count.model';
import { ThreadModel } from '../models/thread.model';
import { GarmentModel, type GarmentDocument } from '../models/garment.model';
import {
  bodyPartOrder,
  buildCalculation,
  formatPositionSpecs,
  rollUpByThread,
  type Calculation,
  type MachineType as DomainMachineType,
  type Operation as DomainOperation,
  type Thread as DomainThread
} from '../domain/threadCalculation';
import type { OrderRowDTO } from '../dto/api-types';
import type { MachineSetupMode, RoundingMode } from '../constants/domain';
import { HttpError } from '../utils/http-error';

/**
 * Translates Mongoose documents into the plain shapes the domain module works with.
 * Nothing here does arithmetic — that all lives in `domain/threadCalculation.ts`.
 */

export interface CalculationContext {
  garment: GarmentDocument;
  operations: OperationDocument[];
  domainOperations: DomainOperation[];
  machineTypes: DomainMachineType[];
  threads: DomainThread[];
}

export function toDomainOperation(operation: OperationDocument): DomainOperation {
  const threads: Record<string, string> = {};
  operation.threads.forEach((threadId, positionId) => {
    threads[positionId] = threadId.toString();
  });

  const colourOverrides: Record<string, string> = {};
  operation.colourOverrides.forEach((colour, positionId) => {
    colourOverrides[positionId] = colour;
  });

  const threadsPerPosition: Record<string, number> = {};
  operation.threadsPerPosition.forEach((count, positionId) => {
    threadsPerPosition[positionId] = count;
  });

  return {
    id: operation._id.toHexString(),
    sequence: operation.sequence,
    name: operation.name,
    machineTypeId: operation.machineType ? operation.machineType.toString() : null,
    seamLengthCm: operation.seamLengthCm,
    threads,
    colourCode: operation.colourCode,
    colourOverrides,
    threadsPerPosition,
    machines: operation.machines,
    notes: operation.notes,
    section: operation.section ?? ''
  };
}

export async function loadMasterData(): Promise<{
  machineTypes: DomainMachineType[];
  threads: DomainThread[];
}> {
  const [machineTypes, threads, texCounts] = await Promise.all([
    MachineTypeModel.find(),
    ThreadModel.find(),
    TexCountModel.find().select('tex')
  ]);
  const texById = new Map(texCounts.map((texCount) => [texCount._id.toHexString(), texCount.tex]));

  return {
    machineTypes: machineTypes.map((machineType) => ({
      id: machineType._id.toHexString(),
      name: machineType.name,
      code: machineType.code,
      colour: machineType.colour,
      positions: machineType.positions.map((position) => ({
        id: position._id.toHexString(),
        position: position.position,
        count: position.count,
        consumptionRatio: position.consumptionRatio
      }))
    })),
    threads: threads.map((thread) => ({
      id: thread._id.toHexString(),
      brand: thread.brand,
      ticket: thread.ticket,
      composition: thread.composition,
      coneYieldM: thread.coneYieldM,
      tex: thread.texCount ? texById.get(thread.texCount.toHexString()) ?? null : null
    }))
  };
}

export async function loadContext(garmentId: string): Promise<CalculationContext> {
  const garment = await GarmentModel.findById(garmentId);
  if (!garment) {
    throw HttpError.notFound('That garment does not exist.');
  }

  const [operations, master] = await Promise.all([
    OperationModel.find({ garment: garment._id }).sort({ sequence: 1 }),
    loadMasterData()
  ]);

  return {
    garment,
    operations,
    domainOperations: operations.map(toDomainOperation),
    machineTypes: master.machineTypes,
    threads: master.threads
  };
}

export interface CalculationOverrides {
  quantity?: number;
  wastagePercent?: number;
  roundingMode?: RoundingMode;
  /** CR-GOTC-04 R2 — whose machines the threading floor counts. SAMPLE_ROOM when absent. */
  setupMode?: MachineSetupMode;
}

export function calculateFromContext(
  context: CalculationContext,
  overrides: CalculationOverrides = {}
): Calculation {
  return buildCalculation({
    operations: context.domainOperations,
    machineTypes: context.machineTypes,
    threads: context.threads,
    quantity: overrides.quantity ?? context.garment.orderQuantity,
    wastagePercent: overrides.wastagePercent ?? context.garment.wastagePercent,
    roundingMode: overrides.roundingMode ?? 'PER_THREAD',
    setupMode: overrides.setupMode ?? 'SAMPLE_ROOM'
  });
}

export async function calculateForGarment(
  garmentId: string,
  overrides: CalculationOverrides = {}
): Promise<Calculation> {
  return calculateFromContext(await loadContext(garmentId), overrides);
}

/**
 * The figures the garment screen opens on: the production thread requirement (CR-GOTC-04 R2),
 * each thread rounded up on its own. Every list that shows a style's cones uses these, so the
 * library, the garment screen and the thread summary agree.
 */
const GARMENT_SCREEN_OPTIONS = {
  roundingMode: 'PER_THREAD',
  setupMode: 'PRODUCTION_LINE'
} as const satisfies CalculationOverrides;

export interface GarmentFigures {
  operations: DomainOperation[];
  calculation: Calculation;
}

/** Costs a page of garments in two queries, keyed by garment id — never one query per style. */
export async function calculateGarments(
  garments: readonly GarmentDocument[]
): Promise<Map<string, GarmentFigures>> {
  const [operations, master] = await Promise.all([
    OperationModel.find({ garment: { $in: garments.map((garment) => garment._id) } }).sort({ sequence: 1 }),
    loadMasterData()
  ]);

  const byGarment = new Map<string, DomainOperation[]>();
  for (const operation of operations) {
    const key = operation.garment.toString();
    const list = byGarment.get(key) ?? [];
    list.push(toDomainOperation(operation));
    byGarment.set(key, list);
  }

  return new Map(
    garments.map((garment) => {
      const id = garment._id.toHexString();
      const garmentOperations = byGarment.get(id) ?? [];
      return [
        id,
        {
          operations: garmentOperations,
          calculation: buildCalculation({
            operations: garmentOperations,
            machineTypes: master.machineTypes,
            threads: master.threads,
            quantity: garment.orderQuantity,
            wastagePercent: garment.wastagePercent,
            ...GARMENT_SCREEN_OPTIONS
          })
        }
      ];
    })
  );
}

export interface BreakdownBodyParts {
  /** Every body part of the style, in breakdown order. */
  order: string[];
  /** The named body parts each `${threadId}|${colour}` sews. */
  byThread: Map<string, string[]>;
}

/**
 * CR-GOTC-07 R2 — which body parts each thread of a style sews, by its breakdown as it stands
 * now. Empty when the style has no operations left, never a refusal: its orders still open.
 */
export async function loadBreakdownBodyParts(garmentId: string): Promise<BreakdownBodyParts> {
  const [documents, master] = await Promise.all([
    OperationModel.find({ garment: garmentId }).sort({ sequence: 1 }),
    loadMasterData()
  ]);
  const operations = documents.map(toDomainOperation);
  return {
    order: bodyPartOrder(operations),
    byThread: new Map(
      rollUpByThread(operations, master.machineTypes, master.threads).map((entry) => [
        entry.key,
        entry.bodyParts.map((part) => part.bodyPart).filter((bodyPart) => bodyPart !== '')
      ])
    )
  };
}

/**
 * The per-operation rows the printed cone order freezes. The column count of the sheet is
 * the widest row's cell count; shorter rows get empty cells at render time.
 *
 * R4 — new orders carry the colour code on every cell (`withCode: true`), because the floor
 * now needs it to pull the right shade off the rack. Existing order snapshots were written
 * without it and are never rebuilt — see NOTES.md §CR-GOTC-01.
 */
export function buildOrderRows(context: CalculationContext): OrderRowDTO[] {
  const machineTypeById = new Map(context.machineTypes.map((machine) => [machine.id, machine]));

  return context.domainOperations.map((operation) => {
    const machineType = operation.machineTypeId
      ? machineTypeById.get(operation.machineTypeId) ?? null
      : null;
    return {
      sequence: operation.sequence,
      name: operation.name,
      machineName: machineType?.name ?? '',
      machines: operation.machines ?? 1,
      cells: formatPositionSpecs(operation, machineType, context.threads, { upper: true, withCode: true })
    };
  });
}
