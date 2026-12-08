'use strict';

/**
 * Adds copyright_status to the Elasticsearch mapping where it is missing, so the library filter can hide ads with status 0 and 2.
 * Same as: PUT <index>/_mapping/<type> { "properties": { "copyright_status": { "type": "byte" } } }
 *
 * Why: an index with `dynamic: false` (google) stores an unmapped field but does not index it, so the filter matches nothing.
 * With `dynamic: true`, Elasticsearch maps the field by itself, so there is nothing to add (facebook has it as long).
 *
 *   node src/services/copyrightVerification/fixEsMapping.js                             # dry-run, every network
 *   node src/services/copyrightVerification/fixEsMapping.js --networks=google           # dry-run, one network
 *   node src/services/copyrightVerification/fixEsMapping.js --networks=google --apply   # add the field (--networks is required)
 *
 * The ES host and index come from the config/env of the machine it runs on (the same network config the API uses) and are printed:
 * check them in the dry-run before --apply. An alias is resolved to its real indices.
 *
 * Only the mapping changes: no document or status is written, and SQL is not used. Safe to run again. A mapped field cannot be removed
 * without building a new index. Documents already indexed become searchable by status only when they are next written.
 */

require('dotenv').config();
const networksConfig = require('../../config/networks');
const databaseManager = require('../../database/DatabaseManager');
const { NETWORKS } = require('./status');

const FIELD = 'copyright_status';
// Types the terms filter [0, 2] works on. Dynamic mapping makes it long.
const FILTERABLE = ['byte', 'short', 'integer', 'long', 'keyword'];

/** getMapping response -> one { index, type, dynamic, field } per real index. ES 6 nests the mapping under its type; ES 7+ does not. */
function readMappings(response) {
  return Object.entries(response || {}).map(([index, value]) => {
    const mappings = value?.mappings || {};
    const typeless = !Object.keys(mappings).length || 'properties' in mappings || 'dynamic' in mappings;
    const type = typeless ? null : Object.keys(mappings).find((name) => name !== '_default_');
    const root = type ? mappings[type] : mappings;
    return { index, type, dynamic: String(root?.dynamic ?? true), field: root?.properties?.[FIELD] || null };
  });
}

/** Every index is checked before any is changed. An existing field is never changed; one that cannot be filtered is an error. */
async function fixMapping(elastic, index, apply) {
  const res = await elastic.client.indices.getMapping({ index });
  const found = readMappings(res?.body || res);
  if (!found.length) throw new Error(`no mapping found for ${index}`);
  const bad = found.filter((m) => m.field && (!FILTERABLE.includes(m.field.type) || m.field.index === false));
  if (bad.length) {
    throw new Error(`${bad.map((m) => `${m.index}: ${JSON.stringify(m.field)}`).join('; ')} cannot be filtered and cannot be changed in place; nothing changed`);
  }
  for (const m of found) {
    if (m.field) { console.log(`  ok        ${m.index}: ${FIELD} is ${m.field.type} (dynamic: ${m.dynamic})`); continue; }
    console.log(`  ${apply ? 'apply' : 'would'}     ${m.index}: add ${FIELD} as byte (dynamic: ${m.dynamic})`);
    if (apply) {
      await elastic.putMapping({ index: m.index, ...(m.type ? { type: m.type } : {}), body: { properties: { [FIELD]: { type: 'byte' } } } });
    }
  }
}

/** The ES address without any user:password in it. */
const safeNode = (node) => [].concat(node || []).join(', ').replace(/\/\/[^/\s]*@/g, '//');

/** Unknown names are an error, so a typo is never silently skipped. --apply needs an explicit list: a mapping cannot be undone. */
function parseArgs(argv) {
  const unknown = argv.filter((a) => a !== '--apply' && !a.startsWith('--networks='));
  if (unknown.length) throw new Error(`unknown option: ${unknown.join(' ')}`);
  const apply = argv.includes('--apply');
  const list = argv.find((a) => a.startsWith('--networks='));
  const names = list ? [...new Set(list.slice('--networks='.length).split(',').map((n) => n.trim()).filter(Boolean))] : null;
  if (names && !names.length) throw new Error('--networks is empty');
  const bad = (names || []).filter((n) => !Object.hasOwn(NETWORKS, n));
  if (bad.length) throw new Error(`unknown network: ${bad.join(', ')} (use: ${Object.keys(NETWORKS).join(', ')})`);
  if (apply && !names) throw new Error('--apply needs --networks=..., for example --networks=google');
  return { apply, selected: names || Object.keys(NETWORKS) };
}

async function main() {
  const { apply, selected } = parseArgs(process.argv.slice(2));
  console.log(`Mode: ${apply ? 'APPLY' : 'DRY RUN'}`);
  // Connect to Elasticsearch only; SQL is not needed.
  const scoped = {};
  for (const n of selected) {
    const elastic = networksConfig[n]?.database?.elastic;
    if (elastic) scoped[n] = { enabled: true, database: { elastic: { ...elastic, enabled: true } } };
  }
  await databaseManager.connectAll(scoped);
  let failures = 0;
  for (const network of selected) {
    console.log(`\n${network}`);
    const elastic = databaseManager.getElastic(network);
    if (!elastic) { console.log('  FAIL      ES not connected'); failures += 1; continue; }
    const index = elastic.indexName || NETWORKS[network][2];
    console.log(`  ES        ${safeNode(scoped[network].database.elastic.node)} / ${index} (version ${elastic.esMajor})`);
    try { await fixMapping(elastic, index, apply); }
    catch (error) { console.log(`  FAIL      ${error.message}`); failures += 1; }
  }
  console.log(apply
    ? '\nFinished. Run again without --apply: every mapping should say ok.'
    : '\nDry-run only: nothing was changed. Re-run with --networks=... --apply to add the field.');
  return failures ? 1 : 0;
}

if (require.main === module) {
  main()
    .then(async (code) => { await databaseManager.disconnectAll().catch(() => {}); process.exit(code); })
    .catch(async (error) => { console.error('[copyright-es-mapping] FATAL', error.message); await databaseManager.disconnectAll().catch(() => {}); process.exit(1); });
}

module.exports = { readMappings, fixMapping, parseArgs, safeNode };
