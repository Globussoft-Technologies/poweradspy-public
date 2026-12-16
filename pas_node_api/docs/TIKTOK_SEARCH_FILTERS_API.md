# TikTok — Search & Filters API

> How TikTok ad search works in `pas_node_api`: endpoints, every filter the request body accepts, how each one becomes an Elasticsearch clause, sorting, pagination, and the quirks that differ from the other networks.
>
> TikTok is **ES-only for search** (index `tiktok_ads`, ES 8.x). MySQL is used only for favourites/hidden ads, the LCS timeline and country-label lookup.

---

## Table of contents
1. [Where the code lives](#1-where-the-code-lives)
2. [Endpoints](#2-endpoints)
3. [Search request — full parameter reference](#3-search-request--full-parameter-reference)
4. [Filter → Elasticsearch mapping](#4-filter--elasticsearch-mapping)
5. [Sorting](#5-sorting)
6. [Pagination](#6-pagination)
7. [Always-on gates](#7-always-on-gates)
8. [Response shape](#8-response-shape)
9. [Favourite / hidden modes](#9-favourite--hidden-modes)
10. [TikTok inside the common multi-network search](#10-tiktok-inside-the-common-multi-network-search)
11. [Other TikTok endpoints](#11-other-tiktok-endpoints)
12. [Filters TikTok does NOT support](#12-filters-tiktok-does-not-support)
13. [Known gaps & gotchas](#13-known-gaps--gotchas)
14. [Example payloads](#14-example-payloads)

---

## 1. Where the code lives

| Concern | File |
|---|---|
| Routes | `src/services/tiktok/routes/tiktokRoutes.js` |
| Search controller | `src/services/tiktok/controllers/adSearchController.js` |
| ES query builder | `src/services/tiktok/builders/TiktokSearchQueryBuilder.js` |
| Param parsing, sort, pagination, response cleaning | `src/services/tiktok/helpers/paramParser.js` |
| Country label → ISO map | `src/services/tiktok/helpers/countries.js` |
| Language ISO → ES name map | `src/services/tiktok/helpers/languages.js` |
| Industry → category tree | `src/services/tiktok/helpers/industries.js` |
| Insights (LCS, analytics, industries, advertiser) | `src/services/tiktok/controllers/adInsightsController.js` |
| Common-search applicability rules | `src/services/common/helpers/filterApplicability.js` |
| AI-Meta filters (shared) | `src/services/common/helpers/aiMetaSearchFilter.js` |
| SDUI filter definitions | `src/services/sdui/seed/sduiConfig.json` (seed) / MongoDB (live) |

ES index: `process.env.TT_ELASTIC_INDEX` → falls back to `tiktok_ads`. The client's configured `db.elastic.indexName` wins when present.

---

## 2. Endpoints

All paths are prefixed with `/api/v1/tiktok`. All require `authMiddleware` **except** `video-proxy`.

| Method | Path | Purpose |
|---|---|---|
| `POST` | `/ads/search` | **Main search** (dashboard `searchFilter`) |
| `GET`  | `/ads/count` | Total docs in the index (`match_all`) |
| `GET`  | `/ads/getIndustries` | Industry terms agg → category/sub-category tree |
| `POST` | `/ads/getLCS` | Likes/comments/shares timeline for one ad (MySQL) |
| `POST` | `/ads/analytics` | Single ad doc from ES |
| `POST` | `/ads/getAdvertiserInsightsByDateRange` | Advertiser country / LCS data for a date range |
| `POST` | `/ads/hide_ads` | Hide ad / hide advertiser / favourite |
| `POST` | `/ads/getHiddenPostOwners` | List the user's hidden + favourite rows |
| `POST` | `/ads/un-hide` | Undo hide / favourite |
| `POST` | `/ads/refresh-video` | Re-fetch an expired TikTok CDN video URL |
| `GET`  | `/ads/video-proxy?url=` | Stream a TikTok CDN video (no auth; host allow-list) |

Most users reach TikTok through **`POST /api/common/ads/search`** with `network` including `tiktok` — see [§10](#10-tiktok-inside-the-common-multi-network-search).

---

## 3. Search request — full parameter reference

`POST /api/v1/tiktok/ads/search` — body and query string are merged (`{ ...req.body, ...req.query }`). Every string is trimmed; the literal `"NA"`, `null` and `undefined` are treated as "not set".

### 3.1 Required

| Param | Type | Notes |
|---|---|---|
| `user_id` | string/number | Missing → `400 Missing params: user_id is required` |

### 3.2 Text search

| Param | Type | Behaviour |
|---|---|---|
| `keyword` | string or string[] | **Whole-word** regexp across `ad_title.keyword`, `industry`, `post_owner`, `target_keywords` (any one must match). `"bus"` matches `"the bus."` / `"#bus"` but **not** `"business"`. Multiple values become one alternation per field. |
| `advertiser` | string or string[] | Default: `prefix` on `post_owner` (lower-cased). With `exact_search=1`: exact match on `post_owner`. |
| `exact_search` | `1` / `"1"` / `true` | Switches advertiser to exact match. |
| `domain` | string | Normalised (scheme, `www.`, path, port, user-info stripped; TLD kept) then `wildcard *domain*` on `destination_url.keyword`. Input that normalises to empty → `match_none` (zero results, never match-all). |

### 3.3 Categorical filters

| Param | Accepted values | Notes |
|---|---|---|
| `industry` | string or string[] | TikTok industry names (see `industries.js`). Falls back to `adcategory` if `industry` is empty. |
| `adcategory` | string or string[] | Alias for `industry` (unified payload). |
| `country` | string or string[] | ISO-2 (`"US"`) passes through. Labels (`"United States"`) are resolved via MySQL `tiktok_ad_country_info` (`nicename` / `name`, case-insensitive), then the static `COUNTRY_LABEL_TO_ISO` map. Unresolvable labels are dropped. |
| `lang` | string or string[] | ISO codes (`en`, `zh-cn`) or full names (`english`). Converted to the ES full-name form via `LANG_ISO_TO_ES`. **Only `lang` is read** — `language` is ignored (the UI always sends `language: "en"` as a hint). |
| `budget` | `["Low","Medium","High"]` | Exact `terms` match — **case-sensitive**. The frontend title-cases the values before sending. |
| `gender` | string[] e.g. `["male"]` | Matches `gender.gender_details.<value> = "1"`. |
| `age` | string[] e.g. `["18-24","Above 55"]` | Matches `age.age_details.<value> = "1"`; `"Above 55"` maps to `55+`. |

### 3.4 Numeric range filters

Each accepts **either** `{ "min": n, "max": n }` **or** `[min, max]`. An object with both ends empty is ignored.

| Param | ES field | Default bounds if one end is missing |
|---|---|---|
| `likes` | `likes` | 0 – 10,000,000 |
| `comments` | `comments` | 0 – 1,000,000 |
| `shares` | `shares` | 0 – 1,000,000 |
| `popularity` | `popularity` | 0 – 100 |
| `impression` / `impressions` | `impression` | 0 – 10,000,000 |
| `ctr` | `ctr` | min 0, max 100,000,000 — **values are percentages**; divided by 100 before querying (ES stores a 0–1 ratio) |

### 3.5 Date filters

| Param(s) | ES field | Format |
|---|---|---|
| `seen_btn_sort: [endTs, startTs]` | `last_seen` | Unix **seconds**; index `1` = start, index `0` = end. Converted to `YYYY-MM-DDT00:00:00Z` / `T23:59:59Z`. |
| `adSeen` ≠ `"ALL"` + `adSeenStartDate` + `adSeenEndDate` | `last_seen` | `dd/mm/yyyy`. Used only when `seen_btn_sort` is absent. |
| `postDate` ≠ `"ALL"` + `postStartDate` + `postEndDate` | `first_seen` | `dd/mm/yyyy` |
| `first_seen_btn_sort: [endTs, startTs]` | `first_seen` | Unix seconds, same order as `seen_btn_sort` |

### 3.6 Sort / paging / modes

| Param | See |
|---|---|
| `order_column`, `order_by`, `sortBy`, `*_sort` flags | [§5](#5-sorting) |
| `take` / `limit` / `page_size`, `skip` / `page` | [§6](#6-pagination) |
| `favorite: "true"`, `hidden: "true"` | [§9](#9-favourite--hidden-modes) |

### 3.7 AI-Meta filters

`has_ai_meta`, `ai_ad_type`, `ai_intent`, `ai_hook`, `ai_offering_type`, `ai_offer_type`, `ai_colors`, `ai_category_id`, `ai_subcategory_id` are applied after the builder runs via `applyAiMetaFilters(esParams, 'tiktok', p)` — same shared implementation as every other network.

---

## 4. Filter → Elasticsearch mapping

The builder emits one flat `bool`. Everything except the keyword goes in `filter` context (no scoring, bitset-cached).

| Filter | Clause | Context |
|---|---|---|
| keyword | `bool.should` of 4 `regexp` (`(.*[^a-z0-9])?<kw>([^a-z0-9].*)?`), `minimum_should_match: 1` | **must** (scored) |
| advertiser | `prefix { post_owner }` or exact clause | filter |
| domain | `wildcard { destination_url.keyword: *d* }` | filter |
| industry | `terms { industry }` | filter |
| country | `terms { countries }` | filter |
| language | `terms { language }` | filter |
| budget | `terms { budget }` | filter |
| gender | `bool.should` of `term { gender.gender_details.<g>: "1" }` | filter |
| age | `bool.should` of `term { age.age_details.<a>: "1" }` | filter |
| likes / comments / shares / popularity / impression | `range { gte, lte }` | filter |
| ctr | `range { ctr: { gte: min/100, lte: max/100 } }` | filter |
| ad seen | `range { last_seen }` (`strict_date_optional_time`) | filter |
| post date / first seen | `range { first_seen }` | filter |

No filters and no keyword → `must: [match_all]`.

---

## 5. Sorting

Resolved in `parseSort()` — **first match wins**, in this order:

1. **Legacy flags** (common multi-network controller):

   | Flag (value must equal the key) | ES field |
   |---|---|
   | `popularity_sort` | `popularity` |
   | `newest_sort` | `createdAt` |
   | `last_seen_sort: "LastSeen_sort"` | `updatedAt` |
   | `running_longest_sort` | `days_running` |
   | `likes_sort` / `comments_sort` / `shares_sort` | `likes` / `comments` / `shares` |
   | `impression_sort` | `impression` |
   | `adBudget_sort` | `budget` |

2. **`order_column`** (unified payload). Skipped when it is `post_date` **and** `order_by` is not explicitly `asc`/`desc`.

   | `order_column` | ES field |
   |---|---|
   | `likes`, `comments`, `shares`, `ctr`, `budget`, `popularity` | same name |
   | `impression` / `impressions` | `impression` |
   | `newest` / `post_date` | `createdAt` |
   | `last_seen` | `updatedAt` |
   | `days_running` | `days_running` |
   | `domain_date` | `domain_registered_date` |
   | anything else | passed through as-is |

3. **`sortBy`** (TikTok-native UI): `Newest`, `LastSeen`, `domain_date`, `days_running`, `Impression`, `Popularity`.
4. **Metric fallback**: the first active range among `ctr`, `likes`, `shares`, `comments`, `impression`, `popularity` becomes the sort field.
5. **Default**: `updatedAt desc`.

Direction comes from `getSortOrder(params, 'desc')` (reads `order_by`).

**Sort-implied filters** (added by `build()`):
- sort by `popularity` → `exists: popularity`
- sort by `impression` → `exists: impression`
- sort by `domain_registered_date` → `domain_registered_date > 1970-01-01` (drops placeholder dates)

---

## 6. Pagination

```
size = limit || take || page_size || 20
from = (skip || page || 0) * size
```

`skip` / `page` is a **page index**, not an offset. The frontend sends `take: "9"`.

---

## 7. Always-on gates

Every search also carries:

- **Displayable-media gate** — `video_cover` must exist, and neither `video_cover.keyword` nor `video_url` may contain `pasvideo`, `pasimage` or `bydefault`. This keeps hit counts equal to what the UI can render. Mirrored in 3 places (see comment in the builder) — change all of them together.
- **`collapse: { field: "sql_id" }`** — one hit per ad.
- **`aggs.total_ads: cardinality(sql_id)`** and `track_total_hits: true`.
- `_source` limited to: `sql_id, likes, comments, shares, ctr, popularity, impression, ad_title, video_url, video_cover, post_owner_id, library_url, industry, post_owner, first_seen, last_seen, budget, days_running, language`.
- Optional `profile: true` via `ES_PROFILE`.

---

## 8. Response shape

```json
{
  "code": 200,
  "message": "Success",
  "data": [
    {
      "sql_id": 1234567,
      "ad_title": "…",
      "post_owner": "brand name",
      "post_owner_id": 98765,
      "industry": "Beauty & Personal Care",
      "likes": 1200, "comments": 40, "shares": 15,
      "ctr": 2.35,
      "popularity": 71, "impression": 50000,
      "budget": "Medium",
      "days_running": 12,
      "language": "english",
      "first_seen": "…", "last_seen": "…",
      "video_url": "https://…", "video_cover": "https://cdn…/…",
      "library_url": "https://ads.tiktok.com/business/creativecenter/topads/…"
    }
  ],
  "meta": { "total": 4821 }
}
```

Post-processing in `cleanAdsData()`:
- Drops docs with neither `sql_id` nor `id`.
- JSON-looking strings are parsed into objects/arrays.
- `video_cover` / `image_url` are rewritten to the CDN base (`config.cdn.baseUrl`); `a||b` values are split and the first usable URL kept.
- **`ctr` is converted from ratio to percent** (`0.0235` → `2.35`).

`meta.total` = AI-Meta visible count when AI filters are active, else `total_ads` cardinality, else `hits.total`.

Errors: `400` (no `user_id`), `503` (no ES/SQL), `500` (ES failure, includes `error`). Zero hits returns `200` with `data: []`, `total: 0`.

---

## 9. Favourite / hidden modes

These short-circuit the ES query builder entirely.

| Param | Source | Behaviour |
|---|---|---|
| `favorite: "true"` | `hide_favourite_ads WHERE user_id=? AND type=3` | Paged slice of ad IDs → fetched from ES by `sql_id` |
| `hidden: "true"` | `hide_favourite_ads WHERE user_id=? AND type IN (1,2)` | Same, and each ad gets `hideType`, `ad_type`, `hiddenPostOwnerId` |

`type` values: `1` = hidden advertiser, `2` = hidden ad, `3` = favourite. The values must be the **string** `"true"`. Paging uses `take` / `skip` (default 20). Other filters are ignored in these modes.

---

## 10. TikTok inside the common multi-network search

`POST /api/common/ads/search` fans out to every selected network. Before calling TikTok, `filterApplicability.js` decides whether TikTok should be queried at all for the active filters:

| Filter (body key) | Networks it applies to |
|---|---|
| `ctr` | **TikTok only** |
| `budget` (Low/Medium/High) | **TikTok only** |
| `shares` | Facebook, TikTok |
| `country` | all networks |
| `adBudget` (numeric) | Facebook, Instagram, YouTube — *not TikTok* |
| `domain_date_btn_sort`, `domain_sort` | every network **except TikTok and AdMob** |
| `type = VIDEO` | TikTok is always included (overrides stale SDUI) |
| AI-Meta keys | all except AdMob / ChatGPT — TikTok included |
| Built-with / affiliate / funnel / marketing platform / e-commerce | SDUI excludes TikTok (no data) |

If any active filter excludes TikTok, TikTok is skipped and contributes nothing to `meta.total`.

**SDUI filters shown for TikTok** (seed config): Search input, Search type, Platforms, Date preset, Custom date range, Sort By (TikTok-only options: `impressions`, `popularity_score`, `running_days`), Likes, Shares, Comments, Impressions, Popularity Score, CTR, Language, Country, Budget (`low`/`medium`/`high`), Categories (18 TikTok top-level industries).

---

## 11. Other TikTok endpoints

### `GET /ads/count`
`match_all` count on the index → `{ data: { count } }`. Note: it does **not** apply the displayable-media gate, so it is higher than an unfiltered search `total`.

### `GET /ads/getIndustries`
`terms` agg on `industry` (size 100), mapped to `{ category: [sub-categories] }` via `mapIndustriesToCategories()`.

### `POST /ads/getLCS`
Body `{ ad_id, user_id }` → `SELECT likes, comments, shares, createdAt FROM tiktok_ad_analytics WHERE ad_id=? ORDER BY createdAt`. Missing params → `401`; no rows → `400`.

### `POST /ads/analytics`
Body `{ ad_id, user_id }` → ES `term { sql_id }`, first hit cleaned with `cleanAdsData`.

### `POST /ads/getAdvertiserInsightsByDateRange`
| Param | Required | Notes |
|---|---|---|
| `post_owner_id` | yes | |
| `from_date`, `to_date` | yes | `YYYY-MM-DD`, `from ≤ to` |
| `type` | no | `country` (default) or `lcs` |

Returns `{ from_date, to_date, post_owner_id, data }`. No data → `400 No data found.`

### `POST /api/common/ads/getAdInsights?network=tiktok`
Server-sent stream (SSE) of: `analytics`, `lcs`, `industries`, `advertiserLCSData`, `advertiserCountryData`. Requires `tiktok_ad_id` (or `ad_id`). Gated by the `legacy.advanced_ad_analytics` capability. Advertiser year buckets use `calendar_interval: 'year'` (ES 8 syntax; other networks use legacy `interval`).

### Hide / favourite
| Endpoint | Body | Notes |
|---|---|---|
| `POST /ads/hide_ads` | `user_id, type, ad_id?, post_owner_id?` | `type=1` also removes that advertiser's favourites; `type=2` removes the ad's favourite. Duplicate-safe (no unique key, checked in code). |
| `POST /ads/getHiddenPostOwners` | `user_id` | Returns `data`, `addata`, `favorite` lists |
| `POST /ads/un-hide` | `user_id, type, ad_id / post_owner_id` | `type=1` needs `post_owner_id`; `2`/`3` need `ad_id` |

### Video
| Endpoint | Notes |
|---|---|
| `POST /ads/refresh-video` | Body `{ library_url }`. Extracts the TikTok ad id from `/topads/<id>/`, re-scrapes Creative Center, returns a fresh video URL. Rejects image/cover URLs. |
| `GET /ads/video-proxy?url=` | Streams TikTok CDN video so `<video>` is not blocked by TikTok's Referer 403. **No auth**; SSRF-guarded to `*.tiktokcdn.com`, `*.tiktokcdn-us.com`, `*.byteoversea.com`, `*.tiktokv.com`. Forwards range/content headers so seeking works. |

---

## 12. Filters TikTok does NOT support

| Filter | What happens |
|---|---|
| `ad_position`, `ad_sub_position` | Search returns **0 results** immediately (deliberate — avoids a misleading match-all count). |
| E-commerce, funnel, affiliate network, marketing platform, traffic source, track | Not read by the TikTok controller; SDUI excludes TikTok, so the common search skips it. No built-with pipeline exists for TikTok. |
| Numeric `adBudget` | Not read — TikTok uses categorical `budget`. |
| Domain registration date range / sort | Not applied (see §13). |
| Call to action, ad type (other than VIDEO), verified, page creation | Not read by the TikTok controller. |

---

## 13. Known gaps & gotchas

1. **Domain-date range is never applied.** The builder has `setDomainDate()` / `_getDomainDateEnv()`, but `adSearchController` never calls `setDomainDate`. `filterApplicability` also excludes TikTok from `domain_date_btn_sort`, so this is consistent today — but the builder code is dead.
2. **`postDate` and `first_seen_btn_sort` both filter `first_seen`.** If both are sent, both ranges apply (intersection).
3. **Gender / age are builder-supported but not exposed** — SDUI scopes Gender and Age Range to Facebook only, so the common search skips TikTok when they are active. They only work on direct `/tiktok/ads/search` calls.
4. **`budget` is case-sensitive.** Send `Low` / `Medium` / `High`. SDUI option values are lower-case; the frontend (`services/api.js`) title-cases them.
5. **CTR units differ in and out:** request in percent, ES in ratio, response in percent.
6. **`lang` vs `language`:** only `lang` filters. Sending `language: "fr"` alone does nothing.
7. **`/ads/count` ≠ search total** (no media gate).
8. **Missing/unknown country labels are silently dropped.** If none resolve, no country filter is applied (results are *not* empty).
9. `target_keywords` is searched by the keyword regexp but is not in `_source`, so it is not returned.

---

## 14. Example payloads

### Keyword + filters, sorted by CTR
```json
POST /api/v1/tiktok/ads/search
{
  "user_id": 101,
  "keyword": "skincare",
  "country": ["US", "United Kingdom"],
  "lang": ["en"],
  "industry": ["Skincare"],
  "budget": ["Medium", "High"],
  "likes": { "min": 1000, "max": "" },
  "ctr": [1, 10],
  "seen_btn_sort": [1765238400, 1762560000],
  "order_column": "ctr",
  "order_by": "desc",
  "take": 9,
  "skip": 0
}
```

### Exact advertiser
```json
{ "user_id": 101, "advertiser": "acme beauty", "exact_search": 1 }
```

### Favourites page 2
```json
{ "user_id": 101, "favorite": "true", "take": 20, "skip": 1 }
```
