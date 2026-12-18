import React, { useMemo, useState, useRef, useEffect, useCallback } from "react";
import { SearchX, AlertTriangle, RefreshCw, ArrowUp, FileDown, EyeOff, Radar, Sparkles, RotateCcw } from "lucide-react";

// PRD FR-11 — networks with materially lower crawled ad volume than the rest of
// the platform today. When every currently-active platform is one of these, the
// empty state explains WHY results are sparse instead of implying the search
// itself was bad (see the coverage-note block below, distinct from the generic
// "No ads found" state).
const LOW_VOLUME_NETWORKS = ['quora', 'reddit', 'tiktok', 'linkedin'];
import { useTranslation } from "react-i18next";
import Masonry from "./Masonry";
import MasonryCard from "./MasonryCard";
import { useInstalledMobile } from "../../hooks/useInstalledMobile";
import OriginalPreview from "./OriginalPreview";
import AdDetailModal from "./AdDetailModal";
import AdFilterBar, { resolveActiveSortLabel, resolveSortPlanAccessId } from "./AdFilterBar";
import { getQuickFilterRange } from "./AdDateDropdown";
import AiQuickFilters from "./AiQuickFilters";
import { AiSearchExplanation, AiSearchToast } from "./AiSearchNotices";
import FilterChip from "../filters/FilterChip";
import ChipCluster from "../filters/ChipCluster";
import { getAiColorLabel } from "../../utils/aiColorPalette";
import { COUNTRY_NAMES } from "../../utils/countries";
import { getDashboardAdNavigation } from "../../utils/dashboardAdNavigation";
import {
  formatAiFilterOptionLabel,
  hasActiveAiFilters,
} from "../../utils/aiQuickFilterPresets";
import { trackAdAction } from "../../utils/googleAnalytics";
import { exportAdsToExcel } from "../../services/adExcel";

// Env kill-switch for the "Total Ads: X" count shown next to the filter chips
// on every search. Set VITE_SHOW_TOTAL_ADS_COUNT=false to hide it; any other
// value (or leaving it unset) keeps the count visible.
const SHOW_TOTAL_ADS_COUNT =
  String(import.meta.env.VITE_SHOW_TOTAL_ADS_COUNT ?? "true")
    .trim()
    .toLowerCase() !== "false";

const COUNTRY_FILTER_KEYS = new Set(["country", "countries", "country_filter", "geo"]);

const formatCountryChipLabel = (filterId, label) => {
  if (!COUNTRY_FILTER_KEYS.has(filterId)) return label;
  const raw = String(label ?? "").trim();
  const rawCode = raw.toUpperCase();
  if (/^[A-Z]{2}$/.test(rawCode)) {
    const code = rawCode === "UK" ? "GB" : rawCode;
    return COUNTRY_NAMES[code] || label;
  }
  const normalized = String(label ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[`'\u2019]/g, "")
    .replace(/[_\s-]+/g, " ")
    .trim();
  return normalized === "reunion" ? "R\u00e9union (France)" : label;
};

const DATE_PRESET_LABELS = {
  today: "Today",
  yesterday: "Yesterday",
  last_7_days: "Last 7 days",
  last_14_days: "Last 14 days",
  last_30_days: "Last 30 days",
  last_90_days: "Last 90 days",
  this_month: "This month",
  last_month: "Last month",
  this_year: "This year",
};

const DATE_PRESET_QUICK_FILTERS = {
  today: "today",
  yesterday: "yesterday",
  last_7: "last_7",
  last_7_days: "last_7",
  last_seven_days: "last_7",
  last_14: "last_14",
  last_14_days: "last_14",
  last_fourteen_days: "last_14",
  last_30: "last_30",
  last_30_days: "last_30",
  last_thirty_days: "last_30",
  last_90: "last_90",
  last_90_days: "last_90",
  last_ninety_days: "last_90",
  this_month: "this_month",
  last_month: "last_month",
  this_year: "this_year",
};

const DATE_FILTER_LABELS = {
  seen_btn_sort: "Ad Seen",
  post_date_btn_sort: "Post Date",
  first_seen_btn_sort: "First Seen",
  domain_date_btn_sort: "Domain Reg.",
};

const formatCalendarDate = (date) => {
  const dd = String(date.getDate()).padStart(2, "0");
  const mm = String(date.getMonth() + 1).padStart(2, "0");
  return `${dd}/${mm}/${date.getFullYear()}`;
};

// AI Search keeps relative date presets as strings, while the calendar stores
// the equivalent range as timestamps. Render preset strings as dates so both
// entry points produce the same chip without changing the request payload.
export const formatDatePresetRangeLabel = (filterKey, value, now = new Date()) => {
  const normalized = String(value ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  const quickFilter = DATE_PRESET_QUICK_FILTERS[normalized];
  const range = quickFilter ? getQuickFilterRange(quickFilter, now) : null;
  const label = DATE_FILTER_LABELS[filterKey];
  if (!label || !range?.from || !range?.to) return null;
  return `${label}: ${formatCalendarDate(range.from)} - ${formatCalendarDate(range.to)}`;
};

// AI Search may provide a relative date preset before the live SDUI date
// options have supplied a display label. Keep the chip readable without
// changing the preset sent to Common Ads Search.
export const formatDatePresetLabel = (value) => {
  const normalized = String(value ?? "").trim().toLowerCase();
  if (DATE_PRESET_LABELS[normalized]) return DATE_PRESET_LABELS[normalized];
  return normalized
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, (character) => character.toUpperCase());
};

const SORT_CHIP_VALUE_ALIASES = {
  newest: "created_at",
  newest_sort: "created_at",
  last_seen: "created_at",
  lastseen: "created_at",
  last_seen_sort: "created_at",
  "-created_at": "created_at",
  popular: "popularity_score",
  popularity: "popularity_score",
  "-popularity_score": "popularity_score",
  impression: "impressions",
  "-impressions": "impressions",
  "ad running days": "running_days",
  "running longest": "running_days",
  "days running": "running_days",
  "ad seen date": "created_at",
  running_longest: "running_days",
  longest_running: "running_days",
  days_running: "running_days",
  "-running_days": "running_days",
  "domain registration date": "domain_reg_date",
  "domain reg date": "domain_reg_date",
  domain: "domain_reg_date",
  domain_date: "domain_reg_date",
  domain_sort: "domain_reg_date",
  domain_reg_sort: "domain_reg_date",
  "-domain_reg_date": "domain_reg_date",
};

const normalizeSortChipValue = (value) => {
  const normalized = String(value ?? "").toLowerCase().trim();
  return SORT_CHIP_VALUE_ALIASES[normalized] || normalized.replace(/[\s-]+/g, "_");
};

const LAST_SEEN_SORT_VALUES = new Set([
  "newest",
  "newest_sort",
  "created_at",
  "-created_at",
  "last_seen",
  "lastseen",
  "last_seen_sort",
  "latest",
  "new",
]);

const SORT_LABEL_MAP = {
  popular: "Popularity", popularity: "Popularity",
  popularity_score: "Popularity", "-popularity_score": "Popularity",
  impressions: "Impressions", impression: "Impressions",
  "-impressions": "Impressions",
  likes: "Likes", like: "Likes", "-engagement_score": "Likes",
  comments: "Comments", comment: "Comments",
  shares: "Shares", share: "Shares",
  hits: "Hits", hit: "Hits",
  last_seen: "Last Seen", lastseen: "Last Seen", "-last_seen_at": "Last Seen",
  post_date: "Post Date",
  "ad seen date": "Ad Seen Date",
  running_days: "Ad Running Days", days_running: "Ad Running Days",
  running_longest: "Ad Running Days", longest_running: "Ad Running Days",
  "-running_days": "Ad Running Days", "ad running days": "Ad Running Days",
  domain: "Domain Registration Date", domain_date: "Domain Registration Date",
  domain_reg_date: "Domain Registration Date", domain_sort: "Domain Registration Date",
  domain_reg_sort: "Domain Registration Date", "-domain_reg_date": "Domain Registration Date",
  "domain registration date": "Domain Registration Date",
  ad_budget: "Ad Budget", adbudget: "Ad Budget",
  budget: "Ad Budget", avg_ad_budget: "Ad Budget",
};

export const resolveSortChipLabel = (value, sortTabs = [], filterOptionLabels = {}) => {
  const raw = String(value ?? "").trim();
  if (!raw) return "";

  const normalized = normalizeSortChipValue(raw);
  const configuredFromTabs = resolveActiveSortLabel(sortTabs, raw);
  if (configuredFromTabs) return configuredFromTabs;

  // Keep the legacy fallback readable when live SDUI has not supplied a label.
  if (LAST_SEEN_SORT_VALUES.has(raw.toLowerCase()) || normalized === "created_at") {
    return "Last Seen";
  }

  const labelSources = [
    filterOptionLabels.sorting,
    filterOptionLabels.sort_by,
  ].filter(Boolean);
  for (const labels of labelSources) {
    const exact = labels[raw];
    if (exact) return exact;
    const normalizedMatch = Object.entries(labels).find(
      ([candidate]) => normalizeSortChipValue(candidate) === normalized,
    );
    if (normalizedMatch?.[1]) return normalizedMatch[1];
  }

  return SORT_LABEL_MAP[raw.toLowerCase()] || SORT_LABEL_MAP[normalized] || raw;
};

export const resolveSortDirectionLabel = (direction, sortTabs = [], sortValue) => {
  const normalizedDirection = String(direction ?? '').toLowerCase() === 'asc' ? 'asc' : 'desc';
  const normalizedValue = normalizeSortChipValue(sortValue);
  const selectedTab = sortTabs.find((tab) => {
    const value = normalizeSortChipValue(tab?.value ?? tab?.label ?? tab);
    const label = normalizeSortChipValue(tab?.label ?? tab);
    return value === normalizedValue || label === normalizedValue;
  });
  const nested = selectedTab?.sub_options || selectedTab?.children || selectedTab?.sort_directions;
  const configured = Array.isArray(nested)
    ? nested.find((option) => String(option?.value ?? '').toLowerCase() === normalizedDirection)
    : null;
  return configured?.label || (normalizedDirection === 'asc' ? 'Low to High' : 'High to Low');
};

/**
 * AdGrid — SDUI-driven ad display with platform tabs, sort tabs, and active filter chips.
 *
 * Reads platform options from SDUI navbar `platforms` document.
 * Reads sort options from SDUI navbar `sorting` document.
 * Filter chips display currently active filter values from sdui.filterValues.
 */
// Advertiser landing page: fires onVisible when the end-of-list marker scrolls
// into view (the guest has scrolled past all allowed ads), and again on every
// further downward scroll attempt while it stays in view — so the popup comes
// back after the guest closes it and keeps scrolling at the bottom.
const GuestLimitTrigger = ({ onVisible, popupOpen }) => {
  const ref = useRef(null);
  const visibleRef = useRef(false);
  const popupOpenRef = useRef(popupOpen);
  const onVisibleRef = useRef(onVisible);
  popupOpenRef.current = popupOpen;
  onVisibleRef.current = onVisible;

  useEffect(() => {
    if (!ref.current) return;
    const fire = () => {
      if (visibleRef.current && !popupOpenRef.current) onVisibleRef.current?.();
    };
    const obs = new IntersectionObserver((entries) => {
      visibleRef.current = !!entries[0]?.isIntersecting;
      fire();
    }, { threshold: 0.1 });
    obs.observe(ref.current);

    const onWheel = (e) => { if (e.deltaY > 0) fire(); };
    let touchStartY = null;
    const onTouchStart = (e) => { touchStartY = e.touches?.[0]?.clientY ?? null; };
    const onTouchMove = (e) => {
      const y = e.touches?.[0]?.clientY;
      if (touchStartY != null && y != null && touchStartY - y > 10) fire(); // finger moving up = scrolling down
    };
    const onKeyDown = (e) => {
      if (["ArrowDown", "PageDown", "End", " "].includes(e.key)) fire();
    };
    window.addEventListener("wheel", onWheel, { passive: true });
    window.addEventListener("touchstart", onTouchStart, { passive: true });
    window.addEventListener("touchmove", onTouchMove, { passive: true });
    window.addEventListener("keydown", onKeyDown);
    return () => {
      obs.disconnect();
      window.removeEventListener("wheel", onWheel);
      window.removeEventListener("touchstart", onTouchStart);
      window.removeEventListener("touchmove", onTouchMove);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, []);
  return <span ref={ref} aria-hidden="true" style={{ display: "block", width: 1, height: 1 }} />;
};

const AdGrid = ({
  ads,
  sdui,
  activeTab,
  setActiveTab,
  onAnalyzeAd,
  onAnalyticsAd,
  onAdDetailOpen,
  onAdDetailClose,
  analyticsAllowed = true,
  setPage,
  hasMore = true,
  loadingMore = false,
  adsMeta = {},
  favouriteAdIds = new Set(),
  onHideAd,
  onHideAdvertiser,
  onRecreate,
  onToggleFavourite,
  onSearch,
  onCustomKeywordSearch, // from App.jsx: Custom Keyword dialog search (exits Ask AI mode)
  onOpenAdvertiserProfile,
  onOpenKeywordExplorer,
  onExportAll,
  error = null,
  onRetry,
  allowedPlatforms,
  onPlatformRestricted,
  onToggleSidebar,
  theme,
  isLanding = false,
  openAdRequest = null,
  onOpenAdRequestConsumed,
  isHeaderScrolled,
  onScrollChange,
  previewMode,
  specificPlatforms,
  setSpecificPlatforms,
  platformOptions,
  sortTabs,
  isAllActive,
  handleAllClick,
  handlePlatformClick,
  onDateChange,
  isFilterRestricted,
  onDateRestricted,
  onSortRestricted,
  onAdTypeRestricted,
  onAiFilterRestricted,
  guest,
  onClearAll,
  onBroadenSearch,
  hiddenCount = 0,
  isSearchActive = false,
  onGuestLimit,
  closeDetailSignal,
  searchQuery,
  searchTerms = null,
  searchIn,
  exactSearch,
  aiPrompt = "",
  aiSearchLoading = false,
  aiQuickFilterId,
  onAiQuickFilterChange,
  onAiQuickFilterApply,
  aiCapabilityMessage = null,
  aiToast = null,
  onAiToastDismiss,
  aiSearchSummary = "",
  aiSearchNote = "",
  onAiSearchPlanContextDismiss,
  aiSearchSuggestions = [],
  onAiSuggestionSelect,
  onAiSuggestionsDismiss,
}) => {
  const {
    activePlatforms,
    setActivePlatforms,
    filterValues,
    setFilter,
    setAllFilters,
    setSortBy,
    setSortDirection,
    config,
    filterPlatformSupport,
  } = sdui;
  const aiFiltersDoc = useMemo(
    () =>
      config?.sidebar?.find(
        (doc) => doc._id === "ai_meta" && doc.visible !== false,
      ) || null,
    [config],
  );
  // This describes the current result context, not a permanent property of an
  // ad. Derive it from the same SDUI document used by the popup/quick filters.
  const isAiFilteredResult = useMemo(
    () => hasActiveAiFilters(filterValues, aiFiltersDoc),
    [filterValues, aiFiltersDoc],
  );
  // A planner prompt and an explicitly selected Quick Filter are both AI
  // result sources. Manual filters from the sidebar/modal remain unlabelled.
  const hasAiResultSource = Boolean(String(aiPrompt || "").trim()) || aiQuickFilterId != null;
  const isAiSearchResult = hasAiResultSource && isAiFilteredResult;

  // "Total Ads" = the ES match total from the backend (`adsMeta` is per-network
  // `meta.total`, captured once at page 0 in App.jsx, stable across pages). The
  // backend ES queries now filter to displayable ads only (each network requires
  // its NAS thumbnail for IMAGE/VIDEO), so this total equals what actually
  // renders and matches a same-filter DB count — no client-side recount, no
  // pagination growth. Empty-result discovery also adds counts for alternative
  // networks, so specific-network tabs must only total their selected networks.
  // A known zero is still useful after an empty search, but an empty metadata
  // object means the request has not supplied a count yet.
  const adsCount = useMemo(() => {
    if (!adsMeta || typeof adsMeta !== "object" || Object.keys(adsMeta).length === 0) return null;
    const countPlatforms = isAllActive
      ? Object.keys(adsMeta)
      : (specificPlatforms?.length ? specificPlatforms : activePlatforms);
    const totals = countPlatforms
      .map((platform) => Number(adsMeta[String(platform).toLowerCase()]))
      .filter(Number.isFinite);
    if (totals.length === 0) return null;
    const total = totals.reduce((sum, value) => sum + value, 0);
    return total >= 1_000_000
      ? `${(total / 1_000_000).toFixed(1)}M`
      : total >= 1_000
        ? `${(total / 1_000).toFixed(1)}K`
        : `${total}`;
  }, [adsMeta]);
  const DATE_FILTER_KEYS = DATE_FILTER_LABELS;

  const RANGE_FILTER_KEYS = {
    likes: "Likes", like: "Likes", likes_range: "Likes", engagement_likes: "Likes",
    shares: "Shares", share: "Shares", shares_range: "Shares", engagement_shares: "Shares",
    comments: "Comments", comment: "Comments", comments_range: "Comments", engagement_comments: "Comments",
    impressions: "Impressions", impression: "Impressions", impressions_range: "Impressions", engagement_impressions: "Impressions",
    views_range_filter: "Views", views: "Views", views_range: "Views",
    popularity: "Popularity", popularity_range: "Popularity", popularity_score: "Popularity", popularity_score_filter: "Popularity", popularity_filter: "Popularity",
    adBudget: "Ad Budget", ad_budget: "Ad Budget", avg_ad_budget: "Ad Budget", ad_budget_filter: "Ad Budget", budget: "Ad Budget",
  };

  const formatRangeValue = (n) => {
    if (n === null || n === undefined || n === '') return null;
    const num = Number(n);
    if (isNaN(num)) return String(n);
    if (num >= 1_000_000) return (num / 1_000_000).toFixed(1).replace(/\.0$/, '') + 'M';
    if (num >= 1_000) return (num / 1_000).toFixed(1).replace(/\.0$/, '') + 'K';
    return String(num);
  };

  const formatUnixDate = (ts) => {
    const d = new Date(Number(ts) * 1000);
    const dd = String(d.getUTCDate()).padStart(2, "0");
    const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
    const yyyy = d.getUTCFullYear();
    return `${dd}/${mm}/${yyyy}`;
  };

  // Keep chip labels user-facing. Ad-type options already carry their own
  // display label (for example, "Video"), so do not prefix them with the
  // SDUI category ("Ad Types") regardless of which state alias produced them.
  const normalizeChipCategoryLabel = (key, label) => {
    const normalizedKey = String(key ?? "").trim().toLowerCase();
    if (["ad_type", "ad_types", "ad_type_filter", "type", "adtype"].includes(normalizedKey)) {
      return "";
    }
    if (/offer[_ ]?value/i.test(String(key))) {
      return String(label).replace(/^ai\s+/i, "").replace(/^meta\s+/i, "");
    }
    return String(label);
  };

  // Build maps from SDUI config:
  //   filterOptionLabels: { filterId -> { value -> displayLabel } }
  //   filterCategoryLabels: { filterId -> filter.label }  — used to prefix chips (e.g. "Age: 18-24")
  // Platform-specific config refreshes can omit filters that remain selected,
  // so retain metadata already seen instead of degrading their chip labels.
  const seenFilterOptionLabels = useRef({});
  const seenFilterCategoryLabels = useRef({
    image_size_filter: "Image Size",
    image_size: "Image Size",
  });
  const { filterOptionLabels, filterCategoryLabels } = useMemo(() => {
    if (!config) {
      return {
        filterOptionLabels: { ...seenFilterOptionLabels.current },
        filterCategoryLabels: { ...seenFilterCategoryLabels.current },
      };
    }
    const allFilters = [
      ...(config.searchbar?.flatMap(d => d.filters || []) || []),
      ...(config.navbar?.flatMap(d => d.filters || []) || []),
      ...(config.sidebar?.flatMap(d => d.filters || []) || []),
    ];
    const optionMap = Object.fromEntries(
      Object.entries(seenFilterOptionLabels.current).map(([filterId, labels]) => [
        filterId,
        { ...labels },
      ]),
    );
    const categoryMap = { ...seenFilterCategoryLabels.current };
    for (const f of allFilters) {
      if (!f._id) continue;
      if (f.label) categoryMap[f._id] = f.label;
      if (!f.options?.length) continue;

      const isNestedFilter =
        f.type === "nested_select" || f.type === "nested_multiselect";
      const nestedParentKey = f.parent_filter_id || "adcategory";
      const nestedChildKey = f.child_filter_id || "subcategory";
      const addOptionLabels = (filterId, options, childFilterId = filterId) => {
        if (!optionMap[filterId]) optionMap[filterId] = {};
        for (const opt of options) {
          const val = opt.value ?? opt.label ?? opt;
          const configuredLabel = formatAiFilterOptionLabel(
            opt.label ?? opt.value ?? opt,
          );
          const lbl =
            f._id === "ai_colors"
              ? getAiColorLabel(val, configuredLabel)
              : configuredLabel;
          optionMap[filterId][String(val)] = String(lbl);

          // Nested SDUI filters store child values under a separate state key.
          // Map their labels there so active-filter chips never fall back to IDs.
          const children = opt.children || opt.sub_options || [];
          if (children.length) {
            addOptionLabels(childFilterId, children, childFilterId);
          }
        }
      };

      addOptionLabels(f._id, f.options, isNestedFilter ? nestedChildKey : f._id);
      // Legacy nested filters store parents under adcategory, even when the
      // SDUI filter's own ID is categories; keep chips resolving either key.
      if (isNestedFilter && nestedParentKey !== f._id) {
        addOptionLabels(nestedParentKey, f.options, nestedChildKey);
      }
    }
    seenFilterOptionLabels.current = optionMap;
    seenFilterCategoryLabels.current = categoryMap;
    return { filterOptionLabels: optionMap, filterCategoryLabels: categoryMap };
  }, [config]);

  // Accumulates toggle labels across config re-fetches so chips survive platform switches.
  // Platform-specific configs omit cross-platform toggles (e.g. meta_ads_lib_filter),
  // which would otherwise cause active chips to disappear without a reload.
  const _seenToggleLabels = useRef({});
  const filterToggleLabels = useMemo(() => {
    if (!config) return _seenToggleLabels.current;
    const allFilters = [
      ...(config.sidebar?.flatMap(d => d.filters || []) || []),
    ];
    for (const f of allFilters) {
      if (f.type === 'toggle_switch' && f._id) {
        _seenToggleLabels.current[f._id] = f.label || f._id;
      }
    }
    return { ..._seenToggleLabels.current };
  }, [config]);

  // Build metadata for every nested SDUI filter. Each filter owns a parent
  // state key and a child state key, which lets ChipCluster work for both the
  // legacy taxonomy and Meta AI's independent category taxonomy.
  const nestedFilterConfigs = useMemo(() => {
    if (!config) return [];
    const allFilters = [
      ...(config.searchbar?.flatMap((d) => d.filters || []) || []),
      ...(config.navbar?.flatMap((d) => d.filters || []) || []),
      ...(config.sidebar?.flatMap((d) => d.filters || []) || []),
    ];
    const nestedFilters = allFilters.filter(
      (filter) => filter.type === "nested_select" || filter.type === "nested_multiselect",
    );
    const collect = (node) => {
      const kids = node.children || node.sub_options || [];
      if (kids.length === 0) {
        return [{ value: node.value ?? node.label, label: node.label ?? node.value }];
      }
      return kids.flatMap(collect);
    };
    return nestedFilters.map((filter) => ({
      parentKey: filter.parent_filter_id || "adcategory",
      childKey: filter.child_filter_id || "subcategory",
      leavesByParent: Object.fromEntries(
        (filter.options || []).map((parent) => [
          parent.value ?? parent.label,
          collect(parent),
        ]),
      ),
    }));
  }, [config]);

  // Which parent's children are shown inline. The most recently selected
  // parent auto-expands; clicking a collapsed cluster chip switches focus.
  const [expandedParent, setExpandedParent] = useState(null);
  const prevParentsRef = useRef([]);

  useEffect(() => {
    const parents = nestedFilterConfigs.flatMap(({ parentKey, childKey }) => {
      const selected = Array.isArray(filterValues[parentKey])
        ? filterValues[parentKey]
        : filterValues[parentKey] ? [filterValues[parentKey]] : [];
      return selected.map((value) => `${parentKey}:${childKey}:${value}`);
    });
    const prev = prevParentsRef.current;
    const added = parents.find((p) => !prev.includes(p));
    if (added) {
      setExpandedParent(added);
    } else if (expandedParent && !parents.includes(expandedParent)) {
      // expanded parent was removed — fall back to the most recently added
      setExpandedParent(parents[parents.length - 1] || null);
    } else if (parents.length === 0 && expandedParent) {
      setExpandedParent(null);
    }
    prevParentsRef.current = parents;
  }, [filterValues, nestedFilterConfigs, expandedParent]);

  // chipGroups: ordered list of render units. Each is either:
  //   { type: 'cluster', parent: {value,label}, children: [{value,label}] }
  //   { type: 'chip',    filterId, value, label }
  // Cluster groups absorb subcategory leaves under their parent so the
  // chip row doesn't fan out into a dozen sibling chips.
  const chipGroups = useMemo(() => {
    const groups = [];
    const absorbed = new Set();

    // One cluster per selected parent. Iterated in reverse so the most
    // recently selected parent renders first.
    for (const { parentKey, childKey, leavesByParent } of nestedFilterConfigs) {
      const parents = Array.isArray(filterValues[parentKey])
        ? filterValues[parentKey]
        : filterValues[parentKey] ? [filterValues[parentKey]] : [];
      const children = Array.isArray(filterValues[childKey])
        ? filterValues[childKey]
        : [];
      for (const parentValue of [...parents].reverse()) {
        const leaves = leavesByParent[parentValue] || [];
        const leafIndex = new Map(leaves.map((leaf) => [leaf.value, leaf]));
        const selectedChildren = children
          .filter((value) => leafIndex.has(value))
          .map((value) => {
            const leaf = leafIndex.get(value);
            return { value, label: leaf.label ?? value };
          });
        selectedChildren.forEach((child) => absorbed.add(`${childKey}:${child.value}`));
        groups.push({
          type: "cluster",
          clusterId: `${parentKey}:${childKey}:${parentValue}`,
          parentKey,
          childKey,
          leaves,
          parent: {
            value: parentValue,
            label: filterOptionLabels[parentKey]?.[String(parentValue)] ?? String(parentValue),
          },
          children: selectedChildren,
        });
      }
    }

    // Ensure the currently expanded parent renders first so the wide pill
    // doesn't get pushed off-screen behind collapsed siblings.
    if (expandedParent) {
      const idx = groups.findIndex(
        (group) => group.type === "cluster" && group.clusterId === expandedParent,
      );
      if (idx > 0) {
        const [g] = groups.splice(idx, 1);
        groups.unshift(g);
      }
    }

    // 2. All other filterValues entries become standalone chips, in reverse
    //    insertion order so newer chips show first (current behaviour).
    const otherChips = [];
    for (const [key, value] of Object.entries(filterValues)) {

      if (key === '_autoSortField' || key === 'sortDirection') continue;
      const nestedParent = nestedFilterConfigs.some(({ parentKey }) => parentKey === key);
      if (nestedParent) continue;
      const nestedChild = nestedFilterConfigs.find(({ childKey }) => childKey === key);
      if (nestedChild) {
        if (Array.isArray(value)) {
          for (const v of value) {
            if (absorbed.has(`${key}:${v}`)) continue;
            // Orphan subcategory — its parent isn't selected. Render as a
            // standalone chip so the user can still see/remove it.
            const displayLabel =
              filterOptionLabels[key]?.[String(v)] ?? String(v);
            otherChips.push({
              type: "chip",
              filterId: key,
              value: v,
              label: displayLabel,
            });
          }
        }
        continue;
      }
      if (DATE_FILTER_KEYS[key] && Array.isArray(value) && value.length === 2) {
        const label = `${DATE_FILTER_KEYS[key]}: ${formatUnixDate(value[1])} - ${formatUnixDate(value[0])}`;
        otherChips.push({ type: "chip", filterId: key, value: "__date_range__", label });
        continue;
      }
      if (DATE_FILTER_KEYS[key] && typeof value === "string" && value.trim()) {
        const presetRangeLabel = formatDatePresetRangeLabel(key, value);
        const configuredLabel = filterOptionLabels[key]?.[value];
        const presetLabel = configuredLabel || formatDatePresetLabel(value);
        const label = presetRangeLabel || `${DATE_FILTER_KEYS[key]}: ${presetLabel}`;
        otherChips.push({ type: "chip", filterId: key, value: "__date_preset__", label });
        continue;
      }
      const rangeLabel = RANGE_FILTER_KEYS[key];
      const isNumericPair =
        Array.isArray(value) &&
        value.length === 2 &&
        value.every((v) => v !== null && v !== undefined && !isNaN(Number(v)));
      if (isNumericPair && (rangeLabel || !value.every((v) => String(v).length > 8))) {
        const [lo, hi] = value;
        const loStr = formatRangeValue(lo);
        const hiStr = formatRangeValue(hi);
        if (loStr !== null || hiStr !== null) {
          const displayLabel =
            normalizeChipCategoryLabel(
              key,
              rangeLabel || key.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()),
            );
          const label = `${displayLabel}: ${loStr ?? "0"} - ${hiStr ?? "∞"}`;
          otherChips.push({ type: "chip", filterId: key, value: "__range__", label });
        }
        continue;
      }
      if (Array.isArray(value) && value.length > 0) {
        const categoryLabel = normalizeChipCategoryLabel(key, filterCategoryLabels[key] ?? "");
        value.forEach((v) => {
          const displayLabel = formatCountryChipLabel(key, filterOptionLabels[key]?.[String(v)] ?? v);
          const label = categoryLabel ? `${categoryLabel}: ${displayLabel}` : displayLabel;
          otherChips.push({ type: "chip", filterId: key, value: v, label });
        });
        continue;
      }
      if (typeof value === "string" && value !== "" && value !== "NA") {
        if (key === "sorting") {
          const pretty = resolveSortChipLabel(value, sortTabs, filterOptionLabels);
          const direction = resolveSortDirectionLabel(filterValues.sortDirection, sortTabs, value);
          otherChips.push({
            type: "chip",
            filterId: key,
            value: "__single__",
            label: `Ordered By: ${pretty} (${direction})`,
          });
          continue;
        }
        const categoryLabel = normalizeChipCategoryLabel(key, filterCategoryLabels[key] ?? "");
        const displayLabel = formatCountryChipLabel(key, filterOptionLabels[key]?.[value] ?? value);
        const label = categoryLabel ? `${categoryLabel}: ${displayLabel}` : displayLabel;
        otherChips.push({ type: "chip", filterId: key, value: "__single__", label });
        continue;
      }
      if (value === true && filterToggleLabels[key]) {
        otherChips.push({
          type: "chip",
          filterId: key,
          value: "__toggle__",
          label: filterToggleLabels[key],
        });
      }
    }

    return [...groups, ...otherChips.reverse()];
  }, [
    filterValues,
    nestedFilterConfigs,
    filterToggleLabels,
    filterOptionLabels,
    filterCategoryLabels,
    expandedParent,
    sortTabs,
  ]);

  const removeChip = (filterId, chipValue) => {
    if (chipValue === "__date_range__" || chipValue === "__date_preset__" || chipValue === "__range__" || chipValue === "__toggle__") {
      setFilter(filterId, false);
      return;
    }
    if (chipValue === "__single__") {
      setFilter(filterId, "");
      if (filterId === "sorting") setSortDirection?.("desc");
      // Legacy: an `adcategory` stored as a single string (older localStorage).
      // Removing that chip should also drop its children from `subcategory`.
      if (filterId === "adcategory") {
        setFilter("subcategory", []);
      }
      return;
    }
    const current = filterValues[filterId];
    if (Array.isArray(current)) {
      setFilter(
        filterId,
        current.filter((v) => v !== chipValue),
      );
      // `adcategory` now holds an array of parent categories. When a parent
      // chip is dismissed, also strip its leaves from `subcategory` so the
      // whole branch goes away together — otherwise orphaned child chips
      // linger with no parent context.
      if (filterId === "adcategory") {
        const allFilters = [
          ...(config?.searchbar?.flatMap((d) => d.filters || []) || []),
          ...(config?.navbar?.flatMap((d) => d.filters || []) || []),
          ...(config?.sidebar?.flatMap((d) => d.filters || []) || []),
        ];
        const nested = allFilters.find(
          (f) => f.type === "nested_select" || f.type === "nested_multiselect",
        );
        const parent = nested?.options?.find(
          (o) => (o.value ?? o.label) === chipValue,
        );
        if (parent) {
          const collectLeaves = (node) => {
            const kids = node.children || node.sub_options || [];
            if (kids.length === 0) return [node.value ?? node.label];
            return kids.flatMap(collectLeaves);
          };
          const leaves = collectLeaves(parent);
          if (leaves.length > 0) {
            const subs = Array.isArray(filterValues.subcategory)
              ? filterValues.subcategory
              : [];
            setFilter(
              "subcategory",
              subs.filter((v) => !leaves.includes(v)),
            );
          }
        }
      }
    }
  };

  const exportAdsToCSV = async () => {
    if (!ads || ads.length === 0) return;
    if (guest?.isRestricted || guest?.isPublicLanding) {
      guest?.showGuestWarning?.("Please login to export ads");
      return;
    }
    setExportLoading(true);
    let exportAds = ads;
    if (onExportAll) {
      const fetched = await onExportAll();
      if (fetched && fetched.length > 0) exportAds = fetched;
    }
    setExportLoading(false);

    const escapeVal = (val) => {
      if (val === null || val === undefined) return "";
      const str = String(val);
      return str.includes(",") || str.includes('"') || str.includes("\n")
        ? `"${str.replace(/"/g, '""')}"`
        : str;
    };

    const targetKeyword =
      filterValues?.keyword ||
      filterValues?.search ||
      filterValues?.q ||
      "";
    const rawCountry =
      filterValues?.country ||
      filterValues?.countries ||
      filterValues?.geo ||
      "";
    const countries = Array.isArray(rawCountry)
      ? rawCountry.join(", ")
      : rawCountry;
    const asUrl = (value) => {
      const parts = Array.isArray(value) ? value : [value];
      return parts
        .map((part) => (typeof part === "string" ? part.trim() : ""))
        .filter((part) => part && part !== "null" && part !== "undefined")
        .join("||");
    };
    const firstUrl = (...values) => values.map(asUrl).find(Boolean) || "";
    const asUrlList = (value) => {
      if (Array.isArray(value)) return value.map(asUrl).filter(Boolean);
      return typeof value === "string"
        ? value.split("||").map((url) => url.trim()).filter(Boolean)
        : [];
    };

    const headers = [
      "Sr. No",
      "Ad id",
      "Advertiser",
      "Keyword",
      "Target Keyword",
      "Ad Type",
      "Ad Position",
      "Platform",
      "Post Date",
      "Countries",
      "Initial URL",
      "Redirect URL",
      "Ad URL",
    ];

    const limitedExportAds = exportAds.slice(0, 100);
    const rows = limitedExportAds.map((ad, index) => {

      const keyword = Array.isArray(ad.keywords)
        ? ad.keywords.join(", ")
        : ad.keywords || "";
      const network = String(ad.network || "").toLowerCase();
      const marketUrls = ad.marketPlatformUrls || {};
      const redirectChain = asUrlList(
        marketUrls.redirect_urls ?? ad.redirect_urls,
      );
      const commonInitialUrl = firstUrl(
        ad.destinationUrl,
        marketUrls.url_destination,
        marketUrls.source_url,
      );
      // GDN uses ad_url as its initial click and destination_url as its Ad URL.
      const initialUrl = network === "gdn"
        ? firstUrl(ad.adUrl, commonInitialUrl)
        : network === "youtube"
          ? firstUrl(redirectChain[0], commonInitialUrl)
          : commonInitialUrl;
      const redirectUrl = network === "youtube"
        ? (redirectChain.length > 1 ? redirectChain.join("||") : "")
        : firstUrl(
            ad.url,
            ad.redirectUrl,
            marketUrls.redirect_url,
            marketUrls.final_url,
          );
      const adUrl = network === "gdn"
        ? commonInitialUrl
        : firstUrl(ad.tiktokLibraryUrl, ad.adUrl);
      return [
        index + 1,
        ad.adId || ad.id || "",
        ad.advertiser || "",
        keyword,
        targetKeyword,
        (ad.adType || "").toUpperCase(),
        (ad.adPosition || "").toUpperCase(),
        (ad.network || "").toUpperCase(),
        ad.date || ad.firstSeen || "",
        countries,
        initialUrl,
        redirectUrl,
        adUrl,
      ]
        .map(escapeVal)
        .join(",");
    });

    const csv = [headers.join(","), ...rows].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    const platform = isAllActive
      ? "all"
      : (specificPlatforms[0] || activePlatforms[0] || "ads").toLowerCase();
    link.download = `ads_export_${platform}_${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const exportAdsToExcelWithImages = async () => {
    if (!ads || ads.length === 0) return;
    if (guest?.isRestricted || guest?.isPublicLanding) {
      guest?.showGuestWarning?.("Please login to export ads");
      return;
    }
    setExcelExportProgress({ done: 0, total: 0 });
    try {
      let exportAds = ads;
      if (onExportAll) {
        const fetched = await onExportAll();
        if (fetched && fetched.length > 0) exportAds = fetched;
      }
      const limitedExportAds = exportAds.slice(0, 100);
      setExcelExportProgress({ done: 0, total: limitedExportAds.length });

      const targetKeyword =
        filterValues?.keyword ||
        filterValues?.search ||
        filterValues?.q ||
        "";
      const rawCountry =
        filterValues?.country ||
        filterValues?.countries ||
        filterValues?.geo ||
        "";
      const countries = Array.isArray(rawCountry)
        ? rawCountry.join(", ")
        : rawCountry;
      const platform = isAllActive
        ? "all"
        : (specificPlatforms[0] || activePlatforms[0] || "ads").toLowerCase();

      await exportAdsToExcel(limitedExportAds, {
        targetKeyword,
        countries,
        platform,
        onProgress: (done, total) => setExcelExportProgress({ done, total }),
      });
    } catch (err) {
      console.error("Excel export failed:", err);
    } finally {
      setExcelExportProgress(null);
    }
  };

  // Slugs whose CSS-capitalized form doesn't read as the network's name.
  const PLATFORM_DISPLAY_NAMES = { chatgptads: "ChatGPT" };
  const activePlatformLabel =
    PLATFORM_DISPLAY_NAMES[String(activePlatforms[0] || "").toLowerCase()] ||
    activePlatforms[0] ||
    "facebook";

  // Auto-reset sort when active tab is not valid for current platforms
  useEffect(() => {
    const currentTab = sortTabs.find((t) => (t.label ?? "") === activeTab);
    if (!currentTab) return;
    const applicability = currentTab.platform_applicability;
    if (!Array.isArray(applicability) || applicability.length === 0) return;
    const isValid = activePlatforms.some((p) =>
      applicability.map((a) => a.toLowerCase()).includes(p.toLowerCase())
    );
    if (!isValid) {
      const fallback = sortTabs.find((t) => {
        const ap = t.platform_applicability;
        return !Array.isArray(ap) || ap === "all" || ap.length === 0;
      });
      if (fallback) {
        setActiveTab(fallback.label ?? fallback.value);
        setSortBy(fallback.value ?? fallback.label);
        setSortDirection?.("desc");
      }
    }
  }, [activePlatforms, activeTab, sortTabs, setActiveTab, setSortBy, setSortDirection]);

  const { t } = useTranslation();
  const [exportLoading, setExportLoading] = useState(false);
  // null when idle; { done, total } while the Excel-with-images export runs.
  const [excelExportProgress, setExcelExportProgress] = useState(null);

  // Detail modal state
  const [selectedAd, setSelectedAd] = useState(null);
  // Lets a parent-level navigation (e.g. jumping to the Ads Library from the
  // Keyword Explorer's "Top advertisers" list) dismiss this modal even though
  // it's local state — without lifting selectedAd up to App.jsx.
  useEffect(() => {
    if (closeDetailSignal) setSelectedAd(null);
  }, [closeDetailSignal]);
  // Stable card click handler so the memoized MasonryCard sees the same fn ref
  // across AdGrid re-renders triggered by unrelated state.
  const handleCardClick = useCallback((ad) => {
    // Guests may freely open the Ad Detail modal — every gated action inside
    // it (Analytics, Save, Copy Link, Download, Hide/Unhide) is guarded
    // individually via guest?.showGuestWarning at the point of use instead.
    // Exception: the advertiser landing page locks ad details entirely.
    if (guest?.advertiserLanding && guest?.isRestricted) {
      guest?.showGuestWarning?.("Please login to view ad details");
      return;
    }
    const network = String(ad?.network || ad?.platform || ad?.badgeNetwork || "unknown")
      .trim()
      .toLowerCase();
    trackAdAction("ad_viewed", {
      entry_point: "ad_card",
      feature_name: "ad_details",
      network,
      network_scope: "single",
      platform: network,
      request_context: "ad_open",
    });
    setSelectedAd(ad);
    onAdDetailOpen?.();
  }, [guest, onAdDetailOpen]);
  const openedExternalAdRef = useRef(null);
  useEffect(() => {
    if (!openAdRequest?.ad || openedExternalAdRef.current === openAdRequest.key) return;
    openedExternalAdRef.current = openAdRequest.key;
    handleCardClick(openAdRequest.ad);
    onOpenAdRequestConsumed?.(openAdRequest.key);
  }, [openAdRequest, handleCardClick, onOpenAdRequestConsumed]);
  const [showAllChips, setShowAllChips] = useState(false);

  // Scroll to Top state
  const [showScrollTop, setShowScrollTop] = useState(false);

  // Preview mode — show original platform previews in the grid (lifted to App)

  // Build masonry items with estimated heights for Pinterest-style variation
  // Auto-height masonry: track real rendered heights per ad id
  const [measuredHeights, setMeasuredHeights] = useState({});
  const pendingMeasures = useRef({});
  const measureTimerRef = useRef(null);
  const handleItemMeasure = (id, height) => {
    pendingMeasures.current[id] = height;
    if (measureTimerRef.current) clearTimeout(measureTimerRef.current);
    measureTimerRef.current = setTimeout(() => {
      setMeasuredHeights((prev) => {
        const updates = pendingMeasures.current;
        pendingMeasures.current = {};
        let changed = false;
        const next = { ...prev };
        for (const [k, v] of Object.entries(updates)) {
          if (prev[k] !== v) {
            next[k] = v;
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    }, 50);
  };

  const masonryItems = useMemo(() => {
    return ads.map((ad, dashboardIndex) => {
      const idNum = parseInt(ad.id, 10) || 0;
      const platform = (ad.network || "").toLowerCase();
      const position = (ad.adPosition || "").toLowerCase();
      const adType = (ad.adType || "image").toLowerCase();

      if (previewMode) {
        // Heights tuned per platform preview — enough to show full content without cutoff
        const isVertical =
          platform === "tiktok" ||
          (platform === "instagram" &&
            (position.includes("stories") ||
              position.includes("story") ||
              position.includes("reel")));
        const isSideColumn =
          platform === "facebook" && position.includes("side");
        const isGoogleSearch =
          platform === "google" &&
          adType !== "display" &&
          adType !== "banner" &&
          !position.includes("display") &&
          !position.includes("banner");
        const isPinterest = platform === "pinterest";
        const isYtBanner =
          platform === "youtube" &&
          (adType === "banner" ||
            adType === "display" ||
            position.includes("banner") ||
            position.includes("display"));

        let height;
        if (isVertical) height = 700;
        else if (isSideColumn) height = 90;
        else if (isGoogleSearch) height = 240 + (ad.keywords ? 40 : 0);
        else if (isPinterest) height = 520;
        else if (isYtBanner) height = 340;
        else if (platform === "reddit") height = 560;
        else height = 640;

        return { ...ad, _dashboardIndex: dashboardIndex, height };
      }

      // Placeholder height used for initial column placement before image loads
      const ratioHeights = {
        "9:16": 420,
        "4:5": 380,
        "1:1": 320,
        "16:9": 260,
        "3:2": 280,
      };
      const baseHeight =
        ratioHeights[ad.aspectRatio] || [300, 340, 280, 360, 320][idNum % 5];
      const contentHeight = 90 + (ad.cta ? 15 : 0) + (ad.runningDays ? 12 : 0);
      return { ...ad, _dashboardIndex: dashboardIndex, height: baseHeight + contentHeight };
    });
  }, [ads, previewMode]);

  const dashboardVisualOrderRef = useRef([]);
  const handleVisualOrderChange = useCallback((order) => {
    dashboardVisualOrderRef.current = order;
  }, []);

  // Every rendered card carries its exact position in the dashboard result
  // list. Do not recover this with findIndex(id): APIs can return creative
  // variants that share an id, which made modal arrows jump from the first
  // duplicate instead of the card the user actually opened.
  const selectedAdNavigation = useMemo(
    () =>
      getDashboardAdNavigation(
        masonryItems,
        selectedAd,
        dashboardVisualOrderRef.current,
      ),
    [masonryItems, selectedAd],
  );

  const scrollRef = useRef(null);
  const lastScrollTopRef = useRef(0);
  // The sticky-header collapse/expand changes the scroll container's height,
  // which clamps scrollTop and emits "phantom" scroll events. We remember the
  // last seen scrollHeight/clientHeight so we can tell a genuine user scroll
  // from one of these layout-induced clamps (also fired while masonry images
  // measure in) and skip the header toggle for the latter — otherwise a toggle
  // feeds straight back into the opposite toggle: the top-bar "jump" loop.
  const lastScrollHeightRef = useRef(0);
  const lastClientHeightRef = useRef(0);
  const hasMoreRef = useRef(hasMore);
  const loadingMoreRef = useRef(loadingMore);
  const adsLengthRef = useRef(ads.length);
  hasMoreRef.current = hasMore;
  loadingMoreRef.current = loadingMore;
  adsLengthRef.current = ads.length;
  // A result set with no cards has no scrollable content, so its filter/header
  // controls must remain visible even if the previous result set collapsed the
  // header before this search completed.
  // Installed phone app: platforms/filters stay put while scrolling (users lost
  // them on every scroll), and skipping the toggle also avoids re-rendering the
  // whole App on scroll, which made the feed stutter on phones.
  const isInstalledMobile = useInstalledMobile();
  const isInstalledMobileRef = useRef(isInstalledMobile);
  isInstalledMobileRef.current = isInstalledMobile;
  const shouldCollapseHeader = Boolean(isHeaderScrolled && ads.length > 0 && !isInstalledMobile);

  // Installed phone app: AI search can take a while, so show what it is doing
  // (a rotating step + seconds elapsed), swap the stale cards for shimmer
  // placeholders, and bring the feed back to the top for the new results.
  const isPwaAiLoading = Boolean(isInstalledMobile && aiSearchLoading);
  const [aiElapsed, setAiElapsed] = useState(0);
  useEffect(() => {
    if (!isPwaAiLoading) { setAiElapsed(0); return undefined; }
    scrollRef.current?.scrollTo?.({ top: 0, behavior: "smooth" });
    const started = Date.now();
    const timer = setInterval(() => setAiElapsed(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [isPwaAiLoading]);
  const AI_LOADING_STEPS = [
    "Reading your prompt",
    "Choosing platforms & filters",
    "Finding matching ads",
    "Ranking the best results",
    "Almost there — big searches take a little longer",
  ];
  const aiLoadingStep = AI_LOADING_STEPS[Math.min(Math.floor(aiElapsed / 3), AI_LOADING_STEPS.length - 1)];

  // Synchronous lock that serializes page bumps. `loadingMore` is React state,
  // so it only flips to true on the next render — in the gap between issuing a
  // bump and that re-render, fast scroll events (or the auto-bump) would fire
  // additional `setPage` calls, launching overlapping page fetches that abort
  // each other and drop pages (the random "11 vs 18 cards" jitter). This ref
  // flips the instant a bump is issued and clears when the load completes, so
  // only one page is ever in flight.
  const bumpLockRef = useRef(false);
  useEffect(() => {
    if (!loadingMore) bumpLockRef.current = false;
  }, [loadingMore]);

  // Infinite scroll — triggers when within 400px of the bottom
  useEffect(() => {
    const container = scrollRef.current;
    if (!container) return;

    const handleScroll = () => {
      const { scrollTop, scrollHeight, clientHeight } = container;
      const delta = scrollTop - lastScrollTopRef.current;
      const layoutShifted =
        scrollHeight !== lastScrollHeightRef.current ||
        clientHeight !== lastClientHeightRef.current;

      lastScrollTopRef.current = scrollTop;
      lastScrollHeightRef.current = scrollHeight;
      lastClientHeightRef.current = clientHeight;

      // Handle sticky header toggle (Hide on scroll down, Show on ANY scroll up)
      if (onScrollChange && !isInstalledMobileRef.current) {
        // A change in scrollHeight/clientHeight since the previous event means
        // this scroll was caused by a layout shift — the header's own collapse/
        // expand, or masonry items measuring in — not by the user. Toggling on
        // those is what creates the feedback "jump" loop, so react to genuine
        // user scrolls only.
        // Only collapse when enough scrollable overflow remains after the
        // header reveals its height (~280px). Otherwise collapsing makes the
        // content fit exactly, the scrollbar vanishes, no further scroll events
        // fire, and the header can never be scrolled back — stuck-collapsed
        // until refresh. Short result sets keep the header (and search) shown.
        const COLLAPSE_MIN_OVERFLOW = 280;
        const overflow = scrollHeight - clientHeight;

        if (!layoutShifted && Math.abs(delta) > 4) {
          if (
            delta > 0 &&
            scrollTop > 80 &&
            !isHeaderScrolled &&
            overflow > COLLAPSE_MIN_OVERFLOW
          ) {
            onScrollChange(true);
          } else if (delta < 0 && isHeaderScrolled) {
            onScrollChange(false);
          }
        }
      }

      setShowScrollTop(scrollTop > 500);

      if (
        !layoutShifted &&
        Math.abs(delta) > 0 &&
        adsLengthRef.current > 0 &&
        scrollHeight - (scrollTop + clientHeight) < 400 &&
        hasMoreRef.current &&
        !loadingMoreRef.current &&
        !bumpLockRef.current
      ) {
        bumpLockRef.current = true;
        setPage((p) => p + 1);
      }
    };

    container.addEventListener("scroll", handleScroll, { passive: true });
    return () => container.removeEventListener("scroll", handleScroll);
  }, [setPage, isHeaderScrolled, onScrollChange]);

  // Universal Reset for scroll, header, and layout measurements immediately on fresh search fetch (page 0)
  useEffect(() => {
    if (ads.length === 0 && loadingMoreRef.current) {
      if (scrollRef.current) {
        scrollRef.current.scrollTop = 0;
      }
      if (onScrollChange) {
        onScrollChange(false);
      }
      // Clear layout measurements for the new context
      setMeasuredHeights({});
      pendingMeasures.current = {};
    }
  }, [ads.length, loadingMore, onScrollChange]);

  // If client-side filtering (e.g. hiding pas* media) trims most ads from a page,
  // the container may not be tall enough to scroll — so the scroll handler never
  // fires and more pages never load. Auto-bump page until the container fills or
  // the backend says hasMore=false.
  useEffect(() => {
    const container = scrollRef.current;
    if (!container) return;
    if (!hasMore || loadingMore || ads.length === 0 || bumpLockRef.current) return;
    const id = requestAnimationFrame(() => {
      const { scrollHeight, clientHeight } = container;
      if (scrollHeight <= clientHeight + 100 && !bumpLockRef.current) {
        bumpLockRef.current = true;
        setPage((p) => p + 1);
      }
    });
    return () => cancelAnimationFrame(id);
  }, [ads.length, hasMore, loadingMore, measuredHeights, setPage]);

  return (
    // pwa: in the installed phone app this outer box is the scroller: the
    // platform row is pinned at its top (CSS sticky — no JS while scrolling),
    // and the other filters scroll away with the ads.
    <div
      ref={isInstalledMobile ? scrollRef : undefined}
      className={`flex-1 relative bg-fixed flex flex-col ${
        isInstalledMobile ? (ads.length > 0 ? "overflow-y-auto overscroll-contain" : "overflow-hidden") : "overflow-hidden"
      }`}
      data-ai-notice-bounds
    >
      {isInstalledMobile && (
        // Pinned platform row (the main filter bar below hides its own copy).
        <div className="sticky top-0 z-30 bg-theme-bg pb-1.5 pt-2">
          <div>
            <AdFilterBar
              onSearch={onSearch}
              // passed through to AdFilterBar's Custom Keyword dialog
              onCustomKeywordSearch={onCustomKeywordSearch}
              pwaHideControls
              sdui={sdui}
              platformOptions={platformOptions}
              specificPlatforms={specificPlatforms}
              handleAllClick={handleAllClick}
              handlePlatformClick={handlePlatformClick}
              isAllActive={isAllActive}
              activeTab={activeTab}
              setActiveTab={setActiveTab}
              sortTabs={sortTabs}
              onDateChange={onDateChange}
              isFilterRestricted={isFilterRestricted}
              onDateRestricted={onDateRestricted}
              onSortRestricted={onSortRestricted}
              onAdTypeRestricted={onAdTypeRestricted}
              onAiFilterRestricted={onAiFilterRestricted}
              guest={guest}
            />
          </div>
        </div>
      )}
      <div className="pb-2 pt-3 sm:px-5">
        {aiSearchLoading && (
          <div
            // pwa: installed phone app adds the live step, seconds and a progress bar.
            className="mb-3 flex items-center gap-3 rounded-2xl border border-[#7c3aed]/35 bg-theme-surface px-4 py-3 shadow-[0_10px_28px_rgba(0,0,0,0.16)] pwa:mx-3 pwa:flex-wrap pwa:gap-y-2.5"
            role="status"
            aria-live="polite"
          >
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#7c3aed]/15 text-[#6d28d9] dark:text-[#c4b5fd] pwa:h-10 pwa:w-10">
              <Sparkles size={16} className="hidden pwa:block animate-pulse" />
              <RefreshCw size={16} className="animate-spin pwa:hidden" />
            </span>
            <div className="min-w-0 pwa:flex-1">
              <p className="text-xs font-bold text-theme-text pwa:text-[14px]">
                AI is analyzing your request
              </p>
              <p className="mt-0.5 truncate text-[10px] text-theme-text-muted pwa:hidden">
                Reading your prompt and matching relevant ads
              </p>
              <p className="hidden pwa:block mt-0.5 truncate text-[12px] text-theme-text-muted">
                {aiLoadingStep}… <span className="tabular-nums">{aiElapsed}s</span>
              </p>
            </div>
            <span className="ml-auto flex gap-1" aria-hidden="true">
              {[0, 1, 2].map((dot) => (
                <span
                  key={dot}
                  className="h-1.5 w-1.5 rounded-full bg-[#7c3aed] animate-pulse"
                  style={{ animationDelay: `${dot * 180}ms` }}
                />
              ))}
            </span>
            <span className="hidden pwa:block basis-full h-1 overflow-hidden rounded-full bg-[#7c3aed]/15" aria-hidden="true">
              <span className="block h-full w-1/3 rounded-full bg-gradient-to-r from-[#6366f1] via-[#a855f7] to-[#4f46e5] animate-[pwaAiProgress_1.4s_ease-in-out_infinite]" />
            </span>
          </div>
        )}
        {!aiSearchLoading && (
          <AiSearchExplanation
            failureMessage={aiCapabilityMessage}
            summary={aiSearchSummary}
            note={aiSearchNote}
            suggestions={aiSearchSuggestions}
            onDismiss={onAiSearchPlanContextDismiss}
            onSuggestionSelect={onAiSuggestionSelect}
            onSuggestionsDismiss={onAiSuggestionsDismiss}
          />
        )}

        {/* Dynamic Filter Bar Wrapper. The AI notice floats directly under this
            block, over the results rather than pushing them down, and it stays put
            when the block collapses on scroll. */}
        <div className="relative">
          <div
            className={`transition-all duration-300 ease-in-out ${
              shouldCollapseHeader
                ? "max-h-0 opacity-0 invisible overflow-hidden pointer-events-none mb-0"
                : "max-h-[320px] opacity-100 visible mb-3"
            }`}
          >
            <AdFilterBar
              onSearch={onSearch}
              // passed through to AdFilterBar's Custom Keyword dialog
              onCustomKeywordSearch={onCustomKeywordSearch}
              pwaTrailing={isInstalledMobile ? (
                <>
                  {SHOW_TOTAL_ADS_COUNT && adsCount !== null && (
                    <span className="truncate whitespace-nowrap text-[12px] text-theme-text-muted">
                      <b className="text-[13px] font-bold text-theme-text">{adsCount}</b> ads
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={exportAdsToCSV}
                    disabled={!ads || ads.length === 0 || exportLoading}
                    aria-label="Export first 100 ads as CSV"
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-theme-border bg-theme-card text-theme-text disabled:opacity-40"
                  >
                    {exportLoading ? <RefreshCw size={15} className="animate-spin" /> : <FileDown size={16} />}
                  </button>
                </>
              ) : null}
              pwaHidePlatforms={isInstalledMobile}
              sdui={sdui}
              platformOptions={platformOptions}
              specificPlatforms={specificPlatforms}
              handleAllClick={handleAllClick}
              handlePlatformClick={handlePlatformClick}
              isAllActive={isAllActive}
              activeTab={activeTab}
              setActiveTab={setActiveTab}
              sortTabs={sortTabs}
              onDateChange={onDateChange}
              isFilterRestricted={isFilterRestricted}
              onDateRestricted={onDateRestricted}
              onSortRestricted={onSortRestricted}
              onAdTypeRestricted={onAdTypeRestricted}
              onAiFilterRestricted={onAiFilterRestricted}
              guest={guest}
            />
            <AiQuickFilters
              document={aiFiltersDoc}
              filterValues={filterValues}
              onApply={onAiQuickFilterApply || setAllFilters}
              aiPrompt={aiPrompt}
              activeQuickFilterId={aiQuickFilterId}
              onQuickFilterChange={onAiQuickFilterChange}
              isRestricted={
                !!guest?.isRestricted || !!isFilterRestricted?.("ai_meta")
              }
              onRestricted={onAiFilterRestricted}
              activePlatforms={activePlatforms}
              searchQuery={searchQuery}
              searchTerms={searchTerms}
              searchIn={searchIn}
              exactSearch={exactSearch}
              filterPlatformSupport={filterPlatformSupport}
            />
          </div>
          <AiSearchToast toast={aiToast} onDismiss={onAiToastDismiss} />
        </div>

        {/* Slot for the search crawl-status banner: on screens where it can't fit beside
            the platform tabs, App.jsx renders it here (in the page flow) so it pushes the
            Total Ads / applied-filter row down instead of covering it. Empty otherwise. */}
        <div data-search-banner-slot="" className="px-3" />

        {/* Row 2: Sort tabs */}
        {/* <div className="flex items-center gap-0.5 mb-6 px-3">
                {sortTabs.map(tab => {
                    const tabValue = tab.value ?? tab.label;
                    const tabLabel = tab.label ?? tab;
                    return (
                        <button
                            key={tabValue}
                            onClick={() => { setActiveTab(tabLabel); setSortBy(tabValue); }}
                            className={`px-2.5 py-1.5 rounded-lg text-[16px] font-black tracking-wider transition-all ${
                                activeTab === tabLabel ? 'bg-[#335296] text-white' : 'text-theme-text-secondary hover:text-theme-text hover:bg-theme-text/[0.04]'
                            }`}
                        >
                            {tabLabel}
                        </button>
                    );
                })}
            </div> */}
        {/* pwa: installed phone app — line 1 is "Total Ads" + Export, line 2 the
            filter chips in one sideways-scrolling row (they used to wrap into
            three ragged lines under an AI search). */}
        {/* pwa: count + Export live in the filter row; only the chip row is left here. */}
        <div className="flex flex-wrap items-start justify-between mt-3 gap-1 mb-2 px-3 pwa:mt-0 pwa:mb-0 pwa:items-center">
          <div className="px-3 py-1 flex flex-wrap items-center gap-2 max-w-full lg:max-w-[40%] xl:max-w-[50%] 2xl:max-w-[55%] max-h-[120px] 2xl:max-h-[150px] overflow-y-auto pwa:order-last pwa:basis-full pwa:gap-1.5 pwa:flex-nowrap pwa:overflow-x-auto pwa:overflow-y-hidden pwa:max-h-none pwa:px-1 pwa-scrollbar pwa:[&>*]:shrink-0 pwa:empty:hidden">
            {/* Installed phone app: a clear "Clear all" at the front of the
                chip row (replaces the header's red ✕ there). Same action as
                the empty state's "Clear all filters". */}
            {isInstalledMobile && chipGroups.length > 0 && !guest?.isRestricted && !guest?.isPublicLanding && (
              <button
                type="button"
                onClick={() => { if (onClearAll) onClearAll(); else sdui.clearAll?.(); }}
                className="inline-flex h-7 items-center gap-1 rounded-full border border-theme-border bg-theme-card px-2.5 text-[11px] font-semibold text-theme-text-secondary shadow-sm transition-transform active:scale-95"
              >
                <RotateCcw size={11} strokeWidth={2.4} />
                Clear all
              </button>
            )}
            {!isInstalledMobile && SHOW_TOTAL_ADS_COUNT && adsCount !== null && (
              <span className="text-[14px] font-bold whitespace-nowrap text-theme-text capitalize tracking-widest mr-1">
                {isAllActive || specificPlatforms.length > 1 ? "Total Ads" : activePlatformLabel}
                {`: ${adsCount}`}
              </span>
            )}

            {isAiSearchResult && chipGroups.length > 0 && (
              <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[#8b5cf6]/30 bg-[#8b5cf6]/10 px-2.5 py-1 text-[10px] font-extrabold uppercase tracking-[0.08em] text-theme-text pwa:h-7 pwa:py-0 pwa:px-2 pwa:text-[9.5px]">
                <Sparkles size={11} className="text-[#8b5cf6]" />
                Filters AI inferred
              </span>
            )}

            {(guest?.isRestricted || guest?.isPublicLanding) ? null : (showAllChips ? chipGroups : chipGroups.slice(0, 3)).map(
              (group, idx) => {
                if (group.type === "cluster") {
                  const parentValue = group.parent.value;
                  return (
                    <ChipCluster
                      key={`cluster-${group.clusterId}`}
                      parent={group.parent}
                      items={group.children}
                      isExpanded={expandedParent === group.clusterId}
                      onExpand={() => setExpandedParent(group.clusterId)}
                      onCollapse={() => setExpandedParent(null)}
                      onRemoveParent={() => {
                        const currentParents = Array.isArray(filterValues[group.parentKey])
                          ? filterValues[group.parentKey]
                          : [];
                        const currentChildren = Array.isArray(filterValues[group.childKey])
                          ? filterValues[group.childKey]
                          : [];
                        setFilter(
                          group.parentKey,
                          currentParents.filter((value) => value !== parentValue),
                        );
                        // Removing a parent also removes only that branch's
                        // leaves, without affecting selections in other parents.
                        setFilter(
                          group.childKey,
                          currentChildren.filter(
                            (value) => !group.leaves.some((leaf) => leaf.value === value),
                          ),
                        );
                      }}
                      onRemoveChild={(childValue) => {
                        // Mirror SchemaRenderer.handleChildChange: when the
                        // last leaf is removed, also remove its parent marker.
                        const currentChildren = Array.isArray(filterValues[group.childKey])
                          ? filterValues[group.childKey]
                          : [];
                        const nextChildren = currentChildren.filter((value) => value !== childValue);
                        setFilter(group.childKey, nextChildren);
                        const parentStillHasChild = group.leaves.some((leaf) =>
                          nextChildren.includes(leaf.value),
                        );
                        if (!parentStillHasChild) {
                          const currentParents = Array.isArray(filterValues[group.parentKey])
                            ? filterValues[group.parentKey]
                            : [];
                          setFilter(
                            group.parentKey,
                            currentParents.filter((value) => value !== parentValue),
                          );
                        }
                      }}
                    />
                  );
                }
                return (
                  <FilterChip
                    key={`${group.filterId}-${group.value}-${idx}`}
                    label={group.label}
                    onRemove={() => removeChip(group.filterId, group.value)}
                  />
                );
              },
            )}

            {chipGroups.length > 3 && (
              <button
                onClick={() => setShowAllChips(!showAllChips)}
                className="text-[10px] 2xl:text-xs text-white/50 hover:text-white/70 cursor-pointer transition-colors py-0.5 rounded-md ml-1"
              >
                {showAllChips ? "Show less" : `+${chipGroups.length - 3} more`}
              </button>
            )}
          </div>

          <div className="flex items-center flex-wrap gap-2 pwa:hidden">
            <div className={`transition-all duration-300 ease-in-out ${
              shouldCollapseHeader
                ? "max-h-0 opacity-0 invisible overflow-hidden pointer-events-none"
                : "max-h-[100px] opacity-100 visible"
            }`}>
              <button
                onClick={exportAdsToExcelWithImages}
                disabled={!ads || ads.length === 0 || !!excelExportProgress}
                title="Export first 100 ads to Excel with ad images"
                className="notranslate flex items-center gap-1.5 px-3 py-1.5 text-xs border border-white/10 2xl:text-[14px] bg-theme-card font-bold whitespace-nowrap transition-colors rounded-lg text-theme-text hover:text-[#6b99ff] disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {excelExportProgress ? <RefreshCw size={13} className="animate-spin" /> : <FileDown size={13} />}
                <span>
                  {excelExportProgress
                    ? excelExportProgress.total
                      ? `Fetching images… ${excelExportProgress.done}/${excelExportProgress.total}`
                      : "..."
                    : "Export_ads"}
                </span>
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Scrollable content area — disable scrolling when there's nothing to scroll
          through (empty / error states), so the infinite-scroll handler can't fire
          spurious page-bumps that cause flicker at high browser zoom levels. */}
      <div
        className={`px-5 pb-5 flex-1 ${isInstalledMobile ? "" : ads.length > 0 ? "overflow-y-auto" : "overflow-hidden"}`}
        ref={isInstalledMobile ? undefined : scrollRef}
      >
        {/* Error state */}
        {error && !aiSearchLoading && !loadingMore && (
          <div className="flex flex-col items-center justify-center py-32 gap-5">
            <div className="w-20 h-20 rounded-2xl bg-red-500/10 border border-red-500/20 flex items-center justify-center">
              <AlertTriangle size={36} className="text-red-400" />
            </div>
            <div className="text-center space-y-2">
              <h3 className="text-lg font-bold text-theme-text-muted">
                Something went wrong
              </h3>
              <p className="text-xs text-theme-text-muted max-w-sm leading-relaxed">
                {error}
              </p>
            </div>
            {onRetry && (
              <button
                onClick={onRetry}
                className="mt-2 px-5 py-2 rounded-lg bg-[#335296] hover:bg-[#3762c1] text-xs font-semibold text-white transition-all flex items-center gap-2"
              >
                <RefreshCw size={14} /> Try Again
              </button>
            )}
          </div>
        )}

        {/* Platform suggestion banner — pinned to top */}
        {!error &&
          !aiSearchLoading &&
          ads.length === 0 &&
          !loadingMore &&
          (() => {
            const metaAdsLibActive = !!(filterValues?.meta_ads_lib_filter || filterValues?.meta_ads_lib);
            const metaAdsLibPlatforms = ['facebook', 'instagram'];
            const isActiveFilterVal = (v) => {
              if (!v) return false;
              if (Array.isArray(v)) return v.length > 0 && !v.every(x => x === 'NA' || x === '' || x == null);
              return v !== 'NA' && v !== '';
            };
            const adBudgetActive = ['adBudget', 'avg_ad_budget', 'ad_budget', 'budget'].some(k => isActiveFilterVal(filterValues?.[k]));
            const adBudgetPlatforms = ['facebook', 'instagram', 'youtube'];
            // Platforms shown in the platform bar (SDUI navbar options). A platform
            // hidden there (e.g. AdMob switched off in SDUI admin) must not be
            // suggested here either, even if the backend still returns a count for it.
            const visiblePlatformValues = (platformOptions || [])
              .map((o) => String(o?.value ?? o?.label ?? '').toLowerCase())
              .filter(Boolean);
            const platformsWithAds =
              adsMeta && typeof adsMeta === "object"
                ? Object.entries(adsMeta)
                    .filter(([platform, count]) => {
                      if (count <= 0 || activePlatforms.includes(platform)) return false;
                      if (visiblePlatformValues.length > 0 && !visiblePlatformValues.includes(platform.toLowerCase())) return false;
                      if (metaAdsLibActive && !activePlatforms.some(p => metaAdsLibPlatforms.includes(p.toLowerCase()))) {
                        return metaAdsLibPlatforms.includes(platform.toLowerCase());
                      }
                      if (adBudgetActive && !adBudgetPlatforms.includes(platform.toLowerCase())) return false;
                      return true;
                    })
                    .map(([platform, count]) => ({ platform, count }))
                : [];
            if (platformsWithAds.length === 0) return null;
            return (
              <div className="mb-4 px-6 py-4 bg-[#131313] border border-[#222] rounded-xl flex items-center justify-between flex-wrap gap-3">
                <p className="text-xs text-theme-text-muted">
                  We have ads for this search in{" "}
                  <span className="text-[#6b99ff] font-semibold">
                    {platformsWithAds
                      .map(
                        (p) =>
                          p.platform.charAt(0).toUpperCase() +
                          p.platform.slice(1),
                      )
                      .join(", ")}
                  </span>
                  . Do you want to see them?
                </p>
                <div className="flex items-center gap-2 flex-wrap">
                  {platformsWithAds.map(({ platform, count }) => (
                    <button
                      key={platform}
                      onClick={() => {
                        if (
                          allowedPlatforms &&
                          allowedPlatforms.length > 0 &&
                          !allowedPlatforms.includes(platform)
                        ) {
                          onPlatformRestricted?.();
                          return;
                        }
                        setSpecificPlatforms([platform]);
                        setActivePlatforms([platform]);
                      }}
                      className="px-3 py-1.5 rounded-lg bg-[#335296]/10 border border-[#3759a3]/20 text-[11px] font-bold text-[#6b99ff] hover:bg-[#335296]/20 hover:border-[#3759a3]/40 transition-all"
                    >
                      {platform.charAt(0).toUpperCase() + platform.slice(1)}
                      {count > 0 && (
                        <span className="ml-1 text-theme-text-muted">
                          (
                          {count >= 1000
                            ? `${(count / 1000).toFixed(1)}K`
                            : count}
                          )
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              </div>
            );
          })()}

        {/* Low-volume network coverage note (PRD FR-11) — replaces the generic
            empty state below when every active platform is a known low-volume
            network, so the message explains the sparse coverage rather than
            implying the search terms were wrong. */}
        {!error && !aiSearchLoading && ads.length === 0 && !loadingMore && activePlatforms.length > 0 &&
          activePlatforms.every((p) => LOW_VOLUME_NETWORKS.includes(p.toLowerCase())) && (
          <div className="flex flex-col items-center justify-center py-32 gap-5">
            <div className="w-20 h-20 rounded-2xl bg-theme-surface border border-theme-border flex items-center justify-center">
              <Radar size={36} className="text-theme-text-muted" />
            </div>
            <div className="text-center space-y-2">
              <h3 className="text-lg font-bold text-theme-text-muted">
                Coverage on {activePlatforms.map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join(", ")} is still ramping up
              </h3>
              <p className="text-xs text-theme-text-muted max-w-sm leading-relaxed">
                These networks have lower ad volume on PowerAdSpy than Facebook or Google today. Try broadening your search terms or date range, or check another network for more results.
              </p>
            </div>
            <button
              onClick={() => {
                // AI searches have planned fallback tiers. Reuse those tiers so
                // broadening keeps the prompt and selected network context.
                if (onBroadenSearch) onBroadenSearch();
                else if (onClearAll) onClearAll();
                else if (sdui.clearAll) sdui.clearAll();
              }}
              className="mt-2 px-5 py-2 rounded-lg bg-theme-surface border border-theme-border text-xs font-semibold text-theme-text-muted hover:text-theme-text hover:border-theme-text-muted transition-all"
            >
              Broaden search
            </button>
          </div>
        )}

        {/* Empty state (generic) */}
        {!error && !aiSearchLoading && ads.length === 0 && !loadingMore &&
          !(activePlatforms.length > 0 && activePlatforms.every((p) => LOW_VOLUME_NETWORKS.includes(p.toLowerCase()))) && (
          <div className="flex flex-col items-center justify-center py-32 gap-5">
            <div className="w-20 h-20 rounded-2xl bg-theme-surface border border-theme-border flex items-center justify-center">
              <SearchX size={36} className="text-theme-text-muted" />
            </div>
            <div className="text-center space-y-2">
              <h3 className="text-lg font-bold text-theme-text-muted">
                No ads found
              </h3>
              <p className="text-xs text-theme-text-muted max-w-sm leading-relaxed">
                Try adjusting your filters, changing the platform, or searching
                with different keywords.
              </p>
            </div>
            {/* Reuse DS-planned fallback tiers; never invent a broader query here. */}
            {onBroadenSearch && String(aiPrompt || "").trim() && (
              <button
                onClick={onBroadenSearch}
                className="mt-2 px-5 py-2 rounded-lg bg-[#8b5cf6]/10 border border-[#8b5cf6]/30 text-xs font-semibold text-[#8b5cf6] hover:bg-[#8b5cf6]/20 hover:border-[#8b5cf6]/50 transition-all"
              >
                Broaden search
              </button>
            )}
            <button
              onClick={() => {
                if (onClearAll) onClearAll();
                else if (sdui.clearAll) sdui.clearAll();
              }}
              className="mt-2 px-5 py-2 rounded-lg bg-theme-surface border border-theme-border text-xs font-semibold text-theme-text-muted hover:text-theme-text hover:border-theme-text-muted transition-all"
            >
              Clear all filters
            </button>
          </div>
        )}

        {/* Hidden ads notice — removed per product decision */}
        {/* {hiddenCount > 0 && ads.length > 0 && isSearchActive && (
          <div className="flex items-center gap-2 px-3 py-2 mb-2 rounded-lg bg-amber-500/10 border border-amber-500/20 text-amber-400 text-xs">
            <EyeOff size={13} className="shrink-0" />
            <span>
              {hiddenCount} ad{hiddenCount > 1 ? 's are' : ' is'} hidden from these results.{' '}
              <button
                onClick={() => window.location.href = '/saved'}
                className="underline underline-offset-2 hover:text-amber-300 transition-colors"
              >
                Manage hidden ads
              </button>
            </span>
          </div>
        )} */}

        {/* Masonry Grid — in the installed phone app the stale cards give way to
            shimmer placeholders while an AI search runs. */}
        {ads.length > 0 && !isPwaAiLoading && (
          <Masonry
            key={`${activePlatforms.join(",")}-${activeTab}`}
            items={masonryItems}
            ease="power3.out"
            duration={0.6}
            stagger={0.05}
            animateFrom="bottom"
            scaleOnHover={false}
            blurToFocus={false}
            columnConfig={
              previewMode ? { values: [3, 3, 2, 1], default: 1 } : null
            }
            gap={6}
            autoHeight={!previewMode}
            measuredHeights={measuredHeights}
            onItemMeasure={handleItemMeasure}
            onVisualOrderChange={handleVisualOrderChange}
            // Do not fade freshly returned AI-filtered results from transparent
            // to opaque; the analysis/banner state already communicates loading
            // and cards should be readable as soon as the response arrives.
            animateNewItems={!isAiFilteredResult}
            loading={loadingMore && ads.length > 0}
            renderItem={(item) =>
              previewMode ? (
                <div
                  className="h-full cursor-pointer overflow-hidden"
                  onClick={() => handleCardClick(item)}
                >
                  <OriginalPreview ad={item} fillWidth />
                </div>
              ) : (
                <MasonryCard
                  ad={item}
                  isAiFilteredResult={isAiFilteredResult}
                  sduiConfig={sdui.config}
                  isFavourite={favouriteAdIds.has(`${(item.network || '').toLowerCase()}:${String(item.adId || item.id || '').trim()}`)}
                  onToggleFavourite={onToggleFavourite}
                  onSearch={onSearch}
                  onOpenAdvertiserProfile={onOpenAdvertiserProfile}
                  onOpenKeywordExplorer={onOpenKeywordExplorer}
                  onClick={handleCardClick}
                  onHideAd={onHideAd}
                  onHideAdvertiser={onHideAdvertiser}
                  onRecreate={onRecreate}
                  guest={guest}
                />
              )
            }
          />
        )}

        {/* Skeleton loader — shown when loading with no existing ads */}
        {((loadingMore && ads.length === 0) || isPwaAiLoading) && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5 gap-4">
            {Array.from({ length: isPwaAiLoading ? 3 : 10 }).map((_, i) => (
              <div
                key={`skeleton-${i}`}
                className="flex flex-col bg-theme-card rounded-xl border border-theme-border overflow-hidden"
              >
                <div
                  className="masonry-shimmer-line"
                  style={{
                    height: [200, 260, 180, 300, 240][i % 5],
                    borderRadius: 0,
                  }}
                />
                <div className="p-2.5 flex flex-col gap-2">
                  <div className="flex items-center gap-1.5">
                    <div className="masonry-shimmer-line w-4 h-4 !rounded-full" />
                    <div className="masonry-shimmer-line h-2 w-16" />
                  </div>
                  <div className="masonry-shimmer-line h-2.5 w-full" />
                  <div className="masonry-shimmer-line h-2.5 w-3/4" />
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Infinite scroll indicator */}
        <div className="flex items-center justify-center mt-6 pb-2">
          {!hasMore && ads.length > 0 && !isLanding && (
            (guest?.isRestricted || guest?.isPublicLanding) ? (
              <span className="text-[13px] font-semibold text-theme-text-muted">
                Please login to view more ads
              </span>
            ) : (
              <span className="text-[11px] text-theme-text-muted">No more ads</span>
            )
          )}
          {!hasMore && ads.length > 0 && guest?.advertiserLanding && guest?.isRestricted && (
            <GuestLimitTrigger
              popupOpen={!!guest?.showLoginPopup}
              onVisible={() => guest?.showGuestWarning?.("Please login to see more ads")}
            />
          )}
        </div>

        {/* Ad Detail Modal — shown on card click */}
        <AdDetailModal
          ad={selectedAd}
          isAiFilteredResult={isAiFilteredResult}
          sduiConfig={sdui.config}
          onClose={() => { setSelectedAd(null); onAdDetailClose?.(); }}
          isFavourite={
            selectedAd
              ? favouriteAdIds.has(`${(selectedAd.network || '').toLowerCase()}:${String(selectedAd.adId || selectedAd.id || '').trim()}`)
              : false
          }
          onToggleFavourite={onToggleFavourite}
          onRecreate={onRecreate}
          onAnalytics={(ad) =>
            onAnalyticsAd?.(ad, {
              items: masonryItems,
              visualOrder: [...dashboardVisualOrderRef.current],
            })
          }
          analyticsAllowed={analyticsAllowed}
          onSearch={onSearch}
          onHideAd={onHideAd}
          onHideAdvertiser={onHideAdvertiser}
          guest={guest}
          onPrev={() => {
            if (selectedAdNavigation.previous) {
              handleCardClick(selectedAdNavigation.previous);
            }
          }}
          onNext={() => {
            if (selectedAdNavigation.next) {
              handleCardClick(selectedAdNavigation.next);
            }
          }}
          hasPrev={Boolean(selectedAdNavigation.previous)}
          hasNext={Boolean(selectedAdNavigation.next)}
        />

        {/* Scroll to Top Arrow */}
        <button
          onClick={() => {
            if (scrollRef.current) {
              scrollRef.current.scrollTo({ top: 0, behavior: "smooth" });
            }
          }}
          // pwa: smaller and tucked into the corner on phones, so it covers less of a card.
          className={`absolute bottom-24 right-6 w-[55px] h-[55px] pwa:fixed pwa:bottom-[calc(68px+env(safe-area-inset-bottom))] pwa:right-3 pwa:w-11 pwa:h-11 pwa:bg-white/90 flex items-center justify-center rounded-full bg-white border-theme-border text-[#335296] shadow-lg hover:bg-theme-surface/80 hover:border-theme-text-muted transition-all duration-300 z-40 ${
            showScrollTop
              ? "opacity-100 visible translate-y-0"
              : "opacity-0 invisible translate-y-4"
          }`}
        >
          <ArrowUp className="size-6.5" strokeWidth={2.5} />
        </button>
      </div>
    </div>
  );
};

export default AdGrid;
