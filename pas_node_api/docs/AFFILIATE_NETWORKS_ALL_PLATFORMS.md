# Affiliate Networks — All Platforms

> The **Affiliate Network** filter finds ads whose landing page links into an affiliate program (ClickBank, MaxBounty, CJ, ShareASale, …). The data is produced by the **built-with** scraper and stored in `affiliate_data`; search reads it through the `affiliate` body key.
>
> Related:
> - [BUILT_WITH_ALL_PLATFORMS.md](BUILT_WITH_ALL_PLATFORMS.md) — all lander-property filters, field matrix
> - [BUILT_WITH_API.md](BUILT_WITH_API.md) — scrape-queue LEASE/REPORT internals

---

## Table of contents
1. [Supported affiliate networks](#1-supported-affiliate-networks)
2. [Platform coverage](#2-platform-coverage)
3. [How affiliate data gets in](#3-how-affiliate-data-gets-in)
4. [Per-platform ES field mapping](#4-per-platform-es-field-mapping)
5. [Request format](#5-request-format)
6. [Value normalisation (`cj_affiliate` → `cj`)](#6-value-normalisation-cj_affiliate--cj)
7. [Network applicability in the common search](#7-network-applicability-in-the-common-search)
8. [Affiliate data in responses](#8-affiliate-data-in-responses)
9. [Other places affiliate data is used](#9-other-places-affiliate-data-is-used)
10. [Known gaps & gotchas](#10-known-gaps--gotchas)
11. [Example payloads](#11-example-payloads)

---

## 1. Supported affiliate networks

From the SDUI **Affiliate Network** filter (checkbox, `query_param: affiliateNetwork`):

| Label | SDUI value | Value sent to the API |
|---|---|---|
| ClickBank | `clickbank` | `clickbank` |
| MaxBounty | `maxbounty` | `maxbounty` |
| CJ Affiliate | `cj_affiliate` | **`cj`** |
| ShareASale | `shareasale` | `shareasale` |
| Rakuten | `rakuten` | `rakuten` |
| Impact | `impact` | `impact` |
| FlexOffers | `flexoffers` | `flexoffers` |
| JVZoo | `jvzoo` | `jvzoo` |
| WarriorPlus | `warriorplus` | `warriorplus` |
| Digistore24 | `digistore24` | `digistore24` |
| PartnerStack | `partnerstack` | `partnerstack` |
| Awin | `awin` | `awin` |

The live list is in the SDUI config (MongoDB); the seed is `src/services/sdui/seed/sduiConfig.json`. Adding a network to the filter is an SDUI change only. The value will only find ads if the scraper emits a matching token into `affiliate_data`.

---

## 2. Platform coverage

| Platform | Affiliate data collected | Affiliate filter works |
|---|:-:|:-:|
| Facebook | ✅ | ✅ |
| Instagram | ✅ | ✅ |
| YouTube | ✅ | ✅ |
| Google | ✅ | ✅ |
| GDN | ✅ | ✅ |
| LinkedIn | ✅ | ✅ |
| Native | ✅ | ✅ |
| Reddit | ✅ | ✅ |
| Quora | ✅ | ✅ |
| Pinterest | ✅ | ✅ |
| ChatGPT Ads | ✅ (`affiliate_data` in `chatgpt_search_mix`) | ❌ not wired in search |
| TikTok | ❌ | ❌ |
| AdMob | ❌ | ❌ |

---

## 3. How affiliate data gets in

Affiliate detection is part of the built-with worker run. It is not a separate pipeline.

> **There is no separate affiliate insertion API.** Affiliate data is inserted by the built-with **REPORT** endpoint, through the `affiliate_data` field in the body.

### Insertion endpoints & code location

All under `/api/v1`, public (no auth).

| Platform | REPORT endpoint (inserts `affiliate_data`) | Routes | Controller |
|---|---|---|---|
| Facebook | `POST /facebook/built-with/updateOutgoingBuiltWithStatus` | [facebookRoutes.js:264](../src/services/facebook/routes/facebookRoutes.js#L264) | [built-withController.js](../src/services/facebook/controllers/built-withController.js) |
| ChatGPT Ads | `POST /chatgptads/built-with/updateOutgoingBuiltWithStatus` | [chatgptadsBuiltWithRoutes.js:31](../src/services/chatgptads/routes/chatgptadsBuiltWithRoutes.js#L31) | [built-withController.js](../src/services/chatgptads/controllers/built-withController.js) |
| Instagram | `POST /instagram/built-with/updateBuiltWith` | [instagramRoutes.js:264](../src/services/instagram/routes/instagramRoutes.js#L264) | [built-withController.js](../src/services/instagram/controllers/built-withController.js) |
| YouTube | `POST /youtube/built-with/updateBuiltWith` | [youtubeRoutes.js:216](../src/services/youtube/routes/youtubeRoutes.js#L216) | [built-withController.js](../src/services/youtube/controllers/built-withController.js) |
| Google | `POST /google/built-with/updateBuiltWith` | [googleRoutes.js:587](../src/services/google/routes/googleRoutes.js#L587) | [built-withController.js](../src/services/google/controllers/built-withController.js) |
| GDN | `POST /gdn/built-with/updateBuiltWith` | [gdnRoutes.js:184](../src/services/gdn/routes/gdnRoutes.js#L184) | [built-withController.js](../src/services/gdn/controllers/built-withController.js) |
| LinkedIn | `POST /linkedin/built-with/updateBuiltWith` | [linkedinRoutes.js:186](../src/services/linkedin/routes/linkedinRoutes.js#L186) | [built-withController.js](../src/services/linkedin/controllers/built-withController.js) |
| Native | `POST /native/built-with/updateBuiltWith` | [nativeRoutes.js:193](../src/services/native/routes/nativeRoutes.js#L193) | [built-withController.js](../src/services/native/controllers/built-withController.js) |
| Reddit | `POST /reddit/built-with/updateBuiltWith` | [redditRoutes.js:196](../src/services/reddit/routes/redditRoutes.js#L196) | [built-withController.js](../src/services/reddit/controllers/built-withController.js) |
| Quora | `POST /quora/built-with/updateBuiltWith` | [quoraRoutes.js:254](../src/services/quora/routes/quoraRoutes.js#L254) | [built-withController.js](../src/services/quora/controllers/built-withController.js) |
| Pinterest | `POST /pinterest/built-with/updateBuiltWith` | [pinterestRoutes.js:166](../src/services/pinterest/routes/pinterestRoutes.js#L166) | [built-withController.js](../src/services/pinterest/controllers/built-withController.js) |
| TikTok / AdMob | — | — | not implemented |

The LEASE route (`GET …/getUrlForBuiltWith`, or `getUrlsForOutgoingBuiltWith` for Facebook and ChatGPT) sits on the route just above each REPORT route.

### Flow

1. Worker leases ads: `GET /api/v1/<network>/built-with/getUrlForBuiltWith` (Facebook / ChatGPT: `getUrlsForOutgoingBuiltWith`). LEASE sets `built_with_status = 2` **and** `affiliate_status = 2`. **Exception:** Native only sets `built_with_status`.
2. Worker reports: `POST /api/v1/<network>/built-with/updateBuiltWith` with `affiliate_data` in the body.
3. API writes:

| Column | Value |
|---|---|
| `affiliate_data` | worker value; `||` → `|`, empty → `NULL` |
| `affiliate_status` | `1` if `affiliate_data` is non-null, else `3`. Always `3` when the REPORT `status` ≠ 1. |
| `clickbank_processed_date` | `NOW()` |

4. ES doc is patched:

| Platform | ES field written |
|---|---|
| Facebook, Instagram, GDN, Reddit, Quora, Pinterest, Native | `<net>_ad_meta_data.affiliate_data` |
| LinkedIn, YouTube | `affiliate_networks` |
| Google | `affiliate_data` + `affiliate_data_exact` |
| ChatGPT Ads | `affiliate_data` |

### `affiliate_status` values

| Value | Meaning |
|:-:|---|
| `0` | pending |
| `2` | leased / processing |
| `1` | done — affiliate network found |
| `3` | done — nothing found / worker gave up |

### Related columns (not used by search)
- `affiliate_ad` — set to `0` on every Facebook insert (`metaAdsPipeline.js`, `adsLibraryPipeline.js`). Not read by the filter.
- `clickbank_data` — legacy ES field. It is still **searched** on most networks, but no Node code writes it.

---

## 4. Per-platform ES field mapping

Controller (all supported platforms): `if (p.affiliate) builder.setAffiliate(ensureArray(p.affiliate));` → `_getAffiliateEnv()`.

| Platform | Builder | Query | Fields |
|---|---|---|---|
| Facebook | `facebook/builders/SearchMixQueryBuilder.js` | `multi_match` (`and`) | `facebook_ad_meta_data.affiliate_data`, `.built_with`, `.clickbank_data` |
| Instagram | `instagram/builders/SearchMixQueryBuilder.js` | `multi_match` | `instagram_ad_meta_data.affiliate_data`, `.built_with`, `.clickbank_data` |
| Native | `native/builders/NativeSearchQueryBuilder.js` | `multi_match` | `native_ad_meta_data.affiliate_data`, `.built_with`, `.clickbank_data` |
| Reddit | `reddit/builders/RedditSearchQueryBuilder.js` | `multi_match` | `reddit_ad_meta_data.affiliate_data`, `.built_with`, `.clickbank_data` |
| Quora | `quora/builders/QuoraSearchQueryBuilder.js` | `multi_match` | `quora_ad_meta_data.affiliate_data`, `.built_with`, `.clickbank_data` |
| Pinterest | `pinterest/builders/PinterestSearchQueryBuilder.js` | `multi_match` | `pinterest_ad_meta_data.affiliate_data`, `.built_with`, `.clickbank_data` |
| GDN | `gdn/builders/SearchMixQueryBuilder.js` | `multi_match` | `gdn_ad_meta_data.affiliate_data`, `.built_with` *(no clickbank_data)* |
| YouTube | `youtube/builders/SearchMixQueryBuilder.js` | `match` | `affiliate_networks` (after `cj_affiliate`→`cj`) |
| LinkedIn | `linkedin/builders/LinkedinSearchQueryBuilder.js` | `match` | `affiliate_networks` |
| Google | `google/builders/GoogleSearchQueryBuilder.js` | `term` / `terms` (exact) | `affiliate_data` |

Semantics:
- Several values in `affiliate` are **OR'd** (`bool.should`, `minimum_should_match: 1`).
- The affiliate filter is **AND'd** with every other filter.
- Filter context — no scoring.

---

## 5. Request format

Body key: **`affiliate`** — array of values, or `"NA"` for "not set".

```json
{ "affiliate": ["clickbank", "cj"] }
```

Frontend aliases accepted when building the payload (`new-ui-react/src/services/api.js`): `affiliate_network_filter`, `affiliate`, `affiliate_filter`, `affiliate_network`, `affiliates`.

The backend reads only `affiliate`.

---

## 6. Value normalisation (`cj_affiliate` → `cj`)

The SDUI value for CJ is `cj_affiliate`, but every network stores the short code **`cj`**. It is translated in two places:

| Where | Code |
|---|---|
| Frontend payload builder | `affiliate.map(a => a === 'cj_affiliate' ? 'cj' : a)` in `services/api.js` |
| YouTube builder (backend safety net) | `AFFILIATE_VALUE_MAP = { cj_affiliate: 'cj' }` |

Direct API callers sending `cj_affiliate` will only get the translation on **YouTube**. Send `cj`.

---

## 7. Network applicability in the common search

In `filterApplicability.js`, body key `affiliate` maps to the SDUI filters `affiliate_network_filter` / `affiliate`. SDUI scopes the Affiliate Network filter to:

> facebook, instagram, youtube, google, gdn, native, linkedin, reddit, quora, pinterest

When `affiliate` is active in `POST /api/common/ads/search`, **TikTok, AdMob and ChatGPT Ads are skipped**, and `meta.total` only counts the ten platforms above.

---

## 8. Affiliate data in responses

| Endpoint | Field |
|---|---|
| Facebook search | `affiliate_data` (read from ES `facebook_ad_meta_data.affiliate_data`) |
| Ad detail — Facebook, Instagram, YouTube, GDN, Google, LinkedIn, Native, Reddit, Quora, Pinterest | `affiliate_data` (SQL meta table) |
| Facebook insertion repository | `ANY_VALUE(facebook_ad_meta_data.affiliate_data) AS affiliate_data` |

---

## 9. Other places affiliate data is used

| Module | Use |
|---|---|
| `src/insertion/helpers/postOwnerRejection.js` | `affiliate_data` is a **text field** scanned by the copyright / post-owner keyword check |
| `admin_user_activity/helpers/searchIntelligenceHelpers.js` | Tracks usage as `filter.affiliate_network` / `lander.affiliates`, labelled "Affiliate Network" in the admin Search-Intelligence report |
| `frontend_user_activity` | Logs the user's selected affiliate labels with each search |
| GA4 (frontend) | Filter selections fire `filter_applied` with `filter_name` = `<platform>_affiliate_network…` (see [GOOGLE_ANALYTICS_GA4.md](GOOGLE_ANALYTICS_GA4.md)) |

---

## 10. Known gaps & gotchas

1. **Affiliate and E-commerce overlap.** On Flavour-A networks both filters search `affiliate_data` + `built_with` + `clickbank_data`. A ClickBank token in `built_with` satisfies the affiliate filter, and vice versa.
2. **Google is exact-match** (`term`), so it depends on stored values matching the lower-case codes (the Google v2 index uses lowercase normalisers). The other platforms use analysed `match`.
3. **`cj` translation is frontend-only** except on YouTube.
4. **ChatGPT Ads** collects `affiliate_data` but its search builder has no `_getAffiliateEnv`.
5. **`clickbank_data` is read but never written** by the Node API, so only legacy docs carry it.
6. **GDN omits `clickbank_data`** from the affiliate query.
7. **Native LEASE does not set `affiliate_status = 2`**, so a concurrent run can re-pick the same affiliate rows. This matches the old PHP behaviour.
8. **Multi-network strings** are stored `|`-joined (`ClickBank|JVZoo`). `match` handles this; an exact `term` on Google would not match a combined string unless the field is tokenised.

---

## 11. Example payloads

### ClickBank or JVZoo offers on all supported platforms
```json
POST /api/common/ads/search
{
  "user_id": 101,
  "network": "all",
  "affiliate": ["clickbank", "jvzoo"],
  "take": 9,
  "skip": 0
}
```

### CJ offers on YouTube, direct call
```json
POST /api/v1/youtube/ads/search
{ "user_id": 101, "affiliate": ["cj"] }
```

### Worker reporting an affiliate hit
```json
POST /api/v1/facebook/built-with/updateOutgoingBuiltWithStatus
{ "id": 5512309, "status": 1, "built_with": "", "built_with_analytics_tracking": "", "built_with_cms": "", "affiliate_data": "ClickBank" }
```
→ `affiliate_status = 1`, `built_with_status = 3` (no built-with tokens).
