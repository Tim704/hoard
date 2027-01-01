// The public API's write surface, through the real route handlers and the
// real apiRoute: a read-only token never writes, inputs are checked before
// any provider call, everything is done as the token's owner, and a title
// already in the library is completed instead of duplicated.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const findToken = vi.fn();
const findActivity = vi.fn();
const fetchAlbum = vi.fn();
const searchAlbums = vi.fn();
const addResultForUser = vi.fn();
const updateActivityForUser = vi.fn();
const getApiLibraryItem = vi.fn();
const revalidated: string[] = [];

vi.mock('next/cache', () => ({ revalidatePath: (p: string) => void revalidated.push(p) }));
vi.mock('@/lib/prisma', () => ({
  prisma: {
    apiToken: { findUnique: (...a: unknown[]) => findToken(...a), updateMany: async () => ({ count: 1 }) },
    userMediaActivity: { findFirst: (...a: unknown[]) => findActivity(...a) },
  },
}));
vi.mock('@/lib/apis/deezer', () => ({
  fetchAlbum: (...a: unknown[]) => fetchAlbum(...a),
  searchAlbums: (...a: unknown[]) => searchAlbums(...a),
}));
vi.mock('@/lib/library/add-result', () => ({ addResultForUser: (...a: unknown[]) => addResultForUser(...a) }));
vi.mock('@/lib/library/update', () => ({ updateActivityForUser: (...a: unknown[]) => updateActivityForUser(...a) }));
vi.mock('@/lib/data-api', () => ({
  getApiLibraryItem: (...a: unknown[]) => getApiLibraryItem(...a),
  getApiLibraryPage: async () => ({ items: [], nextCursor: null }),
}));

const { POST } = await import('@/app/api/v1/library/route');
const { GET: SEARCH } = await import('@/app/api/v1/search/route');
const { generateToken } = await import('@/lib/api-tokens');

const bearer = `Bearer ${generateToken(Buffer.alloc(32, 7))}`;
let tokenSeq = 0;
/** A fresh token row per test, so the per-token rate limit never interferes. */
const asToken = (canWrite: unknown) =>
  findToken.mockResolvedValue({ id: `tok-write-${++tokenSeq}`, userId: 'owner', lastUsedAt: new Date(), canWrite });

const post = (body: unknown, raw = false) =>
  POST(
    new Request('http://x/api/v1/library', {
      method: 'POST',
      headers: { authorization: bearer, 'content-type': 'application/json' },
      body: raw ? (body as string) : JSON.stringify(body),
    }),
  );
const search = (qs: string) => SEARCH(new Request(`http://x/api/v1/search?${qs}`, { headers: { authorization: bearer } }));

const good = { category: 'music', externalId: 'deezer:344137457', status: 'COMPLETED' };
const album = { externalId: 'deezer:344137457', title: 'Blonde', imageUrl: 'https://img/b.jpg', subtitle: 'Frank Ocean', year: 2016, description: null, fields: { artist: 'Frank Ocean' } };
const shaped = { id: 'act1', category: 'music', status: 'COMPLETED', finishedAt: '2027-01-02T10:00:00.000Z', media: { externalId: 'deezer:344137457', title: 'Blonde' } };
const nothingWritten = () => {
  expect(findActivity).not.toHaveBeenCalled();
  expect(fetchAlbum).not.toHaveBeenCalled();
  expect(addResultForUser).not.toHaveBeenCalled();
  expect(updateActivityForUser).not.toHaveBeenCalled();
  expect(revalidated).toEqual([]);
};

beforeEach(() => {
  for (const m of [findToken, findActivity, fetchAlbum, searchAlbums, addResultForUser, updateActivityForUser, getApiLibraryItem]) m.mockReset();
  revalidated.length = 0;
  getApiLibraryItem.mockResolvedValue(shaped);
});

describe('POST /api/v1/library: who may write', () => {
  it('answers 403 forbidden to a read-only token and touches nothing', async () => {
    asToken(false);
    const res = await post(good);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: { code: 'forbidden', message: expect.stringMatching(/may not add titles/) } });
    nothingWritten();
  });

  it('treats anything but a stored `true` as read-only, whatever the body says', async () => {
    for (const flag of [undefined, null, 0, 1, 'true', {}]) {
      asToken(flag);
      const res = await post({ ...good, canWrite: true });
      expect(res.status, String(flag)).toBe(403);
    }
    // Even an invalid body is a 403 first: the body is never read.
    asToken(false);
    expect((await post('{nope', true)).status).toBe(403);
    nothingWritten();
  });

  it('answers 401 without a token', async () => {
    const res = await POST(new Request('http://x/api/v1/library', { method: 'POST', body: JSON.stringify(good) }));
    expect(res.status).toBe(401);
    nothingWritten();
  });
});

describe('POST /api/v1/library: validation comes before any lookup', () => {
  beforeEach(() => asToken(true));

  it('400 bad_request for a broken, oversized or wrong body', async () => {
    const bodies: Array<[unknown, boolean, RegExp]> = [
      ['{nope', true, /must be JSON/],
      ['', true, /must be JSON/],
      [JSON.stringify({ ...good, pad: 'x'.repeat(5000) }), true, /too large/],
      [[good], false, /JSON object/],
      [{ ...good, category: 'movies' }, false, /Only category "music"/],
      [{ ...good, status: 'PLANNED' }, false, /Only status "COMPLETED"/],
      [{ ...good, externalId: 'deezer:1/../../user' }, false, /externalId/],
      [{ ...good, externalId: 'manual:abc' }, false, /externalId/],
      [{ ...good, externalId: 'x'.repeat(201) }, false, /externalId/],
      [{ ...good, finishedAt: 'tomorrow' }, false, /ISO 8601/],
      [{ ...good, finishedAt: '2020-01-01T00:00:00.000Z' }, false, /2 days in the past/],
      [{ ...good, finishedAt: new Date(Date.now() + 3 * 86_400_000).toISOString() }, false, /1 day in the future/],
    ];
    for (const [body, raw, message] of bodies) {
      const res = await post(body, raw);
      expect(res.status, String(message)).toBe(400);
      expect(await res.json()).toEqual({ error: { code: 'bad_request', message: expect.stringMatching(message) } });
    }
    nothingWritten();
  });
});

describe('POST /api/v1/library: adding', () => {
  beforeEach(() => asToken(true));

  it('201: a new album is fetched by id and added for the token owner with finishedAt', async () => {
    findActivity.mockResolvedValueOnce(null);
    fetchAlbum.mockResolvedValue(album);
    addResultForUser.mockResolvedValue({ activityId: 'act1', existing: false, mediaId: 'm1' });
    const finishedAt = new Date(Date.now() - 3_600_000).toISOString();
    const res = await post({ ...good, finishedAt });
    expect(res.status).toBe(201);
    expect(res.headers.get('X-RateLimit-Limit')).toBe('60');
    expect(await res.json()).toEqual(shaped);
    expect(findActivity).toHaveBeenCalledWith({
      where: { userId: 'owner', category: 'MUSIC', musicAlbum: { externalId: 'deezer:344137457' } },
      select: { id: true },
    });
    expect(fetchAlbum).toHaveBeenCalledWith('deezer:344137457');
    expect(addResultForUser).toHaveBeenCalledWith('owner', 'music', album, 'COMPLETED', { finishedAt: new Date(finishedAt) });
    expect(updateActivityForUser).not.toHaveBeenCalled();
    expect(getApiLibraryItem).toHaveBeenCalledWith('owner', 'act1');
    expect(revalidated).toEqual(['/music', '/music/arena', '/franchises']);
  });

  it('finishedAt defaults to now', async () => {
    findActivity.mockResolvedValueOnce(null);
    fetchAlbum.mockResolvedValue(album);
    addResultForUser.mockResolvedValue({ activityId: 'act1', existing: false, mediaId: 'm1' });
    const before = Date.now();
    expect((await post(good)).status).toBe(201);
    const sent = addResultForUser.mock.calls[0][4].finishedAt as Date;
    expect(sent.getTime()).toBeGreaterThanOrEqual(before);
    expect(sent.getTime()).toBeLessThanOrEqual(Date.now());
  });

  it('404 when the provider has no such album, 502 when it cannot be asked; nothing is added', async () => {
    findActivity.mockResolvedValue(null);
    fetchAlbum.mockResolvedValueOnce(null);
    const missing = await post(good);
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ error: { code: 'not_found' } });

    vi.spyOn(console, 'error').mockImplementation(() => {});
    fetchAlbum.mockRejectedValueOnce(new Error('Deezer album lookup failed (503)'));
    const down = await post(good);
    expect(down.status).toBe(502);
    expect(await down.json()).toEqual({ error: { code: 'upstream_error', message: expect.not.stringMatching(/503|Deezer/) } });
    expect(addResultForUser).not.toHaveBeenCalled();
    expect(revalidated).toEqual([]);
  });
});

describe('POST /api/v1/library: already in the library', () => {
  beforeEach(() => asToken(true));

  it('200: a planned album becomes COMPLETED with finishedAt, without a provider call or a second row', async () => {
    findActivity.mockResolvedValueOnce({ id: 'act1' }).mockResolvedValueOnce({ status: 'PLANNED' });
    updateActivityForUser.mockResolvedValue({ ok: true, previous: {}, category: 'MUSIC' });
    const finishedAt = new Date(Date.now() - 86_400_000).toISOString();
    const res = await post({ ...good, finishedAt });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(shaped);
    expect(findActivity).toHaveBeenLastCalledWith({ where: { id: 'act1', userId: 'owner' }, select: { status: true } });
    expect(updateActivityForUser).toHaveBeenCalledWith('owner', 'act1', { status: 'COMPLETED' }, { finishedAt: new Date(finishedAt) });
    expect(fetchAlbum).not.toHaveBeenCalled();
    expect(addResultForUser).not.toHaveBeenCalled();
  });

  it('200: an album that is already COMPLETED is returned as it is', async () => {
    findActivity.mockResolvedValueOnce({ id: 'act1' }).mockResolvedValueOnce({ status: 'COMPLETED' });
    getApiLibraryItem.mockResolvedValue({ ...shaped, finishedAt: '2026-06-01T00:00:00.000Z' });
    const res = await post({ ...good, finishedAt: new Date().toISOString() });
    expect(res.status).toBe(200);
    expect((await res.json()).finishedAt).toBe('2026-06-01T00:00:00.000Z');
    expect(updateActivityForUser).not.toHaveBeenCalled();
    expect(addResultForUser).not.toHaveBeenCalled();
    expect(fetchAlbum).not.toHaveBeenCalled();
  });

  it('200: added by a parallel request in the meantime, it is completed rather than duplicated', async () => {
    findActivity.mockResolvedValueOnce(null).mockResolvedValueOnce({ status: 'PLANNED' });
    fetchAlbum.mockResolvedValue(album);
    addResultForUser.mockResolvedValue({ activityId: 'act7', existing: true, mediaId: 'm1' });
    updateActivityForUser.mockResolvedValue({ ok: true, previous: {}, category: 'MUSIC' });
    const res = await post(good);
    expect(res.status).toBe(200);
    expect(updateActivityForUser).toHaveBeenCalledWith('owner', 'act7', { status: 'COMPLETED' }, { finishedAt: expect.any(Date) });
  });

  it('500 when the update is refused (never a silent success)', async () => {
    findActivity.mockResolvedValueOnce({ id: 'act1' }).mockResolvedValueOnce({ status: 'DROPPED' });
    updateActivityForUser.mockResolvedValue({ ok: false, error: 'Not found.' });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await post(good);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: { code: 'internal', message: 'Something went wrong. Try again later.' } });
  });
});

describe('GET /api/v1/search', () => {
  const hit = (n: number) => ({ ...album, externalId: `deezer:${n}`, title: `Album ${n}`, fields: { artist: 'Frank Ocean', trackCount: 17 } });

  it('works with a read-only token and maps hits to five fields, at most 10', async () => {
    asToken(false);
    searchAlbums.mockResolvedValue(Array.from({ length: 14 }, (_, i) => hit(i + 1)));
    const res = await search('category=music&q=%20frank%20ocean%20');
    expect(res.status).toBe(200);
    expect(searchAlbums).toHaveBeenCalledWith('frank ocean');
    const body = await res.json();
    expect(body.items).toHaveLength(10);
    expect(body.items[0]).toEqual({ externalId: 'deezer:1', title: 'Album 1', artist: 'Frank Ocean', year: 2016, imageUrl: 'https://img/b.jpg' });
  });

  it('400 for another category, a missing or an overlong q, before any provider call', async () => {
    asToken(false);
    for (const qs of ['category=movies&q=alien', 'q=alien', 'category=music', 'category=music&q=%20', `category=music&q=${'a'.repeat(201)}`]) {
      const res = await search(qs);
      expect(res.status, qs).toBe(400);
      expect(await res.json()).toMatchObject({ error: { code: 'bad_request' } });
    }
    expect(searchAlbums).not.toHaveBeenCalled();
  });

  it('502 upstream_error when the provider fails, without its message', async () => {
    asToken(false);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    searchAlbums.mockRejectedValue(new Error('Deezer album search failed (Quota limit exceeded)'));
    const res = await search('category=music&q=blonde');
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: { code: 'upstream_error', message: expect.not.stringMatching(/Quota/) } });
  });

  it('401 without a token', async () => {
    expect((await SEARCH(new Request('http://x/api/v1/search?category=music&q=x'))).status).toBe(401);
    expect(searchAlbums).not.toHaveBeenCalled();
  });
});
