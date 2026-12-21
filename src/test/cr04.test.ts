import type { Express } from 'express';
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
import type {
  CalculationDTO,
  FabricDTO,
  FabricListResponse,
  GarmentDTO,
  GarmentListResponse,
  OperationDTO,
  OrderDTO,
  OrderListResponse
} from '../dto/api-types';

/**
 * CR-GOTC-04 — the operation breakdown and the cone order made for the sample room or the
 * production line (R1, R2), a style's threads matching requirements (R3), and fabrics added to
 * a style after it is created (R4). R5 — the operations legend — is client-only.
 */

function body<T>(response: Response): T {
  return response.body as T;
}

interface ErrorBody {
  error: { code: string; message: string; details?: Record<string, unknown> };
}

const MODE_MESSAGE = 'Choose the sample room or the production line.';

let app: Express;
let admin: TestAgent;
let fabricTech: TestAgent;
let garmentTech: TestAgent;
let projectManager: TestAgent;

const styleId: Record<string, string> = {};
const fabricByName = new Map<string, FabricDTO>();

function fabric(name: string): FabricDTO {
  const found = fabricByName.get(name);
  if (!found) throw new Error(`Fixture is missing the seeded ${name} fabric.`);
  return found;
}

async function calculation(garmentId: string, query = ''): Promise<CalculationDTO> {
  return body<CalculationDTO>(await admin.get(`/api/garments/${garmentId}/calculation${query}`).expect(200));
}

async function createOrder(payload: Record<string, unknown>): Promise<OrderDTO> {
  return body<OrderDTO>(await projectManager.post('/api/orders').send(payload).expect(201));
}

beforeAll(async () => {
  app = await startTestServer();
  [admin, fabricTech, garmentTech, projectManager] = await Promise.all([
    signIn(app, ADMIN),
    signIn(app, FABRIC_TECH),
    signIn(app, GARMENT_TECH),
    signIn(app, PROJECT_MANAGER)
  ]);

  const garments = body<GarmentListResponse>(await admin.get('/api/garments').expect(200)).items;
  for (const garment of garments) styleId[garment.styleNumber] = garment.id;

  const fabrics = body<FabricListResponse>(await admin.get('/api/fabrics').expect(200)).items;
  for (const entry of fabrics) fabricByName.set(entry.name, entry);
}, 180_000);

afterAll(async () => {
  await stopTestServer();
});

// ---------------------------------------------------------------------------
// R1 / R2 — the sample room or the production line
// ---------------------------------------------------------------------------

describe('CR-GOTC-04 R2 — a cone order for the sample room or the production line', () => {
  it('previews and orders for the production line, threading every operation’s machines', async () => {
    const garmentId = styleId['STY-4471'] ?? '';

    const unset = await calculation(garmentId);
    expect(unset.setupMode).toBe('SAMPLE_ROOM');
    expect(unset.totalCones).toBe(291);

    // Operations 5 and 6 are two lock stitches on the line, so Epic needs 6 cones, not 4.
    const preview = await calculation(garmentId, '?setupMode=PRODUCTION_LINE');
    expect(preview.setupMode).toBe('PRODUCTION_LINE');
    expect(preview.totalCones).toBe(293);
    expect(preview.threads.find((thread) => thread.brand === 'Epic')?.threadingCones).toBe(6);

    const order = await createOrder({ garmentId, setupMode: 'PRODUCTION_LINE' });
    expect(order.setupMode).toBe('PRODUCTION_LINE');
    expect(order.quantity).toBe(12000);
    expect(order.totalCones).toBe(preview.totalCones);
    expect(order.lines.map((line) => [line.brand, line.cones])).toEqual(
      preview.threads.map((thread) => [thread.brand, thread.cones])
    );
    expect(order.rows).toHaveLength(12);
    expect(order.rows.every((row) => row.machines === 1)).toBe(true);

    const register = body<OrderListResponse>(await admin.get('/api/orders?q=STY-4471').expect(200));
    expect(register.items.find((item) => item.id === order.id)?.setupMode).toBe('PRODUCTION_LINE');
  });

  it('shows the production thread requirement in the garment library, as the garment screen does', async () => {
    const library = body<GarmentListResponse>(await admin.get('/api/garments?q=STY-4471').expect(200));
    const line = await calculation(styleId['STY-4471'] ?? '', '?setupMode=PRODUCTION_LINE');
    expect(library.items[0]?.totalCones).toBe(293);
    expect(library.items[0]?.totalCones).toBe(line.totalCones);
  });

  it('orders a sample run for the sample room at the pieces asked for', async () => {
    const garmentId = styleId['STY-4471'] ?? '';
    const preview = await calculation(garmentId, '?setupMode=SAMPLE_ROOM&quantity=3');

    const order = await createOrder({ garmentId, setupMode: 'SAMPLE_ROOM', quantity: 3 });
    expect(order.setupMode).toBe('SAMPLE_ROOM');
    expect(order.quantity).toBe(3);
    // Three pieces consume a sliver of each cone; what the room needs is every machine threaded.
    expect(order.totalCones).toBe(17);
    expect(order.totalCones).toBe(preview.totalCones);
    expect(order.totalCones).toBe(preview.machineSetup.sampleRoom.totalCones);
  });

  it('is the sample room order it always was when no mode is sent', async () => {
    const order = await createOrder({ garmentId: styleId['STY-4471'] });
    expect(order.setupMode).toBe('SAMPLE_ROOM');
    expect(order.totalCones).toBe(291);
  });

  it('carries an operation’s machines into the production line order and its rows, not the sample room’s', async () => {
    const garmentId = styleId['STY-4471'] ?? '';
    const operations = body<OperationDTO[]>(await admin.get(`/api/garments/${garmentId}/operations`).expect(200));
    const neckband = operations.find((operation) => operation.sequence === 5);
    if (!neckband) throw new Error('STY-4471 has no operation 5.');
    await admin.patch(`/api/operations/${neckband.id}`).send({ machines: 3 }).expect(200);

    const line = await createOrder({ garmentId, setupMode: 'PRODUCTION_LINE' });
    const epic = line.lines.find((entry) => entry.brand === 'Epic');
    expect(epic?.threadingCones).toBe(10);
    expect(epic?.cones).toBe(10);
    expect(line.rows.find((row) => row.sequence === 5)?.machines).toBe(3);

    const preview = await calculation(garmentId, '?setupMode=PRODUCTION_LINE');
    expect(preview.machineSetup.productionLine.totalMachines).toBe(14);
    expect(preview.machineSetup.sampleRoom.totalMachines).toBe(6);

    // The sample room still threads its one lock stitch once.
    const sampleRoom = await createOrder({ garmentId, setupMode: 'SAMPLE_ROOM' });
    expect(sampleRoom.lines.find((entry) => entry.brand === 'Epic')?.cones).toBe(4);

    await admin.patch(`/api/operations/${neckband.id}`).send({ machines: 1 }).expect(200);
  });

  it('refuses a mode that is neither, on the order and on the preview', async () => {
    const refused = await projectManager
      .post('/api/orders')
      .send({ garmentId: styleId['STY-4471'], setupMode: 'FACTORY' })
      .expect(422);
    expect(body<ErrorBody>(refused).error).toMatchObject({ code: 'VALIDATION_FAILED', message: MODE_MESSAGE });

    await admin.get(`/api/garments/${styleId['STY-4471'] ?? ''}/calculation?setupMode=FACTORY`).expect(422);
  });
});

// ---------------------------------------------------------------------------
// R3 — threads matching requirements
// ---------------------------------------------------------------------------

describe('CR-GOTC-04 R3 — threads matching requirements', () => {
  const REQUIREMENTS = 'Needle thread to match the body shade.\nContrast bartack in C9573 on the neck tape.';

  it('is entered with the style, edited, and deleted by clearing it — by anyone with `info`', async () => {
    const created = body<GarmentDTO>(
      await admin
        .post('/api/garments')
        .send({
          name: 'Fixture tee',
          styleNumber: 'STY-9040',
          buyer: 'Nordwear',
          orderQuantity: 500,
          fabrics: [{ fabricId: fabric('Single Jersey 30s').id, parts: ['Body'] }],
          threadMatchingRequirements: `  ${REQUIREMENTS}  `
        })
        .expect(201)
    );
    expect(created.threadMatchingRequirements).toBe(REQUIREMENTS);

    const read = body<GarmentDTO>(await fabricTech.get(`/api/garments/${created.id}`).expect(200));
    expect(read.threadMatchingRequirements).toBe(REQUIREMENTS);

    // Writes need `info`, like the rest of the garment information.
    await fabricTech.patch(`/api/garments/${created.id}`).send({ threadMatchingRequirements: '' }).expect(403);
    await garmentTech.patch(`/api/garments/${created.id}`).send({ threadMatchingRequirements: '' }).expect(403);

    const edited = body<GarmentDTO>(
      await admin
        .patch(`/api/garments/${created.id}`)
        .send({ threadMatchingRequirements: 'Match the body shade throughout.' })
        .expect(200)
    );
    expect(edited.threadMatchingRequirements).toBe('Match the body shade throughout.');

    const tooLong = await admin
      .patch(`/api/garments/${created.id}`)
      .send({ threadMatchingRequirements: 'x'.repeat(2001) })
      .expect(422);
    expect(body<ErrorBody>(tooLong).error.message).toBe(
      'Threads matching requirements must be 2,000 characters or fewer.'
    );

    const deleted = body<GarmentDTO>(
      await admin.patch(`/api/garments/${created.id}`).send({ threadMatchingRequirements: '' }).expect(200)
    );
    expect(deleted.threadMatchingRequirements).toBe('');
    // Nothing else on the style moved.
    expect(deleted.fabrics).toHaveLength(1);
    expect(deleted.orderQuantity).toBe(500);
  });

  it('reads as empty on a style that never had any', async () => {
    const seeded = body<GarmentDTO>(await admin.get(`/api/garments/${styleId['STY-4488'] ?? ''}`).expect(200));
    expect(seeded.threadMatchingRequirements).toBe('');
  });

  it('is frozen onto a cone order, and goes with the style when it is duplicated', async () => {
    const garmentId = styleId['STY-4471'] ?? '';
    await admin.patch(`/api/garments/${garmentId}`).send({ threadMatchingRequirements: REQUIREMENTS }).expect(200);

    const order = await createOrder({ garmentId, setupMode: 'PRODUCTION_LINE' });
    expect(order.threadMatchingRequirements).toBe(REQUIREMENTS);

    await admin.patch(`/api/garments/${garmentId}`).send({ threadMatchingRequirements: 'Changed later.' }).expect(200);
    const reread = body<OrderDTO>(await admin.get(`/api/orders/${order.id}`).expect(200));
    expect(reread.threadMatchingRequirements).toBe(REQUIREMENTS);

    const copy = body<GarmentDTO>(await admin.post(`/api/garments/${garmentId}/duplicate`).expect(201));
    expect(copy.threadMatchingRequirements).toBe('Changed later.');
  });
});

// ---------------------------------------------------------------------------
// R4 — a fabric added after the style is created
// ---------------------------------------------------------------------------

describe('CR-GOTC-04 R4 — fabrics on an existing style', () => {
  it('adds a fabric to a style after it is created, and the fabric library sees it', async () => {
    const garmentId = styleId['STY-4510'] ?? '';
    const before = body<GarmentDTO>(await admin.get(`/api/garments/${garmentId}`).expect(200));
    expect(before.fabrics.map((entry) => entry.name)).toEqual(['Single Jersey 30s']);

    const rib = fabric('Rib 1×1');
    // The fabric technician — `fabrics` is "library CRUD and part assignment", without `info`.
    const after = body<GarmentDTO>(
      await fabricTech
        .patch(`/api/garments/${garmentId}/fabrics`)
        .send({
          fabrics: [
            ...before.fabrics.map((entry) => ({ fabricId: entry.fabricId, parts: entry.parts })),
            { fabricId: rib.id, parts: ['Waistband'] }
          ]
        })
        .expect(200)
    );
    expect(after.fabrics.map((entry) => [entry.name, entry.parts])).toEqual([
      ['Single Jersey 30s', ['Body']],
      ['Rib 1×1', ['Waistband']]
    ]);

    const library = body<FabricListResponse>(await admin.get('/api/fabrics').expect(200)).items;
    expect(library.find((entry) => entry.id === rib.id)?.usedOn).toContain('STY-4510');

    // Re-parting and taking a fabric off go the same way.
    const reparted = body<GarmentDTO>(
      await admin
        .patch(`/api/garments/${garmentId}/fabrics`)
        .send({ fabrics: [{ fabricId: rib.id, parts: ['Waistband', 'Hem'] }] })
        .expect(200)
    );
    expect(reparted.fabrics.map((entry) => [entry.name, entry.parts])).toEqual([['Rib 1×1', ['Waistband', 'Hem']]]);
  });

  it('keeps the rules of the new-garment screen, and needs `fabrics`', async () => {
    const garmentId = styleId['STY-4510'] ?? '';
    const jersey = fabric('Single Jersey 30s');
    const tape = fabric('Twill Tape 12mm');
    const path = `/api/garments/${garmentId}/fabrics`;

    const noParts = await admin
      .patch(path)
      .send({ fabrics: [{ fabricId: jersey.id, parts: ['Body'] }, { fabricId: tape.id, parts: [] }] })
      .expect(422);
    expect(body<ErrorBody>(noParts).error.message).toBe('Twill Tape 12mm has no garment part assigned.');

    const twice = await admin
      .patch(path)
      .send({ fabrics: [{ fabricId: jersey.id, parts: ['Body'] }, { fabricId: jersey.id, parts: ['Hem'] }] })
      .expect(422);
    expect(body<ErrorBody>(twice).error.message).toBe('A fabric can only be assigned once per garment.');

    const none = await admin.patch(path).send({ fabrics: [] }).expect(422);
    expect(body<ErrorBody>(none).error.message).toBe('Assign at least one fabric.');

    const missing = await admin
      .patch(path)
      .send({ fabrics: [{ fabricId: '0123456789abcdef01234567', parts: ['Body'] }] })
      .expect(404);
    expect(body<ErrorBody>(missing).error.message).toBe('That fabric does not exist.');

    // Neither the garment technician nor the project manager assigns fabrics.
    await garmentTech.patch(path).send({ fabrics: [{ fabricId: jersey.id, parts: ['Body'] }] }).expect(403);
    await projectManager.patch(path).send({ fabrics: [{ fabricId: jersey.id, parts: ['Body'] }] }).expect(403);
  });
});
