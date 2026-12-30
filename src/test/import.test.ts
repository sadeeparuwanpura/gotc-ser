import type { Express } from 'express';
import type { Response } from 'supertest';
import type TestAgent from 'supertest/lib/agent';
import { Workbook } from 'exceljs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN, FABRIC_TECH, signIn, startTestServer, stopTestServer } from './harness';
import type {
  FabricListResponse,
  GarmentDTO,
  ImportReport,
  MachineTypeListResponse,
  OperationDTO,
  OrderDTO,
  ThreadListResponse
} from '../dto/api-types';

/** supertest types the body as `any`; narrow it once, here — mirrors api.test.ts. */
function body<T>(response: Response): T {
  return response.body as T;
}

interface ErrorBody {
  error: { code: string; message: string; details?: Record<string, unknown> };
}

/** Collects the raw bytes of a binary download — supertest leaves `response.body` as `{}`
 *  for a content type it does not recognise, so the template test parses it this way. */
function bufferParser(res: Response, callback: (err: Error | null, body: Buffer) => void): void {
  const chunks: Buffer[] = [];
  res.on('data', (chunk: Buffer) => chunks.push(chunk));
  res.on('end', () => callback(null, Buffer.concat(chunks)));
}

type PositionKey = 'NEEDLE' | 'UPPER_LOOPER' | 'LOWER_LOOPER' | 'SPREADER' | 'BOBBIN';
interface PositionCell {
  thread?: string;
  threads?: string;
  colour?: string;
}
interface RowInput {
  row: number;
  sequence: string;
  name: string;
  machineType: string;
  seamLengthCm: string;
  colourCode: string;
  notes: string;
  positions: Partial<Record<PositionKey, PositionCell>>;
}

let app: Express;
let admin: TestAgent;
let fabricTech: TestAgent;

let garmentId: string;
let overlockId: string;
let overlockCode: string;
let overlockName: string;
let lockStitchCode: string;
let gramaxLabel: string;
let surfilorLabel: string;
let jerseyFabricId: string;

/** A fresh, independent garment — every commit test gets its own, per CR01-CONTRACT round 2. */
async function createFixtureGarment(name: string, styleNumber: string): Promise<GarmentDTO> {
  return body<GarmentDTO>(
    await admin
      .post('/api/garments')
      .send({
        name,
        styleNumber,
        buyer: 'Nordwear',
        orderQuantity: 500,
        fabrics: [{ fabricId: jerseyFabricId, parts: ['Body'] }]
      })
      .expect(201)
  );
}

beforeAll(async () => {
  app = await startTestServer();
  [admin, fabricTech] = await Promise.all([signIn(app, ADMIN), signIn(app, FABRIC_TECH)]);

  const fabrics = body<FabricListResponse>(await admin.get('/api/fabrics').expect(200)).items;
  const jersey = fabrics.find((fabric) => fabric.name === 'Single Jersey 30s');
  if (!jersey) throw new Error('Fixture is missing the seeded Single Jersey 30s fabric.');
  jerseyFabricId = jersey.id;

  const garment = body<GarmentDTO>(
    await admin
      .post('/api/garments')
      .send({
        name: 'Excel import fixture',
        styleNumber: 'STY-9200',
        buyer: 'Nordwear',
        orderQuantity: 1000,
        fabrics: [{ fabricId: jersey.id, parts: ['Body'] }]
      })
      .expect(201)
  );
  garmentId = garment.id;

  const machineTypes = body<MachineTypeListResponse>(await admin.get('/api/machine-types').expect(200)).items;
  const overlock = machineTypes.find((machineType) => machineType.code === 'OL-4');
  const lockStitch = machineTypes.find((machineType) => machineType.code === 'LS-1');
  if (!overlock || !lockStitch) throw new Error('Fixture is missing the seeded OL-4 / LS-1 machine types.');
  overlockId = overlock.id;
  overlockCode = overlock.code;
  overlockName = overlock.name;
  lockStitchCode = lockStitch.code;

  const threads = body<ThreadListResponse>(await admin.get('/api/threads').expect(200)).items;
  const gramax = threads.find((thread) => thread.brand === 'Gramax');
  const surfilor = threads.find((thread) => thread.brand === 'Surfilor');
  if (!gramax || !surfilor) throw new Error('Fixture is missing the seeded Gramax / Surfilor threads.');
  gramaxLabel = `${gramax.brand} ${gramax.ticket} · ${gramax.composition} · ${gramax.coneYieldM} m`;
  surfilorLabel = `${surfilor.brand} ${surfilor.ticket} · ${surfilor.composition} · ${surfilor.coneYieldM} m`;
}, 120_000);

afterAll(async () => {
  await stopTestServer();
});

function blankPositions(): Partial<Record<PositionKey, PositionCell>> {
  return {
    NEEDLE: { thread: '', threads: '', colour: '' },
    UPPER_LOOPER: { thread: '', threads: '', colour: '' },
    LOWER_LOOPER: { thread: '', threads: '', colour: '' },
    SPREADER: { thread: '', threads: '', colour: '' },
    BOBBIN: { thread: '', colour: '' }
  };
}

/** A clean OL-4 row — override only what a given test needs to break or fill in. */
function makeRow(excelRow: number, sequence: number, overrides: Partial<RowInput> = {}): RowInput {
  return {
    row: excelRow,
    sequence: String(sequence),
    name: `Operation ${sequence}`,
    machineType: overlockCode,
    seamLengthCm: '40',
    colourCode: 'WHITE',
    notes: '',
    positions: blankPositions(),
    ...overrides
  };
}

describe('excel import (CR-GOTC-01 R2/R3)', () => {
  it('refuses an import without the operations permission', async () => {
    const response = await fabricTech
      .post(`/api/garments/${garmentId}/operations/import`)
      .send({ mode: 'append', dryRun: true, rows: [makeRow(2, 1)] })
      .expect(403);
    expect(body<ErrorBody>(response).error.code).toBe('FORBIDDEN');
  });

  it('downloads the operations template with the documented sheets and layout', async () => {
    const response = await fabricTech
      .get(`/api/garments/${garmentId}/operations/template`)
      .buffer()
      .parse(bufferParser)
      .expect(200);

    expect(response.headers['content-type']).toBe(
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    expect(response.headers['content-disposition']).toBe('attachment; filename="STY-9200-operations.xlsx"');

    const workbook = new Workbook();
    // `response.body` stays untyped (`any`, per supertest) on purpose here — exceljs's own
    // ambient `Buffer` shim does not line up with @types/node's generic one (the same seam
    // `operation-template.service.ts` casts around), and the bytes are a real Node Buffer
    // either way.
    await workbook.xlsx.load(response.body);

    expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual([
      'Operations',
      'Machine types',
      'Threads',
      'Instructions'
    ]);

    const operations = workbook.getWorksheet('Operations');
    if (!operations) throw new Error('Template is missing the Operations sheet.');

    const headerRow = operations.getRow(1).values as unknown[];
    expect(headerRow.slice(1)).toEqual([
      'Seq',
      'Body part',
      'Operation',
      'Machine type',
      'Seam cm',
      'Colour code',
      'Notes',
      'Needle thread',
      'Needle threads',
      'Needle colour',
      'Upper looper thread',
      'Upper looper threads',
      'Upper looper colour',
      'Lower looper thread',
      'Lower looper threads',
      'Lower looper colour',
      'Spreader thread',
      'Spreader threads',
      'Spreader colour',
      'Bobbin thread',
      'Bobbin colour'
    ]);

    // I = "Needle threads" — one of the folded, hidden per-position columns.
    expect(operations.getColumn('I').hidden).toBe(true);
    // H = "Needle thread" — not folded.
    expect(operations.getColumn('H').hidden).toBe(false);

    expect(operations.getCell('D2').dataValidation?.type).toBe('list');
    expect(operations.getCell('D2').dataValidation?.formulae).toEqual([`'Machine types'!$A$2:$A$7`]);
    // Every "… thread" column picks from the Threads sheet, every "… threads" one from 1 or 2.
    for (const column of ['H', 'K', 'N', 'Q', 'T']) {
      expect(operations.getCell(`${column}2`).dataValidation?.formulae?.[0]).toMatch(/^Threads!/);
    }
    for (const column of ['I', 'L', 'O', 'R']) {
      expect(operations.getCell(`${column}2`).dataValidation?.formulae).toEqual(['"1,2"']);
    }

    const threadsSheet = workbook.getWorksheet('Threads');
    const firstLabel = threadsSheet?.getCell('A2').value;
    expect(typeof firstLabel).toBe('string');
    // `${brand} ${ticket} · ${composition} · ${coneYieldM} m` — no thousands separator.
    expect(firstLabel).toMatch(/^\S+ \d+ · .+ · \d+ m$/);
  });

  it('404s the template for an unknown garment', async () => {
    await admin.get('/api/garments/000000000000000000000000/operations/template').expect(404);
  });

  it('passes a row whose positions the machine does not have arrive blank, not absent', async () => {
    const report = body<ImportReport>(
      await admin
        .post(`/api/garments/${garmentId}/operations/import`)
        .send({
          mode: 'append',
          dryRun: true,
          rows: [
            makeRow(2, 1, {
              positions: {
                ...blankPositions(),
                NEEDLE: { thread: gramaxLabel, threads: '', colour: '' },
                UPPER_LOOPER: { thread: surfilorLabel, threads: '', colour: '' },
                LOWER_LOOPER: { thread: surfilorLabel, threads: '', colour: '' },
                // OL-4 has neither — sent as blank strings, exactly as the finished client does.
                SPREADER: { thread: '', threads: '', colour: '' },
                BOBBIN: { thread: '', colour: '' }
              }
            })
          ]
        })
        .expect(200)
    );
    expect(report.ok).toBe(true);
    expect(report.problems).toEqual([]);
    expect(report.summary).toEqual({ rows: 1, complete: 1, incomplete: 0 });
  });

  it('matches a machine type by name in lower case', async () => {
    const report = body<ImportReport>(
      await admin
        .post(`/api/garments/${garmentId}/operations/import`)
        .send({
          mode: 'append',
          dryRun: true,
          rows: [
            makeRow(2, 1, {
              machineType: overlockName.toLowerCase(),
              positions: {
                ...blankPositions(),
                NEEDLE: { thread: gramaxLabel, threads: '', colour: '' },
                UPPER_LOOPER: { thread: surfilorLabel, threads: '', colour: '' },
                LOWER_LOOPER: { thread: surfilorLabel, threads: '', colour: '' }
              }
            })
          ]
        })
        .expect(200)
    );
    expect(report.ok).toBe(true);
    expect(report.problems).toEqual([]);
  });

  it('rejects a sheet of more than 300 rows before any row-level check runs', async () => {
    const rows = Array.from({ length: 301 }, (_, index) => makeRow(index + 2, index + 1));
    const response = await admin
      .post(`/api/garments/${garmentId}/operations/import`)
      .send({ mode: 'append', dryRun: true, rows })
      .expect(422);
    expect(body<ErrorBody>(response).error.code).toBe('VALIDATION_FAILED');
    expect(body<ErrorBody>(response).error.message).toBe(
      'The sheet has more than 300 operations. Split it into two files.'
    );
  });

  it('reports one problem per broken row on a dry run and writes nothing', async () => {
    const before = body<OperationDTO[]>(await admin.get(`/api/garments/${garmentId}/operations`).expect(200));

    const rows: RowInput[] = [
      // A — clean and complete; proves the summary counts a good row too.
      makeRow(2, 1, {
        positions: {
          ...blankPositions(),
          NEEDLE: { thread: gramaxLabel, threads: '', colour: '' },
          UPPER_LOOPER: { thread: surfilorLabel, threads: '', colour: '' },
          LOWER_LOOPER: { thread: surfilorLabel, threads: '', colour: '' }
        }
      }),
      // B — unknown machine type.
      makeRow(3, 2, { machineType: 'NOT-A-MACHINE' }),
      // C — a thread in a position OL-4 does not have.
      makeRow(4, 3, {
        positions: { ...blankPositions(), BOBBIN: { thread: gramaxLabel, colour: '' } }
      }),
      // D — bad seam length.
      makeRow(5, 4, { seamLengthCm: '0' }),
      // E — duplicate of D's sequence, reported on the second occurrence.
      makeRow(6, 4, {}),
      // F — threads must be 1 or 2.
      makeRow(7, 5, {
        positions: { ...blankPositions(), NEEDLE: { thread: '', threads: '3', colour: '' } }
      }),
      // G — a bobbin threads value, even on a machine that has a bobbin.
      makeRow(8, 6, {
        machineType: lockStitchCode,
        positions: { ...blankPositions(), BOBBIN: { thread: '', threads: '2', colour: '' } }
      }),
      // H — a bad colour code.
      makeRow(9, 7, { colourCode: 'Red!' })
    ];

    const report = body<ImportReport>(
      await admin
        .post(`/api/garments/${garmentId}/operations/import`)
        .send({ mode: 'append', dryRun: true, rows })
        .expect(200)
    );

    expect(report.ok).toBe(false);
    expect(report.imported).toBe(0);
    expect(report.summary).toEqual({ rows: 8, complete: 1, incomplete: 7 });
    expect(report.problems).toHaveLength(7);

    expect(report.problems).toContainEqual({
      row: 3,
      column: 'Machine type',
      message: '“NOT-A-MACHINE” is not a machine type in GOTC. Use a code or name from the Machine types sheet.'
    });
    expect(report.problems).toContainEqual({
      row: 4,
      column: 'Bobbin thread',
      message: `${overlockName} has no bobbin. Leave this cell blank.`
    });
    expect(report.problems).toContainEqual({
      row: 5,
      column: 'Seam cm',
      message: 'Seam length must be a number of centimetres greater than 0.'
    });
    expect(report.problems).toContainEqual({ row: 6, column: 'Seq', message: 'Sequence 4 is used twice.' });
    expect(report.problems).toContainEqual({
      row: 7,
      column: 'Needle threads',
      message: 'Threads must be 1 or 2.'
    });
    expect(report.problems).toContainEqual({
      row: 8,
      column: 'Bobbin threads',
      message: 'A bobbin always carries one thread. Leave this cell blank.'
    });
    expect(report.problems).toContainEqual({
      row: 9,
      column: 'Colour code',
      message: 'Colour must be letters, numbers, spaces or hyphens, up to 20 characters.'
    });

    const after = body<OperationDTO[]>(await admin.get(`/api/garments/${garmentId}/operations`).expect(200));
    expect(after).toHaveLength(before.length);
  });

  it('refuses a commit with problems, all-or-nothing, as a 422', async () => {
    const before = body<OperationDTO[]>(await admin.get(`/api/garments/${garmentId}/operations`).expect(200));

    const response = await admin
      .post(`/api/garments/${garmentId}/operations/import`)
      .send({
        mode: 'append',
        dryRun: false,
        rows: [
          makeRow(2, 1, {
            positions: {
              ...blankPositions(),
              NEEDLE: { thread: gramaxLabel, threads: '', colour: '' },
              UPPER_LOOPER: { thread: surfilorLabel, threads: '', colour: '' },
              LOWER_LOOPER: { thread: surfilorLabel, threads: '', colour: '' }
            }
          }),
          makeRow(3, 2, { seamLengthCm: 'not a number' })
        ]
      })
      .expect(422);

    const payload = body<ErrorBody>(response);
    expect(payload.error.code).toBe('VALIDATION_FAILED');
    expect(payload.error.message).toBe('1 problem in the sheet. Nothing has been saved.');
    expect(payload.error.details?.problems).toHaveLength(1);
    expect(payload.error.details?.summary).toEqual({ rows: 2, complete: 1, incomplete: 1 });

    const after = body<OperationDTO[]>(await admin.get(`/api/garments/${garmentId}/operations`).expect(200));
    expect(after).toHaveLength(before.length);
  });

  it('appends after the garment’s last operation, in Seq order', async () => {
    const garment = await createFixtureGarment('Import append fixture', 'STY-9201');

    await admin
      .post(`/api/garments/${garment.id}/operations`)
      .send({ name: 'Existing 1', machineTypeId: overlockId, seamLengthCm: 10 })
      .expect(201);
    await admin
      .post(`/api/garments/${garment.id}/operations`)
      .send({ name: 'Existing 2', machineTypeId: overlockId, seamLengthCm: 10 })
      .expect(201);

    // Seq order in the sheet, not Excel row order — row 2 carries the higher sequence.
    const report = body<ImportReport>(
      await admin
        .post(`/api/garments/${garment.id}/operations/import`)
        .send({
          mode: 'append',
          dryRun: false,
          rows: [makeRow(2, 2, { name: 'Imported second' }), makeRow(3, 1, { name: 'Imported first' })]
        })
        .expect(200)
    );
    expect(report.ok).toBe(true);
    expect(report.imported).toBe(2);

    const operations = body<OperationDTO[]>(
      await admin.get(`/api/garments/${garment.id}/operations`).expect(200)
    );
    expect(operations.map((operation) => operation.sequence)).toEqual([1, 2, 3, 4]);
    expect(operations.map((operation) => operation.name)).toEqual([
      'Existing 1',
      'Existing 2',
      'Imported first',
      'Imported second'
    ]);
  });

  it('replaces the breakdown with a contiguous 1..n sheet and leaves cone orders untouched', async () => {
    const garment = await createFixtureGarment('Import replace fixture', 'STY-9202');

    const operation = body<OperationDTO>(
      await admin
        .post(`/api/garments/${garment.id}/operations`)
        .send({ name: 'Original op', machineTypeId: overlockId, seamLengthCm: 40 })
        .expect(201)
    );
    await admin.patch(`/api/operations/${operation.id}`).send({ colourCode: 'WHITE' }).expect(200);
    // Assign a thread to every position so the garment can carry a cone order.
    const threads = body<ThreadListResponse>(await admin.get('/api/threads').expect(200)).items;
    const gramax = threads.find((thread) => thread.brand === 'Gramax');
    const surfilor = threads.find((thread) => thread.brand === 'Surfilor');
    if (!gramax || !surfilor) throw new Error('Fixture is missing seeded threads.');
    for (const position of operation.positions) {
      await admin
        .patch(`/api/operations/${operation.id}/threads`)
        .send({ positionId: position.id, threadId: position.position === 'NEEDLE' ? gramax.id : surfilor.id })
        .expect(200);
    }

    const order = body<OrderDTO>(
      await admin.post('/api/orders').send({ garmentId: garment.id }).expect(201)
    );
    expect(order.rows).toHaveLength(1);

    const report = body<ImportReport>(
      await admin
        .post(`/api/garments/${garment.id}/operations/import`)
        .send({
          mode: 'replace',
          dryRun: false,
          rows: [
            makeRow(2, 1, { name: 'Replacement one' }),
            makeRow(3, 2, { name: 'Replacement two' }),
            makeRow(4, 3, { name: 'Replacement three' })
          ]
        })
        .expect(200)
    );
    expect(report.ok).toBe(true);
    expect(report.imported).toBe(3);

    const operations = body<OperationDTO[]>(
      await admin.get(`/api/garments/${garment.id}/operations`).expect(200)
    );
    expect(operations.map((entry) => entry.sequence)).toEqual([1, 2, 3]);
    expect(operations.map((entry) => entry.name)).toEqual([
      'Replacement one',
      'Replacement two',
      'Replacement three'
    ]);
    expect(operations.some((entry) => entry.id === operation.id)).toBe(false);

    // The cone order is a frozen snapshot — replacing the breakdown must not touch it.
    const orderAfter = body<OrderDTO>(await admin.get(`/api/orders/${order.id}`).expect(200));
    expect(orderAfter).toEqual(order);
  });

  it('round trips two threads per position and a colour override into the operation DTO', async () => {
    const garment = await createFixtureGarment('Import two-thread fixture', 'STY-9203');

    const report = body<ImportReport>(
      await admin
        .post(`/api/garments/${garment.id}/operations/import`)
        .send({
          mode: 'append',
          dryRun: false,
          rows: [
            makeRow(2, 1, {
              name: 'Two thread op',
              positions: {
                ...blankPositions(),
                NEEDLE: { thread: gramaxLabel, threads: '', colour: '' },
                UPPER_LOOPER: { thread: surfilorLabel, threads: '2', colour: 'C9573' },
                LOWER_LOOPER: { thread: surfilorLabel, threads: '', colour: '' }
              }
            })
          ]
        })
        .expect(200)
    );
    expect(report.ok).toBe(true);
    expect(report.imported).toBe(1);

    const operations = body<OperationDTO[]>(
      await admin.get(`/api/garments/${garment.id}/operations`).expect(200)
    );
    const imported = operations.find((entry) => entry.name === 'Two thread op');
    if (!imported) throw new Error('Imported operation not found.');

    const upperLooper = imported.positions.find((position) => position.position === 'UPPER_LOOPER');
    expect(upperLooper?.threadsPerPosition).toBe(2);
    expect(upperLooper?.colourOverride).toBe('C9573');
    expect(upperLooper?.colour).toBe('C9573');
    // count 1 × 2 threads.
    expect(upperLooper?.mountedCones).toBe(2);

    const needle = imported.positions.find((position) => position.position === 'NEEDLE');
    expect(needle?.threadsPerPosition).toBe(1);
    expect(needle?.colour).toBe('WHITE');
    expect(needle?.colourOverride).toBeNull();
  });
});
