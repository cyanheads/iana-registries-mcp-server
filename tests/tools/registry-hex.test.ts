/**
 * @fileoverview Column-specific radix and alternate-field recovery for registry records.
 * @module tests/tools/registry-hex.test
 */

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getRegistryRecords } from '@/mcp-server/tools/definitions/get-registry-records.tool.js';
import { registryXmlUrl } from '@/services/registry/registry-store.js';
import { recordXml, registryXml, subregistryXml } from '../fixtures/records-xml.js';
import { callTool, setupTools } from '../shared/tool-harness.js';
import { xmlResponse } from '../shared/upstream-harness.js';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

function serve(registry: string, table: string, records: string) {
  const body = registry === table ? records : subregistryXml(table, records);
  const xml = registryXml({ id: registry, body });
  setupTools().serve({ [registryXmlUrl(registry)]: () => xmlResponse(xml) });
  return (value: string, options: Record<string, unknown> = {}) =>
    callTool(getRegistryRecords, { registry, value, ...options });
}

it('keeps decimal meaning in an unrelated codepoint column and in decimal PPP tables', async () => {
  const other = serve('example', 'example', recordXml({ codepoint: '183' }));
  expect((await other('0x00B7')).structured.records).toMatchObject([{ value: '183' }]);
  expect((await other('U+00B7')).structured.records).toEqual([]);
  const ppp = serve('ppp-numbers', 'ppp-numbers-3', recordXml({ value: '10' }));
  expect((await ppp('0x0A')).structured.records).toMatchObject([{ value: '10' }]);
});

it.each([
  ['idna-tables-12.0.0', 'idna-tables-properties'],
  ['idna-tables-5.2.0', 'idna-tables-5.2.0-properties'],
  ['precis-tables-6.3.0', 'precis-tables-6.3.0'],
])('matches Unicode points in %s without decimal fallthrough', async (registry, table) => {
  const call = serve(
    registry,
    table,
    recordXml({ codepoint: '003A-0060' }) +
      recordXml({ codepoint: '00B7', property: 'CONTEXTO' }) +
      recordXml({ codepoint: '0183', property: 'PVALID' }) +
      recordXml({ codepoint: 'EFFFE-10FFFF' }),
  );
  for (const value of ['0x00B7', 'U+00b7', '00B7']) {
    const out = await call(value, { contains: 'contexto' });
    expect(out.structured.records).toMatchObject([{ value: '00B7' }]);
    expect(out.text).toContain('CONTEXTO');
  }
  expect((await call('0041')).structured.records).toMatchObject([{ value: '003A-0060' }]);
  expect((await call('10FFFF')).structured.records).toMatchObject([{ value: 'EFFFE-10FFFF' }]);
  expect((await call('183')).structured.records).toEqual([]);
});

it('points to the IDNA contextual field without switching columns', async () => {
  const call = serve(
    'idna-tables-6.0.0',
    'idna-tables-6.0.0-context',
    recordXml({ description: 'Digits', codepoint: '06F0-06F9' }),
  );
  const out = await call('U+06F1');
  expect(out.structured.records).toEqual([]);
  expect(out.structured.notice).toContain('codepoint (1 row)');
  expect(out.text).toContain('codepoint (1 row)');
  expect((await call('U+06F1', { field: 'CodePoint' })).structured.records).toMatchObject([
    { value: 'Digits' },
  ]);
});

it.each([
  ['ieee-802-numbers-2', 'value', '000020', '000020'],
  ['ppp-numbers-20', 'value', '0235', '0235'],
  ['ppp-numbers-23', 'value', '0D', '0D'],
  ['ppp-numbers-26', 'value', 'CF0005', 'CF0004-CFFFFF'],
  ['ppp-numbers-29', 'value', '002D', '002d'],
  ['ppp-numbers-30', 'value', '004F', '004f'],
  ['socks-methods-1', 'hex', '0B', '0B-7F'],
  ['x25-type-numbers-1', 'cud', 'C5', 'C5'],
  ['ethernet-numbers-6', 'hex', 'FFFF', 'FFFF'],
  ['sigcomp-namespace-1', 'hex', 'FF', '03-FFFF'],
])('matches the bare hex column of %s', async (table, field, point, cell) => {
  const call = serve(table.slice(0, table.lastIndexOf('-')), table, recordXml({ [field]: cell }));
  const out = await call(`0x${point}`, { field });
  expect(out.structured.records).toMatchObject([{ value: cell }]);
  expect(out.text).toContain(cell);
});

it('does not alias PPP 0x003D to 0061 or interpret short bare queries as hex', async () => {
  const call = serve('ppp-numbers', 'ppp-numbers-29', recordXml({ value: '0061' }));
  expect((await call('0x003D')).structured.records).toEqual([]);
  expect((await call('97')).structured.records).toEqual([]);
});
