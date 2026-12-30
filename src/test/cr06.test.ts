import type { Express } from 'express';
import { Workbook } from 'exceljs';
import type { Response } from 'supertest';
import type TestAgent from 'supertest/lib/agent';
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
import { ConeOrderModel } from '../models/cone-order.model';
import type {
  CalculationDTO,
  FabricListResponse,
  GarmentDTO,
  GarmentListResponse,
  ImportReport,
  MachineTypeListResponse,
  OperationDTO,
  OrderDTO,
  OrderListResponse,
  ThreadListResponse,
  ThreadStockResponse,
  ThreadSummaryItem,
  ThreadSummaryResponse
} from '../dto/api-types';

/**
 * CR-GOTC-06 — the garment thread summary: every thread a style uses, by body part, on screen,
 * on the purchase summary and as an Excel sheet; and threads named brand first ("Astra 90").
 */

function body<T>(response: Response): T {
  return response.body as T;
}

function bufferParser(res: Response, callback: (err: Error | null, body: Buffer) => void): void {
  const chunks: Buffer[] = [];
  res.on('data', (chunk: Buffer) => chunks.push(chunk));
  res.on('end', () => callback(null, Buffer.concat(chunks)));
}

interface ErrorBody {
  error: { code: string; message: string };
}

let app: Express;
let admin: TestAgent;
let garmentTech: TestAgent;
let projectManager: TestAgent;

let jerseyId = '';
let lockStitchId = '';
let gramaxId = '';
let epicId = '';
let garment: GarmentDTO;
const operations: OperationDTO[] = [];

async function createGarment(styleNumber: string): Promise<GarmentDTO> {
  return body<GarmentDTO>(
    await admin
      .post('/api/garments')
      .send({
        name: 'Panelled polo',
        styleNumber,
        buyer: 'Nordwear',
        orderQuantity: 1000,
        fabrics: [{ fabricId: jerseyId, parts: ['Body'] }]
      })
      .expect(201)
  );
}

/** A lock stitch operation, Gramax on the needle and `bobbin` underneath, in WHITE. */
async function sew(
  garmentId: string,
  name: string,
  seamLengthCm: number,
  bobbin: string,
  section?: string
): Promise<OperationDTO> {
  const created = body<OperationDTO>(
    await garmentTech
      .post(`/api/garments/${garmentId}/operations`)
      .send({ name, machineTypeId: lockStitchId, seamLengthCm })
      .expect(201)
  );
  await garmentTech
    .patch(`/api/operations/${created.id}`)
    .send({ colourCode: 'WHITE', ...(section === undefined ? {} : { section }) })
    .expect(200);
  let latest = created;
  for (const position of created.positions) {
    latest = body<OperationDTO>(
      await garmentTech
        .patch(`/api/operations/${created.id}/threads`)
        .send({ positionId: position.id, threadId: position.position === 'NEEDLE' ? gramaxId : bobbin })
        .expect(200)
    );
  }
  return latest;
}

async function summaryOf(styleNumber: string): Promise<ThreadSummaryItem> {
  const response = body<ThreadSummaryResponse>(
    await projectManager.get(`/api/thread-summary?q=${styleNumber}`).expect(200)
  );
  const item = response.items.find((entry) => entry.styleNumber === styleNumber);
  if (!item) throw new Error(`No thread summary for ${styleNumber}.`);
  return item;
}

async function calculationOf(garmentId: string): Promise<CalculationDTO> {
  return body<CalculationDTO>(
    await projectManager.get(`/api/garments/${garmentId}/calculation?setupMode=PRODUCTION_LINE`).expect(200)
  );
}

beforeAll(async () => {
  app = await startTestServer();
  [admin, garmentTech, projectManager] = await Promise.all([
    signIn(app, ADMIN),
    signIn(app, GARMENT_TECH),
    signIn(app, PROJECT_MANAGER)
  ]);

  const threads = body<ThreadListResponse>(await admin.get('/api/threads?limit=200').expect(200)).items;
  gramaxId = threads.find((thread) => thread.brand === 'Gramax')?.id ?? '';
  epicId = threads.find((thread) => thread.brand === 'Epic')?.id ?? '';
  jerseyId =
    body<FabricListResponse>(await admin.get('/api/fabrics').expect(200)).items.find(
      (fabric) => fabric.name === 'Single Jersey 30s'
    )?.id ?? '';
  lockStitchId =
    body<MachineTypeListResponse>(await admin.get('/api/machine-types?limit=200').expect(200)).items.find(
      (machineType) => machineType.code === 'LS-1'
    )?.id ?? '';
  if (!gramaxId || !epicId || !jerseyId || !lockStitchId) throw new Error('Fixture is missing seeded data.');

  // Gramax sews the sleeve twice and the neck once; Epic only ever sits under the neck.
  garment = await createGarment('STY-9060');
  operations.push(await sew(garment.id, 'Attach sleeve', 50, gramaxId, '  sleeve '));
  operations.push(await sew(garment.id, 'Join neck band', 30, epicId, 'NECK'));
  operations.push(await sew(garment.id, 'Hem sleeve', 20, gramaxId, 'Sleeve'));
}, 180_000);

afterAll(async () => {
  await stopTestServer();
});

describe('CR-GOTC-06 — the body part of an operation', () => {
  it('is stored in capitals and trimmed, and can be cleared', async () => {
    const saved = body<OperationDTO[]>(await admin.get(`/api/garments/${garment.id}/operations`).expect(200));
    expect(saved.map((operation) => operation.section)).toEqual(['SLEEVE', 'NECK', 'SLEEVE']);

    const id = operations[1]?.id ?? '';
    const cleared = body<OperationDTO>(await garmentTech.patch(`/api/operations/${id}`).send({ section: '' }).expect(200));
    expect(cleared.section).toBe('');
    expect((await summaryOf('STY-9060')).operationsWithoutBodyPart).toBe(1);
    await garmentTech.patch(`/api/operations/${id}`).send({ section: 'neck' }).expect(200);
  });

  it('refuses one longer than 60 characters, and needs the operations permission', async () => {
    const id = operations[0]?.id ?? '';
    const refused = await garmentTech.patch(`/api/operations/${id}`).send({ section: 'X'.repeat(61) }).expect(422);
    expect(body<ErrorBody>(refused).error.message).toBe('Body part can be up to 60 characters.');
    await projectManager.patch(`/api/operations/${id}`).send({ section: 'BODY' }).expect(403);
  });
});

describe('CR-GOTC-06 R1 — the garment thread summary', () => {
  it('needs a session, and is open to every role', async () => {
    const request = (await import('supertest')).default;
    await request(app).get('/api/thread-summary').expect(401);
    await request(app).get(`/api/garments/${garment.id}/thread-summary/export`).expect(401);
    const fabricTech = await signIn(app, FABRIC_TECH);
    await fabricTech.get('/api/thread-summary').expect(200);
  });

  it('lists every thread variation with its metres split by body part', async () => {
    const summary = await summaryOf('STY-9060');
    const calculation = await calculationOf(garment.id);

    expect(summary).toMatchObject({
      garmentId: garment.id,
      garmentName: 'Panelled polo',
      orderQuantity: 1000,
      threadCount: 2,
      colourCount: 1,
      bodyPartCount: 2,
      operationCount: 3,
      incompleteOperationCount: 0,
      operationsWithoutSeamLength: 0,
      operationsWithoutBodyPart: 0
    });

    const gramax = summary.lines.find((line) => line.threadId === gramaxId);
    const epic = summary.lines.find((line) => line.threadId === epicId);
    // Twice on the sleeve is one SLEEVE row, in order of first use.
    expect(gramax?.bodyParts.map((part) => part.bodyPart)).toEqual(['SLEEVE', 'NECK']);
    expect(epic?.bodyParts.map((part) => part.bodyPart)).toEqual(['NECK']);

    // The split adds up to the line, and the lines are the garment screen's own.
    for (const line of summary.lines) {
      const split = line.bodyParts.reduce((sum, part) => sum + part.metresWithWastage, 0);
      expect(split).toBeCloseTo(line.metresWithWastage, 1);
      const onScreen = calculation.threads.find((thread) => thread.key === line.key);
      expect([line.metresWithWastage, line.cones]).toEqual([onScreen?.metresWithWastage, onScreen?.cones]);
    }
    expect(summary.totalCones).toBe(calculation.totalCones);
    expect(summary.totalMetres).toBe(calculation.totalMetres);
  });

  it('agrees with the garment library, and searches and pages the same way', async () => {
    const [library, summaries] = [
      body<GarmentListResponse>(await admin.get('/api/garments?limit=200').expect(200)),
      body<ThreadSummaryResponse>(await admin.get('/api/thread-summary?limit=200').expect(200))
    ];
    expect(summaries.total).toBe(library.total);
    expect(summaries.items.map((item) => [item.styleNumber, item.totalCones])).toEqual(
      library.items.map((item) => [item.styleNumber, item.totalCones ?? 0])
    );
    expect(library.items.find((item) => item.styleNumber === 'STY-4471')?.totalCones).toBe(293);

    const page = body<ThreadSummaryResponse>(await admin.get('/api/thread-summary?page=2&limit=1').expect(200));
    expect(page.items).toHaveLength(1);
    expect(page.items[0]?.styleNumber).toBe(library.items[1]?.styleNumber);
  });

  it('says what it is missing: no seam length, no body part, an unfinished operation', async () => {
    const draft = await createGarment('STY-9061');
    await sew(draft.id, 'Attach label', 0, gramaxId);
    await garmentTech.post(`/api/garments/${draft.id}/operations`).send({ name: 'Join shoulder' }).expect(201);

    const summary = await summaryOf('STY-9061');
    expect(summary).toMatchObject({
      operationCount: 2,
      incompleteOperationCount: 1,
      operationsWithoutSeamLength: 2,
      // "Join shoulder" has no thread yet, so it puts no row in the summary to label.
      operationsWithoutBodyPart: 1,
      bodyPartCount: 0,
      totalMetres: 0,
      totalCones: 0
    });
    // The thread is still listed — the point is to see every thread the style uses.
    expect(summary.lines.map((line) => [line.brand, line.bodyParts])).toEqual([
      ['Gramax', [{ bodyPart: '', metresWithWastage: 0 }]]
    ]);
  });
});

describe('CR-GOTC-06 R4 — the thread summary as Excel', () => {
  async function download(garmentId: string): Promise<{ disposition: string; rows: unknown[][]; workbook: Workbook }> {
    const response = await projectManager
      .get(`/api/garments/${garmentId}/thread-summary/export`)
      .buffer(true)
      .parse(bufferParser)
      .expect(200);
    expect(response.headers['content-type']).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    const workbook = new Workbook();
    await workbook.xlsx.load(response.body);
    const sheet = workbook.getWorksheet('Thread summary');
    if (!sheet) throw new Error('The export has no Thread summary sheet.');
    const rows: unknown[][] = [];
    sheet.eachRow({ includeEmpty: true }, (row) => {
      rows.push(Array.from({ length: 8 }, (_, index) => row.getCell(index + 1).value));
    });
    return { disposition: String(response.headers['content-disposition']), rows, workbook };
  }

  it('writes the factory format, one row per body part and thread, cones once per thread', async () => {
    const summary = await summaryOf('STY-9060');
    const { disposition, rows, workbook } = await download(garment.id);
    expect(disposition).toBe('attachment; filename="STY-9060-thread-summary.xlsx"');

    const headerIndex = rows.findIndex((row) => row[0] === 'BODY PART');
    expect(rows[headerIndex]).toEqual([
      'BODY PART',
      'THREAD',
      'TICKET',
      'TEX',
      'COMPOSITION',
      'COLOUR',
      'TOTAL METRES',
      'CONES'
    ]);

    const expected = summary.lines.flatMap((line) =>
      line.bodyParts.map((part, index) => [
        part.bodyPart,
        line.brand,
        line.ticket,
        line.tex ?? '—',
        line.composition,
        line.colour,
        part.metresWithWastage,
        index === 0 ? line.cones : null
      ])
    );
    expect(expected).toHaveLength(3);
    expect(rows.slice(headerIndex + 1, headerIndex + 4)).toEqual(expected);

    const total = rows[headerIndex + 4];
    const first = headerIndex + 2;
    expect(total?.[0]).toBe('TOTAL');
    expect(total?.[6]).toEqual({ formula: `SUM(G${first}:G${first + 2})`, result: summary.totalMetres });
    expect(total?.[7]).toEqual({ formula: `SUM(H${first}:H${first + 2})`, result: summary.totalCones });
    // The cones column really does add up to what is bought.
    expect(expected.reduce((sum, row) => sum + Number(row[7] ?? 0), 0)).toBe(summary.totalCones);

    const heading = Object.fromEntries(rows.slice(1, 6).map((row) => [String(row[0]), row[1]]));
    expect(heading).toEqual({
      STYLE: 'STY-9060',
      GARMENT: 'Panelled polo',
      BUYER: 'Nordwear',
      'ORDER QUANTITY': 1000,
      'WASTAGE %': summary.wastagePercent
    });
    expect(workbook.getWorksheet('Thread summary')?.autoFilter).toBeTruthy();
  });

  it('still opens for a style with no threads, and 404s an unknown one', async () => {
    const empty = await createGarment('STY-9062');
    const { rows } = await download(empty.id);
    expect(rows.some((row) => row[0] === 'No threads on this style yet.')).toBe(true);
    await admin.get('/api/garments/000000000000000000000000/thread-summary/export').expect(404);
  });
});

describe('CR-GOTC-06 R3 — the purchase summary by body part', () => {
  it('freezes the split with the order, and changing the style later leaves it alone', async () => {
    const order = body<OrderDTO>(
      await projectManager
        .post('/api/orders')
        .send({ garmentId: garment.id, setupMode: 'PRODUCTION_LINE' })
        .expect(201)
    );
    const summary = await summaryOf('STY-9060');
    expect(order.lines.map((line) => [line.threadId, line.cones, line.bodyParts])).toEqual(
      summary.lines.map((line) => [line.threadId, line.cones, line.bodyParts])
    );

    await garmentTech.patch(`/api/operations/${operations[0]?.id}`).send({ section: 'BODY' }).expect(200);
    const reread = body<OrderDTO>(await projectManager.get(`/api/orders/${order.id}`).expect(200));
    expect(reread.lines).toEqual(order.lines);
    await garmentTech.patch(`/api/operations/${operations[0]?.id}`).send({ section: 'SLEEVE' }).expect(200);
  });

  it('reads an order made before the change as having no body parts', async () => {
    const listed = body<OrderListResponse>(await admin.get('/api/orders?limit=200').expect(200)).items[0];
    if (!listed) throw new Error('Expected a seeded order.');
    // Exactly what an older document looks like: no such path on its lines.
    await ConeOrderModel.collection.updateOne({ code: listed.code }, { $unset: { 'lines.$[].bodyParts': '' } });

    const order = body<OrderDTO>(await admin.get(`/api/orders/${listed.id}`).expect(200));
    expect(order.lines.length).toBeGreaterThan(0);
    expect(order.lines.every((line) => line.bodyParts.length === 0)).toBe(true);
  });
});

describe('CR-GOTC-06 R2 — threads are named brand first', () => {
  it('names them "Gramax 160" on operations and in the refusal to delete one', async () => {
    const saved = body<OperationDTO[]>(await admin.get(`/api/garments/${garment.id}/operations`).expect(200));
    expect(saved[1]?.threadCells).toEqual(['BOBBIN - 1 - EPIC 120 - WHITE', 'NEEDLE - 1 - GRAMAX 160 - WHITE']);

    const refused = await admin.delete(`/api/threads/${gramaxId}`).expect(409);
    expect(body<ErrorBody>(refused).error.message).toMatch(/^Gramax 160 is assigned to /);
  });

  it('finds a thread in stock by the name it is shown with', async () => {
    const list = body<OrderListResponse>(await admin.get('/api/orders?q=STY-9060').expect(200)).items;
    await projectManager.post(`/api/orders/${list[0]?.id}/approve`).expect(200);
    await projectManager.post(`/api/orders/${list[0]?.id}/place`).expect(200);
    const found = body<ThreadStockResponse>(await admin.get('/api/thread-stock?q=gramax%20160').expect(200));
    expect(found.items.length).toBeGreaterThan(0);
    expect(found.items.every((row) => row.brand === 'Gramax' && row.ticket === 160)).toBe(true);
  });

  it('imports the Body part column, and a template saved before it with the old thread labels', async () => {
    const target = await createGarment('STY-9063');
    const position = { thread: '', threads: '', colour: '' };
    const row = (excelRow: number, label: string, section?: string): Record<string, unknown> => ({
      row: excelRow,
      sequence: String(excelRow - 1),
      name: `Operation ${excelRow - 1}`,
      ...(section === undefined ? {} : { section }),
      machineType: 'LS-1',
      seamLengthCm: '30',
      colourCode: 'WHITE',
      notes: '',
      positions: { NEEDLE: { ...position, thread: label }, BOBBIN: { thread: label, colour: '' } }
    });
    const gramax = body<ThreadListResponse>(await admin.get('/api/threads?q=gramax').expect(200)).items[0];
    if (!gramax) throw new Error('Expected the seeded Gramax.');
    const tail = `${gramax.composition} · ${gramax.coneYieldM} m`;

    const send = async (rows: Record<string, unknown>[], dryRun: boolean): Promise<ImportReport> =>
      body<ImportReport>(
        await garmentTech
          .post(`/api/garments/${target.id}/operations/import`)
          .send({ mode: 'append', dryRun, rows })
          .expect(200)
      );

    const tooLong = await send([row(2, `Gramax 160 · ${tail}`, 'X'.repeat(61))], true);
    expect(tooLong.problems).toEqual([
      { row: 2, column: 'Body part', message: 'Body part can be up to 60 characters.' }
    ]);

    const report = await send([row(2, `Gramax 160 · ${tail}`, ' sleeve '), row(3, `160 Gramax · ${tail}`)], false);
    expect(report.ok).toBe(true);
    const saved = body<OperationDTO[]>(await admin.get(`/api/garments/${target.id}/operations`).expect(200));
    expect(saved.map((operation) => operation.section)).toEqual(['SLEEVE', '']);
    expect(saved.every((operation) => operation.positions.every((entry) => entry.threadId === gramax.id))).toBe(true);
  });
});
