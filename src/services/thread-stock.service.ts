import { STOCK_STATUSES, type ThreadStockGrouping } from '../constants/domain';
import { ConeOrderModel } from '../models/cone-order.model';
import {
  rollUpThreadStock,
  roundTo,
  splitLineCount,
  threadName,
  type StockEntry
} from '../domain/threadCalculation';
import type {
  ThreadStockGroupDTO,
  ThreadStockGroupResponse,
  ThreadStockLineDTO,
  ThreadStockOrderRef,
  ThreadStockResponse,
  ThreadStockRow,
  ThreadStockTotals
} from '../dto/api-types';
import type { ListQuery } from '../schemas/common.schema';
import type { ThreadStockGroupQuery } from '../schemas/thread-stock.schema';

/**
 * CR-GOTC-02 R2 — the thread stock register. Nothing is stored for it: every row is derived
 * from the frozen order snapshots, so it can never disagree with the sheets those orders
 * printed. The sums themselves are `rollUpThreadStock` in the domain module; this file only
 * groups the lines, carries the thread's identity and shapes the DTO.
 *
 * CR-GOTC-05 — the same lines grouped three more ways (by colour, style, order). Both
 * endpoints read `loadStockLines`, so every tab adds up the same cones.
 */

interface Identity {
  threadId: string;
  brand: string;
  ticket: number;
  composition: string;
  colour: string;
  coneYieldM: number;
}

/** One bought order line, with everything any tab groups, searches or shows it by. */
interface StockLine {
  /** `${threadId}|${colour}` — the By thread row it belongs to. */
  key: string;
  identity: Identity;
  ref: ThreadStockOrderRef;
  garmentId: string;
  entry: StockEntry;
}

/** Every line of every Ordered or Completed order, newest order first. */
async function loadStockLines(): Promise<StockLine[]> {
  // Newest first, so the first line met for a key carries the thread's latest identity.
  const orders = await ConeOrderModel.find({ status: { $in: STOCK_STATUSES } }).sort({
    createdAt: -1
  });

  const lines: StockLine[] = [];
  for (const order of orders) {
    for (const line of order.lines) {
      const colour = line.colour.trim().toUpperCase();
      const key = `${line.thread.toString()}|${colour}`;
      const counted = line.remainingCones === null || line.remainingCones === undefined
        ? null
        : splitLineCount(line.cones, { remainingCones: line.remainingCones });

      lines.push({
        key,
        identity: {
          threadId: line.thread.toString(),
          brand: line.brand,
          ticket: line.ticket,
          composition: line.composition,
          colour,
          coneYieldM: line.coneYieldM
        },
        ref: {
          orderId: order._id.toHexString(),
          code: order.code,
          styleNumber: order.styleNumber,
          garmentName: order.garmentName,
          status: order.status,
          orderedAt: order.createdAt.toISOString(),
          cones: line.cones,
          remainingCones: counted?.remainingCones ?? null,
          usedCones: counted?.usedCones ?? null,
          completedAt: order.completedAt ? order.completedAt.toISOString() : null
        },
        garmentId: order.garment.toString(),
        entry: {
          key,
          coneYieldM: line.coneYieldM,
          cones: line.cones,
          remainingCones: line.remainingCones ?? null
        }
      });
    }
  }
  return lines;
}

function includes(haystack: readonly string[], term: string): boolean {
  const needle = term.toLowerCase();
  return haystack.some((value) => value.toLowerCase().includes(needle));
}

function matches(identity: Identity, refs: readonly ThreadStockOrderRef[], term: string): boolean {
  return includes(
    [
      // The name covers brand and ticket on their own too: "Astra", "90" and "Astra 90" all match.
      threadName(identity),
      identity.composition,
      identity.colour,
      ...refs.flatMap((ref) => [ref.code, ref.styleNumber, ref.garmentName])
    ],
    term
  );
}

/**
 * Totals cover the whole filter. Adding up figures the domain module already produced is a
 * column total, the same as the order register's `totals.cones` — not a cone calculation.
 */
function sumTotals(
  figures: ReadonlyArray<Pick<ThreadStockRow, 'conesOrdered' | 'conesInProduction' | 'conesUsed' | 'conesAvailable'>>,
  threadKeys: Iterable<string>,
  orderIds: Iterable<string>
): ThreadStockTotals {
  const sum = (pick: (figure: (typeof figures)[number]) => number): number =>
    roundTo(figures.reduce((total, figure) => total + pick(figure), 0), 2);
  return {
    threads: new Set(threadKeys).size,
    orders: new Set(orderIds).size,
    conesOrdered: sum((figure) => figure.conesOrdered),
    conesInProduction: sum((figure) => figure.conesInProduction),
    conesUsed: sum((figure) => figure.conesUsed),
    conesAvailable: sum((figure) => figure.conesAvailable)
  };
}

export async function listThreadStock(query: ListQuery): Promise<ThreadStockResponse> {
  const lines = await loadStockLines();

  const identities = new Map<string, Identity>();
  const refs = new Map<string, ThreadStockOrderRef[]>();
  for (const line of lines) {
    if (!identities.has(line.key)) identities.set(line.key, line.identity);
    const list = refs.get(line.key) ?? [];
    list.push(line.ref);
    refs.set(line.key, list);
  }

  const rows: ThreadStockRow[] = rollUpThreadStock(lines.map((line) => line.entry)).flatMap((totals) => {
    const identity = identities.get(totals.key);
    const orderRefs = refs.get(totals.key) ?? [];
    if (!identity) return [];
    return [
      {
        key: totals.key,
        ...identity,
        orderCount: new Set(orderRefs.map((ref) => ref.orderId)).size,
        conesOrdered: totals.conesOrdered,
        conesInProduction: totals.conesInProduction,
        conesUsed: totals.conesUsed,
        conesAvailable: totals.conesAvailable,
        metresAvailable: totals.metresAvailable,
        lastOrderedAt: orderRefs[0]?.orderedAt ?? '',
        orders: orderRefs
      }
    ];
  });

  // The library reads like the thread library: brand, then ticket, then shade.
  rows.sort(
    (a, b) =>
      a.brand.localeCompare(b.brand) || a.ticket - b.ticket || a.colour.localeCompare(b.colour)
  );

  const filtered = query.q ? rows.filter((row) => matches(row, row.orders, query.q ?? '')) : rows;
  const totals = sumTotals(
    filtered,
    filtered.map((row) => row.key),
    filtered.flatMap((row) => row.orders.map((ref) => ref.orderId))
  );

  const start = (query.page - 1) * query.limit;
  return {
    items: filtered.slice(start, start + query.limit),
    total: filtered.length,
    page: query.page,
    limit: query.limit,
    totals
  };
}

// ---------------------------------------------------------------------------
// CR-GOTC-05 — by colour, by style, by order
// ---------------------------------------------------------------------------

function groupKeyOf(line: StockLine, by: ThreadStockGrouping): string {
  if (by === 'colour') return line.identity.colour;
  // By garment, not by the frozen style number: a style renamed between two orders is still
  // one style, shown under its newest number.
  if (by === 'style') return line.garmentId;
  return line.ref.orderId;
}

function toLineDTO(line: StockLine): ThreadStockLineDTO {
  return { ...line.ref, key: line.key, ...line.identity };
}

/** No-colour last; colours, style numbers alphabetically; orders newest first, like the register. */
function compareGroups(by: ThreadStockGrouping): (a: ThreadStockGroupDTO, b: ThreadStockGroupDTO) => number {
  if (by === 'order') return (a, b) => b.lastOrderedAt.localeCompare(a.lastOrderedAt) || b.label.localeCompare(a.label);
  if (by === 'colour') {
    return (a, b) => (a.label === '' ? 1 : 0) - (b.label === '' ? 1 : 0) || a.label.localeCompare(b.label);
  }
  return (a, b) => a.label.localeCompare(b.label);
}

/**
 * The register's order lines grouped by colour, style or order. Each line belongs to exactly
 * one group, and each group's figures are `rollUpThreadStock` over that group's lines, so the
 * groups of any tab add up to the same cones as the By thread rows.
 *
 * A search picks groups, as it picks rows on the By thread tab: a group is shown, whole, when
 * its own name or any of its lines matches. It never changes the figures of a group it shows.
 */
export async function listThreadStockGroups(query: ThreadStockGroupQuery): Promise<ThreadStockGroupResponse> {
  const lines = await loadStockLines();
  const { by } = query;

  const members = new Map<string, StockLine[]>();
  for (const line of lines) {
    const key = groupKeyOf(line, by);
    const list = members.get(key) ?? [];
    list.push(line);
    members.set(key, list);
  }

  const figures = rollUpThreadStock(lines.map((line) => ({ ...line.entry, key: groupKeyOf(line, by) })));

  const groups: ThreadStockGroupDTO[] = figures.flatMap((totals) => {
    const groupLines = members.get(totals.key) ?? [];
    const newest = groupLines[0];
    if (!newest) return [];
    return [
      {
        key: totals.key,
        label: by === 'colour' ? totals.key : by === 'style' ? newest.ref.styleNumber : newest.ref.code,
        detail:
          by === 'colour'
            ? ''
            : by === 'style'
              ? newest.ref.garmentName
              : `${newest.ref.styleNumber} · ${newest.ref.garmentName}`,
        status: by === 'order' ? newest.ref.status : null,
        threadCount: new Set(groupLines.map((line) => line.key)).size,
        orderCount: new Set(groupLines.map((line) => line.ref.orderId)).size,
        conesOrdered: totals.conesOrdered,
        conesInProduction: totals.conesInProduction,
        conesUsed: totals.conesUsed,
        conesAvailable: totals.conesAvailable,
        metresAvailable: totals.metresAvailable,
        lastOrderedAt: newest.ref.orderedAt,
        lines: groupLines.map(toLineDTO)
      }
    ];
  });

  groups.sort(compareGroups(by));

  const term = query.q ?? '';
  const filtered = term
    ? groups.filter(
        (group) =>
          includes([group.label, group.detail], term) ||
          group.lines.some((line) => matches(line, [line], term))
      )
    : groups;

  const totals = sumTotals(
    filtered,
    filtered.flatMap((group) => group.lines.map((line) => line.key)),
    filtered.flatMap((group) => group.lines.map((line) => line.orderId))
  );

  const start = (query.page - 1) * query.limit;
  return {
    items: filtered.slice(start, start + query.limit),
    total: filtered.length,
    page: query.page,
    limit: query.limit,
    by,
    totals
  };
}
