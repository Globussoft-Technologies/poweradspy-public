# Built-With — All Platforms (Search Filters + Data Pipeline)

> **Built-with** is the technology stack found on an ad's landing page (Shopify, ClickFunnels, Google Analytics, ClickBank, …). PowerAdSpy uses it to power the **lander-property filters** in search: **E-commerce Platform**, **Funnel Type**, **Affiliate Network** and **Marketing Platform**, plus the related **Traffic Source** and **Track** filters.
>
> This doc covers the **search side across every platform**, and summarises the ingestion side.
> - Scrape-queue internals (state machine, REPORT body, MySQL/ES overlay): [BUILT_WITH_API.md](BUILT_WITH_API.md)
> - ChatGPT Ads built-with: [CHATGPT_BUILT_WITH_MANIFEST.md](CHATGPT_BUILT_WITH_MANIFEST.md)
> - Affiliate networks in detail: [AFFILIATE_NETWORKS_ALL_PLATFORMS.md](AFFILIATE_NETWORKS_ALL_PLATFORMS.md)

---

## Table of contents
1. [Platform coverage matrix](#1-platform-coverage-matrix)
2. [End-to-end flow](#2-end-to-end-flow)
3. [Ingestion endpoints (all platforms)](#3-ingestion-endpoints-all-platforms)
4. [Where built-with data is stored](#4-where-built-with-data-is-stored)
5. [Search filters: request keys & values](#5-search-filters-request-keys--values)
6. [Per-platform ES field mapping](#6-per-platform-es-field-mapping)
7. [Matching semantics](#7-matching-semantics)
8. [Network applicability in the common search](#8-network-applicability-in-the-common-search)
9. [Built-with in ad responses](#9-built-with-in-ad-responses)
10. [Known gaps & gotchas](#10-known-gaps--gotchas)
11. [Example payloads](#11-example-payloads)

---

## 1. Platform coverage matrix

| Platform | Ingestion (scrape queue) | E-com | Funnel | Affiliate | Mkt platform | Traffic source | Track |
|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|
| Facebook   | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| Instagram  | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| YouTube    | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | — |
| Google     | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| GDN        | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | — |
| LinkedIn   | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| Native     | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| Reddit     | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| Quora      | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| Pinterest  | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| ChatGPT Ads| ✅ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| TikTok     | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| AdMob      | ❌ | ❌ | ❌ | ❌ | ❌ | (SDUI lists AdMob for Traffic Source) | ❌ |

- **ChatGPT Ads** collects built-with data (into `ecommerce_platform`, `funnel`, `affiliate_data` on `chatgpt_search_mix`) but its search controller does not read any of these filters yet.
- **TikTok** has no meta-data table or `built_with_status` column, so there is nothing to scrape or filter.
- "Track" is always sent as `NA` by the current React frontend (`services/api.js`), so it is only reachable by direct API calls.

---

## 2. End-to-end flow

```
 Ad inserted ──► <network>_ad_meta_data.built_with_status = 0 (pending)
                       │
   Worker  GET  /<network>/built-with/getUrlForBuiltWith      (LEASE ≤100, status → 2)
                       │  visits destination_url, fingerprints the page
   Worker  POST /<network>/built-with/updateBuiltWith         (REPORT, status → 1 or 3)
                       │
           MySQL meta_data columns updated   +   ES doc patched
                       │
   User    POST /api/common/ads/search  { ecommerce, funnel, affiliate, market_platform, … }
                       │
           filterApplicability → which networks to query
                       │
           <Network>SearchQueryBuilder → ES filter clauses → results
```

---

## 3. Ingestion endpoints (all platforms)

All under `/api/v1`, **public (no auth)**, worker-facing.

| Platform | LEASE (`GET`) | REPORT (`POST`) |
|---|---|---|
| Facebook   | `/facebook/built-with/getUrlsForOutgoingBuiltWith` | `/facebook/built-with/updateOutgoingBuiltWithStatus` |
| ChatGPT Ads| `/chatgptads/built-with/getUrlsForOutgoingBuiltWith` | `/chatgptads/built-with/updateOutgoingBuiltWithStatus` |
| Instagram  | `/instagram/built-with/getUrlForBuiltWith` | `/instagram/built-with/updateBuiltWith` |
| YouTube    | `/youtube/built-with/getUrlForBuiltWith` | `/youtube/built-with/updateBuiltWith` |
| LinkedIn   | `/linkedin/built-with/getUrlForBuiltWith` | `/linkedin/built-with/updateBuiltWith` |
| Google     | `/google/built-with/getUrlForBuiltWith` | `/google/built-with/updateBuiltWith` |
| GDN        | `/gdn/built-with/getUrlForBuiltWith` | `/gdn/built-with/updateBuiltWith` |
| Reddit     | `/reddit/built-with/getUrlForBuiltWith` | `/reddit/built-with/updateBuiltWith` |
| Quora      | `/quora/built-with/getUrlForBuiltWith` | `/quora/built-with/updateBuiltWith` |
| Pinterest  | `/pinterest/built-with/getUrlForBuiltWith` | `/pinterest/built-with/updateBuiltWith` |
| Native     | `/native/built-with/getUrlForBuiltWith` | `/native/built-with/updateBuiltWith` |

### Where the code is

There is **no separate affiliate API**. Affiliate data is inserted by the same REPORT call, through the `affiliate_data` field.

| Platform | Routes (LEASE line; REPORT is the next route) | Controller |
|---|---|---|
| Facebook | [facebookRoutes.js:257](../src/services/facebook/routes/facebookRoutes.js#L257) | [facebook/controllers/built-withController.js](../src/services/facebook/controllers/built-withController.js) |
| ChatGPT Ads | [chatgptadsBuiltWithRoutes.js:23](../src/services/chatgptads/routes/chatgptadsBuiltWithRoutes.js#L23) | [chatgptads/controllers/built-withController.js](../src/services/chatgptads/controllers/built-withController.js) |
| Instagram | [instagramRoutes.js:257](../src/services/instagram/routes/instagramRoutes.js#L257) | [instagram/controllers/built-withController.js](../src/services/instagram/controllers/built-withController.js) |
| YouTube | [youtubeRoutes.js:209](../src/services/youtube/routes/youtubeRoutes.js#L209) | [youtube/controllers/built-withController.js](../src/services/youtube/controllers/built-withController.js) |
| Google | [googleRoutes.js:580](../src/services/google/routes/googleRoutes.js#L580) | [google/controllers/built-withController.js](../src/services/google/controllers/built-withController.js) |
| GDN | [gdnRoutes.js:177](../src/services/gdn/routes/gdnRoutes.js#L177) | [gdn/controllers/built-withController.js](../src/services/gdn/controllers/built-withController.js) |
| LinkedIn | [linkedinRoutes.js:179](../src/services/linkedin/routes/linkedinRoutes.js#L179) | [linkedin/controllers/built-withController.js](../src/services/linkedin/controllers/built-withController.js) |
| Native | [nativeRoutes.js:186](../src/services/native/routes/nativeRoutes.js#L186) | [native/controllers/built-withController.js](../src/services/native/controllers/built-withController.js) |
| Reddit | [redditRoutes.js:189](../src/services/reddit/routes/redditRoutes.js#L189) | [reddit/controllers/built-withController.js](../src/services/reddit/controllers/built-withController.js) |
| Quora | [quoraRoutes.js:247](../src/services/quora/routes/quoraRoutes.js#L247) | [quora/controllers/built-withController.js](../src/services/quora/controllers/built-withController.js) |
| Pinterest | [pinterestRoutes.js:159](../src/services/pinterest/routes/pinterestRoutes.js#L159) | [pinterest/controllers/built-withController.js](../src/services/pinterest/controllers/built-withController.js) |
| TikTok / AdMob | — | not implemented |

ChatGPT Ads keeps its routes in their own file (`chatgptadsBuiltWithRoutes.js`). Every other platform defines them inside its main `<platform>Routes.js`.

REPORT body (same shape everywhere):

```json
{
  "id": 123456,
  "status": 1,
  "built_with": "Shopify",
  "built_with_analytics_tracking": "Google Analytics||ClickFunnels",
  "built_with_cms": "Shopify",
  "affiliate_data": "ClickBank"
}
```

`||` is collapsed to `|`, empty strings become `NULL`, and `built_with_status` / `affiliate_status` are derived by the API (not trusted from the worker). See [BUILT_WITH_API.md §3–4](BUILT_WITH_API.md).

---

## 4. Where built-with data is stored

### MySQL

| Platform | Table | Notes |
|---|---|---|
| Facebook, Instagram, YouTube, GDN, Reddit, Quora, Pinterest, Native | `<network>_ad_meta_data` | Columns: `built_with`, `built_with_analytics_tracking`, `built_with_cms`, `built_with_status`, `built_with_date`, `affiliate_data`, `affiliate_status`, `clickbank_processed_date` |
| Google | `google_text_ad_meta_data` | Same columns |
| LinkedIn | `linkedin_ad_built_with` (data) + `linkedin_ad_meta_data` (status) | Split table |
| ChatGPT Ads | `chatgptads_ad_built_with` | Split table, one row per ad (upsert) |

### Elasticsearch — three schema flavours

| Flavour | Platforms | Index | E-com field | Funnel field | Affiliate field |
|---|---|---|---|---|---|
| **A** dotted | Facebook (`search_mix`), Instagram, GDN, Reddit, Quora, Pinterest, Native (`<net>_search_mix`) | per network | `<net>_ad_meta_data.built_with` | `<net>_ad_meta_data.built_with_analytics_tracking` | `<net>_ad_meta_data.affiliate_data` |
| **B** flat | LinkedIn (`linkedin_ads_data`), YouTube (`youtube_ads_data`) | per network | `ecommerce_platform` | `funnel` | `affiliate_networks` |
| **C** flat + exact | Google (`google_ads_data`) | — | `built_with` | `built_with_analytics_tracking` (+ `_exact`) | `affiliate_data` (+ `_exact`) |
| ChatGPT | `chatgpt_search_mix` | — | `ecommerce_platform` | `funnel` | `affiliate_data` |

> **Funnel = `built_with_analytics_tracking`.** The funnel-builder tokens (ClickFunnels, Kartra, …) are reported by the worker in the analytics/tracking column, not in `built_with`.

---

## 5. Search filters: request keys & values

The SDUI filter (`query_param`) is translated by the frontend (`new-ui-react/src/services/api.js`) into the body key the backend reads.

| UI filter | SDUI `query_param` | Body key | Type |
|---|---|---|---|
| Ecommerce Platform | `ecommercePlatform` | `ecommerce` | string[] |
| Funnel Type | `funnelType` | `funnel` | string[] |
| Affiliate Network | `affiliateNetwork` | `affiliate` | string[] (`cj_affiliate` → `cj`) |
| Marketing Platform | `marketingPlatform` | `market_platform` | string[] |
| Traffic Source | `trafficSource` | `source` (Instagram also accepts `trafficSource`) | string[]; `all` is stripped by the frontend |
| Track | — | `track` | string[] (frontend always sends `NA`) |

Unset filters are sent as the string `"NA"` and ignored by the backend.

### Option values (SDUI seed)

| Filter | Values |
|---|---|
| Ecommerce Platform | `shopify`, `woocommerce`, `wix`, `magento`, `squarespace`, `demandware`, `bigcommerce`, `volusion`, `_3dcart`, `prestashop` |
| Funnel Type | `Builderall`, `ClickFunnel`, `Convertri`, `GetResponse`, `Instapage`, `Kajabi`, `Kartra`, `Keap`, `Landingi`, `LeadPages`, `OptimizePress`, `SamCart`, `Wishpond`, `FGFunnel`, `Flexi`, `Webflow` |
| Marketing Platform | `demdex.net`, `branch`, `conversionx.co`, `doubleclick`, `ow.ly`, `hubs.ly`, `xg4ken.com`, `agkn.com` |
| Traffic Source | `android`, `desktop`, `ios`, `all` |
| Affiliate Network | see [AFFILIATE_NETWORKS_ALL_PLATFORMS.md](AFFILIATE_NETWORKS_ALL_PLATFORMS.md) |

Live values come from the SDUI config in MongoDB; the seed is `src/services/sdui/seed/sduiConfig.json`.

---

## 6. Per-platform ES field mapping

Controller wiring is identical on every supported platform:

```js
if (p.ecommerce)       builder.setBuiltWith(ensureArray(p.ecommerce));
if (p.track)           builder.setTrack(ensureArray(p.track));
if (p.source)          builder.setSource(ensureArray(p.source));
if (p.funnel)          builder.setFunnel(ensureArray(p.funnel));
if (p.affiliate)       builder.setAffiliate(ensureArray(p.affiliate));
if (p.market_platform) builder.setMarketPlatform(ensureArray(p.market_platform));
```

### 6.1 E-commerce (`ecommerce` → `_getBuiltWithEnv`)

| Platform | Query | Fields |
|---|---|---|
| Facebook / Instagram / Native / Pinterest / Reddit / Quora | `multi_match` (operator `and`) | `<net>_ad_meta_data.built_with`, `.affiliate_data`, `.clickbank_data` |
| GDN | `multi_match` | `gdn_ad_meta_data.built_with`, `.affiliate_data` |
| YouTube / LinkedIn | `match` | `ecommerce_platform` |
| Google | `term` / `terms` (exact) | `built_with` |

### 6.2 Funnel (`funnel` → `_getFunnelEnv`)

| Platform | Query | Field |
|---|---|---|
| Flavour A platforms | `match` | `<net>_ad_meta_data.built_with_analytics_tracking` |
| YouTube / LinkedIn | `match` | `funnel` |
| Google | `term` / `terms` | `built_with_analytics_tracking` |

### 6.3 Affiliate (`affiliate` → `_getAffiliateEnv`)

Covered in [AFFILIATE_NETWORKS_ALL_PLATFORMS.md §4](AFFILIATE_NETWORKS_ALL_PLATFORMS.md#4-per-platform-es-field-mapping).

### 6.4 Marketing platform (`market_platform` → `_getMarketPlatformEnv`)

A `bool.should` of `wildcard *value*` clauses — one per value × field.

| Platform | Fields searched |
|---|---|
| Facebook | `facebook_ad_url.url_destination`, `facebook_ad_outgoing_links.{source_url,redirect_url,final_url}`, `facebook_ad_url.url_redirects`, `facebook_ad_meta_data.destination_url` |
| Instagram | as Facebook + `instagram_ad_url.url` |
| GDN | as Facebook (gdn_ prefix) + `gdn_ad_meta_data.redirect_url` |
| Native | as Facebook (native_ prefix) + `native_ad_meta_data.redirect_url` |
| Reddit / Quora / Pinterest | as Facebook (own prefix) |
| YouTube / LinkedIn | `redirect_urls` |
| Google | **`domain` only** — label resolved to a domain fragment first (`hubspot`→`hubs.ly`, `google marketing platform`→`doubleclick`, `adobe audience manager`→`demdex.net`, `hootsuite`→`ow.ly`, `kenshoo`→`xg4ken.com`, `neustar`→`agkn.com`, `branch`, `conversionx`). Changed after leading-wildcard fan-out overloaded the cluster. |

### 6.5 Traffic source (`source` → `_getSourceEnv`)

| Platform | Query |
|---|---|
| Facebook / Instagram / Pinterest / Reddit / Quora | `exists` on `<net>_ad_meta_data.firstSeenOnDesktop` / `firstSeenOnIos` / `firstSeenOnAndroid`; `all` = any of the three |
| GDN | `match` on `gdn_ad.source` (`all` dropped) |
| Native | `term` on `native_ad.source` (`all` dropped) |
| YouTube | `match` on `source` |
| LinkedIn | `term` on `source` |
| Google | `term` on `source` (`all` dropped) |

### 6.6 Track (`track` → `_getTrackEnv`)

`match` on `<net>_ad_url.url` for Facebook, Instagram, LinkedIn, Native, Reddit, Quora, Pinterest. Google uses `wildcard`. Not implemented for YouTube or GDN.

---

## 7. Matching semantics

| Helper | ES query | Effect |
|---|---|---|
| `matchFilter(field, vals)` | `match { query, operator: "and" }` per value, OR'd | Analysed — case-insensitive, all tokens of the value must appear |
| `multiFieldMatchFilter(fields, vals)` | `multi_match { fields, operator: "and" }` per value, OR'd | Same, across several fields |
| `termFilter(field, vals)` | `term` (1 value) / `terms` | Exact — relies on the field's lowercase normaliser (Google v2) |
| wildcard | `*value*` | Substring; expensive (leading wildcard) |

- **Multiple values in one filter are OR'd.** `ecommerce: ["shopify","wix"]` = Shopify **or** Wix.
- **Different filters are AND'd.** `ecommerce + funnel` = both must match.
- All lander filters run in **filter context** (no scoring, cacheable).

---

## 8. Network applicability in the common search

`POST /api/common/ads/search` uses `filterApplicability.js` to drop networks that cannot serve an active filter. Body keys map to SDUI filter ids:

| Body key | SDUI filter ids |
|---|---|
| `ecommerce` | `ecommerce_platform_filter`, `ecommerce`, `ecommerce_filter` |
| `funnel` | `funnel_filter`, `funnel` |
| `affiliate` | `affiliate_network_filter`, `affiliate` |
| `market_platform` | `marketing_platform_filter`, `market_platform` |
| `source` | `source_filter`, `source`, `marketing_platform` |

SDUI scopes all four built-with filters to: **facebook, instagram, youtube, google, gdn, native, linkedin, reddit, quora, pinterest**. Selecting any of them removes **TikTok, AdMob and ChatGPT Ads** from the fan-out, so `meta.total` only counts the platforms above.

---

## 9. Built-with in ad responses

- **Ad detail** (`adDetailController` on Facebook, Instagram, YouTube, GDN, Google, LinkedIn, Native, Reddit, Quora, Pinterest) selects `built_with`, `built_with_analytics_tracking` and `affiliate_data` from the meta table. YouTube also backfills `built_with_analytics_tracking` from the ES `funnel` field.
- **Facebook search** also returns `affiliate_data` (from ES) and a `market_platform_urls` object (`url_destination`, `source_url`, `redirect_url`, `final_url`, `url_redirects`, `destination_url`, `initial_url`) so the card can show the matched platform.
- The React UI renders logos from `src/assets/ecommercePlatform/*` and `src/assets/marketingPlatform/*` in `AdDetailModal.jsx` and `MasonryCard.jsx`.

---

## 10. Known gaps & gotchas

1. **E-commerce and Affiliate search the same fields on most networks.** On Flavour-A networks both filters `multi_match` over `built_with`, `affiliate_data` **and** `clickbank_data`. So `ecommerce: ["clickbank"]` would match affiliate data, and `affiliate: ["shopify"]` would match Shopify sites.
2. **`clickbank_data` is legacy.** It is searched but no Node code writes it; only older ingested docs carry values.
3. **GDN e-commerce/affiliate omit `clickbank_data`**, unlike the other dotted networks.
4. **Google uses exact `term`**, everyone else uses analysed `match`. Values that differ in spacing or punctuation (`ClickFunnel` vs `ClickFunnels`) will match elsewhere but not on Google.
5. **ChatGPT Ads has data but no filters.** Ingestion writes `ecommerce_platform`, `funnel` and `affiliate_data` to ES; wiring them into `ChatgptSearchQueryBuilder` is still to do.
6. **TikTok and AdMob have no built-with pipeline at all.** TikTok would first need a queue table, a `destination_url` source and ES field names.
7. **Marketing-platform wildcards are expensive.** Every value × 6–7 URL fields with a leading `*`. Google was moved to the `domain` field for this reason; the other networks have not been.
8. **YouTube is an exception in the LEASE query:** `built_with_status NOT IN (1,2,4)` (status `4` = skipped).
9. **Native's LEASE does not set `affiliate_status = 2`** (kept from PHP).

---

## 11. Example payloads

### Shopify stores using ClickFunnels, on Facebook + Instagram
```json
POST /api/common/ads/search
{
  "user_id": 101,
  "network": ["facebook", "instagram"],
  "ecommerce": ["shopify"],
  "funnel": ["ClickFunnel"],
  "affiliate": "NA",
  "market_platform": "NA",
  "source": "NA",
  "take": 9,
  "skip": 0
}
```

### HubSpot-tracked landers on Google
```json
{ "user_id": 101, "network": ["google"], "market_platform": ["hubspot"] }
```

### Worker report
```json
POST /api/v1/reddit/built-with/updateBuiltWith
{ "id": 88231, "status": 1, "built_with": "WooCommerce", "built_with_analytics_tracking": "Google Analytics", "built_with_cms": "WordPress", "affiliate_data": "" }
```
