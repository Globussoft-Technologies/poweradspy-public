import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { fetchSDUIConfig } from '../services/sduiService';
import { useSDUIPolling } from './useSDUIPolling';
import { ADMOB_FRONTEND_ENABLED } from '../constants';
import { getNetworkContext, trackProductEvent } from '../utils/googleAnalytics';

const FILTERS_STORAGE_KEY = 'sdui.filterValues';
const PLATFORMS_STORAGE_KEY = 'sdui.activePlatforms';

const FILTER_PLATFORM_LABELS = {
    facebook: 'fb', instagram: 'ig', youtube: 'yt', google: 'google',
    gdn: 'gdn', native: 'native', linkedin: 'linkedin', reddit: 'reddit',
    quora: 'quora', pinterest: 'pinterest', tiktok: 'tiktok', admob: 'admob',
};

const FILTER_GROUP_LABELS = {
    category: 'categories', categories: 'categories', adcategory: 'categories',
    subcategory: 'categories', engagement: 'engagements', engagements: 'engagements',
};

const AI_FILTER_ANALYTICS_LABELS = {
    ai_ad_type: 'AI_Filter_ad_Type',
    ai_intent: 'AI_Filter_Intent',
    ai_hook: 'AI_Filter_Hook',
    ai_offer_type: 'AI_Filter_Offer_type',
    ai_offering_type: 'AI_Filter_Offering_type',
    ai_colors: 'AI_Filter_Colors',
    ai_category_id: 'AI_Filter_Category',
    ai_subcategory_id: 'AI_Filter_Category',
};

const hasAnalyticsFilterValue = (value) => {
    if (value == null || value === false || value === '' || value === 'NA') return false;
    if (Array.isArray(value)) return value.some(hasAnalyticsFilterValue);
    if (typeof value === 'object') return Object.values(value).some(hasAnalyticsFilterValue);
    return true;
};

const normalizeFilterLabel = (value) => String(value || 'unknown_filter')
    .trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');

export const resolveAnalyticsFilterLabel = (config, filterId) => {
    const documents = [
        ...(config?.searchbar || []),
        ...(config?.navbar || []),
        ...(config?.sidebar || []),
    ];
    let matchedFilter = null;
    let matchedDocument = null;
    for (const document of documents) {
        const direct = (document?.filters || []).find((filter) => filter?._id === filterId);
        if (direct) {
            matchedFilter = direct;
            matchedDocument = document;
            break;
        }
    }
    const group = matchedFilter?.group_id || matchedDocument?._id || filterId;
    const normalizedGroup = normalizeFilterLabel(group);
    return FILTER_GROUP_LABELS[normalizedGroup]
        || normalizeFilterLabel(matchedFilter?.label || matchedDocument?.title || normalizedGroup)
            .replace(/_filter$|_range$|_btn_sort$/g, '');
};

const findAnalyticsOption = (options, targetValue) => {
    for (const option of options || []) {
        const optionValue = option?.value ?? option?._id ?? option?.label;
        if (String(optionValue) === String(targetValue)) return option;
        const nestedMatch = findAnalyticsOption(
            option?.children || option?.sub_options || option?.options,
            targetValue,
        );
        if (nestedMatch) return nestedMatch;
    }
    return null;
};

export const resolveAnalyticsFilterValueLabel = (config, filterId, value) => {
    const documents = [
        ...(config?.searchbar || []),
        ...(config?.navbar || []),
        ...(config?.sidebar || []),
    ];
    for (const document of documents) {
        for (const filter of document?.filters || []) {
            const ownsValue = filter?._id === filterId
                || filter?.parent_filter_id === filterId
                || filter?.child_filter_id === filterId;
            if (!ownsValue) continue;
            const option = findAnalyticsOption(filter?.options, value);
            if (option) {
                return option?.label || option?.name || option?.title || value;
            }
        }
    }
    return value;
};

export const resolveFilterAnalyticsNetworkContext = (config, platforms = []) => {
    const normalizedActive = [...new Set(withoutDisabledPlatforms(platforms)
        .map(normalizeStoredValue).filter(Boolean))];
    const platformsDocument = config?.navbar?.find(document => document?._id === 'platforms');
    const configuredPlatforms = [...new Set((platformsDocument?.filters || [])
        .flatMap(filter => filter?.options || [])
        .map(option => normalizeStoredValue(option?.value))
        .filter(value => value && value !== 'all'))];
    const allSelected = configuredPlatforms.length > 0
        && normalizedActive.length === configuredPlatforms.length
        && configuredPlatforms.every(platform => normalizedActive.includes(platform));
    return allSelected
        ? { network: 'all', network_scope: 'all' }
        : getNetworkContext(normalizedActive);
};

const withoutDisabledPlatforms = (platforms) => {
    const values = Array.isArray(platforms) ? platforms : [];
    if (ADMOB_FRONTEND_ENABLED) return values;
    return values.filter(platform => String(platform).toLowerCase() !== 'admob');
};

const withoutDisabledPlatformConfig = (cfg) => {
    if (ADMOB_FRONTEND_ENABLED || !cfg?.navbar) return cfg;
    return {
        ...cfg,
        navbar: cfg.navbar.map(doc => {
            if (doc?._id !== 'platforms') return doc;
            return {
                ...doc,
                filters: (doc.filters || []).map(filter => {
                    const matrix = { ...(filter.platform_filter_matrix || {}) };
                    delete matrix.admob;
                    return {
                        ...filter,
                        options: (filter.options || []).filter(
                            option => String(option?.value).toLowerCase() !== 'admob'
                        ),
                        ...(filter.platform_filter_matrix ? { platform_filter_matrix: matrix } : {}),
                    };
                }),
            };
        }),
    };
};

// Nested filters keep parent and child selections in separate state keys. Older
// picker state could leak a parent ID into the child array, so clean that value
// once the live SDUI schema is available before it reaches the query builder.
const sanitizeNestedChildState = (values, cfg) => {
    if (!values || !cfg) return values;
    const allFilters = [
        ...(cfg.searchbar?.flatMap(document => document.filters || []) || []),
        ...(cfg.navbar?.flatMap(document => document.filters || []) || []),
        ...(cfg.sidebar?.flatMap(document => document.filters || []) || []),
    ];
    let next = values;

    for (const filter of allFilters) {
        if (filter.type !== 'nested_select' && filter.type !== 'nested_multiselect') continue;
        const childKey = filter.child_filter_id;
        const current = values[childKey];
        if (!childKey || !Array.isArray(current)) continue;

        const parentValues = new Set(
            (filter.options || []).map(option =>
                String(option?.value ?? option?.label ?? '')
            )
        );
        const cleaned = [...new Set(
            current.filter(value => !parentValues.has(String(value)))
        )];
        const unchanged = cleaned.length === current.length &&
            cleaned.every((value, index) => value === current[index]);
        if (unchanged) continue;

        if (next === values) next = { ...values };
        if (cleaned.length > 0) next[childKey] = cleaned;
        else delete next[childKey];
    }

    return next;
};

const loadTabState = (key, fallback) => {
    try {
        const raw = sessionStorage.getItem(key);
        if (raw == null) return fallback;
        const parsed = JSON.parse(raw);
        // Strip internal-only keys that should never persist across sessions
        if (key === FILTERS_STORAGE_KEY && parsed && typeof parsed === 'object') {
            delete parsed._autoSortField;
        }
        return parsed;
    } catch {
        return fallback;
    }
};

const normalizeStoredValue = (value) => String(value ?? '').trim().toLowerCase();

const DATE_FILTER_STATE_KEYS = new Set([
    'seen_btn_sort',
    'first_seen_btn_sort',
    'post_date_btn_sort',
    'domain_date_btn_sort',
]);

const findConfigFilterForStateKey = (allFilters, stateKey) => {
    const exact = allFilters.find(filter =>
        filter._id === stateKey ||
        (filter.query_param && filter.query_param === stateKey)
    );
    if (exact) return exact;

    // Toolbar controls use stable runtime keys while SDUI retains its original
    // document/filter names. Resolve those aliases for query construction and
    // platform-support checks.
    if (stateKey === 'sorting') {
        return allFilters.find(filter =>
            filter._id === 'sort_by' ||
            filter.query_param === 'sortBy' ||
            filter.group_id === 'sorting'
        );
    }
    if (stateKey === 'ad_type') {
        return allFilters.find(filter =>
            filter._id === 'ad_types' ||
            filter._id === 'ad_type_filter' ||
            filter.query_param === 'ad_type' ||
            filter.query_param === 'adTypes' ||
            filter.group_id === 'ad_type'
        );
    }
    if (DATE_FILTER_STATE_KEYS.has(stateKey)) {
        return allFilters.find(filter =>
            filter._id === 'date_range_custom' ||
            filter.type === 'date_range_custom'
        );
    }
    return null;
};

// A wildcard option inherits the parent filter's scope. Keeping this
// normalization in one place prevents option-level "all" from becoming a
// second, global platform selection during request construction.
const normalizePlatformApplicability = (value) => {
    if (value == null) return null;
    const values = Array.isArray(value) ? value : [value];
    const normalized = values
        .map(normalizeStoredValue)
        .filter(Boolean);
    if (normalized.length === 0 || normalized.includes('all')) return null;
    return new Set(normalized);
};

const hasMeaningfulFilterValue = (value) => {
    if (Array.isArray(value)) return value.some(hasMeaningfulFilterValue);
    if (value && typeof value === 'object') {
        return Object.values(value).some(hasMeaningfulFilterValue);
    }
    return value !== null && value !== undefined && value !== '' &&
        value !== false && String(value).trim().toUpperCase() !== 'NA';
};

const resolveFilterPlatformScope = (filter, value) => {
    const parentPlatforms = normalizePlatformApplicability(filter?.platform_applicability);
    const selectedValues = Array.isArray(value) ? value : [value];
    const selectedOptions = selectedValues
        .map(selectedValue => filter?.options?.find(option =>
            normalizeStoredValue(option?.value ?? option?._id) === normalizeStoredValue(selectedValue)
        ))
        .filter(Boolean);

    // Unknown or legacy selections still inherit the parent filter scope.
    if (selectedOptions.length === 0) return parentPlatforms;

    // An option with no restriction, including option-level "all", means the
    // parent scope applies. This is intentionally not a global wildcard.
    if (selectedOptions.some(option => !normalizePlatformApplicability(option.platform_applicability))) {
        return parentPlatforms;
    }

    const optionPlatforms = new Set(
        selectedOptions.flatMap(option => [...normalizePlatformApplicability(option.platform_applicability)])
    );
    if (!parentPlatforms) return optionPlatforms;

    // A child option may narrow its parent, but can never widen it.
    return new Set([...optionPlatforms].filter(platform => parentPlatforms.has(platform)));
};

/**
 * useSDUI — The central SDUI state hook.
 * Replaces the old useFilters with a fully dynamic, config-driven approach.
 *
 * Instead of one state variable per filter (selCategories, selCTAs, ...),
 * it keeps a single `filterValues` object keyed by filter ID.
 */
export function useSDUI() {
    // ── Config state ────────────────────────────────────────────────────────
    const [config, setConfig] = useState(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(null);

    // ── Filter values — dynamic, keyed by filter._id ────────────────────────
    const [filterValues, setFilterValues] = useState(() => loadTabState(FILTERS_STORAGE_KEY, {}));
    const filterValuesRef = useRef(filterValues);
    filterValuesRef.current = filterValues;

    // ── Platform state ──────────────────────────────────────────────────────
    const [activePlatforms, setActivePlatformsState] = useState(() =>
        withoutDisabledPlatforms(loadTabState(PLATFORMS_STORAGE_KEY, []))
    );
    // Refs to avoid circular deps — always up to date
    const activePlatformsRef = useRef(activePlatforms);
    activePlatformsRef.current = activePlatforms;
    const setActivePlatforms = useCallback((nextValue) => {
        setActivePlatformsState(previous => {
            const resolved = withoutDisabledPlatforms(
                typeof nextValue === 'function' ? nextValue(previous) : nextValue
            );
            // Keep the ref in lockstep synchronously. Programmatic flows that
            // switch platforms and then read platform context in the SAME tick
            // — e.g. the Projects "Recent Activity" drill-down, which selects the
            // competitor's platforms and immediately applies a seen-date filter
            // whose filter_applied GA event resolves its network context from
            // this ref — would otherwise attribute the event to the previous
            // page's platforms. Mirrors setFilter's synchronous
            // filterValuesRef update below.
            activePlatformsRef.current = resolved;
            return resolved;
        });
    }, []);
    const [platformFilterMatrix, setPlatformFilterMatrix] = useState({});

    // The UI owns the authoritative meaning of the visible "All" tab. A
    // platform-array comparison is not reliable because plan restrictions can
    // make "All" contain only the networks available to the current user.
    const analyticsAllPlatformsSelectedRef = useRef(false);
    const setAnalyticsAllPlatformsSelected = useCallback((selected) => {
        analyticsAllPlatformsSelectedRef.current = selected === true;
    }, []);

    const platformFilterMatrixRef = useRef(platformFilterMatrix);
    platformFilterMatrixRef.current = platformFilterMatrix;

    // Platform-filtered SDUI responses are intentionally smaller than the
    // full schema. Keep the last published Transparency document available so
    // a reduced response cannot make its toggle disappear while Google is
    // still selected.
    const googleTransparencyDocRef = useRef(null);
    // Keep the authoritative full schema available while platform-specific
    // refreshes replace the visible config with reduced documents.
    const fullConfigRef = useRef(null);
    const configRef = useRef(config);
    configRef.current = config;
    // Range sliders fire onChange continuously while dragging (once per pixel
    // step, not just on release), so calling trackAppliedFilter straight from
    // setFilter turned one slider drag into a burst of filter_applied GA4
    // hits — network tab shows a single batched request, but GA4 still counts
    // every event inside it. Debounce per filterId so only the value the user
    // settles on (after they stop moving the thumb) gets tracked.
    const filterTrackTimersRef = useRef({});
    useEffect(() => () => {
        Object.values(filterTrackTimersRef.current).forEach(clearTimeout);
    }, []);

    // The initial (unscoped) fetch and the platform-scoped reload fetch are
    // separate in-flight requests with no shared cancellation. If the slower
    // one resolves last, it silently overwrites the other's result — e.g. the
    // unscoped response (missing AdMob's live-hydrated Source App/Sub Network
    // options) landing after the scoped one, wiping out correct data with
    // stale data for no visible reason. Every fetch site bumps this counter
    // before firing and captures its own id; the response is only applied if
    // no newer fetch has started since — a request-ordering guard, not a
    // content comparison, so it never blocks a legitimate (even smaller)
    // correction the way a "biggest wins" heuristic would.
    const configFetchSeqRef = useRef(0);

    // ── Apply a config (initial or from polling) — NO deps on activePlatforms ─
    const applyConfig = useCallback((cfg, options = {}) => {
        let frontendConfig = withoutDisabledPlatformConfig(cfg);

        if (options.platformFiltered !== true) {
            fullConfigRef.current = frontendConfig;
        }
        const sidebar = frontendConfig?.sidebar || [];
        const transparencyIndex = sidebar.findIndex(
            document => document?._id === 'google_transparency'
        );
        const transparencyDocument = transparencyIndex >= 0
            ? sidebar[transparencyIndex]
            : null;
        const transparencyFilterIds = new Set(
            (transparencyDocument?.filters || []).map(filter => filter?._id)
        );
        const hasCompleteTransparencyDocument =
            transparencyFilterIds.has('google_transparency_ads') &&
            transparencyFilterIds.has('google_transparency_subnetwork');
        const shouldPreserveTransparency =
            options.preserveGoogleTransparency === true &&
            activePlatformsRef.current.some(
                platform => normalizeStoredValue(platform) === 'google'
            ) &&
            googleTransparencyDocRef.current;

        if (hasCompleteTransparencyDocument) {
            googleTransparencyDocRef.current = {
                document: transparencyDocument,
                index: transparencyIndex,
            };
        } else if (shouldPreserveTransparency) {
            const nextSidebar = [...sidebar];
            if (transparencyIndex >= 0) {
                // A platform-filtered response may retain the document shell
                // while stripping its applicable children. Replace that empty
                // shell instead of treating it as authoritative.
                nextSidebar[transparencyIndex] =
                    googleTransparencyDocRef.current.document;
            } else {
                const insertionIndex = Math.min(
                    googleTransparencyDocRef.current.index,
                    nextSidebar.length
                );
                nextSidebar.splice(
                    insertionIndex,
                    0,
                    googleTransparencyDocRef.current.document
                );
            }
            frontendConfig = { ...frontendConfig, sidebar: nextSidebar };
        } else if (options.preserveGoogleTransparency !== true) {
            // Initial loads and polling carry the authoritative full schema.
            // If it is removed there, do not retain an obsolete document.
            googleTransparencyDocRef.current = null;
        }

        // Platform-filtered responses omit the full-schema version. Preserve the
        // authoritative version learned by polling so an unchanged schema does
        // not look new again on the next 30-second check.
        setConfig(previousConfig => (
            options.preserveConfigVersion === true &&
            !frontendConfig?.config_version &&
            previousConfig?.config_version
                ? { ...frontendConfig, config_version: previousConfig.config_version }
                : frontendConfig
        ));
        setError(null);

        // Extract platform filter matrix from the platforms navbar document
        const platformsDoc = frontendConfig?.navbar?.find(d => d._id === 'platforms');
        if (platformsDoc) {
            const matrixFilter = platformsDoc.filters?.find(f => f.platform_filter_matrix);
            if (matrixFilter) {
                setPlatformFilterMatrix(matrixFilter.platform_filter_matrix);
            }

            // Set default active platforms ONLY if none are selected yet (use ref to avoid dep)
            if (activePlatformsRef.current.length === 0) {
                const defaults = [];
                platformsDoc.filters?.forEach(f => {
                    f.options?.forEach(opt => {
                        if (opt.selected_by_default) {
                            defaults.push(opt.value);
                        }
                    });
                });
                if (defaults.length > 0) {
                    setActivePlatforms(defaults);
                } else {
                    const all = [];
                    platformsDoc.filters?.forEach(f => {
                        f.options?.forEach(opt => all.push(opt.value));
                    });
                    setActivePlatforms(all);
                }
            }
        }

        // Fallback: if config has no platforms doc, default to all platforms
        if (!platformsDoc && activePlatformsRef.current.length === 0) {
            const fallbackPlatforms = [
                'facebook', 'instagram', 'youtube', 'linkedin', 'google',
                'native', 'reddit', 'pinterest', 'tiktok',
            ];
            if (ADMOB_FRONTEND_ENABLED) fallbackPlatforms.push('admob');
            setActivePlatforms(withoutDisabledPlatforms(fallbackPlatforms));
        }
    }, []); // No deps — uses ref for activePlatforms

    // ── Initial fetch ───────────────────────────────────────────────────────
    useEffect(() => {
        let cancelled = false;
        const mySeq = ++configFetchSeqRef.current;
        const load = async () => {
            try {
                setLoading(true);
                // Bootstrap should always prefer the live SDUI response.
                // Cached config is still used as a failure fallback inside
                // fetchSDUIConfig, but it should not win over a healthy API.
                const cfg = await fetchSDUIConfig({ skipCache: true });
                if (cancelled || configFetchSeqRef.current !== mySeq) return;
                // Config controls what is visible, not which persisted filters
                // remain applied. Only explicit user/auth flows may clear them.
                applyConfig(cfg);
            } catch (err) {
                /* v8 ignore next -- the cancelled-during-error race (unmount mid-fetch) is a defensive setState guard */
                if (!cancelled) setError(err.message);
            } finally {
                if (!cancelled) setLoading(false);
            }
        };
        load();
        return () => { cancelled = true; };
    }, [applyConfig]);

    // ── Re-fetch config when platforms change ─────────────────────────────
    const lastConfigPlatformKeyRef = useRef(null);
    // Do not depend on the whole config object: the synchronous full-schema
    // restore below replaces that object while the scoped request is pending.
    // Readiness and version still trigger bootstrap/polling refreshes without
    // canceling the active platform request.
    const configReady = Boolean(config);
    const configVersion = config?.config_version;
    useEffect(() => {
        // The initial unfiltered fetch owns bootstrap. A ref keyed by the real
        // selection remains correct when StrictMode replays effect setup.
        if (loading || !configRef.current) return;
        const platformKey = JSON.stringify(activePlatforms);
        if (lastConfigPlatformKeyRef.current === platformKey) return;
        lastConfigPlatformKeyRef.current = platformKey;

        // Platform-filtered responses intentionally omit inapplicable controls.
        // Restore the already-loaded full schema synchronously so newly selected
        // platform controls (notably TikTok CTR) render without waiting for the
        // network round trip. The fresh reduced response still replaces it below.
        if (fullConfigRef.current) {
            applyConfig(fullConfigRef.current, {
                preserveGoogleTransparency: true,
                preserveConfigVersion: true,
                platformFiltered: true,
            });
        }

        let cancelled = false;
        const mySeq = ++configFetchSeqRef.current;
        // The synchronous restore above intentionally shows the full (unscoped)
        // schema for a moment — it MUST be corrected by this reload landing.
        // A silent failure here used to leave that unscoped state (e.g. Language,
        // which isn't an AdMob filter) stuck showing indefinitely, since nothing
        // else ever re-requests the platform-scoped config. Retry a few times
        // (short backoff) before giving up, so a transient network hiccup can't
        // permanently leak inapplicable filters into the wrong platform's view.
        const MAX_ATTEMPTS = 3;
        const reload = async (attempt = 1) => {
            try {
                const cfg = await fetchSDUIConfig({
                    skipCache: true,
                    platforms: activePlatforms,
                });
                /* v8 ignore next -- cancelled-during-reload race (unmount mid-refetch) is a defensive guard */
                if (!cancelled && configFetchSeqRef.current === mySeq) {
                    applyConfig(cfg, {
                        preserveGoogleTransparency: true,
                        preserveConfigVersion: true,
                        platformFiltered: true,
                    });
                }
            } catch (err) {
                if (cancelled) return;
                if (attempt < MAX_ATTEMPTS) {
                    setTimeout(() => {
                        if (!cancelled && configFetchSeqRef.current === mySeq) reload(attempt + 1);
                    }, attempt * 500);
                } else {
                    console.warn('Platform config re-fetch failed after retries:', err.message);
                }
            }
        };
        reload();
        return () => { cancelled = true; };
    }, [activePlatforms, applyConfig, configReady, configVersion, loading]);

    // ── Polling for config changes ──────────────────────────────────────────
    const handleConfigChanged = useCallback((freshConfig) => {
        // Polling always fetches the unscoped full schema (deliberately — see
        // useSDUIPolling), which never carries AdMob's live-hydrated Source
        // App / Sub Network / Ad Position options (those only come from a
        // platforms-scoped fetch). Applying it as-is would silently wipe that
        // live data out from under an active AdMob selection whenever a
        // config version changes to land, with no user action to blame.
        // Bump the sequence so any in-flight scoped reload response still
        // wins if it resolves after this, then reset the platform-key ref so
        // the "Re-fetch config when platforms change" effect fires again on
        // its next run and restores the scoped data immediately.
        ++configFetchSeqRef.current;
        applyConfig(freshConfig);
        lastConfigPlatformKeyRef.current = null;
    }, [applyConfig]);

    useSDUIPolling(config?.config_version || 0, handleConfigChanged);

    // ── Persist filterValues + activePlatforms per browser tab ─────────────
    useEffect(() => {
        try {
            const { _autoSortField, ...toStore } = filterValues;
            sessionStorage.setItem(FILTERS_STORAGE_KEY, JSON.stringify(toStore));
        } catch {}
    }, [filterValues]);

    useEffect(() => {
        try { sessionStorage.setItem(PLATFORMS_STORAGE_KEY, JSON.stringify(activePlatforms)); } catch {}
    }, [activePlatforms]);

    useEffect(() => {
        if (!config) return;
        setFilterValues(prev => {
            const next = sanitizeNestedChildState(prev, config);
            if (next === prev) return prev;
            filterValuesRef.current = next;
            return next;
        });
    }, [config]);

    // Google Transparency controls exist whenever Google is selected.
    // Leaving Google deletes the toggle + dependent value. Turning the toggle
    // off deletes its subnetwork too, so re-enabling always starts fresh at
    // the UI's default "All" option.
    useEffect(() => {
        const hasGoogle = activePlatforms.some(
            platform => normalizeStoredValue(platform) === 'google'
        );
        setFilterValues(prev => {
            const shouldDeleteToggle =
                !hasGoogle &&
                prev.google_transparency_ads !== undefined;
            const shouldDeleteSubnetwork =
                prev.google_transparency_subnetwork !== undefined &&
                (!hasGoogle || prev.google_transparency_ads !== true);
            if (!shouldDeleteToggle && !shouldDeleteSubnetwork) {
                return prev;
            }
            const next = { ...prev };
            if (shouldDeleteToggle) delete next.google_transparency_ads;
            if (shouldDeleteSubnetwork) {
                delete next.google_transparency_subnetwork;
            }
            return next;
        });
    }, [
        activePlatforms,
        filterValues.google_transparency_ads,
        filterValues.google_transparency_subnetwork,
    ]);

    // ── Filter setters — stable references ──────────────────────────────────
    const trackAppliedFilter = useCallback((filterId, value, entryPoint = 'sidebar', includeValues = false) => {
        if (filterId !== '_autoSortField' && hasAnalyticsFilterValue(value)) {
            const platforms = activePlatformsRef.current || [];
            const networkContext = analyticsAllPlatformsSelectedRef.current
                ? { network: 'all', network_scope: 'all' }
                : resolveFilterAnalyticsNetworkContext(configRef.current, platforms);
            const platformLabel = networkContext.network === 'all'
                ? 'all'
                : platforms.length === 1
                ? (FILTER_PLATFORM_LABELS[String(platforms[0]).toLowerCase()] || normalizeFilterLabel(platforms[0]))
                : networkContext.network.replace(/,/g, '_');
            const filterLabel = resolveAnalyticsFilterLabel(configRef.current, filterId);
            const normalizedValues = (Array.isArray(value) ? value : [value])
                .map(filterValue => resolveAnalyticsFilterValueLabel(
                    configRef.current,
                    filterId,
                    filterValue,
                ))
                .map(normalizeFilterLabel).filter(Boolean);

            // Debounced per filterId — a slider drag calls this many times in a
            // row (see filterTrackTimersRef above); only the last value within
            // the window actually gets sent, so one user interaction = one hit.
            // Value-bearing filters such as Ad Type must debounce each selected
            // value independently. A shared filterId key caused rapid
            // multi-select clicks to cancel all but the final GA4 event.
            const timerKey = includeValues && normalizedValues.length
                ? `${filterId}:${normalizedValues.join('|')}`
                : filterId;
            clearTimeout(filterTrackTimersRef.current[timerKey]);
            filterTrackTimersRef.current[timerKey] = setTimeout(() => {
                delete filterTrackTimersRef.current[timerKey];
                // Google Transparency Ads → "Platform" dropdown
                // (google_transparency_subnetwork) uses a FIXED filter_name:
                //   <network tab>_<filter label>_transparency_subnetwork
                //   e.g. all_platform_transparency_subnetwork (All tab)
                //        google_platform_transparency_subnetwork (Google tab)
                // The picked option is NOT appended to the name (so GA does not
                // get one row per option like all_platform_shopping); it is sent
                // only in `filter_values` (play, search, shopping, youtube...)
                // because setFilter passes includeValues = true for this filter.
                // All other filters keep the existing name format below.
                const isTransparencySubnetwork = filterId === 'google_transparency_subnetwork';
                trackProductEvent('filter_applied', {
                    filter_name: isTransparencySubnetwork
                        ? `${platformLabel}_${filterLabel}_transparency_subnetwork`
                        : `${platformLabel}_${filterLabel}${includeValues && normalizedValues.length
                        ? `_${normalizedValues.join('_')}`
                        : ''}`,
                    ...(includeValues ? { filter_values: normalizedValues.join(',') } : {}),
                    entry_point: entryPoint,
                    feature_name: 'ad_filters',
                    ...networkContext,
                    request_context: 'search',
                });
            }, 600);
        }
    }, []);

    // forceTrack: bypass the "did the value actually change" guard for
    // callers where the VALUE can coincidentally match what's already active
    // even though the user just took a distinct, explicit action. e.g. the
    // Projects "Last Month" stat computes the same [start, end] unix range
    // no matter which advertiser row you click (it's date-based, not
    // advertiser-based) and that range is also sessionStorage-persisted per
    // tab, so a second click — on a different advertiser, same day — was
    // silently untracked because `changed` was false against the leftover
    // value from the first click.
    // skipTrack: the caller sends its own, more descriptive filter_applied
    // event (e.g. sorting with the chosen sort label + direction).
    const setFilter = useCallback((filterId, value, entryPoint, forceTrack = false, skipTrack = false) => {
        const previousValue = filterValuesRef.current?.[filterId];
        const changed = JSON.stringify(previousValue) !== JSON.stringify(value);
        // Google Transparency Ads → "Platform" dropdown (google_transparency_subnetwork).
        // Earlier this filter was tracked WITHOUT values, so GA4 received only
        // filter_name (e.g. all_platform) and the option the user picked
        // (PLAY, SEARCH, SHOPPING, YOUTUBE...) was never recorded.
        // includeValues = true makes trackAppliedFilter send the picked option
        // in the `filter_values` param (e.g. filter_values: "shopping").
        // The filter_name itself stays fixed for this filter — see the
        // isTransparencySubnetwork branch in trackAppliedFilter.
        // Every other filter keeps includeValues = false (unchanged behaviour).
        const includeValues = filterId === 'google_transparency_subnetwork';
        if (!skipTrack && (changed || forceTrack)) trackAppliedFilter(filterId, value, entryPoint || 'sidebar', includeValues); // skipTrack → caller tracks itself
        setFilterValues(prev => {
            const next = { ...prev, [filterId]: value };
            if (filterId === '_autoSortField') return next;
            const isRangeValue = Array.isArray(value) && value.length === 2 &&
                typeof value[0] === 'number' && typeof value[1] === 'number';
            if (isRangeValue) {
                // This slider was just changed — it becomes the auto-sort priority
                next._autoSortField = filterId;
            } else if (prev._autoSortField === filterId) {
                // This slider was cleared — remove the auto-sort hint
                delete next._autoSortField;
            }
            filterValuesRef.current = next;
            return next;
        });
    }, [trackAppliedFilter]);

    const setAllFilters = useCallback((next, analytics = null) => {
        const nextFilters = next || {};
        if (analytics?.filterName) {
            trackAppliedFilter(analytics.filterName, true, analytics.entryPoint || 'quick_filters');
        }
        if (Array.isArray(analytics?.changedFilterIds)) {
            const appliedAiLabels = new Set();
            analytics.changedFilterIds.forEach((filterId) => {
                const analyticsLabel = AI_FILTER_ANALYTICS_LABELS[filterId];
                if (!analyticsLabel || appliedAiLabels.has(analyticsLabel)) return;
                const previousValue = filterValuesRef.current?.[filterId];
                const nextValue = nextFilters[filterId];
                const changed = JSON.stringify(previousValue) !== JSON.stringify(nextValue);
                if (!changed || !hasAnalyticsFilterValue(nextValue)) return;

                appliedAiLabels.add(analyticsLabel);
                const platforms = activePlatformsRef.current || [];
                const networkContext = analyticsAllPlatformsSelectedRef.current
                    ? { network: 'all', network_scope: 'all' }
                    : resolveFilterAnalyticsNetworkContext(configRef.current, platforms);
                trackProductEvent('filter_applied', {
                    filter_name: analyticsLabel,
                    entry_point: analytics.entryPoint || 'ai_filter_modal',
                    feature_name: 'ad_filters',
                    ...networkContext,
                    request_context: 'search',
                });
            });
        }
        filterValuesRef.current = nextFilters;
        setFilterValues(nextFilters);
    }, [trackAppliedFilter]);

    // Ad Type used several state keys during the UI migration. Update its
    // canonical key and delete every old alias atomically; otherwise a denied
    // plan can clear `ad_type` while stale `ad_types`/`type` still reaches the
    // search payload and applies the filter behind the upgrade dialog.
    const setAdTypes = useCallback((valueOrUpdater) => {
        const current = filterValuesRef.current?.ad_type
            || filterValuesRef.current?.ad_types
            || filterValuesRef.current?.type
            || filterValuesRef.current?.adType
            || [];
        const value = typeof valueOrUpdater === 'function'
            ? valueOrUpdater(current)
            : valueOrUpdater;
        const changed = JSON.stringify(current) !== JSON.stringify(value);
        if (changed) {
            const currentTypes = new Set((Array.isArray(current) ? current : [current])
                .map(normalizeFilterLabel).filter(Boolean));
            // Record each newly applied type separately. This keeps the GA4
            // custom dimension short and avoids high-cardinality cumulative
            // values such as image_video_stories_display_banner_...
            (Array.isArray(value) ? value : [value]).forEach((adType) => {
                const normalizedAdType = normalizeFilterLabel(adType);
                if (normalizedAdType && !currentTypes.has(normalizedAdType)) {
                    trackAppliedFilter('ad_type', normalizedAdType, 'filter_bar', true);
                }
            });
        }
        setFilterValues(prev => {
            const next = { ...prev, ad_type: value };
            delete next.ad_types;
            delete next.type;
            delete next.adType;
            filterValuesRef.current = next;
            return next;
        });
    }, [trackAppliedFilter]);

    const getFilter = useCallback((filterId) => {
        return filterValues[filterId];
    }, [filterValues]);

    const clearAll = useCallback(() => {
        setFilterValues({});
    }, []);

    // ── Count active filters ────────────────────────────────────────────────
    // A nested SDUI filter stores the selected parent and leaves separately.
    // Group those implementation keys so one category selection counts once.
    const nestedFilterKeyToGroup = useMemo(() => {
        const groups = [{ parent: 'adcategory', child: 'subcategory' }];
        const allFilters = [
            ...(config?.searchbar?.flatMap(d => d.filters || []) || []),
            ...(config?.navbar?.flatMap(d => d.filters || []) || []),
            ...(config?.sidebar?.flatMap(d => d.filters || []) || []),
        ];

        for (const filter of allFilters) {
            if (filter.type !== 'nested_select' && filter.type !== 'nested_multiselect') continue;
            groups.push({
                parent: filter.parent_filter_id || 'adcategory',
                child: filter.child_filter_id || 'subcategory',
            });
        }

        const keyToGroup = new Map();
        for (const { parent, child } of groups) {
            const groupId = `${parent}:${child}`;
            keyToGroup.set(parent, groupId);
            keyToGroup.set(child, groupId);
        }
        return keyToGroup;
    }, [config]);

    const nestedFilterParentKeys = useMemo(() => {
        const parents = new Set(['adcategory']);
        const allFilters = [
            ...(config?.searchbar?.flatMap(d => d.filters || []) || []),
            ...(config?.navbar?.flatMap(d => d.filters || []) || []),
            ...(config?.sidebar?.flatMap(d => d.filters || []) || []),
        ];
        allFilters.forEach((filter) => {
            if (filter.type === 'nested_select' || filter.type === 'nested_multiselect') {
                parents.add(filter.parent_filter_id || 'adcategory');
            }
        });
        return parents;
    }, [config]);

    const totalActiveFilters = useMemo(() => {
        // The clear button should count the same removable units as the chip
        // row. Multi-select values render as separate chips, while a numeric
        // pair (range/date) and a nested category branch render as one unit.
        // `has_ai_meta` is an automatic AI-only invariant and has no chip.
        const EXCLUDED_KEYS = new Set(['_autoSortField', 'has_ai_meta', 'sortDirection']);
        return Object.entries(filterValues).reduce((total, [key, v]) => {
            if (EXCLUDED_KEYS.has(key)) return total;
            const isActive = Array.isArray(v)
                ? v.length > 0
                : typeof v === 'boolean'
                    ? v
                    : v !== null && v !== undefined && v !== '';
            if (!isActive) return total;

            const nestedGroup = nestedFilterKeyToGroup.get(key);
            if (nestedGroup) {
                if (nestedFilterParentKeys.has(key)) {
                    return total + (Array.isArray(v) ? v.length : 1);
                }
                // Child values are already represented by their selected
                // parent cluster when that parent exists. Orphan leaves still
                // render individually and therefore retain their own count.
                const parentKey = [...nestedFilterParentKeys].find((parent) =>
                    nestedFilterKeyToGroup.get(parent) === nestedGroup,
                );
                const parentValue = parentKey ? filterValues[parentKey] : null;
                if (parentValue !== null && parentValue !== undefined &&
                    (!Array.isArray(parentValue) || parentValue.length > 0)) {
                    return total;
                }
                return total + (Array.isArray(v) ? v.length : 1);
            }
            if (Array.isArray(v)) {
                const isNumericPair = v.length === 2 &&
                    v.every((value) => value !== null && value !== undefined && !isNaN(Number(value)));
                return total + (isNumericPair ? 1 : v.length);
            }
            if (typeof v === 'boolean') return total + (v ? 1 : 0);
            if (v === null || v === undefined || v === '') return total;
            return total + 1;
        }, 0);
    }, [filterValues, nestedFilterKeyToGroup, nestedFilterParentKeys]);

    // ── Effective platforms — restricted by active platform-specific filters ──
    // If a filter that is active has platform_applicability restricted to specific
    // networks (e.g. "native"), only those networks should be queried.
    const platformScope = useMemo(() => {
        if (!config) return { platforms: null, hasRestriction: false };

        const allFilters = [
            ...(config.searchbar?.flatMap(d => d.filters) || []),
            ...(config.navbar?.flatMap(d => d.filters) || []),
            ...(config.sidebar?.flatMap(d => d.filters) || []),
        ];

        let restrictedPlatforms = null;
        let hasPlatformScopedFilters = false;

        for (const [filterId, value] of Object.entries(filterValues)) {
            if (!hasMeaningfulFilterValue(value)) continue;

            const filter = findConfigFilterForStateKey(allFilters, filterId);
            if (!filter) continue;

            const scope = resolveFilterPlatformScope(filter, value);
            if (!scope) continue;
            hasPlatformScopedFilters = true;
            restrictedPlatforms = restrictedPlatforms === null
                ? new Set(scope)
                : new Set([...restrictedPlatforms].filter(platform => scope.has(platform)));
        }

        if (!hasPlatformScopedFilters) return { platforms: null, hasRestriction: false };

        return { platforms: restrictedPlatforms, hasRestriction: true };
    }, [config, filterValues]);

    const effectivePlatforms = useMemo(() => {
        if (!config || !platformScope.hasRestriction) return activePlatforms;

        // Intersect with activePlatforms so we never query a platform the user hasn't selected.
        // If intersection is empty (e.g. gender filter active but user is on Reddit tab),
        // return activePlatforms so the API is called with the correct network and returns
        // "No ads found" rather than silently querying the filter's home platform.
        const intersected = activePlatforms.filter(p =>
            platformScope.platforms?.has(normalizeStoredValue(p))
        );
        return intersected.length > 0 ? intersected : activePlatforms;
    }, [config, activePlatforms, platformScope]);

    // Preserve unsupported selections in UI state, but let callers avoid a
    // request that cannot match any selected platform. This prevents platform
    // incompatibility from being mistaken for a plan restriction by the API.
    const hasUnsupportedActiveFiltersFor = useCallback((platforms) => {
        if (!config || !Array.isArray(platforms) || platforms.length === 0) return false;

        const selectedPlatforms = new Set(platforms.map(normalizeStoredValue));
        const allFilters = [
            ...(config.searchbar?.flatMap(d => d.filters) || []),
            ...(config.navbar?.flatMap(d => d.filters) || []),
            ...(config.sidebar?.flatMap(d => d.filters) || []),
        ];

        // The platform matrix controls which UI groups are displayed; it is
        // not an API-support contract and may intentionally omit toolbar groups.
        const supportsSelection = (platformApplicability) => {
            if (!platformApplicability || platformApplicability === 'all') return true;
            const supportedPlatforms = Array.isArray(platformApplicability)
                ? platformApplicability
                : [platformApplicability];
            return supportedPlatforms.some(platform =>
                selectedPlatforms.has(normalizeStoredValue(platform))
            );
        };

        for (const [filterId, value] of Object.entries(filterValues)) {
            const isActive = Array.isArray(value) ? value.length > 0
                : typeof value === 'boolean'
                    ? value
                    : value !== null && value !== undefined && value !== '';
            if (!isActive) continue;

            const filter = findConfigFilterForStateKey(allFilters, filterId);
            if (!filter) continue;

            const selectedValues = Array.isArray(value) ? value : [value];
            for (const selectedValue of selectedValues) {
                const option = filter.options?.find(candidate =>
                    normalizeStoredValue(candidate.value ?? candidate._id) ===
                    normalizeStoredValue(selectedValue)
                );
                const optionApplicability = option?.platform_applicability;
                const applicability = optionApplicability && optionApplicability !== 'all'
                    ? optionApplicability
                    : filter.platform_applicability;
                if (!supportsSelection(applicability)) {
                    return true;
                }
            }
        }

        return false;
    }, [config, filterValues]);

    // ── Build query params from filter values + config ──────────────────────
    const buildQueryParams = useCallback(() => {
        if (!config) return {};
        const params = {};
        const allFilters = [
            ...(config.searchbar?.flatMap(d => d.filters) || []),
            ...(config.navbar?.flatMap(d => d.filters) || []),
            ...(config.sidebar?.flatMap(d => d.filters) || []),
        ];

        for (const [filterId, value] of Object.entries(filterValues)) {
            const filter = allFilters.find(f => f._id === filterId);
            if (filter?.query_param && value != null) {
                if (Array.isArray(value) && value.length > 0) {
                    params[filter.query_param] = value.join(',');
                } else if (!Array.isArray(value)) {
                    params[filter.query_param] = value;
                }
            }
        }

        return params;
    }, [config, filterValues]);

    // ── Platform visibility check — stable references ───────────────────────
    // 1. Normalises platform_applicability — handles both string and array.
    // 2. Also checks platformFilterMatrix — if the active platform restricts
    //    to specific filter groups, only those groups are shown.
    const isWildcardPlatformApplicability = (pa) =>
        pa === 'all' ||
        (Array.isArray(pa) && pa.some((item) => normalizeStoredValue(item) === 'all'));

    const matchesPlatform = (pa, groupId) => {
        const platforms = activePlatformsRef.current.map(normalizeStoredValue);
        const matrix = platformFilterMatrixRef.current;
        const isToolbarGroup = groupId === 'sorting';
        const normalizedPa = isWildcardPlatformApplicability(pa) ? 'all' : pa;

        // Check platform_applicability (string or array)
        if (normalizedPa && normalizedPa !== 'all') {
            if (!platforms.length) return true;
            const list = (Array.isArray(normalizedPa) ? normalizedPa : [normalizedPa]).map(normalizeStoredValue);
            if (!list.some(p => platforms.includes(p))) return false;
            // Explicit platform_applicability matched — skip matrix check.
            // platform_applicability is the more specific rule and takes priority.
            return true;
        }

        // Check platformFilterMatrix — platforms that have a whitelist
        // Toolbar groups such as `sorting` are intentionally omitted from the
        // sidebar matrix. Keep them visible even when the matrix does not
        // list the group.
        if (groupId && Object.keys(matrix).length > 0 && !isToolbarGroup) {
            const restrictedPlatforms = platforms.filter(p => matrix[p]);
            if (restrictedPlatforms.length > 0) {
                // Show filter only if at least one active platform allows it
                return restrictedPlatforms.some(p => matrix[p].includes(groupId));
            }
        }

        return true;
    };

    const optionMatchesPlatform = (option) => {
        if (!option) return false;
        const hasExplicitApplicability = option.platform_applicability &&
            !isWildcardPlatformApplicability(option.platform_applicability);
        // A parent whitelist must not be widened by generic nested children.
        // This matters for SDUI sort options whose direction children apply to
        // the same platforms as their parent field.
        if (hasExplicitApplicability) {
            return matchesPlatform(option.platform_applicability, null);
        }
        if (matchesPlatform(option.platform_applicability, null)) return true;
        const nestedOptions = option.children || option.sub_options || option.options;
        return Array.isArray(nestedOptions)
            && nestedOptions.some((child) => optionMatchesPlatform(child));
    };

    const childFilterMatchesPlatform = (childFilter) => {
        if (!childFilter) return false;
        return matchesPlatform(childFilter.platform_applicability, childFilter.group_id || childFilter._id);
    };

    const shouldShowFilter = useCallback((filter) => {
        if (!filter || filter.visible === false) return false;

        // If any child filter has platform_applicability, use that to decide visibility.
        // Options are intentionally not considered here: option-level "All"
        // can only narrow/render choices after the parent filter is allowed.
        if (filter.filters?.length > 0) {
            const childHasExplicitApplicability = filter.filters.some((child) =>
                child?.platform_applicability && !isWildcardPlatformApplicability(child.platform_applicability)
            );

            if (filter.filters.some(childFilterMatchesPlatform)) {
                return true;
            }
            if (childHasExplicitApplicability) {
                return false;
            }
        }

        return matchesPlatform(filter.platform_applicability, filter.group_id || filter._id);
    }, [activePlatforms, platformFilterMatrix]);

    const shouldShowOption = useCallback((option) => {
        if (!option) return false;
        return optionMatchesPlatform(option);
    }, [activePlatforms]);

    const isDependencySatisfied = useCallback((filter) => {
        if (!filter.depends_on) return true;
        const depValue = filterValues[filter.depends_on];
        if (Array.isArray(depValue)) return depValue.length > 0;
        return !!depValue;
    }, [filterValues]);

    // ── Backward-compatible getters (for existing components during migration) ─
    const selCategories = filterValues.category || filterValues.categories || [];
    const selAdTypes = filterValues.ad_type || filterValues.ad_types || [];
    const selCTAs = filterValues.cta || filterValues.ctas || [];
    const selCountries = filterValues.country_filter || filterValues.country || filterValues.countries || [];
    const sortBy = filterValues.sorting || '';
    const sortDirection = filterValues.sortDirection === 'asc' ? 'asc' : 'desc';

    return {
        // Config
        config,
        loading,
        error,

        // Filter state
        filterValues,
        setFilter,
        setAllFilters,
        getFilter,
        clearAll,
        totalActiveFilters,
        buildQueryParams,

        // Platform state
        activePlatforms,
        effectivePlatforms,
        hasPlatformScopedFilters: platformScope.hasRestriction,
        hasUnsupportedActiveFiltersFor,
        setActivePlatforms,
        setAnalyticsAllPlatformsSelected,
        platformFilterMatrix,

        // Visibility helpers
        shouldShowFilter,
        shouldShowOption,
        isDependencySatisfied,

        // Backward-compatible (migration period)
        selCategories,
        setSelCategories: (v) => setFilter('category', typeof v === 'function' ? v(selCategories) : v),
        selAdTypes,
        setSelAdTypes: setAdTypes,
        selCTAs,
        setSelCTAs: (v) => setFilter('cta', typeof v === 'function' ? v(selCTAs) : v),
        selCountries,
        setSelCountries: (v) => setFilter('country_filter', typeof v === 'function' ? v(selCountries) : v),
        sortBy,
        sortDirection,
        // analyticsLabel (optional): the sort as the user sees it, e.g.
        // "Ad Seen Date (Newest First)". When given, filter_applied is sent as
        // `<platform>_sorting_<label>` (e.g. all_sorting_ad_seen_date_newest_first)
        // on every pick — including direction-only changes — instead of the
        // generic `all_sorting`.
        setSortBy: (v, analyticsLabel) => {
            const SORT_VALUE_NORMALIZE = {
                'ad running days': 'running_days',
                'running longest': 'running_days',
                'days running': 'running_days',
                'running_longest': 'running_days',
                'domain registration date': 'domain_sort',
                'domain reg date': 'domain_sort',
                'domain_reg_sort': 'domain_sort',
                '-domain_reg_date': 'domain_sort',
            };
            const normalized = SORT_VALUE_NORMALIZE[(v || '').toLowerCase().trim()] || v;
            if (analyticsLabel) { // sort picked from the Sort dropdown (AdFilterBar)
                setFilter('sorting', normalized, undefined, false, true); // apply the sort, skip the generic "all_sorting" event
                trackAppliedFilter('sorting', analyticsLabel, 'sort_dropdown', true); // send "<platform>_sorting_<label>" instead
            } else { // automatic sort changes (reset, AI search, platform fallback)
                setFilter('sorting', normalized); // unchanged old behaviour
            }
        },
        // Sorting direction is toolbar state, not a user filter. Keep it in
        // SDUI storage so a refresh preserves the selected nested sort option.
        setSortDirection: (v) => {
            const direction = String(v || '').toLowerCase() === 'asc' ? 'asc' : 'desc';
            setFilterValues((prev) => {
                const next = { ...prev, sortDirection: direction };
                filterValuesRef.current = next;
                return next;
            });
        },
        // All ad type options with platform_applicability from config
        adTypeOptions: (() => {
            const allDocs = [...(config?.sidebar || []), ...(config?.navbar || [])];
            for (const doc of allDocs) {
                /* v8 ignore next -- defensive: a config doc always has a filters array (other code paths assume it too) */
                const f = (doc.filters || []).find(f =>
                    f._id === 'ad_types' || f._id === 'ad_type_filter' ||
                    f._id === 'ad_type' || f.query_param === 'ad_type' || f.group_id === 'ad_type'
                );
                if (f?.options?.length > 0) return f.options;
            }
            return [];
        })(),
        // Dynamic platform support map built from config platform_applicability.
        // It is keyed by both filter _id and query_param so state keys and
        // wire payload fields share the same platform capability declaration.
        // Keyed by filter _id → array of supported platform strings.
        // Used by buildSearchPayload and AdGrid to gate filter fields per platform.
        filterPlatformSupport: useMemo(() => {
            if (!config) return {};
            const allFilters = [
                ...(config.searchbar?.flatMap(d => d.filters) || []),
                ...(config.navbar?.flatMap(d => d.filters) || []),
                ...(config.sidebar?.flatMap(d => d.filters) || []),
            ];
            const map = {};
            const addSupport = (key, platforms) => {
                if (!key) return;
                const normalized = platforms.map(normalizeStoredValue);
                // Multiple config entries can expose the same wire key. Union
                // those declarations so a valid variant is not accidentally
                // removed, while each filter ID remains independently keyed.
                map[key] = [...new Set([...(map[key] || []), ...normalized])];
            };
            for (const f of allFilters) {
                if (!f._id) continue;
                const pa = f.platform_applicability;
                if (!pa || pa === 'all') continue;
                const platforms = (Array.isArray(pa) ? pa : [pa])
                    .map(normalizeStoredValue)
                    .filter(Boolean);
                if (platforms.length === 0 || platforms.includes('all')) continue;
                addSupport(f._id, platforms);
                // Payload fields use query_param names (for example
                // `language`), while SDUI state uses filter IDs (for example
                // `language_filter`). Index both names so scoped "All" options
                // cannot fall through to a broad hardcoded capability list.
                addSupport(f.query_param, platforms);
            }
            return map;
        }, [config]),
    };
}
