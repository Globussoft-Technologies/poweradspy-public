import React, { useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback } from "react";
import { createPortal } from "react-dom";

// Hooks & Services
import { useSDUI } from "./hooks/useSDUI";
import { findCategoryOptions } from "./utils/categoryTaxonomy";
import { findCountryOptions, labelsToCountryCodes } from "./utils/countryFilter";
import {
  isAdAnalyticsAllowed,
  isAdsSearchAccessReady,
  isKeywordAnalyticsAllowed,
  isPlanNetworkAllowed,
  normalizePlanNetwork,
  resolveAdsSearchAllowedNetworks,
  resolveProjectsAccess,
} from "./utils/planEntitlement";
import { getDashboardAdNavigation } from "./utils/dashboardAdNavigation";
import { classifyError, getFilterCountBucket, getNetworkContext, trackAdAction, trackAnalyticsPageView, trackGuestRoutePageView, trackProductEvent } from "./utils/googleAnalytics";

import { useInstalledMobile } from "./hooks/useInstalledMobile";
import { useAuth } from "./hooks/useAuth";
import {
  fetchAds,
  fetchAdsForExport,
  buildAuditPrompt,
  buildCampaignPrompt,
  fetchGemini,
  fetchHiddenAndFavourites,
  hideAds,
  unHideAds,
  fetchLandingAd,
  guestSearchAds,
  publicSearchAds,
  advertiserLandingSearchAds,
  fetchPlanAccess,
  fetchKeywordExplorerAccess,
  saveKeywordSearch,
  shouldHideAdForBlockedMedia,
  trackEvent,
} from "./services/api";
import { useGuest } from "./hooks/useGuest";
import { GuestProvider } from "./hooks/useGuest";
import { planAiSearch } from "./services/aiSearchService";
import { mapArgsToFilters, normalizeAiSearchArgs } from "./services/aiSearchMapper";
import { getAiFilterKeys, getAiFilterOptionLabels, resolveActiveAiQuickFilterPreset } from "./utils/aiQuickFilterPresets";
import {
  formatPlanningUnsupportedMessage,
  findNextExecutablePlanningTier,
  getPlanningNote,
  getPlanningOutcome,
  getPlanningQuickFilterId,
  getPlanningSummary,
  getPlanningSuggestions,
  getPlanningTier,
  getPlanningUnsupported,
  hasExplicitPlanningSubject,
  hasExplicitNetworkSelection,
  hasExecutableMappedSearch,
  formatSearchFailureMessage,
} from "./utils/aiSearchPlanning";
import { useAiSearchHealth } from "./hooks/useAiSearchHealth";
import { ADS_PAGE_SIZE, resolvePaginationState } from "./utils/adsPagination";
import { verifyAiExpectations } from "./utils/aiSearchVerification";
import { Check, X, Loader2, Info } from "lucide-react";
import { useSelector, useDispatch } from 'react-redux';
import { useLocation, useNavigate } from 'react-router-dom';
import { Routes, Route } from 'react-router-dom';
import { setActivePage, setShowSavedAdsPage, setShowMySpacePage, setShowProfilePage, setProfileTab, setSidebarOpen, setSearchQuery, setSearchList, setAiPrompt, setSearchIn, setExactSearch, setActiveTab, setSpecificPlatforms, openModal, closeModal } from './store/uiSlice';
import { resolveSearchTerms } from './utils/searchLists';
import { AI_FAILED_PROMPT_RELOAD_KEY } from './store/store';
import { useBrowserHistoryState, coalesceNextHistoryWrite } from './hooks/useBrowserHistoryState';
import { ADMOB_FRONTEND_ENABLED } from './constants';

// Components
import Header from "./components/layout/Header";
import Sidebar from "./components/layout/Sidebar";
import BottomNav from "./components/layout/BottomNav";
import AdGrid from "./components/ads/AdGrid";
import { resolveActiveSortLabel } from "./components/ads/AdFilterBar";
import AIAnalysisModal from "./components/modals/AIAnalysisModal";
import CampaignModal from "./components/modals/CampaignModal";
import PricingModal from "./components/modals/PricingModal";
import OnboardingModal from "./components/modals/OnboardingModal";
import AnalyticsModal from "./components/modals/AnalyticsModal.jsx";
import KeywordExplorerModal from "./components/modals/KeywordExplorerModal.jsx";
import KeywordsExplorerPage from "./components/keywords-explorer/KeywordsExplorerPage.jsx";
import AdvertiserProfileModal from "./components/modals/AdvertiserProfileModal.jsx";
import AllProjects from "./components/all-projects/AllProjects";
// SharedAdView no longer used — /share routes now use dashboard UI via GuestProvider
import SavedAdsPage from "./components/ads/SavedAdsPage";
import MySpacePage from "./components/myspace/MySpacePage";
import ProfilePage from "./components/profile/ProfilePage";
import RecreateModal from "./components/modals/RecreateModal";
import { useActiveRecreateJobs } from "./hooks/useActiveRecreateJobs";
import { useImageGenCredits } from "./hooks/useImageGenCredits";
import MarketTrends, { fetchMarketTrendsAccess } from "./components/MarketTrends";
import LockedFeaturePreview from "./components/shared/LockedFeaturePreview";

// Market Trends is gated twice: the build-time env flag AND a per-user server
// allow-list (config.intelligence.allowedUserIds), probed via /access.
const INTEL_ENV_ON = import.meta.env.VITE_ENABLE_INTELLIGENCE_FEATURE === "true";

const markFailedAiPromptForReload = () => {
  try { sessionStorage.setItem(AI_FAILED_PROMPT_RELOAD_KEY, '1'); } catch {}
};

const clearFailedAiPromptReloadMarker = () => {
  try { sessionStorage.removeItem(AI_FAILED_PROMPT_RELOAD_KEY); } catch {}
};

// Keywords Explorer and the Google competitive-intel entry points are controlled
// by the same build-time env gate. Turning this off hides the nav item, page,
// analytics buttons, and modal entry points related to keyword explorer.
// The backend routes are separately gated by KEYWORD_EXPLORER_ENABLED so the
// APIs stay inert too. Default OFF (opt-in).
const KEYWORD_EXPLORER_ON = import.meta.env.VITE_ENABLE_KEYWORD_EXPLORER === "true";
const GOOGLE_INTEL_ON = KEYWORD_EXPLORER_ON;

// Search crawl-status banner ("Showing what we have — our crawler is still checking...").
// Opt-out (default ON, matching current shipped behavior) so this only ever needs a flip
// to "false" to kill the banner without a code change/deploy.
const SEARCH_CRAWL_BANNER_ON = import.meta.env.VITE_ENABLE_SEARCH_CRAWL_BANNER !== "false";

// Who sees the "No ads yet — we're crawling" / "Showing what we have" banners (the
// frontend half of the first-ad push feature). VITE_SEARCH_CRAWL_ALL_USERS not
// "false" (default) = everyone; "false" = only VITE_SEARCH_CRAWL_ALLOWED_USER_IDS
// (comma-separated). Keep in sync with the backend's keywordSearch.notify.allUsers /
// allowedUserIds, which decides who actually gets the push.
const SEARCH_CRAWL_ALL_USERS = import.meta.env.VITE_SEARCH_CRAWL_ALL_USERS !== "false";
const SEARCH_CRAWL_ALLOWED_USER_IDS = String(import.meta.env.VITE_SEARCH_CRAWL_ALLOWED_USER_IDS || "")
  .split(",").map((s) => s.trim()).filter(Boolean);
const isSearchCrawlAllowedUser = (userId) =>
  SEARCH_CRAWL_ALL_USERS || (userId !== "" && userId != null && SEARCH_CRAWL_ALLOWED_USER_IDS.includes(String(userId)));

const SAVED_HIDDEN_SNAPSHOT_KEY = 'pas.savedHiddenAdSnapshots.v1';
const MAX_SAVED_HIDDEN_SNAPSHOTS = 120;

const canUseSavedHiddenSnapshotStorage = () =>
  typeof window !== 'undefined' &&
  typeof window.sessionStorage !== 'undefined';

const getSavedHiddenSnapshotKey = (ad) => {
  const network = String(ad?.network || '').toLowerCase().trim();
  const adId = String(ad?.adId || ad?.id || '').trim();
  if (!network || !adId) return '';
  return `${network}:${adId}`;
};

const pruneSavedHiddenSnapshotStore = (store) => {
  const entries = Object.entries(store);
  if (entries.length <= MAX_SAVED_HIDDEN_SNAPSHOTS) return store;
  entries.sort((a, b) => (b[1]?.ts || 0) - (a[1]?.ts || 0));
  return Object.fromEntries(entries.slice(0, MAX_SAVED_HIDDEN_SNAPSHOTS));
};

import ChatbotWidget from "./components/shared/ChatbotWidget";
import NotificationPermissionPrompt from "./components/layout/NotificationPermissionPrompt";
import InstallAppPrompt from "./components/layout/InstallAppPrompt";
import UnsubscribePage from "./components/UnsubscribePage";

const USE_SAMPLE_DATA = false;

const isAdsSearchNetworkAllowed = (allowedNetworks, network) =>
  (ADMOB_FRONTEND_ENABLED && normalizePlanNetwork(network) === 'admob') ||
  isPlanNetworkAllowed(allowedNetworks, network);

// Maps API body keys (from restrictedFilters response) → SDUI filterValues keys
// Mirrors the pick() logic in api.js so we can clear the right SDUI state entries
const RESTRICTED_BODY_KEY_TO_SDUI_IDS = {
  adBudget:      ['adBudget', 'ad_budget', 'budget', 'avg_ad_budget'],
  avgBudget:     ['adBudget', 'ad_budget', 'budget', 'avg_ad_budget'],
  adBudget_sort: ['adBudget', 'ad_budget', 'budget', 'avg_ad_budget'],
  gender:        ['gender', 'gender_filter', 'gender_selector'],
  ecommerce:     ['ecommerce', 'ecommerce_platform_filter', 'ecommerce_filter'],
  funnel:        ['funnel', 'funnel_filter'],
  // Backend sends 'lower_age' and 'upper_age' (from BODY_KEY_TO_FILTER_ID) — clear all age SDUI IDs
  lower_age:     ['age_filter', 'age', 'lower_age', 'lowerAge'],
  upper_age:     ['age_filter', 'age', 'upper_age', 'upperAge'],
  // Backend sends 'call_to_action' (body key) — not 'cta'
  call_to_action: ['cta_filter', 'cta', 'call_to_action'],
  // Ad type filter — backend body key is 'type' but SDUI stores it as 'ad_type'
  type:          ['ad_type', 'ad_types', 'type', 'adType'],
  has_ai_meta:   ['has_ai_meta'],
  ai_ad_type:    ['ai_ad_type'],
  ai_intent:     ['ai_intent'],
  ai_hook:       ['ai_hook'],
  ai_offering_type: ['ai_offering_type'],
  ai_offer_type: ['ai_offer_type'],
  ai_colors:     ['ai_colors'],
  ai_category_id: ['ai_category_id'],
  ai_subcategory_id: ['ai_subcategory_id'],
  // Category filter — clear all possible SDUI keys for category selection.
  // Parent category stored as 'adcategory' (string), child selection stored as 'subcategory'
  // (array) — both produce chips, both must be cleared.
  adcategory:    ['adcategory', 'category', 'categories', 'subcategory'],
  // Date filters — backend body keys map directly to SDUI filterValues keys
  seen_btn_sort:        ['seen_btn_sort'],
  first_seen_btn_sort:  ['first_seen_btn_sort'],
  post_date_btn_sort:   ['post_date_btn_sort'],
  domain_date_btn_sort: ['domain_date_btn_sort'],
};

const AMEMBER_LOGIN_URL =
  import.meta.env.VITE_AMEMBER_LOGIN_URL ||
  "https://app-dev.poweradspy.com/amember/member";

const AMEMBER_LOGIN_REDIRECT =
  import.meta.env.VITE_AMEMBER_LOGIN_URL ||
  "https://app-dev.poweradspy.com/amember/member";

// Check if user has a real login (not just env fallback token)
const checkIsLoggedIn = () => {
  const storedToken = localStorage.getItem('authToken');
  const envToken = import.meta.env.VITE_PAS_API_TOKEN;
  return !!storedToken && storedToken !== envToken;
};

// Check if this is a /share/{token} or /guest/{token} or /guest-landing/{token} URL
const getRouteToken = () => {
  const pathParts = window.location.pathname.split("/").filter(Boolean);
  if (pathParts.length === 1 && pathParts[0] === "guest-landing") {
    return { type: "guest-landing" };
  }
  // /facebook/landing/advertiser/{Advertiser--Name} — public SEO advertiser page
  // ("--" in the slug stands for a space, matching the sitemap URLs)
  if (
    pathParts.length === 4 &&
    pathParts[0] === "facebook" &&
    pathParts[1] === "landing" &&
    pathParts[2] === "advertiser" &&
    pathParts[3]
  ) {
    let slug = pathParts[3];
    try { slug = decodeURIComponent(slug); } catch { /* keep raw slug */ }
    const advertiser = slug.replace(/--/g, " ").replace(/\s+/g, " ").trim();
    if (advertiser) return { type: "advertiser-landing", advertiser };
  }
  if (pathParts.length === 2 && pathParts[1]) {
    if (pathParts[0] === "share") return { type: "share", token: pathParts[1] };
    if (pathParts[0] === "guest") return { type: "guest", token: pathParts[1] };
  }
  // /guest or /share without token → redirect to login
  if (pathParts.length === 1 && (pathParts[0] === "guest" || pathParts[0] === "share")) {
    return { type: "invalid" };
  }
  return null;
};

const routeToken = getRouteToken();

// In-app routes that are safe to deep-link to across a login round-trip.
// Restricting to a known allowlist avoids an open-redirect: the value is read
// back from sessionStorage after returning from the external aMember login, so
// it must never be an attacker-controlled or cross-origin destination.
const DEEP_LINK_SAFE_PATHS = new Set(['/projects', '/saved', '/myspace', '/my-space']);
const isSafeDeepLink = (p) =>
  typeof p === 'string' &&
  p.startsWith('/') &&
  !p.startsWith('//') &&
  DEEP_LINK_SAFE_PATHS.has(p.split('?')[0]);

const AppWrapper = () => {
  // Standalone public unsubscribe page (linked from every report email's footer:
  // /facebook/unsubscribe-page?email=...). Handled FIRST — before any dashboard
  // or /{network}/{adId} analytics routing — so it never gets parsed as an ad URL.
  if (/\/unsubscribe-page\/?$/.test(window.location.pathname)) {
    const _p = new URLSearchParams(window.location.search);
    // NOTE: the signed token rides as `sig`, NOT `token` — `token` collides with
    // the auth bootstrap (useAuth) which treats ?token= as a login JWT and strips
    // the query on load, wiping the email.
    return <UnsubscribePage email={_p.get("email") || ""} token={_p.get("sig") || ""} page={_p.get("page") || ""} />;
  }

  // /guest or /share without token → redirect to login
  if (routeToken?.type === "invalid") {
    window.location.href = AMEMBER_LOGIN_REDIRECT;
    return null;
  }
  if (routeToken?.type === "share") {
    return (
      <GuestProvider shareToken={routeToken.token}>
        <App />
      </GuestProvider>
    );
  }
  if (routeToken?.type === "guest") {
    return (
      <GuestProvider guestToken={routeToken.token}>
        <App />
      </GuestProvider>
    );
  }
  if (routeToken?.type === "guest-landing") {
    // Logged-in users should not see the guest landing page — redirect to dashboard
    if (checkIsLoggedIn()) {
      window.location.replace('/');
      return null;
    }
    return (
      <GuestProvider publicLanding={true}>
        <App />
      </GuestProvider>
    );
  }
  if (routeToken?.type === "advertiser-landing") {
    // Logged-in users get the full dashboard with this advertiser search applied
    if (checkIsLoggedIn()) {
      sessionStorage.setItem('guestToDashboard', JSON.stringify({
        searchQuery: routeToken.advertiser,
        searchIn: 'advertiser',
        activePlatforms: ['facebook'],
        specificPlatforms: ['facebook'],
      }));
      window.location.replace('/');
      return null;
    }
    return (
      <GuestProvider advertiserLanding={routeToken.advertiser}>
        <App />
      </GuestProvider>
    );
  }
  return <App />;
};

// Neutral placeholder shown ONLY for the brief window before an access check
// (Projects / Market Trends / Keyword Explorer) has answered — avoids flashing
// LockedFeaturePreview (or the real page) before we actually know which one
// is correct. `flex-1 h-full` matches LockedFeaturePreview's own centering fix
// (this renders as a direct flex sibling of <Sidebar>, same layout gotcha).
const PageAccessLoading = () => (
  <div className="relative flex-1 h-full flex items-center justify-center">
    <Loader2 size={22} className="animate-spin text-theme-text-muted" />
  </div>
);

const PageAccessError = ({ onRetry }) => (
  <div className="relative flex-1 h-full flex items-center justify-center px-6">
    <div className="max-w-md text-center">
      <p className="text-sm font-medium text-theme-text-primary">We couldn't verify your feature access.</p>
      <p className="mt-1 text-sm text-theme-text-muted">Your plan has not been marked as restricted. Please retry the access check.</p>
      <button
        type="button"
        onClick={onRetry}
        className="mt-4 rounded-lg bg-theme-accent px-4 py-2 text-sm font-medium text-white"
      >
        Try again
      </button>
    </div>
  </div>
);


const App = () => {
  const ui = useSelector(state => state.ui);
  const dispatch = useDispatch();
  const location = useLocation();
  const navigate = useNavigate();

  // Guest/share links carry an opaque token in the URL (/guest/{token},
  // /share/{token}). Override GA4's page_path/page_location to a clean,
  // human-readable value *before* any other event can fire on this page —
  // otherwise the token leaks into GA as the default page_location.
  useEffect(() => {
    if (location.pathname.startsWith('/guest/') || location.pathname.startsWith('/share/')) {
      trackGuestRoutePageView(location.pathname);
    }
  }, [location.pathname]);

  // ── Auth Guard ────────────────────────────────────────────────────────
  const {
    isAuthenticated,
    loading: authLoading,
    token,
    user,
    logout,
    isFilterRestricted,
    filterHasPlanEntry,
    planAccess,
    setPlanAccess,
    entitlements,
    planAccessResolved,
    canUseCapability,
    canUseCapabilityOnNetwork,
  } = useAuth();
  // AI Recreate feature set (Recreate, MySpace, Profile, credits) — config.json
  // imageGen.enabled + imageGen.allowedUserIds, via GET /api/v1/imageGen/access.
  // False → no Recreate buttons, no MySpace/Profile pages or nav entries.
  const { enabled: imageGenEnabled, accessResolved: imageGenAccessResolved } = useImageGenCredits();

  // TEMPORARY UI-only gate, layered ONLY on top of the nav tab's visibility —
  // INTEL_ENV_ON / GOOGLE_INTEL_ON and the real plan/entitlement checks below
  // (intelAccess.enabled / keywordExplorerAllowed) are completely untouched.
  // Market Trends and Keyword Explorer are switched INDEPENDENTLY, each set to:
  //   true            → visible to everyone (current default for both)
  //   false           → hidden from everyone
  //   new Set([...])  → visible only to those user IDs
  const MARKET_TRENDS_UI_ACCESS = true;
  // const MARKET_TRENDS_UI_ACCESS = new Set(['147251', '28477', '150355', '163479', '168106']); // production allow-list — uncomment to restrict
  const KEYWORD_EXPLORER_UI_ACCESS = true;
  // const KEYWORD_EXPLORER_UI_ACCESS = new Set(['147251', '28477', '150355', '163479', '168106']); // production allow-list — uncomment to restrict
  // AdMob tab/filters — same pattern, but purely a UI-only quick gate. It has
  // NO relation to plan/entitlement checks (unlike the other two above, which
  // still defer to a real backend allowed/enabled flag): whoever's ID isn't in
  // this set never sees the AdMob tab at all, full stop, regardless of plan.
  // const ADMOB_UI_ACCESS = new Set(['147251','28477', '150355', '163479', '168106']);
  const ADMOB_UI_ACCESS = true; // uncomment (and comment out the Set above) to enable AdMob for everyone
  const resolveUIAccess = (setting, userId) =>
    typeof setting === 'boolean' ? setting : setting.has(String(userId));
  const currentUserId = user?.user_id ?? user?.id ?? '';
  const intelUIEnabled = INTEL_ENV_ON && resolveUIAccess(MARKET_TRENDS_UI_ACCESS, currentUserId);
  const keywordExplorerUIEnabled = GOOGLE_INTEL_ON && resolveUIAccess(KEYWORD_EXPLORER_UI_ACCESS, currentUserId);
  const admobUIEnabled = resolveUIAccess(ADMOB_UI_ACCESS, currentUserId);

  // ── Guest Mode ────────────────────────────────────────────────────────
  const guest = useGuest();

  // ── SDUI State ───────────────────────────────────────────────────────
  const sdui = useSDUI();
  // Installed PWA on a phone: swap the sidebar nav for an app-style bottom nav.
  const isInstalledMobile = useInstalledMobile();

  // Category taxonomy (major category → subcategories) from the SDUI config.
  // Passed to AnalyticsModal so it can show ALL major categories an ad's
  // subcategory belongs to, not just the single one stored on the ad.
  const categoryOptions = useMemo(() => findCategoryOptions(sdui.config), [sdui.config]);

  // Shared restore logic — used both when a guest page has its own uiState to
  // apply directly, and when a logged-in user's shared-dashboard state was
  // handed off via sessionStorage and must be applied on the real dashboard.
  const applyRestoredDashboardState = useCallback((gs) => {
    if (!gs) return;
    if (gs.filterValues) {
      Object.entries(gs.filterValues).forEach(([key, val]) => {
        if (val != null) sdui.setFilter(key, val);
      });
    }
    if (gs.activePlatforms?.length) sdui.setActivePlatforms(gs.activePlatforms);
    if (gs.specificPlatforms?.length) dispatch(setSpecificPlatforms(gs.specificPlatforms));
    if (gs.searchQuery) dispatch(setSearchQuery(gs.searchQuery));
    if (gs.searchIn) dispatch(setSearchIn(gs.searchIn));
    if (gs.exactSearch != null) dispatch(setExactSearch(gs.exactSearch));
    if (gs.activeTab) dispatch(setActiveTab(gs.activeTab));
  }, [sdui.setFilter, sdui.setActivePlatforms, dispatch]);

  // Apply guest UI state to SDUI once loaded (true anonymous guest only —
  // an already-logged-in visitor is redirected before this ever renders).
  const guestInitApplied = useRef(false);
  useEffect(() => {
    if (guest?.uiState && !guest.loading && sdui.config && !guestInitApplied.current) {
      guestInitApplied.current = true;
      applyRestoredDashboardState(guest.uiState);
    }
  }, [guest?.uiState, guest?.loading, sdui.config, applyRestoredDashboardState]);

  // Pick up state handed off from a guest/share link — either the immediate
  // redirect for an already-logged-in visitor (useGuest.jsx), or the older
  // fallback where a logged-in user interacted with something on the guest
  // page first (guestGuard). Carries the FULL shared state (filters,
  // platforms, search), not just search fields, so it must wait for
  // sdui.config to be ready before calling sdui.setFilter/setActivePlatforms.
  const pendingGuestStateApplied = useRef(false);
  useEffect(() => {
    if (pendingGuestStateApplied.current || !sdui.config) return;
    const pending = sessionStorage.getItem('guestToDashboard');
    if (!pending) return;
    pendingGuestStateApplied.current = true;
    sessionStorage.removeItem('guestToDashboard');
    try {
      applyRestoredDashboardState(JSON.parse(pending));
    } catch {}
  }, [sdui.config, applyRestoredDashboardState]);

  // Keep the quick-filter (sort) pill highlight in sync with the actual active
  // sort. The pill highlight is driven by `activeTab`, but the real sort lives in
  // `sdui.sortBy` (filterValues.sorting). When the sort is cleared by any path —
  // most notably removing its "Ordered By: …" chip — `sortBy` empties but
  // `activeTab` would otherwise stay set, leaving the pill stuck highlighted.
  // Clearing it here un-highlights the pill whenever no sort is active.
  useEffect(() => {
    if (!sdui.sortBy && ui.activeTab) dispatch(setActiveTab(''));
  }, [sdui.sortBy, ui.activeTab, dispatch]);

  // Responsive sidebar default — only on mobile, so persisted desktop preference survives
  const sidebarInitDone = useRef(false);
  useEffect(() => {
    if (sidebarInitDone.current) return;
    sidebarInitDone.current = true;
    if (window.innerWidth < 768) dispatch(setSidebarOpen(false));
  }, [dispatch]);

  // Browser back/forward: push a history snapshot on reversible state changes;
  // restore on popstate. URL stays unchanged (Option C).
  const historySnapshot = useMemo(() => ({
    aiPrompt: ui.aiPrompt,
    searchQuery: ui.searchQuery,
    searchList: ui.searchList,
    searchIn: ui.searchIn,
    exactSearch: ui.exactSearch,
    activeTab: ui.activeTab,
    specificPlatforms: ui.specificPlatforms,
    filterValues: sdui.filterValues,
    activePlatforms: sdui.activePlatforms,
  }), [ui.aiPrompt, ui.searchQuery, ui.searchList, ui.searchIn, ui.exactSearch, ui.activeTab, ui.specificPlatforms, sdui.filterValues, sdui.activePlatforms]);

  useBrowserHistoryState(historySnapshot, (snap) => {
    if (snap.aiPrompt !== undefined) dispatch(setAiPrompt(snap.aiPrompt));
    if (snap.searchQuery !== undefined) dispatch(setSearchQuery(snap.searchQuery));
    if (snap.searchList !== undefined) dispatch(setSearchList(snap.searchList));
    if (snap.searchIn !== undefined) dispatch(setSearchIn(snap.searchIn));
    if (snap.exactSearch !== undefined) dispatch(setExactSearch(snap.exactSearch));
    if (snap.activeTab !== undefined) dispatch(setActiveTab(snap.activeTab));
    if (snap.specificPlatforms !== undefined) dispatch(setSpecificPlatforms(snap.specificPlatforms));
    if (snap.filterValues !== undefined) sdui.setAllFilters?.(snap.filterValues);
    if (snap.activePlatforms !== undefined) sdui.setActivePlatforms?.(snap.activePlatforms);
  });

  // Sync state with URL — skip on guest/share routes so we don't clobber their pathname
  useEffect(() => {
    if (location.pathname.startsWith('/guest/') || location.pathname.startsWith('/share/')) return;
    if (location.pathname === '/projects') {
      dispatch(setActivePage('projects'));
      dispatch(setShowSavedAdsPage(false));
    } else if (location.pathname === '/keywords-explorer' && keywordExplorerUIEnabled) {
      dispatch(setActivePage('keywords-explorer'));
      dispatch(setShowSavedAdsPage(false));
    } else if (location.pathname === '/saved') {
      dispatch(setActivePage('ads'));
      dispatch(setShowSavedAdsPage(true));
      dispatch(setShowMySpacePage(false));
      dispatch(setShowProfilePage(false));
    } else if (location.pathname === '/my-space' || location.pathname === '/myspace') {
      dispatch(setActivePage('ads'));
      dispatch(setShowSavedAdsPage(false));
      dispatch(setShowMySpacePage(true));
      dispatch(setShowProfilePage(false));
    } else if (location.pathname.startsWith('/profile')) {
      // /profile, /profile/account, /profile/billing, /profile/credits,
      // /profile/notifications, /profile/team — one layout, tab = URL segment.
      // Unknown/missing tab redirects to account (profile-spec.md §0).
      const PROFILE_TABS = ['credits', 'notifications'];
      const requested = location.pathname.split('/')[2];
      const tab = PROFILE_TABS.includes(requested) ? requested : 'credits';
      dispatch(setActivePage('ads'));
      dispatch(setShowSavedAdsPage(false));
      dispatch(setShowMySpacePage(false));
      dispatch(setShowProfilePage(true));
      dispatch(setProfileTab(tab));
    } else if (location.pathname === '/market-trends') {
      // Market Trends has its own URL so a reload stays on the page.
      dispatch(setActivePage('intelligence'));
      dispatch(setShowSavedAdsPage(false));
      dispatch(setShowMySpacePage(false));
      dispatch(setShowProfilePage(false));
    } else {
      dispatch(setActivePage('ads'));
      dispatch(setShowSavedAdsPage(false));
      dispatch(setShowMySpacePage(false));
      dispatch(setShowProfilePage(false));
    }
  }, [location.pathname, dispatch]);

  // Navigate based on state — skip on guest/share routes so a persisted activePage doesn't kick users to /.
  // Also skip the tick where pathname JUST changed: url-to-state (above) will dispatch the new activePage,
  // but this effect sees stale activePage + new pathname in the same tick and would navigate back — causing
  // an infinite loop on browser back/forward. Trust url-to-state to catch up on the next render.
  const lastPathnameRef = useRef(location.pathname);
  // On the very first render the URL must win, not a stale redux-persist
  // activePage. The url→state effect above adopts the path (e.g. a hard load of
  // /projects); skipping this state→URL push on mount prevents the persisted
  // page from overriding the URL — which caused both a hard-loaded /projects to
  // bounce to '/', and a returning '/' session (activePage='projects' persisted)
  // to bounce to /projects.
  //
  // Pushes only when the page STATE actually changed since the last run. A bare
  // "skip the first run" flag isn't enough: React.StrictMode re-runs mount
  // effects, and that second run still sees the stale persisted page (Ads
  // Library) before the url→state dispatch has rendered — so a reload of
  // /myspace or /profile was being pushed back to '/'.
  const navStateSigRef = useRef(null);
  const _VALID_NETWORKS = ["facebook","instagram","youtube","google","gdn","native","linkedin","reddit","quora","pinterest","tiktok","admob","chatgptads"];
  const _isAdAnalyticsUrl = (() => {
    const parts = location.pathname.split("/").filter(Boolean);
    return parts.length === 2 && _VALID_NETWORKS.includes(parts[0].toLowerCase()) && !!parts[1];
  })();
  useEffect(() => {
    const sig = [ui.activePage, ui.showSavedAdsPage, ui.showMySpacePage, ui.showProfilePage, ui.profileTab].join('|');
    const prevSig = navStateSigRef.current;
    navStateSigRef.current = sig;
    // Track the pathname on EVERY run (before the early return). Previously the
    // ref was only updated inside the guard below, so after our own
    // navigate('/projects') it stayed stale ('/'), and the next Ads Library click
    // was mistaken for a back/forward tick — URL stuck on /projects, no ads loaded.
    const pathChanged = location.pathname !== lastPathnameRef.current;
    lastPathnameRef.current = location.pathname;
    if (prevSig === null || prevSig === sig) return;
    if (location.pathname.startsWith('/guest/') || location.pathname.startsWith('/share/')) return;
    if (location.pathname.startsWith('/facebook/landing/advertiser/')) return;
    if (_isAdAnalyticsUrl) return;
    if (pathChanged) return;
    const _isSpecialRoute = location.pathname === '/guest-landing' || location.pathname.startsWith('/guest/') || location.pathname.startsWith('/share/');
    if (_isSpecialRoute) return;
    if (ui.activePage === 'projects' && location.pathname !== '/projects') {
      navigate('/projects');
    } else if (ui.activePage === 'keywords-explorer' && keywordExplorerUIEnabled && location.pathname !== '/keywords-explorer') {
      navigate('/keywords-explorer');
    } else if (ui.showSavedAdsPage && location.pathname !== '/saved') {
      navigate('/saved');
    } else if (ui.showMySpacePage && location.pathname !== '/my-space' && location.pathname !== '/myspace') {
      navigate('/myspace');
    } else if (ui.showProfilePage && location.pathname !== `/profile/${ui.profileTab}`) {
      navigate(`/profile/${ui.profileTab}`);
    } else if (ui.activePage === 'ads' && !ui.showSavedAdsPage && !ui.showMySpacePage && !ui.showProfilePage && location.pathname !== '/') {
      navigate('/');
    }
  }, [ui.activePage, ui.showSavedAdsPage, ui.showMySpacePage, ui.showProfilePage, ui.profileTab, location.pathname, navigate]);

  // ── Application State ────────────────────────────────────────────────
  const [ads, setAds] = useState([]);
  const [adsMeta, setAdsMeta] = useState({});
  const [availableNetworks, setAvailableNetworks] = useState([]);
  const [noDataMessage, setNoDataMessage] = useState(null);
  // Why the current AI prompt could not be applied. The Ads Library keeps its
  // unfiltered results visible beside it. Cleared when the prompt changes, a new
  // AI run starts, a manual search runs, or AI mode is left, not on filter changes.
  const [aiCapabilityMessage, setAiCapabilityMessage] = useState(null);
  // Planner-provided recovery prompts are transient UI state; they are not
  // search filters and must disappear when the prompt/context changes.
  const [aiSearchSuggestions, setAiSearchSuggestions] = useState([]);
  // The selected planner tier's explanation is transient UI metadata. It is
  // never copied into the Common Ads Search payload.
  const [aiSearchSummary, setAiSearchSummary] = useState("");
  const [aiSearchNote, setAiSearchNote] = useState("");
  const clearAiSearchDisplay = useCallback(() => {
    setAiSearchSuggestions([]);
    setAiSearchSummary("");
    setAiSearchNote("");
    setAiCapabilityMessage(null);
  }, []);
  const dismissAiSearchPlanContext = useCallback(() => {
    setAiSearchSummary("");
    setAiSearchNote("");
    setAiCapabilityMessage(null);
  }, []);
  const [useSample, setUseSample] = useState(USE_SAMPLE_DATA);

  const [isHeaderScrolled, setIsHeaderScrolled] = useState(false);

  // Error State
  const [error, setError] = useState(null);
  const [actionError, setActionError] = useState(null);

  // Modal State
  const [selectedAdForAI, setSelectedAdForAI] = useState(null);
  const [aiAnalysis, setAiAnalysis] = useState("");
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [campaignStrategy, setCampaignStrategy] = useState("");
  const [isGeneratingStrategy, setIsGeneratingStrategy] = useState(false);

  // Toast State
  const [toast, setToast] = useState({
    show: false,
    message: "",
    type: "success",
    position: "top",
    source: null,
  });
  const toastTimerRef = useRef(null);
  const toastSourceRef = useRef(null);
  // Tracks the (locally-owned-in-AdGrid) ad detail popup's open state, purely so the
  // crawl-status banner below can hide WHILE it's open and reappear once it closes —
  // see the banner's render condition further down.
  const [adDetailModalOpen, setAdDetailModalOpen] = useState(false);
  // The notifications dropdown deliberately does NOT reshape the crawl-status banner
  // below — the banner keeps its default position/size and the dropdown (much higher
  // z-index) simply sits on top of it. Shrinking it into the gap left of the dropdown
  // wrapped it to ~5 lines and ran it into the Quick Filters row.
  // Tracks the search bar's own suggestions/
  // categories dropdown — it renders directly under the search input, which the
  // banner's default centered position sat on top of while the dropdown was open.
  // Header measures the search bar box itself (the dropdown is exactly as wide as
  // it) and reports both its open state and its live right edge in viewport px,
  // via Header -> AutocompleteFilter's onOpenChange prop — so the banner below can
  // start exactly where the dropdown ends instead of guessing a fixed offset that
  // drifts at other sidebar/window widths.
  const [searchDropdownOpen, setSearchDropdownOpen] = useState(false);
  const [searchDropdownRightEdge, setSearchDropdownRightEdge] = useState(null);
  const handleSearchDropdownOpenChange = useCallback((isOpen, rightEdgePx) => {
    setSearchDropdownOpen(isOpen);
    setSearchDropdownRightEdge(isOpen ? rightEdgePx : null);
  }, []);
  // Same idea again for the header's credits dropdown. When it opens, the banner keeps
  // the left edge it has in its DEFAULT position (bannerDefaultLeftRef, refreshed by a
  // layout effect next to the banner only while no dropdown is reshaping it), and its
  // right edge is cut off just short of the
  // dropdown's left edge reported by Header. Both reset to null on close, returning
  // the banner to its default position/width.
  const searchBannerRef = useRef(null);
  const bannerDefaultLeftRef = useRef(null);
  const [creditsDropdownLeftEdge, setCreditsDropdownLeftEdge] = useState(null);
  const [bannerLeftWhileCreditsOpen, setBannerLeftWhileCreditsOpen] = useState(null);
  const handleCreditsOpenChange = useCallback((isOpen, dropdownLeftPx) => {
    if (isOpen && dropdownLeftPx != null && bannerDefaultLeftRef.current != null) {
      setBannerLeftWhileCreditsOpen(bannerDefaultLeftRef.current);
      setCreditsDropdownLeftEdge(dropdownLeftPx);
    } else {
      setBannerLeftWhileCreditsOpen(null);
      setCreditsDropdownLeftEdge(null);
    }
  }, []);
  const creditsShrinkBanner =
    creditsDropdownLeftEdge != null && bannerLeftWhileCreditsOpen != null;
  const headerDropdownShrink = creditsShrinkBanner
    ? { dropdownLeft: creditsDropdownLeftEdge, bannerLeft: bannerLeftWhileCreditsOpen }
    : null;
  // Notifications dropdown: the crawl-status banner is hidden while it's open (the
  // panel would otherwise cover it) and comes back when it closes — see
  // searchBannerVisible. Header reports open/close via onNotifOpenChange.
  const [notifPanelOpen, setNotifPanelOpen] = useState(false);
  // Records the banner's default left edge — only while it sits in its default
  // position (no search/credits dropdown open) AND its slide-in
  // animation has finished: the animate-in keyframes override the transform, so
  // mid-animation the -translate-x-1/2 centering isn't applied yet and the measured
  // left would be half the banner's width too far right.
  const recordBannerDefaultLeft = useCallback(() => {
    const el = searchBannerRef.current;
    if (!el) return;
    if (el.getAnimations?.().some((a) => a.playState === 'running')) return;
    bannerDefaultLeftRef.current = el.getBoundingClientRect().left;
  }, []);
  // No deps on purpose — re-measured after every render.
  useLayoutEffect(() => {
    if (searchDropdownOpen || headerDropdownShrink) return;
    recordBannerDefaultLeft();
  });
  const showToast = useCallback((
    message,
    type = "success",
    durationMs = 3000,
    position = "top",
    source = null,
  ) => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastSourceRef.current = source;
    setToast({ show: true, message, type, position, source });
    if (Number.isFinite(durationMs) && durationMs > 0) {
      toastTimerRef.current = setTimeout(
        () => {
          toastSourceRef.current = null;
          setToast({
            show: false,
            message: "",
            type: "success",
            position: "top",
            source: null,
          });
        },
        durationMs,
      );
    }
  }, []);
  const dismissAiToast = useCallback(() => {
    if (toastSourceRef.current !== "ai-search") return;
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = null;
    toastSourceRef.current = null;
    setToast({
      show: false,
      message: "",
      type: "success",
      position: "top",
      source: null,
    });
  }, []);
  // The crawl-status banner ("your search is underway" / "Showing what we have" /
  // "No ads yet") used to be a `source: 'search'` entry in the generic `toast`
  // state above, shown/updated imperatively from several places (handleSearch's
  // submit-time spinner, saveKeywordSearch's async callback, a couple of
  // reactive-sync effects added to chase races between them). That kept losing
  // races — entry points that fire several other state changes ahead of
  // handleSearch in the same click (Market Trends' onDrill, Projects' competitor
  // platform clicks, ...) could end up with the banner stuck on stale text, or
  // never shown at all if its one triggering showToast() call got lost. It's
  // rendered as its own independent block below instead (see `searchBannerVisible`/
  // `searchBannerMessage`), computed fresh every render straight from
  // ui.searchQuery/ads/loadingMore — nothing left to race or lose.
  const onAdsDashboardPage = ui.activePage === 'ads' && !ui.showSavedAdsPage;
  const hasActiveSearchQuery = String(ui.searchQuery || '').trim().length > 0;

  // Landing State (from URL)
  const [landingAd, setLandingAd] = useState(() => {
    const pathParts = window.location.pathname.split("/").filter(Boolean);
    const validNetworks = [
      "facebook",
      "instagram",
      "youtube",
      "google",
      "gdn",
      "native",
      "linkedin",
      "reddit",
      "quora",
      "pinterest",
      "tiktok",
      "admob",
    ];

    // Pattern: /{network}/landing/ad_id/{adId} — landing page ad viewer only
    if (
      pathParts.length === 4 &&
      pathParts[1] === "landing" &&
      pathParts[2] === "ad_id"
    ) {
      const [network, , , adId] = pathParts;
      if (validNetworks.includes(network.toLowerCase()) && adId) {
        return { id: adId, network: network.toLowerCase(), _fromUrl: true };
      }
    }

    return null;
  });
  const [selectedAdForAnalytics, setSelectedAdForAnalytics] = useState(() => {
    const pathParts = window.location.pathname.split("/").filter(Boolean);
    const validNetworks = [
      "facebook", "instagram", "youtube", "google", "gdn", "native",
      "linkedin", "reddit", "quora", "pinterest", "tiktok",
      "admob",
      "chatgptads",
    ];
    if (pathParts.length === 2) {
      const [network, adId] = pathParts;
      if (validNetworks.includes(network.toLowerCase()) && adId) {
        return { id: adId, network: network.toLowerCase(), _fromUrl: true };
      }
    }
    return null;
  });
  const [analyticsNavigationContext, setAnalyticsNavigationContext] = useState(null);
  // Carousel navigation adds Analytics URL entries; the close button must
  // unwind those entries while ordinary browser Back can still step through them.
  const analyticsHistoryOpenRef = useRef(false);
  const analyticsCloseRequestedRef = useRef(false);

  // Bumped to tell AdGrid to dismiss its (locally-owned) AdDetailModal when a
  // parent-level navigation jumps to the Ads Library out from under it.
  const [closeDetailSignal, setCloseDetailSignal] = useState(0);

  const openAnalyticsModal = (ad, navigationContext = null) => {
    const adNetwork = normalizePlanNetwork(ad?.network || ad?.platform || ad?.badgeNetwork);
    const analyticsAllowed = isCustomPlan && entitlements && adNetwork
      ? canUseCapabilityOnNetwork('intelligence.competitive', adNetwork)
      : hasAdAnalyticsAccess;
    if (ad && (guest?.isRestricted || ((entitlements || planAccess) && !analyticsAllowed))) {
      const network = String(ad.network || ad.platform || 'all').toLowerCase();
      trackProductEvent('feature_blocked', {
        blocked_reason: guest?.isRestricted ? 'login_required' : 'plan_restricted',
        entry_point: location.pathname === '/saved' ? 'saved_ads' : 'ad_card',
        feature_name: 'ad_analytics',
        network,
        network_scope: network === 'all' ? 'all' : 'single',
        request_context: 'analytics',
      });
      if (guest?.isRestricted) {
        guest?.showGuestWarning?.("Please login to view ad analytics");
      } else {
        dispatch(openModal('isPricingModalOpen'));
      }
      return;
    }
    if (ad) {
      const network = ad.network || ad.platform || "instagram";
      // YouTube DISPLAY ads surfaced under GDN show /youtube/<id> in the URL
      // (not /gdn/<id>), while the history state keeps the real network ('youtube')
      // so in-session back/forward still loads the insights from the right source.
      const urlNetwork = (network === 'youtube' && ad.badgeNetwork === 'gdn') ? 'youtube' : (ad.badgeNetwork || network);
      const id = ad.internalId ?? ad.adId ?? ad.id;
      analyticsHistoryOpenRef.current = true;
      analyticsCloseRequestedRef.current = false;
      window.history.pushState(
        { adModal: true, network, id },
        "",
        `/${urlNetwork}/${id}`,
      );
      trackAnalyticsPageView(urlNetwork);
      trackAdAction('ad_analytics', {
        entry_point: location.pathname === '/saved' ? 'saved_ads' : 'ad_card',
        feature_name: 'ad_analytics',
        network: String(network).toLowerCase(),
        network_scope: 'single',
        platform: String(network).toLowerCase(),
        request_context: 'analytics',
      });
      trackEvent('showAnalytics', { ad_id: id, network });
    }
    setAnalyticsNavigationContext(navigationContext);
    setSelectedAdForAnalytics(ad);
  };

  const closeAnalyticsModal = ({ preserveHistory = false } = {}) => {
    if (preserveHistory) {
      // Feature navigation keeps Analytics in browser history so Back can return to it.
      window.history.pushState(null, "", "/");
      analyticsHistoryOpenRef.current = false;
      analyticsCloseRequestedRef.current = false;
      setSelectedAdForAnalytics(null);
      setAnalyticsNavigationContext(null);
      return;
    }

    if (analyticsCloseRequestedRef.current) return;

    if (analyticsHistoryOpenRef.current || window.history.state?.adModal) {
      analyticsHistoryOpenRef.current = true;
      analyticsCloseRequestedRef.current = true;
      window.history.back();
      return;
    }

    // A directly opened Analytics URL has no app-created modal entry to pop.
    window.history.replaceState(window.history.state, "", "/");
    analyticsHistoryOpenRef.current = false;
    setSelectedAdForAnalytics(null);
    setAnalyticsNavigationContext(null);
  };

  // ─── Google competitive-intelligence modals (Keyword Explorer / Advertiser
  // Profile). These stack above the analytics modal and cross-link to each
  // other. State is just the lookup key; the modal fetches its own data.
  const [keywordExplorer, setKeywordExplorer] = useState(null); // keyword string
  const [advertiserProfile, setAdvertiserProfile] = useState(null); // { postOwnerId?, advertiserName? }
  // Ad Analytics and Google Competitive Intelligence are separate controls.
  // Keep their gates independent so enabling the analytics modal in Plan
  // Control does not accidentally unlock Google intelligence APIs (or vice
  // versa).
  const hasAdAnalyticsAccess = isAdAnalyticsAllowed(entitlements, planAccess);
  const hasCompetitiveIntelligenceAccess = entitlements
    ? canUseCapability('intelligence.competitive')
    : hasAdAnalyticsAccess;
  const hasKeywordAnalyticsAccess = isKeywordAnalyticsAllowed(entitlements, planAccess);
  const canAccessIntel = () => {
    if (guest?.isRestricted) {
      if (guest?.isPublicLanding) {
        dispatch(openModal('isPricingModalOpen'));
      } else {
        guest?.showGuestWarning?.("Please login to view advertiser/domain intelligence");
      }
      return false;
    }
    if (!entitlements && !planAccess) return false;
    if (!hasCompetitiveIntelligenceAccess) {
      dispatch(openModal('isPricingModalOpen'));
      return false;
    }
    return true;
  };
  const openKeywordExplorer = (keyword) => {
    if (!(keywordExplorerUIEnabled && keywordExplorerAllowed)) return;
    if (!keyword) return;
    if (guest?.isRestricted) {
      if (guest?.isPublicLanding) {
        dispatch(openModal('isPricingModalOpen'));
      } else {
        guest?.showGuestWarning?.("Please login to use Keyword Explorer");
      }
      return;
    }
    if (!hasKeywordAnalyticsAccess) {
      dispatch(openModal('isPricingModalOpen'));
      return;
    }
    setKeywordExplorer(String(keyword));
  };
  // A keyword clicked inside Advertiser Profile must close the parent modal
  // before opening the explorer drawer; otherwise the drawer remains mounted
  // behind the profile and is revealed unexpectedly when the profile closes.
  const handleProfileKeyword = (keyword) => {
    setAdvertiserProfile(null);
    openKeywordExplorer(keyword);
  };
  const openKeywordsExplorerPage = () => {
    // Always navigate when the feature is globally live — same "not a hard removal"
    // pattern as Market Trends (onPageChange('intelligence') above): the page body
    // decides real content vs. locked preview based on keywordExplorerAllowed.
    if (!keywordExplorerUIEnabled) return;
    if (guest?.isRestricted) {
      showUpgradeOrLoginPrompt("Please login to use Keyword Explorer");
      return;
    }
    setKeywordExplorer(null);
    setAdvertiserProfile(null);
    if (selectedAdForAnalytics) closeAnalyticsModal({ preserveHistory: true });
    dispatch(setActivePage('keywords-explorer'));
  };
  const openAdvertiserProfile = (arg) => {
    if (!(keywordExplorerUIEnabled && keywordExplorerAllowed)) return;
    const next = typeof arg === "string" ? { advertiserName: arg } : arg;
    if (!next || !(next.postOwnerId || next.advertiserName)) return;
    if (!canAccessIntel()) return;
    setAdvertiserProfile(next);
  };

  useEffect(() => {
    const onPopState = (e) => {
      const pathParts = window.location.pathname.split("/").filter(Boolean);
      const validNetworks = [
        "facebook",
        "instagram",
        "youtube",
        "google",
        "gdn",
        "native",
        "linkedin",
        "reddit",
        "quora",
        "pinterest",
        "tiktok",
        "admob",
        "chatgptads",
      ];
      const isAnalyticsPath =
        pathParts.length === 2 &&
        validNetworks.includes(pathParts[0].toLowerCase()) &&
        Boolean(pathParts[1]);

      if (analyticsCloseRequestedRef.current) {
        if (
          e.state?.adModal ||
          (analyticsHistoryOpenRef.current && isAnalyticsPath)
        ) {
          window.history.back();
          return;
        }
        analyticsCloseRequestedRef.current = false;
        analyticsHistoryOpenRef.current = false;
      }

      // Pattern 1: /{network}/{adId}
      if (isAnalyticsPath) {
        const [network, adId] = pathParts;
        // Prefer the real network stored in history state — for YouTube DISPLAY
        // ads the URL shows 'gdn' but insights must load from 'youtube'.
        const realNetwork = (e.state?.network || network).toLowerCase();
        analyticsHistoryOpenRef.current =
          Boolean(e.state?.adModal) || analyticsHistoryOpenRef.current;
        setSelectedAdForAnalytics({
          id: adId,
          network: realNetwork,
          _fromUrl: true,
        });
        return;
      }

      // Pattern 2: /{network}/landing/ad_id/{adId}
      if (
        pathParts.length === 4 &&
        pathParts[1] === "landing" &&
        pathParts[2] === "ad_id"
      ) {
        const [network, , , adId] = pathParts;
        if (validNetworks.includes(network.toLowerCase()) && adId) {
          analyticsHistoryOpenRef.current = false;
          setLandingAd({
            id: adId,
            network: network.toLowerCase(),
            _fromUrl: true,
          });
          setSelectedAdForAnalytics(null);
          setAnalyticsNavigationContext(null);
          return;
        }
      }
      analyticsHistoryOpenRef.current = false;
      analyticsCloseRequestedRef.current = false;
      setLandingAd(null);
      setSelectedAdForAnalytics(null);
      setAnalyticsNavigationContext(null);
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  // A deep link, page refresh, or browser Back/Forward can open the analytics
  // modal straight from the URL (e.g. /quora/124725) without going through
  // openAnalyticsModal(), so trackAnalyticsPageView() never ran and GA4 keeps
  // the raw, ID-bearing URL as page_location for every subsequent event. Fire
  // the clean /{network}/adanalytics page view for those URL-driven opens too.
  // Gated on _fromUrl so the click path (which already calls it) isn't doubled.
  useEffect(() => {
    if (selectedAdForAnalytics?._fromUrl && selectedAdForAnalytics.network) {
      trackAnalyticsPageView(selectedAdForAnalytics.network);
    }
  }, [
    selectedAdForAnalytics?._fromUrl,
    selectedAdForAnalytics?.id,
    selectedAdForAnalytics?.network,
  ]);

  // Sync SDUI platform with URL network if landing directly on an ad
  useEffect(() => {
    if (landingAd?._fromUrl && sdui.activePlatforms.length > 0) {
      const net = landingAd.network;
      if (!sdui.activePlatforms.includes(net)) {
        sdui.setActivePlatforms([net]);
      }
    }
  }, [sdui.activePlatforms, landingAd, sdui.setActivePlatforms]);

  // Re-fetch plan access with the current network whenever specificPlatforms changes.
  // This covers: initial load (redux-persist restores platforms without handlePlatformClick firing)
  // and real-time platform switching.
  const selectedPlanAccessNetwork = ui.specificPlatforms.length === 1
    ? ui.specificPlatforms[0]
    : ui.specificPlatforms.length > 1
      ? ui.specificPlatforms
      : 'all';
  const selectedPlanAccessNetworkKey = Array.isArray(selectedPlanAccessNetwork)
    ? [...selectedPlanAccessNetwork].sort().join(',')
    : selectedPlanAccessNetwork;
  const [resolvedPlanAccessNetworkKey, setResolvedPlanAccessNetworkKey] = useState(null);
  const planNetworkAccessReady =
    !token ||
    (planAccessResolved && resolvedPlanAccessNetworkKey === selectedPlanAccessNetworkKey);
  useEffect(() => {
    if (!token) {
      setResolvedPlanAccessNetworkKey(null);
      return;
    }
    if (!planAccessResolved || resolvedPlanAccessNetworkKey === selectedPlanAccessNetworkKey) return;
    // AuthProvider has already loaded the unscoped "all" response during
    // bootstrap. App only owns subsequent platform-specific transitions.
    if (resolvedPlanAccessNetworkKey === null && selectedPlanAccessNetworkKey === 'all') {
      setResolvedPlanAccessNetworkKey('all');
      return;
    }
    let active = true;
    fetchPlanAccess(selectedPlanAccessNetwork)
      .then(data => { if (active && data) setPlanAccess(data); })
      .catch(() => {})
      .finally(() => { if (active) setResolvedPlanAccessNetworkKey(selectedPlanAccessNetworkKey); });
    return () => { active = false; };
  }, [
    token,
    planAccessResolved,
    resolvedPlanAccessNetworkKey,
    selectedPlanAccessNetwork,
    selectedPlanAccessNetworkKey,
    setPlanAccess,
  ]);

  // Intelligence access — the NAV TAB shows whenever the env flag is on (PRD FR-17:
  // "not a hard removal"); per-plan access (intelAccess.enabled) only decides whether
  // clicking it renders the real MarketTrends page or a locked-preview upsell.
  // `resolved` starts false so a page refresh/direct-load on the intelligence tab
  // doesn't flash LockedFeaturePreview for the brief window before this fetch
  // answers — the page renders a neutral loading state instead until resolved.
  const [intelAccess, setIntelAccess] = useState({ enabled: false, stage: 'beta', networks: null, resolved: false, error: false });
  const [intelAccessAttempt, setIntelAccessAttempt] = useState(0);
  // Market Trends is kept mounted (not remounted every page switch, see the
  // render below) once the user has visited it at least once this session —
  // gated on an actual visit, not just on access being enabled, so an account
  // that has Market Trends but never opens the tab doesn't pay for its
  // background data fetches on every page load.
  const [hasVisitedMarketTrends, setHasVisitedMarketTrends] = useState(false);
  useEffect(() => {
    if (ui.activePage === 'intelligence') setHasVisitedMarketTrends(true);
  }, [ui.activePage]);
  useEffect(() => {
    if (!intelUIEnabled || !token) { setIntelAccess({ enabled: false, stage: 'beta', networks: null, resolved: true, error: false }); return; }
    setIntelAccess((previous) => ({ ...previous, resolved: false, error: false }));
    fetchMarketTrendsAccess()
      .then((r) => setIntelAccess({ ...r, resolved: true, error: false }))
      .catch(() => setIntelAccess({ enabled: false, stage: 'beta', networks: null, resolved: true, error: true }));
  }, [token, intelAccessAttempt]);

  // Keywords Explorer access is resolved server-side from the user override OR
  // plan entitlement. `keywordExplorerResolved` prevents a refresh flash, while
  // request failures get a retry state rather than a false subscription modal.
  const [keywordExplorerAllowed, setKeywordExplorerAllowed] = useState(false);
  const [keywordExplorerResolved, setKeywordExplorerResolved] = useState(false);
  const [keywordExplorerAccessError, setKeywordExplorerAccessError] = useState(false);
  const [keywordExplorerAccessAttempt, setKeywordExplorerAccessAttempt] = useState(0);
  useEffect(() => {
    if (!keywordExplorerUIEnabled || !token) { setKeywordExplorerAllowed(false); setKeywordExplorerResolved(true); setKeywordExplorerAccessError(false); return; }
    setKeywordExplorerResolved(false);
    setKeywordExplorerAccessError(false);
    fetchKeywordExplorerAccess()
      .then((v) => { setKeywordExplorerAllowed(v); setKeywordExplorerResolved(true); })
      .catch(() => { setKeywordExplorerAllowed(false); setKeywordExplorerResolved(true); setKeywordExplorerAccessError(true); });
  }, [token, keywordExplorerAccessAttempt]);

  const filterKey = useMemo(
    () => JSON.stringify(sdui.filterValues),
    [sdui.filterValues],
  );
  const platformKey = useMemo(
    () => sdui.activePlatforms.join(","),
    [sdui.activePlatforms],
  );

  // ── Shared Platform/Sort Logic ──────────────────────────────────────
  const platformsDoc = sdui.config?.navbar?.find((d) => d._id === "platforms");
  const platformFilter = platformsDoc?.filters?.[0];
  const planAllowedPlatforms = useMemo(
    () => resolveAdsSearchAllowedNetworks(entitlements, planAccess),
    [entitlements, planAccess],
  );
  const isCustomPlan = planAccess?.isCustomPlan === true || entitlements?.planStatus === 'custom';
  const isCurrentPlanNetworkAllowed = (network) =>
    isCustomPlan
      ? isPlanNetworkAllowed(planAllowedPlatforms, network)
      : isAdsSearchNetworkAllowed(planAllowedPlatforms, network);
  const getPlanScopedAiNetworks = useCallback((networks) => {
    const candidates = Array.isArray(networks) ? networks : [];
    if (!Array.isArray(planAllowedPlatforms)) return candidates;

    // DS full_payload.network can contain the unrestricted network vocabulary.
    // Keep AI's visible selection aligned with the same plan boundary used by
    // the normal Ads Library request instead of highlighting unsearched tabs.
    return candidates.filter((network) => (
      isCustomPlan
        ? isPlanNetworkAllowed(planAllowedPlatforms, network)
        : isAdsSearchNetworkAllowed(planAllowedPlatforms, network)
    ));
  }, [isCustomPlan, planAllowedPlatforms]);
  const adsAllowedPlatforms = useMemo(() => {
    if (isCustomPlan || !Array.isArray(planAllowedPlatforms) || !ADMOB_FRONTEND_ENABLED) {
      return planAllowedPlatforms;
    }
    if (planAllowedPlatforms.some((network) => normalizePlanNetwork(network) === 'admob')) {
      return planAllowedPlatforms;
    }
    return [...planAllowedPlatforms, 'admob'];
  }, [isCustomPlan, planAllowedPlatforms]);
  const planAllowedPlatformKey = Array.isArray(planAllowedPlatforms)
    ? planAllowedPlatforms.join(',')
    : 'unresolved';
  // `null` explicitly means that neither unified entitlements nor the legacy
  // plan response has supplied an authoritative network list yet. Authenticated
  // searches must fail closed during that window; treating null as "all" sends
  // temporary all-network payloads that the backend correctly rejects with 403.
  const adsSearchAccessReady = isAdsSearchAccessReady(
    isAuthenticated,
    guest?.isGuest,
    planAllowedPlatforms,
  );
  const platformOptions = useMemo(() => {
    const opts = platformFilter?.options || [];
    let allOpts;
    if (
      opts.length === 0 ||
      opts.some((o) => (o.value || "").toLowerCase() === "tiktok")
    )
      allOpts = opts;
    else
      allOpts = [...opts, { value: "tiktok", label: "TT", icon_url: null }];

    // Quick UI-only gate (ADMOB_UI_ACCESS above) — drop the tab entirely for
    // everyone not on the list. allPlatformValues (below) derives from this
    // list, so "All" and the sidebar's platform-applicability filters never
    // see 'admob' either — no plan/entitlement code touched.
    if (!admobUIEnabled) {
      allOpts = allOpts.filter(
        (o) => String(o.value ?? o.label ?? '').toLowerCase() !== 'admob'
      );
    }

    // ChatGPT Ads tab — only for users whose allowed platforms include it (the
    // backend's chatgptads.allowedUserIds testing gate strips it for everyone else).
    // The admin SDUI platform_selector owns the option once it is configured there;
    // until then it is placed right after AdMob so the tab is reachable.
    const isChatgptOpt = (o) => String(o.value ?? o.label ?? '').toLowerCase() === 'chatgptads';
    const chatgptAllowed = Array.isArray(planAllowedPlatforms) &&
      planAllowedPlatforms.some((network) => normalizePlanNetwork(network) === 'chatgptads');
    if (!chatgptAllowed) {
      allOpts = allOpts.filter((o) => !isChatgptOpt(o));
    } else if (!allOpts.some(isChatgptOpt)) {
      const chatgptOpt = { value: 'chatgptads', label: 'GPT', icon_url: null };
      const admobIndex = allOpts.findIndex(
        (o) => String(o.value ?? o.label ?? '').toLowerCase() === 'admob'
      );
      allOpts = admobIndex === -1
        ? [...allOpts, chatgptOpt]
        : [...allOpts.slice(0, admobIndex + 1), chatgptOpt, ...allOpts.slice(admobIndex + 1)];
    }

    return allOpts;
  }, [platformFilter, admobUIEnabled, planAllowedPlatforms]);

  const sortingDoc = sdui.config?.navbar?.find((d) => d._id === "sorting");
  const sortFilter = sortingDoc?.filters?.[0];
  const sortTabs = useMemo(() => {
    const directions = (id, descendingLabel, ascendingLabel) => [
      { _id: `${id}_desc`, label: descendingLabel, value: "desc", rank: 1 },
      { _id: `${id}_asc`, label: ascendingLabel, value: "asc", rank: 2 },
    ];
    const fallback = [
      ["Ad Seen Date", "-created_at", "Newest First", "Oldest First"],
      ["Impressions", "impressions", "High to Low", "Low to High"],
      ["Popularity", "popularity_score", "High to Low", "Low to High"],
      ["Ad Running Days", "-running_days", "Longest Running", "Shortest Running"],
      ["Domain Registration Date", "-domain_reg_date", "Newest First", "Oldest First"],
    ].map(([label, value, descendingLabel, ascendingLabel], index) => ({
      label,
      value,
      sub_options: directions(`sort_${index}`, descendingLabel, ascendingLabel),
    }));

    if (!sortingDoc) return fallback;
    if (!sortFilter || !sdui.shouldShowFilter(sortFilter)) return [];

    const visibleOptions = (sortFilter.options || []).filter((option) => sdui.shouldShowOption(option));
    if (visibleOptions.length > 0) return visibleOptions;
    return [];
  }, [sortingDoc, sortFilter, sdui.shouldShowFilter, sdui.shouldShowOption]);

  useEffect(() => {
    if (sortTabs.length > 0) return;
    if (sdui.sortBy) sdui.setSortBy("");
    if (sdui.sortDirection !== "desc") sdui.setSortDirection?.("desc");
    if (ui.activeTab) dispatch(setActiveTab(""));
  }, [dispatch, sdui.sortBy, sdui.sortDirection, sdui.setSortBy, sdui.setSortDirection, sortTabs.length, ui.activeTab]);

  // activeTab is transient UI state, while sorting is persisted by useSDUI.
  // Rebuild the selected label from the persisted value after refresh so the
  // toolbar and inline sort buttons reflect the sort still applied to results.
  useEffect(() => {
    if (!sdui.sortBy) return;
    const restoredLabel = resolveActiveSortLabel(sortTabs, sdui.sortBy);
    if (restoredLabel && ui.activeTab !== restoredLabel) {
      dispatch(setActiveTab(restoredLabel));
    }
  }, [dispatch, sdui.sortBy, sortTabs, ui.activeTab]);

  const allPlatformValues = useMemo(() => {
    if (platformOptions.length > 0)
      return platformOptions.map((opt) => opt.value ?? opt.label);
    const platforms = [
      "facebook",
      "instagram",
      "youtube",
      "google",
      "gdn",
      "native",
      "linkedin",
      "reddit",
      "quora",
      "pinterest",
      "tiktok",
    ];
    return platforms;
  }, [platformOptions]);
  const customPlanDefaultAppliedRef = useRef('');
  const [customPlanBootstrapKey, setCustomPlanBootstrapKey] = useState('');
  const customPlanExpectedKey = isCustomPlan && Array.isArray(planAllowedPlatforms)
    ? `${user?.user_id || user?.id || 'custom'}:${planAllowedPlatforms.join(',')}`
    : '';

  // A Custom plan is purchased by network. Keep the navbar visually on "All",
  // while the effective search selection contains only invoice-purchased
  // networks. Other tabs remain visible and open pricing when clicked.
  useEffect(() => {
    // Defensive backstop: this must never fire while a shared-dashboard
    // guest's restored state is present/pending — it would silently wipe
    // filters and platform selection the guest link just applied. In the
    // common case a logged-in visitor never lingers on a guest page long
    // enough for this to matter (useGuest.jsx redirects immediately), but
    // this guard closes the race entirely if that timing ever shifts.
    if (!isAuthenticated || !planAccessResolved || !isCustomPlan || !Array.isArray(planAllowedPlatforms) || guest?.uiState || sessionStorage.getItem('guestToDashboard')) return;
    const customKey = customPlanExpectedKey;
    if (customPlanDefaultAppliedRef.current === customKey) return;
    customPlanDefaultAppliedRef.current = customKey;

    const purchasedNetworks = allPlatformValues.filter((network) =>
      isPlanNetworkAllowed(planAllowedPlatforms, network)
    );
    if (purchasedNetworks.length === 0) {
      dispatch(setSpecificPlatforms([]));
      sdui.setActivePlatforms([]);
      setCustomPlanBootstrapKey(customKey);
      dispatch(openModal('isPricingModalOpen'));
      return;
    }

    // Start inside the purchased network boundary but keep All selected. Drop
    // filters persisted by a previous account/network so the first request
    // cannot produce a false empty result.
    sdui.clearAll?.();
    dispatch(setSearchQuery(''));
    dispatch(setSearchList(null));
    dispatch(setExactSearch(false));
    dispatch(setSpecificPlatforms([]));
    sdui.setActivePlatforms(purchasedNetworks);
    // This state is committed in the same React batch as the clean filters and
    // purchased network. The search effect below waits for this exact key, so
    // it can never issue the first Custom-plan request using the previous
    // account's persisted filters or its temporary "All platforms" selection.
    setCustomPlanBootstrapKey(customKey);
  }, [
    allPlatformValues,
    customPlanExpectedKey,
    dispatch,
    guest?.uiState,
    isAuthenticated,
    isCustomPlan,
    planAccessResolved,
    planAllowedPlatformKey,
    planAllowedPlatforms,
    sdui.clearAll,
    sdui.setActivePlatforms,
    user?.id,
    user?.user_id,
  ]);

  const isAllActive = ui.specificPlatforms.length === 0;

  // Keep filter analytics aligned with the actual selected UI tab. The list
  // of active networks may be a plan-limited subset even while "All" is shown.
  useEffect(() => {
    sdui.setAnalyticsAllPlatformsSelected(isAllActive);
  }, [isAllActive, sdui.setAnalyticsAllPlatformsSelected]);

  const hasAllActivePlatforms =
    sdui.activePlatforms.length === allPlatformValues.length &&
    allPlatformValues.every((platform) => sdui.activePlatforms.includes(platform));
  const needsAllPlatformSync =
    !isCustomPlan &&
    isAuthenticated &&
    isAllActive &&
    platformOptions.length > 0 &&
    !hasAllActivePlatforms;

  // `specificPlatforms: []` is the UI's "All" state. On a fresh session,
  // useSDUI initially derives activePlatforms from selected_by_default options,
  // which can be only a subset of the navbar. That mismatch triggers a
  // platform-filtered config request even though the All tab is selected and
  // can hide filters such as Budget until the user switches tabs. Once the
  // platform options are available, keep the SDUI selection in sync with the
  // visible All state. Public/shared views restore their own platform state.
  useEffect(() => {
    if (
      !isAuthenticated ||
      isCustomPlan ||
      !isAllActive ||
      platformOptions.length === 0 ||
      landingAd?._fromUrl ||
      guest?.uiState
    ) return;

    if (!hasAllActivePlatforms) sdui.setActivePlatforms(allPlatformValues);
  }, [
    allPlatformValues,
    hasAllActivePlatforms,
    guest?.uiState,
    isAllActive,
    isAuthenticated,
    isCustomPlan,
    landingAd,
    platformOptions.length,
    sdui.activePlatforms,
    sdui.setActivePlatforms,
  ]);

  // Re-arms the keyword/advertiser/domain-search tracking ref (consumed by
  // loadAds → saveKeywordSearch) so that switching platforms while a search
  // term is already active reports the search against the newly selected
  // network(s), not just the network it was originally submitted against.
  // No-op when there's no active search term, or for guest/public sessions
  // (keyword-search storage is authenticated-users-only).
  const armKeywordSearchTrack = (query, si, selectedPlatforms) => {
    if (!query || !isAuthenticated || guest?.isGuest || _isPublicRoute) return;
    const userEmail = user?.email || '';
    const selected = selectedPlatforms || [];
    const network = selected.length === 0 ? 'all' : selected.map((p) => String(p).toLowerCase());
    const selCountries = sdui.selCountries || sdui.filterValues?.country_filter || [];
    const country = labelsToCountryCodes(selCountries, findCountryOptions(sdui.config));
    const _gtRaw = sdui.filterValues?.google_transparency_ads;
    const _gtOn = _gtRaw === true || _gtRaw === 1 || _gtRaw === 'true';
    const coversGoogle = network === 'all' || (Array.isArray(network) && network.includes('google'));
    const GT = _gtOn && coversGoogle;
    lastDailyKeywordRef.current = { query: query, si, userEmail, network, country, GT };
  };

  const handleAllClick = () => {
    if (!guest?.isPublicLanding && guestGuard("Please login to change platforms", {})) {
      trackProductEvent('feature_blocked', { blocked_reason: 'login_required', entry_point: 'network_tab', feature_name: 'network_selection', network: 'all', network_scope: 'all', request_context: 'network_tab' });
      return;
    }
    aiPlatformSelectionSourceRef.current = 'manual';
    dispatch(setSpecificPlatforms([]));
    const permitted = Array.isArray(planAllowedPlatforms)
      ? allPlatformValues.filter((network) => isCurrentPlanNetworkAllowed(network))
      : allPlatformValues;
    sdui.setActivePlatforms(permitted);
    trackProductEvent('network_selected', { entry_point: 'network_tab', feature_name: 'network_selection', network: 'all', network_scope: 'all', request_context: 'network_tab' });
    armKeywordSearchTrack(ui.searchQuery, ui.searchIn, []);
  };

  const handlePlatformClick = (platformValue) => {
    if (!guest?.isPublicLanding && guestGuard("Please login to change platforms", { platform: platformValue })) {
      trackProductEvent('feature_blocked', { blocked_reason: 'login_required', entry_point: 'network_tab', feature_name: 'network_selection', network: String(platformValue).toLowerCase(), network_scope: 'single', request_context: 'network_tab' });
      return;
    }
    const normalizedPlatform = normalizePlanNetwork(platformValue);
    if (
      Array.isArray(planAllowedPlatforms) &&
      !isCurrentPlanNetworkAllowed(normalizedPlatform)
    ) {
      trackProductEvent('feature_blocked', { blocked_reason: 'plan_restricted', entry_point: 'network_tab', feature_name: 'network_selection', network: normalizedPlatform, network_scope: 'single', request_context: 'network_tab' });
      dispatch(openModal('isPricingModalOpen'));
      return;
    }

    aiPlatformSelectionSourceRef.current = 'manual';
    let newSpecific;
    newSpecific = ui.specificPlatforms.some((p) => normalizePlanNetwork(p) === normalizedPlatform)
      ? ui.specificPlatforms.filter((p) => normalizePlanNetwork(p) !== normalizedPlatform)
      : [...ui.specificPlatforms, normalizedPlatform];

    if (newSpecific.length === 0) {
      dispatch(setSpecificPlatforms([]));
      const permitted = Array.isArray(planAllowedPlatforms)
        ? allPlatformValues.filter((network) => isCurrentPlanNetworkAllowed(network))
        : allPlatformValues;
      sdui.setActivePlatforms(permitted);
      armKeywordSearchTrack(ui.searchQuery, ui.searchIn, []);
    } else {
      // Network switches affect SDUI visibility, not selected filter state.
      // Retained unsupported filters intentionally allow an empty result set.
      dispatch(setSpecificPlatforms(newSpecific));
      sdui.setActivePlatforms(newSpecific);
      armKeywordSearchTrack(ui.searchQuery, ui.searchIn, newSpecific);
    }
    trackProductEvent('network_selected', { entry_point: 'network_tab', feature_name: 'network_selection', ...getNetworkContext(newSpecific), request_context: 'network_tab' });
  };

  
  const DATE_TYPE_TO_FILTER_KEY = {
    ad_seen: "seen_btn_sort",
    post_date: "post_date_btn_sort",
    domain_reg: "domain_date_btn_sort",
    first_seen: "first_seen_btn_sort",
  };

  const handleDateChange = (type, dates, entryPoint, forceTrack = false) => {
    if (guestGuard("Please login to change filters", {})) return;
    const filterKey = DATE_TYPE_TO_FILTER_KEY[type] || type;
    if (!dates || !dates[0] || !dates[1]) {
      sdui.setFilter(filterKey, null, entryPoint, forceTrack);
      return;
    }
    const [from, to] = dates;
    const toStartUnix = (d) => { const dt = new Date(d); return Math.floor(Date.UTC(dt.getFullYear(), dt.getMonth(), dt.getDate(), 0, 0, 0) / 1000); };
    const toEndUnix   = (d) => { const dt = new Date(d); return Math.floor(Date.UTC(dt.getFullYear(), dt.getMonth(), dt.getDate(), 23, 59, 59) / 1000); };
    sdui.setFilter(filterKey, [toEndUnix(to), toStartUnix(from)], entryPoint, forceTrack);
  };

  // ── Hidden & Favourite State ─────────────────────────────────────────
  const [hiddenAdIds, setHiddenAdIds] = useState(new Set());
  const [hiddenAdvertiserIds, setHiddenAdvertiserIds] = useState(new Set());
  const [favouriteAdIds, setFavouriteAdIds] = useState(new Set());

  const _isPublicRoute = window.location.pathname.startsWith('/guest/') || window.location.pathname.startsWith('/share/') || window.location.pathname === '/guest-landing' || window.location.pathname.startsWith('/facebook/landing/advertiser/');

  useEffect(() => {
    if (
      sdui.loading ||
      !isAuthenticated ||
      !planNetworkAccessReady ||
      !adsSearchAccessReady ||
      sdui.activePlatforms.length === 0 ||
      landingAd?._fromUrl ||
      _isPublicRoute
    ) return;
    let cancelled = false;
    const loadHidden = async () => {
      try {
        // This legacy endpoint is platform-scoped. Bound concurrency so selecting
        // "All" does not send 10+ requests in the same instant.
        const platforms = [...new Set(
          sdui.activePlatforms
            .filter((network) => isPlanNetworkAllowed(planAllowedPlatforms, network))
            .map((p) => p.toLowerCase()),
        )];
        if (platforms.length === 0) return;
        const results = [];
        let nextIndex = 0;
        const worker = async () => {
          while (!cancelled && nextIndex < platforms.length) {
            const platform = platforms[nextIndex++];
            const result = await fetchHiddenAndFavourites(platform);
            results.push({ ...result, platform });
          }
        };
        await Promise.all(Array.from({ length: Math.min(2, platforms.length) }, worker));
        if (cancelled) return;
        const allHiddenAds = new Set();
        const allHiddenAdvertisers = new Set();
        const allFavourites = new Set();
        for (const r of results) {
          const pl = r.platform;
          // String(id): matches the String()-based ad keys used everywhere
          // else (visibleAds filter, hide/unhide/favourite). AdMob's ad_id
          // column is a non-numeric string, so this must stay consistent.
          r.hiddenAdIds.forEach((id) => allHiddenAds.add(`${pl}:${String(id).trim()}`));
          r.hiddenAdvertiserIds.forEach((id) => allHiddenAdvertisers.add(`${pl}:${id}`));
          r.favouriteAdIds.forEach((id) => allFavourites.add(`${pl}:${String(id).trim()}`));
        }
        setHiddenAdIds(allHiddenAds);
        setHiddenAdvertiserIds(allHiddenAdvertisers);
        setFavouriteAdIds(allFavourites);
      } catch (err) {
        console.error("Failed to fetch hidden/favourites:", err);
      }
    };
    // Keep hidden-state fan-out out of the critical auth/config/search burst.
    const startTimer = setTimeout(loadHidden, 250);
    return () => {
      cancelled = true;
      clearTimeout(startTimer);
    };
  }, [
    platformKey,
    planAllowedPlatformKey,
    isAuthenticated,
    planNetworkAccessReady,
    adsSearchAccessReady,
    sdui.loading,
    landingAd?._fromUrl,
    _isPublicRoute,
  ]);

  const visibleAds = useMemo(() => {
    const filtered = ads.filter((ad) => {
      const platform = (ad.network || '').toLowerCase();
      // String key, not Number(): AdMob's ad_id is an alphanumeric string
      // (e.g. "Eluz2LDCFcjgxQKV"), so Number() collapsed every AdMob ad to
      // the same NaN key, matching all of them once any one was hidden.
      const adId = String(ad.adId || ad.id || '').trim();
      const ownerId = Number(ad.postOwnerId);
      if (hiddenAdIds.has(`${platform}:${adId}`)) return false;
      if (hiddenAdvertiserIds.has(`${platform}:${ownerId}`)) return false;
      if (shouldHideAdForBlockedMedia(ad)) return false;
      // The "All" tab's search request sends the network as the literal
      // 'all' sentinel and lets the backend resolve which networks that
      // covers — it never goes through platformOptions/allPlatformValues
      // (which is where ADMOB_UI_ACCESS drops admob for excluded users), so
      // an "All" search still returns admob ads from the backend for them.
      // Since this gate is UI-only by design (no backend/plan change), strip
      // those ads here at render time instead.
      if (!admobUIEnabled && platform === 'admob') return false;
      return true;
    });

    // NOTE: we deliberately do NOT re-sort here. The grid order is whatever the
    // backend returned, appended page by page. A client-side re-sort over the
    // whole accumulated list reorders already-rendered cards on every page
    // append (the masonry positions each card by its index within its column),
    // which shoved the viewport and caused the "scroll jumps back up" behaviour
    // on popularity/running-days sorts. "Newest" never re-sorted client-side and
    // never jumped — this makes the numeric sorts behave the same. The backend
    // now sorts each page (and, for popularity, excludes score-less docs via an
    // `exists` filter), so a render-time re-sort is no longer needed.
    return filtered;
  }, [ads, hiddenAdIds, hiddenAdvertiserIds, admobUIEnabled]);

  const hiddenCount = useMemo(
    () => ads.length - visibleAds.length,
    [ads.length, visibleAds.length],
  );

  const savedHiddenSnapshotsRef = useRef({});

  const readSavedHiddenSnapshots = useCallback(() => {
    if (canUseSavedHiddenSnapshotStorage()) {
      try {
        const raw = window.sessionStorage.getItem(SAVED_HIDDEN_SNAPSHOT_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object') {
            savedHiddenSnapshotsRef.current = parsed;
            return parsed;
          }
        }
      } catch {
        // Ignore storage issues and fall back to memory.
      }
    }
    return savedHiddenSnapshotsRef.current;
  }, []);

  const writeSavedHiddenSnapshots = useCallback((store) => {
    savedHiddenSnapshotsRef.current = store;
    if (!canUseSavedHiddenSnapshotStorage()) return;
    try {
      window.sessionStorage.setItem(SAVED_HIDDEN_SNAPSHOT_KEY, JSON.stringify(store));
    } catch {
      // Ignore storage issues and keep the in-memory snapshot store.
    }
  }, []);

  const rememberSavedHiddenSnapshots = useCallback((adsToRemember = []) => {
    if (!Array.isArray(adsToRemember) || adsToRemember.length === 0) return;
    const store = { ...readSavedHiddenSnapshots() };
    let changed = false;
    adsToRemember.forEach((ad, index) => {
      const key = getSavedHiddenSnapshotKey(ad);
      if (!key) return;
      store[key] = {
        ad: { ...ad },
        ts: Date.now() + index,
      };
      changed = true;
    });
    if (!changed) return;
    writeSavedHiddenSnapshots(pruneSavedHiddenSnapshotStore(store));
  }, [readSavedHiddenSnapshots, writeSavedHiddenSnapshots]);

  const resolveSavedHiddenAd = useCallback((ad) => {
    const key = getSavedHiddenSnapshotKey(ad);
    if (!key) return ad;
    const snapshot = readSavedHiddenSnapshots()[key]?.ad;
    if (!snapshot) return ad;
    return {
      ...ad,
      ...snapshot,
      network: ad?.network || snapshot.network,
      adId: ad?.adId || snapshot.adId,
      id: ad?.id || snapshot.id,
      hideType: ad?.hideType ?? snapshot.hideType,
      hiddenPostOwnerId: ad?.hiddenPostOwnerId ?? snapshot.hiddenPostOwnerId,
    };
  }, [readSavedHiddenSnapshots]);

  useEffect(() => {
    rememberSavedHiddenSnapshots(visibleAds);
  }, [visibleAds, rememberSavedHiddenSnapshots]);

  const handleHideAd = useCallback(async (ad) => {
    try {
      await hideAds({
        network: ad.network,
        adId: ad.adId,
        postOwnerId: ad.postOwnerId,
        type: 2,
      });
      const hideKey = `${(ad.network || '').toLowerCase()}:${String(ad.adId || '').trim()}`;
      setHiddenAdIds((prev) => new Set(prev).add(hideKey));
      // The backend auto-unfavourites an ad when it's hidden, so mirror that in
      // local state: drop it from favourites so the heart un-fills and it leaves
      // the Favourites section. Without this the stale heart would trigger an
      // unHide(type=3) that matches 0 rows → "Failed to update favourite" toast.
      setFavouriteAdIds((prev) => {
        if (!prev.has(hideKey)) return prev;
        const next = new Set(prev);
        next.delete(hideKey);
        return next;
      });
      rememberSavedHiddenSnapshots([ad]);
      showToast("Ad hidden successfully", "success");
      trackAdAction('hide_ad', { entry_point: 'ad_card', feature_name: 'ad_hiding', network: String(ad.network || 'unknown').toLowerCase(), network_scope: 'single', platform: String(ad.network || 'unknown').toLowerCase(), request_context: 'ad_open' });
      trackEvent('favAds', { ad_id: ad.adId, network: ad.network, hidetype: 2, post_owner_id: ad.postOwnerId ?? 'NA' });
    } catch (err) {
      trackProductEvent('feature_error', { entry_point: 'ad_card', error_type: classifyError(err), feature_name: 'ad_hiding', network: String(ad.network || 'unknown').toLowerCase(), network_scope: 'single', request_context: 'ad_open' });
      setActionError("Failed to hide ad. Please try again.");
    }
  }, [showToast]);

  // Unhide from the Hidden page — type=1 for advertiser-hidden, type=2 for ad-hidden, type=3 for favourite
  const handleUnHideAd = useCallback(async (ad) => {
    try {
      const type = ad.hideType ?? 2;
      const postOwnerId = ad.hiddenPostOwnerId ?? ad.postOwnerId;
      await unHideAds({
        network: ad.network,
        adId: ad.adId,
        postOwnerId,
        type,
      });
      const platform = (ad.network || '').toLowerCase();
      if (type === 1) {
        setHiddenAdvertiserIds((prev) => {
          const next = new Set(prev);
          next.delete(`${platform}:${Number(postOwnerId)}`);
          return next;
        });
        showToast("Advertiser unhidden successfully", "success");
      } else {
        setHiddenAdIds((prev) => {
          const next = new Set(prev);
          next.delete(`${platform}:${String(ad.adId || '').trim()}`);
          return next;
        });
        showToast("Ad unhidden successfully", "success");
      }
      trackAdAction(type === 1 ? 'unhide_advertiser' : 'unhide_ad', { entry_point: 'saved_ads', feature_name: type === 1 ? 'advertiser_hiding' : 'ad_hiding', network: String(ad.network || 'unknown').toLowerCase(), network_scope: 'single', platform: String(ad.network || 'unknown').toLowerCase(), request_context: 'ad_open' });
      trackEvent('unHide', { ad_id: ad.adId, network: ad.network, unhidetype: type, post_owner_id: postOwnerId ?? 'NA' });
    } catch (err) {
      trackProductEvent('feature_error', { entry_point: 'saved_ads', error_type: classifyError(err), feature_name: 'ad_hiding', network: String(ad.network || 'unknown').toLowerCase(), network_scope: 'single', request_context: 'ad_open' });
      showToast("Failed to unhide. Please try again.", "error");
      throw err;
    }
  }, [showToast]);

  const handleHideAdvertiser = useCallback(async (ad) => {
    try {
      await hideAds({
        network: ad.network,
        adId: ad.adId,
        postOwnerId: ad.postOwnerId,
        type: 1,
      });
      const platform = (ad.network || '').toLowerCase();
      const ownerId = Number(ad.postOwnerId);
      setHiddenAdvertiserIds((prev) => new Set(prev).add(`${platform}:${ownerId}`));
      // Hiding an advertiser unfavourites all of its ads on the backend, so mirror
      // that locally: drop every loaded ad from this advertiser out of favourites
      // so their hearts un-fill and they leave the Favourites section. Without this
      // a stale heart would trigger an unHide(type=3) that matches 0 rows →
      // "Failed to update favourite" toast.
      setFavouriteAdIds((prev) => {
        const keysToDrop = ads
          .filter((a) => (a.network || '').toLowerCase() === platform && Number(a.postOwnerId) === ownerId)
          .map((a) => `${platform}:${Number(a.adId || a.id)}`);
        if (!keysToDrop.some((k) => prev.has(k))) return prev;
        const next = new Set(prev);
        keysToDrop.forEach((k) => next.delete(k));
        return next;
      });
      rememberSavedHiddenSnapshots([ad]);
      showToast("Advertiser hidden successfully", "success");
      trackAdAction('hide_advertiser', { entry_point: 'ad_card', feature_name: 'advertiser_hiding', network: String(ad.network || 'unknown').toLowerCase(), network_scope: 'single', platform: String(ad.network || 'unknown').toLowerCase(), request_context: 'ad_open' });
      trackEvent('favAds', { ad_id: ad.adId, network: ad.network, hidetype: 1, post_owner_id: ad.postOwnerId ?? 'NA' });
    } catch (err) {
      trackProductEvent('feature_error', { entry_point: 'ad_card', error_type: classifyError(err), feature_name: 'advertiser_hiding', network: String(ad.network || 'unknown').toLowerCase(), network_scope: 'single', request_context: 'ad_open' });
      setActionError("Failed to hide advertiser. Please try again.");
    }
  }, [showToast, ads]);

  const handleToggleFavourite = useCallback(async (ad) => {
    try {
      const platform = (ad.network || '').toLowerCase();
      const favKey = `${platform}:${String(ad.adId || '').trim()}`;
      const isFavourited = favouriteAdIds.has(favKey);

      if (isFavourited) {
        await unHideAds({
          network: ad.network,
          adId: ad.adId,
          postOwnerId: ad.postOwnerId,
          type: 3,
        });
        setFavouriteAdIds((prev) => {
          const next = new Set(prev);
          next.delete(favKey);
          return next;
        });
        showToast("Removed from Saved", "success");
        trackAdAction('favorite_removed', { entry_point: location.pathname === '/saved' ? 'saved_ads' : 'ad_card', feature_name: 'saved_ads', network: platform, network_scope: 'single', platform, request_context: 'ad_open' });
        trackEvent('unHide', { ad_id: ad.adId, network: ad.network, unhidetype: 3, post_owner_id: ad.postOwnerId ?? 'NA' });
      } else {
        await hideAds({
          network: ad.network,
          adId: ad.adId,
          postOwnerId: ad.postOwnerId,
          type: 3,
        });
        setFavouriteAdIds((prev) => {
          const next = new Set(prev);
          next.add(favKey);
          return next;
        });
        rememberSavedHiddenSnapshots([ad]);
        showToast("Added to Saved", "success");
        trackAdAction('favorite_added', { entry_point: 'ad_card', feature_name: 'saved_ads', network: platform, network_scope: 'single', platform, request_context: 'ad_open' });
        trackEvent('favAds', { ad_id: ad.adId, network: ad.network, hidetype: 3, post_owner_id: ad.postOwnerId ?? 'NA' });
      }
    } catch (err) {
      trackProductEvent('feature_error', { entry_point: location.pathname === '/saved' ? 'saved_ads' : 'ad_card', error_type: classifyError(err), feature_name: 'saved_ads', network: String(ad.network || 'unknown').toLowerCase(), network_scope: 'single', request_context: 'ad_open' });
      setActionError("Failed to update saved ad. Please try again.");
    }
  }, [favouriteAdIds, showToast]);

  const [debouncedFilterKey, setDebouncedFilterKey] = useState(filterKey);
  // Mirrors Header's `aiMode` toggle so the crawl-status banner can hide the
  // moment "Ask AI" is switched on — before any AI prompt is actually submitted.
  // Seeded from the same sessionStorage key Header uses so there's no flash on reload.
  const [aiModeActive, setAiModeActive] = useState(() => {
    try { return sessionStorage.getItem("ai_search_mode") === "1"; } catch { return false; }
  });
  const handleAiModeChange = useCallback((active) => {
    setAiModeActive(active);
    if (!active) {
      // AI capability copy is only meaningful while AI mode is active. Header
      // also invokes the full AI reset when health forces a mode downgrade.
      setAiCapabilityMessage(null);
      clearAiSearchDisplay();
      dismissAiToast();
      // Keep failed-prompt cleanup defensive for any mode change that reaches
      // this callback without going through the Header reset path.
      if (aiFailedPromptRef.current) {
        clearFailedAiPromptReloadMarker();
        aiFailedPromptRef.current = false;
        dispatch(setAiPrompt(''));
      }
    }
  }, [clearAiSearchDisplay, dispatch, dismissAiToast]);
  const debounceTimer = useRef(null);
  const lastDailyKeywordRef = useRef(null);
  const projectContextRef = useRef(null);
  const [projectContextTrigger, setProjectContextTrigger] = useState(0);
  // True while the current search was opened from the All Projects section —
  // the header's "Search precisely" toggle is only offered for those searches.
  const [isProjectSearch, setIsProjectSearch] = useState(false);
  useEffect(() => {
    clearTimeout(debounceTimer.current);
    debounceTimer.current = setTimeout(
      () => setDebouncedFilterKey(filterKey),
      500,
    );
    return () => clearTimeout(debounceTimer.current);
  }, [filterKey]);

  const [page, setPage] = useState(0);
  const [hasMore, setHasMore] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [searchTrigger, setSearchTrigger] = useState(0);
  const emptyPageStreakRef = useRef(0);
  // AI execution metadata stays outside SDUI state. It is attached only to
  // Common Search diagnostics and never becomes part of the API payload.
  const aiSearchExecutionRef = useRef(null);
  // Keep the already-planned fallback tiers available to the empty state.
  // Broadening must not clear the prompt or issue another DS planning request.
  const aiBroadenSearchRef = useRef(null);
  const aiExpectationRecordsRef = useRef([]);
  const aiExpectationReportRef = useRef(null);
  const aiPaginationDiagnosticsRef = useRef(null);

  // The crawl-status banner is fully derived, not driven by any imperative
  // showToast() call — see the comment by hasActiveSearchQuery above for why.
  // Visible whenever there's a live search on the Ads Library page and no modal
  // covering it; while loading it reads as the submit-time "underway" message,
  // and the instant `loadingMore` clears (set in the fetch's own `finally`,
  // so it can't be skipped or raced) it reads off however many ads actually
  // came back — no separate state to fall out of sync with what's on screen.
  // `loadingMore` also goes true for background pagination (scrolling for more
  // pages of an already-showing search), not just a fresh page-0 search — check
  // `ads.length` first so scrolling doesn't flash the "underway" spinner icon/text
  // back on over results that are already on screen.
  const searchBannerLoading = ads.length === 0 && loadingMore;
  // 3-second minimum for the "underway" message, restarted each time a fresh
  // zero-ads load begins. Timer lives in a ref and is NOT cleared when loading
  // ends — a load finishing inside the 3s must still let the hold run out.
  const [underwayHold, setUnderwayHold] = useState(false);
  const underwayHoldTimerRef = useRef(null);
  useEffect(() => {
    if (!searchBannerLoading) return;
    setUnderwayHold(true);
    clearTimeout(underwayHoldTimerRef.current);
    underwayHoldTimerRef.current = setTimeout(() => setUnderwayHold(false), 3000);
  }, [searchBannerLoading]);
  useEffect(() => () => clearTimeout(underwayHoldTimerRef.current), []);

  // The "underway" loading message shows for every user. The two crawl-status
  // messages — "No ads yet — we're crawling" and "Showing what we have" — are the
  // new search-crawl feature (paired with the backend first-ad push), so they show
  // only for allowed users (VITE_SEARCH_CRAWL_ALL_USERS / _ALLOWED_USER_IDS).
  // Other users instead keep "underway" up while loading, for at least 3s, then
  // the banner hides. SEARCH_CRAWL_BANNER_ON additionally gates "Showing what we
  // have" (ads.length > 0) for allowed users.
  const searchCrawlAllowed = isSearchCrawlAllowedUser(currentUserId);
  const searchBannerShowUnderway = searchBannerLoading || (!searchCrawlAllowed && underwayHold);
  const searchBannerCrawlAllowed = searchBannerShowUnderway
    || (searchCrawlAllowed && (ads.length === 0 || SEARCH_CRAWL_BANNER_ON));
  const searchBannerVisible = hasActiveSearchQuery && onAdsDashboardPage && !adDetailModalOpen && !selectedAdForAnalytics && !ui.aiPrompt && !aiModeActive && !guest?.isRestricted && !searchDropdownOpen
    && !notifPanelOpen
    && searchBannerCrawlAllowed;
  const searchBannerLabel = ["keyword", "advertiser", "domain"].includes(String(ui.searchIn || '').toLowerCase())
    ? ui.searchIn
    : "keyword";
  const searchBannerMessage = searchBannerShowUnderway
    ? `Your ${searchBannerLabel} search is underway. We’re scanning for the newest matching ads.`
    : ads.length > 0
      ? "Showing what we have — our crawler is still checking for new ads. We'll notify you if anything new shows up."
      : "No ads yet for this — we're crawling now. Usually ready in 15–20 min; we'll notify you the moment new ads come in.";

  // The banner is centered on a fixed point sized to fit before the date/filter buttons; the
  // Custom Keyword button sits further left, so the banner would cover it. Measure the button and
  // cap the banner width so its right edge stays 12px clear of it (the banner stays centered).
  const [bannerAvoidMaxWidth, setBannerAvoidMaxWidth] = useState(null); // max banner width in px; null = no cap
  useEffect(() => {
    if (!searchBannerVisible) { setBannerAvoidMaxWidth(null); return undefined; } // banner hidden → remove the cap
    const measure = () => {
      const banner = searchBannerRef.current; // the search banner element
      if (!banner) return;                     // not rendered yet
      const b = banner.getBoundingClientRect(); // banner position on screen
      const centerX = b.left + b.width / 2;     // banner stays centred on this x
      let limit = null;                         // left edge of the nearest Custom Keyword button
      document.querySelectorAll('[data-custom-keyword-button]').forEach((btn) => { // every Custom Keyword button
        const r = btn.getBoundingClientRect();
        // Skip hidden copies, ones on another row, and ones left of the banner's center.
        if (!r.width || r.bottom < b.top || r.top > b.bottom || r.left <= centerX) return;
        limit = limit == null ? r.left : Math.min(limit, r.left); // keep the closest one
      });
      setBannerAvoidMaxWidth(limit == null ? null : Math.max(200, Math.floor(2 * (limit - 12 - centerX)))); // width that ends 12px before the button (min 200px)
    };
    const raf = window.requestAnimationFrame(measure); // measure after the next paint
    // The button appears only after its access check returns, which can land after the banner.
    const late = window.setTimeout(measure, 800);    // second measure for the late button
    window.addEventListener('resize', measure);       // re-measure on window resize
    return () => {                                    // cleanup on hide / message change
      window.cancelAnimationFrame(raf);
      window.clearTimeout(late);
      window.removeEventListener('resize', measure);
    };
  }, [searchBannerVisible, searchBannerMessage]); // re-run when the banner shows or its text changes

  // Fit the banner to the screen so it never covers the platform tabs. Measures the free
  // space between the platform row's right edge and the right-side controls (date / filter /
  // sort / AI analysed only) on the same row:
  // - enough room (wide desktop): the banner sits inside that gap, 12px clear on both sides;
  // - not enough room (laptop / tablet / phone browser, or the controls wrapped onto another
  //   row): the banner stays at the top, centred just below the platform row.
  // Only overrides the default spot — search/credits dropdown and installed-app placements
  // are untouched (see the style below).
  const [bannerFitStyle, setBannerFitStyle] = useState(null); // inline style override; null = default placement
  // AdGrid's in-page slot the banner is rendered into when it can't fit beside the tabs; null = floating.
  const [bannerSlotEl, setBannerSlotEl] = useState(null);
  // Layout effect (not useEffect): the first measurement runs before the browser paints, so the
  // banner never flashes in its old spot over the platform tabs on load / refresh.
  useLayoutEffect(() => {
    if (!searchBannerVisible || isInstalledMobile) { setBannerFitStyle(null); setBannerSlotEl(null); return undefined; }
    const MIN_GAP = 280; // narrowest gap (px) the banner may sit in at the top
    const startedAt = Date.now(); // when the banner appeared (for the "row never shows" fallback)
    let measureRef = null;        // set below; lets the ResizeObserver call measure
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => measureRef && measureRef()) : null;
    let retry = null;             // pending re-check while waiting for the platform row
    // Header.jsx keeps a second filter bar that is laid out but invisible (opacity 0 /
    // visibility hidden) until the page scrolls — it still has a size, so skip it explicitly.
    const isShown = (el) => {
      if (typeof el.checkVisibility === 'function') {
        return el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true, opacityProperty: true, visibilityProperty: true });
      }
      for (let n = el; n && n !== document.body; n = n.parentElement) { // fallback for older browsers
        const cs = window.getComputedStyle(n);
        if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return false;
      }
      return true;
    };
    const measure = () => {
      // First visible platform row (hidden copies have no width; invisible ones are skipped).
      const rowEl = Array.from(document.querySelectorAll('[data-platform-row]'))
        .filter(isShown)
        .find((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; });
      const row = rowEl ? rowEl.getBoundingClientRect() : null;
      if (rowEl && ro) ro.observe(rowEl); // re-measure the moment the row changes size (icons loading in)
      // Page still loading — platform row not rendered yet, or only "ALL" is in it (the platform
      // icons arrive a moment later and widen the row): keep the banner hidden instead of placing
      // it and then moving it once the row settles. Give up waiting after 1.5s (e.g. the platform
      // row is hidden on this screen) and place it anyway.
      const rowReady = !!rowEl && rowEl.childElementCount > 1;
      if (!rowReady && Date.now() - startedAt < 1500) {
        setBannerFitStyle(null); // null = invisible (see the style below)
        setBannerSlotEl(null);
        window.clearTimeout(retry);
        retry = window.setTimeout(measure, 150); // check again shortly
        return;
      }
      let gap = null; // { left, right } of the free space next to the platform row
      if (row) {
        Array.from(document.querySelectorAll('[data-filter-controls]')).filter(isShown).forEach((el) => {
          const r = el.getBoundingClientRect();
          // Only controls on the same row as the platform tabs and to their right.
          if (!r.width || r.bottom < row.top || r.top > row.bottom || r.left < row.right) return;
          if (!gap || r.left < gap.right) gap = { left: row.right, right: r.left };
        });
      }
      if (gap && gap.right - gap.left - 24 >= MIN_GAP) {
        // Right edge pinned 12px before the date/filter buttons (not the left edge after the tabs),
        // so if the tab row grows the banner only gets narrower instead of sliding sideways.
        const viewportW = document.documentElement.clientWidth;
        const next = {
          left: 'auto',
          right: `${Math.round(viewportW - gap.right + 12)}px`,
          transform: 'none',
          maxWidth: `${Math.floor(gap.right - gap.left - 24)}px`,
        };
        setBannerFitStyle((prev) => (prev && prev.right === next.right && prev.maxWidth === next.maxWidth ? prev : next));
        setBannerSlotEl(null);
        return;
      }
      // Not enough room beside the tabs: render it in the page, between the Quick Filters and
      // the Total Ads / applied-filter row (AdGrid's slot), so it pushes content down instead
      // of covering platforms, quick filters, applied filters or Total Ads.
      const slot = document.querySelector('[data-search-banner-slot]');
      if (slot) {
        setBannerSlotEl((prev) => (prev === slot ? prev : slot));
        setBannerFitStyle((prev) => (prev && prev.position === 'relative' ? prev : {
          position: 'relative', top: 'auto', left: 'auto', right: 'auto', bottom: 'auto',
          transform: 'none', width: 'auto', maxWidth: 'none', zIndex: 1,
          marginTop: '8px', marginBottom: '4px',
        }));
        return;
      }
      setBannerSlotEl(null); // slot not on the page — fall back to floating below the platform row
      // Not enough room beside the tabs: show it at the top, just below the platform row
      // (8px gap) while that row is on screen; once the row scrolls up under the header,
      // the banner stays at its usual top (87px, just below the header).
      const DEFAULT_TOP = 87;
      const topPx = row && row.bottom + 8 > DEFAULT_TOP ? Math.round(row.bottom + 8) : DEFAULT_TOP;
      const next = {
        top: `${topPx}px`,
        left: '50%',
        transform: 'translateX(-50%)',
        width: 'max-content',
        maxWidth: 'min(calc(100vw - 1.5rem), 580px)',
      };
      setBannerFitStyle((prev) => (prev && prev.top === next.top && prev.transform === next.transform ? prev : next));
    };
    measureRef = measure;
    measure();                                         // right away, before the first paint
    const raf = window.requestAnimationFrame(measure); // again after the next paint
    const poll = window.setInterval(measure, 1000);    // late layout changes (controls appearing, row moving)
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, { passive: true, capture: true }); // filter bar padding changes on scroll
    return () => {
      window.cancelAnimationFrame(raf);
      window.clearInterval(poll);
      window.clearTimeout(retry);
      if (ro) ro.disconnect();
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, { capture: true });
    };
  }, [searchBannerVisible, isInstalledMobile]);

  // Auto-open pricing modal when guest on public landing reaches the end of ads
  useEffect(() => {
    if (!hasMore && guest?.isPublicLanding && ads.length > 0) {
      dispatch(openModal('isPricingModalOpen'));
    }
  }, [hasMore, guest?.isPublicLanding, ads.length, dispatch]);

  // Clear stale cards before the browser paints the new filter context. A
  // normal effect runs after paint, which briefly let existing non-AI ads
  // receive the AI-refined card treatment while the filtered request was in
  // flight.
  useLayoutEffect(() => {
    setPage(0);
    setAds([]);
    // Clear the old count when the search/filter context changes. Without this,
    // a project redirect can briefly show the previous/meta total (for example
    // 25) before the real France+Réunion request settles (24). Page > 0 responses
    // below can still fill the count if a page-0 total is missing.
    setAdsMeta({});
    setHasMore(true);
    emptyPageStreakRef.current = 0;
    // The actual fetch (loadAds, below) is deliberately debounced ~120ms past
    // this point so a burst of rapid context changes only sends the final one.
    // Setting loadingMore here rather than waiting for that fetch to actually
    // start closes the gap where ads is already [] but nothing has flagged
    // itself as loading yet — searchBannerMessage (above) reads that gap as
    // "No ads yet, crawling" instead of the correct "search is underway"
    // spinner, which showed up as the crawl-status banner jumping briefly to
    // the wrong text right when a redirect (Market Trends, Projects, ...) lands
    // on the Ads Library, before the real fetch even starts.
    setLoadingMore(true);
  }, [
    // Use the live key for the visual reset so stale cards disappear
    // immediately; the fetch effect below still uses the debounced key.
    filterKey,
    debouncedFilterKey,
    platformKey,
    selectedPlanAccessNetworkKey,
    ui.searchQuery,
    ui.searchIn,
    ui.exactSearch,
    searchTrigger,
    landingAd?.id,
  ]);

  useEffect(() => {
    if (!actionError) return;
    const t = setTimeout(() => setActionError(null), 4000);
    return () => clearTimeout(t);
  }, [actionError]);

  const projectsAccess = resolveProjectsAccess(
    entitlements,
    planAccess,
    planAccessResolved,
  );
  const canAccessProjects = projectsAccess.allowed;

  // Only an explicit policy denial may open pricing. Loading, failed, or
  // partially migrated access responses stay on a neutral Projects state.
  useEffect(() => {
    if (ui.activePage === "projects" && projectsAccess.denied) {
      dispatch(setActivePage("ads"));
      dispatch(openModal('isPricingModalOpen'));
    }
  }, [ui.activePage, projectsAccess.denied, dispatch]);

  // Guard: block analytics modal for plans without ad_analytics access.
  // Runs regardless of how selectedAdForAnalytics was set (button, URL init, popstate, etc.)
  useEffect(() => {
    if (!selectedAdForAnalytics) return;
    if (!entitlements && !planAccess) return;
    const selectedNetwork = normalizePlanNetwork(
      selectedAdForAnalytics.network || selectedAdForAnalytics.platform || selectedAdForAnalytics.badgeNetwork
    );
    const analyticsAllowed = isCustomPlan && entitlements && selectedNetwork
      ? canUseCapabilityOnNetwork('intelligence.competitive', selectedNetwork)
      : hasAdAnalyticsAccess;
    if (!analyticsAllowed) {
      setSelectedAdForAnalytics(null);
      window.history.replaceState(null, '', '/');
      dispatch(openModal('isPricingModalOpen'));
    }
  }, [selectedAdForAnalytics, entitlements, planAccess, hasAdAnalyticsAccess, isCustomPlan, canUseCapabilityOnNetwork, dispatch]);

  useEffect(() => {
    // On first login, SDUI initially selects every platform. Wait for the
    // published/legacy access responses before issuing the automatic search so
    // that its first payload already contains only networks allowed by the plan.
    if (isAuthenticated && !guest?.isGuest && !planAccessResolved) return;
    // Custom invoice access is network-scoped. Its bootstrap atomically clears
    // stale browser filters and selects a purchased network; do not let an
    // earlier render race that bootstrap and replace valid results with the
    // local "No ads found" fallback.
    if (isCustomPlan && customPlanBootstrapKey !== customPlanExpectedKey) return;
    const controller = new AbortController();
    const loadAds = async () => {
      // On a fresh search (page 0), drop stale ads immediately so the UI shows a
      // loader instead of the previous tab/filter's results while the new fetch runs.
      if (page === 0) setAds([]);
      setLoadingMore(true);
      setAvailableNetworks([]);
      setNoDataMessage(null);
      if (page === 0) setError(null);
      try {
        const isLanding = landingAd?._fromUrl;
        // Start with the plan-permitted selection, then apply the intersection
        // of active SDUI filter scopes. This is important for option-level
        // "All": it inherits the parent filter's platform applicability and
        // must not turn the request back into a global All-network search.
        const permittedPlatforms = Array.isArray(planAllowedPlatforms)
          ? sdui.activePlatforms.filter((network) => isCurrentPlanNetworkAllowed(network))
          : sdui.activePlatforms;
        const permittedPlatformSet = new Set(permittedPlatforms.map(network =>
          String(network).trim().toLowerCase()
        ));
        const scopedPlatforms = sdui.effectivePlatforms.filter(network =>
          permittedPlatformSet.has(String(network).trim().toLowerCase())
        );
        const searchPlatforms = scopedPlatforms.length > 0 ? scopedPlatforms : permittedPlatforms;
        const isScopedAllRequest = isAllActive && sdui.hasPlatformScopedFilters;

        // A persisted/deep-linked selection can predate the current published
        // policy. Never translate an empty permitted set into the API builder's
        // default platform; block it exactly like a restricted tab click.
        if (
          !landingAd?._fromUrl &&
          !guest?.isGuest &&
          Array.isArray(planAllowedPlatforms) &&
          sdui.activePlatforms.length > 0 &&
          permittedPlatforms.length === 0
        ) {
          dispatch(openModal('isPricingModalOpen'));
          setHasMore(false);
          return;
        }

        // Share mode: use pre-loaded ads from GuestProvider
        const isShareMode = guest?.isGuest && guest?.sharedAds;
        if (isShareMode && page === 0) {
          setAds(guest.sharedAds);
          setHasMore(false);
          setLoadingMore(false);
          return;
        }
        if (isShareMode && page > 0) {
          setHasMore(false);
          setLoadingMore(false);
          return;
        }

        const isPublicLanding = guest?.isPublicLanding;
        const isGuestMode = guest?.isGuest && guest?.guestToken;
        if (_isPublicRoute) console.log('[GUEST-DEBUG] loadAds called', { isGuestMode, isShareMode, isPublicLanding, isLanding, page, guestToken: guest?.guestToken });

        // Block search/filter on public landing — restore default empty state and show toaster
        if (isPublicLanding && page === 0 && (ui.searchQuery || Object.keys(sdui.filterValues || {}).some(k => {
          const v = sdui.filterValues[k]; return v != null && v !== '' && v !== 'NA' && v !== 'all' && v !== false && !(Array.isArray(v) && v.length === 0);
        }))) {
          dispatch(setSearchQuery(''));
          dispatch(setSearchList(null));
          sdui.clearAll?.();
          setLoadingMore(false);
          guest?.showGuestWarning?.("Please login to search and filter ads");
          return;
        }

        const _fv = sdui.filterValues || {};
        const _ttValActive = (key) => { const v = _fv[key]; return v != null && v !== '' && v !== 'NA' && v !== 'all' && v !== false; };

        // Meta Ads Library is only supported on Facebook/Instagram.
        const _metaAdsLibActive = _ttValActive('meta_ads_lib_filter');
        const _metaAdsLibUnsupported = _metaAdsLibActive &&
          !searchPlatforms.some(p => p.toLowerCase() === 'facebook' || p.toLowerCase() === 'instagram');

        const _projCtx = page === 0 ? projectContextRef.current : null;
        if (page === 0) projectContextRef.current = null;
        // The Quick Filter preset shown as selected for this search — logged
        // with the search in user activity (not sent to the search API).
        const _aiMetaDoc = sdui.config?.sidebar?.find(
          (doc) => doc?._id === 'ai_meta' && doc.visible !== false,
        ) || null;
        const _activeQuickFilter = resolveActiveAiQuickFilterPreset({
          filterValues: sdui.filterValues,
          doc: _aiMetaDoc,
          activeQuickFilterId: aiQuickFilterId,
          aiPrompt: ui.aiPrompt,
        });
        const _searchParams = {
          ...sdui.filterValues,
          quickFilterId: _activeQuickFilter?.id ?? null,
          // AI categories are searched by ID; user activity logs their names.
          aiCategoryNames: getAiFilterOptionLabels(_aiMetaDoc, 'ai_category_id', sdui.filterValues?.ai_category_id),
          aiSubcategoryNames: getAiFilterOptionLabels(_aiMetaDoc, 'ai_subcategory_id', sdui.filterValues?.ai_subcategory_id),
          // Languages are searched by code (en); user activity logs the name (English).
          languageLabels: Object.fromEntries(
            (sdui.config?.sidebar || [])
              .flatMap((doc) => doc?.filters || [])
              .filter((filter) => filter?._id === 'language_filter')
              .flatMap((filter) => filter.options || [])
              .filter((option) => option?.value != null && option?.label)
              .map((option) => [String(option.value), String(option.label)]),
          ),
          // Landing-page filters are searched by value (shopify); user activity
          // logs the sidebar label (Shopify). Keyed by SDUI filter id.
          filterOptionLabels: Object.fromEntries(
            ['ecommerce_platform_filter', 'marketing_platform_filter', 'funnel_filter', 'affiliate_network_filter', 'source_filter',
              'admob_network_filter', 'sub_network_filter',
              'admob_source_app_filter', 'source_app_filter']
              .map((filterId) => [filterId, Object.fromEntries(
                (sdui.config?.sidebar || [])
                  .flatMap((doc) => doc?.filters || [])
                  .filter((filter) => filter?._id === filterId)
                  .flatMap((filter) => filter.options || [])
                  .filter((option) => option?.value != null && option?.label)
                  .map((option) => [String(option.value), String(option.label)]),
              )]),
          ),
          // Categories / subcategories may be searched by ID (1001, 10010001);
          // user activity logs the names. Keyed by value, cat_id and sub_cat_id.
          categoryLabels: Object.fromEntries(
            (sdui.config?.sidebar?.find((doc) => doc?._id === 'category')?.filters || [])
              .flatMap((filter) => filter?.options || [])
              .flatMap((option) => [option, ...(option?.children || option?.sub_options || [])])
              .filter((option) => option?.label)
              .flatMap((option) => [option.value, option.cat_id, option.sub_cat_id]
                .filter((key) => key != null && key !== '')
                .map((key) => [String(key), String(option.label)])),
          ),
          searchQuery: ui.searchQuery,
          searchTerms: resolveSearchTerms(ui.searchList, ui.searchQuery, ui.searchIn),
          searchIn: ui.searchIn,
          exactSearch: ui.exactSearch,
          selCategories: sdui.selCategories,
          selCountries: sdui.selCountries,
          sortBy: sdui.sortBy,
          sortDirection: aiSearchExecutionRef.current?.sortDirection || sdui.sortDirection || 'desc',
          activePlatforms: searchPlatforms,
          activePlatform: searchPlatforms[0] || 'facebook',
          skip: page,
          filterPlatformSupport: sdui.filterPlatformSupport,
          // An explicitly scoped list prevents buildSearchPayload from
          // serializing this request as network="all" and widening SDUI scope.
          isAllTab: isAllActive && !isScopedAllRequest,
          // The visible tab, even when the request above is narrowed to a
          // network list — user activity logs it as network "All".
          isAllTabSelected: isAllActive,
          // The tabs the user selected (plan-permitted), before filter scopes
          // narrow them to searchPlatforms — user activity logs these.
          selectedPlatforms: permittedPlatforms,
          // The AI search prompt the user typed — logged in user activity only.
          aiPrompt: ui.aiPrompt,
          _aiSearchExecution: aiSearchExecutionRef.current,
          ...(_projCtx || {}),
        };

        // ── Single API call for all platforms including TikTok ──────────────────
        const data = isLanding
          ? await fetchLandingAd(landingAd.network, landingAd.id)
          : guest?.advertiserLanding
          // Advertiser landing: always the URL's advertiser on Facebook (30-ad cap server-side)
          ? await advertiserLandingSearchAds(guest.advertiserLanding, page)
          : isPublicLanding
          ? await (async () => {
              const platforms = ui.specificPlatforms;
              if (platforms.length <= 1) {
                return publicSearchAds(page, platforms.length === 1 ? platforms[0] : 'all');
              }
              // Multiple platforms selected — fetch each in parallel, 35 ads per platform
              const results = await Promise.all(platforms.map(p => publicSearchAds(page, p).catch(() => ({ ads: [], meta: {}, guestLimitReached: false }))));
              const mergedAds = results.flatMap(r => r.ads || []);
              const guestLimitReached = results.every(r => r.guestLimitReached);
              const mergedTotal = results.reduce((acc, r) => {
                const t = r.meta?.total;
                if (t && typeof t === 'object') Object.assign(acc, t);
                return acc;
              }, {});
              return { ads: mergedAds, meta: { ...results[0]?.meta, total: mergedTotal, guestLimitReached }, guestLimitReached };
            })()
          : isGuestMode
          ? await guestSearchAds(guest.guestToken, page)
          : _metaAdsLibUnsupported
          ? await (async () => {
              const d = await fetchAds({ ..._searchParams, activePlatforms: ['facebook', 'instagram'], activePlatform: 'facebook', skip: 0 }, { signal: controller.signal });
              const rawTotal = d.meta?.total;
              const filteredTotal = rawTotal && typeof rawTotal === 'object'
                ? Object.fromEntries(Object.entries(rawTotal).filter(([p]) => ['facebook', 'instagram'].includes(p.toLowerCase())))
                : rawTotal;
              return { ...d, ads: [], meta: { ...d.meta, total: filteredTotal } };
            })()
          : await fetchAds(_searchParams, { signal: controller.signal });

        // If a newer fetch superseded us while we were awaiting, drop this response.
        if (controller.signal.aborted) return;
        if (_isPublicRoute) console.log('[GUEST-DEBUG] data received', { adsCount: data?.ads?.length, guestLimitReached: data?.guestLimitReached, error: null });

        // Fire daily keyword request only when triggered by an explicit search submit (ref set in handleSearch)
        if (page === 0 && lastDailyKeywordRef.current) {
          const { query, si, userEmail, network, country, GT } = lastDailyKeywordRef.current;
          lastDailyKeywordRef.current = null; // clear immediately so filter changes don't re-trigger
          // Was hardcoded to data.meta.total.facebook regardless of which platform tab
          // was actually active — searching on TikTok/LinkedIn/etc. always checked
          // Facebook's count, so "No ads yet" showed even with hundreds of cached ads on
          // the platform actually being viewed. Use the ads actually returned for THIS
          // search instead, whatever platform(s) that covers.
          const adsCount = data?.ads?.length ?? 0;
          // Backend tracking write only — the crawl-status banner itself is now
          // derived (see searchBannerVisible/searchBannerMessage above), so this
          // no longer needs to imperatively set any toast on success.
          saveKeywordSearch({
            value: query,
            type: si,        // 'keyword' | 'advertiser' | 'domain'
            network,         // 'all' or array of platform slugs
            email: userEmail,
            ads_count: adsCount,
            country,         // selected country code(s) or null
            GT,              // true only when Google Transparency was ON for an all/google search
          }).catch(() => {});
        }

        const {
          ads: newAds,
          rawAds: rawPageAds,
          availableNetworks: networks,
          noDataMessage: msg,
          meta,
        } = data;

        const aiExecution = aiSearchExecutionRef.current;
        const diagnosticsEnabled = import.meta.env.DEV || import.meta.env.VITE_AI_SEARCH_DIAGNOSTICS === 'true';
        if (aiExecution?.refId) {
          const executionKey = `${aiExecution.refId}:${aiExecution.tierIndex}`;
          if (aiPaginationDiagnosticsRef.current?.executionKey !== executionKey || page === 0) {
            aiPaginationDiagnosticsRef.current = {
              executionKey,
              pagesExamined: 0,
              recordsSeen: 0,
              recordsRejected: {},
              seenIds: new Set(),
            };
            aiExpectationRecordsRef.current = [];
            aiExpectationReportRef.current = null;
          }

          const pagination = aiPaginationDiagnosticsRef.current;
          const pageRecords = Array.isArray(rawPageAds) ? rawPageAds : (newAds || []);
          const duplicateCount = pageRecords.reduce((count, record, index) => {
            const id = String(record?.id ?? record?.ad_id ?? `${page}:${index}`);
            if (pagination.seenIds.has(id)) return count + 1;
            pagination.seenIds.add(id);
            return count;
          }, 0);
          const normalizedCount = Math.max(0, pageRecords.length - (newAds?.length || 0));
          pagination.pagesExamined += 1;
          pagination.recordsSeen += pageRecords.length;
          if (normalizedCount > 0) pagination.recordsRejected.frontend_normalization =
            (pagination.recordsRejected.frontend_normalization || 0) + normalizedCount;
          if (duplicateCount > 0) pagination.recordsRejected.duplicate =
            (pagination.recordsRejected.duplicate || 0) + duplicateCount;
          if (pageRecords.length === 0 && meta?.hasMore === true) {
            // A backend page can be empty after network-side filtering; keep
            // this visible in diagnostics while the pagination recovery runs.
            pagination.recordsRejected.backend_empty_page =
              (pagination.recordsRejected.backend_empty_page || 0) + 1;
          }

          aiExpectationRecordsRef.current = [
            ...aiExpectationRecordsRef.current,
            ...pageRecords,
          ].slice(0, 1000);
          aiExpectationReportRef.current = verifyAiExpectations(
            aiExecution.tierExpectations,
            aiExpectationRecordsRef.current,
          );

          if (diagnosticsEnabled) {
            console.info('[ai-search] verification and pagination', {
              ref_id: aiExecution.refId,
              tier: aiExecution.tierIndex,
              page,
              expectations: aiExpectationReportRef.current,
              pages_examined: pagination.pagesExamined,
              records_seen: pagination.recordsSeen,
              records_rejected: pagination.recordsRejected,
              backend_has_more: meta?.hasMore ?? null,
            });
          }
        }

        setAds((prev) => {
          if (page === 0) return newAds;
          const existingIds = new Set(prev.map((a) => a.id));
          const unique = newAds.filter((a) => !existingIds.has(a.id));
          // Append-only. We deliberately do NOT re-sort the merged set here.
          // Re-sorting on every page append reorders already-rendered cards, and
          // because the masonry positions each card by its index within its
          // column, that yanks earlier cards to new positions mid-scroll — the
          // Popularity-only "scroll jumps" bug (measured: ~0px on Newest, cards
          // shifting thousands of px on Popularity). The backend now returns each
          // page already sorted descending and excludes score-less docs, so the
          // old [scored → null → scored] interleaving can't recur; an append
          // keeps a consistent order (matching how Newest already behaves).
          return [...prev, ...unique];
        });
        if (networks) setAvailableNetworks(networks);
        if (meta?.total != null) {
          const normalizeMetaTotal = () => {
            if (typeof meta.total === 'number') {
              // Determine the primary platform for a numeric total
              const _onlyTiktok = tiktokPermitted.length > 0 && genericPermitted.length === 0;
              const _primaryPlatform = _onlyTiktok ? 'tiktok' : (genericPermitted[0] || 'facebook');
              return { [_primaryPlatform]: meta.total };
            }
            return meta.total;
          };
          const nextAdsMeta = normalizeMetaTotal();

          // Keep the page-0 total as the authoritative count for the current
          // filter/search. Infinite-scroll responses can occasionally carry a
          // slightly different total shape after hydration/dedup/discovery, and
          // overwriting the first total makes "Total Ads" flicker/drop while
          // scrolling (e.g. 25 → 24). Page > 0 only fills the count if it was
          // missing, never replaces an existing first-page count.
          setAdsMeta((prev) => {
            const prevTotal = prev && typeof prev === 'object'
              ? Object.values(prev).reduce((sum, value) => sum + (Number(value) || 0), 0)
              : 0;
            return page === 0 || !prevTotal ? nextAdsMeta : prev;
          });
        }
        if (meta?.planAccess) setPlanAccess(meta.planAccess);
        if (meta?.clientIp) {
          try { localStorage.setItem('clientIP', meta.clientIp); } catch {}
        }
        // Guest mode: stop loading when limit reached
        let deferNoDataMessage = false;
        if (data.guestLimitReached) {
          setHasMore(false);
          emptyPageStreakRef.current = 0;
        } else if (typeof meta?.hasMore === 'boolean') {
          // Trust the backend's ES-total-based `hasMore`, but recover across a
          // few empty hydrated pages so one sparse slice cannot terminate a
          // search that still has real results further down the cursor.
          const paginationState = resolvePaginationState({
            guestLimitReached: data.guestLimitReached,
            metaHasMore: meta.hasMore,
            pageAdsCount: newAds.length,
            emptyPageStreak: emptyPageStreakRef.current,
            page,
            pageSize: ADS_PAGE_SIZE,
          });
          emptyPageStreakRef.current = paginationState.emptyPageStreak;
          setHasMore(paginationState.hasMore);
          // Do not flash "No ads found" while a sparse page is being skipped.
          deferNoDataMessage = paginationState.shouldAutoAdvance;
          if (paginationState.shouldAutoAdvance) {
            setPage((prev) => prev + 1);
          }
        } else {
          // Fallback for older backend responses without meta.hasMore.
          emptyPageStreakRef.current = newAds.length > 0 ? 0 : emptyPageStreakRef.current;
          setHasMore(newAds.length >= ADS_PAGE_SIZE);
        }
        if (deferNoDataMessage) setNoDataMessage(null);
        else if (msg) setNoDataMessage(msg);
      } catch (err) {
        // Aborted by a newer effect run (user switched tab/filter) — silently bail.
        if (controller.signal.aborted || err.name === 'AbortError') return;
        if (_isPublicRoute) console.error('[GUEST-DEBUG] loadAds ERROR', err.message, err);
        if (err.showSubscriptionModal === true) {
          dispatch(openModal('isPricingModalOpen'));
          // Clear restricted filter values from SDUI state so the filter UI resets
          if (err.restrictedFilters?.length > 0) {
            err.restrictedFilters.forEach((bodyKey) => {
              const sduiIds = RESTRICTED_BODY_KEY_TO_SDUI_IDS[bodyKey] || [bodyKey];
              sduiIds.forEach((id) => sdui.setFilter(id, null));
            });
          }
          return;
        }
        // Network/platform restrictions are not plan-upgrade decisions.
        if (err.code === 403) {
          // A denied page cannot have a next page. Without this, the grid's
          // near-bottom scroll handler keeps incrementing `page` against an
          // empty result and amplifies one denial into a burst of 403 requests.
          setHasMore(false);
          if (page === 0) setError(err.message || "This option is not available for the selected network.");
          return;
        }
        if (page === 0) {
          setError(err.message || "Failed to load ads. Please try again.");
        } else {
          setActionError("Failed to load more ads.");
          setHasMore(false);
        }
      } finally {
        if (!controller.signal.aborted) {
          // The crawl-status banner reads this flip directly (searchBannerVisible/
          // searchBannerMessage above) — nothing else to do here for it now.
          setLoadingMore(false);
        }
      }
    };
    if (sdui.loading || sdui.activePlatforms.length === 0) return;
    if (!planNetworkAccessReady) return;
    if (!adsSearchAccessReady) return;
    // The "All" navbar selection is restored in a separate effect. Do not issue
    // a search with its temporary subset of default platforms.
    if (needsAllPlatformSync) return;
    // In guest mode, wait for guest state to load before fetching ads
    if (guest?.isGuest && guest?.loading) return;
    // These pages render their own data sources. In particular, a direct reload
    // on /market-trends must not trigger the Ads Library search endpoint first.
    if (['/projects', '/market-trends', '/keywords-explorer', '/saved'].includes(location.pathname)) return;
    // Refresh/bootstrap resolves SDUI config, persisted platforms and plan
    // entitlements in several closely-spaced renders. Starting immediately on
    // every render sent a burst of requests that were then aborted by the next
    // render (visible as 10–15 `(canceled)` /search rows) and still consumed the
    // server rate-limit bucket. Let page-zero state settle briefly so only the
    // final payload is sent. Pagination remains immediate.
    const startTimer = setTimeout(loadAds, page === 0 ? 120 : 0);
    return () => {
      clearTimeout(startTimer);
      controller.abort();
    };
  }, [
    debouncedFilterKey,
    platformKey,
    ui.searchQuery,
    ui.searchList,
    ui.searchIn,
    ui.exactSearch,
    searchTrigger,
    page,
    sdui.loading,
    sdui.effectivePlatforms,
    sdui.hasPlatformScopedFilters,
    guest?.loading,
    location.pathname,
    projectContextTrigger,
    selectedPlanAccessNetworkKey,
    planAllowedPlatformKey,
    planAccessResolved,
    planNetworkAccessReady,
    adsSearchAccessReady,
    isAuthenticated,
    needsAllPlatformSync,
    isCustomPlan,
    customPlanBootstrapKey,
    customPlanExpectedKey,
  ]);

  // Guest-safe wrappers — guest: toaster, logged-in on guest page: redirect to dashboard
  const guestGuard = useCallback((warningMsg, dashboardState) => {
    if (!guest?.isGuest) return false; // normal mode, no guard
    if (guest.isRestricted) {
      if (guest.isPublicLanding) {
        dispatch(openModal('isPricingModalOpen'));
      } else {
        guest.showGuestWarning(warningMsg);
      }
      return true; // blocked
    }
    // Logged-in user on guest/share page → redirect to dashboard with state
    guest.redirectToDashboard(dashboardState);
    return true; // will redirect
  }, [guest, dispatch]);

  // Shared restriction-callback used by filters/sort/network tabs/etc. (props
  // like onRestricted, onDateRestricted, onPlatformRestricted, onUpgrade) that
  // fire for BOTH a plan-restricted logged-in user and a guest — those callers
  // have no way to tell which case they're in, so route the decision here:
  // a restricted guest gets the "Unlock Full Access" login prompt (matching
  // guestGuard's own convention) instead of the paid plan comparison table,
  // which only ever makes sense for an actual logged-in account.
  const showUpgradeOrLoginPrompt = useCallback((message = "Please login to access this feature") => {
    if (guest?.isRestricted) {
      if (guest?.isPublicLanding) {
        dispatch(openModal('isPricingModalOpen'));
      } else {
        guest?.showGuestWarning?.(message);
      }
      return;
    }
    dispatch(openModal('isPricingModalOpen'));
  }, [guest, dispatch]);

  const guestSetSearchQuery = (val) => {
    if (guest?.isPublicLanding && guest?.isRestricted) { guest.showGuestWarning("Please login to search"); return; }
    if (guestGuard("Please login to search", { searchQuery: val, searchIn: ui.searchIn })) return;
    dispatch(setSearchQuery(val));
  };
  // Returns whether the change actually applied (false when blocked) — callers
  // like Header's search-type dropdown must know this before updating their
  // own local "selected" display, otherwise the UI shows a mode as selected
  // even though the guest was blocked from switching to it.
  const guestSetSearchIn = (val) => {
    if (guest?.isPublicLanding && guest?.isRestricted) { guest.showGuestWarning("Please login to search"); return false; }
    if (guestGuard("Please login to search", { searchQuery: ui.searchQuery, searchIn: val })) return false;
    dispatch(setSearchIn(val));
    // Clear category filters when switching away from keyword — they don't apply to advertiser/domain search
    if (val !== 'keyword') {
      sdui.setFilter('subcategory', []);
      sdui.setFilter('adcategory', []);
    }
    return true;
  };
  const guestSetExactSearch = (val) => {
    if (guestGuard("Please login to search", { exactSearch: val })) return;
    dispatch(setExactSearch(val));
  };
  const guestSetActiveTab = (val) => {
    if (guestGuard("Please login to change sorting", { activeTab: val })) return;
    dispatch(setActiveTab(val));
  };
  // ── AI Search ────────────────────────────────────────────────────────────
  // Health-gated toggle: only offered while the DS upstream is reachable, and
  // never to restricted guests.
  const { available: aiSearchAvailable, checked: aiSearchChecked } = useAiSearchHealth({
    enabled: isAuthenticated && !guest?.isRestricted,
  });
  const [aiSearchLoading, setAiSearchLoading] = useState(false);
  const aiRunIdRef = useRef(0);
  const aiAbortRef = useRef(null);
  // Must survive until a failed prompt leaves AI mode, so it cannot be
  // rehydrated later.
  const aiFailedPromptRef = useRef(false);
  // Only filter-producing AI searches need prompt cleanup when their filters
  // are edited manually. Keyword-only AI searches must keep their prompt.
  const aiPromptFilterSnapshotRef = useRef(null);
  // A Quick Filter is a temporary layer over the prompt result. Keep the
  // prompt-only values separately so removing that layer can restore fields
  // which the preset temporarily replaced.
  const aiPromptBaseFilterSnapshotRef = useRef(null);
  // `undefined` keeps legacy/manual preset inference available; null means an
  // AI plan explicitly selected no visible Quick Filter preset.
  const [aiQuickFilterId, setAiQuickFilterId] = useState(undefined);
  // Track who owns the current platform selection so leaving AI mode does not
  // erase a platform the user selected manually.
  const aiPlatformSelectionSourceRef = useRef(
    ui.aiPrompt?.trim() ? 'ai' : null,
  );

  // Keep the prompt-cleanup snapshot aligned when a quick preset intentionally
  // changes AI filters. Otherwise the subsequent state update looks like a
  // manual chip edit and clears the prompt from the search bar.
  const handleAiQuickFilterApply = useCallback((nextFilters, analytics = null) => {
    // Applying a preset starts a new result load, so stale recovery prompts
    // should not remain attached to the previous AI response.
    clearAiSearchDisplay();
    const hasAiPrompt = Boolean(String(ui.aiPrompt || '').trim());
    const isQuickPresetApply = analytics?.filterName?.startsWith('quick_filter_');
    let filtersToApply = nextFilters;

    if (hasAiPrompt && isQuickPresetApply) {
      if (aiPromptBaseFilterSnapshotRef.current === null) {
        aiPromptBaseFilterSnapshotRef.current = {
          ...(aiPromptFilterSnapshotRef.current || {}),
        };
      }
      const aiMetaDoc = sdui.config?.sidebar?.find(
        (doc) => doc?._id === 'ai_meta' && doc.visible !== false,
      );
      const aiKeys = new Set(['has_ai_meta', ...getAiFilterKeys(aiMetaDoc)]);
      const previousSnapshot = aiPromptFilterSnapshotRef.current || {};
      const nextSnapshot = {};

      // Keep the prompt's existing mapped fields (country/date/etc.) while
      // replacing their values with the newly committed state.
      Object.keys(previousSnapshot).forEach((key) => {
        if (Object.prototype.hasOwnProperty.call(nextFilters, key)) {
          nextSnapshot[key] = nextFilters[key];
        }
      });
      aiKeys.forEach((key) => {
        if (Object.prototype.hasOwnProperty.call(nextFilters, key)) {
          nextSnapshot[key] = nextFilters[key];
        }
      });
      aiPromptFilterSnapshotRef.current = Object.keys(nextSnapshot).length
        ? nextSnapshot
        : null;
    } else if (
      hasAiPrompt &&
      analytics === null &&
      aiPromptBaseFilterSnapshotRef.current !== null
    ) {
      // Quick Filter reset must remove only the temporary preset layer. Put
      // the prompt's original values back before the normal state update so
      // overlapping AI fields are restored as well.
      const promptSnapshot = aiPromptBaseFilterSnapshotRef.current;
      filtersToApply = {
        ...nextFilters,
        ...promptSnapshot,
      };
      aiPromptFilterSnapshotRef.current = Object.keys(promptSnapshot).length
        ? { ...promptSnapshot }
        : null;
      aiPromptBaseFilterSnapshotRef.current = null;
    }

    sdui.setAllFilters?.(filtersToApply, analytics);
  }, [clearAiSearchDisplay, sdui.config, sdui.setAllFilters, ui.aiPrompt]);

  // Clear the AI-owned query state without changing the user's selected
  // networks. This is used when the prompt/AI filters are cleared in place.
  const clearAiPromptState = useCallback(() => {
    clearFailedAiPromptReloadMarker();
    aiFailedPromptRef.current = false;
    aiAbortRef.current?.abort();
    aiAbortRef.current = null;
    aiRunIdRef.current += 1;
    aiPromptFilterSnapshotRef.current = null;
    aiPromptBaseFilterSnapshotRef.current = null;
    aiSearchExecutionRef.current = null;
    aiBroadenSearchRef.current = null;
    aiExpectationRecordsRef.current = [];
    aiExpectationReportRef.current = null;
    aiPaginationDiagnosticsRef.current = null;
    clearAiSearchDisplay();
    setAiSearchLoading(false);
    setAiQuickFilterId(undefined);
    setAiCapabilityMessage(null);
    dismissAiToast();
    // An unsupported AI plan can leave the normal query/filter state already
    // empty, so clearing the prompt would otherwise produce no dependency
    // change for the default Ads Library request. Force one fresh page-zero
    // load so the unfiltered library is restored reliably.
    setSearchTrigger((prev) => prev + 1);
    dispatch(setSearchQuery(''));
    dispatch(setSearchList(null));
    dispatch(setAiPrompt(''));
    dispatch(setSearchIn('keyword'));
    dispatch(setExactSearch(false));
  }, [clearAiSearchDisplay, dismissAiToast, dispatch]);

  // AI filters are committed on top of ordinary filters. Leaving AI Search
  // must remove only that committed layer, otherwise Keyword/Advertiser/Domain
  // searches silently inherit the previous AI query.
  const clearCommittedAiFilters = useCallback(() => {
    const previousAiFilters = aiPromptFilterSnapshotRef.current || {};
    if (Object.keys(previousAiFilters).length > 0) {
      const remainingFilters = { ...sdui.filterValues };
      Object.keys(previousAiFilters).forEach((filterId) => {
        delete remainingFilters[filterId];
      });
      sdui.setAllFilters?.(remainingFilters);
    }
    aiPromptFilterSnapshotRef.current = null;
    aiPromptBaseFilterSnapshotRef.current = null;
  }, [sdui.filterValues, sdui.setAllFilters]);

  const restoreAllPlatforms = useCallback(() => {
    dispatch(setSpecificPlatforms([]));
    const permitted = Array.isArray(planAllowedPlatforms)
      ? allPlatformValues.filter((network) => isCurrentPlanNetworkAllowed(network))
      : allPlatformValues;
    sdui.setActivePlatforms(permitted);
  }, [allPlatformValues, dispatch, isCurrentPlanNetworkAllowed, planAllowedPlatforms, sdui.setActivePlatforms]);

  const restoreAiOwnedPlatforms = useCallback(() => {
    const shouldRestore = aiPlatformSelectionSourceRef.current === 'ai';
    aiPlatformSelectionSourceRef.current = null;
    if (shouldRestore) restoreAllPlatforms();
  }, [restoreAllPlatforms]);

  const clearAiSearchFilters = useCallback(() => {
    sdui.clearAll?.();
    clearAiPromptState();
    restoreAiOwnedPlatforms();
  }, [clearAiPromptState, restoreAiOwnedPlatforms, sdui.clearAll]);

  // Keep every explicit Ask AI reset path consistent: clear the DS-applied
  // payload, forget the user-visible prompt, restore All only for an
  // AI-owned platform selection, and cancel any in-flight AI run.
  const resetAiSearchState = useCallback(() => {
    clearCommittedAiFilters();
    clearAiPromptState();
    restoreAiOwnedPlatforms();
  }, [
    clearCommittedAiFilters,
    clearAiPromptState,
    restoreAiOwnedPlatforms,
  ]);

  const handleSearch = useCallback((query, type, platform, options = {}) => {
    clearFailedAiPromptReloadMarker();
    aiFailedPromptRef.current = false;
    if (guest?.isPublicLanding && guest?.isRestricted) {
      trackProductEvent('feature_blocked', { blocked_reason: 'login_required', entry_point: 'header', feature_name: 'ad_search', ...getNetworkContext(platform ? [platform] : ui.specificPlatforms), request_context: 'search', search_mode: 'standard', search_type: String(type || ui.searchIn || 'keyword').toLowerCase() });
      guest.showGuestWarning("Please login to search");
      return;
    }
    if (guestGuard("Please login to search", { searchQuery: query, searchIn: type || ui.searchIn })) {
      trackProductEvent('feature_blocked', { blocked_reason: 'login_required', entry_point: 'header', feature_name: 'ad_search', ...getNetworkContext(platform ? [platform] : ui.specificPlatforms), request_context: 'search', search_mode: 'standard', search_type: String(type || ui.searchIn || 'keyword').toLowerCase() });
      return;
    }
    // The crawl-status banner (both "search is underway" and the later
    // "Showing what we have"/"No ads yet" text) is now derived straight from
    // ui.searchQuery/loadingMore/ads — see searchBannerVisible/searchBannerMessage
    // above — so clearing the query here is all this needs to do to make it
    // disappear, and submitting a non-empty one is all it needs to make it appear.
    if (options.resetFilters) {
      // Competitor drill-downs should not inherit stale ad-library filters from
      // the previous page/session; start the search from a blank filter state so
      // the clicked advertiser/platform is the only active context.
      sdui.clearAll?.();
    } else if (ui.aiPrompt?.trim()) {
      // A normal drill-down replaces an active AI prompt. Drop only the
      // prompt-derived filters; selected networks and ordinary filters remain.
      const aiFilterSnapshot = aiPromptFilterSnapshotRef.current;
      if (aiFilterSnapshot) {
        const remainingFilters = { ...sdui.filterValues };
        Object.keys(aiFilterSnapshot).forEach((filterId) => {
          delete remainingFilters[filterId];
        });
        sdui.setAllFilters?.(remainingFilters);
      }
    }
    setAiQuickFilterId(undefined);
    setAiCapabilityMessage(null);
    clearAiSearchDisplay();
    aiPromptFilterSnapshotRef.current = null;
    aiPromptBaseFilterSnapshotRef.current = null;
    aiSearchExecutionRef.current = null;
    aiBroadenSearchRef.current = null;
    aiExpectationRecordsRef.current = [];
    aiExpectationReportRef.current = null;
    aiPaginationDiagnosticsRef.current = null;
    // Every handleSearch call is a genuine keyword/advertiser/domain search, never an AI
    // one (runAiSearch is a separate path) — clear any leftover ui.aiPrompt so it can't
    // stay stale from an earlier AI search the user didn't explicitly exit. searchBannerVisible
    // (below) treats a non-empty aiPrompt as "this is an AI search, don't show the crawl-status
    // banner" — without this, submitting a normal search right after an AI one (without
    // toggling Ask AI off first) would incorrectly keep the banner suppressed.
    dispatch(setAiPrompt(''));
    dispatch(setSearchList(null));
    dispatch(setSearchQuery(query));
    if (type) dispatch(setSearchIn(type));
    if (platform) {
      sdui.setActivePlatforms([platform]);
      dispatch(setSpecificPlatforms([platform]));
    }
    // Fire the fetch trigger last so the Ads Library load effect sees the
    // committed search query, mode, and platform snapshot together. Triggering
    // early could let the first fetch race a half-updated state and land on the
    // wrong network set for competitor drill-downs.
    setSearchTrigger(prev => prev + 1);
    trackProductEvent('search_submitted', {
      entry_point: options.entryPoint || 'header',
      feature_name: 'ad_search',
      filter_count_bucket: getFilterCountBucket(options.resetFilters ? {} : sdui.filterValues),
      ...getNetworkContext(platform ? [platform] : ui.specificPlatforms),
      request_context: 'search',
      search_mode: 'standard',
      search_type: String(type || ui.searchIn || 'keyword').toLowerCase(),
    });

    // Keyword-search store — only on explicit search submit, AUTHENTICATED users only
    // (never guest / public). Stores the searched network(s): 'all' or the selected slugs.
    const si = type || ui.searchIn || 'keyword';
    const selected = (platform ? [platform] : ui.specificPlatforms) || [];
    armKeywordSearchTrack(query, si, selected);
  }, [clearAiSearchDisplay, guestGuard, dispatch, ui.aiPrompt, ui.searchIn, ui.specificPlatforms, sdui, user, guest, isAuthenticated, _isPublicRoute]);

  // Custom Keyword dialog: a keyword picked there runs a normal keyword search, and the
  // header must leave Ask AI mode so the search bar shows that keyword. Header only leaves
  // AI mode on its own for advertiser/domain drill-downs, so bump a counter it watches.
  const [normalSearchRequest, setNormalSearchRequest] = useState(0); // counter Header watches
  const handleCustomKeywordSearch = useCallback((query, type) => {
    handleSearch(query, type, undefined, { entryPoint: 'custom_keyword' }); // normal keyword search, tagged for analytics
    setNormalSearchRequest((n) => n + 1);                                  // tell Header to leave Ask AI mode
  }, [handleSearch]);

  // Orchestrates AI search: prompt → DS plan → try each fallback payload
  // (most-specific first) until one returns results → commit that tier's filters
  // to state so the normal reactive pipeline renders it (pagination included).
  // The applied filters remain fully visible and manually editable afterward.
  const runAiSearch = useCallback(async (prompt, displayPrompt = prompt) => {
    const trimmed = (prompt || '').trim();
    if (!trimmed) {
      resetAiSearchState();
      return;
    }
    // Built-in prompts can be sent to DS in their stable canonical form while
    // the localized selection remains visible in the controlled search input.
    const visiblePrompt = String(displayPrompt || prompt).trim() || trimmed;
    if (guestGuard("Please login to search", { searchQuery: trimmed })) return;
    clearFailedAiPromptReloadMarker();
    aiFailedPromptRef.current = false;
    // Keep the previous AI snapshot until the next tier is committed. That
    // lets the commit replace AI-owned keys atomically while preserving manual
    // filters set outside AI Search.
    aiSearchExecutionRef.current = null;
    aiBroadenSearchRef.current = null;
    aiExpectationRecordsRef.current = [];
    aiExpectationReportRef.current = null;
    aiPaginationDiagnosticsRef.current = null;
    clearAiSearchDisplay();
    // Store the visible prompt separately from the planner input so a selected
    // localized template does not flash back to its canonical English text.
    dispatch(setAiPrompt(visiblePrompt));
    dismissAiToast();
    setAiCapabilityMessage(null);

    // Abort a previous run before starting another one; the run id remains a
    // second guard for responses that already crossed the network boundary.
    aiAbortRef.current?.abort();
    const runId = ++aiRunIdRef.current;
    const controller = new AbortController();
    aiAbortRef.current = controller;
    setAiSearchLoading(true);

    // Build a fetchAds param set from a mapped payload (mirrors loadAds' _searchParams).
    const buildProbeParams = (mapped, execution = null) => ({
      ...mapped.filterValues,
      searchQuery: mapped.searchQuery,
      searchTerms: mapped.searchTerms,
      searchIn: mapped.searchIn || 'keyword',
      // Preserve DS's explicit exact-match intent during the probe too, so the
      // tier-selection request and the final committed request behave the same.
      exactSearch: !!mapped.exactSearch,
      sortBy: mapped.sortBy || sdui.sortBy,
      sortDirection: mapped.sortDirection || sdui.sortDirection || 'desc',
      activePlatforms: mapped.activePlatforms.length
        ? mapped.activePlatforms
        : (sdui.activePlatforms?.length ? sdui.activePlatforms : ['facebook']),
      activePlatform: mapped.activePlatforms[0] || sdui.activePlatforms?.[0] || 'facebook',
      skip: 0,
      filterPlatformSupport: sdui.filterPlatformSupport,
      _aiSearchExecution: execution,
    });

    // Tier fallback must use displayable cards, not ES/meta totals. Totals can
    // include collapsed, duplicated, or non-hydratable records and would make
    // an empty probe look successful.
    const totalFromData = (data) => Array.isArray(data?.ads) ? data.ads.length : 0;

    // Commit a mapped payload to app state; the debounced loadAds effect refetches.
    // Replace only the previous AI-owned keys so manual filters survive a new
    // prompt, while stale AI filters cannot leak into the next query.
    const commit = (mapped, planning = null, tierIndex = 0, refId = null, fallbackPlanning = null) => {
      // A tier that can execute is not a capability error. DS owns any
      // partial-result explanation through planning.note; frontend mapping
      // diagnostics must not replace that copy with a generic warning.
      setAiCapabilityMessage(null);
      const mappedFilters = mapped.filterValues || {};
      const previousAiFilters = aiPromptFilterSnapshotRef.current || {};
      const committedAiFilters = {
        ...mappedFilters,
        ...(mapped.sortBy ? { sorting: mapped.sortBy } : {}),
      };
      const nextFilters = { ...sdui.filterValues };
      Object.keys(previousAiFilters).forEach((filterId) => delete nextFilters[filterId]);
      Object.assign(nextFilters, mappedFilters);
      if (mapped.sortBy) nextFilters.sorting = mapped.sortBy;
      aiPromptFilterSnapshotRef.current = Object.keys(committedAiFilters).length > 0
        ? committedAiFilters
        : null;
      aiPromptBaseFilterSnapshotRef.current = Object.keys(committedAiFilters).length > 0
        ? { ...committedAiFilters }
        : null;
      sdui.setAllFilters?.(nextFilters);
      const selectedTier = getPlanningTier(planning, tierIndex);
      aiSearchExecutionRef.current = {
        refId,
        tierIndex,
        dsHash: selectedTier?.hash || null,
        sortDirection: mapped.sortDirection || sdui.sortDirection || 'desc',
        tierExpectations: Array.isArray(selectedTier?.expectations) ? selectedTier.expectations : [],
      };
      // Quick-filter highlighting is driven only by the planner's explicit
      // preset marker. Equivalent AI fields must remain ordinary AI filters.
      // `topPlanning` is scoped to the plan-resolution block below. Pass its
      // fallback into commit explicitly so a successful search cannot fail
      // while applying the selected tier to UI state.
      setAiQuickFilterId(getPlanningQuickFilterId(planning, fallbackPlanning));
      if (mapped.activePlatforms?.length) {
        aiPlatformSelectionSourceRef.current = 'ai';
        sdui.setActivePlatforms?.(mapped.activePlatforms);
        // Keep an explicit DS `network: "all"` aligned with manual All. The
        // concrete list remains available to capability/plan checks and the
        // normal search effect narrows it when a filter is platform-scoped.
        dispatch(setSpecificPlatforms(mapped.networkScope === 'all' ? [] : mapped.activePlatforms));
      }
      if (mapped.sortBy && sdui.setSortBy) sdui.setSortBy(mapped.sortBy);
      if (mapped.sortDirection && sdui.setSortDirection) sdui.setSortDirection(mapped.sortDirection);
      dispatch(setExactSearch(!!mapped.exactSearch));
      if (mapped.searchIn) dispatch(setSearchIn(mapped.searchIn));
      dispatch(setSearchQuery(mapped.searchQuery || ''));
      dispatch(setSearchList(mapped.searchTerms ? { searchIn: mapped.searchIn, query: mapped.searchQuery || '', terms: mapped.searchTerms } : null));
      setSearchTrigger((prev) => prev + 1);
      trackProductEvent('search_submitted', {
        entry_point: 'header',
        feature_name: 'ad_search',
        filter_count_bucket: getFilterCountBucket(mapped.filterValues),
        ...getNetworkContext(mapped.activePlatforms),
        request_context: 'search',
        search_mode: 'ai',
        search_type: String(mapped.searchIn || 'keyword').toLowerCase(),
      });
    };

    const clearPreviousAiFilters = () => {
      const previousAiFilters = aiPromptFilterSnapshotRef.current || {};
      if (Object.keys(previousAiFilters).length > 0) {
        const remainingFilters = { ...sdui.filterValues };
        Object.keys(previousAiFilters).forEach((filterId) => delete remainingFilters[filterId]);
        sdui.setAllFilters?.(remainingFilters);
      }
      aiPromptFilterSnapshotRef.current = null;
      aiPromptBaseFilterSnapshotRef.current = null;
      aiSearchExecutionRef.current = null;
      aiBroadenSearchRef.current = null;
      aiExpectationRecordsRef.current = [];
      aiExpectationReportRef.current = null;
      aiPaginationDiagnosticsRef.current = null;
      dispatch(setSearchQuery(''));
      dispatch(setSearchList(null));
      dispatch(setSearchIn('keyword'));
      aiFailedPromptRef.current = true;
      // Keep the failed prompt visible for this session, but remove it from
      // Redux persistence on the next reload so it cannot label all ads as AI results.
      markFailedAiPromptForReload();
    };

    // A prompt that does not resolve to an executable search is not an empty
    // result. Keep the prompt visible with the explanation, then load the same
    // unfiltered Ads Library a fresh visit shows, so no blank state is shown.
    const showUnappliedPrompt = (message) => {
      clearPreviousAiFilters();
      // Drop a platform restriction left by an earlier AI prompt, as a fresh
      // visit would. Platforms the user selected manually are kept.
      restoreAiOwnedPlatforms();
      dispatch(setExactSearch(false));
      setAds([]);
      setAdsMeta({});
      setAvailableNetworks([]);
      setHasMore(false);
      setLoadingMore(false);
      setNoDataMessage(null);
      setAiQuickFilterId(null);
      setAiCapabilityMessage(message);
      setError(null);
      // Nothing above is guaranteed to change the search context, so force one
      // fresh page-zero load of the unfiltered library.
      setSearchTrigger((prev) => prev + 1);
      showToast("Couldn't apply your prompt. Showing all ads.", 'unapplied', 8000, 'below-filters', 'ai-search');
    };

    try {
      const plan = await planAiSearch(trimmed, {
        signal: controller.signal,
      });
      const { payloads, ref_id: refId } = plan;
      const topPlanning = plan?.planning || payloads?.find((payload) => payload?.planning)?.planning || null;
      // Show DS-owned planning copy as soon as the plan arrives, including
      // blocked/empty-plan responses. It must not depend on a Common Ads Search
      // result or be replaced with website-authored notices.
      setAiSearchSummary(getPlanningSummary(topPlanning));
      setAiSearchNote(getPlanningNote(topPlanning));
      // Suggestions are planner recovery metadata, not Common Search fields.
      // Prefer the response-level planning object, with a tier fallback for
      // older DS responses that attach planning only to payload items.
      const topSuggestions = getPlanningSuggestions(topPlanning);
      const tierSuggestions = topSuggestions.length
        ? topSuggestions
        : (payloads || [])
          .map((payload) => getPlanningSuggestions(payload?.planning))
          .find((suggestions) => suggestions.length) || [];
      setAiSearchSuggestions(tierSuggestions);
      // DS normally nests the outcome under planning, but keep the proxy's
      // top-level fallback meaningful for older/upstream responses too.
      const outcome = getPlanningOutcome(topPlanning) || getPlanningOutcome({ outcome: plan?.outcome });
      if (runId !== aiRunIdRef.current) return; // superseded by a newer AI search

      if (outcome === 'degraded_planner') {
        console.warn('[ai-search] DS returned a degraded planner result', {
          ref_id: refId || null,
          reason: topPlanning?.reason || topPlanning?.planner?.reason || null,
        });
      }

      if (outcome === 'unsupported_combination') {
        const message = String(topPlanning?.reason || 'This combination of filters is not currently supported.').trim();
        showUnappliedPrompt(message);
        return;
      }

      if (!Array.isArray(payloads) || payloads.length === 0) {
        showUnappliedPrompt('AI could not produce an executable search plan for this request.');
        return;
      }

      let matchedIndex = -1;
      let matchedMapped = null;
      let matchedPlanning = null;
      let firstExecutableCandidate = null;
      const unsupportedOnlyItems = [];
      const unmappedItems = [];
      const probeDiagnostics = [];
      let searchFailureMessage = null;
      const plannedTiers = payloads.map((tierValue) => {
        const tier = tierValue || {};
        const tierPlanning = tier.planning || topPlanning;
        const normalizedArgs = normalizeAiSearchArgs(tier);
        const mappedFromPlan = mapArgsToFilters(normalizedArgs, sdui.config, tierPlanning);
        const mapped = {
          ...mappedFromPlan,
          activePlatforms: getPlanScopedAiNetworks(mappedFromPlan.activePlatforms),
        };
        const unsupported = getPlanningUnsupported(tierPlanning);
        const hasExplicitSubject = hasExplicitPlanningSubject(tierPlanning, normalizedArgs, mapped);
        const hasExplicitNetwork = hasExplicitNetworkSelection(tier.args, mapped);
        return {
          tier,
          mapped,
          unsupported,
          planning: tierPlanning,
          hasExplicitSubject,
          hasExplicitNetwork,
          // A direct network instruction such as "select ChatGPT network" is
          // a valid search even without a keyword/filter. Do not broaden an
          // instruction-only prompt: only DS's explicit args.network unlocks
          // this platform-only execution path.
          hasExecutableSearch: (hasExplicitSubject || hasExplicitNetwork) && (
            hasExecutableMappedSearch(mapped) || hasExplicitNetwork
          ),
        };
      });
      // If any fallback tier explicitly reports an unsupported operation, do
      // not probe empty tiers: an empty/default tier would otherwise become a
      // broad search for an instruction-only prompt.
      const hasPlanningUnsupported = plannedTiers.some(
        ({ unsupported }) => unsupported.length > 0,
      );

      // Probe each executable tier in order; stop at the first that returns results.
      for (let i = 0; i < plannedTiers.length; i++) {
        const {
          tier,
          mapped,
          unsupported,
          planning,
          hasExplicitSubject,
          hasExecutableSearch,
        } = plannedTiers[i];
        const diagnostic = {
          tier: i,
          label: tier.label || null,
          argsFields: Object.keys(tier.args || {}),
          fullPayloadFields: Object.keys(tier.full_payload || {}),
          planningFields: Object.keys(planning || {}),
          unsupportedCount: unsupported.length,
          subjectMissing: String(planning?.search_term_role || '').trim().toLowerCase() === 'subject' && !hasExplicitSubject,
          quickFilterRequested: Boolean(getPlanningQuickFilterId(planning)),
          mappedFields: Object.keys(mapped.filterValues || {}),
          unmapped: mapped.unmappedDetails || [],
        };

        if (hasPlanningUnsupported && !hasExecutableSearch) {
          diagnostic.result = 'unsupported_only';
          unsupportedOnlyItems.push(...unsupported);
          probeDiagnostics.push(diagnostic);
          continue;
        }
        if (mapped.unmappedDetails?.length) {
          // An unmapped planner field would make the result broader than the
          // request. Skip that tier instead of executing only a partial query;
          // DS's explicit planning.unsupported metadata remains the safe path
          // for intentionally ignored instructions.
          diagnostic.result = 'unmapped_error';
          unmappedItems.push(...mapped.unmappedDetails);
          probeDiagnostics.push(diagnostic);
          continue;
        }
        if (hasExecutableSearch && !firstExecutableCandidate) {
          firstExecutableCandidate = { index: i, mapped, planning: planning || null };
        }

        let data = null;
        try {
          data = await fetchAds(buildProbeParams(mapped, {
            refId,
            tierIndex: i,
            dsHash: getPlanningTier(planning, i)?.hash || null,
            probe: true,
          }), {
            signal: controller.signal,
          });
        } catch (err) {
          if (controller.signal.aborted || runId !== aiRunIdRef.current) return;
          diagnostic.result = 'probe_failed';
          searchFailureMessage ||= formatSearchFailureMessage(err);
          diagnostic.error = searchFailureMessage;
          probeDiagnostics.push(diagnostic);
          continue; // probe failure → treat as no results, fall through to next tier
        }
        if (runId !== aiRunIdRef.current) return; // superseded mid-probe
        diagnostic.total = totalFromData(data);
        diagnostic.backendTotal = data?.meta?.total ?? null;
        if (diagnostic.total > 0 && getPlanningTier(planning, i)?.expectations?.length) {
          const expectationReport = verifyAiExpectations(
            getPlanningTier(planning, i).expectations,
            data.rawAds || data.ads || [],
          );
          if (import.meta.env.DEV || import.meta.env.VITE_AI_SEARCH_DIAGNOSTICS === 'true') {
            console.info('[ai-search] tier verification', {
              ref_id: refId || null,
              tier: i,
              ds_hash: getPlanningTier(planning, i)?.hash || null,
              report: expectationReport,
            });
          }
        }
        if (data?.errors && typeof data.errors === 'object' && Object.keys(data.errors).length > 0) {
          searchFailureMessage ||= formatSearchFailureMessage({ errors: data.errors });
          diagnostic.errors = data.errors;
        }
        diagnostic.result = diagnostic.total > 0 ? 'selected' : (diagnostic.errors ? 'search_failed' : 'empty');
        probeDiagnostics.push(diagnostic);
        if (diagnostic.total > 0) {
          matchedIndex = i;
          matchedMapped = mapped;
          matchedPlanning = planning || null;
          break;
        }
      }

      if (matchedIndex === -1) {
        if (searchFailureMessage) {
          // Common Search can return HTTP 200 with per-network errors. Keep
          // that controller message as the explanation instead of misreporting
          // the failure as an unsupported planner request.
          showUnappliedPrompt(searchFailureMessage);
          return;
        } else if (firstExecutableCandidate) {
          // A valid subject/filter had no results. Commit that supported tier so
          // the existing empty-result behavior remains unchanged.
          matchedIndex = firstExecutableCandidate.index;
          matchedMapped = firstExecutableCandidate.mapped;
          matchedPlanning = firstExecutableCandidate.planning;
        } else if (hasPlanningUnsupported) {
          // No Common Ads Search call was made for this prompt, so the reason is
          // shown while the unfiltered library is loaded instead.
          showUnappliedPrompt(formatPlanningUnsupportedMessage(unsupportedOnlyItems));
          return;
        } else if (unmappedItems.length > 0) {
          const fields = [...new Set(unmappedItems.map((item) => item.field).filter(Boolean))];
          showUnappliedPrompt(`AI could not apply these requested filters: ${fields.join(', ')}.`);
          return;
        } else if (plannedTiers.some(({ planning }) => planning && Object.keys(planning).length > 0)) {
          // A DS-planned prompt with no executable subject/filter must not
          // degrade into a platform-only or empty default search. Keep the
          // prompt visible and explain what the user can do next.
          const subjectMissing = plannedTiers.some((candidate) => candidate.subjectMissing);
          const message = String(
            topPlanning?.reason ||
            (subjectMissing
              ? 'AI could not apply the requested topic or advertiser. Please try again.'
              : 'AI could not identify a searchable subject or supported filter in that request.'),
          ).trim();
          showUnappliedPrompt(message);
          return;
        } else {
          // Older DS responses without planning metadata retain the legacy
          // fallback so this guard remains backwards-compatible during rollout.
          matchedIndex = 0;
          matchedMapped = plannedTiers[0].mapped;
          matchedPlanning = plannedTiers[0].planning || topPlanning;
        }
      }

      const selectedPlanning = matchedPlanning || topPlanning;
      const selectedSuggestions = getPlanningSuggestions(selectedPlanning);
      if (selectedSuggestions.length) setAiSearchSuggestions(selectedSuggestions);
      setAiSearchSummary(getPlanningSummary(selectedPlanning, matchedIndex, topPlanning));
      setAiSearchNote(getPlanningNote(selectedPlanning, topPlanning));
      commit(
        matchedMapped,
        selectedPlanning,
        matchedIndex,
        refId,
        topPlanning,
      );

      let currentTierIndex = matchedIndex;
      aiBroadenSearchRef.current = () => {
        if (runId !== aiRunIdRef.current) return;
        const nextTier = findNextExecutablePlanningTier(plannedTiers, currentTierIndex);
        if (!nextTier) {
          showToast('No broader AI interpretation is available for this search.', 'notice', 3000, 'below-filters', 'ai-search');
          return;
        }

        currentTierIndex = nextTier.index;
        clearAiSearchDisplay();
        const nextPlanning = nextTier.planning || topPlanning;
        setAiSearchSummary(getPlanningSummary(nextPlanning, nextTier.index, topPlanning));
        setAiSearchNote(getPlanningNote(nextPlanning, topPlanning));
        commit(
          nextTier.mapped,
          nextPlanning,
          nextTier.index,
          refId,
          topPlanning,
        );
        showToast('Broadened your search while keeping your AI prompt.', 'success', 3000, 'below-filters', 'ai-search');
      };

      if (matchedIndex > 0) {
        showToast("Broadened your search to find results", "success", 3000, "below-filters", "ai-search");
      }
      const selectedTierMeta = getPlanningTier(selectedPlanning, matchedIndex);
      if (selectedTierMeta?.changed_subject || selectedTierMeta?.added_inferences?.length) {
        const inferred = Array.isArray(selectedTierMeta.added_inferences)
          ? selectedTierMeta.added_inferences.join(', ')
          : '';
        showToast(
          inferred
            ? `AI broadened the search and added: ${inferred}.`
            : 'AI broadened the search to find relevant results.',
          'notice',
          7000,
          'below-filters',
          'ai-search',
        );
      }
      const selectedUnsupported = getPlanningUnsupported(selectedPlanning);
      if (selectedUnsupported.length > 0) {
        showToast(
          formatPlanningUnsupportedMessage(selectedUnsupported),
          "notice",
          8000,
          "below-filters",
          "ai-search",
        );
      }
      if (matchedMapped.unmappedDetails?.length) {
        console.warn('[ai-search] unmapped planner fields were not applied', {
          fields: matchedMapped.unmappedDetails,
          network: matchedMapped.activePlatforms,
        });
      }
      // Diagnostics are field-level by design: staging can compare planner,
      // probe, committed, and final-request shapes without logging prompt
      // values, ad data, tokens, or other user content.
      if (import.meta.env.DEV || import.meta.env.VITE_AI_SEARCH_DIAGNOSTICS === 'true') {
        const finalRequestFields = Object.keys(buildProbeParams(matchedMapped));
        console.info('[ai-search] plan diagnostics', {
          ref_id: refId || null,
          tiers: payloads.map((tier, tierIndex) => ({
            tier: tierIndex,
            label: tier?.label || null,
            argsFields: Object.keys(tier?.args || {}),
            fullPayloadFields: Object.keys(tier?.full_payload || {}),
          })),
          probes: probeDiagnostics,
          selectedTier: matchedIndex,
          committedFields: Object.keys(matchedMapped.filterValues || {}),
          visibleControlFields: Object.keys(matchedMapped.filterValues || {}),
          finalRequestFields,
          committedNetworks: matchedMapped.activePlatforms,
        });
      }
    } catch (err) {
      if (controller.signal.aborted || runId !== aiRunIdRef.current) return;
      trackProductEvent('feature_error', { entry_point: 'header', error_type: classifyError(err), feature_name: 'ad_search', ...getNetworkContext(sdui.activePlatforms), request_context: 'search', search_mode: 'ai', search_type: 'keyword' });
      const msg = /unauthor/i.test(err?.message || '')
        ? 'Please login to search'
        : formatSearchFailureMessage(err);
      // Do not leave the previous AI result on screen after a planner/API
      // failure. Keep the failed prompt visible for this session; the cleanup
      // marker prevents it from being restored beside the Ads Library later.
      showUnappliedPrompt(msg);
    } finally {
      if (runId === aiRunIdRef.current) {
        setAiSearchLoading(false);
        aiAbortRef.current = null;
      }
    }
  }, [clearAiSearchDisplay, guestGuard, dispatch, dismissAiToast, getPlanScopedAiNetworks, resetAiSearchState, restoreAiOwnedPlatforms, sdui, showToast]);

  // Explicitly turning the AI toggle OFF abandons the AI search: clear the
  // AI-applied query + filters so nothing lingers on screen or gets restored on
  // refresh (the committed search otherwise persists via tab storage + history
  // snapshot, same as a manual search). This is distinct from merely flipping the
  // input mode, and from the auto-reset when the upstream goes unhealthy (which
  // keeps results — a failed health probe isn't a "leave AI search" intent).
  const exitAiSearch = useCallback(() => {
    resetAiSearchState();
  }, [resetAiSearchState]);

  // A user can remove or edit AI-applied chips from the sidebar or result bar
  // without going through the header. Compare only the filter keys committed
  // by the AI plan, so unrelated manual filters do not mask that change. A
  // keyword-only AI search has no snapshot and intentionally keeps its prompt.
  useEffect(() => {
    const snapshot = aiPromptFilterSnapshotRef.current;
    if (!ui.aiPrompt || aiSearchLoading || !snapshot) return;
    const aiFilterChanged = Object.entries(snapshot).some(([key, value]) => (
      JSON.stringify(sdui.filterValues?.[key]) !== JSON.stringify(value)
    ));
    if (!aiFilterChanged) return;

    // Removing a Quick Filter chip changes the temporary preset layer, not
    // the prompt that produced the underlying result. When the prompt-owned
    // snapshot still matches, keep the prompt active and drop the temporary
    // layer marker instead of resetting to the unfiltered Ads Library.
    const promptBaseSnapshot = aiPromptBaseFilterSnapshotRef.current;
    if (
      promptBaseSnapshot !== null &&
      Object.entries(promptBaseSnapshot).every(([key, value]) => (
        JSON.stringify(sdui.filterValues?.[key]) === JSON.stringify(value)
      ))
    ) {
      aiPromptFilterSnapshotRef.current = Object.keys(promptBaseSnapshot).length
        ? { ...promptBaseSnapshot }
        : null;
      aiPromptBaseFilterSnapshotRef.current = null;
      return;
    }

    clearAiPromptState();
  }, [
    aiSearchLoading,
    clearAiPromptState,
    sdui.filterValues,
    ui.aiPrompt,
  ]);

  // Recent Activity ("Today / Yesterday / Last Week / Last Month") click on the
  // competitor analytics table → land on the ads library searching that
  // advertiser, with the matching seen-date range and the advertiser's
  // platforms pre-selected.
  //   last_7  → the 7 days ending one day before today (today-7 … yesterday)
  //   last_30 → the 30 days ending one day before today (today-30 … yesterday)
  const handleRecentActivityClick = useCallback((advertiserName, period, platforms) => {
    if (guestGuard("Please login to search", {})) return;

    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const endOfYesterday = new Date(startOfToday);
    endOfYesterday.setDate(endOfYesterday.getDate() - 1);
    endOfYesterday.setHours(23, 59, 59);

    let range;
    switch (period) {
      case "today":
        range = [startOfToday, now];
        break;
      case "yesterday": {
        const yStart = new Date(startOfToday);
        yStart.setDate(yStart.getDate() - 1);
        range = [yStart, endOfYesterday];
        break;
      }
      case "last_7": {
        const start = new Date(startOfToday);
        start.setDate(start.getDate() - 7);
        range = [start, endOfYesterday];
        break;
      }
      case "last_30": {
        // Exactly one month before yesterday → yesterday (e.g. 11/05 → 11/06).
        const start = new Date(endOfYesterday);
        start.setMonth(start.getMonth() - 1);
        range = [start, endOfYesterday];
        break;
      }
      default:
        range = null;
    }

    const pls = (platforms || [])
      .map((p) => String(p).toLowerCase())
      .filter(Boolean);
    if (pls.length) {
      sdui.setActivePlatforms(pls);
      dispatch(setSpecificPlatforms(pls));
      // A specific competitor platform set is being selected — not the "All"
      // tab. The seen-date filter_applied event fired synchronously by the
      // handleDateChange call below resolves its network context from this ref,
      // and the effect that keeps it in sync only runs after this render, so
      // set it now or the event inherits the previous page's "all" scope
      // instead of the platforms the user just drilled into.
      sdui.setAnalyticsAllPlatformsSelected(false);
    }

    // This click is meaningful even when the selected period contains zero ads,
    // so record the Project action independently of any subsequent ad view.
    trackProductEvent('project_recent_activity_selected', {
      filter_name: `project_recent_activity_${period}`,
      entry_point: 'projects',
      feature_name: 'competitor_recent_activity',
      ...getNetworkContext(pls),
      request_context: 'search',
    });

    handleSearch(advertiserName, "advertiser", undefined, { entryPoint: 'projects' });
    // forceTrack: "Last Month" etc. compute the same date-based range no
    // matter which advertiser row was clicked, so a second click (different
    // advertiser, same day) can produce a value identical to what's already
    // active — force the GA hit so every explicit stat click is tracked,
    // not just ones that happen to change the resulting filter value.
    if (range) handleDateChange("ad_seen", range, 'projects', true);
    // Fold the upcoming filter snapshot into the page-navigation history entry so
    // one browser Back returns to the project's Competitor Analytics view.
    coalesceNextHistoryWrite();
    dispatch(setActivePage("ads"));
  }, [guestGuard, dispatch, sdui, handleSearch]);

  // Top Country click on the competitor analytics table → land on the ads
  // library searching that advertiser with ONLY the country filter applied —
  // any other active filter (date, CTA, category, …) is cleared — and the
  // advertiser's platforms pre-selected.
  //   countries: a single code ("US") or the competitor's full list (= "All").
  const handleCountryClick = useCallback((advertiserName, countries, platforms) => {
    if (guestGuard("Please login to search", {})) return;

    const list = (Array.isArray(countries) ? countries : [countries])
      .map((c) => String(c || "").trim().toUpperCase())
      .filter(Boolean);

    const pls = (platforms || [])
      .map((p) => String(p).toLowerCase())
      .filter(Boolean);
    if (pls.length) {
      sdui.setActivePlatforms(pls);
      dispatch(setSpecificPlatforms(pls));
    }

    // Replace the whole filter state — wipes every previously applied filter
    // and leaves only the clicked country/countries.
    const countryDisplayNames = typeof Intl !== 'undefined' && Intl.DisplayNames
      ? new Intl.DisplayNames(['en'], { type: 'region' })
      : null;
    const selectedCountryNames = list.map((country) => {
      if (country === 'ALL') return 'Global Reach';
      if (!countryDisplayNames || !/^[A-Z]{2}$/.test(country)) return country;
      try {
        return countryDisplayNames.of(country) || country;
      } catch {
        return country;
      }
    });
    const countryFilterLabel = (selectedCountryNames.length > 1
      ? 'all_countries'
      : selectedCountryNames[0] || 'unknown')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '');

    // This programmatic Project navigation bypasses the normal sidebar filter
    // tracker, so explicitly record the readable selected country.
    trackProductEvent('filter_applied', {
      filter_name: `project_country_${countryFilterLabel}`,
      filter_values: selectedCountryNames.join(','),
      entry_point: 'projects',
      feature_name: 'competitor_country',
      ...getNetworkContext(pls),
      request_context: 'search',
    });

    sdui.setAllFilters(list.length ? { country_filter: list } : {});

    handleSearch(advertiserName, "advertiser");
    // Fold the upcoming filter snapshot into the page-navigation history entry so
    // one browser Back returns to the project's Competitor Analytics view.
    coalesceNextHistoryWrite();
    dispatch(setActivePage("ads"));
  }, [guestGuard, dispatch, sdui, handleSearch]);

  // Keyword Explorer "Top advertisers" click → land on the ads library
  // searching that advertiser (Google platform), closing the intel modals
  // since we're navigating away from them.
  const handleIntelAdvertiserClick = useCallback((advertiserName) => {
    if (guestGuard("Please login to search", {})) return;
    if (
      !canUseCapability("intelligence.keyword_explorer.open_ads_library") ||
      !canUseCapabilityOnNetwork("ads.search", "google")
    ) {
      dispatch(openModal("isPricingModalOpen"));
      return;
    }
    setKeywordExplorer(null);
    setAdvertiserProfile(null);
    if (selectedAdForAnalytics) closeAnalyticsModal({ preserveHistory: true });
    setCloseDetailSignal((n) => n + 1);
    sdui.setActivePlatforms(["google"]);
    dispatch(setSpecificPlatforms(["google"]));
    exitSpecialPages();
    handleSearch(advertiserName, "advertiser");
    coalesceNextHistoryWrite();
    dispatch(setActivePage("ads"));
  }, [guestGuard, dispatch, sdui, handleSearch, selectedAdForAnalytics, canUseCapability, canUseCapabilityOnNetwork]);

  useEffect(() => {
    if (!isAuthenticated) return;
    const params = new URLSearchParams(window.location.search);
    let advertiser = params.get('advertiser');
    let platform = params.get('platform');
    if (!advertiser) {
      const pending = sessionStorage.getItem('pendingSearch');
      if (pending) {
        try {
          const parsed = JSON.parse(pending);
          advertiser = parsed.advertiser;
          platform = parsed.platform;
        } catch {}
      }
    }
    if (advertiser) {
      sessionStorage.removeItem('pendingSearch');
      handleSearch(advertiser, 'advertiser', platform || 'facebook');
      window.history.replaceState({}, '', '/');
      return;
    }
    // Keyword deep link (e.g. from the keyword-notification email):
    //   /?keyword=insurance  → run a keyword search for that term. Optional
    // &platform= pre-selects a network; omitted → search across all networks.
    const keyword = params.get('keyword');
    if (keyword) {
      handleSearch(keyword, 'keyword', platform || undefined);
      window.history.replaceState({}, '', '/');
      return;
    }
    // Domain deep link (e.g. from a first-ad push notification for a domain search):
    //   /?domain=example.com  → run a domain search for that value. Optional
    // &platform= pre-selects a network; omitted → search across all networks.
    const domainParam = params.get('domain');
    if (domainParam) {
      handleSearch(domainParam, 'domain', platform || undefined);
      window.history.replaceState({}, '', '/');
      return;
    }
    // Platform-only deep link (e.g. from the daily data-report email):
    //   /?platform=instagram  → pre-select Instagram, land on the default
    // ads view. No advertiser is searched; we just set the network filter.
    if (platform) {
      const valid = ['facebook', 'instagram', 'youtube', 'google', 'gdn',
                     'native', 'linkedin', 'reddit', 'quora', 'pinterest', 'tiktok'];
      const key = String(platform).toLowerCase();
      if (valid.includes(key)) {
        dispatch(setSpecificPlatforms([key]));
        window.history.replaceState({}, '', '/');
      }
    }
  }, [isAuthenticated, dispatch]);

  // After login, restore an allow-listed deep-link destination saved before the
  // aMember redirect (e.g. a /projects link opened while logged out). The
  // url→state sync effect then promotes the path to the right activePage.
  useEffect(() => {
    if (!isAuthenticated) return;
    const pendingRedirect = sessionStorage.getItem('pendingRedirect');
    if (!pendingRedirect) return;
    sessionStorage.removeItem('pendingRedirect');
    if (
      isSafeDeepLink(pendingRedirect) &&
      window.location.pathname !== pendingRedirect.split('?')[0]
    ) {
      navigate(pendingRedirect);
    }
  }, [isAuthenticated, navigate]);

  const handleExportAll = useCallback(async () => {
    try {
      const permittedPlatforms = Array.isArray(planAllowedPlatforms)
        ? sdui.effectivePlatforms.filter((network) =>
            isCustomPlan
              ? isPlanNetworkAllowed(planAllowedPlatforms, network)
              : isAdsSearchNetworkAllowed(planAllowedPlatforms, network)
          )
        : sdui.effectivePlatforms;
      const _fv = sdui.filterValues || {};
      const _ok = (v) => v && v !== 'NA' && !(Array.isArray(v) && (v.length === 0 || v.every(x => x === 'NA' || x === '' || x == null)));
      const _exportBudgetActive = Object.entries(_fv).some(([k, v]) => k.toLowerCase().includes('budget') && _ok(v));
      const _BNETS = ['facebook', 'instagram', 'youtube'];
      const exportPlatforms = _exportBudgetActive
        ? (permittedPlatforms.filter(p => _BNETS.includes(p.toLowerCase())).length > 0
            ? permittedPlatforms.filter(p => _BNETS.includes(p.toLowerCase()))
            : permittedPlatforms)
        : permittedPlatforms;
      const activePlatform = permittedPlatforms.find(p => p.toLowerCase() !== 'tiktok') || permittedPlatforms[0] || 'facebook';
      trackEvent('ExportAds', {
        network: isAllActive ? 'All' : (exportPlatforms.length === 1 ? exportPlatforms[0] : exportPlatforms.join(',')),
      });
      const result = await fetchAdsForExport({ ...sdui.filterValues, activePlatforms: exportPlatforms, activePlatform, searchQuery: ui.searchQuery, searchTerms: resolveSearchTerms(ui.searchList, ui.searchQuery, ui.searchIn), searchIn: ui.searchIn, exactSearch: ui.exactSearch, selCategories: sdui.selCategories, selCountries: sdui.selCountries, sortBy: sdui.sortBy });
      trackProductEvent('feature_completed', { entry_point: 'dashboard', feature_name: 'ad_export', filter_count_bucket: getFilterCountBucket(sdui.filterValues), ...getNetworkContext(isAllActive ? [] : exportPlatforms), request_context: 'export', search_mode: 'standard', search_type: String(ui.searchIn || 'keyword').toLowerCase() });
      // Also report under the shared 'ad_action' event (action_name: export_ads) —
      // same event other ad-card/detail actions (ad_analytics, show_original, ...)
      // report under, so Export_ads shows up in that breakdown too.
      trackAdAction('export_ads', { entry_point: 'dashboard', feature_name: 'ad_export', filter_count_bucket: getFilterCountBucket(sdui.filterValues), ...getNetworkContext(isAllActive ? [] : exportPlatforms), request_context: 'export', search_mode: 'standard', search_type: String(ui.searchIn || 'keyword').toLowerCase() });
      return result;
    } catch (err) {
      trackProductEvent('feature_error', { entry_point: 'dashboard', error_type: classifyError(err), feature_name: 'ad_export', ...getNetworkContext(sdui.effectivePlatforms), request_context: 'export' });
      return [];
    }
  }, [isCustomPlan, planAllowedPlatforms, sdui, ui]);

  const handleAnalyzeAd = async (ad) => {
    setSelectedAdForAI(ad);
    setIsAnalyzing(true);
    setAiAnalysis("");
    trackEvent('aiAnalyze', { ad_id: ad?.adId ?? ad?.id, network: ad?.network ?? 'NA' });
    try {
      const prompt = buildAuditPrompt(ad);
      const result = await fetchGemini(prompt);
      setAiAnalysis(result);
    } catch {
      setAiAnalysis("Analysis unavailable.");
    } finally {
      setIsAnalyzing(false);
    }
  };

  const handleGenerateCampaign = async () => {
    setIsGeneratingStrategy(true);
    dispatch(openModal('isCampaignModalOpen'));
    setCampaignStrategy("");
    try {
      const prompt = buildCampaignPrompt(ads);
      const result = await fetchGemini(prompt);
      setCampaignStrategy(result);
    } catch {
      setCampaignStrategy("Strategy generation failed.");
    } finally {
      setIsGeneratingStrategy(false);
    }
  };

  const analyticsNavigation = useMemo(() => {
    if (analyticsNavigationContext?.items?.length) {
      return getDashboardAdNavigation(
        analyticsNavigationContext.items,
        selectedAdForAnalytics,
        analyticsNavigationContext.visualOrder || [],
      );
    }

    // Saved-ad and direct-URL analytics can open without an AdGrid context.
    // Preserve their previous sequential behavior while still avoiding an
    // ambiguous strict-id find on every arrow click.
    const indexedAds = visibleAds.map((ad, index) => ({
      ...ad,
      _dashboardIndex: index,
    }));
    const selectedId =
      selectedAdForAnalytics?.internalId ?? selectedAdForAnalytics?.adId ?? selectedAdForAnalytics?.id;
    const selectedNetwork = String(
      selectedAdForAnalytics?.network || "",
    ).toLowerCase();
    const fallbackIndex = indexedAds.findIndex((ad) => {
      const sameId = String(ad.internalId ?? ad.adId ?? ad.id) === String(selectedId);
      const adNetwork = String(ad.network || "").toLowerCase();
      return sameId && (!selectedNetwork || adNetwork === selectedNetwork);
    });
    const indexedSelected =
      fallbackIndex >= 0
        ? indexedAds[fallbackIndex]
        : selectedAdForAnalytics;

    return getDashboardAdNavigation(indexedAds, indexedSelected);
  }, [
    analyticsNavigationContext,
    selectedAdForAnalytics,
    visibleAds,
  ]);

  if (authLoading && !_isPublicRoute) return null;
  if (!isAuthenticated && !_isPublicRoute) {
    const _params = new URLSearchParams(window.location.search);
    const _advertiser = _params.get('advertiser');
    if (_advertiser) {
      sessionStorage.setItem('pendingSearch', JSON.stringify({
        advertiser: _advertiser,
        platform: _params.get('platform') || 'facebook',
      }));
    }
    // Deep-link guard: the aMember login round-trip drops the original path
    // (user comes back at `/?token=…`). Remember an allow-listed in-app
    // destination (e.g. /projects) so we can restore it once authenticated.
    const _intended = window.location.pathname + window.location.search;
    if (isSafeDeepLink(_intended)) {
      sessionStorage.setItem('pendingRedirect', _intended);
    }
    window.location.href = AMEMBER_LOGIN_REDIRECT;
    return null;
  }
  if (!checkIsLoggedIn() && !_isPublicRoute && _isAdAnalyticsUrl) {
    window.location.href = AMEMBER_LOGIN_REDIRECT;
    return null;
  }

  // Shared by the Sidebar nav and the installed-app BottomNav.
  const handleNavPageChange = (val) => {
    if (guest?.isPublicLanding) { guest.showGuestWarning('Please login to access this feature'); return; }
    if (guest?.advertiserLanding && guest?.isRestricted) { guest.showGuestWarning('Please login to access this feature'); return; }
    if (val === 'intelligence') {
      // Own URL so reload stays on Market Trends (URL-sync effect sets state).
      navigate('/market-trends');
      exitSpecialPages();
      return;
    }
    if (location.pathname === '/market-trends') navigate('/');
    dispatch(setActivePage(val));
    exitSpecialPages();
  };
  // These three page flags are mutually exclusive, but were being cleared
  // independently at different call sites — e.g. the generic nav handler only
  // ever cleared showSavedAdsPage, so leaving MySpace via "Ads Library" (or any
  // other nav action) left showMySpacePage stuck true, and the state→URL effect
  // then force-navigated back to /my-space even after an explicit navigate('/').
  // One shared helper, used everywhere a page is exited, removes that whole bug
  // class instead of patching each call site to remember all three flags.
  const exitSpecialPages = () => {
    dispatch(setShowSavedAdsPage(false));
    dispatch(setShowMySpacePage(false));
    dispatch(setShowProfilePage(false));
  };

  const handleToggleSavedAdsPage = () => {
    if (guest?.advertiserLanding && guest?.isRestricted) { guest.showGuestWarning('Please login to access this feature'); return; }
    const next = !ui.showSavedAdsPage;
    dispatch(setActivePage('ads'));
    exitSpecialPages();
    if (next) dispatch(setShowSavedAdsPage(true));
  };

  const handleToggleMySpacePage = () => {
    const next = !ui.showMySpacePage;
    dispatch(setActivePage('ads'));
    exitSpecialPages();
    if (next) dispatch(setShowMySpacePage(true));
  };

  // Bell → "New ads found for X" click. Runs the same search as the header search
  // bar, then — if the user is on any other page (Projects, Keywords Explorer,
  // Market Trends, Saved, MySpace, Profile) — switches to the Ads Library so the
  // results for that term/platform are actually shown. Same page switch as
  // AllProjects' onNavigateToAds: let the search state flush a frame before the
  // Ads Library mounts so its first fetch doesn't race the update.
  const handleNotificationSearch = (query, type, platform) => {
    handleSearch(query, type, platform, { showScraperToast: true });
    const onAdsLibrary = ui.activePage === 'ads'
      && !ui.showSavedAdsPage && !ui.showMySpacePage && !ui.showProfilePage;
    if (onAdsLibrary) return;
    exitSpecialPages();
    if (location.pathname === '/market-trends') navigate('/');
    coalesceNextHistoryWrite();
    window.requestAnimationFrame(() => dispatch(setActivePage('ads')));
  };

  const handleOpenMySpaceImage = (jobId) => {
    if (!jobId) return;
    // The route is the single source of truth here. The URL→state effect above
    // adopts MySpace after navigation; dispatching the page flag first lets the
    // state→URL effect race this navigation and create a second /myspace entry.
    navigate(`/myspace?highlight=${encodeURIComponent(jobId)}`);
  };

  const handleShowProfilePage = (tab = 'credits') => {
    dispatch(setActivePage('ads'));
    exitSpecialPages();
    dispatch(setProfileTab(tab));
    dispatch(setShowProfilePage(true));
  };

  // AI Recreate modal — state owned here (parent), same shape as the other
  // modals in this codebase (e.g. CampaignModal's isGenerating/strategy props).
  const [recreateModalAd, setRecreateModalAd] = useState(null);
  const [mySpaceRefreshVersion, setMySpaceRefreshVersion] = useState(0);
  // Mounted once here (not inside RecreateModal) so a job's completion toast
  // survives closing the modal and reopening it for a different ad — see
  // useActiveRecreateJobs.jsx for why that matters.
  const { trackJob: trackRecreateJob } = useActiveRecreateJobs({
    onShowToast: showToast,
    onViewMySpace: handleToggleMySpacePage,
  });

  // No AI Recreate access → /myspace and /profile don't exist for this user:
  // send them home (replace, so Back doesn't bounce them into it again) and
  // drop any open Recreate modal. Waits for the access answer so a user who
  // DOES have access isn't kicked out on a hard reload.
  useEffect(() => {
    if (!imageGenAccessResolved || imageGenEnabled) return;
    const p = location.pathname;
    if (p === '/my-space' || p === '/myspace' || p.startsWith('/profile')) navigate('/', { replace: true });
    setRecreateModalAd(null);
  }, [imageGenAccessResolved, imageGenEnabled, location.pathname, navigate]);
  const openRecreate = imageGenEnabled ? (ad) => setRecreateModalAd(ad) : undefined;
  const showMySpaceIfEnabled = imageGenEnabled ? handleToggleMySpacePage : undefined;
  const showProfileIfEnabled = imageGenEnabled ? handleShowProfilePage : undefined;
  const [mySpaceOriginalAd, setMySpaceOriginalAd] = useState(null);
  const handleOpenMySpaceOriginalAd = useCallback(async ({ network, adId, ad }) => {
    if (!network || !adId) return;
    try {
      const exactAd = ad || (await fetchLandingAd(network, adId))?.ads?.[0];
      if (!exactAd) throw new Error('Ad not found');
      setLandingAd(null);
      exitSpecialPages();
      dispatch(setActivePage('ads'));
      navigate('/');
      setMySpaceOriginalAd({ key: `${network}:${adId}:${Date.now()}`, ad: exactAd });
    } catch {
      showToast('Could not open the original ad right now.', 'error');
    }
  }, [dispatch, navigate, showToast]);

  return (
    <div
      className="h-screen pwa:h-[100dvh] pwa:pt-[env(safe-area-inset-top)] flex flex-col font-sans selection:bg-[#3762c1]/20 overflow-hidden transition-colors duration-300"
      // CSS variables (set on <html> by useTheme) instead of the theme context:
      // reading the context here re-rendered the entire app on every theme
      // toggle, which made the switch stall on phones. Same colours.
      style={{ backgroundColor: "var(--color-bg)", color: "var(--color-text)" }}
    >
      <Header
        // Installed phone app only: tapping the logo goes back to the Ads
        // Library, same as the bottom nav's first tab. Website unchanged.
        onLogoClick={isInstalledMobile ? () => handleNavPageChange('ads') : undefined}
        isSidebarOpen={ui.isSidebarOpen}
        setIsSidebarOpen={(val) => dispatch(setSidebarOpen(val))}
        committedQuery={ui.searchQuery}
        aiPrompt={ui.aiPrompt}
        onSearch={(query, type, platform) =>
          handleSearch(query, type, platform, { showScraperToast: true })
        }
        // bumped by handleCustomKeywordSearch → Header leaves Ask AI mode
        normalSearchRequest={normalSearchRequest}
        onAiSearch={runAiSearch}
        onExitAiSearch={exitAiSearch}
        onClearAiSearch={clearAiSearchFilters}
        onCancelAiSearch={exitAiSearch}
        onAiModeChange={handleAiModeChange}
        aiSearchAvailable={aiSearchAvailable}
        aiSearchChecked={aiSearchChecked}
        aiSearchLoading={aiSearchLoading}
        onAiSuggestionsDismiss={clearAiSearchDisplay}
        onCreditsOpenChange={handleCreditsOpenChange}
        onNotifOpenChange={setNotifPanelOpen}
        onSearchDropdownOpenChange={handleSearchDropdownOpenChange}
        searchIn={ui.searchIn}
        setSearchIn={guestSetSearchIn}
        searchQuery={ui.searchQuery}
        searchTerms={resolveSearchTerms(ui.searchList, ui.searchQuery, ui.searchIn)}
        setSearchQuery={guestSetSearchQuery}
        exactSearch={ui.exactSearch}
        setExactSearch={guestSetExactSearch}
        showExactSearchToggle={isProjectSearch}
        onProjectSearchEnd={() => setIsProjectSearch(false)}
        onGenerateStrategy={handleGenerateCampaign}
        sdui={sdui}
        setActiveTab={(val) => dispatch(setActiveTab(val))}
        // Saved/MySpace/Profile have no use for the ads search bar — Header hides it for "projects".
        activePage={(ui.showSavedAdsPage || ui.showMySpacePage || ui.showProfilePage) ? "projects" : ui.activePage}
        isLanding={!!landingAd}
        isScrolled={isHeaderScrolled}
        specificPlatforms={ui.specificPlatforms}
        setSpecificPlatforms={(val) => dispatch(setSpecificPlatforms(val))}
        platformOptions={platformOptions}
        allowedPlatforms={adsAllowedPlatforms}
        sortTabs={sortTabs}
        isAllActive={isAllActive}
        handleAllClick={handleAllClick}
        handlePlatformClick={handlePlatformClick}
        onDateChange={handleDateChange}
        isFilterRestricted={isFilterRestricted}
        onDateRestricted={() => showUpgradeOrLoginPrompt("Please login to filter by date")}
        onSortRestricted={() => showUpgradeOrLoginPrompt("Please login to change sorting")}
        onAdTypeRestricted={() => showUpgradeOrLoginPrompt("Please login to filter by ad type")}
        onAiFilterRestricted={() => showUpgradeOrLoginPrompt("Please login to use AI filters")}
        guest={guest}
        showOnlyFavourites={ui.showSavedAdsPage}
        onShowFavourites={() => dispatch(setShowSavedAdsPage(!ui.showSavedAdsPage))}
        onShowProfilePage={showProfileIfEnabled}
        onShowMySpacePage={showMySpaceIfEnabled}
        onOpenMySpaceImage={handleOpenMySpaceImage}
        onNotificationSearch={handleNotificationSearch}
        onRecreateFromNotification={openRecreate}
        onUpgradeClick={() => dispatch(openModal('isPricingModalOpen'))}
        activeTab={ui.activeTab}
      />

      {/* pwa: bottom padding keeps page content clear of the fixed BottomNav (h-14). */}
      <div className="flex flex-1 overflow-hidden pwa:pb-[calc(56px+env(safe-area-inset-bottom))]">
        <Sidebar
          isOpen={ui.isSidebarOpen}
          setIsOpen={(val) => dispatch(setSidebarOpen(val))}
          sdui={sdui}
          // Installed app filters sheet "Clear all": AI-search filters go through
          // the AI clear path (sdui.clearAll alone leaves them applied).
          onClearFilters={() => {
            if (ui.aiPrompt) {
              clearAiSearchFilters();
              return;
            }
            sdui.clearAll?.();
          }}
          onGenerateStrategy={handleGenerateCampaign}
          activePage={ui.activePage}
          onPageChange={handleNavPageChange}
          isFilterRestricted={isFilterRestricted}
          filterHasPlanEntry={filterHasPlanEntry}
          onRestricted={() => {
            showUpgradeOrLoginPrompt("Please login to use this filter");
          }}
          canAccessProjects={canAccessProjects}
          projectsAccessResolved={projectsAccess.resolved}
          projectsAccessUnavailable={projectsAccess.unavailable}
          intelligenceEnabled={intelUIEnabled}
          intelligenceStage={intelAccess.stage}
          keywordExplorerEnabled={keywordExplorerUIEnabled}
          guest={guest}
          isLoggedIn={!guest?.isRestricted}
          allowedPlatforms={adsAllowedPlatforms}
          showSavedAdsPage={ui.showSavedAdsPage}
          onShowSavedAdsPage={handleToggleSavedAdsPage}
          showMySpacePage={ui.showMySpacePage}
          showProfilePage={ui.showProfilePage}
          onShowMySpacePage={showMySpaceIfEnabled}
          onOpenKeywordsExplorer={openKeywordsExplorerPage}
          searchIn={ui.searchIn}
        />

        {/* Kept mounted (just hidden) once unlocked, instead of the usual
            unmount-on-page-switch every other page here uses — Market Trends
            carries a lot of local filter/compare-term state (network chips,
            date range, compared advertisers, per-panel scope) that a plain
            conditional render throws away every time the user leaves and
            comes back, whether via the sidebar link or the browser's back
            button (both just flip ui.activePage, which is exactly what
            unmounts it). `contents`/`hidden` toggles visibility only — the
            component instance, and its state, never goes away. */}
        {intelUIEnabled && intelAccess.resolved && intelAccess.enabled && hasVisitedMarketTrends && (
          <div className={ui.activePage === "intelligence" ? "contents" : "hidden"}>
            <MarketTrends
              onDrill={(kind, value, targetNetworks = []) => {
                const requestedNetworks = (targetNetworks || []).map((network) => String(network).toLowerCase());
                const candidateNetworks = requestedNetworks.length
                  ? requestedNetworks
                  : (planAllowedPlatforms || []);
                const networks = candidateNetworks.filter(
                  (network) =>
                    canUseCapabilityOnNetwork("intelligence.market_trends.open_ads_library", network) &&
                    canUseCapabilityOnNetwork("ads.search", network)
                );
                if (
                  !canUseCapability("intelligence.market_trends.open_ads_library") ||
                  !canUseCapability("ads.search") ||
                  networks.length === 0
                ) {
                  dispatch(openModal("isPricingModalOpen"));
                  return;
                }
                // If the resolved networks cover this account's ENTIRE allowed set,
                // land on the existing "All networks" tab (specificPlatforms: [])
                // instead of an explicit list — matches handleAllTabClick's own
                // pattern above. An explicit list of every allowed network is
                // functionally identical but renders as every chip individually
                // highlighted instead of the familiar single "All" pill, which
                // read as "it selected every network" even on a plan that already
                // scopes "All" down to just what it's allowed to see.
                const allowedSet = new Set((planAllowedPlatforms || []).map((n) => String(n).toLowerCase()));
                const coversWholePlan = allowedSet.size > 0 && networks.length === allowedSet.size && networks.every((n) => allowedSet.has(n));
                if (coversWholePlan) {
                  sdui.setActivePlatforms(networks);
                  dispatch(setSpecificPlatforms([]));
                } else if (networks.length) {
                  sdui.setActivePlatforms(networks);
                  dispatch(setSpecificPlatforms(networks));
                }
                // Fold the upcoming filter/platform snapshot into the page-navigation
                // history entry (same pattern as handleRecentActivityClick/
                // handleCountryClick/handleIntelAdvertiserClick below) — without this,
                // navigate('/') pushes one history entry and useBrowserHistoryState's
                // own debounced write pushes a SECOND one for the same click, so the
                // browser Back button needs two presses to undo one drill-through.
                coalesceNextHistoryWrite();
                navigate('/');
                dispatch(setActivePage('ads'));
                exitSpecialPages();
                // resetFilters: true — a Market Trends drill-through must not inherit
                // whatever filters were left applied from an earlier, unrelated Ads
                // Library session (date range, category, CTA, budget, …). Without this
                // the new search silently ANDs with those stale filters, so the results
                // shown for the clicked advertiser/keyword can be wrong or empty even
                // though the drill-through itself worked correctly. Same principle
                // already applied to competitor drill-downs elsewhere in this file.
                handleSearch(value, kind === 'advertiser' ? 'advertiser' : 'keyword', undefined, { resetFilters: true });
                // Category/CTA/keyword drills run as a keyword search, which Header
                // doesn't treat as a drill-down — so if Ask AI mode was on, the bar
                // kept showing the empty AI prompt instead of the applied term.
                // Same signal handleCustomKeywordSearch uses to make Header leave AI mode.
                setNormalSearchRequest((n) => n + 1);
              }}
              allowedPlatforms={intelAccess.networks}
              onNetworkRestricted={() => showUpgradeOrLoginPrompt("Please login to search this network")}
            />
          </div>
        )}

        {intelUIEnabled && ui.activePage === "intelligence" ? (
          !intelAccess.resolved ? (
            <PageAccessLoading />
          ) : intelAccess.error ? (
            <PageAccessError onRetry={() => setIntelAccessAttempt((n) => n + 1)} />
          ) : intelAccess.enabled ? (
            // Rendered by the always-mounted wrapper below (kept alive across
            // page switches so its filters/compare-terms survive navigating
            // away and back) — nothing to render in this slot while active.
            null
          ) : (
            <LockedFeaturePreview
              title="Market Trends isn't enabled for your account yet"
              description="See network comparisons, top advertisers, and category trends across all your tracked ad data. Upgrade your plan to unlock it."
              onUpgrade={() => showUpgradeOrLoginPrompt("Please login to unlock this feature")}
            />
          )
        ) : ui.activePage === "keywords-explorer" && keywordExplorerUIEnabled ? (
          !keywordExplorerResolved ? (
            <PageAccessLoading />
          ) : keywordExplorerAccessError ? (
            <PageAccessError onRetry={() => setKeywordExplorerAccessAttempt((n) => n + 1)} />
          ) : keywordExplorerAllowed ? (
            <KeywordsExplorerPage
              onOpenKeyword={openKeywordExplorer}
              onUpgrade={() => showUpgradeOrLoginPrompt("Please login to unlock this feature")}
            />
          ) : (
            <LockedFeaturePreview
              title="Keyword Explorer isn't enabled for your account yet"
              description="Browse keyword volume, competition, and growth trends with drill-down into advertisers and landing domains. Upgrade your plan to unlock it."
              onUpgrade={() => showUpgradeOrLoginPrompt("Please login to unlock this feature")}
            />
          )
        ) : ui.activePage === "projects" ? (
          !projectsAccess.resolved ? (
            <PageAccessLoading />
          ) : projectsAccess.unavailable ? (
            <PageAccessError onRetry={() => window.location.reload()} />
          ) : !canAccessProjects ? (
            <PageAccessLoading />
          ) : (
            <AllProjects
              onSearch={handleSearch}
              onNavigateToAds={() => {
                // Let the selected advertiser/platform state flush before the Ads
                // Library mounts and issues its first request; otherwise the initial
                // fetch can race the state update and briefly show an empty result.
                exitSpecialPages();
                coalesceNextHistoryWrite();
                window.requestAnimationFrame(() => dispatch(setActivePage("ads")));
              }}
              onRecentActivityClick={handleRecentActivityClick}
              onCountryClick={handleCountryClick}
              setProjectContext={(ctx) => { projectContextRef.current = ctx; setProjectContextTrigger(t => t + 1); setIsProjectSearch(true); dispatch(setExactSearch(false)); }}
              onBrandLimitReached={() => showUpgradeOrLoginPrompt("Please login to track more brands")}
            />
          )
        ) : ui.showSavedAdsPage ? (
          <SavedAdsPage
            sdui={sdui}
            allowedPlatforms={(adsAllowedPlatforms || [])
              // ADMOB_UI_ACCESS gate: the clause below always keeps 'admob'
              // once it reaches this filter, so it must be stripped first for
              // anyone the UI-only gate excludes — otherwise /saved would
              // still show the AdMob tab/icon and its saved ads.
              .filter((network) => admobUIEnabled || normalizePlanNetwork(network) !== 'admob')
              .filter(
                (network) =>
                  normalizePlanNetwork(network) === 'admob' ||
                  !entitlements ||
                  (
                    canUseCapabilityOnNetwork('ads.search', network) &&
                    canUseCapabilityOnNetwork('legacy.bookmark', network)
                  ),
              )}
            onPlatformRestricted={() => showUpgradeOrLoginPrompt("Please login to switch platforms")}
            favouriteAdIds={favouriteAdIds}
            hiddenAdIds={hiddenAdIds}
            hiddenAdvertiserIds={hiddenAdvertiserIds}
            resolveSavedHiddenAd={resolveSavedHiddenAd}
            onToggleFavourite={handleToggleFavourite}
            onHideAd={handleHideAd}
            onHideAdvertiser={handleHideAdvertiser}
            onRecreate={openRecreate}
            onUnHideAd={handleUnHideAd}
            onSearch={(query, type) => {
              handleSearch(query, type);
              exitSpecialPages();
            }}
            onAnalyticsAd={(ad,navigationContext) => {
              if (!entitlements && !planAccess) return;
              if (!hasAdAnalyticsAccess) { dispatch(openModal('isPricingModalOpen')); return; }
              openAnalyticsModal(ad,navigationContext);
            }}
            analyticsAllowed={hasAdAnalyticsAccess}
            closeDetailSignal={closeDetailSignal}
          />
        ) : ui.showMySpacePage ? (
          // Renders nothing while access is unknown / denied — the redirect
          // effect above takes the user home if they don't have access.
          imageGenEnabled ? (
            <MySpacePage
              onBrowseAds={() => { exitSpecialPages(); navigate('/'); }}
              onRecreate={openRecreate}
              onOpenOriginalAd={handleOpenMySpaceOriginalAd}
              onShowToast={showToast}
              refreshVersion={mySpaceRefreshVersion}
            />
          ) : null
        ) : ui.showProfilePage ? (
          imageGenEnabled ? (
            <ProfilePage
              tab={ui.profileTab}
              onNavigateTab={(tab) => dispatch(setProfileTab(tab))}
              onShowMySpacePage={showMySpaceIfEnabled}
              onShowToast={showToast}
              onUpgrade={() => dispatch(openModal('isPricingModalOpen'))}
            />
          ) : null
        ) : (
          <AdGrid
            ads={visibleAds}
            sdui={sdui}
            aiPrompt={ui.aiPrompt}
            aiSearchLoading={aiSearchLoading}
            aiQuickFilterId={aiQuickFilterId}
            onAiQuickFilterChange={setAiQuickFilterId}
            onAiQuickFilterApply={handleAiQuickFilterApply}
            aiCapabilityMessage={aiCapabilityMessage}
            aiToast={toast.show && toast.position === 'below-filters' && !adDetailModalOpen && !selectedAdForAnalytics ? toast : null}
            onAiToastDismiss={dismissAiToast}
            aiSearchSummary={aiSearchSummary}
            aiSearchNote={aiSearchNote}
            onAiSearchPlanContextDismiss={dismissAiSearchPlanContext}
            aiSearchSuggestions={aiSearchSuggestions}
            onAiSuggestionSelect={runAiSearch}
            onAiSuggestionsDismiss={clearAiSearchDisplay}
            onBroadenSearch={ui.aiPrompt?.trim() ? () => aiBroadenSearchRef.current?.() : undefined}
            searchQuery={ui.searchQuery}
            searchTerms={resolveSearchTerms(ui.searchList, ui.searchQuery, ui.searchIn)}
            searchIn={ui.searchIn}
            exactSearch={ui.exactSearch}
            activeTab={ui.activeTab}
            setActiveTab={(val) => dispatch(setActiveTab(val))}
            onAnalyzeAd={handleAnalyzeAd}
            onAdDetailOpen={() => setAdDetailModalOpen(true)}
            onAdDetailClose={() => setAdDetailModalOpen(false)}
            onAnalyticsAd={(ad, navigationContext) => {
              if (guest?.isRestricted) {
                guest?.showGuestWarning?.("Please login to view ad analytics");
                return;
              }
              if (!entitlements && !planAccess) return;
              if (!hasAdAnalyticsAccess) {
                dispatch(openModal('isPricingModalOpen'));
                return;
              }
              openAnalyticsModal(ad, navigationContext);
            }}
            analyticsAllowed={hasAdAnalyticsAccess}
            onSearch={handleSearch}
            // Custom Keyword dialog search (passed down to AdFilterBar)
            onCustomKeywordSearch={handleCustomKeywordSearch}
            onOpenAdvertiserProfile={openAdvertiserProfile}
            onOpenKeywordExplorer={openKeywordExplorer}
            onExportAll={handleExportAll}
            setPage={setPage}
            hasMore={hasMore}
            loadingMore={loadingMore}
            adsMeta={adsMeta}
            favouriteAdIds={favouriteAdIds}
            onHideAd={handleHideAd}
            onHideAdvertiser={handleHideAdvertiser}
            onRecreate={openRecreate}
            onToggleFavourite={handleToggleFavourite}
            error={error}
            onRetry={() => {
              setError(null);
              setPage(0);
            }}
            allowedPlatforms={adsAllowedPlatforms}
            onClearAll={() => {
              if (ui.aiPrompt) {
                clearAiSearchFilters();
                return;
              }
              if (sdui.clearAll) sdui.clearAll();
              dispatch(setSearchQuery(""));
              dispatch(setSearchList(null));
            }}
            onPlatformRestricted={() => showUpgradeOrLoginPrompt("Please login to switch platforms")}
            onToggleSidebar={() => dispatch(setSidebarOpen(!ui.isSidebarOpen))}
            guest={guest}
            isLanding={!!landingAd}
            openAdRequest={mySpaceOriginalAd}
            onOpenAdRequestConsumed={(key) => setMySpaceOriginalAd((current) => current?.key === key ? null : current)}
            isHeaderScrolled={isHeaderScrolled}
            onScrollChange={setIsHeaderScrolled}
            previewMode={ui.previewMode}
            specificPlatforms={ui.specificPlatforms}
            setSpecificPlatforms={(val) => dispatch(setSpecificPlatforms(val))}
            platformOptions={platformOptions}
            sortTabs={sortTabs}
            isAllActive={isAllActive}
            handleAllClick={handleAllClick}
            handlePlatformClick={handlePlatformClick}
            onDateChange={handleDateChange}
            isFilterRestricted={isFilterRestricted}
            onDateRestricted={() => showUpgradeOrLoginPrompt("Please login to filter by date")}
            onSortRestricted={() => showUpgradeOrLoginPrompt("Please login to change sorting")}
            onAdTypeRestricted={() => showUpgradeOrLoginPrompt("Please login to filter by ad type")}
            onAiFilterRestricted={() => showUpgradeOrLoginPrompt("Please login to use AI filters")}
            onGuestLimit={() => showUpgradeOrLoginPrompt("Please login to see more ads")}
            hiddenCount={hiddenCount}
            isSearchActive={!!(ui.searchQuery && ui.searchQuery.trim() && ui.searchQuery !== 'NA')}
            closeDetailSignal={closeDetailSignal}
          />
        )}
      </div>

      {isInstalledMobile && (
        <BottomNav
          activePage={ui.activePage}
          showSavedAdsPage={ui.showSavedAdsPage}
          showMySpacePage={ui.showMySpacePage}
          showProfilePage={ui.showProfilePage}
          onPageChange={handleNavPageChange}
          onShowSavedAdsPage={handleToggleSavedAdsPage}
          onShowMySpacePage={showMySpaceIfEnabled}
          onOpenKeywordsExplorer={openKeywordsExplorerPage}
          onOpenFilters={() => dispatch(setSidebarOpen(true))}
          activeFilterCount={sdui.totalActiveFilters}
          guest={guest}
          onRestricted={() => showUpgradeOrLoginPrompt("Please login to use this feature")}
          canAccessProjects={canAccessProjects}
          projectsAccessResolved={projectsAccess.resolved}
          projectsAccessUnavailable={projectsAccess.unavailable}
          intelligenceEnabled={intelUIEnabled}
          keywordExplorerEnabled={keywordExplorerUIEnabled}
          isLoggedIn={!guest?.isRestricted}
          allowedPlatforms={adsAllowedPlatforms}
        />
      )}

      {imageGenEnabled && (
        <RecreateModal
          isOpen={!!recreateModalAd}
          ad={recreateModalAd}
          onClose={() => setRecreateModalAd(null)}
          onShowToast={showToast}
          onViewMySpace={handleToggleMySpacePage}
          onUpgrade={() => { setRecreateModalAd(null); dispatch(openModal('isPricingModalOpen')); }}
          onJobStarted={(jobId) => {
            trackRecreateJob(jobId);
            setMySpaceRefreshVersion((version) => version + 1);
          }}
        />
      )}

      <AnalyticsModal
        ad={hasAdAnalyticsAccess ? selectedAdForAnalytics : null}
        categoryOptions={categoryOptions}
        sduiConfig={sdui.config}
        onClose={() => closeAnalyticsModal()}
        onPrev={() => {
          if (analyticsNavigation.previous) {
            openAnalyticsModal(
              analyticsNavigation.previous,
              analyticsNavigationContext,
            );
          }
        }}
        onNext={() => {
          if (analyticsNavigation.next) {
            openAnalyticsModal(
              analyticsNavigation.next,
              analyticsNavigationContext,
            );
          }
        }}
        hasPrev={Boolean(analyticsNavigation.previous)}
        hasNext={Boolean(analyticsNavigation.next)}
        competitiveIntelEnabled={keywordExplorerUIEnabled && keywordExplorerAllowed}
        onOpenKeywordExplorer={openKeywordExplorer}
        onOpenAdvertiserProfile={openAdvertiserProfile}
        onOpenKeywordsExplorer={openKeywordsExplorerPage}
      />

      {keywordExplorerUIEnabled && keywordExplorerAllowed && keywordExplorer && (
        <KeywordExplorerModal
          keyword={keywordExplorer}
          onClose={() => setKeywordExplorer(null)}
          onAdvertiserClick={handleIntelAdvertiserClick}
          onOpenKeyword={openKeywordExplorer}
          onUpgrade={() => showUpgradeOrLoginPrompt("Please login to unlock this feature")}
        />
      )}

      {keywordExplorerUIEnabled && advertiserProfile && (
        <AdvertiserProfileModal
          postOwnerId={advertiserProfile.postOwnerId}
          advertiserName={advertiserProfile.advertiserName}
          onClose={() => setAdvertiserProfile(null)}
          onOpenKeyword={handleProfileKeyword}
        />
      )}

      <AIAnalysisModal
        ad={selectedAdForAI}
        analysis={aiAnalysis}
        isAnalyzing={isAnalyzing}
        onClose={() => setSelectedAdForAI(null)}
      />

      <CampaignModal
        isOpen={ui.isCampaignModalOpen}
        strategy={campaignStrategy}
        isGenerating={isGeneratingStrategy}
        onClose={() => dispatch(closeModal('isCampaignModalOpen'))}
      />

      <PricingModal
        isOpen={ui.isPricingModalOpen}
        onClose={() => dispatch(closeModal('isPricingModalOpen'))}
        currentPlanTier={planAccess?.planTier ?? null}
        isCustomPlan={isCustomPlan}
        customAllowedPlatforms={Array.isArray(planAllowedPlatforms) ? planAllowedPlatforms : []}
      />

      <OnboardingModal
        isOpen={ui.isOnboardingModalOpen}
        onClose={() => dispatch(closeModal('isOnboardingModalOpen'))}
        onExplore={(category, countries) => {
          // Carry the picked niche/countries into the Ads Library's own
          // filters (same filterValues keys the sidebar's Category/Country
          // filters use — see SchemaRenderer's "adcategory" handling and
          // countryFilter.js) so "Explore Full Library" actually lands on
          // ads matching what the user just told us they're tracking,
          // instead of the generic unfiltered library.
          const next = {};
          if (category) next.adcategory = [category];
          if (countries?.length) next.country_filter = countries;
          if (Object.keys(next).length) sdui.setAllFilters(next);
          exitSpecialPages();
          dispatch(setActivePage('ads'));
          navigate('/');
        }}
      />

      {actionError && (
        <div className="fixed bottom-16 pwa:bottom-[calc(72px+env(safe-area-inset-bottom))] left-1/2 -translate-x-1/2 z-[400] px-4 py-2.5 bg-red-500/15 border border-red-500/30 rounded-xl backdrop-blur-md flex items-center gap-2 animate-in slide-in-from-bottom-2">
          <span className="text-xs font-medium text-red-400">
            {actionError}
          </span>
          <button
            onClick={() => setActionError(null)}
            className="text-red-400/60 hover:text-red-400 transition-colors"
          >
            <span className="text-sm">&times;</span>
          </button>
        </div>
      )}

      {/* Search crawl-status banner — fully derived (searchBannerVisible/
          searchBannerMessage above), not tied to the generic toast state below,
          so there's no imperative trigger that can be lost or raced. Hidden
          (not dismissed) while an ad detail/analytics modal covers the page —
          state nothing depends on here, so it just reappears once the modal
          closes or the user navigates back to the Ads Library. */}
      {searchBannerVisible && ((bannerEl) => (
        // In-page slot (narrow screens, see bannerSlotEl) or floating as before.
        bannerSlotEl && bannerSlotEl.isConnected && !searchDropdownOpen && !headerDropdownShrink ? createPortal(bannerEl, bannerSlotEl) : bannerEl
      ))(
        <div
          ref={searchBannerRef}
          // Slide-in finished — the centering transform is in effect now, so the
          // default left edge can be recorded (see recordBannerDefaultLeft).
          onAnimationEnd={() => {
            if (!searchDropdownOpen && !headerDropdownShrink) {
              recordBannerDefaultLeft();
            }
          }}
          className={`fixed z-[600] max-w-[calc(100vw-2rem)] ${
            // Anchored differently depending on what else is open. Centered
            // (left-1/2 + -translate-x-1/2) by default, but that centers growth
            // on both sides:
            // - Search suggestions/categories dropdown open: rather than guess a
            //   fixed offset (which drifted into a gap or an overlap depending on
            //   sidebar/window width), Header measures that dropdown's actual live
            //   right edge and reports it as searchDropdownRightEdge — an inline
            //   `left` below positions the banner exactly against it. No Tailwind
            //   left/right class here in that case; only the `right-4` fallback
            //   below covers the one render before that measurement lands.
            // - Credits dropdown open: inline `left` below pins the banner's
            //   left edge where it already was, so no Tailwind left/right here.
            // (Notifications dropdown: banner is hidden while it's open — see searchBannerVisible.)
            headerDropdownShrink
              ? ''
              : (searchDropdownOpen && searchDropdownRightEdge != null)
                ? ''
                : searchDropdownOpen
                  ? 'right-4'
                  : 'left-1/2 -translate-x-1/2 lg:left-[66.8%]'
          } top-[87px] px-3 py-2 rounded-xl backdrop-blur-md border shadow-xl flex items-center gap-3 animate-in duration-300 slide-in-from-top-4 ${
            // Installed phone app: a snackbar above the bottom nav instead of
            // over the search bar and platform tabs; hidden while the search
            // suggestions are open.
            searchDropdownOpen ? 'pwa:hidden' : ''
          } pwa:top-auto pwa:bottom-[calc(68px+env(safe-area-inset-bottom))] pwa:slide-in-from-bottom-4 pwa:left-3 pwa:right-3 pwa:translate-x-0 pwa:max-w-none pwa:rounded-2xl pwa:px-3.5 pwa:py-3`}
          style={isInstalledMobile ? {
            // Installed phone app: a full-width dark snackbar above the bottom
            // nav, like native apps, instead of a narrow 4-line box.
            maxWidth: 'none',
            backgroundColor: 'rgba(23, 32, 56, 0.96)',
            borderColor: 'transparent',
            color: '#ffffff',
            boxShadow: '0 10px 30px rgba(15, 23, 42, 0.35)',
          } : {
            ...(headerDropdownShrink
              ? { left: `${headerDropdownShrink.bannerLeft}px` }
              : searchDropdownOpen && searchDropdownRightEdge != null
              ? { left: `${searchDropdownRightEdge + 12}px` }
              : {}),
            // Narrower than the generic toast's max-w cap — this banner is
            // centered on a fixed left:% point, so at its old width it could
            // overlap the platform icon row to its left. Text just wraps onto
            // an extra line instead. Capped to whatever room is actually left of
            // the viewport edge while the search dropdown is open, since `left`
            // above is a measured pixel value rather than a corner with known
            // clearance.
            // Credits dropdown open: whatever room is left between the banner's
            // pinned left edge and the dropdown's left edge (12px gap).
            maxWidth: headerDropdownShrink
              ? `${Math.max(200, headerDropdownShrink.dropdownLeft - 12 - headerDropdownShrink.bannerLeft)}px`
              : (searchDropdownOpen && searchDropdownRightEdge != null)
                ? `min(calc(100vw - ${searchDropdownRightEdge + 12}px - 1rem), 420px)`
                : 'min(calc(100vw - 2rem), 580px)',
            backgroundColor: 'rgba(238, 242, 250, 0.96)',
            borderColor: 'rgba(51, 82, 150, 0.28)',
            color: '#335296',
            boxShadow: '0 4px 12px rgba(51, 82, 150, 0.14)',
            // Default (centered) position only: keep clear of the Custom Keyword button.
            ...(bannerAvoidMaxWidth != null && !headerDropdownShrink && !searchDropdownOpen // only when a cap was measured and the banner is in its default spot
              ? { maxWidth: `min(calc(100vw - 2rem), 580px, ${bannerAvoidMaxWidth}px)` }   // narrowest of: screen, 580px, measured cap
              : {}),                                                                        // otherwise keep the normal width
            // Screen-size fit (see bannerFitStyle): inside the gap beside the platform tabs, or at
            // the top just below the platform row. Not while the search / credits dropdown is open.
            ...(bannerFitStyle && !searchDropdownOpen && !headerDropdownShrink
              ? bannerFitStyle
              : {}),
            // Until its spot has been measured, keep it invisible rather than showing it over the tabs.
            ...(!bannerFitStyle && !searchDropdownOpen && !headerDropdownShrink ? { visibility: 'hidden' } : {}),
          }}
        >
          <div className="w-6 h-6 shrink-0 rounded-full flex items-center justify-center text-white bg-[#335296] pwa:h-8 pwa:w-8 pwa:bg-white/15" style={isInstalledMobile ? { color: '#ffffff' } : undefined}>
            {searchBannerShowUnderway
              ? <Loader2 size={14} strokeWidth={3} className="animate-spin" />
              : <Info size={14} strokeWidth={3} />}
          </div>
          <span className="font-semibold tracking-tight text-xs pwa:text-[13px] pwa:font-medium pwa:leading-snug pwa:tracking-normal">{searchBannerMessage}</span>
        </div>
      )}

      {/* Toast Notification — hidden (not dismissed) while an ad detail/analytics
          modal covers the page, so it doesn't render on top of the modal; state is
          untouched, so it reappears automatically once the modal closes. */}
      {toast.show && toast.position !== 'below-filters' && !adDetailModalOpen && !selectedAdForAnalytics && (
        <div
          className={`fixed left-1/2 -translate-x-1/2 z-[600] max-w-[calc(100vw-2rem)] px-5 py-3 rounded-xl backdrop-blur-md border shadow-xl flex items-center gap-3 animate-in duration-300 ${
            toast.position === 'bottom'
              ? 'bottom-16 pwa:bottom-[calc(72px+env(safe-area-inset-bottom))] slide-in-from-bottom-4'
              : 'top-[140px] slide-in-from-top-4'
          }`}
          style={{
            backgroundColor: toast.type === 'info' || toast.type === 'notice'
              ? 'rgba(59, 130, 246, 0.15)'
              : toast.type === 'success'
                ? 'rgba(34, 197, 94, 0.15)'
                : 'rgba(239, 68, 68, 0.15)',
            borderColor: toast.type === 'info' || toast.type === 'notice'
              ? 'rgba(59, 130, 246, 0.35)'
              : toast.type === 'success'
                ? 'rgba(34, 197, 94, 0.3)'
                : 'rgba(239, 68, 68, 0.3)',
            color: toast.type === 'info' || toast.type === 'notice'
              ? '#60a5fa'
              : toast.type === 'success'
                ? '#4ade80'
                : '#f87171',
          }}
        >
          <div className={`w-6 h-6 shrink-0 rounded-full flex items-center justify-center text-white ${
            toast.type === 'info' || toast.type === 'notice'
              ? 'bg-blue-500'
              : toast.type === 'success'
                ? 'bg-green-500'
                : 'bg-red-500'
          }`}>
            {toast.type === 'info'
              ? <Loader2 size={14} strokeWidth={3} className="animate-spin" />
              : toast.type === 'notice'
                ? <Info size={14} strokeWidth={3} />
                : toast.type === 'success'
                  ? <Check size={14} strokeWidth={3} />
                  : <X size={14} strokeWidth={3} />}
          </div>
          <span className="font-semibold tracking-tight text-xs">{toast.message}</span>
        </div>
      )}

      {/* Guest Login Popup */}
      {guest?.showLoginPopup && (
        <div className="fixed inset-0 z-[500] flex items-center justify-center bg-black/50 backdrop-blur-sm" onClick={guest.closeLoginPopup}>
          <div
            className="relative bg-white dark:bg-gray-900 rounded-2xl shadow-2xl w-[90vw] max-w-md mx-4 p-8 flex flex-col items-center gap-6 animate-in zoom-in-95 duration-200"
            onClick={e => e.stopPropagation()}
          >
            {/* Close button */}
            <button
              onClick={guest.closeLoginPopup}
              className="absolute top-4 right-4 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 transition-colors"
            >
              <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
            </button>

            {/* Lock icon */}
            <div className="flex items-center justify-center w-16 h-16 rounded-full bg-blue-50 dark:bg-blue-500/10 border border-blue-100 dark:border-blue-500/20">
              <svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#3b82f6" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
            </div>

            {/* Text */}
            <div className="text-center">
              <h3 className="text-xl font-bold text-gray-900 dark:text-white mb-2">Unlock Full Access</h3>
              <p className="text-sm text-gray-500 dark:text-gray-400 leading-relaxed">
                To access ad details, filters, engagement data, and all advanced features — log in or sign up.
              </p>
            </div>

            {/* Feature bullets */}
            <ul className="w-full space-y-2 text-sm text-gray-600 dark:text-gray-400">
              {['View full ad details & creatives', 'Apply filters across all platforms', 'Track engagement & performance data', 'Save ads and manage projects', 'Monitor competitors & track rival ad strategies with Projects'].map(f => (
                <li key={f} className="flex items-center gap-2">
                  <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#3b82f6" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12"/></svg>
                  {f}
                </li>
              ))}
            </ul>

            {/* Buttons */}
            <div className="w-full flex flex-col gap-3">
              <a
                href={guest.loginUrl}
                className="w-full text-center bg-blue-600 hover:bg-blue-700 text-white font-semibold py-2.5 rounded-xl transition-colors text-sm"
              >
                Login to PowerAdSpy
              </a>
              <a
                href={guest.signupUrl}
                className="w-full text-center text-blue-600 hover:text-blue-700 font-semibold py-2.5 rounded-xl transition-colors text-sm"
              >
                New to PowerAdSpy? <span className="underline">Sign Up</span>
              </a>
            </div>
          </div>
        </div>
      )}

      <ChatbotWidget />

      {/* Push Notification Permission Prompt */}
      {/* Installed phone app: held back while onboarding is open (they stacked). */}
      <NotificationPermissionPrompt suppress={isInstalledMobile && ui.isOnboardingModalOpen} />

      {/* "Install PowerAdSpy" banner — phone browsers only (see component) */}
      <InstallAppPrompt />
    </div>
  );
};

export default AppWrapper;
