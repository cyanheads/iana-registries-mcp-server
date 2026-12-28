/**
 * @fileoverview Tests for `searchWords`, the token-search input shared by every
 * keyword-style tool parameter, and `offsetInput`, the page offset of the list
 * modes.
 */

import { z } from '@cyanheads/mcp-ts-core';
import { describe, expect, it, vi } from 'vitest';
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
import { limitInput, offsetInput, searchWords } from '@/mcp-server/tools/shared/schemas.js';

describe('legacy normalization', () => {
  it('trims registry arguments before checking lengths and ignores blank filters', () => {
    expect(
      getRegistryRecords.input.parse({
        registry: ' https://www.iana.org/assignments/tls-parameters/#tls-parameters-4 ',
        subregistry: ' ',
        contains: '',
        value: ' 0x1301 ',
        field: ' value ',
        cursor: ' '.repeat(1001),
      }),
    ).toMatchObject({
      registry: 'https://www.iana.org/assignments/tls-parameters/#tls-parameters-4',
      subregistry: undefined,
      contains: undefined,
      value: '0x1301',
      field: 'value',
      cursor: undefined,
    });
    expect(searchRegistries.input.parse({ query: `${' '.repeat(100)}tls` }).query).toBe('tls');
    expect(getRegistryRecords.input.safeParse({ registry: ' ' }).success).toBe(false);
    expect(searchRegistries.input.safeParse({ query: ' ' }).success).toBe(false);
  });

  it('normalizes the raw lookup forms before handlers run', () => {
    expect(lookupLanguageTag.input.parse({ tag: ' en_US ' }).tag).toBe('en-US');
    expect(lookupMediaType.input.parse({ type: ' Application/JSON; charset=utf-8 ' }).type).toBe(
      'application/json',
    );
    expect(lookupHttpField.input.parse({ name: ' Retry-After: ' }).name).toBe('Retry-After');
    expect(
      lookupUriScheme.input.parse({ scheme: ' HTTPS:// ', status: ' PERMANENT ' }),
    ).toMatchObject({ scheme: 'https', status: 'permanent' });
    expect(lookupHttpStatus.input.parse({ code: ' 429 ', keyword: '  ' })).toMatchObject({
      code: 429,
      keyword: undefined,
    });
    expect(getRfcStatus.input.parse({ ids: 'RFC 9110; RFC 9111', ids_offset: '1' })).toEqual({
      ids: ['RFC 9110', 'RFC 9111'],
      ids_offset: 1,
    });
    expect(getRfcStatus.input.parse({ ids: [' RFC 9110 ', '', 'RFC 9111'] }).ids).toEqual([
      'RFC 9110',
      'RFC 9111',
    ]);
  });
});

describe('advertised raw inputs', () => {
  it('advertises the registry grammar and trimmed bounds, including optional blanks', () => {
    const records = z.toJSONSchema(getRegistryRecords.input, { io: 'input' });
    const search = z.toJSONSchema(searchRegistries.input, { io: 'input' });
    expect(records.required).toEqual(['registry']);
    expect(search.required).toEqual(['query']);
    const url = 'https://iana.org/assignments/tls-parameters/'.padEnd(200, 'x');
    for (const [key, accepted, rejected] of [
      [
        'registry',
        [' tls-parameters ', ' _6tisch ', ` ${url} `],
        ['', '  ', `${url}x`, 'https://iana.org.evil/assignments/tls'],
      ],
      [
        'subregistry',
        ['', '  ', ' tls-parameters-4 ', ` ${'x'.repeat(100)} `],
        [' a b ', 'x'.repeat(101)],
      ],
      ['contains', ['', ' ', ' 漢字 ', ` ${'x'.repeat(100)} `], [' a ', 'x'.repeat(101)]],
      ['value', [' ', ' x ', ` ${'x'.repeat(100)} `], ['x'.repeat(101)]],
      ['field', ['', ' x ', ` ${'x'.repeat(100)} `], ['x'.repeat(101)]],
      ['cursor', [' '.repeat(1001), ` ${'x'.repeat(1000)} `], ['x'.repeat(1001)]],
      ['query', [' 漢字 ', ` ${'x'.repeat(100)} `], [' ', ' x ', 'x'.repeat(101)]],
    ] as const) {
      const schema = (key === 'query' ? search : records).properties?.[key];
      if (!schema || typeof schema === 'boolean' || !schema.pattern)
        throw new Error(`Missing pattern for ${key}`);
      expect(schema.minLength).toBeUndefined();
      expect(schema.maxLength).toBeUndefined();
      const pattern = new RegExp(schema.pattern);
      for (const value of accepted) expect(value, key).toMatch(pattern);
      for (const value of rejected) expect(value, key).not.toMatch(pattern);
    }
  });

  it('offers integer PENs alongside the OID grammar', () => {
    const pen = z.toJSONSchema(lookupPen.input, { io: 'input' }).properties?.pen;
    expect(pen).toMatchObject({
      anyOf: expect.arrayContaining([
        { type: 'integer', minimum: 0, maximum: 4294967295 },
        { type: 'string', pattern: expect.any(String) },
      ]),
    });
    expect(pen).not.toHaveProperty('type');
  });

  it.each([
    [lookupLanguageTag.input, 'tag', ' en_US '],
    [lookupMediaType.input, 'type', ' Application/JSON; charset=utf-8 '],
    [lookupHttpField.input, 'name', ' Retry-After: '],
    [lookupUriScheme.input, 'scheme', ' HTTPS:// '],
  ] as const)('advertises its normalized lookup form for %s %s %s', (input, field, value) => {
    const schema = z.toJSONSchema(input, { io: 'input' }).properties?.[field];
    expect(schema).toMatchObject({ type: 'string', pattern: expect.any(String) });
    if (typeof schema === 'object' && typeof schema.pattern === 'string')
      expect(new RegExp(schema.pattern).test(value)).toBe(true);
  });

  it('advertises integer or string codes, limits and offsets', () => {
    const status = z.toJSONSchema(lookupHttpStatus.input, { io: 'input' }).properties;
    for (const field of ['code', 'limit', 'offset']) {
      expect(status?.[field]).toMatchObject({
        anyOf: expect.arrayContaining([
          expect.objectContaining({ type: 'integer' }),
          expect.objectContaining({ type: 'string', pattern: expect.any(String) }),
        ]),
      });
    }
  });

  it('explains that the language limit applies only to description matches', () => {
    const properties = z.toJSONSchema(lookupLanguageTag.input, { io: 'input' }).properties;
    expect(properties?.limit).toMatchObject({
      description: expect.stringMatching(
        /description matches.*Tag mode always returns every part of the tag/,
      ),
    });
  });

  it('advertises RFC strings alongside arrays, and closed enums in lowercase', () => {
    const rfc = z.toJSONSchema(getRfcStatus.input, { io: 'input' }).properties;
    expect(rfc?.ids).toMatchObject({
      anyOf: expect.arrayContaining([
        expect.objectContaining({
          type: 'array',
          minItems: 1,
          items: expect.objectContaining({
            type: 'string',
            description: expect.stringMatching(
              /RFC DOI.*sections are ignored.*query and fragment.*200-character/,
            ),
          }),
        }),
        expect.objectContaining({ type: 'string' }),
      ]),
    });
    expect(rfc?.ids_offset).toMatchObject({
      anyOf: expect.arrayContaining([
        expect.objectContaining({ type: 'integer' }),
        expect.objectContaining({ type: 'string' }),
      ]),
    });
    const uri = z.toJSONSchema(lookupUriScheme.input, { io: 'input' }).properties;
    expect(uri?.status).toMatchObject({ enum: ['permanent', 'provisional', 'historical'] });
    const ports = z.toJSONSchema(lookupPort.input, { io: 'input' }).properties;
    expect(ports?.port).toMatchObject({
      minimum: 0,
      maximum: 65535,
      anyOf: expect.arrayContaining([
        expect.objectContaining({ type: 'integer' }),
        expect.objectContaining({ type: 'string' }),
      ]),
    });
    expect(ports?.transport).toMatchObject({ enum: ['tcp', 'udp', 'sctp', 'dccp'] });
  });
});

describe('schema and clamp switches', () => {
  it.each(['true', 'false'])(
    'normalizes integer PENs directly with schema widening %s',
    async (widen) => {
      vi.resetModules();
      vi.stubEnv('IANA_WIDEN_INPUT_SCHEMAS', widen);
      try {
        const { lookupPen: pen } = await import(
          '@/mcp-server/tools/definitions/lookup-pen.tool.js'
        );
        for (const number of [0, 2636, 4294967295]) {
          expect(pen.input.parse({ pen: number, organization: ' ', limit: '1' })).toMatchObject({
            pen: String(number),
            limit: 1,
          });
        }
        for (const invalid of [false, null, -1, 1.5, 4294967296, 1e21]) {
          expect(pen.input.safeParse({ pen: invalid }).success).toBe(false);
        }
        if (widen === 'false') {
          const { getRegistryRecords: records } = await import(
            '@/mcp-server/tools/definitions/get-registry-records.tool.js'
          );
          const { searchRegistries: search } = await import(
            '@/mcp-server/tools/definitions/search-registries.tool.js'
          );
          const strictPen = z.toJSONSchema(pen.input, { io: 'input' }).properties?.pen;
          expect(strictPen).toMatchObject({ type: 'string', pattern: expect.any(String) });
          expect(strictPen).not.toHaveProperty('anyOf');
          const fields = z.toJSONSchema(records.input, { io: 'input' }).properties;
          expect(fields).toMatchObject({
            registry: { maxLength: 200, pattern: expect.any(String) },
            subregistry: { pattern: '^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$' },
            contains: { minLength: 2, maxLength: 100 },
            value: { maxLength: 100 },
            field: { maxLength: 100 },
            cursor: { maxLength: 1000 },
          });
          expect(z.toJSONSchema(search.input, { io: 'input' }).properties?.query).toMatchObject({
            minLength: 2,
            maxLength: 100,
          });
        }
      } finally {
        vi.unstubAllEnvs();
        vi.resetModules();
      }
    },
  );

  it.each([
    ['false', 'true', 100, true],
    ['false', 'false', 100, false],
    ['true', 'false', undefined, false],
  ] as const)(
    'applies IANA_CLAMP_LIMITS=%s and IANA_WIDEN_INPUT_SCHEMAS=%s independently',
    async (clamp, widen, maximum, union) => {
      vi.resetModules();
      vi.stubEnv('IANA_CLAMP_LIMITS', clamp);
      vi.stubEnv('IANA_WIDEN_INPUT_SCHEMAS', widen);
      try {
        const { limitInput: configuredLimitInput, offsetInput: configuredOffsetInput } =
          await import('@/mcp-server/tools/shared/schemas.js');
        const limit = configuredLimitInput(100, 25);
        const properties = z.toJSONSchema(z.object({ limit, offset: configuredOffsetInput() }), {
          io: 'input',
        }).properties;
        expect(properties?.limit).toMatchObject({ minimum: 1, default: 25 });
        const advertised = properties?.limit;
        expect(typeof advertised === 'object' && advertised.maximum).toBe(maximum);
        expect(typeof advertised === 'object' && Array.isArray(advertised.anyOf)).toBe(union);
        expect(limit.parse(' 100 ')).toBe(100);
        expect(limit.safeParse('101').success).toBe(clamp === 'true');
        if (clamp === 'false') {
          expect(limit.safeParse(101).error?.issues[0]?.message).toContain('1 to 100');
        }
        expect(configuredOffsetInput().parse(' 42 ')).toBe(42);
      } finally {
        vi.unstubAllEnvs();
        vi.resetModules();
      }
    },
  );
});

describe('limitInput', () => {
  it.each([
    101,
    1000000,
    '1000000',
    1_000_001,
    '1000001',
    Number.MAX_SAFE_INTEGER,
    '9007199254740991',
  ])('accepts oversized result requests %j', (value) => {
    expect(limitInput(100, 25).parse(value)).toBe(Number(value));
  });
  it.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, '9007199254740992'])(
    'rejects invalid or above-ceiling %j',
    (value) => {
      expect(limitInput(100, 25).safeParse(value).success).toBe(false);
    },
  );
});

describe('offsetInput', () => {
  it.each([
    [undefined, 0],
    ['  ', 0],
    [0, 0],
    [25, 25],
    ['100', 100],
    [' 1100 ', 1100],
  ])('parses %j as %j', (value, expected) => {
    expect(offsetInput('keyword').parse(value)).toBe(expected);
  });

  it.each([-1, 1.5, '-1', 'next'])('rejects %j', (value) => {
    expect(offsetInput('keyword').safeParse(value).success).toBe(false);
  });

  it('names the mode it pages and the next_offset to pass', () => {
    expect(offsetInput('keyword').description).toBe(
      'Number of keyword matches to skip; pass the next_offset of the previous response to get the next page. Default 0.',
    );
    expect(offsetInput().description).toBe(
      'Number of matches to skip; pass the next_offset of the previous response to get the next page. Default 0.',
    );
  });
});

describe('searchWords', () => {
  it.each(['株式会社', 'a.', 'ab', '10', 'RFC 9110'])('accepts %j', (value) => {
    expect(searchWords().safeParse(value).success).toBe(true);
  });

  it.each(['!!', '++', '--', '  ', '', 'a', '.-', 'x'.repeat(101)])('rejects %j', (value) => {
    expect(searchWords().safeParse(value).success).toBe(false);
  });

  it('names the missing letter or digit in the error', () => {
    const result = searchWords().safeParse('!!');
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toContain('Must contain at least one letter or digit');
  });
});
