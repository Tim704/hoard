// The ListenBrainz half of the `lastfm` job (spec 8.3, 05:00 server time):
// for each linked ListenBrainz account, read its album play counts once and
// compare them with the user's Planned and Ongoing albums. An album played to
// 80 % of its tracks gets a "Mark as Listened?" suggestion (stored on the
// link) and one notification. It never changes a status. Needs no key.

import { prisma } from '@/lib/prisma';
import { albumKey, fetchAlbumPlays } from '@/lib/apis/listenbrainz';
import { linkData, linksOf, patchLinkData, recordSync } from '@/lib/external-links';
import { suggestedIds, suggestsListened, withSuggested } from '@/lib/lastfm-suggest';
import { notify } from '@/lib/notify';

/** Most albums of one user compared per run. */
const MAX_ALBUMS = 2000;

export interface PlayCheckAlbum {
  id: string;
  title: string;
  artist: string | null;
  trackCount: number | null;
}

/** The albums (not in `skip`) whose plays reach 80 % of their track count. */
export function albumsToSuggest(
  albums: PlayCheckAlbum[],
  plays: Map<string, number>,
  skip: Set<string>,
): { id: string; title: string }[] {
  const found: { id: string; title: string }[] = [];
  for (const a of albums) {
    if (!a.artist || skip.has(a.id)) continue;
    if (suggestsListened(plays.get(albumKey(a.artist, a.title)), a.trackCount)) found.push({ id: a.id, title: a.title });
  }
  return found;
}

/**
 * Compare one user's albums with their ListenBrainz plays. Resolves to the
 * number compared and the new suggestions. Throws only when ListenBrainz fails.
 */
export async function checkListenBrainzForUser(
  userId: string,
  username: string,
  data: Record<string, unknown>,
): Promise<{ checked: number; suggested: number }> {
  const acts = await prisma.userMediaActivity.findMany({
    where: {
      userId,
      category: 'MUSIC',
      status: { in: ['PLANNED', 'CONSUMING'] },
      musicAlbum: { is: { artist: { not: null } } },
    },
    select: { id: true, musicAlbum: { select: { title: true, artist: true, trackCount: true } } },
    orderBy: { id: 'asc' },
    take: MAX_ALBUMS,
  });
  if (!acts.length) return { checked: 0, suggested: 0 };

  const plays = await fetchAlbumPlays(username);
  const skip = new Set([...suggestedIds(data), ...suggestedIds({ suggested: data.dismissed })]);
  const albums = acts.flatMap((a) => (a.musicAlbum ? [{ id: a.id, ...a.musicAlbum }] : []));
  const found = albumsToSuggest(albums, plays, skip);

  if (found.length) await patchLinkData(userId, 'listenbrainz', (d) => withSuggested(d, found.map((f) => f.id)));
  for (const f of found) {
    await notify(userId, {
      kind: 'lastfm',
      title: `Listened to ${f.title}?`,
      body: `ListenBrainz says you've played most of ${f.title}. Mark it as listened in Music.`,
      url: '/music',
      // The same key as the Last.fm job, so an album is announced once.
      dedupeKey: `lastfm-listened:${f.id}`,
    });
  }
  return { checked: albums.length, suggested: found.length };
}

export async function runListenBrainz(): Promise<{ users: number; checked: number; suggested: number; failed: number }> {
  const tally = { users: 0, checked: 0, suggested: 0, failed: 0 };
  for (const link of await linksOf('listenbrainz')) {
    tally.users++;
    try {
      const res = await checkListenBrainzForUser(link.userId, link.accountId, linkData(link));
      tally.checked += res.checked;
      tally.suggested += res.suggested;
      await recordSync(link.userId, 'listenbrainz', null);
    } catch (err) {
      tally.failed++;
      await recordSync(link.userId, 'listenbrainz', err instanceof Error ? err.message : 'ListenBrainz check failed.').catch(() => {});
    }
  }
  return tally;
}
