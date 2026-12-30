import { Workbook, type Borders } from 'exceljs';
import type { ThreadSummaryItem } from '../dto/api-types';
import { getThreadSummaryFor } from './thread-summary.service';

/**
 * CR-GOTC-06 R4 — one style's thread summary as an Excel sheet, in the factory's own format:
 * BODY PART | THREAD | TICKET | TEX | COMPOSITION | COLOUR | TOTAL METRES | CONES.
 *
 * One row per body part and thread, body parts in the operation breakdown's order (CR-GOTC-07
 * R1), with nothing merged, so the sheet sorts and filters. Cones
 * are bought per thread and colour, not per body part, so they sit on the thread's first row
 * only — repeating them would make the column add up to more than there is to buy.
 */

const COLUMNS = [
  { header: 'BODY PART', width: 26 },
  { header: 'THREAD', width: 18 },
  { header: 'TICKET', width: 10 },
  { header: 'TEX', width: 8 },
  { header: 'COMPOSITION', width: 26 },
  { header: 'COLOUR', width: 16 },
  { header: 'TOTAL METRES', width: 16 },
  { header: 'CONES', width: 10 }
] as const;

const METRES_COLUMN = 7;
const CONES_COLUMN = 8;
const RIGHT_COLUMNS = [3, 4, METRES_COLUMN, CONES_COLUMN] as const;
const NONE = '—';
const WHOLE_NUMBER = '#,##0';

const RULE: Partial<Borders> = { bottom: { style: 'medium' } };

export interface ThreadSummaryExport {
  styleNumber: string;
  buffer: Buffer;
}

/** What the figures leave out, said on the sheet — it is read away from GOTC. */
function gapNotes(summary: ThreadSummaryItem): string[] {
  const operations = (count: number): string => `${count} ${count === 1 ? 'operation' : 'operations'}`;
  const notes: string[] = [];
  if (summary.incompleteOperationCount > 0) {
    notes.push(
      `${operations(summary.incompleteOperationCount)} still missing a machine type, a thread or a colour — this list may grow.`
    );
  }
  if (summary.operationsWithoutSeamLength > 0) {
    notes.push(`${operations(summary.operationsWithoutSeamLength)} with no seam length — counted as 0 metres.`);
  }
  if (summary.operationsWithoutBodyPart > 0) {
    notes.push(`${operations(summary.operationsWithoutBodyPart)} with no body part — shown as ${NONE}.`);
  }
  return notes;
}

export async function buildThreadSummaryExport(garmentId: string): Promise<ThreadSummaryExport> {
  const summary = await getThreadSummaryFor(garmentId);

  const workbook = new Workbook();
  const sheet = workbook.addWorksheet('Thread summary', {
    pageSetup: { paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 }
  });
  COLUMNS.forEach((column, index) => {
    sheet.getColumn(index + 1).width = column.width;
  });

  sheet.addRow(['GARMENT THREAD SUMMARY']).font = { bold: true, size: 14 };
  const heading: Array<[string, string | number | Date, string?]> = [
    ['STYLE', summary.styleNumber],
    ['GARMENT', summary.garmentName],
    ['BUYER', summary.buyer],
    ['ORDER QUANTITY', summary.orderQuantity, WHOLE_NUMBER],
    ['WASTAGE %', summary.wastagePercent],
    ['GENERATED', new Date(), 'dd mmm yyyy']
  ];
  for (const [label, value, format] of heading) {
    const row = sheet.addRow([label, value]);
    row.getCell(1).font = { bold: true };
    row.getCell(2).alignment = { horizontal: 'left' };
    if (format) row.getCell(2).numFmt = format;
  }
  sheet.addRow([]);

  const header = sheet.addRow(COLUMNS.map((column) => column.header));
  header.eachCell((cell) => {
    cell.font = { bold: true };
    cell.border = RULE;
  });
  const headerRow = header.number;
  const firstDataRow = headerRow + 1;

  const conesShown = new Set<string>();
  for (const bodyPart of summary.bodyPartOrder) {
    for (const line of summary.lines) {
      const part = line.bodyParts.find((candidate) => candidate.bodyPart === bodyPart);
      if (!part) continue;
      sheet.addRow([
        bodyPart || NONE,
        line.brand,
        line.ticket,
        line.tex ?? NONE,
        line.composition,
        line.colour || NONE,
        part.metresWithWastage,
        conesShown.has(line.key) ? null : line.cones
      ]);
      conesShown.add(line.key);
    }
  }
  if (summary.lines.length === 0) {
    sheet.addRow(['No threads on this style yet.']);
  }
  const lastDataRow = sheet.rowCount;

  // SUM formulas, so the totals still hold if the factory edits a row; the result is written
  // too, for viewers that do not calculate.
  const sum = (column: 'G' | 'H'): string => `SUM(${column}${firstDataRow}:${column}${lastDataRow})`;
  const total = sheet.addRow([
    'TOTAL',
    null,
    null,
    null,
    null,
    null,
    { formula: sum('G'), result: summary.totalMetres },
    { formula: sum('H'), result: summary.totalCones }
  ]);
  total.font = { bold: true };
  for (let column = 1; column <= COLUMNS.length; column += 1) {
    total.getCell(column).border = { top: { style: 'medium' } };
  }

  for (let rowNumber = headerRow; rowNumber <= total.number; rowNumber += 1) {
    const row = sheet.getRow(rowNumber);
    for (const column of RIGHT_COLUMNS) row.getCell(column).alignment = { horizontal: 'right' };
    if (rowNumber > headerRow) {
      row.getCell(METRES_COLUMN).numFmt = WHOLE_NUMBER;
      row.getCell(CONES_COLUMN).numFmt = WHOLE_NUMBER;
    }
  }

  sheet.addRow([]);
  const notes = [
    'Total metres include wastage. Cones are bought per thread and colour, so a thread used on several body parts shows its cones once, on its first row.',
    ...gapNotes(summary)
  ];
  for (const note of notes) sheet.addRow([note]).font = { italic: true };

  sheet.views = [{ state: 'frozen', ySplit: headerRow }];
  sheet.autoFilter = { from: { row: headerRow, column: 1 }, to: { row: lastDataRow, column: COLUMNS.length } };
  sheet.pageSetup.printTitlesRow = `${headerRow}:${headerRow}`;

  // exceljs's own `Buffer` shim does not line up with @types/node's — see
  // `operation-template.service.ts`. At runtime it is a real Node Buffer.
  const buffer = (await workbook.xlsx.writeBuffer()) as unknown as Buffer;
  return { styleNumber: summary.styleNumber, buffer };
}
