// ───────────────────────────────────────────────────────────────────────────
//  Adding a provider hit to a user's library, the whole way: the provider's
//  own details first (enrichResult), the write (addMediaForUser), then what
//  follows a new title (AniList push, settling a recommendation). Shared by
//  the `addToList` server action and the public API's POST /api/v1/library.
//  Deliberately NOT a 'use server' module: it trusts its `userId` argument.
//  Callers authenticate and validate the hit first, and revalidate afterwards.
// ───────────────────────────────────────────────────────────────────────────

import { enrichResult } from '@/lib/apis';
import { queueAniListPush } from '@/lib/anilist-sync-server';
import { getCategory, type CategorySlug } from '@/lib/categories';
import { UserError } from '@/lib/action-error';
import { addMediaForUser, type AddOutcome } from '@/lib/library/add';
import { settleRecommendationsForTitle } from '@/lib/recommendations-server';
import { settleSafely } from '@/lib/settle-safely';
import type { NormalizedResult } from '@/lib/types';

export async function addResultForUser(
  userId: string,
  slug: CategorySlug,
  result: NormalizedResult,
  status: 'COMPLETED' | 'PLANNED',
  opts: { finishedAt?: Date } = {},
): Promise<AddOutcome> {
  const cat = getCategory(slug);
  if (!cat) throw new UserError('Unknown category.');

  // Best-effort enrich the result with extra provider detail (runtime,
  // episode counts, …) before persisting, so dashboard metrics have data.
  const enriched = await enrichResult(slug, result);

  const outcome = await addMediaForUser(userId, slug, enriched.result, {
    status,
    metaFetchedAt: enriched.metaFetchedAt,
    seasons: enriched.seasons,
    trusted: enriched.trusted,
    ...(opts.finishedAt ? { finishedAt: opts.finishedAt } : {}),
  });

  // 8.2: a new anime / manga goes to AniList (an existing one didn't change).
  if (!outcome.existing) queueAniListPush(userId, outcome.activityId, cat.dbCategory);
  // A pick someone sent for this title is now in the library (never throws).
  if (!outcome.existing) await settleSafely(() => settleRecommendationsForTitle(userId, slug, outcome.mediaId));
  return outcome;
}
