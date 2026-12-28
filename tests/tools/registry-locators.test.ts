/**
 * @fileoverview Locators across generic reference projection, filtering and formatting.
 * @module tests/tools/registry-locators.test
 */

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getRegistryRecords } from '@/mcp-server/tools/definitions/get-registry-records.tool.js';
import { registryXmlUrl } from '@/services/registry/registry-store.js';
import { recordXml, registryXml } from '../fixtures/records-xml.js';
import { callTool, setupTools } from '../shared/tool-harness.js';
import { xmlResponse } from '../shared/upstream-harness.js';

const registry = 'example';
const call = (input: Record<string, unknown>) =>
  callTool(getRegistryRecords, { registry, ...input });

beforeEach(() => {
  vi.useFakeTimers();
  const table = (n: number) => `<xref type="rfc" data="rfc9980" table="${n}" label-format="bare"/>`;
  const body = recordXml(
    {
      value: '30',
      public: `${table(6)}, ${table(7)}`,
      secret: table(7),
      spec: '<xref type="draft" data="RFC-doc-01" page="42"/>',
    },
    '<xref type="rfc" data="rfc9980" section="5"/>',
  );
  const xml = registryXml({ id: registry, body });
  setupTools().serve({ [registryXmlUrl(registry)]: () => xmlResponse(xml) });
});

afterEach(() => {
  vi.useRealTimers();
});

it('indexes locator text, preserves direct references first and distinguishes tables', async () => {
  const out = await call({ contains: 'Table 7' });
  expect(out.structured.records).toMatchObject([
    {
      fields: { public: 'Table 6, Table 7', spec: 'draft-doc-01, Page 42' },
      references: [
        { id: 'RFC 9980', section: '5' },
        { id: 'RFC 9980', table: '6' },
        { id: 'RFC 9980', table: '7' },
        { id: 'draft-doc-01', page: '42' },
      ],
    },
  ]);
  for (const text of [
    'Table 6, Table 7',
    'RFC 9980 (rfc) Table 6',
    'RFC 9980 (rfc) Table 7',
    'draft-doc-01 (draft) Page 42',
  ])
    expect(out.text).toContain(text);
});

it('accepts prior and current cell spellings with the same search filter', async () => {
  for (const value of ['RFC 9980, RFC 9980', 'Table 6, Table 7']) {
    const out = await call({ field: 'public', value, contains: 'RFC 9980' });
    expect(out.structured.records).toMatchObject([{ value: '30' }]);
  }
});
