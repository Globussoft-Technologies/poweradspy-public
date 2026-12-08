import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { readMappings, fixMapping, parseArgs, safeNode } = require('../../../src/services/copyrightVerification/fixEsMapping.js');

// ES 6 shape; the configured name can be an alias of the real index google_ads_data
const fakeElastic = (doc) => ({
  client: { indices: { getMapping: vi.fn(async () => ({ google_ads_data: { mappings: { doc } } })) } },
  putMapping: vi.fn(async () => ({ acknowledged: true })),
});

describe('fixEsMapping', () => {
  beforeEach(() => { vi.spyOn(console, 'log').mockImplementation(() => {}); });
  afterEach(() => { vi.restoreAllMocks(); });

  it('reads typed (ES 6) and typeless (ES 7+) mappings', () => {
    const body = { dynamic: 'false', properties: { copyright_status: { type: 'byte' } } };
    expect(readMappings({ a: { mappings: { doc: body } } })[0]).toEqual({ index: 'a', type: 'doc', dynamic: 'false', field: { type: 'byte' } });
    expect(readMappings({ a: { mappings: body } })[0]).toMatchObject({ type: null, field: { type: 'byte' } });
    expect(readMappings({ a: { mappings: {} } })[0]).toMatchObject({ type: null, dynamic: 'true', field: null });
  });

  it('a dry run writes nothing', async () => {
    const elastic = fakeElastic({ dynamic: 'false', properties: {} });
    await fixMapping(elastic, 'google_ads_data_v2', false);
    expect(elastic.putMapping).not.toHaveBeenCalled();
  });

  it('adds the field to the real index behind an alias', async () => {
    const elastic = fakeElastic({ dynamic: 'false', properties: {} });
    await fixMapping(elastic, 'google_ads_data_v2', true);
    expect(elastic.putMapping).toHaveBeenCalledTimes(1);
    expect(elastic.putMapping).toHaveBeenCalledWith({ index: 'google_ads_data', type: 'doc', body: { properties: { copyright_status: { type: 'byte' } } } });
  });

  it('leaves an existing long mapping (facebook) alone', async () => {
    const elastic = fakeElastic({ properties: { copyright_status: { type: 'long' } } });
    await fixMapping(elastic, 'search_mix', true);
    expect(elastic.putMapping).not.toHaveBeenCalled();
  });

  it('changes nothing when the field exists but cannot be filtered', async () => {
    const elastic = fakeElastic({ properties: { copyright_status: { type: 'byte', index: false } } });
    await expect(fixMapping(elastic, 'google_ads_data_v2', true)).rejects.toThrow('cannot be filtered');
    expect(elastic.putMapping).not.toHaveBeenCalled();
  });

  it('refuses unknown names and options, and --apply without --networks', () => {
    expect(parseArgs(['--networks=google', '--apply'])).toEqual({ apply: true, selected: ['google'] });
    expect(() => parseArgs(['--networks=gogle'])).toThrow('unknown network');
    expect(() => parseArgs(['--aply'])).toThrow('unknown option');
    expect(() => parseArgs(['--apply'])).toThrow('--apply needs');
    expect(() => parseArgs(['--networks='])).toThrow('empty');
  });

  it('never prints ES credentials', () => {
    expect(safeNode('http://user:p@ss@es1:9200')).toBe('http://es1:9200');
    expect(safeNode(['http://u:p@a:9200', 'http://b:9200'])).toBe('http://a:9200, http://b:9200');
  });
});
