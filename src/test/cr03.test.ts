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
import { matchPlmThread } from '../services/plm-import.service';
import type {
  CalculationDTO,
  FabricListResponse,
  GarmentDTO,
  GarmentListResponse,
  MachineTypeDTO,
  MachineTypeListResponse,
  OperationDTO,
  OrderDTO,
  OrderListResponse,
  TexCountDTO,
  TexCountListResponse,
  ThreadDTO,
  ThreadListResponse
} from '../dto/api-types';

/**
 * CR-GOTC-03 — a Tex counts tab whose sizes a thread points at (R1), and a cone order built
 * from the data entered so far instead of waiting for every operation to be complete (R2).
 */

function body<T>(response: Response): T {
  return response.body as T;
}

interface ErrorBody {
  error: { code: string; message: string; details?: Record<string, unknown> };
}

const TEX_MESSAGE = 'Tex must be a whole number between 1 and 1000 — grams per 1,000 m of thread.';

let app: Express;
let admin: TestAgent;
let fabricTech: TestAgent;
let garmentTech: TestAgent;
let projectManager: TestAgent;

let jerseyFabricId: string;
let lockStitch: MachineTypeDTO;
const threadByBrand = new Map<string, ThreadDTO>();
const styleId: Record<string, string> = {};

function thread(brand: string): ThreadDTO {
  const found = threadByBrand.get(brand);
  if (!found) throw new Error(`Fixture is missing the seeded ${brand} thread.`);
  return found;
}

async function createTexCount(tex: number, description = ''): Promise<TexCountDTO> {
  return body<TexCountDTO>(await admin.post('/api/tex-counts').send({ tex, description }).expect(201));
}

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

async function createOperation(
  garmentId: string,
  input: { name: string; machineTypeId?: string; seamLengthCm: number }
): Promise<OperationDTO> {
  return body<OperationDTO>(
    await admin.post(`/api/garments/${garmentId}/operations`).send(input).expect(201)
  );
}

async function assign(operation: OperationDTO, position: string, threadId: string): Promise<void> {
  const slot = operation.positions.find((candidate) => candidate.position === position);
  if (!slot) throw new Error(`${operation.name} has no ${position}.`);
  await admin
    .patch(`/api/operations/${operation.id}/threads`)
    .send({ positionId: slot.id, threadId })
    .expect(200);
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

  const machineTypes = body<MachineTypeListResponse>(
    await admin.get('/api/machine-types?limit=200').expect(200)
  ).items;
  const ls1 = machineTypes.find((machineType) => machineType.code === 'LS-1');
  if (!ls1) throw new Error('Fixture is missing the seeded LS-1 machine type.');
  lockStitch = ls1;

  const threads = body<ThreadListResponse>(await admin.get('/api/threads?limit=200').expect(200)).items;
  for (const entry of threads) threadByBrand.set(entry.brand, entry);

  const garments = body<GarmentListResponse>(await admin.get('/api/garments').expect(200)).items;
  for (const garment of garments) styleId[garment.styleNumber] = garment.id;
}, 180_000);

afterAll(async () => {
  await stopTestServer();
});

// ---------------------------------------------------------------------------
// R1 — the Tex counts tab
// ---------------------------------------------------------------------------

describe('CR-GOTC-03 R1 — Tex counts', () => {
  it('adds and lists Tex counts, and refuses a duplicate or a size that is not a whole Tex', async () => {
    const tex40 = await createTexCount(40, 'Topstitch');
    expect(tex40).toMatchObject({ tex: 40, description: 'Topstitch', usedOn: [] });
    await createTexCount(27, 'General seaming');

    const duplicate = await admin.post('/api/tex-counts').send({ tex: 27 }).expect(409);
    expect(body<ErrorBody>(duplicate).error).toMatchObject({
      code: 'DUPLICATE',
      message: 'Tex 27 is already in the list.'
    });

    for (const tex of [0, 27.5, 1001, 'heavy', undefined]) {
      const refused = await admin.post('/api/tex-counts').send({ tex }).expect(422);
      expect(body<ErrorBody>(refused).error.message).toBe(TEX_MESSAGE);
    }

    const list = body<TexCountListResponse>(await admin.get('/api/tex-counts').expect(200));
    // Lightest first.
    expect(list.items.map((entry) => entry.tex)).toEqual([27, 40]);
    expect(list.total).toBe(2);

    const byNumber = body<TexCountListResponse>(await admin.get('/api/tex-counts?q=40').expect(200));
    expect(byNumber.items.map((entry) => entry.tex)).toEqual([40]);
    const byWord = body<TexCountListResponse>(await admin.get('/api/tex-counts?q=tex%2027').expect(200));
    expect(byWord.items.map((entry) => entry.tex)).toEqual([27]);
    const byDescription = body<TexCountListResponse>(
      await admin.get('/api/tex-counts?q=seaming').expect(200)
    );
    expect(byDescription.items.map((entry) => entry.tex)).toEqual([27]);

    const renamed = body<TexCountDTO>(
      await admin.patch(`/api/tex-counts/${tex40.id}`).send({ description: 'Topstitch, heavy seams' }).expect(200)
    );
    expect(renamed.description).toBe('Topstitch, heavy seams');
    const clash = await admin.patch(`/api/tex-counts/${tex40.id}`).send({ tex: 27 }).expect(409);
    expect(body<ErrorBody>(clash).error.code).toBe('DUPLICATE');
  });

  it('is master data: only `master` writes it, and only an admin deletes it', async () => {
    await fabricTech.post('/api/tex-counts').send({ tex: 60 }).expect(403);
    const tex60 = await createTexCount(60);
    await garmentTech.patch(`/api/tex-counts/${tex60.id}`).send({ description: 'Denim' }).expect(403);
    // Reads are open to everyone signed in.
    await fabricTech.get('/api/tex-counts').expect(200);
    // CR-GOTC-02 R1 — every delete is Admin only.
    await projectManager.delete(`/api/tex-counts/${tex60.id}`).expect(403);
    await admin.delete(`/api/tex-counts/${tex60.id}`).expect(204);
  });

  it('sets a Tex count on a thread and carries it to the calculation and the order snapshot', async () => {
    const tex18 = await createTexCount(18);
    const tex21 = await createTexCount(21);
    const gramax = thread('Gramax');
    expect(gramax.tex).toBeNull();
    expect(gramax.texCountId).toBeNull();

    const missing = await admin
      .patch(`/api/threads/${gramax.id}`)
      .send({ texCountId: '0123456789abcdef01234567' })
      .expect(404);
    expect(body<ErrorBody>(missing).error.message).toBe('That Tex count does not exist.');

    const updated = body<ThreadDTO>(
      await admin.patch(`/api/threads/${gramax.id}`).send({ texCountId: tex18.id }).expect(200)
    );
    expect(updated).toMatchObject({ texCountId: tex18.id, tex: 18 });

    const listed = body<ThreadListResponse>(await admin.get('/api/threads?q=gramax').expect(200));
    expect(listed.items[0]?.tex).toBe(18);
    const texCounts = body<TexCountListResponse>(await admin.get('/api/tex-counts?q=18').expect(200));
    expect(texCounts.items[0]?.usedOn).toEqual(['160 Gramax']);

    const calculation = body<CalculationDTO>(
      await projectManager.get(`/api/garments/${styleId['STY-4471']}/calculation`).expect(200)
    );
    expect(calculation.threads.find((line) => line.brand === 'Gramax')?.tex).toBe(18);
    expect(calculation.threads.find((line) => line.brand === 'Surfilor')?.tex).toBeNull();

    const order = body<OrderDTO>(
      await projectManager.post('/api/orders').send({ garmentId: styleId['STY-4471'] }).expect(201)
    );
    expect(order.lines.find((line) => line.brand === 'Gramax')?.tex).toBe(18);
    // A complete breakdown: the order covers all of it.
    expect(order.incompleteOperations).toEqual([]);
    expect(order.incompleteOperationCount).toBe(0);

    // The order is a snapshot — moving the thread to another size later leaves its paper alone.
    await admin.patch(`/api/threads/${gramax.id}`).send({ texCountId: tex21.id }).expect(200);
    const reread = body<OrderDTO>(await projectManager.get(`/api/orders/${order.id}`).expect(200));
    expect(reread.lines.find((line) => line.brand === 'Gramax')?.tex).toBe(18);
  });

  it('refuses to delete a Tex count while a thread points at it', async () => {
    const gramax = thread('Gramax');
    const list = body<TexCountListResponse>(await admin.get('/api/tex-counts?q=21').expect(200));
    const tex21 = list.items[0];
    if (!tex21) throw new Error('Expected Tex 21 from the previous test.');

    const refused = await admin.delete(`/api/tex-counts/${tex21.id}`).expect(409);
    expect(body<ErrorBody>(refused).error).toMatchObject({
      code: 'IN_USE',
      message: 'Tex 21 is set on 160 Gramax. Change those threads first.'
    });

    const cleared = body<ThreadDTO>(
      await admin.patch(`/api/threads/${gramax.id}`).send({ texCountId: null }).expect(200)
    );
    expect(cleared).toMatchObject({ texCountId: null, tex: null });
    await admin.delete(`/api/tex-counts/${tex21.id}`).expect(204);
  });

  it('uses the Tex size in a PLM thread cell to choose between threads of one brand', () => {
    const threads = [
      { id: 'astra90', brand: 'Astra', ticket: 90, composition: 'Spun', coneYieldM: 5000, tex: 40 },
      { id: 'astra120', brand: 'Astra', ticket: 120, composition: 'Spun', coneYieldM: 5000, tex: 27 },
      { id: 'gral', brand: 'Gral', ticket: 120, composition: 'Nylon', coneYieldM: 5000 }
    ];
    const id = (text: string): string | null => matchPlmThread(text, threads)?.id ?? null;

    expect(id('COATS ASTRA TEX 27')).toBe('astra120');
    expect(id('ASTRA TEX40')).toBe('astra90');
    // A size neither Astra is set to is still a miss, not the nearest one.
    expect(id('COATS ASTRA TEX 30')).toBeNull();
    // A ticket still decides first, as before.
    expect(id('ASTRA 90 TEX 27')).toBe('astra90');

    // A thread with no Tex count set is never assumed to be the size named.
    const unset = threads.map((entry) => ({ ...entry, tex: null }));
    expect(matchPlmThread('COATS ASTRA TEX 27', unset)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// R2 — a cone order from the data entered so far
// ---------------------------------------------------------------------------

describe('CR-GOTC-03 R2 — a cone order from the data entered so far', () => {
  it('creates the order from what is assigned and freezes what it was made without', async () => {
    const garment = await createFixtureGarment('CR3-PART-1');

    // 1 — complete.
    const shoulder = await createOperation(garment.id, {
      name: 'Join shoulder',
      machineTypeId: lockStitch.id,
      seamLengthCm: 40
    });
    await admin.patch(`/api/operations/${shoulder.id}`).send({ colourCode: 'WHITE' }).expect(200);
    await assign(shoulder, 'NEEDLE', thread('Gramax').id);
    await assign(shoulder, 'BOBBIN', thread('Gramax').id);

    // 2 — no machine type picked yet.
    await createOperation(garment.id, { name: 'Attach label', seamLengthCm: 10 });

    // 3 — the needle thread is known, the bobbin thread and the colour are not.
    const neck = await createOperation(garment.id, {
      name: 'Topstitch neck',
      machineTypeId: lockStitch.id,
      seamLengthCm: 30
    });
    await assign(neck, 'NEEDLE', thread('Epic').id);

    const calculation = body<CalculationDTO>(
      await projectManager.get(`/api/garments/${garment.id}/calculation`).expect(200)
    );
    expect(calculation.canCreateOrder).toBe(true);

    const order = body<OrderDTO>(
      await projectManager.post('/api/orders').send({ garmentId: garment.id }).expect(201)
    );

    expect(order.status).toBe('Pending approval');
    expect(order.totalCones).toBe(calculation.totalCones);
    expect(order.incompleteOperationCount).toBe(2);
    expect(order.incompleteOperations).toEqual([
      {
        sequence: 2,
        name: 'Attach label',
        completeness: { noMachineType: true, positionsWithoutThread: 0, positionsWithoutColour: 0 }
      },
      {
        sequence: 3,
        name: 'Topstitch neck',
        completeness: { noMachineType: false, positionsWithoutThread: 1, positionsWithoutColour: 2 }
      }
    ]);

    // Every operation prints, gaps and all; only what is assigned is bought.
    expect(order.rows.map((row) => row.name)).toEqual(['Join shoulder', 'Attach label', 'Topstitch neck']);
    expect(order.rows[1]?.cells).toEqual([]);
    expect(order.rows[2]?.cells).toEqual(['BOBBIN - 1 - —', 'NEEDLE - 1 - 120 EPIC']);
    expect(order.lines.map((line) => `${line.brand}|${line.colour}`).sort()).toEqual([
      'Epic|',
      'Gramax|WHITE'
    ]);

    const register = body<OrderListResponse>(await projectManager.get('/api/orders?q=CR3-PART-1').expect(200));
    expect(register.items[0]?.incompleteOperationCount).toBe(2);
  });

  it('counts the cones left on a line whose colour was not entered yet', async () => {
    const register = body<OrderListResponse>(await projectManager.get('/api/orders?q=CR3-PART-1').expect(200));
    const orderId = register.items[0]?.id;
    if (!orderId) throw new Error('Expected the CR3-PART-1 order from the previous test.');

    await projectManager.post(`/api/orders/${orderId}/approve`).expect(200);
    const placed = body<OrderDTO>(await projectManager.post(`/api/orders/${orderId}/place`).expect(200));

    const completed = body<OrderDTO>(
      await projectManager
        .post(`/api/orders/${orderId}/complete`)
        .send({
          lines: placed.lines.map((line) => ({ threadId: line.threadId, colour: line.colour, cones: 0 }))
        })
        .expect(200)
    );
    expect(completed.status).toBe('Completed');
    expect(completed.lines.find((line) => line.colour === '')?.remainingCones).toBe(0);
  });

  it('refuses only when there is nothing to buy yet', async () => {
    const garment = await createFixtureGarment('CR3-EMPTY-1');
    await createOperation(garment.id, { name: 'Attach label', seamLengthCm: 10 });

    const refused = await projectManager.post('/api/orders').send({ garmentId: garment.id }).expect(409);
    expect(body<ErrorBody>(refused).error).toEqual({
      code: 'NOTHING_TO_ORDER',
      message: 'There is nothing to order yet. Assign a thread to at least one operation with a seam length.',
      details: { reason: 'NO_THREADS' }
    });
  });
});
