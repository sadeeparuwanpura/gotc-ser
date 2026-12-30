import type { Express } from 'express';
import type { Response } from 'supertest';
import type TestAgent from 'supertest/lib/agent';
import { Workbook } from 'exceljs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ADMIN,
  FABRIC_TECH,
  GARMENT_TECH,
  PROJECT_MANAGER,
  signIn,
  startTestServer,
  stopTestServer
} from './harness';
import { PLM_COLUMNS, type PlmColumnKey } from '../constants/domain';
import { matchPlmThread } from '../services/plm-import.service';
import type {
  FabricDTO,
  FabricListResponse,
  GarmentDTO,
  MachineTypeDTO,
  OperationDTO,
  OrderDTO,
  PlmImportReport,
  ThreadDTO,
  ThreadListResponse,
  ThreadStockResponse
} from '../dto/api-types';

/**
 * CR-GOTC-02 — admin-only deletes (R1), completing production and the thread stock register
 * (R2), and the PLM import / export (R3). Every fixture here is its own garment, so nothing
 * depends on the order the seeded data has been edited in by another suite.
 */

function body<T>(response: Response): T {
  return response.body as T;
}

interface ErrorBody {
  error: { code: string; message: string; details?: Record<string, unknown> };
}

function bufferParser(res: Response, callback: (err: Error | null, body: Buffer) => void): void {
  const chunks: Buffer[] = [];
  res.on('data', (chunk: Buffer) => chunks.push(chunk));
  res.on('end', () => callback(null, Buffer.concat(chunks)));
}

let app: Express;
let admin: TestAgent;
let fabricTech: TestAgent;
let garmentTech: TestAgent;
let projectManager: TestAgent;

let jerseyFabricId: string;
let snls: MachineTypeDTO;
let stockThread: ThreadDTO;
const threadsByBrand = new Map<string, ThreadDTO>();

async function createFixtureGarment(styleNumber: string): Promise<GarmentDTO> {
  return body<GarmentDTO>(
    await admin
      .post('/api/garments')
      .send({
        name: `Fixture ${styleNumber}`,
        styleNumber,
        buyer: 'Nordwear',
        orderQuantity: 1000,
        fabrics: [{ fabricId: jerseyFabricId, parts: ['Body'] }]
      })
      .expect(201)
  );
}

async function createMachineType(
  code: string,
  name: string,
  positions: Array<{ position: string; count: number; consumptionRatio: number }>
): Promise<MachineTypeDTO> {
  return body<MachineTypeDTO>(
    await admin.post('/api/machine-types').send({ name, code, colour: '#336699', positions }).expect(201)
  );
}

async function createThread(brand: string, ticket: number, composition: string): Promise<ThreadDTO> {
  const thread = body<ThreadDTO>(
    await admin.post('/api/threads').send({ brand, ticket, composition, coneYieldM: 5000 }).expect(201)
  );
  threadsByBrand.set(brand, thread);
  return thread;
}

/** One complete SNLS operation threaded entirely with the fixture's own stock thread. */
async function createCompleteGarment(styleNumber: string): Promise<GarmentDTO> {
  const garment = await createFixtureGarment(styleNumber);
  const operation = body<OperationDTO>(
    await admin
      .post(`/api/garments/${garment.id}/operations`)
      .send({ name: 'Join shoulder', machineTypeId: snls.id, seamLengthCm: 40 })
      .expect(201)
  );
  await admin.patch(`/api/operations/${operation.id}`).send({ colourCode: 'WHITE' }).expect(200);
  for (const position of operation.positions) {
    await admin
      .patch(`/api/operations/${operation.id}/threads`)
      .send({ positionId: position.id, threadId: stockThread.id })
      .expect(200);
  }
  return garment;
}

async function placedOrder(garmentId: string, quantity: number): Promise<OrderDTO> {
  const created = body<OrderDTO>(
    await projectManager.post('/api/orders').send({ garmentId, quantity, wastagePercent: 0 }).expect(201)
  );
  await projectManager.post(`/api/orders/${created.id}/approve`).expect(200);
  return body<OrderDTO>(await projectManager.post(`/api/orders/${created.id}/place`).expect(200));
}

beforeAll(async () => {
  app = await startTestServer();
  [admin, fabricTech, garmentTech, projectManager] = await Promise.all([
    signIn(app, ADMIN),
    signIn(app, FABRIC_TECH),
    signIn(app, GARMENT_TECH),
    signIn(app, PROJECT_MANAGER)
  ]);

  const fabrics = body<FabricListResponse>(await admin.get('/api/fabrics').expect(200)).items;
  const jersey = fabrics.find((fabric) => fabric.name === 'Single Jersey 30s');
  if (!jersey) throw new Error('Fixture is missing the seeded Single Jersey 30s fabric.');
  jerseyFabricId = jersey.id;

  snls = await createMachineType('SNLS', 'Single Needle Lock Stitch (PLM)', [
    { position: 'NEEDLE', count: 1, consumptionRatio: 2.5 },
    { position: 'BOBBIN', count: 1, consumptionRatio: 1.5 }
  ]);
  await createMachineType('4OLPU', 'Four Thread Overlock Pull-up', [
    { position: 'NEEDLE', count: 2, consumptionRatio: 4 },
    { position: 'UPPER_LOOPER', count: 1, consumptionRatio: 6 },
    { position: 'LOWER_LOOPER', count: 1, consumptionRatio: 6 }
  ]);
  await createMachineType('DNCS', 'Double Needle Chain Stitch (PLM)', [
    { position: 'NEEDLE', count: 2, consumptionRatio: 3 },
    { position: 'LOWER_LOOPER', count: 1, consumptionRatio: 5 }
  ]);
  await createMachineType('FS', 'Flatseam', [
    { position: 'NEEDLE', count: 4, consumptionRatio: 3 },
    { position: 'LOWER_LOOPER', count: 1, consumptionRatio: 8 },
    { position: 'SPREADER', count: 1, consumptionRatio: 6 }
  ]);

  stockThread = await createThread('Stockline', 80, 'Spun polyester');
  await createThread('Astra', 90, 'Spun polyester');
  await createThread('Seamsoft', 160, 'Textured polyester');
  await createThread('Gral', 120, 'Textured nylon');
}, 180_000);

afterAll(async () => {
  await stopTestServer();
});

// ---------------------------------------------------------------------------
// R1 — deletes are Admin only
// ---------------------------------------------------------------------------

describe('CR-GOTC-02 R1 — deletes are Admin only', () => {
  it('refuses every non-admin delete on the five tabs, whatever the matrix grants them', async () => {
    const garment = await createCompleteGarment('CR2-DEL-1');
    const order = await placedOrder(garment.id, 100);
    const fabric = body<FabricDTO>(
      await admin.post('/api/fabrics').send({ name: 'Rib 1x1', composition: '100% Cotton' }).expect(201)
    );
    const thread = await createThread('Unused', 60, 'Poly');
    const machine = await createMachineType('UNUSED', 'Unused machine', [
      { position: 'NEEDLE', count: 1, consumptionRatio: 1 }
    ]);

    const paths = [
      `/api/garments/${garment.id}`,
      `/api/orders/${order.id}`,
      `/api/threads/${thread.id}`,
      `/api/machine-types/${machine.id}`,
      `/api/fabrics/${fabric.id}`
    ];

    // Each role holds the permission that used to let it delete at least one of these.
    for (const agent of [fabricTech, garmentTech, projectManager]) {
      for (const path of paths) {
        const response = await agent.delete(path).expect(403);
        expect(body<ErrorBody>(response).error.message).toBe('Only an admin can delete this.');
      }
    }

    await admin.delete(`/api/fabrics/${fabric.id}`).expect(204);
    await admin.delete(`/api/threads/${thread.id}`).expect(204);
    await admin.delete(`/api/machine-types/${machine.id}`).expect(204);
    // The style takes its placed order with it — which also keeps the stock tests below clean.
    await admin.delete(`/api/garments/${garment.id}`).expect(204);
    await admin.get(`/api/orders/${order.id}`).expect(404);
  });

  it('lets an admin delete a cone order at any status', async () => {
    const garment = await createCompleteGarment('CR2-DEL-2');
    const order = await placedOrder(garment.id, 100);
    expect(order.status).toBe('Ordered');

    await admin.delete(`/api/orders/${order.id}`).expect(204);
    await admin.get(`/api/orders/${order.id}`).expect(404);
  });

  it('deletes a garment together with its operations and every one of its orders', async () => {
    const garment = await createCompleteGarment('CR2-DEL-3');
    const ordered = await placedOrder(garment.id, 100);
    const pending = body<OrderDTO>(
      await projectManager.post('/api/orders').send({ garmentId: garment.id }).expect(201)
    );

    await admin.delete(`/api/garments/${garment.id}`).expect(204);

    await admin.get(`/api/garments/${garment.id}`).expect(404);
    await admin.get(`/api/garments/${garment.id}/operations`).expect(404);
    await admin.get(`/api/orders/${ordered.id}`).expect(404);
    await admin.get(`/api/orders/${pending.id}`).expect(404);
  });

  it('still refuses an admin a delete that would break another record', async () => {
    const gramax = body<ThreadListResponse>(await admin.get('/api/threads?q=Gramax').expect(200)).items[0];
    expect(gramax).toBeDefined();
    if (!gramax) return;
    const response = await admin.delete(`/api/threads/${gramax.id}`).expect(409);
    expect(body<ErrorBody>(response).error.code).toBe('IN_USE');
  });
});

// ---------------------------------------------------------------------------
// R2 — completing production and the thread stock register
// ---------------------------------------------------------------------------

describe('CR-GOTC-02 R2 — completing production and the thread stock', () => {
  let completedId = '';
  let inProductionCones = 0;
  let completedCones = 0;

  it('refuses to complete an order that has not been placed', async () => {
    const garment = await createCompleteGarment('CR2-STK-0');
    const pending = body<OrderDTO>(
      await projectManager.post('/api/orders').send({ garmentId: garment.id }).expect(201)
    );
    const line = pending.lines[0];
    if (!line) throw new Error('The fixture order has no lines.');

    const response = await projectManager
      .post(`/api/orders/${pending.id}/complete`)
      .send({ lines: [{ threadId: line.threadId, colour: line.colour, cones: 0 }] })
      .expect(409);
    expect(body<ErrorBody>(response).error.code).toBe('INVALID_TRANSITION');
  });

  it('completes an ordered order with the cones left, and refuses a bad count', async () => {
    // 40 cm × (2.5 + 1.5) = 1.6 m a garment × 20,000 = 32,000 m ÷ 5,000 m = 6.4 → 7 cones.
    const garment = await createCompleteGarment('CR2-STK-1');
    const order = await placedOrder(garment.id, 20000);
    const line = order.lines[0];
    if (!line) throw new Error('The fixture order has no lines.');
    completedCones = line.cones;

    // A garment technician holds neither `orders` nor `approve`.
    await garmentTech
      .post(`/api/orders/${order.id}/complete`)
      .send({ lines: [{ threadId: line.threadId, colour: line.colour, cones: 1 }] })
      .expect(403);

    const tooMany = await projectManager
      .post(`/api/orders/${order.id}/complete`)
      .send({ lines: [{ threadId: line.threadId, colour: line.colour, cones: line.cones + 1 }] })
      .expect(422);
    expect(body<ErrorBody>(tooMany).error.message).toBe(
      `Stockline 80 WHITE: cones left cannot be more than the ${line.cones} ordered.`
    );

    const stranger = await projectManager
      .post(`/api/orders/${order.id}/complete`)
      .send({ lines: [{ threadId: stockThread.id, colour: 'NAVY', cones: 1 }] })
      .expect(422);
    expect(body<ErrorBody>(stranger).error.message).toBe(`That thread is not on ${order.code}.`);

    const completed = body<OrderDTO>(
      await projectManager
        .post(`/api/orders/${order.id}/complete`)
        .send({ lines: [{ threadId: line.threadId, colour: 'white', cones: 2.5 }] })
        .expect(200)
    );
    expect(completed.status).toBe('Completed');
    expect(completed.completedByName).toBe('K. Aluthge');
    expect(completed.completedAt).not.toBeNull();
    expect(completed.lines[0]?.remainingCones).toBe(2.5);
    completedId = completed.id;

    // Completed is the end of the road — it cannot be completed twice.
    await projectManager
      .post(`/api/orders/${order.id}/complete`)
      .send({ lines: [{ threadId: line.threadId, colour: line.colour, cones: 1 }] })
      .expect(409);
  });

  it('corrects the count on a completed order only', async () => {
    const corrected = body<OrderDTO>(
      await projectManager
        .patch(`/api/orders/${completedId}/remaining`)
        .send({ lines: [{ threadId: stockThread.id, colour: 'WHITE', cones: 3 }] })
        .expect(200)
    );
    expect(corrected.lines[0]?.remainingCones).toBe(3);
    expect(corrected.status).toBe('Completed');

    const garment = await createCompleteGarment('CR2-STK-2');
    const running = await placedOrder(garment.id, 2000);
    inProductionCones = running.lines[0]?.cones ?? 0;
    const refused = await projectManager
      .patch(`/api/orders/${running.id}/remaining`)
      .send({ lines: [{ threadId: stockThread.id, colour: 'WHITE', cones: 1 }] })
      .expect(409);
    expect(body<ErrorBody>(refused).error.code).toBe('INVALID_TRANSITION');
  });

  it('lists every ordered thread with what was bought, what is running and what is left', async () => {
    const stock = body<ThreadStockResponse>(await admin.get('/api/thread-stock?limit=200').expect(200));
    const row = stock.items.find((item) => item.key === `${stockThread.id}|WHITE`);
    expect(row).toBeDefined();
    if (!row) return;

    expect(row.brand).toBe('Stockline');
    expect(row.orderCount).toBe(2);
    expect(row.conesOrdered).toBe(completedCones + inProductionCones);
    expect(row.conesInProduction).toBe(inProductionCones);
    expect(row.conesAvailable).toBe(3);
    expect(row.conesUsed).toBe(completedCones - 3);
    expect(row.metresAvailable).toBe(15000);
    expect(row.orders.map((ref) => ref.status).sort()).toEqual(['Completed', 'Ordered']);

    // A pending order bought nothing, so it never reaches the register.
    const pendingOnly = row.orders.every((ref) => ref.status === 'Ordered' || ref.status === 'Completed');
    expect(pendingOnly).toBe(true);

    const searched = body<ThreadStockResponse>(await admin.get('/api/thread-stock?q=CR2-STK-1').expect(200));
    expect(searched.items.map((item) => item.key)).toContain(`${stockThread.id}|WHITE`);
    expect(searched.totals.conesAvailable).toBeGreaterThanOrEqual(3);

    // Each order line carries its own split, from the domain module.
    const completedRef = row.orders.find((ref) => ref.status === 'Completed');
    expect(completedRef?.usedCones).toBe(completedCones - 3);
    expect(row.orders.find((ref) => ref.status === 'Ordered')?.usedCones).toBeNull();
  });

  it('counts one line at a time from the stock screen, as used or as left', async () => {
    // Two lines on one order: the needle on the stock thread, the bobbin on Astra.
    const garment = await createFixtureGarment('CR2-STK-3');
    const operation = body<OperationDTO>(
      await admin
        .post(`/api/garments/${garment.id}/operations`)
        .send({ name: 'Tack label', machineTypeId: snls.id, seamLengthCm: 40 })
        .expect(201)
    );
    await admin.patch(`/api/operations/${operation.id}`).send({ colourCode: 'NAVY' }).expect(200);
    const astra = threadsByBrand.get('Astra');
    if (!astra) throw new Error('The fixture has no Astra thread.');
    for (const position of operation.positions) {
      await admin
        .patch(`/api/operations/${operation.id}/threads`)
        .send({ positionId: position.id, threadId: position.position === 'NEEDLE' ? stockThread.id : astra.id })
        .expect(200);
    }
    const order = await placedOrder(garment.id, 20000);
    expect(order.lines).toHaveLength(2);
    const needle = order.lines.find((line) => line.threadId === stockThread.id);
    const bobbin = order.lines.find((line) => line.threadId === astra.id);
    if (!needle || !bobbin) throw new Error('The fixture order is missing a line.');

    const path = `/api/orders/${order.id}/line-count`;
    await garmentTech.patch(path).send({ threadId: needle.threadId, colour: 'NAVY', usedCones: 1 }).expect(403);

    const both = await projectManager
      .patch(path)
      .send({ threadId: needle.threadId, colour: 'NAVY', usedCones: 1, remainingCones: 1 })
      .expect(422);
    expect(body<ErrorBody>(both).error.code).toBe('VALIDATION_FAILED');

    const tooMany = await projectManager
      .patch(path)
      .send({ threadId: needle.threadId, colour: 'NAVY', usedCones: needle.cones + 1 })
      .expect(422);
    expect(body<ErrorBody>(tooMany).error.message).toBe(
      `Stockline 80 NAVY: cones used cannot be more than the ${needle.cones} ordered.`
    );

    // Counted as used: the left-over follows. One line counted is not production complete.
    const first = body<OrderDTO>(
      await projectManager
        .patch(path)
        .send({ threadId: needle.threadId, colour: 'navy', usedCones: needle.cones - 2 })
        .expect(200)
    );
    expect(first.status).toBe('Ordered');
    expect(first.lines.find((line) => line.threadId === stockThread.id)?.remainingCones).toBe(2);

    // The last line counted completes the order, with the same record "Production complete" writes.
    const last = body<OrderDTO>(
      await projectManager
        .patch(path)
        .send({ threadId: bobbin.threadId, colour: 'NAVY', remainingCones: 1 })
        .expect(200)
    );
    expect(last.status).toBe('Completed');
    expect(last.completedByName).toBe('K. Aluthge');

    // Still correctable once completed, and refused before the cones are bought.
    await projectManager
      .patch(path)
      .send({ threadId: bobbin.threadId, colour: 'NAVY', usedCones: 0 })
      .expect(200);
    const pending = body<OrderDTO>(
      await projectManager.post('/api/orders').send({ garmentId: garment.id }).expect(201)
    );
    await projectManager
      .patch(`/api/orders/${pending.id}/line-count`)
      .send({ threadId: needle.threadId, colour: 'NAVY', usedCones: 0 })
      .expect(409);
  });
});

// ---------------------------------------------------------------------------
// R3 — PLM import and export
// ---------------------------------------------------------------------------

type Cells = Partial<Record<PlmColumnKey, string>>;

/** The rows the browser would send for the factory's own sample sheet (header is row 1). */
function sampleSheet(): Array<{ row: number; cells: Cells }> {
  const rows: Cells[] = [
    { sequence: 'SLEEVE' },
    {
      sequence: '2',
      description: 'Attach sleeve to front body',
      machineCode: 'FS',
      machineConversion: '5.2',
      stitchCount: '16-18',
      stitchCountUom: 'SPI',
      needleType: '70/10 Groz',
      needleSize: '70',
      needleThread: 'GRAMEX HL',
      bobbinThread: 'SEAM SOFT 160',
      spreaderThread: 'GRAL',
      cutAllowance: 'N/A',
      seamFinishWidth: '6mm',
      seamAllowance: '3mm',
      footSize: 'FS4N52',
      attachment: 'FSG005T/FSG006',
      comment: 'FSG005(L)\nFSG005(R)',
      criticalOperation: 'FALSE',
      seamLengthCm: '42'
    },
    { sequence: 'NECK' },
    {
      sequence: '1',
      description: 'Join neck band',
      machineCode: 'SNLS',
      needleThread: 'ASTRA 90',
      bobbinThread: 'ASTRA 90',
      footSize: 'SNP351',
      attachment: 'SNLG001',
      criticalOperation: 'TRUE'
    },
    {
      sequence: '4',
      description: 'Attach neck band to body',
      machineCode: '4OLPU',
      needleThread: 'ASTRA 90',
      bobbinThread: 'SEAM SOFT 160',
      spreaderThread: 'SEAM SOFT 160'
    },
    {
      sequence: '5',
      description: 'Attach neck tape',
      machineCode: 'DNCS',
      needleThread: 'ASTRA 90',
      spreaderThread: 'ASTRA 90'
    },
    { sequence: 'PRESSING' },
    { sequence: '1', description: 'Iron sides and bottom hem', machineCode: 'IRON-ST' },
    { sequence: 'FINISHING OPERATION' },
    { sequence: '1', description: 'Final checking top', machineCode: 'MANUAL' },
    // The PLM leaves unused numbered rows in place — nothing to import.
    { sequence: '6', criticalOperation: 'FALSE' }
  ];
  return rows.map((cells, index) => ({ row: index + 2, cells }));
}

describe('CR-GOTC-02 R3 — PLM import', () => {
  it('matches PLM thread text to the library without guessing', () => {
    const threads = [
      { id: 'astra90', brand: 'Astra', ticket: 90, composition: 'Spun', coneYieldM: 5000 },
      { id: 'astra120', brand: 'Astra', ticket: 120, composition: 'Spun', coneYieldM: 5000 },
      { id: 'seamsoft', brand: 'Seamsoft', ticket: 160, composition: 'Textured', coneYieldM: 5000 },
      { id: 'gral', brand: 'Gral', ticket: 120, composition: 'Nylon', coneYieldM: 5000 },
      { id: 'gramax', brand: 'Gramax', ticket: 160, composition: 'Spun', coneYieldM: 5000 }
    ];
    const id = (text: string): string | null => matchPlmThread(text, threads)?.id ?? null;

    expect(id('ASTRA 90')).toBe('astra90');
    expect(id('SEAM SOFT 160')).toBe('seamsoft');
    expect(id('COATS "GRAL" TEX40')).toBe('gral');
    expect(id('BOTTOM LOOPERS:COATS SEAMSOFT; TEX 30')).toBe('seamsoft');
    expect(id('Gramax 160 · Spun · 5000 m')).toBe('gramax');
    // A label saved before CR-GOTC-06, ticket first, still finds its thread.
    expect(id('160 Gramax · Spun · 5000 m')).toBe('gramax');
    // Two Astras and no ticket to choose between them.
    expect(id('COATS ASTRA TEX 27')).toBeNull();
    // A ticket the library does not stock for that brand is a miss, not the nearest thread.
    expect(id('ASTRA 75')).toBeNull();
    // A bare ticket only when one thread has it.
    expect(id('90')).toBe('astra90');
    expect(id('160')).toBeNull();
    expect(id('GRAMEX HL')).toBeNull();
  });

  it('reads sections, leaves out rows that sew nothing and places threads by position', async () => {
    const garment = await createFixtureGarment('CR2-PLM-1');
    const report = body<PlmImportReport>(
      await garmentTech
        .post(`/api/garments/${garment.id}/operations/import-plm`)
        .send({ mode: 'append', dryRun: true, colourCode: 'white', rows: sampleSheet() })
        .expect(200)
    );

    expect(report.ok).toBe(true);
    expect(report.problems).toEqual([]);
    expect(report.sections).toEqual(['SLEEVE', 'NECK', 'PRESSING', 'FINISHING OPERATION']);
    expect(report.skipped.map((row) => [row.row, row.machineCode, row.section])).toEqual([
      [9, 'IRON-ST', 'PRESSING'],
      [11, 'MANUAL', 'FINISHING OPERATION']
    ]);
    expect(report.unmatchedThreads).toEqual([{ text: 'GRAMEX HL', rows: [3] }]);
    expect(report.summary).toEqual({
      rows: 4,
      complete: 3,
      incomplete: 1,
      sections: 4,
      skipped: 2,
      withoutSeamLength: 3
    });
    expect(report.imported).toBe(0);

    const operations = body<OperationDTO[]>(
      await admin.get(`/api/garments/${garment.id}/operations`).expect(200)
    );
    expect(operations).toEqual([]);
  });

  it('names a row once when it uses the same unknown thread in two columns', async () => {
    const garment = await createFixtureGarment('CR2-PLM-6');
    const report = body<PlmImportReport>(
      await admin
        .post(`/api/garments/${garment.id}/operations/import-plm`)
        .send({
          mode: 'append',
          dryRun: true,
          rows: [
            {
              row: 2,
              cells: {
                sequence: '7',
                description: 'Bar tack neck tape edge*2',
                machineCode: 'SNLS',
                needleThread: 'MYSTERY 50',
                bobbinThread: 'MYSTERY 50'
              }
            }
          ]
        })
        .expect(200)
    );
    expect(report.unmatchedThreads).toEqual([{ text: 'MYSTERY 50', rows: [2] }]);
  });

  it('blocks the whole sheet on a machine code GOTC does not know', async () => {
    const garment = await createFixtureGarment('CR2-PLM-2');
    const rows = [
      ...sampleSheet(),
      {
        row: 13,
        cells: { sequence: '1', description: 'Hemming on sleeve - flat', machineCode: '2FLCB-L' }
      }
    ];

    const dry = body<PlmImportReport>(
      await admin
        .post(`/api/garments/${garment.id}/operations/import-plm`)
        .send({ mode: 'append', dryRun: true, rows })
        .expect(200)
    );
    expect(dry.ok).toBe(false);
    expect(dry.problems).toEqual([
      {
        row: 13,
        column: 'Machine Code',
        message:
          '“2FLCB-L” is not a machine type in GOTC. Add it under Machine types with this code, then upload the sheet again.'
      }
    ]);

    const commit = await admin
      .post(`/api/garments/${garment.id}/operations/import-plm`)
      .send({ mode: 'append', dryRun: false, rows })
      .expect(422);
    expect(body<ErrorBody>(commit).error.message).toBe('1 problem in the sheet. Nothing has been saved.');

    const operations = body<OperationDTO[]>(
      await admin.get(`/api/garments/${garment.id}/operations`).expect(200)
    );
    expect(operations).toEqual([]);
  });

  it('refuses the import without the operations permission', async () => {
    const garment = await createFixtureGarment('CR2-PLM-3');
    await projectManager
      .post(`/api/garments/${garment.id}/operations/import-plm`)
      .send({ mode: 'append', dryRun: true, rows: sampleSheet() })
      .expect(403);
  });

  let importedGarmentId = '';

  it('commits in sheet order with sections, the PLM spec and the colour code', async () => {
    const garment = await createFixtureGarment('CR2-PLM-4');
    importedGarmentId = garment.id;
    const report = body<PlmImportReport>(
      await garmentTech
        .post(`/api/garments/${garment.id}/operations/import-plm`)
        .send({ mode: 'append', dryRun: false, colourCode: 'white', rows: sampleSheet() })
        .expect(200)
    );
    expect(report.imported).toBe(4);

    const operations = body<OperationDTO[]>(
      await admin.get(`/api/garments/${garment.id}/operations`).expect(200)
    );
    expect(operations.map((operation) => [operation.sequence, operation.section, operation.name])).toEqual([
      [1, 'SLEEVE', 'Attach sleeve to front body'],
      [2, 'NECK', 'Join neck band'],
      [3, 'NECK', 'Attach neck band to body'],
      [4, 'NECK', 'Attach neck tape']
    ]);

    const [flatseam, lockstitch, overlock, chain] = operations;
    if (!flatseam || !lockstitch || !overlock || !chain) return;

    expect(flatseam.colourCode).toBe('WHITE');
    expect(flatseam.seamLengthCm).toBe(42);
    expect(flatseam.notes).toBe('FSG005(L)\nFSG005(R)');
    expect(flatseam.plm).toMatchObject({
      machineCode: 'FS',
      machineConversion: '5.2',
      stitchCount: '16-18',
      needleThread: 'GRAMEX HL',
      attachment: 'FSG005T/FSG006',
      criticalOperation: false
    });
    const threadAt = (operation: OperationDTO, position: string): string | null =>
      operation.positions.find((entry) => entry.position === position)?.threadId ?? null;

    // Needle text matched nothing, so that position waits for a person.
    expect(threadAt(flatseam, 'NEEDLE')).toBeNull();
    expect(threadAt(flatseam, 'LOWER_LOOPER')).toBe(threadsByBrand.get('Seamsoft')?.id);
    expect(threadAt(flatseam, 'SPREADER')).toBe(threadsByBrand.get('Gral')?.id);

    expect(lockstitch.plm?.criticalOperation).toBe(true);
    expect(threadAt(lockstitch, 'NEEDLE')).toBe(threadsByBrand.get('Astra')?.id);
    expect(threadAt(lockstitch, 'BOBBIN')).toBe(threadsByBrand.get('Astra')?.id);

    // "Bobbin" is the under thread, "spreader" the cover thread.
    expect(threadAt(overlock, 'LOWER_LOOPER')).toBe(threadsByBrand.get('Seamsoft')?.id);
    expect(threadAt(overlock, 'UPPER_LOOPER')).toBe(threadsByBrand.get('Seamsoft')?.id);

    // A chain stitch with an empty bobbin column takes its looper from the spreader column.
    expect(threadAt(chain, 'LOWER_LOOPER')).toBe(threadsByBrand.get('Astra')?.id);
    expect(chain.isComplete).toBe(true);
  });

  it('exports the PLM layout, and the export re-imports to the same assignments', async () => {
    const response = await admin
      .get(`/api/garments/${importedGarmentId}/operations/plm-export`)
      .buffer(true)
      .parse(bufferParser)
      .expect(200);
    expect(response.headers['content-disposition']).toBe('attachment; filename="CR2-PLM-4-PLM.xlsx"');

    const workbook = new Workbook();
    await workbook.xlsx.load(response.body);
    const sheet = workbook.getWorksheet('Operation Breakdown');
    if (!sheet) throw new Error('The export has no Operation Breakdown sheet.');

    const text = (rowNumber: number, column: number): string => {
      const value = sheet.getRow(rowNumber).getCell(column).value;
      return value === null || value === undefined ? '' : String(value);
    };

    const headers = PLM_COLUMNS.map((_, index) => text(1, index + 1));
    expect(headers).toEqual(PLM_COLUMNS.map((column) => column.header));

    // Headings, then sequence numbers restarting under each one — the PLM's own shape.
    expect([text(2, 1), text(3, 1), text(3, 2), text(3, 3)]).toEqual([
      'SLEEVE',
      '1',
      'Attach sleeve to front body',
      'FS'
    ]);
    expect([text(4, 1), text(5, 1), text(6, 1), text(7, 1)]).toEqual(['NECK', '1', '2', '3']);

    // Unassigned keeps the PLM's own words; assigned writes the exact GOTC label.
    const column = (key: PlmColumnKey): number => PLM_COLUMNS.findIndex((entry) => entry.key === key) + 1;
    expect(text(3, column('needleThread'))).toBe('GRAMEX HL');
    expect(text(3, column('bobbinThread'))).toBe('Seamsoft 160 · Textured polyester · 5000 m');
    expect(text(3, column('seamLengthCm'))).toBe('42');
    expect(text(3, column('colourCode'))).toBe('WHITE');

    // Read it back the way the browser would, and import it onto a fresh style.
    const rows: Array<{ row: number; cells: Cells }> = [];
    for (let rowNumber = 2; rowNumber <= sheet.rowCount; rowNumber += 1) {
      const cells: Cells = {};
      PLM_COLUMNS.forEach((entry, index) => {
        cells[entry.key] = text(rowNumber, index + 1);
      });
      rows.push({ row: rowNumber, cells });
    }

    const copy = await createFixtureGarment('CR2-PLM-5');
    const report = body<PlmImportReport>(
      await admin
        .post(`/api/garments/${copy.id}/operations/import-plm`)
        .send({ mode: 'append', dryRun: false, rows })
        .expect(200)
    );
    expect(report.imported).toBe(4);

    const original = body<OperationDTO[]>(
      await admin.get(`/api/garments/${importedGarmentId}/operations`).expect(200)
    );
    const reimported = body<OperationDTO[]>(await admin.get(`/api/garments/${copy.id}/operations`).expect(200));
    const shape = (operations: OperationDTO[]): unknown =>
      operations.map((operation) => ({
        section: operation.section,
        name: operation.name,
        machine: operation.machineTypeCode,
        seam: operation.seamLengthCm,
        colour: operation.colourCode,
        threads: operation.positions.map((position) => [position.position, position.threadId])
      }));
    expect(shape(reimported)).toEqual(shape(original));
  });
});
