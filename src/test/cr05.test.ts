import type { Express } from 'express';
import type { Response } from 'supertest';
import type TestAgent from 'supertest/lib/agent';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN, PROJECT_MANAGER, signIn, startTestServer, stopTestServer } from './harness';
import type {
  FabricListResponse,
  GarmentDTO,
  GarmentListResponse,
  MachineTypeListResponse,
  OperationDTO,
  OrderDTO,
  ThreadListResponse,
  ThreadStockGroupResponse,
  ThreadStockResponse,
  ThreadStockTotals
} from '../dto/api-types';

/**
 * CR-GOTC-05 — the thread stock register grouped by colour, by style and by order, beside the
 * existing by-thread register. Same order lines, same sums, three more ways to read them.
 */

function body<T>(response: Response): T {
  return response.body as T;
}

interface ErrorBody {
  error: { code: string; message: string };
}

const GROUPINGS = ['colour', 'style', 'order'] as const;

let app: Express;
let admin: TestAgent;
let projectManager: TestAgent;

let gramaxId = '';
let epicId = '';
let shadedOrder: OrderDTO;
let lineOrder: OrderDTO;

async function groups(by: string, query = ''): Promise<ThreadStockGroupResponse> {
  return body<ThreadStockGroupResponse>(
    await admin.get(`/api/thread-stock/groups?by=${by}&limit=200${query}`).expect(200)
  );
}

async function placed(payload: Record<string, unknown>): Promise<OrderDTO> {
  const created = body<OrderDTO>(await projectManager.post('/api/orders').send(payload).expect(201));
  await projectManager.post(`/api/orders/${created.id}/approve`).expect(200);
  return body<OrderDTO>(await projectManager.post(`/api/orders/${created.id}/place`).expect(200));
}

beforeAll(async () => {
  app = await startTestServer();
  [admin, projectManager] = await Promise.all([signIn(app, ADMIN), signIn(app, PROJECT_MANAGER)]);

  const threads = body<ThreadListResponse>(await admin.get('/api/threads?limit=200').expect(200)).items;
  gramaxId = threads.find((thread) => thread.brand === 'Gramax')?.id ?? '';
  epicId = threads.find((thread) => thread.brand === 'Epic')?.id ?? '';

  const jersey = body<FabricListResponse>(await admin.get('/api/fabrics').expect(200)).items.find(
    (fabric) => fabric.name === 'Single Jersey 30s'
  );
  const lockStitch = body<MachineTypeListResponse>(
    await admin.get('/api/machine-types?limit=200').expect(200)
  ).items.find((machineType) => machineType.code === 'LS-1');
  if (!gramaxId || !epicId || !jersey || !lockStitch) throw new Error('Fixture is missing seeded data.');

  // A shaded style: one lock stitch, Gramax on the needle and Epic in the bobbin, both C9573.
  const shaded = body<GarmentDTO>(
    await admin
      .post('/api/garments')
      .send({
        name: 'Shaded polo',
        styleNumber: 'STY-9050',
        buyer: 'Nordwear',
        orderQuantity: 400,
        fabrics: [{ fabricId: jersey.id, parts: ['Body'] }]
      })
      .expect(201)
  );
  const operation = body<OperationDTO>(
    await admin
      .post(`/api/garments/${shaded.id}/operations`)
      .send({ name: 'Attach placket', machineTypeId: lockStitch.id, seamLengthCm: 34 })
      .expect(201)
  );
  await admin.patch(`/api/operations/${operation.id}`).send({ colourCode: 'C9573' }).expect(200);
  for (const position of operation.positions) {
    await admin
      .patch(`/api/operations/${operation.id}/threads`)
      .send({ positionId: position.id, threadId: position.position === 'NEEDLE' ? gramaxId : epicId })
      .expect(200);
  }
  shadedOrder = await placed({ garmentId: shaded.id, setupMode: 'PRODUCTION_LINE' });

  // Its production closes: one cone of each left on the shelf.
  await projectManager
    .post(`/api/orders/${shadedOrder.id}/complete`)
    .send({ lines: shadedOrder.lines.map((line) => ({ threadId: line.threadId, colour: line.colour, cones: 1 })) })
    .expect(200);

  // And the seeded crew neck goes onto the line, all WHITE, still running.
  const garments = body<GarmentListResponse>(await admin.get('/api/garments?q=STY-4471').expect(200)).items;
  lineOrder = await placed({ garmentId: garments[0]?.id, setupMode: 'PRODUCTION_LINE' });
}, 180_000);

afterAll(async () => {
  await stopTestServer();
});

describe('CR-GOTC-05 — the thread stock by colour, by style and by order', () => {
  it('adds up to the same cones on every tab, because every tab reads the same order lines', async () => {
    const byThread = body<ThreadStockResponse>(await admin.get('/api/thread-stock?limit=200').expect(200));
    const lineCount = byThread.items.reduce((sum, row) => sum + row.orders.length, 0);

    for (const by of GROUPINGS) {
      const grouped = await groups(by);
      expect(grouped.by).toBe(by);
      expect(grouped.totals).toEqual<ThreadStockTotals>(byThread.totals);
      expect(grouped.items.reduce((sum, group) => sum + group.lines.length, 0)).toBe(lineCount);
    }
  });

  it('groups by colour, shades alphabetically, each with its threads and orders', async () => {
    const grouped = await groups('colour');
    const labels = grouped.items.map((group) => group.label);
    expect(labels).toEqual([...labels].sort());

    const shade = grouped.items.find((group) => group.key === 'C9573');
    expect(shade).toMatchObject({ label: 'C9573', detail: '', status: null, threadCount: 2, orderCount: 1 });
    expect(shade?.conesAvailable).toBe(2);
    expect(shade?.lines.map((line) => line.brand).sort()).toEqual(['Epic', 'Gramax']);

    const white = grouped.items.find((group) => group.key === 'WHITE');
    expect(white?.lines.some((line) => line.orderId === lineOrder.id)).toBe(true);
    expect(white?.conesInProduction).toBeGreaterThanOrEqual(lineOrder.totalCones);
  });

  it('groups by style under the style number and garment name', async () => {
    const grouped = await groups('style');
    const crewNeck = grouped.items.find((group) => group.label === 'STY-4471');
    expect(crewNeck).toMatchObject({ detail: "Men's Crew Neck T-Shirt", orderCount: 1, threadCount: 3 });
    expect(crewNeck?.conesOrdered).toBe(lineOrder.totalCones);
    expect(crewNeck?.conesInProduction).toBe(lineOrder.totalCones);

    const shaded = grouped.items.find((group) => group.label === 'STY-9050');
    expect(shaded?.conesUsed).toBe(shadedOrder.totalCones - 2);
    // The seeded STY-4488 order is on the line too.
    expect(grouped.items.map((group) => group.label)).toContain('STY-4488');
  });

  it('groups by order, newest first, with each order’s status and style', async () => {
    const grouped = await groups('order');
    const dates = grouped.items.map((group) => group.lastOrderedAt);
    expect(dates).toEqual([...dates].sort().reverse());

    const completed = grouped.items.find((group) => group.key === shadedOrder.id);
    expect(completed).toMatchObject({
      label: shadedOrder.code,
      detail: 'STY-9050 · Shaded polo',
      status: 'Completed',
      orderCount: 1,
      conesAvailable: 2
    });
    expect(grouped.items.find((group) => group.key === lineOrder.id)?.status).toBe('Ordered');
  });

  it('finds groups by any of their lines, and never changes the figures of a group it shows', async () => {
    const all = await groups('colour');
    const searched = await groups('colour', '&q=Epic');
    expect(searched.items.map((group) => group.key).sort()).toEqual(
      all.items.filter((group) => group.lines.some((line) => line.brand === 'Epic')).map((group) => group.key).sort()
    );
    for (const group of searched.items) {
      expect(group).toEqual(all.items.find((candidate) => candidate.key === group.key));
    }

    const byOrderCode = await groups('style', `&q=${shadedOrder.code}`);
    expect(byOrderCode.items.map((group) => group.label)).toEqual(['STY-9050']);
    expect(byOrderCode.totals.conesAvailable).toBe(2);
  });

  it('carries what a count needs on every line, so a line can be counted from any tab', async () => {
    const white = (await groups('colour')).items.find((group) => group.key === 'WHITE');
    const line = white?.lines.find((candidate) => candidate.orderId === lineOrder.id);
    if (!line) throw new Error('The running order has no WHITE line.');

    await projectManager
      .patch(`/api/orders/${line.orderId}/line-count`)
      .send({ threadId: line.threadId, colour: line.colour, remainingCones: 1 })
      .expect(200);

    const after = (await groups('order')).items.find((group) => group.key === lineOrder.id);
    expect(after?.lines.find((candidate) => candidate.key === line.key)?.remainingCones).toBe(1);
  });

  it('refuses a grouping it does not know', async () => {
    for (const query of ['?by=brand', '']) {
      const refused = await admin.get(`/api/thread-stock/groups${query}`).expect(422);
      expect(body<ErrorBody>(refused).error.message).toBe('Group the thread stock by colour, style or order.');
    }
  });
});
