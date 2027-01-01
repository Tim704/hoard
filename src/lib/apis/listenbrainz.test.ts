// ListenBrainz play counts (spec 8.3): the matching key, the stats mappers,
// the request paths (with `fetch` stubbed) and which albums get suggested.

import { afterEach, describe, expect, it, vi } from 'vitest';

import { albumsToSuggest } from '@/lib/jobs/listenbrainz';

import {
  albumKey,
  fetchAlbumPlays,
  listenBrainzUserExists,
  mapAlbumPlays,
  mergePlays,
  validListenBrainzUser,
} from './listenbrainz';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

afterEach(() => vi.unstubAllGlobals());

describe('albumKey', () => {
  it('ignores case, accents, punctuation and bracketed edition suffixes', () => {
    const key = albumKey('Beyoncé', 'Lemonade');
    expect(albumKey('BEYONCE', 'Lemonade (Deluxe Edition)')).toBe(key);
    expect(albumKey('Beyoncé', 'Lemonade [Explicit]')).toBe(key);
    expect(albumKey('Simon & Garfunkel', 'Bookends')).toBe(albumKey('Simon and Garfunkel', 'Bookends'));
    expect(albumKey('Radiohead', 'OK Computer')).not.toBe(albumKey('Radiohead', 'Kid A'));
  });

  it('keeps a title that is nothing but brackets, and non-Latin names', () => {
    expect(albumKey('Sigur Rós', '( )')).toBe('sigurros|');
    expect(albumKey('Sigur Rós', '(untitled)')).toBe('sigurros|untitled');
    expect(albumKey('椎名林檎', '無罪モラトリアム')).toBe('椎名林檎|無罪モラトリアム');
  });
});

describe('mapAlbumPlays', () => {
  it('adds editions of one album together and drops unusable rows', () => {
    const plays = mapAlbumPlays({
      payload: {
        releases: [
          { artist_name: 'Frank Ocean', release_name: 'Blonde', listen_count: 20 },
          { artist_name: 'Frank Ocean', release_name: 'Blonde (Explicit)', listen_count: 5 },
          { artist_name: 'Frank Ocean', release_name: '', listen_count: 9 },
          { artist_name: null, release_name: 'X', listen_count: 9 },
          { artist_name: 'A', release_name: 'B', listen_count: 0 },
        ],
      },
    });
    expect([...plays]).toEqual([[albumKey('Frank Ocean', 'Blonde'), 25]]);
    expect(mapAlbumPlays({}).size).toBe(0);
  });

  it('reads release groups, and merging keeps the larger count', () => {
    const groups = mapAlbumPlays({
      payload: { release_groups: [{ artist_name: 'Frank Ocean', release_group_name: 'Blonde', listen_count: 30 }] },
    });
    const releases = new Map([[albumKey('Frank Ocean', 'Blonde'), 25], ['x|y', 3]]);
    expect(mergePlays(groups, releases)).toEqual(new Map([[albumKey('Frank Ocean', 'Blonde'), 30], ['x|y', 3]]));
  });
});

describe('requests', () => {
  it('checks user names before they reach a URL', () => {
    expect(validListenBrainzUser('rob')).toBe(true);
    expect(validListenBrainzUser('Some User 12')).toBe(true);
    expect(validListenBrainzUser('')).toBe(false);
    expect(validListenBrainzUser('a/b')).toBe(false);
    expect(validListenBrainzUser('a?b')).toBe(false);
    expect(validListenBrainzUser('x'.repeat(65))).toBe(false);
  });

  it('looks a user up: 404 is "no such user", other failures throw', async () => {
    const fetchMock = vi.fn(async (_url: string) => json({ payload: { count: 3 } }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await listenBrainzUserExists('Some User')).toBe(true);
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.listenbrainz.org/1/user/Some%20User/listen-count');
    vi.stubGlobal('fetch', vi.fn(async () => json({ code: 404, error: 'Cannot find user' }, 404)));
    expect(await listenBrainzUserExists('nobody')).toBe(false);
    vi.stubGlobal('fetch', vi.fn(async () => json({}, 429)));
    await expect(listenBrainzUserExists('rob')).rejects.toThrow(/\(429\)/);
  });

  it('reads both stats lists; 204 (not calculated yet) is empty', async () => {
    const fetchMock = vi.fn(async (url: string) =>
      url.includes('/release-groups')
        ? json({ payload: { release_groups: [{ artist_name: 'A', release_group_name: 'One', listen_count: 12 }] } })
        : json({ payload: { releases: [{ artist_name: 'A', release_name: 'One', listen_count: 10 }, { artist_name: 'B', release_name: 'Two', listen_count: 4 }] } }),
    );
    vi.stubGlobal('fetch', fetchMock);
    expect(await fetchAlbumPlays('rob')).toEqual(new Map([['a|one', 12], ['b|two', 4]]));
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual([
      'https://api.listenbrainz.org/1/stats/user/rob/release-groups?range=all_time&count=1000',
      'https://api.listenbrainz.org/1/stats/user/rob/releases?range=all_time&count=1000',
    ]);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 204 })));
    expect((await fetchAlbumPlays('new-user')).size).toBe(0);
    vi.stubGlobal('fetch', vi.fn(async () => json({}, 503)));
    await expect(fetchAlbumPlays('rob')).rejects.toThrow(/\(503\)/);
  });
});

describe('albumsToSuggest', () => {
  const plays = new Map([[albumKey('Frank Ocean', 'Blonde'), 14], [albumKey('Radiohead', 'Kid A'), 3]]);
  const albums = [
    { id: 'a', title: 'Blonde', artist: 'Frank Ocean', trackCount: 17 }, // 14 of 17 = 82 %
    { id: 'b', title: 'Kid A', artist: 'Radiohead', trackCount: 10 }, // 30 %
    { id: 'c', title: 'Blonde', artist: 'Frank Ocean', trackCount: null }, // no track count
    { id: 'd', title: 'Blonde', artist: null, trackCount: 17 },
    { id: 'e', title: 'Unplayed', artist: 'Nobody', trackCount: 5 },
  ];

  it('suggests only albums played to 80 % of a known track count', () => {
    expect(albumsToSuggest(albums, plays, new Set())).toEqual([{ id: 'a', title: 'Blonde' }]);
  });

  it('leaves out albums already suggested or dismissed', () => {
    expect(albumsToSuggest(albums, plays, new Set(['a']))).toEqual([]);
  });
});
