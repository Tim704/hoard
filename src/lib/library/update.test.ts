// The update core trusts its userId: it must refuse another user's title
// without writing, and the API's finish date must land on the row and date
// the diary entry, while the server action's own behaviour stays as it was.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const activity = {
  id: 'a1',
  userId: 'owner',
  category: 'MUSIC',
  musicAlbumId: 'm1',
  tvShowId: null,
  status: 'PLANNED',
  rating: null as number | null,
  finishedAt: null as Date | null,
  queueOrder: 1000,
  favorite: false,
  notes: null,
  rewatching: false,
};
const updates: any[] = [];
const diaryNow: Array<Date | undefined> = [];

vi.mock('@/lib/prisma', () => ({
  prisma: {
    userMediaActivity: { findUnique: async () => ({ ...activity }) },
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({ userMediaActivity: { update: async (args: unknown) => void updates.push(args) } }),
  },
}));
vi.mock('@/lib/actions/shared', () => ({ appendQueueOrder: async () => 1 }));
vi.mock('@/lib/anilist-sync-server', () => ({ queueAniListPush: () => undefined }));
vi.mock('@/lib/events', () => ({ eventsForUpdate: () => [], recordEvents: async () => undefined }));
vi.mock('@/lib/data-prefs', () => ({ getPrefs: async () => ({ timeZone: 'UTC' }) }));
vi.mock('@/lib/diary', () => ({
  touchesDiary: () => true,
  applyDiaryForUpdate: async (...args: unknown[]) => {
    diaryNow.push(args[4] as Date | undefined);
    return { diaryEntryId: 'd1' };
  },
}));
vi.mock('@/lib/library/seen-seasons', () => ({ seenSeasonCountNow: async () => 0, userToday: async () => '2027-01-02' }));
vi.mock('@/lib/recommendations-server', () => ({ settleRecommendationsForActivity: async () => undefined }));

const { updateActivityForUser } = await import('./update');

beforeEach(() => {
  updates.length = 0;
  diaryNow.length = 0;
  activity.status = 'PLANNED';
  activity.finishedAt = null;
});

describe('updateActivityForUser', () => {
  it("refuses another user's title without writing", async () => {
    expect(await updateActivityForUser('someone-else', 'a1', { status: 'COMPLETED' })).toEqual({ ok: false, error: 'Not found.' });
    expect(updates).toEqual([]);
  });

  it('stamps now on a first finish and leaves the queue (as the action always did)', async () => {
    const before = Date.now();
    const res = await updateActivityForUser('owner', 'a1', { status: 'COMPLETED' });
    expect(res).toMatchObject({ ok: true, category: 'MUSIC', previous: { diaryEntryId: 'd1' } });
    expect(updates[0].where).toEqual({ id: 'a1' });
    expect(updates[0].data).toMatchObject({ status: 'COMPLETED', queueOrder: null });
    expect(updates[0].data.finishedAt.getTime()).toBeGreaterThanOrEqual(before);
    expect(diaryNow).toEqual([undefined]);
  });

  it('keeps an existing finish date when none is given', async () => {
    activity.status = 'DROPPED';
    activity.finishedAt = new Date('2026-06-01T00:00:00Z');
    await updateActivityForUser('owner', 'a1', { status: 'COMPLETED' });
    expect('finishedAt' in updates[0].data).toBe(false);
  });

  it("uses the caller's finish date, over an older one too, and dates the diary with it", async () => {
    activity.status = 'DROPPED';
    activity.finishedAt = new Date('2026-06-01T00:00:00Z');
    const finishedAt = new Date('2027-01-01T22:00:00Z');
    await updateActivityForUser('owner', 'a1', { status: 'COMPLETED' }, { finishedAt });
    expect(updates[0].data.finishedAt).toBe(finishedAt);
    expect(diaryNow).toEqual([finishedAt]);
  });

  it('ignores the finish date for any other status', async () => {
    await updateActivityForUser('owner', 'a1', { status: 'CONSUMING' }, { finishedAt: new Date() });
    expect('finishedAt' in updates[0].data).toBe(false);
  });
});
