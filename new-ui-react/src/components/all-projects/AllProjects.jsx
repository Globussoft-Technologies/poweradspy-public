import React, { useState, useEffect, useRef, useMemo } from "react";
import ReactDOM from "react-dom";
import {
  Globe,
  Plus,
  LayoutGrid,
  List,
  Search,
  Filter,
  MoreVertical,
  Trash2,
  ChevronRight,
  X,
  Sparkles,
  Check,
  ChevronDown,
  Monitor,
  ExternalLink,
  Zap,
  ChevronLeft,
  TrendingUp,
  Users,
  Target,
  Activity,
  DollarSign,
  BarChart3,
  Loader2,
  PlayCircle,
  Eye,
  EyeOff,
  CircleDollarSign,
  Download,
  Edit,
  Edit2,
  AlertTriangle,
  Megaphone,
  Copy,
  Info,
} from "lucide-react";
import { io } from "socket.io-client";
import fbIcon from "../../assets/fb.png";
import igIcon from "../../assets/ig.png";
import gIcon from "../../assets/g.png";
const PLATFORM_ICONS = { Facebook: fbIcon, Instagram: igIcon, Google: gIcon };
import { useAuth } from "../../hooks/useAuth";
import { CompetitorAPI, CompetitorFetchTimeoutError, trackProjectEvent } from "../../services/api";
import CompetitorComparison from "./CompetitorComparison";
import MembersManager from "./MembersManager";
import { COUNTRIES, COUNTRY_NAMES, NAME_TO_ISO } from "../../utils/countries";
import { trackProductEvent } from "../../utils/googleAnalytics";

// Target Countries picker (Configure Analysis) is gated by a build-time env
// flag, same pattern as VITE_ENABLE_KEYWORD_EXPLORER/VITE_ENABLE_INTELLIGENCE_FEATURE
// in App.jsx. When off, the accordion is hidden entirely — the backend already
// handles an empty/absent country selection gracefully (no country stored,
// no "Brands from ..." keyword appended), so no backend flag is needed.
const COUNTRY_TARGETING_ON =
  import.meta.env.VITE_ENABLE_COUNTRY_TARGETING === "true";

// A 401 from any Competitor API call throws Error('Unauthorized: Token expired')
// (see competitorFetch in services/api.js), which also fires handle401() to clear
// auth + redirect to the logout/login page. This helper lets callers recognise
// that case so they show a "session expired" notice instead of a misleading
// domain-specific error (e.g. "Failed to fetch keywords") while the redirect runs.
const isSessionExpiredError = (error) => {
  const msg = (error && error.message) || "";
  return /unauthorized|token expired/i.test(msg);
};

export const getCountryInfo = (code) => {
  if (!code) return { f: "un", n: "Unknown" };
  const target = code.toString().toLowerCase().trim();

  // ES stores "all" as a country value for ads with no specific geo-targeting
  // (untargeted/global reach) — a real, meaningful value, not garbage. It's
  // not an ISO country though, so it shouldn't be looked up as one (that
  // previously rendered a bogus "UN" flag) and dropping it from the list
  // entirely also isn't right — it left competitors whose ads are ALL
  // untargeted with a blank Top Country cell despite genuinely having ads.
  // Flag it as global so callers render a globe icon + "Global Reach" label
  // instead of either a fake flag or nothing.
  if (target === "all" || target === "global reach" || target === "worldwide") {
    return { f: null, n: "Global Reach", isGlobal: true };
  }

  const _map = {
    us: { f: "us", n: "United States" },
    uk: { f: "gb", n: "United Kingdom" },
    gb: { f: "gb", n: "United Kingdom" },
    ca: { f: "ca", n: "Canada" },
    au: { f: "au", n: "Australia" },
    de: { f: "de", n: "Germany" },
    fr: { f: "fr", n: "France" },
    in: { f: "in", n: "India" },
    br: { f: "br", n: "Brazil" },
    // Full name mappings for ES responses
    "united states": { f: "us", n: "United States" },
    "united kingdom": { f: "gb", n: "United Kingdom" },
    canada: { f: "ca", n: "Canada" },
    australia: { f: "au", n: "Australia" },
    germany: { f: "de", n: "Germany" },
    france: { f: "fr", n: "France" },
    india: { f: "in", n: "India" },
    brazil: { f: "br", n: "Brazil" },
    italy: { f: "it", n: "Italy" },
    spain: { f: "es", n: "Spain" },
    netherlands: { f: "nl", n: "Netherlands" },
    sweden: { f: "se", n: "Sweden" },
    poland: { f: "pl", n: "Poland" },
    mexico: { f: "mx", n: "Mexico" },
    "south africa": { f: "za", n: "South Africa" },
    japan: { f: "jp", n: "Japan" },
    "south korea": { f: "kr", n: "South Korea" },
    china: { f: "cn", n: "China" },
    russia: { f: "ru", n: "Russia" },
    indonesia: { f: "id", n: "Indonesia" },
    argentina: { f: "ar", n: "Argentina" },
    colombia: { f: "co", n: "Colombia" },
    vietnam: { f: "vn", n: "Vietnam" },
    thailand: { f: "th", n: "Thailand" },
    philippines: { f: "ph", n: "Philippines" },
    turkey: { f: "tr", n: "Turkey" },
    egypt: { f: "eg", n: "Egypt" },
  };

  if (_map[target]) {
    return _map[target];
  }

  if (target.length === 2) {
    const code = target === "uk" ? "gb" : target;
    return { f: code, n: COUNTRY_NAMES[code.toUpperCase()] || target.toUpperCase() };
  }

  // Full country name not covered by the ~30-country hardcoded _map above —
  // fall back to the comprehensive ISO 3166-1 reverse lookup (same one used
  // by the Configure Analysis country picker) instead of collapsing every
  // unmapped country to the same generic "un" flag. This was the actual bug:
  // Ireland/Lithuania/Malta/Romania/Slovakia etc. all missed the small _map
  // and all fell through to "un", so the Top Country dropdown showed the same
  // flag for every one of them.
  const iso = NAME_TO_ISO[target.toUpperCase()];
  if (iso) {
    return { f: iso.toLowerCase(), n: code };
  }

  // Formal/long-form names ("Republic of India", "Kingdom of Spain", "Islamic
  // Republic of Iran"...) don't match NAME_TO_ISO's short display names
  // directly, so retry with common formal-name prefixes stripped. Without
  // this, "India" and "Republic of India" resolve to two different flags
  // (the real one and the generic "un" fallback) instead of being recognized
  // as the same country.
  const stripped = target.replace(
    /^(the\s+)?(united\s+republic\s+of|islamic\s+republic\s+of|people'?s\s+republic\s+of|co-?operative\s+republic\s+of|republic\s+of|kingdom\s+of|state\s+of|commonwealth\s+of|federation\s+of|federal\s+republic\s+of|principality\s+of|sultanate\s+of|grand\s+duchy\s+of|duchy\s+of)\s+/i,
    "",
  );
  if (stripped !== target) {
    const strippedIso = NAME_TO_ISO[stripped.toUpperCase()];
    if (strippedIso) {
      return { f: strippedIso.toLowerCase(), n: code };
    }
  }

  // Default to un (United Nations flag or a generic blank) if mapping fails for full string
  return { f: "un", n: code };
};

const COUNTRY_PLACEHOLDER_VALUES = new Set([
  "not available",
  "notavailable",
  "n/a",
  "null",
  "undefined",
  "none",
  "unknown",
  "unavailable",
  "not provided",
  "not specified",
  "no country",
  "country not available",
]);

const normalizeCountryPlaceholderValue = (value) =>
  String(value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9/]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const isPlaceholderCountryValue = (value) => {
  const normalized = normalizeCountryPlaceholderValue(value);
  return !normalized || COUNTRY_PLACEHOLDER_VALUES.has(normalized);
};

const SUPPORTED_TOP_COUNTRY_CODES = new Set(
  COUNTRIES.map((country) => country.code.toLowerCase()),
);

const isRenderableTopCountry = (value) => {
  const info = getCountryInfo(value);
  // Keep the explicit Global Reach state, but drop unresolved strings such as
  // "Turkiye" that do not map back to one of our handled country entries.
  return info.isGlobal || SUPPORTED_TOP_COUNTRY_CODES.has(String(info.f || "").toLowerCase());
};

// Project cards can receive either a lightweight summary payload (competitor
// ids + persisted `monitoring[]`) or a hydrated detail payload where each
// competitor row carries `isMonitored`. Only the latter should drive the live
// on-screen count; otherwise a refreshed page would incorrectly treat a plain
// id array as "hydrated" and render 0 monitored competitors.
export const getProjectMonitoredCount = (proj) => {
  if (!proj || typeof proj !== "object") return 0;

  const competitorRows = Array.isArray(proj.competitors) ? proj.competitors : [];
  const hasHydratedCompetitorFlags = competitorRows.some(
    (competitor) =>
      competitor &&
      typeof competitor === "object" &&
      !Array.isArray(competitor) &&
      (Object.prototype.hasOwnProperty.call(competitor, "isMonitored") ||
        Object.prototype.hasOwnProperty.call(competitor, "monitoring")),
  );

  if (hasHydratedCompetitorFlags) {
    return competitorRows.filter((competitor) => Boolean(
      competitor?.isMonitored ?? competitor?.monitoring,
    )).length;
  }

  if (Array.isArray(proj.monitoring)) {
    return proj.monitoring.length;
  }

  return proj.initialMonitoredCount || 0;
};

// Real API responses can list the same country more than once under
// different raw strings (e.g. "India" and "Republic of India" both resolve
// to the same ISO code), and can also mix in the "all"/Global-reach artifact
// alongside genuine countries. Collapse to one entry per resolved
// country/flag, and only keep Global reach when it's the sole entry — once
// there's at least one real country, Global reach adds no information the
// real countries don't already convey.
const collectRenderableCountries = (countries, { hideGlobalReachWhenMixed = true } = {}) => {
  const list = (Array.isArray(countries) ? countries : [])
    .flatMap((country) =>
      Array.isArray(country) ? country : country != null && typeof country === "object"
        ? ["country", "countries", "name", "label", "value", "code", "iso", "country_code", "countryCode"]
            .map((key) => country[key])
            .filter((entry) => entry != null && String(entry).trim() !== "")
        : [country],
    )
    .filter(Boolean)
    // Production payloads may contain fallback labels such as "not available".
    // Drop them here so the Top Country UI only exposes actual countries or
    // the intentional Global Reach state.
    .filter((entry) => !isPlaceholderCountryValue(entry))
    // Ignore country strings that do not resolve to one of the handled
    // countries in src/utils/countries.js. This removes junk labels such as
    // "Turkiye" instead of rendering them with the generic UN fallback flag.
    .filter((entry) => isRenderableTopCountry(entry));
  const seen = new Set();
  const deduped = [];
  for (const c of list) {
    const info = getCountryInfo(c);
    if (!info.isGlobal && !SUPPORTED_TOP_COUNTRY_CODES.has(String(info.f || "").toLowerCase())) {
      continue;
    }
    // info.f === "un" is the generic "couldn't resolve this" fallback, not a
    // real shared identity — two different unrecognized country strings both
    // get "un" but are NOT necessarily the same country, so they must not be
    // deduped against each other (that would silently drop a genuine,
    // if-unmapped, country). Only dedupe on the resolved flag when it's an
    // actual match; fall back to the normalized raw string otherwise.
    const key = info.isGlobal
      ? "__global__"
      : info.f === "un"
        ? `unmapped:${c
            .toString()
            .normalize("NFD")
            .replace(/[\u0300-\u036f]/g, "")
            .trim()
            .toLowerCase()
            .replace(/[.\s_-]+/g, " ")}`
        : info.f;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(c);
  }
  const realOnly = deduped.filter((c) => !getCountryInfo(c).isGlobal);
  return hideGlobalReachWhenMixed && realOnly.length > 0 ? realOnly : deduped;
};

export const getDisplayCountries = (countries) =>
  collectRenderableCountries(countries, { hideGlobalReachWhenMixed: true });

// The visible Top Country chips stay clean by hiding Global Reach when real
// countries exist, but the "All Countries" click should still search the
// complete country bucket list the backend counted. That way the click-through
// can include hidden raw buckets without changing the displayed chips.
export const getAllCountryClickCountries = (countries, rawCountryCounts = null) => {
  const rawBuckets = Array.isArray(rawCountryCounts)
    ? rawCountryCounts
    : rawCountryCounts && typeof rawCountryCounts === "object"
      ? Object.keys(rawCountryCounts)
      : [];
  const source = rawBuckets.length > 0 ? rawBuckets : countries;
  return collectRenderableCountries(source, { hideGlobalReachWhenMixed: false });
};

const getInitials = (name) => {
  if (!name) return "?";
  return name.charAt(0).toUpperCase();
};

// Capitalizes only the first character — unlike CSS `capitalize`, this
// won't title-case every dot-separated segment of a domain (e.g. "cobra.sa"
// stays "Cobra.sa" instead of becoming "Cobra.Sa").
const capitalizeFirst = (str) => {
  if (!str) return str;
  return str.charAt(0).toUpperCase() + str.slice(1);
};

// Loose domain-format check for the optional "Company Website URL" field on
// the "Add Competitor Manually" form — mirrors the backend's own validator
// (compeitetor_analysis/core/Competitors/competitorService.js) so an invalid
// URL is caught immediately client-side instead of round-tripping to the
// server first. Accepts a bare domain or one with a protocol/www/path/query
// (e.g. "walmart.com", "www.walmart.com", "https://walmart.com/x") but
// rejects plain non-domain text (no dot, invalid characters).
export const isValidWebsiteUrl = (raw) => {
  if (!raw) return true; // optional field — absent/empty is valid
  const stripped = String(raw)
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/^www\./i, "")
    .split("/")[0]
    .split("?")[0];
  return /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/i.test(
    stripped,
  );
};

const formatNumber = (num) => {
  if (!num) return "0";
  if (num >= 1000000)
    return (num / 1000000).toFixed(1).replace(/\.0$/, "") + "M";
  if (num >= 1000) return (num / 1000).toFixed(1).replace(/\.0$/, "") + "K";
  return Math.round(num).toString();
};

const getAvatarColor = (name) => {
  const colors = [
    "bg-blue-500/20 text-blue-400 border-blue-500/30",
    "bg-[#3762c1]/20 text-[#6b99ff] border-[#3759a3]/30",
    "bg-purple-500/20 text-purple-400 border-purple-500/30",
    "bg-pink-500/20 text-pink-400 border-pink-500/30",
    "bg-rose-500/20 text-rose-400 border-rose-500/30",
    "bg-orange-500/20 text-orange-400 border-orange-500/30",
    "bg-emerald-500/20 text-emerald-400 border-emerald-500/30",
    "bg-teal-500/20 text-teal-400 border-teal-500/30",
    "bg-cyan-500/20 text-cyan-400 border-cyan-500/30",
  ];
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = name.charCodeAt(i) + ((hash << 5) - hash);
  }
  return colors[Math.abs(hash) % colors.length];
};

// ── Loading shimmer helpers (Competitor Analytics table) ────────────────────
// Reuses the theme-aware `media-shimmer` sweep from index.css. A cell shows a
// shimmer block ONLY while its data is genuinely in-flight; the moment the API
// answers (even with 0) the real value is rendered.
const CellShimmer = ({ className = "h-3.5 w-16" }) => (
  <span
    className={`media-shimmer inline-block rounded-md align-middle ${className}`}
    aria-hidden="true"
  />
);

// Full-row skeleton used while the competitor list itself is loading — mirrors
// the real table's 10 columns so nothing jumps when data arrives.
const CompetitorRowSkeleton = () => (
  <tr className="border-b border-theme-border">
    <td className="px-6 py-4">
      <div className="flex items-center gap-3">
        <CellShimmer className="w-8 h-8 rounded" />
        <CellShimmer className="h-3.5 w-32" />
      </div>
    </td>
    <td className="px-4 py-4 text-center">
      <CellShimmer className="w-7 h-7 rounded-lg" />
    </td>
    <td className="px-5 py-4"><CellShimmer className="h-3.5 w-14" /></td>
    <td className="px-5 py-4"><CellShimmer className="h-6 w-24" /></td>
    <td className="px-5 py-4"><CellShimmer className="h-3.5 w-12" /></td>
    <td className="px-3 py-4"><CellShimmer className="h-3.5 w-20" /></td>
    <td className="px-5 py-4">
      <div className="flex gap-1.5">
        <CellShimmer className="w-5 h-5 rounded-full" />
        <CellShimmer className="w-5 h-5 rounded-full" />
        <CellShimmer className="w-5 h-5 rounded-full" />
      </div>
    </td>
    <td className="px-5 py-4"><CellShimmer className="h-5 w-16" /></td>
    <td className="px-5 py-4"><CellShimmer className="h-3.5 w-20" /></td>
    <td className="px-5 py-4 text-center"><CellShimmer className="h-7 w-28 rounded-lg" /></td>
  </tr>
);

const generateDummyCompetitors = (count, startId, monitoredCount) => {
  return Array.from({ length: count }).map((_, i) => {
    const isMonitored = i < monitoredCount;
    return {
      id: startId + i,
      name: `E-com Brand ${i + 1}`,
      totalAds: Math.floor(Math.random() * 5000) + 100,
      todayAds: Math.floor(Math.random() * 50),
      yesterdayAds: Math.floor(Math.random() * 80),
      lastWeekAds: Math.floor(Math.random() * 300) + 10,
      lastMonthAds: Math.floor(Math.random() * 1200) + 50,
      impressions: `${(Math.random() * 10 + 1).toFixed(1)}M`,
      popularity: isMonitored
        ? `High (${Math.floor(Math.random() * 20 + 80)}%)`
        : `Medium (${Math.floor(Math.random() * 30 + 40)}%)`,
      countries: ["US", "CA", "UK", "AU"]
        .sort(() => 0.5 - Math.random())
        .slice(0, 2),
      platforms: ["Facebook", "Instagram"],
      budget: `$${Math.floor(Math.random() * 900) + 100}K`,
      isMonitored,
    };
  });
};

const calculateTotalBudget = (competitors) => {
  if (!competitors || competitors.length === 0) return "$0";
  let total = 0;
  competitors.forEach((c) => {
    if (!c.budget) return;
    let val = parseFloat(c.budget.replace(/[^0-9.]/g, ""));
    if (isNaN(val)) return;
    if (c.budget.includes("M")) total += val * 1000000;
    else if (c.budget.includes("K")) total += val * 1000;
    else total += val;
  });
  if (total >= 1000000) return "$" + (total / 1000000).toFixed(1) + "M";
  if (total >= 1000) return "$" + (total / 1000).toFixed(1) + "K";
  return "$" + total.toFixed(2);
};

const INITIAL_PROJECTS = [];

// COUNTRIES (full ISO 3166-1 list) now lives in src/utils/countries.js — the
// single source of truth shared with the analytics country map. Imported above.

// Signal used to keep the user on a project's Competitor Analytics view when
// AllProjects remounts while they're still in this browser tab session —
// covers a plain page REFRESH, the browser Back button after drilling into
// the Dashboard from that view (Recent Activity / Platform / Top Country),
// and any other in-session remount. Kept in sessionStorage (not localStorage)
// specifically so it does NOT survive into a genuinely new tab/window — that
// case should still land on the projects list, matching the original intent.
// Originally a one-shot flag set only at the moment of a Dashboard drill-down;
// broadened to be kept continuously in sync with viewState (see the
// persistence effect below) once a plain refresh was found to bypass it
// entirely (the drill-down click was the only place that ever set it).
const RESTORE_ANALYTICS_FLAG = "pas_restore_analytics_view";
// Name of the competitor being compared on the Competitive Analysis view
// (viewState 5). Only `.name` is ever read off `compareCompetitor` by
// CompetitorComparison, so persisting just the name is enough to
// reconstruct it on reload — no need to round-trip the whole competitor row.
const RESTORE_COMPARE_COMPETITOR_KEY = "pas_dashboard_compare_competitor_name";
// Persist the in-progress Add New Advertiser flow so a refresh returns the user
// to the same setup wizard instead of dumping them back to My Projects.
const RESTORE_ADD_ADVERTISER_KEY = "pas_dashboard_add_advertiser_draft";
// Keep the competitor search box stable across a refresh in the same tab, but
// do not leak it into a fresh tab/window the way localStorage would.
const RESTORE_COMPETITOR_SEARCH_KEY = "pas_dashboard_competitor_search";
// Tagged same-URL history entries for the My Projects list/detail/comparison
// flow. This keeps the browser Back button on the project pages instead of
// skipping straight back to Ads Library.
const PROJECT_HISTORY_TAG = "__pasProjectsView";

const readJsonSessionItem = (key) => {
  try {
    const raw = sessionStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
};

const writeJsonSessionItem = (key, value) => {
  try {
    sessionStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* sessionStorage unavailable — refresh restore simply won't work */
  }
};

const clearSessionItem = (key) => {
  try {
    sessionStorage.removeItem(key);
  } catch {
    /* sessionStorage unavailable — nothing to clear */
  }
};

const readSessionStringItem = (key) => {
  try {
    return sessionStorage.getItem(key) || "";
  } catch {
    return "";
  }
};

const writeSessionStringItem = (key, value) => {
  try {
    const nextValue = String(value ?? "");
    if (nextValue) sessionStorage.setItem(key, nextValue);
    else sessionStorage.removeItem(key);
  } catch {
    /* sessionStorage unavailable — refresh persistence simply won't work */
  }
};

const readAddAdvertiserDraft = () => {
  const draft = readJsonSessionItem(RESTORE_ADD_ADVERTISER_KEY);
  if (!draft || typeof draft !== "object") return null;
  const viewState = Number(draft.viewState);
  if (![1, 2, 3].includes(viewState)) return null;

  // Older drafts did not store an explicit completion flag. A content ref is
  // the only reliable evidence that their keyword request actually completed.
  const hasCompletionFlag = Object.prototype.hasOwnProperty.call(
    draft,
    "keywordRequestCompleted",
  );
  const keywordRequestCompleted = hasCompletionFlag
    ? draft.keywordRequestCompleted === true
    : Boolean(draft.fetchedContentRefId);
  const safeViewState =
    viewState === 3 || (viewState === 2 && !keywordRequestCompleted)
      ? 1
      : viewState;

  return {
    ...draft,
    viewState: safeViewState,
    keywordRequestCompleted,
  };
};

// Still called from the drill-down click handlers below — now redundant with
// the continuous sessionStorage sync, but harmless to leave (same value,
// written slightly earlier) and safer than touching every call site.
const markReturnToAnalytics = () => {
  try {
    sessionStorage.setItem(RESTORE_ANALYTICS_FLAG, "1");
  } catch {
    /* sessionStorage unavailable — fall back to default (projects list) */
  }
};

// Which view (if any) to restore on mount: 4 (Competitor Analytics) or
// 5 (Competitive Analysis, a sub-view of 4) when the flag + the view's
// required persisted data are all present; otherwise 0 (projects list).
// viewState 5 additionally requires a persisted competitor name — without
// it CompetitorComparison has nothing to render, so fall back to 4 (still
// requires the project id) rather than showing a broken view 5.
const getRestoreViewState = (addAdvertiserDraft) => {
  try {
    if (addAdvertiserDraft) {
      return addAdvertiserDraft.viewState;
    }
    if (!sessionStorage.getItem(RESTORE_ANALYTICS_FLAG)) return 0;
    if (!localStorage.getItem("pas_dashboard_selected_proj_id")) return 0;
    const persistedView = localStorage.getItem("pas_dashboard_view");
    if (
      persistedView === "5" &&
      localStorage.getItem(RESTORE_COMPARE_COMPETITOR_KEY)
    )
      return 5;
    if (persistedView === "4" || persistedView === "5") return 4;
    return 0;
  } catch {
    return 0;
  }
};

const AllProjects = ({ onSearch, onNavigateToAds, onRecentActivityClick, onCountryClick, setProjectContext, onBrandLimitReached }) => {
  const {
    user: authUser,
    token: authToken,
    planAccess,
    getCapabilityLimit,
    getCapabilityDecision,
  } = useAuth();
  // A missing decision means the account is still on the legacy plan response.
  // Only an explicit unified-policy denial locks a child control.
  const capabilityAllowed = (capabilityId) =>
    getCapabilityDecision(capabilityId)?.allowed !== false;
  const projectMemberLimit = getCapabilityLimit('projects.members', 'memberLimit');
  const [competitorUserId, setCompetitorUserId] = useState(null);
  const [isLoadingProjects, setIsLoadingProjects] = useState(true);
  const [isProjectLoading, setIsProjectLoading] = useState(false);
  // True from the moment "Generate Competitors" is clicked until the initial
  // rows have been fetched + ES-enriched. Decoupled from `isGenerating` because
  // the socket "completed" event can flip isGenerating off while the (slow, in
  // production) HTTP enrichment is still in flight — which would otherwise show
  // a false "No competitors available" message during that gap.
  const [isPreparingCompetitors, setIsPreparingCompetitors] = useState(false);
  const [progressStatus, setProgressStatus] = useState("");
  const socketRef = useRef(null);
  // content_ref_ids we've already joined a socket room for — lets a page
  // refresh rejoin the room(s) of any project still generating server-side
  // (per its persisted generation_status), not just the one active during
  // the original submit. Also read by the socket's own "connect" handler so
  // a reconnect (e.g. after a network drop) rejoins every tracked room, not
  // just the single most-recent one.
  const joinedRoomsRef = useRef(new Set());

  const [projects, setProjects] = useState([]);
  const [restoredAddAdvertiserDraft] = useState(() => readAddAdvertiserDraft());
  const initialRestoreViewState = getRestoreViewState(restoredAddAdvertiserDraft);
  const [selectedProjectId, setSelectedProjectId] = useState(() =>
    initialRestoreViewState === 4 || initialRestoreViewState === 5
      ? localStorage.getItem("pas_dashboard_selected_proj_id") || null
      : null,
  );
  const [addAdvertiserReturnProjectId, setAddAdvertiserReturnProjectId] = useState(
    () => restoredAddAdvertiserDraft?.returnProjectId || null,
  );
  const [contentRefId, setContentRefId] = useState(null);
  const [openDropdownId, setOpenDropdownId] = useState(null);
  const [openGeoId, setOpenGeoId] = useState(null);
  const [dropdownPos, setDropdownPos] = useState({ top: 0, left: 0 });
  // viewState 4 = a project's Competitor Analytics view; 5 = the Competitive
  // Analysis sub-view for one competitor. Restore whichever was active when
  // the user returns from a Dashboard drill-down or refreshes the page;
  // otherwise start on the projects list (0).
  const [viewState, setViewState] = useState(() => initialRestoreViewState);
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [editSearch, setEditSearch] = useState("");
  const [projectToDelete, setProjectToDelete] = useState(null);
  const [copiedId, setCopiedId] = useState(null);
  const [toast, setToast] = useState({
    show: false,
    message: "",
    type: "success",
  });

  const showToast = (message, type = "success", durationMs = 3000) => {
    setToast({ show: true, message, type });
    setTimeout(
      () => setToast({ show: false, message: "", type: "success" }),
      durationMs,
    );
  };

  const [websiteLink, setWebsiteLink] = useState(
    () => restoredAddAdvertiserDraft?.websiteLink || "",
  );
  const [showAdvertiserSuggestions, setShowAdvertiserSuggestions] =
    useState(false);
  const advertiserInputWrapperRef = useRef(null);
  const advertiserInputRef = useRef(null);
  const [selectedKeywords, setSelectedKeywords] = useState(
    () => Array.isArray(restoredAddAdvertiserDraft?.selectedKeywords)
      ? restoredAddAdvertiserDraft.selectedKeywords
      : [],
  );
  const [keywordSuggestions, setKeywordSuggestions] = useState(() =>
    Array.isArray(restoredAddAdvertiserDraft?.keywordSuggestions) &&
    restoredAddAdvertiserDraft.keywordSuggestions.length > 0
      ? restoredAddAdvertiserDraft.keywordSuggestions
      : [],
  );
  const [isGeneratingKeywords, setIsGeneratingKeywords] = useState(false);
  const [fetchedContentRefId, setFetchedContentRefId] = useState(
    () => restoredAddAdvertiserDraft?.fetchedContentRefId || "",
  );
  const [keywordRequestCompleted, setKeywordRequestCompleted] = useState(
    () => restoredAddAdvertiserDraft?.keywordRequestCompleted === true,
  );
  const [maxCompetitors, setMaxCompetitors] = useState(
    () => restoredAddAdvertiserDraft?.maxCompetitors || "15",
  );
  const [customKeyword, setCustomKeyword] = useState(
    () => restoredAddAdvertiserDraft?.customKeyword || "",
  );
  const [selectedCountries, setSelectedCountries] = useState(
    () => Array.isArray(restoredAddAdvertiserDraft?.selectedCountries)
      ? restoredAddAdvertiserDraft.selectedCountries
      : [],
  );
  const [countrySearch, setCountrySearch] = useState(
    () => restoredAddAdvertiserDraft?.countrySearch || "",
  );
  const [isCountryAccordionOpen, setIsCountryAccordionOpen] = useState(
    () => Boolean(restoredAddAdvertiserDraft?.isCountryAccordionOpen),
  );
  const [compareCompetitor, setCompareCompetitor] = useState(() =>
    initialRestoreViewState === 5
      ? { name: localStorage.getItem(RESTORE_COMPARE_COMPETITOR_KEY) }
      : null,
  );
  const [competitorToDelete, setCompetitorToDelete] = useState(null);
  const [isDeletingCompetitor, setIsDeletingCompetitor] = useState(false);

  const [showAddCompetitorModal, setShowAddCompetitorModal] = useState(false);
  const [manualCompName, setManualCompName] = useState("");
  const [manualCompUrl, setManualCompUrl] = useState("");
  const [isAddingCompetitor, setIsAddingCompetitor] = useState(false);

  // Rename brand modal (PATCH /update-advertiser)
  const [showRenameBrandModal, setShowRenameBrandModal] = useState(false);
  const [renameBrandValue, setRenameBrandValue] = useState("");
  const [isRenamingBrand, setIsRenamingBrand] = useState(false);
  // Keeps same-URL browser history in sync with the internal My Projects
  // screen state so Back returns list -> detail -> previous page in order.
  const projectHistoryInitRef = useRef(true);
  const projectHistoryLastSerializedRef = useRef("");

  const seedProjectHistoryState = (snapshot) => {
    const serialized = JSON.stringify(snapshot);
    const taggedSnapshot = { ...snapshot, [PROJECT_HISTORY_TAG]: true };
    projectHistoryInitRef.current = false;
    window.history.replaceState(taggedSnapshot, "", window.location.href);
    projectHistoryLastSerializedRef.current = serialized;
  };

  const writeProjectHistoryState = (nextSnapshot, { immediate = false } = {}) => {
    const serialized = JSON.stringify(nextSnapshot);
    if (serialized === projectHistoryLastSerializedRef.current) return;
    const taggedSnapshot = { ...nextSnapshot, [PROJECT_HISTORY_TAG]: true };

    if (immediate) {
      window.history.pushState(taggedSnapshot, "", window.location.href);
      projectHistoryLastSerializedRef.current = serialized;
      return;
    }

    const timer = setTimeout(() => {
      window.history.pushState(taggedSnapshot, "", window.location.href);
      projectHistoryLastSerializedRef.current = serialized;
    }, 180);

    return () => clearTimeout(timer);
  };

  // Auto-initialize connection to Node DB
  useEffect(() => {
    const isLocal = import.meta.env.VITE_PAS_CHECK_BASE_URL === "Local";

    const user = isLocal
      ? {
          ok: true,
          user_id: 281,
          name: "Tadeu Porto",
          name_f: "Tadeu",
          name_l: "Porto",
          email: "aishwarya@globussoft.in",
          login: "tadeuonbrand",
          subscriptions: [null, null, null, null, "2017-12-27"],
          categories: [null, "2017-12-27"],
          userSubscriptionType: 36,
          user_country: "India",
          Facebook: 0,
          Instagram: 0,
          Google: 0,
          YouTube: 0,
          GDN: 0,
          Reddit: 0,
          Native: 0,
          Quora: 0,
          Tiktok: 0,
        }
      : authUser;

    if (!user) {
      setIsLoadingProjects(false);
      return;
    }

    let active = true;
    const initDashboard = async () => {
      setIsLoadingProjects(true);
      try {
        const mongoId = await CompetitorAPI.initializeCompetitorSession(user);
        if (active) setCompetitorUserId(mongoId);

        if (mongoId && active) {
          const res = await CompetitorAPI.getDashboardProjects(mongoId);

          const richProjects = res?.body?.data?.projects || [];
          const fetchedProjectsStrings = res?.body?.data?.project_name || [];

          let mappedProjects = [];

          // Backend now optionally sends raw project objects containing monitoring and competitor ObjectIds
          if (richProjects.length > 0) {
            mappedProjects = richProjects.map((proj, idx) => {
              // Persisted generation state (see competitors_request schema) —
              // lets a page refresh mid-generation resume correctly instead of
              // showing a flat "no competitors" for a project that's actually
              // still being populated in the background.
              const isStillGenerating = proj.generation_status === "running";
              return {
                // Stable across reloads — MUST match the id a freshly-generated
                // project gets (`projectId = res?.data?._id` in handleSubmitData),
                // which is the real Mongo _id, not an array-index placeholder.
                // Using `real_proj_${idx}` here caused a real bug: a project
                // opened right after generation has `selectedProjectId` set to
                // its Mongo _id, but a later refresh reloads the list with
                // index-based ids that never match it — the "stale restore"
                // safety net below then (wrongly) treated the just-generated
                // project as deleted/stale and bounced the user back to the
                // projects list, while an "already existing" project (whose id
                // was already `real_proj_${idx}` from a previous load) matched
                // fine and correctly stayed open. Falls back to the index-based
                // id only on the rare doc with no `_id` (shouldn't happen for a
                // real Mongo document, but keeps this from ever crashing).
                id: proj._id ? String(proj._id) : `real_proj_${idx}`,
                project_id: proj._id ? String(proj._id) : null, // competitors_request._id → brand-cc (same value as `id` now; kept for any future consumer that specifically wants the raw Mongo id under this name)
                advertiser: proj.project_name,
                // Preserve the saved target country so exports and project UI
                // can show the exact region the user picked during creation.
                country: Array.isArray(proj.country)
                  ? proj.country.filter(Boolean)
                  : proj.country
                    ? [proj.country]
                    : [],
                // While still generating, show the originally requested count
                // so an in-progress project reads as "42/100", not "42/42"
                // (which reads as already done). But once generation has
                // actually finished, target_count can overstate reality — DS's
                // hard cap on /list's `limit` (see competitorOverfetchLimit's
                // DS_MAX_LIST_LIMIT clamp) leaves no overfetch headroom for a
                // 100-competitor request, so a single duplicate name in that
                // batch lands on 99 unique, not 100. Showing "0/100" then would
                // wrongly imply one more competitor is still coming in.
                initialCompetitorCount: isStillGenerating
                  ? (proj.target_count || proj.competitors?.length || 0)
                  : (proj.competitors?.length || 0),
                initialMonitoredCount: proj.monitoring?.length || 0,
                competitors: [], // full list populated when clicked
                contentRefId: proj.content_ref_id || null,
                isGenerating: isStillGenerating,
                // DS's reason for a finished-but-empty run (e.g. no verifiable
                // competitors for the selected country); shown in the empty state.
                generationMessage: proj.generation_message || null,
              };
            });
          } else {
            mappedProjects = fetchedProjectsStrings.map((projName, idx) => ({
              id: `real_proj_${idx}`,
              advertiser: projName,
              country: [],
              initialCompetitorCount: 0,
              initialMonitoredCount: 0,
              competitors: [],
            }));
          }
          setProjects((prev) => {
            return mappedProjects.map((newProj) => {
              // Preserve the already-loaded competitor list only when we are
              // rehydrating the same Mongo project id. Matching by advertiser
              // name is unsafe here because two different analyses can overlap
              // in time and a later refresh must never inherit a different
              // project's competitor rows just because the labels match.
              const existing = prev.find((p) => p.id === newProj.id);
              if (
                existing &&
                existing.competitors &&
                existing.competitors.length > 0
              ) {
                return { ...newProj, competitors: existing.competitors };
              }
              return newProj;
            });
          });

          trackProjectEvent('Dashboard', {
            dashboard_Advertisers: mappedProjects.map((p) => p.advertiser),
          });

          if (mappedProjects.length === 0 && active && initialRestoreViewState === 0) {
            setViewState(1);
          }
        } else if (active && initialRestoreViewState === 0) {
          trackProjectEvent('Dashboard', { dashboard_Advertisers: 'NA' });
          setViewState(1);
        }
      } catch (err) {
        console.error("Failed to load dashboard projects", err);
        if (active && initialRestoreViewState === 0) setViewState(1);
      } finally {
        if (active) setIsLoadingProjects(false);
      }
    };

    initDashboard();
    return () => {
      active = false;
    };
  }, [authUser]);

  // One-shot view initialization (runs once; ref-guarded so React StrictMode's
  // double-invoke in dev doesn't clobber a restored analytics view).
  const didInitViewRef = useRef(false);
  useEffect(() => {
    if (didInitViewRef.current) return;
    didInitViewRef.current = true;
    if (initialRestoreViewState !== 0) {
      // Same-tab remount (refresh, or Back from a Dashboard drill-down) — keep
      // the analytics view the lazy initializers above already restored. Do
      // NOT clear RESTORE_ANALYTICS_FLAG here: it's now maintained continuously
      // by the persistence effect below (kept in sync with viewState), not
      // consumed once — clearing it here would just make the very next
      // refresh fall through to "fresh visit" again.
    } else {
      // Fresh visit (new tab/window — sessionStorage doesn't carry over):
      // start on the projects list.
      setViewState(0);
      setSelectedProjectId(null);
      setCompareCompetitor(null);
    }
  }, []);

  // Close dropdowns on outside click / scroll.
  useEffect(() => {
    const handleClickOutside = (e) => {
      const isTrigger = e.target.closest(".dropdown-trigger");
      const isDropdown = e.target.closest(".dropdown-portal");

      if (!isTrigger && !isDropdown) {
        setOpenDropdownId(null);
        setOpenGeoId(null);
      }
    };

    const handleScroll = (e) => {
      // Keep dropdown open if scrolling INSIDE the dropdown itself
      if (e.target.closest && e.target.closest('.dropdown-portal')) return;
      setOpenDropdownId(null);
      setOpenGeoId(null);
    };

    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("scroll", handleScroll, true);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("scroll", handleScroll, true);
    };
  }, []);

  // Persist UI state to localStorage
  useEffect(() => {
    if (viewState !== null)
      localStorage.setItem("pas_dashboard_view", viewState);
    // Keep RESTORE_ANALYTICS_FLAG in sync with whether we're actually on the
    // analytics view — set while viewing it (so a refresh restores it), cleared
    // the moment the user navigates elsewhere on purpose (so a refresh from,
    // say, the projects list doesn't unexpectedly jump back into a project).
    try {
      if (viewState === 4 || viewState === 5)
        sessionStorage.setItem(RESTORE_ANALYTICS_FLAG, "1");
      else sessionStorage.removeItem(RESTORE_ANALYTICS_FLAG);
    } catch {
      /* sessionStorage unavailable — refresh restore simply won't work */
    }
  }, [viewState]);

  // Keep the Add New Advertiser wizard alive across refreshes while the user is
  // still in that flow. We store the last interactive step in sessionStorage so
  // reloading the page lands the user back on the setup screen instead of the
  // projects list.
  useEffect(() => {
    if (viewState === 1 || viewState === 2 || viewState === 3) {
      writeJsonSessionItem(RESTORE_ADD_ADVERTISER_KEY, {
        // A refresh cannot resume the in-flight HTTP request. Restore keyword
        // generation to the advertiser step, while preserving a completed
        // configuration if refresh happens during final project submission.
        viewState:
          viewState === 3
            ? keywordRequestCompleted
              ? 2
              : 1
            : viewState,
        websiteLink,
        selectedKeywords,
        keywordSuggestions,
        fetchedContentRefId,
        keywordRequestCompleted,
        maxCompetitors,
        customKeyword,
        selectedCountries,
        countrySearch,
        isCountryAccordionOpen,
        returnProjectId: addAdvertiserReturnProjectId,
      });
    } else {
      clearSessionItem(RESTORE_ADD_ADVERTISER_KEY);
    }
  }, [
    viewState,
    websiteLink,
    selectedKeywords,
    keywordSuggestions,
    fetchedContentRefId,
    keywordRequestCompleted,
    maxCompetitors,
    customKeyword,
    selectedCountries,
    countrySearch,
    isCountryAccordionOpen,
    addAdvertiserReturnProjectId,
  ]);

  // Keep the persisted compare-competitor name in sync with viewState 5, the
  // same way selectedProjectId is kept in sync with viewState 4 — needed so a
  // refresh on the Competitive Analysis view has something to restore.
  useEffect(() => {
    if (viewState === 5 && compareCompetitor?.name) {
      localStorage.setItem(RESTORE_COMPARE_COMPETITOR_KEY, compareCompetitor.name);
    } else if (viewState !== 5) {
      localStorage.removeItem(RESTORE_COMPARE_COMPETITOR_KEY);
    }
  }, [viewState, compareCompetitor]);

  useEffect(() => {
    if (selectedProjectId !== null) {
      localStorage.setItem("pas_dashboard_selected_proj_id", selectedProjectId);
    } else {
      localStorage.removeItem("pas_dashboard_selected_proj_id");
    }
  }, [selectedProjectId]);

  // Same-URL browser history for the My Projects surface.
  // We only track the list/detail/comparison states here; the setup wizard and
  // modal flows keep using their existing local state / refresh persistence.
  useEffect(() => {
    if (![0, 4, 5].includes(viewState)) return;

    const snapshot = {
      viewState,
      selectedProjectId: viewState === 0 ? null : selectedProjectId,
      compareCompetitorName:
        viewState === 5 ? compareCompetitor?.name || null : null,
    };
    if (projectHistoryInitRef.current) {
      seedProjectHistoryState(snapshot);
      return;
    }
    return writeProjectHistoryState(snapshot);
  }, [viewState, selectedProjectId, compareCompetitor?.name]);

  useEffect(() => {
    const onPopState = (event) => {
      const state = event.state;
      const isProjectsRoute = window.location.pathname === "/projects";
      if (!state || !state[PROJECT_HISTORY_TAG]) {
        // Fallback for plain /projects history entries that were created or
        // rewritten by another layer (for example the app shell's own
        // history-sync effect). If the browser landed on /projects, the My
        // Projects list should always be the visible state.
        if (isProjectsRoute) {
          setCompareCompetitor(null);
          setSelectedProjectId(null);
          setViewState(0);
        }
        return;
      }

      const nextViewState = Number(state.viewState);
      projectHistoryLastSerializedRef.current = JSON.stringify({
        viewState: Number.isFinite(nextViewState) ? nextViewState : 0,
        selectedProjectId: state.selectedProjectId ?? null,
        compareCompetitorName: state.compareCompetitorName ?? null,
      });

      if (nextViewState === 5 && state.compareCompetitorName) {
        setSelectedProjectId(state.selectedProjectId ?? null);
        setCompareCompetitor({ name: state.compareCompetitorName });
        setViewState(5);
        return;
      }

      setCompareCompetitor(null);
      setSelectedProjectId(state.selectedProjectId ?? null);
      setViewState(nextViewState === 4 ? 4 : 0);
    };

    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  // Auto-fetch competitors if we restored a selected project but it has no data.
  // `projects` is in the deps so this re-runs once the list finishes loading
  // asynchronously after a restore (browser Back) — otherwise the analytics view
  // would render with an empty competitor table. The ref guards against fetching
  // the same project more than once, which would otherwise loop forever for a
  // project that genuinely has zero competitors.
  // Skip if the project is currently generating (data arrives via socket, not API).
  const autoFetchedProjectRef = useRef(null);
  useEffect(() => {
    if (
      (viewState === 4 || viewState === 5) &&
      selectedProjectId &&
      projects.length > 0
    ) {
      const project = projects.find((p) => p.id === selectedProjectId);
      if (
        project &&
        (!project.competitors || project.competitors.length === 0) &&
        !isProjectLoading &&
        !project.isGenerating &&
        competitorUserId &&
        autoFetchedProjectRef.current !== selectedProjectId
      ) {
        autoFetchedProjectRef.current = selectedProjectId;
        openProject(selectedProjectId, project.advertiser, {
          switchView: false,
          resetCompetitorSearch: false,
        });
      }
    }
  }, [viewState, selectedProjectId, projects, isProjectLoading, competitorUserId]);

  // Safety net for a stale restore: if the persisted project id no longer exists
  // once the list has loaded, fall back to the projects list instead of showing
  // an empty analytics view.
  useEffect(() => {
    if (
      (viewState === 4 || viewState === 5) &&
      !isLoadingProjects &&
      selectedProjectId &&
      !projects.some((p) => p.id === selectedProjectId)
    ) {
      setViewState(0);
      setSelectedProjectId(null);
      setCompareCompetitor(null);
    }
  }, [viewState, isLoadingProjects, selectedProjectId, projects]);

  // --- SOCKET IO INTEGRATION ---
  // Refs to hold mutable values so socket handlers always see current state
  const selectedProjectIdRef = useRef(selectedProjectId);
  const contentRefIdRef = useRef(contentRefId);

  useEffect(() => {
    selectedProjectIdRef.current = selectedProjectId;
  }, [selectedProjectId]);
  useEffect(() => {
    contentRefIdRef.current = contentRefId;
  }, [contentRefId]);

  // Socket connects ONCE — same as Laravel: connect with token, join-room with content_ref_id
  useEffect(() => {
    // Competitor backend validates JWT with its own JWT_SECRET_KEY (different from PAS API)
    const socketToken =
      authToken || import.meta.env.VITE_COMPETITOR_SOCKET_TOKEN || "";
    if (!socketToken) return;

    const socketUrl = import.meta.env.VITE_COMP_SOCKET_URL;

    const socket = io(socketUrl, {
      auth: { token: socketToken },
      transports: ["websocket", "polling"],
    });

    socket.on("connect", () => {
      // Rejoin room on reconnect (e.g. after network drop)
      if (contentRefIdRef.current) {
        socket.emit("join-room", contentRefIdRef.current);
      }
      // Rejoin every project's room we know is still generating — covers the
      // page-refresh case, where this is a fresh socket connecting for the
      // first time and contentRefIdRef alone wouldn't cover projects other
      // than the one most recently submitted.
      for (const refId of joinedRoomsRef.current) {
        socket.emit("join-room", refId);
      }
    });

    // Event for ACTUAL data — appended batch by batch (matches Laravel)
    socket.on("competitor-batch", ({ content_ref_id, rows }) => {
      if (!rows || !Array.isArray(rows)) return;

      try {
        // BE already enriches rows with ES stats before emitting.
        // Use the pre-enriched fields directly — no extra API call needed here.
        const enrichedRows = rows.map((row, idx) => {
          const cName = row.name || row.competitor_name || row.advertiser;

          return {
            id: row.id || `real-${idx}-${Date.now()}`,
            name: cName,
            totalAds: row.total_ads || 0,
            todayAds: row.today_ads || 0,
            yesterdayAds: row.yesterday_ads || 0,
            lastWeekAds: row.last_week_ads || 0,
            lastMonthAds: row.last_month_ads || 0,
            impressions: row.impressions
              ? (typeof row.impressions === "number"
                  ? formatNumber(row.impressions)
                  : row.impressions)
              : "0",
            popularity: row.popularity || "Low (0%)",
            countries: row.countries
              ? Array.isArray(row.countries)
                ? row.countries
                : row.countries.split(",")
              : [],
            countryCounts: row.countryCounts || {},
            platforms: row.platforms
              ? Array.isArray(row.platforms)
                ? row.platforms
                : row.platforms.split(",")
              : [],
            budget: row.budget || "$0",
            isMonitored:
              row.is_monitored === 1 ||
              row.is_monitored === true ||
              row.monitored === true,
            specificToMatch: row.specific_to_match || null,
          };
        });

        // REPLACE competitors — matches Laravel's `aiAllRows = rows`
        // Backend sends the FULL list each time (getCompetitorTableRows queries all from DB)
        setProjects((prevProjects) => {
          const matchesProject = (p) =>
            content_ref_id
              ? p.contentRefId === content_ref_id
              : p.id === selectedProjectIdRef.current;

          return prevProjects.map((p) => {
            if (matchesProject(p)) {
              return {
                ...p,
                competitors: enrichedRows,
              };
            }
            return p;
          });
        });
      } catch (err) {
        console.error("Error enriching socket data:", err);
      }
    });

    // Progress events
    socket.on("competitor-progress", (data) => {
      const matchesProject = (p) =>
        (data?.content_ref_id && p.contentRefId === data.content_ref_id) ||
        (!data?.content_ref_id && p.id === selectedProjectIdRef.current);

      if (data?.status === "completed") {
        setProgressStatus("");
        // Fewer competitors than requested is a legitimate outcome (DS's real
        // candidate pool for a niche brand can be smaller than the target),
        // not a failure — but it's surprising if unexplained, so call it out
        // instead of leaving the user to wonder why they got 62 of 100.
        const generated = data?.generated ?? 0;
        const target = data?.target ?? 0;
        setProjects((prev) =>
          prev.map((p) =>
            matchesProject(p)
              ? {
                  ...p,
                  isGenerating: false,
                  // Card showed the requested target while generating (e.g.
                  // "0/100") — now that generation is actually done, replace
                  // it with the real final count so it doesn't keep implying
                  // one more competitor is still coming when it isn't (e.g.
                  // DS's /list limit cap means a 100-competitor request tops
                  // out at 99 if that batch has one duplicate name).
                  initialCompetitorCount: generated,
                  // Keep DS's explanation so the empty state can show it.
                  generationMessage: generated === 0 ? data?.message || null : null,
                }
              : p,
          ),
        );
        if (generated === 0 && data?.message) {
          // Zero results: show DS's own reason (e.g. 'No real, verifiable
          // competitors found for country="india"') instead of the generic
          // shortfall copy, which wrongly suggests the brand has none at all.
          showToast(`No competitors generated: ${data.message}`, "error", 8000);
        } else if (target > 0 && generated < target) {
          // toast only has two visual styles (green "success" / red anything-else)
          // — this isn't an error, so "success" is the correct (green) choice
          // even though the copy explains a shortfall rather than full success.
          // Longer than the 3s default — this message is long enough that 3s
          // isn't enough time to read it (flagged directly: "toast should
          // stay at least 1-2 second longer").
          showToast(
            `Generated ${generated} of ${target} requested competitors — that may be all the unique competitors available for this brand.`,
            "success",
            6000,
          );
        }
      } else if (data?.generated) {
        // DS's /list API reports true completion via progress_percentage —
        // surface it here so it's actually visible somewhere (previously
        // computed on the backend but never sent to the frontend at all).
        const pct =
          typeof data?.progress_percentage === "number"
            ? ` (${Math.round(data.progress_percentage)}% complete)`
            : "";
        setProgressStatus(
          `Generated ${data.generated} of ${data.target || "target"} competitors...${pct}`,
        );
      }
    });

    // Token limit exceeded (matches Laravel)
    socket.on("token-limit-exceeded", (data) => {
      setProgressStatus("");
      setProjects((prev) =>
        prev.map((p) =>
          (data?.content_ref_id && p.contentRefId === data.content_ref_id) ||
          (!data?.content_ref_id && p.id === selectedProjectIdRef.current)
            ? {
                ...p,
                isGenerating: false,
                initialCompetitorCount:
                  data?.generated ?? p.initialCompetitorCount,
              }
            : p,
        ),
      );
      showToast(
        `Daily token limit reached. ${data?.generated || 0} competitor(s) generated out of ${data?.target || "target"}.`,
        "error",
        6000,
      );
    });

    socket.on("connect_error", (error) => {
      console.error("Socket Connection Error:", error.message);
    });

    socketRef.current = socket;

    return () => {
      if (socket) socket.disconnect();
    };
  }, [authToken]); // Only reconnect when auth token changes
  // --- END SOCKET ---

  // Rejoin socket rooms for any project the backend says is still generating
  // (persisted generation_status — see initDashboard's mapping). Runs whenever
  // the project list changes, which covers both the initial dashboard load
  // after a page refresh and any project transitioning into "generating".
  useEffect(() => {
    for (const p of projects) {
      if (!p.isGenerating || !p.contentRefId) continue;
      if (joinedRoomsRef.current.has(p.contentRefId)) continue;
      joinedRoomsRef.current.add(p.contentRefId);
      if (socketRef.current?.connected) {
        socketRef.current.emit("join-room", p.contentRefId);
      }
      // If not connected yet, the socket's own "connect" handler above will
      // pick this up from joinedRoomsRef once it does connect.
    }
  }, [projects]);

  const addCustomKeyword = (e) => {
    if (e) e.preventDefault();
    if (!customKeyword.trim()) return;
    const kw = customKeyword.trim();
    const alreadySelected = selectedKeywords.some(
      (existing) => existing.toLowerCase() === kw.toLowerCase(),
    );
    if (alreadySelected) {
      showToast(`"${kw}" is already selected.`, "error");
      return;
    }
    if (
      !keywordSuggestions.some(
        (existing) => existing.toLowerCase() === kw.toLowerCase(),
      )
    ) {
      setKeywordSuggestions([kw, ...keywordSuggestions]);
    }
    setSelectedKeywords([...selectedKeywords, kw]);
    setCustomKeyword("");
  };

  const activeProject = projects.find((p) => p.id === selectedProjectId);
  const hasProjects = projects.length > 0;

  // Suggestions from already-added advertisers, filtered by substring match
  // against whatever the user has typed so far (e.g. "M" -> "MY" -> ...).
  const advertiserSuggestions = useMemo(() => {
    const query = websiteLink.trim().toLowerCase();
    if (!query) return [];
    const seen = new Set();
    return projects
      .filter((p) => p.advertiser && p.advertiser.toLowerCase().includes(query))
      .filter((p) => {
        const key = p.advertiser.toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
  }, [websiteLink, projects]);

  useEffect(() => {
    const handleClickOutside = (e) => {
      if (
        advertiserInputWrapperRef.current &&
        !advertiserInputWrapperRef.current.contains(e.target)
      ) {
        setShowAdvertiserSuggestions(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  // Auto-focus the advertiser input whenever the "Add New Advertiser" screen opens.
  useEffect(() => {
    if (viewState === 1) {
      advertiserInputRef.current?.focus();
    }
  }, [viewState]);

  const toggleKeyword = (kw) => {
    setSelectedKeywords((prev) =>
      prev.includes(kw) ? prev.filter((k) => k !== kw) : [...prev, kw],
    );
  };

  const toggleCountry = (code) => {
    setSelectedCountries((prev) =>
      prev.includes(code) ? prev.filter((c) => c !== code) : [...prev, code],
    );
  };

  const filteredCountries = useMemo(() => {
    const query = countrySearch.trim().toLowerCase();
    if (!query) return COUNTRIES;
    return COUNTRIES.filter((c) => c.name.toLowerCase().includes(query));
  }, [countrySearch]);

  const handleNextPhase = async () => {
    if (!websiteLink) return;
    // Never let a new advertiser reuse suggestions or a Python session from a
    // previous request, especially after Add Another or an interrupted reload.
    setKeywordRequestCompleted(false);
    setFetchedContentRefId("");
    setKeywordSuggestions([]);
    setSelectedKeywords([]);
    setCustomKeyword("");
    setIsGeneratingKeywords(true);
    // Temporarily go to state 3 (loading) to let user know something is happening
    setViewState(3);
    try {
      // First check if brand already exists (matching legacy blade behavior)
      // Force lowercase to match case-sensitive backend storage.
      // Keep the full domain (including TLD) — "cobra" and "cobra.sa" are
      // different brands, only exact-domain matches (e.g. with/without
      // "https://" or "www.") should be treated as duplicates.
      const brandFromUrl = websiteLink
        .replace(/^https?:\/\//i, "")
        .replace(/^www\./i, "")
        .split("/")[0]
        .toLowerCase();
      const checkResp = await CompetitorAPI.checkBrand(
        brandFromUrl,
        competitorUserId,
      );

      if (checkResp?.statusCode === 200 || checkResp?.statusCode === "200") {
        showToast("This brand already exists.", "error");
        setViewState(1); // Go back to the input form
        return;
      }

      const adv = "";
      const response = await CompetitorAPI.fetchKeywordsBasedOnWebsite(
        websiteLink,
        adv,
      );
      let extractedKws = [];
      if (response?.data?.keywords && Array.isArray(response.data.keywords)) {
        extractedKws = response.data.keywords;
      } else if (response?.data && Array.isArray(response.data)) {
        extractedKws = response.data;
      } else if (response?.keywords && Array.isArray(response.keywords)) {
        extractedKws = response.keywords;
      }

      // CAPTURE THE UUID SESSION ID FROM PYTHON
      const responseContentRefId =
        response?.data?.content_ref_id || response?.content_ref_id || "";

      if (extractedKws.length > 0) {
        setFetchedContentRefId(responseContentRefId);
        setKeywordSuggestions(extractedKws);
        setKeywordRequestCompleted(true);
        setViewState(2); // Move to keyword selection only when keywords are available
      } else {
        setFetchedContentRefId("");
        setKeywordRequestCompleted(false);
        showToast(
          "Failed to fetch keywords. Please try again.",
          "error",
        );
        setViewState(1); // Go back to input so user can retry with domain pre-filled
      }
    } catch (error) {
      if (isSessionExpiredError(error)) {
        // Session expired — handle401() is already redirecting to login.
        // Show the correct reason instead of a misleading "fetch keywords" error.
        showToast("Your session has expired. Please log in again.", "error");
        return;
      }
      console.error("Failed to fetch keywords:", error);
      setFetchedContentRefId("");
      setKeywordRequestCompleted(false);
      showToast(
        "Failed to fetch keywords. Please try again.",
        "error",
      );
      setViewState(1); // Go back to input so user can retry with domain pre-filled
    } finally {
      setIsGeneratingKeywords(false);
    }
  };

  const handleSubmitData = async () => {
    if (!capabilityAllowed("projects.competitors.discovery")) {
      showToast("Your current plan does not include competitor discovery.", "error");
      return;
    }
    if (!websiteLink || selectedKeywords.length === 0) return;
    setViewState(3); // Loading screen
    setIsPreparingCompetitors(true); // keep the buffer up through fetch + ES enrich

    // 1. Normalize specifically for matching existing projects/labels in our local state
    // Keep the full domain (including TLD) — only strip protocol/www and any path/query.
    const normalizedAdvertiser = websiteLink
      .replace(/^https?:\/\//i, "")
      .replace(/^www\./i, "")
      .split("/")[0];

    // Resolve selected ISO codes to full names so the AI-generation prompt
    // reads naturally (e.g. "United States" rather than "us").
    const selectedCountryNames = selectedCountries
      .map((code) => COUNTRIES.find((c) => c.code === code)?.name)
      .filter(Boolean);

    try {
      const newRefId = fetchedContentRefId || Date.now().toString();
      setContentRefId(newRefId);
      // This ref only exists to bridge the keyword-generation step into a
      // single submit flow. Clear it immediately so the next project cannot
      // accidentally reuse the same socket room/content_ref_id.
      setFetchedContentRefId("");
      const userId = competitorUserId || authUser?.user_id;

      // 🚀 JOIN THE ROOM (Matches Laravel/Node standard: just the string ID)
      if (socketRef.current?.connected) {
        socketRef.current.emit("join-room", newRefId);
      } else {
        console.warn(
          "Socket NOT connected! Cannot join room:",
          newRefId,
          "socket state:",
          socketRef.current?.connected,
        );
      }

      // ⚠️ PASS ORIGINAL websiteLink (full domain) to backend
      // Backend will handle stripping for MongoDB, but use FULL for Python
      const res = await CompetitorAPI.checkCompetitorProcess(
        newRefId,
        selectedKeywords,
        parseInt(maxCompetitors, 10),
        websiteLink, // Send original domain
        userId,
        selectedCountryNames,
      );

      // Build project stub first
      const projectId = res?.data?._id || `proj_${Date.now()}`;
      const newProject = {
        id: projectId,
        advertiser: normalizedAdvertiser,
        country: selectedCountryNames,
        initialCompetitorCount: parseInt(maxCompetitors, 10),
        initialMonitoredCount: 0,
        competitors: [],
        brand_url: websiteLink,
        contentRefId: newRefId,
        isGenerating: true,
        summary: {
          active_monitors: 0,
          total_ads_tracked: 0,
          avg_budget: 0,
          competitors_count: 0,
        },
      };

      setProjects((prev) => [newProject, ...prev.filter((p) => p.id !== projectId)]);
      setSelectedProjectId(projectId);
      setCompetitorSearch("");
      clearSessionItem(RESTORE_COMPETITOR_SEARCH_KEY);
      setWebsiteLink("");
      setSelectedKeywords([]);
      setKeywordSuggestions([]);
      setKeywordRequestCompleted(false);
      setCustomKeyword("");
      setSelectedCountries([]);
      setCountrySearch("");
      setIsCountryAccordionOpen(false);
      setMaxCompetitors("15");
      setViewState(4);
      // No user-activity event here any more (was 'Project-click'): it duplicated
      // the project-click event. Generation is logged on project click as
      // Competitor-generation / Competitor-generation-with-country (openProject).

      // 🚀 TRIGGER STORAGE & BACKGROUND SYNC — matches Laravel:
      // 1. Call get-store-process-competitors
      // 2. Use its HTTP response to render INITIAL rows immediately
      // 3. Socket competitor-batch events will REPLACE rows as more arrive
      const exceeded = res?.data?.exceeded || res?.exceeded;
      if (!exceeded) {
        trackProductEvent('competitors_generated', {
          generate_competitors: 'success',
          entry_point: 'projects',
          feature_name: 'competitor_generation',
          request_context: 'project',
        });
        // Separate event only when the user restricted generation to one or
        // more Target Countries. GA4 caps parameter values at 100 chars.
        if (selectedCountryNames.length > 0) { // only when Target Countries were picked
          trackProductEvent('competitor_gen_with_country', { // GA4 event name
            entry_point: 'projects',                   // fired from the Projects page
            feature_name: 'competitor_generation',     // same feature as competitors_generated
            request_context: 'project',
            country: selectedCountryNames.join(',').slice(0, 100), // e.g. "India,United States" (GA4 100-char cap)
            country_count: selectedCountryNames.length,            // how many countries were picked
          });
        }
      }
      if (!exceeded) {
        try {
          const storeResp = await CompetitorAPI.getStoreProcessCompetitors(
            websiteLink,
            newRefId,
            parseInt(maxCompetitors, 10),
            userId,
          );

          const apiData = storeResp?.body?.data || storeResp?.data || {};
          const initialRows = apiData.rows || [];

          if (apiData.status === "limit_exceeded") {
            showToast("Daily AI token limit exceeded", "error");
            setProjects((prev) =>
              prev.map((p) =>
                p.id === projectId ? { ...p, isGenerating: false } : p,
              ),
            );
            return;
          }

          // Render initial rows from HTTP response (same as Laravel's renderAiPage)
          if (initialRows.length > 0) {
            // Enrich with ES stats
            const names = initialRows.map((r) => r.name);
            let esMap = {};
            if (names.length > 0) {
              const statsRes = await CompetitorAPI.getCompetitorCountNew(names);
              esMap = statsRes?.body?.data || {};
            }

            const enriched = initialRows.map((row, idx) => {
              const stats = esMap[row.name] || {};
              const initPopVal = stats.averagePopularity || 0;
              const initPopLabel = initPopVal > 66 ? "High" : initPopVal > 33 ? "Medium" : "Low";
              const initPopFormatted = Number(initPopVal).toFixed(2);
              return {
                id: row.id || `init-${idx}-${Date.now()}`,
                requestId: row.comp_request_id,
                name: row.name,
                totalAds: stats.competitorsCount || 0,
                todayAds: stats.todayAdsCount || 0,
                yesterdayAds: stats.yesterdayAdsCount || 0,
                lastWeekAds: stats.lastWeekAdsCount || 0,
                lastMonthAds: stats.lastMonthAdsCount || 0,
                impressions: stats.averageImpression
                  ? formatNumber(stats.averageImpression)
                  : "0",
                popularity: stats.averagePopularity
                  ? `${initPopLabel} (${initPopFormatted}%)`
                  : "Low (0%)",
                countries: stats.uniqueCountries || [],
                countryCounts: stats.countryCounts || {},
                platforms: (() => {
                  const p = [];
                  const pc = stats.platformCompetitorCount || {};
                  if (pc.facebook > 0) p.push("Facebook");
                  if (pc.instagram > 0) p.push("Instagram");
                  if (pc.google > 0) p.push("Google");
                  return p;
                })(),
                budget: stats.totalBudget
                  ? `$${Number(stats.totalBudget).toLocaleString()}`
                  : "$0",
                isMonitored: row.monitoring || false,
                specificToMatch: row.specific_to_match || null,
              };
            });

            setProjects((prev) =>
              prev.map((p) =>
                p.id === projectId
                  ? {
                      ...p,
                      competitors: enriched,
                      isGenerating: apiData.status === "running",
                    }
                  : p,
              ),
            );
          }

          // If completed already, stop generating
          if (apiData.status === "completed") {
            setProjects((prev) =>
              prev.map((p) =>
                p.id === projectId ? { ...p, isGenerating: false } : p,
              ),
            );
          }
        } catch (err) {
          // Don't block — socket will still deliver data from background loop
          console.error(
            "getStoreProcessCompetitors failed (socket will still deliver):",
            err,
          );
        }
      }
    } catch (e) {
      if (isSessionExpiredError(e)) {
        showToast("Your session has expired. Please log in again.", "error");
        return;
      }
      console.error("Failed to generate competitors", e);
      // A client-side abort (competitorFetch's own timeoutMs) or the backend's
      // clean 504/502 (its DS call timed out/failed — see DS_PREPARE_TIMEOUT_MS
      // in competitorService.js) both land here, since checkCompetitorProcess
      // is awaited directly. Either way, no brand is left behind: the backend
      // deletes the phantom project doc it created before calling DS.
      const isTimeout =
        e instanceof CompetitorFetchTimeoutError ||
        /\b(504|502)\b/.test(e?.message || "");
      showToast(
        isTimeout
          ? "The competitor generation service took too long to respond. Please try again — requesting fewer competitors may help."
          : "Error generating competitors. Please try again.",
        "error",
        isTimeout ? 6000 : 3000,
      );
      setViewState(1); // Go back to start on error
    } finally {
      // Initial rows are fetched + enriched (or we errored out) — let the empty
      // state resolve to its real value. Any further rows arrive via socket.
      setIsPreparingCompetitors(false);
    }
  };

  // Build the canonical competitor row payload from the ES stats response so
  // the batch and fallback hydration paths stay in sync.
  const buildCompetitorStatsRow = (competitor, stats = {}) => {
    const platforms = [];
    const pc = stats.platformCompetitorCount || {};
    if (pc.facebook > 0) platforms.push("Facebook");
    if (pc.instagram > 0) platforms.push("Instagram");
    if (pc.google > 0) platforms.push("Google");

    const popVal = Number(stats.averagePopularity) || 0;
    let popLabel = "Low";
    if (popVal > 66) popLabel = "High";
    else if (popVal > 33) popLabel = "Medium";

    const formattedPop = popVal ? popVal.toFixed(2) : "0";
    const budgetFmt = stats.totalBudget
      ? `$${Number(stats.totalBudget).toLocaleString()}`
      : "$0";

    return {
      ...competitor,
      totalAds: stats.competitorsCount || 0,
      todayAds: stats.todayAdsCount || 0,
      yesterdayAds: stats.yesterdayAdsCount || 0,
      lastWeekAds: stats.lastWeekAdsCount || 0,
      lastMonthAds: stats.lastMonthAdsCount || 0,
      impressions: formatNumber(stats.averageImpression || 0),
      popularity: `${popLabel} (${formattedPop}%)`,
      budget: budgetFmt,
      countries: stats.uniqueCountries || [],
      countryCounts: stats.countryCounts || {},
      platforms,
      statsLoaded: true,
    };
  };

  const openProject = async (
    id,
    advertiserName,
    { switchView = true, resetCompetitorSearch = true } = {},
  ) => {
    // Switching to another project ends any in-progress generate buffer.
    setIsPreparingCompetitors(false);
    if (projectHistoryInitRef.current) {
      seedProjectHistoryState({
        viewState: 0,
        selectedProjectId: null,
        compareCompetitorName: null,
      });
    }
    setSelectedProjectId(id);
    if (resetCompetitorSearch) {
      // Only clear on an intentional project switch; refresh restoration keeps
      // the current brand's search term so the page feels stateful.
      setCompetitorSearch("");
      clearSessionItem(RESTORE_COMPETITOR_SEARCH_KEY);
    }
    setOpenDropdownId(null);
    setOpenGeoId(null);
    // `switchView: false` lets a caller use this purely to fetch/hydrate a
    // project's competitor data without forcing the view to 4 — needed by
    // the restore-on-refresh auto-fetch effect below, which can otherwise
    // silently downgrade a restored viewState 5 (Competitive Analysis) back
    // to 4 the moment it fetches data for a project with no competitors
    // loaded yet.
    if (switchView) {
      writeProjectHistoryState(
        {
          viewState: 4,
          selectedProjectId: id,
          compareCompetitorName: null,
        },
        { immediate: true },
      );
      setViewState(4);
    }

    // Check if we've already loaded this project's competitors
    const targetProj = projects.find((p) => p.id === id);
    // Project click is logged as competitor generation — split by whether the
    // project was generated with target countries.
    const projectCountries = Array.isArray(targetProj?.country) // countries saved on the project (from /get-projects)
      ? targetProj.country.filter(Boolean)                      // drop empty values
      : [];                                                     // no countries → plain generation
    const projectEventMethod = projectCountries.length > 0      // method stored in user_activities
      ? 'Competitor-generation-with-country'                    // project generated with target countries
      : 'Competitor-generation';                                // project generated without countries
    if (
      targetProj &&
      targetProj.competitors &&
      targetProj.competitors.length > 0
    ) {
      trackProjectEvent(projectEventMethod, { // was 'Project-click' (competitors already loaded)
        project_name: advertiserName ?? 'NA',
        competitors: targetProj.competitors.map((c) => c.name),
        ...(projectCountries.length > 0 ? { country: projectCountries } : {}), // send countries only when present
      });
      return; // Already fetched
    }

    // If project is currently generating via AI, data comes via socket — don't call API
    if (targetProj?.isGenerating) {
      return;
    }

    // Fetch Live Competitors Data For Project
    if (competitorUserId && advertiserName) {
      setIsProjectLoading(true);
      try {
        const page = 1;
        const limit = 100;
        const compResp = await CompetitorAPI.generateCompetitorsSearch(
          advertiserName,
          competitorUserId,
          page,
          limit,
        );

        if (compResp?.body?.data?.comp_details) {
          const remoteDetails = Object.entries(compResp.body.data.comp_details);

          const remoteCompetitors = remoteDetails.map(
            ([compName, details], idx) => {
              // Default placeholders before /get-competitor-count finishes.
              // statsLoaded:false → per-cell shimmer until the stats API answers.
              return {
                id: details.id, // mongo _id of competitor
                requestId: details.comp_request_id,
                name: compName,
                totalAds: 0,
                todayAds: 0,
                yesterdayAds: 0,
                lastWeekAds: 0,
                lastMonthAds: 0,
                impressions: "...",
                popularity: "...",
                countries: [],
                countryCounts: {},
                platforms: [],
                budget: "...",
                isMonitored: details.monitoring,
                statsLoaded: false,
                specificToMatch: details.specific_to_match || null,
              };
            },
          );

          // 1. Set the initial array of competitors with zeroed/empty placeholders
          setProjects((prev) =>
            prev.map((p) =>
              p.id === id ? { ...p, competitors: remoteCompetitors } : p,
            ),
          );

          trackProjectEvent(projectEventMethod, { // was 'Project-click' (competitors just fetched)
            project_name: advertiserName ?? 'NA',
            competitors: remoteCompetitors.map((c) => c.name),
            ...(projectCountries.length > 0 ? { country: projectCountries } : {}), // send countries only when present
          });

          let useBatchHydration = false;
          const competitorNames = remoteCompetitors
            .map((comp) => comp.name)
            .filter(Boolean);

          const applyCompetitorStats = (statsByName = {}) => {
            const enrichedCompetitors = remoteCompetitors.map((comp) =>
              buildCompetitorStatsRow(comp, statsByName?.[comp.name] || {})
            );

            setProjects((prev) =>
              prev.map((p) =>
                p.id === id ? { ...p, competitors: enrichedCompetitors } : p,
              ),
            );
          };

          // Prefer one batched stats request so opening a project does not fan
          // out into one HTTP round-trip per competitor row. If the batch path
          // fails, the legacy row-by-row fallback below still runs. Do not put a
          // client timeout on this request: aborting fetch does not cancel the
          // server's ES work, so a timeout followed by fallback would duplicate
          // the expensive queries while the first request is still executing.
          try {
            const statsRes = await CompetitorAPI.getCompetitorCountNew(competitorNames);
            const statsByName = statsRes?.body?.data || statsRes?.data || {};

            const isSuccessfulResponse =
              statsRes?.statusCode === 200 &&
              statsRes?.body?.status === "success";
            const hasEveryCompetitor = competitorNames.every((name) =>
              Object.prototype.hasOwnProperty.call(statsByName, name),
            );

            if (!isSuccessfulResponse || !hasEveryCompetitor) {
              throw new Error("Batched competitor stats response was incomplete.");
            }

            applyCompetitorStats(statsByName);
            useBatchHydration = true;
          } catch (batchErr) {
            console.warn(
              "Batched competitor stats lookup failed; falling back to per-competitor requests.",
              batchErr,
            );
          }

          if (!useBatchHydration) {
            // 2. Fire independent async API calls to get analytics for each competitor
            remoteCompetitors.forEach((comp) => {
              CompetitorAPI.getCompetitorCount(comp.name)
              .then((statsResp) => {
                const pData = statsResp?.body?.data || statsResp?.data; // Check response structure
                if (pData) {
                  setProjects((prev) =>
                    prev.map((p) => {
                      if (p.id !== id) return p;

                      const updatedCompetitors = p.competitors.map((c) => {
                        if (c.id !== comp.id) return c;

                        const platforms = [];
                        const pc2 = pData.platformCompetitorCount || {};
                        if (pc2.facebook > 0) platforms.push("Facebook");
                        if (pc2.instagram > 0) platforms.push("Instagram");
                        if (pc2.google > 0) platforms.push("Google");

                        let popLabel = "Low";
                        if (pData.averagePopularity > 66) popLabel = "High";
                        else if (pData.averagePopularity > 33)
                          popLabel = "Medium";

                        const formattedPop = pData.averagePopularity
                          ? Number(pData.averagePopularity).toFixed(2)
                          : "0";

                        const budgetFmt = pData.totalBudget
                          ? `$${pData.totalBudget.toLocaleString()}`
                          : "$0";

                        return {
                          ...c,
                          totalAds: pData.competitorsCount || 0,
                          todayAds: pData.todayAdsCount || 0,
                          yesterdayAds: pData.yesterdayAdsCount || 0,
                          lastWeekAds: pData.lastWeekAdsCount || 0,
                          lastMonthAds: pData.lastMonthAdsCount || 0,
                          impressions: formatNumber(
                            pData.averageImpression || 0,
                          ),
                          popularity: `${popLabel} (${formattedPop}%)`,
                          budget: budgetFmt,
                          countries: pData.uniqueCountries || [],
                          countryCounts: pData.countryCounts || {},
                          platforms: platforms,
                          statsLoaded: true, // API answered — shimmer off
                        };
                      });
                      return { ...p, competitors: updatedCompetitors };
                    }),
                  );
                } else {
                  // Empty response — still stop the shimmer, show zeros.
                  markCompetitorStatsLoaded(id, comp.id);
                }
              })
              .catch((e) => {
                console.error("Could not fetch stats for", comp.name, e);
                markCompetitorStatsLoaded(id, comp.id);
              });
            });
          }
        }
      } catch (err) {
        console.error("Failed to load competitors", err);
      } finally {
        setIsProjectLoading(false);
      }
    }
  };

  // Stop the per-cell shimmer for a row whose stats call failed / returned
  // nothing — zeros are shown instead of an endless shimmer.
  const markCompetitorStatsLoaded = (projectId, compId) => {
    setProjects((prev) =>
      prev.map((p) => {
        if (p.id !== projectId) return p;
        return {
          ...p,
          competitors: (p.competitors || []).map((c) =>
            c.id === compId && c.statsLoaded === false
              ? {
                  ...c,
                  statsLoaded: true,
                  impressions: "0",
                  popularity: "Low (0%)",
                  budget: "$0",
                }
              : c,
          ),
        };
      }),
    );
  };

  const toggleMonitoringStatus = async (project, competitor) => {
    if (!capabilityAllowed("projects.competitors.monitoring")) {
      showToast("Your current plan does not include competitor monitoring.", "error");
      return;
    }
    // "0" = Enable, "1" = Disable (Node.js backend expectation)
    const newStatus = competitor.isMonitored ? "1" : "0";
    try {
      const result = await CompetitorAPI.updateMonitoringStatus({
        competitor_request_id: competitor.requestId || project.id,
        competitor_id: competitor.id,
        competitor_name: competitor.name,
        project_name: project.advertiser || project.name,
        status: newStatus,
        brand_url: project.brand_url || project.website || websiteLink,
        user_id: competitorUserId,
      });

      // Update local state if successful
      // Backend might return 200 (Success) or 201 (Already set)
      if (
        result.statusCode === 200 ||
        result.statusCode === 201 ||
        result.statusCode === "200" ||
        result.statusCode === "201"
      ) {
        showToast(
          newStatus === "0"
            ? "Monitoring status enabled successfully."
            : "Monitoring status disabled successfully.",
        );
        trackProjectEvent('monitoring-status', {
          project_name:       project.advertiser || project.name,
          advertiser:         competitor.name,
          monitoring_status:  newStatus === "0" ? "on" : "off",
        });
        trackProductEvent('monitoring_status_changed', {
          monitoring_status: newStatus === "0" ? "enabled" : "disabled",
          entry_point: 'projects',
          feature_name: 'competitor_monitoring',
          request_context: 'project',
        });
        setProjects((prev) =>
          prev.map((p) => {
            if (p.id !== project.id) return p;
            const monitoredDelta = newStatus === "0" ? 1 : -1;
            return {
              ...p,
              initialMonitoredCount: Math.max(
                0,
                (p.initialMonitoredCount || 0) + monitoredDelta,
              ),
              competitors: p.competitors.map((c) =>
                c.id === competitor.id
                  ? { ...c, isMonitored: !c.isMonitored }
                  : c,
              ),
            };
          }),
        );
      }
    } catch (error) {
      console.error("Failed to toggle monitoring status", error);
    }
  };

  // Client-side pre-check so the user sees the upgrade prompt immediately on click,
  // instead of filling out the whole "Add New Advertiser" form and only finding out
  // at submit time (the server still enforces this too — insertCompRequests's brand
  // quota check — this is just a faster, friendlier front door to the same limit).
  const startNewProject = () => {
    if (!capabilityAllowed("projects.brand.create")) {
      onBrandLimitReached?.();
      return;
    }
    const brandLimit = getCapabilityLimit('projects.brand.create', 'brandLimit')
      ?? planAccess?.competitorLimits?.brandLimit;
    if (typeof brandLimit === "number" && projects.length >= brandLimit) {
      onBrandLimitReached?.();
      return;
    }
    setWebsiteLink("");
    setSelectedKeywords([]);
    setKeywordSuggestions([]);
    setFetchedContentRefId("");
    setKeywordRequestCompleted(false);
    setCustomKeyword("");
    setSelectedCountries([]);
    setCountrySearch("");
    setIsCountryAccordionOpen(false);
    setMaxCompetitors("15");
    setAddAdvertiserReturnProjectId(
      addAdvertiserReturnProjectId ||
        (viewState === 4 && selectedProjectId ? selectedProjectId : null),
    );
    setViewState(1);
  };

  const goBackToAllProjects = () => {
    // If we are on a tagged project-history entry, use the real browser stack
    // so Back/Forward stays aligned with the visible project screens.
    if (
      (viewState === 4 || viewState === 5) &&
      window.history.state?.[PROJECT_HISTORY_TAG]
    ) {
      window.history.back();
      return;
    }
    setSelectedProjectId(null);
    setAddAdvertiserReturnProjectId(null);
    setCompareCompetitor(null);
    setViewState(0);
  };

  const exitAddAdvertiserFlow = () => {
    if (addAdvertiserReturnProjectId) {
      setSelectedProjectId(addAdvertiserReturnProjectId);
      setViewState(4);
      return;
    }
    goBackToAllProjects();
  };

  const toggleMonitoring = (projId, compId) => {
    setProjects((prev) =>
      prev.map((proj) => {
        if (proj.id !== projId) return proj;
        return {
          ...proj,
          competitors: proj.competitors.map((comp) =>
            comp.id === compId
              ? { ...comp, isMonitored: !comp.isMonitored }
              : comp,
          ),
        };
      }),
    );
  };

  const openAddCompetitorModal = () => {
    if (!capabilityAllowed("projects.manage")) {
      showToast("Your current plan does not include project management.", "error");
      return;
    }
    setManualCompName("");
    setManualCompUrl("");
    setShowAddCompetitorModal(true);
  };

  // ── Rename brand ──────────────────────────────────────────────────────
  const openRenameBrandModal = () => {
    if (!capabilityAllowed("projects.manage")) {
      showToast("Your current plan does not include project management.", "error");
      return;
    }
    if (activeProject?.generation_status === "running") {
      showToast("Please wait until analysis completes before renaming the brand.", "error");
      return;
    }
    setRenameBrandValue(activeProject?.advertiser || "");
    setShowRenameBrandModal(true);
  };

  const closeRenameBrandModal = () => {
    if (isRenamingBrand) return;
    setShowRenameBrandModal(false);
    setRenameBrandValue("");
  };

  const handleRenameBrand = async (e) => {
    if (e) e.preventDefault();
    if (!activeProject) return;
    if (activeProject?.generation_status === "running") {
      showToast("Please wait until analysis completes before renaming the brand.", "error");
      return;
    }
    const oldName = activeProject.advertiser;
    // Brands are stored lowercased (same normalization as project creation).
    const newName = renameBrandValue.trim().toLowerCase();
    if (!newName || newName === (oldName || "").toLowerCase()) {
      closeRenameBrandModal();
      return;
    }
    const duplicate = projects.some(
      (p) => p.id !== activeProject.id && (p.advertiser || "").toLowerCase() === newName,
    );
    if (duplicate) {
      showToast(`A project named "${newName}" already exists.`, "error");
      return;
    }

    setIsRenamingBrand(true);
    try {
      const resp = await CompetitorAPI.renameAdvertiser(
        competitorUserId,
        oldName,
        newName,
        activeProject.id,
        activeProject.contentRefId,
      );

      if (resp?.body?.status === "success") {
        setProjects((prev) =>
          prev.map((p) =>
            p.id === activeProject.id ? { ...p, advertiser: newName } : p,
          ),
        );
        showToast("Brand renamed successfully.");
        setShowRenameBrandModal(false);
        setRenameBrandValue("");
      } else {
        showToast(resp?.body?.message || "Failed to rename brand.", "error");
      }
    } catch (err) {
      console.error("Failed to rename brand", err);
      showToast("Failed to rename brand. Please try again.", "error");
    } finally {
      setIsRenamingBrand(false);
    }
  };

  const closeAddCompetitorModal = () => {
    if (isAddingCompetitor) return;
    setShowAddCompetitorModal(false);
    setManualCompName("");
    setManualCompUrl("");
  };

  const handleAddManualCompetitor = async (e) => {
    if (e) e.preventDefault();
    const name = manualCompName.trim();
    const url = manualCompUrl.trim();
    if (!name || !activeProject) return;

    const duplicate = (activeProject.competitors || []).some(
      (c) => (c.name || "").toLowerCase() === name.toLowerCase(),
    );
    if (duplicate) {
      showToast(`"${name}" is already in this project.`, "error");
      return;
    }

    if (url && !isValidWebsiteUrl(url)) {
      showToast(
        "Please enter a valid website URL (e.g. walmart.com), or leave it blank.",
        "error",
      );
      return;
    }

    setIsAddingCompetitor(true);
    try {
      const resp = await CompetitorAPI.addManualCompetitor({
        userId: competitorUserId,
        advertiser: activeProject.advertiser,
        competitorName: name,
        competitorUrl: url,
      });

      const added = resp?.body?.data;
      if (!added) {
        showToast(
          resp?.body?.message || "Failed to add competitor. Please try again.",
          "error",
        );
        return;
      }

      const newCompetitor = {
        id: added.id || `manual-${Date.now()}`,
        requestId: added.comp_request_id,
        name: added.name || name,
        totalAds: 0,
        todayAds: 0,
        yesterdayAds: 0,
        lastWeekAds: 0,
        lastMonthAds: 0,
        impressions: "...",
        popularity: "...",
        countries: [],
        countryCounts: {},
        platforms: [],
        budget: "...",
        isMonitored: false,
        statsLoaded: false, // per-cell shimmer until stats arrive
      };

      setProjects((prev) =>
        prev.map((p) =>
          p.id === activeProject.id
            ? { ...p, competitors: [newCompetitor, ...(p.competitors || [])] }
            : p,
        ),
      );

      // Only one toast can show at a time (see showToast), so fold the
      // "no ad data yet" notice into the same message rather than firing a
      // second toast right after — a manually-typed name is trusted input
      // (this path exists so a user can pre-emptively track a competitor
      // before we've crawled any of their ads), so this is informational
      // only and never blocks the add.
      if (added.already_existed) {
        showToast("Competitor already in this project.");
      } else if (added.has_ad_data === false) {
        showToast(
          `"${newCompetitor.name}" added — we don't have any ads for this competitor yet. It'll populate automatically once we detect matching ads.`,
          "success",
          6000,
        );
      } else {
        showToast("Competitor added successfully.");
      }
      if (!added.already_existed) {
        trackProductEvent('competitor_added', {
          add_competitor: 'success',
          entry_point: 'projects',
          feature_name: 'competitor_monitoring',
          request_context: 'project',
        });
      }
      // Manual "Add Competitor" — was wrongly logged as 'Competitor-comparison'.
      trackProjectEvent('Competitor-added', { project_name: activeProject?.advertiser ?? 'NA', advertiser: name });

      setShowAddCompetitorModal(false);
      setManualCompName("");
      setManualCompUrl("");

      // Fetch live stats for this competitor in the background
      // Use the canonical name returned by the server (lowercased) — that's how
      // it's indexed in Elasticsearch/Mongo, so stats lookup will actually match.
      CompetitorAPI.getCompetitorCount(newCompetitor.name)
        .then((statsResp) => {
          const pData = statsResp?.body?.data || statsResp?.data;
          if (!pData) {
            // Empty response — stop the shimmer, show zeros.
            markCompetitorStatsLoaded(activeProject.id, newCompetitor.id);
            return;
          }
          setProjects((prev) =>
            prev.map((p) => {
              if (p.id !== activeProject.id) return p;
              const updatedCompetitors = p.competitors.map((c) => {
                if (c.id !== newCompetitor.id) return c;
                const platforms = [];
                const pc2 = pData.platformCompetitorCount || {};
                if (pc2.facebook > 0) platforms.push("Facebook");
                if (pc2.instagram > 0) platforms.push("Instagram");
                if (pc2.google > 0) platforms.push("Google");

                let popLabel = "Low";
                if (pData.averagePopularity > 66) popLabel = "High";
                else if (pData.averagePopularity > 33) popLabel = "Medium";

                const formattedPop = pData.averagePopularity
                  ? Number(pData.averagePopularity).toFixed(2)
                  : "0";

                const budgetFmt = pData.totalBudget
                  ? `$${pData.totalBudget.toLocaleString()}`
                  : "$0";

                return {
                  ...c,
                  totalAds: pData.competitorsCount || 0,
                  todayAds: pData.todayAdsCount || 0,
                  yesterdayAds: pData.yesterdayAdsCount || 0,
                  lastWeekAds: pData.lastWeekAdsCount || 0,
                  lastMonthAds: pData.lastMonthAdsCount || 0,
                  impressions: formatNumber(pData.averageImpression || 0),
                  popularity: `${popLabel} (${formattedPop}%)`,
                  budget: budgetFmt,
                  countries: pData.uniqueCountries || [],
                  countryCounts: pData.countryCounts || {},
                  platforms,
                  statsLoaded: true, // API answered — shimmer off
                };
              });
              return { ...p, competitors: updatedCompetitors };
            }),
          );
        })
        .catch((err) => {
          console.error("Could not fetch stats for new competitor", err);
          markCompetitorStatsLoaded(activeProject.id, newCompetitor.id);
        });
    } catch (err) {
      console.error("Failed to add manual competitor", err);
      // competitorFetch now attaches the backend's own validation/error
      // message to err.message when the server sent one (e.g. an invalid
      // website URL) — show that instead of a fixed generic string, so a
      // rejected request actually explains why instead of just "try again".
      showToast(err?.message || "Failed to add competitor. Please try again.", "error");
    } finally {
      setIsAddingCompetitor(false);
    }
  };

  const handleDeleteProject = async () => {
    if (!projectToDelete) return;
    try {
      const advertiserName = projectToDelete.advertiser || projectToDelete.name;
      await CompetitorAPI.deleteProject(competitorUserId, advertiserName);
      setProjects((prev) => prev.filter((p) => p.id !== projectToDelete.id));
      if (selectedProjectId === projectToDelete.id) {
        setViewState(0);
        setSelectedProjectId(null);
      }
      showToast(`Project "${advertiserName}" deleted successfully.`);
      trackProjectEvent('Delete-project', { deleted_Advertisers: [advertiserName ?? 'NA'] });
      // GA4: project (advertiser) deleted — fired only after the API delete succeeds.
      trackProductEvent('project_deleted', {
        delete_project: 'success',
        entry_point: 'projects',
        feature_name: 'project_management',
        request_context: 'project',
      });
    } catch (err) {
      console.error("Failed to delete project:", err);
      showToast("Failed to delete project. Please try again.", "error");
    } finally {
      setProjectToDelete(null);
    }
  };

  // Delete a competitor from MongoDB, then drop it from local state so it
  // disappears immediately and does not reappear on reload.
  const handleDeleteCompetitor = async () => {
    if (!competitorToDelete || isDeletingCompetitor) return;
    const { advertiser, competitor } = competitorToDelete;
    setIsDeletingCompetitor(true);
    try {
      const resp = await CompetitorAPI.deleteCompetitor({
        userId: competitorUserId,
        advertiser,
        competitorId: competitor.id,
        competitorName: competitor.name,
      });

      const ok =
        resp?.statusCode === 200 ||
        resp?.statusCode === "200" ||
        resp?.body?.status === "success";

      if (!ok) {
        showToast("Failed to remove competitor. Please try again.", "error");
        return;
      }

      const sameCompetitor = (c) =>
        (competitor.id != null && c.id === competitor.id) ||
        (c.name || "").toLowerCase() === (competitor.name || "").toLowerCase();

      setProjects((prev) =>
        prev.map((p) => {
          if (p.id !== selectedProjectId) return p;
          const remaining = (p.competitors || []).filter(
            (c) => !sameCompetitor(c),
          );
          const removedCount = (p.competitors || []).length - remaining.length;
          return {
            ...p,
            competitors: remaining,
            // Keep the My Projects list-card counts in sync without a reload.
            initialCompetitorCount: Math.max(
              0,
              (p.initialCompetitorCount || 0) - removedCount,
            ),
            initialMonitoredCount: competitor.isMonitored
              ? Math.max(0, (p.initialMonitoredCount || 0) - removedCount)
              : p.initialMonitoredCount || 0,
          };
        }),
      );
      showToast(`"${competitor.name}" removed from this project.`);
      trackProjectEvent("Delete-competitor", {
        project_name: advertiser ?? "NA",
        advertiser: competitor.name,
      });
      trackProductEvent('competitor_deleted', {
        delete_competitors: 'success',
        entry_point: 'projects',
        feature_name: 'competitor_management',
        request_context: 'project',
      });
      setCompetitorToDelete(null);
    } catch (err) {
      console.error("Failed to delete competitor:", err);
      showToast("Failed to remove competitor. Please try again.", "error");
    } finally {
      setIsDeletingCompetitor(false);
    }
  };

  const [competitorSearch, setCompetitorSearch] = useState(() =>
    readSessionStringItem(RESTORE_COMPETITOR_SEARCH_KEY),
  );
  const visibleCompetitors = activeProject ? activeProject.competitors : [];
  const filteredCompetitors = visibleCompetitors.filter((c) =>
    (c.name || "").toLowerCase().includes(competitorSearch.toLowerCase()),
  );
  const totalMonitored = visibleCompetitors.filter((c) => c.isMonitored).length;
  const totalAds = visibleCompetitors.reduce(
    (sum, c) => sum + (c.isMonitored ? c.totalAds : 0),
    0,
  );
  const paginatedCompetitors = filteredCompetitors;

  // Persist the current project's competitor search through a same-tab
  // refresh. The term is explicitly cleared when the user opens a different
  // project, so it never leaks across brands.
  useEffect(() => {
    writeSessionStringItem(RESTORE_COMPETITOR_SEARCH_KEY, competitorSearch);
  }, [competitorSearch]);

  return (
    // pwa: installed phone app — 16px screen gutters instead of 32px, and no
    // sideways scroll.
    <div className="flex-1 h-full overflow-y-auto bg-theme-bg p-8 text-theme-text custom-scrollbar pwa:px-4 pwa:py-5 pwa:overflow-x-hidden">
      {viewState === 0 && (
        <div className="max-w-6xl mx-auto space-y-6 animate-in fade-in duration-300 pwa:space-y-4">
          {/* pwa: title + description on top, the two buttons as one full-width
              row under them (side by side they ran off the right edge). */}
          <div className="flex items-center justify-between mb-8 pwa:flex-col pwa:items-stretch pwa:gap-4 pwa:mb-2">
            <div>
              <h1 className="text-3xl font-bold tracking-tight text-white mb-2 pwa:text-[26px] pwa:mb-1">
                My Projects
              </h1>
              <p className="text-theme-text-muted pwa:text-[14px] pwa:leading-snug">
                Manage your monitored advertisers and competitor intelligence.
              </p>
            </div>
            <div className="flex items-center gap-3 pwa:gap-2.5 pwa:[&>button]:flex-auto pwa:[&>button]:h-11 pwa:[&>button]:justify-center pwa:[&>button]:px-3 pwa:[&>button]:text-[14px] pwa:[&>button]:whitespace-nowrap">
              {capabilityAllowed("projects.members") ? (
                <MembersManager
                  userId={competitorUserId}
                  projects={projects}
                  memberLimit={projectMemberLimit}
                  onMemberLimitReached={onBrandLimitReached}
                />
              ) : (
                <button
                  disabled
                  title="Your current plan does not include project members"
                  className="px-4 py-2.5 rounded-xl font-bold flex items-center gap-2 border border-theme-border text-theme-text-muted opacity-60 cursor-not-allowed"
                >
                  <Users size={18} /> Members locked
                </button>
              )}
              <button
                onClick={startNewProject}
                title={
                  capabilityAllowed("projects.brand.create")
                    ? "Add New Advertiser"
                    : "Your current plan does not include brand creation"
                }
                className={`px-5 py-2.5 rounded-xl font-bold flex items-center gap-2 transition-all ${
                  capabilityAllowed("projects.brand.create")
                    ? "bg-[#335296] hover:bg-[#3762c1] text-white shadow-lg shadow-[#3759a3]/25"
                    : "bg-theme-border text-theme-text-muted cursor-not-allowed"
                }`}
              >
                <Plus size={18} />{" "}
                {capabilityAllowed("projects.brand.create")
                  ? "Add New Advertiser"
                  : "Advertiser creation locked"}
              </button>
            </div>
          </div>

          {isLoadingProjects ? (
            <div className="flex justify-center py-20">
              <Loader2 className="animate-spin text-[#3759a3] w-10 h-10" />
            </div>
          ) : hasProjects ? (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6 pwa:gap-3">
              {projects.map((proj) => {
                const monitoredCount = getProjectMonitoredCount(proj);
                return (
                  <div
                    key={proj.id}
                    onClick={() => openProject(proj.id, proj.advertiser)}
                    // pwa: compact full-width card; the press feedback replaces hover.
                    className="bg-theme-card border border-theme-border rounded-2xl p-6 cursor-pointer hover:border-[#3759a3]/40 hover:shadow-xl hover:shadow-[#3759a3]/5 transition-all group relative pwa:px-4 pwa:py-3.5 pwa:active:scale-[0.99]"
                  >
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        if (!capabilityAllowed("projects.manage")) {
                          showToast("Your current plan does not include project management.", "error");
                          return;
                        }
                        setProjectToDelete({
                          id: proj.id,
                          advertiser: proj.advertiser,
                        });
                      }}
                      // pwa: phones have no hover, so the delete icon is always shown (muted).
                      className={`absolute top-4 right-4 p-2 rounded-xl opacity-0 group-hover:opacity-100 transition-all border border-transparent pwa:opacity-60 pwa:top-1/2 pwa:-translate-y-1/2 pwa:right-2 ${
                        capabilityAllowed("projects.manage")
                          ? "text-theme-text-muted hover:text-red-400 hover:bg-red-500/10 hover:border-red-500/20"
                          : "text-theme-text-muted cursor-not-allowed"
                      }`}
                      title={
                        capabilityAllowed("projects.manage")
                          ? "Delete Advertiser"
                          : "Project management is locked on this plan"
                      }
                    >
                      <Trash2 size={16} />
                    </button>
                    <h3
                      title={proj.advertiser}
                      className="text-xl font-bold text-white mb-1 group-hover:text-[#6b99ff] transition-colors mt-2 break-words line-clamp-2 pr-8 pwa:mt-0 pwa:text-[17px] pwa:pr-10"
                    >
                      {capitalizeFirst(proj.advertiser)}
                    </h3>
                    <div className="flex items-center gap-1.5 text-sm text-theme-text-muted">
                      {proj.isGenerating ? (
                        <>
                          <Loader2
                            size={14}
                            className="text-[#6b99ff] animate-spin"
                          />{" "}
                          Generating competitors...
                        </>
                      ) : (
                        <>
                          <Activity
                            size={14}
                            className="text-theme-text-secondary opacity-70"
                          />{" "}
                          Monitoring {monitoredCount} /{" "}
                          {proj.initialCompetitorCount || 0}
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : null}
        </div>
      )}

      {viewState === 1 && (
        <div className="max-w-4xl mx-auto mt-12 animate-in fade-in duration-300">
          {hasProjects && (
            <button
              onClick={exitAddAdvertiserFlow}
              className="mb-8 text-theme-text-muted hover:text-white flex items-center gap-2 text-sm font-semibold transition-colors"
            >
              <X size={16} /> Cancel Setup
            </button>
          )}
          <div
            className={`text-center mb-10 ${hasProjects ? "mt-6" : "mt-12"}`}
          >
            {!hasProjects && (
              <div className="w-16 h-16 bg-[#3762c1]/10 rounded-2xl flex items-center justify-center mx-auto mb-5 border border-[#3759a3]/20">
                <Sparkles className="text-[#6b99ff]" size={28} />
              </div>
            )}
            <h1 className="text-3xl font-bold mb-3 tracking-tight">
              {hasProjects ? "Add New Advertiser" : "Competitor Intelligence"}
            </h1>
            <p className="text-theme-text-muted text-lg max-w-xl mx-auto">
              Enter an advertiser's website link to discover and analyze their
              top competitors.
            </p>
          </div>
          <div className="bg-theme-card border border-theme-border rounded-2xl p-6 shadow-2xl shadow-[#3759a3]/5">
            <label className="block text-sm font-semibold text-theme-text-secondary mb-2">
              Advertiser website, name or description
            </label>
            <form
              className="flex gap-3 pwa:flex-col"
              onSubmit={(event) => {
                event.preventDefault();
                handleNextPhase();
              }}
            >
              <div
                className="relative flex-1"
                ref={advertiserInputWrapperRef}
              >
                <Globe
                  className="absolute left-3.5 top-1/2 -translate-y-1/2 text-theme-text-muted"
                  size={18}
                />
                <input
                  ref={advertiserInputRef}
                  type="text"
                  value={websiteLink}
                  onChange={(e) => {
                    setWebsiteLink(e.target.value);
                    setShowAdvertiserSuggestions(true);
                  }}
                  onFocus={() => setShowAdvertiserSuggestions(true)}
                  placeholder="e.g. walmart.com, Walmart, or online retail store"
                  autoComplete="off"
                  className="w-full bg-theme-bg border border-theme-border rounded-xl py-3.5 pl-11 pr-4 text-theme-text focus:outline-none focus:border-[#3759a3] focus:ring-1 focus:ring-[#3759a3]/50 transition-all font-medium"
                />
                {showAdvertiserSuggestions &&
                  advertiserSuggestions.length > 0 && (
                    <div className="absolute z-10 top-full left-0 right-0 mt-2 bg-theme-card border border-theme-border rounded-xl shadow-2xl shadow-black/20 overflow-hidden">
                      <p className="px-4 pt-3 pb-1 text-xs font-semibold text-theme-text-muted uppercase tracking-wide">
                        Existing Advertisers
                      </p>
                      <div className="max-h-64 overflow-y-auto">
                        {advertiserSuggestions.map((p) => (
                          <button
                            key={p.id}
                            type="button"
                            onClick={() => {
                              setWebsiteLink(p.advertiser);
                              setShowAdvertiserSuggestions(false);
                            }}
                            className="w-full text-left px-4 py-2.5 flex items-center gap-2.5 hover:bg-theme-border/60 transition-colors"
                          >
                            <Globe
                              size={14}
                              className="text-theme-text-muted flex-shrink-0"
                            />
                            <span className="text-sm font-medium text-theme-text truncate">
                              {capitalizeFirst(p.advertiser)}
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
              </div>
              <button
                type="submit"
                disabled={!websiteLink}
                className={`px-6 py-3.5 rounded-xl font-bold flex items-center gap-2 pwa:justify-center transition-all shadow-lg ${websiteLink ? "bg-[#335296] hover:bg-[#3762c1] text-white shadow-[#3759a3]/25 cursor-pointer" : "bg-theme-border text-theme-text-muted cursor-not-allowed"}`}
              >
                Continue <ChevronRight size={18} />
              </button>
            </form>
          </div>
        </div>
      )}

      {viewState === 2 && (
        <div className="max-w-4xl mx-auto mt-8 animate-in slide-in-from-bottom-4 fade-in duration-300">
          <div className="flex items-center justify-between mb-8">
            <div>
              <h2 className="text-2xl font-bold">Configure Analysis</h2>
              <p className="text-theme-text-muted">
                Targeting competitors for{" "}
                <span className="text-white font-semibold">{websiteLink}</span>
              </p>
            </div>
            <button
              onClick={startNewProject}
              className="p-2 bg-theme-border hover:bg-theme-card rounded-lg text-theme-text-muted transition-colors"
            >
              <X size={20} />
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            <div className="md:col-span-2 space-y-6">
              <div className="bg-theme-card border border-theme-border rounded-xl p-6 shadow-sm">
                <h3 className="font-semibold mb-4 flex items-center gap-2">
                  <Target size={16} className="text-[#6b99ff]" /> Provide
                  Relevant Keywords For Better Results
                </h3>
                <div>
                  <form onSubmit={addCustomKeyword} className="flex gap-2">
                    <input
                      type="text"
                      value={customKeyword}
                      onChange={(e) => setCustomKeyword(e.target.value)}
                      placeholder="Enter keyword..."
                      className="flex-1 bg-theme-bg border border-theme-border rounded-lg py-2.5 px-4 text-sm text-theme-text focus:outline-none focus:border-[#3759a3] transition-all"
                    />
                    <button
                      type="submit"
                      disabled={!customKeyword.trim()}
                      className="bg-theme-border hover:bg-theme-border/80 text-white px-4 rounded-lg text-sm font-bold transition-all disabled:opacity-50"
                    >
                      Add
                    </button>
                  </form>
                  <h4 className="text-sm font-medium text-theme-text-secondary mt-3 flex items-center gap-1.5">
                    <Plus size={14} className="text-[#6b99ff]" /> Add Relevant
                    Keyword or Choose From Below
                  </h4>
                </div>
                <div className="flex flex-wrap gap-2 border-t border-theme-border pt-6 mt-6">
                  {keywordSuggestions.slice(0, 20).map((kw) => {
                    const isSelected = selectedKeywords.includes(kw);
                    return (
                      <button
                        key={kw}
                        onClick={() => toggleKeyword(kw)}
                        className={`px-4 py-2 rounded-lg text-sm font-medium transition-all ${isSelected ? "bg-[#3762c1]/20 text-[#7899e0] border border-[#3759a3]/40" : "bg-theme-bg text-theme-text-muted border border-theme-border hover:border-[#3759a3]/30"}`}
                      >
                        {isSelected && (
                          <Check size={14} className="inline mr-1.5" />
                        )}
                        {kw}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            <div className="space-y-6">
              <div className="bg-theme-card border border-theme-border rounded-xl p-6 shadow-sm">
                <h3 className="font-semibold mb-4 flex items-center gap-2">
                  <Users size={16} className="text-[#6b99ff]" /> Max Competitors
                </h3>
                <div className="flex items-center gap-4">
                  <input
                    type="range"
                    min="1"
                    max="100"
                    step="1"
                    value={maxCompetitors}
                    onChange={(e) => setMaxCompetitors(e.target.value)}
                    className="w-full h-2 bg-theme-bg rounded-lg appearance-none cursor-pointer accent-[#3759a3]"
                  />
                  <span className="text-xl font-bold w-12 text-center">
                    {maxCompetitors}
                  </span>
                </div>
                {parseInt(maxCompetitors, 10) >= 50 && (
                  <p className="flex items-start gap-1.5 text-xs text-theme-text-muted mt-3">
                    <Info size={13} className="flex-shrink-0 mt-0.5" />
                    Requesting {maxCompetitors} competitors may take longer to
                    generate — please wait after submitting.
                  </p>
                )}
              </div>

              {COUNTRY_TARGETING_ON && (
              <>
              <div className="bg-theme-card border border-theme-border rounded-xl shadow-sm overflow-hidden">
                <button
                  type="button"
                  onClick={() => setIsCountryAccordionOpen((prev) => !prev)}
                  className="w-full flex items-center justify-between p-6"
                >
                  <h3 className="font-semibold flex items-center gap-2">
                    <Globe size={16} className="text-[#6b99ff]" /> Target
                    Countries
                    {selectedCountries.length > 0 && (
                      <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-[#3762c1]/20 text-[#7899e0] border border-[#3759a3]/40">
                        {selectedCountries.length}
                      </span>
                    )}
                  </h3>
                  <ChevronDown
                    size={18}
                    className={`text-theme-text-muted transition-transform ${isCountryAccordionOpen ? "rotate-180" : ""}`}
                  />
                </button>
                {isCountryAccordionOpen && (
                  <div className="px-6 pb-6">
                    <div className="relative mb-3">
                      <Search
                        size={14}
                        className="absolute left-3 top-1/2 -translate-y-1/2 text-theme-text-muted"
                      />
                      <input
                        type="text"
                        value={countrySearch}
                        onChange={(e) => setCountrySearch(e.target.value)}
                        placeholder="Search countries..."
                        className="w-full bg-theme-bg border border-theme-border rounded-lg py-2 pl-8 pr-3 text-sm text-theme-text focus:outline-none focus:border-[#3759a3] transition-all"
                      />
                    </div>
                    <div className="max-h-56 overflow-y-auto space-y-1 pr-1">
                      {filteredCountries.length === 0 ? (
                        <p className="text-sm text-theme-text-muted text-center py-4">
                          No countries match "{countrySearch}"
                        </p>
                      ) : (
                        filteredCountries.map((c) => {
                          const isSelected = selectedCountries.includes(
                            c.code,
                          );
                          return (
                            <button
                              key={c.code}
                              type="button"
                              onClick={() => toggleCountry(c.code)}
                              className={`w-full text-left px-3 py-2 rounded-lg text-sm font-medium flex items-center gap-2.5 transition-all ${isSelected ? "bg-[#3762c1]/20 text-[#7899e0] border border-[#3759a3]/40" : "hover:bg-theme-bg text-theme-text border border-transparent"}`}
                            >
                              <span
                                className={`w-4 h-4 rounded-sm border flex items-center justify-center flex-shrink-0 ${isSelected ? "bg-[#3762c1] border-[#3762c1]" : "border-theme-border"}`}
                              >
                                {isSelected && (
                                  <Check size={12} className="text-white" />
                                )}
                              </span>
                              {c.name}
                            </button>
                          );
                        })
                      )}
                    </div>
                  </div>
                )}
              </div>
              <p className="flex items-start gap-1.5 text-xs text-theme-text-muted px-1">
                <Info size={13} className="flex-shrink-0 mt-0.5" />
                Restricting to a specific country limits results to
                competitors found in that country. If this pool is smaller
                than your requested number, leave the country field empty to
                get a complete competitor list from all regions.
              </p>
              </>
              )}

              <button
                onClick={handleSubmitData}
                disabled={
                  selectedKeywords.length === 0 ||
                  !capabilityAllowed("projects.competitors.discovery")
                }
                title={
                  capabilityAllowed("projects.competitors.discovery")
                    ? "Generate Competitors"
                    : "Competitor discovery is locked on this plan"
                }
                className={`w-full py-4 rounded-xl font-bold flex items-center justify-center gap-2 transition-all shadow-lg ${
                  selectedKeywords.length > 0 &&
                  capabilityAllowed("projects.competitors.discovery")
                    ? "bg-[#335296] hover:bg-[#3762c1] text-white shadow-[#3759a3]/25"
                    : "bg-theme-border text-theme-text-muted cursor-not-allowed"
                }`}
              >
                {capabilityAllowed("projects.competitors.discovery")
                  ? "Generate Competitors"
                  : "Competitor discovery locked"}{" "}
                <Sparkles size={18} />
              </button>
            </div>
          </div>
        </div>
      )}

      {viewState === 3 && (
        <div className="h-full flex flex-col items-center justify-center animate-in fade-in duration-500">
          <Loader2 size={48} className="text-[#3759a3] animate-spin mb-6" />
          <h2 className="text-2xl font-bold mb-2">Analyzing {websiteLink}</h2>
          <p className="text-theme-text-muted">
            {isGeneratingKeywords
              ? "Fetching best keywords..."
              : "Generating competitors in the background..."}
          </p>
        </div>
      )}

      {/* Restore window: viewState 4 or 5 was restored (e.g. browser Back from a
          Dashboard drill-down, or a refresh) but the projects list is still
          loading, so activeProject isn't resolved yet — show a spinner instead
          of a blank / premature bounce to the projects list. */}
      {(viewState === 4 || viewState === 5) && !activeProject && isLoadingProjects && (
        <div className="flex justify-center py-20">
          <Loader2 className="animate-spin text-[#3759a3] w-10 h-10" />
        </div>
      )}

      {viewState === 4 && activeProject && (
        <div className="animate-in fade-in duration-500 w-full">
          <button
            onClick={goBackToAllProjects}
            className="text-theme-text-muted hover:text-white flex items-center gap-1.5 text-sm font-semibold transition-colors mb-6"
          >
            <ChevronLeft size={18} /> All Projects
          </button>
          <div className="max-w-[1600px] mx-auto space-y-6 pb-20">
            <div className="flex items-end justify-between border-b border-theme-border pb-6">
              <div className="flex items-center gap-3">
                <div className="p-2 bg-theme-card border border-theme-border rounded-lg">
                  <Globe size={24} className="text-[#6b99ff]" />
                </div>
                <h1 className="text-3xl font-bold text-white tracking-tight">
                  {capitalizeFirst(activeProject.advertiser)}
                </h1>
                <button
                  onClick={openRenameBrandModal}
                  disabled={
                    activeProject?.generation_status === "running" ||
                    !capabilityAllowed("projects.manage")
                  }
                  title={
                    activeProject?.generation_status === "running"
                      ? "Rename is disabled while analysis is running"
                      : capabilityAllowed("projects.manage")
                        ? `Rename brand "${activeProject.advertiser}"`
                        : "Project management is locked on this plan"
                  }
                  className={`p-2 rounded-lg text-theme-text-muted border border-theme-border transition-all ${
                    activeProject?.generation_status === "running"
                      ? "cursor-not-allowed opacity-50"
                      : capabilityAllowed("projects.manage")
                        ? "hover:text-[#6b99ff] hover:bg-[#3762c1]/10 hover:border-[#3759a3]/40"
                        : "cursor-not-allowed opacity-50"
                  }`}
                >
                  <Edit2 size={16} />
                </button>
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={startNewProject}
                  className="px-4 py-2 bg-theme-card hover:bg-theme-border border border-theme-border rounded-lg text-sm font-semibold transition-colors flex items-center gap-2 shadow-sm text-white"
                >
                  <Plus size={16} /> Add Another
                </button>
              </div>
            </div>

            <div className="grid grid-cols-4 gap-4">
              <div className="bg-theme-card border border-theme-border rounded-xl p-5 flex items-center justify-between shadow-sm">
                <div>
                  <p className="text-xs text-theme-text-muted font-medium mb-1">
                    Active Monitors
                  </p>
                  <p className="text-2xl font-bold text-white">
                    {totalMonitored}
                  </p>
                </div>
                <div className="w-10 h-10 rounded-lg bg-blue-500/10 flex items-center justify-center border border-blue-500/20">
                  <Monitor size={20} className="text-blue-400" />
                </div>
              </div>

              <div className="bg-emerald-500/5 border border-emerald-500/20 rounded-xl p-5 flex items-center justify-between shadow-sm">
                <div>
                  <p className="text-xs text-emerald-400/80 font-medium mb-1">
                    Total Ads Tracked
                  </p>
                  <p className="text-2xl font-bold text-emerald-400">
                    {visibleCompetitors
                      .reduce((sum, c) => sum + c.totalAds, 0)
                      .toLocaleString()}
                  </p>
                </div>
                <div className="w-10 h-10 rounded-lg bg-emerald-500/10 flex items-center justify-center border border-emerald-500/20">
                  <Megaphone size={20} className="text-emerald-400" />
                </div>
              </div>

              <div className="bg-purple-500/5 border border-purple-500/20 rounded-xl p-5 flex items-center justify-between shadow-sm">
                <div>
                  <p className="text-xs text-purple-400/80 font-medium mb-1">
                    Total Budget
                  </p>
                  <p className="text-2xl font-bold text-purple-400">
                    {calculateTotalBudget(visibleCompetitors)}
                  </p>
                </div>
                <div className="w-10 h-10 rounded-lg bg-purple-500/10 flex items-center justify-center border border-purple-500/20">
                  <CircleDollarSign size={20} className="text-purple-400" />
                </div>
              </div>

              <div className="bg-orange-500/5 border border-orange-500/20 rounded-xl p-5 flex items-center justify-between shadow-sm">
                <div>
                  <p className="text-xs text-orange-400/80 font-medium mb-1">
                    Competitors
                  </p>
                  <p className="text-2xl font-bold text-orange-400">
                    {visibleCompetitors.length}
                  </p>
                </div>
                <div className="w-10 h-10 rounded-lg bg-orange-500/10 flex items-center justify-center border border-orange-500/20">
                  <Users size={20} className="text-orange-400" />
                </div>
              </div>
            </div>

            <div className="bg-theme-card border border-theme-border rounded-xl overflow-hidden shadow-xl flex flex-col">
              <div className="px-6 py-4 border-b border-theme-border bg-theme-bg/50 flex justify-between items-center gap-3">
                <div>
                  <h2 className="text-lg font-bold flex items-center gap-2">
                    <TrendingUp className="text-[#6b99ff] w-5 h-5" /> Competitor
                    Analytics
                  </h2>
                </div>
                <div className="flex items-center gap-2 ml-auto">
                  <div className="relative">
                    <Search
                      size={13}
                      className="absolute left-2.5 top-1/2 -translate-y-1/2 text-theme-text-muted"
                    />
                    <input
                      type="text"
                      placeholder="Search competitors..."
                      value={competitorSearch}
                      onChange={(e) => {
                        setCompetitorSearch(e.target.value);
                      }}
                      className="pl-8 pr-3 py-2.5 rounded-lg text-[11px] bg-theme-bg border border-theme-border text-theme-text placeholder:text-theme-text-muted focus:outline-none focus:border-[#3759a3]/50 w-64"
                    />
                  </div>
                </div>
                <button
                  onClick={openAddCompetitorModal}
                  title={
                    capabilityAllowed("projects.manage")
                      ? `Manually add a competitor to "${activeProject?.advertiser}"`
                      : "Project management is locked on this plan"
                  }
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11px] font-semibold transition-all shadow-sm whitespace-nowrap ${
                    capabilityAllowed("projects.manage")
                      ? "bg-[#335296] hover:bg-[#3762c1] text-white"
                      : "bg-theme-border text-theme-text-muted cursor-not-allowed"
                  }`}
                >
                  <Plus size={13} />{" "}
                  {capabilityAllowed("projects.manage")
                    ? "Add Competitor"
                    : "Add locked"}
                </button>
                <button
                  onClick={() => {
                    // Export the same rows that are currently visible after the
                    // competitor search filter is applied.
                    const comps = filteredCompetitors;
                    if (!comps.length) return;
                    const getSelectedCountriesForComp = (comp) => {
                      const match = comp?.specificToMatch;
                      if (!match) return [];

                      const rawCountry = Array.isArray(match)
                        ? match
                        : match.country ??
                          match.countries ??
                          match.location ??
                          Object.entries(match).find(([key]) =>
                            /country/i.test(key),
                          )?.[1];

                      const normalizedCountryList = Array.isArray(rawCountry)
                        ? rawCountry
                        : rawCountry
                          ? [rawCountry]
                          : [];

                      return getDisplayCountries(normalizedCountryList).filter(
                        (country) => !getCountryInfo(country).isGlobal,
                      );
                    };
                    // Show the extra report column only when at least one row
                    // actually carries a real country-specific match.
                    const includeSelectedCountryColumn = comps.some(
                      (comp) => getSelectedCountriesForComp(comp).length > 0,
                    );
                    const headers = [
                      "Competitor",
                      "Monitoring Status",
                      "Avg Impression",
                      "Popularity %",
                      "Total Ads",
                      "Recent Activity (Today)",
                      "Platforms",
                      "Top Countries",
                      "Estimated Total Ad Budget ($)",
                    ];
                    const csvHeaders = includeSelectedCountryColumn
                      ? [headers[0], "Selected Country", ...headers.slice(1)]
                      : headers;
                    const rows = comps.map((c) => {
                      const selectedCountryLabel = getSelectedCountriesForComp(c)
                        .map((country) => getCountryInfo(country).n)
                        .join(" | ");
                      const topCountries = getDisplayCountries(c.countries)
                        .map((country) => getCountryInfo(country).n)
                        .join(" | ");
                      const baseRow = [
                        c.name || "",
                        c.isMonitored ? "Enabled" : "Disabled",
                        c.impressions || "0",
                        c.popularity || "0%",
                        c.totalAds || "0",
                        c.todayAds ?? "0",
                        (c.platforms || []).join(" | "),
                        topCountries,
                        c.budget || "$0",
                      ];
                      return includeSelectedCountryColumn
                        ? [c.name || "", selectedCountryLabel, ...baseRow.slice(1)]
                        : baseRow;
                    });
                    const csv = [csvHeaders, ...rows]
                      .map((r) =>
                        r
                          .map((v) => `"${String(v).replace(/"/g, '""')}"`)
                          .join(","),
                      )
                      .join("\n");
                    const blob = new Blob([csv], { type: "text/csv" });
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement("a");
                    a.href = url;
                    a.download = `${activeProject?.advertiser || "competitors"}_analytics.csv`;
                    a.click();
                    URL.revokeObjectURL(url);
                    trackProductEvent('competitors_exported', {
                      export_competitors: 'success',
                      entry_point: 'projects',
                      feature_name: 'competitor_export',
                      request_context: 'export',
                    });
                    trackProjectEvent("export_competitors", {
                      brand: activeProject?.advertiser || "Unknown",
                      exported_Competitors: comps.map((c) => c.name),
                    });
                  }}
                  title="Download Competitor Data as CSV"
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11px] font-semibold border border-theme-border text-theme-text-muted hover:text-white hover:border-white/20 transition-all"
                >
                  <Download size={13} /> Export Competitor Data
                </button>
              </div>

              {/* AI Processing Banner — shown while competitors are still generating (matches Laravel) */}
              {activeProject?.isGenerating &&
                activeProject?.competitors?.length > 0 && (
                  <div className="px-6 py-3 bg-[#3762c1]/10 border-b border-[#3759a3]/20 flex items-center gap-3">
                    <Loader2 className="w-4 h-4 text-[#6b99ff] animate-spin flex-shrink-0" />
                    <p className="text-sm text-[#7899e0]">
                      {progressStatus ||
                        "AI is generating competitor data in the background. Results will appear automatically."}
                    </p>
                  </div>
                )}

              {isProjectLoading ? (
                /* Skeleton table — same 10 columns as the real one, so the
                   layout doesn't jump when data lands. */
                <div className="overflow-x-auto min-h-[400px]">
                  <table className="w-full text-left border-collapse min-w-[1050px]">
                    <thead>
                      <tr className="border-b border-theme-border text-[13px] tracking-wide text-theme-text-muted bg-theme-bg/20">
                        <th className="px-6 py-4 font-semibold">Competitors</th>
                        <th className="px-4 py-4 font-semibold text-center">
                          Monitoring Status
                        </th>
                        <th className="px-5 py-4 font-semibold">Avg Impression</th>
                        <th className="px-5 py-4 font-semibold">Popularity %</th>
                        <th className="px-5 py-4 font-semibold">Total Ads</th>
                        <th className="px-3 py-4 font-semibold">
                          Recent Activity
                        </th>
                        <th className="px-5 py-4 font-semibold">Platforms</th>
                        <th className="px-5 py-4 font-semibold">Top Country</th>
                        <th className="px-5 py-4 font-semibold">Estimated Total Ad Budget($)</th>
                        <th className="px-5 py-4 font-semibold text-center">
                          Comparison
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {Array.from({ length: 6 }).map((_, i) => (
                        <CompetitorRowSkeleton key={i} />
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse min-w-[1050px]">
                    <thead className="sticky top-0 z-10 bg-theme-bg">
                      <tr className="border-b border-theme-border text-[13px] tracking-wide text-theme-text-muted bg-theme-bg/20">
                        <th className="px-6 py-4 font-semibold">Competitors</th>
                        <th className="px-4 py-4 font-semibold text-center">
                          Monitoring Status
                        </th>
                        <th className="px-5 py-4 font-semibold">Avg Impression</th>
                        <th className="px-5 py-4 font-semibold">Popularity %</th>
                        <th className="px-5 py-4 font-semibold">Total Ads</th>
                        <th className="px-3 py-4 font-semibold">
                          Recent Activity
                        </th>
                        <th className="px-5 py-4 font-semibold">
                          Platforms
                        </th>
                        <th className="px-5 py-4 font-semibold">Top Country</th>
                        <th className="px-5 py-4 font-semibold">Estimated Total Ad Budget($)</th>
                        <th className="px-5 py-4 font-semibold text-center">
                          Comparison
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {paginatedCompetitors.map((comp) => (
                        <tr
                          key={comp.id}
                          className="border-b border-theme-border hover:bg-theme-bg/30 transition-colors"
                        >
                          <td className="px-6 py-4">
                            <div className="flex items-center gap-3">
                              <div
                                className={`w-8 h-8 rounded border flex items-center justify-center overflow-hidden font-bold text-xs transition-all ${getAvatarColor(comp.name)} shadow-[0_0_10px_rgba(99,102,241,0.2)]`}
                              >
                                {getInitials(comp.name)}
                              </div>
                              <div className="flex items-center gap-2 group/copy relative">
                                <span className="font-bold capitalize text-white">
                                  {comp.name}
                                </span>
                                {comp.specificToMatch &&
                                  Object.entries(comp.specificToMatch).map(
                                    ([attr, value]) => (
                                      <span
                                        key={attr}
                                        title={`Matched on ${attr}: ${value}`}
                                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#3762c1]/20 text-[#7899e0] border border-[#3759a3]/40 capitalize"
                                      >
                                        <Globe size={9} />
                                        {value}
                                      </span>
                                    ),
                                  )}
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    navigator.clipboard.writeText(comp.name);
                                    setCopiedId(comp.id);
                                    setTimeout(() => setCopiedId(null), 2000);
                                    showToast("Copied to clipboard!");
                                  }}
                                  className="dropdown-trigger opacity-0 group-hover/copy:opacity-100 transition-opacity p-1 hover:bg-white/10 rounded text-theme-text-muted hover:text-[#6b99ff]"
                                >
                                  {copiedId === comp.id ? (
                                    <Check size={14} className="text-green-400" />
                                  ) : (
                                    <Copy size={14} />
                                  )}
                                </button>

                                {/* Tooltip */}
                                {copiedId === comp.id && (
                                  <div className="absolute left-full top-1/2 -translate-y-1/2 ml-2 px-2.5 py-1.5 bg-[#1a1a1a] text-white text-[10px] font-bold rounded-lg shadow-xl animate-in fade-in zoom-in-95 duration-200 pointer-events-none z-50 whitespace-nowrap border border-white/10">
                                    Advertiser Copied!
                                    <div className="absolute right-full top-1/2 -translate-y-1/2 -mr-1 w-2 h-2 bg-[#1a1a1a] rotate-45 border-l border-b border-white/10" />
                                  </div>
                                )}
                              </div>
                            </div>
                          </td>

                          <td className="px-4 py-4 text-center">
                            <button
                              onClick={() =>
                                toggleMonitoringStatus(activeProject, comp)
                              }
                              disabled={!capabilityAllowed("projects.competitors.monitoring")}
                              className={`p-1.5 rounded-lg transition-colors ${
                                !capabilityAllowed("projects.competitors.monitoring")
                                  ? "text-gray-500 bg-gray-500/10 cursor-not-allowed"
                                  : comp.isMonitored
                                    ? "text-[#6b99ff] bg-[#3762c1]/10"
                                    : "text-gray-400 bg-gray-500/10 hover:bg-theme-border"
                              }`}
                              title={
                                capabilityAllowed("projects.competitors.monitoring")
                                  ? comp.isMonitored
                                    ? "Enabled"
                                    : "Disabled"
                                  : "Competitor monitoring is locked on this plan"
                              }
                            >
                              {comp.isMonitored ? (
                                <Eye size={16} />
                              ) : (
                                <EyeOff size={16} />
                              )}
                            </button>
                          </td>

                          <td className="px-5 py-4">
                            {comp.statsLoaded === false ? (
                              <CellShimmer className="h-3.5 w-14" />
                            ) : (
                              <div className="flex items-center gap-1.5 font-bold text-white">
                                <Activity size={14} className="text-[#6b99ff]" />
                                {comp.impressions}
                              </div>
                            )}
                          </td>
                          <td className="px-5 py-4">
                            {comp.statsLoaded === false ? (
                              <CellShimmer className="h-6 w-24" />
                            ) : (
                              <span className="whitespace-nowrap inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-bold bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
                                {comp.popularity.split(" ")[0]}{" "}
                                <span className="opacity-70">
                                  {comp.popularity.split(" ")[1]}
                                </span>
                              </span>
                            )}
                          </td>
                          <td className="px-5 py-4 font-semibold text-white">
                            {comp.statsLoaded === false ? (
                              <CellShimmer className="h-3.5 w-12" />
                            ) : (
                              comp.totalAds.toLocaleString()
                            )}
                          </td>

                          <td className="px-3 py-4 text-sm font-semibold">
                            {comp.statsLoaded === false ? (
                              <CellShimmer className="h-3.5 w-20" />
                            ) : (
                            <div className="relative">
                              <button
                                className="dropdown-trigger flex items-center gap-1.5 hover:text-[#7899e0] transition-colors py-1 text-[#6b99ff] whitespace-nowrap"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (openDropdownId === comp.id) {
                                    setOpenDropdownId(null);
                                  } else {
                                    const rect = e.currentTarget.getBoundingClientRect();
                                    const dropdownHeight = 168;
                                    const spaceBelow = window.innerHeight - rect.bottom;
                                    const top = spaceBelow >= dropdownHeight + 8
                                      ? rect.bottom + 4
                                      : Math.max(8, rect.top - dropdownHeight - 4);
                                    setDropdownPos({ top, left: rect.left });
                                    setOpenDropdownId(comp.id);
                                    setOpenGeoId(null);
                                  }
                                }}
                              >
                                Today: {comp.todayAds}{" "}
                                <ChevronDown
                                  className={`transition-transform duration-200 ${openDropdownId === comp.id ? "rotate-180" : ""}`}
                                  size={14}
                                />
                              </button>
                              {openDropdownId === comp.id && ReactDOM.createPortal(
                                <div
                                  style={{ zIndex: 9999, top: dropdownPos.top, left: dropdownPos.left }}
                                  className="dropdown-portal fixed w-44 bg-theme-bg border border-theme-border rounded-xl shadow-2xl overflow-hidden text-xs font-semibold animate-in fade-in zoom-in-95 duration-200"
                                >
                                  {[
                                    { label: "Today:",      period: "today",     value: comp.todayAds,     border: true },
                                    { label: "Yesterday:",  period: "yesterday", value: comp.yesterdayAds, border: true },
                                    { label: "Last Week:",  period: "last_7",    value: comp.lastWeekAds,  border: true },
                                    { label: "Last Month:", period: "last_30",   value: comp.lastMonthAds, border: false },
                                  ].map((row) => (
                                    <button
                                      key={row.period}
                                      type="button"
                                      title={`View ${comp.name} ads for ${row.label.replace(":", "")}`}
                                      className={`w-full px-4 py-2.5 flex justify-between items-center text-left hover:bg-white/5 transition-colors ${row.border ? "border-b border-theme-border" : ""}`}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setOpenDropdownId(null);
                                        markReturnToAnalytics(); onRecentActivityClick?.(comp.name, row.period, comp.platforms);
                                      }}
                                    >
                                      <span className="text-theme-text-muted">{row.label}</span>{" "}
                                      <span className="text-[#6b99ff] text-sm">{row.value}</span>
                                    </button>
                                  ))}
                                </div>,
                                document.body
                              )}
                            </div>
                            )}
                          </td>

                          <td className="px-5 py-4 text-xs font-semibold">
                            {comp.statsLoaded === false ? (
                              <div className="flex gap-1.5">
                                <CellShimmer className="w-5 h-5 rounded-full" />
                                <CellShimmer className="w-5 h-5 rounded-full" />
                                <CellShimmer className="w-5 h-5 rounded-full" />
                              </div>
                            ) : (
                            <div className="flex flex-wrap gap-1.5">
                              {comp.platforms.map((p) =>
                                PLATFORM_ICONS[p] ? (
                                  <img
                                    key={p}
                                    src={PLATFORM_ICONS[p]}
                                    alt={p}
                                    title={`Search ${comp.name} ads on ${p}`}
                                    className="w-5 h-5 object-contain rounded cursor-pointer hover:scale-110 hover:ring-2 hover:ring-white/40 transition-transform rounded-full"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setProjectContext?.({
                                        project_name:        activeProject?.advertiser || activeProject?.name,
                                        competitor_name:     comp.name,
                                        competitor_platform: p,
                                      });
                                      // Start from a clean filter slate so a stale
                                      // Ads Library filter from the previous page
                                      // cannot suppress the exact platform the
                                      // user clicked in the competitor table.
                                      onSearch?.(comp.name, "advertiser", p.toLowerCase(), {
                                        resetFilters: true,
                                      });
                                      markReturnToAnalytics();
                                      onNavigateToAds?.();
                                    }}
                                  />
                                ) : (
                                  <span
                                    key={p}
                                    className="px-2 py-0.5 rounded-md bg-white/5 border border-white/10 text-theme-text-secondary cursor-pointer hover:bg-white/10 transition-colors"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setProjectContext?.({
                                        project_name:        activeProject?.advertiser || activeProject?.name,
                                        competitor_name:     comp.name,
                                        competitor_platform: p,
                                      });
                                      // Start from a clean filter slate so a stale
                                      // Ads Library filter from the previous page
                                      // cannot suppress the exact platform the
                                      // user clicked in the competitor table.
                                      onSearch?.(`"${comp.name}"`, "advertiser", p.toLowerCase(), {
                                        resetFilters: true,
                                      });
                                      markReturnToAnalytics();
                                      onNavigateToAds?.();
                                    }}
                                  >
                                    {p}
                                  </span>
                                ),
                              )}
                            </div>
                            )}
                          </td>

                          <td className="px-5 py-4 text-xs font-semibold">
                            {comp.statsLoaded === false ? (
                              <CellShimmer className="h-5 w-16" />
                            ) : (() => {
                              const displayCountries = getDisplayCountries(comp.countries);
                              const allCountryClickCountries = getAllCountryClickCountries(comp.countries, comp.countryCounts);
                              return (
                            <div className="flex items-center gap-1.5 whitespace-nowrap relative">
                              <div
                                className="dropdown-trigger flex -space-x-1.5 cursor-pointer"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setOpenGeoId(prev => prev === comp.id ? null : comp.id);
                                  setOpenDropdownId(null);
                                }}
                              >
                                {displayCountries.slice(0, 3).map((c, idx) => {
                                  const info = getCountryInfo(c);
                                  return (
                                    <div
                                      key={c}
                                      className="w-5 h-5 rounded-full border border-theme-border overflow-hidden bg-theme-bg shadow-sm hover:scale-110 hover:ring-2 hover:ring-[#6b99ff]/50 transition-transform flex items-center justify-center"
                                      style={{ zIndex: 10 - idx }}
                                      title={`View ${comp.name} ads in ${info.n}`}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setOpenGeoId(null);
                                        markReturnToAnalytics(); onCountryClick?.(comp.name, c, comp.platforms);
                                      }}
                                    >
                                      {info.isGlobal ? (
                                        <Globe size={12} className="text-[#6b99ff]" />
                                      ) : (
                                        <img
                                          src={`https://flagcdn.com/w20/${info.f}.png`}
                                          alt={info.n}
                                          className="w-full h-full object-cover"
                                        />
                                      )}
                                    </div>
                                  );
                                })}
                              </div>
                              {displayCountries.length > 0 && <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (openGeoId === comp.id) {
                                    setOpenGeoId(null);
                                  } else {
                                    const rect = e.currentTarget.getBoundingClientRect();
                                    const dropdownHeight = Math.min(displayCountries.length * 44, 192) + 4;
                                    const spaceBelow = window.innerHeight - rect.top;
                                    const top = spaceBelow >= dropdownHeight + 8
                                      ? rect.top
                                      : Math.max(8, window.innerHeight - dropdownHeight - 8);
                                    setDropdownPos({ top, left: rect.right + 4 });
                                    setOpenGeoId(comp.id);
                                    setOpenDropdownId(null);
                                  }
                                }}
                                className="dropdown-trigger text-theme-text-muted hover:text-white transition-colors ml-0.5 relative"
                              >
                                <ChevronDown
                                  className={`transition-transform duration-200 ${openGeoId === comp.id ? "rotate-180" : ""}`}
                                  size={14}
                                />
                                {openGeoId === comp.id && ReactDOM.createPortal(
                                  <div
                                    style={{ zIndex: 9999, top: dropdownPos.top, left: dropdownPos.left }}
                                    className="dropdown-portal fixed w-48 bg-theme-bg border border-theme-border rounded-xl shadow-xl overflow-hidden font-semibold animate-in fade-in zoom-in-95 duration-200 text-left"
                                  >
                                    <div className="max-h-48 overflow-y-auto custom-scrollbar">
                                      {/* All countries → ads library with every
                                          country of this competitor as filter.
                                          Only makes sense to aggregate when there's
                                          more than one distinct entry — with just
                                          one (including the sole entry being "all"/
                                          Global reach), it's identical to that one
                                          entry below and just adds a redundant row. */}
                                      {allCountryClickCountries.length > 1 && (
                                        <button
                                          type="button"
                                          title={`View ${comp.name} ads in all ${allCountryClickCountries.length} countries`}
                                          className="w-full px-4 py-2.5 border-b border-theme-border flex items-center gap-3 hover:bg-white/5 transition-colors text-left"
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            setOpenGeoId(null);
                                            markReturnToAnalytics(); onCountryClick?.(comp.name, allCountryClickCountries, comp.platforms);
                                          }}
                                        >
                                          <Globe size={16} className="text-[#6b99ff] flex-shrink-0" />
                                          <span className="text-[#6b99ff] text-sm font-bold">
                                            All Countries ({allCountryClickCountries.length})
                                          </span>
                                        </button>
                                      )}
                                      {displayCountries.map((c) => {
                                        const info = getCountryInfo(c);
                                        return (
                                          <button
                                            type="button"
                                            key={c}
                                            title={`View ${comp.name} ads in ${info.n}`}
                                            className="w-full px-4 py-2.5 border-b border-theme-border flex items-center gap-3 hover:bg-white/5 transition-colors text-left"
                                            onClick={(e) => {
                                              e.stopPropagation();
                                              setOpenGeoId(null);
                                              markReturnToAnalytics(); onCountryClick?.(comp.name, c, comp.platforms);
                                            }}
                                          >
                                            <div className="w-5 flex items-center justify-center rounded-[2px] overflow-hidden shadow-sm">
                                              {info.isGlobal ? (
                                                <Globe size={14} className="text-[#6b99ff]" />
                                              ) : (
                                                <img
                                                  src={`https://flagcdn.com/w20/${info.f}.png`}
                                                  alt={info.n}
                                                  className="w-full h-auto object-cover"
                                                />
                                              )}
                                            </div>
                                            <span className="text-white text-sm">{info.n}</span>
                                          </button>
                                        );
                                      })}
                                    </div>
                                  </div>,
                                  document.body
                              )}
                              </button>}
                            </div>
                              );
                            })()}
                          </td>

                          <td className="px-5 py-4 font-semibold text-white">
                            {comp.statsLoaded === false ? (
                              <CellShimmer className="h-3.5 w-16" />
                            ) : (
                              comp.budget
                            )}
                          </td>

                          <td className="px-5 py-4">
                            {(() => {
                              const noAdsToCompare =
                                comp.totalAds === 0 &&
                                (activeProject?.summary?.total_ads_tracked ||
                                  0) === 0;
                              const analyticsLocked =
                                !capabilityAllowed("projects.analytics");
                              const compareDisabled =
                                noAdsToCompare || analyticsLocked;
                              return (
                                <div className="flex items-center justify-center gap-2">
                                  <button
                                    disabled={compareDisabled}
                                    onClick={() => {
                                      if (!compareDisabled) {
                                        writeProjectHistoryState(
                                          {
                                            viewState: 5,
                                            selectedProjectId: activeProject.id,
                                            compareCompetitorName: comp.name,
                                          },
                                          { immediate: true },
                                        );
                                        setCompareCompetitor(comp);
                                        setViewState(5);
                                        trackProductEvent('competitors_compared', {
                                          compare_competetiors: 'success',
                                          entry_point: 'projects',
                                          feature_name: 'competitor_comparison',
                                          request_context: 'project',
                                        });
                                      }
                                    }}
                                    title={
                                      analyticsLocked
                                        ? "Competitor analytics is locked on this plan"
                                        : noAdsToCompare
                                        ? "No competitor or advertiser ads available to compare"
                                        : ""
                                    }
                                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors whitespace-nowrap border ${compareDisabled ? "bg-[#3762c1]/5 border-[#3759a3]/10 text-[#6b99ff]/50 cursor-not-allowed" : "bg-[#3762c1]/10 hover:bg-[#3762c1]/20 border-[#3759a3]/20 text-[#6b99ff]"}`}
                                  >
                                    {analyticsLocked ? "Analytics locked" : "Compare"}
                                  </button>
                                  <button
                                    onClick={() => {
                                      if (!capabilityAllowed("projects.manage")) {
                                        showToast("Your current plan does not include project management.", "error");
                                        return;
                                      }
                                      setCompetitorToDelete({
                                        advertiser: activeProject.advertiser,
                                        competitor: comp,
                                      });
                                    }}
                                    title={
                                      capabilityAllowed("projects.manage")
                                        ? "Delete competitor"
                                        : "Project management is locked on this plan"
                                    }
                                    className={`p-1.5 rounded-lg border border-theme-border transition-all ${
                                      capabilityAllowed("projects.manage")
                                        ? "text-theme-text-muted hover:text-red-400 hover:bg-red-500/10 hover:border-red-500/20"
                                        : "text-theme-text-muted cursor-not-allowed opacity-50"
                                    }`}
                                  >
                                    <Trash2 size={14} />
                                  </button>
                                </div>
                              );
                            })()}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>

                  {paginatedCompetitors.length === 0 && (
                    <div className="p-24 text-center">
                      {activeProject?.isGenerating || isPreparingCompetitors ? (
                        <div className="flex flex-col items-center gap-6">
                          <div className="relative">
                            <div className="w-20 h-20 border-4 border-[#3759a3]/10 rounded-full animate-pulse"></div>
                            <div className="absolute inset-0 w-20 h-20 border-t-4 border-[#3759a3] rounded-full animate-spin"></div>
                            <div className="absolute inset-0 flex items-center justify-center">
                              <div className="w-10 h-10 bg-[#3762c1]/10 rounded-full animate-ping"></div>
                            </div>
                          </div>
                          <div className="space-y-3">
                            <h3 className="text-2xl font-bold bg-gradient-to-r from-[#6b99ff] via-purple-400 to-pink-400 bg-clip-text text-transparent animate-gradient-x">
                              AI Analysis in Progress...
                            </h3>
                            <p className="text-theme-text-muted text-lg max-w-md mx-auto">
                              Identifying top competitors for{" "}
                              <span className="text-white font-semibold">
                                {activeProject.brand_url ||
                                  activeProject.advertiser}
                              </span>
                              .
                            </p>
                          </div>
                        </div>
                      ) : (
                        <div className="text-theme-text-muted">
                          No competitors available for this project.
                          {/* DS's reason when generation finished empty */}
                          {activeProject?.generationMessage && (
                            <p className="mt-2 text-sm">
                              {activeProject.generationMessage}
                            </p>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

            </div>
          </div>
        </div>
      )}

      {viewState === 5 && compareCompetitor && activeProject && (
        <CompetitorComparison
          brandName={activeProject.advertiser}
          competitorName={compareCompetitor.name}
          // Use the same history-aware back path as the project detail view so
          // the UI button mirrors browser Back instead of creating a new
          // same-URL history entry that bounces the user back into analysis.
          onBack={goBackToAllProjects}
        />
      )}

      {projectToDelete && (
        <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/60 backdrop-blur-[2px] p-4 animate-in fade-in zoom-in-95 duration-200">
          <div className="bg-theme-card border border-theme-border rounded-2xl w-full max-w-sm flex flex-col shadow-2xl overflow-hidden shadow-red-500/10 mb-10 text-center p-8 relative">
            <button
              onClick={() => setProjectToDelete(null)}
              className="absolute top-4 right-4 text-theme-text-muted hover:text-theme-text transition-colors p-2 hover:bg-theme-bg rounded-lg"
            >
              <X size={18} />
            </button>
            <div className="w-16 h-16 bg-red-500/10 rounded-2xl flex items-center justify-center mx-auto mb-5 border border-red-500/20">
              <AlertTriangle size={32} className="text-red-400" />
            </div>
            <h2 className="text-2xl font-bold text-theme-text mb-2">
              Delete Advertiser?
            </h2>
            <p className="text-theme-text-muted text-sm mb-8">
              Are you sure you want to permanently delete{" "}
              <span className="text-theme-text font-bold break-words">
                {capitalizeFirst(projectToDelete.advertiser || projectToDelete.name)}
              </span>{" "}
              and all its tracked intelligence? This cannot be undone.
            </p>
            <div className="flex gap-3 w-full">
              <button
                onClick={() => setProjectToDelete(null)}
                className="flex-1 py-2.5 rounded-xl font-bold bg-theme-bg border border-theme-border text-theme-text hover:bg-theme-bg/80 transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={handleDeleteProject}
                className="flex-1 py-2.5 rounded-xl font-bold bg-red-600 hover:bg-red-500 text-white transition-colors shadow-lg shadow-red-500/20"
              >
                Delete
              </button>
            </div>
          </div>
        </div>
      )}
      {competitorToDelete && (
        <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/60 backdrop-blur-[2px] p-4 animate-in fade-in zoom-in-95 duration-200">
          <div className="bg-theme-card border border-theme-border rounded-2xl w-full max-w-sm flex flex-col shadow-2xl overflow-hidden shadow-red-500/10 relative">
            {/* Soft red glow header */}
            <div className="relative flex flex-col items-center pt-8 pb-5 px-8 bg-gradient-to-b from-red-500/10 to-transparent">
              <button
                onClick={() => setCompetitorToDelete(null)}
                className="absolute top-4 right-4 text-theme-text-muted hover:text-white transition-colors p-2 hover:bg-theme-bg rounded-lg"
              >
                <X size={18} />
              </button>
              <div className="w-14 h-14 bg-red-500/10 rounded-2xl flex items-center justify-center mb-4 border border-red-500/20 ring-4 ring-red-500/5">
                <Trash2 size={26} className="text-red-400" />
              </div>
              <h2 className="text-xl font-bold text-theme-text">
                Delete Competitor?
              </h2>
            </div>

            <div className="px-8 pb-8">
              {/* Highlighted competitor identity block */}
              <div className="flex items-center gap-3 bg-theme-bg border border-theme-border rounded-xl px-4 py-3 mb-5">
                <div
                  className={`w-9 h-9 rounded-lg border flex items-center justify-center font-bold text-sm flex-shrink-0 ${getAvatarColor(
                    competitorToDelete.competitor?.name || "?",
                  )}`}
                >
                  {getInitials(competitorToDelete.competitor?.name)}
                </div>
                <span className="font-bold capitalize text-theme-text truncate">
                  {competitorToDelete.competitor?.name || "this competitor"}
                </span>
              </div>

              <p className="text-theme-text-muted text-sm text-center mb-6 leading-relaxed">
                This will remove it from your competitor list.
              </p>

              <div className="flex gap-3 w-full">
                <button
                  onClick={() => setCompetitorToDelete(null)}
                  disabled={isDeletingCompetitor}
                  className="flex-1 py-2.5 rounded-xl font-bold bg-theme-bg border border-theme-border text-theme-text hover:bg-theme-bg/80 transition-colors disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  onClick={handleDeleteCompetitor}
                  disabled={isDeletingCompetitor}
                  className="flex-1 py-2.5 rounded-xl font-bold bg-red-600 hover:bg-red-500 text-white transition-colors shadow-lg shadow-red-500/20 flex items-center justify-center gap-2 disabled:opacity-60"
                >
                  {isDeletingCompetitor ? (
                    <>
                      <Loader2 size={16} className="animate-spin" /> Deleting...
                    </>
                  ) : (
                    <>
                      <Trash2 size={16} /> Delete
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      {showAddCompetitorModal && (
        <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/60 backdrop-blur-[2px] p-4 animate-in fade-in zoom-in-95 duration-200">
          <div className="bg-theme-card border border-theme-border rounded-2xl w-full max-w-md flex flex-col shadow-2xl overflow-hidden relative">
            <button
              onClick={closeAddCompetitorModal}
              disabled={isAddingCompetitor}
              className="absolute top-4 right-4 text-theme-text-muted hover:text-white transition-colors p-2 hover:bg-theme-bg rounded-lg disabled:opacity-50"
            >
              <X size={18} />
            </button>
            <div className="p-8">
              <div className="flex items-center gap-4 mb-5">
                <div className="w-14 h-14 bg-[#3762c1]/10 rounded-2xl flex items-center justify-center border border-[#3759a3]/20 flex-shrink-0">
                  <Plus className="text-[#6b99ff]" size={26} />
                </div>
                <div>
                  <h2 className="text-xl font-bold text-theme-text">
                    Add Competitor Manually
                  </h2>
                  <p className="text-theme-text-muted text-sm">
                    Track a competitor of your choice for this brand.
                  </p>
                </div>
              </div>

              {/* Target brand — makes it obvious WHERE the competitor goes */}
              <div className="flex items-center gap-3 bg-theme-bg border border-theme-border rounded-xl px-4 py-3 mb-6">
                <Globe size={16} className="text-[#6b99ff] flex-shrink-0" />
                <span className="text-xs text-theme-text-muted">Adding to brand:</span>
                <span className="font-bold text-theme-text truncate">
                  {capitalizeFirst(activeProject?.advertiser)}
                </span>
              </div>

              <form onSubmit={handleAddManualCompetitor} className="space-y-4">
                <div>
                  <label className="block text-sm font-semibold text-theme-text mb-2">
                    Company Name
                  </label>
                  <input
                    type="text"
                    value={manualCompName}
                    onChange={(e) => setManualCompName(e.target.value)}
                    placeholder="e.g. Walmart"
                    autoFocus
                    disabled={isAddingCompetitor}
                    className="w-full bg-theme-bg border border-theme-border rounded-xl py-3 px-4 text-theme-text focus:outline-none focus:border-[#3759a3] focus:ring-1 focus:ring-[#3759a3]/50 transition-all font-medium disabled:opacity-50"
                  />
                </div>

                <div>
                  <label className="block text-sm font-semibold text-theme-text mb-2">
                    Company Website URL{" "}
                    <span className="font-normal text-theme-text-muted">(optional)</span>
                  </label>
                  <div className="relative">
                    <Globe
                      className="absolute left-3.5 top-1/2 -translate-y-1/2 text-theme-text-muted"
                      size={16}
                    />
                    <input
                      type="text"
                      value={manualCompUrl}
                      onChange={(e) => setManualCompUrl(e.target.value)}
                      placeholder="e.g. walmart.com"
                      disabled={isAddingCompetitor}
                      className={`w-full bg-theme-bg border rounded-xl py-3 pl-10 pr-4 text-theme-text focus:outline-none focus:ring-1 transition-all font-medium disabled:opacity-50 ${
                        manualCompUrl.trim() && !isValidWebsiteUrl(manualCompUrl.trim())
                          ? "border-red-500/50 focus:border-red-500 focus:ring-red-500/50"
                          : "border-theme-border focus:border-[#3759a3] focus:ring-[#3759a3]/50"
                      }`}
                    />
                  </div>
                  {manualCompUrl.trim() && !isValidWebsiteUrl(manualCompUrl.trim()) && (
                    <p className="text-xs text-red-400 mt-1.5">
                      Please enter a valid website URL (e.g. walmart.com), or leave it blank.
                    </p>
                  )}
                </div>

                <div className="flex gap-3 pt-2">
                  <button
                    type="button"
                    onClick={closeAddCompetitorModal}
                    disabled={isAddingCompetitor}
                    className="flex-1 py-2.5 rounded-xl font-bold bg-theme-bg border border-theme-border text-theme-text hover:bg-theme-bg/80 transition-colors disabled:opacity-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={
                      !manualCompName.trim() ||
                      isAddingCompetitor ||
                      (manualCompUrl.trim() && !isValidWebsiteUrl(manualCompUrl.trim()))
                    }
                    className={`flex-1 py-2.5 rounded-xl font-bold flex items-center justify-center gap-2 transition-all shadow-lg ${
                      manualCompName.trim() &&
                      !isAddingCompetitor &&
                      (!manualCompUrl.trim() || isValidWebsiteUrl(manualCompUrl.trim()))
                        ? "bg-[#335296] hover:bg-[#3762c1] text-white shadow-[#3759a3]/25"
                        : "bg-theme-border text-theme-text-muted cursor-not-allowed"
                    }`}
                  >
                    {isAddingCompetitor ? (
                      <>
                        <Loader2 size={16} className="animate-spin" /> Adding...
                      </>
                    ) : (
                      <>
                        <Plus size={16} /> Add
                      </>
                    )}
                  </button>
                </div>
              </form>
            </div>
          </div>
        </div>
      )}
      {/* ── Rename Brand modal ── */}
      {showRenameBrandModal && (
        <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/60 backdrop-blur-[2px] p-4 animate-in fade-in zoom-in-95 duration-200">
          <div className="bg-theme-card border border-theme-border rounded-2xl w-full max-w-md flex flex-col shadow-2xl overflow-hidden relative">
            <button
              onClick={closeRenameBrandModal}
              disabled={isRenamingBrand}
              className="absolute top-4 right-4 text-theme-text-muted hover:text-white transition-colors p-2 hover:bg-theme-bg rounded-lg disabled:opacity-50"
            >
              <X size={18} />
            </button>
            <div className="p-8">
              <div className="flex items-center gap-4 mb-5">
                <div className="w-14 h-14 bg-[#3762c1]/10 rounded-2xl flex items-center justify-center border border-[#3759a3]/20 flex-shrink-0">
                  <Edit2 className="text-[#6b99ff]" size={24} />
                </div>
                <div>
                  <h2 className="text-xl font-bold text-theme-text">
                    Rename Brand
                  </h2>
                  <p className="text-theme-text-muted text-sm">
                    Competitors and tracked data stay attached to this brand.
                  </p>
                </div>
              </div>

              {/* Current name — so the user always sees what they're renaming */}
              <div className="flex items-center gap-3 bg-theme-bg border border-theme-border rounded-xl px-4 py-3 mb-6">
                <Globe size={16} className="text-[#6b99ff] flex-shrink-0" />
                <span className="text-xs text-theme-text-muted">Current name:</span>
                <span className="font-bold text-theme-text truncate">
                  {capitalizeFirst(activeProject?.advertiser)}
                </span>
              </div>

              <form onSubmit={handleRenameBrand} className="space-y-4">
                <div>
                  <label className="block text-sm font-semibold text-theme-text mb-2">
                    New Brand Name
                  </label>
                  <input
                    type="text"
                    value={renameBrandValue}
                    onChange={(e) => setRenameBrandValue(e.target.value)}
                    placeholder="e.g. walmart"
                    autoFocus
                    disabled={isRenamingBrand}
                    className="w-full bg-theme-bg border border-theme-border rounded-xl py-3 px-4 text-theme-text focus:outline-none focus:border-[#3759a3] focus:ring-1 focus:ring-[#3759a3]/50 transition-all font-medium disabled:opacity-50"
                  />
                </div>

                <div className="flex gap-3 pt-2">
                  <button
                    type="button"
                    onClick={closeRenameBrandModal}
                    disabled={isRenamingBrand}
                    className="flex-1 py-2.5 rounded-xl font-bold bg-theme-bg border border-theme-border text-theme-text hover:bg-theme-bg/80 transition-colors disabled:opacity-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={
                      !renameBrandValue.trim() ||
                      renameBrandValue.trim().toLowerCase() ===
                        (activeProject?.advertiser || "").toLowerCase() ||
                      isRenamingBrand
                    }
                    className={`flex-1 py-2.5 rounded-xl font-bold flex items-center justify-center gap-2 transition-all shadow-lg ${
                      renameBrandValue.trim() &&
                      renameBrandValue.trim().toLowerCase() !==
                        (activeProject?.advertiser || "").toLowerCase() &&
                      !isRenamingBrand
                        ? "bg-[#335296] hover:bg-[#3762c1] text-white shadow-[#3759a3]/25"
                        : "bg-theme-border text-theme-text-muted cursor-not-allowed"
                    }`}
                  >
                    {isRenamingBrand ? (
                      <>
                        <Loader2 size={16} className="animate-spin" /> Saving...
                      </>
                    ) : (
                      <>
                        <Check size={16} /> Save
                      </>
                    )}
                  </button>
                </div>
              </form>
            </div>
          </div>
        </div>
      )}
      {/* Toast Notification */}
      {toast.show && (
        <div
          className="fixed bottom-10 left-1/2 -translate-x-1/2 z-[300] flex items-center gap-3 px-6 py-3.5 rounded-2xl shadow-2xl border animate-in slide-in-from-bottom-5 duration-300"
          style={{
            backgroundColor: "var(--color-card)",
            borderColor:
              toast.type === "success"
                ? "rgba(34, 197, 94, 0.3)"
                : "rgba(239, 68, 68, 0.3)",
            color: "var(--color-text)",
          }}
        >
          <div
            className={`w-6 h-6 rounded-full flex items-center justify-center text-white ${toast.type === "success" ? "bg-green-500" : "bg-red-500"}`}
          >
            {toast.type === "success" ? (
              <Check size={14} strokeWidth={3} />
            ) : (
              <X size={14} strokeWidth={3} />
            )}
          </div>
          <span className="font-semibold tracking-tight">{toast.message}</span>
        </div>
      )}
    </div>
  );
};

export default AllProjects;
