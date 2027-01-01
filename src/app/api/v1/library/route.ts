import { revalidatePath } from 'next/cache';

import { revalidateCategory } from '@/lib/actions/shared';
import { apiError, apiJson, apiRoute, forbidWrite } from '@/lib/api-auth';
import { decodeCursor, parseLimit } from '@/lib/api-tokens';
import { addAlbumAsCompleted, UpstreamError, type AddAlbumOutcome } from '@/lib/api-write';
import { MAX_ADD_BODY_BYTES, parseAddBody } from '@/lib/api-write-input';
import { isCategorySlug } from '@/lib/categories';
import { getApiLibraryItem, getApiLibraryPage } from '@/lib/data-api';
import { readCapped } from '@/lib/http-body';
import { isStatus } from '@/lib/status';

export const dynamic = 'force-dynamic';

/** GET /api/v1/library?category=&status=&limit=&cursor= (docs/API.md). */
export function GET(req: Request) {
  return apiRoute(req, async (userId) => {
    const params = new URL(req.url).searchParams;
    const category = params.get('category') || null;
    const status = params.get('status')?.toUpperCase() || null;
    const limit = parseLimit(params.get('limit'));
    const rawCursor = params.get('cursor');
    const cursor = rawCursor ? decodeCursor(rawCursor) : null;
    if (category && !isCategorySlug(category)) {
      return apiError(400, 'bad_request', 'Unknown category. Use books, movies, tv, anime, manga, games or music.');
    }
    if (status && !isStatus(status)) {
      return apiError(400, 'bad_request', 'Unknown status. Use PLANNED, CONSUMING, COMPLETED, ON_HOLD, RETIRED or DROPPED.');
    }
    if (limit == null) return apiError(400, 'bad_request', 'limit must be a whole number from 1 to 100.');
    if (rawCursor && !cursor) return apiError(400, 'bad_request', 'That cursor is not valid. Start again without one.');
    const page = await getApiLibraryPage(userId, {
      category: category && isCategorySlug(category) ? category : null,
      status: status && isStatus(status) ? status : null,
      limit,
      cursor,
    });
    return apiJson(page);
  });
}

/**
 * POST /api/v1/library — add an album as completed (docs/API.md). Only for a
 * token created with "May add titles"; the check comes before the body is
 * even read, and the body is validated before any provider or database call.
 */
export function POST(req: Request) {
  return apiRoute(req, async (userId, token) => {
    const forbidden = forbidWrite(token);
    if (forbidden) return forbidden;

    const raw = await readCapped(req, MAX_ADD_BODY_BYTES);
    if (raw === null) return apiError(400, 'bad_request', 'The request body is too large.');
    let body: unknown;
    try {
      body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
    } catch {
      return apiError(400, 'bad_request', 'The request body must be JSON.');
    }
    const input = parseAddBody(body);
    if (!input.ok) return apiError(400, 'bad_request', input.message);

    let outcome: AddAlbumOutcome | null;
    try {
      outcome = await addAlbumAsCompleted(userId, input.value.externalId, input.value.finishedAt);
    } catch (err) {
      if (!(err instanceof UpstreamError)) throw err;
      console.error('[api] album lookup failed:', err.cause);
      return apiError(502, 'upstream_error', 'The music provider did not answer. Try again later.');
    }
    if (!outcome) return apiError(404, 'not_found', 'The music provider has no album with that externalId.');

    revalidateCategory('music');
    revalidatePath('/franchises');
    const activity = await getApiLibraryItem(userId, outcome.activityId);
    if (!activity) throw new Error('The added activity could not be read back.');
    return apiJson(activity, outcome.created ? 201 : 200);
  });
}
