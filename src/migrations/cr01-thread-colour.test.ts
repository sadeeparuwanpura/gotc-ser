import mongoose, { Types } from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MachineTypeModel, type MachineTypeDocument } from '../models/machine-type.model';
import { OperationModel } from '../models/operation.model';
import { ThreadModel } from '../models/thread.model';
import { migrateThreadColour } from './cr01-thread-colour';

/**
 * Exercises the migration against an in-memory single-node replica set, the same way
 * `src/test/harness.ts` does, because the write phase runs inside `withTransaction`.
 *
 * Legacy threads are inserted through the native collection, not `ThreadModel.create`,
 * because the Mongoose schema no longer declares `colour` and would silently drop it —
 * exactly the gap this migration reads straight off the collection to close.
 */

let replicaSet: MongoMemoryReplSet;

async function insertLegacyThread(fields: {
  brand: string;
  ticket: number;
  composition: string;
  colour: string;
  coneYieldM: number;
  unitPrice: number;
  active?: boolean;
  createdAt: Date;
}): Promise<Types.ObjectId> {
  const _id = new Types.ObjectId();
  await ThreadModel.collection.insertOne({
    _id,
    brand: fields.brand,
    ticket: fields.ticket,
    composition: fields.composition,
    colour: fields.colour,
    coneYieldM: fields.coneYieldM,
    unitPrice: fields.unitPrice,
    active: fields.active ?? true,
    createdAt: fields.createdAt,
    updatedAt: fields.createdAt
  });
  return _id;
}

async function createOverlock(): Promise<MachineTypeDocument> {
  return MachineTypeModel.create({
    name: 'Four Thread Overlock',
    code: 'OL-4',
    colour: '#2F5BD0',
    positions: [
      { position: 'NEEDLE', count: 2, consumptionRatio: 4.0 },
      { position: 'UPPER_LOOPER', count: 1, consumptionRatio: 6.0 },
      { position: 'LOWER_LOOPER', count: 1, consumptionRatio: 6.0 }
    ]
  });
}

beforeAll(async () => {
  replicaSet = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
  // No auto-created indexes: the fixtures below insert the legacy, pre-migration shape —
  // including the duplicate-by-colour rows the new unique index would otherwise refuse —
  // and the migration itself is what is responsible for building the new index.
  await mongoose.connect(replicaSet.getUri('gotc-migration-test'), { autoIndex: false });
}, 120_000);

afterAll(async () => {
  await mongoose.disconnect();
  await replicaSet.stop();
});

beforeEach(async () => {
  await Promise.all([
    ThreadModel.deleteMany({}),
    MachineTypeModel.deleteMany({}),
    OperationModel.deleteMany({})
  ]);

  // A previous test's migration (or the fixture below, for the index test) may have left an
  // index behind. Each test starts from a clean, pre-migration slate.
  const indexes = await ThreadModel.collection.indexes().catch(() => []);
  for (const index of indexes) {
    if (index.name && index.name !== '_id_') {
      await ThreadModel.collection.dropIndex(index.name);
    }
  }
});

describe('migrateThreadColour', () => {
  it('dry run reports what would change without writing anything', async () => {
    const overlock = await createOverlock();
    const needlePosition = overlock.positions.find((position) => position.position === 'NEEDLE');
    if (!needlePosition) throw new Error('fixture missing NEEDLE position');

    const gramaxWhite = await insertLegacyThread({
      brand: 'Gramax',
      ticket: 160,
      composition: 'Spun polyester',
      colour: 'White',
      coneYieldM: 5000,
      unitPrice: 2.4,
      createdAt: new Date('2026-01-01')
    });

    const operation = await OperationModel.create({
      garment: new Types.ObjectId(),
      sequence: 1,
      name: 'Join the shoulder',
      machineType: overlock._id,
      seamLengthCm: 42,
      threads: new Map([[needlePosition._id.toHexString(), gramaxWhite]])
    });

    const report = await migrateThreadColour({ dryRun: true });
    expect(report.dryRun).toBe(true);
    expect(report.operationsUpdated).toBe(1);

    const untouchedThread = await ThreadModel.collection.findOne({ _id: gramaxWhite });
    expect(untouchedThread?.colour).toBe('White');

    const untouchedOperation = await OperationModel.findById(operation._id);
    expect(untouchedOperation?.colourCode).toBe('');
  });

  it('merges duplicate colours onto the most-used survivor and migrates the colour onto the operation', async () => {
    const overlock = await createOverlock();
    const needle = overlock.positions.find((p) => p.position === 'NEEDLE');
    const upperLooper = overlock.positions.find((p) => p.position === 'UPPER_LOOPER');
    const lowerLooper = overlock.positions.find((p) => p.position === 'LOWER_LOOPER');
    if (!needle || !upperLooper || !lowerLooper) throw new Error('fixture missing a position');

    // Two Gramax entries that only differ by colour — the new unique key collapses them.
    // The shade variant is older, but White is used on two positions across two operations,
    // so usage decides the survivor, not age.
    const gramaxShade = await insertLegacyThread({
      brand: 'Gramax',
      ticket: 160,
      composition: 'Spun polyester',
      colour: 'C9573',
      coneYieldM: 5000,
      unitPrice: 2.4,
      createdAt: new Date('2025-01-01')
    });
    const gramaxWhite = await insertLegacyThread({
      brand: 'Gramax',
      ticket: 160,
      composition: 'Spun polyester',
      colour: 'White',
      coneYieldM: 5000,
      unitPrice: 2.4,
      createdAt: new Date('2026-01-01')
    });
    const surfilorWhite = await insertLegacyThread({
      brand: 'Surfilor',
      ticket: 120,
      composition: 'Textured polyester',
      colour: 'White',
      coneYieldM: 5000,
      unitPrice: 2.1,
      createdAt: new Date('2026-01-01')
    });

    // op1: needle White, upper looper shade C9573, lower looper Surfilor White.
    // White appears on the needle and the lower looper's thread is a different brand
    // entirely, so within this operation White already leads 1–1 on Gramax but the second
    // operation below is what actually decides the survivor by usage.
    const op1 = await OperationModel.create({
      garment: new Types.ObjectId(),
      sequence: 1,
      name: 'Join the shoulder',
      machineType: overlock._id,
      seamLengthCm: 42,
      threads: new Map([
        [needle._id.toHexString(), gramaxWhite],
        [upperLooper._id.toHexString(), gramaxShade],
        [lowerLooper._id.toHexString(), surfilorWhite]
      ])
    });

    // op2 uses the White Gramax a second time, nowhere near the shade — this is what makes
    // White the more-used thread overall.
    const op2 = await OperationModel.create({
      garment: new Types.ObjectId(),
      sequence: 2,
      name: 'Attach sleeve to body panel',
      machineType: overlock._id,
      seamLengthCm: 96,
      threads: new Map([[needle._id.toHexString(), gramaxWhite]])
    });

    const report = await migrateThreadColour({ dryRun: false });

    expect(report.dryRun).toBe(false);
    expect(report.merged).toBe(1);
    // op1 needs its upper looper rewritten onto the survivor; op2's thread was already on
    // the survivor, but both operations still need a colour code where they had none.
    expect(report.operationsUpdated).toBe(2);
    expect(report.priceConflicts).toEqual([]);

    // The shade thread is gone; the White one survives with `colour` unset.
    expect(await ThreadModel.findById(gramaxShade)).toBeNull();
    const survivor = await ThreadModel.collection.findOne({ _id: gramaxWhite });
    expect(survivor).not.toBeNull();
    expect(survivor?.colour).toBeUndefined();

    const migratedOp1 = await OperationModel.findById(op1._id);
    expect(migratedOp1).not.toBeNull();
    // Both Gramax positions now point at the survivor.
    expect(migratedOp1?.threads.get(needle._id.toHexString())?.toHexString()).toBe(gramaxWhite.toHexString());
    expect(migratedOp1?.threads.get(upperLooper._id.toHexString())?.toHexString()).toBe(
      gramaxWhite.toHexString()
    );
    // White led 2-to-1 across the needle and lower looper, so it is the colour code…
    expect(migratedOp1?.colourCode).toBe('WHITE');
    // …and the upper looper, which used to be the shade, keeps that as an override.
    expect(migratedOp1?.colourOverrides.get(upperLooper._id.toHexString())).toBe('C9573');

    const migratedOp2 = await OperationModel.findById(op2._id);
    expect(migratedOp2?.colourCode).toBe('WHITE');

    // Cone orders are snapshots and are never touched — nothing to assert here beyond the
    // migration not creating or deleting any (none exist in this fixture).
  });

  it('flags a unit-price disagreement within a merged group but still migrates it', async () => {
    const overlock = await createOverlock();
    const upperLooper = overlock.positions.find((p) => p.position === 'UPPER_LOOPER');
    if (!upperLooper) throw new Error('fixture missing UPPER_LOOPER position');

    const epicWhite = await insertLegacyThread({
      brand: 'Epic',
      ticket: 120,
      composition: 'Core spun poly/poly',
      colour: 'White',
      coneYieldM: 5000,
      unitPrice: 3.05,
      createdAt: new Date('2026-01-01')
    });
    await insertLegacyThread({
      brand: 'Epic',
      ticket: 120,
      composition: 'Core spun poly/poly',
      colour: 'C9573',
      coneYieldM: 5000,
      unitPrice: 3.5, // a different price for the same brand/ticket/composition/yield
      createdAt: new Date('2025-06-01')
    });

    await OperationModel.create({
      garment: new Types.ObjectId(),
      sequence: 1,
      name: 'Attach rib cuff',
      machineType: overlock._id,
      seamLengthCm: 40,
      threads: new Map([[upperLooper._id.toHexString(), epicWhite]])
    });

    const report = await migrateThreadColour({ dryRun: false });

    expect(report.merged).toBe(1);
    expect(report.priceConflicts).toHaveLength(1);
    expect(report.priceConflicts[0]).toMatchObject({
      brand: 'Epic',
      ticket: 120,
      composition: 'Core spun poly/poly',
      coneYieldM: 5000
    });
    expect(report.priceConflicts[0]?.prices.sort()).toEqual([3.05, 3.5]);

    // The survivor (used by an operation) keeps its own price.
    const survivor = await ThreadModel.findById(epicWhite);
    expect(survivor?.unitPrice).toBe(3.05);
  });

  it('drops the old colour index and creates the new identity index', async () => {
    await ThreadModel.collection.createIndex({ brand: 1, ticket: 1, colour: 1 }, { unique: true });

    await migrateThreadColour({ dryRun: false });

    const indexes = await ThreadModel.collection.indexes();
    expect(indexes.some((index) => index.name === 'brand_1_ticket_1_colour_1')).toBe(false);
    expect(
      indexes.some(
        (index) =>
          index.name === 'brand_1_ticket_1_composition_1_coneYieldM_1' ||
          (Array.isArray(index.key) === false &&
            JSON.stringify(index.key) === JSON.stringify({ brand: 1, ticket: 1, composition: 1, coneYieldM: 1 }))
      )
    ).toBe(true);
  });
});
