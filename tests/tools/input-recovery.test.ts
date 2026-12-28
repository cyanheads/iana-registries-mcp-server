/**
 * @fileoverview Alias resolution and format guidance through the tool contract.
 * @module tests/tools/input-recovery
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getRegistryRecords } from '@/mcp-server/tools/definitions/get-registry-records.tool.js';
import { getRfcStatus } from '@/mcp-server/tools/definitions/get-rfc-status.tool.js';
import { lookupHttpField } from '@/mcp-server/tools/definitions/lookup-http-field.tool.js';
import { lookupHttpStatus } from '@/mcp-server/tools/definitions/lookup-http-status.tool.js';
import { lookupLanguageTag } from '@/mcp-server/tools/definitions/lookup-language-tag.tool.js';
import { lookupMediaType } from '@/mcp-server/tools/definitions/lookup-media-type.tool.js';
import { lookupPen } from '@/mcp-server/tools/definitions/lookup-pen.tool.js';
import { lookupPort } from '@/mcp-server/tools/definitions/lookup-port.tool.js';
import { lookupUriScheme } from '@/mcp-server/tools/definitions/lookup-uri-scheme.tool.js';
import { searchRegistries } from '@/mcp-server/tools/definitions/search-registries.tool.js';
import { initIetfDocService } from '@/services/ietf/ietf-doc-service.js';
import { initMediaTemplateReader } from '@/services/media-template/media-template-reader.js';
import {
  LANGUAGE_REGISTRY_URL,
  PEN_URL,
  PROTOCOL_INDEX_URL,
  registryXmlUrl,
} from '@/services/registry/registry-store.js';
import { FIELDS_XML, SCHEMES_XML, STATUS_XML } from '../fixtures/http-registries.js';
import { related, rfcJson } from '../fixtures/ietf.js';
import { withLanguageRegistryRecords } from '../fixtures/language-registry.js';
import { LANGUAGE_TAGS_TEXT } from '../fixtures/language-tags.js';
import { MEDIA_XML, TEMPLATE_LABELLED } from '../fixtures/media-registry.js';
import { PEN_TEXT } from '../fixtures/pen.js';
import { PORTS_XML } from '../fixtures/port-registry.js';
import { searchIndexHtml } from '../fixtures/search-index.js';
import { callTool, setupTools } from '../shared/tool-harness.js';
import {
  htmlResponse,
  jsonResponse,
  textResponse,
  xmlResponse,
} from '../shared/upstream-harness.js';

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('input recovery', () => {
  it('accepts padded numeric strings and refuses unknown names before a fetch', async () => {
    const s = setupTools();
    s.serve({ [registryXmlUrl('http-status-codes')]: () => xmlResponse(STATUS_XML) });
    const typo = await callTool(lookupHttpStatus, { code: 200, typo: 'status' });
    expect(typo.text).toContain('typo');
    expect(typo.structured.error).toMatchObject({ data: { reason: 'invalid_arguments' } });
    expect(s.fetches()).toBe(0);
    const valid = await callTool(lookupHttpStatus, { code: ' 200 ', limit: '' });
    expect(valid.structured.found).toBe(true);
    expect(valid.text).toContain('OK');
  });

  it.each([
    [lookupPort, { serviceName: ' SSH ', protocol: 'TCP', next_offset: '0' }, 'Secure Shell'],
    [lookupPort, { query: 'ssh' }, 'Secure Shell'],
    [lookupMediaType, { mime_type: 'application/json' }, 'application/json'],
    [lookupMediaType, { mediaType: 'APPLICATION/JSON; charset=utf-8' }, 'application/json'],
    [lookupMediaType, { query: 'json', next_offset: 0 }, 'application/json'],
    [lookupHttpStatus, { status_code: '200' }, 'OK'],
    [lookupHttpStatus, { query: 'continue', next_offset: '0' }, 'Continue'],
    [lookupHttpField, { header: ' Accept: ' }, 'Accept'],
    [lookupHttpField, { query: 'cache', next_offset: 0 }, 'Cache-Status'],
    [lookupUriScheme, { query: 'Secure', next_offset: 0 }, 'https'],
    [lookupPen, { oid: '1.3.6.1.4.1.1' }, 'Example Networks'],
    [lookupPen, { number: 1 }, 'Example Networks'],
    [lookupPen, { query: 'networks', next_offset: 0 }, 'Example Networks'],
    [lookupPen, { keyword: 'networks' }, 'Example Networks'],
    [lookupLanguageTag, { language_tag: 'en' }, 'English'],
    [lookupLanguageTag, { query: 'English', next_offset: '0' }, 'English'],
    [lookupLanguageTag, { keyword: 'English' }, 'English'],
    [getRfcStatus, { id: 'RFC 9110; RFC 9111', next_ids_offset: '1' }, 'RFC 9111'],
  ] as const)('resolves $1 on both surfaces', async (tool, input, expected) => {
    const s = setupTools();
    initMediaTemplateReader({ client: s.client });
    initIetfDocService({ client: s.client });
    s.serve({
      [registryXmlUrl('service-names-port-numbers')]: () => xmlResponse(PORTS_XML),
      [registryXmlUrl('http-status-codes')]: () => xmlResponse(STATUS_XML),
      [registryXmlUrl('http-fields')]: () => xmlResponse(FIELDS_XML),
      [registryXmlUrl('uri-schemes')]: () => xmlResponse(SCHEMES_XML),
      [registryXmlUrl('media-types')]: () => xmlResponse(MEDIA_XML),
      'https://www.iana.org/assignments/media-types/application/json': () =>
        textResponse(TEMPLATE_LABELLED),
      [PEN_URL]: () => textResponse(PEN_TEXT),
      [LANGUAGE_REGISTRY_URL]: () => textResponse(withLanguageRegistryRecords(LANGUAGE_TAGS_TEXT)),
      'https://www.rfc-editor.org/rfc/rfc9111.json': () => jsonResponse(rfcJson(9111)),
    });
    s.serveWhere(
      (url) => url.hostname === 'datatracker.ietf.org',
      () => jsonResponse(related()),
    );
    const out = await callTool(tool, input);
    expect(out.isError, out.text).toBe(false);
    expect(JSON.stringify(out.structured)).toContain(expected);
    expect(out.text).toContain(expected);
  });

  it('passes search output names, filters and continuations into the record reader', async () => {
    const s = setupTools();
    s.serve({
      [PROTOCOL_INDEX_URL]: () =>
        htmlResponse(
          searchIndexHtml([{ href: '/assignments/http-fields#field-names', title: 'Field Names' }]),
        ),
      [registryXmlUrl('http-fields')]: () => xmlResponse(FIELDS_XML),
    });
    const search = await callTool(searchRegistries, { keyword: 'field names', nextOffset: '0' });
    expect(search.structured.registries).toMatchObject([
      { registry_id: 'http-fields', subregistry_id: 'field-names' },
    ]);
    const ids = { registry_id: 'http-fields', subregistryId: 'field-names' };
    const first = await callTool(getRegistryRecords, { ...ids, limit: 1 });
    expect(first.structured.next_cursor).toEqual(expect.any(String));
    const next = await callTool(getRegistryRecords, {
      ...ids,
      next_cursor: first.structured.next_cursor,
      limit: 1,
    });
    expect(next.structured.records).toMatchObject([{ value: 'Cache-Status' }]);
    expect(next.text).toContain('Cache-Status');
    for (const key of ['query', 'keyword']) {
      const out = await callTool(getRegistryRecords, { ...ids, [key]: 'cache' });
      expect(out.structured.records).toMatchObject([{ value: 'Cache-Status' }]);
      expect(out.text).toContain('Cache-Status');
    }
    expect(s.fetches()).toBe(2);
  });

  it.each([
    [
      lookupMediaType,
      { type: 'application/json', mime_type: 'application/json' },
      ['mime_type is an alias of type', 'send one of them'],
    ],
    [
      lookupMediaType,
      { mime_type: 'text/plain', media_type: 'application/json' },
      ['mime_type and media_type are aliases of type', 'send one of them'],
    ],
    [lookupPort, { service: 'ssh', protocol: 'quic' }, ['Validated protocol as transport', 'tcp']],
    [
      getRegistryRecords,
      { registry: 'http-fields', value_field: 'name' },
      ['Unknown key value_field'],
    ],
  ] as const)('explains conflicts and invalid values in $1', async (tool, input, words) => {
    const s = setupTools();
    const out = await callTool(tool, input);
    expect(out.structured.error).toMatchObject({ data: { reason: 'invalid_arguments' } });
    for (const word of words) {
      expect(out.structured.error).toMatchObject({
        data: { recovery: { hint: expect.stringContaining(word) } },
      });
      expect(out.text).toContain(word);
    }
    expect(s.fetches()).toBe(0);
  });

  it.each([
    [lookupMediaType, 'type', ['pdf', 9], 'application/pdf'],
    [lookupHttpField, 'name', ['a b', {}], 'Content-Type'],
    [lookupUriScheme, 'scheme', ['1bad', 12], 'https'],
    [lookupLanguageTag, 'tag', ['en--uk', 'a'.repeat(101), {}], 'zh-Hant-TW'],
    [lookupPort, 'port', ['443/tcp', -1, 65536, 1.5], '65535'],
    [lookupPort, 'service', ['ssh service', 'a'.repeat(16), false], 'https'],
    [lookupHttpStatus, 'code', ['OK', 99, 600, 101.5], '599'],
    [lookupHttpStatus, 'statusCode', ['OK'], '599'],
    [lookupPen, 'pen', ['bogus', -1], '4294967295'],
    [getRegistryRecords, 'registry', ['tls parameters', 'a'.repeat(201), {}], 'tls-parameters'],
    [getRegistryRecords, 'subregistry', ['some title', {}], 'tls-parameters-4'],
    [lookupPort, 'limit', [0, 1.2, 'abc', 1e20], 'whole number'],
    [lookupPort, 'offset', [-1, 'abc', 2.1], 'next_offset'],
    [getRfcStatus, 'ids_offset', [-1, 'abc', 2.1], 'next_ids_offset'],
  ] as const)('states the accepted form for $1', async (tool, key, values, hint) => {
    const s = setupTools();
    for (const value of values) {
      const context =
        tool === getRegistryRecords
          ? { registry: 'dns-parameters' }
          : tool === getRfcStatus
            ? { ids: '9110' }
            : {};
      const out = await callTool(tool, { ...context, [key]: value });
      expect(out.structured.error).toMatchObject({
        data: { reason: 'invalid_arguments', recovery: { hint: expect.stringContaining(hint) } },
      });
      expect(out.text).toContain(hint);
      expect(out.text).not.toContain('must match pattern');
    }
    expect(s.fetches()).toBe(0);
  });
});
