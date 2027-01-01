import { apiError, apiJson, apiRoute } from '@/lib/api-auth';
import { apiSearchItems, parseSearchQuery } from '@/lib/api-write-input';
import { searchAlbums } from '@/lib/apis/deezer';

export const dynamic = 'force-dynamic';

/** GET /api/v1/search?category=music&q= — albums to add with POST /api/v1/library (docs/API.md). */
export function GET(req: Request) {
  return apiRoute(req, async () => {
    const query = parseSearchQuery(new URL(req.url).searchParams);
    if (!query.ok) return apiError(400, 'bad_request', query.message);
    let results;
    try {
      results = await searchAlbums(query.value.q);
    } catch (err) {
      console.error('[api] album search failed:', err);
      return apiError(502, 'upstream_error', 'The music provider did not answer. Try again later.');
    }
    return apiJson({ items: apiSearchItems(results) });
  });
}
