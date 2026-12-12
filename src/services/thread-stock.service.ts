import { STOCK_STATUSES } from '../constants/domain';
import { ConeOrderModel } from '../models/cone-order.model';
import {
  rollUpThreadStock,
  roundTo,
  splitLineCount,
  type StockEntry
} from '../domain/threadCalculation';
import type {
  ThreadStockOrderRef,
  ThreadStockResponse,
  ThreadStockRow,
  ThreadStockTotals
} from '../dto/api-types';
import type { ListQuery } from '../schemas/common.schema';

/**
 * CR-GOTC-02 R2 — the thread stock register. Nothing is stored for it: every row is derived
 * from the frozen order snapshots, so it can never disagree with the sheets those orders
 * printed. The sums themselves are `rollUpThreadStock` in the domain module; this file only
 * groups the lines, carries the thread's identity and shapes the DTO.
 */

interface Identity {
  threadId: string;
  brand: string;
  ticket: number;
  composition: string;
  colour: string;
  coneYieldM: number;
}

function matches(identity: Identity, refs: readonly ThreadStockOrderRef[], term: string): boolean {
  const needle = term.toLowerCase();
  const haystack = [
    identity.brand,
    String(identity.ticket),
    identity.composition,
    identity.colour,
    ...refs.flatMap((ref) => [ref.code, ref.styleNumber, ref.garmentName])
  ];
  return haystack.some((value) => value.toLowerCase().includes(needle));
}

export async function listThreadStock(query: ListQuery): Promise<ThreadStockResponse> {
  // Newest first, so the first line met for a key carries the thread's latest identity.
  const orders = await ConeOrderModel.find({ status: { $in: STOCK_STATUSES } }).sort({
    createdAt: -1
  });

  const identities = new Map<string, Identity>();
  const refs = new Map<string, ThreadStockOrderRef[]>();
  const entries: StockEntry[] = [];

  for (const order of orders) {
    for (const line of order.lines) {
      const colour = line.colour.trim().toUpperCase();
      const key = `${line.thread.toString()}|${colour}`;

      if (!identities.has(key)) {
        identities.set(key, {
          threadId: line.thread.toString(),
          brand: line.brand,
          ticket: line.ticket,
          composition: line.composition,
          colour,
          coneYieldM: line.coneYieldM
        });
      }

      const counted = line.remainingCones === null || line.remainingCones === undefined
        ? null
        : splitLineCount(line.cones, { remainingCones: line.remainingCones });
      const list = refs.get(key) ?? [];
      list.push({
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
      });
      refs.set(key, list);

      entries.push({
        key,
        coneYieldM: line.coneYieldM,
        cones: line.cones,
        remainingCones: line.remainingCones ?? null
      });
    }
  }

  const rows: ThreadStockRow[] = rollUpThreadStock(entries).flatMap((totals) => {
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

  // Totals cover the whole filter. Adding up the rows the domain module already produced is
  // a column total, the same as the order register's `totals.cones` — not a cone calculation.
  const sum = (pick: (row: ThreadStockRow) => number): number =>
    roundTo(filtered.reduce((total, row) => total + pick(row), 0), 2);
  const totals: ThreadStockTotals = {
    threads: filtered.length,
    orders: new Set(filtered.flatMap((row) => row.orders.map((ref) => ref.orderId))).size,
    conesOrdered: sum((row) => row.conesOrdered),
    conesInProduction: sum((row) => row.conesInProduction),
    conesUsed: sum((row) => row.conesUsed),
    conesAvailable: sum((row) => row.conesAvailable)
  };

  const start = (query.page - 1) * query.limit;
  return {
    items: filtered.slice(start, start + query.limit),
    total: filtered.length,
    page: query.page,
    limit: query.limit,
    totals
  };
}
