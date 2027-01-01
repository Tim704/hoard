# Hoard public API

A small JSON API over your own library: titles, tier lists, Up next and stats. It is
meant for scripts, dashboards and home automation. It is read-only, with one exception:
a token you explicitly allow can add a music album as completed
(`POST /api/v1/library`). Everything it returns or changes belongs to the token's owner;
no other user's data is reachable through it.

Base URL: your Hoard address, for example `https://hoard.timhufnagel.org`. All paths
below start with `/api/v1`.

## Authentication

1. In Hoard, open **Settings → Data → API tokens**, give the token a name (up to 40 characters)
   and choose **Create token**. Leave **May add titles** unticked for a read-only token;
   tick it only for a token that should be able to add titles (see
   [`POST /api/v1/library`](#post-apiv1library)). This can't be changed later: create a
   new token instead.
2. Copy the token straight away. It looks like `hoard_` followed by 43 letters, digits,
   `-` and `_`, and it is shown **only once**: Hoard keeps just its SHA-256 hash.
3. Send it on every request:

   ```
   Authorization: Bearer hoard_…
   ```

Cookies are ignored: being signed in to Hoard in a browser does not authorise API calls.
You can have up to 10 tokens, and create at most 5 a minute (30 a day). **Revoke** deletes a token, and requests that use it get
`401` from then on. The Settings list shows when each token was created and last used
(updated at most once a minute), and whether it is read-only or may add titles.

Treat a token like a password. It can read everything in your library, notes and diary
included; one that may add titles can also put albums into your library and mark albums
you already have as completed. It can never delete anything or change another title's
score, notes or tags.

## Rate limit

60 requests a minute per token, counted over a sliding minute. Every authorised response
carries:

- `X-RateLimit-Limit: 60`
- `X-RateLimit-Remaining: <requests left in the current minute>`

Over the limit you get `429 Too Many Requests` with a `Retry-After` header (seconds).

Failed sign-ins are limited too: after 30 requests in a minute from one address that
answer `401` (no token, a malformed one, or an unknown or revoked one), that address gets
`429` with `Retry-After` until the minute has passed, before any token is checked.

Both counters live in the server's memory and start over when Hoard restarts.

## Errors

Errors are JSON with a stable `code` and a readable `message`:

```json
{ "error": { "code": "unauthorized", "message": "This token is unknown or has been revoked." } }
```

| Status | `code`         | When                                                                                                                                                                                                |
|--------|----------------|-----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| 400    | `bad_request`  | `GET /library`: an unknown `category` or `status`, a `limit` that isn't a whole number of at least 1, or a cursor Hoard didn't issue. `/search` and `POST /library`: a missing or unsupported value (the message says which). |
| 401    | `unauthorized` | No `Authorization: Bearer` header, a malformed token, or an unknown or revoked one. The response has `WWW-Authenticate: Bearer realm="hoard"` (with `error="invalid_token"` when a token was sent). |
| 403    | `forbidden`    | `POST /library` with a read-only token (one created without **May add titles**).                                                                                                                    |
| 404    | `not_found`    | The title isn't in your library (`/activity`), the category doesn't exist (`/tiers`, `/queue`), or the music provider has no album with that `externalId` (`POST /library`).                        |
| 429    | `rate_limited` | More than 60 requests in a minute on the token, or too many failed sign-ins from your address. See `Retry-After`.                                                                                   |
| 500    | `internal`     | Something broke on the server. Try again later.                                                                                                                                                     |
| 502    | `upstream_error` | `/search` and `POST /library`: the music provider (Deezer) could not be reached. Nothing was added. Try again later.                                                                              |

Responses are never cached (`Cache-Control: no-store`).

## Values used everywhere

- **`category`**: `books`, `movies`, `tv`, `anime`, `manga`, `games`, `music`.
- **`status`**: `PLANNED`, `CONSUMING` (reading, watching, playing, listening),
  `COMPLETED`, `ON_HOLD`, `RETIRED` (set aside for good), `DROPPED`.
- **`score`**: 0.0–10.0, or `null` when unscored (whatever score format you display in
  Hoard, the API always uses 0–10).
- **`tier`**: `S`, `A`, `B`, `C`, `D`, `F` or `null`.
- **Hidden sections:** `/library`, `/activity`, `/tiers` and `/queue` include sections
  hidden in Settings (hiding is only a display choice); `/stats` leaves them out, like the
  Stats page.
- Times are ISO 8601 in UTC (`2026-10-28T09:30:00.000Z`); diary days are calendar days
  (`2026-10-28`) in your time zone.

### A title (`Activity`)

```json
{
  "id": "cmvreeqfo0003c47jbrokho4n",
  "category": "books",
  "status": "COMPLETED",
  "score": 9.2,
  "tier": "S",
  "favourite": true,
  "progress": null,
  "tags": ["Classic", "Sci-fi"],
  "notes": "Better than [[Dune Messiah]].",
  "franchise": "Dune",
  "startedAt": null,
  "finishedAt": "2026-10-28T00:50:51.345Z",
  "createdAt": "2026-10-28T00:50:51.348Z",
  "updatedAt": "2026-10-28T16:22:20.974Z",
  "media": {
    "externalId": "/works/OL893415W",
    "title": "Dune",
    "titleEnglish": null,
    "titleRomaji": null,
    "titleNative": null,
    "year": 1965,
    "releaseDate": "1965-08-01",
    "imageUrl": "https://covers.openlibrary.org/b/id/123-L.jpg",
    "genres": ["Science Fiction"]
  }
}
```

`progress` counts pages, chapters, episodes or tracks done (`null` when not tracked).
`media.externalId` is the provider's id: TMDB for movies and TV, MyAnimeList (or
`al-<AniList id>`) for anime and manga, an OpenLibrary key for books, IGDB for games,
`deezer:<id>` for music (a MusicBrainz id or `artist::album` on older rows), and
`manual:…` for titles you entered by hand. The title variants (`titleEnglish`, `titleRomaji`, `titleNative`) are only filled
for anime and manga.

## Endpoints

### `GET /api/v1/library`

Your titles, oldest added first, one page at a time.

| Query      | Meaning |
|------------|---------|
| `category` | Only this section (optional). |
| `status`   | Only this status (optional, any case). |
| `limit`    | Titles per page (default 50). Values over 100 are treated as 100. |
| `cursor`   | The `nextCursor` of the previous page. |

```json
{ "items": [Activity, …], "nextCursor": "eyJ0IjoiMjAyNi0xMC0yOFQw…" }
```

`nextCursor` is `null` on the last page. Cursors are opaque; pass them back unchanged.
Paging is stable while titles are added, because new titles always sort last.

```sh
curl -s -H "Authorization: Bearer $HOARD_TOKEN" \
  "https://hoard.timhufnagel.org/api/v1/library?category=movies&status=completed&limit=100"
```

Fetching everything:

```sh
cursor=""
while :; do
  page=$(curl -s -H "Authorization: Bearer $HOARD_TOKEN" \
    "https://hoard.timhufnagel.org/api/v1/library?limit=100${cursor:+&cursor=$cursor}")
  echo "$page" | jq -r '.items[] | "\(.category)\t\(.media.title)\t\(.score // "-")"'
  cursor=$(echo "$page" | jq -r '.nextCursor // empty')
  [ -z "$cursor" ] && break
done
```

### `GET /api/v1/search`

Find albums to add with `POST /api/v1/library`. Any token may search.

| Query      | Meaning |
|------------|---------|
| `category` | Required. Only `music` for now; anything else is a `400`. |
| `q`        | Required. The text to search for (album, artist or both), 1–200 characters. |

```json
{
  "items": [
    { "externalId": "deezer:344137457", "title": "Blonde", "artist": "Frank Ocean", "year": 2016, "imageUrl": "https://cdn-images.dzcdn.net/images/cover/…/1000x1000-000000-80-0-0.jpg" }
  ]
}
```

At most 10 albums, best match first; `items` is empty when nothing matches. `artist`,
`year` and `imageUrl` can be `null`. If the provider (Deezer) can't be reached the answer
is `502` with code `upstream_error`.

```sh
curl -s -H "Authorization: Bearer $HOARD_TOKEN" \
  "https://hoard.timhufnagel.org/api/v1/search?category=music&q=frank%20ocean%20blonde"
```

### `POST /api/v1/library`

Add an album to your library as completed. This is the API's only write, and it needs a
token created with **May add titles**: any other token gets `403` with code `forbidden`,
whatever the body.

Send JSON (at most 4 KB):

```json
{ "category": "music", "externalId": "deezer:344137457", "status": "COMPLETED", "finishedAt": "2027-01-02T10:00:00.000Z" }
```

| Field        | Meaning |
|--------------|---------|
| `category`   | Required. Only `"music"` for now. |
| `externalId` | Required. `deezer:` followed by digits, exactly as `/search` returns it. |
| `status`     | Required. Only `"COMPLETED"` for now. |
| `finishedAt` | Optional, default now. An ISO 8601 date and time with a zone (`2027-01-02T10:00:00.000Z`, `2027-01-02T11:00:00+01:00`), no more than 2 days in the past or 1 day in the future. |

Unknown fields are ignored. Anything else wrong with the body is a `400` with code
`bad_request`, checked before Hoard asks the provider anything.

The answer is the title as an `Activity` (the object itself, exactly as in
`GET /api/v1/library` items):

- **`201 Created`**: the album was not in your library. Hoard fetched it from the provider
  (title, artist, cover, year, genres, track count), exactly as adding it in the app does,
  and added it as completed with `finishedAt`. As in the app, a title added as done gets
  no diary entry.
- **`200 OK`**: the album was already in your library; nothing is duplicated. If it was
  not completed it is now, with `finishedAt` (and, as when you finish a title in the app,
  a diary entry, dated to `finishedAt`'s day in your time zone). If it was already
  completed it is returned unchanged, with the `finishedAt` it already had, so repeating a
  request is safe.

`404` (`not_found`) means the provider has no such album; `502` (`upstream_error`) means
it could not be reached. In both cases nothing was added.

```sh
curl -s -X POST -H "Authorization: Bearer $HOARD_TOKEN" -H "Content-Type: application/json" \
  -d '{"category":"music","externalId":"deezer:344137457","status":"COMPLETED"}' \
  https://hoard.timhufnagel.org/api/v1/library
```

### `GET /api/v1/activity/:id`

One title with its diary (one entry per finished run, newest first) and its play
sessions (newest first; always empty except for games).

```json
{
  "activity": {
    …Activity,
    "diary": [{ "date": "2026-10-28", "score": 8.5, "again": false, "review": "Still great." }],
    "playSessions": [{ "date": "2026-10-20", "minutes": 90, "note": "Chapter 3" }]
  }
}
```

`again` is true for a rewatch, reread or replay. A title that isn't yours answers `404`.

```sh
curl -s -H "Authorization: Bearer $HOARD_TOKEN" \
  https://hoard.timhufnagel.org/api/v1/activity/cmvreeqfo0003c47jbrokho4n
```

### `GET /api/v1/tiers/:category`

The section's tier list: each tier in order with 1-based places, then the titles not
placed yet (`unranked`: finished, retired or dropped titles without a tier). A placed
title that is being rewatched is left out until it is finished again, as on the Tiers
page. In this and the queue's items, `title` is the main stored title, not the title
language picked in Settings.

```json
{
  "category": "movies",
  "tiers": {
    "S": [{ "id": "…", "position": 1, "title": "Alien", "year": 1979, "score": 8.8, "status": "COMPLETED", "imageUrl": null }],
    "A": [], "B": [], "C": [], "D": [], "F": []
  },
  "unranked": [{ "id": "…", "position": 1, "title": "Heat", "year": 1995, "score": 8.1, "status": "COMPLETED", "imageUrl": null }]
}
```

```sh
curl -s -H "Authorization: Bearer $HOARD_TOKEN" https://hoard.timhufnagel.org/api/v1/tiers/movies
```

### `GET /api/v1/queue/:category`

The section's Up next: planned titles in your order.

```json
{ "category": "books", "items": [{ "id": "…", "position": 1, "title": "Foundation", "year": 1951, "score": null, "status": "PLANNED", "imageUrl": null }] }
```

```sh
curl -s -H "Authorization: Bearer $HOARD_TOKEN" https://hoard.timhufnagel.org/api/v1/queue/books
```

### `GET /api/v1/stats`

The numbers behind the Stats page's Overview, for the sections you haven't hidden.

```json
{
  "today": "2026-10-28",
  "sections": [{ "slug": "movies", "total": 6, "ongoing": 0, "planned": 2, "completed": 3, "onHold": 0, "retired": 0, "dropped": 1, "avgRating": 7.8, "metricValue": 6, "metricUnit": "hours", "metricVerb": "watched" }],
  "statusMix": [{ "slug": "movies", "total": 6, "counts": { "PLANNED": 2, "CONSUMING": 0, "COMPLETED": 3, "ON_HOLD": 0, "RETIRED": 0, "DROPPED": 1 } }],
  "dropRates": [{ "slug": "movies", "dropped": 1, "ended": 4, "rate": 0.25 }],
  "streaks": { "current": 1, "longest": 4, "longestEnd": "2026-10-28", "activeDays": 12 },
  "year": 2026,
  "finishedPerMonth": { "sections": ["books", "movies"], "months": [{ "month": 1, "counts": { "books": 2 }, "total": 2 }] },
  "topGenres": [{ "genre": "Science Fiction", "count": 5, "avgScore": 8.4 }],
  "scoreByYear": [{ "year": 2026, "avgScore": 8.6, "count": 8 }]
}
```

`finishedPerMonth` covers the current year (12 months). `dropRates.rate` is dropped
÷ ended (finished, retired or dropped), `null` when nothing has ended.

```sh
curl -s -H "Authorization: Bearer $HOARD_TOKEN" https://hoard.timhufnagel.org/api/v1/stats | jq .streaks
```

## Linking into the app

The API answers with each title's `id` and `category`. To send someone (or a script's
output) to a title or a Settings tab in the web app, these page URLs are stable:

| URL | Opens |
|---|---|
| `/<category>/title/<id>` | The title's full page. `id` is the activity id; a wrong `category` redirects to the right one, an unknown id is a 404. |
| `/<category>?open=<id>` | The universal link (notifications and the iCal feed use it). In the **Popup** title view the section page opens with the title's popup; in the **Full page** view it redirects to `/<category>/title/<id>` in whichever section the title is. A title that isn't yours simply doesn't open. |
| `/settings?tab=<tab>` | A Settings tab: `themes`, `general`, `accounts`, `notifications`, `sharing`, `data` or `system` (owner only). A bare `/settings`, or an unknown tab, opens `general`. |
| `/settings#<anchor>` | Old links to the single Settings page: the anchor is mapped to the tab that now holds that card (`#accounts`, `#api-tokens` → Data, `#calendar` → Sharing & privacy, …; a tab id works too) by a shim in the page. |

`category` is one of `books`, `movies`, `tv`, `anime`, `manga`, `games` or `music`.

## Stability

The `v1` shapes only grow: new fields may appear, existing ones keep their names and
meaning. Read-only by design, apart from `POST /api/v1/library`, which only tokens
created with **May add titles** can use; tokens created before that option existed are
read-only.
