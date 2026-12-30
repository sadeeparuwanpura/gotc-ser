import { PLM_COLUMNS, PLM_SPEC_FIELDS, type PlmColumnKey, type PositionName } from '../constants/domain';
import {
  isOperationComplete,
  type MachineType as DomainMachineType,
  type Thread as DomainThread
} from '../domain/threadCalculation';
import type {
  ImportProblem,
  PlmImportReport,
  PlmImportSummary,
  PlmSkippedRow,
  PlmUnmatchedThread
} from '../dto/api-types';
import type { OperationPlmAttrs } from '../models/operation.model';
import type { ImportPlmBody, PlmRow } from '../schemas/plm.schema';
import { HttpError } from '../utils/http-error';
import { withTransaction } from '../utils/transaction';
import {
  COLOUR_MESSAGE,
  COLOUR_REGEX,
  findMachineType,
  findThread,
  loadActiveMaster,
  requireGarmentId,
  toDomainOperation,
  writeOperations,
  type BuiltRow,
  type Master
} from './operation-import.service';

/**
 * CR-GOTC-02 R3 — fills a garment's operations from the factory's PLM operation-breakdown
 * export. Same contract as the GOTC template import: the browser sends cell text, this file
 * decides what it means, a dry run never writes, and a commit is all-or-nothing.
 *
 * The PLM sheet is not the GOTC template, so the rules differ in three places:
 *
 * 1. **Sections.** A row with text in the first column and nothing else is a heading
 *    ("SLEEVE", "NECK"). Sequence numbers restart under each one; GOTC numbers the whole
 *    breakdown 1..n in sheet order and keeps the heading on each operation as `section`.
 * 2. **Rows that sew nothing** — MANUAL, IRON-ST, no machine code — carry no thread, so they
 *    are left out of the cone calculation. The preview lists them; they never block.
 * 3. **Threads are free text** ("GRAMEX HL", "SEAM SOFT 160", "COATS ASTRA TEX 27"). Each is
 *    matched against the library by brand and ticket; one that cannot be matched leaves its
 *    position unassigned and is reported, so the rest of the sheet still imports.
 *
 * What does block: a machine code GOTC does not know (it decides every position and ratio,
 * so nothing sensible can be guessed), an invalid colour, an unreadable seam length, and more
 * than 300 operations.
 */

const MAX_OPERATIONS = 300;

const HEADER = Object.fromEntries(PLM_COLUMNS.map((column) => [column.key, column.header])) as Record<
  PlmColumnKey,
  string
>;

/** Work done with no sewing machine: no thread, so nothing for the cone order. */
const NON_SEWING_CODE = /^(MANUAL|HAND|IRON|PRESS|FUSING)/;

export function isNonSewingCode(machineCode: string): boolean {
  const code = machineCode.trim().toUpperCase();
  return code === '' || NON_SEWING_CODE.test(code);
}

type ThreadColumn = 'needleThread' | 'bobbinThread' | 'spreaderThread';

/**
 * Where each of the PLM's three thread columns lands on a GOTC machine, first position the
 * machine has (and is still free) wins. The PLM's "bobbin" thread is the under thread — a
 * lockstitch bobbin, or an overlock / flatlock looper underneath — and its "spreader" thread
 * the cover thread: a spreader, or an overlock's upper looper. A chain stitch with one
 * looper and an empty bobbin column takes its looper thread from the spreader column, which
 * is how the factory's sheets write a DNCS.
 */
const PLACEMENT: ReadonlyArray<{ column: ThreadColumn; positions: readonly PositionName[] }> = [
  { column: 'needleThread', positions: ['NEEDLE'] },
  { column: 'bobbinThread', positions: ['BOBBIN', 'LOWER_LOOPER'] },
  { column: 'spreaderThread', positions: ['SPREADER', 'UPPER_LOOPER', 'LOWER_LOOPER'] }
];

function compact(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** Numbers that read as a ticket. "TEX 27" / "TEX40" is a size in tex, not a ticket. */
function ticketNumbers(text: string): number[] {
  const numbers: number[] = [];
  for (const match of text.toUpperCase().matchAll(/(TEX\s*)?(\d+)/g)) {
    if (match[1] === undefined && match[2] !== undefined) numbers.push(Number(match[2]));
  }
  return numbers;
}

/** CR-GOTC-03 R1 — the Tex sizes a cell names: "TEX 27", "TEX40". */
function texNumbers(text: string): number[] {
  const numbers: number[] = [];
  for (const match of text.toUpperCase().matchAll(/TEX\s*(\d+)/g)) {
    if (match[1] !== undefined) numbers.push(Number(match[1]));
  }
  return numbers;
}

/**
 * Resolves a PLM thread cell to one library thread, or null when it cannot do so without
 * guessing. In order:
 *
 * - the GOTC label itself ("Gramax 160 · Spun polyester · 5000 m") — a GOTC PLM export, or one
 *   saved before CR-GOTC-06 with the ticket first;
 * - a bare ticket ("160") when exactly one library thread has that ticket;
 * - the brand inside the text, spacing and punctuation ignored ("SEAM SOFT 160" finds
 *   Seamsoft), narrowed by any ticket in the text. A ticket the library does not stock for
 *   that brand is a miss, not the nearest thread — "ASTRA 90" never becomes Astra 120;
 * - CR-GOTC-03 R1: when that still leaves several threads, a Tex size in the text ("COATS
 *   ASTRA TEX 27") picks the one whose Tex count is that size. A thread with no Tex count set
 *   is never assumed to be it.
 */
export function matchPlmThread(text: string, threads: readonly DomainThread[]): DomainThread | null {
  const trimmed = text.trim();
  if (trimmed === '') return null;

  const exact = findThread(trimmed, threads);
  if (exact) return exact;

  if (/^\d+$/.test(trimmed)) {
    const byTicket = threads.filter((thread) => thread.ticket === Number(trimmed));
    return byTicket.length === 1 ? (byTicket[0] ?? null) : null;
  }

  const haystack = compact(trimmed);
  const byBrand = threads.filter((thread) => {
    const brand = compact(thread.brand);
    return brand.length >= 3 && haystack.includes(brand);
  });
  if (byBrand.length === 0) return null;

  const tickets = ticketNumbers(trimmed);
  const candidates =
    tickets.length > 0 ? byBrand.filter((thread) => tickets.includes(thread.ticket)) : byBrand;
  if (candidates.length === 1) return candidates[0] ?? null;

  const texes = texNumbers(trimmed);
  if (candidates.length > 1 && texes.length > 0) {
    const byTex = candidates.filter(
      (thread) => thread.tex !== undefined && thread.tex !== null && texes.includes(thread.tex)
    );
    if (byTex.length === 1) return byTex[0] ?? null;
  }
  return null;
}

function cell(row: PlmRow, key: PlmColumnKey): string {
  return (row.cells[key] ?? '').trim();
}

function isTrue(value: string): boolean {
  return ['true', 'yes', 'y', '1'].includes(value.trim().toLowerCase());
}

interface Collected {
  operations: Array<{ excelRow: number; built: BuiltRow }>;
  problems: ImportProblem[];
  warnings: ImportProblem[];
  sections: string[];
  skipped: PlmSkippedRow[];
  unmatched: Map<string, number[]>;
}

/** Places a row's three thread cells onto the machine's positions; reports what it cannot. */
function placeThreads(
  row: PlmRow,
  machineType: DomainMachineType,
  master: Master,
  collected: Collected
): Record<string, string> {
  const threads: Record<string, string> = {};
  const taken = new Set<PositionName>();

  for (const { column, positions } of PLACEMENT) {
    const text = cell(row, column);
    if (text === '') continue;

    const target = positions
      .map((name) => machineType.positions.find((position) => position.position === name))
      .find((position) => position !== undefined && !taken.has(position.position));

    if (!target) {
      collected.warnings.push({
        row: row.row,
        column: HEADER[column],
        message: `${machineType.name} has no position for this thread, so “${text}” is not used.`
      });
      continue;
    }
    taken.add(target.position);

    const thread = matchPlmThread(text, master.threads);
    if (!thread) {
      // One row can name the same thread in two columns (needle and bobbin): list it once.
      const rows = collected.unmatched.get(text) ?? [];
      if (!rows.includes(row.row)) rows.push(row.row);
      collected.unmatched.set(text, rows);
      continue;
    }
    threads[target.id] = thread.id;
  }

  return threads;
}

function toPlm(row: PlmRow): OperationPlmAttrs {
  const fields = Object.fromEntries(PLM_SPEC_FIELDS.map((field) => [field, cell(row, field)])) as Record<
    (typeof PLM_SPEC_FIELDS)[number],
    string
  >;
  return { ...fields, criticalOperation: isTrue(cell(row, 'criticalOperation')) };
}

function readColour(raw: string, row: number, collected: Collected): string {
  if (raw === '') return '';
  const upper = raw.toUpperCase();
  if (!COLOUR_REGEX.test(upper)) {
    collected.problems.push({ row, column: HEADER.colourCode, message: COLOUR_MESSAGE });
    return '';
  }
  return upper;
}

function collect(body: ImportPlmBody, master: Master): Collected {
  const collected: Collected = {
    operations: [],
    problems: [],
    warnings: [],
    sections: [],
    skipped: [],
    unmatched: new Map()
  };

  // The sheet-wide colour is checked once, against the first row, rather than on every row.
  const sheetColourRaw = body.colourCode.trim();
  let sheetColour = '';
  if (sheetColourRaw !== '') {
    sheetColour = sheetColourRaw.toUpperCase();
    if (!COLOUR_REGEX.test(sheetColour)) {
      collected.problems.push({ row: body.rows[0]?.row ?? 1, column: 'Colour code', message: COLOUR_MESSAGE });
      sheetColour = '';
    }
  }

  let section = '';

  for (const row of body.rows) {
    const first = cell(row, 'sequence');
    const name = cell(row, 'description');
    const machineCode = cell(row, 'machineCode');

    if (name === '' && machineCode === '') {
      // A heading: text in the first column and nothing to sew. A number alone with nothing
      // beside it is an unused row the PLM left numbered — skip it silently.
      if (first !== '' && !/^\d+$/.test(first)) {
        section = first;
        collected.sections.push(first);
      }
      continue;
    }

    if (isNonSewingCode(machineCode)) {
      collected.skipped.push({ row: row.row, section, name, machineCode });
      continue;
    }

    if (name === '') {
      collected.problems.push({
        row: row.row,
        column: HEADER.description,
        message: 'Operation description is required.'
      });
    }

    const machineType = findMachineType(machineCode, master.machineTypes) ?? null;
    if (!machineType) {
      collected.problems.push({
        row: row.row,
        column: HEADER.machineCode,
        message: `“${machineCode}” is not a machine type in GOTC. Add it under Machine types with this code, then upload the sheet again.`
      });
    }

    const seamRaw = cell(row, 'seamLengthCm');
    let seamLengthCm = 0;
    if (seamRaw !== '') {
      const seam = Number(seamRaw);
      if (!Number.isFinite(seam) || seam < 0) {
        collected.problems.push({
          row: row.row,
          column: HEADER.seamLengthCm,
          message: 'Seam length must be a number of centimetres. Leave it blank if it is not known yet.'
        });
      } else {
        seamLengthCm = seam;
      }
    }

    const rowColour = readColour(cell(row, 'colourCode'), row.row, collected);

    collected.operations.push({
      excelRow: row.row,
      built: {
        sequence: collected.operations.length + 1,
        name,
        machineType,
        seamLengthCm,
        colourCode: rowColour || sheetColour,
        colourOverrides: {},
        threadsPerPosition: {},
        threads: machineType ? placeThreads(row, machineType, master, collected) : {},
        notes: cell(row, 'comment'),
        section,
        plm: toPlm(row)
      }
    });
  }

  if (collected.operations.length > MAX_OPERATIONS) {
    collected.problems.push({
      row: collected.operations[MAX_OPERATIONS]?.excelRow ?? 1,
      column: HEADER.description,
      message: `The sheet has more than ${MAX_OPERATIONS} operations. Split it into two files.`
    });
  }

  if (collected.operations.length === 0 && collected.problems.length === 0) {
    collected.problems.push({
      row: body.rows[0]?.row ?? 1,
      column: HEADER.machineCode,
      message: 'The sheet has no sewing operations to import.'
    });
  }

  return collected;
}

function summarise(collected: Collected): PlmImportSummary {
  const complete = collected.operations.filter(({ excelRow, built }) =>
    isOperationComplete(toDomainOperation(excelRow, built), built.machineType)
  ).length;
  return {
    rows: collected.operations.length,
    complete,
    incomplete: collected.operations.length - complete,
    sections: collected.sections.length,
    skipped: collected.skipped.length,
    withoutSeamLength: collected.operations.filter(({ built }) => built.seamLengthCm <= 0).length
  };
}

function unmatchedList(collected: Collected): PlmUnmatchedThread[] {
  return [...collected.unmatched.entries()]
    .map(([text, rows]) => ({ text, rows }))
    .sort((a, b) => b.rows.length - a.rows.length || a.text.localeCompare(b.text));
}

export async function importPlmOperations(garmentId: string, body: ImportPlmBody): Promise<PlmImportReport> {
  const id = await requireGarmentId(garmentId);
  const master = await loadActiveMaster();

  const collected = collect(body, master);
  const summary = summarise(collected);

  const report: PlmImportReport = {
    ok: collected.problems.length === 0,
    problems: collected.problems,
    warnings: collected.warnings,
    summary,
    sections: collected.sections,
    skipped: collected.skipped,
    unmatchedThreads: unmatchedList(collected),
    imported: 0
  };

  if (!body.dryRun && !report.ok) {
    const count = collected.problems.length;
    throw HttpError.validation(
      `${count} problem${count === 1 ? '' : 's'} in the sheet. Nothing has been saved.`,
      { ...report }
    );
  }

  if (body.dryRun || !report.ok) {
    return report;
  }

  // Sheet order is the sequence — the PLM numbers each section from 1, so its own numbers
  // cannot order the whole breakdown.
  await withTransaction((session) => writeOperations(id, body.mode, collected.operations, session));

  return { ...report, imported: collected.operations.length };
}
