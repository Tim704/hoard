// ───────────────────────────────────────────────────────────────────────────
//  Changing a title in a user's library: the write behind the `updateActivity`
//  server action and the public API's "already in the library" case.
//  Deliberately NOT a 'use server' module: it trusts its `userId` argument, so
//  it must never become a client-callable action. Callers authenticate first
//  and revalidate the pages afterwards.
// ───────────────────────────────────────────────────────────────────────────

import { prisma } from '@/lib/prisma';
import type { DbCategory } from '@/lib/categories';
import { appendQueueOrder } from '@/lib/actions/shared';
import { queueAniListPush } from '@/lib/anilist-sync-server';
import { getPrefs } from '@/lib/data-prefs';
import { applyDiaryForUpdate, touchesDiary } from '@/lib/diary';
import { eventsForUpdate, recordEvents } from '@/lib/events';
import { seenSeasonCountNow, userToday } from '@/lib/library/seen-seasons';
import { recordsSeenSeasons } from '@/lib/new-seasons';
import { normalizeRating } from '@/lib/rating';
import { settleRecommendationsForActivity } from '@/lib/recommendations-server';
import { settleSafely } from '@/lib/settle-safely';
import type { Status } from '@/lib/status';
import { stateOf, type ActivityState } from '@/lib/undo';

export interface ActivityChange {
  status?: Status;
  rating?: number | null;
  favorite?: boolean;
  notes?: string;
}

export interface UpdateOptions {
  /**
   * When the title was finished (public API only). With `status: 'COMPLETED'`
   * it replaces the "now, unless a date is already there" stamp, and the diary
   * entry of that finish is dated to its day.
   */
  finishedAt?: Date;
}

export type UpdateOutcome =
  | { ok: false; error: string }
  | { ok: true; previous: ActivityState; category: DbCategory };

/** Update one of `userId`'s titles; anyone else's id is "Not found.". Throws on a database failure. */
export async function updateActivityForUser(
  userId: string,
  id: string,
  data: ActivityChange,
  opts: UpdateOptions = {},
): Promise<UpdateOutcome> {
  const activity = await prisma.userMediaActivity.findUnique({ where: { id } });
  if (!activity || activity.userId !== userId) {
    return { ok: false, error: 'Not found.' };
  }

  // Build the patch from only the provided fields.
  const patch: {
    status?: Status;
    rating?: number | null;
    favorite?: boolean;
    notes?: string;
    finishedAt?: Date;
    queueOrder?: number | null;
    seenSeasonCount?: number | null;
  } = {};

  if (data.status !== undefined) patch.status = data.status;
  if (data.rating !== undefined) {
    if (typeof data.rating === 'number') {
      const rating = normalizeRating(data.rating);
      if (rating === null) return { ok: false, error: 'Score must be between 0 and 10.' };
      patch.rating = rating;
    } else {
      patch.rating = null;
    }
  }
  if (data.favorite !== undefined) patch.favorite = data.favorite;
  if (data.notes !== undefined) patch.notes = data.notes;

  // Stamp completion the first time an item is marked COMPLETED (or with the
  // caller's own finish date).
  if (data.status === 'COMPLETED') {
    if (opts.finishedAt) patch.finishedAt = opts.finishedAt;
    else if (!activity.finishedAt) patch.finishedAt = new Date();
  }

  // Queue membership follows status: leaving PLANNED drops the position,
  // entering PLANNED joins the end of the category's queue.
  if (data.status !== undefined && data.status !== activity.status) {
    if (activity.status === 'PLANNED') {
      patch.queueOrder = null;
    } else if (data.status === 'PLANNED') {
      patch.queueOrder = await appendQueueOrder(userId, activity.category as DbCategory);
    }
  }

  // 5.5: finishing or starting a show records its season count (this also
  // clears a "New season" badge). Tiers are untouched.
  if (recordsSeenSeasons(activity.category, activity.status as Status, data.status)) {
    patch.seenSeasonCount = await seenSeasonCountNow(activity.tvShowId, await userToday(userId));
  }

  const events = eventsForUpdate(
    { userId, activityId: id },
    { status: activity.status, rating: activity.rating },
    { status: patch.status, rating: patch.rating },
  );
  // The diary (3.1): finishes, score changes and the end of a repeat run.
  const diaryChange = { status: patch.status, rating: patch.rating };
  const diaryPrefs = touchesDiary(activity, diaryChange) ? await getPrefs(userId) : null;
  const { diaryEntryId } = await prisma.$transaction(async (tx) => {
    await tx.userMediaActivity.update({ where: { id }, data: patch as any });
    await recordEvents(tx, events);
    if (!diaryPrefs) return { diaryEntryId: undefined };
    return opts.finishedAt
      ? applyDiaryForUpdate(tx, activity, diaryChange, diaryPrefs, opts.finishedAt)
      : applyDiaryForUpdate(tx, activity, diaryChange, diaryPrefs);
  });
  // 8.2: after the commit, mirror a status or score change to AniList.
  if (patch.status !== undefined || patch.rating !== undefined) {
    queueAniListPush(userId, id, activity.category);
    // A new score or status can give a recommendation its verdict (never throws).
    await settleSafely(() => settleRecommendationsForActivity(userId, activity));
  }

  // Undo deletes exactly the diary entry this finish wrote.
  return {
    ok: true,
    previous: { ...stateOf(activity), ...(diaryEntryId ? { diaryEntryId } : {}) },
    category: activity.category as DbCategory,
  };
}
