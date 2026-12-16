
// ─── API Configuration ────────────────────────────────────────────────────────
const GEMINI_API_KEY = "";
const GEMINI_BASE_URL = "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent";
import { calculateRunningDays } from '../utils/helper';
import { expandCountryFilterValues } from '../utils/countryFilter';
import { dedupeInFlight } from '../utils/requestDeduper';
import { ADMOB_FRONTEND_ENABLED } from '../constants';
import { getAiColorLabel } from '../utils/aiColorPalette';
const NAS_VIDEO_BASE_URL = (import.meta.env.VITE_NAS_VIDEO_URL || import.meta.env.VITE_NAS_BASE_URL || "").replace(/\/$/, '');

// ─── PAS API Configuration ────────────────────────────────────────────────────
const PAS_API_BASE = import.meta.env.VITE_PAS_API_BASE_URL || "";
import { disableEnvAuthFallback, getAuthToken, markFiltersForExpiry } from '../hooks/useAuth';
const getPASToken = () => getAuthToken();
const COMPETITOR_API_BASE = import.meta.env.VITE_NODE_API_URL || "http://localhost:5000/api";
const AD_AI_META_CACHE_TTL_MS = 5 * 60 * 1000;
const AD_AI_META_CACHE_MAX = 200;
const adAiMetaCache = new Map();
// These isolated indices are searchable normally, but do not carry the PAS
// AI-Meta contract used by AI filters and enrichment indicators.
const AI_META_UNSUPPORTED_NETWORKS = new Set(['admob', 'chatgptads']);

// ─── 401 Handler ─────────────────────────────────────────────────────────────
// Called whenever any API response returns 401. Clears auth state and redirects.
const LOGOUT_URL = (import.meta.env.VITE_PAS_API_BASE_URL || '') + '/logout';
let _loggingOut = false; // guard against duplicate /logout hits when many 401s fire in parallel
export const handle401 = () => {
  // Don't redirect on guest/share routes — those are public pages
  const path = window.location.pathname;
  /* v8 ignore next -- redundant guard: checkFor401() already returns on guest/share paths before ever calling handle401, so this is unreachable defensive code */
  if (path.startsWith('/guest/') || path.startsWith('/share/') || path === '/guest-landing') return;
  if (path.startsWith('/facebook/landing/advertiser/')) return;
  if (_loggingOut) return;
  _loggingOut = true;
  localStorage.removeItem('authToken');
  localStorage.removeItem('authUser');
  markFiltersForExpiry();
  disableEnvAuthFallback(import.meta.env.VITE_PAS_API_TOKEN || '');
  document.cookie = 'authToken=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/;';
  document.cookie = 'authToken=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/; domain=.poweradspy.com;';
  window.location.href = LOGOUT_URL;
};

/**
 * Check a fetch Response for 401 and redirect if found.
 * Also tries to parse message from JSON body for better error matching.
 */
const checkFor401 = async (res) => {
  if (res.status === 401) {
    // On guest/share/landing routes, silently ignore 401 — no redirect, no throw
    const path = window.location.pathname;
    if (path.startsWith('/guest/') || path.startsWith('/share/') || path === '/guest-landing') return;
    if (path.startsWith('/facebook/landing/advertiser/')) return;
    handle401();
    throw new Error('Unauthorized: Token expired');
  }
  // Some endpoints return 200 with { code: 401, message: "Unauthorized: Token expired" }
  // We can't consume the body here (stream can only be read once), so we rely on status only.
};
// const PAS_IMAGE_Domain = import.meta.env.VITE_PAS_IMAGE_DOMAIN || "";

// ─── Plan Access ─────────────────────────────────────────────────────────────
/**
 * Fetch plan access restrictions for the current user.
 * Returns { planId, allowedPlatforms, filters: { filterId: { enabled, reason? } } }
 */
export const fetchPlanAccess = async (network) => {
  const query = network && network !== 'all' ? `?network=${encodeURIComponent(Array.isArray(network) ? network.join(',') : network)}` : '';
  const token = getPASToken() || '';
  return dedupeInFlight(`plan-access:${token}:${query}`, async () => {
    const res = await fetch(`${PAS_API_BASE}/api/v1/auth/plan-access${query}`, {
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    });
    await checkFor401(res);
    if (!res.ok) return null;
    const json = await res.json();
    return json.data || null;
  });
};

/**
 * Unified capability decisions. Returns null while the new policy has not been
 * activated so callers can safely fall back to the legacy plan-access response
 * during rollout.
 */
export const fetchEntitlements = async () => {
  const token = getPASToken() || '';
  return dedupeInFlight(`entitlements:${token}`, async () => {
    const res = await fetch(`${PAS_API_BASE}/api/v1/auth/entitlements`, {
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    });
    await checkFor401(res);
    if (!res.ok) return null;
    const json = await res.json();
    return json.data || null;
  });
};

/**
 * Fetch the display-only plan/pricing catalog for the upgrade modal (PricingModal).
 * Which generation (legacy / 2026-restructure / both) is returned is controlled
 * server-side by config.pricing.activePlanGeneration — public endpoint, no auth.
 * Returns display-only plan data with structured monthly/yearly pricing and
 * independent cycle discounts resolved from config.json, or null on failure.
 */
export const fetchPlansCatalog = async () => {
  try {
    const res = await fetch(`${PAS_API_BASE}/api/v1/auth/plans-catalog`);
    if (!res.ok) return null;
    const json = await res.json();
    return json.data || null;
  } catch (_e) {
    return null;
  }
};

/**
 * Read the small AI metadata object used by AI-labelled detail surfaces.
 * Google requires its internal ES id; other platforms use the public ad id.
 */
export const fetchAdAiMeta = async ({ network, adId, internalId = null, signal } = {}) => {
  const normalizedNetwork = String(network || '').trim().toLowerCase();
  if (!normalizedNetwork || adId == null || adId === '') return null;

  const useInternalId = normalizedNetwork === 'google'
    && internalId != null
    && String(internalId).trim() !== '';
  const lookupId = String(useInternalId ? internalId : adId);
  const cacheKey = `${normalizedNetwork}:${useInternalId ? 'internal' : 'public'}:${lookupId}`;
  const cached = adAiMetaCache.get(cacheKey);
  if (cached?.expiresAt > Date.now()) {
    // Refresh insertion order so the bounded map also acts as a small LRU.
    adAiMetaCache.delete(cacheKey);
    adAiMetaCache.set(cacheKey, cached);
    return cached.value;
  }
  if (cached) adAiMetaCache.delete(cacheKey);

  const params = new URLSearchParams({ platform: normalizedNetwork });
  params.set(useInternalId ? 'internal_id' : 'ad_id', lookupId);

  try {
    const res = await fetch(`${PAS_API_BASE}/api/v1/common/getAdCategory?${params.toString()}`, {
      headers: {
        ...(getPASToken() ? { Authorization: `Bearer ${getPASToken()}` } : {}),
      },
      signal,
    });
    await checkFor401(res);
    if (!res.ok) return null;
    const payload = await res.json();
    const aiMeta = payload?.ai_meta ?? payload?.data?.ai_meta ?? null;
    if (!aiMeta || typeof aiMeta !== 'object' || Array.isArray(aiMeta)) return null;

    // Bound the session cache so repeated modal opens avoid duplicate ES reads
    // without allowing long browsing sessions to grow memory indefinitely.
    if (adAiMetaCache.size >= AD_AI_META_CACHE_MAX) {
      adAiMetaCache.delete(adAiMetaCache.keys().next().value);
    }
    adAiMetaCache.set(cacheKey, {
      value: aiMeta,
      expiresAt: Date.now() + AD_AI_META_CACHE_TTL_MS,
    });
    return aiMeta;
  } catch (error) {
    if (error?.name === 'AbortError') return null;
    return null;
  }
};

// ─── Onboarding (category / competitors / countries) ─────────────────────────
const authHeaders = () => ({
  'Content-Type': 'application/json',
  ...(getPASToken() ? { Authorization: `Bearer ${getPASToken()}` } : {}),
});

/** GET current onboarding status. Returns { needsOnboarding } or null on failure (fail-open on the caller's side). */
export const fetchOnboardingStatus = async () => {
  try {
    const res = await fetch(`${PAS_API_BASE}/api/v1/common/onboarding/status`, { headers: authHeaders() });
    await checkFor401(res);
    if (!res.ok) return null;
    const json = await res.json();
    return json.data || null;
  } catch {
    return null;
  }
};


/** Category search-as-you-type — reuses the existing /catsearch AI proxy. */
export const searchOnboardingCategory = async (query, topK = 5) => {
  const res = await fetch(`${PAS_API_BASE}/api/v1/common/catsearch`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({ query, top_k: topK }),
  });
  await checkFor401(res);
  if (!res.ok) return null;
  return res.json();
};

/** Save onboarding selections and mark the user as onboarded. */
export const saveOnboarding = async ({ major_category_id, major_category_name, sub_category_id, sub_category_name, competitors, countries }) => {
  const res = await fetch(`${PAS_API_BASE}/api/v1/common/onboarding`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({ major_category_id, major_category_name, sub_category_id, sub_category_name, competitors, countries }),
  });
  await checkFor401(res);
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new Error(json?.message || 'Failed to save onboarding preferences');
  return json?.data || null;
};

/**
 * Real advertiser names for the Competitors picker. Pass the already-selected
 * category (+ countries) so the list is the TOP ADVERTISERS IN THAT NICHE —
 * names the user actually recognizes — instead of a random site-wide list.
 */
export const fetchAdvertiserSuggestions = async (query, { majorCategoryName, countries } = {}) => {
  try {
    const params = new URLSearchParams();
    if (query) params.set('query', query);
    if (majorCategoryName) params.set('major_category_name', majorCategoryName);
    if (countries && countries.length) params.set('countries', countries.join(','));
    const res = await fetch(`${PAS_API_BASE}/api/v1/common/onboarding/advertiser-suggest?${params.toString()}`, { headers: authHeaders() });
    await checkFor401(res);
    if (!res.ok) return [];
    const json = await res.json();
    return json.data?.advertisers || [];
  } catch {
    return [];
  }
};

export const fetchCompetitorSuggestions = async (query, { majorCategoryName, countries } = {}) => {
  try {
    const params = new URLSearchParams();
    if (query) params.set('query', query);
    if (majorCategoryName) params.set('major_category_name', majorCategoryName);
    if (countries && countries.length) params.set('countries', countries.join(','));
    const res = await fetch(`${PAS_API_BASE}/api/v1/common/onboarding/competitor-suggest?${params.toString()}`, { headers: authHeaders() });
    await checkFor401(res);
    if (!res.ok) return [];
    const json = await res.json();
    return json.data?.competitors || [];
  } catch {
    return [];
  }
};

/** Instant preview — trending / top advertisers / longest-running for the chosen category+countries+competitors. */
export const fetchOnboardingPreview = async ({ major_category_id, major_category_name, sub_category_id, countries, competitors }) => {
  const res = await fetch(`${PAS_API_BASE}/api/v1/common/onboarding/preview-results`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({ major_category_id, major_category_name, sub_category_id, countries, competitors }),
  });
  await checkFor401(res);
  if (!res.ok) return { trending: [], topAdvertisers: [], longestRunning: [] };
  const json = await res.json();
  return json.data || { trending: [], topAdvertisers: [], longestRunning: [] };
};


// ─── Helpers ──────────────────────────────────────────────────────────────────
const NAS_BASE_URL = (import.meta.env.VITE_NAS_BASE_URL || "").replace(/\/$/, '');
// Since the 2026-06-21 SFTP migration the NAS stores BOTH images and videos under
// /<bucket>/stream/ on the same content host (the old dedicated nas-video-api
// endpoint is gone). So VITE_NAS_VIDEO_URL is optional — when it's unset we fall
// back to the shared NAS base. Without this fallback the `/stream/` branch below
// and the videoUrl gate in mapAdToCard resolve against an empty base, so the UI
// silently leaks the original source CDN URL instead of serving the NAS copy.

export const resolveNasUrl = (url) => {
  if (!url || typeof url !== 'string') return url;
  if (url.startsWith('http')) return url;
  if (url.includes('PowerAdspy') || url.includes('pasimages') || url.includes('pasvideos')) {
    return `${NAS_BASE_URL}${url.startsWith('/') ? '' : '/'}${url}`;
  }
  if (url.includes('/stream/')) {
    return `${NAS_VIDEO_BASE_URL}${url.startsWith('/') ? '' : '/'}${url}`;
  }
  return url;
};

// Extract a YouTube video ID from any of the common URL shapes and return a
// player-embed URL. Used to render YouTube ads (whose playable link arrives in
// `ad_url`, not `video_url`) through an iframe, since <video> can't decode a
// YouTube watch page. Returns null for non-YouTube input so callers can use
// the result directly in a truthy check.
export const getYoutubeEmbedUrl = (url) => {
  if (!url || typeof url !== 'string') return null;
  let m;
  let videoId = null;
  if ((m = url.match(/youtu\.be\/([A-Za-z0-9_-]{6,})/))) videoId = m[1];
  else if ((m = url.match(/youtube\.com\/embed\/([A-Za-z0-9_-]{6,})/))) videoId = m[1];
  else if ((m = url.match(/youtube\.com\/shorts\/([A-Za-z0-9_-]{6,})/))) videoId = m[1];
  else if ((m = url.match(/youtube\.com\/v\/([A-Za-z0-9_-]{6,})/))) videoId = m[1];
  else if ((m = url.match(/[?&]v=([A-Za-z0-9_-]{6,})/))) videoId = m[1];
  if (!videoId) return null;
  return `https://www.youtube.com/embed/${videoId}?autoplay=1&playsinline=1&rel=0`;
};

// Combined dispatcher — given an `ad_url`, return whichever platform embed
// URL fits, or null if none. Currently only YouTube — Facebook and Instagram
// ads carry the actual media URL in `image_url_original` (which mapAdToCard
// already routes into `ad.videoUrl`), so the FB watch-page or Ads Library URL
// in `ad_url` is never the right source for in-app playback on those networks.
export const getVideoEmbedUrl = (url) => getYoutubeEmbedUrl(url);

const BLOCKED_DASHBOARD_MEDIA_RE = /\/(pasimages|pasvideoes|pasvideos|pasimage|pasvideo)\/|bydefault_ads/i;

/**
 * Returns true when an ad only exposes media that the dashboard must not render.
 * A valid platform embed is a usable creative even when the stored thumbnail is
 * the generic `bydefault_ads` placeholder (common for older YouTube records).
 */
export const shouldHideAdForBlockedMedia = (ad = {}) => {
  const mediaUrls = [
    ad.thumbnail,
    ad.videoUrl,
    ad.videoUrlFallback,
    ...(Array.isArray(ad.carouselMedia) ? ad.carouselMedia : []),
  ];
  const hasBlockedMedia = mediaUrls.some(
    (url) => typeof url === 'string' && BLOCKED_DASHBOARD_MEDIA_RE.test(url),
  );

  if (!hasBlockedMedia) return false;

  // Pinterest: old ads still carry the legacy "pasimages/..." folder name in
  // image_url_original — that's the migrated storage path, not a dead link
  // (unlike bydefault_ads placeholders). Render it instead of hiding the ad.
  if (ad.network === 'pinterest' && ad.imageOriginalUrl) return false;

  const embedUrl = getVideoEmbedUrl(ad.videoOriginalUrl || ad.adUrl);
  return !embedUrl;
};

// Route a remote image through our backend so the browser sees same-origin-style
// bytes with CORS headers — needed to embed CDN images in a canvas/PDF without
// running into the cross-origin canvas-taint restriction.
export const fetchImageBlob = async (imageUrl) => {
  if (!imageUrl) return null;
  const proxyUrl = `${PAS_API_BASE}/api/v1/common/image-proxy?url=${encodeURIComponent(imageUrl)}`;
  const token = getPASToken();
  const res = await fetch(proxyUrl, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  await checkFor401(res);
  if (!res.ok) throw new Error(`image-proxy ${res.status}`);
  return res.blob();
};

export const fetchImageAsDataUrl = async (imageUrl) => {
  if (!imageUrl) return null;
  const blob = await fetchImageBlob(imageUrl);
  return await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error || new Error('FileReader failed'));
    reader.readAsDataURL(blob);
  });
};

export const formatNumber = (n) => {
  if (n === undefined || n === null || n === '') return null;
  const num = Number(n);
  if (isNaN(num) || num === 0) return null;
  if (num >= 1_000_000) return (num / 1_000_000).toFixed(1).replace(/\.0$/, '') + 'M';
  if (num >= 1_000) return (num / 1_000).toFixed(1).replace(/\.0$/, '') + 'K';
  return String(num);
};

const formatDate = (dateStr) => {
  if (!dateStr) return '';
  try {
    // Database date/datetime strings represent a producer calendar day. Parse
    // the leading date directly so an attached positive timezone offset cannot
    // roll Aug 21 back to Aug 20 when the card is formatted in UTC.
    if (typeof dateStr === 'string') {
      const calendar = dateStr.trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
      if (calendar) {
        const [, year, month, day] = calendar;
        const calendarDate = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
        return calendarDate.toLocaleDateString('en-US', {
          day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC',
        });
      }
    }
    // UNIX_TIMESTAMP() in MySQL returns seconds; JS Date expects milliseconds
    const d = (typeof dateStr === 'number' && dateStr < 1e10)
      ? new Date(dateStr * 1000)
      : new Date(dateStr);
    // Force UTC so dates stored as midnight UTC don't roll ±1 day in local timezone
    return d.toLocaleDateString('en-US', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  } catch {
    return String(dateStr);
  }
};

const toUtcDayIndex = (value) => {
  if (value == null || value === '') return NaN;
  const normalized = String(value).trim();
  if (!normalized) return NaN;
  const match = normalized.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (match) {
    const [, year, month, day] = match;
    return Math.floor(Date.UTC(Number(year), Number(month) - 1, Number(day)) / 86400000);
  }
  const parsed = new Date(normalized);
  if (Number.isNaN(parsed.getTime())) return NaN;
  return Math.floor(parsed.getTime() / 86400000);
};

// Derive aspect ratio string from width/height or image_size
const deriveAspectRatio = (raw) => {
  const w = Number(raw.width) || 0;
  const h = Number(raw.height) || 0;
  if (w > 0 && h > 0) {
    const ratio = w / h;
    if (Math.abs(ratio - 16 / 9) < 0.1) return '16:9';
    if (Math.abs(ratio - 9 / 16) < 0.1) return '9:16';
    if (Math.abs(ratio - 4 / 5) < 0.15) return '4:5';
    if (Math.abs(ratio - 1) < 0.1) return '1:1';
    if (Math.abs(ratio - 3 / 2) < 0.1) return '3:2';
    return `${w}:${h}`;
  }
  if (raw.image_size) return raw.image_size;
  return '';
};

// Map numeric platform IDs (from the 'platform' field in raw API responses) to network names
const PLATFORM_ID_TO_NETWORK = {
  1: 'facebook',
  2: 'instagram',
  3: 'youtube',
  4: 'google',
  5: 'native',
  6: 'linkedin',
  7: 'reddit',
  8: 'quora',
  9: 'pinterest',
  10: 'tiktok',
  11: 'twitter',
  12: 'gdn',
  18: 'google',
  19: 'admob',
  21: 'chatgptads',
};

const normalizeNetworkSlug = (value) => {
  if (value == null || value === '') return '';
  if (typeof value === 'number') {
    return PLATFORM_ID_TO_NETWORK[value] || String(value).toLowerCase();
  }
  return String(value).trim().toLowerCase();
};

const isFrontendVisibleNetwork = (value) =>
  ADMOB_FRONTEND_ENABLED || normalizeNetworkSlug(value) !== 'admob';

const sanitizeFrontendNetworkList = (networks = []) => {
  const values = Array.isArray(networks) ? networks : [];
  return values.filter(isFrontendVisibleNetwork);
};

const getSafeFallbackNetwork = (activePlatform) => {
  const normalized = normalizeNetworkSlug(activePlatform);
  if (normalized && isFrontendVisibleNetwork(normalized)) return normalized;
  return 'facebook';
};

const getRawAdNetwork = (raw = {}) =>
  normalizeNetworkSlug(
    raw.network ??
    raw.badgeNetwork ??
    raw.platform ??
    raw.platform_name
  );

const sanitizeFrontendRawAds = (rawAds = []) => {
  const values = Array.isArray(rawAds) ? rawAds : [];
  if (ADMOB_FRONTEND_ENABLED) return values;
  return values.filter((raw) => isFrontendVisibleNetwork(getRawAdNetwork(raw)));
};

const sanitizeFrontendMeta = (meta) => {
  if (ADMOB_FRONTEND_ENABLED || !meta || typeof meta !== 'object') return meta || {};

  const next = { ...meta };

  if (Array.isArray(next.networksWithData)) {
    next.networksWithData = sanitizeFrontendNetworkList(next.networksWithData);
  }

  if (next.total && typeof next.total === 'object' && !Array.isArray(next.total)) {
    next.total = Object.fromEntries(
      Object.entries(next.total).filter(([network]) => isFrontendVisibleNetwork(network))
    );
  }

  return next;
};

// Map ad type — supports more granular types from API
const mapAdType = (type) => {
  const t = (type || '').toLowerCase().trim();
  if (t === 'image') return 'image';
  if (t === 'video') return 'video';
  if (t === 'carousel') return 'carousel';
  // DB value is plural ('STORIES', confirmed on instagram_ad.type) — 'story'
  // (singular) was the only variant checked here, so every Stories ad fell
  // through to the 'image' default below.
  if (t === 'story' || t === 'stories') return 'stories';
  if (t === 'reel') return 'reel';
  if (t === 'text') return 'text';
  if (t === 'nativead' || t === 'native ad' || t === 'native_ad') return 'native_ad';
  if (t === 'banner') return 'banner';
  if (t === 'display' || t === 'responsive_display') return 'display';
  if (t === 'discovery') return 'discovery';
  if (t === 'text-image' || t === 'text_image') return 'text-image';
  if (t === 'organic search' || t === 'organic_search') return 'organic_search';
  return 'image';
};

// Calculate engagement rate from raw counts
const calcEngRate = (raw) => {  
  const likes = Number(raw.likes) || 0;
  const comments = Number(raw.comment) || 0;
  const shares = Number(raw.share) || 0;
  const views = Number(raw.views) || Number(raw.impression) || 0;
  if (views <= 0) return null;
  const rate = ((likes + comments + shares) / views) * 100;
  return rate > 0 ? rate.toFixed(1) + '%' : null;
};

// Calculate engagements per day
const calcEngPerDay = (raw) => {
  const likes = Number(raw.likes) || 0;
  const comments = Number(raw.comment) || 0;
  const shares = Number(raw.share) || 0;
  const days = Number(raw.days_running) || 1;
  const total = likes + comments + shares;
  if (total <= 0) return null;
  const perDay = Math.round(total / days);
  return perDay > 0 ? formatNumber(perDay) : null;
};

const firstNonEmptyString = (...values) => {
  for (const value of values) {
    if (typeof value !== 'string') continue;
    const trimmed = value.trim();
    if (trimmed) return trimmed;
  }
  return null;
};




// A carousel's per-card titles arrive as ONE string joined with "||," (or "||").
// The stored title is capped at 255 chars, so a long carousel comes back cut
// mid-title ("…md.||,Fra k"). Returns null for a plain (non-carousel) title.
//   titles — one entry per stored card, cut-off tail fragment dropped
//   title  — what to show for slides that have no stored title of their own:
//            the shared title when every stored card has the same one; ''
//            when the cut hides titles that differ (unknown, so show nothing
//            rather than the wrong one)
const TITLE_STORAGE_LIMIT = 255;
const parseCarouselTitles = (val) => {
  if (typeof val !== 'string' || !val) return null;
  const sep = val.includes('||,') ? '||,' : (val.includes('||') ? '||' : null);
  if (!sep) return null;
  const wasCut = val.length >= TITLE_STORAGE_LIMIT && !val.endsWith(sep);
  let titles = val.split(sep).map((s) => s.replace(/\|+$/, '').trim()).filter(Boolean);
  if (wasCut && titles.length > 1) titles = titles.slice(0, -1);
  const unique = [...new Set(titles)];
  const title = unique.length === 1 ? unique[0] : (wasCut ? '' : (titles[0] || ''));
  return { titles, title };
};

export const mapAdToCard = (raw) => {
  const resolvedNetwork = (raw.platform_network || raw.network || PLATFORM_ID_TO_NETWORK[Number(raw.platform)] || '').toLowerCase();
  const isAdmob = resolvedNetwork === 'admob';
  const isGoogleTransparency = resolvedNetwork === 'google' && Number(raw.platform) === 18;
  const isTikTok = resolvedNetwork.toLowerCase() === 'tiktok' || !!raw.video_cover;
  const mappedAdType = mapAdType(raw.type);
  const nasVideoPath = typeof raw.nas_video_url === 'string' ? raw.nas_video_url.trim() : '';
  const hasUsableNasVideo = nasVideoPath
    && !/defaultimage\.(?:jpe?g|png|gif|mp4)$/i.test(nasVideoPath);
  // NAS-cached copy of the creative — used as the primary source when present
  // (and the base URL is configured). `liveVideoUrl` is the live CDN URL the
  // ad shipped with; it's the primary when there's no NAS copy and the runtime
  // fallback when the NAS copy is missing or 410s/expires. Keep all three views
  // (MasonryCard, AdDetailModal, AnalyticsModal) resolving through these two so
  // their video sources never diverge.
  const nasVideoUrl = (hasUsableNasVideo && NAS_VIDEO_BASE_URL)
    ? `${NAS_VIDEO_BASE_URL}${nasVideoPath.startsWith('/') ? '' : '/'}${nasVideoPath}`
    : '';
  const liveVideoUrl = isGoogleTransparency
    ? resolveNasUrl(raw.video_url_original || raw.video_url || '')
    : resolvedNetwork === 'quora'
    ? (resolveNasUrl(raw.image_url_original || '') || resolveNasUrl(raw.video_url || ''))
    : (resolveNasUrl(raw.video_url || '') || resolveNasUrl(raw.image_url_original || ''));
  const transparencyPrimaryUrl = isGoogleTransparency
    ? resolveNasUrl(raw.image_video_url || '')
    : '';
  const transparencyIsVideoType = isGoogleTransparency && mappedAdType === 'video';
  const transparencyPrimaryIsVideo = isGoogleTransparency
    && /\.(?:mp4|webm|mov|m4v|ogv|ogg)(?:$|[?#])/i.test(transparencyPrimaryUrl);
  const gtOriginalImageUrl = resolveNasUrl(raw.image_url_original || '');
  const transparencyOtherMedia = isGoogleTransparency
    ? (Array.isArray(raw.othermultimedia) ? raw.othermultimedia : [])
        .map(resolveNasUrl)
        .filter((url) => typeof url === 'string' && url && !url.includes('DefaultImage'))
    : [];
  const transparencyCountryDetails = isGoogleTransparency
    ? (() => {
        if (Array.isArray(raw.country_details)) return raw.country_details;
        if (typeof raw.country_details === 'string') {
          try {
            const parsed = JSON.parse(raw.country_details);
            return Array.isArray(parsed) ? parsed : [];
          } catch {
            return [];
          }
        }
        return [];
      })()
    : [];
  const transparencyWindow = (() => {
    if (!isGoogleTransparency || !transparencyCountryDetails.length) return null;
    const validRows = transparencyCountryDetails
      .map((detail) => ({
        firstSeen: detail?.first_seen ?? null,
        lastSeen: detail?.last_seen ?? null,
        firstSeenDay: toUtcDayIndex(detail?.first_seen),
        lastSeenDay: toUtcDayIndex(detail?.last_seen),
      }))
      .filter((detail) =>
        Number.isFinite(detail.firstSeenDay) &&
        Number.isFinite(detail.lastSeenDay) &&
        detail.lastSeenDay >= detail.firstSeenDay
      );
    if (!validRows.length) return null;
    const first = validRows.reduce((earliest, row) =>
      row.firstSeenDay < earliest.firstSeenDay ? row : earliest
    );
    const last = validRows.reduce((latest, row) =>
      row.lastSeenDay > latest.lastSeenDay ? row : latest
    );
    return {
      firstSeenRaw: first.firstSeen,
      lastSeenRaw: last.lastSeen,
      runningDays: (last.lastSeenDay - first.firstSeenDay) + 1,
    };
  })();
  const transparencyRunningDays = (() => {
    if (transparencyWindow) return transparencyWindow.runningDays;
    if (!isGoogleTransparency) return null;
    const firstSeenDay = toUtcDayIndex(raw.first_seen);
    const lastSeenDay = toUtcDayIndex(raw.last_seen);
    if (!Number.isFinite(firstSeenDay) || !Number.isFinite(lastSeenDay) || lastSeenDay < firstSeenDay) {
      return null;
    }
    return (lastSeenDay - firstSeenDay) + 1;
  })();
  // Search responses usually hydrate `post_owner` from SQL, but ES-only
  // fallbacks can still expose the same advertiser under network-specific
  // dotted field names. Prefer any real owner value and never synthesize a
  // fake "Unknown" label for ordinary search results.
  const advertiserName = firstNonEmptyString(
    raw.post_owner,
    raw.post_owner_name,
    raw['facebook_ad_post_owners.post_owner_name'],
    raw['facebook_ad_post_owners.post_owner_name_exactly'],
    raw['instagram_ad_post_owners.post_owner_name'],
    raw['instagram_ad_post_owners.post_owner_name_exactly'],
    raw['gdn_ad_post_owners.post_owner_name'],
    raw['gdn_ad_post_owners.post_owner_name_exactly'],
    raw['native_ad_post_owners.post_owner_name'],
    raw['native_ad_post_owners.post_owner_name_exactly'],
    raw['reddit_ad_post_owners.post_owner_name'],
    raw['pinterest_ad_post_owners.post_owner_name'],
    raw['pinterest_ad_post_owners.post_owner_name_exactly'],
    raw['quora_ad_post_owners.post_owner_name'],
    raw['linkedin_ad_post_owners.post_owner_name'],
    raw['linkedin_ad_post_owners.post_owner_name_exactly'],
  );
  const aiMeta = (() => {
    if (AI_META_UNSUPPORTED_NETWORKS.has(resolvedNetwork)) return null;
    const value = raw.ai_meta ?? raw.aiMeta ?? raw.ai ?? null;
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
    if (typeof value !== 'string' || !value.trim()) return null;
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
    } catch {
      return null;
    }
  })();
  // Source filtering can return a partial object; match the backend marker contract.
  const hasCompleteAiMeta = aiMeta && ['ad_type', 'intent', 'hook', 'offering_type'].every((field) => {
    const value = aiMeta[field];
    return Array.isArray(value)
      ? value.length > 0
      : value !== undefined && value !== null && String(value).trim() !== '';
  });
  const aiMetaMarker = AI_META_UNSUPPORTED_NETWORKS.has(resolvedNetwork)
    ? false
    : raw.has_ai_meta ?? raw.hasAiMeta;
  const card = {
    id: raw.ad_id || raw.sql_id || raw.id,
    internalId: raw.id ?? raw.sql_id ?? null,
    advertiser: isAdmob ? (raw.post_owner ?? null) : advertiserName,
    advertiserImage: raw.post_owner_image ? `${raw.post_owner_image}` : null,
    date: formatDate(
      isGoogleTransparency
        ? raw.last_seen
        : raw.post_date
    ),
    // Google Transparency date filters run against the top-level last_seen field,
    // so the grid must render that same value to avoid mismatched cards.
    lastSeen: formatDate(raw.last_seen),
    firstSeen: formatDate(transparencyWindow?.firstSeenRaw ?? raw.first_seen),
    // IMAGE ads whose NAS image isn't ready yet are flagged preview_unavailable by the
    // backend — show a placeholder (don't fall back to an expiring source URL). The real
    // image appears once NAS is populated (the next search sends image_video_url again).
    thumbnail: raw.preview_unavailable === true
      ? ''
      : (() => {
          const t = isGoogleTransparency
            ? (transparencyIsVideoType
              ? (resolveNasUrl(raw.thumbnail || '') ||
                gtOriginalImageUrl ||
                (!transparencyPrimaryIsVideo ? transparencyPrimaryUrl : ''))
              : (!transparencyPrimaryIsVideo
                ? transparencyPrimaryUrl
                : resolveNasUrl(raw.thumbnail || '')))
            : resolveNasUrl(raw.video_cover || (raw.image_video_url ? `${raw.image_video_url}` : (raw.image_url_original || raw.image_url || '')));
          // The backend stores "/DefaultImage.jpg" as the variant image for ads with no
          // creative (e.g. TEXT ads). It's a dead path that 404s and renders as "preview
          // unavailable" — same marker filtered from carouselMedia below. Treat it as no
          // thumbnail so those ads fall through to the title-based text preview instead.
          return (typeof t === 'string' && t.includes('DefaultImage')) ? '' : t;
        })(),
    previewUnavailable: raw.preview_unavailable === true,
    // NAS-cached video first; fall through to the live CDN URL when there's no
    // NAS copy (or VITE_NAS_VIDEO_URL is unset, which would otherwise yield a
    // relative `/stream/...` path that 404s against the app origin).
    videoUrl: isGoogleTransparency
      ? (transparencyPrimaryIsVideo ? transparencyPrimaryUrl : '')
      : nasVideoUrl || liveVideoUrl,
    // Played when `videoUrl` fails at runtime. When NAS is the primary this is
    // the live CDN URL, so a NAS 410/expiry transparently falls back to the CDN.
    // For Quora without a NAS copy the primary is image_url_original and this is
    // the video_url alternate. Empty when there's no distinct fallback.
    videoUrlFallback: isGoogleTransparency
      ? ''
      : nasVideoUrl
      ? liveVideoUrl
      : (resolvedNetwork === 'quora' && resolveNasUrl(raw.image_url_original || ''))
        ? resolveNasUrl(raw.video_url || '')
        : '',
    likes: formatNumber(raw.likes),
    comments: formatNumber(raw.comment || raw.comments),
    // YouTube's search and insights responses expose this metric as `view`.
    views: formatNumber(raw.views ?? raw.view),
    shares: formatNumber(raw.share || raw.shares),
    impressions: formatNumber(raw.impression || raw.impressions),
    // Transparency delivery values are ranges, not exact engagement counts.
    // Keep the structured data intact for AnalyticsModal instead of coercing
    // it through formatNumber (which intentionally only accepts scalars).
    impressionRange: isGoogleTransparency && raw.impressions && typeof raw.impressions === 'object'
      ? {
          min: raw.impressions.min ?? null,
          max: raw.impressions.max ?? null,
          operator: raw.impressions.operator ?? null,
        }
      : null,
    countryDetails: transparencyCountryDetails,
    firstSeenRaw: transparencyWindow?.firstSeenRaw ?? raw.first_seen ?? null,
    lastSeenRaw: transparencyWindow?.lastSeenRaw ?? raw.last_seen ?? null,
    lastShownRaw: raw.last_shown ?? null,
    postDateRaw: raw.post_date ?? null,
    title: parseCarouselTitles(raw.ad_title)?.title ?? (raw.ad_title || ''),
    carouselMedia: (() => {
      let val = isGoogleTransparency
        ? transparencyOtherMedia
        : raw.ad_image_video || raw.carousel_media;
      if (typeof val === 'string' && val.trim().startsWith('[') && val.trim().endsWith(']')) {
        try { val = JSON.parse(val); } catch (e) { }
      }
      // Drop slides resolving to the backend's "DefaultImage" placeholder — it's
      // a dead path that renders as "preview unavailable" and otherwise pollutes
      // carousels that are full of valid creatives. Same marker the advertiser
      // avatar guards against ("DefaultImage.jpg").
      const notDefault = (u) => typeof u === 'string' && !u.includes('DefaultImage');
      if (Array.isArray(val)) return val.map(resolveNasUrl).filter(notDefault);
      if (typeof val !== 'string' || !val) return [];
      const sep = val.includes('||,') ? '||,' : (val.includes('||') ? '||' : null);
      if (!sep) return [resolveNasUrl(val)].filter(notDefault);
      return val.split(sep).map(s => s.trim()).filter(Boolean).map(resolveNasUrl).filter(notDefault);
    })(),
    carouselTitles: (() => {
      const val = raw.ad_title;
      if (Array.isArray(val)) return val;
      return parseCarouselTitles(val)?.titles ?? [];
    })(),
    subtitle: raw.news_feed_description || '',
    adText : raw.ad_text || '',
    adType: (() => {
      if (isTikTok) return 'video';
      if (isGoogleTransparency) return mappedAdType;      // Quora can store image-backed creatives with a TEXT type. Normalize
      // those ads to IMAGE so cards and Analytics use the same classification.
      if (mappedAdType === 'text' && resolvedNetwork === 'quora' && (
        raw.preview_unavailable !== true &&
        [raw.image_url_original, raw.image_url, raw.image_video_url].some(url => (
          typeof url === 'string' && url.trim() && !url.includes('DefaultImage')
        ))
      )) {
        return 'image';
      }
      // Reddit text ads sometimes carry a real image — promote them to 'image' so
      // the card renders the creative instead of the title-only text fallback.
      if (mappedAdType === 'text' && resolvedNetwork === 'reddit' && (raw.image_url_original || raw.image_video_url)) {
        return 'image';
      }
      return mappedAdType;
    })(),
    // AdMob's own type vocabulary (INTERSTITIAL_OR_NATIVE, PLAY_STORE_AD, etc.)
    // doesn't fit the shared image/video/carousel `adType` above — mapAdType()
    // has no matching case for it and silently falls back to 'image'. Keep the
    // ORIGINAL raw value here so admob-only UI can look up its real label from
    // the SDUI `ad_types` filter instead of showing the wrong badge.
    rawAdType: isAdmob ? (raw.type || null) : null,
    // Preserve the payload type for the visible badge. Transparency creatives
    // can use a different renderer when image_video_url contains media.
    renderType: isGoogleTransparency
      ? (transparencyIsVideoType || transparencyPrimaryIsVideo
        ? 'video'
        : transparencyPrimaryUrl ? 'image' : mappedAdType)
      : null,
    textImageTitle: raw.text_image_title || '',
    adUrl: raw.ad_url || raw.library_url || '',
    tiktokLibraryUrl: isTikTok ? (raw.library_url || '') : '',
    metaAdUrl: raw.meta_ad_url || '',
    adPosition: raw.ad_position || '',
    destinationUrl: isGoogleTransparency ? raw.destination_url || null : raw.destination_url || '',
    redirectUrl: raw.redirect_url || null,
    network: resolvedNetwork,
    platform: Number(raw.platform) || null,
    subnetwork: isGoogleTransparency
      ? (raw.subnetwork ? String(raw.subnetwork).toUpperCase() : null)
      : null,
    isGoogleTransparency,
    // Preserve the complete public platform-18 contract for the detail and
    // analytics views. These stay nullable; the frontend must not manufacture
    // scraper values when Google did not provide them.
    advertiserId: isGoogleTransparency ? raw.advertiser_id || null : null,
    regionCode: isGoogleTransparency ? raw.region_code || null : null,
    source: isGoogleTransparency ? raw.source || null : null,
    version: isGoogleTransparency ? raw.version || null : null,
    countries: isGoogleTransparency || isAdmob
      ? (Array.isArray(raw.country)
        ? raw.country
        : typeof raw.country === 'string'
          ? raw.country.split(',').map((value) => value.trim()).filter(Boolean)
          : [])
      : [],
    language: isGoogleTransparency ? raw.language || null : null,
    imageOriginalUrl: isGoogleTransparency
      ? gtOriginalImageUrl || null
      : (resolvedNetwork === 'pinterest' ? (resolveNasUrl(raw.image_url_original || '') || null) : null),
    videoOriginalUrl: isGoogleTransparency ? liveVideoUrl || null : null,
    // YouTube DISPLAY ads are surfaced under GDN. Show the GDN badge while
    // keeping network:'youtube' so ad-detail / insights still route to YouTube.
    badgeNetwork: raw.ad_origin === 'youtube_display' ? 'gdn' : resolvedNetwork,
    // YouTube display ad surfaced under GDN — drives the YouTube source marker on the card.
    ytSourced: raw.ad_origin === 'youtube_display',
    verified: raw.verified === 1,
    isMetaLib: Number(raw.platform) === 15 && ['facebook', 'instagram'].includes(resolvedNetwork),
    postOwnerId: raw.post_owner_id || '',
    adId: raw.ad_id || raw.sql_id || raw.id || '',
    // New fields for updated cards
    status: raw.status || '',
    popularity: (() => {
      // The backend ships popularity in three different shapes depending on
      // platform / endpoint:
      //   1. Object: { max, current }
      //   2. JSON-encoded string: '{"max":75,"current":75}'   (Node API
      //      JSON.stringify-s the object before sending it down)
      //   3. Plain number or numeric string
      // The old `raw.popularity?.current ?? raw.popularity` chain only
      // handled (1) and (3); (2) fell through to Number(string)→NaN and
      // collapsed every popularity to null, which both hid the badge and
      // broke any sort that relied on the field.
      const v = raw.popularity;
      if (v == null || v === '') return null;
      const extract = (obj) => obj?.current ?? obj?.max ?? obj?.score ?? obj?.value ?? null;
      if (typeof v === 'object') {
        const n = Number(extract(v));
        return Number.isFinite(n) && n > 0 ? n : null;
      }
      if (typeof v === 'string') {
        const trimmed = v.trim();
        if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
          try {
            const parsed = JSON.parse(trimmed);
            const n = Number(extract(parsed) ?? parsed);
            return Number.isFinite(n) && n > 0 ? n : null;
          } catch { /* fall through to plain Number() below */ }
        }
        const n = Number(trimmed);
        return Number.isFinite(n) && n > 0 ? n : null;
      }
      const n = Number(v);
      return Number.isFinite(n) && n > 0 ? n : null;
    })(),
    runningDays: transparencyRunningDays ?? calculateRunningDays({
      lastSeen: raw.last_seen,
      postDate: raw.post_date,
      firstSeen: raw.first_seen,
    }),
    occurrenceCount: raw.occurrence_count == null ? null : Number(raw.occurrence_count),
    leadScore: raw.lead_score == null ? null : Number(raw.lead_score),
    cta: raw.call_to_action || '',
    keywords: raw.tags || raw.keyword || '',
    aspectRatio: isTikTok ? '9:16' : deriveAspectRatio(raw),
    adLanguage: raw.lang_detect || raw.language || raw.ad_language || '',
    // Numeric average spend surfaced from ES (the field the Ad Budget filter
    // ranges on). Kept strictly numeric so the card can show it as a fallback
    // when there's no lower/upper meta-ad-budget range. The qualitative tag
    // (TikTok's High/Medium/Low) lives in `budget`, not here.
    adBudget: (() => {
      const n = raw.averageBudget ?? raw.ad_budget ?? raw.avg_ad_budget;
      const num = n != null && n !== '' ? Number(n) : NaN;
      return Number.isFinite(num) && num > 0 ? num : null;
    })(),
    lowerBudget: raw.lowerBudget != null ? Number(raw.lowerBudget) : null,
    upperBudget: raw.upperBudget != null ? Number(raw.upperBudget) : null,
    engRate: calcEngRate(raw),
    engPerDay: calcEngPerDay(raw),
    industry: raw.industry || '',
    category: (() => {
      const c = raw.category || raw.ad_category || '';
      const s = String(c).trim();
      return s && s.toLowerCase() !== 'default' ? s : '';
    })(),
    budget: (() => {
      if (!isTikTok) return raw.budget ?? null;
      const normalized = String(raw.budget ?? '').trim().toLowerCase();
      if (normalized === 'low') return 'Low';
      if (normalized === 'high') return 'High';
      // TikTok's legacy UI and budget taxonomy use Medium as the fallback for
      // records whose enrichment value is missing or stored as "None"/"NA".
      return 'Medium';
    })(),
    ctr: raw.ctr ?? null,
    hideType: raw.ad_type ?? raw.hideType ?? null,
    builtWith: raw.built_with || null,
    builtWithFunnel: raw.built_with_analytics_tracking || null,
    affiliateData: raw.affiliate_data || null,
    // Preserve AI metadata for lightweight surfaces such as AdDetailModal.
    // Most indices expose `ai`; production Facebook retains `ai_meta`.
    // Search feeds may also provide only this boolean to avoid carrying the
    // full AI object through every result; the modal reads details lazily.
    hasAiMeta: typeof aiMetaMarker === 'boolean' ? aiMetaMarker : Boolean(hasCompleteAiMeta),
    ai_meta: aiMeta,
    marketPlatformUrls: (() => {
      const v = raw.market_platform_urls;
      if (!v) return null;
      if (typeof v === 'object') return v;
      try { return JSON.parse(v); } catch { return null; }
    })(),
  };

  // ChatGPT Ads: no likes/comments/shares/impressions exist for this ad surface. The card
  // shows how often the ad was seen (hits), its landing domain and every country it was
  // seen in (the backend sends `country` as an array of names).
  if (resolvedNetwork === 'chatgptads') {
    return {
      ...card,
      likes: null,
      comments: null,
      shares: null,
      views: null,
      impressions: null,
      popularity: null,
      timesSeen: Number(raw.hits) > 0 ? Number(raw.hits) : null,
      domain: raw.domain || '',
      countries: Array.isArray(raw.country)
        ? raw.country
        : typeof raw.country === 'string' && raw.country
          ? raw.country.split(',').map((value) => value.trim()).filter(Boolean)
          : [],
      subtitle: raw.newsfeed_description || raw.news_feed_description || '',
      runningDays: raw.days_running ?? card.runningDays ?? null,
    };
  }

  if (!isAdmob) return card;

  // AdMob payload fields are nullable by contract. Preserve producer nulls
  // instead of manufacturing placeholders, derived dates, or source fallbacks.
  return {
    ...raw,
    ...card,
    advertiser: raw.post_owner ?? null,
    advertiserImage: raw.post_owner_image ?? null,
    date: raw.post_date == null ? null : formatDate(raw.post_date),
    firstSeen: raw.first_seen == null ? null : formatDate(raw.first_seen),
    lastSeen: raw.last_seen == null ? null : formatDate(raw.last_seen),
    thumbnail: raw.image_video_url ?? raw.image_url ?? null,
    videoUrl: raw.video_url ?? null,
    videoUrlFallback: null,
    title: raw.ad_title ?? null,
    subtitle: raw.newsfeed_description ?? null,
    adText: raw.ad_text ?? null,
    textImageTitle: null,
    adUrl: raw.ad_url ?? null,
    metaAdUrl: null,
    adPosition: raw.ad_position ?? null,
    destinationUrl: raw.destination_url ?? null,
    redirectUrl: raw.redirect_url ?? null,
    subnetwork: raw.sub_network ?? null,
    source: raw.source ?? null,
    version: raw.version ?? null,
    imageOriginalUrl: raw.image_url_original ?? null,
    postOwnerId: raw.post_owner_id ?? null,
    status: raw.status ?? null,
    // Keep the indexed value when present; otherwise preserve the calculated
    // first_seen/last_seen fallback from the shared card mapping.
    runningDays: raw.days_running ?? card.runningDays ?? null,
    cta: null,
    keywords: null,
    aspectRatio: raw.ad_image_size ?? null,
    adLanguage: null,
    industry: null,
    category: null,
  };
};

// ─────────────────────────────────────────────────────────────────────────────
// Hide Ad / Hide Advertiser / Favourite Ad
// ─────────────────────────────────────────────────────────────────────────────

const PLATFORM_ROUTE_MAP = {
  facebook: 'facebook',
  instagram: 'instagram',
  youtube: 'youtube',
  google: 'google',
  gdn: 'gdn',
  native: 'native',
  linkedin: 'linkedin',
  reddit: 'reddit',
  quora: 'quora',
  pinterest: 'pinterest',
  tiktok: 'tiktok',
  admob: 'admob',
  chatgptads: 'chatgptads',
};

const HIDDEN_STATE_CACHE_MS = 30 * 1000;
const hiddenStateCache = new Map();
const hiddenStateGeneration = new Map();

const hiddenStateCacheKey = (platformRoute) => `${getPASToken() || ''}:${platformRoute}`;

export const invalidateHiddenAndFavouritesCache = (network) => {
  const platformRoute = PLATFORM_ROUTE_MAP[(network || 'facebook').toLowerCase()] || 'facebook';
  const cacheKey = hiddenStateCacheKey(platformRoute);
  hiddenStateCache.delete(cacheKey);
  hiddenStateGeneration.set(cacheKey, (hiddenStateGeneration.get(cacheKey) || 0) + 1);
};

/**
 * Hide ad (type=2), hide advertiser (type=1), or favourite ad (type=3).
 * @param {Object} params
 * @param {string} params.network - Platform name (facebook, instagram, etc.)
 * @param {number|string} params.adId - The ad_id
 * @param {number|string} params.postOwnerId - The post_owner_id (required for type=1)
 * @param {1|2|3} params.type - 1=hide advertiser, 2=hide ad, 3=favourite ad
 * @returns {Promise<Object>}
 */
export const hideAds = async ({ network, adId, postOwnerId, type }) => {
  const platformRoute = PLATFORM_ROUTE_MAP[(network || 'facebook').toLowerCase()] || 'facebook';
  const body = {
    ad_id: adId,
    type,
    // user_id: 72479,
    post_owner_id: postOwnerId || null,
  };

  const res = await fetch(`${PAS_API_BASE}/api/v1/${platformRoute}/ads/hide_ads`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${getPASToken()}`,
    },
    body: JSON.stringify(body),
  });

  await checkFor401(res);
  if (!res.ok) throw new Error(`hide_ads failed: ${res.status}`);
  const json = await res.json();
  invalidateHiddenAndFavouritesCache(network);
  return json;
};

/**
 * Un-hide ad (type=2), un-hide advertiser (type=1), or un-favourite ad (type=3).
 * @param {Object} params
 * @param {string} params.network - Platform name
 * @param {number|string} params.adId - The ad_id
 * @param {number|string} params.postOwnerId - The post_owner_id
 * @param {1|2|3} params.type - 1=unhide advertiser, 2=unhide ad, 3=unfavourite ad
 * @returns {Promise<Object>}
 */
export const unHideAds = async ({ network, adId, postOwnerId, type }) => {
  const platformRoute = PLATFORM_ROUTE_MAP[(network || 'facebook').toLowerCase()] || 'facebook';
  const body = {
    ad_id: adId,
    type,
    post_owner_id: postOwnerId || null,
  };

  const res = await fetch(`${PAS_API_BASE}/api/v1/${platformRoute}/ads/un-hide`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${getPASToken()}`,
    },
    body: JSON.stringify(body),
  });

  await checkFor401(res);
  if (!res.ok) throw new Error(`un-hide failed: ${res.status}`);
  const json = await res.json();
  invalidateHiddenAndFavouritesCache(network);
  return json;
};

/**
 * Fetch hidden advertisers, hidden ads, and favourite ads for a platform.
 * GET /api/v1/{platform}/ads/getHiddenPostOwners
 * @param {string} network - Platform name
 * @returns {Promise<{ hiddenAdvertiserIds: number[], hiddenAdIds: number[], favouriteAdIds: number[] }>}
 */
export const fetchHiddenAndFavourites = async (network) => {
  const platformRoute = PLATFORM_ROUTE_MAP[(network || 'facebook').toLowerCase()] || 'facebook';
  const cacheKey = hiddenStateCacheKey(platformRoute);
  const cached = hiddenStateCache.get(cacheKey);
  if (cached && Date.now() - cached.storedAt < HIDDEN_STATE_CACHE_MS) return cached.data;
  const requestGeneration = hiddenStateGeneration.get(cacheKey) || 0;

  return dedupeInFlight(`hidden-state:${cacheKey}`, async () => {
    try {
      const res = await fetch(`${PAS_API_BASE}/api/v1/${platformRoute}/ads/getHiddenPostOwners`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${getPASToken()}`,
        },
        body: JSON.stringify({}),
      });
      await checkFor401(res);
      if (!res.ok) return { hiddenAdvertiserIds: [], hiddenAdIds: [], favouriteAdIds: [] };
      const json = await res.json();
      const data = {
        hiddenAdvertiserIds: json.data || [],
        hiddenAdIds: json.addata || [],
        favouriteAdIds: json.favorite || [],
      };
      // A hide/favourite mutation may have completed while this read was in
      // flight. Never let that older response repopulate the invalidated cache.
      if ((hiddenStateGeneration.get(cacheKey) || 0) === requestGeneration) {
        hiddenStateCache.set(cacheKey, { data, storedAt: Date.now() });
      }
      return data;
    } catch {
      return { hiddenAdvertiserIds: [], hiddenAdIds: [], favouriteAdIds: [] };
    }
  });
};

// ─────────────────────────────────────────────────────────────────────────────
// Gemini AI Service
// ─────────────────────────────────────────────────────────────────────────────

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Calls the Gemini API with a text prompt.
 * Includes exponential backoff retry logic (up to 5 retries).
 */
export const fetchGemini = async (prompt, retryCount = 0) => {
  try {
    const response = await fetch(`${GEMINI_BASE_URL}?key=${GEMINI_API_KEY}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] })
    });
    if (!response.ok) {
      if (response.status === 429 && retryCount < 5) {
        await delay(Math.pow(2, retryCount) * 1000);
        return fetchGemini(prompt, retryCount + 1);
      }
      throw new Error('Failed to connect to AI service');
    }
    const data = await response.json();
    return data.candidates?.[0]?.content?.parts?.[0]?.text;
  } catch (error) {
    if (retryCount < 5) {
      await delay(Math.pow(2, retryCount) * 1000);
      return fetchGemini(prompt, retryCount + 1);
    }
    throw error;
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// PAS Ad Intelligence API
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Fetches ads from the PAS API based on filters.
 *
 * @param {object} filters - Current filter state from useSDUI hook
 * @returns {Promise<Array>} Array of ad objects mapped for AdCard
 */
/**
 * Builds the search API payload from filter state.
 * Exported so the dashboard share feature can capture it.
 */
// Per-platform filter support map — which platforms support each filter field.
// Used by buildSearchPayload to skip irrelevant fields when querying specific platforms.
// Also exported so App.jsx can decide whether to skip TikTok or generic API calls entirely.
const AI_META_NETWORKS = [
  'facebook', 'instagram', 'youtube', 'gdn', 'native', 'linkedin',
  'reddit', 'quora', 'pinterest', 'google', 'tiktok',
];

export const FILTER_PLATFORM_SUPPORT = {
  likes:          ['facebook', 'instagram', 'youtube', 'linkedin', 'reddit', 'tiktok', 'quora'],
  shares:         ['facebook', 'tiktok'],
  comments:       ['facebook', 'instagram', 'youtube', 'linkedin', 'reddit', 'tiktok', 'quora'],
  impressions:    ['facebook', 'instagram', 'linkedin', 'tiktok'],
  popularity:     ['facebook', 'instagram', 'linkedin', 'tiktok'],
  adBudget:       ['facebook', 'instagram', 'youtube', 'tiktok'],
  ctr:            ['tiktok'],
  views:          ['youtube'],
  cta:            ['facebook', 'instagram', 'youtube', 'linkedin', 'reddit', 'quora'],
  gender:         ['facebook', 'instagram'],
  age:            ['facebook', 'instagram'],
  verified:       ['facebook', 'instagram', 'youtube', 'linkedin'],
  verified_filter:['facebook', 'instagram', 'youtube', 'linkedin'],
  meta_ads_lib:   ['facebook', 'instagram'],
  ad_position:    ['facebook', 'youtube', 'admob'],
  ad_sub_position:['google', 'admob'],
  image_size:     ['gdn', 'admob'],
  admob_network_filter: ['admob'],
  sub_network_filter: ['admob'],
  sub_network: ['admob'],
  admob_source_app_filter: ['admob'],
  source_app_filter: ['admob'],
  source_app: ['admob'],
  admob_lead_score_range: ['admob'],
  leadScoreRange: ['admob'],
  admob_occurrence_count_range: ['admob'],
  occurrenceCountRange: ['admob'],
  admob_active_days_range: ['admob'],
  activeDaysRange: ['admob'],
  native_network: ['native'],
  // AdMob and ChatGPT Ads are intentionally excluded: neither index exposes
  // the PAS AI-Meta fields required by AI filters. Keep the individual AI
  // fields explicit too, so a mixed request can drop only an ineligible
  // network instead of rejecting the complete search.
  has_ai_meta:    AI_META_NETWORKS,
  ai_ad_type:     AI_META_NETWORKS,
  ai_intent:      AI_META_NETWORKS,
  ai_hook:        AI_META_NETWORKS,
  ai_offering_type: AI_META_NETWORKS,
  ai_offer_type:  AI_META_NETWORKS,
  ai_colors:      AI_META_NETWORKS,
  ai_category_id: AI_META_NETWORKS,
  ai_subcategory_id: AI_META_NETWORKS,
  language:       ['facebook', 'instagram', 'youtube', 'gdn', 'native', 'linkedin', 'reddit', 'quora', 'tiktok', 'pinterest', 'google', 'chatgptads'],
};

// These capabilities are bounded by the platform matrix/data model. SDUI may
// narrow them, but stale filter metadata must not re-enable AdMob for AI or
// Language searches when its index does not expose those fields.
const MATRIX_BOUND_CAPABILITIES = new Set([
  'has_ai_meta',
  'ai_ad_type',
  'ai_intent',
  'ai_hook',
  'ai_offering_type',
  'ai_offer_type',
  'ai_colors',
  'ai_category_id',
  'ai_subcategory_id',
  'language',
]);

// SDUI option labels remain configuration data. This allowlist only defines
// the logical request keys accepted by the API's AI-Meta filter contract.
const AI_META_FILTER_KEYS = [
  'ai_ad_type',
  'ai_intent',
  'ai_hook',
  'ai_offering_type',
  'ai_offer_type',
  'ai_colors',
  'ai_category_id',
  'ai_subcategory_id',
];

// Chip removal intentionally leaves an empty array in SDUI state. Treat that
// as inactive at the API boundary so a removed AI filter cannot keep
// `has_ai_meta` enabled behind an otherwise unrelated filter selection.
const hasActiveFilterValue = (value) => {
  if (Array.isArray(value)) return value.length > 0;
  return value !== undefined && value !== null && value !== '' && value !== false;
};

// Returns true if at least one platform in `nets` supports the named filter field.
// Accepts an optional dynamic map (from config) that overrides the hardcoded fallback.
const platformSupports = (nets, field, dynamicMap) => {
  const configured = dynamicMap && dynamicMap[field];
  const configuredNetworks = Array.isArray(configured)
    ? configured
    : configured == null
      ? null
      : [configured];
  const hardcoded = FILTER_PLATFORM_SUPPORT[field];
  const supported = MATRIX_BOUND_CAPABILITIES.has(field) && configuredNetworks && hardcoded
    ? configuredNetworks.filter((network) => hardcoded.includes(String(network).toLowerCase()))
    : configuredNetworks || hardcoded;
  if (!supported) return true; // unknown field — pass through
  // ALL tab sends 'all' as platform — treat it as supporting every filter
  if (nets.some(p => p.toLowerCase() === 'all')) return true;
  return nets.some(p => supported.includes(p.toLowerCase()));
};

export const buildSearchPayload = (filters = {}) => {
  const {
    searchQuery, searchIn, searchTerms, exactSearch, activePlatforms, activePlatform, selCategories, selCountries, sortBy,
    sortDirection,
    filterPlatformSupport: dynamicPlatformSupport,
  } = filters;

  // Merge dynamic config map over hardcoded fallback — config wins for known fields
  const platformSupportMap = dynamicPlatformSupport
    ? { ...FILTER_PLATFORM_SUPPORT, ...dynamicPlatformSupport }
    : FILTER_PLATFORM_SUPPORT;

  // Scoped helper using the merged map
  const ps = (nets, field) => platformSupports(nets, field, platformSupportMap);

  // DS may use VIDEO/TEXT_IMAGE while SDUI stores Video/Text Image. Compare
  // these tokens without separators, then emit the backend's underscore form.
  const normalizeAdTypeToken = (value) => String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, '');

  // Helper: return value if non-empty, else 'NA'
  const v = (val) => {
    if (val === undefined || val === null || val === '' || val === false) return 'NA';
    if (Array.isArray(val)) return val.length > 0 ? val : 'NA';
    // Range object with empty bounds → treat as "not set"
    if (typeof val === 'object') {
      const hasMin = val.min !== undefined && val.min !== null && val.min !== '';
      const hasMax = val.max !== undefined && val.max !== null && val.max !== '';
      if (!hasMin && !hasMax) return 'NA';
    }
    return val;
  };

  // Flexible lookup — tries multiple possible SDUI filter _id names for the same field
  const pick = (...keys) => {
    for (const k of keys) {
      const val = filters[k];
      if (val !== undefined && val !== null) return val;
    }
    return undefined;
  };

  // Migration aliases can remain in session storage as empty or NA values.
  // Ignore those markers so a newer alias with a real selection still reaches
  // the backend instead of being serialized as type=NA.
  const pickMeaningful = (...keys) => {
    for (const k of keys) {
      const val = filters[k];
      const values = Array.isArray(val) ? val : [val];
      if (values.some((item) => item !== undefined && item !== null &&
        item !== '' && item !== false && String(item).trim().toUpperCase() !== 'NA')) {
        return val;
      }
    }
    return undefined;
  };

  // Range fields — try every reasonable SDUI _id variant
  const likesRange = pick('likes', 'like', 'likes_range', 'engagement_likes');
  const sharesRange = pick('shares', 'share', 'shares_range', 'engagement_shares');
  const commentsRange = pick('comments', 'comment', 'comments_range', 'engagement_comments');
  const impressionsRange = pick('impressions', 'impression', 'impressions_range', 'engagement_impressions');
  const viewsRange = pick('views_range_filter', 'view', 'views', 'video_views', 'views_range', 'view_count');
  const popularityRange = pick('popularity', 'popularity_score', 'popularity_range');
  const adBudgetRange = pick('adBudget', 'ad_budget', 'avg_ad_budget');
  const ctrRange = pick('ctr', 'ctr_filter', 'ctr_range');
  const selectedPlatforms = [
    ...(Array.isArray(activePlatforms) ? activePlatforms : []),
    ...(activePlatform && !Array.isArray(activePlatform) ? [activePlatform] : []),
  ]
    .map((platform) => String(platform || '').trim().toLowerCase())
    .filter(Boolean);
  const admobSelected =
    filters.isAllTab === true ||
    selectedPlatforms.includes('all') ||
    selectedPlatforms.includes('admob');
  const ADMOB_POSTER_SORT_MAP = {
    lead_score: 'lead_score',
    top_ranked: 'lead_score',
    poster_intelligence_score: 'poster_intelligence_score',
    poster_intelligence: 'poster_intelligence_score',
    occurrence_count: 'occurrence_count',
    most_seen: 'occurrence_count',
    active_days: 'days_running',
    days_running: 'days_running',
  };
  const explicitAdmobPosterSort = String(
    pick('admobPosterSort', 'admob_poster_sort', 'admob_poster_rank_filter') ?? ''
  ).trim();
  const leadScoreRange = pick('leadScoreRange', 'admob_lead_score_range');
  const occurrenceCountRange = pick('occurrenceCountRange', 'admob_occurrence_count_range');
  const activeDaysRange = pick('activeDaysRange', 'admob_active_days_range');
  const implicitAdmobPosterSort = (() => {
    if (!admobSelected || explicitAdmobPosterSort) return '';
    const raw = String(sortBy ?? '').trim().toLowerCase();
    if (raw === 'lead_score' || raw === 'top_ranked') return 'lead_score';
    if (raw === 'poster_intelligence_score' || raw === 'poster_intelligence') return 'poster_intelligence_score';
    if (raw === 'occurrence_count' || raw === 'most_seen') return 'occurrence_count';
    if (raw === 'active_days') return 'days_running';
    return '';
  })();
  const admobPosterSort = (() => {
    const raw = String(explicitAdmobPosterSort || implicitAdmobPosterSort).trim().toLowerCase();
    return raw ? (ADMOB_POSTER_SORT_MAP[raw] || raw) : '';
  })();
  // TikTok categorical budget — scan all filterValues keys for any array containing Low/Medium/High
  const tiktokBudget = (() => {
    const CATEGORICAL = new Set(['low', 'medium', 'high']);
    const isCategorical = (x) => typeof x === 'string' && CATEGORICAL.has(x.toLowerCase());
    for (const k of Object.keys(filters)) {
      if (k === '_autoSortField' || k === 'filterPlatformSupport') continue;
      const val = filters[k];
      const arr = Array.isArray(val) ? val : (val != null && val !== false ? [val] : []);
      const cats = arr.filter(isCategorical).map(x => x.charAt(0).toUpperCase() + x.slice(1).toLowerCase());
      if (cats.length > 0) return cats;
    }
    return [];
  })();

  // Other filter fields
  const categories = pick('categories', 'category');
  const cta_filter = pick('cta_filter', 'cta', 'call_to_action');
  const country_filter = pick('country_filter', 'country', 'countries', 'geo', 'location', 'targeting_country');
  // SDUI has deployed this filter under several ids. AI Search writes the
  // live filter's id, so include every known alias or a valid AI type can be
  // lost at the final request boundary and become type=NA.
  const ad_type = pickMeaningful('ad_type', 'ad_types', 'ad_type_filter', 'type', 'adType');
  const adPositionFilter = pick('ad_position_filter', 'ad_position', 'position');
  const adSubPosition = pick('ad_sub_position', 'ad_sub_position_filter', 'adSubPosition', 'subposition', 'sub_position');
  const gender = pick('gender', 'gender_filter', 'gender_selector');
  const ageFilter = pick('age_filter', 'age', 'ageRange', 'age_range', 'lower_age', 'lowerAge');
  // Parse age ranges like ["13-17", "25-34"] → lower_age = min start, upper_age = max end
  const parsedAge = (() => {
    if (!ageFilter) return { lower: undefined, upper: undefined };
    if (typeof ageFilter === 'object' && !Array.isArray(ageFilter)) {
      return {
        lower: ageFilter.min ?? ageFilter.lower ?? ageFilter.lower_age ?? ageFilter.lowerAge,
        upper: ageFilter.max ?? ageFilter.upper ?? ageFilter.upper_age ?? ageFilter.upperAge,
      };
    }
    // AI planning stores continuous bounds as [lower, upper], while the UI
    // stores bracket labels such as "25-34". Preserve the numeric form here.
    const isNumericAgeBound = (value) => value !== null && value !== undefined &&
      String(value).trim() !== '' && Number.isFinite(Number(value));
    if (Array.isArray(ageFilter) && ageFilter.length === 2 && ageFilter.every(isNumericAgeBound)) {
      return { lower: Number(ageFilter[0]), upper: Number(ageFilter[1]) };
    }
    if (typeof ageFilter === 'number' || (typeof ageFilter === 'string' && !ageFilter.includes('-') && !ageFilter.includes('+'))) {
      return { lower: ageFilter, upper: pick('upper_age', 'upperAge') };
    }
    const ranges = Array.isArray(ageFilter) ? ageFilter : [ageFilter];
    if (ranges.length === 0) return { lower: undefined, upper: undefined };
    let minAge = Infinity, maxAge = -Infinity;
    for (const r of ranges) {
      const str = String(r);
      if (str.includes('+')) {
        const num = parseInt(str);
        if (!isNaN(num)) { minAge = Math.min(minAge, num); maxAge = Math.max(maxAge, num); }
      } else if (str.includes('-')) {
        const [lo, hi] = str.split('-').map(Number);
        if (!isNaN(lo)) minAge = Math.min(minAge, lo);
        if (!isNaN(hi)) maxAge = Math.max(maxAge, hi);
      }
    }
    return {
      lower: minAge !== Infinity ? minAge : undefined,
      upper: maxAge !== -Infinity ? maxAge : undefined,
    };
  })();
  const lower_age = parsedAge.lower;
  const upper_age = parsedAge.upper;
  const subcategoryVal = pick('subcategory');
  const industryFilter = pick('industry', 'industry_filter');
  const ecommerce = pick('ecommerce_platform_filter', 'ecommerce', 'ecommerce_filter', 'ecommerce_platform');
  const source = pick('source', 'source_filter');
  const admobNetwork = pick('admob_network_filter', 'sub_network_filter', 'sub_network', 'subNetwork');
  const admobSourceApp = pick('admob_source_app_filter', 'source_app_filter', 'source_app', 'sourceApp');
  const funnel = pick('funnel_filter', 'funnel');
  const affiliate = pick('affiliate_network_filter', 'affiliate', 'affiliate_filter', 'affiliate_network', 'affiliates');
  const nativeNetwork = pick('native_network_filter', 'nativeNetwork', 'native_network');
  const languageFilter = pick('language', 'lang', 'language_filter');
  const lang = pick('lang', 'language', 'language_filter');
  const commentdata = pick('commentdata');
  const verified = pick('verified_filter', 'verified', 'is_verified');
  const metaAdsLib = pick('meta_ads_lib_filter', 'meta_ads_lib', 'meta_ads_library');
  const googleTransparencyAds = pick(
    'google_transparency_ads',
    'google_transparency_filter',
  );
  const googleTransparencySubnetwork = pick(
    'google_transparency_subnetwork',
    'google_transparency_platform',
  );
  const googleTransparencyRequested =
    googleTransparencyAds === true ||
    googleTransparencyAds === 1 ||
    googleTransparencyAds === 'true';
  const market_platform = pick('market_platform', 'marketing_platform_filter', 'marketing_platform', 'marketingPlatform');
  const post_date_btn_sort = pick('post_date_btn_sort');
  const first_seen_btn_sort = pick('first_seen_btn_sort');
  const seen_btn_sort = pick('seen_btn_sort');
  const domain_date_btn_sort = pick('domain_date_btn_sort');

  // Date presets/custom ranges are carried through the selected date dimension
  // for AI Search. Unlike numeric/range filters, a custom date object must not
  // be collapsed to "NA" by the generic value helper; the common API
  // normalizes it into the canonical timestamp pair.
  const dateFilterValue = (value) => {
    if (value && typeof value === 'object' && !Array.isArray(value) && (
      value.startDate !== undefined || value.start_date !== undefined ||
      value.endDate !== undefined || value.end_date !== undefined
    )) return value;
    return v(value);
  };
  const imageSize = pick('image_size_filter', 'image_size', 'size');
  const hasAiMeta = pick('has_ai_meta', 'hasAiMeta');
  const hasAiMetaRequested = hasAiMeta === true || hasAiMeta === 1 || hasAiMeta === '1' || hasAiMeta === 'true';
  const aiMetaFilterPayload = Object.fromEntries(
    AI_META_FILTER_KEYS
      .filter((key) => hasActiveFilterValue(filters[key]))
      .map((key) => [key, filters[key]]),
  );
  const hasActiveAiMetaFilters = Object.keys(aiMetaFilterPayload).length > 0;
  const effectiveHasAiMetaRequested = hasAiMetaRequested || hasActiveAiMetaFilters;

  // Build a map of ad type value → platform_applicability from config options passed in
  const adTypeOptions = filters.adTypeOptions || [];
  const selectedTypes = Array.isArray(ad_type) ? ad_type : (ad_type ? [ad_type] : []);
  const restrictedPlatforms = selectedTypes.reduce((acc, t) => {
    const opt = adTypeOptions.find(o => normalizeAdTypeToken(o.value) === normalizeAdTypeToken(t));
    const platforms = opt?.platform_applicability;
    if (Array.isArray(platforms) && platforms.length > 0) {
      platforms.forEach(p => acc.add(p.toLowerCase()));
    }
    return acc;
  }, new Set());

  const requestedNetworks = sanitizeFrontendNetworkList(
    activePlatforms?.length
      ? activePlatforms.map(p => p.toLowerCase())
      : [getSafeFallbackNetwork(activePlatform)]
  );
  const baseNetworks = requestedNetworks.length > 0
    ? requestedNetworks
    : [getSafeFallbackNetwork(activePlatform)];
  // The toggle is valid whenever Google is among the selected networks. If
  // Google is removed, ignore any stale persisted value.
  const googleTransparencyEnabled =
    googleTransparencyRequested &&
    baseNetworks.includes('google');

  const networks = restrictedPlatforms.size > 0
    ? baseNetworks.filter(p => restrictedPlatforms.has(p))
    : baseNetworks;

  // Fallback: if intersection is empty (user's platform doesn't support the selected ad type),
  // use the user's actual selected platforms so the API returns "No ads found" naturally.
  const finalNetworks = networks.length > 0 ? networks : baseNetworks;
  const aiMetaNetworks = effectiveHasAiMetaRequested
    ? finalNetworks.filter((network) =>
      ps([network], 'has_ai_meta') &&
      Object.keys(aiMetaFilterPayload).every((field) => ps([network], field))
    )
    : finalNetworks;

  // For AI-Meta searches send the already narrowed list even when the UI is on
  // All. This is a client-side safety net; the common controller repeats the
  // same applicability check so stale clients cannot reintroduce a leak.
  const resolvedNetworks = googleTransparencyEnabled ? ['google'] : aiMetaNetworks;

  // youtube_display_ads: include YouTube DISPLAY ads (ad_origin === 'youtube_display' —
  // the ads surfaced under GDN) EXCEPT when the selection already covers GDN. The ALL
  // tab expands into every platform slug (which includes 'gdn'), so a single 'gdn'-
  // presence check covers both "ALL" and "GDN alone/combined" — in both cases the GDN
  // surface renders those display ads, and we'd duplicate them.
  // - Alone YouTube        → true
  // - ALL selected         → false  (activePlatforms includes 'gdn')
  // - GDN selected (alone or combined) → false
  // - Any other combo (no GDN) → true
  const youtube_display_ads = !resolvedNetworks.includes('gdn');

  // AI Search can send several keywords or advertisers as a list. Lists go out
  // as arrays; a single value keeps the string form.
  const searchList = Array.isArray(searchTerms) && searchTerms.length > 0 ? searchTerms : null;
  const keyword = searchIn === 'keyword' ? (searchList || searchQuery || 'NA') : 'NA';
  const advertiser = searchIn === 'advertiser' ? (searchList || searchQuery || 'NA') : 'NA';
  const domain = searchIn === 'domain' ? (searchQuery || 'NA') : 'NA';

  // Category: prefer adcategory from nested filter, then filterValues.categories, fallback to selCategories
  const adcategoryDirect = pick('adcategory');
  const resolvedCategories = adcategoryDirect
    ? (Array.isArray(adcategoryDirect) ? adcategoryDirect : [adcategoryDirect])
    : (categories?.length ? categories : (selCategories || []));
  const adcategory = resolvedCategories.length ? resolvedCategories : 'NA';

  // TikTok industry: ordered array — category name(s) first, then subcategories.
  // If a dedicated industry filter is set, use it directly.
  // Otherwise build from adcategory + subcategory: [category, ...subcategories]
  const resolvedIndustry = (() => {
    if (Array.isArray(industryFilter) && industryFilter.length > 0) return industryFilter;
    const cats = adcategoryDirect
      ? (Array.isArray(adcategoryDirect) ? adcategoryDirect : [adcategoryDirect])
      : [];
    const subs = Array.isArray(subcategoryVal) ? subcategoryVal : (subcategoryVal ? [subcategoryVal] : []);
    if (cats.length === 0 && subs.length === 0) return [];
    // Category names first, then subcategories (no duplicates)
    const result = [];
    cats.forEach(cat => result.push(cat));
    subs.forEach(sub => { if (!result.includes(sub)) result.push(sub); });
    return result;
  })();

  // Country: prefer filterValues match, fallback to selCountries passed from App
  const rawCountry = (() => {
    if (Array.isArray(country_filter) && country_filter.length > 0) return country_filter;
    if (country_filter && !Array.isArray(country_filter)) return [country_filter];
    if (Array.isArray(selCountries) && selCountries.length > 0) return selCountries;
    return [];
  })();
  const expandedCountry = expandCountryFilterValues(rawCountry);
  const resolvedCountry = expandedCountry.length ? expandedCountry : 'NA';

  // lang: add 'un' when 'en' is present (mirrors PHP logic)
  const resolvedLang = v(lang) !== 'NA' ? v(lang) : v(languageFilter);
  const languageIsExplicit = resolvedLang !== 'NA';

  // ad_position: use ["FEED","VIDEOFEED"] when popularity or impressions filter is active
  // Only send ad_position when the user explicitly set it — no auto-default fallback.
  // Each backend controller ignores this field if the platform doesn't support it.
  const resolvedAdPosition = v(adPositionFilter) !== 'NA' ? adPositionFilter : 'NA';

  // Map sortBy → order_column — covers all common SDUI value aliases per sort option
  const SORT_MAP = {
    // Ad Seen Date. `created_at`/`newest` are SDUI display values; the
    // Common Ads Search wire contract is the lowercase `last_seen` field.
    newest: 'last_seen', latest: 'last_seen', new: 'last_seen',
    created_at: 'last_seen', '-created_at': 'last_seen',
    last_seen: 'last_seen', lastseen: 'last_seen',
    // Publication date remains a separate, explicit wire sort.
    post_date: 'post_date',
    // popular / popularity
    popular: 'popularity', popularity: 'popularity', popularity_score: 'popularity',
    '-popularity_score': 'popularity',
    // running longest
    running_longest: 'days_running', days_running: 'days_running', longest_running: 'days_running',
    running_days: 'days_running', '-running_days': 'days_running', 'ad running days': 'days_running', 'ad_running_days': 'days_running',
    'Ad Running Days': 'days_running', 'Ad running days': 'days_running', 'Running Longest': 'days_running',
    // AdMob Poster Intelligence ranking
    lead_score: 'lead_score', top_ranked: 'lead_score',
    poster_intelligence_score: 'poster_intelligence_score', poster_intelligence: 'poster_intelligence_score',
    occurrence_count: 'occurrence_count', most_seen: 'occurrence_count',
    active_days: 'days_running',
    // likes / engagement
    likes: 'likes', like: 'likes', likes_sort: 'likes', sort_likes: 'likes',
    '-engagement_score': 'likes',
    // comments
    comments: 'comment', comment: 'comment', comments_sort: 'comment',
    // shares
    shares: 'share', share: 'share', shares_sort: 'share',
    // impressions
    impressions: 'impression', impression: 'impression', impressions_sort: 'impression',
    '-impressions': 'impression',
    // Legacy aliases still resolve to the modern lowercase wire value.
    last_seen_sort: 'last_seen', '-last_seen_at': 'last_seen',
    // hits
    hits: 'hits', hit: 'hits',
    // domain
    domain: 'domain_date', domain_date: 'domain_date', domain_sort: 'domain_date',
    domain_reg_date: 'domain_date',
    domain_reg_sort: 'domain_date', 'domain registration date': 'domain_date',
    '-domain_reg_date': 'domain_date',
    // ad budget
    ad_budget: 'ad_budget', adbudget: 'ad_budget', budget: 'ad_budget', avg_ad_budget: 'ad_budget',
  };
  const globalSortInput = admobPosterSort ? (filters.sorting || '') : (sortBy || filters.sorting || '');
  const rawSort = String(globalSortInput || '').toLowerCase();
  // The default visible sort is Ad Seen Date, so keep the default wire field
  // aligned with that control instead of silently falling back to post_date.
  let order_column = SORT_MAP[rawSort] || SORT_MAP[globalSortInput] || 'last_seen';

  // Extra aggressive mapping for common sort variants
  if (rawSort.includes('domain')) order_column = 'domain_date';
  if (rawSort.includes('running') || rawSort.includes('days')) order_column = 'days_running';

  // When sort is Newest (default), auto-sort by the most-recently-changed range metric.
  // _autoSortField is set in useSDUI whenever a slider changes — tracks last user interaction.
  if (order_column === 'post_date' || order_column === 'last_seen') {
    const autoSortField = filters['_autoSortField'];
    const RANGE_SORT_MAP = {
      likes: 'likes', like: 'likes', likes_range: 'likes', engagement_likes: 'likes',
      shares: 'share', share: 'share', shares_range: 'share', engagement_shares: 'share',
      comments: 'comment', comment: 'comment', comments_range: 'comment', engagement_comments: 'comment',
      impressions: 'impression', impression: 'impression', impressions_range: 'impression', engagement_impressions: 'impression',
      views_range_filter: 'views', view: 'views', views: 'views', video_views: 'views', views_range: 'views', view_count: 'views',
      popularity: 'popularity', popularity_score: 'popularity', popularity_range: 'popularity',
      adBudget: 'ad_budget', ad_budget: 'ad_budget', avg_ad_budget: 'ad_budget',
      ctr: 'ctr', ctr_filter: 'ctr', ctr_range: 'ctr',
    };
    if (autoSortField && RANGE_SORT_MAP[autoSortField]) {
      order_column = RANGE_SORT_MAP[autoSortField];
    } else if (v(ctrRange) !== 'NA') order_column = 'ctr';
    else if (v(popularityRange) !== 'NA') order_column = 'popularity';
    else if (v(likesRange) !== 'NA') order_column = 'likes';
    else if (v(sharesRange) !== 'NA') order_column = 'share';
    else if (v(commentsRange) !== 'NA') order_column = 'comment';
    else if (v(impressionsRange) !== 'NA') order_column = 'impression';
    else if (v(viewsRange) !== 'NA') order_column = 'views';
    else if (v(adBudgetRange) !== 'NA') order_column = 'ad_budget';
  }

  const payload = {
    // Keep the transport contract for the visible All tab: the client asks for
    // `all`, while the backend intersects that request with the authenticated
    // plan's allowed platforms.  `resolvedNetworks` is still used above/below
    // for platform-specific filter shaping. Google Transparency is an explicit
    // Google-only mode, so it retains its narrowed request.
    network: filters.isAllTab === true && !googleTransparencyEnabled && !effectiveHasAiMetaRequested
      ? 'all'
      : resolvedNetworks,
    admobPosterSort: admobPosterSort || 'NA',
    leadScoreRange: ps(resolvedNetworks, 'leadScoreRange') ? v(leadScoreRange) : 'NA',
    occurrenceCountRange: ps(resolvedNetworks, 'occurrenceCountRange') ? v(occurrenceCountRange) : 'NA',
    activeDaysRange: ps(resolvedNetworks, 'activeDaysRange') ? v(activeDaysRange) : 'NA',
    youtube_display_ads,
    // user_id: 281,
    advertiser,
    domain,
    keyword,
    // Modern requests carry the explicit order_column/order_by pair. Keep
    // legacy flags disabled so network-specific parsers cannot override it.
    newest_sort: 'NA',
    running_longest_sort: order_column === 'days_running' ? 'running_longest_sort' : 'NA',
    last_seen_sort: 'NA',
    likes_sort: order_column === 'likes' ? 'likes_sort' : 'NA',
    comments_sort: order_column === 'comment' ? 'comments_sort' : 'NA',
    shares_sort: order_column === 'share' ? 'shares_sort' : 'NA',
    hits_sort: order_column === 'hits' ? 'hits_sort' : 'NA',
    domain_sort: order_column === 'domain_date' ? 'domain_sort' : 'NA',
    impression_sort: order_column === 'impression' ? 'impression_sort' : 'NA',
    popularity_sort: order_column === 'popularity' ? 'popularity_sort' : 'NA',
    views_sort: order_column === 'views' ? 'views_sort' : 'NA',
    adBudget_sort: order_column === 'ad_budget' ? 'adBudget_sort' : 'NA',
    // Preserve custom last-seen ranges for the common-search normalizer.
    // The generic value helper treats arbitrary objects as range objects with
    // min/max bounds, so it would otherwise discard { startDate, endDate }.
    seen_btn_sort: dateFilterValue(seen_btn_sort),
    first_seen_btn_sort: dateFilterValue(first_seen_btn_sort),
    post_date_btn_sort: dateFilterValue(post_date_btn_sort),
    domain_date_btn_sort: dateFilterValue(domain_date_btn_sort),
    // Per-platform filter skipping: only include filter fields that at least one
    // resolved network supports. Unsupported fields are sent as 'NA' so the backend
    // ignores them cleanly.
    // CTA, Gender, and Age are request-wide filters. Preserve their selected
    // values for every network regardless of SDUI platform_applicability.
    call_to_action: v(cta_filter),
    adcategory,
    country: resolvedCountry,
    state: 'NA',
    city: 'NA',
    type: (() => {
      const raw = v(ad_type);
      if (raw === 'NA') return 'NA';
      const vals = Array.isArray(raw) ? raw : [raw];
      return vals.map(t => String(t).trim().replace(/[\s-]+/g, '_').toUpperCase());
    })(),
    ad_position: resolvedAdPosition,
    gender: (() => {
      if (!gender || gender === '' || gender === 'all') return 'NA';
      if (Array.isArray(gender)) return gender.length > 0 ? gender : 'NA';
      return [gender];
    })(),
    gender_activity: (() => {
      if (!gender || gender === '') return 'NA';
      if (gender === 'all') return 'All';
      if (Array.isArray(gender)) return gender.length > 0 ? gender.join(',') : 'NA';
      return gender;
    })(),
    lower_age: v(lower_age),
    upper_age: v(upper_age),
    industry: resolvedIndustry.length > 0 ? resolvedIndustry : 'NA',
    subCategory: Array.isArray(subcategoryVal) && subcategoryVal.length > 0 ? subcategoryVal : v(subcategoryVal),
    ecommerce: Array.isArray(ecommerce) && ecommerce.length > 0 ? ecommerce : v(ecommerce),
    ad_sub_position: (() => {
      if (!adSubPosition || adSubPosition === 'NA') return 'NA';
      const vals = Array.isArray(adSubPosition) ? adSubPosition : [adSubPosition];
      return vals.length > 0 ? vals.map(v => String(v).toUpperCase()) : 'NA';
    })(),
    track: 'NA',
    source: (() => {
      // "All" is a UI sentinel meaning "no traffic-source filter" — it must NOT
      // be sent as a real value. The backend term-filters `source` (e.g. ES
      // `terms: { source: ["all"] }`), and no ad's source is literally "all", so
      // sending it returns "No ads found" even when Desktop/Mobile ads exist.
      // Drop 'all'/'na' sentinels; if nothing real remains, omit the filter.
      const arr = Array.isArray(source) ? source : (source != null && source !== '' ? [source] : []);
      const clean = arr.filter(s => {
        const t = String(s).trim().toLowerCase();
        return t && t !== 'all' && t !== 'na';
      });
      return clean.length > 0 ? clean : 'NA';
    })(),
    sub_network: (() => {
      const hasAdmobSelected = resolvedNetworks.some((network) => String(network).toLowerCase() === 'admob');
      if (!hasAdmobSelected) return 'NA';
      const selected = Array.isArray(admobNetwork)
        ? admobNetwork
        : (admobNetwork ? [admobNetwork] : []);
      return selected.length > 0 ? selected : 'NA';
    })(),
    source_app: (() => {
      const hasAdmobSelected = resolvedNetworks.some((network) => String(network).toLowerCase() === 'admob');
      if (!hasAdmobSelected) return 'NA';
      const selected = Array.isArray(admobSourceApp)
        ? admobSourceApp
        : (admobSourceApp ? [admobSourceApp] : []);
      return selected.length > 0 ? selected : 'NA';
    })(),
    funnel: Array.isArray(funnel) && funnel.length > 0 ? funnel : v(funnel),
    // The "CJ Affiliate" filter chip's SDUI value is `cj_affiliate` (matches
    // its label), but every network's affiliate-network data only ever
    // stores the short code `cj` — translate it here, at the payload
    // boundary, so the SDUI option/label stay untouched and every other
    // affiliate value (clickbank, maxbounty, shareasale, ...) passes through
    // as-is.
    affiliate: Array.isArray(affiliate) && affiliate.length > 0
      ? affiliate.map((a) => (a === 'cj_affiliate' ? 'cj' : a))
      : 'NA',
    // Native Network is a Native-only filter. A persisted value must never leak
    // into YouTube/Google/another platform request and trigger a false plan gate.
    nativeNetwork: !resolvedNetworks.includes('native') ||
      nativeNetwork === undefined || nativeNetwork === null || nativeNetwork === ''
      ? 'NA'
      : (Array.isArray(nativeNetwork) ? (nativeNetwork.length > 0 ? nativeNetwork : 'NA') : [nativeNetwork]),
    order_column,
    order_by: String(sortDirection || '').toLowerCase() === 'asc' ? 'asc' : 'desc',
    take: '9',
    skip: filters.skip ?? 0,
    needle: 'NA',
    subscriptionType: 'NA',
    favorite: filters.favorite === true ? 'true' : 'false',
    hidden: filters.hidden === true ? 'true' : 'false',
    tags: 'NA',
    version: 'NA',
    selected_user: 'NA',
    // Preserve an explicit Language request for the backend capability
    // intersection. Dropping it here would broaden an AdMob-only search.
    lang: languageIsExplicit ? resolvedLang : (ps(resolvedNetworks, 'language') ? resolvedLang : 'NA'),
    discoverer_user_id: 'NA',
    likes: ps(resolvedNetworks, 'likes') ? v(likesRange) : 'NA',
    comments: ps(resolvedNetworks, 'comments') ? v(commentsRange) : 'NA',
    // Keep the active range in the common request so its backend applicability
    // guard can exclude networks without a share-count field (for example LinkedIn).
    shares: v(sharesRange),
    impressions: ps(resolvedNetworks, 'impressions') ? v(impressionsRange) : 'NA',
    // Preserve active ranges so common-search applicability can exclude networks
    // whose builders do not implement the requested metric.
    view: v(viewsRange),
    popularity: ps(resolvedNetworks, 'popularity') ? v(popularityRange) : 'NA',
    adBudget: ps(resolvedNetworks, 'adBudget') ? v(adBudgetRange) : 'NA',
    ctr: v(ctrRange),
    budget: tiktokBudget.length > 0 ? tiktokBudget : 'NA',
    impression: ps(resolvedNetworks, 'impressions') ? v(impressionsRange) : 'NA',
    html: 'NA',
    commentdata: v(commentdata),
    page_creation: 'NA',
    // Verified Only is a request-wide filter supported for every platform.
    // Do not apply platform-applicability gating here: a restricted entry in
    // the dynamic SDUI map used to turn an active toggle into "NA".
    verified: (verified === true || verified === 1 || verified === '1' || verified === 'true')
      ? 1
      : 'NA',
    mixdata: 'NA',
    html_content: 'NA',
    ocr: 'NA',
    image_celebrity: 'NA',
    image_object: 'NA',
    image_logo: 'NA',
    userSubscription: 'NA',
    not_country: '',
    adDetail_id: 'NA',
    platform: googleTransparencyEnabled
      ? 18
      : (ps(resolvedNetworks, 'meta_ads_lib_filter') || ps(resolvedNetworks, 'meta_ads_lib')) &&
        (metaAdsLib === true || metaAdsLib === 1 || metaAdsLib === 'true') &&
        (resolvedNetworks.includes('facebook') || resolvedNetworks.includes('instagram')) ? 15 : 'NA',
    google_transparency_ads: googleTransparencyEnabled,
    // Keep the physical ES field decision in the API. The client only sends
    // the logical filter state from the SDUI configuration.
    has_ai_meta: effectiveHasAiMetaRequested,
    ...aiMetaFilterPayload,
    google_transparency_subnetwork: (() => {
      if (!googleTransparencyEnabled) return 'NA';
      const selected = Array.isArray(googleTransparencySubnetwork)
        ? googleTransparencySubnetwork[0]
        : googleTransparencySubnetwork;
      if (!selected || String(selected).toLowerCase() === 'all') return 'NA';
      return String(selected).toUpperCase();
    })(),
    platform_positions: (ps(resolvedNetworks, 'meta_ads_lib_filter') || ps(resolvedNetworks, 'meta_ads_lib')) &&
      (metaAdsLib === true || metaAdsLib === 1 || metaAdsLib === 'true')
      ? ['facebook', 'instagram']
      : 'NA',
    market_platform: v(market_platform),
    // Preserve Image Size for every platform when selected. The backend
    // decides how each network uses the shared request field.
    size: Array.isArray(imageSize)
      ? (imageSize.length > 0 ? imageSize.join(',') : 'NA')
      : v(imageSize),
    language: languageIsExplicit
      ? resolvedLang
      : (ps(resolvedNetworks, 'language') ? 'en' : 'NA'),
    // Additive metadata flag — `language` above always carries a value
    // (silently defaulting to 'en') whenever any resolved network supports
    // it, even if the user never touched the Language filter. This flag is
    // the only reliable signal for "the user genuinely selected a language",
    // used server-side to decide whether Language should narrow which
    // networks are searched (e.g. exclude AdMob, which has no language data)
    // without changing `language`'s existing behavior for anything else.
    language_explicit: languageIsExplicit,
    ad_position_filter: v(adPositionFilter) !== 'NA' ? adPositionFilter : 'NA',
    userkeyword: false,
    country_session: 0,
    ipBasedCountry: 'NA',
    exact_search: exactSearch ? 1 : 0,
  };

  return payload;
};



// const USER_ACTIVITY_URL = (import.meta.env.VITE_USER_ACTIVITY_URL || '').replace(/\/$/, ''); // migrated to Node.js

function getAuthUser() {
  try {
    const raw = localStorage.getItem('authUser');
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
}

// Cache country for the session so we don't call ipapi.co on every search
// Fetch user's current country from their request IP
// This is done server-side using the request IP, so we pass a signal from the frontend
// The backend will detect the country from the HTTP request IP
async function getCountryByIP() {
  // Return a marker that tells the backend to auto-detect from request IP
  // The backend will call geoip or similar to get the country from the request IP
  return 'auto-detect';
}

// Why adsCountOnSerach has the value it has — stored alongside it so a 0 count
// can be explained from the user-activity index without reproducing the search.
export const ADS_COUNT_REASONS = Object.freeze({
  OK:                        'ok',
  NO_RESULTS:                'no_results',                  // search succeeded, genuinely 0 ads
  NETWORK_ERROR:             'network_error',               // 0 ads because requested network(s) errored/timed out
  PARTIAL_NETWORK_ERROR:     'partial_network_error',       // ads found, but some network(s) errored/timed out
  META_TOTAL_MISSING:        'meta_total_missing_used_page_count', // ads shown, meta.total absent → counted the page
  META_TOTAL_ZERO:           'meta_total_zero_used_page_count',    // ads shown, meta.total said 0 → counted the page
  TOTAL_WITHOUT_VISIBLE_ADS: 'total_without_visible_ads',   // backend total > 0 but no displayable ads on page 1
  SEARCH_FAILED:             'search_failed',               // the search request itself failed (HTTP/network)
  PLAN_RESTRICTED:           'plan_restricted',             // 403 from plan access
});

// Sum meta.total for the requested networks. meta.total is normally a
// {network: count} map, but tolerate a bare number too.
function sumRequestedTotal(metaTotal, networkArr, isAll) {
  const toCount = (n) => { const x = Number(n); return Number.isFinite(x) && x > 0 ? x : 0; };
  if (typeof metaTotal === 'number' || (typeof metaTotal === 'string' && metaTotal.trim() !== '')) {
    return { total: toCount(metaTotal), present: true };
  }
  if (!metaTotal || typeof metaTotal !== 'object') return { total: 0, present: false };
  let present = false;
  const total = Object.entries(metaTotal).reduce((s, [k, n]) => {
    if (isAll || networkArr.includes(String(k).toLowerCase())) { present = true; return s + toCount(n); }
    return s;
  }, 0);
  return { total, present };
}

// The search effect can re-run with an unchanged request when state that is not
// part of the payload changes, so an identical search is logged only once
// within this window.
const USER_ACTIVITY_DEDUPE_MS = 5000;
let lastUserActivity = { key: null, at: 0 };

// "AI analysed only" toggle for the activity log: 'true' on every search while
// it's on, 'false' only on the first logged search after it's switched off,
// 'NA' (not stored) otherwise — so 'false' marks the toggle-off, not the default.
// Filter value(s) → display label(s) for the activity log. A value with no
// label is kept as-is; 'NA' / empty passes through unchanged.
function toActivityLabels(val, labels) {
  if (!labels) return val;
  if (Array.isArray(val)) return val.map((item) => labels[String(item)] ?? item);
  if (val === undefined || val === null || val === '' || val === 'NA') return val;
  return labels[String(val)] ?? val;
}

// Language code → name for the activity log. The SDUI config is narrowed to the
// selected platform, so on a tab without the Language section (e.g. Google) its
// labels are missing — fall back to the browser's ISO names (es → Spanish).
let languageDisplayNames;
function toActivityLanguage(code, labels) {
  const key = String(code);
  if (labels?.[key]) return labels[key];
  try {
    languageDisplayNames ??= new Intl.DisplayNames(['en'], { type: 'language' });
    const name = languageDisplayNames.of(key);
    return name && name !== key ? name : code;
  } catch {
    return code;
  }
}

// Range slider value → "min-max" for the activity log. Accepts [min, max] or
// { min, max }; anything else (incl. 'NA') passes through.
function toActivityRange(val) {
  if (Array.isArray(val)) return val.length >= 2 ? `${val[0]}-${val[1]}` : (val.length === 1 ? String(val[0]) : 'NA');
  if (val && typeof val === 'object') return `${val.min ?? ''}-${val.max ?? ''}`;
  return val ?? 'NA';
}

let lastLoggedAiAnalysedOnly = false;
function aiAnalysedOnlyActivityValue(isOn) {
  const wasOn = lastLoggedAiAnalysedOnly;
  lastLoggedAiAnalysedOnly = isOn;
  if (isOn) return 'true';
  return wasOn ? 'false' : 'NA';
}

async function trackUserActivity(payload, meta, info = {}) {
  if (!PAS_API_BASE) return;
  const authUser = getAuthUser();
  if (!authUser?.user_id) return;
  // A superseded search is never shown to the user — don't log its count.
  if (info.signal?.aborted) return;
  const userCurrentCountry = await getCountryByIP();
  if (info.signal?.aborted) return;
  let dedupeKey = null;
  try {
    const { _aiSearchExecution, ...loggedFields } = payload;
    dedupeKey = `${authUser.user_id}:${JSON.stringify(loggedFields)}:${info.failureReason || ''}`;
  } catch {}
  if (dedupeKey) {
    const now = Date.now();
    if (lastUserActivity.key === dedupeKey && now - lastUserActivity.at < USER_ACTIVITY_DEDUPE_MS) return;
    lastUserActivity = { key: dedupeKey, at: now };
  }
  const networkRaw = payload.network;
  /* v8 ignore next -- payload.network always comes from buildSearchPayload (resolvedNetworks array); the non-array fallback is defensive */
  const networkArr = Array.isArray(networkRaw) ? networkRaw.map(n => String(n).toLowerCase()) : [String(networkRaw || 'all').toLowerCase()];
  const isAll = payload.isAllTab === true || networkArr[0] === 'all';
  const { total: metaTotal, present: metaTotalPresent } = sumRequestedTotal(meta?.total, networkArr, isAll);
  const adsReturned = Number(info.adsReturned) || 0;
  // The logged ad count is always the search response's meta.total for the
  // selected platforms (every platform). adsReturned only feeds ads_count_reason,
  // which flags a total of 0 / missing while ads were still returned.
  const total = metaTotal;
  const networkErrors = Array.isArray(payload.error_message) ? payload.error_message : [];
  let adsCountReason;
  if (info.failureReason)                          adsCountReason = info.failureReason;
  else if (adsReturned > 0 && metaTotal === 0)     adsCountReason = metaTotalPresent ? ADS_COUNT_REASONS.META_TOTAL_ZERO : ADS_COUNT_REASONS.META_TOTAL_MISSING;
  else if (total > 0 && networkErrors.length)      adsCountReason = ADS_COUNT_REASONS.PARTIAL_NETWORK_ERROR;
  else if (total > 0 && adsReturned === 0)         adsCountReason = ADS_COUNT_REASONS.TOTAL_WITHOUT_VISIBLE_ADS;
  else if (total > 0)                              adsCountReason = ADS_COUNT_REASONS.OK;
  else if (networkErrors.length)                   adsCountReason = ADS_COUNT_REASONS.NETWORK_ERROR;
  else                                             adsCountReason = ADS_COUNT_REASONS.NO_RESULTS;
  const isMulti = !isAll && networkArr.length > 1;
  const networkKey = isAll ? 'all' : networkArr[0];

  /* v8 ignore start -- defensive telemetry: rangeToStr/genderVal/common/extra only feed the
     outbound body; buildSearchPayload always defines these keys so `?? 'NA'` is unreachable */
  // Convert a [min, max] range array to "min-max" string for storage
  const rangeToStr = (val) => {
    if (Array.isArray(val) && val.length === 2) return `${val[0]}-${val[1]}`;
    if (Array.isArray(val) && val.length === 1) return String(val[0]);
    return val ?? 'NA';
  };

  // gender_activity carries 'All'/'Male'/'Female' when filter was explicitly used, else 'NA'
  const genderVal = payload.gender_activity ?? 'NA';

  // Common fields shared across all platforms
  const common = {
    user_id:              authUser.user_id,
    email:                authUser.email ?? 'NA',
    user_country:         userCurrentCountry,
    advertiser:           payload.advertiser           ?? 'NA',
    domain:               payload.domain               ?? 'NA',
    keyword:              payload.keyword              ?? 'NA',
    newest_sort:          payload.newest_sort          ?? 'NA',
    running_longest_sort: payload.running_longest_sort ?? 'NA',
    last_seen_sort:       payload.last_seen_sort       ?? 'NA',
    likes_sort:           payload.likes_sort           ?? 'NA',
    impression_sort:      payload.impression_sort      ?? 'NA',
    popularity_sort:      payload.popularity_sort      ?? 'NA',
    adBudget_sort:        payload.adBudget_sort        ?? 'NA',
    comments_sort:        payload.comments_sort        ?? 'NA',
    shares_sort:          payload.shares_sort          ?? 'NA',
    domain_sort:          payload.domain_sort          ?? 'NA',
    seen_btn_sort:        payload.seen_btn_sort        ?? 'NA',
    first_seen_btn_sort:  payload.first_seen_btn_sort  ?? 'NA',
    post_date_btn_sort:   payload.post_date_btn_sort   ?? 'NA',
    domain_date_btn_sort: payload.domain_date_btn_sort ?? 'NA',
    call_to_action:       payload.call_to_action       ?? 'NA',
    adcategory:           payload.adcategory           ?? 'NA',
    subCategory:          payload.subCategory          ?? 'NA',
    country:              payload.country              ?? 'NA',
    state:                payload.state                ?? 'NA',
    city:                 payload.city                 ?? 'NA',
    type:                 payload.type                 ?? 'NA',
    ad_position:          payload.ad_position          ?? 'NA',
    gender:               genderVal,
    lower_age:            payload.lower_age            ?? 'NA',
    upper_age:            payload.upper_age            ?? 'NA',
    ecommerce:            payload.ecommerce            ?? 'NA',
    track:                payload.track                ?? 'NA',
    source:               payload.source               ?? 'NA',
    funnel:               payload.funnel               ?? 'NA',
    affiliate:            payload.affiliate            ?? 'NA',
    order_column:         payload.order_column         ?? 'post_date',
    order_by:             payload.order_by             ?? 'desc',
    sort_selected:        payload.sort_selected        ?? 'NA',
    take:                 payload.take                 ?? '9',
    skip:                 payload.skip                 ?? '0',
    needle:               payload.needle               ?? 'NA',
    subscriptionType:     authUser.userSubscriptionType ?? 'NA',
    lang:                 payload.lang                 ?? 'NA',
    favorite:             payload.favorite             ?? 'false',
    hidden:               payload.hidden               ?? 'false',
    likes:                rangeToStr(payload.likes),
    comments:             rangeToStr(payload.comments),
    shares:               rangeToStr(payload.shares),
    impressions:          rangeToStr(payload.impressions),
    popularity:           rangeToStr(payload.popularity),
    adBudget:             payload.adBudget             ?? 'NA',
    ctr:                  rangeToStr(payload.ctr),
    // Sent for every platform so a filter applied on any tab is logged (the
    // YouTube / All / TikTok blocks below still override with their own values).
    views_sort:           payload.views_sort           ?? 'NA',
    views:                rangeToStr(payload.view),
    view:                 rangeToStr(payload.view),
    budget:               payload.budget && payload.budget !== 'NA' ? payload.budget : 'NA',
    nativeNetwork:        payload.nativeNetwork        ?? 'NA',
    image_celebrity:      payload.image_celebrity      ?? 'NA',
    image_logo:           payload.image_logo           ?? 'NA',
    image_object:         payload.image_object         ?? 'NA',
    html_content:         payload.html_content         ?? 'NA',
    verified:             payload.verified             ?? 'NA',
    meta_ads_lib_filter:  (payload.platform === 15 || Array.isArray(payload.platform_positions)) ? 'true' : 'NA',
    ocr:                  payload.ocr                  ?? 'NA',
    addetails:            'NA',
    similar_ad_id:        'NA',
    userSubscription:     authUser.userSubscriptionType ?? 'NA',
    market_platform:      payload.market_platform      ?? 'NA',
    language:             payload.language             ?? 'en',
    ad_position_filter:   payload.ad_position_filter   ?? 'NA',
    user_keyword:         payload.userkeyword          ?? false,
    ipBasedCountry:       payload.ipBasedCountry       ?? 'NA',
    // AI Filters modal selections (Ad Type / Intent / Hook / Offer Type /
    // Offering Type / Colors / Category) — stored as dashboard.ai_* by the backend.
    // Category and subcategory are logged by name (ai_category / ai_subcategory),
    // not by their taxonomy IDs.
    ...Object.fromEntries(
      AI_META_FILTER_KEYS
        .filter((key) => key !== 'ai_category_id' && key !== 'ai_subcategory_id')
        .concat(['ai_category', 'ai_subcategory'])
        .map((key) => [key, hasActiveFilterValue(payload[key]) ? payload[key] : 'NA']),
    ),
    quick_filter:         payload.quick_filter         ?? 'NA',
    // "AI analysed only" toggle — stored as dashboard.ai_analysed_only.
    has_ai_meta:          aiAnalysedOnlyActivityValue(payload.has_ai_meta === true),
    // Google "Transparency Ads" toggle + its Platform dropdown (e.g. SHOPPING;
    // 'NA' when All) — stored as dashboard.transparency_ads / transparency_platform.
    google_transparency_ads:        payload.google_transparency_ads === true ? 'true' : 'NA',
    google_transparency_subnetwork: payload.google_transparency_subnetwork ?? 'NA',
    // AdMob "Sub Network" — labels resolved in fetchAds' activityPayload.
    sub_network:          payload.sub_network          ?? 'NA',
    // AI search prompt (set in fetchAds' activityPayload).
    ai_prompt:            payload.ai_prompt            ?? 'NA',
    // Ad Sub Position (Google / AdMob) — previously only sent by the Google,
    // Pinterest and All blocks below, so an AdMob search dropped it.
    ad_sub_position:      payload.ad_sub_position      ?? 'NA',
    // Image Size (GDN / AdMob) — previously only sent by the GDN and All blocks.
    size:                 payload.size                 ?? 'NA',
    // AdMob "Source App" (labels resolved in activityPayload) and "Poster
    // Intelligence": rank-by option + its three range sliders.
    source_app:             payload.source_app             ?? 'NA',
    admob_poster_sort:      payload.admobPosterSort        ?? 'NA',
    lead_score_range:       toActivityRange(payload.leadScoreRange),
    occurrence_count_range: toActivityRange(payload.occurrenceCountRange),
    active_days_range:      toActivityRange(payload.activeDaysRange),
    method:               'getAds',
    // adsCountOnSerach is mapped as `long` in Elasticsearch, so it must stay
    // numeric — concatenating payload.error_message onto it (e.g.
    // '0 | {"google":"Timeout"}') turns it into a string and trips a
    // mapper_parsing_exception (500). The error message gets its own field.
    adsCountOnSerach:          total,
    ads_count_reason:          adsCountReason,
    // NOTE: field name is intentionally new (not search_error_message) — an
    // earlier version of this code sent a string here, which locked that
    // field's Elasticsearch mapping to `text`. Objects can never be written
    // to a `text`-mapped field, so a fresh, never-before-used field name is
    // required to get a fresh (object) dynamic mapping.
    // Stringified here (rather than left as an array) because the form-body
    // serializer below treats bare arrays as flat scalar lists (`key[]=item`)
    // — it would mangle an array of {network, message} objects. The backend
    // JSON.parses this back into the array before indexing it.
    search_error_detail:       Array.isArray(payload.error_message)
                                  ? JSON.stringify(payload.error_message)
                                  : (payload.error_message ?? 'NA'),
    project_name:              payload.project_name              ?? 'NA',
    competitor_name:           payload.competitor_name           ?? 'NA',
    competitor_platform:       payload.competitor_platform       ?? 'NA',
    competitor_platform_click: payload.competitor_platform_click ?? 'NA',
  };

  // Per-platform extra fields matching the exact payload format expected by user_activity helper
  let extra = {};
  if (isMulti) {
    // ChatGPT Ads are stored in user activity as 'Chatgpt', not the internal 'chatgptads' key.
    extra = { network: networkArr.map(n => (n === 'chatgptads' ? 'Chatgpt' : n)).join(','), platform: 'NA' };
  } else if (networkKey === 'facebook' || networkKey === 'instagram') {
    extra = {
      network:         networkKey,
      platform:        'NA',
      celeb:           payload.image_celebrity ?? 'NA',
      logo:            payload.image_logo      ?? 'NA',
      object:          payload.image_object    ?? 'NA',
      hiddenads:       'NA',
    };
  } else if (networkKey === 'youtube') {
    extra = {
      network:         'Youtube',
      platform:        'NA',
      celebrity:       payload.image_celebrity ?? 'NA',
      brand_logo:      payload.image_logo      ?? 'NA',
      dislikes_sort:   payload.dislikes_sort   ?? 'NA',
      views_sort:      payload.views_sort      ?? 'NA',
      views:           payload.view            ?? 'NA',
      dislikes:        'NA',
      hiddenads:       'NA',
      user_email:      authUser.email          ?? 'NA',
      type_filter:     payload.type            ?? 'NA',
      ad_type:         payload.type            ?? 'NA',
    };
  } else if (networkKey === 'google') {
    extra = {
      network:         'Google',
      platform:        'NA',
      target_keywords: 'NA',
      cname:           'NA',
      user_email:      authUser.email          ?? 'NA',
      name:            authUser.name           ?? 'NA',
      hiddenads:       'NA',
      type_filter:     payload.type            ?? 'NA',
      ad_sub_position: payload.ad_sub_position ?? 'NA',
    };
  } else if (networkKey === 'native') {
    extra = {
      network:         'NA',
      platform:        'Native',
      platform_native: true,
      category:        payload.adcategory      ?? 'NA',
      cname:           'NA',
      target_keywords: 'NA',
      user_email:      authUser.email          ?? 'NA',
    };
  } else if (networkKey === 'linkedin') {
    extra = {
      network:         'Linkedin',
      platform:        'NA',
      impressionsort:  payload.impression_sort ?? 'NA',
      popularitysort:  payload.popularity_sort ?? 'NA',
      impressions:     rangeToStr(payload.impressions),
      popularitys:     rangeToStr(payload.popularity),
      hiddenads:       'NA',
      target_keywords: 'NA',
      user_email:      authUser.email          ?? 'NA',
      name:            authUser.name           ?? 'NA',
    };
  } else if (networkKey === 'pinterest') {
    extra = {
      network:         'Pinterest',
      platform:        'NA',
      target_keywords: 'NA',
      ad_sub_position: payload.ad_sub_position ?? 'NA',
      hiddenads:       'NA',
      user_email:      authUser.email          ?? 'NA',
      name:            authUser.name           ?? 'NA',
    };
  } else if (networkKey === 'quora') {
    extra = {
      network:         'Quora',
      platform:        'NA',
      tags:            payload.tags            ?? 'NA',
      hits_sort:       payload.hits_sort       ?? 'NA',
      html:            payload.html            ?? 'NA',
      commentdata:     payload.commentdata     ?? 'NA',
      celeb:           payload.image_celebrity ?? 'NA',
      logo:            payload.image_logo      ?? 'NA',
      object:          payload.image_object    ?? 'NA',
      type_filter:     payload.type            ?? 'NA',
      user_email:      authUser.email          ?? 'NA',
    };
  } else if (networkKey === 'reddit') {
    extra = {
      network:         'Reddit',
      platform:        'NA',
      likes:           payload.likes           ?? 'NA',
      range:           'NA',
      target_keywords: 'NA',
      cname:           'NA',
      celeb:           payload.image_celebrity ?? 'NA',
      logo:            payload.image_logo      ?? 'NA',
      object:          payload.image_object    ?? 'NA',
      hiddenads:       'NA',
    };
  } else if (networkKey === 'gdn') {
    extra = {
      network:         'GDN',
      platform:        'NA',
      target_keywords: 'NA',
      size:            payload.size            ?? 'NA',
      cname:           'NA',
      celeb:           payload.image_celebrity ?? 'NA',
      logo:            payload.image_logo      ?? 'NA',
      object:          payload.image_object    ?? 'NA',
      hiddenads:       'NA',
      email:           authUser.email          ?? 'NA',
    };
  } else if (isAll) {
    extra = {
      network:         'All',
      platform:        'NA',
      ocr:             payload.ocr               ?? 'NA',
      celeb:           payload.image_celebrity   ?? 'NA',
      logo:            payload.image_logo        ?? 'NA',
      object:          payload.image_object      ?? 'NA',
      type_filter:     payload.type              ?? 'NA',
      user_email:      authUser.email            ?? 'NA',
      views_sort:      payload.views_sort        ?? 'NA',
      views:           rangeToStr(payload.view)  ?? 'NA',
      view:            rangeToStr(payload.view)  ?? 'NA',
      likes:           rangeToStr(payload.likes) ?? 'NA',
      comments:        rangeToStr(payload.comments) ?? 'NA',
      shares:          rangeToStr(payload.shares)   ?? 'NA',
      impressions:     rangeToStr(payload.impressions) ?? 'NA',
      popularity:      rangeToStr(payload.popularity)  ?? 'NA',
      adBudget:        payload.adBudget          ?? 'NA',
      adBudget_sort:   payload.adBudget_sort     ?? 'NA',
      verified:        payload.verified          ?? 'NA',
      meta_ads_lib_filter: (payload.platform === 15 || Array.isArray(payload.platform_positions)) ? 'true' : 'NA',
      size:            payload.size              ?? 'NA',
      nativeNetwork:   payload.nativeNetwork     ?? 'NA',
      ad_sub_position: payload.ad_sub_position   ?? 'NA',
      budget:          payload.budget && payload.budget !== 'NA' ? payload.budget : 'NA',
      ctr:             rangeToStr(payload.ctr),
    };
  } else if (networkKey === 'tiktok') {
    extra = {
      network:         'tiktok',
      platform:        'NA',
      celeb:           payload.image_celebrity ?? 'NA',
      logo:            payload.image_logo      ?? 'NA',
      object:          payload.image_object    ?? 'NA',
      budget:          payload.budget && payload.budget !== 'NA' ? payload.budget : 'NA',
    };
  } else if (networkKey === 'chatgptads') {
    extra = {
      network:  'Chatgpt',
      platform: 'NA',
      hits_sort: payload.hits_sort      ?? 'NA',
      celeb:    payload.image_celebrity ?? 'NA',
      logo:     payload.image_logo      ?? 'NA',
      object:   payload.image_object    ?? 'NA',
    };
  } else {
    extra = {
      network:  networkKey,
      platform: 'NA',
      celeb:    payload.image_celebrity ?? 'NA',
      logo:     payload.image_logo      ?? 'NA',
      object:   payload.image_object    ?? 'NA',
    };
  }
  /* v8 ignore stop */

  const body = { ...common, ...extra };

  const formBody = Object.entries(body)
    .filter(([, v]) => v !== null && v !== undefined)
    .flatMap(([k, v]) => {
      if (Array.isArray(v)) return v.map(item => `${encodeURIComponent(k)}[]=${encodeURIComponent(item)}`);
      /* v8 ignore next -- telemetry body values are only strings/numbers/arrays; the plain-object branch is defensive */
      return [`${encodeURIComponent(k)}=${encodeURIComponent(typeof v === 'object' ? JSON.stringify(v) : v)}`];
    })
    .join('&');
  // fetch(`${USER_ACTIVITY_URL}/user_activity`, { ... }); // old Laravel endpoint
  fetch(`${PAS_API_BASE}/api/v1/frontend_user_activity/user-activity`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      ...(getPASToken() ? { Authorization: `Bearer ${getPASToken()}` } : {}),
    },
    body: formBody,
  }).catch(() => {});
}

export function trackProjectEvent(method, fields = {}) {
  if (!PAS_API_BASE) return;
  const authUser = getAuthUser();
  if (!authUser?.user_id) { console.warn('[trackProjectEvent] no authUser or user_id, skipping'); return; }
  const body = {
    user_id:              authUser.user_id,
    name:                 authUser.name || authUser.login || authUser.username || 'NA',
    email:                authUser.email ?? 'NA',
    network:              'Project',
    userSubscriptionType: authUser.userSubscriptionType ?? 'NA',
    method,
    brand:                fields.brand        ?? 'NA',
    advertiser:           fields.advertiser   ?? 'NA',
    competitors:          fields.competitors  ?? 'NA',
  };
  if (fields.project_name          != null) body.project_name          = fields.project_name;
  if (fields.dashboard_Advertisers != null) body.dashboard_Advertisers = fields.dashboard_Advertisers;
  if (fields.deleted_Advertisers   != null) body.deleted_Advertisers   = fields.deleted_Advertisers;
  if (fields.monitoring_status     != null) body.monitoring_status     = fields.monitoring_status;
  if (fields.network               != null) body.competitor_platform   = fields.network;
  if (fields.exported_Competitors  != null) body.exported_Competitors  = fields.exported_Competitors;
  if (fields.member_name           != null) body.member_name           = fields.member_name;
  if (fields.member_email          != null) body.member_email          = fields.member_email;
  if (fields.delete_member_name    != null) body.delete_member_name    = fields.delete_member_name;
  if (fields.delete_member_email   != null) body.delete_member_email   = fields.delete_member_email;
  if (fields.country               != null) body.country               = fields.country; // target countries (Competitor-generation-with-country)
  const ARRAY_KEYS = new Set(['competitors', 'dashboard_Advertisers', 'deleted_Advertisers', 'exported_Competitors', 'country']); // 'country' sent as a JSON array like competitors
  const formBody = Object.entries(body)
    .filter(([, v]) => v !== null && v !== undefined)
    .map(([k, v]) => {
      if (ARRAY_KEYS.has(k)) {
        const arr = Array.isArray(v) ? v : [v];
        return `${encodeURIComponent(k)}=${encodeURIComponent(JSON.stringify(arr))}`;
      }
      return `${encodeURIComponent(k)}=${encodeURIComponent(v)}`;
    })
    .join('&');
  const url = `${PAS_API_BASE}/api/v1/frontend_user_activity/user-activity-project`;

  fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      ...(getPASToken() ? { Authorization: `Bearer ${getPASToken()}` } : {}),
    },
    body: formBody,
  }).then(r => { r.text().then(t => console.log('[trackProjectEvent] response', r.status, t)); })
    .catch(e => console.error('[trackProjectEvent] fetch error', e));
}

export function trackEvent(method, fields = {}) {
  if (!PAS_API_BASE) return;
  const authUser = getAuthUser();
  const user_id = authUser?.user_id ?? fields.user_id ?? 'guest';
  const FIXED_KEYS = new Set(['user_id', 'network', 'ad_id', 'domain', 'userSubscriptionType', 'email', 'hidetype', 'unhidetype']);
  // ChatGPT Ads are stored in user activity as 'Chatgpt', not the internal 'chatgptads' key.
  const network = String(fields.network ?? '').toLowerCase() === 'chatgptads' ? 'Chatgpt' : fields.network;
  const body = {
    user_id,
    method,
    network:              network         ?? 'NA',
    ad_id:                fields.ad_id    ?? 'NA',
    domain:               fields.domain   ?? 'NA',
    userSubscriptionType: authUser?.userSubscriptionType ?? fields.userType ?? 'NA',
    email:                authUser?.email ?? fields.email ?? 'NA',
  };
  if (fields.hidetype   != null) body.hidetype   = fields.hidetype;
  if (fields.unhidetype != null) body.unhidetype = fields.unhidetype;
  // Forward any extra fields (e.g. username, email for LoggedIn)
  for (const [k, v] of Object.entries(fields)) {
    if (!FIXED_KEYS.has(k) && k !== 'userType' && v != null) body[k] = v;
  }
  const formBody = Object.entries(body)
    .filter(([, v]) => v !== null && v !== undefined)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');
  // fetch(`${USER_ACTIVITY_URL}/user_activity`, { ... }); // old Laravel endpoint
  fetch(`${PAS_API_BASE}/api/v1/frontend_user_activity/user-activity`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      ...(getPASToken() ? { Authorization: `Bearer ${getPASToken()}` } : {}),
    },
    body: formBody,
  }).catch(() => {});
}

export const fetchAds = async (filters = {}, { signal } = {}) => {
  const payload = buildSearchPayload(filters);

  // Keep the exact Common Ads Search body tied to the DS tier that produced it.
  // This is opt-in so ordinary searches do not add console noise or expose
  // request details during normal browsing.
  const aiExecution = filters._aiSearchExecution;
  if (aiExecution && (import.meta.env.DEV || import.meta.env.VITE_AI_SEARCH_DIAGNOSTICS === 'true')) {
    console.info('[ai-search] common search request', {
      ref_id: aiExecution.refId || null,
      tier: aiExecution.tierIndex ?? null,
      ds_hash: aiExecution.dsHash || null,
      probe: aiExecution.probe === true,
      page: filters.skip ?? 0,
      body: payload,
    });
  }

  // User activity is logged only on a fresh search (skip=0), not scroll pagination.
  // AI search tier probes (_aiSearchExecution.probe) are not logged: only the
  // final committed search, which loads the results, logs one record per prompt.
  const shouldTrackActivity = (!filters.skip || filters.skip === 0) && aiExecution?.probe !== true;
  // Range filters the search drops for networks that don't support them (e.g.
  // Likes with Transparency Ads on → google only) — still log the user's pick.
  const pickedRange = (searchVal, ...keys) => {
    if (searchVal !== undefined && searchVal !== null && searchVal !== 'NA') return searchVal;
    for (const k of keys) {
      const val = filters[k];
      if (Array.isArray(val) ? val.length > 0 : (val !== undefined && val !== null && val !== '' && val !== 'NA')) return val;
    }
    return searchVal;
  };
  // buildSearchPayload auto-sorts by the last-moved range slider when the sort
  // is on its default — that sets e.g. shares_sort without the user picking a
  // sort. Log a metric sort flag only when the user's sort choice names it.
  const chosenSort = String(filters.sortBy || filters.sorting || '').toLowerCase();
  const chosenSortFlag = (flag, ...words) =>
    (flag && flag !== 'NA' && words.some((w) => chosenSort.includes(w)) ? flag : 'NA');
  const activityPayload = (errorMessage) => ({
    ...payload,
    // AI filters / "AI analysed only" drop networks without AI-Meta (AdMob,
    // ChatGPT) from the search request, so payload.network can be narrower than
    // the tabs the user picked (or empty). Log the tabs the user actually picked:
    // selectedPlatforms (before App.jsx narrows them by filter scope), else
    // activePlatforms / activePlatform.
    ...(Array.isArray(payload.network) &&
        ((Array.isArray(filters.selectedPlatforms) && filters.selectedPlatforms.length) ||
         (Array.isArray(filters.activePlatforms) && filters.activePlatforms.length) || filters.activePlatform)
      ? {
          network: (Array.isArray(filters.selectedPlatforms) && filters.selectedPlatforms.length
            ? filters.selectedPlatforms
            : Array.isArray(filters.activePlatforms) && filters.activePlatforms.length
            ? filters.activePlatforms
            : [filters.activePlatform])
            .filter(Boolean)
            .map((p) => String(p).toLowerCase()),
        }
      : {}),
    isAllTab:            filters.isAllTab === true || filters.isAllTabSelected === true,
    project_name:             filters.project_name        ?? 'NA',
    competitor_name:          filters.competitor_name     ?? 'NA',
    competitor_platform:      filters.competitor_platform ?? 'NA',
    competitor_platform_click: filters.competitor_platform ?? 'NA',
    // Quick Filter preset id (e.g. 'tiktok_ugc') selected for this search, if any.
    quick_filter:             filters.quickFilterId       ?? 'NA',
    // AI category / subcategory names for the log (the search itself uses IDs).
    // Callers that don't resolve names fall back to the IDs so the selection
    // is still recorded.
    ai_category:              hasActiveFilterValue(filters.aiCategoryNames)    ? filters.aiCategoryNames    : payload.ai_category_id,
    ai_subcategory:           hasActiveFilterValue(filters.aiSubcategoryNames) ? filters.aiSubcategoryNames : payload.ai_subcategory_id,
    // AI search prompt as typed ('NA' for a normal search) — stored as
    // dashboard.ai_prompt + dashboard.ai_search: "true".
    ai_prompt:                String(filters.aiPrompt ?? '').trim() || 'NA',
    // Landing-page filters: the log stores the sidebar labels (shopify → Shopify).
    ecommerce:                toActivityLabels(payload.ecommerce,       filters.filterOptionLabels?.ecommerce_platform_filter),
    market_platform:          toActivityLabels(payload.market_platform, filters.filterOptionLabels?.marketing_platform_filter),
    funnel:                   toActivityLabels(payload.funnel,          filters.filterOptionLabels?.funnel_filter),
    affiliate:                toActivityLabels(payload.affiliate,       filters.filterOptionLabels?.affiliate_network_filter),
    // Traffic Source "All" is dropped from the search payload (it means "no
    // filter"), but the user did pick it — log it as ['All'].
    source:                   (() => {
                                const picked = filters.source ?? filters.source_filter;
                                const list = Array.isArray(picked) ? picked : (picked != null && picked !== '' ? [picked] : []);
                                const pickedAll = list.some((s) => String(s).trim().toLowerCase() === 'all');
                                if (pickedAll && (payload.source == null || payload.source === 'NA')) return ['All'];
                                return toActivityLabels(payload.source, filters.filterOptionLabels?.source_filter);
                              })(),
    // AdMob "Sub Network" (GDN, Meta Audience Network, …) — stored as filter.sub_network.
    // The search sends it only when AdMob is selected — on another tab (e.g.
    // Facebook) log the user's pick from the filters instead.
    sub_network:              toActivityLabels(pickedRange(payload.sub_network ?? 'NA', 'admob_network_filter', 'sub_network_filter', 'sub_network', 'subNetwork') ?? 'NA', {
                                ...filters.filterOptionLabels?.admob_network_filter,
                                ...filters.filterOptionLabels?.sub_network_filter,
                              }),
    // AdMob "Source App" — stored as filter.source_app. Same AdMob-only search
    // gating as sub_network, so fall back to the user's pick.
    source_app:               toActivityLabels(pickedRange(payload.source_app ?? 'NA', 'admob_source_app_filter', 'source_app_filter', 'source_app', 'sourceApp') ?? 'NA', {
                                ...filters.filterOptionLabels?.admob_source_app_filter,
                                ...filters.filterOptionLabels?.source_app_filter,
                              }),
    // Categories / subcategories may be searched by ID; the log stores the names.
    // An ID with no SDUI option is kept as-is.
    adcategory:               Array.isArray(payload.adcategory)
                                ? payload.adcategory.map((id) => filters.categoryLabels?.[id] ?? id)
                                : payload.adcategory,
    subCategory:              Array.isArray(payload.subCategory)
                                ? payload.subCategory.map((id) => filters.categoryLabels?.[id] ?? id)
                                : (payload.subCategory && payload.subCategory !== 'NA'
                                    ? (filters.categoryLabels?.[payload.subCategory] ?? payload.subCategory)
                                    : payload.subCategory),
    likes:                    pickedRange(payload.likes,       'likes', 'like', 'likes_range', 'engagement_likes'),
    comments:                 pickedRange(payload.comments,    'comments', 'comment', 'comments_range', 'engagement_comments'),
    impressions:              pickedRange(payload.impressions, 'impressions', 'impression', 'impressions_range', 'engagement_impressions'),
    popularity:               pickedRange(payload.popularity,  'popularity', 'popularity_score', 'popularity_range'),
    adBudget:                 pickedRange(payload.adBudget,    'adBudget', 'ad_budget', 'avg_ad_budget'),
    // Native-only / AdMob-only in the search request — still log the user's pick.
    nativeNetwork:            pickedRange(payload.nativeNetwork, 'native_network_filter', 'nativeNetwork', 'native_network'),
    leadScoreRange:           pickedRange(payload.leadScoreRange,       'leadScoreRange', 'admob_lead_score_range'),
    occurrenceCountRange:     pickedRange(payload.occurrenceCountRange, 'occurrenceCountRange', 'admob_occurrence_count_range'),
    activeDaysRange:          pickedRange(payload.activeDaysRange,      'activeDaysRange', 'admob_active_days_range'),
    likes_sort:               chosenSortFlag(payload.likes_sort,      'like', 'engagement'),
    comments_sort:            chosenSortFlag(payload.comments_sort,   'comment'),
    shares_sort:              chosenSortFlag(payload.shares_sort,     'share'),
    impression_sort:          chosenSortFlag(payload.impression_sort, 'impression'),
    popularity_sort:          chosenSortFlag(payload.popularity_sort, 'popular'),
    views_sort:               chosenSortFlag(payload.views_sort,      'view'),
    adBudget_sort:            chosenSortFlag(payload.adBudget_sort,   'budget'),
    // Sort option the user picked from the sort menu ('NA' = untouched default),
    // so the log can tell the default sort apart from an applied one.
    sort_selected:            chosenSort || 'NA',
    // Languages are searched by code (en); the log stores the name (English).
    // A code with no SDUI option is kept as-is.
    lang:                     Array.isArray(payload.lang)
                                ? payload.lang.map((code) => toActivityLanguage(code, filters.languageLabels))
                                : (payload.lang && payload.lang !== 'NA'
                                    ? toActivityLanguage(payload.lang, filters.languageLabels)
                                    : payload.lang),
    // AI colors are searched by hex (#E03131); the log stores the name (Red).
    // A hex outside the fixed palette is kept as-is.
    ai_colors:                Array.isArray(payload.ai_colors)
                                ? payload.ai_colors.map((color) => getAiColorLabel(color))
                                : payload.ai_colors,
    // Array of {network, message} rather than {[network]: message} — keying
    // by network name means every new platform that errors mints its own
    // dedicated Elasticsearch sub-field (search_error_detail.<network>).
    // A fixed {network, message} shape keeps the mapping the same no
    // matter which or how many platforms fail.
    error_message:            errorMessage,
  });

  let json;
  try {
    const response = await fetch(`${PAS_API_BASE}/api/v1/common/ads/search`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(getPASToken() ? { Authorization: `Bearer ${getPASToken()}` } : {}),
      },
      body: JSON.stringify(payload),
      signal,
    });

    await checkFor401(response);

    if (response.status === 403) {
      const errJson = await response.json();
      const err = new Error(errJson.message || 'Access restricted by your plan.');
      err.code = 403;
      err.showSubscriptionModal = errJson.showSubscriptionModal || false;
      err.platformRestriction = errJson.platformRestriction || false;
      err.restrictedFilters = errJson.restrictedFilters || [];
      err.allowedPlatforms = errJson.allowedPlatforms || [];
      throw err;
    }

    if (!response.ok) {
      throw new Error(`Ads API error: ${response.status}`);
    }

    json = await response.json();
    // Some servers return 200 with { code: 401, message: "Unauthorized: Token expired" }
    if (json.code === 401 || (typeof json.message === 'string' && json.message.toLowerCase().includes('token expired'))) {
      handle401();
      throw new Error('Unauthorized: Token expired');
    }
  } catch (err) {
    // The search itself failed — still log it (count 0) with the reason and
    // error message so a missing/zero count is explainable. A search the user
    // superseded (aborted) is not logged.
    if (shouldTrackActivity && err?.name !== 'AbortError' && !signal?.aborted) {
      trackUserActivity(
        activityPayload([{ network: 'search', message: String(err?.message || err || 'Unknown search error') }]),
        null,
        {
          adsReturned: 0,
          failureReason: err?.code === 403 ? ADS_COUNT_REASONS.PLAN_RESTRICTED : ADS_COUNT_REASONS.SEARCH_FAILED,
          signal,
        },
      );
    }
    throw err;
  }
  const rawAds = sanitizeFrontendRawAds(json.data || []);
  const sanitizedMeta = sanitizeFrontendMeta(json.meta || {});

  // ── Frontend safety-net sort — always applied regardless of network count ─────
  // Backend sorts correctly, but this guarantees order on the client side too
  // (handles stale deploys, multi-network merge edge cases, and single-network
  // responses where a range filter is active with an explicit sort field).
  // Resolve sortField from both the built payload flags AND the original
  // sortBy filter — the payload flag is only set when buildSearchPayload's
  // SORT_MAP recognises the tab value, so SDUI tabs with non-canonical values
  // (e.g. "Popularity" label, custom backend tokens) can otherwise silently
  // fall through to the last_seen default and leave the order unsorted.
  let sortField = 'last_seen';
  const rawSortBy = String(filters.sortBy ?? filters.sorting ?? '').toLowerCase().trim();
  const SORT_BY_FIELD_MAP = {
    popular: 'popularity', popularity: 'popularity', popularity_score: 'popularity',
    '-popularity_score': 'popularity', popularity_sort: 'popularity',
    impressions: 'impression', impression: 'impression', '-impressions': 'impression',
    impression_sort: 'impression', impressions_range: 'impression',
    newest: 'last_seen', latest: 'last_seen', post_date: 'post_date',
    '-created_at': 'last_seen', created_at: 'last_seen', new: 'last_seen',
    last_seen: 'last_seen',
    likes: 'likes', like: 'likes', '-engagement_score': 'likes',
    comments: 'comment', comment: 'comment',
    shares: 'share', share: 'share',
    running_days: 'days_running', running_longest: 'days_running',
    days_running: 'days_running', longest_running: 'days_running',
    domain_reg_date: 'domain_registration_date', domain_date: 'domain_registration_date',
    domain_sort: 'domain_registration_date', domain_reg_sort: 'domain_registration_date',
    lead_score: 'lead_score', top_ranked: 'lead_score',
    poster_intelligence_score: 'poster_intelligence_score', poster_intelligence: 'poster_intelligence_score',
    occurrence_count: 'occurrence_count', most_seen: 'occurrence_count',
    active_days: 'days_running',
    ad_budget: 'ad_budget', adbudget: 'ad_budget', budget: 'ad_budget',
    avg_ad_budget: 'ad_budget',
  };
  if (SORT_BY_FIELD_MAP[rawSortBy]) sortField = SORT_BY_FIELD_MAP[rawSortBy];
  else if (payload.running_longest_sort === 'running_longest_sort') sortField = 'days_running';
  else if (payload.likes_sort === 'likes_sort') sortField = 'likes';
  else if (payload.comments_sort === 'comments_sort') sortField = 'comment';
  else if (payload.shares_sort === 'shares_sort') sortField = 'share';
  else if (payload.impression_sort === 'impression_sort') sortField = 'impression';
  else if (payload.popularity_sort === 'popularity_sort') sortField = 'popularity';
  else if (payload.adBudget_sort === 'adBudget_sort') sortField = 'ad_budget';
  else if (payload.newest_sort === 'newest_sort') sortField = 'last_seen';
  else if (payload.last_seen_sort === 'LastSeen_sort') sortField = 'last_seen';

  const toTs = (v) => {
    if (!v) return 0;
    if (typeof v === 'number') return v < 1e10 ? v * 1000 : v;
    const ms = Date.parse(String(v));
    return isNaN(ms) ? 0 : ms;
  };

  // Map raw sort field name → corresponding mapped-ad field. We sort the
  // mapped ads (rather than rawAds) for fields whose mapping cleans up the
  // shape — most importantly `popularity`, which arrives from some backends
  // as `{ current: N }` (Number(obj) → NaN, every ad collapses to 0 and the
  // ordering is lost). For numeric fields stored as formatted strings on
  // the mapped ad (likes/views/etc), fall back to reading rawAds.
  const MAPPED_NUMERIC_FIELDS = {
    popularity: 'popularity',
    occurrence_count: 'occurrenceCount',
    lead_score: 'leadScore',
  };
  // Keep the backend's days_running value authoritative. The card's
  // runningDays field can be derived from dates and may not match the indexed
  // value used by Common Ads Search for sorting.
  const RAW_NUMERIC_FIELDS = new Set(['days_running', 'likes', 'comment', 'share', 'impression', 'ad_budget']);
  const sortDirectionValue = String(filters.sortDirection || '').toLowerCase() === 'asc'
    ? 'asc'
    : 'desc';
  // Null/missing scores sink to the end regardless of direction.
  const cmpNumeric = (av, bv) => {
    if (av == null && bv == null) return 0;
    if (av == null) return 1;
    if (bv == null) return -1;
    return sortDirectionValue === 'asc' ? av - bv : bv - av;
  };
  const toNumRaw = (raw, field, fallback) => {
    const v = raw?.[field] ?? fallback;
    if (v == null || v === '') return null;
    if (typeof v === 'object') {
      const c = v.current ?? v.score ?? v.value ?? null;
      if (c == null) return null;
      const n = Number(c);
      return isNaN(n) ? null : n;
    }
    const n = Number(v);
    return isNaN(n) ? null : n;
  };

  const admobPosterSortActive =
    typeof payload.admobPosterSort === 'string' &&
    payload.admobPosterSort.trim() !== '' &&
    payload.admobPosterSort !== 'NA';

  // Map first, then sort using the cleaned-up `popularity` (or `runningDays`)
  // value — guarantees the order matches what the cards actually display.
  const mappedAdsBeforeTypeFilter = rawAds.map(mapAdToCard);
  const requestedNetworksForType = Array.isArray(payload.network)
    ? payload.network.map(n => String(n).trim().toLowerCase())
    : [String(payload.network || '').trim().toLowerCase()];
  const redditTypeFilterActive = requestedNetworksForType.length > 0
    && requestedNetworksForType.every(n => n === 'reddit')
    && Array.isArray(payload.type)
    && payload.type.length > 0
    && !payload.type.every(t => String(t).trim().toUpperCase() === 'NA');
  const selectedRedditTypes = new Set(
    (Array.isArray(payload.type) ? payload.type : [payload.type])
      .map(t => String(t).trim().toLowerCase())
      .filter(t => t && t !== 'na'),
  );
  const renderableIndexes = redditTypeFilterActive
    ? mappedAdsBeforeTypeFilter.reduce((indexes, mapped, index) => {
        // This is intentionally the same source order used by AnalyticsModal:
        // adType || type || ad_type.
        const analyticsType = String(
          mapped.adType || rawAds[index]?.type || rawAds[index]?.ad_type || '',
        ).trim().toLowerCase();
        if (selectedRedditTypes.has(analyticsType)) indexes.push(index);
        return indexes;
      }, [])
    : mappedAdsBeforeTypeFilter.map((_, index) => index);
  const mappedAds = renderableIndexes.map(index => mappedAdsBeforeTypeFilter[index]);
  const renderableRawAds = renderableIndexes.map(index => rawAds[index]);
  let sortedAds;
  if (admobPosterSortActive) {
    // AdMob Poster Intelligence is backend-scoped: the server already ranks
    // only AdMob rows and preserves every other network's native order.
    // Re-sorting the merged response here would make that AdMob-only ranking
    // appear to affect Facebook/Google/etc in mixed or All-platform views.
    sortedAds = mappedAds;
  } else if (mappedAds.length <= 1) {
    sortedAds = mappedAds;
  } else if (MAPPED_NUMERIC_FIELDS[sortField]) {
    const mappedKey = MAPPED_NUMERIC_FIELDS[sortField];
    sortedAds = [...mappedAds].sort((a, b) => {
      const av = a[mappedKey] == null ? null : Number(a[mappedKey]);
      const bv = b[mappedKey] == null ? null : Number(b[mappedKey]);
      return cmpNumeric(av, bv);
    });
  } else if (RAW_NUMERIC_FIELDS.has(sortField)) {
    // For these we pair mapped ads with their raw counterparts so the
    // comparator can read numeric values that mapAdToCard formatted into
    // display strings.
    const paired = mappedAds.map((m, i) => ({ m, raw: renderableRawAds[i] }));
    paired.sort((a, b) => cmpNumeric(
      toNumRaw(a.raw, sortField, sortField === 'days_running' ? a.m.runningDays : undefined),
      toNumRaw(b.raw, sortField, sortField === 'days_running' ? b.m.runningDays : undefined),
    ));
    sortedAds = paired.map(p => p.m);
  } else {
    const paired = mappedAds.map((m, i) => ({ m, raw: renderableRawAds[i] }));
    const dateCompare = (a, b) => {
      const aValue = sortField === 'domain_registration_date'
        ? (a.raw?.domain_registration_date ?? a.raw?.domain_registered_date)
        : a.raw?.[sortField];
      const bValue = sortField === 'domain_registration_date'
        ? (b.raw?.domain_registration_date ?? b.raw?.domain_registered_date)
        : b.raw?.[sortField];
      const av = toTs(aValue);
      const bv = toTs(bValue);
      return sortDirectionValue === 'asc' ? av - bv : bv - av;
    };
    paired.sort(dateCompare);
    sortedAds = paired.map(p => p.m);
  }

  // Fire-and-forget user activity — only on fresh search (skip=0), not scroll pagination
  if (shouldTrackActivity) {
    const loggedActivity = activityPayload(
      (json.errors && typeof json.errors === 'object' && Object.keys(json.errors).length)
        ? Object.entries(json.errors).map(([network, message]) => ({ network, message: String(message) }))
        : 'NA',
    );
    // The log is for the tabs the user picked, which can differ from the
    // networks actually searched (e.g. Meta Ads Library on Google + YouTube runs
    // a Facebook + Instagram search only for the "We have ads in…" banner).
    // Count only returned ads from the logged networks, so ads from other
    // networks never inflate the logged ad count.
    const loggedNetworks = (Array.isArray(loggedActivity.network) ? loggedActivity.network : [])
      .map((n) => String(n).toLowerCase());
    const countAllAds = loggedActivity.isAllTab || loggedNetworks.length === 0 || loggedNetworks.includes('all');
    const adsReturned = countAllAds
      ? sortedAds.length
      : sortedAds.filter((ad) => !ad.network || loggedNetworks.includes(String(ad.network).toLowerCase())).length;
    trackUserActivity(loggedActivity, sanitizedMeta, { adsReturned, signal });
  }

  return {
    ads: sortedAds,
    meta: sanitizedMeta,
    // Common Search keeps per-network controller failures in a 200 response
    // so mixed-network searches can still render successful networks. Preserve
    // those details for AI Search instead of turning them into a false
    // planner/traffic error when every requested network fails.
    ...(json.errors && typeof json.errors === 'object' && Object.keys(json.errors).length > 0
      ? { errors: json.errors }
      : {}),
    // AI diagnostics need the original field names to compare DS expectations.
    // Keep this opt-in because retaining the raw page doubles memory for normal
    // searches without changing the rendered result.
    ...(aiExecution ? { rawAds } : {}),
  };
};

/**
 * Cheap search probe used for UI availability checks.
 * We keep the full search payload logic, but only ask the backend for one row
 * so the UI can tell whether a filter preset would actually surface ads.
 */
export const fetchAdsPresence = async (filters = {}, { signal } = {}) => {
  const payload = buildSearchPayload(filters);
  payload.take = '1';
  payload.page_size = 1;
  payload.skip = 0;

  const response = await fetch(`${PAS_API_BASE}/api/v1/common/ads/search`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(getPASToken() ? { Authorization: `Bearer ${getPASToken()}` } : {}),
    },
    body: JSON.stringify(payload),
    signal,
  });

  await checkFor401(response);

  if (response.status === 403) {
    const json = await response.json();
    const err = new Error(json.message || 'Access restricted by your plan.');
    err.code = 403;
    err.showSubscriptionModal = json.showSubscriptionModal || false;
    err.platformRestriction = json.platformRestriction || false;
    err.restrictedFilters = json.restrictedFilters || [];
    err.allowedPlatforms = json.allowedPlatforms || [];
    throw err;
  }

  if (!response.ok) {
    throw new Error(`Ads API error: ${response.status}`);
  }

  const json = await response.json();
  if (json.code === 401 || (typeof json.message === 'string' && json.message.toLowerCase().includes('token expired'))) {
    handle401();
    throw new Error('Unauthorized: Token expired');
  }

  const rawAds = sanitizeFrontendRawAds(json.data || []);
  const sanitizedMeta = sanitizeFrontendMeta(json.meta || {});
  return {
    hasAds: rawAds.length > 0,
    total: sanitizedMeta?.total ?? 0,
    meta: sanitizedMeta,
  };
};

/**
 * Batch availability probe for the AI quick filters.
 * The frontend sends one request with every candidate preset, and the backend
 * reuses the live search path to answer which presets would actually surface ads.
 */
export const fetchAiQuickFilterAvailability = async (payload = {}, { signal } = {}) => {
  const requestPayload = {
    ...payload,
    ...(Array.isArray(payload.activePlatforms)
      ? { activePlatforms: sanitizeFrontendNetworkList(payload.activePlatforms) }
      : {}),
    ...(Array.isArray(payload.presets)
      ? {
          presets: payload.presets.map((preset) => ({
            ...preset,
            payload: preset?.payload
              ? {
                  ...preset.payload,
                  ...(Array.isArray(preset.payload.network)
                    ? { network: sanitizeFrontendNetworkList(preset.payload.network) }
                    : {}),
                }
              : preset?.payload,
          })),
        }
      : {}),
  };

  const response = await fetch(`${PAS_API_BASE}/api/v1/common/ads/ai-quick-filters/availability`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(getPASToken() ? { Authorization: `Bearer ${getPASToken()}` } : {}),
    },
    body: JSON.stringify(requestPayload),
    signal,
  });

  await checkFor401(response);

  if (response.status === 403) {
    const json = await response.json();
    const err = new Error(json.message || 'Access restricted by your plan.');
    err.code = 403;
    err.showSubscriptionModal = json.showSubscriptionModal || false;
    err.platformRestriction = json.platformRestriction || false;
    err.restrictedFilters = json.restrictedFilters || [];
    err.allowedPlatforms = json.allowedPlatforms || [];
    throw err;
  }

  if (!response.ok) {
    throw new Error(`Ads API error: ${response.status}`);
  }

  const json = await response.json();
  if (json.code === 401 || (typeof json.message === 'string' && json.message.toLowerCase().includes('token expired'))) {
    handle401();
    throw new Error('Unauthorized: Token expired');
  }

  return {
    availability: json.availability || {},
    visiblePresetIds: json.visiblePresetIds || [],
    totalPresets: json.totalPresets || 0,
  };
};

/**
 * Fetches up to 100 ads for CSV export using the current search/filter state.
 * Identical to fetchAds but overrides take=100 and skip=0 in the payload.
 */
export const fetchAdsForExport = async (filters = {}) => {
  const payload = buildSearchPayload(filters);
  payload.take = '100';
  payload.skip = 0;

  const response = await fetch(`${PAS_API_BASE}/api/v1/common/ads/search`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(getPASToken() ? { Authorization: `Bearer ${getPASToken()}` } : {}),
    },
    body: JSON.stringify(payload),
  });

  if (!response.ok) return [];
  const json = await response.json();
  const rawAds = sanitizeFrontendRawAds(json.data || []);
  return rawAds.map(mapAdToCard);
};

/**
 * Fetches exactly one ad for the landing page.
 * Uses the specialized Node.js endpoint that returns raw DB/ES data for a single ID.
 */
export const fetchLandingAd = async (network, adId) => {
  // const PAS_API_BASE = import.meta.env.VITE_PAS_NODE_API_URL || "http://localhost:3000";

  const response = await fetch(`${PAS_API_BASE}/api/v1/common/ads/getAdsByAdvertiser`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(getPASToken() ? { Authorization: `Bearer ${getPASToken()}` } : {}),
    },
    body: JSON.stringify({ ad_id: adId, network: network.toLowerCase() }),
  });

  await checkFor401(response);
  if (!response.ok) {
    throw new Error(`Landing Ad API error: ${response.status}`);
  }

  const json = await response.json();
  // This endpoint returns an array of ads in 'data'
  const rawAds = sanitizeFrontendRawAds(json.data || []);
  return {
    ads: rawAds.map(ad => mapAdToCard({ ...ad, network })),
    meta: { total: rawAds.length },
  };
};

/**
 * @deprecated Use fetchSDUIConfig() from sduiService.js instead.
 * Fetches UI configuration from the backend (legacy endpoint).
 */
export const fetchUIConfig = async () => {
  console.warn('[DEPRECATED] fetchUIConfig() — use fetchSDUIConfig() from sduiService.js');
  try {
    const response = await fetch('http://localhost:8080/api/ui/config');
    if (!response.ok) {
      throw new Error('Failed to fetch UI configuration');
    }
    return await response.json();
  } catch (error) {
    console.error('Error fetching UI config:', error);
    return getDefaultUIConfig();
  }
};

/**
 * Default UI configuration as fallback
 */
const getDefaultUIConfig = () => ({
  header: {
    search_types: [
      { id: 'search_keyword', label: 'Keyword', unique_identifier: 'keyword', api_field: 'keyword' },
      { id: 'search_advertiser', label: 'Advertiser', unique_identifier: 'advertiser', api_field: 'advertiser_name' }
    ],
    platforms: [
      { id: 'platform_facebook', label: 'FB', unique_identifier: 'facebook', selected_by_default: true },
      { id: 'platform_instagram', label: 'IG', unique_identifier: 'instagram', selected_by_default: true },
      { id: 'platform_youtube', label: 'YT', unique_identifier: 'youtube', selected_by_default: false },
      { id: 'platform_linkedin', label: 'IN', unique_identifier: 'linkedin', selected_by_default: false },
      { id: 'platform_google', label: 'GGL', unique_identifier: 'google', selected_by_default: false }
    ],
    sorting: [
      { id: 'sort_newest', label: 'Newest', unique_identifier: 'newest', default: true, query_sort: '-created_at' },
      { id: 'sort_popular', label: 'Popular', unique_identifier: 'popular', default: false, query_sort: '-likes' }
    ],
    features: [],
    search_config: {
      placeholder: 'Search keyword, advertiser, or domain...',
      min_length: 2,
      max_length: 120,
      debounce_ms: 400,
      autosuggest: true
    }
  },
  sidebar_filters: []
});
export const buildAuditPrompt = (ad) =>
  `Analyze this ad:\nTitle: "${ad.title}"\nAdvertiser: "${ad.advertiser}"\nCategory: "${ad.subtitle}"\nEngagement: ${ad.likes} likes, ${ad.views} views, ${ad.shares} shares.\n\nBrief bulleted insights on:\n1. Core psychological trigger\n2. Target audience persona\n3. Performance prediction\n4. One improvement tip`;

/**
 * Builds a campaign strategy prompt for a list of ads.
 */
export const buildCampaignPrompt = (ads) =>
  `Based on these ads:\n${ads.map(a => `- ${a.title}`).join('\n')}\n\nGenerate a concise 30-day blitz strategy for a new competitor.`;

// ─────────────────────────────────────────────────────────────────────────────
// Filters API
// ─────────────────────────────────────────────────────────────────────────────

/**
 * @deprecated Use fetchSDUIConfig() from sduiService.js instead.
 * Fetches filter configuration from the backend API (legacy endpoint).
 */
export const fetchFilters = async () => {
  console.warn('[DEPRECATED] fetchFilters() — use fetchSDUIConfig() from sduiService.js');
  const response = await fetch('http://localhost:8080/api/filters');
  if (!response.ok) {
    throw new Error('Failed to fetch filters');
  }
  const data = await response.json();
  return data.groups;
};

// ─────────────────────────────────────────────────────────────────────────────
// Competitor Analysis API
// ─────────────────────────────────────────────────────────────────────────────

// Marker so callers (and the caller of checkCompetitorProcess) can tell a
// client-side timeout apart from a real network/HTTP error.
export class CompetitorFetchTimeoutError extends Error {
  constructor(path) {
    super(`Competitor API ${path} timed out`);
    this.name = 'CompetitorFetchTimeoutError';
  }
}

export const competitorFetch = async (path, options = {}) => {
  const token = getAuthToken();
  const { timeoutMs, ...fetchOptions } = options;

  // Build headers safely
  const headers = {
    'Content-Type': 'application/json',
    ...(fetchOptions.headers || {}),
  };

  // Always override Authorization (important)
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  // Optional client-side timeout (opt-in via `timeoutMs`) — without this, a
  // hung backend response (e.g. the DS competitor-generation call taking too
  // long) leaves this fetch pending forever, with nothing to ever clear a
  // loading spinner tied to it. Mirrors the backend's own DS_PREPARE_TIMEOUT_MS.
  const controller = timeoutMs ? new AbortController() : null;
  const timer = timeoutMs ? setTimeout(() => controller.abort(), timeoutMs) : null;

  let res;
  try {
    res = await fetch(`${COMPETITOR_API_BASE}${path}`, {
      ...fetchOptions,
      headers,
      cache: 'no-store', // avoids 304 issues
      ...(controller ? { signal: controller.signal } : {}),
    });
  } catch (err) {
    if (err.name === 'AbortError') throw new CompetitorFetchTimeoutError(path);
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
  }

  // Safe JSON parsing
  let data = null;
  try {
    data = await res.json();
  } catch (e) {
    data = null;
  }

  if (res.status === 401) { handle401(); throw new Error('Unauthorized: Token expired'); }
  if (!res.ok) {
    console.error("API Error:", res.status, data);
    // Surface the backend's own validation/error message when it sent one
    // (e.g. "Please enter a valid website URL...") instead of always
    // collapsing every failure into the same generic status-code string —
    // callers that show `err.message` directly in a toast previously had no
    // way to display anything more specific than "failed: 400" for every
    // possible reason a request could be rejected.
    const err = new Error(
      data?.body?.message || data?.message || `Competitor API ${path} failed: ${res.status}`,
    );
    err.status = res.status;
    err.body = data;
    throw err;
  }

  return data; // direct JSON
};

export const CompetitorAPI = {
  // Initialize user session — check if user exists, auto-create if not (mirrors Laravel dashFunction).
  // Always calls /create-comp-details with the CURRENT plan_id, even when the user already
  // exists — that endpoint upserts (see compeitetor_analysis's competitorService.js `create()`,
  // fixed 2026-07-14) so an existing user's plan_id/plan_expiry_date stay in sync with whatever
  // plan they're currently on. Previously the existing-user branch just returned the cached _id
  // without ever syncing, so brand/competitor-limit enforcement kept checking a plan_id frozen
  // at whatever it was the very first time this account ever opened the Projects section.
  initializeCompetitorSession: async (user) => {
    const email = user?.email || "";
    const checkRes = await competitorFetch(`/check-user?email=${encodeURIComponent(email)}`, { method: 'GET' });

    const syncPayload = {
      amember_id:       user?.user_id  || user?.id || "",
      // userSubscriptionType = aMember-path JWTs, plan_id = SQL/legacy-path JWTs — same
      // fallback pattern used everywhere else this claim is read (planAccessMiddleware,
      // authRoutes, marketTrends.js). Previously only checked userSubscriptionType, so a
      // legacy plan's brand/competitor limit sync silently never happened for SQL users.
      plan_id:          user?.userSubscriptionType || user?.plan_id || "",
      plan_expiry_date: user?.expiry_date || new Date().toISOString(),
      email:            email,
      userName:         user?.login    || "",
    };

    if (checkRes?.statusCode === 201) {
      // User exists — sync plan_id/plan_expiry_date, then return their MongoDB _id.
      // Fire-and-forget-safe: a sync failure shouldn't block the session, the backend
      // also fails open on its own sync step.
      competitorFetch('/create-comp-details', { method: 'POST', body: JSON.stringify(syncPayload) }).catch(() => {});
      return checkRes?.body?.data?._id || null;
    }

    if (checkRes?.statusCode === 401) {
      // User not found — register them
      const createRes = await competitorFetch('/create-comp-details', {
        method: 'POST',
        body: JSON.stringify(syncPayload),
      });
      return createRes?.body?.data?._id || null;
    }

    return null;
  },

  // Dashboard projects
  getDashboardProjects: (mongoId) =>
    competitorFetch('/project-details', {
      method: 'POST',
      body: JSON.stringify({ user_id: mongoId }),
    }),

  // Competitor count
  getCompetitorCount: (name) =>
    competitorFetch('/get-competitor-count', {
      method: 'POST',
      body: JSON.stringify({ competitors: [name] }),
    }),

  getCompetitorCountNew: (names) =>
    competitorFetch('/get-competitor-count-new', {
      method: 'POST',
      body: JSON.stringify({ competitors: names }),
    }),

  // Keywords
  fetchKeywordsBasedOnWebsite: (webSiteUrl, adv) =>
    competitorFetch('/fetch-keywords-basedOnWebsite', {
      method: 'POST',
      body: JSON.stringify({ webSiteUrl, adv }),
    }),

  // Competitor process. timeoutMs slightly exceeds the backend's own
  // DS_PREPARE_TIMEOUT_MS (45s) so the backend's clean timeout error wins the
  // race in the normal case; this is only a backstop for when the backend
  // itself doesn't respond in time.
  checkCompetitorProcess: (contentRefId, keywords, limit, advertiser, userId, country) =>
    competitorFetch('/check-competitor-process', {
      method: 'POST',
      timeoutMs: 50000,
      body: JSON.stringify({
        content_ref_id: contentRefId,
        keywords,
        limit,
        advertiser,
        user_id: userId,
        country,
      }),
    }),

  // Store competitors. This is awaited directly by handleSubmitData right
  // after checkCompetitorProcess — same spinner-visible chain — and the
  // backend's own DS `/list` call has a matching DS_REQUEST_TIMEOUT_MS bound,
  // so this needs one too (its caller already treats a failure here as
  // non-fatal: "socket will still deliver data from background loop").
  getStoreProcessCompetitors: (advertiser, contentRefId, target, userId) =>
    competitorFetch('/get-store-process-competitors', {
      method: 'POST',
      timeoutMs: 50000,
      body: JSON.stringify({
        advertiser,
        content_ref_id: contentRefId,
        target,
        user_id: userId,
      }),
    }),

  // Search competitors
  generateCompetitorsSearch: (project_name, userId, page = 1, limit = 10) =>
    competitorFetch('/compeitetor-name-client', {
      method: 'POST',
      body: JSON.stringify({
        project_name,
        user_id: userId,
        page,
        limit,
      }),
    }),

  // Update monitoring
  updateMonitoringStatus: (data) =>
    competitorFetch('/update-monitoring', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  // Check brand
  checkBrand: (brand, competitorUserId) =>
    competitorFetch('/check-brand', {
      method: 'POST',
      body: JSON.stringify({ brand, user_id: competitorUserId })
    }),

  // ── Members + per-brand competitor-email CC ──
  // (see compeitetor_analysis/docs/MEMBER_CC_MANIFEST.md)
  listMembers: (userId) =>
    competitorFetch('/members/list', { method: 'POST', body: JSON.stringify({ user_id: userId }) }),
  addMember: (userId, name, email) =>
    competitorFetch('/members/add', { method: 'POST', body: JSON.stringify({ user_id: userId, name, email }) }),
  updateMember: (userId, memberId, patch) =>
    competitorFetch('/members/update', { method: 'POST', body: JSON.stringify({ user_id: userId, member_id: memberId, ...patch }) }),
  deleteMember: (userId, memberId) =>
    competitorFetch('/members/delete', { method: 'POST', body: JSON.stringify({ user_id: userId, member_id: memberId }) }),
  getBrandCc: (userId, projectId) =>
    competitorFetch('/brand-cc/get', { method: 'POST', body: JSON.stringify({ user_id: userId, project_id: projectId }) }),
  setBrandCc: (userId, projectId, memberIds) =>
    competitorFetch('/brand-cc/set', { method: 'POST', body: JSON.stringify({ user_id: userId, project_id: projectId, member_ids: memberIds }) }),

  // ── Analytics / Comparison Endpoints ─────────────────────────────

  // Monthly ad count breakdown by platform
  getAdCount: (competitor) =>
    competitorFetch('/get-ad-count', {
      method: 'POST',
      body: JSON.stringify({ competitors: competitor }),
    }),

  // Monthly engagement stats (likes, comments, shares, views) per platform
  getLCS: (competitor) =>
    competitorFetch('/get-lcs', {
      method: 'POST',
      body: JSON.stringify({ competitors: competitor }),
    }),

  // Average budget by monthly/daily/yearly per platform
  getAverageBudget: (competitor, startDate, endDate) =>
    competitorFetch('/get-avgbud-data', {
      method: 'POST',
      body: JSON.stringify({ competitors: competitor, ...(startDate && { startDate }), ...(endDate && { endDate }) }),
    }),

  // Top countries, ad positions, CTA trends per platform
  getFrequentData: (competitor) =>
    competitorFetch('/get-frequent-data', {
      method: 'POST',
      body: JSON.stringify({ competitors: competitor }),
    }),

  // Engagement analytics (impression, popularity, engagement rates)
  getEngagement: (competitor) =>
    competitorFetch('/get-engagement', {
      method: 'POST',
      body: JSON.stringify({ competitors: competitor }),
    }),

  // Top 5 most-liked ads (full ad documents) per platform
  getTopLikes: (competitor) =>
    competitorFetch('/get-top-likes', {
      method: 'POST',
      body: JSON.stringify({ competitors: competitor }),
    }),

  // Top 5 most popular ads (full ad documents) per platform
  getTopPopularity: (competitor) =>
    competitorFetch('/get-top-popularity', {
      method: 'POST',
      body: JSON.stringify({ competitors: competitor }),
    }),

  // Top 5 longest running ads (full ad documents) per platform
  getLongest: (competitor) =>
    competitorFetch('/get-longest', {
      method: 'POST',
      body: JSON.stringify({ competitors: competitor }),
    }),

  // Rename a project's brand/advertiser name.
  // Prefer the stable project_id/content_ref_id so a running analysis stays
  // attached to the same Mongo doc even if the visible brand label changes.
  renameAdvertiser: (userId, oldName, newName, projectId = null, contentRefId = null) =>
    competitorFetch('/update-advertiser', {
      method: 'PATCH',
      body: JSON.stringify({
        user_id: userId,
        advertiser: [oldName],
        newadvertiser: newName,
        ...(projectId ? { project_id: projectId } : {}),
        ...(contentRefId ? { content_ref_id: contentRefId } : {}),
      }),
    }),

  // Delete a project (competitors_request doc) by user_id + advertiser name
  deleteProject: (userId, advertiser) =>
    competitorFetch('/delete-project', {
      method: 'POST',
      body: JSON.stringify({ user_id: userId, advertiser }),
    }),

  // Manually add a competitor to an existing project
  addManualCompetitor: ({ userId, advertiser, competitorName, competitorUrl }) =>
    competitorFetch('/add-manual-competitor', {
      method: 'POST',
      body: JSON.stringify({
        user_id: userId,
        advertiser,
        competitor_name: competitorName,
        competitor_url: competitorUrl,
      }),
    }),

  // Detach a competitor from a project (removes it in MongoDB so it stays gone
  // after reload). Resolves by id; falls back to name on the backend.
  deleteCompetitor: ({ userId, advertiser, competitorId, competitorName }) =>
    competitorFetch('/delete-competitor', {
      method: 'POST',
      body: JSON.stringify({
        user_id: userId,
        advertiser,
        competitor_id: competitorId,
        competitor_name: competitorName,
      }),
    }),
};

/**
 * Fetch insights for an advertiser based on date range.
 * @param {Object} params
 * @param {number} params.post_owner_id
 * @param {string} params.from_date - YYYY-MM-DD
 * @param {string} params.to_date - YYYY-MM-DD
 * @param {'lcs'|'country'|'user'} params.type
 * @param {number} params.user_id
 * @returns {Promise<Object>}
 */
export const getAdvertiserInsightsByDateRange = async ({ post_owner_id, from_date, to_date, type, user_id = 281, network = 'facebook' }) => {
  const platformRoute = PLATFORM_ROUTE_MAP[(network || 'facebook').toLowerCase()] || 'facebook';
  const res = await fetch(`${PAS_API_BASE}/api/v1/${platformRoute}/ads/getAdvertiserInsightsByDateRange`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${getPASToken()}`,
    },
    body: JSON.stringify({ post_owner_id, from_date, to_date, type, user_id }),
  });

  await checkFor401(res);
  const data = await res.json();
  if (!res.ok && res.status !== 400) {
    throw new Error(`getAdvertiserInsightsByDateRange failed: ${res.status}`);
  }
  return data;
};

// ─── Google Competitive Intelligence (Tier-1 aggregations) ────────────────────
// SpyFu-style surfaces backed by the google_ads_data ES index:
//   keywords/insight     → Keyword Explorer (advertisers/domains competing on a keyword)
//   advertiser/profile   → Advertiser Profile (keyword portfolio, domains, trend, geo)
//   ads/trends           → time-series for any filter context
// All return { code, message, data }.
const postGoogleIntel = async (path, body) => {
  const res = await fetch(`${PAS_API_BASE}/api/v1/google/${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${getPASToken()}`,
    },
    body: JSON.stringify(body),
  });
  await checkFor401(res);
  const data = await res.json();
  // 400 = "no data" (valid empty result); only throw on real transport/server errors.
  if (!res.ok && res.status !== 400) throw new Error(`google/${path} failed: ${res.status}`);
  return data;
};

// Per-user access probe for Keywords Explorer (mirrors fetchMarketTrendsAccess).
// GET /api/v1/google/keywords/access → { data: { enabled } }, where enabled =
// feature flag on AND either the user override or plan entitlement grants it.
// Request failures throw so the UI does not mislabel them as plan denials.
export const fetchKeywordExplorerAccess = async () => {
  const res = await fetch(`${PAS_API_BASE}/api/v1/google/keywords/access`, {
    headers: { ...(getPASToken() ? { Authorization: `Bearer ${getPASToken()}` } : {}) },
  });
  await checkFor401(res);
  if (!res.ok) throw new Error(`keywords/access failed: ${res.status}`);
  const data = await res.json();
  return !!data?.data?.enabled;
};

export const getGoogleKeywordInsight = ({ keyword, from_date, to_date, country, top_n, interval, creatives, user_id = 281 } = {}) =>
  postGoogleIntel('keywords/insight', { keyword, from_date, to_date, country, top_n, interval, creatives, user_id });

export const getGoogleAdvertiserProfile = ({ post_owner_id, post_owner_name, from_date, to_date, top_n, interval, creatives, user_id = 281 } = {}) =>
  postGoogleIntel('advertiser/profile', { post_owner_id, post_owner_name, from_date, to_date, top_n, interval, creatives, user_id });

export const getGoogleAdTrends = ({ interval, date_field, split, keyword, advertiser, target_keyword, country, type, from_date, to_date, user_id = 281 } = {}) =>
  postGoogleIntel('ads/trends', { interval, date_field, split, keyword, advertiser, target_keyword, country, type, from_date, to_date, user_id });

// ─── Keywords Explorer (Ahrefs/SEMrush-style browsable keyword database) ──────
// Backed by the keyword_stats rollup (SQL), not live ES — see
// GOOGLE_COMPETITIVE_INTEL_FEATURE.md. Volume/Competition/Growth are proxies
// derived from PowerAdSpy's own crawled Google Ads corpus, not real search
// volume / backlink-based Keyword Difficulty (no third-party data provider).
export const getGoogleKeywordsExplorer = ({ page, page_size, sort_by, sort_dir, volume_min, volume_max, competition_min, competition_max, growth_min, growth_max, category, country, include, exclude, first_seen_after, user_id = 281 } = {}) =>
  postGoogleIntel('keywords/explorer', { page, page_size, sort_by, sort_dir, volume_min, volume_max, competition_min, competition_max, growth_min, growth_max, category, country, include, exclude, first_seen_after, user_id });

export const getGoogleKeywordIdeas = ({ keyword, top_n, user_id = 281 } = {}) =>
  postGoogleIntel('keywords/ideas', { keyword, top_n, user_id });

export const createGoogleKeywordList = ({ name, country, user_id = 281 } = {}) =>
  postGoogleIntel('keywords/lists', { name, country, user_id });

export const getGoogleKeywordLists = ({ user_id = 281 } = {}) =>
  postGoogleIntel('keywords/lists/get', { user_id });

export const renameGoogleKeywordList = ({ id, name, user_id = 281 } = {}) =>
  postGoogleIntel(`keywords/lists/${id}/rename`, { name, user_id });

export const deleteGoogleKeywordList = ({ id, user_id = 281 } = {}) =>
  postGoogleIntel(`keywords/lists/${id}/delete`, { user_id });

export const getGoogleKeywordListItems = ({ id, user_id = 281 } = {}) =>
  postGoogleIntel(`keywords/lists/${id}/items/get`, { user_id });

export const addGoogleKeywordsToList = ({ id, keywords, user_id = 281 } = {}) =>
  postGoogleIntel(`keywords/lists/${id}/items`, { keywords, user_id });

export const removeGoogleKeywordFromList = ({ id, keyword_id, user_id = 281 } = {}) =>
  postGoogleIntel(`keywords/lists/${id}/items/remove`, { keyword_id, user_id });

// CSV/TXT file upload — multipart, so this bypasses postGoogleIntel's JSON body.
export const importGoogleKeywordsFile = async ({ file, user_id = 281 } = {}) => {
  const form = new FormData();
  if (file) form.append('file', file);
  form.append('user_id', user_id);
  const res = await fetch(`${PAS_API_BASE}/api/v1/google/keywords/import`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${getPASToken()}` },
    body: form,
  });
  await checkFor401(res);
  const data = await res.json();
  if (!res.ok && res.status !== 400) throw new Error(`google/keywords/import failed: ${res.status}`);
  return data;
};

// Pasted (comma/newline-separated) keywords — no file, JSON body.
export const importGoogleKeywordsText = ({ text, user_id = 281 } = {}) =>
  postGoogleIntel('keywords/import', { text, user_id });

// ─── Google custom keywords (user uploads an Excel sheet; a scraper works through it) ───
// The backend takes the user from the login token — nothing user-specific is sent here.
const CUSTOM_KEYWORDS_URL = `${PAS_API_BASE}/api/v1/google/custom-keywords`;

// Whether this user gets Custom Keyword at all (config customKeywords.enabled + allowedUserIds).
// Cached per login token, so the three filter-bar mounts share one request.
let customKeywordAccessCache = { token: null, promise: null };
export const getCustomKeywordAccess = () => {
  const token = getPASToken();
  if (customKeywordAccessCache.promise && customKeywordAccessCache.token === token) return customKeywordAccessCache.promise;
  const promise = (async () => {
    const res = await fetch(`${CUSTOM_KEYWORDS_URL}/access`, { headers: { Authorization: `Bearer ${token}` } });
    await checkFor401(res);
    if (!res.ok) throw new Error(`custom-keywords/access failed: ${res.status}`);
    return res.json();
  })();
  customKeywordAccessCache = { token, promise };
  promise.catch(() => { customKeywordAccessCache = { token: null, promise: null }; });
  return promise;
};

// Downloads the sample sheet ('xlsx' or 'csv') through a temporary link (the endpoint needs the auth header).
export const downloadCustomKeywordSample = async (format = 'xlsx') => {
  const type = format === 'csv' ? 'csv' : 'xlsx';
  const res = await fetch(`${CUSTOM_KEYWORDS_URL}/sample?format=${type}`, { headers: { Authorization: `Bearer ${getPASToken()}` } });
  await checkFor401(res);
  if (!res.ok) throw new Error(`custom-keywords/sample failed: ${res.status}`);
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = `custom-keywords-sample.${type}`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
};

// Returns the server's { code, message, data } as-is, including 400/503, so the dialog can show its message.
// With an `onProgress(percent)` callback it uploads through XMLHttpRequest, because fetch cannot report upload progress.
export const uploadCustomKeywordsFile = async (file, onProgress) => {
  const form = new FormData();
  form.append('file', file);
  if (typeof onProgress !== 'function') {
    const res = await fetch(`${CUSTOM_KEYWORDS_URL}/upload`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${getPASToken()}` },
      body: form,
    });
    await checkFor401(res);
    return res.json().catch(() => ({ code: res.status, message: 'Upload failed. Please try again.' }));
  }
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${CUSTOM_KEYWORDS_URL}/upload`);
    xhr.setRequestHeader('Authorization', `Bearer ${getPASToken()}`);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && e.total > 0) onProgress(Math.min(100, Math.round((e.loaded / e.total) * 100)));
    };
    xhr.onerror = () => reject(new Error('Network error while uploading'));
    xhr.onload = async () => {
      try {
        await checkFor401({ status: xhr.status });
        let body;
        try { body = JSON.parse(xhr.responseText); } catch { body = { code: xhr.status, message: 'Upload failed. Please try again.' }; }
        resolve(body);
      } catch (err) { reject(err); }
    };
    xhr.send(form);
  });
};

export const fetchMyCustomKeywords = async ({ page = 1, pageSize = 50, status } = {}) => {
  const params = new URLSearchParams({ page, page_size: pageSize });
  if (status) params.set('status', status);
  const res = await fetch(`${CUSTOM_KEYWORDS_URL}?${params}`, { headers: { Authorization: `Bearer ${getPASToken()}` } });
  await checkFor401(res);
  return res.json().catch(() => ({ code: res.status, message: 'Could not load your keywords.' }));
};

/**
 * Creates a shareable link for an ad.
 * Backend hardcodes 7-day expiry.
 * Returns { token, expiresAt } from the backend.
 */
export const createShareLink = async ({ adId, network }) => {
  const response = await fetch(`${PAS_API_BASE}/api/v1/common/ads/share`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(getPASToken() ? { Authorization: `Bearer ${getPASToken()}` } : {}),
    },
    body: JSON.stringify({
      ad_id: adId,
      network: network.toLowerCase(),
    }),
  });

  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    throw new Error(err.message || `Share link API error: ${response.status}`);
  }

  const json = await response.json();
  return { token: json.token, expiresAt: json.expires_at };
};

// Network → the ad-id field name the backend expects (mirrors useAdInsights).
const AD_COUNTRY_ID_FIELD = {
  facebook: 'facebook_ad_id',
  instagram: 'instagram_ad_id',
  youtube: 'youtube_ad_id',
  google: 'google_text_ad_id',
  gdn: 'gdn_ad_id',
  native: 'native_ad_id',
  linkedin: 'linkedin_ad_id',
  reddit: 'reddit_ad_id',
  quora: 'quora_ad_id',
  pinterest: 'pinterest_ad_id',
  tiktok: 'tiktok_ad_id',
};

/**
 * Ad-level country reach — the single `country` insight, without the full
 * getAdInsights SSE stream. Used by the Ad Details popup (first country + "N more").
 * Returns [{ country, iso }] (empty array when the ad has no stored country data).
 */
export const getAdCountry = async ({ adId, network = 'facebook' }) => {
  const net = (network || 'facebook').toLowerCase();
  const idField = AD_COUNTRY_ID_FIELD[net] || 'facebook_ad_id';
  const res = await fetch(`${PAS_API_BASE}/api/v1/common/ads/ad-country`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(getPASToken() ? { Authorization: `Bearer ${getPASToken()}` } : {}),
    },
    body: JSON.stringify({ network: net, [idField]: adId }),
  });
  await checkFor401(res);
  if (!res.ok) throw new Error(`getAdCountry failed: ${res.status}`);
  const json = await res.json();
  return Array.isArray(json?.data) ? json.data : [];
};

/**
 * Fetches a shared ad by its share token.
 * Public endpoint — no auth required.
 * Returns { ad, expiresAt, expired }
 */
export const fetchSharedAd = async (shareToken) => {
  // const PAS_API_BASE = import.meta.env.VITE_PAS_API_BASE_URL || "http://localhost:3000";

  const response = await fetch(`${PAS_API_BASE}/api/v1/common/ads/share/${shareToken}`, {
    method: "GET",
    headers: { "Content-Type": "application/json" },
  });

  if (response.status === 410) {
    const err = new Error("Share link has expired");
    err.status = 410;
    err.expired = true;
    throw err;
  }

  if (!response.ok) {
    throw new Error(`Shared ad API error: ${response.status}`);
  }

  const json = await response.json();
  if (json.expired) {
    return { expired: true, ad: null, expiresAt: null };
  }

  return {
    expired: false,
    ad: mapAdToCard({ ...json.ad, network: json.network || json.ad?.network }),
    expiresAt: json.expires_at,
  };
};

/**
 * Creates a shareable dashboard snapshot.
 * Stores UI state + search payload for guest access.
 * Returns { token, expiresAt }
 */
export const createDashboardShare = async ({ uiState, searchPayload }) => {
  const response = await fetch(`${PAS_API_BASE}/api/v1/common/dashboard/share`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(getPASToken() ? { Authorization: `Bearer ${getPASToken()}` } : {}),
    },
    body: JSON.stringify({ uiState, searchPayload }),
  });

  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    throw new Error(err.message || `Dashboard share API error: ${response.status}`);
  }

  const json = await response.json();
  return { token: json.token, expiresAt: json.expires_at };
};

/**
 * Fetches stored dashboard state by share token.
 * Public — no auth required.
 * Returns { uiState, expiresAt, expired }
 */
export const fetchDashboardState = async (token) => {
  const response = await fetch(`${PAS_API_BASE}/api/v1/common/dashboard/share/${token}`, {
    method: "GET",
    headers: { "Content-Type": "application/json" },
  });

  if (response.status === 410) {
    const err = new Error("Dashboard share link has expired");
    err.status = 410;
    err.expired = true;
    throw err;
  }

  if (!response.ok) {
    const err = new Error(`Dashboard state API error: ${response.status}`);
    err.status = response.status;
    throw err;
  }

  const json = await response.json();
  if (json.expired) {
    return { expired: true, uiState: null, expiresAt: null };
  }

  return {
    expired: false,
    uiState: json.uiState,
    expiresAt: json.expires_at,
  };
};

/**
 * Guest search — runs search using stored dashboard filters.
 * Public — no auth. Limited to 100 ads per network.
 * Returns same structure as fetchAds.
 */
export const guestSearchAds = async (token, skip = 0) => {
  const response = await fetch(`${PAS_API_BASE}/api/v1/common/dashboard/guest-search`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token, skip, user_id: 281 }), // user_id is optional, used for rate limiting in backend
  });

  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    throw new Error(err.message || `Guest search error: ${response.status}`);
  }

  const json = await response.json();
  const rawAds = sanitizeFrontendRawAds(json.data || []);
  const sanitizedMeta = sanitizeFrontendMeta(json.meta || {});

  return {
    ads: rawAds.map(mapAdToCard),
    availableNetworks: sanitizedMeta?.networksWithData || [],
    noDataMessage: rawAds.length === 0 ? "No ads found" : null,
    meta: sanitizedMeta,
    guestLimitReached: sanitizedMeta?.guestLimitReached || false,
  };
};

export const publicSearchAds = async (skip = 0, network = 'all') => {
  const response = await fetch(`${PAS_API_BASE}/api/v1/common/dashboard/public-search`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ skip, network }),
  });

  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    throw new Error(err.message || `Public search error: ${response.status}`);
  }

  const json = await response.json();
  const rawAds = sanitizeFrontendRawAds(json.data || []);
  const sanitizedMeta = sanitizeFrontendMeta(json.meta || {});

  return {
    ads: rawAds.map(mapAdToCard),
    availableNetworks: sanitizedMeta?.networksWithData || [],
    noDataMessage: rawAds.length === 0 ? "No ads found" : null,
    meta: sanitizedMeta,
    guestLimitReached: sanitizedMeta?.guestLimitReached || false,
  };
};

/**
 * Advertiser landing search — Facebook ads for one advertiser, for the public
 * /facebook/landing/advertiser/{name} page. No auth. Backend caps at 30 ads.
 */
export const advertiserLandingSearchAds = async (advertiser, skip = 0) => {
  const response = await fetch(`${PAS_API_BASE}/api/v1/common/dashboard/advertiser-landing-search`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ advertiser, skip }),
  });

  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    throw new Error(err.message || `Advertiser landing search error: ${response.status}`);
  }

  const json = await response.json();
  const rawAds = sanitizeFrontendRawAds(json.data || []);
  const sanitizedMeta = sanitizeFrontendMeta(json.meta || {});

  return {
    ads: rawAds.map(mapAdToCard),
    availableNetworks: sanitizedMeta?.networksWithData || [],
    noDataMessage: rawAds.length === 0 ? "No ads found" : null,
    meta: sanitizedMeta,
    guestLimitReached: sanitizedMeta?.guestLimitReached || false,
  };
};

// ─── Keyword Search store (MongoDB, per-network) ──────────────────────────────
// Stores a frontend search into the new keyword_searches collection.
// Authenticated users ONLY (no guest / public). type: 'keyword' | 'advertiser' | 'domain'.
// network: 'all' or an array/comma-list of platform slugs.
// `country`: the selected country-filter code(s) (string or array), or null/omitted when
// no country filter is applied — the backend stores it on the term and echoes it to scrapers.
// `GT`: true only when the Google Transparency filter was ON for a search that covers Google
// ('all' or a network list containing google). Sent ONLY in that case — omitted otherwise, so
// a non-transparency search carries no GT key at all.
export const saveKeywordSearch = async ({ value, type, network, email, ads_count, country, GT }) => {
  const token = getPASToken();
  if (!token) return null; // authenticated users only
  const res = await fetch(`${PAS_API_BASE}/api/v1/common/keyword-search`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      value,
      type,
      network,
      email,
      ads_count,
      country: country ?? null,
      ...(GT === true ? { GT: true } : {}),
    }),
  });
  await checkFor401(res);
  if (!res.ok) return null;
  return res.json();
};

// ─────────────────────────────────────────────────────────────────────────────
// TikTok Video URL Refresh — called when a TikTok video_url has expired
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Fetch a fresh video URL for a TikTok ad whose CDN link has expired.
 * Calls the backend proxy which scrapes TikTok Creative Center.
 *
 * @param {string} libraryUrl - The TikTok Creative Center library URL
 * @returns {Promise<string|null>} Fresh video URL or null on failure
 */
export const fetchFreshTikTokVideoUrl = async (libraryUrl) => {
  if (!libraryUrl) return null;
  try {
    const res = await fetch(`${PAS_API_BASE}/api/v1/tiktok/ads/refresh-video`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(getPASToken() ? { Authorization: `Bearer ${getPASToken()}` } : {}),
      },
      body: JSON.stringify({ library_url: libraryUrl }),
    });
    await checkFor401(res);
    if (!res.ok) return null;
    const json = await res.json();
    return json.data?.video_url || null;
  } catch {
    return null;
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// Notifications — Real-time scraping alerts
// ─────────────────────────────────────────────────────────────────────────────

// keyword_ad_notifications store uses type 1=keyword, 2=advertiser, 3=domain; the bell's
// TYPE_MAP (NotificationPopup) + Header toast use 0/1/2 — shift down by one so the right
// icon/label render without touching those components.
const NOTIFY_TYPE_TO_UI = { 1: 0, 2: 1, 3: 2 };

// Google Transparency ads are scraped/stored under the internal network key
// "google_transparency" (see pas_node_api keywordAdNotificationController.js) — that key
// exists only for the backend's own ES lookups and has no meaning to the frontend's
// platform machinery (activePlatforms, plan-access allowedPlatforms, SDUI platform_applicability
// all only know the real platform id "google"). Left un-normalized, clicking one of these
// notifications sets activePlatforms to a value no plan's allowedPlatforms list ever contains,
// so the search gets treated as fully unpermitted and the pricing modal opens even on a plan
// that already has full Google access. Normalize it once here, at the API boundary.
const normalizeNotificationNetwork = (network) =>
  String(network || '').toLowerCase() === 'google_transparency' ? 'google' : network;

/**
 * Fetch keyword→ad-count notifications for the current user.
 * GET /api/v1/common/keyword-ad-notifications — each call also runs a per-user scan
 * server-side, then returns the caller's pending (notified:false) docs. The response
 * carries meta.pollIntervalMs (env-controlled) so the bell can self-pace its polling.
 */
export const fetchNotifications = async () => {
  const token = getPASToken() || '';
  return dedupeInFlight(`keyword-ad-notifications:${token}`, async () => {
    try {
    const res = await fetch(`${PAS_API_BASE}/api/v1/common/keyword-ad-notifications`, {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });
    await checkFor401(res);
    if (!res.ok) return { data: [], meta: { unreadCount: 0 } };
    const json = await res.json();
    // Map Mongo docs → the shape the bell UI already consumes (id / keyword / type /
    // created_at). adsCount + network are passed through for richer wording if needed.
    const data = (json.data || []).map((n) => ({
      id: n._id,
      keyword: n.value,
      type: NOTIFY_TYPE_TO_UI[n.type] ?? 0,
      network: normalizeNotificationNetwork(n.network),
      adsCount: n.adsCount,
      created_at: n.createdAt || n.updatedAt,
    }));
    return { data, meta: json.meta || { unreadCount: data.length } };
    } catch {
      return { data: [], meta: { unreadCount: 0 } };
    }
  });
};

/**
 * Mark keyword ad-notifications as read.
 * POST /api/v1/common/keyword-ad-notifications/read — accepts the whole id array in one
 * call; the server deletes those notification docs for this user.
 * @param {string[]} ids — notification _ids to mark
 */
export const markNotificationsRead = async (ids = []) => {
  try {
    if (!Array.isArray(ids) || ids.length === 0) return true;
    const res = await fetch(`${PAS_API_BASE}/api/v1/common/keyword-ad-notifications/read`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${getPASToken()}`,
      },
      body: JSON.stringify({ ids }),
    });
    await checkFor401(res);
    return res.ok;
  } catch {
    return false;
  }
};

// ─── AI Recreate + MySpace + Credits (pas_node_api/src/services/imageGen) ─────

/**
 * Starts an AI Recreate job for an existing ad.
 * @param {Object} params
 * @param {string} params.network - e.g. 'facebook', 'instagram', 'chatgptads'
 * @param {string|number} params.adId
 * @param {string} params.aspectRatio - e.g. '1:1', '4:5', '9:16'
 * @param {string} [params.prompt]
 * @param {boolean} [params.watermark]
 * @param {string} [params.productImageUrl] - from uploadImageGenProductImage()
 * @param {string[]} [params.extraImageUrls] - up to 3 additional reference images
 * @param {string} [params.brandWebsite]
 * @returns {Promise<Object>} the response envelope; `data.job_id` on success,
 *   `data.balance`/`cost` on a 402 (no_credits).
 */
export const recreateImage = async ({ network, adId, aspectRatio, prompt, watermark, productImageUrl, productImage, extraImageUrls, brandWebsite, sourceAdvertiser, sourceRunningDays, sourceImageUrl }) => {
  const res = await fetch(`${PAS_API_BASE}/api/v1/imageGen/recreate`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${getPASToken()}`,
    },
    body: JSON.stringify({
      network,
      ad_id: adId,
      aspect_ratio: aspectRatio,
      ...(prompt ? { prompt } : {}),
      ...(watermark !== undefined ? { watermark } : {}),
      ...(productImageUrl ? { product_image_url: productImageUrl } : {}),
      ...(productImage ? { product_image: productImage } : {}),
      ...(extraImageUrls?.length ? { extra_image_urls: extraImageUrls } : {}),
      ...(brandWebsite ? { brand_website: brandWebsite } : {}),
      ...(sourceAdvertiser ? { source_advertiser: sourceAdvertiser } : {}),
      ...(Number.isFinite(Number(sourceRunningDays)) ? { source_running_days: Number(sourceRunningDays) } : {}),
      ...(sourceImageUrl ? { source_image_url: sourceImageUrl } : {}),
    }),
  });
  await checkFor401(res);
  const json = await res.json().catch(() => ({}));
  // Not using `res.ok` as the sole success check — 402 (no_credits) and 422
  // (rejected) are meaningful responses the caller needs the body of, not a
  // generic thrown error.
  return { ...json, httpStatus: res.status };
};

/**
 * Uploads a product image (or an extra reference image) for the Recreate modal.
 * Multipart, not JSON — no Content-Type header so the browser sets the boundary.
 * @param {File} file
 * @returns {Promise<Object>} response envelope; `data.url` on success.
 */
export const uploadImageGenProductImage = async (file) => {
  const formData = new FormData();
  formData.append('image', file);
  const res = await fetch(`${PAS_API_BASE}/api/v1/imageGen/upload`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${getPASToken()}` },
    body: formData,
  });
  await checkFor401(res);
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json?.message || `uploadImageGenProductImage failed: ${res.status}`);
  return json;
};

/**
 * "Enhance" — rewrites a draft Recreate prompt via a real backend call (not a
 * local trick). Throws with the backend's message on a 503 (not configured on
 * this server) or 429 (cooldown) so the caller can show that exact reason.
 */
export const enhanceImageGenPrompt = async (prompt) => {
  const res = await fetch(`${PAS_API_BASE}/api/v1/imageGen/recreate/enhance`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${getPASToken()}`,
    },
    body: JSON.stringify({ prompt }),
  });
  await checkFor401(res);
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json?.message || `enhanceImageGenPrompt failed: ${res.status}`);
  return json;
};

/** Polls one Recreate job's status/result (screens 3c/3d/3e). */
export const getImageGenJob = async (jobId) => {
  const res = await fetch(`${PAS_API_BASE}/api/v1/imageGen/jobs/${encodeURIComponent(jobId)}`, {
    headers: { Authorization: `Bearer ${getPASToken()}` },
  });
  await checkFor401(res);
  if (!res.ok) throw new Error(`getImageGenJob failed: ${res.status}`);
  return res.json();
};

/** Removes a generated image from MySpace. Does not refund credits (see MANIFEST.md). */
export const deleteImageGenJob = async (jobId) => {
  const res = await fetch(`${PAS_API_BASE}/api/v1/imageGen/jobs/${encodeURIComponent(jobId)}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${getPASToken()}` },
  });
  await checkFor401(res);
  if (!res.ok) throw new Error(`deleteImageGenJob failed: ${res.status}`);
  return res.json();
};

/**
 * Queues NAS deletion for a Recreate reference image (product/extra) the user
 * uploaded but then removed before ever submitting a generation with it. Fire
 * and forget from the caller's side — the actual NAS delete happens later on
 * the backend's own schedule (imageGenNasCleanupSweep.js).
 * @param {string} url - the URL POST /upload returned
 */
export const deleteImageGenUpload = async (url) => {
  const res = await fetch(`${PAS_API_BASE}/api/v1/imageGen/upload`, {
    method: 'DELETE',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${getPASToken()}`,
    },
    body: JSON.stringify({ url }),
  });
  await checkFor401(res);
  if (!res.ok) throw new Error(`deleteImageGenUpload failed: ${res.status}`);
  return res.json();
};

/**
 * MySpace gallery list (screens 5/7).
 * @param {Object} [params]
 * @param {string} [params.status] - comma-separated, e.g. 'succeeded'
 * @param {string} [params.from] - ISO date, inclusive
 * @param {string} [params.to] - ISO date, inclusive
 * @param {number} [params.limit]
 * @param {string} [params.cursor]
 */
export const listMySpace = async ({ status, from, to, q, sort, limit, cursor } = {}) => {
  const qs = new URLSearchParams();
  if (status) qs.set('status', status);
  if (from) qs.set('from', from);
  if (to) qs.set('to', to);
  if (q) qs.set('q', q);
  if (sort) qs.set('sort', sort);
  if (limit) qs.set('limit', String(limit));
  if (cursor) qs.set('cursor', cursor);
  const query = qs.toString() ? `?${qs.toString()}` : '';

  const res = await fetch(`${PAS_API_BASE}/api/v1/imageGen/jobs${query}`, {
    headers: { Authorization: `Bearer ${getPASToken()}` },
  });
  await checkFor401(res);
  if (!res.ok) throw new Error(`listMySpace failed: ${res.status}`);
  return res.json();
};

/** Credits balance + recent ledger (header dropdown — screen 2 — and Profile › Credits — screen 8). */
export const getImageGenCredits = async (limit) => {
  const query = limit ? `?limit=${encodeURIComponent(limit)}` : '';
  const res = await fetch(`${PAS_API_BASE}/api/v1/imageGen/credits${query}`, {
    headers: { Authorization: `Bearer ${getPASToken()}` },
  });
  await checkFor401(res);
  if (!res.ok) throw new Error(`getImageGenCredits failed: ${res.status}`);
  return res.json();
};

/** Whether this user gets the AI Recreate feature set at all
 * (config imageGen.enabled + imageGen.allowedUserIds). */
export const getImageGenAccess = async () => {
  const res = await fetch(`${PAS_API_BASE}/api/v1/imageGen/access`, {
    headers: { Authorization: `Bearer ${getPASToken()}` },
  });
  await checkFor401(res);
  if (!res.ok) throw new Error(`getImageGenAccess failed: ${res.status}`);
  return res.json();
};

/** Same shape as getImageGenCredits, but the backend re-reads aMember right now
 * (credits any just-paid top-up). Call when the user returns from checkout. */
export const syncImageGenCredits = async () => {
  const res = await fetch(`${PAS_API_BASE}/api/v1/imageGen/credits/sync`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${getPASToken()}` },
  });
  await checkFor401(res);
  if (!res.ok) throw new Error(`syncImageGenCredits failed: ${res.status}`);
  return res.json();
};

/**
 * Header bell notifications for Recreate jobs that reached succeeded/failed —
 * separate from fetchNotifications() (that one is the existing keyword/
 * advertiser/domain search-alert feed; this is AI Recreate only).
 */
export const getImageGenNotifications = async (options) => {
  const normalized = typeof options === 'number' ? { limit: options } : (options || {});
  const params = new URLSearchParams();
  if (normalized.limit) params.set('limit', String(normalized.limit));
  if (normalized.cursor) params.set('cursor', normalized.cursor);
  if (normalized.filter) params.set('filter', normalized.filter);
  const query = params.size ? `?${params}` : '';
  const res = await fetch(`${PAS_API_BASE}/api/v1/imageGen/notifications${query}`, {
    headers: { Authorization: `Bearer ${getPASToken()}` },
  });
  await checkFor401(res);
  if (!res.ok) throw new Error(`getImageGenNotifications failed: ${res.status}`);
  return res.json();
};

export const markImageGenNotificationsRead = async (ids) => {
  const res = await fetch(`${PAS_API_BASE}/api/v1/imageGen/notifications/read`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${getPASToken()}`,
    },
    body: JSON.stringify({ ids }),
  });
  await checkFor401(res);
  if (!res.ok) throw new Error(`markImageGenNotificationsRead failed: ${res.status}`);
  return res.json();
};

/**
 * Credit history for Profile › Credits (paginated, type-filterable).
 * @param {{type?:string, page?:number, limit?:number}} [params]
 */
export const getImageGenCreditHistory = async ({ type = 'all', page = 1, limit = 8 } = {}) => {
  const params = new URLSearchParams({ type, page: String(page), limit: String(limit) });
  const res = await fetch(`${PAS_API_BASE}/api/v1/imageGen/credits/history?${params}`, {
    headers: { Authorization: `Bearer ${getPASToken()}` },
  });
  await checkFor401(res);
  if (!res.ok) throw new Error(`getImageGenCreditHistory failed: ${res.status}`);
  return res.json();
};

/** Triggers a browser download of the credit-history CSV (auth via query token
 * fetch+blob, same posture other download links in this app use for an
 * Authorization-header-gated file — a plain <a href> can't send that header). */
export const downloadImageGenCreditHistoryCsv = async (type = 'all') => {
  const params = new URLSearchParams({ type });
  const res = await fetch(`${PAS_API_BASE}/api/v1/imageGen/credits/history.csv?${params}`, {
    headers: { Authorization: `Bearer ${getPASToken()}` },
  });
  await checkFor401(res);
  if (!res.ok) throw new Error(`downloadImageGenCreditHistoryCsv failed: ${res.status}`);
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `credit-history-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
};

/** Downloads one generated image converted to png | jpeg | webp | svg (server-side, sharp). */
export const downloadImageGenImage = async (jobId, format = 'png', baseName = null) => {
  const params = new URLSearchParams({ format });
  const res = await fetch(`${PAS_API_BASE}/api/v1/imageGen/jobs/${encodeURIComponent(jobId)}/download?${params}`, {
    headers: { Authorization: `Bearer ${getPASToken()}` },
  });
  await checkFor401(res);
  if (!res.ok) throw new Error(`downloadImageGenImage failed: ${res.status}`);
  const disposition = res.headers.get('Content-Disposition') || '';
  const ext = format === 'jpeg' ? 'jpg' : format;
  // Content-Disposition is only readable when CORS exposes it; fall back to the caller's name.
  const filename = disposition.match(/filename="?([^";]+)"?/)?.[1] || `${baseName || `recreate-${jobId}`}.${ext}`;
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};

// ─── Profile: Account / Billing / Notifications tabs ───────────────────────

export const getMyProfile = async () => {
  const res = await fetch(`${PAS_API_BASE}/api/v1/profile/me`, {
    headers: { Authorization: `Bearer ${getPASToken()}` },
  });
  await checkFor401(res);
  if (!res.ok) throw new Error(`getMyProfile failed: ${res.status}`);
  return res.json();
};

/** @param {{name?:string, company?:string, phone?:string, timezone?:string, language?:string}} fields */
export const updateMyProfile = async (fields) => {
  const res = await fetch(`${PAS_API_BASE}/api/v1/profile/me`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${getPASToken()}`,
    },
    body: JSON.stringify(fields),
  });
  await checkFor401(res);
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json?.message || `updateMyProfile failed: ${res.status}`);
  return json;
};

export const uploadMyAvatar = async (file) => {
  const formData = new FormData();
  formData.append('image', file);
  const res = await fetch(`${PAS_API_BASE}/api/v1/profile/me/avatar`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${getPASToken()}` },
    body: formData,
  });
  await checkFor401(res);
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json?.message || `uploadMyAvatar failed: ${res.status}`);
  return json;
};

export const removeMyAvatar = async () => {
  const res = await fetch(`${PAS_API_BASE}/api/v1/profile/me/avatar`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${getPASToken()}` },
  });
  await checkFor401(res);
  if (!res.ok) throw new Error(`removeMyAvatar failed: ${res.status}`);
  return res.json();
};

export const getMyBilling = async () => {
  const res = await fetch(`${PAS_API_BASE}/api/v1/profile/billing`, {
    headers: { Authorization: `Bearer ${getPASToken()}` },
  });
  await checkFor401(res);
  if (!res.ok) throw new Error(`getMyBilling failed: ${res.status}`);
  return res.json();
};

export const getMyNotificationPreferences = async () => {
  const res = await fetch(`${PAS_API_BASE}/api/v1/profile/notification-preferences`, {
    headers: { Authorization: `Bearer ${getPASToken()}` },
  });
  await checkFor401(res);
  if (!res.ok) throw new Error(`getMyNotificationPreferences failed: ${res.status}`);
  return res.json();
};

/** In-app/push only — this never touches email delivery.
 * @param {Object} patch - { [prefKey]: boolean } */
export const updateMyNotificationPreferences = async (patch) => {
  const res = await fetch(`${PAS_API_BASE}/api/v1/profile/notification-preferences`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${getPASToken()}`,
    },
    body: JSON.stringify(patch),
  });
  await checkFor401(res);
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json?.message || `updateMyNotificationPreferences failed: ${res.status}`);
  return json;
};

export default {
  fetchPlanAccess,
  fetchAds,
  hideAds,
  fetchHiddenAndFavourites,
  getAdvertiserInsightsByDateRange,
  createShareLink,
  fetchSharedAd,
  createDashboardShare,
  fetchDashboardState,
  guestSearchAds,
  advertiserLandingSearchAds,
  saveKeywordSearch,
  fetchFreshTikTokVideoUrl,
  fetchNotifications,
  markNotificationsRead,
  recreateImage,
  uploadImageGenProductImage,
  deleteImageGenUpload,
  getImageGenCreditHistory,
  downloadImageGenCreditHistoryCsv,
  getMyProfile,
  updateMyProfile,
  uploadMyAvatar,
  removeMyAvatar,
  getMyBilling,
  getMyNotificationPreferences,
  updateMyNotificationPreferences,
  enhanceImageGenPrompt,
  getImageGenJob,
  deleteImageGenJob,
  listMySpace,
  getImageGenCredits,
  getImageGenNotifications,
  markImageGenNotificationsRead,
};
