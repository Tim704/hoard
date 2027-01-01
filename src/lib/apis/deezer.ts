// ───────────────────────────────────────────────────────────────────────────
//  Deezer provider — music albums: search, details (genres + track count) and
//  an artist's albums. No key needed. Server-only; every call goes through
//  providerFetch (no-store, 8 s timeout).
//
//  Replaces Last.fm for these lookups: since December 2026 Last.fm answers
//  every read method with error 33 ("Pro Required") for keys without a paid
//  subscription. Last.fm stays only for the optional account features
//  (src/lib/apis/music.ts, src/lib/jobs/lastfm.ts).
//
//  Albums found here get the externalId "deezer:<id>". Older rows (a
//  MusicBrainz id or "artist::album" from Last.fm) are looked up by artist +
//  album name instead.
// ───────────────────────────────────────────────────────────────────────────

import { genresFromTags } from '@/lib/genres';
import type { NormalizedResult } from '@/lib/types';

import { providerFetch } from './http';

const DEEZER_BASE = 'https://api.deezer.com';
const ID_PREFIX = 'deezer:';

/** Deezer reports failures as HTTP 200 with this body. 800 = "no data". */
interface DeezerError {
  error?: { type?: string; message?: string; code?: number } | null;
}
const DEEZER_NO_DATA = 800;

export interface DeezerAlbumJson extends DeezerError {
  id?: number | string | null;
  title?: string | null;
  cover_xl?: string | null;
  cover_big?: string | null;
  cover_medium?: string | null;
  nb_tracks?: number | null;
  release_date?: string | null;
  record_type?: string | null;
  artist?: { id?: number | null; name?: string | null } | null;
  genres?: { data?: Array<{ name?: string | null }> | null } | null;
}

export interface DeezerListJson<T> extends DeezerError {
  data?: T[] | null;
}

/** "2016-08-20" → 2016; null for a missing or zero date. */
function yearOf(date: string | null | undefined): number | null {
  const y = Number(date?.slice(0, 4));
  return Number.isInteger(y) && y > 0 ? y : null;
}

/** One Deezer album as an add-ready result; null without an id or a title. */
export function mapDeezerAlbum(a: DeezerAlbumJson, fallbackArtist: string | null = null): NormalizedResult | null {
  const title = a.title?.trim();
  if (a.id === null || a.id === undefined || a.id === '' || !title) return null;
  const externalId = `${ID_PREFIX}${a.id}`;
  const imageUrl = a.cover_xl || a.cover_big || a.cover_medium || null;
  const artist = a.artist?.name?.trim() || fallbackArtist;
  const year = yearOf(a.release_date);
  const trackCount = typeof a.nb_tracks === 'number' && a.nb_tracks > 0 ? a.nb_tracks : null;
  return {
    externalId,
    title,
    imageUrl,
    subtitle: artist,
    year,
    description: null,
    // EXACTLY the MusicAlbum table columns (+ externalId + title).
    fields: { externalId, title, imageUrl, description: null, year, artist, trackCount },
  };
}

/** A list answer → results, in order, without duplicates or unusable rows. */
export function mapDeezerAlbums(json: DeezerListJson<DeezerAlbumJson>, fallbackArtist: string | null = null): NormalizedResult[] {
  const out: NormalizedResult[] = [];
  const seen = new Set<string>();
  for (const a of json.data ?? []) {
    const r = a ? mapDeezerAlbum(a, fallbackArtist) : null;
    if (!r || seen.has(r.externalId)) continue;
    seen.add(r.externalId);
    out.push(r);
  }
  return out;
}

export interface AlbumDetails {
  genres: string[];
  trackCount: number | null;
}

/** /album/<id> JSON → genres (top 3) and the track count. Null when Deezer has no such album. */
export function mapDeezerDetails(json: DeezerAlbumJson): AlbumDetails | null {
  if (json.error?.code === DEEZER_NO_DATA) return null;
  if (json.error) throw new Error(`Deezer album lookup failed (${json.error.message ?? json.error.code ?? 'unknown'})`);
  if (json.id === null || json.id === undefined) return null;
  return {
    genres: genresFromTags(json.genres?.data ?? []),
    trackCount: typeof json.nb_tracks === 'number' && json.nb_tracks > 0 ? json.nb_tracks : null,
  };
}

/** GET a Deezer path as JSON; throws on an HTTP failure or an API error other than "no data". */
async function deezerGet<T extends DeezerError>(path: string, what: string): Promise<T> {
  const res = await providerFetch(`${DEEZER_BASE}${path}`);
  if (!res.ok) throw new Error(`Deezer ${what} failed (${res.status})`);
  const json = (await res.json()) as T;
  if (json.error && json.error.code !== DEEZER_NO_DATA) {
    throw new Error(`Deezer ${what} failed (${json.error.message ?? json.error.code ?? 'unknown'})`);
  }
  return json;
}

/** Quote a value for Deezer's advanced search (artist:"…" album:"…"). */
const quoted = (s: string) => `"${s.replace(/"/g, ' ').trim()}"`;

export async function searchAlbums(query: string): Promise<NormalizedResult[]> {
  const q = query.trim();
  if (!q) return [];
  const json = await deezerGet<DeezerListJson<DeezerAlbumJson>>(
    `/search/album?q=${encodeURIComponent(q)}&limit=20`,
    'album search',
  );
  return mapDeezerAlbums(json);
}

/** The externalId of an album found on Deezer: "deezer:<digits>". */
export const DEEZER_ID_SHAPE = /^deezer:\d{1,20}$/;

/**
 * One album by its "deezer:<id>" externalId, as an add-ready result (the same
 * shape a search hit has). Null for another kind of id or when Deezer has no
 * such album; throws on failures.
 */
export async function fetchAlbum(externalId: string): Promise<NormalizedResult | null> {
  if (typeof externalId !== 'string' || !DEEZER_ID_SHAPE.test(externalId)) return null;
  const json = await deezerGet<DeezerAlbumJson>(`/album/${externalId.slice(ID_PREFIX.length)}`, 'album lookup');
  if (json.error) return null;
  return mapDeezerAlbum(json);
}

/**
 * An album's genres and track count: by its Deezer id when the row has one,
 * else by artist + album name (rows that came from Last.fm). Null when Deezer
 * doesn't know it.
 */
export async function fetchAlbumDetails(
  externalId: string | null,
  artist: string | null,
  album: string,
): Promise<AlbumDetails | null> {
  let id = externalId?.startsWith(ID_PREFIX) ? externalId.slice(ID_PREFIX.length) : null;
  if (id !== null && !/^\d+$/.test(id)) id = null;
  if (id === null) {
    if (!artist || !album) return null;
    const found = await deezerGet<DeezerListJson<DeezerAlbumJson>>(
      `/search/album?q=${encodeURIComponent(`artist:${quoted(artist)} album:${quoted(album)}`)}&limit=1`,
      'album search',
    );
    const hit = found.data?.[0]?.id;
    if (hit === null || hit === undefined) return null;
    id = String(hit);
  }
  return mapDeezerDetails(await deezerGet<DeezerAlbumJson>(`/album/${id}`, 'album lookup'));
}

/** An artist's albums on Deezer (up to 30). Empty when the artist is unknown; throws on failures. */
export async function fetchArtistAlbums(artist: string): Promise<NormalizedResult[]> {
  const a = artist.trim();
  if (!a) return [];
  const found = await deezerGet<DeezerListJson<{ id?: number | null; name?: string | null }>>(
    `/search/artist?q=${encodeURIComponent(a)}&limit=1`,
    'artist search',
  );
  const hit = found.data?.[0];
  if (!hit || hit.id === null || hit.id === undefined) return [];
  const albums = await deezerGet<DeezerListJson<DeezerAlbumJson>>(`/artist/${hit.id}/albums?limit=30`, 'artist albums');
  return mapDeezerAlbums(albums, hit.name?.trim() || a);
}
