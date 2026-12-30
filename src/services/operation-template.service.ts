import { Workbook } from 'exceljs';
import { GarmentModel } from '../models/garment.model';
import { MachineTypeModel, type MachineTypeDocument } from '../models/machine-type.model';
import { ThreadModel, type ThreadDocument } from '../models/thread.model';
import { formatThreadLabel } from '../domain/threadCalculation';
import { POSITION_LABELS, type PositionName } from '../constants/domain';
import { HttpError } from '../utils/http-error';

/**
 * R2 — builds the Excel template the browser fills in and sends back as JSON rows (see
 * `operation-import.service.ts`). Only used to *write* a workbook: the server never parses an
 * uploaded one, so this is the only place `exceljs` is touched (CLAUDE.md §What not to build).
 */

const MAX_ROWS = 300;
const FIRST_DATA_ROW = 2;
const LAST_DATA_ROW = FIRST_DATA_ROW + MAX_ROWS - 1;

interface TemplateColumn {
  header: string;
  key: string;
  width: number;
  /** I, J, L, M, O, P, R, S, U — the per-position "…threads" and "…colour" columns, folded. */
  folded?: boolean;
}

/** Columns A–U, in the contract's exact order and header text. B is CR-GOTC-06's. */
const COLUMNS: TemplateColumn[] = [
  { header: 'Seq', key: 'seq', width: 6 },
  { header: 'Body part', key: 'section', width: 18 },
  { header: 'Operation', key: 'operation', width: 30 },
  { header: 'Machine type', key: 'machineType', width: 24 },
  { header: 'Seam cm', key: 'seamLengthCm', width: 10 },
  { header: 'Colour code', key: 'colourCode', width: 12 },
  { header: 'Notes', key: 'notes', width: 30 },
  { header: 'Needle thread', key: 'needleThread', width: 30 },
  { header: 'Needle threads', key: 'needleThreads', width: 13, folded: true },
  { header: 'Needle colour', key: 'needleColour', width: 12, folded: true },
  { header: 'Upper looper thread', key: 'upperLooperThread', width: 30 },
  { header: 'Upper looper threads', key: 'upperLooperThreads', width: 13, folded: true },
  { header: 'Upper looper colour', key: 'upperLooperColour', width: 12, folded: true },
  { header: 'Lower looper thread', key: 'lowerLooperThread', width: 30 },
  { header: 'Lower looper threads', key: 'lowerLooperThreads', width: 13, folded: true },
  { header: 'Lower looper colour', key: 'lowerLooperColour', width: 12, folded: true },
  { header: 'Spreader thread', key: 'spreaderThread', width: 30 },
  { header: 'Spreader threads', key: 'spreaderThreads', width: 13, folded: true },
  { header: 'Spreader colour', key: 'spreaderColour', width: 12, folded: true },
  { header: 'Bobbin thread', key: 'bobbinThread', width: 30 },
  { header: 'Bobbin colour', key: 'bobbinColour', width: 12, folded: true }
];

/** The "…thread" columns — each validated against the `Threads` sheet. */
const THREAD_COLUMNS = ['H', 'K', 'N', 'Q', 'T'] as const;
/** The "…threads" columns — each validated against the literal list "1,2". Bobbin has none. */
const THREAD_COUNT_COLUMNS = ['I', 'L', 'O', 'R'] as const;
const MACHINE_TYPE_COLUMN = 'D';

const INSTRUCTIONS: string[] = [
  'How to fill in this sheet',
  '',
  'Seq — a whole number, 1 or more. This is the operation order, not the Excel row — you can',
  'leave gaps or fill rows out of order and GOTC sorts them when it imports.',
  'Body part — the part of the garment this operation sews, e.g. SLEEVE, NECK or BODY. The',
  'garment thread summary and the purchase summary list threads by it. Optional.',
  'Operation — the operation name, e.g. "Join the shoulder".',
  'Machine type — a code or name from the Machine types sheet (not case sensitive).',
  'Seam cm — the seam length in centimetres, greater than 0.',
  'Colour code — the colour for every position on this operation, e.g. WHITE or C9573.',
  'Letters, numbers, spaces and hyphens only, up to 20 characters. Leave blank if you do not',
  'know it yet — the operation imports but is marked incomplete.',
  'Notes — anything else about the operation. Optional.',
  '',
  'Needle / Upper looper / Lower looper / Spreader / Bobbin thread — pick a thread from the',
  'Threads sheet by its label. Leave blank to leave that position unassigned (the operation',
  'still imports, but is marked incomplete). A value in a position the machine type does not',
  'have is rejected — leave that cell blank instead.',
  '',
  'Needle / Upper looper / Lower looper / Spreader threads — 1 (default) or 2. Running 2 runs',
  'two threads through that one needle, looper or spreader. A bobbin always carries one',
  'thread, so there is no "Bobbin threads" column.',
  '',
  'Needle / Upper looper / Lower looper / Spreader / Bobbin colour — overrides the operation\'s',
  'colour code for that one position only. Leave blank to use the colour code.',
  '',
  'This sheet holds at most 300 operations. A longer breakdown has to be split into two files.',
  '',
  'GOTC checks every row before saving anything: if any row has a problem, nothing on this',
  'sheet is saved — fix every row and upload it again.'
];

/** Natural, stored position order — matches how the factory already lists a machine's slots. */
function formatPositions(positions: readonly { position: PositionName; count: number }[]): string {
  return positions.map((position) => `${POSITION_LABELS[position.position]} ×${position.count}`).join(', ');
}

function buildOperationsSheet(workbook: Workbook, machineTypeRows: number, threadRows: number): void {
  const sheet = workbook.addWorksheet('Operations', {
    views: [{ state: 'frozen', ySplit: 1 }]
  });

  sheet.columns = COLUMNS.map((column) => ({
    header: column.header,
    key: column.key,
    width: column.width,
    outlineLevel: column.folded ? 1 : 0
  }));

  for (const column of COLUMNS) {
    if (column.folded) {
      sheet.getColumn(column.key).hidden = true;
    }
  }

  // Lists need at least one real row to point at, even on a database with nothing active yet.
  const lastMachineTypeRow = Math.max(FIRST_DATA_ROW, FIRST_DATA_ROW + machineTypeRows - 1);
  const lastThreadRow = Math.max(FIRST_DATA_ROW, FIRST_DATA_ROW + threadRows - 1);

  for (let row = FIRST_DATA_ROW; row <= LAST_DATA_ROW; row += 1) {
    sheet.getCell(`${MACHINE_TYPE_COLUMN}${row}`).dataValidation = {
      type: 'list',
      allowBlank: true,
      formulae: [`'Machine types'!$A$2:$A$${lastMachineTypeRow}`]
    };
    for (const column of THREAD_COLUMNS) {
      sheet.getCell(`${column}${row}`).dataValidation = {
        type: 'list',
        allowBlank: true,
        formulae: [`Threads!$A$2:$A$${lastThreadRow}`]
      };
    }
    for (const column of THREAD_COUNT_COLUMNS) {
      sheet.getCell(`${column}${row}`).dataValidation = {
        type: 'list',
        allowBlank: true,
        formulae: ['"1,2"']
      };
    }
  }
}

function buildMachineTypesSheet(workbook: Workbook, machineTypes: readonly MachineTypeDocument[]): void {
  const sheet = workbook.addWorksheet('Machine types');
  sheet.columns = [
    { header: 'Code', key: 'code', width: 14 },
    { header: 'Name', key: 'name', width: 26 },
    { header: 'Positions', key: 'positions', width: 50 }
  ];
  for (const machineType of machineTypes) {
    sheet.addRow({
      code: machineType.code,
      name: machineType.name,
      positions: formatPositions(machineType.positions)
    });
  }
}

function buildThreadsSheet(workbook: Workbook, threads: readonly ThreadDocument[]): void {
  const sheet = workbook.addWorksheet('Threads');
  sheet.columns = [
    { header: 'Thread', key: 'thread', width: 44 },
    { header: 'Brand', key: 'brand', width: 18 },
    { header: 'Ticket', key: 'ticket', width: 10 },
    { header: 'Composition', key: 'composition', width: 26 },
    { header: 'Cone yield m', key: 'coneYieldM', width: 14 }
  ];
  for (const thread of threads) {
    sheet.addRow({
      thread: formatThreadLabel({
        id: thread._id.toHexString(),
        brand: thread.brand,
        ticket: thread.ticket,
        composition: thread.composition,
        coneYieldM: thread.coneYieldM
      }),
      brand: thread.brand,
      ticket: thread.ticket,
      composition: thread.composition,
      coneYieldM: thread.coneYieldM
    });
  }
}

function buildInstructionsSheet(workbook: Workbook): void {
  const sheet = workbook.addWorksheet('Instructions');
  sheet.getColumn('A').width = 90;
  for (const line of INSTRUCTIONS) {
    sheet.addRow([line]);
  }
}

export interface OperationsTemplate {
  styleNumber: string;
  buffer: Buffer;
}

export async function buildOperationsTemplate(garmentId: string): Promise<OperationsTemplate> {
  const garment = await GarmentModel.findById(garmentId).select('styleNumber');
  if (!garment) {
    throw HttpError.notFound('That garment does not exist.');
  }

  const [machineTypes, threads] = await Promise.all([
    MachineTypeModel.find({ active: true }).sort({ code: 1 }),
    ThreadModel.find({ active: true }).sort({ brand: 1, ticket: 1 })
  ]);

  const workbook = new Workbook();
  buildOperationsSheet(workbook, machineTypes.length, threads.length);
  buildMachineTypesSheet(workbook, machineTypes);
  buildThreadsSheet(workbook, threads);
  buildInstructionsSheet(workbook);

  // exceljs ships its own `declare interface Buffer extends ArrayBuffer` ambient shim, which
  // does not line up with @types/node's newer generic `Buffer<ArrayBufferLike>`. The value at
  // runtime is a real Node Buffer either way — this is a types-only seam.
  const buffer = (await workbook.xlsx.writeBuffer()) as unknown as Buffer;
  return { styleNumber: garment.styleNumber, buffer };
}
