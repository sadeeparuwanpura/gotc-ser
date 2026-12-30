import { Types, type ClientSession } from 'mongoose';
import { GarmentModel } from '../models/garment.model';
import { OperationModel, type OperationPlmAttrs } from '../models/operation.model';
import { MachineTypeModel } from '../models/machine-type.model';
import { ThreadModel } from '../models/thread.model';
import {
  formatLegacyThreadLabel,
  formatThreadLabel,
  isOperationComplete,
  type MachineType as DomainMachineType,
  type Operation as DomainOperation,
  type Thread as DomainThread
} from '../domain/threadCalculation';
import { BODY_PART_MAX, BODY_PART_MESSAGE, POSITION_LABELS, type PositionName } from '../constants/domain';
import type { ImportProblem, ImportReport, ImportSummary } from '../dto/api-types';
import type { ImportOperationsBody, ImportRow } from '../schemas/operation-import.schema';
import { HttpError } from '../utils/http-error';
import { sessionOption, withTransaction } from '../utils/transaction';

/**
 * R2 — the server is the only validator. The browser only reads cells and sends strings
 * (see `operation-import.schema.ts`); every rule below — machine type and thread lookups,
 * the colour regex, the 1/2 threads rule, the bobbin exception — is checked here, once, the
 * same way whether the caller is a dry run or a real commit.
 */

export const COLOUR_REGEX = /^[A-Z0-9 -]{0,20}$/;
export const COLOUR_MESSAGE = 'Colour must be letters, numbers, spaces or hyphens, up to 20 characters.';

/** Template column order (left to right) — also the order problems are reported within a row. */
const POSITION_ORDER: readonly PositionName[] = ['NEEDLE', 'UPPER_LOOPER', 'LOWER_LOOPER', 'SPREADER', 'BOBBIN'];

const POSITION_COLUMN_PREFIX: Readonly<Record<PositionName, string>> = {
  NEEDLE: 'Needle',
  UPPER_LOOPER: 'Upper looper',
  LOWER_LOOPER: 'Lower looper',
  SPREADER: 'Spreader',
  BOBBIN: 'Bobbin'
};

export interface Master {
  machineTypes: DomainMachineType[];
  threads: DomainThread[];
}

/**
 * Active only — an inactive machine type or thread is reported as unknown, the same as one
 * that does not exist at all, because neither one is offered on the template's own sheets.
 * Mirrors `calculation.service.ts`'s `loadMasterData`, filtered.
 */
export async function loadActiveMaster(): Promise<Master> {
  const [machineTypes, threads] = await Promise.all([
    MachineTypeModel.find({ active: true }),
    ThreadModel.find({ active: true })
  ]);

  return {
    machineTypes: machineTypes.map((machineType) => ({
      id: machineType._id.toHexString(),
      name: machineType.name,
      code: machineType.code,
      colour: machineType.colour,
      positions: machineType.positions.map((position) => ({
        id: position._id.toHexString(),
        position: position.position,
        count: position.count,
        consumptionRatio: position.consumptionRatio
      }))
    })),
    threads: threads.map((thread) => ({
      id: thread._id.toHexString(),
      brand: thread.brand,
      ticket: thread.ticket,
      composition: thread.composition,
      coneYieldM: thread.coneYieldM
    }))
  };
}

export function findMachineType(value: string, machineTypes: readonly DomainMachineType[]): DomainMachineType | undefined {
  const needle = value.trim().toLowerCase();
  return machineTypes.find(
    (machineType) => machineType.code.toLowerCase() === needle || machineType.name.toLowerCase() === needle
  );
}

/** Lowercase, commas removed, whitespace collapsed — a sheet built from the template, or
 *  retyped by hand, matches the library either way. */
function normaliseThreadLabel(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/,/g, '')
    .replace(/\s+/g, ' ');
}

/** CR-GOTC-06 — sheets saved before the name changed still say "160 Gramax · …"; both are read. */
export function findThread(value: string, threads: readonly DomainThread[]): DomainThread | undefined {
  const needle = normaliseThreadLabel(value);
  return threads.find(
    (thread) =>
      normaliseThreadLabel(formatThreadLabel(thread)) === needle ||
      normaliseThreadLabel(formatLegacyThreadLabel(thread)) === needle
  );
}

export interface BuiltRow {
  sequence: number;
  name: string;
  machineType: DomainMachineType | null;
  seamLengthCm: number;
  colourCode: string;
  colourOverrides: Record<string, string>;
  threadsPerPosition: Record<string, number>;
  threads: Record<string, string>;
  notes: string;
  /** The PLM's section heading, or the template's Body part column (CR-GOTC-06). */
  section?: string;
  /** CR-GOTC-02 R3 — only the PLM import sets this; the GOTC template has no such columns. */
  plm?: OperationPlmAttrs | null;
}

export function toDomainOperation(excelRow: number, built: BuiltRow): DomainOperation {
  return {
    id: String(excelRow),
    sequence: built.sequence,
    name: built.name,
    machineTypeId: built.machineType?.id ?? null,
    seamLengthCm: built.seamLengthCm,
    threads: built.threads,
    colourCode: built.colourCode,
    colourOverrides: built.colourOverrides,
    threadsPerPosition: built.threadsPerPosition,
    machines: 1,
    notes: built.notes
  };
}

/**
 * Every rule in the contract's Import section, in template column order. Pushes to
 * `problems` and returns the best-effort operation the row describes — used for the
 * completeness summary either way, and for the documents actually written when the sheet
 * has no problems at all.
 */
function validateRow(row: ImportRow, master: Master, seenSequences: Map<number, number>, problems: ImportProblem[]): BuiltRow {
  const sequenceRaw = row.sequence.trim();
  const sequenceNum = Number(sequenceRaw);
  let sequence = 0;
  if (sequenceRaw === '' || !Number.isInteger(sequenceNum) || sequenceNum < 1) {
    problems.push({ row: row.row, column: 'Seq', message: 'Seq must be a whole number of 1 or more.' });
  } else {
    sequence = sequenceNum;
    if (seenSequences.has(sequenceNum)) {
      problems.push({ row: row.row, column: 'Seq', message: `Sequence ${sequenceNum} is used twice.` });
    } else {
      seenSequences.set(sequenceNum, row.row);
    }
  }

  const section = row.section.trim().toUpperCase();
  if (section.length > BODY_PART_MAX) {
    problems.push({ row: row.row, column: 'Body part', message: BODY_PART_MESSAGE });
  }

  const name = row.name.trim();
  if (name === '') {
    problems.push({ row: row.row, column: 'Operation', message: 'Operation name is required.' });
  }

  const machineTypeRaw = row.machineType.trim();
  let machineType: DomainMachineType | null = null;
  if (machineTypeRaw === '') {
    problems.push({ row: row.row, column: 'Machine type', message: 'Machine type is required.' });
  } else {
    machineType = findMachineType(machineTypeRaw, master.machineTypes) ?? null;
    if (!machineType) {
      problems.push({
        row: row.row,
        column: 'Machine type',
        message: `“${machineTypeRaw}” is not a machine type in GOTC. Use a code or name from the Machine types sheet.`
      });
    }
  }

  const seamRaw = row.seamLengthCm.trim();
  const seam = Number(seamRaw);
  const seamValid = seamRaw !== '' && Number.isFinite(seam) && seam > 0;
  if (!seamValid) {
    problems.push({
      row: row.row,
      column: 'Seam cm',
      message: 'Seam length must be a number of centimetres greater than 0.'
    });
  }

  const colourCodeRaw = row.colourCode.trim();
  let colourCode = '';
  if (colourCodeRaw !== '') {
    const upper = colourCodeRaw.toUpperCase();
    if (!COLOUR_REGEX.test(upper)) {
      problems.push({ row: row.row, column: 'Colour code', message: COLOUR_MESSAGE });
    } else {
      colourCode = upper;
    }
  }

  const notes = row.notes.trim();

  const threads: Record<string, string> = {};
  const threadsPerPosition: Record<string, number> = {};
  const colourOverrides: Record<string, string> = {};

  for (const positionName of POSITION_ORDER) {
    const cell = row.positions[positionName] ?? {};
    const prefix = POSITION_COLUMN_PREFIX[positionName];
    const threadRaw = (cell.thread ?? '').trim();
    const threadsRaw = (cell.threads ?? '').trim();
    const colourRaw = (cell.colour ?? '').trim();

    // Unconditional: the template has no "Bobbin threads" column at all, so any value here —
    // on any machine, whether or not it even has a bobbin — is the one, more specific problem.
    if (positionName === 'BOBBIN' && threadsRaw !== '') {
      problems.push({
        row: row.row,
        column: `${prefix} threads`,
        message: 'A bobbin always carries one thread. Leave this cell blank.'
      });
    }

    const position = machineType?.positions.find((candidate) => candidate.position === positionName) ?? null;

    if (machineType && !position) {
      const positionWords = POSITION_LABELS[positionName].toLowerCase();
      const message = `${machineType.name} has no ${positionWords}. Leave this cell blank.`;
      if (threadRaw !== '') {
        problems.push({ row: row.row, column: `${prefix} thread`, message });
      }
      if (positionName !== 'BOBBIN' && threadsRaw !== '') {
        problems.push({ row: row.row, column: `${prefix} threads`, message });
      }
      if (colourRaw !== '') {
        problems.push({ row: row.row, column: `${prefix} colour`, message });
      }
      continue;
    }

    if (!machineType || !position) {
      // No machine resolved at all — there is nothing to check this position's cells against.
      continue;
    }

    if (positionName !== 'BOBBIN' && threadsRaw !== '' && threadsRaw !== '1' && threadsRaw !== '2') {
      problems.push({ row: row.row, column: `${prefix} threads`, message: 'Threads must be 1 or 2.' });
    }

    let threadId: string | null = null;
    if (threadRaw !== '') {
      const thread = findThread(threadRaw, master.threads);
      if (!thread) {
        problems.push({
          row: row.row,
          column: `${prefix} thread`,
          message: `“${threadRaw}” is not in the thread library. Pick a thread from the Threads sheet.`
        });
      } else {
        threadId = thread.id;
      }
    }

    let positionColour = '';
    if (colourRaw !== '') {
      const upperColour = colourRaw.toUpperCase();
      if (!COLOUR_REGEX.test(upperColour)) {
        problems.push({ row: row.row, column: `${prefix} colour`, message: COLOUR_MESSAGE });
      } else {
        positionColour = upperColour;
      }
    }

    if (threadId) {
      threads[position.id] = threadId;
    }
    if (positionName !== 'BOBBIN' && threadsRaw === '2') {
      threadsPerPosition[position.id] = 2;
    }
    // Only when it differs from the operation's own colour code — otherwise the code alone
    // already gives this position the right effective colour (`colourAt` in threadCalculation.ts).
    if (positionColour !== '' && positionColour !== colourCode) {
      colourOverrides[position.id] = positionColour;
    }
  }

  return {
    sequence,
    name,
    machineType,
    seamLengthCm: seamValid ? seam : 0,
    colourCode,
    colourOverrides,
    threadsPerPosition,
    threads,
    notes,
    section
  };
}

interface ValidatedSheet {
  rows: Array<{ excelRow: number; built: BuiltRow }>;
  problems: ImportProblem[];
  summary: ImportSummary;
}

function validateSheet(rows: readonly ImportRow[], master: Master): ValidatedSheet {
  const problems: ImportProblem[] = [];
  const seenSequences = new Map<number, number>();

  const built = rows.map((row) => ({
    excelRow: row.row,
    built: validateRow(row, master, seenSequences, problems)
  }));

  const complete = built.filter(({ excelRow, built: row }) =>
    isOperationComplete(toDomainOperation(excelRow, row), row.machineType)
  ).length;

  return {
    rows: built,
    problems,
    summary: { rows: rows.length, complete, incomplete: rows.length - complete }
  };
}

export async function requireGarmentId(garmentId: string): Promise<Types.ObjectId> {
  const garment = await GarmentModel.findById(garmentId).select('_id');
  if (!garment) {
    throw HttpError.notFound('That garment does not exist.');
  }
  return garment._id;
}

/** Deletes everything first (`replace`) or reads the current tail (`append`), then inserts
 *  the sheet in Seq order. One transaction — see `operation.service.ts`'s `renumber`. */
export async function writeOperations(
  garmentId: Types.ObjectId,
  mode: ImportOperationsBody['mode'],
  ordered: readonly { built: BuiltRow }[],
  session?: ClientSession
): Promise<void> {
  let startSequence = 1;

  if (mode === 'append') {
    const last = await OperationModel.findOne({ garment: garmentId })
      .sort({ sequence: -1 })
      .select('sequence')
      .session(session ?? null);
    startSequence = (last?.sequence ?? 0) + 1;
  } else {
    await OperationModel.deleteMany({ garment: garmentId }, sessionOption(session));
  }

  const documents = ordered.map(({ built }, index) => ({
    garment: garmentId,
    sequence: startSequence + index,
    name: built.name,
    machineType: built.machineType ? new Types.ObjectId(built.machineType.id) : null,
    seamLengthCm: built.seamLengthCm,
    colourCode: built.colourCode,
    colourOverrides: new Map(Object.entries(built.colourOverrides)),
    threadsPerPosition: new Map(Object.entries(built.threadsPerPosition)),
    threads: new Map(
      Object.entries(built.threads).map(([positionId, threadId]) => [positionId, new Types.ObjectId(threadId)])
    ),
    machines: 1,
    notes: built.notes,
    section: built.section ?? '',
    plm: built.plm ?? null
  }));

  await OperationModel.insertMany(documents, sessionOption(session));
}

export async function importOperations(garmentId: string, body: ImportOperationsBody): Promise<ImportReport> {
  const id = await requireGarmentId(garmentId);
  const master = await loadActiveMaster();

  const { rows, problems, summary } = validateSheet(body.rows, master);

  if (!body.dryRun && problems.length > 0) {
    const count = problems.length;
    throw HttpError.validation(
      `${count} problem${count === 1 ? '' : 's'} in the sheet. Nothing has been saved.`,
      { problems, summary }
    );
  }

  if (body.dryRun || problems.length > 0) {
    return { ok: problems.length === 0, problems, summary, imported: 0 };
  }

  // All-or-nothing, and already guaranteed problem-free — safe to commit. Imported in the
  // sheet's own Seq order, not the order the rows happened to arrive in.
  const ordered = [...rows].sort((a, b) => a.built.sequence - b.built.sequence);

  await withTransaction((session) => writeOperations(id, body.mode, ordered, session));

  return { ok: true, problems: [], summary, imported: body.rows.length };
}
