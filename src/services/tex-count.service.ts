import { Types, type FilterQuery } from 'mongoose';
import { TexCountModel, type TexCountAttrs, type TexCountDocument } from '../models/tex-count.model';
import { ThreadModel } from '../models/thread.model';
import { threadName } from '../domain/threadCalculation';
import type { TexCountDTO, TexCountListResponse } from '../dto/api-types';
import type { ListQuery } from '../schemas/common.schema';
import type { CreateTexCountBody, UpdateTexCountBody } from '../schemas/tex-count.schema';
import { HttpError } from '../utils/http-error';
import { escapeRegex } from '../utils/regex';

/**
 * CR-GOTC-03 R1 — the Tex counts tab. A Tex count is master data a thread library entry points
 * at; it carries no arithmetic. Shaped like the fabric library: a "used on" list, and a delete
 * that is refused while any thread still points at it.
 */

/** Thread labels per Tex count — the "Used on" column and the in-use refusal. */
async function usedOnByTexCount(): Promise<Map<string, string[]>> {
  const threads = await ThreadModel.find({ texCount: { $ne: null } })
    .select('brand ticket texCount')
    .sort({ brand: 1, ticket: 1 });

  const used = new Map<string, string[]>();
  for (const thread of threads) {
    if (!thread.texCount) continue;
    const key = thread.texCount.toString();
    const list = used.get(key) ?? [];
    list.push(threadName(thread));
    used.set(key, list);
  }
  return used;
}

function toDTO(texCount: TexCountDocument, usedOn: string[]): TexCountDTO {
  return {
    id: texCount._id.toHexString(),
    tex: texCount.tex,
    description: texCount.description,
    usedOn
  };
}

/** "27" finds Tex 27 itself; any text also searches the descriptions. */
function searchFilter(term: string | undefined): FilterQuery<TexCountAttrs> {
  if (!term) return {};
  const conditions: FilterQuery<TexCountAttrs>[] = [
    { description: new RegExp(escapeRegex(term), 'i') }
  ];
  const tex = Number(term.replace(/^tex\s*/i, ''));
  if (Number.isInteger(tex)) {
    conditions.push({ tex });
  }
  return { $or: conditions };
}

export async function listTexCounts(query: ListQuery): Promise<TexCountListResponse> {
  const filter = searchFilter(query.q);

  const [texCounts, total, usedOn] = await Promise.all([
    TexCountModel.find(filter)
      .sort({ tex: 1 })
      .skip((query.page - 1) * query.limit)
      .limit(query.limit),
    TexCountModel.countDocuments(filter),
    usedOnByTexCount()
  ]);

  return {
    items: texCounts.map((texCount) => toDTO(texCount, usedOn.get(texCount._id.toHexString()) ?? [])),
    total,
    page: query.page,
    limit: query.limit
  };
}

async function assertTexIsFree(tex: number, exceptId?: string): Promise<void> {
  const filter: Record<string, unknown> = { tex };
  if (exceptId) {
    filter._id = { $ne: new Types.ObjectId(exceptId) };
  }
  if (await TexCountModel.exists(filter)) {
    throw HttpError.duplicate(`Tex ${tex} is already in the list.`);
  }
}

export async function createTexCount(body: CreateTexCountBody): Promise<TexCountDTO> {
  await assertTexIsFree(body.tex);
  const texCount = await TexCountModel.create({ tex: body.tex, description: body.description });
  return toDTO(texCount, []);
}

export async function updateTexCount(id: string, body: UpdateTexCountBody): Promise<TexCountDTO> {
  const texCount = await TexCountModel.findById(id);
  if (!texCount) {
    throw HttpError.notFound('That Tex count does not exist.');
  }

  if (body.tex !== undefined && body.tex !== texCount.tex) {
    await assertTexIsFree(body.tex, id);
    texCount.tex = body.tex;
  }
  if (body.description !== undefined) texCount.description = body.description;

  await texCount.save();

  const usedOn = await usedOnByTexCount();
  return toDTO(texCount, usedOn.get(id) ?? []);
}

export async function deleteTexCount(id: string): Promise<void> {
  const texCount = await TexCountModel.findById(id);
  if (!texCount) {
    throw HttpError.notFound('That Tex count does not exist.');
  }

  const usedOn = (await usedOnByTexCount()).get(id) ?? [];
  if (usedOn.length > 0) {
    throw HttpError.inUse(
      `Tex ${texCount.tex} is set on ${usedOn.join(', ')}. Change those threads first.`,
      { threads: usedOn }
    );
  }

  await texCount.deleteOne();
}
