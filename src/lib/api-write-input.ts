// ───────────────────────────────────────────────────────────────────────────
//  Input checks and the search shape of the public API's write surface
//  (docs/API.md: GET /api/v1/search, POST /api/v1/library). Pure. Everything a
//  client sends is checked here before any provider or database call.
// ───────────────────────────────────────────────────────────────────────────

import type { NormalizedResult } from './types';

/** The request body of POST /api/v1/library is tiny; anything larger is refused. */
export const MAX_ADD_BODY_BYTES = 4096;
export const MAX_SEARCH_QUERY = 200;
export const MAX_SEARCH_ITEMS = 10;
/** How far `finishedAt` may lie in the past and in the future. */
export const FINISHED_PAST_MS = 2 * 24 * 60 * 60 * 1000;
export const FINISHED_FUTURE_MS = 24 * 60 * 60 * 1000;

const EXTERNAL_ID = /^deezer:\d{1,20}$/;
/** A full ISO 8601 date-time with a zone: 2027-01-02T10:00:00Z, …:00.000Z, …+01:00. */
const ISO_MOMENT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$/;

export interface AddInput {
  category: 'music';
  externalId: string;
  status: 'COMPLETED';
  finishedAt: Date;
}

export type Parsed<T> = { ok: true; value: T } | { ok: false; message: string };

const bad = (message: string): { ok: false; message: string } => ({ ok: false, message });

/** The body of POST /api/v1/library, checked field by field. */
export function parseAddBody(body: unknown, now: Date = new Date()): Parsed<AddInput> {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    return bad('Send a JSON object with category, externalId and status.');
  }
  const b = body as Record<string, unknown>;
  if (b.category !== 'music') return bad('Only category "music" can be added for now.');
  if (b.status !== 'COMPLETED') return bad('Only status "COMPLETED" can be set for now.');
  if (typeof b.externalId !== 'string' || b.externalId.length > 200 || !EXTERNAL_ID.test(b.externalId)) {
    return bad('externalId must look like "deezer:123", as /search returns it.');
  }
  let finishedAt = now;
  if (b.finishedAt !== undefined) {
    if (typeof b.finishedAt !== 'string' || b.finishedAt.length > 40 || !ISO_MOMENT.test(b.finishedAt)) {
      return bad('finishedAt must be an ISO 8601 date and time with a zone, like 2027-01-02T10:00:00.000Z.');
    }
    finishedAt = new Date(b.finishedAt);
    const t = finishedAt.getTime();
    if (Number.isNaN(t)) return bad('finishedAt is not a real date.');
    if (t < now.getTime() - FINISHED_PAST_MS || t > now.getTime() + FINISHED_FUTURE_MS) {
      return bad('finishedAt must be no more than 2 days in the past or 1 day in the future.');
    }
  }
  return { ok: true, value: { category: 'music', externalId: b.externalId, status: 'COMPLETED', finishedAt } };
}

/** `?category=&q=` of GET /api/v1/search. */
export function parseSearchQuery(params: URLSearchParams): Parsed<{ category: 'music'; q: string }> {
  const category = params.get('category');
  if (category !== 'music') return bad('Only category=music can be searched for now.');
  const q = (params.get('q') ?? '').trim();
  if (!q) return bad('q is required: the text to search for.');
  if (q.length > MAX_SEARCH_QUERY) return bad(`q must be at most ${MAX_SEARCH_QUERY} characters.`);
  return { ok: true, value: { category, q } };
}

export interface ApiSearchItem {
  externalId: string;
  title: string;
  artist: string | null;
  year: number | null;
  imageUrl: string | null;
}

/** Album hits as the API shows them: the first 10 that POST /library would accept. */
export function apiSearchItems(results: NormalizedResult[]): ApiSearchItem[] {
  return results
    .filter((r) => EXTERNAL_ID.test(r.externalId))
    .slice(0, MAX_SEARCH_ITEMS)
    .map((r) => ({
      externalId: r.externalId,
      title: r.title,
      artist: typeof r.fields?.artist === 'string' && r.fields.artist ? r.fields.artist : r.subtitle || null,
      year: r.year ?? null,
      imageUrl: r.imageUrl ?? null,
    }));
}
