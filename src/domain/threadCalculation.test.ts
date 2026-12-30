import { describe, expect, it } from 'vitest';
import {
  allocateMachines,
  applyOrderScaling,
  applyRounding,
  bodyPartOf,
  bodyPartOrder,
  buildCalculation,
  distinctThreadCodes,
  formatPositionSpecs,
  formatThreadSummary,
  isOperationComplete,
  machineSetup,
  operationCompleteness,
  operationMetres,
  positionMetres,
  rawConeCount,
  rollUpThreadStock,
  splitLineCount,
  rollUpByThread,
  threadName,
  type MachineType,
  type Operation,
  type Thread
} from './threadCalculation';

// ---------------------------------------------------------------------------
// Fixtures — the seeded factory data (DATA_MODEL.md §machinetypes, §operations)
// ---------------------------------------------------------------------------

const OL4: MachineType = {
  id: 'ol4',
  name: 'Four Thread Overlock',
  code: 'OL-4',
  colour: '#2F5BD0',
  positions: [
    { id: 'ol4-NEEDLE', position: 'NEEDLE', count: 2, consumptionRatio: 4.0 },
    { id: 'ol4-UPPER_LOOPER', position: 'UPPER_LOOPER', count: 1, consumptionRatio: 6.0 },
    { id: 'ol4-LOWER_LOOPER', position: 'LOWER_LOOPER', count: 1, consumptionRatio: 6.0 }
  ]
};

const FL2: MachineType = {
  id: 'fl2',
  name: 'Two Needle Flatlock',
  code: 'FL-2',
  colour: '#17795A',
  positions: [
    { id: 'fl2-NEEDLE', position: 'NEEDLE', count: 2, consumptionRatio: 5.0 },
    { id: 'fl2-UPPER_LOOPER', position: 'UPPER_LOOPER', count: 1, consumptionRatio: 8.0 }
  ]
};

const LS1: MachineType = {
  id: 'ls1',
  name: 'Single Needle Lock Stitch',
  code: 'LS-1',
  colour: '#B4560F',
  positions: [
    { id: 'ls1-NEEDLE', position: 'NEEDLE', count: 1, consumptionRatio: 1.4 },
    { id: 'ls1-BOBBIN', position: 'BOBBIN', count: 1, consumptionRatio: 1.1 }
  ]
};

const CS1: MachineType = {
  id: 'cs1',
  name: 'Single Needle Chain Stitch',
  code: 'CS-1',
  colour: '#7A3FBF',
  positions: [
    { id: 'cs1-NEEDLE', position: 'NEEDLE', count: 1, consumptionRatio: 1.6 },
    { id: 'cs1-UPPER_LOOPER', position: 'UPPER_LOOPER', count: 1, consumptionRatio: 3.5 }
  ]
};

const CS2: MachineType = {
  id: 'cs2',
  name: 'Double Needle Chain Stitch',
  code: 'CS-2',
  colour: '#0E7290',
  positions: [
    { id: 'cs2-NEEDLE', position: 'NEEDLE', count: 2, consumptionRatio: 1.6 },
    { id: 'cs2-UPPER_LOOPER', position: 'UPPER_LOOPER', count: 2, consumptionRatio: 3.5 }
  ]
};

const BT: MachineType = {
  id: 'bt',
  name: 'Bartack',
  code: 'BT',
  colour: '#A83070',
  positions: [
    { id: 'bt-NEEDLE', position: 'NEEDLE', count: 1, consumptionRatio: 2.0 },
    { id: 'bt-BOBBIN', position: 'BOBBIN', count: 1, consumptionRatio: 1.8 }
  ]
};

const MACHINE_TYPES = [OL4, FL2, LS1, CS1, CS2, BT];

// R4 removed `colour` from the thread library — colour now lives on the operation.
const GRAMAX: Thread = { id: 't1', brand: 'Gramax', ticket: 160, composition: 'Spun polyester', coneYieldM: 5000 };
const SURFILOR: Thread = {
  id: 't2',
  brand: 'Surfilor',
  ticket: 120,
  composition: 'Textured polyester',
  coneYieldM: 5000
};
const EPIC: Thread = { id: 't3', brand: 'Epic', ticket: 120, composition: 'Core spun poly/poly', coneYieldM: 5000 };

const THREADS = [GRAMAX, SURFILOR, EPIC];

const ol4Threads = { 'ol4-NEEDLE': 't1', 'ol4-UPPER_LOOPER': 't2', 'ol4-LOWER_LOOPER': 't2' };
const fl2Threads = { 'fl2-NEEDLE': 't1', 'fl2-UPPER_LOOPER': 't2' };
const ls1Threads = { 'ls1-NEEDLE': 't3', 'ls1-BOBBIN': 't3' };
const cs1Threads = { 'cs1-NEEDLE': 't1', 'cs1-UPPER_LOOPER': 't1' };
const cs2Threads = { 'cs2-NEEDLE': 't1', 'cs2-UPPER_LOOPER': 't1' };
const btThreads = { 'bt-NEEDLE': 't3', 'bt-BOBBIN': 't3' };

interface OpOptions {
  colourCode?: string;
  colourOverrides?: Record<string, string | undefined>;
  threadsPerPosition?: Record<string, number | undefined>;
  machines?: number;
}

/**
 * Every operation gets `colourCode: 'WHITE'` by default, same as the seeded factory data —
 * CR-GOTC-01 made colour a required part of an operation being "complete" (R4), and the
 * twelve pinned vectors below assume every position resolves to a colour.
 */
function op(
  id: string,
  sequence: number,
  name: string,
  machineTypeId: string | null,
  seamLengthCm: number,
  threads: Record<string, string | undefined>,
  options: OpOptions = {}
): Operation {
  return {
    id,
    sequence,
    name,
    machineTypeId,
    seamLengthCm,
    threads: { ...threads },
    colourCode: options.colourCode ?? 'WHITE',
    colourOverrides: { ...(options.colourOverrides ?? {}) },
    threadsPerPosition: { ...(options.threadsPerPosition ?? {}) },
    machines: options.machines ?? 1
  };
}

/** STY-4471 — "Men's Crew Neck T-Shirt", the seeded twelve-operation sequence. */
function sty4471(): Operation[] {
  return [
    op('o1', 1, 'Join the shoulder', 'ol4', 42, ol4Threads),
    op('o2', 2, 'Outlining on shoulder', 'fl2', 42, fl2Threads),
    op('o3', 3, 'Attach sleeve to body panel', 'ol4', 96, ol4Threads),
    op('o4', 4, 'Join side seam', 'ol4', 124, ol4Threads),
    op('o5', 5, 'Join the neckband', 'ls1', 6, ls1Threads),
    op('o6', 6, 'Attach the neck band (4 tags)', 'ls1', 8, ls1Threads),
    op('o7', 7, 'Attach the neck band', 'ol4', 58, ol4Threads),
    op('o8', 8, 'Outlining on neckband', 'cs1', 58, cs1Threads),
    op('o9', 9, 'Attach the neck tape', 'cs2', 46, cs2Threads),
    op('o10', 10, 'Finish the neck tape', 'bt', 4, btThreads),
    op('o11', 11, 'Hemming on sleeve', 'fl2', 44, fl2Threads),
    op('o12', 12, 'Hemming on body', 'fl2', 108, fl2Threads)
  ];
}

const baseInput = {
  machineTypes: MACHINE_TYPES,
  threads: THREADS,
  quantity: 12000,
  wastagePercent: 12,
  roundingMode: 'PER_THREAD' as const
};

// ---------------------------------------------------------------------------
// The twelve pinned vectors from CALCULATIONS.md §Test vectors
// ---------------------------------------------------------------------------

describe('CALCULATIONS.md test vectors', () => {
  it('1 — single position: 42 cm, ratio 4.0, count 2 → 3.36 m', () => {
    expect(positionMetres(42, 4.0, 2)).toBeCloseTo(3.36, 10);
  });

  it('2 — operation total, OL-4 at 42 cm → 8.40 m (3.36 + 2.52 + 2.52)', () => {
    const operation = op('o1', 1, 'Join the shoulder', 'ol4', 42, ol4Threads);
    expect(operationMetres(operation, OL4)).toBeCloseTo(8.4, 10);
    expect(positionMetres(42, 6.0, 1)).toBeCloseTo(2.52, 10);
  });

  it('3 — the same thread on both loopers rolls up as one thread entry, not two', () => {
    const operation = op('o1', 1, 'Join the shoulder', 'ol4', 42, ol4Threads);
    const rollup = rollUpByThread([operation], MACHINE_TYPES, THREADS);

    expect(rollup).toHaveLength(2);

    const surfilor = rollup.find((entry) => entry.threadId === 't2');
    expect(surfilor).toBeDefined();
    expect(surfilor?.metresPerGarment).toBeCloseTo(5.04, 10);
    // One entry, but both looper positions are listed as consumers.
    expect(surfilor?.consumers).toHaveLength(2);
  });

  it('4 — order scaling: 53.92 m/garment × 12,000 × 1.12 → 724,684.8 m', () => {
    const { metresOrder, metresWithWastage } = applyOrderScaling(53.92, 12000, 12);
    expect(metresOrder).toBeCloseTo(647040, 6);
    expect(metresWithWastage).toBeCloseTo(724684.8, 4);
  });

  it('5 — cone ceiling: 724,684.8 ÷ 5,000 = 144.9369… → 145 cones in PER_THREAD', () => {
    const raw = rawConeCount(724684.8, 5000);
    expect(raw).toBeCloseTo(144.93696, 6);
    expect(applyRounding([raw], 'PER_THREAD')).toEqual({ cones: [145], totalCones: 145 });
  });

  it('6 — PER_THREAD vs ORDER_TOTAL: 144.94 / 60.20 / 3.10 → 210 vs 209', () => {
    const raw = [144.94, 60.2, 3.1];

    const perThread = applyRounding(raw, 'PER_THREAD');
    expect(perThread.cones).toEqual([145, 61, 4]);
    expect(perThread.totalCones).toBe(210);

    const orderTotal = applyRounding(raw, 'ORDER_TOTAL');
    expect(orderTotal.totalCones).toBe(209);

    // The modes differ — that difference is the whole reason the mode is stored on the order.
    expect(perThread.totalCones).not.toBe(orderTotal.totalCones);

    const withSafety = applyRounding(raw, 'PER_THREAD_PLUS_SAFETY');
    expect(withSafety.cones).toEqual([146, 62, 5]);
    expect(withSafety.totalCones).toBe(213);
  });

  it('7 — an incomplete operation contributes zero metres at its unassigned position', () => {
    const operations = sty4471();
    const first = operations[0];
    expect(first).toBeDefined();
    if (!first) return;

    const complete = buildCalculation({ ...baseInput, operations });
    expect(complete.canCreateOrder).toBe(true);
    expect(complete.incompleteOperations).toHaveLength(0);

    // Drop the needle thread from operation 1.
    const { 'ol4-NEEDLE': _needle, ...rest } = first.threads;
    operations[0] = { ...first, threads: rest };

    const partial = buildCalculation({ ...baseInput, operations });
    // CR-GOTC-03 R2 — an incomplete operation no longer blocks the order; it is named instead,
    // with what it is missing, so the order can say what it was made without.
    expect(partial.canCreateOrder).toBe(true);
    expect(partial.incompleteOperations).toEqual([
      {
        id: 'o1',
        sequence: 1,
        name: 'Join the shoulder',
        completeness: { noMachineType: false, positionsWithoutThread: 1, positionsWithoutColour: 0 }
      }
    ]);
    expect(partial.operations[0]?.isComplete).toBe(false);

    // The unassigned position contributes nothing: 42 cm × 4.0 × 2 = 3.36 m of Gramax gone.
    const before = complete.threads.find((thread) => thread.threadId === 't1')?.metresPerGarment ?? 0;
    const after = partial.threads.find((thread) => thread.threadId === 't1')?.metresPerGarment ?? 0;
    expect(before - after).toBeCloseTo(3.36, 6);

    // …while the operation's own machine consumption is unchanged.
    expect(partial.operations[0]?.operationMetres).toBeCloseTo(8.4, 6);
  });

  it('8 — a machine change leaves the operation incomplete with an empty thread map', () => {
    const before = op('o1', 1, 'Join the shoulder', 'ol4', 42, ol4Threads);
    expect(isOperationComplete(before, OL4)).toBe(true);

    // The service clears the map when machineType changes; the positions are different.
    const after: Operation = { ...before, machineTypeId: 'ls1', threads: {} };
    expect(isOperationComplete(after, LS1)).toBe(false);
    expect(Object.keys(after.threads)).toHaveLength(0);

    const calculation = buildCalculation({ ...baseInput, operations: [after] });
    // Nothing assigned anywhere is still nothing to buy (CR-GOTC-03 R2).
    expect(calculation.canCreateOrder).toBe(false);
    expect(calculation.threads).toHaveLength(0);
  });

  it('9 — a zero seam length yields 0 metres without throwing', () => {
    const operation = op('o1', 1, 'Join the shoulder', 'ol4', 0, ol4Threads);
    expect(operationMetres(operation, OL4)).toBe(0);

    const calculation = buildCalculation({ ...baseInput, operations: [operation] });
    expect(calculation.totalMetres).toBe(0);
    expect(calculation.totalCones).toBe(0);
    // It is still "complete" — every position has a thread and a colour; only the length is missing.
    expect(calculation.operations[0]?.isComplete).toBe(true);
  });

  it('10 — 0% wastage leaves metresWithWastage === metresOrder', () => {
    const { metresOrder, metresWithWastage } = applyOrderScaling(53.92, 12000, 0);
    expect(metresWithWastage).toBe(metresOrder);

    const calculation = buildCalculation({ ...baseInput, operations: sty4471(), wastagePercent: 0 });
    for (const thread of calculation.threads) {
      expect(thread.metresWithWastage).toBe(thread.metresOrder);
    }
  });

  it('11 — raising OL-4 needle ratio 4.0 → 4.5 raises every OL-4 needle figure by 12.5%', () => {
    const operations = sty4471();
    const before = buildCalculation({ ...baseInput, operations });

    const raised: MachineType = {
      ...OL4,
      positions: OL4.positions.map((position) =>
        position.position === 'NEEDLE' ? { ...position, consumptionRatio: 4.5 } : position
      )
    };
    const after = buildCalculation({
      ...baseInput,
      operations,
      machineTypes: [raised, FL2, LS1, CS1, CS2, BT]
    });

    // OL-4 needles carry Gramax; the OL-4 seam total is 42 + 96 + 124 + 58 = 320 cm.
    const ol4NeedleBefore = (320 / 100) * 4.0 * 2;
    const gramaxBefore = before.threads.find((thread) => thread.threadId === 't1')?.metresPerGarment ?? 0;
    const gramaxAfter = after.threads.find((thread) => thread.threadId === 't1')?.metresPerGarment ?? 0;

    expect(gramaxAfter - gramaxBefore).toBeCloseTo(ol4NeedleBefore * 0.125, 6);

    // Operation 1's own total moves by the same 12.5% on its needle share only.
    expect(after.operations[0]?.operationMetres).toBeCloseTo(8.4 + 3.36 * 0.125, 6);

    // Threads that never touch an OL-4 needle are untouched.
    const epicBefore = before.threads.find((thread) => thread.threadId === 't3')?.metresPerGarment;
    const epicAfter = after.threads.find((thread) => thread.threadId === 't3')?.metresPerGarment;
    expect(epicAfter).toBe(epicBefore);
  });

  it('12 — snapshot immutability: editing the garment never changes a stored order', () => {
    const operations = sty4471();
    const atCreation = buildCalculation({ ...baseInput, operations });

    // What POST /orders freezes onto the cone order.
    const snapshot = {
      totalCones: atCreation.totalCones,
      totalMetres: atCreation.totalMetres,
      lines: atCreation.threads.map((thread) => ({ threadId: thread.threadId, cones: thread.cones }))
    };

    // The garment technician doubles every seam length afterwards.
    const edited = operations.map((operation) => ({
      ...operation,
      seamLengthCm: operation.seamLengthCm * 2
    }));
    const afterEdit = buildCalculation({ ...baseInput, operations: edited });

    expect(afterEdit.totalCones).toBeGreaterThan(snapshot.totalCones);
    expect(snapshot.totalCones).toBe(atCreation.totalCones);
    expect(snapshot.totalMetres).toBe(atCreation.totalMetres);
    expect(snapshot.lines).toEqual(
      atCreation.threads.map((thread) => ({ threadId: thread.threadId, cones: thread.cones }))
    );

    // buildCalculation never mutates the operations handed to it.
    expect(operations[0]?.seamLengthCm).toBe(42);
  });
});

// ---------------------------------------------------------------------------
// CR-GOTC-01 — colour (R4), two threads per position (R1), machine setup (R5)
// ---------------------------------------------------------------------------

describe('CR-GOTC-01 pinned vectors', () => {
  it('13 — positionMetres(108, 8.0, 1, 2) = 17.28', () => {
    expect(positionMetres(108, 8.0, 1, 2)).toBeCloseTo(17.28, 10);
  });

  it('15 — the max rule: a slot with 1 thread in one operation and 2 in another keeps the larger', () => {
    const operations = sty4471().map((operation) =>
      operation.id === 'o12'
        ? { ...operation, threadsPerPosition: { 'fl2-UPPER_LOOPER': 2 } }
        : operation
    );
    const calculation = buildCalculation({ ...baseInput, operations });
    const surfilor = calculation.threads.find((thread) => thread.threadId === 't2');
    // OL-4's two looper slots (1 each) plus FL-2's upper-looper slot at its maximum
    // across ops 2, 11 and 12 (1, 1, 2) → 1 + 1 + 2.
    expect(surfilor?.threadingCones).toBe(4);
  });

  it('19 — the same scenario: op 12 doubles, Surfilor and the order total move, Gramax and Epic do not', () => {
    const operations = sty4471().map((operation) =>
      operation.id === 'o12'
        ? { ...operation, threadsPerPosition: { 'fl2-UPPER_LOOPER': 2 } }
        : operation
    );
    const calculation = buildCalculation({ ...baseInput, operations });

    const surfilor = calculation.threads.find((thread) => thread.threadId === 't2');
    expect(surfilor?.metresPerGarment).toBeCloseTo(62.56, 2);
    expect(surfilor?.metresWithWastage).toBeCloseTo(840806.4, 1);
    expect(surfilor?.rawCones).toBeCloseTo(168.16, 2);
    expect(surfilor?.cones).toBe(169);

    expect(calculation.totalCones).toBe(315);

    const op12 = calculation.operations.find((operation) => operation.id === 'o12');
    expect(op12?.operationMetres).toBeCloseTo(28.08, 2);
  });

  it('20 — cones per shade: overriding a looper colour on one operation splits the thread requirement', () => {
    const operations = sty4471().map((operation) =>
      operation.id === 'o7'
        ? {
            ...operation,
            colourOverrides: { 'ol4-UPPER_LOOPER': 'C9573', 'ol4-LOWER_LOOPER': 'C9573' }
          }
        : operation
    );
    const calculation = buildCalculation({ ...baseInput, operations });

    const surfilorWhite = calculation.threads.find((t) => t.threadId === 't2' && t.colour === 'WHITE');
    const surfilorShade = calculation.threads.find((t) => t.threadId === 't2' && t.colour === 'C9573');
    expect(surfilorWhite?.metresPerGarment).toBeCloseTo(46.96, 2);
    expect(surfilorWhite?.cones).toBe(127);
    expect(surfilorShade?.metresPerGarment).toBeCloseTo(6.96, 2);
    expect(surfilorShade?.cones).toBe(19);

    expect(calculation.totalCones).toBe(292);
    expect(calculation.totalMetres).toBeCloseTo(1439047.68, 2);

    const op7 = operations.find((operation) => operation.id === 'o7');
    expect(op7).toBeDefined();
    if (!op7) return;

    expect(formatPositionSpecs(op7, OL4, THREADS, { upper: true, withCode: true })).toEqual([
      'LOOPER - 2 - SURFILOR 120 - C9573',
      'NEEDLE - 2 - GRAMAX 160 - WHITE'
    ]);
    expect(distinctThreadCodes(op7, OL4, THREADS)).toEqual(['C9573', 'WHITE']);
  });

  it('21 — an empty colour code leaves every position without a colour', () => {
    const operation = op('o1', 1, 'Join the shoulder', 'ol4', 42, ol4Threads, { colourCode: '' });
    const completeness = operationCompleteness(operation, OL4);

    expect(completeness.positionsWithoutColour).toBe(OL4.positions.length);
    expect(isOperationComplete(operation, OL4)).toBe(false);
  });

  // ops 1–3: OL-4 at 42/96/124 cm, loopers Surfilor, needles Gramax, all WHITE (vector 22).
  // + op 4: CS-1 at 58 cm, needle + upper looper Gramax, WHITE (vector 22).
  // + op 5: OL-4 at 58 cm, a different layout — a re-thread (vector 23).
  // + ops 6–7: OL-4 at 44/108 cm, all Epic, colour C9573 — op 7 repeats op 6's layout (vector 23b).
  function customerExampleOps(): Operation[] {
    const base = [
      op('g1', 1, 'Join the shoulder', 'ol4', 42, ol4Threads),
      op('g2', 2, 'Attach sleeve to body panel', 'ol4', 96, ol4Threads),
      op('g3', 3, 'Join side seam', 'ol4', 124, ol4Threads),
      op('g4', 4, 'Outlining on neckband', 'cs1', 58, cs1Threads)
    ];
    const op5 = op(
      'g5',
      5,
      'Attach the neck band',
      'ol4',
      58,
      { 'ol4-NEEDLE': 't2', 'ol4-UPPER_LOOPER': 't3', 'ol4-LOWER_LOOPER': 't1' },
      { colourOverrides: { 'ol4-UPPER_LOOPER': 'C9573' } }
    );
    const sharedEpicLayout = { 'ol4-NEEDLE': 't3', 'ol4-UPPER_LOOPER': 't3', 'ol4-LOWER_LOOPER': 't3' };
    const op6 = op('g6', 6, 'Attach rib cuff', 'ol4', 44, sharedEpicLayout, { colourCode: 'C9573' });
    const op7 = op('g7', 7, 'Attach rib hem', 'ol4', 108, sharedEpicLayout, { colourCode: 'C9573' });
    return [...base, op5, op6, op7];
  }

  it('22 — sample room cones equal the threading floor for the customer’s example', () => {
    const operations = customerExampleOps().slice(0, 4);
    const setup = machineSetup(operations, MACHINE_TYPES, THREADS, 'SAMPLE_ROOM');

    expect(setup.lines.map((line) => [line.brand, line.colour, line.cones])).toEqual([
      ['Gramax', 'WHITE', 4],
      ['Surfilor', 'WHITE', 2]
    ]);
    expect(setup.totalCones).toBe(6);

    const calculation = buildCalculation({ ...baseInput, operations });
    const gramax = calculation.threads.find((t) => t.threadId === 't1');
    const surfilor = calculation.threads.find((t) => t.threadId === 't2');
    expect(setup.totalCones).toBe((gramax?.threadingCones ?? 0) + (surfilor?.threadingCones ?? 0));
  });

  it('23 — a different layout on a repeated machine type is a re-thread that adds only the changed positions', () => {
    const operations = customerExampleOps().slice(0, 5);
    const setup = machineSetup(operations, MACHINE_TYPES, THREADS, 'SAMPLE_ROOM');

    expect(setup.lines.find((line) => line.threadId === 't1')?.cones).toBe(5);
    expect(setup.lines.find((line) => line.threadId === 't2')?.cones).toBe(4);
    expect(setup.lines.find((line) => line.threadId === 't3')?.cones).toBe(1);
    expect(setup.totalCones).toBe(10);

    const rethreadGroup = setup.groups.find((group) => group.operationSequences.includes(5));
    expect(rethreadGroup?.rethread).toBe(true);
  });

  it('23b — an operation returning to an earlier layout joins that group and adds nothing', () => {
    const operations = customerExampleOps();
    const setup = machineSetup(operations, MACHINE_TYPES, THREADS, 'SAMPLE_ROOM');

    expect(setup.totalCones).toBe(13);
    expect(setup.groups.map((group) => group.operationSequences)).toEqual([
      [1, 2, 3],
      [4],
      [5],
      [6, 7]
    ]);
  });

  it('24 — production line cones are per operation, not deduped by layout', () => {
    const operations = customerExampleOps().slice(0, 4);
    const setup = machineSetup(operations, MACHINE_TYPES, THREADS, 'PRODUCTION_LINE');

    expect(setup.groups).toHaveLength(4);
    expect(setup.lines.find((line) => line.threadId === 't1')?.cones).toBe(8);
    expect(setup.lines.find((line) => line.threadId === 't2')?.cones).toBe(6);
    expect(setup.totalCones).toBe(14);

    const withMachines = operations.map((operation, index) => ({
      ...operation,
      machines: [2, 2, 3, 1][index]
    }));
    const scaled = machineSetup(withMachines, MACHINE_TYPES, THREADS, 'PRODUCTION_LINE');
    expect(scaled.totalCones).toBe(30);
  });

  it('small run — op 12 alone with the upper looper on two threads, 200 pcs', () => {
    const op12 = op('o12', 1, 'Hemming on body', 'fl2', 108, fl2Threads, {
      threadsPerPosition: { 'fl2-UPPER_LOOPER': 2 }
    });
    const calculation = buildCalculation({
      operations: [op12],
      machineTypes: MACHINE_TYPES,
      threads: THREADS,
      quantity: 200,
      wastagePercent: 12,
      roundingMode: 'PER_THREAD'
    });

    const surfilor = calculation.threads.find((t) => t.threadId === 't2');
    const gramax = calculation.threads.find((t) => t.threadId === 't1');

    expect(surfilor?.rawCones).toBeCloseTo(0.77, 2);
    expect(surfilor?.threadingCones).toBe(2);
    expect(surfilor?.cones).toBe(2);

    expect(gramax?.rawCones).toBeCloseTo(0.48, 2);
    expect(gramax?.cones).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// The string formatter — CALCULATIONS.md §Thread summary strings
// ---------------------------------------------------------------------------

describe('formatPositionSpecs', () => {
  it('renders the documented on-screen summary', () => {
    const operation = op('o1', 1, 'Join the shoulder', 'ol4', 42, ol4Threads);
    expect(formatThreadSummary(operation, OL4, THREADS)).toBe(
      'LOOPER 2 × Surfilor 120 · NEEDLE 2 × Gramax 160'
    );
  });

  it('renders the documented printed cells, upper-cased', () => {
    const operation = op('o1', 1, 'Join the shoulder', 'ol4', 42, ol4Threads);
    expect(formatPositionSpecs(operation, OL4, THREADS, { upper: true })).toEqual([
      'LOOPER - 2 - SURFILOR 120',
      'NEEDLE - 2 - GRAMAX 160'
    ]);
  });

  it('labels a machine with only one looper as LOOPER', () => {
    const operation = op('o2', 2, 'Outlining on shoulder', 'fl2', 42, fl2Threads);
    expect(formatThreadSummary(operation, FL2, THREADS)).toBe(
      'LOOPER 1 × Surfilor 120 · NEEDLE 2 × Gramax 160'
    );
  });

  it('collapses both loopers with the counts summed when they share a thread', () => {
    const operation = op('o1', 1, 'Join the shoulder', 'ol4', 42, ol4Threads);
    const [looper] = formatPositionSpecs(operation, OL4, THREADS, { upper: false });
    expect(looper).toBe('LOOPER 2 × Surfilor 120');
  });

  it('keeps UPPER LOOPER and LOWER LOOPER apart when they carry different threads', () => {
    const operation = op('o1', 1, 'Join the shoulder', 'ol4', 42, {
      'ol4-NEEDLE': 't1',
      'ol4-UPPER_LOOPER': 't2',
      'ol4-LOWER_LOOPER': 't3'
    });
    expect(formatThreadSummary(operation, OL4, THREADS)).toBe(
      'UPPER LOOPER 1 × Surfilor 120 · LOWER LOOPER 1 × Epic 120 · NEEDLE 2 × Gramax 160'
    );
  });

  it('keeps UPPER LOOPER and LOWER LOOPER apart when the colour differs, even on the same thread', () => {
    const operation = op(
      'o1',
      1,
      'Join the shoulder',
      'ol4',
      42,
      { 'ol4-NEEDLE': 't1', 'ol4-UPPER_LOOPER': 't2', 'ol4-LOWER_LOOPER': 't2' },
      { colourOverrides: { 'ol4-UPPER_LOOPER': 'C9573' } }
    );
    expect(formatThreadSummary(operation, OL4, THREADS)).toBe(
      'UPPER LOOPER 1 × Surfilor 120 · LOWER LOOPER 1 × Surfilor 120 · NEEDLE 2 × Gramax 160'
    );
  });

  it('shows an em dash for an unassigned position', () => {
    const operation = op('o1', 1, 'Join the shoulder', 'ol4', 42, { 'ol4-NEEDLE': 't1' });
    expect(formatThreadSummary(operation, OL4, THREADS)).toBe(
      'LOOPER 2 × — · NEEDLE 2 × Gramax 160'
    );
  });

  it('prints an em dash for an unassigned position, so the breakdown sheet still works', () => {
    // The operation breakdown now carries THREAD VARIETY columns, and the spec requires that
    // sheet to remain available while thread assignment is incomplete. These are the cells it
    // renders: a missing thread must format, not throw or vanish.
    const partial = op('o1', 1, 'Join the shoulder', 'ol4', 42, { 'ol4-NEEDLE': 't1' });
    expect(formatPositionSpecs(partial, OL4, THREADS, { upper: true })).toEqual([
      'LOOPER - 2 - —',
      'NEEDLE - 2 - GRAMAX 160'
    ]);

    // No machine type yet: no cells at all, so the columns simply stay empty.
    const bare = op('o2', 2, 'Unnamed', null, 0, {});
    expect(formatPositionSpecs(bare, null, THREADS, { upper: true })).toEqual([]);
  });

  it('marks two threads through one position on screen and in print', () => {
    const operation = op(
      'o12',
      12,
      'Hemming on body',
      'fl2',
      108,
      fl2Threads,
      { threadsPerPosition: { 'fl2-UPPER_LOOPER': 2 } }
    );
    expect(formatThreadSummary(operation, FL2, THREADS)).toBe(
      'LOOPER 1 × Surfilor 120 (2 threads) · NEEDLE 2 × Gramax 160'
    );
    expect(formatPositionSpecs(operation, FL2, THREADS, { upper: true, withCode: true })).toEqual([
      'LOOPER - 1 - SURFILOR 120 (2 THREADS) - WHITE',
      'NEEDLE - 2 - GRAMAX 160 - WHITE'
    ]);
  });

  it('collapses both loopers on OL-4 when one runs two threads and the other does too', () => {
    const operation = op(
      'o1',
      1,
      'Join the shoulder',
      'ol4',
      42,
      ol4Threads,
      { threadsPerPosition: { 'ol4-UPPER_LOOPER': 2, 'ol4-LOWER_LOOPER': 2 } }
    );
    expect(formatThreadSummary(operation, OL4, THREADS)).toBe(
      'LOOPER 2 × Surfilor 120 (2 threads) · NEEDLE 2 × Gramax 160'
    );
  });

  it('keeps the loopers apart when only one of them runs two threads', () => {
    const operation = op(
      'o1',
      1,
      'Join the shoulder',
      'ol4',
      42,
      ol4Threads,
      { threadsPerPosition: { 'ol4-UPPER_LOOPER': 2 } }
    );
    expect(formatThreadSummary(operation, OL4, THREADS)).toBe(
      'UPPER LOOPER 1 × Surfilor 120 (2 threads) · LOWER LOOPER 1 × Surfilor 120 · NEEDLE 2 × Gramax 160'
    );
  });

  it('appends the colour code when the breakdown sheet asks for it', () => {
    // The breakdown prints the colour the floor pulls a cone by. It lives on the operation —
    // a shared colour code, overridable per position — not on the thread library entry.
    const operation = op(
      'o1',
      1,
      'Join the shoulder',
      'ol4',
      42,
      { 'ol4-NEEDLE': 't1', 'ol4-UPPER_LOOPER': 't2', 'ol4-LOWER_LOOPER': 't2' },
      { colourOverrides: { 'ol4-UPPER_LOOPER': 'C9573', 'ol4-LOWER_LOOPER': 'C9573' } }
    );

    expect(formatPositionSpecs(operation, OL4, THREADS, { upper: true, withCode: true })).toEqual([
      'LOOPER - 2 - SURFILOR 120 - C9573',
      'NEEDLE - 2 - GRAMAX 160 - WHITE'
    ]);

    // Without the flag the cells are byte-for-byte what the cone order already prints.
    expect(formatPositionSpecs(operation, OL4, THREADS, { upper: true })).toEqual([
      'LOOPER - 2 - SURFILOR 120',
      'NEEDLE - 2 - GRAMAX 160'
    ]);
  });

  it('adds no code for an unassigned position, so the sheet still prints incomplete', () => {
    const partial = op('o1', 1, 'Join the shoulder', 'ol4', 42, { 'ol4-NEEDLE': 't1' });
    expect(formatPositionSpecs(partial, OL4, THREADS, { upper: true, withCode: true })).toEqual([
      'LOOPER - 2 - —',
      'NEEDLE - 2 - GRAMAX 160 - WHITE'
    ]);
  });

  it('lists an operation’s distinct colours once each, in position order', () => {
    // The operations table's own column. Both loopers carry the same colour override, so
    // C9573 appears once — it is one cone to fetch, however many positions it feeds.
    const operation = op(
      'o1',
      1,
      'Join the shoulder',
      'ol4',
      42,
      { 'ol4-NEEDLE': 't1', 'ol4-UPPER_LOOPER': 't2', 'ol4-LOWER_LOOPER': 't2' },
      { colourOverrides: { 'ol4-UPPER_LOOPER': 'C9573', 'ol4-LOWER_LOOPER': 'C9573' } }
    );

    expect(distinctThreadCodes(operation, OL4, THREADS)).toEqual(['C9573', 'WHITE']);

    // An unassigned position contributes no code, and no machine type contributes none at all.
    const partial = op('o2', 2, 'Half filled', 'ol4', 42, { 'ol4-NEEDLE': 't1' });
    expect(distinctThreadCodes(partial, OL4, THREADS)).toEqual(['WHITE']);
    expect(distinctThreadCodes(op('o3', 3, 'Unnamed', null, 0, {}), null, THREADS)).toEqual([]);
  });

  it('returns nothing when no machine type is selected', () => {
    const operation = op('o1', 1, 'Unnamed', null, 42, {});
    expect(formatPositionSpecs(operation, null, THREADS, { upper: false })).toEqual([]);
    expect(formatThreadSummary(operation, null, THREADS)).toBe('');
  });
});

// ---------------------------------------------------------------------------
// Derived flags the API must return — CALCULATIONS.md §Derived flags
// ---------------------------------------------------------------------------

describe('buildCalculation derived flags', () => {
  it('counts machine changeovers between adjacent operations', () => {
    const calculation = buildCalculation({ ...baseInput, operations: sty4471() });
    expect(calculation.machineChangeovers).toBe(8);
  });

  it('lists distinct machine types in sequence order', () => {
    const calculation = buildCalculation({ ...baseInput, operations: sty4471() });
    expect(calculation.machineTypesUsed.map((machine) => machine.code)).toEqual([
      'OL-4',
      'FL-2',
      'LS-1',
      'CS-1',
      'CS-2',
      'BT'
    ]);
  });

  it('refuses an order for a garment with no operations', () => {
    const calculation = buildCalculation({ ...baseInput, operations: [] });
    expect(calculation.canCreateOrder).toBe(false);
    expect(calculation.operationCount).toBe(0);
    expect(calculation.totalCones).toBe(0);
  });

  it('reports the seeded STY-4471 figures consistently across threads and total', () => {
    const calculation = buildCalculation({ ...baseInput, operations: sty4471() });

    expect(calculation.threadCount).toBe(3);
    expect(calculation.operationCount).toBe(12);

    // Surfilor sits on the OL-4 loopers (320 cm) and the FL-2 upper looper (194 cm).
    const surfilor = calculation.threads.find((thread) => thread.threadId === 't2');
    expect(surfilor?.metresPerGarment).toBeCloseTo(53.92, 6);
    expect(surfilor?.metresOrder).toBeCloseTo(647040, 2);
    expect(surfilor?.metresWithWastage).toBeCloseTo(724684.8, 2);
    expect(surfilor?.rawCones).toBeCloseTo(144.94, 2);
    expect(surfilor?.cones).toBe(145);
    expect(surfilor?.colour).toBe('WHITE');

    // PER_THREAD: the order total is the sum of the per-thread ceilings.
    const sum = calculation.threads.reduce((total, thread) => total + thread.cones, 0);
    expect(calculation.totalCones).toBe(sum);

    // Pinned so a change to the seed or the arithmetic has to be deliberate.
    // (CALCULATIONS.md's worked table labels 53.92 as Gramax; on the seeded data it is
    // Surfilor. Its "recompute from the seed rather than trusting these figures" note
    // applies — the pinned vectors above are the contract, these are the seed's answer.)
    expect(calculation.threads.map((thread) => [thread.brand, thread.cones])).toEqual([
      ['Surfilor', 145],
      ['Gramax', 142],
      // Consumption is only 1.35 cones, but Epic is threaded at four positions across the
      // line — needle + bobbin on the lock stitch, needle + bobbin on the bartack — and each
      // of those machines needs its own cone standing on it. Operations 5 and 6 are both on
      // the one lock stitch, so that machine is counted once, not twice.
      ['Epic', 4]
    ]);
    expect(calculation.threads.find((thread) => thread.brand === 'Epic')?.threadingCones).toBe(4);
    expect(calculation.totalCones).toBe(291);
    expect(calculation.totalMetres).toBeCloseTo(1439047.68, 2);
  });

  it('guards a zero cone yield instead of returning Infinity', () => {
    expect(rawConeCount(1000, 0)).toBe(1000);
    expect(Number.isFinite(rawConeCount(1000, 0))).toBe(true);
  });

  it('carries both machine-setup modes, keyed the same way as the thread rollup', () => {
    const calculation = buildCalculation({ ...baseInput, operations: sty4471() });
    expect(calculation.machineSetup.sampleRoom.mode).toBe('SAMPLE_ROOM');
    expect(calculation.machineSetup.productionLine.mode).toBe('PRODUCTION_LINE');
    expect(calculation.machineSetup.sampleRoom.lines.length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// The threading floor — a cone feeds one position at a time
// ---------------------------------------------------------------------------

describe('threading floor', () => {
  /**
   * The factory's own example. A Double Needle Flatlock with a different thread at each
   * position, on a short sample run: consumption is a fraction of a 2,500 m cone, but the
   * machine still needs two cones of Epic standing on it because both needles run at once.
   */
  const FLATLOCK: MachineType = {
    id: 'dnfl',
    name: 'Double Needle Flatlock',
    code: 'FL-2N',
    colour: '#17795A',
    positions: [
      { id: 'dnfl-NEEDLE', position: 'NEEDLE', count: 2, consumptionRatio: 5.0 },
      { id: 'dnfl-UPPER_LOOPER', position: 'UPPER_LOOPER', count: 1, consumptionRatio: 8.0 },
      { id: 'dnfl-LOWER_LOOPER', position: 'LOWER_LOOPER', count: 1, consumptionRatio: 8.0 }
    ]
  };

  const EPIC_120: Thread = { ...EPIC, coneYieldM: 2500 };
  const GRAMAX_120: Thread = { ...GRAMAX, ticket: 120, coneYieldM: 2500 };
  const SURFILOR_120: Thread = { ...SURFILOR, coneYieldM: 2500 };
  const SMALL_CONES = [EPIC_120, GRAMAX_120, SURFILOR_120];

  const flatlockOperation = op('f1', 1, 'Attach rib cuff', 'dnfl', 40, {
    'dnfl-NEEDLE': 't3', // Epic 120 on both needles
    'dnfl-UPPER_LOOPER': 't1', // Gramax 120
    'dnfl-LOWER_LOOPER': 't2' // Surfilor 120
  });

  it('needs one cone per position slot, even when consumption is under one cone', () => {
    const calculation = buildCalculation({
      operations: [flatlockOperation],
      machineTypes: [FLATLOCK],
      threads: SMALL_CONES,
      quantity: 200,
      wastagePercent: 12,
      roundingMode: 'PER_THREAD'
    });

    const byThread = (id: string) => calculation.threads.find((thread) => thread.threadId === id);

    const epic = byThread('t3');
    const gramax = byThread('t1');
    const surfilor = byThread('t2');

    // Two needles at 5.0 over 40 cm: 0.4 × 5 × 2 = 4 m per garment, 200 pcs + 12% = 896 m.
    expect(epic?.metresPerGarment).toBeCloseTo(4, 6);
    expect(epic?.metresWithWastage).toBeCloseTo(896, 6);
    // Well under one 2,500 m cone…
    expect(epic?.rawCones).toBeLessThan(1);
    // …but both needles run at the same time, so two cones must be on the machine.
    expect(epic?.threadingCones).toBe(2);
    expect(epic?.cones).toBe(2);

    // One looper each, so one cone each.
    expect(gramax?.threadingCones).toBe(1);
    expect(gramax?.cones).toBe(1);
    expect(surfilor?.threadingCones).toBe(1);
    expect(surfilor?.cones).toBe(1);

    // "2 – 120 Epic, 1 – 120 Gramax, 1 – 120 Surfilor" — four cones on one machine.
    expect(calculation.totalCones).toBe(4);
  });

  it('consumption still wins once the run is long enough', () => {
    const calculation = buildCalculation({
      operations: [flatlockOperation],
      machineTypes: [FLATLOCK],
      threads: SMALL_CONES,
      quantity: 100_000,
      wastagePercent: 12,
      roundingMode: 'PER_THREAD'
    });

    const epic = calculation.threads.find((thread) => thread.threadId === 't3');
    // 4 m × 100,000 × 1.12 = 448,000 m ÷ 2,500 = 179.2 → 180 cones, far above the floor of 2.
    expect(epic?.rawCones).toBeCloseTo(179.2, 4);
    expect(epic?.threadingCones).toBe(2);
    expect(epic?.cones).toBe(180);
  });

  it('counts a repeated machine once — re-using it is not a second machine', () => {
    const second = op('f2', 2, 'Attach rib hem', 'dnfl', 60, {
      'dnfl-NEEDLE': 't3',
      'dnfl-UPPER_LOOPER': 't1',
      'dnfl-LOWER_LOOPER': 't2'
    });

    const calculation = buildCalculation({
      operations: [flatlockOperation, second],
      machineTypes: [FLATLOCK],
      threads: SMALL_CONES,
      quantity: 200,
      wastagePercent: 12,
      roundingMode: 'PER_THREAD'
    });

    const epic = calculation.threads.find((t) => t.threadId === 't3');
    // One flatlock sewing two operations still has two needles: two cones of Epic, not four.
    expect(epic?.threadingCones).toBe(2);
    expect(epic?.cones).toBe(2);
    // Consumption is untouched by the rule — it is still summed over both operations.
    expect(epic?.metresPerGarment).toBeCloseTo(10, 6);

    expect(calculation.threads.find((t) => t.threadId === 't1')?.cones).toBe(1);
    expect(calculation.threads.find((t) => t.threadId === 't2')?.cones).toBe(1);
    expect(calculation.totalCones).toBe(4);
  });

  it('counts a slot again when a later operation re-threads it', () => {
    // Same flatlock, same two needles, but running Gramax for this one.
    const rethreaded = op('f3', 2, 'Attach rib hem', 'dnfl', 60, {
      'dnfl-NEEDLE': 't1',
      'dnfl-UPPER_LOOPER': 't1',
      'dnfl-LOWER_LOOPER': 't2'
    });

    const calculation = buildCalculation({
      operations: [flatlockOperation, rethreaded],
      machineTypes: [FLATLOCK],
      threads: SMALL_CONES,
      quantity: 200,
      wastagePercent: 12,
      roundingMode: 'PER_THREAD'
    });

    // Epic keeps the two needle cones it had…
    expect(calculation.threads.find((t) => t.threadId === 't3')?.threadingCones).toBe(2);
    // …and Gramax needs two of its own for those needles, on top of the upper looper it
    // already sat on. One cone feeds one position: a re-thread cannot share Epic's cones.
    expect(calculation.threads.find((t) => t.threadId === 't1')?.threadingCones).toBe(3);
    expect(calculation.threads.find((t) => t.threadId === 't2')?.threadingCones).toBe(1);
    expect(calculation.totalCones).toBe(6);
  });

  it('applies the floor in applyRounding, and leaves the pinned vectors alone', () => {
    // No floor given: exactly the behaviour CALCULATIONS.md pins.
    expect(applyRounding([144.94, 60.2, 3.1], 'PER_THREAD').totalCones).toBe(210);
    expect(applyRounding([144.94, 60.2, 3.1], 'ORDER_TOTAL').totalCones).toBe(209);

    // A floor lifts a thread whose consumption is tiny, and nothing else.
    const withFloor = applyRounding([144.94, 60.2, 0.04], 'PER_THREAD', [2, 1, 6]);
    expect(withFloor.cones).toEqual([145, 61, 6]);
    expect(withFloor.totalCones).toBe(212);

    // The safety spare sits on top of whichever requirement won.
    expect(applyRounding([0.04], 'PER_THREAD_PLUS_SAFETY', [3]).cones).toEqual([4]);

    // ORDER_TOTAL can pool interchangeable threads, but never below the cones on the line.
    expect(applyRounding([0.1, 0.1], 'ORDER_TOTAL', [4, 2]).totalCones).toBe(6);
  });
});

// ---------------------------------------------------------------------------
// CR-GOTC-02 R2 — thread stock
// ---------------------------------------------------------------------------

describe('rollUpThreadStock', () => {
  it('splits bought cones into in production, used and available per thread and colour', () => {
    const rows = rollUpThreadStock([
      // TCO-A, still in production.
      { key: 'gramax|WHITE', coneYieldM: 5000, cones: 145, remainingCones: null },
      // TCO-B, closed with 12 cones left on the shelf.
      { key: 'gramax|WHITE', coneYieldM: 5000, cones: 40, remainingCones: 12 },
      // Same thread, another shade: its own row.
      { key: 'gramax|C9573', coneYieldM: 5000, cones: 6, remainingCones: 2.5 }
    ]);

    const white = rows.find((row) => row.key === 'gramax|WHITE');
    expect(white).toEqual({
      key: 'gramax|WHITE',
      orderLines: 2,
      conesOrdered: 185,
      conesInProduction: 145,
      conesUsed: 28,
      conesAvailable: 12,
      metresAvailable: 60000
    });

    const shade = rows.find((row) => row.key === 'gramax|C9573');
    expect(shade?.conesAvailable).toBe(2.5);
    expect(shade?.conesUsed).toBe(3.5);
    expect(shade?.metresAvailable).toBe(12500);
  });

  it('never shows more on the shelf than the line bought', () => {
    const [row] = rollUpThreadStock([{ key: 'epic|WHITE', coneYieldM: 2500, cones: 4, remainingCones: 9 }]);
    expect(row?.conesAvailable).toBe(4);
    expect(row?.conesUsed).toBe(0);
  });

  it('splits a line count either way round, inside what the line bought', () => {
    expect(splitLineCount(7, { remainingCones: 2.5 })).toEqual({ remainingCones: 2.5, usedCones: 4.5 });
    expect(splitLineCount(7, { usedCones: 4.5 })).toEqual({ remainingCones: 2.5, usedCones: 4.5 });
    // Never more left than bought, never less than nothing.
    expect(splitLineCount(7, { remainingCones: 9 })).toEqual({ remainingCones: 7, usedCones: 0 });
    expect(splitLineCount(7, { usedCones: 9 })).toEqual({ remainingCones: 0, usedCones: 7 });
  });

  it('counts a fully used line as zero available, not in production', () => {
    const [row] = rollUpThreadStock([{ key: 'epic|WHITE', coneYieldM: 2500, cones: 4, remainingCones: 0 }]);
    expect(row?.conesInProduction).toBe(0);
    expect(row?.conesUsed).toBe(4);
    expect(row?.conesAvailable).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// CR-GOTC-03 — Tex counts on threads, cone orders from the data entered so far
// ---------------------------------------------------------------------------

describe('CR-GOTC-03 R2 — a cone order from the data entered so far', () => {
  it('orders the threads already assigned and names every operation it was made without', () => {
    const operations = [
      op('o1', 1, 'Join the shoulder', 'ol4', 42, ol4Threads),
      // No machine type picked yet.
      op('o2', 2, 'Attach the label', null, 10, {}),
      // A machine with one of its two threads, and no colour code yet.
      op('o3', 3, 'Join the neckband', 'ls1', 6, { 'ls1-NEEDLE': 't3' }, { colourCode: '' })
    ];

    const calculation = buildCalculation({ ...baseInput, operations });

    expect(calculation.canCreateOrder).toBe(true);
    expect(calculation.incompleteOperations).toEqual([
      {
        id: 'o2',
        sequence: 2,
        name: 'Attach the label',
        completeness: { noMachineType: true, positionsWithoutThread: 0, positionsWithoutColour: 0 }
      },
      {
        id: 'o3',
        sequence: 3,
        name: 'Join the neckband',
        completeness: { noMachineType: false, positionsWithoutThread: 1, positionsWithoutColour: 2 }
      }
    ]);

    // The thread with no colour yet is still bought — grouped under '' until it has one.
    expect(calculation.threads.map((thread) => `${thread.brand}|${thread.colour}`).sort()).toEqual([
      'Epic|',
      'Gramax|WHITE',
      'Surfilor|WHITE'
    ]);

    // Only the needle is assigned on o3: 6 cm × 1.4 × 1 = 0.084 m. The empty bobbin adds nothing.
    const epic = calculation.threads.find((thread) => thread.threadId === 't3');
    expect(epic?.metresPerGarment).toBeCloseTo(0.08, 2);
    expect(epic?.threadingCones).toBe(1);
    expect(epic?.cones).toBe(1);
  });

  it('refuses only when there is nothing to buy', () => {
    const unassigned = buildCalculation({
      ...baseInput,
      operations: [op('o1', 1, 'Attach the label', null, 10, {})]
    });
    expect(unassigned.canCreateOrder).toBe(false);

    // Threads assigned but no seam length yet: no metres, and no machine standing on the line.
    const unsewn = buildCalculation({
      ...baseInput,
      operations: [op('o1', 1, 'Join the shoulder', 'ol4', 0, ol4Threads)]
    });
    expect(unsewn.totalCones).toBe(0);
    expect(unsewn.canCreateOrder).toBe(false);
  });
});

describe('CR-GOTC-03 R1 — the Tex count on a thread', () => {
  it('carries a thread’s Tex through to the thread requirement without changing a figure', () => {
    const withTex = buildCalculation({
      ...baseInput,
      threads: [{ ...GRAMAX, tex: 18 }, SURFILOR, { ...EPIC, tex: null }],
      operations: sty4471()
    });
    const without = buildCalculation({ ...baseInput, operations: sty4471() });

    expect(withTex.threads.find((thread) => thread.threadId === 't1')?.tex).toBe(18);
    expect(withTex.threads.find((thread) => thread.threadId === 't2')?.tex).toBeNull();
    expect(withTex.threads.find((thread) => thread.threadId === 't3')?.tex).toBeNull();

    // Tex describes the thread; it is not in the arithmetic.
    expect(withTex.totalCones).toBe(without.totalCones);
    expect(withTex.totalMetres).toBe(without.totalMetres);
  });
});

// ---------------------------------------------------------------------------
// CR-GOTC-04 R1/R2 — the sample room or the production line
// ---------------------------------------------------------------------------

describe('CR-GOTC-04 — a cone order for the sample room or the production line', () => {
  /** Operation 5 runs on three lock stitches on the line. */
  function withThreeLockStitches(): Operation[] {
    return sty4471().map((operation) => (operation.sequence === 5 ? { ...operation, machines: 3 } : operation));
  }

  it('changes no figure when no mode is given — the floor is the sample room’s, as it always was', () => {
    const unset = buildCalculation({ ...baseInput, operations: sty4471() });
    const sampleRoom = buildCalculation({ ...baseInput, operations: sty4471(), setupMode: 'SAMPLE_ROOM' });

    expect(unset.setupMode).toBe('SAMPLE_ROOM');
    expect(sampleRoom.threads).toEqual(unset.threads);
    expect(sampleRoom.totalCones).toBe(291);
  });

  it('threads every operation’s machines on the production line, so a repeated machine type counts again', () => {
    const line = buildCalculation({ ...baseInput, operations: sty4471(), setupMode: 'PRODUCTION_LINE' });
    const sampleRoom = buildCalculation({ ...baseInput, operations: sty4471() });

    expect(line.setupMode).toBe('PRODUCTION_LINE');
    // Operations 5 and 6 are two lock stitches on the line, not one machine used twice, so Epic
    // stands on 2 + 2 + the bartack's 2 = 6 cones. Long-run consumption still wins elsewhere.
    expect(line.threads.map((thread) => [thread.brand, thread.threadingCones, thread.cones])).toEqual([
      ['Surfilor', 11, 145],
      ['Gramax', 20, 142],
      ['Epic', 6, 6]
    ]);
    expect(line.totalCones).toBe(293);

    // Only the floor moves — never a metre.
    expect(line.totalMetres).toBe(sampleRoom.totalMetres);

    // The floor is the production-line machine setup, thread by thread and colour by colour.
    for (const setupLine of line.machineSetup.productionLine.lines) {
      expect(line.threads.find((thread) => thread.key === setupLine.key)?.threadingCones).toBe(setupLine.cones);
    }
  });

  it('scales the production line floor by an operation’s machines, and leaves the sample room alone', () => {
    const line = buildCalculation({ ...baseInput, operations: withThreeLockStitches(), setupMode: 'PRODUCTION_LINE' });
    const sampleRoom = buildCalculation({ ...baseInput, operations: withThreeLockStitches(), setupMode: 'SAMPLE_ROOM' });

    expect(line.threads.find((thread) => thread.threadId === 't3')?.threadingCones).toBe(10);
    expect(sampleRoom.threads.find((thread) => thread.threadId === 't3')?.threadingCones).toBe(4);
  });

  it('a one-piece sample needs the cones to thread the room; the same piece on the line needs the line’s', () => {
    const sampleRoom = buildCalculation({ ...baseInput, quantity: 1, operations: sty4471(), setupMode: 'SAMPLE_ROOM' });
    const line = buildCalculation({ ...baseInput, quantity: 1, operations: sty4471(), setupMode: 'PRODUCTION_LINE' });

    expect(sampleRoom.totalCones).toBe(17);
    expect(sampleRoom.totalCones).toBe(sampleRoom.machineSetup.sampleRoom.totalCones);
    expect(line.totalCones).toBe(37);
    expect(line.totalCones).toBe(line.machineSetup.productionLine.totalCones);
  });

  it('keeps ORDER_TOTAL above the cones standing on the line', () => {
    const line = buildCalculation({
      ...baseInput,
      quantity: 1,
      operations: sty4471(),
      roundingMode: 'ORDER_TOTAL',
      setupMode: 'PRODUCTION_LINE'
    });
    expect(line.totalCones).toBe(37);
  });

  it('allocates one machine of each type to the sample room and every operation’s machines to the line', () => {
    const calculation = buildCalculation({ ...baseInput, operations: withThreeLockStitches() });
    const sampleRoom = calculation.machineSetup.sampleRoom;
    const line = calculation.machineSetup.productionLine;

    expect(sampleRoom.allocation.map((entry) => [entry.machineTypeCode, entry.machines])).toEqual([
      ['OL-4', 1],
      ['FL-2', 1],
      ['LS-1', 1],
      ['CS-1', 1],
      ['CS-2', 1],
      ['BT', 1]
    ]);
    expect(sampleRoom.totalMachines).toBe(6);

    expect(
      line.allocation.map((entry) => [entry.machineTypeCode, entry.operationSequences, entry.machines])
    ).toEqual([
      ['OL-4', [1, 3, 4, 7], 4],
      ['FL-2', [2, 11, 12], 3],
      ['LS-1', [5, 6], 4],
      ['CS-1', [8], 1],
      ['CS-2', [9], 1],
      ['BT', [10], 1]
    ]);
    expect(line.totalMachines).toBe(14);
  });

  it('counts a machine before its seam is measured, but not an operation with no machine type', () => {
    const operations = [
      op('a', 1, 'Join the shoulder', 'ol4', 0, {}),
      op('b', 2, 'Press the seam', null, 0, {}),
      op('c', 3, 'Join side seam', 'ol4', 0, {}, { machines: 2 })
    ];

    const line = allocateMachines(operations, MACHINE_TYPES, 'PRODUCTION_LINE');
    expect(line.allocation.map((entry) => [entry.machineTypeCode, entry.operationSequences, entry.machines])).toEqual([
      ['OL-4', [1, 3], 3]
    ]);
    expect(line.totalMachines).toBe(3);
    expect(allocateMachines(operations, MACHINE_TYPES, 'SAMPLE_ROOM').totalMachines).toBe(1);

    // The cones still wait for a seam length: a machine that sews nothing mounts nothing.
    expect(machineSetup(operations, MACHINE_TYPES, THREADS, 'PRODUCTION_LINE').totalCones).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// CR-GOTC-06 — thread names, and metres split by body part
// ---------------------------------------------------------------------------

describe('CR-GOTC-06 — body parts', () => {
  const inPart = (operation: Operation, section?: string): Operation =>
    section === undefined ? operation : { ...operation, section };

  const calculate = (operations: Operation[]) =>
    buildCalculation({
      operations,
      machineTypes: MACHINE_TYPES,
      threads: THREADS,
      quantity: 1000,
      wastagePercent: 10,
      roundingMode: 'PER_THREAD',
      setupMode: 'PRODUCTION_LINE'
    });

  it('names a thread brand first', () => {
    expect(threadName({ brand: 'Astra', ticket: 90 })).toBe('Astra 90');
  });

  it('reads one body part however it was typed, and none as an empty string', () => {
    const operation = op('a', 1, 'Attach sleeve', 'ls1', 50, ls1Threads);
    expect(bodyPartOf(operation)).toBe('');
    expect(bodyPartOf(inPart(operation, '   '))).toBe('');
    expect(bodyPartOf(inPart(operation, '  short   Sleeve '))).toBe('SHORT SLEEVE');
  });

  it('splits a thread’s metres by body part, adding up to the line', () => {
    const { threads } = calculate([
      inPart(op('a', 1, 'Attach sleeve', 'ls1', 50, ls1Threads), 'SLEEVE'),
      inPart(op('b', 2, 'Join neck band', 'ls1', 30, ls1Threads), 'NECK'),
      inPart(op('c', 3, 'Hem sleeve', 'ls1', 20, ls1Threads), 'Sleeve')
    ]);
    // Needle 1.4 + bobbin 1.1 = 2.5 m per metre of seam; × 1,000 pcs × 1.10 wastage.
    expect(threads).toHaveLength(1);
    expect(threads[0]?.metresWithWastage).toBeCloseTo(2750, 2);
    expect(threads[0]?.bodyParts).toEqual([
      { bodyPart: 'SLEEVE', metresWithWastage: 1925 },
      { bodyPart: 'NECK', metresWithWastage: 825 }
    ]);
  });

  it('CR-GOTC-07 — orders body parts by the breakdown, with none entered last', () => {
    const operations = [
      inPart(op('d', 4, 'Hem body', 'ls1', 40, ls1Threads), 'BODY'),
      inPart(op('a', 1, 'Attach label', 'ls1', 10, ls1Threads)),
      inPart(op('c', 3, 'Join neck band', 'ls1', 30, ls1Threads, { colourCode: 'NAVY' }), 'NECK'),
      inPart(op('b', 2, 'Attach sleeve', 'ls1', 50, ls1Threads), 'SLEEVE'),
      inPart(op('e', 5, 'Hem sleeve', 'ls1', 20, ls1Threads, { colourCode: 'NAVY' }), 'Sleeve')
    ];
    expect(bodyPartOrder(operations)).toEqual(['SLEEVE', 'NECK', 'BODY', '']);
    expect(bodyPartOrder([])).toEqual([]);

    // NAVY starts on the neck and only then sews the sleeve; the breakdown reaches SLEEVE first.
    const parts = new Map(
      calculate(operations).threads.map((thread) => [thread.colour, thread.bodyParts.map((part) => part.bodyPart)])
    );
    expect(parts.get('NAVY')).toEqual(['SLEEVE', 'NECK']);
    expect(parts.get('WHITE')).toEqual(['SLEEVE', 'BODY', '']);
  });

  it('never changes a total: the same operations without body parts buy the same cones', () => {
    const operations = [
      op('a', 1, 'Join shoulder', 'ol4', 42, ol4Threads),
      op('b', 2, 'Hem body', 'fl2', 108, fl2Threads),
      op('c', 3, 'Attach label', 'ls1', 12, ls1Threads)
    ];
    const plain = calculate(operations);
    const parted = calculate(operations.map((operation, index) => inPart(operation, `PART ${index}`)));

    const withoutSplit = (calculation: typeof plain): unknown => ({
      ...calculation,
      threads: calculation.threads.map(({ bodyParts: _bodyParts, ...thread }) => thread)
    });
    expect(withoutSplit(parted)).toEqual(withoutSplit(plain));
    for (const thread of plain.threads) {
      expect(thread.bodyParts).toEqual([{ bodyPart: '', metresWithWastage: thread.metresWithWastage }]);
    }
  });

  it('keeps two colours of one thread apart within a body part', () => {
    const { threads } = calculate([
      inPart(op('a', 1, 'Attach sleeve', 'ls1', 50, ls1Threads), 'SLEEVE'),
      inPart(op('b', 2, 'Topstitch sleeve', 'ls1', 50, ls1Threads, { colourCode: 'NAVY' }), 'SLEEVE')
    ]);
    expect(threads.map((thread) => [thread.colour, thread.bodyParts.map((part) => part.bodyPart)])).toEqual([
      ['WHITE', ['SLEEVE']],
      ['NAVY', ['SLEEVE']]
    ]);
  });
});
