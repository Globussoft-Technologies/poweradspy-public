import React, { useState, useMemo, useRef, useEffect, useCallback } from "react";
import { flushSync } from "react-dom";
import {
  Menu,
  ChevronDown,
  X,
  LogOut,
  ArrowUp,
  ArrowLeft,
  Share2,
  Check,
  LogIn,
  Heart,
  User,
  MessageCircle,
  CalendarCheck,
  UserPlus,
  Maximize2,
  Minimize2,
  Bell,
  Globe,
  ArrowLeftRight,
  Sparkles,
  Loader2,
  ArrowUpRight,
  Sparkle,
  Plus,
  Search,
  UserRoundCog,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { useLocation } from "react-router-dom";
import { createDashboardShare, buildSearchPayload, trackEvent } from "../../services/api";
import AutocompleteFilter from "../filters/AutocompleteFilter";
import { useTheme, THEMES } from "../../hooks/useTheme";
import { isInstalledMobileNow } from "../../hooks/useInstalledMobile";
import { InstallIconButton } from "./InstallAppPrompt";
import { useAuth, disableEnvAuthFallback } from "../../hooks/useAuth";
import powerAdSpyLogo from "../../assets/poweradspy-logo.webp";
import whatsappLogo from "../../assets/whatsapp.png";
import PlatformTab from "../shared/PlatformTab";
import AdFilterBar from "../ads/AdFilterBar";
import { useNotifications } from "../../hooks/useNotifications";
import { useImageGenNotifications } from "../../hooks/useImageGenNotifications";
import { getNetworkContext, trackAdAction, trackProductEvent } from "../../utils/googleAnalytics"; // trackProductEvent: profile-menu GA4 clicks
import NotificationPopup from "./NotificationPopup";
import CreditsDropdown from "./CreditsDropdown";
import { useImageGenCredits } from "../../hooks/useImageGenCredits";
import { PLATFORMS } from "../../constants";
import { AnimatedThemeToggler } from "../ui/animated-theme-toggler";
import {
  AI_SEARCH_PROMPT_DEFINITIONS,
  AI_SEARCH_PROMPTS,
  getAiSearchPromptSelection,
} from "../../utils/aiSearchPrompts";

const LANGUAGES = [
  { code: "en", label: "English", flag: "🇺🇸" },
  { code: "ar", label: "عربى", flag: "🇸🇦" },
  { code: "fr", label: "Français", flag: "🇫🇷" },
  { code: "pt", label: "Português", flag: "🇧🇷" },
];

// Keep the first-use suggestions local to the search UI so choosing one uses
// the same AI search path as a prompt typed by the user.
export { AI_SEARCH_PROMPTS };

// Programmatically trigger Google Translate widget for full-page translation.
// Retries up to 10 times (3 s total) to handle async widget initialization.
const triggerGoogleTranslate = (langCode) => {
  if (langCode === "en") {
    // Google Translate modifies DOM text nodes directly — the only reliable
    // way to fully restore original English is to reload the page.
    const exp = "expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/";
    const hostname = window.location.hostname;
    // Clear on current domain and all parent domain levels.
    // On subdomains (e.g. dev.example.com) Google Translate sets googtrans on
    // the parent (.example.com), so we must clear every ancestor level too.
    const parts = hostname.split(".");
    const domainVariants = [hostname, `.${hostname}`];
    for (let i = 1; i < parts.length; i++) {
      const parent = parts.slice(i).join(".");
      domainVariants.push(parent, `.${parent}`);
    }
    document.cookie = `googtrans=; ${exp}`;
    domainVariants.forEach((d) => {
      document.cookie = `googtrans=; ${exp}; domain=${d}`;
    });
    window.location.reload();
    return;
  }
  const tryTrigger = (attempts = 0) => {
    const select = document.querySelector(".goog-te-combo");
    if (select) {
      select.value = langCode;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    } else if (attempts < 15) {
      setTimeout(() => tryTrigger(attempts + 1), 300);
    }
  };
  tryTrigger();
};

/**
 * Header — SDUI-driven searchbar + navbar.
 */
const Header = ({
  isSidebarOpen,
  setIsSidebarOpen,
  searchQuery,
  searchTerms = null,
  aiPrompt = "",
  setSearchQuery,
  searchIn,
  setSearchIn,
  exactSearch,
  setExactSearch,
  showExactSearchToggle = false,
  onProjectSearchEnd,
  sdui,
  activePage = "ads",
  isLanding = false,
  isScrolled = false,
  // Props for AdFilterBar
  platformOptions = [],
  allowedPlatforms = null,
  specificPlatforms = [],
  handleAllClick,
  handlePlatformClick,
  isAllActive,
  activeTab,
  setActiveTab,
  sortTabs = [],
  showMoreTabs,
  setShowMoreTabs,
  moreTabsRef,
  sortBtnRef,
  handleSortMouseEnter,
  showSortTip,
  sortTipPos,
  setShowSortTip,
  onDateChange,
  onDateRestricted,
  onSortRestricted,
  onAdTypeRestricted,
  isFilterRestricted,
  onAiFilterRestricted,
  guest,
  showOnlyFavourites = false,
  onShowFavourites,
  onShowProfilePage,
  onShowMySpacePage,
  onOpenMySpaceImage,
  onRecreateFromNotification,
  onNotificationSearch,
  onUpgradeClick,
  onSearch,
  // Bumped by App when a keyword search starts outside the header (Custom Keyword dialog);
  // the header then leaves Ask AI mode so the bar shows that keyword.
  normalSearchRequest = 0,
  onAiSearch,
  onExitAiSearch,
  onClearAiSearch,
  // Installed phone app: logo tap → Ads Library (App passes it only there).
  onLogoClick,
  onAiModeChange,
  aiSearchAvailable = false,
  aiSearchChecked = false,
  aiSearchLoading = false,
  onAiSuggestionsDismiss,
  onCancelAiSearch,
  onNotifOpenChange,
  onCreditsOpenChange,
  onSearchDropdownOpenChange,
}) => {
  const { config } = sdui;
  const location = useLocation();
  const { user, logout } = useAuth();
  const { theme = "light" } = useTheme() || {};
  const { t, i18n } = useTranslation();
  const aiSearchIdleClass =
    theme === "light"
      ? "h-[46px] rounded-[23px] border border-[#dfe2ee] bg-theme-card focus-within:border-[#c7cbf5]"
      : "h-[46px] rounded-[23px] border border-theme-border bg-theme-card focus-within:border-[#7c3aed]/70";
  const [searchTypeOpen, setSearchTypeOpen] = useState(false);
  const [showAiPrompts, setShowAiPrompts] = useState(false);
  // AI search mode — free-form prompt instead of keyword/advertiser/domain.
  // Persisted to sessionStorage so it survives the full page reload the English
  // language switch performs (Google Translate reset), matching the no-reload
  // behaviour of the other languages.
  const [aiMode, setAiMode] = useState(() => {
    // A committed normal search must win over the AI-first default on reload;
    // otherwise the persisted results disappear behind an empty AI prompt.
    const hasActiveAiPrompt = Boolean(aiPrompt?.trim());
    const hasCommittedNormalSearch = Boolean(searchQuery?.trim()) && !hasActiveAiPrompt;
    if (hasCommittedNormalSearch) return false;
    // Deep link (?keyword= / ?advertiser= / ?domain=, e.g. a push notification's
    // "Open"): App.jsx runs that normal search on mount, so don't start in AI mode.
    try {
      const p = new URLSearchParams(window.location.search);
      if (p.get("keyword") || p.get("advertiser") || p.get("domain")) return false;
    } catch { /* ignore */ }
    try { return sessionStorage.getItem("ai_search_mode") !== "0"; } catch { return true; }
  });
  useEffect(() => {
    try {
      if (aiMode) sessionStorage.setItem("ai_search_mode", "1");
      else sessionStorage.removeItem("ai_search_mode");
    } catch { /* storage unavailable — non-fatal */ }
  }, [aiMode]);
  // Let the parent know the moment "Ask AI" is toggled (before any prompt is
  // submitted) so it can hide the crawl-status banner right away.
  useEffect(() => {
    onAiModeChange?.(aiMode);
  }, [aiMode, onAiModeChange]);
  // Drop AI mode only once a health check has COMPLETED and reports unavailable —
  // never during the initial "not checked yet" window, or a restored aiMode would
  // be wiped on every reload before the first poll returns.
  useEffect(() => {
    if (!aiSearchChecked || aiSearchAvailable || !aiMode) return;

    // A health fallback is a real mode exit, not just a visual toggle. Clear
    // the AI prompt/results first so Keyword mode cannot display AI state.
    setLocalQuery("");
    onExitAiSearch?.();
    setAiMode(false);
  }, [aiSearchChecked, aiSearchAvailable, aiMode, onExitAiSearch]);
  const [shareCopied, setShareCopied] = useState(false);
  const [shareLoading, setShareLoading] = useState(false);
  const [langOpen, setLangOpen] = useState(false);
  const langRef = useRef(null);

  // Local input state — standard search mirrors the committed Redux query,
  // while Ask AI mirrors the user's raw prompt so DS payload rewrites never
  // leak back into the visible prompt box.
  const [localQuery, setLocalQuery] = useState(
    aiMode ? (aiPrompt || "") : (searchQuery || "")
  );
  // The clear icon emits both onChange("") and onClear. Avoid running the
  // state-reset callback twice while still handling backspace/select-all.
  const aiClearHandledRef = useRef(false);
  // Selecting AI from the mode menu is intentional even if the previous
  // normal search was an advertiser/domain search.
  const preserveAiModeRef = useRef(false);
  // Track the committed normal-search state so persisted advertiser/domain
  // mode on an empty search is not mistaken for a new drill-down on mount.
  const previousSearchStateRef = useRef({
    searchIn: searchIn || "keyword",
    searchQuery: searchQuery || "",
  });
  // When a category is selected we clear Redux searchQuery (category-only search)
  // but must NOT wipe the visible input — this ref suppresses that one sync.
  const skipQuerySyncRef = useRef(false);
  useEffect(() => {
    if (skipQuerySyncRef.current) { skipQuerySyncRef.current = false; return; }
    const currentSearchIn = searchIn || "keyword";
    const currentSearchQuery = searchQuery || "";
    const previous = previousSearchStateRef.current;
    const externalNormalSearch =
      !aiPrompt &&
      currentSearchIn !== "keyword" &&
      !preserveAiModeRef.current &&
      (previous.searchIn !== currentSearchIn || previous.searchQuery !== currentSearchQuery);
    setLocalQuery(aiMode && !externalNormalSearch ? (aiPrompt || "") : currentSearchQuery);
  }, [aiMode, aiPrompt, searchIn, searchQuery]);

  // "Search precisely": the backend treats a keyword containing double quotes
  // as an exact phrase match, so exact mode only wraps the text in quotes.
  // It is local UI state — it must NOT flip Redux exactSearch (exact_search
  // stays 0; the quotes alone drive the precise match).
  const [preciseSearch, setPreciseSearch] = useState(false);
  const stripQuotes = (val) => String(val || "").replace(/"/g, "").trim();
  const toExactQuery = (val, exact) => {
    const clean = stripQuotes(val);
    if (!clean) return "";
    return exact ? `"${clean}"` : clean;
  };
  // Clearing the box drops precise mode so later searches are not silently
  // quoted, and ends a project-originated search.
  const endProjectSearch = () => {
    setPreciseSearch(false);
    if (!showExactSearchToggle) return;
    onProjectSearchEnd?.();
  };
  const handleExactSearchToggle = (checked) => {
    setPreciseSearch(checked);
    if (exactSearch) setExactSearch?.(false);
    const next = toExactQuery(localQuery, checked);
    if (!next) return;
    setLocalQuery(next);
    onSearch?.(next, localSearchIn);
  };

  // Local search type — only syncs to Redux on submit
  const [localSearchIn, setLocalSearchIn] = useState(searchIn || "keyword");
  // Precise search: always for keyword; for advertiser only on project searches.
  const preciseSearchAllowed =
    localSearchIn === "keyword" ||
    (showExactSearchToggle && localSearchIn === "advertiser");
  useEffect(() => {
    setLocalSearchIn(searchIn || "keyword");
  }, [searchIn]);

  // Card and intelligence drill-downs can commit a normal advertiser/domain
  // search without going through this header's mode menu. Leave AI mode when
  // that external search is committed, but keep AI mode for a live AI prompt.
  useEffect(() => {
    const currentSearchIn = searchIn || "keyword";
    const currentSearchQuery = searchQuery || "";
    const previous = previousSearchStateRef.current;
    const externalNormalSearch =
      !aiPrompt &&
      currentSearchIn !== "keyword" &&
      (previous.searchIn !== currentSearchIn || previous.searchQuery !== currentSearchQuery);
    previousSearchStateRef.current = {
      searchIn: currentSearchIn,
      searchQuery: currentSearchQuery,
    };
    if (preserveAiModeRef.current) {
      preserveAiModeRef.current = false;
      return;
    }
    if (aiMode && externalNormalSearch) setAiMode(false);
  }, [aiMode, aiPrompt, searchIn, searchQuery]);

  // Custom Keyword dialog search (keyword type, which the drill-down check above skips):
  // leave Ask AI mode; the query-sync effect above then shows the committed keyword.
  useEffect(() => {
    if (normalSearchRequest > 0) setAiMode(false); // 0 = initial value, no search yet
  }, [normalSearchRequest]); // runs each time App bumps the counter

  const isGuestMode = !!guest?.isRestricted; // true only for non-logged-in guests
  const [switchingToOldPAS, setSwitchingToOldPAS] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  // Notifications
  const { notifications, allNotifications, unreadCount, newNotifications, markAllRead } = useNotifications();
  // AI Recreate job-completion notifications — a separate feed, merged into
  // the same bell UI (badge count + list) without touching the keyword/
  // advertiser/domain system above.
  const {
    items: imageGenNotifs,
    unreadCount: imageGenUnreadCount,
    newItems: newImageGenNotifs,
    loadMore: loadMoreImageGenNotifs,
    hasMore: hasMoreImageGenNotifs,
    loadingMore: loadingMoreImageGenNotifs,
    markRead: markImageGenRead,
    markAllRead: markImageGenAllRead,
  } = useImageGenNotifications();
  const [notifOpen, setNotifOpen] = useState(false);
  const notifRef = useRef(null);
  const notifButtonRef = useRef(null);

  // AI Recreate credits (screen 2's header dropdown)
  const [creditsOpen, setCreditsOpen] = useState(false);
  const creditsButtonRef = useRef(null);
  // imageGenEnabled = config imageGen.enabled + allowedUserIds for this user;
  // false hides the credits pill and the Profile menu item entirely.
  const { balance: imageGenBalance, enabled: imageGenEnabled } = useImageGenCredits();
  // Report open/close to the parent so it can shrink the crawl-status banner's width
  // while the notifications dropdown is open — the dropdown sits to the left of the bell
  // and the banner is centered further left still, so at full width they can overlap.
  useEffect(() => {
    onNotifOpenChange?.(notifOpen);
  }, [notifOpen, onNotifOpenChange]);
  // Same for the credits dropdown — it's anchored bottom-end to the credits pill and
  // is w-80 (320px) wide, so its left edge is the pill's right edge minus 320px. The
  // banner stops just short of that edge while the dropdown is open.
  useEffect(() => {
    const pillRight = creditsButtonRef.current?.getBoundingClientRect().right;
    onCreditsOpenChange?.(
      creditsOpen,
      creditsOpen && pillRight != null ? pillRight - 320 : null,
    );
  }, [creditsOpen, onCreditsOpenChange]);

  // The search suggestions/categories dropdown (rendered inside AutocompleteFilter)
  // is exactly as wide as this box — reporting its live right edge (rather than a
  // guessed percentage/offset) lets the crawl-status banner in App start precisely
  // where the dropdown ends, at any sidebar/window width, instead of drifting into
  // a gap or an overlap as the layout changes.
  const searchBarBoxRef = useRef(null);
  const [searchDropdownOpenLocal, setSearchDropdownOpenLocal] = useState(false);
  const reportSearchDropdownState = useCallback((isOpen) => {
    setSearchDropdownOpenLocal(isOpen);
    const rect = isOpen ? searchBarBoxRef.current?.getBoundingClientRect() : null;
    onSearchDropdownOpenChange?.(isOpen, rect ? rect.right : null);
  }, [onSearchDropdownOpenChange]);
  // Re-measure on resize while it's open — the dropdown stays open across a resize,
  // but a one-time measurement taken only when it opened would go stale.
  useEffect(() => {
    if (!searchDropdownOpenLocal) return;
    const handleResize = () => {
      const rect = searchBarBoxRef.current?.getBoundingClientRect();
      onSearchDropdownOpenChange?.(true, rect ? rect.right : null);
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, [searchDropdownOpenLocal, onSearchDropdownOpenChange]);

  // Keep the prompt suggestions opt-in so they do not cover the feed while the
  // user is browsing; the panel is opened by interacting with the AI input.
  useEffect(() => {
    if (!showAiPrompts) return;
    const handlePromptOutside = (event) => {
      if (searchBarBoxRef.current && !searchBarBoxRef.current.contains(event.target)) {
        setShowAiPrompts(false);
      }
    };
    document.addEventListener("mousedown", handlePromptOutside);
    return () => document.removeEventListener("mousedown", handlePromptOutside);
  }, [showAiPrompts]);

  useEffect(() => {
    if (!aiMode || aiSearchLoading || localQuery.trim()) setShowAiPrompts(false);
  }, [aiMode, aiSearchLoading, localQuery]);

  // Click a notification → search its term on its network. The bell's type is 0=keyword,
  // 1=advertiser, 2=domain; map it to the search-in value. onSearch is App's handleSearch,
  // whose 3rd arg selects the platform (same path the "advertiser click on an ad" uses), so
  // this sets query + type + network and fires the search in one shot.
  const handleNotificationClick = (notif) => {
    const TYPE_TO_SEARCHIN = { 0: "keyword", 1: "advertiser", 2: "domain" };
    const searchType = TYPE_TO_SEARCHIN[notif?.type] || "keyword";
    const term = notif?.keyword || "";
    if (!term) return;

    // A notification is an explicit normal-search navigation. Leave AI mode
    // before submitting it so the active prompt cannot overwrite the query or
    // hide the notification results behind the AI result state.
    if (aiMode || aiPrompt?.trim()) {
      preserveAiModeRef.current = false;
      setAiMode(false);
      onExitAiSearch?.();
    }
    setLocalSearchIn(searchType);
    setLocalQuery(term);
    // onNotificationSearch (App) = same search + switch to the Ads Library when the
    // click comes from another page (Projects, Market Trends, Saved, MySpace, ...).
    // Falls back to plain onSearch if the parent doesn't pass it.
    if (onNotificationSearch) onNotificationSearch(term, searchType, notif.network);
    else if (onSearch) onSearch(term, searchType, notif.network);
    setNotifOpen(false);
  };

  // Auto-toast only for freshly-arrived notifications (deduped in the hook), so it
  // never re-fires for ones already in the bell or on reload.
  const [autoToast, setAutoToast] = useState(null);

  useEffect(() => {
    if (newNotifications.length > 0) {
      const latest = newNotifications[0];
      setAutoToast({
        id: Date.now(),
        keyword: latest.keyword || latest.advertiser || latest.domain || "your search",
        type: latest.type,
      });
      // Auto hide after 5s
      const t = setTimeout(() => setAutoToast(null), 5000);
      return () => clearTimeout(t);
    }
  }, [newNotifications]);

  useEffect(() => {
    if (!newImageGenNotifs.length) return undefined;
    const latest = newImageGenNotifs[0];
    setAutoToast({ id: Date.now(), kind: 'imagegen', notification: latest });
    const timer = setTimeout(() => setAutoToast(null), 6000);
    return () => clearTimeout(timer);
  }, [newImageGenNotifs]);

  useEffect(() => {
    const onFsChange = () => setIsFullscreen(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", onFsChange);
    return () => document.removeEventListener("fullscreenchange", onFsChange);
  }, []);

  // Close language dropdown on outside click
  useEffect(() => {
    if (!langOpen) return;
    const handler = (e) => {
      if (langRef.current && !langRef.current.contains(e.target)) setLangOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [langOpen]);

  // Sync lang attribute only — intentionally NOT setting dir=rtl
  // because the existing layout is LTR-only and would break with full RTL flip
  useEffect(() => {
    document.documentElement.lang = i18n.language.split("-")[0];
  }, [i18n.language]);

  // Close credits popup on route change (e.g. "Go to MySpace" inside it navigates away)
  useEffect(() => {
    setCreditsOpen(false);
  }, [location.pathname]);

  const toggleFullscreen = () => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen();
    } else {
      document.exitFullscreen();
    }
  };

  // Reset the "switching" state if the user returns via browser back (bfcache).
  // Otherwise the button stays disabled with cursor:wait forever.
  useEffect(() => {
    const onPageShow = (e) => {
      if (e.persisted) setSwitchingToOldPAS(false);
    };
    window.addEventListener('pageshow', onPageShow);
    return () => window.removeEventListener('pageshow', onPageShow);
  }, []);

  const handleSwitchToOldPAS = async () => {
    if (switchingToOldPAS) return;
    const username =
      user?.username ||
      user?.login ||
      user?.login_name ||
      user?.name ||
      (user?.email ? user.email.split('@')[0] : '');
    if (!username) {
      console.warn('Switch to Old PAS: no username found on user', user);
      return;
    }
    setSwitchingToOldPAS(true);

    // Prefer IP cached by search API (meta.clientIp). Fallback: fetch + cache.
    let ip = '';
    try { ip = localStorage.getItem('clientIP') || ''; } catch {}
    if (!ip) {
      try {
        const res = await fetch('https://api.ipify.org?format=json');
        const data = await res.json();
        ip = data?.ip || '';
        if (ip) { try { localStorage.setItem('clientIP', ip); } catch {} }
      } catch {
        // ignore — redirect without IP
      }
    }

    const encoded = btoa(username);
    const base = (import.meta.env.VITE_SHARE_URL || '').replace(/\/+$/, '');

    const url = `${base}/facebook/loginpage/${encoded}?switch=1${ip ? `&ip=${encodeURIComponent(ip)}` : ''}`;
    window.location.href = url;
  };

  const handleShareDashboard = async () => {
    if (shareLoading) return;
    setShareLoading(true);
    try {
      // Capture current UI state
      const uiState = {
        searchQuery: searchQuery || "",
        searchIn: searchIn || "keyword",
        exactSearch: exactSearch || false,
        filterValues: sdui.filterValues || {},
        activePlatforms: sdui.activePlatforms || [],
        specificPlatforms: specificPlatforms || [],
        sortBy: sdui.sortBy || "newest",
        activeTab: activeTab || "Newest",
      };

      // Build the same search payload that fetchAds would send
      const searchPayload = buildSearchPayload({
        ...sdui.filterValues,
        activePlatforms: sdui.effectivePlatforms,
        activePlatform: sdui.effectivePlatforms?.[0] || "facebook",
        searchQuery: searchQuery || "",
        searchTerms,
        searchIn: searchIn || "keyword",
        exactSearch: exactSearch || false,
        selCategories: sdui.selCategories,
        selCountries: sdui.selCountries,
        sortBy: sdui.sortBy,
        skip: 0,
      });

      const result = await createDashboardShare({ uiState, searchPayload });
      const url = `${window.location.origin}/guest/${result.token}`;
      await navigator.clipboard.writeText(url);
      const networkContext = getNetworkContext(specificPlatforms || []);
      trackAdAction('share_option', {
        entry_point: 'header',
        feature_name: 'dashboard_sharing',
        ...networkContext,
        platform: networkContext.network,
        request_context: 'ad_open',
      });
      setShareCopied(true);
      setTimeout(() => setShareCopied(false), 2000);
      trackEvent('shareAd', {
        network: sdui.activePlatforms?.[0] ?? 'NA',
        guest_page_url: url,
      });
    } catch (err) {
      console.error("Failed to share dashboard:", err);
    } finally {
      setShareLoading(false);
    }
  };
  // In the installed phone app the header keeps logo/bell/profile visible and
  // search opens from its icon, instead of the overlay covering them on load.
  // Set when the installed-app search bar is tapped: the bar's top edge, so the
  // open search (input + mode chips) drops in right where the bar was
  // (null = classic full-screen overlay).
  const [pwaSearchAnchor, setPwaSearchAnchor] = useState(null);
  const [isSearchOpenMobile, setIsSearchOpenMobile] = useState(
    window.innerWidth < 768 && !isInstalledMobileNow(),
  );
  const isPwaSearchOpen = isSearchOpenMobile && !!pwaSearchAnchor;
  const closeMobileSearch = () => {
    // Installed app: drop focus too, so the phone keyboard closes with it.
    if (pwaSearchAnchor) document.activeElement?.blur?.();
    setIsSearchOpenMobile(false);
    setPwaSearchAnchor(null);
  };
  // index.css hides the installed app's bottom nav while search is open.
  useEffect(() => {
    document.body.classList.toggle("pwa-search-open", isPwaSearchOpen);
    return () => document.body.classList.remove("pwa-search-open");
  }, [isPwaSearchOpen]);
  const searchTypeRef = useRef(null);

  useEffect(() => {
    const handleClickOutside = (e) => {
      if (!searchTypeRef.current) return;
      // Google Translate may wrap text in <font> elements that become e.target.
      // Walk up the DOM from e.target to check if any ancestor is our container.
      const clickedInside =
        searchTypeRef.current.contains(e.target) ||
        e.target.closest?.('[data-search-type-ref]') !== null;
      if (!clickedInside) setSearchTypeOpen(false);
    };
    if (searchTypeOpen)
      document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [searchTypeOpen]);

  // Extract searchbar documents
  const searchInputDoc = config?.searchbar?.find(
    (d) => d._id === "search_input",
  );
  const searchTypeDoc = config?.searchbar?.find((d) => d._id === "search_type");

  // Get search input filter config (autocomplete)
  const searchFilter = searchInputDoc?.filters?.[0];
  const normalSearchPlaceholder = {
    keyword: t("search_keyword_placeholder", "Search by keyword..."),
    advertiser: t("search_advertiser_placeholder", "Search by advertiser..."),
    domain: t("search_domain_placeholder", "Search by domain..."),
  }[localSearchIn] || searchFilter?.placeholder || t("search_placeholder");

  // Fallback suggestion sources
  const defaultSuggestionSources = [
    {
      _id: "word_suggest",
      rank: 1,
      label: "Suggestions",
      method: "GET",
      endpoint: "/suggest",
      env_key: "VITE_SUGGEST_API_BASE_URL",
      query_params: {
        query: "lastWord",
        limit: 5,
        list: "google",
        fuzzy: false,
      },
      response_key: "suggestions",
      display_field: "word",
      min_chars_to_trigger: 3,
      on_select_action: "replacePartialWord",
    },
    {
      _id: "category_suggest",
      rank: 2,
      label: "Categories",
      method: "POST",
      endpoint: "/search",
      env_key: "VITE_CAT_SEARCH_API_BASE_URL",
      request_body: { query: "", top_k: 5 },
      response_key: "matches",
      display_field: "sub_category",
      min_chars_to_trigger: 3,
      on_select_action: "setSelCategories",
    },
  ];

  // Get search type options
  const searchTypeFilter = searchTypeDoc?.filters?.[0];
  const allowedSearchTypes = ["keyword", "advertiser", "domain"];
  const searchTypeOptions = useMemo(() => {
    const fallbackOptions = [
      { label: "Keyword", value: "keyword" },
      { label: "Advertiser", value: "advertiser" },
      { label: "Domain", value: "domain" },
    ];
    const configuredOptions = searchTypeFilter?.options || [];
    return allowedSearchTypes.map((value) =>
      configuredOptions.find((opt) => opt.value === value) ||
      fallbackOptions.find((opt) => opt.value === value),
    );
  }, [searchTypeFilter]);

  const currentSearchTypeLabel = useMemo(() => {
    const opt = searchTypeOptions.find((o) => o.value === localSearchIn);
    const raw = opt?.label || localSearchIn || "keyword";
    return t(localSearchIn, raw);
  }, [searchTypeOptions, localSearchIn, t]);

  const handleSearchModeSelect = (mode) => {
    const wasAiMode = aiMode;
    setSearchTypeOpen(false);
    setShowAiPrompts(false);
    if (mode === "ai") {
      if (!aiSearchAvailable) return;
      if (!aiMode) {
        preserveAiModeRef.current = true;
        const hasCommittedNormalSearch =
          !aiPrompt?.trim() &&
          (Boolean(searchQuery?.trim()) || String(searchIn || "keyword").toLowerCase() !== "keyword");
        // AI mode is a separate search context. Clear a committed normal
        // query before switching modes so persisted results cannot force the
        // Header back to Keyword/Advertiser/Domain mode after a reload.
        if (hasCommittedNormalSearch) onSearch?.("", "keyword");
      }
      setAiMode(true);
      setLocalQuery(aiPrompt || "");
      return;
    }

    // Keep guest restrictions consistent with the existing search-type menu:
    // do not leave the UI in a new mode when the guarded update is rejected.
    const applied = setSearchIn ? setSearchIn(mode) : true;
    if (applied === false) return;
    setLocalSearchIn(mode);
    setAiMode(false);
    if (wasAiMode) {
      setLocalQuery("");
      onExitAiSearch?.();
    }
  };

  const handleCategorySelect = (cat) => {
    if (guest?.isPublicLanding && guest?.isRestricted) {
      guest.showGuestWarning?.("Please login to search and filter ads");
      return;
    }
    if (guest?.advertiserLanding && guest?.isRestricted) {
      guest.showGuestWarning?.("Please login to search and filter ads");
      return;
    }
    // Backwards-compat — older callers still pass a string display ("Gambling > Casinos").
    const major = typeof cat === 'object' ? cat.major : (typeof cat === 'string' ? cat.split('>')[0]?.trim() : '');
    const sub   = typeof cat === 'object' ? cat.sub   : (typeof cat === 'string' ? cat.split('>')[1]?.trim() : '');

    // Set major category filter.
    if (major && sdui.setSelCategories) {
      sdui.setSelCategories((prev) =>
        prev.includes(major) ? prev : [...prev, major],
      );
    }

    // Set subcategory filter if present (e.g. "Computers" from "Consumer Electronics > Computers").
    if (sub && sdui.setFilter) {
      sdui.setFilter('subcategory', [sub]);
    }

    // Clear the Redux keyword so the search fires with category only (no text query).
    // skipQuerySyncRef prevents the sync-from-Redux effect from wiping the visible input,
    // so "apple" stays displayed in the search bar even though Redux has no keyword.
    skipQuerySyncRef.current = true;
    if (setSearchQuery) setSearchQuery('');

    setSearchTypeOpen(false);
    // Installed app: a picked category runs the search, so close it like a submit.
    if (pwaSearchAnchor) closeMobileSearch();
  };

  // Local UI state for AdFilterBar dropdowns in the header
  const [showMoreTabsHeader, setShowMoreTabsHeader] = useState(false);
  const moreTabsRefHeader = useRef(null);

  useEffect(() => {
    if (!showMoreTabsHeader) return;
    const handler = (e) => {
      if (
        moreTabsRefHeader.current &&
        !moreTabsRefHeader.current.contains(e.target)
      )
        setShowMoreTabsHeader(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [showMoreTabsHeader]);

  const isAdsLibraryPage =
    activePage !== "projects" &&
    activePage !== "intelligence" &&
    activePage !== "keywords-explorer";
  const showClearFilters =
    isAdsLibraryPage && !guest?.isRestricted && sdui.totalActiveFilters > 0;
  return (
    <header
      // pwa: the installed phone app wraps to a second row for the search pill;
      // the website keeps the single fixed-height header row.
      className="relative flex h-16 2xl:h-20 pwa:h-auto pwa:flex-wrap min-w-0 shrink-0 items-center justify-between gap-2 overflow-visible border-b border-theme-border bg-theme-bg/95 px-3 py-2 backdrop-blur-md sticky top-0 z-40 sm:px-5"
    >
      <div className="flex min-w-0 shrink-0 items-center gap-4">
        <img
          src={powerAdSpyLogo}
          alt="PowerAdSpy"
          className="pwa-logo h-8 w-auto max-w-[126px] cursor-pointer sm:h-9 sm:max-w-none 2xl:h-12 pwa:active:opacity-70"
          {...(onLogoClick ? { onClick: onLogoClick, role: "link", "aria-label": "Go to Ads Library" } : {})}
        />
      </div>

      {activePage !== "projects" && activePage !== "intelligence" && activePage !== "keywords-explorer" && isSearchOpenMobile && (
        <div
          className="fixed inset-0 bg-[#0a0a0a] backdrop-blur-sm z-40 md:hidden"
          // Installed app: a plain white (theme card colour) page behind the
          // search panel — no dimmed feed showing through; tapping it closes.
          // Inline so the light-theme override that repaints bg-[#0a0a0a] can't win.
          style={pwaSearchAnchor ? { backgroundColor: "var(--color-card)" } : undefined}
          onClick={closeMobileSearch}
        />
      )}

      {/* Center the absolute search controls against the full header, not just
          the remaining flex space between the logo and actions. */}
      {activePage !== "projects" && activePage !== "intelligence" && activePage !== "keywords-explorer" && (
        <div className="mx-1 flex h-full pwa:h-12 pwa:mx-0 min-w-0 flex-1 items-center sm:mx-2 xl:mx-4">
          {/* Desktop Search bar & Mobile Search Overlay */}
          {/* Keep the bar viewport-centered while reserving enough space for
              the logo and action group at compact breakpoints. */}
          <div
            className={`
              absolute inset-0 z-10 mx-auto w-full min-w-0 transition-all duration-300 ease-in-out
              ${
                isSearchOpenMobile
                  ? "w-full max-w-none"
                  : aiMode
                    ? "w-[calc(100vw-540px)] max-w-none md:max-w-[420px] lg:w-[calc(100vw-620px)] lg:max-w-[440px] xl:w-[calc(100vw-840px)] xl:max-w-4xl"
                    : "w-[calc(100vw-590px)] max-w-none md:max-w-[360px] lg:w-[calc(100vw-680px)] lg:max-w-[380px] xl:w-[calc(100vw-880px)] xl:max-w-2xl"
              }
              ${
                isSearchOpenMobile
                  ? pwaSearchAnchor
                    // Installed phone app: a clean search panel across the top —
                    // line 1 is ← and the full-width field, line 2 the search-mode
                    // chips — with the ads still visible (lightly dimmed) below.
                    // `!fixed`: the base `absolute` above otherwise wins (it comes
                    // later in Tailwind's CSS) and pins this inside the header.
                    ? "!fixed !inset-x-0 !top-0 !bottom-auto z-50 flex flex-wrap items-center px-3 pb-3 pt-[calc(env(safe-area-inset-top)+10px)] gap-x-2 gap-y-3 pointer-events-auto bg-theme-card animate-[pwaSearchOpen_200ms_ease-out]"
                    : "fixed inset-0 z-50 bg-theme-bg/98 backdrop-blur-xl flex items-center px-4 gap-3 pointer-events-auto"
                  : "absolute items-center hidden md:flex gap-2"
              }
              ${isScrolled ? "xl:opacity-0 xl:invisible xl:-translate-y-6 xl:pointer-events-none opacity-100 visible translate-y-0" : "opacity-100 visible translate-y-0"}
            `}
          >
            {isSearchOpenMobile && (
              <button
                onClick={closeMobileSearch}
                aria-label={t("back", "Back")}
                // pwa: sits inside the left end of the full-width field, so the
                // field, the mode chips and the prompt cards share one left edge.
                className="p-2 text-theme-text-muted hover:text-theme-text transition-colors pwa:absolute pwa:left-3.5 pwa:top-[calc(env(safe-area-inset-top)+10px)] pwa:z-10 pwa:flex pwa:h-11 pwa:w-10 pwa:items-center pwa:justify-center pwa:rounded-full pwa:p-0 pwa:text-theme-text pwa:active:bg-theme-text/[0.06]"
              >
                <ArrowLeft size={20} />
              </button>
            )}

            <div
              ref={searchBarBoxRef}
              className={`relative flex flex-1 items-center gap-0 transition-all pwa:min-w-0 pwa:shadow-sm ${
                aiMode
                  ? "h-[50px] pwa:h-[44px] rounded-[26px] bg-gradient-to-r from-[#6366f1] via-[#a855f7] to-[#4f46e5] p-0.5 pwa:p-[1.5px]"
                  : `${aiSearchIdleClass} pwa:h-[44px]`
              }`}
            >
              {/* Advertiser landing page: search bar is read-only — any click opens the login popup */}
              {guest?.advertiserLanding && guest?.isRestricted && (
                <div
                  className="absolute inset-0 z-20 cursor-pointer rounded-[24px]"
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    guest?.showGuestWarning?.("Please login to search other advertisers");
                  }}
                  aria-label="Login to search"
                />
              )}
              {/* Legacy normal-mode selector replaced by the unified + menu.
              {false && !aiMode && searchTypeDoc?.visible !== false && (
                <div
                  className="relative group/si border-r border-theme-border"
                  ref={searchTypeRef}
                  data-search-type-ref
                >
                  <button
                    className="notranslate flex h-full items-center gap-1 rounded-l-[22px] px-4 py-0 text-xs font-bold text-theme-text whitespace-nowrap transition-colors hover:bg-theme-text/[0.04] hover:text-[#6b99ff] 2xl:text-[14px]"
                    onClick={() => {
                      setSearchTypeOpen(!searchTypeOpen);
                      setShowAiPrompts(false);
                    }}
                  >
                    {currentSearchTypeLabel} <ChevronDown size={10} />
                  </button>
                  {searchTypeOpen && (
                    <div className="notranslate absolute top-full left-0 mt-1 bg-theme-surface border border-theme-border rounded-lg shadow-2xl w-36 z-50 py-1">
                      {searchTypeOptions.map((opt) => (
                        <button
                          key={opt.value}
                          onClick={() => {
                            // setSearchIn (guestSetSearchIn) returns false when a
                            // guest is blocked — only reflect the new mode as
                            // "selected" once it actually applied, otherwise the
                            // dropdown shows e.g. Advertiser as chosen even though
                            // the login prompt fired and nothing really changed.
                            const applied = setSearchIn ? setSearchIn(opt.value) : true;
                            if (applied !== false) setLocalSearchIn(opt.value);
                            setSearchTypeOpen(false);
                          }}
                          className={`notranslate w-full text-left px-3 py-1.5 text-[13px] transition-colors ${
                            localSearchIn === opt.value
                              ? "text-[#6b99ff] bg-[#3762c1]/10"
                              : "text-theme-text-muted hover:text-theme-text hover:bg-theme-text/[0.04]"
                          }`}
                        >
                          {t(opt.value, opt.label) || opt.label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              */}

              {/* pwa: hidden in the installed app, where the mode chips under
                  the field replace this "+" menu. */}
              {searchTypeDoc?.visible !== false && searchTypeOptions.length > 0 && (
                <div
                  className="relative flex h-full shrink-0 items-center rounded-l-[24px] bg-theme-card pwa:hidden"
                  ref={searchTypeRef}
                  data-search-type-ref
                >
                  <button
                    type="button"
                    className={`flex h-full items-center gap-1.5 rounded-l-[24px] px-3.5 text-xs font-semibold transition-colors 2xl:text-[14px] ${
                      aiMode
                        ? "text-[#7c3aed] hover:bg-[#7c3aed]/10"
                        : "text-theme-text hover:bg-theme-text/[0.04] hover:text-[#6b99ff]"
                    }`}
                    onClick={() => {
                      setSearchTypeOpen(!searchTypeOpen);
                      setShowAiPrompts(false);
                    }}
                    aria-label="Choose search mode"
                    aria-expanded={searchTypeOpen}
                  >
                    <Plus size={18} strokeWidth={2.2} />
                    {!aiMode && (
                      <>
                        <span>{currentSearchTypeLabel}</span>
                        <ChevronDown size={10} />
                      </>
                    )}
                  </button>
                  {searchTypeOpen && (
                    <div
                      className="notranslate absolute left-0 top-full z-[100] mt-2 w-44 rounded-xl border border-theme-border bg-theme-surface p-1 shadow-2xl"
                      role="menu"
                      aria-label="Search mode"
                    >
                      <button
                        type="button"
                        role="menuitem"
                        disabled={!aiSearchAvailable}
                        onClick={() => handleSearchModeSelect("ai")}
                        className={`flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[13px] transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                          aiMode
                            ? theme === "dark"
                              ? "bg-[#342d40] text-[#d8b4fe] hover:bg-[#3d344b]"
                              : "bg-[#7c3aed]/12 text-[#7c3aed]"
                            : "text-theme-text-muted hover:bg-theme-text/[0.05] hover:text-theme-text"
                        }`}
                      >
                        <Sparkles size={14} />
                        <span className="flex-1">{t("ai_search_mode_label", "AI search")}</span>
                        {aiMode && <Check size={14} />}
                      </button>
                      <div className="my-1 border-t border-theme-border" />
                      {searchTypeOptions.map((opt) => (
                        <button
                          key={opt.value}
                          type="button"
                          role="menuitem"
                          onClick={() => handleSearchModeSelect(opt.value)}
                          className={`flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[13px] transition-colors ${
                            !aiMode && localSearchIn === opt.value
                              ? "bg-theme-text/[0.05] text-[#6b99ff]"
                              : "text-theme-text-muted hover:bg-theme-text/[0.05] hover:text-theme-text"
                          }`}
                        >
                          <span className="flex-1">{t(opt.value, opt.label) || opt.label}</span>
                          {!aiMode && localSearchIn === opt.value && <Check size={14} />}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* pwa:pl-8 leaves room for the ← that sits inside the field's left end. */}
              <div className={`flex-1 pwa:min-w-0 pwa:pl-8 ${aiMode ? "h-full min-w-0 overflow-hidden rounded-r-[24px] bg-theme-card pwa:rounded-l-[24px]" : ""}`}>
                <AutocompleteFilter
                  placeholder={
                    aiMode
                      // Installed app: a short prompt that fits the phone field.
                      ? pwaSearchAnchor
                        ? t("ai_search_placeholder_short", "Ask AI anything…")
                        : t(
                            "ai_search_placeholder",
                            "Describe what you're looking for — e.g. Facebook video ads for weight loss in the US"
                          )
                      : normalSearchPlaceholder
                  }
                  value={localQuery}
                  onChange={(val) => {
                    setLocalQuery(val);
                    if (aiMode) onAiSuggestionsDismiss?.();
                    if (val.length > 0) setShowAiPrompts(false);
                    if (val === "") {
                      if (aiMode) {
                        aiClearHandledRef.current = true;
                        onClearAiSearch?.();
                      } else if (onSearch) {
                        endProjectSearch();
                        onSearch("", localSearchIn);
                      }
                    } else {
                      aiClearHandledRef.current = false;
                    }
                  }}
                  onClear={() => {
                    if (aiMode) {
                      if (aiClearHandledRef.current) {
                        aiClearHandledRef.current = false;
                        return;
                      }
                      onClearAiSearch?.();
                      return;
                    }
                    endProjectSearch();
                    if (onSearch) onSearch("", localSearchIn);
                  }}
                  onSearch={(val) => {
                    if (aiMode) {
                      if (onAiSearch) onAiSearch(val);
                    } else if (onSearch) {
                      const query = preciseSearch && preciseSearchAllowed ? toExactQuery(val, true) : val;
                      if (query !== val) setLocalQuery(query);
                      onSearch(query, localSearchIn);
                    }
                    // Installed app: close the search once it's submitted, so the
                    // results (and the "AI is analyzing" card) aren't left dimmed
                    // behind it.
                    if (pwaSearchAnchor && String(val || "").trim()) closeMobileSearch();
                  }}
                  // AI mode takes a free-form prompt — keyword/category suggestions
                  // don't apply, so suppress them.
                  suggestionSources={
                    aiMode
                      ? []
                      : (searchFilter?.suggestion_sources?.length > 0
                          ? searchFilter.suggestion_sources
                          : defaultSuggestionSources)
                  }
                  debounceMs={searchFilter?.debounce_ms || 300}
                  minLength={searchFilter?.min_length || 3}
                  onSelectCategory={aiMode ? undefined : handleCategorySelect}
                  minimal={true}
                  fullHeight={aiMode}
                  submitIcon={aiMode}
                  isSubmitting={aiMode && aiSearchLoading}
                  onCancelSubmit={onCancelAiSearch}
                  onInputInteract={() => {
                    if (aiMode && !aiSearchLoading && !localQuery.trim()) {
                      setShowAiPrompts(true);
                    }
                  }}
                  // Lets the parent shrink/reposition the crawl-status banner
                  // while this suggestions dropdown is open — it renders
                  // directly under the search bar and otherwise overlaps the
                  // banner's default centered position.
                  onOpenChange={reportSearchDropdownState}
                />
              </div>

              {aiMode && showAiPrompts && !searchTypeOpen && !aiSearchLoading && !localQuery.trim() && (
                <div
                  // pwa: below the mode chips, spanning the panel edge to edge
                  // (the field itself starts 12px in), joined to the search panel
                  // as prompt cards.
                  className="absolute left-0 right-0 top-full z-[80] mt-3 pwa:mt-[56px] pwa:-left-3 pwa:-right-3 pwa:rounded-none pwa:border-0 pwa:border-t pwa:border-theme-border pwa:bg-theme-card pwa:px-3 pwa:pb-4 pwa:pt-3.5 pwa:shadow-none rounded-2xl border border-[#8b5cf6]/30 bg-theme-surface p-3 shadow-[0_18px_45px_rgba(0,0,0,0.22)] animate-in fade-in slide-in-from-top-2 duration-200"
                  role="dialog"
                  aria-label="AI search prompts"
                >
                  <div className="mb-2 flex items-center justify-between gap-3 px-1 pwa:mb-2.5">
                    <span className="flex items-center gap-1.5 text-[10px] font-extrabold uppercase tracking-[0.12em] text-[#8b5cf6] pwa:text-[11px]">
                      <Sparkles size={12} className="hidden pwa:block" />
                      Try asking
                    </span>
                    <span className="text-[10px] text-theme-text-muted pwa:hidden">
                      Describe the ads you want to explore
                    </span>
                  </div>
                  <div className="flex flex-col gap-1.5 pwa:gap-2">
                    {AI_SEARCH_PROMPT_DEFINITIONS.map((definition) => {
                      const selection = getAiSearchPromptSelection(definition, t);
                      return (
                      <button
                        key={definition.id}
                        type="button"
                        onClick={() => {
                          setShowAiPrompts(false);
                          setLocalQuery(selection.displayPrompt);
                          onAiSearch?.(selection.prompt, selection.displayPrompt);
                          if (pwaSearchAnchor) closeMobileSearch();
                        }}
                        // pwa: a soft card per prompt — tinted ✦ badge, text, and a
                        // "go" arrow (tapping runs the search right away).
                        className="group flex min-h-9 min-w-0 items-center gap-2 rounded-xl border border-theme-border bg-theme-text/[0.025] px-3 py-2 text-left text-[11px] pwa:min-h-[52px] pwa:gap-3 pwa:rounded-2xl pwa:border-theme-border/70 pwa:bg-theme-card pwa:pl-2.5 pwa:pr-3 pwa:text-[14px] pwa:shadow-[0_1px_2px_rgba(15,23,42,0.05)] pwa:active:scale-[0.98] font-medium text-theme-text transition-colors hover:border-[#8b5cf6]/45 hover:bg-[#8b5cf6]/10"
                      >
                        <span className="contents pwa:flex pwa:h-8 pwa:w-8 pwa:shrink-0 pwa:items-center pwa:justify-center pwa:rounded-full pwa:bg-[#8b5cf6]/10">
                          <Sparkles
                            size={13}
                            className="shrink-0 text-[#8b5cf6] transition-transform group-hover:scale-110"
                          />
                        </span>
                        <span className="min-w-0 truncate whitespace-nowrap pwa:flex-1 pwa:whitespace-normal pwa:leading-snug pwa:line-clamp-2">{selection.displayPrompt}</span>
                        <ArrowUpRight size={16} className="hidden pwa:block shrink-0 text-theme-text-muted" />
                      </button>
                      );
                    })}
                  </div>
                </div>
              )}

            </div>

            {/* Legacy external AI toggle removed; mode switching now lives in the + menu.
              <button
                type="button"
                onClick={() => {
                  const next = !aiMode;
                  setAiMode(next);
                  // Turning OFF is an explicit "leave AI search" → clear the
                  // visible prompt and abandon the AI-applied query + filters.
                  if (!next) {
                    setLocalQuery("");
                    onExitAiSearch?.();
                  }
                }}
                disabled={aiSearchLoading}
                title={aiMode ? t("ai_search_off", "Switch to normal search") : t("ai_search_on", "Search with AI")}
                aria-pressed={aiMode}
                className={`group notranslate inline-flex h-[46px] shrink-0 items-center justify-center gap-[9px] rounded-full border px-[17px] text-[13px] font-semibold whitespace-nowrap transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#7c3aed]/40 ${
                  aiMode
                    ? "border-0 bg-gradient-to-r from-[#4f46e5] via-[#5b21b6] to-[#7c3aed] !text-white hover:brightness-105"
                    : `${aiModeToggleIdleClass} ${aiModeToggleTextClass}`
                } ${aiSearchLoading ? "opacity-70 cursor-wait" : ""}`}
              >
                <Sparkles
                  size={14}
                  className={`shrink-0 ${aiMode ? "!text-white" : aiModeToggleTextClass}`}
                />
                <span className={aiMode ? "!text-white" : aiModeToggleTextClass}>
                  {t("ai_search_mode_label", "AI mode")}
                </span>
                {aiMode && (
                  <span className="rounded-full bg-white/20 px-1.5 py-0.5 text-[9px] font-extrabold tracking-[0.1em] !text-white">
                    ON
                  </span>
                )}
                <span
                  className={`relative inline-block h-[15px] w-[26px] shrink-0 rounded-full transition-colors ${
                    aiMode ? "bg-white/30" : aiModeSwitchIdleClass
                  }`}
                  aria-hidden="true"
                >
                  <span
                    className={`absolute left-0.5 top-0.5 h-[11px] w-[11px] rounded-full bg-white shadow-sm transition-transform ${
                      aiMode ? "translate-x-[11px]" : "translate-x-0"
                    }`}
                  />
                </span>
              </button>
            */}

            {!aiMode && localQuery.trim().length > 0 && preciseSearchAllowed && (
              <label
                // pwa: the installed app shows this as an "Exact" chip instead.
                className="flex items-center gap-1.5 cursor-pointer select-none shrink-0 pwa:hidden"
                title={t("search_precisely_tooltip")}
              >
                <input
                  type="checkbox"
                  checked={preciseSearch || /^".+"$/.test(localQuery.trim())}
                  onChange={(e) => handleExactSearchToggle(e.target.checked)}
                  className="w-3.5 h-3.5 rounded border-theme-border accent-[#3759a3] cursor-pointer"
                />
                <span className="notranslate text-[10px] 2xl:text-[12px] text-theme-text-muted hover:text-[#3759a3] transition-colors whitespace-nowrap">
                  {t("search_precisely")}
                </span>
              </label>
            )}

            {isSearchOpenMobile && (
              <button
                onClick={() => setIsSearchOpenMobile(false)}
                // pwa: hidden — ← already closes it, and the field has its own clear ✕.
                className="p-2 text-theme-text-muted hover:text-theme-text transition-colors pwa:hidden"
              >
                <X size={20} />
              </button>
            )}

            {/* Installed phone app only: search-mode chips on the second line.
                preventDefault on mousedown keeps focus (and the keyboard) in
                the field while switching modes. */}
            {isPwaSearchOpen && (
              <div
                className="hidden pwa:flex basis-full min-w-0 items-center gap-1.5 overflow-x-auto hide-scrollbar pb-0.5"
                role="toolbar"
                aria-label={t("search_mode", "Search mode")}
              >
                {aiSearchAvailable && (
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => handleSearchModeSelect("ai")}
                    aria-pressed={aiMode}
                    className={`flex h-8 shrink-0 items-center gap-1 rounded-full px-3 text-[12px] font-semibold shadow-sm transition-colors active:scale-95 ${
                      aiMode
                        ? "bg-gradient-to-r from-[#6366f1] via-[#a855f7] to-[#4f46e5] text-white"
                        : "border border-[#8b5cf6]/40 bg-theme-card text-[#7c3aed]"
                    }`}
                  >
                    <Sparkles size={13} />
                    {t("ai_search_mode_label", "AI search")}
                  </button>
                )}
                {searchTypeDoc?.visible !== false && searchTypeOptions.map((opt) => {
                  const selected = !aiMode && localSearchIn === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => handleSearchModeSelect(opt.value)}
                      aria-pressed={selected}
                      className={`notranslate flex h-8 shrink-0 items-center rounded-full border px-3 text-[12px] font-semibold shadow-sm transition-colors active:scale-95 ${
                        selected
                          ? "border-[#3759a3] bg-[#335296] text-white"
                          : "border-theme-border bg-theme-card text-theme-text"
                      }`}
                    >
                      {t(opt.value, opt.label) || opt.label}
                    </button>
                  );
                })}
                {!aiMode && localQuery.trim().length > 0 && preciseSearchAllowed && (() => {
                  const exact = preciseSearch || /^".+"$/.test(localQuery.trim());
                  return (
                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => handleExactSearchToggle(!exact)}
                      aria-pressed={exact}
                      title={t("search_precisely_tooltip")}
                      className={`notranslate flex h-8 shrink-0 items-center gap-1 rounded-full border px-3 text-[12px] font-semibold shadow-sm transition-colors active:scale-95 ${
                        exact
                          ? "border-[#3759a3] bg-[#335296]/10 text-[#3759a3]"
                          : "border-theme-border bg-theme-card text-theme-text-muted"
                      }`}
                    >
                      {exact && <Check size={12} />}
                      {t("search_precisely")}
                    </button>
                  );
                })()}
              </div>
            )}
          </div>

          {/* Ad Filter Bar (visible on scroll on desktop). Hidden in the installed
              phone app so the search pill row gets the full width. */}
          <div className="relative h-full min-w-0 w-full pwa:hidden">
            <div
              className={`
                absolute inset-0 transition-all duration-300 ease-in-out
                ${isScrolled ? "xl:opacity-100 xl:visible xl:translate-y-0 xl:flex hidden" : "opacity-0 invisible translate-y-6 pointer-events-none"}
                w-full items-center
              `}
            >
              <AdFilterBar
                onSearch={onSearch}
                // Custom Keyword dialog (header copy): leave Ask AI mode, then run the keyword search
                onCustomKeywordSearch={onSearch && ((keyword, type) => { setAiMode(false); onSearch(keyword, type); })}
                sdui={sdui}
                platformOptions={platformOptions}
                specificPlatforms={specificPlatforms}
                handleAllClick={handleAllClick}
                handlePlatformClick={handlePlatformClick}
                isAllActive={isAllActive}
                activeTab={activeTab}
                setActiveTab={setActiveTab}
                sortTabs={sortTabs}
                showMoreTabs={showMoreTabsHeader}
                setShowMoreTabs={setShowMoreTabsHeader}
                moreTabsRef={moreTabsRefHeader}
                onDateChange={onDateChange}
                // The scrolled header is a second filter-bar instance; keep
                // its restricted controls connected to the same upgrade flow.
                onDateRestricted={onDateRestricted}
                onSortRestricted={onSortRestricted}
                onAdTypeRestricted={onAdTypeRestricted}
                isFilterRestricted={isFilterRestricted}
                onAiFilterRestricted={onAiFilterRestricted}
                showAiToggleOnMobile={false}
                showPlatformsOnMobile={false}
                isScrolled={isScrolled}
                disableTooltips={true}
                guest={guest}
              />
            </div>
          </div>
        </div>
      )}

      {/* Actions stay in normal flow and remain above the centered search when
          the responsive width reaches the available header space. */}
      <div className="relative z-20 flex min-w-0 shrink-0 items-center gap-1 sm:gap-2">
        {/* Website on phones: search icon opens the full-screen search overlay.
            The installed phone app uses the search pill row instead. */}
        {activePage !== "projects" && activePage !== "intelligence" && activePage !== "keywords-explorer" && (
          <button
            className="md:hidden pwa:hidden sm:p-1.5 text-theme-text-muted hover:text-theme-text transition-colors"
            onClick={() => setIsSearchOpenMobile(true)}
          >
            <Search size={20} />
          </button>
        )}
        {/* Keep the clear action compact while the header is space-constrained;
            wider layouts regain the roomier button for readability. */}
        {/* Phone browsers only (hidden on desktop and in the installed app):
            download icon that installs the app or shows how to. */}
        <InstallIconButton />
        {isAdsLibraryPage && !guest?.isRestricted && (
          // pwa: not in the installed app's top row — there "Clear all" sits in
          // the filter-chip row and the search bar has its own ✕.
          <div className="w-8 pwa:hidden shrink-0 sm:w-[96px] md:w-[100px] lg:w-[104px] xl:w-[108px] 2xl:w-[112px]">
            {showClearFilters && (
              <button
                onClick={() => {
                  if (guest?.showGuestWarning("Please login to change filters")) return;
                  if (aiPrompt.trim()) {
                    onClearAiSearch?.();
                    return;
                  }
                  sdui.clearAll();
                  if (setSearchQuery) setSearchQuery("");
                  if (setActiveTab) setActiveTab("Newest");
                }}
                title={t("clear_filters", "Clear filters")}
                aria-label={t("clear_filters", "Clear filters")}
                className="flex w-full shrink-0 items-center justify-center gap-0.5 whitespace-nowrap rounded-lg border border-red-500/20 bg-red-500/10 px-1.5 py-1.5 text-[9px] font-bold text-red-400 transition-all hover:border-red-500/40 hover:bg-red-500/20 animate-pulse-glow sm:gap-1 sm:px-1.5 sm:text-[10px] lg:gap-1.5 lg:px-2.5 lg:text-[11px]"
              >
                <X className="shrink-0" size={12} />
                <span className="hidden sm:inline">
                  {sdui.totalActiveFilters === 1 ? t("clear_x_filters", { count: sdui.totalActiveFilters }) : t("clear_x_filters_plural", { count: sdui.totalActiveFilters })}
                </span>
              </button>
            )}
          </div>
        )}
        {/* Share Dashboard button — only for logged-in users, not on guest/share routes.
            `order-1` pulls it to the right side of the flex row (next to the
            now-hidden fullscreen toggle) without moving the JSX in source. */}
        {!isLanding && !isGuestMode && !guest?.isGuest && (
          <div className="relative hidden group/share order-1 lg:block">
            <button
              onClick={handleShareDashboard}
              disabled={shareLoading}
              className="hover:bg-theme-text/[0.06] mt-0.5 rounded-lg text-theme-text-muted hover:text-theme-text transition-colors p-1"
              style={{ opacity: shareLoading ? 0.5 : 1, cursor: shareLoading ? "wait" : "pointer" }}
            >
              {shareCopied ? (
                <Check className="size-5 2xl:size-6 text-green-400" />
              ) : (
                <Share2 className="size-[17px] md:size-[18px] 2xl:size-6" />
              )}
            </button>
            <div className={`absolute top-full left-1/2 -translate-x-1/2 mt-2 px-2.5 py-1.5 bg-[#1a1a1a] text-white text-[9px] 2xl:text-[10px] font-bold rounded-lg shadow-xl transition-all duration-200 pointer-events-none z-50 whitespace-nowrap border border-white/10 ${
              shareCopied 
                ? "opacity-100 visible translate-y-0" 
                : "opacity-0 invisible translate-y-1 group-hover/share:opacity-100 group-hover/share:visible group-hover/share:translate-y-0"
            }`}>
              {shareCopied ? "Dashboard link copied!" : "Share Dashboard"}
              <div className="absolute bottom-full left-1/2 -translate-x-1/2 mt-[-1px] w-2 h-2 bg-[#1a1a1a] rotate-45 border-l border-t border-white/10" />
            </div>
          </div>
        )}

        {/* Guest mode: Login button */}
        {isGuestMode && guest?.isRestricted && (
          <a
            href={import.meta.env.VITE_AMEMBER_LOGIN_URL || "https://app-dev.poweradspy.com/amember/member"}
            className="flex items-center gap-1.5 px-4 py-1.5 text-white text-[12px] font-semibold rounded-lg transition-colors hover:opacity-90"
            style={{ backgroundColor: "rgb(51, 82, 150)" }}
          >
            <LogIn size={13} />
            {t("login")}
          </a>
        )}

        {/* Notification bell — logged-in users only */}
        {!isLanding && !isGuestMode && !guest?.isGuest && (
          <div className="relative hidden sm:block pwa:block" ref={notifRef}>
            <button
              ref={notifButtonRef}
              id="notification-bell"
              onClick={() => setNotifOpen((prev) => !prev)}
              // np-bell = bell design (notification-popup.css); pwa-action = installed-app sizing (index.css).
              className="np-bell pwa-action"
              aria-expanded={notifOpen}
              aria-haspopup="dialog"
              title="Notifications"
            >
              <Bell size={18} />
              {(unreadCount + imageGenUnreadCount) > 0 && (
                <span className="np-badge notranslate" translate="no">
                  {(unreadCount + imageGenUnreadCount) > 9 ? '9+' : (unreadCount + imageGenUnreadCount)}
                </span>
              )}
            </button>
            {notifOpen && (
              <NotificationPopup
                notifications={notifications}
                allNotifications={allNotifications}
                anchorRef={notifButtonRef}
                onMarkAllRead={() => { markAllRead(); markImageGenAllRead(); }}
                onNotificationClick={handleNotificationClick}
                onClose={() => setNotifOpen(false)}
                imageGenNotifications={imageGenNotifs}
                onLoadMore={loadMoreImageGenNotifs}
                hasMore={hasMoreImageGenNotifs}
                loadingMore={loadingMoreImageGenNotifs}
                onImageGenNotificationClick={(notif) => {
                  markImageGenRead([notif.id]);
                  onOpenMySpaceImage?.(notif.data?.image_id || notif.job_id);
                  setNotifOpen(false);
                }}
                onImageGenTryAgain={(notif) => {
                  markImageGenRead([notif.id]);
                  const data = notif.data || {};
                  onRecreateFromNotification?.({
                    id: data.ad_id, adId: data.ad_id, network: data.network,
                    advertiser: data.advertiser, thumbnail: data.advertiser_avatar,
                    recreateDefaults: {
                      aspectRatio: data.aspect_ratio, prompt: data.retry?.prompt,
                      brandWebsite: data.retry?.brand_website,
                      productImageUrl: data.retry?.product_image_url,
                      productImage: data.retry?.product_image,
                      extraImageUrls: data.retry?.extra_image_urls || [],
                    },
                  });
                  setNotifOpen(false);
                }}
              />
            )}
          </div>
        )}

        {/* AI Recreate credits indicator — logged-in users with AI Recreate access only (screen 2) */}
        {imageGenEnabled && !isLanding && !isGuestMode && !guest?.isGuest && (
          <div className="relative hidden sm:block pwa:block">
            <button
              ref={creditsButtonRef}
              onClick={() => setCreditsOpen((prev) => !prev)}
              className="flex items-center gap-1.5 h-7 2xl:h-9 pl-2.5 pr-2 rounded-full border transition-opacity hover:opacity-85"
              style={{ backgroundColor: 'var(--ps-accent-soft)', borderColor: 'var(--ps-accent-border)', color: 'var(--ps-accent)' }}
              title="Credits"
            >
              <Sparkle size={13} className="shrink-0" fill="currentColor" />
              <span className="text-[11px] font-bold whitespace-nowrap">
                {typeof imageGenBalance === 'number' ? imageGenBalance : '—'} credits
              </span>
              <ChevronDown size={11} className={`shrink-0 transition-transform ${creditsOpen ? 'rotate-180' : ''}`} />
            </button>
            {creditsOpen && (
              <CreditsDropdown
                anchorRef={creditsButtonRef}
                onClose={() => setCreditsOpen(false)}
                onViewAll={() => onShowProfilePage?.('credits')}
                onViewMySpace={() => { onShowMySpacePage?.(); setCreditsOpen(false); }}
                onUpgrade={() => { onUpgradeClick?.(); setCreditsOpen(false); }}
              />
            )}
          </div>
        )}

        {/* Language Switcher */}
        <div className="relative hidden sm:block pwa:block" ref={langRef}>
          <button
            onClick={() => setLangOpen((prev) => !prev)}
            title={t("language")}
            className="pwa-action flex items-center gap-0.5 sm:w-auto h-7 2xl:h-9 px-1.5 justify-center rounded-lg text-white/70 hover:text-white hover:bg-theme-text/[0.08] transition-all"
          >
            <Globe size={16} />
            <ChevronDown size={10} />
          </button>
          {langOpen && (
            <div className="notranslate group absolute right-0 top-full mt-1 w-36 rounded-lg shadow-xl z-50 p-[2px] overflow-hidden">
              {/* Spinning neon gradient border — mirrors the ad-card hover treatment */}
              <div className="absolute inset-[-100%] z-0 bg-[conic-gradient(from_0deg,transparent_0_180deg,#335296_240deg,#244a94_300deg,transparent_360deg)] opacity-0 group-hover:opacity-100 animate-[spin_3s_linear_infinite] transition-opacity duration-500 pointer-events-none" />
              <div className="relative z-10 bg-theme-card border border-theme-border group-hover:border-transparent rounded-[6px] py-1 transition-colors duration-300">
                {LANGUAGES.map((lang) => (
                  <button
                    key={lang.code}
                    onClick={() => { i18n.changeLanguage(lang.code); triggerGoogleTranslate(lang.code); setLangOpen(false); trackEvent('languageChange', { language: lang.code, language_name: lang.label ?? lang.name ?? lang.code }); }}
                    className={`w-full flex items-center gap-2 px-3 py-2 text-xs transition-colors ${
                      (i18n.resolvedLanguage || i18n.language).split("-")[0] === lang.code
                        ? "text-[#6b99ff] bg-[#3762c1]/10"
                        : "text-theme-text hover:bg-theme-text/[0.04] hover:text-theme-text"
                    }`}
                  >
                    <span className="text-sm">{lang.flag}</span>
                    <span>{lang.label}</span>
                    {(i18n.resolvedLanguage || i18n.language).split("-")[0] === lang.code && (
                      <Check size={10} className="ml-auto text-[#6b99ff]" />
                    )}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Animated Theme Toggle — Sun/Moon with view-transition reveal.
            Drives the same `useTheme` context so every page using
            --color-* vars updates in lockstep. */}
        <AnimatedThemeToggler
          title={t("toggle_theme", "Toggle theme")}
          className="pwa-action hidden h-7 w-7 shrink-0 items-center justify-center rounded-lg text-theme-text-muted transition-all hover:bg-theme-text/[0.08] hover:text-theme-text sm:flex pwa:flex [&_svg]:h-4 [&_svg]:w-4 2xl:h-9 2xl:w-9 2xl:[&_svg]:h-[18px] 2xl:[&_svg]:w-[18px]"
        />

        {/* Fullscreen toggle — currently hidden via `hidden` class; the
            handler, state, and effect stay live so the feature can be
            re-enabled by removing the class alone. */}
        <button
          onClick={toggleFullscreen}
          title={isFullscreen ? t("exit_fullscreen") : t("enter_fullscreen")}
          className="hidden sm:w-6 sm:h-6 2xl:w-8 2xl:h-8 flex items-center justify-center rounded-lg text-theme-text-muted hover:text-theme-text hover:bg-theme-text/[0.06] transition-all"
        >
          {isFullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
        </button>

        <div className="relative group order-2">
          {/* Installed phone app only: tabIndex lets a tap focus the avatar; the
              pwa:group-focus-within classes below open the menu on that tap,
              since there is no hover. The website keeps hover-only behaviour. */}
          <div
            tabIndex={isInstalledMobileNow() ? 0 : undefined}
            className="pwa:outline-none w-6 h-6 pwa:w-8 pwa:h-8 pwa:text-[13px] 2xl:w-8 2xl:h-8 rounded-lg bg-[#335296] flex items-center justify-center text-[11px] 2xl:text-sm font-black cursor-pointer hover:bg-[#3762c1] transition-colors text-white"
            title={isGuestMode ? "Guest" : (user?.name || user?.email || "")}
          >
            {isLanding || isGuestMode
              ? "G"
              : (user?.name || user?.email || "U").charAt(0).toUpperCase()}
          </div>
          <div
            className={`group/dropdown absolute right-0 top-full mt-1 ${isLanding || isGuestMode ? "w-max min-w-[110px]" : "w-56"} rounded-lg shadow-xl opacity-0 invisible group-hover:opacity-100 group-hover:visible pwa:group-focus-within:opacity-100 pwa:group-focus-within:visible transition-all z-50 p-[2px] overflow-hidden`}
          >
            {/* Spinning neon gradient border — fires only when the dropdown
                itself is hovered (group/dropdown), not when the avatar is. */}
            <div className="absolute inset-[-100%] z-0 bg-[conic-gradient(from_0deg,transparent_0_180deg,#335296_240deg,#244a94_300deg,transparent_360deg)] opacity-0 group-hover/dropdown:opacity-100 animate-[spin_3s_linear_infinite] transition-opacity duration-500 pointer-events-none" />
            <div className="relative z-10 bg-theme-card border border-theme-border group-hover/dropdown:border-transparent rounded-[6px] overflow-hidden transition-colors duration-300">
            <div
              className={`px-4 py-2 ${!isLanding && !isGuestMode ? "border-b border-theme-border" : ""}`}
            >
              <p
                className={`text-xs font-bold text-theme-text truncate ${isLanding || isGuestMode ? "text-center" : ""}`}
              >
                {isLanding || isGuestMode ? t("guest_user") : user?.name || "User"}
              </p>
              {!isLanding && !isGuestMode && (
                <p className="text-[10px] text-theme-text-muted truncate">
                  {user?.email || ""}
                </p>
              )}
            </div>
            {/* Account (Logged-in only) */}
            {!isLanding && !isGuestMode && (
              <a
                href={import.meta.env.VITE_AMEMBER_ACCOUNT_URL || "https://app-dev.poweradspy.com/amember/member/index"}
                className="group w-full flex items-center gap-2 px-3 py-2 text-xs text-theme-text hover:bg-[#6b99ff]/10 hover:text-[#6b99ff] transition-all duration-300"
              >
                <User size={14} className="group-hover:scale-110 transition-transform" />
                <span className="group-hover:translate-x-1 transition-transform">{t("account")}</span>
              </a>
            )}

            {/* Profile (logged-in users with AI Recreate access only) */}
            {imageGenEnabled && !isLanding && !isGuestMode && (
              <button
                onClick={() => onShowProfilePage?.('credits')}
                className="group w-full flex items-center gap-2 px-3 py-2 text-xs text-theme-text hover:bg-[#6b99ff]/10 hover:text-[#6b99ff] transition-all duration-300"
              >
                <UserRoundCog size={14} className="group-hover:scale-110 transition-transform" />
                <span className="group-hover:translate-x-1 transition-transform">Profile</span>
              </button>
            )}

            {/* Switch to Classic Dashboard (Logged-in only) */}
            {/* {!isLanding && !isGuestMode && !guest?.isGuest && (
              <button
                onClick={handleSwitchToOldPAS}
                disabled={switchingToOldPAS}
                style={{ cursor: switchingToOldPAS ? "wait" : "pointer" }}
                className="group w-full flex items-center gap-2 px-3 py-2 text-xs text-theme-text hover:bg-[#6b99ff]/10 hover:text-[#6b99ff] transition-all duration-300 disabled:opacity-50"
              >
                <ArrowLeftRight size={14} className="group-hover:scale-110 transition-transform" />
                <span className="group-hover:translate-x-1 transition-transform">Switch to Classic Dashboard</span>
              </button>
            )} */}

            {/* Book a Demo (Visible to all) */}
            <a
              href={import.meta.env.VITE_BOOK_DEMO_URL || "https://poweradspy.com/book-a-demo/"}
              target="_blank"
              rel="noopener noreferrer"
              // GA4: profile menu → Book a Demo
              onClick={() => trackProductEvent('profile_menu_click', { action_name: 'book_a_demo', entry_point: 'profile_menu' })}
              className="group w-full flex items-center gap-2 px-3 py-2 text-xs text-theme-text hover:bg-[#6b99ff]/10 hover:text-[#6b99ff] transition-all duration-300"
            >
              <CalendarCheck size={14} className="text-[#6b99ff] group-hover:scale-110 transition-transform" />
              <span className="group-hover:translate-x-1 transition-transform">{t("book_a_demo")}</span>
            </a>

            {/* WhatsApp (Visible to all) */}
            <a
              href={import.meta.env.VITE_WHATSAPP_URL || "https://api.whatsapp.com/send/?phone=919538024894&text&type=phone_number&app_absent=0"}
              target="_blank"
              rel="noopener noreferrer"
              // GA4: profile menu → WhatsApp
              onClick={() => trackProductEvent('profile_menu_click', { action_name: 'whatsapp', entry_point: 'profile_menu' })}
              className="group w-full flex items-center gap-2 px-3 py-2 text-xs text-theme-text hover:bg-[#25D366]/10 hover:text-[#25D366] transition-all duration-300"
            >
              <img src={whatsappLogo} alt="WhatsApp" className="w-[14px] h-[14px] object-contain group-hover:scale-110 group-hover:rotate-12 transition-transform duration-300" />
              <span className="group-hover:translate-x-1 transition-transform duration-300">{t("whatsapp")}</span>
            </a>

            {/* Watch our tutorials */}
            <a
              href={import.meta.env.VITE_YOUTUBE_TUTORIALS_URL || "https://www.youtube.com/channel/UC_xUdtiMeUAbuN5LLVyK_Qw"}
              target="_blank"
              rel="noopener noreferrer"
              // GA4: profile menu → Watch Tutorials
              onClick={() => trackProductEvent('profile_menu_click', { action_name: 'watch_tutorials', entry_point: 'profile_menu' })}
              className="group w-full flex items-center gap-2 px-3 py-2 text-xs text-theme-text hover:bg-[#FF0000]/10 hover:text-[#FF0000] transition-all duration-300"
            >
              <svg viewBox="0 0 24 24" className="w-[14px] h-[14px] shrink-0 group-hover:scale-110 transition-transform" aria-hidden="true">
                <path fill="currentColor" d="M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z"/>
              </svg>
              <span className="group-hover:translate-x-1 transition-transform">{t("watch_tutorials")}</span>
            </a>

            {/* Share this on Twitter */}
            <a
              href="https://x.com/intent/post?url=https%3A%2F%2Fapp.poweradspy.com%2Ffacebook%2Flanding%3Fadvertiser%2Famazon&via=PowerAdSpy&text=Spy%20on%20All%20Facebook%20Ads%20by%20%20using%20this%20awesome%20tool%20-%20%40poweradspy%2C%20try%20it%20out%20for%20%241%20-%20www.poweradspy.com%2C%20Check%20the%20ads%20here%20-"
              target="_blank"
              rel="noopener noreferrer"
              // GA4: profile menu → Share on Twitter
              onClick={() => trackProductEvent('profile_menu_click', { action_name: 'share_twitter', entry_point: 'profile_menu' })}
              className="group w-full flex items-center gap-2 px-3 py-2 text-xs text-theme-text hover:bg-[#1da1f2]/10 hover:text-[#1da1f2] dark:hover:bg-[#1da1f2]/15 dark:hover:text-[#1da1f2] transition-all duration-300"
            >
              <svg viewBox="0 0 24 24" className="w-[14px] h-[14px] shrink-0 group-hover:scale-110 transition-transform" aria-hidden="true">
                <path fill="currentColor" d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-4.714-6.231-5.401 6.231H2.744l7.736-8.867L1.683 2.25H8.12l4.258 5.635 5.866-5.635zm-1.161 17.52h1.833L7.084 4.126H5.117L17.083 19.77z"/>
              </svg>
              <span className="group-hover:translate-x-1 transition-transform">{t("share_twitter")}</span>
            </a>

            {/* Invite friends — temporarily hidden
            <a
              href={(() => {
                try {
                  const origin = new URL(import.meta.env.VITE_AMEMBER_LOGIN_URL || "https://app-dev.poweradspy.com/amember/login").origin;
                  return `${origin}/facebook/invite-friends`;
                } catch {
                  return "https://app-dev.poweradspy.com/facebook/invite-friends";
                }
              })()}
              target="_blank"
              rel="noopener noreferrer"
              className="group w-full flex items-center gap-2 px-3 py-2 text-xs text-theme-text hover:bg-[#6b99ff]/10 hover:text-[#6b99ff] transition-all duration-300"
            >
              <UserPlus size={14} className="group-hover:scale-110 transition-transform" />
              <span className="group-hover:translate-x-1 transition-transform">{t("invite_friends")}</span>
            </a>
            */}

            {/* Logout (Logged-in only) */}
            {!isLanding && !isGuestMode && (
              <a
                href="https://app-dev.poweradspy.com/amember/logout"
                onClick={(e) => {
                  logout();
                  // Installed phone app: the aMember link is outside the app's
                  // scope, so iOS/Android open it in a separate browser sheet
                  // and the app itself stays on the dashboard. And because
                  // logout() wipes localStorage (including the env-token lock),
                  // the next launch silently signs back in with the env token.
                  // Re-lock the env token and navigate the app window itself.
                  if (isInstalledMobileNow()) {
                    e.preventDefault();
                    disableEnvAuthFallback();
                    window.location.replace(e.currentTarget.href);
                  }
                }}
                className="group w-full flex items-center gap-2 px-3 py-2 text-xs text-red-400 hover:bg-red-500/10 hover:text-red-500 rounded-b-lg transition-all duration-300"
              >
                <LogOut size={14} className="group-hover:scale-110 transition-transform" />
                <span className="group-hover:translate-x-1 transition-transform">{t("logout")}</span>
              </a>
            )}
            </div>
          </div>
        </div>
        {/* Auto Toast Popup */}
        {autoToast && (
          <div className="absolute top-full right-4 mt-4 bg-theme-card border-l-4 border-[#6b99ff] rounded-lg shadow-xl px-4 py-3 min-w-[250px] z-[70] animate-slide-in-right flex items-start gap-3 cursor-pointer" onClick={() => { if (autoToast.kind === 'imagegen') { const notif = autoToast.notification; markImageGenRead([notif.id]); onOpenMySpaceImage?.(notif.data?.image_id || notif.job_id); setAutoToast(null); } else setNotifOpen(true); }}>
            {autoToast.kind === 'imagegen' && autoToast.notification?.data?.image_url ? <img src={autoToast.notification.data.image_url} alt="" loading="lazy" decoding="async" className="w-8 h-10 rounded-md object-cover shrink-0"/> : <div className="w-8 h-8 rounded-full bg-[#6b99ff]/10 flex items-center justify-center shrink-0 mt-0.5"><Bell size={14} className="text-[#6b99ff] animate-ring" /></div>}
            <div>{autoToast.kind === 'imagegen' ? <><p className="text-xs font-bold text-theme-text">Your recreated ad is ready</p><p className="text-[10px] text-theme-text-muted mt-0.5">Your ad for <span className="font-semibold text-theme-text">{autoToast.notification?.data?.advertiser || 'your source ad'}</span> is ready · <span className="text-[#4b3fd0] font-bold">View</span></p></> : <><p className="text-xs font-bold text-theme-text">New Ads Found!</p><p className="text-[10px] text-theme-text-muted mt-0.5">Ads scraped for {autoToast.type === 1 ? "advertiser" : autoToast.type === 2 ? "domain" : "keyword"} <span className="font-semibold text-theme-text">"{autoToast.keyword}"</span></p></>}
            </div>
            <button onClick={(e) => { e.stopPropagation(); setAutoToast(null); }} className="absolute top-2 right-2 text-theme-text-muted hover:text-theme-text">
              <X size={12} />
            </button>
            <style>{`
              @keyframes slideInRight {
                from { opacity: 0; transform: translateX(20px); }
                to { opacity: 1; transform: translateX(0); }
              }
              .animate-slide-in-right {
                animation: slideInRight 0.3s cubic-bezier(0.16, 1, 0.3, 1);
              }
              @keyframes ring {
                0% { transform: rotate(0); }
                25% { transform: rotate(15deg); }
                50% { transform: rotate(-15deg); }
                75% { transform: rotate(10deg); }
                100% { transform: rotate(0); }
              }
              .animate-ring {
                animation: ring 1.5s ease infinite;
                transform-origin: top center;
              }
            `}</style>
          </div>
        )}
      </div>

      {/* Installed phone app only: second header row with a full-width search
          bar (purple in AI mode, plain otherwise), like Flipkart/Myntra. Tapping
          it opens the search field + mode chips right there. The website keeps
          its search icon + full-screen overlay. */}
      {activePage !== "projects" && activePage !== "intelligence" && activePage !== "keywords-explorer" && (
        // Wrapper so the clear ✕ can sit beside (not inside) the bar's button.
        <div className={`relative hidden pwa:block w-full basis-full ${
          // The open search sits exactly on top of this bar; hide the bar under it.
          isPwaSearchOpen ? "invisible" : ""
        }`}>
        <button
          type="button"
          onClick={(e) => {
            // Installed phone app: remember where the bar is so the open search
            // drops in right there instead of jumping to the top of the screen.
            const r = e.currentTarget.getBoundingClientRect();
            const inPlace = isInstalledMobileNow();
            // Render the overlay synchronously, then focus its input inside this
            // same tap so the phone keyboard opens right away.
            flushSync(() => {
              setPwaSearchAnchor(inPlace ? { top: r.top } : null);
              setIsSearchOpenMobile(true);
            });
            document.querySelector("header input")?.focus();
          }}
          aria-label={t("search_placeholder", "Search")}
          className={`flex h-[44px] w-full items-stretch rounded-full shadow-sm transition-transform active:scale-[0.99] ${
            aiMode
              ? "bg-gradient-to-r from-[#6366f1] via-[#a855f7] to-[#4f46e5] p-0.5"
              : theme === "light"
                ? "border border-[#dfe2ee]"
                : "border border-theme-border"
          }`}
        >
          <span className={`flex min-w-0 flex-1 items-center gap-2.5 rounded-full bg-theme-card pl-4 ${localQuery ? "pr-12" : "pr-3"}`}>
            {aiMode ? (
              <Sparkles size={18} className="shrink-0 text-[#7c3aed]" />
            ) : (
              <Search size={18} strokeWidth={2.2} className="shrink-0 text-theme-text-muted" />
            )}
            <span
              translate="no"
              className={`notranslate min-w-0 flex-1 truncate text-left text-[14px] ${
                localQuery ? "text-theme-text" : "text-theme-text-muted"
              }`}
            >
              {localQuery ||
                (aiMode
                  ? t(
                      "ai_search_placeholder",
                      "Describe what you're looking for — e.g. Facebook video ads for weight loss in the US"
                    )
                  : normalSearchPlaceholder)}
            </span>
            {aiMode && !localQuery && (aiSearchLoading
              ? <Loader2 size={17} className="shrink-0 animate-spin text-[#7c3aed]" aria-label="AI is searching" />
              : <ArrowUp size={16} className="shrink-0 text-theme-text" />)}
          </span>
        </button>
        {/* Clear the current search right from the bar (no need to open it). */}
        {localQuery && (
          aiSearchLoading ? (
            <span className="absolute right-3 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center" aria-label="AI is searching">
              <Loader2 size={17} className="animate-spin text-[#7c3aed]" />
            </span>
          ) : (
            <button
              type="button"
              onClick={() => {
                setLocalQuery("");
                if (aiMode) {
                  onClearAiSearch?.();
                  return;
                }
                endProjectSearch();
                onSearch?.("", localSearchIn);
              }}
              aria-label={t("clear_search", "Clear search")}
              className="absolute right-2 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full bg-theme-text/[0.07] text-theme-text-secondary transition-transform active:scale-90"
            >
              <X size={16} strokeWidth={2.4} />
            </button>
          )
        )}
        </div>
      )}
    </header>
  );
};

export default Header;
