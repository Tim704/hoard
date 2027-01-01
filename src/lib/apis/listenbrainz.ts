// ───────────────────────────────────────────────────────────────────────────
//  ListenBrainz — a user's album play counts, for "Mark as Listened?" (spec
//  8.3). The free alternative to a Last.fm account: no key, public profiles
//  only. Server-only; every call goes through providerFetch (8 s timeout).
//
//  Unlike Last.fm there is no per-album lookup: one call returns the user's
//  top 1000 albums with their listen counts, and the job matches its own
//  albums against that by artist + title.
// ───────────────────────────────────────────────────────────────────────────

import { providerFetch } from './http';

const LB_BASE = 'https://api.listenbrainz.org/1';
/** ListenBrainz asks every client to name itself. */
const LB_HEADERS = { 'user-agent': 'hoard-selfhosted/1.0 ( https://github.com/Tim704/hoard )', accept: 'application/json' };
/** The most rows one stats call returns. */
const LB_PAGE = 1000;

/** MusicBrainz user names: anything printable, so only the length and path-breaking characters are checked. */
export function validListenBrainzUser(name: string): boolean {
  return name.length >= 1 && name.length <= 64 && !/[\/\\?#\u0000-\u001f]/.test(name);
}

/**
 * Fold a name for matching: lower case, no accents, no bracketed suffix
 * ("(Deluxe Edition)", "[Remastered]"), letters and digits only.
 */
function fold(s: string): string {
  const base = s
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ');
  const bare = base.replace(/\s*[([][^)\]]*[)\]]\s*/g, ' ');
  const key = (bare.trim() ? bare : base).replace(/[^\p{L}\p{N}]+/gu, '');
  return key;
}

/** The key one album's plays are stored and looked up under. */
export function albumKey(artist: string, title: string): string {
  return `${fold(artist)}|${fold(title)}`;
}

export interface ListenBrainzStatsJson {
  payload?: {
    releases?: Array<{ artist_name?: string | null; release_name?: string | null; listen_count?: number | null }> | null;
    release_groups?: Array<{ artist_name?: string | null; release_group_name?: string | null; listen_count?: number | null }> | null;
  } | null;
}

/**
 * Stats rows → plays per album key. Editions of one album fold to the same
 * key and are added up within a list.
 */
export function mapAlbumPlays(json: ListenBrainzStatsJson): Map<string, number> {
  const out = new Map<string, number>();
  const add = (artist: unknown, title: unknown, count: unknown) => {
    if (typeof artist !== 'string' || typeof title !== 'string') return;
    if (typeof count !== 'number' || !Number.isFinite(count) || count <= 0) return;
    const key = albumKey(artist, title);
    if (key.startsWith('|') || key.endsWith('|')) return;
    out.set(key, (out.get(key) ?? 0) + Math.floor(count));
  };
  for (const r of json.payload?.releases ?? []) add(r?.artist_name, r?.release_name, r?.listen_count);
  for (const r of json.payload?.release_groups ?? []) add(r?.artist_name, r?.release_group_name, r?.listen_count);
  return out;
}

/** The larger count per key: the two lists count the same listens two ways. */
export function mergePlays(a: Map<string, number>, b: Map<string, number>): Map<string, number> {
  const out = new Map(a);
  for (const [k, v] of b) out.set(k, Math.max(out.get(k) ?? 0, v));
  return out;
}

const userPath = (username: string) => encodeURIComponent(username);

/** Whether ListenBrainz has a user of this name. Throws on failures. */
export async function listenBrainzUserExists(username: string): Promise<boolean> {
  const res = await providerFetch(`${LB_BASE}/user/${userPath(username)}/listen-count`, { headers: LB_HEADERS });
  if (res.status === 404) return false;
  if (!res.ok) throw new Error(`ListenBrainz user lookup failed (${res.status})`);
  return true;
}

/** One stats list. 204 = not calculated yet (a new account): empty. */
async function fetchStats(username: string, kind: 'releases' | 'release-groups'): Promise<Map<string, number>> {
  const res = await providerFetch(
    `${LB_BASE}/stats/user/${userPath(username)}/${kind}?range=all_time&count=${LB_PAGE}`,
    { headers: LB_HEADERS },
  );
  if (res.status === 204) return new Map();
  if (res.status === 404) throw new Error(`ListenBrainz has no user called "${username}".`);
  if (!res.ok) throw new Error(`ListenBrainz stats failed (${res.status})`);
  return mapAlbumPlays((await res.json()) as ListenBrainzStatsJson);
}

/**
 * The user's plays per album (their top 1000 albums, all time), keyed by
 * `albumKey`. Empty while ListenBrainz hasn't calculated their stats yet.
 */
export async function fetchAlbumPlays(username: string): Promise<Map<string, number>> {
  const groups = await fetchStats(username, 'release-groups');
  const releases = await fetchStats(username, 'releases');
  return mergePlays(groups, releases);
}
