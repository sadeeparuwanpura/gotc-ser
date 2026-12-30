import { GarmentModel, type GarmentDocument } from '../models/garment.model';
import { bodyPartOf, bodyPartOrder } from '../domain/threadCalculation';
import type { ThreadSummaryItem, ThreadSummaryResponse } from '../dto/api-types';
import type { ListQuery } from '../schemas/common.schema';
import { HttpError } from '../utils/http-error';
import { calculateGarments, type GarmentFigures } from './calculation.service';
import { garmentSearchFilter } from './garment.service';

/**
 * CR-GOTC-06 — the garment thread summary: every thread variation a style uses, and which body
 * parts it sews, so a change can be sized up without opening the style.
 *
 * It is the garment screen's own calculation, reshaped — the same quantity, wastage, rounding
 * and production-line cones — so its totals are the screen's totals.
 */

function toSummary(garment: GarmentDocument, figures: GarmentFigures | undefined): ThreadSummaryItem {
  const operations = figures?.operations ?? [];
  const calculation = figures?.calculation;
  const threads = calculation?.threads ?? [];

  const sewn = new Set(threads.flatMap((thread) => thread.bodyParts.map((part) => part.bodyPart)));
  const partOrder = bodyPartOrder(operations).filter((bodyPart) => sewn.has(bodyPart));
  const colours = new Set(threads.map((thread) => thread.colour));
  colours.delete('');
  const threaded = new Set(threads.flatMap((thread) => thread.consumers.map((consumer) => consumer.operationId)));

  return {
    garmentId: garment._id.toHexString(),
    styleNumber: garment.styleNumber,
    garmentName: garment.name,
    buyer: garment.buyer,
    status: garment.status,
    orderQuantity: garment.orderQuantity,
    wastagePercent: garment.wastagePercent,
    threadCount: new Set(threads.map((thread) => thread.threadId)).size,
    colourCount: colours.size,
    bodyPartCount: partOrder.filter((bodyPart) => bodyPart !== '').length,
    totalMetres: calculation?.totalMetres ?? 0,
    totalCones: calculation?.totalCones ?? 0,
    operationCount: operations.length,
    incompleteOperationCount: calculation?.incompleteOperations.length ?? 0,
    operationsWithoutSeamLength: operations.filter((operation) => !(operation.seamLengthCm > 0)).length,
    operationsWithoutBodyPart: operations.filter(
      (operation) => bodyPartOf(operation) === '' && threaded.has(operation.id)
    ).length,
    bodyPartOrder: partOrder,
    lines: threads.map((thread) => ({
      key: thread.key,
      threadId: thread.threadId,
      brand: thread.brand,
      ticket: thread.ticket,
      composition: thread.composition,
      tex: thread.tex,
      colour: thread.colour,
      metresWithWastage: thread.metresWithWastage,
      cones: thread.cones,
      bodyParts: thread.bodyParts
    }))
  };
}

export async function listThreadSummaries(query: ListQuery): Promise<ThreadSummaryResponse> {
  const filter = garmentSearchFilter(query.q);
  const [garments, total] = await Promise.all([
    GarmentModel.find(filter)
      .sort({ styleNumber: 1 })
      .skip((query.page - 1) * query.limit)
      .limit(query.limit),
    GarmentModel.countDocuments(filter)
  ]);

  // Only the page's styles are costed, as in the garment library.
  const figures = await calculateGarments(garments);
  return {
    items: garments.map((garment) => toSummary(garment, figures.get(garment._id.toHexString()))),
    total,
    page: query.page,
    limit: query.limit
  };
}

export async function getThreadSummaryFor(garmentId: string): Promise<ThreadSummaryItem> {
  const garment = await GarmentModel.findById(garmentId);
  if (!garment) {
    throw HttpError.notFound('That garment does not exist.');
  }
  const figures = await calculateGarments([garment]);
  return toSummary(garment, figures.get(garment._id.toHexString()));
}
