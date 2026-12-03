#!/usr/bin/env node
'use strict';

/**
 * Copy user_activities docs that are on the OLD ES 6.8 cluster but missing on the NEW
 * ES 9.5 cluster (6.8 → 9.5 only). One script: compare + copy + verify.
 *
 * Why this is safe:
 *   - user_activities is insert-only (userActivityController.indexActivity: elastic.index,
 *     auto _id, never updated), and every doc carries `dateTime` (epoch SECONDS).
 *   - Docs are written to 9.5 with the SAME _id as in 6.8 (bulk "index"), so re-running
 *     or overlapping windows never create duplicates. Nothing is ever deleted, and 6.8 is
 *     only read.
 *   - Standalone: plain HTTP (Node 18+ fetch), no app code, no cluster config change.
 *
 * What it does:
 *   1. Per-day doc counts on both clusters for the last --days days (6.8 vs 9.5).
 *      A POSITIVE difference = docs missing in 9.5. A negative one = docs only in 9.5
 *      (written there directly) — those are left alone.
 *   2. Start time: --since if given, otherwise auto-detected = first minute where 9.5 has
 *      fewer docs than 6.8, minus 1 hour. If nothing is missing it says so and stops.
 *   3. DRY RUN (default): prints what would be copied. --apply: copies in time chunks
 *      (resumable with --resume), then prints the per-day comparison again.
 *
 * Usage (from pas_node_api):
 *   node scripts/user_activity/sync-user-activities-es.js \
 *        --source=http://HOST:9208 --source-user=elastic \
 *        --target=http://HOST:9230 --target-user=elastic            # DRY RUN
 *   ... same + --apply                                              # copy
 *   ... same + --apply --resume                                     # continue
 *
 * Options:
 *   --source=url (6.8)  --target=url (9.5)            required
 *   --source-user / --target-user  basic auth; passwords from env SOURCE_ES_PASSWORD /
 *                                  TARGET_ES_PASSWORD
 *   --index=user_activities  --target-index=name (default = --index)
 *   --since=ts   override the auto-detected start   --until=ts (default: now)
 *       ts = "YYYY-MM-DD HH:mm:ss" / ISO (UTC unless it has a zone) or epoch seconds
 *   --days=30    how far back the comparison / auto-detection looks
 *   --chunk-hours=6  --batch=1000  --sleep-ms=200  --scroll=5m
 *   --apply  --resume  --out-dir=path (default: scripts/user_activity/out)
 */

const fs = require('fs');
const path = require('path');

// ── args ─────────────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
const flag = (n) => argv.includes(`--${n}`);
const opt = (n, d) => {
  const a = argv.find((x) => x.startsWith(`--${n}=`));
  return a ? a.slice(n.length + 3) : d;
};

function parseTs(v, name) {
  if (v === undefined) return undefined;
  if (/^\d{9,10}$/.test(v)) return Number(v);
  let s = v.trim().replace(' ', 'T');
  if (!/[zZ]|[+-]\d\d:?\d\d$/.test(s)) s += 'Z';
  const ms = Date.parse(s);
  if (!Number.isFinite(ms)) throw new Error(`Bad --${name}: "${v}"`);
  return Math.floor(ms / 1000);
}

const O = {
  source: (opt('source') || '').replace(/\/+$/, ''),
  target: (opt('target') || '').replace(/\/+$/, ''),
  sourceUser: opt('source-user'),
  targetUser: opt('target-user'),
  index: opt('index', 'user_activities'),
  targetIndex: opt('target-index'),
  since: parseTs(opt('since'), 'since'),
  until: parseTs(opt('until'), 'until') ?? Math.floor(Date.now() / 1000),
  days: Math.max(1, Number.parseInt(opt('days', 30), 10)),
  chunkSec: Math.max(1, Number(opt('chunk-hours', 6))) * 3600,
  batch: Math.max(1, Number.parseInt(opt('batch', 1000), 10)),
  sleepMs: Math.max(0, Number.parseInt(opt('sleep-ms', 200), 10)),
  scroll: opt('scroll', '5m'),
  apply: flag('apply'),
  resume: flag('resume'),
  outDir: opt('out-dir', path.join(__dirname, 'out')),
};
O.targetIndex = O.targetIndex || O.index;

if (!O.source || !O.target) {
  console.error('Required: --source=url(6.8) --target=url(9.5)   (see header of this file)');
  process.exit(1);
}
if (O.since !== undefined && O.since >= O.until) { console.error('--since must be before --until'); process.exit(1); }

const fmt = (s) => new Date(s * 1000).toISOString().replace('T', ' ').slice(0, 19);
const log = (...a) => console.log(`[${new Date().toISOString()}]`, ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pad = (v, n) => String(v).padStart(n);

// ── http ─────────────────────────────────────────────────────────────────────
function authHeader(user, envVar) {
  if (!user) return {};
  const pass = process.env[envVar];
  if (pass === undefined) throw new Error(`Set ${envVar} for user "${user}".`);
  return { Authorization: 'Basic ' + Buffer.from(`${user}:${pass}`).toString('base64') };
}
const SRC = { base: O.source, index: O.index, headers: authHeader(O.sourceUser, 'SOURCE_ES_PASSWORD'), name: '6.8' };
const TGT = { base: O.target, index: O.targetIndex, headers: authHeader(O.targetUser, 'TARGET_ES_PASSWORD'), name: '9.5' };
const idx = (c) => encodeURIComponent(c.index);

async function es(c, method, p, body, { ndjson = false, okStatus = [] } = {}) {
  for (let attempt = 1; ; attempt++) {
    let res;
    try {
      res = await fetch(c.base + p, {
        method,
        headers: {
          ...c.headers,
          ...(body !== undefined ? { 'Content-Type': ndjson ? 'application/x-ndjson' : 'application/json' } : {}),
        },
        body: body === undefined ? undefined : (ndjson ? body : JSON.stringify(body)),
      });
    } catch (e) {
      if (attempt >= 6) throw new Error(`${c.name} ${method} ${p}: ${e.message}`);
      log(`  ${c.name} network error (${e.message}), retry ${attempt}…`);
      await sleep(2000 * attempt);
      continue;
    }
    const text = await res.text();
    if ((res.status === 429 || res.status >= 502) && attempt < 6) {
      log(`  ${c.name} HTTP ${res.status}, backing off (retry ${attempt})…`);
      await sleep(5000 * attempt);
      continue;
    }
    if (!res.ok && !okStatus.includes(res.status)) {
      throw new Error(`${c.name} ${method} ${p} → HTTP ${res.status}: ${text.slice(0, 800)}`);
    }
    return { status: res.status, body: text ? JSON.parse(text) : {} };
  }
}

// ── dateTime queries (date field → numbers must be read as epoch seconds) ────
function findFieldMapping(obj) {
  if (!obj || typeof obj !== 'object') return null;
  if (obj.mapping && obj.mapping.dateTime) return obj.mapping.dateTime;
  for (const v of Object.values(obj)) { const f = findFieldMapping(v); if (f) return f; }
  return null;
}
async function initKind(c) {
  const m = findFieldMapping((await es(c, 'GET', `/${idx(c)}/_mapping/field/dateTime`)).body);
  if (!m) throw new Error(`${c.name}: field dateTime not mapped in ${c.index}`);
  c.kind = m.type;
}
function rangeQ(c, gte, lt) {
  const r = { gte, lt };
  if (c.kind === 'date' || c.kind === 'date_nanos') r.format = 'epoch_second';
  return { range: { dateTime: r } };
}
const count = async (c, query) => (await es(c, 'POST', `/${idx(c)}/_count`, { query })).body.count;
async function latestDoc(c, query) {
  const r = await es(c, 'POST', `/${idx(c)}/_search`, { size: 1, sort: [{ dateTime: 'desc' }], query, _source: ['dateTime'] });
  return r.body.hits.hits[0] || null;
}

// ── compare ──────────────────────────────────────────────────────────────────
async function compare(start, end, step) {
  const rows = [];
  for (let t = start; t < end; t += step) {
    const lt = Math.min(t + step, end);
    const [s, g] = await Promise.all([count(SRC, rangeQ(SRC, t, lt)), count(TGT, rangeQ(TGT, t, lt))]);
    rows.push({ t, lt, s, g, diff: s - g });
  }
  return rows;
}
function printRows(title, rows, width) {
  console.log(`\n${title}`);
  console.log(`  ${'from (UTC)'.padEnd(width)}  ${pad('6.8', 10)}  ${pad('9.5', 10)}  ${pad('6.8 - 9.5', 10)}`);
  for (const r of rows) {
    const mark = r.diff > 0 ? '   <-- missing in 9.5' : r.diff < 0 ? '   (only in 9.5, left alone)' : '';
    console.log(`  ${fmt(r.t).slice(0, width).padEnd(width)}  ${pad(r.s, 10)}  ${pad(r.g, 10)}  ${pad(r.diff, 10)}${mark}`);
  }
}
async function dailyComparison(title) {
  const dayEnd = Math.ceil(O.until / 86400) * 86400;
  const days = await compare(dayEnd - O.days * 86400, dayEnd, 86400);
  printRows(title, days, 10);
  return days;
}
/** First minute where 9.5 has fewer docs than 6.8, or null. */
async function findFirstMissing(days) {
  const firstDay = days.find((r) => r.diff > 0);
  if (!firstDay) return null;
  const hours = await compare(firstDay.t, firstDay.lt, 3600);
  const firstHour = hours.find((r) => r.diff > 0);
  if (!firstHour) return firstDay.t;
  const mins = await compare(firstHour.t, firstHour.lt, 60);
  const firstMin = mins.find((r) => r.diff > 0);
  return (firstMin || firstHour).t;
}

// ── copy one time chunk ──────────────────────────────────────────────────────
async function copyChunk(gte, lt, state, failFile) {
  let r = await es(SRC, 'POST', `/${idx(SRC)}/_search?scroll=${O.scroll}`, {
    size: O.batch, sort: ['_doc'], query: rangeQ(SRC, gte, lt),
  });
  let scrollId = r.body._scroll_id;
  let copied = 0;
  let failed = 0;
  try {
    for (;;) {
      const hits = r.body.hits.hits;
      if (!hits.length) break;
      const lines = [];
      for (const h of hits) {
        lines.push(JSON.stringify({ index: { _index: TGT.index, _id: h._id } }));
        lines.push(JSON.stringify(h._source));
      }
      const b = await es(TGT, 'POST', '/_bulk', lines.join('\n') + '\n', { ndjson: true });
      if (b.body.errors) {
        b.body.items.forEach((it, i) => {
          const res = it.index || it.create || {};
          if (res.error) {
            failed++;
            fs.appendFileSync(failFile, JSON.stringify({ _id: hits[i]._id, error: res.error, _source: hits[i]._source }) + '\n');
          } else copied++;
        });
      } else copied += hits.length;

      if (O.sleepMs) await sleep(O.sleepMs);
      r = await es(SRC, 'POST', '/_search/scroll', { scroll: O.scroll, scroll_id: scrollId });
      scrollId = r.body._scroll_id || scrollId;
    }
  } finally {
    await es(SRC, 'DELETE', '/_search/scroll', { scroll_id: [scrollId] }, { okStatus: [404] }).catch(() => {});
  }
  state.copied += copied;
  state.failed += failed;
  return { copied, failed };
}

// ── main ─────────────────────────────────────────────────────────────────────
(async () => {
  log(`Mode: ${O.apply ? 'APPLY (copies 6.8 → 9.5)' : 'DRY RUN (read only)'}`);
  log(`6.8: ${O.source}/${SRC.index}`);
  log(`9.5: ${O.target}/${TGT.index}`);

  const [srcInfo, tgtInfo] = await Promise.all([es(SRC, 'GET', '/'), es(TGT, 'GET', '/')]);
  log(`Versions: source ${srcInfo.body.version?.number}, target ${tgtInfo.body.version?.number}`);
  const tgtExists = await es(TGT, 'HEAD', `/${idx(TGT)}`, undefined, { okStatus: [404] });
  if (tgtExists.status === 404) {
    throw new Error(`Target index "${TGT.index}" does not exist on 9.5. Create it with the right mapping first — this script never creates indexes.`);
  }
  await Promise.all([initKind(SRC), initKind(TGT)]);

  const [sLast, gLast] = await Promise.all([latestDoc(SRC, { match_all: {} }), latestDoc(TGT, { match_all: {} })]);
  log(`Newest doc: 6.8 = ${sLast ? fmt(Number(sLast._source.dateTime)) : '-'}, 9.5 = ${gLast ? fmt(Number(gLast._source.dateTime)) : '-'} (UTC)`);

  // 1. compare
  const days = await dailyComparison(`Per day, last ${O.days} days (before copy)`);
  const missingDays = days.filter((r) => r.diff > 0);
  const missingTotal = missingDays.reduce((a, r) => a + r.diff, 0);

  // 2. start time
  let since = O.since;
  if (since === undefined) {
    const first = await findFirstMissing(days);
    if (first === null) {
      console.log('\n──────── RESULT ────────');
      console.log(`Nothing missing: every day in the last ${O.days} days has 9.5 >= 6.8. Nothing to copy.`);
      console.log('(if the gap may be older, re-run with a larger --days)');
      return;
    }
    since = first - 3600;
    console.log(`\nFirst doc missing in 9.5 at ${fmt(first)} UTC → start (1 hour margin): ${fmt(since)} UTC`);
  } else {
    console.log(`\nStart given by --since: ${fmt(since)} UTC`);
  }
  console.log(`Missing in 9.5 (sum of positive daily diffs): ${missingTotal} doc(s) on ${missingDays.length} day(s)`);

  const srcCount = await count(SRC, rangeQ(SRC, since, O.until));
  console.log(`6.8 docs from ${fmt(since)} to ${fmt(O.until)} UTC that will be (re)written to 9.5 with the same _id: ${srcCount}`);

  if (!O.apply) {
    console.log('\nDRY RUN done — nothing written. Re-run the same command with --apply to copy.');
    return;
  }
  if (!srcCount) { log('Nothing to copy.'); return; }

  // 3. copy
  fs.mkdirSync(O.outDir, { recursive: true });
  const stateFile = path.join(O.outDir, `sync-${O.index}-${since}.state.json`);
  const failFile = path.join(O.outDir, `sync-${O.index}-${since}.failed.ndjson`);
  const state = O.resume && fs.existsSync(stateFile)
    ? JSON.parse(fs.readFileSync(stateFile, 'utf8'))
    : { doneChunks: [], copied: 0, failed: 0 };
  if (O.resume) log(`Resume: ${state.doneChunks.length} chunks already done, ${state.copied} docs copied so far.`);

  for (let gte = since; gte < O.until; gte += O.chunkSec) {
    const lt = Math.min(gte + O.chunkSec, O.until);
    const key = `${gte}-${lt}`;
    if (state.doneChunks.includes(key)) continue;
    const { copied, failed } = await copyChunk(gte, lt, state, failFile);
    state.doneChunks.push(key);
    fs.writeFileSync(stateFile, JSON.stringify(state, null, 2));
    if (copied || failed) log(`Chunk ${fmt(gte)} → ${fmt(lt)}: copied ${copied}, failed ${failed} — total ${state.copied}/${srcCount}`);
  }

  // 4. verify
  await es(TGT, 'POST', `/${idx(TGT)}/_refresh`);
  const after = await dailyComparison(`Per day, last ${O.days} days (after copy)`);
  const stillMissing = after.filter((r) => r.diff > 0);
  console.log('\n──────── RESULT ────────');
  console.log(`Copied: ${state.copied}, failed: ${state.failed}${state.failed ? ` → see ${failFile}` : ''}`);
  console.log(stillMissing.length
    ? `CHECK: still missing in 9.5 on ${stillMissing.map((r) => fmt(r.t).slice(0, 10)).join(', ')} — 6.8 may still be receiving writes; re-run.`
    : 'OK: nothing missing — every 6.8 doc in this period is in 9.5. (Days marked "only in 9.5" are 9.5\'s own docs.)');
})().catch((e) => {
  console.error('FAILED:', e.message);
  process.exit(1);
});
