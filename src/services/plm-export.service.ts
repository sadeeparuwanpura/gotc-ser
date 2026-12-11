import { Workbook } from 'exceljs';
import { PLM_COLUMNS, PLM_SPEC_FIELDS, type PlmColumnKey, type PositionName } from '../constants/domain';
import { formatThreadLabel } from '../domain/threadCalculation';
import { GarmentModel } from '../models/garment.model';
import { OperationModel } from '../models/operation.model';
import { HttpError } from '../utils/http-error';
import { loadMasterData, toDomainOperation } from './calculation.service';

/**
 * CR-GOTC-02 R3 — writes a garment's operations back out in the PLM's own layout: the same
 * columns, a heading row per section, and sequence numbers restarting under each heading.
 *
 * A thread column holds the GOTC label of the thread actually assigned
 * ("160 Gramax · Spun polyester · 5000 m"), which the importer matches exactly — so a sheet
 * exported here re-imports to the same assignments. Where nothing is assigned yet, the
 * PLM's original text is written instead, so nothing the PLM said is lost in the round trip.
 * The two GOTC columns at the end (seam length, colour code) are the ones the PLM lacks.
 *
 * Rows the import left out because they sew nothing (MANUAL, IRON-ST) were never operations
 * in GOTC, so they are not in the export either.
 */

type ThreadColumn = 'needleThread' | 'bobbinThread' | 'spreaderThread';

/** The reverse of the import's placement: which GOTC position fills each PLM thread column. */
const COLUMN_SOURCES: ReadonlyArray<{ column: ThreadColumn; positions: readonly PositionName[] }> = [
  { column: 'needleThread', positions: ['NEEDLE'] },
  { column: 'bobbinThread', positions: ['BOBBIN', 'LOWER_LOOPER'] },
  { column: 'spreaderThread', positions: ['SPREADER', 'UPPER_LOOPER'] }
];

const WIDTHS: Partial<Record<PlmColumnKey, number>> = {
  sequence: 10,
  description: 44,
  machineCode: 14,
  needleThread: 34,
  bobbinThread: 34,
  spreaderThread: 34,
  attachment: 18,
  comment: 30,
  criticalOperation: 12,
  seamLengthCm: 14,
  colourCode: 14
};

export interface PlmExport {
  styleNumber: string;
  buffer: Buffer;
}

export async function buildPlmExport(garmentId: string): Promise<PlmExport> {
  const garment = await GarmentModel.findById(garmentId).select('styleNumber name');
  if (!garment) {
    throw HttpError.notFound('That garment does not exist.');
  }

  const [operations, master] = await Promise.all([
    OperationModel.find({ garment: garment._id }).sort({ sequence: 1 }),
    loadMasterData()
  ]);
  const machineTypes = new Map(master.machineTypes.map((machineType) => [machineType.id, machineType]));
  const threads = new Map(master.threads.map((thread) => [thread.id, thread]));

  const workbook = new Workbook();
  const sheet = workbook.addWorksheet('Operation Breakdown', { views: [{ state: 'frozen', ySplit: 1 }] });
  sheet.columns = PLM_COLUMNS.map((column) => ({
    header: column.header,
    key: column.key,
    width: WIDTHS[column.key] ?? 14
  }));
  sheet.getRow(1).font = { bold: true };

  const hasSections = operations.some((operation) => (operation.section ?? '') !== '');
  let currentSection: string | null = null;
  let sequenceInSection = 0;

  for (const operation of operations) {
    const section = operation.section ?? '';
    if (hasSections && section !== currentSection) {
      currentSection = section;
      sequenceInSection = 0;
      const heading = sheet.addRow({ sequence: section || 'OTHER OPERATIONS' });
      heading.font = { bold: true };
    }
    sequenceInSection += 1;

    const domain = toDomainOperation(operation);
    const machineType = domain.machineTypeId ? machineTypes.get(domain.machineTypeId) ?? null : null;
    const plm = operation.plm;

    const values: Partial<Record<PlmColumnKey, string | number>> = {
      sequence: hasSections ? sequenceInSection : operation.sequence,
      description: operation.name,
      machineCode: machineType?.code ?? plm?.machineCode ?? '',
      comment: operation.notes,
      criticalOperation: plm?.criticalOperation ? 'TRUE' : 'FALSE',
      seamLengthCm: operation.seamLengthCm > 0 ? operation.seamLengthCm : '',
      colourCode: operation.colourCode
    };

    for (const field of PLM_SPEC_FIELDS) {
      if (field === 'machineCode') continue;
      values[field] = plm?.[field] ?? '';
    }

    for (const { column, positions } of COLUMN_SOURCES) {
      const position = machineType?.positions.find((candidate) => positions.includes(candidate.position));
      const threadId = position ? domain.threads[position.id] : undefined;
      const thread = threadId ? threads.get(threadId) : undefined;
      values[column] = thread ? formatThreadLabel(thread) : (plm?.[column] ?? '');
    }

    sheet.addRow(values);
  }

  // exceljs's own `Buffer` shim does not line up with @types/node's — see
  // `operation-template.service.ts`. At runtime it is a real Node Buffer.
  const buffer = (await workbook.xlsx.writeBuffer()) as unknown as Buffer;
  return { styleNumber: garment.styleNumber, buffer };
}
