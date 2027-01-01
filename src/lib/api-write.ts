// ───────────────────────────────────────────────────────────────────────────
//  The public API's one write (spec 8.7, docs/API.md): add an album to the
//  token owner's library as completed. Server-only; trusts `userId`, which
//  src/lib/api-auth.ts takes from the request's token, and an `externalId`
//  already checked by src/lib/api-write-input.ts. Every read and write is
//  scoped to that one user (G2); the album itself comes from Deezer by id,
//  never from the client.
// ───────────────────────────────────────────────────────────────────────────

import { prisma } from '@/lib/prisma';
import { fetchAlbum } from '@/lib/apis/deezer';
import { addResultForUser } from '@/lib/library/add-result';
import { updateActivityForUser } from '@/lib/library/update';

/** The provider could not be asked (network, HTTP or API failure): a 502, not a 500. */
export class UpstreamError extends Error {
  constructor(cause: unknown) {
    super('The music provider did not answer.', { cause });
    this.name = 'UpstreamError';
  }
}

export interface AddAlbumOutcome {
  activityId: string;
  /** False when the album was already in the library. */
  created: boolean;
}

/** The user's own activity for a stored album, if there is one. */
async function ownAlbumActivity(userId: string, externalId: string): Promise<string | null> {
  const row = await prisma.userMediaActivity.findFirst({
    where: { userId, category: 'MUSIC', musicAlbum: { externalId } },
    select: { id: true },
  });
  return row?.id ?? null;
}

/**
 * Add the album as COMPLETED with `finishedAt`. Already in the library: no
 * second row; it becomes COMPLETED with that date, unless it is COMPLETED
 * already, which is left as it is. Null when Deezer has no such album.
 * Throws `UpstreamError` when Deezer can't be asked, and on a database failure.
 */
export async function addAlbumAsCompleted(userId: string, externalId: string, finishedAt: Date): Promise<AddAlbumOutcome | null> {
  let activityId = await ownAlbumActivity(userId, externalId);
  if (!activityId) {
    let album;
    try {
      album = await fetchAlbum(externalId);
    } catch (err) {
      throw new UpstreamError(err);
    }
    if (!album) return null;
    // The same add the Add dialog does: details first, then the rows.
    const added = await addResultForUser(userId, 'music', album, 'COMPLETED', { finishedAt });
    if (!added.existing) return { activityId: added.activityId, created: true };
    activityId = added.activityId; // added meanwhile by another request
  }

  const current = await prisma.userMediaActivity.findFirst({ where: { id: activityId, userId }, select: { status: true } });
  if (!current) throw new Error('The activity disappeared while it was being completed.');
  if (current.status !== 'COMPLETED') {
    const res = await updateActivityForUser(userId, activityId, { status: 'COMPLETED' }, { finishedAt });
    if (!res.ok) throw new Error(`Could not complete the activity: ${res.error}`);
  }
  return { activityId, created: false };
}
