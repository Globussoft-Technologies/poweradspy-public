'use strict';

const { detectCountry, getLocation, getClientIp } = require('../../../utils/geoip');
const databaseManager = require('../../../database/DatabaseManager');

const MARKET_PLATFORM_MAP = {
  'demdex.net':     'Adobe Audience Manager',
  'branch':         'Branch',
  'conversionx.co': 'Conversionx',
  'doubleclick':    'Google Marketing Platform',
  'ow.ly':          'Hootsuite',
  'hubs.ly':        'Hubspot',
  'xg4ken.com':     'Kenshoo',
  'agkn.com':       'Neustar',
};

function nowTs() {
  return Math.floor(Date.now() / 1000);
}

function nowDate() {
  return new Date().toISOString().replace('T', ' ').slice(0, 19);
}

function filterNA(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (Array.isArray(v)) {
      if (v.length > 0) out[k] = v;
    } else if (v !== 'NA' && v !== '' && v !== null && v !== undefined) {
      out[k] = v;
    }
  }
  return out;
}

function resolveMarketPlatforms(raw) {
  if (!raw || raw === 'NA') return 'NA';
  const platforms = Array.isArray(raw) ? raw : [raw];
  const resolved = platforms.map(p => MARKET_PLATFORM_MAP[p] || null).filter(Boolean);
  return resolved.length > 0 ? resolved : raw;
}

function toTimestampPair(arr) {
  if (!arr || arr === 'NA' || !Array.isArray(arr) || arr.length < 2) return 'NA';
  return [
    new Date(arr[0] * 1000).toISOString().replace('T', ' ').slice(0, 19),
    new Date(arr[1] * 1000).toISOString().replace('T', ' ').slice(0, 19),
  ];
}

function parseCompetitors(val) {
  if (!val || val === 'NA' || val === '') return 'NA';
  let arr;
  try { arr = typeof val === 'string' ? JSON.parse(val) : val; } catch { arr = null; }
  if (!Array.isArray(arr)) arr = String(val).split(',').map(s => s.trim());
  arr = arr.filter(v => v !== 'NA' && v !== '');
  return arr.length > 0 ? arr : 'NA';
}

function toBoolStr(val) {
  return (val === 1 || val === '1' || val === true || val === 'true') ? 'true' : 'NA';
}

// First value that is actually set (not undefined / null / '' / 'NA'), else 'NA'.
function firstSet(...vals) {
  const hit = vals.find(v => v !== undefined && v !== null && v !== '' && v !== 'NA');
  return hit === undefined ? 'NA' : hit;
}

// The frontend sends this over a urlencoded form body, so an array like
// [{"network":"tiktok","message":"..."}] arrives here JSON-stringified into
// a plain string. Parse it back so it's indexed as real JSON, not escaped
// text. Deliberately {network, message} pairs rather than {[network]:
// message} — keying by network name would mint a new Elasticsearch
// sub-field per platform the first time it errors.
function parseErrorObject(val) {
  if (!val || val === 'NA' || val === '') return 'NA';
  if (typeof val === 'object') return val;
  try { return JSON.parse(val); } catch { return val; }
}

// AI Filters modal selections (Ad Type / Intent / Hook / Offer Type / Offering
// Type / Colors / Category). Same request keys the search API accepts — see
// AI_META_FILTER_KEYS in new-ui-react/src/services/api.js. Apply to every network.
// Category / subcategory arrive as names (ai_category / ai_subcategory); their
// taxonomy IDs are not stored.
const AI_FILTER_FIELDS = [
  'ai_ad_type',
  'ai_intent',
  'ai_hook',
  'ai_offering_type',
  'ai_offer_type',
  'ai_colors',
  'ai_category',
  'ai_subcategory',
];

// Always store AI filter selections as an array of strings. The urlencoded
// body gives an array for `key[]=a&key[]=b`, a plain string for a single
// value, and an index-keyed object once a list passes the parser's array limit.
function toAiFilterList(val) {
  if (val === undefined || val === null || val === '' || val === 'NA') return 'NA';
  let arr;
  if (Array.isArray(val)) arr = val;
  else if (typeof val === 'object') arr = Object.values(val);
  else arr = String(val).split(',');
  arr = arr.map(v => String(v).trim()).filter(v => v !== '' && v !== 'NA');
  return arr.length > 0 ? arr : 'NA';
}

// 'FEED' → 'Feed', ['TOP', 'BOTTOM'] → ['Top', 'Bottom'] for the activity log.
// 'NA' / empty values pass through unchanged.
function toTitleCase(val) {
  const one = (v) => {
    const s = String(v).trim();
    if (!s || s === 'NA') return v;
    return s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
  };
  if (Array.isArray(val)) return val.map(one);
  if (val === undefined || val === null || val === '' || val === 'NA') return val;
  return one(val);
}

// AdMob Poster Intelligence rank-by value → label shown in the sidebar.
const POSTER_INTELLIGENCE_LABELS = {
  lead_score:                'Top Ranked',
  occurrence_count:          'Most Seen',
  days_running:              'Active Days',
  poster_intelligence_score: 'Poster Intelligence Score',
};

// ChatGPT sort dropdown label (e.g. 'Oldest First') from the *_sort flag plus
// order_by — the flag alone can't tell Longest Running from Shortest Running.
// Same format as the other networks (applySortActivity): '<Group>: <direction>',
// or just 'Newest' / 'Oldest' for the untouched default Ad Seen Date sort.
function chatgptSortName(data) {
  const asc = String(data.order_by || '').toLowerCase() === 'asc';
  if (data.hits_sort === 'hits_sort')                       return `Most Seen: ${asc ? 'Least Seen First' : 'Most Seen First'}`;
  if (data.running_longest_sort === 'running_longest_sort') return `Ad Running Days: ${asc ? 'Shortest Running' : 'Longest Running'}`;
  // Ad Seen Date — also the fallback, same as the ChatGPT search (paramParser
  // parseSort): a leftover range filter from another tab can move order_column
  // off post_date so no *_sort flag is set, yet ChatGPT still sorts by date.
  if (data.sort_selected === 'NA') return asc ? 'Oldest' : 'Newest';
  return `Ad Seen Date: ${asc ? 'Oldest First' : 'Newest First'}`;
}

// Sort dropdown (all networks except ChatGPT, see chatgptSortName): the search
// sends order_column + order_by. Label = dropdown group + direction, e.g.
// 'Impressions: Low to High'.
const SORT_LABELS = {
  last_seen:    { name: 'Ad Seen Date',             desc: 'Newest First',    asc: 'Oldest First' },
  impression:   { name: 'Impressions',              desc: 'High to Low',     asc: 'Low to High' },
  popularity:   { name: 'Popularity',               desc: 'High to Low',     asc: 'Low to High' },
  days_running: { name: 'Ad Running Days',          desc: 'Longest Running', asc: 'Shortest Running' },
  domain_date:  { name: 'Domain Registration Date', desc: 'Newest First',    asc: 'Oldest First' },
  post_date:    { name: 'Post Date',                desc: 'Newest First',    asc: 'Oldest First' },
  likes:        { name: 'Likes',                    desc: 'High to Low',     asc: 'Low to High' },
  comment:      { name: 'Comments',                 desc: 'High to Low',     asc: 'Low to High' },
  share:        { name: 'Shares',                   desc: 'High to Low',     asc: 'Low to High' },
  views:        { name: 'Views',                    desc: 'High to Low',     asc: 'Low to High' },
  ad_budget:    { name: 'Ad Budget',                desc: 'High to Low',     asc: 'Low to High' },
  ctr:          { name: 'CTR',                      desc: 'High to Low',     asc: 'Low to High' },
  // Most Seen: 'hits' (ChatGPT-style) or 'occurrence_count' (AdMob).
  hits:             { name: 'Most Seen',            desc: 'Most Seen First', asc: 'Least Seen First' },
  occurrence_count: { name: 'Most Seen',            desc: 'Most Seen First', asc: 'Least Seen First' },
  // AdMob Poster Intelligence sorts.
  lead_score:                { name: 'Top Ranked',                desc: 'High to Low', asc: 'Low to High' },
  poster_intelligence_score: { name: 'Poster Intelligence Score', desc: 'High to Low', asc: 'Low to High' },
};

// Stores dashboard.sort_by (label with direction) and the sort flag the admin
// counts use. Ascending Ad Seen / Running Days use their own fields, same as ChatGPT.
function applySortActivity(base, data) {
  const col = String(data.order_column || '').toLowerCase();
  const sort = SORT_LABELS[col];
  if (!sort) return;
  const asc = String(data.order_by || '').toLowerCase() === 'asc';
  // The frontend sends sort_selected = 'NA' when the user never picked a sort —
  // that's the default Ad Seen Date sort, logged as just 'Newest' / 'Oldest'.
  const isDefaultSort = data.sort_selected === 'NA' && (col === 'last_seen' || col === 'post_date');
  base['dashboard.sort_by']    = isDefaultSort
    ? (asc ? 'Oldest' : 'Newest')
    : `${sort.name}: ${asc ? sort.asc : sort.desc}`;
  base['dashboard.sort_order'] = asc ? 'asc' : 'desc';

  if (col === 'last_seen') {
    base[asc ? 'dashboard.oldest_sort' : 'dashboard.newest_sort'] = asc ? 'oldest_sort' : 'newest_sort';
  } else if (col === 'days_running') {
    if (asc) {
      base['dashboard.running_longest_sort']  = 'NA';
      base['dashboard.running_shortest_sort'] = 'running_shortest_sort';
    } else {
      base['dashboard.running_longest_sort'] = 'running_longest_sort';
    }
  } else if (col === 'domain_date') {
    base['dashboard.domain_sort'] = 'domain_sort';
  } else if (col === 'impression') {
    base['dashboard.impressions_sort'] = 'impressions_sort';
  } else if (col === 'popularity') {
    base['dashboard.popularity_sort'] = 'popularity_sort';
  } else if (col === 'hits' || col === 'occurrence_count') {
    // Same fields as ChatGPT Most Seen / Least Seen First.
    if (asc) {
      base['dashboard.hits_sort']       = 'NA';
      base['dashboard.least_hits_sort'] = 'least_hits_sort';
    } else {
      base['dashboard.hits_sort'] = 'hits_sort';
    }
  }
}

// Sort columns the search switches to on its own when a range filter is applied
// (new-ui-react buildSearchPayload auto-sorts by the last-moved slider while the
// sort is on its default). The activity payload keeps the matching *_sort flag
// only when the user picked that sort, so a flag of 'NA' means auto-sort.
// ctr / views / likes / comments / shares / ad_budget aren't in the sort menu.
const RANGE_AUTO_SORT_FLAGS = {
  likes:      ['likes_sort'],
  comment:    ['comments_sort'],
  share:      ['shares_sort'],
  views:      ['views_sort'],
  ad_budget:  ['adBudget_sort'],
  ctr:        [],
  impression: ['impression_sort', 'impressionsort'],
  popularity: ['popularity_sort', 'popularitysort'],
};

// True when the sort column was switched by a range filter, not picked by the user.
function isRangeAutoSort(data) {
  const col = String(data.order_column || '').toLowerCase();
  const flags = RANGE_AUTO_SORT_FLAGS[col];
  if (!flags) return false;
  return !flags.some((f) => data[f] && data[f] !== 'NA');
}

function buildGetAdsInsertData(data, network) {
  // A range-filter auto-sort only happens while the user's sort is on its default
  // (Ad Seen Date) — log that default instead of the range metric.
  if (network !== 'Chatgpt' && isRangeAutoSort(data)) {
    data = { ...data, order_column: 'last_seen' };
  }

  // Normalize order_column → sort fields for platforms that send order_column instead of *_sort
  const orderCol = data.order_column;
  if (orderCol && (!data.views_sort      || data.views_sort      === 'NA') && orderCol === 'views')      data.views_sort      = 'views_sort';
  if (orderCol && (!data.likes_sort      || data.likes_sort      === 'NA') && orderCol === 'likes')      data.likes_sort      = 'likes_sort';
  if (orderCol && (!data.comments_sort   || data.comments_sort   === 'NA') && orderCol === 'comment')    data.comments_sort   = 'comments_sort';
  if (orderCol && (!data.impression_sort || data.impression_sort === 'NA') && orderCol === 'impression') data.impression_sort = 'impression_sort';
  if (orderCol && (!data.popularity_sort || data.popularity_sort === 'NA') && orderCol === 'popularity') data.popularity_sort = 'popularity_sort';
  if (orderCol && (!data.newest_sort     || data.newest_sort     === 'NA') && orderCol === 'post_date')  data.newest_sort     = 'newest_sort';

  const base = {
    'user.id':                   data.user_id,
    'user.email':                data.email,
    'user.SubscriptionType':     data.userSubscription,
    'user.userSubscriptionType': data.userSubscriptionType,
    network,
    dateTime:               nowTs(),
    date:                   nowDate(),
    'search.keyword':        data.keyword,
    'search.advertiser':     data.advertiser,
    'search.domain':         data.domain,
    'search.landing_page_text': data.html_content,
    'filter.countries':      data.country,
    'filter.languages':      data.lang,
    'filter.call_to_actions': data.call_to_action,
    'filter.ad_positions':   toTitleCase(data.ad_position_filter),
    'filter.gender':         data.gender,
    'filter.lower_age':      data.lower_age,
    'filter.upper_age':      data.upper_age,
    // Named after the sidebar filters (older records used lander.affiliates /
    // lander.ecommerce / lander.funnels / lander.sources / lander.marketing).
    'filter.affiliate_network':  data.affiliate,
    'filter.ecommerce_platform': data.ecommerce,
    'filter.funnel_type':        data.funnel,
    'filter.traffic_source':     data.source,
    'filter.marketing_platform': resolveMarketPlatforms(data.market_platform),
    'dashboard.newest_sort':          data.newest_sort,
    'dashboard.running_longest_sort': data.running_longest_sort,
    'dashboard.last_seen_sort':       data.last_seen_sort,
    'dashboard.domain_sort':          data.domain_sort,
    'dashboard.ad_seen':              toTimestampPair(data.seen_btn_sort),
    'dashboard.post_date':            toTimestampPair(data.post_date_btn_sort),
    'dashboard.first_seen':           toTimestampPair(data.first_seen_btn_sort),
    domain_date_btn_sort:             toTimestampPair(data.domain_date_btn_sort),
    'filter.ad_categories':    data.adcategory,
    'filter.ad_subCategories': data.subCategory,
    adsCountOnSerach:          data.adsCountOnSerach,
    // Why adsCountOnSerach has its value (ok / no_results / network_error /
    // search_failed / …) — see ADS_COUNT_REASONS in new-ui-react/src/services/api.js.
    ads_count_reason:          data.ads_count_reason,
    // Field name intentionally differs from the frontend's earlier field
    // (search_error_message, now abandoned) — that name's ES mapping got
    // locked to `text` before this parsing existed, so an object can never
    // be written there again. This name has never been indexed, so ES will
    // dynamically map it as an object on first write.
    search_error_detail:       parseErrorObject(data.search_error_detail),
    'dashboard.favourite':     data.favorite === 'true' ? 'favourite' : 'NA',
    'dashboard.hidden':        data.hidden   === 'true' ? 'hidden'    : 'NA',
    project_name:               data.project_name              ?? 'NA',
    competitor_name:            data.competitor_name           ?? 'NA',
    competitor_platform:        data.competitor_platform       ?? 'NA',
    competitor_platform_click:  data.competitor_platform_click ?? 'NA',
  };

  for (const field of AI_FILTER_FIELDS) {
    base[`dashboard.${field}`] = toAiFilterList(data[field]);
  }
  // Quick Filter preset id (e.g. 'tiktok_ugc') the user applied for this search.
  base['dashboard.quick_filter'] = data.quick_filter;
  // "AI analysed only" toggle.
  // AdMob "Sub Network" filter (e.g. ['GDN', 'Meta Audience Network']).
  // AI search: the prompt as typed in the "Describe what you're looking for"
  // box, plus a flag so AI-search records are easy to filter.
  const aiPrompt = typeof data.ai_prompt === 'string' ? data.ai_prompt.trim() : '';
  base['dashboard.ai_prompt'] = aiPrompt && aiPrompt !== 'NA' ? aiPrompt : 'NA';
  base['dashboard.ai_search'] = aiPrompt && aiPrompt !== 'NA' ? 'true' : 'NA';
  base['filter.sub_network'] = data.sub_network;
  // Ad Sub Position (TOP / BOTTOM) for every network.
  base['filter.ad_subPositions'] = toTitleCase(data.ad_sub_position);
  // Image Size ('1080*159,1080*167' → array) for every network.
  base['filter.image_size'] = data.size && data.size !== 'NA'
    ? (typeof data.size === 'string' ? data.size.split(',').map(s => s.trim()).filter(Boolean) : data.size)
    : 'NA';
  // AdMob "Source App" filter and "Poster Intelligence" (rank-by + range sliders).
  base['filter.source_app'] = data.source_app;
  base['dashboard.poster_intelligence'] = POSTER_INTELLIGENCE_LABELS[data.admob_poster_sort] ?? data.admob_poster_sort;
  base['dashboard.top_ranked_range']  = data.lead_score_range;
  base['dashboard.most_seen_range']   = data.occurrence_count_range;
  base['dashboard.active_days_range'] = data.active_days_range;
  // Google "Transparency Ads" toggle and its Platform dropdown (e.g. 'SHOPPING').
  base['dashboard.transparency_ads'] = toBoolStr(data.google_transparency_ads);
  // The frontend sends 'NA' when the Platform dropdown is on All — store 'ALL'.
  const transparencyPlatform = data.google_transparency_subnetwork;
  base['dashboard.transparency_platform'] = base['dashboard.transparency_ads'] === 'true'
    ? (transparencyPlatform && transparencyPlatform !== 'NA' ? transparencyPlatform : 'ALL')
    : 'NA';
  // The frontend sends 'false' only on the search right after it's switched off.
  base['dashboard.ai_analysed_only'] = toBoolStr(data.has_ai_meta) === 'true'
    ? 'true'
    : (data.has_ai_meta === 'false' ? 'false' : 'NA');

  // Every filter / sort the user picked is stored whatever the network — the
  // frontend sends the same fields for every platform, and anything not picked
  // arrives as 'NA' and is dropped by filterNA. Some fields arrive under a
  // different name per platform (celeb / celebrity / image_celebrity, …).
  Object.assign(base, {
    'search_by.text':                data.ocr,
    'search_by.celebrities':         firstSet(data.image_celebrity, data.celeb, data.celebrity),
    'search_by.objects':             firstSet(data.image_object, data.object),
    'search_by.brands':              firstSet(data.image_logo, data.logo, data.brand_logo),
    'search.commentdata':            data.commentdata,
    'filter.ad_type':                firstSet(data.type, data.type_filter),
    'dashboard.likes_sort':          data.likes_sort,
    'dashboard.likes_range':         data.likes,
    'dashboard.comments_sort':       data.comments_sort,
    'dashboard.comments_range':      data.comments,
    'dashboard.shares_sort':         data.shares_sort,
    'dashboard.shares_range':        data.shares,
    'dashboard.impressions_sort':    firstSet(data.impression_sort, data.impressionsort),
    'dashboard.impressions_range':   data.impressions,
    'dashboard.popularity_sort':     firstSet(data.popularity_sort, data.popularitysort),
    'dashboard.popularity_range':    firstSet(data.popularity, data.popularitys),
    'dashboard.views_sort':          data.views_sort,
    'dashboard.views_range':         firstSet(data.view, data.views),
    'dashboard.adBudget_sort':       data.adBudget_sort,
    'dashboard.adBudget':            data.adBudget,
    'dashboard.verified':            toBoolStr(data.verified),
    'dashboard.meta_ads_library':    toBoolStr(data.meta_ads_lib_filter),
    'filter.native_network':         data.nativeNetwork && data.nativeNetwork !== 'NA'
      ? (Array.isArray(data.nativeNetwork) ? data.nativeNetwork : [data.nativeNetwork])
      : 'NA',
    'filter.budget':                 data.budget,
    'filter.ctr':                    data.ctr,
  });

  // Sort dropdown choice with direction (ChatGPT sets its own below).
  if (network !== 'Chatgpt') applySortActivity(base, data);

  // Network-specific fields only.
  if (network === 'instagram' || network === 'Linkedin') {
    Object.assign(base, {
      'sort_by.likes':    data.likes,
      'sort_by.comments': data.comments,
    });
  } else if (network === 'Google') {
    Object.assign(base, {
      'user.email':    data.user_email,
      target_keywords: data.target_keywords,
    });
  } else if (network === 'Reddit') {
    base['sort_by.likes'] = data.likes;
  } else if (network === 'Youtube') {
    Object.assign(base, {
      'sort_by.likes':    data.likes,
      'sort_by.comments': data.comments,
      'sort_by.views':    data.views,
    });
  } else if (network === 'Native') {
    Object.assign(base, {
      'filter.network':      data.network,
      'dashboard.likes':     data.likes_sort,
      'dashboard.comments':  data.comments_sort,
      'dashboard.shares':    data.shares_sort,
    });
  } else if (network === 'Chatgpt') {
    Object.assign(base, {
      'dashboard.hits_sort': data.hits_sort,
      'dashboard.sort_by':   chatgptSortName(data),
    });
    // No ChatGPT sort flag (see chatgptSortName) → the search sorted by Ad Seen Date.
    if (data.newest_sort !== 'newest_sort' && data.running_longest_sort !== 'running_longest_sort' && data.hits_sort !== 'hits_sort') {
      base['dashboard.newest_sort'] = 'newest_sort';
    }
    // Ascending sorts (Oldest First / Shortest Running / Least Seen First) send
    // the same *_sort flag as their descending pair — store them under their own
    // field instead (admin counts check these fields alongside the originals).
    if (String(data.order_by || '').toLowerCase() === 'asc') {
      if (base['dashboard.newest_sort'] === 'newest_sort') {
        base['dashboard.newest_sort'] = 'NA';
        base['dashboard.oldest_sort'] = 'oldest_sort';
      }
      if (data.running_longest_sort === 'running_longest_sort') {
        base['dashboard.running_longest_sort']  = 'NA';
        base['dashboard.running_shortest_sort'] = 'running_shortest_sort';
      }
      if (data.hits_sort === 'hits_sort') {
        base['dashboard.hits_sort']       = 'NA';
        base['dashboard.least_hits_sort'] = 'least_hits_sort';
      }
    }
  }

  return base;
}

function determineFilterType(data, searchFields, filterFields) {
  const searchEnabled = searchFields.some(f => data[f] && data[f] !== 'NA' && data[f] !== '');
  const filterEnabled = filterFields.some(f => data[f] && data[f] !== 'NA' && data[f] !== '');
  if (searchEnabled && filterEnabled) return 'search_and_filter';
  if (searchEnabled) return 'search_only';
  if (filterEnabled) return 'filter_only';
  return null;
}

const SEARCH_FIELDS = ['keyword', 'advertiser', 'domain'];

// Filter fields for every network — a filter counts whatever platform it was
// applied on (values not picked arrive as 'NA'). Sorts are not filters. AI
// filters are included, so an AI-only search is recorded as 'filter_only'.
const FILTER_FIELDS = [
  'html_content','country','lang','call_to_action','ad_position_filter','gender','lower_age','upper_age',
  'ocr','image_celebrity','image_object','image_logo','celeb','object','logo','celebrity','brand_logo','commentdata',
  'affiliate','ecommerce','funnel','source','market_platform','type','type_filter','adcategory','subCategory',
  'likes','comments','shares','popularity','popularitys','impressions','view','views','adBudget','ctr','budget',
  'verified','meta_ads_lib_filter','size','nativeNetwork','ad_sub_position','target_keywords',
  'google_transparency_ads','sub_network','source_app','admob_poster_sort','lead_score_range',
  'occurrence_count_range','active_days_range',
  // Domain Reg. date filter.
  'domain_date_btn_sort',
  ...AI_FILTER_FIELDS,
];

// ── AI prompt searches → MongoDB ─────────────────────────────────────────────
// One document per AI search in the user-activity MongoDB (config:
// networks.user_activity.database.mongo → pasdev_competitor in dev).
// Kept for one year: a TTL index on created_at (created by the API on the
// first save) lets MongoDB delete documents older than 365 days.
const AI_PROMPT_COLLECTION = 'ai_prompt_searches';
const AI_PROMPT_TTL_SECONDS = 365 * 24 * 60 * 60;
let aiPromptTtlIndexReady = false;

async function ensureAiPromptTtlIndex(collection) {
  if (aiPromptTtlIndexReady) return;
  try {
    // No-op if the index already exists with the same options.
    await collection.createIndex(
      { created_at: 1 },
      { name: 'created_at_ttl_1y', expireAfterSeconds: AI_PROMPT_TTL_SECONDS },
    );
    aiPromptTtlIndexReady = true;
  } catch (err) {
    console.warn('[userActivityController] Failed to create AI prompt TTL index:', err.message);
  }
}

// Activity-doc keys that are stored as top-level fields (or not at all),
// so they are left out of filters_applied.
const AI_PROMPT_META_KEYS = new Set([
  'user.id', 'user.email', 'user.SubscriptionType', 'user.userSubscriptionType',
  'user.current_country', 'network', 'dateTime', 'date',
  'adsCountOnSerach', 'ads_count_reason', 'search_error_detail', 'filterType',
  'dashboard.ai_search', 'dashboard.ai_prompt',
]);

// 'dashboard.ai_intent' → 'ai_intent', 'filter.countries' → 'countries':
// dotted keys are awkward to query in MongoDB.
function toAiPromptFilterKey(key) {
  return key.replace(/^(dashboard|filter|search|search_by|sort_by|lander)\./, '').replace(/\./g, '_');
}

async function saveAiPromptSearch(doc, meta) {
  try {
    const mongo = databaseManager.getMongo('user_activity');
    if (!mongo) return;
    const filtersApplied = {};
    for (const [key, value] of Object.entries(doc)) {
      if (AI_PROMPT_META_KEYS.has(key)) continue;
      filtersApplied[toAiPromptFilterKey(key)] = value;
    }
    const collection = mongo.collection(AI_PROMPT_COLLECTION);
    await ensureAiPromptTtlIndex(collection);
    await collection.insertOne({
      user_id:          doc['user.id'] ?? null,
      email:            meta.email ?? null,
      country:          meta.country ?? null,
      prompt:           doc['dashboard.ai_prompt'],
      network:          doc.network ?? null,
      filters_applied:  filtersApplied,
      filter_type:      doc.filterType ?? null,
      ads_count:        Number(doc.adsCountOnSerach) || 0,
      ads_count_reason: doc.ads_count_reason ?? null,
      created_at:       new Date(),
    });
  } catch (err) {
    console.warn('[userActivityController] Failed to save AI prompt search to MongoDB:', err.message);
  }
}

// ── Market Trends page → user_activities ─────────────────────────────────────
// One flat doc per click / settled filter change on the Market Trends page
// (new-ui-react MarketTrends.jsx → logMtActivity). Values that vary (network,
// category, advertiser…) are always stored as VALUES, never as field names, so
// the index mapping stays fixed. Actions are whitelisted so a stray value
// can't be indexed. Pagination / view toggles are intentionally not tracked.
const MARKET_TRENDS_ACTIONS = new Set([
  'page_view',                // Market Trends page opened
  'filters_applied',         // network / country / date filters settled (debounced)
  'country_filter',           // "Ads by country" bar clicked
  'advertiser_compare',       // advertiser added to compare
  'advertiser_remove',        // compared advertiser removed
  'compare_clear',            // "clear compare"
  'top_movers_type',          // Top movers "Advertisers" / "CTAs" toggle
  'drill_open',               // row / bar clicked → detail popup
  'open_in_ads_library',      // popup → "Open in Ads Library"
  'export_csv',               // header Export CSV
  'export_top_movers',        // Top movers download icon
  'export_rising_categories', // Rising categories download icon
  'upgrade_prompt',           // locked network / locked section clicked
  'advertiser_scope',         // per-panel advertiser scope picked (compare mode; target 'all' = all compared)
]);

function buildMarketTrendsActivity(data) {
  return {
    'user.id':                   data.user_id,
    'user.userSubscriptionType': data.userSubscriptionType,
    network:                     'MarketTrends',
    method:                      'marketTrends',
    dateTime:                    nowTs(),
    date:                        nowDate(),
    'market_trends.action':      data.mt_action,
    'market_trends.panel':       data.mt_panel,
    'market_trends.networks':    parseCompetitors(data.mt_networks),    // JSON array string → array
    'market_trends.country':     data.mt_country,
    'market_trends.date_range':  data.mt_date_range,
    'market_trends.from':        data.mt_from,
    'market_trends.to':          data.mt_to,
    'market_trends.advertisers': parseCompetitors(data.mt_advertisers),
    'market_trends.target_type': data.mt_target_type,
    'market_trends.target':      data.mt_target,
  };
}

async function indexActivity(elastic, doc) {
  return elastic.index({
    index: 'user_activities',
    body:  doc,
  });
}

/**
 * POST /api/v1/frontend_user_activity/user-activity
 * Mirrors PHP ShwDetail() in helper.php — stores user activity into ES user_activities index.
 */
async function userActivity(req, elastic, logger) {
  try {
    const data = req.body;
    if (!data.user_id) {
      return { code: 400, message: 'Missing required param: user_id' };
    }

    // ChatGPT Ads are stored in user activity as 'Chatgpt', not the internal
    // 'chatgptads' key — also inside a multi-network list like 'facebook,chatgptads'.
    if (typeof data.network === 'string' && /chatgptads/i.test(data.network)) {
      data.network = data.network.replace(/chatgptads/gi, 'Chatgpt');
    }

    const userEmail = data.email || 'NA';
    let userCurrentCountry = data.user_country || 'NA';

    // If frontend sends 'auto-detect', fetch country from request headers/IP
    if (userCurrentCountry === 'auto-detect') {
      // Try CDN headers first (Cloudflare, etc.)
      const cdnCountry = detectCountry(req);
      if (cdnCountry) {
        userCurrentCountry = cdnCountry;
      } else {
        // Fallback to IP lookup (slower, but works when CDN headers aren't available)
        try {
          const clientIp = getClientIp(req);
          if (clientIp && clientIp !== 'localhost' && !clientIp.startsWith('127.')) {
            const country = await getLocation(clientIp);
            userCurrentCountry = country || 'NA';
          } else {
            // Local/dev IP — can't geolocate
            userCurrentCountry = 'NA';
          }
        } catch (err) {
          console.warn('[userActivityController] Failed to detect country from IP:', err.message);
          userCurrentCountry = 'NA';
        }
      }
    }

    // Wrap indexActivity to always include current country + email on every doc
    const indexWithMeta = (doc) => indexActivity(elastic, {
      ...doc,
      'user.email':           userEmail,
      'user.current_country': userCurrentCountry || 'NA',
    });

    const method  = data.method;
    const network = data.platform || data.network;
    const isNative = data.platform === 'Native';

    if (method === 'showAnalytics') {
      await indexWithMeta({
        'user.id':              data.user_id,
        dateTime:               nowTs(),
        date:                   nowDate(),
        'user.userSubscriptionType': data.userSubscriptionType,
        network:                isNative ? data.platform : data.network,
        'show_analytics.ad_id': data.ad_id,
      });

    } else if (method === 'loginPage') {
      const plan = data.userSubscriptionType == 20 ? 'free' : 'paid';
      await indexWithMeta(filterNA({
        'user.id':       data.user_id,
        'user.username': data.name,
        network:         isNative ? data.platform : data.network,
        'user.type':     plan,
        dateTime:        nowTs(),
        date:            nowDate(),
        method:          'LoggedIn',
      }));

    } else if (method === 'userRequest') {
      await indexWithMeta(filterNA({
        'user.id':    data.user_id,
        network:      data.network,
        domains:      data.domain,
        keywords:     data.keywords,
        advertiser:   data.advertiser,
        country:      data.country,
        dateTime:     nowTs(),
        date:         nowDate(),
      }));

    } else if (method === 'getAds') {
      const net = isNative ? 'Native' : data.network;
      const isAllOrMulti = net === 'All' || (typeof net === 'string' && net.includes(','));
      const branchNet = isAllOrMulti ? 'All' : net;
      // Use actual net for the stored network field, branchNet only for field-mapping branch selection
      const insertData = buildGetAdsInsertData(data, branchNet);
      insertData.network = net; // overwrite with actual value (e.g. 'facebook,instagram' not 'All')
      const filterType = determineFilterType(data, SEARCH_FIELDS, FILTER_FIELDS);
      if (filterType) insertData.filterType = filterType;
      const cleaned = filterNA(insertData);
      if (Object.keys(cleaned).length > 0) await indexWithMeta(cleaned);
      // AI searches are also kept in MongoDB for a year (fire-and-forget —
      // a Mongo failure never affects the ES activity or the response).
      if (cleaned['dashboard.ai_search'] === 'true') {
        saveAiPromptSearch(cleaned, { email: userEmail, country: userCurrentCountry });
      }

    } else if (method === 'ExportAds') {
      await indexWithMeta(filterNA({
        'user.id':                   data.user_id,
        network:                     data.network,
        'dashboard.exportsAds':      'export_ads',
        'user.userSubscriptionType': data.userSubscriptionType,
        dateTime:                    nowTs(),
        date:                        nowDate(),
      }));

    } else if (method === 'showOriginal') {
      await indexWithMeta(filterNA({
        'showoriginal.ad_id':        data.ad_id,
        'dashboard.show_original':   data.show_original ?? 'true',
        'user.id':                   data.user_id,
        network:                     isNative ? data.platform : data.network,
        dateTime:                    nowTs(),
        date:                        nowDate(),
        'user.userSubscriptionType': data.userSubscriptionType,
      }));

    } else if (method === 'viewOriginal') {
      await indexWithMeta(filterNA({
        'vieworiginal.ad_id':        data.ad_id,
        ad_id:                       data.ad_id,
        'user.id':                   data.user_id,
        network:                     isNative ? data.platform : data.network,
        dateTime:                    nowTs(),
        date:                        nowDate(),
        'user.userSubscriptionType': data.userSubscriptionType,
      }));

    } else if (method === 'unHide') {
      const typeMap = { 1: 'unhide_advertiser_id', 2: 'unhide_ad_id', 3: 'unfavourite_ad_id' };
      const dynKey = typeMap[data.unhidetype];
      if (!dynKey) return { code: 400, message: 'Invalid unhidetype' };
      await indexWithMeta(filterNA({
        'user.id':        data.user_id,
        network:          isNative ? data.platform : data.network,
        'activity.type':  data.unhidetype,
        post_owner_id:    data.post_owner_id,
        [dynKey]:         data.ad_id,
        dateTime:         nowTs(),
        date:             nowDate(),
      }));

    } else if (method === 'favAds') {
      const typeMap = { 1: 'hide_advertiser_id', 2: 'hide_ad_id', 3: 'favourite_ad_id' };
      const dynKey = typeMap[data.hidetype];
      if (!dynKey) return { code: 400, message: 'Invalid hidetype' };
      await indexWithMeta(filterNA({
        'user.id':        data.user_id,
        network:          isNative ? data.platform : data.network,
        'activity.type':  data.hidetype,
        post_owner_id:    data.post_owner_id,
        [dynKey]:         data.ad_id,
        dateTime:         nowTs(),
        date:             nowDate(),
      }));

    } else if (method === 'shareAd') {
      await indexWithMeta(filterNA({
        'user.id':                  data.user_id,
        network:                    data.network,
        'share.ad_id':              data.ad_id ?? 'NA',
        'share.domain':             data.domain ?? 'NA',
        'share.guest_page_url':     data.guest_page_url ?? 'NA',
        'user.userSubscriptionType': data.userSubscriptionType,
        dateTime:                   nowTs(),
        date:                       nowDate(),
      }));

    } else if (method === 'copyAd') {
      await indexWithMeta(filterNA({
        'user.id':                  data.user_id,
        network:                    data.network,
        'copy.ad_id':               data.ad_id,
        'copy.landing_page_url':    data.landing_page_url ?? 'NA',
        'user.userSubscriptionType': data.userSubscriptionType,
        dateTime:                   nowTs(),
        date:                       nowDate(),
      }));

    } else if (method === 'downloadAd') {
      await indexWithMeta(filterNA({
        'user.id':                  data.user_id,
        network:                    data.network,
        'download.ad_id':           data.ad_id,
        'user.userSubscriptionType': data.userSubscriptionType,
        dateTime:                   nowTs(),
        date:                       nowDate(),
      }));

    } else if (method === 'getTopAdsO') {
      if (data.network === 'Google') {
        const insertData = filterNA({
          'user.id':                    data.user_id,
          'user.userSubscriptionType':  data.userSubscriptionType,
          network:                      data.network,
          dateTime:                     nowTs(),
          date:                         nowDate(),
          target_keywords:              data.target_keywords,
          'search.keyword':             data.keyword,
          'search.advertiser':          data.advertisername,
          'search.domain':              data.domainname,
          'search.landing_page_text':   data.html_content,
          'filter.countries':           data.country,
          'filter.ad_type':             data.type_filter,
          'filter.languages':           data.lang,
          'filter.call_to_actions':     data.call_to_action,
          'filter.ad_positions':        toTitleCase(data.ad_position),
          'filter.ad_subPositions':     toTitleCase(data.ad_sub_position),
          'filter.gender':              data.gender,
          'filter.lower_age':           data.lower_age,
          'filter.upper_age':           data.upper_age,
          'filter.affiliate_network':   data.affiliate,
          'filter.ecommerce_platform':  data.ecommerce,
          'filter.funnel_type':         data.funnel,
          'filter.traffic_source':      data.source,
          'filter.marketing_platform':  resolveMarketPlatforms(data.market_platform),
          'dashboard.likes_sort':       data.likes_sort,
          'dashboard.comments_sort':    data.comments_sort,
          'dashboard.shares_sort':      data.shares_sort,
          'dashboard.newest_sort':      data.newest_sort,
          'dashboard.running_longest_sort': data.running_longest_sort,
          'dashboard.last_seen_sort':   data.last_seen_sort,
          'dashboard.domain_sort':      data.domain_sort,
          'dashboard.ad_seen':          toTimestampPair(data.seen_btn_sort),
          'dashboard.post_date':        toTimestampPair(data.post_date_btn_sort),
          domain_date_btn_sort:         toTimestampPair(data.domain_date_btn_sort),
          adsCountOnSerach:             data.adsCountOnSerach,
        });
        if (Object.keys(insertData).length > 0) await indexWithMeta(insertData);
      }

    } else if (method === 'aiAnalyze') {
      await indexWithMeta(filterNA({
        'user.id':                   data.user_id,
        network:                     isNative ? data.platform : data.network,
        'ai_analyze.ad_id':          data.ad_id,
        'user.userSubscriptionType': data.userSubscriptionType,
        dateTime:                    nowTs(),
        date:                        nowDate(),
      }));

    } else if (method === 'guestView') {
      await indexWithMeta(filterNA({
        'user.id':                   data.user_id,
        network:                     data.network,
        'guest.ad_id':               data.ad_id,
        'user.userSubscriptionType': data.userSubscriptionType,
        dateTime:                    nowTs(),
        date:                        nowDate(),
      }));

    } else if (method === 'languageChange') {
      await indexWithMeta(filterNA({
        'user.id':                   data.user_id,
        'user.language':             data.language,
        'user.language_name':        data.language_name,
        'user.userSubscriptionType': data.userSubscriptionType,
        dateTime:                    nowTs(),
        date:                        nowDate(),
      }));

    } else if (method === 'favourite/hidden') {
      await indexWithMeta(filterNA({
        'user.id':                   data.user_id,
        network:                     data.network,
        'dashboard.favourite':       data['dashboard.favourite'],
        'dashboard.hidden':          data['dashboard.hidden'],
        'user.userSubscriptionType': data.userSubscriptionType,
        dateTime:                    nowTs(),
        date:                        nowDate(),
      }));

    } else if (method === 'marketTrends') {
      if (!MARKET_TRENDS_ACTIONS.has(data.mt_action)) {
        return { code: 400, message: 'Invalid market trends action' };
      }
      await indexWithMeta(filterNA(buildMarketTrendsActivity(data)));
    }

    return { code: 200, message: 'User Activity store' };
  } catch (err) {
    logger.error('Error in userActivity (ShwDetail)', { error: err.message });
    return { code: 500, message: err.message };
  }
}

/**
 * POST /api/v1/frontend_user_activity/user-activity-data
 * Mirrors PHP userActivityData() — retrieve user activity for a date range + platforms.
 */
async function userActivityData(req, elastic, logger) {
  try {
    const { user_id, start_date, end_date, platform } = req.body;

    if (!user_id) return { code: 400, message: 'Missing required param: user_id' };

    const startTs = Math.floor(new Date(start_date + 'T00:00:00').getTime() / 1000);
    const endTs   = Math.floor(new Date(end_date   + 'T23:59:59').getTime() / 1000);

    const must = [
      { match: { 'user.id': user_id } },
      { range: { dateTime: { gte: startTs, lte: endTs, format: 'epoch_second' } } },
    ];

    if (platform && Array.isArray(platform) && platform.length > 0) {
      must.push({ terms: { network: platform } });
    }

    const result = await elastic.search({
      index: 'user_activities',
      body: {
        // filter context: same matches, no scoring (results are sorted by dateTime anyway)
        // and the clauses become cacheable.
        query: { bool: { filter: must } },
        sort: [{ dateTime: { order: 'desc' } }],
        // The total is never read here — skip counting every match.
        track_total_hits: false,
      },
      from: 0,
      size: 10000,
    });

    const hits = result.hits?.hits ?? result.body?.hits?.hits ?? [];
    if (!hits.length) {
      return { message: 'There is no activity from the user' };
    }

    const EXCLUDED = new Set([
      'user.id', 'user.SubscriptionType', 'user.userSubscriptionType',
      'dateTime', 'user.username', 'user.email', 'user.type',
    ]);

    const filteredData = hits.map(hit => {
      const source = hit._source;
      const doc = {};
      for (const [field, value] of Object.entries(source)) {
        if (EXCLUDED.has(field)) continue;
        if (value === 'NA' || value === null || value === 'null') continue;
        doc[field] = field === 'date' ? String(value).split(' ')[0] : value;
      }
      return doc;
    });

    const userId = hits[0]._source['user.id'];

    return {
      code:    200,
      message: 'Data retrieved successfully',
      user_id: userId,
      data:    filteredData,
    };
  } catch (err) {
    logger.error('Error in userActivityData', { error: err.message });
    return { code: 401, message: err.message };
  }
}

/**
 * POST /api/v1/frontend_user_activity/user-details
 * Mirrors PHP userDetails() — paginated ES query with optional platform filter.
 */
async function userDetails(req, elastic, logger) {
  try {
    const { userId, platform, limit, skip, start_date, end_date } = req.body;

    if (!userId || limit == null || skip == null || !start_date || !end_date) {
      return { code: 400, message: 'Missing required params: userId, limit, skip, start_date, end_date' };
    }

    const parseDate = (str, suffix) => {
      const [d, m, y] = str.split('/');
      return `${y}-${m}-${d}${suffix}`;
    };

    const formattedStart = parseDate(start_date, ' 00:00:00');
    const formattedEnd   = parseDate(end_date,   ' 23:59:59');

    const must = [
      { match: { 'user.id': userId } },
      { range: { date: { gte: formattedStart, lte: formattedEnd } } },
    ];

    if (platform) must.push({ match: { network: platform } });

    const result = await elastic.search({
      index: 'user_activities',
      body: {
        query: { bool: { must } },
        sort: [{ dateTime: { order: 'desc' } }],
      },
      from: Number(skip),
      size: Number(limit),
    });

    const hits = result.hits?.hits ?? result.body?.hits?.hits ?? [];
    if (!hits.length) {
      return { code: 400, message: 'User details not found', data: null };
    }

    return {
      code:    200,
      message: 'User details fetched successfully',
      data:    hits.map(h => h._source),
    };
  } catch (err) {
    logger.error('Error in userDetails', { error: err.message });
    return { code: 400, message: `Error occurred: ${err.message}` };
  }
}

/**
 * POST /api/v1/frontend_user_activity/user-activity-project
 * Mirrors PHP userActivityProject() — stores project activity into ES user_activities index.
 *
 * Project methods sent by new-ui-react (trackProjectEvent in src/services/api.js)
 * and what gets stored for each (fields left as 'NA' are dropped by filterNA):
 *  - Competitor-added                    → project_name (brand), advertiser (competitor added
 *                                          via "Add Competitor Manually")
 *  - Competitor-generation               → project_name, competitors[] (project click, project
 *                                          generated without target countries)
 *  - Competitor-generation-with-country  → project_name, competitors[], country[] (project
 *                                          click, project generated with target countries)
 * The admin panel (admin_user_activity/keyword_Trend_ProjectController.js →
 * getProjectActivity) maps these methods to the competitor_added /
 * competitor_generation / competitor_generation_with_country types.
 */
async function userActivityProject(req, elastic, logger) {
  try {
    const data = req.body;

    if (!data.user_id) {
      return { code: 400, message: 'Missing required param: user_id' };
    }

    const plan = data.userSubscriptionType == 20 ? 'free' : 'paid';

    const parseArrayField = (val) => {
      if (!val || val === 'NA' || val === '') return 'NA';
      let arr;
      try { arr = typeof val === 'string' ? JSON.parse(val) : val; } catch { arr = null; }
      if (!Array.isArray(arr)) arr = String(val).split(',').map(s => s.trim());
      arr = arr.filter(v => v !== 'NA' && v !== '');
      return arr.length > 0 ? arr : 'NA';
    };

    const insertData = {
      'user.id':            data.user_id,
      'user.username':      data.name,
      'user.email':         data.email,
      network:              data.network,
      'user.type':          plan,
      userSubscriptionType: data.userSubscriptionType,
      dateTime:             nowTs(),
      date:                 nowDate(),
      // e.g. Competitor-added, Competitor-generation,
      // Competitor-generation-with-country, Dashboard, Delete-competitor …
      method:               data.method                                 ?? 'NA', // event name sent by the frontend
      brand:               data.brand                                  ?? 'NA',
      // Competitor-added: the competitor that was added.
      advertiser:           data.advertiser                             ?? 'NA', // single competitor (Competitor-added / comparison)
      // Competitor-generation(-with-country): the project's competitor list.
      competitors:         parseArrayField(data.competitors            ?? 'NA'), // JSON array string → stored as array
      exported_Competitors: parseArrayField(data.exported_Competitors   ?? 'NA'),
      member_name:          data.member_name                            ?? 'NA',
      member_email:         data.member_email                           ?? 'NA',
      delete_member_name:   data.delete_member_name                     ?? 'NA',
      delete_member_email:  data.delete_member_email                    ?? 'NA',
      // Brand/project the event belongs to (Competitor-added and
      // Competitor-generation events store the brand here, not in `brand`).
      project_name:         data.project_name                           ?? 'NA', // brand / project name
      dashboard_Advertisers: parseArrayField(data.dashboard_Advertisers ?? 'NA'),
      deleted_Advertisers:   parseArrayField(data.deleted_Advertisers   ?? 'NA'),
      monitoring_status:    data.monitoring_status                      ?? 'NA',
      competitor_platform:  data.competitor_platform                    ?? 'NA',
      // Target countries of the project (sent only for the
      // Competitor-generation-with-country project-click event). Stored as an
      // array like `competitors`; dropped by filterNA when not sent.
      country:               parseArrayField(data.country                ?? 'NA'), // new: target countries array (with-country only)
    };

    const cleaned = filterNA(insertData);
    if (Object.keys(cleaned).length > 0) {
      await indexActivity(elastic, cleaned);
    }

    return { code: 200, message: 'User_activity successfully inserted' };
  } catch (err) {
    logger.error('Error in userActivityProject', { error: err.message });
    return { code: 400, message: `error occurred in userActivityProject due to --- ${err.message}` };
  }
}

module.exports = { userActivity, userActivityData, userDetails, userActivityProject };
