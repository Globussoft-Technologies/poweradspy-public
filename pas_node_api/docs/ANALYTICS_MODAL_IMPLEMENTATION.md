# Analytics Modal: Frontend and Backend Implementation

The Analytics modal ("Ad Analytics") is the full-screen view a user opens from an ad card. The
admin activity report lists it as "Analytics Model". This document covers how it opens, which
APIs it calls, how the backend answers, and how each section is drawn.

Written 2026-12-01 from the code; nothing was run against a live server or database.

Related documents:

- [ANALYTICS_API_ALL_PLATFORMS.md](ANALYTICS_API_ALL_PLATFORMS.md): response shapes, data sources and calculations for each network. Not repeated here.
- [CHATGPTADS_ANALYTICS_API.md](CHATGPTADS_ANALYTICS_API.md): ChatGPT Ads detail.

Paths starting with `new-ui-react/` are frontend. Paths starting with `src/` are in `pas_node_api/`.

---

## 1. Overview

```mermaid
flowchart TD
    A[Ad card] --> B["App.jsx: openAnalyticsModal()"]
    U["URL /network/id"] --> S[selectedAdForAnalytics]
    B -->|"plan and guest checks pass"| S
    S --> M[AnalyticsModal]
    M --> H[useAdInsights]
    M --> I["useInterestBehaviour (Facebook, Instagram)"]
    H -->|"SSE, 12 networks"| X["POST /common/ads/getAdInsights"]
    H -->|AdMob only| Y["POST /admob/ads/search and /ads/sessions"]
    H -->|"AI Insights, not AdMob"| Z["GET /common/getAdCategory"]
    I -->|not stored on the ad| T[External targeting service]
    X --> C["Network controller, then streamInsights()"]
    C --> D[(MySQL and Elasticsearch)]
```

1. A click or a URL sets `selectedAdForAnalytics` in `App.jsx`.
2. `AnalyticsModal` shows immediately, using the data already on the card.
3. `useAdInsights` opens one streaming request. The backend runs every fetcher for that network in parallel.
4. Each result arrives as its own event and fills its section.
5. Date pickers make separate JSON calls for advertiser data.

---

## 2. Frontend

### 2.1 Files

| File (under `new-ui-react/src/`) | Role |
|---|---|
| `App.jsx` | Open, close, URL and history handling, plan gate, previous/next |
| `components/modals/AnalyticsModal.jsx` | The modal: merges data, builds detail rows, decides which sections show |
| `components/modals/analytics/*` | Section components (2.6) |
| `hooks/useAdInsights.js` | Calls the insights APIs and reads the stream |
| `hooks/useInterestBehaviour.js` | Interests and behaviours for Target Audience |
| `services/api.js` | `getAdvertiserInsightsByDateRange`, `mapAdToCard`, `trackEvent` |
| `utils/planEntitlement.js` | `isAdAnalyticsAllowed` |
| `utils/googleAnalytics.js` | GA4 tracking helpers |

### 2.2 Opening

**From a card:** `openAnalyticsModal(ad, navigationContext)`:

1. Checks access (2.4). If blocked, it sends the GA4 event `feature_blocked` and shows the login warning or the pricing modal.
2. Pushes `/<network>/<id>` to browser history. The id is the first available of `internalId`, `adId`, `id`.
3. Sends the tracking events (section 5).
4. Sets `selectedAdForAnalytics`, which shows the modal.

A YouTube display ad shown under GDN keeps `network: 'youtube'` in history state, so data still
loads from YouTube.

**From a URL:** on load, or on browser Back/Forward, a two-part path with a known network opens
the modal with `{ id, network, _fromUrl: true }`. The id must be a whole number (negative is
allowed, for Google). Anything else shows the 404 screen without calling the API.

### 2.3 Closing and navigation

- **Close:** goes back through every Analytics history entry, so one click closes the modal even after several next/previous steps. A directly opened URL is replaced with `/`.
- **Browser Back:** steps through the ads viewed.
- **Previous/next:** buttons or the left/right arrow keys. Order comes from the grid's `navigationContext`, or from the visible ads when there is none.
- **Escape:** closes the modal.

### 2.4 Access

`isAdAnalyticsAllowed(entitlements, planAccess)` checks, in order:

1. Entitlements loaded: capability `legacy.advanced_ad_analytics`.
2. Otherwise `planAccess.filters.advanced_ad_analytics.enabled`, when that filter exists.
3. Otherwise `planAccess.filters.ad_analytics.enabled`.

`App.jsx` passes `ad={null}` when this is false, so nothing renders. On Custom plans,
`openAnalyticsModal` checks `intelligence.competitive` on the ad's network instead (see 7, item 5).

### 2.5 Data loading: `useAdInsights`

Inputs from the modal: ad id, network, `user_id` 281 (fixed), language `en` (fixed),
`postOwnerId` (not sent), AI-Meta on, and `internalId`.

| Network | Ad id used |
|---|---|
| AdMob, ChatGPT Ads | `ad.internalId`, otherwise `ad.id` |
| All others | `ad.id` |

Returned: `{ insights, loading, notFound, notFoundForId, errors }`.

How events are stored:

- `code: 200` with data goes to `insights[event]`. The full payload goes to `insights[event + 'Meta']`, which supplies `post_owner_id` and `available_years`.
- Any other result stores an empty value and the message in `errors[event]`. Sections then show "no data" or hide, instead of loading forever.
- Instagram's `adsLibUserData` is stored as `advertiserUserData`.
- Google's `outgoingLinks` rows are merged into one row joined with `||`.
- A failed `adDetails` event sets `notFound`, which shows the 404 screen. TikTok has no `adDetails` event.
- `done` ends loading. Changing ad, or unmounting, aborts the request.

**AdMob** does not use the stream. It calls `/admob/ads/search` and `/admob/ads/sessions` in
parallel. A sessions failure is ignored; a missing ad shows the 404 screen.

**AI-Meta** is read separately from `/common/getAdCategory` after the main request starts. It is
optional: failure only hides AI Insights. Google sends `internal_id` when available.

### 2.6 Sections, in screen order

| Section | Component | Data | Shown when |
|---|---|---|---|
| Header | `AnalyticsHeader` | card | always |
| Creative preview | `CreativePreview` (inline) | card + `adDetails` | floating on large screens; inline in the installed mobile app |
| Advertiser, badges, text, engagement | inline | `adDetails`, `outgoingLinks` | always; empty parts hidden |
| Ad Details | inline rows | `adDetails` (TikTok: `analytics`) | not Google Transparency |
| Session History | inline | `admobSessions` | AdMob with session data |
| AI Creative Score | `CreativeScore` | `creative_*` fields on `adDetails` | the ad has a total score |
| Basic Info | `BasicInfo` | `adDetails`, `outgoingLinks` | not Google Transparency |
| AI Insights | inline | `aiMeta` | there is AI-Meta to show |
| Transparency delivery | `TransparencyDelivery` | `adDetails` + card | Google Transparency (platform 18) |
| Target Audience | `AudienceSection` | `useInterestBehaviour` | Facebook, Instagram |
| Lander Details | `LanderDetails` | lander screenshot fields | a screenshot exists |
| Social Engagements | `SocialEngagements` | `lcs`, `advertiserLCSData` | Facebook, Instagram, YouTube, LinkedIn, Reddit, TikTok, Quora; not Facebook/Instagram with platform 15 |
| Time analysis | `TikTokTimeAnalysis` | `analytics` | TikTok |
| Targeted Keywords | `TargetedKeywords` (inline) | `adDetails` | Google, not Transparency |
| Target site activity | `AdDetailsActivity` (inline) | `targetSite` | Native |
| Demographics | `Demographics` | `userData`, `advertiserUserData` | Facebook, Instagram; AdMob if it has data. Hidden if `userData` failed and there is no advertiser data |
| Country Analytics | `CountryAnalytics` | `country`, `advertiserCountryData` | always placed |

Charts and the map use amCharts 5. TikTok time analysis is plain SVG. `DateRangePicker` is shared
by Social Engagements, Demographics and Country Analytics.

### 2.7 Display rules

- **Card values win** for thumbnail and popularity, so the modal matches the card. TikTok category also prefers the card.
- **Hidden rows:** Quora has no Post Date or Running Days. ChatGPT Ads has no Post Date or Source. Invalid dates such as 1970-01-01 show as a dash.
- **AdMob** shows Active Days instead of Running Days, hides empty rows, and adds occurrence count and poster intelligence.
- **Google Transparency** dates are calendar dates and are not shifted by timezone.
- **Advertiser level is the default** in the charts; AdMob countries are ad level only.
- **Demographics** detects and corrects Facebook's swapped age/gender keys.
- **Countries** are matched by ISO code or name. Names that cannot be resolved are dropped, and duplicates are merged.

### 2.8 Target Audience

1. If `adDetails` already has interests or behaviours, use them.
2. Otherwise the browser calls the targeting service: `GET <VITE_INTEREST_BEHAVIOUR_URL>/targeting/get-data`, with `ad_id`, `platform` (for example `facebook_prod`) and `token` headers.
3. A useful result is saved with `POST /api/v1/common/store-bahaviour-data` (the path is spelled this way), so the next open reads it from Elasticsearch. The save is not awaited and does not overwrite interests or behaviours already stored.

### 2.9 Environment variables

| Variable | Use |
|---|---|
| `VITE_PAS_API_BASE_URL` | Base URL for all PAS API calls |
| `VITE_PAS_API_TOKEN` | Fallback token when no user token exists |
| `VITE_INTEREST_BEHAVIOUR_URL` | Targeting service; has a built-in default |
| `VITE_INTEREST_BEHAVIOUR_ENV` | `prod` or `dev`; otherwise inferred from the build |
| `GOOGLE_TAG_ID`, `GOOGLE_GA4_ENABLED` | GA4 tag and rollout (`local`, `dev`, `prod`) |

---

## 3. Backend

### 3.1 Files

| File (under `src/`) | Role |
|---|---|
| `services/common/routes/commonRoutes.js` | Routes, and the `insightHandlers` network map |
| `services/common/controllers/<net>CommonInsightsController.js` | `INSIGHT_REGISTRY` for each network. Facebook: `commonInsightsController.js`; Instagram: `instaCommonInsightsController.js` |
| `services/common/helpers/sseHelper.js` | Parallel run, timeouts, event writing |
| `services/<net>/controllers/adInsightsController.js` | Fetchers: lcs, country, links, advertiser, date range |
| `services/<net>/controllers/adDetailController.js` | `adDetails` fetcher (ChatGPT Ads keeps it in `adInsightsController.js`) |
| `services/common/controllers/addCategoryController.js` | `getAdCategory` (AI-Meta read) |
| `services/common/controllers/interestBehaviourController.js` | Saves interests and behaviours |
| `services/common/controllers/creativeScoreController.js` | Writes the creative scores |
| `services/admob/routes/admobRoutes.js` | AdMob search and sessions |
| `services/planControl/registries/routeClassification.js` | `requireCapability` |
| `middleware/rateLimiter.js` | Rate limiting |

### 3.2 APIs used by the modal

All paths start with `/api/v1`.

| API | Purpose | Route protection |
|---|---|---|
| `POST /common/ads/getAdInsights` | Main stream | JWT, plan access, `legacy.advanced_ad_analytics`, rate limit |
| `POST /<network>/ads/getAdvertiserInsightsByDateRange` | Date-range charts | JWT. ChatGPT Ads also checks plan and platform |
| `POST /admob/ads/search` | AdMob details | JWT, rate limit |
| `POST /admob/ads/sessions` | AdMob sessions | JWT |
| `GET /common/getAdCategory` | AI-Meta | none |
| `POST /common/store-bahaviour-data` | Save targeting data | none |
| `POST /frontend_user_activity/user-activity` | Activity log (section 5) | JWT |

The JWT is read from the `Authorization: Bearer` header, or from the `authToken` cookie.

### 3.3 `getAdInsights` request flow

1. The rate limiter counts the request per IP, using `rateLimit` in `config.json` (currently 100 per 60 seconds). The limit is shared with the search endpoints.
2. `authMiddleware` verifies the JWT.
3. `planAccessMiddleware`, then `requireCapability('legacy.advanced_ad_analytics')`. In `enforce` mode (the code default) a denied plan gets 403 and a failed policy check gets 503. In other modes denials are only logged. With no published policy, the request continues.
4. `insightHandlers[network]` picks the controller. An unknown network gets 400.
5. The controller checks its ad id (and `user_id`, except TikTok and ChatGPT Ads): 401 if missing, 503 if the network service is not registered.
6. `streamInsights()` starts the event stream.

Example request:

```http
POST /api/v1/common/ads/getAdInsights
Authorization: Bearer <token>
Content-Type: application/json

{ "network": "facebook", "facebook_ad_id": 134052, "user_id": 281, "language": "en" }
```

Example stream (event order varies):

```
event: country
data: {"code":200,"data":[{"country":"India","iso":"IN"}]}

event: adDetails
data: {"code":200,"data":[{ ... }]}

event: done
data: {"code":200,"message":"All insights complete"}
```

### 3.4 `streamInsights()`

- A registry entry is `{ key, fn, payload, condition? }`. `key` becomes the event name.
- Every applicable fetcher runs at the same time, with a request built from `payload(params)`.
- One slow or failed fetcher does not block the others.

| Situation | Sent to the client |
|---|---|
| Fetcher finished | its own `code` and `data` |
| Fetcher over 15 seconds | `code: 408` under its key |
| Fetcher threw | `code: 500` under its key |
| Stream over 20 seconds | `done` with `code: 408`, then closed |
| All finished | `done` with `code: 200` |
| Client disconnected | Safety timer cleared, response ended. Running queries are not cancelled |

### 3.5 Events by network

| Network | Events |
|---|---|
| facebook | `adDetails`, `advertiserLCSData`, `advertiserCountryData`, `advertiserUserData`, `lcs`, `country`, `userData`, `outgoingLinks`, `pageDetails` (only with `platform: 15`) |
| instagram | `adDetails`, `advertiserLCSData`, `advertiserCountryData`, `lcs`, `country`, `userData`, `outgoingLinks`, `adsLibUserData` |
| youtube, linkedin, reddit | `adDetails`, `advertiserLCSData`, `advertiserCountryData`, `lcs`, `country`, `outgoingLinks` |
| quora | same as above, plus `userData` |
| pinterest, gdn, google, chatgptads | `adDetails`, `advertiserCountryData`, `country`, `outgoingLinks` |
| native | `adDetails`, `country`, `targetSite`, `adNetwork`, `redirect`, `redirectOutgoingUrls`, `advertiserCountryData` |
| tiktok | `analytics`, `lcs`, `industries`, `advertiserLCSData`, `advertiserCountryData` |
| admob | no stream |

### 3.6 Date-range API

```json
POST /api/v1/<network>/ads/getAdvertiserInsightsByDateRange

{ "post_owner_id": 3, "from_date": "2026-01-01", "to_date": "2026-06-30", "type": "country", "user_id": 281 }
```

| Section | `type` |
|---|---|
| Social Engagements | `lcs` |
| Country Analytics | `country` |
| Demographics | `user` |

Supported types differ by network; see section 6 of `ANALYTICS_API_ALL_PLATFORMS.md`. The
frontend treats HTTP 400 as "no data" and throws on other error statuses.

### 3.7 AI data shown in the modal

| Section | Written by | Read by |
|---|---|---|
| AI Creative Score | `POST /common/creative-score/store`, to the ad's Elasticsearch document (YouTube, GDN, Native, Facebook, Instagram) | `adDetails` |
| AI Insights | `POST /common/ai-meta` and `/ai-meta/bulk` | `getAdCategory` |
| Target Audience | `store-bahaviour-data` and the interest/behaviour crons | `adDetails` |

---

## 4. Error handling

| Case | What the user sees |
|---|---|
| Invalid id in the URL | 404 screen, no API call |
| `adDetails` failed | 404 screen (see 7, item 3) |
| One section failed | That section is empty or hidden |
| HTTP 401, 403, 429 or 5xx before the stream | Loading ends with no message; card data stays (see 7, item 2) |
| AI-Meta or targeting failed | That section is hidden |
| Date range has no data | "No data found" in that section |

---

## 5. Tracking

| When | Sent | Destination |
|---|---|---|
| Opened from a card, or by previous/next | `page_view` with path `/<network>/adanalytics` | GA4 |
| Opened from a card, or by previous/next | `ad_action` with `action_name: ad_analytics` | GA4 |
| Opened from a card, or by previous/next | `showAnalytics` with ad id and network | Internal activity log |
| Opened from a URL or Back/Forward | `page_view` only | GA4 |
| Blocked by login or plan inside `openAnalyticsModal` | `feature_blocked` | GA4 |
| Keywords Explorer clicked (Google) | `google_ad_analytics_keyword_explorer` | GA4 |
| Advertiser profile clicked (Google) | `google_ad_analytics_view_advertiser_profile` | GA4 |

- The GA4 page view uses a fixed path so the ad id is not sent as the page location.
- `showAnalytics` writes `show_analytics.ad_id` to the `user_activities` index. ChatGPT Ads is stored as `Chatgpt`.
- The admin summary counts documents with `show_analytics.ad_id` and labels them "Analytics Model" (`admin_user_activity/controllers/userActivitySearchController.js`). URL opens are therefore not counted.

---

## 6. Adding to the modal

**A new section**

1. Write the fetcher: `async (req, db, logger)` returning `{ code, message, data }`.
2. Add it to the network's `INSIGHT_REGISTRY`.
3. Add its key to both state objects in `useAdInsights.js`.
4. Create the component in `components/modals/analytics/` and render it in `AnalyticsModal.jsx`.
5. Handle three states: `null` (loading), empty (no data), and data.

**A new network**

1. Backend: follow "Adding a network" in `ANALYTICS_API_ALL_PLATFORMS.md`.
2. `useAdInsights.js`: add the id field to `NETWORK_AD_ID_FIELD`. A missing entry silently falls back to `facebook_ad_id`.
3. `App.jsx`: add the network to `validNetworks`, which is repeated in the initial state and the `popstate` handler.
4. `api.js`: add it to `PLATFORM_ROUTE_MAP`. A missing entry falls back to Facebook.
5. `AnalyticsModal.jsx`: check the network lists that control sections.
6. `AnalyticsHeader.jsx` and `googleAnalytics.js`: add the display name.

**Tests**

| Area | Location |
|---|---|
| Modal and sections | `new-ui-react/tests/components/modals/AnalyticsModalPlatform.test.jsx` and `.../modals/analytics/` |
| Hook | `new-ui-react/tests/hooks/useAdInsights.test.jsx` |
| Stream | `pas_node_api/tests/services/common/helpers/sseHelper.test.mjs` |
| Network controllers | `pas_node_api/tests/services/common/controllers/*CommonInsightsController.test.mjs` (none for ChatGPT Ads) |
| Fetchers | `pas_node_api/tests/services/<net>/controllers/adInsightsController.test.mjs` (none for ChatGPT Ads) |

---

## 7. Known issues

Found by reading the code. None were reproduced at runtime, and none are fixed here.

1. **Token can be stale.** `useAdInsights.js` reads the token once when the module loads. A login without a page reload keeps the old value; `getAuthToken()` inside the effect would avoid this.
2. **HTTP errors are silent.** When the main request fails, the hook only ends loading. There is no message for 403 or 429, and no shared 401 handling.
3. **Not-found can be missed for ChatGPT Ads and AdMob.** The hook records the internal id, but the modal compares it with `ad.id`. From a card these can differ, so the 404 screen does not show.
4. **Any `adDetails` failure looks like "not found".** A timeout (408) or server error (500) shows the 404 screen when the ids match.
5. **Custom plans use two different checks.** Opening checks `intelligence.competitive`; rendering and the API check `legacy.advanced_ad_analytics`. With only the first, history and tracking change but no modal appears, unless the calling page blocks it earlier.
6. **Date-range API has no plan check** for networks other than ChatGPT Ads; a valid JWT is enough. It is also outside the rate limiter.
7. **`getAdCategory` and `store-bahaviour-data` have no route authentication**, although the browser calls both. The second one writes to Elasticsearch.
8. **`pageDetails` is never requested by the modal**, because the hook does not send `platform`.
9. **Instagram ad-level chart dates.** The backend sends Unix seconds, but `transformAdLcs` converts seconds only for YouTube and Reddit, so dates would plot in 1970.
10. **Facebook Demographics on first open.** A newly calculated `userData` is a JSON string, which `Demographics` cannot read, so ad level shows no data until the cached object is returned.
11. **Facebook age percentages use random numbers** when first calculated, and are then cached. See section 4.5 of `ANALYTICS_API_ALL_PLATFORMS.md`.
12. **Target Audience uses `ad.id`**, and the user's JWT is sent from the browser to a separate targeting service.
13. **`analytics/AdDetails.jsx` is not imported** by the application. The modal builds its own Ad Details rows.
14. **Older documents are out of date for ChatGPT Ads:** `ANALYTICS_API_ALL_PLATFORMS.md` (section 3) and `CHATGPTADS_ANALYTICS_API.md` say it has no `outgoingLinks` event. The code now sends one, read from `chatgptads_ad_landers`.
