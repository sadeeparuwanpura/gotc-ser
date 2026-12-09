import { Types } from 'mongoose';
import { POSITION_SORT_ORDER, type PositionName } from '../constants/domain';
import { MachineTypeModel } from '../models/machine-type.model';
import { OperationModel, type OperationDocument } from '../models/operation.model';
import { ThreadModel } from '../models/thread.model';
import { sessionOption, withTransaction } from '../utils/transaction';

/**
 * CR-GOTC-01, R4 — colour moved off the thread library and onto the operation (`colourCode` /
 * `colourOverrides`). Before this ran, `threads` was unique on `{ brand, ticket, colour }`;
 * two thread documents that only differed by colour are now one entry, so this:
 *
 *   1. Groups every thread document by `{ brand, ticket, composition, coneYieldM }` — the new
 *      unique key — reading the `colour` field straight off the collection, since the
 *      Mongoose schema no longer declares it.
 *   2. Within a group with more than one member, keeps a survivor (the one used by the most
 *      operations, oldest first on a tie) and rewrites every operation's `threads` map to
 *      point at it.
 *   3. For every operation touched, works out what each position's thread *used* to be
 *      coloured and sets `colourCode` to the colour on the most positions (the operation's
 *      own NEEDLE position breaks a tie, else whichever position sorts first), storing every
 *      other position's colour as a `colourOverride`.
 *   4. Deletes the merged (non-survivor) threads and `$unset`s `colour` off the survivors.
 *   5. Drops the old `brand_1_ticket_1_colour_1` index and syncs the new one.
 *
 * Cone orders are snapshots and are never touched.
 */

export interface ThreadGroupPriceConflict {
  brand: string;
  ticket: number;
  composition: string;
  coneYieldM: number;
  /** The unit prices that disagreed within the group — the survivor keeps its own. */
  prices: number[];
}

export interface MigrationReport {
  /** Distinct `{ brand, ticket, composition, coneYieldM }` groups found among the threads. */
  groups: number;
  /** Thread documents deleted because another thread in their group survived in their place. */
  merged: number;
  /** Operations whose `threads` map, `colourCode` or `colourOverrides` changed. */
  operationsUpdated: number;
  priceConflicts: ThreadGroupPriceConflict[];
  dryRun: boolean;
}

/** The pre-migration shape, read off the raw collection because the schema has moved on. */
interface LegacyThread {
  id: Types.ObjectId;
  brand: string;
  ticket: number;
  composition: string;
  colour: string;
  coneYieldM: number;
  unitPrice: number;
  active: boolean;
  createdAt: Date;
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function asNumber(value: unknown): number {
  return typeof value === 'number' ? value : 0;
}

async function readLegacyThreads(): Promise<LegacyThread[]> {
  const raw = await ThreadModel.collection.find({}).toArray();
  return raw.map((doc) => ({
    id: doc._id,
    brand: asString(doc.brand),
    ticket: asNumber(doc.ticket),
    composition: asString(doc.composition),
    // The field this migration exists to retire — not in the Mongoose schema any more.
    colour: asString((doc as { colour?: unknown }).colour).trim().toUpperCase() || 'WHITE',
    coneYieldM: asNumber(doc.coneYieldM),
    unitPrice: asNumber(doc.unitPrice),
    active: doc.active === true,
    createdAt: doc.createdAt instanceof Date ? doc.createdAt : new Date(0)
  }));
}

function groupKey(thread: LegacyThread): string {
  return `${thread.brand}|${thread.ticket}|${thread.composition}|${thread.coneYieldM}`;
}

interface PositionColour {
  positionId: string;
  position: PositionName;
  colour: string;
}

/**
 * The colour on the most positions wins; the operation's own NEEDLE position breaks a tie,
 * then whichever position sorts first (CALCULATIONS.md's loopers-first order).
 */
function pickColourCode(positions: readonly PositionColour[]): {
  colourCode: string;
  overrides: Array<{ positionId: string; colour: string }>;
} {
  if (positions.length === 0) {
    return { colourCode: '', overrides: [] };
  }

  const counts = new Map<string, number>();
  for (const entry of positions) {
    counts.set(entry.colour, (counts.get(entry.colour) ?? 0) + 1);
  }
  const maxCount = Math.max(...counts.values());
  const candidates = new Set([...counts.entries()].filter(([, count]) => count === maxCount).map(([colour]) => colour));

  let colourCode = positions[0]?.colour ?? '';
  if (candidates.size === 1) {
    colourCode = [...candidates][0] ?? colourCode;
  } else {
    const needle = positions.find((entry) => entry.position === 'NEEDLE' && candidates.has(entry.colour));
    if (needle) {
      colourCode = needle.colour;
    } else {
      const bySortOrder = [...positions]
        .filter((entry) => candidates.has(entry.colour))
        .sort((a, b) => POSITION_SORT_ORDER[a.position] - POSITION_SORT_ORDER[b.position]);
      colourCode = bySortOrder[0]?.colour ?? colourCode;
    }
  }

  const overrides = positions
    .filter((entry) => entry.colour !== colourCode)
    .map((entry) => ({ positionId: entry.positionId, colour: entry.colour }));

  return { colourCode, overrides };
}

export async function migrateThreadColour(options: { dryRun: boolean }): Promise<MigrationReport> {
  const { dryRun } = options;

  const [legacyThreads, operations, machineTypes] = await Promise.all([
    readLegacyThreads(),
    OperationModel.find(),
    MachineTypeModel.find()
  ]);

  const positionNamesByMachineType = new Map<string, Map<string, PositionName>>();
  for (const machineType of machineTypes) {
    const positions = new Map<string, PositionName>();
    for (const position of machineType.positions) {
      positions.set(position._id.toHexString(), position.position);
    }
    positionNamesByMachineType.set(machineType._id.toHexString(), positions);
  }

  // How many distinct operations use each thread — the survivor is the one more work
  // depends on, same convention as the thread library's own usage column.
  const operationsByThread = new Map<string, Set<string>>();
  for (const operation of operations) {
    const operationId = operation._id.toHexString();
    operation.threads.forEach((threadId) => {
      const key = threadId.toHexString();
      const set = operationsByThread.get(key) ?? new Set<string>();
      set.add(operationId);
      operationsByThread.set(key, set);
    });
  }

  const groups = new Map<string, LegacyThread[]>();
  for (const thread of legacyThreads) {
    const key = groupKey(thread);
    const members = groups.get(key) ?? [];
    members.push(thread);
    groups.set(key, members);
  }

  const legacyColourById = new Map(legacyThreads.map((thread) => [thread.id.toHexString(), thread.colour]));
  const survivorById = new Map<string, Types.ObjectId>();
  const toDelete: Types.ObjectId[] = [];
  const priceConflicts: ThreadGroupPriceConflict[] = [];
  let merged = 0;

  for (const members of groups.values()) {
    if (members.length <= 1) continue;

    const sorted = [...members].sort((a, b) => {
      const usageA = operationsByThread.get(a.id.toHexString())?.size ?? 0;
      const usageB = operationsByThread.get(b.id.toHexString())?.size ?? 0;
      if (usageB !== usageA) return usageB - usageA; // most-used first
      return a.createdAt.getTime() - b.createdAt.getTime(); // oldest first on a tie
    });
    const survivor = sorted[0];
    if (!survivor) continue;

    for (const member of members) {
      survivorById.set(member.id.toHexString(), survivor.id);
      if (!member.id.equals(survivor.id)) {
        merged += 1;
        toDelete.push(member.id);
      }
    }

    const prices = [...new Set(members.map((member) => member.unitPrice))];
    if (prices.length > 1) {
      const sample = members[0];
      if (sample) {
        priceConflicts.push({
          brand: sample.brand,
          ticket: sample.ticket,
          composition: sample.composition,
          coneYieldM: sample.coneYieldM,
          prices
        });
      }
    }
  }

  interface PendingOperationUpdate {
    operation: OperationDocument;
    threadRewrites: Array<{ positionId: string; threadId: Types.ObjectId }>;
    colourCode: string;
    overrides: Array<{ positionId: string; colour: string }>;
  }

  const pending: PendingOperationUpdate[] = [];

  for (const operation of operations) {
    const positionNames = operation.machineType
      ? positionNamesByMachineType.get(operation.machineType.toString())
      : undefined;

    const positionColours: PositionColour[] = [];
    const threadRewrites: Array<{ positionId: string; threadId: Types.ObjectId }> = [];

    operation.threads.forEach((threadId, positionId) => {
      const hex = threadId.toHexString();
      const colour = legacyColourById.get(hex) ?? '';
      const positionName = positionNames?.get(positionId);
      if (positionName) {
        positionColours.push({ positionId, position: positionName, colour });
      }

      const survivorId = survivorById.get(hex);
      if (survivorId && !survivorId.equals(threadId)) {
        threadRewrites.push({ positionId, threadId: survivorId });
      }
    });

    const { colourCode, overrides } = pickColourCode(positionColours);
    const colourCodeChanged = operation.colourCode !== colourCode;
    const overridesChanged = overrides.length > 0;

    if (threadRewrites.length === 0 && !colourCodeChanged && !overridesChanged) continue;

    pending.push({ operation, threadRewrites, colourCode, overrides });
  }

  if (!dryRun) {
    await withTransaction(async (session) => {
      for (const update of pending) {
        for (const rewrite of update.threadRewrites) {
          update.operation.threads.set(rewrite.positionId, rewrite.threadId);
        }
        if (update.threadRewrites.length > 0) update.operation.markModified('threads');

        update.operation.colourCode = update.colourCode;
        for (const override of update.overrides) {
          update.operation.colourOverrides.set(override.positionId, override.colour);
        }
        if (update.overrides.length > 0) update.operation.markModified('colourOverrides');

        await update.operation.save(sessionOption(session));
      }

      if (toDelete.length > 0) {
        await ThreadModel.deleteMany({ _id: { $in: toDelete } }, sessionOption(session));
      }

      // Every surviving thread loses the field, merged or not.
      const survivingIds = legacyThreads
        .map((thread) => thread.id)
        .filter((id) => !toDelete.some((deleted) => deleted.equals(id)));
      await ThreadModel.collection.updateMany(
        { _id: { $in: survivingIds } },
        { $unset: { colour: '' } },
        sessionOption(session)
      );
    });

    // Index management is not allowed inside a multi-document transaction.
    const existingIndexes = await ThreadModel.collection.indexes();
    if (existingIndexes.some((index) => index.name === 'brand_1_ticket_1_colour_1')) {
      await ThreadModel.collection.dropIndex('brand_1_ticket_1_colour_1');
    }
    await ThreadModel.syncIndexes();
  }

  return {
    groups: groups.size,
    merged,
    operationsUpdated: pending.length,
    priceConflicts,
    dryRun
  };
}
