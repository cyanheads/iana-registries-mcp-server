/** @fileoverview Registry discovery, date cutoffs and recovery through the XML and tool contracts. */
import { z } from '@cyanheads/mcp-ts-core';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getRegistryRecords } from '@/mcp-server/tools/definitions/get-registry-records.tool.js';
import { PROTOCOL_INDEX_URL, registryXmlUrl } from '@/services/registry/registry-store.js';
import { searchIndexHtml } from '../fixtures/search-index.js';
import { callTool, setupTools } from '../shared/tool-harness.js';
import { htmlResponse, statusResponse, xmlResponse } from '../shared/upstream-harness.js';

const document = `<registry id="sample"><title>Root</title>
<record><value>15</value><date>2025-01</date></record>
<registry id="dns"><title>Types</title>
<record date="2020-01" updated="2026-02-01"><value>28</value><type>AAAA</type><name>common text</name></record>
<record updated="bad" date="2026-02"><value>1</value><type>A</type><name>common</name></record>
<record><value>3</value><registration_date>2026-02-29</registration_date></record>
<record><value>4</value><registration_date>2026-01-31</registration_date></record>
<record><value>5</value><date>2026-02</date><registration_date>2026-04-01</registration_date></record>
</registry>
<registry id="range"><title>Range</title>
<record date="2026-01-02"><number>10-20</number><name>range</name></record>
<record date="2010-01-02"><number>30</number><name>15</name></record>
</registry></registry>`;
function serve(xml = document) {
  const s = setupTools();
  s.serve({ [registryXmlUrl('sample')]: () => xmlResponse(xml) });
  return s;
}
const call = (filters: Record<string, unknown>) =>
  callTool(getRegistryRecords, { registry: 'sample', ...filters });
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it('lists direct and alternate hits separately, with source counts and both surfaces intact', async () => {
  serve();
  const out = await call({ value: '15' });
  expect(out.structured).toMatchObject({
    records: [],
    shown: 0,
    totalCount: 0,
    subregistries: [
      { id: 'sample', record_count: 1, match_count: 1 },
      { id: 'range', record_count: 2, match_count: 0 },
    ],
  });
  expect(out.text).toContain('1 match');
  expect(out.text).toContain('0 matches');
  expect(out.text).toContain('Column name (1 row)');
  expect(out.structured.notice).toContain('1 table omitted');
  const dated = await call({ value: '15', changed_since: '2026-01-01' });
  expect(dated.structured).toMatchObject({
    subregistry_id: 'range',
    records: [{ value: '10-20' }],
  });
  expect(dated.text).not.toContain('Column name');
  const both = await call({ value: '15', changed_since: '2025-01-01' });
  expect(both.structured.subregistries).toMatchObject([
    { id: 'sample', match_count: 1 },
    { id: 'range', match_count: 1 },
  ]);
  const root = await call({ value: '15', field: 'value' });
  expect(root.structured.records).toMatchObject([{ value: '15' }]);
  expect(root.structured.subregistry_id).toBeUndefined();
});
it('distinguishes a holder, explicit field, unknown column, token-only and empty matches', async () => {
  serve();
  const holder = await call({ value: 'AAAA' });
  expect(holder.structured.subregistries).toMatchObject([{ id: 'dns', match_count: 0 }]);
  expect(holder.text).toContain('Column type (1 row)');
  const direct = await call({
    value: 'AAAA',
    field: 'TYPE',
    contains: 'common',
    changed_since: '2026-02-01',
  });
  expect(direct.structured.records).toMatchObject([{ value: '28' }]);
  const unknown = await call({ value: 'AAAA', field: 'bad' });
  expect(unknown.structured.error).toMatchObject({
    data: { reason: 'unknown_field', columns: expect.arrayContaining(['type', 'number']) },
  });
  expect(unknown.text).toContain('number');
  for (const input of [
    { value: 'text' },
    { contains: 'missing' },
    { changed_since: '2999-01-01' },
  ]) {
    const miss = await call(input);
    expect(miss.structured.subregistries).toHaveLength(3);
    expect(miss.text).toContain('No record');
  }
});
it('distinguishes stamp precedence, invalid dates, fallback dates and missing dates', async () => {
  serve();
  const args = { subregistry: 'dns' };
  const page = await call({ ...args, changed_since: ' 2026-02-01 ' });
  expect(page.structured).toMatchObject({
    totalCount: 3,
    records: [{ value: '28' }, { value: '1', registered: '2026-02' }, { value: '5' }],
  });
  expect(page.text).toContain('1 undated');
  expect(page.structured.notice).toContain('removed records');
  const empty = await call({ ...args, changed_since: '2026-02-02' });
  expect(empty.structured.totalCount).toBe(0);
  expect(empty.text).toContain('on or after 2026-02-02');
  expect((await call({ ...args, changed_since: '2026-01-31' })).structured.totalCount).toBe(4);
  expect((await call({ ...args, changed_since: ' ' })).structured.totalCount).toBe(5);
  const auto = await call({ changed_since: '2026-02-01' });
  expect(auto.structured.subregistry_id).toBe('dns');
  const multi = await call({ changed_since: '2026-01-01' });
  expect(multi.structured.subregistries).toMatchObject([
    { id: 'dns', match_count: 4 },
    { id: 'range', match_count: 1 },
  ]);
  const invalid = await call({ changed_since: '2026-02-30' });
  expect(invalid.text).toContain('YYYY-MM-DD');
});
it('advertises blank, padded and valid calendar dates without restrictive format metadata', () => {
  const spec = z.toJSONSchema(getRegistryRecords.input, { io: 'input' }).properties?.changed_since;
  if (!spec || typeof spec === 'boolean' || !spec.pattern) throw Error('Missing date pattern');
  expect(spec.format).toBeUndefined();
  const pattern = new RegExp(spec.pattern);
  for (const date of ['', '  ', ' 2024-02-29 ', '2026-03-31'])
    expect(pattern.test(date)).toBe(true);
  for (const date of ['2026-02-29', '2024-02', '2024-03-32'])
    expect(pattern.test(date)).toBe(false);
});
it('binds the ranked page to the winning table and cutoff across refreshes', async () => {
  serve();
  const args = { contains: 'common', limit: 1 };
  const cut = { ...args, changed_since: '2026-01-01' };
  const first = await call(cut);
  expect(first.structured).toMatchObject({ totalCount: 2, records: [{ value: '1' }] });
  const cursor = first.structured.next_cursor;
  const next = await call({ ...cut, cursor });
  expect(next.structured).toMatchObject({ offset: 1, records: [{ value: '28' }] });
  const plain = await call(args);
  for (const retry of [
    { ...args, cursor },
    { ...cut, cursor, changed_since: '2025-01-01' },
    { ...cut, cursor: plain.structured.next_cursor },
  ]) {
    expect((await call(retry)).structured.error).toMatchObject({
      data: { reason: 'cursor_mismatch' },
    });
  }
  serve(document.replace('id="dns"', 'id="other"'));
  expect((await call({ ...cut, cursor })).structured.error).toMatchObject({
    data: { reason: 'cursor_mismatch' },
  });
  serve(document.replace('>range<', '>common<'));
  expect((await call({ ...cut, cursor })).structured.error).toMatchObject({
    data: { reason: 'cursor_mismatch' },
  });
});
it('suggests every distinct parent in IANA casing on cold and cached misses', async () => {
  const s = setupTools();
  const html = searchIndexHtml(
    ['One', 'Two', 'One'].map((id) => ({ title: id, href: `/assignments/${id}#Result-Codes` })),
  );
  s.serve({
    [PROTOCOL_INDEX_URL]: () => htmlResponse(html),
    [registryXmlUrl('result-codes')]: () => statusResponse(404),
  });
  for (const attempt of [1, 2]) {
    const out = await call({ registry: 'result-codes' });
    expect(out.structured.error).toMatchObject({
      data: { reason: 'unknown_registry', recovery: { hint: expect.stringContaining('Two') } },
    });
    expect(out.text.match(/Result-Codes/g)).toHaveLength(2);
    expect(out.text).toContain('One');
    expect(s.fetches(), String(attempt)).toBe(2);
  }
});
it.each([
  ['asn', 'as-numbers-1', 'as-numbers-2'],
  ['ipv4', 'ipv4-address-space', 'value'],
  ['ipv6', 'ipv6-unicast-address-assignments', 'value'],
  ['object-tags', 'rdap-provider-object-tags', 'url'],
  ['dns', 'iana_lookup_tld', 'domain'],
])('retains the file and points rdap-%s to the working lookup', async (id, lookup, key) => {
  const registry = `rdap-${id}`;
  const url = `https://data.iana.org/rdap/${id}.json`;
  const s = setupTools();
  s.serve({
    [registryXmlUrl(registry)]: () =>
      xmlResponse(
        `<registry id="${registry}"><title>RDAP</title><file type="json">${url}</file></registry>`,
      ),
  });
  const out = await call({ registry });
  expect(out.structured.error).toMatchObject({
    data: {
      reason: 'non_xml_registry',
      file: url,
      recovery: { hint: expect.stringContaining(lookup) },
    },
  });
  expect(out.text).toContain(key);
  expect(out.text).toContain(url);
  expect(s.fetches()).toBe(1);
});
