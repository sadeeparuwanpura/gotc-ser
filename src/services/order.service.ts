import { Types, type FilterQuery } from 'mongoose';
import {
  ORDER_STATUSES,
  ORDER_TRANSITIONS,
  STOCK_STATUSES,
  type OrderStatus
} from '../constants/domain';
import {
  ConeOrderModel,
  type ConeOrderAttrs,
  type ConeOrderDocument,
  type OrderLineAttrs
} from '../models/cone-order.model';
import { nextConeOrderCode } from '../models/counter.model';
import type {
  OrderDTO,
  OrderListItem,
  OrderListResponse,
  OrderStatusCounts
} from '../dto/api-types';
import { HttpError } from '../utils/http-error';
import { escapeRegex } from '../utils/regex';
import { withTransaction, sessionOption } from '../utils/transaction';
import {
  buildOrderRows,
  calculateFromContext,
  loadBreakdownBodyParts,
  loadContext,
  type BreakdownBodyParts
} from './calculation.service';
import type { AuthContext } from '../types/express';
import type {
  CreateOrderBody,
  LineCountBody,
  OrderListQuery,
  RemainingBody,
  TransitionBody
} from '../schemas/order.schema';
import { roundTo, splitLineCount, threadName } from '../domain/threadCalculation';

function toListItem(order: ConeOrderDocument): OrderListItem {
  return {
    id: order._id.toHexString(),
    code: order.code,
    garmentId: order.garment.toString(),
    styleNumber: order.styleNumber,
    garmentName: order.garmentName,
    buyer: order.buyer,
    quantity: order.quantity,
    wastagePercent: order.wastagePercent,
    roundingMode: order.roundingMode,
    setupMode: order.setupMode ?? null,
    status: order.status,
    totalMetres: order.totalMetres,
    totalCones: order.totalCones,
    createdByName: order.createdByName,
    createdAt: order.createdAt.toISOString(),
    approvedByName: order.approvedByName,
    approvedAt: order.approvedAt ? order.approvedAt.toISOString() : null,
    completedByName: order.completedByName ?? null,
    completedAt: order.completedAt ? order.completedAt.toISOString() : null,
    incompleteOperationCount: order.incompleteOperations?.length ?? 0,
    note: order.note
  };
}

/** How a line is matched to a count, or to the breakdown: by thread and colour. */
function lineKey(line: OrderLineAttrs): string {
  return `${line.thread.toString()}|${(line.colour ?? '').trim().toUpperCase()}`;
}

/** The order recorded no body part for some, or all, of this line's metres. */
function hasBodyPartGap(line: OrderLineAttrs): boolean {
  const parts = line.bodyParts ?? [];
  return parts.length === 0 || parts.some((part) => part.bodyPart === '');
}

/**
 * CR-GOTC-07 R2 — the body parts printed on a line. What the order recorded is always kept; the
 * breakdown only fills a gap, and only for the same thread in the same colour — never a guess.
 */
function bodyPartNames(line: OrderLineAttrs, breakdown: BreakdownBodyParts | null): string[] {
  const recorded = (line.bodyParts ?? []).map((part) => part.bodyPart).filter((bodyPart) => bodyPart !== '');
  if (!breakdown || !hasBodyPartGap(line)) return recorded;

  const rank = (bodyPart: string): number => {
    const position = breakdown.order.indexOf(bodyPart);
    return position === -1 ? breakdown.order.length : position;
  };
  return [...new Set([...recorded, ...(breakdown.byThread.get(lineKey(line)) ?? [])])].sort(
    (a, b) => rank(a) - rank(b)
  );
}

async function toOrderDTO(order: ConeOrderDocument): Promise<OrderDTO> {
  // Read only for an order with something to fill, so a fully recorded one never depends on it.
  const breakdown = order.lines.some(hasBodyPartGap)
    ? await loadBreakdownBodyParts(order.garment.toString())
    : null;
  return {
    ...toListItem(order),
    lines: order.lines.map((line) => ({
      threadId: line.thread.toString(),
      brand: line.brand,
      ticket: line.ticket,
      composition: line.composition,
      tex: line.tex ?? null,
      colour: line.colour ?? '',
      coneYieldM: line.coneYieldM,
      metresPerGarment: line.metresPerGarment,
      metresOrder: line.metresOrder,
      metresWithWastage: line.metresWithWastage,
      rawCones: line.rawCones,
      threadingCones: line.threadingCones ?? 0,
      cones: line.cones,
      remainingCones: line.remainingCones ?? null,
      bodyParts: (line.bodyParts ?? []).map((part) => ({
        bodyPart: part.bodyPart,
        metresWithWastage: part.metresWithWastage
      })),
      bodyPartNames: bodyPartNames(line, breakdown)
    })),
    rows: order.rows.map((row) => ({
      sequence: row.sequence,
      name: row.name,
      machineName: row.machineName,
      machines: row.machines ?? 1,
      cells: [...row.cells]
    })),
    maxCells: order.rows.reduce((widest, row) => Math.max(widest, row.cells.length), 0),
    incompleteOperations: (order.incompleteOperations ?? []).map((operation) => ({
      sequence: operation.sequence,
      name: operation.name,
      completeness: {
        noMachineType: operation.completeness.noMachineType,
        positionsWithoutThread: operation.completeness.positionsWithoutThread,
        positionsWithoutColour: operation.completeness.positionsWithoutColour
      }
    })),
    threadMatchingRequirements: order.threadMatchingRequirements ?? ''
  };
}

/** Matches order code, style number, garment name, buyer and approver. */
function searchFilter(term: string | undefined): FilterQuery<ConeOrderAttrs> {
  if (!term) return {};
  const pattern = new RegExp(escapeRegex(term), 'i');
  return {
    $or: [
      { code: pattern },
      { styleNumber: pattern },
      { garmentName: pattern },
      { buyer: pattern },
      { approvedByName: pattern }
    ]
  };
}

export async function listOrders(query: OrderListQuery): Promise<OrderListResponse> {
  const search = searchFilter(query.q);
  const filter: FilterQuery<ConeOrderAttrs> = query.status ? { ...search, status: query.status } : search;

  const [items, total, grouped, totals] = await Promise.all([
    ConeOrderModel.find(filter)
      .sort({ createdAt: -1 })
      .skip((query.page - 1) * query.limit)
      .limit(query.limit),
    ConeOrderModel.countDocuments(filter),
    // Chips count within the search term, across every status.
    ConeOrderModel.aggregate<{ _id: OrderStatus; count: number }>([
      { $match: search },
      { $group: { _id: '$status', count: { $sum: 1 } } }
    ]),
    // Register totals follow the screen's current filter, including the status chip.
    ConeOrderModel.aggregate<{ _id: null; cones: number; orders: number }>([
      { $match: filter },
      { $group: { _id: null, cones: { $sum: '$totalCones' }, orders: { $sum: 1 } } }
    ])
  ]);

  const byStatus = new Map(grouped.map((entry) => [entry._id, entry.count]));
  const counts = ORDER_STATUSES.reduce<OrderStatusCounts>(
    (accumulator, status) => ({ ...accumulator, [status]: byStatus.get(status) ?? 0 }),
    { All: grouped.reduce((sum, entry) => sum + entry.count, 0) } as OrderStatusCounts
  );

  const summary = totals[0];
  return {
    items: items.map(toListItem),
    total,
    page: query.page,
    limit: query.limit,
    counts,
    totals: { cones: summary?.cones ?? 0, orders: summary?.orders ?? 0 }
  };
}

async function requireOrder(id: string): Promise<ConeOrderDocument> {
  const order = await ConeOrderModel.findById(id);
  if (!order) {
    throw HttpError.notFound('That cone order does not exist.');
  }
  return order;
}

export async function getOrder(id: string): Promise<OrderDTO> {
  return toOrderDTO(await requireOrder(id));
}

/**
 * Snapshots everything at creation: identity, quantity, wastage, rounding mode, rows,
 * lines and totals. Editing the garment afterwards must never change this paper.
 *
 * CR-GOTC-03 R2 — built from the data entered so far. An operation that is not complete yet
 * does not block the order: whatever threads it already has are counted, its unassigned
 * positions are not, and the operation is frozen into `incompleteOperations` so the order
 * says what it left out. Only a breakdown with nothing to buy is refused.
 *
 * CR-GOTC-04 R2 — made for the sample room or the production line. The mode decides only the
 * threading floor (one machine of each type, or every operation's machines); the quantity is
 * whatever the caller sends, the style's order quantity when it sends none. Both are frozen,
 * with the style's thread matching requirements, so the sheet says what it was made for.
 */
export async function createOrder(body: CreateOrderBody, actor: AuthContext): Promise<OrderDTO> {
  const context = await loadContext(body.garmentId);
  const { garment } = context;

  const quantity = body.quantity ?? garment.orderQuantity;
  const wastagePercent = body.wastagePercent ?? garment.wastagePercent;
  const roundingMode = body.roundingMode ?? 'PER_THREAD';
  const setupMode = body.setupMode ?? 'SAMPLE_ROOM';

  const calculation = calculateFromContext(context, {
    quantity,
    wastagePercent,
    roundingMode,
    setupMode
  });

  if (context.operations.length === 0) {
    throw HttpError.nothingToOrder('NO_OPERATIONS');
  }
  if (!calculation.canCreateOrder) {
    throw HttpError.nothingToOrder('NO_THREADS');
  }

  const lines = calculation.threads.map((thread) => ({
    thread: new Types.ObjectId(thread.threadId),
    brand: thread.brand,
    ticket: thread.ticket,
    composition: thread.composition,
    tex: thread.tex,
    colour: thread.colour,
    coneYieldM: thread.coneYieldM,
    metresPerGarment: thread.metresPerGarment,
    metresOrder: thread.metresOrder,
    metresWithWastage: thread.metresWithWastage,
    rawCones: thread.rawCones,
    threadingCones: thread.threadingCones,
    cones: thread.cones,
    bodyParts: thread.bodyParts
  }));

  const order = await withTransaction(async (session) => {
    const code = await nextConeOrderCode(session);
    const [created] = await ConeOrderModel.create(
      [
        {
          code,
          garment: garment._id,
          styleNumber: garment.styleNumber,
          garmentName: garment.name,
          buyer: garment.buyer,
          quantity,
          wastagePercent,
          roundingMode,
          setupMode,
          status: 'Pending approval',
          lines,
          rows: buildOrderRows(context),
          incompleteOperations: calculation.incompleteOperations.map((operation) => ({
            sequence: operation.sequence,
            name: operation.name,
            completeness: operation.completeness
          })),
          threadMatchingRequirements: garment.threadMatchingRequirements ?? '',
          totalMetres: calculation.totalMetres,
          totalCones: calculation.totalCones,
          createdBy: new Types.ObjectId(actor.userId),
          createdByName: actor.name,
          note: body.note ?? ''
        }
      ],
      sessionOption(session)
    );

    if (!created) {
      throw HttpError.internal('The cone order could not be created.');
    }
    return created;
  });

  return toOrderDTO(order);
}

function assertTransition(order: ConeOrderDocument, next: OrderStatus): void {
  if (!ORDER_TRANSITIONS[order.status].includes(next)) {
    throw HttpError.invalidTransition(
      `${order.code} is ${order.status.toLowerCase()} and cannot move to ${next.toLowerCase()}.`,
      { from: order.status, to: next }
    );
  }
}

export async function submitOrder(id: string): Promise<OrderDTO> {
  const order = await requireOrder(id);
  assertTransition(order, 'Pending approval');
  order.status = 'Pending approval';
  await order.save();
  return toOrderDTO(order);
}

export async function approveOrder(id: string, actor: AuthContext): Promise<OrderDTO> {
  const order = await requireOrder(id);
  assertTransition(order, 'Approved');
  order.status = 'Approved';
  order.approvedBy = new Types.ObjectId(actor.userId);
  order.approvedByName = actor.name;
  order.approvedAt = new Date();
  await order.save();
  return toOrderDTO(order);
}

export async function rejectOrder(
  id: string,
  actor: AuthContext,
  body: TransitionBody
): Promise<OrderDTO> {
  const order = await requireOrder(id);
  assertTransition(order, 'Rejected');
  order.status = 'Rejected';
  // approvedBy doubles as the decision actor — the sheet reads "Rejected by <name> · <date>".
  order.approvedBy = new Types.ObjectId(actor.userId);
  order.approvedByName = actor.name;
  order.approvedAt = new Date();
  if (body.note !== undefined) order.note = body.note;
  await order.save();
  return toOrderDTO(order);
}

export async function placeOrder(
  id: string,
  _actor: AuthContext,
  body: TransitionBody
): Promise<OrderDTO> {
  const order = await requireOrder(id);
  assertTransition(order, 'Ordered');
  order.status = 'Ordered';
  if (body.note !== undefined) order.note = body.note;
  await order.save();
  return toOrderDTO(order);
}

/**
 * CR-GOTC-02 R2 — writes a count onto every line. Every line must be counted exactly once,
 * and no line can have more left than it bought. Validated in full before anything is set,
 * so a refused count never leaves half the lines changed.
 */
function applyRemaining(order: ConeOrderDocument, body: RemainingBody): void {
  const counted = new Map<string, number>();
  for (const entry of body.lines) {
    const key = `${entry.threadId}|${entry.colour}`;
    if (counted.has(key)) {
      throw HttpError.validation('Each thread on the order can only be counted once.');
    }
    counted.set(key, entry.cones);
  }

  const label = (line: ConeOrderDocument['lines'][number]): string =>
    `${threadName(line)}${line.colour ? ` ${line.colour}` : ''}`;

  const known = new Set(order.lines.map(lineKey));
  for (const key of counted.keys()) {
    if (!known.has(key)) {
      throw HttpError.validation(`That thread is not on ${order.code}.`, { key });
    }
  }

  for (const line of order.lines) {
    const cones = counted.get(lineKey(line));
    if (cones === undefined) {
      throw HttpError.validation(`Enter the cones left for ${label(line)}.`);
    }
    if (cones > line.cones) {
      throw HttpError.validation(
        `${label(line)}: cones left cannot be more than the ${line.cones} ordered.`
      );
    }
  }

  for (const line of order.lines) {
    line.remainingCones = roundTo(counted.get(lineKey(line)) ?? 0, 2);
  }
  order.markModified('lines');
  if (body.note !== undefined) order.note = body.note;
}

/** Ordered → Completed: production has closed and the left-over cones are counted. */
export async function completeOrder(
  id: string,
  actor: AuthContext,
  body: RemainingBody
): Promise<OrderDTO> {
  const order = await requireOrder(id);
  assertTransition(order, 'Completed');
  applyRemaining(order, body);
  order.status = 'Completed';
  order.completedBy = new Types.ObjectId(actor.userId);
  order.completedByName = actor.name;
  order.completedAt = new Date();
  await order.save();
  return toOrderDTO(order);
}

/** Corrects the count on an order that is already completed. Its completion record stands. */
export async function updateRemaining(id: string, body: RemainingBody): Promise<OrderDTO> {
  const order = await requireOrder(id);
  if (order.status !== 'Completed') {
    throw HttpError.invalidTransition(
      `${order.code} is ${order.status.toLowerCase()}. Cones left are counted when production is complete.`,
      { from: order.status }
    );
  }
  applyRemaining(order, body);
  await order.save();
  return toOrderDTO(order);
}

/**
 * CR-GOTC-02 R2 — counts one line, from the thread stock screen, as cones left or cones used.
 * Allowed once the cones are bought (Ordered or Completed). When the last uncounted line of an
 * Ordered order is counted, production is over for that order and it becomes Completed —
 * the same record "Production complete" on the order writes.
 */
export async function countOrderLine(
  id: string,
  actor: AuthContext,
  body: LineCountBody
): Promise<OrderDTO> {
  const order = await requireOrder(id);
  if (!STOCK_STATUSES.includes(order.status)) {
    throw HttpError.invalidTransition(
      `${order.code} is ${order.status.toLowerCase()}. Cones are counted once the order is placed.`,
      { from: order.status }
    );
  }

  const line = order.lines.find(
    (candidate) =>
      candidate.thread.toString() === body.threadId &&
      candidate.colour.trim().toUpperCase() === body.colour
  );
  if (!line) {
    throw HttpError.validation(`That thread is not on ${order.code}.`);
  }

  const label = `${threadName(line)}${line.colour ? ` ${line.colour}` : ''}`;
  if (body.remainingCones !== undefined && body.remainingCones > line.cones) {
    throw HttpError.validation(`${label}: cones left cannot be more than the ${line.cones} ordered.`);
  }
  if (body.usedCones !== undefined && body.usedCones > line.cones) {
    throw HttpError.validation(`${label}: cones used cannot be more than the ${line.cones} ordered.`);
  }

  line.remainingCones = splitLineCount(
    line.cones,
    body.remainingCones !== undefined
      ? { remainingCones: body.remainingCones }
      : { usedCones: body.usedCones ?? 0 }
  ).remainingCones;
  order.markModified('lines');

  const allCounted = order.lines.every((entry) => entry.remainingCones !== null && entry.remainingCones !== undefined);
  if (order.status === 'Ordered' && allCounted) {
    order.status = 'Completed';
    order.completedBy = new Types.ObjectId(actor.userId);
    order.completedByName = actor.name;
    order.completedAt = new Date();
  }

  await order.save();
  return toOrderDTO(order);
}

/**
 * CR-GOTC-02 R1 — Admin only (the route guard decides who), and at any status. Deleting an
 * Ordered or Completed order also takes its cones out of the thread stock register; that is
 * the admin's call, and the client says so before it asks.
 */
export async function deleteOrder(id: string): Promise<void> {
  const order = await requireOrder(id);
  await order.deleteOne();
}
