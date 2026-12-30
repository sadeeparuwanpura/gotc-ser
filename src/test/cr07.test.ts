import type { Express } from 'express';
import { Workbook } from 'exceljs';
import type { Response } from 'supertest';
import type TestAgent from 'supertest/lib/agent';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN, GARMENT_TECH, PROJECT_MANAGER, signIn, startTestServer, stopTestServer } from './harness';
import { ConeOrderModel } from '../models/cone-order.model';
import type {
  FabricListResponse,
  GarmentDTO,
  MachineTypeListResponse,
  OperationDTO,
  OrderDTO,
  ThreadListResponse,
  ThreadSummaryItem,
  ThreadSummaryResponse
} from '../dto/api-types';

/**
 * CR-GOTC-07 — body parts follow the operation breakdown: the thread summary lists them in its
 * order, and the purchase summary prints them on one line per thread, filled from it.
 */

function body<T>(response: Response): T {
  return response.body as T;
}

function bufferParser(res: Response, callback: (err: Error | null, body: Buffer) => void): void {
  const chunks: Buffer[] = [];
  res.on('data', (chunk: Buffer) => chunks.push(chunk));
  res.on('end', () => callback(null, Buffer.concat(chunks)));
}

let app: Express;
let admin: TestAgent;
let garmentTech: TestAgent;
let projectManager: TestAgent;

let jerseyId = '';
let lockStitchId = '';
let gramaxId = '';
let epicId = '';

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

async function setSection(operationId: string, section: string): Promise<void> {
  await garmentTech.patch(`/api/operations/${operationId}`).send({ section }).expect(200);
}

/** A lock stitch operation in WHITE, one thread on the needle and one on the bobbin. */
async function sew(garmentId: string, name: string, needle: string, bobbin: string, section = ''): Promise<string> {
  const created = body<OperationDTO>(
    await garmentTech
      .post(`/api/garments/${garmentId}/operations`)
      .send({ name, machineTypeId: lockStitchId, seamLengthCm: 40 })
      .expect(201)
  );
  await garmentTech.patch(`/api/operations/${created.id}`).send({ colourCode: 'WHITE', section }).expect(200);
  for (const position of created.positions) {
    await garmentTech
      .patch(`/api/operations/${created.id}/threads`)
      .send({ positionId: position.id, threadId: position.position === 'NEEDLE' ? needle : bobbin })
      .expect(200);
  }
  return created.id;
}

async function summaryOf(styleNumber: string): Promise<ThreadSummaryItem> {
  const response = body<ThreadSummaryResponse>(
    await projectManager.get(`/api/thread-summary?q=${styleNumber}`).expect(200)
  );
  const item = response.items.find((entry) => entry.styleNumber === styleNumber);
  if (!item) throw new Error(`No thread summary for ${styleNumber}.`);
  return item;
}

async function createOrder(garmentId: string): Promise<OrderDTO> {
  return body<OrderDTO>(
    await projectManager.post('/api/orders').send({ garmentId, setupMode: 'PRODUCTION_LINE' }).expect(201)
  );
}

async function readOrder(id: string): Promise<OrderDTO> {
  return body<OrderDTO>(await projectManager.get(`/api/orders/${id}`).expect(200));
}

function namesOn(order: OrderDTO, threadId: string): string[] | undefined {
  return order.lines.find((line) => line.threadId === threadId)?.bodyPartNames;
}

/** Everything on an order's lines except the names, which are all this change may fill. */
function figuresOf(order: OrderDTO): unknown {
  return order.lines.map(({ bodyPartNames: _names, bodyParts: _parts, ...line }) => line);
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
}, 180_000);

afterAll(async () => {
  await stopTestServer();
});

describe('CR-GOTC-07 R1 — body parts in the operation breakdown’s order', () => {
  let garment: GarmentDTO;
  const ids: string[] = [];

  beforeAll(async () => {
    garment = await createGarment('STY-9070');
    ids.push(await sew(garment.id, 'Attach label', gramaxId, gramaxId));
    ids.push(await sew(garment.id, 'Attach sleeve', gramaxId, gramaxId, 'SLEEVE'));
    ids.push(await sew(garment.id, 'Join neck band', gramaxId, epicId, 'NECK'));
    ids.push(await sew(garment.id, 'Hem body', gramaxId, gramaxId, 'BODY'));
    // Epic starts on the neck; the breakdown still reaches the sleeve first.
    ids.push(await sew(garment.id, 'Hem sleeve', gramaxId, epicId, 'SLEEVE'));
  });

  it('sends the order, with "no body part" last, and follows a reorder', async () => {
    const summary = await summaryOf('STY-9070');
    expect(summary.bodyPartOrder).toEqual(['SLEEVE', 'NECK', 'BODY', '']);
    expect(summary.bodyPartCount).toBe(3);
    const epic = summary.lines.find((line) => line.threadId === epicId);
    expect(epic?.bodyParts.map((part) => part.bodyPart)).toEqual(['SLEEVE', 'NECK']);

    const [label = '', sleeve = '', neck = '', hem = '', hemSleeve = ''] = ids;
    const reorder = (orderedIds: string[]) =>
      garmentTech.patch(`/api/garments/${garment.id}/operations/order`).send({ orderedIds }).expect(200);
    await reorder([label, neck, hem, sleeve, hemSleeve]);
    expect((await summaryOf('STY-9070')).bodyPartOrder).toEqual(['NECK', 'BODY', 'SLEEVE', '']);
    await reorder([label, sleeve, neck, hem, hemSleeve]);
  });

  it('writes the Excel rows body part by body part, with cones still adding up to the order', async () => {
    const summary = await summaryOf('STY-9070');
    const response = await projectManager
      .get(`/api/garments/${garment.id}/thread-summary/export`)
      .buffer(true)
      .parse(bufferParser)
      .expect(200);
    const workbook = new Workbook();
    await workbook.xlsx.load(response.body);
    const rows: unknown[][] = [];
    workbook.getWorksheet('Thread summary')?.eachRow({ includeEmpty: true }, (row) => {
      rows.push([1, 2, 7, 8].map((column) => row.getCell(column).value));
    });
    const first = rows.findIndex((row) => row[0] === 'BODY PART') + 1;
    const data = rows.slice(first, rows.findIndex((row) => row[0] === 'TOTAL'));

    expect(data.map((row) => row[0])).toEqual(['SLEEVE', 'SLEEVE', 'NECK', 'NECK', 'BODY', '—']);
    // Both threads have their cones on their own first row, and nowhere else.
    expect(data.map((row) => row[3] !== null)).toEqual([true, true, false, false, false, false]);
    expect(data.reduce((sum, row) => sum + Number(row[3] ?? 0), 0)).toBe(summary.totalCones);
    expect(data.reduce((sum, row) => sum + Number(row[2]), 0)).toBeCloseTo(summary.totalMetres, 1);
  });
});

describe('CR-GOTC-07 R2 — the purchase summary’s body parts', () => {
  it('fills an order made before its style had body parts, and changes nothing else on it', async () => {
    const garment = await createGarment('STY-9071');
    const sleeve = await sew(garment.id, 'Attach sleeve', gramaxId, gramaxId);
    const neck = await sew(garment.id, 'Join neck band', gramaxId, epicId);
    const order = await createOrder(garment.id);
    expect(order.lines.map((line) => line.bodyPartNames)).toEqual([[], []]);

    await setSection(sleeve, 'SLEEVE');
    await setSection(neck, 'NECK');
    const filled = await readOrder(order.id);
    expect(namesOn(filled, gramaxId)).toEqual(['SLEEVE', 'NECK']);
    expect(namesOn(filled, epicId)).toEqual(['NECK']);
    expect(figuresOf(filled)).toEqual(figuresOf(order));

    // The same for a document from before CR-GOTC-06, which has no such path at all.
    await ConeOrderModel.collection.updateOne({ code: order.code }, { $unset: { 'lines.$[].bodyParts': '' } });
    const older = await readOrder(order.id);
    expect(namesOn(older, gramaxId)).toEqual(['SLEEVE', 'NECK']);
    expect(figuresOf(older)).toEqual(figuresOf(order));

    // Every other answer about the order says the same, and nothing is written back to it.
    const approved = body<OrderDTO>(await projectManager.post(`/api/orders/${order.id}/approve`).expect(200));
    expect(namesOn(approved, gramaxId)).toEqual(['SLEEVE', 'NECK']);
    const stored = await ConeOrderModel.findById(order.id);
    expect(stored?.lines.every((line) => line.bodyParts.length === 0)).toBe(true);
  });

  it('keeps what the order recorded, and fills only the gaps', async () => {
    const garment = await createGarment('STY-9072');
    const label = await sew(garment.id, 'Attach label', gramaxId, gramaxId);
    const neck = await sew(garment.id, 'Join neck band', gramaxId, epicId, 'NECK');
    const order = await createOrder(garment.id);
    expect(namesOn(order, gramaxId)).toEqual(['NECK']);

    await setSection(label, 'BODY');
    await setSection(neck, 'COLLAR');
    const reread = await readOrder(order.id);
    // Epic was fully recorded: renaming the part on the style leaves this paper alone.
    expect(namesOn(reread, epicId)).toEqual(['NECK']);
    // Gramax had a gap: the breakdown's parts join the recorded one, which is never dropped.
    expect(namesOn(reread, gramaxId)).toEqual(['BODY', 'COLLAR', 'NECK']);
  });

  it('never guesses: a thread the breakdown no longer uses in that colour stays empty', async () => {
    const garment = await createGarment('STY-9073');
    const sleeve = await sew(garment.id, 'Attach sleeve', gramaxId, gramaxId);
    const order = await createOrder(garment.id);
    await garmentTech
      .patch(`/api/operations/${sleeve}`)
      .send({ section: 'SLEEVE', colourCode: 'NAVY' })
      .expect(200);
    expect(namesOn(await readOrder(order.id), gramaxId)).toEqual([]);

    await garmentTech.delete(`/api/operations/${sleeve}`).expect(204);
    expect(namesOn(await readOrder(order.id), gramaxId)).toEqual([]);
  });
});
