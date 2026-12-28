/**
 * @fileoverview Root-zone projection, exact names, list filters and failure handling.
 * @module tests/tools/lookup-tld
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { lookupTld } from '@/mcp-server/tools/definitions/lookup-tld.tool.js';
import { rootZone } from '../fixtures/root-zone.js';
import { describeFailureContract } from '../shared/failure-contract.js';
import { missingFromText } from '../shared/format-parity.js';
import { callTool, setupTools } from '../shared/tool-harness.js';
import { jsonResponse, textResponse } from '../shared/upstream-harness.js';

const file = 'https://data.iana.org/TLD/v1/tlds.json';
const call = (args: Record<string, unknown>) => callTool(lookupTld, args);
const boot = () => {
  const s = setupTools();
  s.serve({ [file]: () => jsonResponse(rootZone) });
  return s;
};

describe('iana_lookup_tld', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.each([
    ' .РФ ',
    'пример.рф.',
    'www。рф',
    '.XN--P1AI',
    'example.xn--p1ai',
    'xn--e1afmkfd.xn--p1ai',
  ])('normalizes %s to the same A-label', async (domain) => {
    boot();
    const out = await call({ domain });
    expect(out.structured).toMatchObject({
      mode: 'domain',
      found: true,
      totalCount: 1,
      tlds: [
        {
          name: 'xn--p1ai',
          ulabel: 'рф',
          iso3166_code: 'RU',
          annotations: { transliteration: 'rf', translation: 'Russian Federation' },
        },
      ],
    });
    expect(missingFromText(out.structured, out.text)).toEqual([]);
  });

  it('accepts an internationalized label before an ASCII TLD', async () => {
    boot();
    const out = await call({ domain: 'xn--e1afmkfd.io' });
    expect(out.structured.tlds).toMatchObject([{ name: 'io' }]);
    expect(out.text).toContain('### .io');
  });

  it('limits the public projection and shows each delegation field in text', async () => {
    const s = boot();
    const out = await call({ domain: 'www.IO.', offset: 7 });
    expect(out.structured).toMatchObject({
      source: { generated: '2026-12-24T19:19:03+00:00', stale: false, url: file },
      tlds: [
        {
          name: 'io',
          status: 'active',
          manager: { organization: 'Example Bureau' },
          events: { delegation: '1997-09' },
          nameservers: [{ name: 'ns.example.org', ipv4: ['192.0.2.1'], ipv6: ['2001:db8::1'] }],
          ds_records: [{ key_tag: 2345, algorithm: 13, digest_type: 2, digest: 'ab12cd34' }],
          registration_url: 'https://nic.example.org/',
          whois_server: 'whois.example.org',
          rdap_base_urls: ['https://rdap.example.org/'],
        },
      ],
    });
    expect(out.text).toContain('ignored');
    expect(missingFromText(out.structured, out.text)).toEqual([]);
    expect(JSON.stringify(out.result)).not.toMatch(/PRIVATE|contacts|admin@example|address_lines/);
    const reserved = await call({ domain: '.internal' });
    expect(reserved.structured).toMatchObject({
      found: true,
      tlds: [{ status: 'reserved', purpose: 'Private use', last_updated: null }],
    });
    expect(reserved.text).toContain('Private networks');
    expect(reserved.text).toContain('\\[Guide\\]');
    expect(JSON.stringify(reserved.result)).not.toContain('contact@example.org');
    expect((await call({ domain: '.an' })).structured).toMatchObject({
      found: true,
      tlds: [{ status: 'retired', events: { delegation: '1993', revocation: '2015-08-06' } }],
    });
    expect((await call({ domain: 'missing' })).structured).toMatchObject({
      found: false,
      tlds: [],
      notice: expect.stringContaining('root zone'),
    });
    expect(s.fetched()).toEqual([file]);
  });

  it('combines filters and keeps matches distinct from an exhausted page', async () => {
    boot();
    const args = {
      query: 'example',
      type: ' COUNTRY-CODE ',
      status: 'Active',
      domain: '  ',
      limit: '1',
    };
    const first = await call(args);
    expect(first.structured).toMatchObject({
      mode: 'list',
      totalCount: 2,
      next_offset: 1,
      truncated: true,
      tlds: [{ name: 'io' }],
    });
    const second = await call({ ...args, next_offset: first.structured.next_offset });
    expect(second.structured).toMatchObject({
      totalCount: 2,
      truncated: false,
      tlds: [{ name: 'xn--p1ai' }],
    });
    expect(second.text).toContain('Example Center');
    const last = await call({ ...args, offset: 2 });
    expect(last.structured).toMatchObject({ found: true, tlds: [], shown: 0 });
    expect(last.text).toContain('past');
    expect((await call({ ...args, status: 'retired' })).structured).toMatchObject({
      found: false,
      totalCount: 0,
      tlds: [],
    });
    expect((await call({ status: 'reserved' })).structured).toMatchObject({
      totalCount: 1,
      tlds: [{ name: 'internal' }],
    });
  });

  it.each([
    'https://example.io',
    'foo..io',
    '..io',
    'io..',
    'foo.io/path',
    'example%2Eio',
    'user@foo.io',
    '127.0.0.1',
    '[::1]',
    'xn--',
    'xn--a',
    'xn--a.io',
    'xn--a.xn--p1ai',
    '-bad.io',
    'abc-.io',
    `${'a'.repeat(64)}.io`,
    'a_.io',
    '.',
  ])('rejects %s without reading the file', async (domain) => {
    const s = boot();
    const out = await call({ domain });
    expect(out.structured.error).toMatchObject({ data: { reason: 'invalid_arguments' } });
    expect(out.text).toContain('example.com');
    expect(s.fetches()).toBe(0);
  });

  it.each([
    {},
    { domain: ' ', keyword: '' },
    { domain: 'io', keyword: 'Example' },
    { domain: 'io', status: 'active' },
    { domain: 'io', type: 'generic' },
  ])('requires exactly one mode', async (args) => {
    const s = boot();
    const out = await call(args);
    expect(out.structured.error).toMatchObject({ data: { reason: 'mode_required' } });
    expect(out.text).toContain('keyword');
    expect(s.fetches()).toBe(0);
  });
});

describeFailureContract({
  definition: lookupTld,
  input: { domain: 'io' },
  url: file,
  ok: () => jsonResponse(rootZone),
  reason: 'upstream_unreadable',
  recovery: 'The IANA root zone file could not be read. Retry iana_lookup_tld shortly.',
  unreadable: [
    { label: 'wrong content type', attempts: 1, response: () => textResponse('unavailable') },
    {
      label: 'broken JSON',
      attempts: 3,
      response: () => new Response('{', { headers: { 'content-type': 'application/json' } }),
    },
    {
      label: 'empty export',
      attempts: 3,
      response: () => jsonResponse({ ...rootZone, domains: [] }),
    },
    {
      label: 'unknown export version',
      attempts: 3,
      response: () => jsonResponse({ ...rootZone, meta: { ...rootZone.meta, specversion: 2 } }),
    },
    {
      label: 'duplicate TLD',
      attempts: 3,
      response: () =>
        jsonResponse({ ...rootZone, domains: [...rootZone.domains, rootZone.domains[0]] }),
    },
    {
      label: 'registration URL with credentials',
      attempts: 3,
      response: () =>
        jsonResponse({
          ...rootZone,
          domains: [{ ...rootZone.domains[0], registration_url: 'https://user@example.org/' }],
        }),
    },
    {
      label: 'incomplete record',
      attempts: 3,
      response: () =>
        jsonResponse({ ...rootZone, domains: [...rootZone.domains, { name: 'bad' }] }),
    },
  ],
});
