import { Types, type ClientSession } from 'mongoose';
import { GarmentModel } from '../models/garment.model';
import { OperationModel, type OperationDocument } from '../models/operation.model';
import { ThreadModel } from '../models/thread.model';
import {
  colourAt,
  distinctThreadCodes,
  formatPositionSpecs,
  formatThreadSummary,
  isOperationComplete,
  operationCompleteness,
  operationMetres,
  positionMetres,
  roundTo,
  sortPositions,
  threadsPerPosition as threadsPerPositionAt,
  type MachineType as DomainMachineType,
  type Thread as DomainThread
} from '../domain/threadCalculation';
import type { OperationDTO, OperationPlmDTO } from '../dto/api-types';
import { PLM_SPEC_FIELDS, type PlmSpecField } from '../constants/domain';
import { HttpError } from '../utils/http-error';
import { sessionOption, withTransaction } from '../utils/transaction';
import { loadMasterData, toDomainOperation } from './calculation.service';
import type {
  CreateOperationBody,
  ReorderOperationsBody,
  UpdateOperationBody,
  UpdateOperationThreadBody
} from '../schemas/operation.schema';

interface MasterData {
  machineTypes: DomainMachineType[];
  threads: DomainThread[];
}

function toDTO(operation: OperationDocument, master: MasterData): OperationDTO {
  const domain = toDomainOperation(operation);
  const machineType = domain.machineTypeId
    ? master.machineTypes.find((candidate) => candidate.id === domain.machineTypeId) ?? null
    : null;

  return {
    id: domain.id,
    garmentId: operation.garment.toString(),
    sequence: domain.sequence,
    name: domain.name,
    machineTypeId: machineType?.id ?? null,
    machineTypeName: machineType?.name ?? null,
    machineTypeCode: machineType?.code ?? null,
    machineTypeColour: machineType?.colour ?? null,
    seamLengthCm: domain.seamLengthCm,
    colourCode: domain.colourCode ?? '',
    machines: domain.machines ?? 1,
    notes: operation.notes,
    isComplete: isOperationComplete(domain, machineType),
    completeness: operationCompleteness(domain, machineType),
    operationMetres: roundTo(operationMetres(domain, machineType), 2),
    threadSummary: formatThreadSummary(domain, machineType, master.threads),
    /*
     * The printed cells for the operation breakdown, from the same formatter the cone order
     * uses — so the two documents can never describe a position differently.
     *
     * `withCode` appends the position's effective colour: `LOOPER - 2 - SURFILOR 120 -
     * C9573`. The breakdown is the sheet the floor works from, and the colour is what they
     * pull a cone by, so it carries it; the cone order's older snapshot rows are untouched.
     *
     * An unassigned position still formats as "—" with no code, which is why this does not
     * make the breakdown depend on thread data: it prints while assignment is incomplete.
     */
    threadCells: formatPositionSpecs(domain, machineType, master.threads, {
      upper: true,
      withCode: true
    }),
    /*
     * The effective colours for the operations table's own column. Derived from the same
     * position entries as the two strings above, so a colour can never appear on one surface
     * and not another — and de-duplicated, because two positions on one colour is one cone.
     */
    threadCodes: distinctThreadCodes(domain, machineType, master.threads),
    positions: sortPositions(machineType).map((position) => {
      const tpp = threadsPerPositionAt(domain, position);
      const override = domain.colourOverrides?.[position.id];
      return {
        id: position.id,
        position: position.position,
        count: position.count,
        consumptionRatio: position.consumptionRatio,
        threadId: domain.threads[position.id] ?? null,
        threadsPerPosition: tpp,
        colour: colourAt(domain, position),
        colourOverride: override ?? null,
        metresPerGarment: roundTo(
          positionMetres(domain.seamLengthCm, position.consumptionRatio, position.count, tpp),
          2
        ),
        mountedCones: position.count * tpp
      };
    }),
    section: operation.section ?? '',
    plm: toPlmDTO(operation)
  };
}

/** CR-GOTC-02 R3 — the PLM spec as stored, field by field so the DTO never leaks Mongoose. */
function toPlmDTO(operation: OperationDocument): OperationPlmDTO | null {
  const plm = operation.plm;
  if (!plm) return null;
  const fields = Object.fromEntries(
    PLM_SPEC_FIELDS.map((field) => [field, plm[field] ?? ''])
  ) as Record<PlmSpecField, string>;
  return { ...fields, criticalOperation: Boolean(plm.criticalOperation) };
}

async function requireGarmentId(garmentId: string): Promise<Types.ObjectId> {
  const garment = await GarmentModel.findById(garmentId).select('_id');
  if (!garment) {
    throw HttpError.notFound('That garment does not exist.');
  }
  return garment._id;
}

async function requireOperation(id: string): Promise<OperationDocument> {
  const operation = await OperationModel.findById(id);
  if (!operation) {
    throw HttpError.notFound('That operation does not exist.');
  }
  return operation;
}

export async function listOperations(garmentId: string): Promise<OperationDTO[]> {
  const id = await requireGarmentId(garmentId);
  const [operations, master] = await Promise.all([
    OperationModel.find({ garment: id }).sort({ sequence: 1 }),
    loadMasterData()
  ]);
  return operations.map((operation) => toDTO(operation, master));
}

export async function createOperation(
  garmentId: string,
  body: CreateOperationBody
): Promise<OperationDTO> {
  const id = await requireGarmentId(garmentId);

  const last = await OperationModel.findOne({ garment: id }).sort({ sequence: -1 }).select('sequence');
  const sequence = (last?.sequence ?? 0) + 1;

  const operation = await OperationModel.create({
    garment: id,
    sequence,
    name: body.name ?? '',
    machineType: body.machineTypeId ? new Types.ObjectId(body.machineTypeId) : null,
    seamLengthCm: body.seamLengthCm ?? 0,
    notes: body.notes ?? ''
  });

  return toDTO(operation, await loadMasterData());
}

export async function updateOperation(id: string, body: UpdateOperationBody): Promise<OperationDTO> {
  const operation = await requireOperation(id);

  if (body.machineTypeId !== undefined) {
    const next = body.machineTypeId ? new Types.ObjectId(body.machineTypeId) : null;
    const changed = String(operation.machineType ?? '') !== String(next ?? '');
    if (changed) {
      operation.machineType = next;
      // The new machine's positions are different ones, so the old assignments are void.
      // `colourCode` and `machines` are the operation's own, not the machine's, so they stay.
      operation.threads = new Map();
      operation.colourOverrides = new Map();
      operation.threadsPerPosition = new Map();
    }
  }

  if (body.name !== undefined) operation.name = body.name;
  if (body.seamLengthCm !== undefined) operation.seamLengthCm = body.seamLengthCm;
  if (body.colourCode !== undefined) operation.colourCode = body.colourCode;
  if (body.machines !== undefined) operation.machines = body.machines;
  if (body.notes !== undefined) operation.notes = body.notes;
  if (body.section !== undefined) operation.section = body.section;

  await operation.save();
  return toDTO(operation, await loadMasterData());
}

/**
 * One position at a time, matching the select in the expanded thread panel. `threadId`,
 * `threadsPerPosition` (R1) and `colour` (R4) are independent — the schema's refine already
 * guarantees at least one is present.
 */
export async function updateOperationThread(
  id: string,
  body: UpdateOperationThreadBody
): Promise<OperationDTO> {
  const operation = await requireOperation(id);
  const master = await loadMasterData();

  const machineType = operation.machineType
    ? master.machineTypes.find((candidate) => candidate.id === operation.machineType?.toString()) ?? null
    : null;

  if (!machineType) {
    throw HttpError.validation('Pick a machine type before assigning threads.');
  }
  const position = machineType.positions.find((candidate) => candidate.id === body.positionId);
  if (!position) {
    throw HttpError.notFound('That thread position does not belong to this operation’s machine type.');
  }

  if (body.threadsPerPosition === 2 && position.position === 'BOBBIN') {
    throw HttpError.validation('A bobbin always carries one thread.');
  }

  if (body.threadId !== undefined) {
    if (body.threadId === null) {
      operation.threads.delete(body.positionId);
    } else {
      const thread = await ThreadModel.exists({ _id: new Types.ObjectId(body.threadId) });
      if (!thread) {
        throw HttpError.notFound('That thread does not exist.');
      }
      operation.threads.set(body.positionId, new Types.ObjectId(body.threadId));
    }
    operation.markModified('threads');
  }

  if (body.threadsPerPosition !== undefined) {
    if (body.threadsPerPosition === 2) {
      operation.threadsPerPosition.set(body.positionId, 2);
    } else {
      operation.threadsPerPosition.delete(body.positionId);
    }
    operation.markModified('threadsPerPosition');
  }

  if (body.colour !== undefined) {
    if (body.colour === null || body.colour === '') {
      operation.colourOverrides.delete(body.positionId);
    } else {
      operation.colourOverrides.set(body.positionId, body.colour);
    }
    operation.markModified('colourOverrides');
  }

  await operation.save();
  return toDTO(operation, master);
}

/**
 * Rewrites every sequence in one transaction. Sequences pass through a negative offset
 * first so the unique { garment, sequence } index never sees a collision mid-flight.
 */
async function renumber(
  garmentId: Types.ObjectId,
  orderedIds: Types.ObjectId[],
  session?: ClientSession
): Promise<void> {
  if (orderedIds.length === 0) return;

  const toNegative = orderedIds.map((id, index) => ({
    updateOne: { filter: { _id: id, garment: garmentId }, update: { $set: { sequence: -(index + 1) } } }
  }));
  const toFinal = orderedIds.map((id, index) => ({
    updateOne: { filter: { _id: id, garment: garmentId }, update: { $set: { sequence: index + 1 } } }
  }));

  await OperationModel.bulkWrite(toNegative, { ordered: true, ...sessionOption(session) });
  await OperationModel.bulkWrite(toFinal, { ordered: true, ...sessionOption(session) });
}

export async function reorderOperations(
  garmentId: string,
  body: ReorderOperationsBody
): Promise<OperationDTO[]> {
  const id = await requireGarmentId(garmentId);

  const existing = await OperationModel.find({ garment: id }).select('_id');
  const existingIds = new Set(existing.map((operation) => operation._id.toHexString()));
  const requestedIds = body.orderedIds;

  if (new Set(requestedIds).size !== requestedIds.length) {
    throw HttpError.validation('The reorder list contains the same operation twice.');
  }
  if (requestedIds.length !== existingIds.size) {
    throw HttpError.validation('Send every operation of this garment, in the new order.');
  }
  for (const operationId of requestedIds) {
    if (!existingIds.has(operationId)) {
      throw HttpError.validation('The reorder list names an operation that is not on this garment.');
    }
  }

  await withTransaction((session) =>
    renumber(
      id,
      requestedIds.map((operationId) => new Types.ObjectId(operationId)),
      session
    )
  );

  return listOperations(garmentId);
}

export async function deleteOperation(id: string): Promise<void> {
  const operation = await requireOperation(id);
  const garmentId = operation.garment;

  await withTransaction(async (session) => {
    await OperationModel.deleteOne({ _id: operation._id }, sessionOption(session));

    const remaining = await OperationModel.find({ garment: garmentId })
      .sort({ sequence: 1 })
      .select('_id')
      .session(session ?? null);

    await renumber(
      garmentId,
      remaining.map((entry) => entry._id),
      session
    );
  });
}
