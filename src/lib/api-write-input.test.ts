import { describe, expect, it } from 'vitest';

import { apiSearchItems, parseAddBody, parseSearchQuery } from './api-write-input';

const now = new Date('2027-01-02T12:00:00.000Z');
const good = { category: 'music', externalId: 'deezer:344137457', status: 'COMPLETED' };
const message = (body: unknown) => {
  const r = parseAddBody(body, now);
  return r.ok ? null : r.message;
};

describe('parseAddBody', () => {
  it('accepts the documented body; finishedAt defaults to now', () => {
    expect(parseAddBody(good, now)).toEqual({ ok: true, value: { ...good, finishedAt: now } });
    const r = parseAddBody({ ...good, finishedAt: '2027-01-02T10:00:00.000Z', extra: 1 }, now);
    expect(r).toEqual({ ok: true, value: { ...good, finishedAt: new Date('2027-01-02T10:00:00.000Z') } });
    expect(parseAddBody({ ...good, finishedAt: '2027-01-02T11:00:00+01:00' }, now)).toMatchObject({ ok: true });
  });

  it('refuses anything that is not a JSON object', () => {
    for (const body of [null, 'x', 3, [], [good]]) expect(message(body)).toMatch(/JSON object/);
  });

  it('only takes music and COMPLETED', () => {
    expect(message({ ...good, category: 'movies' })).toMatch(/Only category "music"/);
    expect(message({ ...good, category: undefined })).toMatch(/Only category "music"/);
    expect(message({ ...good, status: 'PLANNED' })).toMatch(/Only status "COMPLETED"/);
    expect(message({ ...good, status: 'completed' })).toMatch(/Only status "COMPLETED"/);
  });

  it('takes only deezer:<digits> as externalId', () => {
    const bad = [
      undefined,
      null,
      344137457,
      '',
      '344137457',
      'deezer:',
      'deezer:12a',
      'deezer:12/../3',
      'deezer:12?x=1',
      ' deezer:12',
      'deezer:12\n',
      'DEEZER:12',
      'manual:abc',
      'deezer:' + '1'.repeat(21),
      'deezer:' + '1'.repeat(300),
      ['deezer:12'],
      { toString: () => 'deezer:12' },
    ];
    for (const externalId of bad) expect(message({ ...good, externalId }), String(externalId)).toMatch(/externalId must look like/);
  });

  it('takes finishedAt only as a full ISO moment inside the window', () => {
    const shape = [null, 1798884000000, '', '2027-01-02', '2027-01-02T10:00:00', '2027-01-02 10:00:00Z', 'yesterday', '2027-01-02T10:00:00.000Z ', {}];
    for (const finishedAt of shape) expect(message({ ...good, finishedAt }), String(finishedAt)).toMatch(/ISO 8601/);
    expect(message({ ...good, finishedAt: '2027-13-45T10:00:00Z' })).toMatch(/not a real date/);
    // 2 days back and 1 day ahead are the edges (inclusive).
    expect(message({ ...good, finishedAt: '2026-12-31T12:00:00.000Z' })).toBeNull();
    expect(message({ ...good, finishedAt: '2026-12-31T11:59:59.999Z' })).toMatch(/2 days in the past or 1 day in the future/);
    expect(message({ ...good, finishedAt: '2027-01-03T12:00:00.000Z' })).toBeNull();
    expect(message({ ...good, finishedAt: '2027-01-03T12:00:00.001Z' })).toMatch(/2 days in the past or 1 day in the future/);
    expect(message({ ...good, finishedAt: '1999-01-01T00:00:00Z' })).toMatch(/2 days in the past/);
  });
});

describe('parseSearchQuery', () => {
  const parse = (qs: string) => parseSearchQuery(new URLSearchParams(qs));

  it('needs category=music and a q of 1 to 200 characters', () => {
    expect(parse('category=music&q=%20blonde%20')).toEqual({ ok: true, value: { category: 'music', q: 'blonde' } });
    expect(parse('q=blonde')).toMatchObject({ ok: false, message: expect.stringMatching(/Only category=music/) });
    expect(parse('category=movies&q=alien')).toMatchObject({ ok: false, message: expect.stringMatching(/Only category=music/) });
    expect(parse('category=music')).toMatchObject({ ok: false, message: expect.stringMatching(/q is required/) });
    expect(parse('category=music&q=%20%20')).toMatchObject({ ok: false, message: expect.stringMatching(/q is required/) });
    expect(parse(`category=music&q=${'a'.repeat(201)}`)).toMatchObject({ ok: false, message: expect.stringMatching(/at most 200/) });
    expect(parse(`category=music&q=${'a'.repeat(200)}`)).toMatchObject({ ok: true });
  });
});

describe('apiSearchItems', () => {
  const hit = (n: number, over: Record<string, unknown> = {}) => ({
    externalId: `deezer:${n}`,
    title: `Album ${n}`,
    imageUrl: `https://img/${n}.jpg`,
    subtitle: 'Frank Ocean',
    year: 2016,
    description: null,
    fields: { externalId: `deezer:${n}`, title: `Album ${n}`, artist: 'Frank Ocean', trackCount: 17, secret: 'no' },
    ...over,
  });

  it('shows five fields per album and nothing else', () => {
    expect(apiSearchItems([hit(1)])).toEqual([
      { externalId: 'deezer:1', title: 'Album 1', artist: 'Frank Ocean', year: 2016, imageUrl: 'https://img/1.jpg' },
    ]);
  });

  it('nulls what is missing, falls back to the subtitle for the artist', () => {
    expect(apiSearchItems([hit(2, { imageUrl: null, year: null, subtitle: null, fields: {} })])).toEqual([
      { externalId: 'deezer:2', title: 'Album 2', artist: null, year: null, imageUrl: null },
    ]);
    expect(apiSearchItems([hit(3, { fields: {} })])[0].artist).toBe('Frank Ocean');
  });

  it('returns at most 10, in order, and only ids POST /library accepts', () => {
    const many = [hit(0, { externalId: 'artist::album' }), ...Array.from({ length: 15 }, (_, i) => hit(i + 1))];
    const out = apiSearchItems(many);
    expect(out).toHaveLength(10);
    expect(out.map((i) => i.externalId)).toEqual(Array.from({ length: 10 }, (_, i) => `deezer:${i + 1}`));
  });
});
