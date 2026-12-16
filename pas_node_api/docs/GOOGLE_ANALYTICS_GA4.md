# Google Analytics (GA4) — Tracking Reference

> How PowerAdSpy's React app (`new-ui-react`) sends product analytics to **Google Analytics 4**: setup and rollout switch, the helper API, every event and parameter, the custom dimensions, and the privacy rules the tracking follows.
>
> GA4 is **frontend-only**. `pas_node_api` does not send anything to GA. The backend's only link is `GET /auth/plan-access`, which the frontend calls to resolve `plan_tier`.

---

## Table of contents
1. [Files](#1-files)
2. [Setup & configuration](#2-setup--configuration)
3. [Rollout switch (`GOOGLE_GA4_ENABLED`)](#3-rollout-switch-google_ga4_enabled)
4. [Helper API (`utils/googleAnalytics.js`)](#4-helper-api-utilsgoogleanalyticsjs)
5. [Common parameters on every event](#5-common-parameters-on-every-event)
6. [Event catalogue](#6-event-catalogue)
7. [Page views](#7-page-views)
8. [User property: `plan_tier`](#8-user-property-plan_tier)
9. [Privacy rules](#9-privacy-rules)
10. [GA4 admin setup (custom dimensions)](#10-ga4-admin-setup-custom-dimensions)
11. [Adding a new event](#11-adding-a-new-event)
12. [Testing & debugging](#12-testing--debugging)
13. [Known quirks](#13-known-quirks)

---

## 1. Files

| File | Role |
|---|---|
| `new-ui-react/index.html` | Loads `gtag.js` (only when rollout allows); `send_page_view: false` |
| `new-ui-react/.env` | `GOOGLE_TAG_ID`, `GOOGLE_GA4_ENABLED` |
| `new-ui-react/vite.config.js` | `envPrefix: ['VITE_', 'GOOGLE_']` — exposes `GOOGLE_*` to the HTML and `import.meta.env` |
| `new-ui-react/src/utils/googleAnalytics.js` | All GA4 helpers — the only module that calls `window.gtag` |
| `new-ui-react/src/hooks/useSDUI.js` | `filter_applied` events (sidebar, quick filters, AI filters) |
| `new-ui-react/src/hooks/useAuth.jsx` | Syncs the `plan_tier` user property on login / auth reset |
| `new-ui-react/tests/utils/googleAnalytics.test.js` | Unit tests for the helpers |

Call sites: `App.jsx`, `AdCard.jsx`, `AdDetailModal.jsx`, `AdFilterBar.jsx`, `AdGrid.jsx`, `MasonryCard.jsx`, `AllProjects.jsx`, `MembersManager.jsx`, `KeywordsExplorerPage.jsx`, `Header.jsx`, `MarketTrends.jsx`, `AnalyticsModal.jsx`, `OnboardingModal.jsx`.

---

## 2. Setup & configuration

| Variable | Example | Purpose |
|---|---|---|
| `GOOGLE_TAG_ID` | `G-DJTT1JW7DJ` | GA4 measurement ID. Empty → GA never loads. |
| `GOOGLE_GA4_ENABLED` | `local` / `dev` / `prod` / empty | Where GA runs (see §3) |

Both are build-time values. Vite substitutes `%GOOGLE_TAG_ID%` / `%GOOGLE_GA4_ENABLED%` in `index.html`, and `import.meta.env.GOOGLE_GA4_ENABLED` in JS, so **a change needs a rebuild**.

Boot sequence in `index.html`:
1. Work out the runtime environment from `window.location.hostname`.
2. Decide `enabled` from the rollout value, and store it in `window.__POWERADSPY_GA4_ENABLED__`.
3. If enabled and a tag ID is set: create `dataLayer` and `gtag`, call `gtag('config', tagId, { send_page_view: false })`, then inject `https://www.googletagmanager.com/gtag/js?id=…` (async).

---

## 3. Rollout switch (`GOOGLE_GA4_ENABLED`)

Runtime environment from the hostname (`resolveGa4RuntimeEnvironment`):

| Hostname | Environment |
|---|---|
| `localhost`, `127.0.0.1`, `::1` | `local` |
| contains `dev`, `staging`, `test` or `qa` | `dev` |
| anything else | `prod` |

| `GOOGLE_GA4_ENABLED` | local | dev | prod |
|---|:-:|:-:|:-:|
| `prod` | ✅ | ✅ | ✅ |
| `dev` | ✅ | ✅ | ❌ |
| `local` | ✅ | ❌ | ❌ |
| empty / anything else | ❌ | ❌ | ❌ |

The same logic runs in `index.html` (to load the script) and in `isGa4Enabled()` (to gate each call), so they cannot disagree. Every helper is a **no-op returning `false`** when GA is disabled or `window.gtag` is missing (ad-blocker, tests).

---

## 4. Helper API (`utils/googleAnalytics.js`)

| Function | Fires | Use for |
|---|---|---|
| `trackAdAction(actionName, details)` | event **`ad_action`** with `action_name = actionName` | Anything done **to an ad** (open, copy, download, hide, favourite, CTA, analytics) |
| `trackProductEvent(eventName, details)` | event **`<eventName>`** | Product features (search, filters, sort, projects, competitors, market trends, onboarding, errors) |
| `trackAnalyticsPageView(network)` | `page_view` for `/<network>/adanalytics` + persistent `gtag('set')` | Opening the Ad Analytics modal |
| `trackGuestRoutePageView(pathname)` | `page_view` for `/guest/GuestPage` or `/share/LandingPage` | Guest / share entry routes |
| `syncGa4PlanTierUserProperty()` | `gtag('set','user_properties',{plan_tier})` | After plan access resolves, and on auth reset |
| `getCallToActionEventName(platform)` | — | `fb_call_to_action_clicked`, `insta_…`, `youtube_…`, `chatgpt_…` |
| `getNetworkContext(networks)` | — | `{ network, network_scope }` |
| `getFilterCountBucket(filters)` | — | `0`, `1_2`, `3_5`, `6_plus` |
| `classifyError(err)` | — | `timeout`, `server_error`, `client_error`, `network_error`, `invalid_response` |
| `resolveAuthenticationState()` | — | `authenticated`, `guest`, `public` |
| `resolvePlanTier()` | — | normalised plan name or `free` |

`trackAdAction` and `trackProductEvent` are `async`, because they await `resolvePlanTier()`. Callers do not await them.

CTA platform prefixes: `facebook→fb`, `instagram→insta`, `youtube`, `google`, `gdn`, `native`, `linkedin`, `reddit`, `quora`, `pinterest`, `tiktok`, `chatgptads→chatgpt`. Any other platform uses its raw name.

---

## 5. Common parameters on every event

Added automatically by the helpers:

| Param | Values | Added by |
|---|---|---|
| `auth_state` | `authenticated` / `guest` / `public` | both helpers |
| `plan_tier` | e.g. `palladium`, `basic_2026`, `free`, `unknown` | both helpers |
| `action_name` | the action | `trackAdAction` |
| `network`, `platform` | lower-case platform (forced equal) | `trackAdAction` |

Conventional parameters supplied by callers:

| Param | Meaning | Example values |
|---|---|---|
| `entry_point` | Where in the UI | `header`, `ad_card`, `ad_detail_modal`, `saved_ads`, `dashboard`, `network_tab`, `sort_dropdown`, `sidebar`, `filter_bar`, `quick_filters`, `ai_filter_modal`, `projects`, `profile_menu`, `ad_analytics_modal` |
| `feature_name` | Feature | `ad_search`, `ad_filters`, `ad_sorting`, `ad_details`, `ad_hiding`, `advertiser_hiding`, `saved_ads`, `ad_link`, `ad_download`, `ad_export`, `original_ad`, `call_to_action`, `ad_analytics`, `network_selection`, `dashboard_sharing`, `competitor_*`, `keyword_explorer` |
| `request_context` | Flow | `search`, `ad_open`, `analytics`, `export`, `network_tab`, `project` |
| `network_scope` | How many networks | `single`, `multiple`, `all` |
| `filter_count_bucket` | Active filter count | `0`, `1_2`, `3_5`, `6_plus` |
| `error_type` | On `feature_error` | see `classifyError` |
| `blocked_reason` | On `feature_blocked` | `login_required`, `plan_restricted` |

---

## 6. Event catalogue

### 6.1 `ad_action` events (via `trackAdAction`) — use `action_name`

| `action_name` | Where | Notes |
|---|---|---|
| `ad_viewed` | `AdGrid.jsx` | Ad opened from grid |
| `ad_analytics` | `App.jsx` | Ad Analytics opened (`request_context: analytics`) |
| `copied` | `AdCard.jsx`, `MasonryCard.jsx`, `AdDetailModal.jsx` | Ad link copied |
| `download_ad` | `MasonryCard.jsx`, `AdDetailModal.jsx` | |
| `show_original` / `view_original` | `AdDetailModal.jsx` | Original ad |
| `<prefix>_call_to_action_clicked` | `AdDetailModal.jsx` | Per-platform name |
| `hide_ad` / `unhide_ad` | `App.jsx` | |
| `hide_advertiser` / `unhide_advertiser` | `App.jsx` | |
| `favorite_added` / `favorite_removed` | `App.jsx` | |
| `export_ads` | `App.jsx` | Dashboard export, with `filter_count_bucket` |
| `share_option` | `Header.jsx` | Dashboard sharing |
| `google_ad_analytics_keyword_explorer` | `AnalyticsModal.jsx` | |
| `google_ad_analytics_view_advertiser_profile` | `AnalyticsModal.jsx` | |

### 6.2 Product events (via `trackProductEvent`)

| Event | Where | Key params |
|---|---|---|
| `search_submitted` | `App.jsx` | `search_mode` (`standard`/`ai`), `search_type` (`keyword`, `advertiser`, `domain`, …), `filter_count_bucket`, network context |
| `filter_applied` | `useSDUI.js`, `App.jsx` | `filter_name`, optional `filter_values` (see §6.3) |
| `sort_applied` | `AdFilterBar.jsx` | `sort_name` (e.g. `ad_seen_date`), `sort_label`, `sort_direction` (`asc`/`desc`), `sort_direction_label`, `sort_option` (`ad_seen_date_desc`) |
| `network_selected` | `App.jsx` | network context, `entry_point: network_tab` |
| `feature_blocked` | `App.jsx` | `blocked_reason`, `feature_name` |
| `feature_error` | several | `error_type`, `feature_name` |
| `feature_completed` | `App.jsx` | `feature_name: ad_export` |
| `profile_menu_click` | `Header.jsx` | `action_name`: `book_a_demo`, `whatsapp`, `watch_tutorials`, `share_twitter` |
| `keyword_explorer` | `KeywordsExplorerPage.jsx` | `action_name`: `keyword_searched`, `import_csv`, `explore_entire_db` |
| `market_trend` | `MarketTrends.jsx` | `action_name`: `all`, `advertiser_compare`, `country_filter_applied`, `date_filter_custom_date`, `export_csv`, `downloaded_raising_categories`, `downlaoded_top_movers` |
| `onboarding_filters` | `OnboardingModal.jsx` | `onboarding_filters` (`categories:N|countries:N|competitors:N`), `categories_count`, `countries_count`, `competitors_count` |
| `project_recent_activity_selected` | `App.jsx` | `filter_name: project_recent_activity_<period>` |
| `competitors_generated` | `AllProjects.jsx` | `generate_competitors: success` |
| `competitor_gen_with_country` | `AllProjects.jsx` | |
| `competitor_added` / `competitor_deleted` | `AllProjects.jsx` | |
| `competitors_compared` | `AllProjects.jsx` | `compare_competetiors: success` |
| `competitors_exported` | `AllProjects.jsx` | |
| `monitoring_status_changed` | `AllProjects.jsx` | |
| `project_deleted` | `AllProjects.jsx` | |
| `project_member_added` | `MembersManager.jsx` | |

### 6.3 `filter_applied` naming

Built in `trackAppliedFilter()` (`useSDUI.js`), **debounced per filter** so dragging a slider sends one hit:

```
filter_name = <platform>_<filter label>[_<value1>_<value2>…]
```

- `<platform>`: `all`, a short code for one platform (`fb`, `ig`, `yt`, `google`, `gdn`, `native`, `linkedin`, `reddit`, `quora`, `pinterest`, `tiktok`, `admob`), or the selected networks joined with `_`.
- `<filter label>`: the SDUI label normalised to `snake_case` (e.g. `affiliate_network`, `ecommerce_platform`, `ctr`).
- Values are appended (and also sent as `filter_values`) only for value-bearing filters such as Ad Type and Sorting.
- **Exception:** Google Transparency "Platform" always uses `<platform>_<label>_transparency_subnetwork`, and the chosen option goes only in `filter_values`.
- **AI filters** use fixed names: `AI_Filter_ad_Type`, `AI_Filter_Intent`, `AI_Filter_Hook`, `AI_Filter_Offer_type`, `AI_Filter_Offering_type`, `AI_Filter_Colors`, `AI_Filter_Category` (category and sub-category share one).
- **Projects country filter:** `project_country_<label>`, with `filter_values` = comma-joined country names.

Examples: `fb_affiliate_network`, `all_ecommerce_platform`, `tiktok_ctr`, `all_ad_type_video`.

---

## 7. Page views

Automatic page views are **off** (`send_page_view: false`). This is a single-page app, and the raw URL often contains an ID (`/facebook/134052`, `/pinterest/07184…`). Page views are sent explicitly with clean paths:

| Trigger | `page_path` | `page_title` |
|---|---|---|
| Ad Analytics modal opened (`App.jsx`) | `/<network>/adanalytics` | `Ad Analytics for <Platform>` |
| Guest link `/guest/<token>` | `/guest/GuestPage` | `Guest Page` |
| Share link `/share/<token>` | `/share/LandingPage` | `Shared Landing Page` |

Both helpers call `gtag('set', { page_path, page_location, page_title })` **before** the `page_view` event. `set` persists, so every later event on that page inherits the clean location rather than the ID-bearing `document.location`.

---

## 8. User property: `plan_tier`

`syncGa4PlanTierUserProperty()` registers `plan_tier` as a **user property**, so GA4 stamps it on every event, including automatic ones (`session_start`, `scroll`, …). It is called from `useAuth.jsx` once plan access resolves and on auth reset.

Resolution (`resolvePlanTier()`):
1. Not authenticated (guest / share / anonymous) → `free`, with no request.
2. Authenticated → `GET /auth/plan-access` (`fetchPlanAccess`), **every call, no cache**, using `planTier`.
3. On failure → `userSubscriptionType` / `planTier` from `localStorage.authUser`.
4. Otherwise → `free`.

Normalisation: trim, lower-case, non-alphanumerics → `_` (`"Basic (2026)"` → `basic_2026`). A purely numeric value is a plan **id**, so it is reported as `unknown` and never sent.

`authenticated` requires an `authToken` in `localStorage` that is **not** the build-time `VITE_PAS_API_TOKEN` (a dev/back-end fallback, not a visitor login).

---

## 9. Privacy rules

| Rule | How |
|---|---|
| No ad / advertiser IDs in URLs | `send_page_view: false` + clean `page_path` via `gtag('set')` |
| No guest/share access tokens | `/guest/<token>` → `/guest/GuestPage` before any event fires |
| No plan IDs | Numeric plan values → `unknown` |
| No user identity | No `user_id`, email or name is sent; only `auth_state` and `plan_tier` |
| Low cardinality | Filter counts bucketed; errors classified into 5 types |
| Fails closed | Disabled env, missing tag ID or blocked script → every helper is a no-op |

When adding events, do not put IDs, emails, search keywords from logged-in users' private projects, or raw URLs in parameters.

---

## 10. GA4 admin setup (custom dimensions)

GA4 only reports custom parameters that are registered as custom dimensions (**Admin → Custom definitions**).

| Scope | Dimension |
|---|---|
| User | `plan_tier` |
| Event | `action_name`, `network`, `platform`, `network_scope`, `entry_point`, `feature_name`, `request_context`, `auth_state`, `plan_tier`, `filter_name`, `filter_values`, `filter_count_bucket`, `search_mode`, `search_type`, `sort_name`, `sort_option`, `sort_direction`, `error_type`, `blocked_reason` |
| Event (optional) | `sort_label`, `sort_direction_label`, `onboarding_filters`, `categories_count`, `countries_count`, `competitors_count` |

Suggested key events: `search_submitted`, `export_ads` (`ad_action` + `action_name`), `competitors_generated`, `project_member_added`.

---

## 11. Adding a new event

1. Decide on the helper: `trackAdAction` for an action on one ad, `trackProductEvent` for a feature.
2. Use a `snake_case` name. For ad actions, reuse `ad_action` with a new `action_name` rather than creating an event.
3. Pass the conventional params (`entry_point`, `feature_name`, `request_context`, plus `...getNetworkContext(networks)` when networks matter).
4. On failure paths, fire `feature_error` with `error_type: classifyError(err)`.
5. Fire **after** success, not on click, for actions that can fail (hide, favourite, export).
6. Do not await the call in UI handlers.
7. Register any new parameter as a custom dimension in GA4.
8. Add or extend a test in `tests/utils/googleAnalytics.test.js` if you add a helper.

---

## 12. Testing & debugging

- **Unit tests:** `new-ui-react/tests/utils/googleAnalytics.test.js` covers `trackAdAction` (including the gtag-missing no-op), network-scope normalisation, the numeric plan-id guard, error classification, `trackAnalyticsPageView`, and rollout gating. It does **not** yet cover CTA names, `trackGuestRoutePageView` or `syncGa4PlanTierUserProperty`.
- **Local:** set `GOOGLE_GA4_ENABLED=local` and a `GOOGLE_TAG_ID`, rebuild, then use GA4 **DebugView** (with the Google Analytics Debugger extension) or check `window.dataLayer` in the console.
- **Check gating:** `window.__POWERADSPY_GA4_ENABLED__` shows what `index.html` decided.
- **Network tab:** look for requests to `google-analytics.com/g/collect`. `en=` is the event name; `ep.*` are event params; `up.plan_tier` is the user property.

---

## 13. Known quirks

1. **Typos in live names** — `downlaoded_top_movers` (market_trend action) and `compare_competetiors` (param on `competitors_compared`). Renaming would split historical GA data, so treat them as fixed names (or rename together with a GA4 dimension/report update).
2. **`/auth/plan-access` is called on every event** for logged-in users (no cache, by design). On chatty screens this adds one API call per event.
3. **`show_original` vs `view_original`** are two different buttons in `AdDetailModal.jsx`.
4. **AdMob** has no CTA prefix, so it would report `admob_call_to_action_clicked` via the fallback.
5. **Build-time config** — changing `GOOGLE_GA4_ENABLED` or `GOOGLE_TAG_ID` needs a rebuild and redeploy.
