/**
 * @fileoverview Tests for `searchWords`, the token-search input shared by every
 * keyword-style tool parameter, and `offsetInput`, the page offset of the list
 * modes.
 */

import { z } from '@cyanheads/mcp-ts-core';
import { describe, expect, it, vi } from 'vitest';
import { getRfcStatus } from '@/mcp-server/tools/definitions/get-rfc-status.tool.js';
import { lookupHttpField } from '@/mcp-server/tools/definitions/lookup-http-field.tool.js';
import { lookupHttpStatus } from '@/mcp-server/tools/definitions/lookup-http-status.tool.js';
import { lookupLanguageTag } from '@/mcp-server/tools/definitions/lookup-language-tag.tool.js';
import { lookupMediaType } from '@/mcp-server/tools/definitions/lookup-media-type.tool.js';
import { lookupPort } from '@/mcp-server/tools/definitions/lookup-port.tool.js';
import { lookupUriScheme } from '@/mcp-server/tools/definitions/lookup-uri-scheme.tool.js';
import { limitInput, offsetInput, searchWords } from '@/mcp-server/tools/shared/schemas.js';

describe('legacy normalization', () => {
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
